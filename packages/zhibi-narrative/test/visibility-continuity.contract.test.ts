import { describe, expect, it } from "vitest";
import type { BookFact, BookPovSpec } from "@zhibi/book";
import {
  compile, resolveQuote,
  type CompileInput, type NarrativeChapter, type NarrativeSnapshot, type NarrativeTarget, type QuoteEvidence,
} from "../src/index.js";

function makeChapter(
  id: string,
  order: number,
  body: string,
  pov: BookPovSpec | null,
  extra?: Partial<Pick<NarrativeChapter, "povChanges" | "worldAsOf" | "note">>,
): NarrativeChapter {
  return {
    id,
    volumeId: "v1",
    order,
    body,
    pov,
    worldAsOf: null,
    povChanges: [],
    hasOrderConflict: false,
    fileHashHex: `hash_${id}`,
    ...extra,
  };
}

function quoteOf(snapshot: NarrativeSnapshot, chapter: string, quote: string): QuoteEvidence {
  const resolved = resolveQuote(snapshot, { chapter, quote });
  if (resolved === null) throw new Error(`未找到唯一原句：${chapter} -> ${quote}`);
  return resolved;
}

function runCompile(input: CompileInput) {
  const result = compile(input);
  if (result.kind !== "approved") throw new Error(`意外阻断：${JSON.stringify(result.diagnostics)}`);
  return result;
}

function compileInferred(
  snapshot: NarrativeSnapshot,
  target: NarrativeTarget,
  quotes: readonly { readonly id: string; readonly chapter: string; readonly text: string; readonly role?: "context" | "search" | "style-example" }[],
  options?: { readonly restricted?: boolean; readonly reviewMode?: "blind" | "continuity"; readonly intent?: CompileInput["intent"]; readonly omit?: readonly string[] },
) {
  const restricted = options?.restricted ?? (target.kind === "new" && target.pov !== null && target.pov.mode !== "omniscient");
  const resolved = quotes.map((item) => ({ ...item, evidence: quoteOf(snapshot, item.chapter, item.text) }));
  const input: CompileInput = {
    snapshot,
    target,
    intent: options?.intent ?? "draft",
    ...(options?.reviewMode === undefined ? {} : { reviewMode: options.reviewMode }),
    system: "请续写正文。",
    instruction: "继续。",
    tools: true,
    omit: options?.omit,
    sources: resolved.map((item) => ({ id: item.id, role: item.role ?? "context", evidence: item.evidence })),
    observations: resolved.map((item) => ({ evidence: item.evidence, audience: "inferred", restricted })),
    turns: [{
      calls: [{ id: "c_find", query: "查据" }],
      results: [{
        id: "c_find",
        sources: resolved.map((item, i) => ({ id: `tool_${i}`, role: "tool-result", evidence: item.evidence })),
      }],
    }],
  };
  return runCompile(input);
}

