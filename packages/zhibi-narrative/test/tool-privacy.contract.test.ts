import { describe, expect, it } from "vitest";
import type { BookFact, BookPovSpec } from "@zhibi/book";
import {
  compile, resolveQuote,
  type CompileInput, type NarrativeChapter, type NarrativeSnapshot, type NarrativeTarget,
  type NarrativeToolTurn, type QuoteEvidence,
} from "../src/index.js";

function makeChapter(
  id: string,
  order: number,
  body: string,
  pov: BookPovSpec | null = null,
  note?: string,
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
    ...(note === undefined ? {} : { note }),
  };
}

function mustQuote(snapshot: NarrativeSnapshot, chapter: string, quote: string): QuoteEvidence {
  const found = resolveQuote(snapshot, { chapter, quote });
  if (found === null) throw new Error(`未找到唯一原句：${chapter} -> ${quote}`);
  return found;
}

function mustApprove(input: CompileInput) {
  const result = compile(input);
  if (result.kind !== "approved") throw new Error(`意外阻断：${JSON.stringify(result.diagnostics)}`);
  return result;
}

describe("Core-3 工具查询隐私与公开依据边界", () => {
  const c0Bell = "林青把青铜铃挂在门后。";
  const c0Lock = "林青锁上了木门。";
  const c0Injury = "陈伯的左臂受了重伤。";
  const c1Door = "周衡推开院门。";
  const c1Rain = "雨停了。";
  const c1Cui = "陈伯端起茶碗。";
  const c3Future = "黑袍人交出盐引契书并递给陈伯。";

  const privateSpy: BookFact = {
    id: "f_spy",
    text: "林青是盐司派来的线人。",
    validFrom: { chapter: "c0", edge: "start" },
    readerFrom: null,
    knowledge: { learned: [{ who: "e_lin", at: { chapter: "c0", edge: "start" } }] },
    source: "author",
  };
  const futureKinship: BookFact = {
    id: "f_kin",
    text: "陈伯是掌印的胞兄。",
    validFrom: { chapter: "c0", edge: "start" },
    readerFrom: { chapter: "c3", edge: "start" },
    knowledge: { learned: [], commonFrom: { chapter: "c0", edge: "start" } },
    source: "author",
  };
  const publicBlind: BookFact = {
    id: "f_pub",
    text: "陈伯左手缺了一指。",
    validFrom: { chapter: "c0", edge: "start" },
    readerFrom: { chapter: "c0", edge: "start" },
    knowledge: { learned: [], commonFrom: { chapter: "c0", edge: "start" } },
    source: "author",
  };

  const c0 = makeChapter("c0", 1, `${c0Bell}${c0Lock}${c0Injury}`);
  const c1 = makeChapter("c1", 2, `${c1Door}${c1Rain}${c1Cui}`);
  const c3 = makeChapter("c3", 3, c3Future);
  const foreshadowNote = "ZQ密号刻在青铜铃内侧，终章揭晓";

  const baseSnapshot: NarrativeSnapshot = {
    volumes: [{ id: "v1", index: 0 }],
    chapters: [c0, c1, c3],
    entities: [
      { id: "e_lin", name: "林青", facts: [privateSpy] },
      { id: "e_chen", name: "陈伯", facts: [futureKinship, publicBlind] },
      { id: "e_zhou", name: "周衡", facts: [] },
    ],
    diagnostics: [],
    privateNotes: [foreshadowNote],
  };

  const atC1End: NarrativeTarget = { kind: "position", chapterId: "c1", offsetU16: c1.body.length };

  it("有公开依据的普通词（角色名、道具名、非动作公开句）即使出现在私有事实/伏笔/未揭示事实中也可查据且返回公开原句", () => {
    const bellEv = mustQuote(baseSnapshot, "c0", c0Bell);
    const lockEv = mustQuote(baseSnapshot, "c0", c0Lock);
    const cuiEv = mustQuote(baseSnapshot, "c1", c1Cui);
    const futureEv = mustQuote(baseSnapshot, "c3", c3Future);

    // 1. probe 阶段（results 为空、c0 尚未进 sources/observations）：普通词凭前章公开句与可见事实放行
    for (const query of ["青铜铃", "林青", "陈伯"]) {
      const probe = mustApprove({
        snapshot: baseSnapshot,
        target: atC1End,
        intent: "draft",
        system: "接着写下一章。",
        instruction: "继续。",
        tools: true,
        sources: [],
        observations: [],
        turns: [{ calls: [{ id: "probe_1", query }], results: [{ id: "probe_1", sources: [] }] }],
      });
      expect(probe.manifest.find((m) => m.id === "tool:0:probe_1"), query).toMatchObject({
        role: "tool-query",
        state: "included",
        text: query,
      });
      expect(probe.request.turns).toEqual([{
        calls: [{ id: "probe_1", query }],
        results: [{ id: "probe_1", text: "" }],
      }]);
    }

    // 2. 非动作公开句（如重伤句）也提供公开依据，不误杀早章已公开的词
    const injuryProbe = mustApprove({
      snapshot: { ...baseSnapshot, privateNotes: ["左臂重伤是伪装出来的"] },
      target: atC1End,
      intent: "draft",
      system: "接着写。",
      instruction: "继续。",
      tools: true,
      sources: [],
      observations: [],
      turns: [{ calls: [{ id: "p_inj", query: "左臂" }], results: [{ id: "p_inj", sources: [] }] }],
    });
    expect(injuryProbe.manifest.find((m) => m.id === "tool:0:p_inj")?.state).toBe("included");

    // 3. 查据续轮：返回公开原句，严格过滤未来章命中，且零私有事实/伏笔备注泄露
    const followup = mustApprove({
      snapshot: baseSnapshot,
      target: atC1End,
      intent: "draft",
      system: "接着写。",
      instruction: "继续。",
      tools: true,
      sources: [],
      observations: [
        { evidence: bellEv, audience: "public" },
        { evidence: lockEv, audience: "public" },
        { evidence: cuiEv, audience: "public" },
        { evidence: futureEv, audience: "public" },
      ],
      turns: [{
        calls: [
          { id: "call_bell", query: "青铜铃" },
          { id: "call_lin", query: "林青" },
          { id: "call_chen", query: "陈伯" },
        ],
        results: [
          { id: "call_bell", sources: [{ id: "hit_bell", role: "tool-result", evidence: bellEv }] },
          { id: "call_lin", sources: [{ id: "hit_lin", role: "tool-result", evidence: lockEv }] },
          {
            id: "call_chen",
            sources: [
              { id: "hit_cui_pub", role: "tool-result", evidence: cuiEv },
              { id: "hit_cui_future", role: "tool-result", evidence: futureEv },
            ],
          },
        ],
      }],
    });
    expect(followup.request.turns).toEqual([{
      calls: [
        { id: "call_bell", query: "青铜铃" },
        { id: "call_lin", query: "林青" },
        { id: "call_chen", query: "陈伯" },
      ],
      results: [
        { id: "call_bell", text: c0Bell },
        { id: "call_lin", text: c0Lock },
        { id: "call_chen", text: c1Cui },
      ],
    }]);
    const wire = JSON.stringify(followup.request);
    for (const secret of ["线人", "盐司", "密号", "青铜铃内侧", "胞兄", "掌印", "黑袍人", "盐引契书"]) {
      expect(wire).not.toContain(secret);
    }

    // 4. 改写早章 c1 开头（position offset = 0）时，角色名有当前公开事实依据仍可查，但未来章命中被过滤为空
    const c1OnlySnapshot: NarrativeSnapshot = {
      ...baseSnapshot,
      chapters: [c1, c3],
      entities: [
        {
          id: "e_chen",
          name: "陈伯",
          facts: [
            { ...futureKinship, validFrom: { chapter: "c1", edge: "start" } },
            { ...publicBlind, validFrom: { chapter: "c1", edge: "start" }, readerFrom: { chapter: "c1", edge: "start" }, knowledge: { learned: [], commonFrom: { chapter: "c1", edge: "start" } } },
          ],
        },
      ],
    };
    const reviseTarget: NarrativeTarget = { kind: "position", chapterId: "c1", offsetU16: 0 };
    const earlyRevise = mustApprove({
      snapshot: c1OnlySnapshot,
      target: reviseTarget,
      intent: "revise",
      system: "润色选区。",
      instruction: "克制一点。",
      tools: true,
      sources: [{
        id: "target-text",
        role: "task-object",
        object: {
          kind: "chapter",
          chapterId: "c1",
          fileHashHex: c1.fileHashHex,
          range: { fromU16: 0, toU16: c1Door.length },
          text: c1Door,
        },
      }],
      observations: [{ evidence: futureEv, audience: "public" }],
      turns: [{
        calls: [{ id: "call_early", query: "陈伯" }],
        results: [{ id: "call_early", sources: [{ id: "hit_future", role: "tool-result", evidence: futureEv }] }],
      }],
    });
    expect(earlyRevise.request.turns).toEqual([{
      calls: [{ id: "call_early", query: "陈伯" }],
      results: [{ id: "call_early", text: "" }],
    }]);
    expect(JSON.stringify(earlyRevise.request)).not.toMatch(/胞兄|掌印|盐引契书/u);

    // 对照：若没有任何公开事实或公开前文提及“陈伯”，即使有未揭示事实也不能放行查“陈伯”
    const noPublicCui = mustApprove({
      snapshot: {
        ...c1OnlySnapshot,
        entities: [{ id: "e_chen", name: "陈伯", facts: [{ ...futureKinship, validFrom: { chapter: "c1", edge: "start" } }] }],
      },
      target: reviseTarget,
      intent: "revise",
      system: "润色选区。",
      instruction: "克制一点。",
      tools: true,
      sources: [{
        id: "target-text",
        role: "task-object",
        object: {
          kind: "chapter",
          chapterId: "c1",
          fileHashHex: c1.fileHashHex,
          range: { fromU16: 0, toU16: c1Door.length },
          text: c1Door,
        },
      }],
      observations: [],
      turns: [{ calls: [{ id: "call_hidden_cui", query: "陈伯" }], results: [{ id: "call_hidden_cui", sources: [] }] }],
    });
    expect(noPublicCui.request.turns).toEqual([]);
    expect(JSON.stringify(noPublicCui.request)).not.toContain("陈伯");
  });

  it("私密子串、拼接词、无公开依据的受限片段与正向锁均严格拦截、绝不原文回显，并提供中性说明", () => {
    const blockedQueries = [
      // 私有事实子串与整句
      "线人",
      "盐司",
      "盐司派来的",
      privateSpy.text,
      // 伏笔私有备注子串
      "ZQ密号",
      "密号",
      "青铜铃内侧",
      "终章揭晓",
      // 未揭示事实子串
      "胞兄",
      "掌印",
      "掌印的胞兄",
      futureKinship.text,
      // 公开词 + 私密词拼接（空格、标点、粘连）
      "林青 线人",
      "青铜铃、密号",
      "陈伯，胞兄",
      "查询掌印的胞兄",
      "找青铜铃内侧",
      "查ZQ密号",
    ];
    for (const query of blockedQueries) {
      const result = mustApprove({
        snapshot: baseSnapshot,
        target: atC1End,
        intent: "draft",
        system: "接着写。",
        instruction: "继续。",
        tools: true,
        sources: [],
        observations: [],
        turns: [{ calls: [{ id: "bad_call", query }], results: [{ id: "bad_call", sources: [] }] }],
      });
      expect(result.request.turns, query).toEqual([]);
      expect(result.manifest.find((m) => m.id === "tool:0:bad_call"), query).toMatchObject({
        role: "tool-query",
        state: "omitted",
        reason: "unavailable-tool-query",
      });
      const wire = JSON.stringify(result.request);
      expect(wire, query).not.toContain("bad_call");
      expect(wire, query).not.toContain(query);
      expect(result.request.prompt, query).toContain("【查据说明】");
      expect(result.request.prompt, query).not.toMatch(/私有|保密|受限|秘密/u);
    }

    // 正向完整锁不可因公开依据豁免：即使“林青”在公开前文出现，若私密笔记精确锁住“林青”本身，仍须拦截
    const exactLock = mustApprove({
      snapshot: { ...baseSnapshot, privateNotes: ["林青"] },
      target: atC1End,
      intent: "draft",
      system: "接着写。",
      instruction: "继续。",
      tools: true,
      sources: [],
      observations: [],
      turns: [{ calls: [{ id: "exact_lock", query: "林青" }], results: [{ id: "exact_lock", sources: [] }] }],
    });
    expect(exactLock.request.turns).toEqual([]);
    expect(JSON.stringify(exactLock.request)).not.toContain("exact_lock");

    // 同轮混合调用：公开普通词保留闭合结构，受限查询剥离且零回显
    const bellEv = mustQuote(baseSnapshot, "c0", c0Bell);
    const mixed = mustApprove({
      snapshot: baseSnapshot,
      target: atC1End,
      intent: "draft",
      system: "接着写。",
      instruction: "继续。",
      tools: true,
      sources: [],
      observations: [{ evidence: bellEv, audience: "public" }],
      turns: [{
        calls: [
          { id: "call_ok", query: "青铜铃" },
          { id: "call_secret", query: "青铜铃内侧" },
        ],
        results: [
          { id: "call_ok", sources: [{ id: "hit_ok", role: "tool-result", evidence: bellEv }] },
          { id: "call_secret", sources: [{ id: "hit_bad", role: "tool-result", evidence: bellEv }] },
        ],
      }],
    });
    expect(mixed.request.turns).toEqual([{
      calls: [{ id: "call_ok", query: "青铜铃" }],
      results: [{ id: "call_ok", text: c0Bell }],
    }]);
    const mixedWire = JSON.stringify(mixed.request);
    expect(mixedWire).not.toContain("call_secret");
    expect(mixedWire).not.toContain("青铜铃内侧");
    expect(mixed.request.prompt).toContain("【查据说明】");
  });

  it("跨有限视角秘密、未授权内心与未来章原文不提供公开依据，其整句及长片段均不可借查询词回显", () => {
    const linPov: BookPovSpec = { mode: "third_limited", entity: "e_lin" };
    const zhouPov: BookPovSpec = { mode: "third_limited", entity: "e_zhou" };
    const hiddenStash = "林青把铁匣藏进地窖暗砖下。";
    const innerVow = "周衡在心里发誓绝不露面。";
    const cLin = makeChapter("c_lin", 1, `${hiddenStash}她吹灭了灯。`, linPov);
    const cZhou = makeChapter("c_zhou", 2, `周衡推开院门。${innerVow}`, zhouPov);
    const cLater = makeChapter("c_later", 3, c3Future, zhouPov);
    const crossSnapshot: NarrativeSnapshot = {
      volumes: [{ id: "v1", index: 0 }],
      chapters: [cLin, cZhou, cLater],
      entities: [
        {
          id: "e_lin",
          name: "林青",
          facts: [{
            id: "f_box",
            text: "铁匣里装着盐引契书。",
            validFrom: { chapter: "c_lin", edge: "start" },
            readerFrom: null,
            knowledge: { learned: [{ who: "e_lin", at: { chapter: "c_lin", edge: "start" } }] },
            source: "author",
          }],
        },
        { id: "e_zhou", name: "周衡", facts: [] },
      ],
      diagnostics: [],
      privateNotes: [],
    };
    const nextZhou: NarrativeTarget = { kind: "new", volumeId: "v1", pov: zhouPov, worldAsOf: null };

    // 跨视角 c_lin 不构成周衡的公开依据：私有事实里的“铁匣”以及跨视角独处句片段、未授权内心片段、未来章片段全部拦截
    for (const forbiddenQuery of [
      "铁匣",
      hiddenStash,
      "把铁匣藏进地窖",
      "藏进地窖暗砖",
      innerVow,
      "在心里发誓绝不露面",
      "发誓绝不露面",
      c3Future,
      "黑袍人交出盐引契书",
      "交出盐引契书",
    ]) {
      const res = mustApprove({
        snapshot: crossSnapshot,
        target: { kind: "position", chapterId: "c_zhou", offsetU16: cZhou.body.length },
        intent: "draft",
        system: "接着写。",
        instruction: "继续。",
        tools: true,
        sources: [],
        observations: [],
        turns: [{ calls: [{ id: "q_leak", query: forbiddenQuery }], results: [{ id: "q_leak", sources: [] }] }],
      });
      expect(res.request.turns, forbiddenQuery).toEqual([]);
      expect(JSON.stringify(res.request), forbiddenQuery).not.toContain(forbiddenQuery);
    }

    // 切回林青本人视角（或全知视角）且该动作获准时，公开词“铁匣”可正常放行，但私有事实子串“盐引契书”依然拦截
    const boxEv = mustQuote(crossSnapshot, "c_lin", hiddenStash);
    const samePov = mustApprove({
      snapshot: crossSnapshot,
      target: { kind: "position", chapterId: "c_zhou", offsetU16: cZhou.body.length },
      intent: "draft",
      system: "接着写。",
      instruction: "继续。",
      tools: true,
      sources: [],
      observations: [],
      turns: [{ calls: [{ id: "q_zhou", query: "周衡" }], results: [{ id: "q_zhou", sources: [] }] }],
    });
    expect(samePov.request.turns).toEqual([{ calls: [{ id: "q_zhou", query: "周衡" }], results: [{ id: "q_zhou", text: "" }] }]);

    const linOwn = mustApprove({
      snapshot: { ...crossSnapshot, chapters: [cLin, cZhou] },
      target: { kind: "new", volumeId: "v1", pov: linPov, worldAsOf: null },
      intent: "draft",
      system: "接着写。",
      instruction: "继续。",
      tools: true,
      sources: [],
      observations: [{ evidence: boxEv, audience: "scene" }],
      turns: [{
        calls: [
          { id: "q_box", query: "铁匣" },
          { id: "q_deed", query: "盐引契书" },
        ],
        results: [
          { id: "q_box", sources: [{ id: "hit_box", role: "tool-result", evidence: boxEv }] },
          { id: "q_deed", sources: [] },
        ],
      }],
    });
    expect(linOwn.request.turns).toEqual([{
      calls: [{ id: "q_box", query: "铁匣" }],
      results: [{ id: "q_box", text: hiddenStash }],
    }]);
    expect(JSON.stringify(linOwn.request)).not.toContain("盐引契书");

    // 讨论模式（未选章）不将章节正文当作公开依据
    const discussLeak = mustApprove({
      snapshot: { ...baseSnapshot, chapters: [c0, c1, c3] },
      target: { kind: "discussion" },
      intent: "discuss",
      system: "只讨论。",
      instruction: "聊聊人物。",
      tools: true,
      sources: [],
      observations: [],
      turns: [{
        calls: [
          { id: "q_fact", query: "陈伯" },
          { id: "q_ch_only", query: "青铜铃" },
          { id: "q_future_frag", query: "黑袍人交出盐引契书" },
        ],
        results: [
          { id: "q_fact", sources: [] },
          { id: "q_ch_only", sources: [] },
          { id: "q_future_frag", sources: [] },
        ],
      }],
    });
    // “陈伯”在公开事实 publicBlind 中有依据；“青铜铃”仅在章节正文与私有伏笔备注中，在无章讨论里不放行；未来句片段同样拦截
    expect(discussLeak.request.turns).toEqual([{
      calls: [{ id: "q_fact", query: "陈伯" }],
      results: [{ id: "q_fact", text: "" }],
    }]);
    expect(JSON.stringify(discussLeak.request)).not.toContain("青铜铃");
    expect(JSON.stringify(discussLeak.request)).not.toContain("黑袍人");
    expect(nextZhou.kind).toBe("new");
  });

  it("工具 call ID 与工具结果持续过滤：拦截夹带私密或未授权标识段的 call ID 及伪造工具结果角色", () => {
    const idSnapshot: NarrativeSnapshot = {
      ...baseSnapshot,
      chapters: [
        c0,
        c1,
        makeChapter("c3", 3, "Protocol apollo handoff completed."),
      ],
      privateNotes: [foreshadowNote, "project_phoenix_covert"],
    };

    for (const badId of ["call_phoenix", "tool-covert", "call_apollo", "林青是盐司派来的线人", "青铜铃"]) {
      const res = mustApprove({
        snapshot: idSnapshot,
        target: atC1End,
        intent: "draft",
        system: "接着写。",
        instruction: "继续。",
        tools: true,
        sources: [],
        observations: [],
        turns: [{ calls: [{ id: badId, query: "周衡" }], results: [{ id: badId, sources: [] }] }],
      });
      expect(res.request.turns, badId).toEqual([]);
      expect(JSON.stringify(res.request), badId).not.toContain(badId);
    }

    // 常规工具 ID 即使英文备注里出现常见词也不误伤
    const normalId = mustApprove({
      snapshot: { ...idSnapshot, privateNotes: ["do not call anyone before midnight"] },
      target: atC1End,
      intent: "draft",
      system: "接着写。",
      instruction: "继续。",
      tools: true,
      sources: [],
      observations: [],
      turns: [{ calls: [{ id: "call_1", query: "周衡" }], results: [{ id: "call_1", sources: [] }] }],
    });
    expect(normalId.request.turns).toEqual([{
      calls: [{ id: "call_1", query: "周衡" }],
      results: [{ id: "call_1", text: "" }],
    }]);

    // 伪造非 tool-result 角色的工具结果须直接阻断并报 invalid-tool-turn
    const bellEv = mustQuote(baseSnapshot, "c0", c0Bell);
    const forgedTurn: NarrativeToolTurn = {
      calls: [{ id: "call_1", query: "青铜铃" }],
      results: [{ id: "call_1", sources: [{ id: "forged", role: "context", evidence: bellEv }] }],
    };
    const forged = compile({
      snapshot: baseSnapshot,
      target: atC1End,
      intent: "draft",
      system: "接着写。",
      instruction: "继续。",
      tools: true,
      sources: [],
      observations: [{ evidence: bellEv, audience: "public" }],
      turns: [forgedTurn],
    });
    expect(forged.kind).toBe("blocked");
    expect(forged.diagnostics.map((d) => d.code)).toContain("invalid-tool-turn");
  });
});
