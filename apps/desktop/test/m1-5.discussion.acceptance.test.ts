import fs from "node:fs";
import { expect, it } from "vitest";
import type { CandidateRef, DecisionRef } from "../src/shared/studio-contract.js";
import type { DesktopHarness } from "./support/desktop-harness.js";
import { chord, clickWindow, insertText, openBook, openChapter, waitBody, waitForEditorFrames } from "./support/m12-window.js";
import { waitIndexDisplay } from "./support/m13-window.js";
import { adoptNew, archiveStudio, authorFiles, configureProfiles, editCandidate, exists, instruct, nextWire, release, respond, savedChapter,
  responseFor, screenshot, selectFormal, selectOption, studioSample, studioWindow, submit, topics, viewports, waitCandidate, wires,
  writeChapters, writeEvidence, type StudioSession } from "./support/m15-window.js";
import { aDialogue, alternatives, answer, ash, bDialogue, bEdited, bEnding, branch, choose, clapper, combined, comment,
  conflict, contradiction, critique, dark, darkA, departed, evidence, fade, ferryReply, followUp, hiddenA, mergeText,
  message, move, newFish, oldFish, opening, privateThought, prompt, question, reordered, replot, variant } from "./support/m15-ferry.js";

const draft42 = `${evidence}\n雪水从桨叶滴进门缝。`;
const draft43 = "纸窗上落了一层霜。\n旧稿留着一句没写完的对白。\n“茶还热着。”\n船夫踩上石阶。";
const priorEdit = draft43.replace("纸窗", "东窗");
const versionA = [opening, "渡口的雪铺了一尺深。屋里只有一盏油灯，烛心在灯罩里打了一个结。", aDialogue,
  "陆沉把铜鱼藏进靴筒里。老崔抬起袖子，灯灭了。", "黑暗里他摸索着茶碗，想起进门前还靠在墙上的那柄桨。",
  "他没有听见解缆声。雪已经把那条船和岸缝在了一起。"].join("\n");
const versionB = [opening, "陆沉站在门口。灯芯爆了一声，老崔抬了抬眼，没有喊他。", bDialogue, critique,
  contradiction, "碗碎在陆沉脚边，溅起一小蓬茶叶。", oldFish, dark,
  clapper, "他仍拿不准方才那句话是说给谁听的。茶寮外河面一片漆黑，水上没有桨声。", bEnding, ""].join("\n");
const merged = versionB.replace(bDialogue, aDialogue);
const reversed = versionA.replace(aDialogue, bDialogue);
const versionB2 = versionB.replace(bDialogue, bEdited);
const versionB3 = versionB2.replace("勃然大怒", "抿了抿嘴");

it("渡口受控回答反例：拒绝旧三份同名材料与写错标签，交换候选后成文也交换来源", () => {
  const pair = (a: string, b: string) => `【正式基稿】\n${priorEdit}\n\n【候选 A】\n${a}\n\n【候选 B】\n${b}`;
  const ready = pair(versionA, versionB);
  expect(() => mergeText(ready.replaceAll(/【[^】]+】/gu, "【任务原文】"))).toThrow("候选 A 应有唯一来源");
  expect(() => mergeText(ready.replace("【候选 B】", "【候选 A】"))).toThrow("候选 A 应有唯一来源");
  expect(mergeText(ready)).toBe(merged);
  expect(mergeText(pair(versionB, versionA))).toBe(reversed);
  expect(reversed).not.toBe(merged);
});

it("渡口受控回答反例：同一轮更换场景顺序改变正文，缺少提问或方向就拒答", () => {
  const act = alternatives[1];
  const body = (order: readonly string[]) => JSON.stringify({ messages: [
    { role: "system", content: "直接写出完整可读的章节。" },
    { role: "user", content: `【本次要求】\n${branch}\n\n【作者前提】\n${question}\n\n【所选方向】\n${act.title}\n${act.consequence}\n${order.join("\n")}\n\n【现场原句】\n${evidence}` },
  ] });
  const reply = (request: string) => responseFor(3, request, ferryReply).reply;
  expect(reply(body(reordered))).toMatchObject({ text: expect.stringContaining(`${hiddenA}\n${darkA}`) });
  expect(reply(body(act.scenes))).toMatchObject({ text: expect.stringContaining(`${darkA}\n${hiddenA}`) });
  expect(() => reply(body(reordered).replace(question, ""))).toThrow("渡口：未收到作者问题");
  expect(() => reply(body(reordered).replace(act.consequence, ""))).toThrow("渡口：走向或人物后果丢失");
});

async function pickVersion(app: DesktopHarness, ref: CandidateRef, text: string) {
  const index = await app.evalJs<number>(`[...document.querySelectorAll('[data-testid="studio-version"]')]
    .findIndex(btn => btn.dataset.candidateId === ${JSON.stringify(ref.id)} && Number(btn.dataset.version) === ${ref.version})`);
  expect(index).toBeGreaterThanOrEqual(0);
  await clickWindow(app, "studio-version", index);
  expect(await waitCandidate(app, text)).toEqual(ref);
}

