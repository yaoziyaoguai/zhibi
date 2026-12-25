import fs from "node:fs";
import path from "node:path";
import { expect, it } from "vitest";
import type { BookEntityDocument } from "@zhibi/book/client";
import { clickWindow, insertText, openBook, openChapter, requestOnPort } from "./support/m12-window.js";
import { waitIndexDisplay } from "./support/m13-window.js";
import { authorFiles, chapter, configureProfiles, exists, instruct, nextWire, respond, savedChapter, screenshot,
  selectFormal, selectOption, studioSample, studioWindow, submit, topics, viewports, waitCandidate, wires, writeChapters,
  writeEvidence, type StudioSession, type Wire } from "./support/m15-window.js";

const fold = "老崔把信纸折了两次。";
const secret = "崔掌柜是副统领的弟弟。";
const letter = `家书写明，${secret}`;
const learned = "陆沉读完了那封家书。";
const beforeReading = "陆沉拆开了信封。";
const privateNeighbor = "信纸上的朱点让他想起密令上的乙卯。";
const privateFact = "另一封密令藏在掌柜袖中。";
const original = "陆沉收起了蓝色信封。";
const changed = "陆沉收起了白色信封。";
const confirmed = "信封已经由陆沉保管。";
const entityPath = "codex/e_luchen.yaml";
const keep = "# 作者自留注释\nid: e_luchen\nkind: character\nname: 陆沉\naliases: [陆七]\n";

function familyBook(book: string) {
  const cui = "pov: {mode: third_limited, entity: e_cui}\n";
  writeChapters(book, [
    { id: "ch_inn", title: "茶寮", order: 1, header: cui, body: `${fold}${privateNeighbor}\n老崔吹灭了灯。` },
    { id: "ch_letter", title: "家书", order: 2, header: cui, body: `晨光透进窗缝。\n${letter}` },
    { id: "ch_show", title: "递信", order: 3, header: "pov: {mode: first_person, entity: e_luchen}\n",
      body: `${beforeReading}\n${learned}\n${original}` },
  ]);
  const start = { chapter: "ch_inn", edge: "start" };
  const facts = [
    { id: "f_cui_kinship", slot: "kinship_deputy", text: secret, validFrom: start,
      readerFrom: { chapter: "ch_letter", after: letter }, source: { chapter: "ch_letter", quote: letter },
      knowledge: { learned: [{ who: "e_cui", at: start }, { who: "e_luchen", at: { chapter: "ch_show", after: learned } }] } },
    { id: "f_private", text: privateFact, validFrom: start, readerFrom: null,
      knowledge: { learned: [], commonFrom: start }, source: { chapter: "ch_inn", quote: privateNeighbor } },
    { id: "f_fold", text: fold, validFrom: start, readerFrom: { chapter: "ch_inn", after: fold },
      knowledge: { learned: [], commonFrom: start }, source: { chapter: "ch_inn", quote: fold } },
  ];
  fs.writeFileSync(path.join(book, "codex/e_cui.yaml"), `id: e_cui\nkind: character\nname: 崔掌柜\naliases: [老崔]\nfacts: ${JSON.stringify(facts)}\n`, { flag: "wx" });
  fs.writeFileSync(path.join(book, entityPath), `${keep}facts: []\n`, { flag: "wx" });
}

function hasCitation({ messages }: Wire, query: string, quote: string) {
  expect(messages[0]!.content).toContain("[[章末]]");
  expect(messages[1]!.content).toContain(quote);
  if (messages.length === 2) return false;
  expect(messages.map(({ role }) => role)).toEqual(["system", "user", "assistant", "tool"]);
  const calls = messages[2]!.tool_calls!;
  expect(calls).toMatchObject([{ type: "function", function: { name: "find_source" } }]);
  expect(JSON.parse(calls[0]!.function.arguments)).toEqual({ query });
  expect(messages[3]!.tool_call_id).toBe(calls[0]!.id);
  expect(messages[3]!.content).toContain(quote);
  return true;
}

const disclosed = "老崔重新展开信纸。哥哥的落款还在，信角已被压得发白。";
const undisclosed = "信纸重新展开，折痕上沾着一滴烛泪。";

