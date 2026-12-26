import { describe, expect, it, vi } from "vitest";
import {
  compile, type ApprovedRequest, type CompileInput, type NarrativeChapter, type NarrativeSnapshot,
  type NarrativeTarget, type QuoteEvidence,
} from "@zhibi/narrative";
import { stream, type BoundProfile, type CloudEvent, type CloudStreamOptions } from "../src/index.js";

const openai: BoundProfile = {
  id: "openai_test", kind: "openai", baseUrl: "https://api.openai.com/v1", model: "gpt-4.1",
  apiKey: "synthetic-openai", contextWindow: 128_000, maxOutputTokens: 8_192,
};
const gateway: BoundProfile = {
  ...openai, id: "custom_test", kind: "compatible", baseUrl: "https://gateway.invalid:8443/example/v1/",
  model: "custom/chat", apiKey: "synthetic-gateway",
};
const anthropic: BoundProfile = {
  ...openai, id: "anthropic_test", kind: "anthropic", baseUrl: "https://api.anthropic.com",
  model: "claude-sonnet-4-6", apiKey: "synthetic-anthropic",
};

// 此处只隔离上游编译器。所有模型请求均经过生产适配器与锁版 SDK 的实际序列化。
function approved(overrides: Partial<ApprovedRequest> = {}): ApprovedRequest {
  return { system: "只据本轮材料。", prompt: "只写折纸动作。", tools: true, turns: [], ...overrides } as ApprovedRequest;
}

function sse(events: string): Response {
  const bytes = new TextEncoder().encode(events);
  return new Response(new ReadableStream({
    start(controller) {
      for (let offset = 0; offset < bytes.length; offset += 17) controller.enqueue(bytes.subarray(offset, offset + 17));
      controller.close();
    },
  }), { headers: { "content-type": "text/event-stream; charset=utf-8" } });
}

function chunk(delta: object, finish_reason: string | null = null): string {
  return `data: ${JSON.stringify({ id: "synthetic-reply", choices: [{ index: 0, delta, finish_reason }] })}\n\n`;
}

function usage(data: object): string {
  return `data: ${JSON.stringify({ choices: [], usage: data })}\n\n`;
}

const done = "data: [DONE]\n\n";
const toolCall = (args: string, name = "find_source", id = "call_1", index = 0) => ({
  index, id, type: "function", function: { name, arguments: args },
});
const toolTurn = {
  calls: [{ id: "call_1", query: "折纸" }],
  results: [{ id: "call_1", text: "他把纸折了三折。" }],
};
const errorRound = { type: "round", reason: "error", usage: null, calls: [] };

function controlled(...responses: Response[]) {
  const sent: { url: string; init: RequestInit; headers: Headers; body: Record<string, unknown> }[] = [];
  const fetch: typeof globalThis.fetch = async (input, init) => {
    if (typeof init?.body !== "string") throw new Error("Missing serialized body");
    sent.push({ url: String(input), init, headers: new Headers(init.headers), body: JSON.parse(init.body) });
    const response = responses.shift();
    if (response === undefined) throw new Error("Unexpected repeat");
    return response;
  };
  return { sent, fetch };
}

async function run(
  profile: BoundProfile,
  options: CloudStreamOptions & { fetch: typeof globalThis.fetch },
  request = approved(),
  signal = new AbortController().signal,
): Promise<CloudEvent[]> {
  const events: CloudEvent[] = [];
  for await (const event of stream(request, profile, signal, options)) events.push(event);
  return events;
}

