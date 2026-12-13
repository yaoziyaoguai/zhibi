import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import fs from "node:fs";
import path from "node:path";
import { createInterface } from "node:readline";
import { expect, it } from "vitest";
import { chapterBodyExpression, desktopRoot, launchDesktopWindow, repoRoot, sleep, type DesktopHarness } from "./support/desktop-harness.js";
import { clickWindow, inputEvents, installRendererObserver, openBook, openChapter, placeCaret, waitBody, waitSaveState, windowCommand } from "./support/m12-window.js";

const nativeRun = process.platform === "darwin" && process.env.ZHIBI_RUN_NATIVE_IME === "1";

interface NativeDisplaySample {
  data: string;
  keyAt: number;
  endAt: number;
  firstFrame: number;
  nextFrame: number;
}

it.runIf(nativeRun)("目标机 Apple 拼音改题、取消、确认，末标点切章重开及同钟延迟采样", async () => {
  const sampleRoot = fs.mkdtempSync(path.join(path.dirname(repoRoot), "zhibi-m1-2-native-ime-"));
  const evidence = path.join(repoRoot, ".project-workflow/m1-2-native-ime", path.basename(sampleRoot));
  fs.mkdirSync(evidence, { recursive: true });
  const book = path.join(sampleRoot, "book");
  const vol = path.join(book, "manuscript", "v_one");
  const chapter = path.join(vol, "写作.md");
  const head = "---\nid: ch_main\norder: 100\ntitle: 写作\n---\n";
  const base = head + "开始：";
  fs.mkdirSync(vol, { recursive: true });
  fs.writeFileSync(chapter, base);
  fs.writeFileSync(path.join(vol, "转场.md"), "---\nid: ch_other\norder: 200\ntitle: 转场\n---\n另一章。");
  fs.writeFileSync(path.join(book, "outline.yaml"), "format: zhibi-book\nformatVersion: 1\nid: book_native_ime\ntitle: 隔离样书\nvolumes: [{id: v_one, title: 第一卷}]\nforeshadows: []\n");
  const homeDir = path.join(sampleRoot, "home");
  const controlDir = path.join(sampleRoot, "control");
  fs.mkdirSync(homeDir);
  fs.mkdirSync(controlDir);
  const exe = path.join(sampleRoot, "native-ime-driver");
  const build = spawnSync("/usr/bin/swiftc", [path.join(desktopRoot, "test/support/native-ime-driver.swift"), "-o", exe], { encoding: "utf8" });
  fs.writeFileSync(path.join(evidence, "swiftc.log"), build.stderr);
  expect(build.status).toBe(0);
  const launchOptions = { evidenceDir: evidence, userDataDir: path.join(sampleRoot, "userData"),
    observationFile: path.join(evidence, "observation.ndjson"), dialogQueueFile: path.join(sampleRoot, "dialog.json"),
    m12: { homeDir, controlDir },
  };
  const app = await launchDesktopWindow(launchOptions);
  let reopened: DesktopHarness | null = null;
  const driverEvents: Array<Record<string, string>> = [];
  let driver: ReturnType<typeof spawn> | null = null;
  let driverExit: Promise<unknown[]> | null = null;
  let events: Awaited<ReturnType<typeof inputEvents>> | undefined;
  const samples: NativeDisplaySample[] = [];
  let passed = false;
  let expectedTitle = "写作";
  let expected = "开始：";
  let outcome: string | null = null;
  try {
    await installRendererObserver(app);
    await openBook(app, book);
    const main = app.readMainTripwire().find((event) => event.kind === "tripwire_start");
    expect(main).toBeDefined();
    driver = spawn(exe, [String(main!.pid)], { stdio: ["pipe", "pipe", "pipe"], env: { PATH: "/usr/bin:/bin" } });
    driverExit = once(driver, "exit");
    const logs = createInterface({ input: driver.stdout! });
    logs.on("line", (line) => driverEvents.push(JSON.parse(line) as Record<string, string>));
    driver.stderr!.on("data", (bytes: Buffer) => fs.appendFileSync(path.join(evidence, "driver.stderr"), bytes));
    function currentDriverError() {
      const error = driverEvents.find((entry) => entry.event === "error");
      if (error !== undefined) throw new Error(error.message);
      if (driver!.exitCode !== null || driver!.signalCode !== null) {
        throw new Error(`原生输入驱动提前退出（code=${driver!.exitCode}, signal=${driver!.signalCode}）`);
      }
    }
    await app.waitFor(() => { currentDriverError(); return driverEvents.some((entry) => entry.event === "ready"); }, "真实 Apple 拼音已选中");

    async function keys(line: string) {
      const before = driverEvents.length;
      driver!.stdin!.write(`${line}\n`);
      await app.waitFor(() => { currentDriverError(); return driverEvents.slice(before).some((entry) => entry.event === "keys"); }, `Quartz 发送 ${line}`);
    }
    const titleSelector = '[data-testid="chapter-title-input"]';
    const titleValue = (window: DesktopHarness) => window.evalJs<string>(`document.querySelector(${JSON.stringify(titleSelector)}).value`);
    await clickWindow(app, "chapter-title-input");
    await app.evalJs(`document.querySelector(${JSON.stringify(titleSelector)}).select()`);
    const titleStart = (await inputEvents(app)).length;
    await keys("n i");
    await waitSaveState(app, "composition");
    expect(fs.readFileSync(chapter, "utf8")).toBe(base);
    await keys("space");
    const renamed = await app.waitFor(async () => (await inputEvents(app)).slice(titleStart).find((event) =>
      event.id === "chapter-title-input" && event.type === "compositionend" && event.trust && /^\p{Unified_Ideograph}+$/u.test(event.data ?? "")),
    "原生拼音确认章题");
    expect((await inputEvents(app)).slice(titleStart).some((event) =>
      event.id === "chapter-title-input" && event.type === "compositionstart" && event.trust)).toBe(true);
    expectedTitle = renamed.data!;
    const renamedHead = head.replace("title: 写作", `title: ${expectedTitle}`);
    await app.waitFor(async () => await titleValue(app) === expectedTitle, "原生改题后匹配可见文本");
    await keys("cmd-s");
    await waitSaveState(app, "saved");
    expect(fs.readFileSync(chapter, "utf8")).toBe(renamedHead + expected);

    await placeCaret(app);
    const start = (await inputEvents(app)).length;
    await keys("n i");
    await waitSaveState(app, "composition");
    await sleep(1200);
    expect(fs.readFileSync(chapter, "utf8")).toBe(renamedHead + expected);
    await keys("escape");
    const canceled = await app.waitFor(async () => (await inputEvents(app)).slice(start)
      .find((event) => event.editor && event.type === "compositionend" && event.trust), "原生输入法取消组合");
    expect(canceled.data).toBe("");
    await waitSaveState(app, "saved");
    expect(await app.evalJs(chapterBodyExpression)).toBe(expected);
    expect(fs.readFileSync(chapter, "utf8")).toBe(renamedHead + expected);

    await app.evalJs(`(() => {
      const timing = window.__nativeTiming = { active: null, samples: [] };
      document.addEventListener('keydown', event => {
        const active = timing.active;
        if (!active || active.keyAt !== null || !event.isTrusted || !event.target.closest('.cm-content')) return;
        if (event.code === 'Space' || event.key === ' ' || (event.isComposing && event.key === 'Process')) {
          active.keyAt = event.timeStamp;
        }
      }, true);
      document.addEventListener('compositionend', event => {
        const active = timing.active;
        const content = event.target.closest('.cm-content');
        if (!active || !event.isTrusted || !content || !/\\p{Unified_Ideograph}/u.test(event.data)) return;
        const endAt = event.timeStamp;
        const expectedText = active.before + event.data;
        const render = () => {
          if (performance.now() - endAt > 1000) return;
          if (document.visibilityState !== 'visible' || !content.checkVisibility() ||
              ${chapterBodyExpression} !== expectedText) { requestAnimationFrame(render); return; }
          const firstFrame = performance.now();
          requestAnimationFrame(() => {
            timing.samples.push({ data: event.data, keyAt: active.keyAt, endAt, firstFrame, nextFrame: performance.now() });
            timing.active = null;
          });
        };
        requestAnimationFrame(render);
      }, true);
    })()`);
    for (let i = 0; i < 25; i += 1) {
      const from = (await inputEvents(app)).length;
      await keys(i % 2 === 0 ? "n i" : "h a o");
      await waitSaveState(app, "composition");
      const armedAt = await app.evalJs<number>(`(() => {
        window.__nativeTiming.active = { before: ${JSON.stringify(expected)}, keyAt: null };
        return performance.now();
      })()`);
      await keys("space");
      const confirmed = await app.waitFor(async () => (await inputEvents(app)).slice(from)
        .find((event) => event.editor && event.type === "compositionend" && event.trust && /\p{Unified_Ideograph}/u.test(event.data ?? "")), "系统拼音确认中文候选");
      expected += confirmed.data;
      const batch = (await inputEvents(app)).slice(from);
      expect(batch.some((event) => event.editor && event.type === "compositionstart" && event.trust)).toBe(true);
      const sample = await app.waitFor(() => app.evalJs<NativeDisplaySample | null>(`window.__nativeTiming.samples[${i}] ?? null`),
        "确认文字在可见帧中逐字匹配");
      expect(sample.data).toBe(confirmed.data);
      expect(sample.keyAt, "必须在应用内观测到真实确认按键").not.toBeNull();
      expect(sample.keyAt).toBeGreaterThanOrEqual(armedAt);
      expect(sample.keyAt).toBeLessThanOrEqual(sample.firstFrame);
      samples.push(sample);
      expect(await app.evalJs(chapterBodyExpression)).toBe(expected);
    }
    await keys("period");
    expected += "。";
    await waitBody(app, expected);
    await clickWindow(app, "chapter-item-ch_other");
    await openChapter(app, "ch_other");
    expect(fs.readFileSync(chapter, "utf8")).toBe(renamedHead + expected);
    expect(fs.readdirSync(vol).sort()).toEqual(["写作.md", "转场.md"].sort());
    events = await inputEvents(app);
    driver.stdin!.end("done\n");
    await driverExit;
    const restored = driverEvents.find((row) => row.event === "restored");
    expect(restored?.status).toBe("0");
    expect(restored?.actual).toBe(restored?.source);

    windowCommand(controlDir, "quit");
    await app.waitFor(async () => app.child.exitCode === 0, "原生输入窗口正常退出");
    const reopenEvidence = path.join(evidence, "reopened");
    fs.mkdirSync(reopenEvidence);
    reopened = await launchDesktopWindow({ ...launchOptions, evidenceDir: reopenEvidence,
      observationFile: path.join(reopenEvidence, "observation.ndjson") });
    await openBook(reopened, book);
    await waitBody(reopened, expected);
    expect(await titleValue(reopened)).toBe(expectedTitle);
    expect(fs.readFileSync(chapter, "utf8")).toBe(renamedHead + expected);
    await reopened.captureScreenshot("原生输入-重开.png");
    const latencies = samples.map((sample) => sample.nextFrame - sample.keyAt).sort((a, b) => a - b);
    expect(latencies[Math.ceil(latencies.length * 0.95) - 1]).toBeLessThanOrEqual(50);
    passed = true;
  } catch (error) {
    outcome = String(error);
    throw error;
  } finally {
    try {
      if (driver !== null && driver.exitCode === null && !driver.stdin!.writableEnded) driver.stdin!.end("done\n");
      if (driverExit !== null) await driverExit;
      if (events === undefined && app.child.exitCode === null && app.child.signalCode === null) events = await inputEvents(app);
      const rank = Math.ceil(samples.length * 0.95) - 1;
      const first = samples.map((sample) => sample.firstFrame - sample.keyAt).sort((a, b) => a - b);
      const next = samples.map((sample) => sample.nextFrame - sample.keyAt).sort((a, b) => a - b);
      fs.writeFileSync(path.join(evidence, "report.json"), JSON.stringify({ passed, outcome, sampleRoot,
        volume: fs.statSync(sampleRoot).dev, file: chapter, expectedTitle, expected, official: fs.readFileSync(chapter, "utf8"),
        events, driverEvents, samples, p95Ms: next[rank] ?? null, firstFrameP95Ms: first[rank] ?? null,
        method: "真实 Apple 拼音。Renderer 同一单调时钟，可信确认键 keydown 到匹配文本的首个可见 rAF 与下一帧；后一帧用于 p95 判定。",
      }, null, 2));
    } finally {
      await reopened?.close();
      await app.close();
    }
  }
}, 90_000);
