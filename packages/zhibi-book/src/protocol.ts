import {
  validateBookCreateChapterRequest,
  validateBookPreserveDraftRequest,
  validateBookSaveRequest,
  validateRecoverParams,
} from "./save.js";
import type { BookIndex } from "./search-index.js";
import {
  BookReadError,
  BookSaveError,
  type BookFindRequest,
  type BookMaintenanceInput,
  type BookReadRef,
  type BookReadResult,
  type BookRepository,
  type BookSaveFactRequest,
  type BookSaveStyleRequest,
  type BookWorkspaceListing,
  type WorkspaceErrorCode,
  type WorkspacePortResponse,
} from "./types.js";

export interface MessagePortEndpoint {
  postMessage(message: unknown): void;
  onMessage(handler: (message: unknown) => void): () => void;
  onClose(handler: () => void): () => void;
  start?: () => void;
  close?: () => void;
}

export interface ServeWorkspaceOptions {
  index?: BookIndex;
  onRejectedFrame?: (info: { code: WorkspaceErrorCode; methodOrKind: string }) => void;
}

function isPlainRecord(val: unknown): val is Record<string, unknown> {
  return val !== null && typeof val === "object" && !Array.isArray(val);
}

function parseFindRequest(raw: unknown): BookFindRequest | null {
  if (!isPlainRecord(raw)) return null;
  const keyCount = Object.keys(raw).length;
  if (raw.kind === "status" && keyCount === 1) return { kind: "status" };
  if (raw.kind === "text" && keyCount === 2 && typeof raw.query === "string" &&
      raw.query.length <= 1024 && !raw.query.includes("\0")) {
    const query = raw.query.trim();
    return query.length > 0 ? { kind: "text", query } : null;
  }
  if (raw.kind !== "lastMention" || keyCount !== 3 ||
      typeof raw.entityId !== "string" || !raw.entityId.trim() || !isPlainRecord(raw.cutoff)) return null;
  const { chapterId, fileHashHex, offsetU16 } = raw.cutoff;
  if (Object.keys(raw.cutoff).length !== 3 || typeof chapterId !== "string" || !chapterId.trim() ||
      typeof fileHashHex !== "string" || !/^[0-9a-f]{64}$/.test(fileHashHex) ||
      typeof offsetU16 !== "number" || !Number.isSafeInteger(offsetU16) || offsetU16 < 0) return null;
  return { kind: "lastMention", entityId: raw.entityId, cutoff: { chapterId, fileHashHex, offsetU16 } };
}

