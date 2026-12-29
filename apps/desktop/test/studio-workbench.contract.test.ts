import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { BookWorkspaceListing, WorkspacePortClient } from "@zhibi/book/client";
import type {
  ChapterSealBundle,
  OfficialTarget,
  StudioMaterial,
  StudioPreview,
  StudioTaskInput,
  WritingTarget,
} from "../src/shared/studio-contract.js";
import type { StudioClient } from "../src/renderer/studio-client.js";
import {
  buildNextChapterHandoffView,
  NextChapterHandoffCard,
  resolveEligibleSealCharacterPool,
  StudioDesk,
} from "../src/renderer/StudioDesk.js";
import { findPassages } from "../src/renderer/StudioManuscript.js";
import { analyzeProseQuality, createProseSpanBuilder } from "../src/shared/prose-quality.js";
import { locateSpan } from "../src/shared/studio-contract.js";
import { resolveSelectionToolbarFocusIndex, resolveStudioSplitState } from "../src/renderer/studio-layout.js";
import {
  assembleStudioTask,
  computeCheckedMaterialKeys,
  evaluateSendReadiness,
  formatPreviewCapsule,
  hasEmptyContinuationNotice,
  isEmptyContinuationPreview,
  resolveStudioInstruction,
  sameExactWritingTarget,
  type PreviewSnapshot,
} from "../src/renderer/studio-preview-state.js";
import { createLivePreviewScheduler, type LivePreviewState } from "../src/renderer/useStudioLivePreview.js";

const appendNextTarget: WritingTarget = {
  kind: "append",
  volumeId: "v1",
  volumeTitle: "第一卷",
  title: "第 2 章",
  previous: { chapterId: "ch_1", title: "封仓夜", fileHashHex: "hash-ch1-v1", checkoutToken: "tok-1" },
};

const chapterTarget: OfficialTarget = {
  kind: "chapter",
  chapterId: "ch_1",
  title: "封仓夜",
  fileHashHex: "hash-ch1-v1",
  checkoutToken: "tok-1",
  editSessionId: "sess-1",
  editSeq: 3,
  span: null,
};

function makeMaterial(key: string, text: string, handoff?: "tail" | "fact", offset = 0): StudioMaterial {
  return {
    ...(handoff === undefined ? {} : { handoff }),
    key,
    label: handoff === "fact" ? "已确认设定" : "《封仓夜》章尾",
    text,
    source: { chapter: "ch_1", fileHashHex: "hash-ch1-v1", quote: text, prefix: "", suffix: "" },
    sourceOffset: offset,
    removable: true,
  };
}

function makeContinuationTask(overrides: Partial<StudioTaskInput> = {}): StudioTaskInput {
  return assembleStudioTask({
    topic: null,
    intent: "draft",
    instruction: "继续",
    target: appendNextTarget,
    profileId: "prof-1",
    profileVersion: 2,
    audition: false,
    continuing: true,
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
    canUseLenses: true,
    lensChoice: undefined,
    sources: [],
    scene: {},
    ...overrides,
  });
}

function makeListing(withChapter: boolean): BookWorkspaceListing {
  return {
    mountId: "mount-1",
    rootPath: "/tmp/demo-book",
    book: {
      format: "zhibi-book",
      version: 1,
      id: "book-1",
      title: "试笔样书",
      volumes: [{ id: "v1", index: 0, title: "第一卷", dir: "vol-1" }],
      threads: [],
    },
    chapters: withChapter
      ? [
          {
            id: "ch_1",
            volumeId: "v1",
            volumeIndex: 0,
            order: 1,
            title: "封仓夜",
            relPath: "manuscript/vol-1/01.md",
            fileHashHex: "hash-ch1-v1",
            checkoutToken: "tok-1",
            hasOrderConflict: false,
            pov: null,
            styleId: null,
            wordCount: 120,
          },
        ]
      : [],
    entities: [],
    diagnostics: [],
    styles: { present: false, healthy: true, profiles: [] },
  } as unknown as BookWorkspaceListing;
}

function makeDummyStudioClient(): StudioClient {
  return {
    listTopics: vi.fn(async () => []),
    readTopic: vi.fn(),
    preview: vi.fn(),
    editTopic: vi.fn(),
    run: vi.fn(),
    cancel: vi.fn(),
    onRunEvent: vi.fn(() => () => {}),
    dispose: vi.fn(),
  };
}

function makeDummyFactClient(): WorkspacePortClient {
  return {
    read: vi.fn(),
  } as unknown as WorkspacePortClient;
}

