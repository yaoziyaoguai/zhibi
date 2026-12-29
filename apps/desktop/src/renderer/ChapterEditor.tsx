import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { defaultKeymap, historyKeymap, isolateHistory, redo, undo } from "@codemirror/commands";
import { Annotation, Compartment, EditorSelection, EditorState, Prec, RangeSetBuilder, StateEffect, StateField, Transaction, type Range, type Text } from "@codemirror/state";
import { Decoration, EditorView, keymap, placeholder, ViewPlugin, WidgetType, type DecorationSet, type ViewUpdate } from "@codemirror/view";
import { privateNoteRanges } from "@zhibi/narrative";
import {
  BookReadError,
  WorkspaceRpcError,
  type BookChapterDocument,
  type BookEntityDocument,
  type BookEntitySummary,
  type BookFact,
  type BookPoint,
  type BookQuoteHit,
  type BookRecoveryCandidate,
  type BookRecoveryVersion,
  type BookStyleProfileSummary,
  type WorkspacePortClient,
} from "@zhibi/book/client";
import {
  locateSpan,
  type ExactSpan,
  type HookArchetype,
  type NarrativeCraftMode,
  type Polish,
} from "../shared/studio-contract.js";
import { chapterEditorExtensions, chapterTextField, changeRawBody, changeTitle, characterCount,
  manuscriptCount, normalizedBody, setChapterFormat } from "./chapter-editor-state.js";
import { chapterText, errorMessage, type ChapterSession, type ChapterText } from "./chapter-session.js";
import { ChapterHeader } from "./ChapterHeader.js";
import { entityKindLabel } from "./EntityPanel.js";
import {
  CHINESE_CLOSE_CHARS,
  CHINESE_OPEN_PAIRS,
  loadEditorErgonomics,
  type EditorErgonomics,
} from "./editor-ergonomics.js";
import { computeParagraphHunks, resolveHunkRange, type ParagraphDiffHunk } from "./editor-hunk-diff.js";
import { comparisonExternalVersions, readComparison, RecoveryComparison, type Comparison } from "./RecoveryComparison.js";
import "./editor-flow.css";

const quoteChanged = "原文已变化，请重新搜索。";
const quoteAmbiguous = "原文位置不唯一，请重新搜索。";
const sentenceBoundary = /[\n。！？!?；;]/u;

export function isWholeChapterChange(
  change: { readonly from: number; readonly to: number },
  docLength: number,
): boolean {
  return change.from === 0 && change.to === docLength;
}

export function quoteRange(body: string, { quote, prefix, suffix, needsContext }: BookQuoteHit) {
  if (quote.length === 0) throw new Error("检索结果缺少原句");
  let first: number | null = null;
  let contextual: number | null = null;
  let hasMultiple = false;
  for (let from = body.indexOf(quote); from !== -1; from = body.indexOf(quote, from + 1)) {
    const to = from + quote.length;
    // 索引返回完整原句（LF 不计入引文），句首加字后不能把旧句当成子串跳转。
    if (from > 0 && !sentenceBoundary.test(body.charAt(from - 1))) continue;
    if (to < body.length && body.charAt(to) !== "\n" && !sentenceBoundary.test(body.charAt(to - 1))) continue;
    if (first === null) first = from;
    else hasMultiple = true;
    if (from >= prefix.length && body.startsWith(prefix, from - prefix.length) && body.startsWith(suffix, to)) {
      if (contextual !== null) return quoteAmbiguous;
      contextual = from;
    }
  }
  const from = needsContext || hasMultiple ? contextual : first;
  if (from === null) return hasMultiple ? quoteAmbiguous : quoteChanged;
  if (overlapsPrivateNoteLine(body, from, from + quote.length)) return "原句与私密批注重叠，无法跳转。";
  return { from, to: from + quote.length };
}

interface SpanSelectionOptions {
  readonly fileHashHex?: string;
  readonly opinionId?: string;
  readonly exact?: boolean;
}

export interface ChapterEditorAccess {
  readonly session: ChapterSession;
  focusBody(preventScroll?: boolean): void;
  visibleAnchor(): number | null;
  lineTop(pos: number): number | null;
  readCursor(): { readonly doc: Text; readonly head: number } | null;
  readSelection(): { readonly doc: Text; readonly from: number; readonly to: number; readonly head: number } | null;
  selectQuote(hit: BookQuoteHit): string | null;
  selectSpan(span: ExactSpan, options?: SpanSelectionOptions): string | null;
  acceptNewOrder(doc: BookChapterDocument): void;
  applyWritingChange(change: { readonly from: number; readonly to: number; readonly insert: string }): void;
  openHunkReview?(proposedBody: string, label?: string): boolean;
  openInlineAi?(mode?: "selection" | "cursor"): boolean;
}

export interface InlineAiCommandPayload {
  readonly mode: "selection" | "cursor";
  readonly instruction: string;
  readonly polish?: Polish;
  readonly craftMode?: NarrativeCraftMode;
  readonly hookArchetype?: HookArchetype;
  readonly autoSubmit?: boolean;
}

export interface EditorPopoverPositionInput {
  readonly anchorTop: number;
  readonly anchorBottom: number;
  readonly anchorLeft: number;
  readonly width: number;
  readonly height: number;
  readonly viewportWidth: number;
  readonly viewportHeight: number;
  readonly minTop?: number;
  readonly pad?: number;
}

export interface EditorPopoverPosition {
  readonly left: number;
  readonly top: number;
  readonly placement: "bottom" | "top";
}

/** 统一计算编辑器行内浮层坐标：下半屏空间不足自动向锚点上方翻转（Flip above），并在安全视口内 Clamp。 */
export function computeEditorPopoverPosition({
  anchorTop,
  anchorBottom,
  anchorLeft,
  width,
  height,
  viewportWidth,
  viewportHeight,
  minTop = 56,
  pad = 16,
}: EditorPopoverPositionInput): EditorPopoverPosition {
  const safePad = Math.max(0, pad);
  const safeMinTop = Math.max(safePad, minTop);
  const gap = 8;
  const maxLeft = Math.max(safePad, viewportWidth - width - safePad);
  const left = Math.max(safePad, Math.min(anchorLeft, maxLeft));

  const belowTop = anchorBottom + gap;
  const aboveTop = anchorTop - gap - height;
  const maxTop = Math.max(safeMinTop, viewportHeight - height - safePad);
  const fitsBelow = belowTop + height + safePad <= viewportHeight;
  const fitsAbove = aboveTop >= safeMinTop;

  if (fitsBelow) {
    return {
      left,
      top: Math.max(safeMinTop, Math.min(belowTop, maxTop)),
      placement: "bottom",
    };
  }
  if (fitsAbove) {
    return {
      left,
      top: Math.max(safeMinTop, Math.min(aboveTop, maxTop)),
      placement: "top",
    };
  }
  const belowSpace = viewportHeight - safePad - belowTop;
  const aboveSpace = anchorTop - gap - safeMinTop;
  const placement: "bottom" | "top" = aboveSpace > belowSpace ? "top" : "bottom";
  const rawTop = placement === "top" ? aboveTop : belowTop;
  return {
    left,
    top: Math.max(safeMinTop, Math.min(rawTop, maxTop)),
    placement,
  };
}

export interface SelectionCraftChipSpec {
  readonly label: "黄金开篇抓手" | "章末留钩子" | "埋反转";
  readonly craftMode: "opening_grab" | "chapter_hook" | "plot_reversal";
  readonly instruction: string;
}

/** 按选区在正文中的位置动态决策第 5 枚技法芯片（章首 <= 520 / 距章尾 <= 420 / 章中；短章首尾重叠区按更靠近章首或章尾消歧）。 */
export function resolveSelectionCraftChip(
  selectionFrom: number,
  selectionTo: number,
  docLength: number,
): SelectionCraftChipSpec {
  const distToEnd = Math.max(0, docLength - Math.max(selectionFrom, selectionTo));
  const inOpeningZone = selectionFrom <= 520;
  const inEndingZone = distToEnd <= 420;

  if (inOpeningZone && inEndingZone) {
    if (selectionFrom > 0 && distToEnd < selectionFrom) {
      return {
        label: "章末留钩子",
        craftMode: "chapter_hook",
        instruction: "把这段章末收尾改写为悬念未决或局势骤变的高张力断章钩子",
      };
    }
    return {
      label: "黄金开篇抓手",
      craftMode: "opening_grab",
      instruction: "强化这段开篇的现场冲突、反差细节与追读抓手，砍掉慢热铺垫",
    };
  }
  if (inOpeningZone) {
    return {
      label: "黄金开篇抓手",
      craftMode: "opening_grab",
      instruction: "强化这段开篇的现场冲突、反差细节与追读抓手，砍掉慢热铺垫",
    };
  }
  if (inEndingZone) {
    return {
      label: "章末留钩子",
      craftMode: "chapter_hook",
      instruction: "把这段章末收尾改写为悬念未决或局势骤变的高张力断章钩子",
    };
  }
  return {
    label: "埋反转",
    craftMode: "plot_reversal",
    instruction: "结合前文线索在这段埋入合理的认知错位或局势反转伏笔",
  };
}

export interface ChapterCritiqueAnchor {
  readonly opinionId: string;
  readonly fileHashHex?: string;
  readonly span: ExactSpan;
  readonly text: string;
}

type SpanRange = Pick<ExactSpan, "from" | "to">;
type ChapterVersion = Pick<ChapterSession["view"], "sha" | "unsaved">;
interface TrackedCritique {
  readonly fileHashHex?: string;
  readonly span: ExactSpan;
  readonly range: SpanRange | null;
}

export function overlapsPrivateNoteLine(text: string, from: number, to: number): boolean {
  return privateNoteRanges(text).some(({ fromU16, toU16 }) => from < toU16 && to > fromU16);
}

function locatePublicSpan(text: string, span: ExactSpan, exact: boolean) {
  const range = locateSpan(text, span, exact);
  return range && !overlapsPrivateNoteLine(text, range.from, range.to) ? range : null;
}

function sameSpan(a: ExactSpan, b: ExactSpan) {
  return a.from === b.from && a.to === b.to && a.quote === b.quote && a.prefix === b.prefix && a.suffix === b.suffix;
}

