import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, expect, it } from "vitest";
import { mountV1Book, type BookIndex } from "@zhibi/book";
import { exactSpan, quotedLine, repeatedOpening, voiceFeedback, type StudioCandidate, type StudioMessage, type StudioTaskInput,
  type StudioRun, type StudioTopic } from "../src/shared/studio-contract.js";
import { arrangeScenes, checkLock, sampleFor, sceneFilter } from "../src/utility/studio-brief.js";
import { studioCommand } from "../src/utility/studio-input.js";
import { findSource } from "../src/utility/studio-materials.js";
import { draftDelta, readDiscussion, readDraft, readReplacement, taskInstructions } from "../src/utility/studio-output.js";
import { StudioSession } from "../src/utility/studio-session.js";
import { withdrawnParts } from "../src/utility/studio-premises.js";
import { writeChapters } from "./support/m15-window.js";
import { action, anchor, cost, feedback, handover, keep, pitch, samples, secret } from "./support/watch-shop.js";

const scratch: string[] = [];
afterEach(() => { for (const dir of scratch.splice(0)) fs.rmSync(dir, { recursive: true }); });

const stale = "姐姐递来迟了四百八十秒的表。";
const six = pitch.replace("八", "六");
const brief = { change: "", cost, visible: "", keep: "", preference: feedback };

function setup(opening = "") {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "zhibi-watch-"));
  scratch.push(dir);
  const book = path.join(dir, "book");
  writeChapters(book, [{ id: "c1", title: "打烊", order: 1, body: opening + anchor + handover }], "修表摊");
  const outline = path.join(book, "outline.yaml");
  const threads = [{ id: "pending", note: "台阶上的灰印。", plantedAt: { chapter: "c1", after: handover } },
    { id: "settled", note: "昨晚的背影。", plantedAt: { chapter: "c1", after: anchor }, resolvedAt: { chapter: "c1", after: handover } }];
  fs.writeFileSync(outline, fs.readFileSync(outline, "utf8").replace("foreshadows: []", "foreshadows: " + JSON.stringify(threads)));
  const repo = mountV1Book(book);
  const index: BookIndex = { async find() { throw new Error("未预期查据"); }, close() {}, refresh() {} };
  const store = path.join(dir, "studio");
  const open = () => new StudioSession(repo, index, "book_studio", store, async () => null, () => {});
  const session = open();
  const created = session.editTopic({ kind: "create", title: "闹翻" });
  const doc = repo.read({ id: "c1" });
  if (doc.kind !== "chapter" || doc.checkoutToken === null) throw new Error("缺章");
  const target = { kind: "append" as const, volumeTitle: "江岸", volumeId: "v_river", title: "次日", previous: {
    fileHashHex: doc.fileHashHex, chapterId: doc.id, title: doc.title, checkoutToken: doc.checkoutToken } };
  const option = { id: "o", title: "还价", consequence: "撕破脸", scenes: [stale, action] };
  const ref = { topicId: created.id, id: "d", version: 1 };
  const author: StudioMessage = { role: "author", id: "a", text: pitch, premiseEdit: six, target, options: [] };
  const premise = { topicId: created.id, messageId: author.id, text: pitch };
  const reply: StudioMessage = { role: "assistant", id: "r", text: "还要有一场雪。", target, options: [option], premises: [premise] };
  const topic: StudioTopic = { ...created, messages: [author, reply], decisions: [{ ref, messageId: reply.id, target, option }], selectedDecisions: [ref] };
  session.store.updateTopic(topic);
  const file = path.join(store, fs.readdirSync(store)[0]!, "workspace.json");
  const task: StudioTaskInput = { expectedRevision: topic.revision, intent: "draft", profileId: "offline", target, instruction: "继续", decisions: [ref] };
  return { file, open, session, target, author, reply, option, premise, topic, task };
}

