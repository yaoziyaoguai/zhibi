import { BookReadError, BookSaveError, serveWorkspacePort, type MessagePortEndpoint,
  type ServeWorkspaceOptions, type WorkspacePortResponse } from "@zhibi/book";
import type { StudioResponse } from "../shared/studio-contract.js";
import { observeAdoption, prepareAdoption } from "./studio-adoption.js";
import { identifier, studioCommand, StudioError } from "./studio-input.js";
import type { StudioSession } from "./studio-session.js";

export function serveBookAndStudio(endpoint: MessagePortEndpoint, studio: StudioSession, options: ServeWorkspaceOptions) {
  let receiveBook: (frame: unknown) => void;
  let closed = false;
  let launching = 0;
  let applying: string | null = null;
  const pending = new Map<string, { saveId: string; recovering: boolean }>();
  const sendStudio = (frame: StudioResponse) => { if (!closed) endpoint.postMessage(frame); };

  async function studioMessage(frame: Record<string, unknown>) {
    const reqId = typeof frame.reqId === "string" ? frame.reqId : "invalid";
    try {
      identifier(frame.reqId, "创作请求编号");
      if (frame.mountId !== studio.repo.mountId || "kind" in frame || "facet" in frame) {
        throw new StudioError("INVALID_STUDIO_REQUEST", "创作命令不属于当前书会话。");
      }
      const command = studioCommand(frame.method, frame.params);
      let result: unknown;
      let start: (() => void) | undefined;
      switch (command.method) {
        case "listTopics": result = studio.listTopics(); break;
        case "readTopic":
          result = "preview" in command.params ? await studio.preview(command.params.topicId, command.params.preview)
            : studio.readTopic(command.params.topicId);
          break;
        case "editTopic": result = studio.editTopic(command.params); break;
        case "run": {
          if (applying !== null) throw new StudioError("NEEDS_REVIEW", "卷章或伏笔正在变更，请稍后重新核对取材。");
          launching++;
          try {
            const prepared = await studio.prepareRun(command.params.topicId, command.params.task);
            result = { runId: prepared.runId };
            start = prepared.start;
          } finally { launching--; }
          break;
        }
        case "cancel": result = studio.cancel(command.params.runId); break;
      }
      sendStudio({ type: "studio_ok", reqId, result });
      if (!closed) start?.();
    } catch (error) {
      const safe = error instanceof StudioError || error instanceof BookReadError;
      sendStudio({ type: "studio_err", reqId, code: safe ? error.code : "STUDIO_UNAVAILABLE",
        message: safe ? error.message : "创作会话本机操作失败，作者文件仍由文件仓处理。",
        ...(error instanceof StudioError && error.current !== undefined ? { current: error.current } : {}) });
    }
  }

  const off = endpoint.onMessage((raw) => {
    if (closed) return;
    if (raw === null || typeof raw !== "object") { receiveBook(raw); return; }
    const frame = raw as Record<string, unknown>;
    if (frame.type === "studio_req") {
      void studioMessage(frame);
      return;
    }
    if (frame.type === "workspace_req" && typeof frame.reqId === "string" && frame.reqId.length > 0) {
      if (frame.adoption !== undefined) {
        try {
          const saveId = prepareAdoption(studio, frame);
          pending.set(frame.reqId, { saveId, recovering: false });
        } catch (error) {
          endpoint.postMessage({ type: "workspace_err", reqId: frame.reqId, code: "INVALID_SAVE_REQUEST",
            message: error instanceof StudioError || error instanceof BookSaveError || error instanceof BookReadError ? error.message :
              "无法保全采纳关系。请检查本机存储后重试。" } satisfies WorkspacePortResponse);
          return;
        }
        const { adoption, ...bookFrame } = frame;
        receiveBook(bookFrame);
        return;
      }
      if (frame.method === "applyMaintenance") {
        if (launching || studio.hasActiveRun || applying !== null) {
          endpoint.postMessage({ type: "workspace_err", reqId: frame.reqId, code: "INVALID_MAINTENANCE_REQUEST",
            message: "请先等待当前创作或维护完成，再重新预览。" } satisfies WorkspacePortResponse);
          return;
        }
        const maintenanceReqId = frame.reqId;
        applying = maintenanceReqId;
        try {
          receiveBook(raw);
        } finally {
          if (applying === maintenanceReqId) applying = null;
        }
        return;
      }
      if (frame.method === "recover" && frame.params !== null && typeof frame.params === "object" && "saveId" in frame.params &&
          typeof frame.params.saveId === "string") pending.set(frame.reqId, { saveId: frame.params.saveId, recovering: true });
    }
    receiveBook(raw);
  });

  const bookBinding = serveWorkspacePort({ ...endpoint,
    onMessage(handler) { receiveBook = handler; return off; },
    postMessage(message) {
      const reply = message as WorkspacePortResponse;
      if (applying === reply.reqId) applying = null;
      const tracked = pending.get(reply.reqId);
      if (tracked !== undefined) {
        pending.delete(reply.reqId);
        try {
          observeAdoption(studio, reply, tracked.saveId, tracked.recovering);
        } catch {
          // 文件仓真实回执不受本机创作记录写入影响。界面以已读回的采纳记录单独确认关联。
        }
      }
      endpoint.postMessage(reply);
    },
  }, studio.repo, options);

  const close = () => {
    if (closed) return;
    closed = true;
    applying = null;
    pending.clear();
    studio.close();
    bookBinding.close();
  };
  endpoint.onClose(close);
  return { close };
}
