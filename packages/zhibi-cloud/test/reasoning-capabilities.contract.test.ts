import { describe, expect, it } from "vitest";
import type { ApprovedRequest } from "@zhibi/narrative";
import {
  computeApprovedPrefixHash, defaultStreamTimeoutMs, resolveReasoningDispatch, stream,
  type BoundProfile, type CloudEvent, type CloudUsage, type ReasoningEffort,
} from "../src/index.js";

const efforts = ["minimal", "low", "medium", "high", "xhigh", "max"] as const;
const completions: BoundProfile = {
  id: "chat", kind: "openai", model: "gpt-5", baseUrl: "https://api.openai.com/v1",
  apiKey: "sk-synthetic-test", contextWindow: 128_000, maxOutputTokens: 8_192,
};
const responses: BoundProfile = { ...completions, id: "sol", model: "gpt-6.2-sol" };
const claude: BoundProfile = {
  ...completions, id: "claude", kind: "anthropic", model: "claude-sonnet-4-6", baseUrl: "https://api.anthropic.com",
};
const budgetClaude: BoundProfile = { ...claude, model: "claude-sonnet-4-20250514", reasoningEffort: "high" };
const gateway: BoundProfile = {
  ...completions, id: "gateway", kind: "compatible", model: "deepseek-chat", baseUrl: "https://api.deepseek.com/v1",
};
const turn = { calls: [{ id: "call_1", query: "纸船" }], results: [{ id: "call_1", text: "纸船下水了。" }] };

function approved(overrides: Partial<ApprovedRequest> = {}): ApprovedRequest {
  return { system: "只用本轮材料。", prompt: "写纸船。", tools: false, turns: [], ...overrides } as ApprovedRequest;
}

const data = (value: object) => `data: ${JSON.stringify(value)}\n\n`;
const chatReply = (reasoning_tokens?: unknown) =>
  data({ choices: [{ index: 0, delta: { reasoning_content: "内部推演" }, finish_reason: "stop" }] })
  + data({ choices: [], usage: {
    prompt_tokens: 5, completion_tokens: 8, total_tokens: 13, completion_tokens_details: { reasoning_tokens },
  } }) + "data: [DONE]\n\n";
const solReply = (reasoning_tokens?: unknown) => data({
  type: "response.completed", response: { id: "resp_test", status: "completed", output: [], usage: {
    input_tokens: 5, output_tokens: 8, total_tokens: 13, output_tokens_details: { reasoning_tokens },
  } },
});
const frame = (type: string, value: object) => `event: ${type}\n` + data({ type, ...value });
const claudeReply = frame("message_start", { message: { id: "msg_test", usage: { input_tokens: 5, output_tokens: 1 } } })
  + frame("message_delta", { delta: { stop_reason: "end_turn" }, usage: { output_tokens: 8 } })
  + frame("message_stop", {});
const usage: CloudUsage = { inputTokens: 5, outputTokens: 8, cacheReadTokens: 0, cacheWriteTokens: 0, totalTokens: 13 };

async function run(profile: BoundProfile, reply: string, request = approved()) {
  const sent: string[] = [];
  const fetch: typeof globalThis.fetch = async (_input, init) => {
    if (typeof init?.body !== "string") throw new Error("缺少请求体");
    sent.push(init.body);
    return new Response(reply, { headers: { "content-type": "text/event-stream" } });
  };
  const events: CloudEvent[] = [];
  for await (const event of stream(request, profile, new AbortController().signal, { fetch })) events.push(event);
  return { sent, events };
}

async function sentBody(profile: BoundProfile, reply: string, request = approved(), expectedUsage = usage) {
  const { sent, events } = await run(profile, reply, request);
  expect(events).toStrictEqual([{ type: "round", reason: "stop", calls: [], usage: expectedUsage }]);
  expect(sent).toHaveLength(1);
  expect(sent[0]).not.toMatch(/prompt_cache|cache_control|previous_response_id|reasoning_content|内部推演|sk-synthetic/);
  return JSON.parse(sent[0]!) as Record<string, unknown>;
}

