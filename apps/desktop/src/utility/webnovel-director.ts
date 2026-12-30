import { createHash, randomUUID } from "node:crypto";
import type { BookChapterDocument, BookEntityDocument } from "@zhibi/book";
import type { BoundProfile, CloudEvent, StreamOptions } from "@zhibi/cloud";
import {
  privateNoteRanges,
  resolvePoint,
  selectLorebookEntities,
  stripPrivateNoteLines,
  viewAt,
  type ApprovedRequest,
  type LorebookCandidateEntry,
  type NarrativeSnapshot,
  type NarrativeTarget,
} from "@zhibi/narrative";
import { analyzeNarrativeRetention } from "../shared/prose-quality.js";
import {
  computeRemainingCountdownHint,
  countWebNovelWords,
  foldMutableStateLedger,
  getWebNovelChannelPreset,
  inheritChapterNumbering,
  parseCountdownHours,
  sameCandidate,
  scrubSampleProperNouns,
  type AppendTarget,
  type BlueprintEntityKind,
  type BlueprintEntitySeed,
  type CandidateRef,
  type ChapterAuthorNote,
  type ChapterBeatPlan,
  type ChapterSealBundle,
  type DirectorDraftProgress,
  type DirectorDraftResult,
  type DirectorRefineMode,
  type FoldedMutableState,
  type HitNovelDna,
  type OfficialTarget,
  type SceneBeatItem,
  type SceneBeatPhase,
  type StoryDirectorBlueprint,
  type StudioCandidate,
  type StudioMaterial,
  type StudioRun,
  type StudioTopic,
  type StudioUsage,
  type TitleSynopsisCandidate,
  type VolumeArcStage,
  type WebNovelChannel,
  type WritingTarget,
} from "../shared/studio-contract.js";
import { items, MAX_STUDIO_TEXT, nonempty, record, StudioError } from "./studio-input.js";
import { chapterDocument, foreshadowNotes, precedingChapter, SECRET_CLAUSE_SPLIT } from "./studio-materials.js";
import { normalizeCjkProsePunctuation, normalizedClue } from "./studio-output.js";
import { evaluateBlindLeakRisk, type StudioSession } from "./studio-session.js";

const PROTOCOL_LEAK_RE = /<[｜|]{1,2}DSML[｜|]{1,2}|<\/?[｜|]*tool_call\b/u;
const DIRECTOR_TOPIC_TITLE = "总导演成章记录";
const CHECKPOINT_TTL_MS = 30 * 60 * 1000;
const LOREBOOK_MAX_BUDGET_CHARS = 5_500;

const CORE_ANTI_LITERARY_BANS: readonly string[] = [
  "指腹",
  "铁锈",
  "指节泛白",
  "空气仿佛凝固",
  "宿命的悲凉",
  "眼中闪过一丝",
  "嘴角勾起一抹",
  "倒吸一口凉气",
  "命运的齿轮",
  "仿佛在诉说着",
  "不由自主地",
  "深吸一口气",
  "死一般的寂静",
  "心头猛地一颤",
  "煤油灯",
];

const CANONICAL_BEAT_PHASES: readonly SceneBeatPhase[] = ["起", "承", "转", "合"];

const ENTITY_KIND_ALIASES: Record<string, BlueprintEntityKind> = {
  character: "character",
  role: "character",
  person: "character",
  角色: "character",
  人物: "character",
  主角: "character",
  反派: "character",
  配角: "character",
  item: "item",
  artifact: "item",
  prop: "item",
  器物: "item",
  道具: "item",
  外挂: "item",
  金手指: "item",
  organization: "organization",
  faction: "organization",
  org: "organization",
  势力: "organization",
  组织: "organization",
  宗门: "organization",
  家族: "organization",
  rule: "rule",
  system: "rule",
  规则: "rule",
  铁律: "rule",
  系统: "rule",
  place: "place",
  location: "place",
  地点: "place",
  场景: "place",
};

function stripCodeFence(raw: string): string {
  const trimmed = raw.trim();
  const fenced = /^```(?:json|text|markdown|md)?[ \t]*\r?\n([\s\S]*?)\r?\n```$/u.exec(trimmed);
  if (fenced) return fenced[1]!.trim();
  const blocks = [...trimmed.matchAll(/```(?:json)?[ \t]*\r?\n([\s\S]*?)\r?\n```/gu)];
  if (blocks.length === 1) return blocks[0]![1]!.trim();
  return trimmed;
}

/** 容错修复模型在 JSON 字符串内偶尔混入的原始换行、未转义英文双引号或结构尾逗号（严禁改动字符串内部文本）。 */
export function repairJsonStrings(raw: string): string {
  let out = "";
  let inString = false;
  let escaped = false;
  let prevStructChar = "";
  let stringIsLikelyKey = false;
  for (let i = 0; i < raw.length; i += 1) {
    const ch = raw[i]!;
    if (!inString) {
      if (ch === ",") {
        let j = i + 1;
        while (j < raw.length && /\s/u.test(raw[j]!)) j += 1;
        const next = raw[j];
        if (next === "}" || next === "]") {
          // 跳过字符串外的合法结构尾逗号，保留字符串内部类似 ",]" 的原文。
          continue;
        }
      }
      out += ch;
      if (ch === "\"") {
        inString = true;
        stringIsLikelyKey = prevStructChar === "{" || prevStructChar === ",";
      } else if (!/\s/u.test(ch)) {
        prevStructChar = ch;
      }
      continue;
    }
    if (escaped) {
      out += ch;
      escaped = false;
      continue;
    }
    if (ch === "\\") {
      out += ch;
      escaped = true;
      continue;
    }
    if (ch === "\n") {
      out += "\\n";
      continue;
    }
    if (ch === "\r") {
      continue;
    }
    if (ch === "\t") {
      out += "\\t";
      continue;
    }
    if (ch === "\"") {
      // 向后跳过空白，结合当前字符串是 Key 还是 Value 及后续 token 合法性判断是否闭合，避免 Value 内 `"词":` 或 `"词", 中文` 提前截断 JSON。
      let j = i + 1;
      while (j < raw.length && /\s/u.test(raw[j]!)) j += 1;
      const next = raw[j];
      let shouldClose = false;
      if (next === undefined || next === "}" || next === "]") {
        shouldClose = true;
      } else if (next === ":") {
        shouldClose = stringIsLikelyKey;
      } else if (next === ",") {
        let k = j + 1;
        while (k < raw.length && /\s/u.test(raw[k]!)) k += 1;
        const afterComma = raw[k];
        shouldClose =
          afterComma === undefined ||
          afterComma === "\"" ||
          afterComma === "{" ||
          afterComma === "[" ||
          afterComma === "}" ||
          afterComma === "]" ||
          /[-0-9tfn]/u.test(afterComma);
      }
      if (shouldClose) {
        out += ch;
        inString = false;
        prevStructChar = "\"";
      } else {
        out += "”";
      }
      continue;
    }
    out += ch;
  }
  return out;
}

function extractBalancedObject(raw: string): string | null {
  const first = raw.indexOf("{");
  const last = raw.lastIndexOf("}");
  if (first === -1 || last <= first) return null;
  return raw.slice(first, last + 1);
}

function parseDirectorJson(raw: string, label: string): Record<string, unknown> {
  if (PROTOCOL_LEAK_RE.test(raw)) {
    throw new StudioError("INVALID_MODEL_OUTPUT", `${label}包含工具调用标记，已拦截该结果，请重试。`);
  }
  const candidates: string[] = [];
  const unfenced = stripCodeFence(raw);
  candidates.push(unfenced);
  const extracted = extractBalancedObject(unfenced);
  if (extracted !== null && extracted !== unfenced) candidates.push(extracted);

  for (const candidate of candidates) {
    try {
      return record(JSON.parse(candidate), label);
    } catch {
      try {
        return record(JSON.parse(repairJsonStrings(candidate)), label);
      } catch {
        // 尝试下一个候选切片
      }
    }
  }
  throw new StudioError("INVALID_MODEL_OUTPUT", `${label}未按严格 JSON 格式返回，请重试。`);
}

function failedStreamReason(reason: Exclude<Extract<CloudEvent, { type: "round" }>["reason"], "stop">): string {
  switch (reason) {
    case "length":
      return "模型达到输出上限，本次生成未能完整收尾，请重试或调高模型输出上限。";
    case "timeout":
      return "等待模型响应超时，请稍后重试。";
    case "aborted":
      return "生成已中止。";
    case "toolUse":
      return "模型在无工具回合返回了工具调用，已中止。";
    case "error":
      return "模型请求失败，请检查模型档案与网络连接后重试。";
  }
}

function sumDirectorUsages(rounds: readonly (StudioUsage | null)[]): StudioUsage | null {
  if (rounds.length === 0) return null;
  const total = { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, totalTokens: 0 };
  let reasoningTokens = 0;
  for (const used of rounds) {
    if (used === null) return null;
    total.inputTokens += used.inputTokens;
    total.outputTokens += used.outputTokens;
    reasoningTokens += used.reasoningTokens ?? 0;
    total.cacheReadTokens += used.cacheReadTokens;
    total.cacheWriteTokens += used.cacheWriteTokens;
    total.totalTokens += used.totalTokens;
  }
  return reasoningTokens > 0 ? { ...total, reasoningTokens } : total;
}

async function streamCloudRound(input: {
  readonly profile: BoundProfile;
  readonly system: string;
  readonly prompt: string;
  readonly signal?: AbortSignal;
  readonly beforeSend?: () => void;
  readonly onDelta?: (accumulated: string) => void;
}): Promise<{ readonly text: string; readonly usage: StudioUsage | null }> {
  const { profile, system, prompt, signal, beforeSend, onDelta } = input;
  const request = {
    system,
    prompt,
    tools: false,
    turns: [],
  } as unknown as ApprovedRequest;

  const { stream } = await import("@zhibi/cloud");
  let beforeSendError: unknown = null;
  const guardedBeforeSend = beforeSend
    ? () => {
        try {
          signal?.throwIfAborted();
          beforeSend();
        } catch (error) {
          if (beforeSendError === null) beforeSendError = error;
          throw error;
        }
      }
    : undefined;
  const streamOptions: StreamOptions = {
    ...(guardedBeforeSend ? { beforeSend: guardedBeforeSend } : {}),
    ...(profile.kind === "anthropic" ? { cacheRetention: "short" as const } : {}),
  };
  let response = "";
  let ending: Extract<CloudEvent, { type: "round" }> | null = null;
  try {
    beforeSend?.();
    for await (const cloud of stream(request, profile, signal, streamOptions)) {
      signal?.throwIfAborted();
      if (cloud.type === "delta") {
        response += cloud.text;
        if (response.length > MAX_STUDIO_TEXT) {
          throw new StudioError("OUTPUT_LIMIT", "总导演响应超过长度上限。");
        }
        onDelta?.(response);
      } else {
        if (ending !== null) {
          throw new StudioError("MODEL_STREAM", "模型流返回了多个结束事件。");
        }
        ending = cloud;
      }
    }
  } catch (error) {
    if (beforeSendError !== null) throw beforeSendError;
    throw error;
  }
  if (beforeSendError !== null) throw beforeSendError;
  if (ending === null) {
    throw new StudioError("MODEL_STREAM", "模型流已中断，未收到结束原因。");
  }
  if (ending.reason !== "stop") {
    throw new StudioError(`MODEL_${ending.reason.toUpperCase()}`, failedStreamReason(ending.reason));
  }
  if (PROTOCOL_LEAK_RE.test(response)) {
    throw new StudioError("INVALID_MODEL_OUTPUT", "模型输出包含工具调用标记，已拦截该结果，请重试。");
  }
  return { text: response, usage: ending.usage ?? null };
}

async function streamCloudText(input: {
  readonly profile: BoundProfile;
  readonly system: string;
  readonly prompt: string;
  readonly signal?: AbortSignal;
  readonly beforeSend?: () => void;
  readonly onDelta?: (accumulated: string) => void;
}): Promise<string> {
  return (await streamCloudRound(input)).text;
}

function normalizeStringList(raw: unknown, max: number, itemMaxLen: number): string[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of raw) {
    if (typeof item !== "string") continue;
    const cleaned = item.trim().slice(0, itemMaxLen);
    if (!cleaned || seen.has(cleaned)) continue;
    seen.add(cleaned);
    out.push(cleaned);
    if (out.length >= max) break;
  }
  return out;
}

function normalizeEntityKind(raw: unknown): BlueprintEntityKind {
  if (typeof raw === "string") {
    const key = raw.trim().toLowerCase();
    if (key in ENTITY_KIND_ALIASES) return ENTITY_KIND_ALIASES[key]!;
  }
  return "character";
}

function normalizeBeats(rawBeats: unknown, order: number, chapterTargetChars: number): SceneBeatItem[] {
  const defaultWeights = [0.23, 0.25, 0.27, 0.25] as const;
  const parsed: Array<{
    phase?: SceneBeatPhase;
    title: string;
    actionSummary: string;
    targetChars?: number;
  }> = [];

  if (Array.isArray(rawBeats)) {
    for (const item of rawBeats.slice(0, 6)) {
      if (item === null || typeof item !== "object" || Array.isArray(item)) continue;
      const obj = item as Record<string, unknown>;
      const rawTitle = typeof obj.title === "string" ? obj.title.trim() : "";
      const rawSummary = typeof obj.actionSummary === "string" ? obj.actionSummary.trim() : "";
      if (!rawTitle && !rawSummary) continue;
      const rawPhase = typeof obj.phase === "string" ? obj.phase.trim() : "";
      const phase = CANONICAL_BEAT_PHASES.find((p) => rawPhase.startsWith(p));
      const tc = typeof obj.targetChars === "number" && Number.isFinite(obj.targetChars)
        ? Math.max(300, Math.min(2_500, Math.round(obj.targetChars)))
        : undefined;
      parsed.push({
        phase,
        title: (rawTitle || rawSummary.slice(0, 18)).slice(0, 120),
        actionSummary: (rawSummary || rawTitle).slice(0, 1_200),
        targetChars: tc,
      });
    }
  }

  if (parsed.length < 4) {
    throw new StudioError("INVALID_MODEL_OUTPUT", `第 ${order} 章缺少完整的四幕节拍规划（需 4 幕），请重试。`);
  }
  const explicitPhases = new Set<SceneBeatPhase>();
  for (const item of parsed) {
    if (item.phase !== undefined) {
      if (explicitPhases.has(item.phase)) {
        throw new StudioError("INVALID_MODEL_OUTPUT", `第 ${order} 章四幕节拍存在重复幕次「${item.phase}」，请重试。`);
      }
      explicitPhases.add(item.phase);
    }
  }

  const usedIndices = new Set<number>();
  const normalized: SceneBeatItem[] = [];
  for (let i = 0; i < 4; i += 1) {
    const phase = CANONICAL_BEAT_PHASES[i]!;
    let matchedIdx = parsed.findIndex((item, idx) => !usedIndices.has(idx) && item.phase === phase);
    if (matchedIdx < 0) {
      matchedIdx = parsed.findIndex((_, idx) => !usedIndices.has(idx));
    }
    if (matchedIdx < 0) {
      throw new StudioError("INVALID_MODEL_OUTPUT", `第 ${order} 章四幕节拍存在缺失或重复，请重试。`);
    }
    usedIndices.add(matchedIdx);
    const matched = parsed[matchedIdx]!;
    const defaultChars = Math.max(400, Math.round(chapterTargetChars * defaultWeights[i]!));
    normalized.push({
      id: `ch${order}-beat-${i + 1}`,
      phase,
      title: matched.title,
      actionSummary: matched.actionSummary,
      targetChars: matched.targetChars ?? defaultChars,
    });
  }
  return normalized;
}

function normalizeVolumeArc(raw: unknown): VolumeArcStage[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const out: VolumeArcStage[] = [];
  for (const item of raw.slice(0, 6)) {
    if (item === null || typeof item !== "object" || Array.isArray(item)) continue;
    const obj = item as Record<string, unknown>;
    const stageName = typeof obj.stageName === "string" ? obj.stageName.trim().slice(0, 120) : "";
    const chapterRange = typeof obj.chapterRange === "string" ? obj.chapterRange.trim().slice(0, 80) : "";
    const mapArena = typeof obj.mapArena === "string" ? obj.mapArena.trim().slice(0, 240) : "";
    const bossTarget = typeof obj.bossTarget === "string" ? obj.bossTarget.trim().slice(0, 240) : "";
    const escalationGoal = typeof obj.escalationGoal === "string" ? obj.escalationGoal.trim().slice(0, 800) : "";
    if (!stageName || !chapterRange || !mapArena || !bossTarget || !escalationGoal) continue;
    out.push({ stageName, chapterRange, mapArena, bossTarget, escalationGoal });
  }
  return out.length > 0 ? out : undefined;
}

function normalizeTitleCandidates(
  raw: unknown,
  alignTitle?: string,
  alignSynopsis?: string,
): TitleSynopsisCandidate[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const seen = new Set<string>();
  const out: TitleSynopsisCandidate[] = [];
  for (const item of raw.slice(0, 8)) {
    if (item === null || typeof item !== "object" || Array.isArray(item)) continue;
    const obj = item as Record<string, unknown>;
    const title = typeof obj.title === "string" ? obj.title.trim().replace(/^《(.+)》$/u, "$1").trim().slice(0, 160) : "";
    const angleLabel = typeof obj.angleLabel === "string" && obj.angleLabel.trim().length > 0
      ? obj.angleLabel.trim().slice(0, 80)
      : `爆款切角 ${out.length + 1}`;
    const synopsis = typeof obj.synopsis === "string" ? obj.synopsis.trim().slice(0, 2_500) : "";
    if (!title || !synopsis || seen.has(title)) continue;
    seen.add(title);
    out.push({ title, angleLabel, synopsis });
  }
  if (out.length === 0) return undefined;

  if (alignTitle && alignSynopsis) {
    const cleanAlign = alignTitle.trim().replace(/^《(.+)》$/u, "$1").trim();
    const matchIdx = out.findIndex((item) => item.title === cleanAlign);
    if (matchIdx > 0) {
      const [matched] = out.splice(matchIdx, 1);
      out.unshift({ ...matched!, title: cleanAlign, synopsis: matched!.synopsis || alignSynopsis });
    } else if (matchIdx === -1) {
      out.unshift({ title: cleanAlign, angleLabel: "主打爆款切角", synopsis: alignSynopsis });
    } else {
      out[0] = { ...out[0]!, title: cleanAlign, synopsis: alignSynopsis };
    }
  }
  return out.slice(0, 4);
}

function normalizeChapterPlan(
  raw: unknown,
  order: number,
  existingTitles: readonly string[],
  fallbackPhaseLabel?: string,
  preserve?: Pick<ChapterBeatPlan, "chapterId" | "status" | "authorNote">,
): ChapterBeatPlan {
  const ch = record(raw, `第 ${order} 章规划`);
  const rawTitle = nonempty(ch.title, `第 ${order} 章题`, 160).trim();
  const title = inheritChapterNumbering(existingTitles, order, rawTitle);
  const phaseLabel = typeof ch.phaseLabel === "string" && ch.phaseLabel.trim().length > 0
    ? ch.phaseLabel.trim().slice(0, 120)
    : (fallbackPhaseLabel ?? (order <= 3 ? `黄金第${order}章` : `首卷推进 · 第${order}章`));
  const corePayoff = nonempty(ch.corePayoff, `第 ${order} 章核心爽点`, 1_000).trim();
  const endingHook = nonempty(ch.endingHook, `第 ${order} 章末钩子`, 1_000).trim();
  const rawTarget = typeof ch.targetChars === "number" && Number.isFinite(ch.targetChars)
    ? Math.round(ch.targetChars)
    : 3000;
  const targetChars = Math.max(2000, Math.min(5000, rawTarget));
  const beats = normalizeBeats(ch.beats, order, targetChars);
  const payoffArchetype = typeof ch.payoffArchetype === "string" && ch.payoffArchetype.trim().length > 0
    ? ch.payoffArchetype.trim().slice(0, 120)
    : undefined;
  const arena = typeof ch.arena === "string" && ch.arena.trim().length > 0
    ? ch.arena.trim().slice(0, 120)
    : undefined;
  return {
    order,
    title,
    phaseLabel,
    corePayoff,
    endingHook,
    targetChars,
    beats,
    ...(preserve?.chapterId === undefined ? {} : { chapterId: preserve.chapterId }),
    status: preserve?.status ?? "planned",
    ...(payoffArchetype === undefined ? {} : { payoffArchetype }),
    ...(arena === undefined ? {} : { arena }),
    ...(preserve?.authorNote === undefined ? {} : { authorNote: preserve.authorNote }),
  };
}

