import { Jieba } from "@node-rs/jieba";
import { dict } from "@node-rs/jieba/dict.js";
import { AhoCorasick } from "./aho-corasick.js";
import { sha256Buffer } from "./utf16.js";

const HAN_CHAR_RE = /\p{Script=Han}/u;
const INDEXABLE_TOKEN_RE = /[\p{Script=Han}\p{L}\p{N}]/u;

export interface EntityMatchRule {
  entityId: string;
  term: string;
  allowSubstring: boolean;
  excludePatterns: ReadonlyArray<string>;
}

export interface DisambiguatedEntityHit {
  entityId: string;
  term: string;
  fromU16: number;
  toU16: number;
}

export interface ExistingParagraphSeed {
  paragraphId: string;
  ord: number;
  textHash: Buffer;
}

export interface SplitParagraphItem {
  paragraphId: string;
  ord: number;
  startU16: number;
  endU16: number;
  rawText: string;
  textHash: Buffer;
}

/**
 * 线程本地分词与专名边界消歧引擎：
 * - `baseJieba` 保持纯净基础词典，用于识别既有复合词（拦截“大陆沉没”命中“陆沉”、“沈老板”命中“沈老”）；
 * - `entityJieba` 接收增量专名补丁用于 FTS5 分词，联合 Unicode code-point CJK Bigram 实现双字专名 100% 召回。
 */
export class ThreadLocalTokenizer {
  private readonly baseJieba: Jieba;
  private readonly entityJieba: Jieba;
  private dictEpoch = 0;

  constructor() {
    this.baseJieba = Jieba.withDict(dict);
    this.entityJieba = Jieba.withDict(dict);
  }

  get currentEpoch(): number {
    return this.dictEpoch;
  }

  applyDictPatch(epoch: number, patchUtf8: Uint8Array): void {
    if (epoch <= this.dictEpoch) return;
    if (patchUtf8.byteLength > 0) {
      this.entityJieba.loadDict(patchUtf8);
    }
    this.dictEpoch = epoch;
  }

  tokenizeForFts(text: string): string {
    if (text.length === 0) return "";
    const out: string[] = [];
    const cutTokens = this.entityJieba.cut(text, true);
    for (let i = 0; i < cutTokens.length; i++) {
      const tok = cutTokens[i]!;
      if (INDEXABLE_TOKEN_RE.test(tok)) {
        out.push(tok.toLowerCase());
      }
    }
    // 按完整 Unicode code point 构造汉字双字滑窗，避免扩展 B 区代理对被拆裂
    const codePoints = Array.from(text);
    for (let i = 0; i + 1 < codePoints.length; i++) {
      const a = codePoints[i]!;
      const b = codePoints[i + 1]!;
      if (HAN_CHAR_RE.test(a) && HAN_CHAR_RE.test(b)) {
        out.push(a + b);
      }
    }
    return out.join(" ");
  }

  /**
   * 构造 FTS5 MATCH 安全查询表达式：专名与 CJK 双字词组做精确短语合取，单字词由调用方走子串过滤或 Bigram 前缀。
   */
  buildFtsMatchQuery(rawQuery: string): string | null {
    const trimmed = rawQuery.trim();
    if (trimmed.length === 0) return null;
    const tokens: string[] = [];
    const codePoints = Array.from(trimmed);
    let run: string[] = [];
    const flushHanRun = () => {
      if (run.length === 1) {
        tokens.push(`"${run[0]!.replace(/"/g, '""')}"*`);
      } else if (run.length >= 2) {
        for (let i = 0; i + 1 < run.length; i++) {
          tokens.push(`"${run[i]!}${run[i + 1]!}"`);
        }
      }
      run = [];
    };

    let asciiBuf = "";
    const flushAscii = () => {
      if (asciiBuf.length > 0) {
        tokens.push(`"${asciiBuf.toLowerCase().replace(/"/g, '""')}"`);
        asciiBuf = "";
      }
    };

    for (const ch of codePoints) {
      if (HAN_CHAR_RE.test(ch)) {
        flushAscii();
        run.push(ch);
      } else if (/[\p{L}\p{N}]/u.test(ch)) {
        flushHanRun();
        asciiBuf += ch;
      } else {
        flushHanRun();
        flushAscii();
      }
    }
    flushHanRun();
    flushAscii();
    if (tokens.length === 0) return null;
    return Array.from(new Set(tokens)).join(" AND ");
  }

