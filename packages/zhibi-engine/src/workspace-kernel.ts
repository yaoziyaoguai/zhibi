import fs from "node:fs";
import path from "node:path";
import { ChangeSet, Text } from "@codemirror/state";
import type Database from "better-sqlite3";
import { AhoCorasick } from "./aho-corasick.js";
import type { LockedProgressionSource } from "./canary-gate.js";
import type { ParagraphCoordinateEntry } from "./grounding.js";
import {
  enqueueCodexEntityYamlProjection,
  enqueueOutboxProjection,
  enqueueOutlineYamlProjection,
  enqueueStylesYamlProjection,
  flushPendingOutboxSync,
} from "./outbox.js";
import { openAuthoritativeDb } from "./schema.js";
import {
  BUILTIN_SKILL_DESCRIPTORS,
  executeWriterSkillLoop,
  type ChapterCompileSnapshot,
  type CheckpointHysteresisState,
} from "./skills/omni-director.js";
import {
  installExternalSkillToContentAddressableStore,
  type ParsedDeclarativeSkill,
} from "./skills/skill-sandbox.js";
import {
  computeStylometry,
  DEFAULT_BANNED_AI_CLICHES,
  scanParagraphL0Diagnostics,
} from "./stylometry.js";
import {
  extractDialogueSpans,
  splitChapterIntoParagraphs,
  ThreadLocalTokenizer,
  type EntityMatchRule,
} from "./tokenizer.js";
import type {
  AsyncJobEvent,
  AsyncJobHandle,
  BackgroundJobView,
  BeatInput,
  BookMetaView,
  BookWorkspaceKernel,
  ChapterDetailView,
  ChapterListItem,
  ChapterStatus,
  CodexEntityInput,
  CodexEntityKind,
  CodexEntityLifecycle,
  CodexEntityView,
  CodexProgressionInput,
  ContextTrace,
  DraftSyncInput,
  DraftSyncResult,
  EntityRelationInput,
  ForeshadowInput,
  ForeshadowView,
  GateDiagnosticUtf16,
  HeatmapMatrixPayload,
  LlmPort,
  ModelCapabilities,
  OpenChapterProposalEnvelope,
  PlatformRedactionScope,
  PlotMatrixView,
  PlotThreadInput,
  PlotThreadKind,
  PovMode,
  ProposalResolveResult,
  ProposalRevertResult,
  ProposalView,
  RedactionRuleInput,
  RedactionRuleView,
  RunLogView,
  ScrapyardClipView,
  SearchHitUtf16,
  SerializedChangeSet,
  SkillDescriptor,
  SkillInvokeInput,
  SkillMountScope,
  SkillRunEvent,
  SkillRunHandle,
  StyleProfileInput,
  StyleProfileView,
  TemporalGraphPayload,
  VoiceProfile,
  VolumeActDigestView,
  VolumeDigestView,
  VolumeInput,
  VolumeView,
  WorkspaceEvent,
} from "./types.js";
import { sha256Buffer, sha256Hex, uuidv7 } from "./utf16.js";

export interface OpenWorkspaceKernelDeps {
  llm: LlmPort;
  resolveApiKey: (profileId: string) => Promise<string> | string;
  globalSkillsDir?: string;
  initialBookTitle?: string;
  initialWorldCharter?: string;
}

