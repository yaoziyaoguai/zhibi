/**
 * 测试专用正向对照 utility（不属于产品装配）。
 *
 * 目的：证明探针真的能观测到「旧内核 / SQLite / pi-ai 加载」「旧库文件打开」与「utility 写入」。
 * 行为与 M1.1 禁止项一一对应：
 * - require better-sqlite3 并打开旧库 `.zhibi/state.db`（含读连接）；
 * - 动态 import 旧内核模块与 pi-ai；
 * - 向书库内写入文件（模拟旧内核写入）。
 *
 * 被测旧模块的真实位置由测试通过环境变量给出，避免在此硬编码 pnpm 存储路径。
 */
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";

const desktopRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const engineRoot = path.resolve(desktopRoot, "../../packages/zhibi-engine");
const requireFromEngine = createRequire(path.join(engineRoot, "package.json"));

const [legacyDbPath, scratchPath] = process.argv.slice(2);
const kernelEntry = process.env.ZHIBI_TEST_CONTROL_KERNEL_ENTRY;
const piAiEntry = process.env.ZHIBI_TEST_CONTROL_PI_AI_ENTRY;
if (!legacyDbPath || !scratchPath || !kernelEntry || !piAiEntry) {
  throw new Error(
    "control-utility: 需要 legacyDbPath、scratchPath、ZHIBI_TEST_CONTROL_KERNEL_ENTRY 与 ZHIBI_TEST_CONTROL_PI_AI_ENTRY",
  );
}

// 1) 旧 SQLite 内核：真实 require + 真实打开旧库（保持连接不关闭，供 lsof 采样）
const Database = requireFromEngine("better-sqlite3");
const db = new Database(legacyDbPath, { readonly: true, fileMustExist: true });
db.prepare("select name from sqlite_master").all();
// 必须挂到 GC 根上：连接若被回收，lsof 就看不到 fd，正向对照会失效
globalThis.__controlLegacyDb = db;
setInterval(() => {
  db.prepare("select count(*) as n from sqlite_master").get();
}, 50);

// 2) 旧内核模块与 pi-ai：真实动态加载
const kernelModule = await import(pathToFileURL(path.resolve(kernelEntry)).href);
const piAiModule = await import(pathToFileURL(path.resolve(piAiEntry)).href);

// 3) 直接以 JS fs 读取旧库文件字节（与原生层连接互为补充，用于验证 fs 探针的路径捕获）
fs.readFileSync(legacyDbPath);

// 4) 旧内核写入：真实写入书库目录
fs.mkdirSync(path.dirname(scratchPath), { recursive: true });
fs.writeFileSync(scratchPath, "legacy-kernel-write\n", "utf8");

process.parentPort.postMessage({
  ready: true,
  kernelExports: Object.keys(kernelModule).length,
  piAiExports: Object.keys(piAiModule).length,
});
