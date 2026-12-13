import fs from "node:fs";
import { randomUUID } from "node:crypto";
import path from "node:path";
import { chapterBodyExpression, ensureLauncherPanelOpen, selectorFor, type DesktopHarness } from "./desktop-harness.js";
import type { WorkspacePortResponse } from "../../../../packages/zhibi-book/src/types.js";

const editorSelector = '[data-testid="chapter-body"] .cm-content';
const trackedMethods = ["read", "save", "createChapter", "recover", "preserveDraft", "readRecovery", "listRecoveries"];
export const epochNow = () => performance.timeOrigin + performance.now();

export async function installRendererObserver(app: DesktopHarness) {
  const network: Array<{ url: string; type: unknown; epochMs: number }> = [];
  app.onCdpEvent("Network.requestWillBeSent", (params) => {
    const { url } = params.request as { url: string };
    network.push({ url, type: params.type, epochMs: epochNow() });
  });
  await app.sendCdp("Network.enable");
  await app.evalJs(`(() => {
    const m12 = window.__m12 = { ports: [], sent: [], receipts: [], events: [], states: [], frame: null };
    const now = () => performance.timeOrigin + performance.now();
    const eventTime = (event) => performance.timeOrigin + event.timeStamp;
    const dataOf = frame => ({ reqId: frame.reqId, method: frame.method, saveId: frame.params?.saveId,
      editSeq: frame.params?.editSeq, recoverySaveId: frame.params?.recoverySaveId, epochMs: now() });
    window.addEventListener('message', event => {
      if (event.data?.type !== 'zhibi:workspace-port-transfer') return;
      const port = event.ports[0];
      m12.ports.push(port);
      const post = port.postMessage.bind(port);
      port.postMessage = (frame, ...rest) => {
        if (${JSON.stringify(trackedMethods)}.includes(frame.method)) m12.sent.push(dataOf(frame));
        return post(frame, ...rest);
      };
      port.addEventListener('message', ({ data }) => {
        const sent = m12.sent.findLast(entry => entry.reqId === data.reqId);
        if (!sent) return;
        const { result } = data;
        m12.receipts.push({
          ...sent, receivedEpochMs: now(), type: data.type, errorCode: data.code,
          saveId: result?.saveId ?? sent.saveId, editSeq: result?.editSeq ?? sent.editSeq,
          status: result?.status, ack: result?.ack, targetHashHex: result?.targetHashHex,
          source: result?.source, reasonCode: result?.reasonCode,
          chapterId: result?.id, checkoutToken: result?.checkoutToken, fileHashHex: result?.fileHashHex,
        });
      });
    }, true);
    for (const type of ['beforeinput', 'input', 'compositionstart', 'compositionupdate', 'compositionend', 'keydown', 'click']) {
      document.addEventListener(type, event => {
        if (!(event.target instanceof Element)) return;
        const editor = event.target.closest(${JSON.stringify(editorSelector)});
        const id = event.target.closest('[data-testid]')?.dataset.testid;
        if (!editor && id !== 'chapter-title-input' && id !== 'save-chapter' && type !== 'keydown') return;
        m12.events.push({ type, id, editor: Boolean(editor), trust: event.isTrusted,
          key: event.key, meta: event.metaKey, inputType: event.inputType, composing: event.isComposing,
          data: event.data, epochMs: eventTime(event) });
      }, true);
    }
    new MutationObserver(records => {
      for (const record of records) {
        if (record.target.dataset?.testid !== 'save-status') continue;
        m12.states.push({ before: record.oldValue, state: record.target.dataset.state, epochMs: now() });
      }
    }).observe(document.documentElement, { subtree: true, attributes: true, attributeFilter: ['data-state'], attributeOldValue: true });
  })()`);
  return network;
}

export async function clickWindow(app: DesktopHarness, testId: string, index = 0) {
  const selector = JSON.stringify(selectorFor(testId));
  const point = await app.waitFor(() => app.evalJs<{ x: number; y: number } | null>(`(() => {
    const target = document.querySelectorAll(${selector})[${index}];
    if (target?.disabled && target.dataset.testid === "studio-confirm-send" && document.querySelector("[data-testid=studio-blocked]")) {
      throw new Error("预览已明确阻止发送，请核对本次取材");
    }
    if (!target || target.disabled) return null;
    target.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    const r = target.getBoundingClientRect();
    const x = r.left + r.width / 2;
    const y = r.top + r.height / 2;
    return target.contains(document.elementFromPoint(x, y)) ? { x, y } : null;
  })()`), `实际点击 ${testId}`);
  await app.sendCdp("Input.dispatchMouseEvent", { ...point, type: "mousePressed", button: "left", clickCount: 1 });
  await app.sendCdp("Input.dispatchMouseEvent", { ...point, type: "mouseReleased", button: "left", clickCount: 1 });
}

export async function requestOpenBook(app: DesktopHarness, bookDir: string) {
  await ensureLauncherPanelOpen(app);
  await app.setInputValue("book-dir-input", bookDir);
  await clickWindow(app, "open-existing-btn");
}

