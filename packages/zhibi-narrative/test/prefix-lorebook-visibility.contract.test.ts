import { describe, expect, it } from "vitest";
import type { BookFact, BookPovSpec } from "@zhibi/book";
import {
  compile, resolveQuote, selectLorebookEntities, selectionBoundaries,
  type CompileInput, type LorebookCandidateEntry, type NarrativeChapter, type NarrativeSnapshot, type NarrativeSource,
  type QuoteEvidence,
} from "../src/index.js";

function makeChapter(
  id: string,
  order: number,
  body: string,
  extra?: Partial<Pick<NarrativeChapter, "title" | "pov" | "note">>,
): NarrativeChapter {
  return {
    id,
    volumeId: "v1",
    order,
    body,
    pov: extra?.pov ?? null,
    worldAsOf: null,
    povChanges: [],
    hasOrderConflict: false,
    fileHashHex: `hash_${id}`,
    ...(extra?.title === undefined ? {} : { title: extra.title }),
    ...(extra?.note === undefined ? {} : { note: extra.note }),
  };
}

function mustQuote(snapshot: NarrativeSnapshot, chapter: string, quote: string): QuoteEvidence {
  const found = resolveQuote(snapshot, { chapter, quote });
  if (found === null) throw new Error(`未找到唯一原句：${chapter} -> ${quote}`);
  return found;
}

