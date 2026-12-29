import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { mountV1Book, type BookIndex } from "@zhibi/book";
import { stream, type BoundProfile, type CloudEvent, type StreamOptions } from "@zhibi/cloud";
import type { ApprovedRequest } from "@zhibi/narrative";
import { analyzeNarrativeRetention, analyzeProseQuality, createProseSpanBuilder, verifyReplacementSafety } from "../src/shared/prose-quality.js";
import {
  exactSpan,
  locateSpan,
  polishLabels,
  type HookArchetype,
  type NarrativeCraftMode,
  type OfficialTarget,
  type StudioRunEvent,
  type StudioTaskInput,
} from "../src/shared/studio-contract.js";
import { preservesPrivateNoteLines as rendererPreservesPrivateNoteLines } from "../src/renderer/App.js";
import { overlapsPrivateNoteLine } from "../src/renderer/ChapterEditor.js";
import { formatPlatformCleanManuscript } from "../src/renderer/clean-manuscript.js";
import { analyzeProseStyle } from "../src/renderer/style-analyzer.js";
import { assembleStudioTask, type TaskAssemblyInput } from "../src/renderer/studio-preview-state.js";
import { StudioOpinions } from "../src/renderer/StudioNotes.js";
import { resolveTopicOpening } from "../src/renderer/StudioDesk.js";
import { StudioManuscript } from "../src/renderer/StudioManuscript.js";
import { ProfileResolutionGuard } from "../src/utility/profile-guard.js";
import { preservesPrivateNoteLines } from "../src/utility/studio-adoption.js";
import * as studioBrief from "../src/utility/studio-brief.js";
import { isOpenTaskFrameDirective, projectPremise, sceneDirection } from "../src/utility/creative-methods.js";
import { studioCommand } from "../src/utility/studio-input.js";
import { extractNoteClauses } from "../src/utility/studio-materials.js";
import { readDiscussion, readReview, readReviewBundle, taskInstructions } from "../src/utility/studio-output.js";
import { evaluateBlindLeakRisk, StudioSession } from "../src/utility/studio-session.js";
import { chapter, writeChapters } from "./support/m15-window.js";

type ModelResponse = string | { query: string };
const calls: { request: ApprovedRequest; respond: (response: ModelResponse) => void }[] = [];
vi.mock("@zhibi/cloud", () => ({
  stream: vi.fn(async function* (request: ApprovedRequest, _profile: BoundProfile, _signal?: AbortSignal,
    options?: StreamOptions): AsyncGenerator<CloudEvent> {
    options?.beforeSend?.();
    const text = await new Promise<ModelResponse>((respond) => calls.push({ request, respond }));
    if (typeof text !== "string") {
      yield { type: "round", reason: "toolUse", calls: [{ id: "lookup", query: text.query }], usage: null };
      return;
    }
    yield { type: "delta", text };
    yield { type: "round", reason: "stop", calls: [], usage: null };
  }),
}));

const scratch: string[] = [];
beforeEach(() => {
  vi.stubGlobal("fetch", vi.fn(() => { throw new Error("契约测试不允许联网"); }));
});
afterEach(() => {
  const fetch = globalThis.fetch;
  vi.unstubAllGlobals();
  vi.mocked(stream).mockReset();
  calls.length = 0;
  for (const dir of scratch.splice(0)) fs.rmSync(dir, { recursive: true });
  expect(fetch).not.toHaveBeenCalled();
});

const line = "老崔把门闩推了回去。";
const note = "暗格藏在第三根柱子里";
const thread = "银铃响时有人换船";
const privateNote = "信封背面画着雪山";
const secret = "掌柜借了巡夜人的腰牌";
const chapterNote = "小舟沉在东边的芦苇荡";
const privateFact = "船夫其实是总督的长子";
const futureFact = "金印被人换成了铅块";
const privacyChanged = "前提或保密范围已变化，请按当前约定重新发起。";
const bookChanged = "书稿或保密范围在等待期间已变化，请重新核对参考。";
const defaults = { line, note, thread, privateNote, secret, chapterNote, privateFact, futureFact,
  futureTitle: "雨夜", alias: "崔掌柜", bookmarks: ["崔掌柜", "夜渡"] };
function sampleDirectory() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "zhibi-intelligence-"));
  scratch.push(dir);
  return path.join(dir, "book");
}

function fixture(withSecrets = false, guard?: ProfileResolutionGuard,
  overrides: Partial<typeof defaults> & { publicFact?: string; unknownToViewer?: string; plant?: string } = {}) {
  const { line, note, thread, privateNote, secret, chapterNote, privateFact, futureFact, futureTitle, alias, bookmarks } = { ...defaults, ...overrides };
  const book = sampleDirectory();
  writeChapters(book, [{ id: "c1", title: "夜渡", order: 1, body: overrides.plant ?? line,
    header: overrides.unknownToViewer ? "pov: { mode: third_limited, entity: cui }\n" : "" },
    ...(withSecrets ? [{ id: "c2", title: futureTitle, order: 2, header: "note: " + chapterNote + "\n",
      body: "雨又下了。\n  %% " + note + "\n%% 阿锦" + bookmarks.map((name) => "\n%% " + name).join("") }] : []),
    ...(overrides.plant ? [{ id: "c3", title: "天明", order: 3, body: line }] : [])]);
  if (withSecrets) {
    const facts = [privateFact, futureFact].map((text, i) => ({
      id: "f" + i, text, validFrom: { chapter: "c1", edge: "start" }, source: "author",
      readerFrom: i === 0 ? null : { chapter: "c2", edge: "end" }, knowledge: { learned: [] },
    }));
    const start = { chapter: "c1", edge: "start" };
    if (overrides.unknownToViewer) facts.push({ id: "readerOnly", text: overrides.unknownToViewer, validFrom: start,
      source: "author", readerFrom: start, knowledge: { learned: [] } });
    const visible = overrides.publicFact ? [{ id: "public", text: overrides.publicFact, validFrom: start,
      source: "author", readerFrom: start, knowledge: { learned: [], commonFrom: start } }] : [];
    fs.writeFileSync(path.join(book, "codex/cui.yaml"),
      `id: cui\nkind: character\nname: 老崔\naliases: [${alias}]\nfacts: ` + JSON.stringify([...facts, ...visible]) + "\n", { flag: "wx" });
    const outline = path.join(book, "outline.yaml");
    const threads = [{ id: overrides.plant ? "红绳" : "bell", note: thread, plantedAt: { chapter: "c1", after: overrides.plant ?? line } }];
    fs.writeFileSync(outline, fs.readFileSync(outline, "utf8").replace("foreshadows: []", "foreshadows: " + JSON.stringify(threads)));
  }
  const sample = openFixture(book, overrides.plant ? "c3" : "c1", guard);
  if (withSecrets) {
    const { session } = sample;
    const other = session.editTopic({ kind: "create", title: "幕后" });
    session.store.updateTopic({ ...other, privateNote, messages: [{
      id: "m", role: "assistant", target: null, text: "走向", options: [
        { id: "o", title: "盘问", consequence: "无人应答", scenes: ["掌柜敲门。"], clue: "灯闪了。", secret },
      ],
    }] });
  }
  return sample;
}

function openFixture(book: string, chapterId: string, guard?: ProfileResolutionGuard) {
  const repo = mountV1Book(book);
  const index: BookIndex = { async find() { throw new Error("无卡书不应查实体"); }, close() {}, refresh() {} };
  const profile: BoundProfile = { id: "mock", kind: "compatible", model: "local-test", baseUrl: "https://example.test",
    apiKey: "mock", contextWindow: 32_000, maxOutputTokens: 4_096 };
  if (guard) vi.spyOn(guard, "resolveDetailed").mockResolvedValue({ ok: true, profile, stateVersion: 1 });
  const emit = vi.fn<(event: StudioRunEvent) => void>();
  const resolveProfile = vi.fn(async () => profile);
  const open = () => new StudioSession(repo, index, "book_studio", path.join(path.dirname(book), "studio"), resolveProfile, emit, guard);
  const session = open();
  const topic = session.editTopic({ kind: "create", title: "封门" });
  const doc = repo.read({ id: chapterId });
  if (doc.kind !== "chapter" || doc.checkoutToken === null) throw new Error("缺少正式原文");
  const target: OfficialTarget = { kind: "chapter", chapterId: doc.id, title: doc.title, fileHashHex: doc.fileHashHex,
    checkoutToken: doc.checkoutToken, editSessionId: "edit", editSeq: 0, span: null };
  const task: StudioTaskInput = { expectedRevision: topic.revision, intent: "draft", instruction: "写一场夜渡。", target,
    profileId: profile.id, profileVersion: 1, decisions: [] };
  const read = () => session.storedTopic(topic.id);
  const waitForRun = (id: string) => vi.waitFor(() => {
    expect(read().runs.find((run) => run.id === id)).toMatchObject({ state: "completed", phase: "finished" });
  });
  async function runWith(input: StudioTaskInput, response: string) {
    const index = calls.length;
    const reviewedMaterials = input.raceVariant ? input.reviewedMaterials :
      (await session.preview(topic.id, input)).materials.map((item) => item.key);
    const { runId, start } = await session.prepareRun(topic.id, { ...input, reviewedMaterials });
    start();
    await vi.waitFor(() => expect(calls).toHaveLength(index + 1));
    calls[index]!.respond(response);
    await vi.waitFor(() => expect(read().runs.find((run) => run.id === runId)?.phase).toBe("finished"));
    return read().runs.find((run) => run.id === runId)!;
  }
  return { open, session, topic, task, target, read, waitForRun, runWith, emit, book, index, resolveProfile, profile };
}

it.each(["blind", "continuity"] as const)("P1-8：%s 整稿审阅不发送全角缩进的私密批注", async (reviewMode) => {
  const { task, topic, runWith, session, read } = fixture();
  const draft = await runWith(task, chapter("关门", "灯灭了。"));
  const edited = session.editTopic({ kind: "editCandidate", topicId: topic.id, expectedRevision: read().revision,
    candidate: draft.result!, text: "灯灭了。\u2028\u3000%% 私密批注\u2028夜色如墨。" });
  const review: StudioTaskInput = { ...task, intent: "review", reviewMode, expectedRevision: edited.revision,
    candidate: edited.candidates.at(-1)!.ref };
  expect((await session.preview(topic.id, review)).blocked).toBe(false);
  const result = await runWith(review, JSON.stringify({ opinions: [{ quote: "夜色如墨。", comment: "比喻可以更具体。" }] }));
  expect(result.state).toBe("completed");
  const { prompt } = calls[1]!.request;
  expect(prompt).toContain("灯灭了。");
  expect(prompt).toContain("夜色如墨。");
  expect(prompt).not.toMatch(/%%|私密批注/u);
});

const noteBreaks = [
  ["LS", "\u2028"], ["PS", "\u2029"], ["CR", "\r"], ["CRLF", "\r\n"], ["LF", "\n"],
] as const;

it.each(noteBreaks)("P2-8：%s 批注前后均可返修并采纳，禁止吞掉行首换行", async (_, separator) => {
  const body = ["灯灭了。", "%% 私密批注", "夜色如墨。"].join(separator);
  const { task, topic, runWith, session, read } = fixture();
  const draft = await runWith(task, chapter("关门", "灯灭了。"));
  // 直接装入已有稿版的原始换行，编辑入口会拒绝含 CR 的新正文。
  const saved = read();
  session.store.updateTopic({ ...saved, candidates: [{ ...saved.candidates[0]!, text: body }] });
  for (const [quote, insert] of [["夜色如墨。", "夜幕低垂。"], ["灯灭了。", "灯熄了。"]] as const) {
    const from = body.indexOf(quote);
    const span = exactSpan(body, from, from + quote.length);
    expect(preservesPrivateNoteLines(body, span, insert)).toBe(true);
    expect(rendererPreservesPrivateNoteLines(body, span, insert)).toBe(true);
    const revised = await runWith({ ...task, intent: "revise", expectedRevision: read().revision,
      candidate: draft.result!, span }, insert);
    expect(revised.state).toBe("completed");
    expect(calls.at(-1)!.request.prompt).toContain(quote);
    expect(calls.at(-1)!.request.prompt).not.toMatch(/%%|私密批注/u);
    expect(read().candidates.at(-1)!.text).toBe(body.replace(quote, insert));
  }
  const throughBreak = { from: 0, to: body.indexOf("%%") };
  expect(preservesPrivateNoteLines(body, throughBreak, "灯熄了。")).toBe(false);
  expect(rendererPreservesPrivateNoteLines(body, throughBreak, "灯熄了。")).toBe(false);
});

it.each(noteBreaks)("P1-8：%s 之间的多句批注不参与审稿定位、净稿或样章提取", (_, separator) => {
  const hidden = "这句绝不能拿去提取文风例句。";
  const body = ["灯灭了。", "\u3000%% 私密批注。" + hidden, "夜色如墨。"].join(separator);
  const from = body.indexOf(hidden);
  expect(overlapsPrivateNoteLine(body, from, from + hidden.length)).toBe(true);
  expect(overlapsPrivateNoteLine(body, body.indexOf("夜"), body.length)).toBe(false);
  expect(formatPlatformCleanManuscript({ title: "关门", body })).toMatchObject({
    text: "\u3000\u3000灯灭了。\n\n\u3000\u3000夜色如墨。", paragraphCount: 2, charCount: 9,
  });
  expect(analyzeProseStyle([{ chapterId: "c1", body }])).toMatchObject({
    metrics: { totalChars: 9, singleSentenceParagraphRatio: 1 }, examples: [],
  });
});

it("F01：审稿拒绝私密行内部、带标记及跨行的引文，仍可定位相邻正文", () => {
  const body = `${line}\n \t%% ${note}\n灯灭了。`;
  const review = (quote: string) => readReview(JSON.stringify({ opinions: [{ quote, comment: "多余" }] }), body, 0, body.length, []);
  for (const quote of [note, "第三根柱子", `%% ${note}`, `去。\n \t%% `, `${note}\n灯灭了。`]) {
    expect(() => review(quote)).toThrow("审稿意见引用的原句无法定位到该稿版。");
  }
  expect(review(line)[0]?.span).toEqual({ ...exactSpan(line, 0, line.length), suffix: "\n" });
});

it("审稿先核对投影中的重句，跨批注引文不能错绑到后文", () => {
  const quote = "风起。\n雨停。";
  const raw = JSON.stringify({ opinions: [{ quote, comment: "转折太快" }] });
  const first = "风起。\n%% 阿锦\n雨停。";
  const body = first + "\n" + quote;
  expect(() => readReviewBundle(raw, body, 0, body.length, [])).toThrow("审稿意见引用了重句，请缩小审阅范围。");
  expect(() => readReviewBundle(raw, body, 0, first.length, [])).toThrow(/跨越了私密批注/u);
  expect(() => readReviewBundle(raw, body, body.indexOf("阿锦"), body.length, [])).toThrow(/未闭合的私密批注/u);
  const start = first.length + 1;
  expect(readReviewBundle(raw, body, start, body.length, []).opinions[0]?.span.from).toBe(start);
});

it("审稿原句两侧的邻文止于私密行，仍可在原稿唯一定位", () => {
  const body = "%% 秘密甲\n风起。" + line + "雨停。\n  %% 秘密乙";
  const raw = JSON.stringify({ opinions: [{ quote: line, comment: "动机不清" }] });
  const span = readReviewBundle(raw, body, 0, body.length, []).opinions[0]!.span;
  expect(span).toMatchObject({ quote: line, prefix: "风起。", suffix: "雨停。\n" });
  expect(locateSpan(body, span, true)).toEqual({ from: body.indexOf(line), to: body.indexOf(line) + line.length });
});

it("P2-R3-02：章选区审稿落库裁去意见、任务和消息的私密邻文，重开仍能原位定位并返修", async () => {
  const body = "%% 纸条藏在桥下\n" + line + "\n%% 阿锦是凶手\n灯灭了。";
  const { task, topic, target, runWith, open } = fixture(false, undefined, { line: body });
  const start = body.indexOf(line);
  const span = exactSpan(body, start, start + line.length);
  expect(span.suffix).toContain("%% 阿锦是凶手");
  const review = await runWith({ ...task, intent: "review", target: { ...target, span } },
    JSON.stringify({ opinions: [{ quote: line, comment: "动机不清。" }] }));
  expect(review.state).toBe("completed");
  const reopened = open().readTopic(topic.id);
  const opinion = reopened.opinions[0]!;
  const run = reopened.runs[0]!;
  const message = reopened.messages.find((item) => item.id === run.task.id)!;
  const spans = [opinion.target, run.task.target, message.target].map((target) => {
    if (target?.kind !== "chapter" || !target.span) throw new Error("缺少原章选区");
    return target.span;
  });
  for (const saved of [opinion.span, ...spans]) {
    expect(saved).toMatchObject({ prefix: "", suffix: "\n", quote: line });
    expect(locateSpan(body, saved, true)).toEqual({ from: span.from, to: span.to });
  }
  expect(JSON.stringify([opinion, run.task.target, message.target])).not.toMatch(/%%|阿锦是凶手|纸条藏在桥下/u);
  const repair = await runWith({ ...task, intent: "revise", expectedRevision: reopened.revision,
    target: run.task.target, opinionId: opinion.id }, "老崔推上门闩。");
  expect(repair.state).toBe("completed");
  expect(JSON.stringify(calls)).not.toMatch(/%%|阿锦是凶手|纸条藏在桥下/u);
});

