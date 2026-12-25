import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { expect, it } from "vitest";
import { sameCandidate } from "../src/shared/studio-contract.js";
import type { DesktopHarness } from "./support/desktop-harness.js";
import { ensureLauncherPanelOpen } from "./support/desktop-harness.js";
import { clickWindow, insertText, openBook, waitBody } from "./support/m12-window.js";
import { waitIndexDisplay } from "./support/m13-window.js";
import { adoptNew, authorFiles, configureProfiles, exists, instruct, nextWire, respond, responseFor,
  savedChapter, screenshot, selectFormal, selectOption, studioSample, studioWindow, submit, topics, viewports,
  waitCandidate, wires, writeChapters, writeEvidence, type StudioSession, type Wire } from "./support/m15-window.js";
import { alternate, alternatives, ask, bakeryInstruction, bakeryQuestion, bakeryResponse, choose, chosen, clock, comedy, content,
  continuation, corrected, countInstruction, discussedComedy, excludes, faulty, forbiddenInProse, handEnding, handover, impossible, insights,
  intro, legacyAsk, legacyDraft, legacyForbidden, legacyOptions, manualInstruction, manuscript, observed, official, oldEnding,
  opinions, ordinary, premise, privateNeighbor, projections, repaired, resume, rules, sane, socialAnswer, socialQuestion,
  stationResponse, timingResponse } from "./support/m15-station.js";

async function createFromWindow(app: DesktopHarness, directory: string, bookTitle: string) {
  await ensureLauncherPanelOpen(app);
  await app.setInputValue("book-dir-input", directory);
  await app.setInputValue("new-book-title-input", bookTitle);
  await clickWindow(app, "create-new-btn");
  await app.waitFor(async () => (await app.getTextByTestId("session-status-pill"))?.includes(bookTitle) &&
    (await app.getTextByTestId("mounted-empty-stage"))?.includes(bookTitle) && await exists(app, "studio-open-discuss"), "新书挂载完成");
  const identity = await app.evalJs<{ bookId: string; realBookRoot: string }>(`window.zhibiShell.getState().then(({session}) =>
    ({bookId: session.bookId, realBookRoot: session.realBookRoot}))`);
  expect(identity.realBookRoot).toBe(fs.realpathSync.native(directory));
  return identity;
}

async function selectAndWrite(session: StudioSession) {
  const { app } = session;
  await clickWindow(app, "studio-discuss-draft");
  const preview = await app.waitFor(async () => await exists(app, "studio-confirm-send") ? "preview" :
    wires(app).length > session.requests ? "sent" : null, "请求所指方向或确认材料");
  if (preview === "preview") await clickWindow(app, "studio-confirm-send");
  const select = await nextWire(session);
  expect(content(select, "user")).toContain(choose);
  excludes(select.body, alternatives.map((option) => option.secret));
  respond(session, stationResponse);
  const drafting = await nextWire(session);
  await app.waitFor(async () => (await app.getTextByTestId("studio-running"))?.includes("第 2 个方向"), "从选择走向转入实际起草");
  await screenshot(app, `02a-选后起草中-${session.requests}`);
  return drafting;
}

async function secondDirection(app: DesktopHarness, reverse: boolean) {
  await selectOption(app, "studio-target-mode", "append");
  await clickWindow(app, "studio-direction", 1);
  if (reverse) await clickWindow(app, "studio-scene-up", 1);
  await clickWindow(app, "studio-confirm-direction");
  await clickWindow(app, "studio-write-direction");
}