it("成稿与流式预览只允许一个章末，局改标记不能混进正文", () => {
  const head = JSON.stringify({ kind: "chapter", title: "夜航" }) + "\n";
  const body = "  潮水退了。\n\n“那就等。”";
  const end = "\n[[章末]]";
  for (let i = 0; i <= end.length; i++) expect(draftDelta(head + body + end.slice(0, i))).toBe(body);
  expect(readDraft(head + body + end)).toEqual({ title: "夜航", body });
  const extra = head + body + end + "\n未在预览中出现的第二份内容。" + end;
  expect(draftDelta(extra)).toBe(body);
  expect(() => readDraft(extra)).toThrow("章末");
  expect(() => readDraft(head + "\n  ```\n" + body + "\n```" + end)).toThrow("格式");
  expect(readReplacement("[[删除选区]]")).toBe("");
  expect(readReplacement(body)).toBe(body);
  for (const raw of [body + end, "[[删除选区]]\n我已经删掉了。", "\n  ```\n" + body + "\n```"]) {
    expect(() => readReplacement(raw)).toThrow("选区替换");
  }
});

it("无卡修表摊更正后只留有效条件，冷开重读交接句", async () => {
  const { session, topic, task, open, author, reply } = setup();
  for (const premises of [reply.premises, undefined]) {
    session.store.updateTopic({ ...topic, messages: [author, { ...reply, premises }] });
    const cold = open();
    const preview = await cold.preview(topic.id, task);
    const wire = preview.materials.map((m) => m.text).join("\n");
    expect(preview.blocked).toBe(false);
    expect(wire).toContain(action);
    expect(wire).not.toMatch(/四百八十秒|八分钟|一场雪/u);
    expect(wire).toContain("六分钟");
    expect(wire).toContain(handover);
    expect(preview.notices.join("")).toContain(stale);
    cold.close();
  }
});

it("撤下讨论要求后整章可审，旧约定与私密原话仍逐项拦截", async () => {
  const { session, topic, task, target, author, reply, premise } = setup();
  const text = "买主明早八点到。先聊两个实质不同的方向，各写两三个可见行动。";
  const changed = "买主明早七点到。";
  const candidate: StudioCandidate = { target, title: "打烊", text: "两个人各退一步。七点交接。", at: 0,
    ref: { id: "draft", version: 1 }, decisions: task.decisions, parents: [], replacement: null, runId: "draft", scene: {},
    premises: [{ ...premise, text: changed }] };
  const run: StudioRun = { id: "draft", task: { ...task, id: "one", topicId: topic.id }, state: "completed", phase: "finished",
    materials: [], result: candidate.ref, at: 0, message: null, usage: null, preview: "", opinionIds: [] };
  const review = async (body: string) => {
    session.store.updateTopic({ ...topic, privateNote: secret, runs: [run], candidates: [{ ...candidate, text: body }],
      messages: [{ ...author, text, premiseEdit: changed }, { ...reply, premises: [{ ...premise, text }] }] });
    return session.preview(topic.id, { ...task, candidate: candidate.ref, intent: "review", reviewMode: "continuity", instruction: "核对交易时间。" });
  };
  const preview = await review(candidate.text);
  expect(preview.blocked).toBe(false);
  expect(JSON.stringify(preview.materials)).toContain(candidate.text);
  for (const blocked of ["八点交接。", secret, "先聊两个实质不同的方向"]) expect((await review(blocked)).blocked).toBe(true);
  const fragments = (value: string) => withdrawnParts([{ ...premise, text: value }], []);
  for (const request of ["请给我两个方案", "先聊两个不同的方向", "再写两个版本", "各写两三个可见行动", "写短一点", "给两点意见"]) {
    expect(fragments(request)).toEqual([request]);
  }
  for (const [line, amount] of [["两个孩子在等", "两个"], ["他们朝两个方向跑", "两个"], ["给两个孩子送信", "两个"],
    ["她要等八分钟", "八分钟"], ["她收到两封信", "两封"], ["先聊两个方向，八点进门", "八点"], ["明早八点出门", "八点"]] as const) {
    expect(fragments(line)).toContain(amount);
  }
});