it("P2-R3-02：去掉邻文批注后无法区分重句，拒绝登记且不保存原批注", async () => {
  const body = `${line}\n%% 甲场\n${line}\n%% 乙场`;
  const { task, topic, target, session, read } = fixture(false, undefined, { line: body });
  const span = exactSpan(body, 0, line.length);
  expect(locateSpan(body, span, true)).toEqual({ from: 0, to: line.length });
  await expect(session.prepareRun(topic.id, { ...task, intent: "review", target: { ...target, span } }))
    .rejects.toMatchObject({ code: "TARGET_CHANGED", message: expect.stringContaining("无法唯一定位") });
  expect(read().runs).toEqual([]);
  expect(read().messages).toEqual([]);
  expect(calls).toHaveLength(0);
});

it("P2-R3-02：审稿选区跨完整批注，只审选区内的公开正文，原选区不落库", async () => {
  const selected = `${line}\n%% 阿锦是凶手\n灯灭了。`;
  const { task, topic, target, runWith, open } = fixture(false, undefined, { line: selected + "\n夜船靠岸。" });
  const span = exactSpan(selected, 0, selected.length);
  const run = await runWith({ ...task, intent: "review", target: { ...target, span } },
    JSON.stringify({ opinions: [{ quote: line, comment: "动机不清。" }] }));
  expect(run.state).toBe("completed");
  expect(calls[0]!.request.prompt).toContain("灯灭了。");
  expect(JSON.stringify(calls)).not.toMatch(/%%|阿锦是凶手|夜船靠岸/u);
  const stored = open().readTopic(topic.id);
  expect(stored.opinions[0]?.span.quote).toBe(line);
  expect(JSON.stringify(stored)).not.toMatch(/%%|阿锦是凶手/u);
});

it("同一主题同版双路并发，先回潜台词再回动作，重开后两稿及运行各自完整", async () => {
  const { session, topic, task, open, read, waitForRun } = fixture();
  const [action, subtext] = await Promise.all([
    session.prepareRun(topic.id, { ...task, raceVariant: "action" }),
    session.prepareRun(topic.id, { ...task, raceVariant: "subtext" }),
  ]);
  action.start();
  await vi.waitFor(() => expect(calls).toHaveLength(1));
  subtext.start();
  await vi.waitFor(() => expect(calls).toHaveLength(2));
  const slow = calls.find(({ request }) => request.system.includes("外部动作博弈"))!;
  const fast = calls.find(({ request }) => request.system.includes("人物潜台词试探"))!;
  const a = "他蹬开跳板，船冲进了雾里。";
  const b = "“还留一盏？”她捏住了灯芯。";
  fast.respond(chapter("留灯", b));
  await waitForRun(subtext.runId);
  expect(read().runs.find((run) => run.id === action.runId)?.state).toBe("running");
  expect(read().candidates.map((item) => item.text)).toEqual([b]);
  slow.respond(chapter("开船", a));
  await waitForRun(action.runId);
  session.close();
  const saved = open().readTopic(topic.id);
  expect(saved.revision).toBe(topic.revision + 4);
  expect(saved.messages).toHaveLength(2);
  expect(saved.candidates).toHaveLength(2);
  expect(saved.runs).toHaveLength(2);
  for (const [runId, raceVariant, text] of [[action.runId, "action", a], [subtext.runId, "subtext", b]]) {
    const candidate = saved.candidates.find((item) => item.runId === runId);
    expect(candidate).toMatchObject({ text, target: task.target });
    expect(saved.runs.find((run) => run.id === runId)).toMatchObject({
      task: { raceVariant }, state: "completed", phase: "finished", preview: text, result: candidate!.ref,
    });
  }
  expect(calls).toHaveLength(2);
});

it.each(["completed", "failed", "cancelled"])("赛马第一路先 %s，第二路仍按同组原版本登记和完成", async (outcome) => {
  const { topic, task, session, runWith, read } = fixture();
  const first = { ...task, raceGroupId: "race1", raceVariant: "action" as const };
  if (outcome === "cancelled") {
    const prepared = await session.prepareRun(topic.id, first);
    session.cancel(prepared.runId);
    prepared.start();
    await vi.waitFor(() => expect(read().runs[0]?.state).toBe("cancelled"));
  } else {
    const action = await runWith(first, outcome === "completed" ? chapter("开船", "他推开船。") : "没有交稿");
    expect(action.state).toBe(outcome);
  }
  expect(read().revision).toBe(topic.revision + 2);
  const second = { ...first, raceVariant: "subtext" as const };
  for (const invalid of [first, { ...second, raceGroupId: "other" }, { ...second, raceGroupId: undefined },
    { ...second, target: { ...second.target!, title: "异稿" } }]) {
    await expect(session.prepareRun(topic.id, invalid)).rejects.toMatchObject({ code: "VERSION_CHANGED" });
  }
  const subtext = await runWith(second, chapter("留灯", "“还留一盏？”"));
  expect(subtext).toMatchObject({ state: "completed", task: { expectedRevision: topic.revision, raceGroupId: "race1" } });
  expect(read().revision).toBe(topic.revision + 4);
  expect(read().runs).toHaveLength(2);
});

it("同组赛马在第一路运行中仍能用原版本登记第二路", async () => {
  const { topic, task, session, read } = fixture();
  const first = { ...task, raceGroupId: "race1", raceVariant: "action" as const };
  await session.prepareRun(topic.id, first);
  await expect(session.prepareRun(topic.id, { ...first, raceVariant: "subtext", instruction: "换一条路线。" }))
    .rejects.toMatchObject({ code: "VERSION_CHANGED" });
  await session.prepareRun(topic.id, { ...first, raceVariant: "subtext" });
  expect(read().runs.map((run) => run.task.expectedRevision)).toEqual([topic.revision, topic.revision]);
  session.close();
});

it("P1-A：极速完成后，第二路必须原样复用首次授权，不能夹带新父稿或改动任一任务字段", async () => {
  const { topic, task, session, runWith, read } = fixture();
  const reviewedMaterials = (await session.preview(topic.id, task)).materials.map((item) => item.key);
  expect(reviewedMaterials.length).toBeGreaterThan(0);
  const first: StudioTaskInput = { ...task, reviewedMaterials, raceGroupId: "fast", raceVariant: "action" };
  const a = await runWith(first, chapter("开船", "他推开船。"));
  expect(a.result).not.toBeNull();
  expect(a.task.lenses).toBeDefined();
  const second: StudioTaskInput = { ...first, raceVariant: "subtext" };
  const changes: Partial<StudioTaskInput>[] = [
    { parents: [a.result!] }, { useCurrent: true }, { candidate: a.result! }, { instruction: "换一个结局。" },
    { parents: [a.result!], useCurrent: true, reviewedMaterials: [] },
    { reviewedMaterials: [] }, { omitted: reviewedMaterials }, { sources: [] }, { witnessed: ["new"] },
    { decisions: [{ id: "new", version: 1, topicId: topic.id }] }, { profileId: "other" }, { profileVersion: 2 },
    { lenses: [] }, { scene: {} }, { restricted: true }, { weaveForeshadowIds: ["new"] }, { allowDraft: true },
    { contextId: "other" }, { messageId: "other" }, { optionMessageId: "other" }, { continuation: true },
    { pickup: "other" }, { matrix: true }, { audition: true }, { unstuck: true }, { microPolish: true },
    { readerJury: true }, { reviewMode: "blind" }, { opinionId: "other" }, { polish: "style" },
    { span: exactSpan(line, 0, line.length) },
  ];
  for (const change of changes) {
    await expect(session.prepareRun(topic.id, { ...second, ...change }), JSON.stringify(change))
      .rejects.toMatchObject({ code: "VERSION_CHANGED" });
  }
  expect(calls).toHaveLength(1);
  expect(read().runs).toHaveLength(1);
  expect(await runWith(second, chapter("留灯", "她捏住灯芯。"))).toMatchObject({
    state: "completed", task: { expectedRevision: 1, raceVariant: "subtext" },
  });
  expect(read().candidates.map((item) => item.parents)).toEqual([[], []]);
});

it("同组赛马第一路运行中，第二路准备期间插入私密备注则拒绝", async () => {
  const { topic, task, session, read } = fixture();
  const first = { ...task, raceGroupId: "race1", raceVariant: "action" as const };
  await session.prepareRun(topic.id, first);
  const second = { ...first, raceVariant: "subtext" as const };
  const pending = session.prepareRun(topic.id, second);
  session.editTopic({ kind: "privateNote", topicId: topic.id, expectedRevision: read().revision, text: privateNote });
  await expect(pending).rejects.toMatchObject({ code: "NEEDS_REVIEW", message: privacyChanged });
  await expect(session.prepareRun(topic.id, second)).rejects.toMatchObject({ code: "VERSION_CHANGED" });
  expect(read().runs).toHaveLength(1);
  session.close();
  expect(calls).toHaveLength(0);
});

it("同组赛马第一路结束后插入用户编辑，第二路不能借用旧版", async () => {
  const { topic, task, session, read, runWith } = fixture();
  const first = { ...task, raceGroupId: "race1", raceVariant: "action" as const };
  await runWith(first, chapter("开船", "他推开船。"));
  session.editTopic({ kind: "privateNote", topicId: topic.id, expectedRevision: read().revision, text: privateNote });
  await expect(session.prepareRun(topic.id, { ...first, raceVariant: "subtext" })).rejects.toMatchObject({ code: "VERSION_CHANGED" });
  expect(calls).toHaveLength(1);
});

it("跨主题点运行条优先跟进所选任务，普通打开仍可读旧稿", async () => {
  const { task, topic, read, session, runWith } = fixture();
  const completed = await runWith(task, chapter("开船", "船开了。"));
  const old = read();
  const { runId } = await session.prepareRun(topic.id, { ...task, expectedRevision: old.revision });
  const live = [{ topicId: topic.id, runId, task }];
  const expected = { view: "stream", streamId: runId, followId: runId };
  expect(resolveTopicOpening(old, live, runId)).toMatchObject(expected);
  expect(resolveTopicOpening(old, [{ ...live[0]!, topicId: "other" }], runId).view).toBe("reading");
  await session.prepareRun(topic.id, { ...task, expectedRevision: read().revision });
  expect(resolveTopicOpening(read(), [], runId)).toMatchObject(expected);
  expect(resolveTopicOpening(read(), live, runId)).toMatchObject(expected);
  expect(resolveTopicOpening(read(), live).view).toBe("reading");
  expect(resolveTopicOpening(read(), [], completed.id).view).toBe("reading");
  session.close();
  expect(resolveTopicOpening(read(), [], runId)).toMatchObject({ view: "stream", streamId: runId, followId: undefined });
});

it("P2-E：等待主题期间所点任务已结束，旧运行条和其他候选不能抢走结果或恢复卡", async () => {
  const { task, topic, read, runWith } = fixture();
  const a = await runWith(task, chapter("开船", "他推开船。"));
  const live = [{ topicId: topic.id, runId: a.id, task }];
  await runWith({ ...task, expectedRevision: read().revision }, chapter("留灯", "她捏住灯芯。"));
  const next = read();
  expect(resolveTopicOpening(next, live, a.id)).toMatchObject({ view: "reading", version: a.result,
    entrance: "draft", followId: undefined, streamId: undefined });
  for (const state of ["failed", "cancelled"] as const) {
    const failed = { ...a, state, result: null };
    expect(resolveTopicOpening({ ...next, runs: [failed, next.runs[1]!] }, live, a.id))
      .toMatchObject({ view: "stream", streamId: a.id, followId: undefined });
  }
  for (const candidate of [undefined, a.result!]) {
    const review = { ...a, result: null, task: { ...a.task, intent: "review" as const, candidate } };
    expect(resolveTopicOpening({ ...next, runs: [review] }, live, a.id)).toMatchObject({
      view: candidate ? "reading" : "discussion", panel: "opinions", version: candidate ?? null,
    });
  }
  const discuss = { ...a, result: null, task: { ...a.task, intent: "discuss" as const } };
  expect(resolveTopicOpening({ ...next, runs: [discuss] }, live, a.id)).toMatchObject({ view: "discussion", panel: null });
});

it("直调运行也不能织入没有公开铺垫的伏笔", async () => {
  const { session, topic, task } = fixture(true);
  await expect(session.prepareRun(topic.id, { ...task, weaveForeshadowIds: ["未埋下"] })).rejects.toMatchObject({
    code: "NEEDS_REVIEW", message: expect.stringContaining("对当前视角公开"),
  });
  expect(calls).toHaveLength(0);
});

it("P2-A：工具查据时红绳铺垫失效，续轮必须停止，不能静默丢弃后交稿", async () => {
  const plant = "黑猫蹲在檐下，脖子上系着一根红绳。";
  const { session, topic, task, read, book, index } = fixture(true, undefined, { plant });
  const selected = { ...task, weaveForeshadowIds: ["红绳"] };
  const preview = await session.preview(topic.id, selected);
  expect(preview.openThreadItems).toContainEqual(expect.objectContaining({ id: "红绳", hasPublicPlant: true }));
  const key = preview.materials.find((item) => item.text === plant)!.key;
  const removed = await session.preview(topic.id, { ...selected, omitted: [key] });
  expect(removed.openThreadItems).toEqual(preview.openThreadItems);
  expect(removed.materials.some((item) => item.text === plant)).toBe(false);
  const find = vi.spyOn(index, "find").mockImplementationOnce(async () => {
    const file = path.join(book, "manuscript/v_river/c1.md");
    fs.writeFileSync(file, fs.readFileSync(file, "utf8").replace(plant, "门前空无一物。"));
    return { hits: [], notice: null, progress: { state: "ready", indexed: 3, total: 3 } };
  });
  const run = await session.prepareRun(topic.id, { ...selected, reviewedMaterials: preview.materials.map((item) => item.key) });
  run.start();
  await vi.waitFor(() => expect(calls).toHaveLength(1));
  expect(calls[0]!.request.prompt).toContain(plant);
  calls[0]!.respond({ query: "黑猫" });
  await vi.waitFor(() => expect(find).toHaveBeenCalledWith({ kind: "text", query: "黑猫" }));
  await vi.waitFor(() => expect(calls.length === 2 || !session.hasActiveRun).toBe(true));
  expect(calls).toHaveLength(1);
  expect(read().runs[0]).toMatchObject({ state: "failed", result: null, message: bookChanged });
  await expect(session.prepareRun(topic.id, { ...selected, expectedRevision: read().revision })).rejects.toMatchObject({
    code: "NEEDS_REVIEW", message: "只能织入已埋下并对当前视角公开的伏笔，备注会留在本机。",
  });
  expect(read().candidates).toEqual([]);
});

it("终态写盘失败，事件及即时重读均失败且没有可采纳结果", async () => {
  const { session, topic, task, emit } = fixture();
  const prepared = await session.prepareRun(topic.id, task);
  const observed: string[] = [];
  emit.mockImplementation((event) => {
    if (event.event === "terminal") observed.push(session.readTopic(topic.id).runs[0]!.state);
  });
  vi.spyOn(session.store, "updateTopic").mockImplementationOnce(() => { throw new Error("disk full"); });
  prepared.start();
  await vi.waitFor(() => expect(calls).toHaveLength(1));
  calls[0]!.respond(chapter("开船", "他推开船。"));
  await vi.waitFor(() => expect(session.hasActiveRun).toBe(false));
  const message = "创作结果无法写入本机，待核对存储空间和权限。";
  expect(emit).toHaveBeenCalledWith(expect.objectContaining({ event: "terminal", state: "failed", message, result: null }));
  expect(observed).toEqual(["failed"]);
  expect(session.readTopic(topic.id)).toMatchObject({ candidates: [], runs: [
    { id: prepared.runId, state: "failed", phase: "finished", message, result: null, opinionIds: [] },
  ] });
});

