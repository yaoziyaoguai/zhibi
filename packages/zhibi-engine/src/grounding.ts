import type { AnchoredTextEditUtf16, ModelScopedEditDraft, Utf16Range } from "./types.js";

export interface ParagraphCoordinateEntry {
  paragraphId: string;
  startU16: number;
  endU16: number;
  rawText: string;
}

export class GroundingFailedError extends Error {
  constructor(detail: string) {
    super(detail);
    this.name = "GroundingFailedError";
  }
}

/**
 * 将模型产出的无坐标草稿 `{ paragraphId, searchQuote, replacement }` 反算为章节级精确 UTF-16 区间。
 * 三级确定性匹配：1. 精确唯一子串 -> 2. 空白与中英文标点归一化唯一子串 -> 3. 滑窗编辑距离相似度 >= 0.88 唯一峰值。
 */
export function groundModelScopedEdit(
  draft: ModelScopedEditDraft,
  paragraphs: ReadonlyArray<ParagraphCoordinateEntry>,
): AnchoredTextEditUtf16 {
  const para = paragraphs.find((p) => p.paragraphId === draft.paragraphId);
  if (!para) {
    throw new GroundingFailedError(`Unknown paragraphId "${draft.paragraphId}"`);
  }

  if (draft.searchQuote === undefined || draft.searchQuote.length === 0) {
    return {
      paragraphId: para.paragraphId,
      range: { from: para.startU16, to: para.endU16 },
      originalText: para.rawText,
      replacement: draft.replacement,
      rationale: draft.rationale,
    };
  }

  const quote = draft.searchQuote;
  const exactSpan = findUniqueExactSpan(para.rawText, quote);
  if (exactSpan) {
    return buildAnchoredEdit(para, exactSpan, draft);
  }

  const normalizedSpan = findUniqueNormalizedSpan(para.rawText, quote);
  if (normalizedSpan) {
    return buildAnchoredEdit(para, normalizedSpan, draft);
  }

  const fuzzySpan = findUniqueHighSimilaritySpan(para.rawText, quote, 0.88);
  if (fuzzySpan) {
    return buildAnchoredEdit(para, fuzzySpan, draft);
  }

  throw new GroundingFailedError(
    `Cannot uniquely ground searchQuote "${quote.slice(0, 32)}" inside [${para.paragraphId}]`,
  );
}

function buildAnchoredEdit(
  para: ParagraphCoordinateEntry,
  localRange: Utf16Range,
  draft: ModelScopedEditDraft,
): AnchoredTextEditUtf16 {
  return {
    paragraphId: para.paragraphId,
    range: {
      from: para.startU16 + localRange.from,
      to: para.startU16 + localRange.to,
    },
    originalText: para.rawText.slice(localRange.from, localRange.to),
    replacement: draft.replacement,
    rationale: draft.rationale,
  };
}

function findUniqueExactSpan(haystack: string, needle: string): Utf16Range | null {
  const first = haystack.indexOf(needle);
  if (first === -1) return null;
  const second = haystack.indexOf(needle, first + 1);
  if (second !== -1) {
    throw new GroundingFailedError(`Ambiguous searchQuote "${needle.slice(0, 24)}" occurs multiple times`);
  }
  return { from: first, to: first + needle.length };
}

const IGNORABLE_PUNCT_RE = /[\s\u3000"'“”‘’《》〈〉，,。.！!？?；;：:—\-…·]/u;

function normalizeWithIndexMap(text: string): { norm: string; toRawStart: number[]; toRawEnd: number[] } {
  let norm = "";
  const toRawStart: number[] = [];
  const toRawEnd: number[] = [];
  let i = 0;
  while (i < text.length) {
    const cp = text.codePointAt(i)!;
    const step = cp > 0xffff ? 2 : 1;
    const ch = text.slice(i, i + step);
    if (!IGNORABLE_PUNCT_RE.test(ch)) {
      for (let k = 0; k < ch.length; k++) {
        toRawStart.push(i);
        toRawEnd.push(i + step);
      }
      norm += ch;
    }
    i += step;
  }
  return { norm, toRawStart, toRawEnd };
}

function findUniqueNormalizedSpan(haystack: string, needle: string): Utf16Range | null {
  const h = normalizeWithIndexMap(haystack);
  const n = normalizeWithIndexMap(needle);
  if (n.norm.length === 0) return null;
  const first = h.norm.indexOf(n.norm);
  if (first === -1) return null;
  const second = h.norm.indexOf(n.norm, first + 1);
  if (second !== -1) {
    throw new GroundingFailedError(`Ambiguous normalized searchQuote "${needle.slice(0, 24)}"`);
  }
  const from = h.toRawStart[first]!;
  const to = h.toRawEnd[first + n.norm.length - 1]!;
  return { from, to };
}

function findUniqueHighSimilaritySpan(haystack: string, needle: string, minSim: number): Utf16Range | null {
  if (needle.length < 4 || haystack.length === 0) return null;
  const minLen = Math.max(1, Math.floor(needle.length * 0.85));
  const maxLen = Math.min(haystack.length, Math.ceil(needle.length * 1.15));
  let bestScore = -1;
  let secondNonOverlappingScore = -1;
  let bestRange: Utf16Range | null = null;

  for (let start = 0; start < haystack.length; start++) {
    for (let len = minLen; len <= maxLen && start + len <= haystack.length; len++) {
      const candidate = haystack.slice(start, start + len);
      const dist = levenshteinDistance(candidate, needle);
      const sim = 1 - dist / Math.max(candidate.length, needle.length);
      if (sim > bestScore) {
        if (bestRange && (start >= bestRange.to || start + len <= bestRange.from)) {
          secondNonOverlappingScore = Math.max(secondNonOverlappingScore, bestScore);
        }
        bestScore = sim;
        bestRange = { from: start, to: start + len };
      } else if (bestRange && (start >= bestRange.to || start + len <= bestRange.from)) {
        secondNonOverlappingScore = Math.max(secondNonOverlappingScore, sim);
      }
    }
  }

  if (bestScore < minSim || !bestRange) return null;
  if (secondNonOverlappingScore >= minSim && bestScore - secondNonOverlappingScore < 0.04) {
    throw new GroundingFailedError(`Ambiguous fuzzy searchQuote match (top=${bestScore.toFixed(2)})`);
  }
  return bestRange;
}

function levenshteinDistance(a: string, b: string): number {
  const m = a.length;
  const n = b.length;
  let prev = new Int32Array(n + 1);
  let curr = new Int32Array(n + 1);
  for (let j = 0; j <= n; j++) prev[j] = j;
  for (let i = 1; i <= m; i++) {
    curr[0] = i;
    const ca = a.charCodeAt(i - 1);
    for (let j = 1; j <= n; j++) {
      const cost = ca === b.charCodeAt(j - 1) ? 0 : 1;
      curr[j] = Math.min(prev[j]! + 1, curr[j - 1]! + 1, prev[j - 1]! + cost);
    }
    const tmp = prev;
    prev = curr;
    curr = tmp;
  }
  return prev[n]!;
}
