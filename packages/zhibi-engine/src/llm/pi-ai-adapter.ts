import {
  cleanupSessionResources,
  contentText,
  createProvider,
  envApiKeyAuth,
  type Api,
  type AssistantMessage,
  type Context,
  type Message,
  type Model,
  type MutableModels,
  type OpenAICompletionsCompat,
  type TextContent,
  type Tool,
  type ToolCall,
  type ToolResultMessage,
  type UserMessage,
} from "@earendil-works/pi-ai";
import * as anthropicApi from "@earendil-works/pi-ai/api/anthropic-messages";
import * as googleGenAiApi from "@earendil-works/pi-ai/api/google-generative-ai";
import * as openaiCompletionsApi from "@earendil-works/pi-ai/api/openai-completions";
import * as openaiResponsesApi from "@earendil-works/pi-ai/api/openai-responses";
import { builtinModels } from "@earendil-works/pi-ai/providers/all";
import type {
  CacheAlignedLlmRequest,
  LlmPort,
  LlmStreamDelta,
  ModelSpec,
  OpaqueTurn,
  TokenAndCacheUsage,
} from "../types.js";
import { sha256Hex16 } from "../utf16.js";

const RAW_PI_MESSAGE = Symbol("RAW_PI_MESSAGE");

interface PiBackedOpaqueTurn extends OpaqueTurn {
  readonly [RAW_PI_MESSAGE]: AssistantMessage;
}

export class ProviderTimeoutError extends Error {
  readonly phase: "ttft" | "idle";
  constructor(phase: "ttft" | "idle", timeoutMs: number) {
    super(
      phase === "ttft"
        ? `Cloud model timed out waiting for first token (${timeoutMs}ms)`
        : `Cloud model stream stalled with no chunks for ${timeoutMs}ms`,
    );
    this.name = "ProviderTimeoutError";
    this.phase = phase;
  }
}

export interface PiAiAdapterOptions {
  fetch?: typeof globalThis.fetch;
  onWirePayload?: (payload: unknown, spec: ModelSpec) => void;
}

export class PiAiAdapter implements LlmPort {
  private readonly models: MutableModels;
  private readonly activeAffinityKeys = new Set<string>();
  private readonly options: PiAiAdapterOptions;

  constructor(options: PiAiAdapterOptions = {}) {
    // 物理切断 pi-ai 默认回退读取 process.env 的路径，强制只走每次请求显式注入的 ctx.apiKey
    this.models = builtinModels({
      authContext: {
        env: async () => undefined,
        fileExists: async () => false,
      },
    });
    this.options = options;
  }

