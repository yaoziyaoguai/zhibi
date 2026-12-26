import type { LookupAddress } from "node:dns";
import { EventEmitter } from "node:events";
import type { RequestOptions } from "node:https";
import { PassThrough } from "node:stream";
import { describe, expect, it, vi } from "vitest";
import type { ApprovedRequest } from "@zhibi/narrative";
import { stream, type BoundProfile, type CloudEvent } from "../src/index.js";
import { resolveEndpoint, scopedFetch } from "../src/transport.js";

const socket = vi.hoisted(() => ({ lookup: vi.fn(), request: vi.fn() }));
vi.mock("node:dns", () => ({ lookup: socket.lookup }));
vi.mock("node:https", async (original) => ({ ...await original<typeof import("node:https")>(), request: socket.request }));

const gateway: BoundProfile = {
  id: "gateway", kind: "compatible", model: "model", apiKey: "controlled-credential",
  baseUrl: "https://writer.invalid:9443/tenant/v1", contextWindow: 64_000, maxOutputTokens: 8_000,
};
const endpoint = resolveEndpoint(gateway)!;
const post = { method: "POST", body: '{"model":"model"}' };

// 只隔离上游审批，保留锁版 SDK 的实际请求时序。
const payload: Pick<ApprovedRequest, "system" | "prompt" | "tools" | "turns"> = {
  system: "只据本轮材料。", prompt: "写折纸动作。", tools: false, turns: [],
};
const approved = payload as ApprovedRequest;

async function collect(events: AsyncIterable<CloudEvent>): Promise<CloudEvent[]> {
  const result: CloudEvent[] = [];
  for await (const event of events) result.push(event);
  return result;
}

describe("最终传输前的同步授权", () => {
  it("Anthropic SDK 等待期间授权失效，零请求并只返回错误终态", async () => {
    const anthropic: BoundProfile = {
      ...gateway, kind: "anthropic", baseUrl: "https://api.anthropic.com", model: "claude-sonnet-4-6",
    };
    let authorized = true;
    const beforeSend = vi.fn(() => {
      if (!authorized) throw new Error("不可外传的撤销原因");
    });
    const transport = vi.fn(async () => new Response(null, { status: 403 }));
    // 先启动迭代，让 SDK 进入异步准备阶段，再模拟另一主题登记新秘密。
    const pending = collect(stream(approved, anthropic, new AbortController().signal, { fetch: transport, beforeSend }));
    queueMicrotask(() => { authorized = false; });

    const events = await pending;
    expect(transport).toHaveBeenCalledTimes(0);
    expect(beforeSend).toHaveBeenCalledTimes(1);
    expect(events).toEqual([{ type: "round", reason: "error", calls: [], usage: null }]);
  });

  it("授权通过后在同一微任务内发送一次并正常收流", async () => {
    const order: string[] = [];
    const events = await collect(stream(approved, gateway, undefined, {
      beforeSend() {
        order.push("授权");
        queueMicrotask(() => order.push("下一微任务"));
      },
      async fetch() {
        order.push("发送");
        const chunk = { choices: [{ index: 0, delta: { content: "折好。" }, finish_reason: "stop" }] };
        return new Response(`data: ${JSON.stringify(chunk)}\n\ndata: [DONE]\n\n`, {
          headers: { "content-type": "text/event-stream" },
        });
      },
    }));
    expect(order).toEqual(["授权", "发送", "下一微任务"]);
    expect(events).toEqual([
      { type: "delta", text: "折好。" },
      { type: "round", reason: "stop", calls: [], usage: null },
    ]);
  });

  it("授权异常或请求已中止时不启动原生 HTTPS，SDK 只收到通用错误", async () => {
    socket.request.mockClear();
    const beforeSend = vi.fn(() => { throw new Error("不可外传的撤销原因"); });
    for (const signal of [new AbortController().signal, AbortSignal.abort(new Error("不可外传的中止原因"))]) {
      const send = scopedFetch(endpoint, gateway, signal, undefined, beforeSend);
      await expect(send(endpoint.url.href, post)).rejects.toThrow(/^Provider transport failed$/);
    }
    expect(beforeSend).toHaveBeenCalledTimes(1);
    expect(socket.request).not.toHaveBeenCalled();
  });
});

