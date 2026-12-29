/**
 * UI-P0-3：统一任务组装、实时本地参考摘要、空接续检测与发送前严格复核逻辑。
 * 纯函数设计，保证后台去抖预览、显式预览与一键发送共用同一套任务与安全边界。
 */
import type { CreativeLens } from "../shared/creative-lenses.js";
import {
  polishLabels,
  type BriefRevision,
  type DecisionRef,
  type ExactSpan,
  type HookArchetype,
  type NarrativeCraftMode,
  type Polish,
  type RaceVariant,
  type ReviewMode,
  type SceneChoice,
  type StudioCandidate,
  type StudioMaterial,
  type StudioMessage,
  type StudioOpinion,
  type StudioPreview,
  type StudioTaskInput,
  type StudioTopic,
  type WritingTarget,
} from "../shared/studio-contract.js";
import { countCompanionMaterials } from "./Companion.js";
import type { StudioSource } from "./StudioNotes.js";

export interface TaskAssemblyInput {
  readonly topic: StudioTopic | null;
  readonly intent: "discuss" | "draft" | "revise" | "review";
  readonly instruction: string;
  readonly target: WritingTarget | null;
  readonly profileId: string;
  readonly profileVersion: number | undefined;
  readonly audition: boolean;
  readonly continuing: boolean;
  readonly allowDraft: boolean;
  readonly matrix: boolean;
  readonly weaveForeshadowIds?: readonly string[];
  readonly readerJury?: boolean;
  readonly unstuck?: boolean;
  readonly craftMode?: NarrativeCraftMode;
  readonly hookArchetype?: HookArchetype;
  readonly raceVariant?: RaceVariant;
  readonly raceGroupId?: string;
  readonly deepMode?: true;
  readonly rehearsal?: readonly string[];
  readonly restricted: boolean;
  readonly polish: Polish | undefined;
  readonly useCurrent: boolean;
  readonly changedDirection: boolean;
  readonly decisions: readonly DecisionRef[];
  readonly taskFocus: {
    readonly candidate?: StudioCandidate;
    readonly parents?: readonly StudioCandidate[];
    readonly span?: ExactSpan;
    readonly microPolish?: true;
    readonly craftMode?: NarrativeCraftMode;
    readonly hookArchetype?: HookArchetype;
    readonly opinion?: StudioOpinion;
    readonly reviewMode?: ReviewMode;
  } | null;
  readonly reply: StudioMessage | undefined;
  readonly optionReply: StudioMessage | undefined;
  readonly canUseLenses: boolean;
  readonly lensChoice: readonly CreativeLens[] | undefined;
  readonly sources: readonly StudioSource[];
  readonly scene: SceneChoice;
  readonly pickup?: string;
  readonly omitted?: readonly string[];
}

export interface InstructionResolveInput {
  readonly instruction: string;
  readonly intent: "discuss" | "draft" | "revise" | "review";
  readonly audition: boolean;
  readonly continuing: boolean;
  readonly polish: Polish | undefined;
  readonly craftMode?: NarrativeCraftMode;
  readonly hookArchetype?: HookArchetype;
  readonly hasBriefOrDecisions: boolean;
  readonly taskFocus: {
    readonly parents?: readonly StudioCandidate[];
    readonly opinion?: StudioOpinion;
    readonly reviewMode?: ReviewMode;
    readonly craftMode?: NarrativeCraftMode;
    readonly hookArchetype?: HookArchetype;
  } | null;
  readonly allowEmpty?: boolean;
}

const HOOK_ARCHETYPE_PROMPTS: Readonly<Record<HookArchetype, string>> = {
  suspense_question: "悬念未决",
  imminent_crisis: "危机降临",
  cognitive_reversal: "认知颠覆",
  temptation_secret: "利益诱惑",
  identity_glimpse: "身份线索半露",
};

