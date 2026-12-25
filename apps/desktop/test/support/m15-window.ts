import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { expect } from "vitest";
import { inspectBookDirectory, type BookCreateChapterResult, type BookSaveResult } from "@zhibi/book";
import type { CandidateRef, StudioTopic } from "../../src/shared/studio-contract.js";
import { chapterBodyExpression, desktopEvidence, desktopRoot, launchDesktopWindow, repoRoot, selectorFor, type DesktopHarness } from "./desktop-harness.js";
import {
  clickWindow,
  failWithDiagnostics,
  focusWritingWindow,
  insertText,
  installRendererObserver,
  quitWritingWindow,
  registerDiagnosticDir,
  syncWindowFocus,
  waitBody,
  waitForEditorFrames,
  waitSaveState,
  writeControl,
} from "./m12-window.js";
import { testProfiles } from "./m15-provider.mjs";

const sha = (bytes: Buffer | string) => createHash("sha256").update(bytes).digest("hex");
export const viewports = [{ width: 1380, height: 880 }, { width: 1000, height: 660 }];
export const chapter = (title: string, text: string) => `${JSON.stringify({ kind: "chapter", title })}\n${text}\n[[章末]]`;
export const writeEvidence = (dir: string, name: string, value: unknown) =>
  fs.writeFileSync(path.join(dir, name), JSON.stringify(value, null, 2), { flag: "wx" });

export function studioSample(name: string, viewport: { width: number; height: number }) {
  // 与正式书同卷，但不继承仓库 Git 检出或作者的 userData。
  const scratch = fs.mkdtempSync(path.join(path.dirname(repoRoot), `zhibi-${name}-${viewport.width}-`));
  const evidence = path.join(desktopEvidence("m1-4-m1-5/repair16"), path.basename(scratch));
  fs.mkdirSync(evidence, { recursive: true });
  const build = Object.fromEntries(["main/index.js", "utility/engine-entry.js", "utility/search-worker.js", "native/rename-swap",
    "renderer/index.html", "renderer/app.js", "renderer/app.css", "preload/index.cjs", "preload/profile.cjs",
    "profile/index.html", "profile/app.js", "profile/app.css"].map((file) => [file, sha(fs.readFileSync(path.join(desktopRoot, "dist", file)))]));
  writeEvidence(evidence, "build.json", { build, viewport, provider: "controlled-https-request", storage: "synthetic" });
  return { scratch, evidence, viewport, book: path.join(scratch, "book"), userDataDir: path.join(scratch, "userData") };
}

export function writeChapters(book: string, chapters: Array<{ id: string; order: number; title: string; body: string; header?: string }>, bookTitle = "江岸夜话") {
  fs.mkdirSync(path.join(book, "manuscript/v_river"), { recursive: true });
  fs.mkdirSync(path.join(book, "codex"));
  fs.writeFileSync(path.join(book, "outline.yaml"), ["format: zhibi-book", "formatVersion: 1", "id: book_studio",
    `title: ${JSON.stringify(bookTitle)}`, "volumes:", "  - {id: v_river, title: 江岸}", "foreshadows: []", ""].join("\n"), { flag: "wx" });
  for (const { id, order, title, body, header = "" } of chapters) {
    fs.writeFileSync(path.join(book, "manuscript/v_river", `${id}.md`),
      `---\nid: ${id}\norder: ${order}\ntitle: ${title}\n${header}---\n${body}`, { flag: "wx" });
  }
}

type Sample = ReturnType<typeof studioSample>;
export interface StudioSession extends Sample {
  app: DesktopHarness;
  phaseDir: string;
  controlDir: string;
  requests: number;
}

export function authorFiles(book: string) {
  const files = fs.readdirSync(book, { recursive: true, encoding: "utf8" }).filter((rel) =>
    !rel.startsWith(".zhibi/") && fs.statSync(path.join(book, rel)).isFile());
  return Object.fromEntries(files.map((file) => {
    const bytes = fs.readFileSync(path.join(book, file));
    for (const { syntheticKey } of testProfiles) expect(bytes.includes(syntheticKey)).toBe(false);
    return [file, sha(bytes)];
  }));
}