  findDisambiguatedEntities(
    text: string,
    automaton: AhoCorasick<EntityMatchRule>,
  ): DisambiguatedEntityHit[] {
    if (text.length === 0) return [];
    const rawHits = automaton.findAll(text);
    if (rawHits.length === 0) return [];

    // 用未加权基础词典计算自然词汇切分点：不允许 allowSubstring=false 的专名撕裂既有复合词（如“大陆”“沉没”“老板”）
    const baseSegments = this.baseJieba.cut(text, true);
    const boundaries = new Set<number>([0]);
    let cursor = 0;
    for (let i = 0; i < baseSegments.length; i++) {
      cursor += baseSegments[i]!.length;
      boundaries.add(cursor);
    }

    const accepted: DisambiguatedEntityHit[] = [];
    for (let i = 0; i < rawHits.length; i++) {
      const hit = rawHits[i]!;
      const rule = hit.meta;
      if (!rule.allowSubstring) {
        if (!boundaries.has(hit.from) || !boundaries.has(hit.to)) {
          continue;
        }
      }
      if (rule.excludePatterns.length > 0 && isExcludedByContext(text, hit.from, hit.to, rule.excludePatterns)) {
        continue;
      }
      accepted.push({
        entityId: rule.entityId,
        term: rule.term,
        fromU16: hit.from,
        toU16: hit.to,
      });
    }
    return accepted;
  }
}

function isExcludedByContext(
  text: string,
  from: number,
  to: number,
  excludePatterns: ReadonlyArray<string>,
): boolean {
  for (let i = 0; i < excludePatterns.length; i++) {
    const pat = excludePatterns[i]!;
    if (pat.length === 0) continue;
    let searchFrom = Math.max(0, from - pat.length);
    const limit = Math.min(text.length, to + pat.length);
    while (searchFrom < limit) {
      const idx = text.indexOf(pat, searchFrom);
      if (idx === -1 || idx >= limit) break;
      const patEnd = idx + pat.length;
      if (idx <= from && patEnd >= to) {
        return true;
      }
      searchFrom = idx + 1;
    }
  }
  return false;
}

/**
 * 按换行切分章节段落并复用稳定 `paragraph_id`（`p_001`..）：
 * 1. 先对齐相同相对位置且哈希未变的段落；
 * 2. 再匹配唯一哈希未变的移动段落；
 * 3. 单段原地修改时保留原位 `paragraph_id`，使 `[§p_xxx]` 标签跨小修保持稳定。
 */
