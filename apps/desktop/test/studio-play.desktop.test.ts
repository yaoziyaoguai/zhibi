import fs from "node:fs";
import path from "node:path";
import { expect, it } from "vitest";
import type { DesktopHarness } from "./support/desktop-harness.js";
import { chord, clickWindow, focusWritingWindow, insertText, openBook, requestOpenBook, waitBody, waitForEditorFrames } from "./support/m12-window.js";
import { archiveStudio, authorFiles, chapter, configureProfiles, editCandidate, exists, instruct, nextWire, respond, savedChapter,
  screenshot, selectFormal, selectOption, studioSample, studioWindow, submit, topics, viewports, waitCandidate, wires, writeChapters,
  writeEvidence, type StudioSession, type Wire } from "./support/m15-window.js";

const idea = "一座旧戏园马上拆迁，母女各有一桩未了的心愿。";
const prior = "阿绣把旧戏单递给了妹妹。";
const privateLine = "她心里清楚，戏园早就卖给了亲戚。";
const example = "门外响起一声锣。";
const base = "戏台前堆满了木箱。";
const style = "短句收束，不直接写情绪。";
const before = "母亲拆下戏台";
const after = "母亲留住戏台";
const other = { name: "归乡", relation: "继妹与长姐", choice: "妹妹归还戏单", consequence: "姐妹重逢" };
const plot = { title: "散场", lines: [{ name: "拆迁", relation: "母亲与女儿", choice: before, consequence: "搬迁队停了工" }, other],
  meeting: "散场后在戏台上相遇", seed: "匣子里少了两张票", scenes: ["门外落雨", "锣声停了"] };
const line = "“别再等我了。”";
const manual = "“别等我，爸还在楼下。”";
const alternatives = ["“爸在楼下呢，你先走。”", "“爸在楼下呢。”她抹去脸上冰凉的水。", "她擦掉脸上的水。", "她拿起手绢。擦了一下。"];
const body = (choice: string, scenes: readonly string[]) => ["戏台空了。", ...scenes.map((item) => item + "。"),
  ...Array.from({ length: 16 }, (_, i) => `第${i + 1}排椅脚下，散落的戏单翻了个面。`), `${choice}。${other.choice}。`, line, "乐池里只剩一个空匣子。"].join("\n");

function requestText(wire: Wire, role: string) {
  const entries = wire.messages.filter((item) => item.role === role);
  if (entries.length !== 1 || typeof entries[0]!.content !== "string") throw new Error(`缺少唯一的 ${role}`);
  return entries[0]!.content;
}

function playReply(wire: Wire) {
  const system = requestText(wire, "system");
  const user = requestText(wire, "user");
  expect(wire.body).not.toContain(privateLine);
  expect(wire.body).not.toMatch(/科技推演|悬疑线索|角色认知|社会演化|projections|insights/u);
  expect(user).toContain(idea);
  if (system.includes("多线卷纲")) {
    expect(system).toContain("chapters");
    return { text: JSON.stringify({ reply: "分成两个晚上。", outline: "母女在最后一场戏里重逢，姐妹在散场后道别。",
      chapters: [plot, { ...plot, title: "清晨", meeting: "在车站交换旧地址", seed: "新的电话号码", scenes: ["清点戏服", "姐妹赶车"] }] }) };
  }
  const choice = [before, after].filter((item) => user.includes(item));
  expect(choice).toHaveLength(1);
  for (const part of [other.choice, other.consequence, other.relation, plot.meeting, plot.seed, ...plot.scenes]) expect(user).toContain(part);
  expect(user).not.toContain("姐妹赶车");
  if (system.includes("[[章末]]")) {
    expect(user).toContain(base);
    expect(user).not.toContain(style);
    const scenes = [...plot.scenes].sort((a, b) => user.indexOf(a) - user.indexOf(b));
    return { text: chapter("散场", body(choice[0]!, scenes)) };
  }
  expect(system).toContain("选区替换文字");
  const methods = ["对白精修", "五感扩写", "去套话", "个人文风"];
  const method = methods.findIndex((value) => system.includes(value));
  expect(method).toBeGreaterThanOrEqual(0);
  const source = method === 0 ? manual : alternatives[method - 1]!;
  expect(user).toContain(`【任务原文】\n${source}`);
  if (method === 3) {
    expect(user).toContain(style);
    expect(user).toContain(`【文风例句】\n${example}`);
  } else expect(user).not.toContain(style);
  return { text: alternatives[method]! };
}

async function configure(app: DesktopHarness) {
  await clickWindow(app, "studio-submit");
  await configureProfiles(app);
  await selectOption(app, "studio-profile", "compatible-1");
}