function resolveCraftDefaultInstruction(
  craftMode: NarrativeCraftMode,
  intent: "discuss" | "draft" | "revise" | "review",
  hookArchetype?: HookArchetype,
): string {
  switch (craftMode) {
    case "story_ignite":
      return "帮我构思三个抓人的第一章开局方案。";
    case "proactive_next":
      return "帮我设计三个贴合前文期待的下一步剧情抓手。";
    case "plot_reversal":
      return intent === "revise"
        ? "在这段埋入合理的反套路反转伏线，保留人物口吻与视角边界。"
        : "帮我设计三个有前文依据的反套路反转方案。";
    case "opening_grab":
      return "强化这段开篇抓手，用当场动作、反差细节和迫切处境抓住读者。";
    case "chapter_hook":
      if (intent === "discuss") {
        return "帮我设计三个抓人的章末断章钩子方案。";
      }
      return hookArchetype !== undefined
        ? `改写这段章末收尾，按「${HOOK_ARCHETYPE_PROMPTS[hookArchetype]}」留出断章钩子，停在局势未决处。`
        : "改写这段章末收尾，去掉平淡总结，停在动作悬念或局势变化处留出断章钩子。";
  }
}

/** 唯一指令文本解析规则：供后台预览、显式预览与实际发送共用。 */
export function resolveStudioInstruction(input: InstructionResolveInput): string {
  if (input.instruction.trim().length > 0) return input.instruction;
  if (input.audition) return "按当前选择试写同一场面。";
  const activeCraftMode = input.craftMode ?? input.taskFocus?.craftMode;
  const activeHookArchetype = input.hookArchetype ?? input.taskFocus?.hookArchetype;
  if (activeCraftMode !== undefined) {
    return resolveCraftDefaultInstruction(activeCraftMode, input.intent, activeHookArchetype);
  }
  if (input.continuing && input.intent === "draft") return "继续";
  if (input.taskFocus?.opinion !== undefined) return "只对照这条审稿意见，修改指定范围的文字。";
  if (input.intent === "revise" && input.polish !== undefined) {
    return `对指定选区进行${polishLabels[input.polish]}。`;
  }
  if (input.intent === "review") {
    return input.taskFocus?.reviewMode === "continuity"
      ? "核对连续性，引用可查证的前文原句。"
      : "请以读者的角度指出具体的阅读问题。";
  }
  if (input.taskFocus?.parents?.length === 1) {
    return "在相同目标与创作要求下另写一版，提供不同的叙事选择。";
  }
  if (input.intent === "draft" && input.hasBriefOrDecisions) {
    return "按本次已选的方向与场景顺序写成完整章节。";
  }
  if (input.allowEmpty) return "";
  throw new Error("请先写下这次想说的话。");
}

function sameDestinationTarget(a: WritingTarget, b: WritingTarget): boolean {
  if (a.kind === "append" && b.kind === "append") {
    return (
      a.volumeId === b.volumeId &&
      a.previous?.chapterId === b.previous?.chapterId &&
      a.previous?.fileHashHex === b.previous?.fileHashHex &&
      a.title === b.title
    );
  }
  return (
    a.kind === "chapter" &&
    b.kind === "chapter" &&
    a.chapterId === b.chapterId &&
    a.fileHashHex === b.fileHashHex &&
    a.span?.from === b.span?.from &&
    a.span?.to === b.span?.to &&
    a.cursor === b.cursor
  );
}

/** 严格判断两个 WritingTarget 是否指向同一份精确版本与范围（含哈希、检出令牌、选区与前章）。 */
export function sameExactWritingTarget(a: WritingTarget | null, b: WritingTarget | null): boolean {
  if (a === null || b === null) return a === b;
  if (a.kind !== b.kind) return false;
  if (a.kind === "append" && b.kind === "append") {
    return (
      a.volumeId === b.volumeId &&
      a.title === b.title &&
      a.authorTitle === b.authorTitle &&
      (a.previous === null && b.previous === null
        ? true
        : a.previous !== null &&
          b.previous !== null &&
          a.previous.chapterId === b.previous.chapterId &&
          a.previous.fileHashHex === b.previous.fileHashHex &&
          a.previous.checkoutToken === b.previous.checkoutToken)
    );
  }
  if (a.kind === "chapter" && b.kind === "chapter") {
    const sameSpan =
      a.span === null && b.span === null
        ? true
        : a.span !== null &&
          b.span !== null &&
          a.span.from === b.span.from &&
          a.span.to === b.span.to &&
          a.span.quote === b.span.quote &&
          a.span.prefix === b.span.prefix &&
          a.span.suffix === b.span.suffix;
    return (
      a.chapterId === b.chapterId &&
      a.fileHashHex === b.fileHashHex &&
      a.checkoutToken === b.checkoutToken &&
      a.editSessionId === b.editSessionId &&
      a.editSeq === b.editSeq &&
      a.cursor === b.cursor &&
      sameSpan
    );
  }
  return false;
}

