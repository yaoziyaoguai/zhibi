import fs from "node:fs";
import path from "node:path";
import { DatabaseSync, type SQLOutputValue } from "node:sqlite";
import { verifyMountRootUnchanged } from "./boundary.js";
import { indexFragments, locateMentions, type MentionLexicon } from "./search-content.js";
import type { BookIndexOptions } from "./search-index.js";

const CACHE_APPLICATION_ID = 0x5a484249; // ZHBI
const CACHE_SCHEMA_VERSION = 1;
const CACHE_FILE = "index.sqlite";

function sameFile(a: fs.BigIntStats, b: fs.BigIntStats | undefined): boolean {
  return b !== undefined && a.dev === b.dev && a.ino === b.ino;
}

function cacheStat(options: BookIndexOptions, createDirectories: boolean): fs.BigIntStats | undefined {
  if (!verifyMountRootUnchanged(options.bookDir, options.realBookRoot)) {
    throw new Error("书库根目录已变化，拒绝访问索引缓存。");
  }
  const zhibiDir = path.join(options.realBookRoot, ".zhibi");
  const cacheDir = path.join(zhibiDir, "cache");
  for (const dir of [zhibiDir, cacheDir]) {
    let stat = fs.lstatSync(dir, { throwIfNoEntry: false });
    if (stat === undefined && createDirectories) {
      try {
        fs.mkdirSync(dir, { mode: 0o700 });
      } catch (error) {
        // 重连时前一索引线程可能刚创建目录，仍需下方复核。
        if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      }
      stat = fs.lstatSync(dir);
    }
    if (stat === undefined) return undefined;
    if (!stat.isDirectory() || !verifyMountRootUnchanged(dir, dir)) {
      throw new Error("索引缓存目录不是书根内的实际目录，拒绝写入链接或非目录条目。");
    }
    if (dir === zhibiDir && fs.lstatSync(path.join(dir, "state.db"), { throwIfNoEntry: false })) {
      throw new Error("检测到旧库 state.db，拒绝连接或更新索引缓存。");
    }
  }
  const databasePath = path.join(cacheDir, CACHE_FILE);
  for (const suffix of ["-journal", "-wal", "-shm"]) {
    if (fs.lstatSync(databasePath + suffix, { throwIfNoEntry: false })) {
      throw new Error("索引缓存存在未识别的 SQLite 旁文件，拒绝连接。");
    }
  }
  const stat = fs.lstatSync(databasePath, { bigint: true, throwIfNoEntry: false });
  if (stat !== undefined && (!stat.isFile() || stat.nlink !== 1n)) {
    throw new Error("索引缓存不是单链接普通文件，拒绝写入。");
  }
  return stat;
}

function verifyCacheHeader(databasePath: string, identity: fs.BigIntStats): boolean {
  const fd = fs.openSync(databasePath, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
  try {
    const opened = fs.fstatSync(fd, { bigint: true });
    if (!sameFile(identity, opened) || !opened.isFile() || opened.nlink !== 1n) {
      throw new Error("打开前索引缓存路径已变化，拒绝连接。");
    }
    if (opened.size === 0n) return false;
    const header = Buffer.alloc(72);
    if (fs.readSync(fd, header, 0, header.length, 0) !== header.length ||
        header.toString("ascii", 0, 16) !== "SQLite format 3\0" ||
        header.readUInt32BE(68) !== CACHE_APPLICATION_ID ||
        header.readUInt32BE(60) !== CACHE_SCHEMA_VERSION) {
      throw new Error("索引文件不是当前版本的派生缓存。请移开该文件后刷新目录，不会连接原文件。");
    }
    return true;
  } finally {
    fs.closeSync(fd);
  }
}

function textColumn(row: Record<string, SQLOutputValue>, column: string): string {
  const value = row[column];
  if (typeof value !== "string") throw new Error(`索引列 ${column} 不是字符串。`);
  return value;
}

function offsetColumn(row: Record<string, SQLOutputValue>, column: string): number {
  const value = row[column];
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) {
    throw new Error(`索引列 ${column} 不是有效的 UTF-16 偏移。`);
  }
  return value;
}

const CACHE_SCHEMA = `
  PRAGMA application_id = ${CACHE_APPLICATION_ID};
  PRAGMA user_version = ${CACHE_SCHEMA_VERSION};
  CREATE TABLE IF NOT EXISTS chapters (id TEXT PRIMARY KEY, file_hash TEXT NOT NULL, lexicon_hash TEXT NOT NULL) STRICT;
  CREATE TABLE IF NOT EXISTS fragments (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    chapter_id TEXT NOT NULL REFERENCES chapters(id),
    from_u16 INTEGER NOT NULL, to_u16 INTEGER NOT NULL CHECK(to_u16 > from_u16)
  ) STRICT;
  CREATE INDEX IF NOT EXISTS fragments_by_chapter ON fragments(chapter_id);
  CREATE VIRTUAL TABLE IF NOT EXISTS fragments_fts USING fts5(
    words, literal, content='', contentless_delete=1, tokenize='unicode61 remove_diacritics 0'
  );
  CREATE TABLE IF NOT EXISTS chapter_mentions (
    chapter_id TEXT NOT NULL REFERENCES chapters(id) ON DELETE CASCADE,
    entity_id TEXT NOT NULL,
    PRIMARY KEY (chapter_id, entity_id)
  ) STRICT;
  CREATE INDEX IF NOT EXISTS mentions_by_entity ON chapter_mentions(entity_id);
`;

