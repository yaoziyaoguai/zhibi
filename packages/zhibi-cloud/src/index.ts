import type { ApprovedRequest } from "@zhibi/narrative";
import type { AssistantMessage, Message, Model, StreamOptions as ProviderStreamOptions, Tool, Usage } from "@earendil-works/pi-ai";
import { stream as anthropic } from "@earendil-works/pi-ai/api/anthropic-messages";
import { stream as completions } from "@earendil-works/pi-ai/api/openai-completions";
import { stream as responses } from "@earendil-works/pi-ai/api/openai-responses";
import { normalizeContext } from "@earendil-works/pi-ai/utils/transcript";
import {
  clampAnthropicCacheBreakpoints, defaultStreamTimeoutMs, resolveReasoningDispatch, type ReasoningDispatch, type ReasoningEffort,
} from "./provider-capabilities.js";
import { resolveEndpoint, scopedFetch } from "./transport.js";

export {
  computeApprovedPrefixHash, defaultStreamTimeoutMs, resolveReasoningDispatch, type ReasoningEffort,
} from "./provider-capabilities.js";

export type CloudProfileKind = "openai" | "anthropic" | "compatible";

export interface BoundProfile {
  id: string;
  kind: CloudProfileKind;
  baseUrl: string;
  model: string;
  apiKey: string;
  contextWindow: number;
  maxOutputTokens: number;
  reasoningEffort?: ReasoningEffort;
}

export interface StreamOptions {
  /** 在实际发送前同步复核授权，抛出异常即阻止本轮出站。 */
  readonly beforeSend?: () => void;
  /** 模型输出思考增量时回调，用于刷新等待态心跳，不产出额外 CloudEvent。 */
  readonly onThinking?: () => void;
  /** 可选前缀断点缓存策略；缺省为 "none"，仅对 Anthropic 原生消息生效。 */
  readonly cacheRetention?: "none" | "short" | "long";
  fetch?: typeof globalThis.fetch;
  ttftTimeoutMs?: number;
  idleChunkTimeoutMs?: number;
}

export type CloudStreamOptions = StreamOptions;

export interface CloudUsage {
  inputTokens: number;
  outputTokens: number;
  reasoningTokens?: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  totalTokens: number;
}

type Round = {
  type: "round";
  reason: "stop" | "toolUse" | "length" | "aborted" | "timeout" | "error";
  calls: readonly { id: string; query: string }[];
  usage: CloudUsage | null;
};

export type CloudEvent = { type: "delta"; text: string } | Round;

// 与书端口的 find({ kind: "text" }) 查询边界一致。
const MAX_QUERY_LENGTH = 1024;
const FIND_SOURCE: Tool = {
  name: "find_source",
  description: "查找与关键词有关、当前获准引用的正式书稿原句。",
  parameters: {
    type: "object",
    properties: { query: { type: "string", minLength: 1, maxLength: MAX_QUERY_LENGTH } },
    required: ["query"],
    additionalProperties: false,
  },
};

type ProviderModel = Model<"anthropic-messages"> | Model<"openai-completions"> | Model<"openai-responses">;

function makeModel(
  profile: BoundProfile,
  { baseUrl, api }: NonNullable<ReturnType<typeof resolveEndpoint>>,
  dispatch: ReasoningDispatch,
): ProviderModel {
  const common = {
    id: profile.model,
    name: profile.model,
    provider: profile.kind,
    baseUrl,
    input: ["text" as const],
    reasoning: dispatch.enabled,
    contextWindow: profile.contextWindow,
    maxTokens: profile.maxOutputTokens,
    // 自定义模型没有已核实的价格，费用不属于本模块的返回契约。
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
  };
  if (api === "anthropic-messages") {
    return { ...common, api, compat: { supportsMessageThreads: false, forceAdaptiveThinking: dispatch.forceAdaptiveThinking } };
  }
  if (api === "openai-responses") {
    return { ...common, api, compat: { promptCacheKeyMode: "disabled", supportsMaxOutputTokens: true } };
  }
  const official = profile.kind === "openai";
  return {
    ...common,
    api: "openai-completions",
    compat: {
      supportsStore: official,
      // 兼容网关统一透传 reasoning_effort，避免 SDK 按域名省略或改写该字段。
      supportsReasoningEffort: true,
      thinkingFormat: "openai",
      maxTokensField: official ? "max_completion_tokens" : "max_tokens",
      supportsUsageInStreaming: true,
      supportsFinishReason: true,
      promptCacheKeyMode: "disabled",
      sendSessionAffinityHeaders: false,
    },
  };
}

// DeepSeek 混合/默认思考模型在未启用推理或工具续轮时需显式关闭思考，避免配额饥饿与工具续轮缺少 reasoning_content 报 400。
const DEEPSEEK_DEFAULT_THINKING_MODEL = /^(?:[^/]+\/)?deepseek-(?:flash|v4|reasoner)(?:$|-)/iu;