describe("前缀缓存友好序列化与大上下文窗口预算", () => {
  const sStyleEx = "风吹茶帘，水声细碎。";
  const sState = "茶寮铜壶尚温。";
  const sVoice = "“莫急，先喝茶。”";
  const sContext = "老崔把信纸折了两次。";
  const sSearch = "前日渡口停了两艘乌篷船。";
  const ch1 = makeChapter("ch_1", 1, `${sStyleEx}${sState}${sVoice}${sContext}${sSearch}`, {
    title: "茶寮",
    pov: { mode: "omniscient" },
  });
  const ch2Body = "陆沉走上木桥。";
  const ch2 = makeChapter("ch_2", 2, ch2Body, { title: "木桥", pov: { mode: "omniscient" } });
  const publicFact: BookFact = {
    id: "f_pub",
    text: "茶寮辰时开门。",
    source: "author",
    validFrom: { chapter: "ch_1", edge: "start" },
    readerFrom: { chapter: "ch_1", edge: "start" },
    knowledge: { learned: [], commonFrom: { chapter: "ch_1", edge: "start" } },
  };
  const snapshot: NarrativeSnapshot = {
    volumes: [{ id: "v1", index: 0 }],
    chapters: [ch1, ch2],
    entities: [{ id: "e_cui", name: "老崔", facts: [publicFact] }],
    diagnostics: [],
    privateNotes: ["终章隐藏谜底青鹤"],
  };

  function fullSources(): { readonly sources: readonly NarrativeSource[]; readonly observations: CompileInput["observations"] } {
    const qStyleEx = mustQuote(snapshot, "ch_1", sStyleEx);
    const qState = mustQuote(snapshot, "ch_1", sState);
    const qVoice = mustQuote(snapshot, "ch_1", sVoice);
    const qContext = mustQuote(snapshot, "ch_1", sContext);
    const qSearch = mustQuote(snapshot, "ch_1", sSearch);
    const sources: NarrativeSource[] = [
      // 刻意按反序传入，验证 render() 线序稳定层强制按稳定度排序
      { id: "src-task", role: "task-object", object: { kind: "chapter", chapterId: "ch_2", fileHashHex: ch2.fileHashHex, range: { fromU16: 0, toU16: ch2Body.length }, text: ch2Body } },
      { id: "src-review", role: "review", text: "节奏可再紧凑。" },
      { id: "src-premise", role: "premise", text: "假设明日封江。" },
      { id: "src-decision", role: "decision", text: "保持克制收尾。" },
      { id: "src-history", role: "history", text: "刚才敲定先写渡口。" },
      { id: "src-search", role: "search", evidence: qSearch },
      { id: "src-context", role: "context", evidence: qContext },
      { id: "src-voice", role: "voice-example", evidence: qVoice },
      { id: "src-state", role: "state-evidence", evidence: qState },
      { id: "src-style-ex", role: "style-example", evidence: qStyleEx },
      { id: "src-style", role: "style", text: "白描克制，多用短句。" },
    ];
    const observations = [qStyleEx, qState, qVoice, qContext, qSearch].map((evidence) => ({
      evidence,
      audience: "public" as const,
    }));
    return { sources, observations };
  }

  it("按稳定度从高到低渲染全部 13 类角色并将查据说明置末尾，尾部变更不破坏静态前缀", () => {
    const { sources, observations } = fullSources();
    const baseInput: CompileInput = {
      snapshot,
      target: { kind: "chapter", chapterId: "ch_2" },
      intent: "revise",
      system: "只改写正文。",
      instruction: "把木桥段改得更冷峻。",
      tools: true,
      sources,
      observations,
      turns: [{ calls: [{ id: "bad", query: "谜底青鹤" }], results: [{ id: "bad", sources: [] }] }],
    };
    const first = compile(baseInput);
    if (first.kind !== "approved") throw new Error(JSON.stringify(first.diagnostics));

    const expectedLabels = [
      "【文风】",
      "【文风例句】",
      "【已知事实】",
      "【前文状态与待兑现线索】",
      "【角色原声例句】",
      "【现场原句】",
      "【前文原句】",
      "【讨论摘录】",
      "【所选方向】",
      "【本次讨论的公开前提（尚未确认为事实）】",
      "【原版意见】",
      "【任务原文】",
      "【本次要求】",
      "【查据说明】",
    ];
    const positions = expectedLabels.map((label) => first.request.prompt.indexOf(label));
    for (let i = 0; i < positions.length; i += 1) {
      expect(positions[i], expectedLabels[i]).toBeGreaterThanOrEqual(0);
      if (i > 0) {
        expect(positions[i]!, `${expectedLabels[i - 1]} -> ${expectedLabels[i]}`).toBeGreaterThan(positions[i - 1]!);
      }
    }

    // 仅改变尾部本次要求，前面所有稳定角色（截至【原版意见】）的字节前缀保持完全一致
    const second = compile({ ...baseInput, instruction: "把木桥段改得更柔和克制。" });
    if (second.kind !== "approved") throw new Error(JSON.stringify(second.diagnostics));
    const cutoff = first.request.prompt.indexOf("【本次要求】");
    expect(second.request.prompt.slice(0, cutoff)).toBe(first.request.prompt.slice(0, cutoff));
  });

  it("解耦淘汰优先级与渲染线序：预算紧缩时先淘汰低优先级前置块，保住高优先级后置块", () => {
    const qContext = mustQuote(snapshot, "ch_1", sContext);
    const qSearch = mustQuote(snapshot, "ch_1", sSearch);
    const base: CompileInput = {
      snapshot,
      target: { kind: "new", volumeId: "v1", pov: { mode: "omniscient" }, worldAsOf: null },
      intent: "draft",
      system: "只写正文。",
      instruction: "接着写。",
      observations: [{ evidence: qContext, audience: "public" }, { evidence: qSearch, audience: "public" }],
      sources: [
        { id: "ctx", role: "context", evidence: qContext },
        { id: "dec", role: "decision", text: "延续冷峻气氛。" },
      ],
    };
    const withoutLowPriority = compile(base);
    if (withoutLowPriority.kind !== "approved") throw new Error(JSON.stringify(withoutLowPriority.diagnostics));
    const tightChars = JSON.stringify(withoutLowPriority.request).length + 10;

    // 加入会排在前面的 style（priority 40）与 search（priority 10），但因体积超预算应优先淘汰而非挤掉 decision/instruction
    const result = compile({
      ...base,
      sources: [
        ...base.sources,
        { id: "big-style", role: "style", text: "冷峻白描".repeat(30) },
        { id: "low-search", role: "search", evidence: qSearch },
      ],
      budget: { maxCharacters: tightChars },
    });
    expect(result.kind).toBe("approved");
    if (result.kind === "approved") {
      expect(result.request.prompt).toContain("延续冷峻气氛。");
      expect(result.request.prompt).toContain("接着写。");
      expect(result.request.prompt).toContain(sContext);
      expect(result.request.prompt).not.toContain("冷峻白描".repeat(30));
      expect(result.manifest.find((m) => m.id === "big-style")).toMatchObject({ state: "omitted", reason: "budget" });
    }
  });

  it("fits() 未指定 maxCharacters 时按 Math.max(64_000, maxTokens) 放行大上下文，仍严格执行 UTF-8 字节上限", () => {
    const emptySnapshot: NarrativeSnapshot = { volumes: [{ id: "v1", index: 0 }], chapters: [], entities: [], diagnostics: [] };
    const largeStyle = "A".repeat(70_000);
    const input: CompileInput = {
      snapshot: emptySnapshot,
      target: { kind: "new", volumeId: "v1", pov: null, worldAsOf: null },
      intent: "draft",
      system: "只写正文。",
      instruction: "接着写。",
      sources: [{ id: "long-style", role: "style", text: largeStyle }],
    };

    // 默认无 budget 时仍受 64_000 上限裁剪
    const defaultBudget = compile(input);
    expect(defaultBudget.kind).toBe("approved");
    if (defaultBudget.kind === "approved") {
      expect(defaultBudget.request.prompt).not.toContain(largeStyle);
    }

    // 指定大 maxTokens（未指定 maxCharacters）时释放 64_000 字符墙
    const largeWindow = compile({ ...input, budget: { maxTokens: 120_000 } });
    expect(largeWindow.kind).toBe("approved");
    if (largeWindow.kind === "approved") {
      expect(largeWindow.request.prompt).toContain(largeStyle);
      const exactBytes = Buffer.byteLength(JSON.stringify(largeWindow.request), "utf8");
      // 差 1 字节即严格触发字节上界裁剪
      const oneByteShort = compile({ ...input, budget: { maxTokens: exactBytes - 1 } });
      expect(oneByteShort.kind).toBe("approved");
      if (oneByteShort.kind === "approved") {
        expect(oneByteShort.request.prompt).not.toContain(largeStyle);
      }
    }
  });
});

