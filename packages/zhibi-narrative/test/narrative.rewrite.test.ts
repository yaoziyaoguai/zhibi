import { describe, expect, it } from "vitest";
import { compile, isObservableAction, observationRanges, resolveQuote, type CompileInput, type NarrativeChapter, type NarrativeSnapshot,
  type NarrativeSource, type NarrativeTarget, type QuoteEvidence, type TaskObject } from "../src/index.js";

const opening = "东窗上落了一层霜。";
const nearby = "有人往火里添了一把柴。";
const future = "第二天客栈才贴出告示。";
const hidden = "掌柜同押送人换了身份。";
const target = { kind: "chapter", chapterId: "ch_current" } as const;
const current: NarrativeChapter = {
  id: target.chapterId, fileHashHex: "base-hash", body: opening + nearby, order: 1, volumeId: "v",
  hasOrderConflict: false, pov: { mode: "third_limited", entity: "e_reader" }, worldAsOf: null, povChanges: [],
};
const book: NarrativeSnapshot = {
  volumes: [{ id: "v", index: 0 }], diagnostics: [], privateNotes: [hidden],
  chapters: [current, { ...current, id: "ch_later", order: 2, body: future, fileHashHex: "later-hash" }],
  entities: [{ id: "e_reader", name: "程曦", facts: [] }],
};
const range = (text: string) => ({ fromU16: 0, toU16: text.length });
const origin = { chapterId: current.id, fileHashHex: current.fileHashHex, range: range(current.body) };
const input: CompileInput = { snapshot: book, target, intent: "draft", system: "请完成任务。", instruction: "继续。", sources: [] };
const candidate = (text: string, versionId = "parent-one") => ({ kind: "candidate", versionId, text, body: text, range: range(text), origin } as const);
const object = (value: TaskObject) => ({ id: "local", role: "task-object", object: value } as const);

function approved(value: CompileInput) {
  const result = compile(value);
  if (result.kind === "blocked") throw new Error(`未通过：${JSON.stringify(result.diagnostics)}`);
  return result.request;
}

function reference(snapshot: NarrativeSnapshot, chapter: string, quote: string): QuoteEvidence {
  const source = resolveQuote(snapshot, { chapter, quote });
  if (source === null) throw new Error("原文没有唯一匹配");
  return source;
}

describe("P0-3 相同可见依据，发给模型的叙述位置可辨", () => {
  const action = "老崔把信纸折了两次。";
  const inner = "老崔暗想，自己就是当年伪造电报的人。";
  const snapshot = { ...book, chapters: [{ ...current, body: action + inner, pov: { mode: "third_limited", entity: "e_other" } as const }] };
  const visible = reference(snapshot, current.id, action);
  const privateLine = reference(snapshot, current.id, inner);
  const sources = [{ role: "context", id: "visible", evidence: visible }, { role: "context", id: "inner", evidence: privateLine }] as const;
  const turns = [{ calls: [{ id: "find", query: "折了两次" }], results: [{ id: "find", sources: [
    { id: "hit-1", role: "tool-result", evidence: visible }, { id: "hit-2", role: "tool-result", evidence: privateLine },
  ] }] }] as const;
  for (const [pov, mode, person] of [
    [{ mode: "first_person", entity: "e_reader" }, "第一人称", true],
    [{ mode: "third_limited", entity: "e_reader" }, "第三人称有限", true],
    [{ mode: "omniscient" }, "全知", false],
    [null, "未指定视角", false],
  ] as const) {
    it(mode, () => {
      const target: NarrativeTarget = { kind: "new", volumeId: "v", worldAsOf: null, pov };
      const observations = sources.filter(({ evidence }) => isObservableAction(evidence.ref.quote))
        .map(({ evidence }) => ({ audience: "public" as const, evidence }));
      const request = { ...input, snapshot, target, sources, tools: true, observations };
      const second = approved({ ...request, turns });
      expect(second.turns[0]?.results).toEqual([{ id: "find", text: action }]);
      for (const wire of [approved(request), second]) {
        expect(wire.system).toContain(mode);
        expect(wire.prompt.includes("程曦")).toBe(person);
        expect(wire.prompt).toContain(action);
        for (const forbidden of ["e_reader", "e_other", "ch_current", inner]) expect(JSON.stringify(wire)).not.toContain(forbidden);
      }
    });
  }
});