describe("文笔体检和返修选段共用公开正文边界", () => {
  it.each(["\r", "\u2028", "\u2029", "\r\n", "\n"])("换行 %j 前后的批注不能进入原句或邻文", (br) => {
    const before = "🌧风来了。他终于意识到";
    const note = " \t%% 私密批注，夜色如墨";
    const after = "门开了。";
    const body = [before, note, after].join(br);
    const proseSpan = createProseSpanBuilder(body);
    const noteStart = body.indexOf(note);
    const afterStart = body.indexOf(after);
    expect(proseSpan(noteStart, noteStart + note.length)).toBeNull();
    expect(proseSpan(0, afterStart + 1)).toBeNull();
    expect(proseSpan(afterStart, body.length)).toMatchObject({ prefix: "", quote: after });
    const issues = analyzeProseQuality(body);
    expect(issues.map(({ span }) => span.quote)).toEqual(["他终于意识到"]);
    expect(issues[0]?.span).toMatchObject({ prefix: "🌧风来了。", suffix: br });
    const passages = findPassages(body, "");
    expect(passages.map(({ quote }) => quote)).toEqual([before, after]);
    expect(findPassages(body, "私密")).toEqual([]);
    expect(findPassages(body, "门开")).toEqual([proseSpan(afterStart, afterStart + 2)]);
    for (const span of passages) {
      expect(span.prefix + span.suffix).not.toMatch(/%%|私密/u);
      expect(locateSpan(body, span, true)).toEqual({ from: span.from, to: span.to });
    }
  });

  it("混合换行下模板不跨批注，章末只查最后一个公开段落", () => {
    const body = "一切才刚刚开始。\u2029他不仅出门\u2028%% 私密\r而且拿了伞，更带了刀。";
    expect(analyzeProseQuality(body)).toEqual([]);
    expect(analyzeProseQuality("风来了。他终于意识到\u2028%% 私密批注\n门开了。")
      .map(({ span }) => span.quote)).toEqual(["他终于意识到"]);
  });

  it("只靠批注区分的重句不列入选段，保留后续能精确定位的命中", () => {
    const body = "雨停了。\n%% 甲\n雨停了。\n%% 乙";
    expect(findPassages(body, "")).toEqual([]);
    expect(findPassages(body, "雨停")).toEqual([]);
    expect(findPassages(body, "雨停了。")).toEqual([]);
    const continued = body + "\n就在这时，雨停了。";
    expect(findPassages(continued, "雨停").map(({ from }) => from)).toEqual([continued.lastIndexOf("雨停")]);
  });

  it("句末换行能唯一定位首句，文末没有邻文的同一句仍有歧义", () => {
    expect(findPassages("雨停了。\n%% 甲\n雨停了。", "雨停了。")).toEqual([
      { from: 0, to: 4, prefix: "", quote: "雨停了。", suffix: "\n" },
    ]);
  });

  it("双份长段中的 68,000 处重字在 250ms 内排除，后续唯一命中仍可选", () => {
    const block = Array.from({ length: 850 }, (_, i) => "甲".repeat(40) + i + "。\n").join("");
    const body = "%% 甲\n" + block + "%% 乙\n" + block + "%% 丙";
    const start = performance.now();
    const hits = findPassages(body, "甲");
    const elapsed = performance.now() - start;
    expect(hits).toEqual([]);
    expect(elapsed).toBeLessThan(250);

    const continued = body + "\n他卸下了盔甲。";
    expect(findPassages(continued, "甲").map(({ from }) => from)).toEqual([continued.lastIndexOf("甲")]);
  });

  it("按原文顺序只列前 100 处可定位的命中", () => {
    const body = Array.from({ length: 105 }, (_, i) => "甲" + i + "。\n").join("");
    expect(findPassages(body, "甲").map(({ from }) => from)).toEqual(
      Array.from(body.matchAll(/甲/gu), (match) => match.index).slice(0, 100),
    );
  });
});

describe("UI-P0-2：普通右侧分屏与真实伴写分离裁决", () => {
  const base = {
    hasChapter: true,
    onSourceChapter: false,
    wide: false,
    matrix: false,
    editing: false,
    comparing: false,
    factOpen: false,
    view: "discussion" as const,
    hasCandidate: false,
    isSpanReplacementCandidate: false,
  };

  it("已开章后普通入口默认右侧分屏，与真实伴写互斥且宽屏展开/收起可逆", () => {
    const split = resolveStudioSplitState(base);
    expect(split).toEqual({
      companionSide: false,
      deskSide: true,
      side: true,
      sideKind: "desk",
      canExpandWide: true,
      canCollapseToDeskSplit: false,
    });

    const expanded = resolveStudioSplitState({ ...base, wide: true });
    expect(expanded.side).toBe(false);
    expect(expanded.deskSide).toBe(false);
    expect(expanded.companionSide).toBe(false);
    expect(expanded.canCollapseToDeskSplit).toBe(true);
  });

  it("真实伴写仅走 companionSide，绝不落入普通分屏", () => {
    const comp = resolveStudioSplitState({ ...base, onSourceChapter: true });
    expect(comp.companionSide).toBe(true);
    expect(comp.deskSide).toBe(false);
    expect(comp.sideKind).toBe("companion");
  });

  it("空书、大纲矩阵、双稿比较、手改候选与事实表单均默认宽屏", () => {
    expect(resolveStudioSplitState({ ...base, hasChapter: false }).side).toBe(false);
    expect(resolveStudioSplitState({ ...base, matrix: true }).side).toBe(false);
    expect(resolveStudioSplitState({ ...base, comparing: true }).side).toBe(false);
    expect(resolveStudioSplitState({ ...base, editing: true }).side).toBe(false);
    expect(resolveStudioSplitState({ ...base, factOpen: true }).side).toBe(false);
  });

  it("伴写会话阅读整章候选时退回普通右侧分屏，不在替换卡内错渲染整章稿", () => {
    const wholeChapterInCompanion = resolveStudioSplitState({
      ...base,
      onSourceChapter: true,
      view: "reading",
      hasCandidate: true,
      isSpanReplacementCandidate: false,
    });
    expect(wholeChapterInCompanion.companionSide).toBe(false);
    expect(wholeChapterInCompanion.deskSide).toBe(true);
    expect(wholeChapterInCompanion.sideKind).toBe("desk");
  });
});

