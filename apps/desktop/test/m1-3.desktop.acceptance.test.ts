import fs from "node:fs";
import path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { expect, it } from "vitest";
import { desktopEvidence, repoRoot, type DesktopHarness } from "./support/desktop-harness.js";
import { contextualRepeat, demoMention, demoQuote, negativeQuote, repeatQuote, writeSmallBook } from "./support/m13-fixtures.js";
import { indexStatus, launchSearchWindow, openSearch, readSelection, searchPhrase, waitIndexDisplay, waitSearchResult,
  waitSelectedQuote } from "./support/m13-window.js";
import { clickWindow, insertText, openBook, openChapter, placeCaret, waitReceipt, waitSaveState, windowCommand, writeControl } from "./support/m12-window.js";

const runOnTarget = process.platform === "darwin";
const digest = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");

function sample(name: string) {
  const scratch = fs.mkdtempSync(path.join(path.dirname(repoRoot), `zhibi-m13-${name}-`));
  const evidence = path.join(desktopEvidence("m1-3"), path.basename(scratch));
  fs.mkdirSync(evidence, { recursive: true });
  const fixture = writeSmallBook(path.join(scratch, "book"));
  expect(fs.statSync(fixture.book).dev).toBe(fs.statSync(repoRoot).dev);
  const cache = path.join(fixture.book, ".zhibi/cache/index.sqlite");
  return { scratch, evidence, fixture, cache };
}

function authorHashes(book: string) {
  const files: Record<string, string> = {};
  function visit(rel: string) {
    for (const entry of fs.readdirSync(path.join(book, rel), { withFileTypes: true })) {
      const next = path.join(rel, entry.name);
      if (next === ".zhibi/cache") continue;
      if (entry.isDirectory()) visit(next);
      else files[next] = digest(fs.readFileSync(path.join(book, next)));
    }
  }
  visit("");
  return files;
}

async function lastMention(app: DesktopHarness) {
  await app.evalJs(`(() => {
    const field = document.querySelector('[data-testid="search-entity"]');
    field.value = 'e_luchen';
    field.dispatchEvent(new Event('change', { bubbles: true }));
  })()`);
  await clickWindow(app, "search-last-mention");
  const hit = await waitSearchResult(app, "ch_ferry", demoMention);
  expect(hit.text).toContain("夜渡");
  return hit;
}

async function waitJumpNotice(app: DesktopHarness, words: RegExp) {
  return app.waitFor(async () => {
    const text = await app.getTextByTestId("quote-jump-notice");
    return text !== null && words.test(text) ? text : null;
  }, `引文跳转提示 ${words}`);
}

