import type { LookupAddress } from "node:dns";
import { EventEmitter } from "node:events";
import type { RequestOptions } from "node:https";
import { PassThrough } from "node:stream";
import { describe, expect, it, vi } from "vitest";
import type { BoundProfile } from "../src/index.js";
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