export function splitChapterIntoParagraphs(
  content: string,
  existing: ReadonlyArray<ExistingParagraphSeed>,
): SplitParagraphItem[] {
  const rawSpans: Array<{ startU16: number; endU16: number; rawText: string; textHash: Buffer }> = [];
  let lineStart = 0;
  for (let i = 0; i <= content.length; i++) {
    if (i === content.length || content.charCodeAt(i) === 10) {
      let lineEnd = i;
      if (lineEnd > lineStart && content.charCodeAt(lineEnd - 1) === 13) {
        lineEnd--;
      }
      const rawText = content.slice(lineStart, lineEnd);
      if (rawText.trim().length > 0) {
        rawSpans.push({
          startU16: lineStart,
          endU16: lineEnd,
          rawText,
          textHash: sha256Buffer(rawText),
        });
      }
      lineStart = i + 1;
    }
  }

  const usedIds = new Set<string>();
  const assignedIds: Array<string | null> = new Array(rawSpans.length).fill(null);

  // 第 1 轮：同序且内容哈希完全一致
  for (let i = 0; i < rawSpans.length && i < existing.length; i++) {
    const prev = existing[i]!;
    if (prev.textHash.equals(rawSpans[i]!.textHash) && !usedIds.has(prev.paragraphId)) {
      assignedIds[i] = prev.paragraphId;
      usedIds.add(prev.paragraphId);
    }
  }

  // 第 2 轮：段落上下移动但内容哈希未变
  const unusedByHash = new Map<string, string[]>();
  for (const prev of existing) {
    if (usedIds.has(prev.paragraphId)) continue;
    const key = prev.textHash.toString("hex");
    const bucket = unusedByHash.get(key);
    if (bucket) bucket.push(prev.paragraphId);
    else unusedByHash.set(key, [prev.paragraphId]);
  }
  for (let i = 0; i < rawSpans.length; i++) {
    if (assignedIds[i] !== null) continue;
    const key = rawSpans[i]!.textHash.toString("hex");
    const bucket = unusedByHash.get(key);
    if (bucket && bucket.length > 0) {
      const id = bucket.shift()!;
      assignedIds[i] = id;
      usedIds.add(id);
    }
  }

  // 第 3 轮：段落总数相同且同位置旧 ID 未被占用时，原地继承该 ID（典型单段码字修改）
  if (rawSpans.length === existing.length) {
    for (let i = 0; i < rawSpans.length; i++) {
      if (assignedIds[i] === null && !usedIds.has(existing[i]!.paragraphId)) {
        assignedIds[i] = existing[i]!.paragraphId;
        usedIds.add(existing[i]!.paragraphId);
      }
    }
  }

  let maxNum = 0;
  for (const prev of existing) {
    const m = /^p_(\d+)$/.exec(prev.paragraphId);
    if (m) maxNum = Math.max(maxNum, Number(m[1]));
  }
  for (const id of usedIds) {
    const m = /^p_(\d+)$/.exec(id);
    if (m) maxNum = Math.max(maxNum, Number(m[1]));
  }

  return rawSpans.map((span, ord) => {
    let paragraphId = assignedIds[ord];
    if (paragraphId === null || paragraphId === undefined) {
      maxNum++;
      paragraphId = `p_${String(maxNum).padStart(3, "0")}`;
      usedIds.add(paragraphId);
    }
    return {
      paragraphId,
      ord,
      startU16: span.startU16,
      endU16: span.endU16,
      rawText: span.rawText,
      textHash: span.textHash,
    };
  });
}

export interface ExtractedDialogueSpan {
  startU16: number;
  endU16: number;
  speakerEntityId: string | null;
  confidence: number;
}

/** 提取段落内中文引号对白区间，并在引号前 16 字窗口内按最近实体命中推断开口说话人 */
export function extractDialogueSpans(
  rawText: string,
  paragraphHits: ReadonlyArray<DisambiguatedEntityHit>,
): ExtractedDialogueSpan[] {
  const spans: ExtractedDialogueSpan[] = [];
  const quotePairs: Array<[string, string]> = [
    ["“", "”"],
    ["「", "」"],
    ['"', '"'],
  ];
  for (const [openQ, closeQ] of quotePairs) {
    let idx = 0;
    while (idx < rawText.length) {
      const start = rawText.indexOf(openQ, idx);
      if (start === -1) break;
      const end = rawText.indexOf(closeQ, start + openQ.length);
      if (end === -1) break;
      const spanEnd = end + closeQ.length;
      let speakerEntityId: string | null = null;
      let bestDist = Infinity;
      for (const hit of paragraphHits) {
        if (hit.toU16 <= start && start - hit.toU16 <= 18) {
          const dist = start - hit.toU16;
          if (dist < bestDist) {
            bestDist = dist;
            speakerEntityId = hit.entityId;
          }
        }
      }
      spans.push({
        startU16: start,
        endU16: spanEnd,
        speakerEntityId,
        confidence: speakerEntityId ? 0.85 : 0.5,
      });
      idx = spanEnd;
    }
  }
  spans.sort((a, b) => a.startU16 - b.startU16);
  return spans;
}
