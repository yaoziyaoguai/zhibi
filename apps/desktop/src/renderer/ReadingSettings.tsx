import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import {
  DEFAULT_ERGONOMICS,
  loadEditorErgonomics,
  saveEditorErgonomics,
  type EditorErgonomics,
} from "./editor-ergonomics.js";
import { InkIcon } from "./InkIcon.js";
import "./editor-flow.css";

export const READING_STORAGE_KEY = "zhibi.reading.v1";
export const PAPER_TONE_STORAGE_KEY = "zhibi.paper.v1";

export type ReadingTheme = "system" | "day" | "night";
export type ReadingTypeface = "serif" | "sans";
export type ReadingSize = "16" | "18" | "20" | "22";
export type PaperTone = "clean" | "warm";

export interface ReadingPreference {
  readonly theme: ReadingTheme;
  readonly typeface: ReadingTypeface;
  readonly size: ReadingSize;
}

export interface ReadingStorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

export interface LoadedReadingPreference {
  readonly value: ReadingPreference;
  readonly notice: string;
  readonly stored: boolean;
}

export interface RectBox {
  readonly left: number;
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
}

export interface ReadingPopoverLayoutInput {
  readonly viewport: { readonly width: number; readonly height: number };
  readonly trigger: RectBox;
  readonly popover: { readonly width: number; readonly height: number };
  readonly avoid?: ReadonlyArray<RectBox>;
  readonly margin?: number;
  readonly gap?: number;
}

export type ReadingPopoverStrategy =
  | "anchored-left"
  | "avoid-left"
  | "avoid-right"
  | "avoid-below"
  | "fallback";

export interface ReadingPopoverPlacement {
  readonly left: number;
  readonly top: number;
  readonly maxHeight: number;
  readonly strategy: ReadingPopoverStrategy;
}

export const DEFAULT_READING: ReadingPreference = {
  theme: "system",
  typeface: "serif",
  size: "18",
};

export const DEFAULT_PAPER_TONE: PaperTone = "clean";

const options = {
  theme: { system: "跟随系统", day: "浅色", night: "深色" },
  typeface: { serif: "宋体", sans: "黑体" },
  size: { "16": "16", "18": "18", "20": "20", "22": "22" },
} as const;

const paperOptions = {
  clean: "纯白",
  warm: "暖纸",
} as const;

const headings = { theme: "界面外观", typeface: "正文字体", size: "正文字号" } as const;
const fields = ["theme", "typeface", "size"] as const;

const DEFAULT_POPOVER_MARGIN = 12;
const DEFAULT_POPOVER_GAP = 12;
const TRIGGER_VERTICAL_OFFSET = 8;
const MIN_BELOW_HEIGHT = 180;
const ESTIMATED_POPOVER_WIDTH = 312;
const ESTIMATED_POPOVER_HEIGHT = 480;

function getBrowserStorage(): ReadingStorageLike | null {
  if (typeof window === "undefined") return null;
  return window.localStorage;
}

export function formatReadingPreference(value: ReadingPreference): string {
  return `${value.theme}/${value.typeface}/${value.size}`;
}

export function parseReadingPreference(raw: string): ReadingPreference | null {
  const [theme, typeface, size, ...rest] = raw.split("/");
  if (
    theme &&
    typeface &&
    size &&
    rest.length === 0 &&
    Object.hasOwn(options.theme, theme) &&
    Object.hasOwn(options.typeface, typeface) &&
    Object.hasOwn(options.size, size)
  ) {
    return {
      theme: theme as ReadingTheme,
      typeface: typeface as ReadingTypeface,
      size: size as ReadingSize,
    };
  }
  return null;
}

export function parsePaperTone(raw: string): PaperTone | null {
  return raw === "clean" || raw === "warm" ? raw : null;
}

export function loadPaperTone(storage?: ReadingStorageLike | null): PaperTone {
  try {
    const store = storage === undefined ? getBrowserStorage() : storage;
    if (store === null) return DEFAULT_PAPER_TONE;
    const saved = store.getItem(PAPER_TONE_STORAGE_KEY);
    return saved === null ? DEFAULT_PAPER_TONE : parsePaperTone(saved) ?? DEFAULT_PAPER_TONE;
  } catch (error) {
    if (!(error instanceof DOMException)) throw error;
    return DEFAULT_PAPER_TONE;
  }
}

