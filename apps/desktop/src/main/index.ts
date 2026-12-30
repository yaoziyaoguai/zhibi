import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
  app,
  BrowserWindow,
  dialog,
  ipcMain,
  MessageChannelMain,
  safeStorage,
  session,
  utilityProcess,
  type IpcMainEvent,
  type IpcMainInvokeEvent,
  type UtilityProcess,
} from "electron";
import type { CreateBookRejection, DirectoryDiagnostic } from "@zhibi/book";
import type {
  ActiveSessionStatus,
  DesktopShellState,
  LeaveRequest,
  OpenBookRequest,
  OpenBookResponse,
  ProfileStateChangedMessage,
  RecentBookRecord,
  ResolveProfileResponse,
} from "../shared/shell-contract.js";
import { ProfileStore } from "./profile-store.js";
import { isFromLocalWindow, openProfileWindow, preventLocalWindowNavigation } from "./profile-window.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const writingPage = path.join(__dirname, "../renderer/index.html");
const writingPageUrl = pathToFileURL(writingPage).href;
let profiles: ProfileStore;

interface PersistedShellFile {
  recentBooks?: RecentBookRecord[];
}

let mainWindow: BrowserWindow | null = null;
let engineChild: UtilityProcess | null = null;
let shuttingDown = false;
let activeSession: ActiveSessionStatus = { kind: "idle" };
let rendererReady = false;
let lastMountedBookRoot: string | null = null;
let pendingLeave: { readonly window: BrowserWindow; readonly id: string; resolve(allowed: boolean): void } | null = null;
let exiting: { quit: boolean } | null = null;

// 跨进程动作串行队列，避免快速切书与断连重连交错
let transitionChain: Promise<void> = Promise.resolve();
let reconnecting: Promise<void> | null = null;

// 边界观测计数器（供真实窗口验收核对首屏零挂载与端口交付次数）
let workspaceMountRequestCount = 0;
let workspacePortDeliveryCount = 0;
const registeredIpcChannels: string[] = [];

const pendingUtilityCalls = new Map<
  string,
  { resolve: (msg: Record<string, unknown>) => void; reject: (err: Error) => void }
>();

const pendingUtilityCommits = new Map<
  string,
  { resolve: (msg: Record<string, unknown>) => void; reject: (err: Error) => void }
>();

function emitObservation(event: string, payload: Record<string, unknown> = {}): void {
  const obsPath = process.env.ZHIBI_OBSERVATION_FILE;
  if (!obsPath) return;
  const line = JSON.stringify({
    source: "main",
    event,
    ts: Date.now(),
    mountRequestCount: workspaceMountRequestCount,
    portDeliveryCount: workspacePortDeliveryCount,
    ...payload,
  });
  fs.mkdirSync(path.dirname(obsPath), { recursive: true });
  fs.appendFileSync(obsPath, `${line}\n`, "utf8");
}

function nextCallId(): string {
  return `ucall_${crypto.randomBytes(8).toString("hex")}`;
}

function getConfigPath(): string {
  return path.join(app.getPath("userData"), "shell-config.json");
}

function loadRecentBooks(): RecentBookRecord[] {
  const cfgPath = getConfigPath();
  if (!fs.existsSync(cfgPath)) {
    return [];
  }
  const raw = JSON.parse(fs.readFileSync(cfgPath, "utf8")) as PersistedShellFile;
  if (!Array.isArray(raw.recentBooks)) {
    return [];
  }
  return raw.recentBooks.filter(
    (entry): entry is RecentBookRecord =>
      entry !== null &&
      typeof entry === "object" &&
      typeof entry.bookDir === "string" &&
      entry.bookDir.length > 0 &&
      typeof entry.title === "string" &&
      typeof entry.lastOpenedAt === "number",
  );
}

function saveRecentBooks(recentBooks: ReadonlyArray<RecentBookRecord>): void {
  const cfgPath = getConfigPath();
  fs.mkdirSync(path.dirname(cfgPath), { recursive: true });
  fs.writeFileSync(
    cfgPath,
    JSON.stringify({ recentBooks }, null, 2),
    { encoding: "utf8", mode: 0o600 },
  );
}

function recordRecentBook(bookDir: string, realBookRoot: string, title: string): RecentBookRecord[] {
  const existing = loadRecentBooks();
  const filtered = existing.filter((item) => {
    if (item.bookDir === bookDir || item.bookDir === realBookRoot) return false;
    try {
      return fs.realpathSync.native(item.bookDir) !== realBookRoot;
    } catch {
      return true;
    }
  });
  const updated: RecentBookRecord[] = [
    { bookDir, title, lastOpenedAt: Date.now() },
    ...filtered,
  ].slice(0, 12);
  saveRecentBooks(updated);
  return updated;
}

