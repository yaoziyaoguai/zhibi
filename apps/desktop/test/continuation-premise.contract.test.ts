import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { mountV1Book, type BookIndex } from "@zhibi/book";
import type { BoundProfile, CloudEvent, CloudUsage } from "@zhibi/cloud";
import type { ApprovedRequest } from "@zhibi/narrative";
import {
  exactSpan,
  type AppendTarget,
  type OfficialTarget,
  type StudioCandidate,
  type StudioDecision,
  type StudioMessage,
  type StudioRun,
  type StudioRunEvent,
  type StudioTaskInput,
  type StudioTopic,
} from "../src/shared/studio-contract.js";
import { adoptedNarration, currentPremises } from "../src/utility/studio-premises.js";
import { StudioSession } from "../src/utility/studio-session.js";
import { writeChapters } from "./support/m15-window.js";

type MockStreamHandler = (
  request: ApprovedRequest,
  profile: BoundProfile,
  signal: AbortSignal,
) => AsyncGenerator<CloudEvent>;

const capturedRequests: ApprovedRequest[] = [];
let streamHandler: MockStreamHandler | null = null;

vi.mock("@zhibi/cloud", () => ({
  async *stream(request: ApprovedRequest, profile: BoundProfile, signal: AbortSignal): AsyncGenerator<CloudEvent> {
    capturedRequests.push(request);
    if (streamHandler === null) throw new Error("测试未配置 mock streamHandler");
    yield* streamHandler(request, profile, signal);
  },
}));

