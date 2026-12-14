import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import {
  exactSpan,
  type AppendTarget,
  type DecisionDestination,
  type DecisionRef,
  type DirectionOption,
  type OfficialTarget,
  type StudioCandidate,
  type StudioDecision,
  type StudioMessage,
  type StudioTopic,
  type WritingTarget,
} from "../src/shared/studio-contract.js";
import {
  directionCardPresentation,
  directionCardState,
  resolveDirectionDecision,
  StudioDiscussion,
} from "../src/renderer/StudioNotes.js";
import {
  adoptMeta,
  sameVersionTarget,
  shortVersionTarget,
  StudioManuscript,
  versionSplitLabel,
  versionTooltip,
  type ReaderPosition,
} from "../src/renderer/StudioManuscript.js";

const ch1Body = "雪落在渡口石阶上，老崔低头系紧铜扣。\n河风吹动旧灯笼，岸边空无一人。";

const ch1Whole: OfficialTarget = {
  kind: "chapter",
  chapterId: "ch_1",
  title: "封仓夜",
  fileHashHex: "hash_ch1",
  checkoutToken: "tok_ch1",
  editSessionId: "sess_1",
  editSeq: 1,
  span: null,
};

const ch1SpanA: OfficialTarget = {
  ...ch1Whole,
  span: exactSpan(ch1Body, 0, 10),
};

const ch1SpanB: OfficialTarget = {
  ...ch1Whole,
  span: exactSpan(ch1Body, 11, 20),
};

const ch1CursorZero: OfficialTarget = {
  ...ch1Whole,
  span: null,
  cursor: 0,
};

const ch1CursorMid: OfficialTarget = {
  ...ch1Whole,
  span: null,
  cursor: 19,
};

const ch2Whole: OfficialTarget = {
  ...ch1Whole,
  chapterId: "ch_2",
  title: "渡口雪",
  fileHashHex: "hash_ch2",
  checkoutToken: "tok_ch2",
};

const appendVol1Start: AppendTarget = {
  kind: "append",
  volumeId: "v1",
  volumeTitle: "第一卷",
  title: "第1章",
  previous: null,
};

const appendVol1AfterCh1: AppendTarget = {
  kind: "append",
  volumeId: "v1",
  volumeTitle: "第一卷",
  title: "第2章",
  previous: { chapterId: "ch_1", title: "封仓夜", fileHashHex: "hash_ch1", checkoutToken: "tok_ch1" },
};

const appendVol1AfterCh2: AppendTarget = {
  kind: "append",
  volumeId: "v1",
  volumeTitle: "第一卷",
  title: "第3章",
  previous: { chapterId: "ch_2", title: "渡口雪", fileHashHex: "hash_ch2", checkoutToken: "tok_ch2" },
};

const appendVol2AfterCh1: AppendTarget = {
  kind: "append",
  volumeId: "v2",
  volumeTitle: "第二卷",
  title: "第1章",
  previous: { chapterId: "ch_1", title: "封仓夜", fileHashHex: "hash_ch1", checkoutToken: "tok_ch1" },
};

const optionA: DirectionOption = {
  id: "opt-a",
  title: "当场摊牌",
  consequence: "老崔被迫交出账册钥匙。",
  scenes: ["码头的对峙", "灯下亮出旧账"],
  clue: "袖口露出半枚铜印",
};

const optionB: DirectionOption = {
  id: "opt-b",
  title: "顺水放人",
  consequence: "留下暗线追踪渡船去向。",
  scenes: ["放行孤舟", "岸上记下船号"],
};

const discussMessage: StudioMessage = {
  id: "msg-1",
  role: "assistant",
  text: "可以先定这章走哪条线。",
  options: [optionA, optionB],
  target: ch1Whole,
};

function makeDecision(overrides: Partial<StudioDecision> & { readonly ref: DecisionRef; readonly option: DirectionOption }): StudioDecision {
  return {
    messageId: discussMessage.id,
    target: ch1Whole,
    ...overrides,
  };
}