/** 清理单个起草阶段输出中的围栏、意外章头 JSON、残余 [[章末]]、幕次标签与裸 Markdown 星号。 */
export function cleanProseChunk(raw: string): string {
  let out = raw.replace(/\r\n|[\r\u2028\u2029]/gu, "\n");
  out = stripCodeFence(out);
  // 剥离模型偶发输出的首行 {"kind":"chapter",...}
  out = out.replace(/^\s*\{\s*"kind"\s*:\s*"chapter"[\s\S]*?\}\s*(?:\n+|$)/u, "");
  // 剥离残留 [[章末]] 标记
  out = out.replace(/\n?\[\[章末\]\]\s*/gu, "\n");
  // 剥离模型偶发输出的开篇/段间 Markdown 标题、幕次分隔线，并净化公开正文行内的裸 Markdown **加粗** 语法
  const lines = out
    .split("\n")
    .filter((line) => {
      const trimmed = line.trim();
      if (!trimmed) return true;
      if (/^#{1,4}\s+/u.test(trimmed)) return false;
      if (/^(?:---+|===+|\*\*\*+)$/u.test(trimmed)) return false;
      if (/^(?:【|\[)?(?:第[一二三四1234]幕|起|承|转|合|上半场|下半场|补写|续写)(?:[：:·\s—\-].{0,40})?(?:】|\])?$/u.test(trimmed)) {
        return false;
      }
      // 剥离模型偶发附带的自评/审校/节拍说明段落（如【初评：……】、【本阶段小结：……】），保留正常系统面板【倒计时...】
      if (/^(?:【|\[)(?:初评|自评|自检|审校|节拍核对|本阶段小结|本阶段说明|创作备注|导演备注|备注|注)[：:][\s\S]*(?:】|\])$/u.test(trimmed)) {
        return false;
      }
      // 任意行位置都过滤独立衔接/舞台元备注（如（接续上半场）、（接上文）、（尾段重铸）等）
      if (
        /^[（(【\[](?:接续?[上前]半场|接上文|续写(?:部分|下半场)?|上半场(?:完|结束)?|下半场(?:开始|接续)?|未完待续|本章完|钩子重铸|尾段重铸|结尾重铸|加爽强化)[^）)】\]]{0,24}[）)】\]]$/u.test(
          trimmed,
        )
      ) {
        return false;
      }
      return true;
    })
    .map((line) => {
      // 保留 %% 私密批注行原样不改动
      if (/^[^\S\n]*%%/u.test(line)) return line;
      let cleanedLine = line.replace(
        /^[^\S\n]*[（(【\[](?:接续?[上前]半场|接上文|下半场|续写部分)[）)】\]]\s*/u,
        "",
      );
      if (!/[（(]/u.test(cleanedLine) && /[）)]\s*$/u.test(cleanedLine)) {
        cleanedLine = cleanedLine.replace(/[）)]+\s*$/u, "");
      }
      const formatBoldInner = (inner: string): string => {
        const cleaned = inner.trim();
        if (!cleaned) return "";
        if (cleaned.startsWith("【") && cleaned.endsWith("】")) return cleaned;
        if (/[｜|]|倒计时|系统提示|紧急插播|面板/u.test(cleaned)) return `【${cleaned}】`;
        return cleaned;
      };
      return cleanedLine
        .replace(/\*\*([^*\n]{1,200})\*\*/gu, (_m, inner: string) => formatBoldInner(inner))
        .replace(/__([^_\n]{1,200})__/gu, (_m, inner: string) => formatBoldInner(inner));
    });
  return lines.join("\n").replace(/\n{3,}/gu, "\n\n").trim();
}

/** 尾段重铸（自动回炉 / 换更炸钩子）安全拼接：防止模型回抄整章或前文锚点导致字数翻倍与场景重演。 */
export function stitchTailReplacement(prefix: string, rawTail: string, fullOriginal: string): string {
  const cleanedTail = cleanProseChunk(rawTail);
  if (!cleanedTail) return cleanProseChunk(fullOriginal);
  if (!prefix) return cleanedTail;

  const cleanOriginal = cleanProseChunk(fullOriginal);
  const headAnchor = cleanOriginal.slice(0, 18).trim();
  if (
    headAnchor.length >= 16 &&
    cleanedTail.startsWith(headAnchor) &&
    cleanedTail.length >= Math.floor(cleanOriginal.length * 0.72)
  ) {
    return cleanedTail;
  }

  const cleanPrefix = cleanProseChunk(prefix);
  const firstPara = cleanedTail.split(/\n+/u).map((p) => p.trim()).find(Boolean) ?? "";
  const firstClauseMatch = /^[^，,。！？!?\n]{14,48}/u.exec(firstPara);
  const firstAnchor = firstClauseMatch?.[0]?.trim() ?? (firstPara.length >= 14 ? firstPara.slice(0, 24) : "");
  if (firstAnchor.length >= 14) {
    const windowStart = Math.max(0, cleanPrefix.length - 520);
    const windowSlice = cleanPrefix.slice(windowStart);
    const hitInWindow = windowSlice.lastIndexOf(firstAnchor);
    if (hitInWindow >= 0) {
      const cutAt = windowStart + hitInWindow;
      // 防止短锚点误命中前半段导致把长前文截断大半。
      if (cutAt < Math.floor(cleanPrefix.length * 0.5) && cleanedTail.length < Math.floor(cleanOriginal.length * 0.72)) {
        return stitchProsePasses(cleanPrefix, cleanedTail);
      }
      const truncatedPrefix = cleanPrefix.slice(0, cutAt).trimEnd();
      return truncatedPrefix ? stitchProsePasses(truncatedPrefix, cleanedTail) : cleanedTail;
    }
  }
  return stitchProsePasses(cleanPrefix, cleanedTail);
}

/** 提取 prefix 最后 2 段（最多约 420 字）作为尾段钩子重铸的紧凑只读衔接锚点。 */
function compactPrefixAnchor(prefix: string, maxChars = 420): string {
  const paras = prefix.split(/\n+/u).map((p) => p.trim()).filter(Boolean);
  if (paras.length === 0) return "";
  const tailTwo = paras.slice(-2).join("\n\n");
  return tailTwo.length <= maxChars ? tailTwo : tailTwo.slice(-maxChars).trimStart();
}

/** 无缝拼接两个起草阶段的正文，消除接缝处重复首句、代码块围栏与残余标记。 */
export function stitchProsePasses(prev: string, next: string): string {
  const left = cleanProseChunk(prev);
  let right = cleanProseChunk(next);
  if (!left) return right;
  if (!right) return left;

  // 1. 若后段以与前段最后一段相同的文字开头，直接剥除重复首段。
  const leftParagraphs = left.split(/\n+/u).map((p) => p.trim()).filter(Boolean);
  const lastParagraph = leftParagraphs[leftParagraphs.length - 1] ?? "";
  if (lastParagraph.length >= 6 && right.startsWith(lastParagraph)) {
    right = right.slice(lastParagraph.length).trimStart();
  }

  // 2. 若后段以与前段最后一句相同的文字开头，剥除重复首句。
  if (right.length > 0 && lastParagraph.length >= 6) {
    const sentenceMatches = [...lastParagraph.matchAll(/[^。！？!?]+[。！？!?][”’」』]?/gu)];
    const lastSentence = sentenceMatches[sentenceMatches.length - 1]?.[0]?.trim() ?? lastParagraph;
    if (lastSentence.length >= 6 && right.startsWith(lastSentence)) {
      right = right.slice(lastSentence.length).trimStart();
    }
  }

  // 3. 通用尾首重叠检测（10..160 码元），彻底消除接缝回抄。
  if (right.length > 0) {
    const maxOverlap = Math.min(160, left.length, right.length);
    for (let len = maxOverlap; len >= 10; len -= 1) {
      if (left.endsWith(right.slice(0, len))) {
        right = right.slice(len).trimStart();
        break;
      }
    }
  }

  // 4. 消除接缝后 1～2 段中与前段末尾 2 段完全相同的重复提示/弹窗段落（如重复输出的【热搜/系统框】）。
  if (right.length > 0 && leftParagraphs.length > 0) {
    const recentLeftSet = new Set(
      leftParagraphs.slice(-2).filter((p) => p.length >= 12),
    );
    if (recentLeftSet.size > 0) {
      const rightParas = right.split(/\n+/u).map((p) => p.trim()).filter(Boolean);
      const dedupedRight = rightParas.filter((p, idx) => !(idx < 2 && recentLeftSet.has(p)));
      right = dedupedRight.join("\n\n");
    }
  }

  if (!right) return left;
  return `${left}\n\n${right}`;
}

/** 构造面向商业网文的反文艺腔强网感声线提示词。 */
export function buildWebNovelVoicePrompt(
  channel: WebNovelChannel,
  referenceDna: HitNovelDna | undefined,
  targetChars: number,
  stageDirective?: string,
): string {
  const preset = getWebNovelChannelPreset(channel);
  const mergedBans = [
    ...new Set([
      ...CORE_ANTI_LITERARY_BANS,
      ...preset.antiLiteraryBans,
      ...(referenceDna?.antiLiteraryBans ?? []),
    ]),
  ];

  const roleLine = stageDirective?.trim()
    ? `你是一位深耕番茄小说与起点中文网十年的白金级商业网文主笔，正在按「${preset.label}」赛道标准执行分段创作任务：${stageDirective.trim()}。`
    : `你是一位深耕番茄小说与起点中文网十年的白金级商业网文主笔，正在按「${preset.label}」赛道标准撰写一章约 ${targetChars} 字的高追读商业网文大章。`;

  const lines: string[] = [
    roleLine,
    "",
    "【商业网文铁律】",
    `1. 0 帧冲突直入：${preset.openingRule}前 80 字严禁静态景物描写、天气/煤油灯/盐粒散文开场或世界观百科说明书，必须以当场动作、冲突、异常细节或带锋芒的对白直接切入现场。`,
    `2. 手机网文短段落与快节奏：${preset.rhythmRule}每段控制在 1～3 句话，善用短句、强动词与接地气口语对话交锋，禁止大段抒情散文或书面腔心理总结。`,
    "3. 主角爽感视角：允许并鼓励主角在交锋间隙有干脆利落的短促内心吐槽、利益秒算与局势判断，拒绝圣母窝囊或冗长说教。",
    `4. 压拉爽打脸节奏：${preset.payoffRule}反派施压必须狠辣具体（筹码、羞辱、规则卡脖子或时间倒计时）；主角亮牌反制时，写透反派吃瘪失态与在场旁人的直观震动反馈。`,
    `5. 反文艺腔与感官复读禁词：严禁出现以下油腻或文艺腔套话——「${mergedBans.join("」「")}」。`,
    "6. 纯净输出规范：全程使用规范简体中文与中文全角标点（，。！？：“”），除确有外文专名外严禁夹杂英文单词；严禁使用 **加粗**、*斜体*、--- 分隔线等任何 Markdown 符号（系统面板、倒计时、播报或字条提示统一用中文方括号【……】或引号「……」呈现）；直接输出小说正文段落，严禁输出章题、Markdown 标题、分幕小标题（如【第一幕】）、提纲说明、代码块围栏或 [[章末]] 标记。",
  ];

  if (referenceDna !== undefined) {
    lines.push(
      "",
      `【对标爆款拆书基因（来源：${referenceDna.sourceTitle}；只借节奏骨架与信息释放顺序，人物情节 100% 原创）】`,
      `- 开篇公式：${referenceDna.openingFormula}`,
      `- 句式节奏：${referenceDna.sentenceRhythm}`,
      `- 爽点排布：${referenceDna.payoffCadence}`,
      `- 断章钩子：${referenceDna.hookPattern}`,
    );
  }

  return lines.join("\n");
}

/** 1. 爆款样章拆书：提炼结构与网感公式，并彻底脱敏原样章专名防抄袭。 */
export async function deconstructHitSample(
  session: StudioSession,
  input: {
    readonly sampleText: string;
    readonly sampleTitle?: string;
    readonly profileId: string;
  },
): Promise<HitNovelDna> {
  const sampleText = stripPrivateNoteLines(nonempty(input.sampleText, "爆款样章", 32_000));
  const wordCount = countWebNovelWords(sampleText);
  if (wordCount < 200 || wordCount > 16_000) {
    throw new StudioError("INVALID_STUDIO_REQUEST", "爆款样章有效字数需在 200 至 16,000 字之间。");
  }
  const profile = await session.resolveDirectorProfile(input.profileId);

  const system = [
    "你是拥有十年番茄小说与起点中文网爆款拆书经验的首席主编。",
    "任务：从作者提供的爆款参考样章中，只提取可复用的商业网文结构公式、句式节奏、爽点排布与断章钩子规律，严禁照抄原情节，并完整列出样章中出现的所有人名、地名、组织、功法/外挂/器物专名以便脱敏。",
    "只输出严格 JSON 对象，不要附加任何解释或 Markdown 废话；JSON 字符串内部如需引号请用中文「」或“”，勿用未转义英文 \"：",
    '{"openingFormula":"开篇前300字的0帧入局公式与冲突抛出方式（80～260字，不含原样章专名）","sentenceRhythm":"段落长短、对白密度、主角吐槽与动词节奏特点（80～260字）","payoffCadence":"压抑铺垫→信息差拉扯→亮牌打脸与旁人反馈的爽点节奏规律（80～260字）","hookPattern":"章末悬念/断章钩子类型与切刀位置规律（80～240字）","antiLiteraryBans":["应规避的慢热或文艺腔词句，3至10条"],"sampleProperNouns":["样章中出现的所有人名、姓氏称呼、地名、公司/宗门名、系统/外挂/器物专名"]}',
  ].join("\n");

  const sourceTitle = (stripPrivateNoteLines(input.sampleTitle ?? "").trim() || "爆款参考样章").slice(0, 120);
  const prompt = `【样章标题】\n${sourceTitle}\n\n【爆款参考样章正文】\n${sampleText.trim()}`;

  const raw = await streamCloudText({
    profile,
    system,
    prompt,
    signal: session.directorSignal,
  });

  const data = parseDirectorJson(raw, "爆款拆书基因");
  const sampleProperNouns = normalizeStringList(data.sampleProperNouns, 64, 60);
  const openingFormula = scrubSampleProperNouns(nonempty(data.openingFormula, "开篇公式", 1_400).trim(), sampleProperNouns);
  const sentenceRhythm = scrubSampleProperNouns(nonempty(data.sentenceRhythm, "句式节奏", 1_400).trim(), sampleProperNouns);
  const payoffCadence = scrubSampleProperNouns(nonempty(data.payoffCadence, "爽点节奏", 1_400).trim(), sampleProperNouns);
  const hookPattern = scrubSampleProperNouns(nonempty(data.hookPattern, "断章钩子规律", 1_400).trim(), sampleProperNouns);
  const rawBans = normalizeStringList(data.antiLiteraryBans, 24, 80)
    .map((item) => scrubSampleProperNouns(item, sampleProperNouns))
    .filter((item) => item.length > 0 && !item.includes("【某角色/专名】"));

  return {
    sourceTitle,
    openingFormula,
    sentenceRhythm,
    payoffCadence,
    hookPattern,
    antiLiteraryBans: rawBans.length > 0 ? rawBans : CORE_ANTI_LITERARY_BANS.slice(0, 6),
    extractedAt: Date.now(),
  };
}

/** 2. 一句话脑洞生成 6 章黄金三章 + 首卷推进立项活蓝图，并持久化落盘。 */
export async function generateStoryBlueprint(
  session: StudioSession,
  input: {
    readonly idea: string;
    readonly channel: WebNovelChannel;
    readonly referenceDna?: HitNovelDna;
    readonly profileId: string;
  },
): Promise<StoryDirectorBlueprint> {
  const idea = nonempty(stripPrivateNoteLines(input.idea), "核心脑洞", 4_000).trim();
  const profile = await session.resolveDirectorProfile(input.profileId);
  const preset = getWebNovelChannelPreset(input.channel);
  const listing = session.repo.list();
  const existingTitles = listing.chapters.map((c) => c.title);

  const dnaBlock = input.referenceDna === undefined
    ? ""
    : [
        "",
        `【已导入的对标爆款拆书基因（来源：${input.referenceDna.sourceTitle}）】`,
        `- 开篇公式：${input.referenceDna.openingFormula}`,
        `- 句式节奏：${input.referenceDna.sentenceRhythm}`,
        `- 爽点排布：${input.referenceDna.payoffCadence}`,
        `- 钩子规律：${input.referenceDna.hookPattern}`,
      ].join("\n");

  const system = [
    "你是拥有十年番茄小说与起点中文网操盘经验的白金主编兼商业网文总导演。",
    `当前赛道：${preset.label}（${preset.badge}）`,
    `赛道核心卖点：${preset.tagline}`,
    `开篇法则：${preset.openingRule}`,
    `节奏法则：${preset.rhythmRule}`,
    `爽点法则：${preset.payoffRule}`,
    dnaBlock,
    "",
    "请根据作者的一句话脑洞，规划一份可直接投入连载的高留存商业网文立项蓝图：",
    "1. suggestedTitle：6～18 字高点击网文书名，抓人眼球、有反差感；",
    "2. commercialSynopsis：100～200 字番茄/起点高点击商业简介，包含主角困境反差、核心外挂/底牌、核心爽点与追读悬念；",
    "3. titleCandidates：必须给出 4 套不同商业卖点切角的高点击备选书名+黄金前三行简介（每条简介 70～150 字，分别覆盖反差悬念流/打脸爽感流/身份揭秘流/倒计时危机流），第 1 套与 suggestedTitle/commercialSynopsis 保持一致；",
    "4. volumeArc：规划首卷 3 个递进大阶段弧光——阶段1「立威破局」→阶段2「势力反扑」→阶段3「卷末清算与换地图」，每阶段明确 stageName、chapterRange（如第1-10章）、mapArena（主舞台升级）、bossTarget（阶段压迫核心对手）与 escalationGoal（升级回报目标）；",
    "5. coreSellingPoint：一句话提炼全书核心爽感卖点；",
    "6. goldenFinger：清晰写出主角外挂/系统/规则/信息差或核心逆袭杠杆（无超自然外挂则写清核心破局优势）；",
    "7. entities：3～5 个核心角色/反派/关键配角/器物或规则，明确 roleLabel（如「腹黑逆袭主角」「前期压迫反派」「关键金手指」）、publicSummary（开篇明牌信息）、可选 secretTrumpCard（后期反转暗线底牌，切勿过早泄底）、可选 voiceCatchphrase（标志性口头禅/说话习惯）；",
    "8. plannedChapters：必须恰好规划 6 章！第 1～3 章为「黄金第1/2/3章」（第1章0帧冲突+外挂/反差起爆，第2章小试牛刀+打脸铺垫，第3章首轮当众高潮大爽+引出大地图），第 4～6 章为「首卷强推进」。每章必须包含 order(1..6)、title（不含第X章前缀的短章题）、phaseLabel、arena（本章核心舞台/场地）、payoffArchetype（本章爽点套路标签，相邻章不得重复套路与场地）、corePayoff、endingHook（严禁入睡散场/写景平收）、targetChars(3000)，以及恰好 4 幕 beats（依次为 phase: \"起\"、\"承\"、\"转\"、\"合\"，每幕有 title、35～75 字精炼核心动作节点 actionSummary、targetChars，四幕字数合计约 3000）。严格遵守单章时间窗纪律：每章 4 幕必须在同一连续现场或当日时间窗内按严格单向、互不重叠的动作节点推进（起=0帧入局、承=施压逼至临界点且尚未亮牌、转=主角当场亮牌反制打脸、合=余波震动与章末钩子），严禁前后两幕动作重复，也严禁在前章跨越数日提前消费后续章节的大事件（如第3章的宴会/拍卖会绝不可在第1章提前开场）。",
    "只输出严格 JSON 对象，不要附加任何说明；JSON 字符串内部如需引号请用中文「」或“”，勿用未转义英文 \"：",
    '{"suggestedTitle":"...","commercialSynopsis":"...","coreSellingPoint":"...","goldenFinger":"...","titleCandidates":[{"title":"...","angleLabel":"反差悬念流","synopsis":"..."}],"volumeArc":[{"stageName":"立威破局","chapterRange":"第1-10章","mapArena":"...","bossTarget":"...","escalationGoal":"..."},{"stageName":"势力反扑","chapterRange":"第11-25章","mapArena":"...","bossTarget":"...","escalationGoal":"..."},{"stageName":"卷末清算与换地图","chapterRange":"第26-40章","mapArena":"...","bossTarget":"...","escalationGoal":"..."}],"entities":[{"name":"...","kind":"character|item|organization|rule|place","roleLabel":"...","publicSummary":"...","secretTrumpCard":"可选暗线底牌","voiceCatchphrase":"可选口头禅"}],"plannedChapters":[{"order":1,"title":"短章题","phaseLabel":"黄金第1章 · 0帧起爆","arena":"核心场地","payoffArchetype":"爽点套路标签","corePayoff":"...","endingHook":"...","targetChars":3000,"beats":[{"phase":"起","title":"...","actionSummary":"...","targetChars":700},{"phase":"承","title":"...","actionSummary":"...","targetChars":750},{"phase":"转","title":"...","actionSummary":"...","targetChars":800},{"phase":"合","title":"...","actionSummary":"...","targetChars":750}]}]}',
  ].join("\n");

  let data: Record<string, unknown> | null = null;
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const activeProfile = attempt === 0 ? profile : await session.resolveDirectorProfile(input.profileId);
    const raw = await streamCloudText({
      profile: activeProfile,
      system,
      prompt:
        attempt === 0
          ? `【作者的一句话脑洞】\n${idea}`
          : `【作者的一句话脑洞】\n${idea}\n\n【重要格式纠偏】上一次输出未能解析为完整 JSON。请精简每条简介与 actionSummary 字数，确保一次性完整闭合整个 JSON 对象，严禁在字符串中使用未转义英文双引号。`,
      signal: session.directorSignal,
      beforeSend: () => session.assertDirectorProfileActive(input.profileId),
    });
    try {
      data = parseDirectorJson(raw, "总导演立项蓝图");
      break;
    } catch (error) {
      const canRetry =
        attempt === 0 &&
        !session.directorSignal?.aborted &&
        error instanceof StudioError &&
        error.code === "INVALID_MODEL_OUTPUT";
      if (!canRetry) throw error;
    }
  }
  if (data === null) {
    throw new StudioError("INVALID_MODEL_OUTPUT", "总导演立项蓝图未按严格 JSON 格式返回，请重试。");
  }
  const suggestedTitle = nonempty(data.suggestedTitle, "推荐书名", 160).trim();
  const commercialSynopsis = nonempty(data.commercialSynopsis, "商业简介", 2_500).trim();
  const coreSellingPoint = nonempty(data.coreSellingPoint, "核心卖点", 1_000).trim();
  const goldenFinger = typeof data.goldenFinger === "string" ? data.goldenFinger.trim().slice(0, 1_000) : "";

  const entities = items<BlueprintEntitySeed>(data.entities, "核心角色与设定", 12, (rawEntity) => {
    const entity = record(rawEntity, "核心角色/要素");
    const name = nonempty(entity.name, "名称", 120).trim();
    const kind = normalizeEntityKind(entity.kind);
    const roleLabel = nonempty(entity.roleLabel, "定位标签", 120).trim();
    const publicSummary = nonempty(entity.publicSummary, "明牌简介", 1_200).trim();
    const secretTrumpCard = typeof entity.secretTrumpCard === "string" && entity.secretTrumpCard.trim().length > 0
      ? entity.secretTrumpCard.trim().slice(0, 1_200)
      : undefined;
    const voiceCatchphrase = typeof entity.voiceCatchphrase === "string" && entity.voiceCatchphrase.trim().length > 0
      ? entity.voiceCatchphrase.trim().slice(0, 400)
      : undefined;
    return {
      name,
      kind,
      roleLabel,
      publicSummary,
      ...(secretTrumpCard === undefined ? {} : { secretTrumpCard }),
      ...(voiceCatchphrase === undefined ? {} : { voiceCatchphrase }),
    };
  });
  if (entities.length === 0) {
    throw new StudioError("INVALID_MODEL_OUTPUT", "总导演蓝图缺少核心角色与要素设定，请重试。");
  }

  if (!Array.isArray(data.plannedChapters) || data.plannedChapters.length < 3) {
    throw new StudioError("INVALID_MODEL_OUTPUT", "总导演蓝图至少需规划完整的前期章节，请重试。");
  }
  const plannedChapters = data.plannedChapters
    .slice(0, 6)
    .map((rawCh, index) => normalizeChapterPlan(rawCh, index + 1, existingTitles));
  const volumeArc = normalizeVolumeArc(data.volumeArc);
  const titleCandidates = normalizeTitleCandidates(data.titleCandidates, suggestedTitle, commercialSynopsis);

  const blueprint: StoryDirectorBlueprint = {
    version: 1,
    channel: input.channel,
    rawIdea: idea,
    suggestedTitle,
    commercialSynopsis,
    coreSellingPoint,
    goldenFinger,
    ...(input.referenceDna === undefined ? {} : { referenceDna: input.referenceDna }),
    entities,
    plannedChapters,
    autoMemoryEnabled: true,
    updatedAt: Date.now(),
    ...(volumeArc === undefined ? {} : { volumeArc }),
    ...(titleCandidates === undefined ? {} : { titleCandidates }),
  };

  if (session.isClosed()) {
    throw new StudioError("WORKSPACE_CLOSED", "创作会话已断开。");
  }
  // 若当前书库已存在已绑定或已写章节的正式蓝图，试生成新立项仅作为未确认预览返回，绝不提前覆盖磁盘原章纲。
  const existingBp = session.store.getBlueprint();
  const hasBoundWork =
    existingBp !== null &&
    existingBp.plannedChapters.some((ch) => ch.chapterId !== undefined || ch.status === "drafted");
  if (hasBoundWork) {
    return existingBp.modelRouting !== undefined && blueprint.modelRouting === undefined
      ? { ...blueprint, modelRouting: existingBp.modelRouting }
      : blueprint;
  }
  return session.store.saveBlueprint(blueprint) ?? blueprint;
}