function buildShellState(
  snapshot: ReturnType<ProfileStore["shellSnapshot"]> = profiles.shellSnapshot(),
): DesktopShellState {
  return {
    recentBooks: loadRecentBooks(),
    session: activeSession,
    profiles: snapshot.profiles,
    profilesRevision: snapshot.profilesRevision,
    profilesCorrupt: snapshot.profilesCorrupt,
    profileStates: snapshot.profileStates,
  };
}

function pushSessionStateToWindow(
  snapshot?: ReturnType<ProfileStore["shellSnapshot"]>,
): DesktopShellState {
  const state = buildShellState(snapshot);
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send("zhibi:session-state", state);
  }
  return state;
}

function notifyUtilityProfileStateChanged(change: ProfileStateChangedMessage | undefined): void {
  if (change === undefined || engineChild === null || shuttingDown) return;
  engineChild.postMessage(change satisfies ProfileStateChangedMessage);
}

function handleProfileChanged(change?: ProfileStateChangedMessage): void {
  pushSessionStateToWindow();
  notifyUtilityProfileStateChanged(change);
}

function syncResolvedProfileState(
  child: UtilityProcess,
  change: ProfileStateChangedMessage | undefined,
  snapshot?: ReturnType<ProfileStore["shellSnapshot"]>,
): void {
  pushSessionStateToWindow(snapshot);
  if (change !== undefined && engineChild === child && !shuttingDown) {
    child.postMessage(change satisfies ProfileStateChangedMessage);
  }
}

function buildVersionMismatchChange(
  profileId: string,
  state: "active" | "unavailable",
  stateVersion: number,
  revision: number,
  expectedStateVersion: number | undefined,
): ProfileStateChangedMessage {
  if (state === "unavailable") {
    return {
      type: "profile_state_changed",
      revision,
      profileId,
      state: "unavailable",
      stateVersion,
      change: "unavailable",
    };
  }
  const change =
    expectedStateVersion !== undefined && stateVersion > expectedStateVersion + 1
      ? "restored"
      : "renamed";
  return {
    type: "profile_state_changed",
    revision,
    profileId,
    state: "active",
    stateVersion,
    change,
  };
}

function runSerialized<T>(fn: () => Promise<T>): Promise<T> {
  const result = transitionChain.then(fn, fn);
  transitionChain = result.then(
    () => undefined,
    () => undefined,
  );
  return result;
}

function isFromWritingWindow(event: IpcMainEvent | IpcMainInvokeEvent): boolean {
  return isFromLocalWindow(event, mainWindow, writingPageUrl);
}

function finishLeaveRequest(allowed: boolean): void {
  const waiting = pendingLeave;
  pendingLeave = null;
  waiting?.resolve(allowed);
}

function requestRendererLeave(window: BrowserWindow, reason: LeaveRequest["reason"]): Promise<boolean> {
  if (!rendererReady) return Promise.resolve(true);
  const id = nextCallId();
  return new Promise((resolve) => {
    pendingLeave = { window, id, resolve };
    window.webContents.send("zhibi:leave-request", { id, reason } satisfies LeaveRequest);
  });
}

function releaseRendererLeave(window: BrowserWindow): void {
  if (!window.isDestroyed()) window.webContents.send("zhibi:leave-finished");
}