export function archiveStudio(sample: Sample) {
  const inspected = inspectBookDirectory(sample.book);
  if (inspected.kind !== "v1") throw new Error("无法归档未识别的测试样书。");
  const { realBookRoot, book: { id: bookId } } = inspected;
  const sourceKey = sha(JSON.stringify([realBookRoot, bookId]));
  // 按已打开样书的身份只取该书的工作台账本；不遍历 userData、档案、恢复区或派生目录。
  const relative = path.join("studio", sourceKey, "workspace.json");
  const bytes = fs.readFileSync(path.join(sample.userDataDir, relative));
  for (const { syntheticKey } of testProfiles) expect(bytes.includes(syntheticKey)).toBe(false);
  const state = JSON.parse(bytes.toString("utf8")) as { topics: StudioTopic[] };
  const saveIds = state.topics.flatMap((topic) => topic.adoptions.map((item) => item.saveId));
  const offline = path.join(sample.evidence, "offline");
  const ledger = path.join("userData", relative);
  fs.mkdirSync(path.dirname(path.join(offline, ledger)), { recursive: true });
  fs.writeFileSync(path.join(offline, ledger), bytes, { flag: "wx" });
  expect(fs.readFileSync(path.join(offline, ledger))).toEqual(bytes);
  const book = path.join(offline, "book");
  const files = authorFiles(sample.book);
  for (const file of Object.keys(files)) {
    expect(file).toMatch(/^(?:outline\.yaml|styles\.yaml|manuscript\/[^/]+\/[^/]+\.md|codex\/[^/]+\.yaml)$/u);
    const dest = path.join(book, file);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.copyFileSync(path.join(sample.book, file), dest, fs.constants.COPYFILE_EXCL);
  }
  expect(authorFiles(book)).toEqual(files);
  writeEvidence(sample.evidence, "offline-manifest.json", { bookId, realBookRoot, sourceKey, ledger, ledgerSha256: sha(bytes), files, saveIds });
  return { bookId, realBookRoot, saveIds };
}

export function topics(session: StudioSession): StudioTopic[] {
  const root = path.join(session.userDataDir, "studio");
  if (!fs.existsSync(root)) return [];
  return fs.readdirSync(root, { recursive: true, encoding: "utf8" }).filter((file) => path.basename(file) === "workspace.json")
    .flatMap((file) => JSON.parse(fs.readFileSync(path.join(root, file), "utf8")).topics);
}

