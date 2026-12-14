import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { mountV1Book, type BookIndex } from "@zhibi/book";
import type { BoundProfile, CloudEvent, CloudUsage } from "@zhibi/cloud";
import type { ApprovedRequest } from "@zhibi/narrative";
import { suggestLenses } from "../src/shared/creative-lenses.js";
import {
  quotedLine,
  sameKeepLine,
  stripOuterQuotes,
  voiceFeedback,
  type AppendTarget,
  type OfficialTarget,
  type StudioCandidate,
  type StudioMessage,
  type StudioRun,
  type StudioRunEvent,
  type StudioTaskInput,
  type StudioTopic,
} from "../src/shared/studio-contract.js";
import { isFormatMetaDirective, projectPremise } from "../src/utility/creative-methods.js";
import {
  adoptedNarration,
  currentPremises,
  deriveFollowupPremise,
  deriveInitialPremise,
  extendLine,
  withdrawnParts,
} from "../src/utility/studio-premises.js";
import { StudioSession } from "../src/utility/studio-session.js";
import { writeChapters } from "./support/m15-window.js";

type MockStreamHandler = (
  request: ApprovedRequest,
  profile: BoundProfile,
  signal: AbortSignal,
) => AsyncGenerator<CloudEvent>;

const mockStreamRequests: ApprovedRequest[] = [];
let activeStreamHandler: MockStreamHandler | null = null;

vi.mock("@zhibi/cloud", () => ({
  async *stream(request: ApprovedRequest, profile: BoundProfile, signal: AbortSignal): AsyncGenerator<CloudEvent> {
    mockStreamRequests.push(request);
    if (activeStreamHandler === null) throw new Error("测试未配置 mock stream handler");
    yield* activeStreamHandler(request, profile, signal);
  },
}));

const scratch: string[] = [];
afterEach(() => {
  activeStreamHandler = null;
  mockStreamRequests.length = 0;
  for (const dir of scratch.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

function mockUsage(inputTokens = 16, outputTokens = 24): CloudUsage {
  return {
    inputTokens,
    outputTokens,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    totalTokens: inputTokens + outputTokens,
  };
}

function createStudioFixture() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "zhibi-directives-"));
  scratch.push(dir);
  const book = path.join(dir, "book");
  writeChapters(book, [{ id: "c1", title: "封仓夜", order: 1, body: "周砚秋把账册放回柜台。\n门外落下细雨。" }], "盐仓样书");
  const repo = mountV1Book(book);
  const index: BookIndex = {
    async find() {
      return { progress: { state: "ready", indexed: 1, total: 1 }, notice: null, hits: [] };
    },
    close() {},
    refresh() {},
  };
  const profile: BoundProfile = {
    id: "mock-cloud",
    kind: "compatible",
    baseUrl: "https://mock.zhibi.test/v1",
    model: "mock-science-model",
    apiKey: "sk-mock-local-only",
    contextWindow: 32_000,
    maxOutputTokens: 4_096,
  };
  const terminals = new Map<string, Extract<StudioRunEvent, { event: "terminal" }>>();
  const waiters = new Map<string, (event: Extract<StudioRunEvent, { event: "terminal" }>) => void>();
  const session = new StudioSession(
    repo,
    index,
    "book_directives",
    path.join(dir, "studio"),
    async (id) => (id === profile.id ? profile : null),
    (event) => {
      if (event.event !== "terminal") return;
      terminals.set(event.runId, event);
      const resolve = waiters.get(event.runId);
      if (resolve !== undefined) {
        waiters.delete(event.runId);
        resolve(event);
      }
    },
  );
  const created = session.editTopic({ kind: "create", title: "测试主题" });
  const doc = repo.read({ id: "c1" });
  if (doc.kind !== "chapter" || doc.checkoutToken === null) throw new Error("缺少正式章节");
  const target: OfficialTarget = {
    kind: "chapter",
    chapterId: doc.id,
    title: doc.title,
    fileHashHex: doc.fileHashHex,
    checkoutToken: doc.checkoutToken,
    editSessionId: "editor",
    editSeq: 0,
    span: null,
  };
  const appendTarget: AppendTarget = {
    kind: "append",
    volumeId: "v_river",
    volumeTitle: "江岸",
    title: "第二章",
    previous: {
      chapterId: doc.id,
      title: doc.title,
      fileHashHex: doc.fileHashHex,
      checkoutToken: doc.checkoutToken,
    },
  };
  const baseTask: StudioTaskInput = {
    expectedRevision: created.revision,
    intent: "discuss",
    instruction: "先聊聊思路。",
    profileId: "offline",
    decisions: [],
    target,
  };
  async function waitTerminal(runId: string): Promise<Extract<StudioRunEvent, { event: "terminal" }>> {
    const existing = terminals.get(runId);
    if (existing !== undefined) return existing;
    return await new Promise((resolve) => {
      waiters.set(runId, resolve);
    });
  }
  async function runTurn(
    topicId: string,
    task: StudioTaskInput,
    responses: readonly string[],
  ) {
    const preview = await session.preview(topicId, task);
    expect(preview.blocked, preview.notices.join(" / ")).toBe(false);
    const fullTask: StudioTaskInput = {
      ...task,
      profileId: profile.id,
      reviewedMaterials: preview.materials.filter((m) => m.removable).map((m) => m.key),
    };
    const startIndex = mockStreamRequests.length;
    let callIndex = 0;
    activeStreamHandler = async function* () {
      const text = responses[callIndex++];
      if (text === undefined) throw new Error(`第 ${callIndex} 次流式调用缺少受控响应`);
      yield { type: "delta", text };
      yield { type: "round", reason: "stop", calls: [], usage: mockUsage() };
    };
    const prepared = await session.prepareRun(topicId, fullTask);
    prepared.start();
    const terminal = await waitTerminal(prepared.runId);
    const requests = mockStreamRequests.slice(startIndex);
    return { preview, terminal, requests, topic: session.readTopic(topicId) };
  }
  return { session, topic: created, target, appendTarget, baseTask, runTurn };
}

