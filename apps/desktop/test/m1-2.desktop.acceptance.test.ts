import { spawnSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs";
import { createServer } from "node:http";
import os from "node:os";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import type { BookChapterDocument, BookCreateChapterRequest, BookCreateChapterResult, BookDraftReceipt,
  BookPreserveDraftRequest, BookRecoveryCandidate, BookRecoveryDetail, BookSaveResult,
} from "../../../packages/zhibi-book/src/types.js";
import { desktopEvidence, desktopRoot, launchDesktopWindow, repoRoot, type DesktopHarness, type TripwireEvent } from "./support/desktop-harness.js";
import {
  chord, clickWindow, epochNow, failWithDiagnostics, focusWritingWindow, inputEvents, insertText, installRendererObserver, measureInput, openBook,
  openChapter, placeCaret, readSaveState, replaceTitle, requestOnPort, requestOpenBook, waitBody,
  registerDiagnosticDir, waitReceipt, waitSaveState, windowCommand, writeControl,
} from "./support/m12-window.js";

const bom = Buffer.from([0xef, 0xbb, 0xbf]);
const header = "---\nid: ch_main\norder: 100\ntitle: 原题 # 保留行尾注释\n# 保留作者注释\nauthorNote: '未改自定义字段'\n---\n";
const initialBody = "基版：风至江岸。𠮷\n\n";
const otherBody = "第二章的独立原件。\n";
const sha256 = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");
const markdown = (body: string, title = "原题") => Buffer.concat([
  bom, Buffer.from((header.replace("title: 原题", `title: ${title}`) + body).replaceAll("\n", "\r\n")),
]);
const withoutBom = (bytes: Buffer) => bytes.subarray(bom.length).toString("utf8");

interface Sample {
  name: string;
  root: string;
  userData: string;
  evidence: string;
  book: string;
  official: string;
  other: string;
  cache: string;
}

interface WindowRun {
  app: DesktopHarness;
  controlDir: string;
  network: Awaited<ReturnType<typeof installRendererObserver>>;
}

type GatePoint = "staged" | "before-swap" | "swapped" | "before-reply" | "before-draft-write";
type GateEvent = TripwireEvent & { point: GatePoint; token: string; stagePath?: string; resultPath?: string; saveId: string };

let scratchRoot: string;
let evidenceRoot: string;
const running = new Set<DesktopHarness>();
const caseResults: Record<string, { passed: boolean; error?: string }> = {};
const provenance: Record<string, unknown> = {};

function writeEvidence(dir: string, file: string, value: unknown) {
  fs.writeFileSync(path.join(dir, file), `${JSON.stringify(value, null, 2)}\n`);
}

function assertFile(file: string, expected: Buffer, label = file) {
  const actual = fs.readFileSync(file);
  expect(actual.equals(expected), label).toBe(true);
  return { path: file, bytes: actual.length, sha256: sha256(actual) };
}

function fileState(file: string) {
  const st = fs.statSync(file, { bigint: true });
  return {
    dev: String(st.dev), ino: String(st.ino), size: String(st.size), mtimeNs: String(st.mtimeNs),
    sha256: sha256(fs.readFileSync(file)),
  };
}

function writeIsolatedBook(book: string, id: string, title: string) {
  const volume = path.join(book, "manuscript/v_one");
  fs.mkdirSync(volume, { recursive: true });
  fs.writeFileSync(path.join(book, "outline.yaml"), `# 作者清单\nformat: zhibi-book\nformatVersion: 1\nid: ${id}\ntitle: ${title}\nvolumes:\n  - {id: v_one, title: 初卷}\nforeshadows: []\n`);
  fs.writeFileSync(path.join(volume, "原始文件名.md"), markdown(initialBody));
  fs.writeFileSync(path.join(volume, "第二个文件.md"), `---\nid: ch_other\norder: 200\ntitle: 次章\n---\n${otherBody}`);
  return volume;
}

function createSample(name: string): Sample {
  const root = path.join(scratchRoot, name);
  const userData = path.join(root, "userData");
  const evidence = path.join(evidenceRoot, name);
  const book = path.join(root, "book");
  fs.mkdirSync(userData, { recursive: true });
  fs.mkdirSync(evidence, { recursive: true });
  const volume = writeIsolatedBook(book, "book_m12", "桌面验收假书");
  expect(fs.statSync(book).dev).toBe(fs.statSync(repoRoot).dev);
  expect(fs.statSync(userData).dev).toBe(fs.statSync(repoRoot).dev);
  return { name, root, userData, evidence, book, official: path.join(volume, "原始文件名.md"),
    other: path.join(volume, "第二个文件.md"), cache: path.join(book, ".zhibi/cache/index.sqlite") };
}

async function launch(sample: Sample, label: string, positiveNetworkUrl?: string): Promise<WindowRun> {
  const controlDir = path.join(sample.root, `${label}-control`);
  const homeDir = path.join(sample.root, `${label}-home`);
  const evidenceDir = path.join(sample.evidence, label);
  for (const dir of [controlDir, homeDir, evidenceDir]) fs.mkdirSync(dir);
  const app = await launchDesktopWindow({
    evidenceDir, userDataDir: sample.userData, observationFile: path.join(evidenceDir, "unused-product-observation.ndjson"),
    dialogQueueFile: path.join(controlDir, "dialog-queue.json"), m12: { controlDir, homeDir, positiveNetworkUrl },
  });
  running.add(app);
  registerDiagnosticDir(app, evidenceDir);
  const network = await installRendererObserver(app);
  await focusWritingWindow(app, { requestOnLaunch: true, label: "隔离窗口获得焦点且可见" });
  expect(app.readMainTripwire().find((event) => event.kind === "tripwire_start")?.pid).toBe(app.child.pid);
  return { app, controlDir, network };
}

function arm(run: WindowRun, point: GatePoint, officialPath: string) {
  const token = randomUUID();
  writeControl(run.controlDir, `${point}.json`, { token, officialPath });
  return {
    wait: () => run.app.waitFor(async () => run.app.readUtilityTripwire().find((event): event is GateEvent =>
      event.kind === "m12_gate_held" && event.point === point && event.token === token), `真实 utility ${point} 钩子`),
    release() { fs.writeFileSync(path.join(run.controlDir, `${point}-${token}.release`), "", { flag: "wx" }); },
  };
}

function externalWrite(official: string, bytes: Buffer) {
  const entry = path.join(desktopRoot, "test/support/m12-external-writer.mjs");
  const result = spawnSync(process.execPath, [entry, official], { input: bytes, encoding: "utf8", timeout: 8000,
    env: { PATH: "/usr/bin:/bin:/usr/sbin:/sbin" } });
  if (result.error) throw result.error;
  expect(result.status, result.stderr).toBe(0);
  const report = JSON.parse(result.stdout) as { pid: number; sha256: string; finishedEpochMs: number };
  expect(report.sha256).toBe(sha256(bytes));
  assertFile(official, bytes);
  return report;
}

function sessionDir(sample: Sample, saveId: string) {
  const books = path.join(sample.userData, "recovery/books");
  const entries = fs.readdirSync(books).map((key) => path.join(books, key, "sessions", saveId)).filter((dir) => fs.existsSync(dir));
  expect(entries).toHaveLength(1);
  return entries[0]!;
}

function saveRecoveredVersions(sample: Sample, saveId: string, expected: { base: Buffer; target: Buffer; swapped?: Buffer; external?: Buffer }) {
  const dir = sessionDir(sample, saveId);
  const copies = { "base.md": expected.base, "target.md": expected.target, "swapped-out.md": expected.swapped, "external.md": expected.external };
  const evidence = path.join(sample.evidence, `recovered-${saveId}`);
  fs.mkdirSync(evidence);
  const versions = Object.entries(copies).flatMap(([file, expectedBytes]) => {
    if (expectedBytes === undefined) return [];
    const actual = path.join(dir, file);
    const digest = assertFile(actual, expectedBytes, `恢复文件 ${file}`);
    fs.copyFileSync(actual, path.join(evidence, file));
    return [digest];
  });
  for (const file of ["journal.json", "result.json", "swap-verified.json"]) {
    const actual = path.join(dir, file);
    if (fs.existsSync(actual)) fs.copyFileSync(actual, path.join(evidence, file));
  }
  return versions;
}

function assertRecoveryText(version: BookRecoveryDetail["base"], expected: Buffer) {
  expect(version?.snapshot).toEqual({ rawText: withoutBom(expected), hasBom: true });
  expect(version?.fileHashHex).toBe(sha256(expected));
}

async function waitIndexReady(app: DesktopHarness) {
  await app.waitFor(() => app.evalJs<boolean>(`Boolean(document.querySelector('[data-testid="index-progress"][data-state="ready"]'))`),
    "真实窗口显示派生索引可用");
}

async function hardStopAtGate(run: WindowRun, held: GateEvent, cold: boolean) {
  const { app } = run;
  const mainPid = app.child.pid!;
  const spawns = app.readMainTripwire().filter((event) => event.kind === "m12_utility_spawn");
  expect(spawns.at(-1)?.utilityPid).toBe(held.pid);
  expect(held.pid).not.toBe(mainPid);
  process.kill(held.pid, 0);
  const signalEpochMs = epochNow();
  if (cold) {
    // Main 先冻结，阻止自动重连触碰现场；只向本次探针已确认的两个进程发信号。
    process.kill(mainPid, "SIGSTOP");
    try {
      await app.waitFor(async () => {
        const ps = spawnSync("/bin/ps", ["-o", "state=", "-p", String(mainPid)], { encoding: "utf8" });
        return ps.status === 0 && ps.stdout.trim().startsWith("T");
      }, "实际 Main 已停止，无法抢先重连", 3000);
      process.kill(held.pid, "SIGKILL");
    } finally {
      process.kill(mainPid, "SIGKILL");
    }
    await app.waitFor(async () => app.child.signalCode === "SIGKILL", "已终止本次 Electron Main");
  } else {
    process.kill(held.pid, "SIGKILL");
    await app.waitFor(async () => app.readMainTripwire().find((event) => event.kind === "m12_utility_exit"), "Main 观察到实际 utility 退出");
  }
  return { utilityPid: held.pid, mainPid, signal: "SIGKILL", signalEpochMs, cold };
}

async function exerciseCrash(sample: Sample, mode: "staged" | "external-swap" | "reply" | "missing") {
  const initial = await launch(sample, "writer");
  await openBook(initial.app, sample.book);
  await waitIndexReady(initial.app);
  expect(fs.statSync(sample.cache).isFile()).toBe(true);
  const localSuffix = `本机持久目标：${randomUUID()}。`;
  const externalBody = `独立写者版：${randomUUID()}；江水向东。𠮷\n\n`;
  const h0 = markdown(initialBody);
  const h1 = markdown(initialBody + localSuffix);
  const hx = markdown(externalBody);
  const afterExternal = mode === "external-swap";
  const before = afterExternal ? arm(initial, "before-swap", sample.official) : null;
  const stop = arm(initial, mode === "staged" ? "staged" : mode === "reply" ? "before-reply" : "swapped", sample.official);

  await placeCaret(initial.app);
  await insertText(initial.app, localSuffix);
  await waitBody(initial.app, initialBody + localSuffix);
  await clickWindow(initial.app, "save-chapter");

  let writerReport;
  if (before !== null) {
    const checkpoint = await before.wait();
    assertFile(sample.official, h0, "最后基线复核已通过、交换尚未执行时的 H0");
    assertFile(checkpoint.stagePath!, h1, "原子交换前同目录暂存件 H1");
    expect(initial.app.readUtilityTripwire().filter((event) => event.kind === "m12_swap_complete")).toEqual([]);
    writerReport = externalWrite(sample.official, hx);
    expect(writerReport.pid).not.toBe(checkpoint.pid);
    writeEvidence(sample.evidence, "external-writer.json", { checkpoint, ...writerReport });
    before.release();
  }

  const held = await stop.wait();
  const saveId = held.saveId;
  const session = sessionDir(sample, saveId);
  const events = initial.app.readUtilityTripwire();
  const staging = events.find((event) => event.kind === "m12_stage_complete" && event.saveId === saveId)!;
  expect(staging).toMatchObject({ fileFsync: true, directoryFsync: true, pid: held.pid });
  const stage = String(staging.stagePath);
  expect(path.dirname(stage)).toBe(path.dirname(sample.official));
  const officialBeforeKill = fileState(sample.official);
  expect(fs.statSync(sample.userData).dev).toBe(Number(officialBeforeKill.dev));
  expect(events.filter((event) => event.kind === "m12_port_sent" && event.saveId === saveId && event.method === "save")).toEqual([]);
  const stageBeforeKill = mode === "reply" ? null : fileState(stage);
  if (stageBeforeKill !== null) expect(stageBeforeKill.dev).toBe(officialBeforeKill.dev);
  assertFile(path.join(session, "base.md"), h0);
  assertFile(path.join(session, "target.md"), h1);
  if (mode === "staged") {
    assertFile(sample.official, h0);
    assertFile(stage, h1);
    expect(events.filter((event) => event.kind === "m12_swap_complete")).toEqual([]);
  } else {
    expect(events.filter((event) => event.kind === "m12_swap_complete")).toMatchObject([
      { pid: held.pid, status: 0, officialPath: sample.official, stagePath: stage, saveId },
    ]);
    assertFile(sample.official, h1);
    if (mode === "reply") {
      expect(held).toMatchObject({ status: "saved", resultDurable: true, ack: { saveId, fileHashHex: sha256(h1) } });
      expect(JSON.parse(fs.readFileSync(held.resultPath!, "utf8"))).toMatchObject({ status: "saved", ack: held.ack });
      assertFile(path.join(session, "swapped-out.md"), h0);
    } else {
      assertFile(stage, afterExternal ? hx : h0);
      expect(fs.existsSync(path.join(session, "swapped-out.md"))).toBe(false);
      expect(fs.existsSync(path.join(session, "swap-verified.json"))).toBe(false);
    }
  }
  if (mode !== "reply") expect(fs.existsSync(path.join(session, "result.json"))).toBe(false);
  if (mode === "missing") fs.unlinkSync(stage);
  if (mode === "reply") expect(await readSaveState(initial.app)).not.toBe("saved");
  writeEvidence(sample.evidence, "before-interrupt.json", { held, staging, officialBeforeKill, stageBeforeKill });
  const cold = mode !== "reply";
  const stopped = await hardStopAtGate(initial, held, cold);
  if (cold) {
    fs.rmSync(path.dirname(sample.cache), { recursive: true });
    expect(fs.existsSync(sample.cache)).toBe(false);
  }
  writeEvidence(sample.evidence, "interruption.json", { ...stopped, cacheRemovedBeforeRecovery: cold ? sample.cache : null });

  const resumed = cold ? await launch(sample, "cold-recovery") : initial;
  if (cold) {
    expect(resumed.app.child.pid).not.toBe(initial.app.child.pid);
    expect(resumed.app.readMainTripwire().filter((event) => event.kind === "utility_fork")).toEqual([]);
    await openBook(resumed.app, sample.book);
    await waitBody(resumed.app, mode === "staged" ? initialBody : initialBody + localSuffix);
    expect(await readSaveState(resumed.app)).toBe("disk");
    if (afterExternal) {
      await clickWindow(resumed.app, `recovery-item-${saveId}`);
      await resumed.app.waitFor(async () => await resumed.app.getTextByTestId("recovery-external") === withoutBom(hx),
        "冷启动窗口从应用留存现场找回真实换出稿 Hx");
      expect(await resumed.app.getTextByTestId("recovery-base")).toBe(withoutBom(h0));
      expect(await resumed.app.getTextByTestId("recovery-local")).toBe(withoutBom(h1));
      expect(await resumed.app.getTextByTestId("recovery-official")).toBe(withoutBom(h1));
      await resumed.app.captureScreenshot("cold-hx-comparison.png");
      await clickWindow(resumed.app, "recovery-later");
    }
  } else {
    await resumed.app.waitFor(() => resumed.app.evalJs<boolean>("window.__m12.ports.length === 2"), "真实 utility 热重连交付新端口");
    await resumed.app.waitFor(async () => await readSaveState(resumed.app) === "saved", "热重连收到同一保存的耐久回执");
  }
  const recoveryPid = await resumed.app.waitFor(async () => {
    const pid = resumed.app.readMainTripwire().filter((event) => event.kind === "m12_utility_spawn").at(-1)?.utilityPid;
    return typeof pid === "number" && pid !== held.pid ? pid : null;
  }, "独立恢复 utility PID");
  const result = await requestOnPort<BookSaveResult>(resumed.app, "recover", { saveId });
  const detail = await requestOnPort<BookRecoveryDetail>(resumed.app, "readRecovery", { saveId });
  const status = { staged: "failed", "external-swap": "conflict", reply: "saved", missing: "indeterminate" }[mode];
  expect(result).toMatchObject({ saveId, status, chapterId: "ch_main", targetHashHex: sha256(h1),
    currentOfficialHashHex: sha256(mode === "staged" ? h0 : h1) });
  expect(result.ack).toEqual(mode === "reply" ? { saveId, editSeq: held.editSeq, fileHashHex: sha256(h1) } : null);
  if (afterExternal) {
    expect(result).toMatchObject({ source: "recovery", reasonCode: "swapped-external", actualSwappedOutHashHex: sha256(hx) });
    assertRecoveryText(detail.swappedOut, hx);
  }
  if (mode === "staged") expect(result.reasonCode).toBe("pre-swap-terminated");
  if (mode === "missing") {
    expect(result.reasonCode).toBe("evidence-missing");
    expect(detail.swappedOut).toBeNull();
  }
  assertRecoveryText(detail.base, h0);
  assertRecoveryText(detail.target, h1);
  const copies = saveRecoveredVersions(sample, saveId, {
    base: h0, target: h1, ...(afterExternal ? { swapped: hx } : mode === "reply" ? { swapped: h0 } : {}),
  });
  expect(fileState(sample.official)).toEqual(officialBeforeKill);
  expect(resumed.app.readUtilityTripwire().filter((event) => event.pid === recoveryPid && event.kind === "m12_swap_invoke")).toEqual([]);
  expect(resumed.app.readUtilityTripwire()).toContainEqual(expect.objectContaining({
    pid: recoveryPid, kind: "m12_port_request", method: "recover", saveId,
  }));
  fs.copyFileSync(sample.official, path.join(sample.evidence, "official-after-recovery.md"));
  writeEvidence(sample.evidence, "verified-recovery.json", { result, copies, recoveryPid, slot: mode,
    unchangedOfficial: officialBeforeKill, writerPid: writerReport?.pid, cold,
    oracleHashes: { H0: sha256(h0), H1: sha256(h1), ...(afterExternal ? { Hx: sha256(hx) } : {}) } });
}

function waitFormal(app: DesktopHarness, bytes: Buffer) {
  const hash = sha256(bytes);
  return waitReceipt(app, (receipt) => receipt.method === "save" && receipt.ack?.fileHashHex === hash,
    `窗口得到与完整文件 ${hash.slice(0, 12)} 同一序号的耐久回执`);
}

function waitNativeClosed(run: WindowRun) {
  return run.app.waitFor(async () => run.app.readMainTripwire().find((event) => event.kind === "m12_window_closed"), "真实 BrowserWindow closed");
}

async function quitClean(run: WindowRun) {
  windowCommand(run.controlDir, "quit");
  await run.app.waitFor(async () => run.app.child.exitCode === 0, "真实 app.quit 正常退出");
}

function copyObservedFile(sample: Sample, source: string, name: string) {
  fs.copyFileSync(source, path.join(sample.evidence, name));
}

async function exerciseWriting(sample: Sample) {
  const initial = await launch(sample, "create");
  await openBook(initial.app, sample.book);
  const volume = path.dirname(sample.official);
  const before = fs.readdirSync(volume).sort();
  await clickWindow(initial.app, "new-chapter-v_one");
  const creation = await waitReceipt(initial.app, (receipt) => receipt.method === "createChapter", "真实新建章结果");
  expect(creation).toMatchObject({ type: "workspace_ok", status: "saved" });
  const createdId = await initial.app.waitFor(async () => {
    const id = await initial.app.getTextByTestId("doc-id");
    return id !== null && id !== "ch_main" ? id : null;
  }, "主动新建空章后的 ID");
  await openChapter(initial.app, createdId);
  await waitBody(initial.app, "");
  expect(await initial.app.evalJs(`document.querySelector('[data-testid="chapter-title-input"]').value`)).toBe("第 3 章");
  const added = fs.readdirSync(volume).filter((name) => !before.includes(name));
  expect(added).toEqual(["第 3 章.md"]);
  const newPath = path.join(volume, added[0]!);
  const blank = fs.readFileSync(newPath);
  const orderMatch = /^order: (\d+)$/m.exec(blank.toString("utf8"));
  expect(Number(orderMatch?.[1])).toBeGreaterThan(200);
  const emptyHeader = `---\nid: ${createdId}\norder: ${orderMatch![1]}\ntitle: 第 3 章\n---\n`;
  expect(blank.equals(Buffer.from(emptyHeader))).toBe(true);
  copyObservedFile(sample, newPath, "created-empty.md");
  await initial.app.captureScreenshot("created-empty.png");

  windowCommand(initial.controlDir, "close");
  await waitNativeClosed(initial);
  await quitClean(initial);
  const reopened = await launch(sample, "reopened");
  await openBook(reopened.app, sample.book, createdId);
  await waitBody(reopened.app, "");
  assertFile(newPath, blank);
  const titleValue = () => reopened.app.evalJs<string>(`document.querySelector('[data-testid="chapter-title-input"]').value`);
  await replaceTitle(reopened.app, "渡江");
  await placeCaret(reopened.app);
  const sentence = "夜雨敲在船篷上，行人悄然渡江";
  await insertText(reopened.app, sentence);
  await waitBody(reopened.app, sentence);
  await chord(reopened.app, "z");
  await waitBody(reopened.app, "");
  expect(await titleValue()).toBe("渡江");
  await chord(reopened.app, "z");
  await reopened.app.waitFor(async () => (await titleValue()) === "第 3 章", "标题与正文同一撤销历史");
  await chord(reopened.app, "z", true);
  await reopened.app.waitFor(async () => (await titleValue()) === "渡江", "标题重做");
  await chord(reopened.app, "z", true);
  await waitBody(reopened.app, sentence);
  await placeCaret(reopened.app);
  await insertText(reopened.app, "。");
  await clickWindow(reopened.app, "chapter-item-ch_other");
  const newBytes = Buffer.from(emptyHeader.replace("title: 第 3 章", "title: 渡江") + sentence + "。");
  const leaveReceipt = await waitFormal(reopened.app, newBytes);
  await openChapter(reopened.app, "ch_other");
  await waitBody(reopened.app, otherBody);
  assertFile(newPath, newBytes, "切章前最后一个句号与改题同一完整快照");
  expect(fs.readdirSync(volume).sort()).toEqual([...before, added[0]!].sort());
  copyObservedFile(sample, newPath, "written-chapter.md");

  await openChapter(reopened.app, "ch_main");
  await replaceTitle(reopened.app, "保留字节的改题");
  await placeCaret(reopened.app, "start");
  const prepend = "此处只新增一小段。";
  await insertText(reopened.app, prepend);
  await waitBody(reopened.app, prepend + initialBody);
  await chord(reopened.app, "s");
  const formatBytes = markdown(prepend + initialBody, "保留字节的改题");
  const formatReceipt = await waitFormal(reopened.app, formatBytes);
  await waitSaveState(reopened.app, "saved");
  expect((await inputEvents(reopened.app)).some((event) => event.type === "keydown" && event.key === "s" && event.meta && event.trust)).toBe(true);
  assertFile(sample.official, formatBytes, "旧章 BOM、CRLF、注释、未知字段与末尾空行逐字节保留");
  copyObservedFile(sample, sample.official, "byte-preserving-edit.md");
  await reopened.app.captureScreenshot("bom-crlf-after-save.png");
  writeEvidence(sample.evidence, "writing.json", { createdId, newPath, empty: sha256(blank), edited: sha256(newBytes),
    previousBOMEdition: sha256(formatBytes), leaveReceipt, formatReceipt, authorFiles: fs.readdirSync(volume).sort() });
  await quitClean(reopened);
}

async function exerciseTrialWriting(sample: Sample) {
  const body = "长风吹过江面。\n船夫摘下斗笠，望着对岸的灯火";
  const before = markdown(body);
  fs.writeFileSync(sample.official, before);
  const volume = path.dirname(sample.official);
  const names = fs.readdirSync(volume).sort();
  const run = await launch(sample, "trial-window");
  const { app } = run;
  await openBook(app, sample.book);
  await waitBody(app, body);
  const initial = fileState(sample.official);
  await replaceTitle(app, "");
  await delay(1150);
  expect(fileState(sample.official)).toEqual(initial);
  await replaceTitle(app, "渡江");
  await placeCaret(app);
  await insertText(app, "。");
  await chord(app, "s");
  await clickWindow(app, "chapter-item-ch_other");
  await openChapter(app, "ch_other");
  await clickWindow(app, "chapter-item-ch_main");
  await openChapter(app, "ch_main");
  const expected = markdown(body + "。", "渡江");
  await waitBody(app, body + "。");
  expect(await app.evalJs(`document.querySelector('[data-testid="chapter-title-input"]').value`)).toBe("渡江");
  expect(await app.getTextByTestId("doc-relpath")).toBe("manuscript/v_one/原始文件名.md");
  expect(fs.readdirSync(volume).sort()).toEqual(names);
  const receipt = await waitFormal(app, expected);
  const events = await inputEvents(app);
  const clear = events.find((event) => event.id === "chapter-title-input" && event.inputType === "deleteContentBackward");
  const refill = events.find((event) => event.id === "chapter-title-input" && event.data === "渡江");
  const shortcut = events.find((event) => event.type === "keydown" && event.key === "s" && event.meta);
  expect(clear?.trust).toBe(true);
  expect(refill?.trust).toBe(true);
  expect(refill!.epochMs - clear!.epochMs).toBeGreaterThanOrEqual(1000);
  expect(shortcut?.trust).toBe(true);
  const actual = assertFile(sample.official, expected);
  fs.writeFileSync(path.join(sample.evidence, "before.md"), before);
  copyObservedFile(sample, sample.official, "原始文件名.md");
  await app.captureScreenshot("渡江-切章后.png");
  writeEvidence(sample.evidence, "trial-writing.json", { initial, actual, clear, refill, shortcut, receipt, names });
  await quitClean(run);
}

function networkAttempts({ app, network }: WindowRun) {
  return {
    nodeAndSession: [...app.readMainTripwire(), ...app.readUtilityTripwire()].filter((event) => event.kind === "m12_network"),
    renderer: network.filter((event) => /^(https?|wss?):/.test(event.url)),
  };
}

async function exerciseScheduling(sample: Sample) {
  const run = await launch(sample, "scheduling");
  const { app } = run;
  await openBook(app, sample.book);
  await placeCaret(app);
  const idleText = "停";
  await insertText(app, idleText);
  const idleBytes = markdown(initialBody + idleText);
  const idleReceipt = await waitFormal(app, idleBytes);
  const idleInput = (await inputEvents(app)).find((event) => event.type === "input" && event.data === idleText)!;
  const idleWaitMs = idleReceipt.epochMs - idleInput.epochMs;
  expect(idleWaitMs).toBeGreaterThanOrEqual(900);
  expect(idleWaitMs).toBeLessThan(1900);
  assertFile(sample.official, idleBytes);

  await placeCaret(app);
  const burst = [..."江潮翻涌暮色渐深舟人点灯徐行风声未歇"];
  const start = epochNow();
  for (const [index, char] of burst.entries()) {
    const wait = start + 350 * index - epochNow();
    if (wait > 0) await delay(wait);
    await insertText(app, char);
  }
  const finalBytes = markdown(initialBody + idleText + burst.join(""));
  const finalReceipt = await waitFormal(app, finalBytes);
  const events = (await inputEvents(app)).filter((event) => event.type === "input" && event.editor && event.epochMs >= start);
  expect(events.map((event) => event.data)).toEqual(burst);
  expect(Math.max(...events.slice(1).map((event, index) => event.epochMs - events[index]!.epochMs))).toBeLessThan(850);
  const first = await waitReceipt(app, (receipt) => receipt.method === "save" && receipt.epochMs > start, "持续输入中的首个自动保存回执");
  const firstIndex = events.findLastIndex((event) => event.epochMs <= first.epochMs);
  expect(firstIndex).toBeGreaterThan(0);
  expect(firstIndex).toBeLessThan(events.length - 1);
  const continuousWaitMs = first.epochMs - events[0]!.epochMs;
  expect(continuousWaitMs).toBeGreaterThanOrEqual(4800);
  expect(continuousWaitMs).toBeLessThan(5800);
  expect(first.epochMs - events[firstIndex]!.epochMs).toBeLessThan(850);
  expect(burst.slice(1).some((_char, index) => first.ack?.fileHashHex === sha256(markdown(initialBody + idleText + burst.slice(0, index + 1).join(""))))).toBe(true);
  assertFile(sample.official, finalBytes);
  const transferAttempts = networkAttempts(run);
  expect(transferAttempts).toEqual({ nodeAndSession: [], renderer: [] });
  writeEvidence(sample.evidence, "schedule-timing.json", { idleWaitMs, idleInput, idleReceipt, continuousWaitMs,
    continuousInputEvents: events, firstContinuousReceipt: first, finalReceipt, transferAttempts });
}

async function exerciseLeaving(sample: Sample) {
  const first = await launch(sample, "switch-and-close");
  await openBook(first.app, sample.book);
  const bookB = path.join(sample.root, "book-b");
  const officialB = path.join(writeIsolatedBook(bookB, "book_b_m12", "隔离对照乙书"), "原始文件名.md");
  const switchGate = arm(first, "before-reply", sample.official);
  await placeCaret(first.app);
  const switchText = "切书前最后一句。";
  await insertText(first.app, switchText);
  await requestOpenBook(first.app, bookB);
  const heldSwitch = await switchGate.wait();
  expect(first.app.readMainTripwire().filter((event) => event.kind === "m12_main_utility_message" && event.bookDir === bookB)).toEqual([]);
  expect(await first.app.getTextByTestId("session-status-pill")).toContain("桌面验收假书");
  assertFile(sample.official, markdown(initialBody + switchText));
  switchGate.release();
  const switchReceipt = await waitFormal(first.app, markdown(initialBody + switchText));
  await first.app.waitFor(async () => (await first.app.getTextByTestId("session-status-pill"))?.includes("隔离对照乙书"), "收到耐久回执后切到书 B");
  await openChapter(first.app, "ch_main");
  await waitBody(first.app, initialBody);

  const closeGate = arm(first, "before-reply", officialB);
  await placeCaret(first.app);
  const closeText = "关窗前最后一句。";
  await insertText(first.app, closeText);
  windowCommand(first.controlDir, "close");
  const heldClose = await closeGate.wait();
  expect(first.app.readMainTripwire().filter((event) => event.kind === "m12_window_closed" || event.type === "shutdown")).toEqual([]);
  assertFile(officialB, markdown(initialBody + closeText));
  closeGate.release();
  await waitNativeClosed(first);
  await quitClean(first);

  const last = await launch(sample, "quit");
  await openBook(last.app, bookB);
  await waitBody(last.app, initialBody + closeText);
  const quitGate = arm(last, "before-reply", officialB);
  await placeCaret(last.app);
  const quitText = "退出前最后一句。";
  await insertText(last.app, quitText);
  windowCommand(last.controlDir, "quit");
  const heldQuit = await quitGate.wait();
  expect(last.app.child.exitCode).toBeNull();
  expect(last.app.readMainTripwire().filter((event) => event.kind === "m12_window_closed" || event.type === "shutdown")).toEqual([]);
  assertFile(officialB, markdown(initialBody + closeText + quitText));
  quitGate.release();
  await last.app.waitFor(async () => last.app.child.exitCode === 0, "等到 ACK 后再退出应用");
  writeEvidence(sample.evidence, "leaving.json", { switchReceipt, heldSwitch, heldClose, heldQuit,
    officialA: fileState(sample.official), officialB: fileState(officialB) });
}

async function beginConflict(sample: Sample, run: WindowRun, suffix: string, external: Buffer) {
  const { app } = run;
  await openBook(app, sample.book);
  await placeCaret(app);
  await insertText(app, suffix);
  const writer = externalWrite(sample.official, external);
  await clickWindow(app, "save-chapter");
  const conflict = await waitReceipt(app, (receipt) => receipt.method === "save" && receipt.status === "conflict", "真实保存发现正式路径被外部修改");
  expect(conflict.reasonCode).toBe("baseline-mismatch");
  const draft = await waitReceipt(app, (receipt) => receipt.method === "preserveDraft" && receipt.type === "workspace_ok",
    "冲突稿进入恢复区");
  await waitSaveState(app, "draft");
  await clickWindow(app, "compare-recovery-btn");
  await expectCompare(app, "recovery-official", external);
  await expectCompare(app, "recovery-local", markdown(initialBody + suffix));
  expect(await app.getTextByTestId("recovery-base")).toBe(withoutBom(markdown(initialBody)));
  return { conflict, draft, writer };
}

async function expectCompare(app: DesktopHarness, testId: string, bytes: Buffer) {
  await app.waitFor(async () => await app.getTextByTestId(testId) === withoutBom(bytes), `比较窗逐字核对 ${testId}`);
}

async function exerciseDraftRecovery(sample: Sample) {
  const initial = await launch(sample, "conflicted-window");
  const external = "磁盘稿：船未抵达。𠮷\n\n";
  const externalBytes = Buffer.concat([bom, Buffer.from(withoutBom(markdown(external))
    .replace("order: 100", "order: 125").replace("# 保留作者注释", "# 磁盘作者改过章头"))]);
  const draft1 = "保留原来的本机句。";
  const draft2 = "离开前还补了最后一个句号。";
  const { conflict, draft, writer } = await beginConflict(sample, initial, draft1, externalBytes);
  const diskState = fileState(sample.official);
  await clickWindow(initial.app, "recovery-later");
  const gate = arm(initial, "before-draft-write", sample.official);
  await placeCaret(initial.app);
  await insertText(initial.app, draft2);
  await clickWindow(initial.app, "chapter-item-ch_other");
  const held = await gate.wait();
  expect(held.editSeq).toBeGreaterThan(draft.editSeq);
  expect(held.saveId).not.toBe(draft.saveId);
  expect(fs.existsSync(String(held.targetPath))).toBe(false);
  expect(await initial.app.getTextByTestId("doc-id")).toBe("ch_main");
  expect(await initial.app.evalJs(`document.querySelector('[data-testid="keep-draft-and-leave"]').disabled`)).toBe(true);
  await initial.app.waitFor(async () => (await initial.app.evalJs<string>("document.body.innerText")).includes("仅在内存中"), "落盘前明确提示本机稿仅在内存");
  await initial.app.captureScreenshot("latest-draft-not-yet-durable.png");
  await clickWindow(initial.app, "cancel-leave");
  expect(await initial.app.getTextByTestId("doc-id")).toBe("ch_main");
  await waitBody(initial.app, initialBody + draft1 + draft2);
  gate.release();
  const newest = await waitReceipt(initial.app, (receipt) => receipt.method === "preserveDraft" && receipt.saveId === held.saveId,
    "最新编辑序号的恢复稿回执");
  expect(newest).toMatchObject({ type: "workspace_ok", editSeq: held.editSeq, targetHashHex: sha256(markdown(initialBody + draft1 + draft2)) });
  assertFile(String(held.targetPath), markdown(initialBody + draft1 + draft2));
  expect(fileState(sample.official)).toEqual(diskState);
  await clickWindow(initial.app, "chapter-item-ch_other");
  await initial.app.waitFor(() => initial.app.evalJs<boolean>(`document.querySelector('[data-testid="keep-draft-and-leave"]')?.disabled === false`),
    "最新已确认本机稿耐久之后才允许保留并离开");
  await clickWindow(initial.app, "keep-draft-and-leave");
  await openChapter(initial.app, "ch_other");
  expect(fileState(sample.official)).toEqual(diskState);
  expect(initial.app.readUtilityTripwire().filter((event) => event.kind === "m12_port_request" && event.method === "save")).toHaveLength(1);
  await waitIndexReady(initial.app);
  expect(fs.statSync(sample.cache).isFile()).toBe(true);
  await quitClean(initial);
  fs.rmSync(path.dirname(sample.cache), { recursive: true });

  const cold = await launch(sample, "cold-draft-recovery");
  expect(cold.app.readMainTripwire().filter((event) => event.kind === "utility_fork")).toEqual([]);
  await openBook(cold.app, sample.book);
  await waitBody(cold.app, external);
  expect(await readSaveState(cold.app)).toBe("disk");
  const candidate = `recovery-item-${newest.saveId}`;
  const target = markdown(initialBody + draft1 + draft2);
  const current = await requestOnPort<BookChapterDocument>(cold.app, "read", { id: "ch_main" });
  const r2 = await requestOnPort<BookRecoveryDetail>(cold.app, "readRecovery", { saveId: newest.saveId });
  expect(r2.candidate.editSessionId).toEqual(expect.any(String));
  const r3: BookPreserveDraftRequest = {
    mountId: current.mountId, chapterId: current.id, relPath: current.relPath, expectedCheckoutToken: current.checkoutToken,
    saveId: randomUUID(), editSessionId: r2.candidate.editSessionId!, editSeq: newest.editSeq + 1,
    expectedFileHash: r2.base!.fileHashHex, base: r2.base!.snapshot,
    target: { rawText: withoutBom(markdown(initialBody + draft1 + draft2 + "同会话更晚保留的文字。")), hasBom: true },
  };
  const otherSession: BookPreserveDraftRequest = {
    ...r3, saveId: randomUUID(), editSessionId: randomUUID(), editSeq: 1,
    target: { rawText: withoutBom(markdown(initialBody + "另一次编辑的句子。")), hasBom: true },
  };
  await requestOnPort<BookDraftReceipt>(cold.app, "preserveDraft", r3);
  await requestOnPort<BookDraftReceipt>(cold.app, "preserveDraft", otherSession);
  const beforeAdoption = await requestOnPort<BookRecoveryCandidate[]>(cold.app, "listRecoveries", undefined);
  expect(beforeAdoption.map((item) => item.saveId)).toEqual(expect.arrayContaining([draft.saveId, newest.saveId, r3.saveId, otherSession.saveId]));
  await clickWindow(cold.app, candidate);
  await expectCompare(cold.app, "recovery-official", externalBytes);
  await expectCompare(cold.app, "recovery-local", target);
  await clickWindow(cold.app, "recovery-later");
  await cold.app.waitFor(async () => await cold.app.getTextByTestId("recovery-compare") === null, "稍后处理只关闭比较");
  expect(fileState(sample.official)).toEqual(diskState);
  await waitBody(cold.app, external);
  expect(cold.app.readUtilityTripwire().filter((event) => event.kind === "m12_swap_invoke")).toEqual([]);
  await clickWindow(cold.app, candidate);
  await expectCompare(cold.app, "recovery-local", target);
  await cold.app.captureScreenshot("cold-draft-vs-disk.png");
  await clickWindow(cold.app, "recovery-adopt");
  const adopted = await waitFormal(cold.app, target);
  await waitSaveState(cold.app, "saved");
  const saves = cold.app.readUtilityTripwire().filter((event) => event.kind === "m12_port_request" && event.method === "save");
  expect(saves).toMatchObject([{ saveId: adopted.saveId, recoverySaveId: newest.saveId, expectedFileHash: diskState.sha256 }]);
  expect(cold.app.readUtilityTripwire().filter((event) => event.kind === "m12_swap_complete")).toMatchObject([{ status: 0, saveId: adopted.saveId }]);
  assertFile(sample.official, target, "显式采用 R2 整份原件，包括其原有章头");
  const afterAdoption = fileState(sample.official);
  const copies = saveRecoveredVersions(sample, conflict.saveId, { base: markdown(initialBody), target: markdown(initialBody + draft1), external: externalBytes });
  copyObservedFile(sample, sample.official, "adopted-once.md");
  await quitClean(cold);

  const reopened = await launch(sample, "reopen-after-r2");
  await openBook(reopened.app, sample.book);
  await waitBody(reopened.app, initialBody + draft1 + draft2);
  const listed = await requestOnPort<BookRecoveryCandidate[]>(reopened.app, "listRecoveries", undefined);
  const todo = listed.filter((item) => item.status !== "saved").map((item) => item.saveId).sort();
  expect(todo).toEqual([otherSession.saveId, r3.saveId].sort());
  await clickWindow(reopened.app, `recovery-item-${otherSession.saveId}`);
  await expectCompare(reopened.app, "recovery-local", markdown(initialBody + "另一次编辑的句子。"));
  expect(await reopened.app.getTextByTestId(`recovery-item-${draft.saveId}`)).toBeNull();
  expect(await reopened.app.getTextByTestId(candidate)).toBeNull();
  const archivedR1 = await requestOnPort<BookRecoveryDetail>(reopened.app, "readRecovery", { saveId: draft.saveId });
  assertRecoveryText(archivedR1.target, markdown(initialBody + draft1));
  const archivedR2 = await requestOnPort<BookRecoveryDetail>(reopened.app, "readRecovery", { saveId: newest.saveId });
  assertRecoveryText(archivedR2.target, target);
  assertFile(sample.official, target);
  expect(fileState(sample.official)).toEqual(afterAdoption);
  expect(reopened.app.readUtilityTripwire().filter((event) => event.kind === "m12_swap_invoke")).toEqual([]);
  writeEvidence(sample.evidence, "draft-recovery.json", { writer, conflict, draft, held, newest, adopted, copies, diskState, afterAdoption,
    todoAfterColdRestart: todo, archivedR1Hash: archivedR1.target.fileHashHex, archivedR2Hash: archivedR2.target.fileHashHex });
}

async function exerciseH2(sample: Sample) {
  const run = await launch(sample, "h2");
  const { app } = run;
  const local = "本机先写一段。";
  const external = "外部稿 Hx，尚未合并。\n\n";
  const latestExternal = "外部稿 H2，后来才写。𠮷\n\n";
  const { conflict, writer } = await beginConflict(sample, run, local, markdown(external));
  const merge = "合并：将待核对线索加进本机稿。";
  await placeCaret(app);
  await insertText(app, merge);
  const merged = markdown(initialBody + local + merge);
  await expectCompare(app, "recovery-local", merged);
  const exported = path.join(sample.root, "已另存.md");
  writeControl(run.controlDir, "export-destination.json", exported);
  await clickWindow(app, "recovery-export");
  await app.waitFor(async () => (await app.getTextByTestId("recovery-export-result"))?.includes("已另存"), "真实 Main 另存已完成");
  assertFile(exported, merged);
  copyObservedFile(sample, exported, "exported-draft.md");
  const exportOriginally = fileState(exported);
  writeControl(run.controlDir, "export-destination.json", exported);
  await clickWindow(app, "recovery-export");
  await app.waitFor(async () => (await app.getTextByTestId("recovery-export-result"))?.includes("EEXIST"), "另存拒绝覆盖现有文件");
  expect(fileState(exported)).toEqual(exportOriginally);
  assertFile(sample.official, markdown(external));

  const h2Writer = externalWrite(sample.official, markdown(latestExternal));
  const diskH2 = fileState(sample.official);
  await clickWindow(app, "recovery-adopt");
  await expectCompare(app, "recovery-official", markdown(latestExternal));
  const refused = await waitReceipt(app, (receipt) => receipt.method === "save" && receipt.status === "conflict" && receipt.saveId !== conflict.saveId,
    "以已看过的 Hx 为基线尝试写回，H2 拒绝覆盖");
  const submitted = app.readUtilityTripwire().find((event) => event.kind === "m12_port_request" && event.saveId === refused.saveId);
  expect(submitted).toMatchObject({ expectedFileHash: sha256(markdown(external)) });
  expect(fileState(sample.official)).toEqual(diskH2);
  await expectCompare(app, "recovery-local", merged);
  const versions = saveRecoveredVersions(sample, refused.saveId, { base: markdown(external), target: merged, external: markdown(latestExternal) });
  const originalHx = await requestOnPort<BookRecoveryDetail>(app, "readRecovery", { saveId: conflict.saveId });
  assertRecoveryText(originalHx.external, markdown(external));
  await app.captureScreenshot("h2-refused-merge-preserved.png");
  await clickWindow(app, "recovery-use-disk");
  await waitBody(app, latestExternal);
  await waitSaveState(app, "disk");
  expect(fileState(sample.official)).toEqual(diskH2);
  expect(app.readUtilityTripwire().filter((event) => event.kind === "m12_swap_invoke")).toEqual([]);
  copyObservedFile(sample, sample.official, "h2-official.md");

  const diskHeader = header.replace("order: 100", "order: 175")
    .replace("# 保留作者注释", "# 外部编辑只改章头\npov: {mode: third_limited, entity: e_boatman}")
    .replace("'未改自定义字段'", "'磁盘上的新自定义字段'")
    .replaceAll("\n", "\r\n")
    .replace("# 外部编辑只改章头\r\n", "# 外部编辑只改章头\n");
  const withDiskHeader = (body: string) => Buffer.concat([bom, Buffer.from(diskHeader + body.replaceAll("\n", "\r\n"))]);
  const bodyEdit = "本机只追加正文。\n";
  await placeCaret(app);
  await insertText(app, bodyEdit);
  const metadata = withDiskHeader(latestExternal);
  const metadataWriter = externalWrite(sample.official, metadata);
  await clickWindow(app, "save-chapter");
  await waitSaveState(app, "draft");
  await clickWindow(app, "compare-recovery-btn");
  await expectCompare(app, "recovery-official", metadata);
  await expectCompare(app, "recovery-local", markdown(latestExternal + bodyEdit));
  // 按窗口端口的发送顺序绑定本次合并，不能用 Node 时钟筛掉渲染进程刚发出的保存。
  const beforeMerge = await app.evalJs<number>("window.__m12.sent.length");
  await clickWindow(app, "recovery-adopt");
  const mergeRequest = await app.waitFor(() => app.evalJs<{ reqId: string; saveId: string; editSeq: number }>(
    `window.__m12.sent.slice(${beforeMerge}).find(item => item.method === 'save')`), "合并触发新的保存请求");
  const metadataAck = await waitReceipt(app, (item) => item.reqId === mergeRequest.reqId,
    "按刚核对的章头保存正文合并稿");
  expect(metadataAck).toMatchObject({ method: "save", status: "saved", saveId: mergeRequest.saveId, editSeq: mergeRequest.editSeq,
    ack: { saveId: mergeRequest.saveId, editSeq: mergeRequest.editSeq } });
  const mergedBody = withDiskHeader(latestExternal + bodyEdit);
  assertFile(sample.official, mergedBody, "局部合并保留磁盘原件的 order、POV、注释、未知字段、BOM 和换行");
  expect(metadataAck.ack?.fileHashHex).toBe(sha256(mergedBody));
  copyObservedFile(sample, sample.official, "body-merge.md");

  await placeCaret(app);
  await chord(app, "z");
  await waitBody(app, latestExternal);
  const undoAck = await waitReceipt(app, (item) => item.method === "save" && item.editSeq > metadataAck.editSeq &&
    item.ack?.fileHashHex === sha256(metadata), "撤销合并前的正文输入后，自动保存沿用磁盘章头");
  assertFile(sample.official, metadata);
  await chord(app, "z", true);
  await waitBody(app, latestExternal + bodyEdit);
  const redoAck = await waitReceipt(app, (item) => item.method === "save" && item.editSeq > undoAck.editSeq &&
    item.ack?.fileHashHex === sha256(mergedBody), "重做正文后，自动保存仍沿用磁盘章头");
  assertFile(sample.official, mergedBody);
  const next = "继续写下一行。";
  await placeCaret(app);
  await insertText(app, next);
  const nextBytes = withDiskHeader(latestExternal + bodyEdit + next);
  const nextAck = await waitFormal(app, nextBytes);
  assertFile(sample.official, nextBytes);
  copyObservedFile(sample, sample.official, "body-merge-next-autosave.md");
  writeEvidence(sample.evidence, "second-external-edit.json", { writer, h2Writer, preservedH2: diskH2, refused, versions, exported: exportOriginally,
    metadataWriter, metadataAck, undoAck, redoAck, nextAck });
}

async function exerciseWriteFailure(sample: Sample, code: "ENOSPC" | "EACCES") {
  const run = await launch(sample, "storage");
  const { app } = run;
  await openBook(app, sample.book);
  const original = fileState(sample.official);
  const suffix = `测试注入 ${code} 后仍有本机稿。`;
  writeControl(run.controlDir, "stage-open-error.json", { code, officialPath: sample.official });
  await placeCaret(app);
  await insertText(app, suffix);
  await clickWindow(app, "save-chapter");
  const failure = await waitReceipt(app, (receipt) => receipt.method === "save" && receipt.status === "failed", `${code} 文件仓可见失败`);
  expect(failure.reasonCode).toBe("write-failed");
  const receipt = await waitReceipt(app, (item) => item.method === "preserveDraft" && item.type === "workspace_ok", "降为已耐久本机稿而非正式保存");
  await waitSaveState(app, "draft");
  expect(await app.evalJs<string>("document.body.innerText")).toContain(code);
  expect(fileState(sample.official)).toEqual(original);
  const copies = saveRecoveredVersions(sample, receipt.saveId, { base: markdown(initialBody), target: markdown(initialBody + suffix) });
  expect(app.readUtilityTripwire().filter((event) => event.kind === "m12_stage_open_error")).toMatchObject([{ code, saveId: failure.saveId }]);
  expect(app.readUtilityTripwire().filter((event) => event.kind === "m12_swap_invoke")).toEqual([]);
  writeEvidence(sample.evidence, "storage-fault.json", { kind: "injected-at-real-utility-fs-open", code, failure, receipt, copies, original });
}

async function leaveWindowForExternalChange({ app, controlDir }: WindowRun) {
  windowCommand(controlDir, "blur");
  try {
    await app.waitFor(async () => app.readMainTripwire().some((event) => event.kind === "m12_window_blur") &&
      await app.evalJs<boolean>("!document.hasFocus() && document.visibilityState === 'hidden'"), "真实窗口失焦并隐藏");
  } catch (error) {
    throw await failWithDiagnostics(app, "leaveWindowForExternalChange", error);
  }
}

async function exerciseCleanRemoval(sample: Sample) {
  const moved = path.join(sample.root, "移出书库的原章.md");
  fs.chmodSync(sample.official, 0o444);
  const records = [];
  for (const action of ["switch", "close"] as const) {
    const run = await launch(sample, `clean-${action}`);
    const { app } = run;
    await openBook(app, sample.book);
    await waitBody(app, initialBody);
    await waitSaveState(app, "disk");
    await leaveWindowForExternalChange(run);
    fs.renameSync(sample.official, moved);
    windowCommand(run.controlDir, "focus");
    await app.waitFor(() => app.evalJs<boolean>(`document.hasFocus() && document.body.innerText.includes('章节文件已不存在或不可用')`),
      "重新聚焦后发现原章已移走");
    if (action === "switch") {
      await clickWindow(app, "chapter-item-ch_other");
      await openChapter(app, "ch_other");
      await waitBody(app, otherBody);
    }
    windowCommand(run.controlDir, "close");
    await waitNativeClosed(run);
    expect(fs.existsSync(sample.official)).toBe(false);
    const original = assertFile(moved, markdown(initialBody));
    const writes = app.readUtilityTripwire().filter((event) => event.kind === "m12_port_request" &&
      (event.method === "save" || event.method === "preserveDraft"));
    expect(writes).toEqual([]);
    await app.close();
    records.push({ action, original, writes, windowEvents: app.readMainTripwire().filter((event) =>
      event.kind === "m12_window_command" || event.kind === "m12_window_closed") });
    fs.renameSync(moved, sample.official);
  }
  writeEvidence(sample.evidence, "clean-removal.json", records);
}

async function exerciseExternalRemoval(sample: Sample, operation: "move" | "delete") {
  const run = await launch(sample, "orphan");
  const { app } = run;
  await openBook(app, sample.book);
  const suffix = "原件消失后仍保全这段本机编辑。";
  const moved = path.join(sample.root, "移出书库的原章.md");
  await placeCaret(app);
  await insertText(app, suffix);
  if (operation === "move") fs.renameSync(sample.official, moved);
  else fs.unlinkSync(sample.official);
  await clickWindow(app, "save-chapter");
  const rejected = await waitReceipt(app, (item) => item.method === "save" && item.type === "workspace_err", "正式章 ID 消失时拒绝自动创建或覆盖");
  expect(rejected.errorCode).toBe("UNKNOWN_CHAPTER_ID");
  const draft = await waitReceipt(app, (item) => item.method === "preserveDraft" && item.type === "workspace_ok", "可耐久取回原基版和本机稿");
  await waitSaveState(app, "draft");
  await clickWindow(app, "compare-recovery-btn");
  const target = markdown(initialBody + suffix);
  await expectCompare(app, "recovery-local", target);
  expect(await app.getTextByTestId("recovery-official")).toBeNull();
  expect(await app.getTextByTestId("recovery-compare")).toContain("磁盘稿不可用");
  expect(await app.getTextByTestId("recovery-adopt")).toBeNull();
  expect(fs.existsSync(sample.official)).toBe(false);
  if (operation === "move") assertFile(moved, markdown(initialBody));
  const copies = saveRecoveredVersions(sample, draft.saveId, { base: markdown(initialBody), target });
  await app.captureScreenshot("missing-official-recovery.png");
  await clickWindow(app, "recovery-later");
  const pending = arm(run, "before-draft-write", sample.official);
  const lastWords = "临走又补一句。";
  await placeCaret(app);
  await insertText(app, lastWords);
  await clickWindow(app, "chapter-item-ch_other");
  const held = await pending.wait();
  expect(held.editSeq).toBeGreaterThan(draft.editSeq);
  expect(await app.getTextByTestId("doc-id")).toBe("ch_main");
  expect(await app.evalJs(`document.querySelector('[data-testid="keep-draft-and-leave"]').disabled`)).toBe(true);
  pending.release();
  const latest = await waitReceipt(app, (item) => item.method === "preserveDraft" && item.saveId === held.saveId &&
    item.type === "workspace_ok", "原件缺失时先耐久保留最后一句");
  const latestCopy = assertFile(String(held.targetPath), markdown(initialBody + suffix + lastWords));
  await clickWindow(app, "keep-draft-and-leave");
  await openChapter(app, "ch_other");
  expect(fs.existsSync(sample.official)).toBe(false);
  writeEvidence(sample.evidence, "external-removal.json", { operation, rejected, draft, copies, latest, latestCopy });
}

function setupGitBook(original: Sample, layout: "subdirectory" | "linked") {
  function git(dir: string, args: string[], input?: string) {
    expect(fs.realpathSync(dir).startsWith(`${scratchRoot}${path.sep}`)).toBe(true);
    const result = spawnSync("/usr/bin/git", ["-C", dir, "-c", "core.hooksPath=/dev/null", ...args], {
      input, encoding: "utf8", timeout: 8000,
      env: { PATH: "/usr/bin:/bin", GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null" },
    });
    expect(result.status, `${args.join(" ")}: ${result.stderr}`).toBe(0);
    return result.stdout.trim();
  }
  const common = path.join(original.root, "git-root");
  fs.mkdirSync(common);
  git(common, ["init", "--quiet", "--template=", "--initial-branch=fixture-main"]);
  // 空树上的固定测试对象；不提交项目文件，两条分支引用完全相同的对象。
  const tree = git(common, ["hash-object", "-w", "-t", "tree", "--stdin"], "");
  const identity = "M1.2 Fixture <fixture@example.invalid> 1234567890 +0000";
  const objectId = git(common, ["hash-object", "-w", "-t", "commit", "--stdin"],
    `tree ${tree}\nauthor ${identity}\ncommitter ${identity}\n\nEmpty fixture\n`);
  for (const branch of ["fixture-main", "first", "second"]) git(common, ["update-ref", `refs/heads/${branch}`, objectId]);
  git(common, ["pack-refs", "--all"]);
  const worktree = layout === "linked" ? path.join(original.root, "linked") : common;
  if (layout === "linked") git(common, ["worktree", "add", "--quiet", worktree, "first"]);
  else git(worktree, ["switch", "--quiet", "first"]);
  const book = path.join(worktree, "book");
  fs.renameSync(original.book, book);
  const inBook = (file: string) => path.join(book, path.relative(original.book, file));
  const sample = { ...original, book, official: inBook(original.official), other: inBook(original.other), cache: inBook(original.cache) };
  const gitDir = git(worktree, ["rev-parse", "--absolute-git-dir"]);
  if (layout === "linked") {
    expect(fs.readFileSync(path.join(worktree, ".git"), "utf8")).toContain(`gitdir: ${gitDir}`);
    expect(fs.existsSync(path.join(gitDir, "commondir"))).toBe(true);
  }
  const headBefore = git(worktree, ["symbolic-ref", "HEAD"]);
  expect(headBefore).toBe("refs/heads/first");
  expect(git(worktree, ["rev-parse", "HEAD"])).toBe(objectId);
  return { git, sample, worktree, gitDir, headBefore, objectId };
}

async function exerciseCleanCheckout(original: Sample) {
  const { git, sample, worktree, headBefore, objectId } = setupGitBook(original, "subdirectory");
  const originals = [sample.official, sample.other].map((file) => ({ file, bytes: fs.readFileSync(file), state: fileState(file) }));
  const records = [];
  for (const action of ["switch", "close"] as const) {
    git(worktree, ["switch", "--quiet", "first"]);
    const run = await launch(sample, action);
    const { app } = run;
    await openBook(app, sample.book);
    await waitBody(app, initialBody);
    await waitSaveState(app, "disk");
    const opened = await waitReceipt(app, (row) => row.method === "read" && row.chapterId === "ch_main",
      "打开原章时取得检出标识");
    expect(opened.checkoutToken).toEqual(expect.any(String));

    await leaveWindowForExternalChange(run);
    git(worktree, ["switch", "--quiet", "second"]);
    const headAfter = git(worktree, ["symbolic-ref", "HEAD"]);
    expect(headAfter).toBe("refs/heads/second");
    expect(git(worktree, ["rev-parse", "HEAD"])).toBe(objectId);
    windowCommand(run.controlDir, "focus");
    const reread = await waitReceipt(app, (row) => row.method === "read" && row.chapterId === "ch_main" &&
      row.checkoutToken !== opened.checkoutToken, "回焦后从另一检出重读同一章");
    expect(reread.checkoutToken).toEqual(expect.any(String));
    expect(reread.fileHashHex).toBe(opened.fileHashHex);

    if (action === "switch") await clickWindow(app, "chapter-item-ch_other");
    else windowCommand(run.controlDir, "close");
    const outcome = await app.waitFor(async () => {
      if (action === "close" && app.readMainTripwire().some((row) => row.kind === "m12_window_closed")) return "closed";
      if (action === "switch" && await app.getTextByTestId("doc-id") === "ch_other") return "switched";
      const rejected = app.readUtilityTripwire().some((row) => row.kind === "m12_port_prepared" &&
        row.method === "preserveDraft" && row.editSeq === 0 && row.errorCode === "INVALID_SAVE_REQUEST");
      if (rejected && await app.evalJs<boolean>(`document.querySelector('[data-testid="keep-draft-and-leave"]')?.disabled === true`)) return "blocked";
      return null;
    }, `未编辑会话的离开结果（${action}）`);
    if (outcome === "switched") await waitBody(app, otherBody);
    if (outcome !== "closed") await app.captureScreenshot(`${outcome}.png`);

    const files = originals.map(({ file, bytes, state }) => {
      expect(fileState(file)).toEqual(state);
      return assertFile(file, bytes);
    });
    const writes = app.readUtilityTripwire().filter((row) => (row.kind === "m12_port_request" || row.kind === "m12_port_prepared") &&
      (row.method === "save" || row.method === "preserveDraft"));
    records.push({ action, outcome, headBefore, headAfter, objectId, opened, reread, files, writes,
      windowEvents: app.readMainTripwire().filter((row) => row.kind.startsWith("m12_window_")) });
    await app.close();
  }
  for (const { file } of originals) fs.copyFileSync(file, path.join(sample.evidence, path.basename(file)));
  const recoveryBooks = path.join(sample.userData, "recovery/books");
  const recoveryEntries = fs.existsSync(recoveryBooks) ? fs.readdirSync(recoveryBooks) : [];
  writeEvidence(sample.evidence, "clean-checkout.json", { records, recoveryEntries });
  expect(records.map(({ outcome }) => outcome)).toEqual(["switched", "closed"]);
  expect(records.flatMap(({ writes }) => writes)).toEqual([]);
  expect(recoveryEntries).toEqual([]);
}

async function exerciseCheckoutMetadata(original: Sample, layout: "subdirectory" | "linked") {
  const { git, sample, worktree, gitDir, headBefore, objectId } = setupGitBook(original, layout);
  const { app } = await launch(sample, layout);
  await openBook(app, sample.book);
  // 先聚焦并固定编辑会话。换分支后再抢回焦点会触发干净会话的磁盘重读，测到的就成了新检出。
  await placeCaret(app);
  const before = fileState(sample.official);
  git(worktree, ["switch", "--quiet", "second"]);
  const headAfter = git(worktree, ["symbolic-ref", "HEAD"]);
  expect(headAfter).toBe("refs/heads/second");
  expect(git(worktree, ["rev-parse", "HEAD"])).toBe(objectId);
  expect(fileState(sample.official)).toEqual(before);
  const suffix = "分支身份变了，章字节没变。";
  await insertText(app, suffix);
  const blocked = await waitReceipt(app, (item) => item.method === "save" && item.status === "conflict", "自动保存不能越过不同检出身份");
  expect(blocked.reasonCode).toBe("checkout-changed");
  const draft = await waitReceipt(app, (item) => item.method === "preserveDraft" && item.type === "workspace_ok", "保持原归属的本机恢复稿");
  await waitSaveState(app, "draft");
  expect(fileState(sample.official)).toEqual(before);
  expect(app.readUtilityTripwire().filter((event) => event.kind === "m12_swap_invoke")).toEqual([]);
  const recovery = await requestOnPort<BookSaveResult>(app, "recover", { saveId: blocked.saveId });
  expect(recovery).toMatchObject({ status: "conflict", reasonCode: "checkout-changed", currentOfficialHashHex: before.sha256, ack: null });
  const copies = saveRecoveredVersions(sample, draft.saveId, { base: markdown(initialBody), target: markdown(initialBody + suffix) });
  writeEvidence(sample.evidence, "same-hash-checkout.json", { layout, fixtureKind: "isolated git switch; packed refs; exact same empty test object",
    worktree, gitDir, headBefore, headAfter, sameObjectId: objectId, before, blocked, recovery, draft, copies });
}

async function exerciseCreateReplay(original: Sample) {
  const { git, sample, worktree, headBefore, objectId } = setupGitBook(original, "subdirectory");
  const first = await launch(sample, "create-prepared");
  await openBook(first.app, sample.book);
  const opened = await requestOnPort<BookChapterDocument>(first.app, "read", { id: "ch_main" });
  const request: BookCreateChapterRequest = {
    mountId: opened.mountId, volumeId: "v_one", saveId: randomUUID(), editSeq: 1, title: "重送的新章",
  };
  const created = await requestOnPort<BookCreateChapterResult>(first.app, "createChapter", request);
  expect(created).toMatchObject({ status: "saved", saveId: request.saveId });
  const preparedDir = sessionDir(sample, request.saveId);
  const official = path.join(sample.book, created.relPath);
  const expected = fs.readFileSync(official);
  await quitClean(first);

  // 仅在隔离夹具中保留真实准备记录，复现正式文件与结果均尚未发布的重送入口。
  fs.unlinkSync(official);
  const resultPath = path.join(preparedDir, "result.json");
  fs.unlinkSync(resultPath);
  const journal = fileState(path.join(preparedDir, "journal.json"));
  const originalChapter = fileState(sample.official);
  git(worktree, ["switch", "--quiet", "second"]);
  const headAfter = git(worktree, ["symbolic-ref", "HEAD"]);
  expect(headAfter).toBe("refs/heads/second");
  expect(git(worktree, ["rev-parse", "HEAD"])).toBe(objectId);
  const { app } = await launch(sample, "create-reconnected");
  await openBook(app, sample.book);
  const current = await requestOnPort<BookChapterDocument>(app, "read", { id: "ch_main" });
  expect(current.checkoutToken).not.toBe(opened.checkoutToken);
  const retry = { ...request, mountId: current.mountId };
  const blocked = await requestOnPort<BookCreateChapterResult>(app, "createChapter", retry);
  expect(blocked).toMatchObject({ status: "indeterminate", reasonCode: "checkout-changed", saveId: request.saveId, fileHashHex: null });
  expect(fs.existsSync(official)).toBe(false);
  expect(fs.existsSync(resultPath)).toBe(false);
  expect(fileState(path.join(preparedDir, "journal.json"))).toEqual(journal);

  git(worktree, ["switch", "--quiet", "first"]);
  const manifest = path.join(sample.book, "outline.yaml");
  const originalManifest = fs.readFileSync(manifest, "utf8");
  fs.writeFileSync(manifest, originalManifest.replace("id: book_m12", "id: book_replacement"));
  const wrongBook = await requestOnPort<BookCreateChapterResult>(app, "createChapter", retry);
  expect(wrongBook).toMatchObject({ status: "indeterminate", reasonCode: "path-changed", fileHashHex: null });
  expect(fs.existsSync(official)).toBe(false);
  expect(fs.existsSync(resultPath)).toBe(false);
  fs.writeFileSync(manifest, originalManifest);
  const restored = await requestOnPort<BookCreateChapterResult>(app, "createChapter", retry);
  expect(restored).toMatchObject({ status: "saved", chapterId: created.chapterId, saveId: request.saveId, fileHashHex: sha256(expected) });
  assertFile(official, expected);
  expect(fileState(sample.official)).toEqual(originalChapter);
  writeEvidence(sample.evidence, "create-replay.json", { headBefore, headAfter, objectId, created, journal, blocked, wrongBook, restored });
}

async function exerciseEarlierReply(sample: Sample) {
  const run = await launch(sample, "older-ack");
  const { app } = run;
  await openBook(app, sample.book);
  const old = arm(run, "before-reply", sample.official);
  const first = "旧版本已发送。";
  const latest = "新版本还在编辑。";
  await placeCaret(app);
  await insertText(app, first);
  await clickWindow(app, "save-chapter");
  const oldGate = await old.wait();
  const next = arm(run, "before-reply", sample.official);
  await placeCaret(app);
  await insertText(app, latest);
  await waitBody(app, initialBody + first + latest);
  const latestEdit = (await inputEvents(app)).find((event) => event.type === "input" && event.data === latest)!;
  old.release();
  const oldReceipt = await waitFormal(app, markdown(initialBody + first));
  const newGate = await next.wait();
  expect(newGate.editSeq).toBeGreaterThan(oldReceipt.editSeq);
  expect(await readSaveState(app)).not.toBe("saved");
  const transitions = await app.evalJs<Array<{ before: string; state: string; epochMs: number }>>("window.__m12.states");
  expect(transitions.filter((event) => event.epochMs >= latestEdit.epochMs && [event.before, event.state].includes("saved"))).toEqual([]);
  next.release();
  const expected = markdown(initialBody + first + latest);
  const newest = await waitFormal(app, expected);
  await waitSaveState(app, "saved");
  assertFile(sample.official, expected);
  writeEvidence(sample.evidence, "out-of-date-ack.json", { oldGate, latestEdit, oldReceipt, transitions, newGate, newest });
}

async function exerciseComposing(sample: Sample) {
  const run = await launch(sample, "synthetic-ime");
  const { app } = run;
  await openBook(app, sample.book);
  const earlier = arm(run, "before-reply", sample.official);
  const savedPrefix = "已确认的前一句。";
  await placeCaret(app);
  await insertText(app, savedPrefix);
  await clickWindow(app, "save-chapter");
  const held = await earlier.wait();
  await placeCaret(app);
  const imeSet = (text: string) => app.sendCdp("Input.imeSetComposition", { text, selectionStart: text.length, selectionEnd: text.length });
  await imeSet("weiqueren");
  await waitSaveState(app, "composition");
  await waitBody(app, initialBody + savedPrefix + "weiqueren");
  earlier.release();
  const duringComposition = await waitFormal(app, markdown(initialBody + savedPrefix));
  expect(duringComposition.saveId).toBe(held.saveId);
  await delay(1150);
  expect(await readSaveState(app)).toBe("composition");
  assertFile(sample.official, markdown(initialBody + savedPrefix));
  expect(app.readUtilityTripwire().filter((event) => event.kind === "m12_port_request" && event.method === "save")).toHaveLength(1);
  await app.captureScreenshot("synthetic-composition-old-ack.png");
  await imeSet("");
  await waitBody(app, initialBody + savedPrefix);
  await waitSaveState(app, "saved");
  await placeCaret(app);
  await imeSet("wanchao");
  await waitSaveState(app, "composition");
  await insertText(app, "晚潮");
  await waitBody(app, initialBody + savedPrefix + "晚潮");
  await chord(app, "s");
  const confirmed = await waitFormal(app, markdown(initialBody + savedPrefix + "晚潮"));
  await waitSaveState(app, "saved");
  assertFile(sample.official, markdown(initialBody + savedPrefix + "晚潮"));
  const events = await inputEvents(app);
  expect(events.filter((event) => event.type === "compositionstart")).toHaveLength(2);
  expect(events.filter((event) => event.type === "compositionend")).toHaveLength(2);
  writeEvidence(sample.evidence, "composition.json", { inputClass: "CDP imeSetComposition + insertText; not macOS native IME",
    duringComposition, confirmed, events });
}

async function exerciseNetworkControl(sample: Sample) {
  const requests: Array<{ url: string | undefined; epochMs: number }> = [];
  const server = createServer((req, res) => {
    requests.push({ url: req.url, epochMs: epochNow() });
    res.setHeader("Content-Type", "text/plain");
    res.end("loopback-only");
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  try {
    const address = server.address();
    if (address === null || typeof address === "string") throw new Error("本机 HTTP 对照未监听 TCP 端口");
    const url = `http://127.0.0.1:${address.port}/m12-positive-control`;
    const run = await launch(sample, "network-control", url);
    await openBook(run.app, sample.book);
    await run.app.waitFor(async () => {
      const probes = [...run.app.readMainTripwire(), ...run.app.readUtilityTripwire()];
      return probes.filter((event) => event.kind === "m12_network_control_received").length === 3;
    }, "主进程 Node、Chromium session、utility Node 的回环正向对照");
    const mainNetwork = run.app.readMainTripwire().filter((event) => event.kind === "m12_network");
    const utilityNetwork = run.app.readUtilityTripwire().filter((event) => event.kind === "m12_network");
    expect(mainNetwork).toEqual(expect.arrayContaining([
      expect.objectContaining({ layer: "node-socket", host: "127.0.0.1", permitted: true }),
      expect.objectContaining({ layer: "chromium-session", origin: new URL(url).origin, permitted: true }),
    ]));
    expect(utilityNetwork).toEqual(expect.arrayContaining([
      expect.objectContaining({ layer: "node-socket", host: "127.0.0.1", permitted: true }),
    ]));
    expect(requests.map((req) => req.url)).toEqual(Array(3).fill("/m12-positive-control"));
    await run.app.sendCdp("Page.reload", { ignoreCache: true });
    const rendererProbe = await run.app.waitFor(() => run.network.find((event) => event.url.startsWith("file:") && event.url.includes("renderer/index.html")),
      "CDP Network 可观测真实 renderer 文档请求");
    writeEvidence(sample.evidence, "positive-loopback-network.json", { requests, mainNetwork, utilityNetwork, rendererProbe });
  } finally {
    await new Promise<void>((resolve, reject) => server.close((error) => { if (error) reject(error); else resolve(); }));
  }
}

function percentile95(samples: number[]) {
  const sorted = samples.toSorted((a, b) => a - b);
  return sorted[Math.ceil(0.95 * samples.length) - 1]!;
}

async function exercisePerformance(sample: Sample) {
  const { app, network } = await launch(sample, "performance");
  await openBook(app, sample.book);
  await waitIndexReady(app);
  expect(fs.statSync(sample.cache).isFile()).toBe(true);
  await placeCaret(app);
  const sampleTexts = [..."江水连天夜潮入梦惊起孤舟一灯照尽归人踏过旧桥无声"];
  const raw: Array<{ inputToFrameMs: number; inputToNextFrameMs: number; flushToVerifiedReceiptMs: number }> = [];
  let body = initialBody;
  for (const [index, char] of sampleTexts.entries()) {
    body += char;
    const input = await measureInput(app, char, body);
    expect(input.event.trust).toBe(true);
    expect(input.event.composing).toBe(false);
    await clickWindow(app, "save-chapter");
    const bytes = markdown(body);
    const receipt = await waitFormal(app, bytes);
    await waitSaveState(app, "saved");
    const flushClick = (await inputEvents(app)).findLast((event) => event.type === "click" && event.id === "save-chapter")!;
    expect(flushClick.trust).toBe(true);
    const durable = app.readUtilityTripwire().find((event) => event.kind === "m12_port_prepared" && event.saveId === receipt.saveId);
    expect(durable).toMatchObject({ reqId: receipt.reqId, resultDurable: true, ack: receipt.ack });
    const verified = assertFile(sample.official, bytes);
    const persisted = JSON.parse(fs.readFileSync(String(durable!.resultPath), "utf8")) as BookSaveResult;
    expect(persisted.ack).toEqual(receipt.ack);
    expect(persisted.status).toBe("saved");
    const sampleTiming = {
      inputToFrameMs: input.firstMatchingFrameEpochMs - input.event.epochMs,
      inputToNextFrameMs: input.nextFrameEpochMs - input.event.epochMs,
      flushToVerifiedReceiptMs: receipt.receivedEpochMs - flushClick.epochMs,
    };
    expect(receipt.epochMs).toBeGreaterThanOrEqual(flushClick.epochMs);
    expect(sampleTiming.inputToFrameMs).toBeGreaterThanOrEqual(0);
    expect(sampleTiming.flushToVerifiedReceiptMs).toBeGreaterThanOrEqual(0);
    fs.appendFileSync(path.join(sample.evidence, "raw-timing.ndjson"), `${JSON.stringify({
      number: index + 1, inputSource: "CDP Input.insertText; synthetic, not macOS native IME", input, flushClick,
      receipt, durableResult: durable, officialVerified: verified, independentlyVerifiedAtEpochMs: epochNow(), ...sampleTiming,
    })}\n`);
    raw.push(sampleTiming);
    await placeCaret(app);
  }
  const input95 = percentile95(raw.map((item) => item.inputToFrameMs));
  const frame95 = percentile95(raw.map((item) => item.inputToNextFrameMs));
  const flush95 = percentile95(raw.map((item) => item.flushToVerifiedReceiptMs));
  const mainProbe = app.readMainTripwire();
  const utilityProbe = app.readUtilityTripwire();
  expect(mainProbe).toContainEqual(expect.objectContaining({ kind: "m12_network_probe_ready", layers: ["chromium-session"] }));
  expect(utilityProbe).toContainEqual(expect.objectContaining({ kind: "m12_network_probe_ready", layers: ["node-socket", "node-dgram"] }));
  const attempted = [...mainProbe, ...utilityProbe].filter((event) => event.kind === "m12_network");
  const rendererNetwork = network.filter((event) => /^(https?|wss?):/.test(event.url));
  writeEvidence(sample.evidence, "timing-and-network-summary.json", {
    sampleCount: raw.length, p95Method: "nearest rank", clocks: "renderer capture-phase event timestamp to matching visible rAF DOM; next rAF recorded as a separate presentation opportunity, not physical scan-out",
    flushStart: "capture-phase timestamp of real renderer Save click immediately before flush() handler, not the idle timer or observer polling",
    flushEnd: "matching MessagePort receipt observed in renderer, independently matched to real result.json fsync/rename/directory fsync and exact author-file bytes; independent filesystem comparison is not added to latency",
    syntheticInputP95Ms: input95, nextFrameP95Ms: frame95, inputTargetMs: 50, syntheticInputMet: input95 <= 50,
    nativeImeAcceptance: "pending, synthetic cannot qualify native p95", flushP95Ms: flush95, flushTargetMs: 500,
    networkCoverage: "real Renderer CDP Network, Electron default-session webRequest, Node Socket/Dgram in Main and utility; no claim of an OS-wide network capture",
    attempted, rendererNetwork, cacheExists: fs.existsSync(sample.cache),
  });
  expect(fs.statSync(sample.cache).isFile()).toBe(true);
  expect(attempted).toEqual([]);
  expect(rendererNetwork).toEqual([]);
  expect(flush95).toBeLessThanOrEqual(500);
}

const macDescribe = process.platform === "darwin" ? describe : describe.skip;
macDescribe("M1.2 真实 Electron 单章桌面验收", () => {
  beforeAll(() => {
    // 旧的第 2 步产物不会创建本切片正式证据，也不会被启动。
    const files = ["renderer/app.js", "preload/index.cjs", "main/index.js", "utility/engine-entry.js", "native/rename-swap"];
    const built = files.map((rel) => fs.readFileSync(path.join(desktopRoot, "dist", rel)));
    expect(built[0]!.toString()).toContain("chapter-title-input");
    expect(built[0]!.toString()).toContain("save-chapter");
    expect(built[1]!.toString()).toContain("onLeaveRequest");
    const disk = spawnSync("/bin/df", ["-P", repoRoot], { encoding: "utf8" });
    expect(disk.status, disk.stderr).toBe(0);
    const volume = disk.stdout.trim().split("\n").at(-1)!.split(/\s+/)[0]!;
    const diskInfo = spawnSync("/usr/sbin/diskutil", ["info", volume], { encoding: "utf8" });
    expect(diskInfo.status, diskInfo.stderr).toBe(0);
    expect(diskInfo.stdout).toMatch(/File System Personality:\s+APFS/);
    const runId = `${new Date().toISOString().replaceAll(/[:.]/g, "-")}-${randomUUID().slice(0, 8)}`;
    evidenceRoot = path.join(desktopEvidence("m1-2-desktop-acceptance"), runId);
    fs.mkdirSync(evidenceRoot, { recursive: true });
    scratchRoot = fs.realpathSync(fs.mkdtempSync(path.join(path.dirname(repoRoot), "zhibi-m12-desktop-")));
    Object.assign(provenance, {
      runId, version: 1, environment: { platform: process.platform, release: os.release(), arch: process.arch, node: process.version,
        stDev: fs.statSync(repoRoot).dev, volume: diskInfo.stdout.split("\n").filter((line) =>
          /Device Node:|Volume UUID:|Mount Point:|File System Personality:/.test(line)).map((line) => line.trim()) },
      build: Object.fromEntries(files.map((file, index) => [file, sha256(built[index]!)])),
      oracleIsolation: "H0/H1/Hx expected bytes are in the observer; independent writer receives external bytes via stdin; recovery gets only saveId over the actual port and the already-mounted app's persistent files; no fixture byte/path supplied",
      nativeIme: { verified: false, reason: "CDP insertText / imeSetComposition are not a real macOS input source" },
    });
    writeEvidence(evidenceRoot, "build-and-volume.json", provenance);
  });

  afterEach(async () => {
    for (const app of running) await app.close();
    running.clear();
  });
  afterAll(() => {
    if (evidenceRoot !== undefined) writeEvidence(evidenceRoot, "automated-checks.json", { ...provenance, cases: caseResults });
    if (scratchRoot !== undefined) fs.rmSync(scratchRoot, { recursive: true });
  });

  function acceptance(name: string, title: string, run: (sample: Sample) => Promise<void>) {
    it(`${name}：${title}`, async () => {
      const sample = createSample(name);
      try {
        await run(sample);
        caseResults[name] = { passed: true };
      } catch (error) {
        caseResults[name] = { passed: false, error: String(error) };
        throw error;
      } finally {
        writeEvidence(sample.evidence, "check-result.json", caseResults[name]);
      }
    });
  }

  acceptance("staged", "暂存文件和目录 fsync 后硬终止，冷启动不得报保存", (sample) => exerciseCrash(sample, "staged"));
  acceptance("external-swap", "最后核对后换入 Hx，实际交换返回且未转存，整应用冷启找回 Hx", (sample) => exerciseCrash(sample, "external-swap"));
  acceptance("reply", "耐久结果已准备但未发送 ACK，硬终止后热重连补同一 saveId", (sample) => exerciseCrash(sample, "reply"));
  acceptance("missing", "移除唯一实际换出件，整应用冷启动报告 Indeterminate", (sample) => exerciseCrash(sample, "missing"));
  acceptance("writing", "真实新建、关窗重开、改题/撤销/重做、切章、快捷键和逐字节保真", exerciseWriting);
  acceptance("trial-title", "清空章题停一秒后改题，末句号加 ⌘S，立即切章并返回原文件", exerciseTrialWriting);
  acceptance("clean-move", "未编辑的只读原件被移走，重新聚焦后可切章和关窗", exerciseCleanRemoval);
  acceptance("scheduling", "停笔约 1 秒、不断笔约 5 秒分别自动保存", exerciseScheduling);
  acceptance("leaving", "切书、关窗和退出均等待最新耐久回执", exerciseLeaving);
  acceptance("older-ack", "旧编辑序号回执不能标记正在继续编辑的新版本", exerciseEarlierReply);
  acceptance("synthetic-ime", "CDP 合成组字的取消、确认和迟到回执对照（非原生 IME）", exerciseComposing);
  acceptance("cold-draft", "冷启动采用 R2 后收起被覆盖的待办，保留其他会话和更晚稿件", exerciseDraftRecovery);
  acceptance("h2", "合并期间 H2 抢先写入、另存无覆盖与采用磁盘稿", exerciseH2);
  acceptance("storage-full", "实际 utility 暂存 FS 边界注入 ENOSPC", (sample) => exerciseWriteFailure(sample, "ENOSPC"));
  acceptance("storage-permission", "实际 utility 暂存 FS 边界注入 EACCES", (sample) => exerciseWriteFailure(sample, "EACCES"));
  acceptance("external-move", "章文件被外部移走仍可取回基版与本机稿", (sample) => exerciseExternalRemoval(sample, "move"));
  acceptance("external-delete", "章文件被外部删除时不悄悄重建，恢复稿仍可读", (sample) => exerciseExternalRemoval(sample, "delete"));
  acceptance("clean-checkout", "未编辑会话在同哈希 Git 换分支后可切章和关窗", exerciseCleanCheckout);
  acceptance("checkout-subdirectory", "同哈希分支元数据变化，书在仓库子目录内", (sample) => exerciseCheckoutMetadata(sample, "subdirectory"));
  acceptance("checkout-linked", "同哈希分支元数据变化，经 worktree 指针与 commondir", (sample) => exerciseCheckoutMetadata(sample, "linked"));
  acceptance("create-replay", "同一新章请求换分支或换书身份不补写，原检出可认回请求", exerciseCreateReplay);
  acceptance("network-control", "真实 Main/utility/Chromium 回环正向对照", exerciseNetworkControl);
  acceptance("refocus", "窗口隐藏后恢复前台，再定位输入一次并核对耐久回执", async (sample) => {
    const run = await launch(sample, "refocus");
    const { app } = run;
    await openBook(app, sample.book);
    await leaveWindowForExternalChange(run);
    await placeCaret(app);
    expect(await app.evalJs('document.visibilityState === "visible" && document.hasFocus()')).toBe(true);
    const text = "橹声又近了。";
    await insertText(app, text);
    await waitBody(app, initialBody + text);
    const inputs = (await inputEvents(app)).filter((item) => item.editor && item.type === "input");
    expect(inputs).toMatchObject([{ data: text, trust: true }]);
    await clickWindow(app, "save-chapter");
    const bytes = markdown(initialBody + text);
    const receipt = await waitFormal(app, bytes);
    expect(receipt).toMatchObject({ status: "saved", ack: { saveId: receipt.saveId, editSeq: receipt.editSeq } });
    writeEvidence(sample.evidence, "refocus.json", { inputs, receipt, official: assertFile(sample.official, bytes) });
    await quitClean(run);
  });
  acceptance("p95", "有身份的输入和耐久回执原始样本，无索引、无云传输", exercisePerformance);
});