async function readEnd(app: DesktopHarness) {
  const reader = await app.evalJs<{ reached: boolean; visibleHeight: number; scrollTop: number }>(`(() => {
    const editor = document.querySelector('[data-testid="studio-candidate-editor"]');
    editor.scrollTop = editor.scrollHeight;
    const rect = editor.getBoundingClientRect();
    return { reached: Math.abs(editor.scrollHeight - editor.clientHeight - editor.scrollTop) <= 1,
      visibleHeight: Math.min(innerHeight, rect.bottom) - Math.max(0, rect.top), scrollTop: editor.scrollTop };
  })()`);
  expect(reader.reached).toBe(true);
  expect(reader.visibleHeight).toBeGreaterThan(24);
  return reader.scrollTop;
}

async function selectText(app: DesktopHarness, body: string, quote: string) {
  const start = body.indexOf(quote);
  expect(start).toBeGreaterThanOrEqual(0);
  await app.evalJs(`(() => {
    const editor = document.querySelector('[data-testid="studio-candidate-editor"]');
    editor.focus(); editor.setSelectionRange(${start}, ${start + quote.length});
  })()`);
  await waitForEditorFrames(app);
  await clickWindow(app, "studio-revise");
  expect(await app.getTextByTestId("studio-selected-span")).toBe(quote);
  return start;
}

async function checkVersion(session: StudioSession, ref: DecisionRef, useCurrent = false) {
  const { app } = session;
  if (useCurrent) await clickWindow(app, "studio-use-current");
  const direction = topics(session)[0]!.decisions.find(({ ref: item }) => item.id === ref.id && item.version === ref.version)!;
  await clickWindow(app, "studio-preview");
  await app.waitFor(() => exists(app, "studio-confirm-send"), "核对候选来源");
  const preview = await app.evalJs<Array<{ key: string; body: string }>>(`Array.from(document.querySelectorAll('[data-testid="studio-material"]'),
    row => ({ key: row.dataset.materialKey, body: row.querySelector('blockquote').textContent })).filter(row => row.key.startsWith('decision:'))`);
  expect(preview).toHaveLength(1);
  expect(preview[0]!.key).toContain(`decision:${ref.id}:${ref.version}`);
  expect(preview[0]!.body).toContain(direction.option.scenes.join("\n"));
  await clickWindow(app, "studio-confirm-send");
  const wire = await nextWire(session);
  expect(message(wire, "user")).toContain(preview[0]!.body);
  expect(message(wire, "user")).not.toContain((ref.version === 1 ? alternatives[1].scenes : reordered).join("\n"));
  expect(wire.body).not.toContain(ref.id);
  expect(topics(session)[0]!.runs.at(-1)!.task.decisions).toEqual([ref]);
  respond(session, ferryReply);
  return wire;
}