function ensureUtilityProcess(): UtilityProcess {
  if (engineChild) return engineChild;
  const entryPath = path.join(__dirname, "../utility/engine-entry.js");

  // 最小干净环境变量启动 utilityProcess，不透传任何 *_API_KEY 等敏感环境变量
  const cleanEnv: Record<string, string> = {};
  for (const key of ["PATH", "HOME", "TMPDIR", "USER", "LANG", "LC_ALL", "SystemRoot", "TEMP"]) {
    const val = process.env[key];
    if (val !== undefined) cleanEnv[key] = val;
  }
  // 只交付本机无凭据的 HTTPS 隧道路由（优先 ZHIBI_OPENAI_PROXY，其次 HTTPS_PROXY）。由云适配器限制到 OpenAI 官方端点。
  const configuredProxy = process.env.ZHIBI_OPENAI_PROXY ?? process.env.https_proxy ?? process.env.HTTPS_PROXY;
  const proxy = configuredProxy === undefined ? null : URL.parse(configuredProxy);
  if (proxy !== null && proxy.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(proxy.hostname) &&
      proxy.username === "" && proxy.password === "" && proxy.pathname === "/" && proxy.search === "" && proxy.hash === "") {
    cleanEnv.ZHIBI_OPENAI_PROXY = proxy.origin;
    const bypass = process.env.ZHIBI_OPENAI_NO_PROXY ?? process.env.no_proxy ?? process.env.NO_PROXY;
    if (bypass !== undefined) cleanEnv.ZHIBI_OPENAI_NO_PROXY = bypass;
  }

  const child = utilityProcess.fork(entryPath, [], {
    serviceName: "Zhibi Book Workspace Utility",
    env: cleanEnv,
  });

  child.on("spawn", () => {
    emitObservation("utility_spawned", { utilityPid: child.pid ?? null });
  });

  child.on("message", (raw) => {
    if (!raw || typeof raw !== "object") return;
    const msg = raw as Record<string, unknown>;

    if (msg.type === "resolve_profile") {
      if (engineChild !== child || typeof msg.reqId !== "string" || msg.reqId.length === 0) return;
      if (shuttingDown || activeSession.kind !== "mounted" || msg.mountId !== activeSession.mountId) {
        child.postMessage({
          type: "profile_resolved",
          reqId: msg.reqId,
          profile: null,
          reason: "session_inactive",
        } satisfies ResolveProfileResponse);
        return;
      }
      if (typeof msg.profileId !== "string" || msg.profileId.length === 0) {
        child.postMessage({
          type: "profile_resolved",
          reqId: msg.reqId,
          profile: null,
          reason: "not_found",
        } satisfies ResolveProfileResponse);
        return;
      }
      // 先做非解密前置校验，避免损坏、停用、不存在或版本过期的请求触发 safeStorage 解密或明文跨进程传输；
      // 外部改盘触发短路拒收时同步向写作窗与 utility 推送最新非解密状态。
      const snap = profiles.shellSnapshot();
      const runtimeState = Object.hasOwn(snap.profileStates, msg.profileId)
        ? snap.profileStates[msg.profileId]
        : undefined;
      if (snap.profilesCorrupt) {
        child.postMessage({
          type: "profile_resolved",
          reqId: msg.reqId,
          profile: null,
          reason: "corrupt",
          revision: snap.profilesRevision,
        } satisfies ResolveProfileResponse);
        syncResolvedProfileState(
          child,
          {
            type: "profile_state_changed",
            revision: snap.profilesRevision,
            profileId: null,
            state: "corrupt",
            stateVersion: runtimeState?.stateVersion ?? snap.profilesRevision,
            change: "corrupt",
          },
          snap,
        );
        return;
      }
      if (runtimeState === undefined) {
        child.postMessage({
          type: "profile_resolved",
          reqId: msg.reqId,
          profile: null,
          reason: "not_found",
          revision: snap.profilesRevision,
        } satisfies ResolveProfileResponse);
        syncResolvedProfileState(
          child,
          {
            type: "profile_state_changed",
            revision: snap.profilesRevision,
            profileId: msg.profileId,
            state: "unavailable",
            stateVersion: 0,
            change: "unavailable",
          },
          snap,
        );
        return;
      }
      if (runtimeState.state === "disabled" || runtimeState.state === "corrupt") {
        child.postMessage({
          type: "profile_resolved",
          reqId: msg.reqId,
          profile: null,
          reason: runtimeState.state,
          stateVersion: runtimeState.stateVersion,
          revision: snap.profilesRevision,
        } satisfies ResolveProfileResponse);
        syncResolvedProfileState(
          child,
          runtimeState.state === "disabled"
            ? {
                type: "profile_state_changed",
                revision: snap.profilesRevision,
                profileId: msg.profileId,
                state: "disabled",
                stateVersion: runtimeState.stateVersion,
                change: "disabled",
              }
            : {
                type: "profile_state_changed",
                revision: snap.profilesRevision,
                profileId: null,
                state: "corrupt",
                stateVersion: runtimeState.stateVersion,
                change: "corrupt",
              },
          snap,
        );
        return;
      }
      const hasExpectedVersion = msg.expectedStateVersion !== undefined;
      const expectedStateVersion =
        hasExpectedVersion &&
        typeof msg.expectedStateVersion === "number" &&
        Number.isSafeInteger(msg.expectedStateVersion) &&
        msg.expectedStateVersion >= 0
          ? msg.expectedStateVersion
          : undefined;
      if (hasExpectedVersion && (expectedStateVersion === undefined || runtimeState.stateVersion !== expectedStateVersion)) {
        child.postMessage({
          type: "profile_resolved",
          reqId: msg.reqId,
          profile: null,
          reason: "version_mismatch",
          stateVersion: runtimeState.stateVersion,
          revision: snap.profilesRevision,
        } satisfies ResolveProfileResponse);
        syncResolvedProfileState(
          child,
          buildVersionMismatchChange(
            msg.profileId,
            runtimeState.state,
            runtimeState.stateVersion,
            snap.profilesRevision,
            expectedStateVersion,
          ),
          snap,
        );
        return;
      }
      const resolved = profiles.resolve(msg.profileId);
      // 严禁跨档案静默回退：只有绑定 ID 与请求一致且版本未被竞态改动时才交付凭据。
      const versionMismatch =
        hasExpectedVersion &&
        resolved.profile !== null &&
        resolved.stateVersion !== expectedStateVersion;
      const profile =
        !versionMismatch && resolved.profile !== null && resolved.profile.id === msg.profileId
          ? resolved.profile
          : null;
      const reason = versionMismatch
        ? ("version_mismatch" as const)
        : profile === null
          ? (resolved.reason ?? "unavailable")
          : undefined;
      child.postMessage({
        type: "profile_resolved",
        reqId: msg.reqId,
        profile,
        ...(reason !== undefined ? { reason } : {}),
        ...(resolved.stateVersion !== undefined ? { stateVersion: resolved.stateVersion } : {}),
        revision: resolved.revision,
      } satisfies ResolveProfileResponse);
      if (
        resolved.statusChanged ||
        versionMismatch ||
        (profile === null &&
          (reason === "corrupt" || reason === "disabled" || reason === "not_found" || reason === "version_mismatch"))
      ) {
        let change = resolved.change;
        if (change === undefined) {
          if (versionMismatch || reason === "version_mismatch") {
            change = buildVersionMismatchChange(
              msg.profileId,
              "active",
              resolved.stateVersion ?? runtimeState.stateVersion,
              resolved.revision,
              expectedStateVersion,
            );
          } else if (reason === "corrupt") {
            change = {
              type: "profile_state_changed",
              revision: resolved.revision,
              profileId: null,
              state: "corrupt",
              stateVersion: resolved.stateVersion ?? resolved.revision,
              change: "corrupt",
            };
          } else if (reason === "disabled") {
            change = {
              type: "profile_state_changed",
              revision: resolved.revision,
              profileId: msg.profileId,
              state: "disabled",
              stateVersion: resolved.stateVersion ?? runtimeState.stateVersion,
              change: "disabled",
            };
          } else if (reason === "not_found") {
            change = {
              type: "profile_state_changed",
              revision: resolved.revision,
              profileId: msg.profileId,
              state: "unavailable",
              stateVersion: resolved.stateVersion ?? 0,
              change: "unavailable",
            };
          }
        }
        syncResolvedProfileState(child, change);
      }
      return;
    }

    if (msg.type === "utility_telemetry") {
      const { event: utilEvent, type: _msgType, ...restPayload } = msg;
      emitObservation(`utility:${String(utilEvent)}`, {
        ...restPayload,
        source: "utility",
      });
      return;
    }

    if (
      msg.type === "open_book_prepared" ||
      msg.type === "open_book_committed" ||
      msg.type === "open_book_commit_failed" ||
      msg.type === "create_book_rejected" ||
      msg.type === "open_book_err" ||
      msg.type === "shutdown_ok"
    ) {
      const reqId = String(msg.reqId);
      const waiter = pendingUtilityCalls.get(reqId);
      if (waiter && msg.type === "open_book_commit_failed") {
        pendingUtilityCalls.delete(reqId);
        waiter.reject(new Error(String(msg.error)));
        return;
      }
      if (waiter && msg.type === "open_book_err") {
        pendingUtilityCalls.delete(reqId);
        waiter.reject(new Error(String(msg.error)));
        return;
      }
      if (waiter) {
        pendingUtilityCalls.delete(reqId);
        waiter.resolve(msg);
        return;
      }
      const commitWaiter = pendingUtilityCommits.get(reqId);
      if (commitWaiter && msg.type === "open_book_committed") {
        pendingUtilityCommits.delete(reqId);
        commitWaiter.resolve(msg);
        return;
      }
      if (commitWaiter && msg.type === "open_book_commit_failed") {
        pendingUtilityCommits.delete(reqId);
        commitWaiter.reject(new Error(String(msg.error)));
        return;
      }
      if (msg.type === "open_book_prepared") {
        // 超时后到达的准备结果没有所属请求，通知 utility 丢弃候选，绝不能影响当前书。
        child.postMessage({ type: "abort_open", reqId });
      }
    }
  });

  child.on("exit", (code) => {
    emitObservation("utility_exited", { exitCode: code });
    if (engineChild !== child) return;
    engineChild = null;
    for (const waiter of pendingUtilityCalls.values()) {
      waiter.reject(new Error("Engine utilityProcess exited unexpectedly"));
    }
    pendingUtilityCalls.clear();
    for (const waiter of pendingUtilityCommits.values()) {
      waiter.reject(new Error("Engine utilityProcess exited unexpectedly"));
    }
    pendingUtilityCommits.clear();

    if (shuttingDown || activeSession.kind !== "mounted") return;

    const disconnectedSession: ActiveSessionStatus = { ...activeSession, kind: "reconnecting" };
    activeSession = disconnectedSession;
    if (!mainWindow || mainWindow.isDestroyed()) return;
    pushSessionStateToWindow();

    // 离开握手也可能正在等同一笔保存；重连不能排在这个握手之后。
    const attempt = executeOpenBookInternal({ mode: "existing", bookDir: disconnectedSession.bookDir }, true);
    const resetDisconnected = () => {
      if (activeSession === disconnectedSession) {
        activeSession = { kind: "idle" };
        pushSessionStateToWindow();
      }
    };
    reconnecting = attempt.then((res) => {
      if (!res.ok) resetDisconnected();
    }, (error: unknown) => {
      console.error("重新挂载书库失败", error);
      resetDisconnected();
    }).finally(() => { reconnecting = null; });
  });

  engineChild = child;
  return child;
}

