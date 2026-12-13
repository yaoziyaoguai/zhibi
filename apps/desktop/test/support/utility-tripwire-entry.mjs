/**
 * 测试专用 utility 探针入口（不属于产品装配）。
 *
 * 目的：M1.1 验收需要证明「旧内核、SQLite、pi-ai 未被加载，旧库文件未被打开，utility 未写入」。
 * 这些结论不能靠产品代码里的常量遥测自证，必须由外部探针真实观测。
 *
 * 本入口先安装探针，再导入真实 `dist/utility/engine-entry.js`。
 * 探针只记录并透传，不改变被测行为。
 *
 * `ZHIBI_TEST_UTILITY_ENTRY` 仅供探针正向对照使用：缺省时导入真实产物。
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { installUtilityTripwire } from "./utility-tripwire.mjs";
import { installM12UtilityProbe } from "./m12-utility-probe.mjs";

const desktopRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const realEntry = path.join(desktopRoot, "dist/utility/engine-entry.js");
const reportFile = process.env.ZHIBI_TEST_TRIPWIRE_FILE;
if (!reportFile) {
  throw new Error("utility-tripwire-entry: 必须提供 ZHIBI_TEST_TRIPWIRE_FILE");
}

const observedEntry = process.env.ZHIBI_TEST_UTILITY_ENTRY
  ? path.resolve(process.env.ZHIBI_TEST_UTILITY_ENTRY)
  : realEntry;

const controlDir = process.env.ZHIBI_TEST_M12_CONTROL;
const { record } = controlDir === undefined ? installUtilityTripwire({ reportFile }) : {
  record: (event) => fs.appendFileSync(reportFile, `${JSON.stringify({
    pid: process.pid, ts: performance.timeOrigin + performance.now(), ...event,
  })}\n`, "utf8"),
};
if (controlDir !== undefined) {
  await installM12UtilityProbe({
    controlDir, controlUrl: process.env.ZHIBI_TEST_M12_NETWORK_CONTROL_URL,
    helperPath: path.join(desktopRoot, "dist/native/rename-swap"), record,
  });
}
if (process.env.ZHIBI_TEST_M15_CONTROL !== undefined) {
  if (process.env.ZHIBI_TEST_M15_CONTROL !== controlDir) throw new Error("创作验收必须启用网络隔离");
  const { installControlledProvider } = await import("./m15-provider.mjs");
  installControlledProvider(controlDir, record);
}
record({ kind: "tripwire_start", observedEntry });
await import(pathToFileURL(observedEntry).href);
record({ kind: "tripwire_imported", observedEntry });