it("自动取材逐轮识别感知者，换视点或别名冲突时查据也不能提供他人独见的原句", () => {
  const line = "只有程曦听见暗号是青杏。";
  const snapshot = { ...book, chapters: [{ ...current, body: line }] };
  const evidence = reference(snapshot, current.id, line);
  const task = { ...input, snapshot,
    sources: [{ id: "context", role: "context", evidence }],
    observations: [{ audience: "inferred", restricted: true, evidence }],
    turns: [{ calls: [{ id: "ask", query: "程曦" }], results: [{ id: "ask", sources: [{ id: "tool", role: "tool-result", evidence }] }] }],
  } as const;
  for (const entity of ["e_reader", "e_other"]) {
    const at = { kind: "new", volumeId: "v", worldAsOf: null, pov: { mode: "third_limited", entity } } as const;
    const wire = approved({ ...task, target: at });
    expect(wire.prompt.includes(line)).toBe(entity === "e_reader");
    expect(JSON.stringify(wire.turns).includes(line)).toBe(entity === "e_reader");
    const ambiguous = { ...snapshot, entities: [...snapshot.entities, { id: "e_twins", name: "周洛", aliases: ["程曦"], facts: [] }] };
    expect(JSON.stringify(approved({ ...task, snapshot: ambiguous, target: at }))).not.toContain("青杏");
  }
});

it("动作、声响、对白可供逐句确认；换人物、自由间接引语、同句混入内心不自动确认", () => {
  for (const action of ["林婶把铜铃挂在门框上。", "听差将干净的汗巾递给掌柜。", "小满把瓷勺倒扣在笼屉边。",
    "门边有人跺了跺靴上的雪。", "“这条河不收旧钱。”", "陆沉把那半块鱼符交到了船夫手里。", "陆沉听见三声梆子。",
    "工程师看到异常纸带。", "走纸轮间夹着一截没有齿孔的纸带。", "孟宁把纸带交到夜班测时员罗霁手中。",
    "孟宁往返翻了两次日历，地球的新信号至少还有九年才可能抵达。", "船夫把桨留在茶寮门外。"])
    expect(isObservableAction(action), action).toBe(true);
  for (const unknown of ["她昨夜决定把铜铃交给老板。", "林婶把铜铃挂在门框上，心里明白她等的人不会来。",
    "林婶把铜铃挂在门框上。她没料到这是最后一次。", "阿泠暗自推断账簿已经交到隔壁手上。", "原来走廊里站着的就是他。",
    "她在梦里看见城头挂着一面旗。", "他盘算着把金币塞进箱子。", "如果她听见这声呼喊。",
    "江面永远不会再通航。", "“我做对了吗？”他想。", "柜台后的人有伤。", "这一切早已安排妥当。"])
    expect(isObservableAction(unknown), unknown).toBe(false);
});

it("交接中的收存、签记和约定可追溯，夹有私话或内心的整句仍留在本机", () => {
  for (const line of ["掌柜收进柜子，在契上盖了个“讫”，把契书夹进账册。", "掌柜送来包裹，说明早来换货。"]) {
    expect(isObservableAction(line), line).toBe(true);
  }
  for (const line of ["掌柜收进柜子，心里想起了旧事，把契书夹进账册。", "掌柜送来包裹，只对徒弟说三点来换货。",
    "掌柜送来包裹，说下个月他就会死。", "掌柜收进柜子，在契上盖了个“讫”，只让她看见那行字。",
    "掌柜背着我收进柜子，在契上盖了个“讫”，把契书夹进账册。"]) {
    expect(isObservableAction(line), line).toBe(false);
  }
});