describe("商业云和兼容网关出站", () => {
  it.each([openai, gateway])("$kind: 真实 SDK 串流、非空工具续轮与新请求互不夹带", async (profile) => {
    const transport = controlled(
      sse(chunk({ reasoning_content: "推演不出站", content: "第一轮预览" })
        + chunk({ tool_calls: [toolCall('{"query":"折')] })
        + chunk({ tool_calls: [{ index: 0, function: { arguments: '纸"}' } }] })
        + chunk({}, "tool_calls")
        + usage({ prompt_tokens: 11, completion_tokens: 4, total_tokens: 15,
          prompt_tokens_details: { cached_tokens: 3, cache_write_tokens: 2 } }) + done),
      sse(chunk({ content: "窗外" }) + chunk({ content: "又响了一声。" }, "stop") + done),
      sse(chunk({ content: "再来。" }, "stop") + done),
    );
    const first = await run(profile, transport);
    expect(first).toEqual([
      { type: "delta", text: "第一轮预览" },
      { type: "round", reason: "toolUse", calls: toolTurn.calls,
        usage: { inputTokens: 6, outputTokens: 4, cacheReadTokens: 3, cacheWriteTokens: 2, totalTokens: 15 } },
    ]);
    const second = await run(profile, transport, approved({ prompt: "只写梆声。", turns: [toolTurn] }));
    expect(second).toEqual([
      { type: "delta", text: "窗外" }, { type: "delta", text: "又响了一声。" },
      { ...errorRound, reason: "stop" },
    ]);
    await run(profile, transport, approved({ prompt: "另换方向。", tools: false }));
    expect(transport.sent).toHaveLength(3);
    const [initial, followUp, fresh] = transport.sent;
    for (const { url, init, headers, body } of transport.sent) {
      expect(url).toBe(`${profile.baseUrl.replace(/\/$/, "")}/chat/completions`);
      expect(init.method).toBe("POST");
      expect(init.redirect).toBe("error");
      expect(headers.get("authorization")).toBe(`Bearer ${profile.apiKey}`);
      expect([...headers.keys()].sort()).toEqual(["accept", "accept-encoding", "authorization", "content-length", "content-type"]);
      expect(body).toMatchObject({ model: profile.model, stream: true, stream_options: { include_usage: true } });
      if (profile.kind === "openai") {
        expect(body).toMatchObject({ max_completion_tokens: 8_192, store: false });
      } else {
        expect(body.max_tokens).toBe(8_192);
        expect(body.store).toBeUndefined();
      }
      expect(JSON.stringify(body)).not.toMatch(/synthetic-|prompt_cache|session_id|previous_response_id|第一轮预览|推演不出站/);
    }
    expect(initial!.body.messages).toEqual([
      { role: "system", content: "只据本轮材料。" }, { role: "user", content: "只写折纸动作。" },
    ]);
    expect(initial!.body.tools).toMatchObject([{
      type: "function", function: { name: "find_source", parameters: {
        properties: { query: { type: "string" } }, required: ["query"], additionalProperties: false,
      } },
    }]);
    expect(followUp!.body.messages).toEqual([
      { role: "system", content: "只据本轮材料。" }, { role: "user", content: "只写梆声。" },
      { role: "assistant", content: null, tool_calls: [{ id: "call_1", type: "function",
        function: { name: "find_source", arguments: '{"query":"折纸"}' } }] },
      { role: "tool", tool_call_id: "call_1", content: "他把纸折了三折。" },
    ]);
    expect(fresh!.body.tools).toBeUndefined();
    expect(JSON.stringify(fresh!.body)).not.toMatch(/折纸|三折|梆声|call_1/);
  });

  it("GPT 6.2 Sol 通过 Responses 发送 MAX 和获准的工具结果", async () => {
    const profile = { ...openai, model: "gpt-6.2-sol", apiKey: "sk-test-sol-fixture", reasoningEffort: "max" as const };
    const event = (type: string, data: object) => `data: ${JSON.stringify({ type, ...data })}\n\n`;
    const finished = event("response.completed", { response: { id: "resp_hidden", status: "completed", output: [],
      usage: { input_tokens: 7, output_tokens: 16, total_tokens: 23 } } });
    const call = { type: "function_call", id: "fc_unapproved", call_id: "call_1", name: "find_source", arguments: "" };
    const answer = { type: "message", id: "msg_1", role: "assistant", phase: "final_answer", content: [] };
    const transport = controlled(
      sse(event("response.output_item.added", { output_index: 0, item: call })
        + event("response.function_call_arguments.delta", { output_index: 0, delta: '{"query":"折纸"}' })
        + event("response.output_item.done", { output_index: 0, item: { ...call, arguments: '{"query":"折纸"}' } }) + finished),
      sse(event("response.output_item.added", { output_index: 0, item: answer })
        + event("response.output_text.delta", { output_index: 0, delta: "窗外又响了一声。" })
        + event("response.output_item.done", { output_index: 0, item: { ...answer, content: [{ type: "output_text", text: "窗外又响了一声。" }] } }) + finished),
    );
    expect((await run(profile, transport)).at(-1)).toMatchObject({ reason: "toolUse", calls: toolTurn.calls });
    vi.useFakeTimers();
    try {
      const followUp = run(profile, { fetch: async (input, init) => {
        await new Promise<void>((resolve) => setTimeout(resolve, 61_000));
        return transport.fetch(input, init);
      } }, approved({ turns: [toolTurn] }));
      await vi.advanceTimersByTimeAsync(61_000);
      expect((await followUp).at(-1)).toMatchObject({ reason: "stop", usage: { totalTokens: 23 } });
    } finally {
      vi.useRealTimers();
    }
    expect(transport.sent).toHaveLength(2);
    for (const { url, body } of transport.sent) {
      expect(url).toBe("https://api.openai.com/v1/responses");
      expect(body).toMatchObject({ model: "gpt-6.2-sol", reasoning: { effort: "max" }, store: false, max_output_tokens: 8192 });
      expect(body.previous_response_id).toBeUndefined();
    }
    const input = transport.sent[1]?.body.input;
    expect(input).toEqual(expect.arrayContaining([
      expect.objectContaining({ type: "function_call", call_id: "call_1", name: "find_source" }),
      expect.objectContaining({ type: "function_call_output", call_id: "call_1" }),
    ]));
    expect(JSON.stringify(input)).toContain("他把纸折了三折。");
    expect(JSON.stringify(input)).not.toMatch(/fc_unapproved|resp_hidden|encrypted_content/);
  });

  it("缺密钥、不支持的认证和与官方档案不匹配的端点在派发前拒绝", async () => {
    const transport = controlled();
    for (const profile of [
      { ...openai, apiKey: "" }, { ...gateway, apiKey: " \n" }, { ...anthropic, apiKey: "sk-ant-oat-test" },
      { ...openai, baseUrl: gateway.baseUrl }, { ...gateway, baseUrl: "http://gateway.invalid/v1" },
    ]) {
      expect(await run(profile, transport)).toEqual([errorRound]);
    }
    expect(transport.sent).toHaveLength(0);
  });

  it("并发模型档案只使用自身凭据、端点和模型", async () => {
    const transport = controlled(sse(chunk({}, "stop") + done), sse(chunk({}, "stop") + done));
    await Promise.all([run(openai, transport), run(gateway, transport)]);
    expect(transport.sent).toHaveLength(2);
    for (const profile of [openai, gateway]) {
      const sent = transport.sent.find(({ body }) => body.model === profile.model)!;
      expect(sent.url).toBe(`${profile.baseUrl.replace(/\/$/, "")}/chat/completions`);
      expect(sent.headers.get("authorization")).toBe(`Bearer ${profile.apiKey}`);
    }
  });

  it("openai-completions 在 tools: false 且带工具续轮时保留 tools schema 并发送 tool_choice: none", async () => {
    const transport = controlled(
      sse(chunk({ content: "最终正文。" }, "stop") + done),
      sse(chunk({ content: "网关最终正文。" }, "stop") + done),
    );
    expect(await run(openai, transport, approved({ tools: false, turns: [toolTurn] }))).toEqual([
      { type: "delta", text: "最终正文。" },
      { ...errorRound, reason: "stop" },
    ]);
    expect(await run(gateway, transport, approved({ tools: false, turns: [toolTurn] }))).toEqual([
      { type: "delta", text: "网关最终正文。" },
      { ...errorRound, reason: "stop" },
    ]);
    expect(transport.sent).toHaveLength(2);
    for (const sent of transport.sent) {
      expect(sent.body.tools).toMatchObject([{ type: "function", function: { name: "find_source" } }]);
      expect(sent.body.tool_choice).toBe("none");
    }
  });

  it("thinking_delta 触发 onThinking 回调且不改变产出的 CloudEvent 序列", async () => {
    const transport = controlled(
      sse(chunk({ reasoning_content: "第一段推演" })
        + chunk({ reasoning_content: "第二段推演" })
        + chunk({ content: "正式内容" }, "stop") + done),
    );
    const onThinking = vi.fn();
    const events = await run(gateway, { ...transport, onThinking });
    expect(onThinking).toHaveBeenCalledTimes(2);
    expect(events).toEqual([
      { type: "delta", text: "正式内容" },
      { ...errorRound, reason: "stop" },
    ]);
  });
});