describe("ZB-03：输出形式元指令与保密/撤回分轨", () => {
  it("仅识别封闭词表内的纯输出形式/写法元指令，绝不放行幕后词或故事实体", () => {
    for (const directive of [
      "不要写正文",
      "先别写正文",
      "暂不写正文",
      "不用成稿",
      "只谈思路",
      "只聊思路",
      "先只讨论",
      "只分析",
      "只给简短讨论",
      "只给两条建议",
      "给三个方向",
      "控制字数",
      "简短一点",
      "不要说教",
      "避免说教",
      "别像讲解员",
      "慢节奏",
      "控制字数、简短一点",
      "只谈思路、不要写正文",
    ]) {
      expect(isFormatMetaDirective(directive), directive).toBe(true);
    }

    for (const storyOrSecret of [
      "不要写他其实是凶手",
      "先别写站长伪造了电文",
      "不要告诉妹妹父亲在对街",
      "不要写周砚秋被押走",
      "只分析站长伪造电文的动机",
      "只聊妹妹偷藏账本的事",
      "只给两条关于老马的建议",
      "给三个码头场景",
      "别替她解释",
      "她像讲解员",
      "站长伪造了电文、不要写正文",
      "老周和阿黍、只谈思路",
    ]) {
      expect(isFormatMetaDirective(storyOrSecret), storyOrSecret).toBe(false);
    }
  });

  it("projectPremise 不将纯形式元指令推入 withheld，同时绝不降级真秘密与混合句", () => {
    const pureMeta = projectPremise(
      "地球与栖港相距十二光年。只分析，不要写正文，只谈思路，只给两条建议，控制字数，避免说教，慢节奏。",
      [],
    );
    expect(pureMeta.visible).toBe("地球与栖港相距十二光年。");
    expect(pureMeta.withheld).toEqual([]);

    const mixedSecret = projectPremise(
      "工程师刚到港，先别写站长伪造了电文，不要写正文，只谈思路。",
      [],
    );
    expect(mixedSecret.visible).toBe("工程师刚到港。");
    expect(mixedSecret.withheld).toEqual(["先别写站长伪造了电文", "站长伪造了电文"]);

    for (const [dangerous, core] of [
      ["不要写他其实是凶手。", "他其实是凶手"],
      ["先别写站长伪造了电文。", "站长伪造了电文"],
      ["不要告诉妹妹父亲在对街。", "妹妹父亲在对街"],
    ] as const) {
      const projected = projectPremise(dangerous, []);
      expect(projected.visible, dangerous).toBe("");
      expect(projected.withheld, dangerous).toContain(dangerous);
      expect(projected.withheld, dangerous).toContain(core);
    }
  });

  it("受限主题连续多轮重复“不要写正文，只谈思路”畅通，夹带真秘密或本机备注仍硬拦", async () => {
    const { session, topic, target, baseTask } = createStudioFixture();
    const privateSecret = "父亲就在对街，妹妹还不知道";
    const storedSecret = "先别写站长伪造了电文";

    // 模拟已有受限历史：第 1 轮前提中同时包含受限故事问题、真秘密、防剧透要求与纯输出形式元指令
    const turn1Text = `梳理《封仓夜》后阿黍和老马各自知道与不知道什么。${storedSecret}。不要提前揭底，只分析，不要写正文，只谈思路。`;
    const author1: StudioMessage = { id: "m1", role: "author", text: turn1Text, options: [], target };
    const reply1: StudioMessage = {
      id: "r1",
      role: "assistant",
      text: "可以从码头风声切入。",
      replyTo: "m1",
      restricted: true,
      premises: [{ topicId: topic.id, messageId: "m1", text: turn1Text }],
      options: [],
      target,
    };
    const nextTopic: StudioTopic = {
      ...topic,
      privateNote: privateSecret,
      messages: [author1, reply1],
    };
    session.store.updateTopic(nextTopic);

    // 第 2 轮：重复“不要写正文，只谈思路”且关闭专业辅助，畅通不误拦
    const turn2 = await session.preview(topic.id, {
      ...baseTask,
      messageId: reply1.id,
      lenses: [],
      instruction: "请只从清晨码头茶摊的市井烟火出发构思两段闲笔。不要写正文，只谈思路。",
    });
    expect(turn2.blocked, turn2.notices.join(" / ")).toBe(false);

    // 经 extendLine 推进至第 3 轮：纯输出形式指令不会沉淀为新的故事前提
    const afterTurn2Premises = extendLine(
      { ...baseTask, messageId: reply1.id, instruction: "不要写正文，只谈思路。给三个方向，简短一点。" },
      reply1.premises!,
      topic.id,
      "m2",
    );
    expect(afterTurn2Premises).toEqual(reply1.premises);

    const author2: StudioMessage = { id: "m2", role: "author", text: "不要写正文，只谈思路。", options: [], target };
    const reply2: StudioMessage = {
      id: "r2",
      role: "assistant",
      text: "思路一与思路二。",
      replyTo: "m2",
      restricted: true,
      premises: afterTurn2Premises,
      options: [],
      target,
    };
    session.store.updateTopic({ ...nextTopic, messages: [author1, reply1, author2, reply2] });

    // 第 3 轮：继续说“先别写正文，只聊思路，只给两条建议，避免说教，慢节奏”，依然畅通
    const turn3 = await session.preview(topic.id, {
      ...baseTask,
      messageId: reply2.id,
      lenses: [],
      instruction: "先别写正文，只聊思路，只给两条建议，不要提前揭底，避免说教，慢节奏。",
    });
    expect(turn3.blocked, turn3.notices.join(" / ")).toBe(false);

    // 同轮或次轮夹带真秘密 / 本机 privateNote / 混合句：必须继续硬拦，绝不降级
    for (const blockedInstruction of [
      "不要写正文，先别写站长伪造了电文。",
      "只谈思路，顺便写站长伪造了电文。",
      "不要提前揭底站长伪造了电文。",
      "不要写正文，只谈思路。写父亲就在对街。",
      "只谈思路，不要告诉妹妹父亲就在对街。",
    ]) {
      const blocked = await session.preview(topic.id, {
        ...baseTask,
        messageId: reply2.id,
        lenses: [],
        instruction: blockedInstruction,
      });
      expect(blocked.blocked, blockedInstruction).toBe(true);
    }
  });

  it("extendLine 与 withdrawnParts 剥离纯形式元指令，真故事前提撤回与数量改写仍严格拦截", async () => {
    const { session, topic, target, baseTask } = createStudioFixture();
    const initialTask: StudioTaskInput = { ...baseTask, messageId: undefined, decisions: [] };

    // 纯元指令首问/追问均不沉淀为长效故事前提
    expect(extendLine({ ...initialTask, instruction: "不要写正文，只谈思路。避免说教，慢节奏。" }, [], topic.id, "a1")).toEqual([]);
    expect(extendLine({ ...initialTask, instruction: "先别写正文，只给两条建议，简短一点。" }, [], topic.id, "a2")).toEqual([]);

    // 混合故事前提 + 元指令：只沉淀故事前提
    expect(extendLine({ ...initialTask, instruction: "买主明早八点到。不要写正文，只谈思路。" }, [], topic.id, "a3")).toEqual([
      { topicId: topic.id, messageId: "a3", text: "买主明早八点到。" },
    ]);

    // 混合真秘密 + 元指令：绝不把真秘密当作元指令剥离
    expect(extendLine({ ...initialTask, instruction: "先别写站长伪造了电文，只谈思路。" }, [], topic.id, "a4")).toEqual([
      { topicId: topic.id, messageId: "a4", text: "先别写站长伪造了电文。" },
    ]);

    // withdrawnParts：撤回含纯元指令的旧前提时，真实前提和旧数量严格拦截，纯形式元指令不变成禁词
    const oldPremise = { topicId: topic.id, messageId: "m1", text: "买主明早八点到。不要写正文，只谈思路，控制字数，不要说教。" };
    const editedPremise = { ...oldPremise, text: "买主明早七点到。" };
    const dropped = withdrawnParts([oldPremise], [editedPremise]);
    expect(dropped).toContain("买主明早八点到");
    expect(dropped).toContain("八点");
    expect(dropped).not.toContain("不要写正文");
    expect(dropped).not.toContain("只谈思路");
    expect(dropped).not.toContain("控制字数");
    expect(dropped).not.toContain("不要说教");

    // 数量型纯输出要求不衍生独立数字禁词；真实故事数量仍衍生
    expect(withdrawnParts([{ ...oldPremise, text: "给三个方向" }], [])).toEqual(["给三个方向"]);
    expect(withdrawnParts([{ ...oldPremise, text: "多给三个思路" }], [])).toEqual(["多给三个思路"]);
    expect(withdrawnParts([{ ...oldPremise, text: "简短一点" }], [])).toEqual(["简短一点"]);
    expect(withdrawnParts([{ ...oldPremise, text: "雾季的书铺每年只寄三封信。" }], [{ ...oldPremise, text: "雾季的书铺每年只寄五封信。" }])).toContain("三封");
    expect(withdrawnParts([{ ...oldPremise, text: "不要写站长伪造了电文。" }], [])).toEqual(["不要写站长伪造了电文"]);

    // 会话实测：旧前提改写后，重复“不要写正文，只谈思路”畅通，引用已撤回的“八点”仍硬拦
    const author: StudioMessage = { id: "m1", role: "author", text: oldPremise.text, premiseEdit: editedPremise.text, options: [], target };
    const reply: StudioMessage = { id: "r1", role: "assistant", text: "好的。", replyTo: "m1", premises: [oldPremise], options: [], target };
    session.store.updateTopic({ ...topic, messages: [author, reply] });

    const ok = await session.preview(topic.id, {
      ...baseTask,
      messageId: reply.id,
      instruction: "不要写正文，只谈思路，按七点重排节奏。",
    });
    expect(ok.blocked, ok.notices.join(" / ")).toBe(false);

    const blockedOld = await session.preview(topic.id, {
      ...baseTask,
      messageId: reply.id,
      instruction: "仍按明早八点交接。",
    });
    expect(blockedOld.blocked).toBe(true);
  });
});