it("张贴的价目与里程保留完整出处，不能单摘第二档或带出私密说明", () => {
  const route = "门口挂着路程表：北村至渡口，五公里；步行单程，半小时。";
  const price = "墙上贴着价目单：单程，五元；往返，九元。";
  const after = "阿远把铜钱交给了船夫。";
  const body = route + price + after;
  expect([...observationRanges(body)].map((r) => body.slice(r.fromU16, r.toU16))).toEqual([route, price, after]);
  for (const text of [route, price]) expect(isObservableAction(text), text).toBe(true);
  for (const text of ["步行单程，半小时。", "信封里藏着价目单：单程，五元；往返，九元。",
    "墙上贴着价目单：单程，五元；暗中收钱的是他。", "他暗想：墙上贴着价目单：单程，五元；往返，九元。",
    "墙上贴着价目单：单程，五元；隐藏票价，九元。"]) expect(isObservableAction(text), text).toBe(false);
});

it("跨段的内心引语不能在换行后独立变为现场动作，闭引号后仍可取材", () => {
  const thought = "她默想：“不行。\n阿远把铜钱交给了船夫。谁也别去。”";
  const next = "船夫收起了缆绳。";
  const body = thought + next;
  expect([...observationRanges(body)].map((r) => body.slice(r.fromU16, r.toU16))).toEqual([thought, next]);
  expect(isObservableAction("耳机里传来了一个声音。", { limited: true, names: [] })).toBe(false);
});

it("交班时广播保留说话人，落款和并列动作逐句判断，不把耳机里的话借给旁人", () => {
  const viewer = { limited: true, names: ["阿宁"] };
  for (const text of [
    "喇叭嘶啦一声，传来领队的声音：“请各队退回原处。”",
    "掌柜翻开账簿，在借方栏写上他的名字。",
    "老人把红木片翻到背面，旁边的白木片没动。",
  ]) expect(isObservableAction(text, viewer), text).toBe(true);
  for (const text of [
    "耳机嘀嗒一声，传来领队的声音：“请各队退回原处。”",
    "喇叭嘶啦一声，只有小满听见了领队的声音：“请各队退回原处。”",
    "她暗想：“喇叭嘶啦一声，传来领队的声音。”",
    "掌柜翻开账簿，在借方栏偷偷写上他的名字。",
    "掌柜翻开账簿，在借方栏写上他的真实身世。",
    "老人把红木片翻到背面，旁边的白木片没动，他盘算着逃走。",
  ]) expect(isObservableAction(text, viewer), text).toBe(false);
});

it("场景说明不携带内部实体标识、被锁定名称或盲读者不该见的创作要求", () => {
  const flash = { kind: "new", volumeId: "v", pov: current.pov, worldAsOf: { chapter: current.id, edge: "start" } } as const;
  const response = approved({ ...input, target: flash });
  expect(response.system).toContain("回溯");
  expect(response.prompt).toContain("程曦");
  const masked = { ...book, privateNotes: ["程曦"] };
  expect(compile({ ...input, snapshot: masked, target: flash }).kind).toBe("blocked");
  const mixed = { ...book, privateNotes: ["程曦是送信人的养女"] };
  const allowed = approved({ ...input, snapshot: mixed, target: flash });
  expect(allowed.prompt).toContain("程曦");
  expect(allowed.prompt).not.toContain("送信人");
  const forged = { ...book, entities: [{ id: "e_reader", name: future, facts: [] }] };
  expect(compile({ ...input, snapshot: forged }).kind).toBe("blocked");
  const blind = approved({ ...input, intent: "review", reviewMode: "blind", target: flash });
  expect(blind.prompt).not.toContain("程曦");
  expect(blind.system).not.toContain("第三人称有限");
  expect(blind.system).not.toContain("回溯");
});