export function applyPaperToneToRoot(
  root: { readonly dataset: Record<string, string | undefined> },
  tone: PaperTone,
): void {
  root.dataset.paper = tone;
}

export function syncInitialPaperTone(
  root?: { readonly dataset: Record<string, string | undefined> } | null,
  storage?: ReadingStorageLike | null,
): PaperTone {
  const tone = loadPaperTone(storage);
  if (root) applyPaperToneToRoot(root, tone);
  return tone;
}

export function loadReadingPreference(storage?: ReadingStorageLike | null): LoadedReadingPreference {
  try {
    const store = storage === undefined ? getBrowserStorage() : storage;
    if (store === null) return { value: DEFAULT_READING, notice: "", stored: false };
    const saved = store.getItem(READING_STORAGE_KEY);
    if (saved === null) return { value: DEFAULT_READING, notice: "", stored: false };
    const parsed = parseReadingPreference(saved);
    if (parsed !== null) return { value: parsed, notice: "", stored: true };
    return { value: DEFAULT_READING, notice: "外观记录无效，已恢复默认显示。", stored: false };
  } catch (error) {
    if (!(error instanceof DOMException)) throw error;
    return { value: DEFAULT_READING, notice: "无法读取外观记录，可在本窗口调整。", stored: false };
  }
}

export function applyReadingToRoot(
  root: { readonly dataset: Record<string, string | undefined> },
  value: ReadingPreference,
): boolean {
  const changed =
    root.dataset.theme !== value.theme ||
    root.dataset.typeface !== value.typeface ||
    root.dataset.size !== value.size;
  root.dataset.theme = value.theme;
  root.dataset.typeface = value.typeface;
  root.dataset.size = value.size;
  return changed;
}

/**
 * 在首帧渲染前同步校正根元素外观属性，保留已有明确偏好并抑制初次切色过渡。
 */
export function syncInitialReadingTheme(
  root?: { readonly dataset: Record<string, string | undefined> } | null,
  storage?: ReadingStorageLike | null,
): LoadedReadingPreference {
  const loaded = loadReadingPreference(storage);
  if (root) {
    applyReadingToRoot(root, loaded.value);
  }
  return loaded;
}

function rectsOverlap(a: RectBox, b: RectBox, pad: number): boolean {
  return (
    a.left < b.right + pad &&
    a.right > b.left - pad &&
    a.top < b.bottom + pad &&
    a.bottom > b.top - pad
  );
}

function overlapArea(a: RectBox, b: RectBox): number {
  const w = Math.max(0, Math.min(a.right, b.right) - Math.max(a.left, b.left));
  const h = Math.max(0, Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top));
  return w * h;
}

/**
 * 计算排版弹层在安全区内的坐标：优先贴近触发键向左展开；若会压住保存状态等避让区，
 * 依次尝试避让区左侧、右侧与下方，保证全程位于视口内且不遮挡保存反馈。
 */