async function executeOpenBookInternal(
  request: OpenBookRequest,
  isReconnect = false,
): Promise<OpenBookResponse> {
  workspaceMountRequestCount += 1;
  emitObservation("workspace_mount_requested", {
    mode: request.mode,
    bookDir: request.bookDir,
    isReconnect,
  });

  const child = ensureUtilityProcess();
  const channel = new MessageChannelMain();
  const reqId = nextCallId();

  const replyPromise = new Promise<Record<string, unknown>>((resolve, reject) => {
    const timer = setTimeout(() => {
      pendingUtilityCalls.delete(reqId);
      reject(new Error("等待 utilityProcess 打开书库超时"));
    }, 15_000);
    pendingUtilityCalls.set(reqId, {
      resolve: (msg) => {
        clearTimeout(timer);
        resolve(msg);
      },
      reject: (err) => {
        clearTimeout(timer);
        reject(err);
      },
    });
  });

  // 恢复区、创作记录与原子交换 helper 均在书目录外。
  const recoveryRoot = path.join(app.getPath("userData"), "recovery");
  const studioRoot = path.join(app.getPath("userData"), "studio");
  const swapHelperPath = path.join(__dirname, "../native/rename-swap");

  if (request.mode === "existing") {
    child.postMessage(
      {
        type: "open_existing",
        reqId,
        bookDir: request.bookDir,
        recoveryRoot,
        studioRoot,
        swapHelperPath,
      },
      [channel.port1],
    );
  } else {
    child.postMessage(
      {
        type: "create_new",
        reqId,
        bookDir: request.bookDir,
        title: request.title,
        recoveryRoot,
        studioRoot,
        swapHelperPath,
      },
      [channel.port1],
    );
  }

  let reply: Record<string, unknown>;
  try {
    reply = await replyPromise;
  } catch (err) {
    // 超时请求可能已在 utility 侧准备候选；显式取消，避免迟到结果替换当前书。
    if (engineChild === child) child.postMessage({ type: "abort_open", reqId });
    channel.port2.close();
    const message = err instanceof Error ? err.message : String(err);
    emitObservation("workspace_open_failed", { bookDir: request.bookDir, isReconnect, message });
    return {
      ok: false,
      reason: "open_failed",
      message,
      state: buildShellState(),
    };
  }

  if (reply.type === "create_book_rejected") {
    channel.port2.close();
    const rejection = reply.rejection as CreateBookRejection;
    emitObservation("create_book_rejected", {
      bookDir: rejection.bookDir,
      code: rejection.code,
      offendingEntries: rejection.offendingEntries,
    });
    return {
      ok: false,
      reason: "create_rejected",
      message: rejection.message,
      rejection,
      state: buildShellState(),
    };
  }

  if (reply.type !== "open_book_prepared" || (reply.outcome !== "mounted" && reply.outcome !== "diagnostic")) {
    channel.port2.close();
    const message = "utilityProcess 返回了无法识别的开书结果";
    emitObservation("workspace_open_failed", { bookDir: request.bookDir, isReconnect, message });
    return {
      ok: false,
      reason: "open_failed",
      message,
      state: buildShellState(),
    };
  }

  // 两阶段交接：准备结果只表明候选可用，提交成功后 utility 才停用当前书并交付端口。
  const commitPromise = new Promise<Record<string, unknown>>((resolve, reject) => {
    pendingUtilityCommits.set(reqId, { resolve, reject });
  });
  child.postMessage({ type: "commit_open", reqId });
  try {
    await commitPromise;
  } catch (err) {
    channel.port2.close();
    const message = err instanceof Error ? err.message : String(err);
    emitObservation("workspace_open_failed", { bookDir: request.bookDir, isReconnect, message });
    return {
      ok: false,
      reason: "open_failed",
      message,
      state: buildShellState(),
    };
  }

  if (reply.outcome === "diagnostic") {
    channel.port2.close();
    const diagnostic = reply.diagnostic as DirectoryDiagnostic;
    const bookDir = String(reply.bookDir);
    if (!isReconnect) lastMountedBookRoot = null;
    activeSession = {
      kind: "diagnostic",
      bookDir,
      diagnostic,
    };
    const state = pushSessionStateToWindow();
    emitObservation("workspace_diagnostic_entered", {
      bookDir,
      code: diagnostic.code,
      isReconnect,
    });
    return {
      ok: true,
      state,
    };
  }

  // 提交成功后仅识别为有效 v1 书库时才记录最近书并向写作窗口交付 MessagePort
  const mountId = String(reply.mountId);
  const bookDir = String(reply.bookDir);
  const realBookRoot = String(reply.realBookRoot);
  const bookId = String(reply.bookId);
  const title = String(reply.title);

  recordRecentBook(bookDir, realBookRoot, title);
  if (!isReconnect) lastMountedBookRoot = realBookRoot;
  activeSession = {
    kind: "mounted",
    mountId,
    bookDir,
    realBookRoot,
    title,
    bookId,
  };

  const state = pushSessionStateToWindow();

  if (mainWindow && !mainWindow.isDestroyed()) {
    workspacePortDeliveryCount += 1;
    mainWindow.webContents.postMessage(
      "zhibi:workspace-port",
      { mountId, bookId, realBookRoot, isReconnect },
      [channel.port2],
    );
    emitObservation("workspace_port_delivered", {
      mountId,
      bookDir,
      bookId,
      isReconnect,
    });
  } else {
    channel.port2.close();
  }

  return {
    ok: true,
    state,
  };
}