  private resolvePiModel(spec: ModelSpec): Model<Api> {
    const existing = this.models.getModel(spec.providerId, spec.modelId);
    if (existing && existing.baseUrl === spec.baseUrl && !spec.openaiCompat && !spec.customHeaders) {
      return existing;
    }

    const costRate = spec.pricingPerMillionUsd ?? {
      input: 0,
      output: 0,
      cacheRead: 0,
      cacheWrite: 0,
    };

    const isOfficialOpenAi = spec.baseUrl.includes("api.openai.com");
    const lowerId = spec.modelId.toLowerCase();
    const isDeepSeekFamily = lowerId.includes("deepseek-r1") || lowerId.includes("deepseek-reasoner") || lowerId.includes("deepseek");

    const compat: OpenAICompletionsCompat | undefined =
      spec.api === "openai-completions"
        ? {
            supportsStore: spec.openaiCompat?.supportsStore ?? isOfficialOpenAi,
            supportsDeveloperRole: spec.openaiCompat?.supportsDeveloperRole ?? isOfficialOpenAi,
            maxTokensField: spec.openaiCompat?.maxTokensField ?? (isOfficialOpenAi ? "max_completion_tokens" : "max_tokens"),
            thinkingFormat:
              spec.openaiCompat?.thinkingFormat ??
              (isDeepSeekFamily && spec.capabilities.supportsReasoning ? "deepseek" : undefined),
            requiresReasoningContentOnAssistantMessages:
              spec.openaiCompat?.requiresReasoningContentOnAssistantMessages ??
              (isDeepSeekFamily && spec.capabilities.supportsReasoning),
            supportsReasoningEffort: spec.openaiCompat?.supportsReasoningEffort,
            supportsStrictMode: spec.openaiCompat?.supportsStrictMode ?? spec.capabilities.supportsJsonSchemaSampling,
            promptCacheKeyMode: spec.openaiCompat?.promptCacheKeyMode,
            sendSessionAffinityHeaders: spec.openaiCompat?.sendSessionAffinityHeaders,
            sessionAffinityFormat: spec.openaiCompat?.sessionAffinityFormat,
            chatTemplateKwargs: spec.openaiCompat?.chatTemplateKwargs,
          }
        : undefined;

    const customModel: Model<Api> = {
      id: spec.modelId,
      name: spec.displayName,
      api: spec.api,
      provider: spec.providerId,
      baseUrl: spec.baseUrl,
      headers: spec.customHeaders ? { ...spec.customHeaders } : undefined,
      input: ["text"],
      reasoning: spec.capabilities.supportsReasoning,
      contextWindow: spec.capabilities.contextWindow,
      maxTokens: spec.capabilities.maxOutputTokens,
      cost: costRate,
      ...(compat ? { compat: compat as never } : {}),
    };

    const apiMap = {
      "anthropic-messages": anthropicApi,
      "openai-completions": openaiCompletionsApi,
      "openai-responses": openaiResponsesApi,
      "google-generative-ai": googleGenAiApi,
    };

    this.models.setProvider(
      createProvider({
        id: spec.providerId,
        name: spec.displayName,
        baseUrl: spec.baseUrl,
        auth: { apiKey: envApiKeyAuth(spec.displayName, []) },
        models: [customModel],
        api: apiMap,
      }),
    );

    const registered = this.models.getModel(spec.providerId, spec.modelId);
    if (!registered) {
      throw new Error(`Failed to register model "${spec.providerId}/${spec.modelId}" in PiAiAdapter`);
    }
    return registered;
  }