export async function studioWindow<T>(sample: Sample, phase: string, steps: (session: StudioSession) => Promise<T>) {
  const phaseDir = path.join(sample.evidence, phase);
  const controlDir = path.join(sample.scratch, `${phase}-control`);
  const homeDir = path.join(sample.scratch, "home");
  for (const dir of [phaseDir, controlDir, homeDir]) fs.mkdirSync(dir, { recursive: true });
  const app = await launchDesktopWindow({ evidenceDir: phaseDir, userDataDir: sample.userDataDir,
    observationFile: path.join(phaseDir, "observation.ndjson"), dialogQueueFile: path.join(controlDir, "dialogs.json"),
    m12: { controlDir, homeDir, controlledStudio: true } });
  const session = { ...sample, app, phaseDir, controlDir, requests: 0 };
  registerDiagnosticDir(app, phaseDir);
  try {
    const network = await installRendererObserver(app);
    await app.evalJs(`(() => {
      window.studioTrace = { saves: [], created: [], facts: [], stream: [], views: [], mounts: [], late: [] };
      window.addEventListener('message', event => {
        if (event.data?.type !== 'zhibi:workspace-port-transfer') return;
        const trace = window.studioTrace;
        const mountId = event.data.payload.mountId;
        trace.mounts.push(mountId);
        event.ports[0].addEventListener('message', ({data}) => {
          if (data.type === 'studio_event' && data.mountId !== trace.mounts.at(-1)) trace.late.push(data.runId);
          if (data.type === 'workspace_ok' && data.result?.kind === 'save_result') trace.saves.push(data.result);
          if (data.type === 'workspace_ok' && data.result?.kind === 'create_result') trace.created.push(data.result);
          if (data.type === 'workspace_ok' && data.result?.kind === 'save_fact_result') trace.facts.push(data.result);
          if (data.type === 'studio_event') trace.stream.push(data);
          if (data.type === 'studio_ok' && data.result?.runId) trace.stream.push({event: 'accepted', mountId, runId: data.result.runId});
        });
      }, true);
    })()`);
    await app.sendCdp("Page.bringToFront");
    // 原视口回归之外，另跑带标题栏的真实外框尺寸，检查较矮的正文可用区域。
    const native = process.env.ZHIBI_TEST_NATIVE_WINDOW === "1";
    let content = sample.viewport;
    if (native) {
      writeControl(controlDir, "window-command.json", { kind: "size", ...sample.viewport });
      const size = await app.waitFor(() => app.readMainTripwire().find((row) => row.kind === "studio_window_size"), "Main 回读原生窗口尺寸");
      expect(size.frame).toEqual([sample.viewport.width, sample.viewport.height]);
      const [width, height] = size.content as [number, number];
      content = { width, height };
      // 合并等待原生窗口尺寸与真实焦点生效，避免改尺寸后失焦导致被动空等。
      await focusWritingWindow(app, { label: "原生窗口尺寸和焦点生效", viewport: content, frame: size.frame as [number, number] });
    } else {
      await app.sendCdp("Emulation.setDeviceMetricsOverride", { ...sample.viewport, mobile: false, deviceScaleFactor: 1 });
      await focusWritingWindow(app, { label: "写作窗口视口和焦点生效", viewport: content });
    }
    expect(await app.evalJs(`({width: innerWidth, height: innerHeight, require: typeof require,
      node: typeof process, profile: typeof window.zhibiProfile})`)).toEqual({ ...content,
      require: "undefined", node: "undefined", profile: "undefined" });
    expect(app.readMainTripwire().some((event) => event.kind === "synthetic_storage_installed")).toBe(true);
    const outcome = await steps(session);
    const trace = await app.evalJs<{ mounts: string[]; late: string[];
      stream: Array<{ event: string; phase?: string; runId: string; topicId: string; mountId: string }> }>("window.studioTrace");
    writeEvidence(phaseDir, "port.json", trace);
    expect(trace.late).toEqual([]);
    for (const runId of new Set(trace.stream.map((event) => event.runId))) {
      const frames = trace.stream.filter((event) => event.runId === runId);
      expect(frames[0]!.event).toBe("accepted");
      expect(frames.every((event) => event.mountId === frames[0]!.mountId)).toBe(true);
      const terminals = frames.filter((event) => event.event === "terminal");
      if (terminals.length === 0 && frames[0]!.mountId !== trace.mounts.at(-1)) {
        // 切书时原端口先撤销，撤销后的终态只能从原书持久记录核对。
        const ended = topics(session).flatMap((topic) => topic.runs).find((run) => run.id === runId);
        expect(ended).toMatchObject({ state: "cancelled", result: null });
        continue;
      }
      expect(terminals).toHaveLength(1);
      const terminal = frames.at(-1)!;
      expect(terminal.event).toBe("terminal");
      expect(frames.slice(1).every((event) => event.mountId === terminal.mountId && event.topicId === terminal.topicId)).toBe(true);
    }
    await quitWritingWindow(app, controlDir);
    const main = app.readMainTripwire();
    expect(main).toContainEqual(expect.objectContaining({ kind: "m12_quit", code: 0 }));
    const utility = app.readUtilityTripwire();
    const transport = utility.filter((row) => row.kind === "studio_wire");
    const screen = main.filter((row) => row.kind === "studio_system_state" || row.kind === "studio_screen_event");
    writeEvidence(phaseDir, "runtime.json", { pid: app.child.pid, exitCode: app.child.exitCode,
      viewportDriver: native ? "Electron BrowserWindow" : "Electron CDP", content, screen,
      requests: transport.length, authorFiles: authorFiles(sample.book) });
    expect(screen.some((event) => event.kind === "studio_system_state")).toBe(true);
    expect(screen.filter((event) => event.idleState === "locked" || event.change === "lock-screen")).toEqual([]);
    expect(utility.some((row) => row.kind === "studio_transport_ready")).toBe(true);
    expect([...main, ...utility].filter((row) => row.kind === "m12_network" || row.kind === "studio_rejected_wire")).toEqual([]);
    expect(network.filter((row) => /^(ws|http)s?:/u.test(row.url))).toEqual([]);
    expect(transport).toHaveLength(session.requests);
    const replies = utility.filter((row) => row.kind === "studio_response_bound");
    const phases = trace.stream.filter((entry) => entry.event === "phase" && entry.phase === "streaming");
    expect(phases).toHaveLength(transport.length);
    const stored = topics(session);
    const rounds = transport.map(({ seq, sha256, profileId }, index) => {
      const { mountId, topicId, runId } = phases[index]!;
      const run = stored.find((topic) => topic.id === topicId)!.runs.find((entry) => entry.id === runId)!;
      expect(run.task.profileId).toBe(profileId);
      expect(replies.filter((reply) => reply.seq === seq)).toMatchObject([{ requestSha256: sha256 }]);
      return { seq, sha256, profileId, mountId, topicId, runId, taskId: run.task.id, decisions: run.task.decisions,
        result: run.result, opinionIds: run.opinionIds, state: run.state };
    });
    writeEvidence(phaseDir, "wire-runs.json", rounds);
    return outcome;
  } finally {
    await app.close();
  }
}

