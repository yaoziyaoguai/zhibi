import childProcess from "node:child_process";
import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import path from "node:path";
import { installNodeNetworkProbe, runNetworkControl } from "./m12-network.mjs";

const trackedMethods = new Set(["save", "saveFact", "applyMaintenance", "createChapter", "recover", "listRecoveries", "readRecovery", "preserveDraft"]);

export async function installM12UtilityProbe({ controlDir, controlUrl, helperPath, record }) {
  installNodeNetworkProbe(record, controlUrl);
  if (controlUrl !== undefined) await runNetworkControl(globalThis.fetch, controlUrl, "utility-node", record);

  const gateSignal = new Int32Array(new SharedArrayBuffer(4));
  function take(point, matches) {
    const arm = path.join(controlDir, `${point}.json`);
    if (!fs.existsSync(arm)) return null;
    const gate = JSON.parse(fs.readFileSync(arm, "utf8"));
    if (!matches(gate)) return null;
    fs.unlinkSync(arm);
    return gate;
  }
  function hold(point, details, matches) {
    const gate = take(point, matches);
    if (gate === null) return;
    record({ kind: "m12_gate_held", point, token: gate.token, ...details });
    const release = path.join(controlDir, `${point}-${gate.token}.release`);
    const deadline = performance.now() + 30_000;
    while (!fs.existsSync(release)) {
      if (performance.now() >= deadline) throw new Error(`M1.2 gate ${point} 未收到放行或终止`);
      Atomics.wait(gateSignal, 0, 0, 10);
    }
    fs.unlinkSync(release);
    record({ kind: "m12_gate_released", point, token: gate.token });
  }

  // 文件仓同步处理单个端口请求，fd 归属只在该请求开启到发真实回包期间有效。
  let current = null;
  const fdMap = new Map();
  const open = fs.openSync;
  const sync = fs.fsyncSync;
  const close = fs.closeSync;
  const rename = fs.renameSync;
  fs.openSync = function (filename, ...args) {
    const tx = current;
    let role = null;
    if (tx !== null && typeof filename === "string") {
      if (tx.method === "preserveDraft" && path.basename(filename).startsWith("target.md.tmp-") && args[0] === "wx") {
        const targetPath = path.join(path.dirname(filename), "target.md");
        hold("before-draft-write", { saveId: tx.saveId, targetPath, editSeq: tx.editSeq },
          (gate) => gate.officialPath === tx.officialPath);
      }
      if (tx.method === "save" && path.basename(filename) === `.zhibi-stage-${tx.saveId}`) {
        const fault = take("stage-open-error", (gate) => path.dirname(gate.officialPath) === path.dirname(filename));
        if (fault !== null) {
          record({ kind: "m12_stage_open_error", code: fault.code, stagePath: filename, saveId: tx.saveId });
          throw Object.assign(new Error(`M1.2 测试在暂存件 open 边界注入 ${fault.code}`), {
            code: fault.code, path: filename, syscall: "open",
          });
        }
        tx.stagePath = filename;
        role = "stage-file";
      } else if (tx.stagePath !== null && filename === path.dirname(tx.stagePath) && !tx.stageComplete) {
        role = "stage-directory";
      } else if (tx.saveId !== undefined && path.basename(path.dirname(filename)) === tx.saveId &&
                 path.basename(filename).startsWith("result.json.tmp-")) {
        role = "result-file";
      } else if (tx.resultPath !== null && filename === path.dirname(tx.resultPath)) {
        role = "result-directory";
      }
    }
    const fd = open(filename, ...args);
    if (role !== null) fdMap.set(fd, { role, filename, synced: false });
    return fd;
  };
  fs.fsyncSync = function (fd) {
    const result = sync(fd);
    const target = fdMap.get(fd);
    if (target !== undefined) target.synced = true;
    return result;
  };
  fs.closeSync = function (fd) {
    const result = close(fd);
    const target = fdMap.get(fd);
    fdMap.delete(fd);
    if (target === undefined || !target.synced) return result;
    const tx = current;
    if (target.role === "stage-file") tx.stageSynced = true;
    if (target.role === "stage-directory" && tx.stageSynced) {
      tx.stageComplete = true;
      const details = { saveId: tx.saveId, stagePath: tx.stagePath, fileFsync: true, directoryFsync: true };
      record({ kind: "m12_stage_complete", ...details });
      hold("staged", details, (gate) => path.dirname(gate.officialPath) === target.filename);
    }
    if (target.role === "result-file") tx.syncedResultTemp = target.filename;
    if (target.role === "result-directory" && tx.resultFileSynced) {
      tx.resultDurable = true;
      record({ kind: "m12_result_durable", resultPath: tx.resultPath, saveId: tx.saveId, fileFsync: true, directoryFsync: true });
    }
    return result;
  };
  fs.renameSync = function (from, to) {
    const result = rename(from, to);
    if (current !== null && from === current.syncedResultTemp && path.basename(to) === "result.json") {
      current.resultPath = to;
      current.resultFileSynced = true;
    }
    return result;
  };

  const spawnSync = childProcess.spawnSync;
  childProcess.spawnSync = function (command, args, ...rest) {
    if (command !== "/bin/sh" || args[2] !== "book-rename-swap" || args[3] !== helperPath) {
      return spawnSync(command, args, ...rest);
    }
    // 真实调用以 shell 核对工作目录身份，然后 exec 原生 helper，PID 不变。
    const [, , , , stagePath, officialPath, parentIdentity] = args;
    // 崩溃后的自动恢复发生在挂载期间，此时还没有写作端口请求。
    const details = { stagePath, officialPath, helperPath, method: current?.method ?? "mount", saveId: current?.saveId, cwd: rest[0].cwd, parentIdentity };
    record({ kind: "m12_swap_invoke", ...details });
    hold("before-swap", details, (gate) => gate.officialPath === officialPath);
    const result = spawnSync(command, args, ...rest);
    const outcome = { ...details, status: result.status, signal: result.signal, helperPid: result.pid, output: result.stdout };
    record({ kind: "m12_swap_complete", ...outcome });
    if (result.status === 0 && result.stdout === "swapped\n") hold("swapped", outcome, (gate) => gate.officialPath === officialPath);
    return result;
  };
  syncBuiltinESMExports();

  // 钩住真实转交的 utility 端 MessagePortMain，既不复制端口也不伪造结果。
  process.parentPort.prependListener("message", ({ data, ports }) => {
    if (data.type !== "open_existing" && data.type !== "create_new") return;
    const [port] = ports;
    const requests = new Map();
    port.prependListener("message", ({ data: frame }) => {
      if (frame.type !== "workspace_req" || !trackedMethods.has(frame.method)) return;
      const params = frame.params;
      const metadata = { reqId: frame.reqId, method: frame.method, saveId: params?.saveId,
        chapterId: params?.chapterId, editSeq: params?.editSeq, expectedFileHash: params?.expectedFileHash,
        recoverySaveId: params?.recoverySaveId, bookDir: data.bookDir };
      current = { ...metadata, stagePath: null, stageComplete: false, resultPath: null,
        officialPath: frame.method === "preserveDraft" ? path.join(data.bookDir, params.relPath) : null };
      requests.set(frame.reqId, current);
      record({ kind: "m12_port_request", ...metadata });
    });
    const postMessage = port.postMessage.bind(port);
    port.postMessage = (frame, ...rest) => {
      const tx = requests.get(frame.reqId);
      if (tx === undefined) return postMessage(frame, ...rest);
      const result = frame.result;
      const details = { reqId: frame.reqId, method: tx.method, type: frame.type,
        saveId: result?.saveId ?? tx.saveId, editSeq: result?.editSeq ?? tx.editSeq,
        chapterId: result?.chapterId ?? tx.chapterId, source: result?.source, ack: result?.ack,
        status: result?.status, reasonCode: result?.reasonCode, errorCode: frame.code,
        officialPath: result?.officialPath, targetHashHex: result?.targetHashHex, resultPath: tx.resultPath,
        ...(tx.method === "applyMaintenance" && result ? { files: result.files } : {}),
        resultDurable: tx.resultDurable === true };
      record({ kind: "m12_port_prepared", ...details });
      if (tx.method === "save" && details.status === "saved" && details.resultDurable && details.ack !== null) {
        hold("before-reply", details, (gate) => gate.officialPath === details.officialPath);
      }
      requests.delete(frame.reqId);
      current = null;
      const sent = postMessage(frame, ...rest);
      record({ kind: "m12_port_sent", method: tx.method, reqId: frame.reqId, saveId: details.saveId });
      return sent;
    };
  });
  record({ kind: "m12_save_probe_ready", helperPath });
}
