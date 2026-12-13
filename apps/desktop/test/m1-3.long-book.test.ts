import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { expect, it } from "vitest";
import type { BookIndexProgress, BookSaveResult } from "../../../packages/zhibi-book/src/types.js";
import { chapterBodyExpression, repoRoot, sleep, type DesktopHarness, type TripwireEvent } from "./support/desktop-harness.js";
import { clickWindow, epochNow, focusWritingWindow, inputEvents, insertText, measureInput, openBook, placeCaret, type ReceiptObservation,
  quitWritingWindow, waitReceipt, waitSaveState } from "./support/m12-window.js";
import { longQueries, writeLongBook } from "./support/m13-fixtures.js";
import { indexStatus, launchSearchWindow, openSearch, waitIndexDisplay } from "./support/m13-window.js";

const runOnTarget = process.platform === "darwin" && process.env.ZHIBI_RUN_M13_LONG === "1";
const chapterId = "ch_long_0001";
const sampleTarget = 24;
const maxColdRounds = 16;
const runBudgetMs = 240_000;
const flushTargetMs = 500;
const searchTargetMs = 250;
const inputSource = "CDP Input.insertText，不是 macOS 原生输入法";
const digest = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");

interface IndexDisplay {
  readonly state: string | null;
  readonly indexed: number | null;
  readonly total: number | null;
  readonly visible: boolean;
  readonly focused: boolean;
  readonly epochMs: number;
}

const readIndexDisplay = (app: DesktopHarness) => app.evalJs<IndexDisplay>(`(() => {
  const el = document.querySelector('[data-testid="index-progress"]');
  return { state: el?.getAttribute('data-state') ?? null,
    indexed: el?.hasAttribute('data-indexed') ? Number(el.dataset.indexed) : null,
    total: el?.hasAttribute('data-total') ? Number(el.dataset.total) : null,
    visible: document.visibilityState === 'visible' && Boolean(el?.checkVisibility()), focused: document.hasFocus(),
    epochMs: performance.timeOrigin + performance.now() };
})()`);

async function observeIndex(app: DesktopHarness) {
  const displayBefore = await readIndexDisplay(app);
  const requestStartedEpochMs = epochNow();
  const { progress } = await indexStatus(app);
  const responseObservedEpochMs = epochNow();
  const displayAfter = await readIndexDisplay(app);
  return { progress, requestStartedEpochMs, responseObservedEpochMs, displayBefore, displayAfter };
}

function fullBuild(progress: BookIndexProgress, total: number) {
  // 单章保存后的增量更新只发布 total - 1 和 total，不能作为冷建继续运行的证据。
  return progress.state === "building" && progress.total === total && progress.indexed < total - 1;
}

interface ColdTiming {
  readonly inputToFrameMs: number;
  readonly inputToNextFrameMs: number;
  readonly flushToReceiptMs: number;
}

function verifyReceipt(events: TripwireEvent[], receipt: ReceiptObservation, official: string, userData: string,
  baseHash: string, targetHash: string) {
  const all = events.filter((event) => event.saveId === receipt.saveId);
  const ack = { saveId: receipt.saveId, editSeq: receipt.editSeq, fileHashHex: targetHash };
  const request = all.find((event) => event.kind === "m12_port_request");
  const stage = all.find((event) => event.kind === "m12_stage_complete");
  const swap = all.find((event) => event.kind === "m12_swap_complete");
  const durable = all.find((event) => event.kind === "m12_result_durable");
  const prepared = all.find((event) => event.kind === "m12_port_prepared");
  const sent = all.find((event) => event.kind === "m12_port_sent");
  expect(request).toMatchObject({ reqId: receipt.reqId, method: "save", chapterId, editSeq: receipt.editSeq, expectedFileHash: baseHash });
  expect(stage).toMatchObject({ fileFsync: true, directoryFsync: true });
  expect(swap).toMatchObject({ officialPath: official, status: 0, output: "swapped\n" });
  if (durable === undefined || typeof durable.resultPath !== "string") throw new Error(`无可复核的耐久记录：${receipt.saveId}`);
  expect(durable).toMatchObject({ fileFsync: true, directoryFsync: true });
  expect(prepared).toMatchObject({ reqId: receipt.reqId, officialPath: official, targetHashHex: targetHash,
    resultDurable: true, resultPath: durable.resultPath, ack });
  expect(sent).toMatchObject({ reqId: receipt.reqId });
  expect(all.indexOf(durable)).toBeLessThan(all.indexOf(prepared!));
  expect(all.indexOf(prepared!)).toBeLessThan(all.indexOf(sent!));
  const resultPath = fs.realpathSync(durable.resultPath);
  expect(resultPath.startsWith(path.join(userData, "recovery/books") + path.sep)).toBe(true);
  expect(path.basename(path.dirname(resultPath))).toBe(receipt.saveId);
  const persisted = JSON.parse(fs.readFileSync(resultPath, "utf8")) as BookSaveResult;
  expect(persisted).toMatchObject({ kind: "save_result", source: "save", status: "saved", saveId: receipt.saveId,
    editSeq: receipt.editSeq, chapterId, officialPath: official, expectedFileHash: baseHash, targetHashHex: targetHash, ack });
  return { request, stage, swap, durable, prepared, sent, persisted, verifiedEpochMs: epochNow() };
}