export async function screenshot(app: DesktopHarness, name: string) {
  await focusWritingWindow(app);
  const size = await app.evalJs<{ width: number; height: number; scrollWidth: number }>(`(() => {
    const view = { name: ${JSON.stringify(name)}, visibility: document.visibilityState, focus: document.hasFocus(),
      width: innerWidth, height: innerHeight, scrollWidth: document.documentElement.scrollWidth };
    window.studioTrace.views.push(view);
    return view;
  })()`);
  expect(size.scrollWidth).toBeLessThanOrEqual(size.width);
  expect(size, name).toMatchObject({ visibility: "visible", focus: true });
  await app.captureScreenshot(`${name}.png`);
}

/** 单独连接受信页面填写表单，不向写作页面传递模拟密钥，也不对档案窗口截图。 */
export async function configureProfiles(app: DesktopHarness, returnOnLast = false) {
  const profilePage = await app.connectPage("/profile/index.html");
  try {
    await profilePage.waitFor(() => profilePage.evalJs<boolean>(`Boolean(document.querySelector('#profile-save'))`), "独立受信配置窗口");
    expect(await profilePage.evalJs(`typeof window.zhibiShell`)).toBe("undefined");
    const closedCount = () => app.readMainTripwire().filter((row) => row.kind === "m12_window_closed").length;
    const before = closedCount();
    for (const profile of testProfiles) {
      const closeAfterSave = returnOnLast && testProfiles.at(-1) === profile;
      await profilePage.evalJs(`(() => {
        const form = document.getElementById('profile-form');
        const field = (name, value) => {
          const element = form.querySelector('#profile-' + name);
          element.value = value;
          element.dispatchEvent(new Event(name === 'kind' ? 'change' : 'input', {bubbles: true}));
        };
        field('kind', 'compatible');
        field('endpoint', ${JSON.stringify(profile.endpoint)});
        field('model', ${JSON.stringify(profile.model)});
        field('key', ${JSON.stringify(profile.syntheticKey)});
        form.querySelector('${closeAfterSave ? "#profile-return" : "#profile-save"}').click();
        if (form.querySelector('#profile-key').value !== '') throw new Error('提交后未清空输入框');
      })()`).catch((error: unknown) => {
        // 保存并返回也可能早于 CDP 回包销毁窗口。下方独立核对 Main 关闭、两份档案和两次加密。
        if (!closeAfterSave || !(error instanceof Error) || error.message !== "CDP Runtime.evaluate: 窗口连接已关闭") throw error;
      });
      if (closeAfterSave) break;
      await profilePage.waitFor(() => profilePage.evalJs<boolean>(`document.querySelector('#profile-status').dataset.tone === 'success'
        && document.querySelector('#profile-key').value === ''`), "档案保存且已清空凭据");
    }
    try {
      if (!returnOnLast) await profilePage.evalJs(`document.querySelector('#profile-close').click()`);
    } catch (error) {
      // 设置窗口销毁快于 CDP 回包时，改由仍存活的 Main 探针确认本次关闭。
      if (!(error instanceof Error) || error.message !== "CDP Runtime.evaluate: 窗口连接已关闭") throw error;
    }
    await app.waitFor(() => closedCount() === before + 1, "Main 确认受信设置窗口关闭");
  } finally {
    profilePage.closeCdp();
  }
  await app.sendCdp("Page.bringToFront");
  await focusWritingWindow(app);
  const state = await app.evalJs<{ profiles: Array<{ id: string }> }>("window.zhibiShell.getState()");
  for (const { syntheticKey } of testProfiles) expect(JSON.stringify(state).includes(syntheticKey)).toBe(false);
  expect(state.profiles.map((item) => item.id)).toEqual(["compatible-1", "compatible-2"]);
  for (const row of state.profiles) expect(Object.keys(row).sort()).toEqual(["configured", "displayName", "id", "kind"]);
  expect(app.readMainTripwire().filter((row) => row.kind === "safe_storage_call" && row.method === "encryptString")).toHaveLength(2);
}

