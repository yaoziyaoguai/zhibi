import {
  BookReadError,
  BookSaveError,
  type BookCreateChapterRequest,
  type BookCreateChapterResult,
  type BookDraftReceipt,
  type BookFindRequest,
  type BookFindResult,
  type BookMaintenanceInput,
  type BookMaintenancePreview,
  type BookMaintenanceReceipt,
  type BookPreserveDraftRequest,
  type BookReadErrorCode,
  type BookReadRef,
  type BookReadResult,
  type BookRecoveryCandidate,
  type BookRecoveryDetail,
  type BookSaveErrorCode,
  type BookSaveFactRequest,
  type BookSaveFactResult,
  type BookSaveStyleRequest,
  type BookSaveStyleResult,
  type BookSaveRequest,
  type BookSaveResult,
  type BookWorkspaceListing,
  type WorkspaceErrorCode,
  type WorkspacePortRequest,
  type WorkspacePortResponse,
} from "./types.js";
import type { MessagePortEndpoint } from "./protocol.js";

export * from "./types.js";
export type { MessagePortEndpoint } from "./protocol.js";

export class WorkspaceRpcError extends Error {
  readonly code: WorkspaceErrorCode;

  constructor(code: WorkspaceErrorCode, message: string) {
    super(message);
    this.name = "WorkspaceRpcError";
    this.code = code;
  }
}

export interface WorkspacePortClient {
  list(): Promise<BookWorkspaceListing>;
  read(ref: BookReadRef): Promise<BookReadResult>;
  find(request: BookFindRequest): Promise<BookFindResult>;
  save(request: BookSaveRequest, extra?: unknown): Promise<BookSaveResult>;
  createChapter(request: BookCreateChapterRequest, extra?: unknown): Promise<BookCreateChapterResult>;
  saveFact(request: BookSaveFactRequest): Promise<BookSaveFactResult>;
  saveStyle(request: BookSaveStyleRequest): Promise<BookSaveStyleResult>;
  previewMaintenance(input: BookMaintenanceInput): Promise<BookMaintenancePreview>;
  applyMaintenance(input: BookMaintenanceInput, token: string): Promise<BookMaintenanceReceipt>;
  recover(saveId: string): Promise<BookSaveResult | BookCreateChapterResult>;
  preserveDraft(request: BookPreserveDraftRequest): Promise<BookDraftReceipt>;
  readRecovery(saveId: string): Promise<BookRecoveryDetail>;
  listRecoveries(): Promise<ReadonlyArray<BookRecoveryCandidate>>;
  /** 仅供权限边界核验：向底层端口发送原始消息并等待匹配 reqId 的响应 */
  sendRawProbe(rawFrame: Record<string, unknown>, expectedReqId: string): Promise<WorkspacePortResponse>;
  dispose(): void;
}

const READ_ERROR_CODES: ReadonlySet<string> = new Set([
  "INVALID_READ_REF",
  "DUPLICATE_CHAPTER_ID",
  "PAUSED_ENTITY_ID",
  "UNKNOWN_DOCUMENT_ID",
  "AMBIGUOUS_DOCUMENT_ID",
  "UNLISTED_DIAGNOSTIC_PATH",
]);

const SAVE_ERROR_CODES: ReadonlySet<string> = new Set([
  "INVALID_MAINTENANCE_REQUEST",
  "INVALID_SAVE_REQUEST",
  "INVALID_SAVE_FACT_REQUEST",
  "INVALID_SAVE_STYLE_REQUEST",
  "SAVE_UNAVAILABLE",
  "SAVE_ID_REUSED",
  "UNKNOWN_SAVE_ID",
  "CORRUPT_SAVE_RECORD",
  "UNKNOWN_CHAPTER_ID",
  "UNKNOWN_VOLUME_ID",
]);

const SHARED_DISK_ERROR_CODES: ReadonlySet<string> = new Set([
  "OUTSIDE_BOOK_BOUNDARY",
  "DOCUMENT_CHANGED_ON_DISK",
]);

let reqSeq = 0;
function nextReqId(): string {
  reqSeq += 1;
  return `wreq_${Date.now()}_${reqSeq}`;
}

export interface DomLikeMessagePort {
  postMessage(message: unknown): void;
  addEventListener(type: "message", listener: (ev: { data: unknown }) => void): void;
  removeEventListener(type: "message", listener: (ev: { data: unknown }) => void): void;
  start(): void;
  close?(): void;
}

export function wrapDomMessagePort(port: DomLikeMessagePort): MessagePortEndpoint {
  return {
    postMessage: (msg) => port.postMessage(msg),
    onMessage: (handler) => {
      const listener = (ev: { data: unknown }) => handler(ev.data);
      port.addEventListener("message", listener);
      return () => port.removeEventListener("message", listener);
    },
    onClose: () => {
      return () => {};
    },
    start: () => port.start(),
    close: () => port.close?.(),
  };
}