describe("模型连接与档案同源", () => {
  it("商业服务拒绝近似域名、非标准端口和错误的基础路径", () => {
    for (const baseUrl of ["https://api.openai.com.evil.invalid/v1", "https://api.openai.com:8443/v1", "https://api.openai.com"]) {
      expect(resolveEndpoint({ ...gateway, kind: "openai", baseUrl })).toBeNull();
    }
    for (const baseUrl of ["https://api.anthropic.com.evil.invalid", "https://api.anthropic.com/v1"]) {
      expect(resolveEndpoint({ ...gateway, kind: "anthropic", baseUrl })).toBeNull();
    }
  });

  it("HTTPS 网关拒绝本机、特殊 IP 的不同表示及有歧义的用户输入", () => {
    for (const baseUrl of [
      "http://writer.invalid/v1", "https://@writer.invalid/v1", "https://name:pw@writer.invalid/v1",
      "https://writer.invalid/v1?", "https://writer.invalid/v1#", "https://writer.invalid/v1?key=no",
      "https://writer.invalid\\@outside.invalid/v1", "https://writer.invalid/v1/CHAT/completions/",
      "https://localhost/v1", "https://printer.local/v1", "https://corp.internal/v1", "https://bare/v1",
      "https://127.1", "https://2130706433/", "https://0x7F000001", "https://10.1.2.3", "https://172.18.0.42",
      "https://169.254.169.254", "https://100.64.0.2", "https://224.0.0.1", "https://192.168.1.2",
      "https://[::1]", "https://[::ffff:127.0.0.1]", "https://[fd00::1]", "https://[fe80::1]", "https://[2001:db8::1]",
    ]) {
      expect(resolveEndpoint({ ...gateway, baseUrl }), baseUrl).toBeNull();
    }
    expect(endpoint.url.href).toBe("https://writer.invalid:9443/tenant/v1/chat/completions");
    expect(resolveEndpoint({ ...gateway, baseUrl: "https://8.8.8.8/v1" })).not.toBeNull();
    expect(resolveEndpoint({ ...gateway, baseUrl: "https://[2606:4700:4700::1111]/v1" })).not.toBeNull();
  });

  it("发送前验证最终 URL 与方法，不接受 SDK 带来的其他认证或额外请求", async () => {
    const transport = vi.fn(async (_input: string | URL | Request, _init?: RequestInit) => new Response("data: [DONE]\n\n", {
      headers: { "content-type": "text/event-stream" },
    }));
    const send = scopedFetch(endpoint, gateway, new AbortController().signal, transport);
    await expect(send("https://outside.invalid/v1/chat/completions", post)).rejects.toThrow();
    await expect(send(`${endpoint.url.href}?more=1`, post)).rejects.toThrow();
    await expect(send(endpoint.url.href, { method: "GET" })).rejects.toThrow();
    expect(transport).not.toHaveBeenCalled();
    const response = await send(endpoint.url.href, { ...post,
      headers: { authorization: "not-bound", "x-api-key": "not-bound", "openai-organization": "not-bound", cookie: "not-bound" },
    });
    expect(await response.text()).toBe("data: [DONE]\n\n");
    await expect(send(endpoint.url.href, post)).rejects.toThrow();
    expect(transport).toHaveBeenCalledTimes(1);
    const init = transport.mock.calls[0]![1]!;
    const headers = new Headers(init.headers);
    expect(init.redirect).toBe("error");
    expect(headers.get("authorization")).toBe(`Bearer ${gateway.apiKey}`);
    expect([...headers.values()]).not.toContain("not-bound");
  });

  it("原生 HTTPS 保持主机与证书校验，拨号只使用已审查的 DNS 返回值", async () => {
    const bytes = "data: [DONE]\n\n";
    const submitted = vi.fn();
    socket.request.mockImplementationOnce((_url, _options, receive) => Object.assign(new EventEmitter(), {
      end(body: string) {
        submitted(body);
        const response = Object.assign(new PassThrough(), { statusCode: 200, headers: { "content-type": "text/event-stream" } });
        receive(response);
        response.end(bytes);
      },
    }));
    const send = scopedFetch(endpoint, gateway, new AbortController().signal, undefined);
    const response = await send(endpoint.url.href, post);
    expect(await response.text()).toBe(bytes);
    expect(submitted).toHaveBeenCalledWith(post.body);
    expect(socket.request).toHaveBeenCalledTimes(1);
    const [url, options] = socket.request.mock.calls[0]! as [URL, RequestOptions];
    expect(url.href).toBe(endpoint.url.href);
    expect(options.method).toBe("POST");
    expect(options.rejectUnauthorized).toBe(true);
    expect(options.headers).toMatchObject({ authorization: `Bearer ${gateway.apiKey}` });
    expect(socket.lookup).not.toHaveBeenCalled();

    const publicV4 = { address: "8.8.8.8", family: 4 };
    const publicV6 = { address: "2606:4700:4700::1111", family: 6 };
    function dial(addresses: LookupAddress[] | Error, all = true) {
      const callback = vi.fn();
      socket.lookup.mockImplementationOnce((_name, _options, resolved) => {
        if (addresses instanceof Error) resolved(addresses);
        else resolved(null, addresses);
      });
      options.lookup!(url.hostname, { all }, callback);
      expect(socket.lookup).toHaveBeenLastCalledWith("writer.invalid", { all: true }, expect.any(Function));
      return callback;
    }
    expect(dial([publicV4, publicV6])).toHaveBeenCalledWith(null, [publicV4, publicV6]);
    expect(dial([publicV4], false)).toHaveBeenCalledWith(null, publicV4.address, 4);
    expect(dial([publicV4, { address: "127.0.0.1", family: 4 }])).toHaveBeenCalledWith(expect.any(Error), []);
    expect(dial([{ address: "fc00::1", family: 6 }])).toHaveBeenCalledWith(expect.any(Error), []);
    expect(dial(new Error("No DNS result"))).toHaveBeenCalledWith(expect.any(Error), []);
  });
});