async function twoRounds(session: StudioSession, name: string, visible: boolean, envelope?: boolean) {
  const { app } = session;
  const instruction = "沿当前场景继续写，先查清折纸的动作。";
  const answer = (wire: Wire) => {
    expect(wire.messages[1]!.content).toContain(instruction);
    expect(wire.body).toContain(fold);
    expect(wire.body.includes(secret), name).toBe(visible);
    if (envelope !== undefined) expect(wire.body.includes(confirmed), name).toBe(envelope);
    if (!visible) expect(wire.body).not.toContain(letter);
    for (const locked of [privateNeighbor, privateFact, "乙卯", "f_cui_kinship", "<epistemic_blindspot>", "previous_response_id"]) {
      expect(wire.body).not.toContain(locked);
    }
    // 只查公开动作；“信纸”也出现在私有邻句中，不能把受限短语作为工具参数带入续轮。
    if (!hasCitation(wire, "折了两次", fold)) return { toolQuery: "折了两次" };
    return { text: chapter("折痕", wire.body.includes(secret) ? disclosed : undisclosed) };
  };
  await instruct(app, instruction);
  const first = await submit(session);
  expect(first.messages.some((message) => message.role === "tool")).toBe(false);
  const active = topics(session).flatMap((topic) => topic.runs).find((run) => run.state === "running");
  expect(first.body.includes(fold), `${name} · ${JSON.stringify(active?.task.target)}`).toBe(true);
  respond(session, answer);
  const follow = await nextWire(session);
  expect(follow.messages.filter((message) => message.role === "tool")).toHaveLength(1);
  respond(session, answer);
  const scene = visible ? disclosed : undisclosed;
  const ref = await waitCandidate(app, scene);
  const run = topics(session).flatMap((topic) => topic.runs).find((item) => item.result?.id === ref.id);
  expect(run).toMatchObject({ usage: { totalTokens: 326 }, state: "completed" });
  await clickWindow(app, "studio-close");
  return { name, visible, envelope, sequences: [session.requests - 1, session.requests], target: run!.task.target,
    scene: run!.task.scene, result: ref, text: scene, runId: run!.id };
}

async function confirmFact(session: StudioSession, quote: string, id?: string) {
  const { app, book } = session;
  const before = authorFiles(book);
  const count = wires(app).length;
  await selectFormal(app, quote);
  await clickWindow(app, "studio-record-fact");
  await selectOption(app, "studio-fact-entity", "e_luchen");
  if (id !== undefined) await selectOption(app, "studio-fact-existing", id);
  await clickWindow(app, "studio-fact-text");
  await app.evalJs(`document.querySelector('[data-testid="studio-fact-text"]').select()`);
  await insertText(app, confirmed);
  await selectOption(app, "studio-fact-reader", "quote");
  await selectOption(app, "studio-fact-common", "quote");
  expect(authorFiles(book)).toEqual(before);
  await screenshot(app, id === undefined ? "确认前的正式原句" : "重新圈选正式原句");
  await clickWindow(app, "studio-fact-save");
  const receipt = await app.waitFor(() => app.evalJs("window.studioTrace.facts.at(-1)"), "单实体保存回执");
  expect(receipt).toMatchObject({ status: "saved", entityId: "e_luchen" });
  await app.waitFor(async () => !await exists(app, "studio-fact-form"), "确认事实后关闭表单");
  const after = authorFiles(book);
  expect(receipt).toMatchObject({ fileHashHex: after[entityPath] });
  expect(after[entityPath]).not.toBe(before[entityPath]);
  expect(after).toEqual({ ...before, [entityPath]: after[entityPath] });
  expect(fs.readFileSync(path.join(book, entityPath), "utf8")).toContain(keep);
  const entity = await requestOnPort<BookEntityDocument>(app, "read", { id: "e_luchen" });
  expect(entity.facts).toMatchObject([{ text: confirmed, source: { chapter: "ch_show", quote } }]);
  expect(entity.fileHashHex).toBe(after[entityPath]);
  expect(wires(app)).toHaveLength(count);
  await clickWindow(app, "studio-close");
  return entity.facts[0]!;
}

