import fs from "node:fs";
import path from "node:path";
import type Database from "better-sqlite3";
import { stringifyCanonicalYaml } from "./canonical-yaml.js";
import { sha256Buffer } from "./utf16.js";

export function assertSafeRelativeProjectionPath(bookDir: string, relPath: string): string {
  const root = path.resolve(bookDir);
  const full = path.resolve(root, relPath);
  const rel = path.relative(root, full);
  if (rel.length === 0 || rel.startsWith("..") || path.isAbsolute(rel)) {
    throw new Error(`Outbox path escapes bookDir: "${relPath}"`);
  }
  return full;
}

/**
 * 在当前 SQLite 事务内登记最新待投影文本（原地覆盖 rel_path，避免历史快照堆积）。
 */
export function enqueueOutboxProjection(
  db: Database.Database,
  relPath: string,
  payloadText: string,
): Buffer {
  const normalizedText = payloadText.replace(/\r\n?/g, "\n");
  const hash = sha256Buffer(normalizedText);
  db.prepare(
    `INSERT INTO fs_outbox(rel_path, payload_text, content_hash, state, updated_at)
     VALUES (?, ?, ?, 'pending', ?)
     ON CONFLICT(rel_path) DO UPDATE SET
       payload_text = excluded.payload_text,
       content_hash = excluded.content_hash,
       state = 'pending',
       updated_at = excluded.updated_at`,
  ).run(relPath, normalizedText, hash, Date.now());
  return hash;
}

/**
 * 原子投影落盘器：
 * 1. LEFT JOIN fs_quarantine 物理跳过处于坏文件隔离态的路径，绝不静默覆盖用户手改半成品；
 * 2. write *.tmp -> fsync(fd) -> rename -> fsync(parentDir)；
 * 3. 回填 chapter_head.disk_hash 并清空 fs_outbox.payload_text = NULL 防百 MB 膨胀。
 */
export function flushPendingOutboxSync(
  db: Database.Database,
  bookDir: string,
  onError?: (relPath: string, errorMessage: string) => void,
): number {
  const rows = db
    .prepare(
      `SELECT o.rel_path, o.payload_text, o.content_hash
       FROM fs_outbox o
       LEFT JOIN fs_quarantine q ON q.rel_path = o.rel_path
       WHERE o.state = 'pending' AND q.rel_path IS NULL
       ORDER BY o.updated_at ASC`,
    )
    .all() as Array<{ rel_path: string; payload_text: string | null; content_hash: Buffer }>;

  let flushed = 0;
  const markDoneStmt = db.prepare(
    `UPDATE fs_outbox
     SET state = 'done', payload_text = NULL, updated_at = ?
     WHERE rel_path = ? AND content_hash = ?`,
  );
  const updateChapterDiskHashStmt = db.prepare(
    `UPDATE chapter_head
     SET disk_hash = ?
     WHERE chapter_id IN (SELECT id FROM chapters WHERE rel_md_path = ?)`,
  );

  for (const row of rows) {
    if (row.payload_text === null) continue;
    try {
      const targetPath = assertSafeRelativeProjectionPath(bookDir, row.rel_path);
      const parentDir = path.dirname(targetPath);
      fs.mkdirSync(parentDir, { recursive: true });
      atomicWriteUtf8Sync(targetPath, row.payload_text);
      db.transaction(() => {
        updateChapterDiskHashStmt.run(row.content_hash, row.rel_path);
        markDoneStmt.run(Date.now(), row.rel_path, row.content_hash);
      })();
      flushed++;
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      if (onError) onError(row.rel_path, message);
      else throw err;
    }
  }
  return flushed;
}