const scratch: string[] = [];
afterEach(() => {
  streamHandler = null;
  capturedRequests.length = 0;
  for (const dir of scratch.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

function usage(): CloudUsage {
  return { inputTokens: 12, outputTokens: 18, cacheReadTokens: 0, cacheWriteTokens: 0, totalTokens: 30 };
}

function createFixture(body = "阿锦推开门。雨停了。") {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "zhibi-cont-prem-"));
  scratch.push(dir);
  const book = path.join(dir, "book");
  writeChapters(book, [{ id: "c1", title: "一", order: 1, body }], "续章前提样书");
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
    model: "mock-model",
    apiKey: "sk-mock-local-only",
    contextWindow: 32_000,
    maxOutputTokens: 4_096,
  };
  const terminals = new Map<string, Extract<StudioRunEvent, { event: "terminal" }>>();
  const waiters = new Map<string, (event: Extract<StudioRunEvent, { event: "terminal" }>) => void>();
  const session = new StudioSession(
    repo,
    index,
    "book_cont_prem",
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
  const topic = session.editTopic({ kind: "create", title: "前提更正" });
  const doc = repo.read({ id: "c1" });
  if (doc.kind !== "chapter" || doc.checkoutToken === null) throw new Error("缺少测试章节");
  const chapterTarget: OfficialTarget = {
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
    title: "新章",
    previous: {
      chapterId: doc.id,
      title: doc.title,
      fileHashHex: doc.fileHashHex,
      checkoutToken: doc.checkoutToken,
    },
  };

  async function runTurn(topicId: string, task: StudioTaskInput, replyText: string) {
    capturedRequests.length = 0;
    const preview = await session.preview(topicId, task);
    if (preview.blocked) return { preview, requests: [] as ApprovedRequest[], terminal: null, topic: session.readTopic(topicId) };
    streamHandler = async function* () {
      yield { type: "delta", text: replyText };
      yield { type: "round", reason: "stop", calls: [], usage: usage() };
    };
    const { runId, start } = await session.prepareRun(topicId, {
      ...task,
      reviewedMaterials: preview.materials.map((m) => m.key),
    });
    const waitTerminal = new Promise<Extract<StudioRunEvent, { event: "terminal" }>>((resolve) => {
      const done = terminals.get(runId);
      if (done !== undefined) resolve(done);
      else waiters.set(runId, resolve);
    });
    start();
    const terminal = await waitTerminal;
    return {
      preview,
      requests: [...capturedRequests],
      terminal,
      topic: session.readTopic(topicId),
    };
  }

  return { session, topic, chapterTarget, appendTarget, profile, runTurn };
}

describe("Core-4 续章前提更正、撤回、历史防泄密与旧稿原决定契约", () => {
  const discussPrompt = "阿锦其实是盐商的女儿。下一章怎么写？";
  const discussReply = JSON.stringify({
    reply: "既然她家做盐的买卖，可以让阿锦回盐仓清点货物，顺便见她父亲。",
    options: [],
  });
  const correctedPremise = "阿锦其实是渔夫的女儿。";
  const chapterDraft = `${JSON.stringify({ kind: "chapter", title: "新章" })}\n码头起了薄雾，阿锦提着竹篮往船边走。\n[[章末]]`;

  it("P1/P2/P5 对照：continuation 附带 contextId 时，setPremise 更正生效且旧前提与依赖旧前提的答复绝不出站", async () => {
    for (const continuation of [true, false] as const) {
      const { session, topic, appendTarget, profile, runTurn } = createFixture();
      const first = await runTurn(
        topic.id,
        {
          expectedRevision: topic.revision,
          intent: "discuss",
          instruction: discussPrompt,
          profileId: profile.id,
          decisions: [],
          target: appendTarget,
        },
        discussReply,
      );
      expect(first.terminal).toMatchObject({ state: "completed", message: null });

      const author = first.topic.messages.find((m) => m.role === "author")!;
      const assistant = first.topic.messages.find((m) => m.role === "assistant")!;

      // P5 基线：未更正时正常携带原前提
      const baseline = await session.preview(topic.id, {
        expectedRevision: first.topic.revision,
        intent: "draft",
        instruction: "继续",
        profileId: profile.id,
        decisions: [],
        target: appendTarget,
        contextId: assistant.id,
        ...(continuation ? { continuation: true } : {}),
      });
      expect(baseline.blocked).toBe(false);
      expect(baseline.materials.map((m) => m.text).join("\n")).toContain("阿锦其实是盐商的女儿。");

      // P1 / P2：更正前提后，无论 continuation 为 true 还是 false，出站均生效为新前提并彻底拦截旧前提
      const edited = session.editTopic({
        kind: "setPremise",
        topicId: topic.id,
        expectedRevision: first.topic.revision,
        messageId: author.id,
        text: correctedPremise,
      });
      const second = await runTurn(
        topic.id,
        {
          expectedRevision: edited.revision,
          intent: "draft",
          instruction: "继续",
          profileId: profile.id,
          decisions: [],
          target: appendTarget,
          contextId: assistant.id,
          ...(continuation ? { continuation: true } : {}),
        },
        chapterDraft,
      );
      expect(second.terminal, `continuation=${continuation}`).toMatchObject({ state: "completed", message: null });
      expect(second.requests).toHaveLength(1);
      const wire = JSON.stringify(second.requests[0]);
      expect(wire, `continuation=${continuation}`).toContain("渔夫");
      expect(wire, `continuation=${continuation}`).not.toMatch(/盐商|盐仓|父亲/u);

      // 指令重提已更正作废的旧前提须被拦截
      const staleAttempt = await session.preview(topic.id, {
        expectedRevision: second.topic.revision,
        intent: "draft",
        instruction: "按阿锦其实是盐商的女儿继续写。",
        profileId: profile.id,
        decisions: [],
        target: appendTarget,
        contextId: assistant.id,
        ...(continuation ? { continuation: true } : {}),
      });
      expect(staleAttempt.blocked).toBe(true);
    }
  });

  it("P3/P4 撤回对照：setPremise 置 null 后，续章与讨论追问均不带旧前提与旧答复", async () => {
    const { session, topic, appendTarget, profile, runTurn } = createFixture();
    const first = await runTurn(
      topic.id,
      {
        expectedRevision: topic.revision,
        intent: "discuss",
        instruction: discussPrompt,
        profileId: profile.id,
        decisions: [],
        target: appendTarget,
      },
      discussReply,
    );
    const author = first.topic.messages.find((m) => m.role === "author")!;
    const assistant = first.topic.messages.find((m) => m.role === "assistant")!;
    const withdrawn = session.editTopic({
      kind: "setPremise",
      topicId: topic.id,
      expectedRevision: first.topic.revision,
      messageId: author.id,
      text: null,
    });

    // P3：续章 + contextId
    const contDraft = await runTurn(
      topic.id,
      {
        expectedRevision: withdrawn.revision,
        intent: "draft",
        continuation: true,
        instruction: "继续",
        profileId: profile.id,
        decisions: [],
        target: appendTarget,
        contextId: assistant.id,
      },
      chapterDraft,
    );
    expect(contDraft.terminal).toMatchObject({ state: "completed", message: null });
    expect(JSON.stringify(contDraft.requests[0])).not.toMatch(/盐商|盐仓|父亲/u);

    // P4：追问讨论引用旧答复
    const followupDiscuss = await runTurn(
      topic.id,
      {
        expectedRevision: contDraft.topic.revision,
        intent: "discuss",
        instruction: "那再给个方向？",
        profileId: profile.id,
        decisions: [],
        target: appendTarget,
        messageId: assistant.id,
      },
      JSON.stringify({ reply: "可以从她清晨出港写起。", options: [] }),
    );
    expect(followupDiscuss.terminal).toMatchObject({ state: "completed", message: null });
    expect(JSON.stringify(followupDiscuss.requests[0])).not.toMatch(/盐商|盐仓|做盐的买卖/u);
  });

  it("历史泄密对照：续章同时携带已采纳稿人称与讨论前提更正，只继承人称分句绝不展开秘密，且运行中不误报 NEEDS_REVIEW", async () => {
    const { session, topic, chapterTarget, appendTarget, profile, runTurn } = createFixture();
    const draftAuthor: StudioMessage = {
      id: "m_draft",
      role: "author",
      text: "第三人称有限视角，写整章。密信藏在梁上。",
      options: [],
      target: chapterTarget,
    };
    const discussAuthor: StudioMessage = {
      id: "m_discuss",
      role: "author",
      text: "渡船每天八点停航。下一章怎么写？",
      options: [],
      target: appendTarget,
    };
    const discussAssistant: StudioMessage = {
      id: "r_discuss",
      role: "assistant",
      text: "可以让阿锦赶在八点前冲到码头。",
      replyTo: discussAuthor.id,
      premises: [{ topicId: topic.id, messageId: discussAuthor.id, text: "渡船每天八点停航。" }],
      options: [],
      target: appendTarget,
    };
    const adoptedDraft: StudioCandidate = {
      ref: { id: "cand_c1", version: 1 },
      title: "一",
      text: "阿锦推开门。雨停了。",
      target: chapterTarget,
      parents: [],
      decisions: [],
      premises: [{ topicId: topic.id, messageId: draftAuthor.id, text: draftAuthor.text }],
      runId: "run_c1",
      scene: {},
      replacement: null,
      at: 1,
    };
    const draftRun: StudioRun = {
      id: "run_c1",
      task: {
        id: draftAuthor.id,
        topicId: topic.id,
        expectedRevision: 1,
        intent: "draft",
        instruction: draftAuthor.text,
        profileId: profile.id,
        decisions: [],
        target: chapterTarget,
      },
      state: "completed",
      phase: "finished",
      preview: "",
      message: null,
      usage: null,
      materials: [],
      result: adoptedDraft.ref,
      opinionIds: [],
      at: 1,
    };
    const seeded: StudioTopic = {
      ...topic,
      messages: [draftAuthor, discussAuthor, discussAssistant],
      candidates: [adoptedDraft],
      runs: [draftRun],
      adoptions: [{
        candidate: adoptedDraft.ref,
        chapterId: chapterTarget.chapterId,
        fileHashHex: chapterTarget.fileHashHex,
        editSessionId: "editor",
        saveId: "save-1",
        editSeq: 1,
        at: 1,
      }],
    };
    session.store.updateTopic(seeded);

    // 同时更正上章起草指令（夹带秘密分句）与讨论前提（八点 -> 六点，且测试不含幕后词的公开规则在第一人称有限视角下生效）
    const edit1 = session.editTopic({
      kind: "setPremise",
      topicId: topic.id,
      expectedRevision: seeded.revision,
      messageId: draftAuthor.id,
      text: "用妹妹的第一人称。底牌藏在暗格。",
    });
    const edit2 = session.editTopic({
      kind: "setPremise",
      topicId: topic.id,
      expectedRevision: edit1.revision,
      messageId: discussAuthor.id,
      text: "渡船每天六点停航。",
    });

    // 验证 currentPremises(..., true) 即使拿到旧人称快照也不会保留旧人称或展开秘密
    const staleVoice = [{ topicId: topic.id, messageId: draftAuthor.id, text: "第三人称有限视角" }];
    expect(currentPremises(staleVoice, (id) => session.storedTopic(id), true)).toEqual({
      premises: [{ topicId: topic.id, messageId: draftAuthor.id, text: "用妹妹的第一人称" }],
      changed: true,
    });
    expect(adoptedNarration(edit2, adoptedDraft.ref.id, [])).toEqual([
      { topicId: topic.id, messageId: draftAuthor.id, text: "用妹妹的第一人称" },
    ]);

    // 真实走通 preview -> prepareRun -> start()：验证 edits 覆盖 adoptedVoice，不误报“前提或保密范围已变化”
    const runResult = await runTurn(
      topic.id,
      {
        expectedRevision: edit2.revision,
        intent: "draft",
        continuation: true,
        instruction: "继续",
        profileId: profile.id,
        decisions: [],
        target: appendTarget,
        contextId: discussAssistant.id,
      },
      chapterDraft,
    );
    expect(runResult.terminal).toMatchObject({ state: "completed", message: null });
    expect(runResult.requests).toHaveLength(1);
    const wire = JSON.stringify(runResult.requests[0]);
    expect(wire).toContain("用妹妹的第一人称");
    expect(wire).toContain("渡船每天六点停航。");
    expect(wire).not.toMatch(/底牌|暗格|密信|梁上|第三人称|八点/u);

    // 若 premiseEdit 改写为不含人称的普通句子，currentPremises(..., true) 同样跳过旧人称不泄漏
    const noVoiceTopic = session.editTopic({
      kind: "setPremise",
      topicId: topic.id,
      expectedRevision: runResult.topic.revision,
      messageId: draftAuthor.id,
      text: "直接写。底牌藏在暗格。",
    });
    expect(currentPremises(staleVoice, (id) => session.storedTopic(id), true)).toEqual({
      premises: [],
      changed: true,
    });
    session.editTopic({
      kind: "setPremise",
      topicId: topic.id,
      expectedRevision: noVoiceTopic.revision,
      messageId: draftAuthor.id,
      text: "用妹妹的第一人称。底牌藏在暗格。",
    });

    // 同消息重合：当 contextId 恰好包含同一作者消息时，不抛“同一前提存在两种写法”冲突
    const sharedAssistant: StudioMessage = {
      id: "r_shared",
      role: "assistant",
      text: "按此展开。",
      replyTo: draftAuthor.id,
      premises: [{ topicId: topic.id, messageId: draftAuthor.id, text: draftAuthor.text }],
      options: [],
      target: appendTarget,
    };
    const latest = session.readTopic(topic.id);
    session.store.updateTopic({ ...latest, messages: [...latest.messages, sharedAssistant] });
    const sameMessagePreview = await session.preview(topic.id, {
      expectedRevision: latest.revision,
      intent: "draft",
      continuation: true,
      instruction: "继续",
      profileId: profile.id,
      decisions: [],
      target: appendTarget,
      contextId: sharedAssistant.id,
    });
    expect(sameMessagePreview.blocked).toBe(false);
  });

  it("旧稿与原决定契约 + 改选与更正/撤回对照：默认沿用旧稿原决定 v1，明确改选 useCurrent 才切到 v2，且前提更正/撤回实时生效", async () => {
    const { session, topic, chapterTarget, profile } = createFixture("渡口钟声响了三下。");
    const m1: StudioMessage = {
      id: "m1",
      role: "author",
      text: "阿锦其实是盐商的女儿。",
      options: [],
      target: chapterTarget,
    };
    const m2: StudioMessage = {
      id: "m2",
      role: "author",
      text: "码头的闸门亥时落锁。",
      options: [],
      target: chapterTarget,
    };
    const oldIndependent = "渡口石阶上留着半截湿麻绳。";
    const oldSaltScene = "阿锦翻开盐商账簿核对盐袋。";
    const newV2Scene = "船老大提着马灯巡视木栈桥。";
    const r1: StudioMessage = {
      id: "r1",
      role: "assistant",
      text: "先从渡口与账簿入手。",
      replyTo: m1.id,
      premises: [{ topicId: topic.id, messageId: m1.id, text: m1.text }],
      options: [{
        id: "opt1",
        title: "渡口查验",
        consequence: "发现新线索",
        scenes: [oldIndependent, oldSaltScene],
        sceneSources: [[], ["盐商"]],
      }],
      target: chapterTarget,
    };
    const r2: StudioMessage = {
      id: "r2",
      role: "assistant",
      text: "改为夜巡栈桥。",
      replyTo: m2.id,
      premises: [
        { topicId: topic.id, messageId: m1.id, text: m1.text },
        { topicId: topic.id, messageId: m2.id, text: m2.text },
      ],
      options: [{
        id: "opt2",
        title: "夜巡栈桥",
        consequence: "截住渡船",
        scenes: [newV2Scene],
        sceneSources: [[]],
      }],
      target: chapterTarget,
    };
    const v1: StudioDecision = {
      ref: { topicId: topic.id, id: "dec", version: 1 },
      messageId: r1.id,
      target: chapterTarget,
      option: r1.options[0]!,
    };
    const v2: StudioDecision = {
      ref: { topicId: topic.id, id: "dec", version: 2 },
      messageId: r2.id,
      target: chapterTarget,
      option: r2.options[0]!,
    };
    const candidateBody = "阿锦站在石阶旁停了一步。";
    const candidate: StudioCandidate = {
      ref: { id: "cand_old", version: 1 },
      title: "一",
      text: candidateBody,
      target: chapterTarget,
      parents: [],
      decisions: [v1.ref],
      premises: [{ topicId: topic.id, messageId: m1.id, text: m1.text }],
      runId: "run_old",
      scene: {},
      replacement: null,
      at: 1,
    };
    const oldRun: StudioRun = {
      id: "run_old",
      task: {
        id: m1.id,
        topicId: topic.id,
        expectedRevision: 1,
        intent: "draft",
        instruction: "按 v1 写。",
        profileId: profile.id,
        decisions: [v1.ref],
        target: chapterTarget,
      },
      state: "completed",
      phase: "finished",
      preview: "",
      message: null,
      usage: null,
      materials: [],
      result: candidate.ref,
      opinionIds: [],
      at: 1,
    };
    const seeded: StudioTopic = {
      ...topic,
      messages: [m1, r1, m2, r2],
      decisions: [v1, v2],
      selectedDecisions: [v2.ref],
      candidates: [candidate],
      runs: [oldRun],
    };
    session.store.updateTopic(seeded);

    const baseRevise: StudioTaskInput = {
      expectedRevision: seeded.revision,
      intent: "revise",
      instruction: "把动作改得更利落。",
      profileId: profile.id,
      decisions: [v2.ref],
      candidate: candidate.ref,
      span: exactSpan(candidateBody, 0, 5),
      target: chapterTarget,
    };

    // 1. 前提未改，默认审改旧稿：沿用原决定 v1 与旧稿前提 m1，不借用当前 v2 与新增前提 m2
    const keepV1 = await session.preview(topic.id, baseRevise);
    expect(keepV1.blocked).toBe(false);
    const keepV1Text = keepV1.materials.map((m) => m.text).join("\n");
    expect(keepV1Text).toContain(oldIndependent);
    expect(keepV1Text).toContain(oldSaltScene);
    expect(keepV1Text).toContain("阿锦其实是盐商的女儿。");
    expect(keepV1Text).not.toContain(newV2Scene);
    expect(keepV1Text).not.toContain("亥时落锁");

    // 2. 前提未改，明确改选 useCurrent: true：切到 v2 与当前前提线
    const switchV2 = await session.preview(topic.id, { ...baseRevise, useCurrent: true });
    expect(switchV2.blocked).toBe(false);
    const switchV2Text = switchV2.materials.map((m) => m.text).join("\n");
    expect(switchV2Text).toContain(newV2Scene);
    expect(switchV2Text).toContain("亥时落锁");
    expect(switchV2Text).not.toContain(oldIndependent);

    // 3. 更正前提 m1（盐商 -> 渔夫）后审改旧稿：
    //    - 默认不改选：仍沿用原决定 v1 的独立场景（不切 v2），但新前提“渔夫”生效、依赖旧前提的 saltScene 与“盐商”清理拦截
    const edited = session.editTopic({
      kind: "setPremise",
      topicId: topic.id,
      expectedRevision: seeded.revision,
      messageId: m1.id,
      text: correctedPremise,
    });
    const editedKeepV1 = await session.preview(topic.id, { ...baseRevise, expectedRevision: edited.revision });
    expect(editedKeepV1.blocked).toBe(false);
    const editedKeepV1Text = editedKeepV1.materials.map((m) => m.text).join("\n");
    expect(editedKeepV1Text).toContain(oldIndependent);
    expect(editedKeepV1Text).toContain("渔夫");
    expect(editedKeepV1Text).not.toContain(newV2Scene);
    expect(editedKeepV1Text).not.toMatch(/盐商|盐袋/u);

    //    - 明确改选 useCurrent: true：切到 v2 + 新前提“渔夫”
    const editedSwitchV2 = await session.preview(topic.id, { ...baseRevise, expectedRevision: edited.revision, useCurrent: true });
    expect(editedSwitchV2.blocked).toBe(false);
    const editedSwitchV2Text = editedSwitchV2.materials.map((m) => m.text).join("\n");
    expect(editedSwitchV2Text).toContain(newV2Scene);
    expect(editedSwitchV2Text).toContain("渔夫");
    expect(editedSwitchV2Text).not.toContain(oldIndependent);
    expect(editedSwitchV2Text).not.toContain("盐商");

    // 4. 撤回前提 m1（null）后审改旧稿：仍保留原决定 v1 独立场景，撤回 m1 且拦截“盐商”
    const withdrawn = session.editTopic({
      kind: "setPremise",
      topicId: topic.id,
      expectedRevision: edited.revision,
      messageId: m1.id,
      text: null,
    });
    const withdrawnKeepV1 = await session.preview(topic.id, { ...baseRevise, expectedRevision: withdrawn.revision });
    expect(withdrawnKeepV1.blocked).toBe(false);
    const withdrawnKeepV1Text = withdrawnKeepV1.materials.map((m) => m.text).join("\n");
    expect(withdrawnKeepV1Text).toContain(oldIndependent);
    expect(withdrawnKeepV1Text).not.toMatch(/盐商|渔夫|盐袋/u);
    const blockedOldPremise = await session.preview(topic.id, {
      ...baseRevise,
      expectedRevision: withdrawn.revision,
      instruction: "把阿锦其实是盐商的女儿点出来。",
    });
    expect(blockedOldPremise.blocked).toBe(true);
  });

  it("续章附带 decisions 时，前提更正同样生效，依赖旧前提的场景被过滤且独立场景保留", async () => {
    const { session, topic, appendTarget, profile } = createFixture();
    const author: StudioMessage = {
      id: "m_dec",
      role: "author",
      text: "阿锦其实是盐商的女儿。",
      options: [],
      target: appendTarget,
    };
    const independentScene = "渡口雾起，钟声响了三下。";
    const staleScene = "阿锦去盐仓核对盐商账册。";
    const assistant: StudioMessage = {
      id: "r_dec",
      role: "assistant",
      text: "先写码头与盐仓。",
      replyTo: author.id,
      premises: [{ topicId: topic.id, messageId: author.id, text: author.text }],
      options: [{
        id: "opt_dec",
        title: "核对码头",
        consequence: "发现异常",
        scenes: [independentScene, staleScene],
        sceneSources: [[], ["盐商"]],
      }],
      target: appendTarget,
    };
    const dec: StudioDecision = {
      ref: { topicId: topic.id, id: "d_cont", version: 1 },
      messageId: assistant.id,
      target: appendTarget,
      option: assistant.options[0]!,
    };
    const seeded: StudioTopic = {
      ...topic,
      messages: [author, assistant],
      decisions: [dec],
      selectedDecisions: [dec.ref],
    };
    session.store.updateTopic(seeded);
    const edited = session.editTopic({
      kind: "setPremise",
      topicId: topic.id,
      expectedRevision: seeded.revision,
      messageId: author.id,
      text: correctedPremise,
    });
    const contPreview = await session.preview(topic.id, {
      expectedRevision: edited.revision,
      intent: "draft",
      continuation: true,
      instruction: "继续",
      profileId: profile.id,
      decisions: [dec.ref],
      target: appendTarget,
    });
    expect(contPreview.blocked).toBe(false);
    const text = contPreview.materials.map((m) => m.text).join("\n");
    expect(text).toContain("渔夫");
    expect(text).toContain(independentScene);
    expect(text).not.toMatch(/盐商|盐仓|账册/u);
  });
});
