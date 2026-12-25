import fs from "node:fs";
import path from "node:path";
import { afterEach, expect, it } from "vitest";
import { mountV1Book, type BookIndex } from "@zhibi/book";
import { exactSpan, type OfficialTarget, type StudioCandidate, type StudioDecision, type StudioMessage,
  type StudioRun, type StudioTaskInput, type StudioTopic } from "../src/shared/studio-contract.js";
import { StudioSession } from "../src/utility/studio-session.js";
import { readReview } from "../src/utility/studio-output.js";
import { extendLine } from "../src/utility/studio-premises.js";

const scratch: string[] = [];
afterEach(() => { for (const dir of scratch.splice(0)) fs.rmSync(dir, { recursive: true }); });
const premise = "地球与栖港殖民地相距十二光年，现有通信技术无法突破光速。地球发出停战令仅仅三年后，栖港站长却宣布已经收到了这份命令。";
const clue = "工程师看到异常纸带。";
const secret = "站长伪造了电文";
const lead = "东窗上落了一层霜。";
const publicAction = "老崔把信纸折了两次。";
const thought = "老崔暗想，自己就是当年伪造电报的人。";
const privateSound = "只有老崔听见暗号是白芍。";
const future = "阁楼上藏着一只红皮箱。";
const original = `${lead}\n门外响起两声狗叫。`;
const oldScene = "工程师翻开蓝色登记簿。";
const newScene = "工程师翻开褐色登记簿。";

function setup() {
  const dir = fs.mkdtempSync(path.resolve(process.cwd(), "../../../zhibi-session-law-"));
  scratch.push(dir);
  const book = path.join(dir, "book");
  fs.mkdirSync(path.join(book, "manuscript/vol"), { recursive: true });
  fs.writeFileSync(path.join(book, "outline.yaml"), "format: zhibi-book\nformatVersion: 1\nid: book_sample\ntitle: 取材复核\nvolumes: [{id: vol, title: 甲}]\nforeshadows: []\n");
  [publicAction + thought + privateSound, original, future].forEach((body, i) => {
    const header = i === 0 ? "pov: {mode: third_limited, entity: e_cui}\n" : "";
    fs.writeFileSync(path.join(book, `manuscript/vol/c${i}.md`), `---\nid: c${i}\ntitle: 第${i + 1}章\norder: ${i + 1}\n${header}---\n${body}`);
  });
  const repo = mountV1Book(book);
  const index: BookIndex = { async find() { throw new Error("无卡书不应查实体"); }, close() {}, refresh() {} };
  const session = new StudioSession(repo, index, "book_sample", path.join(dir, "studio"), async () => null, () => {});
  const initial = session.editTopic({ kind: "create", title: "停战为何提前了" });
  const doc = repo.read({ id: "c1" });
  if (doc.kind !== "chapter" || doc.checkoutToken === null) throw new Error("反例缺少正式原文");
  const target: OfficialTarget = { kind: "chapter", chapterId: doc.id, fileHashHex: doc.fileHashHex, checkoutToken: doc.checkoutToken,
    title: doc.title, editSeq: 0, editSessionId: "test", span: null };
  const author: StudioMessage = { id: "source", target, role: "author", text: premise, options: [] };
  const option = { id: "idea", title: secret, consequence: "站长是造假者，调查员会被嫁祸", scenes: [clue, "幕后主使私下收买证人。"] };
  const reply: StudioMessage = { id: "reply", target, role: "assistant", text: "伪造电文的就是站长。", options: [option] };
  const decision = (version: number, scene: string): StudioDecision => ({ target, messageId: reply.id,
    option: { ...option, scenes: [...option.scenes, scene] }, ref: { topicId: initial.id, id: "d", version } });
  const a = decision(1, oldScene);
  const b = decision(2, newScene);
  const candidate: StudioCandidate = { target, title: "登记簿", scene: {}, text: "窗沿结了冰。", at: 0, replacement: null,
    ref: { id: "a", version: 2 }, decisions: [a.ref], parents: [], runId: "written" };
  const task: StudioTaskInput = { expectedRevision: initial.revision, intent: "draft", instruction: "按选定走向写。", profileId: "no-cloud", decisions: [b.ref], target };
  const run: StudioRun = { id: "written", task: { ...task, id: "task", topicId: initial.id, decisions: [a.ref] }, state: "completed", phase: "finished",
    materials: [], result: candidate.ref, at: 0, message: null, usage: null, preview: "", opinionIds: [] };
  const topic: StudioTopic = { ...initial, decisions: [a, b], messages: [author, reply], selectedDecisions: [b.ref], runs: [run], candidates: [candidate] };
  session.store.updateTopic(topic);
  async function preview(patch: Partial<StudioTaskInput>) {
    const result = await session.preview(topic.id, { ...task, ...patch });
    expect(result.blocked, result.notices.join(" / ")).toBe(false);
    return result.materials.map((item) => `${item.label}：${item.text}`).join("\n");
  }
  return { session, topic, task, candidate, reply, preview, repo };
}