describe("ZB-04：必留句外层成对引号兼容与实质改动拦截", () => {
  it("quotedLine、voiceFeedback 与 stripOuterQuotes 正确处理成对外引号与双层嵌套引号", () => {
    const core = "这表走得比你准。";
    expect(quotedLine(`保留“${core}”`)?.keep).toBe(core);
    expect(quotedLine(`保留““${core}””`)?.keep).toBe(`“${core}”`);
    expect(quotedLine(`必须原样保留「“${core}”」`)?.keep).toBe(`“${core}”`);
    expect(quotedLine(`请保留“${core}”，“下一句”不算。`)?.keep).toBe(core);
    expect(quotedLine(`保留““${core}”`)).toBeUndefined();

    expect(voiceFeedback(`用第二版。慢一点。保留““${core}””`)).toEqual({
      side: 1,
      keep: `“${core}”`,
      preference: "慢一点。",
    });
    expect(voiceFeedback(`用 A 版，保留“${core}”`)).toEqual({
      side: 0,
      keep: core,
      preference: "",
    });

    for (const wrapped of [`“${core}”`, `「${core}」`, `『${core}』`, `‘${core}’`, `"${core}"`]) {
      expect(stripOuterQuotes(wrapped)).toBe(core);
      expect(sameKeepLine(core, wrapped)).toBe(true);
      expect(sameKeepLine(wrapped, core)).toBe(true);
    }

    // 非单一外层包裹（前后各自成对或未闭合）绝不误剥引号
    const splitDialog = "“甲说。”她顿了顿，“乙说。”";
    expect(stripOuterQuotes(splitDialog)).toBe(splitDialog);
    expect(sameKeepLine("甲说。”她顿了顿，“乙说。", splitDialog)).toBe(false);
    expect(sameKeepLine(core, `“${core}`)).toBe(false);
    expect(sameKeepLine(core.slice(0, -1), `“${core}”`)).toBe(false);
  });

  it("外层成对引号存在性差异重申同一必留句时通过并沿用完整原锁；漏标点或改字仍抛 NEEDS_REVIEW", async () => {
    const core = "这表走得比你准。";
    for (const lockedLine of [`“${core}”`, `「${core}」`, `『${core}』`, `‘${core}’`, `"${core}"`]) {
      const { session, topic, target, baseTask } = createStudioFixture();
      const withBrief = session.editTopic({
        kind: "setBrief",
        topicId: topic.id,
        expectedRevision: topic.revision,
        target,
        brief: { change: "", cost: "", visible: "", preference: "", keep: lockedLine },
      });

      for (const instruction of [
        `必须原样保留“${core}”`,
        `请逐字保留「${core}」`,
        `务必保留『${core}』`,
        `保留““${core}””`,
        `保留「${lockedLine}」`,
      ]) {
        const preview = await session.preview(topic.id, {
          ...baseTask,
          expectedRevision: withBrief.revision,
          intent: "draft",
          instruction,
        });
        expect(preview.blocked, `${lockedLine} vs ${instruction}`).toBe(false);
        const keepMaterial = preview.materials.find((item) => item.label === "必留原句");
        expect(keepMaterial?.text, `${lockedLine} vs ${instruction}`).toBe(`必留原句（逐字）：${lockedLine}`);
      }

      // 任何实质正文/标点改动仍必须抛出 NEEDS_REVIEW
      for (const altered of [
        "必须原样保留“这表走得比你准”", // 漏句号
        "必须原样保留“这表走得比你准！”", // 换标点
        "必须原样保留“这表走得比我准。”", // 换字
        "必须原样保留“这表走得比你更准。”", // 多字
        "必须原样保留“这表走得比你准。 ”", // 多空格
      ]) {
        await expect(
          session.preview(topic.id, {
            ...baseTask,
            expectedRevision: withBrief.revision,
            intent: "draft",
            instruction: altered,
          }),
        ).rejects.toMatchObject({ code: "NEEDS_REVIEW", message: expect.stringContaining("必留句不同") });
      }
    }
  });

  it("沿用候选原锁（previousLock）时也兼容外层定界引号并保持完整原锁", async () => {
    const { session, topic, target, baseTask } = createStudioFixture();
    const lockedLine = "“这表走得比你准。”";
    const candidate: StudioCandidate = {
      ref: { id: "cand-1", version: 1 },
      title: "封仓夜",
      text: `周砚秋抬眼，${lockedLine}`,
      keep: lockedLine,
      target,
      parents: [],
      decisions: [],
      runId: "run-1",
      scene: {},
      replacement: null,
      at: 0,
    };
    const run: StudioRun = {
      id: "run-1",
      task: { ...baseTask, id: "t-1", topicId: topic.id, intent: "draft", keep: lockedLine },
      state: "completed",
      phase: "finished",
      preview: "",
      message: null,
      usage: null,
      materials: [],
      result: candidate.ref,
      opinionIds: [],
      at: 0,
    };
    session.store.updateTopic({ ...topic, candidates: [candidate], runs: [run] });

    const preview = await session.preview(topic.id, {
      ...baseTask,
      intent: "draft",
      parents: [candidate.ref],
      instruction: "按原稿另写一版，保留“这表走得比你准。”",
    });
    expect(preview.blocked).toBe(false);
    expect(preview.materials.find((item) => item.label === "必留原句")?.text).toBe(`必留原句（逐字）：${lockedLine}`);

    await expect(
      session.preview(topic.id, {
        ...baseTask,
        intent: "draft",
        parents: [candidate.ref],
        instruction: "按原稿另写一版，保留“这表走得比你准”",
      }),
    ).rejects.toMatchObject({ code: "NEEDS_REVIEW" });
  });
});