function makeTopic(overrides: Partial<StudioTopic> = {}): StudioTopic {
  return {
    id: "topic-1",
    title: "渡口博弈",
    revision: 3,
    chapterIds: ["ch_1"],
    updatedAt: 1_700_000_000_000,
    messages: [discussMessage],
    decisions: [],
    selectedDecisions: [],
    candidates: [],
    opinions: [],
    runs: [],
    adoptions: [],
    ...overrides,
  };
}

function makeCandidate(overrides: Partial<StudioCandidate> & { readonly ref: StudioCandidate["ref"]; readonly target: WritingTarget }): StudioCandidate {
  return {
    title: overrides.target.kind === "chapter" ? overrides.target.title : overrides.target.title,
    text: "正文内容",
    parents: [],
    decisions: [],
    runId: "run-1",
    scene: {},
    replacement: null,
    at: 1,
    ...overrides,
  };
}

describe("StudioNotes 跨章方向决定判定与渲染契约（C-04）", () => {
  const ch1Ref: DecisionRef = { topicId: "topic-1", id: "dec-a", version: 1 };
  const ch1Decision = makeDecision({
    ref: ch1Ref,
    option: { ...optionA, scenes: ["定制场景一：改顺序", "定制场景二：先亮铜印"] },
    target: ch1Whole,
  });

  const ch2Ref: DecisionRef = { topicId: "topic-1", id: "dec-b", version: 1 };
  const ch2Decision = makeDecision({
    ref: ch2Ref,
    option: optionB,
    target: appendVol1AfterCh1,
  });

  const sharedRef: DecisionRef = { topicId: "topic-1", id: "dec-shared", version: 1 };
  const sharedDecision = makeDecision({
    ref: sharedRef,
    option: optionB,
    target: null,
  });

  it("同章已选时标为当前已选用并允许按此方向写，展开前使用当前决定的定制场景", () => {
    const topic = makeTopic({
      decisions: [ch1Decision],
      selectedDecisions: [ch1Ref],
    });
    const match = resolveDirectionDecision(topic, discussMessage, optionA, [ch1Ref]);
    expect(match.currentDecision).toEqual(ch1Decision);
    expect(match.otherDecision).toBeUndefined();

    const view = directionCardPresentation(match, optionA, false);
    expect(view.card).toEqual({
      selected: true,
      editing: false,
      active: true,
      badge: { kind: "selected", label: "已选用" },
    });
    expect(view.actionLabel).toBe("调整安排");
    expect(view.canWrite).toBe(true);
    expect(view.targetNotice).toBe("已选 · 《封仓夜》");
    expect(view.scenes).toEqual(["定制场景一：改顺序", "定制场景二：先亮铜印"]);
  });

  it("切到第二章（decisions=[] 或仅含第二章决定）时，第一章旧决定不可冒充当前已选或提供按此方向写", () => {
    const topic = makeTopic({
      decisions: [ch1Decision, ch2Decision],
      selectedDecisions: [ch1Ref, ch2Ref],
    });

    // 切到第二章且第二章尚无决定（decisions = []）
    const emptyActiveMatch = resolveDirectionDecision(topic, discussMessage, optionA, []);
    expect(emptyActiveMatch.currentDecision).toBeUndefined();
    expect(emptyActiveMatch.otherDecision).toEqual(ch1Decision);

    const idleView = directionCardPresentation(emptyActiveMatch, optionA, false);
    expect(idleView.card).toEqual({
      selected: false,
      editing: false,
      active: false,
      badge: null,
    });
    expect(idleView.actionLabel).toBe("选择此方向");
    expect(idleView.canWrite).toBe(false);
    expect(idleView.targetNotice).toBe("已用于其他目标 · 《封仓夜》");
    // 不可把第一章的定制场景带到第二章
    expect(idleView.scenes).toEqual(optionA.scenes);

    // 展开编辑态时走正常 editing 分支，未确认前绝不切换为已选
    const editingView = directionCardPresentation(emptyActiveMatch, optionA, true);
    expect(editingView.card).toEqual({
      selected: false,
      editing: true,
      active: false,
      badge: { kind: "editing", label: "编辑中 · 未切换决定" },
    });
    expect(editingView.actionLabel).toBe("收起安排");
    expect(editingView.canWrite).toBe(false);
    expect(editingView.targetNotice).toBeNull();
    expect(editingView.scenes).toEqual(optionA.scenes);

    // 切到第二章且第二章已选 optionB（decisions = [ch2Ref]）
    const ch2ActiveForA = resolveDirectionDecision(topic, discussMessage, optionA, [ch2Ref]);
    expect(ch2ActiveForA.currentDecision).toBeUndefined();
    expect(ch2ActiveForA.otherDecision).toEqual(ch1Decision);

    const ch2ActiveForB = resolveDirectionDecision(topic, discussMessage, optionB, [ch2Ref]);
    expect(ch2ActiveForB.currentDecision).toEqual(ch2Decision);
    expect(ch2ActiveForB.otherDecision).toBeUndefined();
    const ch2ViewB = directionCardPresentation(ch2ActiveForB, optionB, false);
    expect(ch2ViewB.card.selected).toBe(true);
    expect(ch2ViewB.canWrite).toBe(true);
    expect(ch2ViewB.targetNotice).toBe("已选 · 第一卷末 · 接《封仓夜》之后");
  });

  it("target===null 通用方向在当前 decisions 中仍保持生效，未被选中的旧历史记录不误判为他章已用", () => {
    const staleRef: DecisionRef = { topicId: "topic-1", id: "dec-a", version: 1 };
    const staleDecision = makeDecision({ ref: staleRef, option: optionA, target: ch1Whole });
    const topic = makeTopic({
      decisions: [staleDecision, sharedDecision],
      // staleRef 已从 selectedDecisions 撤下，仅剩通用方向
      selectedDecisions: [sharedRef],
    });

    const staleMatch = resolveDirectionDecision(topic, discussMessage, optionA, [sharedRef]);
    expect(staleMatch.currentDecision).toBeUndefined();
    expect(staleMatch.otherDecision).toBeUndefined();
    expect(directionCardPresentation(staleMatch, optionA, false).targetNotice).toBeNull();

    const sharedMatch = resolveDirectionDecision(topic, discussMessage, optionB, [sharedRef]);
    expect(sharedMatch.currentDecision).toEqual(sharedDecision);
    const sharedView = directionCardPresentation(sharedMatch, optionB, false);
    expect(sharedView.card.selected).toBe(true);
    expect(sharedView.card.active).toBe(true);
    expect(sharedView.canWrite).toBe(true);
    expect(sharedView.targetNotice).toBe("已选 · 不限定章节");
  });

  it("directionCardState 原两参契约保持完全兼容", () => {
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
  });

  it("StudioDiscussion 渲染输出按当前 decisions 精确隔离跨章方向卡片与按此方向写按钮", () => {
    const topic = makeTopic({
      decisions: [ch1Decision],
      selectedDecisions: [ch1Ref],
    });
    const baseProps = {
      topic,
      reference: undefined,
      busy: false,
      target: "《封仓夜》",
      onPick: () => {},
      onRead: () => {},
      onReference: () => {},
      onDirection: async () => true,
      onWrite: () => {},
      onWriteSample: () => {},
    };

    // 停留在第一章：展示已选用、定制场景、按这个方向写
    const sameChapterHtml = renderToStaticMarkup(createElement(StudioDiscussion, {
      ...baseProps,
      destination: { kind: "chapter", chapterId: "ch_1" } satisfies DecisionDestination,
      decisions: [ch1Ref],
    }));
    expect(sameChapterHtml).toContain('data-active="true" data-selected="true"');
    expect(sameChapterHtml).toContain("已选用");
    expect(sameChapterHtml).toContain("调整安排");
    expect(sameChapterHtml).toContain("定制场景一：改顺序");
    expect(sameChapterHtml).toContain("已选 · 《封仓夜》");
    expect(sameChapterHtml).toContain('data-testid="studio-write-direction"');

    // 切到第二章（decisions = []）：不亮已选用、不含按这个方向写、不漏第一章定制场景、给出次级目标说明
    const nextChapterHtml = renderToStaticMarkup(createElement(StudioDiscussion, {
      ...baseProps,
      target: "第一卷末",
      destination: { kind: "append", volumeId: "v1", previous: { chapterId: "ch_1" } } satisfies DecisionDestination,
      decisions: [],
    }));
    expect(nextChapterHtml).not.toContain('data-active="true"');
    expect(nextChapterHtml).not.toContain('data-selected="true"');
    expect(nextChapterHtml).not.toContain("已选用");
    expect(nextChapterHtml).not.toContain("调整安排");
    expect(nextChapterHtml).not.toContain("定制场景一：改顺序");
    expect(nextChapterHtml).toContain("码头的对峙");
    expect(nextChapterHtml).toContain("已用于其他目标 · 《封仓夜》");
    expect(nextChapterHtml).not.toContain('data-testid="studio-write-direction"');

    // 同消息两张方向卡分属两章：当前第二章仅高亮第二章方向，第一章方向降为次级提示
    const mixedTopic = makeTopic({
      decisions: [ch1Decision, ch2Decision],
      selectedDecisions: [ch1Ref, ch2Ref],
    });
    const mixedHtml = renderToStaticMarkup(createElement(StudioDiscussion, {
      ...baseProps,
      topic: mixedTopic,
      target: "第一卷末",
      destination: { kind: "append", volumeId: "v1", previous: { chapterId: "ch_1" } } satisfies DecisionDestination,
      decisions: [ch2Ref],
    }));
    const sections = mixedHtml.match(/<section class="zstudio-direction"[\s\S]*?<\/section>/gu) ?? [];
    expect(sections).toHaveLength(2);
    expect(sections[0]).toContain('data-active="false" data-selected="false"');
    expect(sections[0]).toContain("已用于其他目标 · 《封仓夜》");
    expect(sections[0]).not.toContain('data-testid="studio-write-direction"');
    expect(sections[1]).toContain('data-active="true" data-selected="true"');
    expect(sections[1]).toContain("已选 · 第一卷末 · 接《封仓夜》之后");
    expect(sections[1]).toContain('data-testid="studio-write-direction"');
  });
});

