import type { FirstChapterSource } from "./onboarding-state.js";
import type { ChapterSession } from "./chapter-session.js";

export type { FirstChapterSource };

export type FirstChapterStepId = "opening" | "turn" | "ending" | "revise";

export interface FirstChapterStepSpec {
  readonly id: FirstChapterStepId;
  readonly index: number;
  readonly label: string;
  readonly prompt: string;
  readonly nextLabel: string | null;
}

export type FirstChapterViewState = ChapterSession["view"]["state"];

export interface FirstChapterSaveIssue {
  readonly state: "conflict" | "failed" | "indeterminate";
  readonly message: string;
  readonly saveId: string | null;
}

export interface FirstChapterSessionViewLike {
  readonly state: FirstChapterViewState;
  readonly editSeq: number;
  readonly frozen: boolean;
  readonly composing: boolean;
  readonly connected: boolean;
  readonly title: string;
  readonly titleRequired: boolean;
  readonly unsaved: boolean;
  readonly issue: FirstChapterSaveIssue | null;
  readonly currentDraft: boolean;
  readonly draftError: string | null;
}

export interface FirstChapterSessionSnapshot {
  readonly sessionId: string;
  readonly chapterId: string;
  readonly mountId: string;
  readonly relPath: string;
  readonly body: string;
  readonly view: FirstChapterSessionViewLike;
}

export interface FirstChapterCompletionRecord {
  readonly sessionId: string;
  readonly chapterId: string;
  readonly mountId: string;
  readonly editSeq: number;
  readonly semanticBody: string;
}

export interface FirstChapterProgressState {
  readonly source: FirstChapterSource;
  readonly sessionId: string;
  readonly chapterId: string;
  readonly mountId: string;
  readonly stepIndex: number;
  /** 进入每一步时的原始正文快照，用于区分“只敲了空白”与“完全未动”。 */
  readonly stepRawBaselines: readonly string[];
  /** 进入每一步时的语义正文快照（仅比较文字和数字），用于防止连点跳步或回撤混过。 */
  readonly stepSemanticBaselines: readonly string[];
  /** 进入当前步时的章题，用于识别“仅修改了章题”。 */
  readonly stepBaselineTitle: string;
  /** 当前步是否曾产生过真实正文改动，用于区分“尚未动笔”与“已撤销回原样/空稿”。 */
  readonly hadMeaningfulEditInStep: boolean;
  readonly completed: boolean;
  /** 完成确认时绑定的章节、挂载、编辑序号与语义正文；后续发生任何改动或保存异常即失效。 */
  readonly completedAt: FirstChapterCompletionRecord | null;
}

export type FirstChapterBlocker =
  | "none"
  | "chapter_mismatch"
  | "composing"
  | "frozen"
  | "disconnected"
  | "save_conflict"
  | "save_failed"
  | "save_indeterminate"
  | "title_required"
  | "reverted_empty"
  | "reverted_baseline"
  | "whitespace_only"
  | "title_only"
  | "awaiting_edit"
  | "unsaved_dirty"
  | "saving"
  | "not_saved_here";

export type FirstChapterTone = "ready" | "info" | "warn" | "error";

export interface FirstChapterEvaluation {
  readonly steps: readonly FirstChapterStepSpec[];
  readonly step: FirstChapterStepSpec;
  readonly isLastStep: boolean;
  readonly sameChapter: boolean;
  readonly hasSemanticBody: boolean;
  readonly stepBodyChanged: boolean;
  readonly isDurablySaved: boolean;
  readonly canAdvance: boolean;
  readonly canFinish: boolean;
  readonly blocker: FirstChapterBlocker;
  readonly tone: FirstChapterTone;
  readonly statusMessage: string;
}

export const MANUAL_FIRST_CHAPTER_STEPS: readonly FirstChapterStepSpec[] = [
  {
    id: "opening",
    index: 0,
    label: "起笔",
    prompt: "谁正在做什么？写下第一句，让读者看见这一幕。",
    nextLabel: "写变化",
  },
  {
    id: "turn",
    index: 1,
    label: "变化",
    prompt: "什么事打乱了原来的计划？写下人物的反应。",
    nextLabel: "写结尾",
  },
  {
    id: "ending",
    index: 2,
    label: "收尾",
    prompt: "这一刻，人物做了什么决定？用一个动作或一句话收尾。",
    nextLabel: null,
  },
] as const;