function mapCritiqueRange(tr: Transaction, range: SpanRange, quote: string): SpanRange | null {
  // 两端插入属于句外。原句内部被替换时，即使换回相同字样也不能证明是原句。
  let edited = false;
  tr.changes.iterChangedRanges((start, end) => {
    if (start < range.to && end > range.from) edited = true;
  });
  if (edited) return null;
  const from = tr.changes.mapPos(range.from, 1);
  const to = tr.changes.mapPos(range.to, -1);
  const doc = tr.newDoc;
  if (from < 0 || from >= to || to > doc.length || to - from !== quote.length || doc.sliceString(from, to) !== quote) return null;
  // 逐键编辑时只检查原句涉及的完整行，保留行首缩进和范围内的换行。
  const start = doc.lineAt(from).from;
  const lines = doc.sliceString(start, doc.lineAt(to).to);
  return overlapsPrivateNoteLine(lines, from - start, to - start) ? null : { from, to };
}

export const setCritiqueAnchorsEffect = StateEffect.define<ChapterVersion & {
  readonly anchors: readonly ChapterCritiqueAnchor[];
}>();

interface CritiqueState {
  readonly anchors: readonly ChapterCritiqueAnchor[];
  readonly tracked: ReadonlyMap<string, TrackedCritique>;
}

function critiqueDecorations({ anchors, tracked }: CritiqueState): DecorationSet {
  const ranges = anchors.flatMap((anchor) => {
    const range = tracked.get(anchor.opinionId)?.range;
    return range ? [{ ...range, anchor }] : [];
  });
  ranges.sort((a, b) => a.from - b.from || a.to - b.to);
  const builder = new RangeSetBuilder<Decoration>();
  let cursor = 0;
  for (const { from, to, anchor } of ranges) {
    if (from < cursor) continue;
    builder.add(from, to, Decoration.mark({
      class: "cm-critique-span",
      attributes: { "data-opinion-id": anchor.opinionId, title: `审稿意见：${anchor.text.slice(0, 80)}` },
    }));
    cursor = to;
  }
  return builder.finish();
}

export const critiqueAnchorField = StateField.define<CritiqueState>({
  create: () => ({ anchors: [], tracked: new Map() }),
  update(value, tr) {
    const sync = tr.effects.find((effect) => effect.is(setCritiqueAnchorsEffect))?.value;
    if (!sync && (!tr.docChanged || !value.tracked.size)) return value;
    // 切换主题只改变显示集合。本章会话中暂时隐藏的意见也要延续位移和失效记录。
    const tracked = new Map(value.tracked);
    if (tr.docChanged) {
      for (const [id, entry] of tracked) {
        if (entry.range) tracked.set(id, { ...entry, range: mapCritiqueRange(tr, entry.range, entry.span.quote) });
      }
    }
    if (sync) {
      let text: string | undefined;
      for (const { opinionId, span, fileHashHex } of sync.anchors) {
        const prior = tracked.get(opinionId);
        if (prior && prior.fileHashHex === fileHashHex && sameSpan(prior.span, span)) continue;
        const sameVersion = !tr.docChanged && !sync.unsaved && (fileHashHex === undefined || fileHashHex === sync.sha);
        const range = sameVersion ? locatePublicSpan(text ??= tr.newDoc.toString(), span, true) : null;
        tracked.set(opinionId, { fileHashHex, span, range });
      }
    }
    return { anchors: sync?.anchors ?? value.anchors, tracked };
  },
  provide: (field) => EditorView.decorations.from(field, critiqueDecorations),
});

export function resolveChapterSpan(state: EditorState, span: ExactSpan, version: ChapterVersion, options?: SpanSelectionOptions) {
  const { opinionId, fileHashHex, exact } = options ?? {};
  if (opinionId !== undefined) {
    const entry = state.field(critiqueAnchorField).tracked.get(opinionId);
    if (entry) {
      if (!entry.range || !sameSpan(entry.span, span) || (fileHashHex !== undefined && entry.fileHashHex !== fileHashHex) ||
          overlapsPrivateNoteLine(state.doc.toString(), entry.range.from, entry.range.to)) {
        return "正式稿已变化，无法确认这条意见的原句位置。";
      }
      return entry.range;
    }
  }
  if (fileHashHex !== undefined && (version.unsaved || version.sha !== fileHashHex)) {
    return "正式稿已变化，无法确认原句位置。";
  }
  return locatePublicSpan(state.doc.toString(), span, exact === true);
}

export interface ActiveHunkReview {
  readonly label?: string;
  readonly hunks: readonly ParagraphDiffHunk[];
}

const hunkReviewActionAnnotation = Annotation.define<"accept" | "reject" | "accept-all">();
export const setHunkReviewEffect = StateEffect.define<ActiveHunkReview | null>();
export const removeHunkEffect = StateEffect.define<string>();

function stripSingleEdgeBreak(text: string): string {
  let out = text;
  if (out.startsWith("\r\n")) out = out.slice(2);
  else if (out.startsWith("\n") || out.startsWith("\r")) out = out.slice(1);
  if (out.endsWith("\r\n")) out = out.slice(0, -2);
  else if (out.endsWith("\n") || out.endsWith("\r")) out = out.slice(0, -1);
  return out;
}

function safeHunkTargetRange(docText: string, hunk: ParagraphDiffHunk): { readonly from: number; readonly to: number } | null {
  const resolved = resolveHunkRange(docText, hunk);
  if (resolved !== null) return resolved;
  // 若文中存在重复段落导致上下文消歧失败，仍允许使用 CM6 事务精确跟踪到的未污染坐标。
  if (hunk.from < 0 || hunk.to > docText.length || hunk.from > hunk.to) return null;
  if (hunk.kind === "insert") {
    if (hunk.from !== hunk.to) return null;
    const touches = privateNoteRanges(docText).some((note) => note.fromU16 < hunk.from && hunk.from < note.toU16);
    return touches ? null : { from: hunk.from, to: hunk.to };
  }
  if (docText.slice(hunk.from, hunk.to) !== hunk.original) return null;
  if (overlapsPrivateNoteLine(docText, hunk.from, hunk.to)) return null;
  return { from: hunk.from, to: hunk.to };
}

export function dispatchAcceptHunk(view: EditorView, hunkId: string): boolean {
  if (view.state.readOnly || view.compositionStarted) return false;
  const review = view.state.field(hunkDiffField, false);
  if (!review) return false;
  const hunk = review.hunks.find((item) => item.id === hunkId);
  if (!hunk) return false;
  const target = safeHunkTargetRange(view.state.doc.toString(), hunk);
  if (target === null) {
    view.dispatch({
      effects: removeHunkEffect.of(hunk.id),
      annotations: [Transaction.addToHistory.of(false), hunkReviewActionAnnotation.of("reject")],
    });
    return false;
  }
  const sel = view.state.selection.main;
  const shouldCollapse =
    review.hunks.length <= 1 || (!sel.empty && sel.from < target.to && sel.to > target.from);
  view.dispatch({
    changes: { from: target.from, to: target.to, insert: hunk.proposed },
    ...(shouldCollapse ? { selection: { anchor: target.from + hunk.proposed.length } } : {}),
    effects: removeHunkEffect.of(hunk.id),
    annotations: [isolateHistory.of("full"), hunkReviewActionAnnotation.of("accept")],
  });
  return true;
}

export function dispatchRejectHunk(view: EditorView, hunkId: string): boolean {
  const review = view.state.field(hunkDiffField, false);
  if (!review || !review.hunks.some((item) => item.id === hunkId)) return false;
  view.dispatch({
    effects: removeHunkEffect.of(hunkId),
    annotations: [Transaction.addToHistory.of(false), hunkReviewActionAnnotation.of("reject")],
  });
  return true;
}

export function dispatchAcceptAllHunks(view: EditorView): boolean {
  if (view.state.readOnly || view.compositionStarted) return false;
  const review = view.state.field(hunkDiffField, false);
  if (!review || review.hunks.length === 0) return false;
  const docText = view.state.doc.toString();
  const resolvedChanges: { from: number; to: number; insert: string }[] = [];
  for (const hunk of review.hunks) {
    const target = safeHunkTargetRange(docText, hunk);
    if (target === null) continue;
    resolvedChanges.push({ from: target.from, to: target.to, insert: hunk.proposed });
  }
  resolvedChanges.sort((a, b) => a.from - b.from || a.to - b.to);
  const nonOverlapping: { from: number; to: number; insert: string }[] = [];
  let cursor = 0;
  for (const change of resolvedChanges) {
    if (change.from < cursor) continue;
    nonOverlapping.push(change);
    cursor = change.to;
  }
  if (nonOverlapping.length === 0) {
    view.dispatch({
      effects: setHunkReviewEffect.of(null),
      annotations: [Transaction.addToHistory.of(false), hunkReviewActionAnnotation.of("reject")],
    });
    return false;
  }
  const changeSet = view.state.changes(nonOverlapping);
  const endAnchor = changeSet.mapPos(nonOverlapping[nonOverlapping.length - 1]!.to, 1);
  view.dispatch({
    changes: nonOverlapping,
    selection: { anchor: endAnchor },
    effects: setHunkReviewEffect.of(null),
    annotations: [isolateHistory.of("full"), hunkReviewActionAnnotation.of("accept-all")],
  });
  return true;
}

class HunkPreviewWidget extends WidgetType {
  constructor(readonly hunk: ParagraphDiffHunk) {
    super();
  }

  override eq(other: WidgetType): boolean {
    if (!(other instanceof HunkPreviewWidget)) return false;
    return (
      this.hunk.id === other.hunk.id &&
      this.hunk.kind === other.hunk.kind &&
      this.hunk.from === other.hunk.from &&
      this.hunk.to === other.hunk.to &&
      this.hunk.proposed === other.hunk.proposed
    );
  }