describe("双时态 Lorebook 动态选择引擎 (selectLorebookEntities)", () => {
  it("支持 constant、explicit、名称/别名/关键词与 secondaryKeys 双重门控", () => {
    const entries: LorebookCandidateEntry[] = [
      { entityId: "e_world", name: "世界观总纲", trigger: { constant: true }, estimatedChars: 400 },
      { entityId: "e_pin", name: "陆沉", trigger: { keywords: ["断刀"] }, estimatedChars: 300 },
      { entityId: "e_alias", name: "沈衡", aliases: ["白衣判官"], estimatedChars: 300 },
      { entityId: "e_kw", name: "青铜铃", trigger: { keywords: ["铜铃", "bronze bell"] }, estimatedChars: 200 },
      {
        entityId: "e_sec",
        name: "盐司密令",
        trigger: { keywords: ["盐引"], secondaryKeys: ["渡口", "官印"] },
        estimatedChars: 250,
      },
    ];

    // 未命中次级键时 e_sec 不触发；大小写不敏感命中 bronze bell；别名命中白衣判官
    const withoutSecondary = selectLorebookEntities({
      entries,
      scanText: "白衣判官拎起 Bronze Bell，提到盐引却未提地点。",
      explicitEntityIds: ["e_pin", "e_nonexistent"],
    });
    expect(withoutSecondary).toEqual(["e_world", "e_pin", "e_alias", "e_kw"]);

    // 同时命中主关键词与次级键时 e_sec 触发
    const withSecondary = selectLorebookEntities({
      entries,
      scanText: "他们在渡口核对了盐引。",
      explicitEntityIds: ["e_pin"],
    });
    expect(withSecondary).toEqual(["e_world", "e_pin", "e_sec"]);
  });

  it("支持 sticky 粘滞窗口（仅最近 sticky 条历史有效且遵守 secondaryKeys）", () => {
    const entries: LorebookCandidateEntry[] = [
      { entityId: "e_old", name: "红伞", trigger: { sticky: 2 }, estimatedChars: 100 },
      { entityId: "e_recent", name: "铜壶", trigger: { sticky: 2 }, estimatedChars: 100 },
      { entityId: "e_sec_sticky", name: "密账", trigger: { sticky: 2, secondaryKeys: ["查账"] }, estimatedChars: 100 },
      { entityId: "e_zero", name: "木桥", trigger: { sticky: 0 }, estimatedChars: 100 },
    ];
    const selected = selectLorebookEntities({
      entries,
      scanText: "二人并肩向前走去。",
      recentHistoryTexts: [
        "第 1 轮：红伞落在门边。",
        "第 2 轮：铜壶烧开了，谈到密账但未查。",
        "第 3 轮：木桥起雾，开始查账核对密账。",
      ],
    });
    // 红伞仅在第 1 轮出现，超出最近 2 条窗口；木桥 sticky=0；铜壶和密账（同条命中次级键）保留
    expect(selected).toEqual(["e_recent", "e_sec_sticky"]);
  });

  it("支持 group 互斥组（同组仅保留最高优先级/得分 1 项，且淘汰项不扩散 1 跳）", () => {
    const entries: LorebookCandidateEntry[] = [
      {
        entityId: "e_faction_a",
        name: "盐帮",
        trigger: { group: "faction", priority: 10, relatedEntityIds: ["e_a_ally"] },
        estimatedChars: 200,
      },
      {
        entityId: "e_faction_b",
        name: "漕帮",
        trigger: { group: "faction", priority: 5, relatedEntityIds: ["e_b_ally"] },
        estimatedChars: 200,
      },
      { entityId: "e_a_ally", name: "码头管事", estimatedChars: 150 },
      { entityId: "e_b_ally", name: "船行东家", estimatedChars: 150 },
      { entityId: "e_direct_weapon", name: "雁翎刀", trigger: { group: "weapon", priority: 1 }, estimatedChars: 150 },
      {
        entityId: "e_hop_weapon",
        name: "短匕",
        trigger: { group: "weapon", priority: 99 },
        estimatedChars: 150,
      },
      {
        entityId: "e_hero",
        name: "阿乔",
        trigger: { relatedEntityIds: ["e_hop_weapon"] },
        estimatedChars: 150,
      },
    ];

    const selected = selectLorebookEntities({
      entries,
      scanText: "盐帮与漕帮在码头对峙，阿乔手按雁翎刀。",
    });
    // faction 组 e_faction_a 胜出 -> 拉出 e_a_ally，e_faction_b 被淘汰且绝不拉出 e_b_ally
    // weapon 组 e_direct_weapon（direct 层）胜过 e_hop_weapon（1-hop 层）
    expect(selected).toContain("e_faction_a");
    expect(selected).toContain("e_a_ally");
    expect(selected).not.toContain("e_faction_b");
    expect(selected).not.toContain("e_b_ally");
    expect(selected).toContain("e_direct_weapon");
    expect(selected).not.toContain("e_hop_weapon");
  });

  it("至多 1 跳 relatedEntityIds 递归拉取，绝不发生 2 跳扩展", () => {
    const entries: LorebookCandidateEntry[] = [
      { entityId: "e_1", name: "线索甲", trigger: { relatedEntityIds: ["e_2", "e_1", "e_missing"] }, estimatedChars: 100 },
      { entityId: "e_2", name: "线索乙", trigger: { relatedEntityIds: ["e_3"] }, estimatedChars: 100 },
      { entityId: "e_3", name: "线索丙", trigger: { relatedEntityIds: ["e_4"] }, estimatedChars: 100 },
      { entityId: "e_4", name: "线索丁", estimatedChars: 100 },
    ];
    const selected = selectLorebookEntities({
      entries,
      scanText: "现场只留下了线索甲。",
    });
    expect(selected).toEqual(["e_1", "e_2"]);
  });

  it("按 constant > explicit > direct > sticky > 1-hop 与 entityId 字典序确定性裁剪预算", () => {
    const entries: LorebookCandidateEntry[] = [
      { entityId: "e_hop", name: "关联人物", estimatedChars: 100 },
      { entityId: "e_sticky", name: "旧话茬", trigger: { sticky: 2 }, estimatedChars: 100 },
      { entityId: "e_direct_b", name: "青灯", trigger: { relatedEntityIds: ["e_hop"] }, estimatedChars: 100 },
      { entityId: "e_direct_a", name: "青灯", estimatedChars: 100 },
      { entityId: "e_explicit", name: "显式指定", estimatedChars: 100 },
      { entityId: "e_const", name: "常驻规则", trigger: { constant: true }, estimatedChars: 100 },
    ];

    // 预算 600 全部容纳，验证严格排序（同层同分按 entityId 字典序）
    const all = selectLorebookEntities({
      entries,
      scanText: "桌上一盏青灯。",
      recentHistoryTexts: ["上回提过旧话茬。"],
      explicitEntityIds: ["e_explicit"],
      maxBudgetChars: 600,
    });
    expect(all).toEqual(["e_const", "e_explicit", "e_direct_a", "e_direct_b", "e_sticky", "e_hop"]);

    // 预算 450 仅保留前 4 项（1-hop 与 sticky 依次被裁剪）
    const cropped = selectLorebookEntities({
      entries,
      scanText: "桌上一盏青灯。",
      recentHistoryTexts: ["上回提过旧话茬。"],
      explicitEntityIds: ["e_explicit"],
      maxBudgetChars: 450,
    });
    expect(cropped).toEqual(["e_const", "e_explicit", "e_direct_a", "e_direct_b"]);

    // 默认预算 12_000 生效；maxBudgetChars = 0 合法归零
    const overDefault = selectLorebookEntities({
      entries: [
        { entityId: "e_big_1", name: "长设定甲", trigger: { constant: true }, estimatedChars: 8_000 },
        { entityId: "e_big_2", name: "长设定乙", trigger: { constant: true }, estimatedChars: 8_000 },
        { entityId: "e_small", name: "短设定丙", trigger: { constant: true }, estimatedChars: 3_000 },
      ],
      scanText: "",
    });
    expect(overDefault).toEqual(["e_big_1", "e_small"]);
    expect(selectLorebookEntities({ entries, scanText: "桌上一盏青灯。", maxBudgetChars: 0 })).toEqual([]);
  });
});