it("试写更换第一人称时有具体的恢复入口，原视角可用，单撤样段不清空作者要求", async () => {
  const { session, topic, task, target, author, reply, premise } = setup();
  const publicLine = "姐姐每天慢六分钟到。";
  const origin = { ...reply, premises: [{ ...premise, text: publicLine }], samples, replyTo: "trial", id: "samples" };
  const trial: StudioRun = { id: "last", task: { ...task, instruction: "试写。", id: "trial", topicId: topic.id, intent: "discuss", audition: true },
    state: "completed", phase: "finished", materials: [], result: null, at: 0, message: null, usage: null, preview: "", opinionIds: [] };
  session.store.updateTopic({ ...topic, messages: [{ ...author, text: publicLine, premiseEdit: undefined }, { ...reply, premises: origin.premises }, origin], runs: [trial] });
  const edit = { kind: "setBrief" as const, topicId: topic.id, target, expectedRevision: topic.revision, contextId: origin.id };
  const first = session.editTopic({ ...edit, brief: { ...brief, keep, sample: { messageId: origin.id, index: 0 } } });
  const same = { ...task, expectedRevision: first.revision, contextId: origin.id };
  expect((await session.preview(topic.id, same)).materials.some((m) => m.text.includes(samples[0]!.text))).toBe(true);
  const changed = { ...same, instruction: "用妹妹的第一人称写。" };
  await expect(session.preview(topic.id, changed)).rejects.toMatchObject({ code: "STALE_SAMPLE", message: expect.stringContaining("视角") });
  const second = session.editTopic({ ...edit, expectedRevision: first.revision, brief: { ...brief, keep } });
  const clean = await session.preview(topic.id, { ...changed, expectedRevision: second.revision });
  expect(second.briefs?.[0]?.sample).toBeDefined();
  expect(clean.materials.some((m) => m.text.includes(samples[0]!.text))).toBe(false);
  expect(clean.materials.map((m) => m.text).join("")).toContain(keep);
});

it("读稿只定位与该版前章引文逐字相同的开头，换章、换快照、去引文和必留句均不提示", async () => {
  const { session, topic, task, target } = setup();
  const preview = await session.preview(topic.id, task);
  const proof = preview.materials.find((m) => m.source?.quote === handover);
  if (!proof?.source) throw new Error("未取得交接引文");
  const head = `　${handover}\n\n`;
  const text = head + "　我想叫住她。";
  const draft = { target, text };
  expect(repeatedOpening(draft, preview.materials)).toEqual(exactSpan(text, 0, head.length));
  expect(repeatedOpening({ target, text: head }, [proof])).toBeNull();
  expect(repeatedOpening({ target, text: text.replace("姐姐", "姑姑") }, [proof])).toBeNull();
  expect(repeatedOpening({ ...draft, keep: "只拿走当票。" }, [proof])).toBeNull();
  expect(repeatedOpening(draft, [])).toBeNull();
  expect(repeatedOpening(draft, [{ ...proof, text: anchor }])).toBeNull();
  for (const change of [{ chapter: "elsewhere" }, { fileHashHex: "b".repeat(64) }]) {
    expect(repeatedOpening(draft, [{ ...proof, source: { ...proof.source, ...change } }])).toBeNull();
  }
});

it("多词查据只返回索引重新命中的同版原句，不以历史引文填补空结果", async () => {
  const { session, topic, task } = setup();
  const { materials } = await session.preview(topic.id, task);
  const match = materials.find((m) => m.source?.quote === handover);
  if (!match?.source || match.sourceOffset === undefined) throw new Error("缺交接引文");
  const { source, sourceOffset } = match;
  const hit = { quote: source.quote, fileHashHex: source.fileHashHex, prefix: anchor, suffix: "",
    chapterId: source.chapter, chapterTitle: "打烊", needsContext: false,
    fromU16: sourceOffset, toU16: sourceOffset + source.quote.length };
  const query = "收摊 时间 姐姐 柜台 当票 交接";
  const asked: string[] = [];
  let hits = [hit];
  let building = false;
  const index: BookIndex = {
    async find(request) {
      if (request.kind !== "text") throw new Error("只查正文");
      asked.push(request.query);
      return { progress: { state: building ? "building" : "ready", indexed: building ? 0 : 1, total: 1 },
        notice: null, hits: request.query === query ? [] : hits.filter((row) => row.quote.includes(request.query)) };
    },
    close() {}, refresh() {},
  };
  expect(await findSource(index, "当票", materials)).toEqual([hit]);
  expect(asked.splice(0)).toEqual(["当票"]);
  expect(await findSource(index, query, materials)).toEqual([hit]);
  expect(asked.splice(0)).toEqual([query, "姐姐", "柜台", "当票"]);
  expect(await findSource(index, query, [])).toEqual([]);
  expect(asked.splice(0)).toEqual([query]);
  building = true;
  expect(await findSource(index, query, materials)).toEqual([]);
  expect(asked.splice(0)).toEqual([query]);
  building = false;
  for (const change of [{ fromU16: sourceOffset + 1 }, { chapterId: "c2" }, { fileHashHex: "c".repeat(64) }]) {
    hits = [{ ...hit, ...change }];
    expect(await findSource(index, query, materials)).toEqual([]);
  }
  hits = [];
  expect(await findSource(index, query, materials)).toEqual([]);
});