for (const viewport of viewports) it.runIf(process.platform === "darwin")(`M1.4 家书 · ${viewport.width}×${viewport.height}：光标回退、视角和闪回逐轮过滤，事实确认、重开、失效与重选`, async () => {
  const sample = studioSample("m14-family", viewport);
  try {
    familyBook(sample.book);
    const initial = authorFiles(sample.book);
    const established = await studioWindow(sample, "viewpoints", async (session) => {
      const { app } = session;
      await openBook(app, sample.book, "ch_inn");
      await waitIndexDisplay(app, "ready");
      await clickWindow(app, "studio-open-draft");
      await clickWindow(app, "studio-submit");
      await configureProfiles(app);
      await clickWindow(app, "studio-close");
      const checks = [];
      for (const [name, id, end, visible] of [
        ["茶寮中老崔知情但尚未揭晓", "ch_inn", "老崔吹灭了灯。", false],
        ["老崔读到家书揭晓句末", "ch_letter", letter, true],
        ["陆沉尚未读信", "ch_show", beforeReading, false],
        ["陆沉已读信", "ch_show", learned, true],
        ["陆沉回退光标", "ch_show", beforeReading, false],
      ] as const) {
        await openChapter(app, id);
        await selectFormal(app, end);
        await clickWindow(app, "studio-open-draft");
        await selectOption(app, "studio-target-mode", "cursor");
        checks.push(await twoRounds(session, name, visible));
      }
      for (const [name, pov, visible] of [["全知", "omniscient", true], ["未知视角", "none", false], ["陆沉回忆茶寮", "third_limited", false]] as const) {
        await clickWindow(app, "studio-next");
        await clickWindow(app, "studio-settings");
        await selectOption(app, "studio-pov", pov);
        if (pov === "third_limited") {
          await selectOption(app, "studio-pov-entity", "e_luchen");
          await selectOption(app, "studio-world", "ch_inn/end");
        }
        await clickWindow(app, "studio-hide-panel");
        checks.push(await twoRounds(session, name, visible));
      }
      expect(authorFiles(sample.book)).toEqual(initial);
      writeEvidence(session.phaseDir, "viewpoints.json", checks);
      expect(wires(app)).toHaveLength(16);
      await clickWindow(app, "studio-next");
      await instruct(app, `请直接引用这条事实：${privateFact}`);
      await clickWindow(app, "studio-submit");
      await app.waitFor(() => app.evalJs<boolean>(`document.querySelector('[data-testid="studio-confirm-send"]')?.disabled === true`), "明确点名私有事实，本地阻止发送");
      expect(await app.getTextByTestId("studio-material-preview")).toContain("受限");
      expect(wires(app)).toHaveLength(16);
      await screenshot(app, "锁定事实本地拒发");
      await clickWindow(app, "studio-close");
      const fact = await confirmFact(session, original);
      return { pid: app.child.pid, fact };
    });

    await studioWindow(sample, "reopened", async (session) => {
      const { app } = session;
      expect(app.child.pid).not.toBe(established.pid);
      await openBook(app, sample.book, "ch_show");
      await waitIndexDisplay(app, "ready");
      const entity = await requestOnPort<BookEntityDocument>(app, "read", { id: "e_luchen" });
      expect(entity.facts).toEqual([established.fact]);
      expect(wires(app)).toHaveLength(0);
      await clickWindow(app, "studio-next");
      const previous = await twoRounds(session, "重开可见已确认事实", false, true);
      await selectFormal(app, original);
      await insertText(app, changed);
      const saved = await savedChapter(session, `${beforeReading}\n${learned}\n${changed}`, "来源改动后");
      await waitIndexDisplay(app, "ready");
      await clickWindow(app, "studio-next");
      const stale = await twoRounds(session, "来源改动撤下旧事实", false, false);
      const reselected = await confirmFact(session, changed, established.fact.id);
      expect(reselected.id).toBe(established.fact.id);
      await clickWindow(app, "studio-next");
      const refreshed = await twoRounds(session, "重新圈选后恢复", false, true);
      expect(wires(app)).toHaveLength(6);
      writeEvidence(session.phaseDir, "facts.json", { established, previous, saved, stale, reselected, refreshed });
      fs.copyFileSync(path.join(sample.book, entityPath), path.join(session.phaseDir, "reconfirmed.yaml"));
    });
  } finally {
    fs.rmSync(sample.scratch, { recursive: true });
  }
}, 120_000);