function validateOpenBookRequest(raw: unknown):
  | { readonly ok: true; readonly value: OpenBookRequest }
  | { readonly ok: false; readonly message: string } {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return { ok: false, message: "openBook 请求必须为对象" };
  }
  const obj = raw as Record<string, unknown>;
  if (obj.mode !== "existing" && obj.mode !== "new") {
    return { ok: false, message: "openBook.mode 必须显式指定为 \"existing\" 或 \"new\"" };
  }
  if (typeof obj.bookDir !== "string" || obj.bookDir.trim().length === 0) {
    return { ok: false, message: "openBook.bookDir 必须为非空路径字符串" };
  }
  if (obj.mode === "existing") {
    return {
      ok: true,
      value: { mode: "existing", bookDir: obj.bookDir.trim() },
    };
  }
  if (obj.title !== undefined && typeof obj.title !== "string") {
    return { ok: false, message: "openBook.title 必须为字符串" };
  }
  return {
    ok: true,
    value: {
      mode: "new",
      bookDir: obj.bookDir.trim(),
      ...(obj.title !== undefined ? { title: obj.title } : {}),
    },
  };
}

function consumeMockDialogPathIfConfigured(): string | null | undefined {
  const queueFile = process.env.ZHIBI_DIALOG_MOCK_QUEUE_FILE;
  if (!queueFile || !fs.existsSync(queueFile)) return undefined;
  const parsed = JSON.parse(fs.readFileSync(queueFile, "utf8")) as unknown;
  if (!Array.isArray(parsed) || parsed.length === 0) return null;
  const [head, ...rest] = parsed;
  fs.writeFileSync(queueFile, JSON.stringify(rest), "utf8");
  return typeof head === "string" && head.length > 0 ? head : null;
}