it("选定走向后只提示这条线上失效的安排，未选分支仍不外发", async () => {
  const { session, topic, task, author, reply, option } = setup();
  const discarded = "姐姐带来七名客人，等他们签字。";
  const extra = { ...option, id: "other", scenes: [discarded] };
  session.store.updateTopic({ ...topic, messages: [author, { ...reply, options: [extra, option] }] });
  const result = await session.preview(topic.id, task);
  expect(result.notices.join("")).toContain(stale);
  expect(result.notices.join("")).not.toContain(discarded);
  expect(JSON.stringify(result.materials)).not.toContain(discarded);
  expect(JSON.stringify(result.materials)).toContain(action);
});

it("未选场景引号中的短词撞上幕后信息时保住另一个方向，作者指令和原话仍严格查验", async () => {
  const { session, topic, task, author, reply } = setup();
  const options = [
    { id: "a1", title: "提前放行", consequence: "仓管员必须自付罚款。", secret: "账单已由仓管员私下改过。",
      clue: "铁门边有一排摞好的凳子。", scenes: ["她把凳子往外搬。"], sceneSources: [[]] },
    { id: "b2", title: "被拒的客人", consequence: "被拒签的人会失去入场资格。", secret: "拦人的是失踪的副手。",
      clue: "回执上只有半枚章。", scenes: ["她指着单子上的“拒签”。", "她拉住门把手。"], sceneSources: [[], []] },
  ];
  const message = { ...reply, options };
  session.store.updateTopic({ ...topic, messages: [author, message], decisions: [], selectedDecisions: [] });
  const ask: StudioTaskInput = { ...task, intent: "discuss", decisions: [], messageId: reply.id,
    restricted: true, allowDraft: true, instruction: "按第一条写，不要提前揭底。" };
  const preview = await session.preview(topic.id, ask);
  expect(preview.blocked).toBe(false);
  const text = preview.materials.find((item) => item.key.startsWith("message:"))!.text;
  expect(text).toContain("1. 当前可见线索：铁门边有一排摞好的凳子。");
  expect(text).toContain("2. 当前可见线索：回执上只有半枚章。");
  expect(text).toContain("她拉住门把手。");
  expect(text).not.toMatch(/拒签|失踪|副手|仓管员/u);
  expect(preview.notices.join("")).toContain("留在本机");
  for (const instruction of ["原话用“拒签”。", options[0]!.secret]) {
    expect((await session.preview(topic.id, { ...ask, instruction })).blocked).toBe(true);
  }
});