async function discuss(session: StudioSession) {
  const { app } = session;
  await clickWindow(app, "studio-open-discuss");
  await instruct(app, premise);
  await clickWindow(app, "studio-submit");
  await configureProfiles(app);
  await selectOption(app, "studio-profile", "compatible-1");
  const first = await submit(session);
  expect(content(first, "user")).toContain(premise);
  expect(content(first, "user")).toContain("12 光年单程至少 12 年，往返至少 24 年");
  const initialPolicy = content(first, "system");
  for (const term of ["科技推演", "光速", "已知常识"]) expect(initialPolicy).toContain(term);
  excludes(initialPolicy, ["栖港", "停战令", ...forbiddenInProse]);
  respond(session, stationResponse);
  await app.waitFor(() => exists(app, "studio-expertise"), "普通讨论回复呈现结构化推演");
  const displayed = await app.evalJs<{ rules: string[]; insights: typeof insights; projections: string[] }>(`(() => {
    const nodes = (id) => [...document.querySelectorAll('[data-testid="' + id + '"]')];
    return { rules: nodes('studio-rule').map(el => el.textContent),
      insights: nodes('studio-insight').map(el => ({kind: el.dataset.kind, text: el.textContent})),
      projections: nodes('studio-projection').map(el => el.textContent) };
  })()`);
  expect(displayed.rules).toEqual(rules);
  expect(displayed.insights).toEqual(insights);
  expect(displayed.insights.find((row) => row.kind === "inference")!.text).toMatch(/至少十二年.*代价.*供电.*稽核/u);
  expect(initialPolicy).not.toContain("社会演化");
  expect(displayed.projections).toHaveLength(0);
  expect(topics(session)[0]!.candidates).toEqual([]);
  await screenshot(app, "01-普通讨论的推演依据");

  await instruct(app, ask);
  const second = await submit(session);
  expect(content(second, "system")).toContain("科技推演");
  expect(content(second, "system")).toContain("悬疑线索");
  const secondUser = content(second, "user");
  expect(secondUser).toContain(ask);
  for (const rule of rules) expect(secondUser).toContain(rule);
  expect(secondUser).toContain("地球发出停战令仅仅三年后");
  expect(topics(session)[0]!.messages.filter((message) => message.role === "assistant").map((message) => message.text).join("\n"))
    .not.toMatch(/地球|三年|停战令/u);
  respond(session, stationResponse);
  await app.waitFor(() => app.evalJs<boolean>(`document.querySelectorAll('[data-testid="studio-direction"]').length === 3`), "得到三个可区分的走向");
  expect(await app.evalJs<string[]>(`[...document.querySelectorAll('[data-testid="studio-clue"]')].map(el => el.textContent)`))
    .toEqual(alternatives.map((option) => expect.stringContaining(option.clue)));
  const directions = await app.getTextByTestId("studio-discussion");
  for (const option of alternatives) {
    expect(directions).toContain(option.title);
    expect(directions).toContain(option.consequence);
  }
  expect(await app.evalJs(`document.querySelectorAll('details[data-testid="studio-secret"]:not([open])').length`)).toBe(3);
  expect(topics(session)[0]!.candidates).toEqual([]);
  await screenshot(app, "02-三个后果与默认折叠的底牌");

  await instruct(app, choose);
  const draft = await selectAndWrite(session);
  const policy = content(draft, "system");
  for (const term of ["科技推演", "悬疑线索", "角色认知"]) expect(policy).toContain(term);
  const authorMaterial = content(draft, "user");
  for (const rule of [...rules, chosen.clue, "通信工程师", "不知道真相"]) expect(authorMaterial).toContain(rule);
  excludes(draft.body, forbiddenInProse);
  respond(session, stationResponse);
  const candidate = await waitCandidate(app, manuscript);
  const [topic] = topics(session);
  const choices = topic!.messages.flatMap((message) => message.options);
  expect(choices).toMatchObject(alternatives);
  expect(topic!.decisions).toMatchObject([{ option: { id: choices[1]!.id, clue: chosen.clue, secret: chosen.secret }, target: { kind: "append", previous: null } }]);
  expect(topic!.candidates).toMatchObject([{ ref: candidate, text: manuscript, decisions: [topic!.decisions[0]!.ref] }]);
  expect(topic!.runs.at(-1)!.task.decisions).toEqual([topic!.decisions[0]!.ref]);
  for (const message of topic!.messages.filter((item) => item.role === "assistant")) {
    expect(JSON.stringify([message.text, message.options, message.expertise])).not.toMatch(/地球|三年|停战令/u);
  }
  expect(topic!.candidates[0]!.text).toMatch(/通信工程师.*\n站长说，停战令已经到了。[^]*没有齿孔[^]*公告厅/u);
  excludes(topic!.candidates[0]!.text, forbiddenInProse);
  await screenshot(app, "03-工程师视角第一章");
  return { topicId: topic!.id, candidate, firstDecision: topic!.decisions[0]!.ref };
}

