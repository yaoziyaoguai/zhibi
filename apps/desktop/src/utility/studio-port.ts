import { BookReadError, BookSaveError, serveWorkspacePort, type MessagePortEndpoint,
  type ServeWorkspaceOptions, type WorkspacePortResponse } from "@zhibi/book";
import type { StudioResponse, StudioTaskInput } from "../shared/studio-contract.js";
import { observeAdoption, prepareAdoption } from "./studio-adoption.js";
import { identifier, items, nonempty, record, studioCommand, StudioError } from "./studio-input.js";
import type { StudioSession } from "./studio-session.js";

/** 在不改 studio-input.ts 的边界内，对扩展任务字段做严格 IPC 校验并附加到解析后的任务对象。 */
function withExtendedTaskFields(rawTask: unknown, parsed: StudioTaskInput): StudioTaskInput {
  if (rawTask === null || typeof rawTask !== "object" || Array.isArray(rawTask)) return parsed;
  const p = rawTask as Record<string, unknown>;
  let deepMode: true | undefined;
  if (p.deepMode !== undefined) {
    if (p.deepMode !== true || parsed.intent !== "draft") {
      throw new StudioError("INVALID_STUDIO_REQUEST", "深度精写仅适用于整章起草。");
    }
    deepMode = true;
  }
  let rehearsal: readonly string[] | undefined;
  if (p.rehearsal !== undefined) {
    if (parsed.intent !== "discuss" || parsed.matrix || parsed.audition) {
      throw new StudioError("INVALID_STUDIO_REQUEST", "角色推演仅适用于普通讨论。");
    }
    const cast = items(p.rehearsal, "角色推演名单", 8, (item) => nonempty(item, "角色名", 80).trim());
    if (cast.length === 0) throw new StudioError("INVALID_STUDIO_REQUEST", "角色推演名单不能为空。");
    rehearsal = [...new Set(cast)];
  }
  if (deepMode === undefined && rehearsal === undefined) return parsed;
  return {
    ...parsed,
    ...(deepMode === true ? { deepMode: true as const } : {}),
    ...(rehearsal === undefined ? {} : { rehearsal }),
  };
}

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
      let result: unknown;
      let start: (() => void) | undefined;
      if (frame.method === "listChapterSeals") {
        if (frame.params !== undefined) throw new StudioError("INVALID_STUDIO_REQUEST", "封章列表命令不接受参数。");
        result = studio.listChapterSeals();
      } else if (frame.method === "sealChapter") {
        const params = record(frame.params, "封章参数");
        const chapterId = nonempty(params.chapterId, "章 ID", 512);
        const profileId = identifier(params.profileId, "模型档案");
        result = await studio.sealChapter({ chapterId, profileId });
      } else {
        const command = studioCommand(frame.method, frame.params);
        switch (command.method) {
          case "listTopics": result = studio.listTopics(); break;
          case "readTopic":
            if ("preview" in command.params) {
              const rawPreview = frame.params !== null && typeof frame.params === "object"
                ? (frame.params as Record<string, unknown>).preview : undefined;
              result = await studio.preview(command.params.topicId, withExtendedTaskFields(rawPreview, command.params.preview));
            } else {
              result = studio.readTopic(command.params.topicId);
            }
            break;
          case "editTopic": result = studio.editTopic(command.params); break;
          case "run": {
            if (applying !== null) throw new StudioError("NEEDS_REVIEW", "卷章或伏笔正在变更，请稍后重新核对取材。");
            launching++;
            try {
              const rawTask = frame.params !== null && typeof frame.params === "object"
                ? (frame.params as Record<string, unknown>).task : undefined;
              const prepared = await studio.prepareRun(command.params.topicId, withExtendedTaskFields(rawTask, command.params.task));
              result = { runId: prepared.runId };
              start = prepared.start;
            } finally { launching--; }
            break;
          }
          case "cancel": result = studio.cancel(command.params.runId); break;
          default:
            throw new StudioError("UNSUPPORTED_STUDIO_METHOD", "此创作命令不可用。");
        }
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
