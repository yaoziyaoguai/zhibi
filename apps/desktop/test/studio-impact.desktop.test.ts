import fs from "node:fs";
import path from "node:path";
import { expect, it } from "vitest";
import type { DesktopHarness } from "./support/desktop-harness.js";
import { clickWindow, openBook, waitBody } from "./support/m12-window.js";
import { waitIndexDisplay, waitSelectedQuote } from "./support/m13-window.js";
import { archiveStudio, authorFiles, configureProfiles, exists, respond, savedChapter, screenshot, selectOption, studioSample, studioWindow,
  submit, topics, viewports, waitCandidate, wires, writeChapters, writeEvidence, type StudioSession } from "./support/m15-window.js";

const planted = "陆沉把半块鱼符交给了船夫。";
const selected = "船夫把鱼符塞进包袱。";
const neighbor = "绳结恰好勒住了铜尾。";
const last = "老蒋牵起缆绳。";
const scene = `风雪没停。\n${selected}${neighbor}\n窗外有人扣了两下门。`;
const note = "谷仓中暗藏账本。";
const relation = "船夫曾收下陆沉给的半块鱼符。";

function prepareBook(book: string) {
  writeChapters(book, [
    { id: "ch_inn", order: 42, title: "茶寮", body: `桌上还摊着一条布巾。\n${planted}` },
    { id: "ch_dock", order: 43, title: "登船", body: scene },
    { id: "ch_away", order: 44, title: "离岸", body: `岸上的人影越来越小。\n${last}` },
  ], "离岸与鱼符");
  const outline = path.join(book, "outline.yaml");
  const original = fs.readFileSync(outline, "utf8");
  const plantedAt = { chapter: "ch_inn", after: planted };
  const thread = { id: "hint", note, plantedAt, resolvedAt: { chapter: "ch_away", after: last } };
  fs.writeFileSync(outline, original.replace("foreshadows: []", `foreshadows: ${JSON.stringify([thread])}`));
  const fact = { id: "transfer", text: relation, source: { chapter: "ch_inn", quote: planted },
    validFrom: plantedAt, readerFrom: plantedAt, knowledge: { learned: [], commonFrom: plantedAt } };
  fs.writeFileSync(path.join(book, "codex/e_token.yaml"), `id: e_token\nkind: item\nname: 鱼符\nfacts: ${JSON.stringify([fact])}\n`, { flag: "wx" });
  fs.writeFileSync(path.join(book, "codex/e_sailor.yaml"), "id: e_sailor\nkind: character\nname: 船夫\naliases: [老蒋]\nfacts: []\n", { flag: "wx" });
}

async function inspect(app: DesktopHarness, choice: string, proposal = "") {
  await clickWindow(app, "nav-threads");
  await clickWindow(app, "studio-impact");
  await selectOption(app, "impact-source", choice);
  if (choice === "") await app.setInputValue("impact-term", "鱼符");
  await app.setInputValue("impact-change", proposal);
  await clickWindow(app, "impact-trace");
  await app.waitFor(() => exists(app, "impact-report"), "因果热力返回正式引文");
  return app.getTextByTestId("impact-report");
}