export const ADOPTED_FIRST_CHAPTER_STEPS: readonly FirstChapterStepSpec[] = [
  {
    id: "revise",
    index: 0,
    label: "改一句",
    prompt: "读一遍初稿，亲手改一句，让它更像你写的。",
    nextLabel: null,
  },
] as const;

const IGNORABLE_WHITESPACE_RE = /[\s\p{Cf}]+/gu;

export function firstChapterSteps(source: FirstChapterSource): readonly FirstChapterStepSpec[] {
  return source === "manual" ? MANUAL_FIRST_CHAPTER_STEPS : ADOPTED_FIRST_CHAPTER_STEPS;
}

/** 去掉全部空白字符与零宽不可见字符后的正文语义文本；不设硬字数门槛。 */
export function semanticBodyText(body: string): string {
  return body.replace(IGNORABLE_WHITESPACE_RE, "");
}

// 只改排版或标点不算写完新的一段，正文原文始终留在编辑器里。
function stepContent(body: string): string {
  return body.replace(/[^\p{L}\p{N}\p{M}]+/gu, "");
}

export function hasSemanticBodyText(body: string): boolean {
  return /[\p{L}\p{N}]/u.test(body);
}

export function hasMeaningfulBodyChange(baselineBody: string, currentBody: string): boolean {
  return hasSemanticBodyText(currentBody) && stepContent(currentBody) !== stepContent(baselineBody);
}

export function readChapterSessionSnapshot(session: ChapterSession): FirstChapterSessionSnapshot {
  const view = session.view;
  const doc = session.document;
  return {
    sessionId: session.id,
    chapterId: doc.id,
    mountId: doc.mountId,
    relPath: doc.relPath,
    body: session.confirmedBody,
    view: {
      state: view.state,
      editSeq: view.editSeq,
      frozen: view.frozen,
      composing: view.composing,
      connected: view.connected,
      title: view.title,
      titleRequired: view.titleRequired,
      unsaved: view.unsaved,
      issue: view.issue,
      currentDraft: view.currentDraft,
      draftError: view.draftError,
    },
  };
}

function sameSaveIssue(a: FirstChapterSaveIssue | null, b: FirstChapterSaveIssue | null): boolean {
  if (a === b) return true;
  if (a === null || b === null) return false;
  return a.state === b.state && a.message === b.message && a.saveId === b.saveId;
}

/** 供 useSyncExternalStore 缓存快照比对，避免每次读取 session.view 生成新对象导致循环渲染。 */
export function sameSessionSnapshot(
  a: FirstChapterSessionSnapshot,
  b: FirstChapterSessionSnapshot,
): boolean {
  return (
    a.sessionId === b.sessionId &&
    a.chapterId === b.chapterId &&
    a.mountId === b.mountId &&
    a.relPath === b.relPath &&
    a.body === b.body &&
    a.view.state === b.view.state &&
    a.view.editSeq === b.view.editSeq &&
    a.view.frozen === b.view.frozen &&
    a.view.composing === b.view.composing &&
    a.view.connected === b.view.connected &&
    a.view.title === b.view.title &&
    a.view.titleRequired === b.view.titleRequired &&
    a.view.unsaved === b.view.unsaved &&
    a.view.currentDraft === b.view.currentDraft &&
    a.view.draftError === b.view.draftError &&
    sameSaveIssue(a.view.issue, b.view.issue)
  );
}

export function createFirstChapterProgress(
  source: FirstChapterSource,
  snapshot: FirstChapterSessionSnapshot,
): FirstChapterProgressState {
  return {
    source,
    sessionId: snapshot.sessionId,
    chapterId: snapshot.chapterId,
    mountId: snapshot.mountId,
    stepIndex: 0,
    stepRawBaselines: [snapshot.body],
    stepSemanticBaselines: [stepContent(snapshot.body)],
    stepBaselineTitle: snapshot.view.title,
    hadMeaningfulEditInStep: false,
    completed: false,
    completedAt: null,
  };
}

