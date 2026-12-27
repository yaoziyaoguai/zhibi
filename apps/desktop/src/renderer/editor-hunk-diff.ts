import { privateNoteRanges } from "@zhibi/narrative";

export type ParagraphDiffKind = "replace" | "insert" | "delete";

export interface ParagraphDiffHunk {
  readonly id: string;
  readonly from: number;
  readonly to: number;
  readonly original: string;
  readonly proposed: string;
  readonly kind: ParagraphDiffKind;
  readonly contextBefore: string;
  readonly contextAfter: string;
  readonly startsAtLineBoundary: boolean;
  readonly endsAtLineBoundary: boolean;
}

export interface ResolvedHunkRange {
  readonly from: number;
  readonly to: number;
}

interface LineSegment {
  readonly index: number;
  readonly fromU16: number;
  readonly contentToU16: number;
  readonly toU16: number;
  readonly content: string;
  readonly lineBreak: string;
  readonly raw: string;
  readonly protected: boolean;
}

interface MatchPair {
  readonly aIdx: number;
  readonly bIdx: number;
}

const LINE_BREAK_RE = /(?:\r\n|[\r\n\u2028\u2029])/gu;
const CONTEXT_WINDOW = 32;
const MAX_LCS_CELLS = 4_000_000;

function isLineBreakChar(ch: string | undefined): boolean {
  return ch === "\n" || ch === "\r" || ch === "\u2028" || ch === "\u2029";
}

function endsWithLineBreak(text: string): boolean {
  return text.length > 0 && isLineBreakChar(text.charAt(text.length - 1));
}

function startsWithLineBreak(text: string): boolean {
  return text.length > 0 && isLineBreakChar(text.charAt(0));
}

function detectLineBreak(text: string): string {
  const crlf = text.indexOf("\r\n");
  if (crlf === -1) return "\n";
  return text.replace(/\r\n/g, "").includes("\n") ? "\n" : "\r\n";
}

function splitSegments(text: string): readonly LineSegment[] {
  if (text.length === 0) return [];
  const notes = privateNoteRanges(text);
  const segments: LineSegment[] = [];
  let cursor = 0;
  let noteCursor = 0;

  const isProtected = (fromU16: number, toU16: number): boolean => {
    while (noteCursor < notes.length && notes[noteCursor]!.toU16 <= fromU16) {
      noteCursor += 1;
    }
    for (let i = noteCursor; i < notes.length; i += 1) {
      const note = notes[i]!;
      if (note.fromU16 >= toU16) break;
      if (fromU16 < note.toU16 && toU16 > note.fromU16) return true;
    }
    return false;
  };

  for (const match of text.matchAll(LINE_BREAK_RE)) {
    const breakStart = match.index;
    const lineBreak = match[0];
    const toU16 = breakStart + lineBreak.length;
    segments.push({
      index: segments.length,
      fromU16: cursor,
      contentToU16: breakStart,
      toU16,
      content: text.slice(cursor, breakStart),
      lineBreak,
      raw: text.slice(cursor, toU16),
      protected: isProtected(cursor, toU16),
    });
    cursor = toU16;
  }

  if (cursor < text.length) {
    segments.push({
      index: segments.length,
      fromU16: cursor,
      contentToU16: text.length,
      toU16: text.length,
      content: text.slice(cursor),
      lineBreak: "",
      raw: text.slice(cursor),
      protected: isProtected(cursor, text.length),
    });
  }

  return segments;
}