function anthropicFrame(type: string, data: object = {}): string {
  return `event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`;
}
const messageStart = anthropicFrame("message_start", { message: {
  id: "synthetic-anthropic-reply", model: anthropic.model,
  usage: { input_tokens: 5, output_tokens: 1, cache_read_input_tokens: 2, cache_creation_input_tokens: 3 },
} });
const messageEnd = (reason: string) => anthropicFrame("message_delta", {
  delta: { stop_reason: reason }, usage: { output_tokens: 7 },
}) + anthropicFrame("message_stop");
const anthropicUsage = { inputTokens: 5, outputTokens: 7, cacheReadTokens: 2, cacheWriteTokens: 3, totalTokens: 17 };

describe("Anthropic 原生消息", () => {
  it("仅使用绑定的 x-api-key，工具增量、累计用量和无会话的工具续轮", async () => {
    const transport = controlled(
      sse(messageStart + anthropicFrame("content_block_start", {
        index: 0, content_block: { type: "tool_use", id: "call_1", name: "find_source", input: {} },
      }) + anthropicFrame("content_block_delta", { index: 0, delta: { type: "input_json_delta", partial_json: '{"query":"折纸"}' } })
        + anthropicFrame("content_block_stop", { index: 0 }) + messageEnd("tool_use")),
      sse(messageStart + anthropicFrame("content_block_start", { index: 0, content_block: { type: "text", text: "" } })
        + anthropicFrame("content_block_delta", { index: 0, delta: { type: "text_delta", text: "折纸落桌。" } })
        + anthropicFrame("content_block_stop", { index: 0 }) + messageEnd("end_turn")),
    );
    expect(await run(anthropic, transport)).toEqual([
      { type: "round", reason: "toolUse", calls: toolTurn.calls, usage: anthropicUsage },
    ]);
    expect(await run(anthropic, transport, approved({ turns: [toolTurn] }))).toEqual([
      { type: "delta", text: "折纸落桌。" }, { type: "round", reason: "stop", calls: [], usage: anthropicUsage },
    ]);
    expect(transport.sent).toHaveLength(2);
    for (const { url, headers, body } of transport.sent) {
      expect(url).toBe("https://api.anthropic.com/v1/messages?beta=true");
      expect(headers.get("x-api-key")).toBe(anthropic.apiKey);
      expect(headers.get("anthropic-version")).toBe("2023-06-01");
      expect(headers.has("authorization")).toBe(false);
      expect(body).toMatchObject({ model: anthropic.model, max_tokens: 8_192, stream: true,
        system: [{ type: "text", text: "只据本轮材料。" }], tools: [{ name: "find_source" }] });
      expect(JSON.stringify(body)).not.toMatch(/synthetic-|cache_control|thread|thinking|signature/);
    }
    expect(transport.sent[1]!.body.messages).toMatchObject([
      { role: "user", content: "只写折纸动作。" },
      { role: "assistant", content: [{ type: "tool_use", name: "find_source", id: "call_1", input: { query: "折纸" } }] },
      { role: "user", content: [{ type: "tool_result", tool_use_id: "call_1", content: "他把纸折了三折。" }] },
    ]);
  });

  it("缺少 message_stop、暂停、拒答和上限不会误报正常结束", async () => {
    for (const [events, reason] of [
      [messageEnd("end_turn").split("event: message_stop")[0]!, "error"],
      [messageEnd("pause_turn"), "error"], [messageEnd("refusal"), "error"], [messageEnd("max_tokens"), "length"],
    ]) {
      const terminal = await run(anthropic, controlled(sse(messageStart + events)));
      expect(terminal).toEqual([{ ...errorRound, reason, usage: anthropicUsage }]);
    }
  });
});

