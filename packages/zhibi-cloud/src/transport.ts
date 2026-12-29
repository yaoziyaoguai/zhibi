import { execFileSync } from "node:child_process";
import { lookup } from "node:dns";
import { Agent, request as httpsRequest } from "node:https";
import { BlockList, isIP, type LookupFunction } from "node:net";
import { Readable } from "node:stream";
import type { BoundProfile } from "./index.js";

interface ProviderEndpoint {
  baseUrl: string;
  url: URL;
  api: "openai-completions" | "openai-responses" | "anthropic-messages";
}

const NONPUBLIC_V4 = new BlockList();
for (const [address, prefix] of [
  ["0.0.0.0", 8], ["10.0.0.0", 8], ["100.64.0.0", 10], ["127.0.0.0", 8],
  ["169.254.0.0", 16], ["172.16.0.0", 12], ["192.0.0.0", 24], ["192.0.2.0", 24],
  ["192.88.99.0", 24], ["192.168.0.0", 16], ["198.18.0.0", 15], ["198.51.100.0", 24],
  ["203.0.113.0", 24], ["224.0.0.0", 3],
] as const) {
  NONPUBLIC_V4.addSubnet(address, prefix);
}
const GLOBAL_UNICAST_V6 = new BlockList();
GLOBAL_UNICAST_V6.addSubnet("2000::", 3, "ipv6");
const SPECIAL_V6 = new BlockList();
for (const [address, prefix] of [["2001::", 23], ["2001:db8::", 32], ["2002::", 16], ["3fff::", 20]] as const) {
  SPECIAL_V6.addSubnet(address, prefix, "ipv6");
}

function isPublicAddress(address: string): boolean {
  const family = isIP(address);
  if (family === 4) return !NONPUBLIC_V4.check(address);
  return family === 6 && GLOBAL_UNICAST_V6.check(address, "ipv6") && !SPECIAL_V6.check(address, "ipv6");
}

// 在实际 TCP 拨号的 lookup 回调交付已校验的地址，不做先查后连的第二次解析。
const publicLookup: LookupFunction = (hostname, options, callback) => {
  lookup(hostname, { all: true }, (error, addresses) => {
    if (error !== null || addresses.length === 0 || addresses.some(({ address }) => !isPublicAddress(address))) {
      callback(new Error("Provider hostname did not resolve to public addresses"), []);
    } else if (options.all === true) {
      callback(null, addresses);
    } else {
      const first = addresses[0]!;
      callback(null, first.address, first.family);
    }
  });
};