function formatVolumeArcLines(volumeArc: readonly VolumeArcStage[] | undefined): string {
  if (!volumeArc || volumeArc.length === 0) return "";
  return volumeArc
    .map((stage, idx) => `${idx + 1}. 【${stage.stageName}】（${stage.chapterRange}）｜舞台：${stage.mapArena}｜对手/目标：${stage.bossTarget}｜升级回报：${stage.escalationGoal}`)
    .join("\n");
}

function buildBoundedPlanSummaryLines(blueprint: StoryDirectorBlueprint, focusOrder: number): readonly string[] {
  const byOrder = new Map<number, ChapterBeatPlan>();
  for (const ch of blueprint.plannedChapters.slice(0, 3)) byOrder.set(ch.order, ch);
  for (const ch of blueprint.plannedChapters.slice(-8)) byOrder.set(ch.order, ch);
  for (const ch of blueprint.plannedChapters) {
    if (Math.abs(ch.order - focusOrder) <= 1) byOrder.set(ch.order, ch);
  }
  const ordered = [...byOrder.values()].sort((a, b) => a.order - b.order);
  return ordered.map((ch) => {
    const tags = [ch.arena ? `场地：${ch.arena}` : "", ch.payoffArchetype ? `套路：${ch.payoffArchetype}` : ""]
      .filter(Boolean)
      .join("｜");
    return `- 第${ch.order}章《${ch.title}》（${ch.phaseLabel}${tags ? ` · ${tags}` : ""}）｜爽点：${ch.corePayoff}｜钩子：${ch.endingHook}`;
  });
}

function buildRecentPayoffDedupBlock(plannedChapters: readonly ChapterBeatPlan[], beforeOrder: number): string {
  const recent = plannedChapters
    .filter((ch) => ch.order < beforeOrder)
    .sort((a, b) => a.order - b.order)
    .slice(-5);
  if (recent.length === 0) return "";
  const lines = recent.map(
    (ch) =>
      `- 第${ch.order}章《${ch.title}》｜套路：${ch.payoffArchetype ?? "未标注"}｜场地：${ch.arena ?? "未标注"}｜爽点摘要：${ch.corePayoff.slice(0, 64)}`,
  );
  return [
    "【近 5 章已用爽点套路与场地排重表（严禁原地踏步重复相同爽点套路或死磕同一场地！必须更换新舞台、新对手层级或新爽感切角）】",
    ...lines,
  ].join("\n");
}

/** 3. 重排单章四幕节拍，或当 order > 既有章数时自动顺延续排 3 章并落盘。 */
export async function regenerateChapterBeats(
  session: StudioSession,
  input: {
    readonly order: number;
    readonly twistHint?: string;
    readonly profileId: string;
  },
): Promise<StoryDirectorBlueprint> {
  const blueprint = session.store.getBlueprint();
  if (blueprint === null) {
    throw new StudioError("NEEDS_REVIEW", "请先生成总导演立项蓝图。");
  }
  const profile = await session.resolveDirectorProfile(input.profileId);
  const preset = getWebNovelChannelPreset(blueprint.channel);
  const listing = session.repo.list();
  const existingTitles = listing.chapters.map((c) => c.title);
  const seals = session.listChapterSeals();

  const listingChapterIds = new Set(listing.chapters.map((c) => c.id));
  const sealSummaryLines = seals
    .filter((seal) => {
      if (!listingChapterIds.has(seal.chapterId)) return false;
      try {
        return seal.fileHashHex === chapterDocument(session.repo, seal.chapterId).fileHashHex;
      } catch {
        return false;
      }
    })
    .slice(-6)
    .map((seal) => {
      const parts = [`《${seal.chapterTitle}》：${seal.oneLiner}`];
      if (seal.chapterEndState?.trim()) parts.push(`章末定格：${seal.chapterEndState.trim()}`);
      if (seal.activeCharacters.length > 0) parts.push(`出场：${seal.activeCharacters.join("、")}`);
      return `- ${parts.join("；")}`;
    });

  const existingChapterList = listing.chapters.slice(-8).map((ch, idx) => `${idx + 1}. 《${ch.title}》`);
  const existingPlanSummary = buildBoundedPlanSummaryLines(blueprint, input.order);
  const volumeArcText = formatVolumeArcLines(blueprint.volumeArc);
  const dedupBlock = buildRecentPayoffDedupBlock(blueprint.plannedChapters, input.order);
  const existingTarget = blueprint.plannedChapters.find((c) => c.order === input.order);
  const maxOrder = blueprint.plannedChapters.reduce((m, c) => Math.max(m, c.order), 0);
  const isExtending = existingTarget === undefined && input.order > maxOrder;
  const rawTwistHint = input.twistHint ? stripPrivateNoteLines(input.twistHint).trim() : "";
  const twistBlock = rawTwistHint ? `\n【作者定向改写/反转指令】\n${rawTwistHint}` : "";

  // 收集本机未向读者揭示的秘密（readerFrom === null、批注、伏笔）以及绑定章受限视角不可见事实，防止重排外泄底牌。
  const allChapters = listing.chapters.map((c) => chapterDocument(session.repo, c.id));
  const allEntities: BookEntityDocument[] = listing.entities.map((entry) => {
    const doc = session.repo.read({ id: entry.id });
    if (doc.kind !== "entity") throw new StudioError("TARGET_CHANGED", "设定在取材时已发生变化，请刷新目录。");
    return doc;
  });
  const unrevealedSecrets: string[] = [...foreshadowNotes(listing)];
  for (const ch of allChapters) {
    if (ch.note?.trim()) unrevealedSecrets.push(ch.note.trim());
    for (const { fromU16, toU16 } of privateNoteRanges(ch.body)) {
      const note = ch.body.slice(fromU16, toU16).replace(/^[^\S\r\n\u2028\u2029]*%%/u, "").trim();
      if (note) unrevealedSecrets.push(note);
    }
  }
  for (const entity of allEntities) {
    for (const fact of entity.facts) {
      if (fact.readerFrom === null) unrevealedSecrets.push(fact.text);
    }
  }
  let targetRestrictedPov = false;
  let targetPublicTerms = new Set<string>();
  const restrictedSecrets: string[] = [...unrevealedSecrets];
  if (!isExtending && existingTarget?.chapterId && listingChapterIds.has(existingTarget.chapterId)) {
    const boundDoc = chapterDocument(session.repo, existingTarget.chapterId);
    const boundView = viewAt(
      {
        volumes: listing.book.volumes,
        chapters: allChapters,
        entities: allEntities,
        diagnostics: listing.diagnostics,
        privateNotes: [...foreshadowNotes(listing)],
      },
      { kind: "position", chapterId: boundDoc.id, offsetU16: 0 },
    );
    const effectiveBoundPov = boundView.kind === "ready" ? boundView.pov : boundDoc.pov;
    targetRestrictedPov = effectiveBoundPov !== null && effectiveBoundPov.mode !== "omniscient";
    if (boundView.kind === "ready") targetPublicTerms = new Set(boundView.publicTerms);
    const visibleKeys = new Set(
      boundView.kind === "ready" ? boundView.facts.map((item) => `${item.entityId}:${item.fact.id}`) : [],
    );
    for (const entity of allEntities) {
      for (const fact of entity.facts) {
        if (boundView.kind !== "ready" || !visibleKeys.has(`${entity.id}:${fact.id}`)) {
          restrictedSecrets.push(fact.text);
        }
      }
    }
  }

  const entityLines = blueprint.entities.map((e) => {
    const safePublic =
      targetRestrictedPov && touchesSecretText(e.publicSummary, restrictedSecrets, targetPublicTerms)
        ? `${e.name}（${e.roleLabel}）`
        : `${e.name}（${e.roleLabel}）：${stripPrivateNoteLines(e.publicSummary).trim()}`;
    const rawSecret = e.secretTrumpCard ? stripPrivateNoteLines(e.secretTrumpCard).trim() : "";
    const allowSecretMemo =
      !targetRestrictedPov &&
      rawSecret.length > 0 &&
      !touchesSecretText(rawSecret, unrevealedSecrets, targetPublicTerms);
    return `- ${safePublic}${allowSecretMemo ? `（【暗线伏笔备忘，勿直接提前泄底】：${rawSecret}）` : ""}`;
  });

  if (!isExtending) {
    if (existingTarget === undefined) {
      throw new StudioError("INVALID_STUDIO_REQUEST", `蓝图中不存在第 ${input.order} 章计划，无法单独重排。`);
    }
    const system = [
      `你是「${preset.label}」赛道的商业网文总导演。`,
      `请根据现有蓝图、卷级弧光、已写章节进展与作者的改写指令，重新编排第 ${input.order} 章的标题、舞台场地(arena)、爽点套路标签(payoffArchetype)、核心爽点、章末钩子与 4 幕节拍（起/承/转/合），保持与前后章节严丝合缝衔接且爽感更炸；必须避开近 5 章已用套路与场地；4 幕必须在本章单一连续时间窗内单向递进、互不重叠（起=0帧入局，承=施压至临界点未亮牌，转=当场亮牌反制，合=震动余波与强钩子），严禁提前抢写后续章节的大事件。`,
      "只输出严格 JSON 对象，不要附加说明；JSON 字符串内部如需引号请用中文「」或“”：",
      `{"order":${input.order},"title":"不含第X章前缀的短章题","phaseLabel":"${existingTarget.phaseLabel}","arena":"新主舞台/场地","payoffArchetype":"全新爽点套路标签","corePayoff":"...","endingHook":"...","targetChars":${existingTarget.targetChars},"beats":[{"phase":"起","title":"...","actionSummary":"...","targetChars":700},{"phase":"承","title":"...","actionSummary":"...","targetChars":750},{"phase":"转","title":"...","actionSummary":"...","targetChars":800},{"phase":"合","title":"...","actionSummary":"...","targetChars":750}]}`,
    ].join("\n");

    const prompt = [
      `【书名与核心卖点】\n《${blueprint.suggestedTitle}》｜卖点：${blueprint.coreSellingPoint}｜金手指：${blueprint.goldenFinger}`,
      volumeArcText ? `【全卷大弧光阶梯】\n${volumeArcText}` : "",
      `【核心角色与设定】\n${entityLines.join("\n")}`,
      `【既有章纲（黄金前3章 + 最近8章窗口）】\n${existingPlanSummary.join("\n")}`,
      dedupBlock,
      existingChapterList.length > 0 ? `【当前书库已落盘章节】\n${existingChapterList.join("\n")}` : "",
      sealSummaryLines.length > 0 ? `【最新封章记忆】\n${sealSummaryLines.join("\n")}` : "",
      `【待重排章节当前规划】\n第${existingTarget.order}章《${existingTarget.title}》｜原爽点：${existingTarget.corePayoff}｜原钩子：${existingTarget.endingHook}`,
      twistBlock,
    ].filter(Boolean).join("\n\n");

    const raw = await streamCloudText({
      profile,
      system,
      prompt,
      signal: session.directorSignal,
    });
    const parsed = parseDirectorJson(raw, `第 ${input.order} 章重排节拍`);
    const updatedChapter = normalizeChapterPlan(parsed, input.order, existingTitles, existingTarget.phaseLabel, {
      chapterId: existingTarget.chapterId,
      status: existingTarget.status,
      authorNote: existingTarget.authorNote,
    });
    if (session.isClosed()) throw new StudioError("WORKSPACE_CLOSED", "创作会话已断开。");
    const latestBp = session.store.getBlueprint() ?? blueprint;
    const latestExisting = latestBp.plannedChapters.find((item) => item.order === input.order);
    const mergedUpdated: ChapterBeatPlan = latestExisting
      ? {
          ...updatedChapter,
          ...(latestExisting.chapterId !== undefined ? { chapterId: latestExisting.chapterId } : {}),
          status: latestExisting.status,
          ...(latestExisting.authorNote !== undefined ? { authorNote: latestExisting.authorNote } : {}),
        }
      : updatedChapter;
    const plannedChapters = latestBp.plannedChapters.map((item) =>
      item.order === input.order ? mergedUpdated : item,
    );
    const nextBlueprint: StoryDirectorBlueprint = {
      ...latestBp,
      plannedChapters,
      updatedAt: Date.now(),
    };
    return session.store.saveBlueprint(nextBlueprint) ?? nextBlueprint;
  }

  // 自动顺延续排从 input.order 起的连续 3 章
  const orders = [input.order, input.order + 1, input.order + 2] as const;
  const system = [
    `你是「${preset.label}」赛道的商业网文总导演。`,
    `请承接前文蓝图、卷级弧光与最新封章进展，顺延续排第 ${orders[0]}、${orders[1]}、${orders[2]} 章共 3 章高张力连载规划（每章含 4 幕起/承/转/合节拍、arena 新场地、payoffArchetype 不重复爽点套路、明确核心爽点与强断章钩子，targetChars 为 3000）；必须按卷级弧光推进换地图与升级对手，严禁与近 5 章重复套路或场地。`,
    "只输出严格 JSON 对象，不要附加说明；JSON 字符串内部如需引号请用中文「」或“”：",
    `{"chapters":[{"order":${orders[0]},"title":"短章题","phaseLabel":"卷中升级","arena":"主舞台/场地","payoffArchetype":"爽点套路标签","corePayoff":"...","endingHook":"...","targetChars":3000,"beats":[{"phase":"起","title":"...","actionSummary":"...","targetChars":700},{"phase":"承","title":"...","actionSummary":"...","targetChars":750},{"phase":"转","title":"...","actionSummary":"...","targetChars":800},{"phase":"合","title":"...","actionSummary":"...","targetChars":750}]}]}`,
  ].join("\n");

  const prompt = [
    `【书名与核心卖点】\n《${blueprint.suggestedTitle}》｜卖点：${blueprint.coreSellingPoint}｜金手指：${blueprint.goldenFinger}`,
    volumeArcText ? `【全卷大弧光阶梯】\n${volumeArcText}` : "",
    `【核心角色与设定】\n${entityLines.join("\n")}`,
    `【既有章纲（黄金前3章 + 最近8章窗口）】\n${existingPlanSummary.join("\n")}`,
    dedupBlock,
    existingChapterList.length > 0 ? `【当前书库已落盘章节】\n${existingChapterList.join("\n")}` : "",
    sealSummaryLines.length > 0 ? `【最新封章记忆】\n${sealSummaryLines.join("\n")}` : "",
    twistBlock,
  ].filter(Boolean).join("\n\n");

  const raw = await streamCloudText({
    profile,
    system,
    prompt,
    signal: session.directorSignal,
  });
  const parsed = parseDirectorJson(raw, "续排后续章节");
  if (!Array.isArray(parsed.chapters) || parsed.chapters.length === 0) {
    throw new StudioError("INVALID_MODEL_OUTPUT", "续排章节未返回有效章节列表，请重试。");
  }
  const appended = parsed.chapters
    .slice(0, 3)
    .map((rawCh, idx) => normalizeChapterPlan(rawCh, input.order + idx, existingTitles));
  if (session.isClosed()) throw new StudioError("WORKSPACE_CLOSED", "创作会话已断开。");
  const latestBp = session.store.getBlueprint() ?? blueprint;
  const existingOrders = new Set(latestBp.plannedChapters.map((c) => c.order));
  const uniqueAppended = appended.filter((c) => !existingOrders.has(c.order));
  const nextBlueprint: StoryDirectorBlueprint = {
    ...latestBp,
    plannedChapters: [...latestBp.plannedChapters, ...uniqueAppended],
    updatedAt: Date.now(),
  };
  return session.store.saveBlueprint(nextBlueprint) ?? nextBlueprint;
}

function touchesSecretText(
  candidateText: string,
  secrets: readonly string[],
  publicNames: ReadonlySet<string>,
): boolean {
  if (secrets.length === 0 || !candidateText.trim()) return false;
  const normalized = normalizedClue(candidateText);
  if (!normalized) return false;
  for (const secret of secrets) {
    const key = normalizedClue(secret);
    if (key.length >= 2 && !publicNames.has(key) && normalized.includes(key)) return true;
    const clauses = secret.split(SECRET_CLAUSE_SPLIT);
    if (clauses.length > 1) {
      for (const clause of clauses) {
        const ck = normalizedClue(clause);
        if (ck.length >= 4 && !publicNames.has(ck) && normalized.includes(ck)) return true;
      }
    }
  }
  return evaluateBlindLeakRisk(candidateText, secrets, publicNames).level === "leak_risk";
}

function formatBeatsSection(beats: readonly SceneBeatItem[]): string {
  return beats
    .map((beat, idx) => {
      const safeTitle = stripPrivateNoteLines(beat.title).trim();
      const safeSummary = stripPrivateNoteLines(beat.actionSummary).trim();
      return `${idx + 1}. 【${beat.phase} · ${safeTitle}】（约 ${beat.targetChars} 字）：${safeSummary}`;
    })
    .join("\n");
}

function buildDirectorCheckpointKey(
  order: number,
  chapterId: string | undefined,
  pass1Beats: readonly SceneBeatItem[],
  context?: {
    readonly profileId: string;
    readonly targetHashHex?: string;
    readonly targetCheckoutToken?: string | null;
    readonly previousHashHex?: string;
    readonly povKey: string;
    readonly pass1System: string;
    readonly pass1Prompt: string;
  },
): string {
  const digest = createHash("sha256")
    .update(JSON.stringify([
      order,
      chapterId ?? "",
      pass1Beats.map((b) => [b.phase, b.title, b.actionSummary, b.targetChars]),
      context?.profileId ?? "",
      context?.targetHashHex ?? "",
      context?.targetCheckoutToken ?? "",
      context?.previousHashHex ?? "",
      context?.povKey ?? "",
      context?.pass1System ?? "",
      context?.pass1Prompt ?? "",
    ]))
    .digest("hex")
    .slice(0, 20);
  return `cp-${order}-${digest}`;
}

function mergePreservedPrivateNotes(body: string, existingPrivateLines: readonly string[]): string {
  if (existingPrivateLines.length === 0) return body;
  const currentNotes = new Map<string, number>();
  for (const { fromU16, toU16 } of privateNoteRanges(body)) {
    const line = body.slice(fromU16, toU16).replace(/(?:\r\n|[\r\n\u2028\u2029])$/u, "");
    if (line.length > 0) currentNotes.set(line, (currentNotes.get(line) ?? 0) + 1);
  }
  const missing: string[] = [];
  for (const line of existingPrivateLines) {
    const left = currentNotes.get(line) ?? 0;
    if (left > 0) currentNotes.set(line, left - 1);
    else missing.push(line);
  }
  if (missing.length === 0) return body;
  return body.length > 0 ? `${missing.join("\n")}\n\n${body}` : missing.join("\n");
}