async function field(app: DesktopHarness, testId: string, value: string, index = 0) {
  await clickWindow(app, testId, index);
  await app.evalJs(`document.querySelectorAll('[data-testid="${testId}"]')[${index}].select()`);
  await insertText(app, value);
  expect(await app.evalJs(`document.querySelectorAll('[data-testid="${testId}"]')[${index}].value`)).toBe(value);
}

async function order(session: StudioSession, revised: boolean) {
  const { app } = session;
  if (revised) {
    await field(app, "matrix-choice", after);
    await clickWindow(app, "matrix-up", 1);
  }
  await clickWindow(app, "matrix-use");
  await app.waitFor(async () => (await app.getTextByTestId("studio-feedback"))?.includes("戏台"), "场景安排固定到指定目标");
  await clickWindow(app, "studio-open-draft");
  await instruct(app, "只写选定的这一章。");
  const draft = await submit(session);
  expect(draft.body).not.toContain(revised ? before : after);
  respond(session, playReply);
  const expected = body(revised ? after : before, revised ? [...plot.scenes].reverse() : plot.scenes);
  const ref = await waitCandidate(app, expected);
  const topic = topics(session)[0]!;
  expect(topic.candidates.at(-1)).toMatchObject({ ref, text: expected, target: { chapterId: "theatre" }, decisions: topic.selectedDecisions });
  expect(topic.decisions.at(-1)!.option.plot!.lines[1]).toEqual(other);
  return expected;
}