it("P2-D：终态写盘失败后，原样保存、实际编辑及版本冲突回执都覆盖过期运行状态", async () => {
  const { session, topic, task, read, runWith } = fixture();
  const good = await runWith(task, chapter("开船", "他推开船。"));
  const prepared = await session.prepareRun(topic.id, { ...task, expectedRevision: read().revision });
  vi.spyOn(session.store, "updateTopic").mockImplementationOnce(() => { throw new Error("disk full"); });
  prepared.start();
  await vi.waitFor(() => expect(calls).toHaveLength(2));
  calls[1]!.respond(chapter("留灯", "她捏住灯芯。"));
  await vi.waitFor(() => expect(session.hasActiveRun).toBe(false));
  expect(read().runs[1]?.state).toBe("running");
  const edit = { kind: "editCandidate" as const, topicId: topic.id, expectedRevision: read().revision,
    candidate: good.result!, text: "他推开船。" };
  const failed = { id: prepared.runId, state: "failed", result: null };
  expect(session.editTopic(edit).runs[1]).toMatchObject(failed);
  const conflict = { code: "VERSION_CHANGED", current: expect.objectContaining({
    runs: expect.arrayContaining([expect.objectContaining(failed)]),
  }) };
  expect(() => session.editTopic({ ...edit, candidate: { ...good.result!, version: 42 } }))
    .toThrow(expect.objectContaining(conflict));
  await expect(session.prepareRun(topic.id, { ...task, expectedRevision: read().revision,
    decisions: [{ topicId: topic.id, id: "missing", version: 1 }] })).rejects.toMatchObject(conflict);
  expect(session.editTopic({ ...edit, text: "他跳上船。" }).runs[1]).toMatchObject(failed);
  expect(() => session.editTopic(edit)).toThrow(expect.objectContaining(conflict));
});

it("终态监听抛错不能把已落盘的完成事件改发为失败", async () => {
  const { task, emit, runWith, open, topic } = fixture();
  emit.mockImplementation((event) => { if (event.event === "terminal") throw new Error("listener"); });
  await runWith(task, chapter("开船", "他推开船。"));
  expect(emit.mock.calls.flatMap(([event]) => event.event === "terminal" ? [event.state] : [])).toEqual(["completed"]);
  expect(open().readTopic(topic.id).runs[0]?.state).toBe("completed");
});

it("普通起草不能绕过准备期间的主题版本变化", async () => {
  const { session, topic, task } = fixture();
  const pending = session.prepareRun(topic.id, task);
  session.editTopic({ kind: "privateNote", topicId: topic.id, expectedRevision: topic.revision, text: privateNote });
  await expect(pending).rejects.toMatchObject({ code: "NEEDS_REVIEW", message: privacyChanged });
  await expect(session.prepareRun(topic.id, task)).rejects.toMatchObject({ code: "VERSION_CHANGED" });
  expect(session.storedTopic(topic.id).runs).toHaveLength(0);
  expect(calls).toHaveLength(0);
});

it("同一镜头不能重复占用同一预览版本", async () => {
  const { session, topic, task, read } = fixture();
  const same = { ...task, raceVariant: "action" as const };
  const prepared = await Promise.allSettled([session.prepareRun(topic.id, same), session.prepareRun(topic.id, same)]);
  expect(prepared.filter((item) => item.status === "rejected")).toMatchObject([{ reason: { code: "VERSION_CHANGED" } }]);
  expect(read().runs).toHaveLength(1);
  session.close();
});

it("反套路三选一在一次讨论请求内完成，保留原有答复及选项", async () => {
  const { session, topic, task, read, waitForRun } = fixture();
  const discuss: StudioTaskInput = { ...task, intent: "discuss", unstuck: true, instruction: "渡口接下来怎么写？" };
  const preview = await session.preview(topic.id, discuss);
  expect(preview.blocked).toBe(false);
  const run = await session.prepareRun(topic.id, { ...discuss, reviewedMaterials: preview.materials.map((item) => item.key) });
  run.start();
  await vi.waitFor(() => expect(calls).toHaveLength(1));
  expect(calls[0]!.request.system).toContain("反套路三选一破局");
  expect(calls[0]!.request.system).toContain("options 必须包含恰好 3 个走向");
  expect(calls[0]!.request.system).not.toContain("补问时 options 可为空");
  const options = ["退票", "换船", "拆桥"].map((title) => ({ title, consequence: "渡口停航", scenes: ["船夫" + title] }));
  calls[0]!.respond(JSON.stringify({ reply: "挑一个方向。", options }));
  await waitForRun(run.runId);
  expect(read().messages.at(-1)).toMatchObject({ role: "assistant", text: "挑一个方向。", options });
  expect(calls).toHaveLength(1);
});

it.each([0, 1, 5])("反套路破局拒收 %i 个走向，普通讨论仍允许", async (count) => {
  const { task, read, runWith } = fixture();
  const options = Array.from({ length: count }, (_, i) => ({ title: "过河" + i, consequence: "停航" + i, scenes: ["离开" + i] }));
  const raw = JSON.stringify({ reply: "选方向", options });
  expect(readDiscussion(raw, []).options).toHaveLength(count);
  expect(() => readDiscussion(raw, [], false, false, [], true)).toThrow(expect.objectContaining({ code: "INVALID_MODEL_OUTPUT" }));
  const result = await runWith({ ...task, intent: "discuss", unstuck: true }, raw);
  expect(result).toMatchObject({ state: "failed", message: "反套路破局须返回 2 至 4 个不同走向，请重试。" });
  expect(read().messages.some((message) => message.role === "assistant")).toBe(false);
});

it.each([2, 3, 4])("反套路破局放行 %i 个互异非空走向", async (count) => {
  const { task, read, runWith } = fixture();
  const options = Array.from({ length: count }, (_, i) => ({ title: "过河" + i, consequence: "停航" + i, scenes: ["船夫离开" + i] }));
  const raw = JSON.stringify({ reply: "选方向", options });
  expect(readDiscussion(raw, [], false, false, [], true).options).toHaveLength(count);
  const result = await runWith({ ...task, intent: "discuss", unstuck: true }, raw);
  expect(result).toMatchObject({ state: "completed" });
  expect(read().messages.at(-1)?.options).toHaveLength(count);
});

it("P2-F：三选一拒绝空场景、重复走向和只改格式的标题或情节", () => {
  const option = (title: string) => ({ title, consequence: "停航", scenes: ["船夫" + title] });
  const [a, b, c] = [option("退票"), option("换船"), option("拆桥")];
  for (const options of [[a, a, a], [a, b, { ...c, scenes: [] }], [a, b, { ...c, title: "退、 票" }],
    [a, b, { ...c, consequence: "停，航", scenes: ["船夫 换船！"] }]]) {
    const raw = JSON.stringify({ reply: "请选择", options });
    expect(() => readDiscussion(raw, [], false, false, [], true)).toThrow(expect.objectContaining({ code: "INVALID_MODEL_OUTPUT" }));
    expect(readDiscussion(raw, []).options).toHaveLength(3);
  }
});

it("反套路即使有三个选项也不能夹带选后起草", () => {
  const options = ["退票", "换船", "拆桥"].map((title) => ({ title, consequence: "停航", scenes: ["离开"] }));
  const raw = JSON.stringify({ reply: "选方向", options, draft: { option: 1, order: "original" } });
  expect(() => readDiscussion(raw, [], false, false, [], true)).toThrow("反套路破局须返回 2 至 4 个不同走向，请重试。");
});

it.each([true, false])("讨论转起草等候档案复核时另一稿先落库，复核通过=%s 时都保留先到稿与讨论答复", async (allowed) => {
  const guard = new ProfileResolutionGuard({ postRequest() { throw new Error("无需实际档案"); } });
  const { session, topic, task, target, read, waitForRun } = fixture(false, guard);
  session.store.updateTopic({ ...topic, messages: [{ id: "m", role: "assistant", target, text: "可先过江。", options: [
    { id: "o", title: "过江", consequence: "赶不上末班车", scenes: ["老崔撑开船。"], secret, clue: "船舱里有盏灯。" },
  ] }] });
  const discussion = await session.prepareRun(topic.id, { ...task, intent: "discuss", instruction: "选第一条写成整章。",
    messageId: "m", allowDraft: true });
  const draft = await session.prepareRun(topic.id, { ...task, expectedRevision: read().revision });
  discussion.start();
  await vi.waitFor(() => expect(calls).toHaveLength(1));
  draft.start();
  await vi.waitFor(() => expect(calls).toHaveLength(2));

  let resume: (() => void) | undefined;
  const verify = guard.verifyRunContinuation.bind(guard);
  vi.spyOn(guard, "verifyRunContinuation").mockImplementationOnce(async (...args) => {
    await new Promise<void>((resolve) => { resume = resolve; });
    return allowed ? verify(...args) : { ok: false, profile: null, reason: "disabled" };
  });
  calls[0]!.respond(JSON.stringify({ reply: "就选过江。", options: [], draft: { option: 1, order: "original" } }));
  await vi.waitFor(() => expect(resume).toBeDefined());
  calls[1]!.respond(chapter("先到", "半夜起了风。"));
  await waitForRun(draft.runId);
  resume!();
  if (allowed) {
    await vi.waitFor(() => expect(calls).toHaveLength(3));
    calls[2]!.respond(chapter("过江", "船篙探不到底。"));
    await waitForRun(discussion.runId);
  } else {
    await vi.waitFor(() => expect(read().runs[0]?.state).toBe("failed"));
  }
  const saved = read();
  for (const { request } of calls) expect(JSON.stringify(request)).not.toContain(secret);
  if (allowed) {
    expect(saved.decisions[0]?.option.secret).toBe(secret);
    expect(calls[2]!.request.prompt).toContain("船舱里有盏灯。");
  }
  expect(saved.runs[1]).toMatchObject({ id: draft.runId, state: "completed", result: saved.candidates[0]?.ref });
  expect(saved.candidates.map(({ title }) => title)).toEqual(allowed ? ["先到", "过江"] : ["先到"]);
  expect(saved.messages.filter((item) => item.text === "就选过江。")).toHaveLength(1);
  expect(saved.decisions).toHaveLength(allowed ? 1 : 0);
});

it.each([note, thread, privateNote, secret, chapterNote, privateFact, futureFact])("盲读本机核对「%s」，预测只写入运行记录，返修只发送意见", async (prediction) => {
  const { session, topic, task, target, open, read, waitForRun } = fixture(true);
  const review = await session.prepareRun(topic.id, { ...task, intent: "review", readerJury: true, instruction: "盲读本章。" });
  review.start();
  await vi.waitFor(() => expect(calls).toHaveLength(1));
  expect(calls[0]!.request.system).toContain("三人读者团");
  const comment = "推门闩的动机不清。";
  calls[0]!.respond(JSON.stringify({ prediction, opinions: [{ quote: line, persona: "character", comment }] }));
  await waitForRun(review.runId);
  const saved = open().readTopic(topic.id);
  expect(saved.runs[0]?.blindPrediction).toMatchObject({ level: "leak_risk", readerGuess: prediction });
  expect(saved.opinions).toHaveLength(1);
  const opinion = saved.opinions[0]!;
  expect(opinion).toMatchObject({ persona: "character", text: comment });
  expect(JSON.stringify(opinion)).not.toContain(prediction);

  const revise = { ...task, expectedRevision: read().revision, intent: "revise" as const, target: { ...target, span: opinion.span },
    instruction: "按意见修改。", opinionId: opinion.id };
  const preview = await session.preview(topic.id, revise);
  const repair = await session.prepareRun(topic.id, { ...revise, reviewedMaterials: preview.materials.map((item) => item.key) });
  repair.start();
  await vi.waitFor(() => expect(calls).toHaveLength(2));
  expect(calls[1]!.request.prompt).toContain(comment);
  for (const hidden of [note, thread, privateNote, secret, chapterNote, privateFact, futureFact, "阿锦"]) {
    for (const { request } of calls) expect(JSON.stringify(request)).not.toContain(hidden);
  }
  calls[1]!.respond("听见门外的脚步声，老崔推上了门闩。");
  await waitForRun(repair.runId);
  expect(calls).toHaveLength(2);
});

it.each([
  ["明天会起风，渡口停航。", "渡、口 停航，转折太快。"],
  ["猜测船夫其实是总督的长子。", "船夫，其实是总……写得太明。"],
  ["钥匙在ＡＢ屋！", "钥匙在ab屋，容易猜到。"],
])("审稿拒绝改标点、摘分句或截取六字窗口的预测夹带：%s", (prediction, comment) => {
  const raw = JSON.stringify({ prediction, opinions: [{ quote: line, comment }] });
  expect(() => readReviewBundle(raw, line, 0, line.length, [])).toThrow("审稿意见夹带了盲读预测，不能用于返修。");
});

it.each([
  ["红伞，是暗号。", "红伞是暗号，别提前说破。"],
  ["子时，东门。", "子时东门换防。"],
  ["Ａ，Ｂ。", "a b 太显眼。"],
])("P0-B：夹带短预测 %s 的意见在解析时拒绝，不落库", async (prediction, comment) => {
  const { task, read, runWith } = fixture(true, undefined, { secret: "红伞是暗号" });
  const raw = JSON.stringify({ prediction, opinions: [{ quote: line, comment }] });
  const message = "审稿意见夹带了盲读预测，不能用于返修。";
  expect(() => readReviewBundle(raw, line, 0, line.length, [])).toThrow(expect.objectContaining({ code: "INVALID_MODEL_OUTPUT", message }));
  expect(await runWith({ ...task, intent: "review", readerJury: true }, raw)).toMatchObject({ state: "failed", message });
  expect(read().opinions).toHaveLength(0);
});

async function expectBlindRevisionBlocked({ task, topic, target, open }: ReturnType<typeof fixture>) {
  const prior = calls.length;
  const reopened = open();
  const saved = reopened.readTopic(topic.id);
  expect(saved.opinions.length).toBeGreaterThan(0);
  for (const opinion of saved.opinions) {
    const revise: StudioTaskInput = { ...task, intent: "revise", expectedRevision: saved.revision,
      target: { ...target, span: opinion.span }, opinionId: opinion.id };
    const error = { code: "NEEDS_REVIEW", message: expect.stringContaining("仅供本地参考") };
    await expect(reopened.preview(topic.id, revise)).rejects.toMatchObject(error);
    await expect(reopened.prepareRun(topic.id, revise)).rejects.toMatchObject(error);
  }
  expect(reopened.readTopic(topic.id).runs).toHaveLength(saved.runs.length);
  expect(calls).toHaveLength(prior);
}

const umbrella = "红伞是暗号";
const umbrellaReview = JSON.stringify({ opinions: [{ quote: line, comment: umbrella + "，别提前说破。" }] });

async function expectDraftBlocked({ session, task, topic, read }: ReturnType<typeof fixture>, instruction = "别写出红伞是暗号。") {
  const before = calls.length;
  const input = { ...task, expectedRevision: read().revision, instruction };
  const preview = await session.preview(topic.id, input);
  expect(preview.blocked).toBe(true);
  await expect(session.prepareRun(topic.id, { ...input, reviewedMaterials: preview.materials.map((m) => m.key) }))
    .rejects.toMatchObject({ code: "NEEDS_REVIEW" });
  expect(calls).toHaveLength(before);
}

function seedCandidate({ session, target, topic }: ReturnType<typeof fixture>, text: string) {
  const ref = { id: "draft", version: 1 };
  session.store.updateTopic({ ...topic, candidates: [{ ref, text, title: "旧稿", target,
    parents: [], decisions: [], scene: {}, replacement: null, runId: "earlier", at: 1 }] });
  return ref;
}

it("P0-R6-02：候选批注逐级撤销四个章题的公开依据，第五级丁卫不能出站", async () => {
  const book = sampleDirectory();
  const chain = ["初始秘密", "甲卫", "乙卫", "丙卫", "丁卫"];
  const chapters = chain.slice(1).map((title, i) => ({
    id: `c${i + 1}`, order: i + 1, title, body: `${title}推开了城门。`,
  }));
  writeChapters(book, chapters);
  // 全局讨论中，每个章题只由本章的动作句佐证，上一条批注会锁住该句所属的事实。
  const facts = chapters.map(({ id, body }, i) => {
    const start = { chapter: id, edge: "start" };
    return { id: `f${i}`, text: `${chain[i]}掌管城门。`, source: { chapter: id, quote: body },
      validFrom: start, readerFrom: start, knowledge: { learned: [], commonFrom: start } };
  });
  fs.writeFileSync(path.join(book, "codex/guard.yaml"),
    "id: guard\nkind: character\nname: 守将\nfacts: " + JSON.stringify(facts) + "\n", { flag: "wx" });
  const sample = openFixture(book, "c4");
  const { session, topic, task, read } = sample;
  seedCandidate(sample, chapters.map(({ title }) => `%% ${title}`).join("\n"));
  const discuss = { ...task, expectedRevision: read().revision, intent: "discuss", target: null, instruction: "讨论丁卫的去向。" } as const;
  expect((await session.preview(topic.id, discuss)).blocked).toBe(false);

  const other = session.editTopic({ kind: "create", title: "底牌" });
  seedCandidate({ ...sample, topic: other }, "%% 初始秘密");
  const preview = await session.preview(topic.id, discuss);
  expect(preview.blocked).toBe(true);
  await expect(session.prepareRun(topic.id, { ...discuss, reviewedMaterials: preview.materials.map((item) => item.key) }))
    .rejects.toMatchObject({ code: "NEEDS_REVIEW" });
  expect(calls).toHaveLength(0);
});

const judgeFact = "白衣判官把朱雀令牌藏在东门石狮下";