function registerScopedIpcHandler(
  channel: string,
  handler: Parameters<typeof ipcMain.handle>[1],
): void {
  registeredIpcChannels.push(channel);
  ipcMain.handle(channel, handler);
}

function registerIpcHandlers(): void {
  registerScopedIpcHandler("zhibi:configure-profile", async (event, ...args: unknown[]) => {
    if (!isFromWritingWindow(event) || args.length !== 0) throw new Error("只接受写作窗口的无参数配置请求。");
    await openProfileWindow(mainWindow!, profiles, handleProfileChanged);
  });

  registerScopedIpcHandler("zhibi:get-state", async (event) => {
    if (!isFromWritingWindow(event)) throw new Error("只接受写作窗口状态查询");
    rendererReady = true;
    const state = buildShellState();
    emitObservation("shell_get_state", {
      recentCount: state.recentBooks.length,
      sessionKind: state.session.kind,
    });
    return state;
  });

  registerScopedIpcHandler("zhibi:list-recent", async (event) => {
    if (!isFromWritingWindow(event)) throw new Error("只接受写作窗口最近书查询");
    const recent = loadRecentBooks();
    emitObservation("shell_list_recent", { recentCount: recent.length });
    return recent;
  });

  registerScopedIpcHandler("zhibi:pick-directory", async (event) => {
    if (!isFromWritingWindow(event)) throw new Error("只接受写作窗口选目录请求");
    const mocked = consumeMockDialogPathIfConfigured();
    if (mocked !== undefined) {
      emitObservation("pick_directory_resolved", { picked: mocked, viaQueue: true });
      return mocked;
    }
    if (!mainWindow) return null;
    const res = await dialog.showOpenDialog(mainWindow, {
      properties: ["openDirectory", "createDirectory"],
      title: "选择或新建小说书库文件夹",
    });
    if (res.canceled || res.filePaths.length === 0) {
      emitObservation("pick_directory_resolved", { picked: null, viaQueue: false });
      return null;
    }
    const picked = res.filePaths[0]!;
    emitObservation("pick_directory_resolved", { picked, viaQueue: false });
    return picked;
  });

  registerScopedIpcHandler("zhibi:open-book", async (event, rawInput: unknown) => {
    if (!isFromWritingWindow(event)) throw new Error("只接受写作窗口开书请求");
    const checked = validateOpenBookRequest(rawInput);
    if (!checked.ok) {
      emitObservation("open_book_invalid_request", { message: checked.message });
      return {
        ok: false,
        reason: "invalid_request",
        message: checked.message,
        state: buildShellState(),
      } satisfies OpenBookResponse;
    }

    const window = mainWindow!;
    return runSerialized(async () => {
      let switched = false;
      try {
        if (exiting || window.isDestroyed() || !(await requestRendererLeave(window, "switch-book"))) {
          return { ok: false, reason: "leave_cancelled", message: "未离开当前章节", state: buildShellState() } satisfies OpenBookResponse;
        }
        await reconnecting;
        const response = await executeOpenBookInternal(checked.value, false);
        switched = response.ok;
        return response;
      } finally {
        // 成功时由 Renderer 收到新端口（或诊断）时结束交接，旧编辑器不能提前解锁。
        if (!switched) releaseRendererLeave(window);
      }
    });
  });

  registeredIpcChannels.push("zhibi:leave-reply");
  ipcMain.on("zhibi:leave-reply", (event, id: unknown, allowed: unknown) => {
    if (!isFromWritingWindow(event) || pendingLeave?.id !== id || typeof allowed !== "boolean") return;
    finishLeaveRequest(allowed);
  });

  registerScopedIpcHandler("zhibi:export-draft", async (event, raw: unknown) => {
    if (!isFromWritingWindow(event)) throw new Error("只接受写作窗口另存请求");
    if (raw === null || typeof raw !== "object" || !("rawText" in raw) || !("hasBom" in raw) ||
        typeof raw.rawText !== "string" || typeof raw.hasBom !== "boolean") {
      throw new Error("另存需要完整稿件和 BOM 标记");
    }
    if (activeSession.kind === "diagnostic" && lastMountedBookRoot === null) {
      throw new Error("只读诊断不能另存章节");
    }
    const result = await dialog.showSaveDialog(mainWindow!, {
      title: "另存本机稿",
      defaultPath: path.join(app.getPath("documents"), "本机稿.md"),
      filters: [{ name: "Markdown", extensions: ["md"] }],
    });
    if (result.canceled || result.filePath === undefined) return null;
    const target = path.join(fs.realpathSync.native(path.dirname(result.filePath)), path.basename(result.filePath));
    const roots = new Set([lastMountedBookRoot,
      activeSession.kind === "mounted" || activeSession.kind === "reconnecting" ? activeSession.realBookRoot : null]);
    for (const root of roots) {
      if (root === null) continue;
      const relative = path.relative(root, target);
      if (!path.isAbsolute(relative) && relative !== ".." && !relative.startsWith(`..${path.sep}`)) {
        throw new Error("请在当前书库目录外另存，正式稿不会被改动");
      }
    }
    fs.writeFileSync(target, `${raw.hasBom ? "﻿" : ""}${raw.rawText}`, { flag: "wx", mode: 0o600, flush: true });
    return target;
  });
}

