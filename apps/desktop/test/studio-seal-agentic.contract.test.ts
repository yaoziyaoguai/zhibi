import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { MessageChannel } from "node:worker_threads";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mountV1Book, type BookIndex, type MessagePortEndpoint } from "@zhibi/book";
import { stream, type BoundProfile, type CloudEvent, type StreamOptions } from "@zhibi/cloud";
import type { ApprovedRequest } from "@zhibi/narrative";
import { connectBookAndStudio } from "../src/renderer/studio-client.js";
import type {
  AppendTarget,
  ChapterSealBundle,
  OfficialTarget,
  StudioMessage,
  StudioRunEvent,
  StudioTaskInput,
} from "../src/shared/studio-contract.js";
import { projectPremise } from "../src/utility/creative-methods.js";
import { sceneFilter } from "../src/utility/studio-brief.js";
import { draftDelta, normalizeCjkProsePunctuation, readDiscussion, readDraft, readReplacement, taskInstructions } from "../src/utility/studio-output.js";
import { collectTimelineEvidence } from "../src/utility/studio-state-index.js";
import { serveBookAndStudio } from "../src/utility/studio-port.js";
import { StudioSession } from "../src/utility/studio-session.js";
import { chapter, writeChapters } from "./support/m15-window.js";

type CapturedStreamCall = {
  readonly request: ApprovedRequest;
  readonly profile: BoundProfile;
  readonly options?: StreamOptions & { readonly cacheRetention?: "none" | "short" | "long" };
};

const streamCalls: CapturedStreamCall[] = [];
const queuedResponses: Array<string | Error | (() => string | Error)> = [];

vi.mock("@zhibi/cloud", () => ({
  stream: vi.fn(async function* (
    request: ApprovedRequest,
    profile: BoundProfile,
    _signal?: AbortSignal,
    options?: StreamOptions & { readonly cacheRetention?: "none" | "short" | "long" },
  ): AsyncGenerator<CloudEvent> {
    options?.beforeSend?.();
    streamCalls.push({ request, profile, options });
    const next = queuedResponses.shift();
    if (next === undefined) {
      yield { type: "round", reason: "error", calls: [], usage: null };
      return;
    }
    const resolved = typeof next === "function" ? next() : next;
    if (resolved instanceof Error) throw resolved;
    yield { type: "delta", text: resolved };
    yield {
      type: "round",
      reason: "stop",
      calls: [],
      usage: { inputTokens: 100, outputTokens: 50, cacheReadTokens: 0, cacheWriteTokens: 0, totalTokens: 150 },
    };
  }),
}));

const scratch: string[] = [];

beforeEach(() => {
  vi.stubGlobal("fetch", vi.fn(() => { throw new Error("契约测试不允许联网"); }));
});

afterEach(() => {
  const fetch = globalThis.fetch;
  vi.unstubAllGlobals();
  vi.mocked(stream).mockClear();
  streamCalls.length = 0;
  queuedResponses.length = 0;
  for (const dir of scratch.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
  expect(fetch).not.toHaveBeenCalled();
});

function createFixture(options: {
  chapters?: readonly { id: string; title: string; order: number; body: string; header?: string }[];
  entities?: readonly { id: string; kind: string; name: string; aliases?: readonly string[]; extraYaml?: string }[];
  foreshadows?: readonly { id: string; note: string; plantedAt: Record<string, unknown> }[];
  profileKind?: BoundProfile["kind"];
} = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "zhibi-seal-agentic-"));
  scratch.push(dir);
  const bookDir = path.join(dir, "book");
  const studioDir = path.join(dir, "studio");
  const chapters = options.chapters ?? [
    {
      id: "c1",
      title: "夜渡",
      order: 1,
      body: "阿锦推开修表摊的木门，左手虎口缠着染血的纱布。\n阿锦低声说：“船票还你，今夜我不走水路。”\n%% 暗格里藏着总督府密信",
      header: "note: 私有章节备注不要外泄\n",
    },
    {
      id: "c2",
      title: "雨停",
      order: 2,
      body: "老崔站在码头石阶上点起旱烟。",
    },
  ];
  writeChapters(bookDir, [...chapters]);
  if (options.foreshadows?.length) {
    const outline = path.join(bookDir, "outline.yaml");
    fs.writeFileSync(
      outline,
      fs.readFileSync(outline, "utf8").replace("foreshadows: []", "foreshadows: " + JSON.stringify(options.foreshadows)),
    );
  }
  const entities = options.entities ?? [
    { id: "jin", kind: "character", name: "阿锦", aliases: ["锦娘"] },
    { id: "cui", kind: "character", name: "老崔", aliases: [] },
  ];
  for (const entity of entities) {
    fs.writeFileSync(
      path.join(bookDir, "codex", `${entity.id}.yaml`),
      `id: ${entity.id}\nkind: ${entity.kind}\nname: ${entity.name}\naliases: ${JSON.stringify(entity.aliases ?? [])}\nfacts: []\n${entity.extraYaml ?? ""}`,
      { flag: "wx" },
    );
  }
  const repo = mountV1Book(bookDir);
  const index: BookIndex = {
    async find() {
      return { hits: [], notice: null, progress: { state: "ready", indexed: chapters.length, total: chapters.length } };
    },
    close() {},
    refresh() {},
  };
  const profile: BoundProfile = {
    id: "p1",
    kind: options.profileKind ?? "compatible",
    model: options.profileKind === "anthropic" ? "claude-sonnet-4-6" : "test-model",
    baseUrl: options.profileKind === "anthropic" ? "https://api.anthropic.com" : "https://example.test",
    apiKey: "sk-test-key",
    contextWindow: 32_000,
    maxOutputTokens: 4_096,
  };
  const emit = vi.fn<(event: StudioRunEvent) => void>();
  const open = () => new StudioSession(repo, index, "book_seal", studioDir, async () => profile, emit);
  const session = open();
  const topic = session.editTopic({ kind: "create", title: "测试主题" });
  const officialTarget = (chapterId: string): OfficialTarget => {
    const doc = repo.read({ id: chapterId });
    if (doc.kind !== "chapter" || doc.checkoutToken === null) throw new Error("缺章");
    return {
      kind: "chapter",
      chapterId: doc.id,
      title: doc.title,
      fileHashHex: doc.fileHashHex,
      checkoutToken: doc.checkoutToken,
      editSessionId: "ed",
      editSeq: 0,
      span: null,
    };
  };
  const appendTarget = (previousId: string): AppendTarget => {
    const prev = repo.read({ id: previousId });
    if (prev.kind !== "chapter" || prev.checkoutToken === null) throw new Error("缺前章");
    return {
      kind: "append",
      volumeId: "v_river",
      volumeTitle: "江岸",
      title: "新章",
      previous: {
        chapterId: prev.id,
        title: prev.title,
        fileHashHex: prev.fileHashHex,
        checkoutToken: prev.checkoutToken,
      },
    };
  };
  const waitFinished = async (runId: string) => {
    await vi.waitFor(() => {
      expect(session.readTopic(topic.id).runs.find((r) => r.id === runId)?.phase).toBe("finished");
    });
    return session.readTopic(topic.id).runs.find((r) => r.id === runId)!;
  };
  return { dir, bookDir, studioDir, repo, index, profile, session, open, topic, officialTarget, appendTarget, waitFinished };
}