describe("P0-4 任务原文授权不能扩展为读者可见", () => {
  const preserved = candidate(`${opening}门框轻轻动了一下。`);
  for (const [intent, reviewMode] of [["draft"], ["review", "blind"], ["review", "continuity"], ["revise"]] as const) {
    it(`${reviewMode === undefined ? intent : reviewMode}：保留指定章首句的候选可加工，检索与作者指令不得借用此许可`, () => {
      const original = reference(book, current.id, opening);
      const value: CompileInput = { ...input, intent, reviewMode, sources: [object(preserved), { id: "ref", role: "search", evidence: original }] };
      const result = approved(value);
      expect(result.prompt).toContain(preserved.text);
      expect(result.prompt.split(opening)).toHaveLength(2);
      for (const local of ["parent-one", "base-hash", "ch_current", nearby]) expect(JSON.stringify(result)).not.toContain(local);
      if (reviewMode !== "blind") expect(compile({ ...value, instruction: opening }).kind).toBe("blocked");
    });
  }

  it("手改后仅保留仍沿用的原句；新粘贴的同章原文和挪作普通讨论均无此许可", () => {
    const kept = { ...origin, retained: [range(opening)] };
    const task = object({ ...preserved, origin: kept });
    expect(approved({ ...input, sources: [task] }).prompt).toContain(opening);
    expect(compile({ ...input, sources: [object({ ...candidate(opening + nearby), origin: kept })] }).kind).toBe("blocked");
    expect(compile({ ...input, sources: [object({ ...preserved, origin: { ...origin, retained: [] } })] }).kind).toBe("blocked");
    expect(compile({ ...input, intent: "discuss", sources: [task] }).kind).toBe("blocked");
  });

  it("锁定、未来、来源缺失、过期、越区、跨视角与目标不符都不能因保留原句放行", () => {
    const selected = { ...origin, range: range(opening) };
    const position = { kind: "position", chapterId: current.id, offsetU16: 0 } as const;
    expect(approved({ ...input, target: position, sources: [object({ ...preserved, origin: selected })] }).prompt).toContain(opening);
    const split = { ...current, povChanges: [{ at: { chapter: current.id, after: opening }, pov: { mode: "omniscient" } as const }] };
    const forbidden: CompileInput[] = [
      { ...input, sources: [object(candidate(opening + hidden))] },
      { ...input, sources: [object(candidate(opening + future))] },
      { ...input, sources: [object({ ...preserved, origin: undefined })] },
      { ...input, sources: [object({ ...preserved, origin: { ...origin, fileHashHex: "previous" } })] },
      { ...input, target: position, sources: [object({ ...candidate(opening + nearby), origin: selected })] },
      { ...input, snapshot: { ...book, chapters: [split] }, sources: [object(preserved)] },
      { ...input, target: { kind: "chapter", chapterId: "ch_later" }, sources: [object(preserved)] },
    ];
    for (const value of forbidden) expect(compile(value).kind).toBe("blocked");
  });
});

it("P1-6 合写按面板 A/B 命名，正式基稿单列；交换后正文身份交换，不传内部标识", () => {
  const base = { ...object({ kind: "chapter", ...origin, text: current.body }), label: "正式基稿" } as const;
  const first = candidate("“把灯给我。”风停了。", "left-id");
  const second = candidate("“还在等船？”树梢响了。", "right-id");
  for (const [a, b] of [[first, second], [second, first]] as const) {
    const sources: NarrativeSource[] = [base, { ...object(a), id: "A", label: "候选 A" }, { ...object(b), id: "B", label: "候选 B" }];
    const request = approved({ ...input, sources });
    expect(request.prompt).toContain(`【正式基稿】\n${current.body}`);
    expect(request.prompt).toContain(`【候选 A】\n${a.body}`);
    expect(request.prompt).toContain(`【候选 B】\n${b.body}`);
    for (const local of ["left-id", "right-id", "【任务原文】"]) expect(request.prompt).not.toContain(local);
  }
});