  override toDOM(view: EditorView): HTMLElement {
    const card = document.createElement("div");
    card.className = "cm-hunk-card";
    card.dataset.testid = "cm6-hunk-card";
    card.dataset.hunkId = this.hunk.id;
    card.dataset.hunkKind = this.hunk.kind;

    if (this.hunk.kind === "delete") {
      const whitespaceOnly = this.hunk.original.trim().length === 0;
      if (whitespaceOnly) card.classList.add("cm-hunk-card-whitespace");
      const badge = document.createElement("div");
      badge.className = "cm-hunk-delete-label";
      badge.textContent = whitespaceOnly ? "建议清理多余空行" : "建议删除此段";
      card.appendChild(badge);
    } else {
      const body = document.createElement("div");
      body.className = "cm-hunk-proposed";
      const displayText = this.hunk.kind === "insert" ? stripSingleEdgeBreak(this.hunk.proposed) : this.hunk.proposed;
      body.textContent = displayText.length > 0 ? displayText : "（空段）";
      card.appendChild(body);
    }

    const actions = document.createElement("div");
    actions.className = "cm-hunk-actions";

    const acceptBtn = document.createElement("button");
    acceptBtn.type = "button";
    acceptBtn.className = "cm-hunk-btn cm-hunk-btn-accept";
    acceptBtn.dataset.testid = "cm6-hunk-accept";
    acceptBtn.textContent = "✓ 采纳此段";
    acceptBtn.addEventListener("mousedown", (event) => event.preventDefault());
    acceptBtn.addEventListener("click", (event) => {
      event.preventDefault();
      event.stopPropagation();
      dispatchAcceptHunk(view, this.hunk.id);
    });

    const rejectBtn = document.createElement("button");
    rejectBtn.type = "button";
    rejectBtn.className = "cm-hunk-btn cm-hunk-btn-reject";
    rejectBtn.dataset.testid = "cm6-hunk-reject";
    rejectBtn.textContent = "✕ 保留原段";
    rejectBtn.addEventListener("mousedown", (event) => event.preventDefault());
    rejectBtn.addEventListener("click", (event) => {
      event.preventDefault();
      event.stopPropagation();
      dispatchRejectHunk(view, this.hunk.id);
    });

    actions.append(acceptBtn, rejectBtn);
    card.appendChild(actions);
    return card;
  }

  override ignoreEvent(): boolean {
    return true;
  }
}

function mapHunkThroughTransaction(tr: Transaction, hunk: ParagraphDiffHunk, nextDocText: string): ParagraphDiffHunk | null {
  let overlapped = false;
  tr.changes.iterChangedRanges((start, end) => {
    if (hunk.kind === "insert") {
      if (start < hunk.from && end > hunk.from) overlapped = true;
    } else if (start < hunk.to && end > hunk.from) {
      overlapped = true;
    }
  });
  if (overlapped) return null;

  const from = tr.changes.mapPos(hunk.from, 1);
  const to = hunk.kind === "insert" ? from : tr.changes.mapPos(hunk.to, -1);
  if (from < 0 || to > nextDocText.length || from > to) return null;

  if (hunk.kind !== "insert") {
    if (to - from !== hunk.original.length || nextDocText.slice(from, to) !== hunk.original) return null;
    if (overlapsPrivateNoteLine(nextDocText, from, to)) return null;
  } else {
    const insidePrivate = privateNoteRanges(nextDocText).some((note) => note.fromU16 < from && from < note.toU16);
    if (insidePrivate) return null;
  }

  return { ...hunk, from, to };
}

function hunkDecorations(review: ActiveHunkReview | null, doc: Text): DecorationSet {
  if (!review || review.hunks.length === 0) return Decoration.none;
  const ranges: Range<Decoration>[] = [];
  for (const hunk of review.hunks) {
    if (hunk.from < 0 || hunk.to > doc.length || hunk.from > hunk.to) continue;
    if (hunk.kind === "replace") {
      if (hunk.from < hunk.to) {
        ranges.push(
          Decoration.mark({
            class: "cm-hunk-removed",
            attributes: { "data-hunk-id": hunk.id },
          }).range(hunk.from, hunk.to),
        );
      }
      ranges.push(
        Decoration.widget({
          widget: new HunkPreviewWidget(hunk),
          side: 1,
          block: true,
        }).range(hunk.to),
      );
    } else if (hunk.kind === "delete") {
      const markFrom = hunk.original.startsWith("\n") && hunk.to - hunk.from > 1 ? hunk.from + 1 : hunk.from;
      const markTo = hunk.original.endsWith("\n") && hunk.to - markFrom > 1 ? hunk.to - 1 : hunk.to;
      if (markFrom < markTo) {
        ranges.push(
          Decoration.mark({
            class: "cm-hunk-removed",
            attributes: { "data-hunk-id": hunk.id },
          }).range(markFrom, markTo),
        );
      }
      ranges.push(
        Decoration.widget({
          widget: new HunkPreviewWidget(hunk),
          side: 1,
          block: true,
        }).range(markTo),
      );
    } else {
      ranges.push(
        Decoration.widget({
          widget: new HunkPreviewWidget(hunk),
          side: hunk.from === doc.length ? 1 : -1,
          block: true,
        }).range(hunk.from),
      );
    }
  }
  return Decoration.set(ranges, true);
}

export const hunkDiffField = StateField.define<ActiveHunkReview | null>({
  create: () => null,
  update(value, tr) {
    for (const effect of tr.effects) {
      if (effect.is(setHunkReviewEffect)) {
        return effect.value && effect.value.hunks.length > 0 ? effect.value : null;
      }
    }
    if (value === null) return null;

    const action = tr.annotation(hunkReviewActionAnnotation);
    let nextHunks = value.hunks;
    const removedIds = new Set<string>();
    for (const effect of tr.effects) {
      if (effect.is(removeHunkEffect)) removedIds.add(effect.value);
    }
    if (removedIds.size > 0) {
      nextHunks = nextHunks.filter((hunk) => !removedIds.has(hunk.id));
    }
    if (nextHunks.length === 0) return null;

    if (!tr.docChanged) {
      return removedIds.size > 0 ? { ...value, hunks: nextHunks } : value;
    }

    // 手动撤销/重做或大段手工编辑时自动安全退出原位对比，避免视图与正文脱节。
    if (!action) {
      if (tr.isUserEvent("undo") || tr.isUserEvent("redo")) return null;
      let changedChars = 0;
      tr.changes.iterChanges((fromA, toA, _fromB, _toB, inserted) => {
        changedChars += (toA - fromA) + inserted.length;
      });
      if (changedChars > 48) return null;
    }

    const nextDocText = tr.newDoc.toString();
    const mapped: ParagraphDiffHunk[] = [];
    for (const hunk of nextHunks) {
      const next = mapHunkThroughTransaction(tr, hunk, nextDocText);
      if (next !== null) {
        mapped.push(next);
      } else if (!action) {
        return null;
      }
    }
    return mapped.length > 0 ? { ...value, hunks: mapped } : null;
  },
  provide: (field) => EditorView.decorations.compute([field], (state) => hunkDecorations(state.field(field), state.doc)),
});

/** 按当前阅读章与回溯时点（worldAsOf）保守过滤人物悬停卡事实，杜绝跨章剧透或展示已过期设定。 */
export function filterEntityFactsAtChapter(
  facts: ReadonlyArray<BookFact>,
  currentChapterId: string,
  orderedChapterIds: ReadonlyArray<string>,
  worldAsOf?: BookPoint | null,
): { readonly visible: ReadonlyArray<BookFact>; readonly hiddenCount: number } {
  const orderMap = new Map(orderedChapterIds.map((id, idx) => [id, idx]));
  const readingIdx = orderMap.get(currentChapterId);
  if (readingIdx === undefined) {
    return { visible: [], hiddenCount: facts.length };
  }
  const worldChapterId = worldAsOf?.chapter ?? currentChapterId;
  const worldIdx = orderMap.get(worldChapterId);
  if (worldIdx === undefined) {
    return { visible: [], hiddenCount: facts.length };
  }
  const worldEdge = worldAsOf && "edge" in worldAsOf ? worldAsOf.edge : "end";
  const reachedByReadingEnd = (point: BookPoint | null | undefined): boolean => {
    if (point === null || point === undefined) return false;
    const idx = orderMap.get(point.chapter);
    return idx !== undefined && idx <= readingIdx;
  };
  const activeAtWorld = (validFrom: BookPoint): boolean => {
    const vIdx = orderMap.get(validFrom.chapter);
    if (vIdx === undefined) return false;
    return vIdx < worldIdx || (vIdx === worldIdx && (worldEdge === "end" || ("edge" in validFrom && validFrom.edge === "start")));
  };
  const expiredAtWorld = (validTo: BookPoint | undefined): boolean => {
    if (validTo === undefined) return false;
    const tIdx = orderMap.get(validTo.chapter);
    if (tIdx === undefined || tIdx < worldIdx) return true;
    return tIdx === worldIdx && "edge" in validTo && validTo.edge === "start";
  };
  const visible: BookFact[] = [];
  let hiddenCount = 0;
  for (const fact of facts) {
    if (
      fact.readerFrom !== null &&
      reachedByReadingEnd(fact.readerFrom) &&
      activeAtWorld(fact.validFrom) &&
      !expiredAtWorld(fact.validTo)
    ) {
      visible.push(fact);
    } else {
      hiddenCount += 1;
    }
  }
  return { visible, hiddenCount };
}

interface Props {
  readonly session: ChapterSession;
  readonly bookId?: string;
  readonly orderedChapterIds?: ReadonlyArray<string>;
  readonly companionSpan: ExactSpan | null;
  readonly client: WorkspacePortClient | null;
  readonly candidate: BookRecoveryCandidate | null;
  readonly entities?: ReadonlyArray<BookEntitySummary>;
  readonly styles?: ReadonlyArray<BookStyleProfileSummary>;
  readonly critiqueAnchors?: ReadonlyArray<ChapterCritiqueAnchor>;
  readonly clearCandidate: () => void;
  readonly onSelectionChange: (selected: boolean) => void;
  readonly onSelectionQuoteChange?: (quote: string | undefined) => void;
  readonly onInlineAiCommand?: (payload: InlineAiCommandPayload) => void;
  readonly onInlineAiOpenChange?: (open: boolean) => void;
  readonly onOpenEntity?: (entityId: string) => void;
  readonly onSelectCritique?: (opinionId: string) => void;
  readonly onWordCountChange?: (chapterId: string, count: number) => void;
  readonly onEditorReady: (editor: ChapterEditorAccess) => () => void;
}

type OpenComparison = { readonly data: Comparison } & (
  | { readonly fromEditor: true; readonly sourceId?: string; readonly wholeSnapshot?: boolean }
  | { readonly fromEditor: false; readonly sourceId: string }
);

export const CHAPTER_BODY_PLACEHOLDER =
  "开始写正文…  按 ⌘K 唤出 AI 原位助写，行尾输入 +++ 回车自动续写";