it.each(["主题备注", "候选批注"])("P0-03：%s撤销事实后，关联候选的别名不能随起草或返修出站", async (source) => {
  // 在第三章写作，第一章章首公开的事实已可见。
  const sample = fixture(true, undefined, { alias: "白衣判官", publicFact: judgeFact, plant: "渔舟靠了岸。" });
  const { session, task, topic, target } = sample;
  vi.spyOn(sample.index, "find").mockResolvedValue({ hits: [], notice: null, progress: { state: "ready", indexed: 3, total: 3 } });
  const instruction = "写一写白衣判官的动作。";
  seedCandidate(sample, "灯灭了。\n%% 白衣判官");
  const visible = await session.preview(topic.id, { ...task, instruction });
  expect(visible.blocked).toBe(false);
  expect(visible.materials.some((item) => item.text.includes(judgeFact))).toBe(true);

  const other = session.editTopic({ kind: "create", title: "底牌" });
  if (source === "主题备注") {
    session.editTopic({ kind: "privateNote", topicId: other.id, expectedRevision: other.revision, text: "朱雀令牌" });
  } else {
    seedCandidate({ ...sample, topic: other }, "门开了。\n%% 朱雀令牌");
  }
  await expectDraftBlocked(sample, instruction);
  const revise = { ...task, intent: "revise", instruction, target: { ...target, span: exactSpan(line, 0, line.length) } } as const;
  expect((await session.preview(topic.id, revise)).blocked).toBe(true);
  await expect(session.prepareRun(topic.id, revise)).rejects.toMatchObject({ code: "NEEDS_REVIEW" });
  expect(calls).toHaveLength(0);
});

it("复合主题备注撤销事实后，同条备注中的别名也不再公开", async () => {
  const sample = fixture(true, undefined, { alias: "白衣判官", publicFact: judgeFact, plant: "渔舟靠了岸。" });
  const { session, task, topic, index } = sample;
  vi.spyOn(index, "find").mockResolvedValue({ hits: [], notice: null, progress: { state: "ready", indexed: 3, total: 3 } });
  const instruction = "写一写白衣判官的动作。";
  const other = session.editTopic({ kind: "create", title: "底牌" });
  const edited = session.editTopic({ kind: "privateNote", topicId: other.id, expectedRevision: other.revision, text: "渔船倾覆，白衣判官" });
  const visible = await session.preview(topic.id, { ...task, instruction });
  expect(visible.blocked).toBe(false);
  expect(visible.materials.some((item) => item.text.includes(judgeFact))).toBe(true);
  session.editTopic({ kind: "privateNote", topicId: other.id, expectedRevision: edited.revision, text: "朱雀令牌，白衣判官" });
  await expectDraftBlocked(sample, instruction);
});

it("P0-03：盲读按收紧后的公开词和事实核对意见，重开返修零出站", async () => {
  const sample = fixture(true, undefined, {
    alias: "白衣判官", publicFact: judgeFact, plant: "渔舟靠了岸。", privateNote: "朱雀令牌",
  });
  seedCandidate(sample, "灯灭了。\n%% 白衣判官");
  const comments = ["白衣判官出场太早。", "藏在东门石狮下的细节可以删掉。"];
  const review = await sample.runWith({ ...sample.task, intent: "review" },
    JSON.stringify({ opinions: comments.map((comment) => ({ quote: line, comment })) }));
  expect(review.state).toBe("completed");
  expect(sample.read().opinions.map((opinion) => opinion.restrictedLocalOnly)).toEqual([true, true]);
  await expectBlindRevisionBlocked(sample);
  expect(calls).toHaveLength(1);
  expect(JSON.stringify(calls[0]!.request)).not.toMatch(/白衣判官|朱雀令牌|东门石狮/u);
});

it.each([
  ["正式稿", "、"], ["候选稿", "、"], ["主题备注", "、"], ["伏笔", "、"],
  ["讨论选项", "，"], ["讨论选项", "、"], ["决定", "，"], ["决定", "、"],
])("P0-R4-01：%s中用「%s」分隔的秘密均不能随普通起草出站", async (source, separator) => {
  const compound = umbrella + separator + "青灯是陷阱";
  const sample = fixture(true, undefined, {
    note: source === "正式稿" ? compound : note,
    thread: source === "伏笔" ? compound : thread,
    privateNote: source === "主题备注" ? compound : privateNote,
    secret: source === "讨论选项" ? compound : secret,
  });
  const { session, target } = sample;
  if (source === "候选稿") seedCandidate(sample, "灯灭了。\n%% " + compound);
  if (source === "决定") {
    const other = session.editTopic({ kind: "create", title: "旧决定" });
    const option = { id: "o", title: "盘问", consequence: "停航", scenes: ["封门"], secret: compound, clue: "铜铃响" };
    session.store.updateTopic({ ...other, decisions: [{ ref: { topicId: other.id, id: "d", version: 1 }, option, messageId: "m", target }] });
  }
  await expectDraftBlocked(sample);
  await expectDraftBlocked(sample, "别写出青灯是陷阱。");
  expect(calls).toHaveLength(0);
});

it("P0-R4-01：主题备注按归一化后三字、选项按四字起拦截，短分句不单独封锁", async () => {
  const sample = fixture(true, undefined, { privateNote: "藏 书、云中阁", secret: "门-上钩，王叔弑君" });
  await expectDraftBlocked(sample, "不能写云中阁。");
  await expectDraftBlocked(sample, "不能写王叔弑君。");
  const safe = await sample.session.preview(sample.topic.id, { ...sample.task, instruction: "写出藏书和门上钩的细节。" });
  expect(safe.blocked).toBe(false);
});

it("整条备注不重复作为分句，去除分隔符后仅剩一段仍按长度提取", () => {
  expect(extractNoteClauses(" 林晚星 ", 3)).toEqual([]);
  expect(extractNoteClauses("， 林晚星 ：", 3)).toEqual(["林晚星"]);
  expect(extractNoteClauses("林晚星：其实是前朝遗孤")).toEqual(["其实是前朝遗孤"]);
});

it("公开人名被单独登记为完整备注时，讨论摘录仍剔除该人名", async () => {
  const { book, session, topic, task } = fixture();
  fs.writeFileSync(path.join(book, "codex/lin.yaml"), "id: lin\nkind: character\nname: 林晚星\nfacts: []\n", { flag: "wx" });
  session.store.updateTopic({ ...topic, privateNote: "林晚星", messages: [{
    id: "m", role: "assistant", target: null, text: "林晚星抬手叩门。", options: [
      { id: "o", title: "敲门", consequence: "无人应答", scenes: ["门内响起脚步声。"] },
    ],
  }] });
  const preview = await session.preview(topic.id, { ...task, intent: "discuss", target: null, messageId: "m" });
  expect(preview.blocked).toBe(false);
  const excerpt = preview.materials.find((item) => item.key.startsWith("message:"))?.text;
  expect(excerpt).toContain("门内响起脚步声。");
  expect(excerpt).not.toContain("林晚星");
});

it("P2-2：讨论摘录保留引号里的公开人名，剔除同一条主题备注中的身世", async () => {
  const { book, session, topic, task } = fixture();
  fs.writeFileSync(path.join(book, "codex/lin.yaml"), "id: lin\nkind: character\nname: 林晚星\nfacts: []\n", { flag: "wx" });
  const call = "“林晚星！”他喊道。";
  const hidden = "其实是前朝遗孤";
  session.store.updateTopic({ ...topic, privateNote: "林晚星：" + hidden, messages: [{
    id: "m", role: "assistant", target: null, text: call, options: [
      { id: "o", title: "敲门", consequence: "无人应答", scenes: ["门内响起脚步声。", "她" + hidden + "。"] },
    ],
  }] });
  const preview = await session.preview(topic.id, { ...task, intent: "discuss", target: null, messageId: "m" });
  expect(preview.blocked).toBe(false);
  const excerpt = preview.materials.find((item) => item.key.startsWith("message:"))?.text;
  expect(excerpt).toContain(call);
  expect(excerpt).toContain("门内响起脚步声。");
  expect(excerpt).not.toContain(hidden);
});

it("主题备注中的三字视角人物可用于讨论摘录和起草，身份底牌仍留在本机", async () => {
  const book = sampleDirectory();
  writeChapters(book, [{ id: "c1", order: 1, title: "夜渡", body: line,
    header: "pov: { mode: third_limited, entity: lin }\n" }]);
  fs.writeFileSync(path.join(book, "codex/lin.yaml"), "id: lin\nkind: character\nname: 林晚星\nfacts: []\n", { flag: "wx" });
  const sample = openFixture(book, "c1");
  const { session, topic, task, target, read, runWith, index } = sample;
  vi.spyOn(index, "find").mockResolvedValue({ hits: [], notice: null, progress: { state: "ready", indexed: 1, total: 1 } });
  const hidden = "其实是前朝遗孤";
  const clue = "林晚星抬手叩门。";
  session.store.updateTopic({ ...topic, privateNote: "林晚星：" + hidden, messages: [{
    id: "m", role: "assistant", target, text: "林晚星" + hidden + "。", options: [
      { id: "o", title: "敲门", consequence: "无人应答", scenes: ["门内响起脚步声。"], clue },
    ],
  }] });
  const discuss = { ...task, intent: "discuss", messageId: "m", instruction: "林晚星接下来怎么做？" } as const;
  const reply = await runWith({ ...discuss, expectedRevision: read().revision }, JSON.stringify({ reply: "先听脚步声。", options: [] }));
  expect(reply.state).toBe("completed");
  expect(calls[0]!.request.prompt).toContain(clue);
  const draft = await runWith({ ...task, expectedRevision: read().revision, instruction: "写林晚星在门外等候。" },
    chapter("夜渡", "林晚星收回手。"));
  expect(draft.state).toBe("completed");
  expect(calls[1]!.request.prompt).toContain("写林晚星在门外等候。");
  expect(JSON.stringify(calls)).not.toContain(hidden);
  await expectDraftBlocked(sample, "揭晓她" + hidden + "。");
  await expectDraftBlocked({ ...sample, task: discuss }, "讨论她" + hidden + "。");
});

it("伏笔中的四字公开实体可用于起草，身世分句仍留在本机", async () => {
  const sample = fixture();
  const { book, task, runWith, index } = sample;
  fs.writeFileSync(path.join(book, "codex/ming.yaml"), "id: ming\nkind: character\nname: 欧阳明日\nfacts: []\n", { flag: "wx" });
  vi.spyOn(index, "find").mockResolvedValue({ hits: [], notice: null, progress: { state: "ready", indexed: 1, total: 1 } });
  writeForeshadow(book, "bell", "欧阳明日：第三卷揭晓身世");
  const instruction = "写欧阳明日敲门。";
  const draft = await runWith({ ...task, instruction }, chapter("夜渡", "欧阳明日抬手叩门。"));
  expect(draft.state).toBe("completed");
  expect(calls[0]!.request.prompt).toContain(instruction);
  expect(JSON.stringify(calls)).not.toContain("第三卷揭晓身世");
  await expectDraftBlocked(sample, "别写出第三卷揭晓身世。");
});

it("P0-R4-01：另一主题的选项分句不能用于讨论、返修或查据回显", async () => {
  const { session, task, topic, target, index, read, waitForRun } = fixture(true, undefined, { secret: "红伞是暗号、青灯是陷阱" });
  const discussion = { ...task, intent: "discuss", target: null, instruction: "讨论关门的动作。" } as const;
  const repair = { ...task, intent: "revise", target: { ...target, span: exactSpan(line, 0, line.length) } } as const;
  for (const base of [discussion, repair]) {
    const input = { ...base, instruction: "别写出红伞是暗号。" };
    expect((await session.preview(topic.id, input)).blocked).toBe(true);
    await expect(session.prepareRun(topic.id, input)).rejects.toMatchObject({ code: "NEEDS_REVIEW" });
  }
  expect(calls).toHaveLength(0);
  const find = vi.spyOn(index, "find");
  const run = await session.prepareRun(topic.id, discussion);
  run.start();
  await vi.waitFor(() => expect(calls).toHaveLength(1));
  calls[0]!.respond({ query: "查找红伞是暗号的出处" });
  await vi.waitFor(() => expect(calls).toHaveLength(2));
  expect(find).not.toHaveBeenCalled();
  expect(calls[1]!.request.turns).toEqual([]);
  expect(JSON.stringify(calls)).not.toContain(umbrella);
  calls[1]!.respond(JSON.stringify({ reply: "先写风声。", options: [] }));
  await waitForRun(run.runId);
  expect(read().runs).toHaveLength(1);
});

it("P0-R4-02：老崔心里的别名不能让陆沉视角的盲读意见带出后章批注", async () => {
  const book = sampleDirectory();
  writeChapters(book, [
    { id: "c1", order: 1, title: "夜雨", header: "pov: { mode: third_limited, entity: cui }\n",
      body: "老崔心想，只有我知道红伞是暗号，绝不能告诉陆沉。" },
    { id: "c2", order: 2, title: "关门", header: "pov: { mode: third_limited, entity: lu }\n", body: line },
    { id: "c3", order: 3, title: "天明", body: "%% 红伞是暗号" },
  ]);
  for (const card of [{ id: "cui", name: "老崔", aliases: [umbrella] }, { id: "lu", name: "陆沉" }]) {
    fs.writeFileSync(path.join(book, "codex", card.id + ".yaml"), JSON.stringify({ ...card, kind: "character", facts: [] }), { flag: "wx" });
  }
  const sample = openFixture(book, "c2");
  expect(sample.session.repo.list().diagnostics).toEqual([]);
  const review = await sample.runWith({ ...sample.task, intent: "review" }, umbrellaReview);
  expect(review.state).toBe("completed");
  expect(sample.read().opinions[0]?.restrictedLocalOnly).toBe(true);
  await expectBlindRevisionBlocked(sample);
  expect(calls).toHaveLength(1);
  expect(JSON.stringify(calls)).not.toContain(umbrella);
});

function guardedFixture() {
  const guard = new ProfileResolutionGuard({ postRequest() { throw new Error("无需实际档案"); } });
  const sample = fixture(false, guard);
  Object.assign(sample.profile, { kind: "anthropic", baseUrl: "https://api.anthropic.com", model: "claude-sonnet-4-6" });
  return sample;
}

async function interceptNextSend(change: () => void) {
  const cloud = await vi.importActual<typeof import("@zhibi/cloud")>("@zhibi/cloud");
  const transport = vi.fn(async () => new Response(null, { status: 403 }));
  const events: CloudEvent[] = [];
  const collect = async (source: AsyncIterable<CloudEvent>) => {
    for await (const event of source) events.push(event);
  };
  vi.mocked(stream).mockImplementationOnce(async function* (request, bound, signal, options) {
    // 先启动锁版 SDK 的异步迭代，再插入变更。只替换实际传输，保留 scopedFetch 的错误转换。
    const pending = collect(cloud.stream(request, bound, signal, { ...options, fetch: transport }));
    queueMicrotask(change);
    await pending;
    yield* events;
  });
  return { transport, events };
}

it("P0-R4-03：开流后另一主题讨论落库新增底牌，真实 SDK 在传输前阻断且保留原始原因", async () => {
  const { task, topic, session, read } = guardedFixture();
  const other = session.editTopic({ kind: "create", title: "幕后" });
  const discussion = await session.prepareRun(other.id, { ...task, expectedRevision: other.revision, intent: "discuss",
    target: null, instruction: "设计一个走向。", lenses: [] });
  discussion.start();
  await vi.waitFor(() => expect(calls).toHaveLength(1));
  const draft = await session.prepareRun(topic.id, { ...task, instruction: "别写出红伞是暗号。" });
  const { transport, events } = await interceptNextSend(() => calls[0]!.respond(JSON.stringify({ reply: "走水路。", options: [
    { title: "封门", consequence: "渡口停航", scenes: ["关门。"], clue: "廊下挂着伞。", secret: umbrella },
  ] })));
  draft.start();
  await vi.waitFor(() => expect(session.hasActiveRun).toBe(false));
  expect(session.storedTopic(other.id).runs[0]?.state).toBe("completed");
  expect(session.storedTopic(other.id).messages.at(-1)?.options[0]?.secret).toBe(umbrella);
  expect(transport).not.toHaveBeenCalled();
  expect(events).toEqual([{ type: "round", reason: "error", calls: [], usage: null }]);
  expect(read().runs[0]).toMatchObject({ id: draft.runId, state: "failed", result: null, message: privacyChanged });
});

it.each(["候选新增批注", "作者取消"])("P0-R4-03：SDK 准备期间%s，零传输且区分失败与取消", async (action) => {
  const sample = guardedFixture();
  const { task, topic, session, read } = sample;
  const candidate = seedCandidate(sample, "灯灭了。");
  const draft = await session.prepareRun(topic.id, { ...task, instruction: "别写出红伞是暗号。" });
  const { transport } = await interceptNextSend(() => {
    if (action === "作者取消") session.cancel(draft.runId);
    else session.editTopic({ kind: "editCandidate", topicId: topic.id, expectedRevision: read().revision,
      candidate, text: "灯灭了。\n%% " + umbrella });
  });
  draft.start();
  await vi.waitFor(() => expect(session.hasActiveRun).toBe(false));
  expect(transport).not.toHaveBeenCalled();
  expect(read().runs[0]).toMatchObject(action === "作者取消" ? { state: "cancelled", result: null } :
    { state: "failed", result: null, message: privacyChanged });
});