it("继续时保住现场人物和交易，动作后的私念、别人的独听和移除的句子不跟来", async () => {
  const sign = "我揭下柜门上贴的“刻章”。";
  const arrival = "姐姐敲了两下柜台，摊开一张取件单。";
  const speech = "她把收据压在桌上：“我来取印章。”";
  const pickup = "商人交来订金，说三点来取货。";
  const receipt = "我收进匣子，在单上写了个“收”，把单子和那张“出货”一起夹进簿子。";
  const hidden = "她把收据压在桌上，暗想印章藏在隔壁。只有姑姑听见屋顶的脚步声。";
  const other = "她私下把纸塞进柜门：“把印章藏起来。”";
  const filler = Array.from({ length: 18 }, (_, i) => `门外响了${i + 1}下。`).join("");
  const { session, task, topic } = setup(pickup + sign + arrival + speech + receipt + hidden + other + filler);
  const next: StudioTaskInput = { ...task, continuation: true, decisions: [] };
  const preview = await session.preview(topic.id, next);
  const lines = preview.materials.map((item) => item.text);
  expect(lines).toEqual(expect.arrayContaining([pickup, sign, arrival, speech, receipt, handover]));
  expect(lines.join("")).not.toMatch(/藏在隔壁|脚步声|把印章藏起来|八分钟|六分钟/u);
  const job = preview.materials.find((item) => item.text === speech)!;
  expect(job.source?.fileHashHex).toBe(next.target?.kind === "append" ? next.target.previous?.fileHashHex : undefined);
  const reduced = await session.preview(topic.id, { ...next, omitted: [job.key] });
  expect(reduced.materials.map((item) => item.text)).not.toContain(speech);
  expect(reduced.materials.at(-1)?.text).toBe(handover);
});

it("冷开从已采纳稿的初次指令找人称，尊重更正、撤回与本次明确要求", async () => {
  const { session, open, topic, task, target, author, reply } = setup();
  const source = { role: "author" as const, id: "original", target, options: [], text: "第三人称有限视角，写整章。密信藏在梁上。" };
  const draft: StudioCandidate = { ref: { id: "chosen", version: 1 }, target, title: "交班", text: handover, scene: {},
    decisions: task.decisions, runId: "initial", parents: [], at: 0, replacement: null, premises: [] };
  const adopted = { ...draft, ref: { id: draft.ref.id, version: 3 }, parents: [draft.ref], runId: "local" };
  const run: StudioRun = { id: "initial", task: { ...task, id: source.id, instruction: source.text, topicId: topic.id },
    state: "completed", phase: "finished", materials: [], result: draft.ref, at: 0, message: null, usage: null, preview: "", opinionIds: [] };
  const other = { ...source, id: "different", text: "用哥哥的第一人称。" };
  const revision = { ...source, id: "revision", text: "以母亲的第一人称。只改对白。" };
  const preview = async (premiseEdit?: string | null, instruction = "继续") => {
    session.store.updateTopic({ ...topic, candidates: [draft, adopted], messages: [author, reply, { ...source, premiseEdit }, revision, other],
      runs: [{ ...run, id: "other", task: { ...run.task, id: other.id }, result: { id: "other", version: 1 } }, run,
        { ...run, id: "local", task: { ...run.task, id: revision.id, intent: "revise" }, result: adopted.ref }],
      adoptions: [{ candidate: adopted.ref, chapterId: "c1", editSessionId: "editor", saveId: "save",
        editSeq: 1, at: 1, fileHashHex: target.previous.fileHashHex }] });
    const result = await open().preview(topic.id, { ...task, continuation: true, instruction, decisions: [] });
    const wire = result.materials.map((entry) => entry.text).join("\n");
    expect(wire).not.toMatch(/密信|写整章|哥哥|母亲|只改对白/u);
    return wire;
  };
  expect(await preview()).toContain("第三人称有限视角");
  const changed = await preview("用妹妹的第一人称。");
  expect(changed).toContain("用妹妹的第一人称");
  expect(changed).not.toContain("第三人称");
  for (const patch of [null, "直接写。", "第一人称，第三人称。"]) expect(await preview(patch)).not.toContain("人称");
  expect(await preview(undefined, "换第一人称继续")).not.toContain("第三人称");
});