export function exists(app: DesktopHarness, id: string) {
  return app.evalJs<boolean>(`Boolean(document.querySelector(${JSON.stringify(selectorFor(id))}))`);
}

export async function selectOption(app: DesktopHarness, id: string, value: string) {
  await app.waitFor(() => app.evalJs<boolean>(`(() => {
    const field = document.querySelector(${JSON.stringify(selectorFor(id))});
    if (!field || field.disabled || ![...field.options].some(item => item.value === ${JSON.stringify(value)})) return false;
    field.value = ${JSON.stringify(value)};
    field.dispatchEvent(new Event('change', { bubbles: true }));
    return true;
  })()`), `选中 ${id} · ${value}`);
}

export async function instruct(app: DesktopHarness, text: string) {
  await clickWindow(app, "studio-instruction");
  await app.evalJs(`document.querySelector('[data-testid="studio-instruction"]').select()`);
  await insertText(app, text);
  expect(await app.evalJs(`document.querySelector('[data-testid="studio-instruction"]').value`)).toBe(text);
}

export function wires(app: DesktopHarness) {
  const events = app.readUtilityTripwire();
  if (events.some((row) => row.kind === "studio_rejected_wire")) throw new Error("最终 HTTPS 请求未通过档案配对核验");
  return events.filter((row) => row.kind === "studio_wire");
}

export interface Wire {
  body: string;
  messages: Array<{ role: string; content: unknown; tool_call_id?: string;
    tool_calls?: Array<{ id: string; type: string; function: { name: string; arguments: string } }> }>;
}
type ControlledReply = { text: string; pauseAt?: number; finish?: "length" } | { toolQuery: string };

function decoded(body: string): Wire {
  const { messages } = JSON.parse(body) as Wire;
  return { body, messages };
}

/** 在响应可用之前核验生产适配器已序列化、即将写到 HTTPS 的实际字节。 */
export async function nextWire(session: StudioSession, profileId = "compatible-1") {
  const index = session.requests++;
  const wire = await session.app.waitFor(() => wires(session.app)[index], `第 ${index + 1} 次 HTTPS 请求`, 15_000);
  const body = wire.body as string;
  expect(wire).toMatchObject({ profileId, seq: index + 1, authMatched: true, sha256: sha(body) });
  return decoded(body);
}

export async function submit(session: StudioSession, profileId = "compatible-1") {
  const { app } = session;
  await clickWindow(app, "studio-submit");
  const confirm = await app.waitFor(async () => {
    if (await exists(app, "studio-confirm-send")) return "preview";
    return wires(app).length > session.requests ? "sent" : null;
  }, "发送前参考或受控请求", 15_000);
  if (confirm === "preview") await clickWindow(app, "studio-confirm-send");
  return nextWire(session, profileId);
}

export function responseFor(seq: number, body: string, answer: (request: Wire) => ControlledReply) {
  const wire = decoded(body);
  try {
    expect(wire.messages.slice(0, 2).map(({ role }) => role)).toEqual(["system", "user"]);
    const reply = answer(wire);
    for (const { syntheticKey } of testProfiles) expect(JSON.stringify(reply)).not.toContain(syntheticKey);
    return { requestSha256: sha(body), reply };
  } catch (cause) {
    if (!(cause instanceof Error)) throw cause;
    throw new Error(`第 ${seq} 轮模型拒答：${cause.message}`, { cause });
  }
}