it("P0-R4-03：复核通过时只传输一次，兼容网关正常收流并生成候选", async () => {
  const { task, topic, session, read, waitForRun } = fixture();
  const cloud = await vi.importActual<typeof import("@zhibi/cloud")>("@zhibi/cloud");
  const transport = vi.fn(async () => {
    const chunk = { choices: [{ index: 0, delta: { content: chapter("开船", "他推开船。") }, finish_reason: "stop" }] };
    return new Response("data: " + JSON.stringify(chunk) + "\n\ndata: [DONE]\n\n", { headers: { "content-type": "text/event-stream" } });
  });
  vi.mocked(stream).mockImplementationOnce((request, bound, signal, options) =>
    cloud.stream(request, bound, signal, { ...options, fetch: transport }));
  const run = await session.prepareRun(topic.id, task);
  run.start();
  await waitForRun(run.runId);
  expect(transport).toHaveBeenCalledTimes(1);
  expect(read().candidates[0]?.text).toBe("他推开船。");
});

function writeForeshadow(book: string, id: string, note: string | string[]) {
  const file = path.join(book, "outline.yaml");
  const value = [{ id, note, plantedAt: { chapter: "c1", edge: "start" } }];
  fs.writeFileSync(file, fs.readFileSync(file, "utf8").replace(/^foreshadows: .*$/mu, "foreshadows: " + JSON.stringify(value)));
}

it.each([umbrella, umbrella + "、青灯是陷阱"])("P0-R4-04：超长 ID 的失效伏笔仍保护备注 %s 和盲读返修", async (value) => {
  const sample = fixture();
  const { book, session, task, read, runWith } = sample;
  writeForeshadow(book, "x".repeat(160_001), value);
  expect(session.repo.list().diagnostics).toContainEqual(expect.objectContaining({ code: "INVALID_FORESHADOW", protectedNote: value }));
  await expectDraftBlocked(sample);
  expect(calls).toHaveLength(0);
  expect((await runWith({ ...task, intent: "review" }, umbrellaReview)).state).toBe("completed");
  expect(read().opinions[0]?.restrictedLocalOnly).toBe(true);
  await expectBlindRevisionBlocked(sample);
  session.store.updateTopic({ ...read(), opinions: read().opinions.map(({ restrictedLocalOnly, ...opinion }) => opinion) });
  await expectBlindRevisionBlocked(sample);
  expect(calls).toHaveLength(1);
  expect(JSON.stringify(calls)).not.toContain(umbrella);
});

it("P0-R4-04：伏笔备注是数组时连无关的出站任务也须暂停", async () => {
  const sample = fixture();
  writeForeshadow(sample.book, "bell", [umbrella]);
  expect(sample.session.repo.list().diagnostics).toContainEqual(expect.objectContaining({
    code: "INVALID_FORESHADOW", hasUnextractableNote: true,
  }));
  await expectDraftBlocked(sample, sample.task.instruction);
  expect(calls).toHaveLength(0);
});

it("P0-R4-04：失效伏笔的分句在组装讨论摘录前剔除，公开走向仍可追问", async () => {
  const { book, task, topic, session } = fixture();
  writeForeshadow(book, "x".repeat(160_001), "红伞是暗号、青灯是陷阱");
  session.store.updateTopic({ ...topic, messages: [{ id: "m", role: "assistant", target: null,
    text: "先暗示红伞是暗号。", options: [{ id: "o", title: "关门", consequence: "渡口停航", scenes: ["老崔推上门闩。"] }] }] });
  const preview = await session.preview(topic.id, { ...task, target: null, intent: "discuss", messageId: "m" });
  expect(preview.blocked).toBe(false);
  const excerpt = preview.materials.find((item) => item.key.startsWith("message:"))?.text;
  expect(excerpt).toContain("老崔推上门闩。");
  expect(excerpt).not.toContain(umbrella);
  expect(preview.notices.join("")).toContain("留在本机");
});

it.each(["protectedNote", "hasUnextractableNote"])("P0-R4-04：开流后仅失效伏笔的 %s 变化也撤销旧授权", async (field) => {
  const { task, topic, session, book, read } = guardedFixture();
  const id = field === "protectedNote" ? "x".repeat(160_001) : "bell";
  writeForeshadow(book, id, field === "protectedNote" ? "原备注" : "");
  const draft = await session.prepareRun(topic.id, task);
  const { transport } = await interceptNextSend(() => writeForeshadow(book, id, field === "protectedNote" ? umbrella : [umbrella]));
  draft.start();
  await vi.waitFor(() => expect(session.hasActiveRun).toBe(false));
  expect(transport).not.toHaveBeenCalled();
  expect(read().runs[0]).toMatchObject({ state: "failed", result: null, message: bookChanged });
});

it("P2-R4-01：候选选区审稿和返修只落库公开邻文，保留同版坐标和原稿批注", async () => {
  const sample = fixture();
  const { task, topic, runWith, open, read } = sample;
  const quote = "灯灭了。";
  const body = quote + "\n%% 红伞是暗号\n风声起了。";
  const first = await runWith(task, chapter("关门", quote));
  const edited = sample.session.editTopic({ kind: "editCandidate", topicId: topic.id, expectedRevision: read().revision,
    candidate: first.result!, text: body });
  const candidate = edited.candidates.at(-1)!.ref;
  const span = exactSpan(body, 0, quote.length);
  const review = await runWith({ ...task, intent: "review", expectedRevision: edited.revision, candidate, span },
    JSON.stringify({ opinions: [{ quote, comment: "换一个动词。" }] }));
  expect(review.state).toBe("completed");
  const revise = await runWith({ ...task, intent: "revise", expectedRevision: read().revision,
    candidate, span, opinionId: read().opinions[0]!.id }, "灯熄了。");
  expect(revise.state).toBe("completed");
  expect(span.suffix).toContain("%% " + umbrella);
  const saved = open().readTopic(topic.id);
  const child = saved.candidates.at(-1)!;
  expect(child.text).toBe(body.replace(quote, "灯熄了。"));
  for (const clipped of [...saved.runs.slice(1).map((run) => run.task.span), child.revision?.span]) {
    expect(clipped).toEqual({ from: 0, to: quote.length, quote, prefix: "", suffix: "\n" });
    expect(locateSpan(body, clipped!, true)).toEqual({ from: 0, to: quote.length });
  }
  expect(JSON.stringify(calls)).not.toMatch(/%%|红伞是暗号/u);
});

it("P2-R4-01：正式引文的两侧批注不进入运行记录，同版双路仍可复用授权", async () => {
  const body = "%% 红伞是暗号\n灯亮了。" + line + "雨停了。\n%% 青灯是陷阱";
  const { task, target, topic, session, runWith, open } = fixture(false, undefined, { line: body });
  const start = body.indexOf(line);
  const { prefix, suffix } = exactSpan(body, start, start + line.length);
  const source = { chapter: target.chapterId, fileHashHex: target.fileHashHex, quote: line, prefix, suffix };
  const input = { ...task, target: { ...target, cursor: body.length }, sources: [source], raceGroupId: "race" };
  const reviewedMaterials = (await session.preview(topic.id, input)).materials.map((item) => item.key);
  for (const raceVariant of ["action", "subtext"] as const) {
    const draft = await runWith({ ...input, raceVariant, reviewedMaterials }, chapter("开船", "他推开船。"));
    expect(draft.state).toBe("completed");
  }
  expect(source.prefix).toContain("%%");
  expect(source.suffix).toContain("%%");
  for (const run of open().readTopic(topic.id).runs) {
    expect(run.task.sources).toEqual([{ ...source, prefix: "灯亮了。", suffix: "雨停了。\n" }]);
  }
  expect(JSON.stringify(calls)).not.toMatch(/%%|红伞是暗号|青灯是陷阱/u);
});

it("P0-R3-01：准备期间撤回未编辑过的前提，不能把 null 当成 undefined", async () => {
  const { task, topic, runWith, session, read } = fixture();
  const initial = await runWith({ ...task, intent: "discuss", instruction: "门外停着一辆车。" },
    JSON.stringify({ reply: "听见车轮声。", options: [] }));
  const pending = session.prepareRun(topic.id, { ...task, contextId: read().messages.at(-1)!.id, expectedRevision: read().revision });
  session.editTopic({ kind: "setPremise", topicId: topic.id, expectedRevision: read().revision, messageId: initial.task.id, text: null });
  await expect(pending).rejects.toMatchObject({ code: "NEEDS_REVIEW", message: privacyChanged });
  expect(read().runs).toHaveLength(1);
  expect(calls).toHaveLength(1);
});

it.each(["首轮响应前", "查据期间"])("P0-R3-01：返修%s编辑候选新增批注，禁止工具续轮", async (when) => {
  const { task, topic, target, read, runWith, session, index } = fixture();
  const draft = await runWith(task, chapter("夜渡", "他放下桨。"));
  const revise: StudioTaskInput = { ...task, intent: "revise", expectedRevision: read().revision,
    target: { ...target, span: exactSpan(line, 0, line.length) }, instruction: "改写推门动作。" };
  const preview = await session.preview(topic.id, revise);
  const run = await session.prepareRun(topic.id, { ...revise, reviewedMaterials: preview.materials.map((m) => m.key) });
  const addNote = () => session.editTopic({ kind: "editCandidate", topicId: topic.id, expectedRevision: read().revision,
    candidate: draft.result!, text: "他放下桨。\n%% " + umbrella });
  const find = vi.spyOn(index, "find").mockImplementationOnce(async () => {
    if (when === "查据期间") addNote();
    return { hits: [], notice: null, progress: { state: "ready", indexed: 1, total: 1 } };
  });
  run.start();
  await vi.waitFor(() => expect(calls).toHaveLength(2));
  if (when === "首轮响应前") addNote();
  calls[1]!.respond({ query: umbrella });
  await vi.waitFor(() => expect(!session.hasActiveRun || calls.length > 2).toBe(true));
  expect(calls).toHaveLength(2);
  expect(JSON.stringify(calls)).not.toContain(umbrella);
  expect(find).toHaveBeenCalledTimes(when === "查据期间" ? 1 : 0);
  expect(read().runs.at(-1)).toMatchObject({ state: "failed", result: null, message: privacyChanged });
});

it("P0-R3-01：另一主题候选新增批注，已登记的起草和新起草均不得出站", async () => {
  const { task, topic, read, runWith, session } = fixture();
  const draft = await runWith(task, chapter("夜渡", "他放下桨。"));
  const other = session.editTopic({ kind: "create", title: "新稿" });
  const input = { ...task, expectedRevision: other.revision, instruction: "写出" + umbrella + "。" };
  const reviewedMaterials = (await session.preview(other.id, input)).materials.map((m) => m.key);
  const pending = await session.prepareRun(other.id, { ...input, reviewedMaterials });
  session.editTopic({ kind: "editCandidate", topicId: topic.id, expectedRevision: read().revision,
    candidate: draft.result!, text: "他放下桨。\n%% " + umbrella });
  pending.start();
  await vi.waitFor(() => expect(!session.hasActiveRun || calls.length > 1).toBe(true));
  const saved = session.readTopic(other.id);
  expect(saved.runs[0]).toMatchObject({ state: "failed", result: null });
  const retry = { ...input, expectedRevision: saved.revision };
  expect((await session.preview(other.id, retry)).blocked).toBe(true);
  await expect(session.prepareRun(other.id, retry)).rejects.toMatchObject({ code: "NEEDS_REVIEW" });
  expect(calls).toHaveLength(1);
  expect(JSON.stringify(calls)).not.toContain(umbrella);
});

it.each(["futureTitle", "alias"] as const)("P0-R3-02：第一章盲读不得借 %s 豁免未来批注，重开返修零出站", async (key) => {
  const sample = fixture(true, undefined, { note: umbrella, [key]: umbrella });
  const { task, read, runWith } = sample;
  const review = await runWith({ ...task, intent: "review" }, umbrellaReview);
  expect(review.state).toBe("completed");
  expect(read().opinions[0]?.restrictedLocalOnly).toBe(true);
  await expectBlindRevisionBlocked(sample);
  expect(calls).toHaveLength(1);
  expect(JSON.stringify(calls)).not.toContain(umbrella);
});

function pauseNextVerification(guard: ProfileResolutionGuard) {
  const verify = guard.verifyRunContinuation.bind(guard);
  let resume: () => void;
  const paused = new Promise<void>((resolve) => { resume = resolve; });
  const waiting = new Promise<void>((resolve) => {
    vi.spyOn(guard, "verifyRunContinuation").mockImplementationOnce(async (...args) => {
      resolve();
      await paused;
      return verify(...args);
    });
  });
  return { waiting, resume: () => resume() };
}

it("P0-R3-03：无守卫的工具续轮在重新解析档案时新增单字批注，也须中止", async () => {
  const { task, topic, session, runWith, read, resolveProfile, profile, index } = fixture();
  const draft = await runWith(task, chapter("夜渡", "他放下桨。"));
  const pending = await session.prepareRun(topic.id, { ...task, intent: "discuss", target: null, expectedRevision: read().revision });
  const find = vi.spyOn(index, "find").mockResolvedValue({ hits: [], notice: null, progress: { state: "ready", indexed: 1, total: 1 } });
  resolveProfile.mockImplementationOnce(async () => {
    session.editTopic({ kind: "editCandidate", topicId: topic.id, expectedRevision: read().revision,
      candidate: draft.result!, text: "他放下桨。\n%% 甲" });
    return profile;
  });
  pending.start();
  await vi.waitFor(() => expect(calls).toHaveLength(2));
  calls[1]!.respond({ query: "门闩" });
  await vi.waitFor(() => expect(!session.hasActiveRun || calls.length > 2).toBe(true));
  expect(find).toHaveBeenCalledWith({ kind: "text", query: "门闩" });
  expect(read().candidates.at(-1)?.text).toContain("%% 甲");
  expect(read().runs.at(-1)).toMatchObject({ state: "failed", result: null, message: privacyChanged });
  expect(calls).toHaveLength(2);
});

it.each(["工具查据", "讨论转起草"])("P0-R3-03：%s等待复核期间外改书稿，禁止查据、写决定或开续轮", async (phase) => {
  const guard = new ProfileResolutionGuard({ postRequest() { throw new Error("无需实际档案"); } });
  const { task, topic, target, session, book, index, read, emit } = fixture(false, guard);
  session.store.updateTopic({ ...topic, messages: [{ id: "m", role: "assistant", target, text: "可先过江。", options: [
    { id: "o", title: "过江", consequence: "赶不上末班车", scenes: ["老崔撑开船。"] },
  ] }] });
  const find = vi.spyOn(index, "find");
  const discussion = await session.prepareRun(topic.id, { ...task, intent: "discuss", instruction: "选第一条写成整章。",
    messageId: "m", allowDraft: true });
  discussion.start();
  await vi.waitFor(() => expect(calls).toHaveLength(1));
  const gate = pauseNextVerification(guard);
  calls[0]!.respond(phase === "工具查据" ? { query: "门闩" } :
    JSON.stringify({ reply: "就选过江。", options: [], draft: { option: 1, order: "original" } }));
  await gate.waiting;
  fs.appendFileSync(path.join(book, "manuscript/v_river/c1.md"), "\n%% " + umbrella);
  gate.resume();
  await vi.waitFor(() => expect(!session.hasActiveRun || calls.length > 1).toBe(true));
  expect(read().runs[0]).toMatchObject({ state: "failed", result: null, message: bookChanged });
  expect(read().decisions).toEqual([]);
  expect(emit.mock.calls.some(([event]) => event.event === "phase" && (event.phase === "tool" || event.draftOption))).toBe(false);
  expect(find).not.toHaveBeenCalled();
  expect(calls).toHaveLength(1);
});

it("P0-R3-03：返修等待档案复核期间另一主题讨论落库新增底牌，首轮零出站", async () => {
  const guard = new ProfileResolutionGuard({ postRequest() { throw new Error("无需实际档案"); } });
  const { task, topic, target, session, runWith, read } = fixture(false, guard);
  await runWith({ ...task, intent: "review" }, umbrellaReview);
  const opinion = read().opinions[0]!;
  expect(opinion.restrictedLocalOnly).toBeUndefined();
  const other = session.editTopic({ kind: "create", title: "幕后" });
  const discussion = await session.prepareRun(other.id, { ...task, expectedRevision: other.revision, intent: "discuss",
    target: null, instruction: "设计一个走向。", lenses: [] });
  discussion.start();
  await vi.waitFor(() => expect(calls).toHaveLength(2));
  const revise: StudioTaskInput = { ...task, intent: "revise", expectedRevision: read().revision,
    target: { ...target, span: opinion.span }, opinionId: opinion.id, instruction: "按意见修改。" };
  const preview = await session.preview(topic.id, revise);
  const repair = await session.prepareRun(topic.id, { ...revise, reviewedMaterials: preview.materials.map((m) => m.key) });
  const gate = pauseNextVerification(guard);
  const before = calls.length;
  repair.start();
  await gate.waiting;
  calls[1]!.respond(JSON.stringify({ reply: "走水路。", options: [
    { title: "封门", consequence: "渡口停航", scenes: ["关门。"], clue: "廊下挂着伞。", secret: umbrella },
  ] }));
  await vi.waitFor(() => expect(session.storedTopic(other.id).messages.at(-1)?.options[0]?.secret).toBe(umbrella));
  gate.resume();
  await vi.waitFor(() => expect(!session.hasActiveRun || calls.length > before).toBe(true));
  expect(calls.slice(before)).toHaveLength(0);
  expect(JSON.stringify(calls)).not.toContain(umbrella);
  expect(read().runs.at(-1)).toMatchObject({ id: repair.runId, state: "failed", result: null, message: privacyChanged });
});