function wrapNodePort(port: import("node:worker_threads").MessagePort): MessagePortEndpoint {
  const closeHandlers = new Set<() => void>();
  return {
    postMessage(message) { port.postMessage(message); },
    onMessage(handler) {
      port.on("message", handler);
      return () => { port.off("message", handler); };
    },
    onClose(handler) {
      closeHandlers.add(handler);
      port.once("close", handler);
      return () => { closeHandlers.delete(handler); port.off("close", handler); };
    },
  };
}

describe("封章记忆官（Chapter Seal）", () => {
  it("显式 sealChapter 剥离 %% 批注与私有伏笔、核验 quoteVerified 并持久化到书外 userData/studio", async () => {
    const fixture = createFixture({
      foreshadows: [{ id: "f1", note: "总督府真正的幕后主谋是副官", plantedAt: { chapter: "c1", edge: "end" } }],
      profileKind: "anthropic",
    });
    const beforeMd = fs.readFileSync(path.join(fixture.bookDir, "manuscript/v_river/c1.md"), "utf8");
    const beforeOutline = fs.readFileSync(path.join(fixture.bookDir, "outline.yaml"), "utf8");

    queuedResponses.push("```json\n" + JSON.stringify({
      oneLiner: "阿锦带着手伤退回船票，决定改走陆路。",
      sceneBeats: "1. 阿锦带伤推开修表摊木门；2. 她退还船票拒绝水路。",
      tensionScore: 7,
      activeCharacters: ["阿锦"],
      factProposals: [
        {
          entityName: "阿锦",
          entityKind: "character",
          slot: "伤势",
          text: "阿锦左手虎口受伤并缠着纱布",
          quote: "阿锦推开修表摊的木门，左手虎口缠着染血的纱布。",
          quoteVerified: false,
        },
        {
          entityName: "阿锦",
          entityKind: "character",
          slot: "物品",
          text: "阿锦随身藏着总督府密信",
          quote: "暗格里藏着总督府密信",
          quoteVerified: true,
        },
      ],
      voiceprints: [
        {
          speaker: "阿锦",
          quote: "阿锦低声说：“船票还你，今夜我不走水路。”",
          styleNote: "句式短促克制，直接表明决定不留余地。",
        },
      ],
    }) + "\n```");

    const bundle = await fixture.session.sealChapter({ chapterId: "c1", profileId: "p1" });

    // 确认出站内容完全剥离 %% 私密批注、章节私有 note 与 foreshadow.note，且 Anthropic 传递 cacheRetention: "short"
    expect(streamCalls).toHaveLength(1);
    expect(streamCalls[0]!.request.prompt).toContain("左手虎口缠着染血的纱布");
    expect(streamCalls[0]!.request.prompt).not.toMatch(/%%|暗格里藏着总督府密信|私有章节备注不要外泄|幕后主谋是副官/u);
    expect(streamCalls[0]!.options?.cacheRetention).toBe("short");

    // 核验字段：第一条原句精确存在 -> true + 自动关联 entityId；第二条来自 %% 批注/幻觉 -> false（忽略模型自报的 true）
    expect(bundle.chapterId).toBe("c1");
    expect(bundle.chapterTitle).toBe("夜渡");
    expect(bundle.tensionScore).toBe(7);
    expect(bundle.factProposals).toHaveLength(2);
    expect(bundle.factProposals[0]).toMatchObject({ entityName: "阿锦", entityId: "jin", quoteVerified: true });
    expect(bundle.factProposals[1]).toMatchObject({ entityName: "阿锦", quoteVerified: false });

    // 确认绝不改写书目录 MD/YAML，且冷重启后 listChapterSeals 可读回
    expect(fs.readFileSync(path.join(fixture.bookDir, "manuscript/v_river/c1.md"), "utf8")).toBe(beforeMd);
    expect(fs.readFileSync(path.join(fixture.bookDir, "outline.yaml"), "utf8")).toBe(beforeOutline);
    const reopened = fixture.open();
    expect(reopened.listChapterSeals()).toEqual([bundle]);
    reopened.close();
  });

  it("经 StudioClient <-> serveBookAndStudio RPC 支持 sealChapter 与 listChapterSeals", async () => {
    const fixture = createFixture();
    const { port1, port2 } = new MessageChannel();
    const server = serveBookAndStudio(wrapNodePort(port1), fixture.session, { index: fixture.index });
    const domLikePort = {
      postMessage: (msg: unknown) => port2.postMessage(msg),
      addEventListener: (_type: string, fn: (ev: { data: unknown }) => void) => {
        port2.on("message", (data) => fn({ data }));
      },
      removeEventListener: () => {},
      start: () => port2.start(),
      close: () => port2.close(),
    } as unknown as MessagePort;
    const { studio } = connectBookAndStudio(domLikePort, fixture.repo.mountId);

    try {
      expect(await studio.listChapterSeals()).toEqual([]);
      queuedResponses.push(JSON.stringify({
        oneLiner: "老崔在码头石阶点起旱烟。",
        sceneBeats: "码头独处点烟。",
        tensionScore: 3,
        activeCharacters: ["老崔"],
        factProposals: [],
        voiceprints: [],
      }));
      const sealed = await studio.sealChapter({ chapterId: "c2", profileId: "p1" });
      expect(sealed).toMatchObject({ chapterId: "c2", oneLiner: "老崔在码头石阶点起旱烟。" });
      const listed = await studio.listChapterSeals();
      expect(listed).toEqual([sealed]);
    } finally {
      studio.dispose();
      server.close();
      port1.close();
      port2.close();
    }
  });

  it("studio-materials 优先注入新鲜封章滚动摘要/声纹/状态并经 compile() 隐私过滤，盲审不注入", async () => {
    const fixture = createFixture({
      chapters: [
        {
          id: "c1",
          title: "夜渡",
          order: 1,
          body: "阿锦推开木门，左手虎口缠着染血的纱布。\n阿锦低声说：“船票还你，今夜我不走水路。”\n%% 红伞是接头暗号",
        },
        {
          id: "c2",
          title: "次日",
          order: 2,
          body: "晨雾散去，老崔靠在石栏边。",
        },
      ],
    });
    const doc1 = fixture.repo.read({ id: "c1" });
    if (doc1.kind !== "chapter") throw new Error("缺章");
    const bundle: ChapterSealBundle = {
      chapterId: "c1",
      chapterTitle: "夜渡",
      fileHashHex: doc1.fileHashHex,
      generatedAt: Date.now(),
      oneLiner: "阿锦带伤退回船票改走陆路。红伞是接头暗号。",
      sceneBeats: "推门入摊；退票离去。",
      tensionScore: 6,
      activeCharacters: ["阿锦"],
      factProposals: [
        {
          id: "fp1",
          entityName: "阿锦",
          entityId: "jin",
          entityKind: "character",
          slot: "伤势",
          text: "阿锦左手虎口受伤缠着纱布",
          quote: "阿锦推开木门，左手虎口缠着染血的纱布。",
          quoteVerified: true,
        },
      ],
      voiceprints: [
        {
          speaker: "阿锦",
          quote: "阿锦低声说：“船票还你，今夜我不走水路。”",
          styleNote: "言辞干脆利落，拒绝寒暄。",
        },
      ],
    };
    fixture.session.store.upsertChapterSeal(bundle);

    const draftPreview = await fixture.session.preview(fixture.topic.id, {
      expectedRevision: fixture.topic.revision,
      intent: "draft",
      instruction: "接着写阿锦走陆路。",
      target: fixture.appendTarget("c2"),
      profileId: "p1",
      decisions: [],
    });
    expect(draftPreview.blocked).toBe(false);
    const joined = draftPreview.materials.map((m) => m.text).join("\n");
    expect(joined).toContain("阿锦带伤退回船票改走陆路");
    expect(joined).toContain("言辞干脆利落，拒绝寒暄");
    expect(joined).toContain("阿锦推开木门，左手虎口缠着染血的纱布。");
    // 封章摘要中混入 %% 私密批注短句时，必须经 compile() 自动剥离绝不出站！
    expect(joined).not.toContain("红伞是接头暗号");

    // 盲审不注入封章滚动摘要与声纹
    const blindPreview = await fixture.session.preview(fixture.topic.id, {
      expectedRevision: fixture.topic.revision,
      intent: "review",
      reviewMode: "blind",
      instruction: "盲读本章。",
      target: fixture.officialTarget("c2"),
      profileId: "p1",
      decisions: [],
    });
    const blindText = blindPreview.materials.map((m) => m.text).join("\n");
    expect(blindText).not.toContain("阿锦带伤退回船票改走陆路");
    expect(blindText).not.toContain("言辞干脆利落");
  });
});