async function societyAndManualChoice(session: StudioSession, generated: Awaited<ReturnType<typeof discuss>>) {
  const { app } = session;
  await clickWindow(app, "studio-open-discuss");
  await instruct(app, socialQuestion);
  const social = await submit(session);
  const socialSystem = content(social, "system");
  expect(socialSystem).toContain("社会演化");
  expect(socialSystem).toMatch(/短期|时间跨度/u);
  const socialUser = content(social, "user");
  for (const part of [socialQuestion, ...rules]) expect(socialUser).toContain(part);
  respond(session, stationResponse);
  await app.waitFor(async () => (await app.getTextByTestId("studio-discussion"))?.includes(socialAnswer), "在同一主题继续推演长短期影响");
  const last = topics(session)[0]!.messages.at(-1)!;
  expect(last.expertise?.projections).toEqual(projections);
  const row = await app.evalJs<string>(`document.querySelector('[data-message-id=${JSON.stringify(last.id)}]').innerText`);
  for (const projection of projections) for (const part of [projection.horizon, projection.change, projection.pressure]) expect(row).toContain(part);
  await screenshot(app, "04-同一假设的短期与跨世纪影响");

  await secondDirection(app, true);
  await instruct(app, manualInstruction);
  const manual = await submit(session);
  const reordered = [...chosen.scenes].reverse();
  for (const part of [manualInstruction, chosen.clue, reordered.join("\n"), ...rules]) expect(content(manual, "user")).toContain(part);
  expect(content(manual, "user")).not.toContain(chosen.scenes.join("\n"));
  for (const term of ["科技推演", "悬疑线索", "角色认知"]) expect(content(manual, "system")).toContain(term);
  excludes(manual.body, forbiddenInProse);
  respond(session, stationResponse);
  const ref = await waitCandidate(app, alternate);
  const [topic] = topics(session);
  const decision = topic!.decisions.at(-1)!;
  expect(decision.ref).toMatchObject({ id: generated.firstDecision.id, topicId: generated.topicId, version: generated.firstDecision.version + 1 });
  expect(decision.option).toMatchObject({ ...chosen, scenes: reordered });
  expect(topic!.decisions[0]!.option).toMatchObject(chosen);
  expect(topic!.candidates[1]!.text).toMatch(/公告厅[^]*没有齿孔/u);
  expect(topic!.runs.at(-1)!.task.decisions).toEqual([decision.ref]);
  expect(topic!.candidates).toMatchObject([
    { ref: generated.candidate, decisions: [generated.firstDecision], text: manuscript }, { ref, decisions: [decision.ref], text: alternate },
  ]);
  await clickWindow(app, "studio-version", 0);
  expect(await waitCandidate(app, manuscript)).toEqual(generated.candidate);
  return { ref, decision: decision.ref };
}