it("P0-1：助手没复述原题，追问与起草仍能取回原始作者前提", async () => {
  const { preview, reply } = setup();
  expect(await preview({ intent: "discuss", messageId: reply.id, instruction: "再给一个后果。", decisions: [] })).toContain(premise);
  expect(await preview({})).toContain(premise);
});

it("P0-1：本次移除的作者前提不能由助手的旧摘录或规则带回", async () => {
  const { session, topic, reply, task } = setup();
  const previous: StudioMessage = { ...reply, text: `上一轮你说：${premise}`, options: [],
    expertise: { lenses: ["science"], rules: [premise], insights: [], projections: [] } };
  session.store.updateTopic({ ...topic, messages: [topic.messages[0]!, previous] });
  const follow = { ...task, intent: "discuss" as const, decisions: [], messageId: previous.id, instruction: "只讨论下一场的人物关系。" };
  const first = await session.preview(topic.id, follow);
  const key = first.materials.find((item) => item.key.startsWith("author:"))!.key;
  const action = first.localObservations?.find((entry) => entry.quote === publicAction);
  expect(action).toBeDefined();
  const next = await session.preview(topic.id, { ...follow, omitted: [key], witnessed: [action!.key] });
  expect(next.blocked).toBe(false);
  expect(next.materials.map((item) => item.text).join("\n")).not.toContain(premise);
  expect(next.materials.some((item) => item.text === publicAction)).toBe(true);
});

it("撤回或更正的前提不经旧决定、历史或组合写章回流，独立场景仍在", async () => {
  const { session, topic, reply, preview, task } = setup();
  const clock = "公告厅挂着一只白瓷钟。";
  const author = { ...topic.messages[0]!, text: premise + clock };
  const option = { id: "idea", title: "查钟", consequence: "工程师推迟交班。", scenes: [clock, clue] };
  const next = { ...topic, messages: [author, { ...reply, options: [option] }], decisions: topic.decisions.map((d) => ({ ...d, option })) };
  session.store.updateTopic(next);
  const key = (await session.preview(topic.id, task)).materials.find((m) => m.key.startsWith("author:"))!.key;
  for (const route of [{}, { intent: "discuss", messageId: reply.id, allowDraft: true, decisions: [] } as const]) {
    const after = await preview({ ...route, omitted: [key] });
    expect(after).toContain(clue);
    expect(after).not.toContain("白瓷钟");
  }
  const premiseEdit = premise + "公告厅从来没有钟。";
  session.store.updateTopic({ ...next, messages: [{ ...author, premiseEdit }, next.messages[1]!] });
  const fixed = await preview({});
  expect(fixed).toContain(premiseEdit);
  expect(fixed).toContain(clue);
  expect(fixed).not.toContain("白瓷钟");
});

it("普通前提里的身份断言不会因关闭辅助、自然语言选项或仅写别剧透而重发", async () => {
  const { session, topic, reply, preview } = setup();
  const author = { ...topic.messages[0]!, text: "站长是内鬼。档案员是失主的生父，工程师刚到港。" };
  session.store.updateTopic({ ...topic, messages: [author, reply] });
  const routes: Partial<StudioTaskInput>[] = [{ restricted: true }, {}, { intent: "discuss", messageId: reply.id, allowDraft: true, decisions: [] }];
  for (const route of routes) {
    const wire = await preview({ ...route, instruction: route.restricted ? "选第一条。" : "按第一条，从工程师的视点写，别剧透。", lenses: [] });
    expect(wire).toContain(clue);
    expect(wire).toContain("工程师刚到港");
    expect(wire).not.toMatch(/内鬼|生父|伪造|收买证人/u);
  }
});