function editorExtensions(text: ChapterText, lock: Compartment, frozen: boolean) {
  return [
    chapterEditorExtensions(text),
    keymap.of([...historyKeymap, ...defaultKeymap]),
    lock.of([EditorState.readOnly.of(frozen), EditorView.editable.of(!frozen)]),
    EditorView.lineWrapping,
    EditorView.contentAttributes.of({ "aria-label": "章节正文", spellcheck: "false" }),
    placeholder(CHAPTER_BODY_PLACEHOLDER),
  ];
}

const EMPTY_ENTITIES: ReadonlyArray<BookEntitySummary> = [];
const EMPTY_STYLES: ReadonlyArray<BookStyleProfileSummary> = [];
const EMPTY_CRITIQUES: ReadonlyArray<ChapterCritiqueAnchor> = [];
const EMPTY_CHAPTER_IDS: ReadonlyArray<string> = [];
const PRIVATE_NOTE_LINE_RE = /^[^\S\r\n\u2028\u2029]*%%/u;

class PlusGhostHintWidget extends WidgetType {
  override eq(other: WidgetType): boolean {
    return other instanceof PlusGhostHintWidget;
  }

  override toDOM(): HTMLElement {
    const pill = document.createElement("span");
    pill.className = "cm-plus-ghost-hint";
    pill.dataset.testid = "cm-plus-ghost-hint";
    pill.setAttribute("aria-hidden", "true");
    pill.textContent = "↵ AI 续写";
    return pill;
  }

  override ignoreEvent(): boolean {
    return true;
  }
}

const plusGhostHintWidget = new PlusGhostHintWidget();

export function computePlusGhostDecorations(
  state: EditorState,
  options?: { readonly composing?: boolean; readonly frozen?: boolean },
): DecorationSet {
  if (options?.composing || options?.frozen || state.readOnly) return Decoration.none;
  const main = state.selection.main;
  if (!main.empty) return Decoration.none;
  const line = state.doc.lineAt(main.head);
  if (main.head !== line.to || !line.text.endsWith("+++") || PRIVATE_NOTE_LINE_RE.test(line.text)) {
    return Decoration.none;
  }
  return Decoration.set([
    Decoration.widget({ widget: plusGhostHintWidget, side: 1 }).range(line.to),
  ]);
}

function buildEntityMentionPlugin(
  entities: ReadonlyArray<BookEntitySummary>,
  enabled: boolean,
) {
  const terms: { term: string; entityId: string }[] = [];
  if (enabled) {
    const seen = new Set<string>();
    for (const entity of entities) {
      const names = [entity.name, ...entity.aliases];
      for (const raw of names) {
        const term = raw.trim();
        if (term.length < 2 || seen.has(term)) continue;
        seen.add(term);
        terms.push({ term, entityId: entity.id });
      }
    }
    terms.sort((a, b) => b.term.length - a.term.length);
  }
  const linePlugin = ViewPlugin.fromClass(
    class {
      decorations: DecorationSet;
      constructor(view: EditorView) {
        this.decorations = this.build(view);
      }
      update(update: ViewUpdate) {
        if (update.docChanged || update.viewportChanged) {
          this.decorations = this.build(update.view);
        }
      }
      build(view: EditorView): DecorationSet {
        const builder = new RangeSetBuilder<Decoration>();
        const marks: { from: number; to: number; deco: Decoration }[] = [];
        for (const { from, to } of view.visibleRanges) {
          let pos = from;
          while (pos <= to) {
            const line = view.state.doc.lineAt(pos);
            // CM6 保留行内的 U+2028 / U+2029，只标记批注片段，邻接正文仍可高亮实体。
            for (const part of line.text.matchAll(/[^\r\n\u2028\u2029]+/gu)) {
              const text = part[0];
              const start = line.from + part.index;
              if (PRIVATE_NOTE_LINE_RE.test(text)) {
                const whole = text.length === line.text.length;
                const style = { class: "cm-private-note-line" };
                marks.push({
                  from: start,
                  to: whole ? start : start + text.length,
                  deco: whole ? Decoration.line(style) : Decoration.mark(style),
                });
                continue;
              }
              if (!terms.length || text.length < 2) continue;
              const occupied: boolean[] = new Array(text.length).fill(false);
              for (const { term, entityId } of terms) {
                let idx = text.indexOf(term);
                while (idx !== -1) {
                  let overlaps = false;
                  for (let k = idx; k < idx + term.length; k += 1) {
                    if (occupied[k]) { overlaps = true; break; }
                  }
                  if (!overlaps) {
                    for (let k = idx; k < idx + term.length; k += 1) occupied[k] = true;
                    marks.push({
                      from: start + idx,
                      to: start + idx + term.length,
                      deco: Decoration.mark({
                        class: "cm-entity-mention",
                        attributes: { "data-entity-id": entityId },
                      }),
                    });
                  }
                  idx = text.indexOf(term, idx + term.length);
                }
              }
            }
            if (line.to >= to) break;
            pos = line.to + 1;
          }
        }
        marks.sort((a, b) => a.from - b.from || (a.from === a.to ? -1 : 1));
        for (const m of marks) builder.add(m.from, m.to, m.deco);
        return builder.finish();
      }
    },
    { decorations: (value) => value.decorations },
  );
  return linePlugin;
}