function isSameChapter(
  progress: FirstChapterProgressState,
  snapshot: FirstChapterSessionSnapshot,
): boolean {
  return (
    snapshot.sessionId === progress.sessionId &&
    snapshot.chapterId === progress.chapterId &&
    snapshot.mountId === progress.mountId
  );
}

function isSnapshotDurablySaved(
  sameChapter: boolean,
  snapshot: FirstChapterSessionSnapshot,
): boolean {
  return (
    sameChapter &&
    snapshot.view.state === "saved" &&
    !snapshot.view.unsaved &&
    snapshot.view.connected &&
    !snapshot.view.composing &&
    !snapshot.view.frozen &&
    !snapshot.view.titleRequired &&
    snapshot.view.issue === null
  );
}

/** 校验已确认的完成态是否仍与当前章节、编辑序号及真实保存状态一致。 */
export function isCompletionStillValid(
  progress: FirstChapterProgressState,
  snapshot: FirstChapterSessionSnapshot,
): boolean {
  if (!progress.completed || progress.completedAt === null) return false;
  const record = progress.completedAt;
  const sameChapter =
    isSameChapter(progress, snapshot) &&
    snapshot.sessionId === record.sessionId &&
    snapshot.chapterId === record.chapterId &&
    snapshot.mountId === record.mountId;
  if (!sameChapter) return false;
  if (snapshot.view.editSeq !== record.editSeq) return false;
  const currentSemantic = semanticBodyText(snapshot.body);
  if (currentSemantic.length === 0 || currentSemantic !== record.semanticBody) return false;
  return isSnapshotDurablySaved(true, snapshot);
}

function invalidateStaleCompletion(
  progress: FirstChapterProgressState,
  snapshot: FirstChapterSessionSnapshot,
): FirstChapterProgressState {
  if (!progress.completed || isCompletionStillValid(progress, snapshot)) {
    return progress;
  }
  return {
    ...progress,
    completed: false,
    completedAt: null,
    hadMeaningfulEditInStep: true,
  };
}

export function observeFirstChapterProgress(
  progress: FirstChapterProgressState,
  snapshot: FirstChapterSessionSnapshot,
): FirstChapterProgressState {
  const active = invalidateStaleCompletion(progress, snapshot);
  if (active.completed || active.hadMeaningfulEditInStep) return active;
  if (!isSameChapter(active, snapshot) || snapshot.view.composing) return active;
  const currentSemantic = stepContent(snapshot.body);
  if (!hasSemanticBodyText(currentSemantic) || active.stepSemanticBaselines.includes(currentSemantic)) {
    return active;
  }
  return { ...active, hadMeaningfulEditInStep: true };
}

