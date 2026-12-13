// 测试专用延迟控制：只扣住指定书目录的一次真实 open_existing 回执。
// 在 Main 与真实 utility 之间注入，不替换产品入口或修改产品的公开 IPC。
const fs = require("node:fs");
const path = require("node:path");

const controlDir = process.env.ZHIBI_TEST_SWITCH_TIMEOUT_CONTROL;
const targetBookDir = process.env.ZHIBI_TEST_SWITCH_TIMEOUT_BOOK;
if (!controlDir || !targetBookDir) {
  throw new Error("switch-timeout-gate: 缺少控制目录或目标书");
}

module.exports = function createSwitchTimeoutGate({ child, record }) {
  fs.mkdirSync(controlDir, { recursive: true });
  const armFile = path.join(controlDir, "hold.json");
  const releaseFile = path.join(controlDir, "release.json");
  const eventFile = path.join(controlDir, "events.ndjson");
  fs.writeFileSync(eventFile, "", "utf8");
  const messageListeners = [];
  let targetRequestId = null;
  let held = null;

  function observe(state, extra = {}) {
    const event = { kind: "switch_timeout_gate", state, ...extra };
    record(event);
    fs.appendFileSync(eventFile, `${JSON.stringify({ ts: Date.now(), ...event })}\n`, "utf8");
  }

  function readJsonIfPresent(file) {
    try {
      return JSON.parse(fs.readFileSync(file, "utf8"));
    } catch (error) {
      if (error.code === "ENOENT") return null;
      throw error;
    }
  }

  function dispatch(message, args) {
    for (const listener of messageListeners) listener(message, ...args);
  }

  const originalOn = child.on.bind(child);
  const originalPostMessage = child.postMessage.bind(child);
  child.on = (event, listener, ...rest) => {
    if (event !== "message") return originalOn(event, listener, ...rest);
    messageListeners.push(listener);
    return child;
  };
  originalOn("message", (message, ...args) => {
    if (
      held === null &&
      targetRequestId !== null &&
      message?.reqId === targetRequestId &&
      message.type === "open_book_prepared"
    ) {
      held = { message, args };
      observe("held", { reqId: message.reqId, bookDir: message.bookDir });
      return;
    }
    dispatch(message, args);
  });
  child.postMessage = (message, ...rest) => {
    const arm = readJsonIfPresent(armFile);
    if (targetRequestId === null && arm?.hold === true && message?.type === "open_existing" && message.bookDir === targetBookDir) {
      targetRequestId = message.reqId;
      observe("intercepted", { reqId: message.reqId, bookDir: message.bookDir });
    }
    return originalPostMessage(message, ...rest);
  };

  const releaseTimer = setInterval(() => {
    if (held === null) return;
    const release = readJsonIfPresent(releaseFile);
    if (release?.reqId !== held.message.reqId) return;
    observe("released", { reqId: held.message.reqId, bookDir: held.message.bookDir });
    const pending = held;
    held = null;
    clearInterval(releaseTimer);
    dispatch(pending.message, pending.args);
  }, 25);
  releaseTimer.unref();
  observe("installed", { pid: child.pid });
};
