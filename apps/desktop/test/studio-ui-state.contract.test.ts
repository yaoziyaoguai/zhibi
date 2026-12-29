import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { mountV1Book, parseChapterMarkdown, type BookIndex } from "@zhibi/book";
import { stream, type BoundProfile, type CloudEvent } from "@zhibi/cloud";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { analyzeProseQuality } from "../src/shared/prose-quality.js";
import { exactSpan, locateSpan } from "../src/shared/studio-contract.js";
import type {
  ExactSpan,
  OfficialTarget,
  StudioCandidate,
  StudioMaterial,
  StudioMessage,
  StudioPreview,
  StudioRun,
  StudioTask,
  StudioTaskInput,
  StudioUsage,
  WritingTarget,
} from "../src/shared/studio-contract.js";
import { prepareAdoption, preservesPrivateNoteLines, resolveAdoptionSpan } from "../src/utility/studio-adoption.js";
import { StudioSession } from "../src/utility/studio-session.js";
import { preservesPrivateNoteLines as rendererPreservesPrivateNoteLines } from "../src/renderer/App.js";
import { createNewButtonLabel } from "../src/renderer/BookShelf.js";
import {
  critiqueAnchorField,
  quoteRange,
  resolveChapterSpan,
  setCritiqueAnchorsEffect,
  type ChapterCritiqueAnchor,
} from "../src/renderer/ChapterEditor.js";
import { companionMaterialStatus, countCompanionMaterials } from "../src/renderer/Companion.js";
import {
  applyQuickDirective,
  canJoinDraftRace,
  classifyRunRecovery,
  describeEmptyPreview,
  followTopicOpening,
  formatRunSummary,
  isRecoveryCardVisible,
  registerRaceSubtext,
  requestManualPreview,
  resolveMatrixNavigation,
  shouldSuppressTopError,
} from "../src/renderer/StudioDesk.js";
import { PassagePicker, StudioManuscript } from "../src/renderer/StudioManuscript.js";
import { appendBriefPreference, BriefEditor, BRIEF_PREFERENCE_PRESETS, fillBriefFromDecision, VoicePair } from "../src/renderer/StudioBrief.js";
import { assembleStudioTask, evaluateSendReadiness, isEmptyContinuationPreview, resolveStudioInstruction } from "../src/renderer/studio-preview-state.js";
import { isOpenTaskFrameDirective, visibleCondition } from "../src/utility/creative-methods.js";
import { studioCommand } from "../src/utility/studio-input.js";
import {
  directionCardState,
  handoffQuotes,
  latestMatrixMessage,
  partitionHandoffTail,
  resolveDiscussionScrollTarget,
  StudioDiscussion,
} from "../src/renderer/StudioNotes.js";
import { computeBookRadar, createImpactModalState, StudioImpactDialogBody } from "../src/renderer/StudioImpact.js";
import { formatUsageBrief, formatUsageDetail, hasKnownUsage } from "../src/renderer/StudioProgress.js";
import { writeChapters } from "./support/m15-window.js";

vi.mock("@zhibi/cloud", () => ({ stream: vi.fn() }));

const chapterTarget: OfficialTarget = {
  kind: "chapter",
  chapterId: "ch_1",
  title: "封仓夜",
  fileHashHex: "h1",
  checkoutToken: "t1",
  editSessionId: "s1",
  editSeq: 1,
  span: null,
};

const appendFirstTarget: WritingTarget = {
  kind: "append",
  volumeId: "v1",
  volumeTitle: "第一卷",
  title: "第1章",
  previous: null,
};

const appendNextTarget: WritingTarget = {
  kind: "append",
  volumeId: "v1",
  volumeTitle: "第一卷",
  title: "第2章",
  previous: { chapterId: "ch_1", title: "封仓夜", fileHashHex: "h1", checkoutToken: "t1" },
};

function makeTask(overrides: Partial<StudioTask> = {}): StudioTask {
  return {
    id: "task-1",
    topicId: "topic-1",
    expectedRevision: 1,
    intent: "draft",
    instruction: "写第一章开场",
    target: appendFirstTarget,
    profileId: "openai-1",
    decisions: [],
    ...overrides,
  };
}

function makeRun(overrides: Partial<StudioRun> = {}): StudioRun {
  return {
    id: "run-1",
    task: makeTask(),
    state: "completed",
    phase: "finished",
    preview: "",
    message: null,
    usage: null,
    materials: [],
    result: null,
    opinionIds: [],
    at: new Date(2026, 11, 14, 10, 55).getTime(),
    ...overrides,
  };
}

function makeMaterial(key: string, offset: number, text: string): StudioMaterial {
  return {
    handoff: "tail",
    key,
    label: "《封仓夜》章尾",
    text,
    source: { chapter: "ch_1", fileHashHex: "h1", quote: text, prefix: "", suffix: "" },
    sourceOffset: offset,
    removable: true,
  };
}

function makeMessage(overrides: Partial<StudioMessage>): StudioMessage {
  return {
    id: "m1",
    role: "assistant",
    text: "讨论回复",
    options: [],
    target: null,
    ...overrides,
  };
}

describe("手动预览的确认与续章提示", () => {
  const data: StudioPreview = { materials: [], notices: [], blocked: false };

  it("快捷叮嘱先撤销旧确认和在途预览，再更新指令", async () => {
    const seq = { current: 0 };
    const task = makeTask({ raceVariant: "action" });
    let pending: StudioTaskInput | null = task;
    let instruction = task.instruction;
    const loading = requestManualPreview(seq, { preview: async () => data }, null,
      { task, syncLivePreview: false }, (next) => { pending = next.task; });
    applyQuickDirective("强悬念钩子", () => {
      seq.current += 1;
      pending = null;
    }, (next) => {
      expect(pending).toBeNull();
      instruction = typeof next === "function" ? next(instruction) : next;
    });
    await loading;
    expect(pending).toBeNull();
    expect(instruction).toBe("写第一章开场；保持强悬念钩子");
  });

  it("切换主题或改指令后，取目标和取参考两个阶段的旧请求都不能打开确认或直发", async () => {
    const seq = { current: 0 };
    const preview = vi.fn(async () => data);
    const ready = vi.fn();
    const task = makeTask({ raceVariant: "action" });
    const preparing = requestManualPreview(seq, { preview }, null, { task: async () => task, syncLivePreview: false }, ready);
    seq.current += 1;
    await preparing;
    expect(preview).not.toHaveBeenCalled();

    for (const current of [task, makeTask()]) {
      const loading = requestManualPreview(seq, { preview }, null, { task: current, syncLivePreview: true }, ready);
      seq.current += 1;
      await loading;
    }
    expect(preview).toHaveBeenCalledTimes(2);
    expect(ready).not.toHaveBeenCalled();
  });

  it("刷新参考只接收最新结果，过期的失败也不覆盖新主题，当前请求的错误照常上报", async () => {
    const seq = { current: 0 };
    const ready = vi.fn();
    const request = { task: makeTask(), syncLivePreview: true };
    let resolveOld!: (result: StudioPreview) => void;
    const old = new Promise<StudioPreview>((resolve) => { resolveOld = resolve; });
    const previous = requestManualPreview(seq, { preview: () => old }, "old", request, ready);
    const failed = { preview: async () => { throw new Error("参考已过期"); } };
    const outdated = requestManualPreview(seq, failed, "old", request, ready);
    await requestManualPreview(seq, { preview: async () => data }, "new", request, ready);
    resolveOld({ ...data, blocked: true });
    await Promise.all([previous, outdated]);
    expect(ready).toHaveBeenCalledTimes(1);
    expect(ready).toHaveBeenCalledWith(expect.objectContaining({ topicId: "new", data, syncLivePreview: true }));
    await expect(requestManualPreview(seq, failed, "new", request, ready)).rejects.toThrow("参考已过期");
  });

  it.each([
    { intent: "discuss", unstuck: true },
    { intent: "discuss", audition: true },
    { intent: "draft", raceVariant: "action" },
    { intent: "revise", microPolish: true },
    { intent: "review", reviewMode: "blind", readerJury: true },
  ] as const)("特殊任务 %j 刷新参考、改辅助或选段后仍不写回主摘要", async (mode) => {
    const seq = { current: 0 };
    const client = { preview: async () => data };
    const task = makeTask({ ...mode, target: chapterTarget });
    const span = exactSpan("门开了。", 0, 4);
    const segment = { ...task, target: { ...chapterTarget, span }, raceVariant: undefined };
    const sync: boolean[] = [];
    for (const next of [task, { ...task, omitted: ["m1"] }, { ...task, lenses: [] }, segment]) {
      await requestManualPreview(seq, client, null, { task: next, syncLivePreview: sync.at(-1) ?? true },
        (result) => { sync.push(result.syncLivePreview); });
    }
    expect(sync).toEqual([false, false, false, false]);
  });

  it.each(["action", "subtext"] as const)("赛马 %s 即使与首章零材料摘要完全相同也要确认", (raceVariant) => {
    const task = makeTask({ raceVariant, expectedRevision: 0 });
    expect(evaluateSendReadiness({
      showOnly: false, firstGuideActive: false, topicId: null, freshTask: task, freshPreview: data,
      activeOmitted: [], summary: { topicId: null, task, data, omitted: [], removed: [], checkedKeys: [] },
    })).toEqual({ kind: "review", reason: "race-dual-send" });
  });

  it("Q1=A：正常未阻断态一律一键直发（含无摘要/切档案/新材料/未等去抖），仅 6 种真实风险态停在核对面板", () => {
    const m1 = makeMaterial("tail:1", 10, "灯灭了。");
    const m2 = makeMaterial("tail:2", 30, "门开了。");
    const normalTask = makeTask({ intent: "draft", target: appendNextTarget, expectedRevision: 2, profileVersion: 5 });

    // 1) 正常未阻断态即使 summary === null、有材料与普通提示，一律直接发送
    expect(evaluateSendReadiness({
      showOnly: false, firstGuideActive: false, topicId: "t1", freshTask: normalTask,
      freshPreview: { materials: [m1, m2], notices: ["已按视角过滤"], blocked: false },
      activeOmitted: ["removed:1"], summary: null,
    })).toEqual({ kind: "send", checkedKeys: ["tail:1", "tail:2"], omitted: ["removed:1"] });

    // 2) 全部 6 种真实需拍板/排障态严格返回 review
    expect(evaluateSendReadiness({
      showOnly: true, firstGuideActive: false, topicId: null, freshTask: normalTask,
      freshPreview: { materials: [m1], notices: [], blocked: false }, activeOmitted: [], summary: null,
    })).toEqual({ kind: "review", reason: "explicit-preview" });

    expect(evaluateSendReadiness({
      showOnly: false, firstGuideActive: false, topicId: null, freshTask: { ...normalTask, raceVariant: "action" },
      freshPreview: { materials: [m1], notices: [], blocked: false }, activeOmitted: [], summary: null,
    })).toEqual({ kind: "review", reason: "race-dual-send" });

    expect(evaluateSendReadiness({
      showOnly: false, firstGuideActive: false, topicId: null, freshTask: normalTask,
      freshPreview: { materials: [m1], notices: ["命中保护边界"], blocked: true }, activeOmitted: [], summary: null,
    })).toEqual({ kind: "review", reason: "blocked" });

    expect(evaluateSendReadiness({
      showOnly: false, firstGuideActive: false, topicId: null, freshTask: normalTask,
      freshPreview: { materials: [m1], notices: [], blocked: false, segments: [exactSpan("灯灭了。", 0, 4)] },
      activeOmitted: [], summary: null,
    })).toEqual({ kind: "review", reason: "segments" });

    expect(evaluateSendReadiness({
      showOnly: false, firstGuideActive: false, topicId: null,
      freshTask: makeTask({ continuation: true, target: appendNextTarget }),
      freshPreview: { materials: [], notices: ["上一章没有可带入的原句"], blocked: false },
      activeOmitted: [], summary: null,
    })).toEqual({ kind: "review", reason: "empty-continuation" });

    expect(evaluateSendReadiness({
      showOnly: false, firstGuideActive: false, topicId: null, freshTask: normalTask,
      freshPreview: { materials: [m1, m2], notices: [], blocked: false },
      activeOmitted: ["tail:2"], summary: null,
    })).toEqual({ kind: "review", reason: "omitted-leaked" });
  });

  it("assembleStudioTask 按模式精确携带 deepMode 与 rehearsal 字段", () => {
    const base = {
      topic: null,
      instruction: "开场对峙",
      target: appendFirstTarget,
      profileId: "openai-1",
      profileVersion: 1,
      audition: false,
      continuing: false,
      allowDraft: false,
      matrix: false,
      restricted: false,
      polish: undefined,
      useCurrent: false,
      changedDirection: false,
      decisions: [],
      taskFocus: null,
      reply: undefined,
      optionReply: undefined,
      canUseLenses: false,
      lensChoice: undefined,
      sources: [],
      scene: {},
    } as const;
    const draftTask = assembleStudioTask({ ...base, intent: "draft", deepMode: true, rehearsal: ["阿乔", "沈砚"] }) as StudioTaskInput & {
      readonly deepMode?: true;
      readonly rehearsal?: readonly string[];
    };
    expect(draftTask.deepMode).toBe(true);
    expect(draftTask.rehearsal).toBeUndefined();

    const discussTask = assembleStudioTask({ ...base, intent: "discuss", deepMode: true, rehearsal: ["阿乔", "沈砚"] }) as StudioTaskInput & {
      readonly deepMode?: true;
      readonly rehearsal?: readonly string[];
    };
    expect(discussTask.deepMode).toBeUndefined();
    expect(discussTask.rehearsal).toEqual(["阿乔", "沈砚"]);
  });

  it("无章尾句时，上章状态原句仍能衔接，其他章的证据不能代替", () => {
    const task = makeTask({ continuation: true, target: appendNextTarget });
    const evidence: StudioMaterial = {
      key: "state-evidence:1", label: "《封仓夜》前文状态", text: "铁牌已交还。", removable: true,
      source: { chapter: "ch_1", fileHashHex: "h1", quote: "铁牌已交还。", prefix: "", suffix: "" },
    };
    expect(isEmptyContinuationPreview(task, { materials: [evidence], notices: [] })).toBe(false);
    const other = { ...evidence, source: { ...evidence.source!, chapter: "ch_0" } };
    expect(isEmptyContinuationPreview(task, { materials: [other], notices: [] })).toBe(true);
  });
});

