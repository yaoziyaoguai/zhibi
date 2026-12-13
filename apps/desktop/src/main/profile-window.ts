import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { BrowserWindow, nativeTheme, session, type IpcMainEvent, type IpcMainInvokeEvent } from "electron";
import type { ProfileStateChangedMessage } from "../shared/shell-contract.js";
import {
  PROFILE_LIST_CHANNEL,
  PROFILE_RENAME_CHANNEL,
  PROFILE_SAVE_CHANNEL,
  PROFILE_SET_ENABLED_CHANNEL,
} from "./profile-policy.js";
import type { ProfileStore } from "./profile-store.js";

const dist = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const page = path.join(dist, "profile/index.html");
const pageUrl = pathToFileURL(page).href;
const assets = new Set([pageUrl, ...["app.js", "app.css"].map((file) =>
  pathToFileURL(path.join(dist, "profile", file)).href,
)]);
let profileWindow: BrowserWindow | null = null;

function corruptNotification(revision: number): ProfileStateChangedMessage {
  return {
    type: "profile_state_changed",
    revision,
    profileId: null,
    state: "corrupt",
    stateVersion: revision,
    change: "corrupt",
  };
}

export function preventLocalWindowNavigation(window: BrowserWindow): void {
  const contents = window.webContents;
  contents.on("will-frame-navigate", (event) => event.preventDefault());
  contents.on("will-redirect", (event) => event.preventDefault());
  contents.setWindowOpenHandler(() => ({ action: "deny" }));
}

export function isFromLocalWindow(
  event: IpcMainEvent | IpcMainInvokeEvent,
  window: BrowserWindow | null,
  expectedUrl: string,
): boolean {
  if (window === null || event.sender !== window.webContents) return false;
  const frame = event.senderFrame;
  return frame !== null && frame === event.sender.mainFrame && !frame.detached && frame.url === expectedUrl;
}

export async function openProfileWindow(
  parent: BrowserWindow,
  profiles: ProfileStore,
  onChanged: (change?: ProfileStateChangedMessage) => void,
): Promise<void> {
  if (profileWindow !== null && !profileWindow.isDestroyed()) {
    profileWindow.focus();
    return;
  }
  const isolatedSession = session.fromPartition("zhibi-model-profile", { cache: false });
  isolatedSession.webRequest.onBeforeRequest(({ url }, callback) => callback({ cancel: !assets.has(url) }));
  isolatedSession.setPermissionCheckHandler(() => false);
  isolatedSession.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));

  const window = new BrowserWindow({
    parent,
    modal: true,
    width: 840,
    height: 600,
    minWidth: 500,
    minHeight: 480,
    title: "模型档案 · 执笔",
    backgroundColor: nativeTheme.shouldUseDarkColors ? "#1a1d20" : "#fbf9f3",
    autoHideMenuBar: true,
    show: false,
    webPreferences: {
      session: isolatedSession,
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      webSecurity: true,
      spellcheck: false,
      devTools: false,
      preload: path.join(dist, "preload/profile.cjs"),
    },
  });
  profileWindow = window;
  window.on("closed", () => { profileWindow = null; });
  if (process.platform === "darwin" || process.platform === "win32") window.setContentProtection(true);
  preventLocalWindowNavigation(window);

  // 由 Electron 先限制 WebContents，再核对入口页的主 frame；写作窗口未注册这些通道。
  window.webContents.ipc.handle(PROFILE_LIST_CHANNEL, (event, ...args: unknown[]) => {
    if (!isFromLocalWindow(event, window, pageUrl) || args.length !== 0) {
      throw new Error("只接受本机档案窗口查询请求。");
    }
    const snapshot = profiles.listForWindow();
    if (snapshot.metaCorrupt) {
      onChanged(corruptNotification(snapshot.revision));
    }
    return snapshot;
  });

  window.webContents.ipc.handle(PROFILE_SAVE_CHANNEL, (event, raw: unknown) => {
    if (!isFromLocalWindow(event, window, pageUrl)) {
      throw new Error("只接受本机档案窗口保存请求。");
    }
    const result = profiles.add(raw);
    if (result.ok) {
      const created = result.snapshot.profiles.find((entry) => entry.id === result.id);
      onChanged({
        type: "profile_state_changed",
        revision: result.snapshot.revision,
        profileId: result.id,
        state: created?.state ?? "active",
        stateVersion: created?.stateVersion ?? 1,
        change: "added",
      });
    } else if (result.code === "meta_corrupt" || result.snapshot?.metaCorrupt) {
      onChanged(corruptNotification(result.snapshot?.revision ?? 0));
    }
    return result;
  });

  window.webContents.ipc.handle(PROFILE_RENAME_CHANNEL, (event, raw: unknown) => {
    if (!isFromLocalWindow(event, window, pageUrl)) {
      throw new Error("只接受本机档案窗口改名请求。");
    }
    const result = profiles.rename(raw);
    if (result.ok) {
      onChanged({
        type: "profile_state_changed",
        revision: result.snapshot.revision,
        profileId: result.profile.id,
        state: result.profile.state,
        stateVersion: result.profile.stateVersion,
        change: "renamed",
      });
    } else if (result.code === "meta_corrupt" || result.snapshot.metaCorrupt) {
      onChanged(corruptNotification(result.snapshot.revision));
    }
    return result;
  });

  window.webContents.ipc.handle(PROFILE_SET_ENABLED_CHANNEL, (event, raw: unknown) => {
    if (!isFromLocalWindow(event, window, pageUrl)) {
      throw new Error("只接受本机档案窗口状态变更请求。");
    }
    const result = profiles.setEnabled(raw);
    if (result.ok) {
      onChanged({
        type: "profile_state_changed",
        revision: result.snapshot.revision,
        profileId: result.profile.id,
        state: result.profile.state,
        stateVersion: result.profile.stateVersion,
        change: result.profile.state === "disabled" ? "disabled" : "restored",
      });
    } else if (result.code === "meta_corrupt" || result.snapshot.metaCorrupt) {
      onChanged(corruptNotification(result.snapshot.revision));
    }
    return result;
  });

  try {
    await window.loadFile(page);
    window.show();
  } catch (error) {
    if (!window.isDestroyed()) window.destroy();
    throw error;
  }
}