export function computeReadingPopoverPosition(
  input: ReadingPopoverLayoutInput,
): ReadingPopoverPlacement {
  const margin = input.margin ?? DEFAULT_POPOVER_MARGIN;
  const gap = input.gap ?? DEFAULT_POPOVER_GAP;
  const { viewport, trigger, popover } = input;
  const maxWidth = Math.max(0, viewport.width - margin * 2);
  const width = Math.min(popover.width, maxWidth);
  const minLeft = margin;
  const maxLeft = Math.max(margin, viewport.width - margin - width);
  const clampLeft = (value: number) => Math.round(Math.max(minLeft, Math.min(value, maxLeft)));

  const defaultTop = Math.round(Math.max(margin, trigger.bottom + TRIGGER_VERTICAL_OFFSET));
  const maxHeightAt = (top: number) => Math.max(160, Math.floor(viewport.height - top - margin));
  const makeBox = (left: number, top: number): RectBox => {
    const height = Math.min(popover.height, maxHeightAt(top));
    return { left, top, right: left + width, bottom: top + height };
  };

  const viewportBox: RectBox = { left: 0, top: 0, right: viewport.width, bottom: viewport.height };
  const avoids = (input.avoid ?? []).filter(
    (box) => box.right > box.left && box.bottom > box.top && rectsOverlap(box, viewportBox, 0),
  );
  const isClear = (box: RectBox) => avoids.every((avoid) => !rectsOverlap(box, avoid, gap));

  // 1. 优先右对齐触发按钮向左展开
  const anchoredLeft = clampLeft(trigger.right - width);
  const anchoredBox = makeBox(anchoredLeft, defaultTop);
  if (isClear(anchoredBox)) {
    return {
      left: anchoredLeft,
      top: defaultTop,
      maxHeight: maxHeightAt(defaultTop),
      strategy: "anchored-left",
    };
  }

  // 2. 优先整体向左避让垂直方向重叠的保存状态区
  const verticalOverlaps = avoids.filter(
    (avoid) => anchoredBox.top < avoid.bottom + gap && anchoredBox.bottom > avoid.top - gap,
  );
  if (verticalOverlaps.length > 0) {
    const minAvoidLeft = Math.min(...verticalOverlaps.map((avoid) => avoid.left));
    const leftCandidate = Math.floor(minAvoidLeft - gap - width);
    if (leftCandidate >= minLeft) {
      const leftBox = makeBox(leftCandidate, defaultTop);
      if (isClear(leftBox)) {
        return {
          left: leftCandidate,
          top: defaultTop,
          maxHeight: maxHeightAt(defaultTop),
          strategy: "avoid-left",
        };
      }
    }

    // 3. 左侧空间不足时，退而放避让区右侧（例如左半屏极窄分屏）
    const maxAvoidRight = Math.max(...verticalOverlaps.map((avoid) => avoid.right));
    const rightCandidate = Math.ceil(maxAvoidRight + gap);
    if (rightCandidate <= maxLeft) {
      const rightBox = makeBox(rightCandidate, defaultTop);
      if (isClear(rightBox)) {
        return {
          left: rightCandidate,
          top: defaultTop,
          maxHeight: maxHeightAt(defaultTop),
          strategy: "avoid-right",
        };
      }
    }
  }

  // 4. 左右均放不下时，顺延到避让区下方并保留可滚动高度
  const horizontalOverlaps = avoids.filter(
    (avoid) => anchoredBox.left < avoid.right + gap && anchoredBox.right > avoid.left - gap,
  );
  if (horizontalOverlaps.length > 0) {
    const maxAvoidBottom = Math.max(...horizontalOverlaps.map((avoid) => avoid.bottom));
    const belowTop = Math.ceil(maxAvoidBottom + gap);
    if (viewport.height - belowTop - margin >= MIN_BELOW_HEIGHT) {
      return {
        left: anchoredLeft,
        top: belowTop,
        maxHeight: maxHeightAt(belowTop),
        strategy: "avoid-below",
      };
    }
  }

  // 5. 极窄极矮视口兜底：停留在视口安全边界内，取重叠面积最小且偏左的位置
  const candidates = [minLeft, anchoredLeft, maxLeft];
  let bestLeft = minLeft;
  let bestOverlap = Number.POSITIVE_INFINITY;
  for (const candidate of candidates) {
    const box = makeBox(candidate, defaultTop);
    const total = avoids.reduce((sum, avoid) => sum + overlapArea(box, avoid), 0);
    if (total < bestOverlap) {
      bestOverlap = total;
      bestLeft = candidate;
    }
  }
  return {
    left: bestLeft,
    top: defaultTop,
    maxHeight: maxHeightAt(defaultTop),
    strategy: "fallback",
  };
}

export function shouldRestoreReadingTriggerFocus(input: {
  readonly explicitClose: boolean;
  readonly hadFocusInside: boolean;
  readonly focusLostOrInside: boolean;
}): boolean {
  return input.explicitClose || (input.hadFocusInside && input.focusLostOrInside);
}

function toggleEventNewState(event: Event): "open" | "closed" | null {
  if (!("newState" in event)) return null;
  const state = (event as ToggleEvent).newState;
  return state === "open" || state === "closed" ? state : null;
}

function isPopoverElementOpen(element: HTMLElement): boolean {
  try {
    return element.matches(":popover-open");
  } catch {
    return false;
  }
}