describe("ZB-07：专业推荐分句级局部否定与反例保护", () => {
  it("从 inherited 中精确移除被显式否定的方法，同时保留肯定或未否定的其他方法", () => {
    expect(suggestLenses("不谈科技推演", ["science", "society"])).toEqual(["society"]);
    expect(suggestLenses("不要科技/科学推演", ["science", "perspective"])).toEqual(["perspective"]);
    expect(suggestLenses("不要悬疑，保留角色认知", ["mystery", "perspective"])).toEqual(["perspective"]);
    expect(suggestLenses("不要悬疑，保留角色认知", ["mystery"])).toEqual(["perspective"]);
    expect(suggestLenses("不要悬疑但保留角色认知", ["mystery"])).toEqual(["perspective"]);
    expect(suggestLenses("不用社会演化，只做科技推演", ["society"])).toEqual(["science"]);
    expect(suggestLenses("不用社会演化只做科技推演", ["society"])).toEqual(["science"]);
    expect(suggestLenses("不用悬疑线索，同时保留科技推演", ["mystery", "science"])).toEqual(["science"]);
    expect(suggestLenses("去掉悬疑，关闭角色认知", ["mystery", "perspective", "science"])).toEqual(["science"]);
    expect(suggestLenses("不讨论文明演化，改用角色认知", ["society"])).toEqual(["perspective"]);
    expect(suggestLenses("非悬疑，普通日常对话", ["mystery"])).toEqual([]);
    expect(
      suggestLenses(
        "不谈查案和悬疑。请只从淮北盐场清晨的市井烟火和旧年师徒情分出发，构思两段茶摊闲笔。",
        ["mystery"],
      ),
    ).toEqual([]);
    expect(suggestLenses("不要悬疑，不过可以仅用角色认知", ["mystery"])).toEqual(["perspective"]);
    expect(suggestLenses("不要悬疑，只保留角色认知", ["mystery", "perspective"])).toEqual(["perspective"]);
    expect(suggestLenses("不谈社会制度，推演这项技术十年后的代价", ["society"])).toEqual(["science"]);
  });

  it("关键反例：不要提前揭底、别剧透、主角不知情、无法突破光速等绝不误删对应方法", () => {
    expect(suggestLenses("不要提前揭底，给三个悬疑后果")).toEqual(["mystery"]);
    expect(suggestLenses("不要提前揭底，给三个悬疑后果", ["mystery"])).toEqual(["mystery"]);
    expect(suggestLenses("别剧透，继续设计伏笔回收", ["mystery"])).toEqual(["mystery"]);
    expect(suggestLenses("不要泄底，但要保留悬念", ["mystery"])).toEqual(["mystery"]);
    expect(suggestLenses("主角不知情，不要提前揭底")).toEqual(["mystery", "perspective"]);
    expect(suggestLenses("角色不知道真相，严格写有限视角", ["mystery", "perspective"])).toEqual(["mystery", "perspective"]);
    expect(suggestLenses("现有通信技术无法突破光速，不要提前揭底")).toEqual(["science", "mystery"]);
    expect(suggestLenses("这段要特别悬疑，别关闭角色认知", ["perspective"])).toEqual(["mystery", "perspective"]);
    expect(suggestLenses("不要去掉角色认知", ["perspective"])).toEqual(["perspective"]);
  });

  it("纯日常指令不误触发任何专业方法", () => {
    expect(suggestLenses("请只从清晨码头茶摊听闻风声出发，写两段市井闲笔。")).toEqual([]);
    expect(suggestLenses("把这段母女争执改得更克制一些。")).toEqual([]);
    expect(suggestLenses("不要写正文，只谈思路，只给两条建议。")).toEqual([]);
  });
});