export function atomicWriteUtf8Sync(targetPath: string, text: string): void {
  const parentDir = path.dirname(targetPath);
  const tmpPath = `${targetPath}.tmp-${process.pid}-${Date.now()}`;
  const fd = fs.openSync(tmpPath, "w", 0o644);
  try {
    fs.writeFileSync(fd, text, "utf8");
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
  fs.renameSync(tmpPath, targetPath);
  // 目录级 fsync 确保目录项重命名元数据持久化（Windows 不支持对目录 open，仅在 POSIX 执行）
  if (process.platform !== "win32") {
    const dirFd = fs.openSync(parentDir, "r");
    try {
      fs.fsyncSync(dirFd);
    } finally {
      fs.closeSync(dirFd);
    }
  }
}

/** 构造 outline.yaml 受管投影并入队（严格按 §3.1 剥离瞬态列与随机主键） */
export function enqueueOutlineYamlProjection(db: Database.Database): void {
  const book = db
    .prepare(`SELECT id, title, world_charter FROM books LIMIT 1`)
    .get() as { id: string; title: string; world_charter: string } | undefined;
  if (!book) return;

  const volumes = db
    .prepare(`SELECT id, seq_num, title, braindump_text, arc_steps_json FROM volumes ORDER BY seq_num ASC`)
    .all() as Array<{
    id: string;
    seq_num: number;
    title: string;
    braindump_text: string;
    arc_steps_json: string;
  }>;

  const chapters = db
    .prepare(
      `SELECT c.id, c.volume_id, c.seq_num, c.rel_md_path, c.title, c.pov_entity_id, c.pov_mode, c.active_style_id, c.status,
              s.summary_120
       FROM chapters c
       LEFT JOIN chapter_summaries s ON s.chapter_id = c.id
       ORDER BY c.seq_num ASC`,
    )
    .all() as Array<{
    id: string;
    volume_id: string;
    seq_num: number;
    rel_md_path: string;
    title: string;
    pov_entity_id: string | null;
    pov_mode: string;
    active_style_id: string | null;
    status: string;
    summary_120: string | null;
  }>;

  const threads = db
    .prepare(`SELECT id, volume_id, name, kind, dropout_warn_chapters FROM plot_threads ORDER BY id ASC`)
    .all() as Array<{
    id: string;
    volume_id: string;
    name: string;
    kind: string;
    dropout_warn_chapters: number;
  }>;

  const beats = db
    .prepare(`SELECT chapter_id, thread_id, summary, status FROM beats ORDER BY chapter_id ASC, thread_id ASC`)
    .all() as Array<{ chapter_id: string; thread_id: string; summary: string; status: string }>;

  const foreshadows = db
    .prepare(
      `SELECT id, thread_id, planted_ch, due_from_ch, due_to_ch, resolved_ch, description
       FROM foreshadows ORDER BY planted_ch ASC, id ASC`,
    )
    .all();

  const doc = {
    book: {
      id: book.id,
      title: book.title,
      worldCharter: book.world_charter,
    },
    volumes: volumes.map((v) => ({
      id: v.id,
      seqNum: v.seq_num,
      title: v.title,
      braindumpText: v.braindump_text,
      arcSteps: JSON.parse(v.arc_steps_json) as unknown[],
    })),
    chapters: chapters.map((c) => ({
      id: c.id,
      volumeId: c.volume_id,
      seqNum: c.seq_num,
      relMdPath: c.rel_md_path,
      title: c.title,
      povEntityId: c.pov_entity_id,
      povMode: c.pov_mode,
      activeStyleId: c.active_style_id,
      status: c.status,
      summary120: c.summary_120,
    })),
    plotThreads: threads.map((t) => ({
      id: t.id,
      volumeId: t.volume_id,
      name: t.name,
      kind: t.kind,
      dropoutWarnChapters: t.dropout_warn_chapters,
    })),
    beats: beats.map((b) => ({
      chapterId: b.chapter_id,
      threadId: b.thread_id,
      summary: b.summary,
      status: b.status,
    })),
    foreshadows,
  };

  enqueueOutboxProjection(db, "outline.yaml", stringifyCanonicalYaml(doc));
}

/** 构造单实体 codex/<entity-id>.yaml 受管投影并入队 */
export function enqueueCodexEntityYamlProjection(db: Database.Database, entityId: string): void {
  const ent = db
    .prepare(
      `SELECT id, kind, name, aliases_json, allow_substring, exclude_patterns_json,
              is_reserved_protagonist, token_weight, voice_profile_json
       FROM codex_entities WHERE id = ?`,
    )
    .get(entityId) as
    | {
        id: string;
        kind: string;
        name: string;
        aliases_json: string;
        allow_substring: number;
        exclude_patterns_json: string;
        is_reserved_protagonist: number;
        token_weight: number;
        voice_profile_json: string | null;
      }
    | undefined;
  if (!ent) return;

  const progressions = db
    .prepare(
      `SELECT effective_chapter, lifecycle, state_summary, visibility_scope, known_by_entity_ids_json,
              hidden_truth, spoiler_canary_terms_json, acting_directive, unlock_chapter, source_chapter_id
       FROM codex_progressions WHERE entity_id = ? ORDER BY effective_chapter ASC`,
    )
    .all(entityId) as Array<{
    effective_chapter: number;
    lifecycle: string;
    state_summary: string;
    visibility_scope: string;
    known_by_entity_ids_json: string;
    hidden_truth: string | null;
    spoiler_canary_terms_json: string;
    acting_directive: string | null;
    unlock_chapter: number | null;
    source_chapter_id: string | null;
  }>;

  const relationsOut = db
    .prepare(
      `SELECT to_entity_id, relation_kind, label, cascade_trigger, valid_from_ch, valid_to_ch
       FROM entity_relations
       WHERE from_entity_id = ?
       ORDER BY to_entity_id ASC, valid_from_ch ASC, relation_kind ASC`,
    )
    .all(entityId) as Array<{
    to_entity_id: string;
    relation_kind: string;
    label: string;
    cascade_trigger: number;
    valid_from_ch: number;
    valid_to_ch: number | null;
  }>;

  const safeId = ent.id.replace(/[^a-zA-Z0-9_-]/g, "_");
  const doc = {
    id: ent.id,
    kind: ent.kind,
    name: ent.name,
    aliases: JSON.parse(ent.aliases_json) as string[],
    allowSubstring: ent.allow_substring === 1,
    excludePatterns: JSON.parse(ent.exclude_patterns_json) as string[],
    isReservedProtagonist: ent.is_reserved_protagonist === 1,
    tokenWeight: ent.token_weight,
    voiceProfile: ent.voice_profile_json ? (JSON.parse(ent.voice_profile_json) as unknown) : null,
    progressions: progressions.map((p) => ({
      effectiveChapter: p.effective_chapter,
      lifecycle: p.lifecycle,
      stateSummary: p.state_summary,
      visibilityScope: p.visibility_scope,
      knownByEntityIds: JSON.parse(p.known_by_entity_ids_json) as string[],
      hiddenTruth: p.hidden_truth,
      spoilerCanaryTerms: JSON.parse(p.spoiler_canary_terms_json) as string[],
      actingDirective: p.acting_directive,
      unlockChapter: p.unlock_chapter,
      sourceChapterId: p.source_chapter_id,
    })),
    relationsOut: relationsOut.map((r) => ({
      toEntityId: r.to_entity_id,
      relationKind: r.relation_kind,
      label: r.label,
      cascadeTrigger: r.cascade_trigger === 1,
      validFromCh: r.valid_from_ch,
      validToCh: r.valid_to_ch,
    })),
  };

  enqueueOutboxProjection(db, `codex/${safeId}.yaml`, stringifyCanonicalYaml(doc));
}

/** 构造 styles.yaml 受管投影并入队 */
export function enqueueStylesYamlProjection(db: Database.Database): void {
  const profiles = db
    .prepare(
      `SELECT id, name, directives, few_shot_samples, scene_exemplars_json, stylometry_target_json, banned_terms_json
       FROM style_profiles ORDER BY id ASC`,
    )
    .all() as Array<{
    id: string;
    name: string;
    directives: string;
    few_shot_samples: string;
    scene_exemplars_json: string;
    stylometry_target_json: string | null;
    banned_terms_json: string;
  }>;

  const redactionRules = db
    .prepare(`SELECT id, term, replacement, platform_scope FROM redaction_rules ORDER BY id ASC`)
    .all();

  const doc = {
    styleProfiles: profiles.map((p) => ({
      id: p.id,
      name: p.name,
      directives: p.directives,
      fewShotSamples: p.few_shot_samples,
      sceneExemplars: JSON.parse(p.scene_exemplars_json) as unknown,
      stylometryTarget: p.stylometry_target_json ? (JSON.parse(p.stylometry_target_json) as unknown) : null,
      bannedTerms: JSON.parse(p.banned_terms_json) as string[],
    })),
    redactionRules,
  };

  enqueueOutboxProjection(db, "styles.yaml", stringifyCanonicalYaml(doc));
}