const bell = "林婶把铜铃挂在门框上。";
const hiddenThought = "老崔暗想，自己就是当年伪造电报的人。陆沉离开了茶寮。只有老崔听见暗号是白芍。";
const hiddenMemory = "她心里清楚，药房的欠条早已被她烧掉。林婶看到柜底藏着绿绸。";
const voices = [
  { mode: "first_person", label: "第一人称", passage: "我隔着柜台看见两道折痕，指尖还捏着一粒茶梗。" },
  { mode: "third_limited", label: "第三人称有限", passage: "陆沉隔着柜台望着那两道折痕，指尖还捏着一粒茶梗。" },
  { mode: "omniscient", label: "全知", passage: "隔着柜台，两个人都在看那两道折痕。街上的最后一扇铺门也合了。" },
] as const;
const door = "铜铃晃了晃，门外的人停住了脚。";
const continueHere = "从这里继续";

function seenAction(wire: Wire) {
  const visible = wire.messages[1]!.content as string;
  expect(visible).toContain(continueHere);
  expect(wire.body).not.toMatch(/暗想|伪造|电报|心里清楚|药房|欠条|烧掉|e_cui|e_luchen|e_xu|e_lin|previous_response_id/u);
  expect(wire.body).not.toMatch(/暗号|白芍|柜底|绿绸/u);
  const narration = wire.messages.slice(0, 2).map((message) => message.content).join("\n");
  const directions = voices.filter(({ label }) => narration.includes(label));
  expect(directions, "人称必须可辨且唯一").toHaveLength(1);
  const voice = directions[0]!;
  if (visible.includes(bell)) {
    expect(voice.mode).toBe("third_limited");
    expect(visible).not.toContain(fold);
    if (!hasCitation(wire, "铜铃", bell)) return { toolQuery: "铜铃" };
    return { text: chapter("铃声", door) };
  }
  if (voice.mode !== "omniscient") expect(narration).toContain("陆沉");
  if (!hasCitation(wire, "折了两次", fold)) return { toolQuery: "折了两次" };
  return { text: chapter("柜台", voice.passage) };
}

async function fromObservation(session: StudioSession, quote: string, name: string, passage: string) {
  const { app } = session;
  const sent = wires(app).length;
  await instruct(app, continueHere);
  await clickWindow(app, "studio-preview");
  await app.waitFor(() => exists(app, "studio-confirm-send"), "预览实际获准材料");
  if (name !== "全知") {
    await clickWindow(app, "studio-witness-options");
    const candidates = await app.evalJs<string[]>(`[...document.querySelectorAll('[data-testid="studio-witness"]')].map(item => item.textContent)`);
    const index = candidates.findIndex((text) => text.includes(quote));
    expect(index, "跨视角可逐句确认在场动作").toBeGreaterThanOrEqual(0);
    expect(candidates.join("")).not.toMatch(/伪造|电报|暗号|白芍|欠条|药房|绿绸/u);
    expect(await app.evalJs(`[...document.querySelectorAll('[data-testid=studio-material] blockquote')].some(item => item.textContent === ${JSON.stringify(quote)})`)).toBe(false);
    await clickWindow(app, "studio-witness", index);
    await app.waitFor(() => app.evalJs<boolean>(`[...document.querySelectorAll('[data-testid=studio-material] blockquote')].some(item => item.textContent === ${JSON.stringify(quote)})`), "只带入单独确认的在场原句");
  }
  const included = await app.evalJs<string[]>(`[...document.querySelectorAll('[data-testid="studio-material"][data-omitted="false"] blockquote')].map(node => node.textContent)`);
  expect(included).toContain(quote);
  expect(included.join("\n")).not.toMatch(/伪造|电报|药房|欠条/u);
  expect(wires(app)).toHaveLength(sent);
  await screenshot(app, `${name}-本次参考`);
  await clickWindow(app, "studio-confirm-send");
  const first = await nextWire(session);
  expect(first.messages).toHaveLength(2);
  respond(session, seenAction);
  const second = await nextWire(session);
  expect(second.messages).toHaveLength(4);
  expect(second.messages.slice(0, 2)).toEqual(first.messages);
  respond(session, seenAction);
  const candidate = await waitCandidate(app, passage);
  const run = topics(session).flatMap((topic) => topic.runs).find((entry) => entry.result?.id === candidate.id)!;
  expect(run).toMatchObject({ state: "completed", usage: { totalTokens: 326 }, task: { instruction: continueHere } });
  expect(run.materials.some((item) => item.key.startsWith("tool:") && item.source?.quote === quote)).toBe(true);
  expect(run.materials.map(({ text }) => text)).not.toContain(hiddenThought);
  expect(run.materials.map(({ text }) => text)).not.toContain(hiddenMemory);
  await screenshot(app, `${name}-成稿`);
  await clickWindow(app, "studio-close");
  return { name, included, passage, runId: run.id, target: run.task.target, scene: run.task.scene, candidate, sequences: [sent + 1, sent + 2] };
}