it.runIf(runOnTarget)("m13-search：精确检索、截止位置的最后提及、外改、重句和派生缓存重建", async () => {
  const { scratch, evidence, fixture, cache } = sample("search");
  const originals = authorHashes(fixture.book);
  const first = await launchSearchWindow(scratch, path.join(evidence, "first"), "first");
  const { app } = first;
  let rebuilt: Awaited<ReturnType<typeof launchSearchWindow>> | undefined;
  try {
    expect(fs.existsSync(cache)).toBe(false);
    await openBook(app, fixture.book, "ch_teahouse");
    await waitIndexDisplay(app, "ready");
    expect((await indexStatus(app)).progress).toEqual({ state: "ready", indexed: 3, total: 3 });
    expect(fs.readFileSync(cache).subarray(0, 16).toString()).toBe("SQLite format 3\0");
    expect(authorHashes(fixture.book)).toEqual(originals);
    await openSearch(app);
    await searchPhrase(app, "𠮷字的铜铃");
    const firstHit = await waitSearchResult(app, "ch_watch", demoQuote);
    expect(firstHit.text).toContain("守门");
    expect(fixture.watchBody.slice(firstHit.fromU16, firstHit.toU16)).toBe(demoQuote);

    const extra = "临行又补上最后一句。";
    const localBytes = Buffer.concat([fs.readFileSync(fixture.teahouse), Buffer.from(extra)]);
    const token = randomUUID();
    writeControl(first.controlDir, "before-reply.json", { token, officialPath: fixture.teahouse });
    await placeCaret(app);
    await insertText(app, extra);
    await clickWindow(app, "search-result");
    const held = await app.waitFor(async () => app.readUtilityTripwire().find((event) =>
      event.kind === "m12_gate_held" && event.token === token), "跳转须等待当前章的正式耐久回执");
    expect(await app.getTextByTestId("doc-id")).toBe("ch_teahouse");
    expect(fs.readFileSync(fixture.teahouse)).toEqual(localBytes);
    fs.writeFileSync(path.join(first.controlDir, `before-reply-${token}.release`), "", { flag: "wx" });
    const receipt = await waitReceipt(app, (event) => event.saveId === held.saveId && event.ack?.fileHashHex === digest(localBytes),
      "跳转前的回执匹配实际作者文件");
    await waitSelectedQuote(app, "ch_watch", demoQuote);
    await waitIndexDisplay(app, "ready");
    await app.captureScreenshot("句子跳转.png");

    // 春秋顺序由卷章和当前选区截止决定。后面的陆沉与前面的「大陆沉没」都不能替代夜渡里的别名命中。
    const mention = await lastMention(app);
    await clickWindow(app, "search-result");
    await waitSelectedQuote(app, "ch_ferry", demoMention);
    await app.captureScreenshot("最后提及.png");
    await searchPhrase(app, demoQuote);
    await waitSearchResult(app, "ch_watch", demoQuote);
    const watchLines = fixture.watchBody.trimEnd().split("\n");
    const movedBody = [watchLines[2], watchLines[0], watchLines[1], watchLines[3], ""].join("\n");
    const previousWatch = fs.readFileSync(fixture.watch, "utf8");
    const movedWatch = previousWatch.replace(fixture.watchBody.replaceAll("\n", "\r\n"), movedBody.replaceAll("\n", "\r\n"));
    expect(movedWatch).not.toBe(previousWatch);
    fs.writeFileSync(fixture.watch, movedWatch);
    await clickWindow(app, "search-result");
    await waitSelectedQuote(app, "ch_watch", demoQuote);
    expect(movedBody.indexOf(demoQuote)).not.toBe(firstHit.fromU16);

    await searchPhrase(app, repeatQuote);
    await waitSearchResult(app, "ch_teahouse", repeatQuote);
    await clickWindow(app, "search-result");
    const ambiguousNotice = await waitJumpNotice(app, /位置不唯一/);
    expect(await app.getTextByTestId("doc-id")).toBe("ch_watch");

    await searchPhrase(app, contextualRepeat);
    await waitSearchResult(app, "ch_teahouse", contextualRepeat);
    await clickWindow(app, "search-result");
    await waitSelectedQuote(app, "ch_teahouse", contextualRepeat);
    expect((await readSelection(app)).line).toContain("旧屋的窗纸快破了。");

    await openChapter(app, "ch_watch");
    await searchPhrase(app, negativeQuote);
    await waitSearchResult(app, "ch_teahouse", negativeQuote);
    const changed = localBytes.toString("utf8").replace(negativeQuote, negativeQuote.replace("不", ""));
    fs.writeFileSync(fixture.teahouse, changed);
    await clickWindow(app, "search-result");
    const changedNotice = await waitJumpNotice(app, /原文已变化/);
    expect(await app.getTextByTestId("doc-id")).toBe("ch_watch");

    const expected = { ...originals, "manuscript/v_river/茶寮.md": digest(Buffer.from(changed)),
      "manuscript/v_pass/守门.md": digest(Buffer.from(movedWatch)) };
    expect(authorHashes(fixture.book)).toEqual(expected);
    windowCommand(first.controlDir, "quit");
    await app.waitFor(async () => app.child.exitCode === 0, "正常退出再移除派生缓存");
    fs.rmSync(path.dirname(cache), { recursive: true });
    expect(fs.existsSync(cache)).toBe(false);
    rebuilt = await launchSearchWindow(scratch, path.join(evidence, "rebuilt"), "rebuilt");
    await openBook(rebuilt.app, fixture.book, "ch_teahouse");
    await waitIndexDisplay(rebuilt.app, "ready");
    await openSearch(rebuilt.app);
    await searchPhrase(rebuilt.app, demoQuote);
    const rebuiltHit = await waitSearchResult(rebuilt.app, "ch_watch", demoQuote);
    expect(rebuiltHit.fromU16).toBe(movedBody.indexOf(demoQuote));
    await clickWindow(rebuilt.app, "search-result");
    await waitSelectedQuote(rebuilt.app, "ch_watch", demoQuote);
    expect((await lastMention(rebuilt.app)).quote).toBe(mention.quote);
    expect(authorHashes(fixture.book)).toEqual(expected);
    expect(fs.readFileSync(cache).subarray(0, 16).toString()).toBe("SQLite format 3\0");
    fs.copyFileSync(fixture.watch, path.join(evidence, "守门-实际原件.md"));
    fs.copyFileSync(fixture.ferry, path.join(evidence, "夜渡-实际原件.md"));
    fs.writeFileSync(path.join(evidence, "search-report.json"), JSON.stringify({ passed: true, presentation: first.presentation,
      firstHit, mention, rebuiltHit, changedNotice, ambiguousNotice, receipt, originals,
      afterDeliberateEditsAndRebuild: expected, cacheRebuiltFromAuthorFiles: true }, null, 2));
  } finally {
    await rebuilt?.app.close();
    await app.close();
    fs.rmSync(scratch, { recursive: true });
  }
}, 90_000);

it.runIf(runOnTarget)("m13-cache-boundary：派生缓存路径不可用时仍可正常耐久保存，越界目标字节保持", async () => {
  const { scratch, evidence, fixture, cache } = sample("cache-boundary");
  const outside = path.join(scratch, "outside-cache-sentinel");
  const sentinel = Buffer.from("隔离样本的越界目标\n");
  fs.writeFileSync(outside, sentinel);
  fs.mkdirSync(path.dirname(cache), { recursive: true });
  fs.symlinkSync(outside, cache);
  const { app } = await launchSearchWindow(scratch, path.join(evidence, "window"), "window");
  try {
    await openBook(app, fixture.book, "ch_teahouse");
    await waitIndexDisplay(app, "unavailable");
    const status = await indexStatus(app);
    const extra = "索引不可用时原稿仍能保存。";
    const expected = Buffer.concat([fs.readFileSync(fixture.teahouse), Buffer.from(extra)]);
    await placeCaret(app);
    await insertText(app, extra);
    await clickWindow(app, "save-chapter");
    const receipt = await waitReceipt(app, (event) => event.method === "save" && event.ack?.fileHashHex === digest(expected),
      "索引不可用时仍有匹配的正式耐久回执");
    await waitSaveState(app, "saved");
    expect(fs.readFileSync(fixture.teahouse)).toEqual(expected);
    expect(fs.readFileSync(outside)).toEqual(sentinel);
    expect(fs.readlinkSync(cache)).toBe(outside);
    fs.writeFileSync(path.join(evidence, "cache-boundary.json"), JSON.stringify({ passed: true, status, receipt,
      officialHash: digest(expected), outsideHash: digest(sentinel) }, null, 2));
  } finally {
    await app.close();
    fs.rmSync(scratch, { recursive: true });
  }
});