function readVisibleRect(element: HTMLElement | null): RectBox | null {
  if (!element || element.closest("[hidden]")) return null;
  const rect = element.getBoundingClientRect();
  if (rect.width <= 0 || rect.height <= 0) return null;
  return { left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom };
}

function collectAvoidTargets(): {
  readonly actionsRect: RectBox | null;
  readonly statusRect: RectBox | null;
} {
  const status = document.querySelector<HTMLElement>('[data-testid="save-status"]');
  const statusRect = readVisibleRect(status);
  const actionsRect = readVisibleRect(status?.closest<HTMLElement>(".chapter-actions") ?? null);
  return { actionsRect, statusRect };
}

let cancelPendingPaperGuard: (() => void) | null = null;

function beginPaperTransitionGuard(root: HTMLElement): () => void {
  cancelPendingPaperGuard?.();
  root.dataset.changingPaper = "true";
  if (typeof requestAnimationFrame !== "function") {
    delete root.dataset.changingPaper;
    cancelPendingPaperGuard = null;
    return () => {};
  }
  let frame1 = 0;
  let frame2 = 0;
  let cleared = false;
  const finish = () => {
    if (cleared) return;
    cleared = true;
    cancelAnimationFrame(frame1);
    cancelAnimationFrame(frame2);
    delete root.dataset.changingPaper;
    if (cancelPendingPaperGuard === finish) {
      cancelPendingPaperGuard = null;
    }
  };
  frame1 = requestAnimationFrame(() => {
    frame2 = requestAnimationFrame(finish);
  });
  cancelPendingPaperGuard = finish;
  return finish;
}

// 模块加载即同步应用主题属性（早于 React 首次挂载），减少与静态 HTML 初始属性之间的首帧闪色。
if (typeof document !== "undefined" && document.documentElement) {
  const root = document.documentElement;
  beginPaperTransitionGuard(root);
  syncInitialReadingTheme(root);
  syncInitialPaperTone(root);
}

