import { contextBridge, ipcRenderer } from "electron";
import {
  WORKSPACE_PORT_WINDOW_MSG_TYPE,
  type DesktopShellBridge,
  type DesktopShellState,
  type LeaveRequest,
  type OpenBookRequest,
  type OpenBookResponse,
  type RecentBookRecord,
  type WorkspacePortDeliveryPayload,
  type WorkspacePortWindowEnvelope,
} from "../shared/shell-contract.js";

interface PreloadWindow {
  postMessage(message: unknown, targetOrigin: string, transfer?: unknown[]): void;
}

const preloadWindow = (globalThis as unknown as { window: PreloadWindow }).window;

// Electron contextIsolation 标准模式：将 Main 传来的 MessagePort 通过 window.postMessage transfer 至主世界
ipcRenderer.on(
  "zhibi:workspace-port",
  (event: Electron.IpcRendererEvent, payload: WorkspacePortDeliveryPayload) => {
    const port = event.ports[0];
    if (!port) return;
    const envelope: WorkspacePortWindowEnvelope = {
      type: WORKSPACE_PORT_WINDOW_MSG_TYPE,
      payload,
    };
    preloadWindow.postMessage(envelope, "*", [port]);
  },
);

const shellBridge: DesktopShellBridge = {
  async configureProfile(...args: unknown[]): Promise<void> {
    if (args.length !== 0) throw new TypeError("configureProfile 不接受参数");
    await ipcRenderer.invoke("zhibi:configure-profile");
  },
  getState: (): Promise<DesktopShellState> => ipcRenderer.invoke("zhibi:get-state"),
  listRecent: (): Promise<ReadonlyArray<RecentBookRecord>> =>
    ipcRenderer.invoke("zhibi:list-recent"),
  pickDirectory: (): Promise<string | null> => ipcRenderer.invoke("zhibi:pick-directory"),
  openBook: (request: OpenBookRequest): Promise<OpenBookResponse> =>
    ipcRenderer.invoke("zhibi:open-book", request),
  onSessionState: (listener: (state: DesktopShellState) => void) => {
    const handler = (_event: Electron.IpcRendererEvent, state: DesktopShellState) => {
      listener(state);
    };
    ipcRenderer.on("zhibi:session-state", handler);
    return () => {
      ipcRenderer.removeListener("zhibi:session-state", handler);
    };
  },
  onLeaveRequest(listener, onFinished) {
    const handleRequest = (_event: Electron.IpcRendererEvent, request: LeaveRequest) => {
      void listener(request).then(
        (allowed) => ipcRenderer.send("zhibi:leave-reply", request.id, allowed),
        () => ipcRenderer.send("zhibi:leave-reply", request.id, false),
      );
    };
    const handleFinished = () => onFinished();
    ipcRenderer.on("zhibi:leave-request", handleRequest);
    ipcRenderer.on("zhibi:leave-finished", handleFinished);
    return () => {
      ipcRenderer.removeListener("zhibi:leave-request", handleRequest);
      ipcRenderer.removeListener("zhibi:leave-finished", handleFinished);
    };
  },
  exportDraft: (snapshot) => ipcRenderer.invoke("zhibi:export-draft", snapshot),
};

contextBridge.exposeInMainWorld("zhibiShell", shellBridge);