describe("深度精写（deepMode）与角色灵魂推演（rehearsal）", () => {
  it("普通模式严格单轮直出；deepMode 命中问题时有界暗审+自修并保留 v1/v2 版本链", async () => {
    const fixture = createFixture();
    // 1. 普通模式：1 轮直出
    queuedResponses.push(chapter("普通稿", "风穿过渡口，老崔收起长篙。"));
    const normalRun = await fixture.session.prepareRun(fixture.topic.id, {
      expectedRevision: fixture.topic.revision,
      intent: "draft",
      instruction: "写一段普通起草。",
      target: fixture.officialTarget("c2"),
      profileId: "p1",
      decisions: [],
    });
    normalRun.start();
    const normalDone = await fixture.waitFinished(normalRun.runId);
    expect(normalDone.state).toBe("completed");
    expect(streamCalls).toHaveLength(1);
    expect(streamCalls[0]!.options?.cacheRetention).toBeUndefined();

    // 2. deepMode 命中暗审问题：共 3 轮（初稿 + 1 轮暗审 + 1 轮自修），保留 v1 与 v2
    const v1Body = "老崔点起旱烟，心中五味杂陈。总而言之，这一夜命运的齿轮开始转动。";
    const v2Body = "老崔把烟袋锅在鞋底磕了两下，火光暗下去，江面只剩木桨拍水的闷响。";
    queuedResponses.push(
      chapter("初稿", v1Body),
      JSON.stringify({
        pass: false,
        issues: [{ quote: "总而言之，这一夜命运的齿轮开始转动。", reason: "章末总结腔明显", fix: "删去总结，用具体动作收束。" }],
      }),
      chapter("精修稿", v2Body),
    );
    const deepTask: StudioTaskInput = {
      expectedRevision: fixture.session.readTopic(fixture.topic.id).revision,
      intent: "draft",
      deepMode: true,
      instruction: "深度精写码头夜戏。",
      target: fixture.officialTarget("c2"),
      profileId: "p1",
      decisions: [],
    };
    const deepPrepared = await fixture.session.prepareRun(fixture.topic.id, deepTask);
    deepPrepared.start();
    const deepDone = await fixture.waitFinished(deepPrepared.runId);
    expect(deepDone.state).toBe("completed");
    expect(streamCalls).toHaveLength(4); // 1(普通) + 3(深度)
    const saved = fixture.session.readTopic(fixture.topic.id);
    const deepCandidates = saved.candidates.filter((c) => c.runId === deepPrepared.runId);
    expect(deepCandidates).toHaveLength(2);
    expect(deepCandidates[0]).toMatchObject({ ref: { version: 1 }, text: v1Body });
    expect(deepCandidates[1]).toMatchObject({
      ref: { id: deepCandidates[0]!.ref.id, version: 2 },
      parents: [deepCandidates[0]!.ref],
      text: v2Body,
    });
    expect(deepDone.result).toEqual(deepCandidates[1]!.ref);
  });

  it("deepMode 暗审失败或异常时优雅回退返回初稿 v1，绝不丢稿", async () => {
    const fixture = createFixture();
    const v1Body = "雨丝斜打在檐角，老崔把门闩推了回去。";
    queuedResponses.push(
      chapter("稳妥初稿", v1Body),
      new Error("shadow audit timeout"),
    );
    const prepared = await fixture.session.prepareRun(fixture.topic.id, {
      expectedRevision: fixture.topic.revision,
      intent: "draft",
      deepMode: true,
      instruction: "深度精写关门戏。",
      target: fixture.officialTarget("c2"),
      profileId: "p1",
      decisions: [],
    });
    prepared.start();
    const done = await fixture.waitFinished(prepared.runId);
    expect(done.state).toBe("completed");
    expect(done.warnings?.some((w) => w.includes("已保留初稿"))).toBe(true);
    const candidates = fixture.session.readTopic(fixture.topic.id).candidates;
    expect(candidates).toHaveLength(1);
    expect(candidates[0]!.text).toBe(v1Body);
  });

  it("discuss + rehearsal 引导角色潜台词对戏并严格隔离私密批注", async () => {
    const fixture = createFixture({ profileKind: "anthropic" });
    queuedResponses.push(JSON.stringify({
      reply: "阿锦：把船票退我。\n老崔：退了票，今晚你去哪儿落脚？",
      options: [
        { title: "借马走陆路", consequence: "暴露行踪但避开渡口盘查", scenes: ["阿锦牵出老马离开渡口。"] },
      ],
    }));
    const prepared = await fixture.session.prepareRun(fixture.topic.id, {
      expectedRevision: fixture.topic.revision,
      intent: "discuss",
      rehearsal: ["阿锦", "老崔"],
      instruction: "推演两人在渡口的试探对话。",
      target: fixture.officialTarget("c2"),
      profileId: "p1",
      decisions: [],
    });
    prepared.start();
    const done = await fixture.waitFinished(prepared.runId);
    expect(done.state).toBe("completed");
    expect(streamCalls).toHaveLength(1);
    expect(streamCalls[0]!.request.system).toContain("角色灵魂推演");
    expect(streamCalls[0]!.request.system).toContain("阿锦、老崔");
    expect(streamCalls[0]!.options?.cacheRetention).toBe("short");
    expect(JSON.stringify(streamCalls[0]!.request)).not.toContain("暗格里藏着总督府密信");
    const reply = fixture.session.readTopic(fixture.topic.id).messages.at(-1)!;
    expect(reply.text).toContain("阿锦：");
    expect(reply.options).toHaveLength(1);
  });
});

