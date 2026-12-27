import fs from "node:fs";
import { setImmediate as yieldToMessages } from "node:timers/promises";
import { parentPort, workerData } from "node:worker_threads";
import { inspectRelativeEntryBoundary, verifyMountRootUnchanged } from "./boundary.js";
import { inspectBookDirectory } from "./inspect.js";
import { MaintenanceConflict, MaintenancePending, maintenancePending, withBookReadLock } from "./maintenance-transaction.js";
import { parseChapterMarkdown, type ParsedChapterOutcome } from "./parse.js";
import { scanBookDiscovery } from "./repository.js";
import { openSearchCache } from "./search-cache.js";
import {
  ftsQuery,
  locateMentions,
  makeMentionLexicon,
  maskPrivateNoteLines,
  MAX_BOOK_TEXT_QUERY_U16,
  quoteForSpan,
  wordBoundaries,
} from "./search-content.js";
import type { BookIndexOptions, IndexWorkerRequest, IndexWorkerResponse } from "./search-index.js";
import type { BookFindCutoff, BookFindRequest, BookFindResult, BookIndexProgress, BookMetaSummary, BookQuoteHit } from "./types.js";

type ChapterSource = Extract<ParsedChapterOutcome, { valid: true }>;
type SearchCache = ReturnType<typeof openSearchCache>;

interface IndexedChapter {
  readonly id: string;
  readonly relPath: string;
  readonly volumeIndex: number;
  readonly order: number;
  readonly fileHashHex: string;
}

const BATCH_SIZE = 12;
const MAX_HITS = 32;
const CHANGED_SOURCE = "索引来源已变化，正在更新，请重新查询。";
const MAINTAINING = "书库正在维护，恢复后将自动重建索引。";
const AMBIGUOUS_MENTION = "已忽略无法唯一归属的名称或别名。";
const UNCERTAIN_ORDER = "相关章节存在重复 order，无法确定最后一次提及。";

if (parentPort === null) throw new Error("索引入口只能在工作线程中执行。");
const port = parentPort;
const options: BookIndexOptions = workerData;
let progress: BookIndexProgress = { state: "building", indexed: 0, total: 0 };
let revision = 0;
let stopped = false;
let running = false;
let fullRefresh = false;
let retry: NodeJS.Timeout | undefined;
let retryDelay = 50;
let indexedRoot: string | undefined;
let cache: SearchCache | null = null;
let chapters = new Map<string, IndexedChapter>();
let volumes: ReadonlyArray<string> = [];
let lexicon = makeMentionLexicon([]);
const dirtyChapters = new Set<string>();

function send(message: IndexWorkerResponse): void {
  port.postMessage(message);
}

function publish(next: BookIndexProgress): void {
  progress = next;
  send({ type: "progress", revision, progress });
}

function result(hits: ReadonlyArray<BookQuoteHit> = [], notice: string | null = null): BookFindResult {
  return { progress, hits, notice };
}

// 维护标记可能在同一批扫描内建立并删除。书根目录项的变化也必须让本轮扫描作废。
function rootVersion(): string {
  if (!verifyMountRootUnchanged(options.bookDir, options.realBookRoot)) {
    throw new Error("书库根目录已变化，拒绝继续读取索引来源。");
  }
  const root = fs.lstatSync(options.realBookRoot, { bigint: true });
  if (maintenancePending(options.realBookRoot)) throw new MaintenancePending(MAINTAINING);
  return `${root.dev}:${root.ino}:${root.ctimeNs}`;
}

function checkVersion(version: string): void {
  if (rootVersion() !== version) throw new MaintenancePending(CHANGED_SOURCE);
}

function mountedBook(): BookMetaSummary {
  const inspection = inspectBookDirectory(options.bookDir);
  if (inspection.kind === "diagnostic") throw new Error(inspection.diagnostic.title);
  if (inspection.realBookRoot !== options.realBookRoot || inspection.book.id !== options.bookId) {
    throw new Error("书库身份已变化，拒绝继续读取索引来源。");
  }
  return inspection.book;
}

function sameVolumes(book: BookMetaSummary): boolean {
  return book.volumes.length === volumes.length && book.volumes.every(({ id }, index) => id === volumes[index]);
}

