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

export const ANTHROPIC_MAX_CACHE_BREAKPOINTS = 4;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function hasCacheControl(value: unknown): value is Record<string, unknown> {
  return isRecord(value) && value.cache_control !== undefined;
}

function stripCacheControl(block: Record<string, unknown>): Record<string, unknown> {
  const { cache_control: _dropped, ...rest } = block;
  return rest;
}

/**
 * Anthropic 单次请求最多允许 4 个 cache_control 断点。
 * 超出上限时优先保留最后一个工具定义、最后一个系统块与最新的消息断点，不原地修改入参。
 */
export function clampAnthropicCacheBreakpoints(
  payload: unknown,
  maxBreakpoints = ANTHROPIC_MAX_CACHE_BREAKPOINTS,
): Record<string, unknown> | undefined {
  if (!isRecord(payload)) return undefined;
  const limit = Number.isSafeInteger(maxBreakpoints) && maxBreakpoints >= 0 ? maxBreakpoints : ANTHROPIC_MAX_CACHE_BREAKPOINTS;

  const toolIndices: number[] = [];
  if (Array.isArray(payload.tools)) {
    for (let i = 0; i < payload.tools.length; i += 1) {
      if (hasCacheControl(payload.tools[i])) toolIndices.push(i);
    }
  }

  const systemIndices: number[] = [];
  if (Array.isArray(payload.system)) {
    for (let i = 0; i < payload.system.length; i += 1) {
      if (hasCacheControl(payload.system[i])) systemIndices.push(i);
    }
  }

  const messageLocations: { readonly messageIndex: number; readonly blockIndex: number }[] = [];
  if (Array.isArray(payload.messages)) {
    for (let m = 0; m < payload.messages.length; m += 1) {
      const msg = payload.messages[m];
      if (!isRecord(msg) || !Array.isArray(msg.content)) continue;
      for (let b = 0; b < msg.content.length; b += 1) {
        if (hasCacheControl(msg.content[b])) {
          messageLocations.push({ messageIndex: m, blockIndex: b });
        }
      }
    }
  }

  const total = toolIndices.length + systemIndices.length + messageLocations.length;
  if (total <= limit) return undefined;

  const keptTools = new Set<number>();
  const keptSystem = new Set<number>();
  const keptMessages = new Set<string>();
  let remaining = limit;

  if (remaining > 0 && toolIndices.length > 0) {
    keptTools.add(toolIndices[toolIndices.length - 1]!);
    remaining -= 1;
  }
  if (remaining > 0 && systemIndices.length > 0) {
    keptSystem.add(systemIndices[systemIndices.length - 1]!);
    remaining -= 1;
  }
  for (let i = messageLocations.length - 1; i >= 0 && remaining > 0; i -= 1) {
    const loc = messageLocations[i]!;
    keptMessages.add(`${loc.messageIndex}:${loc.blockIndex}`);
    remaining -= 1;
  }
  for (let i = systemIndices.length - 2; i >= 0 && remaining > 0; i -= 1) {
    keptSystem.add(systemIndices[i]!);
    remaining -= 1;
  }
  for (let i = toolIndices.length - 2; i >= 0 && remaining > 0; i -= 1) {
    keptTools.add(toolIndices[i]!);
    remaining -= 1;
  }

  const next: Record<string, unknown> = { ...payload };
  if (Array.isArray(payload.tools) && toolIndices.length > 0) {
    next.tools = payload.tools.map((tool, i) =>
      hasCacheControl(tool) && !keptTools.has(i) ? stripCacheControl(tool) : tool,
    );
  }
  if (Array.isArray(payload.system) && systemIndices.length > 0) {
    next.system = payload.system.map((block, i) =>
      hasCacheControl(block) && !keptSystem.has(i) ? stripCacheControl(block) : block,
    );
  }
  if (Array.isArray(payload.messages) && messageLocations.length > 0) {
    next.messages = payload.messages.map((msg, m) => {
      if (!isRecord(msg) || !Array.isArray(msg.content)) return msg;
      let changed = false;
      const content = msg.content.map((block, b) => {
        if (hasCacheControl(block) && !keptMessages.has(`${m}:${b}`)) {
          changed = true;
          return stripCacheControl(block);
        }
        return block;
      });
      return changed ? { ...msg, content } : msg;
    });
  }
  return next;
}