async function editReviewAdopt(session: StudioSession) {
  const { app } = session;
  const beforeReview = authorFiles(session.book);
  await clickWindow(app, "studio-edit-candidate");
  const selected = await app.waitFor(() => app.evalJs<string | null>(`(() => {
    const el = document.querySelector('[data-testid="studio-candidate-editor"]');
    if (!el || el.readOnly || document.activeElement !== el) return null;
    const start = el.value.indexOf(${JSON.stringify(sane)});
    el.setSelectionRange(start, start + ${sane.length});
    return el.value.slice(el.selectionStart, el.selectionEnd);
  })()`), "原候选取得编辑焦点");
  expect(selected).toBe(sane);
  await insertText(app, impossible);
  await app.waitFor(() => app.evalJs<boolean>(`document.querySelector('[data-testid="studio-candidate-editor"]').value === ${JSON.stringify(faulty)}`), "只改所选的物理陈述");
  // 切回指令区会触发失焦保存。窗口一旦失焦，编辑按钮已换回「手改」。
  await clickWindow(app, "studio-instruction");
  const challenged = await waitCandidate(app, faulty);
  expect(topics(session).flatMap((item) => item.candidates).filter((item) => item.text === faulty)).toHaveLength(1);
  await screenshot(app, "手改后保留的选区原文");
  await clickWindow(app, "studio-review");
  await selectOption(app, "studio-review-mode", "continuity");
  await instruct(app, "核对常规信号的传播时间，同时区分硬矛盾、人物说法、仍未解的线索和无法核实之处。");
  const audit = await submit(session);
  expect(content(audit, "system")).toContain("因果");
  expect(content(audit, "system")).toContain("assessment");
  const reviewed = content(audit, "user");
  for (const rule of rules) expect(reviewed).toContain(rule);
  for (const opinion of opinions) expect(reviewed).toContain(opinion.quote);
  expect(reviewed).toContain(chosen.scenes.join("\n"));
  expect(reviewed).not.toContain([...chosen.scenes].reverse().join("\n"));
  expect(reviewed).not.toContain(sane);
  excludes(audit.body, forbiddenInProse);
  respond(session, stationResponse);
  await app.waitFor(() => app.evalJs<boolean>(`document.querySelectorAll('[data-testid="studio-assessment"]').length === 4`), "连续性审稿保留问题类别");
  const badges = await app.evalJs(`Array.from(document.querySelectorAll('[data-testid="studio-opinion"]'), el => ({
    assessment: el.querySelector('[data-testid="studio-assessment"]').dataset.assessment,
    quote: el.querySelector('blockquote').textContent }))`);
  expect(badges).toEqual(opinions.map(({ quote, assessment }) => ({ quote, assessment })));
  const found = topics(session)[0]!.opinions;
  expect(found).toMatchObject(opinions.map(({ quote, comment, assessment }) => ({ candidate: challenged, kind: "continuity", assessment, text: comment, span: { quote } })));
  for (const opinion of found) expect(faulty.slice(opinion.span.from, opinion.span.to)).toBe(opinion.span.quote);
  await screenshot(app, "05-对手改稿的分项审稿");
  await clickWindow(app, "studio-opinion-revise", 0);
  expect(await waitCandidate(app, faulty)).toEqual(challenged);
  expect(await app.getTextByTestId("studio-selected-span")).toBe(impossible);
  const fix = "只改这一句，用工程师能算出来的时间代替断言，保留站长的原话。";
  await instruct(app, fix);
  const revision = await submit(session);
  for (const part of [impossible, fix, opinions[0]!.comment]) expect(content(revision, "user")).toContain(part);
  excludes(revision.body, forbiddenInProse);
  expect(content(revision, "user")).toContain(chosen.scenes.join("\n"));
  expect(content(revision, "user")).not.toContain([...chosen.scenes].reverse().join("\n"));
  respond(session, stationResponse);
  const used = await waitCandidate(app, corrected);
  expect(used).toEqual({ id: challenged.id, version: challenged.version + 1 });
  const [topic] = topics(session);
  const result = topic!.candidates.find((item) => item.ref.id === used.id && item.ref.version === used.version)!;
  expect(result).toMatchObject({ parents: [challenged], revision: { span: { quote: impossible }, insert: repaired } });
  const originalDecision = topic!.decisions[0]!.ref;
  expect(topic!.selectedDecisions).toEqual([topic!.decisions[1]!.ref]);
  expect(topic!.runs.at(-2)!.task).toMatchObject({ intent: "review", candidate: challenged, decisions: [originalDecision] });
  expect(topic!.runs.at(-1)!.task).toMatchObject({ intent: "revise", candidate: challenged, opinionId: found[0]!.id, decisions: [originalDecision] });
  expect(result.decisions).toEqual([originalDecision]);
  expect(result.text).toBe(faulty.slice(0, found[0]!.span.from) + repaired + faulty.slice(found[0]!.span.to));
  expect(await app.getTextByTestId("studio-diff")).toContain(repaired);
  await screenshot(app, "06-只替换错误因果句");
  expect(authorFiles(session.book)).toEqual(beforeReview);
  expect(await app.evalJs("[window.studioTrace.created.length, window.studioTrace.saves.length]")).toEqual([0, 0]);
  return { challenged, used, adoption: await adoptNew(session, corrected, used, "第一章-修正因果后采用") };
}

function archiveBook(session: StudioSession, identity: { bookId: string; realBookRoot: string }, saveIds: string[]) {
  const digest = (value: Buffer | string) => createHash("sha256").update(value).digest("hex");
  const sourceKey = digest(JSON.stringify([identity.realBookRoot, identity.bookId]));
  const relativeLedger = path.join("studio", sourceKey, "workspace.json");
  // 仅读本次受控样书的已知账本，不遍历或拷贝整份 userData。
  const source = path.join(session.userDataDir, relativeLedger);
  const bytes = fs.readFileSync(source);
  const state = JSON.parse(bytes.toString("utf8")) as { topics: Array<{ adoptions: Array<{ saveId: string }> }> };
  expect(state.topics.flatMap((topic) => topic.adoptions.map((item) => item.saveId)).sort()).toEqual([...saveIds].sort());
  expect(bytes.includes("synthetic-only-")).toBe(false);
  const offline = path.join(session.evidence, "offline");
  const ledger = path.join(offline, "userData", relativeLedger);
  fs.mkdirSync(path.dirname(ledger), { recursive: true });
  fs.copyFileSync(source, ledger, fs.constants.COPYFILE_EXCL);
  expect(fs.readFileSync(ledger)).toEqual(bytes);
  const book = path.join(offline, "book");
  fs.cpSync(session.book, book, { recursive: true, force: false, errorOnExist: true,
    filter: (file) => path.basename(file) !== ".zhibi" && path.basename(file) !== ".git" });
  const files = authorFiles(book);
  expect(files).toEqual(authorFiles(session.book));
  writeEvidence(session.evidence, "offline-manifest.json", { source: "虚构测试书及实际单书创作记录，不含模型凭据、恢复稿及索引。",
    ...identity, sourceKey, ledger: path.relative(offline, ledger), ledgerSha256: digest(bytes), files, saveIds,
    replay: "账本原样保留原键。移动样书后，仅在独立 userData 下，按 SHA-256(JSON.stringify([书的 realpath, bookId])) 算出新键，将原 workspace.json 逐字节复制到 studio/<新键>/workspace.json。" });
}