describe("从运行条重返赛马", () => {
  const race = { topicId: "topic", ticket: 1, actionId: "A", subtextId: "B" };

  it("先回到第一路再登记第二路，保留回切序号，第一路提前结束也要等第二路", () => {
    const pending = { topicId: "topic", ticket: 1, actionId: "A" };
    const follow = new Map<string, number | "race">([["A", "race"]]);
    const resumed = followTopicOpening(follow, pending, {
      topicId: "topic", ticket: 3, focusRunId: "A", followId: "A",
    });
    expect(resumed).toEqual({ ...pending, ticket: 3 });
    expect(follow.get("A")).toBe("race");
    follow.delete("A");
    expect(canJoinDraftRace(resumed!, [])).toBe(false);

    const registered = registerRaceSubtext(resumed, "A", "B");
    expect(registered).toEqual({ ...race, ticket: 3 });
    expect(canJoinDraftRace(registered!, [{ runId: "B" }])).toBe(false);
    expect(canJoinDraftRace(registered!, [{ runId: "A" }])).toBe(false);
    expect(canJoinDraftRace(registered!, [])).toBe(true);
  });

  it("迟到的第二路不能复活已撤销的赛马，也不能挂到另一组", () => {
    expect(registerRaceSubtext(null, "A", "B")).toBeNull();
    expect(registerRaceSubtext({ ...race, actionId: "C", subtextId: undefined }, "A", "B")).toBeNull();
  });

  it.each(["A", "B"])("跨主题点 %s，取消该路再点另一路，终态仍按整组汇合", (leg) => {
    const follow = new Map<string, number | "race">([["A", "race"], ["B", "race"]]);
    const resumed = followTopicOpening(follow, race, { topicId: "topic", ticket: 3, focusRunId: leg, followId: leg });
    expect(resumed).toEqual({ ...race, ticket: 3 });
    // 取消事件只更新进度，不能按单路终态把停止消息写入顶部错误。
    expect(follow.get(leg)).toBe("race");
    follow.delete(leg);
    const other = leg === "A" ? "B" : "A";
    const again = followTopicOpening(follow, resumed, { topicId: "topic", ticket: 4, focusRunId: other, followId: other });
    expect(again).toEqual({ ...race, ticket: 4 });
    expect([...follow]).toEqual([[other, "race"]]);
  });

  it("查看已结束的单路或别的运行不接管赛马，直接打开主题仍能等双路汇合", () => {
    const follow = new Map<string, number | "race">([["B", "race"]]);
    expect(followTopicOpening(follow, race, { topicId: "topic", ticket: 2, focusRunId: "A" })).toBeNull();
    expect(followTopicOpening(follow, race, { topicId: "other", ticket: 3, focusRunId: "C", followId: "C" })).toBeNull();
    expect(follow.get("C")).toBe(3);
    expect(followTopicOpening(follow, race, { topicId: "topic", ticket: 4, followId: "B" })).toEqual({ ...race, ticket: 4 });
    expect(follow.get("B")).toBe("race");
  });
});

describe("文笔体检与返修定位的私密批注边界", () => {
  it("套话的邻文止于两侧批注，原稿坐标仍可精确定位", () => {
    const body = "\t%% 私密批注\r\n窗外，夜色如墨。\r\n  %% 另一条批注";
    const issues = analyzeProseQuality(body);
    expect(issues).toHaveLength(1);
    const { span } = issues[0]!;
    expect(span).toMatchObject({ prefix: "窗外，", quote: "夜色如墨", suffix: "。\r\n" });
    const from = body.indexOf("夜色如墨");
    expect(locateSpan(body, span, true)).toEqual({ from, to: from + span.quote.length });
  });

  it.each(["", "\n"])("仅靠不同批注才能区分的重句不列入体检结果（末尾 %j）", (ending) => {
    expect(analyzeProseQuality("%% 甲场\n夜色如墨。\n%% 乙场\n夜色如墨。" + ending)).toEqual([]);
  });

  it("PassagePicker 的段落和相邻预览均不显示私密批注", () => {
    const candidate: StudioCandidate = {
      ref: { id: "cand-1", version: 1 }, title: "封仓夜", target: appendFirstTarget,
      text: "灯灭了。\n  %% 私密批注\n门开了。", replacement: null,
      parents: [], decisions: [], runId: "run-1", scene: {}, at: 1,
    };
    const html = renderToStaticMarkup(createElement(PassagePicker, { candidate, onPick: vi.fn() }));
    expect(html).toContain("<mark>灯灭了。</mark>");
    expect(html).toContain("<mark>门开了。</mark>");
    expect(html).not.toContain("%%");
    expect(html).not.toContain("私密批注");
  });
});

describe("P1-R3-01 正式稿审稿原句的 CM6 事务追踪", () => {
  const body = "%% 甲\n灯灭了。\n%% 乙";
  const span = { from: 5, to: 9, quote: "灯灭了。", prefix: "", suffix: "\n" };
  const anchor = { opinionId: "op-1", fileHashHex: "sha1", span, text: "这里的光源是什么？" };
  const options = { opinionId: anchor.opinionId, fileHashHex: anchor.fileHashHex, exact: true };
  const saved = { sha: "sha1", unsaved: false };
  const editing = { sha: "sha1", unsaved: true };
  const other = { sha: "sha2", unsaved: false };
  const invalid = "正式稿已变化，无法确认这条意见的原句位置。";

  function sync(state: EditorState, version: typeof saved, anchors: readonly ChapterCritiqueAnchor[]) {
    return state.update({ effects: setCritiqueAnchorsEffect.of({ ...version, anchors }) }).state;
  }

  function open(doc = body, version = saved) {
    return sync(EditorState.create({ doc, extensions: [critiqueAnchorField] }), version, [anchor]);
  }

  function decorations(state: EditorState) {
    const marks: { from: number; to: number; opinionId: string }[] = [];
    for (const set of state.facet(EditorView.decorations)) {
      if (typeof set === "function") throw new Error("审稿装饰必须能直接从 EditorState 读取");
      set.between(0, state.doc.length, (from, to, mark) => {
        expect(mark.spec.class).toBe("cm-critique-span");
        marks.push({ from, to, opinionId: mark.spec.attributes["data-opinion-id"] });
      });
    }
    return marks;
  }

  function expectAnchor(state: EditorState, range: { from: number; to: number } | null, version = editing) {
    expect(state.field(critiqueAnchorField).tracked.get(anchor.opinionId)?.range).toEqual(range);
    expect(decorations(state)).toEqual(range ? [{ ...range, opinionId: anchor.opinionId }] : []);
    expect(resolveChapterSpan(state, span, version, options)).toEqual(range ?? invalid);
  }

  it("句尾插入带相同换行邻文的重句，波浪线与定位仍指向第一句", () => {
    const initial = open();
    expectAnchor(initial, { from: 5, to: 9 }, saved);
    const state = initial.update({ changes: { from: 9, insert: "她重新点亮灯。风又吹来，灯灭了。" } }).state;
    expect(state.sliceDoc(21, 25)).toBe(span.quote);
    expectAnchor(state, { from: 5, to: 9 });
    const removed = state.update({ changes: { from: 5, to: 9 } }).state;
    expectAnchor(removed, null);
    const restored = removed.update({ changes: { from: 5, to: 21, insert: span.quote } }).state;
    expect(restored.doc.toString()).toBe(body);
    expectAnchor(sync(restored, saved, [{ ...anchor, span: { ...span }, text: "意见更新" }]), null, saved);
  });

  it("句尾插入私密重句，删除原句后禁止改指批注", () => {
    const state = open().update({ changes: { from: 9, insert: "她重新点亮灯。\n%% 第二次灯灭了。" } }).state;
    expect(state.sliceDoc(23, 27)).toBe(span.quote);
    expectAnchor(state, { from: 5, to: 9 });
    expectAnchor(state.update({ changes: { from: 5, to: 9 } }).state, null);
  });

  it("跨版重开或未保存时新增意见，即使原坐标仍精确匹配也不建立映射", () => {
    expectAnchor(open(body + "（已改）", other), null, other);
    expectAnchor(open(body, editing), null);
  });

  it("句首加上 %% 使整行成为批注，立即撤掉装饰并拒绝跳转", () => {
    const state = open().update({ changes: { from: 5, insert: "%% " } }).state;
    expectAnchor(state, null);
  });

  it("前文插入后跟随原句位移，保存、切主题和刷新意见保留事务链", () => {
    const state = open().update({ changes: { from: 0, insert: "夜深了。\n" } }).state;
    expectAnchor(state, { from: 10, to: 14 });
    const hidden = sync(state, editing, []);
    expect(decorations(hidden)).toEqual([]);
    const moved = hidden.update({ changes: { from: 10, insert: "忽然，" } }).state;
    const refreshed = sync(moved, other, [{ ...anchor, span: { ...span }, text: "修改后的意见" }]);
    expectAnchor(refreshed, { from: 13, to: 17 }, other);
  });

  it("句内编辑失效，同 ID 更换基版或原句时重新校验身份", () => {
    const state = open().update({ changes: { from: 6, insert: "又" } }).state;
    expectAnchor(state, null);
    const next = { ...anchor, fileHashHex: "sha2", span: { ...span, to: 10, quote: "灯又灭了。" } };
    const refreshed = sync(state, other, [next]);
    expect(resolveChapterSpan(refreshed, next.span, other, { ...options, fileHashHex: "sha2" })).toEqual({ from: 5, to: 10 });
    expect(resolveChapterSpan(refreshed, span, other, options)).toBe(invalid);
  });

  it("无映射的来源核对保存版本，普通引文按邻文定位，意见还须核对坐标", () => {
    const state = EditorState.create({ doc: body, extensions: [critiqueAnchorField] });
    const material = { ...span, from: 0, to: 4 };
    expect(resolveChapterSpan(state, material, saved, { fileHashHex: "sha1" })).toEqual({ from: 5, to: 9 });
    expect(resolveChapterSpan(state, span, saved, options)).toEqual({ from: 5, to: 9 });
    expect(resolveChapterSpan(state, material, saved, options)).toBeNull();
    for (const version of [editing, other]) {
      expect(resolveChapterSpan(state, span, version, options)).toBe("正式稿已变化，无法确认原句位置。");
    }
  });

  it("同版精确坐标、无哈希旧锚点和普通选区回跳都不能命中缩进批注", () => {
    const doc = " \t%% 灯灭了。\n";
    expectAnchor(open(doc), null, saved);
    const state = sync(open(doc), saved, [{ ...anchor, fileHashHex: undefined }]);
    expect(decorations(state)).toEqual([]);
    expect(resolveChapterSpan(state, span, saved)).toBeNull();
    expect(resolveChapterSpan(state, span, saved, { fileHashHex: "sha1", exact: true })).toBeNull();
  });

  it("跨行选区和全文检索的独立跳转入口也排除批注", () => {
    const doc = "夜深了。\n%% 甲。灯灭了。\n天亮了。";
    const state = EditorState.create({ doc, extensions: [critiqueAnchorField] });
    const across = { from: 0, to: doc.length, quote: doc, prefix: "", suffix: "" };
    expect(resolveChapterSpan(state, across, saved)).toBeNull();
    expect(quoteRange(doc, {
      chapterId: "ch_1", chapterTitle: "夜", fileHashHex: "sha1", fromU16: 10, toU16: 14,
      quote: span.quote, prefix: "", suffix: "\n", needsContext: false,
    })).toBe("原句与私密批注重叠，无法跳转。");
  });
});

