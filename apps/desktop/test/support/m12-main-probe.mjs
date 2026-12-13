import fs from "node:fs";
import path from "node:path";
import { installNodeNetworkProbe, runNetworkControl } from "./m12-network.mjs";

export function installM12MainProbe({ electron, record, controlDir, controlUrl }) {
  const { app, BrowserWindow, dialog, session } = electron;
  record({ kind: "m12_runtime", versions: {
    electron: process.versions.electron, chrome: process.versions.chrome, node: process.versions.node,
  } });
  installNodeNetworkProbe(record, controlUrl);

  app.once("ready", () => {
    const defaultSession = session.defaultSession;
    defaultSession.webRequest.onBeforeRequest((details, callback) => {
      const url = new URL(details.url);
      if (!["http:", "https:", "ws:", "wss:"].includes(url.protocol)) {
        callback({ cancel: false });
        return;
      }
      const permitted = details.url === controlUrl;
      record({ kind: "m12_network", layer: "chromium-session", origin: url.origin, permitted });
      callback({ cancel: !permitted });
    });
    record({ kind: "m12_network_probe_ready", layers: ["chromium-session"] });
    if (controlUrl !== undefined) {
      for (const [layer, fetcher] of [
        ["main-node", globalThis.fetch],
        ["chromium-session", defaultSession.fetch.bind(defaultSession)],
      ]) {
        void runNetworkControl(fetcher, controlUrl, layer, record).catch((error) => {
          record({ kind: "m12_network_control_failed", layer, error: String(error) });
        });
      }
    }
  });

  app.on("browser-window-created", (_event, window) => {
    window.on("blur", () => record({ kind: "m12_window_blur", id: window.id }));
    window.on("focus", () => record({ kind: "m12_window_focus", id: window.id }));
    window.on("close", () => record({ kind: "m12_window_close_event", id: window.id }));
    window.on("closed", () => record({ kind: "m12_window_closed", id: window.id }));
  });
  app.on("before-quit", () => record({ kind: "m12_before_quit" }));
  app.on("will-quit", () => record({ kind: "m12_will_quit" }));
  app.on("quit", (_event, code) => record({ kind: "m12_quit", code }));

  const exportFile = path.join(controlDir, "export-destination.json");
  dialog.showSaveDialog = async () => {
    const filePath = JSON.parse(fs.readFileSync(exportFile, "utf8"));
    fs.unlinkSync(exportFile);
    record({ kind: "m12_export_dialog_selected", filePath });
    return { canceled: false, filePath };
  };

  // 通过真实窗口的焦点和离开事件，验证应用原有的处理路径。
  const commandFile = path.join(controlDir, "window-command.json");
  setInterval(() => {
    if (!fs.existsSync(commandFile)) return;
    const command = JSON.parse(fs.readFileSync(commandFile, "utf8"));
    fs.unlinkSync(commandFile);
    record({ kind: "m12_window_command", command });
    if (command === "quit") {
      app.quit();
      return;
    }
    const [window] = BrowserWindow.getAllWindows();
    if (command.kind === "size") {
      window.setSize(command.width, command.height);
      record({ kind: "studio_window_size", frame: window.getSize(), content: window.getContentSize() });
    } else if (command === "close") window.close();
    // 单窗口下 macOS 可能马上把焦点交还原窗口。外改期间让真实窗口保持隐藏。
    else if (command === "blur") window.hide();
    else if (command === "focus") {
      app.focus({ steal: true });
      if (!window.isVisible()) window.show();
      window.focus();
    } else throw new Error(`未知测试窗口操作：${command}`);
  }, 25).unref();
}

export function observeM12UtilityChild(child, record) {
  child.once("spawn", () => record({ kind: "m12_utility_spawn", utilityPid: child.pid }));
  child.once("exit", (code) => record({ kind: "m12_utility_exit", code }));
  const postMessage = child.postMessage.bind(child);
  child.postMessage = (frame, ...rest) => {
    if (["open_existing", "create_new", "commit_open", "abort_open", "shutdown"].includes(frame.type)) {
      record({ kind: "m12_main_utility_message", type: frame.type, bookDir: frame.bookDir, reqId: frame.reqId });
    }
    return postMessage(frame, ...rest);
  };
}