function sourceAt(chapter: IndexedChapter): ChapterSource | null {
  if (!verifyMountRootUnchanged(options.bookDir, options.realBookRoot)) {
    throw new Error("书库根目录已变化，拒绝继续读取章节。");
  }
  try {
    const boundary = inspectRelativeEntryBoundary(options.realBookRoot, chapter.relPath);
    if (boundary.status !== "inside_file") return null;
    const source = parseChapterMarkdown(fs.readFileSync(boundary.resolvedPath));
    return source.valid && source.id === chapter.id ? source : null;
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ENOENT" || code === "ENOTDIR") return null;
    throw error;
  }
}

function currentSource(chapter: IndexedChapter): ChapterSource | null {
  const source = sourceAt(chapter);
  if (source !== null && source.fileHashHex === chapter.fileHashHex) return source;
  queueRefresh(chapter.id);
  return null;
}

function queueRefresh(chapterId?: string): void {
  clearTimeout(retry);
  retry = undefined;
  if (chapterId === undefined) {
    fullRefresh = true;
    dirtyChapters.clear();
  } else {
    dirtyChapters.add(chapterId);
  }
  const indexed = chapterId === undefined ? 0 : progress.indexed;
  publish({ state: "building", indexed, total: progress.total });
  if (!running) {
    running = true;
    setImmediate(() => void runRefreshes());
  }
}

async function rebuild(book: BookMetaSummary, activeCache: SearchCache, version: string): Promise<void> {
  const discovery = scanBookDiscovery("index", options.bookDir, options.realBookRoot, book);
  const parsed = new Map<string, ParsedChapterOutcome>();
  let step = discovery.next();
  for (let count = 1; !step.done; count++) {
    if (step.value !== null) parsed.set(step.value.relPath, step.value.parsed);
    if (count % BATCH_SIZE === 0) {
      await yieldToMessages();
      if (stopped) return;
      checkVersion(version);
    }
    step = discovery.next();
  }

  const { listing } = step.value;
  // 与文件仓 read({id}) 使用同样的跨类型歧义规则。
  const entityIds = new Set([...listing.entities, ...listing.pausedEntityIds].map(({ id }) => id));
  const chapterIds = new Set([...listing.chapters, ...listing.pausedChapterIds].map(({ id }) => id));
  const nextLexicon = makeMentionLexicon(listing.entities.filter(({ id }) => !chapterIds.has(id)));
  const sources = listing.chapters.filter(({ id }) => !entityIds.has(id));
  const nextChapters = new Map<string, IndexedChapter>();
  const total = sources.length;
  checkVersion(version);
  publish({ state: "building", indexed: 0, total });
  activeCache.transaction(() => activeCache.prune(new Set(sources.map(({ id }) => id))));

  for (let start = 0; start < total; start += BATCH_SIZE) {
    const end = Math.min(total, start + BATCH_SIZE);
    activeCache.transaction(() => {
      for (const chapter of sources.slice(start, end)) {
        const source = parsed.get(chapter.relPath);
        if (source === undefined || !source.valid) throw new Error("已登记章节缺少有效的扫描来源。");
        activeCache.upsert(source, nextLexicon);
        nextChapters.set(chapter.id, {
          id: chapter.id, relPath: chapter.relPath, volumeIndex: chapter.volumeIndex,
          order: chapter.order, fileHashHex: source.fileHashHex,
        });
      }
    });
    publish({ state: "building", indexed: end, total });
    await yieldToMessages();
    if (stopped) return;
    checkVersion(version);
  }

  chapters = nextChapters;
  lexicon = nextLexicon;
  volumes = book.volumes.map(({ id }) => id);
}

async function updateChapters(ids: ReadonlyArray<string>, activeCache: SearchCache, version: string): Promise<void> {
  const updates: IndexedChapter[] = [];
  for (const id of ids) {
    const chapter = chapters.get(id);
    if (chapter === undefined) {
      fullRefresh = true;
      return;
    }
    updates.push(chapter);
  }
  const total = chapters.size;
  publish({ state: "building", indexed: total - updates.length, total });
  for (let start = 0; start < updates.length; start += BATCH_SIZE) {
    const end = Math.min(updates.length, start + BATCH_SIZE);
    const changed: Array<{ chapter: IndexedChapter; source: ChapterSource }> = [];
    for (const chapter of updates.slice(start, end)) {
      const source = sourceAt(chapter);
      if (source === null) {
        fullRefresh = true;
        return;
      }
      changed.push({ chapter, source });
    }
    checkVersion(version);
    activeCache.transaction(() => {
      for (const { chapter, source } of changed) {
        activeCache.upsert(source, lexicon);
        chapters.set(chapter.id, { ...chapter, order: source.order, fileHashHex: source.fileHashHex });
      }
    });
    publish({ state: "building", indexed: total - updates.length + end, total });
    await yieldToMessages();
    if (stopped) return;
    checkVersion(version);
  }
}