function approvedContext(request: ApprovedRequest, model: ProviderModel) {
  const timestamp = Date.now();
  const messages: Message[] = [{ role: "user", content: request.prompt, timestamp }];
  // 不保留上一轮原生消息、思考签名或回复 ID。每次仅按重新获准的调用和结果重建。
  for (const { calls, results } of request.turns) {
    messages.push({
      role: "assistant", api: model.api, provider: model.provider, model: model.id, timestamp,
      content: calls.map(({ id, query }) => ({ type: "toolCall", id, name: FIND_SOURCE.name, arguments: { query } })),
      stopReason: "toolUse",
      usage: {
        input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0,
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
      },
    });
    for (const { id, text } of results) {
      messages.push({
        role: "toolResult", toolCallId: id, toolName: FIND_SOURCE.name,
        content: [{ type: "text", text }], isError: false, timestamp,
      });
    }
  }
  return normalizeContext({
    systemPrompt: request.system,
    messages,
    tools: request.tools || (request.turns.length > 0 && model.api === "openai-completions") ? [FIND_SOURCE] : [],
  });
}

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function count(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

// pi-ai 的缺省 usage 全为 0。以原始事件验证是否实际报告了计数，再使用 SDK 拆分的缓存用量。
class ProviderReport {
  private reported = false;
  private total?: number;
  private anthropicInput = false;
  private anthropicStarted = false;
  private anthropicEnded = false;
  private refused = false;

  observe(event: unknown, api: string): void {
    if (!record(event)) return;
    if (api === "anthropic-messages") {
      if (event.type === "message_start" && record(event.message)) {
        this.anthropicStarted = true;
        this.anthropicInput = record(event.message.usage) && count(event.message.usage.input_tokens);
      } else if (event.type === "message_delta" && record(event.usage)) {
        if (event.usage.input_tokens != null) this.anthropicInput = count(event.usage.input_tokens);
        this.reported = this.anthropicInput && count(event.usage.output_tokens);
      } else if (event.type === "message_stop") {
        this.anthropicEnded = true;
      }
      return;
    }
    if (api === "openai-responses") {
      if (event.type === "response.refusal.delta" || event.type === "response.refusal.done") this.refused = true;
      if ((event.type === "response.completed" || event.type === "response.incomplete") && record(event.response) && record(event.response.usage)) {
        const usage = event.response.usage;
        this.reported = count(usage.input_tokens) && count(usage.output_tokens);
        this.total = count(usage.total_tokens) ? usage.total_tokens : undefined;
      }
      return;
    }
    const choice = Array.isArray(event.choices) ? event.choices[0] : undefined;
    if (record(choice) && record(choice.delta) && choice.delta.refusal) this.refused = true;
    const usage = event.usage == null && record(choice) ? choice.usage : event.usage;
    if (record(usage)) {
      this.reported = count(usage.prompt_tokens) && count(usage.completion_tokens);
      this.total = count(usage.total_tokens) ? usage.total_tokens : undefined;
    }
  }

  read(usage: Usage): CloudUsage | null {
    if (!this.reported) return null;
    const result = {
      inputTokens: usage.input, outputTokens: usage.output,
      ...(count(usage.reasoning) && usage.reasoning > 0 ? { reasoningTokens: usage.reasoning } : {}),
      cacheReadTokens: usage.cacheRead, cacheWriteTokens: usage.cacheWrite,
      totalTokens: this.total === undefined ? usage.totalTokens : this.total,
    };
    return Object.values(result).every(count) ? result : null;
  }

  accepts(message: AssistantMessage): boolean {
    if (message.api === "anthropic-messages") {
      return this.anthropicStarted && this.anthropicEnded && message.rawStopReason !== "pause_turn";
    }
    return !this.refused;
  }
}

function toolQuery(raw: string): string | null {
  // SDK 可修复部分非法 JSON。查据只接受原始分片能严格解析出的唯一参数。
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch (error) {
    if (error instanceof SyntaxError) return null;
    throw error;
  }
  if (!record(value) || Object.keys(value).length !== 1 || typeof value.query !== "string") return null;
  const { query } = value;
  if (query.length > MAX_QUERY_LENGTH || query.includes("\0") || query.trim() === "") return null;
  return query;
}

export async function* stream(
  request: ApprovedRequest,
  profile: BoundProfile,
  signal?: AbortSignal,
  options?: StreamOptions,
): AsyncIterable<CloudEvent> {
  const round: Round = { type: "round", reason: "error", calls: [], usage: null };
  if (signal?.aborted) {
    yield { ...round, reason: "aborted" };
    return;
  }
  const endpoint = resolveEndpoint(profile);
  if (endpoint === null || typeof profile.apiKey !== "string" || !/^[!-~]+$/u.test(profile.apiKey)
    || (endpoint.api === "openai-responses" && !profile.apiKey.startsWith("sk-"))
    || profile.model.trim() === ""
    || (profile.kind === "anthropic" && profile.apiKey.includes("sk-ant-oat"))) {
    yield round;
    return;
  }
  const dispatch = resolveReasoningDispatch(profile, endpoint.api, request);
  if (dispatch === null) {
    yield round;
    return;
  }
  const model = makeModel(profile, endpoint, dispatch);
  const context = approvedContext(request, model);
  const { fetch: transport, ttftTimeoutMs, idleChunkTimeoutMs } = options ?? {};
  const controller = new AbortController();
  const cancel = () => controller.abort();
  signal?.addEventListener("abort", cancel, { once: true });
  // MAX 实测在收到 HTTP 200 后，6,144 个推理 token 用了约 105 秒，之后才可能出现正文。
  const defaultTimeoutMs = defaultStreamTimeoutMs(dispatch.reasoningEffort);
  let timedOut = false;
  const timeout = () => {
    timedOut = true;
    controller.abort();
  };
  let timer = setTimeout(timeout, ttftTimeoutMs ?? defaultTimeoutMs);
  const report = new ProviderReport();
  const providerOptions: ProviderStreamOptions = {
    apiKey: profile.apiKey,
    maxTokens: profile.maxOutputTokens,
    maxRetries: 0,
    cacheRetention: "none",
    disableContinuation: true,
    signal: controller.signal,
    fetch: scopedFetch(endpoint, profile, controller.signal, transport, options?.beforeSend),
    onProviderStreamEvent: (data) => report.observe(data, model.api),
  };
  try {
    const openAiOptions = { ...providerOptions, reasoningEffort: dispatch.reasoningEffort };
    const completionsOptions = {
      ...openAiOptions,
      onPayload: (payload: unknown) => {
        if (!record(payload)) return undefined;
        let next: Record<string, unknown> | undefined;
        if (!request.tools && request.turns.length > 0) {
          next = { ...payload, tool_choice: "none" };
        }
        if (
          profile.kind === "compatible"
          && !dispatch.enabled
          && DEEPSEEK_DEFAULT_THINKING_MODEL.test(profile.model.trim())
        ) {
          next = { ...(next ?? payload), thinking: { type: "disabled" } };
        }
        return next;
      },
    };
    const anthropicCacheRetention: "none" | "short" | "long" = model.api === "anthropic-messages"
      && (options?.cacheRetention === "short" || options?.cacheRetention === "long")
      ? options.cacheRetention
      : "none";
    const anthropicOptions = {
      ...providerOptions,
      ...dispatch.anthropicOptions,
      cacheRetention: anthropicCacheRetention,
      ...(anthropicCacheRetention === "none" ? {} : {
        onPayload: (payload: unknown) => clampAnthropicCacheBreakpoints(payload),
      }),
    };
    const events = model.api === "anthropic-messages" ? anthropic(model, context, anthropicOptions)
      : model.api === "openai-responses" ? responses(model, context, openAiOptions) : completions(model, context, completionsOptions);
    const calls: { id: string; query: string }[] = [];
    const usedIds = new Set(request.turns.flatMap((turn) => turn.calls.map(({ id }) => id)));
    const argumentsByIndex = new Map<number, string>();
    for await (const event of events) {
      if (event.type === "error") {
        round.usage = report.read(event.error.usage);
        break;
      }
      if (controller.signal.aborted) break;
      if (event.type === "text_delta" || event.type === "toolcall_delta" || event.type === "thinking_delta") {
        if (typeof event.delta !== "string") break;
        clearTimeout(timer);
        timer = setTimeout(timeout, idleChunkTimeoutMs ?? defaultTimeoutMs);
        if (event.type === "thinking_delta") {
          options?.onThinking?.();
        }
      }
      if (event.type === "text_delta") {
        yield { type: "delta", text: event.delta };
      } else if (event.type === "toolcall_start") {
        argumentsByIndex.set(event.contentIndex, "");
      } else if (event.type === "toolcall_delta") {
        argumentsByIndex.set(event.contentIndex, argumentsByIndex.get(event.contentIndex)! + event.delta);
      } else if (event.type === "toolcall_end") {
        const { id, name, argumentsError } = event.toolCall;
        if (typeof id !== "string") continue;
        const query = toolQuery(argumentsByIndex.get(event.contentIndex)!);
        // Responses SDK 把调用 ID 与输出项 ID 拼接。只回传匹配工具结果所需的调用 ID。
        const callId = model.api === "openai-responses" ? id.replace(/\|.*$/u, "") : id;
        if (query !== null && name === FIND_SOURCE.name && argumentsError === undefined
          && /^[a-zA-Z0-9_-]+$/u.test(callId) && !usedIds.has(callId)) {
          usedIds.add(callId);
          calls.push({ id: callId, query });
        }
      } else if (event.type === "done") {
        round.usage = report.read(event.message.usage);
        if (!report.accepts(event.message)) break;
        if (event.reason === "length") {
          round.reason = "length";
        } else if (event.reason === "stop" && argumentsByIndex.size === 0) {
          round.reason = "stop";
        } else if (event.reason === "toolUse" && request.tools && calls.length > 0 && calls.length === argumentsByIndex.size) {
          round.reason = "toolUse";
          round.calls = calls;
        }
        break;
      }
    }
    if (controller.signal.aborted) round.reason = timedOut ? "timeout" : "aborted";
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", cancel);
    controller.abort();
  }
  yield round;
}