export function respond(session: StudioSession, answer: (request: Wire) => ControlledReply) {
  const seq = session.requests;
  const wire = wires(session.app)[seq - 1]!;
  const response = responseFor(seq, wire.body as string, answer);
  expect(wire).toMatchObject({ seq, sha256: response.requestSha256, authMatched: true });
  writeControl(session.controlDir, `reply-${seq}.json`, response);
}

export function release(session: StudioSession, sequence = session.requests) {
  writeControl(session.controlDir, `release-${sequence}.json`, true);
}

export async function waitCandidate(app: DesktopHarness, text: string) {
  return app.waitFor(() => app.evalJs<CandidateRef | null>(`(() => {
    const result = document.querySelector('[data-testid="studio-result"]');
    const editor = result?.querySelector('[data-testid="studio-candidate-editor"]');
    if (!editor || !editor.readOnly || result.querySelector('[data-testid="studio-save-candidate"]') || editor.value !== ${JSON.stringify(text)}) return null;
    return { id: result.dataset.candidateId, version: Number(result.dataset.version) };
  })()`), "完整候选逐字匹配");
}

export async function editCandidate(app: DesktopHarness, oldText: string, quote: string, replacement: string) {
  const from = oldText.indexOf(quote);
  expect(from).toBeGreaterThanOrEqual(0);
  await clickWindow(app, "studio-edit-candidate");
  await app.evalJs(`(() => {
    const editor = document.querySelector('[data-testid="studio-candidate-editor"]');
    editor.focus(); editor.setSelectionRange(${from}, ${from + quote.length});
  })()`);
  await insertText(app, replacement);
  await clickWindow(app, "studio-save-candidate");
  return waitCandidate(app, oldText.replace(quote, replacement));
}

export async function selectFormal(app: DesktopHarness, quote: string) {
  await focusWritingWindow(app);
  await app.evalJs(`(() => {
    const editor = document.querySelector('[data-testid="chapter-body"] .cm-content');
    editor.focus();
    const walker = document.createTreeWalker(editor, NodeFilter.SHOW_TEXT);
    let node;
    while ((node = walker.nextNode()) && !node.data.includes(${JSON.stringify(quote)})) {}
    if (!node) throw new Error("当前画面没有可圈选的原句");
    const from = node.data.indexOf(${JSON.stringify(quote)});
    const range = document.createRange();
    range.setStart(node, from); range.setEnd(node, from + ${quote.length});
    const selection = window.getSelection(); selection.removeAllRanges(); selection.addRange(range);
  })()`);
  await waitForEditorFrames(app);
  let attempts = 0;
  let retryAt = 0;
  try {
    await app.waitFor(async () => {
      const state = await app.evalJs<{ visible: boolean; hasFocus: boolean; editorFocused: boolean; matched: boolean }>(`(() => {
        const editor = document.querySelector('[data-testid="chapter-body"] .cm-content');
        const active = document.activeElement;
        return {
          visible: document.visibilityState === "visible",
          hasFocus: document.hasFocus(),
          editorFocused: editor !== null && (active === editor || editor.contains(active)),
          matched: window.getSelection()?.toString() === ${JSON.stringify(quote)},
        };
      })()`);
      if (state.visible && state.hasFocus && state.editorFocused && state.matched) return true;
      if ((!state.visible || !state.hasFocus) && attempts < 4 && Date.now() >= retryAt) {
        await syncWindowFocus(app);
        attempts++;
        retryAt = Date.now() + 1000;
      }
      return false;
    }, "CM6 选区与原句一致");
  } catch (error) {
    throw await failWithDiagnostics(app, "selectFormal", error, { quoteLength: quote.length, attempts });
  }
}