/** 计算两个公开段落序列的 LCS 匹配对（按行内容对齐，前后缀先裁剪以加速长章）。 */
function computeLcsMatches(a: readonly LineSegment[], b: readonly LineSegment[]): readonly MatchPair[] {
  const m = a.length;
  const n = b.length;
  if (m === 0 || n === 0) return [];

  let prefix = 0;
  while (prefix < m && prefix < n && a[prefix]!.content === b[prefix]!.content) {
    prefix += 1;
  }

  let suffix = 0;
  while (
    suffix < m - prefix &&
    suffix < n - prefix &&
    a[m - 1 - suffix]!.content === b[n - 1 - suffix]!.content
  ) {
    suffix += 1;
  }

  const matches: MatchPair[] = [];
  for (let i = 0; i < prefix; i += 1) {
    matches.push({ aIdx: i, bIdx: i });
  }

  const aMidLen = m - prefix - suffix;
  const bMidLen = n - prefix - suffix;

  if (aMidLen > 0 && bMidLen > 0) {
    if (aMidLen * bMidLen <= MAX_LCS_CELLS) {
      const cols = bMidLen + 1;
      const dp = new Uint32Array((aMidLen + 1) * cols);
      for (let i = aMidLen - 1; i >= 0; i -= 1) {
        const aContent = a[prefix + i]!.content;
        const rowOffset = i * cols;
        const nextRowOffset = (i + 1) * cols;
        for (let j = bMidLen - 1; j >= 0; j -= 1) {
          if (aContent === b[prefix + j]!.content) {
            dp[rowOffset + j] = dp[nextRowOffset + j + 1]! + 1;
          } else {
            const down = dp[nextRowOffset + j]!;
            const right = dp[rowOffset + j + 1]!;
            dp[rowOffset + j] = down >= right ? down : right;
          }
        }
      }

      let i = 0;
      let j = 0;
      while (i < aMidLen && j < bMidLen) {
        if (a[prefix + i]!.content === b[prefix + j]!.content) {
          matches.push({ aIdx: prefix + i, bIdx: prefix + j });
          i += 1;
          j += 1;
        } else if (dp[(i + 1) * cols + j]! >= dp[i * cols + j + 1]!) {
          i += 1;
        } else {
          j += 1;
        }
      }
    } else {
      // 超长章节回退到唯一行锚点匹配，避免超大 DP 表占用内存。
      const bIndex = new Map<string, number[]>();
      for (let j = 0; j < bMidLen; j += 1) {
        const key = b[prefix + j]!.content;
        const list = bIndex.get(key);
        if (list) list.push(j);
        else bIndex.set(key, [j]);
      }
      let lastJ = -1;
      for (let i = 0; i < aMidLen; i += 1) {
        const list = bIndex.get(a[prefix + i]!.content);
        if (!list) continue;
        const nextJ = list.find((candidate) => candidate > lastJ);
        if (nextJ !== undefined) {
          matches.push({ aIdx: prefix + i, bIdx: prefix + nextJ });
          lastJ = nextJ;
        }
      }
    }
  }

  for (let k = suffix - 1; k >= 0; k -= 1) {
    matches.push({ aIdx: m - 1 - k, bIdx: n - 1 - k });
  }

  return matches;
}

function partitionContiguousIslands(segments: readonly LineSegment[]): readonly (readonly LineSegment[])[] {
  if (segments.length === 0) return [];
  const islands: LineSegment[][] = [[segments[0]!]];
  for (let i = 1; i < segments.length; i += 1) {
    const prev = segments[i - 1]!;
    const curr = segments[i]!;
    if (curr.index === prev.index + 1) {
      islands[islands.length - 1]!.push(curr);
    } else {
      islands.push([curr]);
    }
  }
  return islands;
}

function distributeProposedAcrossIslands(
  islands: readonly (readonly LineSegment[])[],
  proposed: readonly LineSegment[],
): readonly (readonly LineSegment[])[] {
  if (islands.length === 1) return [proposed];
  if (proposed.length === 0) return islands.map(() => []);

  const totalBaseLines = islands.reduce((sum, island) => sum + island.length, 0);
  const result: (readonly LineSegment[])[] = [];
  let assignedBase = 0;
  let propCursor = 0;

  for (let idx = 0; idx < islands.length; idx += 1) {
    assignedBase += islands[idx]!.length;
    const propEnd =
      idx === islands.length - 1
        ? proposed.length
        : Math.max(propCursor, Math.min(proposed.length, Math.round((assignedBase / totalBaseLines) * proposed.length)));
    result.push(proposed.slice(propCursor, propEnd));
    propCursor = propEnd;
  }

  return result;
}