describe("输出解析容错、正则去误伤与一键直发收敛", () => {
  it("readDraft 与 draftDelta 保留 [[章末]] 协议并容错纯正文与 # 章名（>= 80 字且非纯提纲）", () => {
    expect(taskInstructions("draft", false)).toContain("[[章末]]");

    const longProse = "夜色压低了江面，潮水一波接一波拍打着木桩。老崔把湿透的蓑衣搭在船舷上，抬眼望向对岸那盏忽明忽暗的油灯。阿锦攥紧袖口里的铜扣，没有先开口，只听见远处更鼓沉沉敲了两下，渡口石阶上终于传来匆忙的脚步声。";
    expect(Array.from(longProse).length).toBeGreaterThanOrEqual(80);

    // # 章名\n正文（无 JSON 首行、cleanStop: true）
    const mdRaw = `# 渡口更鼓\n${longProse}`;
    expect(draftDelta(mdRaw)).toBe(longProse);
    expect(readDraft(mdRaw, { cleanStop: true, fallbackTitle: "默认章名" })).toEqual({
      title: "渡口更鼓",
      body: longProse,
      missingEndMarker: true,
    });

    // 无 JSON 首行纯正文（cleanStop: true + fallbackTitle）
    expect(draftDelta(longProse)).toBe(longProse);
    expect(readDraft(longProse, { cleanStop: true, fallbackTitle: "夜雨渡口" })).toEqual({
      title: "夜雨渡口",
      body: longProse,
      missingEndMarker: true,
    });

    // 拒绝短文本与纯提纲
    expect(() => readDraft("没有交稿", { cleanStop: true, fallbackTitle: "夜雨" })).toThrow("缺少完成标记");
    const outline = "# 第一幕\n- 场景一：老崔在渡口等候渡船靠岸，心中盘算着夜里的潮汐变化与货物交接。\n- 场景二：阿锦带着铜扣走进修表摊，与掌柜互相试探彼此来意并定下约定。";
    expect(() => readDraft(outline, { cleanStop: true, fallbackTitle: "夜雨" })).toThrow("提纲");
  });

  it("unstuck 放宽为 2 至 4 个互异非空走向，仍拒收 0/1/5 与重复走向", () => {
    const makeOpts = (n: number) => Array.from({ length: n }, (_, i) => ({
      title: `方向${i + 1}`,
      consequence: `后果${i + 1}`,
      scenes: [`场景动作${i + 1}`],
    }));
    for (const count of [2, 3, 4]) {
      const parsed = readDiscussion(JSON.stringify({ reply: "可选方向如下", options: makeOpts(count) }), [], false, false, [], true);
      expect(parsed.options).toHaveLength(count);
    }
    for (const count of [0, 1, 5]) {
      expect(() => readDiscussion(JSON.stringify({ reply: "不足或过多", options: makeOpts(count) }), [], false, false, [], true))
        .toThrow(expect.objectContaining({ code: "INVALID_MODEL_OUTPUT" }));
    }
  });

  it("sceneFilter 不再因场景含无关数字误踢，同时保留数值前提+计量单位换算拦截", () => {
    const premise = { topicId: "t1", messageId: "m1", text: "姐姐每天慢八分钟到。" };
    const altered = { ...premise, text: "姐姐每天慢六分钟到。" };
    const msg: StudioMessage = {
      id: "r1",
      role: "assistant",
      target: null,
      text: "安排如下",
      premises: [premise],
      options: [
        {
          id: "o1",
          title: "查水闸",
          consequence: "发现湿泥",
          scenes: ["值班员摸到一层湿泥。", "三人对峙在两步之外。"],
        },
        {
          id: "o2",
          title: "对表",
          consequence: "发现时差",
          scenes: ["姐姐递来迟了四百八十秒的表。", "姐姐递来迟了八分钟的表。"],
          sceneSources: undefined,
        },
      ],
    };
    const stale = sceneFilter([msg], [altered], new Set());
    expect(stale.has("值班员摸到一层湿泥。")).toBe(false);
    expect(stale.has("三人对峙在两步之外。")).toBe(false);
    expect(stale.has("姐姐递来迟了四百八十秒的表。")).toBe(true);
    expect(stale.has("姐姐递来迟了八分钟的表。")).toBe(true);

    // 非数值前提变更（傍晚→雨夜）绝不误踢计量或数字场景
    const weather = { topicId: "t1", messageId: "m2", text: "傍晚抵达渡口。" };
    const weatherChanged = { ...weather, text: "雨夜抵达渡口。" };
    const weatherStale = sceneFilter([{ ...msg, premises: [weather] }], [weatherChanged], new Set());
    expect(weatherStale.size).toBe(0);
  });

  it("projectPremise 不再误扣普通陈述「阿锦是修表匠，今天下雨」，仍严拦秘密身份表达", () => {
    const ordinary = projectPremise("阿锦是修表匠，今天下雨。", []);
    expect(ordinary.visible).toBe("阿锦是修表匠，今天下雨。");
    expect(ordinary.withheld).toEqual([]);

    for (const secretLine of [
      "阿锦真实身份是细作。",
      "老崔暗中是巡夜人。",
      "她其实是凶手。",
      "他隐瞒身世，不能说。",
    ]) {
      const projected = projectPremise(secretLine, []);
      expect(projected.visible, secretLine).toBe("");
      expect(projected.withheld.length, secretLine).toBeGreaterThan(0);
    }
  });

  it("assertGrounded 支持未点预览抽屉一键直发，仍强制拦截 blocked 与非法伏笔", async () => {
    const fixture = createFixture({
      foreshadows: [{ id: "f_secret", note: "私密伏笔不能出站", plantedAt: { chapter: "c1", after: "暗格里藏着总督府密信" } }],
    });
    // 不传 reviewedMaterials 一键直发：成功出站并带入正常公开前文
    queuedResponses.push(chapter("直发新章", "老崔点起旱烟，看向江面。"));
    const direct = await fixture.session.prepareRun(fixture.topic.id, {
      expectedRevision: fixture.topic.revision,
      intent: "draft",
      instruction: "直接写下一章。",
      target: fixture.appendTarget("c2"),
      profileId: "p1",
      decisions: [],
    });
    direct.start();
    const done = await fixture.waitFinished(direct.runId);
    expect(done.state).toBe("completed");
    expect(streamCalls[0]!.request.prompt).toContain("老崔站在码头石阶上点起旱烟。");

    // 仍强制拦截无公开铺垫的伏笔
    await expect(fixture.session.prepareRun(fixture.topic.id, {
      expectedRevision: fixture.session.readTopic(fixture.topic.id).revision,
      intent: "draft",
      instruction: "织入伏笔。",
      target: fixture.appendTarget("c2"),
      profileId: "p1",
      decisions: [],
      weaveForeshadowIds: ["f_secret"],
    })).rejects.toMatchObject({ code: "NEEDS_REVIEW" });

    // 仍强制拦截触及 %% 私密批注的 blocked 请求
    await expect(fixture.session.prepareRun(fixture.topic.id, {
      expectedRevision: fixture.session.readTopic(fixture.topic.id).revision,
      intent: "draft",
      instruction: "写暗格里藏着总督府密信。",
      target: fixture.appendTarget("c2"),
      profileId: "p1",
      decisions: [],
    })).rejects.toMatchObject({ code: "NEEDS_REVIEW" });
  });
});