it.each(["其他章节正文", "同一条伏笔内容"])("P0-R3-03：档案复核期间外改%s，阻止旧请求开流", async (source) => {
  const guard = new ProfileResolutionGuard({ postRequest() { throw new Error("无需实际档案"); } });
  const { task, topic, session, book, read } = fixture(true, guard);
  const input = { ...task, instruction: "写出" + umbrella + "。" };
  const preview = await session.preview(topic.id, input);
  const pending = await session.prepareRun(topic.id, { ...input, reviewedMaterials: preview.materials.map((m) => m.key) });
  const gate = pauseNextVerification(guard);
  pending.start();
  await gate.waiting;
  if (source === "其他章节正文") {
    fs.appendFileSync(path.join(book, "manuscript/v_river/c2.md"), "\n%% " + umbrella);
  } else {
    const file = path.join(book, "outline.yaml");
    fs.writeFileSync(file, fs.readFileSync(file, "utf8").replace(thread, umbrella));
  }
  gate.resume();
  await vi.waitFor(() => expect(!session.hasActiveRun || calls.length > 0).toBe(true));
  expect(calls).toHaveLength(0);
  expect(read().runs[0]).toMatchObject({ state: "failed", result: null, message: bookChanged });
  expect((await session.preview(topic.id, { ...input, expectedRevision: read().revision })).blocked).toBe(true);
});

it("P0-B：没有预测也隔离完整五字秘密、跨标点和空白的秘密及四字分句", async () => {
  const sample = fixture(true, undefined, { secret: "红伞是暗号", thread: "子时，东门，换防", note: "密道",
    chapterNote: "三更时分，银票作废，渡船不开" });
  const { task, topic, session, read, runWith } = sample;
  const comments = ["红伞是暗号，别提前说破。", "子时东门换防。", "阿 锦出场太早。", "密\u200B道太明显。", "银、票作废说得太早。"];
  const review = await runWith({ ...task, intent: "review" },
    JSON.stringify({ opinions: comments.map((comment) => ({ quote: line, comment })) }));
  expect(review.state).toBe("completed");
  expect(read().opinions.map((item) => item.restrictedLocalOnly)).toEqual(comments.map(() => true));
  await expectBlindRevisionBlocked(sample);
  const leaked = { ...task, expectedRevision: read().revision, instruction: "红伞是暗号，按此起草。" };
  expect((await session.preview(topic.id, leaked)).blocked).toBe(true);
  await expect(session.prepareRun(topic.id, leaked)).rejects.toMatchObject({ code: "NEEDS_REVIEW" });
  expect(calls).toHaveLength(1);
});

it.each(["privateFact", "futureFact", "chapterNote", "note", "candidate", "thread", "privateNote", "secret", "decision"] as const)(
  "P0-B：%s 单独登记王叔弑君，四字秘密即使只算公平线索也隔离，旧意见重新核对", async (source) => {
    const hidden = "王叔弑君";
    const sample = fixture(true, undefined, { [source]: hidden });
    const { task, target, session, runWith, read } = sample;
    if (source === "candidate" || source === "decision") {
      const other = session.editTopic({ kind: "create", title: "旧稿" });
      const option = { id: "choice", title: "封门", consequence: "停航", scenes: ["封门"], secret: hidden, clue: "铜铃响" };
      session.store.updateTopic(source === "candidate" ? { ...other, candidates: [{
        ref: { id: "a", version: 1 }, title: "前稿", text: "灯灭了。\n %% " + hidden, parents: [], decisions: [],
        target, scene: {}, replacement: null, runId: "earlier", at: 1,
      }] } : { ...other, decisions: [{ ref: { topicId: other.id, id: "d", version: 1 }, option, messageId: "old", target }] });
    }
    expect(evaluateBlindLeakRisk(hidden, [hidden]).level).toBe("fair_clue");
    const review = await runWith({ ...task, intent: "review", target: { ...target, span: exactSpan(line, 0, line.length) } },
      JSON.stringify({ opinions: [{ quote: line, comment: hidden + "不能提前说破。" }] }));
    expect(review.state).toBe("completed");
    expect(read().opinions[0]?.restrictedLocalOnly).toBe(true);
    await expectBlindRevisionBlocked(sample);
    session.store.updateTopic({ ...read(), opinions: read().opinions.map(({ restrictedLocalOnly, ...opinion }) => opinion) });
    await expectBlindRevisionBlocked(sample);
    expect(calls).toHaveLength(1);
    expect(JSON.stringify(calls[0]!.request)).not.toContain(hidden);
  });

it("P0-B：公平线索预测的四字重合在落库和旧意见返修时都受保护", async () => {
  const sample = fixture(true, undefined, { secret: "红伞是暗号" });
  const { task, session, read, runWith } = sample;
  const review = await runWith({ ...task, intent: "review", readerJury: true }, JSON.stringify({
    prediction: "红伞是暗号所以渡船停航", opinions: [{ quote: line, comment: "渡船 停航的因果写得太明。" }],
  }));
  expect(review.blindPrediction?.level).toBe("fair_clue");
  expect(read().opinions[0]?.restrictedLocalOnly).toBe(true);
  await expectBlindRevisionBlocked(sample);
  session.store.updateTopic({ ...read(), opinions: read().opinions.map(({ restrictedLocalOnly, ...opinion }) => opinion) });
  await expectBlindRevisionBlocked(sample);
});

it("P0-B：工具查询期间候选新增批注，旧意见的续轮和未引用该候选的普通指令均不能带出底牌", async () => {
  const { task, topic, target, read, runWith, session, index } = fixture();
  const draft = await runWith(task, chapter("夜渡", "他放下桨。"));
  const comment = "王叔弑君，交代得太早。";
  await runWith({ ...task, intent: "review", expectedRevision: read().revision },
    JSON.stringify({ opinions: [{ quote: line, comment }] }));
  const opinion = read().opinions[0]!;
  expect(opinion.restrictedLocalOnly).toBeUndefined();
  const revise: StudioTaskInput = { ...task, intent: "revise", expectedRevision: read().revision,
    target: { ...target, span: opinion.span }, opinionId: opinion.id };
  const preview = await session.preview(topic.id, revise);
  const run = await session.prepareRun(topic.id, { ...revise, reviewedMaterials: preview.materials.map((m) => m.key) });
  const find = vi.spyOn(index, "find").mockImplementationOnce(async () => {
    session.editTopic({ kind: "editCandidate", topicId: topic.id, expectedRevision: read().revision,
      candidate: draft.result!, text: "他放下桨。\n%% 王叔弑君" });
    return { hits: [], notice: null, progress: { state: "ready", indexed: 1, total: 1 } };
  });
  run.start();
  await vi.waitFor(() => expect(calls).toHaveLength(3));
  expect(calls[2]!.request.prompt).toContain(comment);
  calls[2]!.respond({ query: "门闩" });
  await vi.waitFor(() => expect(find).toHaveBeenCalledWith({ kind: "text", query: "门闩" }));
  await vi.waitFor(() => expect(session.hasActiveRun).toBe(false));
  expect(read().runs.at(-1)).toMatchObject({ state: "failed", result: null, message: privacyChanged });
  await expect(session.prepareRun(topic.id, { ...revise, expectedRevision: read().revision })).rejects.toMatchObject({
    code: "NEEDS_REVIEW", message: expect.stringContaining("仅供本地参考"),
  });
  const leaked = { ...task, expectedRevision: read().revision, instruction: "揭晓王叔弑君。" };
  expect((await session.preview(topic.id, leaked)).blocked).toBe(true);
  await expect(session.prepareRun(topic.id, leaked)).rejects.toMatchObject({ code: "NEEDS_REVIEW" });
  expect(calls).toHaveLength(3);
});

it("P2-C：第一章整章目标尚未读到章首，不能预先放行章首才公开的事实", async () => {
  const publicFact = "老崔是渡口的船夫";
  const sample = fixture(true, undefined, { publicFact });
  const { task, runWith, read } = sample;
  await runWith({ ...task, intent: "review" }, JSON.stringify({ opinions: [{ quote: line, comment: publicFact }] }));
  expect(read().opinions[0]?.restrictedLocalOnly).toBe(true);
  await expectBlindRevisionBlocked(sample);
});

it("P2-C：当前时点和视角已知的事实在盲读中不误报，按意见返修可出站", async () => {
  const publicFact = "老崔是渡口的船夫";
  const unknownToViewer = "庙里藏有金印";
  const { task, target, runWith, read } = fixture(true, undefined, { publicFact, unknownToViewer });
  // 整章目标的阅读截止点在前章末，显式圈选才对应第一章开头的 W/R。
  const selection = { ...target, span: exactSpan(line, 0, line.length) };
  const review = await runWith({ ...task, target: selection, intent: "review", readerJury: true },
    JSON.stringify({ prediction: publicFact, opinions: [] }));
  expect(review.blindPrediction?.level).toBe("safe");
  const comment = publicFact + "，可以借撑船的动作点明身份。";
  const second = await runWith({ ...task, target: selection, expectedRevision: read().revision, intent: "review" },
    JSON.stringify({ opinions: [{ quote: line, comment }, { quote: line, comment: unknownToViewer }] }));
  expect(second.state).toBe("completed");
  const opinion = read().opinions[0]!;
  expect(opinion.restrictedLocalOnly).toBeUndefined();
  expect(read().opinions[1]?.restrictedLocalOnly).toBe(true);
  const revised = await runWith({ ...task, expectedRevision: read().revision, intent: "revise",
    target: { ...target, span: opinion.span }, opinionId: opinion.id }, "老崔放下船篙，推上门闩。");
  expect(revised.state).toBe("completed");
  expect(calls[2]!.request.prompt).toContain(comment);
  expect(JSON.stringify(calls)).not.toContain(unknownToViewer);
});

const publicNameCases = [
  { names: "第一特遣舰队", separator: "：", hidden: "第三卷全军覆没", level: "leak_risk" },
  { names: "欧阳明日、镇北王府", separator: "：", hidden: "第三卷决裂", level: "fair_clue" },
  { names: "第一特遣舰队", separator: "将在", hidden: "第三卷全军覆没", level: "leak_risk", comment: "第一特遣舰队抵达港口" },
].map(({ separator, ...item }) => ({ ...item, text: item.names + separator + item.hidden }));

it.each(publicNameCases)("盲猜只豁免「$text」里的公开专名", ({ names, text, hidden, level }) => {
  const secrets = [text];
  const publicNames = new Set(names.split("、"));
  expect(evaluateBlindLeakRisk(names, secrets).level).toBe("leak_risk");
  expect(evaluateBlindLeakRisk(names, secrets, publicNames).level).toBe("safe");
  expect(evaluateBlindLeakRisk(hidden, secrets, publicNames).level).toBe(level);
});

it("P2-3：盲猜跳过重复出现的公开专名内部窗口，仍核对跨界和秘密窗口", () => {
  const name = "第一特遣舰队";
  const secret = "第一特遣舰队将在第三卷全军覆没";
  const publicNames = new Set([name]);
  const prediction = "第一特遣舰队抵达港口";
  expect(evaluateBlindLeakRisk(prediction, [secret], publicNames).level).toBe("safe");
  expect(evaluateBlindLeakRisk(prediction, [secret], new Set()).level).toBe("leak_risk");
  expect(evaluateBlindLeakRisk("特遣舰队抵达港口", [secret], publicNames).level).toBe("safe");
  expect(evaluateBlindLeakRisk(prediction, ["特遣舰队将在第三卷全军覆没"], publicNames).level).toBe("safe");
  expect(evaluateBlindLeakRisk("第一特遣舰队出发，第一特遣舰队抵达港口",
    ["第一特遣舰队撤退后" + secret], publicNames).level).toBe("safe");
  expect(evaluateBlindLeakRisk("舰队将在", [secret], publicNames).level).toBe("fair_clue");
  expect(evaluateBlindLeakRisk(name, [secret], new Set(["第一特遣", "特遣舰队"])).level).toBe("leak_risk");
  for (const guess of [secret, "特遣舰队将在", "舰队将在第三卷", "第三卷全军覆没"]) {
    expect(evaluateBlindLeakRisk(guess, [secret], publicNames).level, guess).toBe("leak_risk");
  }
});

it.each(publicNameCases)("盲读「$text」提及公开实体仍可按意见返修，真实底牌禁止返修", async (item) => {
  const { names, text, hidden, level, comment = `${names}的来信可以放到关门之前。` } = item;
  const book = sampleDirectory();
  writeChapters(book, [
    { id: "c1", order: 1, title: "来信", body: `老崔读到了${names}的来信。` },
    { id: "c2", order: 2, title: "夜渡", body: line },
  ]);
  for (const [i, name] of names.split("、").entries()) {
    const id = "sender" + i;
    fs.writeFileSync(path.join(book, "codex", id + ".yaml"), JSON.stringify({ id, kind: "character", name, facts: [] }), { flag: "wx" });
  }
  const sample = openFixture(book, "c2");
  const { session, topic, task, target, read, runWith, index } = sample;
  vi.spyOn(index, "find").mockResolvedValue({ hits: [], notice: null, progress: { state: "ready", indexed: 2, total: 2 } });
  session.editTopic({ kind: "privateNote", topicId: topic.id, expectedRevision: topic.revision, text });
  // 预测和意见分轮提及同一线索，避免把复述预测的意见当作可返修的意见。
  const review = (prediction: string, comment: string) => runWith({
    ...task, expectedRevision: read().revision, intent: "review", readerJury: true,
  }, JSON.stringify({ prediction, opinions: [{ quote: line, comment }] }));
  const first = await review(`${names}还会来信。`, `${hidden}，不宜提前点明。`);
  expect(first.blindPrediction?.level).toBe("safe");
  expect(read().opinions[0]?.restrictedLocalOnly).toBe(true);
  await expectBlindRevisionBlocked(sample);
  const second = await review(hidden, comment);
  expect(second.blindPrediction?.level).toBe(level);
  const opinion = read().opinions[1]!;
  expect(opinion.restrictedLocalOnly).toBeUndefined();
  const revised = await runWith({ ...task, expectedRevision: read().revision, intent: "revise",
    target: { ...target, span: opinion.span }, opinionId: opinion.id }, "老崔放下信纸，推上了门闩。");
  expect(revised.state).toBe("completed");
  expect(calls[2]!.request.prompt).toContain(comment);
  expect(JSON.stringify(calls)).not.toContain(hidden);
});

it("盲读逐条隔离私密事实、短批注和高风险预测的四字片段，公开书签不误封", async () => {
  const { task, topic, target, runWith, open } = fixture(true, undefined, {
    publicFact: "老崔也叫崔掌柜", bookmarks: ["老崔", "崔掌柜", "夜渡"],
  });
  const comments = [privateFact + "揭露得太早。", "阿锦有些突兀。", "第三根柱显得刻意。", "老崔也叫崔掌柜，夜渡一章需交代清楚。"];
  const run = await runWith({ ...task, target: { ...target, span: exactSpan(line, 0, line.length) }, intent: "review", readerJury: true },
    JSON.stringify({ prediction: note, opinions: comments.map((comment) => ({ quote: line, comment })) }));
  expect(run.blindPrediction?.level).toBe("leak_risk");
  const reopened = open();
  const saved = reopened.readTopic(topic.id);
  expect(saved.opinions.map((item) => item.restrictedLocalOnly)).toEqual([true, true, true, undefined]);
  const html = renderToStaticMarkup(createElement(StudioOpinions, { topic: saved, busy: false,
    onLocate: vi.fn(), onRevise: vi.fn(), onRecord: vi.fn(), onSource: vi.fn() }));
  expect(html.match(/触及本机底牌 · 仅本地参考/gu)).toHaveLength(3);
  expect(html.match(/data-testid="studio-opinion-revise"[^>]*disabled/gu)).toHaveLength(3);
  for (const opinion of saved.opinions.slice(0, 3)) {
    const revise: StudioTaskInput = { ...task, intent: "revise", expectedRevision: saved.revision,
      target: { ...target, span: opinion.span }, opinionId: opinion.id };
    await expect(reopened.preview(topic.id, revise)).rejects.toMatchObject({ code: "NEEDS_REVIEW", message: expect.stringContaining("仅供本地参考") });
    await expect(reopened.prepareRun(topic.id, revise)).rejects.toMatchObject({ code: "NEEDS_REVIEW" });
  }
  expect(reopened.readTopic(topic.id).runs).toHaveLength(1);
  expect(calls).toHaveLength(1);
  expect(JSON.stringify(calls[0]!.request)).not.toMatch(/阿锦|船夫其实|第三根柱/u);
});