async function pinAndPolish(session: StudioSession, draft: string) {
  const { app } = session;
  const written = draft.replace(line, manual);
  const edited = await editCandidate(app, draft, line, manual);
  const first = written.indexOf(manual);
  const selection = `(() => {const el=document.querySelector('[data-testid="studio-candidate-editor"]');
    return { active: el===document.activeElement, from: el.selectionStart, to: el.selectionEnd, top: el.scrollTop };})()`;
  await focusWritingWindow(app);
  await app.evalJs(`(() => { const el=document.querySelector('[data-testid="studio-candidate-editor"]');
    el.focus(); el.setSelectionRange(${first},${first + manual.length}); el.scrollTop=el.scrollHeight;
  })()`);
  await waitForEditorFrames(app);
  const bookmark = await app.evalJs<{ top: number }>(selection);
  expect(await app.getTextByTestId("studio-revise")).toContain(`已选 ${Array.from(manual).length} 字符`);
  expect(await app.getTextByTestId("studio-count")).toContain(String(Array.from(written.replace(/\s/gu, "")).length));
  await screenshot(app, "选中原句后返修");
  expect(bookmark.top).toBeGreaterThan(0);
  const count = wires(app).length;
  await clickWindow(app, "studio-reference");
  await app.waitFor(async () => (await app.getTextByTestId("studio-pinned-text"))?.includes(prior), "固定另一章的本机正文");
  await screenshot(app, "分屏与候选手改");
  await selectOption(app, "studio-pin-chapter", "sample");
  await app.waitFor(async () => await app.getTextByTestId("studio-pinned-text") === example, "换参考章");
  await clickWindow(app, "studio-hide-panel");
  await app.waitFor(() => app.evalJs<boolean>(`document.activeElement.dataset.testid==='studio-candidate-editor'`), "回到阅读位置");
  expect(await app.evalJs(selection)).toEqual(bookmark);
  expect(await waitCandidate(app, written)).toEqual(edited);
  expect(wires(app)).toHaveLength(count);
  await clickWindow(app, "studio-revise");
  let current = edited;
  for (const [i, method] of ["dialogue", "senses", "plain", "style"].entries()) {
    if (i !== 0) await clickWindow(app, "studio-refine-again");
    await selectOption(app, "studio-polish", method);
    if (method === "style") {
      await selectOption(app, "studio-style", "s_plain");
      await clickWindow(app, "studio-hide-panel");
    }
    await submit(session);
    respond(session, playReply);
    const ref = await waitCandidate(app, written.replace(manual, alternatives[i]!));
    expect(topics(session)[0]!.candidates.at(-1)!.parents).toEqual([current]);
    current = ref;
    expect(await app.getTextByTestId("studio-diff")).toContain(alternatives[i]);
    if (i === 1) {
      await clickWindow(app, "studio-discard-revision");
      await waitCandidate(app, written.replace(manual, alternatives[0]!));
      await clickWindow(app, "studio-version", topics(session)[0]!.candidates.length - 1);
      expect(await waitCandidate(app, written.replace(manual, alternatives[1]!))).toEqual(ref);
    }
  }
  await screenshot(app, "按样章精修局部");
  await clickWindow(app, "studio-adopt");
  const receipt = await savedChapter(session, written.replace(manual, alternatives[3]!), "散场-精修", current);
  const end = "乐池里只剩一个空匣子。";
  const formalPosition = `(() => ({ quote: getSelection().toString(), focus: document.activeElement.matches('.cm-content'),
    top: document.querySelector('.formal-stage').scrollTop }))()`;
  // 端口回执早于工作台收起。只在 CM6 重新可见、已按采纳范围完成定位后滚动。
  await app.waitFor(() => app.evalJs<boolean>(`(() => {
    const stage = document.querySelector('.formal-stage');
    return !!document.querySelector('[data-testid="studio-adopted"]') && !stage.hidden && stage.clientHeight > 0 && stage.scrollHeight > stage.clientHeight;
  })()`), "实际采纳后回到可滚动的正式正文");
  // 先让 CM6 获得焦点，否则上一事务的整章选区会在聚焦时把刚滚到章尾的视口拉回开头。
  await app.evalJs(`document.querySelector('[data-testid="chapter-body"] .cm-content').focus()`);
  await selectFormal(app, end);
  await waitForEditorFrames(app);
  await app.evalJs(`getSelection().getRangeAt(0).startContainer.parentElement.scrollIntoView({block:'end'})`);
  await screenshot(app, "正式稿参考前章尾");
  writeEvidence(session.phaseDir, "tail-position.json", await app.evalJs(`(() => {
    const range = getSelection().getRangeAt(0);
    return {selected: getSelection().toString(), rect:range.getBoundingClientRect().toJSON(), view:innerHeight,
      geometry:['.formal-stage','.cm-scroller','.cm-content','.cm-line:last-child','.workspace-center','.zstudio-launcher'].map(sel=>{
        const el=document.querySelector(sel); return {sel,top:el.scrollTop,height:el.scrollHeight,client:el.clientHeight,rect:el.getBoundingClientRect().toJSON()};
      })};
  })()`));
  await app.waitFor(() => app.evalJs<boolean>(`(() => {
    const box=getSelection().getRangeAt(0).getBoundingClientRect(), stage=document.querySelector('.formal-stage');
    return stage.scrollTop>0 && box.top>=stage.getBoundingClientRect().top && box.bottom<=innerHeight;
  })()`), "章尾选区在视口内");
  const atTail = await app.evalJs<{ top: number; focus: boolean; quote: string }>(formalPosition);
  expect(atTail).toMatchObject({ quote: end, focus: true });
  expect(atTail.top).toBeGreaterThan(0);
  const beforePin = wires(app).length;
  await clickWindow(app, "studio-reference");
  await selectOption(app, "studio-pin-chapter", "prev");
  await app.waitFor(async () => await app.getTextByTestId("studio-pinned-text") === prior + privateLine, "CM6 旁只读另一章");
  expect(await app.evalJs(`(() => {
    const a = document.querySelector('.formal-stage').getBoundingClientRect();
    const b = document.querySelector('.zstudio-split').getBoundingClientRect();
    return a.width > 300 && b.width > 200 && a.right <= b.left;
  })()`)).toBe(true);
  await screenshot(app, "正式稿章尾分屏");
  await clickWindow(app, "studio-hide-panel");
  await app.waitFor(() => app.evalJs<boolean>(`document.activeElement.matches('.cm-content')`), "收起参考后焦点回到 CM6");
  expect(await app.evalJs(formalPosition)).toEqual(atTail);
  expect(wires(app)).toHaveLength(beforePin);
  await chord(app, "z"); await waitBody(app, base); await chord(app, "s");
  const undo = await savedChapter(session, base, "散场-撤销");
  expect(undo.saveId).not.toBe(receipt.saveId);
  return { bookmark, atTail, edited, current, receipt, undo };
}