describe("P1-R4-01 裁剪邻文后的选区采纳", () => {
  const body = "%% 甲\n灯灭了。\n%% 乙";
  const span = { from: 5, to: 9, quote: "灯灭了。", prefix: "", suffix: "\n" };
  const repeated = { insert: "她重新点亮灯。风又吹来，灯灭了。", from: 21, to: 25 };
  const privateRepeat = { insert: "她重新点亮灯。\n%% 第二次灯灭了。", from: 23, to: 27 };

  function chapter(text: string) {
    const parsed = parseChapterMarkdown(Buffer.from(`---\nid: ch_1\norder: 1\ntitle: 封仓夜\n---\n${text}`));
    if (!parsed.valid) throw new Error(parsed.message);
    return { ...parsed, kind: "chapter" as const, checkoutToken: "none" };
  }

  const original = chapter(body);
  const target: OfficialTarget = { ...chapterTarget, fileHashHex: original.fileHashHex, checkoutToken: original.checkoutToken, span };

  function edited(insert: string) {
    const state = EditorState.create({ doc: body }).update({ changes: { from: span.to, insert } }).state;
    return chapter(state.doc.toString());
  }

  // 保存请求与当前磁盘稿一致，候选保留返修时的基线，避免被外层会话检查提前拦截。
  function attempt(disk: typeof original, from: number, to: number, options: {
    origin?: OfficialTarget; opinionId?: string; linkSpan?: ExactSpan | null; replacement?: string;
  } = {}) {
    const origin = options.origin ?? target;
    const replacement = options.replacement ?? "火熄了。";
    const task = makeTask({ intent: "revise", target: origin, opinionId: options.opinionId, instruction: "改写灯灭这句" });
    const ref = { id: "cand-1", version: 1 };
    const run = makeRun({ task, result: ref });
    const candidate: StudioCandidate = {
      ref, title: origin.title, target: origin, text: replacement, replacement,
      parents: [], decisions: [], runId: run.id, scene: {}, at: run.at,
    };
    const commit = vi.fn();
    const session = {
      repo: { mountId: "mount-1", list: () => ({}), read: () => disk },
      store: { current: { attempts: [] }, commit },
      storedTopic: () => ({ id: task.topicId, runs: [run] }),
      candidate: () => candidate,
    } as unknown as StudioSession;
    const intended = { ...target, fileHashHex: disk.fileHashHex, editSeq: 2,
      span: options.linkSpan === undefined ? exactSpan(disk.body, from, to) : options.linkSpan };
    const snapshot = chapter(disk.body.slice(0, from) + replacement + disk.body.slice(to));
    const params = {
      mountId: session.repo.mountId, chapterId: disk.id, saveId: "save-1", editSessionId: intended.editSessionId,
      editSeq: intended.editSeq + 1, expectedFileHash: disk.fileHashHex, expectedCheckoutToken: disk.checkoutToken,
      target: { rawText: snapshot.rawText, hasBom: snapshot.hasBom },
    };
    const adoption = { kind: "save", topicId: task.topicId, candidate: candidate.ref, target: intended };
    return { prepare: () => prepareAdoption(session, { method: "save", params, adoption }), commit, snapshot };
  }

  function expectRejected({ prepare, commit }: ReturnType<typeof attempt>) {
    expect(prepare).toThrow(expect.objectContaining({ code: "ADOPTION_NEEDS_REVIEW" }));
    expect(commit).not.toHaveBeenCalled();
  }

  for (const [label, opinionId] of [["选区返修", undefined], ["按意见返修", "op-1"]] as const) {
    it.each([repeated, privateRepeat])(`${label}跨版本不得改写重句 [$from, $to)`, ({ insert, from, to }) => {
      const disk = edited(insert);
      expect(disk.fileHashHex).not.toBe(target.fileHashHex);
      expect(disk.body.slice(span.from, span.to)).toBe(span.quote);
      expect(locateSpan(disk.body, span, false)).toEqual({ from, to });
      expect(resolveAdoptionSpan(disk.body, span, false)).toBeNull();
      expect(resolveAdoptionSpan(disk.body, span, true)).toBeNull();
      expectRejected(attempt(disk, from, to, { opinionId }));
    });
  }

  it("跨版本即使原坐标与邻文仍然匹配也要求重选", () => {
    const disk = chapter(body + "。");
    expect(locateSpan(disk.body, span, true)).toEqual({ from: 5, to: 9 });
    expect(resolveAdoptionSpan(disk.body, span, false)).toBeNull();
    expectRejected(attempt(disk, 5, 9));
  });

  it("同哈希伪造候选选区指向批注，省略采纳链接选区也不能写入", () => {
    const disk = edited(privateRepeat.insert);
    const forged = { ...span, from: 23, to: 27 };
    expect(locateSpan(disk.body, forged, true)).toEqual({ from: 23, to: 27 });
    expect(resolveAdoptionSpan(disk.body, forged, true)).toBeNull();
    const origin = { ...target, fileHashHex: disk.fileHashHex, span: forged };
    expectRejected(attempt(disk, 23, 27, { origin, linkSpan: null }));
  });

  it("候选与保存快照合法，单独伪造采纳链接选区指向批注也拒绝", () => {
    expectRejected(attempt(original, 5, 9, { linkSpan: exactSpan(body, 3, 4) }));
  });

  it("同版仅替换原句，保留前后两行私密批注", () => {
    expect(resolveAdoptionSpan(body, span, true)).toEqual({ from: 5, to: 9 });
    const { prepare, commit, snapshot } = attempt(original, 5, 9);
    expect(snapshot.body).toBe("%% 甲\n火熄了。\n%% 乙");
    expect(prepare()).toBe("save-1");
    expect(commit).toHaveBeenCalledWith(expect.objectContaining({
      attempts: [expect.objectContaining({ saveId: "save-1", targetHashHex: snapshot.fileHashHex })],
    }));
  });

  it.each([
    { text: "灯灭了。\n%% 红伞是暗号", from: 0, to: 5, replacement: "灯熄了。", expected: null },
    { text: "灯灭了。\n%% 红伞是暗号", from: 0, to: 5, replacement: "灯熄了。\n", expected: "灯熄了。\n%% 红伞是暗号" },
    { text: "%% 红伞是暗号\n灯灭了。", from: 9, to: 13, replacement: "灯火熄了。", expected: "%% 红伞是暗号\n灯火熄了。" },
    { text: "%% 红伞是暗号", from: 8, to: 8, replacement: "灯熄了。", expected: null },
    { text: "%% 红伞是暗号\n", from: 9, to: 9, replacement: "灯熄了。", expected: "%% 红伞是暗号\n灯熄了。" },
  ])("P0-04：局部采纳 [$from, $to) 替换为「$replacement」须保全相邻私密行", ({ text, from, to, replacement, expected }) => {
    expect(preservesPrivateNoteLines(text, { from, to }, replacement)).toBe(expected !== null);
    expect(rendererPreservesPrivateNoteLines(text, { from, to }, replacement)).toBe(expected !== null);
    const disk = chapter(text);
    const origin = { ...target, fileHashHex: disk.fileHashHex,
      ...(from === to ? { span: null, cursor: from } : { span: exactSpan(text, from, to) }) };
    const { prepare, commit, snapshot } = attempt(disk, from, to, { origin, replacement, linkSpan: origin.span });
    if (expected === null) {
      expect(prepare).toThrow(expect.objectContaining({ code: "ADOPTION_NEEDS_REVIEW",
        message: "替换结果破坏了相邻私密批注的行首边界，请调整选区或保留换行。" }));
      expect(commit).not.toHaveBeenCalled();
    } else {
      expect(prepare()).toBe("save-1");
      expect(snapshot.body).toBe(expected);
      expect(commit).toHaveBeenCalledOnce();
    }
  });
});

