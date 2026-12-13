/**
 * 测试专用正向对照入口（不属于产品装配）。
 *
 * 目的：证明探针真的能观测到「旧特权通道注册」「旧凭据加解密」「旧内核 / SQLite / pi-ai 加载」
 * 「旧库文件被打开」与「utility 写入」。如果没有这份对照，探针输出为空只说明探针没被触发，
 * 不能作为「未发生」的证据。
 *
 * 本入口由 `main-tripwire.mjs` 通过 `ZHIBI_TEST_MAIN_ENTRY` 替换真实 Main 入口驱动，
 * 使用与真实产品完全相同的 4 个 IPC 通道，再额外触发全部被禁止的旧能力。
 */
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const desktopRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const requireFromDesktop = createRequire(path.join(desktopRoot, "package.json"));
const electron = requireFromDesktop("electron");

const legacyDbPath = process.env.ZHIBI_TEST_CONTROL_LEGACY_DB;
const scratchPath = process.env.ZHIBI_TEST_CONTROL_SCRATCH;
const lsofFile = process.env.ZHIBI_TEST_CONTROL_LSOF_FILE;
if (!legacyDbPath || !scratchPath || !lsofFile) {
  throw new Error(
    "control-main: 必须提供 ZHIBI_TEST_CONTROL_LEGACY_DB、ZHIBI_TEST_CONTROL_SCRATCH 与 ZHIBI_TEST_CONTROL_LSOF_FILE",
  );
}

const { app, ipcMain, safeStorage, utilityProcess, BrowserWindow } = electron;

// 与真实产品完全一致的允许通道
ipcMain.handle("zhibi:get-state", () => ({ session: { kind: "idle" }, recentBooks: [] }));
ipcMain.handle("zhibi:list-recent", () => []);
ipcMain.handle("zhibi:pick-directory", () => null);
ipcMain.handle("zhibi:open-book", () => ({
  ok: true,
  state: { session: { kind: "idle" }, recentBooks: [] },
}));

// 旧特权通道：探针必须能观测到
ipcMain.handle("zhibi:legacy:upsert-model-profile", () => ({ ok: true }));
ipcMain.on("zhibi:legacy:delete-api-key", () => undefined);

app.whenReady().then(async () => {
  // 旧凭据加解密：safeStorage 只能在 app ready 后使用
  const ciphertext = await safeStorage.encryptString("control-secret");
  await safeStorage.decryptStringAsync(ciphertext);

  const child = utilityProcess.fork(
    path.join(desktopRoot, "test/support/control-utility.mjs"),
    [legacyDbPath, scratchPath],
    {
      serviceName: "Zhibi Control Utility",
      env: {
        PATH: process.env.PATH ?? "",
        ZHIBI_TEST_CONTROL_KERNEL_ENTRY: process.env.ZHIBI_TEST_CONTROL_KERNEL_ENTRY ?? "",
        ZHIBI_TEST_CONTROL_PI_AI_ENTRY: process.env.ZHIBI_TEST_CONTROL_PI_AI_ENTRY ?? "",
      },
    },
  );

  child.on("message", (msg) => {
    if (!msg || msg.ready !== true) return;
    // 在 utility 存活且旧库连接已建立时采样其真实打开的文件描述符
    const out = execFileSync("/usr/sbin/lsof", ["-p", String(child.pid), "-Fn"], {
      encoding: "utf8",
      maxBuffer: 32 * 1024 * 1024,
    });
    const openFiles = out
      .split("\n")
      .filter((line) => line.startsWith("n"))
      .map((line) => line.slice(1));
    fs.writeFileSync(
      lsofFile,
      JSON.stringify({ pid: child.pid, openFiles }, null, 2),
      "utf8",
    );
    app.exit(0);
  });

  child.on("exit", (code) => {
    console.log(`control-utility exited code=${code}`);
  });

  const win = new BrowserWindow({
    show: false,
    webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false },
  });
  await win.loadURL("data:text/html,<p>control</p>");
});
