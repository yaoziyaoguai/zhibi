import type {
  CacheAlignedLlmRequest,
  LlmPort,
  LlmStreamDelta,
  OpaqueTurn,
  TokenAndCacheUsage,
} from "../types.js";

export interface ScriptedStepReply {
  thinkingChunks?: string[];
  textChunks?: string[];
  toolCalls?: ReadonlyArray<{
    id: string;
    name: string;
    /** 支持按多个分片流式推送 JSON 文本以端到端验证 StreamingJsonParser */
    rawJsonChunks?: string[];
    args: Record<string, unknown>;
    argumentsError?: string;
  }>;
  usage?: Partial<TokenAndCacheUsage>;
  throwError?: Error;
}

/**
 * 确定性离线测试适配器：完整记录每次出站四段载荷与 OpaqueTurn 引用身份，支持多轮工具流式分片模拟。
 */
export class ScriptedLlmAdapter implements LlmPort {
  readonly capturedRequests: CacheAlignedLlmRequest[] = [];
  private readonly queue: Array<
    (req: CacheAlignedLlmRequest, stepIdx: number) => ScriptedStepReply | Promise<ScriptedStepReply>
  > = [];

  enqueueReply(
    replyOrFn:
      | ScriptedStepReply
      | ((req: CacheAlignedLlmRequest, stepIdx: number) => ScriptedStepReply | Promise<ScriptedStepReply>),
  ): this {
    if (typeof replyOrFn === "function") {
      this.queue.push(replyOrFn);
    } else {
      this.queue.push(() => replyOrFn);
    }
    return this;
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
    this.capturedRequests.push(req);
    ctx.signal.throwIfAborted();
    const handler = this.queue.shift();
    if (!handler) {
      throw new Error(`ScriptedLlmAdapter queue exhausted on request #${this.capturedRequests.length}`);
    }
    const reply = await handler(req, this.capturedRequests.length - 1);
    if (reply.throwError) {
      throw reply.throwError;
    }

    for (const t of reply.thinkingChunks ?? []) {
      ctx.signal.throwIfAborted();
      yield { type: "thinking_delta", text: t };
    }

    let fullText = "";
    for (const chunk of reply.textChunks ?? []) {
      ctx.signal.throwIfAborted();
      fullText += chunk;
      yield { type: "text_delta", text: chunk };
    }

    const toolCalls = reply.toolCalls ?? [];
    for (const tc of toolCalls) {
      const jsonChunks = tc.rawJsonChunks ?? [JSON.stringify(tc.args)];
      for (const delta of jsonChunks) {
        ctx.signal.throwIfAborted();
        yield {
          type: "tool_call_delta",
          callId: tc.id,
          toolName: tc.name,
          argsJsonDelta: delta,
        };
      }
    }

    const turn: OpaqueTurn = {
      __brand: "OpaqueTurn",
      text: fullText,
      toolCalls: toolCalls.map((tc) => ({
        id: tc.id,
        name: tc.name,
        args: tc.args,
        ...(tc.argumentsError !== undefined ? { argumentsError: tc.argumentsError } : {}),
      })),
    };

    const usage: TokenAndCacheUsage = {
      inputTokens: reply.usage?.inputTokens ?? 500,
      outputTokens: reply.usage?.outputTokens ?? 120,
      ...(reply.usage?.reasoningTokens !== undefined
        ? { reasoningTokens: reply.usage.reasoningTokens }
        : {}),
      cacheReadTokens: reply.usage?.cacheReadTokens ?? 400,
      cacheWriteTokens: reply.usage?.cacheWriteTokens ?? 0,
      totalTokens: reply.usage?.totalTokens ?? 1020,
      estimatedCostUsd: reply.usage?.estimatedCostUsd ?? 0.002,
    };

    yield {
      type: "turn_complete",
      turn,
      stopReason: toolCalls.length > 0 ? "toolUse" : "stop",
      usage,
    };
  }
}