function splitTailForHookReforge(body: string, targetTailChars = 380): { readonly prefix: string; readonly tail: string } {
  const paragraphs = body.split(/\n+/u).map((p) => p.trim()).filter(Boolean);
  if (paragraphs.length >= 3) {
    let take = 2;
    const lastTwoLen = paragraphs[paragraphs.length - 1]!.length + paragraphs[paragraphs.length - 2]!.length;
    if (lastTwoLen < 260 && paragraphs.length >= 4) {
      take = 3;
    }
    return {
      prefix: paragraphs.slice(0, paragraphs.length - take).join("\n\n"),
      tail: paragraphs.slice(paragraphs.length - take).join("\n\n"),
    };
  }
  if (paragraphs.length === 2) {
    return { prefix: paragraphs[0]!, tail: paragraphs[1]! };
  }
  const single = paragraphs[0] ?? body.trim();
  if (single.length <= targetTailChars + 120) {
    return { prefix: "", tail: single };
  }
  const desiredSplit = Math.max(Math.floor(single.length * 0.4), single.length - targetTailChars);
  let splitAt = -1;
  for (const m of single.matchAll(/[。！？!?][”’」』]?/gu)) {
    const end = m.index + m[0].length;
    if (end >= Math.floor(single.length * 0.3) && end <= single.length - 80) {
      splitAt = end;
      if (end >= desiredSplit) break;
    }
  }
  if (splitAt <= 0) return { prefix: "", tail: single };
  return {
    prefix: single.slice(0, splitAt).trim(),
    tail: single.slice(splitAt).trim(),
  };
}

function splitForPayoffAmplify(body: string): { readonly firstHalf: string; readonly secondHalf: string } {
  const paragraphs = body.split(/\n+/u).map((p) => p.trim()).filter(Boolean);
  if (paragraphs.length <= 1) {
    const single = paragraphs[0] ?? body.trim();
    const mid = Math.floor(single.length * 0.45);
    let splitAt = -1;
    for (const m of single.matchAll(/[。！？!?][”’」』]?/gu)) {
      const end = m.index + m[0].length;
      if (end >= Math.floor(single.length * 0.3) && end <= Math.floor(single.length * 0.7)) {
        splitAt = end;
        if (end >= mid) break;
      }
    }
    if (splitAt <= 0) return { firstHalf: "", secondHalf: single };
    return { firstHalf: single.slice(0, splitAt).trim(), secondHalf: single.slice(splitAt).trim() };
  }
  const totalLen = paragraphs.reduce((sum, p) => sum + p.length, 0);
  const targetFirstLen = Math.round(totalLen * 0.45);
  let acc = 0;
  let cut = 1;
  for (let i = 0; i < paragraphs.length - 1; i += 1) {
    acc += paragraphs[i]!.length;
    cut = i + 1;
    if (acc >= targetFirstLen) break;
  }
  return {
    firstHalf: paragraphs.slice(0, cut).join("\n\n"),
    secondHalf: paragraphs.slice(cut).join("\n\n"),
  };
}

function isStaleCountdownFact(factText: string, slot?: string): boolean {
  if (parseCountdownHours(factText) !== null) return true;
  return /倒计时|剩余时间|期限|时限|小时|分钟/u.test(`${slot ?? ""} ${factText}`);
}

function buildDynamicStateLedger(
  priorChapters: readonly BookChapterDocument[],
  sealByChapterId: ReadonlyMap<string, ChapterSealBundle>,
  options: {
    readonly isRestrictedPov: boolean;
    readonly targetPovEntity?: string;
    readonly protectedSecrets: readonly string[];
    readonly publicTerms: ReadonlySet<string>;
  },
): {
  readonly ledgerLines: readonly string[];
  readonly countdownSubjectsWithElapsed: ReadonlySet<string>;
} {
  const ordered = priorChapters.map((ch, idx) => ({
    id: ch.id,
    title: ch.title,
    order: idx + 1,
    fileHashHex: ch.fileHashHex,
    publicBody: stripPrivateNoteLines(ch.body),
  }));
  const chapterById = new Map(priorChapters.map((ch) => [ch.id, ch]));
  const folded: readonly FoldedMutableState[] = foldMutableStateLedger(ordered, sealByChapterId);
  const ledgerLines: string[] = [];
  const countdownSubjectsWithElapsed = new Set<string>();

  for (const item of folded) {
    const srcChapter = chapterById.get(item.sourceChapterId);
    if (
      options.isRestrictedPov &&
      srcChapter?.pov !== null &&
      srcChapter?.pov !== undefined &&
      srcChapter.pov.mode !== "omniscient" &&
      srcChapter.pov.entity !== options.targetPovEntity
    ) {
      continue;
    }
    const candidateText = `${item.subject} ${item.slot} ${item.latestValue} ${item.asOfTime ?? ""}`;
    if (options.isRestrictedPov && touchesSecretText(candidateText, options.protectedSecrets, options.publicTerms)) {
      continue;
    }
    if (item.isCountdown && item.hoursElapsedSinceRecord > 0) {
      countdownSubjectsWithElapsed.add(item.subject.trim());
    }
    const slotLabel = item.canonicalSlot && item.canonicalSlot !== item.slot
      ? `${item.slot}（${item.canonicalSlot}）`
      : item.slot;
    const prevPart = item.previousValue ? `（由旧值「${item.previousValue}」变更）` : "";
    const timePart = item.asOfTime ? ` · ${item.asOfTime}` : "";
    const hint = item.isCountdown
      ? computeRemainingCountdownHint(item.latestValue, item.hoursElapsedSinceRecord)
      : null;
    const hintPart = hint ? `｜⚠️ ${hint}` : "";
    ledgerLines.push(
      `- ${item.subject} · ${slotLabel}：最新值「${item.latestValue}」${prevPart}（来源：第${item.sourceChapterOrder}章《${item.sourceChapterTitle}》${timePart}）${hintPart}`,
    );
  }
  return { ledgerLines, countdownSubjectsWithElapsed };
}