async function discussThenDraft(session: StudioSession) {
  const { app } = session;
  await clickWindow(app, "studio-open-discuss");
  await selectOption(app, "studio-target-mode", "chapter");
  await instruct(app, question);
  await clickWindow(app, "studio-submit");
  await configureProfiles(app);
  await selectOption(app, "studio-profile", "compatible-1");
  const first = await submit(session);
  expect(first.body).toContain(question);
  expect(first.body).toContain(evidence);
  respond(session, ferryReply);
  await app.waitFor(() => exists(app, "studio-direction"), "讨论产生两个方向");
  await instruct(app, followUp);
  const follow = await submit(session);
  expect(follow.body).toContain(followUp);
  expect(follow.body).toContain(alternatives[1].consequence);
  expect(() => responseFor(session.requests, follow.body.replace("老崔究竟认没认出来？", ""), ferryReply))
    .toThrow("渡口：未收到作者问题");
  respond(session, ferryReply);
  await app.waitFor(async () => (await app.getTextByTestId("studio-discussion"))?.includes(answer), "追问只讨论");
  expect(topics(session)[0]!.candidates).toEqual([]);
  await clickWindow(app, "studio-direction", 0);
  await clickWindow(app, "studio-confirm-direction");
  await app.waitFor(() => exists(app, "studio-write-direction"), "曾经选定第一条");
  await screenshot(app, "01-讨论与原方向");
  await clickWindow(app, "studio-allow-draft");
  await instruct(app, choose);
  const choice = await submit(session);
  expect(choice.body).toContain(choose);
  expect(choice.body).toContain(alternatives[1]!.title);
  respond(session, ferryReply);
  const draft = await nextWire(session);
  expect(draft.body).not.toContain(alternatives[0]!.consequence);
  expect(draft.body).toContain(alternatives[1]!.consequence);
  expect(draft.body).toContain(reordered.join("\\n"));
  expect(draft.body).toContain(opening);
  respond(session, ferryReply);
  await app.waitFor(async () => (await app.getTextByTestId("studio-stream"))?.includes("渡口的雪"), "第 43 章流式正文");
  expect(await app.getTextByTestId("studio-running")).toContain("第四十三章");
  await clickWindow(app, "studio-close");
  await openChapter(app, "ch_42");
  await waitBody(app, draft42);
  await screenshot(app, "02-生成中切到上一章");
  release(session);
  await app.waitFor(async () => !await exists(app, "studio-running"), "原主题运行结束");
  expect(await app.getTextByTestId("doc-id")).toBe("ch_42");
  await waitBody(app, draft42);
  await clickWindow(app, "studio-resume");
  const a = await waitCandidate(app, versionA);
  expect(await app.evalJs(`document.querySelector('[data-testid="studio-adopt"]').disabled`)).toBe(true);
  const [topic] = topics(session);
  expect(topic!.decisions.map((item) => item.option.title)).toEqual(alternatives.map((item) => item.title));
  expect(topic!.selectedDecisions).toEqual([topic!.decisions[1]!.ref]);
  expect(topic!.decisions[1]!.option.scenes).toEqual(reordered);
  const initial = topic!.messages[0]!;
  expect(initial).toMatchObject({ role: "author", text: question });
  const origin = { topicId: topic!.id, messageId: initial.id, text: question };
  for (const run of topic!.runs.slice(1)) expect(run.task.premises).toContainEqual(origin);
  expect(draft.body).not.toContain(initial.id);
  expect(topic!.runs.at(-1)!.task.decisions).toEqual(topic!.selectedDecisions);
  expect(topic!.candidates).toMatchObject([{ ref: a, text: versionA, target: { kind: "chapter", chapterId: "ch_43" },
    retained: [{ fromU16: 0, toU16: opening.length }], decisions: topic!.selectedDecisions }]);
  await clickWindow(app, "studio-return-target");
  await app.waitFor(async () => await app.getTextByTestId("doc-id") === "ch_43", "结果返回第 43 章");
  await waitBody(app, priorEdit);
  await clickWindow(app, "studio-resume");
  return a;
}

async function compareAndEdit(session: StudioSession, a: CandidateRef) {
  const { app } = session;
  await clickWindow(app, "studio-variant");
  await instruct(app, variant);
  const alternate = await submit(session);
  expect(alternate.body).toContain(aDialogue);
  expect(alternate.body).not.toContain(alternatives[0].title);
  respond(session, ferryReply);
  const b = await waitCandidate(app, versionB);
  expect(b.id).not.toBe(a.id);
  expect(topics(session)[0]!.candidates).toHaveLength(2);
  await clickWindow(app, "studio-compare");
  await clickWindow(app, "studio-pick-a");
  expect(await waitCandidate(app, versionA)).toEqual(a);
  const scroll = await readEnd(app);
  await clickWindow(app, "studio-pick-b");
  expect(await waitCandidate(app, versionB)).toEqual(b);
  await readEnd(app);
  writeEvidence(session.phaseDir, "reading.json", await app.evalJs(`(() => {
    const node = document.querySelector('[data-testid="studio-candidate-editor"]');
    return { height: node.clientHeight, width: node.clientWidth, line: getComputedStyle(node).lineHeight,
      length: node.value.length, viewport: [innerWidth, innerHeight] };
  })()`));
  await screenshot(app, "03-双稿比较与章尾");
  if (session.viewport.width === 1380) {
    await app.evalJs(`(() => {
      const left = document.querySelector('[data-testid="studio-compare-editor"]');
      left.focus();
      left.setSelectionRange(left.value.length - 5, left.value.length);
    })()`);
    expect(await waitCandidate(app, versionA)).toEqual(a);
    expect(await app.getTextByTestId("studio-revise")).toContain("已选 5 字符");
    await screenshot(app, "03a-圈选左稿即切换返修对象");
    await clickWindow(app, "studio-pick-b");
    expect(await waitCandidate(app, versionB)).toEqual(b);
    expect(await app.getTextByTestId("studio-revise")).toBe("返修选区");
  }
  await clickWindow(app, "studio-pick-a");
  await waitCandidate(app, versionA);
  expect(await app.evalJs(`document.querySelector('[data-testid="studio-candidate-editor"]').scrollTop`)).toBe(scroll);
  const before = authorFiles(session.book);
  async function merge(left: string, right: string, target: string) {
    await clickWindow(app, "studio-merge");
    await instruct(app, combined);
    const source = await submit(session);
    const user = message(source, "user");
    expect(user).toContain(`【正式基稿】\n${priorEdit}`);
    expect(user).toContain(`【候选 A】\n${left}`);
    expect(user).toContain(`【候选 B】\n${right}`);
    for (const id of [a.id, b.id]) expect(source.body).not.toContain(id);
    expect(source.body).toContain(aDialogue);
    expect(source.body).toContain(bEnding);
    expect(() => responseFor(session.requests, source.body.replaceAll("【候选 B】", "【候选 A】"), ferryReply))
      .toThrow("候选 A 应有唯一来源");
    respond(session, ferryReply);
    return waitCandidate(app, target);
  }
  const c = await merge(versionA, versionB, merged);
  expect(topics(session)[0]!.candidates).toMatchObject([{ ref: a }, { ref: b, parents: [a] }, { ref: c, parents: [a, b], text: merged }]);
  await pickVersion(app, a, versionA);
  await clickWindow(app, "studio-compare");
  await selectOption(app, "studio-compare-b", `${b.id}:${b.version}`);
  await clickWindow(app, "studio-swap");
  expect(await app.evalJs(`['a','b'].map(side => document.querySelector('[data-testid="studio-compare-' + side + '"]').value)`))
    .toEqual([`${b.id}:${b.version}`, `${a.id}:${a.version}`]);
  await screenshot(app, "03b-对调面板来源");
  const d = await merge(versionB, versionA, reversed);
  const topic = topics(session)[0]!;
  expect(topic.candidates.at(-1)).toMatchObject({ ref: d, parents: [b, a], text: reversed });
  expect(topic.runs.slice(-2).map((run) => run.task.parents)).toEqual([[a, b], [b, a]]);
  expect(authorFiles(session.book)).toEqual(before);
  await pickVersion(app, b, versionB);
  const b2 = await editCandidate(app, versionB, bDialogue, bEdited);
  expect(b2).toEqual({ id: b.id, version: 2 });
  await clickWindow(app, "studio-close");
  await clickWindow(app, "studio-topics");
  await clickWindow(app, "studio-topic");
  expect(await waitCandidate(app, versionB2)).toEqual(b2);
  return { b, c, d, b2 };
}