async function disableAssistance(app: DesktopHarness) {
  await clickWindow(app, "studio-lenses");
  await clickWindow(app, "studio-lenses-off");
  await clickWindow(app, "studio-hide-panel");
  expect(await app.evalJs(`document.querySelector('[data-testid=studio-lenses]').dataset.lenses`)).toBe("");
}

async function introDraft(session: StudioSession, protectedFields: boolean, combined: boolean) {
  const { app } = session;
  const label = `${protectedFields ? "含线索" : "普通讨论后保密"}-${combined ? "指令选择" : "手选"}`;
  const start = session.requests + 1;
  await clickWindow(app, "studio-open-discuss");
  await selectOption(app, "studio-profile", "compatible-1");
  await instruct(app, premise);
  if (!protectedFields) await disableAssistance(app);
  await submit(session);
  respond(session, stationResponse);
  await app.waitFor(() => exists(app, "studio-reference-message"), "原题讨论已完成");
  await instruct(app, protectedFields ? ask : legacyAsk);
  if (!protectedFields) await disableAssistance(app);
  await submit(session);
  respond(session, stationResponse);
  await app.waitFor(() => app.evalJs<boolean>(`document.querySelectorAll('[data-testid=studio-direction]').length === ${protectedFields ? 3 : 2}`), "走向可选");
  const selectedId = await app.evalJs<string>("document.querySelectorAll('[data-testid=studio-direction]')[1].dataset.optionId");
  const topic = topics(session).find((item) => item.messages.some((message) => message.options.some((option) => option.id === selectedId)))!;
  const offered = topic.messages.at(-1)!.options;
  expect(offered).toMatchObject(protectedFields ? alternatives : legacyOptions);
  if (!protectedFields) {
    for (const item of offered) {
      expect(item).not.toHaveProperty("clue");
      expect(item).not.toHaveProperty("secret");
    }
    expect(await app.getTextByTestId("studio-discussion")).toContain("站长伪造了电文");
  }
  if (!combined) await secondDirection(app, protectedFields);
  await instruct(app, combined ? choose : manualInstruction);
  if (!protectedFields) await disableAssistance(app);
  const first = combined ? await selectAndWrite(session) : await submit(session);
  const firstSeq = session.requests;
  const clue = protectedFields ? chosen.clue : observed;
  function checkRound(wire: Wire) {
    expect(content(wire, "user")).toContain(intro);
    expect(content(wire, "user")).toContain(clue);
    expect(content(wire, "user")).toContain(combined ? choose : manualInstruction);
    expect(content(wire, "system")).toContain("[[章末]]");
    excludes(wire.body, [...legacyForbidden, ...forbiddenInProse, privateNeighbor, selectedId, topic.id]);
    if (protectedFields) {
      for (const term of ["科技推演", "悬疑线索", "角色认知"]) expect(content(wire, "system")).toContain(term);
      const scenes = combined ? chosen.scenes : [...chosen.scenes].reverse();
      expect(content(wire, "user")).toContain(scenes.join("\n"));
    } else expect(content(wire, "system")).not.toMatch(/科技推演|悬疑线索|角色认知|社会演化/u);
  }
  checkRound(first);
  expect(first.messages.map(({ role }) => role)).toEqual(["system", "user"]);
  // 用截获的请求做负对照，不让一次正确的测试答复掩盖缺条件或泄密。
  const missing = first.body.replaceAll("地球发出停战令仅仅三年后", "");
  expect(() => responseFor(firstSeq, missing, stationResponse)).toThrow(/实际请求缺少：地球发出停战令/u);
  const leaked = first.body.replace(clue, `${clue}${legacyOptions[1]!.title}`);
  expect(() => responseFor(firstSeq, leaked, stationResponse)).toThrow(/未获准的测试材料：站长伪造了电文/u);
  respond(session, stationResponse);
  const follow = await nextWire(session);
  checkRound(follow);
  expect(follow.messages.map(({ role }) => role)).toEqual(["system", "user", "assistant", "tool"]);
  const call = follow.messages[2]!.tool_calls![0]!;
  expect(call.function.name).toBe("find_source");
  expect(JSON.parse(call.function.arguments)).toEqual({ query: "蓝色信封" });
  expect(follow.messages[3]!.tool_call_id).toBe(call.id);
  expect(content(follow, "tool")).toContain(intro);
  expect(content(follow, "user")).toBe(content(first, "user"));
  const emptyTool = JSON.parse(follow.body) as Pick<Wire, "messages">;
  emptyTool.messages[3]!.content = "";
  expect(() => responseFor(session.requests, JSON.stringify(emptyTool), stationResponse)).toThrow(/查据续轮缺少正式引文/u);
  respond(session, stationResponse);
  const expected = handover + (protectedFields ? combined ? manuscript : alternate : legacyDraft);
  const ref = await waitCandidate(app, expected);
  const complete = topics(session).find((item) => item.id === topic.id)!;
  const [decision] = complete.decisions;
  expect(decision!.option.id).toBe(selectedId);
  expect(complete.candidates).toMatchObject([{ ref, decisions: [decision!.ref], text: expected }]);
  const run = complete.runs.at(-1)!;
  expect(run).toMatchObject({ state: "completed", task: { decisions: [decision!.ref] }, result: ref,
    usage: { totalTokens: (combined ? 3 : 2) * 163 } });
  expect(run.materials.some((item) => item.key.startsWith("tool:") && item.source?.chapter === "ch_port" && item.source.quote === intro)).toBe(true);
  expect(run.task.premises).toContainEqual({ topicId: topic.id, messageId: topic.messages[0]!.id, text: premise });
  expect(run.task.restricted).toBe(true);
  if (!protectedFields) expect(run.task.lenses).toEqual([]);
  excludes(complete.candidates[0]!.text, [...legacyForbidden, ...forbiddenInProse, privateNeighbor]);
  await screenshot(app, label);
  await clickWindow(app, "studio-close");
  return { label, start, selection: combined ? firstSeq - 1 : null, draft: [firstSeq, session.requests],
    adversarial: ["删除发令时点被拒绝", "可见线索夹带伪造者被拒绝", "置空工具原句被拒绝"], topic: complete };
}