function touchesPrivateNote(
  doc: string,
  from: number,
  to: number,
  kind: ParagraphDiffKind,
  proposed: string,
): boolean {
  const notes = privateNoteRanges(doc);
  for (const note of notes) {
    if (kind === "insert") {
      // 插入点不可落在私密批注行内部。
      if (note.fromU16 < from && from < note.toU16) return true;
      // 紧贴私密批注行首插入时，必须自带换行，避免把正文拼到 %% 之前破坏行首识别。
      if (from === note.fromU16 && !endsWithLineBreak(proposed)) return true;
      // 紧贴无尾换行私密批注末尾插入时，必须以前置换行分隔，避免污染批注正文。
      if (
        from === note.toU16 &&
        note.toU16 > note.fromU16 &&
        !isLineBreakChar(doc.charAt(note.toU16 - 1)) &&
        !startsWithLineBreak(proposed)
      ) {
        return true;
      }
    } else {
      if (from < note.toU16 && to > note.fromU16) return true;
      // 替换或删除紧接在 %% 行之前时，不能吞掉紧贴 %% 行前的换行符（除非把 %% 之前的全部内容都删空）。
      if (to === note.fromU16 && from > 0) {
        const beforeChar = proposed.length > 0 ? proposed.charAt(proposed.length - 1) : doc.charAt(from - 1);
        if (!isLineBreakChar(beforeChar)) return true;
      }
    }
  }
  return false;
}

function makeHunk(
  id: string,
  baseText: string,
  from: number,
  to: number,
  proposed: string,
  kind: ParagraphDiffKind,
): ParagraphDiffHunk {
  const original = baseText.slice(from, to);
  const contextBefore = baseText.slice(Math.max(0, from - CONTEXT_WINDOW), from);
  const contextAfter = baseText.slice(to, Math.min(baseText.length, to + CONTEXT_WINDOW));
  const startsAtLineBoundary =
    from === 0 || isLineBreakChar(baseText.charAt(from - 1)) || startsWithLineBreak(original);
  const endsAtLineBoundary =
    to === baseText.length || isLineBreakChar(baseText.charAt(to)) || endsWithLineBreak(original);
  return {
    id,
    from,
    to,
    original,
    proposed,
    kind,
    contextBefore,
    contextAfter,
    startsAtLineBoundary,
    endsAtLineBoundary,
  };
}

/**
 * 计算自然段级原位 Diff Hunk。
 * 硬性安全约束：所有与 `@zhibi/narrative` `privateNoteRanges(baseText)` 重叠的 `%%` 私密批注行
 * 一律锚定跳过，绝不生成删除、覆盖或破坏其行首边界的 Hunk。
 */