/** 合并后的唯一任务组装函数：后台本地预览、显式预览与一键发送严格共用同一套结构。 */
export function assembleStudioTask(input: TaskAssemblyInput): StudioTaskInput {
  const {
    topic,
    intent,
    instruction,
    target,
    profileId,
    profileVersion,
    audition,
    continuing,
    allowDraft,
    matrix,
    weaveForeshadowIds,
    readerJury,
    unstuck,
    craftMode,
    hookArchetype,
    raceVariant,
    raceGroupId,
    deepMode,
    rehearsal,
    restricted,
    polish,
    useCurrent,
    changedDirection,
    decisions,
    taskFocus,
    reply,
    optionReply,
    canUseLenses,
    lensChoice,
    sources,
    scene,
    pickup,
    omitted,
  } = input;

  const selection = taskFocus?.span;
  const hasReviseSpan = selection !== undefined || (target?.kind === "chapter" && target.span !== null);
  const plainDiscuss = intent === "discuss" && !matrix && !audition && !allowDraft && !unstuck;
  const rawCraftMode = craftMode ?? taskFocus?.craftMode;
  const rawHookArchetype = hookArchetype ?? taskFocus?.hookArchetype;
  const activeCraftMode: NarrativeCraftMode | undefined =
    rawCraftMode === undefined
      ? undefined
      : (rawCraftMode === "story_ignite" || rawCraftMode === "proactive_next")
        ? (plainDiscuss ? rawCraftMode : undefined)
        : rawCraftMode === "opening_grab"
          ? (intent === "revise" && !unstuck && hasReviseSpan ? rawCraftMode : undefined)
          : (rawCraftMode === "chapter_hook" || rawCraftMode === "plot_reversal")
            ? (((intent === "revise" && !unstuck && hasReviseSpan) || plainDiscuss) ? rawCraftMode : undefined)
            : undefined;
  const activeHookArchetype: HookArchetype | undefined =
    activeCraftMode === "chapter_hook" ? rawHookArchetype : undefined;
  const activeContinuation = continuing && intent === "draft";
  const includeContextId =
    !activeContinuation &&
    intent === "draft" &&
    taskFocus === null &&
    reply !== undefined &&
    (reply.target === null || (target !== null && sameDestinationTarget(reply.target, target)));

  const task: StudioTaskInput & {
    readonly deepMode?: true;
    readonly rehearsal?: readonly string[];
  } = {
    expectedRevision: topic === null ? 0 : topic.revision,
    intent,
    instruction,
    target,
    profileId,
    ...(profileVersion === undefined ? {} : { profileVersion }),
    ...(audition ? { audition: true } : {}),
    ...(activeContinuation ? { continuation: true } : {}),
    decisions,
    ...(useCurrent && changedDirection ? { useCurrent: true } : {}),
    ...(intent === "revise" && polish !== undefined ? { polish } : {}),
    ...(intent === "revise" && taskFocus?.microPolish === true && hasReviseSpan ? { microPolish: true } : {}),
    ...(restricted ? { restricted: true } : {}),
    ...(matrix && intent === "discuss" ? { matrix: true } : {}),
    ...(weaveForeshadowIds?.length && (intent !== "review" || taskFocus?.reviewMode === "continuity")
      ? { weaveForeshadowIds } : {}),
    ...(readerJury && intent === "review" && taskFocus?.reviewMode === "blind" ? { readerJury: true } : {}),
    ...(unstuck && intent === "discuss" && !matrix && !audition && !allowDraft ? { unstuck: true } : {}),
    ...(activeCraftMode === undefined ? {} : { craftMode: activeCraftMode }),
    ...(activeHookArchetype === undefined ? {} : { hookArchetype: activeHookArchetype }),
    ...(intent === "draft" && raceVariant !== undefined
      ? { raceVariant, ...(raceGroupId === undefined ? {} : { raceGroupId }) } : {}),
    ...(deepMode && intent === "draft" ? { deepMode: true } : {}),
    ...(rehearsal !== undefined && rehearsal.length >= 2 && intent === "discuss" ? { rehearsal } : {}),
    ...(includeContextId ? { contextId: reply.id } : {}),
    ...(taskFocus?.candidate === undefined ? {} : { candidate: taskFocus.candidate.ref }),
    ...(taskFocus?.parents === undefined ? {} : { parents: taskFocus.parents.map((parent) => parent.ref) }),
    ...(selection === undefined ? {} : { span: selection }),
    ...(taskFocus?.opinion === undefined ? {} : { opinionId: taskFocus.opinion.id }),
    ...(taskFocus?.reviewMode === undefined ? {} : { reviewMode: taskFocus.reviewMode }),
    ...(intent === "discuss" && reply !== undefined
      ? {
          messageId: reply.id,
          allowDraft,
          ...(optionReply !== undefined && optionReply.id !== reply.id
            ? { optionMessageId: optionReply.id }
            : {}),
        }
      : {}),
    ...(canUseLenses && lensChoice !== undefined ? { lenses: lensChoice } : {}),
    ...(sources.length === 0 || intent === "review" ? {} : { sources }),
    ...(pickup === undefined || !activeContinuation ? {} : { pickup }),
    ...(omitted !== undefined && omitted.length > 0 ? { omitted } : {}),
    scene,
  };
  return task;
}