it.each([
  { replacement: "灯熄了。", expected: null },
  { replacement: "灯熄了。\n", expected: "灯熄了。\n%% 红伞是暗号" },
])("P1-02：候选稿局部返修 [0, 5) 为「$replacement」须保全相邻私密行", async ({ replacement, expected }) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "zhibi-candidate-revise-"));
  try {
    const book = path.join(dir, "book");
    writeChapters(book, []);
    const index: BookIndex = { async find() { throw new Error("无卡书不应查实体"); }, close() {}, refresh() {} };
    const profile: BoundProfile = { id: "mock", kind: "compatible", model: "local-test", baseUrl: "https://example.test",
      apiKey: "mock", contextWindow: 32_000, maxOutputTokens: 4_096 };
    const session = new StudioSession(mountV1Book(book), index, "book_studio", path.join(dir, "studio"), async () => profile, () => {});
    const topic = session.editTopic({ kind: "create", title: "返修灯灭这句" });
    const target = { ...appendFirstTarget, volumeId: "v_river", volumeTitle: "江岸" };
    const ref = { id: "cand-1", version: 1 };
    const draft = makeRun({ task: makeTask({ topicId: topic.id, target, profileId: profile.id }), result: ref });
    const parent: StudioCandidate = { ref, title: target.title, target, text: "灯灭了。\n%% 红伞是暗号",
      replacement: null, parents: [], decisions: [], runId: draft.id, scene: {}, at: draft.at };
    session.store.updateTopic({ ...topic, runs: [draft], candidates: [parent] });

    vi.mocked(stream).mockImplementationOnce(async function* (_request, _profile, _signal, options): AsyncGenerator<CloudEvent> {
      options?.beforeSend?.();
      yield { type: "delta", text: replacement };
      yield { type: "round", reason: "stop", calls: [], usage: null };
    });
    const task: StudioTaskInput = { intent: "revise", target, candidate: ref, span: exactSpan(parent.text, 0, 5),
      expectedRevision: topic.revision, instruction: "改写灯灭这句", profileId: profile.id, decisions: [] };
    const preview = await session.preview(topic.id, task);
    const { runId, start } = await session.prepareRun(topic.id, { ...task, reviewedMaterials: preview.materials.map((item) => item.key) });
    start();
    await vi.waitFor(() => expect(session.hasActiveRun).toBe(false));
    const saved = session.storedTopic(topic.id);
    const run = saved.runs.find((item) => item.id === runId);
    if (expected === null) {
      expect(run).toMatchObject({ state: "failed", result: null,
        message: "替换结果破坏了相邻私密批注的行首边界，请调整选区或保留换行。" });
      expect(saved.candidates).toEqual([parent]);
    } else {
      const child = { id: ref.id, version: 2 };
      expect(run).toMatchObject({ state: "completed", result: child });
      expect(saved.candidates).toMatchObject([parent, { ref: child, parents: [ref], text: expected }]);
    }
  } finally {
    vi.mocked(stream).mockReset();
    fs.rmSync(dir, { recursive: true });
  }
});

describe("StudioProgress 用量契约（区分未知 null 与合法 0）", () => {
  it("缺失用量（null/undefined）显式返回用量未知，绝不写成 0", () => {
    expect(hasKnownUsage(null)).toBe(false);
    expect(hasKnownUsage(undefined)).toBe(false);
    expect(formatUsageBrief(null)).toBe("用量未知");
    expect(formatUsageBrief(undefined)).toBe("用量未知");
    expect(formatUsageDetail(null)).toBe("用量未知");
    expect(formatUsageDetail(undefined)).toBe("用量未知");
  });

  it("真实全零 StudioUsage 保留合法 0，不误判为用量未知", () => {
    const zero: StudioUsage = {
      inputTokens: 0,
      outputTokens: 0,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      totalTokens: 0,
    };
    expect(hasKnownUsage(zero)).toBe(true);
    expect(formatUsageBrief(zero)).toBe("共 0 tokens");
    expect(formatUsageDetail(zero)).toBe("输入 0 · 输出 0 tokens");
  });

  it("使用模型上报的 totalTokens，不私自按 input+output 重算", () => {
    const reported: StudioUsage = {
      inputTokens: 1688,
      outputTokens: 17618,
      cacheReadTokens: 0,
      cacheWriteTokens: 1096,
      totalTokens: 20402,
    };
    expect(formatUsageBrief(reported)).toBe("共 20402 tokens");
    expect(formatUsageDetail(reported)).toBe("输入 1688 · 输出 17618 tokens");

    const zeroTotalWithInput: StudioUsage = {
      inputTokens: 12,
      outputTokens: 0,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      totalTokens: 0,
    };
    expect(formatUsageBrief(zeroTotalWithInput)).toBe("共 0 tokens");
  });
});

describe("StudioDesk 运行记录两行摘要与去重", () => {
  const profiles = [{ id: "openai-1", displayName: "OpenAI 1" }];
  const candidateA1: StudioCandidate = {
    ref: { id: "cand-a", version: 1 },
    title: "封仓夜",
    text: "正文",
    target: appendFirstTarget,
    parents: [],
    decisions: [],
    runId: "run-0",
    scene: {},
    replacement: null,
    at: 1,
  };
  const candidateA2: StudioCandidate = {
    ...candidateA1,
    ref: { id: "cand-a", version: 2 },
    parents: [candidateA1.ref],
    runId: "run-1",
    at: 2,
  };

  it("完整展示时间、动作、稿版/目标、状态、截断指令、档案名与用量，且不截断代理对", () => {
    const run = makeRun({
      task: makeTask({
        intent: "revise",
        target: chapterTarget,
        instruction: "把递回账册的动作放慢，体现惜才但别直白写心𠮷后面还有字。",
      }),
      result: candidateA2.ref,
      usage: { inputTokens: 537, outputTokens: 4996, cacheReadTokens: 0, cacheWriteTokens: 0, totalTokens: 5533 },
    });
    const summary = formatRunSummary(run, [candidateA1, candidateA2], profiles, () => "10:55");
    expect(summary.main).toBe("10:55 · 返修选区 · 稿版 A2《封仓夜》 · 已完成");
    expect(summary.sub).toBe("「把递回账册的动作放慢，体现惜才但别直白写心𠮷…」 · OpenAI 1 · 共 5533 tokens");
    expect(summary.usageDetail).toBe("输入 537 · 输出 4996 tokens");
    expect(summary.showFullInstruction).toBe(true);
  });

  it("按任务细分动作名称（大纲矩阵、试两种写法、另写一版、合写新稿、讨论并起草）", () => {
    const cases: ReadonlyArray<[Partial<StudioTask>, string]> = [
      [{ intent: "discuss", matrix: true }, "大纲矩阵"],
      [{ intent: "discuss", audition: true }, "试两种写法"],
      [{ intent: "draft", parents: [candidateA1.ref] }, "另写一版"],
      [{ intent: "draft", parents: [candidateA1.ref, candidateA2.ref] }, "合写新稿"],
      [{ intent: "discuss", allowDraft: true }, "讨论并起草"],
    ];
    for (const [override, label] of cases) {
      const summary = formatRunSummary(makeRun({ task: makeTask(override) }), [candidateA1, candidateA2], profiles, () => "09:30");
      expect(summary.main).toContain(`09:30 · ${label} · `);
    }
  });

  it("短单行指令不标记 showFullInstruction，避免折叠展开后重复展示同一句指令", () => {
    const run = makeRun({
      task: makeTask({ continuation: true, instruction: "继续", target: appendNextTarget }),
      usage: { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, totalTokens: 0 },
    });
    const summary = formatRunSummary(run, [], profiles, () => "11:02");
    expect(summary.main).toBe("11:02 · 续写新章 · 第一卷末 · 已完成");
    expect(summary.sub).toBe("「继续」 · OpenAI 1 · 共 0 tokens");
    expect(summary.usageDetail).toBe("输入 0 · 输出 0 tokens");
    expect(summary.showFullInstruction).toBe(false);
  });

  it("失败运行无用量时写用量未知、缺失档案不暴露原始 ID，多行短指令仍允许展开查看原文", () => {
    const run = makeRun({
      state: "failed",
      at: 0,
      task: makeTask({
        intent: "review",
        reviewMode: "continuity",
        target: chapterTarget,
        profileId: "deleted-profile",
        instruction: "核对时间线\n查秤砣去向",
      }),
      usage: null,
    });
    const summary = formatRunSummary(run, [], profiles);
    expect(summary.main).toBe("时间未知 · 连续性审校 · 《封仓夜》 · 未完成");
    expect(summary.sub).toBe("「核对时间线 查秤砣去向」 · 未知档案 · 用量未知");
    expect(summary.usageDetail).toBe("用量未知");
    expect(summary.showFullInstruction).toBe(true);
  });
});

describe("StudioDesk 单处报错抑制与诚实恢复卡", () => {
  const failedRun = makeRun({
    state: "failed",
    phase: "finished",
    message: "模型请求失败。请检查档案和连接，已保留输入和收到的内容。",
    usage: null,
    task: makeTask({ instruction: "写一段雪夜渡口。" }),
  });

  it("工作区恢复卡显示同条失败消息时抑制顶部重复红条", () => {
    const recoveryVisible = isRecoveryCardVisible({
      factOpen: false,
      sidePrompt: false,
      isNew: false,
      hasTopic: true,
      view: "stream",
      hasStream: false,
      latestRun: failedRun,
    });
    expect(recoveryVisible).toBe(true);
    expect(shouldSuppressTopError({
      error: failedRun.message,
      profilesCorrupt: false,
      recoveryVisible,
      latestRun: failedRun,
    })).toBe(true);
  });

  it("不同错误、档案损坏或恢复卡未展示时不抑制顶部报错", () => {
    expect(shouldSuppressTopError({
      error: "请先写下这次想说的话。",
      profilesCorrupt: false,
      recoveryVisible: true,
      latestRun: failedRun,
    })).toBe(false);
    expect(shouldSuppressTopError({
      error: failedRun.message,
      profilesCorrupt: true,
      recoveryVisible: true,
      latestRun: failedRun,
    })).toBe(false);
    expect(shouldSuppressTopError({
      error: failedRun.message,
      profilesCorrupt: false,
      recoveryVisible: false,
      latestRun: failedRun,
    })).toBe(false);
    expect(isRecoveryCardVisible({
      factOpen: false,
      sidePrompt: false,
      isNew: false,
      hasTopic: true,
      view: "reading",
      hasStream: false,
      latestRun: failedRun,
    })).toBe(false);
  });

  it("恢复卡按输入框内容切换「修改指令 / 带回指令」，按可核实原因提供行动，绝不虚构用量", () => {
    const sameInput = classifyRunRecovery(failedRun, "写一段雪夜渡口。");
    expect(sameInput.hasSameInstruction).toBe(true);
    expect(sameInput.retryLabel).toBe("修改指令");
    expect(sameInput.kind).toBe("network");
    expect(sameInput.showConfigureProfile).toBe(true);
    expect(sameInput.usageLabel).toBe("用量未知");

    const emptyInput = classifyRunRecovery(failedRun, "");
    expect(emptyInput.hasSameInstruction).toBe(false);
    expect(emptyInput.retryLabel).toBe("带回指令");

    const profileRun = makeRun({
      state: "failed",
      message: "所选模型档案已停用，当前不可投递，已保留输入。",
      usage: { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, totalTokens: 0 },
    });
    const profileView = classifyRunRecovery(profileRun, "");
    expect(profileView.kind).toBe("profile");
    expect(profileView.showConfigureProfile).toBe(true);
    expect(profileView.usageLabel).toBe("输入 0 · 输出 0 tokens");

    const timeoutView = classifyRunRecovery(makeRun({
      state: "failed",
      message: "等待模型响应超时。可保留现有内容后重新发送。",
    }), "");
    expect(timeoutView.kind).toBe("timeout");
    expect(timeoutView.showConfigureProfile).toBe(false);

    const lockView = classifyRunRecovery(makeRun({
      state: "failed",
      message: "草稿未保留指定的必留原句。",
    }), "");
    expect(lockView.kind).toBe("lock");
    expect(lockView.showCheckBrief).toBe(true);

    const cancelledView = classifyRunRecovery(makeRun({
      state: "cancelled",
      message: "已停止，未完成片段仍可查看。",
    }), "");
    expect(cancelledView.kind).toBe("cancelled");
    expect(cancelledView.phaseLabel).toBe("状态：已停止");
    expect(cancelledView.showConfigureProfile).toBe(false);
  });
});