export function computeParagraphHunks(baseText: string, proposedText: string): readonly ParagraphDiffHunk[] {
  if (baseText === proposedText) return [];

  const defaultBreak = detectLineBreak(baseText);
  const baseSegments = splitSegments(baseText);
  const proposedSegments = splitSegments(proposedText);

  const publicBase = baseSegments.filter((seg) => !seg.protected);
  const publicProposed = proposedSegments.filter((seg) => !seg.protected);

  const matches = computeLcsMatches(publicBase, publicProposed);
  const sentinels: MatchPair[] = [
    { aIdx: -1, bIdx: -1 },
    ...matches,
    { aIdx: publicBase.length, bIdx: publicProposed.length },
  ];

  const hunks: ParagraphDiffHunk[] = [];
  let seq = 0;

  const pushHunk = (from: number, to: number, proposed: string, kind: ParagraphDiffKind) => {
    const original = baseText.slice(from, to);
    if (original === proposed) return;
    if (touchesPrivateNote(baseText, from, to, kind, proposed)) return;
    seq += 1;
    hunks.push(makeHunk(`hunk-${seq}`, baseText, from, to, proposed, kind));
  };

  for (let m = 0; m < sentinels.length - 1; m += 1) {
    const prev = sentinels[m]!;
    const next = sentinels[m + 1]!;
    const baseSlice = publicBase.slice(prev.aIdx + 1, next.aIdx);
    const propSlice = publicProposed.slice(prev.bIdx + 1, next.bIdx);

    if (baseSlice.length === 0 && propSlice.length === 0) continue;

    if (baseSlice.length === 0) {
      // 纯新增段落：优先锚定在紧随其后的公开段之前，否则追加到前一个公开段或文末。
      const joinedProp = propSlice.map((seg) => seg.content).join(defaultBreak);
      const nextSeg = next.aIdx < publicBase.length ? publicBase[next.aIdx]! : null;
      const prevSeg = prev.aIdx >= 0 ? publicBase[prev.aIdx]! : null;

      if (nextSeg !== null) {
        pushHunk(nextSeg.fromU16, nextSeg.fromU16, `${joinedProp}${defaultBreak}`, "insert");
      } else if (prevSeg !== null) {
        if (prevSeg.lineBreak !== "") {
          const hasTrailingSegments = prevSeg.index < baseSegments.length - 1;
          const needsTrailingBreak = hasTrailingSegments || endsWithLineBreak(proposedText);
          pushHunk(
            prevSeg.toU16,
            prevSeg.toU16,
            needsTrailingBreak ? `${joinedProp}${defaultBreak}` : joinedProp,
            "insert",
          );
        } else {
          pushHunk(prevSeg.toU16, prevSeg.toU16, `${defaultBreak}${joinedProp}`, "insert");
        }
      } else if (baseSegments.length === 0) {
        pushHunk(0, 0, joinedProp, "insert");
      } else {
        const lastBase = baseSegments[baseSegments.length - 1]!;
        const prefixBreak = lastBase.lineBreak !== "" ? "" : defaultBreak;
        pushHunk(baseText.length, baseText.length, `${prefixBreak}${joinedProp}`, "insert");
      }
      continue;
    }

    // 被 %% 私密批注行隔开的公开段必须拆成独立岛屿，杜绝跨过 %% 的覆盖。
    const islands = partitionContiguousIslands(baseSlice);
    const distributed = distributeProposedAcrossIslands(islands, propSlice);

    for (let idx = 0; idx < islands.length; idx += 1) {
      const island = islands[idx]!;
      const assignedProp = distributed[idx]!;
      const first = island[0]!;
      const last = island[island.length - 1]!;

      if (assignedProp.length > 0) {
        const from = first.fromU16;
        const to = last.contentToU16;
        const proposed = assignedProp.map((seg) => seg.content).join(defaultBreak);
        pushHunk(from, to, proposed, "replace");
      } else {
        // 删除公开岛屿
        if (last.lineBreak !== "") {
          pushHunk(first.fromU16, last.toU16, "", "delete");
        } else if (first.index > 0 && !baseSegments[first.index - 1]!.protected) {
          const prevBase = baseSegments[first.index - 1]!;
          pushHunk(prevBase.contentToU16, last.toU16, "", "delete");
        } else {
          pushHunk(first.fromU16, last.toU16, "", "delete");
        }
      }
    }
  }

  return hunks;
}

function findAllOccurrences(text: string, needle: string): number[] {
  if (needle.length === 0) return [];
  const positions: number[] = [];
  let from = text.indexOf(needle);
  while (from !== -1) {
    positions.push(from);
    from = text.indexOf(needle, from + 1);
  }
  return positions;
}

function matchesBefore(doc: string, pos: number, contextBefore: string): boolean {
  if (contextBefore.length === 0) return pos === 0;
  return pos >= contextBefore.length && doc.startsWith(contextBefore, pos - contextBefore.length);
}

function matchesAfter(doc: string, end: number, contextAfter: string): boolean {
  if (contextAfter.length === 0) return end === doc.length;
  return doc.startsWith(contextAfter, end);
}

/**
 * 在当前实时文档中重新解析 Hunk 的安全落点。
 * 当作者先采纳/微调前面段落导致偏移变化时自动重定位；若目标原文已被手动改写、
 * 落点存在歧义或会触碰 %% 私密批注行，则严格返回 `null` 拒绝采纳。
 */