/** 4. 分场两段式（+ 字数保底第 3 Pass）商业网文大章起草，兼容既有 CM6 采纳链。 */
export async function draftChapterByBeats(
  session: StudioSession,
  input: {
    readonly chapterId?: string;
    readonly order: number;
    readonly beatPlan: ChapterBeatPlan;
    readonly targetChars: number;
    readonly profileId: string;
    readonly onProgress?: (progress: DirectorDraftProgress) => void;
  },
): Promise<DirectorDraftResult> {
  const targetChars = Math.max(1200, Math.min(8000, Math.round(input.targetChars || input.beatPlan.targetChars || 3000)));
  const emitProgress = (progress: DirectorDraftProgress) => {
    input.onProgress?.(progress);
  };

  emitProgress({
    stage: "preparing",
    label: "正在组装视角安全上下文、封章记忆与网文声线规则…",
    text: "",
    wordCount: 0,
  });

  const profile = await session.resolveDirectorProfile(input.profileId);
  const blueprint = session.store.getBlueprint();
  const channel: WebNovelChannel = blueprint?.channel ?? "urban_hook";
  const referenceDna = blueprint?.referenceDna;
  const listing = session.repo.list();

  // 解析写作目标（若传入 chapterId 且存在磁盘章则构造 OfficialTarget，否则取第一卷卷末 AppendTarget）
  let targetDoc: BookChapterDocument | null = null;
  let previousChapter: BookChapterDocument | null = null;
  let target: WritingTarget;
  let normalizedTitle: string;

  const existingTitles = listing.chapters.map((c) => c.title);
  if (input.chapterId !== undefined) {
    if (!listing.chapters.some((c) => c.id === input.chapterId)) {
      throw new StudioError("TARGET_CHANGED", "目标章节已不存在或目录已变化，请刷新后重试。");
    }
    targetDoc = chapterDocument(session.repo, input.chapterId);
    if (targetDoc.checkoutToken === null) {
      throw new StudioError("TARGET_CHANGED", "目标章节检出状态异常或处于只读诊断模式，暂不可生成章稿。");
    }
    const idx = listing.chapters.findIndex((c) => c.id === targetDoc!.id);
    if (idx > 0) {
      const prevEntry = listing.chapters[idx - 1]!;
      if (!prevEntry.hasOrderConflict) previousChapter = chapterDocument(session.repo, prevEntry.id);
    }
    const otherTitles = listing.chapters.filter((c) => c.id !== targetDoc!.id).map((c) => c.title);
    normalizedTitle = inheritChapterNumbering(otherTitles, input.order, input.beatPlan.title || targetDoc.title);
    target = {
      kind: "chapter",
      chapterId: targetDoc.id,
      title: targetDoc.title,
      fileHashHex: targetDoc.fileHashHex,
      checkoutToken: targetDoc.checkoutToken,
      editSessionId: "director",
      editSeq: 0,
      span: null,
    } satisfies OfficialTarget;
  } else {
    const firstVolume = listing.book.volumes[0];
    if (firstVolume === undefined) {
      throw new StudioError("TARGET_REQUIRED", "当前书库没有可用卷目，无法生成章稿。");
    }
    const prevEntry = precedingChapter(listing, firstVolume.id);
    if (prevEntry?.hasOrderConflict) {
      throw new StudioError("TARGET_CHANGED", "卷末存在章序冲突，请先修复目录。");
    }
    previousChapter = prevEntry ? chapterDocument(session.repo, prevEntry.id) : null;
    if (previousChapter !== null && previousChapter.checkoutToken === null) {
      throw new StudioError("TARGET_CHANGED", "上一章检出状态异常或处于只读诊断模式，暂不可续排新章。");
    }
    normalizedTitle = inheritChapterNumbering(existingTitles, input.order, input.beatPlan.title);
    target = {
      kind: "append",
      volumeId: firstVolume.id,
      volumeTitle: firstVolume.title,
      title: normalizedTitle,
      previous: previousChapter === null
        ? null
        : {
            chapterId: previousChapter.id,
            title: previousChapter.title,
            fileHashHex: previousChapter.fileHashHex,
            checkoutToken: previousChapter.checkoutToken!,
          },
    } satisfies AppendTarget;
  }

  // 封装逐轮实时快照构造器：Pass 1 / Pass 2 / Pass 3 / 自动换钩前均实时重读磁盘，确保跨轮改 %% 私密批注、闪回 worldAsOf、POV 与底牌即时生效。
  const INNER_THOUGHT_RE = /(?:心中|心里|心底|心想|暗想|暗道|默念|默记|暗自)/u;

  function computeDiskStateSignature(
    curListing: ReturnType<StudioSession["repo"]["list"]>,
    curChapters: readonly BookChapterDocument[],
    curEntities: readonly BookEntityDocument[],
  ): string {
    return createHash("sha256")
      .update(JSON.stringify([
        curChapters.map((c) => [c.id, c.fileHashHex]),
        curEntities.map((e) => [e.id, e.fileHashHex]),
        curListing.book.foreshadows,
      ]))
      .digest("hex");
  }

  function buildDraftContextSnapshot() {
    const curListing = session.repo.list();
    let curTargetDoc: BookChapterDocument | null = null;
    if (target.kind === "chapter") {
      if (!curListing.chapters.some((c) => c.id === target.chapterId)) {
        throw new StudioError("TARGET_CHANGED", "目标章节已不存在或目录已变化，请刷新后重试。");
      }
      curTargetDoc = chapterDocument(session.repo, target.chapterId);
      if (
        curTargetDoc.checkoutToken !== target.checkoutToken ||
        curTargetDoc.fileHashHex !== target.fileHashHex
      ) {
        throw new StudioError("TARGET_CHANGED", "目标章节正文在生成期间已发生变化，请核对后重试。");
      }
    }

    const allChapters = curListing.chapters.map((c) => chapterDocument(session.repo, c.id));
    const chapterHashById = new Map(allChapters.map((c) => [c.id, c.fileHashHex]));
    const allEntities: BookEntityDocument[] = curListing.entities.map((entry) => {
      const doc = session.repo.read({ id: entry.id });
      if (doc.kind !== "entity") throw new StudioError("TARGET_CHANGED", "设定在取材时已发生变化，请刷新目录。");
      return doc;
    });
    const signature = computeDiskStateSignature(curListing, allChapters, allEntities);

    const snapshot: NarrativeSnapshot = {
      volumes: curListing.book.volumes,
      chapters: allChapters,
      entities: allEntities,
      diagnostics: curListing.diagnostics,
      privateNotes: [...foreshadowNotes(curListing)],
    };
    const position: NarrativeTarget = target.kind === "chapter"
      ? { kind: "position", chapterId: target.chapterId, offsetU16: 0 }
      : { kind: "new", volumeId: target.volumeId, pov: null, worldAsOf: null };
    const view = viewAt(snapshot, position);
    const effectivePov = view.kind === "ready" ? view.pov : (curTargetDoc?.pov ?? null);
    const isExplicitOmniscient = view.kind === "ready" && effectivePov?.mode === "omniscient";
    const isRestrictedPov = !isExplicitOmniscient;
    const isLimitedPov = effectivePov !== null && effectivePov.mode !== "omniscient";
    const visibleFactKeys = new Set(
      view.kind === "ready" ? view.facts.map((item) => `${item.entityId}:${item.fact.id}`) : [],
    );
    const publicTerms = new Set(view.kind === "ready" ? view.publicTerms : []);

    // 未向读者揭示的秘密（无论视角如何均不可直接外发）
    const unrevealedSecrets: string[] = [...foreshadowNotes(curListing)];
    for (const ch of allChapters) {
      if (ch.note?.trim()) unrevealedSecrets.push(ch.note.trim());
      for (const { fromU16, toU16 } of privateNoteRanges(ch.body)) {
        const note = ch.body.slice(fromU16, toU16).replace(/^[^\S\r\n\u2028\u2029]*%%/u, "").trim();
        if (note) unrevealedSecrets.push(note);
      }
    }
    for (const entity of allEntities) {
      for (const fact of entity.facts) {
        if (fact.readerFrom === null || view.kind !== "ready") {
          unrevealedSecrets.push(fact.text);
        }
      }
    }

    // 完整受保护秘密集合（合并未揭示事实 + 当前视角不可见事实 + 非显式全知/已登记隐藏的蓝图底牌）
    const protectedSecrets: string[] = [...unrevealedSecrets];
    if (view.kind === "ready" && !isExplicitOmniscient) {
      for (const entity of allEntities) {
        for (const fact of entity.facts) {
          if (fact.readerFrom !== null && !visibleFactKeys.has(`${entity.id}:${fact.id}`)) {
            protectedSecrets.push(fact.text);
          }
        }
      }
    }
    for (const seed of blueprint?.entities ?? []) {
      const secretCard = seed.secretTrumpCard?.trim();
      if (secretCard && (!isExplicitOmniscient || touchesSecretText(secretCard, unrevealedSecrets, publicTerms))) {
        protectedSecrets.push(secretCard);
      }
    }

    // 1) 历史章节切片（支持闪回 worldAsOf 严格截断未来内容）与动态数值/倒计时账本
    const sealByChapterId = new Map(session.listChapterSeals().map((seal) => [seal.chapterId, seal]));
    const targetChapterIndex = curTargetDoc !== null
      ? allChapters.findIndex((c) => c.id === curTargetDoc.id)
      : allChapters.length;
    let priorChapters: BookChapterDocument[] = allChapters.slice(0, Math.max(0, targetChapterIndex));
    let flashbackApplied = false;
    const activeWorldAsOf = curTargetDoc?.worldAsOf ?? null;
    if (activeWorldAsOf !== null) {
      if (view.kind !== "ready") {
        priorChapters = [];
        flashbackApplied = true;
      } else {
        const wp = resolvePoint(snapshot, activeWorldAsOf);
        if (wp !== null && wp.chapterId !== null) {
          const wIdx = allChapters.findIndex((c) => c.id === wp.chapterId);
          if (
            wIdx >= 0 &&
            (wIdx < targetChapterIndex - 1 ||
              (wIdx === targetChapterIndex - 1 && wp.offsetU16 < allChapters[wIdx]!.body.length))
          ) {
            flashbackApplied = true;
            if (wp.offsetU16 <= 0) {
              priorChapters = allChapters.slice(0, wIdx);
            } else {
              const baseCh = allChapters[wIdx]!;
              const truncatedCh: BookChapterDocument = {
                ...baseCh,
                body: baseCh.body.slice(0, wp.offsetU16),
                // 标记合成哈希，避免沿用该章章末完整封章摘要与状态更新造成未来剧透
                fileHashHex: `${baseCh.fileHashHex}:cutoff:${wp.offsetU16}`,
              };
              priorChapters = [...allChapters.slice(0, wIdx), truncatedCh];
            }
          }
        }
      }
    }

    const { ledgerLines, countdownSubjectsWithElapsed } = view.kind === "ready"
      ? buildDynamicStateLedger(priorChapters, sealByChapterId, {
          isRestrictedPov,
          targetPovEntity: effectivePov?.entity,
          protectedSecrets,
          publicTerms,
        })
      : { ledgerLines: [] as readonly string[], countdownSubjectsWithElapsed: new Set<string>() };

    // 2) 上一章末尾公开原句（严格按闪回截断、剥离 %% 批注、并拦截跨有限视角私有内心或隐藏秘密）
    const tailSourceChapter: BookChapterDocument | null = flashbackApplied
      ? (priorChapters.at(-1) ?? null)
      : (targetChapterIndex > 0 ? (allChapters[targetChapterIndex - 1] ?? null) : null);
    let prevTail = "";
    if (tailSourceChapter !== null && view.kind === "ready") {
      const cleanTailAll = stripPrivateNoteLines(tailSourceChapter.body).trim();
      const crossLimitedPov =
        isLimitedPov &&
        (tailSourceChapter.povChanges.length > 0 ||
          (tailSourceChapter.pov !== null &&
            tailSourceChapter.pov.mode !== "omniscient" &&
            tailSourceChapter.pov.entity !== effectivePov?.entity));
      const safeSegments = cleanTailAll
        .split(/\n+/u)
        .map((para) => para.trim())
        .filter((para) => {
          if (!para) return false;
          if (touchesSecretText(para, protectedSecrets, publicTerms)) return false;
          if (crossLimitedPov && INNER_THOUGHT_RE.test(para)) return false;
          return true;
        });
      const joinedTail = safeSegments.join("\n").slice(-850).trim();
      if (joinedTail.length > 0 && !touchesSecretText(joinedTail, protectedSecrets, publicTerms)) {
        prevTail = joinedTail;
      }
    }

    // 过滤受限/未揭示保密边界下的节拍摘要、爽点、钩子与下章预告
    const safeBeatText = (raw: string): string => {
      const cleaned = stripPrivateNoteLines(raw).trim();
      if (!touchesSecretText(cleaned, protectedSecrets, publicTerms)) return cleaned;
      return "按当前视角当场可见动作推进现场冲突，严禁提前点破未公开幕后底牌。";
    };

    const sanitizedBeats: SceneBeatItem[] = input.beatPlan.beats.map((b) => ({
      ...b,
      title: safeBeatText(b.title),
      actionSummary: safeBeatText(b.actionSummary),
    }));
    const safePayoff = safeBeatText(input.beatPlan.corePayoff);
    const safeHook = safeBeatText(input.beatPlan.endingHook);

    // 3) 百章 Lorebook 预算裁剪后的 Codex 公开已知设定
    const protagonistNames = new Set<string>();
    for (const [idx, seed] of (blueprint?.entities ?? []).entries()) {
      if (seed.roleLabel.includes("主角") || (idx === 0 && seed.kind === "character")) {
        protagonistNames.add(seed.name.trim());
      }
    }
    const entityVisibleEntries: Array<{
      readonly entity: BookEntityDocument;
      readonly entityIndex: number;
      readonly allowedFacts: readonly BookEntityDocument["facts"][number][];
      readonly line: string;
      readonly publicFactsBlob: string;
    }> = [];
    for (let i = 0; i < allEntities.length; i += 1) {
      const entity = allEntities[i]!;
      const hasElapsedCountdown =
        countdownSubjectsWithElapsed.has(entity.name.trim()) ||
        entity.aliases.some((alias) => countdownSubjectsWithElapsed.has(alias.trim()));
      const allowedFacts = entity.facts.filter((fact) => {
        if (fact.readerFrom === null) return false;
        if (view.kind !== "ready") return false;
        if (!visibleFactKeys.has(`${entity.id}:${fact.id}`)) return false;
        if (hasElapsedCountdown && isStaleCountdownFact(fact.text, fact.slot)) return false;
        return true;
      });
      if (allowedFacts.length === 0) continue;
      const publicFactsBlob = allowedFacts.map((f) => f.text).join("；");
      const kindLabel = entity.entityKind ?? entity.kind;
      const line = `- ${entity.name}（${kindLabel}）：${publicFactsBlob}`;
      entityVisibleEntries.push({ entity, entityIndex: i, allowedFacts, line, publicFactsBlob });
    }

    const hasExplicitConstant =
      protagonistNames.size > 0 ||
      entityVisibleEntries.some((item) => item.entity.lorebook?.constant === true);

    const lorebookCandidates: LorebookCandidateEntry[] = entityVisibleEntries.map((item) => {
      const { entity, entityIndex, publicFactsBlob, line } = item;
      const isConstant =
        entity.lorebook?.constant === true ||
        protagonistNames.has(entity.name.trim()) ||
        (!hasExplicitConstant && entityIndex === 0);
      const relatedEntityIds: string[] = [];
      for (const other of entityVisibleEntries) {
        if (other.entity.id === entity.id) continue;
        const otherTerms = [other.entity.name, ...other.entity.aliases]
          .map((t) => t.trim())
          .filter((t) => Array.from(t).length >= 2);
        if (otherTerms.some((term) => publicFactsBlob.includes(term))) {
          relatedEntityIds.push(other.entity.id);
        }
      }
      return {
        entityId: entity.id,
        name: entity.name,
        aliases: entity.aliases,
        estimatedChars: line.length,
        trigger: {
          ...(entity.lorebook?.keywords ? { keywords: entity.lorebook.keywords } : {}),
          ...(entity.lorebook?.secondaryKeys ? { secondaryKeys: entity.lorebook.secondaryKeys } : {}),
          ...(entity.lorebook?.group ? { group: entity.lorebook.group } : {}),
          sticky: entity.lorebook?.sticky ?? 3,
          constant: isConstant,
          priority: entity.lorebook?.priority ?? (isConstant ? 100 : 50),
          ...(relatedEntityIds.length > 0 ? { relatedEntityIds } : {}),
        },
      };
    });

    const lorebookScanText = [
      normalizedTitle,
      input.beatPlan.arena ?? "",
      safePayoff,
      safeHook,
      ...sanitizedBeats.map((b) => `${b.title} ${b.actionSummary}`),
      prevTail,
    ].filter(Boolean).join("\n");

    const recentHistoryTexts = priorChapters.slice(-3).map((ch) => {
      if (isLimitedPov && ch.pov !== null && ch.pov.mode !== "omniscient" && ch.pov.entity !== effectivePov?.entity) {
        return "";
      }
      const seal = sealByChapterId.get(ch.id);
      if (seal && seal.fileHashHex === ch.fileHashHex) {
        const text = `${seal.chapterTitle} ${seal.oneLiner} ${seal.activeCharacters.join(" ")} ${seal.sceneBeats}`;
        return touchesSecretText(text, protectedSecrets, publicTerms) ? "" : text;
      }
      return stripPrivateNoteLines(ch.body).slice(-1200);
    }).filter(Boolean);

    const explicitEntityIds = effectivePov?.entity ? [effectivePov.entity] : undefined;
    const activatedEntityIds = new Set(
      selectLorebookEntities({
        entries: lorebookCandidates,
        scanText: lorebookScanText,
        recentHistoryTexts,
        ...(explicitEntityIds === undefined ? {} : { explicitEntityIds }),
        maxBudgetChars: LOREBOOK_MAX_BUDGET_CHARS,
      }),
    );
    const activatedVisibleEntries = entityVisibleEntries.filter((item) => activatedEntityIds.has(item.entity.id));
    const codexLines = activatedVisibleEntries.map((item) => item.line);

    // 4) 蓝图角色明牌设定 + （仅显式全知视角且未落成 readerFrom:null 的克制暗线备忘）
    const blueprintPublicLines: string[] = [];
    const omniscientForeshadowLines: string[] = [];
    if (blueprint !== null) {
      for (const entity of blueprint.entities) {
        const cleanSummary = stripPrivateNoteLines(entity.publicSummary).trim();
        const summary = touchesSecretText(cleanSummary, protectedSecrets, publicTerms)
          ? `${entity.name}（${entity.roleLabel}）`
          : `${entity.name}（${entity.roleLabel}）：${cleanSummary}${entity.voiceCatchphrase ? `｜口头禅/声纹：${stripPrivateNoteLines(entity.voiceCatchphrase).trim()}` : ""}`;
        blueprintPublicLines.push(`- ${summary}`);
        const rawSecret = entity.secretTrumpCard ? stripPrivateNoteLines(entity.secretTrumpCard).trim() : "";
        if (
          isExplicitOmniscient &&
          rawSecret.length > 0 &&
          !touchesSecretText(rawSecret, unrevealedSecrets, publicTerms)
        ) {
          omniscientForeshadowLines.push(`- ${entity.name}暗线备忘（仅供暗埋伏笔、严禁直接揭破）：${rawSecret}`);
        }
      }
    }

    // 5) 历史封章摘要 / 时间线 / 章末定格 / 声纹（声纹引文强制核对当前公开正文，杜绝虚构台词）
    const sealBlocks: string[] = [];
    const voiceprintLines: string[] = [];
    if (view.kind === "ready") {
      for (const ch of priorChapters.slice(-5)) {
        if (isLimitedPov && ch.pov !== null && ch.pov.mode !== "omniscient" && ch.pov.entity !== effectivePov?.entity) {
          continue;
        }
        const cleanBody = stripPrivateNoteLines(ch.body).trim();
        const seal = sealByChapterId.get(ch.id);
        if (seal && seal.fileHashHex === ch.fileHashHex) {
          const parts = [`《${seal.chapterTitle}》摘要：${seal.oneLiner}`];
          if (seal.storyTimeSpan?.trim()) parts.push(`时间跨度：${seal.storyTimeSpan.trim()}`);
          if (seal.chapterEndState?.trim()) parts.push(`章末定格：${seal.chapterEndState.trim()}`);
          const verifiedTimeline = (seal.timelineEvents ?? []).filter((ev) => ev.quoteVerified).slice(0, 3);
          if (verifiedTimeline.length > 0) {
            parts.push(`时间线：${verifiedTimeline.map((ev) => `${ev.when}·${ev.event}`).join("；")}`);
          }
          const block = parts.join("｜");
          if (!touchesSecretText(block, protectedSecrets, publicTerms)) {
            sealBlocks.push(`- ${block}`);
          }
          for (const vp of seal.voiceprints.slice(0, 2)) {
            const q = vp.quote.trim();
            if (q.length >= 2 && cleanBody.includes(q) && !touchesSecretText(q, protectedSecrets, publicTerms)) {
              voiceprintLines.push(`- ${vp.speaker}：「${q}」（${vp.styleNote}）`);
            }
          }
          continue;
        }

        if (cleanBody.length === 0) continue;
        const headSnippet = cleanBody.slice(0, 120).replace(/\s+/gu, " ");
        const tailSnippet = cleanBody.slice(-220).replace(/\s+/gu, " ");
        const fallbackBlock =
          cleanBody.length <= 260
            ? `《${ch.title}》（手改后最新实况）：${cleanBody.replace(/\s+/gu, " ")}`
            : `《${ch.title}》（手改后最新实况）｜开场：${headSnippet}｜章末最新定格：${tailSnippet}`;
        if (!touchesSecretText(fallbackBlock, protectedSecrets, publicTerms)) {
          sealBlocks.push(`- ${fallbackBlock}`);
        }
        if (seal !== undefined) {
          for (const vp of seal.voiceprints.slice(0, 2)) {
            const q = vp.quote.trim();
            if (q.length >= 2 && cleanBody.includes(q) && !touchesSecretText(q, protectedSecrets, publicTerms)) {
              voiceprintLines.push(`- ${vp.speaker}：「${q}」（${vp.styleNote}）`);
            }
          }
        }
      }
    }

    // 6) 下一章预告边界（同步过视角与保密边界过滤，严禁绕过当章视角限制）
    const nextChapterPlan = blueprint?.plannedChapters.find((c) => c.order === input.order + 1);

    let pass1Beats = sanitizedBeats.filter((b) => b.phase === "起" || b.phase === "承");
    let pass2Beats = sanitizedBeats.filter((b) => b.phase === "转" || b.phase === "合");
    if (pass1Beats.length === 0 || pass2Beats.length === 0) {
      const mid = Math.max(1, Math.ceil(sanitizedBeats.length / 2));
      pass1Beats = sanitizedBeats.slice(0, mid);
      pass2Beats = sanitizedBeats.slice(mid);
    }

    const contextSections: string[] = [];
    if (blueprint !== null) {
      contextSections.push(
        `【全书定位】\n书名：《${blueprint.suggestedTitle}》｜核心卖点：${blueprint.coreSellingPoint}${blueprint.goldenFinger ? `｜金手指/杠杆：${blueprint.goldenFinger}` : ""}`,
      );
    }
    if (ledgerLines.length > 0) {
      contextSections.push(
        `【动态数值与倒计时实时账本（必须采用最新值并按已流逝时长扣减，严禁照抄过期旧倒计时！）】\n${ledgerLines.join("\n")}`,
      );
    }
    if (codexLines.length > 0) {
      contextSections.push(`【已公开设定库（严格遵守事实一致）】\n${codexLines.join("\n")}`);
    }
    if (blueprintPublicLines.length > 0) {
      contextSections.push(`【本书角色与要素（明牌信息）】\n${blueprintPublicLines.join("\n")}`);
    }
    if (omniscientForeshadowLines.length > 0) {
      contextSections.push(`【全知暗线备忘（仅供暗埋伏笔、严禁在本章直接揭破）】\n${omniscientForeshadowLines.join("\n")}`);
    }
    if (isLimitedPov && effectivePov?.entity) {
      const povEntityName = curListing.entities.find((e) => e.id === effectivePov.entity)?.name ?? effectivePov.entity;
      contextSections.push(
        `【严格受限视角约束】\n本章锁定为「${povEntityName}」有限视角：只能写该角色当场看见、听见、触到和合理推导的内容，严禁越权窥视他人内心或提前泄露未公开底牌。`,
      );
    }
    if (sealBlocks.length > 0) {
      contextSections.push(`【前文封章记忆与时间线】\n${sealBlocks.join("\n")}`);
    }
    if (voiceprintLines.length > 0) {
      contextSections.push(`【既有角色声纹锚点】\n${voiceprintLines.slice(0, 6).join("\n")}`);
    }
    if (prevTail.length > 0 && tailSourceChapter !== null) {
      contextSections.push(
        `【上一章《${tailSourceChapter.title}》末尾原句（必须从此处时间与现场无缝往下接，严禁复述或时间倒流）】\n${prevTail}`,
      );
    }
    if (nextChapterPlan !== undefined) {
      const safeNextTitle = safeBeatText(nextChapterPlan.title);
      const safeNextPayoff = safeBeatText(nextChapterPlan.corePayoff);
      contextSections.push(
        `【下一章预告边界（严禁提前抢写到本章里！）】\n下一章为《${safeNextTitle}》，核心爽点为「${safeNextPayoff}」。本章写完当前章末钩子即刻收刀，绝不越界剧透或抢写下一章内容。`,
      );
    }

    // 构造本次发送可核对的非私密材料清单（写入 runRecord.materials，供追溯）
    const materials: StudioMaterial[] = [
      {
        key: `director:beats:${input.order}`,
        label: `第 ${input.order} 章四幕节拍`,
        text: formatBeatsSection(sanitizedBeats).slice(0, 1_500),
        source: null,
        removable: false,
      },
    ];
    for (const entry of activatedVisibleEntries) {
      for (const fact of entry.allowedFacts) {
        const srcHash = typeof fact.source === "object" ? chapterHashById.get(fact.source.chapter) : undefined;
        materials.push({
          handoff: "fact",
          key: `fact:${entry.entity.id}:${fact.id}`,
          label: entry.entity.name,
          text: fact.text,
          source: typeof fact.source === "object" && srcHash !== undefined ? { ...fact.source, fileHashHex: srcHash } : null,
          removable: false,
        });
      }
    }
    if (prevTail.length > 0 && tailSourceChapter !== null) {
      materials.push({
        handoff: "tail",
        key: `tail:${tailSourceChapter.id}`,
        label: tailSourceChapter.title,
        text: prevTail,
        source: null,
        removable: false,
      });
    }

    const beforeSend = () => {
      session.assertDirectorProfileActive(input.profileId);
      const liveListing = session.repo.list();
      const liveChapters = liveListing.chapters.map((c) => chapterDocument(session.repo, c.id));
      const liveEntities: BookEntityDocument[] = liveListing.entities.map((e) => {
        const d = session.repo.read({ id: e.id });
        if (d.kind !== "entity") throw new StudioError("TARGET_CHANGED", "设定在发送前已变化，请刷新重试。");
        return d;
      });
      if (computeDiskStateSignature(liveListing, liveChapters, liveEntities) !== signature) {
        throw new StudioError("NEEDS_REVIEW", "发送前检测到书稿或保密设定已变更，请重新核对。");
      }
    };

    return {
      effectivePov,
      protectedSecrets,
      publicTerms,
      pass1Beats,
      pass2Beats,
      safePayoff,
      safeHook,
      sharedContext: contextSections.join("\n\n"),
      materials,
      beforeSend,
    };
  }

  let activeSnap = buildDraftContextSnapshot();
  const baseVoiceSystem = buildWebNovelVoicePrompt(channel, referenceDna, targetChars);
  const usages: Array<StudioUsage | null> = [];

  // ========= Pass 1：起 + 承（支持 30 分钟内有效断点续传；直接绑定 Pass 1 实际 system 与 prompt 完整内容） =========
  const pass1Target = Math.round(targetChars * 0.48);
  const pass1Min = Math.min(1350, Math.round(targetChars * 0.42));
  const pass1Max = Math.round(targetChars * 0.55);
  const lastPass1BeatTitle = activeSnap.pass1Beats[activeSnap.pass1Beats.length - 1]?.title ?? "承";
  const pass1VoiceSystem = buildWebNovelVoicePrompt(
    channel,
    referenceDna,
    targetChars,
    `仅撰写本章【上半场（起·承）】，严格控制在 ${pass1Min}～${pass1Max} 字以内，写至冲突压迫临界点立刻停笔，严禁独自写完整章`,
  );
  const pass1Prompt = [
    activeSnap.sharedContext,
    `【本章任务：第 ${input.order} 章《${normalizedTitle}》——上半场（起 + 承）】`,
    `本章阶段：${input.beatPlan.phaseLabel}`,
    "",
    "【本阶段必须写透的前两幕节拍】",
    formatBeatsSection(activeSnap.pass1Beats),
    "",
    `【上半场停笔红线】：本阶段只写上述前两幕（起 + 承），字数控制在 ${pass1Min}～${pass1Max} 字以内；写到第 2 幕「${lastPass1BeatTitle}」冲突压迫至最高临界点（主角刚准备反击或反派刚把话说死、核心反制与打脸结果尚未揭晓）即刻停笔！`,
    "",
    "【本阶段硬性要求】",
    `1. 目标字数约 ${pass1Target} 字（控制在 ${pass1Min}～${pass1Max} 字以内），写足现场细节与人物拉扯，严禁草草概括跳过，也严禁超出前两幕独自把整章打脸收尾全写完。`,
    "2. 前 80 字必须 0 帧冲突/动作/台词直入，立刻立住压迫感或反差。",
    "3. 至少包含 4 轮完整、有来有回的口语对话交锋与在场旁人/反派的实时反应动作。",
    "4. 直接输出纯小说正文，不要写章名、幕次小标题、**加粗**星号、括号备注或结束语。",
  ].filter(Boolean).join("\n\n");

  const checkpointKey = buildDirectorCheckpointKey(input.order, input.chapterId, activeSnap.pass1Beats, {
    profileId: profile.id,
    targetHashHex: targetDoc?.fileHashHex,
    targetCheckoutToken: targetDoc?.checkoutToken,
    previousHashHex: previousChapter?.fileHashHex,
    povKey: JSON.stringify(activeSnap.effectivePov ?? null),
    pass1System: pass1VoiceSystem,
    pass1Prompt,
  });
  const existingPrivateLines: readonly string[] = targetDoc === null
    ? []
    : privateNoteRanges(targetDoc.body)
        .map(({ fromU16, toU16 }) => targetDoc!.body.slice(fromU16, toU16).replace(/(?:\r\n|[\r\n\u2028\u2029])$/u, ""))
        .filter((line) => line.length > 0);
  const existingCheckpoint = session.store.getDirectorCheckpoint(checkpointKey);
  let pass1Body = "";
  let resumedFromCheckpoint = false;

  if (
    existingCheckpoint !== null &&
    Date.now() - existingCheckpoint.updatedAt <= CHECKPOINT_TTL_MS &&
    countWebNovelWords(existingCheckpoint.pass1Body) >= 120 &&
    !touchesSecretText(existingCheckpoint.pass1Body, activeSnap.protectedSecrets, activeSnap.publicTerms)
  ) {
    pass1Body = existingCheckpoint.pass1Body;
    resumedFromCheckpoint = true;
    const pass1Words = countWebNovelWords(pass1Body);
    emitProgress({
      stage: "pass1",
      label: `已命中锁存的前半场断点（${pass1Words} 字），直接续接下半场…`,
      text: pass1Body,
      wordCount: pass1Words,
    });
  } else {
    emitProgress({
      stage: "pass1",
      label: `第 1/2 阶段：正在起草前半场（起 · 承，目标约 ${pass1Target} 字）…`,
      text: "",
      wordCount: 0,
    });

    const pass1Res = await streamCloudRound({
      profile,
      system: pass1VoiceSystem,
      prompt: pass1Prompt,
      signal: session.directorSignal,
      beforeSend: activeSnap.beforeSend,
      onDelta: (acc) => {
        const preview = cleanProseChunk(acc);
        emitProgress({
          stage: "pass1",
          label: `第 1/2 阶段：正在起草前半场（起 · 承）…`,
          text: preview,
          wordCount: countWebNovelWords(preview),
        });
      },
    });
    usages.push(pass1Res.usage);
    pass1Body = cleanProseChunk(pass1Res.text);
    if (countWebNovelWords(pass1Body) < 120) {
      throw new StudioError("INVALID_MODEL_OUTPUT", "前半场生成的有效正文过短，请重试。");
    }
    if (!session.isClosed()) {
      session.store.saveDirectorCheckpoint({
        key: checkpointKey,
        order: input.order,
        ...(input.chapterId === undefined ? {} : { chapterId: input.chapterId }),
        pass1Body,
        updatedAt: Date.now(),
      });
    }
  }

  // ========= Pass 2 + Pass 3（每轮发送前实时重核隐私与磁盘快照，并复核档案运行绑定） =========
  let combined = pass1Body;
  try {
    const pass2Profile = await session.resolveDirectorProfile(input.profileId);
    activeSnap = buildDraftContextSnapshot();
    const pass1PublicForPrompt = stripPrivateNoteLines(pass1Body).trim();
    if (touchesSecretText(pass1PublicForPrompt, activeSnap.protectedSecrets, activeSnap.publicTerms)) {
      session.store.clearDirectorCheckpoint(checkpointKey);
      throw new StudioError("NEEDS_REVIEW", "创作期间保密范围已变更，前半场包含新标记的私密内容，请重新生成。");
    }

    const pass1Words = countWebNovelWords(pass1Body);
    const pass2Target = Math.max(850, Math.min(Math.round(targetChars * 0.56), targetChars - pass1Words + 200));
    emitProgress({
      stage: "pass2",
      label: `第 2/2 阶段：正在接写高潮反转与断章钩子（转 · 合，目标约 ${pass2Target} 字）…`,
      text: pass1Body,
      wordCount: pass1Words,
    });

    const pass2VoiceSystem = buildWebNovelVoicePrompt(
      channel,
      referenceDna,
      targetChars,
      `仅接写本章【下半场（转·合）】，从上半场最后一句话的下一秒无缝续写约 ${pass2Target} 字并定格在强断章钩子，严禁重演上半场已写动作`,
    );

    const pass2Prompt = [
      activeSnap.sharedContext,
      `【本章已完成上半场（请直接从最后一句无缝往下接写，严禁复述、总结或重写上半场任何句子）】\n${pass1PublicForPrompt}`,
      "",
      `【本阶段任务：第 ${input.order} 章《${normalizedTitle}》——下半场（转 + 合）】`,
      "【本阶段必须写透的后两幕节拍】",
      formatBeatsSection(activeSnap.pass2Beats),
      `【本章核心爽点（必须彻底兑现写爽）】\n${activeSnap.safePayoff}`,
      `【本章末断章钩子（最后一段直接定格于此）】\n${activeSnap.safeHook}`,
      "",
      "【本阶段硬性要求】",
      `1. 先逐句核对【本章已完成上半场】最后一段已经发生到哪一秒！凡是上半场已经写过的动作（如已签字落笔、已弹出某条倒计时提示、某人已接电话或上车离场），绝对禁止时光倒流重新演一遍！若【后两幕节拍】开头半句已被上半场写到，直接跳过已发生动作，从上半场最后一句话的下一秒钟、同一现场紧接着往后推进尚未发生的反转与高潮，目标再写出约 ${pass2Target} 字。`,
      "2. 严禁重复上半场最后一句或另起炉灶重讲前情；也严禁在本章内跨越数日时间线或提前抢写【下一章预告边界】的大事件，必须在本章当前现场/当日时间窗内彻底兑现爽点并收束到章末钩子。",
      "3. 结尾最后一段必须直接停在章末钩子张力最高的一瞬间（新变故、身份破绽、反常异变或两难死局），严禁补写主角出门离开、回家入睡、街景夜色或抒情总结！",
      "4. 直接输出纯接续正文，不要写章名、幕次小标题、**加粗**星号、括号备注（如（接续上半场））或 [[章末]]。",
    ].filter(Boolean).join("\n\n");

    const pass2Res = await streamCloudRound({
      profile: pass2Profile,
      system: pass2VoiceSystem,
      prompt: pass2Prompt,
      signal: session.directorSignal,
      beforeSend: activeSnap.beforeSend,
      onDelta: (acc) => {
        const stitched = stitchProsePasses(pass1Body, acc);
        emitProgress({
          stage: "pass2",
          label: "第 2/2 阶段：正在接写高潮反转与断章钩子（转 · 合）…",
          text: stitched,
          wordCount: countWebNovelWords(stitched),
        });
      },
    });
    usages.push(pass2Res.usage);

    const pass2Clean = cleanProseChunk(pass2Res.text);
    const pass1PublicWords = countWebNovelWords(pass1PublicForPrompt);
    combined = stitchProsePasses(pass1Body, pass2Clean);
    const netAddedWords = countWebNovelWords(stripPrivateNoteLines(combined)) - pass1PublicWords;
    if (countWebNovelWords(pass2Clean) < 80 || netAddedWords < 50) {
      throw new StudioError("INVALID_MODEL_OUTPUT", "下半场未生成足够的新增有效正文，请重试续接下半场。");
    }
    const currentWords = countWebNovelWords(combined);

    // ========= Pass 3：字数与断章保底（仅当 targetChars >= 2500 且有效字数不足 75% 时触发） =========
    if (targetChars >= 2500 && currentWords < Math.round(targetChars * 0.75)) {
      const pass3Profile = await session.resolveDirectorProfile(input.profileId);
      activeSnap = buildDraftContextSnapshot();
      const combinedPublic = stripPrivateNoteLines(combined).trim();
      if (touchesSecretText(combinedPublic, activeSnap.protectedSecrets, activeSnap.publicTerms)) {
        session.store.clearDirectorCheckpoint(checkpointKey);
        throw new StudioError("NEEDS_REVIEW", "创作期间保密范围已变更，已有草稿包含新标记的私密内容，请重新生成。");
      }
      const needed = Math.max(750, Math.min(1100, targetChars - currentWords));
      emitProgress({
        stage: "pass3",
        label: `字数保底补强（当前 ${currentWords} 字，补写约 ${needed} 字高张力冲突延伸与强断章）…`,
        text: combined,
        wordCount: currentWords,
      });

      const pass3Prompt = [
        activeSnap.sharedContext,
        `【本章当前已写正文（请直接从最后一句无缝往下延展，严禁复述前文任何句子）】\n${combinedPublic}`,
        "",
        `【字数与断章保底补写要求】`,
        `1. 当前章节正文仅 ${currentWords} 字，低于商业网文大章标准。请直接顺着最后一句，再无缝补写约 ${needed} 字（750～1,000 字）的高张力现场延伸：放大旁人或强敌的即时反扑/连锁震动，进一步把主角的压迫感或爽感拉满。`,
        `2. 严禁注水凑字或回头总结前文，每段 1～3 句保持快节奏强对白与动作交锋。`,
        `3. 最后一段务必收在一记比前文更炸裂、更揪心的强断章钩子（参考：${activeSnap.safeHook}），绝不以出门、休息、入睡或写景平收。`,
        "4. 直接输出纯接续正文，不要写小标题、说明或 [[章末]]。",
      ].filter(Boolean).join("\n\n");

      const pass3BeforePublicWords = countWebNovelWords(combinedPublic);
      const pass3Res = await streamCloudRound({
        profile: pass3Profile,
        system: baseVoiceSystem,
        prompt: pass3Prompt,
        signal: session.directorSignal,
        beforeSend: activeSnap.beforeSend,
        onDelta: (acc) => {
          const stitched = stitchProsePasses(combined, acc);
          emitProgress({
            stage: "pass3",
            label: "字数保底补强：正在延伸高张力冲突与断章钩子…",
            text: stitched,
            wordCount: countWebNovelWords(stitched),
          });
        },
      });
      usages.push(pass3Res.usage);
      const pass3Stitched = stitchProsePasses(combined, pass3Res.text);
      const pass3NetAdded = countWebNovelWords(stripPrivateNoteLines(pass3Stitched)) - pass3BeforePublicWords;
      if (pass3NetAdded >= 40) {
        combined = pass3Stitched;
      }
    }
  } catch (error) {
    if (session.isClosed()) throw new StudioError("WORKSPACE_CLOSED", "创作会话已断开。");
    const pass1Words = countWebNovelWords(pass1Body);
    const checkpointNotice = `前半场（${pass1Words} 字）已安全锁存，点击重试将直接从下半场续接。`;
    if (error instanceof StudioError) {
      if (error.code === "NEEDS_REVIEW" || error.code === "PROFILE_REQUIRED" || error.code === "TARGET_CHANGED") {
        throw error;
      }
      throw new StudioError(error.code, `${error.message} ${checkpointNotice}`, error.current);
    }
    const detail = error instanceof Error && error.message.trim().length > 0 ? error.message.trim() : "下半场生成中断";
    throw new StudioError("MODEL_ERROR", `${detail}。${checkpointNotice}`);
  }

  emitProgress({
    stage: "polishing",
    label: "正在合并接缝、规范全角中文标点并执行追读留存质检…",
    text: combined,
    wordCount: countWebNovelWords(combined),
  });

  if (PROTOCOL_LEAK_RE.test(combined)) {
    throw new StudioError("INVALID_MODEL_OUTPUT", "成稿包含工具调用标记，已拦截该结果，请重试。");
  }
  let finalBody = normalizeCjkProsePunctuation(combined).trim();
  if (!finalBody) {
    throw new StudioError("INVALID_MODEL_OUTPUT", "总导演未能生成有效正文，请重试。");
  }
  let retention = analyzeNarrativeRetention(finalBody, { isOpeningChapter: input.order === 1 });
  let autoReforgedHook = false;

  // ========= 弱钩子自动回炉：仅重铸最后 2～3 段（约 300～420 字） =========
  if (retention.hook.tier === "flat") {
    emitProgress({
      stage: "reforging_hook",
      label: "检测到章末钩子偏平，正在自动重铸最后 2～3 段为强断章钩子…",
      text: finalBody,
      wordCount: countWebNovelWords(finalBody),
    });
    const { prefix, tail } = splitTailForHookReforge(finalBody, 380);
    if (prefix.length > 0 && tail.length > 0) {
      const hookVoiceSystem = buildWebNovelVoicePrompt(
        channel,
        referenceDna,
        targetChars,
        "仅重铸章末最后 2～3 段断章钩子，严格控制在 220～400 字以内，严禁复述前文或扩写成长篇",
      );
      try {
        const reforgeProfile = await session.resolveDirectorProfile(input.profileId);
        activeSnap = buildDraftContextSnapshot();
        const anchorTail = compactPrefixAnchor(stripPrivateNoteLines(prefix), 420);
        const cleanTailForReforge = stripPrivateNoteLines(tail).trim();
        if (
          !touchesSecretText(anchorTail, activeSnap.protectedSecrets, activeSnap.publicTerms) &&
          !touchesSecretText(cleanTailForReforge, activeSnap.protectedSecrets, activeSnap.publicTerms)
        ) {
          const reforgePrompt = [
            activeSnap.sharedContext,
            `【前文末尾衔接锚点（只读，严禁重写或照抄）】\n${anchorTail}`,
            `【原平淡结尾（请整体替换为强断章钩子）】\n${cleanTailForReforge}`,
            `【目标强断章钩子方向】\n${activeSnap.safeHook}`,
            "【自动回炉硬性要求】",
            "1. 仅输出替换原结尾的最后 2～3 段（严格控制在 220～400 字以内），彻底剔除入睡、散场、写景淡出或总结泄气。",
            "2. 最后一段直接停在危机降临、身份半露、认知颠覆或急促质问的张力最高点，让读者忍不住立刻点下一章。",
            "3. 直接输出重铸后的末尾 2～3 段纯正文，不要复述前文最后一句，不要写小标题、说明、括号备注、**加粗**或 [[章末]]。",
          ].filter(Boolean).join("\n\n");
          const reforgedRes = await streamCloudRound({
            profile: reforgeProfile,
            system: hookVoiceSystem,
            prompt: reforgePrompt,
            signal: session.directorSignal,
            beforeSend: activeSnap.beforeSend,
            onDelta: (acc) => {
              const stitched = stitchTailReplacement(prefix, acc, finalBody);
              emitProgress({
                stage: "reforging_hook",
                label: "正在重铸强断章钩子（最后 2～3 段）…",
                text: stitched,
                wordCount: countWebNovelWords(stitched),
              });
            },
          });
          usages.push(reforgedRes.usage);
          const cleanedReforge = cleanProseChunk(reforgedRes.text);
          if (countWebNovelWords(cleanedReforge) >= 40 && !PROTOCOL_LEAK_RE.test(cleanedReforge)) {
            const mergedReforge = stitchTailReplacement(prefix, cleanedReforge, finalBody);
            const candidateBody = normalizeCjkProsePunctuation(mergedReforge).trim();
            const nextRetention = analyzeNarrativeRetention(candidateBody, { isOpeningChapter: input.order === 1 });
            if (candidateBody.length > 0 && (nextRetention.hook.tier !== "flat" || nextRetention.hook.score >= retention.hook.score)) {
              finalBody = candidateBody;
              retention = nextRetention;
              autoReforgedHook = true;
            }
          }
        }
      } catch {
        if (session.isClosed()) {
          throw new StudioError("WORKSPACE_CLOSED", "创作会话已断开。");
        }
        // 回炉流失败时优雅保留原稿，绝不丢稿或抛错。
      }
    }
  }

  if (existingPrivateLines.length > 0) {
    finalBody = mergePreservedPrivateNotes(finalBody, existingPrivateLines);
  }
  const wordCount = countWebNovelWords(finalBody);

  if (session.isClosed()) {
    throw new StudioError("WORKSPACE_CLOSED", "创作会话已断开。");
  }

  // 写入专用 StudioTopic「总导演成章记录」，保持与既有 CM6 adoptWritingCandidate 100% 兼容
  const now = Date.now();
  const existingTopic = session.store.current.topics.find((t) => t.title === DIRECTOR_TOPIC_TITLE);
  const baseTopic: StudioTopic = existingTopic ?? {
    id: randomUUID(),
    title: DIRECTOR_TOPIC_TITLE,
    revision: 0,
    chapterIds: [],
    updatedAt: now,
    messages: [],
    decisions: [],
    selectedDecisions: [],
    candidates: [],
    opinions: [],
    runs: [],
    adoptions: [],
  };

  const runId = randomUUID();
  const candidateId = randomUUID();
  const candidateTitle = target.kind === "append" ? normalizedTitle : target.title;
  const candidate: StudioCandidate = {
    ref: { id: candidateId, version: 1 },
    title: candidateTitle,
    text: finalBody,
    target,
    parents: [],
    decisions: [],
    runId,
    scene: {},
    replacement: null,
    at: now,
  };
  const runRecord: StudioRun = {
    id: runId,
    task: {
      id: randomUUID(),
      topicId: baseTopic.id,
      expectedRevision: baseTopic.revision,
      intent: "draft",
      instruction: `总导演分场成章：${normalizedTitle}（第${input.order}章，目标 ${targetChars} 字）`,
      target,
      profileId: input.profileId,
      decisions: [],
    },
    state: "completed",
    phase: "finished",
    preview: finalBody,
    message: null,
    usage: sumDirectorUsages(usages),
    materials: activeSnap.materials,
    result: candidate.ref,
    opinionIds: [],
    at: now,
  };

  const nextChapterIds = target.kind === "chapter" && !baseTopic.chapterIds.includes(target.chapterId)
    ? [...baseTopic.chapterIds, target.chapterId]
    : baseTopic.chapterIds;
  const updatedTopic: StudioTopic = {
    ...baseTopic,
    revision: baseTopic.revision + 1,
    updatedAt: now,
    chapterIds: nextChapterIds,
    candidates: [...baseTopic.candidates, candidate],
    runs: [...baseTopic.runs, runRecord],
  };
  session.store.updateTopic(updatedTopic);
  session.store.clearDirectorCheckpoint(checkpointKey);

  emitProgress({
    stage: "done",
    label: `成稿完成（${wordCount} 字 · ${retention.hook.label}）`,
    text: finalBody,
    wordCount,
  });

  return {
    topicId: updatedTopic.id,
    candidate,
    retention,
    wordCount,
    ...(autoReforgedHook ? { autoReforgedHook: true } : {}),
    resumedFromCheckpoint,
  };
}