interface SearchFrame {
  readonly click: { readonly epochMs: number; readonly trust: boolean; readonly state: string | null; readonly visible: boolean;
    readonly focused: boolean; readonly query: string; readonly resultCountBeforeClick: number } | null;
  readonly hit: { readonly epochMs: number; readonly focused: boolean; readonly chapterId: string; readonly quote: string;
    readonly fromU16: number; readonly toU16: number } | null;
}

async function armSearchFrame(app: DesktopHarness, query: string) {
  await app.evalJs(`(() => {
    const query = ${JSON.stringify(query)};
    const frame = window.__m13SearchFrame = { click: null, hit: null };
    const ready = () => document.querySelector('[data-testid="index-progress"]')?.dataset.state ?? null;
    const onClick = event => {
      if (!event.target.closest('[data-testid="search-submit"]')) return;
      document.removeEventListener('click', onClick, true);
      frame.click = { epochMs: performance.timeOrigin + event.timeStamp, trust: event.isTrusted, state: ready(),
        visible: document.visibilityState === 'visible', focused: document.hasFocus(),
        query: document.querySelector('[data-testid="search-query"]').value,
        resultCountBeforeClick: document.querySelectorAll('[data-testid="search-result"]').length };
      const deadline = performance.now() + 5_000;
      const checkFrame = () => {
        const result = document.querySelector('[data-testid="search-result"]');
        const mark = result?.querySelector('mark');
        if (document.visibilityState === 'visible' && ready() === 'ready' && mark?.textContent === query &&
            mark.checkVisibility() && Array.from(mark.getClientRects()).some(rect => rect.width > 0 && rect.height > 0 &&
              mark.contains(document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2)))) {
          frame.hit = { epochMs: performance.timeOrigin + performance.now(), focused: document.hasFocus(),
            chapterId: result.dataset.chapterId, quote: mark.textContent,
            fromU16: Number(result.dataset.fromU16), toU16: Number(result.dataset.toU16) };
        } else if (performance.now() < deadline) requestAnimationFrame(checkFrame);
      };
      requestAnimationFrame(checkFrame);
    };
    document.addEventListener('click', onClick, true);
  })()`);
}

function p95(times: number[]) {
  return times.length === 0 ? null : times.toSorted((a, b) => a - b)[Math.ceil(times.length * 0.95) - 1]!;
}

function inspectCache(cache: string) {
  const stat = fs.lstatSync(cache);
  expect(stat.isFile()).toBe(true);
  const header = Buffer.alloc(16);
  const fd = fs.openSync(cache, "r");
  try {
    expect(fs.readSync(fd, header, 0, header.length, 0)).toBe(header.length);
  } finally {
    fs.closeSync(fd);
  }
  expect(header.toString()).toBe("SQLite format 3\0");
  return { path: cache, bytes: stat.size, header: header.toString() };
}