async function propose(session: StudioSession, newName: string, configure: boolean) {
  const { app } = session;
  const report = await inspect(app, "", newName);
  expect(report).toContain(planted);
  expect(report).toContain("待核推断 · 第 2 段");
  expect(report).toContain("与上一句同段相邻");
  expect(await app.getTextByTestId("impact-last")).toContain(selected);
  const rows = await app.evalJs<Array<{ chapter: string; direct: string; quote: string }>>(`
    [...document.querySelectorAll('[data-testid="impact-row"]')].map(row => ({
      chapter: row.closest('[data-chapter-id]').dataset.chapterId, direct: row.dataset.direct, quote: row.querySelector('blockquote').textContent
    }))`);
  const chosen = { chapter: "ch_dock", direct: "true", quote: selected };
  expect(rows).toContainEqual(chosen);
  expect(rows).toContainEqual({ ...chosen, direct: "false", quote: neighbor });
  expect(rows).not.toContainEqual(expect.objectContaining({ quote: "窗外有人扣了两下门。" }));
  await screenshot(app, `影响预演-${newName}`);
  const before = wires(app).length;
  await clickWindow(app, "impact-revise", rows.findIndex((row) => row.quote === selected));
  await app.waitFor(() => app.evalJs<boolean>(`document.querySelector('[data-testid=studio-instruction]')?.value.includes(${JSON.stringify(newName)})`), "只带回本次设定改动");
  expect(await app.getTextByTestId("doc-id")).toBe(chosen.chapter);
  expect(wires(app)).toHaveLength(before);
  if (configure) {
    await clickWindow(app, "studio-submit");
    await configureProfiles(app);
    await selectOption(app, "studio-profile", "compatible-1");
  }
  await submit(session);
  respond(session, ({ body, messages }) => {
    expect(body).not.toContain(note);
    expect(body).not.toContain(neighbor);
    expect(body).not.toContain(last);
    expect(messages[0]!.content).toContain("选区替换文字");
    const prompt = String(messages[1]!.content);
    const change = /拟将「([^」]+)」改为「([^」]+)」/u.exec(prompt);
    const target = /【(?:任务原文|正式基稿|正式选区)】\n([^\n]+)/u.exec(prompt);
    expect(change?.slice(1)).toEqual(["鱼符", newName]);
    expect(target?.[1]).toBe(selected);
    return { text: target![1]!.replace(change![1]!, change![2]!) };
  });
  const expected = selected.replace("鱼符", newName);
  const ref = await waitCandidate(app, expected);
  const draft = topics(session).flatMap((item) => item.candidates).find((item) => item.ref.id === ref.id)!;
  expect(draft).toMatchObject({ target: { kind: "chapter", chapterId: chosen.chapter, span: { quote: selected } }, replacement: expected });
  const diff = await app.getTextByTestId("studio-diff");
  expect(diff).toContain(selected);
  expect(diff).toContain(expected);
  return { rows, newName, ref, diff, target: draft.target, request: session.requests, expected };
}

for (const viewport of viewports) {
  it.runIf(process.platform === "darwin")(`因果热力 · ${viewport.width}×${viewport.height}：人物、设定、伏笔与拟改影响，只采纳一处`, async () => {
    const sample = studioSample("m15-impact", viewport);
    try {
      prepareBook(sample.book);
      const before = authorFiles(sample.book);
      await studioWindow(sample, "impact", async (session) => {
        const { app } = session;
        await openBook(app, sample.book, "ch_inn");
        await waitIndexDisplay(app, "ready");
        const person = await inspect(app, "entity:e_sailor");
        expect(person).toContain(`最后提及 · ${last}`);
        await clickWindow(app, "impact-last");
        await waitSelectedQuote(app, "ch_away", last);
        const object = await inspect(app, "entity:e_token");
        expect(object).toContain(`设定依据：${relation}`);
        expect(object).toContain(`最后提及 · ${selected}`);
        await clickWindow(app, "impact-close");
        const thread = await inspect(app, "thread:hint");
        expect(thread).toContain("伏笔埋设");
        expect(thread).toContain("伏笔回收");
        await clickWindow(app, "impact-jump");
        await waitSelectedQuote(app, "ch_inn", planted);
        await screenshot(app, "伏笔原句");
        expect(authorFiles(sample.book)).toEqual(before);
        expect(wires(app)).toHaveLength(0);
        const discarded = await propose(session, "乌木令牌", true);
        await clickWindow(app, "studio-discard-revision");
        const hidden = () => app.evalJs<boolean>(`document.querySelector('[data-testid=studio-desk]').hidden`);
        await app.waitFor(async () => await hidden() || !(await exists(app, "studio-result")), "舍弃局部提案，不触碰书稿");
        if (!await hidden()) await clickWindow(app, "studio-close");
        await waitBody(app, scene);
        expect(authorFiles(sample.book)).toEqual(before);
        expect(topics(session).flatMap((item) => item.adoptions)).toEqual([]);
        const accepted = await propose(session, "玄铁虎符", false);
        expect(accepted.expected).not.toBe(discarded.expected);
        expect(authorFiles(sample.book)).toEqual(before);
        await screenshot(app, "只修一处的差异");
        await clickWindow(app, "studio-adopt");
        const save = await savedChapter(session, scene.replace(selected, accepted.expected), "登船-单处返修", accepted.ref);
        expect(save.chapterId).toBe("ch_dock");
        const after = authorFiles(sample.book);
        expect(after).toEqual({ ...before, [save.relPath]: save.targetHashHex });
        expect(topics(session).flatMap((item) => item.adoptions).map((item) => item.candidate)).toEqual([accepted.ref]);
        expect(wires(app)).toHaveLength(2);
        writeEvidence(session.phaseDir, "impact.json", { person, object, thread, before, discarded, accepted, save, after });
      });
      archiveStudio(sample);
    } finally {
      fs.rmSync(sample.scratch, { recursive: true });
    }
  }, 100_000);
}