async function createMainWindow(): Promise<void> {
  session.defaultSession.webRequest.onHeadersReceived((details, callback) => {
    callback({
      responseHeaders: {
        ...details.responseHeaders,
        "Content-Security-Policy": [
          "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'none'; frame-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'",
        ],
      },
    });
  });

  const window = new BrowserWindow({
    width: 1380,
    height: 880,
    minWidth: 1000,
    minHeight: 660,
    title: "执笔 Zhibi",
    backgroundColor: "#0b0c0e",
    show: true,
    webPreferences: {
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      webSecurity: true,
      preload: path.join(__dirname, "../preload/index.cjs"),
    },
  });

  mainWindow = window;
  window.on("close", (event) => {
    if (shuttingDown) return;
    event.preventDefault();
    requestExit(false);
  });
  window.on("closed", () => {
    mainWindow = null;
    rendererReady = false;
    if (pendingLeave?.window === window) finishLeaveRequest(false);
  });
  window.webContents.on("render-process-gone", () => {
    rendererReady = false;
    if (pendingLeave?.window === window) finishLeaveRequest(false);
  });
  preventLocalWindowNavigation(window);
  await window.loadFile(writingPage);
  emitObservation("window_loaded", { registeredIpcChannels });
}

async function shutdownUtilityGracefully(): Promise<void> {
  if (!engineChild) return;
  const child = engineChild;
  const reqId = nextCallId();
  await new Promise<void>((resolve) => {
    const timer = setTimeout(() => {
      pendingUtilityCalls.delete(reqId);
      resolve();
    }, 4000);
    pendingUtilityCalls.set(reqId, {
      resolve: () => {
        clearTimeout(timer);
        resolve();
      },
      reject: () => {
        clearTimeout(timer);
        resolve();
      },
    });
    child.postMessage({ type: "shutdown", reqId });
  });
  if (engineChild === child) {
    engineChild = null;
    child.kill();
  }
}