async function changeOrder(session: StudioSession, b2: CandidateRef) {
  const { app } = session;
  const v1 = topics(session)[0]!.selectedDecisions[0]!;
  expect(v1.version).toBe(1);
  async function writeOrder(text: string) {
    await clickWindow(app, "studio-write-direction");
    await instruct(app, branch);
    await submit(session);
    respond(session, ferryReply);
    return waitCandidate(app, text);
  }
  await clickWindow(app, "studio-open-discuss");
  const initial = await writeOrder([hiddenA, darkA, bEnding].join("\n"));
  await clickWindow(app, "studio-open-discuss");
  await clickWindow(app, "studio-direction", 1);
  await clickWindow(app, "studio-scene-down", 0);
  await clickWindow(app, "studio-confirm-direction");
  const changed = await writeOrder([darkA, hiddenA, bEnding].join("\n"));
  const story = topics(session)[0]!;
  const v2 = story.selectedDecisions[0]!;
  expect(v2).toEqual({ ...v1, version: 2 });
  expect(story.decisions.slice(-2).map((item) => item.option.scenes)).toEqual([reordered, alternatives[1].scenes]);
  expect(story.candidates.slice(-2)).toMatchObject([{ ref: initial, decisions: [v1] }, { ref: changed, decisions: [v2] }]);
  expect(story.runs.slice(-2).map((run) => run.task.instruction)).toEqual([branch, branch]);
  await screenshot(app, "03c-同走向不同次序");
  await pickVersion(app, b2, versionB2);
  return { v1, v2, initial, changed };
}