export function ChapterEditor({
  session,
  bookId,
  orderedChapterIds = EMPTY_CHAPTER_IDS,
  companionSpan,
  client,
  candidate,
  entities = EMPTY_ENTITIES,
  styles = EMPTY_STYLES,
  critiqueAnchors = EMPTY_CRITIQUES,
  clearCandidate,
  onSelectionChange,
  onSelectionQuoteChange,
  onInlineAiCommand,
  onInlineAiOpenChange,
  onOpenEntity,
  onSelectCritique,
  onWordCountChange,
  onEditorReady,
}: Props) {
  const doc = session.document;
  const [state, setState] = useState(session.view);
  const [counts, setCounts] = useState(() => ({ total: manuscriptCount(session.initialText.rawBody), selection: 0 }));
  const [comparison, setComparison] = useState<OpenComparison | null>(null);
  const [working, setWorking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [ergonomics, setErgonomics] = useState<EditorErgonomics>(() => loadEditorErgonomics());
  const ergonomicsRef = useRef(ergonomics);
  ergonomicsRef.current = ergonomics;
  const [inlineAi, setInlineAi] = useState<{
    readonly mode: "selection" | "cursor";
    readonly left: number;
    readonly top: number;
    readonly placement: "bottom" | "top";
    readonly selectionFrom: number;
    readonly selectionTo: number;
    readonly docLength: number;
  } | null>(null);
  const [inlineInstruction, setInlineInstruction] = useState("");
  const inlineInputRef = useRef<HTMLInputElement>(null);
  const inlineBarRef = useRef<HTMLDivElement>(null);
  const [hoverEntity, setHoverEntity] = useState<{
    readonly doc: BookEntityDocument;
    readonly left: number;
    readonly top: number;
    readonly placement: "bottom" | "top";
  } | null>(null);
  const [activeCritique, setActiveCritique] = useState<{
    readonly opinionId: string;
    readonly text: string;
    readonly quote: string;
    readonly left: number;
    readonly top: number;
    readonly placement: "bottom" | "top";
  } | null>(null);
  const critiqueCardRef = useRef<HTMLDivElement>(null);
  const activeCritiqueIdRef = useRef<string | null>(null);
  activeCritiqueIdRef.current = activeCritique?.opinionId ?? null;
  const [hunkBar, setHunkBar] = useState<{ readonly label?: string; readonly count: number } | null>(null);
  const hoverCacheRef = useRef<Map<string, BookEntityDocument>>(new Map());
  const titleHost = useRef<HTMLInputElement>(null);
  const editorHost = useRef<HTMLDivElement>(null);
  const editor = useRef<{ view: EditorView; replace(text: ChapterText): void; reset(text: ChapterText): void } | null>(null);
  const selectionQuoteCallback = useRef(onSelectionQuoteChange);
  selectionQuoteCallback.current = onSelectionQuoteChange;
  const inlineAiCallback = useRef(onInlineAiCommand);
  inlineAiCallback.current = onInlineAiCommand;
  const inlineAiOpenChangeCallback = useRef(onInlineAiOpenChange);
  inlineAiOpenChangeCallback.current = onInlineAiOpenChange;
  const inlineAiOpen = inlineAi !== null;
  const selectCritiqueCallback = useRef(onSelectCritique);
  selectCritiqueCallback.current = onSelectCritique;
  const wordCountCallback = useRef(onWordCountChange);
  wordCountCallback.current = onWordCountChange;
  const clientRef = useRef(client);
  clientRef.current = client;
  const compareRequest = useRef(0);
  const [passage] = useState(() => new Compartment());
  const [mentionComp] = useState(() => new Compartment());

  useEffect(() => {
    const onErgo = (event: Event) => {
      if (event instanceof CustomEvent && event.detail) {
        setErgonomics(event.detail as EditorErgonomics);
      } else {
        setErgonomics(loadEditorErgonomics());
      }
    };
    window.addEventListener("zhibi:ergonomics-changed", onErgo);
    return () => window.removeEventListener("zhibi:ergonomics-changed", onErgo);
  }, []);

  useEffect(() => {
    inlineAiOpenChangeCallback.current?.(inlineAiOpen);
  }, [inlineAiOpen]);

  useEffect(() => {
    return () => {
      inlineAiOpenChangeCallback.current?.(false);
    };
  }, []);

  useEffect(() => {
    hoverCacheRef.current.clear();
    setHoverEntity(null);
    setInlineAi(null);
  }, [doc.id, entities]);

  useEffect(() => {
    setActiveCritique(null);
    setHunkBar(null);
  }, [doc.id]);

  useEffect(() => {
    if (!activeCritique) return;
    const latest = critiqueAnchors.find((item) => item.opinionId === activeCritique.opinionId);
    if (!latest) {
      setActiveCritique(null);
      return;
    }
    if (latest.text !== activeCritique.text) {
      setActiveCritique((prev) => (prev ? { ...prev, text: latest.text } : null));
    }
  }, [activeCritique, critiqueAnchors]);

  useEffect(() => {
    if (!activeCritique) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        setActiveCritique(null);
        editor.current?.view.focus();
      }
    };
    const onPointerDown = (event: PointerEvent) => {
      if (
        event.target instanceof HTMLElement &&
        !critiqueCardRef.current?.contains(event.target) &&
        !event.target.closest("[data-opinion-id]")
      ) {
        setActiveCritique(null);
      }
    };
    const stage = editor.current?.view.dom.closest(".formal-stage");
    const onScroll = () => setActiveCritique(null);
    window.addEventListener("keydown", onKeyDown);
    document.addEventListener("pointerdown", onPointerDown);
    stage?.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      document.removeEventListener("pointerdown", onPointerDown);
      stage?.removeEventListener("scroll", onScroll);
    };
  }, [activeCritique]);

  useEffect(() => {
    wordCountCallback.current?.(doc.id, counts.total);
  }, [doc.id, counts.total]);

  useEffect(() => {
    if (!hoverEntity) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setHoverEntity(null);
    };
    const stage = editor.current?.view.dom.closest(".formal-stage");
    const onScroll = () => setHoverEntity(null);
    window.addEventListener("keydown", onKeyDown);
    stage?.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      stage?.removeEventListener("scroll", onScroll);
    };
  }, [hoverEntity]);

  useEffect(() => {
    if (!inlineAi) return;
    requestAnimationFrame(() => inlineInputRef.current?.focus());
    const onPointerDown = (event: PointerEvent) => {
      if (event.target instanceof Node && !inlineBarRef.current?.contains(event.target)) {
        setInlineAi(null);
      }
    };
    const stage = editor.current?.view.dom.closest(".formal-stage");
    const onScroll = () => setInlineAi(null);
    document.addEventListener("pointerdown", onPointerDown);
    stage?.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      stage?.removeEventListener("scroll", onScroll);
    };
  }, [inlineAi]);

  useEffect(() => {
    const parent = editorHost.current!;
    const title = titleHost.current!;
    const lock = new Compartment();
    let frozen = session.view.frozen;
    let lastQuote: string | undefined;
    const emitQuote = (nextQuote: string | undefined) => {
      if (nextQuote === lastQuote) return;
      lastQuote = nextQuote;
      selectionQuoteCallback.current?.(nextQuote);
    };
    type Source = "title" | "body";
    const composing = new Set<Source>();
    const ending = new Map<Source, ReturnType<typeof setTimeout>>();

    const begin = (source: Source) => {
      clearTimeout(ending.get(source));
      ending.delete(source);
      composing.add(source);
      session.setComposing(true);
    };
    const changeInputTitle = () => {
      if (title.value !== view.state.field(chapterTextField).title) {
        view.dispatch({ effects: changeTitle.of(title.value), annotations: isolateHistory.of("full") });
      }
    };
    // Chromium 可能在 compositionend 之后才送最后一次 input；让 CM6 先吸收该轮 DOM 变更。
    const end = (source: Source) => {
      if (!composing.has(source) || ending.has(source)) return;
      const timer = setTimeout(() => {
        ending.delete(source);
        if (source === "body" && view.compositionStarted) return;
        if (source === "title") changeInputTitle();
        composing.delete(source);
        if (composing.size === 0) {
          session.confirm(view.state.field(chapterTextField));
          session.setComposing(false);
          const head = view.state.selection.main.head;
          if (view.state.doc.lineAt(head).text.endsWith("+++")) {
            view.dispatch({ annotations: Transaction.addToHistory.of(false) });
          }
        }
      }, 0);
      ending.set(source, timer);
    };
    const openInlineAiForView = (cmView: EditorView, requestedMode?: "selection" | "cursor"): boolean => {
      if (composing.size > 0 || cmView.compositionStarted || frozen || !inlineAiCallback.current) return false;
      const main = cmView.state.selection.main;
      if (requestedMode === "selection" && main.empty) return false;
      const resolvedMode: "selection" | "cursor" = requestedMode ?? (main.empty ? "cursor" : "selection");
      const startCoords = cmView.coordsAtPos(main.from);
      const endCoords = cmView.coordsAtPos(main.to) ?? startCoords;
      const barWidth = Math.min(512, window.innerWidth - 32);
      const pos = computeEditorPopoverPosition({
        anchorTop: Math.min(startCoords?.top ?? 156, endCoords?.top ?? 156),
        anchorBottom: Math.max(endCoords?.bottom ?? 180, startCoords?.bottom ?? 180),
        anchorLeft: startCoords?.left ?? endCoords?.left ?? 160,
        width: barWidth,
        height: 104,
        viewportWidth: window.innerWidth,
        viewportHeight: window.innerHeight,
        minTop: 56,
        pad: 16,
      });
      setActiveCritique(null);
      setHoverEntity(null);
      setInlineInstruction("");
      setInlineAi({
        mode: resolvedMode,
        left: pos.left,
        top: pos.top,
        placement: pos.placement,
        selectionFrom: main.from,
        selectionTo: main.to,
        docLength: cmView.state.doc.length,
      });
      return true;
    };
    const plusGhostPlugin = ViewPlugin.fromClass(
      class {
        decorations: DecorationSet;
        constructor(cmView: EditorView) {
          this.decorations = computePlusGhostDecorations(cmView.state, {
            composing: composing.size > 0 || cmView.compositionStarted,
            frozen,
          });
        }
        update(update: ViewUpdate) {
          this.decorations = computePlusGhostDecorations(update.state, {
            composing: composing.size > 0 || update.view.compositionStarted,
            frozen,
          });
        }
      },
      { decorations: (value) => value.decorations },
    );
    function makeState(text: ChapterText) {
      return EditorState.create({
        doc: normalizedBody(text),
        extensions: [
          editorExtensions(text, lock, frozen),
          passage.of([]),
          mentionComp.of(buildEntityMentionPlugin(entities, ergonomicsRef.current.entityHighlight)),
          critiqueAnchorField,
          hunkDiffField,
          plusGhostPlugin,
          Prec.high(keymap.of([
            {
              key: "Mod-k",
              run(cmView) {
                return openInlineAiForView(cmView);
              },
            },
            {
              key: "Enter",
              run(cmView) {
                if (isComposing() || frozen || !inlineAiCallback.current) return false;
                const main = cmView.state.selection.main;
                if (!main.empty) return false;
                const line = cmView.state.doc.lineAt(main.head);
                const before = line.text.slice(0, main.head - line.from);
                if (!before.endsWith("+++")) return false;
                cmView.dispatch({
                  changes: { from: main.head - 3, to: main.head, insert: "" },
                  annotations: isolateHistory.of("full"),
                });
                inlineAiCallback.current({
                  mode: "cursor",
                  instruction: "顺着上文自然往下写一段，保持当前人物视角与叙事节奏。",
                });
                return true;
              },
            },
          ])),
          EditorView.inputHandler.of((cmView, from, to, inserted) => {
            if (!ergonomicsRef.current.smartChinesePairs || isComposing() || frozen || inserted.length !== 1) {
              return false;
            }
            const closeChar = CHINESE_OPEN_PAIRS[inserted];
            if (closeChar !== undefined && from === to) {
              cmView.dispatch({
                changes: { from, to, insert: `${inserted}${closeChar}` },
                selection: EditorSelection.cursor(from + 1),
              });
              return true;
            }
            if (CHINESE_CLOSE_CHARS.has(inserted) && from === to && cmView.state.sliceDoc(from, from + 1) === inserted) {
              cmView.dispatch({ selection: EditorSelection.cursor(from + 1) });
              return true;
            }
            return false;
          }),
          EditorView.domEventHandlers({
            click(event, cmView) {
              const target = event.target instanceof HTMLElement ? event.target : null;
              if (!target) return false;
              const critiqueEl = target.closest<HTMLElement>("[data-opinion-id]");
              const opinionId = critiqueEl?.dataset.opinionId;
              if (opinionId) {
                selectCritiqueCallback.current?.(opinionId);
                const fieldState = cmView.state.field(critiqueAnchorField);
                const anchor = fieldState.anchors.find((item) => item.opinionId === opinionId);
                const tracked = fieldState.tracked.get(opinionId);
                if (anchor && tracked?.range) {
                  const rect = critiqueEl.getBoundingClientRect();
                  const pos = computeEditorPopoverPosition({
                    anchorTop: rect.top,
                    anchorBottom: rect.bottom,
                    anchorLeft: rect.left,
                    width: Math.min(344, window.innerWidth - 32),
                    height: 184,
                    viewportWidth: window.innerWidth,
                    viewportHeight: window.innerHeight,
                    minTop: 56,
                    pad: 16,
                  });
                  setHoverEntity(null);
                  setInlineAi(null);
                  setActiveCritique({
                    opinionId,
                    text: anchor.text,
                    quote: cmView.state.sliceDoc(tracked.range.from, tracked.range.to),
                    left: pos.left,
                    top: pos.top,
                    placement: pos.placement,
                  });
                }
                return false;
              }
              const entityEl = target.closest<HTMLElement>("[data-entity-id]");
              const entityId = entityEl?.dataset.entityId;
              const activeClient = clientRef.current;
              if (entityId && activeClient && ergonomicsRef.current.entityHighlight) {
                const rect = entityEl.getBoundingClientRect();
                const pos = computeEditorPopoverPosition({
                  anchorTop: rect.top,
                  anchorBottom: rect.bottom,
                  anchorLeft: rect.left,
                  width: Math.min(300, window.innerWidth - 24),
                  height: 180,
                  viewportWidth: window.innerWidth,
                  viewportHeight: window.innerHeight,
                  minTop: 52,
                  pad: 12,
                });
                setActiveCritique(null);
                const cached = hoverCacheRef.current.get(entityId);
                if (cached) {
                  setHoverEntity({ doc: cached, left: pos.left, top: pos.top, placement: pos.placement });
                } else {
                  void activeClient.read({ id: entityId }).then((res) => {
                    if (res.kind === "entity") {
                      hoverCacheRef.current.set(entityId, res);
                      setHoverEntity({ doc: res, left: pos.left, top: pos.top, placement: pos.placement });
                    }
                  }, (err: unknown) => {
                    if (err instanceof BookReadError || err instanceof WorkspaceRpcError) return;
                    throw err;
                  });
                }
              } else {
                setHoverEntity(null);
              }
              return false;
            },
          }),
          EditorView.domEventObservers({
            compositionstart: () => begin("body"),
            compositionupdate: () => begin("body"),
            compositionend: () => end("body"),
          }),
          EditorView.updateListener.of((update) => {
            if (update.docChanged || update.selectionSet) {
              const { from, to } = update.state.selection.main;
              const total = update.state.field(characterCount);
              const selection = from === 0 && to === update.state.doc.length ? total : manuscriptCount(update.state.sliceDoc(from, to));
              setCounts((old) => old.total === total && old.selection === selection ? old : { total, selection });
              if (!composing.has("body") && !update.view.compositionStarted) {
                const rawQuote = from === to ? "" : update.state.sliceDoc(from, to).trim();
                emitQuote(rawQuote.length > 0 ? rawQuote.slice(0, 1024) : undefined);
              }
            }
            if (update.docChanged && ergonomicsRef.current.typewriterScroll && !update.view.compositionStarted) {
              const stage = update.view.dom.closest<HTMLElement>(".formal-stage");
              const coords = update.view.coordsAtPos(update.state.selection.main.head);
              if (stage && coords) {
                const stageRect = stage.getBoundingClientRect();
                const targetTop = stageRect.top + stageRect.height * 0.42;
                const delta = coords.top - targetTop;
                if (Math.abs(delta) > 28) {
                  const reduced = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
                  stage.scrollBy({ top: delta, behavior: reduced ? "auto" : "smooth" });
                }
              }
            }
            if (update.startState.field(hunkDiffField) !== update.state.field(hunkDiffField)) {
              const nextReview = update.state.field(hunkDiffField);
              setHunkBar(nextReview ? { label: nextReview.label, count: nextReview.hunks.length } : null);
            }
            if (update.docChanged && activeCritiqueIdRef.current !== null) {
              const tracked = update.state.field(critiqueAnchorField).tracked.get(activeCritiqueIdRef.current);
              if (!tracked?.range) setActiveCritique(null);
            }
            if (update.startState.selection.main.empty !== update.state.selection.main.empty) {
              onSelectionChange(!update.state.selection.main.empty);
            }
            if (update.view.compositionStarted) {
              if (!composing.has("body")) begin("body");
            } else if (composing.has("body")) end("body");
            const current = update.state.field(chapterTextField);
            if (!composing.has("title") && title.value !== current.title) title.value = current.title;
            if (composing.size === 0 && current !== update.startState.field(chapterTextField)) session.confirm(current);
          }),
        ],
      });
    }
    const view = new EditorView({ state: makeState(session.initialText), parent });
    editor.current = {
      view,
      replace(text) {
        view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: normalizedBody(text) },
          effects: [changeRawBody.of(text.rawBody), changeTitle.of(text.title), setChapterFormat.of(text.format), setHunkReviewEffect.of(null)],
          annotations: isolateHistory.of("full") });
        setActiveCritique(null);
      },
      reset(text) {
        view.setState(makeState(text));
        setCounts({ total: view.state.field(characterCount), selection: 0 });
        setHunkBar(null);
        setActiveCritique(null);
        onSelectionChange(false);
        emitQuote(undefined);
        title.value = text.title;
      },
    };

    const titleStart = () => begin("title");
    const titleEnd = () => end("title");
    const titleInput = (event: Event) => {
      if (event instanceof InputEvent && event.isComposing && !composing.has("title")) begin("title");
      if (!composing.has("title")) changeInputTitle();
    };
    const titleKey = (event: KeyboardEvent) => {
      if (!(event.metaKey || event.ctrlKey) || event.key.toLowerCase() !== "z" ||
          event.isComposing || composing.size > 0 || frozen) return;
      event.preventDefault();
      if (event.shiftKey) redo(view);
      else undo(view);
    };
    title.addEventListener("input", titleInput);
    title.addEventListener("compositionstart", titleStart);
    title.addEventListener("compositionend", titleEnd);
    title.addEventListener("keydown", titleKey);

    const unsubscribe = session.subscribe(() => {
      const next = session.view;
      if (next.frozen !== frozen) {
        frozen = next.frozen;
        title.readOnly = frozen;
        view.dispatch({ effects: lock.reconfigure([EditorState.readOnly.of(frozen), EditorView.editable.of(!frozen)]) });
      }
      setState(next);
    });
    setState(session.view);
    const isComposing = () => composing.size > 0 || view.compositionStarted;
    function selectRange(range: { from: number; to: number } | string | null): string | null {
      if (isComposing()) return "请先确认或取消输入法组字，再跳转。";
      if (frozen) return "当前章节正在离开，请稍后再试。";
      if (range === null) return "原文已变化或位置不唯一，请重新核对。";
      if (typeof range === "string") return range;
      const selection = EditorSelection.single(range.from, range.to);
      view.dispatch({ selection, effects: EditorView.scrollIntoView(selection.main, { y: "center" }),
        annotations: Transaction.addToHistory.of(false) });
      view.focus();
      return null;
    }
    const unbind = onEditorReady({
      session,
      focusBody: (preventScroll) => preventScroll ? view.contentDOM.focus({ preventScroll: true }) : view.focus(),
      visibleAnchor() {
        const stage = view.dom.closest<HTMLElement>(".formal-stage");
        if (!stage?.clientHeight) return null;
        const rect = view.contentDOM.getBoundingClientRect();
        return view.posAtCoords({ x: rect.left + rect.width / 2, y: stage.getBoundingClientRect().top + stage.clientHeight / 3 });
      },
      lineTop: (pos) => pos <= view.state.doc.length ? view.coordsAtPos(pos)?.top ?? null : null,
      readCursor() {
        if (isComposing()) return null;
        return { doc: view.state.doc, head: view.state.selection.main.head };
      },
      readSelection() {
        if (isComposing()) return null;
        const { from, to, head } = view.state.selection.main;
        return { doc: view.state.doc, from, to, head };
      },
      selectQuote(hit) { return selectRange(quoteRange(view.state.doc.toString(), hit)); },
      selectSpan(span, options) { return selectRange(resolveChapterSpan(view.state, span, session.view, options)); },
      acceptNewOrder(doc) {
        const text = chapterText(doc, doc.title);
        const before = view.state.field(chapterTextField);
        if (!session.view.frozen || session.needsProtection || doc.id !== session.document.id ||
            doc.checkoutToken === null || doc.checkoutToken !== session.document.checkoutToken ||
            text.title !== before.title || text.rawBody !== before.rawBody) throw new Error("移动后正式稿有变化，请重新核对。");
        // 只重置章头基线，保持 CM6 实例、选区和正文撤销栈。
        session.acceptDisk(doc, text);
        view.dispatch({ effects: setChapterFormat.of(text.format), annotations: Transaction.addToHistory.of(false) });
      },
      applyWritingChange(change) {
        if (isComposing() || frozen) throw new Error("编辑器正在组字或离开，请稍后再采用。");
        const isWholeChapter = isWholeChapterChange(change, view.state.doc.length);
        if (isWholeChapter) {
          // 整章采纳回到章首，避免把视口拖到文末而遮住章题与保存回执。
          view.dispatch({
            changes: change,
            selection: EditorSelection.cursor(0),
            effects: EditorView.scrollIntoView(0, { y: "start" }),
            annotations: isolateHistory.of("full"),
          });
          const stage = view.dom.closest<HTMLElement>(".formal-stage");
          if (stage) {
            stage.scrollTop = 0;
            requestAnimationFrame(() => {
              if (editor.current?.view === view && !stage.hidden &&
                  view.state.selection.main.from === 0 && view.state.selection.main.to === 0) {
                stage.scrollTop = 0;
              }
            });
          }
          return;
        }
        // 局部采纳替换后折叠到替换末尾光标，避免选区悬浮条持续遮挡正文底行。
        const cursorPos = change.from + change.insert.length;
        view.dispatch({
          changes: change,
          selection: EditorSelection.cursor(cursorPos),
          effects: EditorView.scrollIntoView(cursorPos, { y: "nearest" }),
          annotations: isolateHistory.of("full"),
        });
      },
      openHunkReview(proposedBody, label) {
        if (isComposing() || frozen) return false;
        const hunks = computeParagraphHunks(view.state.doc.toString(), proposedBody);
        if (hunks.length === 0) return false;
        setInlineAi(null);
        setActiveCritique(null);
        setHoverEntity(null);
        view.dispatch({
          effects: [
            setHunkReviewEffect.of({ label, hunks }),
            EditorView.scrollIntoView(hunks[0]!.from, { y: "center" }),
          ],
          annotations: Transaction.addToHistory.of(false),
        });
        return true;
      },
      openInlineAi(mode) {
        return openInlineAiForView(view, mode);
      },
    });
    return () => {
      unbind();
      unsubscribe();
      title.removeEventListener("input", titleInput);
      title.removeEventListener("compositionstart", titleStart);
      title.removeEventListener("compositionend", titleEnd);
      title.removeEventListener("keydown", titleKey);
      for (const timer of ending.values()) clearTimeout(timer);
      emitQuote(undefined);
      view.destroy();
      editor.current = null;
    };
  }, [session, onSelectionChange, onEditorReady, passage]);

  useLayoutEffect(() => {
    const view = editor.current?.view;
    if (!view || state.composing || session.view.composing || view.compositionStarted) return;
    view.dispatch({
      effects: mentionComp.reconfigure(buildEntityMentionPlugin(entities, ergonomics.entityHighlight)),
      annotations: Transaction.addToHistory.of(false),
    });
  }, [entities, ergonomics.entityHighlight, mentionComp, session, state.composing]);

  useEffect(() => {
    const view = editor.current?.view;
    const { composing, sha, unsaved } = session.view;
    if (!view || state.composing || composing || view.compositionStarted) return;
    view.dispatch({
      effects: setCritiqueAnchorsEffect.of({ anchors: critiqueAnchors, sha, unsaved }),
      annotations: Transaction.addToHistory.of(false),
    });
  }, [critiqueAnchors, session, doc, state.composing]);

  useLayoutEffect(() => {
    const view = editor.current?.view;
    if (!view || state.composing || session.view.composing || view.compositionStarted) return;
    // 圈选留在原文上，焦点可以自由移去伴写栏。正文变化后只追踪完整且唯一的邻文。
    const highlight = (span: ExactSpan) => EditorView.decorations.compute(["doc"], ({ doc }) => {
      const match = locatePublicSpan(doc.toString(), span, false);
      return match ? Decoration.set([Decoration.mark({ class: "companion-mark" }).range(match.from, match.to)]) : Decoration.none;
    });
    const mark = passage.reconfigure(companionSpan ? highlight(companionSpan) : []);
    const range = companionSpan && locatePublicSpan(view.state.doc.toString(), companionSpan, false);
    view.dispatch({ effects: range && !view.compositionStarted ?
      [mark, EditorView.scrollIntoView(EditorSelection.range(range.from, range.to), { y: "nearest" })] : [mark],
      annotations: Transaction.addToHistory.of(false) });
    if (!range) return;
    const stage = view.dom.closest<HTMLElement>(".formal-stage");
    if (!stage) return;
    // 换字号、展开和收拢会重新折行。只在版面尺寸变化时把仍有效的选句移回可读区。
    const doc = view.state.doc;
    const resize = new ResizeObserver(() => {
      if (stage.dataset.freeReading || !stage.clientHeight || view.compositionStarted || doc !== view.state.doc ||
          view.state.selection.main.from !== range.from) return;
      const rect = stage.getBoundingClientRect();
      const start = view.coordsAtPos(range.from);
      const end = view.coordsAtPos(range.to, -1);
      if (!start || !end || start.top < rect.top || end.bottom > rect.bottom) {
        view.dispatch({ effects: EditorView.scrollIntoView(EditorSelection.range(range.from, range.to), { y: "center" }) });
      }
    });
    resize.observe(view.dom);
    return () => resize.disconnect();
  }, [session, passage, companionSpan, state.composing]);

  useEffect(() => {
    const save = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "s") {
        event.preventDefault();
        void session.flush();
      }
    };
    window.addEventListener("keydown", save, true);
    return () => window.removeEventListener("keydown", save, true);
  }, [session]);

  useEffect(() => {
    if (candidate === null || client === null) return;
    const request = ++compareRequest.current;
    setError(null);
    void readComparison(client, doc.id, candidate.saveId,
      candidate.operation !== "draft" && candidate.status === "pending").then((data) => {
      if (request === compareRequest.current) setComparison({ data, fromEditor: false, sourceId: candidate.saveId });
    }, (cause: unknown) => {
      if (request === compareRequest.current) setError(errorMessage(cause));
    });
    return () => { compareRequest.current += 1; };
  }, [candidate, client, doc.id]);

  async function compareCurrent(sourceId = session.view.issue?.saveId ?? session.view.draftId, wholeSnapshot = false) {
    const request = ++compareRequest.current;
    setError(null);
    try {
      const data = client === null ? { official: null, detail: null, warnings: ["文件仓未连接；仍可另存内存中的稿件。"] } :
        await readComparison(client, doc.id, session.view.issue?.saveId ?? session.view.draftId);
      if (request === compareRequest.current) setComparison({ data, fromEditor: true, sourceId, wholeSnapshot });
    } catch (cause) {
      if (request === compareRequest.current) setError(errorMessage(cause));
    }
  }

  function closeComparison() {
    compareRequest.current += 1;
    setComparison(null);
    clearCandidate();
  }

  async function compareAction(action: () => Promise<void>) {
    setWorking(true);
    setError(null);
    try {
      await action();
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      setWorking(false);
    }
  }

  async function preserveBeforeReplacing(): Promise<boolean> {
    if (!session.needsProtection) return true;
    session.flagExternal("已停止自动写回，先保留当前本机稿。");
    await session.flush();
    if (!session.needsProtection || session.view.currentDraft) return true;
    setError("当前最新编辑还在内存中。请先另存或复制，再处理其他版本。");
    return false;
  }

  function textFromRecovery(version: BookRecoveryVersion): ChapterText {
    if (version.body === null) throw new Error("这份原件无法作为有效章节写回，请另存查看");
    return chapterText(version.snapshot, version.title === null ? "" : version.title);
  }

  function adoptCompared(open: OpenComparison, version?: BookRecoveryVersion) {
    return compareAction(async () => {
      const official = open.data.official;
      if (official === null || official.checkoutToken === null || client === null) return;
      const live = open.fromEditor && version === undefined;
      const merge = live && !open.wholeSnapshot;
      if (live) await session.flush();
      else if (!(await preserveBeforeReplacing())) return;
      if (session.view.composing || !session.view.connected || session.view.frozen) return;
      const cm = editor.current;
      if (cm === null) return;
      let text = cm.view.state.field(chapterTextField);
      if (!live) {
        const selected = version === undefined ? open.data.detail?.target : version;
        if (selected === undefined) throw new Error("待采用的恢复版本不可用");
        text = textFromRecovery(selected);
      } else if (merge) {
        const baseTitle = open.data.detail?.base?.title ?? session.baseChapterTitle;
        const disk = chapterText(official, official.title);
        text = { ...text, format: disk.format, title: text.title === baseTitle ? disk.title : text.title };
      }
      if (text.title.trim().length === 0) throw new Error("请先填写章题，再写回正式稿");
      if (!live) cm.replace(text);
      const saving = session.adopt(official, text, open.sourceId);
      if (merge) {
        // 撤销文字时仍使用这次核对过的磁盘章头。
        cm.view.dispatch({ effects: [setChapterFormat.of(text.format), changeTitle.of(text.title)],
          annotations: Transaction.addToHistory.of(false) });
      }
      if (await saving) closeComparison();
      else await compareCurrent(open.sourceId, !merge);
    });
  }

  function useComparedDisk(official: BookChapterDocument) {
    return compareAction(async () => {
      if (client === null || !(await preserveBeforeReplacing())) return;
      const current = await readComparison(client, doc.id);
      if (current.official === null || current.official.fileHashHex !== official.fileHashHex ||
          current.official.checkoutToken !== official.checkoutToken || official.checkoutToken === null) {
        setError("正式路径或 Git 检出已再次变化，请先核对新版本。");
        await compareCurrent(comparison?.sourceId);
        return;
      }
      if (session.view.composing || session.view.frozen || session.view.state === "saving") return;
      if (session.needsProtection && !session.view.currentDraft) {
        setError("期间出现了新的编辑，请先保留最新编辑再采用磁盘稿。");
        return;
      }
      const text = chapterText(current.official, current.official.title);
      editor.current?.reset(text);
      session.acceptDisk(current.official, text);
      closeComparison();
    });
  }

  function stageCompared(open: Extract<OpenComparison, { fromEditor: false }>, version: BookRecoveryVersion) {
    return compareAction(async () => {
      if (!(await preserveBeforeReplacing()) || session.view.composing || session.view.frozen) return;
      const text = textFromRecovery(version);
      session.stageRecovery(open.sourceId, text);
      editor.current?.replace(text);
      setComparison({ ...open, fromEditor: true });
      editor.current?.view.focus();
    });
  }

  const issue = state.issue;
  const local = comparison === null ? null : comparison.fromEditor ? session.snapshot : comparison.data.detail?.target.snapshot ?? null;
  const shownDisk = comparison?.data.official;
  const shownDetail = comparison?.data.detail;
  const shownTarget = shownDetail?.target;
  const candidateWritable = shownTarget !== undefined && shownTarget.body !== null;
  const canAdopt = shownDisk !== null && shownDisk !== undefined && shownDisk.checkoutToken !== null &&
    (comparison?.fromEditor ? state.title.trim().length !== 0 : candidateWritable && shownTarget.title !== null);
  const versions = comparison === null ? null : comparisonExternalVersions(comparison.data);
  const archivedExternal = versions?.displaced ?? versions?.observed;
  const canUseExternal = shownDisk?.checkoutToken != null && archivedExternal?.body != null && archivedExternal.title !== null;
  const hasFailure = issue !== null || !state.connected;
  return (
    <article data-testid="chapter-reader">
      <ChapterHeader
        doc={doc}
        state={state}
        initialTitle={session.initialText.title}
        titleRef={titleHost}
        counts={counts}
        entities={entities}
        styles={styles}
        bookId={bookId}
        getBodyText={() => editor.current?.view.state.doc.toString() ?? doc.body}
        onRestoreSnapshot={(snapshot) => {
          const cm = editor.current;
          if (!cm || state.frozen || state.composing) return;
          cm.view.dispatch({
            changes: { from: 0, to: cm.view.state.doc.length, insert: snapshot.body.replace(/\r\n?/g, "\n") },
            effects: [changeTitle.of(snapshot.title)],
            annotations: isolateHistory.of("full"),
          });
          if (titleHost.current) titleHost.current.value = snapshot.title;
        }}
        onSave={() => void session.flush()}
      />
      {doc.hasOrderConflict && <div className="notice-box" data-testid="order-conflict-notice">
        同卷内存在重复的 order={doc.order}（{doc.orderConflictPaths.join("、")}）。本章仍可独立编辑，依赖先后次序的操作已暂停。
      </div>}
      {(hasFailure || state.titleRequired || state.leavePending || error !== null) && (
        <section className="chapter-notice notice-box" aria-label="保存与离开">
          {issue !== null && <div>{issue.message}</div>}
          {state.titleRequired && <div>填好章题后即可保存正式稿。</div>}
          {!state.connected && <div>文件仓未连接，编辑器保留在当前章节。</div>}
          {hasFailure && (state.unsaved || issue !== null) && <div>{state.currentDraft ? "本机稿已保留，正式稿仍待核对。" : "最新本机稿仅在内存中。"}</div>}
          {state.draftError !== null && <div>{state.draftError}</div>}
          {error !== null && <div role="alert">{error}</div>}
          {state.leavePending && <div>{state.composing ? "等待输入法确认或取消后再离开。" : "离开前须保存正式稿，或明确保留最新本机稿。"}</div>}
          <div className="comparison-actions">
            {hasFailure && <button className="btn" type="button" data-testid="compare-recovery-btn" onClick={() => void compareCurrent()}>比较稿件</button>}
            {state.leavePending && <>
              <button className="btn" type="button" data-testid="keep-draft-and-leave" disabled={!state.canLeaveDraft} onClick={() => session.keepDraftAndLeave()}>保留本机稿并离开</button>
              <button className="btn btn-ghost" type="button" data-testid="cancel-leave" onClick={() => session.cancelLeave()}>留在本章</button>
            </>}
          </div>
        </section>
      )}
      {comparison !== null && (
        <RecoveryComparison comparison={comparison.data} local={local} base={comparison.fromEditor ? session.baseSnapshot : undefined}
          disabled={working || state.composing || state.frozen || !state.connected}
          merge={comparison.fromEditor && !comparison.wholeSnapshot}
          onEdit={!comparison.fromEditor && candidateWritable ? () => void stageCompared(comparison, shownTarget) : undefined}
          onAdopt={canAdopt ? () => void adoptCompared(comparison) : undefined}
          onUseDisk={shownDisk ? () => void useComparedDisk(shownDisk) : undefined}
          onUseExternal={canUseExternal ? () => void adoptCompared(comparison, archivedExternal) : undefined}
          onClose={closeComparison} />
      )}
      {hunkBar && (
        <div className="cm-hunk-bar" data-testid="cm6-hunk-bar" role="region" aria-label="原位对比操作条">
          <span className="cm-hunk-bar-title">
            {hunkBar.label ? `${hunkBar.label} · ` : ""}原位对比 · 剩余 {hunkBar.count} 处修改
          </span>
          <div className="cm-hunk-bar-actions">
            <button
              type="button"
              className="btn btn-primary cm-hunk-bar-btn"
              data-testid="cm6-hunk-accept-all"
              disabled={state.frozen || state.composing}
              onClick={() => {
                const view = editor.current?.view;
                if (view) dispatchAcceptAllHunks(view);
              }}
            >
              全部采纳
            </button>
            <button
              type="button"
              className="btn btn-ghost cm-hunk-bar-btn"
              data-testid="cm6-hunk-close"
              onClick={() => {
                const view = editor.current?.view;
                if (!view) return;
                view.dispatch({
                  effects: setHunkReviewEffect.of(null),
                  annotations: Transaction.addToHistory.of(false),
                });
              }}
            >
              退出对比
            </button>
          </div>
        </div>
      )}
      <div
        className="chapter-writing-sheet"
        data-testid="chapter-body"
        data-indent={ergonomics.firstLineIndent ? "2em" : undefined}
        ref={editorHost}
      />
      {activeCritique && (
        <div
          ref={critiqueCardRef}
          className="inline-critique-card"
          data-testid="cm6-inline-critique-card"
          data-placement={activeCritique.placement}
          style={{ left: activeCritique.left, top: activeCritique.top }}
          role="dialog"
          aria-label="行内审稿批注"
        >
          <div className="inline-critique-head">
            <span className="inline-critique-badge">审稿批注</span>
            <button
              type="button"
              className="inline-critique-close-icon"
              aria-label="关闭批注"
              onClick={() => setActiveCritique(null)}
            >
              ✕
            </button>
          </div>
          {activeCritique.quote && (
            <blockquote className="inline-critique-quote">
              {activeCritique.quote.length > 72 ? `${activeCritique.quote.slice(0, 72)}…` : activeCritique.quote}
            </blockquote>
          )}
          <p className="inline-critique-body">{activeCritique.text}</p>
          <div className="inline-critique-actions">
            {onInlineAiCommand && (
              <button
                type="button"
                className="btn btn-primary inline-critique-btn"
                data-testid="cm6-inline-critique-polish"
                disabled={state.frozen || state.composing}
                onClick={() => {
                  const cm = editor.current;
                  if (!cm || state.frozen || state.composing || cm.view.compositionStarted) return;
                  const tracked = cm.view.state.field(critiqueAnchorField).tracked.get(activeCritique.opinionId);
                  const range = tracked?.range;
                  if (!range || overlapsPrivateNoteLine(cm.view.state.doc.toString(), range.from, range.to)) {
                    setActiveCritique(null);
                    return;
                  }
                  const selection = EditorSelection.single(range.from, range.to);
                  cm.view.dispatch({
                    selection,
                    effects: EditorView.scrollIntoView(selection.main, { y: "center" }),
                    annotations: Transaction.addToHistory.of(false),
                  });
                  const critiqueText = activeCritique.text;
                  setActiveCritique(null);
                  onInlineAiCommand({
                    mode: "selection",
                    instruction: `请结合以下审稿意见原位精修当前选中句子：${critiqueText}`,
                  });
                }}
              >
                原位精修此句
              </button>
            )}
            <button
              type="button"
              className="btn btn-ghost inline-critique-btn"
              data-testid="cm6-inline-critique-close"
              onClick={() => setActiveCritique(null)}
            >
              关闭
            </button>
          </div>
        </div>
      )}
      {inlineAi && (
        <div
          ref={inlineBarRef}
          className="inline-ai-bar"
          data-testid="inline-ai-command-bar"
          data-placement={inlineAi.placement}
          style={{ left: inlineAi.left, top: inlineAi.top }}
          onKeyDown={(event) => {
            if (event.key === "Escape") {
              event.preventDefault();
              setInlineAi(null);
              editor.current?.view.focus();
            }
          }}
        >
          <div className="inline-ai-row">
            <input
              ref={inlineInputRef}
              type="text"
              className="input inline-ai-input"
              data-testid="inline-ai-input"
              placeholder={inlineAi.mode === "selection" ? "想怎么改这段？（Enter 直接改写）" : "想让下文怎么走？（Enter 直接续写）"}
              value={inlineInstruction}
              onChange={(event) => setInlineInstruction(event.target.value)}
              onKeyDown={(event) => {
                if (event.nativeEvent.isComposing || event.key !== "Enter") return;
                event.preventDefault();
                const text = inlineInstruction.trim();
                if (!text) return;
                const mode = inlineAi.mode;
                setInlineAi(null);
                onInlineAiCommand?.({ mode, instruction: text, autoSubmit: true });
              }}
            />
            <button
              type="button"
              className="btn btn-primary"
              disabled={!inlineInstruction.trim()}
              onClick={() => {
                const text = inlineInstruction.trim();
                if (!text) return;
                const mode = inlineAi.mode;
                setInlineAi(null);
                onInlineAiCommand?.({ mode, instruction: text, autoSubmit: true });
              }}
            >
              发送
            </button>
          </div>
          <div className="inline-ai-chips">
            <div className="inline-ai-chip-group">
              {inlineAi.mode === "selection" ? (() => {
                const craftChip = resolveSelectionCraftChip(
                  inlineAi.selectionFrom,
                  inlineAi.selectionTo,
                  inlineAi.docLength,
                );
                return (
                  <>
                    <button
                      type="button"
                      className="inline-ai-chip"
                      data-testid="inline-ai-chip-vivid"
                      onClick={() => {
                        setInlineAi(null);
                        onInlineAiCommand?.({
                          mode: "selection",
                          instruction: "把直白叙述转化为具体动作、器物交互与潜台词画面",
                          polish: "vivid",
                          autoSubmit: true,
                        });
                      }}
                    >
                      化平为奇
                    </button>
                    <button
                      type="button"
                      className="inline-ai-chip"
                      data-testid="inline-ai-chip-dialogue"
                      onClick={() => {
                        setInlineAi(null);
                        onInlineAiCommand?.({
                          mode: "selection",
                          instruction: "优化这段对白的潜台词与人物腔调",
                          polish: "dialogue",
                          autoSubmit: true,
                        });
                      }}
                    >
                      对白精修
                    </button>
                    <button
                      type="button"
                      className="inline-ai-chip"
                      data-testid="inline-ai-chip-senses"
                      onClick={() => {
                        setInlineAi(null);
                        onInlineAiCommand?.({
                          mode: "selection",
                          instruction: "结合动作与环境补足五感细节",
                          polish: "senses",
                          autoSubmit: true,
                        });
                      }}
                    >
                      五感扩写
                    </button>
                    <button
                      type="button"
                      className="inline-ai-chip"
                      data-testid="inline-ai-chip-plain"
                      onClick={() => {
                        setInlineAi(null);
                        onInlineAiCommand?.({
                          mode: "selection",
                          instruction: "去掉套话与空洞形容词，写得更克制",
                          polish: "plain",
                          autoSubmit: true,
                        });
                      }}
                    >
                      去套话
                    </button>
                    <button
                      type="button"
                      className="inline-ai-chip inline-ai-chip-craft"
                      data-testid="inline-ai-chip-craft"
                      data-craft-mode={craftChip.craftMode}
                      onClick={() => {
                        setInlineAi(null);
                        onInlineAiCommand?.({
                          mode: "selection",
                          instruction: craftChip.instruction,
                          craftMode: craftChip.craftMode,
                          autoSubmit: true,
                        });
                      }}
                    >
                      {craftChip.label}
                    </button>
                  </>
                );
              })() : (
                <>
                  <button type="button" className="inline-ai-chip" onClick={() => { setInlineAi(null); onInlineAiCommand?.({ mode: "cursor", instruction: "顺着上文自然往下写一段，保持人物视角与节奏。" }); }}>顺接续写</button>
                  <button type="button" className="inline-ai-chip" onClick={() => { setInlineAi(null); onInlineAiCommand?.({ mode: "cursor", instruction: "用环境细节与动作停顿铺垫这一处的悬念氛围。" }); }}>铺垫氛围</button>
                  <button type="button" className="inline-ai-chip" onClick={() => { setInlineAi(null); onInlineAiCommand?.({ mode: "cursor", instruction: "给这里几个不同的剧情走向建议。" }); }}>聊此处走向</button>
                </>
              )}
            </div>
            <span className="inline-ai-hint">Esc 返回</span>
          </div>
        </div>
      )}
      {hoverEntity && (() => {
        const { visible: publicFacts, hiddenCount: hiddenFactsCount } = filterEntityFactsAtChapter(
          hoverEntity.doc.facts,
          doc.id,
          orderedChapterIds,
          doc.worldAsOf,
        );
        return (
          <div
            className="entity-hover-card"
            data-testid="entity-hover-card"
            data-placement={hoverEntity.placement}
            style={{ left: hoverEntity.left, top: hoverEntity.top }}
            onMouseLeave={() => setHoverEntity(null)}
          >
            <div className="entity-hover-head">
              <span className="entity-hover-name">{hoverEntity.doc.name}</span>
              <span className="entity-hover-kind">{entityKindLabel(hoverEntity.doc.entityKind)}</span>
            </div>
            {publicFacts.length > 0 && (
              <ul className="entity-hover-facts">
                {publicFacts.slice(0, 3).map((fact) => (
                  <li key={fact.id}>{fact.text.slice(0, 72)}{fact.text.length > 72 ? "…" : ""}</li>
                ))}
              </ul>
            )}
            {hiddenFactsCount > 0 && (
              <span className="entity-hover-private">另有 {hiddenFactsCount} 条未揭示或非本章时点设定</span>
            )}
            {onOpenEntity && (
              <button
                type="button"
                className="zstudio-link"
                onClick={() => {
                  const id = hoverEntity.doc.id;
                  setHoverEntity(null);
                  onOpenEntity(id);
                }}
              >
                打开完整设定卡 →
              </button>
            )}
          </div>
        );
      })()}
    </article>
  );
}
