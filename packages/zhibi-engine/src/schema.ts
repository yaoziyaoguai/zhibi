import fs from "node:fs";
import path from "node:path";
import Database from "better-sqlite3";

export const SCHEMA_VERSION = 1;

export class UntrustedDatabaseSchemaError extends Error {
  constructor(detail: string) {
    super(`Untrusted SQLite schema rejected: ${detail}`);
    this.name = "UntrustedDatabaseSchemaError";
  }
}

// v4.0 全量 32 表（31 实表 + 1 FTS5 虚表）、触发器与二级索引权威 DDL
export const AUTHORITATIVE_DDL_STATEMENTS: ReadonlyArray<string> = [
  `CREATE TABLE schema_migrations (
  version INTEGER PRIMARY KEY,
  applied_at INTEGER NOT NULL
)`,
  `CREATE TABLE books (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  world_charter TEXT NOT NULL DEFAULT '',
  dirty_from_chapter INTEGER,
  created_at INTEGER NOT NULL
)`,
  `CREATE TABLE volumes (
  id TEXT PRIMARY KEY,
  seq_num INTEGER NOT NULL UNIQUE,
  title TEXT NOT NULL,
  braindump_text TEXT NOT NULL DEFAULT '',
  arc_steps_json TEXT NOT NULL DEFAULT '[]'
)`,
  `CREATE TABLE style_profiles (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  few_shot_samples TEXT NOT NULL,
  scene_exemplars_json TEXT NOT NULL DEFAULT '{}',
  stylometry_target_json TEXT,
  directives TEXT NOT NULL,
  banned_terms_json TEXT NOT NULL DEFAULT '[]'
)`,
  `CREATE TABLE codex_entities (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN ('character', 'faction', 'artifact', 'location', 'rule')),
  name TEXT NOT NULL,
  aliases_json TEXT NOT NULL DEFAULT '[]',
  allow_substring INTEGER NOT NULL DEFAULT 0,
  exclude_patterns_json TEXT NOT NULL DEFAULT '[]',
  is_reserved_protagonist INTEGER NOT NULL DEFAULT 0,
  token_weight REAL NOT NULL DEFAULT 1.0,
  voice_profile_json TEXT
)`,
  `CREATE TABLE chapters (
  id TEXT PRIMARY KEY,
  volume_id TEXT NOT NULL REFERENCES volumes(id) ON DELETE CASCADE,
  seq_num INTEGER NOT NULL UNIQUE,
  rel_md_path TEXT NOT NULL UNIQUE,
  title TEXT NOT NULL,
  pov_entity_id TEXT REFERENCES codex_entities(id) ON DELETE SET NULL,
  pov_mode TEXT NOT NULL DEFAULT 'third_limited' CHECK (pov_mode IN ('third_limited', 'first_person', 'omniscient')),
  active_style_id TEXT REFERENCES style_profiles(id) ON DELETE SET NULL,
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'sealed'))
)`,
  `CREATE TABLE chapter_head (
  chapter_id TEXT PRIMARY KEY REFERENCES chapters(id) ON DELETE CASCADE,
  revision INTEGER NOT NULL DEFAULT 0,
  indexed_revision INTEGER NOT NULL DEFAULT 0,
  min_retained_revision INTEGER NOT NULL DEFAULT 0,
  last_client_op_id TEXT,
  content TEXT NOT NULL DEFAULT '',
  content_hash BLOB NOT NULL,
  disk_hash BLOB
)`,
  `CREATE TABLE chapter_ops (
  chapter_id TEXT NOT NULL REFERENCES chapters(id) ON DELETE CASCADE,
  revision INTEGER NOT NULL,
  changes_json TEXT NOT NULL,
  origin TEXT NOT NULL CHECK (origin IN ('author', 'proposal', 'external', 'restore', 'scrap')),
  proposal_id TEXT,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (chapter_id, revision)
)`,
  `CREATE TABLE fs_outbox (
  rel_path TEXT PRIMARY KEY,
  payload_text TEXT,
  content_hash BLOB NOT NULL,
  state TEXT NOT NULL DEFAULT 'pending' CHECK (state IN ('pending', 'done')),
  updated_at INTEGER NOT NULL
)`,
  `CREATE TABLE fs_quarantine (
  rel_path TEXT PRIMARY KEY,
  bad_disk_hash BLOB NOT NULL,
  error_reason TEXT NOT NULL,
  error_line INTEGER,
  error_column INTEGER,
  quarantined_at INTEGER NOT NULL
)`,
  `CREATE TABLE chapter_paragraphs (
  rowid_id INTEGER PRIMARY KEY,
  chapter_id TEXT NOT NULL REFERENCES chapters(id) ON DELETE CASCADE,
  paragraph_id TEXT NOT NULL,
  ord INTEGER NOT NULL,
  start_u16 INTEGER NOT NULL,
  end_u16 INTEGER NOT NULL,
  raw_text TEXT NOT NULL,
  fts_tokens TEXT NOT NULL,
  implicit_entity_ids_json TEXT NOT NULL DEFAULT '[]',
  text_hash BLOB NOT NULL,
  UNIQUE (chapter_id, paragraph_id)
)`,
  `CREATE VIRTUAL TABLE paragraph_fts USING fts5(
  fts_tokens,
  content = 'chapter_paragraphs',
  content_rowid = 'rowid_id',
  tokenize = 'unicode61'
)`,
  `CREATE TRIGGER tr_cp_ai AFTER INSERT ON chapter_paragraphs BEGIN
  INSERT INTO paragraph_fts(rowid, fts_tokens) VALUES (new.rowid_id, new.fts_tokens);
END`,
  `CREATE TRIGGER tr_cp_ad AFTER DELETE ON chapter_paragraphs BEGIN
  INSERT INTO paragraph_fts(paragraph_fts, rowid, fts_tokens) VALUES ('delete', old.rowid_id, old.fts_tokens);
END`,
  `CREATE TRIGGER tr_cp_au AFTER UPDATE OF rowid_id, fts_tokens ON chapter_paragraphs BEGIN
  INSERT INTO paragraph_fts(paragraph_fts, rowid, fts_tokens) VALUES ('delete', old.rowid_id, old.fts_tokens);
  INSERT INTO paragraph_fts(rowid, fts_tokens) VALUES (new.rowid_id, new.fts_tokens);
END`,
  `CREATE TABLE paragraph_semantic_audits (
  chapter_id TEXT NOT NULL REFERENCES chapters(id) ON DELETE CASCADE,
  paragraph_id TEXT NOT NULL,
  input_fingerprint BLOB NOT NULL,
  diagnostics_json TEXT NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (chapter_id, paragraph_id)
)`,
  `CREATE TABLE dialogue_spans (
  chapter_id TEXT NOT NULL,
  paragraph_id TEXT NOT NULL,
  start_u16 INTEGER NOT NULL,
  end_u16 INTEGER NOT NULL,
  speaker_entity_id TEXT REFERENCES codex_entities(id) ON DELETE SET NULL,
  confidence REAL NOT NULL,
  PRIMARY KEY (chapter_id, paragraph_id, start_u16),
  FOREIGN KEY (chapter_id, paragraph_id) REFERENCES chapter_paragraphs(chapter_id, paragraph_id) ON DELETE CASCADE
)`,
  `CREATE TABLE entity_mentions (
  chapter_id TEXT NOT NULL REFERENCES chapters(id) ON DELETE CASCADE,
  entity_id TEXT NOT NULL REFERENCES codex_entities(id) ON DELETE CASCADE,
  mentions INTEGER NOT NULL,
  speaking_lines INTEGER NOT NULL,
  mentioned_in_dialogue INTEGER NOT NULL,
  first_offset_u16 INTEGER NOT NULL,
  is_key_event INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (chapter_id, entity_id)
)`,
  `CREATE TABLE codex_progressions (
  id TEXT PRIMARY KEY,
  entity_id TEXT NOT NULL REFERENCES codex_entities(id) ON DELETE CASCADE,
  effective_chapter INTEGER NOT NULL,
  lifecycle TEXT NOT NULL DEFAULT 'active'
    CHECK (lifecycle IN ('active', 'incapacitated', 'dead', 'destroyed', 'sealed_away')),
  state_summary TEXT NOT NULL,
  visibility_scope TEXT NOT NULL DEFAULT 'public' CHECK (visibility_scope IN ('public', 'restricted')),
  known_by_entity_ids_json TEXT NOT NULL DEFAULT '[]',
  hidden_truth TEXT CHECK (hidden_truth IS NULL OR length(trim(hidden_truth)) > 0),
  spoiler_canary_terms_json TEXT NOT NULL DEFAULT '[]',
  acting_directive TEXT,
  unlock_chapter INTEGER,
  source_chapter_id TEXT REFERENCES chapters(id) ON DELETE SET NULL,
  sealed_hash BLOB,
  is_stale INTEGER NOT NULL DEFAULT 0
)`,
  `CREATE TABLE entity_relations (
  id TEXT PRIMARY KEY,
  from_entity_id TEXT NOT NULL REFERENCES codex_entities(id) ON DELETE CASCADE,
  to_entity_id TEXT NOT NULL REFERENCES codex_entities(id) ON DELETE CASCADE,
  relation_kind TEXT NOT NULL,
  label TEXT NOT NULL,
  cascade_trigger INTEGER NOT NULL DEFAULT 0,
  valid_from_ch INTEGER NOT NULL DEFAULT 1,
  valid_to_ch INTEGER,
  source_proposal_id TEXT
)`,
  `CREATE TABLE graph_layout (
  entity_id TEXT PRIMARY KEY REFERENCES codex_entities(id) ON DELETE CASCADE,
  x REAL NOT NULL,
  y REAL NOT NULL
)`,
  `CREATE TABLE plot_threads (
  id TEXT PRIMARY KEY,
  volume_id TEXT NOT NULL REFERENCES volumes(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('main', 'artifact', 'subplot', 'foreshadow')),
  dropout_warn_chapters INTEGER NOT NULL DEFAULT 8
)`,
  `CREATE TABLE beats (
  id TEXT PRIMARY KEY,
  chapter_id TEXT NOT NULL REFERENCES chapters(id) ON DELETE CASCADE,
  thread_id TEXT NOT NULL REFERENCES plot_threads(id) ON DELETE CASCADE,
  summary TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'planned' CHECK (status IN ('planned', 'drafting', 'sealed')),
  UNIQUE (chapter_id, thread_id)
)`,
  `CREATE TABLE foreshadows (
  id TEXT PRIMARY KEY,
  thread_id TEXT REFERENCES plot_threads(id) ON DELETE SET NULL,
  planted_ch INTEGER NOT NULL,
  due_from_ch INTEGER NOT NULL,
  due_to_ch INTEGER NOT NULL,
  resolved_ch INTEGER,
  description TEXT NOT NULL
)`,
  `CREATE TABLE chapter_summaries (
  chapter_id TEXT PRIMARY KEY REFERENCES chapters(id) ON DELETE CASCADE,
  summary_120 TEXT NOT NULL,
  sealed_hash BLOB NOT NULL,
  is_stale INTEGER NOT NULL DEFAULT 0
)`,
  `CREATE TABLE chapter_events (
  chapter_id TEXT NOT NULL REFERENCES chapters(id) ON DELETE CASCADE,
  seq INTEGER NOT NULL,
  paragraph_id TEXT,
  entity_ids_json TEXT NOT NULL DEFAULT '[]',
  normalized_event TEXT NOT NULL,
  PRIMARY KEY (chapter_id, seq)
)`,
  `CREATE TABLE volume_act_digests (
  volume_id TEXT NOT NULL REFERENCES volumes(id) ON DELETE CASCADE,
  from_chapter_seq INTEGER NOT NULL,
  to_chapter_seq INTEGER NOT NULL,
  digest_300 TEXT NOT NULL,
  source_hash BLOB NOT NULL,
  is_stale INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (volume_id, from_chapter_seq)
)`,
  `CREATE TABLE volume_digests (
  volume_id TEXT PRIMARY KEY REFERENCES volumes(id) ON DELETE CASCADE,
  digest_600 TEXT NOT NULL,
  source_hash BLOB NOT NULL,
  is_stale INTEGER NOT NULL DEFAULT 0
)`,
  `CREATE TABLE scrapyard_clips (
  id TEXT PRIMARY KEY,
  source_chapter_id TEXT NOT NULL REFERENCES chapters(id) ON DELETE CASCADE,
  source_revision INTEGER NOT NULL,
  text TEXT NOT NULL,
  note TEXT,
  created_at INTEGER NOT NULL
)`,
  `CREATE TABLE redaction_rules (
  id TEXT PRIMARY KEY,
  term TEXT NOT NULL,
  replacement TEXT NOT NULL,
  platform_scope TEXT NOT NULL DEFAULT 'all'
)`,
  `CREATE TABLE proposals (
  id TEXT PRIMARY KEY,
  run_id TEXT NOT NULL,
  group_id TEXT,
  group_mode TEXT NOT NULL DEFAULT 'single' CHECK (group_mode IN ('single', 'exclusive')),
  kind TEXT NOT NULL,
  schema_version INTEGER NOT NULL DEFAULT 1,
  chapter_id TEXT REFERENCES chapters(id) ON DELETE CASCADE,
  base_revision INTEGER,
  payload_json TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'accepted', 'discarded', 'superseded', 'conflicted', 'reverted')),
  revert_invalidated_by_external INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  resolved_at INTEGER
)`,
  `CREATE TABLE proposal_items (
  proposal_id TEXT NOT NULL REFERENCES proposals(id) ON DELETE CASCADE,
  item_id TEXT NOT NULL,
  payload_json TEXT NOT NULL,
  accepted INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (proposal_id, item_id)
)`,
  `CREATE TABLE applied_changes (
  proposal_id TEXT NOT NULL REFERENCES proposals(id) ON DELETE CASCADE,
  seq INTEGER NOT NULL,
  table_name TEXT NOT NULL,
  row_key TEXT NOT NULL,
  before_json TEXT,
  after_json TEXT,
  PRIMARY KEY (proposal_id, seq)
)`,
  `CREATE TABLE background_jobs (
  job_id TEXT PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN ('import_manuscript', 'batch_audit')),
  status TEXT NOT NULL CHECK (status IN ('running', 'paused', 'completed', 'failed', 'cancelled')),
  cursor_chapter_seq INTEGER NOT NULL DEFAULT 0,
  total_chapters INTEGER NOT NULL DEFAULT 0,
  spent_usd REAL NOT NULL DEFAULT 0,
  budget_usd REAL,
  config_json TEXT NOT NULL,
  error_detail TEXT,
  updated_at INTEGER NOT NULL
)`,
  `CREATE TABLE run_log (
  run_id TEXT PRIMARY KEY,
  skill_id TEXT NOT NULL,
  skill_source_hash TEXT,
  chapter_id TEXT,
  directive TEXT,
  answer_text TEXT,
  trace_json TEXT NOT NULL,
  created_at INTEGER NOT NULL
)`,
  `CREATE INDEX idx_outbox_pending ON fs_outbox(updated_at) WHERE state = 'pending'`,
  `CREATE INDEX idx_chapters_vol_seq ON chapters(volume_id, seq_num)`,
  `CREATE INDEX idx_paragraphs_ch_ord ON chapter_paragraphs(chapter_id, ord)`,
  `CREATE INDEX idx_mentions_entity_ch ON entity_mentions(entity_id, chapter_id)`,
  `CREATE UNIQUE INDEX idx_progressions_ent_ch ON codex_progressions(entity_id, effective_chapter)`,
  `CREATE INDEX idx_progressions_source ON codex_progressions(source_chapter_id) WHERE source_chapter_id IS NOT NULL`,
  `CREATE INDEX idx_progressions_spoiler ON codex_progressions(unlock_chapter)
  WHERE hidden_truth IS NOT NULL OR spoiler_canary_terms_json != '[]'`,
  `CREATE INDEX idx_proposals_pending_ch ON proposals(chapter_id, created_at) WHERE status = 'pending'`,
  `CREATE INDEX idx_proposals_group ON proposals(group_id) WHERE group_id IS NOT NULL`,
  `CREATE INDEX idx_jobs_incomplete ON background_jobs(updated_at DESC) WHERE status IN ('running', 'paused')`,
  `CREATE INDEX idx_run_log_ch_time ON run_log(chapter_id, created_at DESC)`,
];

