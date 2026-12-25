/**
 * 中文码字人体工学偏好：独立存储键，绝不修改 zhibi.reading.v1 的三段格式。
 */

export const ERGONOMICS_STORAGE_KEY = "zhibi.ergonomics.v1";

export interface EditorErgonomics {
  /** 首行两字符视觉缩进（仅影响渲染，不污染底层 Markdown）。 */
  readonly firstLineIndent: boolean;
  /** 打字机居中滚动：输入时光标尽量停留在屏幕黄金高度。 */
  readonly typewriterScroll: boolean;
  /** 非组字态自动补全中文成对标点（“”《》「」『』（））。 */
  readonly smartChinesePairs: boolean;
  /** 正文已登记人物/设定微光下划线与悬停看卡（仅显示当前章可见事实）。 */
  readonly entityHighlight: boolean;
}

export const DEFAULT_ERGONOMICS: EditorErgonomics = {
  firstLineIndent: false,
  typewriterScroll: false,
  smartChinesePairs: true,
  entityHighlight: true,
};

export interface ErgonomicsStorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

function defaultStorage(): ErgonomicsStorageLike | null {
  if (typeof window === "undefined") return null;
  return window.localStorage;
}

export function parseEditorErgonomics(raw: string): EditorErgonomics | null {
  try {
    const parsed: unknown = JSON.parse(raw);
    if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) return null;
    const rec = parsed as Record<string, unknown>;
    return {
      firstLineIndent: typeof rec.firstLineIndent === "boolean" ? rec.firstLineIndent : DEFAULT_ERGONOMICS.firstLineIndent,
      typewriterScroll: typeof rec.typewriterScroll === "boolean" ? rec.typewriterScroll : DEFAULT_ERGONOMICS.typewriterScroll,
      smartChinesePairs: typeof rec.smartChinesePairs === "boolean" ? rec.smartChinesePairs : DEFAULT_ERGONOMICS.smartChinesePairs,
      entityHighlight: typeof rec.entityHighlight === "boolean" ? rec.entityHighlight : DEFAULT_ERGONOMICS.entityHighlight,
    };
  } catch (error) {
    if (error instanceof SyntaxError) return null;
    throw error;
  }
}

export function loadEditorErgonomics(storage?: ErgonomicsStorageLike | null): EditorErgonomics {
  const store = storage === undefined ? defaultStorage() : storage;
  if (store === null) return DEFAULT_ERGONOMICS;
  try {
    const raw = store.getItem(ERGONOMICS_STORAGE_KEY);
    if (raw === null) return DEFAULT_ERGONOMICS;
    return parseEditorErgonomics(raw) ?? DEFAULT_ERGONOMICS;
  } catch (error) {
    if (error instanceof DOMException) return DEFAULT_ERGONOMICS;
    throw error;
  }
}

export function saveEditorErgonomics(
  prefs: EditorErgonomics,
  storage?: ErgonomicsStorageLike | null,
): void {
  const store = storage === undefined ? defaultStorage() : storage;
  if (store === null) return;
  try {
    store.setItem(ERGONOMICS_STORAGE_KEY, JSON.stringify(prefs));
  } catch (error) {
    if (!(error instanceof DOMException)) throw error;
  }
}

export const CHINESE_OPEN_PAIRS: Readonly<Record<string, string>> = {
  "“": "”",
  "‘": "’",
  "《": "》",
  "「": "」",
  "『": "』",
  "（": "）",
};

export const CHINESE_CLOSE_CHARS: ReadonlySet<string> = new Set(Object.values(CHINESE_OPEN_PAIRS));