export function evaluateFirstChapterProgress(
  progress: FirstChapterProgressState,
  snapshot: FirstChapterSessionSnapshot,
): FirstChapterEvaluation {
  const effective = invalidateStaleCompletion(progress, snapshot);
  const steps = firstChapterSteps(effective.source);
  const clampedIndex = Math.max(0, Math.min(effective.stepIndex, steps.length - 1));
  const step = steps[clampedIndex]!;
  const isLastStep = clampedIndex === steps.length - 1;
  const sameChapter = isSameChapter(effective, snapshot);

  const currentSemantic = stepContent(snapshot.body);
  const hasSemanticBody = hasSemanticBodyText(currentSemantic);
  const currentRawBaseline = effective.stepRawBaselines[clampedIndex] ?? "";
  const currentSemanticBaseline = effective.stepSemanticBaselines[clampedIndex] ?? "";
  const matchesAnyBaseline = effective.stepSemanticBaselines.includes(currentSemantic);
  const stepBodyChanged = sameChapter && hasSemanticBody && !matchesAnyBaseline;

  const whitespaceOnlyChange =
    sameChapter &&
    snapshot.body !== currentRawBaseline &&
    currentSemantic === currentSemanticBaseline;
  const titleOnlyChange =
    sameChapter &&
    !stepBodyChanged &&
    snapshot.view.title !== effective.stepBaselineTitle;
  const revertedToEmpty =
    sameChapter &&
    !hasSemanticBody &&
    (effective.hadMeaningfulEditInStep || currentSemanticBaseline.length > 0);
  const revertedToBaseline =
    sameChapter &&
    hasSemanticBody &&
    matchesAnyBaseline &&
    effective.hadMeaningfulEditInStep;

  const isDurablySaved = isSnapshotDurablySaved(sameChapter, snapshot);

  const canAdvance =
    !effective.completed &&
    sameChapter &&
    !isLastStep &&
    stepBodyChanged &&
    !snapshot.view.composing &&
    !snapshot.view.frozen;

  const canFinish =
    !effective.completed &&
    sameChapter &&
    isLastStep &&
    stepBodyChanged &&
    hasSemanticBody &&
    isDurablySaved;

  const { blocker, tone, statusMessage } = resolveStatus({
    progress: effective,
    snapshot,
    step,
    isLastStep,
    sameChapter,
    stepBodyChanged,
    whitespaceOnlyChange,
    titleOnlyChange,
    revertedToEmpty,
    revertedToBaseline,
    canFinish,
  });

  return {
    steps,
    step,
    isLastStep,
    sameChapter,
    hasSemanticBody,
    stepBodyChanged,
    isDurablySaved,
    canAdvance,
    canFinish,
    blocker,
    tone,
    statusMessage,
  };
}