describe("只读工具与终态", () => {
  it("缺失用量与真实的零值不同，截断或无结束原因不算正常回合", async () => {
    const transport = controlled(
      sse(chunk({}, "stop") + usage({ prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 }) + done),
      sse(chunk({}, "stop") + usage({}) + done),
      sse(chunk({ content: "半句" }, "length") + done),
      sse(chunk({ content: "断流" })),
      sse(chunk({ refusal: "不可继续" }, "stop") + done),
    );
    expect(await run(openai, transport)).toEqual([{ ...errorRound, reason: "stop", usage: {
      inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, totalTokens: 0,
    } }]);
    expect(await run(openai, transport)).toEqual([{ ...errorRound, reason: "stop" }]);
    expect(await run(openai, transport)).toEqual([{ type: "delta", text: "半句" }, { ...errorRound, reason: "length" }]);
    expect(await run(openai, transport)).toEqual([{ type: "delta", text: "断流" }, errorRound]);
    expect(await run(openai, transport)).toEqual([errorRound]);
  });

  it("错误参数、多余字段、未授权工具与混合失败均不允许查据", async () => {
    for (const call of [
      toolCall('{"query":"断裂"'), toolCall('{"query":42}'), toolCall('{"query":" "}'),
      toolCall('{"query":"一","extra":"二"}'), toolCall('{"query":"一"}', "edit"),
      toolCall('{"query":"一"}', "find_source", ""), toolCall('{"query":"\\z"}'),
      toolCall(JSON.stringify({ query: "a\0b" })), toolCall(JSON.stringify({ query: "很".repeat(1025) })),
    ]) {
      const transport = controlled(sse(chunk({ tool_calls: [call] }, "tool_calls") + done));
      expect(await run(gateway, transport)).toEqual([errorRound]);
    }
    const valid = toolCall('{"query":"已核对"}');
    const transport = controlled(
      sse(chunk({ tool_calls: [valid] }, "tool_calls") + done),
      sse(chunk({ tool_calls: [valid] }, "stop") + done),
      sse(chunk({}, "tool_calls") + done),
      sse(chunk({ tool_calls: [valid, toolCall("{}", "find_source", "call_2", 1)] }, "tool_calls") + done),
    );
    expect(await run(gateway, transport, approved({ tools: false }))).toEqual([errorRound]);
    for (let i = 0; i < 3; i++) expect(await run(gateway, transport)).toEqual([errorRound]);
  });

  it("HTTP 错误、重定向和流中错误不重试，不泄露原始错误", async () => {
    const privateError = `private-error ${openai.apiKey} ${approved().prompt}`;
    const transport = controlled(
      new Response(privateError, { status: 429 }),
      new Response(privateError, { status: 307, headers: { location: "https://different.invalid/" } }),
      sse(chunk({ content: "读到的预览" }) + `data: ${JSON.stringify({ error: { message: privateError } })}\n\n`),
    );
    expect(await run(openai, transport)).toEqual([errorRound]);
    expect(await run(openai, transport)).toEqual([errorRound]);
    expect(await run(openai, transport)).toEqual([{ type: "delta", text: "读到的预览" }, errorRound]);
    expect(transport.sent).toHaveLength(3);
    const fetch = vi.fn(async () => { throw new Error(privateError); });
    expect(await run(openai, { fetch })).toEqual([errorRound]);
    expect(fetch).toHaveBeenCalledTimes(1);
    const synchronousFailure = () => { throw new TypeError(privateError); };
    expect(await run(openai, { fetch: synchronousFailure })).toEqual([errorRound]);
  });

  it("首包超时、流停滞和作者取消都切断实际请求，只返回一个原因", async () => {
    let pendingSignal: AbortSignal | null | undefined;
    const pending = await run(openai, {
      ttftTimeoutMs: 40,
      fetch: (_input, init) => {
        pendingSignal = init?.signal;
        return new Promise<Response>(() => {});
      },
    });
    expect(pending).toEqual([{ ...errorRound, reason: "timeout" }]);
    expect(pendingSignal?.aborted).toBe(true);
    for (const cancel of [false, true]) {
      const controller = new AbortController();
      const dropped = vi.fn();
      const body = new ReadableStream({
        start(source) { source.enqueue(new TextEncoder().encode(chunk({ content: "未完" }))); },
        cancel: dropped,
      });
      const transport = controlled(new Response(body, { headers: { "content-type": "text/event-stream" } }));
      const events: CloudEvent[] = [];
      for await (const event of stream(approved(), gateway, controller.signal, { fetch: transport.fetch, idleChunkTimeoutMs: 40 })) {
        events.push(event);
        if (event.type === "delta" && cancel) controller.abort("synthetic-user-reason");
      }
      expect(events).toEqual([{ type: "delta", text: "未完" }, { ...errorRound, reason: cancel ? "aborted" : "timeout" }]);
      expect(transport.sent[0]!.init.signal?.aborted).toBe(true);
      expect(dropped).toHaveBeenCalledTimes(1);
    }
    const transport = controlled();
    expect(await run(openai, transport, approved(), AbortSignal.abort())).toEqual([{ ...errorRound, reason: "aborted" }]);
    expect(transport.sent).toHaveLength(0);
  });
});