export function resolveEndpoint(profile: BoundProfile): ProviderEndpoint | null {
  const { kind, baseUrl } = profile;
  if (!/^https:\/\/[^/?#@]+(?:\/[^?#]*)?$/iu.test(baseUrl) || /[\s\\\u0000-\u001f\u007f]/u.test(baseUrl)) return null;
  const base = URL.parse(baseUrl);
  if (base === null) return null;
  const path = base.pathname.replace(/\/+$/u, "");
  if (kind === "openai") {
    if (base.origin !== "https://api.openai.com" || path !== "/v1") return null;
  } else if (kind === "anthropic") {
    if (base.origin !== "https://api.anthropic.com" || path !== "") return null;
  } else {
    if (kind !== "compatible" || /\/chat\/completions$/iu.test(path)) return null;
    const hostname = base.hostname.startsWith("[") ? base.hostname.slice(1, -1) : base.hostname;
    if (isIP(hostname) !== 0) {
      // IP 字面量不经过 Node 的 lookup。
      if (!isPublicAddress(hostname)) return null;
    } else if (!hostname.includes(".") || /(?:^|\.)(?:localhost|localdomain|local|internal|lan|home|home\.arpa)$/u.test(hostname)
      || !hostname.split(".").every((label) => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/u.test(label))) {
      return null;
    }
  }
  const canonical = `${base.origin}${path}`;
  // OpenAI GPT-6 Sol/Astra 与 5.6 Sol 走 Responses API；其余模型与兼容网关沿用 Chat Completions。
  if (kind === "openai" && /^gpt-(?:5\.6-sol|6(?:\.\d+)?-(?:sol|astra))$/iu.test(profile.model)) {
    return { baseUrl: canonical, url: new URL(`${canonical}/responses`), api: "openai-responses" };
  }
  if (kind === "anthropic") return { baseUrl: canonical, url: new URL(`${canonical}/v1/messages?beta=true`), api: "anthropic-messages" };
  return { baseUrl: canonical, url: new URL(`${canonical}/chat/completions`), api: "openai-completions" };
}

const DIRECT_AGENT = new Agent({ keepAlive: false });
const SSE_CONTENT_TYPE = "text/event-stream";
const MAC_PROXY_HIT_TTL_MS = 30_000;
const MAC_PROXY_MISS_TTL_MS = 5_000;
let openAiAgent: Agent | undefined;
let openAiAgentProxyUrl: string | undefined;
let cachedMacLoopbackProxy: { readonly value: string | undefined; readonly expiresAt: number } | undefined;

/** 仅用于测试重置 macOS 回环代理探测缓存。 */
export function resetMacLoopbackProxyCacheForTest(): void {
  cachedMacLoopbackProxy = undefined;
  openAiAgent = undefined;
  openAiAgentProxyUrl = undefined;
}

/** macOS 下未显式传入 ZHIBI_OPENAI_PROXY 时，仅自动读取系统代理中的本机回环地址（127.0.0.1 / localhost / ::1），严禁转发至外部代理。 */
function detectMacSystemLoopbackProxy(): string | undefined {
  const now = Date.now();
  if (cachedMacLoopbackProxy !== undefined && now < cachedMacLoopbackProxy.expiresAt) {
    return cachedMacLoopbackProxy.value;
  }
  if (process.platform !== "darwin" || process.env.VITEST) {
    cachedMacLoopbackProxy = { value: undefined, expiresAt: now + MAC_PROXY_HIT_TTL_MS };
    return undefined;
  }
  try {
    const out = execFileSync("/usr/sbin/scutil", ["--proxy"], { encoding: "utf8", timeout: 800 });
    if (!/HTTPSEnable\s*:\s*1/u.test(out)) {
      cachedMacLoopbackProxy = { value: undefined, expiresAt: now + MAC_PROXY_MISS_TTL_MS };
      return undefined;
    }
    const host = /HTTPSProxy\s*:\s*(\S+)/u.exec(out)?.[1]?.trim().toLowerCase();
    const portStr = /HTTPSPort\s*:\s*(\d+)/u.exec(out)?.[1];
    const port = portStr ? Number(portStr) : NaN;
    if (
      host &&
      (host === "127.0.0.1" || host === "localhost" || host === "::1") &&
      Number.isInteger(port) &&
      port >= 1 &&
      port <= 65535
    ) {
      const normalizedHost = host === "::1" ? "[::1]" : host;
      const proxyUrl = `http://${normalizedHost}:${port}`;
      cachedMacLoopbackProxy = { value: proxyUrl, expiresAt: now + MAC_PROXY_HIT_TTL_MS };
      return proxyUrl;
    }
    cachedMacLoopbackProxy = { value: undefined, expiresAt: now + MAC_PROXY_MISS_TTL_MS };
  } catch {
    // 短暂负缓存，避免系统代理稍后开启或单次 scutil 超时后永久锁死直连
    cachedMacLoopbackProxy = { value: undefined, expiresAt: now + MAC_PROXY_MISS_TTL_MS };
  }
  return undefined;
}

function supportsHttpsProxyEnv(): boolean {
  const [major, minor] = process.versions.node.split(".");
  const version = Number(major);
  const minorVersion = Number(minor);
  return (version === 22 && minorVersion >= 21) || (version === 24 && minorVersion >= 5) || version > 24;
}

function agentFor(url: URL): Agent {
  if (url.origin !== "https://api.openai.com") return DIRECT_AGENT;
  const explicitProxy = process.env.ZHIBI_OPENAI_PROXY;
  const proxy = explicitProxy ?? detectMacSystemLoopbackProxy();
  if (proxy === undefined) return DIRECT_AGENT;
  if (!supportsHttpsProxyEnv()) {
    if (explicitProxy !== undefined) {
      throw new Error("Node runtime does not support the configured HTTPS proxy");
    }
    return DIRECT_AGENT;
  }
  if (openAiAgent === undefined || openAiAgentProxyUrl !== proxy) {
    const options = { keepAlive: false, proxyEnv: { HTTPS_PROXY: proxy, NO_PROXY: process.env.ZHIBI_OPENAI_NO_PROXY } };
    openAiAgent = new Agent(options);
    openAiAgentProxyUrl = proxy;
  }
  return openAiAgent;
}

function isEventStream(contentType: string | null | undefined): boolean {
  return contentType?.split(";", 1)[0]?.trim().toLowerCase() === SSE_CONTENT_TYPE;
}

function directRequest(url: URL, headers: Headers, body: string, signal: AbortSignal): Promise<ReadableStream> {
  return new Promise((resolve, reject) => {
    const outgoing = httpsRequest(url, {
      method: "POST",
      headers: Object.fromEntries(headers),
      signal,
      agent: agentFor(url),
      lookup: publicLookup,
      rejectUnauthorized: true,
    }, (incoming) => {
      const encoding = incoming.headers["content-encoding"];
      if (incoming.statusCode !== 200 || !isEventStream(incoming.headers["content-type"])
        || (encoding !== undefined && encoding !== "identity")) {
        incoming.destroy();
        reject(new Error("Provider response rejected"));
        return;
      }
      resolve(Readable.toWeb(incoming));
    });
    outgoing.once("error", reject).end(body);
  });
}

export function scopedFetch(
  endpoint: ProviderEndpoint,
  profile: BoundProfile,
  roundSignal: AbortSignal,
  transport: typeof globalThis.fetch | undefined,
  beforeSend?: () => void,
): typeof globalThis.fetch {
  const { kind, apiKey } = profile;
  let dispatched = false;
  return async (input, init) => {
    const requestedUrl = input instanceof Request ? input.url : String(input);
    if (dispatched || requestedUrl !== endpoint.url.href || init?.method?.toUpperCase() !== "POST"
      || typeof init.body !== "string") {
      throw new Error("Unexpected SDK provider request");
    }
    dispatched = true;
    const signal = init.signal == null ? roundSignal : AbortSignal.any([roundSignal, init.signal]);
    const body = init.body;
    const headers = new Headers({
      accept: SSE_CONTENT_TYPE,
      "accept-encoding": "identity",
      "content-type": "application/json",
      "content-length": String(Buffer.byteLength(body)),
    });
    // 不转发 SDK 默认头、环境注入头或 Cookie，只在已绑定的请求上注入凭据。
    if (kind === "anthropic") {
      headers.set("x-api-key", apiKey);
      headers.set("anthropic-version", "2023-06-01");
    } else {
      headers.set("authorization", `Bearer ${apiKey}`);
    }
    const send = async () => {
      // SDK 的异步准备期间授权可能失效，复核到发送之间不能让出执行权。
      signal.throwIfAborted();
      beforeSend?.();
      if (transport === undefined) return directRequest(endpoint.url, headers, body, signal);
      const response = await transport(endpoint.url.href, { method: "POST", headers, body, signal, redirect: "error" });
      const stream = response.body;
      if (response.status !== 200 || response.redirected || (response.url !== "" && response.url !== endpoint.url.href)
        || !isEventStream(response.headers.get("content-type")) || stream === null) {
        if (stream !== null) await stream.cancel();
        throw new Error("Provider response rejected");
      }
      return stream;
    };
    const cancelled = new Promise<never>((_, reject) => {
      signal.addEventListener("abort", () => reject(new Error("Provider request aborted")), { once: true });
    });
    let stream: ReadableStream;
    try {
      stream = await Promise.race([send(), cancelled]);
    } catch {
      // 授权、中止和传输错误都可能包含私有信息，不可交给 SDK 日志。
      throw new Error("Provider transport failed");
    }
    return new Response(stream.pipeThrough(new TransformStream(), { signal }), {
      headers: { "content-type": SSE_CONTENT_TYPE },
    });
  };
}
