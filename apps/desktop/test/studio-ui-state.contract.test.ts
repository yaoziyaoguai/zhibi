import { describe, expect, it } from "vitest";
import type {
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
import { createNewButtonLabel } from "../src/renderer/BookShelf.js";
import { companionMaterialStatus, countCompanionMaterials } from "../src/renderer/Companion.js";
import {
  classifyRunRecovery,
  describeEmptyPreview,
  formatRunSummary,
  isRecoveryCardVisible,
  resolveMatrixNavigation,
  shouldSuppressTopError,
} from "../src/renderer/StudioDesk.js";
import {
  directionCardState,
  handoffQuotes,
  latestMatrixMessage,
  partitionHandoffTail,
  resolveDiscussionScrollTarget,
} from "../src/renderer/StudioNotes.js";
import { formatUsageBrief, formatUsageDetail, hasKnownUsage } from "../src/renderer/StudioProgress.js";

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