export async function openBook(app: DesktopHarness, bookDir: string, chapterId = "ch_main") {
  await requestOpenBook(app, bookDir);
  await openChapter(app, chapterId);
}

export async function openChapter(app: DesktopHarness, chapterId: string) {
  if (await app.getTextByTestId("doc-id") !== chapterId) await clickWindow(app, `chapter-item-${chapterId}`);
  await app.waitFor(async () => await app.getTextByTestId("doc-id") === chapterId &&
    await app.evalJs<boolean>(`Boolean(document.querySelector(${JSON.stringify(editorSelector)}))`), `CM6 章节 ${chapterId}`);
}

export async function focusWritingWindow(app: DesktopHarness) {
  // 配置窗销毁、系统切窗可能紧接着抢走焦点。只在当前隔离窗口内重试一次，仍要求真实可见。
  let attempts = 0;
  let retryAt = 0;
  await app.waitFor(async () => {
    if (await app.evalJs<boolean>('document.visibilityState === "visible" && document.hasFocus()')) return true;
    if (attempts < 2 && Date.now() >= retryAt) {
      if (!app.controlDir) throw new Error("当前窗口没有隔离控制目录");
      windowCommand(app.controlDir, "focus");
      attempts++;
      retryAt = Date.now() + 2000;
    }
    return false;
  }, "写作窗口真实可见且获得焦点");
}

export async function waitForEditorFrames(app: DesktopHarness) {
  // 隐藏时 Chromium 会暂停 rAF。让驱动在等帧期间仍可复核焦点，不能阻塞在一次 CDP 求值里。
  await app.evalJs(`(() => {
    const marker = window.__m12.editorFrames = { ready: false };
    requestAnimationFrame(() => requestAnimationFrame(() => { marker.ready = true; }));
  })()`);
  await app.waitFor(async () => {
    await focusWritingWindow(app);
    return app.evalJs<boolean>("window.__m12.editorFrames.ready && document.hasFocus() && document.visibilityState === 'visible'");
  }, "前台编辑器完成两帧定位");
}

export async function placeCaret(app: DesktopHarness, where: "start" | "end" = "end") {
  await focusWritingWindow(app);
  await app.evalJs(`(() => {
    const content = document.querySelector(${JSON.stringify(editorSelector)});
    content.focus();
    const line = content.${where === "start" ? "firstElementChild" : "lastElementChild"};
    const range = document.createRange();
    range.selectNodeContents(line);
    range.collapse(${where === "start"});
    const selection = window.getSelection();
    selection.removeAllRanges();
    selection.addRange(range);
  })()`);
  await waitForEditorFrames(app);
}

export async function insertText(app: DesktopHarness, text: string) {
  await app.sendCdp("Input.insertText", { text });
}

export async function chord(app: DesktopHarness, key: string, shift = false) {
  const code = `Key${key.toUpperCase()}`;
  const args = { key: shift ? key.toUpperCase() : key, code, modifiers: shift ? 12 : 4, windowsVirtualKeyCode: code.charCodeAt(3) };
  await app.sendCdp("Input.dispatchKeyEvent", { ...args, type: "rawKeyDown" });
  await app.sendCdp("Input.dispatchKeyEvent", { ...args, type: "keyUp" });
}

export async function replaceTitle(app: DesktopHarness, title: string) {
  await clickWindow(app, "chapter-title-input");
  const selection = await app.evalJs<{ focused: boolean; readOnly: boolean; value: string }>(`(() => {
    const field = document.querySelector('[data-testid="chapter-title-input"]');
    const focused = document.activeElement === field;
    if (focused) field.select();
    return { focused, readOnly: field.readOnly, value: field.value };
  })()`);
  if (!selection.focused || selection.readOnly) throw new Error(`章题无法接收键盘输入：${JSON.stringify(selection)}`);
  if (title.length === 0) {
    const key = { key: "Backspace", code: "Backspace", windowsVirtualKeyCode: 8 };
    await app.sendCdp("Input.dispatchKeyEvent", { ...key, type: "rawKeyDown" });
    await app.sendCdp("Input.dispatchKeyEvent", { ...key, type: "keyUp" });
  } else {
    await insertText(app, title);
  }
  const actual = await app.evalJs<string>(`document.querySelector('[data-testid="chapter-title-input"]').value`);
  if (actual !== title) throw new Error(`标题输入与预期不同：${JSON.stringify({ actual, title, selection })}`);
}

export async function waitBody(app: DesktopHarness, body: string) {
  await app.waitFor(async () => await app.evalJs<string | null>(chapterBodyExpression) === body, "正文逐字匹配");
}

export async function readSaveState(app: DesktopHarness) {
  return app.evalJs<string | null>(`document.querySelector('[data-testid="save-status"]')?.dataset.state ?? null`);
}

export async function waitSaveState(app: DesktopHarness, state: string) {
  await app.waitFor(async () => await readSaveState(app) === state, `保存状态 ${state}`);
}