const rule = "我家的家规是只有照料过病人的孩子能执礼，血缘不算。";
const question = `${rule}家祭那天，养女能不能替父亲执礼？想两种后果，用她的第一人称写。`;
const options = [
  { title: "叔公当众质疑", consequence: "母亲公开账本。", scenes: ["叔公合上账本"], clue: "墨迹沾在了袖子上。", secret: "账本换过封皮。" },
  { title: "姑姑交出簿子", consequence: "堂兄不辞而别。", scenes: ["姑姑递来药碗"], clue: "药碗底下压着一张收条。", secret: "姑姑是抄写人。" },
];
const error = "我和父亲没有血缘，所以一定不能执礼。";
const revise = "我端过多少回药，簿子上就有多少个我的名字。";
const ritual = `我跨进门，姑姑递来药碗。${options[1]!.clue}\n${error}\n堂兄在我身后咳了一声。`;
const unrelated = "写一章电台主播第一次值夜班的小事。";
const radio = "第一次坐进直播间，我把杯子放到了红灯底下。\n值班员敲敲玻璃：‘你压着开关了。’";
function freeReply(wire: Wire) {
  const system = requestText(wire, "system");
  const user = requestText(wire, "user");
  expect(system).not.toMatch(/insights|projections|科技推演|社会演化|光速/u);
  if (user.includes(unrelated)) {
    expect(wire.body).not.toMatch(/家祭|家规|药碗|照料|执礼|角色认知|悬疑线索|secret|clue/u);
    expect(system).toContain("[[章末]]");
    return { text: chapter("夜班", radio) };
  }
  expect(user).toContain(rule);
  expect(user).toContain("第一人称");
  for (const item of options) expect(wire.body).not.toContain(item.secret);
  const json = (value: unknown) => ({ text: JSON.stringify(value) });
  if (system.includes("悬疑线索")) {
    expect(system).toContain("角色认知"); expect(user).toContain(question);
    return json({ reply: "谁有资格端来第一碗药？", options });
  }
  if (system.includes("角色认知")) {
    expect(user).toContain("她亲眼看到了什么"); expect(system).not.toContain("secret");
    return json({ reply: "她只能确认眼前的收条。", options: [] });
  }
  expect(system).not.toMatch(/assessment|secret|clue/u);
  expect(user).toContain(options[1]!.clue);
  expect(wire.body).not.toContain(options[0]!.clue);
  if (system.includes("[[章末]]")) {
    expect(system).toContain("第一人称"); expect(user).toContain(options[1]!.scenes[0]);
    return { text: chapter("执礼", ritual) };
  }
  if (system.includes("核对连续性")) {
    expect(user).toContain(ritual);
    return json({ opinions: [{ quote: error, comment: "家规只看是否照料，不看血缘。" }] });
  }
  expect(system).toContain("选区替换文字"); expect(user).toContain(`【任务原文】\n${error}`);
  expect(user).toContain("家规只看是否照料");
  return { text: revise };
}

async function disable(app: DesktopHarness) {
  await clickWindow(app, "studio-lenses");
  await clickWindow(app, "studio-lenses-off");
  await clickWindow(app, "studio-hide-panel");
}

async function family(session: StudioSession) {
  const { app } = session;
  await requestOpenBook(app, session.book);
  await clickWindow(app, "studio-open-discuss");
  await instruct(app, question);
  await configure(app);
  await clickWindow(app, "studio-lenses");
  await clickWindow(app, "studio-lenses-off");
  await clickWindow(app, "studio-lens-perspective");
  await clickWindow(app, "studio-lens-mystery");
  await clickWindow(app, "studio-hide-panel");
  await submit(session); respond(session, freeReply);
  await app.waitFor(() => exists(app, "studio-direction"), "虚构家规生成走向");
  await instruct(app, "她亲眼看到了什么？");
  await clickWindow(app, "studio-preview"); await clickWindow(app, "studio-remove-lens-mystery");
  await app.waitFor(() => app.evalJs<boolean>(`document.querySelector('[data-testid=studio-preview-lenses]')?.dataset.lenses==='perspective'`), "仅保留角色认知");
  await clickWindow(app, "studio-confirm-send"); await nextWire(session); respond(session, freeReply);
  await app.waitFor(async () => (await app.getTextByTestId("studio-discussion"))?.includes("眼前的收条"), "按角色认知追问");
  await selectOption(app, "studio-target-mode", "append");
  await clickWindow(app, "studio-direction", 1); await clickWindow(app, "studio-confirm-direction"); await clickWindow(app, "studio-write-direction");
  await instruct(app, "用养女第一人称写这一章。");
  await clickWindow(app, "studio-lenses"); await clickWindow(app, "studio-lenses-off");
  await selectOption(app, "studio-pov", "first_person"); await clickWindow(app, "studio-hide-panel");
  await submit(session); respond(session, freeReply);
  const draft = await waitCandidate(app, ritual);
  await clickWindow(app, "studio-review"); await selectOption(app, "studio-review-mode", "continuity");
  await disable(app); await instruct(app, "按虚构家规核对这章。");
  await submit(session); respond(session, freeReply);
  await clickWindow(app, "studio-opinion-revise"); await disable(app);
  await submit(session); respond(session, freeReply);
  const corrected = await waitCandidate(app, ritual.replace(error, revise));
  expect(topics(session)[0]!.candidates.at(-1)).toMatchObject({ ref: corrected, parents: [draft] });
  await screenshot(app, "家规审稿后只改一句");
  await clickWindow(app, "studio-topics"); await clickWindow(app, "studio-new-topic"); await clickWindow(app, "studio-open-draft");
  await instruct(app, unrelated); await submit(session); respond(session, freeReply); await waitCandidate(app, radio);
  expect(topics(session)).toHaveLength(2);
  await screenshot(app, "同一本书的新主题");
  writeEvidence(session.phaseDir, "open-genre.json", { drafts: topics(session), requests: session.requests });
}