function resolveStatus(input: {
  readonly progress: FirstChapterProgressState;
  readonly snapshot: FirstChapterSessionSnapshot;
  readonly step: FirstChapterStepSpec;
  readonly isLastStep: boolean;
  readonly sameChapter: boolean;
  readonly stepBodyChanged: boolean;
  readonly whitespaceOnlyChange: boolean;
  readonly titleOnlyChange: boolean;
  readonly revertedToEmpty: boolean;
  readonly revertedToBaseline: boolean;
  readonly canFinish: boolean;
}): {
  readonly blocker: FirstChapterBlocker;
  readonly tone: FirstChapterTone;
  readonly statusMessage: string;
} {
  const {
    progress,
    snapshot,
    step,
    isLastStep,
    sameChapter,
    stepBodyChanged,
    whitespaceOnlyChange,
    titleOnlyChange,
    revertedToEmpty,
    revertedToBaseline,
    canFinish,
  } = input;

  if (progress.completed) {
    return {
      blocker: "none",
      tone: "ready",
      statusMessage: "第一章已保存。",
    };
  }

  if (!sameChapter) {
    return {
      blocker: "chapter_mismatch",
      tone: "warn",
      statusMessage: "当前已离开本章，请回到第一章再继续。",
    };
  }

  const issue = snapshot.view.issue;
  if (issue !== null) {
    if (issue.state === "conflict") {
      return {
        blocker: "save_conflict",
        tone: "error",
        statusMessage: "书稿在别处改过。先比较两份稿子，再决定怎样保存。",
      };
    }
    if (issue.state === "indeterminate") {
      return {
        blocker: "save_indeterminate",
        tone: "warn",
        statusMessage: "上次保存结果待核对，请先在下方确认后再完成。",
      };
    }
    return {
      blocker: "save_failed",
      tone: "error",
      statusMessage: "正式稿保存失败，请查看下方提示并重新保存。",
    };
  }

  if (!snapshot.view.connected || snapshot.view.state === "disconnected") {
    return {
      blocker: "disconnected",
      tone: "error",
      statusMessage: "与书稿的连接已断开。请重新连接并保存。",
    };
  }

  if (snapshot.view.composing || snapshot.view.state === "composition") {
    return {
      blocker: "composing",
      tone: "info",
      statusMessage: "确认输入的文字后再继续。",
    };
  }

  if (snapshot.view.frozen) {
    return {
      blocker: "frozen",
      tone: "info",
      statusMessage: "当前章节正在切换，请稍候。",
    };
  }

  if (!stepBodyChanged) {
    if (revertedToEmpty) {
      return {
        blocker: "reverted_empty",
        tone: "warn",
        statusMessage:
          progress.source === "adopted"
            ? "正文已清空，请重新写下内容并保存后再完成。"
            : "正文已清空，请先在下方写下内容再继续。",
      };
    }
    if (revertedToBaseline) {
      return {
        blocker: "reverted_baseline",
        tone: "warn",
        statusMessage:
          progress.source === "adopted"
            ? "已恢复到刚采用的原文。试着换一个词。"
            : "已撤销这一处改动。再写一句试试。",
      };
    }
    if (whitespaceOnlyChange) {
      return {
        blocker: "whitespace_only",
        tone: "info",
        statusMessage: "试着写一句正文。只改空白或标点还不能继续。",
      };
    }
    if (titleOnlyChange) {
      return {
        blocker: "title_only",
        tone: "info",
        statusMessage:
          progress.source === "adopted"
            ? "章题已改，还需要在下方正文里亲手改一句。"
            : "章题已改。接着写一句正文。",
      };
    }
    return {
      blocker: "awaiting_edit",
      tone: "info",
      statusMessage:
        progress.source === "adopted"
          ? "试着换一个词，或改一行对白。"
          : isLastStep
            ? "写好结尾，正文会自动保存。"
            : `在下方写好这一段，再点「${step.nextLabel}」。`,
    };
  }

  if (!isLastStep) {
    return {
      blocker: "none",
      tone: "ready",
      statusMessage: `可以接着写，准备好再点「${step.nextLabel}」。`,
    };
  }

  if (snapshot.view.titleRequired) {
    return {
      blocker: "title_required",
      tone: "warn",
      statusMessage: "先补上章题，正文就能保存了。",
    };
  }

  if (snapshot.view.state === "saving") {
    return {
      blocker: "saving",
      tone: "info",
      statusMessage: "正在保存…",
    };
  }

  if (snapshot.view.state === "dirty" || snapshot.view.unsaved) {
    return {
      blocker: "unsaved_dirty",
      tone: "warn",
      statusMessage: "正在等待自动保存，也可以按 ⌘S。",
    };
  }

  if (!canFinish) {
    return {
      blocker: "not_saved_here",
      tone: "warn",
      statusMessage: "改动还没保存。请点「保存」或按 ⌘S。",
    };
  }

  return {
    blocker: "none",
    tone: "ready",
    statusMessage: "正文已保存。读过满意，就可以完成第一章了。",
  };
}

export function advanceFirstChapterProgress(
  progress: FirstChapterProgressState,
  snapshot: FirstChapterSessionSnapshot,
): FirstChapterProgressState {
  const evaluated = evaluateFirstChapterProgress(progress, snapshot);
  if (!evaluated.canAdvance) return progress;
  const nextIndex = progress.stepIndex + 1;
  return {
    ...progress,
    stepIndex: nextIndex,
    stepRawBaselines: [...progress.stepRawBaselines.slice(0, nextIndex), snapshot.body],
    stepSemanticBaselines: [
      ...progress.stepSemanticBaselines.slice(0, nextIndex),
      stepContent(snapshot.body),
    ],
    stepBaselineTitle: snapshot.view.title,
    hadMeaningfulEditInStep: false,
  };
}

export function completeFirstChapterProgress(
  progress: FirstChapterProgressState,
  snapshot: FirstChapterSessionSnapshot,
): FirstChapterProgressState {
  const effective = invalidateStaleCompletion(progress, snapshot);
  const evaluated = evaluateFirstChapterProgress(effective, snapshot);
  if (!evaluated.canFinish) return effective;
  return {
    ...effective,
    completed: true,
    completedAt: {
      sessionId: snapshot.sessionId,
      chapterId: snapshot.chapterId,
      mountId: snapshot.mountId,
      editSeq: snapshot.view.editSeq,
      semanticBody: semanticBodyText(snapshot.body),
    },
  };
}