/** 在 utility 进程将单个 v1 书库的文件仓与索引绑定到工作区端口。 */
export function serveWorkspacePort(
  endpoint: MessagePortEndpoint,
  repository: BookRepository,
  options?: ServeWorkspaceOptions,
): { close: () => void } {
  let closed = false;
  let listed = false;
  const index = options?.index;

  const send = (frame: WorkspacePortResponse) => {
    if (closed) return;
    endpoint.postMessage(frame);
  };

  const offMsg = endpoint.onMessage((raw) => {
    if (closed) return;
    if (!isPlainRecord(raw)) {
      options?.onRejectedFrame?.({ code: "INVALID_FRAME", methodOrKind: typeof raw });
      send({
        type: "workspace_err",
        reqId: "invalid",
        code: "INVALID_FRAME",
        message: "工作区请求帧必须是对象",
      });
      return;
    }

    // 显式拦截并拒绝旧 v4 RPC / 技能流 / 批处理帧
    if ("kind" in raw && raw.type !== "workspace_req") {
      const legacyKind = String(raw.kind);
      const reqId =
        typeof raw.reqId === "string"
          ? raw.reqId
          : typeof raw.runId === "string"
            ? raw.runId
            : typeof raw.clientJobRef === "string"
              ? raw.clientJobRef
              : "legacy_rejected";
      options?.onRejectedFrame?.({ code: "UNSUPPORTED_METHOD", methodOrKind: `legacy:${legacyKind}` });
      send({
        type: "workspace_err",
        reqId,
        code: "UNSUPPORTED_METHOD",
        message: `M1.2 工作区端口拒绝旧内核协议帧 "${legacyKind}"`,
      });
      return;
    }

    const reqId = typeof raw.reqId === "string" && raw.reqId.length > 0 ? raw.reqId : null;
    if (raw.type !== "workspace_req" || reqId === null) {
      options?.onRejectedFrame?.({
        code: "INVALID_FRAME",
        methodOrKind: String(raw.type ?? "missing_type"),
      });
      send({
        type: "workspace_err",
        reqId: reqId ?? "invalid",
        code: "INVALID_FRAME",
        message: "工作区请求帧缺少有效的 type: \"workspace_req\" 或 reqId",
      });
      return;
    }

    const method = raw.method;
    const supported =
      method === "list" ||
      method === "read" ||
      method === "find" ||
      method === "save" ||
      method === "saveFact" ||
      method === "saveStyle" ||
      method === "previewMaintenance" ||
      method === "applyMaintenance" ||
      method === "createChapter" ||
      method === "recover" ||
      method === "readRecovery" ||
      method === "preserveDraft" ||
      method === "listRecoveries";
    if (!supported) {
      const methodStr = String(method);
      options?.onRejectedFrame?.({ code: "UNSUPPORTED_METHOD", methodOrKind: methodStr });
      send({
        type: "workspace_err",
        reqId,
        code: "UNSUPPORTED_METHOD",
        message: `M1.2 工作区端口不受理方法 "${methodStr}"`,
      });
      return;
    }

    try {
      if (method === "list") {
        if (raw.params !== undefined) {
          throw new BookReadError("INVALID_READ_REF", "list 请求不接受参数");
        }
        const listing: BookWorkspaceListing = repository.list();
        send({ type: "workspace_ok", reqId, result: listing });
        if (listed) index?.refresh();
        listed = true;
        return;
      }

      if (method === "find") {
        const request = parseFindRequest(raw.params);
        if (request === null) {
          options?.onRejectedFrame?.({ code: "INVALID_FIND_REQUEST", methodOrKind: "find" });
          send({ type: "workspace_err", reqId, code: "INVALID_FIND_REQUEST", message: "检索词或最后提及的阅读位置无效" });
          return;
        }
        if (index === undefined) {
          send({ type: "workspace_ok", reqId, result: {
            progress: { state: "unavailable", indexed: 0, total: 0, message: "当前工作区未装配索引" }, hits: [], notice: null,
          } });
          return;
        }
        void index.find(request).then((result) => {
          send({ type: "workspace_ok", reqId, result });
        }, (error: unknown) => {
          send({ type: "workspace_err", reqId, code: "INTERNAL_ERROR", message: error instanceof Error ? error.message : String(error) });
        });
        return;
      }

      if (method === "read") {
        const result: BookReadResult = repository.read(raw.params as BookReadRef);
        send({ type: "workspace_ok", reqId, result });
        return;
      }

      if (method === "save" || method === "createChapter") {
        const result = method === "save"
          ? repository.save(validateBookSaveRequest(raw.params))
          : repository.createChapter(validateBookCreateChapterRequest(raw.params));
        send({ type: "workspace_ok", reqId, result });
        if (result.status === "saved") index?.refresh(result.chapterId);
        return;
      }

      if (method === "previewMaintenance" || method === "applyMaintenance") {
        if (Object.keys(raw).some((key) => !["type", "reqId", "method", "params"].includes(key))) {
          throw new BookSaveError("INVALID_MAINTENANCE_REQUEST", "维护请求不接受额外帧字段。");
        }
        if (method === "previewMaintenance") {
          const result = repository.previewMaintenance(raw.params as BookMaintenanceInput);
          send({ type: "workspace_ok", reqId, result });
          return;
        }
        const params = raw.params;
        if (!isPlainRecord(params) || Object.keys(params).length !== 2 ||
            !("input" in params) || typeof params.token !== "string") {
          throw new BookSaveError("INVALID_MAINTENANCE_REQUEST", "应用须提供原预览参数与确认令牌。");
        }
        const result = repository.applyMaintenance(params.input as BookMaintenanceInput, params.token);
        send({ type: "workspace_ok", reqId, result });
        if (result.status === "saved" || result.status === "indeterminate") {
          index?.refresh();
        } else if (index) {
          // 回滚期间索引线程也可能读到标记。过期令牌不应反复重建已就绪的索引。
          void index.find({ kind: "status" }).then(({ progress }) => {
            if (!closed && progress.state !== "ready") index.refresh();
          }, () => { if (!closed) index.refresh(); });
        }
        return;
      }

      if (method === "saveFact") {
        if (Object.keys(raw).some((key) => key !== "type" && key !== "reqId" && key !== "method" && key !== "params")) {
          throw new BookSaveError("INVALID_SAVE_FACT_REQUEST", "saveFact 不接受额外帧字段。");
        }
        // 和 read 一样，端口及本机调用共用仓储入口的参数校验。
        const result = repository.saveFact(raw.params as BookSaveFactRequest);
        send({ type: "workspace_ok", reqId, result });
        if (result.status === "saved") index?.refresh();
        return;
      }

      if (method === "saveStyle") {
        if (Object.keys(raw).some((key) => key !== "type" && key !== "reqId" && key !== "method" && key !== "params")) {
          throw new BookSaveError("INVALID_SAVE_STYLE_REQUEST", "saveStyle 不接受额外帧字段。");
        }
        const result = repository.saveStyle(raw.params as BookSaveStyleRequest);
        send({ type: "workspace_ok", reqId, result });
        if (result.status === "saved") index?.refresh();
        return;
      }

      if (method === "preserveDraft") {
        const request = validateBookPreserveDraftRequest(raw.params);
        send({ type: "workspace_ok", reqId, result: repository.preserveDraft(request) });
        return;
      }

      if (method === "recover" || method === "readRecovery") {
        const { saveId } = validateRecoverParams(raw.params);
        if (method === "recover") {
          const result = repository.recover(saveId);
          send({ type: "workspace_ok", reqId, result });
          if (result.status === "saved") index?.refresh(result.chapterId);
        } else {
          send({ type: "workspace_ok", reqId, result: repository.readRecovery(saveId) });
        }
        return;
      }

      if (raw.params !== undefined) {
        throw new BookSaveError("INVALID_SAVE_REQUEST", "listRecoveries 请求不接受参数");
      }
      send({ type: "workspace_ok", reqId, result: repository.listRecoveries() });
    } catch (err) {
      if (err instanceof BookReadError || err instanceof BookSaveError) {
        send({
          type: "workspace_err",
          reqId,
          code: err.code,
          message: err.message,
        });
        return;
      }
      send({
        type: "workspace_err",
        reqId,
        code: "INTERNAL_ERROR",
        message: err instanceof Error ? err.message : String(err),
      });
    }
  });

  const offClose = endpoint.onClose(() => {
    closed = true;
    offMsg();
  });

  endpoint.start?.();

  return {
    close() {
      if (closed) return;
      closed = true;
      offClose();
      offMsg();
    },
  };
}