for (const viewport of viewports) {
  it.runIf(process.platform === "darwin")(`大纲矩阵与沉浸精修 · ${viewport.width}×${viewport.height}：改线、编排、指定章节、分屏、个人文风与重开`, async () => {
    const sample = studioSample("m15-matrix", viewport);
    try {
      writeChapters(sample.book, [{ id: "sample", order: 1, title: "旧声", body: example }, { id: "prev", order: 2, title: "戏单", body: prior + privateLine },
        { id: "theatre", order: 3, title: "戏台", body: base }], "戏园散场");
      fs.writeFileSync(path.join(sample.book, "styles.yaml"), `profiles:\n  - id: s_plain\n    name: 简笔\n    directives: [${style}]\n    examples: [{chapter: sample, quote: ${example}}]\n    bannedTerms: []\n`, { flag: "wx" });
      const original = authorFiles(sample.book);
      const pid = await studioWindow(sample, "matrix", async (session) => {
        const { app } = session;
        await openBook(app, sample.book, "theatre");
        await clickWindow(app, "nav-threads");
        await clickWindow(app, "studio-outline-discuss");
        await instruct(app, idea); await configure(app); await submit(session); respond(session, playReply);
        await app.waitFor(() => exists(app, "studio-matrix"), "多线矩阵");
        expect(await app.getTextByTestId("studio-matrix")).toContain("新的电话号码");
        await screenshot(app, "按章节对照两条线");
        await order(session, false);
        await clickWindow(app, "studio-open-discuss");
        const draft = await order(session, true);
        expect(authorFiles(sample.book)).toEqual(original);
        const polished = await pinAndPolish(session, draft);
        expect(authorFiles(sample.book)).toEqual(original);
        writeEvidence(session.phaseDir, "matrix.json", { original, topic: topics(session)[0], polished });
        return app.child.pid;
      });
      await studioWindow(sample, "reopen", async (session) => {
        const { app } = session;
        expect(app.child.pid).not.toBe(pid);
        await openBook(app, sample.book, "theatre");
        await clickWindow(app, "studio-topics"); await clickWindow(app, "studio-topic");
        await app.waitFor(() => exists(app, "studio-version"), "章节候选记录");
        await clickWindow(app, "studio-open-discuss");
        await app.waitFor(() => exists(app, "matrix-version"), "重找多线安排");
        expect(await app.evalJs("document.querySelector('[data-testid=matrix-choice]').value")).toBe(after);
        await selectOption(app, "matrix-version", "0");
        expect(await app.evalJs("document.querySelector('[data-testid=matrix-choice]').value")).toBe(before);
        await field(app, "matrix-choice", "母亲请来木匠");
        await clickWindow(app, "matrix-use");
        await app.waitFor(() => topics(session)[0]!.decisions.length === 3, "冷开编辑为第三版");
        expect(topics(session)[0]!.decisions.map((item) => item.option.plot!.lines[1])).toEqual([other, other, other]);
        expect(authorFiles(sample.book)).toEqual(original); expect(wires(app)).toHaveLength(0);
        await screenshot(app, "重开后保存第三版");
      });
      archiveStudio(sample);
    } finally { fs.rmSync(sample.scratch, { recursive: true }); }
  }, 110_000);

  it.runIf(process.platform === "darwin")(`开放题材 · ${viewport.width}×${viewport.height}：虚构家规、组合与关闭、审稿返修、同书换主题`, async () => {
    const sample = studioSample("m15-free", viewport);
    try {
      writeChapters(sample.book, [], "家祭与夜班");
      const original = authorFiles(sample.book);
      await studioWindow(sample, "family", family);
      expect(authorFiles(sample.book)).toEqual(original);
      archiveStudio(sample);
    } finally { fs.rmSync(sample.scratch, { recursive: true }); }
  }, 80_000);
}