async function changePremise(session: StudioSession) {
  const { app } = session;
  const revised = premise.replace("三年", "四年");
  const conditions = [
    { instruction: premise + clock, active: premise + clock, gap: "九", keepsClock: true },
    { instruction: "把“三年”改为“四年”。", active: revised + clock, gap: "八", keepsClock: true },
    { instruction: `撤回“${clock}”`, active: revised, gap: "八", keepsClock: false },
  ];
  const requests = [];
  for (const [index, state] of conditions.entries()) {
    const sequence = session.requests + 1;
    await clickWindow(app, "studio-open-discuss");
    await instruct(app, state.instruction);
    await disableAssistance(app);
    const discussion = await submit(session);
    respond(session, timingResponse);
    await app.waitFor(() => app.evalJs<boolean>(`document.querySelectorAll('[data-testid=studio-direction]').length === ${index + 1}`), "前提调整后的新走向");
    await selectOption(app, "studio-target-mode", "append");
    await clickWindow(app, "studio-direction", index);
    await clickWindow(app, "studio-confirm-direction");
    await app.waitFor(() => app.evalJs<boolean>(`document.querySelectorAll('.zstudio-direction')[${index}].querySelector('[data-testid=studio-write-direction]') !== null`), "选定当前前提产生的走向");
    await clickWindow(app, "studio-write-direction");
    await instruct(app, countInstruction);
    await disableAssistance(app);
    const draft = await submit(session);
    for (const round of [discussion, draft]) {
      expect(content(round, "user")).toContain(state.active);
      expect(round.body.includes("白瓷钟")).toBe(state.keepsClock);
      if (state.gap === "八") expect(round.body).not.toContain("三年");
    }
    respond(session, timingResponse);
    const before = state.keepsClock ? "白瓷钟响了。" : "";
    const ref = await waitCandidate(app, `${before}工程师趴在公告厅的桌上，翻出一本挂历。\n“至少还得等${state.gap}年。”他按住最后一页，忽然觉得屋子里太静了。`);
    requests.push({ sequences: [sequence, session.requests], ref, active: state.active });
  }
  const topic = topics(session).find((item) => item.messages[0]!.text === premise + clock)!;
  expect(topic.candidates).toHaveLength(conditions.length);
  for (const [index, candidate] of topic.candidates.entries()) {
    const source = { topicId: topic.id, messageId: topic.messages[0]!.id, text: conditions[index]!.active };
    expect(candidate.premises).toEqual([source]);
    expect(topic.runs.find((run) => run.id === candidate.runId)!.task.premises).toEqual([source]);
  }
  await screenshot(app, "更正发令时点再撤回挂钟");
  return { requests, topic };
}