/** 识别空接续提示：preview.notices 包含“上一章…原句”字样。 */
export function hasEmptyContinuationNotice(notices: readonly string[]): boolean {
  return notices.some((note) => /上一章[^\n]*原句/u.test(note));
}

/** 判断本次续章预览是否处于“空接续”状态（须由作者明确查看警示并同意后再发送）。 */
export function isEmptyContinuationPreview(
  task: Pick<StudioTaskInput, "continuation" | "target">,
  preview: Pick<StudioPreview, "notices" | "materials" | "emptyHandoff">,
): boolean {
  if (preview.emptyHandoff === true) return true;
  if (!task.continuation) return false;
  if (hasEmptyContinuationNotice(preview.notices)) return true;
  if (task.target?.kind === "append" && task.target.previous !== null) {
    const previousId = task.target.previous.chapterId;
    return !preview.materials.some((item) => item.handoff === "tail" || item.source?.chapter === previousId);
  }
  return false;
}

/** 计算已核对的有效材料 key 集合，始终排除作者已移除的 omitted。 */
export function computeCheckedMaterialKeys(
  materials: readonly StudioMaterial[],
  omitted: readonly string[],
): readonly string[] {
  const omittedSet = new Set(omitted);
  return materials.filter((item) => !omittedSet.has(item.key)).map((item) => item.key);
}

export interface PreviewSnapshot {
  readonly topicId: string | null;
  readonly task: StudioTaskInput;
  readonly data: StudioPreview;
  readonly omitted: readonly string[];
  readonly removed: readonly StudioMaterial[];
  readonly checkedKeys: readonly string[];
}

export type ReviewRequiredReason =
  | "explicit-preview"
  | "race-dual-send"
  | "blocked"
  | "segments"
  | "empty-continuation"
  | "omitted-leaked";

export type SendReadinessDecision =
  | { readonly kind: "send"; readonly checkedKeys: readonly string[]; readonly omitted: readonly string[] }
  | { readonly kind: "review"; readonly reason: ReviewRequiredReason };

/**
 * 发送前安全门禁（Q1=A）：仅对 6 种真正需要作者拍板或排障的状态停在核对面板，
 * 其余所有正常未阻断态一律允许一键直发（底栏静默展示取材溯源胶囊），
 * W/R/POV 可见性与 %% 私密批注防火墙仍由本地编译层逐轮严格执行。
 */