describe("§4.2 家书：编译器 → pi-ai 最终请求 → 查据 → 重编译 → 非空工具续轮", () => {
  const fold = "老崔把信纸折了两次。";
  const secret = "崔掌柜是副统领的弟弟。";
  const letter = `家书写明，${secret}`;
  const changed = "家书改口，说崔掌柜另有一位胞兄。";
  const learned = "陆沉读完了那封家书。";
  const privateRaw = "他暗暗背着密令上的乙卯二字。";
  const privateFact = "老崔还藏了另一道密令。";
  const localNote = "章记谜底青鹤";
  const cui = { mode: "third_limited", entity: "e_cui" } as const;
  const lu = { mode: "first_person", entity: "e_luchen" } as const;
  const all = { mode: "omniscient" } as const;
  const start = { chapter: "ch_inn", edge: "start" } as const;
  const flashback = { chapter: "ch_inn", edge: "end" } as const;
  const at = (chapterId: string, offsetU16: number): NarrativeTarget => ({ kind: "position", chapterId, offsetU16 });
  const next = (pov: NarrativeChapter["pov"], worldAsOf: NarrativeChapter["worldAsOf"] = null): NarrativeTarget =>
    ({ kind: "new", volumeId: "v1", pov, worldAsOf });
  const chapter = (id: string, order: number, body: string, pov: NarrativeChapter["pov"]): NarrativeChapter => ({
    id, order, body, pov, volumeId: "v1", fileHashHex: `local-hash-${id}`, worldAsOf: null, povChanges: [], hasOrderConflict: false,
  });
  const evidence = (doc: NarrativeChapter, quote: string): QuoteEvidence => {
    const fromU16 = doc.body.indexOf(quote);
    return { ref: { chapter: doc.id, quote }, fileHashHex: doc.fileHashHex, range: { fromU16, toU16: fromU16 + quote.length } };
  };
  const rows: {
    name: string; target: NarrativeTarget; fact: boolean; raw: boolean; edited?: boolean; allAtInn?: boolean;
  }[] = [
    { name: "茶寮老崔知情但未揭示", target: at("ch_inn", fold.length), fact: false, raw: false },
    { name: "茶寮全知仍受读者位置约束", target: at("ch_inn", fold.length), allAtInn: true, fact: false, raw: false },
    { name: "家书尚差一字", target: at("ch_letter", letter.length - 1), fact: false, raw: false },
    { name: "揭示句末端老崔可用", target: at("ch_letter", letter.length), fact: true, raw: true },
    { name: "陆沉还未读信", target: at("ch_show", 0), fact: false, raw: false },
    { name: "陆沉读完家书", target: at("ch_show", learned.length), fact: true, raw: true },
    { name: "光标退回读完前", target: at("ch_show", learned.length - 1), fact: false, raw: false },
    { name: "陆沉回忆茶寮", target: next(lu, flashback), fact: false, raw: false },
    { name: "全知回忆可用当时生效的事实而非后来原句", target: next(all, flashback), fact: true, raw: false },
    { name: "全知续章", target: next(all), fact: true, raw: true },
    { name: "无 POV 仅有获准观察", target: next(null), fact: false, raw: false },
    { name: "依据原句被改写", target: next(cui), edited: true, fact: false, raw: false },
  ];

  it.each(rows)("$name", async ({ target, fact, raw, edited, allAtInn }) => {
    const inn = { ...chapter("ch_inn", 10, fold + privateRaw, allAtInn ? all : cui), note: localNote };
    const reveal = chapter("ch_letter", 20, edited ? changed : letter, cui);
    const show = chapter("ch_show", 30, learned, lu);
    const snapshot: NarrativeSnapshot = {
      volumes: [{ id: "v1", index: 0 }], chapters: [show, inn, reveal], diagnostics: [],
      entities: [{ id: "e_cui", facts: [{
        id: "f_cui_kinship", slot: "kinship_deputy", text: secret, validFrom: start,
        readerFrom: { chapter: reveal.id, after: letter }, source: { chapter: reveal.id, quote: letter },
        knowledge: { learned: [{ who: cui.entity, at: start }, { who: lu.entity, at: { chapter: show.id, after: learned } }] },
      }, {
        id: "f_private", text: privateFact, validFrom: start, readerFrom: null,
        knowledge: { learned: [], commonFrom: start }, source: { chapter: inn.id, quote: privateRaw },
      }] }],
    };
    const folded = { ...evidence(inn, fold), ref: { chapter: inn.id, quote: fold, suffix: privateRaw } };
    const revealed = evidence(reveal, reveal.body);
    const hidden = evidence(inn, privateRaw);
    const input: CompileInput = {
      snapshot, target, intent: "draft", system: "只写正文。", instruction: "接着写。", tools: true,
      observations: [{ evidence: folded, audience: "public" }, { evidence: hidden, audience: "public" }],
      sources: [
        { role: "context", id: "local-fold", evidence: folded },
        { role: "search", id: "local-letter", evidence: revealed },
        { role: "style-example", id: "local-private", evidence: hidden },
        { role: "history", id: "local-history", text: `${privateRaw}${privateFact}${localNote}。${letter}` },
      ],
    };
    const initial = compile(input);
    if (initial.kind !== "approved") throw new Error("首轮必须有可用公开材料");
    for (const profile of [openai, gateway, anthropic]) {
      const args = '{"query":"折纸"}';
      const native = profile.kind === "anthropic";
      const transport = controlled(
        sse(native ? messageStart
          + anthropicFrame("content_block_start", { index: 0, content_block: { type: "tool_use", id: "call_1", name: "find_source", input: {} } })
          + anthropicFrame("content_block_delta", { index: 0, delta: { type: "input_json_delta", partial_json: args } })
          + anthropicFrame("content_block_stop", { index: 0 }) + messageEnd("tool_use")
          : chunk({ tool_calls: [toolCall(args)] }, "tool_calls") + done),
        sse(native ? messageStart + messageEnd("end_turn") : chunk({}, "stop") + done),
      );
      const first = (await run(profile, transport, initial.request)).at(-1);
      if (first?.type !== "round" || first.reason !== "toolUse") throw new Error("应收到首轮查据请求");
      expect(first.calls).toEqual(toolTurn.calls);
      const recompiled = compile({ ...input, turns: [{ calls: first.calls, results: [{ id: first.calls[0]!.id, sources: [
        { id: "local-tool-fold", role: "tool-result", evidence: folded },
        { id: "local-tool-letter", role: "tool-result", evidence: revealed },
        { id: "local-tool-hidden", role: "tool-result", evidence: hidden },
      ] }] }] });
      if (recompiled.kind !== "approved") throw new Error("查据后必须保留公开动作");
      const last = (await run(profile, transport, recompiled.request)).at(-1);
      expect(last).toMatchObject({ type: "round", reason: "stop" });
      expect(transport.sent).toHaveLength(2);
      for (const { init } of transport.sent) {
        const serialized = String(init.body);
        expect(serialized, profile.kind).toContain(fold);
        expect(serialized.includes(secret), profile.kind).toBe(fact);
        expect(serialized.includes(letter), profile.kind).toBe(raw);
        for (const forbidden of [changed, privateRaw, privateFact, localNote, "local-", "ch_inn", "e_cui", "<epistemic_blindspot>",
          "prompt_cache", "cache_control", "thread", "previous_response_id"]) {
          expect(serialized, profile.kind).not.toContain(forbidden);
        }
      }
      const toolResult = (transport.sent[1]!.body.messages as unknown[]).at(-1);
      const text = raw ? `${fold}\n${letter}` : fold;
      expect(toolResult).toMatchObject(native
        ? { role: "user", content: [{ type: "tool_result", tool_use_id: "call_1", content: text }] }
        : { role: "tool", tool_call_id: "call_1", content: text });
    }
  });
});
