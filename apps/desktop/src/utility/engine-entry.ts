import {
  createNewBook,
  inspectBookDirectory,
  mountV1Book,
  startBookIndex,
  type BookIndex,
  type BookRepository,
  type DirectoryDiagnostic,
  type MessagePortEndpoint,
  type MountV1BookOptions,
} from "@zhibi/book";
import type { BoundProfile } from "../shared/shell-contract.js";
import { ProfileResolutionGuard, type ResolveProfileOptions } from "./profile-guard.js";
import { serveBookAndStudio } from "./studio-port.js";
import { StudioSession } from "./studio-session.js";

interface UtilityMessagePort {
  postMessage(message: unknown): void;
  on(event: "message", listener: (ev: { data: unknown }) => void): void;
  off(event: "message", listener: (ev: { data: unknown }) => void): void;
  once(event: "close", listener: () => void): void;
  start(): void;
  close(): void;
}

interface ParentPortEvent {
  data: unknown;
  ports: UtilityMessagePort[];
}

interface ElectronParentPort {
  postMessage(message: unknown): void;
  on(event: "message", listener: (ev: ParentPortEvent) => void): void;
}

const maybeParentPort = (process as unknown as { parentPort?: ElectronParentPort }).parentPort;
if (!maybeParentPort) {
  throw new Error("engine-entry must be spawned inside Electron utilityProcess");
}
const parentPort: ElectronParentPort = maybeParentPort;
const profileGuard = new ProfileResolutionGuard({
  postRequest: (request) => parentPort.postMessage(request),
});
profileGuard.setActiveMount(null);

function resolveProfile(
  profileId: string,
  mountId: string,
  options?: ResolveProfileOptions,
): Promise<BoundProfile | null> {
  return profileGuard.resolve(profileId, mountId, options);
}

function studioRootFromMessage(msg: Record<string, unknown>): string {
  if (typeof msg.studioRoot !== "string" || msg.studioRoot.length === 0) throw new Error("Main 未提供本机创作记录位置");
  return msg.studioRoot;
}

function wrapUtilityMessagePort(port: UtilityMessagePort): MessagePortEndpoint {
  return {
    postMessage: (msg) => port.postMessage(msg),
    onMessage: (handler) => {
      const wrapped = (ev: { data: unknown }) => handler(ev.data);
      port.on("message", wrapped);
      return () => port.off("message", wrapped);
    },
    onClose: (handler) => {
      port.once("close", handler);
      return () => {};
    },
    start: () => port.start(),
  };
}

let activeBinding: { close: () => void } | null = null;
let activePort: UtilityMessagePort | null = null;
let rejectedPortFramesCount = 0;

type PreparedCandidate =
  | {
      readonly kind: "mounted";
      readonly reqId: string;
      readonly repo: BookRepository;
      readonly port: UtilityMessagePort;
      readonly bookId: string;
      readonly title: string;
      readonly studioRoot: string;
    }
  | {
      readonly kind: "diagnostic";
      readonly reqId: string;
      readonly port: UtilityMessagePort;
      readonly bookDir: string;
      readonly diagnostic: DirectoryDiagnostic;
    };

let preparedCandidate: PreparedCandidate | null = null;

function closeActiveWorkspace(): void {
  profileGuard.setActiveMount(null);
  activeBinding?.close();
  activeBinding = null;
  activePort?.close();
  activePort = null;
}

function discardPreparedCandidate(reqId: string): void {
  if (preparedCandidate?.reqId !== reqId) return;
  preparedCandidate.port.close();
  preparedCandidate = null;
}

function mountOptionsFromMessage(msg: Record<string, unknown>): MountV1BookOptions {
  const recoveryRoot =
    typeof msg.recoveryRoot === "string" && msg.recoveryRoot.length > 0
      ? msg.recoveryRoot
      : undefined;
  const swapHelperPath =
    typeof msg.swapHelperPath === "string" && msg.swapHelperPath.length > 0
      ? msg.swapHelperPath
      : undefined;
  return { recoveryRoot, swapHelperPath };
}

function emitTelemetry(event: string, payload: Record<string, unknown>): void {
  parentPort.postMessage({
    type: "utility_telemetry",
    event,
    pid: process.pid,
    ts: Date.now(),
    ...payload,
  });
}

function commitPreparedCandidate(reqId: string): void {
  const candidate = preparedCandidate;
  if (!candidate || candidate.reqId !== reqId) {
    parentPort.postMessage({
      type: "open_book_commit_failed",
      reqId,
      error: "开书候选已取消或不存在",
    });
    return;
  }
  preparedCandidate = null;

  if (candidate.kind === "diagnostic") {
    closeActiveWorkspace();
    candidate.port.close();
    emitTelemetry("directory_diagnostic", {
      bookDir: candidate.bookDir,
      code: candidate.diagnostic.code,
    });
    parentPort.postMessage({ type: "open_book_committed", reqId });
    return;
  }

  let index: BookIndex | undefined;
  try {
    const mountedIndex = startBookIndex({
      bookDir: candidate.repo.bookDir, realBookRoot: candidate.repo.realBookRoot, bookId: candidate.bookId,
    });
    index = mountedIndex;
    const endpoint = wrapUtilityMessagePort(candidate.port);
    const studio = new StudioSession(candidate.repo, mountedIndex, candidate.bookId, candidate.studioRoot, resolveProfile,
      (event) => endpoint.postMessage(event), profileGuard);
    const binding = serveBookAndStudio(endpoint, studio, {
      index: mountedIndex,
      onRejectedFrame: ({ code, methodOrKind }) => {
        rejectedPortFramesCount += 1;
        emitTelemetry("port_frame_rejected", {
          code,
          methodOrKind,
          rejectedPortFramesCount,
        });
      },
    });
    closeActiveWorkspace();
    const mountedId = candidate.repo.mountId;
    profileGuard.setActiveMount(mountedId);
    activeBinding = { close() { binding.close(); mountedIndex.close(); } };
    candidate.port.once("close", () => {
      profileGuard.clearMount(mountedId);
      mountedIndex.close();
    });
    activePort = candidate.port;
    emitTelemetry("v1_book_mounted", {
      mountId: candidate.repo.mountId,
      bookDir: candidate.repo.bookDir,
      bookId: candidate.bookId,
    });
    parentPort.postMessage({ type: "open_book_committed", reqId });
  } catch (err) {
    index?.close();
    candidate.port.close();
    parentPort.postMessage({
      type: "open_book_commit_failed",
      reqId,
      error: err instanceof Error ? err.message : String(err),
    });
  }
}