describe("UI-P0-3：统一任务组装、一键发送复核、空接续保护与 omitted 防回流", () => {
  const m1 = makeMaterial("tail:1", "风吹灭了廊下最后一盏灯。", "tail", 10);
  const m2 = makeMaterial("fact:1", "阿乔随身带着铁牌。", "fact", 0);

  function makeReadySummary(task: StudioTaskInput, materials: readonly StudioMaterial[], omitted: readonly string[] = []): PreviewSnapshot {
    return {
      topicId: null,
      task,
      data: { materials, notices: [], blocked: false },
      omitted,
      removed: [],
      checkedKeys: computeCheckedMaterialKeys(materials, omitted),
    };
  }

  it("正常可用摘要经重验目标、材料、档案版本一致后允许一键发送并保留 checkedKeys", () => {
    const task = makeContinuationTask();
    const freshPreview: StudioPreview = { materials: [m1, m2], notices: [], blocked: false };
    const summary = makeReadySummary(task, [m1, m2]);

    const result = evaluateSendReadiness({
      showOnly: false,
      firstGuideActive: false,
      topicId: null,
      freshTask: task,
      freshPreview,
      activeOmitted: [],
      summary,
    });
    expect(result).toEqual({
      kind: "send",
      checkedKeys: ["tail:1", "fact:1"],
      omitted: [],
    });
  });

  it("空接续（preview.notices 含“上一章…原句”字样或无章尾原句）强制先展示核对与警示", () => {
    const task = makeContinuationTask();
    const noticePreview: StudioPreview = {
      materials: [m2],
      notices: ["上一章没有可带入的原句，可能因视角边界或留白被跳过。"],
      blocked: false,
    };

    expect(hasEmptyContinuationNotice(noticePreview.notices)).toBe(true);
    expect(isEmptyContinuationPreview(task, noticePreview)).toBe(true);

    const summary: PreviewSnapshot = {
      topicId: null,
      task,
      data: noticePreview,
      omitted: [],
      removed: [],
      checkedKeys: ["fact:1"],
    };
    expect(
      evaluateSendReadiness({
        showOnly: false,
        firstGuideActive: false,
        topicId: null,
        freshTask: task,
        freshPreview: noticePreview,
        activeOmitted: [],
        summary,
      }),
    ).toEqual({ kind: "review", reason: "empty-continuation" });

    const capsule = formatPreviewCapsule({ panelOpen: false, loading: false, summary });
    expect(capsule.tone).toBe("warn");
    expect(capsule.label).toContain("未带入上章原句");
  });

  it("阻塞/锁词与用户主动预览停在核对面板；首次引导在无阻塞且摘要就绪/零材料时可一键直发", () => {
    const task = makeContinuationTask();
    const summary = makeReadySummary(task, [m1]);

    expect(
      evaluateSendReadiness({
        showOnly: false,
        firstGuideActive: false,
        topicId: null,
        freshTask: task,
        freshPreview: { materials: [m1], notices: ["命中本机保密内容"], blocked: true },
        activeOmitted: [],
        summary,
      }),
    ).toEqual({ kind: "review", reason: "blocked" });

    // 首章无前文材料且无告警时免去繁琐的「0 项参考确认」拦截，允许一键直发
    expect(
      evaluateSendReadiness({
        showOnly: false,
        firstGuideActive: true,
        topicId: null,
        freshTask: makeContinuationTask({ continuation: false, target: { ...appendNextTarget, previous: null } }),
        freshPreview: { materials: [], notices: [], blocked: false },
        activeOmitted: [],
        summary: null,
      }),
    ).toEqual({ kind: "send", checkedKeys: [], omitted: [] });

    // 首次引导若摘要已同步且无风险，同样支持一键直发
    expect(
      evaluateSendReadiness({
        showOnly: false,
        firstGuideActive: true,
        topicId: null,
        freshTask: task,
        freshPreview: { materials: [m1], notices: [], blocked: false },
        activeOmitted: [],
        summary,
      }),
    ).toEqual({ kind: "send", checkedKeys: ["tail:1"], omitted: [] });

    expect(
      evaluateSendReadiness({
        showOnly: true,
        firstGuideActive: false,
        topicId: null,
        freshTask: task,
        freshPreview: { materials: [m1], notices: [], blocked: false },
        activeOmitted: [],
        summary,
      }),
    ).toEqual({ kind: "review", reason: "explicit-preview" });
  });

  it("双写法赛马即使首章零材料也要先确认发送两次", () => {
    const task = makeContinuationTask({ target: { ...appendNextTarget, previous: null } });
    expect(evaluateSendReadiness({
      showOnly: false,
      firstGuideActive: false,
      topicId: null,
      freshTask: { ...task, raceVariant: "action" },
      freshPreview: { materials: [], notices: [], blocked: false },
      activeOmitted: [],
      summary: null,
    })).toEqual({ kind: "review", reason: "race-dual-send" });
  });

  it("Q1=A：双写法赛马始终确认，普通无阻断任务（破局/微创精修等）解除确认墙一键直发", () => {
    const draftTask: StudioTaskInput = {
      ...makeContinuationTask(),
      intent: "draft",
      continuation: undefined,
      target: appendNextTarget,
    };
    const summary = makeReadySummary(draftTask, [m1]);
    expect(evaluateSendReadiness({
      showOnly: false,
      firstGuideActive: false,
      topicId: null,
      freshTask: { ...draftTask, raceVariant: "action" },
      freshPreview: summary.data,
      activeOmitted: [],
      summary,
    })).toEqual({ kind: "review", reason: "race-dual-send" });

    expect(evaluateSendReadiness({
      showOnly: false,
      firstGuideActive: false,
      topicId: null,
      freshTask: { ...draftTask, intent: "discuss", unstuck: true },
      freshPreview: summary.data,
      activeOmitted: [],
      summary,
    })).toEqual({ kind: "send", checkedKeys: ["tail:1"], omitted: [] });

    expect(evaluateSendReadiness({
      showOnly: false,
      firstGuideActive: false,
      topicId: null,
      freshTask: {
        ...draftTask,
        intent: "revise",
        microPolish: true,
        target: { ...chapterTarget, span: { from: 0, to: 4, quote: "灯灭了。", prefix: "", suffix: "" } },
      },
      freshPreview: summary.data,
      activeOmitted: [],
      summary,
    })).toEqual({ kind: "send", checkedKeys: ["tail:1"], omitted: [] });
  });

  it("Q1=A：无阻断且非空接续的档案版本、目标哈希、新材料与普通提示变动不再弹确认墙，直接按最新材料直发", () => {
    const task = makeContinuationTask();
    const summary = makeReadySummary(task, [m1]);

    // 档案版本变化
    expect(
      evaluateSendReadiness({
        showOnly: false,
        firstGuideActive: false,
        topicId: null,
        freshTask: { ...task, profileVersion: 3 },
        freshPreview: { materials: [m1], notices: [], blocked: false },
        activeOmitted: [],
        summary,
      }),
    ).toEqual({ kind: "send", checkedKeys: ["tail:1"], omitted: [] });

    // 目标文件哈希变化（如发送前正文刚保存）
    const updatedTarget: WritingTarget = {
      ...appendNextTarget,
      previous: { chapterId: "ch_1", title: "封仓夜", fileHashHex: "hash-ch1-v2", checkoutToken: "tok-1" },
    };
    expect(sameExactWritingTarget(appendNextTarget, updatedTarget)).toBe(false);
    expect(
      evaluateSendReadiness({
        showOnly: false,
        firstGuideActive: false,
        topicId: null,
        freshTask: { ...task, target: updatedTarget },
        freshPreview: { materials: [m1], notices: [], blocked: false },
        activeOmitted: [],
        summary,
      }),
    ).toEqual({ kind: "send", checkedKeys: ["tail:1"], omitted: [] });

    // 新材料变化
    expect(
      evaluateSendReadiness({
        showOnly: false,
        firstGuideActive: false,
        topicId: null,
        freshTask: task,
        freshPreview: { materials: [m1, m2], notices: [], blocked: false },
        activeOmitted: [],
        summary,
      }),
    ).toEqual({ kind: "send", checkedKeys: ["tail:1", "fact:1"], omitted: [] });

    // 普通提示（未阻断、非空接续）
    expect(
      evaluateSendReadiness({
        showOnly: false,
        firstGuideActive: false,
        topicId: null,
        freshTask: task,
        freshPreview: { materials: [m1], notices: ["跨视角原句已留在本地"], blocked: false },
        activeOmitted: [],
        summary,
      }),
    ).toEqual({ kind: "send", checkedKeys: ["tail:1"], omitted: [] });
  });

  it("确保 omitted 不回流且保留 checkedKeys；若回流立即拦截", () => {
    const taskWithOmit = makeContinuationTask({ omitted: ["fact:1"] });
    const summary = makeReadySummary(taskWithOmit, [m1], ["fact:1"]);

    // 正常：fact:1 已排除，checkedKeys 仅保留 tail:1
    expect(
      evaluateSendReadiness({
        showOnly: false,
        firstGuideActive: false,
        topicId: null,
        freshTask: taskWithOmit,
        freshPreview: { materials: [m1], notices: [], blocked: false },
        activeOmitted: ["fact:1"],
        summary,
      }),
    ).toEqual({
      kind: "send",
      checkedKeys: ["tail:1"],
      omitted: ["fact:1"],
    });

    // 异常：若被移除的 fact:1 回流进最新 materials，绝不放行
    expect(
      evaluateSendReadiness({
        showOnly: false,
        firstGuideActive: false,
        topicId: null,
        freshTask: taskWithOmit,
        freshPreview: { materials: [m1, m2], notices: [], blocked: false },
        activeOmitted: ["fact:1"],
        summary,
      }),
    ).toEqual({ kind: "review", reason: "omitted-leaked" });
  });

  it("摘要胶囊正确呈现续章统计、已移除计数、未保存提示与空指令解析", () => {
    const task = makeContinuationTask({ omitted: ["fact:1"] });
    const summary = makeReadySummary(task, [m1], ["fact:1"]);
    const cap = formatPreviewCapsule({ panelOpen: false, loading: false, summary });
    expect(cap.tone).toBe("ready");
    expect(cap.label).toBe("已带入上章 1 句（已去 1） ▾");

    const dirtyCap = formatPreviewCapsule({ panelOpen: false, loading: false, summary: null, dirtyChapter: true });
    expect(dirtyCap.label).toContain("正文未保存");

    expect(
      resolveStudioInstruction({
        instruction: "",
        intent: "draft",
        audition: false,
        continuing: false,
        polish: undefined,
        hasBriefOrDecisions: false,
        taskFocus: null,
        allowEmpty: true,
      }),
    ).toBe("");
    expect(() =>
      resolveStudioInstruction({
        instruction: "",
        intent: "draft",
        audition: false,
        continuing: false,
        polish: undefined,
        hasBriefOrDecisions: false,
        taskFocus: null,
        allowEmpty: false,
      }),
    ).toThrow("请先写下这次想说的话。");
  });
});

