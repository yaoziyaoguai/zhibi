import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { mountV1Book, resolveBookQuote, type BookForeshadow, type BookIndex, type BookQuoteRef } from "@zhibi/book";
import { observationRanges } from "@zhibi/narrative";
import { analyzeProseStyle } from "../src/renderer/style-analyzer.js";
import { exactSpan, type AppendTarget, type OfficialTarget, type StudioCandidate, type StudioTaskInput } from "../src/shared/studio-contract.js";
import { studioCommand } from "../src/utility/studio-input.js";
import { chapterDocument, groundTask, type Grounded, type GroundingInput } from "../src/utility/studio-materials.js";
import { collectPriorStateEvidence } from "../src/utility/studio-state-index.js";
import { buildStyleRhythmGuidance, resolveEffectiveStyleId } from "../src/utility/studio-style-evidence.js";
import { collectCharacterVoiceAnchors } from "../src/utility/studio-voice.js";

const scratch: string[] = [];
afterEach(() => {
  for (const dir of scratch.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

function sample(bodies: string[], options: {
  cast?: boolean;
  pov?: Record<number, string>;
  threads?: BookForeshadow[];
  examples?: readonly BookQuoteRef[];
} = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "zhibi-voice-state-"));
  scratch.push(root);
  fs.mkdirSync(path.join(root, "manuscript/v1"), { recursive: true });
  fs.writeFileSync(path.join(root, "outline.yaml"), [
    "format: zhibi-book", "formatVersion: 1", "id: book_voice", "title: 渡口",
    "volumes: [{id: v1, title: 卷一}]", `foreshadows: ${JSON.stringify(options.threads ?? [])}`,
  ].join("\n"));
  for (const [i, body] of bodies.entries()) {
    const n = i + 1;
    const viewer = options.pov?.[n];
    const pov = viewer ? `pov: {mode: third_limited, entity: ${viewer}}\n` : "";
    fs.writeFileSync(path.join(root, `manuscript/v1/c${n}.md`), `---\nid: c${n}\ntitle: 第${n}章\norder: ${n}\n${pov}---\n${body}`);
  }
  if (options.cast) {
    fs.mkdirSync(path.join(root, "codex"));
    for (const [id, name, aliases] of [["jin", "阿锦", "[锦娘]"], ["qiao", "阿乔", "[]"], ["cui", "老崔", "[]"]]) {
      fs.writeFileSync(path.join(root, `codex/${id}.yaml`), `id: ${id}\nkind: character\nname: ${name}\naliases: ${aliases}\n`);
    }
  }
  if (options.examples) {
    fs.writeFileSync(path.join(root, "styles.yaml"),
      `profiles:\n  - id: s1\n    name: 渡口\n    directives: [少用比喻]\n    bannedTerms: []\n    examples: ${JSON.stringify(options.examples)}\n`);
  }
  const repo = mountV1Book(root);
  const listing = repo.list();
  expect(listing.diagnostics).toEqual([]);
  const chapters = listing.chapters.map(({ id }) => chapterDocument(repo, id));
  const previous = chapters.at(-1)!;
  const target: AppendTarget = { kind: "append", volumeId: "v1", volumeTitle: "卷一", title: "新章",
    previous: { chapterId: previous.id, title: previous.title, fileHashHex: previous.fileHashHex, checkoutToken: previous.checkoutToken! } };
  const official = (n: number): OfficialTarget => {
    const chapter = chapters[n - 1]!;
    return { kind: "chapter", chapterId: chapter.id, title: chapter.title, fileHashHex: chapter.fileHashHex,
      checkoutToken: chapter.checkoutToken!, editSeq: 0, editSessionId: "local", span: null };
  };
  const find = vi.fn<BookIndex["find"]>(async () => ({
    progress: { state: "ready", indexed: chapters.length, total: chapters.length }, notice: null, hits: [],
  }));
  const index: BookIndex = { find, close() {}, refresh() {} };
  const task: StudioTaskInput = { target, intent: "draft", expectedRevision: 0, instruction: "继续写。", profileId: "local", decisions: [] };
  const run = (changes: Partial<StudioTaskInput> = {},
    options: Partial<Pick<GroundingInput, "strict" | "parents" | "targetCandidate" | "relatedCandidateBodies" | "turns" | "budget">> = {}) => {
    const input: GroundingInput = {
      task: { ...task, ...changes, lenses: [] }, strict: false, edits: new Map(), privateNotes: [], parents: [], decisions: [],
      targetCandidate: null, history: null, optionMessage: null, planning: [], premises: [], priorPremises: [],
      changedLine: false, correction: false, opinion: null, system: "依据已核对的原文写作。", ...options,
    };
    return groundTask(repo, index, input);
  };
  return { chapters, listing, task, official, run, find };
}

function prompt({ compileResult }: Grounded) {
  expect(compileResult.kind).toBe("approved");
  if (compileResult.kind !== "approved") throw new Error(JSON.stringify(compileResult.diagnostics));
  return compileResult.request.prompt;
}

describe("审稿与样章例句", () => {
  it("只有返修、审稿能指定 candidate，另写用 parents", () => {
    const { task } = sample(["雨停了。"]);
    const candidate = { id: "a", version: 1 };
    const run = (changes: Partial<StudioTaskInput>) => studioCommand("run", { topicId: "topic", task: { ...task, ...changes } });
    for (const intent of ["discuss", "draft"] as const) {
      expect(() => run({ intent, candidate })).toThrow("候选稿操作对象无效");
    }
    for (const intent of ["revise", "review"] as const) {
      expect(run({ intent, candidate })).toMatchObject({ params: { task: { candidate } } });
    }
    expect(run({ parents: [candidate] })).toMatchObject({ params: { task: { parents: [candidate] } } });
  });

  it("未作操作对象的关联候选也隔离批注整句与分句，保留公开书签", async () => {
    const { run } = sample(["雨停了。锦娘走出门。"], { cast: true });
    const relatedCandidateBodies = [
      "灯灭了。\n%% 只有账房知道禁令\n%% 阿锦\n%% 锦娘\n%% 第1章",
      "门开了。\n  %% 红伞是暗号\r\n%% 留待后文，王叔弑君。\n%% 密道\n%% 甲\n%% e-\u0301灯",
    ];
    for (const literal of ["只有账房知道禁令", "红伞是暗号", "王叔弑君", "密道", "e-\u0301灯"]) {
      const { compileResult, object } = await run({ instruction: `别写出${literal}。` }, { relatedCandidateBodies });
      expect(object).toBeNull();
      expect(compileResult).toMatchObject({ kind: "blocked", manifest: [{ id: "instruction", reason: "locked-material" }] });
      expect(compileResult).not.toHaveProperty("request");
    }
    const instruction = "接着第1章写阿锦，甲叫她锦娘。";
    const safe = await run({ instruction }, { relatedCandidateBodies, turns: [
      { calls: [{ id: "call_1", query: "红伞是暗号" }], results: [{ id: "call_1", sources: [] }] },
    ] });
    expect(prompt(safe)).toContain(instruction);
    expect(safe.compileResult).toMatchObject({ request: { turns: [] } });
    expect(JSON.stringify(safe.compileResult)).not.toMatch(/%%|只有账房知道禁令|红伞是暗号|王叔弑君|密道/u);
  });

  it.each(["正式稿", "关联候选"])("P0-R3-02：未来章名与未公开别名不能豁免%s批注", async (source) => {
    const notes = "%% 第2章\n%% 锦娘";
    const { run, official } = sample(["雨停了。", source === "正式稿" ? notes : "锦娘走出门。"], { cast: true });
    const relatedCandidateBodies = source === "关联候选" ? [notes] : [];
    for (const term of ["第2章", "锦娘"]) {
      const result = await run({ target: official(1), instruction: `写出${term}。` }, { relatedCandidateBodies });
      expect(result.compileResult).toMatchObject({ kind: "blocked", manifest: [
        expect.objectContaining({ id: "instruction", reason: "locked-material" }),
      ] });
      expect(result.compileResult).not.toHaveProperty("request");
    }
  });

  it("直接取材时未作为操作对象的目标稿也不能经讨论指令回显", async () => {
    const { run, official } = sample(["雨停了。"]);
    const targetCandidate: StudioCandidate = {
      target: official(1), ref: { id: "a", version: 1 }, title: "新稿", text: "门开了。\n%% 密道",
      parents: [], decisions: [], runId: "r1", scene: {}, retained: [], replacement: null, at: 1,
    };
    const result = await run({ intent: "discuss", target: null, instruction: "别写出密 道。" }, { targetCandidate });
    expect(result.object).toBeNull();
    expect(result.compileResult).toMatchObject({ kind: "blocked", manifest: [{ id: "instruction", reason: "locked-material" }] });
  });

  it("关联稿中的短秘密不能借显式选择的正式原文出站", async () => {
    const quote = "船夫走进密道。";
    const { chapters, run } = sample([quote]);
    const sources = [{ chapter: "c1", fileHashHex: chapters[0]!.fileHashHex, quote, prefix: "", suffix: "" }];
    // 无卡叙述本就排除「密道」，用全知场景单独验证批注保护。
    const scene = { pov: { mode: "omniscient" } } as const;
    expect(prompt(await run({ sources, scene }))).toContain(quote);
    const { compileResult } = await run({ sources, scene }, { relatedCandidateBodies: ["门开了。\n%% 密道"] });
    expect(compileResult).toMatchObject({ kind: "blocked", manifest: [{ role: "search", reason: "locked-material" }] });
    expect(compileResult).not.toHaveProperty("request");
  });

  it("另写、双稿合写和候选选区返修都阻断候选新增的私密行", async () => {
    const { run, official } = sample(["雨停了。"]);
    const target = official(1);
    const parent: StudioCandidate = {
      target, ref: { id: "a", version: 2 }, title: "新稿", text: "灯灭了。\n%% 只有账房知道禁令\n门开了。",
      parents: [], decisions: [], runId: "r1", scene: {}, retained: [], replacement: null, at: 1,
    };
    const clean = { ...parent, ref: { id: "b", version: 1 }, text: "窗纸动了动。" };
    const span = exactSpan(parent.text, parent.text.indexOf("账房"), parent.text.length);
    const results = [
      await run({ target, parents: [parent.ref] }, { parents: [parent] }),
      await run({ target, parents: [clean.ref, parent.ref] }, { parents: [clean, parent] }),
      await run({ target, intent: "revise", candidate: parent.ref, span }, { targetCandidate: parent }),
    ];
    for (const { compileResult, preview } of results) {
      expect(compileResult).toMatchObject({ kind: "blocked", manifest: [{ role: "task-object", reason: "locked-material" }] });
      expect(compileResult).not.toHaveProperty("request");
      expect(preview.blocked).toBe(true);
      expect(JSON.stringify(preview.materials)).not.toMatch(/%%|账房知道禁令/u);
    }
  });

  it("选区、章尾和显式引文裁掉两侧批注，保留能唯一定位的邻文", async () => {
    const line = "船夫放下了竹篙。";
    const body = `  %% 上方秘密\n灯亮了。${line}雨停了。\n%% 下方秘密`;
    const { run, official, chapters } = sample([body]);
    const start = body.indexOf(line);
    const span = exactSpan(body, start, start + line.length);
    const target = { ...official(1), span };
    const source = { chapter: "c1", fileHashHex: chapters[0]!.fileHashHex, quote: line, prefix: span.prefix, suffix: span.suffix };
    for (const result of [await run({ target, intent: "revise" }), await run({ target, intent: "review" }),
      await run(), await run({ sources: [source] })]) {
      expect(prompt(result)).toContain(line);
      const ref = result.preview.materials.find((item) => item.text === line)?.source;
      expect(ref).toMatchObject({ quote: line, prefix: "灯亮了。", suffix: "雨停了。\n" });
      expect(resolveBookQuote(body, ref!)).toEqual({ fromU16: span.from, toU16: span.to });
      expect(JSON.stringify(result.preview.materials)).not.toMatch(/%%|上方秘密|下方秘密/u);
    }
  });

  it("去掉批注后重复的原句不能作为连续来源或章尾引文", async () => {
    const line = "雨停了。";
    const body = `%% 甲\n${line}\n%% 乙\n${line}\n%% 丙`;
    const { run, official } = sample([body]);
    const start = body.indexOf(line);
    const target = { ...official(1), span: exactSpan(body, start, start + line.length) };
    const selected = await run({ target, intent: "revise" });
    expect(prompt(selected)).toContain(line);
    expect(selected.preview.materials).toMatchObject([{ text: line, source: null }]);
    expect(prompt(await run())).not.toContain(line);
  });

  it("F01 桌面三种审稿入口都拒绝局部私密行", async () => {
    const body = "雨停了。\n%% 红伞是暗号\n她收起伞。";
    const { run, official } = sample([body]);
    for (const reviewMode of ["blind", "continuity", "facts"] as const) {
      const target = { ...official(1), span: exactSpan(body, 8, 13) };
      await expect(run({ target, intent: "review", reviewMode })).rejects.toThrow(/私密批注/u);
      const whole = await run({ target: official(1), intent: "review", reviewMode });
      expect(prompt(whole)).toContain("雨停了。\n她收起伞。");
      expect(prompt(whole)).not.toContain("红伞是暗号");
      expect(JSON.stringify(whole.preview.materials)).not.toContain("红伞是暗号");
    }
  });

  it("F02 引入语、多句对白与闭合引号整体通过编译，只对本轮准入的两条样章计算节奏", async () => {
    const first = "阿锦低声说：“你听。风把旧木门吹得直响！”";
    const second = "掌柜问道：「这盏灯，究竟是为哪位客人留的？」";
    const bodies = [`天色暗了。  ${first}门开了。\n%% 幕后记事`, second];
    const { examples } = analyzeProseStyle(bodies.map((body, i) => ({ chapterId: `c${i + 1}`, body })));
    expect(examples.map(({ quote }) => quote)).toEqual([first, second]);
    for (const [i, ref] of examples.entries()) {
      expect([...observationRanges(bodies[i]!)].some(({ fromU16, toU16 }) =>
        bodies[i]!.slice(fromU16, toU16).trim() === ref.quote)).toBe(true);
    }
    for (const body of ["阿锦低声说：“明天一早我们就出发去渡口。", "明天一早我们就出发去渡口找他。”"]) {
      expect(analyzeProseStyle([{ chapterId: "c1", body }]).examples).toEqual([]);
    }
    const { run, find, listing, task, chapters } = sample([...bodies, "天亮了。"], { examples });
    expect(resolveEffectiveStyleId(listing, task, null, null)).toBe("s1");
    expect(resolveEffectiveStyleId({ ...listing, styles: { ...listing.styles, healthy: false } }, task, null, null)).toBeUndefined();
    const official = { ...chapters[0]!, styleId: "official" };
    const previous = { ...chapters[1]!, styleId: "previous" };
    expect(resolveEffectiveStyleId(listing, task, null, previous)).toBe("previous");
    expect(resolveEffectiveStyleId(listing, task, official, previous)).toBe("official");
    expect(resolveEffectiveStyleId(listing, { ...task, scene: { styleId: "chosen" } }, official, previous)).toBe("chosen");
    // “究竟是”命中无卡模式的“竟是”保密规则，不能借节奏统计绕过视角检查。
    const limited = prompt(await run());
    expect(limited).toContain(first);
    expect(limited).not.toContain(second);
    expect(limited).not.toContain("中位句长");
    const scene = { pov: { mode: "omniscient" } } as const;
    const full = await run({ scene });
    expect(prompt(full)).toContain(`【文风例句】\n${first}`);
    expect(prompt(full)).toContain(`【文风例句】\n${second}`);
    expect(prompt(full)).toContain("中位句长约");
    expect(buildStyleRhythmGuidance(["风起。", "渡船靠岸。"])).toContain("约 3 字");
    const omitted = full.preview.materials.find((item) => item.text === second)!.key;
    const reduced = prompt(await run({ scene, omitted: [omitted] }));
    expect(reduced).not.toContain(second);
    expect(reduced).not.toContain("中位句长");
    expect(find).not.toHaveBeenCalled();
  });
});

describe("角色原声", () => {
  it.each([
    "阿锦说：“今夜风大。”船夫答：“快收帆。”",
    "阿锦说：“今夜风大。”船夫低声回道。",
    "阿锦说：“今夜风大”，船夫答：「好」",
    "阿锦说：“今夜风大”，旁人冷笑。",
    "阿锦说：“今夜风大”，他低声回道。",
    "阿锦说：“明日我去渡口”，船夫：『你别来这里。』",
    "阿锦说：“明日我去渡口”，船夫：‘你别来这里。’",
    '阿锦说：“明日我去渡口”，船夫："你别来这里。"',
    "阿锦说：“明日我去渡口”，『好』",
    "阿锦说：“明日我去渡口”，船夫：你别来这里。",
    "阿锦说：“明日我去渡口。”旁人：你别来这里。",
    "阿锦说：“明日我去渡口”，阿乔：你别来这里。",
    "旁人: “明日我去渡口”，阿锦冷笑。",
    "阿锦说：“明日我去渡口”，你别来这里』",
  ])("拒绝复合对白和未登记的发言人 %s", (body) => {
    const { chapters, listing } = sample([body], { cast: true });
    expect(collectCharacterVoiceAnchors({ chapters, entities: listing.entities, targetIndex: 1,
      povEntity: "jin", instruction: "", context: "" })).toEqual([]);
  });

  it("复合引导词和后置署名可用，台词里的发言动词不参与归属", () => {
    const lines = ["阿锦低声道：“他说今夜风大。”", "「有胆你就试试」，阿锦冷笑。"];
    const { chapters, listing } = sample([lines.join("\n")], { cast: true });
    const anchors = collectCharacterVoiceAnchors({ chapters, entities: listing.entities, targetIndex: 1,
      povEntity: "jin", instruction: "", context: "" });
    expect(anchors.map(({ ref }) => ref.quote)).toEqual(lines);
  });

  it.each([
    "阿锦低声道：“……”",
    "“……”，阿锦冷笑。",
    "阿锦低声道：『他说：今夜风大。』",
    "阿锦问：‘明早几时开船？’",
    '阿锦说："明早就开船。"',
    "锦娘：“有胆你就试试”，阿锦冷笑。",
  ])("保留单人对白、停顿和同一人的别名署名 %s", (body) => {
    const { chapters, listing } = sample([body], { cast: true });
    const anchors = collectCharacterVoiceAnchors({ chapters, entities: listing.entities, targetIndex: 1,
      povEntity: "jin", instruction: "", context: "" });
    expect(anchors.map(({ ref }) => ref.quote)).toEqual([body]);
  });

  it("章尾和原声命中同一句时仍可选作接续起点，受话人不能冒充说话人", async () => {
    const line = "阿锦说：“我先去渡口等你。”";
    const { run } = sample([`船夫对阿锦说：“带我过河吧。”${line}`], { cast: true });
    const task = { instruction: "继续写阿锦。", continuation: true } as const;
    const result = await run(task);
    expect(result.preview.materials.filter((item) => item.label.endsWith("角色原声"))).toMatchObject([
      { text: line, handoff: "tail", removable: true },
    ]);
    const pickup = result.preview.materials.find((item) => item.text === line)!.key;
    const selected = await run({ ...task, pickup });
    expect(prompt(selected).split(line)).toHaveLength(2);
    expect(selected.preview.materials[0]).toMatchObject({ text: line, handoff: "tail" });
  });

  it("只选前文有单一发言人的完整对白，别名可用，跨 POV、批注和未来章不出站", async () => {
    const first = "锦娘低声说：“桥下的灯还亮着。”";
    const second = "阿锦问：「渡船何时才靠岸？」";
    const ambiguous = "阿锦说：“我要上船”，阿乔答：“那就快走。”";
    const privateLine = "阿锦说：“绝不能让她上船。”";
    const future = "阿锦说：“到了河对岸再开箱。”";
    const { run, official, listing, chapters } = sample([
      `${first}\n%% ${privateLine}\n${ambiguous}“这句话没有署名。”`, second, "夜色沉沉。", "阿锦抬手。", future,
    ], { cast: true, pov: { 1: "jin", 2: "jin", 4: "jin" } });
    const scene = { chapters, entities: listing.entities, targetIndex: 3, instruction: "", context: "", povEntity: "jin" };
    const anchors = collectCharacterVoiceAnchors(scene);
    expect(anchors.map((item) => item.ref.quote)).toEqual([first, second]);
    for (const anchor of anchors) {
      const chapter = chapters.find((doc) => doc.id === anchor.ref.chapter)!;
      expect(resolveBookQuote(chapter.body, anchor.ref)).toEqual(anchor.range);
      expect(JSON.stringify(anchor.ref)).not.toContain(privateLine);
    }
    expect(collectCharacterVoiceAnchors({ ...scene, povEntity: undefined })).toEqual([]);
    const target = official(4);
    const same = await run({ target });
    expect(same.preview.materials.filter((item) => item.label.endsWith("角色原声")).map((item) => item.label))
      .toEqual(["《第1章》角色原声", "《第2章》角色原声"]);
    expect(prompt(same)).toContain(`【角色原声例句】\n${first}`);
    expect(prompt(same)).toContain(second);
    for (const line of [ambiguous, privateLine, future]) expect(prompt(same)).not.toContain(line);
    const cross = await run({ instruction: "写锦娘的回答。", scene: { pov: { mode: "third_limited", entity: "qiao" } } });
    expect(prompt(cross)).not.toContain(first);
    expect(prompt(cross)).not.toContain(second);
    expect(cross.compileResult.manifest.some((item) => item.role === "voice-example" && item.reason === "unverified-visibility")).toBe(true);
    const blind = await run({ intent: "review", reviewMode: "blind", target });
    expect(prompt(blind)).not.toContain(first);
    expect(blind.compileResult.manifest.some((item) => item.role === "voice-example")).toBe(false);
  });

  it("每次最多两人，每人取最近两句，保留原句顺序和唯一邻文", () => {
    const lines = ["阿锦", "阿乔", "老崔"].flatMap((name) =>
      ["今天", "明早", "后天"].map((time) => `${name}道：“${time}开船去渡口。”`));
    const { chapters, listing } = sample([lines.join("")], { cast: true });
    const selected = collectCharacterVoiceAnchors({ chapters, entities: listing.entities, targetIndex: 1,
      povEntity: "jin", instruction: "阿乔上船。", context: "老崔" });
    expect(selected.map((item) => item.ref.quote)).toEqual([lines[1], lines[2], lines[4], lines[5]]);
    expect(selected[0]?.ref.prefix).toContain(lines[0]);
  });

  it("单章普通取材新增早段原声时，保留章末并遵守十二条引文上限", async () => {
    const voice = "阿锦说：“桥边还有一条船。”";
    const tail = "船夫把桨放下。";
    const { run } = sample([voice + Array.from({ length: 16 }, (_, i) => `第${i}盏灯灭了。`).join("") + tail], { cast: true });
    const result = await run({ instruction: "让阿锦接话。" });
    expect(prompt(result)).toContain(voice);
    expect(prompt(result)).toContain(tail);
    expect(result.preview.materials.filter((item) => item.source?.chapter === "c1").length).toBeLessThanOrEqual(12);
  });
});

describe("前文状态与伏笔", () => {
  it("保留书仓允许的伏笔 ID，拒绝首尾空白、控制字符、孤立代理项与重复项", () => {
    const ids = ["红绳", "红 绳", ".", "..", "绳".repeat(130)];
    const { task, listing } = sample(["雨停了。"], {
      threads: ids.map((id) => ({ id, note: "待收", plantedAt: { chapter: "c1", edge: "end" } })),
    });
    const run = (weaveForeshadowIds: string[]) => studioCommand("run", { topicId: "topic", task: { ...task, weaveForeshadowIds } });
    expect(listing.book.foreshadows.map(({ id }) => id)).toEqual(ids);
    expect(run(ids)).toMatchObject({ params: { task: { weaveForeshadowIds: ids } } });
    for (const id of ["", " 红绳", "红绳 ", "红\t绳", "红\u007f绳", "红\ud800绳"]) {
      expect(() => run([id])).toThrow("伏笔 ID无效");
    }
    expect(() => run(["红 绳", "红 绳"])).toThrow("重复的推进伏笔");
  });

  it("中文伏笔 ID 可经命令选中，预算只够基础请求时阻断，显式移除后可发送", async () => {
    const plant = "黑猫蹲在檐下，脖子上系着一根红绳。";
    const { task, run, official } = sample([plant, "雨停了。", "灯亮了。"], {
      threads: [{ id: "红绳", note: "失踪者的信物", plantedAt: { chapter: "c1", after: plant } }],
    });
    const target = official(3);
    const selected = { ...task, target, weaveForeshadowIds: ["红绳"] };
    expect(studioCommand("run", { topicId: "topic", task: selected })).toMatchObject({
      params: { task: { weaveForeshadowIds: ["红绳"] } },
    });
    const plain = await run({ target });
    expect(prompt(plain)).not.toContain(plant);
    if (plain.compileResult.kind !== "approved") throw new Error("基础请求未获准");
    const budget = { maxTokens: Buffer.byteLength(JSON.stringify(plain.compileResult.request)) };
    const full = await run(selected);
    expect(prompt(full)).toContain(plant);
    const { key, source } = full.preview.materials.find((item) => item.text === plant)!;
    const duplicate = await run({ ...selected, sources: [source!], reviewedMaterials: [key] }, { strict: true });
    expect(prompt(duplicate).split(plant)).toHaveLength(2);
    expect(duplicate.preview.materials.filter((item) => item.key === key)).toHaveLength(1);
    const tight = await run(selected, { budget });
    expect(tight.compileResult.kind).toBe("blocked");
    expect(tight.compileResult.manifest).toContainEqual(expect.objectContaining({ id: key, state: "blocked", reason: "budget" }));
    expect(tight.preview.notices).toContainEqual(expect.stringContaining("上下文额度"));
    expect(prompt(await run({ ...selected, omitted: [key] }, { budget }))).not.toContain(plant);
  });

  it("仅织入选中的未收公开铺垫，私密、已收、未来和未知伏笔不进入请求", async () => {
    const plant = "黑猫蹲在檐下，脖子上系着一根红绳。";
    const hidden = "黑猫的主人穿白衣。";
    const privatePlan = "红绳标记着失踪的三皇子";
    const settled = "铜铃响了两声。";
    const other = "石桥缺了一角。";
    const future = "一只白鸽落在窗前。";
    const threads: BookForeshadow[] = [
      { id: "cat", note: privatePlan, plantedAt: { chapter: "c1", after: "脖子上系着" } },
      { id: "owner", note: "夜里再点明身份", plantedAt: { chapter: "c1", after: hidden } },
      { id: "bell", note: "老僧给了信号", plantedAt: { chapter: "c1", after: settled }, resolvedAt: { chapter: "c2", edge: "end" } },
      { id: "bridge", note: "桥下有密室", plantedAt: { chapter: "c1", edge: "end" } },
      { id: "bird", note: "消息已经送出", plantedAt: { chapter: "c4", after: future } },
    ];
    const { run, official, find } = sample([`${plant}\n%% ${hidden}\n${settled}${other}\n`, "雨停了。", "船上空无一人。", future], { threads });
    const task = { target: official(3), continuation: true } as const;
    const plain = await run(task);
    expect(plain.preview.openThreads).toEqual([privatePlan, "夜里再点明身份", "桥下有密室"]);
    expect(plain.preview.openThreadItems).toEqual([
      { id: "cat", note: privatePlan, hasPublicPlant: true },
      { id: "owner", note: "夜里再点明身份", hasPublicPlant: false },
      { id: "bridge", note: "桥下有密室", hasPublicPlant: true },
    ]);
    expect(prompt(plain)).not.toContain(plant);
    const weaveForeshadowIds = ["cat", "owner", "bell", "bird", "unknown"];
    const woven = await run({ ...task, weaveForeshadowIds });
    expect(prompt(woven)).toContain(`【前文状态与待兑现线索】\n${plant}`);
    const source = woven.preview.materials.find((item) => item.text === plant)!;
    expect(source).toMatchObject({ label: "《第1章》前文状态", removable: true });
    const outbound = JSON.stringify(woven.compileResult);
    for (const secret of [hidden, settled, other, future, ...threads.map(({ note }) => note)]) {
      expect(outbound).not.toContain(secret);
      expect(JSON.stringify(woven.preview.materials)).not.toContain(secret);
    }
    expect(prompt(await run({ ...task, weaveForeshadowIds, omitted: [source.key] }))).not.toContain(plant);
    const blind = await run({ target: task.target, intent: "review", reviewMode: "blind", weaveForeshadowIds });
    expect(prompt(blind)).not.toContain(plant);
    expect(blind.preview.openThreadItems).toBeUndefined();
    expect(find).not.toHaveBeenCalled();
  });

  it("能定位到异视角铺垫也不授予使用权", async () => {
    const plant = "阿锦把铜扣放回桌面。";
    const { run } = sample([plant, "灯灭了。"], { cast: true, pov: { 1: "jin" },
      threads: [{ id: "button", note: "皇后的信物", plantedAt: { chapter: "c1", after: plant } }] });
    const woven = await run({ continuation: true, weaveForeshadowIds: ["button"], scene: { pov: { mode: "third_limited", entity: "qiao" } } });
    expect(woven.preview.openThreadItems).toEqual([{ id: "button", note: "皇后的信物", hasPublicPlant: false }]);
    expect(prompt(woven)).not.toContain(plant);
    expect(prompt(woven)).not.toContain("皇后的信物");
  });

  it("无卡书在三章之前找回借枪与欠条，上一章只补章尾之外，随哈希与时点重算", async () => {
    const gun = "船夫借走了老周的手枪。";
    const debt = "老周在欠条上写下三日为限。";
    const wound = "船夫包扎了手臂。";
    const arrival = "客船抵达西岸。";
    const rift = "两家当场决裂。";
    const tail = "渡口落了锁。";
    const bodies = [`${gun}\n%% 阿七中毒了。\n${debt}`, wound + arrival, rift + tail];
    const { run, find, chapters, listing } = sample(bodies);
    const result = await run({ instruction: "接着追查手枪和欠条。" });
    const state = result.preview.materials.filter((item) => item.label.endsWith("前文状态"));
    expect(state.map((item) => item.text)).toEqual([gun, debt, wound, arrival]);
    expect(state[0]).toMatchObject({ label: "《第1章》前文状态", removable: true, sourceOffset: 0 });
    expect(prompt(result)).toContain(`【前文状态与待兑现线索】\n${gun}`);
    expect(prompt(result)).not.toContain("阿七中毒了");
    expect(result.preview.materials.filter((item) => item.text === rift)).toMatchObject([{ label: "《第3章》原文" }]);
    const scene = { chapters, entities: listing.entities, targetIndex: 3, tailStart: rift.length, context: "", instruction: "欠条" };
    expect(collectPriorStateEvidence(scene).map((item) => item.ref.quote)).toEqual([gun, debt, wound, arrival, rift]);
    expect(collectPriorStateEvidence({ ...scene, chapters: [chapters[0]!], targetIndex: 1 })).toEqual([]);
    const past = await run({ scene: { worldAsOf: { chapter: "c1", after: gun } } });
    expect(prompt(past)).toContain(gun);
    for (const line of [debt, wound, arrival, rift]) expect(prompt(past)).not.toContain(line);
    const strict = await run({ reviewedMaterials: [state[1]!.key], omitted: [state[0]!.key] }, { strict: true });
    expect(prompt(strict)).toContain(debt);
    for (const line of [gun, wound, arrival]) expect(prompt(strict)).not.toContain(line);
    const edited = sample(["老周收起银票。", "夜色深了。", tail]);
    const revised = await edited.run();
    expect(prompt(revised)).toContain("老周收起银票。");
    expect(prompt(revised)).not.toContain(gun);
    expect(find).not.toHaveBeenCalled();
    expect(edited.find).not.toHaveBeenCalled();
  });

  it.each([
    ["超长段", "潮声".repeat(350) + "。"],
    ["私密批注", "%% " + "阿七中毒了。".repeat(120)],
  ])("上一章章尾仅有%s时，仍从章首提取前文状态", async (_kind, ending) => {
    const gun = "船夫借走了老周的手枪。";
    const debt = "老周在欠条上写下三日为限。";
    // 让章尾的六千字窗口从长段中间开始，换行后只剩不可摘录的结尾。
    const { run } = sample(["雨停了。", `${gun}${debt}\n${"水声".repeat(3_000)}。\n${ending}`]);
    const result = await run({ continuation: true, instruction: "接着追查手枪和欠条。" });
    const state = result.compileResult.manifest.filter((item) => item.role === "state-evidence" && item.state === "included");
    expect(state.map((item) => item.text)).toEqual([gun, debt]);
    expect(result.preview.emptyHandoff).toBeUndefined();
    const request = prompt(result);
    expect(request).toContain(gun);
    expect(request).toContain(debt);
    expect(request).not.toMatch(/潮声|阿七中毒/u);
  });

  it("跨章状态最多六句，优先当前场景实体和指令关键词，不能跨视角放行", async () => {
    const gun = "船夫借走了手枪。";
    const promise = "锦娘答应等人。";
    const others = Array.from({ length: 8 }, (_, i) => `第${i}艘船抵达码头。`);
    const { chapters, listing, run } = sample([gun + promise + others.join(""), "天色暗了。"], { cast: true, pov: { 1: "jin" } });
    const scene = { chapters, entities: listing.entities, targetIndex: 2, tailStart: 0, instruction: "找手枪", context: "阿锦" };
    const selected = collectPriorStateEvidence(scene);
    expect(selected).toHaveLength(6);
    expect(selected.map((item) => item.ref.quote).slice(0, 2)).toEqual([gun, promise]);
    const cross = await run({ instruction: scene.instruction, scene: { pov: { mode: "third_limited", entity: "qiao" } } });
    expect(prompt(cross)).not.toContain(gun);
    expect(cross.compileResult.manifest.some((item) => item.role === "state-evidence" && item.reason === "unverified-visibility")).toBe(true);
  });
});
