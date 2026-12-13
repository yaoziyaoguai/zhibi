import { AhoCorasick } from "./aho-corasick.js";
import type { ExtractedDialogueSpan } from "./tokenizer.js";
import type { CodexEntityLifecycle, GateDiagnosticUtf16, StylometryBlueprint } from "./types.js";

const SENTENCE_END_RE = /[。！？!?…]+/u;
const CLAUSE_END_RE = /[，,。！？!?；;：:…]+/u;
const DIALOGUE_SPAN_RE = /“[^”]*”|「[^」]*」|"[^"]*"/gu;
const ADVERB_MARKER_RE = /地(?=[\p{Script=Han}])/gu;

export const DEFAULT_BANNED_AI_CLICHES: ReadonlyArray<string> = [
  "嘴角勾起一抹",
  "嘴角勾起弧度",
  "空气仿佛在这一刻凝固",
  "空气仿佛凝固",
  "眼中闪过一丝不易察觉",
  "不易察觉的寒芒",
  "倒吸一口凉气",
  "心中掀起惊涛骇浪",
  "宛如一尊杀神",
  "眼神中透露出三分凉薄",
];

export function computeStylometry(sampleText: string): StylometryBlueprint {
  const cleaned = sampleText.replace(/\s+/g, "");
  if (cleaned.length === 0) {
    return {
      medianSentenceChars: 0,
      shortClauseRatioUnder10: 0,
      dialogueRatio: 0,
      maxAdverbDensityPer1k: 0,
    };
  }

  const sentences = sampleText
    .split(SENTENCE_END_RE)
    .map((s) => s.replace(/\s+/g, ""))
    .filter((s) => s.length > 0);
  const sentenceLengths = sentences.map((s) => Array.from(s).length).sort((a, b) => a - b);
  const medianSentenceChars =
    sentenceLengths.length === 0
      ? 0
      : sentenceLengths.length % 2 === 1
        ? sentenceLengths[(sentenceLengths.length - 1) / 2]!
        : Number(
            (
              (sentenceLengths[sentenceLengths.length / 2 - 1]! +
                sentenceLengths[sentenceLengths.length / 2]!) /
              2
            ).toFixed(1),
          );

  const clauses = sampleText
    .split(CLAUSE_END_RE)
    .map((c) => c.replace(/\s+/g, ""))
    .filter((c) => c.length > 0);
  const shortClauses = clauses.filter((c) => Array.from(c).length < 10).length;
  const shortClauseRatioUnder10 =
    clauses.length === 0 ? 0 : Number((shortClauses / clauses.length).toFixed(3));

  let dialogueChars = 0;
  for (const m of sampleText.matchAll(DIALOGUE_SPAN_RE)) {
    dialogueChars += m[0].replace(/\s+/g, "").length;
  }
  const totalChars = cleaned.length;
  const dialogueRatio = Number(Math.min(1, dialogueChars / totalChars).toFixed(3));

  const adverbHits = Array.from(sampleText.matchAll(ADVERB_MARKER_RE)).length;
  const maxAdverbDensityPer1k = Number(((adverbHits / totalChars) * 1000).toFixed(2));

  return {
    medianSentenceChars,
    shortClauseRatioUnder10,
    dialogueRatio,
    maxAdverbDensityPer1k,
  };
}

export interface L0ParagraphScanContext {
  paragraphId: string;
  startU16: number;
  rawText: string;
  dialogueSpans: ReadonlyArray<ExtractedDialogueSpan>;
  entityLifecyclesAtPrevChapter: ReadonlyMap<string, { name: string; lifecycle: CodexEntityLifecycle }>;
  bannedSlopAutomaton: AhoCorasick<string>;
  hasBannedSlopRules: boolean;
  sensitiveAutomaton: AhoCorasick<{ term: string; replacement: string }>;
  hasSensitiveRules: boolean;
}

/**
 * L0 `< 15ms` 确定性词法三门禁：
 * 1. 禁用 AI 套话词命中 (`banned_slop`)；
 * 2. 网文平台审核敏感词命中及一键脱敏替换建议 (`platform_sensitive`)；
 * 3. 已故/损毁/封印退场实体直接开口说话的硬穿帮检出 (`fact_conflict`)。
 */
export function scanParagraphL0Diagnostics(ctx: L0ParagraphScanContext): GateDiagnosticUtf16[] {
  const out: GateDiagnosticUtf16[] = [];

  if (ctx.hasBannedSlopRules) {
    const slopHits = ctx.bannedSlopAutomaton.findAll(ctx.rawText);
    for (const hit of slopHits) {
      out.push({
        id: `l0_slop_${ctx.paragraphId}_${ctx.startU16 + hit.from}`,
        tier: "L0_lexical",
        kind: "banned_slop",
        severity: "warning",
        paragraphId: ctx.paragraphId,
        range: { from: ctx.startU16 + hit.from, to: ctx.startU16 + hit.to },
        matchedText: hit.pattern,
        message: `命中禁用 AI 套话词「${hit.pattern}」`,
      });
    }
  }

  if (ctx.hasSensitiveRules) {
    const sensHits = ctx.sensitiveAutomaton.findAll(ctx.rawText);
    for (const hit of sensHits) {
      out.push({
        id: `l0_sens_${ctx.paragraphId}_${ctx.startU16 + hit.from}`,
        tier: "L0_lexical",
        kind: "platform_sensitive",
        severity: "warning",
        paragraphId: ctx.paragraphId,
        range: { from: ctx.startU16 + hit.from, to: ctx.startU16 + hit.to },
        matchedText: hit.pattern,
        message: `命中平台易卡审词「${hit.pattern}」，建议脱敏为「${hit.meta.replacement}」`,
        suggestedReplacement: hit.meta.replacement,
      });
    }
  }

  for (const dlg of ctx.dialogueSpans) {
    if (!dlg.speakerEntityId) continue;
    const state = ctx.entityLifecyclesAtPrevChapter.get(dlg.speakerEntityId);
    if (!state) continue;
    if (state.lifecycle === "dead" || state.lifecycle === "destroyed" || state.lifecycle === "sealed_away") {
      out.push({
        id: `l0_dead_${ctx.paragraphId}_${ctx.startU16 + dlg.startU16}`,
        tier: "L0_lexical",
        kind: "fact_conflict",
        severity: "error",
        paragraphId: ctx.paragraphId,
        range: { from: ctx.startU16 + dlg.startU16, to: ctx.startU16 + dlg.endU16 },
        matchedText: ctx.rawText.slice(dlg.startU16, dlg.endU16),
        message: `跨章吃书：「${state.name}」在前文状态已为 ${state.lifecycle}，此处却直接开口说话`,
        relatedEntityId: dlg.speakerEntityId,
      });
    }
  }

  return out;
}