export function evaluateSendReadiness(input: {
  readonly showOnly: boolean;
  readonly firstGuideActive: boolean;
  readonly topicId: string | null;
  readonly freshTask: StudioTaskInput;
  readonly freshPreview: StudioPreview;
  readonly activeOmitted: readonly string[];
  readonly summary: PreviewSnapshot | null;
}): SendReadinessDecision {
  const { showOnly, freshTask, freshPreview, activeOmitted } = input;

  if (showOnly) return { kind: "review", reason: "explicit-preview" };
  if (freshPreview.blocked) return { kind: "review", reason: "blocked" };
  if (freshPreview.segments !== undefined && freshPreview.segments.length > 0) {
    return { kind: "review", reason: "segments" };
  }
  if (isEmptyContinuationPreview(freshTask, freshPreview)) {
    return { kind: "review", reason: "empty-continuation" };
  }

  // 确保作者已移除的 omitted 绝不回流进入最新预览结果。
  const omittedSet = new Set(activeOmitted);
  if (freshPreview.materials.some((item) => omittedSet.has(item.key))) {
    return { kind: "review", reason: "omitted-leaked" };
  }

  // 双写法赛马会发送两次请求，发送前须由作者明确确认。
  if (freshTask.raceVariant !== undefined) {
    return { kind: "review", reason: "race-dual-send" };
  }

  const checkedKeys = computeCheckedMaterialKeys(freshPreview.materials, activeOmitted);
  return { kind: "send", checkedKeys, omitted: activeOmitted };
}

export type PreviewCapsuleTone = "idle" | "loading" | "ready" | "warn" | "blocked" | "open";

export interface PreviewCapsuleView {
  readonly label: string;
  readonly tone: PreviewCapsuleTone;
  readonly title: string;
}

/** 将当前本地预览快照格式化为简洁白话的参考摘要胶囊。 */
export function formatPreviewCapsule(input: {
  readonly panelOpen: boolean;
  readonly loading: boolean;
  readonly summary: PreviewSnapshot | null;
  readonly dirtyChapter?: boolean;
}): PreviewCapsuleView {
  const { panelOpen, loading, summary, dirtyChapter } = input;
  if (panelOpen && summary !== null) {
    return { label: "收起参考清单", tone: "open", title: "收起本次带入参考清单" };
  }
  if (loading && summary === null) {
    return { label: "正在整理参考…", tone: "loading", title: "正在本地核对本次带入的参考内容" };
  }
  if (summary === null) {
    if (dirtyChapter) {
      return {
        label: "正文未保存 · 点此核对 ▾",
        tone: "idle",
        title: "正文有未保存修改，点击保存并查看带入参考",
      };
    }
    return { label: "查看带入参考 ▾", tone: "idle", title: "查看并调整将发送给 AI 的参考内容" };
  }

  if (summary.data.blocked) {
    return {
      label: "有拦下项 · 先核对 ▾",
      tone: "blocked",
      title: summary.data.notices.at(-1) ?? "本次参考命中保护边界，请先展开核对",
    };
  }
  if (isEmptyContinuationPreview(summary.task, summary.data)) {
    return {
      label: "未带入上章原句 · 核对 ▾",
      tone: "warn",
      title: "未能带入上一章原句，发送前需先展开核对",
    };
  }

  const omittedSet = new Set(summary.omitted);
  const active = summary.data.materials.filter((item) => !omittedSet.has(item.key));
  const removedSuffix = summary.omitted.length > 0 ? `（已去 ${summary.omitted.length}）` : "";
  const lensCount = summary.data.lenses?.length ?? 0;
  const lensSuffix = lensCount > 0 ? ` · ${lensCount} 项辅助` : "";

  if (summary.task.continuation) {
    const tailCount = active.filter((item) => item.handoff === "tail").length;
    const factCount = active.filter((item) => item.handoff === "fact").length;
    const otherCount = active.length - tailCount - factCount;
    const parts: string[] = [];
    if (tailCount > 0) parts.push(`上章 ${tailCount} 句`);
    if (factCount > 0) parts.push(`${factCount} 条设定`);
    if (otherCount > 0) parts.push(`${otherCount} 项参考`);
    const core = parts.length > 0 ? `已带入${parts.join(" · ")}` : "未带入前文参考";
    return {
      label: `${core}${removedSuffix}${lensSuffix} ▾`,
      tone: summary.data.notices.length > 0 ? "warn" : "ready",
      title: "点击展开逐条核对或取消带入",
    };
  }

  if (summary.task.target?.kind === "chapter") {
    const breakdown = countCompanionMaterials(summary.task.target, active);
    if (breakdown !== null) {
      if (summary.task.target.span !== null) {
        const refCount = breakdown.chapterQuotes + breakdown.otherMaterials;
        const core = refCount > 0 ? `选区 + ${refCount} 项参考` : "仅围绕已选文字";
        return {
          label: `${core}${removedSuffix}${lensSuffix} ▾`,
          tone: summary.data.notices.length > 0 ? "warn" : "ready",
          title: "点击展开逐条核对或取消带入",
        };
      }
      const parts: string[] = [];
      if (breakdown.hasChapterTarget) parts.push("本章全文");
      if (breakdown.chapterQuotes > 0) parts.push(`本章 ${breakdown.chapterQuotes} 句`);
      if (breakdown.otherMaterials > 0) parts.push(`${breakdown.otherMaterials} 项参考`);
      const core = parts.length > 0 ? `已带入${parts.join(" · ")}` : "未带入本章原句";
      return {
        label: `${core}${removedSuffix}${lensSuffix} ▾`,
        tone: summary.data.notices.length > 0 ? "warn" : "ready",
        title: "点击展开逐条核对或取消带入",
      };
    }
  }

  if (active.length === 0) {
    const core =
      summary.omitted.length > 0
        ? `已移除全部参考（${summary.omitted.length}）`
        : "仅按当前指令 · 无前文";
    return {
      label: `${core}${lensSuffix} ▾`,
      tone: summary.data.notices.length > 0 ? "warn" : "ready",
      title: "点击展开核对参考内容",
    };
  }

  const factCount = active.filter((item) => item.handoff === "fact").length;
  const otherCount = active.length - factCount;
  const parts: string[] = [];
  if (otherCount > 0) parts.push(`${otherCount} 项参考`);
  if (factCount > 0) parts.push(`${factCount} 条设定`);
  return {
    label: `已带入${parts.join(" · ")}${removedSuffix}${lensSuffix} ▾`,
    tone: summary.data.notices.length > 0 ? "warn" : "ready",
    title: "点击展开逐条核对或取消带入",
  };
}