  async *stream(
    req: CacheAlignedLlmRequest,
    ctx: {
      runId: string;
      apiKey: string;
      disableContinuation?: boolean;
      ttftTimeoutMs?: number;
      idleChunkTimeoutMs?: number;
      signal: AbortSignal;
    },
  ): AsyncIterable<LlmStreamDelta> {
    if (ctx.apiKey.trim().length === 0) {
      throw new Error("MISSING_API_KEY: Cloud model request requires a non-empty decrypted API key");
    }

    const model = this.resolvePiModel(req.model);
    const isAnthropicApi = model.api === "anthropic-messages";
    const affinityKey = `zb_${sha256Hex16(req.cacheFamily)}`;
    const sessionId = isAnthropicApi ? ctx.runId : affinityKey;
    if (!isAnthropicApi) {
      this.activeAffinityKeys.add(affinityKey);
    }

    // 拆解 segments：book 放入 systemPrompt，其余非空段按序组成 UserMessage[0].content 并记录 chapter_checkpoint 真实下标
    let systemPrompt = "";
    const userBlocks: TextContent[] = [];
    let checkpointBlockIdx = -1;

    for (const seg of req.segments) {
      if (seg.id === "book") {
        systemPrompt = seg.text;
        continue;
      }
      if (seg.text.trim().length === 0) continue;
      if (seg.id === "chapter_checkpoint") {
        checkpointBlockIdx = userBlocks.length;
      }
      userBlocks.push({ type: "text", text: seg.text });
    }

    if (userBlocks.length === 0) {
      userBlocks.push({ type: "text", text: "请按当前指令执行。" });
    }

    const messages: Message[] = [
      {
        role: "user",
        content: userBlocks,
        timestamp: Date.now(),
      } satisfies UserMessage,
    ];

    for (const turn of req.transcript) {
      const backed = turn.assistant as PiBackedOpaqueTurn;
      const rawAssistant = backed[RAW_PI_MESSAGE];
      if (!rawAssistant) {
        throw new Error("OpaqueTurn missing native Pi AssistantMessage backing");
      }
      messages.push(rawAssistant);
      for (const tr of turn.toolResults) {
        const resultMsg: ToolResultMessage = {
          role: "toolResult",
          toolCallId: tr.toolCallId,
          toolName: tr.toolName,
          content: [{ type: "text", text: tr.contentText }],
          isError: tr.isError,
          timestamp: Date.now(),
        };
        messages.push(resultMsg);
      }
    }

    const tools: Tool[] = req.tools.map((t) => ({
      name: t.name,
      description: t.description,
      parameters: t.parametersJsonSchema,
      ...(t.strictJsonSchema === "prefer"
        ? { constrainedSampling: { type: "json_schema" as const, strict: "prefer" as const } }
        : {}),
    }));

    const piContext: Context = {
      ...(systemPrompt.trim().length > 0 ? { systemPrompt } : {}),
      messages,
      ...(tools.length > 0 ? { tools } : {}),
    };

    const ttftMs =
      ctx.ttftTimeoutMs ?? (req.model.capabilities.supportsReasoning ? 25_000 : 12_000);
    const idleMs = ctx.idleChunkTimeoutMs ?? 20_000;

    const watchdogAbort = new AbortController();
    let timeoutReason: ProviderTimeoutError | null = null;
    let sawFirstChunk = false;
    let timer: ReturnType<typeof setTimeout> | undefined;

    const armTimer = (ms: number, phase: "ttft" | "idle") => {
      if (timer !== undefined) clearTimeout(timer);
      timer = setTimeout(() => {
        timeoutReason = new ProviderTimeoutError(phase, ms);
        watchdogAbort.abort(timeoutReason);
      }, ms);
    };

    const onCallerAbort = () => watchdogAbort.abort(ctx.signal.reason);
    ctx.signal.addEventListener("abort", onCallerAbort, { once: true });
    armTimer(ttftMs, "ttft");

    try {
      const eventStream = this.models.streamSimple(model, piContext, {
        apiKey: ctx.apiKey,
        sessionId,
        disableContinuation: ctx.disableContinuation,
        cacheRetention: req.model.cacheRetention ?? "short",
        temperature: req.model.temperature,
        maxTokens: req.model.capabilities.maxOutputTokens,
        reasoning:
          req.model.thinkingLevel && req.model.thinkingLevel !== "off"
            ? req.model.thinkingLevel
            : undefined,
        samplingParams: req.model.extraSamplingParams
          ? { ...req.model.extraSamplingParams }
          : undefined,
        toolChoice: tools.length > 0 ? "auto" : undefined,
        signal: watchdogAbort.signal,
        fetch: this.options.fetch,
        onPayload: (raw) => {
          let payload = raw;
          if (isAnthropicApi) {
            payload = rewriteAnthropicBreakpoints(raw, checkpointBlockIdx);
          }
          this.options.onWirePayload?.(payload, req.model);
          return payload;
        },
      });

      for await (const ev of eventStream) {
        if (!sawFirstChunk && ev.type !== "start") {
          sawFirstChunk = true;
        }
        armTimer(idleMs, "idle");

        if (ev.type === "thinking_delta") {
          yield { type: "thinking_delta", text: ev.delta };
        } else if (ev.type === "text_delta") {
          yield { type: "text_delta", text: ev.delta };
        } else if (ev.type === "toolcall_delta") {
          const block = ev.partial.content[ev.contentIndex];
          if (block && block.type === "toolCall") {
            yield {
              type: "tool_call_delta",
              callId: block.id,
              toolName: block.name,
              argsJsonDelta: ev.delta,
            };
          }
        } else if (ev.type === "done") {
          if (ev.reason === "deferred") {
            throw new Error("Unexpected deferred stopReason on synchronous stream");
          }
          yield {
            type: "turn_complete",
            turn: wrapAssistantMessage(ev.message),
            stopReason: ev.reason,
            usage: mapUsage(ev.message.usage),
          };
        } else if (ev.type === "error") {
          if (timeoutReason) throw timeoutReason;
          if (ctx.signal.aborted) {
            throw new Error("ABORTED");
          }
          throw new Error(ev.error.errorMessage ?? `Provider stream failed (${ev.reason})`);
        }
      }
    } catch (err) {
      if (timeoutReason) throw timeoutReason;
      throw err;
    } finally {
      if (timer !== undefined) clearTimeout(timer);
      ctx.signal.removeEventListener("abort", onCallerAbort);
      if (isAnthropicApi) {
        cleanupSessionResources(ctx.runId);
      }
    }
  }