function requestExit(quit: boolean): void {
  if (exiting !== null) {
    if (quit) exiting.quit = true;
    return;
  }
  const intent = { quit };
  exiting = intent;
  const window = mainWindow;
  void runSerialized(async () => {
    if (window !== null && !window.isDestroyed() &&
        !(await requestRendererLeave(window, intent.quit ? "quit" : "close-window"))) return;
    await reconnecting;
    shuttingDown = true;
    await shutdownUtilityGracefully();
    activeSession = { kind: "idle" };
    lastMountedBookRoot = null;
    if (intent.quit) app.quit();
    else window?.close();
  }).catch((error: unknown) => {
    console.error("无法完成离开", error);
  }).finally(() => {
    exiting = null;
    shuttingDown = false;
    if (window !== null) releaseRendererLeave(window);
  });
}

app.whenReady().then(async () => {
  profiles = new ProfileStore(app.getPath("userData"), safeStorage, process.platform);
  registerIpcHandlers();
  emitObservation("main_ready", {
    pid: process.pid,
    registeredIpcChannels,
  });
  await createMainWindow();
});

app.on("before-quit", (event) => {
  if (shuttingDown || (mainWindow === null && engineChild === null)) return;
  event.preventDefault();
  requestExit(true);
});

app.on("activate", () => {
  if (mainWindow === null && exiting === null) void createMainWindow();
});

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") {
    app.quit();
  }
});
