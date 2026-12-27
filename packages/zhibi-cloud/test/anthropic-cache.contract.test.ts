import { describe, expect, it } from "vitest";
import type { ApprovedRequest } from "@zhibi/narrative";
import { stream, type BoundProfile, type CloudEvent, type StreamOptions } from "../src/index.js";
import { ANTHROPIC_MAX_CACHE_BREAKPOINTS, clampAnthropicCacheBreakpoints } from "../src/provider-capabilities.js";

const anthropicProfile: BoundProfile = {
  id: "anthropic_cache_test",
  kind: "anthropic",
  baseUrl: "https://api.anthropic.com",
  model: "claude-sonnet-4-6",
  apiKey: "synthetic-anthropic",
  contextWindow: 200_000,
  maxOutputTokens: 8_192,
};

const openaiProfile: BoundProfile = {
  id: "openai_cache_test",
  kind: "openai",
  baseUrl: "https://api.openai.com/v1",
  model: "gpt-4.1",
  apiKey: "sk-synthetic-openai",
  contextWindow: 128_000,
  maxOutputTokens: 8_192,
};

const solProfile: BoundProfile = {
  ...openaiProfile,
  id: "sol_cache_test",
  model: "gpt-6.2-sol",
};

const gatewayProfile: BoundProfile = {
  ...openaiProfile,
  id: "gateway_cache_test",
  kind: "compatible",
  baseUrl: "https://gateway.invalid/v1",
  model: "custom/chat",
};

function approved(overrides: Partial<ApprovedRequest> = {}): ApprovedRequest {
  return {
    system: "只据本轮获准材料写作。",
    prompt: "【文风】\n克制白描。\n\n【本次要求】\n接着写渡口。",
    tools: true,
    turns: [],
    ...overrides,
  } as ApprovedRequest;
}

function anthropicFrame(type: string, data: object = {}): string {
  return `event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`;
}

const anthropicReply = anthropicFrame("message_start", {
  message: {
    id: "msg_cache",
    model: anthropicProfile.model,
    usage: { input_tokens: 12, output_tokens: 1, cache_read_input_tokens: 8, cache_creation_input_tokens: 4 },
  },
})
  + anthropicFrame("content_block_start", { index: 0, content_block: { type: "text", text: "" } })
  + anthropicFrame("content_block_delta", { index: 0, delta: { type: "text_delta", text: "渡口起雾。" } })
  + anthropicFrame("content_block_stop", { index: 0 })
  + anthropicFrame("message_delta", { delta: { stop_reason: "end_turn" }, usage: { output_tokens: 5 } })
  + anthropicFrame("message_stop");

const openaiChatReply = `data: ${JSON.stringify({ choices: [{ index: 0, delta: { content: "渡口起雾。" }, finish_reason: "stop" }] })}\n\n`
  + `data: ${JSON.stringify({ choices: [], usage: { prompt_tokens: 10, completion_tokens: 4, total_tokens: 14 } })}\n\n`
  + "data: [DONE]\n\n";

const openaiResponsesReply = `data: ${JSON.stringify({
  type: "response.completed",
  response: { id: "resp_1", status: "completed", output: [], usage: { input_tokens: 10, output_tokens: 4, total_tokens: 14 } },
})}\n\n`;

function countCacheControls(value: unknown): number {
  if (Array.isArray(value)) return value.reduce((sum, item) => sum + countCacheControls(item), 0);
  if (typeof value !== "object" || value === null) return 0;
  let total = 0;
  for (const [k, v] of Object.entries(value)) {
    if (k === "cache_control" && v !== undefined) total += 1;
    else total += countCacheControls(v);
  }
  return total;
}

async function captureRequest(
  profile: BoundProfile,
  reply: string,
  options?: Pick<StreamOptions, "cacheRetention">,
  request = approved(),
) {
  const sent: { bodyText: string; body: Record<string, unknown>; headers: Headers }[] = [];
  const fetch: typeof globalThis.fetch = async (_input, init) => {
    if (typeof init?.body !== "string") throw new Error("缺少请求体");
    sent.push({ bodyText: init.body, body: JSON.parse(init.body) as Record<string, unknown>, headers: new Headers(init.headers) });
    return new Response(reply, { headers: { "content-type": "text/event-stream; charset=utf-8" } });
  };
  const events: CloudEvent[] = [];
  for await (const event of stream(request, profile, new AbortController().signal, { ...options, fetch })) {
    events.push(event);
  }
  return { sent, events };
}