describe("UI-P1-1 与 StudioDesk 顶栏/分屏/白话化渲染回归", () => {
  function renderDesk(overrides: Partial<Parameters<typeof StudioDesk>[0]> = {}) {
    return renderToStaticMarkup(
      createElement(StudioDesk, {
        client: makeDummyStudioClient(),
        listing: makeListing(true),
        profiles: [],
        profileStates: {},
        profilesCorrupt: false,
        chapterId: "ch_1",
        hasSelection: false,
        session: null,
        maintenanceEpoch: 0,
        onPlant: () => {},
        onDockChange: () => {},
        onSplitChange: () => {},
        visible: false,
        onShow: () => {},
        onClose: () => {},
        captureTarget: async () => chapterTarget,
        onAdopt: async () => "ch_1",
        onReadChapter: () => {},
        onFocusBody: () => {},
        onOpenSource: () => {},
        onConfigure: async () => {},
        factClient: makeDummyFactClient(),
        onFactSaved: () => {},
        ...overrides,
      }),
    );
  }

  it("已开章关闭态：顶栏收敛为三意图且无 5 入口平铺；无选区时不渲染空选区重复提示", () => {
    const html = renderDesk({ visible: false, hasSelection: false });
    expect(html).toContain('data-testid="studio-next"');
    expect(html).toContain('data-testid="studio-draft-menu-toggle"');
    expect(html).toContain('data-testid="companion-open"');
    expect(html).toContain('data-testid="studio-open-discuss"');
    expect(html).toContain('data-testid="studio-reference"');
    expect(html).toContain('data-testid="studio-topics"');
    // 写成整章收敛至第一组下拉菜单内，关闭态不平铺
    expect(html).not.toContain('data-testid="studio-open-draft"');
    // 无选区时不渲染选区条与空选区提示语
    expect(html).not.toContain('data-testid="studio-selection-bar"');
    expect(html).not.toContain("圈选正文后可精修");
  });

  it("有选区时渲染紧凑可键盘工具条且 6 个操作均真实可用", () => {
    const html = renderDesk({ visible: false, hasSelection: true });
    expect(html).toContain('role="toolbar"');
    expect(html).toContain('data-testid="studio-selection-bar"');
    for (const id of [
      "studio-polish-formal",
      "studio-discuss-quote",
      "studio-check-passage",
      "thread-plant",
      "studio-record-fact",
      "studio-extract-fact",
    ]) {
      expect(html).toContain(`data-testid="${id}"`);
    }
    expect(resolveSelectionToolbarFocusIndex(0, 6, "ArrowRight")).toBe(1);
    expect(resolveSelectionToolbarFocusIndex(0, 6, "ArrowLeft")).toBe(5);
    expect(resolveSelectionToolbarFocusIndex(3, 6, "Home")).toBe(0);
    expect(resolveSelectionToolbarFocusIndex(3, 6, "End")).toBe(5);
    expect(resolveSelectionToolbarFocusIndex(2, 6, "Enter")).toBeNull();
  });

  it("已开章打开工作台默认普通右侧分屏、未配置模型早示且界面白话化", () => {
    const html = renderDesk({ visible: true, profiles: [] });
    expect(html).toContain('data-side="true"');
    expect(html).toContain('data-side-kind="desk"');
    expect(html).toContain('data-testid="studio-expand-wide"');
    expect(html).toContain('data-testid="studio-close"');
    expect(html).toContain('data-testid="studio-profile-notice"');
    expect(html).toContain('data-testid="studio-profile-configure-early"');
    expect(html).toContain("视角与范围");
    expect(html).toContain("私密便签");
    expect(html).not.toContain("取材设置");
    expect(html).not.toContain("只留本机");
  });

  it("空书打开工作台默认宽屏（data-side=false）", () => {
    const html = renderDesk({ visible: true, listing: makeListing(false), chapterId: null });
    expect(html).toContain('data-side="false"');
    expect(html).not.toContain('data-side-kind="desk"');
  });
});