it("接续时保留对话中的承诺和交易结果，不能从独白中截出动作", async () => {
  const hidden = "她暗想：“肯定没错。叔叔把木牌递给了船夫。谁也不会追来。”";
  const publicLine = "“船钱还你。我不乘这条船了。”";
  const give = "我抽出两张钞票递给他。";
  const leave = "他数完钱，拿上竹篙，走了。";
  const middle = "姐姐把船票放在台面上：“我来换票。”";
  const padding = Array.from({ length: 20 }, (_, i) => `船舷有第${i}道裂痕。`).join("");
  const { session, task, topic } = setup(hidden + padding + middle + padding.replaceAll("船舷", "围栏") + publicLine + give + leave);
  const preview = await session.preview(topic.id, { ...task, continuation: true, decisions: [] });
  const lines = preview.materials.map((m) => m.text);
  expect.soft(lines.join("")).not.toContain("木牌");
  expect(lines).toEqual(expect.arrayContaining([publicLine, middle, give, leave, handover]));
  for (const item of preview.materials.filter((m) => m.source)) expect(item.source!.quote).toBe(item.text);
});

it("无字面交集的改述按来源撤下，同一前提未改部分和独立动作仍有效", () => {
  const { reply, option, premise } = setup();
  const minor = "妹妹掀开摊布。";
  const reworded = "姐姐递来迟了整节短课的表。";
  const scene = { ...option, scenes: [reworded, minor, action], sceneSources: [["八分钟"], ["修表摊"], []] };
  const moved = arrangeScenes(scene, [minor, action, reworded]);
  expect(moved.sceneSources).toEqual([["修表摊"], [], ["八分钟"]]);
  const before = [{ ...reply, options: [moved] }];
  expect(sceneFilter(before, [premise], new Set())).toEqual(new Set());
  expect(sceneFilter(before, [{ ...premise, text: six }], new Set())).toEqual(new Set([reworded]));
  expect(sceneFilter(before, [], new Set())).toEqual(new Set([minor, reworded]));
  expect(sceneFilter(before, [{ ...premise, messageId: "other" }], new Set())).toEqual(new Set([minor, reworded]));
});

it("缺依赖时还有可用前提，不能用过期安排替作者写或拦下整本书", async () => {
  const { session, topic, task, option, reply, author } = setup();
  const old = { ...option, scenes: [stale] };
  session.store.updateTopic({ ...topic, messages: [author, { ...reply, options: [old] }],
    decisions: topic.decisions.map((item) => ({ ...item, option: old })) });
  const result = await session.preview(topic.id, task);
  expect(result.blocked).toBe(false);
  expect(result.notices.join("")).toContain(stale);
  expect(JSON.stringify(result.materials)).not.toContain(stale);
  expect(JSON.stringify(result.materials)).toContain("六分钟");
});

it("本机备注独存，不授予要求、必留句或跨主题的出站资格", async () => {
  const { session, topic, task, open, target } = setup();
  const noted = session.editTopic({ kind: "privateNote", topicId: topic.id, expectedRevision: topic.revision, text: secret });
  const current = open();
  expect(current.readTopic(topic.id).privateNote).toBe(secret);
  const local = await current.preview(null, { ...task, expectedRevision: 0, decisions: [], instruction: "请写父亲就在对街。" });
  expect(local.blocked).toBe(true);
  const next = session.editTopic({ kind: "setBrief", topicId: topic.id, expectedRevision: noted.revision, target, brief: { ...brief, keep: "父亲就在对街" } });
  const preview = await session.preview(topic.id, { ...task, expectedRevision: next.revision });
  expect(preview.blocked).toBe(true);
  expect(JSON.stringify(preview)).not.toMatch(/父亲|对街/u);
  expect(next.runs).toEqual([]);
});

it("换时点重算待铺垫线，保留正式出处、只从允许的原句接", async () => {
  const { session, topic, task, target } = setup();
  const next: StudioTaskInput = { ...task, decisions: [], continuation: true };
  const preview = await session.preview(topic.id, next);
  expect(preview.openThreads).toEqual(["台阶上的灰印。"]);
  expect(JSON.stringify(preview.materials)).not.toMatch(/灰印|背影|还价/u);
  const entry = preview.materials.find((m) => m.text === handover)!;
  expect(entry).toMatchObject({ handoff: "tail", source: { chapter: "c1", fileHashHex: target.previous.fileHashHex, quote: handover } });
  const picked = { ...next, pickup: entry.key };
  const result = await session.preview(topic.id, picked);
  expect(result.materials[0]?.text).toBe(handover);
  await expect(session.preview(topic.id, { ...picked, omitted: [entry.key] })).rejects.toThrow("接续原句");
  const past = await session.preview(topic.id, { ...next, scene: { worldAsOf: { chapter: "c1", after: anchor } } });
  expect(past.openThreads).toEqual(["昨晚的背影。"]);
  expect(past.materials.some((m) => m.text === handover)).toBe(false);
  expect((await session.preview(topic.id, { ...picked, scene: { worldAsOf: { chapter: "c1", after: anchor } } })).blocked).toBe(true);
});