export function resolveHunkRange(
  currentDoc: string,
  hunk: ParagraphDiffHunk,
): ResolvedHunkRange | null {
  if (hunk.kind === "insert") {
    const { contextBefore, contextAfter, proposed } = hunk;
    const isSafeInsert = (pos: number): boolean =>
      pos >= 0 &&
      pos <= currentDoc.length &&
      !touchesPrivateNote(currentDoc, pos, pos, "insert", proposed);

    if (contextBefore.length === 0 && contextAfter.length === 0) {
      return currentDoc.length === 0 && isSafeInsert(0) ? { from: 0, to: 0 } : null;
    }

    if (contextBefore.length > 0 && contextAfter.length > 0) {
      const seam = contextBefore + contextAfter;
      const seamHits = findAllOccurrences(currentDoc, seam)
        .map((idx) => idx + contextBefore.length)
        .filter(isSafeInsert);
      if (seamHits.length === 1) {
        return { from: seamHits[0]!, to: seamHits[0]! };
      }
      if (seamHits.length > 1) return null;

      // 仅当其中一侧邻段因先前采纳而变化、另一侧仍唯一可锚定时才允许单侧回落；
      // 若两侧各自匹配在不同位置（说明夹层被手动插入了新内容），视为冲突拒绝。
      const beforeHits = findAllOccurrences(currentDoc, contextBefore)
        .map((idx) => idx + contextBefore.length)
        .filter(isSafeInsert);
      const afterHits = findAllOccurrences(currentDoc, contextAfter).filter(isSafeInsert);

      if (beforeHits.length === 1 && afterHits.length === 0) {
        return { from: beforeHits[0]!, to: beforeHits[0]! };
      }
      if (afterHits.length === 1 && beforeHits.length === 0) {
        return { from: afterHits[0]!, to: afterHits[0]! };
      }
      return null;
    }

    if (contextBefore.length > 0) {
      if (currentDoc.endsWith(contextBefore) && isSafeInsert(currentDoc.length)) {
        return { from: currentDoc.length, to: currentDoc.length };
      }
      const hits = findAllOccurrences(currentDoc, contextBefore)
        .map((idx) => idx + contextBefore.length)
        .filter(isSafeInsert);
      return hits.length === 1 ? { from: hits[0]!, to: hits[0]! } : null;
    }

    // 仅 contextAfter 非空（文首插入）
    if (currentDoc.startsWith(contextAfter) && isSafeInsert(0)) {
      return { from: 0, to: 0 };
    }
    const hits = findAllOccurrences(currentDoc, contextAfter).filter(isSafeInsert);
    return hits.length === 1 ? { from: hits[0]!, to: hits[0]! } : null;
  }

  // replace / delete：必须完整匹配 original 且满足行边界与 %% 保护
  if (hunk.original.length === 0) return null;
  const len = hunk.original.length;
  const candidates = findAllOccurrences(currentDoc, hunk.original).filter((pos) => {
    const end = pos + len;
    if (touchesPrivateNote(currentDoc, pos, end, hunk.kind, hunk.proposed)) return false;
    if (
      hunk.startsAtLineBoundary &&
      !(pos === 0 || isLineBreakChar(currentDoc.charAt(pos - 1)) || startsWithLineBreak(hunk.original))
    ) {
      return false;
    }
    if (
      hunk.endsAtLineBoundary &&
      !(end === currentDoc.length || isLineBreakChar(currentDoc.charAt(end)) || endsWithLineBreak(hunk.original))
    ) {
      return false;
    }
    return true;
  });

  if (candidates.length === 0) return null;
  if (candidates.length === 1) {
    const pos = candidates[0]!;
    return { from: pos, to: pos + len };
  }

  // 多处相同段落时按双侧上下文、单侧上下文严格消歧；无法唯一确定则拒绝采纳。
  const bothMatched = candidates.filter(
    (pos) => matchesBefore(currentDoc, pos, hunk.contextBefore) && matchesAfter(currentDoc, pos + len, hunk.contextAfter),
  );
  if (bothMatched.length === 1) {
    const pos = bothMatched[0]!;
    return { from: pos, to: pos + len };
  }

  const singleMatched = candidates.filter(
    (pos) => matchesBefore(currentDoc, pos, hunk.contextBefore) || matchesAfter(currentDoc, pos + len, hunk.contextAfter),
  );
  if (singleMatched.length === 1) {
    const pos = singleMatched[0]!;
    return { from: pos, to: pos + len };
  }

  return null;
}