export function openBookWorkspaceKernel(
  bookDir: string,
  deps: OpenWorkspaceKernelDeps,
): BookWorkspaceKernel {
  const resolvedBookDir = path.resolve(bookDir);
  fs.mkdirSync(path.join(resolvedBookDir, ".zhibi"), { recursive: true });
  const dbPath = path.join(resolvedBookDir, ".zhibi", "state.db");
  const db = openAuthoritativeDb(dbPath);

  const tokenizer = new ThreadLocalTokenizer();
  let dictEpoch = 0;
  let closed = false;
  let idleTimer: ReturnType<typeof setImmediate> | null = null;

  const listeners = new Set<(ev: WorkspaceEvent) => void>();
  const activeRunAborts = new Map<string, AbortController>();
  const hysteresisByChapter = new Map<string, CheckpointHysteresisState>();
  const approvedSkills = new Map<string, ParsedDeclarativeSkill>();
  const diagnosticsCache = new Map<string, { revision: number; items: GateDiagnosticUtf16[] }>();

  const emit = (ev: WorkspaceEvent) => {
    for (const fn of listeners) {
      fn(ev);
    }
  };

  seedInitialBookIfEmpty(db, resolvedBookDir, deps.initialBookTitle, deps.initialWorldCharter);
  refreshEntityDictionary();
  flushPendingOutboxSync(db, resolvedBookDir, (relPath, error) =>
    emit({ type: "outbox_error", relPath, error }),
  );

  function refreshEntityDictionary(): void {
    const rows = db
      .prepare(`SELECT name, aliases_json FROM codex_entities`)
      .all() as Array<{ name: string; aliases_json: string }>;
    const lines: string[] = [];
    for (const r of rows) {
      const terms = [r.name, ...(JSON.parse(r.aliases_json) as string[])];
      for (const raw of terms) {
        const clean = raw.trim().replace(/\s+/g, "");
        if (clean.length >= 2) {
          lines.push(`${clean} 2000 nr`);
        }
      }
    }
    dictEpoch++;
    tokenizer.applyDictPatch(dictEpoch, Buffer.from(lines.join("\n"), "utf8"));
  }

  function buildEntityAutomaton(): AhoCorasick<EntityMatchRule> {
    const rows = db
      .prepare(`SELECT id, name, aliases_json, allow_substring, exclude_patterns_json FROM codex_entities`)
      .all() as Array<{
      id: string;
      name: string;
      aliases_json: string;
      allow_substring: number;
      exclude_patterns_json: string;
    }>;
    const ac = new AhoCorasick<EntityMatchRule>();
    for (const row of rows) {
      const excludePatterns = JSON.parse(row.exclude_patterns_json) as string[];
      const allowSubstring = row.allow_substring === 1;
      const terms = new Set<string>([row.name, ...(JSON.parse(row.aliases_json) as string[])]);
      for (const raw of terms) {
        const term = raw.trim();
        if (term.length > 0) {
          ac.addPattern(term, {
            entityId: row.id,
            term,
            allowSubstring,
            excludePatterns,
          });
        }
      }
    }
    ac.build();
    return ac;
  }

  function scheduleIdlePipeline(chapterId?: string): void {
    if (closed) return;
    if (idleTimer !== null) return;
    idleTimer = setImmediate(() => {
      idleTimer = null;
      if (closed) return;
      const dirtyChapters = chapterId
        ? [chapterId]
        : (
            db
              .prepare(`SELECT chapter_id FROM chapter_head WHERE indexed_revision < revision`)
              .all() as Array<{ chapter_id: string }>
          ).map((r) => r.chapter_id);

      for (const cid of dirtyChapters) {
        if (closed) return;
        const res = ensureChapterIndexed(cid);
        if (res) {
          emit({
            type: "diagnostics_updated",
            chapterId: cid,
            revision: res.revision,
            diagnostics: res.diagnostics,
          });
        }
      }
      flushPendingOutboxSync(db, resolvedBookDir, (relPath, error) =>
        emit({ type: "outbox_error", relPath, error }),
      );
    });
  }

  /**
   * Index Barrier（索引追平栅栏）：
   * 增量重切脏段落、经 ON CONFLICT DO UPDATE 同步外部内容 FTS5、更新 entity_mentions / dialogue_spans 并计算 L0 三门禁。
   */
  function ensureChapterIndexed(
    chapterId: string,
  ): { revision: number; diagnostics: GateDiagnosticUtf16[] } | null {
    const head = db
      .prepare(
        `SELECT h.revision, h.indexed_revision, h.content, c.seq_num, c.active_style_id
         FROM chapter_head h
         JOIN chapters c ON c.id = h.chapter_id
         WHERE h.chapter_id = ?`,
      )
      .get(chapterId) as
      | {
          revision: number;
          indexed_revision: number;
          content: string;
          seq_num: number;
          active_style_id: string | null;
        }
      | undefined;
    if (!head) return null;

    const cached = diagnosticsCache.get(chapterId);
    if (head.indexed_revision === head.revision && cached?.revision === head.revision) {
      return { revision: head.revision, diagnostics: cached.items };
    }

    const existingParas = db
      .prepare(
        `SELECT paragraph_id, ord, text_hash, fts_tokens FROM chapter_paragraphs WHERE chapter_id = ? ORDER BY ord ASC`,
      )
      .all(chapterId) as Array<{
      paragraph_id: string;
      ord: number;
      text_hash: Buffer;
      fts_tokens: string;
    }>;

    const existingById = new Map(existingParas.map((p) => [p.paragraph_id, p]));
    const splitParas = splitChapterIntoParagraphs(
      head.content,
      existingParas.map((p) => ({
        paragraphId: p.paragraph_id,
        ord: p.ord,
        textHash: p.text_hash,
      })),
    );

    const entityAc = buildEntityAutomaton();

    // 构建 L0 门禁自动机（禁用套话 + 平台敏感词 + 截至 N-1 章退场实体生命状态）
    const styleRow = head.active_style_id
      ? (db
          .prepare(`SELECT banned_terms_json FROM style_profiles WHERE id = ?`)
          .get(head.active_style_id) as { banned_terms_json: string } | undefined)
      : (db.prepare(`SELECT banned_terms_json FROM style_profiles ORDER BY id ASC LIMIT 1`).get() as
          | { banned_terms_json: string }
          | undefined);
    const customBanned = styleRow ? (JSON.parse(styleRow.banned_terms_json) as string[]) : [];
    const bannedTerms = Array.from(new Set([...DEFAULT_BANNED_AI_CLICHES, ...customBanned])).filter(
      (w) => w.trim().length > 0,
    );
    const bannedAc = new AhoCorasick<string>();
    for (const term of bannedTerms) bannedAc.addPattern(term, term);
    bannedAc.build();

    const redactionRows = db
      .prepare(`SELECT term, replacement FROM redaction_rules`)
      .all() as Array<{ term: string; replacement: string }>;
    const sensitiveAc = new AhoCorasick<{ term: string; replacement: string }>();
    let hasSensitive = false;
    for (const r of redactionRows) {
      if (r.term.trim().length > 0) {
        sensitiveAc.addPattern(r.term, { term: r.term, replacement: r.replacement });
        hasSensitive = true;
      }
    }
    sensitiveAc.build();

    const entityLifecycles = loadEntityLifecyclesUpTo(db, head.seq_num - 1);

    const diagnostics: GateDiagnosticUtf16[] = [];
    const mentionAcc = new Map<
      string,
      {
        mentions: number;
        speakingLines: number;
        mentionedInDialogue: number;
        firstOffsetU16: number;
      }
    >();

    const upsertParaStmt = db.prepare(
      `INSERT INTO chapter_paragraphs(
         chapter_id, paragraph_id, ord, start_u16, end_u16, raw_text, fts_tokens, implicit_entity_ids_json, text_hash
       ) VALUES (?, ?, ?, ?, ?, ?, ?, '[]', ?)
       ON CONFLICT(chapter_id, paragraph_id) DO UPDATE SET
         ord = excluded.ord,
         start_u16 = excluded.start_u16,
         end_u16 = excluded.end_u16,
         raw_text = excluded.raw_text,
         fts_tokens = excluded.fts_tokens,
         text_hash = excluded.text_hash`,
    );
    const clearDialoguesStmt = db.prepare(
      `DELETE FROM dialogue_spans WHERE chapter_id = ? AND paragraph_id = ?`,
    );
    const insertDialogueStmt = db.prepare(
      `INSERT INTO dialogue_spans(chapter_id, paragraph_id, start_u16, end_u16, speaker_entity_id, confidence)
       VALUES (?, ?, ?, ?, ?, ?)`,
    );

    db.transaction(() => {
      const keepIds = new Set(splitParas.map((p) => p.paragraphId));
      for (const old of existingParas) {
        if (!keepIds.has(old.paragraph_id)) {
          db.prepare(`DELETE FROM chapter_paragraphs WHERE chapter_id = ? AND paragraph_id = ?`).run(
            chapterId,
            old.paragraph_id,
          );
        }
      }

      for (const para of splitParas) {
        const prev = existingById.get(para.paragraphId);
        const ftsTokens =
          prev && prev.text_hash.equals(para.textHash)
            ? prev.fts_tokens
            : tokenizer.tokenizeForFts(para.rawText);

        upsertParaStmt.run(
          chapterId,
          para.paragraphId,
          para.ord,
          para.startU16,
          para.endU16,
          para.rawText,
          ftsTokens,
          para.textHash,
        );

        const hits = tokenizer.findDisambiguatedEntities(para.rawText, entityAc);
        const dialogues = extractDialogueSpans(para.rawText, hits);

        clearDialoguesStmt.run(chapterId, para.paragraphId);
        for (const dlg of dialogues) {
          insertDialogueStmt.run(
            chapterId,
            para.paragraphId,
            dlg.startU16,
            dlg.endU16,
            dlg.speakerEntityId,
            dlg.confidence,
          );
          if (dlg.speakerEntityId) {
            const cur = mentionAcc.get(dlg.speakerEntityId);
            if (cur) {
              cur.speakingLines++;
            } else {
              mentionAcc.set(dlg.speakerEntityId, {
                mentions: 0,
                speakingLines: 1,
                mentionedInDialogue: 0,
                firstOffsetU16: para.startU16 + dlg.startU16,
              });
            }
          }
        }

        for (const hit of hits) {
          const absFrom = para.startU16 + hit.fromU16;
          const inDialogue = dialogues.some(
            (d) => hit.fromU16 >= d.startU16 && hit.toU16 <= d.endU16,
          );
          const cur = mentionAcc.get(hit.entityId);
          if (cur) {
            cur.mentions++;
            if (inDialogue) cur.mentionedInDialogue++;
            cur.firstOffsetU16 = Math.min(cur.firstOffsetU16, absFrom);
          } else {
            mentionAcc.set(hit.entityId, {
              mentions: 1,
              speakingLines: 0,
              mentionedInDialogue: inDialogue ? 1 : 0,
              firstOffsetU16: absFrom,
            });
          }
        }

        const paraDiags = scanParagraphL0Diagnostics({
          paragraphId: para.paragraphId,
          startU16: para.startU16,
          rawText: para.rawText,
          dialogueSpans: dialogues,
          entityLifecyclesAtPrevChapter: entityLifecycles,
          bannedSlopAutomaton: bannedAc,
          hasBannedSlopRules: bannedTerms.length > 0,
          sensitiveAutomaton: sensitiveAc,
          hasSensitiveRules: hasSensitive,
        });
        diagnostics.push(...paraDiags);
      }

      db.prepare(`DELETE FROM entity_mentions WHERE chapter_id = ?`).run(chapterId);
      const progressedEntities = new Set(
        (
          db
            .prepare(`SELECT entity_id FROM codex_progressions WHERE source_chapter_id = ?`)
            .all(chapterId) as Array<{ entity_id: string }>
        ).map((r) => r.entity_id),
      );
      const insMention = db.prepare(
        `INSERT INTO entity_mentions(
           chapter_id, entity_id, mentions, speaking_lines, mentioned_in_dialogue, first_offset_u16, is_key_event
         ) VALUES (?, ?, ?, ?, ?, ?, ?)`,
      );
      for (const [entityId, stat] of mentionAcc.entries()) {
        insMention.run(
          chapterId,
          entityId,
          stat.mentions,
          stat.speakingLines,
          stat.mentionedInDialogue,
          stat.firstOffsetU16,
          progressedEntities.has(entityId) ? 1 : 0,
        );
      }

      db.prepare(`UPDATE chapter_head SET indexed_revision = ? WHERE chapter_id = ?`).run(
        head.revision,
        chapterId,
      );
    })();

    diagnosticsCache.set(chapterId, { revision: head.revision, items: diagnostics });
    return { revision: head.revision, diagnostics };
  }

  function ensureAllDirtyChaptersIndexed(upToChapterSeq?: number): void {
    const sql =
      upToChapterSeq !== undefined
        ? `SELECT h.chapter_id FROM chapter_head h
           JOIN chapters c ON c.id = h.chapter_id
           WHERE h.indexed_revision < h.revision AND c.seq_num <= ?`
        : `SELECT chapter_id FROM chapter_head WHERE indexed_revision < revision`;
    const rows = (
      upToChapterSeq !== undefined ? db.prepare(sql).all(upToChapterSeq) : db.prepare(sql).all()
    ) as Array<{ chapter_id: string }>;
    for (const r of rows) {
      ensureChapterIndexed(r.chapter_id);
    }
  }

  async function searchManuscriptInternal(
    query: string,
    opts?: { upToChapterSeq?: number; limit?: number },
  ): Promise<SearchHitUtf16[]> {
    ensureAllDirtyChaptersIndexed(opts?.upToChapterSeq);
    const trimmed = query.trim();
    if (trimmed.length === 0) return [];
    const limit = opts?.limit ?? 20;
    const upToSeq = opts?.upToChapterSeq ?? Number.MAX_SAFE_INTEGER;

    const ftsQuery = tokenizer.buildFtsMatchQuery(trimmed);
    const hits: SearchHitUtf16[] = [];

    if (ftsQuery !== null) {
      const rows = db
        .prepare(
          `SELECT cp.chapter_id, c.seq_num, c.title, h.revision, cp.paragraph_id, cp.ord,
                  cp.start_u16, cp.end_u16, cp.raw_text, bm25(paragraph_fts) AS rank_score
           FROM paragraph_fts
           JOIN chapter_paragraphs cp ON cp.rowid_id = paragraph_fts.rowid
           JOIN chapters c ON c.id = cp.chapter_id
           JOIN chapter_head h ON h.chapter_id = c.id
           WHERE paragraph_fts MATCH ? AND c.seq_num <= ?
           ORDER BY rank_score ASC
           LIMIT ?`,
        )
        .all(ftsQuery, upToSeq, limit * 2) as Array<{
        chapter_id: string;
        seq_num: number;
        title: string;
        revision: number;
        paragraph_id: string;
        ord: number;
        start_u16: number;
        end_u16: number;
        raw_text: string;
        rank_score: number;
      }>;

      for (const r of rows) {
        const localIdx = r.raw_text.indexOf(trimmed);
        // 双字滑窗 FTS 命中后核验连续字面子串（或分词词组）防拆字假命中
        if (Array.from(trimmed).length <= 3 && localIdx === -1) {
          continue;
        }
        const rangeInChapter =
          localIdx !== -1
            ? { from: r.start_u16 + localIdx, to: r.start_u16 + localIdx + trimmed.length }
            : { from: r.start_u16, to: r.end_u16 };
        hits.push({
          chapterId: r.chapter_id,
          chapterSeq: r.seq_num,
          chapterTitle: r.title,
          revision: r.revision,
          paragraphId: r.paragraph_id,
          paragraphOrd: r.ord,
          matchSource: "prose_fts",
          rangeInChapter,
          snippet: r.raw_text,
          bm25Score: Math.abs(r.rank_score),
        });
        if (hits.length >= limit) break;
      }
    }

    if (hits.length < limit) {
      const eventRows = db
        .prepare(
          `SELECT e.chapter_id, c.seq_num, c.title, h.revision, e.paragraph_id, e.normalized_event
           FROM chapter_events e
           JOIN chapters c ON c.id = e.chapter_id
           JOIN chapter_head h ON h.chapter_id = c.id
           WHERE c.seq_num <= ? AND e.normalized_event LIKE ?
           ORDER BY c.seq_num DESC
           LIMIT ?`,
        )
        .all(upToSeq, `%${trimmed}%`, limit - hits.length) as Array<{
        chapter_id: string;
        seq_num: number;
        title: string;
        revision: number;
        paragraph_id: string | null;
        normalized_event: string;
      }>;
      for (const ev of eventRows) {
        hits.push({
          chapterId: ev.chapter_id,
          chapterSeq: ev.seq_num,
          chapterTitle: ev.title,
          revision: ev.revision,
          paragraphId: ev.paragraph_id ?? "event",
          paragraphOrd: 0,
          matchSource: "sealed_event",
          rangeInChapter: { from: 0, to: 0 },
          snippet: ev.normalized_event,
          bm25Score: 1,
        });
      }
    }

    return hits;
  }

  function listEntitiesAtSlice(atChapterSeq?: number): CodexEntityView[] {
    const sliceSeq = atChapterSeq ?? Number.MAX_SAFE_INTEGER;
    const entities = db
      .prepare(
        `SELECT id, kind, name, aliases_json, allow_substring, exclude_patterns_json,
                is_reserved_protagonist, token_weight, voice_profile_json
         FROM codex_entities
         ORDER BY is_reserved_protagonist DESC, token_weight DESC, name ASC`,
      )
      .all() as Array<{
      id: string;
      kind: CodexEntityKind;
      name: string;
      aliases_json: string;
      allow_substring: number;
      exclude_patterns_json: string;
      is_reserved_protagonist: number;
      token_weight: number;
      voice_profile_json: string | null;
    }>;

    const getProgStmt = db.prepare(
      `SELECT id, effective_chapter, lifecycle, state_summary, visibility_scope, known_by_entity_ids_json,
              hidden_truth, spoiler_canary_terms_json, acting_directive, unlock_chapter, source_chapter_id, is_stale
       FROM codex_progressions
       WHERE entity_id = ? AND effective_chapter <= ?
       ORDER BY effective_chapter DESC
       LIMIT 1`,
    );

    const hasFutureLockedStmt = db.prepare(
      `SELECT 1 FROM codex_progressions
       WHERE entity_id = ? AND unlock_chapter IS NOT NULL AND unlock_chapter > ?
         AND (hidden_truth IS NOT NULL OR spoiler_canary_terms_json != '[]')
       LIMIT 1`,
    );

    return entities.map((e) => {
      const prog = getProgStmt.get(e.id, sliceSeq) as
        | {
            id: string;
            effective_chapter: number;
            lifecycle: CodexEntityLifecycle;
            state_summary: string;
            visibility_scope: "public" | "restricted";
            known_by_entity_ids_json: string;
            hidden_truth: string | null;
            spoiler_canary_terms_json: string;
            acting_directive: string | null;
            unlock_chapter: number | null;
            source_chapter_id: string | null;
            is_stale: number;
          }
        | undefined;

      const hasLockedSpoilerAtSlice = Boolean(hasFutureLockedStmt.get(e.id, sliceSeq));

      return {
        id: e.id,
        kind: e.kind,
        name: e.name,
        aliases: JSON.parse(e.aliases_json) as string[],
        allowSubstring: e.allow_substring === 1,
        excludePatterns: JSON.parse(e.exclude_patterns_json) as string[],
        isReservedProtagonist: e.is_reserved_protagonist === 1,
        tokenWeight: e.token_weight,
        voiceProfile: e.voice_profile_json ? (JSON.parse(e.voice_profile_json) as VoiceProfile) : null,
        activeProgression: prog
          ? {
              id: prog.id,
              effectiveChapter: prog.effective_chapter,
              lifecycle: prog.lifecycle,
              stateSummary: prog.state_summary,
              visibilityScope: prog.visibility_scope,
              knownByEntityIds: JSON.parse(prog.known_by_entity_ids_json) as string[],
              hiddenTruth: prog.hidden_truth,
              spoilerCanaryTerms: JSON.parse(prog.spoiler_canary_terms_json) as string[],
              actingDirective: prog.acting_directive,
              unlockChapter: prog.unlock_chapter,
              sourceChapterId: prog.source_chapter_id,
              isStale: prog.is_stale === 1,
            }
          : null,
        hasLockedSpoilerAtSlice,
      };
    });
  }

  function buildChapterCompileSnapshot(chapterId: string): ChapterCompileSnapshot {
    ensureChapterIndexed(chapterId);
    const book = db
      .prepare(`SELECT id, title, world_charter FROM books LIMIT 1`)
      .get() as { id: string; title: string; world_charter: string };

    const ch = db
      .prepare(
        `SELECT c.id, c.volume_id, c.seq_num, c.title, c.pov_entity_id, c.pov_mode, c.active_style_id,
                h.revision, h.content, v.title AS volume_title, vd.digest_600
         FROM chapters c
         JOIN chapter_head h ON h.chapter_id = c.id
         JOIN volumes v ON v.id = c.volume_id
         LEFT JOIN volume_digests vd ON vd.volume_id = v.id AND vd.volume_id != c.volume_id
         WHERE c.id = ?`,
      )
      .get(chapterId) as
      | {
          id: string;
          volume_id: string;
          seq_num: number;
          title: string;
          pov_entity_id: string | null;
          pov_mode: PovMode;
          active_style_id: string | null;
          revision: number;
          content: string;
          volume_title: string;
          digest_600: string | null;
        }
      | undefined;

    if (!ch) {
      throw new Error(`Chapter "${chapterId}" does not exist`);
    }

    const prevVolDigest = db
      .prepare(
        `SELECT vd.digest_600
         FROM volume_digests vd
         JOIN volumes v ON v.id = vd.volume_id
         WHERE v.seq_num < (SELECT seq_num FROM volumes WHERE id = ?)
         ORDER BY v.seq_num DESC
         LIMIT 1`,
      )
      .get(ch.volume_id) as { digest_600: string } | undefined;

    const recentSummaries = db
      .prepare(
        `SELECT c.seq_num AS seqNum, c.title, s.summary_120 AS summary120
         FROM chapter_summaries s
         JOIN chapters c ON c.id = s.chapter_id
         WHERE c.seq_num < ?
         ORDER BY c.seq_num DESC
         LIMIT 5`,
      )
      .all(ch.seq_num) as Array<{ seqNum: number; title: string; summary120: string }>;
    recentSummaries.reverse();

    const styleProfile = ch.active_style_id
      ? kernel.styles.listProfiles().find((p) => p.id === ch.active_style_id) ?? null
      : (kernel.styles.listProfiles()[0] ?? null);

    const paragraphs = db
      .prepare(
        `SELECT paragraph_id AS paragraphId, start_u16 AS startU16, end_u16 AS endU16, raw_text AS rawText
         FROM chapter_paragraphs
         WHERE chapter_id = ?
         ORDER BY ord ASC`,
      )
      .all(chapterId) as ParagraphCoordinateEntry[];

    // writer 视野严格裁剪至 <= N - 1（但允许新建角色在 effective_chapter <= N 且 unlock_chapter 未锁定时可见）
    const sliceCap = Math.max(1, ch.seq_num - 1);
    const entitiesAtSlice = listEntitiesAtSlice(sliceCap);

    const directMentionIds = new Set<string>(
      (
        db
          .prepare(`SELECT entity_id FROM entity_mentions WHERE chapter_id = ?`)
          .all(chapterId) as Array<{ entity_id: string }>
      ).map((r) => r.entity_id),
    );

    const cascadeEntityIds = new Set<string>();
    if (directMentionIds.size > 0) {
      const rels = db
        .prepare(
          `SELECT from_entity_id, to_entity_id
           FROM entity_relations
           WHERE cascade_trigger = 1
             AND valid_from_ch <= ?
             AND (valid_to_ch IS NULL OR valid_to_ch >= ?)`,
        )
        .all(ch.seq_num, ch.seq_num) as Array<{ from_entity_id: string; to_entity_id: string }>;
      for (const rel of rels) {
        if (directMentionIds.has(rel.from_entity_id) && !directMentionIds.has(rel.to_entity_id)) {
          cascadeEntityIds.add(rel.to_entity_id);
        }
      }
    }

    const lockedRows = db
      .prepare(
        `SELECT entity_id, unlock_chapter, hidden_truth, spoiler_canary_terms_json
         FROM codex_progressions
         WHERE unlock_chapter IS NOT NULL AND unlock_chapter > ?
           AND (hidden_truth IS NOT NULL OR spoiler_canary_terms_json != '[]')`,
      )
      .all(ch.seq_num) as Array<{
      entity_id: string;
      unlock_chapter: number;
      hidden_truth: string | null;
      spoiler_canary_terms_json: string;
    }>;

    const lockedProgressions: LockedProgressionSource[] = lockedRows.map((r) => ({
      entityId: r.entity_id,
      unlockChapter: r.unlock_chapter,
      hiddenTruth: r.hidden_truth,
      spoilerCanaryTerms: JSON.parse(r.spoiler_canary_terms_json) as string[],
    }));

    return {
      bookId: book.id,
      bookTitle: book.title,
      worldCharter: book.world_charter,
      chapterId: ch.id,
      chapterSeq: ch.seq_num,
      chapterTitle: ch.title,
      revision: ch.revision,
      content: ch.content,
      povEntityId: ch.pov_entity_id,
      povMode: ch.pov_mode,
      styleProfile,
      volumeTitle: ch.volume_title,
      volumeDigest600: prevVolDigest?.digest_600 ?? null,
      recentSummaries,
      paragraphs,
      entitiesAtSlice,
      directMentionEntityIds: directMentionIds,
      cascadeEntityIds,
      lockedProgressions,
    };
  }

  function startSkillRunWithId(runId: string, input: SkillInvokeInput): SkillRunHandle {
    const abortController = new AbortController();
    activeRunAborts.set(runId, abortController);

    const builtinDesc = BUILTIN_SKILL_DESCRIPTORS.find((d) => d.id === input.skillId);
    const customSkill = builtinDesc ? undefined : approvedSkills.get(input.skillId);
    const descriptor = builtinDesc ?? customSkill?.descriptor;

    const createEvents = async function* (): AsyncIterable<SkillRunEvent> {
      try {
        if (!descriptor) {
          yield {
            type: "failed",
            error: {
              code: "SKILL_NOT_FOUND",
              detail: `未找到已注册或已批准的技能 "${input.skillId}"`,
            },
          };
          return;
        }
        if (!descriptor.approved) {
          yield {
            type: "failed",
            error: {
              code: "SKILL_NOT_APPROVED",
              detail: `外部技能 "${input.skillId}" 尚未经作者显式授权批准`,
            },
          };
          return;
        }

        const targetChapterId =
          input.chapterId ??
          (
            db.prepare(`SELECT id FROM chapters ORDER BY seq_num DESC LIMIT 1`).get() as
              | { id: string }
              | undefined
          )?.id;

        if (!targetChapterId) {
          yield {
            type: "failed",
            error: { code: "OUTPUT_CONTRACT_VIOLATION", detail: "当前书库尚无任何章节" },
          };
          return;
        }

        const headRow = db
          .prepare(`SELECT revision FROM chapter_head WHERE chapter_id = ?`)
          .get(targetChapterId) as { revision: number } | undefined;
        if (!headRow) {
          yield {
            type: "failed",
            error: { code: "OUTPUT_CONTRACT_VIOLATION", detail: `章节 "${targetChapterId}" 不存在` },
          };
          return;
        }

        if (input.atRevision !== undefined && input.atRevision > headRow.revision) {
          yield {
            type: "failed",
            error: {
              code: "REVISION_AHEAD",
              detail: `前端请求的 atRevision (${input.atRevision}) 超前于引擎当前落库 revision (${headRow.revision})，请先 await flushAck`,
            },
          };
          return;
        }

        const snap = buildChapterCompileSnapshot(targetChapterId);

        yield* executeWriterSkillLoop(
          runId,
          input,
          descriptor,
          snap,
          {
            llm: deps.llm,
            resolveApiKey: deps.resolveApiKey,
            getHysteresis: (cid) => hysteresisByChapter.get(cid),
            setHysteresis: (cid, st) => hysteresisByChapter.set(cid, st),
            searchFtsUpTo: (q, upToSeq, lim) =>
              searchManuscriptInternal(q, { upToChapterSeq: upToSeq, limit: lim }),
            saveProposal: (proposal) => {
              db.prepare(
                `INSERT INTO proposals(
                   id, run_id, group_id, group_mode, kind, schema_version,
                   chapter_id, base_revision, payload_json, status, created_at
                 ) VALUES (?, ?, ?, ?, ?, 1, ?, ?, ?, 'pending', ?)`,
              ).run(
                proposal.id,
                proposal.runId,
                proposal.groupId,
                proposal.groupMode,
                proposal.kind,
                proposal.chapterId,
                proposal.baseRevision,
                JSON.stringify(proposal.payload),
                proposal.createdAt,
              );
            },
            saveRunLog: (entry) => {
              db.prepare(
                `INSERT OR REPLACE INTO run_log(
                   run_id, skill_id, skill_source_hash, chapter_id, directive, answer_text, trace_json, created_at
                 ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
              ).run(
                entry.runId,
                entry.skillId,
                entry.skillSourceHash,
                entry.chapterId,
                entry.directive,
                entry.answerText,
                JSON.stringify(entry.trace),
                Date.now(),
              );
            },
            customSkillPrompt: customSkill
              ? { descriptor: customSkill.descriptor, body: customSkill.promptBody }
              : undefined,
          },
          abortController.signal,
        );
      } finally {
        activeRunAborts.delete(runId);
      }
    };

    const events = createEvents();
    return {
      runId,
      events,
      steer(correctiveDirective: string): SkillRunHandle {
        abortController.abort("steered");
        const combinedDirective = input.directive
          ? `${input.directive}\n补充纠偏：${correctiveDirective}`
          : correctiveDirective;
        return startSkillRunWithId(`run_${uuidv7()}`, {
          ...input,
          directive: combinedDirective,
        });
      },
      abort(): void {
        abortController.abort("user_abort");
      },
    };
  }

  const kernel: BookWorkspaceKernel = {
    book: {
      getMeta(): BookMetaView {
        const row = db
          .prepare(`SELECT id, title, world_charter, dirty_from_chapter FROM books LIMIT 1`)
          .get() as {
          id: string;
          title: string;
          world_charter: string;
          dirty_from_chapter: number | null;
        };
        return {
          id: row.id,
          title: row.title,
          worldCharter: row.world_charter,
          dirtyFromChapterSeq: row.dirty_from_chapter,
        };
      },

      updateMeta(input): void {
        db.transaction(() => {
          const cur = kernel.book.getMeta();
          const nextTitle = input.title !== undefined ? input.title.trim() || cur.title : cur.title;
          const nextCharter =
            input.worldCharter !== undefined ? input.worldCharter : cur.worldCharter;
          const nextDirty = input.clearDirtyWatermark ? null : cur.dirtyFromChapterSeq;
          db.prepare(
            `UPDATE books SET title = ?, world_charter = ?, dirty_from_chapter = ? WHERE id = ?`,
          ).run(nextTitle, nextCharter, nextDirty, cur.id);
          enqueueOutlineYamlProjection(db);
        })();
        scheduleIdlePipeline();
      },

      resolveQuarantine(input) {
        const q = db
          .prepare(`SELECT rel_path FROM fs_quarantine WHERE rel_path = ?`)
          .get(input.relPath) as { rel_path: string } | undefined;
        if (!q) return { ok: true };

        const fullPath = path.resolve(resolvedBookDir, input.relPath);
        if (input.strategy === "overwrite_disk_with_db") {
          if (fs.existsSync(fullPath)) {
            const bakPath = `${fullPath}.corrupt-${Date.now()}.bak`;
            fs.copyFileSync(fullPath, bakPath);
          }
          db.transaction(() => {
            db.prepare(`DELETE FROM fs_quarantine WHERE rel_path = ?`).run(input.relPath);
            enqueueOutlineYamlProjection(db);
            enqueueStylesYamlProjection(db);
          })();
          flushPendingOutboxSync(db, resolvedBookDir);
          return { ok: true };
        }

        db.prepare(`DELETE FROM fs_quarantine WHERE rel_path = ?`).run(input.relPath);
        return { ok: true };
      },
    },

    drafts: {
      sync(input: DraftSyncInput): DraftSyncResult {
        const result = db.transaction((): DraftSyncResult => {
          const row = db
            .prepare(
              `SELECT h.revision, h.min_retained_revision, h.last_client_op_id, h.content,
                      c.rel_md_path, c.seq_num, c.status
               FROM chapter_head h
               JOIN chapters c ON c.id = h.chapter_id
               WHERE h.chapter_id = ?`,
            )
            .get(input.chapterId) as
            | {
                revision: number;
                min_retained_revision: number;
                last_client_op_id: string | null;
                content: string;
                rel_md_path: string;
                seq_num: number;
                status: ChapterStatus;
              }
            | undefined;

          if (!row) {
            throw new Error(`Chapter "${input.chapterId}" not found`);
          }

          // utilityProcess 重启重连幂等去重
          if (row.last_client_op_id !== null && row.last_client_op_id === input.clientOpId) {
            return { ok: true, revision: row.revision };
          }

          if (input.baseRevision !== row.revision) {
            let externalChangesSinceBase: SerializedChangeSet | null = null;
            if (
              input.baseRevision < row.revision &&
              input.baseRevision >= row.min_retained_revision
            ) {
              const ops = db
                .prepare(
                  `SELECT changes_json FROM chapter_ops
                   WHERE chapter_id = ? AND revision > ? AND revision <= ?
                   ORDER BY revision ASC`,
                )
                .all(input.chapterId, input.baseRevision, row.revision) as Array<{
                changes_json: string;
              }>;
              if (ops.length > 0) {
                let composed = ChangeSet.fromJSON(JSON.parse(ops[0]!.changes_json));
                for (let i = 1; i < ops.length; i++) {
                  composed = composed.compose(
                    ChangeSet.fromJSON(JSON.parse(ops[i]!.changes_json)),
                  );
                }
                externalChangesSinceBase = composed.toJSON() as SerializedChangeSet;
              }
            }
            return {
              ok: false,
              conflict: {
                chapterId: input.chapterId,
                clientBaseRevision: input.baseRevision,
                serverRevision: row.revision,
                externalChangesSinceBase,
                serverContent: row.content,
              },
            };
          }

          const changeSet = ChangeSet.fromJSON(input.changes);
          const currentDoc = Text.of(row.content.split("\n"));
          if (changeSet.length !== currentDoc.length) {
            throw new RangeError(
              `ChangeSet base length (${changeSet.length}) does not match chapter "${input.chapterId}" UTF-16 length (${currentDoc.length})`,
            );
          }
          const nextContent = changeSet.apply(currentDoc).toString();
          const nextRevision = row.revision + 1;
          const nextHash = sha256Buffer(nextContent);
          const now = Date.now();

          const origin =
            input.appliedProposalIds && input.appliedProposalIds.length > 0
              ? "proposal"
              : input.scrapOps && input.scrapOps.some((s) => s.op === "consume_restored")
                ? "restore"
                : input.scrapOps && input.scrapOps.some((s) => s.op === "stash")
                  ? "scrap"
                  : "author";

          db.prepare(
            `INSERT INTO chapter_ops(chapter_id, revision, changes_json, origin, proposal_id, created_at)
             VALUES (?, ?, ?, ?, ?, ?)`,
          ).run(
            input.chapterId,
            nextRevision,
            JSON.stringify(input.changes),
            origin,
            input.appliedProposalIds?.[0] ?? null,
            now,
          );

          db.prepare(
            `UPDATE chapter_head
             SET revision = ?, last_client_op_id = ?, content = ?, content_hash = ?
             WHERE chapter_id = ?`,
          ).run(nextRevision, input.clientOpId, nextContent, nextHash, input.chapterId);

          if (input.appliedProposalIds) {
            for (const propId of input.appliedProposalIds) {
              const pRow = db
                .prepare(`SELECT group_id, group_mode FROM proposals WHERE id = ?`)
                .get(propId) as { group_id: string | null; group_mode: string } | undefined;
              db.prepare(
                `UPDATE proposals SET status = 'accepted', resolved_at = ? WHERE id = ?`,
              ).run(now, propId);
              if (pRow && pRow.group_id !== null && pRow.group_mode === "exclusive") {
                db.prepare(
                  `UPDATE proposals SET status = 'superseded', resolved_at = ?
                   WHERE group_id = ? AND id != ? AND status = 'pending'`,
                ).run(now, pRow.group_id, propId);
              }
            }
          }

          if (input.revertedProposalIds) {
            for (const propId of input.revertedProposalIds) {
              db.prepare(
                `UPDATE proposals SET status = 'reverted', resolved_at = ? WHERE id = ? AND status = 'accepted'`,
              ).run(now, propId);
            }
          }

          if (input.scrapOps) {
            for (const op of input.scrapOps) {
              if (op.op === "stash") {
                db.prepare(
                  `INSERT OR REPLACE INTO scrapyard_clips(id, source_chapter_id, source_revision, text, note, created_at)
                   VALUES (?, ?, ?, ?, ?, ?)`,
                ).run(op.clipId, input.chapterId, nextRevision, op.text, op.note ?? null, now);
              } else if (op.op === "consume_restored") {
                db.prepare(`DELETE FROM scrapyard_clips WHERE id = ?`).run(op.clipId);
              }
            }
          }

          // 若修改的是已封章旧稿且实质内容变化，自动标脏直接血缘并更新下游水位线
          const summaryRow = db
            .prepare(`SELECT sealed_hash FROM chapter_summaries WHERE chapter_id = ?`)
            .get(input.chapterId) as { sealed_hash: Buffer } | undefined;
          if (summaryRow && !summaryRow.sealed_hash.equals(nextHash)) {
            db.prepare(`UPDATE chapter_summaries SET is_stale = 1 WHERE chapter_id = ?`).run(
              input.chapterId,
            );
            db.prepare(
              `UPDATE codex_progressions SET is_stale = 1 WHERE source_chapter_id = ?`,
            ).run(input.chapterId);
            db.prepare(
              `UPDATE books SET dirty_from_chapter = CASE
                 WHEN dirty_from_chapter IS NULL OR dirty_from_chapter > ? THEN ?
                 ELSE dirty_from_chapter
               END`,
            ).run(row.seq_num, row.seq_num);
          }

          enqueueOutboxProjection(db, row.rel_md_path, nextContent);

          // 安全裁剪过旧的非提案历史操作日志，严守 pending 提案 base_revision 下界
          const minPendingRow = db
            .prepare(
              `SELECT MIN(base_revision) AS min_rev FROM proposals
               WHERE chapter_id = ? AND status = 'pending' AND base_revision IS NOT NULL`,
            )
            .get(input.chapterId) as { min_rev: number | null };
          const safePruneCeiling = Math.min(
            nextRevision - 500,
            minPendingRow.min_rev ?? nextRevision,
          );
          if (safePruneCeiling > row.min_retained_revision) {
            db.prepare(
              `DELETE FROM chapter_ops WHERE chapter_id = ? AND revision <= ? AND proposal_id IS NULL`,
            ).run(input.chapterId, safePruneCeiling);
            db.prepare(
              `UPDATE chapter_head SET min_retained_revision = ? WHERE chapter_id = ?`,
            ).run(safePruneCeiling, input.chapterId);
          }

          return { ok: true, revision: nextRevision };
        })();

        if (result.ok) {
          scheduleIdlePipeline(input.chapterId);
        }
        return result;
      },

      reconnectHandshake(openChapters) {
        const out: Record<
          string,
          { revision: number; lastClientOpId: string | null; contentHashHex: string }
        > = {};
        const stmt = db.prepare(
          `SELECT revision, last_client_op_id, content_hash FROM chapter_head WHERE chapter_id = ?`,
        );
        for (const ch of openChapters) {
          const row = stmt.get(ch.chapterId) as
            | { revision: number; last_client_op_id: string | null; content_hash: Buffer }
            | undefined;
          if (row) {
            out[ch.chapterId] = {
              revision: row.revision,
              lastClientOpId: row.last_client_op_id,
              contentHashHex: row.content_hash.toString("hex"),
            };
          }
        }
        return out;
      },

      getChapter(chapterId: string): ChapterDetailView {
        const indexed = ensureChapterIndexed(chapterId);
        const row = db
          .prepare(
            `SELECT c.id, c.volume_id, c.seq_num, c.rel_md_path, c.title, c.pov_entity_id, c.pov_mode,
                    c.active_style_id, c.status, h.revision, h.indexed_revision, h.last_client_op_id,
                    h.content, h.content_hash, s.summary_120, s.is_stale
             FROM chapters c
             JOIN chapter_head h ON h.chapter_id = c.id
             LEFT JOIN chapter_summaries s ON s.chapter_id = c.id
             WHERE c.id = ?`,
          )
          .get(chapterId) as
          | {
              id: string;
              volume_id: string;
              seq_num: number;
              rel_md_path: string;
              title: string;
              pov_entity_id: string | null;
              pov_mode: PovMode;
              active_style_id: string | null;
              status: ChapterStatus;
              revision: number;
              indexed_revision: number;
              last_client_op_id: string | null;
              content: string;
              content_hash: Buffer;
              summary_120: string | null;
              is_stale: number | null;
            }
          | undefined;

        if (!row) {
          throw new Error(`Chapter "${chapterId}" not found`);
        }

        return {
          id: row.id,
          volumeId: row.volume_id,
          seqNum: row.seq_num,
          relMdPath: row.rel_md_path,
          title: row.title,
          povEntityId: row.pov_entity_id,
          povMode: row.pov_mode,
          activeStyleId: row.active_style_id,
          status: row.status,
          revision: row.revision,
          charCountU16: countNonWhitespaceChars(row.content),
          isSummaryStale: row.is_stale === 1,
          content: row.content,
          contentHashHex: row.content_hash.toString("hex"),
          indexedRevision: row.indexed_revision,
          lastClientOpId: row.last_client_op_id,
          summary120: row.summary_120,
          diagnostics: indexed?.diagnostics ?? [],
        };
      },

      async auditDirtyParagraphs(input): Promise<GateDiagnosticUtf16[]> {
        const res = ensureChapterIndexed(input.chapterId);
        return res?.diagnostics ?? [];
      },
    },

    chapters: {
      list(): ChapterListItem[] {
        const rows = db
          .prepare(
            `SELECT c.id, c.volume_id, c.seq_num, c.rel_md_path, c.title, c.pov_entity_id,
                    c.pov_mode, c.active_style_id, c.status, h.revision, h.content, s.is_stale
             FROM chapters c
             JOIN chapter_head h ON h.chapter_id = c.id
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
          pov_mode: PovMode;
          active_style_id: string | null;
          status: ChapterStatus;
          revision: number;
          content: string;
          is_stale: number | null;
        }>;

        return rows.map((r) => ({
          id: r.id,
          volumeId: r.volume_id,
          seqNum: r.seq_num,
          relMdPath: r.rel_md_path,
          title: r.title,
          povEntityId: r.pov_entity_id,
          povMode: r.pov_mode,
          activeStyleId: r.active_style_id,
          status: r.status,
          revision: r.revision,
          charCountU16: countNonWhitespaceChars(r.content),
          isSummaryStale: r.is_stale === 1,
        }));
      },

      create(input): ChapterListItem {
        const item = db.transaction((): ChapterListItem => {
          const vol = db
            .prepare(`SELECT id, seq_num FROM volumes WHERE id = ?`)
            .get(input.volumeId) as { id: string; seq_num: number } | undefined;
          if (!vol) {
            throw new Error(`Volume "${input.volumeId}" not found`);
          }
          const maxRow = db
            .prepare(`SELECT COALESCE(MAX(seq_num), 0) AS max_seq FROM chapters`)
            .get() as { max_seq: number };
          const seqNum = maxRow.max_seq + 1;
          const id = `ch-${String(seqNum).padStart(3, "0")}`;
          const volFolder = `vol-${String(vol.seq_num).padStart(2, "0")}`;
          const relMdPath = `manuscript/${volFolder}/${id}.md`;
          const emptyHash = sha256Buffer("");

          db.prepare(
            `INSERT INTO chapters(id, volume_id, seq_num, rel_md_path, title, pov_entity_id, pov_mode, status)
             VALUES (?, ?, ?, ?, ?, ?, 'third_limited', 'draft')`,
          ).run(id, vol.id, seqNum, relMdPath, input.title.trim() || `第 ${seqNum} 章`, input.povEntityId ?? null);

          db.prepare(
            `INSERT INTO chapter_head(chapter_id, revision, indexed_revision, content, content_hash)
             VALUES (?, 0, 0, '', ?)`,
          ).run(id, emptyHash);

          enqueueOutboxProjection(db, relMdPath, "");
          enqueueOutlineYamlProjection(db);

          return {
            id,
            volumeId: vol.id,
            seqNum,
            relMdPath,
            title: input.title.trim() || `第 ${seqNum} 章`,
            povEntityId: input.povEntityId ?? null,
            povMode: "third_limited",
            activeStyleId: null,
            status: "draft",
            revision: 0,
            charCountU16: 0,
            isSummaryStale: false,
          };
        })();

        scheduleIdlePipeline(item.id);
        return item;
      },

      setMeta(input): void {
        db.transaction(() => {
          const existing = db
            .prepare(`SELECT title, pov_entity_id, pov_mode, active_style_id FROM chapters WHERE id = ?`)
            .get(input.chapterId) as
            | {
                title: string;
                pov_entity_id: string | null;
                pov_mode: PovMode;
                active_style_id: string | null;
              }
            | undefined;
          if (!existing) {
            throw new Error(`Chapter "${input.chapterId}" not found`);
          }
          db.prepare(
            `UPDATE chapters
             SET title = ?, pov_entity_id = ?, pov_mode = ?, active_style_id = ?
             WHERE id = ?`,
          ).run(
            input.title !== undefined ? input.title : existing.title,
            input.povEntityId !== undefined ? input.povEntityId : existing.pov_entity_id,
            input.povMode !== undefined ? input.povMode : existing.pov_mode,
            input.activeStyleId !== undefined ? input.activeStyleId : existing.active_style_id,
            input.chapterId,
          );
          enqueueOutlineYamlProjection(db);
        })();
        diagnosticsCache.delete(input.chapterId);
        scheduleIdlePipeline(input.chapterId);
      },

      acknowledgeMinorEdit(chapterId: string) {
        const dirtyFromChapterSeq = db.transaction(() => {
          const head = db
            .prepare(`SELECT content_hash FROM chapter_head WHERE chapter_id = ?`)
            .get(chapterId) as { content_hash: Buffer } | undefined;
          if (!head) throw new Error(`Chapter "${chapterId}" not found`);
          db.prepare(
            `UPDATE chapter_summaries SET sealed_hash = ?, is_stale = 0 WHERE chapter_id = ?`,
          ).run(head.content_hash, chapterId);
          db.prepare(
            `UPDATE codex_progressions SET sealed_hash = ?, is_stale = 0 WHERE source_chapter_id = ?`,
          ).run(head.content_hash, chapterId);
          const minStale = db
            .prepare(
              `SELECT MIN(c.seq_num) AS min_seq
               FROM chapter_summaries s
               JOIN chapters c ON c.id = s.chapter_id
               WHERE s.is_stale = 1`,
            )
            .get() as { min_seq: number | null };
          db.prepare(`UPDATE books SET dirty_from_chapter = ?`).run(minStale.min_seq);
          return minStale.min_seq;
        })();
        emit({ type: "dirty_watermark_changed", dirtyFromChapterSeq });
        return { dirtyFromChapterSeq };
      },
    },

    codex: {
      listEntities(atChapterSeq?: number): CodexEntityView[] {
        return listEntitiesAtSlice(atChapterSeq);
      },

      upsertEntity(input: CodexEntityInput): { entityId: string } {
        const entityId =
          input.id && input.id.trim().length > 0 ? input.id.trim() : `ent_${uuidv7().slice(-12)}`;
        db.transaction(() => {
          db.prepare(
            `INSERT INTO codex_entities(
               id, kind, name, aliases_json, allow_substring, exclude_patterns_json,
               is_reserved_protagonist, token_weight, voice_profile_json
             ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
             ON CONFLICT(id) DO UPDATE SET
               kind = excluded.kind,
               name = excluded.name,
               aliases_json = excluded.aliases_json,
               allow_substring = excluded.allow_substring,
               exclude_patterns_json = excluded.exclude_patterns_json,
               is_reserved_protagonist = excluded.is_reserved_protagonist,
               token_weight = excluded.token_weight,
               voice_profile_json = excluded.voice_profile_json`,
          ).run(
            entityId,
            input.kind,
            input.name.trim(),
            JSON.stringify(input.aliases ?? []),
            input.allowSubstring ? 1 : 0,
            JSON.stringify(input.excludePatterns ?? []),
            input.isReservedProtagonist ? 1 : 0,
            input.tokenWeight ?? 1.0,
            input.voiceProfile ? JSON.stringify(input.voiceProfile) : null,
          );
          enqueueCodexEntityYamlProjection(db, entityId);
        })();

        refreshEntityDictionary();
        scheduleIdlePipeline();
        return { entityId };
      },

      addProgression(input: CodexProgressionInput) {
        ensureAllDirtyChaptersIndexed();
        const progressionId =
          input.id && input.id.trim().length > 0
            ? input.id.trim()
            : `${input.entityId}@ch${input.effectiveChapter}`;
        const cleanedHiddenTruth =
          input.hiddenTruth !== undefined && input.hiddenTruth !== null && input.hiddenTruth.trim().length > 0
            ? input.hiddenTruth.trim()
            : null;
        const canaries = (input.spoilerCanaryTerms ?? [])
          .map((t) => t.trim())
          .filter((t) => Array.from(t).length >= 2);

        const warnings: Array<{ term: string; publicHitCount: number }> = [];
        const publicCap =
          input.unlockChapter !== undefined && input.unlockChapter !== null
            ? input.unlockChapter - 1
            : input.effectiveChapter;

        // 保存时即时 FTS5 预检前文与公开实体名/别名，防止作者将已公开高频词误设为底牌熔断词
        const publicNames = db
          .prepare(`SELECT name, aliases_json FROM codex_entities`)
          .all() as Array<{ name: string; aliases_json: string }>;

        for (const term of canaries) {
          let hits = 0;
          for (const ent of publicNames) {
            if (ent.name === term || (JSON.parse(ent.aliases_json) as string[]).includes(term)) {
              hits++;
            }
          }
          const ftsQuery = tokenizer.buildFtsMatchQuery(term);
          if (ftsQuery !== null && publicCap >= 1) {
            const rows = db
              .prepare(
                `SELECT cp.raw_text
                 FROM paragraph_fts
                 JOIN chapter_paragraphs cp ON cp.rowid_id = paragraph_fts.rowid
                 JOIN chapters c ON c.id = cp.chapter_id
                 WHERE paragraph_fts MATCH ? AND c.seq_num <= ?`,
              )
              .all(ftsQuery, publicCap) as Array<{ raw_text: string }>;
            for (const r of rows) {
              if (r.raw_text.includes(term)) hits++;
            }
          }
          if (hits > 0) {
            warnings.push({ term, publicHitCount: hits });
          }
        }

        db.transaction(() => {
          db.prepare(
            `INSERT INTO codex_progressions(
               id, entity_id, effective_chapter, lifecycle, state_summary, visibility_scope,
               known_by_entity_ids_json, hidden_truth, spoiler_canary_terms_json,
               acting_directive, unlock_chapter, source_chapter_id, is_stale
             ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0)
             ON CONFLICT(entity_id, effective_chapter) DO UPDATE SET
               lifecycle = excluded.lifecycle,
               state_summary = excluded.state_summary,
               visibility_scope = excluded.visibility_scope,
               known_by_entity_ids_json = excluded.known_by_entity_ids_json,
               hidden_truth = excluded.hidden_truth,
               spoiler_canary_terms_json = excluded.spoiler_canary_terms_json,
               acting_directive = excluded.acting_directive,
               unlock_chapter = excluded.unlock_chapter,
               source_chapter_id = excluded.source_chapter_id,
               is_stale = 0`,
          ).run(
            progressionId,
            input.entityId,
            input.effectiveChapter,
            input.lifecycle ?? "active",
            input.stateSummary.trim(),
            input.visibilityScope ?? "public",
            JSON.stringify(input.knownByEntityIds ?? []),
            cleanedHiddenTruth,
            JSON.stringify(canaries),
            input.actingDirective ?? null,
            input.unlockChapter ?? null,
            input.sourceChapterId ?? null,
          );
          enqueueCodexEntityYamlProjection(db, input.entityId);
        })();

        scheduleIdlePipeline();
        return {
          progressionId,
          canaryPublicHitsWarning: warnings,
        };
      },

      upsertRelation(input: EntityRelationInput) {
        const relationId =
          input.id ??
          `rel_${sha256Hex(`${input.fromEntityId}:${input.toEntityId}:${input.relationKind}:${input.validFromCh}`).slice(0, 12)}`;
        db.transaction(() => {
          db.prepare(
            `INSERT OR REPLACE INTO entity_relations(
               id, from_entity_id, to_entity_id, relation_kind, label, cascade_trigger, valid_from_ch, valid_to_ch
             ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
          ).run(
            relationId,
            input.fromEntityId,
            input.toEntityId,
            input.relationKind,
            input.label,
            input.cascadeTrigger ? 1 : 0,
            input.validFromCh,
            input.validToCh ?? null,
          );
          enqueueCodexEntityYamlProjection(db, input.fromEntityId);
        })();
        scheduleIdlePipeline();
        return { relationId };
      },

      saveGraphLayout(positions): void {
        const stmt = db.prepare(
          `INSERT OR REPLACE INTO graph_layout(entity_id, x, y) VALUES (?, ?, ?)`,
        );
        db.transaction(() => {
          for (const pos of positions) {
            stmt.run(pos.entityId, pos.x, pos.y);
          }
        })();
      },

      async getTemporalGraph(): Promise<TemporalGraphPayload> {
        const entities = db
          .prepare(
            `SELECT e.id, e.name, e.kind, e.token_weight, g.x, g.y
             FROM codex_entities e
             LEFT JOIN graph_layout g ON g.entity_id = e.id`,
          )
          .all() as Array<{
          id: string;
          name: string;
          kind: CodexEntityKind;
          token_weight: number;
          x: number | null;
          y: number | null;
        }>;

        const progStmt = db.prepare(
          `SELECT effective_chapter, lifecycle, state_summary, unlock_chapter, hidden_truth, spoiler_canary_terms_json
           FROM codex_progressions
           WHERE entity_id = ?
           ORDER BY effective_chapter ASC`,
        );

        const nodes = entities.map((e) => {
          const progs = progStmt.all(e.id) as Array<{
            effective_chapter: number;
            lifecycle: CodexEntityLifecycle;
            state_summary: string;
            unlock_chapter: number | null;
            hidden_truth: string | null;
            spoiler_canary_terms_json: string;
          }>;
          return {
            entityId: e.id,
            name: e.name,
            kind: e.kind,
            tokenWeight: e.token_weight,
            x: e.x,
            y: e.y,
            progressions: progs.map((p) => ({
              effectiveChapter: p.effective_chapter,
              lifecycle: p.lifecycle,
              stateSummary: p.state_summary,
              hasLockedSpoiler:
                p.unlock_chapter !== null &&
                (p.hidden_truth !== null || p.spoiler_canary_terms_json !== "[]"),
            })),
          };
        });

        const edges = db
          .prepare(
            `SELECT id, from_entity_id AS fromEntityId, to_entity_id AS toEntityId,
                    relation_kind AS relationKind, label, cascade_trigger, valid_from_ch AS validFromCh, valid_to_ch AS validToCh
             FROM entity_relations`,
          )
          .all() as Array<{
          id: string;
          fromEntityId: string;
          toEntityId: string;
          relationKind: string;
          label: string;
          cascade_trigger: number;
          validFromCh: number;
          validToCh: number | null;
        }>;

        return {
          nodes,
          edges: edges.map((e) => ({
            ...e,
            cascadeTrigger: e.cascade_trigger === 1,
          })),
        };
      },

      async getAppearanceHeatmap(range): Promise<HeatmapMatrixPayload> {
        ensureAllDirtyChaptersIndexed(range.toSeq);
        const entities = db
          .prepare(`SELECT id, name, kind FROM codex_entities ORDER BY is_reserved_protagonist DESC, token_weight DESC`)
          .all() as Array<{ id: string; name: string; kind: CodexEntityKind }>;

        const mentionStmt = db.prepare(
          `SELECT c.seq_num, m.mentions, m.speaking_lines, m.is_key_event
           FROM entity_mentions m
           JOIN chapters c ON c.id = m.chapter_id
           WHERE m.entity_id = ? AND c.seq_num >= ? AND c.seq_num <= ?
           ORDER BY c.seq_num ASC`,
        );

        const rows = entities.map((e) => {
          const cells = (
            mentionStmt.all(e.id, range.fromSeq, range.toSeq) as Array<{
              seq_num: number;
              mentions: number;
              speaking_lines: number;
              is_key_event: number;
            }>
          ).map((c) => ({
            chapterSeq: c.seq_num,
            mentions: c.mentions,
            speakingLines: c.speaking_lines,
            isKeyEvent: c.is_key_event === 1,
          }));

          const lastActiveSeq =
            cells.length > 0 ? cells[cells.length - 1]!.chapterSeq : range.fromSeq - 1;
          return {
            entityId: e.id,
            name: e.name,
            kind: e.kind,
            cells,
            trailingDropoutChapters: Math.max(0, range.toSeq - lastActiveSeq),
          };
        });

        return { fromSeq: range.fromSeq, toSeq: range.toSeq, rows };
      },
    },

    outline: {
      listVolumes(): VolumeView[] {
        const rows = db
          .prepare(`SELECT id, seq_num, title, braindump_text, arc_steps_json FROM volumes ORDER BY seq_num ASC`)
          .all() as Array<{
          id: string;
          seq_num: number;
          title: string;
          braindump_text: string;
          arc_steps_json: string;
        }>;
        return rows.map((r) => ({
          id: r.id,
          seqNum: r.seq_num,
          title: r.title,
          braindumpText: r.braindump_text,
          arcSteps: JSON.parse(r.arc_steps_json),
        }));
      },

      getVolume(volumeId: string): VolumeView {
        const v = kernel.outline.listVolumes().find((x) => x.id === volumeId);
        if (!v) throw new Error(`Volume "${volumeId}" not found`);
        return v;
      },

      upsertVolume(input: VolumeInput): { volumeId: string } {
        const volumeId =
          input.id && input.id.trim().length > 0
            ? input.id.trim()
            : `vol-${String(input.seqNum).padStart(2, "0")}`;
        db.transaction(() => {
          db.prepare(
            `INSERT INTO volumes(id, seq_num, title, braindump_text, arc_steps_json)
             VALUES (?, ?, ?, ?, ?)
             ON CONFLICT(id) DO UPDATE SET
               seq_num = excluded.seq_num,
               title = excluded.title,
               braindump_text = excluded.braindump_text,
               arc_steps_json = excluded.arc_steps_json`,
          ).run(
            volumeId,
            input.seqNum,
            input.title,
            input.braindumpText ?? "",
            JSON.stringify(input.arcSteps ?? []),
          );
          enqueueOutlineYamlProjection(db);
        })();
        scheduleIdlePipeline();
        return { volumeId };
      },

      getVolumeDigest(volumeId: string): VolumeDigestView | null {
        const r = db
          .prepare(`SELECT volume_id, digest_600, source_hash, is_stale FROM volume_digests WHERE volume_id = ?`)
          .get(volumeId) as
          | { volume_id: string; digest_600: string; source_hash: Buffer; is_stale: number }
          | undefined;
        if (!r) return null;
        return {
          volumeId: r.volume_id,
          digest600: r.digest_600,
          sourceHashHex: r.source_hash.toString("hex"),
          isStale: r.is_stale === 1,
        };
      },

      listVolumeActDigests(volumeId: string): VolumeActDigestView[] {
        const rows = db
          .prepare(
            `SELECT volume_id, from_chapter_seq, to_chapter_seq, digest_300, is_stale
             FROM volume_act_digests WHERE volume_id = ? ORDER BY from_chapter_seq ASC`,
          )
          .all(volumeId) as Array<{
          volume_id: string;
          from_chapter_seq: number;
          to_chapter_seq: number;
          digest_300: string;
          is_stale: number;
        }>;
        return rows.map((r) => ({
          volumeId: r.volume_id,
          fromChapterSeq: r.from_chapter_seq,
          toChapterSeq: r.to_chapter_seq,
          digest300: r.digest_300,
          isStale: r.is_stale === 1,
        }));
      },

      getPlotMatrix(volumeId: string): PlotMatrixView {
        const volume = kernel.outline.getVolume(volumeId);
        const chapters = kernel.chapters.list().filter((c) => c.volumeId === volumeId);
        const threads = (
          db
            .prepare(
              `SELECT id, volume_id AS volumeId, name, kind, dropout_warn_chapters AS dropoutWarnChapters
               FROM plot_threads WHERE volume_id = ? ORDER BY id ASC`,
            )
            .all(volumeId) as Array<{
            id: string;
            volumeId: string;
            name: string;
            kind: PlotThreadKind;
            dropoutWarnChapters: number;
          }>
        );
        const beats = (
          db
            .prepare(
              `SELECT b.id, b.chapter_id AS chapterId, b.thread_id AS threadId, b.summary, b.status
               FROM beats b
               JOIN chapters c ON c.id = b.chapter_id
               WHERE c.volume_id = ?`,
            )
            .all(volumeId) as Array<{
            id: string;
            chapterId: string;
            threadId: string;
            summary: string;
            status: "planned" | "drafting" | "sealed";
          }>
        );
        return { volume, chapters, threads, beats };
      },

      upsertThread(input: PlotThreadInput) {
        const threadId = input.id ?? `th_${uuidv7().slice(-10)}`;
        db.transaction(() => {
          db.prepare(
            `INSERT OR REPLACE INTO plot_threads(id, volume_id, name, kind, dropout_warn_chapters)
             VALUES (?, ?, ?, ?, ?)`,
          ).run(threadId, input.volumeId, input.name, input.kind, input.dropoutWarnChapters ?? 8);
          enqueueOutlineYamlProjection(db);
        })();
        scheduleIdlePipeline();
        return { threadId };
      },

      upsertBeat(input: BeatInput) {
        const beatId = `${input.chapterId}__${input.threadId}`;
        db.transaction(() => {
          db.prepare(
            `INSERT INTO beats(id, chapter_id, thread_id, summary, status)
             VALUES (?, ?, ?, ?, ?)
             ON CONFLICT(chapter_id, thread_id) DO UPDATE SET
               summary = excluded.summary,
               status = excluded.status`,
          ).run(beatId, input.chapterId, input.threadId, input.summary, input.status ?? "planned");
          enqueueOutlineYamlProjection(db);
        })();
        scheduleIdlePipeline();
        return { beatId };
      },

      listForeshadows(): ForeshadowView[] {
        return db
          .prepare(
            `SELECT id, thread_id AS threadId, planted_ch AS plantedCh,
                    due_from_ch AS dueFromCh, due_to_ch AS dueToCh,
                    resolved_ch AS resolvedCh, description
             FROM foreshadows ORDER BY planted_ch ASC`,
          )
          .all() as ForeshadowView[];
      },

      upsertForeshadow(input: ForeshadowInput) {
        const foreshadowId = input.id ?? `fs_${uuidv7().slice(-10)}`;
        db.transaction(() => {
          db.prepare(
            `INSERT OR REPLACE INTO foreshadows(id, thread_id, planted_ch, due_from_ch, due_to_ch, resolved_ch, description)
             VALUES (?, ?, ?, ?, ?, ?, ?)`,
          ).run(
            foreshadowId,
            input.threadId ?? null,
            input.plantedCh,
            input.dueFromCh,
            input.dueToCh,
            input.resolvedCh ?? null,
            input.description,
          );
          enqueueOutlineYamlProjection(db);
        })();
        scheduleIdlePipeline();
        return { foreshadowId };
      },
    },

    styles: {
      listProfiles(): StyleProfileView[] {
        const rows = db
          .prepare(
            `SELECT id, name, few_shot_samples, scene_exemplars_json, stylometry_target_json, directives, banned_terms_json
             FROM style_profiles ORDER BY id ASC`,
          )
          .all() as Array<{
          id: string;
          name: string;
          few_shot_samples: string;
          scene_exemplars_json: string;
          stylometry_target_json: string | null;
          directives: string;
          banned_terms_json: string;
        }>;
        return rows.map((r) => ({
          id: r.id,
          name: r.name,
          fewShotSamples: r.few_shot_samples,
          sceneExemplars: JSON.parse(r.scene_exemplars_json),
          stylometryTarget: r.stylometry_target_json ? JSON.parse(r.stylometry_target_json) : null,
          directives: r.directives,
          bannedTerms: JSON.parse(r.banned_terms_json),
        }));
      },

      upsertProfile(input: StyleProfileInput) {
        const styleId = input.id ?? `style_${uuidv7().slice(-10)}`;
        const blueprint =
          input.stylometryTarget !== undefined
            ? input.stylometryTarget
            : computeStylometry(input.fewShotSamples);
        db.transaction(() => {
          db.prepare(
            `INSERT OR REPLACE INTO style_profiles(
               id, name, few_shot_samples, scene_exemplars_json, stylometry_target_json, directives, banned_terms_json
             ) VALUES (?, ?, ?, ?, ?, ?, ?)`,
          ).run(
            styleId,
            input.name,
            input.fewShotSamples,
            JSON.stringify(input.sceneExemplars ?? {}),
            blueprint ? JSON.stringify(blueprint) : null,
            input.directives,
            JSON.stringify(input.bannedTerms ?? []),
          );
          enqueueStylesYamlProjection(db);
        })();
        diagnosticsCache.clear();
        scheduleIdlePipeline();
        return { styleId };
      },

      computeStylometry(sampleText: string) {
        return computeStylometry(sampleText);
      },

      listRedactionRules(): RedactionRuleView[] {
        return db
          .prepare(
            `SELECT id, term, replacement, platform_scope AS platformScope FROM redaction_rules ORDER BY id ASC`,
          )
          .all() as Array<{
          id: string;
          term: string;
          replacement: string;
          platformScope: PlatformRedactionScope;
        }>;
      },

      upsertRedactionRule(input: RedactionRuleInput) {
        const ruleId = input.id ?? `red_${uuidv7().slice(-10)}`;
        db.transaction(() => {
          db.prepare(
            `INSERT OR REPLACE INTO redaction_rules(id, term, replacement, platform_scope)
             VALUES (?, ?, ?, ?)`,
          ).run(ruleId, input.term.trim(), input.replacement, input.platformScope ?? "all");
          enqueueStylesYamlProjection(db);
        })();
        diagnosticsCache.clear();
        scheduleIdlePipeline();
        return { ruleId };
      },
    },

    scrapyard: {
      list(chapterId?: string): ScrapyardClipView[] {
        const sql = chapterId
          ? `SELECT id, source_chapter_id AS sourceChapterId, source_revision AS sourceRevision,
                    text, note, created_at AS createdAt
             FROM scrapyard_clips WHERE source_chapter_id = ? ORDER BY created_at DESC`
          : `SELECT id, source_chapter_id AS sourceChapterId, source_revision AS sourceRevision,
                    text, note, created_at AS createdAt
             FROM scrapyard_clips ORDER BY created_at DESC`;
        return (chapterId ? db.prepare(sql).all(chapterId) : db.prepare(sql).all()) as ScrapyardClipView[];
      },
    },

    search: {
      queryManuscript(query, opts) {
        return searchManuscriptInternal(query, opts);
      },
    },

    skills: {
      list(filter?: { scope?: SkillMountScope; model?: ModelCapabilities }): SkillDescriptor[] {
        const all: SkillDescriptor[] = [
          ...BUILTIN_SKILL_DESCRIPTORS,
          ...Array.from(approvedSkills.values()).map((s) => s.descriptor),
        ];
        return all.filter((d) => {
          if (filter?.scope && d.scope !== filter.scope) return false;
          if (filter?.model) {
            if (d.requiresTools && !filter.model.supportsTools) return false;
            if (filter.model.contextWindow < d.minContextWindow) return false;
          }
          return true;
        });
      },

      listRuns(opts?: { chapterId?: string; limit?: number }): RunLogView[] {
        const limit = opts?.limit ?? 30;
        const rows = (
          opts?.chapterId
            ? db
                .prepare(
                  `SELECT run_id, skill_id, skill_source_hash, chapter_id, directive, answer_text, trace_json, created_at
                   FROM run_log WHERE chapter_id = ? ORDER BY created_at DESC LIMIT ?`,
                )
                .all(opts.chapterId, limit)
            : db
                .prepare(
                  `SELECT run_id, skill_id, skill_source_hash, chapter_id, directive, answer_text, trace_json, created_at
                   FROM run_log ORDER BY created_at DESC LIMIT ?`,
                )
                .all(limit)
        ) as Array<{
          run_id: string;
          skill_id: string;
          skill_source_hash: string | null;
          chapter_id: string | null;
          directive: string | null;
          answer_text: string | null;
          trace_json: string;
          created_at: number;
        }>;

        return rows.map((r) => ({
          runId: r.run_id,
          skillId: r.skill_id,
          skillSourceHash: r.skill_source_hash,
          chapterId: r.chapter_id,
          directive: r.directive,
          answerText: r.answer_text,
          trace: JSON.parse(r.trace_json) as ContextTrace,
          createdAt: r.created_at,
        }));
      },

      async approveExternal(skillPath, grants) {
        const parsed = installExternalSkillToContentAddressableStore(
          skillPath,
          grants,
          deps.globalSkillsDir,
        );
        approvedSkills.set(parsed.descriptor.id, parsed);
        return { skillHash: parsed.descriptor.sourceHash! };
      },

      invoke(input: SkillInvokeInput): SkillRunHandle {
        return startSkillRunWithId(`run_${uuidv7()}`, input);
      },
    },

    proposals: {
      listPending(chapterId?: string): ProposalView[] {
        const rows = (
          chapterId
            ? db
                .prepare(
                  `SELECT id, run_id, group_id, group_mode, kind, schema_version, chapter_id,
                          base_revision, payload_json, status, revert_invalidated_by_external,
                          created_at, resolved_at
                   FROM proposals WHERE status = 'pending' AND chapter_id = ? ORDER BY created_at DESC`,
                )
                .all(chapterId)
            : db
                .prepare(
                  `SELECT id, run_id, group_id, group_mode, kind, schema_version, chapter_id,
                          base_revision, payload_json, status, revert_invalidated_by_external,
                          created_at, resolved_at
                   FROM proposals WHERE status = 'pending' ORDER BY created_at DESC`,
                )
                .all()
        ) as Array<{
          id: string;
          run_id: string;
          group_id: string | null;
          group_mode: "single" | "exclusive";
          kind: string;
          schema_version: 1;
          chapter_id: string | null;
          base_revision: number | null;
          payload_json: string;
          status: ProposalView["status"];
          revert_invalidated_by_external: number;
          created_at: number;
          resolved_at: number | null;
        }>;

        return rows.map((r) => ({
          id: r.id,
          runId: r.run_id,
          groupId: r.group_id,
          groupMode: r.group_mode,
          schemaVersion: 1 as const,
          status: r.status,
          revertInvalidatedByExternal: r.revert_invalidated_by_external === 1,
          createdAt: r.created_at,
          resolvedAt: r.resolved_at,
          kind: r.kind as "prose_patch",
          chapterId: r.chapter_id ?? "",
          baseRevision: r.base_revision ?? 0,
          payload: JSON.parse(r.payload_json),
          items: [] as const,
        }));
      },

      resolve(input): ProposalResolveResult {
        return db.transaction((): ProposalResolveResult => {
          const prop = db
            .prepare(`SELECT id, kind, status, group_id, group_mode FROM proposals WHERE id = ?`)
            .get(input.proposalId) as
            | {
                id: string;
                kind: string;
                status: string;
                group_id: string | null;
                group_mode: string;
              }
            | undefined;
          if (!prop || prop.status !== "pending") {
            return { ok: false, reason: "ALREADY_RESOLVED" };
          }

          const now = Date.now();
          if (input.action === "discard") {
            db.prepare(`UPDATE proposals SET status = 'discarded', resolved_at = ? WHERE id = ?`).run(
              now,
              prop.id,
            );
            return { ok: true };
          }

          // 单章正文提案必须经由 CM6 唯一写者通过 drafts.sync({ appliedProposalIds }) 采纳
          if (prop.kind === "prose_patch") {
            return { ok: false, reason: "REQUIRES_CM6_DRAFT_SYNC" };
          }

          const updatedChapterRevisions: Record<string, number> = {};
          if (input.openChapterEnvelopes && input.openChapterEnvelopes.length > 0) {
            for (const env of input.openChapterEnvelopes) {
              const syncRes = applyEnvelopeInsideTx(db, env);
              if (!syncRes.ok) {
                return {
                  ok: false,
                  reason: "STALE_CONFLICT",
                  conflictChapterId: env.chapterId,
                };
              }
              updatedChapterRevisions[env.chapterId] = syncRes.revision;
            }
          }

          db.prepare(`UPDATE proposals SET status = 'accepted', resolved_at = ? WHERE id = ?`).run(
            now,
            prop.id,
          );
          if (prop.group_id !== null && prop.group_mode === "exclusive") {
            db.prepare(
              `UPDATE proposals SET status = 'superseded', resolved_at = ?
               WHERE group_id = ? AND id != ? AND status = 'pending'`,
            ).run(now, prop.group_id, prop.id);
          }

          return { ok: true, updatedChapterRevisions };
        }).immediate();
      },

      revert(proposalId: string): ProposalRevertResult {
        return db.transaction((): ProposalRevertResult => {
          const prop = db
            .prepare(`SELECT status, revert_invalidated_by_external FROM proposals WHERE id = ?`)
            .get(proposalId) as
            | { status: string; revert_invalidated_by_external: number }
            | undefined;
          if (!prop || prop.status !== "accepted") {
            return { ok: false, reason: "NOT_ACCEPTED" };
          }
          if (prop.revert_invalidated_by_external === 1) {
            return { ok: false, reason: "INVALIDATED_BY_EXTERNAL_GIT" };
          }
          db.prepare(`UPDATE proposals SET status = 'reverted', resolved_at = ? WHERE id = ?`).run(
            Date.now(),
            proposalId,
          );
          return { ok: true };
        })();
      },
    },

    jobs: {
      listIncompleteJobs(): BackgroundJobView[] {
        const rows = db
          .prepare(
            `SELECT job_id, kind, status, cursor_chapter_seq, total_chapters,
                    spent_usd, budget_usd, error_detail, updated_at
             FROM background_jobs WHERE status IN ('running', 'paused') ORDER BY updated_at DESC`,
          )
          .all() as Array<{
          job_id: string;
          kind: "import_manuscript" | "batch_audit";
          status: BackgroundJobView["status"];
          cursor_chapter_seq: number;
          total_chapters: number;
          spent_usd: number;
          budget_usd: number | null;
          error_detail: string | null;
          updated_at: number;
        }>;
        return rows.map((r) => ({
          jobId: r.job_id,
          kind: r.kind,
          status: r.status,
          cursorChapterSeq: r.cursor_chapter_seq,
          totalChapters: r.total_chapters,
          spentUsd: r.spent_usd,
          budgetUsd: r.budget_usd,
          errorDetail: r.error_detail,
          updatedAt: r.updated_at,
        }));
      },

      resumeJob(jobId: string): AsyncJobHandle {
        return createCompletedJobHandle(jobId);
      },

      importManuscript(input): AsyncJobHandle {
        const jobId = `job_${uuidv7()}`;
        const rawText = fs.readFileSync(input.sourcePath, "utf8");
        const chapterRe = input.chapterRegex
          ? new RegExp(input.chapterRegex, "gm")
          : /^第[零一二三四五六七八九十百千万0-9]+章[^\n]*$/gm;
        const matches = Array.from(rawText.matchAll(chapterRe));
        const volId = kernel.outline.listVolumes()[0]!.id;

        if (matches.length === 0) {
          const ch = kernel.chapters.create({ volumeId: volId, title: path.basename(input.sourcePath, ".txt") });
          const cs = ChangeSet.of([{ from: 0, to: 0, insert: rawText.trim() }], 0);
          kernel.drafts.sync({
            chapterId: ch.id,
            clientOpId: uuidv7(),
            baseRevision: 0,
            changes: cs.toJSON() as SerializedChangeSet,
          });
        } else {
          for (let i = 0; i < matches.length; i++) {
            const title = matches[i]![0].trim();
            const bodyStart = matches[i]!.index! + matches[i]![0].length;
            const bodyEnd = i + 1 < matches.length ? matches[i + 1]!.index! : rawText.length;
            const body = rawText.slice(bodyStart, bodyEnd).trim();
            const ch = kernel.chapters.create({ volumeId: volId, title });
            if (body.length > 0) {
              const cs = ChangeSet.of([{ from: 0, to: 0, insert: body }], 0);
              kernel.drafts.sync({
                chapterId: ch.id,
                clientOpId: uuidv7(),
                baseRevision: 0,
                changes: cs.toJSON() as SerializedChangeSet,
              });
            }
          }
        }

        return createCompletedJobHandle(jobId, Math.max(1, matches.length));
      },

      async exportManuscript(input) {
        const redactions = input.applyRedaction ? kernel.styles.listRedactionRules() : [];
        let redactedCount = 0;
        const chunks: string[] = [];

        for (const cid of input.chapterIds) {
          const ch = kernel.drafts.getChapter(cid);
          let body = ch.content;
          for (const rule of redactions) {
            if (
              rule.platformScope === "all" ||
              (input.target === "clipboard_qidian" && rule.platformScope === "qidian") ||
              (input.target === "clipboard_fanqie" && rule.platformScope === "fanqie")
            ) {
              if (rule.term.length > 0 && body.includes(rule.term)) {
                const parts = body.split(rule.term);
                redactedCount += parts.length - 1;
                body = parts.join(rule.replacement);
              }
            }
          }
          const formattedParas = body
            .split(/\r?\n/)
            .map((line) => line.trim())
            .filter((line) => line.length > 0)
            .map((line) => `\u3000\u3000${line}`)
            .join("\n\n");
          chunks.push(`${ch.title}\n\n${formattedParas}`);
        }

        return {
          exportedText: chunks.join("\n\n\n"),
          redactedCount,
        };
      },
    },

    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },

    async close(): Promise<void> {
      if (closed) return;
      // 严格五步关停：① 停定时/监听 -> ② abort 在途 run -> ③ 刷空未隔离 outbox -> ④ 清理缓存会话 -> ⑤ 检查点并关写库
      closed = true;
      if (idleTimer !== null) {
        clearImmediate(idleTimer);
        idleTimer = null;
      }
      for (const ctrl of activeRunAborts.values()) {
        ctrl.abort("workspace_closed");
      }
      activeRunAborts.clear();
      flushPendingOutboxSync(db, resolvedBookDir, () => {});
      const closableLlm = deps.llm as { close?: () => void };
      closableLlm.close?.();
      db.pragma("wal_checkpoint(PASSIVE)");
      db.close();
    },
  };

  return kernel;
}

function seedInitialBookIfEmpty(
  db: Database.Database,
  bookDir: string,
  initialTitle?: string,
  initialCharter?: string,
): void {
  const existing = db.prepare(`SELECT id FROM books LIMIT 1`).get();
  if (existing) return;

  const bookId = `book_${sha256Hex(bookDir).slice(0, 12)}`;
  const title = initialTitle?.trim() || path.basename(bookDir) || "未命名长篇";
  const charter = initialCharter ?? "";
  const emptyHash = sha256Buffer("");

  db.transaction(() => {
    db.prepare(
      `INSERT INTO books(id, title, world_charter, dirty_from_chapter, created_at)
       VALUES (?, ?, ?, NULL, ?)`,
    ).run(bookId, title, charter, Date.now());

    db.prepare(
      `INSERT INTO volumes(id, seq_num, title, braindump_text, arc_steps_json)
       VALUES ('vol-01', 1, '第一卷 · 起势', '', '[]')`,
    ).run();

    db.prepare(
      `INSERT INTO style_profiles(id, name, few_shot_samples, scene_exemplars_json, directives, banned_terms_json)
       VALUES (
         'style-cold-sketch',
         '冷冽白描',
         '风雪压门。刀未出鞘，茶已冷了一半。',
         '{}',
         '短句动作推进张力，严禁用抽象形容词直接替角色喊疼。',
         '[]'
       )`,
    ).run();

    db.prepare(
      `INSERT INTO chapters(id, volume_id, seq_num, rel_md_path, title, pov_mode, active_style_id, status)
       VALUES ('ch-001', 'vol-01', 1, 'manuscript/vol-01/ch-001.md', '第一章 风起', 'third_limited', 'style-cold-sketch', 'draft')`,
    ).run();

    db.prepare(
      `INSERT INTO chapter_head(chapter_id, revision, indexed_revision, content, content_hash)
       VALUES ('ch-001', 0, 0, '', ?)`,
    ).run(emptyHash);

    enqueueOutboxProjection(db, "manuscript/vol-01/ch-001.md", "");
    enqueueOutlineYamlProjection(db);
    enqueueStylesYamlProjection(db);
  })();
}

function applyEnvelopeInsideTx(
  db: Database.Database,
  env: OpenChapterProposalEnvelope,
): { ok: true; revision: number } | { ok: false } {
  const row = db
    .prepare(
      `SELECT h.revision, h.content, c.rel_md_path
       FROM chapter_head h
       JOIN chapters c ON c.id = h.chapter_id
       WHERE h.chapter_id = ?`,
    )
    .get(env.chapterId) as
    | { revision: number; content: string; rel_md_path: string }
    | undefined;
  if (!row || row.revision !== env.baseRevision) {
    return { ok: false };
  }
  const cs = ChangeSet.fromJSON(env.changes);
  const doc = Text.of(row.content.split("\n"));
  if (cs.length !== doc.length) return { ok: false };
  const nextContent = cs.apply(doc).toString();
  const nextRev = row.revision + 1;
  const nextHash = sha256Buffer(nextContent);

  db.prepare(
    `INSERT INTO chapter_ops(chapter_id, revision, changes_json, origin, created_at)
     VALUES (?, ?, ?, 'proposal', ?)`,
  ).run(env.chapterId, nextRev, JSON.stringify(env.changes), Date.now());
  db.prepare(
    `UPDATE chapter_head SET revision = ?, last_client_op_id = ?, content = ?, content_hash = ?
     WHERE chapter_id = ?`,
  ).run(nextRev, env.clientOpId, nextContent, nextHash, env.chapterId);
  enqueueOutboxProjection(db, row.rel_md_path, nextContent);
  return { ok: true, revision: nextRev };
}

function loadEntityLifecyclesUpTo(
  db: Database.Database,
  maxChapterSeq: number,
): Map<string, { name: string; lifecycle: CodexEntityLifecycle }> {
  const map = new Map<string, { name: string; lifecycle: CodexEntityLifecycle }>();
  if (maxChapterSeq < 1) return map;
  const rows = db
    .prepare(
      `SELECT e.id, e.name, p.lifecycle
       FROM codex_entities e
       JOIN codex_progressions p ON p.entity_id = e.id
       WHERE p.effective_chapter = (
         SELECT MAX(p2.effective_chapter)
         FROM codex_progressions p2
         WHERE p2.entity_id = e.id AND p2.effective_chapter <= ?
       )`,
    )
    .all(maxChapterSeq) as Array<{ id: string; name: string; lifecycle: CodexEntityLifecycle }>;
  for (const r of rows) {
    map.set(r.id, { name: r.name, lifecycle: r.lifecycle });
  }
  return map;
}

function countNonWhitespaceChars(text: string): number {
  let count = 0;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    if (c !== 32 && c !== 10 && c !== 13 && c !== 9 && c !== 0x3000) {
      count++;
    }
  }
  return count;
}

function createCompletedJobHandle(jobId: string, totalChapters = 1): AsyncJobHandle {
  const events: AsyncIterable<AsyncJobEvent> = {
    async *[Symbol.asyncIterator]() {
      yield { type: "progress", completedChapters: totalChapters, totalChapters, spentUsd: 0 };
      yield { type: "completed" };
    },
  };
  return {
    jobId,
    events,
    pause() {},
    resume() {},
    cancel() {},
  };
}
