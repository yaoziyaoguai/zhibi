import type { AsyncJobEvent, SkillInvokeInput, SkillRunEvent, WorkspaceEvent } from "../types.js";

/**
 * 兼容 DOM MessagePort、Electron MessagePortMain 与 Node worker_threads MessagePort 的最小传输契约。
 */
export interface RpcEndpoint {
  postMessage(message: unknown): void;
  onMessage(handler: (message: unknown) => void): () => void;
  onClose(handler: () => void): () => void;
  start?: () => void;
}

export type ClientToHostFrame =
  | { kind: "rpc_call"; reqId: string; facet: string; method: string; args: unknown[] }
  | { kind: "run_start"; runId: string; input: SkillInvokeInput }
  | { kind: "run_steer"; prevRunId: string; nextRunId: string; directive: string }
  | { kind: "run_abort"; runId: string }
  | { kind: "job_start"; clientJobRef: string; method: "importManuscript" | "resumeJob"; args: unknown[] }
  | { kind: "job_ctrl"; clientJobRef: string; action: "pause" | "resume" | "cancel" }
  | { kind: "ws_subscribe"; enabled: boolean };

export type HostToClientFrame =
  | { kind: "rpc_ok"; reqId: string; result: unknown }
  | { kind: "rpc_err"; reqId: string; message: string }
  | { kind: "run_event"; runId: string; event: SkillRunEvent }
  | { kind: "run_end"; runId: string }
  | { kind: "job_event"; clientJobRef: string; realJobId: string; event: AsyncJobEvent }
  | { kind: "job_end"; clientJobRef: string }
  | { kind: "ws_event"; event: WorkspaceEvent };

/** 零 Node 依赖的浏览器/Node 通用单调 UUIDv7 生成器（供渲染端同步分配 clientOpId / runId） */
let lastClientMs = 0;
let clientSeq = 0;

export function universalUuidv7(): string {
  const now = Date.now();
  if (now === lastClientMs) {
    clientSeq = (clientSeq + 1) & 0x0fff;
  } else {
    lastClientMs = now;
    clientSeq = 0;
  }
  const bytes = new Uint8Array(16);
  globalThis.crypto.getRandomValues(bytes);
  const hi = Math.floor(now / 0x100000000);
  const lo = now >>> 0;
  bytes[0] = (hi >>> 8) & 0xff;
  bytes[1] = hi & 0xff;
  bytes[2] = (lo >>> 24) & 0xff;
  bytes[3] = (lo >>> 16) & 0xff;
  bytes[4] = (lo >>> 8) & 0xff;
  bytes[5] = lo & 0xff;
  bytes[6] = 0x70 | ((clientSeq >>> 8) & 0x0f);
  bytes[7] = clientSeq & 0xff;
  bytes[8] = (bytes[8]! & 0x3f) | 0x80;
  let hex = "";
  for (let i = 0; i < 16; i++) {
    hex += bytes[i]!.toString(16).padStart(2, "0");
  }
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`;
}