  close(): void {
    for (const key of this.activeAffinityKeys) {
      cleanupSessionResources(key);
    }
    this.activeAffinityKeys.clear();
  }
}

/**
 * Anthropic 8 象限全清扫断点校准（经 Claude 4.6/5.5 × API Key/OAuth × 多轮工具实机验证）：
 * 总断点数恒为 tools(0|1) + system(1) + checkpoint(1) <= 3，且无损保留 ttl: "1h"。
 */
export function rewriteAnthropicBreakpoints(raw: unknown, checkpointBlockIdx: number): unknown {
  const p = raw as {
    system?: Array<{ cache_control?: Record<string, unknown> }>;
    messages?: Array<{ content?: Array<{ cache_control?: Record<string, unknown> }> }>;
  };
  let tpl: Record<string, unknown> = { type: "ephemeral" };

  if (Array.isArray(p.system)) {
    for (let i = 0; i < p.system.length; i++) {
      const cc = p.system[i]?.cache_control;
      if (cc) {
        tpl = cc;
        if (i < p.system.length - 1) {
          delete p.system[i]!.cache_control;
        }
      }
    }
  }

  for (const msg of p.messages ?? []) {
    if (Array.isArray(msg.content)) {
      for (const block of msg.content) {
        if (block?.cache_control) {
          tpl = block.cache_control;
          delete block.cache_control;
        }
      }
    }
  }

  const firstContent = p.messages?.[0]?.content;
  if (checkpointBlockIdx >= 0 && Array.isArray(firstContent) && firstContent[checkpointBlockIdx]) {
    firstContent[checkpointBlockIdx]!.cache_control = tpl;
  }
  return p;
}

function wrapAssistantMessage(message: AssistantMessage): PiBackedOpaqueTurn {
  const toolCalls = message.content
    .filter((b): b is ToolCall => b.type === "toolCall")
    .map((tc) => ({
      id: tc.id,
      name: tc.name,
      args: (tc.arguments ?? {}) as Record<string, unknown>,
      ...(tc.argumentsError !== undefined ? { argumentsError: tc.argumentsError } : {}),
    }));

  return {
    __brand: "OpaqueTurn",
    text: contentText(
      message.content.filter((b): b is TextContent => b.type === "text"),
      "\n",
    ),
    toolCalls,
    [RAW_PI_MESSAGE]: message,
  };
}

function mapUsage(u: AssistantMessage["usage"]): TokenAndCacheUsage {
  return {
    inputTokens: u.input,
    outputTokens: u.output,
    ...(u.reasoning !== undefined ? { reasoningTokens: u.reasoning } : {}),
    cacheReadTokens: u.cacheRead,
    cacheWriteTokens: u.cacheWrite,
    totalTokens: u.totalTokens,
    estimatedCostUsd: u.cost.total,
  };
}
