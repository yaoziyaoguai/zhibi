/**
 * 离线零 Token 个人文风指纹提取器（灵感来自 Narcooo/inkos 的 style analyze）。
 * 纯本地统计句长分布、对白占比、段长节奏与感官密度，并从正式章节挑选唯一可定位的代表原句。
 */

import type { BookQuoteRef } from "@zhibi/book/client";
import { observationRanges } from "@zhibi/narrative";
import { stripAuthorPrivateNotes } from "./clean-manuscript.js";

export interface StyleSampleInput {
  readonly chapterId?: string;
  readonly chapterTitle?: string;
  readonly body: string;
}

export interface StyleMetrics {
  readonly totalChars: number;
  readonly avgSentenceLength: number;
  readonly shortSentenceRatio: number;
  readonly dialogueParagraphRatio: number;
  readonly singleSentenceParagraphRatio: number;
}

export interface ExtractedStyleDraft {
  readonly suggestedName: string;
  readonly metrics: StyleMetrics;
  readonly directives: readonly string[];
  readonly bannedTerms: readonly string[];
  readonly examples: readonly BookQuoteRef[];
}

export const DEFAULT_AI_CLICHE_TERMS: readonly string[] = [
  "眼中闪过一丝",
  "嘴角勾起一抹",
  "空气仿佛凝固",
  "不由自主地",
  "仿佛在诉说着",
  "心中涌起一股",
  "深吸一口气",
  "不禁令人",
];