describe("StudioNotes 方向卡状态分离与大纲矩阵定位", () => {
  it("彻底区分「已选用」与「编辑中 · 未切换决定」，不出现双高亮", () => {
    expect(directionCardState(true, false)).toEqual({
      selected: true,
      editing: false,
      active: true,
      badge: { kind: "selected", label: "已选用" },
    });
    expect(directionCardState(false, true)).toEqual({
      selected: false,
      editing: true,
      active: false,
      badge: { kind: "editing", label: "编辑中 · 未切换决定" },
    });
    expect(directionCardState(true, true)).toEqual({
      selected: true,
      editing: true,
      active: true,
      badge: { kind: "selected", label: "已选用" },
    });
    expect(directionCardState(false, false)).toEqual({
      selected: false,
      editing: false,
      active: false,
      badge: null,
    });
  });

  it("点大纲矩阵直达最新矩阵回复，普通讨论不强行跳转", () => {
    const m1 = makeMessage({ id: "m-matrix-1", outline: "第一版卷纲" });
    const m2 = makeMessage({ id: "m-trial", samples: [{ text: "样段A", technique: "短句" }, { text: "样段B", technique: "动作" }] });
    const m3 = makeMessage({ id: "m-matrix-2", outline: "修订后卷纲" });
    const m4 = makeMessage({ id: "m-polish-1", role: "author", text: "对白精修" });
    const m5 = makeMessage({ id: "m-polish-2", role: "assistant", text: "精修回复" });
    const messages = [m1, m2, m3, m4, m5];

    expect(latestMatrixMessage(messages)?.id).toBe("m-matrix-2");
    expect(resolveDiscussionScrollTarget({ messages, reference: "m-trial", jumpToMatrix: true })).toEqual({
      kind: "matrix",
      messageId: "m-matrix-2",
    });
    expect(resolveDiscussionScrollTarget({ messages, reference: undefined, jumpToMatrix: false })).toEqual({
      kind: "bottom",
    });
    expect(resolveDiscussionScrollTarget({ messages, reference: "m-trial", jumpToMatrix: false })).toEqual({
      kind: "message",
      messageId: "m-trial",
      preferDirections: false,
    });
    expect(latestMatrixMessage([m4, m5])).toBeUndefined();
    expect(resolveDiscussionScrollTarget({ messages: [m4, m5], jumpToMatrix: true })).toEqual({
      kind: "bottom",
    });

    // 带走向卡（无专业透镜）的回复定位到消息顶部，避免滚过 01/02 卡片；带专业透镜时仍直跳方向卡区
    const mOptions = makeMessage({
      id: "m-opts",
      text: "先给三条截然不同的开局。",
      options: [{ id: "o1", title: "雨夜来客", consequence: "当场卷入", scenes: ["敲门"] }],
    });
    expect(resolveDiscussionScrollTarget({ messages: [m4, mOptions], jumpToMatrix: false })).toEqual({
      kind: "message",
      messageId: "m-opts",
      preferDirections: false,
    });
    const mExpertise = makeMessage({
      id: "m-exp",
      text: "科技推演结果。",
      expertise: { rules: ["光速上限"], insights: [] },
      options: [{ id: "o2", title: "信号延迟", consequence: "错判敌情", scenes: ["电台"] }],
    });
    expect(resolveDiscussionScrollTarget({ messages: [m4, mExpertise], jumpToMatrix: false })).toEqual({
      kind: "message",
      messageId: "m-exp",
      preferDirections: true,
    });
  });

  it("大纲矩阵导航覆盖顶栏与左栏全分支，首点定位、同主题重排、新开主题均不清空未发输入", () => {
    // 1. 尚无矩阵：顶栏从写稿/读稿切入矩阵模式；在普通讨论无焦点任务时自由开关；有焦点任务时退出焦点并进矩阵
    expect(resolveMatrixNavigation({
      entry: "toolbar",
      visible: true,
      view: "reading",
      entrance: "draft",
      matrix: false,
      hasExistingMatrix: false,
      hasTaskFocus: false,
    })).toEqual({ kind: "enter-matrix", ensureScope: true, clearInstruction: false });

    expect(resolveMatrixNavigation({
      entry: "toolbar",
      visible: true,
      view: "discussion",
      entrance: "discuss",
      matrix: false,
      hasExistingMatrix: false,
      hasTaskFocus: false,
    })).toEqual({ kind: "toggle-matrix", nextMatrix: true, ensureScope: true, clearInstruction: false });

    expect(resolveMatrixNavigation({
      entry: "toolbar",
      visible: true,
      view: "discussion",
      entrance: "discuss",
      matrix: true,
      hasExistingMatrix: false,
      hasTaskFocus: false,
    })).toEqual({ kind: "toggle-matrix", nextMatrix: false, ensureScope: false, clearInstruction: false });

    expect(resolveMatrixNavigation({
      entry: "toolbar",
      visible: true,
      view: "discussion",
      entrance: "discuss",
      matrix: false,
      hasExistingMatrix: false,
      hasTaskFocus: true,
    })).toEqual({ kind: "enter-matrix", ensureScope: true, clearInstruction: false });

    // 2. 尚无矩阵：左栏新开矩阵主题并保留未发输入
    expect(resolveMatrixNavigation({
      entry: "sidebar",
      visible: false,
      view: "reading",
      entrance: "draft",
      matrix: false,
      hasExistingMatrix: false,
      hasTaskFocus: false,
    })).toEqual({ kind: "new-matrix-topic", resetInstruction: false });

    // 3. 已有矩阵且不在讨论视图（读候选、流式、工作台关闭、伴写或事实表单）：两类入口均先定位不清空输入
    for (const entry of ["toolbar", "sidebar"] as const) {
      expect(resolveMatrixNavigation({
        entry,
        visible: true,
        view: "reading",
        entrance: "draft",
        matrix: false,
        hasExistingMatrix: true,
        hasTaskFocus: false,
      })).toEqual({ kind: "jump-existing", clearInstruction: false });

      expect(resolveMatrixNavigation({
        entry,
        visible: true,
        view: "stream",
        entrance: "discuss",
        matrix: false,
        hasExistingMatrix: true,
        hasTaskFocus: false,
      })).toEqual({ kind: "jump-existing", clearInstruction: false });

      expect(resolveMatrixNavigation({
        entry,
        visible: false,
        view: "discussion",
        entrance: "discuss",
        matrix: false,
        hasExistingMatrix: true,
        hasTaskFocus: false,
      })).toEqual({ kind: "jump-existing", clearInstruction: false });

      expect(resolveMatrixNavigation({
        entry,
        visible: true,
        view: "discussion",
        entrance: "discuss",
        matrix: false,
        hasExistingMatrix: true,
        hasTaskFocus: false,
        side: true,
      })).toEqual({ kind: "jump-existing", clearInstruction: false });

      expect(resolveMatrixNavigation({
        entry,
        visible: true,
        view: "discussion",
        entrance: "discuss",
        matrix: false,
        hasExistingMatrix: true,
        hasTaskFocus: false,
        factOpen: true,
      })).toEqual({ kind: "jump-existing", clearInstruction: false });
    }

    // 4. 已有矩阵且已在讨论视图：顶栏允许切换 matrix 在同主题重排，不清空输入
    expect(resolveMatrixNavigation({
      entry: "toolbar",
      visible: true,
      view: "discussion",
      entrance: "discuss",
      matrix: false,
      hasExistingMatrix: true,
      hasTaskFocus: false,
    })).toEqual({ kind: "toggle-matrix", nextMatrix: true, ensureScope: true, clearInstruction: false });

    expect(resolveMatrixNavigation({
      entry: "toolbar",
      visible: true,
      view: "discussion",
      entrance: "discuss",
      matrix: true,
      hasExistingMatrix: true,
      hasTaskFocus: false,
    })).toEqual({ kind: "toggle-matrix", nextMatrix: false, ensureScope: false, clearInstruction: false });

    expect(resolveMatrixNavigation({
      entry: "toolbar",
      visible: true,
      view: "discussion",
      entrance: "discuss",
      matrix: false,
      hasExistingMatrix: true,
      hasTaskFocus: true,
    })).toEqual({ kind: "enter-matrix", ensureScope: true, clearInstruction: false });

    // 5. 已有矩阵且工作台已可见并在讨论视图：左栏新开矩阵主题并保留未发输入
    expect(resolveMatrixNavigation({
      entry: "sidebar",
      visible: true,
      view: "discussion",
      entrance: "discuss",
      matrix: false,
      hasExistingMatrix: true,
      hasTaskFocus: false,
    })).toEqual({ kind: "new-matrix-topic", resetInstruction: false });
  });
});

describe("StudioNotes 续章预览置顶接续句与分组", () => {
  const m1 = makeMaterial("k1", 10, "较早的句子。");
  const m2 = makeMaterial("k2", 40, "中间的动作。");
  const m3 = makeMaterial("k3", 80, "最新手改章尾。");
  const tail = handoffQuotes([m1, m2, m3]);

  it("默认置顶最新章尾句，其余较早原句保持倒序分组", () => {
    const result = partitionHandoffTail(tail, []);
    expect(result.lead?.key).toBe("k3");
    expect(result.explicitPickup).toBe(false);
    expect(result.earlier.map((item) => item.key)).toEqual(["k2", "k1"]);
  });

  it("显式选定起点时高亮该句；取消带入顶句时自动顺延下一句且保留可恢复项", () => {
    const picked = partitionHandoffTail(tail, [], "k2");
    expect(picked.lead?.key).toBe("k2");
    expect(picked.explicitPickup).toBe(true);
    expect(picked.earlier.map((item) => item.key)).toEqual(["k3", "k1"]);

    const omittedLead = partitionHandoffTail(tail, ["k3"]);
    expect(omittedLead.lead?.key).toBe("k2");
    expect(omittedLead.explicitPickup).toBe(false);
    expect(omittedLead.earlier.map((item) => item.key)).toEqual(["k3", "k1"]);

    const omittedAll = partitionHandoffTail(tail, ["k1", "k2", "k3"], "k3");
    expect(omittedAll.lead).toBeNull();
    expect(omittedAll.explicitPickup).toBe(false);
    expect(omittedAll.earlier.map((item) => item.key)).toEqual(["k3", "k2", "k1"]);
  });
});

