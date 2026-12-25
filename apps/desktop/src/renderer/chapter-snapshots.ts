/**
 * 单章本地快照（对标 Scrivener Snapshots）：大改前一键留影，随时对比差异并经 CM6 撤销栈还原。
 * 存储于浏览器 localStorage，独立于书目录与恢复区，单章最多保留最近 15 条。
 */

export const SNAPSHOT_STORAGE_PREFIX = "zhibi.snapshots.v1:";
export const MAX_CHAPTER_SNAPSHOTS = 15;

export interface ChapterSnapshot {
  readonly id: string;
  readonly label: string;
  readonly title: string;
  readonly body: string;
  readonly charCount: number;
  readonly createdAt: number;
}

export interface SnapshotDiffSummary {
  readonly charDelta: number;
  readonly changedParagraphs: number;
  readonly identical: boolean;
}

export interface SnapshotStorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

function defaultStorage(): SnapshotStorageLike | null {
  if (typeof window === "undefined") return null;
  return window.localStorage;
}

function storageKey(bookId: string, chapterId: string): string {
  return `${SNAPSHOT_STORAGE_PREFIX}${encodeURIComponent(bookId)}:${encodeURIComponent(chapterId)}`;
}

function countNonSpaceChars(text: string): number {
  let count = 0;
  for (const ch of text) {
    if (!/\s/u.test(ch)) count += 1;
  }
  return count;
}

function isValidSnapshot(value: unknown): value is ChapterSnapshot {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return false;
  const rec = value as Record<string, unknown>;
  return (
    typeof rec.id === "string" &&
    rec.id.length > 0 &&
    typeof rec.label === "string" &&
    typeof rec.title === "string" &&
    typeof rec.body === "string" &&
    typeof rec.charCount === "number" &&
    Number.isFinite(rec.charCount) &&
    typeof rec.createdAt === "number" &&
    Number.isFinite(rec.createdAt)
  );
}

export function loadChapterSnapshots(
  bookId: string,
  chapterId: string,
  storage?: SnapshotStorageLike | null,
): readonly ChapterSnapshot[] {
  const store = storage === undefined ? defaultStorage() : storage;
  if (store === null) return [];
  try {
    const raw = store.getItem(storageKey(bookId, chapterId));
    if (raw === null) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter(isValidSnapshot)
      .sort((a, b) => b.createdAt - a.createdAt)
      .slice(0, MAX_CHAPTER_SNAPSHOTS);
  } catch (error) {
    if (error instanceof SyntaxError || error instanceof DOMException) return [];
    throw error;
  }
}

function persistChapterSnapshots(
  bookId: string,
  chapterId: string,
  items: readonly ChapterSnapshot[],
  storage?: SnapshotStorageLike | null,
): boolean {
  const store = storage === undefined ? defaultStorage() : storage;
  if (store === null) return false;
  try {
    store.setItem(storageKey(bookId, chapterId), JSON.stringify(items.slice(0, MAX_CHAPTER_SNAPSHOTS)));
    return true;
  } catch (error) {
    if (error instanceof DOMException) return false;
    throw error;
  }
}

export function createChapterSnapshot(
  bookId: string,
  chapterId: string,
  input: { readonly title: string; readonly body: string; readonly label?: string },
  options?: { readonly storage?: SnapshotStorageLike | null; readonly now?: number; readonly id?: string },
): { readonly snapshot: ChapterSnapshot; readonly snapshots: readonly ChapterSnapshot[]; readonly persisted: boolean } {
  const now = options?.now ?? Date.now();
  const id = options?.id ?? `snap_${now}_${Math.random().toString(36).slice(2, 8)}`;
  const d = new Date(now);
  const stamp = `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
  const label = input.label?.trim() || `快照 · ${stamp}`;
  const snapshot: ChapterSnapshot = {
    id,
    label,
    title: input.title,
    body: input.body,
    charCount: countNonSpaceChars(input.body),
    createdAt: now,
  };
  const existing = loadChapterSnapshots(bookId, chapterId, options?.storage);
  const next = [snapshot, ...existing].slice(0, MAX_CHAPTER_SNAPSHOTS);
  const persisted = persistChapterSnapshots(bookId, chapterId, next, options?.storage);
  return { snapshot, snapshots: next, persisted };
}

export function deleteChapterSnapshot(
  bookId: string,
  chapterId: string,
  snapshotId: string,
  storage?: SnapshotStorageLike | null,
): readonly ChapterSnapshot[] {
  const existing = loadChapterSnapshots(bookId, chapterId, storage);
  const next = existing.filter((item) => item.id !== snapshotId);
  persistChapterSnapshots(bookId, chapterId, next, storage);
  return next;
}

export function summarizeSnapshotDiff(currentBody: string, snapshotBody: string): SnapshotDiffSummary {
  const curNorm = currentBody.replace(/\r\n?/g, "\n");
  const snapNorm = snapshotBody.replace(/\r\n?/g, "\n");
  if (curNorm === snapNorm) {
    return { charDelta: 0, changedParagraphs: 0, identical: true };
  }
  const curLines = curNorm.split("\n").map((line) => line.trim()).filter(Boolean);
  const snapLines = snapNorm.split("\n").map((line) => line.trim()).filter(Boolean);
  const curCounts = new Map<string, number>();
  for (const line of curLines) curCounts.set(line, (curCounts.get(line) ?? 0) + 1);
  let shared = 0;
  for (const line of snapLines) {
    const left = curCounts.get(line) ?? 0;
    if (left > 0) {
      shared += 1;
      curCounts.set(line, left - 1);
    }
  }
  const changedParagraphs = Math.max(curLines.length, snapLines.length) - shared;
  return {
    charDelta: countNonSpaceChars(curNorm) - countNonSpaceChars(snapNorm),
    changedParagraphs,
    identical: false,
  };
}