export function connectWorkspacePort(endpoint: MessagePortEndpoint): WorkspacePortClient {
  let disposed = false;
  const pending = new Map<
    string,
    {
      resolve: (frame: WorkspacePortResponse) => void;
      reject: (err: Error) => void;
    }
  >();

  const failAll = (reason: string) => {
    const err = new WorkspaceRpcError("WORKSPACE_CLOSED", reason);
    for (const waiter of pending.values()) {
      waiter.reject(err);
    }
    pending.clear();
  };

  const offMsg = endpoint.onMessage((raw) => {
    if (!raw || typeof raw !== "object") return;
    const frame = raw as WorkspacePortResponse;
    if (
      (frame.type === "workspace_ok" || frame.type === "workspace_err") &&
      typeof frame.reqId === "string"
    ) {
      const waiter = pending.get(frame.reqId);
      if (waiter) {
        pending.delete(frame.reqId);
        waiter.resolve(frame);
      }
    }
  });

  const offClose = endpoint.onClose(() => {
    disposed = true;
    failAll("工作区端口已断开");
  });

  endpoint.start?.();

  async function request<T>(
    method: WorkspacePortRequest["method"],
    params?: unknown,
    extra?: unknown,
  ): Promise<T> {
    if (disposed) {
      throw new WorkspaceRpcError("WORKSPACE_CLOSED", "工作区客户端已释放");
    }
    const reqId = nextReqId();
    const response = await new Promise<WorkspacePortResponse>((resolve, reject) => {
      pending.set(reqId, { resolve, reject });
      endpoint.postMessage({
        type: "workspace_req", reqId, method,
        ...(params !== undefined ? { params } : {}),
        ...(extra !== undefined ? { adoption: extra } : {}),
      });
    });

    if (response.type === "workspace_err") {
      const isSaveMethod = method !== "list" && method !== "read" && method !== "find";
      if (SAVE_ERROR_CODES.has(response.code)) {
        throw new BookSaveError(response.code as BookSaveErrorCode, response.message);
      }
      if (READ_ERROR_CODES.has(response.code)) {
        throw new BookReadError(response.code as BookReadErrorCode, response.message);
      }
      if (SHARED_DISK_ERROR_CODES.has(response.code)) {
        if (isSaveMethod) {
          throw new BookSaveError(response.code as BookSaveErrorCode, response.message);
        }
        throw new BookReadError(response.code as BookReadErrorCode, response.message);
      }
      throw new WorkspaceRpcError(response.code, response.message);
    }

    return response.result as T;
  }

  return {
    list() {
      return request<BookWorkspaceListing>("list");
    },
    read(ref: BookReadRef) {
      return request<BookReadResult>("read", ref);
    },
    find(findRequest: BookFindRequest) {
      return request<BookFindResult>("find", findRequest);
    },
    save(saveRequest, extra) {
      return request<BookSaveResult>("save", saveRequest, extra);
    },
    createChapter(createRequest, extra) {
      return request<BookCreateChapterResult>("createChapter", createRequest, extra);
    },
    saveFact(factRequest) {
      return request<BookSaveFactResult>("saveFact", factRequest);
    },
    saveStyle(styleRequest) {
      return request<BookSaveStyleResult>("saveStyle", styleRequest);
    },
    previewMaintenance(input) {
      return request<BookMaintenancePreview>("previewMaintenance", input);
    },
    applyMaintenance(input, token) {
      return request<BookMaintenanceReceipt>("applyMaintenance", { input, token });
    },
    recover(saveId: string) {
      return request<BookSaveResult | BookCreateChapterResult>("recover", { saveId });
    },
    preserveDraft(draft: BookPreserveDraftRequest) {
      return request<BookDraftReceipt>("preserveDraft", draft);
    },
    readRecovery(saveId: string) {
      return request<BookRecoveryDetail>("readRecovery", { saveId });
    },
    listRecoveries() {
      return request<ReadonlyArray<BookRecoveryCandidate>>("listRecoveries");
    },
    sendRawProbe(rawFrame: Record<string, unknown>, expectedReqId: string) {
      if (disposed) {
        return Promise.reject(new WorkspaceRpcError("WORKSPACE_CLOSED", "工作区客户端已释放"));
      }
      return new Promise<WorkspacePortResponse>((resolve, reject) => {
        pending.set(expectedReqId, { resolve, reject });
        endpoint.postMessage(rawFrame);
      });
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      offClose();
      offMsg();
      failAll("工作区客户端已释放");
      endpoint.close?.();
    },
  };
}