describe("Companion 与 StudioDesk 诚实区分本章目标与实际带入正文", () => {
  const chapterQuote1: StudioMaterial = makeMaterial("c1", 10, "周砚秋提灯去了秤房后头。");
  const chapterQuote2: StudioMaterial = makeMaterial("c2", 50, "铅封留在桌上。");
  const otherChapterQuote: StudioMaterial = {
    key: "prev-1",
    label: "《序章》原文",
    text: "去岁腊月封了河。",
    source: { chapter: "ch_0", fileHashHex: "h0", quote: "去岁腊月封了河。", prefix: "", suffix: "" },
    sourceOffset: 0,
    removable: true,
  };
  const decisionMaterial: StudioMaterial = {
    key: "decision:d1:1",
    label: "创作方向",
    text: "暗渠顶罪",
    source: null,
    removable: true,
  };

  it("CompanionHeader 按本章原句与其他参考分别统计，有前章/决定但无本章原句时绝不误报已带入本章", () => {
    expect(companionMaterialStatus({ snapshot: chapterTarget, changed: false, previewMaterials: null }))
      .toBe("发送前可预览本章带入原句");
    expect(companionMaterialStatus({ snapshot: chapterTarget, changed: false, previewMaterials: [] }))
      .toBe("未带入本章原句 · 仅按指令讨论");
    expect(companionMaterialStatus({ snapshot: chapterTarget, changed: false, previewMaterials: [chapterQuote1, chapterQuote2] }))
      .toBe("已带入本章 2 句");
    expect(companionMaterialStatus({
      snapshot: chapterTarget,
      changed: false,
      previewMaterials: [chapterQuote1, otherChapterQuote, decisionMaterial],
    })).toBe("已带入本章 1 句 · 其他参考 2 项");
    // 反例：只有前章原句与创作方向、本章原句为 0（或本章原句已被作者取消带入）
    expect(companionMaterialStatus({
      snapshot: chapterTarget,
      changed: false,
      previewMaterials: [otherChapterQuote, decisionMaterial],
    })).toBe("未带入本章原句 · 其他参考 2 项");
    expect(companionMaterialStatus({
      snapshot: chapterTarget,
      changed: false,
      previewMaterials: [chapterQuote1, decisionMaterial],
      omitted: ["c1"],
    })).toBe("未带入本章原句 · 其他参考 1 项");
    expect(companionMaterialStatus({ snapshot: chapterTarget, changed: false, previewMaterials: [chapterQuote1] }))
      .not.toContain("正文已变");

    const spanTarget: OfficialTarget = {
      ...chapterTarget,
      span: { from: 0, to: 5, quote: "阿澄𠮷抿嘴", prefix: "", suffix: "" },
    };
    const spanObject: StudioMaterial = {
      key: "object|1",
      label: "本次讨论的选区",
      text: "阿澄𠮷抿嘴",
      source: { chapter: "ch_1", fileHashHex: "h1", quote: "阿澄𠮷抿嘴", prefix: "", suffix: "" },
      sourceOffset: 0,
      removable: false,
    };
    expect(companionMaterialStatus({ snapshot: spanTarget, changed: false, previewMaterials: null }))
      .toBe("围绕已选 5 字 · 可预览参考");
    expect(companionMaterialStatus({ snapshot: spanTarget, changed: false, previewMaterials: [spanObject] }))
      .toBe("围绕已选 5 字 · 未带入其他参考");
    expect(companionMaterialStatus({ snapshot: spanTarget, changed: false, previewMaterials: [spanObject, otherChapterQuote] }))
      .toBe("围绕已选 5 字 · 其他参考 1 项");
    expect(companionMaterialStatus({ snapshot: spanTarget, changed: false, previewMaterials: [spanObject, chapterQuote1] }))
      .toBe("围绕已选 5 字 · 本章参考 1 句");
    expect(companionMaterialStatus({ snapshot: spanTarget, changed: false, previewMaterials: [spanObject, chapterQuote1, decisionMaterial] }))
      .toBe("围绕已选 5 字 · 本章 1 句 · 其他 1 项");
    expect(companionMaterialStatus({ snapshot: spanTarget, changed: true, previewMaterials: [spanObject] }))
      .toBe("请先更新本次范围再预览");
  });

  it("伴写整章审稿区分不可移除的整章任务对象与本章摘句，并按动作与阻断区分空预览提示", () => {
    const wholeChapterTargetObject: StudioMaterial = {
      key: "target-text|abc",
      label: "《封仓夜》原文",
      text: "周砚秋提灯去了秤房后头。铅封留在桌上。",
      source: { chapter: "ch_1", fileHashHex: "h1", quote: "周砚秋提灯去了秤房后头。铅封留在桌上。", prefix: "", suffix: "" },
      sourceOffset: 0,
      removable: false,
    };

    expect(countCompanionMaterials(chapterTarget, [wholeChapterTargetObject])).toEqual({
      chapterQuotes: 0,
      otherMaterials: 0,
      hasChapterTarget: true,
    });
    expect(countCompanionMaterials(chapterTarget, [wholeChapterTargetObject, chapterQuote1, otherChapterQuote, decisionMaterial])).toEqual({
      chapterQuotes: 1,
      otherMaterials: 2,
      hasChapterTarget: true,
    });
    expect(countCompanionMaterials(chapterTarget, [chapterQuote1, chapterQuote2])).toEqual({
      chapterQuotes: 2,
      otherMaterials: 0,
      hasChapterTarget: false,
    });
    expect(countCompanionMaterials(chapterTarget, [otherChapterQuote, decisionMaterial])).toEqual({
      chapterQuotes: 0,
      otherMaterials: 2,
      hasChapterTarget: false,
    });

    // 整章审稿带入 target-text：明确提示“已带入本章全文”，绝不误报“已带入本章 1 句”
    const wholeReviewStatus = companionMaterialStatus({
      snapshot: chapterTarget,
      changed: false,
      action: "review",
      previewMaterials: [wholeChapterTargetObject],
    });
    expect(wholeReviewStatus).toBe("已带入本章全文");
    expect(wholeReviewStatus).not.toContain("1 句");

    expect(companionMaterialStatus({
      snapshot: chapterTarget,
      changed: false,
      action: "review",
      previewMaterials: [wholeChapterTargetObject, otherChapterQuote, decisionMaterial],
    })).toBe("已带入本章全文 · 其他参考 2 项");

    expect(companionMaterialStatus({
      snapshot: chapterTarget,
      changed: false,
      action: "review",
      previewMaterials: [wholeChapterTargetObject, chapterQuote1],
    })).toBe("已带入本章全文 · 本章参考 1 句");

    expect(companionMaterialStatus({
      snapshot: chapterTarget,
      changed: false,
      action: "review",
      previewMaterials: [wholeChapterTargetObject, chapterQuote1, otherChapterQuote],
    })).toBe("已带入本章全文 · 本章参考 1 句 · 其他参考 1 项");

    // 整章三项皆空时：优先提示阻断，其次按 review / discuss 区分
    expect(companionMaterialStatus({
      snapshot: chapterTarget,
      changed: false,
      action: "review",
      previewBlocked: true,
      previewMaterials: [],
    })).toBe("取材待核对 · 请先调整");
    expect(companionMaterialStatus({
      snapshot: chapterTarget,
      changed: false,
      action: "discuss",
      previewBlocked: true,
      previewMaterials: [],
    })).toBe("取材待核对 · 请先调整");
    expect(companionMaterialStatus({
      snapshot: chapterTarget,
      changed: false,
      action: "review",
      previewBlocked: false,
      previewMaterials: [],
    })).toBe("未带入本章正文 · 请先核对范围");
    expect(companionMaterialStatus({
      snapshot: chapterTarget,
      changed: false,
      action: "discuss",
      previewBlocked: false,
      previewMaterials: [],
    })).toBe("未带入本章原句 · 仅按指令讨论");

    // 选区模式维持原逻辑：排除选区任务对象本身，hasChapterTarget 为 false
    const spanTarget: OfficialTarget = {
      ...chapterTarget,
      span: { from: 0, to: 4, quote: "铅封留在", prefix: "", suffix: "" },
    };
    const spanObject: StudioMaterial = {
      key: "target-text|span",
      label: "本次讨论的选区",
      text: "铅封留在",
      source: { chapter: "ch_1", fileHashHex: "h1", quote: "铅封留在", prefix: "", suffix: "" },
      sourceOffset: 0,
      removable: false,
    };
    expect(countCompanionMaterials(spanTarget, [spanObject])).toEqual({
      chapterQuotes: 0,
      otherMaterials: 0,
      hasChapterTarget: false,
    });
  });

  it("预览材料为 0 项时按目标区分原因与可行动入口", () => {
    const emptyPreviewData: StudioPreview = { materials: [], notices: [], blocked: false };
    const chapterDiscuss: StudioTaskInput = makeTask({ intent: "discuss", target: chapterTarget });

    const noNotices = describeEmptyPreview(chapterDiscuss, emptyPreviewData, 0, true);
    expect(noNotices.title).toContain("未带入《封仓夜》的正文原句");
    expect(noNotices.detail).not.toContain("已读全章");
    expect(noNotices.canReturnToSelect).toBe(true);

    const withNotices = describeEmptyPreview(chapterDiscuss, { ...emptyPreviewData, notices: ["缺少可见性依据"] }, 0, true);
    expect(withNotices.detail).toContain("可见性或保密边界");
    expect(withNotices.canReturnToSelect).toBe(true);

    const allOmitted = describeEmptyPreview(chapterDiscuss, emptyPreviewData, 2, true);
    expect(allOmitted.title).toContain("已全部取消带入");
    expect(allOmitted.canReturnToSelect).toBe(false);

    const firstChapter = describeEmptyPreview(makeTask({ target: appendFirstTarget }), emptyPreviewData, 0, false);
    expect(firstChapter.title).toContain("首章起草");
    expect(firstChapter.canReturnToSelect).toBe(false);

    const unscoped = describeEmptyPreview(makeTask({ intent: "discuss", target: null }), emptyPreviewData, 0, true);
    expect(unscoped.title).toContain("未限定章节");
    expect(unscoped.canReturnToSelect).toBe(true);
  });
});

describe("BookShelf 无目录新建主按钮文案契约", () => {
  it("未填写目录时显示「选择新书目录」，填写路径后切换为「新建一本书」", () => {
    expect(createNewButtonLabel("")).toBe("选择新书目录");
    expect(createNewButtonLabel("   \t  ")).toBe("选择新书目录");
    expect(createNewButtonLabel("/tmp/books/new-novel")).toBe("新建一本书");
    expect(createNewButtonLabel("  C:\\novels\\渡口  ")).toBe("新建一本书");
  });
});