export async function savedChapter(session: StudioSession, body: string, label: string, ref?: CandidateRef) {
  const { app } = session;
  let id: string | null = null;
  let save: BookSaveResult;
  try {
    await waitBody(app, body);
    await waitSaveState(app, "saved");
    id = await app.getTextByTestId("doc-id");
    save = await app.waitFor(async () => {
      const result = await app.evalJs<BookSaveResult | null>(`window.studioTrace.saves.findLast(row => row.chapterId === ${JSON.stringify(id)})`);
      if (result?.status !== "saved" || result.ack === null) return null;
      const disk = fs.readFileSync(path.join(session.book, result.relPath));
      const raw = disk.toString("utf8");
      const start = raw.indexOf("\n---\n");
      if (start < 0 || raw.slice(start + 5) !== body || sha(disk) !== result.ack.fileHashHex) return null;
      fs.writeFileSync(path.join(session.phaseDir, `${label}.md`), disk, { flag: "wx" });
      return result;
    }, "正式 Markdown 全文与本次耐久 ACK 同版");
  } catch (error) {
    const alive = app.child.exitCode === null && app.child.signalCode === null;
    const probe = !alive
      ? null
      : await app.evalJs<{ docId: string | null; editorBody: string | null; latest: BookSaveResult | null }>(`(() => {
          const docId = ${JSON.stringify(id)} ?? document.querySelector('[data-testid="doc-id"]')?.textContent ?? null;
          return {
            docId,
            editorBody: ${chapterBodyExpression},
            latest: docId === null ? null : (window.studioTrace?.saves?.findLast(row => row.chapterId === docId) ?? null),
          };
        })()`).catch(() => null);
    const diskPath = probe?.latest ? path.join(session.book, probe.latest.relPath) : null;
    const disk = diskPath && fs.existsSync(diskPath) ? fs.readFileSync(diskPath) : null;
    const diskRaw = disk?.toString("utf8") ?? null;
    const diskStart = diskRaw === null ? -1 : diskRaw.indexOf("\n---\n");
    const diskBody = diskStart >= 0 && diskRaw !== null ? diskRaw.slice(diskStart + 5) : null;
    throw await failWithDiagnostics(app, "savedChapter", error, {
      chapterId: probe?.docId ?? id,
      probeAvailable: probe !== null,
      expectedBodySha256: sha(body),
      expectedBodyLength: body.length,
      actualEditorBodySha256: probe?.editorBody == null ? null : sha(probe.editorBody),
      actualEditorBodyLength: probe?.editorBody == null ? null : probe.editorBody.length,
      editorBodyMatchesExpected: probe?.editorBody === body,
      diskFileHashHex: disk === null ? null : sha(disk),
      diskBodySha256: diskBody === null ? null : sha(diskBody),
      diskBodyMatchesExpected: diskBody === body,
      diskHashMatchesAck: disk !== null && probe?.latest?.ack != null && sha(disk) === probe.latest.ack.fileHashHex,
    });
  }
  expect(save.ack).toEqual({ saveId: save.saveId, editSeq: save.editSeq, fileHashHex: save.targetHashHex });
  expect(app.readUtilityTripwire()).toEqual(expect.arrayContaining([
    expect.objectContaining({ kind: "m12_result_durable", saveId: save.saveId, fileFsync: true, directoryFsync: true }),
    expect.objectContaining({ kind: "m12_port_prepared", saveId: save.saveId, resultDurable: true, ack: save.ack }),
  ]));
  if (ref !== undefined) {
    const adoption = topics(session).flatMap((topic) => topic.adoptions).find((item) => item.saveId === save.saveId);
    expect(adoption).toMatchObject({ candidate: ref, chapterId: save.chapterId, saveId: save.saveId,
      editSessionId: save.editSessionId, editSeq: save.editSeq, fileHashHex: save.targetHashHex });
  }
  return save;
}

export async function adoptNew(session: StudioSession, text: string, ref: CandidateRef, label: string) {
  await clickWindow(session.app, "studio-adopt");
  const save = await savedChapter(session, text, label, ref);
  const creation = await session.app.evalJs<BookCreateChapterResult>(`window.studioTrace.created.at(-1)`);
  expect(creation).toMatchObject({ status: "saved", mountId: save.mountId, chapterId: save.chapterId,
    relPath: save.relPath, fileHashHex: save.expectedFileHash });
  expect(creation.saveId).not.toBe(save.saveId);
  expect(creation.fileHashHex).not.toBe(save.targetHashHex);
  return { creation, save };
}