for (const viewport of viewports) {
  it.runIf(process.platform === "darwin")(`场景 E 查据 · ${viewport.width}×${viewport.height}：两条路径、后置保密、关闭辅助、正式引文与前提更正撤回`, async () => {
    const sample = studioSample("m15-station-tools", viewport);
    try {
      writeChapters(sample.book, [{ id: "ch_port", order: 1, title: "引子", body: intro + privateNeighbor }]);
      const initial = authorFiles(sample.book);
      await studioWindow(sample, "station-tools", async (session) => {
        const { app } = session;
        await openBook(app, sample.book, "ch_port");
        await waitIndexDisplay(app, "ready");
        await clickWindow(app, "studio-open-discuss");
        await clickWindow(app, "studio-submit");
        await configureProfiles(app);
        await clickWindow(app, "studio-close");
        expect(wires(app)).toHaveLength(0);
        const cases = [];
        for (const protectedFields of [true, false]) {
          for (const combined of [true, false]) cases.push(await introDraft(session, protectedFields, combined));
        }
        expect(new Set(cases.map((entry) => entry.topic.id)).size).toBe(4);
        expect(wires(app)).toHaveLength(18);
        const amendments = await changePremise(session);
        expect(wires(app)).toHaveLength(24);
        expect(authorFiles(sample.book)).toEqual(initial);
        fs.copyFileSync(path.join(sample.book, "manuscript/v_river/ch_port.md"), path.join(session.phaseDir, "引子.md"));
        writeEvidence(session.phaseDir, "sources.json", { initial, cases, amendments });
      });
    } finally {
      fs.rmSync(sample.scratch, { recursive: true });
    }
  }, 100_000);

  it.runIf(process.platform === "darwin")(`场景 E · ${viewport.width}×${viewport.height}：普通讨论、三条解释、受限视角章稿与无泄底续写`, async () => {
    const sample = studioSample("m15-science", viewport);
    try {
      const first = await studioWindow(sample, "station", async (session) => {
        const { app } = session;
        const identity = await createFromWindow(app, sample.book, "栖港收报簿");
        const original = authorFiles(sample.book);
        const generated = await discuss(session);
        expect(authorFiles(sample.book)).toEqual(original);
        const manual = await societyAndManualChoice(session, generated);
        expect(authorFiles(sample.book)).toEqual(original);
        const { challenged, used, adoption } = await editReviewAdopt(session);
        expect(challenged).toEqual({ id: generated.candidate.id, version: generated.candidate.version + 1 });
        await selectFormal(app, oldEnding);
        await insertText(app, handEnding);
        await waitBody(app, official);
        const changed = await savedChapter(session, official, "第一章-正式手改位置");
        expect(changed.saveId).not.toBe(adoption.save.saveId);
        expect(changed.expectedFileHash).toBe(adoption.save.targetHashHex);
        expect(wires(app)).toHaveLength(8);
        await screenshot(app, "07-亲手更改纸带去向");
        return { pid: app.child.pid, identity, ...generated, manual, challenged, used, adoption, changed, snapshot: authorFiles(sample.book) };
      });

      await studioWindow(sample, "reopen", async (session) => {
        const { app } = session;
        expect(app.child.pid).not.toBe(first.pid);
        await openBook(app, sample.book, first.changed.chapterId);
        await waitBody(app, official);
        await waitIndexDisplay(app, "ready");
        expect(authorFiles(sample.book)).toEqual(first.snapshot);
        expect(wires(app)).toHaveLength(0);
        const reopened = topics(session).find((topic) => topic.id === first.topicId)!;
        expect(reopened.adoptions).toMatchObject([{ candidate: first.used, saveId: first.adoption.save.saveId }]);
        expect(reopened.selectedDecisions).toEqual([first.manual.decision]);
        for (const run of reopened.runs.slice(1)) {
          expect(run.task.premises).toContainEqual({ topicId: first.topicId, messageId: reopened.messages[0]!.id, text: premise });
        }
        expect(reopened.candidates).toMatchObject([
          { ref: first.candidate, decisions: [first.firstDecision], text: manuscript },
          { ref: first.manual.ref, decisions: [first.manual.decision], text: alternate },
          { ref: first.challenged, parents: [first.candidate], decisions: [first.firstDecision], text: faulty },
          { ref: first.used, parents: [first.challenged], decisions: [first.firstDecision], text: corrected },
        ]);
        await clickWindow(app, "studio-next");
        await selectOption(app, "studio-profile", "compatible-2");
        await instruct(app, resume);
        const request = await submit(session, "compatible-2");
        expect(request.messages.some((message) => message.role === "tool")).toBe(false);
        respond(session, stationResponse);
        const follow = await nextWire(session, "compatible-2");
        expect(content(follow, "tool")).toContain(handEnding);
        const swap = follow.body.replaceAll("罗霁", "梁晴");
        const changed = responseFor(session.requests, swap, stationResponse).reply;
        expect(changed).toHaveProperty("text", expect.stringContaining("梁晴用镊子夹住纸带"));
        expect(JSON.stringify(changed)).not.toMatch(/罗霁|七号柜|检修柜/u);
        expect(() => responseFor(session.requests, follow.body.replaceAll(handEnding, ""), stationResponse)).toThrow(/交接记录/u);
        for (const round of [request, follow]) {
          const latest = content(round, "user");
          for (const part of [resume, handEnding, repaired, chosen.clue]) expect(latest).toContain(part);
          excludes(round.body, [oldEnding, impossible, premise, ...forbiddenInProse]);
        }
        respond(session, stationResponse);
        const used = await waitCandidate(app, continuation);
        const nextDraft = topics(session).flatMap((topic) => topic.candidates).filter((item) => sameCandidate(item.ref, used));
        expect(nextDraft).toHaveLength(1);
        expect(nextDraft[0]!.text).toBe(continuation);
        expect(nextDraft[0]!.text).not.toMatch(/七号柜|检修柜|封条/u);
        expect(authorFiles(sample.book)).toEqual(first.snapshot);
        const next = await adoptNew(session, continuation, used, "第二章-续写");
        expect(next.save.chapterId).not.toBe(first.changed.chapterId);
        expect(next.creation.order).toBeGreaterThan(first.adoption.creation.order!);
        expect(authorFiles(sample.book)).toEqual({ ...first.snapshot, [next.save.relPath]: next.save.targetHashHex });
        await screenshot(app, "06-新进程续章正式落稿");
        const afterStation = authorFiles(sample.book);
        const other = path.join(sample.scratch, "bakery");
        await createFromWindow(app, other, "城南糕点铺");
        await clickWindow(app, "studio-open-draft");
        await selectOption(app, "studio-profile", "compatible-2");
        await instruct(app, ordinary);
        const plain = await submit(session, "compatible-2");
        expect(content(plain, "user")).toContain(ordinary);
        excludes(plain.body, [...rules, ...forbiddenInProse, chosen.clue, handEnding, "科技推演", "社会演化", "角色认知", "悬疑线索", "栖港"]);
        respond(session, bakeryResponse);
        const direct = await waitCandidate(app, comedy);
        expect(authorFiles(sample.book)).toEqual(afterStation);
        expect(Object.keys(authorFiles(other)).some((file) => file.endsWith(".md"))).toBe(false);
        await screenshot(app, "07-同窗异书普通写章");
        expect(wires(app)).toHaveLength(3);
        await clickWindow(app, "studio-close");
        await clickWindow(app, "studio-open-discuss");
        await selectOption(app, "studio-profile", "compatible-2");
        await instruct(app, bakeryQuestion);
        await submit(session, "compatible-2");
        respond(session, bakeryResponse);
        await app.waitFor(() => app.evalJs<boolean>("document.querySelectorAll('[data-testid=studio-direction]').length === 2"), "普通题材讨论产生两条方向");
        await secondDirection(app, false);
        await instruct(app, bakeryInstruction);
        await submit(session, "compatible-2");
        respond(session, bakeryResponse);
        const discussed = await waitCandidate(app, discussedComedy);
        const bakery = topics(session).filter((item) => item.candidates.some((entry) => entry.ref.id === direct.id || entry.ref.id === discussed.id));
        expect(bakery).toHaveLength(2);
        expect(bakery.map((item) => item.candidates[0]!.text)).toEqual(expect.arrayContaining([comedy, discussedComedy]));
        expect(wires(app)).toHaveLength(5);
        await screenshot(app, "08-同窗异书普通讨论后写");
        expect(authorFiles(sample.book)).toEqual(afterStation);
        expect(Object.keys(authorFiles(other)).some((file) => file.endsWith(".md"))).toBe(false);
        archiveBook(session, first.identity, [first.adoption.save.saveId, next.save.saveId]);
        writeEvidence(sample.evidence, "science.json", { first, reopenedPid: app.child.pid, next, afterStation, reopened, bakery,
          confirmed: { alternatives: alternatives.length, selectedOption: 2, assessed: opinions.map((item) => item.assessment),
            firstRequests: 8, reopenedRequests: wires(app).length } });
      });
    } finally {
      fs.rmSync(sample.scratch, { recursive: true });
    }
  }, 100_000);
}