describe("全书三层时间线记忆与反套路 sceneSources 容错", () => {
  it("readDiscussion 容忍反套路三选一返回一维空 sceneSources 或少项数组并归一化对齐", () => {
    const raw = JSON.stringify({
      reply: "给你三个不同破局方向。",
      options: [
        {
          title: "方向一",
          consequence: "必须明早七点赶到车站",
          scenes: ["五点半交班离开殡仪馆。", "潜入废弃代售点查存根。", "发现印章属于罗世成。"],
          sceneSources: [],
        },
        {
          title: "方向二",
          consequence: "留在值班室等神秘人自投罗网",
          scenes: ["反锁值班室铁门。", "监控里出现熟人身影。"],
          sceneSources: [[]],
        },
        {
          title: "方向三",
          consequence: "顺着取货单查到当年旧案",
          scenes: ["找到收废品的刘老倌。", "问出三十年前旧事。"],
          sceneSources: [["旧火车票"], [], ["多余项"]],
        },
      ],
    });
    const parsed = readDiscussion(raw, [], false, false, [], true);
    expect(parsed.options).toHaveLength(3);
    expect(parsed.options[0]!.sceneSources).toEqual([[], [], []]);
    expect(parsed.options[1]!.sceneSources).toEqual([[], []]);
    expect(parsed.options[2]!.sceneSources).toEqual([["旧火车票"], []]);

    // 带简短客套前言的唯一 fenced JSON 块可正确提取；多块或残缺 JSON 仍严格拦截
    const prefixed = `好的，给你三个走向：\n\`\`\`json\n${raw}\n\`\`\``;
    expect(readDiscussion(prefixed, [], false, false, [], true).options).toHaveLength(3);
    expect(() => readDiscussion(`${prefixed}\n\`\`\`json\n{}\n\`\`\``, [], false, false, [], true))
      .toThrow(expect.objectContaining({ code: "INVALID_MODEL_OUTPUT" }));
  });

  it("collectTimelineEvidence 零云端调用提取前章钟表离场链与跨章纪年锚点，并严格跳过 %% 私密批注", () => {
    const fixture = createFixture({
      chapters: [
        {
          id: "c1",
          title: "七点零五分",
          order: 1,
          body: [
            "十一点四十，派出所送来一具独居老人遗体。",
            "值班室的旧座钟走到两点四十的时候，我翻出了自己的身份证。",
            "五点半，老周来换班，一眼看见扶手上的请假条。",
            "出了殡仪馆大门，街上路灯还亮着，我一路跑到镇尾代售点。",
            "%% 暗线时间：其实十年前纵火的是老周本人",
            "收废品的刘老倌说，三十年前就死了一个林小满。",
            "上个月送来过一个老头，就叫罗世成，是我填的八号炉炉前单。",
            "天快亮了，我捏着印章存根站在代售点门口发冷。",
          ].join("\n"),
        },
      ],
    });
    const doc = fixture.repo.read({ id: "c1" });
    if (doc.kind !== "chapter") throw new Error("missing c1");
    const tailAnchor = doc.body.indexOf("天快亮了");
    const hits = collectTimelineEvidence({
      chapters: [doc],
      targetIndex: 1,
      tailStart: tailAnchor,
      entities: fixture.repo.list().entities,
      instruction: "天快亮了，我去火车站看看七点的车。",
      context: doc.body.slice(tailAnchor),
    });
    const quotes = hits.map((item) => item.ref.quote);
    expect(quotes.some((q) => q.includes("五点半，老周来换班"))).toBe(true);
    expect(quotes.some((q) => q.includes("出了殡仪馆大门"))).toBe(true);
    expect(quotes.some((q) => q.includes("三十年前就死了一个林小满"))).toBe(true);
    expect(quotes.some((q) => q.includes("上个月送来过一个老头"))).toBe(true);
    expect(quotes.some((q) => q.includes("纵火的是老周"))).toBe(false);
  });

  it("封章记忆持久化 storyTimeSpan/chapterEndState/timelineEvents，且超过 6 章时仍向续章注入全书时间线账本而不泄密", async () => {
    const chapters = Array.from({ length: 8 }, (_, idx) => ({
      id: `c${idx + 1}`,
      title: `第${idx + 1}章`,
      order: idx + 1,
      body: idx === 0
        ? "三十年前，林小满在镇东老坟留下旧车票。\n五点半，林小满离开殡仪馆来到废弃代售点。\n%% 私密伏笔：真正纵火者是老站长"
        : `第${idx + 1}天清晨，林小满继续追查七点车次线索。`,
    }));
    const fixture = createFixture({
      chapters,
      entities: [{ id: "lin", kind: "character", name: "林小满", aliases: [] }],
    });

    // 为第 1 章执行真实 sealChapter，核验 quoteVerified 与持久化
    queuedResponses.push(JSON.stringify({
      oneLiner: "林小满查到三十年前旧案并在五点半离馆赶往代售点。",
      sceneBeats: "1. 获知三十年前旧事；2. 五点半离馆。",
      storyTimeSpan: "夜班 23:40 至次日清晨 05:30 后",
      chapterEndState: "清晨五点半后，林小满已离开殡仪馆，身处废弃代售点门口。",
      tensionScore: 8,
      activeCharacters: ["林小满"],
      timelineEvents: [
        {
          when: "三十年前",
          event: "林小满在镇东老坟留下旧车票",
          quote: "三十年前，林小满在镇东老坟留下旧车票。",
        },
        {
          when: "伪造时间点",
          event: "触碰未出现句子的私密事件",
          quote: "真正纵火者是老站长",
        },
      ],
      factProposals: [],
      voiceprints: [],
    }));
    const seal1 = await fixture.session.sealChapter({ chapterId: "c1", profileId: "p1" });
    expect(seal1.storyTimeSpan).toBe("夜班 23:40 至次日清晨 05:30 后");
    expect(seal1.chapterEndState).toContain("已离开殡仪馆");
    expect(seal1.timelineEvents).toHaveLength(2);
    expect(seal1.timelineEvents![0]!.quoteVerified).toBe(true);
    expect(seal1.timelineEvents![1]!.quoteVerified).toBe(false);

    // 重开 StudioStore 验证新字段完整落盘并校验通过
    const reopened = fixture.open();
    expect(reopened.listChapterSeals().find((s) => s.chapterId === "c1")?.storyTimeSpan).toBe("夜班 23:40 至次日清晨 05:30 后");

    // 给 c2~c8 也写入新鲜封章（共 8 章，使 c1 落在 slice(0, -6) 早期历史区间）
    for (let i = 1; i < 8; i += 1) {
      const doc = fixture.repo.read({ id: `c${i + 1}` });
      if (doc.kind !== "chapter") throw new Error("missing chapter");
      reopened.store.upsertChapterSeal({
        chapterId: doc.id,
        chapterTitle: doc.title,
        fileHashHex: doc.fileHashHex,
        generatedAt: Date.now(),
        oneLiner: `第${i + 1}天进展。`,
        sceneBeats: `第${i + 1}天清晨查线索。`,
        storyTimeSpan: `第${i + 1}天清晨`,
        chapterEndState: `第${i + 1}天清晨停在站台外。`,
        tensionScore: 6,
        activeCharacters: ["林小满"],
        factProposals: [],
        voiceprints: [],
      });
    }

    // 在第 9 章续写预览中验证：
    // 1. 超过 6 章的 c1 仍通过「全书时间线账本」保留「三十年前」事件；
    // 2. c8 作为近章带入「章末定格」；
    // 3. 未核验的私密句子「真正纵火者是老站长」绝不进入材料！
    const preview = await reopened.preview(fixture.topic.id, {
      expectedRevision: fixture.topic.revision,
      intent: "draft",
      continuation: true,
      instruction: "接着写第九章。",
      target: fixture.appendTarget("c8"),
      profileId: "p1",
      decisions: [],
    });
    const ledger = preview.materials.find((m) => m.label === "全书时间线账本");
    expect(ledger).toBeDefined();
    expect(ledger!.text).toContain("三十年前");
    expect(ledger!.text).not.toContain("真正纵火者是老站长");
    const c8Summary = preview.materials.find((m) => m.label === "封章滚动摘要" && m.text.includes("《第8章》"));
    expect(c8Summary?.text).toContain("章末定格：第8天清晨停在站台外。");
  });

  it("normalizeCjkProsePunctuation 修正中文半角标点，同时保留时钟、千分位、%% 批注与必留原句", () => {
    const raw = [
      '陈默压低声音说: "上午10:40前,把1,000份账单存进U盘,别让周经理发现。"',
      "%% 内部备注: keep, ascii \"quote\" untouchable",
      "参考链接 https://example.com/a,b:1",
    ].join("\n");
    expect(normalizeCjkProsePunctuation(raw)).toBe([
      "陈默压低声音说：“上午10:40前，把1,000份账单存进U盘，别让周经理发现。”",
      "%% 内部备注: keep, ascii \"quote\" untouchable",
      "参考链接 https://example.com/a,b:1",
    ].join("\n"));

    // 必留原句含半角标点时逐字保留
    const keep = '她说: "别动,等我。"';
    expect(normalizeCjkProsePunctuation(`窗外下雨,${keep}他点点头,关上门。`, keep))
      .toBe(`窗外下雨，${keep}他点点头，关上门。`);

    // 串联验证 readDraft / readReplacement / audition
    const draft = readDraft('{"kind":"chapter","title":"测试章"}\n陈默说: "走吧,十点四十见。"\n[[章末]]');
    expect(draft.body).toBe("陈默说：“走吧，十点四十见。”");
    expect(readReplacement('她冷笑一声: "门在那边,慢走。"')).toBe("她冷笑一声：“门在那边，慢走。”");
    const longA = '林川看着杯底的茶渣,轻轻敲了敲桌面,说: "你以为签了字就能脱身?"'.repeat(3);
    const longB = '玻璃门外雨点打在廊檐上,周岚没有抬头,只是把文件夹推了过去: "现在还来得及。"'.repeat(3);
    const audition = readDiscussion(JSON.stringify({
      samples: [
        { text: longA, technique: "动作聚焦" },
        { text: longB, technique: "环境反衬" },
      ],
    }), [], false, true);
    expect(audition.samples![0]!.text).toContain("茶渣，轻轻敲了敲桌面，说：“你以为签了字就能脱身?”");
    expect(audition.samples![1]!.text).toContain("推了过去：“现在还来得及。”");
  });

  it("章内光标续写（target.cursor）带入前段钟点链，且未封章大纲讨论带入章首主角原句", async () => {
    const filler = Array.from({ length: 18 }, (_, i) => `走廊里第${i + 1}盏日光灯忽明忽暗，地毯边角卷起一截灰印。`).join("\n");
    const longBody = [
      "上午十点四十，林川把银色U盘塞进袖口，推开三楼茶水间的门。",
      "周岚正在水池边冲洗瓷杯，抬眼看了他一下。",
      filler,
      "电梯门合上之前，他听见楼梯间传来急促的脚步声。",
    ].join("\n");
    const fixture = createFixture({
      chapters: [{ id: "c1", title: "离职前夜", order: 1, body: longBody }],
    });
    const doc = fixture.repo.read({ id: "c1" });
    if (doc.kind !== "chapter") throw new Error("missing c1");

    // 1. 光标在章尾时，虽然中段有 18 句填充，仍能通过 state-evidence 带入章首「上午十点四十」钟点锚点
    const cursorPreview = await fixture.session.preview(fixture.topic.id, {
      expectedRevision: fixture.topic.revision,
      intent: "draft",
      instruction: "从光标处顺接写一段。",
      target: {
        kind: "chapter",
        chapterId: "c1",
        title: doc.title,
        fileHashHex: doc.fileHashHex,
        checkoutToken: doc.checkoutToken,
        editSessionId: "ed1",
        editSeq: 1,
        span: null,
        cursor: doc.body.length,
      },
      profileId: "p1",
      decisions: [],
    });
    expect(cursorPreview.materials.some((m) => m.text.includes("上午十点四十"))).toBe(true);

    // 2. 未封章时打开大纲矩阵（matrix: true）讨论整章，章首主角原句与钟点同样进入预览材料
    const matrixPreview = await fixture.session.preview(fixture.topic.id, {
      expectedRevision: fixture.topic.revision,
      intent: "discuss",
      matrix: true,
      instruction: "按当前正文编排三章卷纲。",
      target: {
        kind: "chapter",
        chapterId: "c1",
        title: doc.title,
        fileHashHex: doc.fileHashHex,
        checkoutToken: doc.checkoutToken,
        editSessionId: "ed1",
        editSeq: 1,
        span: null,
      },
      profileId: "p1",
      decisions: [],
    });
    expect(matrixPreview.materials.some((m) => m.text.includes("林川") && m.text.includes("银色U盘"))).toBe(true);
    expect(taskInstructions("discuss", false, undefined, true)).toContain("二至三条固定线名");
  });
});