emitTelemetry("utility_ready", {});

parentPort.on("message", (ev) => {
  const raw = ev.data;
  if (!raw || typeof raw !== "object") return;
  const msg = raw as Record<string, unknown>;
  if (msg.type === "profile_resolved") {
    profileGuard.handleResolved(raw);
    return;
  }
  if (msg.type === "profile_state_changed") {
    profileGuard.handleStateChanged(raw);
    return;
  }

  if (msg.type === "open_existing") {
    const reqId = String(msg.reqId);
    const bookDir = String(msg.bookDir);
    const port = ev.ports[0];
    if (!port) {
      parentPort.postMessage({
        type: "open_book_err",
        reqId,
        error: "缺少传输给 utilityProcess 的 MessagePort",
      });
      return;
    }

    try {
      const inspection = inspectBookDirectory(bookDir);
      if (inspection.kind === "diagnostic") {
        preparedCandidate = {
          kind: "diagnostic",
          reqId,
          port,
          bookDir: inspection.bookDir,
          diagnostic: inspection.diagnostic,
        };
        parentPort.postMessage({
          type: "open_book_prepared",
          reqId,
          outcome: "diagnostic",
          bookDir: inspection.bookDir,
          diagnostic: inspection.diagnostic,
        });
        return;
      }

      const repo = mountV1Book(bookDir, mountOptionsFromMessage(msg));
      preparedCandidate = {
        kind: "mounted",
        reqId,
        repo,
        port,
        bookId: inspection.book.id,
        title: inspection.book.title,
        studioRoot: studioRootFromMessage(msg),
      };
      parentPort.postMessage({
        type: "open_book_prepared",
        reqId,
        outcome: "mounted",
        mountId: repo.mountId,
        bookDir: repo.bookDir,
        realBookRoot: repo.realBookRoot,
        bookId: inspection.book.id,
        title: inspection.book.title,
      });
    } catch (err) {
      if (preparedCandidate?.reqId === reqId) discardPreparedCandidate(reqId);
      else port.close();
      parentPort.postMessage({
        type: "open_book_err",
        reqId,
        error: err instanceof Error ? err.message : String(err),
      });
    }
    return;
  }

  if (msg.type === "create_new") {
    const reqId = String(msg.reqId);
    const bookDir = String(msg.bookDir);
    const title = typeof msg.title === "string" ? msg.title : undefined;
    const port = ev.ports[0];
    if (!port) {
      parentPort.postMessage({
        type: "open_book_err",
        reqId,
        error: "缺少传输给 utilityProcess 的 MessagePort",
      });
      return;
    }

    try {
      // 准入失败时零写入立即返回，不破坏可能已打开的当前工作区
      const created = createNewBook({ bookDir, title });
      if (!created.ok) {
        port.close();
        emitTelemetry("create_book_rejected", {
          bookDir: created.rejection.bookDir,
          code: created.rejection.code,
          offendingEntries: created.rejection.offendingEntries,
        });
        parentPort.postMessage({
          type: "create_book_rejected",
          reqId,
          rejection: created.rejection,
        });
        return;
      }

      const repo = mountV1Book(created.bookDir, mountOptionsFromMessage(msg));
      preparedCandidate = {
        kind: "mounted",
        reqId,
        repo,
        port,
        bookId: created.bookId,
        title: created.title,
        studioRoot: studioRootFromMessage(msg),
      };
      parentPort.postMessage({
        type: "open_book_prepared",
        reqId,
        outcome: "mounted",
        mountId: repo.mountId,
        bookDir: repo.bookDir,
        realBookRoot: repo.realBookRoot,
        bookId: created.bookId,
        title: created.title,
      });
    } catch (err) {
      if (preparedCandidate?.reqId === reqId) discardPreparedCandidate(reqId);
      else port.close();
      parentPort.postMessage({
        type: "open_book_err",
        reqId,
        error: err instanceof Error ? err.message : String(err),
      });
    }
    return;
  }

  if (msg.type === "commit_open") {
    commitPreparedCandidate(String(msg.reqId));
    return;
  }

  if (msg.type === "abort_open") {
    discardPreparedCandidate(String(msg.reqId));
    return;
  }

  if (msg.type === "shutdown") {
    const reqId = String(msg.reqId);
    if (preparedCandidate) {
      preparedCandidate.port.close();
      preparedCandidate = null;
    }
    closeActiveWorkspace();
    profileGuard.dispose();
    parentPort.postMessage({ type: "shutdown_ok", reqId });
  }
});
