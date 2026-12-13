import { ChangeSet } from "@codemirror/state";
import type {
  AsyncJobEvent,
  AsyncJobHandle,
  BookWorkspaceClient,
  DraftSyncInput,
  DraftSyncResult,
  ScrapOperation,
  SerializedChangeSet,
  SkillInvokeInput,
  SkillRunEvent,
  SkillRunHandle,
  WorkspaceEvent,
} from "../types.js";
import {
  universalUuidv7,
  type ClientToHostFrame,
  type HostToClientFrame,
  type RpcEndpoint,
} from "./protocol.js";

interface AsyncPushQueue<T> {
  push(item: T): void;
  end(): void;
  iterable(onEarlyReturn: () => void): AsyncIterable<T>;
}

function createAsyncPushQueue<T>(): AsyncPushQueue<T> {
  const buffer: T[] = [];
  let ended = false;
  let waiter: ((res: IteratorResult<T>) => void) | null = null;

  return {
    push(item: T) {
      if (ended) return;
      if (waiter) {
        const resolve = waiter;
        waiter = null;
        resolve({ value: item, done: false });
      } else {
        buffer.push(item);
      }
    },
    end() {
      if (ended) return;
      ended = true;
      if (waiter) {
        const resolve = waiter;
        waiter = null;
        resolve({ value: undefined as unknown as T, done: true });
      }
    },
    iterable(onEarlyReturn: () => void): AsyncIterable<T> {
      return {
        [Symbol.asyncIterator](): AsyncIterator<T> {
          return {
            next(): Promise<IteratorResult<T>> {
              if (buffer.length > 0) {
                return Promise.resolve({ value: buffer.shift()!, done: false });
              }
              if (ended) {
                return Promise.resolve({ value: undefined as unknown as T, done: true });
              }
              return new Promise<IteratorResult<T>>((resolve) => {
                waiter = resolve;
              });
            },
            return(): Promise<IteratorResult<T>> {
              if (!ended) {
                ended = true;
                buffer.length = 0;
                onEarlyReturn();
              }
              return Promise.resolve({ value: undefined as unknown as T, done: true });
            },
          };
        },
      };
    },
  };
}

interface PendingDraftEnvelope {
  chapterId: string;
  clientOpId: string;
  baseRevision: number;
  changes: SerializedChangeSet;
  appliedProposalIds: string[];
  revertedProposalIds: string[];
  scrapOps: ScrapOperation[];
  waiters: Array<{
    resolve: (res: DraftSyncResult) => void;
    reject: (err: Error) => void;
  }>;
}

export interface ManagedBookWorkspaceClient extends BookWorkspaceClient {
  replaceEndpoint(nextEndpoint: RpcEndpoint): void;
  dispose(): void;
}

/**
 * 渲染端跨 `MessagePort` 客户端：
 * 1. 每章维护单飞不可拆信封折叠队列（`ChangeSet.compose` 合并在途变更，保留 `appliedProposalIds / revertedProposalIds / scrapOps` 不丢）；
 * 2. 客户端同步分配 UUIDv7 `runId`，支持 `AsyncIterator.return()` 自动发 `run_abort`；
 * 3. `utilityProcess` 断连关闭端口时立即终结全部挂起 Promise 与事件流（`ENGINE_DISCONNECTED`），新端口接入自动重绑订阅。
 */