async function reviewRevision(session: StudioSession, b2: CandidateRef, v1: DecisionRef) {
  const { app } = session;
  await clickWindow(app, "studio-review");
  await instruct(app, "盲读时不应把这句作者计划发给读者。");
  const blind = await submit(session);
  expect(blind.body).toContain(bEdited);
  expect(blind.body).not.toContain(bDialogue);
  expect(blind.body).not.toContain(evidence);
  expect(blind.body).not.toContain("这句作者计划");
  expect(message(blind, "user")).toContain(versionB2);
  respond(session, ferryReply);
  await app.waitFor(() => exists(app, "studio-review-empty"), "盲读零意见");
  expect(topics(session)[0]!.runs.at(-1)!.task).toMatchObject({ candidate: b2, decisions: [v1], reviewMode: "blind" });
  await clickWindow(app, "studio-opinions");
  await clickWindow(app, "studio-review");
  await selectOption(app, "studio-review-mode", "continuity");
  const continuity = await checkVersion(session, v1);
  expect(continuity.body).toContain(bEdited);
  expect(continuity.body).toContain(evidence);
  expect(message(continuity, "user")).toContain(versionB2);
  await app.waitFor(() => exists(app, "studio-opinion"), "有前文依据的审稿意见");
  expect(await app.getTextByTestId("studio-opinion")).toContain(evidence);
  expect(await app.getTextByTestId("studio-panel")).toContain(conflict);
  await screenshot(app, "04-连续性意见与依据");
  await clickWindow(app, "studio-open-source", 1);
  await app.waitFor(async () => (await app.getTextByTestId("doc-id")) === "ch_42" &&
    await app.evalJs("window.getSelection().toString()") === evidence, "明确矛盾定位第 42 章的依据原句");
  await openChapter(app, "ch_43");
  await clickWindow(app, "studio-resume");
  await clickWindow(app, "studio-opinion-revise");
  const selected = () => app.evalJs<string>(`(() => {
    const el = document.querySelector('[data-testid="studio-candidate-editor"]');
    return el.value.slice(el.selectionStart, el.selectionEnd);
  })()`);
  await app.waitFor(async () => await selected() === critique, "原意见定位 B2 的完整原句");
  const start = await selectText(app, versionB2, "勃然大怒");
  expect(await selected()).toBe("勃然大怒");
  await instruct(app, "再克制一点");
  const revision = await checkVersion(session, v1);
  expect(revision.body).toContain("再克制一点");
  expect(revision.body).toContain(comment);
  expect(revision.body).toContain("勃然大怒");
  const b3 = await waitCandidate(app, versionB3);
  expect(b3).toEqual({ id: b2.id, version: 3 });
  const diff = await app.getTextByTestId("studio-diff");
  const [topic] = topics(session);
  expect(topic!.opinions).toMatchObject([critique, contradiction].map((quote) => ({ candidate: b2, span: { quote },
    evidence: { source: { quote: evidence, chapter: "ch_42" } } })));
  expect(topic!.runs.at(-1)!.task).toMatchObject({ candidate: b2, opinionId: topic!.opinions[0]!.id, decisions: [v1],
    span: { from: start, to: start + 4, quote: "勃然大怒" } });
  expect(topic!.candidates.at(-1)).toMatchObject({ ref: b3, parents: [b2], text: versionB3, decisions: [v1] });
  expect(versionB3).toBe(versionB2.slice(0, start) + "抿了抿嘴" + versionB2.slice(start + 4));
  await screenshot(app, "05-B3四字返修");
  await clickWindow(app, "studio-opinions");
  await clickWindow(app, "studio-opinion-jump");
  expect(await waitCandidate(app, versionB2)).toEqual(b2);
  expect(await selected()).toBe(critique);
  await pickVersion(app, b3, versionB3);
  return { b3, diff };
}

async function oldVersionActions(session: StudioSession, b2: CandidateRef, b3: CandidateRef, v1: DecisionRef, v2: DecisionRef) {
  const { app } = session;
  await pickVersion(app, b2, versionB2);
  await app.evalJs(`(() => {
    const editor = document.querySelector('[data-testid="studio-candidate-editor"]');
    editor.focus(); editor.setSelectionRange(0, 0);
  })()`);
  await waitForEditorFrames(app);
  await clickWindow(app, "studio-review");
  await selectOption(app, "studio-review-mode", "continuity");
  await checkVersion(session, v2, true);
  await app.waitFor(async () => (await app.getTextByTestId("studio-opinion"))?.includes("按新版，先灭灯，后藏符。"), "明确改用新版后，审稿识别次序冲突");
  const reviewed = topics(session)[0]!;
  expect(reviewed.runs.at(-1)!.task).toMatchObject({ candidate: b2, decisions: [v2] });
  expect(reviewed.opinions.find((opinion) => opinion.id === reviewed.runs.at(-1)!.opinionIds[0]))
    .toMatchObject({ candidate: b2, span: { quote: oldFish } });
  await screenshot(app, "05b-指定新版审旧稿");
  await clickWindow(app, "studio-opinions");
  const variants: CandidateRef[] = [];
  for (const [ref, order, current] of [[v1, [ash, fade], false], [v2, [fade, ash], true]] as const) {
    await pickVersion(app, b2, versionB2);
    await clickWindow(app, "studio-variant");
    await instruct(app, replot);
    const wire = await checkVersion(session, ref, current);
    expect(message(wire, "user")).toContain(`【另写底稿】\n${versionB2}`);
    const result = await waitCandidate(app, [opening, bEdited, ...order, bEnding].join("\n"));
    expect(topics(session)[0]!.candidates.at(-1)).toMatchObject({ ref: result, parents: [b2], decisions: [ref] });
    variants.push(result);
  }
  await pickVersion(app, b3, versionB3);
  await selectText(app, versionB3, `${oldFish}\n${dark}`);
  await instruct(app, move);
  await checkVersion(session, v2, true);
  const switched = await waitCandidate(app, versionB3.replace(`${oldFish}\n${dark}`, `${fade}\n${ash}`));
  const changed = topics(session)[0]!;
  expect(changed.candidates.at(-1)).toMatchObject({ ref: switched, parents: [b3], decisions: [v2] });
  expect(changed.candidates.find((item) => item.ref.id === b3.id && item.ref.version === b3.version))
    .toMatchObject({ text: versionB3, decisions: [v1] });
  await clickWindow(app, "studio-discard-revision");
  expect(await waitCandidate(app, versionB3)).toEqual(b3);
  return { switched, variants };
}