describe("C-03：首轮/追问派生前提不误判改撤，真实更正/撤回严格拦截", () => {
  const SCIENCE_RULE = "深空站与基地相距100万公里，常规电磁波单程延迟约3.3秒，无法实时零延迟闭环。";
  const ANALYTICAL_REPLY = "围绕100万公里的往返时延，可以从签核错位、自动接管权责和延迟核验三条思路比较利弊。";
  const ANALYTICAL_SCENE_1 = "比较基地与深空站两套时间戳口径对事故责任认定的结构性影响";
  const ANALYTICAL_SCENE_2 = "评估自动接管权限下放后深空站内部权责边界的变化";
  const FIRST_ROUND_RESPONSE = JSON.stringify({
    reply: ANALYTICAL_REPLY,
    rules: [SCIENCE_RULE],
    insights: [{ kind: "known", text: "真空光速约每秒30万公里，100万公里单程传播超过三秒。" }],
    options: [
      {
        title: "延迟签核错位",
        consequence: "基地的停机指令比深空站应急切换晚到三秒，引发责任争议。",
        scenes: [ANALYTICAL_SCENE_1, ANALYTICAL_SCENE_2],
        sceneSources: [["深空站和基地相距100万公里"], []],
      },
      {
        title: "本地预置代理接管",
        consequence: "深空站依赖本地规则先行动，事后再向基地补交日志。",
        scenes: ["分析预置阈值与人工覆写之间的冲突结构"],
        sceneSources: [[]],
      },
      {
        title: "分段缓冲窗口",
        consequence: "双方预先约定十秒缓冲窗口，但代价是响应速度下降。",
        scenes: ["对比十秒缓冲机制对舱压失控与误报两类风险的权衡"],
        sceneSources: [[]],
      },
    ],
  });

  it("正例：首轮含元指令讨论后，次轮追问、allowDraft 选后起草与手选起草均保留 science rules 与完整 discussionExcerpt", async () => {
    for (const firstInstruction of [
      "深空站和基地相距100万公里。先聊三个实质不同的处理方向，不要直接写正文。",
      "深空站和基地相距100万公里。先聊三个实质不同的方向，不要直接写正文。",
    ]) {
      const { session, topic, appendTarget, runTurn } = createStudioFixture();
      const round1 = await runTurn(
        topic.id,
        {
          expectedRevision: topic.revision,
          intent: "discuss",
          instruction: firstInstruction,
          profileId: "mock-cloud",
          decisions: [],
          lenses: ["science"],
          target: appendTarget,
        },
        [FIRST_ROUND_RESPONSE],
      );
      expect(round1.terminal).toMatchObject({ state: "completed", message: null });

      const author1 = round1.topic.messages.find((m) => m.role === "author")!;
      const reply1 = round1.topic.messages.find((m) => m.role === "assistant")!;
      expect(author1.text).toBe(firstInstruction);
      expect(reply1.premises).toEqual([
        { topicId: topic.id, messageId: author1.id, text: deriveInitialPremise(firstInstruction) },
      ]);
      expect(reply1.premises![0]!.text).not.toBe(author1.text);
      expect(reply1.expertise?.rules).toEqual([SCIENCE_RULE]);

      // 关键契约：首轮剥离元指令后的正常派生前提，currentPremises 必须返回 changed: false
      const resolved = currentPremises(reply1.premises!, (id) => session.storedTopic(id), false);
      expect(resolved).toEqual({ premises: reply1.premises, changed: false });

      // 次轮追问 discuss：保留 science rules、助手回复正文与分析性场景，绝不退化为“缺少有效依据”
      const followup = await runTurn(
        topic.id,
        {
          expectedRevision: round1.topic.revision,
          intent: "discuss",
          messageId: reply1.id,
          instruction: "再展开比较第一种和第二种处理的制度代价？",
          profileId: "mock-cloud",
          decisions: [],
          lenses: ["science"],
          target: appendTarget,
        },
        [JSON.stringify({
          reply: "第一种把争议留在事后追责，第二种把压力前移到值班员。",
          rules: [SCIENCE_RULE],
          insights: [{ kind: "inference", text: "权责边界会决定日志校验的严格程度。" }],
          options: [],
        })],
      );
      expect(followup.terminal).toMatchObject({ state: "completed", message: null });
      const followupMaterialText = followup.preview.materials.map((m) => m.text).join("\n");
      expect(followupMaterialText).toContain(SCIENCE_RULE);
      expect(followupMaterialText).toContain(ANALYTICAL_REPLY);
      expect(followupMaterialText).toContain(ANALYTICAL_SCENE_1);
      expect(followupMaterialText).toContain(ANALYTICAL_SCENE_2);
      expect(followupMaterialText).not.toContain("此走向缺少有效依据，请勿据此起草");
      expect(followup.requests[0]!.prompt).toContain(SCIENCE_RULE);
      expect(followup.requests[0]!.prompt).toContain(ANALYTICAL_REPLY);
      expect(followup.requests[0]!.prompt).toContain(ANALYTICAL_SCENE_1);

      // 次轮 allowDraft 选方向直接起草：讨论摘录不退化、choices 可选、起草轮继续保留 science rules
      const allowDraftRun = await runTurn(
        topic.id,
        {
          expectedRevision: followup.topic.revision,
          intent: "discuss",
          allowDraft: true,
          messageId: reply1.id,
          instruction: "就按第一个方向直接写这一章。",
          profileId: "mock-cloud",
          decisions: [],
          lenses: ["science"],
          target: appendTarget,
        },
        [
          JSON.stringify({ reply: "按第一个方向起草。", options: [], draft: { option: 1, order: "original" } }),
          `${JSON.stringify({ kind: "chapter", title: "三秒之差" })}\n值班台上的倒计时跳完三秒，停机令才从基站落到终端。\n[[章末]]`,
        ],
      );
      expect(allowDraftRun.terminal).toMatchObject({ state: "completed", message: null });
      expect(allowDraftRun.terminal.result).not.toBeNull();
      expect(allowDraftRun.requests).toHaveLength(2);
      expect(allowDraftRun.requests[0]!.prompt).toContain(SCIENCE_RULE);
      expect(allowDraftRun.requests[0]!.prompt).toContain(ANALYTICAL_REPLY);
      expect(allowDraftRun.requests[0]!.prompt).toContain(ANALYTICAL_SCENE_1);
      expect(allowDraftRun.requests[0]!.prompt).not.toContain("此走向缺少有效依据，请勿据此起草");
      expect(allowDraftRun.requests[1]!.prompt).toContain(SCIENCE_RULE);
      expect(allowDraftRun.requests[1]!.prompt).toContain(ANALYTICAL_SCENE_1);

      // 手动选定方向后发起 draft 预览，同样保留 science rules 与分析性场景
      const chosen = session.editTopic({
        kind: "selectDirection",
        topicId: topic.id,
        expectedRevision: allowDraftRun.topic.revision,
        messageId: reply1.id,
        optionId: reply1.options[0]!.id,
        scenes: reply1.options[0]!.scenes,
        target: appendTarget,
      });
      const draftPreview = await session.preview(topic.id, {
        expectedRevision: chosen.revision,
        intent: "draft",
        instruction: "按选定方向写这一章。",
        profileId: "mock-cloud",
        decisions: [chosen.decisions.at(-1)!.ref],
        lenses: ["science"],
        target: appendTarget,
      });
      expect(draftPreview.blocked, draftPreview.notices.join(" / ")).toBe(false);
      const draftMaterials = draftPreview.materials.map((m) => m.text).join("\n");
      expect(draftMaterials).toContain(SCIENCE_RULE);
      expect(draftMaterials).toContain(ANALYTICAL_SCENE_1);
    }
  });

  it("反例 1：行内 amendPremises 改写与撤回后，次轮及后续轮 currentPremises 均为 changed: true，清理旧 science rules 并拦截旧数值", async () => {
    const { session, topic, appendTarget, runTurn } = createStudioFixture();
    const round1 = await runTurn(
      topic.id,
      {
        expectedRevision: topic.revision,
        intent: "discuss",
        instruction: "深空站和基地相距100万公里。先聊三个实质不同的处理方向，不要直接写正文。",
        profileId: "mock-cloud",
        decisions: [],
        lenses: ["science"],
        target: appendTarget,
      },
      [FIRST_ROUND_RESPONSE],
    );
    const author1 = round1.topic.messages.find((m) => m.role === "author")!;
    const reply1 = round1.topic.messages.find((m) => m.role === "assistant")!;

    // 次轮行内更正：把 100万公里 改成 200万公里
    const round2 = await runTurn(
      topic.id,
      {
        expectedRevision: round1.topic.revision,
        intent: "discuss",
        messageId: reply1.id,
        instruction: "把100万公里改成200万公里",
        profileId: "mock-cloud",
        decisions: [],
        lenses: ["science"],
        target: appendTarget,
      },
      [JSON.stringify({
        reply: "改按200万公里重新评估延迟与接管方案。",
        rules: ["深空站与基地相距200万公里，常规电磁波单程延迟约6.7秒。"],
        insights: [{ kind: "known", text: "距离加倍后单程传播时间同步加倍。" }],
        options: [],
      })],
    );
    expect(round2.terminal).toMatchObject({ state: "completed", message: null });
    // 次轮更正本身已清理旧 science rules 且更新了前提文本
    const round2MaterialText = round2.preview.materials.map((m) => m.text).join("\n");
    expect(round2MaterialText).not.toContain(SCIENCE_RULE);
    expect(round2MaterialText).toContain("200万公里");

    const reply2 = round2.topic.messages.filter((m) => m.role === "assistant").at(-1)!;
    // 行内更正不会写入 message.premiseEdit，但 reply2.premises 已被改写为 200万公里
    expect(round2.topic.messages.find((m) => m.id === author1.id)?.premiseEdit).toBeUndefined();
    expect(reply2.premises![0]!.text).toContain("200万公里");
    expect(withdrawnParts(reply1.premises!, reply2.premises!)).toEqual(
      expect.arrayContaining(["深空站和基地相距100万公里", "100万公里"]),
    );

    // 后续轮 currentPremises 必须仍判 changed: true（既非原文，也非正常首轮/追问派生）
    expect(currentPremises(reply2.premises!, (id) => session.storedTopic(id), false)).toEqual({
      premises: reply2.premises,
      changed: true,
    });

    // 后续轮继续引用原方案线时，旧 science rules 保持清理，旧数值 100万公里 仍被硬拦
    const round3Ok = await session.preview(topic.id, {
      expectedRevision: round2.topic.revision,
      intent: "discuss",
      messageId: reply2.id,
      optionMessageId: reply1.id,
      instruction: "按200万公里重新核对各方向。",
      profileId: "mock-cloud",
      decisions: [],
      lenses: ["science"],
      target: appendTarget,
    });
    expect(round3Ok.blocked, round3Ok.notices.join(" / ")).toBe(false);
    const round3Text = round3Ok.materials.map((m) => m.text).join("\n");
    expect(round3Text).not.toContain(SCIENCE_RULE);
    expect(round3Text).not.toContain("100万公里");
    expect(round3Text).not.toContain(ANALYTICAL_SCENE_1);

    const round3Blocked = await session.preview(topic.id, {
      expectedRevision: round2.topic.revision,
      intent: "discuss",
      messageId: reply2.id,
      optionMessageId: reply1.id,
      instruction: "仍按100万公里计算信号延迟。",
      profileId: "mock-cloud",
      decisions: [],
      lenses: ["science"],
      target: appendTarget,
    });
    expect(round3Blocked.blocked).toBe(true);

    // 行内“撤回前提...”部分撤回同样触发 changed: true
    const dropFixture = createStudioFixture();
    const dropRound1 = await dropFixture.runTurn(
      dropFixture.topic.id,
      {
        expectedRevision: dropFixture.topic.revision,
        intent: "discuss",
        instruction: "深空站和基地相距100万公里。中继船每三天补给一次。不要直接写正文。",
        profileId: "mock-cloud",
        decisions: [],
        lenses: ["science"],
        target: dropFixture.appendTarget,
      },
      [FIRST_ROUND_RESPONSE],
    );
    const dropReply1 = dropRound1.topic.messages.find((m) => m.role === "assistant")!;
    const dropRound2 = await dropFixture.runTurn(
      dropFixture.topic.id,
      {
        expectedRevision: dropRound1.topic.revision,
        intent: "discuss",
        messageId: dropReply1.id,
        instruction: "撤回前提中继船每三天补给一次。",
        profileId: "mock-cloud",
        decisions: [],
        lenses: ["science"],
        target: dropFixture.appendTarget,
      },
      [JSON.stringify({ reply: "已按撤回后的前提重新分析。", rules: [], insights: [], options: [] })],
    );
    const dropReply2 = dropRound2.topic.messages.filter((m) => m.role === "assistant").at(-1)!;
    expect(currentPremises(dropReply2.premises!, (id) => dropFixture.session.storedTopic(id), false).changed).toBe(true);
    expect(withdrawnParts(dropReply1.premises!, dropReply2.premises!)).toEqual(
      expect.arrayContaining(["中继船每三天补给一次", "三天"]),
    );
  });

  it("反例 2：方向栏 setPremise 显式修改与 null 撤回均返回 changed: true，旧 rules 与旧前提严格拦截", async () => {
    const { session, topic, appendTarget, runTurn } = createStudioFixture();
    const round1 = await runTurn(
      topic.id,
      {
        expectedRevision: topic.revision,
        intent: "discuss",
        instruction: "深空站和基地相距100万公里。先聊三个实质不同的方向，不要直接写正文。",
        profileId: "mock-cloud",
        decisions: [],
        lenses: ["science"],
        target: appendTarget,
      },
      [FIRST_ROUND_RESPONSE],
    );
    const author1 = round1.topic.messages.find((m) => m.role === "author")!;
    const reply1 = round1.topic.messages.find((m) => m.role === "assistant")!;

    // (1) 方向栏显式修改为新前提
    const editedTopic = session.editTopic({
      kind: "setPremise",
      topicId: topic.id,
      expectedRevision: round1.topic.revision,
      messageId: author1.id,
      text: "深空站和基地相距200万公里。",
    });
    const resolvedEdited = currentPremises(reply1.premises!, (id) => session.storedTopic(id), false);
    expect(resolvedEdited).toEqual({
      premises: [{ topicId: topic.id, messageId: author1.id, text: "深空站和基地相距200万公里。" }],
      changed: true,
    });

    const editedPreview = await session.preview(topic.id, {
      expectedRevision: editedTopic.revision,
      intent: "discuss",
      messageId: reply1.id,
      instruction: "按200万公里重新讨论方向。",
      profileId: "mock-cloud",
      decisions: [],
      lenses: ["science"],
      target: appendTarget,
    });
    expect(editedPreview.blocked, editedPreview.notices.join(" / ")).toBe(false);
    const editedText = editedPreview.materials.map((m) => m.text).join("\n");
    expect(editedText).toContain("深空站和基地相距200万公里。");
    expect(editedText).not.toContain(SCIENCE_RULE);
    expect(editedText).not.toContain("100万公里");

    const blockedOldValue = await session.preview(topic.id, {
      expectedRevision: editedTopic.revision,
      intent: "discuss",
      messageId: reply1.id,
      instruction: "还是沿用100万公里来算。",
      profileId: "mock-cloud",
      decisions: [],
      lenses: ["science"],
      target: appendTarget,
    });
    expect(blockedOldValue.blocked).toBe(true);

    // 即使在方向栏显式保存与派生结果相同的字符串，message.premiseEdit !== undefined 仍须判 changed: true
    const sameTextEdited = session.editTopic({
      kind: "setPremise",
      topicId: topic.id,
      expectedRevision: editedTopic.revision,
      messageId: author1.id,
      text: deriveInitialPremise(author1.text),
    });
    expect(currentPremises(reply1.premises!, (id) => session.storedTopic(id), false).changed).toBe(true);

    // (2) 方向栏 null 撤回
    const withdrawnTopic = session.editTopic({
      kind: "setPremise",
      topicId: topic.id,
      expectedRevision: sameTextEdited.revision,
      messageId: author1.id,
      text: null,
    });
    expect(currentPremises(reply1.premises!, (id) => session.storedTopic(id), false)).toEqual({
      premises: [],
      changed: true,
    });

    const withdrawnPreview = await session.preview(topic.id, {
      expectedRevision: withdrawnTopic.revision,
      intent: "discuss",
      messageId: reply1.id,
      instruction: "不设距离前提，聊人物关系。",
      profileId: "mock-cloud",
      decisions: [],
      lenses: ["science"],
      target: appendTarget,
    });
    expect(withdrawnPreview.blocked, withdrawnPreview.notices.join(" / ")).toBe(false);
    expect(withdrawnPreview.materials.some((m) => m.key.startsWith("author:"))).toBe(false);
    expect(withdrawnPreview.materials.map((m) => m.text).join("\n")).not.toContain(SCIENCE_RULE);

    const blockedAfterWithdraw = await session.preview(topic.id, {
      expectedRevision: withdrawnTopic.revision,
      intent: "discuss",
      messageId: reply1.id,
      instruction: "按深空站和基地相距100万公里推演。",
      profileId: "mock-cloud",
      decisions: [],
      lenses: ["science"],
      target: appendTarget,
    });
    expect(blockedAfterWithdraw.blocked).toBe(true);
  });

  it("反例 3：追问句混带陈述与问句（未改撤前提）时，currentPremises 返回 changed: false 且保留规则与完整讨论摘录", async () => {
    const { session, topic, appendTarget, runTurn } = createStudioFixture();
    const round1 = await runTurn(
      topic.id,
      {
        expectedRevision: topic.revision,
        intent: "discuss",
        instruction: "深空站和基地相距100万公里。先聊三个实质不同的方向，不要直接写正文。",
        profileId: "mock-cloud",
        decisions: [],
        lenses: ["science"],
        target: appendTarget,
      },
      [FIRST_ROUND_RESPONSE],
    );
    const reply1 = round1.topic.messages.find((m) => m.role === "assistant")!;

    const followupInstruction = "中继站每六小时断电十分钟。这会让哪条走向最先失效？不要直接写正文。";
    const followupRule = "中继站存在每六小时十分钟的周期性断电黑窗，须纳入通信窗口约束。";
    const followupReplyText = "周期性断电黑窗会让依赖实时复核的方案先暴露脆弱性。";
    const followupScene = "比较六小时黑窗与人工值班交接重叠时的决策风险";

    const round2 = await runTurn(
      topic.id,
      {
        expectedRevision: round1.topic.revision,
        intent: "discuss",
        messageId: reply1.id,
        instruction: followupInstruction,
        profileId: "mock-cloud",
        decisions: [],
        lenses: ["science"],
        target: appendTarget,
      },
      [JSON.stringify({
        reply: followupReplyText,
        rules: [followupRule],
        insights: [{ kind: "inference", text: "断电黑窗会放大延迟确认的累积误差。" }],
        options: [
          {
            title: "黑窗前强制锁权",
            consequence: "进入断电前先由深空站锁定操作权，避免指令悬挂。",
            scenes: [followupScene],
            sceneSources: [["中继站每六小时断电十分钟"]],
          },
        ],
      })],
    );
    expect(round2.terminal).toMatchObject({ state: "completed", message: null });

    const author2 = round2.topic.messages.filter((m) => m.role === "author").at(-1)!;
    const reply2 = round2.topic.messages.filter((m) => m.role === "assistant").at(-1)!;
    expect(author2.text).toBe(followupInstruction);
    expect(deriveFollowupPremise(followupInstruction)).toBe("中继站每六小时断电十分钟。");
    expect(reply2.premises).toHaveLength(2);
    expect(reply2.premises![1]).toEqual({
      topicId: topic.id,
      messageId: author2.id,
      text: "中继站每六小时断电十分钟。",
    });

    // 关键契约：追问混带陈述+问句+元指令，currentPremises 绝不误判为改撤
    expect(currentPremises(reply2.premises!, (id) => session.storedTopic(id), false)).toEqual({
      premises: reply2.premises,
      changed: false,
    });

    const round3Preview = await session.preview(topic.id, {
      expectedRevision: round2.topic.revision,
      intent: "discuss",
      messageId: reply2.id,
      instruction: "把黑窗前锁权的代价再聊细一点？",
      profileId: "mock-cloud",
      decisions: [],
      lenses: ["science"],
      target: appendTarget,
    });
    expect(round3Preview.blocked, round3Preview.notices.join(" / ")).toBe(false);
    const round3Text = round3Preview.materials.map((m) => m.text).join("\n");
    expect(round3Text).toContain("深空站和基地相距100万公里。");
    expect(round3Text).toContain("中继站每六小时断电十分钟。");
    expect(round3Text).toContain(followupRule);
    expect(round3Text).toContain(followupReplyText);
    expect(round3Text).toContain(followupScene);
    expect(round3Text).not.toContain("此走向缺少有效依据，请勿据此起草");
  });

  it("续章冻结路径（frozen = true）下 adoptedNarration 与 currentPremises 无冲突，且尊重显式改撤不泄漏额外分句", async () => {
    const { session, topic, target, appendTarget, baseTask } = createStudioFixture();
    const author: StudioMessage = {
      id: "draft-author",
      role: "author",
      text: "第三人称有限视角，写整章。不要说教，慢节奏。密信藏在梁上。",
      options: [],
      target,
    };
    const draft: StudioCandidate = {
      ref: { id: "cand-narration", version: 1 },
      title: "封仓夜",
      text: "周砚秋把账册放回柜台。\n门外落下细雨。",
      target,
      parents: [],
      decisions: [],
      premises: [{ topicId: topic.id, messageId: author.id, text: deriveInitialPremise(author.text) }],
      runId: "run-narration",
      scene: {},
      replacement: null,
      at: 0,
    };
    const run: StudioRun = {
      id: "run-narration",
      task: { ...baseTask, id: author.id, topicId: topic.id, intent: "draft", instruction: author.text, target },
      state: "completed",
      phase: "finished",
      preview: "",
      message: null,
      usage: null,
      materials: [],
      result: draft.ref,
      opinionIds: [],
      at: 0,
    };
    const adoptedTopic: StudioTopic = {
      ...topic,
      messages: [author],
      candidates: [draft],
      runs: [run],
      adoptions: [{
        candidate: draft.ref,
        chapterId: target.chapterId,
        fileHashHex: target.fileHashHex,
        editSessionId: "editor",
        saveId: "save-1",
        editSeq: 1,
        at: 1,
      }],
    };
    session.store.updateTopic(adoptedTopic);

    const lookup = (id: string) => session.storedTopic(id);
    const voice = adoptedNarration(adoptedTopic, draft.ref.id, draft.premises!);
    expect(voice).toEqual([{ topicId: topic.id, messageId: author.id, text: "第三人称有限视角" }]);
    // frozen = true 续章提取的人称子句不应误判为改撤，也不应泄漏同句中的秘密或元指令
    expect(currentPremises(voice, lookup, true)).toEqual({ premises: voice, changed: false });

    const contPreview = await session.preview(topic.id, {
      expectedRevision: adoptedTopic.revision,
      intent: "draft",
      continuation: true,
      instruction: "从这里继续。",
      profileId: "mock-cloud",
      decisions: [],
      target: appendTarget,
    });
    expect(contPreview.blocked, contPreview.notices.join(" / ")).toBe(false);
    const contText = contPreview.materials.map((m) => m.text).join("\n");
    expect(contText).toContain("第三人称有限视角");
    expect(contText).not.toMatch(/密信|不要说教|慢节奏/u);

    // 显式改写 premiseEdit 后：frozen = true 保持仅取人称分句（不展开其他秘密分句），且 changed: true
    const edited = session.editTopic({
      kind: "setPremise",
      topicId: topic.id,
      expectedRevision: adoptedTopic.revision,
      messageId: author.id,
      text: "用妹妹的第一人称。底牌藏在暗格。",
    });
    const editedVoice = adoptedNarration(edited, draft.ref.id, []);
    expect(editedVoice).toEqual([{ topicId: topic.id, messageId: author.id, text: "用妹妹的第一人称" }]);
    expect(currentPremises(editedVoice, lookup, true)).toEqual({ premises: editedVoice, changed: true });

    const editedContPreview = await session.preview(topic.id, {
      expectedRevision: edited.revision,
      intent: "draft",
      continuation: true,
      instruction: "从这里继续。",
      profileId: "mock-cloud",
      decisions: [],
      target: appendTarget,
    });
    const editedContText = editedContPreview.materials.map((m) => m.text).join("\n");
    expect(editedContText).toContain("用妹妹的第一人称");
    expect(editedContText).not.toContain("底牌藏在暗格");

    // 显式 null 撤回后：adoptedNarration 返回空，frozen = true 同样跳过并返回 changed: true
    session.editTopic({
      kind: "setPremise",
      topicId: topic.id,
      expectedRevision: edited.revision,
      messageId: author.id,
      text: null,
    });
    expect(adoptedNarration(session.storedTopic(topic.id), draft.ref.id, [])).toEqual([]);
    expect(currentPremises(voice, lookup, true)).toEqual({ premises: [], changed: true });
  });
});