/** 5. 成稿一键定向精修（强化下半场打脸爽感 / 仅重铸末尾约 380 字断章钩子），生成 version + 1 候选稿。 */
export async function refineDirectorDraft(
  session: StudioSession,
  input: {
    readonly candidateRef: CandidateRef;
    readonly order: number;
    readonly beatPlan: ChapterBeatPlan;
    readonly mode: DirectorRefineMode;
    readonly hint?: string;
    readonly profileId: string;
    readonly onProgress?: (progress: DirectorDraftProgress) => void;
  },
): Promise<DirectorDraftResult> {
  const existingTopic = session.store.current.topics.find((t) => t.title === DIRECTOR_TOPIC_TITLE);
  if (existingTopic === undefined) {
    throw new StudioError("UNKNOWN_TOPIC", "未找到总导演成章记录，请先生成本章初稿。");
  }
  const baseCandidate = existingTopic.candidates.find((c) => sameCandidate(c.ref, input.candidateRef));
  if (baseCandidate === undefined) {
    throw new StudioError("UNKNOWN_CANDIDATE", "找不到指定的总导演候选稿版，请刷新或重新生成。");
  }

  const profile = await session.resolveDirectorProfile(input.profileId);
  const blueprint = session.store.getBlueprint();
  const channel: WebNovelChannel = blueprint?.channel ?? "urban_hook";
  const targetChars = Math.max(1200, Math.min(8000, Math.round(input.beatPlan.targetChars || 3000)));
  const emitProgress = (progress: DirectorDraftProgress) => {
    input.onProgress?.(progress);
  };

  // 始终加载本机未公开秘密（readerFrom === null / %% / 伏笔）及受限视角不可见事实，防止精修把刚转为私有的候选段落继续外发
  let povGuardLine = "";
  let isRestrictedRefinePov = false;
  const refineProtectedSecrets: string[] = [];
  let refinePublicTerms = new Set<string>();
  const refineListing = session.repo.list();
  const refineChapters = refineListing.chapters.map((c) => chapterDocument(session.repo, c.id));
  const refineEntities: BookEntityDocument[] = refineListing.entities.map((entry) => {
    const entDoc = session.repo.read({ id: entry.id });
    if (entDoc.kind !== "entity") throw new StudioError("TARGET_CHANGED", "设定在取材时已发生变化，请刷新目录。");
    return entDoc;
  });
  refineProtectedSecrets.push(...foreshadowNotes(refineListing));
  for (const ch of refineChapters) {
    if (ch.note?.trim()) refineProtectedSecrets.push(ch.note.trim());
    for (const { fromU16, toU16 } of privateNoteRanges(ch.body)) {
      const note = ch.body.slice(fromU16, toU16).replace(/^[^\S\r\n\u2028\u2029]*%%/u, "").trim();
      if (note) refineProtectedSecrets.push(note);
    }
  }
  for (const entity of refineEntities) {
    for (const fact of entity.facts) {
      if (fact.readerFrom === null) refineProtectedSecrets.push(fact.text);
    }
  }
  if (baseCandidate.target.kind === "chapter") {
    const targetChapterId = (baseCandidate.target as OfficialTarget).chapterId;
    if (refineListing.chapters.some((c) => c.id === targetChapterId)) {
      const doc = chapterDocument(session.repo, targetChapterId);
      const refineView = viewAt(
        {
          volumes: refineListing.book.volumes,
          chapters: refineChapters,
          entities: refineEntities,
          diagnostics: refineListing.diagnostics,
          privateNotes: [...foreshadowNotes(refineListing)],
        },
        { kind: "position", chapterId: targetChapterId, offsetU16: 0 },
      );
      const effectiveRefinePov = refineView.kind === "ready" ? refineView.pov : doc.pov;
      if (refineView.kind === "ready") refinePublicTerms = new Set(refineView.publicTerms);
      if (effectiveRefinePov !== null && effectiveRefinePov.mode !== "omniscient") {
        isRestrictedRefinePov = true;
        const povName = refineListing.entities.find((e) => e.id === effectiveRefinePov.entity)?.name ?? effectiveRefinePov.entity ?? "当前视角人物";
        povGuardLine = `【严格受限视角约束】本章锁定为「${povName}」有限视角，严禁越权窥视他人内心或提前泄露未公开底牌。`;
        const visibleFactKeys = new Set(
          refineView.kind === "ready" ? refineView.facts.map((item) => `${item.entityId}:${item.fact.id}`) : [],
        );
        for (const entity of refineEntities) {
          for (const fact of entity.facts) {
            if (refineView.kind !== "ready" || !visibleFactKeys.has(`${entity.id}:${fact.id}`)) {
              refineProtectedSecrets.push(fact.text);
            }
          }
        }
        for (const seed of blueprint?.entities ?? []) {
          if (seed.secretTrumpCard?.trim()) refineProtectedSecrets.push(seed.secretTrumpCard.trim());
        }
      }
    }
  }
  const safeRefineBeatText = (raw: string): string => {
    const cleaned = stripPrivateNoteLines(raw).trim();
    if (!touchesSecretText(cleaned, refineProtectedSecrets, refinePublicTerms)) return cleaned;
    return "按当前视角当场可见动作推进现场冲突，严禁提前点破未公开幕后底牌。";
  };
  const safeRefinePayoff = safeRefineBeatText(input.beatPlan.corePayoff);
  const safeRefineHook = safeRefineBeatText(input.beatPlan.endingHook);

  const rawHintClean = input.hint ? stripPrivateNoteLines(input.hint).trim() : "";
  const hintBlock = rawHintClean ? `\n【作者定向微调要求】\n${rawHintClean}` : "";
  // 从未 trim 的原始候选正文提取 %% 私密批注行，避免首行全角缩进（如「　　%%」）被裁掉。
  const rawBaseText = baseCandidate.text;
  const basePrivateLines = privateNoteRanges(rawBaseText)
    .map(({ fromU16, toU16 }) => rawBaseText.slice(fromU16, toU16).replace(/(?:\r\n|[\r\n\u2028\u2029])$/u, ""))
    .filter((line) => line.length > 0);
  const publicBaseText = stripPrivateNoteLines(rawBaseText).trim();
  if (touchesSecretText(publicBaseText, refineProtectedSecrets, refinePublicTerms)) {
    throw new StudioError("NEEDS_REVIEW", "待精修候选包含已登记为未公开或受限视角的私密内容，请核对或重新生成后再精修。");
  }
  const baseText = publicBaseText;
  let finalBody: string;
  let refineUsage: StudioUsage | null = null;
  const refineBeforeSend = () => session.assertDirectorProfileActive(input.profileId);

  if (input.mode === "amplify_payoff") {
    const { firstHalf, secondHalf } = splitForPayoffAmplify(publicBaseText);
    const secondHalfTarget = Math.max(900, Math.min(2200, countWebNovelWords(secondHalf) + 150));
    const amplifyVoiceSystem = buildWebNovelVoicePrompt(
      channel,
      blueprint?.referenceDna,
      targetChars,
      `仅升级改写本章【下半场】高潮打脸段落，目标约 ${secondHalfTarget} 字，严禁复述或重写前半场`,
    );
    emitProgress({
      stage: "pass2",
      label: "正在强化下半场高潮打脸力度与旁人震撼反应…",
      text: firstHalf || baseText,
      wordCount: countWebNovelWords(firstHalf || baseText),
    });

    const prompt = [
      blueprint ? `【全书定位】《${blueprint.suggestedTitle}》｜核心卖点：${blueprint.coreSellingPoint}${blueprint.goldenFinger ? `｜金手指：${blueprint.goldenFinger}` : ""}` : "",
      povGuardLine,
      firstHalf
        ? `【前半场保留正文（绝对原样保留，请从最后一句紧接往下改写下半场，严禁复述前半场）】\n${firstHalf.slice(-1000)}`
        : "",
      `【待强化升级的原下半场正文】\n${secondHalf}`,
      `【本章核心爽点】${safeRefinePayoff}`,
      `【本章断章钩子】${safeRefineHook}`,
      hintBlock,
      "【打脸加爽硬性要求】",
      "1. 保留人物名、关键数值、倒计时与事实设定完全一致，不偏离主线剧情。",
      "2. 狠狠放大主角亮牌反杀的干脆利落感、反派从嚣张到脸色煞白/当场破防的落差细节，以及在场围观者/势利亲友的震动反应与倒吸凉气式错愕反馈（严禁使用禁词套话）。",
      `3. 末尾保留或进一步压紧高能断章钩子，字数控制在约 ${secondHalfTarget} 字（与原下半场持平或略饱满，不注水）。`,
      "4. 直接输出升级后的下半场纯小说正文，严禁复述前半场最后一句，严禁输出小标题、括号备注、**加粗**或说明文字。",
    ].filter(Boolean).join("\n\n");

    const refineRes = await streamCloudRound({
      profile,
      system: amplifyVoiceSystem,
      prompt,
      signal: session.directorSignal,
      beforeSend: refineBeforeSend,
      onDelta: (acc) => {
        const stitched = firstHalf ? stitchTailReplacement(firstHalf, acc, publicBaseText) : cleanProseChunk(acc);
        emitProgress({
          stage: "pass2",
          label: "正在强化下半场高潮打脸与旁人震撼反应…",
          text: stitched,
          wordCount: countWebNovelWords(stitched),
        });
      },
    });
    refineUsage = refineRes.usage;
    const cleaned = cleanProseChunk(refineRes.text);
    if (countWebNovelWords(cleaned) < 80) {
      throw new StudioError("INVALID_MODEL_OUTPUT", "加爽强化生成内容过短，已保留原稿，请重试。");
    }
    const merged = firstHalf ? stitchTailReplacement(firstHalf, cleaned, publicBaseText) : cleaned;
    finalBody = normalizeCjkProsePunctuation(merged).trim();
  } else {
    const { prefix, tail } = splitTailForHookReforge(publicBaseText, 380);
    const hookVoiceSystem = buildWebNovelVoicePrompt(
      channel,
      blueprint?.referenceDna,
      targetChars,
      "仅重铸章末最后 2～3 段断章钩子，严格控制在 220～400 字以内，严禁复述前文或扩写成长篇",
    );
    const anchorTail = compactPrefixAnchor(prefix, 420);
    emitProgress({
      stage: "reforging_hook",
      label: "正在重铸末尾约 350 字为更炸断章钩子…",
      text: baseText,
      wordCount: countWebNovelWords(baseText),
    });

    const prompt = [
      blueprint ? `【全书定位】《${blueprint.suggestedTitle}》｜核心卖点：${blueprint.coreSellingPoint}` : "",
      povGuardLine,
      anchorTail
        ? `【前文末尾衔接锚点（只读，严禁重写或照抄）】\n${anchorTail}`
        : "",
      `【原章末段落（请整体重铸为更具追读杀伤力的断章钩子）】\n${tail}`,
      `【章末钩子方向参考】${safeRefineHook}`,
      hintBlock,
      "【换钩硬性要求】",
      "1. 只输出替换原结尾的最后 2～3 段，严格控制在 220～400 字以内，保持与前文人名、时间与现场严丝合缝衔接，严禁扩写成半章或重抄前文。",
      "2. 换一记更炸裂、更揪心的强断章切刀（危机破门、底牌半露、身份惊天反转或急促致命变数），最后一句必须停在悬念最高点。",
      "3. 直接输出重铸后的末尾 2～3 段纯小说正文，严禁复述前文最后一句，严禁写小标题、括号备注、**加粗**或 [[章末]]。",
    ].filter(Boolean).join("\n\n");

    const refineRes = await streamCloudRound({
      profile,
      system: hookVoiceSystem,
      prompt,
      signal: session.directorSignal,
      beforeSend: refineBeforeSend,
      onDelta: (acc) => {
        const stitched = prefix ? stitchTailReplacement(prefix, acc, publicBaseText) : cleanProseChunk(acc);
        emitProgress({
          stage: "reforging_hook",
          label: "正在重铸更炸断章钩子…",
          text: stitched,
          wordCount: countWebNovelWords(stitched),
        });
      },
    });
    refineUsage = refineRes.usage;
    const cleaned = cleanProseChunk(refineRes.text);
    if (countWebNovelWords(cleaned) < 40) {
      throw new StudioError("INVALID_MODEL_OUTPUT", "重铸断章钩子内容过短，已保留原稿，请重试。");
    }
    const merged = prefix ? stitchTailReplacement(prefix, cleaned, publicBaseText) : cleaned;
    finalBody = normalizeCjkProsePunctuation(merged).trim();
  }

  if (basePrivateLines.length > 0) {
    finalBody = mergePreservedPrivateNotes(finalBody, basePrivateLines);
  }

  if (PROTOCOL_LEAK_RE.test(finalBody) || !finalBody) {
    throw new StudioError("INVALID_MODEL_OUTPUT", "精修结果异常，已保留原稿，请重试。");
  }
  const wordCount = countWebNovelWords(finalBody);
  const retention = analyzeNarrativeRetention(finalBody, { isOpeningChapter: input.order === 1 });

  if (session.isClosed()) {
    throw new StudioError("WORKSPACE_CLOSED", "创作会话已断开。");
  }

  const latestTopic = session.store.current.topics.find((t) => t.id === existingTopic.id) ?? existingTopic;
  const maxVersion = Math.max(
    ...latestTopic.candidates.filter((c) => c.ref.id === baseCandidate.ref.id).map((c) => c.ref.version),
    baseCandidate.ref.version,
  );
  const now = Date.now();
  const runId = randomUUID();
  const nextCandidate: StudioCandidate = {
    ...baseCandidate,
    ref: { id: baseCandidate.ref.id, version: maxVersion + 1 },
    text: finalBody,
    parents: [baseCandidate.ref],
    runId,
    at: now,
  };
  const modeLabel = input.mode === "amplify_payoff" ? "打脸加爽强化" : "断章钩子重铸";
  const runRecord: StudioRun = {
    id: runId,
    task: {
      id: randomUUID(),
      topicId: latestTopic.id,
      expectedRevision: latestTopic.revision,
      intent: "draft",
      instruction: `总导演成稿精修（${modeLabel}）：第${input.order}章《${baseCandidate.title}》`,
      target: baseCandidate.target,
      profileId: input.profileId,
      decisions: [],
      parents: [baseCandidate.ref],
    },
    state: "completed",
    phase: "finished",
    preview: finalBody,
    message: null,
    usage: refineUsage,
    materials: [
      {
        key: `candidate:${baseCandidate.ref.id}:${baseCandidate.ref.version}`,
        label: baseCandidate.title,
        text: `第 ${input.order} 章候选稿 v${baseCandidate.ref.version}（${countWebNovelWords(publicBaseText)} 字）`,
        source: null,
        removable: false,
      },
    ],
    result: nextCandidate.ref,
    opinionIds: [],
    at: now,
  };

  const updatedTopic: StudioTopic = {
    ...latestTopic,
    revision: latestTopic.revision + 1,
    updatedAt: now,
    candidates: [...latestTopic.candidates, nextCandidate],
    runs: [...latestTopic.runs, runRecord],
  };
  session.store.updateTopic(updatedTopic);

  emitProgress({
    stage: "done",
    label: `${modeLabel}完成（v${nextCandidate.ref.version} · ${wordCount} 字 · ${retention.hook.label}）`,
    text: finalBody,
    wordCount,
  });

  return {
    topicId: updatedTopic.id,
    candidate: nextCandidate,
    retention,
    wordCount,
  };
}