function normalizeSqlForWhitelist(sql: string): string {
  return sql.replace(/\s+/g, " ").trim();
}

const WHITELISTED_SQL_SET = new Set(AUTHORITATIVE_DDL_STATEMENTS.map(normalizeSqlForWhitelist));

/**
 * 因 FTS5 外部内容触发器要求 trusted_schema = ON，打开磁盘既有 .db 前必须白名单核验全部 DDL，拦截恶意注入触发器。
 */
export function verifyExistingDatabaseWhitelist(dbPath: string): void {
  if (!fs.existsSync(dbPath)) return;
  const ro = new Database(dbPath, { readonly: true, fileMustExist: true });
  try {
    ro.pragma("trusted_schema = OFF");
    const rows = ro
      .prepare(
        `SELECT type, name, sql FROM sqlite_master
         WHERE sql IS NOT NULL
           AND name NOT LIKE 'sqlite_%'
           AND name NOT LIKE 'paragraph_fts_%'`,
      )
      .all() as Array<{ type: string; name: string; sql: string }>;
    for (const row of rows) {
      if (!WHITELISTED_SQL_SET.has(normalizeSqlForWhitelist(row.sql))) {
        throw new UntrustedDatabaseSchemaError(`${row.type} "${row.name}" does not match authoritative v4.0 DDL`);
      }
    }
  } finally {
    ro.close();
  }
}

