import fs from "node:fs";
import { randomUUID } from "node:crypto";
import path from "node:path";
import { chapterBodyExpression, ensureLauncherPanelOpen, selectorFor, type DesktopHarness } from "./desktop-harness.js";
import type { WorkspacePortResponse } from "../../../../packages/zhibi-book/src/types.js";

const editorSelector = '[data-testid="chapter-body"] .cm-content';
const trackedMethods = ["read", "save", "createChapter", "recover", "preserveDraft", "readRecovery", "listRecoveries"];
const diagnosticDirs = new WeakMap<DesktopHarness, string>();
const diagnosedErrors = new WeakSet<Error>();
export const epochNow = () => performance.timeOrigin + performance.now();
export const registerDiagnosticDir = (app: DesktopHarness, phaseDir: string) => diagnosticDirs.set(app, phaseDir);

export async function installRendererObserver(app: DesktopHarness) {
  const network: Array<{ url: string; type: unknown; epochMs: number }> = [];
  app.onCdpEvent("Network.requestWillBeSent", (params) => {
    const { url } = params.request as { url: string };
    network.push({ url, type: params.type, epochMs: epochNow() });
  });
  await app.sendCdp("Network.enable");
  await app.evalJs(`(() => {
    const m12 = window.__m12 = { ports: [], sent: [], receipts: [], events: [], states: [], focus: [], frame: null };
    const now = () => performance.timeOrigin + performance.now();
    const eventTime = (event) => performance.timeOrigin + event.timeStamp;
    const activeTestId = () => {
      const el = document.activeElement;
      if (!(el instanceof Element)) return null;
      return el.matches(${JSON.stringify(editorSelector)}) ? 'chapter-body.cm-content' : (el.closest('[data-testid]')?.dataset.testid ?? el.tagName.toLowerCase());
    };
    const recordFocus = (event) => m12.focus.push({
      event, hasFocus: document.hasFocus(), visibilityState: document.visibilityState,
      activeTestId: activeTestId(), width: innerWidth, height: innerHeight, epochMs: now(),
    });
    recordFocus('observer_init');
    window.addEventListener('focus', () => recordFocus('window_focus'), true);
    window.addEventListener('blur', () => recordFocus('window_blur'), true);
    document.addEventListener('visibilitychange', () => recordFocus('visibilitychange'), true);
    // 仅白名单归类键盘编辑键与输入事件类别，严禁记录普通字符、敏感按键或输入法组合内容。
    const editKindOf = (type, event) => {
      if (type === 'keydown') {
        const k = event.key, code = event.code, low = typeof k === 'string' ? k.toLowerCase() : '', cmd = Boolean(event.metaKey || event.ctrlKey);
        if (k === 'Backspace' || code === 'Backspace') return 'Backspace';
        if (k === 'Delete' || code === 'Delete') return 'Delete';
        if (k === 'Enter' || code === 'Enter' || code === 'NumpadEnter') return 'Enter';
        if (event.ctrlKey && !event.metaKey && !event.altKey && (low === 'h' || low === 'd')) return low === 'h' ? 'ctrl-backspace' : 'ctrl-delete';
        if (cmd && low === 'z') return event.shiftKey ? 'redo-shortcut' : 'undo-shortcut';
        if (cmd && !event.shiftKey && low === 'y') return 'redo-shortcut';
        if (cmd && !event.shiftKey && (low === 's' || low === 'x' || low === 'v')) return low === 's' ? 'save-shortcut' : low === 'x' ? 'cut-shortcut' : 'paste-shortcut';
        return undefined;
      }
      if (type === 'beforeinput' || type === 'input') {
        return typeof event.inputType === 'string' && /^(?:delete|insert|history)[A-Za-z]{0,32}$/.test(event.inputType) ? event.inputType : undefined;
      }
      return type.startsWith('composition') ? type : undefined;
    };
    const dataOf = frame => ({
      reqId: frame.reqId, method: frame.method, chapterId: frame.params?.chapterId,
      saveId: frame.params?.saveId, editSessionId: frame.params?.editSessionId,
      editSeq: frame.params?.editSeq, expectedFileHash: frame.params?.expectedFileHash,
      recoverySaveId: frame.params?.recoverySaveId, epochMs: now(),
    });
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
          chapterId: result?.chapterId ?? result?.id ?? sent.chapterId,
          saveId: result?.saveId ?? sent.saveId, editSessionId: result?.editSessionId ?? sent.editSessionId,
          editSeq: result?.editSeq ?? sent.editSeq, expectedFileHash: result?.expectedFileHash ?? sent.expectedFileHash,
          status: result?.status, ack: result?.ack, targetHashHex: result?.targetHashHex,
          source: result?.source, reasonCode: result?.reasonCode,
          checkoutToken: result?.checkoutToken, fileHashHex: result?.fileHashHex,
        });
      });
    }, true);
    for (const type of ['beforeinput', 'input', 'compositionstart', 'compositionupdate', 'compositionend', 'keydown', 'click']) {
      document.addEventListener(type, event => {
        if (!(event.target instanceof Element)) return;
        const editor = event.target.closest(${JSON.stringify(editorSelector)});
        const id = event.target.closest('[data-testid]')?.dataset.testid;
        if (!editor && id !== 'chapter-title-input' && id !== 'save-chapter' && type !== 'keydown') return;
        const isPassword = event.target instanceof HTMLInputElement && event.target.type === 'password';
        m12.events.push({ type, id, editor: Boolean(editor), trust: event.isTrusted,
          key: event.key, meta: event.metaKey, inputType: event.inputType, composing: event.isComposing,
          data: event.data, editKind: isPassword ? undefined : editKindOf(type, event),
          activeTestId: activeTestId(), epochMs: eventTime(event) });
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
  if (testId === "studio-open-draft" || testId === "studio-launcher-matrix") {
    const menu = await app.waitFor(() => app.evalJs<string | null>(`
      document.querySelector(${JSON.stringify(selectorFor(testId))}) ? "direct" :
        document.querySelector('[data-testid=studio-draft-menu-toggle]') ? "menu" : null
    `), "起草入口或下拉菜单就绪");
    if (menu === "menu") await clickWindow(app, "studio-draft-menu-toggle");
  }
  const selector = JSON.stringify(selectorFor(testId));
  const point = await app.waitFor(() => app.evalJs<{ x: number; y: number } | null>(`(async () => {
    const target = document.querySelectorAll(${selector})[${index}];
    if (target?.disabled && target.dataset.testid === "studio-confirm-send" && document.querySelector("[data-testid=studio-blocked]")) {
      throw new Error("预览已明确阻止发送，请核对本次取材");
    }
    if (!target || target.disabled) return null;
    target.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    // 等候工作台滚动定位后再取坐标，避免把指令框的点击送到刚移入原位置的按钮上。
    if (target.dataset.testid?.startsWith("studio-") || target.dataset.testid?.startsWith("impact-")) {
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      if (!target.isConnected || target.disabled) return null;
    }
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

function requestNativeFocus(app: DesktopHarness, command: "focus" | "recover-focus" = "focus") {
  if (!app.controlDir) throw new Error("当前窗口没有隔离控制目录");
  windowCommand(app.controlDir, command);
}

export async function syncWindowFocus(app: DesktopHarness) {
  requestNativeFocus(app);
  await app.sendCdp("Page.bringToFront");
}

export async function focusWritingWindow(
  app: DesktopHarness,
  options: {
    readonly label?: string;
    readonly viewport?: { readonly width: number; readonly height: number };
    readonly frame?: readonly [number, number];
    readonly requestOnLaunch?: boolean;
  } = {},
) {
  // 配置窗销毁、改尺寸或系统切窗可能紧接着抢走焦点。在原等待内同步真实焦点，仍要求真实可见与焦点。
  const label = options.label ?? "写作窗口真实可见且获得焦点";
  const viewport = options.viewport;
  const allowLaunchRecovery = viewport !== undefined && !options.requestOnLaunch;
  let attempts = 0;
  let recovered = false;
  let retryAt = 0;
  try {
    // 启动验收后还要用 window.hide() 检查失焦。CDP 置前会干扰该页后续的可见性观测。
    if (options.requestOnLaunch) {
      requestNativeFocus(app);
      attempts++;
      retryAt = Date.now() + 1000;
    }
    await app.waitFor(async () => {
      if (options.requestOnLaunch && !app.readMainTripwire().some((row) =>
        row.kind === "m12_window_command" && row.command === "focus")) return false;
      const state = await app.evalJs<{ visible: boolean; hasFocus: boolean; width: number; height: number; noBook: boolean }>(
        `({
          visible: document.visibilityState === "visible",
          hasFocus: document.hasFocus(),
          width: innerWidth,
          height: innerHeight,
          noBook: !document.querySelector('[data-testid="mounted-workspace-view"], [data-testid="directory-diagnostic-view"], [data-testid="chapter-body"]')
            && window.__m12?.ports?.length === 0,
        })`,
      );
      if (state.visible && state.hasFocus && (viewport === undefined || (state.width === viewport.width && state.height === viewport.height))) {
        return true;
      }
      if ((!state.visible || !state.hasFocus) && attempts < 4 && Date.now() >= retryAt) {
        if (options.requestOnLaunch) {
          requestNativeFocus(app);
        } else if (allowLaunchRecovery && state.noBook && attempts === 1 && !recovered) {
          // 初始无书阶段首次同步焦点后仍失焦，仅用一次真实 hide→show 恢复，避免反复同态 focus 空转。
          requestNativeFocus(app, "recover-focus");
          recovered = true;
        } else {
          await syncWindowFocus(app);
        }
        attempts++;
        retryAt = Date.now() + 1000;
      }
      return false;
    }, label);
  } catch (error) {
    throw await failWithDiagnostics(app, "focusWritingWindow", error, {
      attempts,
      ...(recovered ? { recoveredFocus: true } : {}),
      ...(viewport ? { expectedViewport: viewport } : {}),
      ...(options.frame ? { expectedFrame: options.frame } : {}),
    });
  }
}

export async function waitForEditorFrames(app: DesktopHarness) {
  // 隐藏时 Chromium 会暂停 rAF。在单次等待内复核焦点与两帧完成，避免嵌套叠加超时。
  await app.evalJs(`(() => {
    const marker = window.__m12.editorFrames = { ready: false };
    requestAnimationFrame(() => requestAnimationFrame(() => { marker.ready = true; }));
  })()`);
  let attempts = 0;
  let retryAt = 0;
  try {
    await app.waitFor(async () => {
      const state = await app.evalJs<{ ready: boolean; visible: boolean; hasFocus: boolean }>(
        `({ ready: Boolean(window.__m12.editorFrames.ready), visible: document.visibilityState === "visible", hasFocus: document.hasFocus() })`,
      );
      if (state.ready && state.visible && state.hasFocus) return true;
      if ((!state.visible || !state.hasFocus) && attempts < 4 && Date.now() >= retryAt) {
        await syncWindowFocus(app);
        attempts++;
        retryAt = Date.now() + 1000;
      }
      return false;
    }, "前台编辑器完成两帧定位");
  } catch (error) {
    throw await failWithDiagnostics(app, "waitForEditorFrames", error, { attempts });
  }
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
  try {
    await app.waitFor(async () => await readSaveState(app) === state, `保存状态 ${state}`);
  } catch (error) {
    throw await failWithDiagnostics(app, "waitSaveState", error, { expectedState: state });
  }
}

/** 失败时按需从已有 window.__m12 与 studioTrace 提取严格脱敏摘要，严禁输出正文、原字符、敏感路径或原始异常文本。 */
export async function failWithDiagnostics(
  app: DesktopHarness,
  source: string,
  error: unknown,
  context: Record<string, unknown> = {},
): Promise<Error> {
  const base = error instanceof Error ? error : new Error(String(error));
  if (diagnosedErrors.has(base) && Object.keys(context).length === 0) return base;
  let renderer: Record<string, unknown> = { rendererUnavailable: true };
  if (app.child.exitCode === null && app.child.signalCode === null) {
    renderer = await app.evalJs<Record<string, unknown>>(`(() => {
      const m12 = window.__m12, st = window.studioTrace;
      const methods = new Set(['save', 'createChapter']);
      const active = document.activeElement;
      const activeTestId = !(active instanceof Element) ? null
        : active.matches(${JSON.stringify(editorSelector)}) ? 'chapter-body.cm-content'
        : (active.closest('[data-testid]')?.dataset.testid ?? active.tagName.toLowerCase());
      return {
        window: {
          hasFocus: document.hasFocus(), visibilityState: document.visibilityState, activeTestId,
          saveState: document.querySelector('[data-testid="save-status"]')?.dataset.state ?? null,
          docId: document.querySelector('[data-testid="doc-id"]')?.textContent ?? null,
          width: innerWidth, height: innerHeight, epochMs: performance.timeOrigin + performance.now(),
        },
        requests: (m12?.sent ?? []).filter(r => methods.has(r.method)).slice(-10).map(r => ({
          reqId: r.reqId, method: r.method, chapterId: r.chapterId ?? null, saveId: r.saveId ?? null,
          editSessionId: r.editSessionId ?? null, editSeq: r.editSeq ?? null,
          expectedFileHash: r.expectedFileHash ?? null, epochMs: r.epochMs,
        })),
        receipts: (m12?.receipts ?? []).filter(r => methods.has(r.method)).slice(-10).map(r => ({
          reqId: r.reqId, method: r.method, chapterId: r.chapterId ?? null, saveId: r.saveId ?? null,
          editSessionId: r.editSessionId ?? null, editSeq: r.editSeq ?? null,
          expectedFileHash: r.expectedFileHash ?? null, targetHashHex: r.targetHashHex ?? r.fileHashHex ?? null,
          status: r.status ?? null, ack: r.ack ?? null, type: r.type, errorCode: r.errorCode ?? null,
          epochMs: r.epochMs, receivedEpochMs: r.receivedEpochMs,
        })),
        saves: (st?.saves ?? []).slice(-10).map(s => ({
          chapterId: s.chapterId, saveId: s.saveId, editSessionId: s.editSessionId ?? null,
          editSeq: s.editSeq, expectedFileHash: s.expectedFileHash, targetHashHex: s.targetHashHex,
          status: s.status, reasonCode: s.reasonCode, ack: s.ack,
        })),
        editEvents: (m12?.events ?? []).filter(e => e.editKind !== undefined).slice(-15).map(e => ({
          type: e.type, editKind: e.editKind,
          ...(e.type === 'beforeinput' || e.type === 'input' ? { inputType: e.editKind } : {}),
          composing: Boolean(e.composing), trust: Boolean(e.trust),
          editor: Boolean(e.editor), activeTestId: e.activeTestId ?? null, epochMs: e.epochMs,
        })),
        focus: (m12?.focus ?? []).slice(-12),
        states: (m12?.states ?? []).slice(-12),
      };
    })()`).catch(() => ({ rendererUnavailable: true }));
  }
  const mainKinds = new Set(["m12_window_focus", "m12_window_blur", "m12_window_command", "m12_window_focus_recover", "studio_window_size"]);
  const mainEvents = app.readMainTripwire().filter((row) => mainKinds.has(row.kind)).slice(-12).map((row) => ({
    kind: row.kind, ts: row.ts ?? null, command: row.command ?? null, frame: row.frame ?? null, content: row.content ?? null,
  }));
  const diag = { capturedAt: new Date().toISOString(), source, context, ...renderer, mainEvents };
  const phaseDir = diagnosticDirs.get(app);
  if (phaseDir !== undefined && fs.existsSync(phaseDir)) {
    const file = path.join(phaseDir, "save-diagnostics.json");
    const prior = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, "utf8")) as Record<string, unknown> : null;
    const previousRecords = prior === null
      ? []
      : [...(Array.isArray(prior.previousRecords) ? prior.previousRecords : []), { ...prior, previousRecords: undefined }];
    const payload = previousRecords.length > 0 ? { ...diag, previousRecords } : diag;
    fs.writeFileSync(file, JSON.stringify(payload, null, 2), "utf8");
  }
  const note = diagnosedErrors.has(base)
    ? `\n[${source} 补充脱敏上下文] ${JSON.stringify(context)}`
    : `\n[脱敏诊断摘要] ${JSON.stringify(diag)}`;
  const wrapped = new Error(`${base.message}${note}`, { cause: base });
  diagnosedErrors.add(wrapped);
  return wrapped;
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

export function windowCommand(controlDir: string, command: "close" | "quit" | "blur" | "focus" | "recover-focus") {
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
  readonly editKind?: string;
  readonly activeTestId?: string | null;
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
  readonly editSessionId?: string;
  readonly editSeq: number;
  readonly expectedFileHash?: string;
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