function indexError(error: unknown): void {
  if (error instanceof MaintenancePending || error instanceof MaintenanceConflict) {
    // 保持 building，整轮重扫。独占锁或标记未释放时退避，避免占满线程。
    fullRefresh = true;
    dirtyChapters.clear();
    if (!retry && !stopped) {
      publish({ state: "building", indexed: 0, total: progress.total });
      retry = setTimeout(queueRefresh, retryDelay);
      retryDelay = Math.min(1000, retryDelay * 2);
    }
    return;
  }
  const message = error instanceof Error ? error.message : String(error);
  publish({ state: "unavailable", indexed: progress.indexed, total: progress.total, message: `索引不可用：${message}` });
  const failedCache = cache;
  cache = null;
  failedCache?.close();
}

async function runRefreshes(): Promise<void> {
  try {
    while (!stopped && (fullRefresh || dirtyChapters.size > 0)) {
      const version = rootVersion();
      const book = mountedBook();
      let activeCache = cache;
      if (activeCache === null || !activeCache.isCurrent()) {
        cache = null;
        activeCache?.close();
        activeCache = openSearchCache(options);
        cache = activeCache;
        fullRefresh = true;
        // 首次创建 .zhibi 也会改变根目录，需按新版本重新核对清单。
        if (version !== rootVersion()) continue;
      }
      if (fullRefresh || version !== indexedRoot || !sameVolumes(book)) {
        fullRefresh = false;
        dirtyChapters.clear();
        await rebuild(book, activeCache, version);
      } else {
        const ids = [...dirtyChapters];
        dirtyChapters.clear();
        await updateChapters(ids, activeCache, version);
      }
      if (stopped) return;
      withBookReadLock(options.realBookRoot, () => {
        checkVersion(version);
        indexedRoot = version;
        retryDelay = 50;
        if (!fullRefresh && !dirtyChapters.size) publish({ state: "ready", indexed: chapters.size, total: chapters.size });
      });
    }
  } catch (error) {
    indexError(error);
  } finally {
    running = false;
  }
}

function findText(query: string, activeCache: SearchCache): BookFindResult {
  const text = query.trim();
  if (text.length === 0 || text.length > MAX_BOOK_TEXT_QUERY_U16 || text.includes("\0")) {
    return result([], "搜索词需为不超过 1024 个 UTF-16 码元的非空文本。");
  }
  const hits: BookQuoteHit[] = [];
  const verified = new Map<string, { source: ChapterSource; maskedBody: string; boundaries: ReadonlySet<number> | null } | null>();
  const seen = new Set<string>();
  const requiresWordBoundary = lexicon.characterTerms.has(text);
  let notice: string | null = null;
  for (const candidate of activeCache.textMatches(ftsQuery(text))) {
    const chapter = chapters.get(candidate.chapterId);
    if (chapter === undefined || chapter.fileHashHex !== candidate.fileHashHex) continue;
    let checked = verified.get(chapter.id);
    if (checked === undefined) {
      const source = currentSource(chapter);
      if (source === null) {
        checked = null;
      } else {
        // 回查原文段落前先等长遮罩 %% 私密批注行，防止正文与批注含相同搜索词时把批注作为命中返回。
        const maskedBody = maskPrivateNoteLines(source.body);
        checked = {
          source,
          maskedBody,
          boundaries: requiresWordBoundary ? wordBoundaries(maskedBody) : null,
        };
      }
      verified.set(chapter.id, checked);
    }
    if (checked === null) {
      notice = CHANGED_SOURCE;
      continue;
    }
    const { source, maskedBody, boundaries } = checked;
    if (candidate.to > maskedBody.length || candidate.from >= candidate.to) {
      throw new Error("索引片段坐标与已核对的章节不一致，请重建缓存。");
    }
    for (let from = maskedBody.indexOf(text, candidate.from);
      from !== -1 && from + text.length <= candidate.to;
      from = maskedBody.indexOf(text, from + 1)) {
      const to = from + text.length;
      if (boundaries !== null && (!boundaries.has(from) || !boundaries.has(to))) continue;
      const hit = quoteForSpan(source, { from, to });
      const key = JSON.stringify([chapter.id, hit.fromU16, hit.toU16]);
      if (seen.has(key)) continue;
      seen.add(key);
      hits.push(hit);
      if (hits.length === MAX_HITS) return result(hits, notice);
    }
  }
  return result(hits, notice);
}