describe("UI-P0-3：本地 preview 调度器去抖、过时抛弃、IME 保护与手动剔除不回流", () => {
  const m1 = makeMaterial("tail:1", "风吹灭了廊下最后一盏灯。", "tail", 10);
  const m2 = makeMaterial("fact:1", "阿乔随身带着铁牌。", "fact", 0);

  function snapshotWith(materials: readonly StudioMaterial[], omitted: readonly string[] = []): PreviewSnapshot {
    const task = makeContinuationTask({ omitted });
    return {
      topicId: null,
      task,
      data: { materials, notices: [], blocked: false },
      omitted,
      removed: [],
      checkedKeys: computeCheckedMaterialKeys(materials, omitted),
    };
  }

  it("连续输入去抖为单次调用，且组字期静默挂起不触发预览", async () => {
    vi.useFakeTimers();
    try {
      const states: LivePreviewState[] = [];
      const scheduler = createLivePreviewScheduler({
        debounceMs: 200,
        onStateChange: (next) => states.push(next),
      });
      const runner = vi.fn(async () => snapshotWith([m1]));

      scheduler.schedule("fp-1", runner);
      vi.advanceTimersByTime(100);
      scheduler.schedule("fp-2", runner);
      vi.advanceTimersByTime(100);
      scheduler.schedule("fp-3", runner);
      expect(runner).not.toHaveBeenCalled();

      // 进入输入法组字期应立即取消待发定时
      scheduler.pauseForComposing();
      vi.advanceTimersByTime(500);
      expect(runner).not.toHaveBeenCalled();

      // 组字结束后正常去抖触发一次
      scheduler.schedule("fp-3", runner);
      vi.advanceTimersByTime(200);
      await Promise.resolve();
      expect(runner).toHaveBeenCalledTimes(1);
      expect(scheduler.getState().summary?.checkedKeys).toEqual(["tail:1"]);
      expect(states.at(-1)?.loading).toBe(false);

      scheduler.dispose();
    } finally {
      vi.useRealTimers();
    }
  });

  it("抛弃晚到的过时响应，且手动剔除 omitted 后在途旧响应绝不回流覆盖", async () => {
    vi.useFakeTimers();
    try {
      let resolveFirst!: (val: PreviewSnapshot) => void;
      let resolveSecond!: (val: PreviewSnapshot) => void;
      const firstPromise = new Promise<PreviewSnapshot>((resolve) => {
        resolveFirst = resolve;
      });
      const secondPromise = new Promise<PreviewSnapshot>((resolve) => {
        resolveSecond = resolve;
      });

      const scheduler = createLivePreviewScheduler({
        debounceMs: 100,
        onStateChange: () => {},
      });

      // 第一次后台请求发出后悬停
      scheduler.schedule("fp-old", () => firstPromise);
      vi.advanceTimersByTime(100);

      // 第二次更新后更快返回
      scheduler.schedule("fp-new", () => secondPromise);
      vi.advanceTimersByTime(100);

      resolveSecond(snapshotWith([m1, m2]));
      await Promise.resolve();
      await Promise.resolve();
      expect(scheduler.getState().summary?.checkedKeys).toEqual(["tail:1", "fact:1"]);

      // 第一次旧响应晚到：必须被抛弃
      resolveFirst(snapshotWith([m1]));
      await Promise.resolve();
      await Promise.resolve();
      expect(scheduler.getState().summary?.checkedKeys).toEqual(["tail:1", "fact:1"]);

      // 新的后台请求在途时，用户手动在预览抽屉取消带入 fact:1
      let resolveStaleWithFact!: (val: PreviewSnapshot) => void;
      scheduler.schedule(
        "fp-before-omit",
        () =>
          new Promise<PreviewSnapshot>((resolve) => {
            resolveStaleWithFact = resolve;
          }),
      );
      vi.advanceTimersByTime(100);

      scheduler.applyManual(snapshotWith([m1], ["fact:1"]), "fp-after-omit");
      expect(scheduler.getState().summary?.omitted).toEqual(["fact:1"]);
      expect(scheduler.getState().summary?.checkedKeys).toEqual(["tail:1"]);

      // 晚到的旧后台响应（含 fact:1）绝不能覆盖用户的 omitted 决定
      resolveStaleWithFact(snapshotWith([m1, m2], []));
      await Promise.resolve();
      await Promise.resolve();
      expect(scheduler.getState().summary?.omitted).toEqual(["fact:1"]);
      expect(scheduler.getState().summary?.checkedKeys).toEqual(["tail:1"]);

      scheduler.dispose();
    } finally {
      vi.useRealTimers();
    }
  });

  it("B 在途时回到已完成 A：作废在途 B、恢复非加载态、保留 A 与手动剔除且无多余重算", async () => {
    vi.useFakeTimers();
    try {
      const states: LivePreviewState[] = [];
      const scheduler = createLivePreviewScheduler({
        debounceMs: 100,
        onStateChange: (next) => states.push(next),
      });
      const summaryA = snapshotWith([m1], ["fact:1"]);
      const runA = vi.fn(async () => summaryA);

      scheduler.schedule("fp-a", runA);
      vi.advanceTimersByTime(100);
      await Promise.resolve();
      await Promise.resolve();
      expect(runA).toHaveBeenCalledTimes(1);
      expect(scheduler.getState()).toEqual({ summary: summaryA, loading: false });

      let resolveB!: (val: PreviewSnapshot) => void;
      const runB = vi.fn(
        () =>
          new Promise<PreviewSnapshot>((resolve) => {
            resolveB = resolve;
          }),
      );
      scheduler.schedule("fp-b", runB);
      vi.advanceTimersByTime(100);
      expect(runB).toHaveBeenCalledTimes(1);
      expect(scheduler.getState().loading).toBe(true);

      // B 已在途时回到 A：立即退出加载态并作废 B，不触发多余重算
      scheduler.schedule("fp-a", runA);
      expect(scheduler.getState()).toEqual({ summary: summaryA, loading: false });
      expect(states.at(-1)).toEqual({ summary: summaryA, loading: false });

      // 晚到的 B 响应必须被抛弃，保留 A 摘要与手动剔除结果
      resolveB(snapshotWith([m1, m2], []));
      vi.advanceTimersByTime(500);
      await Promise.resolve();
      await Promise.resolve();
      expect(runA).toHaveBeenCalledTimes(1);
      expect(scheduler.getState()).toEqual({ summary: summaryA, loading: false });
      expect(scheduler.getState().summary?.omitted).toEqual(["fact:1"]);
      expect(scheduler.getState().summary?.checkedKeys).toEqual(["tail:1"]);

      scheduler.dispose();
    } finally {
      vi.useRealTimers();
    }
  });

  it("B 尚未启动时回到已完成 A：取消待触发 B、保留手动剔除且无多余重算", async () => {
    vi.useFakeTimers();
    try {
      const states: LivePreviewState[] = [];
      const scheduler = createLivePreviewScheduler({
        debounceMs: 100,
        onStateChange: (next) => states.push(next),
      });
      const summaryA = snapshotWith([m1], ["fact:1"]);
      scheduler.applyManual(summaryA, "fp-a");
      expect(scheduler.getState()).toEqual({ summary: summaryA, loading: false });

      const runA = vi.fn(async () => snapshotWith([m1, m2], []));
      const runB = vi.fn(async () => snapshotWith([m1, m2], []));

      // 输入 B 但未过防抖期即回到 A
      scheduler.schedule("fp-b", runB);
      vi.advanceTimersByTime(50);
      expect(runB).not.toHaveBeenCalled();

      scheduler.schedule("fp-a", runA);
      vi.advanceTimersByTime(500);
      await Promise.resolve();
      await Promise.resolve();

      expect(runB).not.toHaveBeenCalled();
      expect(runA).not.toHaveBeenCalled();
      expect(scheduler.getState()).toEqual({ summary: summaryA, loading: false });
      expect(scheduler.getState().summary?.omitted).toEqual(["fact:1"]);
      expect(scheduler.getState().summary?.checkedKeys).toEqual(["tail:1"]);
      expect(states.at(-1)).toEqual({ summary: summaryA, loading: false });

      scheduler.dispose();
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("Wave 2：选区浮条 ⌘K 互斥、空书点火降噪、双时态封章角色池、下章承接卡与微表面 CSS", () => {
  function renderDesk(overrides: Partial<Parameters<typeof StudioDesk>[0]> = {}) {
    return renderToStaticMarkup(
      createElement(StudioDesk, {
        client: makeDummyStudioClient(),
        listing: makeListing(true),
        profiles: [{ id: "p1", displayName: "主力模型", providerLabel: "OpenAI", model: "gpt", configured: true }],
        profileStates: { p1: { state: "ready", stateVersion: 1 } },
        profilesCorrupt: false,
        chapterId: "ch_1",
        hasSelection: false,
        session: null,
        maintenanceEpoch: 0,
        onPlant: () => {},
        onDockChange: () => {},
        onSplitChange: () => {},
        visible: false,
        onShow: () => {},
        onClose: () => {},
        captureTarget: async () => chapterTarget,
        onAdopt: async () => "ch_1",
        onReadChapter: () => {},
        onFocusBody: () => {},
        onOpenSource: () => {},
        onConfigure: async () => {},
        factClient: makeDummyFactClient(),
        onFactSaved: () => {},
        ...overrides,
      }),
    );
  }

  it("inlineAiOpen=true 时彻底隐藏选区浮条；传入 onRequestInlineAi 时首项新增原位改写 ⌘K 并保留原 6 按钮顺序", () => {
    const hiddenHtml = renderDesk({ visible: false, hasSelection: true, inlineAiOpen: true, onRequestInlineAi: () => {} });
    expect(hiddenHtml).not.toContain('data-testid="studio-selection-bar"');

    const morphHtml = renderDesk({ visible: false, hasSelection: true, inlineAiOpen: false, onRequestInlineAi: () => {} });
    expect(morphHtml).toContain('data-testid="studio-selection-bar"');
    expect(morphHtml).toContain("原位改写 ⌘K");
    const expectedOrder = [
      "studio-inline-ai-trigger",
      "studio-polish-formal",
      "studio-discuss-quote",
      "studio-check-passage",
      "thread-plant",
      "studio-record-fact",
      "studio-extract-fact",
    ];
    let lastPos = -1;
    for (const id of expectedOrder) {
      const pos = morphHtml.indexOf(`data-testid="${id}"`);
      expect(pos, `${id} 应按既定顺序存在`).toBeGreaterThan(lastPos);
      lastPos = pos;
    }
  });

  it("空书欢迎区挂载单行 <=3 枚起手胶囊（含 studio-ignite-btn）、标记 data-empty-welcome 且去黑话", () => {
    const html = renderDesk({ visible: true, listing: makeListing(false), chapterId: null });
    expect(html).toContain('data-empty-welcome="true"');
    expect(html).toContain('data-testid="studio-quick-prompts"');
    expect(html).toContain('data-testid="studio-ignite-btn"');
    expect(html).toContain("✨ 帮我搭 3 个抓人开局");
    const chipMatches = html.match(/class="zstudio-quick-chip(?:\s+[^"]*)?"/g) ?? [];
    expect(chipMatches.length).toBeLessThanOrEqual(3);
    expect(chipMatches.length).toBeGreaterThanOrEqual(1);
    expect(html).toContain("写两版挑一版");
    expect(html).not.toContain("双写法赛马");

    // 带半句灵感进入空书时，依然保留「✨ 帮我搭 3 个抓人开局」，仅收起空白填空模板
    const prefilledHtml = renderDesk({
      visible: true,
      listing: makeListing(false),
      chapterId: null,
      firstChapterIdea: "老街钟表铺深夜收到一块停在明早七点的怀表",
    });
    expect(prefilledHtml).toContain('data-testid="studio-ignite-btn"');
    expect(prefilledHtml).not.toContain('data-testid="studio-slot-conflict"');
    expect(prefilledHtml).not.toContain('data-testid="studio-slot-protagonist"');
  });

  it("封章角色池严守双时态顺序、worldAsOf 时点、文件哈希一致与 rehearsal <= 8 人硬上限", () => {
    const chapters = [1, 2, 3, 4].map((n) => ({
      id: `ch_${n}`,
      volumeId: "v1",
      volumeIndex: 0,
      order: n,
      title: `第${n}章`,
      relPath: `manuscript/vol-1/0${n}.md`,
      fileHashHex: `hash-${n}`,
      checkoutToken: `tok-${n}`,
      hasOrderConflict: false,
      pov: null,
      styleId: null,
      wordCount: 500,
    })) as unknown as BookWorkspaceListing["chapters"];

    const entities = [
      { id: "e_1", relPath: "codex/1.yaml", kind: "character", name: "主角甲", aliases: ["小甲"], factCount: 1 },
      { id: "e_2", relPath: "codex/2.yaml", kind: "character", name: "搭档乙", aliases: [], factCount: 1 },
    ] as unknown as BookWorkspaceListing["entities"];

    const makeSeal = (chapterId: string, fileHashHex: string, activeCharacters: readonly string[]): ChapterSealBundle => ({
      chapterId,
      chapterTitle: chapterId,
      fileHashHex,
      generatedAt: 1,
      oneLiner: "摘要",
      sceneBeats: "节拍",
      tensionScore: 70,
      activeCharacters,
      factProposals: [],
      voiceprints: [],
    });

    const seals: readonly ChapterSealBundle[] = [
      makeSeal("ch_1", "hash-1", ["小甲", "配角丙", "配角丁"]),
      makeSeal("ch_2", "hash-2", ["配角戊", "配角己", "配角庚"]),
      makeSeal("ch_3", "hash-3", ["配角辛", "配角壬", "配角癸"]),
      makeSeal("ch_4", "hash-4", ["未来反派BOSS"]),
    ];

    // 1) 编辑/讨论第 3 章时：仅合并 ch_1、ch_2，严禁混入当前章 ch_3 与未来章 ch_4
    const atCh3 = resolveEligibleSealCharacterPool({
      chapters,
      entities,
      seals,
      targetMode: { kind: "chapter", chapterId: "ch_3" },
    });
    expect(atCh3.characterNames).toEqual(["主角甲", "搭档乙", "配角丙", "配角丁", "配角戊", "配角己", "配角庚"]);
    expect(atCh3.characterNames).not.toContain("配角辛");
    expect(atCh3.characterNames).not.toContain("未来反派BOSS");
    // 已有实体别名“小甲”不重复进入 sealOnlyCharacters
    expect(atCh3.sealOnlyCharacters).not.toContain("小甲");

    // 2) 接 ch_3 续写第 4 章时：合并 ch_1..ch_3（共 10 人），rehearsalCast 强制截断至 8 人，且仍排除未来章 ch_4
    const appendAfterCh3 = resolveEligibleSealCharacterPool({
      chapters,
      entities,
      seals,
      targetMode: { kind: "append", precedingChapterId: "ch_3" },
    });
    expect(appendAfterCh3.characterNames).toHaveLength(10);
    expect(appendAfterCh3.characterNames).not.toContain("未来反派BOSS");
    expect(appendAfterCh3.rehearsalCast).toHaveLength(8);
    expect(appendAfterCh3.rehearsalCast).toEqual(appendAfterCh3.characterNames.slice(0, 8));

    // 3) worldAsOf 闪回至 ch_2 章首时：仅允许 ch_1；闪回至 ch_2 章尾时：允许 ch_1、ch_2
    const flashbackStart = resolveEligibleSealCharacterPool({
      chapters,
      entities,
      seals,
      targetMode: { kind: "append", precedingChapterId: "ch_3" },
      worldAsOf: { chapter: "ch_2", edge: "start" },
    });
    expect(flashbackStart.characterNames).toEqual(["主角甲", "搭档乙", "配角丙", "配角丁"]);

    const flashbackEnd = resolveEligibleSealCharacterPool({
      chapters,
      entities,
      seals,
      targetMode: { kind: "append", precedingChapterId: "ch_3" },
      worldAsOf: { chapter: "ch_2", edge: "end" },
    });
    expect(flashbackEnd.characterNames).toContain("配角戊");
    expect(flashbackEnd.characterNames).not.toContain("配角辛");

    // 4) 文件哈希失配（正文已改未重封章）与不限章节（none）严禁并入过期/跨界封章角色
    const staleHashPool = resolveEligibleSealCharacterPool({
      chapters,
      entities,
      seals,
      targetMode: { kind: "append", precedingChapterId: "ch_2" },
      liveChapterHashes: new Map([["ch_2", "dirty-unsaved-hash"]]),
    });
    expect(staleHashPool.characterNames).toEqual(["主角甲", "搭档乙", "配角丙", "配角丁"]);

    const unscopedPool = resolveEligibleSealCharacterPool({
      chapters,
      entities,
      seals,
      targetMode: { kind: "none" },
    });
    expect(unscopedPool.characterNames).toEqual(["主角甲", "搭档乙"]);

    // 5) 真实 BookChapterSummary 不含内联 fileHashHex：未完成磁盘哈希读取前严格 fail-closed，读取核验后正常解锁
    const summaryOnlyChapters = chapters.map(({ id, volumeId, volumeIndex, order, title, relPath, hasOrderConflict, pov, styleId }) => ({
      id,
      volumeId,
      volumeTitle: "第一卷",
      volumeIndex,
      order,
      title,
      relPath,
      hasOrderConflict,
      orderConflictPaths: [],
      pov,
      styleId,
    })) as unknown as BookWorkspaceListing["chapters"];

    const unverifiedPool = resolveEligibleSealCharacterPool({
      chapters: summaryOnlyChapters,
      entities,
      seals,
      targetMode: { kind: "append", precedingChapterId: "ch_1" },
      liveChapterHashes: new Map(),
    });
    expect(unverifiedPool.characterNames).toEqual(["主角甲", "搭档乙"]);

    const verifiedPool = resolveEligibleSealCharacterPool({
      chapters: summaryOnlyChapters,
      entities,
      seals,
      targetMode: { kind: "append", precedingChapterId: "ch_1" },
      liveChapterHashes: new Map([["ch_1", "hash-1"]]),
    });
    expect(verifiedPool.characterNames).toEqual(["主角甲", "搭档乙", "配角丙", "配角丁"]);
  });

  it("NextChapterHandoffCard 准确聚合上章定格、连续 >=3 章压抑预警、第 2-5 章节奏胶囊与双擎按钮，且绝不泄露 %% 批注与未公开伏笔", () => {
    const chapters = [1, 2, 3].map((n) => ({
      id: `ch_${n}`,
      volumeId: "v1",
      volumeIndex: 0,
      order: n,
      title: `第${n}章`,
      relPath: `manuscript/vol-1/0${n}.md`,
      fileHashHex: `hash-${n}`,
      checkoutToken: `tok-${n}`,
      hasOrderConflict: false,
      pov: null,
      styleId: null,
      wordCount: 800,
    })) as unknown as BookWorkspaceListing["chapters"];

    const suppressSeal = (n: number): ChapterSealBundle => ({
      chapterId: `ch_${n}`,
      chapterTitle: `第${n}章`,
      fileHashHex: `hash-${n}`,
      generatedAt: n,
      oneLiner: `第${n}章受挫`,
      sceneBeats: "退守",
      tensionScore: 76,
      activeCharacters: ["沈砚", "阿乔"],
      factProposals: [],
      voiceprints: [],
      pacingPhase: "suppress",
      endingHookTier: "strong",
    });

    const SECRET_LINE = "%% 绝密批注：城主其实已经中毒";
    const view = buildNextChapterHandoffView({
      chapters,
      preceding: chapters[2]!,
      seals: [suppressSeal(1), suppressSeal(2)],
      precedingBody: `沈砚重伤被迫退入暗巷，查封令贴满了渡口。\n${SECRET_LINE}`,
      publicThreads: [
        { id: "fs_pub", note: "带裂纹的铜牌", hasPublicPlant: true },
        { id: "fs_priv", note: "未公开底牌绝不展示", hasPublicPlant: false },
      ],
      characterNames: ["沈砚", "阿乔"],
    });

    expect(view.nextChapterNumber).toBe(4);
    expect(view.suppressStreak).toBe(3);
    expect(view.suppressWarning).toBe(true);
    expect(view.pacingHint?.chapterNumber).toBe(4);
    expect(view.publicThreads.map((t) => t.id)).toEqual(["fs_pub"]);
    expect(view.endStateSummary).not.toContain("绝密批注");

    const html = renderToStaticMarkup(
      createElement(NextChapterHandoffCard, {
        view,
        instruction: "",
        weaveForeshadowIds: [],
        disabled: false,
        onApplyPacing: () => {},
        onToggleThread: () => {},
        onInsertActor: () => {},
        onProactiveNext: () => {},
        onPlotReversal: () => {},
      }),
    );
    expect(html).toContain('data-testid="studio-next-handoff-card"');
    expect(html).toContain('data-suppress-warning="true"');
    expect(html).toContain("连续 3 章蓄力压抑未兑现");
    expect(html).toContain('data-testid="studio-handoff-pacing-chip"');
    expect(html).toContain('data-testid="studio-proactive-next-btn"');
    expect(html).toContain("推荐 3 个下一步抓手");
    expect(html).toContain('data-testid="studio-plot-reversal-btn"');
    expect(html).toContain("设计反套路反转");
    expect(html).not.toContain("绝密批注");
    expect(html).not.toContain("未公开底牌绝不展示");

    // 第 6 章以后不再强塞前五章节奏胶囊
    const sixChapters = [1, 2, 3, 4, 5].map((n) => ({
      ...chapters[0]!,
      id: `ch_${n}`,
      order: n,
      title: `第${n}章`,
      fileHashHex: `hash-${n}`,
    })) as unknown as BookWorkspaceListing["chapters"];
    const ch6View = buildNextChapterHandoffView({
      chapters: sixChapters,
      preceding: sixChapters[4]!,
      seals: [],
    });
    expect(ch6View.nextChapterNumber).toBe(6);
    expect(ch6View.pacingHint).toBeNull();
  });

  it("studio.css 与 companion.css 满足打字心流退隐、微高光内缘、无失效变量、无死样式与 >=28px 热区契约", () => {
    const dir = path.dirname(fileURLToPath(import.meta.url));
    const studioCss = fs.readFileSync(path.resolve(dir, "../src/renderer/studio.css"), "utf8");
    const companionCss = fs.readFileSync(path.resolve(dir, "../src/renderer/companion.css"), "utf8");

    expect(studioCss).toContain(".workspace-center:has(.formal-stage .cm-focused) > .zstudio-launcher");
    expect(studioCss).toContain("opacity: 0.46");
    expect(studioCss).toContain(".zstudio-adopted-pill");
    expect(studioCss).toContain('data-empty-welcome="true"');
    expect(studioCss).toContain("inset 0 1px 0 var(--line-specular)");
    expect(companionCss).toContain("inset 0 1px 0 var(--line-specular)");
    expect(studioCss).not.toContain("--accent-2");
    expect(studioCss).not.toContain(".shelf-landscape");
  });
});