it("试写只接受两篇不同的样段，正文、盲读与普通讨论不要求此结构", () => {
  expect(readDiscussion(JSON.stringify({ samples }), [], false, true)).toMatchObject({ samples, options: [], choice: null });
  const punctuation = { ...samples[1], text: samples[0]!.text.replaceAll("。", "！ ") };
  for (const bad of [samples.slice(0, 1), [samples[0], samples[0]], [samples[0], punctuation], [samples[0], { ...samples[1], text: "梗概" }]]) {
    expect(() => readDiscussion(JSON.stringify({ samples: bad }), [], false, true)).toThrow();
  }
  expect(() => readDiscussion(JSON.stringify({ reply: "答", options: [{ title: "换", consequence: "走", scenes: [action], sceneSources: [] }] }), [])).toThrow("数量不一致");
  for (const intent of ["draft", "review", "revise", "discuss"] as const) expect(taskInstructions(intent, false)).not.toContain('"samples"');
  expect(taskInstructions("discuss", false, undefined, false, true)).toContain('"samples"');
});

it("按当前左右位置提取反馈，只接受显式保留的原句", () => {
  expect(voiceFeedback("用第二版。" + feedback + "保留‘" + keep + "’")).toEqual({ preference: feedback, side: 1, keep });
  expect(voiceFeedback("用 A 版。只写动作。")).toEqual({ side: 0, preference: "只写动作。" });
  expect(voiceFeedback("选B。保留「" + keep + "」")).toEqual({ preference: "", side: 1, keep });
  expect(voiceFeedback("她拿起第二版。").side).toBeUndefined();
  expect(quotedLine("不要保留“旧句”")).toBeUndefined();
  expect(quotedLine("把“保留”改成“算了”")).toBeUndefined();
  expect(quotedLine("请保留“她说‘好’。”")?.keep).toBe("她说‘好’。");
  const text = keep + anchor + keep;
  for (const pos of [0, keep.length + anchor.length]) {
    expect(() => checkLock(keep, text, exactSpan(text, pos, pos + keep.length - 1))).toThrow(keep);
  }
  expect(() => checkLock(keep, text, exactSpan(text, keep.length, keep.length + anchor.length))).not.toThrow();
  expect(() => checkLock(keep, keep.slice(0, -1))).toThrow("未保留");
});

it("试写绑定同章、前章版本、方向和来源运行，换章或失败运行不能借用", () => {
  const { topic, reply, task, target } = setup();
  const source = { ...reply, samples, replyTo: "trial" };
  const trial: StudioRun = { id: "last", task: { ...task, id: "trial", topicId: topic.id, intent: "discuss", audition: true },
    state: "completed", phase: "finished", materials: [], result: null, at: 0, message: null, usage: null, preview: "", opinionIds: [] };
  const stored = { ...topic, messages: [source], runs: [trial] };
  const choice = { messageId: source.id, index: 0 as const };
  expect(sampleFor(stored, choice, target, task.decisions)?.selected).toBe(samples[0]);
  for (const changed of [{ ...target, volumeId: "later" }, { ...target, previous: { ...target.previous, fileHashHex: "a".repeat(64) } }]) {
    expect(() => sampleFor(stored, choice, changed, task.decisions)).toThrow("另一章");
  }
  expect(() => sampleFor(stored, choice, target, [])).toThrow("另一版决定");
  expect(() => sampleFor({ ...stored, messages: [{ ...source, premises: undefined }] }, choice, target, task.decisions)).toThrow("重新试写");
  expect(() => sampleFor({ ...stored, runs: [{ ...trial, state: "cancelled" }] }, choice, target, task.decisions)).toThrow("重新试写");
});