describe("走向卡一键直写、逐段原位对比与 0 Token 伏笔节奏雷达", () => {
  it("讨论走向卡同时渲染「就按这个写」与原有展开调序按钮", () => {
    const html = renderToStaticMarkup(createElement(StudioDiscussion, {
      target: "第一卷末",
      destination: null,
      decisions: [],
      onRead: () => {},
      onPick: () => {},
      reference: undefined,
      busy: false,
      onReference: () => {},
      onDirection: async () => true,
      onInstantWrite: () => {},
      onWrite: () => {},
      onWriteSample: () => {},
      topic: {
        id: "t1",
        title: "走向讨论",
        revision: 1,
        chapterIds: [],
        updatedAt: 1,
        messages: [
          makeMessage({
            id: "m1",
            options: [{ id: "opt-1", title: "暗渡陈仓", consequence: "借雾夜过江", scenes: ["码头碰头", "偷换货单"] }],
          }),
        ],
        decisions: [],
        selectedDecisions: [],
        candidates: [],
        opinions: [],
        runs: [],
        adoptions: [],
      },
    }));
    expect(html).toContain('data-testid="studio-direction-instant-write"');
    expect(html).toContain("就按这个写");
    expect(html).toContain('data-testid="studio-direction"');
    expect(html).toContain("选择此方向");
  });

  it("审阅现有章节候选稿时提供「逐段原位对比」入口", () => {
    const candidate: StudioCandidate = {
      ref: { id: "cand-1", version: 1 },
      title: "封仓夜",
      target: chapterTarget,
      text: "新一段正文。",
      replacement: null,
      parents: [],
      decisions: [],
      runId: "run-1",
      scene: {},
      at: 1,
    };
    const html = renderToStaticMarkup(createElement(StudioManuscript, {
      candidate,
      materials: [],
      versions: [candidate],
      compare: null,
      compareOptions: [candidate],
      chapterId: chapterTarget.chapterId,
      positions: new Map(),
      jump: null,
      edit: null,
      busy: false,
      onLocateIssue: () => {},
      onPolishIssue: () => {},
      onPick: () => {},
      onAssignCompare: () => {},
      onCompare: () => {},
      onMerge: () => {},
      onSwap: () => {},
      onContinueRevision: () => {},
      onDiscard: () => {},
      onEdit: () => {},
      onChange: () => {},
      onSave: () => {},
      onVariant: () => {},
      onReview: () => {},
      onRevise: () => {},
      onOpenHunkDiff: () => {},
      onReadChapter: () => {},
      onAdopt: () => {},
    }));
    expect(html).toContain('data-testid="studio-open-hunk-diff"');
    expect(html).toContain("逐段原位对比");
  });

  it("伏笔与节奏雷达纯本机计算冷置超 10 章伏笔、人物缺席与对白占比，绝不暴露私有备注与 %% 行", () => {
    const chapters = Array.from({ length: 12 }, (_, idx) => ({
      id: `c${idx + 1}`,
      volumeId: "v1",
      volumeTitle: "第一卷",
      volumeIndex: 0,
      order: idx + 1,
      title: `第${idx + 1}章`,
      relPath: `manuscript/v1/c${idx + 1}.md`,
      pov: null,
      styleId: null,
      hasOrderConflict: false,
      orderConflictPaths: [],
    }));
    const SECRET_NOTE = "绝密幕后真相绝对不能展示";
    const listing = {
      mountId: "m1",
      bookDir: "/virtual/book",
      book: {
        id: "b1",
        title: "长篇测试",
        formatVersion: 1 as const,
        volumes: [{ id: "v1", title: "第一卷", index: 0 }],
        foreshadows: [
          { id: "fs1", note: SECRET_NOTE, plantedAt: { chapter: "c1", edge: "start" as const } },
          { id: "fs2", note: "已回收备注", plantedAt: { chapter: "c2", edge: "start" as const }, resolvedAt: { chapter: "c3", edge: "end" as const } },
        ],
      },
      chapters,
      entities: [
        { id: "e_lin", relPath: "codex/e_lin.yaml", kind: "character", name: "林知远", aliases: [], factCount: 0 },
        { id: "e_shen", relPath: "codex/e_shen.yaml", kind: "character", name: "沈秋", aliases: [], factCount: 0 },
      ],
      styles: { present: false, healthy: true, profiles: [] },
      diagnostics: [],
      pausedChapterIds: [],
      pausedEntityIds: [],
    };
    const bodies = new Map<string, string>();
    for (const ch of chapters) {
      bodies.set(
        ch.id,
        ch.id === "c1"
          ? "林知远推开门。\n“你来了。”沈秋说。\n%% 私密批注含沈秋"
          : ch.id === "c12"
            ? "林知远独坐窗前。\n%% 沈秋躲在暗处"
            : "夜雨落满渡口。",
      );
    }
    const radar = computeBookRadar(listing, bodies);
    expect(radar.openForeshadows).toHaveLength(1);
    expect(radar.openForeshadows[0]).toMatchObject({ id: "fs1", chaptersElapsed: 11, overdue: true });
    expect(radar.overdueForeshadowCount).toBe(1);
    const shen = radar.characterAbsences.find((item) => item.entityId === "e_shen");
    const lin = radar.characterAbsences.find((item) => item.entityId === "e_lin");
    expect(shen).toMatchObject({ absentChapters: 11, warning: true });
    expect(lin).toMatchObject({ absentChapters: 0, warning: false });
    expect(radar.chapterRhythms[0]!.dialogueChars).toBeGreaterThan(0);

    const html = renderToStaticMarkup(createElement(StudioImpactDialogBody, {
      listing,
      state: { ...createImpactModalState("m1\0b1"), open: true, activeTab: "radar", radar },
      onClose: () => {},
      onTabChange: () => {},
      onChoiceChange: () => {},
      onTermChange: () => {},
      onProposalChange: () => {},
      onSubmit: () => {},
      onPickQuick: () => {},
      onToggleThreadNote: () => {},
      onOpenRow: () => {},
    }));
    expect(html).toContain('data-testid="impact-tab-radar"');
    expect(html).toContain('data-testid="impact-radar-panel"');
    expect(html).toContain('data-testid="radar-overdue-count"');
    expect(html).not.toContain(SECRET_NOTE);
  });
});

describe("Wave 2：craftMode 任务组装、默认白话指令与 IPC 边界对齐", () => {
  const validHash = "a".repeat(64);
  const appendFirst: WritingTarget = {
    kind: "append",
    volumeId: "v1",
    volumeTitle: "第一卷",
    title: "第1章",
    previous: null,
  };
  const appendNext: WritingTarget = {
    kind: "append",
    volumeId: "v1",
    volumeTitle: "第一卷",
    title: "第2章",
    previous: { chapterId: "ch_1", title: "封仓夜", fileHashHex: validHash, checkoutToken: "t1" },
  };
  const reviseSpan = exactSpan("他吹灭油灯，躺在床上沉沉睡去。", 0, 15);
  const reviseChapterTarget: OfficialTarget = {
    ...chapterTarget,
    fileHashHex: validHash,
    span: reviseSpan,
  };

  const baseAssembly = {
    topic: null,
    target: appendNext,
    profileId: "openai-1",
    profileVersion: 1,
    audition: false,
    continuing: false,
    allowDraft: false,
    matrix: false,
    restricted: false,
    polish: undefined,
    useCurrent: false,
    changedDirection: false,
    decisions: [],
    taskFocus: null,
    reply: undefined,
    optionReply: undefined,
    canUseLenses: false,
    lensChoice: undefined,
    sources: [],
    scene: {},
  } as const;

  it("5 种 craftMode 均提供免打字白话默认指令（用户手写非空时优先），且讨论默认指令满足受限视角开放框架校验", () => {
    for (const craftMode of ["story_ignite", "proactive_next", "plot_reversal", "chapter_hook"] as const) {
      const text = resolveStudioInstruction({
        instruction: "",
        intent: "discuss",
        audition: false,
        continuing: false,
        polish: undefined,
        craftMode,
        hasBriefOrDecisions: false,
        taskFocus: null,
      });
      expect(text.trim().length).toBeGreaterThan(6);
      expect(visibleCondition(text)).toBe(true);
      expect(isOpenTaskFrameDirective(text)).toBe(true);
    }

    const openingText = resolveStudioInstruction({
      instruction: "",
      intent: "revise",
      audition: false,
      continuing: false,
      polish: undefined,
      craftMode: "opening_grab",
      hasBriefOrDecisions: false,
      taskFocus: null,
    });
    expect(openingText).toContain("开篇抓手");
    expect(visibleCondition(openingText)).toBe(true);

    const typedHookText = resolveStudioInstruction({
      instruction: "",
      intent: "revise",
      audition: false,
      continuing: false,
      polish: undefined,
      craftMode: "chapter_hook",
      hookArchetype: "imminent_crisis",
      hasBriefOrDecisions: false,
      taskFocus: null,
    });
    expect(typedHookText).toContain("危机降临");
    expect(visibleCondition(typedHookText)).toBe(true);

    // 用户手写非空指令始终优先
    expect(
      resolveStudioInstruction({
        instruction: "主角半夜收到一封没有邮戳的退票单",
        intent: "discuss",
        audition: false,
        continuing: false,
        polish: undefined,
        craftMode: "story_ignite",
        hasBriefOrDecisions: false,
        taskFocus: null,
      }),
    ).toBe("主角半夜收到一封没有邮戳的退票单");
  });

  it("assembleStudioTask 精确透传合法 craftMode/hookArchetype，自动剥离跨意图非法组合并通过 studioCommand 校验", () => {
    const igniteTask = assembleStudioTask({
      ...baseAssembly,
      target: appendFirst,
      intent: "discuss",
      instruction: "帮我构思三个抓人的第一章开局方案。",
      craftMode: "story_ignite",
      hookArchetype: "imminent_crisis",
    });
    expect(igniteTask.craftMode).toBe("story_ignite");
    // hookArchetype 仅允许在 chapter_hook 下透传
    expect(igniteTask.hookArchetype).toBeUndefined();
    expect(() => studioCommand("run", { topicId: "t1", task: igniteTask })).not.toThrow();

    // 从 continuing 切入 proactive_next / plot_reversal 讨论时自动剥离 continuation 与 pickup，防止 IPC 拒收
    const proactiveFromContinuing = assembleStudioTask({
      ...baseAssembly,
      intent: "discuss",
      continuing: true,
      pickup: `source:${validHash}`,
      instruction: "帮我设计三个贴合前文期待的下一步剧情抓手。",
      craftMode: "proactive_next",
    });
    expect(proactiveFromContinuing.craftMode).toBe("proactive_next");
    expect(proactiveFromContinuing.continuation).toBeUndefined();
    expect(proactiveFromContinuing.pickup).toBeUndefined();
    expect(() => studioCommand("run", { topicId: "t1", task: proactiveFromContinuing })).not.toThrow();

    // chapter_hook 选区返修携带 hookArchetype
    const hookRevise = assembleStudioTask({
      ...baseAssembly,
      intent: "revise",
      target: reviseChapterTarget,
      instruction: "改写章末收尾",
      taskFocus: { span: reviseSpan, craftMode: "chapter_hook", hookArchetype: "cognitive_reversal" },
    });
    expect(hookRevise.craftMode).toBe("chapter_hook");
    expect(hookRevise.hookArchetype).toBe("cognitive_reversal");
    expect(() => studioCommand("run", { topicId: "t1", task: hookRevise })).not.toThrow();

    // 非法组合（如 draft + story_ignite、无选区 + opening_grab、unstuck + craftMode）自动收敛剔除
    expect(
      assembleStudioTask({
        ...baseAssembly,
        intent: "draft",
        instruction: "写整章",
        craftMode: "story_ignite",
      }).craftMode,
    ).toBeUndefined();
    expect(
      assembleStudioTask({
        ...baseAssembly,
        intent: "revise",
        target: { ...reviseChapterTarget, span: null },
        instruction: "强化开篇",
        craftMode: "opening_grab",
      }).craftMode,
    ).toBeUndefined();
    expect(
      assembleStudioTask({
        ...baseAssembly,
        intent: "discuss",
        unstuck: true,
        instruction: "反套路",
        craftMode: "proactive_next",
      }).craftMode,
    ).toBeUndefined();
  });

  it("craftMode 特殊请求不覆写主实时预览摘要，且运行摘要显示白话动作名", async () => {
    const seq = { current: 0 };
    const data: StudioPreview = { materials: [], notices: [], blocked: false };
    let synced = true;
    await requestManualPreview(
      seq,
      { preview: async () => data },
      null,
      { task: makeTask({ intent: "discuss", craftMode: "proactive_next" }), syncLivePreview: true },
      (res) => {
        synced = res.syncLivePreview;
      },
    );
    expect(synced).toBe(false);

    const summary = formatRunSummary(
      makeRun({ task: makeTask({ intent: "discuss", craftMode: "story_ignite" }) }),
      [],
      [{ id: "openai-1", displayName: "OpenAI 1" }],
      () => "12:00",
    );
    expect(summary.main).toContain("开篇三选一");
  });
});