async function overlapCandidate(session: StudioSession, b3: CandidateRef, v1: DecisionRef) {
  const { app } = session;
  await selectText(app, versionB3, "抿了抿嘴");
  await instruct(app, "换个动作，别写心理。");
  await checkVersion(session, v1);
  await app.waitFor(() => topics(session)[0]!.runs.at(-1)!.state === "running", "B3 返修尚未完成");
  const manual = await editCandidate(app, versionB3, "抿了抿嘴", "转过了身");
  release(session);
  await app.waitFor(async () => !await exists(app, "studio-running"), "晚到候选以独立版本落账");
  expect(await waitCandidate(app, versionB3.replace("抿了抿嘴", "转过了身"))).toEqual(manual);
  const stored = topics(session)[0]!;
  const late = stored.runs.at(-1)!;
  expect(late).toMatchObject({ state: "completed", task: { candidate: b3, decisions: [v1] } });
  expect(late.result).not.toEqual(manual);
  expect(stored.candidates.slice(-2)).toMatchObject([
    { ref: manual, parents: [b3], text: versionB3.replace("抿了抿嘴", "转过了身") },
    { ref: late.result, parents: [b3], text: versionB3.replace("抿了抿嘴", "轻轻咳嗽") },
  ]);
  await screenshot(app, "05c-候选手改保留且晚到稿另存");
  return { manual, late: late.result };
}

async function writeOpposite(session: StudioSession) {
  const { app } = session;
  await clickWindow(app, "studio-open-discuss");
  await clickWindow(app, "studio-direction", 0);
  await clickWindow(app, "studio-confirm-direction");
  await clickWindow(app, "studio-write-direction");
  await instruct(app, branch);
  const wire = await submit(session);
  expect(wire.body).toContain(alternatives[0].consequence);
  expect(wire.body).not.toContain(alternatives[1].consequence);
  respond(session, ferryReply);
  const ref = await waitCandidate(app, `老崔在灯下叫出陆沉的旧名。\n河面传来竹篙入水的轻响。${departed}`);
  const topic = topics(session)[0]!;
  expect(topic.candidates.at(-1)).toMatchObject({ ref, decisions: topic.selectedDecisions, target: { chapterId: "ch_43" } });
  expect(topic.selectedDecisions[0]!.id).toBe(topic.decisions[0]!.ref.id);
  await screenshot(app, "05d-另一条走向已经开船");
  // 横滚到最新稿后，正显示的滚动条不能接管上一版按钮的下半区。
  const hits = await app.evalJs<boolean[]>(`(() => {
    const bar = document.querySelector(".zstudio-versionbar");
    const bounds = bar.getBoundingClientRect();
    return Array.from(bar.querySelectorAll('[data-testid="studio-version"]')).flatMap(button => {
      const r = button.getBoundingClientRect();
      const x = r.left + r.width / 2;
      if (x <= bounds.left || x >= bounds.right) return [];
      return [0.5, 0.8].map(fraction => button.contains(document.elementFromPoint(x, r.top + r.height * fraction)));
    });
  })()`);
  expect(hits.length).toBeGreaterThanOrEqual(4);
  expect(hits).not.toContain(false);
  return ref;
}

async function undoRedo(session: StudioSession, before: string, after: string, label: string) {
  const { app } = session;
  await app.evalJs(`document.querySelector('[data-testid="chapter-body"] .cm-content').focus()`);
  await chord(app, "z");
  await waitBody(app, before);
  await chord(app, "s");
  const undone = await savedChapter(session, before, `${label}-撤销`);
  await chord(app, "z", true);
  await waitBody(app, after);
  await chord(app, "s");
  const redone = await savedChapter(session, after, `${label}-重做`);
  expect(redone.saveId).not.toBe(undone.saveId);
  expect(redone.editSeq).toBeGreaterThan(undone.editSeq);
  expect(redone.expectedFileHash).toBe(undone.targetHashHex);
  return { undone, redone };
}

