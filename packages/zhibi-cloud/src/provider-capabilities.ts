import { createHash } from "node:crypto";
import { clampThinkingLevel, type Model } from "@earendil-works/pi-ai";
import type { AnthropicEffort, AnthropicOptions } from "@earendil-works/pi-ai/api/anthropic-messages";
import { clampThinkingBudgetToAnswerRoom, thinkingBudgetForLevel } from "@earendil-works/pi-ai/api/simple-options";
import { ANTHROPIC_MODELS } from "@earendil-works/pi-ai/providers/anthropic.models";
import { OPENAI_MODELS } from "@earendil-works/pi-ai/providers/openai.models";
import type { ApprovedRequest } from "@zhibi/narrative";
import type { BoundProfile } from "./index.js";

const EFFORTS = ["minimal", "low", "medium", "high", "xhigh", "max"] as const;
export type ReasoningEffort = typeof EFFORTS[number];

const MIN_ANTHROPIC_THINKING_BUDGET = 1024;
const MIN_ANTHROPIC_ANSWER_TOKENS = 256;
const MIN_ANTHROPIC_BUDGET_MAX_OUTPUT_TOKENS = MIN_ANTHROPIC_THINKING_BUDGET + MIN_ANTHROPIC_ANSWER_TOKENS; // 1280

export interface ReasoningDispatch {
  enabled: boolean;
  reasoningEffort?: ReasoningEffort;
  forceAdaptiveThinking?: boolean;
  anthropicOptions?: Pick<AnthropicOptions,
    "thinkingEnabled" | "effort" | "thinkingDisplay" | "interleavedThinking" | "thinkingBudgetTokens">;
}

// 只取锁版模型目录的思考能力，端点、凭据、缓存与会话仍由本轮绑定。
const SNAPSHOT_DATE_SUFFIX = /-(?:\d{8}|\d{4}-\d{2}-\d{2})$/u;
const CLAUDE_BY_ID = new Map<string, Model<"anthropic-messages">>(
  Object.values(ANTHROPIC_MODELS).map((model) => [model.id, model]),
);
// 排除未声明 reasoning 的同名决策模型，避免覆盖 gpt-6-luna 等聊天模型。
const OPENAI_BY_ID = new Map<string, Model<any>>(
  Object.values(OPENAI_MODELS)
    .filter((model) => typeof model.reasoning === "boolean")
    .map((model) => [model.id, model]),
);

function anthropicEffort(model: Model<"anthropic-messages"> | undefined, level: ReasoningEffort): AnthropicEffort {
  const mapped = model?.thinkingLevelMap?.[level];
  if (mapped === "low" || mapped === "medium" || mapped === "high" || mapped === "xhigh" || mapped === "max") {
    return mapped;
  }
  if (mapped === null) return level === "minimal" ? "low" : "high";
  if (level === "minimal") return "low";
  return level === "xhigh" || level === "max" ? "high" : level;
}

export function resolveReasoningDispatch(
  profile: BoundProfile,
  api: "anthropic-messages" | "openai-completions" | "openai-responses",
  request: ApprovedRequest,
): ReasoningDispatch | null {
  const { reasoningEffort, maxOutputTokens } = profile;
  if (reasoningEffort === undefined) return { enabled: false };
  if (!EFFORTS.includes(reasoningEffort)) return null;

  if (profile.kind === "openai") {
    const openaiModel = OPENAI_BY_ID.get(profile.model) ?? OPENAI_BY_ID.get(profile.model.replace(SNAPSHOT_DATE_SUFFIX, ""));
    if (!openaiModel) return { enabled: true, reasoningEffort };
    if (openaiModel.reasoning === false) return null;
    const clamped = clampThinkingLevel(openaiModel, reasoningEffort);
    if (clamped === "off") return null;
    return { enabled: true, reasoningEffort: clamped };
  }

  // 网关的工具续轮可能要求重放 reasoning_content，本轮审批不包含此类内容。
  if (profile.kind === "compatible" && (request.tools || request.turns.length !== 0)) return { enabled: false };
  if (api !== "anthropic-messages") return { enabled: true, reasoningEffort };
  if (!Number.isSafeInteger(maxOutputTokens) || maxOutputTokens < 1) return null;

  const model = CLAUDE_BY_ID.get(profile.model) ?? CLAUDE_BY_ID.get(profile.model.replace(SNAPSHOT_DATE_SUFFIX, ""));
  const effort = anthropicEffort(model, reasoningEffort);
  const forceAdaptiveThinking = model?.compat?.forceAdaptiveThinking === true;
  const anthropicOptions: AnthropicOptions = {
    thinkingEnabled: true, effort, thinkingDisplay: "omitted", interleavedThinking: false,
  };
  if (!forceAdaptiveThinking) {
    if (maxOutputTokens < MIN_ANTHROPIC_BUDGET_MAX_OUTPUT_TOKENS) return null;
    const budget = clampThinkingBudgetToAnswerRoom(thinkingBudgetForLevel(effort), maxOutputTokens);
    anthropicOptions.thinkingBudgetTokens = Math.max(
      MIN_ANTHROPIC_THINKING_BUDGET, Math.min(budget, maxOutputTokens - MIN_ANTHROPIC_ANSWER_TOKENS),
    );
  }
  return { enabled: true, reasoningEffort: effort, forceAdaptiveThinking, anthropicOptions };
}

export function computeApprovedPrefixHash(profileId: string, request: ApprovedRequest): string {
  return createHash("sha256").update(JSON.stringify([profileId, request.system, request.prompt])).digest("hex");
}

export function defaultStreamTimeoutMs(effort: ReasoningEffort | undefined): number {
  return effort === "max" || effort === "xhigh" || effort === "high" ? 600_000 : 60_000;
}