export async function requestOnPort<T>(app: DesktopHarness, method: string, params: unknown): Promise<T> {
  const reqId = `m12-observer-${randomUUID()}`;
  const frame = await app.evalJs<WorkspacePortResponse>(`new Promise((resolve, reject) => {
    const message = ${JSON.stringify({ type: "workspace_req", reqId, method, params })};
    const port = window.__m12.ports.at(-1);
    const timer = setTimeout(() => { port.removeEventListener('message', onResponse); reject(new Error('未收到 ' + message.method)); }, 5000);
    function onResponse({ data }) {
      if (data.reqId !== message.reqId) return;
      clearTimeout(timer);
      port.removeEventListener('message', onResponse);
      resolve(data);
    }
    port.addEventListener('message', onResponse);
    port.postMessage(message);
  })`);
  if (frame.type !== "workspace_ok") throw new Error(`真实端口 ${method} 拒绝：${JSON.stringify(frame)}`);
  return frame.result as T;
}

export function writeControl(controlDir: string, file: string, value: unknown) {
  const target = path.join(controlDir, file);
  const temp = `${target}.tmp`;
  fs.writeFileSync(temp, JSON.stringify(value), { flag: "wx" });
  fs.renameSync(temp, target);
}

export function windowCommand(controlDir: string, command: "close" | "quit" | "blur" | "focus") {
  writeControl(controlDir, "window-command.json", command);
}

export async function quitWritingWindow(app: DesktopHarness, controlDir: string) {
  // 页面操作已完成。先释放调试连接，退出由 Main 发起，用独立的进程和窗口事件验收。
  app.closeCdp();
  windowCommand(controlDir, "quit");
  await app.waitFor(() => {
    const { signalCode, exitCode } = app.child;
    if (signalCode !== null || exitCode !== null && exitCode !== 0) {
      throw new Error(`Electron 异常退出 ${exitCode}/${signalCode}`);
    }
    return exitCode === 0;
  }, "Electron 主进程正常退出");
}

export interface InputObservation {
  readonly type: string;
  readonly data?: string;
  readonly inputType?: string;
  readonly trust: boolean;
  readonly editor: boolean;
  readonly epochMs: number;
  readonly composing?: boolean;
  readonly id?: string;
  readonly key?: string;
  readonly meta?: boolean;
}

export interface ReceiptObservation {
  readonly reqId: string;
  readonly method: string;
  readonly saveId: string;
  readonly editSeq: number;
  readonly epochMs: number;
  readonly receivedEpochMs: number;
  readonly status?: string;
  readonly reasonCode?: string;
  readonly targetHashHex?: string;
  readonly type: string;
  readonly errorCode?: string;
  readonly chapterId?: string;
  readonly checkoutToken?: string | null;
  readonly fileHashHex?: string;
  readonly ack?: { readonly fileHashHex: string; readonly saveId: string; readonly editSeq: number };
}

export function inputEvents(app: DesktopHarness) {
  return app.evalJs<InputObservation[]>("window.__m12.events");
}

export function waitReceipt(app: DesktopHarness, match: (receipt: ReceiptObservation) => boolean, label: string) {
  return app.waitFor(async () => (await app.evalJs<ReceiptObservation[]>("window.__m12.receipts")).find(match), label);
}

interface DisplaySample {
  event: InputObservation;
  beforeInput?: InputObservation;
  firstMatchingFrameEpochMs: number;
  nextFrameEpochMs: number;
}

export async function measureInput(app: DesktopHarness, text: string, expected: string) {
  await app.evalJs(`(() => {
    if (!document.hasFocus() || document.visibilityState !== 'visible') throw new Error("输入前计时窗口失去焦点");
    if (${chapterBodyExpression} !== ${JSON.stringify(expected.slice(0, -text.length))}) {
      throw new Error("输入前正文已偏离上次核对的样本，停止计时");
    }
    const m12 = window.__m12;
    const since = m12.events.length;
    const deadline = performance.now() + 2000;
    m12.frame = null;
    const raf = () => {
      if (performance.now() >= deadline) return;
      const content = document.querySelector(${JSON.stringify(editorSelector)});
      const event = m12.events.slice(since).find(e => e.type === 'input' && e.editor && e.data === ${JSON.stringify(text)});
      const beforeInput = m12.events.slice(since).find(e => e.type === 'beforeinput' && e.editor);
      if (!event || document.visibilityState !== 'visible' || content.checkVisibility() === false ||
          ${chapterBodyExpression} !== ${JSON.stringify(expected)}) { requestAnimationFrame(raf); return; }
      const firstMatchingFrameEpochMs = performance.timeOrigin + performance.now();
      requestAnimationFrame(() => {
        m12.frame = { event, beforeInput, firstMatchingFrameEpochMs, nextFrameEpochMs: performance.timeOrigin + performance.now() };
      });
    };
    requestAnimationFrame(raf);
  })()`);
  const cdpSentEpochMs = epochNow();
  await insertText(app, text);
  const sample = await app.waitFor(() => app.evalJs<DisplaySample | null>(`(() => {
    if (!document.hasFocus() || document.visibilityState !== 'visible') throw new Error("输入采样期间窗口失去焦点");
    return window.__m12.frame;
  })()`), "输入已在可见窗口进入渲染帧", 4000);
  return { ...sample, cdpSentEpochMs, cdpObserverEpochMs: epochNow() };
}