describe("Wave 2：StudioManuscript RetentionPulseBar、强钩子微徽标与去黑话渲染契约", () => {
  function renderManuscript(
    candidateOverrides: Partial<StudioCandidate>,
    propOverrides: Partial<Parameters<typeof StudioManuscript>[0]> = {},
  ) {
    const cand: StudioCandidate = {
      ref: { id: "cand-1", version: 1 },
      title: "封仓夜",
      target: chapterTarget,
      text: "“票在桌上，自己验。”他把钥匙推过去。\n\n话音未落，门外忽然传来撬锁的脆响！",
      replacement: null,
      parents: [],
      decisions: [],
      runId: "run-1",
      scene: {},
      at: 1,
      ...candidateOverrides,
    };
    return renderToStaticMarkup(
      createElement(StudioManuscript, {
        candidate: cand,
        materials: [],
        versions: [cand],
        compare: null,
        compareOptions: [cand],
        chapterId: chapterTarget.chapterId,
        positions: new Map(),
        jump: null,
        edit: null,
        busy: false,
        onLocateIssue: () => {},
        onPolishIssue: () => {},
        onPick: () => {},
        onAssignCompare: () => {},
        onCompare: () => {},
        onMerge: () => {},
        onSwap: () => {},
        onContinueRevision: () => {},
        onDiscard: () => {},
        onEdit: () => {},
        onChange: () => {},
        onSave: () => {},
        onVariant: () => {},
        onReview: () => {},
        onRevise: () => {},
        onOpenHunkDiff: () => {},
        onReadChapter: () => {},
        onAdopt: () => {},
        ...propOverrides,
      }),
    );
  }

  it("强钩子整章候选稿仅在稿头静默显示微徽标，不挂载 RetentionPulseBar，去黑话且保留逐段原位对比原文案", () => {
    const html = renderManuscript({});
    expect(html).toContain('data-testid="studio-hook-badge"');
    expect(html).toContain("强钩子 · 危机降临");
    expect(html).not.toContain('data-testid="studio-retention-bar"');
    expect(html).toContain("双稿对照 · A/B");
    expect(html).not.toContain("赛马审稿");
    expect(html).toContain('data-testid="studio-open-hunk-diff"');
    expect(html).toContain("zstudio-hunk-trigger");
    expect(html).toContain("逐段原位对比");
  });

  it("平淡断章整章候选稿挂载 RetentionPulseBar、5 母型下拉与一键「章末留钩子」", () => {
    const html = renderManuscript({
      text: "“账目核完了。”周砚秋合上册子。\n\n他洗漱一番后吹灭蜡烛，躺在床上沉沉睡去。",
    });
    expect(html).toContain('data-testid="studio-retention-bar"');
    expect(html).toContain('data-testid="studio-hook-archetype-select"');
    expect(html).toContain('data-testid="studio-craft-hook-btn"');
    expect(html).toContain("章末留钩子");
    expect(html).not.toContain('data-testid="studio-craft-opening-btn"');
  });

  it("慢热开篇仅在首章（isOpeningChapter=true）展示「强化开篇抓手」，非首章与局部选区替换稿均不误触发", () => {
    const slowOpeningText =
      "他缓缓睁开双眼，看着镜子里那张陌生年轻的脸，前世的记忆如潮水涌来。\n\n就在这时，门外突然传来急促的撞门声！";
    const firstChapterHtml = renderManuscript({ text: slowOpeningText }, { isOpeningChapter: true });
    expect(firstChapterHtml).toContain('data-testid="studio-retention-bar"');
    expect(firstChapterHtml).toContain('data-testid="studio-craft-opening-btn"');
    expect(firstChapterHtml).toContain("强化开篇抓手");

    const laterChapterHtml = renderManuscript({ text: slowOpeningText }, { isOpeningChapter: false });
    expect(laterChapterHtml).not.toContain('data-testid="studio-craft-opening-btn"');
    expect(laterChapterHtml).not.toContain('data-testid="studio-retention-bar"');

    // 局部选区替换稿（replacement !== null）不运行整章留存诊断条
    const spanReplacementHtml = renderManuscript({
      target: { ...chapterTarget, span: exactSpan("他躺在床上沉沉睡去。", 0, 10) },
      text: "他躺在床上沉沉睡去。",
      replacement: "他躺在床上沉沉睡去。",
    });
    expect(spanReplacementHtml).not.toContain('data-testid="studio-retention-bar"');
    expect(spanReplacementHtml).not.toContain('data-testid="studio-hook-badge"');
  });

  it("QualityBar 识别直白流水账（flat_telling）并展示白话分类标签", () => {
    const html = renderManuscript({
      text: "听到这个消息，他心里非常愤怒，和对方激烈地争吵了一番。\n\n突然门外传来撬锁声！",
    });
    expect(html).toContain('data-testid="studio-quality-bar"');
    expect(html).toContain("直白流水账");
  });
});

describe("Wave 2：StudioBrief 白话化、一键回填防泄密与 VoicePair 写法副标题", () => {
  const emptyTopic = {
    id: "t1",
    title: "测试主题",
    revision: 1,
    chapterIds: [],
    updatedAt: 1,
    messages: [],
    decisions: [],
    selectedDecisions: [],
    candidates: [],
    opinions: [],
    runs: [],
    adoptions: [],
  };

  it("100% 保留 5 个 studio-brief-* 输入框直出可见、白话可留空 placeholder、4 枚写法胶囊与公开回填防泄密", () => {
    const SECRET = "幕后真凶其实是老站长私吞了赈灾银";
    const dualTrackDecision = {
      ref: { topicId: "t1", id: "d1", version: 1 },
      messageId: "m1",
      target: chapterTarget,
      option: {
        id: "opt-1",
        title: "内鬼设局",
        consequence: "老站长暗中销毁底账",
        clue: "桌上多出一枚沾着煤灰的铜钥匙",
        secret: SECRET,
        scenes: ["推门查验票箱", "发现封条有二次火漆痕迹"],
      },
    };
    const html = renderToStaticMarkup(
      createElement(BriefEditor, {
        topic: emptyTopic,
        decisions: [dualTrackDecision],
        busy: false,
        onSave: () => {},
        onLocate: () => {},
      }),
    );
    for (const key of ["change", "cost", "visible", "preference", "keep"]) {
      expect(html).toContain(`data-testid="studio-brief-${key}"`);
    }
    expect(html).toContain("可留空");
    expect(html).toContain('data-testid="studio-brief-fill-decision"');
    expect(html.match(/data-testid="studio-brief-pref-chip"/g)).toHaveLength(BRIEF_PREFERENCE_PRESETS.length);
    expect(html).not.toContain(SECRET);

    // 验证受限/悬疑双轨走向回填绝不混入 option.secret 及受限隐藏 title/consequence
    const blank = { change: "", cost: "", visible: "", preference: "", keep: "" };
    const filledDual = fillBriefFromDecision(blank, dualTrackDecision.option);
    expect(JSON.stringify(filledDual)).not.toContain(SECRET);
    expect(JSON.stringify(filledDual)).not.toContain("老站长");
    expect(filledDual.visible).toContain("沾着煤灰的铜钥匙");

    // 普通公开走向正常回填公开标题、代价与场景
    const filledPublic = fillBriefFromDecision(blank, {
      id: "opt-2",
      title: "当众验秤",
      consequence: "赢下口碑但得罪商会",
      scenes: ["摆出标准砝码", "当街复称"],
    });
    expect(filledPublic.change).toBe("当众验秤");
    expect(filledPublic.cost).toBe("赢下口碑但得罪商会");
    expect(filledPublic.visible).toBe("摆出标准砝码 → 当街复称");

    expect(appendBriefPreference("", "短句快节奏，靠动作推进")).toBe("短句快节奏，靠动作推进");
    expect(appendBriefPreference("短句快节奏，靠动作推进", "短句快节奏，靠动作推进")).toBe("短句快节奏，靠动作推进");
    expect(appendBriefPreference("短句快节奏", "多用潜台词")).toBe("短句快节奏；多用潜台词");
  });

  it("VoicePair 将写法差异 technique 提至样段正文上方作副标题，并保留 details 内选句保留按钮", () => {
    const message: StudioMessage = {
      id: "m-voice",
      role: "assistant",
      text: "",
      options: [],
      target: chapterTarget,
      samples: [
        { text: "他把算盘推到桌沿。铜珠撞出一声脆响。", technique: "外部器物动作压迫，零心理描写" },
        { text: "“这账不对吧？”她指尖点在第三行墨迹上。", technique: "短对白切入，以反问抢占主动" },
      ],
    };
    const html = renderToStaticMarkup(
      createElement(VoicePair, {
        message,
        busy: false,
        onPick: () => {},
        onWrite: () => {},
      }),
    );
    const techPos = html.indexOf('data-testid="studio-sample-technique"');
    const samplePos = html.indexOf('data-testid="studio-sample"');
    expect(techPos).toBeGreaterThan(0);
    expect(samplePos).toBeGreaterThan(techPos);
    expect(html).toContain("外部器物动作压迫，零心理描写");
    expect(html).toContain('data-testid="studio-keep-line"');
  });

  it("选区浮条在左栏/顶栏交互时通过 focusin/pointerdown/click 稳定收起，重挂载时重算坐标并支持 .cm-selectionBackground 锚点回退", () => {
    const deskSource = fs.readFileSync(
      path.resolve(import.meta.dirname, "../src/renderer/StudioDesk.tsx"),
      "utf8",
    );
    expect(deskSource).toContain("}, [hasSelection, visible, chapterId, inlineAiOpen, editorFocusInChrome]);");
    expect(deskSource).toContain('paper.querySelector<HTMLElement>(".cm-selectionBackground")?.getBoundingClientRect()');
    expect(deskSource).toContain('document.addEventListener("focusin", onChromeInteraction, true);');
    expect(deskSource).toContain('document.addEventListener("pointerdown", onChromeInteraction, true);');
    expect(deskSource).toContain('document.addEventListener("click", onChromeInteraction, true);');
  });
});
