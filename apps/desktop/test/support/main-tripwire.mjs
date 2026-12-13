/**
 * 测试专用 main 探针包装器（不属于产品装配）。
 *
 * 目的：M1.1 验收需要证明写作窗口的旧特权通道不可达、旧凭据未解密、utility 只装配 @zhibi/book。
 * 这些结论不能靠产品代码里的常量遥测自证，必须由外部探针真实观测 Main 实际注册的 IPC 通道、
 * 实际发生的 safeStorage 调用，以及实际请求 fork 的 utility 入口与环境变量。
 *
 * 做法：在导入真实 `dist/main/index.js` 之前，从 desktop 包上下文取得同一份 electron 模块，
 * 包装 `ipcMain.handle/handleOnce/on/once`、`safeStorage` 全部方法与 `utilityProcess.fork`，
 * 只记录并透传，不改变被测行为。
 *
 * fork 改写：为了让真实 utility 产物在探针观测下运行，包装器把 fork 入口改写为
 * `utility-tripwire-entry.mjs`（它先安装 utility 探针，再导入真实 `dist/utility/engine-entry.js`），
 * 并向子进程环境注入探针报告路径。原始请求入口、参数与环境变量原样记录为证据。
 *
 * 事件以 NDJSON 追加写入，被 SIGKILL 也不丢已发生事件。
 */
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";
import { installM12MainProbe, observeM12UtilityChild } from "./m12-main-probe.mjs";

const desktopRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const realMainEntry = path.join(desktopRoot, "dist/main/index.js");
const utilityTripwireEntry = path.join(desktopRoot, "test/support/utility-tripwire-entry.mjs");

const reportFile = process.env.ZHIBI_TEST_TRIPWIRE_FILE;
const utilityReportFile = process.env.ZHIBI_TEST_UTILITY_TRIPWIRE_FILE;
if (!reportFile || !utilityReportFile) {
  throw new Error(
    "main-tripwire: 必须提供 ZHIBI_TEST_TRIPWIRE_FILE 与 ZHIBI_TEST_UTILITY_TRIPWIRE_FILE",
  );
}

// 允许测试用控制脚本替换被观测入口，用于探针正向对照；缺省时观测真实产物
const observedEntry = process.env.ZHIBI_TEST_MAIN_ENTRY
  ? path.resolve(process.env.ZHIBI_TEST_MAIN_ENTRY)
  : realMainEntry;

const requireFromDesktop = createRequire(path.join(desktopRoot, "package.json"));
const electron = requireFromDesktop("electron");

const originalAppendFileSync = fs.appendFileSync.bind(fs);
const record = (event) => {
  originalAppendFileSync(
    reportFile,
    `${JSON.stringify({ pid: process.pid, ts: Date.now(), ...event })}\n`,
    "utf8",
  );
};

const m12ControlDir = process.env.ZHIBI_TEST_M12_CONTROL;
const m12NetworkControlUrl = process.env.ZHIBI_TEST_M12_NETWORK_CONTROL_URL;
if (m12ControlDir !== undefined) {
  installM12MainProbe({ electron, record, controlDir: m12ControlDir, controlUrl: m12NetworkControlUrl });
}

const IPC_METHODS = ["handle", "handleOnce", "on", "once"];
for (const method of IPC_METHODS) {
  const target = electron.ipcMain;
  const original = target[method].bind(target);
  target[method] = (channel, ...rest) => {
    record({ kind: "ipc_register", method, channel: String(channel) });
    return original(channel, ...rest);
  };
}

const studioControlDir = process.env.ZHIBI_TEST_M15_CONTROL;
if (studioControlDir !== undefined || process.env.ZHIBI_TEST_SYNTHETIC_STORAGE === "1") {
  // 仅对隔离样本可逆编码，绝不触达操作系统钥匙串；调用仍经过下方的独立观察器。
  const decode = (bytes) => Buffer.from(bytes).reverse().toString("utf8");
  Object.assign(electron.safeStorage, {
    isEncryptionAvailable: () => true,
    encryptString: (text) => Buffer.from(text, "utf8").reverse(),
    decryptString: decode,
    decryptStringAsync: async (bytes) => ({ result: decode(bytes), shouldReEncrypt: false }),
  });
  record({ kind: "synthetic_storage_installed" });
}
if (studioControlDir !== undefined) {
  if (studioControlDir !== m12ControlDir) throw new Error("创作验收必须启用网络隔离");
  electron.app.once("ready", () => {
    const sample = () => record({ kind: "studio_system_state", idleState: electron.powerMonitor.getSystemIdleState(60) });
    sample();
    for (const change of ["lock-screen", "unlock-screen"]) {
      electron.powerMonitor.on(change, () => record({ kind: "studio_screen_event", change }));
    }
    electron.app.on("before-quit", sample);
  });
}

const SAFE_STORAGE_METHODS = [
  "decryptString",
  "encryptString",
  "decryptStringAsync",
  "encryptStringAsync",
  "isEncryptionAvailable",
  "isAsyncEncryptionAvailable",
  "setUsePlainTextEncryption",
];
for (const method of SAFE_STORAGE_METHODS) {
  const target = electron.safeStorage;
  const original = target[method].bind(target);
  target[method] = (...args) => {
    record({ kind: "safe_storage_call", method, argCount: args.length });
    return original(...args);
  };
}

{
  const target = electron.utilityProcess;
  const original = target.fork.bind(target);
  target.fork = (entry, ...rest) => {
    // 签名：fork(modulePath[, args][, options])
    const hasArgsArray = Array.isArray(rest[0]);
    const args = hasArgsArray ? rest[0] : [];
    const options = (hasArgsArray ? rest[1] : rest[0]) ?? {};
    const originalEnv = options.env ?? null;

    record({
      kind: "utility_fork",
      requestedEntry: path.resolve(String(entry)),
      args: args.map((item) => String(item)),
      envKeys: originalEnv === null ? null : Object.keys(originalEnv).sort(),
      serviceName: options.serviceName ?? null,
    });

    // 探针正向对照时可指定被观测的 utility 模块；缺省时观测真实产物
    const observedUtilityEntry = process.env.ZHIBI_TEST_UTILITY_ENTRY;
    const rewrittenOptions = {
      ...options,
      env: {
        ...(originalEnv ?? {}),
        ZHIBI_TEST_TRIPWIRE_FILE: utilityReportFile,
        ...(m12ControlDir === undefined ? {} : { ZHIBI_TEST_M12_CONTROL: m12ControlDir }),
        ...(studioControlDir === undefined ? {} : { ZHIBI_TEST_M15_CONTROL: studioControlDir }),
        ...(m12NetworkControlUrl === undefined ? {} : { ZHIBI_TEST_M12_NETWORK_CONTROL_URL: m12NetworkControlUrl }),
        ...(observedUtilityEntry ? { ZHIBI_TEST_UTILITY_ENTRY: observedUtilityEntry } : {}),
      },
    };
    const child = original(utilityTripwireEntry, args, rewrittenOptions);
    if (m12ControlDir !== undefined) observeM12UtilityChild(child, record);
    if (process.env.ZHIBI_TEST_SWITCH_TIMEOUT_CONTROL && observedUtilityEntry === undefined) {
      const createSwitchTimeoutGate = requireFromDesktop("./test/support/switch-timeout-gate.cjs");
      createSwitchTimeoutGate({ child, record });
    }
    return child;
  };
}

record({ kind: "tripwire_start", observedEntry });
await import(pathToFileURL(observedEntry).href);