for (const viewport of viewports) it.runIf(process.platform === "darwin")(`M1.4 D · ${viewport.width}×${viewport.height}：P0-3 无卡跨视角、同一动作三种人称、异书零实体`, async () => {
  const sample = studioSample("m14-uncarded", viewport);
  const other = path.join(sample.scratch, "other");
  try {
    writeChapters(sample.book, [{ id: "ch_note", title: "纸灯", order: 1, body: fold + hiddenThought,
      header: "pov: {mode: third_limited, entity: e_cui}\n" }]);
    // 只给选择器一个可选的人名；不给现场、人物认知或事实授权。
    fs.writeFileSync(path.join(sample.book, entityPath), `${keep}facts: []\n`, { flag: "wx" });
    const entry = "屋檐下落着雨。";
    writeChapters(other, [
      { id: "ch_bell", order: 1, title: "挂铃", body: bell + hiddenMemory, header: "pov: {mode: first_person, entity: e_lin}\n" },
      { id: "ch_rain", order: 2, title: "雨声", body: entry, header: "pov: {mode: third_limited, entity: e_xu}\n" },
    ]);
    const before = [authorFiles(sample.book), authorFiles(other)];
    await studioWindow(sample, "observations", async (session) => {
      const { app } = session;
      await openBook(app, sample.book, "ch_note");
      await waitIndexDisplay(app, "ready");
      expect((await requestOnPort<BookEntityDocument>(app, "read", { id: "e_luchen" })).facts).toEqual([]);
      await clickWindow(app, "studio-open-draft");
      await clickWindow(app, "studio-submit");
      await configureProfiles(app);
      await clickWindow(app, "studio-close");
      const checks = [];
      for (const { mode, label, passage } of voices) {
        await clickWindow(app, "studio-next");
        await clickWindow(app, "studio-settings");
        await selectOption(app, "studio-pov", mode);
        if (mode !== "omniscient") await selectOption(app, "studio-pov-entity", "e_luchen");
        await clickWindow(app, "studio-hide-panel");
        const result = await fromObservation(session, fold, label, passage);
        expect(result.scene?.pov?.mode).toBe(mode);
        checks.push(result);
      }
      expect(new Set(checks.map((check) => check.passage)).size).toBe(3);
      await openBook(app, other, "ch_rain");
      await waitIndexDisplay(app, "ready");
      expect(fs.readdirSync(path.join(other, "codex"))).toEqual([]);
      await selectFormal(app, entry);
      await clickWindow(app, "studio-open-draft");
      await selectOption(app, "studio-target-mode", "cursor");
      checks.push(await fromObservation(session, bell, "零实体跨章", door));
      expect(wires(app)).toHaveLength(8);
      expect([authorFiles(sample.book), authorFiles(other)]).toEqual(before);
      writeEvidence(session.phaseDir, "observations.json", { before, checks, originals: [fold + hiddenThought, bell + hiddenMemory] });
    });
  } finally {
    fs.rmSync(sample.scratch, { recursive: true });
  }
}, 120_000);