describe("StudioManuscript 版本栏同目标判定与提示契约（C-04）", () => {
  const wholeA1 = makeCandidate({
    ref: { id: "cand-a", version: 1 },
    title: "封仓夜",
    text: ch1Body,
    target: ch1Whole,
    at: 1,
  });
  // 稿版内局改子版本：revision 存在，但目标仍是整章（target.span === null）
  const wholeA2 = makeCandidate({
    ref: { id: "cand-a", version: 2 },
    title: "封仓夜",
    text: ch1Body.replace("低头", "缓缓低头"),
    target: ch1Whole,
    parents: [wholeA1.ref],
    revision: { span: exactSpan(ch1Body, 9, 13), insert: "缓缓低头" },
    at: 2,
  });
  const spanCandidateB = makeCandidate({
    ref: { id: "cand-b", version: 1 },
    title: "封仓夜",
    text: "雪落在渡口石阶上，老崔反手按住铜扣。",
    target: ch1SpanA,
    replacement: "雪落在渡口石阶上，老崔反手按住铜扣。",
    at: 3,
  });
  const spanCandidateOtherRange = makeCandidate({
    ref: { id: "cand-c", version: 1 },
    title: "封仓夜",
    text: "老崔低头系紧铜扣，指节泛白。",
    target: ch1SpanB,
    replacement: "老崔低头系紧铜扣，指节泛白。",
    at: 4,
  });
  const cursorCandidateZero = makeCandidate({
    ref: { id: "cand-d", version: 1 },
    title: "封仓夜",
    text: "开篇补写一句。",
    target: ch1CursorZero,
    at: 5,
  });
  const cursorCandidateMid = makeCandidate({
    ref: { id: "cand-e", version: 1 },
    title: "封仓夜",
    text: "中段续写一句。",
    target: ch1CursorMid,
    at: 6,
  });
  const ch2Candidate = makeCandidate({
    ref: { id: "cand-f", version: 1 },
    title: "渡口雪",
    text: "第二章正文。",
    target: ch2Whole,
    at: 7,
  });
  const appendNextCandidate = makeCandidate({
    ref: { id: "cand-g", version: 1 },
    title: "次日渡口",
    text: "续写新章正文。",
    target: appendVol1AfterCh1,
    at: 8,
  });

  it("sameVersionTarget 区分同章整章、不同选区、不同光标位置（含合法零值 cursor=0），保留同目标多版", () => {
    // 同章整章两版（含稿版内局改子版本 A1 -> A2）互为同目标
    expect(sameVersionTarget(wholeA1.target, wholeA2.target)).toBe(true);
    // 同章同坐标选区互为同目标；不同坐标选区互为异目标
    expect(sameVersionTarget(ch1SpanA, { ...ch1SpanA, fileHashHex: "hash_ch1_v2" })).toBe(true);
    expect(sameVersionTarget(ch1SpanA, ch1SpanB)).toBe(false);
    // 同章整章 vs 选区 vs 光标（含 cursor=0）互为异目标
    expect(sameVersionTarget(ch1Whole, ch1SpanA)).toBe(false);
    expect(sameVersionTarget(ch1Whole, ch1CursorZero)).toBe(false);
    expect(sameVersionTarget(ch1SpanA, ch1CursorZero)).toBe(false);
    // 同章光标：同位置（含 0）互为同目标，不同位置互为异目标
    expect(sameVersionTarget(ch1CursorZero, { ...ch1CursorZero })).toBe(true);
    expect(sameVersionTarget(ch1CursorZero, ch1CursorMid)).toBe(false);

    // 不同章、章与卷末、卷末不同前章或不同卷均互为异目标；同卷同前章互为同目标
    expect(sameVersionTarget(ch1Whole, ch2Whole)).toBe(false);
    expect(sameVersionTarget(ch1Whole, appendVol1AfterCh1)).toBe(false);
    expect(sameVersionTarget(appendVol1Start, appendVol1AfterCh1)).toBe(false);
    expect(sameVersionTarget(appendVol1AfterCh1, appendVol1AfterCh2)).toBe(false);
    expect(sameVersionTarget(appendVol1AfterCh1, appendVol2AfterCh1)).toBe(false);
    expect(sameVersionTarget(appendVol1AfterCh1, { ...appendVol1AfterCh1, title: "另一版拟题" })).toBe(true);
    expect(sameVersionTarget(appendVol1Start, { ...appendVol1Start, title: "首章二稿" })).toBe(true);
  });

  it("shortVersionTarget、versionTooltip、versionSplitLabel 与 adoptMeta 准确区分整章/选区/光标/新章", () => {
    expect(shortVersionTarget(ch1SpanA, ch1Whole)).toBe("《封仓夜》·选区");
    expect(shortVersionTarget(ch1CursorZero, ch1Whole)).toBe("《封仓夜》·光标");
    expect(shortVersionTarget(ch1Whole, ch1SpanA)).toBe("《封仓夜》·全文");
    expect(shortVersionTarget(ch2Whole, ch1Whole)).toBe("《渡口雪》");
    expect(shortVersionTarget(appendVol1Start)).toBe("第一卷末·起点");
    expect(shortVersionTarget(appendVol1AfterCh1)).toBe("接《封仓夜》后");

    expect(versionTooltip(wholeA1, "A", true, true)).toBe("A《封仓夜》 · 《封仓夜》（当前目标）");
    expect(versionTooltip(spanCandidateB, "B", false, true)).toBe("B《封仓夜》 · 《封仓夜》 · 选区（同章其他范围，点击可回看）");
    expect(versionTooltip(cursorCandidateZero, "C", false, true)).toBe("C《封仓夜》 · 《封仓夜》 · 光标处（同章其他范围，点击可回看）");
    expect(versionTooltip(wholeA1, "A", false, true)).toBe("A《封仓夜》 · 《封仓夜》 · 全文（同章其他范围，点击可回看）");
    expect(versionTooltip(ch2Candidate, "D", false, false)).toBe("D《渡口雪》 · 《渡口雪》（其他章/目标，点击可回看）");

    // 眉标分组文案
    expect(versionSplitLabel([wholeA1, wholeA2], ch1Whole)).toBeNull();
    expect(versionSplitLabel([wholeA1, wholeA2, spanCandidateB, cursorCandidateZero], ch1Whole))
      .toBe("本目标 2 版 · 同章其他范围 2 版");
    expect(versionSplitLabel([wholeA1, wholeA2, ch2Candidate], ch1Whole))
      .toBe("本目标 2 版 · 另含其他章 1 版");
    expect(versionSplitLabel([wholeA1, spanCandidateB, ch2Candidate], ch1Whole))
      .toBe("本目标 1 版 · 另含其他目标 2 版");

    // 采纳按钮文案契约
    expect(adoptMeta(wholeA1).label).toBe("替换《封仓夜》全文");
    expect(adoptMeta(spanCandidateB).label).toBe("只替换正式稿选区");
    expect(adoptMeta(cursorCandidateZero).label).toBe("插入正式稿光标处");
    expect(adoptMeta(appendNextCandidate).label).toBe("采用为新章");
    expect(adoptMeta(appendNextCandidate).title).toContain("接《封仓夜》之后");
  });

  it("StudioManuscript 渲染输出对同章整章稿、选区稿、光标稿分别标出 same-target、分隔线与范围胶囊", () => {
    const versions = [wholeA1, wholeA2, spanCandidateB, spanCandidateOtherRange, cursorCandidateZero];
    const baseProps = {
      materials: [],
      versions,
      compare: null,
      compareOptions: [wholeA1, wholeA2],
      chapterId: "ch_1",
      positions: new Map<string, ReaderPosition>(),
      jump: null,
      edit: null,
      busy: false,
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
      onReadChapter: () => {},
      onAdopt: () => {},
    };

    const htmlWhole = renderToStaticMarkup(createElement(StudioManuscript, {
      ...baseProps,
      candidate: wholeA1,
    }));
    expect(htmlWhole).toContain('data-testid="studio-version-split">本目标 2 版 · 同章其他范围 3 版</small>');
    expect(htmlWhole).toContain('data-candidate-id="cand-a" data-version="1" data-same-target="true" data-target-break="false" aria-pressed="true"');
    expect(htmlWhole).toContain('data-candidate-id="cand-a" data-version="2" data-same-target="true" data-target-break="false" aria-pressed="false"');
    expect(htmlWhole).toContain('data-candidate-id="cand-b" data-version="1" data-same-target="false" data-target-break="true" aria-pressed="false"');
    expect(htmlWhole).toContain('<small class="zstudio-version-scope">《封仓夜》·选区</small>');
    expect(htmlWhole).toContain('data-candidate-id="cand-d" data-version="1" data-same-target="false" data-target-break="true" aria-pressed="false"');
    expect(htmlWhole).toContain('<small class="zstudio-version-scope">《封仓夜》·光标</small>');
    expect(htmlWhole).toContain("替换《封仓夜》全文");

    // 切到选区稿 B 时，整章稿 A1/A2 标为异目标并显示 ·全文，采纳按钮清晰显示只替换正式稿选区
    const htmlSpan = renderToStaticMarkup(createElement(StudioManuscript, {
      ...baseProps,
      candidate: spanCandidateB,
      compareOptions: [spanCandidateB],
    }));
    expect(htmlSpan).toContain('data-testid="studio-version-split">本目标 1 版 · 同章其他范围 4 版</small>');
    expect(htmlSpan).toContain('data-candidate-id="cand-a" data-version="1" data-same-target="false" data-target-break="false" aria-pressed="false"');
    expect(htmlSpan).toContain('<small class="zstudio-version-scope">《封仓夜》·全文</small>');
    expect(htmlSpan).toContain('data-candidate-id="cand-b" data-version="1" data-same-target="true" data-target-break="true" aria-pressed="true"');
    expect(htmlSpan).toContain('data-candidate-id="cand-c" data-version="1" data-same-target="false" data-target-break="true" aria-pressed="false"');
    expect(htmlSpan).toContain('title="C《封仓夜》 · 《封仓夜》 · 选区（同章其他范围，点击可回看）"');
    expect(htmlSpan).toContain("只替换正式稿选区");
  });
});