/** 生成用于区分“目标/上下文切换（需清空 omitted）”的稳定作用域键。 */
export function buildPreviewScopeKey(input: {
  readonly topicId: string | null;
  readonly topicRevision: number;
  readonly intent: string;
  readonly scope: string;
  readonly volumeId: string;
  readonly chapterId: string | null;
  readonly continuing: boolean;
  readonly matrix: boolean;
  readonly allowDraft: boolean;
  readonly taskFocusKey: string;
  readonly maintenanceEpoch: number;
}): string {
  return JSON.stringify([
    input.topicId,
    input.topicRevision,
    input.intent,
    input.scope,
    input.volumeId,
    input.chapterId,
    input.continuing,
    input.matrix,
    input.allowDraft,
    input.taskFocusKey,
    input.maintenanceEpoch,
  ]);
}

/** 构造后台预览完整输入键：任一字段变化触发去抖刷新。 */
export function buildLivePreviewFingerprint(input: {
  readonly scopeKey: string;
  readonly instruction: string;
  readonly title: string;
  readonly profileId: string;
  readonly profileVersion: number | undefined;
  readonly povMode: string;
  readonly entityId: string;
  readonly world: string;
  readonly styleId: string;
  readonly restricted: boolean;
  readonly polish: Polish | undefined;
  readonly useCurrent: boolean;
  readonly reference: string | undefined;
  readonly lenses: readonly CreativeLens[] | undefined;
  readonly sourcesCount: number;
  readonly sourcesHash: string;
  readonly weaveForeshadowIds?: readonly string[];
  readonly readerJury?: boolean;
  readonly craftMode?: NarrativeCraftMode;
  readonly hookArchetype?: HookArchetype;
  readonly deepMode?: true;
  readonly rehearsal?: readonly string[];
  readonly decisionsKey: string;
  readonly briefVersion: BriefRevision["version"] | undefined;
  readonly pickup: string | undefined;
  readonly omitted: readonly string[];
  readonly sessionSha: string | null;
  readonly sessionClean: boolean;
}): string {
  return JSON.stringify(input);
}
