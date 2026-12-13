/**
 * 测试专用 utility 探针安装器（不属于产品装配）。
 *
 * 目的：M1.1 验收需要证明「旧内核、SQLite、pi-ai 未被加载，旧库文件未被打开，utility 未写入」。
 * 这些结论不能靠产品代码里的常量遥测自证，必须由外部探针真实观测。
 *
 * 探针包装：
 * - `node:fs` 同步与 promises API：记录每个被访问的路径及是否写操作；
 * - `Module.prototype.require`：记录所有 CommonJS require 请求（拦截 better-sqlite3）；
 * - `Module.registerHooks`：记录所有 ESM 导入与动态 import()（拦截旧内核与 pi-ai，二者均为 ESM）；
 * - `process.dlopen`：记录所有原生模块加载（拦截 better-sqlite3 的 .node）。
 *
 * 探针只记录并透传，不改变被测行为；报告以 NDJSON 追加写入，进程被 SIGKILL 也不会丢失已发生的事件。
 * 包装函数会复制原函数的自有属性（如 `fs.realpathSync.native`），避免改变被测代码的可观察行为。
 */
import fs from "node:fs";
import { createRequire } from "node:module";

const requireFromHere = createRequire(import.meta.url);
const Module = requireFromHere("node:module");

function describeArg(value) {
  if (typeof value === "string") return value;
  if (Buffer.isBuffer(value)) return `<buffer:${value.length}>`;
  if (typeof value === "number") return `fd:${value}`;
  if (value instanceof URL) return value.href;
  if (value === null) return "null";
  if (value === undefined) return "undefined";
  return `<${typeof value}>`;
}

function isWriteFlags(flags) {
  if (typeof flags === "string") return /[wa+]/.test(flags);
  if (typeof flags === "number") {
    const c = fs.constants;
    return (flags & (c.O_WRONLY | c.O_RDWR | c.O_CREAT | c.O_TRUNC | c.O_APPEND)) !== 0;
  }
  return false;
}

// 复制原函数的自有属性，避免包装后丢失 fs.realpathSync.native 之类的子 API
function withOwnProperties(original, wrapper) {
  for (const key of Object.getOwnPropertyNames(original)) {
    if (key === "length" || key === "name" || key === "prototype") continue;
    const desc = Object.getOwnPropertyDescriptor(original, key);
    if (desc) Object.defineProperty(wrapper, key, desc);
  }
  return wrapper;
}

const READ_APIS = [
  "readFileSync",
  "statSync",
  "lstatSync",
  "readdirSync",
  "realpathSync",
  "readlinkSync",
  "existsSync",
  "accessSync",
  "opendirSync",
];
const WRITE_APIS = [
  "writeFileSync",
  "appendFileSync",
  "mkdirSync",
  "mkdtempSync",
  "renameSync",
  "unlinkSync",
  "rmSync",
  "rmdirSync",
  "copyFileSync",
  "cpSync",
  "truncateSync",
  "chmodSync",
  "chownSync",
  "utimesSync",
  "lutimesSync",
  "symlinkSync",
  "linkSync",
];
const FD_APIS = ["writeSync", "ftruncateSync", "fsyncSync", "fdatasyncSync"];
const PROMISE_APIS = [
  "readFile",
  "writeFile",
  "appendFile",
  "open",
  "stat",
  "lstat",
  "readdir",
  "realpath",
  "readlink",
  "mkdir",
  "mkdtemp",
  "rename",
  "unlink",
  "rm",
  "rmdir",
  "copyFile",
  "cp",
  "truncate",
  "chmod",
  "chown",
  "utimes",
  "symlink",
  "link",
];
const PROMISE_WRITE = new Set([
  "writeFile",
  "appendFile",
  "mkdir",
  "mkdtemp",
  "rename",
  "unlink",
  "rm",
  "rmdir",
  "copyFile",
  "cp",
  "truncate",
  "chmod",
  "chown",
  "utimes",
  "symlink",
  "link",
]);

/**
 * 安装 utility 探针。必须在导入被测入口之前调用。
 * @param {{ reportFile: string }} options
 */
export function installUtilityTripwire({ reportFile }) {
  // 先捕获原始实现：探针自身写报告必须绕开被包装的 API，否则会自我记录并递归
  const originalAppendFileSync = fs.appendFileSync.bind(fs);
  // Node 内置模块的 appendFileSync 内部会调用 fs.writeSync 等已被包装的 API，
  // 必须用重入标记让探针跳过自身写入，否则会无限递归。
  let recording = false;
  const record = (event) => {
    if (recording) return;
    recording = true;
    try {
      originalAppendFileSync(
        reportFile,
        `${JSON.stringify({ pid: process.pid, ts: Date.now(), ...event })}\n`,
        "utf8",
      );
    } finally {
      recording = false;
    }
  };

  function wrapSyncApi(name, isWrite) {
    const original = fs[name];
    if (typeof original !== "function") {
      throw new Error(`utility-tripwire: node:fs.${name} 不存在，无法安装探针`);
    }
    const wrapper = (...args) => {
      record({ kind: "fs_call", api: name, write: isWrite, args: args.map(describeArg) });
      return original.apply(fs, args);
    };
    fs[name] = withOwnProperties(original, wrapper);
  }

  for (const name of READ_APIS) wrapSyncApi(name, false);
  for (const name of WRITE_APIS) wrapSyncApi(name, true);
  for (const name of FD_APIS) wrapSyncApi(name, true);

  {
    const original = fs.openSync;
    const wrapper = (...args) => {
      record({
        kind: "fs_call",
        api: "openSync",
        write: isWriteFlags(args[1]),
        args: args.map(describeArg),
      });
      return original.apply(fs, args);
    };
    fs.openSync = withOwnProperties(original, wrapper);
  }

  for (const name of PROMISE_APIS) {
    const target = fs.promises;
    const original = target[name];
    if (typeof original !== "function") {
      throw new Error(`utility-tripwire: fs.promises.${name} 不存在，无法安装探针`);
    }
    const wrapper = (...args) => {
      record({
        kind: "fs_call",
        api: `promises.${name}`,
        write: PROMISE_WRITE.has(name) || (name === "open" && isWriteFlags(args[1])),
        args: args.map(describeArg),
      });
      return original.apply(target, args);
    };
    target[name] = withOwnProperties(original, wrapper);
  }

  const originalRequire = Module.prototype.require;
  Module.prototype.require = function patchedRequire(request) {
    record({
      kind: "require",
      request: String(request),
      from: typeof this?.filename === "string" ? this.filename : null,
    });
    return originalRequire.call(this, request);
  };

  const originalDlopen = process.dlopen;
  process.dlopen = function patchedDlopen(module, filename, ...rest) {
    record({ kind: "dlopen", filename: String(filename) });
    return originalDlopen.call(process, module, filename, ...rest);
  };

  if (typeof Module.registerHooks !== "function") {
    throw new Error("utility-tripwire: Module.registerHooks 不可用，无法观测 ESM 导入");
  }
  Module.registerHooks({
    resolve(specifier, context, nextResolve) {
      const resolved = nextResolve(specifier, context);
      record({
        kind: "esm_resolve",
        specifier: String(specifier),
        url: String(resolved.url),
        parentURL: context.parentURL ?? null,
      });
      return resolved;
    },
  });

  return { record };
}