const SENTENCE_SPLIT = /[。！？!?；;\n]+/u;
const DIALOGUE_MARKER = /[“「『"]/u;
const SENSORY_TERMS = /(?:冷|热|暖|寒|潮|湿|涩|腥|焦|苦|甜|刺|沉|脆|闷|晃|颤|抖|掠|擦|刮|渗|滴|响|嗡|哗)/u;

function visibleLength(text: string): number {
  let count = 0;
  for (const ch of text) {
    if (!/\s/u.test(ch)) count += 1;
  }
  return count;
}

function extractSentences(text: string): string[] {
  return text
    .split(SENTENCE_SPLIT)
    .map((s) => s.trim())
    .filter((s) => visibleLength(s) >= 2);
}

const closingQuotes = new Map([["“", "”"], ["‘", "’"], ["「", "」"], ["『", "』"]]);

function balancedQuotes(text: string): boolean {
  const stack: string[] = [];
  for (const mark of text.match(/[“”‘’「」『』]/gu) ?? []) {
    const close = closingQuotes.get(mark);
    if (close !== undefined) stack.push(close);
    else if (stack.pop() !== mark) return false;
  }
  return stack.length === 0;
}

function pickRepresentativeExample(chapterId: string, rawBody: string): BookQuoteRef | null {
  const body = rawBody.replace(/\r\n|[\r\n\u2028\u2029]/gu, "\n");
  const candidates: { quote: string; from: number; lineStart: number; lineEnd: number; score: number }[] = [];
  // 与编译器共用整句边界，保留引入语、引号内的分句和句末闭合符。
  for (const { fromU16, toU16 } of observationRanges(body)) {
    const unit = body.slice(fromU16, toU16);
    const quote = unit.trim();
    if (unit.includes("\n") || !/^.{12,72}[。！？!?]+[”’」』）】]*$/u.test(quote) || !balancedQuotes(quote)) continue;
    const from = fromU16 + unit.indexOf(quote);
    const lineStart = body.lastIndexOf("\n", from) + 1;
    const nl = body.indexOf("\n", from);
    const lineEnd = nl === -1 ? body.length : nl;
    // 跳过整行以 %% 开头的私密批注，避免多句批注的后半句被提取进样章例句
    if (/^[^\S\r\n\u2028\u2029]*%%/u.test(body.slice(lineStart, lineEnd))) continue;
    // 仅选章内唯一命中的句子，保证写入 styles.yaml 后可精确回溯
    if (body.indexOf(quote) !== body.lastIndexOf(quote)) continue;
    let score = 0;
    const len = visibleLength(quote);
    if (len >= 18 && len <= 46) score += 3;
    if (SENSORY_TERMS.test(quote)) score += 3;
    if (DIALOGUE_MARKER.test(quote)) score += 2;
    candidates.push({ quote, from, lineStart, lineEnd, score });
  }
  if (candidates.length === 0) return null;
  candidates.sort((a, b) => b.score - a.score || a.from - b.from);
  const best = candidates[0]!;
  // prefix / suffix 严格限制在同一行内，绝不跨换行切入相邻的 %% 私密行
  const prefixStart = Math.max(best.lineStart, best.from - 16);
  const suffixEnd = Math.min(best.lineEnd, best.from + best.quote.length + 16);
  const prefix = body.slice(prefixStart, best.from).replace(/^[\udc00-\udfff]/u, "");
  const suffix = body.slice(best.from + best.quote.length, suffixEnd).replace(/[\ud800-\udbff]$/u, "");
  return {
    chapter: chapterId,
    quote: best.quote,
    ...(prefix.length > 0 ? { prefix } : {}),
    ...(suffix.length > 0 ? { suffix } : {}),
  };
}

export function analyzeProseStyle(samples: ReadonlyArray<StyleSampleInput>): ExtractedStyleDraft {
  const cleanedTexts = samples.map((s) => stripAuthorPrivateNotes(s.body)).filter((t) => visibleLength(t) > 0);
  const joined = cleanedTexts.join("\n\n");
  const paragraphs = cleanedTexts
    .flatMap((t) => t.split("\n"))
    .map((p) => p.trim())
    .filter((p) => p.length > 0);
  const sentences = cleanedTexts.flatMap((t) => extractSentences(t));

  const totalChars = visibleLength(joined);
  const avgSentenceLength =
    sentences.length === 0
      ? 0
      : Math.round((sentences.reduce((sum, s) => sum + visibleLength(s), 0) / sentences.length) * 10) / 10;
  const shortCount = sentences.filter((s) => visibleLength(s) <= 15).length;
  const shortSentenceRatio = sentences.length === 0 ? 0 : Math.round((shortCount / sentences.length) * 100) / 100;
  const dialogueCount = paragraphs.filter((p) => DIALOGUE_MARKER.test(p)).length;
  const dialogueParagraphRatio =
    paragraphs.length === 0 ? 0 : Math.round((dialogueCount / paragraphs.length) * 100) / 100;
  const singleSentenceCount = paragraphs.filter((p) => extractSentences(p).length <= 1).length;
  const singleSentenceParagraphRatio =
    paragraphs.length === 0 ? 0 : Math.round((singleSentenceCount / paragraphs.length) * 100) / 100;

  const directives: string[] = [];
  if (avgSentenceLength > 0 && avgSentenceLength <= 17) {
    directives.push("句式短促利落，少长定语与连环从句，保持干脆的推进节奏。");
  } else if (avgSentenceLength >= 28) {
    directives.push("句式舒展有呼吸感，允许适度铺陈与细密景物描写。");
  } else if (avgSentenceLength > 0) {
    directives.push("长短句交错自然，叙述稳定克制，重点动作适当收短。");
  }

  if (dialogueParagraphRatio >= 0.35) {
    directives.push("多用人物对白与潜台词交锋推进冲突，减少旁白总结。");
  } else if (paragraphs.length > 0) {
    directives.push("偏重叙述与动作细节呈现，对白精炼点睛。");
  }

  if (singleSentenceParagraphRatio >= 0.55) {
    directives.push("保持移动端易读的短段落节奏，情绪转折处适当单独成段。");
  }

  if (totalChars > 0) {
    const sensoryHits = sentences.filter((s) => SENSORY_TERMS.test(s)).length;
    if (sensoryHits / Math.max(1, sentences.length) >= 0.25) {
      directives.push("优先以触觉、声响和具体动作承载情绪，避免空洞形容词。");
    }
  }

  if (directives.length === 0) {
    directives.push("贴合自然中文口语与动作描写，避免翻译腔与说教式总结。");
  }

  // 绝不把作者自己样章里真实用过的词塞进忌用表
  const bannedTerms = DEFAULT_AI_CLICHE_TERMS.filter((term) => !joined.includes(term));

  const examples: BookQuoteRef[] = [];
  for (const sample of samples) {
    if (!sample.chapterId || examples.length >= 2) continue;
    const picked = pickRepresentativeExample(sample.chapterId, sample.body);
    if (picked !== null) examples.push(picked);
  }

  const labelParts: string[] = [];
  if (avgSentenceLength > 0 && avgSentenceLength <= 17) labelParts.push("短句");
  else if (avgSentenceLength >= 28) labelParts.push("绵密");
  else labelParts.push("凝练");
  if (dialogueParagraphRatio >= 0.35) labelParts.push("对白流");
  else labelParts.push("叙事调");

  return {
    suggestedName: `我的文风 · ${labelParts.join("")}`,
    metrics: {
      totalChars,
      avgSentenceLength,
      shortSentenceRatio,
      dialogueParagraphRatio,
      singleSentenceParagraphRatio,
    },
    directives,
    bannedTerms,
    examples,
  };
}