function buildFallbackDraftedBeats(order: number, title: string, summary: string, hook: string): SceneBeatItem[] {
  const safeSummary = summary.trim() || `《${title}》已完成正文推进`;
  const safeHook = hook.trim() || "承接本章末悬念过渡至下一章";
  return [
    { id: `ch${order}-beat-1`, phase: "起", title: "既有开场承接", actionSummary: safeSummary.slice(0, 240), targetChars: 700 },
    { id: `ch${order}-beat-2`, phase: "承", title: "冲突推进与拉扯", actionSummary: safeSummary.slice(0, 240), targetChars: 750 },
    { id: `ch${order}-beat-3`, phase: "转", title: "关键博弈转折", actionSummary: safeSummary.slice(0, 240), targetChars: 800 },
    { id: `ch${order}-beat-4`, phase: "合", title: "既定章末收束", actionSummary: safeHook.slice(0, 240), targetChars: 750 },
  ];
}

function sampleChapterExcerpt(cleanBody: string, maxChars: number, preserveTailChars = 0): string {
  const trimmed = cleanBody.trim();
  if (trimmed.length <= maxChars) return trimmed;
  if (preserveTailChars > 0) {
    const tailLen = Math.min(preserveTailChars, maxChars);
    const headLen = Math.max(0, maxChars - tailLen - 6);
    if (headLen <= 80) return trimmed.slice(-tailLen);
    return `${trimmed.slice(0, headLen)}\n……\n${trimmed.slice(-tailLen)}`;
  }
  const headLen = Math.floor(maxChars * 0.55);
  const tailLen = Math.max(0, maxChars - headLen - 6);
  return `${trimmed.slice(0, headLen)}\n……\n${trimmed.slice(-tailLen)}`;
}

/** 6. 半截旧书反推接管：分层窗口抽样既有公开书稿，反推完整总导演蓝图并续排 N+1..N+3 章。 */
export async function bootstrapBlueprintFromManuscript(
  session: StudioSession,
  input: {
    readonly channel: WebNovelChannel;
    readonly hint?: string;
    readonly profileId: string;
  },
): Promise<StoryDirectorBlueprint> {
  const listing = session.repo.list();
  if (listing.chapters.length === 0) {
    throw new StudioError("TARGET_REQUIRED", "当前书库尚无既有章节，请直接输入脑洞生成新书立项蓝图。");
  }
  const profile = await session.resolveDirectorProfile(input.profileId);
  const preset = getWebNovelChannelPreset(input.channel);
  const allChapters = listing.chapters.map((c) => chapterDocument(session.repo, c.id));
  const totalChapters = allChapters.length;
  const existingTitles = allChapters.map((c) => c.title);

  // 分层窗口抽样（严格剥离 %% 私密批注，绝不外泄 doc.note / foreshadow.note / readerFrom === null 私有事实）
  const sampledSections: string[] = [];
  const sampledIndices = new Set<number>();

  // 1) 目录总览
  const tocLines = allChapters.slice(-80).map((ch, idx) => {
    const seq = totalChapters - Math.min(totalChapters, 80) + idx + 1;
    return `${seq}. 《${ch.title}》`;
  });
  sampledSections.push(`【现有书库目录（共 ${totalChapters} 章）】\n${tocLines.join("\n").slice(0, 1_500)}`);

  // 2) 本地公开设定名录（严格按末章公开视角过滤，绝不外发仅有隐藏事实且正文从未出现的角色真名）
  const cleanAllManuscript = allChapters.map((c) => stripPrivateNoteLines(c.body)).join("\n");
  const allBootstrapEntities: BookEntityDocument[] = [];
  for (const entry of listing.entities.slice(0, 40)) {
    const doc = session.repo.read({ id: entry.id });
    if (doc.kind === "entity") allBootstrapEntities.push(doc);
  }
  const lastCh = allChapters[allChapters.length - 1]!;
  const endView = viewAt(
    {
      volumes: listing.book.volumes,
      chapters: allChapters,
      entities: allBootstrapEntities,
      diagnostics: listing.diagnostics,
      privateNotes: [...foreshadowNotes(listing)],
    },
    { kind: "position", chapterId: lastCh.id, offsetU16: lastCh.body.length },
  );
  const resolvedPublicKeys = new Set(
    endView.kind === "ready" ? endView.facts.map((item) => `${item.entityId}:${item.fact.id}`) : [],
  );
  const publicEntityLines: string[] = [];
  for (const doc of allBootstrapEntities) {
    const publicFacts = doc.facts
      .filter((f) => f.readerFrom !== null && (endView.kind !== "ready" ? false : resolvedPublicKeys.has(`${doc.id}:${f.id}`)))
      .map((f) => f.text)
      .slice(0, 4);
    const hasHiddenOnly = doc.facts.some((f) => f.readerFrom === null) && publicFacts.length === 0;
    const appearsInPublicText =
      cleanAllManuscript.includes(doc.name) ||
      doc.aliases.some((alias) => alias.trim().length > 0 && cleanAllManuscript.includes(alias.trim()));
    if (publicFacts.length === 0) {
      if (hasHiddenOnly && !appearsInPublicText) continue;
      if (!appearsInPublicText && doc.facts.length > 0) continue;
      publicEntityLines.push(`- ${doc.name}（${doc.entityKind ?? "setting"}）`);
    } else {
      publicEntityLines.push(`- ${doc.name}（${doc.entityKind ?? "setting"}）：${publicFacts.join("；")}`);
    }
  }
  if (publicEntityLines.length > 0) {
    sampledSections.push(`【本地公开设定名录】\n${publicEntityLines.join("\n").slice(0, 2_000)}`);
  }

  const recentStart = Math.max(0, totalChapters - 3);

  // 3) 首章开局 1,800 字（若首章不在最近 3 章中单独抽样）
  if (recentStart > 0) {
    sampledIndices.add(0);
    const ch0 = allChapters[0]!;
    const clean0 = stripPrivateNoteLines(ch0.body).trim();
    sampledSections.push(`【第 1 章《${ch0.title}》（开局抽样 1,800 字）】\n${clean0.slice(0, 1_800)}`);
  }

  // 4) 若总章数 > 6，取中段 2 章各 800 字
  if (totalChapters > 6) {
    const midCandidates = [
      Math.max(1, Math.min(recentStart - 1, Math.floor(totalChapters / 3))),
      Math.max(1, Math.min(recentStart - 1, Math.floor((totalChapters * 2) / 3))),
    ];
    for (const idx of new Set(midCandidates)) {
      if (sampledIndices.has(idx) || idx >= recentStart) continue;
      sampledIndices.add(idx);
      const midCh = allChapters[idx]!;
      const cleanMid = stripPrivateNoteLines(midCh.body).trim();
      sampledSections.push(`【第 ${idx + 1} 章《${midCh.title}》（中段抽样 800 字）】\n${sampleChapterExcerpt(cleanMid, 800)}`);
    }
  }

  // 5) 最近 3 章详读，且末章最后 1,600 字逐字保留
  for (let idx = recentStart; idx < totalChapters; idx += 1) {
    const ch = allChapters[idx]!;
    const clean = stripPrivateNoteLines(ch.body).trim();
    const isFinal = idx === totalChapters - 1;
    const excerpt = isFinal
      ? sampleChapterExcerpt(clean, 3_600, 1_600)
      : sampleChapterExcerpt(clean, idx === 0 ? 3_200 : 2_800);
    const label = isFinal
      ? `【最新第 ${idx + 1} 章《${ch.title}》（末章详读 · 末尾 1,600 字逐字保留）】`
      : `【近期第 ${idx + 1} 章《${ch.title}》（近章详读）】`;
    sampledSections.push(`${label}\n${excerpt}`);
  }

  // 控制总输入在 ~18,000 字内（若极端超长，从前面非首末段裁剪，绝不截断末章逐字保留的 1,600 字）
  let manuscriptContext = sampledSections.join("\n\n");
  if (manuscriptContext.length > 18_500 && sampledSections.length >= 2) {
    const finalSection = sampledSections[sampledSections.length - 1]!;
    const headBudget = Math.max(2_000, 18_500 - finalSection.length - 4);
    const prefixJoined = sampledSections.slice(0, -1).join("\n\n");
    manuscriptContext = `${prefixJoined.slice(0, headBudget)}\n\n${finalSection}`;
  }

  const nextOrders = [totalChapters + 1, totalChapters + 2, totalChapters + 3] as const;
  const recentDraftedOrders = Array.from({ length: totalChapters - recentStart }, (_, i) => recentStart + i + 1);
  const rawBootstrapHint = input.hint ? stripPrivateNoteLines(input.hint).trim() : "";
  const hintBlock = rawBootstrapHint ? `\n【作者补充接管方向】\n${rawBootstrapHint}` : "";

  const system = [
    `你是拥有十年番茄小说与起点中文网连载接管经验的白金主编兼「${preset.label}」总导演。`,
    `作者已有 ${totalChapters} 章现成书稿，请你根据下方抽样公开正文与目录，反推出完整的商业网文总导演活蓝图，并无缝续排接下来第 ${nextOrders[0]}、${nextOrders[1]}、${nextOrders[2]} 章共 3 章 4 幕分场卡！`,
    "硬性要求：",
    "1. 严格忠于已有书稿中的人名、设定、时间线、悬念与文风，绝不篡改已发生的事实；",
    "2. 输出 suggestedTitle（优先保留或提炼更有商业吸引力的书名）、commercialSynopsis（120～320字）、coreSellingPoint、goldenFinger、rawIdea（概括本书核心脑洞）；",
    "3. 输出 titleCandidates（4 套不同商业切角高点击书名+简介，第 1 套与 suggestedTitle/commercialSynopsis 对齐）与 volumeArc（3 个递进卷级大阶段弧光）；",
    "4. 输出 entities（3～8 个书中已出场核心角色/反派/器物/势力，提取其公开设定与口头禅声纹）；",
    `5. 输出 recentDraftedChapters：为最近既有章（第 ${recentDraftedOrders.join("、")} 章）各补全一条简要回顾（order、title、phaseLabel、arena、payoffArchetype、corePayoff、endingHook）；`,
    `6. 输出 nextChapters：紧接第 ${totalChapters} 章末尾现场无缝续排第 ${nextOrders[0]}、${nextOrders[1]}、${nextOrders[2]} 章共 3 章完整规划，每章含 title（不含第X章前缀）、phaseLabel、arena、payoffArchetype（不重复套路）、corePayoff、endingHook、targetChars(3000) 及恰好 4 幕 beats（起/承/转/合）。`,
    "只输出严格 JSON 对象，不要附加解释说明；JSON 字符串内部如需引号请用中文「」或“”：",
    `{"rawIdea":"...","suggestedTitle":"...","commercialSynopsis":"...","coreSellingPoint":"...","goldenFinger":"...","titleCandidates":[{"title":"...","angleLabel":"...","synopsis":"..."}],"volumeArc":[{"stageName":"...","chapterRange":"...","mapArena":"...","bossTarget":"...","escalationGoal":"..."}],"entities":[{"name":"...","kind":"character|item|organization|rule|place","roleLabel":"...","publicSummary":"...","voiceCatchphrase":"可选"}],"recentDraftedChapters":[{"order":${recentDraftedOrders[0]},"title":"...","phaseLabel":"已写承接","arena":"...","payoffArchetype":"...","corePayoff":"...","endingHook":"..."}],"nextChapters":[{"order":${nextOrders[0]},"title":"短章题","phaseLabel":"接管续写","arena":"...","payoffArchetype":"...","corePayoff":"...","endingHook":"...","targetChars":3000,"beats":[{"phase":"起","title":"...","actionSummary":"...","targetChars":700},{"phase":"承","title":"...","actionSummary":"...","targetChars":750},{"phase":"转","title":"...","actionSummary":"...","targetChars":800},{"phase":"合","title":"...","actionSummary":"...","targetChars":750}]}]}`,
  ].join("\n");

  let data: Record<string, unknown> | null = null;
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const activeProfile = attempt === 0 ? profile : await session.resolveDirectorProfile(input.profileId);
    const raw = await streamCloudText({
      profile: activeProfile,
      system,
      prompt:
        attempt === 0
          ? `【书库当前标题】《${listing.book.title}》\n\n${manuscriptContext}${hintBlock}`
          : `【书库当前标题】《${listing.book.title}》\n\n${manuscriptContext}${hintBlock}\n\n【重要格式纠偏】上一次输出未能解析为完整 JSON。请精简简介与每幕 actionSummary 字数，确保一次性完整闭合整个 JSON 对象，严禁在字符串中使用未转义英文双引号。`,
      signal: session.directorSignal,
      beforeSend: () => session.assertDirectorProfileActive(input.profileId),
    });
    try {
      data = parseDirectorJson(raw, "旧书反推总导演蓝图");
      break;
    } catch (error) {
      const canRetry =
        attempt === 0 &&
        !session.directorSignal?.aborted &&
        error instanceof StudioError &&
        error.code === "INVALID_MODEL_OUTPUT";
      if (!canRetry) throw error;
    }
  }
  if (data === null) {
    throw new StudioError("INVALID_MODEL_OUTPUT", "旧书反推总导演蓝图未按严格 JSON 格式返回，请重试。");
  }
  const suggestedTitle = (typeof data.suggestedTitle === "string" && data.suggestedTitle.trim().length > 0
    ? data.suggestedTitle.trim()
    : listing.book.title).slice(0, 160);
  const commercialSynopsis = nonempty(data.commercialSynopsis, "商业简介", 2_500).trim();
  const coreSellingPoint = nonempty(data.coreSellingPoint, "核心卖点", 1_000).trim();
  const goldenFinger = typeof data.goldenFinger === "string" ? data.goldenFinger.trim().slice(0, 1_000) : "";
  const rawIdea = typeof data.rawIdea === "string" && data.rawIdea.trim().length > 0
    ? data.rawIdea.trim().slice(0, 4_000)
    : (rawBootstrapHint || coreSellingPoint);

  const entities = items<BlueprintEntitySeed>(data.entities, "反推核心角色与设定", 16, (rawEntity) => {
    const entity = record(rawEntity, "反推角色/要素");
    const name = nonempty(entity.name, "名称", 120).trim();
    const kind = normalizeEntityKind(entity.kind);
    const roleLabel = nonempty(entity.roleLabel, "定位标签", 120).trim();
    const publicSummary = nonempty(entity.publicSummary, "明牌简介", 1_200).trim();
    const secretTrumpCard = typeof entity.secretTrumpCard === "string" && entity.secretTrumpCard.trim().length > 0
      ? entity.secretTrumpCard.trim().slice(0, 1_200)
      : undefined;
    const voiceCatchphrase = typeof entity.voiceCatchphrase === "string" && entity.voiceCatchphrase.trim().length > 0
      ? entity.voiceCatchphrase.trim().slice(0, 400)
      : undefined;
    return {
      name,
      kind,
      roleLabel,
      publicSummary,
      ...(secretTrumpCard === undefined ? {} : { secretTrumpCard }),
      ...(voiceCatchphrase === undefined ? {} : { voiceCatchphrase }),
    };
  });
  if (entities.length === 0) {
    throw new StudioError("INVALID_MODEL_OUTPUT", "旧书反推缺少核心角色与设定，请重试。");
  }

  // 构建最近既有章（status: "drafted" 且绑定真实 chapterId）
  const rawDraftedList = Array.isArray(data.recentDraftedChapters) ? data.recentDraftedChapters : [];
  const sealByChapterId = new Map(session.listChapterSeals().map((s) => [s.chapterId, s]));
  const draftedPlans: ChapterBeatPlan[] = [];
  for (let idx = recentStart; idx < totalChapters; idx += 1) {
    const existingCh = allChapters[idx]!;
    const order = idx + 1;
    const matchedRaw = rawDraftedList.find(
      (item) => item !== null && typeof item === "object" && !Array.isArray(item) && (item as Record<string, unknown>).order === order,
    ) ?? rawDraftedList[idx - recentStart];
    const seal = sealByChapterId.get(existingCh.id);
    const obj = matchedRaw !== null && typeof matchedRaw === "object" && !Array.isArray(matchedRaw)
      ? (matchedRaw as Record<string, unknown>)
      : {};
    const phaseLabel = typeof obj.phaseLabel === "string" && obj.phaseLabel.trim().length > 0
      ? obj.phaseLabel.trim().slice(0, 120)
      : "既有正文 · 已接管";
    const corePayoff = typeof obj.corePayoff === "string" && obj.corePayoff.trim().length > 0
      ? obj.corePayoff.trim().slice(0, 1_000)
      : (seal?.oneLiner || `承接《${existingCh.title}》既有主线进展`);
    const endingHook = typeof obj.endingHook === "string" && obj.endingHook.trim().length > 0
      ? obj.endingHook.trim().slice(0, 1_000)
      : (seal?.chapterEndState || `《${existingCh.title}》章末现场定格`);
    const arena = typeof obj.arena === "string" && obj.arena.trim().length > 0 ? obj.arena.trim().slice(0, 120) : undefined;
    const payoffArchetype = typeof obj.payoffArchetype === "string" && obj.payoffArchetype.trim().length > 0
      ? obj.payoffArchetype.trim().slice(0, 120)
      : undefined;
    let beats: SceneBeatItem[];
    try {
      beats = normalizeBeats(obj.beats, order, 3000);
    } catch {
      beats = buildFallbackDraftedBeats(order, existingCh.title, corePayoff, endingHook);
    }
    const wordCount = countWebNovelWords(existingCh.body);
    draftedPlans.push({
      order,
      title: existingCh.title,
      phaseLabel,
      corePayoff,
      endingHook,
      targetChars: Math.max(1500, Math.min(5000, wordCount || 3000)),
      beats,
      chapterId: existingCh.id,
      status: "drafted",
      ...(arena === undefined ? {} : { arena }),
      ...(payoffArchetype === undefined ? {} : { payoffArchetype }),
    });
  }

  // 构建紧接续排的 N+1..N+3 共 3 章待写分场卡（status: "planned"）
  const rawNextChapters = Array.isArray(data.nextChapters)
    ? data.nextChapters
    : (Array.isArray(data.plannedChapters) ? data.plannedChapters : []);
  if (rawNextChapters.length === 0) {
    throw new StudioError("INVALID_MODEL_OUTPUT", "旧书反推未返回后续待写章节分场规划，请重试。");
  }
  const plannedNext = rawNextChapters
    .slice(0, 3)
    .map((rawCh, idx) => normalizeChapterPlan(rawCh, totalChapters + 1 + idx, existingTitles, "接管续排", { status: "planned" }));

  const volumeArc = normalizeVolumeArc(data.volumeArc);
  const titleCandidates = normalizeTitleCandidates(data.titleCandidates, suggestedTitle, commercialSynopsis);
  const prevRouting = session.store.getBlueprint()?.modelRouting;

  const blueprint: StoryDirectorBlueprint = {
    version: 1,
    channel: input.channel,
    rawIdea,
    suggestedTitle,
    commercialSynopsis,
    coreSellingPoint,
    goldenFinger,
    entities,
    plannedChapters: [...draftedPlans, ...plannedNext],
    autoMemoryEnabled: true,
    updatedAt: Date.now(),
    ...(volumeArc === undefined ? {} : { volumeArc }),
    ...(titleCandidates === undefined ? {} : { titleCandidates }),
    ...(prevRouting === undefined ? {} : { modelRouting: prevRouting }),
    driftNotice: null,
  };

  if (session.isClosed()) {
    throw new StudioError("WORKSPACE_CLOSED", "创作会话已断开。");
  }
  // 若当前书库已存在已绑定或已写章节的正式蓝图，试生成新立项仅作为未确认预览返回，绝不提前覆盖磁盘原章纲。
  const existingBp = session.store.getBlueprint();
  const hasBoundWork =
    existingBp !== null &&
    existingBp.plannedChapters.some((ch) => ch.chapterId !== undefined || ch.status === "drafted");
  if (hasBoundWork) {
    return existingBp.modelRouting !== undefined && blueprint.modelRouting === undefined
      ? { ...blueprint, modelRouting: existingBp.modelRouting }
      : blueprint;
  }
  return session.store.saveBlueprint(blueprint) ?? blueprint;
}