it("旧盲读意见无标记时按最新本机备注复核，返修零出站", async () => {
  const { task, topic, target, session, read, runWith } = fixture();
  await runWith({ ...task, intent: "review" }, JSON.stringify({ prediction: "会有大风", opinions: [{ quote: line, comment: privateNote }] }));
  const opinion = read().opinions[0]!;
  expect(opinion.restrictedLocalOnly).toBeUndefined();
  expect(renderToStaticMarkup(createElement(StudioOpinions, { topic: read(), busy: false,
    onLocate: vi.fn(), onRevise: vi.fn(), onRecord: vi.fn(), onSource: vi.fn() }))).toContain("未命中已登记底牌");
  const updated = session.editTopic({ kind: "privateNote", topicId: topic.id, expectedRevision: read().revision, text: privateNote });
  await expect(session.prepareRun(topic.id, { ...task, intent: "revise", expectedRevision: updated.revision,
    target: { ...target, span: opinion.span }, opinionId: opinion.id })).rejects.toMatchObject({
    code: "NEEDS_REVIEW", message: expect.stringContaining("仅供本地参考"),
  });
  expect(calls).toHaveLength(1);
});

it("五类病灶按原文 UTF-16 排序，收尾只查最后一个公开段落", () => {
  const body = [
    "🌧️他抿了抿唇，眼中闪过一丝惊慌。一切才刚刚开始。",
    "“签吧。”她把笔推过去。他明白船已经走了。",
    "这一刻，他终于意识到自己迟了。他抿紧嘴唇。",
    "命运的齿轮开始转动。",
    "  %% 一切才刚刚开始。", "",
  ].join("\n");
  const issues = analyzeProseQuality(body);
  expect(issues.map(({ kind }) => kind)).toEqual([
    "cliche_phrase", "explain_over_action", "structural_template", "action_repetition", "tail_moralizing",
  ]);
  expect(issues.map(({ span }) => span.quote)).toEqual([
    "眼中闪过一丝", "他明白船已经走了", "这一刻，他终于意识到", "抿紧嘴唇", "命运的齿轮开始转动",
  ]);
  const proseSpan = createProseSpanBuilder(body);
  for (const { span } of issues) {
    const from = body.indexOf(span.quote);
    expect(span).toEqual(proseSpan(from, from + span.quote.length));
    expect(span.prefix + span.suffix).not.toContain("%%");
    expect(locateSpan(body, span, true)).toEqual({ from: span.from, to: span.to });
  }
});

it("跳过整条私密行、必留句及部分重叠，批注不参与动作和句式计数", () => {
  const keep = "不由自主地去摸腰包。他深吸";
  const body = [
    "\t%% 抿了抿唇。不是风，而是雨。嘴角勾起一抹笑。",
    "他不由自主地去摸腰包。他深吸一口气。",
    "她抿紧嘴唇。不是船，而是灯。不是海，而是河。",
  ].join("\r\n");
  expect(analyzeProseQuality(body, { keep })).toEqual([]);
  expect(analyzeProseQuality("他深吸一口气深吸一口气深吸一口气。", { keep: "深吸一口气深吸一口气" })).toEqual([]);
  expect(analyzeProseQuality(body + "\n不是她，而是他。").filter((issue) => issue.kind === "structural_template")
    .map(({ span }) => span.quote)).toEqual(["不是海，而是河", "不是她，而是他"]);
  expect(analyzeProseQuality("他不仅拿走钱，而且带走船，更逼她签字。")[0]?.kind).toBe("structural_template");
});

it("不同写法按动作族合并，只提示重复处", () => {
  const pairs = [
    ["抿了抿唇", "抿紧嘴唇"], ["攥紧拳头", "握紧双拳"], ["指节发白", "指节发白"],
    ["拇指按平", "拇指按回去"], ["微微皱眉", "眉头微蹙"], ["眼神一沉", "眸色一暗"], ["轻轻叹了口气", "叹了口气"],
  ];
  const body = pairs.map(([first, second]) => "船上他" + first + "。靠岸后他" + second + "。").join("\n");
  expect(analyzeProseQuality(body).filter((issue) => issue.kind === "action_repetition").map(({ span }) => span.quote))
    .toEqual(pairs.map(([, second]) => second));
});

it("同邻文的重句不提供返修锚点，高密度套话不挤掉章末和动作，最多十二处", () => {
  const repeated = "风".repeat(40) + "心中五味杂陈" + "雪".repeat(40);
  expect(analyzeProseQuality(repeated.repeat(4))).toEqual([]);
  expect(analyzeProseQuality("眼中闪过一丝".repeat(832) + "她不由自主地抬头").at(-1)?.span.quote).toBe("不由自主地");
  const body = Array.from({ length: 25 }, (_, i) => i + "号，他深吸一口气。").join("") +
    "他眼神一沉。她眸色一暗。\n从这一刻起，一切都不同了。";
  const issues = analyzeProseQuality(body);
  expect(issues).toHaveLength(12);
  expect(issues.slice(-2).map((issue) => issue.kind)).toEqual(["action_repetition", "tail_moralizing"]);
  expect(new Set(issues.map(({ id }) => id)).size).toBe(12);
});

it("5000 字中文章稿热扫描每次平均耗时低于 5ms", () => {
  const body = Array.from({ length: 200 }, (_, i) => "第" + i + "班船到港。她掀开帆布，拇指按平票角。门外的人深吸一口气。")
    .join("\n").slice(0, 5000);
  expect(body).toHaveLength(5000);
  expect(analyzeProseQuality(body)).toHaveLength(12);
  const start = performance.now();
  for (let i = 0; i < 100; i++) analyzeProseQuality(body);
  expect((performance.now() - start) / 100).toBeLessThan(5);
});

it("任务组装只在双写法和指定选区的微创润色中带上对应标记", () => {
  const { topic, task, target } = fixture();
  const base: TaskAssemblyInput = { ...task, topic, target, profileVersion: 1, audition: false, continuing: false, allowDraft: false,
    matrix: false, restricted: false, polish: undefined, useCurrent: false, changedDirection: false,
    taskFocus: null, reply: undefined, optionReply: undefined, canUseLenses: false, lensChoice: undefined, sources: [], scene: {},
    raceGroupId: "same-group" };
  const span = exactSpan(line, 0, line.length);
  expect(assembleStudioTask(base)).not.toHaveProperty("raceGroupId");
  expect(assembleStudioTask({ ...base, raceVariant: "action" })).toMatchObject({ raceVariant: "action", raceGroupId: "same-group" });
  const revise = { ...base, intent: "revise" as const, raceVariant: "action" as const, taskFocus: { microPolish: true as const } };
  expect(assembleStudioTask(revise)).not.toHaveProperty("raceGroupId");
  expect(assembleStudioTask(revise)).not.toHaveProperty("microPolish");
  expect(assembleStudioTask({ ...revise, target: { ...target, span } }).microPolish).toBe(true);
  expect(assembleStudioTask({ ...revise, taskFocus: { ...revise.taskFocus, span } }).microPolish).toBe(true);
  expect(assembleStudioTask({ ...revise, taskFocus: { span } })).not.toHaveProperty("microPolish");
});

it.each(["[[删除选区]]", "  [[删除选区]]\n", " \n\t　"])("微创润色拒绝删除或空白 %j，不生成候选稿", async (response) => {
  const { task, target, read, runWith } = fixture();
  const result = await runWith({ ...task, intent: "revise", microPolish: true,
    target: { ...target, span: exactSpan(line, 0, line.length) } }, response);
  expect(result).toMatchObject({ state: "failed", result: null, message: "微创润色不允许把原选区替换为纯空白或删除标记。" });
  expect(read().candidates).toHaveLength(0);
});

it("普通返修仍允许作者明确删除选区", async () => {
  const { task, target, read, runWith } = fixture();
  const result = await runWith({ ...task, intent: "revise", instruction: "删除选区。",
    target: { ...target, span: exactSpan(line, 0, line.length) } }, "[[删除选区]]");
  expect(result.state).toBe("completed");
  expect(read().candidates).toMatchObject([{ text: "", replacement: "" }]);
});

it("必留句先受圈选保护，模拟前置检查漏放时微创润色仍拒绝丢句", async () => {
  const { session, task, topic, read, runWith } = fixture();
  const draft = await runWith({ ...task, instruction: "逐字保留「老崔」。" }, chapter("过江", line));
  expect(draft.task.keep).toBe("老崔");
  const revise: StudioTaskInput = { ...task, intent: "revise", candidate: draft.result!, expectedRevision: read().revision,
    span: exactSpan(line, 0, line.length), microPolish: true };
  await expect(session.prepareRun(topic.id, revise)).rejects.toMatchObject({ code: "NEEDS_REVIEW", message: expect.stringContaining("选区碰到必留原句") });
  expect(calls).toHaveLength(1);
  // 仅模拟本次候选圈选漏检，输出核对和整稿必留检查仍执行真实逻辑。
  const checkLock = studioBrief.checkLock;
  const lock = vi.spyOn(studioBrief, "checkLock").mockImplementation((keep, body) => checkLock(keep, body));
  try {
    const result = await runWith(revise, "他推上了门闩。");
    expect(result).toMatchObject({ state: "failed", result: null, message: "替换结果遗漏了必留原句。" });
    expect(read().candidates).toHaveLength(1);
  } finally {
    lock.mockRestore();
  }
});

it("候选微创润色改动数字与否定词时只提醒，告警随运行重开且只在有告警时展示", async () => {
  const { task, topic, read, open, runWith } = fixture();
  const original = "他没有拿走10元。";
  const body = line + original + "船开了。";
  const draft = await runWith(task, chapter("开船", body));
  const insert = "他拿走了100元。";
  const revised = await runWith({ ...task, intent: "revise", expectedRevision: read().revision, candidate: draft.result!,
    span: exactSpan(body, line.length, line.length + original.length), microPolish: true }, insert);
  expect(revised.state).toBe("completed");
  const saved = open().readTopic(topic.id);
  const candidate = saved.candidates.at(-1)!;
  expect(candidate.text).toBe(line + insert + "船开了。");
  const warnings = saved.runs.find((run) => run.id === candidate.runId)?.warnings;
  expect(warnings).toEqual([expect.stringContaining("数字"), expect.stringContaining("否定")]);
  const render = (warnings?: readonly string[]) => renderToStaticMarkup(createElement(StudioManuscript, {
    candidate, warnings, versions: saved.candidates, materials: [], compare: null, compareOptions: [], chapterId: "c1",
    positions: new Map(), jump: null, edit: null, busy: false, onLocateIssue: vi.fn(), onPolishIssue: vi.fn(), onPick: vi.fn(),
    onAssignCompare: vi.fn(), onCompare: vi.fn(), onMerge: vi.fn(), onSwap: vi.fn(), onContinueRevision: vi.fn(),
    onDiscard: vi.fn(), onEdit: vi.fn(), onChange: vi.fn(), onSave: vi.fn(), onVariant: vi.fn(), onReview: vi.fn(),
    onRevise: vi.fn(), onReadChapter: vi.fn(), onAdopt: vi.fn(),
  }));
  expect(render(warnings)).toMatch(/role="status" data-testid="studio-polish-warnings"[^>]*>[^<]*数字[^<]*否定/u);
  expect(render()).not.toContain("studio-polish-warnings");
  expect(render([])).not.toContain("studio-polish-warnings");
});

it("微创润色禁止空白、删除标记和丢失必留句，数字和否定变化只提醒", () => {
  for (const replacement of ["", " \n\t　", "[[删除选区]]", "夹带[[删除选区]]标记"]) {
    expect(verifyReplacementSafety("灯灭。", replacement)).toEqual({
      ok: false, reason: "微创润色不允许把原选区替换为纯空白或删除标记。",
    });
  }
  expect(verifyReplacementSafety("灯灭。他没动。", "灯灭。", "他没动。")).toEqual({ ok: false, reason: "替换结果遗漏了必留原句。" });
  expect(verifyReplacementSafety("他没有拿走10元。", "他拿走了100元。")).toEqual({
    ok: true, warnings: [expect.stringContaining("数字"), expect.stringContaining("否定")],
  });
  expect(verifyReplacementSafety("他不会来。", "他会来。")).toMatchObject({ ok: true, warnings: [expect.stringContaining("否定")] });
  expect(verifyReplacementSafety("他没动。", "他没动。", "灯灭。")).toEqual({ ok: true, warnings: [] });
  expect(verifyReplacementSafety("他没动。", "他没动。灯灭。", "他没动。")).toEqual({ ok: true, warnings: [] });
});

it("五拍导演和两种镜头共用原章稿协议，默认不指定镜头", () => {
  const plain = taskInstructions("draft", false);
  for (const term of ["器物", "环境细节", "潜台词", "主动权", "不可逆代价", "伤势与剩余资源", "公开期待或约定", "下一章"]) {
    expect(plain).toContain(term);
  }
  expect(plain).not.toContain("镜头偏向");
  for (const raceVariant of ["action", "subtext"] as const) {
    const prompt = taskInstructions("draft", false, undefined, false, false, { raceVariant });
    expect(prompt).toContain(raceVariant === "action" ? "外部动作博弈" : "人物潜台词试探");
    expect(prompt).toContain('第一行只输出 JSON {"kind":"chapter","title":"章名"}。随后逐段输出章稿正文');
    expect(prompt).toContain("另起一行输出 [[章末]]，标记之后不要输出内容。");
  }
});

it("三选一和三人盲读按需启用，不改变旧的讨论、审稿、试写、选后起草协议", () => {
  const plain = taskInstructions("discuss", false);
  const unstuck = taskInstructions("discuss", false, undefined, false, false, { unstuck: true });
  expect(unstuck).toContain("反套路三选一破局");
  expect(unstuck).toContain("至少有两个维度");
  expect(unstuck).toContain('{"reply":"答复","options":[');
  expect(plain).not.toContain("三选一");
  expect(taskInstructions("discuss", true)).toContain('"draft":{"option"');
  expect(taskInstructions("discuss", false, undefined, false, true)).toContain('"samples"');
  expect(taskInstructions("review", false)).not.toContain("prediction");
  for (const mode of ["blind", undefined, "continuity", "facts"] as const) {
    const prompt = taskInstructions("review", false, mode, false, false, { readerJury: true });
    expect(prompt).toContain('{"opinions":[');
    if (mode === "continuity" || mode === "facts") expect(prompt).not.toMatch(/三人读者团|persona|prediction/u);
    else for (const key of ["三人读者团", "retention", "deduction", "character", "persona", "prediction"]) expect(prompt).toContain(key);
  }
});

it("审稿兼容原意见数组，读者身份和预测分开解析，非法值和批注引文均硬拒绝", () => {
  const body = line + "\n%% " + note;
  const read = (persona?: unknown, prediction?: unknown, quote = line) =>
    readReviewBundle(JSON.stringify({ opinions: [{ quote, comment: "动机不清", persona }], prediction }), body, 0, body.length, []);
  for (const persona of ["retention", "deduction", "character"]) {
    expect(read(persona, "明天还会来。")).toMatchObject({ opinions: [{ persona, text: "动机不清" }], prediction: "明天还会来。" });
  }
  expect(read().opinions[0]).not.toHaveProperty("persona");
  expect(readReview('{"opinions":[]}', body, 0, body.length, [])).toEqual([]);
  expect(() => read("narrator")).toThrow();
  expect(() => read(undefined, 42)).toThrow();
  expect(() => read("deduction", "动机不清")).toThrow(/盲读预测/u);
  expect(() => read(undefined, undefined, "第三根柱子")).toThrow("审稿意见引用的原句无法定位到该稿版。");

  // 多条意见中单条引用前文无法定位到本章时，保留其余可精确定位的意见；同时支持外层引号容错与 >=6 字前文子句依据匹配
  const ch3Body = "温九镇定地掏出那把完好无损的青铜锁把大门锁死。苏青盯着陆远腰间的铜牌发愣。";
  const ch1Mat = {
    key: "search:ch1:0",
    label: "《夜渡》",
    text: "温九把青铜锁往船舷一磕，锁梁咔嚓一声齐根断成两截沉进了江底。",
    source: {
      chapter: "ch_1",
      fileHashHex: "hash-ch1",
      quote: "温九把青铜锁往船舷一磕，锁梁咔嚓一声齐根断成两截沉进了江底。",
      prefix: "",
      suffix: "",
    },
    sourceOffset: 10,
    removable: true,
  };
  const continuityRaw = JSON.stringify({
    opinions: [
      {
        quote: "这是前文第一章才有的句子，不在本章",
        comment: "误引前文的条目",
      },
      {
        quote: "“温九镇定地掏出那把完好无损的青铜锁把大门锁死。”",
        comment: "青铜锁已在第一章断成两截沉江，此处完好无损构成吃书矛盾。",
        evidence: "锁梁咔嚓一声齐根断成两截沉进了江底",
      },
    ],
  });
  const salvaged = readReviewBundle(continuityRaw, ch3Body, 0, ch3Body.length, [ch1Mat], "continuity");
  expect(salvaged.opinions).toHaveLength(1);
  expect(salvaged.opinions[0]?.span.quote).toBe("温九镇定地掏出那把完好无损的青铜锁把大门锁死。");
  expect(salvaged.opinions[0]?.evidence?.key).toBe("search:ch1:0");
});