export function openSearchCache(options: BookIndexOptions) {
  const databasePath = path.join(options.realBookRoot, ".zhibi", "cache", CACHE_FILE);
  let identity = cacheStat(options, true);
  if (identity === undefined) {
    try {
      fs.closeSync(fs.openSync(databasePath, "wx", 0o600));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    }
    identity = cacheStat(options, false);
    if (identity === undefined) throw new Error("索引缓存文件在创建后已移走。");
  }
  const hasSchema = verifyCacheHeader(databasePath, identity);
  const db = new DatabaseSync(databasePath, { allowExtension: false, timeout: 200 });
  const cacheIdentity = identity;

  function isCurrent(): boolean {
    return sameFile(cacheIdentity, cacheStat(options, false));
  }

  function transaction(work: () => void): void {
    if (!isCurrent()) throw new Error("索引缓存文件已移走，请刷新目录重建。");
    db.exec("BEGIN IMMEDIATE");
    try {
      work();
      db.exec("COMMIT");
    } catch (error) {
      if (db.isTransaction) db.exec("ROLLBACK");
      throw error;
    }
  }

  try {
    if (!isCurrent()) throw new Error("索引缓存文件在连接时已变化。");
    // 索引可重建，不创建磁盘日志和临时文件，避免 SQLite 打开书内其他路径。
    db.exec("PRAGMA trusted_schema=OFF; PRAGMA temp_store=MEMORY; PRAGMA journal_mode=MEMORY;");
    if (!hasSchema) transaction(() => db.exec(CACHE_SCHEMA));
    const chapters = db.prepare("SELECT id FROM chapters");
    const getChapter = db.prepare("SELECT file_hash, lexicon_hash FROM chapters WHERE id = ?");
    const deleteFts = db.prepare("DELETE FROM fragments_fts WHERE rowid IN (SELECT id FROM fragments WHERE chapter_id = ?)");
    const deleteFragments = db.prepare("DELETE FROM fragments WHERE chapter_id = ?");
    const deleteChapter = db.prepare("DELETE FROM chapters WHERE id = ?");
    const insertChapter = db.prepare("INSERT INTO chapters(id, file_hash, lexicon_hash) VALUES (?, ?, ?)");
    const insertFragment = db.prepare("INSERT INTO fragments(chapter_id, from_u16, to_u16) VALUES (?, ?, ?)");
    const insertFts = db.prepare("INSERT INTO fragments_fts(rowid, words, literal) VALUES (?, ?, ?)");
    const insertMention = db.prepare("INSERT INTO chapter_mentions(chapter_id, entity_id) VALUES (?, ?)");
    const textMatches = db.prepare(`
      SELECT fragments.chapter_id, chapters.file_hash, fragments.from_u16, fragments.to_u16
      FROM fragments_fts JOIN fragments ON fragments.id = fragments_fts.rowid
      JOIN chapters ON chapters.id = fragments.chapter_id
      WHERE fragments_fts MATCH ?
      ORDER BY rank, fragments.chapter_id, fragments.from_u16
    `);
    const mentionChapters = db.prepare("SELECT chapter_id FROM chapter_mentions WHERE entity_id = ?");

    function removeChapter(id: string): void {
      deleteFts.run(id);
      deleteFragments.run(id);
      deleteChapter.run(id);
    }

    return {
      close: () => db.close(), isCurrent, transaction,
      prune(keep: ReadonlySet<string>) {
        for (const row of chapters.all()) {
          const id = textColumn(row, "id");
          if (!keep.has(id)) removeChapter(id);
        }
      },
      upsert(
        chapter: { readonly id: string; readonly fileHashHex: string; readonly body: string },
        lexicon: MentionLexicon,
      ) {
        const old = getChapter.get(chapter.id);
        if (old !== undefined) {
          const fileHash = textColumn(old, "file_hash");
          const lexiconHash = textColumn(old, "lexicon_hash");
          if (fileHash === chapter.fileHashHex && lexiconHash === lexicon.hash) return;
          removeChapter(chapter.id);
        }
        insertChapter.run(chapter.id, chapter.fileHashHex, lexicon.hash);
        for (const fragment of indexFragments(chapter.body)) {
          const { lastInsertRowid } = insertFragment.run(chapter.id, fragment.from, fragment.to);
          insertFts.run(lastInsertRowid, fragment.words, fragment.literal);
        }
        const entities = new Set<string>();
        for (const mention of locateMentions(chapter.body, lexicon)) {
          for (const id of mention.entities) if (lexicon.characterIds.has(id)) entities.add(id);
        }
        for (const id of entities) insertMention.run(chapter.id, id);
      },
      *textMatches(query: string) {
        for (const row of textMatches.iterate(query)) {
          yield {
            chapterId: textColumn(row, "chapter_id"), fileHashHex: textColumn(row, "file_hash"),
            from: offsetColumn(row, "from_u16"), to: offsetColumn(row, "to_u16"),
          };
        }
      },
      mentionChapters(entityId: string): ReadonlySet<string> {
        return new Set(mentionChapters.all(entityId).map((row) => textColumn(row, "chapter_id")));
      },
    };
  } catch (error) {
    db.close();
    throw error;
  }
}