export function ReadingSettings() {
  const [{ value, notice }, setReading] = useState<LoadedReadingPreference>(() =>
    loadReadingPreference(),
  );
  const [paperTone, setPaperTone] = useState<PaperTone>(() => loadPaperTone());
  const [ergo, setErgo] = useState<EditorErgonomics>(() => loadEditorErgonomics());

  function updateErgo(patch: Partial<EditorErgonomics>) {
    const next: EditorErgonomics = { ...ergo, ...patch };
    setErgo(next);
    saveEditorErgonomics(next);
    if (typeof window !== "undefined") {
      window.dispatchEvent(new CustomEvent("zhibi:ergonomics-changed", { detail: next }));
    }
  }
  const [open, setOpen] = useState(false);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const popoverRef = useRef<HTMLElement>(null);
  const restoreFocusRef = useRef(false);
  const hadFocusInsideRef = useRef(false);

  const updatePlacement = useCallback((measureActual: boolean) => {
    const trigger = triggerRef.current;
    const popover = popoverRef.current;
    if (!trigger || !popover) return;
    const triggerRect = trigger.getBoundingClientRect();
    const actualRect = measureActual ? popover.getBoundingClientRect() : null;
    const viewport = { width: window.innerWidth, height: window.innerHeight };
    const popoverSize = {
      width:
        actualRect && actualRect.width > 0
          ? actualRect.width
          : Math.min(ESTIMATED_POPOVER_WIDTH, Math.max(240, viewport.width - 24)),
      height:
        actualRect && actualRect.height > 0 ? actualRect.height : ESTIMATED_POPOVER_HEIGHT,
    };
    const { actionsRect, statusRect } = collectAvoidTargets();
    const primaryAvoid = actionsRect ? [actionsRect] : statusRect ? [statusRect] : [];
    let placement = computeReadingPopoverPosition({
      viewport,
      trigger: triggerRect,
      popover: popoverSize,
      avoid: primaryAvoid,
    });
    // 若整条章头操作区在窄屏下无法完全避让，至少确保保存状态文本本身不被压住。
    if (placement.strategy === "fallback" && actionsRect !== null && statusRect !== null) {
      placement = computeReadingPopoverPosition({
        viewport,
        trigger: triggerRect,
        popover: popoverSize,
        avoid: [statusRect],
      });
    }
    popover.style.setProperty("--reading-popover-left", `${placement.left}px`);
    popover.style.setProperty("--reading-popover-top", `${placement.top}px`);
    popover.style.setProperty("--reading-popover-right", "auto");
    popover.style.setProperty("--reading-popover-max-height", `${placement.maxHeight}px`);
    popover.dataset.placement = placement.strategy;
  }, []);

  useLayoutEffect(() => {
    const root = document.documentElement;
    if (
      root.dataset.theme === value.theme &&
      root.dataset.typeface === value.typeface &&
      root.dataset.size === value.size &&
      root.dataset.paper === paperTone
    ) {
      return;
    }
    const cancelGuard = beginPaperTransitionGuard(root);
    applyReadingToRoot(root, value);
    applyPaperToneToRoot(root, paperTone);
    return cancelGuard;
  }, [value, paperTone]);

  useLayoutEffect(() => {
    if (open) updatePlacement(true);
  }, [open, value.size, value.typeface, paperTone, notice, updatePlacement]);

  useEffect(() => {
    const popover = popoverRef.current;
    if (!popover) return;

    const onBeforeToggle = (event: Event) => {
      if (toggleEventNewState(event) === "open") {
        restoreFocusRef.current = false;
        hadFocusInsideRef.current = false;
        updatePlacement(false);
      }
    };

    const onToggle = (event: Event) => {
      const state = toggleEventNewState(event);
      if (state === "open") {
        setOpen(true);
        updatePlacement(true);
        return;
      }
      if (state === "closed") {
        setOpen(false);
        const active = document.activeElement;
        const focusLostOrInside =
          active === null ||
          active === document.body ||
          active === document.documentElement ||
          popover.contains(active);
        const shouldRestore = shouldRestoreReadingTriggerFocus({
          explicitClose: restoreFocusRef.current,
          hadFocusInside: hadFocusInsideRef.current,
          focusLostOrInside,
        });
        restoreFocusRef.current = false;
        hadFocusInsideRef.current = false;
        if (shouldRestore) {
          triggerRef.current?.focus();
        }
      }
    };

    const onFocusIn = () => {
      hadFocusInsideRef.current = true;
    };

    popover.addEventListener("beforetoggle", onBeforeToggle);
    popover.addEventListener("toggle", onToggle);
    popover.addEventListener("focusin", onFocusIn);
    return () => {
      popover.removeEventListener("beforetoggle", onBeforeToggle);
      popover.removeEventListener("toggle", onToggle);
      popover.removeEventListener("focusin", onFocusIn);
    };
  }, [updatePlacement]);

  useEffect(() => {
    if (!open) return;

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.isComposing || event.defaultPrevented) return;
      const popover = popoverRef.current;
      if (!popover || !isPopoverElementOpen(popover)) return;
      if (document.querySelector("dialog[open]")) return;
      restoreFocusRef.current = true;
      event.preventDefault();
      event.stopPropagation();
      if (typeof popover.hidePopover === "function") {
        popover.hidePopover();
      }
      triggerRef.current?.focus();
    };

    const onViewportChange = () => updatePlacement(true);

    window.addEventListener("keydown", onKeyDown, true);
    window.addEventListener("resize", onViewportChange);
    document.addEventListener("scroll", onViewportChange, true);
    return () => {
      window.removeEventListener("keydown", onKeyDown, true);
      window.removeEventListener("resize", onViewportChange);
      document.removeEventListener("scroll", onViewportChange, true);
    };
  }, [open, updatePlacement]);

  function apply(next: ReadingPreference) {
    try {
      const store = getBrowserStorage();
      if (store === null) {
        setReading({ value: next, notice: "无法保存外观，本次调整仅对当前窗口生效。", stored: false });
        return;
      }
      store.setItem(READING_STORAGE_KEY, formatReadingPreference(next));
      setReading({ value: next, notice: "", stored: true });
    } catch (error) {
      if (!(error instanceof DOMException)) throw error;
      setReading({ value: next, notice: "无法保存外观，本次调整仅对当前窗口生效。", stored: false });
    }
  }

  function applyPaper(next: PaperTone) {
    setPaperTone(next);
    try {
      const store = getBrowserStorage();
      store?.setItem(PAPER_TONE_STORAGE_KEY, next);
    } catch (error) {
      if (!(error instanceof DOMException)) throw error;
    }
  }

  function updateField(field: (typeof fields)[number], id: string) {
    if (field === "theme" && Object.hasOwn(options.theme, id)) {
      apply({ ...value, theme: id as ReadingTheme });
    } else if (field === "typeface" && Object.hasOwn(options.typeface, id)) {
      apply({ ...value, typeface: id as ReadingTypeface });
    } else if (field === "size" && Object.hasOwn(options.size, id)) {
      apply({ ...value, size: id as ReadingSize });
    }
  }

  return <>
    <button
      ref={triggerRef}
      type="button"
      popoverTarget="reading-settings"
      aria-controls="reading-settings"
      aria-expanded={open}
      className="btn btn-ghost reading-toggle"
      data-testid="reading-toggle"
      title="调整日夜外观、正文字体与字号"
    >
      <InkIcon name="type" />排版
    </button>
    <section ref={popoverRef} popover="auto" id="reading-settings" aria-label="外观与排版">
      <header>
        <h2>外观与排版</h2>
        <button
          className="btn btn-ghost"
          type="button"
          aria-label="关闭排版设置"
          popoverTarget="reading-settings"
          popoverTargetAction="hide"
          onClick={() => {
            restoreFocusRef.current = true;
          }}
        >
          <InkIcon name="close" />
        </button>
      </header>
      {fields.map((field) => (
        <fieldset key={field}>
          <legend>{headings[field]}</legend>
          <div>
            {Object.entries(options[field]).map(([id, label]) => (
              <button
                type="button"
                key={id}
                aria-pressed={value[field] === id}
                data-testid={`reading-${id}`}
                onClick={() => updateField(field, id)}
              >
                {label}
              </button>
            ))}
          </div>
        </fieldset>
      ))}
      <fieldset>
        <legend>稿纸底色（仅正文区）</legend>
        <div>
          {(Object.entries(paperOptions) as readonly [PaperTone, string][]).map(([id, label]) => (
            <button
              type="button"
              key={id}
              aria-pressed={paperTone === id}
              data-testid={`reading-paper-${id}`}
              onClick={() => applyPaper(id)}
            >
              {label}
            </button>
          ))}
        </div>
      </fieldset>
      <div className="reading-ergo-group" aria-label="码字手感">
        <label className="reading-ergo-row">
          <span>首行两格视觉缩进</span>
          <input
            type="checkbox"
            data-testid="reading-indent-toggle"
            checked={ergo.firstLineIndent}
            onChange={(event) => updateErgo({ firstLineIndent: event.currentTarget.checked })}
          />
        </label>
        <label className="reading-ergo-row">
          <span>打字机居中滚动</span>
          <input
            type="checkbox"
            data-testid="reading-typewriter-toggle"
            checked={ergo.typewriterScroll}
            onChange={(event) => updateErgo({ typewriterScroll: event.currentTarget.checked })}
          />
        </label>
        <label className="reading-ergo-row">
          <span>中文成对标点自动补全</span>
          <input
            type="checkbox"
            data-testid="reading-pairs-toggle"
            checked={ergo.smartChinesePairs}
            onChange={(event) => updateErgo({ smartChinesePairs: event.currentTarget.checked })}
          />
        </label>
        <label className="reading-ergo-row">
          <span>人物设定下划线与悬停卡</span>
          <input
            type="checkbox"
            data-testid="reading-entity-hover-toggle"
            checked={ergo.entityHighlight}
            onChange={(event) => updateErgo({ entityHighlight: event.currentTarget.checked })}
          />
        </label>
      </div>
      <div className="reading-specimen">天快亮了，窗外落着细雨。</div>
      <footer>
        <span>仅在本机保存</span>
        <button
          type="button"
          className="zstudio-link"
          onClick={() => {
            apply(DEFAULT_READING);
            applyPaper(DEFAULT_PAPER_TONE);
            updateErgo(DEFAULT_ERGONOMICS);
          }}
        >
          恢复默认
        </button>
      </footer>
      {notice && <p role="status">{notice}</p>}
    </section>
  </>;
}
