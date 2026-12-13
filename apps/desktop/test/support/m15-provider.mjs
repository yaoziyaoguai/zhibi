import { createHash } from "node:crypto";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import https from "node:https";
import { syncBuiltinESMExports } from "node:module";
import path from "node:path";
import { Readable } from "node:stream";
import { setTimeout as delay } from "node:timers/promises";

export const testProfiles = ["north", "south"].map((name, index) => ({
  id: `compatible-${index + 1}`,
  endpoint: `https://${name}.invalid/v1`,
  model: `story-${name}`,
  syntheticKey: `synthetic-only-${name}-not-a-provider-key`,
}));

// 序号只做并发信箱。响应必须对应这份实际送到 HTTPS 的完整请求，不能用另一份样稿重放。
export function matchResponse(seq, requestSha256, response) {
  if (response.requestSha256 !== requestSha256) throw new Error(`第 ${seq} 轮受控回答与实际请求指纹不匹配`);
  return response.reply;
}

async function* frames(controlDir, seq, model, signal, requestSha256, record) {
  const read = async (filename) => {
    const file = path.join(controlDir, filename);
    const deadline = performance.now() + 30_000;
    while (!fs.existsSync(file)) {
      signal.throwIfAborted();
      if (performance.now() > deadline) throw new Error("受控模型未收到本轮响应");
      await delay(15);
    }
    return JSON.parse(fs.readFileSync(file, "utf8"));
  };
  const reply = matchResponse(seq, requestSha256, await read(`reply-${seq}.json`));
  record({ kind: "studio_response_bound", seq, requestSha256, reply });
  const sse = (choices, usage) => Buffer.from(`data: ${JSON.stringify({
    id: `chatcmpl-${seq}`, model, object: "chat.completion.chunk", created: 1, choices, usage,
  })}\n\n`);
  const chunk = (delta, finish_reason = null) => sse([{ index: 0, delta, finish_reason }]);
  yield chunk({ role: "assistant" });
  if (reply.toolQuery !== undefined) {
    yield chunk({ tool_calls: [{ index: 0, type: "function", id: `call_${seq}`,
      function: { name: "find_source", arguments: JSON.stringify({ query: reply.toolQuery }) } }] });
    yield chunk({}, "tool_calls");
  } else {
    const split = reply.pauseAt === undefined ? Math.floor(reply.text.length / 2) : reply.pauseAt;
    const first = chunk({ content: reply.text.slice(0, split) });
    // 在 UTF-8 多字节字符内断开，不能把一次 data 事件当成完整的 SSE 消息。
    const cut = first.findIndex((byte) => byte >= 0xc0) + 1;
    if (cut > 0) yield first.subarray(0, cut);
    yield first.subarray(cut);
    if (reply.pauseAt !== undefined) await read(`release-${seq}.json`);
    yield chunk({ content: reply.text.slice(split) });
    yield chunk({}, reply.finish === undefined ? "stop" : reply.finish);
  }
  yield sse([], { prompt_tokens: 112, completion_tokens: 51, total_tokens: 163 });
  yield Buffer.from("data: [DONE]\n\n");
}

/** 只在已封禁真实 socket 的测试 utility 安装，保留生产 SDK、协议适配、鉴权和流解析。 */
export function installControlledProvider(controlDir, record) {
  let seq = 0;
  https.request = (url, options, receive) => {
    const outgoing = new EventEmitter();
    outgoing.end = (body) => {
      const profile = testProfiles.find((item) => `${item.endpoint}/chat/completions` === url.href);
      const headers = options.headers;
      const request = JSON.parse(body);
      if (profile === undefined || request.model !== profile.model || request.stream !== true ||
          headers.authorization !== `Bearer ${profile.syntheticKey}` || options.method !== "POST" ||
          headers["content-type"] !== "application/json" || headers.accept !== "text/event-stream" ||
          headers["content-length"] !== String(Buffer.byteLength(body)) || options.rejectUnauthorized !== true ||
          testProfiles.some(({ syntheticKey }) => body.includes(syntheticKey))) {
        record({ kind: "studio_rejected_wire" });
        throw new Error("受控提供方拒绝未绑定的档案、请求头或请求正文");
      }
      const number = ++seq;
      const sha256 = createHash("sha256").update(body).digest("hex");
      record({ kind: "studio_wire", seq: number, profileId: profile.id, url: url.href, authMatched: true, body, sha256 });
      options.signal.addEventListener("abort", () => record({ kind: "studio_wire_aborted", seq: number }), { once: true });
      const incoming = Readable.from(frames(controlDir, number, request.model, options.signal, sha256, record), { objectMode: false });
      incoming.statusCode = 200;
      incoming.headers = { "content-type": "text/event-stream; charset=utf-8" };
      receive(incoming);
    };
    return outgoing;
  };
  syncBuiltinESMExports();
  record({ kind: "studio_transport_ready" });
}