async function reviseFormal(session: StudioSession) {
  const { app } = session;
  await selectFormal(app, "抿了抿嘴");
  await clickWindow(app, "studio-open-draft");
  await selectOption(app, "studio-target-mode", "selection");
  await instruct(app, "改成一个更轻的动作。");
  const request = await submit(session);
  expect(request.body).toContain("抿了抿嘴");
  respond(session, ferryReply);
  const formalRevision = await waitCandidate(app, "垂下眼");
  const revised = versionB3.replace("抿了抿嘴", "垂下眼");
  await clickWindow(app, "studio-adopt");
  await savedChapter(session, revised, "正式局部", formalRevision);
  await undoRedo(session, versionB3, revised, "正式局部");

  await selectFormal(app, "垂下眼");
  await clickWindow(app, "studio-open-draft");
  await selectOption(app, "studio-target-mode", "selection");
  await instruct(app, "换一种反应。");
  expect((await submit(session)).body).toContain("垂下眼");
  respond(session, ferryReply);
  await app.waitFor(() => exists(app, "studio-running"), "晚到返修在途");
  await clickWindow(app, "studio-close");
  await selectFormal(app, "垂下眼");
  await insertText(app, "按住柜沿");
  const handwritten = revised.replace("垂下眼", "按住柜沿");
  const manual = await savedChapter(session, handwritten, "正式局部-在途手改");
  release(session);
  await clickWindow(app, "studio-resume");
  const late = await waitCandidate(app, "捻了捻手指");
  await clickWindow(app, "studio-adopt");
  await app.waitFor(() => app.evalJs<boolean>(`Boolean(document.querySelector('[data-testid="studio-feedback"][data-error="true"]'))`), "重叠选区返回比较");
  await screenshot(app, "07-晚到结果不覆盖手改");
  await clickWindow(app, "studio-close");
  await waitBody(app, handwritten);
  expect(authorFiles(session.book)[manual.relPath]).toBe(manual.targetHashHex);
  expect(topics(session).flatMap((topic) => topic.adoptions).map((adoption) => adoption.candidate)).not.toContainEqual(late);
  return { formalRevision, late, manual, handwritten };
}

async function continueChapter(session: StudioSession) {
  const { app } = session;
  await clickWindow(app, "studio-next");
  await selectOption(app, "studio-profile", "compatible-1");
  await instruct(app, prompt);
  await clickWindow(app, "studio-preview");
  await app.waitFor(() => exists(app, "studio-confirm-send"), "冷启续章可回查最新正式稿");
  const preview = await app.getTextByTestId("studio-material-preview");
  expect(preview).toContain(newFish);
  expect(preview).toContain(clapper);
  for (const stale of [oldFish, privateThought, aDialogue, departed]) expect(preview).not.toContain(stale);
  const index = await app.evalJs<number>(`[...document.querySelectorAll('[data-testid="studio-open-source"]')]
    .findIndex(el => el.closest('article').querySelector('blockquote').textContent === ${JSON.stringify(newFish)})`);
  expect(index).toBeGreaterThanOrEqual(0);
  await app.evalJs(`document.querySelectorAll('[data-testid="studio-open-source"]')[${index}].scrollIntoView({block: 'center'})`);
  await clickWindow(app, "studio-open-source", index);
  await app.waitFor(async () => await app.evalJs("window.getSelection().toString()") === newFish, "续章依据精确回到第 43 章新去向");
  await screenshot(app, "09-第43章最新去向");
  await clickWindow(app, "studio-resume");
  expect(await app.evalJs(`document.querySelector('[data-testid="studio-instruction"]').value`)).toBe(prompt);
  expect(wires(app)).toHaveLength(0);
  await clickWindow(app, "studio-confirm-send");
  const initial = await nextWire(session);
  expect(initial.messages.map((row) => row.role)).toEqual(["system", "user"]);
  respond(session, ferryReply);
  const final = await nextWire(session);
  expect(final.messages.map((row) => row.role)).toEqual(["system", "user", "assistant", "tool"]);
  const call = final.messages[2]!.tool_calls![0]!;
  expect(call.function.name).toBe("find_source");
  expect(JSON.parse(call.function.arguments)).toEqual({ query: "半块鱼符" });
  expect(final.messages[3]).toMatchObject({ tool_call_id: call.id, content: newFish });
  respond(session, ferryReply);
  const body = "船夫攥着那半块鱼符，把拳头伸进船篷。\n三声梆子的余音还在水上。陆沉只看见帘子动了一下，没看清篷里有谁。\n“还过河吗？”他问。";
  const ref = await waitCandidate(app, body);
  await screenshot(app, "10-原书续章只用正式原句");
  const adoption = await adoptNew(session, body, ref, "第44章-隔水听声");
  const [run] = topics(session).flatMap((item) => item.runs).filter((item) => item.task.instruction === prompt);
  expect(run).toMatchObject({ result: ref, task: { decisions: [], target: { kind: "append", previous: { chapterId: "ch_43" } } },
    state: "completed", usage: { totalTokens: 326 } });
  expect(run!.materials.some((item) => item.key.startsWith("tool:") && item.source?.quote === newFish && item.source.chapter === "ch_43")).toBe(true);
  expect(adoption.creation.order).toBeGreaterThan(43);
  await screenshot(app, "11-第44章正式采用");
  return { pid: app.child.pid, ref, run, adoption, after: authorFiles(session.book) };
}