it.runIf(runOnTarget)("M1.3 长书：真实冷建期间编辑与耐久保存，热索引返回可见原句", async () => {
  const root = fs.realpathSync(repoRoot);
  const evidenceRoot = path.join(root, ".project-workflow/m1-3");
  fs.mkdirSync(evidenceRoot, { recursive: true });
  const evidence = fs.mkdtempSync(path.join(evidenceRoot, "long-book-"));
  const raw = path.join(evidence, "raw-timing.ndjson");
  const summary = path.join(evidence, "timing-and-network-summary.json");
  const cold: ColdTiming[] = [];
  const hot: number[] = [];
  const network: unknown[] = [];
  const caches: unknown[] = [];
  const presentation = process.env.ZHIBI_M13_VIEWPORT_DIAGNOSTIC === "1" ? "cdp-viewport-diagnostic" : "foreground-window";
  const foreground = presentation === "foreground-window";
  const deadline = performance.now() + runBudgetMs;
  let phase = "setup";
  let round = 0;
  let attempts = 0;
  let scratch: string | undefined;
  let fixtureInfo: object | undefined;
  let failure: { phase: string; message: string } | undefined;
  let passed = false;
  const record = (kind: string, details: object = {}) => {
    fs.appendFileSync(raw, `${JSON.stringify({ kind, round, presentation, epochMs: epochNow(), ...details })}\n`);
  };
  const checkpoint = (next: string, details: object = {}) => {
    phase = next;
    record(next, details);
    fs.writeFileSync(summary, `${JSON.stringify({ phase, passed, failure, presentation,
      frameScope: foreground ? "有焦点的真实窗口内可见 DOM（非物理屏幕扫描）" : "锁屏时 CDP viewport 的 DOM 帧，仅诊断，不是可见窗口验收",
      scratch, fixture: fixtureInfo, rounds: round, maxColdRounds, runBudgetMs,
      p95Method: "nearest rank", coldAttempts: attempts, coldPairs: cold.length, sampleTarget,
      inputSource, nativeIme: { status: "待验证", targetMs: 50, p95Ms: null, reason: "本轮无合适的 Apple 拼音输入源" },
      cdpInputP95Ms: p95(cold.map((sample) => sample.inputToFrameMs)),
      cdpNextFrameP95Ms: p95(cold.map((sample) => sample.inputToNextFrameMs)),
      flushP95Ms: p95(cold.map((sample) => sample.flushToReceiptMs)), flushTargetMs,
      hotQueries: hot.length, searchP95Ms: p95(hot), searchTargetMs,
      clocks: "可信 renderer 输入/点击时间戳到匹配 DOM rAF 或匹配 MessagePort 回执；落盘复核不计入 flush",
      coldQualification: "真实端口进度在输入前和回执后均为全量 building（非单章刷新），indexed 增长，前后有可见的 building DOM",
      networkCoverage: "M1.2 的 Renderer CDP Network、Chromium default session、Main/utility Node Socket/Dgram 探针；非系统全流量捕获",
      network, caches }, null, 2)}\n`);
  };

  checkpoint("setup");
  try {
    scratch = fs.mkdtempSync(path.join(path.dirname(root), "zhibi-m13-long-"));
    const userData = path.join(scratch, "userData");
    fs.mkdirSync(userData);
    checkpoint("fixture-start");
    const fixture = writeLongBook(path.join(scratch, "book"));
    const dev = fs.statSync(root).dev;
    expect(fs.statSync(fixture.book).dev).toBe(dev);
    expect(fs.statSync(userData).dev).toBe(dev);
    expect(fixture.chapters).toBe(1500);
    expect(fixture.codePoints).toBeGreaterThanOrEqual(3_000_000);
    expect(fixture.codePoints).toBeLessThan(3_100_000);
    const cacheDir = path.join(fixture.book, ".zhibi/cache");
    const cache = path.join(cacheDir, "index.sqlite");
    let body = fixture.editableBody;
    let official = fs.readFileSync(fixture.editable);
    fixtureInfo = { book: fixture.book, stDev: dev, userData, chapters: fixture.chapters, codePoints: fixture.codePoints,
      platform: process.platform, arch: process.arch, initialOfficialSha256: digest(official) };
    checkpoint("fixture-ready");

    for (let cycle = 1; cycle <= maxColdRounds && cold.length < sampleTarget && performance.now() < deadline; cycle += 1) {
      round = cycle;
      checkpoint("window-launch");
      // 要求整个派生目录不存在，不把已生成 SQLite 查验当作冷启动。
      expect(fs.lstatSync(cacheDir, { throwIfNoEntry: false })).toBeUndefined();
      const name = `cold-${round}`;
      const run = await launchSearchWindow(scratch, path.join(evidence, name), name);
      const { app } = run;
      const firstAttempt = attempts;
      let exitedCleanly = false;
      try {
        expect(run.presentation).toBe(presentation);
        checkpoint("cold-open");
        await openBook(app, fixture.book, chapterId);
        expect(await app.evalJs<string>(chapterBodyExpression)).toBe(body);
        while (cold.length < sampleTarget && attempts - firstAttempt < sampleTarget && performance.now() < deadline) {
          await placeCaret(app);
          checkpoint("cold-progress-before");
          const before = await app.waitFor(async () => {
            const index = await observeIndex(app);
            return index.progress.state !== "building" || (index.progress.total === fixture.chapters && index.displayAfter.state === "building")
              ? index : null;
          }, "长书真实全量索引进度", 15_000);
          record("index-before", { before });
          if (!fullBuild(before.progress, fixture.chapters)) break;
          attempts += 1;
          const attempt = attempts;
          const text = "江水连天夜潮入梦惊起孤舟一灯照尽归人踏过旧桥无声"[(attempt - 1) % 24]!;
          const baseHash = digest(official);
          const expectedBody = body + text;
          const expectedBytes = Buffer.concat([official, Buffer.from(text)]);
          const targetHash = digest(expectedBytes);
          checkpoint("cold-input", { attempt, text, before, targetHash });
          const input = await measureInput(app, text, expectedBody);
          record("cold-input-frame", { attempt, inputSource, input });
          expect(input.event).toMatchObject({ trust: true, composing: false, data: text });
          checkpoint("cold-save-click", { attempt });
          await clickWindow(app, "save-chapter");
          const flushClick = (await inputEvents(app)).findLast((event) => event.type === "click" && event.id === "save-chapter" &&
            event.epochMs >= input.nextFrameEpochMs);
          record("save-click", { attempt, flushClick });
          expect(flushClick).toMatchObject({ trust: true });
          checkpoint("cold-save-receipt", { attempt });
          const receipt = await waitReceipt(app, (event) => event.method === "save" && event.epochMs >= input.event.epochMs,
            `保存点击后的工作区回执（${targetHash.slice(0, 12)}）`);
          record("save-receipt", { attempt, receipt });
          expect(receipt).toMatchObject({ type: "workspace_ok", source: "save", status: "saved", targetHashHex: targetHash,
            ack: { saveId: receipt.saveId, editSeq: receipt.editSeq, fileHashHex: targetHash } });
          expect(receipt.epochMs).toBeGreaterThanOrEqual(flushClick!.epochMs);

          const after = [];
          const statusDeadline = performance.now() + 300;
          let latest: Awaited<ReturnType<typeof observeIndex>>;
          do {
            latest = await observeIndex(app);
            after.push(latest);
            if (latest.progress.state !== "building" || latest.progress.indexed > before.progress.indexed ||
                performance.now() >= statusDeadline) break;
            // 保存会重置 utility 已发布的进度。只观察真实批次后续上报，不等待或干预 worker。
            await sleep(25);
          } while (true);
          const coldQualified = fullBuild(latest.progress, fixture.chapters) && latest.progress.indexed > before.progress.indexed &&
            before.displayAfter.visible && before.displayAfter.state === "building" && latest.displayBefore.visible &&
            latest.displayBefore.state === "building" && latest.displayAfter.visible && latest.displayAfter.state === "building" &&
            (!foreground || (before.displayAfter.focused && latest.displayBefore.focused && latest.displayAfter.focused)) &&
            before.displayAfter.epochMs <= input.event.epochMs && receipt.receivedEpochMs <= latest.displayBefore.epochMs;
          const timing = { inputToFrameMs: input.firstMatchingFrameEpochMs - input.event.epochMs,
            inputToNextFrameMs: input.nextFrameEpochMs - input.event.epochMs,
            flushToReceiptMs: receipt.receivedEpochMs - flushClick!.epochMs };
          record("cold-timing", { attempt, coldQualified, before, after, indexedDelta: latest.progress.indexed - before.progress.indexed,
            input, flushClick, receipt, ...timing });
          for (const value of Object.values(timing)) expect(value).toBeGreaterThanOrEqual(0);
          const actual = fs.readFileSync(fixture.editable);
          const officialSha256 = digest(actual);
          record("official-readback", { attempt, expectedBytes: expectedBytes.length, actualBytes: actual.length,
            expectedSha256: targetHash, actualSha256: officialSha256 });
          expect(actual.equals(expectedBytes)).toBe(true);
          expect(officialSha256).toBe(targetHash);
          checkpoint("durability-verify", { attempt });
          const durability = verifyReceipt(app.readUtilityTripwire(), receipt, fixture.editable, userData, baseHash, targetHash);
          if (coldQualified) cold.push(timing);
          checkpoint("cold-verified", { attempt, coldQualified, durability, ...timing });
          official = expectedBytes;
          body = expectedBody;
          await waitSaveState(app, "saved");
          if (!fullBuild(latest.progress, fixture.chapters)) break;
        }

        checkpoint("index-await-ready");
        await waitIndexDisplay(app, "ready");
        if (foreground) await focusWritingWindow(app);
        const ready = await observeIndex(app);
        record("index-ready", { ready });
        expect(ready.progress).toEqual({ state: "ready", indexed: fixture.chapters, total: fixture.chapters });
        expect(ready.displayAfter).toMatchObject({ state: "ready", indexed: fixture.chapters, total: fixture.chapters, visible: true });
        if (foreground) expect(ready.displayAfter.focused).toBe(true);
        caches.push({ round, ...inspectCache(cache) });
        checkpoint("cache-verified");

        if (hot.length < sampleTarget) {
          await openSearch(app);
          for (let i = 0; i < sampleTarget; i += 1) {
            if (foreground) await focusWritingWindow(app);
            const query = longQueries[i % longQueries.length]!;
            checkpoint("hot-query", { sample: i + 1, query });
            await clickWindow(app, "search-query");
            await app.evalJs(`document.querySelector('[data-testid="search-query"]').select()`);
            await insertText(app, query);
            await armSearchFrame(app, query);
            await clickWindow(app, "search-submit");
            const readSearchFrame = () => app.evalJs<SearchFrame>("window.__m13SearchFrame");
            record("hot-submit", { sample: i + 1, query, frame: await readSearchFrame() });
            const frame = await app.waitFor(async () => {
              const value = await readSearchFrame();
              return value.hit === null ? null : value;
            }, `真实首条可见原句 ${query}`, 6_000);
            record("hot-frame", { sample: i + 1, query, frame });
            expect(frame.click).toMatchObject({ trust: true, state: "ready", visible: true, query, resultCountBeforeClick: 0 });
            expect(frame.hit).toMatchObject({ chapterId: /^ch_long_\d{4}$/, quote: query });
            if (foreground) {
              expect(frame.click!.focused).toBe(true);
              expect(frame.hit!.focused).toBe(true);
            }
            expect(frame.hit!.toU16 - frame.hit!.fromU16).toBe(query.length);
            const searchMs = frame.hit!.epochMs - frame.click!.epochMs;
            expect(searchMs).toBeGreaterThanOrEqual(0);
            hot.push(searchMs);
            checkpoint("hot-verified", { sample: i + 1, query, searchMs });
          }
        }

        checkpoint("window-quit");
        await quitWritingWindow(app, run.controlDir);
        const main = app.readMainTripwire();
        expect(main).toContainEqual(expect.objectContaining({ kind: "m12_window_closed" }));
        expect(main).toContainEqual(expect.objectContaining({ kind: "m12_quit", code: 0 }));
        exitedCleanly = true;
        checkpoint("window-closed");
      } finally {
        await app.close();
        const main = app.readMainTripwire();
        const utility = app.readUtilityTripwire();
        const mainReady = main.filter((event) => event.kind === "m12_network_probe_ready");
        const utilityReady = utility.filter((event) => event.kind === "m12_network_probe_ready");
        const attempted = [...main, ...utility].filter((event) => event.kind === "m12_network");
        const renderer = run.network.filter((event) => /^(https?|wss?):/.test(event.url));
        const observation = { round, mainReady, utilityReady, attempted, renderer, runtime: main.find((event) => event.kind === "m12_runtime") };
        network.push(observation);
        checkpoint(exitedCleanly ? "network-verify" : phase, { network: observation });
        if (exitedCleanly) {
          for (const probe of [mainReady, utilityReady]) {
            expect(probe).toContainEqual(expect.objectContaining({ layers: ["node-socket", "node-dgram"] }));
          }
          expect(mainReady).toContainEqual(expect.objectContaining({ layers: ["chromium-session"] }));
          expect(attempted).toEqual([]);
          expect(renderer).toEqual([]);
        }
      }
      if (round < maxColdRounds && cold.length < sampleTarget && performance.now() < deadline) {
        expect(fs.realpathSync(cacheDir)).toBe(cacheDir);
        checkpoint("script-cache-remove", { cacheDir });
        fs.rmSync(cacheDir, { recursive: true });
        expect(fs.lstatSync(cacheDir, { throwIfNoEntry: false })).toBeUndefined();
        expect(fs.readFileSync(fixture.editable).equals(official)).toBe(true);
        checkpoint("script-cache-removed", { cacheDir });
      }
    }

    if (foreground) {
      checkpoint("acceptance-thresholds");
      expect(hot).toHaveLength(sampleTarget);
      expect(cold, "仅统计确实夹在冷建全量进度内且独立完成耐久复核的配对样本").toHaveLength(sampleTarget);
      expect(p95(hot)).toBeLessThanOrEqual(searchTargetMs);
      expect(p95(cold.map((sample) => sample.flushToReceiptMs))).toBeLessThanOrEqual(flushTargetMs);
    }
    fs.rmSync(scratch, { recursive: true });
    passed = foreground;
    checkpoint(foreground ? "complete" : "diagnostics-complete");
  } catch (error) {
    failure = { phase, message: String(error) };
    checkpoint("failed", { failure });
    throw error;
  }
}, 300_000);