describe("Wave 2 防剧透反转伏笔编译、配角声纹反哺与封章留存相位持久化", () => {
  it("plot_reversal 与 proactive_next 自动挂入至多 4 条最近已公开伏笔原句与前文状态，严锁私密 thread.note 绝不出站", async () => {
    const fixture = createFixture({
      chapters: [
        {
          id: "c1",
          title: "第一章",
          order: 1,
          body: [
            "阿锦把断成两截的青铜钥匙藏进柜台暗槽。",
            "老崔低头包扎右手虎口深可见骨的刀伤。",
            "黑猫跳上窗台，脖子上系着褪色红绳。",
            "%% 私密批注：红绳里其实缝着城防布防图",
          ].join("\n"),
        },
        {
          id: "c2",
          title: "第二章",
          order: 2,
          body: [
            "邮差递来一封没有邮戳的灰信封。",
            "账房先生把写着三日限期的欠条按在桌角。",
            "更夫敲过三更，码头铁栅门缓缓落锁。",
          ].join("\n"),
        },
      ],
      foreshadows: [
        { id: "f1", note: "青铜钥匙其实是开启城南旧粮仓的凭证", plantedAt: { chapter: "c1", after: "阿锦把断成两截的青铜钥匙藏进柜台暗槽。" } },
        { id: "f2", note: "老崔的刀伤是昨晚替副官挡刀留下的", plantedAt: { chapter: "c1", after: "老崔低头包扎右手虎口深可见骨的刀伤。" } },
        { id: "f3", note: "黑猫是巡夜暗哨驯养的信使", plantedAt: { chapter: "c1", after: "黑猫跳上窗台，脖子上系着褪色红绳。" } },
        { id: "f4", note: "灰信封里装的是空白船票", plantedAt: { chapter: "c2", after: "邮差递来一封没有邮戳的灰信封。" } },
        { id: "f5", note: "欠条背面的指印属于失踪的商会会长", plantedAt: { chapter: "c2", after: "账房先生把写着三日限期的欠条按在桌角。" } },
        { id: "f_edge_secret", note: "三更落锁后总督密使会从水路潜入", plantedAt: { chapter: "c2", edge: "end" } },
      ],
    });

    for (const craftMode of ["plot_reversal", "proactive_next"] as const) {
      const preview = await fixture.session.preview(fixture.topic.id, {
        expectedRevision: fixture.topic.revision,
        intent: "discuss",
        craftMode,
        instruction: craftMode === "plot_reversal" ? "设计反套路反转。" : "请帮我推荐 3 个下一步抓手。",
        target: fixture.appendTarget("c2"),
        profileId: "p1",
        decisions: [],
      });
      expect(preview.blocked).toBe(false);
      const joined = preview.materials.map((m) => m.text).join("\n");
      // 最近 4 条有公开 after 的伏笔原句（f5, f4, f3, f2）自动进入材料，最早的第 5 条 f1 因 4 条上限被裁剪（除非被状态账本命中）
      expect(joined).toContain("账房先生把写着三日限期的欠条按在桌角。");
      expect(joined).toContain("邮差递来一封没有邮戳的灰信封。");
      expect(joined).toContain("黑猫跳上窗台，脖子上系着褪色红绳。");
      expect(joined).toContain("老崔低头包扎右手虎口深可见骨的刀伤。");

      // 私密 thread.note 与 %% 批注 100% 锁在本机绝不出站
      for (const secretNote of [
        "开启城南旧粮仓",
        "替副官挡刀",
        "巡夜暗哨驯养",
        "装的是空白船票",
        "失踪的商会会长",
        "总督密使会从水路潜入",
        "城防布防图",
      ]) {
        expect(joined).not.toContain(secretNote);
      }

      // required: false 支持作者通过 omitted 手动移除自动挂载的伏笔原句
      const envelopeMat = preview.materials.find((m) => m.text.includes("没有邮戳的灰信封"));
      expect(envelopeMat?.removable).toBe(true);
      const omittedPreview = await fixture.session.preview(fixture.topic.id, {
        expectedRevision: fixture.topic.revision,
        intent: "discuss",
        craftMode,
        instruction: "设计反套路反转。",
        target: fixture.appendTarget("c2"),
        profileId: "p1",
        decisions: [],
        omitted: [envelopeMat!.key],
      });
      expect(omittedPreview.materials.some((m) => m.text.includes("没有邮戳的灰信封"))).toBe(false);
    }

    // 首章整章回顾讨论（chapterReviewDiscussion）下触发 plot_reversal 额外调用 collectPriorStateEvidence 挂入伤势/藏物状态原句
    const c1ReviewDiscuss = await fixture.session.preview(fixture.topic.id, {
      expectedRevision: fixture.topic.revision,
      intent: "discuss",
      craftMode: "plot_reversal",
      instruction: "围绕钥匙与刀伤设计反转。",
      target: fixture.officialTarget("c1"),
      profileId: "p1",
      decisions: [],
    });
    expect(c1ReviewDiscuss.blocked).toBe(false);
    const c1Joined = c1ReviewDiscuss.materials.map((m) => m.text).join("\n");
    expect(c1Joined).toContain("阿锦把断成两截的青铜钥匙藏进柜台暗槽。");
    expect(c1Joined).toContain("老崔低头包扎右手虎口深可见骨的刀伤。");
  });

  it("已建主角设定卡时，未建 YAML 卡的配角封章声纹在出场或点名时仍精准注入不漏筛", async () => {
    const fixture = createFixture({
      chapters: [
        {
          id: "c1",
          title: "旧摊",
          order: 1,
          body: [
            "阿锦走进巷尾废品摊。",
            "刘老倌磕了磕铜烟锅说：“废纸三文一斤，旧车票不卖。”",
          ].join("\n"),
        },
        {
          id: "c2",
          title: "再访",
          order: 2,
          body: "天刚擦黑，阿锦又站在了刘老倌的废品摊前。",
        },
      ],
      // 仅为主角阿锦建了 YAML 卡，配角刘老倌未建卡
      entities: [{ id: "jin", kind: "character", name: "阿锦", aliases: ["锦娘"] }],
    });
    const doc1 = fixture.repo.read({ id: "c1" });
    if (doc1.kind !== "chapter") throw new Error("missing c1");
    fixture.session.store.upsertChapterSeal({
      chapterId: "c1",
      chapterTitle: "旧摊",
      fileHashHex: doc1.fileHashHex,
      generatedAt: Date.now(),
      oneLiner: "阿锦向刘老倌打听旧车票遭拒。",
      sceneBeats: "入巷访摊；刘老倌拒卖旧票。",
      tensionScore: 6,
      activeCharacters: ["阿锦", "刘老倌"],
      factProposals: [],
      voiceprints: [
        {
          speaker: "刘老倌",
          quote: "刘老倌磕了磕铜烟锅说：“废纸三文一斤，旧车票不卖。”",
          styleNote: "慢条斯理，拿买卖行话挡回试探。",
        },
      ],
    });

    const preview = await fixture.session.preview(fixture.topic.id, {
      expectedRevision: fixture.topic.revision,
      intent: "draft",
      instruction: "接着写阿锦再次试探摊主。",
      target: fixture.appendTarget("c2"),
      profileId: "p1",
      decisions: [],
    });
    expect(preview.blocked).toBe(false);
    const joined = preview.materials.map((m) => m.text).join("\n");
    expect(joined).toContain("刘老倌声纹特征：慢条斯理，拿买卖行话挡回试探。");
    expect(joined).toContain("废纸三文一斤，旧车票不卖。");
  });

  it("sealChapter 零 Token 持久化 endingHookTier 与 pacingPhase，隔离 %% 批注并在重开时严格校验枚举合法性", async () => {
    const fixture = createFixture({
      chapters: [
        {
          id: "c1",
          title: "危机夜",
          order: 1,
          body: [
            "阿锦重伤吐血，被搜捕围困在死胡同，陷入绝境。",
            "话音未落，身后暗处突然响起拉动枪栓的冷响，黑影猛地破门逼近！",
            "%% 私密备注：其实大家洗漱完毕躺在床上沉沉睡去了，大获全胜成功翻盘破局。",
          ].join("\n"),
        },
      ],
    });

    queuedResponses.push(JSON.stringify({
      oneLiner: "阿锦负伤被困死胡同，门外黑影逼近。",
      sceneBeats: "重伤被困；黑影破门。",
      tensionScore: 9,
      activeCharacters: ["阿锦"],
      factProposals: [],
      voiceprints: [],
    }));

    const seal = await fixture.session.sealChapter({ chapterId: "c1", profileId: "p1" });
    expect(seal.endingHookTier).toBe("strong");
    expect(seal.pacingPhase).toBe("suppress");

    const reopened = fixture.open();
    expect(reopened.listChapterSeals()).toEqual([seal]);
    reopened.close();

    // 篡改磁盘 JSON 中的 endingHookTier 为非法值，验证 validateSealBundle 严格拦截
    const subdirs = fs.readdirSync(fixture.studioDir);
    const workspacePath = path.join(fixture.studioDir, subdirs[0]!, "workspace.json");
    const rawJson = fs.readFileSync(workspacePath, "utf8");
    fs.writeFileSync(workspacePath, rawJson.replace('"endingHookTier":"strong"', '"endingHookTier":"invalid_tier"'));
    expect(() => fixture.open().listChapterSeals()).toThrow(expect.objectContaining({
      code: "STUDIO_RECORD_INVALID",
    }));

    // 恢复 endingHookTier，篡改 pacingPhase 为非法值，同样严格拦截
    fs.writeFileSync(workspacePath, rawJson.replace('"pacingPhase":"suppress"', '"pacingPhase":"invalid_phase"'));
    expect(() => fixture.open().listChapterSeals()).toThrow(expect.objectContaining({
      code: "STUDIO_RECORD_INVALID",
    }));
  });

  it("结构化方向卡剥离重复序号前缀、保留正常数字标题，并下发规范简体与自然断章切点约束", () => {
    const rawStructured = JSON.stringify({
      reply: "三条不同切入点。",
      options: [
        { title: "走向一：十点准时等鱼上钩", consequence: "正面交锋", scenes: ["开门对峙"] },
        { title: "① 302室的猫眼", consequence: "借物反制", scenes: ["贴近门板"] },
        { title: "03. 1号仓库夜巡", consequence: "意外目击", scenes: ["翻过围栏"] },
      ],
    });
    const parsed = readDiscussion(rawStructured, [], false, false, [], false, "story_ignite");
    expect(parsed.options.map((item) => item.title)).toEqual([
      "十点准时等鱼上钩",
      "302室的猫眼",
      "1号仓库夜巡",
    ]);

    const rawNormal = JSON.stringify({
      reply: "普通讨论保留原样。",
      options: [
        { title: "302室的猫眼", consequence: "线索", scenes: ["观察"] },
      ],
    });
    expect(readDiscussion(rawNormal, []).options[0]?.title).toBe("302室的猫眼");

    const draftPrompt = taskInstructions("draft", false);
    expect(draftPrompt).toContain("全程使用规范简体中文，勿夹杂繁体字");
    expect(draftPrompt).toContain("不要在悬念抛出后再补出门离开、入睡散场或街景天气收尾");
  });

  it("readDraft 与 draftDelta 兼容多行与围栏 JSON 章头，readDiscussion 在角色推演模式下对齐简写 sceneSources", () => {
    const multiLineRaw = [
      "{",
      '  "kind": "chapter",',
      '  "title": "旧盐仓"',
      "}",
      "",
      "天刚放亮，陆远把木橛从门后拔了出来，掌心全是冷汗。",
      "[[章末]]",
    ].join("\n");
    expect(draftDelta(multiLineRaw)).toBe("天刚放亮，陆远把木橛从门后拔了出来，掌心全是冷汗。");
    expect(readDraft(multiLineRaw)).toEqual({
      title: "旧盐仓",
      body: "天刚放亮，陆远把木橛从门后拔了出来，掌心全是冷汗。",
    });

    const fencedMultiLine = [
      "```json",
      "{",
      '  "kind": "chapter",',
      '  "title": "夜渡"',
      "}",
      "```",
      "",
      "霜降那夜，渡口起了厚雾。",
      "[[章末]]",
    ].join("\n");
    expect(draftDelta(fencedMultiLine)).toBe("霜降那夜，渡口起了厚雾。");
    expect(readDraft(fencedMultiLine)).toEqual({
      title: "夜渡",
      body: "霜降那夜，渡口起了厚雾。",
    });

    // 模型在章头 JSON 闭合 `}` 后漏换行直接写正文，必须正常剥离章头不漏进正文
    const inlineSameLineHead =
      '{"kind":"chapter","title":"青锁破门"} 温九手里的青铜锁在仓门“哐”一声撞响时，半个齿缝里震落几点锈屑。\n[[章末]]';
    expect(draftDelta(inlineSameLineHead)).toBe("温九手里的青铜锁在仓门“哐”一声撞响时，半个齿缝里震落几点锈屑。");
    expect(readDraft(inlineSameLineHead)).toEqual({
      title: "青锁破门",
      body: "温九手里的青铜锁在仓门“哐”一声撞响时，半个齿缝里震落几点锈屑。",
    });

    const rehearsalRaw = JSON.stringify({
      reply: "陆远：门外犬吠近了。\n苏青：你腰间的铜牌从哪儿来？",
      options: [
        { title: "走向一：当场亮牌反客为主", consequence: "借势脱身", scenes: ["亮出铜牌", "反问温九"], sceneSources: [] },
        { title: "走向二：弃匣换生路", consequence: "保全性命", scenes: ["掀开后窗", "诱敌转向"], sceneSources: ["巡检司逼近", ""] },
      ],
    });
    const parsedRehearsal = readDiscussion(rehearsalRaw, [], false, false, [], false, undefined, true);
    expect(parsedRehearsal.options.map((o) => o.title)).toEqual(["当场亮牌反客为主", "弃匣换生路"]);
    expect(parsedRehearsal.options[0]?.sceneSources).toEqual([[], []]);
    expect(parsedRehearsal.options[1]?.sceneSources).toEqual([["巡检司逼近"], []]);
  });
});