describe("Anthropic 可选前缀断点缓存 (StreamOptions.cacheRetention)", () => {
  it("缺省或 cacheRetention: none 时完全不发送 cache_control / prompt_cache", async () => {
    for (const options of [undefined, { cacheRetention: "none" as const }]) {
      const { sent, events } = await captureRequest(anthropicProfile, anthropicReply, options);
      expect(events.at(-1)).toMatchObject({ type: "round", reason: "stop" });
      expect(sent).toHaveLength(1);
      expect(sent[0]!.bodyText).not.toMatch(/cache_control|prompt_cache|thread/u);
      expect(countCacheControls(sent[0]!.body)).toBe(0);
    }
  });

  it("Anthropic 通道启用 cacheRetention: short / long 时写入对应 ephemeral 断点且不超过 4 块", async () => {
    const toolTurn = {
      calls: [{ id: "call_1", query: "渡口" }],
      results: [{ id: "call_1", text: "前日渡口停了两艘船。" }],
    };

    const shortRun = await captureRequest(anthropicProfile, anthropicReply, { cacheRetention: "short" });
    expect(shortRun.events.at(-1)).toMatchObject({
      type: "round",
      reason: "stop",
      usage: { inputTokens: 12, outputTokens: 5, cacheReadTokens: 8, cacheWriteTokens: 4, totalTokens: 29 },
    });
    const shortBody = shortRun.sent[0]!.body;
    const shortCount = countCacheControls(shortBody);
    expect(shortCount).toBeGreaterThan(0);
    expect(shortCount).toBeLessThanOrEqual(ANTHROPIC_MAX_CACHE_BREAKPOINTS);
    expect(shortBody.system).toMatchObject([{ type: "text", cache_control: { type: "ephemeral" } }]);
    expect(shortRun.sent[0]!.bodyText).not.toContain('"ttl"');
    expect(shortRun.sent[0]!.bodyText).not.toContain('"thread"');

    const longRun = await captureRequest(
      anthropicProfile,
      anthropicReply,
      { cacheRetention: "long" },
      approved({ turns: [toolTurn] }),
    );
    expect(longRun.events.at(-1)).toMatchObject({ type: "round", reason: "stop" });
    const longBody = longRun.sent[0]!.body;
    const longCount = countCacheControls(longBody);
    expect(longCount).toBeGreaterThan(0);
    expect(longCount).toBeLessThanOrEqual(ANTHROPIC_MAX_CACHE_BREAKPOINTS);
    expect(longBody.system).toMatchObject([{ type: "text", cache_control: { type: "ephemeral", ttl: "1h" } }]);
    expect(longRun.sent[0]!.bodyText).not.toContain('"thread"');
  });

  it("非 Anthropic 通道（OpenAI Completions / Responses / 兼容网关）传入 cacheRetention 仍不产生缓存字段", async () => {
    for (const [profile, reply] of [
      [openaiProfile, openaiChatReply],
      [solProfile, openaiResponsesReply],
      [gatewayProfile, openaiChatReply],
    ] as const) {
      for (const cacheRetention of ["short", "long"] as const) {
        const { sent, events } = await captureRequest(profile, reply, { cacheRetention });
        expect(events.at(-1)).toMatchObject({ type: "round", reason: "stop" });
        expect(sent).toHaveLength(1);
        expect(sent[0]!.bodyText, `${profile.id}:${cacheRetention}`).not.toMatch(/cache_control|prompt_cache/u);
      }
    }
  });

  it("clampAnthropicCacheBreakpoints 严格将超过 4 个的 cache_control 块收敛至 4 块且不原地修改入参", () => {
    const withinLimit = {
      tools: [{ name: "find_source", cache_control: { type: "ephemeral" } }],
      system: [{ type: "text", text: "sys", cache_control: { type: "ephemeral" } }],
      messages: [
        { role: "user", content: [{ type: "text", text: "u1", cache_control: { type: "ephemeral" } }] },
        { role: "user", content: [{ type: "text", text: "u2", cache_control: { type: "ephemeral" } }] },
      ],
    };
    expect(clampAnthropicCacheBreakpoints(withinLimit)).toBeUndefined();

    const overflow = {
      tools: [
        { name: "t1", cache_control: { type: "ephemeral" } },
        { name: "t2", cache_control: { type: "ephemeral" } },
      ],
      system: [
        { type: "text", text: "s1", cache_control: { type: "ephemeral" } },
        { type: "text", text: "s2", cache_control: { type: "ephemeral" } },
      ],
      messages: [
        { role: "user", content: [{ type: "text", text: "m1", cache_control: { type: "ephemeral" } }] },
        { role: "user", content: [{ type: "text", text: "m2", cache_control: { type: "ephemeral" } }] },
        { role: "user", content: [{ type: "text", text: "m3", cache_control: { type: "ephemeral" } }] },
      ],
    };
    const originalSnapshot = JSON.stringify(overflow);
    const clamped = clampAnthropicCacheBreakpoints(overflow);
    expect(clamped).toBeDefined();
    expect(countCacheControls(clamped)).toBe(4);
    // 优先保留最后一个 tool、最后一个 system 和最新的 2 个消息断点
    expect((clamped!.tools as Record<string, unknown>[])[0]!.cache_control).toBeUndefined();
    expect((clamped!.tools as Record<string, unknown>[])[1]!.cache_control).toEqual({ type: "ephemeral" });
    expect((clamped!.system as Record<string, unknown>[])[0]!.cache_control).toBeUndefined();
    expect((clamped!.system as Record<string, unknown>[])[1]!.cache_control).toEqual({ type: "ephemeral" });
    const msgs = clamped!.messages as { content: Record<string, unknown>[] }[];
    expect(msgs[0]!.content[0]!.cache_control).toBeUndefined();
    expect(msgs[1]!.content[0]!.cache_control).toEqual({ type: "ephemeral" });
    expect(msgs[2]!.content[0]!.cache_control).toEqual({ type: "ephemeral" });
    // 原对象未被原地修改
    expect(JSON.stringify(overflow)).toBe(originalSnapshot);
  });
});