export function applyWriterPragmas(db: Database.Database): void {
  db.pragma("journal_mode = WAL");
  db.pragma("synchronous = NORMAL");
  db.pragma("foreign_keys = ON");
  db.pragma("recursive_triggers = ON");
  db.pragma("busy_timeout = 5000");
  db.pragma("wal_autocheckpoint = 1000");
}

export function applyReadonlyWorkerPragmas(db: Database.Database): void {
  db.pragma("busy_timeout = 5000");
  db.pragma("query_only = ON");
}

export function verifyFtsExternalIntegrity(db: Database.Database): void {
  // rank = 1 强制比对外部主表 chapter_paragraphs，无参版本仅查内部 B-Tree
  db.exec(`INSERT INTO paragraph_fts(paragraph_fts, rank) VALUES('integrity-check', 1)`);
}

export function openAuthoritativeDb(dbPath: string): Database.Database {
  const isMemory = dbPath === ":memory:";
  if (!isMemory) {
    fs.mkdirSync(path.dirname(dbPath), { recursive: true });
    verifyExistingDatabaseWhitelist(dbPath);
  }
  const db = new Database(dbPath);
  try {
    applyWriterPragmas(db);
    const hasMigrationTable = db
      .prepare(`SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'schema_migrations'`)
      .get();
    if (!hasMigrationTable) {
      db.transaction(() => {
        for (const stmt of AUTHORITATIVE_DDL_STATEMENTS) {
          db.exec(stmt);
        }
        db.prepare(`INSERT INTO schema_migrations(version, applied_at) VALUES (?, ?)`).run(
          SCHEMA_VERSION,
          Date.now(),
        );
      })();
    }
    verifyFtsExternalIntegrity(db);
    return db;
  } catch (err) {
    db.close();
    throw err;
  }
}