it("P0-2：无保护字段的普通旧方案，在关闭辅助的有限视角中不带标题、后果、历史与私密场景", async () => {
  const { preview, reply } = setup();
  for (const scope of [{ intent: "discuss", messageId: reply.id, allowDraft: true } as const, { intent: "draft" } as const]) {
    const wire = await preview({ ...scope, instruction: "工程师不知道真相，不揭底，写这一章。", lenses: [] });
    expect(wire).toContain(clue);
    expect(wire).not.toMatch(/造假者|伪造|收买证人/u);
  }
});

it("P0-3：默认取材不把整句发现或批量预览当成内心话授权", async () => {
  const { preview, session, topic, task } = setup();
  const automatic = await session.preview(topic.id, { ...task, decisions: [] });
  expect(automatic.materials.map((item) => item.text)).not.toContain(publicAction);
  expect(automatic.localObservations?.map((item) => item.quote)).toEqual([publicAction]);
  const witnessed = [automatic.localObservations![0]!.key];
  const text = await preview({ decisions: [], witnessed });
  expect(text).toContain(publicAction);
  const changed = await preview({ decisions: [], witnessed, instruction: "从另一个人看到的写起。" });
  expect(changed).not.toContain(publicAction);
  expect(text).not.toContain(thought);
  expect(text).not.toContain(privateSound);
});

it("P0-1：允许讨论后写章但本轮只补充设定时，保留补充，剔除追问", () => {
  const { task, topic, reply } = setup();
  const original = { topicId: topic.id, messageId: "source", text: premise };
  const extra = "车站每月只开一次门。";
  const next = extendLine({ ...task, intent: "discuss", allowDraft: true, messageId: reply.id,
    instruction: `${extra}第二条还成立吗？` }, [original], topic.id, "addition");
  expect(next).toEqual([original, { topicId: topic.id, messageId: "addition", text: extra }]);
});

it("P0-2：补充的保密指令延续到下一次手选，关闭辅助不重发普通选项的幕后结论", async () => {
  const { session, topic, task, reply } = setup();
  const context: StudioMessage = { ...reply, id: "follow-up", options: [], text: "后文从值班员的见闻出发。", restricted: true,
    premises: [{ topicId: topic.id, messageId: "source", text: premise }] };
  session.store.updateTopic({ ...topic, messages: [...topic.messages, context] });
  const result = await session.preview(topic.id, { ...task, contextId: context.id, lenses: [] });
  expect(result.blocked).toBe(false);
  const seen = result.materials.map((m) => m.text).join("\n");
  expect(seen).toContain(clue);
  expect(seen).not.toMatch(/伪造|造假者|收买证人/u);
});

it("P0-3：手选另一视角的内心话也不能当作公开观察，外部动作仍可用", async () => {
  const { repo, session, topic, task } = setup();
  const chapter = repo.read({ id: "c0" });
  if (chapter.kind !== "chapter") throw new Error("缺少前章");
  const source = (quote: string) => ({ chapter: chapter.id, fileHashHex: chapter.fileHashHex, quote });
  const writing = { ...task, decisions: [], restricted: true as const, lenses: [] };
  const local = await session.preview(topic.id, { ...writing, sources: [source(publicAction)] });
  expect(local.blocked).toBe(true);
  expect(local.localObservations?.map((item) => item.quote)).toEqual([publicAction]);
  const visible = await session.preview(topic.id, { ...writing, sources: [source(publicAction)], witnessed: [local.localObservations![0]!.key] });
  expect(visible.blocked).toBe(false);
  expect(visible.materials.some((m) => m.text === publicAction)).toBe(true);
  const denied = await session.preview(topic.id, { ...writing, sources: [source(thought)] });
  expect((await session.preview(topic.id, { ...writing, sources: [source(privateSound)] })).blocked).toBe(true);
  expect(denied.blocked).toBe(true);
  expect(denied.materials.some((m) => m.text === thought)).toBe(false);
});

it("同一正式引文可同时来自取材和查据，异章重句仍须核对", () => {
  const response = JSON.stringify({ opinions: [{ quote: lead, comment: "请核对先后", evidence: publicAction }] });
  const first = { key: "source:1", label: "前文", sourceOffset: 0, source: { chapter: "c0", fileHashHex: "version", quote: publicAction, prefix: "", suffix: "后句。" }, text: publicAction, removable: true };
  const tool = { ...first, key: "tool:1", label: "查据", source: { ...first.source, suffix: "后句" } };
  const review = (other: typeof first) => readReview(response, original, 0, original.length, [first, other]);
  expect(review(tool)[0]?.evidence).toEqual(first);
  expect(() => review({ ...tool, source: { ...first.source, chapter: "elsewhere" } })).toThrow("审稿引用");
  expect(() => review({ ...tool, source: { ...first.source, fileHashHex: "stale" } })).toThrow("审稿引用");
  expect(() => review({ ...tool, sourceOffset: 7, source: { ...first.source, prefix: "另一个位置。" } })).toThrow("审稿引用");
});