for (const viewport of viewports) {
  it.runIf(process.platform === "darwin")(`M1.5 讨论 · ${viewport.width}×${viewport.height}：方向、换序、双亲互换、B2 审改与 B3 定稿后同书冷启续章`, async () => {
    const sample = studioSample("m15-discuss", viewport);
    try {
      writeChapters(sample.book, [{ id: "ch_42", order: 42, title: "第四十二章", body: draft42 },
        { id: "ch_43", order: 43, title: "第四十三章", body: draft43 }]);
      const first = await studioWindow(sample, "discussion", async (session) => {
        const { app } = session;
        await openBook(app, sample.book, "ch_43");
        await selectFormal(app, "纸窗");
        await insertText(app, "东窗");
        await savedChapter(session, priorEdit, "第43章-此前手改");
        const before = authorFiles(sample.book);
        expect(wires(app)).toHaveLength(0);
        const a = await discussThenDraft(session);
        const { b, c, d, b2 } = await compareAndEdit(session, a);
        const order = await changeOrder(session, b2);
        const { b3, diff } = await reviewRevision(session, b2, order.v1);
        const rewrites = await oldVersionActions(session, b2, b3, order.v1, order.v2);
        const overlap = await overlapCandidate(session, b3, order.v1);
        const opposite = await writeOpposite(session);
        await pickVersion(app, b3, versionB3);
        expect(authorFiles(sample.book)).toEqual(before);
        await clickWindow(app, "studio-adopt");
        const accepted = await savedChapter(session, versionB3, "第43章-B3", b3);
        expect(accepted.chapterId).toBe("ch_43");
        expect(await app.getTextByTestId("studio-adopted")).toContain("B3");
        const history = await undoRedo(session, priorEdit, versionB3, "第43章-B3");
        expect(history.undone.targetHashHex).toBe(before[accepted.relPath]);
        expect(history.redone.targetHashHex).toBe(accepted.targetHashHex);
        await screenshot(app, "06-第43章定稿");
        const formal = await reviseFormal(session);
        expect(authorFiles(sample.book)).toEqual({ ...before, [accepted.relPath]: formal.manual.targetHashHex });
        await selectFormal(app, contradiction);
        await insertText(app, privateThought);
        const corrected = formal.handwritten.replace(contradiction, privateThought);
        const correction = await savedChapter(session, corrected, "第43章-正式手改纠正桨");
        await selectFormal(app, oldFish);
        await insertText(app, newFish);
        const official = corrected.replace(oldFish, newFish);
        const handEdit = await savedChapter(session, official, "第43章-正式手改鱼符");
        expect(handEdit.expectedFileHash).toBe(correction.targetHashHex);
        expect(handEdit.editSeq).toBeGreaterThan(accepted.editSeq);
        const after = authorFiles(sample.book);
        expect(after).toEqual({ ...before, [accepted.relPath]: handEdit.targetHashHex });
        const story = topics(session).find((topic) => topic.candidates.some((item) => item.ref.id === b3.id))!;
        expect(story.adoptions).toMatchObject([{ candidate: b3, saveId: accepted.saveId }]);
        writeEvidence(session.phaseDir, "versions.json", { before, a, b, c, d, b2, b3, diff, order, rewrites, overlap, opposite,
          story, accepted, history, formal, correction, handEdit, after });
        expect(diff).toContain("勃然大怒");
        expect(diff).toContain("抿了抿嘴");
        await screenshot(app, "08-正式稿改成船夫持符");
        return { pid: app.child.pid, story, b3, accepted, handEdit, after, official };
      });
      const second = await studioWindow(sample, "reopen", async (session) => {
        const { app } = session;
        expect(app.child.pid).not.toBe(first.pid);
        await openBook(app, sample.book, first.handEdit.chapterId);
        await waitBody(app, first.official);
        await waitIndexDisplay(app, "ready");
        expect(authorFiles(sample.book)).toEqual(first.after);
        expect(topics(session).find((item) => item.id === first.story.id)).toEqual(first.story);
        await clickWindow(app, "studio-topics");
        const index = await app.waitFor(() => app.evalJs<{ index: number } | null>(`(() => {
          const index = [...document.querySelectorAll('[data-testid="studio-topic"]')].findIndex(el => el.dataset.topicId === ${JSON.stringify(first.story.id)});
          return index === -1 ? null : { index };
        })()`), "重开找回原第 43 章讨论");
        await clickWindow(app, "studio-topic", index.index);
        await app.waitFor(() => exists(app, "studio-version"), "原稿版列表");
        await pickVersion(app, first.b3, versionB3);
        await clickWindow(app, "studio-close");
        await waitBody(app, first.official);
        const result = await continueChapter(session);
        expect(result.run!.task.target).toMatchObject({ previous: { chapterId: first.handEdit.chapterId, fileHashHex: first.handEdit.targetHashHex } });
        expect(result.after).toEqual({ ...first.after, [result.adoption.save.relPath]: result.adoption.save.targetHashHex });
        return result;
      });
      archiveStudio(sample);
      writeEvidence(sample.evidence, "two-chapters.json", { first, second });
    } finally {
      fs.rmSync(sample.scratch, { recursive: true });
    }
  }, 130_000);
}