function readingOrder(a: IndexedChapter, b: IndexedChapter): number {
  return a.volumeIndex - b.volumeIndex || a.order - b.order;
}

function findLastMention(entityId: string, cutoff: BookFindCutoff, activeCache: SearchCache): BookFindResult {
  if (!lexicon.characterIds.has(entityId)) return result([], "未找到可独立读取的角色设定。");
  const chapter = chapters.get(cutoff.chapterId);
  if (chapter === undefined) return result([], "截止位置的章节不存在或身份待复核。");
  const source = currentSource(chapter);
  if (source === null) return result([], CHANGED_SOURCE);
  if (source.fileHashHex !== cutoff.fileHashHex || cutoff.offsetU16 > source.body.length) {
    return result([], "截止位置与正式稿版本或范围不符，请重新定位后查询。");
  }

  let ambiguous = false;
  function lastInSource(doc: ChapterSource, before: number): BookQuoteHit | null {
    const maskedBody = maskPrivateNoteLines(doc.body);
    let latest: { readonly from: number; readonly to: number } | null = null;
    for (const mention of locateMentions(maskedBody, lexicon)) {
      if (mention.to > before || !mention.entities.includes(entityId)) continue;
      if (mention.entities.length > 1) ambiguous = true;
      else latest = mention;
    }
    return latest === null ? null : quoteForSpan(doc, latest);
  }
  const ambiguityNotice = () => ambiguous ? AMBIGUOUS_MENTION : null;

  const inCutoff = lastInSource(source, cutoff.offsetU16);
  if (inCutoff !== null) return result([inCutoff], ambiguityNotice());

  const candidates = activeCache.mentionChapters(entityId);
  const ordered = [...chapters.values()]
    .filter((candidate) => candidate !== chapter && candidates.has(candidate.id) && readingOrder(candidate, chapter) <= 0)
    .sort((a, b) => readingOrder(b, a));
  for (let i = 0; i < ordered.length;) {
    const head = ordered[i]!;
    let last: BookQuoteHit | null = null;
    do {
      const candidate = currentSource(ordered[i]!);
      if (candidate === null) return result([], CHANGED_SOURCE);
      const hit = lastInSource(candidate, candidate.body.length);
      if (hit !== null) {
        if (last !== null || readingOrder(head, chapter) === 0) return result([], UNCERTAIN_ORDER);
        last = hit;
      }
      i++;
    } while (i < ordered.length && readingOrder(head, ordered[i]!) === 0);
    if (last !== null) return result([last], ambiguityNotice());
  }
  return result([], ambiguityNotice());
}

function find(request: BookFindRequest): BookFindResult {
  if (progress.state === "unavailable") return result([], progress.message);
  if (request.kind === "status") return result();
  if (progress.state === "building") return result([], retry ? MAINTAINING : "索引尚未完成，请稍后查询。");
  const version = rootVersion();
  const book = mountedBook();
  const activeCache = cache!;
  if (version !== indexedRoot || !sameVolumes(book) || !activeCache.isCurrent()) {
    queueRefresh();
    return result([], CHANGED_SOURCE);
  }
  return request.kind === "text"
    ? findText(request.query, activeCache)
    : findLastMention(request.entityId, request.cutoff, activeCache);
}

port.on("message", (message: IndexWorkerRequest) => {
  switch (message.type) {
    case "close":
      stopped = true;
      clearTimeout(retry);
      cache?.close();
      port.close();
      break;
    case "refresh":
      revision = message.revision;
      queueRefresh(message.chapterId);
      break;
    case "find": {
      let found: BookFindResult;
      try {
        found = withBookReadLock(options.realBookRoot, () => find(message.request));
      } catch (error) {
        indexError(error);
        found = result([], progress.state === "unavailable" ? progress.message : MAINTAINING);
      }
      send({ type: "result", revision, id: message.id, result: found });
      break;
    }
  }
});

queueRefresh();