/** 7. 顺延调纲：按最新封章记忆、动态状态账本与漂移原因，重排从 fromOrder 起的最多 3 个 planned 待写章节，绝不改动已写章节。 */
export async function cascadeUpdatePlannedBeats(
  session: StudioSession,
  input: {
    readonly fromOrder: number;
    readonly driftReason?: string;
    readonly profileId: string;
  },
): Promise<StoryDirectorBlueprint> {
  const blueprint = session.store.getBlueprint();
  if (blueprint === null) {
    throw new StudioError("NEEDS_REVIEW", "请先生成总导演立项蓝图。");
  }
  const targets = blueprint.plannedChapters
    .filter((ch) => ch.order >= input.fromOrder && ch.status === "planned")
    .sort((a, b) => a.order - b.order)
    .slice(0, 3);

  if (targets.length === 0) {
    const cleared: StoryDirectorBlueprint = { ...blueprint, driftNotice: null, updatedAt: Date.now() };
    return session.store.saveBlueprint(cleared) ?? cleared;
  }

  const profile = await session.resolveDirectorProfile(input.profileId);
  const preset = getWebNovelChannelPreset(blueprint.channel);
  const listing = session.repo.list();
  const existingTitles = listing.chapters.map((c) => c.title);
  const allChapters = listing.chapters.map((c) => chapterDocument(session.repo, c.id));
  const sealByChapterId = new Map(session.listChapterSeals().map((s) => [s.chapterId, s]));

  // 用户主动点击「一键顺延」时，优先为最近一章刚被手改且哈希变动的非空前置章刷新封章记忆，避免顺延丢失该章摘要与动态数值
  // 注意：listing.chapters 已按全书叙事顺序排好，其磁盘 order 可能是稀疏排序基数（如 1000+），因此叙事章序一律取 idx + 1。
  const nonEmptyBeforeTarget = allChapters
    .map((ch, idx) => ({ ch, order: idx + 1, cleanBody: stripPrivateNoteLines(ch.body).trim() }))
    .filter((item) => item.order < targets[0]!.order && item.cleanBody.length > 0);
  const driftFromId = blueprint.driftNotice?.fromChapterId;
  const dirtyPrior =
    nonEmptyBeforeTarget.find((item) => item.ch.id === driftFromId && sealByChapterId.get(item.ch.id)?.fileHashHex !== item.ch.fileHashHex) ??
    [...nonEmptyBeforeTarget].reverse().find((item) => sealByChapterId.get(item.ch.id)?.fileHashHex !== item.ch.fileHashHex);
  if (dirtyPrior !== undefined && !session.isClosed()) {
    const refreshed = await session.sealChapter({ chapterId: dirtyPrior.ch.id, profileId: input.profileId }).catch(() => null);
    if (refreshed !== null) {
      sealByChapterId.set(dirtyPrior.ch.id, refreshed);
    }
  }

  const { ledgerLines } = buildDynamicStateLedger(
    nonEmptyBeforeTarget.map((item) => item.ch),
    sealByChapterId,
    {
      isRestrictedPov: false,
      protectedSecrets: [],
      publicTerms: new Set(),
    },
  );

  const sealSummaryLines = nonEmptyBeforeTarget.slice(-5).map(({ ch, order, cleanBody }) => {
    const seal = sealByChapterId.get(ch.id);
    if (seal && seal.fileHashHex === ch.fileHashHex) {
      const parts = [`第${order}章《${seal.chapterTitle}》：${seal.oneLiner}`];
      if (seal.chapterEndState?.trim()) parts.push(`章末定格：${seal.chapterEndState.trim()}`);
      return `- ${parts.join("｜")}`;
    }
    const tailSnippet = cleanBody.slice(-240).replace(/\s+/gu, " ");
    return `- 第${order}章《${ch.title}》（最新手改实况）｜章末定格：${tailSnippet}`;
  });

  // 取最近一章有公开正文的章节（跳过刚物化但尚未起草的空章，确保读到作者刚手改的章末原文）
  const latestNonEmpty = nonEmptyBeforeTarget.at(-1) ??
    [...allChapters]
      .map((ch, idx) => ({ ch, order: idx + 1, cleanBody: stripPrivateNoteLines(ch.body).trim() }))
      .reverse()
      .find((item) => item.cleanBody.length > 0);
  const latestChapter = latestNonEmpty?.ch;
  const latestChapterOrder = latestNonEmpty?.order ?? 0;
  const latestTail = latestNonEmpty ? latestNonEmpty.cleanBody.slice(-900) : "";
  const driftReasonRaw = input.driftReason
    ? stripPrivateNoteLines(input.driftReason).trim()
    : "";
  const storedDriftReason = blueprint.driftNotice?.reason
    ? stripPrivateNoteLines(blueprint.driftNotice.reason).trim()
    : "";
  const driftReason = driftReasonRaw || storedDriftReason || "前文正式稿剧情或关键状态发生变化，需要顺延重排后续待写章节。";
  const volumeArcText = formatVolumeArcLines(blueprint.volumeArc);
  const dedupBlock = buildRecentPayoffDedupBlock(blueprint.plannedChapters, targets[0]!.order);
  const targetOrders = targets.map((t) => t.order);

  const system = [
    `你是「${preset.label}」赛道的商业网文总导演。`,
    `由于前文实际正式稿与动态状态账本已发生偏离，请你顺延重排第 ${targetOrders.join("、")} 章这 ${targets.length} 个尚未起草的待写章节，使其 100% 承接最新已落盘事实、最新动态数值/倒计时与作者最新走向，同时保持卷级弧光与高密度爽感推进。`,
    "绝对红线：严禁推翻或改写已经写完的前文事实，必须紧接最新已写章节（严禁倒退回更早章节）的章末定格往后推演；相邻章节严禁重复爽点套路与场地。",
    "只输出严格 JSON 对象，不要附加说明；JSON 字符串内部如需引号请用中文「」或“”：",
    `{"chapters":[{"order":${targetOrders[0]},"title":"短章题","phaseLabel":"顺延调整","arena":"新场地","payoffArchetype":"爽点套路标签","corePayoff":"...","endingHook":"...","targetChars":3000,"beats":[{"phase":"起","title":"...","actionSummary":"...","targetChars":700},{"phase":"承","title":"...","actionSummary":"...","targetChars":750},{"phase":"转","title":"...","actionSummary":"...","targetChars":800},{"phase":"合","title":"...","actionSummary":"...","targetChars":750}]}]}`,
  ].join("\n");

  const originalTargetsText = targets.map(
    (t) => `- 原第${t.order}章《${t.title}》（${t.phaseLabel}）｜原爽点：${t.corePayoff}｜原钩子：${t.endingHook}`,
  ).join("\n");

  const prompt = [
    `【书名与核心卖点】《${blueprint.suggestedTitle}》｜卖点：${blueprint.coreSellingPoint}｜金手指：${blueprint.goldenFinger}`,
    `【本次顺延调纲触发原因】\n${driftReason}`,
    volumeArcText ? `【全卷大弧光阶梯】\n${volumeArcText}` : "",
    ledgerLines.length > 0 ? `【最新动态数值与倒计时实时账本】\n${ledgerLines.join("\n")}` : "",
    sealSummaryLines.length > 0 ? `【最新封章记忆（按章序排列）】\n${sealSummaryLines.join("\n")}` : "",
    latestTail && latestChapter
      ? `【最新已写第 ${latestChapterOrder} 章《${latestChapter.title}》末尾原句（第 ${targets[0]!.order} 章第 1 幕必须直接承接此章末现场，严禁倒退回第 1 章或更早章节！）】\n${latestTail}`
      : "",
    dedupBlock,
    `【待顺延重排的原计划（共 ${targets.length} 章，请按相同章序输出新版 4 幕分场）】\n${originalTargetsText}`,
  ].filter(Boolean).join("\n\n");

  const activeProfile = dirtyPrior !== undefined
    ? await session.resolveDirectorProfile(input.profileId)
    : profile;
  const raw = await streamCloudText({
    profile: activeProfile,
    system,
    prompt,
    signal: session.directorSignal,
  });
  const parsed = parseDirectorJson(raw, "顺延重排待写章纲");
  if (!Array.isArray(parsed.chapters) || parsed.chapters.length === 0) {
    throw new StudioError("INVALID_MODEL_OUTPUT", "顺延调纲未返回有效章节列表，请重试。");
  }

  const replacements = new Map<number, ChapterBeatPlan>();
  const rawChapters = parsed.chapters.filter(
    (item): item is Record<string, unknown> => item !== null && typeof item === "object" && !Array.isArray(item),
  );
  const allOmitOrder = rawChapters.length === targets.length && rawChapters.every((item) => item.order === undefined);
  const explicitOrders = rawChapters
    .map((item) => item.order)
    .filter((ord): ord is number => typeof ord === "number" && Number.isFinite(ord));
  if (!allOmitOrder && new Set(explicitOrders).size !== explicitOrders.length) {
    throw new StudioError("INVALID_MODEL_OUTPUT", "顺延调纲返回了重复章序，已保留原蓝图与偏离提醒，请重试。");
  }
  for (let i = 0; i < targets.length; i += 1) {
    const orig = targets[i]!;
    const rawMatch = allOmitOrder
      ? rawChapters[i]
      : rawChapters.find((item) => item.order === orig.order);
    if (rawMatch === undefined) continue;
    replacements.set(
      orig.order,
      normalizeChapterPlan(rawMatch, orig.order, existingTitles, orig.phaseLabel, {
        chapterId: orig.chapterId,
        status: "planned",
        authorNote: orig.authorNote,
      }),
    );
  }
  if (replacements.size !== targets.length) {
    throw new StudioError("INVALID_MODEL_OUTPUT", "顺延调纲返回的章节不完整或章序不匹配，已保留原蓝图与偏离提醒，请重试。");
  }

  // 绝不改动任何 status === "drafted" 的已写章节，重读最新蓝图保留并发绑定的 chapterId/status，并清空 driftNotice
  if (session.isClosed()) throw new StudioError("WORKSPACE_CLOSED", "创作会话已断开。");
  const latestBp = session.store.getBlueprint() ?? blueprint;
  const plannedChapters = latestBp.plannedChapters.map((ch) => {
    if (ch.status !== "planned") return ch;
    const replacement = replacements.get(ch.order);
    if (replacement === undefined) return ch;
    return {
      ...replacement,
      ...(ch.chapterId !== undefined ? { chapterId: ch.chapterId } : {}),
      status: ch.status,
      ...(ch.authorNote !== undefined ? { authorNote: ch.authorNote } : {}),
    };
  });

  const nextBlueprint: StoryDirectorBlueprint = {
    ...latestBp,
    plannedChapters,
    driftNotice: null,
    updatedAt: Date.now(),
  };
  return session.store.saveBlueprint(nextBlueprint) ?? nextBlueprint;
}

/** 8. 重抽 4 套高点击商业书名与黄金前三行简介，写入 blueprint.titleCandidates 并落盘。 */
export async function regenerateTitleCandidates(
  session: StudioSession,
  input: {
    readonly profileId: string;
  },
): Promise<StoryDirectorBlueprint> {
  const blueprint = session.store.getBlueprint();
  if (blueprint === null) {
    throw new StudioError("NEEDS_REVIEW", "请先生成总导演立项蓝图。");
  }
  const profile = await session.resolveDirectorProfile(input.profileId);
  const preset = getWebNovelChannelPreset(blueprint.channel);
  const prevTitles = [
    blueprint.suggestedTitle,
    ...(blueprint.titleCandidates ?? []).map((c) => c.title),
  ];

  const system = [
    `你是番茄小说与起点中文网的爆款书名与简介包装专家，擅长「${preset.label}」赛道的高点击吸量包装。`,
    "请围绕当前作品的核心脑洞、卖点与金手指，一次性产出 4 套风格切角截然不同的高点击商业书名（6～18字）+ 黄金前三行商业简介（120～260字，开篇前三行直抛冲突反差与爽点悬念）。",
    "要求 4 套方案的书名必须与历史已生成书名明显区分，分别覆盖不同吸量切角（例如：倒计时/数字反差流、打脸爽感流、身份悬念流、脑洞吐槽流）。",
    "只输出严格 JSON 对象，不要附加解释；JSON 字符串内部如需引号请用中文「」或“”：",
    '{"titleCandidates":[{"title":"...","angleLabel":"数字反差流","synopsis":"..."},{"title":"...","angleLabel":"打脸爽感流","synopsis":"..."},{"title":"...","angleLabel":"身份悬念流","synopsis":"..."},{"title":"...","angleLabel":"脑洞反杀流","synopsis":"..."}]}',
  ].join("\n");

  const prompt = [
    `【核心脑洞】${blueprint.rawIdea}`,
    `【核心卖点】${blueprint.coreSellingPoint}`,
    blueprint.goldenFinger ? `【金手指/核心杠杆】${blueprint.goldenFinger}` : "",
    `【主要角色】\n${blueprint.entities.slice(0, 6).map((e) => `- ${e.name}（${e.roleLabel}）：${e.publicSummary}`).join("\n")}`,
    `【请避开以下已用书名，给出全新创意】\n${[...new Set(prevTitles)].join(" / ")}`,
  ].filter(Boolean).join("\n\n");

  const raw = await streamCloudText({
    profile,
    system,
    prompt,
    signal: session.directorSignal,
  });
  const parsed = parseDirectorJson(raw, "重抽书名与商业简介");
  const titleCandidates = normalizeTitleCandidates(parsed.titleCandidates);
  if (!titleCandidates || titleCandidates.length === 0) {
    throw new StudioError("INVALID_MODEL_OUTPUT", "未能生成有效的备选书名与简介方案，请重试。");
  }

  if (session.isClosed()) throw new StudioError("WORKSPACE_CLOSED", "创作会话已断开。");
  const latestBp = session.store.getBlueprint() ?? blueprint;
  const nextBlueprint: StoryDirectorBlueprint = {
    ...latestBp,
    titleCandidates,
    updatedAt: Date.now(),
  };
  return session.store.saveBlueprint(nextBlueprint) ?? nextBlueprint;
}

/** 9. 生成章末独立「作者有话说」（悬念求追读版 + 角色小剧场版），仅写入蓝图持久化，绝不写入 .md 正文。 */
export async function generateChapterAuthorNote(
  session: StudioSession,
  input: {
    readonly chapterId: string;
    readonly order: number;
    readonly profileId: string;
  },
): Promise<ChapterAuthorNote> {
  const doc = chapterDocument(session.repo, input.chapterId);
  const visibleBody = stripPrivateNoteLines(doc.body).trim();
  if (visibleBody.length === 0) {
    throw new StudioError("TARGET_REQUIRED", "本章暂无公开正文，无法生成作者有话说。");
  }
  const profile = await session.resolveDirectorProfile(input.profileId);
  const blueprint = session.store.getBlueprint();
  const preset = getWebNovelChannelPreset(blueprint?.channel ?? "urban_hook");
  const tailExcerpt = visibleBody.slice(-900);
  const nextPlan = blueprint?.plannedChapters.find((c) => c.order === input.order + 1);

  const system = [
    `你是「${preset.label}」赛道的网文人气作者运营助手。`,
    "请根据本章公开正文末尾与下章预告，撰写两版可直接粘贴到平台章末「作者有话说」的互动话术（不会写入小说正文）：",
    "1. hookAsk（悬念求追读版，50～140字）：紧扣本章末尾断章钩子，用自然接地气、略带俏皮的作者口吻拉高读者好奇心并顺势求追读/催更/投推荐票或月票，严禁剧透底牌；",
    "2. miniTheater（角色小剧场版，60～180字）：用本章出场角色的鲜明口吻写一段 2～4 句反差感/吐槽向趣味幕后彩蛋对话，提升粉丝粘性与评论区互动。",
    "只输出严格 JSON 对象，不要附加解释；JSON 字符串内部如需引号请用中文「」或“”：",
    '{"hookAsk":"...","miniTheater":"..."}',
  ].join("\n");

  const prompt = [
    blueprint ? `【书名】《${blueprint.suggestedTitle}》` : "",
    `【本章标题】《${doc.title}》（第 ${input.order} 章）`,
    `【本章末尾 900 字公开正文】\n${tailExcerpt}`,
    nextPlan ? `【下一章预告（仅供制造悬念，严禁剧透细节）】《${nextPlan.title}》｜看点方向：${nextPlan.corePayoff.slice(0, 100)}` : "",
  ].filter(Boolean).join("\n\n");

  const raw = await streamCloudText({
    profile,
    system,
    prompt,
    signal: session.directorSignal,
  });
  const parsed = parseDirectorJson(raw, "章末作者有话说");
  const hookAsk = nonempty(parsed.hookAsk, "悬念求追读话术", 1_500).trim();
  const miniTheater = nonempty(parsed.miniTheater, "角色小剧场", 1_500).trim();

  const authorNote: ChapterAuthorNote = {
    chapterId: doc.id,
    hookAsk,
    miniTheater,
    updatedAt: Date.now(),
  };

  if (session.isClosed()) {
    throw new StudioError("WORKSPACE_CLOSED", "创作会话已断开。");
  }

  // 若蓝图存在对应章规划则重读最新蓝图后持久化挂在 plan.authorNote 上（保留并发绑定的 chapterId/status，绝不写进 .md 正文文件）
  const latestBp = session.store.getBlueprint();
  if (latestBp !== null) {
    const matchIndex = latestBp.plannedChapters.findIndex(
      (plan) => plan.chapterId === doc.id || plan.order === input.order,
    );
    if (matchIndex >= 0) {
      const plannedChapters = latestBp.plannedChapters.map((plan, idx) =>
        idx === matchIndex ? { ...plan, authorNote } : plan,
      );
      session.store.saveBlueprint({
        ...latestBp,
        plannedChapters,
        updatedAt: Date.now(),
      });
    }
  }

  return authorNote;
}