export function createBookWorkspaceClient(initialEndpoint: RpcEndpoint): ManagedBookWorkspaceClient {
  let endpoint = initialEndpoint;
  let offMsg: (() => void) | null = null;
  let offClose: (() => void) | null = null;

  const pendingCalls = new Map<
    string,
    { resolve: (val: unknown) => void; reject: (err: Error) => void }
  >();
  const runStreams = new Map<string, AsyncPushQueue<SkillRunEvent>>();
  const jobStreams = new Map<string, AsyncPushQueue<AsyncJobEvent>>();
  const wsListeners = new Set<(ev: WorkspaceEvent) => void>();

  // 每章单飞状态机
  const inFlightByChapter = new Map<string, Promise<DraftSyncResult>>();
  const queuedEnvelopeByChapter = new Map<string, PendingDraftEnvelope>();
  const lastAckedRevisionByChapter = new Map<string, number>();

  const post = (frame: ClientToHostFrame) => {
    endpoint.postMessage(frame);
  };

  const failDisconnected = () => {
    const err = new Error("ENGINE_DISCONNECTED: Workspace utility process closed port");
    for (const p of pendingCalls.values()) {
      p.reject(err);
    }
    pendingCalls.clear();

    for (const [runId, q] of runStreams.entries()) {
      q.push({
        type: "failed",
        error: { code: "ENGINE_DISCONNECTED", detail: err.message },
      });
      q.end();
      runStreams.delete(runId);
    }

    for (const [jobId, q] of jobStreams.entries()) {
      q.push({ type: "failed", detail: err.message });
      q.end();
      jobStreams.delete(jobId);
    }
  };

  const bindEndpoint = (ep: RpcEndpoint) => {
    offMsg?.();
    offClose?.();
    endpoint = ep;

    offMsg = ep.onMessage((raw) => {
      const frame = raw as HostToClientFrame;
      if (!frame || typeof frame !== "object" || !("kind" in frame)) return;

      if (frame.kind === "rpc_ok") {
        const pending = pendingCalls.get(frame.reqId);
        if (pending) {
          pendingCalls.delete(frame.reqId);
          pending.resolve(frame.result);
        }
        return;
      }

      if (frame.kind === "rpc_err") {
        const pending = pendingCalls.get(frame.reqId);
        if (pending) {
          pendingCalls.delete(frame.reqId);
          pending.reject(new Error(frame.message));
        }
        return;
      }

      if (frame.kind === "run_event") {
        runStreams.get(frame.runId)?.push(frame.event);
        return;
      }

      if (frame.kind === "run_end") {
        const q = runStreams.get(frame.runId);
        if (q) {
          q.end();
          runStreams.delete(frame.runId);
        }
        return;
      }

      if (frame.kind === "job_event") {
        jobStreams.get(frame.clientJobRef)?.push(frame.event);
        return;
      }

      if (frame.kind === "job_end") {
        const q = jobStreams.get(frame.clientJobRef);
        if (q) {
          q.end();
          jobStreams.delete(frame.clientJobRef);
        }
        return;
      }

      if (frame.kind === "ws_event") {
        for (const fn of wsListeners) {
          fn(frame.event);
        }
      }
    });

    offClose = ep.onClose(failDisconnected);
    ep.start?.();

    if (wsListeners.size > 0) {
      post({ kind: "ws_subscribe", enabled: true });
    }
  };

  bindEndpoint(initialEndpoint);

  function callRpc<T>(facet: string, method: string, args: unknown[]): Promise<T> {
    const reqId = universalUuidv7();
    return new Promise<T>((resolve, reject) => {
      pendingCalls.set(reqId, {
        resolve: resolve as (val: unknown) => void,
        reject,
      });
      post({ kind: "rpc_call", reqId, facet, method, args });
    });
  }

  function makeFacetProxy<TFacet extends object>(facetName: string): TFacet {
    return new Proxy({} as TFacet, {
      get(_target, prop) {
        if (typeof prop !== "string") return undefined;
        return (...args: unknown[]) => callRpc(facetName, prop, args);
      },
    });
  }

  function dispatchQueuedDraftSync(chapterId: string): void {
    if (inFlightByChapter.has(chapterId)) return;
    const envelope = queuedEnvelopeByChapter.get(chapterId);
    if (!envelope) return;
    queuedEnvelopeByChapter.delete(chapterId);

    const payload: DraftSyncInput = {
      chapterId: envelope.chapterId,
      clientOpId: envelope.clientOpId,
      baseRevision: envelope.baseRevision,
      changes: envelope.changes,
      ...(envelope.appliedProposalIds.length > 0
        ? { appliedProposalIds: envelope.appliedProposalIds }
        : {}),
      ...(envelope.revertedProposalIds.length > 0
        ? { revertedProposalIds: envelope.revertedProposalIds }
        : {}),
      ...(envelope.scrapOps.length > 0 ? { scrapOps: envelope.scrapOps } : {}),
    };

    const flight = callRpc<DraftSyncResult>("drafts", "sync", [payload])
      .then((res) => {
        if (res.ok) {
          lastAckedRevisionByChapter.set(chapterId, res.revision);
        } else {
          // 当前批次冲突未落库时，清空同章后续预折叠队列并一并交回前端做 @codemirror/collab 重基
          const trailing = queuedEnvelopeByChapter.get(chapterId);
          if (trailing) {
            queuedEnvelopeByChapter.delete(chapterId);
            for (const w of trailing.waiters) w.resolve(res);
          }
        }
        for (const w of envelope.waiters) w.resolve(res);
        return res;
      })
      .catch((err: unknown) => {
        const error = err instanceof Error ? err : new Error(String(err));
        for (const w of envelope.waiters) w.reject(error);
        throw error;
      })
      .finally(() => {
        inFlightByChapter.delete(chapterId);
        if (queuedEnvelopeByChapter.has(chapterId)) {
          dispatchQueuedDraftSync(chapterId);
        }
      });

    inFlightByChapter.set(chapterId, flight);
  }

  function enqueueDraftSync(input: DraftSyncInput): Promise<DraftSyncResult> {
    return new Promise<DraftSyncResult>((resolve, reject) => {
      const existing = queuedEnvelopeByChapter.get(input.chapterId);
      if (!existing) {
        queuedEnvelopeByChapter.set(input.chapterId, {
          chapterId: input.chapterId,
          clientOpId: input.clientOpId,
          baseRevision: input.baseRevision,
          changes: input.changes,
          appliedProposalIds: [...(input.appliedProposalIds ?? [])],
          revertedProposalIds: [...(input.revertedProposalIds ?? [])],
          scrapOps: [...(input.scrapOps ?? [])],
          waiters: [{ resolve, reject }],
        });
      } else {
        // 不可拆信封原地折叠：合并 CM6 ChangeSet 且无损合并全部提案采纳/撤销与废稿动作
        const composed = ChangeSet.fromJSON(existing.changes).compose(
          ChangeSet.fromJSON(input.changes),
        );
        existing.changes = composed.toJSON() as SerializedChangeSet;
        existing.clientOpId = input.clientOpId;
        if (input.appliedProposalIds) {
          existing.appliedProposalIds.push(...input.appliedProposalIds);
        }
        if (input.revertedProposalIds) {
          existing.revertedProposalIds.push(...input.revertedProposalIds);
        }
        if (input.scrapOps) {
          existing.scrapOps.push(...input.scrapOps);
        }
        existing.waiters.push({ resolve, reject });
      }
      dispatchQueuedDraftSync(input.chapterId);
    });
  }

  async function flushAck(chapterId: string): Promise<number> {
    while (inFlightByChapter.has(chapterId) || queuedEnvelopeByChapter.has(chapterId)) {
      const active = inFlightByChapter.get(chapterId);
      if (active) {
        await active;
      } else {
        dispatchQueuedDraftSync(chapterId);
      }
    }
    const known = lastAckedRevisionByChapter.get(chapterId);
    if (known !== undefined) return known;
    const detail = await callRpc<{ revision: number }>("drafts", "getChapter", [chapterId]);
    lastAckedRevisionByChapter.set(chapterId, detail.revision);
    return detail.revision;
  }

  function buildClientRunHandle(runId: string): SkillRunHandle {
    const queue = createAsyncPushQueue<SkillRunEvent>();
    runStreams.set(runId, queue);
    let aborted = false;

    const sendAbort = () => {
      if (aborted) return;
      aborted = true;
      runStreams.delete(runId);
      post({ kind: "run_abort", runId });
    };

    return {
      runId,
      events: queue.iterable(sendAbort),
      steer(correctiveDirective: string): SkillRunHandle {
        const nextRunId = `run_${universalUuidv7()}`;
        const nextHandle = buildClientRunHandle(nextRunId);
        aborted = true;
        queue.end();
        runStreams.delete(runId);
        post({
          kind: "run_steer",
          prevRunId: runId,
          nextRunId,
          directive: correctiveDirective,
        });
        return nextHandle;
      },
      abort(): void {
        sendAbort();
        queue.end();
      },
    };
  }

  function buildClientJobHandle(
    method: "importManuscript" | "resumeJob",
    args: unknown[],
  ): AsyncJobHandle {
    const clientJobRef = `job_${universalUuidv7()}`;
    const queue = createAsyncPushQueue<AsyncJobEvent>();
    jobStreams.set(clientJobRef, queue);
    post({ kind: "job_start", clientJobRef, method, args });

    return {
      jobId: clientJobRef,
      events: queue.iterable(() => {
        jobStreams.delete(clientJobRef);
        post({ kind: "job_ctrl", clientJobRef, action: "cancel" });
      }),
      pause() {
        post({ kind: "job_ctrl", clientJobRef, action: "pause" });
      },
      resume() {
        post({ kind: "job_ctrl", clientJobRef, action: "resume" });
      },
      cancel() {
        post({ kind: "job_ctrl", clientJobRef, action: "cancel" });
        queue.end();
      },
    };
  }

  return {
    book: makeFacetProxy<BookWorkspaceClient["book"]>("book"),
    drafts: {
      sync: enqueueDraftSync,
      flushAck,
      reconnectHandshake: (openChapters) =>
        callRpc("drafts", "reconnectHandshake", [openChapters]),
      getChapter: async (chapterId) => {
        const view = await callRpc<Awaited<ReturnType<BookWorkspaceClient["drafts"]["getChapter"]>>>(
          "drafts",
          "getChapter",
          [chapterId],
        );
        lastAckedRevisionByChapter.set(chapterId, view.revision);
        return view;
      },
      auditDirtyParagraphs: (input) => callRpc("drafts", "auditDirtyParagraphs", [input]),
    },
    chapters: makeFacetProxy<BookWorkspaceClient["chapters"]>("chapters"),
    codex: makeFacetProxy<BookWorkspaceClient["codex"]>("codex"),
    outline: makeFacetProxy<BookWorkspaceClient["outline"]>("outline"),
    styles: makeFacetProxy<BookWorkspaceClient["styles"]>("styles"),
    scrapyard: makeFacetProxy<BookWorkspaceClient["scrapyard"]>("scrapyard"),
    search: makeFacetProxy<BookWorkspaceClient["search"]>("search"),
    skills: {
      list: (filter) => callRpc("skills", "list", [filter]),
      listRuns: (opts) => callRpc("skills", "listRuns", [opts]),
      approveExternal: (skillPath, grants) =>
        callRpc("skills", "approveExternal", [skillPath, grants]),
      invoke(input: SkillInvokeInput): SkillRunHandle {
        const runId = `run_${universalUuidv7()}`;
        const handle = buildClientRunHandle(runId);
        post({ kind: "run_start", runId, input });
        return handle;
      },
    },
    proposals: makeFacetProxy<BookWorkspaceClient["proposals"]>("proposals"),
    jobs: {
      listIncompleteJobs: () => callRpc("jobs", "listIncompleteJobs", []),
      resumeJob: (jobId) => buildClientJobHandle("resumeJob", [jobId]),
      importManuscript: (input) => buildClientJobHandle("importManuscript", [input]),
      exportManuscript: (input) => callRpc("jobs", "exportManuscript", [input]),
    },
    subscribe(listener) {
      const wasEmpty = wsListeners.size === 0;
      wsListeners.add(listener);
      if (wasEmpty) {
        post({ kind: "ws_subscribe", enabled: true });
      }
      return () => {
        wsListeners.delete(listener);
        if (wsListeners.size === 0) {
          post({ kind: "ws_subscribe", enabled: false });
        }
      };
    },
    close() {
      return callRpc<void>("__root__", "close", []);
    },
    replaceEndpoint(nextEndpoint: RpcEndpoint) {
      failDisconnected();
      bindEndpoint(nextEndpoint);
    },
    dispose() {
      offMsg?.();
      offClose?.();
      failDisconnected();
      wsListeners.clear();
    },
  };
}