it("意见可缩小到四字；相同原句在别处、别版或重新报坐标不能借用", async () => {
  const { session, topic, task, target } = setup();
  const text = "我说。" + keep + "她说。" + keep;
  const candidate: StudioCandidate = { target, title: "打烊", text, at: 0, replacement: null, ref: { id: "c", version: 1 },
    decisions: task.decisions, parents: [], runId: "draft", scene: {} };
  const second = { ...candidate, ref: { id: "c", version: 2 } };
  const run: StudioRun = { id: "draft", task: { ...task, id: "one", topicId: topic.id }, state: "completed", phase: "finished",
    materials: [], result: candidate.ref, at: 0, message: null, usage: null, preview: "", opinionIds: [] };
  const from = text.indexOf(keep);
  const span = exactSpan(text, from, from + keep.length);
  session.store.updateTopic({ ...topic, candidates: [candidate, second], runs: [run],
    opinions: [{ id: "o", span, text: "说慢些。", target, candidate: candidate.ref, kind: "blind", evidence: null }] });
  const revise = { ...task, intent: "revise" as const, opinionId: "o", candidate: candidate.ref, span: exactSpan(text, from, from + 4) };
  expect((await session.preview(topic.id, revise)).materials.find((item) => item.key.startsWith("target-text"))?.text).toBe(keep.slice(0, 4));
  const other = text.lastIndexOf(keep);
  await expect(session.preview(topic.id, { ...revise, span: exactSpan(text, other, other + 4) })).rejects.toThrow("原句");
  await expect(session.preview(topic.id, { ...revise, candidate: second.ref })).rejects.toThrow("其他稿版");
  await expect(session.preview(topic.id, { ...revise, span: { ...revise.span, quote: "虚构原文" } })).rejects.toThrow("圈选");
});

it("正式章的约定也保护原句，明确解除后才允许返修相交选区", async () => {
  const { session, topic, target, task } = setup();
  const chapter = { kind: "chapter" as const, ...target.previous, editSessionId: "editor", editSeq: 0, span: null };
  const update = { kind: "setBrief" as const, topicId: topic.id, target: chapter, expectedRevision: topic.revision };
  const locked = session.editTopic({ ...update, brief: { ...brief, keep: handover } });
  const span = exactSpan(anchor + handover, anchor.length, anchor.length + handover.length - 1);
  const revise = { ...task, intent: "revise" as const, target: { ...chapter, span }, decisions: [], expectedRevision: locked.revision };
  await expect(session.preview(topic.id, revise)).rejects.toThrow(handover);
  const released = session.editTopic({ ...update, expectedRevision: locked.revision, brief });
  const preview = await session.preview(topic.id, { ...revise, expectedRevision: released.revision });
  expect(preview.blocked).toBe(false);
  expect(preview.materials.find((item) => item.key.startsWith("target-text"))?.text).toBe(handover.slice(0, -1));
});

it("旧账本可直接打开，新字段损坏或跨意图提交时拒绝且原件不改", () => {
  const { file, topic, open, task } = setup();
  expect(open().readTopic(topic.id)).toEqual(topic);
  const original = JSON.parse(fs.readFileSync(file, "utf8"));
  for (const patch of [{ briefs: [{}] }, { privateNote: 0 }, { messages: [{ ...topic.messages[1], samples: [samples[0]] }] },
    { candidates: [{ keep: "" }] }, { candidates: [{ keep, text: keep.slice(0, -1) }] }]) {
    const bytes = JSON.stringify({ ...original, topics: [{ ...original.topics[0], ...patch }] });
    fs.writeFileSync(file, bytes);
    expect(() => open().readTopic(topic.id)).toThrow();
    expect(fs.readFileSync(file, "utf8")).toBe(bytes);
  }
  for (const patch of [{ audition: true }, { continuation: true }, { pickup: "secret" }, { intent: "discuss", audition: true, allowDraft: true }]) {
    expect(() => studioCommand("run", { topicId: topic.id, task: { ...task, ...patch } })).toThrow();
  }
});
