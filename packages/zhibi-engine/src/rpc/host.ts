import type {
  AsyncJobHandle,
  BookWorkspaceKernel,
  SkillInvokeInput,
  SkillRunHandle,
} from "../types.js";
import type { ClientToHostFrame, HostToClientFrame, RpcEndpoint } from "./protocol.js";

/**
 * 将 `BookWorkspaceKernel` 绑定到 `utilityProcess` 的 `MessagePort` 端点。
 * 所有同步与异步分面调用、多路 `runId` 事件流、批任务进度与工作区广播均由此统一复用。
 */
export function attachBookWorkspaceHost(
  kernel: BookWorkspaceKernel,
  endpoint: RpcEndpoint,
): { detach: () => void } {
  const activeRuns = new Map<string, { handle: SkillRunHandle; input: SkillInvokeInput }>();
  const activeJobs = new Map<string, AsyncJobHandle>();
  let unsubWorkspace: (() => void) | null = null;

  const send = (frame: HostToClientFrame) => {
    endpoint.postMessage(frame);
  };

  const pumpRunEvents = async (runId: string, handle: SkillRunHandle) => {
    try {
      for await (const ev of handle.events) {
        send({ kind: "run_event", runId, event: ev });
      }
    } catch (err) {
      send({
        kind: "run_event",
        runId,
        event: {
          type: "failed",
          error: {
            code: "PROVIDER_ERROR",
            detail: err instanceof Error ? err.message : String(err),
          },
        },
      });
    } finally {
      activeRuns.delete(runId);
      send({ kind: "run_end", runId });
    }
  };

  const pumpJobEvents = async (clientJobRef: string, handle: AsyncJobHandle) => {
    try {
      for await (const ev of handle.events) {
        send({ kind: "job_event", clientJobRef, realJobId: handle.jobId, event: ev });
      }
    } catch (err) {
      send({
        kind: "job_event",
        clientJobRef,
        realJobId: handle.jobId,
        event: { type: "failed", detail: err instanceof Error ? err.message : String(err) },
      });
    } finally {
      activeJobs.delete(clientJobRef);
      send({ kind: "job_end", clientJobRef });
    }
  };

  const offMsg = endpoint.onMessage(async (raw) => {
    const frame = raw as ClientToHostFrame;
    if (!frame || typeof frame !== "object" || !("kind" in frame)) return;

    if (frame.kind === "ws_subscribe") {
      if (frame.enabled && !unsubWorkspace) {
        unsubWorkspace = kernel.subscribe((event) => send({ kind: "ws_event", event }));
      } else if (!frame.enabled && unsubWorkspace) {
        unsubWorkspace();
        unsubWorkspace = null;
      }
      return;
    }

    if (frame.kind === "run_start") {
      const handle = kernel.skills.invoke(frame.input);
      activeRuns.set(frame.runId, { handle, input: frame.input });
      void pumpRunEvents(frame.runId, handle);
      return;
    }

    if (frame.kind === "run_steer") {
      const prev = activeRuns.get(frame.prevRunId);
      if (prev) {
        const steered = prev.handle.steer(frame.directive);
        activeRuns.delete(frame.prevRunId);
        activeRuns.set(frame.nextRunId, {
          handle: steered,
          input: {
            ...prev.input,
            directive: prev.input.directive
              ? `${prev.input.directive}\n补充纠偏：${frame.directive}`
              : frame.directive,
          },
        });
        void pumpRunEvents(frame.nextRunId, steered);
      } else {
        send({
          kind: "run_event",
          runId: frame.nextRunId,
          event: {
            type: "failed",
            error: { code: "ABORTED", detail: "前序运行已结束，无法在原流上追加纠偏" },
          },
        });
        send({ kind: "run_end", runId: frame.nextRunId });
      }
      return;
    }

    if (frame.kind === "run_abort") {
      activeRuns.get(frame.runId)?.handle.abort();
      activeRuns.delete(frame.runId);
      return;
    }

    if (frame.kind === "job_start") {
      const handle =
        frame.method === "importManuscript"
          ? kernel.jobs.importManuscript(frame.args[0] as Parameters<BookWorkspaceKernel["jobs"]["importManuscript"]>[0])
          : kernel.jobs.resumeJob(frame.args[0] as string);
      activeJobs.set(frame.clientJobRef, handle);
      void pumpJobEvents(frame.clientJobRef, handle);
      return;
    }

    if (frame.kind === "job_ctrl") {
      const jh = activeJobs.get(frame.clientJobRef);
      if (!jh) return;
      if (frame.action === "pause") jh.pause();
      else if (frame.action === "resume") jh.resume();
      else if (frame.action === "cancel") jh.cancel();
      return;
    }

    if (frame.kind === "rpc_call") {
      try {
        let result: unknown;
        if (frame.facet === "__root__" && frame.method === "close") {
          result = await kernel.close();
        } else {
          const facetObj = (kernel as unknown as Record<string, Record<string, (...a: unknown[]) => unknown>>)[
            frame.facet
          ];
          const fn = facetObj?.[frame.method];
          if (typeof fn !== "function") {
            throw new Error(`Unknown kernel RPC method "${frame.facet}.${frame.method}"`);
          }
          result = await fn.apply(facetObj, frame.args);
        }
        send({ kind: "rpc_ok", reqId: frame.reqId, result });
      } catch (err) {
        send({
          kind: "rpc_err",
          reqId: frame.reqId,
          message: err instanceof Error ? err.message : String(err),
        });
      }
    }
  });

  const cleanupAll = () => {
    offMsg();
    if (unsubWorkspace) {
      unsubWorkspace();
      unsubWorkspace = null;
    }
    for (const r of activeRuns.values()) r.handle.abort();
    activeRuns.clear();
    for (const j of activeJobs.values()) j.cancel();
    activeJobs.clear();
  };

  const offClose = endpoint.onClose(cleanupAll);
  endpoint.start?.();

  return {
    detach() {
      offClose();
      cleanupAll();
    },
  };
}