describe("Core-1 & Core-2：按来源段实际 POV、目标 POV 与事实授权准入", () => {
  const qiao: BookPovSpec = { mode: "third_limited", entity: "e_qiao" };
  const qiaoFirst: BookPovSpec = { mode: "first_person", entity: "e_qiao" };
  const jin: BookPovSpec = { mode: "third_limited", entity: "e_jin" };
  const jinFirst: BookPovSpec = { mode: "first_person", entity: "e_jin" };
  const omni: BookPovSpec = { mode: "omniscient" };

  const entities = [
    { id: "e_qiao", name: "阿乔", facts: [] as readonly BookFact[] },
    { id: "e_jin", name: "阿锦", facts: [] as readonly BookFact[] },
  ];

  it("同一已知视角（第一人称/第三人称有限及跨人称同人物）放行感知、内心决定、文风样章与查据，仍拦他人排他感知与别名歧义", () => {
    const seen = "我看见阿锦把钥匙塞进鞋底。";
    const heard = "我听见门外有人咳嗽。";
    const decision = "我心里一沉，决定今晚就离开。";
    const ownOnly = "只有我听见暗号是青杏。";
    const otherOnly = "只有阿锦听见暗号是白芍。";
    const ch1 = makeChapter("c1", 1, `${seen}${heard}${decision}${ownOnly}${otherOnly}`, qiaoFirst);
    const snapshot: NarrativeSnapshot = {
      volumes: [{ id: "v1", index: 0 }],
      chapters: [ch1],
      entities,
      diagnostics: [],
      privateNotes: [],
    };
    const items = [
      { id: "s1", chapter: "c1", text: seen },
      { id: "s2", chapter: "c1", text: heard },
      { id: "s3", chapter: "c1", text: decision, role: "style-example" as const },
      { id: "s4", chapter: "c1", text: ownOnly },
      { id: "s5", chapter: "c1", text: otherOnly },
    ];

    for (const targetPov of [qiaoFirst, qiao]) {
      const { request } = compileInferred(snapshot, { kind: "new", volumeId: "v1", pov: targetPov, worldAsOf: null }, items);
      for (const expected of [seen, heard, decision, ownOnly]) {
        expect(request.prompt, `${targetPov.mode}: ${expected}`).toContain(expected);
        expect(request.turns[0]?.results[0]?.text, `${targetPov.mode} tool: ${expected}`).toContain(expected);
      }
      expect(request.prompt).not.toContain(otherOnly);
      expect(request.turns[0]?.results[0]?.text).not.toContain(otherOnly);
    }

    // 同一第三人称有限视角：排他感知归属本人时放行，但出现同名别名歧义时拦截
    const thirdOwn = "只有阿锦听见门外响了三下。";
    const thirdInner = "阿锦心里一沉，知道自己回不去了。";
    const thirdCh = makeChapter("c1", 1, `${thirdInner}${thirdOwn}`, jin);
    const uniqueSnap: NarrativeSnapshot = { ...snapshot, chapters: [thirdCh] };
    const uniqueOut = compileInferred(uniqueSnap, { kind: "new", volumeId: "v1", pov: jin, worldAsOf: null }, [
      { id: "inner", chapter: "c1", text: thirdInner, role: "style-example" },
      { id: "only", chapter: "c1", text: thirdOwn },
    ]);
    expect(uniqueOut.request.prompt).toContain(thirdInner);
    expect(uniqueOut.request.prompt).toContain(thirdOwn);

    const ambiguousSnap: NarrativeSnapshot = {
      ...uniqueSnap,
      entities: [...entities, { id: "e_twin", name: "周洛", aliases: ["阿锦"], facts: [] }],
    };
    const ambiguousOut = compileInferred(ambiguousSnap, { kind: "new", volumeId: "v1", pov: jin, worldAsOf: null }, [
      { id: "inner", chapter: "c1", text: thirdInner, role: "style-example" },
      { id: "only", chapter: "c1", text: thirdOwn },
    ]);
    expect(ambiguousOut.request.prompt).toContain(thirdInner);
    expect(ambiguousOut.request.prompt).not.toContain(thirdOwn);
    expect(ambiguousOut.request.turns[0]?.results[0]?.text).not.toContain(thirdOwn);
  });

  it("跨已知角色或无明确接收方的私场默认不出站（中性动词版与“独自”版一致），切回本人或明确全知时放行", () => {
    const neutral = "阿锦把钥匙塞进鞋底。";
    const solitary = "阿锦独自把钥匙塞进鞋底。";
    const inner = "阿锦心里一沉，知道自己回不去了。";
    const ch1 = makeChapter("c1", 1, `${neutral}${solitary}${inner}`, jin);
    const snapshot: NarrativeSnapshot = {
      volumes: [{ id: "v1", index: 0 }],
      chapters: [ch1],
      entities,
      diagnostics: [],
      privateNotes: [],
    };
    const items = [
      { id: "a", chapter: "c1", text: neutral },
      { id: "b", chapter: "c1", text: solitary },
      { id: "c", chapter: "c1", text: inner, role: "style-example" as const },
    ];

    // 跨已知角色（阿乔）、无明确接收方（null）、匿名有限视角（无 entity）均默认不出站
    for (const targetPov of [qiao, qiaoFirst, null, { mode: "first_person" as const }]) {
      const { request } = compileInferred(snapshot, { kind: "new", volumeId: "v1", pov: targetPov, worldAsOf: null }, items, { restricted: targetPov !== null });
      for (const forbidden of [neutral, solitary, inner]) {
        expect(request.prompt, `blocked for ${JSON.stringify(targetPov)}: ${forbidden}`).not.toContain(forbidden);
        expect(request.turns[0]?.results[0]?.text ?? "", `tool blocked for ${JSON.stringify(targetPov)}`).not.toContain(forbidden);
      }
    }

    // 切回本人 POV 或明确全知时，三者首轮与查据均正常放行
    for (const targetPov of [jin, jinFirst, omni]) {
      const { request } = compileInferred(snapshot, { kind: "new", volumeId: "v1", pov: targetPov, worldAsOf: null }, items, { restricted: targetPov.mode !== "omniscient" });
      for (const allowed of [neutral, solitary, inner]) {
        expect(request.prompt, `allowed for ${JSON.stringify(targetPov)}: ${allowed}`).toContain(allowed);
        expect(request.turns[0]?.results[0]?.text, `tool allowed for ${JSON.stringify(targetPov)}`).toContain(allowed);
      }
    }
  });

  it("跨已知角色若有有效事实授权则放行，回退世界时点、未到揭示点或私密事实时仍严密拦截", () => {
    const keyMove = "阿锦把钥匙塞进鞋底。";
    const secretLine = "阿锦把密令压在砖下。";
    const learnAnchor = "阿乔拆开了信纸。";
    const ch1 = makeChapter("c1", 1, `${keyMove}${secretLine}`, jin);
    const ch2 = makeChapter("c2", 2, learnAnchor, qiao);
    const learnedFact: BookFact = {
      id: "f_key",
      text: "钥匙被阿锦藏进鞋底。",
      validFrom: { chapter: "c1", edge: "start" },
      readerFrom: { chapter: "c1", after: keyMove },
      knowledge: { learned: [{ who: "e_qiao", at: { chapter: "c2", after: learnAnchor } }] },
      source: { chapter: "c1", quote: keyMove },
    };
    const privateFact: BookFact = {
      id: "f_secret",
      text: "砖下压着密令。",
      validFrom: { chapter: "c1", edge: "start" },
      readerFrom: null,
      knowledge: { learned: [], commonFrom: { chapter: "c1", edge: "start" } },
      source: { chapter: "c1", quote: secretLine },
    };
    const snapshot: NarrativeSnapshot = {
      volumes: [{ id: "v1", index: 0 }],
      chapters: [ch1, ch2],
      entities: [
        { id: "e_qiao", name: "阿乔", facts: [] },
        { id: "e_jin", name: "阿锦", facts: [learnedFact, privateFact] },
      ],
      diagnostics: [],
      privateNotes: [],
    };
    const items = [
      { id: "k", chapter: "c1", text: keyMove },
      { id: "s", chapter: "c1", text: secretLine },
    ];

    // 阿乔在获知点之后：受事实授权的 keyMove 放行，私有 secretLine 仍拦截
    const afterLearn = compileInferred(snapshot, { kind: "new", volumeId: "v1", pov: qiao, worldAsOf: null }, items);
    expect(afterLearn.request.prompt).toContain(keyMove);
    expect(afterLearn.request.turns[0]?.results[0]?.text).toContain(keyMove);
    expect(afterLearn.request.prompt).not.toContain(secretLine);

    // 回溯到获知点之前（W = c1 end）：阿乔尚未获知，keyMove 必须撤回
    const flashback = compileInferred(snapshot, { kind: "new", volumeId: "v1", pov: qiao, worldAsOf: { chapter: "c1", edge: "end" } }, items);
    expect(flashback.request.prompt).not.toContain(keyMove);
    expect(flashback.request.turns[0]?.results[0]?.text ?? "").not.toContain(keyMove);

    // 全知视角仍受 readerFrom: null 约束，secretLine 绝不出站
    const omniOut = compileInferred(snapshot, { kind: "new", volumeId: "v1", pov: omni, worldAsOf: null }, items, { restricted: false });
    expect(omniOut.request.prompt).toContain(keyMove);
    expect(omniOut.request.prompt).not.toContain(secretLine);

    // 盲读审稿即使有事实授权也不带出非任务原句
    const blindOut = compileInferred(snapshot, { kind: "new", volumeId: "v1", pov: qiao, worldAsOf: null }, items, {
      intent: "review", reviewMode: "blind",
    });
    expect(blindOut.request.prompt).not.toContain(keyMove);
    expect(blindOut.request.turns).toEqual([]);
  });

  it("章内 povChanges 切换按来源句实际段落 POV 分段准入，不误用章头 POV", () => {
    const jinPart = "阿锦把钥匙塞进鞋底。阿锦心里决定今夜离开。";
    const qiaoPart = "阿乔推开院门，心里一沉，发现锁已经坏了。";
    const ch1 = makeChapter("c1", 1, `${jinPart}\n${qiaoPart}`, jin, {
      povChanges: [{ at: { chapter: "c1", after: "阿锦心里决定今夜离开。" }, pov: qiao }],
    });
    const snapshot: NarrativeSnapshot = {
      volumes: [{ id: "v1", index: 0 }],
      chapters: [ch1],
      entities,
      diagnostics: [],
      privateNotes: [],
    };
    const items = [
      { id: "j1", chapter: "c1", text: "阿锦把钥匙塞进鞋底。" },
      { id: "j2", chapter: "c1", text: "阿锦心里决定今夜离开。" },
      { id: "q1", chapter: "c1", text: qiaoPart },
    ];

    // 目标跟随阿乔：只放行后段（阿乔视角），前段（阿锦视角）首轮与查据均拦截
    const forQiao = compileInferred(snapshot, { kind: "new", volumeId: "v1", pov: qiao, worldAsOf: null }, items);
    expect(forQiao.request.prompt).toContain(qiaoPart);
    expect(forQiao.request.turns[0]?.results[0]?.text).toContain(qiaoPart);
    expect(forQiao.request.prompt).not.toContain("阿锦把钥匙塞进鞋底。");
    expect(forQiao.request.prompt).not.toContain("阿锦心里决定今夜离开。");
    expect(forQiao.request.turns[0]?.results[0]?.text).not.toContain("钥匙");

    // 目标跟随阿锦：只放行前段（阿锦视角），后段（阿乔视角）拦截
    const forJin = compileInferred(snapshot, { kind: "new", volumeId: "v1", pov: jin, worldAsOf: null }, items);
    expect(forJin.request.prompt).toContain("阿锦把钥匙塞进鞋底。");
    expect(forJin.request.prompt).toContain("阿锦心里决定今夜离开。");
    expect(forJin.request.prompt).not.toContain(qiaoPart);
    expect(forJin.request.turns[0]?.results[0]?.text).not.toContain(qiaoPart);

    // 明确全知：两段均放行
    const forOmni = compileInferred(snapshot, { kind: "new", volumeId: "v1", pov: omni, worldAsOf: null }, items, { restricted: false });
    expect(forOmni.request.prompt).toContain("阿锦把钥匙塞进鞋底。");
    expect(forOmni.request.prompt).toContain(qiaoPart);
  });

  it("明确全知来源段配未指定目标放行全文，但目标切有限视角时收紧；无卡普通续章承接跨题材陈述且不等价全知", () => {
    const crossGenreAllowed = [
      "老崔死了。",
      "阿锦的左臂受伤了。",
      "因为下雨，集市散了。",
      "沈砚把玉佩押在当铺，换了三两银子。",
      "是夜，月黑风高，二人策马出城。",
      "陆沉拔刀，雪落在刀背上。",
      "她站在雨里，看着那辆车开远，把伞收起来，慢慢走回了家。",
      "临走前，阿乔把红伞给了阿锦。",
      "红伞被阿乔交给了阿锦。",
      "阿锦从阿乔手中拿走了红伞。",
      "红伞到了阿锦手里。",
      "阿乔把红伞塞给阿锦，转身就走。",
      "阿乔说。",
    ];
    const cardlessBlocked = [
      "阿锦心里一沉，决定今晚就离开。",
      "他终于决定离开这座城市。",
      "老崔暗想，自己就是当年伪造电报的人。",
      "阿锦独自把钥匙塞进鞋底。",
      "阿乔大概把红伞给了阿锦。",
      "也许凶手早就离开了。",
      "他猜测闸门尚未升起。",
      "门真的锁好了吗？",
      "只有老崔听见暗号是白芍。",
      "掌柜同押送人换了身份。",
      "明天他就会死。",
    ];

    const body = [...crossGenreAllowed, ...cardlessBlocked].join("");
    const cardlessBook: NarrativeSnapshot = {
      volumes: [{ id: "v1", index: 0 }],
      chapters: [makeChapter("c1", 1, body, null)],
      entities: [],
      diagnostics: [],
      privateNotes: [],
    };
    const allItems = [...crossGenreAllowed, ...cardlessBlocked].map((text, i) => ({ id: `u_${i}`, chapter: "c1", text }));

    // 无卡普通续章（null -> null, restricted: false）：放行跨题材陈述，守住私密/内心/猜测/疑问/全知断言
    const cardless = compileInferred(cardlessBook, { kind: "new", volumeId: "v1", pov: null, worldAsOf: null }, allItems, { restricted: false });
    for (const line of crossGenreAllowed) {
      expect(cardless.request.prompt, `cardless allow: ${line}`).toContain(line);
      expect(cardless.request.turns[0]?.results[0]?.text, `cardless tool allow: ${line}`).toContain(line);
    }
    for (const line of cardlessBlocked) {
      expect(cardless.request.prompt, `cardless block: ${line}`).not.toContain(line);
      expect(cardless.request.turns[0]?.results[0]?.text, `cardless tool block: ${line}`).not.toContain(line);
    }

    // 明确全知来源段（pov: omniscient）在未指定目标（null, restricted: false）下全部放行
    const omniSourceBook: NarrativeSnapshot = {
      ...cardlessBook,
      chapters: [makeChapter("c1", 1, body, omni)],
    };
    const fromOmni = compileInferred(omniSourceBook, { kind: "new", volumeId: "v1", pov: null, worldAsOf: null }, allItems, { restricted: false });
    for (const line of [...crossGenreAllowed, ...cardlessBlocked]) {
      expect(fromOmni.request.prompt, `omni source allow: ${line}`).toContain(line);
    }

    // 但来源段为全知而目标切到有限角色时，不得泄露内心与暗中动作
    const omniToLimited = compileInferred(
      { ...omniSourceBook, entities },
      { kind: "new", volumeId: "v1", pov: qiao, worldAsOf: null },
      allItems,
      { restricted: true },
    );
    expect(omniToLimited.request.prompt).not.toContain("阿锦心里一沉，决定今晚就离开。");
    expect(omniToLimited.request.prompt).not.toContain("老崔暗想，自己就是当年伪造电报的人。");
    expect(omniToLimited.request.prompt).not.toContain("阿锦独自把钥匙塞进鞋底。");
  });
});