it("P0-4：重写的来源句可以再审，新粘贴的未来原句不可以", async () => {
  const { preview, session, topic, task, candidate } = setup();
  const rewrite = { ...candidate, text: `${lead}\n外头下雪了。`, retained: [{ fromU16: 0, toU16: lead.length }] };
  session.store.updateTopic({ ...topic, candidates: [rewrite] });
  const action = { candidate: candidate.ref, intent: "review", reviewMode: "blind" } as const;
  expect(await preview(action)).toContain(lead);
  const part = { ...action, intent: "revise" as const, span: exactSpan(rewrite.text, 0, lead.length - 1) };
  expect(await preview(part)).toContain(lead.slice(0, -1));
  const altered = rewrite.text.replace("。", "和雨。");
  session.store.updateTopic({ ...topic, candidates: [{ ...rewrite, text: altered }] });
  expect((await session.preview(topic.id, { ...task, ...part, span: exactSpan(altered, 0, lead.length - 1) })).blocked).toBe(true);
  session.store.updateTopic({ ...topic, candidates: [{ ...rewrite, text: `${lead}\n${future}` }] });
  expect((await session.preview(topic.id, { ...task, ...action })).blocked).toBe(true);
});

it("有限视角保留矩阵的两条可见选择和顺序，不能把动机和未公开伏笔当目标", async () => {
  const { session, topic, preview } = setup();
  const plot = { title: "散场", meeting: "散场后在戏台上相遇", seed: "匣子里藏着秘密信件", scenes: ["锣声停了", "门外落雨"], lines: [
    { name: "拆迁", relation: "母亲与女儿", choice: "母亲留住戏台", consequence: "母亲暗中撤诉" },
    { name: "归乡", relation: "妹妹与长姐", choice: "妹妹归还戏单", consequence: "妹妹是失主的生女" },
  ] };
  const option = { id: "idea", title: plot.title, consequence: plot.meeting, scenes: plot.scenes, plot };
  const next = { ...plot, title: "清晨", meeting: "在车站交换旧地址", scenes: ["门外落雨", "姐妹赶车"],
    lines: [{ ...plot.lines[0]!, choice: "母亲带走账本" }, plot.lines[1]!] };
  const other = { id: "later", title: next.title, consequence: next.meeting, scenes: next.scenes, plot: next };
  session.store.updateTopic({ ...topic, decisions: topic.decisions.map((d) => ({ ...d, option })),
    messages: [topic.messages[0]!, { ...topic.messages[1]!, options: [option, other] }] });
  const wire = await preview({ instruction: "从母亲的第一人称写这一章。" });
  expect(wire).toMatch(/母亲留住戏台[\s\S]*妹妹归还戏单[\s\S]*锣声停了[\s\S]*门外落雨/u);
  expect(wire).toContain(plot.meeting);
  expect(wire).not.toMatch(/秘密信件|暗中撤诉|生女|姐妹赶车|带走账本|旧地址/u);
});

it("P1-5：旧候选另写和返修默认携带 v1，不借当前 v2", async () => {
  const { preview, candidate } = setup();
  for (const action of [{ parents: [candidate.ref] }, { intent: "revise" as const, candidate: candidate.ref, span: exactSpan(candidate.text, 0, 2) }]) {
    const material = await preview(action);
    expect(material).toContain(oldScene);
    expect(material).not.toContain(newScene);
  }
});

it("P1-6：面板中的双亲和基稿各有身份，倒序不混淆", async () => {
  const { preview, session, topic, candidate } = setup();
  const other = { ...candidate, ref: { id: "b", version: 1 }, text: "山谷里下雪了。" };
  session.store.updateTopic({ ...topic, candidates: [candidate, other] });
  const material = await preview({ parents: [other.ref, candidate.ref] });
  expect(material).toContain(`候选 A：${other.text}`);
  expect(material).toContain(`候选 B：${candidate.text}`);
  expect(material).toContain(`正式基稿：${original}`);
});
