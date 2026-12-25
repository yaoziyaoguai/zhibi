/**
 * 纯本地每日码字目标追踪：无社交排行、无打卡压力，仅记录净新增字数与近 14 天趋势。
 */

export const DAILY_PROGRESS_STORAGE_KEY = "zhibi.daily.v1";
export const DAILY_TARGET_PRESETS = [2000, 4000, 6000, 8000] as const;

export interface DailyProgressState {
  readonly target: number;
  readonly byDate: Readonly<Record<string, number>>;
  readonly highWaterByDate?: Readonly<Record<string, Readonly<Record<string, number>>>>;
}

export interface DailyStorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

const MAX_DAYS_RETAINED = 14;

function defaultStorage(): DailyStorageLike | null {
  if (typeof window === "undefined") return null;
  return window.localStorage;
}

export function localDateKey(date: Date = new Date()): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, "0");
  const d = String(date.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

export function defaultDailyProgress(): DailyProgressState {
  return { target: 4000, byDate: {} };
}

export function loadDailyProgress(storage?: DailyStorageLike | null): DailyProgressState {
  const store = storage === undefined ? defaultStorage() : storage;
  if (store === null) return defaultDailyProgress();
  try {
    const raw = store.getItem(DAILY_PROGRESS_STORAGE_KEY);
    if (raw === null) return defaultDailyProgress();
    const parsed: unknown = JSON.parse(raw);
    if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) return defaultDailyProgress();
    const rec = parsed as Record<string, unknown>;
    const target =
      typeof rec.target === "number" && Number.isFinite(rec.target) && rec.target >= 200 && rec.target <= 50_000
        ? Math.round(rec.target)
        : 4000;
    const byDate: Record<string, number> = {};
    if (rec.byDate !== null && typeof rec.byDate === "object" && !Array.isArray(rec.byDate)) {
      for (const [key, value] of Object.entries(rec.byDate as Record<string, unknown>)) {
        if (/^\d{4}-\d{2}-\d{2}$/.test(key) && typeof value === "number" && Number.isFinite(value) && value >= 0) {
          byDate[key] = Math.round(value);
        }
      }
    }
    const highWaterByDate: Record<string, Record<string, number>> = {};
    if (rec.highWaterByDate !== null && typeof rec.highWaterByDate === "object" && !Array.isArray(rec.highWaterByDate)) {
      for (const [dayKey, mapVal] of Object.entries(rec.highWaterByDate as Record<string, unknown>)) {
        if (!/^\d{4}-\d{2}-\d{2}$/.test(dayKey) || mapVal === null || typeof mapVal !== "object" || Array.isArray(mapVal)) continue;
        const dayOut: Record<string, number> = {};
        for (const [chKey, countVal] of Object.entries(mapVal as Record<string, unknown>)) {
          if (typeof countVal === "number" && Number.isFinite(countVal) && countVal >= 0) {
            dayOut[chKey] = Math.round(countVal);
          }
        }
        highWaterByDate[dayKey] = dayOut;
      }
    }
    return { target, byDate, highWaterByDate };
  } catch (error) {
    if (error instanceof SyntaxError || error instanceof DOMException) return defaultDailyProgress();
    throw error;
  }
}

function pruneDays<T>(record: Readonly<Record<string, T>>): Record<string, T> {
  const entries = Object.entries(record)
    .sort(([a], [b]) => b.localeCompare(a))
    .slice(0, MAX_DAYS_RETAINED);
  return Object.fromEntries(entries);
}

export function saveDailyProgress(state: DailyProgressState, storage?: DailyStorageLike | null): void {
  const store = storage === undefined ? defaultStorage() : storage;
  if (store === null) return;
  try {
    store.setItem(
      DAILY_PROGRESS_STORAGE_KEY,
      JSON.stringify({
        target: state.target,
        byDate: pruneDays(state.byDate),
        ...(state.highWaterByDate ? { highWaterByDate: pruneDays(state.highWaterByDate) } : {}),
      }),
    );
  } catch (error) {
    if (!(error instanceof DOMException)) throw error;
  }
}

/** 按单章当日最高水位线（High-Water Mark）累加净新增字数，删字再撤销或还原旧快照绝不虚增。 */
export function observeChapterWordCount(
  current: DailyProgressState,
  input: {
    readonly bookId: string;
    readonly chapterId: string;
    readonly count: number;
    readonly dateKey?: string;
  },
): DailyProgressState {
  if (!Number.isFinite(input.count) || input.count < 0) return current;
  const count = Math.round(input.count);
  const dateKey = input.dateKey ?? localDateKey();
  const chapterKey = `${input.bookId}:${input.chapterId}`;
  const existingDays = current.highWaterByDate ?? {};
  const dayMap = existingDays[dateKey] ?? {};
  const existingWater = dayMap[chapterKey];
  if (existingWater === undefined) {
    return {
      target: current.target,
      byDate: current.byDate,
      highWaterByDate: pruneDays({ ...existingDays, [dateKey]: { ...dayMap, [chapterKey]: count } }),
    };
  }
  if (count <= existingWater) return current;
  const delta = count - existingWater;
  const prevWords = current.byDate[dateKey] ?? 0;
  return {
    target: current.target,
    byDate: pruneDays({ ...current.byDate, [dateKey]: prevWords + delta }),
    highWaterByDate: pruneDays({ ...existingDays, [dateKey]: { ...dayMap, [chapterKey]: count } }),
  };
}

/** 仅累加正向净增量（切章或打开旧章时只重置基线，绝不虚增存量字数）。 */
export function recordDailyWordDelta(
  current: DailyProgressState,
  delta: number,
  dateKey: string = localDateKey(),
): DailyProgressState {
  if (!Number.isFinite(delta) || delta <= 0) return current;
  const prev = current.byDate[dateKey] ?? 0;
  return {
    target: current.target,
    byDate: pruneDays({ ...current.byDate, [dateKey]: prev + Math.round(delta) }),
  };
}

export function recentSevenDayBars(
  state: DailyProgressState,
  today: Date = new Date(),
): readonly { readonly dateKey: string; readonly label: string; readonly words: number; readonly ratio: number }[] {
  const bars: { dateKey: string; label: string; words: number; ratio: number }[] = [];
  for (let offset = 6; offset >= 0; offset -= 1) {
    const d = new Date(today.getFullYear(), today.getMonth(), today.getDate() - offset);
    const key = localDateKey(d);
    const words = state.byDate[key] ?? 0;
    bars.push({
      dateKey: key,
      label: offset === 0 ? "今天" : `${d.getMonth() + 1}/${d.getDate()}`,
      words,
      ratio: Math.min(1, state.target > 0 ? words / state.target : 0),
    });
  }
  return bars;
}