describe("visibility.ts 收窄通用背景与停用短词误锁，不降级真实秘密与 %% 隔离防线", () => {
  const pov: BookPovSpec = { mode: "third_limited", entity: "e_lu" };

  it("私密笔记与 %% 批注中的天气/时段背景词和停用短词不误杀正常章节，真实秘密与 %% 行仍严格拦截", () => {
    const ch1Body = "雨停了。窗外下着大雨。\n%% 天色渐暗\n%% 窗外风雪交加，黑衣人在渡口藏了密令\n陆沉推开院门。\n";
    const ch2Body = "雨停了。天色渐暗，窗外风雪交加。“怎么了？”陆沉问了一句，推开茶寮木门。";
    const snapshot: NarrativeSnapshot = {
      volumes: [{ id: "v1", index: 0 }],
      chapters: [
        makeChapter("ch_1", 1, ch1Body, { title: "茶寮", pov, note: "下雨了，真凶其实是崔掌柜" }),
        makeChapter("ch_2", 2, ch2Body, { title: "渡口", pov }),
      ],
      entities: [
        { id: "e_lu", name: "陆沉", facts: [] },
        {
          id: "e_cui",
          name: "崔掌柜",
          facts: [
            {
              id: "f_secret",
              text: "窗外下着大雨，他问怎么了，其实暗中把盐引压在砖下。",
              source: "author",
              validFrom: { chapter: "ch_1", edge: "start" },
              readerFrom: null,
              knowledge: { learned: [] },
            },
          ],
        },
      ],
      diagnostics: [],
      privateNotes: ["雨停了，黑衣人其实是前朝旧部", "不知道，终章才揭晓青铜印归属"],
    };

    // 1. 正常第 2 章含“雨停了”“天色渐暗”“窗外风雪交加”“怎么了”与停用词指令，绝不被误锁
    const normalRevise = compile({
      snapshot,
      target: { kind: "chapter", chapterId: "ch_2" },
      intent: "revise",
      system: "协助润色。",
      instruction: "下雨了，但是窗外风雪交加，天色渐暗，把这句写得克制一点。",
      sources: [{
        id: "target-ch2",
        role: "task-object",
        object: {
          kind: "chapter",
          chapterId: "ch_2",
          fileHashHex: "hash_ch_2",
          range: { fromU16: 0, toU16: ch2Body.length },
          text: ch2Body,
        },
      }],
    });
    expect(normalRevise.kind).toBe("approved");
    if (normalRevise.kind === "approved") {
      expect(normalRevise.request.prompt).toContain(ch2Body);
      expect(JSON.stringify(normalRevise.request)).not.toMatch(/密令|真凶|前朝旧部|青铜印|盐引/u);
    }

    // 2. %% 独占行（含纯天气备注 %% 天色渐暗）在整章审稿中仍彻底剥离，单选仍被阻断
    const noteStart = ch1Body.indexOf("%% 天色渐暗");
    const noteEnd = ch1Body.indexOf("\n", noteStart);
    expect(selectionBoundaries(snapshot, { chapterId: "ch_1", fromU16: noteStart, toU16: noteEnd }).kind).toBe("blocked");

    const blindReview = compile({
      snapshot,
      target: { kind: "chapter", chapterId: "ch_1" },
      intent: "review",
      reviewMode: "blind",
      system: "盲读。",
      instruction: "给意见。",
      sources: [{
        id: "review-ch1",
        role: "task-object",
        object: {
          kind: "chapter",
          chapterId: "ch_1",
          fileHashHex: "hash_ch_1",
          range: { fromU16: 0, toU16: ch1Body.length },
          text: ch1Body,
        },
      }],
    });
    expect(blindReview.kind).toBe("approved");
    if (blindReview.kind === "approved") {
      expect(blindReview.request.prompt).toContain("雨停了。窗外下着大雨。");
      expect(blindReview.request.prompt).toContain("陆沉推开院门。");
      expect(blindReview.request.prompt).not.toContain("%%");
      expect(blindReview.request.prompt).not.toContain("天色渐暗");
      expect(blindReview.request.prompt).not.toContain("黑衣人在渡口藏了密令");
    }

    // 3. 真实秘密防线零降级：指令复述秘密分句/引用秘密片段、以及工具查据携带秘密子串均严格拦截
    for (const instruction of [
      "在这里暗示黑衣人在渡口藏了密令。",
      "在这里暗示真凶其实是崔掌柜。",
      "在这里暗示黑衣人其实是前朝旧部。",
      "在这里暗示终章才揭晓青铜印归属。",
      "在这里暗示“青铜印归属”。",
      "在这里暗示“把盐引压在砖下”。",
    ]) {
      const blocked = compile({
        snapshot,
        target: { kind: "chapter", chapterId: "ch_2" },
        intent: "draft",
        system: "协助写作。",
        instruction,
        sources: [],
      });
      expect(blocked.kind, instruction).toBe("blocked");
    }
    for (const secretQuery of ["青铜印归属", "盐引", "渡口藏了密令"]) {
      const toolCheck = compile({
        snapshot,
        target: { kind: "chapter", chapterId: "ch_2" },
        intent: "draft",
        system: "协助写作。",
        instruction: "继续写。",
        tools: true,
        sources: [],
        turns: [{ calls: [{ id: "q_sec", query: secretQuery }], results: [{ id: "q_sec", sources: [] }] }],
      });
      expect(toolCheck.kind, secretQuery).toBe("approved");
      if (toolCheck.kind === "approved") {
        expect(toolCheck.request.turns, secretQuery).toEqual([]);
        expect(JSON.stringify(toolCheck.request), secretQuery).not.toContain(secretQuery);
      }
    }
  });
});