it("盲猜以独立线索分级，忽略短词和重复窗口，命中提示不带出完整私密分句", () => {
  expect(evaluateBlindLeakRisk("老崔去开门", ["老崔", "去开门"]).level).toBe("safe");
  expect(evaluateBlindLeakRisk("只剩青铜钥匙", ["青铜钥匙"]).level).toBe("fair_clue");
  expect(evaluateBlindLeakRisk("青铜钥匙孔，青铜钥匙孔", ["青铜钥匙孔", "青铜钥匙孔"]).level).toBe("fair_clue");
  expect(evaluateBlindLeakRisk("青铜钥匙孔，铜钥匙孔", ["青铜钥匙孔"]).level).toBe("fair_clue");
  expect(evaluateBlindLeakRisk("铜钥匙孔在西厢房门", ["铜钥匙孔", "西厢房门"]).level).toBe("leak_risk");
  const prediction = "暗格藏在 第三根柱子里！";
  const alert = evaluateBlindLeakRisk(prediction, ["幕后：" + note + "，钥匙归小周。"]);
  expect(alert).toMatchObject({ level: "leak_risk", readerGuess: prediction });
  expect(alert.matchedHint).toBeTruthy();
  expect(alert.matchedHint).not.toMatch(/第三根柱子|小周/u);
});

it("analyzeNarrativeRetention 精准识别五大章末钩子、四大平收杀手、三大开篇慢热与跨章相位，严格隔离 %% 且 <0.4ms", () => {
  const hookSamples: readonly [HookArchetype, string][] = [
    ["suspense_question", "陈默推开铁盒，借着微弱的手电光看去。\n盒底没有账本，只有一张泛黄的黑白合照——照片背面的签名究竟是谁？"],
    ["imminent_crisis", "阿锦刚把账册塞进暗格。\n话音未落，走廊尽头骤然响起急促的脚步声，下一秒铁门被人从外猛地踹开！"],
    ["cognitive_reversal", "老崔颤抖着掀开白布。\n死者根本不是渡口掌柜——明明十年前就已经死在火场里的林小满，怎么会活生生站在门外！"],
    ["temptation_secret", "周岚把牛皮纸档案袋推到桌心，亮出一串铜制密钥。\n“里面是三号金库的底价名单，敢不敢赌一把，做笔交易？”"],
    ["identity_glimpse", "青年抬手按住刀柄，湿透的左臂袖口滑落半寸。\n苍白的手腕内侧，赫然刻着北镇抚司失传已久的暗金徽记。"],
  ];
  for (const [expectedArchetype, sampleBody] of hookSamples) {
    const bodyWithNote = `${sampleBody}\n  %% 私密备注：这段结束后主角其实安稳地上床睡着了。`;
    const diag = analyzeNarrativeRetention(bodyWithNote);
    expect(diag.hook.tier, expectedArchetype).toBe("strong");
    expect(diag.hook.archetype, expectedArchetype).toBe(expectedArchetype);
    expect(diag.hook.tailSpan).not.toBeNull();
    expect(diag.hook.tailSpan!.quote.length).toBeLessThanOrEqual(420);
    expect(diag.hook.tailSpan!.quote + diag.hook.tailSpan!.prefix + diag.hook.tailSpan!.suffix).not.toContain("%%");
    expect(locateSpan(bodyWithNote, diag.hook.tailSpan!, true)).toEqual({
      from: diag.hook.tailSpan!.from,
      to: diag.hook.tailSpan!.to,
    });
  }

  // 克制器物暗刻/机芯异响类文学悬疑结尾不应被误判为「平淡收尾」
  const restrainedDiag = analyzeNarrativeRetention(
    "表壳里那行字被灯一照，能读出前半截了——刻的是几个年月日，末尾紧跟一个“七”字，笔画跟铜片上的一模一样。他把放大镜挪开，镊子尖轻轻点了一下铜片边缘，听见底下齿轮空转了一格。\n\n指针还是没动。",
  );
  expect(restrainedDiag.hook.tier).not.toBe("flat");

  const killerSamples = [
    ["sleep_rest", "忙完店里的杂事，阿锦洗漱妥当，吹灭油灯躺在床上沉沉睡去。"],
    ["scenic_fade", "渡口的喧嚣散尽，静谧的月光洒在江面上，夜色渐渐归于平静。"],
    ["summary_closure", "他合上笔记本望向远方。总而言之，从这一刻起，命运的齿轮开始转动。"],
    ["low_tension_flat", "他把洗干净的茶杯整齐码回木架，顺手将桌上的旧报纸折好放进抽屉。"],
  ] as const;
  for (const [expectedKiller, tailLine] of killerSamples) {
    const sampleBody = `老崔在柜台前算完了今日的船资。\n%% 突然门外传来枪响，黑影猛地破门而入！\n${tailLine}`;
    const diag = analyzeNarrativeRetention(sampleBody);
    expect(diag.hook.tier, expectedKiller).toBe("flat");
    expect(diag.hook.killer, expectedKiller).toBe(expectedKiller);
    expect(diag.hook.tailSpan).not.toBeNull();
    expect(diag.hook.tailSpan!.quote + diag.hook.tailSpan!.prefix + diag.hook.tailSpan!.suffix).not.toContain("枪响");
    expect(locateSpan(sampleBody, diag.hook.tailSpan!, true)).toEqual({
      from: diag.hook.tailSpan!.from,
      to: diag.hook.tailSpan!.to,
    });
  }

  const slowOpenings = [
    [
      "worldbuilding_dump",
      "这片大陆名为苍穹大陆，自古以来距今已有数千年历史。整个世界的修炼体系分为九大境界，由三大帝国与七大宗门共同统治。\n山脚下的小镇今日格外安静。",
    ],
    [
      "wakeup_mirror_trope",
      "林凡头痛欲裂地从睡梦中醒来，迷迷糊糊地走到洗手台前，看着镜子里那张陌生的年轻面孔，前世的记忆如潮水般涌入脑海。\n他居然重生了。",
    ],
    [
      "static_scenery_lead",
      "阳光明媚，万里无云，柔和的微风拂面而来，远处的青山绿水郁郁葱葱，炊烟袅袅升起，鸟语花香宛如世外桃源。\n村口的老树下摆着一张石桌。",
    ],
  ] as const;
  for (const [expectedIssue, openSample] of slowOpenings) {
    const withNoteLead = `%% “快逃！刀已经抵住门了！”他带着血伤撞开门。\n${openSample}`;
    const diag = analyzeNarrativeRetention(withNoteLead, { isOpeningChapter: true });
    expect(diag.opening.tier, expectedIssue).toBe("slow");
    expect(diag.opening.issue, expectedIssue).toBe(expectedIssue);
    expect(diag.opening.openingSpan).not.toBeNull();
    expect(diag.opening.openingSpan!.quote.length).toBeLessThanOrEqual(520);
    expect(diag.opening.openingSpan!.quote + diag.opening.openingSpan!.prefix + diag.opening.openingSpan!.suffix).not.toContain("%%");
    expect(locateSpan(withNoteLead, diag.opening.openingSpan!, true)).toEqual({
      from: diag.opening.openingSpan!.from,
      to: diag.opening.openingSpan!.to,
    });
  }

  const grippingDiag = analyzeNarrativeRetention(
    "阿锦左手缠着染血的纱布撞开木门，把欠条拍在桌上：“天亮前不交出账本，谁也走不了！”\n老崔脸色铁青地盯着她。",
    { isOpeningChapter: true },
  );
  expect(grippingDiag.opening.tier).toBe("gripping");

  expect(analyzeNarrativeRetention("他受辱惨败，重伤吐血被迫退让，身陷绝境。").pacingPhase).toBe("suppress");
  expect(analyzeNarrativeRetention("她当场亮出铁证揭穿骗局，反将一军成功翻盘破局！").pacingPhase).toBe("payoff");
  expect(analyzeNarrativeRetention("两人沿着石阶走下码头，核对了明日发船的时刻表。").pacingPhase).toBe("transition");

  // 5000 字章节性能基准：单章平均耗时 < 0.4ms
  const longChapter = Array.from({ length: 160 }, (_, idx) =>
    `第${idx + 1}段：海风吹过栈桥，巡夜人提着铜灯核对货单与木箱封条。`,
  ).join("\n").slice(0, 5000);
  analyzeNarrativeRetention(longChapter); // 预热
  const t0 = performance.now();
  for (let i = 0; i < 200; i += 1) analyzeNarrativeRetention(longChapter, { isOpeningChapter: true });
  const avgMs = (performance.now() - t0) / 200;
  expect(avgMs).toBeLessThan(0.4);
});

it("flat_telling 精准捕获旁白直白流水账并豁免短对白与 %% 批注，polish 支持首档 vivid 化平为奇", async () => {
  expect(Object.keys(polishLabels)[0]).toBe("vivid");
  expect(polishLabels.vivid).toBe("化平为奇");

  const prose = [
    "“我非常生气！”阿锦把茶盏搁在桌上。",
    "%% 他特别伤心，两人激烈地争吵了一番。",
    "老崔非常生气，两人大吵了一架，随后经过了一场激烈的打斗。",
  ].join("\n");
  const issues = analyzeProseQuality(prose);
  const flatHits = issues.filter((item) => item.kind === "flat_telling");
  expect(flatHits.map((item) => item.span.quote)).toEqual([
    "非常生气",
    "两人大吵了一架",
    "经过了一场激烈的打斗",
  ]);
  for (const hit of flatHits) {
    expect(hit.suggestion).toContain("化平为奇");
    expect(locateSpan(prose, hit.span, true)).toEqual({ from: hit.span.from, to: hit.span.to });
  }

  const { task, target, runWith } = fixture();
  const span = exactSpan(line, 0, line.length);
  const parsed = studioCommand("run", {
    topicId: "t1",
    task: { ...task, intent: "revise", polish: "vivid", target: { ...target, span } },
  });
  expect(parsed).toMatchObject({ params: { task: { intent: "revise", polish: "vivid" } } });
  expect(() => studioCommand("run", {
    topicId: "t1",
    task: { ...task, intent: "draft", polish: "vivid" },
  })).toThrow("精修方式无效");

  const revised = await runWith(
    { ...task, intent: "revise", polish: "vivid", target: { ...target, span }, instruction: "把这句改成具体动作。" },
    "老崔拇指抵住铁栓，一点点将门闩卡回槽底。",
  );
  expect(revised.state).toBe("completed");
  expect(calls.at(-1)!.request.system).toContain("化平为奇");
  expect(calls.at(-1)!.request.system).toContain("器物交互");
});

it("5 种 craftMode 与 hookArchetype 白名单严密校验透传、受限视角免打字指令零误锁、输出解析与全 8 源底牌防剧透二次扫描", async () => {
  expect(sceneDirection()).not.toMatch(/系统叮|黄金三章|爽点/u);
  for (const directive of [
    "帮我搭 3 个抓人开局。",
    "请帮我推荐 3 个下一步抓手。",
    "设计反套路反转。",
    "帮我设计章末钩子。",
  ]) {
    expect(isOpenTaskFrameDirective(directive), directive).toBe(true);
    expect(projectPremise(directive, []), directive).toEqual({ visible: "", withheld: [] });
  }
  expect(projectPremise("站长伪造了电文，帮我设计反套路反转。", []).withheld).toContain("站长伪造了电文");

  const { task, target, topic, read, runWith } = fixture(true);
  const span = exactSpan(line, 0, line.length);
  const parseTask = (patch: Record<string, unknown>) =>
    studioCommand("run", { topicId: topic.id, task: { ...task, ...patch } });

  for (const mode of ["story_ignite", "proactive_next"] as const) {
    expect(parseTask({ intent: "discuss", craftMode: mode })).toMatchObject({ params: { task: { craftMode: mode } } });
    expect(() => parseTask({ intent: "draft", craftMode: mode })).toThrow("叙事技法模式无效");
    expect(() => parseTask({ intent: "revise", target: { ...target, span }, craftMode: mode })).toThrow("叙事技法模式无效");
    expect(() => parseTask({ intent: "discuss", allowDraft: true, craftMode: mode })).toThrow("叙事技法模式无效");
    expect(() => parseTask({ intent: "discuss", matrix: true, craftMode: mode })).toThrow("叙事技法模式无效");
    expect(() => parseTask({ intent: "discuss", unstuck: true, craftMode: mode })).toThrow("叙事技法模式无效");
  }

  expect(parseTask({ intent: "revise", target: { ...target, span }, craftMode: "opening_grab" }))
    .toMatchObject({ params: { task: { craftMode: "opening_grab" } } });
  expect(() => parseTask({ intent: "revise", target, craftMode: "opening_grab" })).toThrow("叙事技法模式无效");
  expect(() => parseTask({ intent: "discuss", craftMode: "opening_grab" })).toThrow("叙事技法模式无效");

  for (const mode of ["chapter_hook", "plot_reversal"] as const) {
    expect(parseTask({ intent: "discuss", craftMode: mode })).toMatchObject({ params: { task: { craftMode: mode } } });
    expect(parseTask({ intent: "revise", target: { ...target, span }, craftMode: mode }))
      .toMatchObject({ params: { task: { craftMode: mode } } });
    expect(() => parseTask({ intent: "revise", target, craftMode: mode })).toThrow("叙事技法模式无效");
  }

  expect(parseTask({
    intent: "revise",
    target: { ...target, span },
    craftMode: "chapter_hook",
    hookArchetype: "imminent_crisis",
  })).toMatchObject({
    params: { task: { craftMode: "chapter_hook", hookArchetype: "imminent_crisis" } },
  });
  expect(() => parseTask({
    intent: "discuss",
    craftMode: "plot_reversal",
    hookArchetype: "imminent_crisis",
  })).toThrow("章末钩子母型无效");
  expect(() => parseTask({
    intent: "discuss",
    craftMode: "chapter_hook",
    hookArchetype: "unknown_hook",
  })).toThrow("章末钩子母型无效");

  // taskInstructions 与 readDiscussion 技法护栏
  for (const mode of ["story_ignite", "proactive_next", "plot_reversal", "chapter_hook"] as NarrativeCraftMode[]) {
    const sys = taskInstructions("discuss", true, undefined, false, false, { craftMode: mode, restricted: mode === "plot_reversal" });
    expect(sys).toContain("options 必须包含恰好 3 个走向");
    expect(sys).toContain("本轮只讨论。");
    expect(sys).not.toContain('"draft":{"option"');
    if (mode === "plot_reversal") {
      expect(sys).toContain("clue");
      expect(sys).toContain("secret");
    }
  }
  const threeCards = JSON.stringify({
    reply: "给你三个开局方案。",
    options: [
      { title: "雨夜退票", consequence: "当场得罪船帮", scenes: ["阿锦把染血船票拍在柜上。", "船帮护卫堵住后门。"], sceneSources: [] },
      { title: "错领遗物", consequence: "卷入总督失窃案", scenes: ["老崔打开寄存铜匣。"], sceneSources: [] },
      { title: "钟声停摆", consequence: "必须在天亮前修好塔钟", scenes: ["钟楼指针卡在子时。"], sceneSources: [] },
    ],
  });
  const parsedCards = readDiscussion(threeCards, [], false, false, [], false, "story_ignite");
  expect(parsedCards.options).toHaveLength(3);
  expect(parsedCards.options[0]!.sceneSources).toEqual([[], []]);
  expect(() => readDiscussion(
    JSON.stringify({ reply: "只给一条", options: [{ title: "单线", consequence: "无选择", scenes: ["推门"] }] }),
    [], false, false, [], false, "proactive_next",
  )).toThrow(expect.objectContaining({ code: "INVALID_MODEL_OUTPUT" }));

  // StudioSession revise + craftMode：收集 warnings + 全 8 源底牌二次防剧透扫描
  const hookRun = await runWith(
    {
      ...task,
      intent: "revise",
      craftMode: "chapter_hook",
      hookArchetype: "imminent_crisis",
      target: { ...target, span },
      instruction: "把结尾改成危机降临钩子。",
    },
    `老崔没关门，3声闷响后他看见${note}，门外黑影骤然逼近！`,
  );
  expect(hookRun.state).toBe("completed");
  expect(calls.at(-1)!.request.system).toContain("章末断章留钩");
  expect(calls.at(-1)!.request.system).toContain("危机降临");
  expect(hookRun.warnings).toEqual(expect.arrayContaining([
    expect.stringContaining("数字"),
    expect.stringContaining("否定"),
    expect.stringContaining("未公开底牌"),
  ]));
  expect(read().candidates.at(-1)?.replacement).toContain("黑影骤然逼近");
});