describe("按本轮审批派发推理", () => {
  describe.each([
    ["gpt-5", ["minimal", "low", "medium", "high", "high", "high"]],
    ["gpt-5.4", ["low", "low", "medium", "high", "xhigh", "xhigh"]],
    ["gpt-5-pro", ["high", "high", "high", "high", "high", "high"]],
    ["gpt-6.2-sol", ["low", "low", "medium", "high", "xhigh", "max"]],
    ["o3", ["low", "low", "medium", "high", "high", "high"]],
  ] as const)("%s 按目录能力派发推理", (model, expected) => {
    it.each(efforts)("收敛 %s，推理用量包含在输出总数中", async (reasoningEffort) => {
      const request = approved({ tools: true, turns: [turn] });
      const isSol = model === responses.model;
      const profile = { ...(isSol ? responses : completions), model, reasoningEffort };
      const effort = expected[efforts.indexOf(reasoningEffort)];
      const api = isSol ? "openai-responses" : "openai-completions";
      expect(resolveReasoningDispatch(profile, api, request)).toStrictEqual({ enabled: true, reasoningEffort: effort });
      const body = await sentBody(profile, isSol ? solReply(6) : chatReply(6), request, { ...usage, reasoningTokens: 6 });
      if (isSol) expect(body.reasoning).toMatchObject({ effort });
      else expect(body.reasoning_effort).toBe(effort);
    });
  });

  it.each([
    ["gpt-6-luna", "minimal", "low"],
    ["gpt-5-20250807", "max", "high"],
    ["gpt-5-2025-08-07", "max", "high"],
    ["gpt-unknown", "max", "max"],
  ] as const)("%s 优先使用推理目录，未知模型透传档位", async (model, reasoningEffort, expected) => {
    const body = await sentBody({ ...completions, model, reasoningEffort }, chatReply());
    expect(body.reasoning_effort).toBe(expected);
  });

  it.each([
    "gpt-4.1", "gpt-4o", "gpt-4o-20240806", "gpt-4o-2024-05-13", "gpt-4o-2024-08-06",
  ])("%s 配置推理时在发请求前拒绝", async (model) => {
    const profile = { ...completions, model };
    expect((await sentBody(profile, chatReply())).reasoning_effort).toBeUndefined();
    for (const reasoningEffort of efforts) {
      const configured = { ...profile, reasoningEffort };
      expect(resolveReasoningDispatch(configured, "openai-completions", approved())).toBeNull();
      expect(await run(configured, chatReply())).toStrictEqual({
        sent: [], events: [{ type: "round", reason: "error", calls: [], usage: null }],
      });
    }
  });

  it("未报告、零值或非法推理计数不增加字段", async () => {
    for (const value of [undefined, 0, -1, 1.5, "3", Number.MAX_SAFE_INTEGER + 1]) {
      await sentBody({ ...completions, reasoningEffort: "low" }, chatReply(value));
      await sentBody({ ...responses, reasoningEffort: "low" }, solReply(value));
    }
  });

  it("默认关闭时所有通道都不发送推理字段", async () => {
    for (const [profile, reply] of [
      [completions, chatReply()], [responses, solReply()], [claude, claudeReply], [gateway, chatReply()],
    ] as const) {
      const body = await sentBody(profile, reply);
      expect(JSON.stringify(body)).not.toMatch(/thinking|effort|reasoning|output_config/);
    }
  });

  describe.each(["claude-opus-4-6", "claude-sonnet-4-6"])("%s 自适应思考", (model) => {
    it.each([
      ["minimal", "low"], ["low", "low"], ["medium", "medium"],
      ["high", "high"], ["xhigh", "high"], ["max", "max"],
    ] as const)("将 %s 序列化为 %s，隐藏思考内容", async (reasoningEffort, effort) => {
      const profile = { ...claude, model, reasoningEffort };
      const body = await sentBody(profile, claudeReply);
      expect(body.output_config).toEqual({ effort });
      expect(body.thinking).toStrictEqual({ type: "adaptive", display: "omitted" });
      expect(resolveReasoningDispatch(profile, "anthropic-messages", approved())?.anthropicOptions).toStrictEqual({
        thinkingEnabled: true, effort, thinkingDisplay: "omitted", interleavedThinking: false,
      });
    });
  });

  describe.each(["claude-opus-4-7", "claude-opus-4-7-20260416", "claude-opus-4-7-2026-04-16"])("%s 自适应思考", (model) => {
    it.each(["xhigh", "max"] as const)("保留锁版目录声明的原生 %s", async (reasoningEffort) => {
      const body = await sentBody({ ...claude, model, reasoningEffort }, claudeReply);
      expect(body.output_config).toEqual({ effort: reasoningEffort });
      expect(body.thinking).toStrictEqual({ type: "adaptive", display: "omitted" });
    });
  });

  describe.each(["claude-sonnet-4-5", "claude-haiku-4-5", "claude-opus-4-5", "claude-unknown"])("%s 预算型思考", (model) => {
    it.each(["xhigh", "max"] as const)("未声明 %s 时按 high 分配预算", async (reasoningEffort) => {
      const profile = { ...claude, model, reasoningEffort };
      const dispatch = resolveReasoningDispatch(profile, "anthropic-messages", approved());
      expect(dispatch).toMatchObject({ reasoningEffort: "high", anthropicOptions: { effort: "high" } });
      const body = await sentBody(profile, claudeReply);
      expect(body.output_config).toBeUndefined();
      expect(body.thinking).toMatchObject({ type: "enabled", budget_tokens: expect.any(Number) });
    });
  });

  it.each([0, -1, 1280.5, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1])("Claude 推理拒绝非法输出上限 %s", (maxOutputTokens) => {
    for (const model of [claude.model, budgetClaude.model]) {
      const profile = { ...budgetClaude, model, maxOutputTokens };
      expect(resolveReasoningDispatch(profile, "anthropic-messages", approved())).toBeNull();
    }
  });

  it("自适应 Claude 在 1024 输出上限下仍启用自适应思考且不带预算", async () => {
    const profile: BoundProfile = { ...claude, model: "claude-opus-4-6", reasoningEffort: "high", maxOutputTokens: 1024 };
    const body = await sentBody(profile, claudeReply);
    expect(body.max_tokens).toBe(1024);
    expect(body.thinking).toStrictEqual({ type: "adaptive", display: "omitted" });
    expect(body.output_config).toEqual({ effort: "high" });
  });

  it.each([512, 1024, 1025, 1279])("预算型 Claude 在 %i 输出上限下发请求前拒绝", async (maxOutputTokens) => {
    const profile = { ...budgetClaude, maxOutputTokens };
    expect(resolveReasoningDispatch(profile, "anthropic-messages", approved())).toBeNull();
    expect(await run(profile, claudeReply)).toStrictEqual({
      sent: [], events: [{ type: "round", reason: "error", calls: [], usage: null }],
    });
  });

  it.each([
    [budgetClaude.model, 1280], [budgetClaude.model, 2048], [budgetClaude.model, 8192],
    ["claude-sonnet-4-5", 2049], ["claude-sonnet-4-5", 8192],
  ] as const)("%s 在 %i 输出上限内显式分配思考预算并保留正文空间", async (model, maxOutputTokens) => {
    const profile = { ...budgetClaude, model, maxOutputTokens };
    const dispatch = resolveReasoningDispatch(profile, "anthropic-messages", approved());
    const body = await sentBody(profile, claudeReply);
    expect(body.max_tokens).toBe(maxOutputTokens);
    expect(body.output_config).toBeUndefined();
    expect(body.thinking).toMatchObject({ type: "enabled", display: "omitted" });
    const { budget_tokens } = body.thinking as { budget_tokens: number };
    expect(typeof budget_tokens).toBe("number");
    expect(budget_tokens).toBe(dispatch?.anthropicOptions?.thinkingBudgetTokens);
    expect(budget_tokens).toBeGreaterThanOrEqual(1024);
    expect(budget_tokens).toBeLessThanOrEqual(maxOutputTokens - 256);
  });

  it.each([
    gateway, { ...gateway, model: "gpt-4o" },
    { ...gateway, baseUrl: "https://api.moonshot.cn/v1", model: "kimi-k2" },
    { ...gateway, baseUrl: "https://gateway.invalid/v1", model: "qwen" },
  ])("$model 仅无工具首轮透传档位", async (profile) => {
    const enabled = { ...profile, reasoningEffort: "high" as const };
    expect((await sentBody(enabled, chatReply())).reasoning_effort).toBe("high");
    for (const request of [
      approved({ tools: true }), approved({ turns: [turn] }), approved({ tools: true, turns: [turn] }),
    ]) {
      expect(resolveReasoningDispatch(enabled, "openai-completions", request)).toEqual({ enabled: false });
      const body = await sentBody(enabled, chatReply(), request);
      expect(body).toStrictEqual(await sentBody(profile, chatReply(), request));
      expect(JSON.stringify(body)).not.toMatch(/thinking|reasoning/);
    }
  });

  it("非法档位在发请求前拒绝，网关降级也不能绕过校验", async () => {
    for (const profile of [completions, responses, claude, gateway]) {
      const invalid = { ...profile, reasoningEffort: "MAX" as ReasoningEffort };
      expect(await run(invalid, "", approved({ tools: true }))).toStrictEqual({
        sent: [], events: [{ type: "round", reason: "error", calls: [], usage: null }],
      });
    }
  });

  it("只有高档推理延长默认超时", () => {
    for (const effort of [undefined, "minimal", "low", "medium"] as const) expect(defaultStreamTimeoutMs(effort)).toBe(60_000);
    for (const effort of ["high", "xhigh", "max"] as const) expect(defaultStreamTimeoutMs(effort)).toBe(600_000);
  });

  it("DeepSeek 默认思考模型未开思考或工具续轮降级时发送 thinking: disabled，通用网关不发送", async () => {
    const deepseekFlash: BoundProfile = {
      ...gateway, id: "ds-flash", model: "deepseek-flash", baseUrl: "https://api.deepseek.com/v1",
    };
    const deepseekV4: BoundProfile = {
      ...gateway, id: "ds-v4", model: "deepseek-v4", baseUrl: "https://gateway.invalid/v1",
    };
    const deepseekReasoner: BoundProfile = {
      ...gateway, id: "ds-reasoner", model: "deepseek-reasoner", baseUrl: "https://api.deepseek.com/v1",
    };
    const genericGateway: BoundProfile = {
      ...gateway, id: "generic", model: "custom/chat", baseUrl: "https://gateway.invalid/v1",
    };

    for (const profile of [deepseekFlash, deepseekV4, deepseekReasoner]) {
      const plain = await sentBody(profile, chatReply());
      expect(plain.thinking).toStrictEqual({ type: "disabled" });

      const withTools = await sentBody({ ...profile, reasoningEffort: "high" }, chatReply(), approved({ tools: true }));
      expect(withTools.thinking).toStrictEqual({ type: "disabled" });
      expect(withTools.reasoning_effort).toBeUndefined();

      const finalTurn = await sentBody({ ...profile, reasoningEffort: "high" }, chatReply(), approved({ tools: false, turns: [turn] }));
      expect(finalTurn.thinking).toStrictEqual({ type: "disabled" });
      expect(finalTurn.tool_choice).toBe("none");
      expect(finalTurn.tools).toMatchObject([{ type: "function", function: { name: "find_source" } }]);
    }

    // 显式开启思考且无工具首轮时保留 reasoning_effort，不覆写 thinking: disabled
    const explicitThinking = await sentBody({ ...deepseekFlash, reasoningEffort: "high" }, chatReply());
    expect(explicitThinking.reasoning_effort).toBe("high");
    expect(explicitThinking.thinking).toBeUndefined();

    // 通用兼容网关不附带 DeepSeek 私有 thinking 字段
    const genericBody = await sentBody(genericGateway, chatReply());
    expect(genericBody.thinking).toBeUndefined();
    const genericFinalTurn = await sentBody(genericGateway, chatReply(), approved({ tools: false, turns: [turn] }));
    expect(genericFinalTurn.thinking).toBeUndefined();
    expect(genericFinalTurn.tool_choice).toBe("none");
  });
});

it("获准前缀指纹按档案、系统与提示原文隔离，保留字段边界", () => {
  const hash = computeApprovedPrefixHash("a", approved());
  expect(hash).toMatch(/^[0-9a-f]{64}$/u);
  expect(computeApprovedPrefixHash("a", approved({ tools: true, turns: [turn] }))).toBe(hash);
  expect(computeApprovedPrefixHash("b", approved())).not.toBe(hash);
  expect(computeApprovedPrefixHash("a", approved({ system: "另一个视角" }))).not.toBe(hash);
  expect(computeApprovedPrefixHash("a", approved({ prompt: "写纸船。 " }))).not.toBe(hash);
  expect(computeApprovedPrefixHash("a", approved({ system: "bc" })))
    .not.toBe(computeApprovedPrefixHash("ab", approved({ system: "c" })));
});
