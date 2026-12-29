import { useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type SetStateAction } from "react";
import type { BookPovSpec, BookSaveFactRequest, BookWorkspaceListing, WorkspacePortClient } from "@zhibi/book/client";
import { privateNoteRanges } from "@zhibi/narrative";
import type { DesktopShellState } from "../shared/shell-contract.js";
import { suggestLenses, type CreativeLens } from "../shared/creative-lenses.js";
import { lensNames, StudioLensSettings, StudioPreviewLenses } from "./StudioLenses.js";
import {
  currentBrief, sameChapter, type ChapterSealBundle, type ChapterSealFactProposal, type DecisionDestination, type ChapterBrief, exactSpan, polishLabels, sameCandidate, targetLabel, type Polish, type CandidateRef, type DecisionRef, type ExactSpan, type HookArchetype, type NarrativeCraftMode, type OfficialTarget, type OpenThreadItem, type PacingPhase,
  type ReviewMode, type SceneChoice, type StudioCandidate, type StudioDecision, type StudioIntent, type StudioMaterial, type StudioMessage, type StudioOpinion,
  type StudioPreview, type StudioRun, type StudioTaskInput, type StudioTopic, type StudioTopicSummary, type WritingTarget,
} from "../shared/studio-contract.js";
import { analyzeNarrativeRetention, publicProseLines } from "../shared/prose-quality.js";
import { errorMessage } from "./chapter-session.js";
import { StudioRpcError, type StudioClient } from "./studio-client.js";
import { StudioFactForm, StudioPointOptions, chapterPoint, collectReservedEntityIds, suggestEntityId } from "./StudioFactForm.js";
import { BriefEditor, LocalNote } from "./StudioBrief.js";
import { PassagePicker, candidateKey, candidateLabel, StudioManuscript, type ComparePair, type ReaderJump, type ReaderPosition } from "./StudioManuscript.js";
import { Handoff, handoffQuotes, latestMatrixMessage, MaterialList, reviewLabels, StudioDiscussion, StudioOpinions, type DirectionDraft, type StudioSource } from "./StudioNotes.js";
import { InkIcon } from "./InkIcon.js";
import { formatUsageBrief, formatUsageDetail, RunProgress, StreamReader, type LiveRun } from "./StudioProgress.js";
import "./studio.css";
import type { ChapterSession } from "./chapter-session.js";
import { CompanionHeader, countCompanionMaterials, matchesSnapshot, Replacement, type CompanionAction, type CompanionTask } from "./Companion.js";
import { applyStarterExample, isStarterExampleText, starterExampleText, type OnboardingEntry, type OnboardingEntryIntent } from "./onboarding-state.js";
import { FirstChapterStudio, resolveFirstChapterStudioStage, type FirstChapterStudioStateInput } from "./FirstChapterStudio.js";
import { resolveSelectionToolbarFocusIndex, resolveStudioSplitState } from "./studio-layout.js";
import {
  assembleStudioTask,
  buildLivePreviewFingerprint,
  buildPreviewScopeKey,
  computeCheckedMaterialKeys,
  evaluateSendReadiness,
  formatPreviewCapsule,
  hasEmptyContinuationNotice,
  isEmptyContinuationPreview,
  resolveStudioInstruction,
  type PreviewSnapshot,
} from "./studio-preview-state.js";
import { useStudioLivePreview } from "./useStudioLivePreview.js";
import { formatBookPointLabel } from "./EntityPanel.js";
import { loadModelRouting, resolveRoutedProfileId, saveModelRouting, type ModelRoutingPreference } from "./model-routing.js";
import type { ChapterCritiqueAnchor } from "./ChapterEditor.js";
import "./editor-flow.css";

type Scope = "append" | "chapter" | "selection" | "cursor";
type Entrance = "draft" | "discuss";
type Panel = "passages" | "materials" | "opinions" | "directions" | "settings" | "history" | "official" | "reference" | "seal";

const SEAL_AUTO_IDLE_KEY = "zhibi.sealAutoIdle.v1";

function loadSealAutoIdle(): boolean {
  try {
    return typeof localStorage !== "undefined" && localStorage.getItem(SEAL_AUTO_IDLE_KEY) === "1";
  } catch {
    return false;
  }
}

function saveSealAutoIdle(enabled: boolean): void {
  try {
    if (typeof localStorage !== "undefined") {
      localStorage.setItem(SEAL_AUTO_IDLE_KEY, enabled ? "1" : "0");
    }
  } catch {
    // 无本地存储权限时静默跳过持久化
  }
}

const SEAL_KIND_LABELS: Readonly<Record<ChapterSealFactProposal["entityKind"], string>> = {
  character: "人物",
  place: "地点",
  item: "物件",
  organization: "势力",
  concept: "概念",
  rule: "规则",
};
type SelectedSource = OfficialTarget & { readonly span: ExactSpan };
export type StudioOpenSource = StudioSource & {
  readonly opinionId?: string;
  readonly from?: number;
  readonly to?: number;
};
type TaskFocus = {
  readonly companion?: true;
  readonly intent: StudioIntent;
  readonly target: WritingTarget;
  readonly candidate?: StudioCandidate;
  readonly parents?: ComparePair | readonly [StudioCandidate];
  readonly span?: ExactSpan;
  readonly opinion?: StudioOpinion;
  readonly reviewMode?: ReviewMode;
  readonly readerJury?: true;
  readonly microPolish?: true;
  readonly craftMode?: NarrativeCraftMode;
  readonly hookArchetype?: HookArchetype;
  readonly priorInstruction?: string;
};

type MentionItem = { readonly id: string; readonly label: string } & (
  | { readonly kind: "设定" | "章节"; readonly insert: string }
  | { readonly kind: "伏笔"; readonly threadId: string }
);

interface DraftRace {
  readonly topicId: string;
  readonly ticket: number;
  readonly actionId: string;
  readonly subtextId?: string;
}

interface Props {
  readonly client: StudioClient;
  readonly listing: BookWorkspaceListing;
  readonly profiles: DesktopShellState["profiles"];
  readonly profileStates: DesktopShellState["profileStates"];
  readonly profilesCorrupt: DesktopShellState["profilesCorrupt"];
  readonly chapterId: string | null;
  readonly hasSelection: boolean;
  readonly session: ChapterSession | null;
  readonly maintenanceEpoch: number;
  readonly onPlant: () => void;
  readonly onDockChange: (target: OfficialTarget | null) => void;
  readonly onSplitChange?: (split: boolean) => void;
  readonly visible: boolean;
  readonly onShow: () => void;
  readonly onClose: () => void;
  readonly captureTarget: (scope: Scope, volumeId: string, title: string) => Promise<WritingTarget>;
  readonly onAdopt: (topicId: string, candidate: StudioCandidate) => Promise<string>;
  readonly onOpenHunkDiff?: (candidate: StudioCandidate, label: string) => boolean;
  readonly onReadChapter: (chapterId: string) => void;
  readonly onFocusBody: () => void;
  readonly onOpenSource: (source: StudioOpenSource) => void;
  readonly onConfigure: () => Promise<void>;
  readonly factClient: WorkspacePortClient;
  readonly onFactSaved: () => void;
  readonly onQuickCreateChapter?: (volumeId: string, title?: string, currentIdea?: string) => void;
  readonly inlineAiOpen?: boolean;
  readonly onRequestInlineAi?: () => void;
  readonly launchRequest?: {
    readonly id: string;
    readonly source?: StudioSource;
    readonly instruction?: string;
    readonly matrix?: boolean;
    readonly revise?: boolean;
    readonly inlineMode?: "selection" | "cursor";
    readonly polish?: Polish;
    readonly craftMode?: NarrativeCraftMode;
    readonly hookArchetype?: HookArchetype;
    readonly autoSubmit?: boolean;
  };
  readonly onCritiqueAnchorsChange?: (anchors: readonly ChapterCritiqueAnchor[]) => void;
  readonly focusOpinionRequest?: { readonly id: string; readonly opinionId: string };
  readonly onboardingEntry?: OnboardingEntry;
  readonly showStarterExample?: boolean;
  readonly firstChapterIdea?: string;
  readonly firstChapterIntent?: OnboardingEntryIntent;
  readonly onExitFirstChapter?: () => void;
}

interface PendingPreview extends PreviewSnapshot {
  readonly syncLivePreview: boolean;
}
interface ManualPreviewRequest {
  readonly task: StudioTaskInput | (() => Promise<StudioTaskInput | null>);
  readonly removed?: readonly StudioMaterial[];
  readonly syncLivePreview: boolean;
}
interface EditBuffer {
  readonly candidate: StudioCandidate;
  readonly text: string;
  readonly saving: boolean;
}

const intents = { draft: "写成整章", discuss: "剧情讨论", revise: "返修选区", review: "审稿" };
const outcomes = { running: "进行中", failed: "未完成", cancelled: "已停止", completed: "已完成" };
const raceLabels = { action: "动作博弈", subtext: "潜台词感官" };
const craftActionLabels: Readonly<Record<NarrativeCraftMode, string>> = {
  story_ignite: "开篇三选一",
  opening_grab: "强化开篇抓手",
  chapter_hook: "章末留钩子",
  plot_reversal: "反套路反转",
  proactive_next: "下一步抓手",
};
const unstuckPrompt = "结合当前进度，给我三个反套路的下一步走向";
const weaveHint = "只能织入已埋下并对当前视角公开的伏笔，备注会留在本机。";

const EMPTY_BOOK_SLOT_PROMPTS = [
  {
    id: "conflict",
    testId: "studio-quick-slot-conflict",
    label: "冲突直切开场",
    template: "主角是【身份与反差特点】，开场正遇上【眼前的棘手困境】，本章停在【留给下章的悬念】",
  },
  {
    id: "anomaly",
    testId: "studio-quick-slot-anomaly",
    label: "反常细节开场",
    template: "从【一件反常的器物或现场细节】切入，引出主角与【对手或关键人物】的当场试探",
  },
] as const;

const EARLY_CHAPTER_PACING_HINTS: Readonly<Record<number, { readonly label: string; readonly directive: string }>> = {
  2: {
    label: "第2章节奏 · 试探与代价",
    directive: "承接上章处境，让主角在初次试探中付出具体代价并摸清规则边界",
  },
  3: {
    label: "第3章节奏 · 局部反击",
    directive: "利用前两章露出的细节打一次局部反击，兑现首轮读者期待",
  },
  4: {
    label: "第4章节奏 · 余波与深水区",
    directive: "处理反击后的余波与对手反扑，自然掀开更深一层的利益或悬念",
  },
  5: {
    label: "第5章节奏 · 小闭环扩图",
    directive: "完成开篇小闭环，亮明下一阶段的核心赌注与新舞台",
  },
};

export interface SealCharacterPoolInput {
  readonly chapters: BookWorkspaceListing["chapters"];
  readonly entities: BookWorkspaceListing["entities"];
  readonly seals: readonly ChapterSealBundle[];
  readonly targetMode:
    | { readonly kind: "none" }
    | { readonly kind: "chapter"; readonly chapterId: string }
    | { readonly kind: "append"; readonly precedingChapterId: string | null };
  readonly worldAsOf?: { readonly chapter: string; readonly edge: "start" | "end" } | null;
  readonly liveChapterHashes?: ReadonlyMap<string, string>;
}

function resolveExpectedChapterHash(
  ch: BookWorkspaceListing["chapters"][number],
  liveChapterHashes?: ReadonlyMap<string, string>,
): string | undefined {
  if (liveChapterHashes?.has(ch.id)) return liveChapterHashes.get(ch.id);
  const inlineHash = (ch as BookWorkspaceListing["chapters"][number] & { readonly fileHashHex?: unknown }).fileHashHex;
  return typeof inlineHash === "string" && inlineHash.length > 0 ? inlineHash : undefined;
}

export interface SealCharacterPoolView {
  readonly characterNames: readonly string[];
  readonly sealOnlyCharacters: readonly string[];
  readonly rehearsalCast: readonly string[];
}

/**
 * 封章角色池双护栏：
 * 1) 严格仅合并目标章 / worldAsOf 时点之前（chapterIndex < targetIndex）且 seal.fileHashHex === chapter.fileHashHex 的有效封章角色；
 * 2) 组装 rehearsalCast 时强制截断至 <= 8 人（严守 studio-port.ts IPC 上限）。
 */
export function resolveEligibleSealCharacterPool(input: SealCharacterPoolInput): SealCharacterPoolView {
  const seenNames = new Set<string>();
  const characterNames: string[] = [];
  const knownEntityTerms = new Set<string>();

  for (const entity of input.entities) {
    const trimmedName = entity.name.trim();
    if (trimmedName) knownEntityTerms.add(trimmedName);
    for (const alias of entity.aliases) {
      const trimmedAlias = alias.trim();
      if (trimmedAlias) knownEntityTerms.add(trimmedAlias);
    }
    if (entity.kind?.trim().toLowerCase() === "character" && trimmedName && !seenNames.has(trimmedName)) {
      seenNames.add(trimmedName);
      for (const alias of entity.aliases) {
        const trimmedAlias = alias.trim();
        if (trimmedAlias) seenNames.add(trimmedAlias);
      }
      characterNames.push(trimmedName);
    }
  }

  let targetIndex = 0;
  if (input.targetMode.kind === "chapter") {
    const targetChapterId = input.targetMode.chapterId;
    const idx = input.chapters.findIndex((ch) => ch.id === targetChapterId);
    targetIndex = idx > 0 ? idx : 0;
  } else if (input.targetMode.kind === "append" && input.targetMode.precedingChapterId !== null) {
    const precedingChapterId = input.targetMode.precedingChapterId;
    const idx = input.chapters.findIndex((ch) => ch.id === precedingChapterId);
    targetIndex = idx >= 0 ? idx + 1 : 0;
  }

  if (input.worldAsOf != null) {
    const worldChapterId = input.worldAsOf.chapter;
    const wIdx = input.chapters.findIndex((ch) => ch.id === worldChapterId);
    const worldCap = wIdx < 0 ? 0 : input.worldAsOf.edge === "end" ? wIdx + 1 : wIdx;
    targetIndex = Math.min(targetIndex, worldCap);
  }

  const sealById = new Map<string, ChapterSealBundle>();
  for (const seal of input.seals) sealById.set(seal.chapterId, seal);

  const sealOnlyCharacters: string[] = [];
  for (let i = 0; i < targetIndex && i < input.chapters.length; i += 1) {
    const ch = input.chapters[i]!;
    if (ch.hasOrderConflict) continue;
    const expectedHash = resolveExpectedChapterHash(ch, input.liveChapterHashes);
    const seal = sealById.get(ch.id);
    if (!seal || expectedHash === undefined || seal.fileHashHex !== expectedHash) continue;
    for (const rawName of seal.activeCharacters) {
      const name = rawName.trim();
      if (!name || seenNames.has(name)) continue;
      seenNames.add(name);
      characterNames.push(name);
      if (!knownEntityTerms.has(name)) sealOnlyCharacters.push(name);
    }
  }

  return {
    characterNames,
    sealOnlyCharacters,
    rehearsalCast: characterNames.slice(0, 8),
  };
}

export interface EarlyChapterPacingHint {
  readonly chapterNumber: number;
  readonly label: string;
  readonly directive: string;
}

export interface NextChapterHandoffView {
  readonly precedingId: string;
  readonly precedingTitle: string;
  readonly nextChapterNumber: number;
  readonly endStateSummary: string;
  readonly pulseLabel: string;
  readonly suppressStreak: number;
  readonly suppressWarning: boolean;
  readonly hookTier: "strong" | "moderate" | "flat" | undefined;
  readonly pacingHint: EarlyChapterPacingHint | null;
  readonly publicThreads: readonly OpenThreadItem[];
  readonly castChips: readonly string[];
}

export function buildNextChapterHandoffView(input: {
  readonly chapters: BookWorkspaceListing["chapters"];
  readonly preceding: BookWorkspaceListing["chapters"][number];
  readonly seals: readonly ChapterSealBundle[];
  readonly precedingBody?: string | null;
  readonly tailExcerpt?: string | null;
  readonly publicThreads?: readonly OpenThreadItem[];
  readonly characterNames?: readonly string[];
  readonly liveChapterHashes?: ReadonlyMap<string, string>;
}): NextChapterHandoffView {
  const { chapters, preceding, seals, precedingBody, tailExcerpt, liveChapterHashes } = input;
  const precedingIndex = chapters.findIndex((item) => item.id === preceding.id);
  const nextChapterNumber = precedingIndex >= 0 ? precedingIndex + 2 : chapters.length + 1;
  const sealById = new Map<string, ChapterSealBundle>();
  for (const seal of seals) sealById.set(seal.chapterId, seal);

  const validSeal = (ch: BookWorkspaceListing["chapters"][number]): ChapterSealBundle | undefined => {
    if (ch.hasOrderConflict) return undefined;
    const expectedHash = resolveExpectedChapterHash(ch, liveChapterHashes);
    const seal = sealById.get(ch.id);
    return seal && expectedHash !== undefined && seal.fileHashHex === expectedHash ? seal : undefined;
  };

  const precedingSeal = validSeal(preceding);
  const liveDiagnosis =
    precedingBody != null && precedingBody.trim() !== ""
      ? analyzeNarrativeRetention(precedingBody, { isOpeningChapter: precedingIndex === 0 })
      : null;

  const hookTier = precedingSeal?.endingHookTier ?? liveDiagnosis?.hook.tier;
  const precedingPhase: PacingPhase | undefined = precedingSeal?.pacingPhase ?? liveDiagnosis?.pacingPhase;

  let suppressStreak = 0;
  if (precedingIndex >= 0) {
    for (let i = precedingIndex; i >= 0; i -= 1) {
      const ch = chapters[i]!;
      const seal = validSeal(ch);
      const phase: PacingPhase | undefined =
        seal?.pacingPhase ?? (i === precedingIndex ? liveDiagnosis?.pacingPhase : undefined);
      if (phase === "suppress") suppressStreak += 1;
      else break;
    }
  } else if (precedingPhase === "suppress") {
    suppressStreak = 1;
  }

  const suppressWarning = suppressStreak >= 3;
  let pulseLabel: string;
  if (suppressWarning) {
    pulseLabel = `连续 ${suppressStreak} 章蓄力压抑未兑现 · 本章宜安排阶段反击或兑现`;
  } else if (hookTier === "strong") {
    pulseLabel =
      liveDiagnosis?.hook.tier === "strong"
        ? `${liveDiagnosis.hook.label} · 宜开场承接悬念`
        : "上章强钩子定格 · 宜开场承接悬念";
  } else if (precedingPhase === "suppress") {
    pulseLabel = "上章蓄力加压 · 可继续拉满或局部反击";
  } else if (precedingPhase === "payoff") {
    pulseLabel = "上章刚完成兑现 · 宜立新目标或抛新隐患";
  } else if (hookTier === "flat") {
    pulseLabel = "上章平缓收束 · 宜开篇直切新冲突";
  } else {
    pulseLabel = "顺接上章局势推进";
  }

  let lastPublicPara = "";
  if (precedingBody != null && precedingBody.trim() !== "") {
    for (const match of publicProseLines(precedingBody)) {
      const trimmed = match[0].trim();
      if (trimmed) lastPublicPara = trimmed;
    }
  }
  const clippedPara =
    Array.from(lastPublicPara).length > 74
      ? `${Array.from(lastPublicPara).slice(-72).join("")}`
      : lastPublicPara;

  const endStateSummary =
    precedingSeal?.chapterEndState?.trim() ||
    precedingSeal?.oneLiner?.trim() ||
    tailExcerpt?.trim() ||
    clippedPara ||
    `已对齐《${preceding.title}》章末，可直接续写或先推演下一步抓手。`;

  const hintSpec = EARLY_CHAPTER_PACING_HINTS[nextChapterNumber];
  const pacingHint: EarlyChapterPacingHint | null =
    hintSpec !== undefined ? { chapterNumber: nextChapterNumber, ...hintSpec } : null;

  const publicThreads = (input.publicThreads ?? []).filter((item) => item.hasPublicPlant === true).slice(0, 3);
  const rawCast = precedingSeal?.activeCharacters.length
    ? precedingSeal.activeCharacters
    : (input.characterNames ?? []);
  const castChips = [...new Set(rawCast.map((name) => name.trim()).filter(Boolean))].slice(0, 3);

  return {
    precedingId: preceding.id,
    precedingTitle: preceding.title,
    nextChapterNumber,
    endStateSummary,
    pulseLabel,
    suppressStreak,
    suppressWarning,
    hookTier,
    pacingHint,
    publicThreads,
    castChips,
  };
}

export function NextChapterHandoffCard({
  view,
  instruction,
  weaveForeshadowIds,
  disabled,
  onApplyPacing,
  onToggleThread,
  onInsertActor,
  onProactiveNext,
  onPlotReversal,
}: {
  readonly view: NextChapterHandoffView;
  readonly instruction: string;
  readonly weaveForeshadowIds: readonly string[];
  readonly disabled: boolean;
  readonly onApplyPacing: (directive: string) => void;
  readonly onToggleThread: (id: string, selected: boolean) => void;
  readonly onInsertActor: (actor: string) => void;
  readonly onProactiveNext: () => void;
  readonly onPlotReversal: () => void;
}) {
  return (
    <section
      className="zstudio-next-handoff"
      data-testid="studio-next-handoff-card"
      data-suppress-warning={view.suppressWarning || undefined}
      aria-label="上一章承接与期待感推演"
    >
      <div className="zstudio-handoff-head">
        <span className="zstudio-handoff-title">接《{view.precedingTitle}》</span>
        <span
          className="zstudio-handoff-pulse"
          data-testid="studio-handoff-pulse"
          data-warn={view.suppressWarning || undefined}
        >
          {view.pulseLabel}
        </span>
      </div>
      <p className="zstudio-handoff-state" title={view.endStateSummary}>
        {view.endStateSummary}
      </p>
      {(view.pacingHint !== null || view.publicThreads.length > 0 || view.castChips.length > 0) && (
        <div className="zstudio-handoff-chips" role="group" aria-label="可选节奏与伏笔参考">
          {view.pacingHint !== null && (
            <button
              type="button"
              className="zstudio-chip zstudio-handoff-pacing"
              data-testid="studio-handoff-pacing-chip"
              aria-pressed={instruction.includes(view.pacingHint.directive)}
              disabled={disabled}
              title={view.pacingHint.directive}
              onClick={() => onApplyPacing(view.pacingHint!.directive)}
            >
              + {view.pacingHint.label}
            </button>
          )}
          {view.publicThreads.map((thread) => {
            const selectedThread = weaveForeshadowIds.includes(thread.id);
            return (
              <button
                key={thread.id}
                type="button"
                className="zstudio-chip"
                data-testid="studio-weave-thread"
                data-thread-id={thread.id}
                aria-pressed={selectedThread}
                disabled={disabled}
                title="只带入已公开的铺垫原句，绝不泄露伏笔私密备注"
                onClick={() => onToggleThread(thread.id, selectedThread)}
              >
                伏笔 · {thread.note}
              </button>
            );
          })}
          {view.castChips.map((actor) => (
            <button
              key={actor}
              type="button"
              className="zstudio-chip zstudio-handoff-cast"
              disabled={disabled}
              title={`将「${actor}」带入本章指令`}
              onClick={() => onInsertActor(actor)}
            >
              @{actor}
            </button>
          ))}
        </div>
      )}
      <div className="zstudio-handoff-actions">
        <button
          type="button"
          className="btn zstudio-handoff-btn zstudio-handoff-btn-primary"
          data-testid="studio-proactive-next-btn"
          disabled={disabled}
          onClick={onProactiveNext}
        >
          <InkIcon name="sparkle" size={13} />推荐 3 个下一步抓手
        </button>
        <button
          type="button"
          className="btn btn-ghost zstudio-handoff-btn"
          data-testid="studio-plot-reversal-btn"
          disabled={disabled}
          onClick={onPlotReversal}
        >
          <InkIcon name="swap" size={13} />设计反套路反转
        </button>
      </div>
    </section>
  );
}

function unavailableThreads(task: StudioTaskInput, preview: StudioPreview) {
  return task.weaveForeshadowIds?.filter((id) =>
    !preview.openThreadItems?.some((item) => item.id === id && item.hasPublicPlant)) ?? [];
}

// 按钮改写指令不会触发表单的 onChangeCapture。
export function applyQuickDirective(
  taste: string,
  invalidate: () => void,
  setInstruction: (next: SetStateAction<string>) => void,
) {
  invalidate();
  setInstruction((current) => {
    if (current.includes(taste)) return current;
    return current.trim() ? `${current.trim()}；保持${taste}` : `请注重${taste}`;
  });
}

export function matchMentionAtCursor(
  value: string,
  cursor: number,
): { readonly start: number; readonly end: number; readonly query: string } | null {
  const before = value.slice(0, cursor);
  // 限制 @ 必须位于行首或空白/中文标点后，防止邮箱（如 test@example.com）误触。
  const match = /(?:^|[\s，,。！？!?；;：:（(“‘「『《])@([\p{L}\p{N}_-]{0,16})$/u.exec(before);
  if (!match) return null;
  const query = match[1] ?? "";
  return { start: cursor - 1 - query.length, end: cursor, query };
}

function mergeRemovedMaterials(
  omitted: readonly string[],
  ...sources: readonly (readonly StudioMaterial[] | undefined)[]
): readonly StudioMaterial[] {
  if (omitted.length === 0) return [];
  const omittedSet = new Set(omitted);
  const byKey = new Map<string, StudioMaterial>();
  for (const list of sources) {
    if (list === undefined) continue;
    for (const item of list) {
      if (omittedSet.has(item.key) && !byKey.has(item.key)) byKey.set(item.key, item);
    }
  }
  return [...byKey.values()];
}

// 取目标也可能等待正式稿保存。只有最后一次未失效的请求能打开确认面板或继续发送。
export async function requestManualPreview(
  previewRequestSeqRef: { current: number },
  client: Pick<StudioClient, "preview">,
  topicId: string | null,
  request: ManualPreviewRequest,
  onReady: (next: PendingPreview) => void | Promise<void>,
) {
  const requestSeq = ++previewRequestSeqRef.current;
  let task: StudioTaskInput | null;
  let data: StudioPreview;
  try {
    task = typeof request.task === "function" ? await request.task() : request.task;
    if (previewRequestSeqRef.current !== requestSeq || task === null) return;
    data = await client.preview(topicId, task);
  } catch (cause) {
    // 迟到的错误也可能携带旧主题快照，不能交给当前主题的报错处理。
    if (previewRequestSeqRef.current !== requestSeq) return;
    throw cause;
  }
  if (previewRequestSeqRef.current !== requestSeq) return;
  const omitted = task.omitted ?? [];
  await onReady({
    topicId, task, data, omitted,
    removed: mergeRemovedMaterials(omitted, request.removed, data.materials),
    checkedKeys: computeCheckedMaterialKeys(data.materials, omitted),
    syncLivePreview: request.syncLivePreview && !task.audition && !task.unstuck &&
      task.craftMode === undefined &&
      task.raceVariant === undefined && !task.microPolish && !task.readerJury,
  });
}

function sameDestination(a: WritingTarget, b: WritingTarget): boolean {
  if (a.kind === "append" && b.kind === "append") {
    return a.volumeId === b.volumeId && a.previous?.chapterId === b.previous?.chapterId && a.previous?.fileHashHex === b.previous?.fileHashHex && a.title === b.title;
  }
  return a.kind === "chapter" && b.kind === "chapter" && a.chapterId === b.chapterId && a.fileHashHex === b.fileHashHex &&
    a.span?.from === b.span?.from && a.span?.to === b.span?.to && a.cursor === b.cursor;
}

function sameDecision(a: DecisionRef, b: DecisionRef) {
  return a.topicId === b.topicId && a.id === b.id && a.version === b.version;
}

function taskDecisions(topic: StudioTopic, target: DecisionDestination | null) {
  return topic.selectedDecisions.filter((ref) => {
    // 跨主题引用由作者在方向栏明确选择。本主题中其他章的方向不随切章带入。
    if (ref.topicId !== topic.id) return true;
    const decision = topic.decisions.find((item) => sameDecision(ref, item.ref));
    if (decision === undefined) throw new Error("当前主题缺少所选方向的版本，请重新选择。");
    return decision.target === null || sameChapter(decision.target, target);
  });
}

function suggestedForTask(instruction: string, topic: StudioTopic | null, extra: StudioTopic | null,
  decisions: readonly DecisionRef[], replies: readonly (StudioMessage | undefined)[], candidate: StudioCandidate | undefined) {
  const inherited: CreativeLens[] = [];
  for (const reply of replies) if (reply?.expertise !== undefined) inherited.push(...reply.expertise.lenses);
  for (const ref of decisions) {
    // 输入过程中只预估已在工作台打开的材料，跨主题引用以发送前的实际清单为准。
    const owner = ref.topicId === topic?.id ? topic : ref.topicId === extra?.id ? extra : null;
    if (owner === null) continue;
    const decision = owner.decisions.find((item) => sameDecision(item.ref, ref));
    const message = owner.messages.find((item) => item.id === decision?.messageId);
    if (message?.expertise !== undefined) inherited.push(...message.expertise.lenses);
  }
  if (candidate !== undefined) {
    const run = topic?.runs.find((item) => item.id === candidate.runId);
    if (run?.task.lenses !== undefined) inherited.push(...run.task.lenses);
  }
  return suggestLenses(instruction, inherited);
}

function sourceOf(target: SelectedSource): StudioSource {
  const { quote, prefix, suffix } = target.span;
  return { chapter: target.chapterId, fileHashHex: target.fileHashHex, quote, prefix, suffix };
}

function officialOpinionTarget(opinion: StudioOpinion, runs: readonly StudioRun[]): OfficialTarget | null {
  if (opinion.candidate !== null) return null;
  const parentRun = runs.find((run) => run.opinionIds.includes(opinion.id));
  if (parentRun?.task.target?.kind !== "chapter" || parentRun.task.candidate) return null;
  if (opinion.target?.kind !== "chapter") return parentRun.task.target;
  return opinion.target.chapterId === parentRun.task.target.chapterId ? opinion.target : null;
}

function resolveCandidate(topic: StudioTopic, ref: CandidateRef): StudioCandidate {
  const candidate = topic.candidates.find((item) => sameCandidate(item.ref, ref));
  if (candidate === undefined) throw new Error("找不到该主题内指定的稿版，请重开主题核对。");
  return candidate;
}

function activeReference(topic: StudioTopic) {
  return topic.messages.findLast((message) => message.role === "assistant")?.id;
}

function volumeEnd(title: string) {
  return `${title}${title.endsWith("卷") ? "末" : "卷末"}`;
}

function shortTarget(target: WritingTarget) {
  if (target.kind === "append") return volumeEnd(target.volumeTitle);
  if (target.cursor !== undefined) return `《${target.title}》光标处`;
  return targetLabel(target);
}

function defaultRunTime(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return "时间未知";
  const date = new Date(ms);
  return `${String(date.getHours()).padStart(2, "0")}:${String(date.getMinutes()).padStart(2, "0")}`;
}

function compactInstruction(text: string, maxChars = 22): { readonly snippet: string; readonly truncated: boolean } {
  const trimmed = text.trim();
  if (trimmed === "") return { snippet: "无指令文字", truncated: false };
  const hasNewline = /[\r\n]/u.test(trimmed);
  const normalized = trimmed.replace(/\s+/gu, " ");
  const chars = Array.from(normalized);
  const overflow = chars.length > maxChars;
  const body = overflow ? `${chars.slice(0, maxChars).join("")}…` : normalized;
  return { snippet: `「${body}」`, truncated: overflow || hasNewline };
}

function runActionLabel(task: StudioTaskInput): string {
  if (task.raceVariant) return raceLabels[task.raceVariant];
  if (task.rehearsal?.length) return "角色推演";
  if (task.deepMode) return "深度精写";
  if (task.craftMode !== undefined) return craftActionLabels[task.craftMode];
  if (task.unstuck) return "反套路三选一";
  if (task.readerJury) return "三人读者团盲测";
  if (task.matrix) return "大纲矩阵";
  if (task.audition) return "试两种写法";
  if (task.parents?.length === 2) return "合写新稿";
  if (task.parents?.length === 1) return "另写一版";
  if (task.intent === "discuss" && task.allowDraft) return "讨论并起草";
  if (task.intent === "review" && task.reviewMode !== undefined) return reviewLabels[task.reviewMode];
  if (task.continuation) return "续写新章";
  return intents[task.intent];
}

function runTargetSummary(run: StudioRun, candidates: readonly StudioCandidate[]): string {
  if (run.result !== null) {
    const item = candidates.find((candidate) => sameCandidate(candidate.ref, run.result!));
    const label = candidateLabel(run.result, candidates);
    return item ? `稿版 ${label}《${item.title}》` : `稿版 ${label}`;
  }
  if (run.task.candidate !== undefined) {
    return `稿版 ${candidateLabel(run.task.candidate, candidates)}`;
  }
  return run.task.target === null ? "不限定章节" : shortTarget(run.task.target);
}

export interface RunSummaryView {
  readonly main: string;
  readonly sub: string;
  readonly usageDetail: string;
  readonly targetSummary: string;
  readonly showFullInstruction: boolean;
}

export function formatRunSummary(
  run: StudioRun,
  candidates: readonly StudioCandidate[],
  profiles: readonly { readonly id: string; readonly displayName: string }[],
  formatTime: (ms: number) => string = defaultRunTime,
): RunSummaryView {
  const time = formatTime(run.at);
  const action = runActionLabel(run.task);
  const destination = runTargetSummary(run, candidates);
  const state = outcomes[run.state];
  const profileName = profiles.find((profile) => profile.id === run.task.profileId)?.displayName ?? "未知档案";
  const instructionBrief = compactInstruction(run.task.instruction);
  return {
    main: `${time} · ${action} · ${destination} · ${state}`,
    sub: `${instructionBrief.snippet} · ${profileName} · ${formatUsageBrief(run.usage)}`,
    usageDetail: formatUsageDetail(run.usage),
    targetSummary: destination,
    showFullInstruction: instructionBrief.truncated,
  };
}

export function isRecoveryCardVisible(state: {
  readonly factOpen: boolean;
  readonly sidePrompt: boolean;
  readonly isNew: boolean;
  readonly hasTopic: boolean;
  readonly view: "reading" | "discussion" | "stream";
  readonly hasStream: boolean;
  readonly latestRun: StudioRun | undefined;
}): boolean {
  if (state.factOpen || state.sidePrompt || state.isNew || state.hasStream) return false;
  if (!state.hasTopic || state.view !== "stream") return false;
  return state.latestRun !== undefined && state.latestRun.state !== "completed";
}

export function shouldSuppressTopError(state: {
  readonly error: string | null;
  readonly profilesCorrupt: boolean;
  readonly recoveryVisible: boolean;
  readonly latestRun: StudioRun | undefined;
}): boolean {
  if (state.error === null || state.profilesCorrupt || !state.recoveryVisible || state.latestRun === undefined) return false;
  if (state.latestRun.state === "completed" || state.latestRun.message === null) return false;
  return state.error === state.latestRun.message;
}

export type RecoveryKind = "cancelled" | "profile" | "timeout" | "length" | "lock" | "network" | "other";

export interface RunRecoveryView {
  readonly kind: RecoveryKind;
  readonly kicker: string;
  readonly hint: string;
  readonly showConfigureProfile: boolean;
  readonly showCheckBrief: boolean;
  readonly hasSameInstruction: boolean;
  readonly retryLabel: "修改指令" | "带回指令";
  readonly usageLabel: string;
  readonly phaseLabel: string;
}

export function classifyRunRecovery(run: StudioRun, currentInstruction: string): RunRecoveryView {
  const hasSameInstruction = currentInstruction.trim() !== "" && currentInstruction.trim() === run.task.instruction.trim();
  const retryLabel = hasSameInstruction ? "修改指令" : "带回指令";
  const usageLabel = formatUsageDetail(run.usage);
  const phaseLabel = run.phase === "grounding" ? "阶段：核对取材" :
    run.phase === "tool" ? "阶段：查找前文" :
    run.phase === "streaming" ? "阶段：接收回复" :
    run.state === "cancelled" ? "状态：已停止" : "状态：未完成";
  const shared = { hasSameInstruction, retryLabel, usageLabel, phaseLabel } as const;
  if (run.state === "cancelled") {
    return {
      ...shared,
      kind: "cancelled",
      kicker: "已停止 · 仅供查看",
      hint: "本次生成已停止，未写入正式稿；原指令不会自动重发。",
      showConfigureProfile: false,
      showCheckBrief: false,
    };
  }
  const msg = run.message ?? "";
  if (/档案已停用|档案不可用|档案元数据|档案状态|档案绑定|凭据|密钥|配置并选定有效的模型档案/u.test(msg)) {
    return {
      ...shared,
      kind: "profile",
      kicker: "模型档案未就绪 · 未完成",
      hint: "请先核对模型档案状态或改选其他已启用档案，确认后再手动发送。",
      showConfigureProfile: true,
      showCheckBrief: false,
    };
  }
  if (/超时/u.test(msg)) {
    return {
      ...shared,
      kind: "timeout",
      kicker: "响应超时 · 仅供查看",
      hint: "已保留原输入与已收到的片段；可调整后手动重新预览并发送。",
      showConfigureProfile: false,
      showCheckBrief: false,
    };
  }
  if (/输出上限/u.test(msg)) {
    return {
      ...shared,
      kind: "length",
      kicker: "达到输出上限 · 不可采用",
      hint: "已保留收到的片段；可缩小本次范围或调整指令后再手动发送。",
      showConfigureProfile: false,
      showCheckBrief: false,
    };
  }
  if (/未保留|必留/u.test(msg)) {
    return {
      ...shared,
      kind: "lock",
      kicker: "未满足必留原句 · 不可采用",
      hint: "本次结果缺少指定必留原句；可修改指令或在「方向」中调整本章约定。",
      showConfigureProfile: false,
      showCheckBrief: true,
    };
  }
  if (/检查档案和连接|连接|网络|请求失败/u.test(msg)) {
    return {
      ...shared,
      kind: "network",
      kicker: "请求未完成 · 仅供查看",
      hint: "已保留原输入；请检查网络连接或模型档案，确认后再手动发送。",
      showConfigureProfile: true,
      showCheckBrief: false,
    };
  }
  return {
    ...shared,
    kind: "other",
    kicker: "未完成 · 仅供查看",
    hint: "本次未生成可采用的稿件，原输入已保留；不会自动重发。",
    showConfigureProfile: false,
    showCheckBrief: false,
  };
}

export interface EmptyPreviewAdvice {
  readonly title: string;
  readonly detail: string;
  readonly canReturnToSelect: boolean;
}

export function describeEmptyPreview(
  task: StudioTaskInput,
  preview: StudioPreview,
  omittedCount: number,
  hasChapter: boolean,
): EmptyPreviewAdvice {
  if (omittedCount > 0) {
    return {
      title: "参考已全部取消带入",
      detail: "本次仅按指令处理，可在下方恢复任意一项。",
      canReturnToSelect: false,
    };
  }
  if (preview.blocked) {
    return {
      title: "本次未带入正文材料",
      detail: "请按上方提示调整指令或前提后再预览。",
      canReturnToSelect: false,
    };
  }
  if (task.target === null) {
    return {
      title: "未限定章节，未带入正文原句",
      detail: "仅按当前指令讨论；可切换目标章或回正文圈选。",
      canReturnToSelect: hasChapter,
    };
  }
  if (task.target.kind === "append") {
    if (task.target.previous === null) {
      return {
        title: "首章起草，无前文可带入",
        detail: "将只按当前指令起草。",
        canReturnToSelect: false,
      };
    }
    return {
      title: `未带入《${task.target.previous.title}》原句`,
      detail: "不会自动发送前章全文；可回正文圈选，或仅按指令继续。",
      canReturnToSelect: hasChapter,
    };
  }
  if (task.target.span !== null) {
    return {
      title: "未带入其他前文参考",
      detail: "仅围绕已选原文处理，不发送整章全文。",
      canReturnToSelect: false,
    };
  }
  return {
    title: `未带入《${task.target.title}》的正文原句`,
    detail: preview.notices.length > 0
      ? "部分段落因可见性或保密边界留在本机。可回正文圈选，或仅按指令讨论。"
      : "不会自动发送全章；可回正文圈选段落，或仅按指令讨论。",
    canReturnToSelect: true,
  };
}

export function resolveTopicOpening(topic: StudioTopic, live: readonly Pick<LiveRun, "topicId" | "runId" | "task">[], focusRunId?: string) {
  const version = topic.candidates.at(-1)?.ref ?? null;
  const defaults = { version, entrance: version ? "draft" : "discuss", panel: null } as const;
  if (focusRunId !== undefined) {
    const run = topic.runs.find((item) => item.id === focusRunId);
    if (run?.state === "completed") {
      const review = run.result === null && run.task.intent === "review";
      const result = run.result ?? (review ? run.task.candidate : undefined) ?? null;
      return { view: result ? "reading" : "discussion", version: result, entrance: result ? "draft" : "discuss",
        panel: review ? "opinions" : null, streamId: undefined, followId: undefined, target: run.task.target } as const;
    }
    // 同主题刚登记时运行条可能先于主题快照到达。已有运行记录时只认记录的状态。
    const pending = run ?? live.find((item) => item.topicId === topic.id && item.runId === focusRunId);
    if (pending) {
      return { ...defaults, view: "stream", streamId: focusRunId, target: pending.task.target,
        followId: run === undefined || run.state === "running" ? focusRunId : undefined } as const;
    }
  }
  const latest = topic.runs.at(-1);
  return { ...defaults, view: version ? "reading" : latest && latest.state !== "completed" ? "stream" : "discussion",
    streamId: undefined, target: latest?.task.target, followId: latest?.state === "running" ? latest.id : undefined } as const;
}

export function followTopicOpening(
  follow: Map<string, number | "race">,
  race: DraftRace | null,
  { topicId, ticket, focusRunId, followId }: {
    topicId: string; ticket: number; focusRunId?: string; followId?: string;
  },
): DraftRace | null {
  // 只给普通运行分配单路序号。重返赛马时，两路仍由同一次汇合处理终态。
  const raceLeg = race?.topicId === topicId && followId !== undefined &&
    (followId === race.actionId || followId === race.subtextId);
  if (followId && !raceLeg) follow.set(followId, ticket);
  if (race?.topicId !== topicId || (focusRunId !== undefined && !raceLeg)) return null;
  return { ...race, ticket };
}

export function registerRaceSubtext(race: DraftRace | null, actionId: string, subtextId: string): DraftRace | null {
  return race?.actionId === actionId ? { ...race, subtextId } : null;
}

export function canJoinDraftRace({ actionId, subtextId }: DraftRace, live: readonly Pick<LiveRun, "runId">[]) {
  // 第一路可能在第二路登记前就已结束，此时运行条也会暂时为空。
  if (!subtextId) return false;
  return !live.some((run) => run.runId === actionId || run.runId === subtextId);
}

export type MatrixNavigationEntry = "toolbar" | "sidebar";

export interface MatrixNavigationInput {
  readonly entry: MatrixNavigationEntry;
  readonly visible: boolean;
  readonly view: "reading" | "discussion" | "stream";
  readonly entrance: Entrance;
  readonly matrix: boolean;
  readonly hasExistingMatrix: boolean;
  readonly hasTaskFocus: boolean;
  readonly factOpen?: boolean;
  readonly side?: boolean;
}

export type MatrixNavigationDecision =
  | { readonly kind: "jump-existing"; readonly clearInstruction: false }
  | { readonly kind: "toggle-matrix"; readonly nextMatrix: boolean; readonly ensureScope: boolean; readonly clearInstruction: false }
  | { readonly kind: "enter-matrix"; readonly ensureScope: true; readonly clearInstruction: false }
  | { readonly kind: "new-matrix-topic"; readonly resetInstruction: false };

// 统一裁决顶栏与左栏大纲矩阵入口，确保不锁死重排且不清空未发输入。
export function resolveMatrixNavigation(input: MatrixNavigationInput): MatrixNavigationDecision {
  const inDiscussionView = input.visible && input.view === "discussion" && !input.factOpen && !input.side;
  if (input.hasExistingMatrix && !inDiscussionView) {
    return { kind: "jump-existing", clearInstruction: false };
  }
  if (input.entry === "sidebar") {
    return { kind: "new-matrix-topic", resetInstruction: false };
  }
  if (inDiscussionView && input.entrance === "discuss" && !input.hasTaskFocus) {
    const nextMatrix = !input.matrix;
    return { kind: "toggle-matrix", nextMatrix, ensureScope: nextMatrix, clearInstruction: false };
  }
  return { kind: "enter-matrix", ensureScope: true, clearInstruction: false };
}

export function StudioDesk({ client, listing, profiles, profileStates, profilesCorrupt, chapterId, hasSelection, session, onDockChange, onSplitChange, onPlant, maintenanceEpoch, visible, onShow, onClose, captureTarget, onAdopt, onOpenHunkDiff,
  onReadChapter, onFocusBody, onOpenSource, onConfigure, factClient, onFactSaved, onQuickCreateChapter, inlineAiOpen, onRequestInlineAi, launchRequest, onCritiqueAnchorsChange, focusOpinionRequest, onboardingEntry, showStarterExample, firstChapterIdea, firstChapterIntent, onExitFirstChapter }: Props) {
  const chapter = listing.chapters.find((item) => item.id === chapterId);
  const initialVolume = chapter === undefined ? listing.book.volumes[0] : listing.book.volumes.find((item) => item.id === chapter.volumeId);
  const [volumeId, setVolumeId] = useState(initialVolume === undefined ? "" : initialVolume.id);
  const [title, setTitle] = useState("");
  const [entrance, setEntrance] = useState<Entrance>("draft");
  const [scope, setScope] = useState<Scope | "none">("append");
  const [instruction, updateInstruction] = useState(() => (listing.chapters.length === 0 && firstChapterIdea !== undefined ? firstChapterIdea : ""));
  const [starterExampleApplied, setStarterExampleApplied] = useState(false);
  const [companion, setCompanion] = useState<CompanionTask | null>(null);
  const [wide, setWide] = useState(false);
  const [profileChoice, setProfileChoice] = useState<string | null>(
    () => profiles.find((item) => item.configured && !profilesCorrupt)?.id ?? null,
  );
  const [povMode, setPovMode] = useState<BookPovSpec["mode"] | "inherit" | "none">("inherit");
  const [entityId, setEntityId] = useState("");
  const [world, setWorld] = useState("");
  const [styleId, setStyleId] = useState("");
  const [sources, setSources] = useState<readonly StudioSource[]>([]);
  const [weaveForeshadowIds, setWeaveForeshadowIds] = useState<readonly string[]>([]);
  const [allowDraft, setAllowDraft] = useState(false);
  const [lensChoice, setLensChoice] = useState<readonly CreativeLens[]>();
  const [reference, setReference] = useState<string>();
  const [continuing, setContinuing] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [matrix, setMatrix] = useState(false);
  const [useCurrent, setUseCurrent] = useState(false);
  const [restricted, setRestricted] = useState(false);
  const [deepMode, setDeepMode] = useState(false);
  const [rehearsalEnabled, setRehearsalEnabled] = useState(false);
  const [rehearsalPicked, setRehearsalPicked] = useState<readonly string[]>([]);
  const [editorFocusInChrome, setEditorFocusInChrome] = useState(false);
  const [tasteOpen, setTasteOpen] = useState(false);
  const [sealAutoIdle, setSealAutoIdle] = useState<boolean>(() => loadSealAutoIdle());
  const [sealBundle, setSealBundle] = useState<ChapterSealBundle | null>(null);
  const [sealBusy, setSealBusy] = useState(false);
  const [sealError, setSealError] = useState<string | null>(null);
  const [sealSelectedIds, setSealSelectedIds] = useState<ReadonlySet<string>>(() => new Set());
  const [sealCommitting, setSealCommitting] = useState(false);
  const [chapterSeals, setChapterSeals] = useState<readonly ChapterSealBundle[]>([]);
  const [diskChapterHashes, setDiskChapterHashes] = useState<ReadonlyMap<string, string>>(() => new Map());
  const [precedingLoadedBody, setPrecedingLoadedBody] = useState<{ readonly id: string; readonly epoch: number; readonly hash: string; readonly body: string } | null>(null);
  const [sealedChapterIds, setSealedChapterIds] = useState<ReadonlySet<string>>(() => new Set());
  const sealedChapterHashesRef = useRef<Map<string, string>>(new Map());
  const prevChapterForSealRef = useRef<string | null>(chapterId);
  const sealRequestSeqRef = useRef(0);
  const [polish, setPolish] = useState<Polish>();
  const [pinned, setPinned] = useState<{ id: string; body: string }>();
  const desk = useRef<HTMLElement>(null);
  const [taskFocus, setTaskFocus] = useState<TaskFocus | null>(null);
  const [topics, setTopics] = useState<readonly StudioTopicSummary[]>([]);
  const [topic, setTopic] = useState<StudioTopic | null>(null);
  const [extraTopic, setExtraTopic] = useState<StudioTopic | null>(null);
  const [version, setVersion] = useState<CandidateRef | null>(null);
  const [compare, setCompare] = useState<ComparePair | null>(null);
  const [jump, setJump] = useState<ReaderJump | null>(null);
  const [edit, setEdit] = useState<EditBuffer | null>(null);
  const [view, setView] = useState<"reading" | "discussion" | "stream">("reading");
  const [matrixJump, setMatrixJump] = useState(0);
  const matrixJumpCounter = useRef(0);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [draftMenuOpen, setDraftMenuOpen] = useState(false);
  const [instructionComposing, setInstructionComposing] = useState(false);
  const [previewOmitted, setPreviewOmitted] = useState<readonly string[]>([]);
  const [previewRemoved, setPreviewRemoved] = useState<readonly StudioMaterial[]>([]);
  const [previewPickup, setPreviewPickup] = useState<string | undefined>(undefined);
  const [panel, setPanel] = useState<Panel | null>(null);
  const [pending, setPending] = useState<PendingPreview | null>(null);
  const previewRequestSeqRef = useRef(0);
  const draftMenuRef = useRef<HTMLDivElement>(null);
  const draftMenuToggleRef = useRef<HTMLButtonElement>(null);
  const selectionBarRef = useRef<HTMLDivElement>(null);
  const [sessionSnapshot, setSessionSnapshot] = useState(() => ({
    id: session?.id ?? null,
    chapterId: session?.document.id ?? null,
    composing: session?.view.composing ?? false,
    clean: session !== null && !session.needsProtection && session.view.connected && !session.view.frozen && session.document.checkoutToken !== null,
    sha: session?.view.sha ?? null,
  }));
  useLayoutEffect(() => {
    const read = () => ({
      id: session?.id ?? null,
      chapterId: session?.document.id ?? null,
      composing: session?.view.composing ?? false,
      clean: session !== null && !session.needsProtection && session.view.connected && !session.view.frozen && session.document.checkoutToken !== null,
      sha: session?.view.sha ?? null,
    });
    const sync = () => {
      const next = read();
      setSessionSnapshot((prev) =>
        prev.id === next.id &&
        prev.chapterId === next.chapterId &&
        prev.composing === next.composing &&
        prev.clean === next.clean &&
        prev.sha === next.sha
          ? prev
          : next,
      );
    };
    sync();
    return session?.subscribe(sync);
  }, [session]);
  const [live, setLive] = useState<readonly LiveRun[]>([]);
  const [draftRace, setDraftRaceState] = useState<DraftRace | null>(null);
  const draftRaceRef = useRef<DraftRace | null>(null);
  const [streamId, setStreamId] = useState<string>();
  const [status, setStatus] = useState<string | null>(null);
  const [taskError, setError] = useState<string | null>(null);
  const [routingPref, setRoutingPref] = useState<ModelRoutingPreference>(() => loadModelRouting());
  const [routingOpen, setRoutingOpen] = useState(false);
  const [mentionQuery, setMentionQuery] = useState<{ readonly start: number; readonly end: number; readonly query: string } | null>(null);
  const [mentionActiveIdx, setMentionActiveIdx] = useState(0);
  const error = profilesCorrupt ? "档案状态异常，发送已暂停。请在模型档案窗核对。" : taskError;
  const [staleBrief, setStaleBrief] = useState<{ topicId: string; version: number } | null>(null);
  const [busy, setBusy] = useState(false);
  const [adopted, setAdopted] = useState<{ chapterId: string; title: string; label: string } | null>(null);
  const [fact, setFact] = useState<{ source: SelectedSource; suggestion?: string } | null>(null);
  const [official, setOfficial] = useState<{ title: string; text: string } | null>(null);
  const topicRef = useRef<StudioTopic | null>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  const editPromise = useRef<Promise<StudioCandidate> | null>(null);
  const positions = useRef(new Map<string, ReaderPosition>());
  const follow = useRef(new Map<string, number | "race">());
  const generation = useRef(0);
  const launchId = useRef<string | undefined>(undefined);
  const onboardingEntryId = useRef<string | undefined>(undefined);
  const firstChapterAppliedRef = useRef(false);
  const firstChapterPendingFocusRef = useRef(false);
  const candidate = topic === null || version === null ? null : resolveCandidate(topic, version);
  const candidateRun = candidate === null ? undefined : topic?.runs.find((run) => run.id === candidate.runId);
  const adoptedChapter = candidate === null ? undefined :
    topic?.adoptions.findLast((record) => sameCandidate(record.candidate, candidate.ref))?.chapterId;
  const officialChapter = candidate?.target.kind === "chapter" ? candidate.target.chapterId : adoptedChapter;
  const compareOptions = candidate === null || topic === null ? [] : topic.candidates.filter((item) => sameDestination(item.target, candidate.target));
  const raceNames = useMemo(() => new Map(topic?.runs.flatMap(({ id, task }) =>
    task.raceVariant ? [[id, raceLabels[task.raceVariant]] as const] : [])), [topic?.runs]);
  const inTopic = live.filter((run) => run.topicId === topic?.id);
  const focusedRun = view === "stream" && streamId ? topic?.runs.find((run) => run.id === streamId) : undefined;
  const selectedStream = !focusedRun || focusedRun.state === "running" ? inTopic.find((run) => run.runId === streamId) : undefined;
  // 只有尚未指定运行，或正在等双稿汇合时，才允许接着显示另一条流。
  const waitingForRace = draftRace && draftRace.topicId === topic?.id && draftRace.ticket === generation.current;
  const stream = selectedStream ?? (view === "stream" && (streamId === undefined || waitingForRace) ? inTopic.at(-1) : undefined);
  const latestRun = focusedRun && focusedRun.state !== "completed" ? focusedRun : topic?.runs.at(-1);
  const intent = taskFocus === null ? entrance === "draft" && scope === "selection" ? "revise" : entrance : taskFocus.intent;
  const configured = profiles.filter((profile) => profile.configured && !profilesCorrupt);
  const profileHint = (id: string) => {
    switch (profileStates?.[id]?.state) {
      case "disabled": return "已停用";
      case "corrupt": return "状态异常";
      case "unavailable": return "不可用";
      default: return "未配置";
    }
  };
  const selectedProfile = configured.find((profile) => profile.id === profileChoice);
  const firstConfiguredId = configured[0]?.id;
  useEffect(() => {
    if (profileChoice === null && firstConfiguredId !== undefined) setProfileChoice(firstConfiguredId);
  }, [profileChoice, firstConfiguredId]);
  // 双槽自动分流：仅在作者配置了独立轻量辅助模型且任务切换至审稿/提炼时自动选用
  useEffect(() => {
    if (configured.length < 2 || !routingPref.fastProfileId) return;
    const availableIds = configured.map((p) => p.id);
    const nextId = resolveRoutedProfileId({
      intent,
      routing: routingPref,
      availableIds,
      fallbackId: profileChoice ?? availableIds[0]!,
    });
    if (intent === "review" && nextId === routingPref.fastProfileId && nextId !== profileChoice) {
      setProfileChoice(nextId);
    }
  }, [intent, routingPref.fastProfileId, configured.length]);

  useEffect(() => {
    if (!onCritiqueAnchorsChange) return;
    if (!topic || !chapterId) {
      onCritiqueAnchorsChange([]);
      return;
    }
    const anchors: ChapterCritiqueAnchor[] = [];
    for (const op of topic.opinions) {
      const target = officialOpinionTarget(op, topic.runs);
      if (target?.chapterId === chapterId) {
        anchors.push({ opinionId: op.id, fileHashHex: target.fileHashHex, span: op.span, text: op.text });
      }
    }
    onCritiqueAnchorsChange(anchors);
  }, [topic, chapterId, onCritiqueAnchorsChange]);

  const lastFocusOpinionId = useRef<string | null>(null);
  useEffect(() => {
    if (!focusOpinionRequest || lastFocusOpinionId.current === focusOpinionRequest.id) return;
    lastFocusOpinionId.current = focusOpinionRequest.id;
    setPanel("opinions");
    onShow();
  }, [focusOpinionRequest, onShow]);

  const volume = listing.book.volumes.find((item) => item.id === volumeId);
  const preceding = volume === undefined ? undefined : listing.chapters.findLast((item) => item.volumeIndex <= volume.index);
  const nextTitle = `第${listing.chapters.filter((item) => item.volumeId === volumeId).length + 1}章`;
  useEffect(() => {
    if (chapterSeals.length === 0) {
      setDiskChapterHashes((prev) => (prev.size === 0 ? prev : new Map()));
      return;
    }
    const chapterIdSet = new Set(listing.chapters.map((ch) => ch.id));
    const targetIds = [...new Set(chapterSeals.map((seal) => seal.chapterId).filter((id) => chapterIdSet.has(id)))];
    if (targetIds.length === 0) return;
    let cancelled = false;
    void Promise.all(
      targetIds.map(async (id) => {
        try {
          const doc = await factClient.read({ id });
          return doc && doc.kind === "chapter" ? ([id, doc.fileHashHex] as const) : null;
        } catch {
          // 后台哈希复核失败时严格 fail-closed，不合并未经验证的封章角色
          return null;
        }
      }),
    ).then((entries) => {
      if (cancelled) return;
      const next = new Map<string, string>();
      for (const entry of entries) {
        if (entry !== null) next.set(entry[0], entry[1]);
      }
      setDiskChapterHashes(next);
    });
    return () => {
      cancelled = true;
    };
  }, [chapterSeals, listing.chapters, listing.mountId, maintenanceEpoch, factClient]);

  const liveChapterHashes = useMemo(() => {
    const map = new Map<string, string>(diskChapterHashes);
    if (sessionSnapshot.chapterId !== null && sessionSnapshot.sha !== null) {
      map.set(sessionSnapshot.chapterId, sessionSnapshot.sha);
    }
    return map;
  }, [diskChapterHashes, sessionSnapshot.chapterId, sessionSnapshot.sha]);
  const parsedWorldPoint = useMemo<{ readonly chapter: string; readonly edge: "start" | "end" } | null>(() => {
    if (world === "") return null;
    const sep = world.lastIndexOf("/");
    const edge = world.slice(sep + 1);
    if (sep >= 1 && (edge === "start" || edge === "end")) {
      return { chapter: world.slice(0, sep), edge };
    }
    return null;
  }, [world]);
  const sealTargetMode = useMemo<SealCharacterPoolInput["targetMode"]>(() => {
    if (taskFocus !== null) {
      return taskFocus.target.kind === "chapter"
        ? { kind: "chapter", chapterId: taskFocus.target.chapterId }
        : { kind: "append", precedingChapterId: taskFocus.target.previous?.chapterId ?? null };
    }
    if (scope === "append") {
      return { kind: "append", precedingChapterId: preceding?.id ?? null };
    }
    if (scope !== "none" && chapter !== undefined) {
      return { kind: "chapter", chapterId: chapter.id };
    }
    return { kind: "none" };
  }, [taskFocus, scope, preceding?.id, chapter?.id]);
  const { characterNames, sealOnlyCharacters, rehearsalCast } = useMemo(
    () =>
      resolveEligibleSealCharacterPool({
        chapters: listing.chapters,
        entities: listing.entities,
        seals: chapterSeals,
        targetMode: sealTargetMode,
        worldAsOf: scope === "append" && taskFocus === null ? parsedWorldPoint : null,
        liveChapterHashes,
      }),
    [listing.chapters, listing.entities, chapterSeals, sealTargetMode, scope, taskFocus, parsedWorldPoint, liveChapterHashes],
  );
  useEffect(() => {
    if (!continuing || preceding === undefined) return;
    if (session !== null && session.document.id === preceding.id && !session.needsProtection) return;
    if (precedingLoadedBody?.id === preceding.id && precedingLoadedBody.epoch === maintenanceEpoch) return;
    let cancelled = false;
    void Promise.resolve(factClient.read({ id: preceding.id }))
      .then((doc) => {
        if (cancelled || !doc || doc.kind !== "chapter") return;
        setPrecedingLoadedBody({ id: doc.id, epoch: maintenanceEpoch, hash: doc.fileHashHex, body: doc.body });
      })
      .catch(() => {
        // 只读前章脉搏辅助读取异常时保持空摘录，不伪造占位内容也不干扰主编辑会话
      });
    return () => {
      cancelled = true;
    };
  }, [continuing, preceding?.id, maintenanceEpoch, session, factClient, precedingLoadedBody?.id, precedingLoadedBody?.epoch]);

  const mentionItems = useMemo(() => {
    const list: MentionItem[] = [];
    if (!mentionQuery) return list;
    const q = mentionQuery.query.trim().toLowerCase();
    for (const entity of listing.entities) {
      if (!q || entity.name.toLowerCase().includes(q) || entity.aliases.some((a) => a.toLowerCase().includes(q))) {
        list.push({ id: `ent:${entity.id}`, kind: "设定", label: entity.name, insert: `「${entity.name}」` });
      }
    }
    for (const name of sealOnlyCharacters) {
      if (!q || name.toLowerCase().includes(q)) {
        list.push({ id: `seal-char:${name}`, kind: "设定", label: name, insert: `「${name}」` });
      }
    }
    for (const ch of listing.chapters) {
      if (!q || ch.title.toLowerCase().includes(q)) {
        list.push({ id: `ch:${ch.id}`, kind: "章节", label: ch.title, insert: `《${ch.title}》` });
      }
    }
    for (const line of listing.book.foreshadows) {
      if (line.resolvedAt !== undefined) continue;
      if (!q || line.note.toLowerCase().includes(q)) {
        list.push({ id: `fs:${line.id}`, kind: "伏笔", label: line.note.slice(0, 18), threadId: line.id });
      }
    }
    const firstThread = list.findIndex((item) => item.kind === "伏笔");
    return firstThread >= 8 ? [...list.slice(0, 7), list[firstThread]!] : list.slice(0, 8);
  }, [mentionQuery, listing.entities, sealOnlyCharacters, listing.chapters, listing.book.foreshadows]);

  function syncMentionTrigger(value: string, cursor: number, isComposing: boolean) {
    if (isComposing) { setMentionQuery(null); return; }
    const hit = matchMentionAtCursor(value, cursor);
    if (!hit) {
      setMentionQuery(null);
      return;
    }
    setMentionQuery(hit);
    setMentionActiveIdx(0);
  }

  function selectThread(id: string) {
    if (weaveForeshadowIds.includes(id)) return;
    if (!canWeave || (activeSummary && !publicThreads.some((item) => item.id === id))) {
      setStatus(taskFocus === null && scope === "none" ? "先选一个章节目标，再织入已公开的伏笔。" : weaveHint);
      return;
    }
    if (weaveForeshadowIds.length >= 8) {
      setStatus("一次最多织入 8 条伏笔，可以先取消一条。");
      return;
    }
    setWeaveForeshadowIds((ids) => [...ids, id]);
  }

  function applyMentionInsert(item: MentionItem) {
    if (!mentionQuery) return;
    invalidate();
    if (item.kind === "伏笔") selectThread(item.threadId);
    const insert = item.kind === "伏笔" ? "" : item.insert;
    const before = instruction.slice(0, mentionQuery.start);
    const after = instruction.slice(mentionQuery.end);
    const next = `${before}${insert}${after}`;
    setInstruction(next);
    setMentionQuery(null);
    const nextCursor = before.length + insert.length;
    requestAnimationFrame(() => {
      input.current?.focus();
      input.current?.setSelectionRange(nextCursor, nextCursor);
    });
  }
  const selectedVersion = selectedProfile && profileStates?.[selectedProfile.id]?.stateVersion;
  const currentChoice = useRef({ id: selectedProfile?.id, version: selectedVersion });
  useLayoutEffect(() => () => {
    previewRequestSeqRef.current += 1;
  }, [client, listing.mountId, chapterId, selectedProfile?.id, selectedVersion, profilesCorrupt]);
  useLayoutEffect(() => {
    currentChoice.current = { id: selectedProfile?.id, version: selectedVersion };
    const lost = !!profileChoice && !selectedProfile;
    const stale = pending !== null && (pending.task.profileId !== (selectedProfile?.id ?? "preview") ||
      pending.task.profileVersion !== selectedVersion);
    if (!lost && !stale && !profilesCorrupt) return;
    if (lost) setProfileChoice("");
    if (pending) resetPending();
    setError(profilesCorrupt ? null :
      lost ? "档案" + profileHint(profileChoice) + "。输入已保留，请重新选择。" :
      "档案已变化，原确认已失效。请重新核对参考。");
  }, [profileChoice, profilesCorrupt, selectedProfile, selectedVersion, pending]);
  const frozenTarget = pending === null ? taskFocus?.target : pending.task.target;
  const targetName = frozenTarget != null ? shortTarget(frozenTarget) : scope === "none" ? "不限定章节" : scope === "append" ?
    volume === undefined ? "请选择卷" : volumeEnd(volume.title) : chapter === undefined ? "请打开章节" : `《${chapter.title}》`;
  const candidateAction = taskFocus?.parents?.length === 1 ? taskFocus.parents[0] : taskFocus?.candidate;
  const reply = topic?.messages.find((message) => message.id === reference);
  // 追问只沿它回复的那条线找走向。跳回旧回信时，不借用后来另一条讨论的备选。
  const answered = reply?.replyTo === undefined ? undefined : topic?.runs.find((run) => run.task.id === reply.replyTo)?.task;
  const optionSource = answered?.optionMessageId ?? answered?.messageId;
  const optionReply = reply !== undefined && reply.options.length > 0 ? reply :
    topic?.messages.find((message) => message.id === optionSource && message.options.length > 0);
  const premiseLine = reply?.premises ?? candidate?.premises;
  const premiseText = new Map(premiseLine?.filter((p) => p.topicId === topic?.id).map((p) => [p.messageId, p.text]));
  const hasDraftChoice = intent === "discuss" && !reply?.samples && !matrix && optionReply !== undefined && optionReply.outline === undefined && scope !== "selection";
  const canUseLenses = intent !== "review" || taskFocus?.reviewMode === "continuity";
  const canWeave = (taskFocus !== null || scope !== "none") && (intent !== "review" || taskFocus?.reviewMode === "continuity");
  const activeDeepMode = deepMode && intent === "draft" ? true : undefined;
  const selectedRehearsalActors = useMemo(() => {
    const picked = rehearsalPicked.filter((name) => rehearsalCast.includes(name));
    return picked.length >= 2 ? picked : rehearsalCast.slice(0, Math.min(3, rehearsalCast.length));
  }, [rehearsalPicked, rehearsalCast]);
  const activeRehearsal = rehearsalEnabled && intent === "discuss" && selectedRehearsalActors.length >= 2 ? selectedRehearsalActors : undefined;
  const destination: DecisionDestination | null = taskFocus !== null ? taskFocus.target : scope === "append" ?
    { kind: "append", volumeId, previous: preceding === undefined ? null : { chapterId: preceding.id } } :
    scope === "none" || chapter === undefined ? null : { kind: "chapter", chapterId: chapter.id };
  const currentDecisions = topic === null || continuing ? [] : taskDecisions(topic, destination);
  const changedDirection = candidateAction !== undefined && (currentDecisions.length !== candidateAction.decisions.length ||
    currentDecisions.some((ref) => !candidateAction.decisions.some((item) => sameDecision(ref, item))));
  const selected = candidateAction !== undefined && !useCurrent ? candidateAction.decisions : currentDecisions;
  const suggested = canUseLenses ? suggestedForTask(instruction, topic, extraTopic, selected, intent === "discuss" ? [reply, optionReply] : [], candidateAction) : [];
  const activeLenses = canUseLenses && lensChoice !== undefined ? lensChoice : suggested;
  const focusedSpan = taskFocus?.span === undefined && taskFocus?.target.kind === "chapter" ? taskFocus.target.span : taskFocus?.span;
  const isNew = (topic === null || topic.runs.length === 0 || continuing && view !== "stream") && fact === null && stream === undefined;
  const isEmptyWelcome = isNew && !preceding && !taskFocus && !continuing;
  const canShowStarterExample = isEmptyWelcome && !matrix && Boolean(showStarterExample) && firstChapterIdea === undefined;
  const showTryExample = canShowStarterExample && instruction.trim() === "";
  const showClearExample = canShowStarterExample && starterExampleApplied && isStarterExampleText(instruction);
  const readingTrials = view === "discussion" && reply?.samples !== undefined;
  const readingOutline = view === "discussion" && reply?.outline !== undefined && !matrix;
  const reading = !isNew && (readingTrials || readingOutline || view === "reading" && candidate !== null) && taskFocus === null && stream === undefined;
  const brief = topic && !continuing ? currentBrief(topic, destination, currentDecisions) : undefined;

  const onSourceChapter = companion !== null && chapter !== undefined && companion.snapshot.chapterId === chapterId;
  const splitState = resolveStudioSplitState({
    // 保留其他章的伴写目标，避免把它停靠在当前正式稿旁边。
    hasChapter: chapter !== undefined && (companion === null || onSourceChapter),
    onSourceChapter,
    wide,
    matrix: matrix && panel !== "seal",
    editing: edit !== null,
    comparing: panel !== "seal" && (compare !== null || readingTrials),
    factOpen: fact !== null,
    view,
    hasCandidate: candidate !== null,
    isSpanReplacementCandidate:
      candidate !== null &&
      candidate.replacement !== null &&
      candidate.target.kind === "chapter" &&
      candidate.target.span !== null,
  });
  const { companionSide, deskSide, side, sideKind, canExpandWide, canCollapseToDeskSplit } = splitState;
  const firstGuideActive = firstChapterIdea !== undefined && !side;
  const canWriteFirstMyself = onQuickCreateChapter !== undefined && volume !== undefined && listing.chapters.length === 0;
  const firstStudioState: FirstChapterStudioStateInput | null = firstGuideActive ? {
    isNew,
    hasPending: pending !== null,
    previewBlocked: pending?.data.blocked === true,
    previewPanelOpen: panel === "materials",
    isStreaming: stream !== undefined,
    hasTopic: topic !== null,
    topicHasRuns: (topic?.runs.length ?? 0) > 0,
    view,
    entrance,
    readingTrials,
    hasCandidate: candidate !== null,
    candidateTargetKind: candidate?.target.kind,
    latestRunState: latestRun?.state,
    hasConfiguredProfile: configured.length > 0,
    hasSelectedProfile: selectedProfile !== undefined,
    profilesCorrupt: Boolean(profilesCorrupt),
    canWriteMyself: canWriteFirstMyself,
  } : null;
  const firstStage = firstStudioState === null ? null : resolveFirstChapterStudioStage(firstStudioState);
  const highlightPreview = firstStage?.highlight === "preview";
  const highlightWriteMyself = firstStage?.highlight === "write-myself" && isEmptyWelcome && !matrix;
  // 旧候选可以留在宽工作台供阅读。自由指令应按当下的正式稿取材，绝不混淆普通分屏与真实伴写快照。
  const companionTarget = companionSide || taskFocus?.companion ? companion?.snapshot : undefined;
  const sidePrompt = companionSide && !stream && view !== "stream" && taskFocus !== null && (isNew || taskFocus.intent !== "discuss" && !taskFocus.opinion);
  const recoveryVisible = isRecoveryCardVisible({
    factOpen: fact !== null,
    sidePrompt,
    isNew,
    hasTopic: topic !== null,
    view,
    hasStream: stream !== undefined,
    latestRun,
  });
  const recovery = recoveryVisible && latestRun !== undefined ? classifyRunRecovery(latestRun, instruction) : null;
  const topError = shouldSuppressTopError({ error, profilesCorrupt: Boolean(profilesCorrupt), recoveryVisible, latestRun }) ? null : error;
  const previewScopeKey = useMemo(() => {
    const taskFocusKey = taskFocus === null
      ? ""
      : JSON.stringify([
          taskFocus.companion ?? false,
          taskFocus.intent,
          taskFocus.target.kind === "chapter"
            ? [taskFocus.target.chapterId, taskFocus.target.fileHashHex, taskFocus.target.span?.from, taskFocus.target.span?.to, taskFocus.target.cursor]
            : [taskFocus.target.volumeId, taskFocus.target.previous?.chapterId, taskFocus.target.previous?.fileHashHex],
          taskFocus.candidate?.ref,
          taskFocus.parents?.map((item) => item.ref),
          taskFocus.span?.from,
          taskFocus.span?.to,
          taskFocus.microPolish,
          taskFocus.craftMode,
          taskFocus.hookArchetype,
          taskFocus.opinion?.id,
          taskFocus.reviewMode,
        ]);
    return buildPreviewScopeKey({
      topicId: topic?.id ?? null,
      topicRevision: topic?.revision ?? 0,
      intent,
      scope,
      volumeId,
      chapterId,
      continuing,
      matrix,
      allowDraft,
      taskFocusKey,
      maintenanceEpoch,
    });
  }, [topic?.id, topic?.revision, intent, scope, volumeId, chapterId, continuing, matrix, allowDraft, taskFocus, maintenanceEpoch]);
  const prevPreviewScopeRef = useRef(previewScopeKey);
  useLayoutEffect(() => {
    setWeaveForeshadowIds([]);
    setMentionQuery(null);
    if (pending?.task.weaveForeshadowIds) resetPending();
  }, [listing.mountId, chapterId, volumeId, scope, maintenanceEpoch, topic?.id, intent, taskFocus?.reviewMode]);
  useEffect(() => {
    if (prevPreviewScopeRef.current === previewScopeKey) return;
    prevPreviewScopeRef.current = previewScopeKey;
    setPreviewOmitted([]);
    setPreviewRemoved([]);
    setPreviewPickup(undefined);
  }, [previewScopeKey]);
  const previewFingerprint = useMemo(
    () =>
      buildLivePreviewFingerprint({
        scopeKey: previewScopeKey,
        instruction,
        weaveForeshadowIds,
        readerJury: taskFocus?.readerJury,
        craftMode: taskFocus?.craftMode,
        hookArchetype: taskFocus?.hookArchetype,
        deepMode: activeDeepMode,
        rehearsal: activeRehearsal,
        title,
        profileId: selectedProfile?.id ?? "preview",
        profileVersion: selectedVersion,
        povMode,
        entityId,
        world,
        styleId,
        restricted,
        polish,
        useCurrent,
        reference,
        lenses: canUseLenses ? lensChoice : undefined,
        sourcesCount: sources.length,
        sourcesHash: sources.map((item) => `${item.chapter}:${item.fileHashHex}:${item.quote}`).join("|"),
        decisionsKey: currentDecisions.map((ref) => `${ref.topicId}:${ref.id}:${ref.version}`).join(","),
        briefVersion: brief?.version,
        pickup: previewPickup,
        omitted: previewOmitted,
        sessionSha: sessionSnapshot.sha,
        sessionClean: sessionSnapshot.clean,
      }),
    [
      previewScopeKey,
      instruction,
      weaveForeshadowIds,
      taskFocus?.readerJury,
      taskFocus?.craftMode,
      taskFocus?.hookArchetype,
      activeDeepMode,
      activeRehearsal,
      title,
      selectedProfile?.id,
      selectedVersion,
      povMode,
      entityId,
      world,
      styleId,
      restricted,
      polish,
      useCurrent,
      reference,
      canUseLenses,
      lensChoice,
      sources,
      currentDecisions,
      brief?.version,
      previewPickup,
      previewOmitted,
      sessionSnapshot.sha,
      sessionSnapshot.clean,
    ],
  );
  const composerActive =
    visible &&
    fact === null &&
    !busy &&
    stream === undefined &&
    edit === null &&
    !profilesCorrupt &&
    (!reading || expanded) &&
    !(companionSide && candidate !== null && view === "reading");
  const livePreview = useStudioLivePreview({
    enabled: composerActive,
    composing: instructionComposing || sessionSnapshot.composing,
    pausedByPanel: pending !== null && panel === "materials",
    scopeKey: previewScopeKey,
    fingerprint: previewFingerprint,
    runPreview: async () => {
      const target = await resolveReadOnlyTarget(scope);
      if (target === undefined) return null;
      if (target === null && intent !== "discuss") return null;
      if (allowDraft && (target === null || optionReply === undefined)) return null;
      const text = resolveStudioInstruction({
        instruction,
        intent,
        audition: false,
        continuing,
        polish,
        craftMode: taskFocus?.craftMode,
        hookArchetype: taskFocus?.hookArchetype,
        hasBriefOrDecisions: Boolean(brief || currentDecisions.length > 0),
        taskFocus,
        allowEmpty: true,
      });
      const scene = candidateAction === undefined
        ? sceneChoice()
        : { ...candidateAction.scene, ...(polish === "style" && styleId !== "" ? { styleId } : {}) };
      const task = assembleStudioTask({
        topic,
        intent,
        instruction: text,
        target,
        profileId: selectedProfile?.id ?? "preview",
        profileVersion: selectedVersion,
        audition: false,
        continuing,
        allowDraft,
        weaveForeshadowIds,
        readerJury: taskFocus?.readerJury,
        craftMode: taskFocus?.craftMode,
        hookArchetype: taskFocus?.hookArchetype,
        deepMode: activeDeepMode,
        rehearsal: activeRehearsal,
        matrix,
        restricted,
        polish,
        useCurrent,
        changedDirection,
        decisions: continuing || topic === null || (intent === "review" && candidateAction === undefined) ? [] : taskDecisions(topic, target),
        taskFocus,
        reply,
        optionReply,
        canUseLenses,
        lensChoice,
        sources,
        scene,
        pickup: previewPickup,
        omitted: previewOmitted,
      });
      const data = await client.preview(topic === null ? null : topic.id, task);
      return {
        topicId: topic === null ? null : topic.id,
        task,
        data,
        omitted: previewOmitted,
        removed: mergeRemovedMaterials(previewOmitted, previewRemoved, data.materials),
        checkedKeys: computeCheckedMaterialKeys(data.materials, previewOmitted),
      };
    },
  });
  const activeSummary = pending ?? livePreview.summary;
  const publicThreads = activeSummary?.data.openThreadItems?.filter((item) => item.hasPublicPlant === true) ?? [];
  const nextHandoffView = useMemo(() => {
    if (!isNew || !continuing || preceding === undefined) return null;
    const expectedPrecedingHash = liveChapterHashes.get(preceding.id);
    const precedingBody =
      session !== null && session.document.id === preceding.id && !session.needsProtection
        ? session.document.body
        : precedingLoadedBody?.id === preceding.id &&
            (expectedPrecedingHash === undefined || precedingLoadedBody.hash === expectedPrecedingHash)
          ? precedingLoadedBody.body
          : null;
    const tailMaterials = activeSummary ? handoffQuotes(activeSummary.data.materials) : [];
    const leadTail = tailMaterials.find((item) => !activeSummary?.omitted.includes(item.key))?.text ?? null;
    return buildNextChapterHandoffView({
      chapters: listing.chapters,
      preceding,
      seals: chapterSeals,
      precedingBody,
      tailExcerpt: leadTail,
      publicThreads,
      characterNames,
      liveChapterHashes,
    });
  }, [
    isNew,
    continuing,
    preceding,
    session,
    precedingLoadedBody,
    activeSummary,
    listing.chapters,
    chapterSeals,
    publicThreads,
    characterNames,
    liveChapterHashes,
  ]);
  // 常用胶囊保持原位，只有 @ 选到前三条之外的伏笔才腾出位置。
  const visibleIds = publicThreads.slice(0, 3).map((item) => item.id);
  const threadIds = weaveForeshadowIds.every((id) => visibleIds.includes(id))
    ? visibleIds : [...new Set([...weaveForeshadowIds, ...visibleIds])].slice(0, 3);
  useEffect(() => {
    const checked = pending ?? livePreview.summary;
    if (!checked?.task.weaveForeshadowIds) return;
    const invalid = unavailableThreads(checked.task, checked.data);
    if (invalid.some((id) => weaveForeshadowIds.includes(id))) {
      setWeaveForeshadowIds((ids) => ids.filter((id) => !invalid.includes(id)));
      invalidate();
      setStatus(weaveHint);
    }
  }, [livePreview.summary, pending, weaveForeshadowIds]);
  const previewMaterials = pending === null ? null :
    pending.data.materials.filter((item) => !pending.omitted.includes(item.key));
  const companionPreviewMaterials = activeSummary === null ? null :
    activeSummary.data.materials.filter((item) => !activeSummary.omitted.includes(item.key));
  const pendingEmptyContinuation = pending !== null && isEmptyContinuationPreview(pending.task, pending.data);
  const emptyPreview = pending !== null && !pending.task.continuation && pending.data.materials.length === 0
    ? describeEmptyPreview(pending.task, pending.data, pending.omitted.length, chapter !== undefined) : null;
  const referenceRead = useRef(0);
  useLayoutEffect(() => {
    const sync = () => { if (!session?.view.composing) onDockChange(visible && companionSide && companion !== null ? companion.snapshot : null); };
    if (!session?.view.composing) { sync(); return; }
    const stop = session.subscribe(() => {
      if (!session.view.composing) { stop(); sync(); }
    });
    return stop;
  }, [visible, companionSide, companion, onDockChange, session]);

  // 普通右侧分屏走独立 onSplitChange，让 App 复用 data-companion 布局保持正文可见，绝不虚构 OfficialTarget。
  const onSplitChangeRef = useRef(onSplitChange);
  onSplitChangeRef.current = onSplitChange;
  useLayoutEffect(() => {
    if (onSplitChange === undefined) return;
    const sync = () => { if (!session?.view.composing) onSplitChange(visible && deskSide); };
    if (!session?.view.composing) { sync(); return; }
    const stop = session.subscribe(() => {
      if (!session.view.composing) { stop(); sync(); }
    });
    return stop;
  }, [visible, deskSide, onSplitChange, session]);
  useLayoutEffect(() => () => { onSplitChangeRef.current?.(false); }, []);

  useEffect(() => {
    if (!draftMenuOpen) return;
    if (visible) { setDraftMenuOpen(false); return; }
    const onPointerDown = (event: PointerEvent) => {
      if (!draftMenuRef.current?.contains(event.target as Node)) setDraftMenuOpen(false);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        setDraftMenuOpen(false);
        draftMenuToggleRef.current?.focus();
      }
    };
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [draftMenuOpen, visible]);

  useLayoutEffect(() => {
    if (!companionTarget) return;
    const sync = () => {
      if (session?.view.composing || matchesSnapshot(session, companionTarget)) return;
      resetPending();
      livePreview.clearSummary();
      if (pending) {
        setError("正式稿已变化，预览已失效。请核对原文并更新本次选区或章节。");
      }
    };
    sync();
    return session?.subscribe(sync);
  }, [pending, livePreview.summary, session, companionTarget, livePreview.clearSummary]);

  useLayoutEffect(() => {
    if (!maintenanceEpoch) return;
    resetPending();
    setPreviewOmitted([]);
    setPreviewRemoved([]);
    setPreviewPickup(undefined);
    livePreview.clearSummary();
    setPanel(null);
    referenceRead.current += 1;
    setPinned(undefined);
    if (pending || pinned) setStatus("卷章或伏笔已更新，请重新核对参考。");
  }, [maintenanceEpoch]);

  useLayoutEffect(() => {
    if (!profilesCorrupt && (!profileChoice || selectedProfile)) return;
    livePreview.clearSummary();
  }, [profilesCorrupt, profileChoice, selectedProfile, livePreview.clearSummary]);

  function setActive(next: StudioTopic | null) {
    if (topicRef.current?.id !== next?.id || topicRef.current?.revision !== next?.revision) resetPending();
    topicRef.current = next;
    setTopic(next);
  }

  // 回切主题与第二路登记可以按任意顺序返回，两边都要立即读到对方的更新。
  function setDraftRace(next: DraftRace | null) {
    draftRaceRef.current = next;
    setDraftRaceState(next);
  }

  function update(next: StudioTopic) {
    const current = topicRef.current;
    if (current === null || current.id !== next.id || current.revision > next.revision) return;
    setActive(next);
  }

  function report(cause: unknown) {
    setStaleBrief(cause instanceof StudioRpcError && cause.code === "STALE_SAMPLE" && topic && brief?.sample && !taskFocus
      ? { topicId: topic.id, version: brief.version } : null);
    if (cause instanceof StudioRpcError && cause.current !== undefined) update(cause.current);
    setError(errorMessage(cause));
  }

  function work(action: () => Promise<void>) {
    setStaleBrief(null);
    setBusy(true);
    setStatus(null);
    setError(null);
    void action().catch(report).finally(() => setBusy(false));
  }

  function resetPending() {
    previewRequestSeqRef.current += 1;
    setPending(null);
    setPanel((open) => open === "materials" ? null : open);
  }

  function invalidate() {
    resetPending();
    setError(null);
    setStatus(null);
  }

  function focusInput() {
    const owner = document.activeElement;
    requestAnimationFrame(() => {
      // 作者已转到前提、备注或正文时，迟一帧挂载的指令框不能夺走输入。
      if (document.activeElement !== owner && document.activeElement !== document.body) return;
      input.current?.focus({ preventScroll: true });
      input.current?.closest("form")?.scrollIntoView({ block: "nearest", inline: "nearest" });
    });
  }

  function changeTask(next: TaskFocus | null) {
    generation.current += 1;
    invalidate();
    setCompanion(null);
    setTaskFocus(next);
    setUseCurrent(false);
    setPolish(undefined);
    setMatrix(false);
    setMatrixJump(0);
    setLensChoice(undefined);
    setAllowDraft(false);
    setPanel(null);
    setJump(null);
    focusInput();
  }

  // 作者可能粘贴与示例相同的文字。只有按钮填入、尚未改过的内容才跟随入口切换。
  function setInstruction(next: SetStateAction<string>, fromExample = false) {
    updateInstruction(next);
    setStarterExampleApplied(fromExample);
  }

  function switchEntrance(next: Entrance, notifyShow = true) {
    setExpanded(next !== "discuss" || !reply?.samples);
    setContinuing(false);
    changeTask(null);
    setFact(null);
    setEntrance(next);
    if (showClearExample) setInstruction(starterExampleText(next), true);
    if (next === "draft" && scope === "none") setScope("append");
    if (next === "discuss" && topic === null && chapter === undefined) setScope("none");
    setView(next === "discuss" ? "discussion" : "reading");
    setCompare(null);
    setHistoryOpen(false);
    if (topic !== null && !reference) setReference(activeReference(topic));
    if (notifyShow) onShow();
  }

  function applyMatrixNavigation(decision: MatrixNavigationDecision) {
    if (decision.kind === "jump-existing") {
      switchEntrance("discuss");
      setWide(true);
      matrixJumpCounter.current += 1;
      setMatrixJump(matrixJumpCounter.current);
      return;
    }
    if (decision.kind === "new-matrix-topic") {
      startNew("discuss", decision.resetInstruction);
      setMatrix(true);
      setWide(true);
      setScope(chapter === undefined ? "append" : "chapter");
      setExpanded(true);
      return;
    }
    if (decision.kind === "toggle-matrix") {
      invalidate();
      setPanel((open) => open === "materials" ? null : open);
      setMatrix(decision.nextMatrix);
      if (decision.nextMatrix) setWide(true);
      if (decision.ensureScope) {
        setScope((current) => current === "none" ? (chapter === undefined ? "append" : "chapter") : current);
        setExpanded(true);
      }
      focusInput();
      return;
    }
    switchEntrance("discuss");
    setMatrix(true);
    setWide(true);
    setScope((current) => current === "none" ? (chapter === undefined ? "append" : "chapter") : current);
    setExpanded(true);
    focusInput();
  }

  function openMatrix() {
    const existing = topicRef.current === null ? undefined : latestMatrixMessage(topicRef.current.messages);
    applyMatrixNavigation(resolveMatrixNavigation({
      entry: "toolbar",
      visible,
      view,
      entrance,
      matrix,
      hasExistingMatrix: existing !== undefined,
      hasTaskFocus: taskFocus !== null,
      factOpen: fact !== null,
      side: companionSide,
    }));
  }

  function startNew(next: Entrance, reset = true) {
    // 即使原主题也为空，切换入口仍会作废预览和发送序号，保留后台赛马供运行条回切。
    switchEntrance(next);
    setActive(null);
    setExtraTopic(null);
    setReference(undefined);
    setVersion(null);
    setTitle("");
    setScope(next === "discuss" ? "none" : "append");
    setVolumeId(initialVolume === undefined ? "" : initialVolume.id);
    setPovMode("inherit");
    setRestricted(false);
    setPinned(undefined);
    setEntityId("");
    setWorld("");
    setStyleId("");
    setSources([]);
    if (reset) setInstruction("");
  }

  function startNext() {
    setDraftMenuOpen(false);
    setWide(false);
    startNew("draft");
    setContinuing(true);
    if (!initialVolume) return;
    const last = listing.chapters.findLast((item) => item.volumeIndex <= initialVolume.index);
    if (!last) return;
    const ticket = generation.current;
    work(async () => {
      const summaries = await client.listTopics();
      let latest: { topic: StudioTopic; at: number } | undefined;
      for (const row of summaries) {
        if (latest && row.updatedAt < latest.at) break;
        if (!row.chapterIds.includes(last.id)) continue;
        const previous = await client.readTopic(row.id);
        const adoption = previous.adoptions.findLast((item) => item.chapterId === last.id);
        if (adoption && (!latest || adoption.at > latest.at)) latest = { topic: previous, at: adoption.at };
      }
      if (latest && ticket === generation.current) setActive(latest.topic);
    });
  }

  function resumeOrStart(next: Entrance) {
    setDraftMenuOpen(false);
    if (!visible) setWide(false);
    if (!companion && topic === null && taskFocus === null && fact === null && entrance === next) {
      if (chapter !== undefined && instruction === "") setVolumeId(chapter.volumeId);
      onShow();
      focusInput();
    } else startNew(next, topic !== null);
  }

  // 左栏点击会同帧将 visible 置为 true，记录点击前状态以区分首次定位与已在讨论页新开主题。
  const wasVisible = useRef(visible);
  useEffect(() => {
    if (launchRequest === undefined || launchId.current === launchRequest.id) return;
    launchId.current = launchRequest.id;
    if (launchRequest.inlineMode) {
      invalidate();
      setCompanion(null);
      setPanel(null);
      setMatrix(false);
      setContinuing(false);
      setWide(false);
      setExpanded(true);
      setView("reading");
      onShow();
      if (launchRequest.inlineMode === "selection" && chapter !== undefined) {
        work(async () => {
          const target = await captureSelection();
          const focus: TaskFocus = {
            intent: "revise",
            target,
            ...(launchRequest.craftMode === undefined ? {} : { craftMode: launchRequest.craftMode }),
            ...(launchRequest.hookArchetype === undefined ? {} : { hookArchetype: launchRequest.hookArchetype }),
          };
          changeTask(focus);
          if (launchRequest.polish) setPolish(launchRequest.polish);
          const resolvedInstruction = resolveStudioInstruction({
            instruction: launchRequest.instruction ?? "",
            intent: "revise",
            audition: false,
            continuing: false,
            polish: launchRequest.polish,
            craftMode: launchRequest.craftMode,
            hookArchetype: launchRequest.hookArchetype,
            hasBriefOrDecisions: false,
            taskFocus: focus,
            allowEmpty: true,
          });
          if (launchRequest.instruction !== undefined) setInstruction(launchRequest.instruction);
          else if (resolvedInstruction) setInstruction(resolvedInstruction);
          const shouldAutoSubmit = Boolean(launchRequest.autoSubmit && resolvedInstruction.trim() && selectedProfile !== undefined);
          if (shouldAutoSubmit && selectedProfile !== undefined) {
            const currentTopic = topicRef.current;
            const task = assembleStudioTask({
              topic: currentTopic,
              intent: "revise",
              instruction: resolvedInstruction.trim(),
              target,
              profileId: selectedProfile.id,
              profileVersion: selectedVersion,
              audition: false,
              continuing: false,
              allowDraft: false,
              weaveForeshadowIds,
              craftMode: launchRequest.craftMode,
              hookArchetype: launchRequest.hookArchetype,
              matrix: false,
              restricted,
              polish: launchRequest.polish,
              useCurrent: false,
              changedDirection: false,
              decisions: currentTopic === null ? [] : taskDecisions(currentTopic, target),
              taskFocus: focus,
              reply,
              optionReply,
              canUseLenses,
              lensChoice,
              sources,
              scene: sceneChoice(),
              omitted: [],
            });
            const data = await client.preview(currentTopic?.id ?? null, task);
            const readiness = evaluateSendReadiness({
              showOnly: false,
              firstGuideActive,
              topicId: currentTopic?.id ?? null,
              freshTask: task,
              freshPreview: data,
              activeOmitted: [],
              summary: null,
            });
            if (readiness.kind === "review") {
              showPreview({
                topicId: currentTopic?.id ?? null,
                task,
                data,
                omitted: [],
                removed: [],
                checkedKeys: computeCheckedMaterialKeys(data.materials, []),
                syncLivePreview: false,
              });
              setPanel("materials");
              return;
            }
            await send(task, data, readiness.omitted, readiness.checkedKeys);
            return;
          }
          requestAnimationFrame(() => focusInput());
        });
      } else {
        changeTask(null);
        setEntrance("draft");
        setScope(chapter !== undefined ? "cursor" : "append");
        if (launchRequest.instruction) setInstruction(launchRequest.instruction);
        const shouldAutoSubmit = Boolean(launchRequest.autoSubmit && launchRequest.instruction?.trim() && selectedProfile !== undefined);
        if (shouldAutoSubmit && selectedProfile !== undefined && chapter !== undefined) {
          work(async () => {
            const target = await captureTarget("cursor", volumeId, title);
            const currentTopic = topicRef.current;
            const task = assembleStudioTask({
              topic: currentTopic,
              intent: "draft",
              instruction: launchRequest.instruction!.trim(),
              target,
              profileId: selectedProfile.id,
              profileVersion: selectedVersion,
              audition: false,
              continuing: false,
              allowDraft: false,
              weaveForeshadowIds,
              craftMode: launchRequest.craftMode,
              hookArchetype: launchRequest.hookArchetype,
              deepMode: deepMode ? true : undefined,
              matrix: false,
              restricted,
              polish: undefined,
              useCurrent: false,
              changedDirection: false,
              decisions: currentTopic === null ? [] : taskDecisions(currentTopic, target),
              taskFocus: null,
              reply,
              optionReply,
              canUseLenses,
              lensChoice,
              sources,
              scene: sceneChoice(),
              omitted: [],
            });
            const data = await client.preview(currentTopic?.id ?? null, task);
            const readiness = evaluateSendReadiness({
              showOnly: false,
              firstGuideActive,
              topicId: currentTopic?.id ?? null,
              freshTask: task,
              freshPreview: data,
              activeOmitted: [],
              summary: null,
            });
            if (readiness.kind === "review") {
              showPreview({
                topicId: currentTopic?.id ?? null,
                task,
                data,
                omitted: [],
                removed: [],
                checkedKeys: computeCheckedMaterialKeys(data.materials, []),
                syncLivePreview: false,
              });
              setPanel("materials");
              return;
            }
            await send(task, data, readiness.omitted, readiness.checkedKeys);
          });
        } else {
          requestAnimationFrame(() => focusInput());
        }
      }
      return;
    }
    const isSidebarMatrix = Boolean(launchRequest.matrix) && !launchRequest.instruction && !launchRequest.source && !launchRequest.revise;
    if (isSidebarMatrix) {
      const existing = topicRef.current === null ? undefined : latestMatrixMessage(topicRef.current.messages);
      applyMatrixNavigation(resolveMatrixNavigation({
        entry: "sidebar",
        visible: visible && wasVisible.current,
        view,
        entrance,
        matrix,
        hasExistingMatrix: existing !== undefined,
        hasTaskFocus: taskFocus !== null,
        factOpen: fact !== null,
        side: companionSide,
      }));
      return;
    }
    const preserveMatrixInstruction = Boolean(launchRequest.matrix) && launchRequest.instruction === "";
    if (!visible) setWide(Boolean(launchRequest.matrix));
    startNew(launchRequest.revise ? "draft" : "discuss", !preserveMatrixInstruction);
    if (launchRequest.matrix) {
      setMatrix(true);
      setWide(true);
      setScope(chapter === undefined ? "append" : "chapter");
      setExpanded(true);
    }
    if (launchRequest.revise) setScope("selection");
    if (launchRequest.source !== undefined) {
      setSources([launchRequest.source]);
      setScope("append");
    }
    if (launchRequest.instruction !== undefined && !preserveMatrixInstruction) setInstruction(launchRequest.instruction);
  }, [launchRequest]);

  // 首章实操仅在当前实例空书起步态把初始想法一次性灌入原生指令框，绝不覆写手改、退出时绝不清空。
  useEffect(() => {
    if (firstChapterIdea === undefined || firstChapterAppliedRef.current) return;
    firstChapterAppliedRef.current = true;
    if (listing.chapters.length !== 0 || topicRef.current !== null || continuing) return;
    const nextEntrance = firstChapterIntent ?? "draft";
    invalidate();
    setEntrance(nextEntrance);
    setScope(nextEntrance === "discuss" ? "none" : "append");
    setView(nextEntrance === "discuss" ? "discussion" : "reading");
    setInstruction((current) => (current.length === 0 ? firstChapterIdea : current), false);
    setStarterExampleApplied(false);
    if (visible) focusInput();
    else firstChapterPendingFocusRef.current = true;
  }, [firstChapterIdea, firstChapterIntent]);

  useEffect(() => {
    if (!visible || !firstChapterPendingFocusRef.current) return;
    firstChapterPendingFocusRef.current = false;
    if (firstChapterIdea !== undefined) focusInput();
  }, [visible, firstChapterIdea]);

  // 仅在新空书起步态一次性承接书架的新建路径，切到对应模式并聚焦输入框，不改动已有输入也不自动发送。
  useEffect(() => {
    if (onboardingEntry === undefined || onboardingEntryId.current === onboardingEntry.id) return;
    onboardingEntryId.current = onboardingEntry.id;
    if (firstChapterIdea !== undefined) return;
    if (listing.chapters.length !== 0 || topicRef.current !== null || continuing) return;
    switchEntrance(onboardingEntry.intent, false);
  }, [onboardingEntry, firstChapterIdea]);

  useEffect(() => {
    wasVisible.current = visible;
  }, [visible]);

  useEffect(() => {
    let open = true;
    const refresh = () => client.listTopics().then((items) => { if (open) setTopics(items); });
    void refresh().catch(report);
    const off = client.onRunEvent((event) => {
      if (event.event !== "terminal") {
        setLive((runs) => runs.map((run) => {
          if (run.runId !== event.runId || run.topicId !== event.topicId) return run;
          if (event.event === "usage") return { ...run, usage: event.usage };
          if (event.event === "delta") {
            return {
              ...run,
              preview: run.preview + event.text,
              ...(event.text.length > 0 ? { thinking: false } : {}),
            };
          }
          if (event.event === "phase") {
            if (event.draftOption !== undefined) {
              return { ...run, phase: event.phase, draftOption: event.draftOption, preview: "", lookups: 0, thinking: false };
            }
            if (event.phase === "tool") return { ...run, phase: event.phase, preview: "", lookups: run.lookups + 1, thinking: false };
            return { ...run, phase: event.phase };
          }
          // 兼容推理模型先发 thinking 信号再输出正文流的事件流。
          if ((event as { readonly event: string }).event === "thinking") {
            return { ...run, thinking: true };
          }
          return run;
        }));
        return;
      }
      void client.readTopic(event.topicId).then((fresh) => {
        if (!open) return;
        update(fresh);
        if (event.topicId !== topicRef.current?.id) return;
        const result = fresh.runs.find((run) => run.id === event.runId);
        if (result === undefined) throw new Error("运行已经结束，但主题中找不到对应记录。");
        const ticket = follow.current.get(event.runId);
        // 赛马由两路共同决定最终阅读对象，单路终态只更新主题和自己的进度条。
        if (ticket === "race") return;
        if (ticket !== generation.current) {
          setStatus(event.result === null ? "原任务已结束，可在运行记录中查看。" : `新稿 ${candidateLabel(event.result, fresh.candidates)} 已留下，当前所读稿件未切换。`);
          return;
        }
        if (event.state !== "completed") {
          if (event.state === "failed") setInstruction((value) => value || result.task.instruction);
          setStreamId(result.id);
          setView("stream");
          if (event.message !== null) setError(event.message);
          return;
        }
        setContinuing(false);
        setTaskFocus((current) => current?.intent === "discuss" || current?.companion && current.intent === "review" ? current : null);
        setUseCurrent(false);
        setMatrix(false);
        setPolish(undefined);
        setAllowDraft(false);
        resetPending();
        if (event.result !== null) {
          setExpanded(false);
          const completed = resolveCandidate(fresh, event.result);
          if (completed.revision) {
            const { span, insert } = completed.revision;
            setJump({ ref: event.result, span: exactSpan(completed.text, span.from, span.from + insert.length) });
          } else setJump(null);
          setVersion(event.result);
          setView("reading");
          setEntrance("draft");
          setCompare(null);
          setPanel(null);
        } else if (result.task.intent === "review") {
          setVersion(result.task.candidate ?? null);
          setView(result.task.candidate === undefined ? "discussion" : "reading");
          setPanel("opinions");
        } else {
          setView("discussion");
          if (result.task.audition || result.task.matrix) setExpanded(false);
          setReference(activeReference(fresh));
        }
      }).catch(report).finally(() => {
        follow.current.delete(event.runId);
        if (open) setLive((runs) => runs.filter((run) => run.runId !== event.runId));
      });
      void refresh().catch(report);
    });
    return () => { open = false; off(); };
  }, [client]);

  useLayoutEffect(() => {
    if (!draftRace || busy || !canJoinDraftRace(draftRace, live)) return;
    const { topicId, ticket, actionId, subtextId } = draftRace;
    setDraftRace(null);
    if (topic?.id !== topicId || ticket !== generation.current) return;
    const action = topic.runs.find((run) => run.id === actionId);
    const subtext = topic.runs.find((run) => run.id === subtextId);
    const a = action?.state === "completed" && action.result ? resolveCandidate(topic, action.result) : null;
    const b = subtext?.state === "completed" && subtext.result ? resolveCandidate(topic, subtext.result) : null;
    const completed = a ?? b;
    if (Boolean(a) !== Boolean(b)) {
      const missing = !a ? action : subtext;
      if (missing?.state === "cancelled") {
        setError((previous) => previous === missing.message ? null : previous);
        setStatus("另一路已停止，已打开完成的稿件。");
      } else setError((previous) => previous ?? missing?.message ?? "有一路未生成可用稿件，请查看生成记录。");
    }
    if (!completed) {
      const primary = action?.state === "failed" ? action : subtext?.state === "failed" ? subtext : (action ?? subtext);
      if (primary) setStreamId(primary.id);
      if (primary?.state === "failed") {
        setInstruction((value) => value || primary.task.instruction);
        setError((previous) => previous ?? primary.message ?? "两路均未生成可用稿件，请查看生成记录。");
      }
      setView("stream");
      return;
    }
    resetPending();
    setContinuing(false);
    setTaskFocus(null);
    setUseCurrent(false);
    setExpanded(false);
    setJump(null);
    setVersion(completed.ref);
    setView("reading");
    setEntrance("draft");
    if (a && b) setWide(true);
    setCompare(a && b ? [a, b] : null);
    setPanel(null);
  }, [draftRace, busy, live, topic]);

  async function openTopic(id: string, focusRunId?: string) {
    resetPending();
    if (edit !== null) await saveEdit();
    setCompanion(null);
    if (!visible) setWide(false);
    const previous = topicRef.current?.id;
    const local = focusRunId !== undefined && previous === id ? topicRef.current : null;
    const next = local ?? await client.readTopic(id);
    const { view, streamId, target, followId, version, entrance, panel } = resolveTopicOpening(next, local ? live : [], focusRunId);
    // 同主题内回看正在等待的赛马，保留两路共用的跟进序号，避免打断第二路登记。
    if (local && followId && waitingForRace && follow.current.get(followId) === "race") {
      setStreamId(followId);
      setView("stream");
      onShow();
      return;
    }
    const ticket = ++generation.current;
    const resumed = followTopicOpening(follow.current, draftRaceRef.current, { topicId: id, ticket, focusRunId, followId });
    if (resumed) setDraftRace(resumed);
    setActive(next);
    setContinuing(false);
    setExpanded(false);
    setVersion(version);
    setStreamId(streamId);
    setView(view);
    setEntrance(entrance);
    setReference(activeReference(next));
    setScope(target === null || target === undefined ? "none" : target.kind === "append" ? "append" : "chapter");
    if (target?.kind === "append") {
      setTitle(target.authorTitle === true ? target.title : "");
      setVolumeId(target.volumeId);
    }
    if (previous !== id) {
      setInstruction("");
      setPovMode("inherit"); setEntityId(""); setWorld(""); setStyleId("");
      setRestricted(false); setPinned(undefined);
    }
    setUseCurrent(false);
    setPolish(undefined);
    setMatrix(false);
    setMatrixJump(0);
    setLensChoice(undefined);
    setSources([]);
    setAllowDraft(false);
    setTaskFocus(null);
    setHistoryOpen(false);
    setPanel(panel);
    setCompare(null);
    setJump(null);
    setExtraTopic(null);
    setFact(null);
    onShow();
  }

  async function getTarget(requestedScope = scope): Promise<WritingTarget | null> {
    if (taskFocus !== null) return taskFocus.target;
    if (requestedScope === "none") return null;
    if (requestedScope === "append" && volume === undefined) throw new Error("请先选定一个可写的卷。");
    return await captureTarget(requestedScope, volumeId, title);
  }

  async function captureSelection(): Promise<SelectedSource> {
    const target = await captureTarget("selection", volumeId, title);
    if (target.kind !== "chapter" || target.span === null) throw new Error("请回到正式正文，先圈选一段原文。");
    return { ...target, span: target.span };
  }

  function preparePassage(action: CompanionAction, snapshot: OfficialTarget, reset: boolean) {
    const next = action === "discuss" ? "discuss" : "draft";
    if (reset) startNew(next);
    else {
      // 换工具或重选原句仍属当前主题，保留作者的保密、视角、辅助和回复对象。
      generation.current += 1;
      invalidate();
      setPanel(null);
      setHistoryOpen(false);
      setAllowDraft(false);
      setJump(null);
      setVersion(null);
      setEntrance(next);
      if (action !== companion?.action) setPolish(undefined);
      focusInput();
    }
    referenceRead.current += 1;
    setView("discussion");
    setCompanion({ snapshot, action });
    setWide(false);
    setScope(snapshot.span ? "selection" : "chapter");
    setTaskFocus({ companion: true, intent: action, target: snapshot,
      ...(action === "review" ? { reviewMode: taskFocus?.reviewMode ?? "blind" } : {}) });
  }

  function beginCompanion(action: CompanionAction, reset = true) {
    work(async () => {
      const snapshot = await captureTarget(hasSelection || action === "revise" ? "selection" : "chapter", volumeId, title);
      if (snapshot.kind !== "chapter") throw new Error("请先打开要伴写的正式章。");
      preparePassage(action, snapshot, reset);
    });
  }

  function checkCompanion() {
    if (companionTarget && !matchesSnapshot(session, companionTarget)) {
      throw new Error("正式稿已变化，尚未发送。请核对原文并更新本次选区或章节。");
    }
  }

  const refocus = useRef(false);
  useLayoutEffect(() => {
    if (!visible && refocus.current) {
      refocus.current = false;
      onFocusBody();
    }
  }, [visible, onFocusBody]);

  async function resolveReadOnlyTarget(requestedScope = scope): Promise<WritingTarget | null | undefined> {
    if (taskFocus !== null) {
      if (companionTarget && !matchesSnapshot(session, companionTarget)) return undefined;
      return taskFocus.target;
    }
    if (requestedScope === "none") return null;
    if (requestedScope === "append") {
      if (volume === undefined) return undefined;
      const named = title.trim();
      const appendBase = {
        kind: "append" as const,
        volumeId: volume.id,
        volumeTitle: volume.title,
        title: named || `第 ${listing.chapters.filter((item) => item.volumeId === volume.id).length + 1} 章`,
        ...(named === "" ? {} : { authorTitle: true as const }),
      };
      if (preceding === undefined) return { ...appendBase, previous: null };
      if (
        session !== null &&
        session.document.id === preceding.id &&
        !session.needsProtection &&
        !session.view.frozen &&
        session.view.connected &&
        session.document.checkoutToken !== null
      ) {
        return {
          ...appendBase,
          previous: {
            chapterId: session.document.id,
            title: session.document.title,
            fileHashHex: session.view.sha,
            checkoutToken: session.document.checkoutToken,
          },
        };
      }
      if (session !== null && session.document.id === preceding.id && session.needsProtection) {
        return undefined;
      }
      const doc = await factClient.read({ id: preceding.id });
      if (doc.kind !== "chapter" || doc.checkoutToken === null || doc.hasOrderConflict) return undefined;
      return {
        ...appendBase,
        previous: {
          chapterId: doc.id,
          title: doc.title,
          fileHashHex: doc.fileHashHex,
          checkoutToken: doc.checkoutToken,
        },
      };
    }
    if (requestedScope === "chapter") {
      if (
        session === null ||
        session.needsProtection ||
        session.view.frozen ||
        !session.view.connected ||
        session.document.checkoutToken === null
      ) {
        return undefined;
      }
      return {
        kind: "chapter",
        chapterId: session.document.id,
        title: session.document.title,
        fileHashHex: session.view.sha,
        checkoutToken: session.document.checkoutToken,
        editSessionId: session.id,
        editSeq: session.view.editSeq,
        span: null,
      };
    }
    // 非伴写 selection/cursor 需读取编辑器选区，后台只读预览绝不触发 captureTarget/flush。
    return undefined;
  }

  function closeCompanion() {
    referenceRead.current += 1;
    refocus.current = true;
    onClose();
  }

  function closeDesk() {
    const finish = () => {
      if (side || chapter !== undefined) {
        referenceRead.current += 1;
        refocus.current = true;
      }
      onClose();
    };
    if (edit === null) finish();
    else onCandidate(finish);
  }

  function captureFact(extract: boolean) {
    invalidate();
    setCompanion(null);
    work(async () => {
      const selected = await captureSelection();
      if (extract) {
        changeTask({ intent: "review", target: selected, reviewMode: "facts" });
        setInstruction("只从圈选的场景提取可核对的事实提议。每条指明对应原句，不代替作者确认。");
      } else {
        generation.current += 1;
        setFact({ source: selected });
        setPanel(null);
      }
      onShow();
    });
  }

  function sceneChoice(): SceneChoice {
    const scene: SceneChoice = {
      ...(world === "" ? {} : { worldAsOf: chapterPoint(world) }),
      ...(styleId === "" ? {} : { styleId }),
    };
    if (povMode === "inherit") return scene;
    if (povMode === "none") return { ...scene, pov: null };
    if (povMode === "omniscient") return { ...scene, pov: { mode: povMode } };
    if (entityId === "") return { ...scene, pov: { mode: povMode } };
    return { ...scene, pov: { mode: povMode, entity: entityId } };
  }

  function previewTask(request: ManualPreviewRequest, onReady: (next: PendingPreview) => void | Promise<void>) {
    work(() => requestManualPreview(previewRequestSeqRef, client, topic?.id ?? null, request, onReady));
  }

  function showPreview(next: PendingPreview, fingerprint?: string) {
    setPending(next);
    if (next.syncLivePreview) livePreview.applyManualSnapshot(next, fingerprint);
  }

  function submit(
    showOnly: boolean,
    withDraft = allowDraft,
    mode?: "audition" | "write" | "unstuck" | "race" | { readonly craftMode: "story_ignite" | "proactive_next" | "plot_reversal" },
  ) {
    if (companion && !companionTarget) setCompanion(null);
    const craftDiscussMode = typeof mode === "object" ? mode.craftMode : undefined;
    const audition = mode === "audition";
    const unstuck = mode === "unstuck";
    const effectiveWithDraft = craftDiscussMode !== undefined ? false : withDraft;
    const effectiveContinuing = craftDiscussMode !== undefined ? false : continuing;
    const effectiveMatrix = craftDiscussMode !== undefined ? false : matrix;
    const activeCraftMode = craftDiscussMode ?? taskFocus?.craftMode;
    const activeHookArchetype = craftDiscussMode !== undefined ? undefined : taskFocus?.hookArchetype;
    const requestText = unstuck && !instruction.trim()
      ? unstuckPrompt
      : craftDiscussMode !== undefined && !instruction.trim()
        ? resolveStudioInstruction({
            instruction: "",
            intent: "discuss",
            audition: false,
            continuing: false,
            polish: undefined,
            craftMode: craftDiscussMode,
            hasBriefOrDecisions: false,
            taskFocus: null,
          })
        : instruction;
    if (unstuck) {
      setAllowDraft(false);
      setInstruction(requestText);
    }
    if (craftDiscussMode !== undefined) {
      setAllowDraft(false);
      setMatrix(false);
      setContinuing(false);
      setEntrance("discuss");
      setView("discussion");
      if (!instruction.trim()) setInstruction(requestText);
    }
    const requested = audition || unstuck || craftDiscussMode !== undefined ? "discuss" : mode === "write" ? "draft" : intent;
    if (
      showOnly &&
      pending !== null &&
      pending.task.intent === requested &&
      !!pending.task.audition === audition &&
      !!pending.task.unstuck === unstuck &&
      pending.task.craftMode === activeCraftMode &&
      pending.task.raceVariant === (mode === "race" ? "action" : undefined) &&
      (pending.task.allowDraft === true) === effectiveWithDraft
    ) {
      setPanel("materials");
      return;
    }
    const requestScope =
      craftDiscussMode === "story_ignite"
        ? (volume !== undefined ? "append" : "none")
        : craftDiscussMode !== undefined && scope === "none" && taskFocus === null
          ? (chapter !== undefined ? "chapter" : volume !== undefined ? "append" : "none")
          : (effectiveWithDraft || audition) && scope === "none"
            ? "append"
            : scope;
    if (audition || craftDiscussMode !== undefined) setScope(requestScope);
    if (effectiveWithDraft) { setAllowDraft(true); setScope(requestScope); }
    const primary = mode === undefined && effectiveWithDraft === allowDraft;
    // 赛马、破局与专项技法沿用作者剔除的材料，但不把特殊任务的预览写回主摘要。
    const inheritMaterials = primary || mode === "race" || unstuck || craftDiscussMode !== undefined;
    setPending(null);
    async function prepareTask(): Promise<StudioTaskInput | null> {
      if (selectedProfile === undefined && !showOnly) {
        if (configured.length > 0) throw new Error("上次选择的档案已不可用，请明确选择另一个模型档案。");
        await onConfigure();
        if (!profilesCorrupt) setStatus("指令已保留。选好模型档案后，再点发送。");
        return null;
      }
      checkCompanion();
      const text = resolveStudioInstruction({
        instruction: requestText,
        intent: requested,
        audition,
        continuing: effectiveContinuing,
        polish,
        craftMode: activeCraftMode,
        hookArchetype: activeHookArchetype,
        hasBriefOrDecisions: Boolean(brief || currentDecisions.length > 0),
        taskFocus: craftDiscussMode !== undefined ? null : taskFocus,
        allowEmpty: showOnly,
      });
      const target = craftDiscussMode !== undefined && taskFocus !== null
        ? (requestScope === "none" ? null : await captureTarget(requestScope, volumeId, title))
        : await getTarget(requestScope);
      if (target === null && requested !== "discuss") throw new Error("请先选定写作目标。");
      if (effectiveWithDraft && (target === null || optionReply === undefined)) throw new Error("请为起草选定走向的原答复与章节目标。");
      const scene = candidateAction === undefined || craftDiscussMode !== undefined
        ? sceneChoice()
        : { ...candidateAction.scene, ...(polish === "style" && styleId !== "" ? { styleId } : {}) };
      return assembleStudioTask({
        topic,
        intent: requested,
        instruction: text,
        target,
        profileId: selectedProfile?.id ?? "preview",
        profileVersion: selectedVersion,
        audition,
        continuing: effectiveContinuing,
        allowDraft: effectiveWithDraft,
        weaveForeshadowIds,
        readerJury: craftDiscussMode !== undefined ? undefined : taskFocus?.readerJury,
        unstuck,
        craftMode: activeCraftMode,
        hookArchetype: activeHookArchetype,
        raceVariant: mode === "race" ? "action" : undefined,
        deepMode: requested === "draft" && deepMode ? true : undefined,
        rehearsal: requested === "discuss" && rehearsalEnabled && selectedRehearsalActors.length >= 2 ? selectedRehearsalActors : undefined,
        matrix: effectiveMatrix,
        restricted,
        polish,
        useCurrent,
        changedDirection,
        decisions: effectiveContinuing || topic === null || (requested === "review" && candidateAction === undefined) ? [] : taskDecisions(topic, target),
        taskFocus: craftDiscussMode !== undefined ? null : taskFocus,
        reply,
        optionReply,
        canUseLenses,
        lensChoice,
        sources,
        scene,
        pickup: inheritMaterials ? previewPickup : undefined,
        omitted: inheritMaterials ? previewOmitted : [],
      });
    }
    previewTask({
      task: prepareTask, syncLivePreview: primary, removed: inheritMaterials ? previewRemoved : [],
    }, async (next) => {
      const { task, data, omitted } = next;
      const invalid = unavailableThreads(task, data);
      if (invalid.length) {
        setWeaveForeshadowIds((ids) => ids.filter((id) => !invalid.includes(id)));
        setStatus(weaveHint);
        return;
      }
      const readiness = evaluateSendReadiness({
        showOnly,
        firstGuideActive,
        topicId: next.topicId,
        freshTask: task,
        freshPreview: data,
        activeOmitted: omitted,
        summary: livePreview.summary,
      });
      if (readiness.kind === "review") {
        showPreview(next, previewFingerprint);
        setPanel("materials");
        return;
      }
      await send(task, data, readiness.omitted, readiness.checkedKeys);
    });
  }

  async function send(
    task: StudioTaskInput,
    preview: StudioPreview,
    omitted: readonly string[],
    explicitCheckedKeys?: readonly string[],
  ) {
    const sendPreviewSeq = previewRequestSeqRef.current;
    const sendTicket = generation.current;
    checkCompanion();
    if (preview.blocked) throw new Error("本次带入的参考待核对，请调整后再发送。");
    if (task.instruction.trim() === "") throw new Error("请先写下这次想说的话。");
    const verifyProfile = () => {
      if (currentChoice.current.id !== task.profileId || currentChoice.current.version !== task.profileVersion) {
        resetPending();
        livePreview.clearSummary();
        throw new Error("模型档案已变更，请重新核对参考。");
      }
    };
    verifyProfile();
    let current = topicRef.current;
    if (current === null) {
      const created = await client.editTopic({ kind: "create", title: Array.from(task.instruction.trim().split("\n")[0]!).slice(0, 60).join("") });
      if (previewRequestSeqRef.current !== sendPreviewSeq || generation.current !== sendTicket || topicRef.current !== null) {
        void client.listTopics().then(setTopics).catch(report);
        return;
      }
      current = created;
      setActive(created);
    } else if (current.revision !== task.expectedRevision) {
      resetPending();
      livePreview.clearSummary();
      throw new Error("主题已有新内容，请核对版本后重新查看参考。");
    }
    const omittedSet = new Set(omitted);
    const materials = preview.materials.filter((item) => !omittedSet.has(item.key));
    const checkedKeys = (explicitCheckedKeys ?? computeCheckedMaterialKeys(preview.materials, omitted))
      .filter((key) => !omittedSet.has(key));
    const baseRevision = current.revision;
    const approved: StudioTaskInput = {
      ...task,
      expectedRevision: baseRevision,
      ...(task.raceVariant === "action" ? { raceGroupId: crypto.randomUUID() } : {}),
      omitted,
      reviewedMaterials: checkedKeys,
    };
    checkCompanion();
    verifyProfile();
    const { runId } = await client.run(current.id, approved);
    const ticket = ++generation.current;
    const race = approved.raceVariant === "action" ? { topicId: current.id, ticket, actionId: runId } : null;
    if (race) setDraftRace(race);
    const quotes = task.continuation ? handoffQuotes(materials) : [];
    const start = task.pickup ? quotes.find((item) => item.key === task.pickup) : quotes[0];
    const track = (id: string, input: StudioTaskInput) => {
      follow.current.set(id, draftRaceRef.current?.actionId === runId ? "race" : ticket);
      setLive((runs) => [...runs, { topicId: current.id, runId: id, task: input, phase: "grounding", preview: "", stopping: false,
        startedAt: Date.now(), lookups: 0, handoff: start?.source }]);
    };
    track(runId, approved);
    setStreamId(runId);
    if (race || candidate === null || view === "discussion") setView("stream");
    setLensChoice(undefined);
    setAllowDraft(false);
    setSources([]);
    setWeaveForeshadowIds([]);
    setMentionQuery(null);
    resetPending();
    setPreviewOmitted([]);
    setPreviewRemoved([]);
    setPreviewPickup(undefined);
    livePreview.clearSummary();
    setPanel(null);
    setInstruction((value) => value === (task.unstuck || task.craftMode !== undefined ? task.instruction : instruction) ? "" : value);
    if (race) {
      const followActionAlone = () => {
        const active = draftRaceRef.current;
        if (active?.actionId !== runId) return;
        setDraftRace(null);
        if (follow.current.get(runId) === "race") follow.current.set(runId, active.ticket);
        return active.ticket;
      };
      try {
        update(await client.readTopic(current.id));
        const active = draftRaceRef.current;
        if (active?.actionId !== runId || active.ticket !== generation.current || topicRef.current?.id !== current.id) {
          followActionAlone();
          return;
        }
        verifyProfile();
        const second: StudioTaskInput = { ...approved, raceVariant: "subtext" };
        const { runId: subtextId } = await client.run(current.id, second);
        const merged = registerRaceSubtext(draftRaceRef.current, runId, subtextId);
        if (merged) setDraftRace(merged);
        track(subtextId, second);
      } catch (error) {
        const activeTicket = followActionAlone();
        // 第一路可能已在等待第二路时结束，未结束的由原终态监听接着跟进。
        const first = topicRef.current?.candidates.find((item) => item.runId === runId);
        if (first && generation.current === activeTicket) pick(first);
        throw error;
      }
    }
    update(await client.readTopic(current.id));
    setTopics(await client.listTopics());
  }

  function toggleMaterial(from: PendingPreview, key: string) {
    const omitted = from.omitted.includes(key) ? from.omitted.filter((value) => value !== key) : [...from.omitted, key];
    const removed = mergeRemovedMaterials(omitted, from.data.materials, from.removed);
    const task = from.task.pickup === key ? { ...from.task, pickup: undefined } : from.task;
    refreshMaterials(from, task, omitted, removed);
  }

  function refreshMaterials(from: PendingPreview, task: StudioTaskInput, omitted = from.omitted, removed = from.removed) {
    const nextTask = { ...task, omitted: omitted.length > 0 ? omitted : undefined };
    previewTask({ task: nextTask, removed, syncLivePreview: from.syncLivePreview }, (next) => {
      setPreviewOmitted(next.omitted);
      setPreviewRemoved(next.removed);
      setPreviewPickup(next.task.pickup);
      showPreview(next);
    });
  }

  function updatePreviewLenses(lenses: readonly CreativeLens[], from: PendingPreview) {
    setLensChoice(lenses);
    setPending(null);
    refreshMaterials(from, { ...from.task, lenses });
  }

  function chooseSegment(span: ExactSpan) {
    if (pending === null || pending.task.target?.kind !== "chapter") throw new Error("没有可分段的正式原文。");
    const target = { ...pending.task.target, span };
    // 分段后变为局部任务，整章赛马和原视角的伏笔选择不跟随。
    const task: StudioTaskInput = { ...pending.task, target, intent: pending.task.intent === "draft" ? "revise" : pending.task.intent,
      raceVariant: undefined, raceGroupId: undefined, weaveForeshadowIds: undefined };
    previewTask({ task, removed: pending.removed, syncLivePreview: pending.syncLivePreview }, (next) => {
      setTaskFocus({ ...taskFocus, intent: task.intent, target });
      if (companion) setCompanion({ ...companion, snapshot: target });
      setScope("selection");
      setPreviewOmitted([]);
      setPreviewRemoved([]);
      setPreviewPickup(undefined);
      showPreview(next);
      setStatus(`已限定为《${target.title}》中的一段 · ${intents[task.intent]}`);
    });
  }

  function cancel(run: LiveRun) {
    setLive((runs) => runs.map((item) => item.runId === run.runId ? { ...item, stopping: true } : item));
    void client.cancel(run.runId).then(({ accepted }) => {
      if (!accepted) setStatus("任务已经结束，请查看运行记录。");
    }, (cause: unknown) => {
      setLive((runs) => runs.map((item) => item.runId === run.runId ? { ...item, stopping: false } : item));
      report(cause);
    });
  }

  async function saveEdit(): Promise<StudioCandidate> {
    if (editPromise.current !== null) return await editPromise.current;
    const current = topicRef.current;
    if (current === null || candidate === null) throw new Error("请先打开要编辑的候选稿。");
    if (edit === null) return candidate;
    if (edit.text === edit.candidate.text) {
      setEdit(null);
      return edit.candidate;
    }
    if (edit.text.trim().length === 0) throw new Error("候选稿不能为空，手改内容仍在当前编辑框中。");
    const base = edit.candidate;
    const text = edit.text;
    setEdit({ ...edit, saving: true });
    const saving = client.editTopic({ kind: "editCandidate", topicId: current.id, expectedRevision: current.revision, candidate: base.ref, text })
      .then((fresh) => {
        const changed = fresh.candidates.findLast((item) => item.text === text && item.parents.some((ref) => sameCandidate(ref, base.ref)));
        if (changed === undefined) throw new Error("保存返回的候选与手改文字不一致，当前输入已保留。");
        update(fresh);
        const bookmark = positions.current.get(candidateKey(base.ref));
        if (bookmark !== undefined) positions.current.set(candidateKey(changed.ref), bookmark);
        setVersion(changed.ref);
        setCompare(null);
        setTaskFocus(null);
        setEdit(null);
        setJump(null);
        setStatus(`手改已保存为 ${candidateLabel(changed.ref, fresh.candidates)} · 尚未写入正式稿`);
        return changed;
      });
    editPromise.current = saving;
    try {
      return await saving;
    } finally {
      editPromise.current = null;
      setEdit((value) => value === null ? null : { ...value, saving: false });
    }
  }

  function onCandidate(action: (item: StudioCandidate) => void | Promise<void>) {
    work(async () => action(await saveEdit()));
  }

  function pick(item: StudioCandidate, keepCompare = false) {
    generation.current += 1;
    invalidate();
    setCompanion(null);
    setVersion(item.ref);
    if (!keepCompare) setCompare(null);
    setView("reading");
    setMatrixJump(0);
    setTaskFocus(null);
    setJump(null);
    setPanel(null);
  }

  function showComparison(item: StudioCandidate) {
    generation.current += 1;
    resetPending();
    setExpanded(false);
    if (compare !== null) { setCompare(null); return; }
    const other = compareOptions.findLast((option) => !sameCandidate(option.ref, item.ref));
    if (other === undefined) throw new Error("该目标还没有另一份稿件。");
    setWide(true);
    setCompare(other.at < item.at ? [other, item] : [item, other]);
    setPanel(null);
  }

  function setCompared(index: 0 | 1, next: StudioCandidate) {
    if (compare === null || candidate === null) throw new Error("请先选定两份同一目标的候选稿。");
    if (sameCandidate(candidate.ref, compare[index].ref)) pick(next, true);
    else changeTask(null);
    setCompare(index === 0 ? [next, compare[1]] : [compare[0], next]);
  }

  function prepareRevision(item: StudioCandidate) {
    const range = positions.current.get(candidateKey(item.ref));
    if (range === undefined || range.from === range.to) {
      setPanel("passages");
      return;
    }
    const opinion = taskFocus?.opinion;
    changeTask({ intent: "revise", candidate: item, target: item.target, span: exactSpan(item.text, range.from, range.to),
      ...(opinion?.candidate != null && sameCandidate(opinion.candidate, item.ref) ? { opinion } : {}) });
  }

  function reviewCandidate(item: StudioCandidate) {
    const range = positions.current.get(candidateKey(item.ref));
    const span = range === undefined || range.from === range.to ? undefined : exactSpan(item.text, range.from, range.to);
    changeTask({ intent: "review", candidate: item, target: item.target, reviewMode: "blind", ...(span === undefined ? {} : { span }) });
  }

  function adopt() {
    if (topic === null) return;
    onCandidate(async (item) => {
      const targetChapter = await onAdopt(topic.id, item);
      const fresh = await client.readTopic(topic.id);
      update(fresh);
      const record = fresh.adoptions.findLast((entry) => sameCandidate(entry.candidate, item.ref) && entry.chapterId === targetChapter);
      if (record === undefined) throw new Error("尚未核对到这版的正式保存回执，请查阅正式稿和运行记录。");
      setAdopted({ chapterId: targetChapter, title: item.title, label: candidateLabel(item.ref, fresh.candidates) });
      onClose();
    });
  }

  async function chooseDirection(draft: DirectionDraft) {
    if (topic === null) return false;
    setBusy(true);
    invalidate();
    try {
      const targetScope = draft.plot !== undefined && scope === "none" ? "append" : scope;
      const target = await getTarget(targetScope);
      if (draft.plot !== undefined && targetScope !== "append" && targetScope !== "chapter") throw new Error("请先选择整章或卷末作为目标。");
      const fresh = await client.editTopic({ kind: "selectDirection", topicId: topic.id, expectedRevision: topic.revision,
        messageId: draft.message.id, optionId: draft.option.id, scenes: draft.scenes, target, plot: draft.plot });
      setScope(targetScope);
      update(fresh);
      // 从旧答复选走向也沿用当前讨论的更正。只有“回复这条”切换讨论线。
      setStatus(`已选「${draft.option.title}」 · ${targetLabel(target)}`);
      return true;
    } catch (cause) {
      report(cause);
      return false;
    } finally {
      setBusy(false);
    }
  }

  function instantWriteDirection(draft: DirectionDraft) {
    if (topic === null) return;
    if (draft.scenes.some((scene) => scene.trim() === "")) {
      setError("场景安排不能为空，请先补充或调整。");
      return;
    }
    work(async () => {
      if (selectedProfile === undefined) {
        if (configured.length > 0) throw new Error("上次选择的档案已不可用，请明确选择另一个模型档案。");
        await onConfigure();
        if (!profilesCorrupt) setStatus("选好模型档案后，即可一键按此方向起草。");
        return;
      }
      invalidate();
      const targetScope: Scope = scope === "none" || scope === "selection" ? "append" : scope;
      const target = await getTarget(targetScope);
      if (target === null) throw new Error("请先选定写作目标。");
      const fresh = await client.editTopic({
        kind: "selectDirection",
        topicId: topic.id,
        expectedRevision: topic.revision,
        messageId: draft.message.id,
        optionId: draft.option.id,
        scenes: draft.scenes,
        target,
        plot: draft.plot,
      });
      setScope(targetScope);
      setEntrance("draft");
      setAllowDraft(false);
      setMatrix(false);
      update(fresh);
      const decisions = taskDecisions(fresh, target);
      const text = resolveStudioInstruction({
        instruction: "",
        intent: "draft",
        audition: false,
        continuing: false,
        polish: undefined,
        hasBriefOrDecisions: true,
        taskFocus: null,
      });
      const task = assembleStudioTask({
        topic: fresh,
        intent: "draft",
        instruction: text,
        target,
        profileId: selectedProfile.id,
        profileVersion: selectedVersion,
        audition: false,
        continuing: false,
        allowDraft: false,
        weaveForeshadowIds,
        deepMode: deepMode ? true : undefined,
        matrix: false,
        restricted,
        polish: undefined,
        useCurrent: false,
        changedDirection: false,
        decisions,
        taskFocus: null,
        reply: draft.message,
        optionReply: draft.message,
        canUseLenses: true,
        lensChoice,
        sources,
        scene: sceneChoice(),
        omitted: [],
      });
      const data = await client.preview(fresh.id, task);
      const readiness = evaluateSendReadiness({
        showOnly: false,
        firstGuideActive,
        topicId: fresh.id,
        freshTask: task,
        freshPreview: data,
        activeOmitted: [],
        summary: null,
      });
      if (readiness.kind === "review") {
        showPreview({
          topicId: fresh.id,
          task,
          data,
          omitted: [],
          removed: [],
          checkedKeys: computeCheckedMaterialKeys(data.materials, []),
          syncLivePreview: false,
        });
        setPanel("materials");
        return;
      }
      await send(task, data, readiness.omitted, readiness.checkedKeys);
    });
  }

  async function requestSealChapter(targetChapterId: string, openPanelAfter: boolean) {
    if (selectedProfile === undefined) {
      if (!openPanelAfter) return;
      if (configured.length > 0) {
        setError("请先在底部选择一个可用的模型档案，再整理本章记忆。");
      } else {
        await onConfigure();
      }
      return;
    }
    const reqSeq = ++sealRequestSeqRef.current;
    setSealBusy(true);
    setSealError(null);
    if (openPanelAfter) {
      setWide(false);
      onShow();
      setPanel("seal");
    }
    try {
      const bundle = await client.sealChapter({ chapterId: targetChapterId, profileId: selectedProfile.id });
      if (sealRequestSeqRef.current !== reqSeq) return;
      setSealBundle(bundle);
      setChapterSeals((prev) => [...prev.filter((item) => item.chapterId !== bundle.chapterId), bundle]);
      setDiskChapterHashes((prev) => {
        const next = new Map(prev);
        next.set(bundle.chapterId, bundle.fileHashHex);
        return next;
      });
      sealedChapterHashesRef.current.set(bundle.chapterId, bundle.fileHashHex);
      setSealedChapterIds((prev) => {
        if (prev.has(bundle.chapterId)) return prev;
        const next = new Set(prev);
        next.add(bundle.chapterId);
        return next;
      });
      setSealSelectedIds(new Set(bundle.factProposals.filter((p) => p.quoteVerified).map((p) => p.id)));
      if (!openPanelAfter) {
        setStatus(`已为《${bundle.chapterTitle}》准备好记忆草稿，点「整理本章记忆」核对后写入。`);
      }
    } catch (cause) {
      if (sealRequestSeqRef.current !== reqSeq) return;
      if (openPanelAfter) setSealError(errorMessage(cause));
    } finally {
      if (sealRequestSeqRef.current === reqSeq) setSealBusy(false);
    }
  }

  // 切书时清空旧书封章哈希缓存，并从本机 StudioStore 同步当前书已存在的封章记录。
  useEffect(() => {
    let active = true;
    sealedChapterHashesRef.current.clear();
    setSealedChapterIds(new Set());
    setChapterSeals([]);
    setDiskChapterHashes(new Map());
    setPrecedingLoadedBody(null);
    setSealBundle(null);
    setSealError(null);
    setSealSelectedIds(new Set());
    void client.listChapterSeals?.().then((seals) => {
      if (!active || !Array.isArray(seals)) return;
      const ids = new Set<string>();
      for (const item of seals) {
        sealedChapterHashesRef.current.set(item.chapterId, item.fileHashHex);
        ids.add(item.chapterId);
      }
      setChapterSeals(seals);
      setSealedChapterIds(ids);
    }).catch(() => {});
    return () => { active = false; };
  }, [client, listing.mountId]);

  // 仅当作者显式开启 Opt-in（默认关闭）时，切章空闲 ≥30s 后才后台准备上一章记忆草稿，且绝不自动写入 YAML。
  useEffect(() => {
    const previousId = prevChapterForSealRef.current;
    prevChapterForSealRef.current = chapterId;
    if (!sealAutoIdle || previousId === null || previousId === chapterId) return;
    if (selectedProfile === undefined || profilesCorrupt) return;
    if (!listing.chapters.some((item) => item.id === previousId)) return;
    if (sealedChapterHashesRef.current.has(previousId)) return;
    const timer = setTimeout(() => {
      void requestSealChapter(previousId, false);
    }, 30_000);
    return () => clearTimeout(timer);
  }, [chapterId, sealAutoIdle, selectedProfile?.id, profilesCorrupt, listing.mountId]);

  async function commitSelectedSealProposals() {
    if (sealBundle === null || sealCommitting) return;
    const picked = sealBundle.factProposals.filter((item) => sealSelectedIds.has(item.id));
    if (picked.length === 0) return;
    setSealCommitting(true);
    setSealError(null);
    try {
      const chapterDoc = await factClient.read({ id: sealBundle.chapterId });
      const chapterBody = chapterDoc.kind === "chapter" ? chapterDoc.body : null;
      const chapterHash = chapterDoc.kind === "chapter" ? chapterDoc.fileHashHex : null;
      const privateRanges = chapterBody !== null ? privateNoteRanges(chapterBody) : [];

      const reserved = new Set(collectReservedEntityIds(listing));
      const knownById = new Map<string, { id: string; fileHashHex: string }>();
      const knownByName = new Map<string, string>();
      for (const ent of listing.entities) knownByName.set(ent.name.trim(), ent.id);

      let savedCount = 0;
      const failures: string[] = [];
      const savedIds = new Set<string>();

      for (const proposal of picked) {
        const entityName = proposal.entityName.trim();
        const factText = proposal.text.trim();
        if (!entityName || !factText) continue;

        let targetEntityId =
          (proposal.entityId && listing.entities.some((e) => e.id === proposal.entityId) ? proposal.entityId : undefined) ??
          knownByName.get(entityName);
        let expectedFileHash: string | null = null;

        if (targetEntityId !== undefined) {
          const cached = knownById.get(targetEntityId);
          if (cached !== undefined) {
            expectedFileHash = cached.fileHashHex;
          } else {
            const doc = await factClient.read({ id: targetEntityId });
            if (doc.kind !== "entity") {
              failures.push(`「${entityName}」实体文件暂不可读`);
              continue;
            }
            expectedFileHash = doc.fileHashHex;
            knownById.set(targetEntityId, { id: doc.id, fileHashHex: doc.fileHashHex });
          }
        } else {
          const normalizedKind =
            proposal.entityKind === "organization" ? "faction" :
            proposal.entityKind === "concept" ? "rule" : proposal.entityKind;
          targetEntityId = suggestEntityId(normalizedKind, reserved);
          reserved.add(targetEntityId);
        }

        // 优先用原文核验后的精确引用，无法唯一定位或触及私密批注时诚实回退为作者确认来源。
        let factSource: BookSaveFactRequest["fact"]["source"] = "author";
        let sourceFileHash: string | undefined;
        if (proposal.quoteVerified && chapterBody !== null && chapterHash !== null && proposal.quote.trim() !== "") {
          const idx = chapterBody.indexOf(proposal.quote);
          const unique = idx >= 0 && chapterBody.indexOf(proposal.quote, idx + 1) === -1;
          const hitsPrivate = idx >= 0 && privateRanges.some((r) => idx < r.toU16 && idx + proposal.quote.length > r.fromU16);
          if (unique && !hitsPrivate) {
            const span = exactSpan(chapterBody, idx, idx + proposal.quote.length);
            factSource = {
              chapter: sealBundle.chapterId,
              quote: span.quote,
              ...(span.prefix ? { prefix: span.prefix } : {}),
              ...(span.suffix ? { suffix: span.suffix } : {}),
            };
            sourceFileHash = chapterHash;
          }
        }

        const anchorPoint = { chapter: sealBundle.chapterId, edge: "end" as const };
        const req: BookSaveFactRequest = {
          mountId: listing.mountId,
          entityId: targetEntityId,
          expectedFileHash,
          ...(expectedFileHash === null ? { newEntity: { name: entityName, kind: proposal.entityKind } } : {}),
          ...(sourceFileHash !== undefined ? { sourceFileHash } : {}),
          fact: {
            id: `f_${crypto.randomUUID()}`,
            ...(proposal.slot?.trim() ? { slot: proposal.slot.trim() } : {}),
            text: factText,
            validFrom: anchorPoint,
            readerFrom: proposal.quoteVerified ? anchorPoint : null,
            knowledge: {
              learned: [],
              ...(proposal.quoteVerified ? { commonFrom: anchorPoint } : {}),
            },
            source: factSource,
          },
        };

        const res = await factClient.saveFact(req);
        if (res.status === "saved" && res.fileHashHex !== null) {
          savedCount += 1;
          savedIds.add(proposal.id);
          knownById.set(targetEntityId, { id: targetEntityId, fileHashHex: res.fileHashHex });
          knownByName.set(entityName, targetEntityId);
        } else {
          failures.push(`「${entityName}」${res.message}`);
        }
      }

      if (savedCount > 0) {
        setSealSelectedIds((prev) => new Set([...prev].filter((id) => !savedIds.has(id))));
        onFactSaved();
        setStatus(`已存入 ${savedCount} 条人物与设定，可在左侧「设定」查看。`);
      }
      if (failures.length > 0) {
        setSealError(`部分设定未写入：${failures.join("；")}`);
      }
    } catch (cause) {
      setSealError(errorMessage(cause));
    } finally {
      setSealCommitting(false);
    }
  }

  function toggleDecision(item: StudioDecision) {
    if (topic === null) return;
    const decisions = topic.selectedDecisions.some((ref) => sameDecision(ref, item.ref)) ?
      topic.selectedDecisions.filter((ref) => !sameDecision(ref, item.ref)) :
      [...topic.selectedDecisions.filter((ref) => ref.topicId !== item.ref.topicId || ref.id !== item.ref.id), item.ref];
    work(async () => {
      update(await client.editTopic({ kind: "selectDecisions", topicId: topic.id, expectedRevision: topic.revision, decisions }));
    });
  }

  function locateOpinion(opinion: StudioOpinion, revise: boolean) {
    if (topic === null) return;
    if (opinion.candidate === null) {
      const target = revise ? opinion.target : officialOpinionTarget(opinion, topic.runs);
      if (target?.kind !== "chapter") throw new Error("这条意见没有对应的正式章节。");
      const source = { ...target, span: opinion.span };
      if (revise) {
        changeTask({ intent: "revise", opinion, target: source, ...(companion && { companion: true as const }) });
        if (companion) setCompanion({ action: "revise", snapshot: source });
      } else {
        onOpenSource({ ...sourceOf(source), opinionId: opinion.id, from: opinion.span.from, to: opinion.span.to });
      }
      return;
    }
    const item = resolveCandidate(topic, opinion.candidate);
    pick(item);
    if (revise) changeTask({ intent: "revise", opinion, candidate: item, target: item.target, span: opinion.span });
    setJump({ ref: item.ref, span: opinion.span });
  }

  function inspectOfficial() {
    if (officialChapter === undefined) return;
    work(async () => {
      const doc = await factClient.read({ id: officialChapter });
      if (doc.kind !== "chapter") throw new Error("不能把所选目标当作正式章来比较。");
      setOfficial({ title: doc.title, text: doc.body });
      setPanel("official");
    });
  }

  function pinChapter(id: string) {
    // 本地参考不启动创作任务，也不收起反馈行改变当前稿纸的可读高度。
    const request = ++referenceRead.current;
    void factClient.read({ id }).then((chapter) => {
      if (request !== referenceRead.current) return;
      if (chapter.kind !== "chapter") throw new Error("这份前文已不可用，请重新选择。");
      setPinned({ id, body: chapter.body });
      setPanel("reference");
    }).catch((cause) => { if (request === referenceRead.current) report(cause); });
  }

  function returnToDraft() {
    referenceRead.current += 1;
    setPanel(null);
    requestAnimationFrame(() => {
      if (!visible) { onFocusBody(); return; }
      const reader = desk.current?.querySelector<HTMLTextAreaElement>('[data-testid="studio-candidate-editor"]');
      if (candidate === null || !reader) { focusInput(); return; }
      const saved = positions.current.get(candidateKey(candidate.ref));
      reader.focus({ preventScroll: true });
      if (saved !== undefined) {
        reader.setSelectionRange(saved.from, saved.to);
        reader.scrollTop = saved.scrollTop;
      }
    });
  }

  function setPremise(message: StudioMessage, text: string | null) {
    if (topic === null) return;
    work(async () => {
      update(await client.editTopic({ kind: "setPremise", topicId: topic.id, expectedRevision: topic.revision, messageId: message.id, text }));
      setStatus(text === null ? "前提已撤回，历史记录保留。" : "已更新前提，既有稿版未改动。");
    });
  }

  function saveNote(text: string) {
    work(async () => {
      if (topic === null && !text.trim()) return;
      const current = topic ?? await client.editTopic({ kind: "create", title: "创作笔记" });
      setActive(current);
      update(await client.editTopic({ kind: "privateNote", topicId: current.id, expectedRevision: current.revision, text }));
      setTopics(await client.listTopics());
      setStatus(text === "" ? "私密便签已清空。" : "私密便签已保存在本机。");
    });
  }

  function saveBrief(value: ChapterBrief) {
    if (!topic) return;
    work(async () => {
      const target = await getTarget(scope === "none" ? "append" : scope);
      if (!target) throw new Error("请选择约定要用于哪一章。");
      const { change, cost, visible, preference, keep, sample } = value;
      const fresh = await client.editTopic({ kind: "setBrief", topicId: topic.id, expectedRevision: topic.revision,
        target, contextId: reference, brief: { change, cost, visible, preference, keep, sample } });
      update(fresh);
      if (scope === "none") setScope("append");
      setStatus(`本章约定 v${fresh.briefs!.length} 已保存 · ${targetLabel(target)}`);
    });
  }

  function togglePanel(next: Panel) {
    setHistoryOpen(false);
    setPanel((open) => open === next ? null : next);
  }

  function newScope(next: Scope | "none") {
    setCompanion(null);
    setScope(next);
    if (next !== "append") setContinuing(false);
    setUseCurrent(false);
    setPolish(undefined);
    setTaskFocus(null);
    setAllowDraft(false);
    invalidate();
  }

  function referenceButton() {
    if (listing.chapters.length === 0) return null;
    return <button type="button" className="zstudio-link" data-testid="studio-reference" aria-pressed={panel === "reference"}
      onMouseDown={(event) => event.preventDefault()} onClick={() => {
        if (panel === "reference") { returnToDraft(); return; }
        const index = listing.chapters.findIndex((row) => row.id === chapterId);
        const other = listing.chapters[index > 0 ? index - 1 : listing.chapters.length - 1]!;
        pinChapter(pinned === undefined ? other.id : pinned.id);
      }}><InkIcon name="pin" size={14} /> 分屏参考</button>;
  }

  function handleDraftMenuKeyDown(event: ReactKeyboardEvent<HTMLDivElement>) {
    const items = Array.from(
      event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="menuitem"]:not(:disabled)'),
    );
    const current = items.indexOf(document.activeElement as HTMLButtonElement);
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      if (items.length === 0) return;
      const next = event.key === "ArrowDown"
        ? (current + 1 + items.length) % items.length
        : (current - 1 + items.length) % items.length;
      items[next]?.focus();
    } else if (event.key === "Home") {
      event.preventDefault();
      items[0]?.focus();
    } else if (event.key === "End") {
      event.preventDefault();
      items.at(-1)?.focus();
    }
  }

  function launcher() {
    return <div className="zstudio-launcher" data-testid="studio-launcher">
      {!chapter ? <>
        <span className="zstudio-kicker">AI 助手</span>
        <button type="button" className="btn btn-primary" data-testid="studio-open-draft" onClick={() => resumeOrStart("draft")}><InkIcon name="sparkle" size={14} />起草章节</button>
        <button type="button" className="btn btn-ghost" data-testid="studio-open-discuss" onClick={() => resumeOrStart("discuss")}><InkIcon name="chat" size={14} />聊剧情</button>
      </> : <div className="zstudio-launcher-intents" role="group" aria-label="AI 创作入口">
        <div className="zstudio-intent-group" ref={draftMenuRef}>
          <button type="button" className="btn zstudio-advance zstudio-intent-primary" data-testid="studio-next" disabled={busy}
            title="从最新正文接着续写下一章（默认右侧分屏）" onClick={startNext}><InkIcon name="sparkle" size={14} />写下一章</button>
          <button
            ref={draftMenuToggleRef}
            type="button"
            className="btn zstudio-advance zstudio-intent-caret"
            data-testid="studio-draft-menu-toggle"
            aria-label="更多起草方式"
            aria-haspopup="menu"
            aria-expanded={draftMenuOpen}
            disabled={busy}
            onClick={() => setDraftMenuOpen((open) => !open)}
            onKeyDown={(event) => {
              if (event.key === "ArrowDown") {
                event.preventDefault();
                setDraftMenuOpen(true);
                requestAnimationFrame(() => {
                  draftMenuRef.current?.querySelector<HTMLButtonElement>('[role="menuitem"]')?.focus();
                });
              }
            }}
          ><InkIcon name="down" size={13} /></button>
          {draftMenuOpen && (
            <div className="zstudio-draft-menu" role="menu" aria-label="起草方式" data-testid="studio-draft-menu" onKeyDown={handleDraftMenuKeyDown}>
              <button type="button" role="menuitem" className="zstudio-draft-menu-item" data-testid="studio-open-draft"
                onClick={() => resumeOrStart("draft")}>
                <InkIcon name="edit" size={14} />
                <span><strong>写成整章</strong><small>重写本章或按想法起草新章</small></span>
              </button>
              <button type="button" role="menuitem" className="zstudio-draft-menu-item" data-testid="studio-launcher-matrix"
                onClick={() => { setDraftMenuOpen(false); openMatrix(); }}>
                <InkIcon name="grid" size={14} />
                <span><strong>多线大纲</strong><small>多线编排卷纲并分配章节</small></span>
              </button>
            </div>
          )}
        </div>
        <button className="btn btn-ghost zstudio-intent-companion" type="button" data-testid="companion-open" disabled={busy}
          title={hasSelection ? "在右侧润色或审读选中段落" : "在右侧审读或精修当前章"}
          onClick={() => beginCompanion(hasSelection ? "revise" : "review")}><InkIcon name="wand" size={14} />润色与审稿</button>
        <button type="button" className="btn btn-ghost" data-testid="studio-open-discuss" disabled={busy}
          title="在右侧聊剧情、人物或伏笔" onClick={() => resumeOrStart("discuss")}><InkIcon name="chat" size={14} />聊剧情</button>
      </div>}
      {(companion || topic !== null || instruction !== "" || fact !== null || pending !== null) && <button type="button" className="zstudio-link zstudio-resume-pill" data-testid="studio-resume" onClick={onShow}>{companionSide ? "回到伴写" : "继续对话"}</button>}
      {adopted !== null && adopted.chapterId === chapterId && <span className="zstudio-success zstudio-adopted-pill" data-testid="studio-adopted"
        data-chapter-id={adopted.chapterId} title={adopted.title} role="status"><InkIcon name="check" size={14} />已采纳 {adopted.label} · {adopted.title}</span>}
      {chapter !== undefined && (
        <button
          type="button"
          className="zstudio-link zstudio-seal-trigger"
          data-testid="studio-seal-chapter"
          disabled={busy || sealBusy}
          title="用模型提炼本章摘要、经原文核验的设定变更与角色声纹（仍需确认才写入设定）"
          onClick={() => void requestSealChapter(chapter.id, true)}
        >
          {sealBusy ? "整理记忆中…" : "整理本章记忆"}
        </button>
      )}
      <div className="zstudio-launcher-end">
        {chapter && referenceButton()}
        <button type="button" className="zstudio-link zstudio-launch-history" data-testid="studio-topics" onClick={() => { if (!visible) setWide(false); onShow(); setHistoryOpen(true); }}><InkIcon name="history" size={14} />对话记录</button>
      </div>
      {error !== null && <button className="zstudio-link zstudio-error" type="button" onClick={onShow}>{error}</button>}
    </div>;
  }

  function handleSelectionToolbarKeyDown(event: ReactKeyboardEvent<HTMLDivElement>) {
    if (event.key === "Escape") {
      event.preventDefault();
      onFocusBody();
      return;
    }
    const buttons = Array.from(
      event.currentTarget.querySelectorAll<HTMLButtonElement>("button:not(:disabled)"),
    );
    const current = buttons.indexOf(document.activeElement as HTMLButtonElement);
    const next = resolveSelectionToolbarFocusIndex(current < 0 ? 0 : current, buttons.length, event.key);
    if (next === null) return;
    event.preventDefault();
    buttons[next]?.focus();
  }

  useLayoutEffect(() => {
    const toolbar = selectionBarRef.current;
    const workspace = toolbar?.parentElement;
    const paper = workspace?.querySelector<HTMLElement>(".formal-stage");
    if (!toolbar || !workspace || !paper) return;
    // 浮条不参与稿纸排版。编辑器失焦后保留上次锚点，键盘可逐项操作。
    let anchor: Range | null = null;
    const place = () => {
      const selection = document.getSelection();
      if (selection?.rangeCount && !selection.isCollapsed && paper.contains(selection.anchorNode)) {
        anchor = selection.getRangeAt(0).cloneRange();
      }
      const frame = workspace.getBoundingClientRect();
      const page = paper.getBoundingClientRect();
      const rangeSpan = anchor?.getBoundingClientRect();
      const cmSpan = !rangeSpan || rangeSpan.height <= 0
        ? paper.querySelector<HTMLElement>(".cm-selectionBackground")?.getBoundingClientRect()
        : undefined;
      const span = rangeSpan && rangeSpan.height > 0 ? rangeSpan : cmSpan;
      const gap = 8;
      const height = toolbar.offsetHeight;
      const lower = page.bottom - height - gap;
      const upper = page.top + gap;
      let top = lower;
      if (span && span.height > 0) {
        if (span.bottom + gap <= lower) top = span.bottom + gap;
        else if (span.top - gap - height >= upper) top = span.top - gap - height;
      }
      toolbar.style.maxWidth = Math.max(0, page.width - 2 * gap) + "px";
      const center = span?.width ? span.left + span.width / 2 : page.left + page.width / 2;
      const left = Math.max(page.left + gap, Math.min(center - toolbar.offsetWidth / 2, page.right - gap - toolbar.offsetWidth));
      toolbar.style.left = Math.round(left - frame.left) + "px";
      toolbar.style.top = Math.round(Math.max(upper, Math.min(top, lower)) - frame.top) + "px";
    };
    place();
    const observer = new ResizeObserver(place);
    observer.observe(paper);
    document.addEventListener("selectionchange", place);
    paper.addEventListener("scroll", place, true);
    return () => {
      observer.disconnect();
      document.removeEventListener("selectionchange", place);
      paper.removeEventListener("scroll", place, true);
    };
  }, [hasSelection, visible, chapterId, inlineAiOpen, editorFocusInChrome]);

  useEffect(() => {
    if (!hasSelection) {
      setEditorFocusInChrome(false);
      return;
    }
    const onChromeInteraction = (event: Event) => {
      const target = event.target;
      if (!(target instanceof Element)) return;
      if (target.closest(".formal-stage") || target.closest(".zstudio-selection")) {
        setEditorFocusInChrome(false);
      } else if (target.closest(".book-rail, .chrome-bar, .search-panel")) {
        setEditorFocusInChrome(true);
      }
    };
    document.addEventListener("focusin", onChromeInteraction, true);
    document.addEventListener("pointerdown", onChromeInteraction, true);
    document.addEventListener("click", onChromeInteraction, true);
    return () => {
      document.removeEventListener("focusin", onChromeInteraction, true);
      document.removeEventListener("pointerdown", onChromeInteraction, true);
      document.removeEventListener("click", onChromeInteraction, true);
    };
  }, [hasSelection]);

  function selectionBar() {
    if (inlineAiOpen || editorFocusInChrome || chapter === undefined || !hasSelection) return null;
    // 仅在选中正文且未唤起 ⌘K 行内指令条时出现悬浮毛玻璃工具条，平时不占正文纵向空间。
    return <div ref={selectionBarRef} className="zstudio-selection" role="toolbar" aria-label="选区操作" data-testid="studio-selection-bar" data-active="true"
      onMouseDown={(event) => event.preventDefault()} onKeyDown={handleSelectionToolbarKeyDown}>
      <div className="zstudio-selection-actions">
        {onRequestInlineAi !== undefined && (
          <button type="button" className="zstudio-link zstudio-inline-ai-trigger" data-testid="studio-inline-ai-trigger" disabled={busy}
            onClick={onRequestInlineAi}><InkIcon name="sparkle" size={13} />原位改写 ⌘K</button>
        )}
        <button type="button" className="zstudio-link" data-testid="studio-polish-formal" disabled={busy}
          onClick={() => beginCompanion("revise")}><InkIcon name="wand" size={13} />精修选区</button>
        <button type="button" className="zstudio-link" data-testid="studio-discuss-quote" disabled={busy}
          onClick={() => beginCompanion("discuss")}>讨论选区</button>
        <button type="button" className="zstudio-link" data-testid="studio-check-passage" disabled={busy}
          onClick={() => beginCompanion("review")}>审稿</button>
        <span className="zstudio-selection-sep" aria-hidden="true" />
        <button type="button" className="zstudio-link" data-testid="thread-plant" disabled={busy}
          onClick={onPlant}>埋伏笔</button>
        <button type="button" className="zstudio-link" data-testid="studio-record-fact" disabled={busy}
          onClick={() => captureFact(false)}>记为事实</button>
        <button type="button" className="zstudio-link" data-testid="studio-extract-fact" disabled={busy}
          onClick={() => captureFact(true)}>提取事实</button>
      </div>
    </div>;
  }

  const runBar = live.length === 0 ? null : <div className="zstudio-runs" aria-label="正在运行的任务">
    {live.map((run) => <div className="zstudio-inline" key={run.runId} data-testid="studio-running" data-run-id={run.runId} data-variant={run.task.raceVariant}>
      <button className="zstudio-link" type="button" data-testid="studio-show-run" onClick={() => {
        const show = () => openTopic(run.topicId, run.runId);
        if (run.topicId === topic?.id && !edit) void show().catch(report);
        else work(show);
      }}>{run.task.raceVariant ? raceLabels[run.task.raceVariant] : run.draftOption ? `第 ${run.draftOption} 个方向 · 起草` : run.task.allowDraft ? "讨论并起草" :
        run.task.audition ? "试两种写法" : intents[run.task.intent]} · {targetLabel(run.task.target)}</button>
      <RunProgress run={run} />
      <button className="btn btn-ghost" type="button" data-testid="studio-stop" disabled={run.stopping} onClick={() => cancel(run)}><InkIcon name="stop" size={14} />{run.stopping ? "停止中…" : "停止"}</button>
    </div>)}
  </div>;

  const previewChapterCounts = pending?.task.target?.kind === "chapter" && pending.task.target.span === null
    ? countCompanionMaterials(pending.task.target, previewMaterials) : null;
  const emptyContinuationNotices = pendingEmptyContinuation && pending !== null
    ? pending.data.notices.filter((note) => hasEmptyContinuationNotice([note]))
    : [];
  const otherPreviewNotices = pendingEmptyContinuation && pending !== null
    ? pending.data.notices.filter((note) => !hasEmptyContinuationNotice([note]))
    : pending?.data.notices ?? [];
  const remainingNotices = otherPreviewNotices.map((note) => <p className="zstudio-notice" key={note}>{note}</p>);
  const preview = pending === null ? null : <>
    <div className="zstudio-destination"><strong>{targetLabel(pending.task.target)}</strong>
      <span>{profiles.find((profile) => profile.id === pending.task.profileId)?.displayName ?? "未选模型"} · {
        previewChapterCounts !== null && previewChapterCounts.hasChapterTarget
          ? [
              "已带入本章全文",
              ...(previewChapterCounts.chapterQuotes > 0 ? [`本章参考 ${previewChapterCounts.chapterQuotes} 句`] : []),
              ...(previewChapterCounts.otherMaterials > 0 ? [`其他参考 ${previewChapterCounts.otherMaterials} 项`] : []),
            ].join(" · ")
          : previewChapterCounts !== null && previewChapterCounts.chapterQuotes === 0 && previewChapterCounts.otherMaterials > 0
            ? `未带入本章原句 · 其他参考 ${previewChapterCounts.otherMaterials} 项`
            : `带入 ${pending.data.materials.length} 项参考`
      }</span>
    </div>
    {pending.task.audition && <h3>同场试写 · 一次生成两段</h3>}
    {pending.task.raceVariant && <h3>写两版挑一版 · 同一份参考，发送两次</h3>}
    {pending.task.unstuck && <h3>反套路三选一</h3>}
    {pending.task.craftMode !== undefined && <h3>{craftActionLabels[pending.task.craftMode]}</h3>}
    {pending.task.readerJury && <h3>三人读者团盲测</h3>}
    {pending.data.decisions !== undefined && pending.data.decisions.length > 0 && <p data-testid="studio-preview-versions">
      {useCurrent ? "已改用最新方向" : candidateAction !== undefined ? "沿用原稿方向" : "所选方向"} · {pending.data.decisions.map((ref) => `v${ref.version}`).join("、")}
    </p>}
    {pending.data.lenses !== undefined && <StudioPreviewLenses lenses={pending.data.lenses} busy={busy} onChange={(next) => updatePreviewLenses(next, pending)} />}
    {pending.data.blocked && <div role="alert" data-testid="studio-blocked" className="zstudio-blocked">
      <strong>已在本机拦下，尚未发送</strong>
      <p>{pending.data.segments?.length ? "请缩小到一个范围再核对。" :
        pending.data.notices.at(-1) ?? "请核对指令和视角范围。"}</p>
      <div className="zstudio-inline">
        <button type="button" className="btn" onClick={() => { setPanel(null); focusInput(); }}>修改指令</button>
        {topic && <button type="button" className="zstudio-link" data-testid="studio-check-conditions" onClick={() => togglePanel("directions")}>核对前提与方向</button>}
      </div>
    </div>}
    {pendingEmptyContinuation && !pending.data.blocked && <div role="status" data-testid="studio-empty-continuation" className="zstudio-empty-continuation">
      <strong>未带入上一章原句，请先核对</strong>
      {emptyContinuationNotices.length > 0
        ? emptyContinuationNotices.map((note) => <p key={note}>{note}</p>)
        : <p>上一章暂无可带入的原句，当前将仅按你的指令继续写作。</p>}
      <div className="zstudio-inline">
        <button type="button" className="zstudio-link" onClick={() => togglePanel("settings")}>调整视角与范围</button>
        <button type="button" className="zstudio-link" onClick={() => { setPanel(null); focusInput(); }}>修改指令</button>
      </div>
    </div>}
    {pending.data.localObservations && <details className="zstudio-witness">
      <summary data-testid="studio-witness-options">确认在场动作 · {pending.data.localObservations.length} 句尚未带入</summary>
      <p>只选本次视角人物当时能看到或听到的内容。</p>
      {pending.data.localObservations.map(({ key, quote }) =>
        <button key={key} className="zstudio-link" type="button" data-testid="studio-witness" disabled={busy}
          onClick={() => refreshMaterials(pending, {
            ...pending.task, witnessed: [...(pending.task.witnessed ?? []), key],
          })}>
          <span>{quote}</span><strong>在场，带入这句</strong>
        </button>)}
    </details>}
    {otherPreviewNotices.length < 2 ? pending.data.blocked && !pending.data.segments?.length ? null : remainingNotices :
      <details className="zstudio-notice-group">
        <summary data-testid="studio-show-notices">有 {otherPreviewNotices.length} 条参考提示，展开核对</summary>
        {remainingNotices}
      </details>}
    {pending.data.segments?.map((span) => <button className="zstudio-segment" type="button" key={span.from} data-testid="studio-segment" disabled={busy}
      onClick={() => chooseSegment(span)}><span>选这一段</span>{span.quote}</button>)}
    {pending.task.continuation ? <Handoff materials={[...pending.data.materials, ...pending.removed]} omitted={pending.omitted}
      openThreads={pending.data.openThreads} pickup={pending.task.pickup} onSource={onOpenSource}
      onPickup={(pickup) => { if (!busy) refreshMaterials(pending, { ...pending.task, pickup }); }}
      onOmit={(key) => { if (!busy) toggleMaterial(pending, key); }} /> : <>
      {emptyPreview !== null && <div className="zstudio-empty-preview" data-testid="studio-empty-preview">
        <strong>{emptyPreview.title}</strong>
        <p className="zstudio-muted">{emptyPreview.detail}</p>
        {emptyPreview.canReturnToSelect && <div className="zstudio-inline">
          <button type="button" className="zstudio-link" onClick={() => {
            if (side) { setPanel(null); onFocusBody(); }
            else onClose();
          }}>回到正文圈选</button>
          <button type="button" className="zstudio-link" onClick={() => { setPanel(null); focusInput(); }}>修改指令</button>
        </div>}
      </div>}
      <MaterialList materials={[...pending.data.materials, ...pending.removed]} omitted={pending.omitted}
        onSource={onOpenSource} onOmit={(key) => { if (!busy) toggleMaterial(pending, key); }} />
    </>}
    <div className="zstudio-confirm"><button className="btn btn-primary" type="button" data-testid="studio-confirm-send" disabled={pending.data.blocked || busy || selectedProfile === undefined || pending.task.instruction.trim() === ""}
      onClick={() => work(() => send(pending.task, pending.data, pending.omitted, pending.checkedKeys))}>
        {pending.data.blocked ? "请先调整参考" : pending.task.instruction.trim() === "" ? "请先写下指令" : firstGuideActive && !selectedProfile
          ? configured.length ? "请先选择模型档案" : "请先配置模型档案"
          : pending.task.raceVariant ? "确认参考并发送两次" : pendingEmptyContinuation ? "已知晓，继续发送" : "确认以上材料并发送"}
      </button></div>
  </>;

  const rightPanel = panel === null ? null : <aside className="zstudio-panel" data-testid="studio-panel">
    <header className="zstudio-section-head">
      <h2>{{ passages: "定位返修范围", materials: "本次带入参考", settings: "视角与范围", history: "运行记录", opinions: "审稿意见", directions: "前提、方向与便签", official: "正式稿对照", reference: "分屏参考", seal: "本章记忆变更单" }[panel]}</h2>
      <button className="zstudio-link" type="button" aria-label="收起侧栏" title="Esc 收起" data-testid="studio-hide-panel"
        onClick={() => panel === "reference" ? returnToDraft() : setPanel(null)}>{panel === "reference" ? "回到当前稿" : "收起"}</button>
    </header>
    <div className="zstudio-panel-scroll">
      {panel === "passages" && candidate && <PassagePicker key={candidateKey(candidate.ref)} candidate={candidate} onPick={(span) => {
        changeTask({ intent: "revise", candidate, target: candidate.target, span });
        setJump({ ref: candidate.ref, span });
      }} />}
      {panel === "materials" && <div data-testid="studio-material-preview">{pending === null ? <p>请点下方参考摘要查看本次带入内容。</p> : preview}</div>}
      {panel === "official" && official !== null && <article className="zstudio-official"><h3>{official.title}</h3><p>{official.text}</p></article>}
      {panel === "reference" && pinned !== undefined && <article className="zstudio-official">
        <select aria-label="本机参考章" data-testid="studio-pin-chapter" value={pinned.id} onChange={(e) => pinChapter(e.target.value)}>
          {listing.chapters.map((row) => <option value={row.id} key={row.id}>{row.title}</option>)}
        </select><p data-testid="studio-pinned-text">{pinned.body}</p>
      </article>}
      {panel === "seal" && (
        <div className="zstudio-seal-sheet" data-testid="studio-seal-sheet">
          {sealBusy && <p className="zstudio-muted">正在整理本章摘要、原文核验设定与角色声纹…</p>}
          {sealError !== null && <div className="zstudio-notice" role="alert">{sealError}</div>}
          {!sealBusy && sealBundle === null && sealError === null && (
            <p className="zstudio-muted">点击「整理本章记忆」为当前章节生成可核对的白话变更单。</p>
          )}
          {sealBundle !== null && (
            <>
              <section className="zstudio-seal-summary">
                <div className="zstudio-inline zstudio-spread">
                  <strong>《{sealBundle.chapterTitle}》</strong>
                  <span className="zstudio-kicker">张力 {sealBundle.tensionScore}</span>
                </div>
                <p>{sealBundle.oneLiner}</p>
                {sealBundle.storyTimeSpan && (
                  <p className="zstudio-muted" data-testid="studio-seal-timespan">时间跨度：{sealBundle.storyTimeSpan}</p>
                )}
                {sealBundle.chapterEndState && (
                  <p className="zstudio-muted" data-testid="studio-seal-endstate">章末定格：{sealBundle.chapterEndState}</p>
                )}
                {sealBundle.sceneBeats.trim() !== "" && (
                  <p className="zstudio-muted">{sealBundle.sceneBeats}</p>
                )}
                {sealBundle.activeCharacters.length > 0 && (
                  <p className="zstudio-muted">出场人物：{sealBundle.activeCharacters.join("、")}</p>
                )}
              </section>

              {sealBundle.timelineEvents && sealBundle.timelineEvents.length > 0 && (
                <section className="zstudio-seal-voiceprints" aria-label="本章时间线节点" data-testid="studio-seal-timeline">
                  <h3>本章时间线节点（{sealBundle.timelineEvents.length}）</h3>
                  {sealBundle.timelineEvents.map((ev) => (
                    <article key={ev.id} className="zstudio-seal-voice">
                      <div className="zstudio-inline zstudio-spread">
                        <strong>{ev.when}</strong>
                        <span className="zstudio-seal-verify" data-verified={ev.quoteVerified}>
                          {ev.quoteVerified ? "原文已核验" : "原句未精确命中"}
                        </span>
                      </div>
                      <p>{ev.event}</p>
                      {ev.quote.trim() !== "" && <blockquote>{ev.quote}</blockquote>}
                    </article>
                  ))}
                </section>
              )}

              <section className="zstudio-seal-proposals" aria-label="设定变更提案">
                <h3>可写入设定提案（{sealBundle.factProposals.length}）</h3>
                {sealBundle.factProposals.length === 0 ? (
                  <p className="zstudio-muted">本章暂未提炼出需要登记的新设定变更。</p>
                ) : (
                  <>
                    {sealBundle.factProposals.map((item) => {
                      const checked = sealSelectedIds.has(item.id);
                      return (
                        <label key={item.id} className="zstudio-decision zstudio-seal-proposal" data-testid="studio-seal-proposal">
                          <input
                            type="checkbox"
                            checked={checked}
                            disabled={sealCommitting}
                            onChange={(event) => {
                              setSealSelectedIds((prev) => {
                                const next = new Set(prev);
                                if (event.target.checked) next.add(item.id);
                                else next.delete(item.id);
                                return next;
                              });
                            }}
                          />
                          <span>
                            <strong>
                              {item.entityName} · {SEAL_KIND_LABELS[item.entityKind] ?? item.entityKind}
                              {item.slot ? ` · ${item.slot}` : ""}
                            </strong>
                            <span
                              className="zstudio-seal-verify"
                              data-verified={item.quoteVerified}
                            >
                              {item.quoteVerified ? "原文已核验" : "原句未精确命中 · 请核对"}
                            </span>
                            <p>{item.text}</p>
                            {item.quote.trim() !== "" && <blockquote>{item.quote}</blockquote>}
                          </span>
                        </label>
                      );
                    })}
                    <div className="zstudio-confirm">
                      <button
                        type="button"
                        className="btn btn-primary"
                        data-testid="studio-seal-commit"
                        disabled={sealCommitting || sealSelectedIds.size === 0}
                        onClick={() => void commitSelectedSealProposals()}
                      >
                        {sealCommitting ? "正在写入设定…" : `写入选中设定（${sealSelectedIds.size}）`}
                      </button>
                    </div>
                  </>
                )}
              </section>

              {sealBundle.voiceprints.length > 0 && (
                <section className="zstudio-seal-voiceprints" aria-label="角色声纹">
                  <h3>本章角色声纹（{sealBundle.voiceprints.length}）</h3>
                  {sealBundle.voiceprints.map((vp, idx) => (
                    <article key={`${vp.speaker}-${idx}`} className="zstudio-seal-voice">
                      <strong>{vp.speaker}</strong>
                      <blockquote>{vp.quote}</blockquote>
                      <p className="zstudio-muted">{vp.styleNote}</p>
                    </article>
                  ))}
                </section>
              )}
            </>
          )}
        </div>
      )}
      {panel === "settings" && <div className="zstudio-settings" onChangeCapture={invalidate}>
        <label className="zstudio-decision"><input type="checkbox" data-testid="studio-restricted" checked={restricted}
          onChange={(event) => setRestricted(event.target.checked)} />仅带可见线索，幕后计划留在本机</label>
        <label className="zstudio-decision"><input type="checkbox" data-testid="studio-seal-auto-idle" checked={sealAutoIdle}
          onChange={(event) => {
            const next = event.target.checked;
            setSealAutoIdle(next);
            saveSealAutoIdle(next);
          }} />切章空闲自动准备本章记忆草稿（仍需确认才写入）</label>
        {canUseLenses ? <StudioLensSettings active={activeLenses} automatic={lensChoice === undefined} recommended={suggested} busy={busy}
          onChange={(next) => { setLensChoice(next); invalidate(); }} /> : <p className="zstudio-muted">{taskFocus?.reviewMode === "facts" ? "事实提议" : "盲读"}不载入专业辅助。</p>}
        {scope === "append" && taskFocus === null && <>
          <label>目标卷<select data-testid="studio-volume" value={volumeId} onChange={(event) => setVolumeId(event.target.value)}>
            {listing.book.volumes.map((item) => <option key={item.id} value={item.id}>{item.title}</option>)}</select></label>
          <label>拟用章题<input data-testid="studio-chapter-title" maxLength={200} value={title} onChange={(event) => setTitle(event.target.value)} placeholder={nextTitle} /></label>
        </>}
        {(candidateAction === undefined || polish === "style") && <>
          {scope === "append" && candidateAction === undefined && <>
            <label>叙事视角<select data-testid="studio-pov" value={povMode} onChange={(event) => setPovMode(event.target.value as typeof povMode)}>
              <option value="inherit">自动</option><option value="none">无指定视角</option><option value="omniscient">全知视角</option>
              <option value="first_person">第一人称</option><option value="third_limited">第三人称有限</option></select></label>
            {(povMode === "first_person" || povMode === "third_limited") && <label>视角人物<select data-testid="studio-pov-entity" value={entityId} onChange={(event) => setEntityId(event.target.value)}>
              <option value="">未指定人物</option>{listing.entities.filter((item) => item.kind === "character").map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}</select></label>}
            <label>世界时点<select data-testid="studio-world" value={world} onChange={(event) => setWorld(event.target.value)}><option value="">顺叙 · 接卷末</option>
              <StudioPointOptions chapters={listing.chapters} /></select></label>
          </>}
          {listing.styles.profiles.length > 0 && <label>文风<select data-testid="studio-style" value={styleId} onChange={(event) => setStyleId(event.target.value)}>
            <option value="">沿用目标文风</option>{listing.styles.profiles.map((item) => <option value={item.id} key={item.id}>{item.name}</option>)}</select></label>}
        </>}
        {chapter !== undefined && intent !== "review" && <button className="btn" type="button" disabled={busy} data-testid="studio-add-source" onClick={() => work(async () => {
          const source = sourceOf(await captureSelection());
          setSources((items) => [...items, source]);
          resetPending();
        })}>带入正式稿圈选原句</button>}
        {sources.map((source, index) => <div className="zstudio-quote" key={index}><blockquote>{source.quote}</blockquote>
          <button type="button" className="zstudio-link" onClick={() => { setSources(sources.filter((_, i) => i !== index)); invalidate(); }}>不再引用</button></div>)}
        <button className="btn btn-ghost" type="button" disabled={busy} data-testid="studio-configure" onClick={() => work(onConfigure)}>配置模型档案</button>
      </div>}
      {panel === "history" && topic !== null && [...topic.runs].reverse().map((run) => {
        const summary = formatRunSummary(run, topic.candidates, profiles);
        const fullTarget = targetLabel(run.task.target);
        return <details className="zstudio-run-record" key={run.id} data-testid="studio-run-record" data-state={run.state}>
          <summary className="zstudio-run-summary">
            <span className="zstudio-run-main">{summary.main}</span>
            <span className="zstudio-run-sub">{summary.sub}</span>
          </summary>
          {fullTarget !== summary.targetSummary && <p>{fullTarget}</p>}
          {summary.showFullInstruction && <blockquote>{run.task.instruction}</blockquote>}
          {run.task.lenses !== undefined && run.task.lenses.length > 0 && <p>本次专业辅助：{lensNames(run.task.lenses)}</p>}
          <p>{summary.usageDetail}</p>
          {run.message !== null && <p className="zstudio-notice">{run.message}</p>}
          {run.state !== "completed" && run.preview !== "" && <blockquote>{run.preview}</blockquote>}
          <MaterialList materials={run.materials} omitted={[]} onSource={onOpenSource} />
          {run.result !== null && <button className="btn" type="button" onClick={() => { if (run.result !== null) pick(resolveCandidate(topic, run.result)); }}>打开所指稿版</button>}
        </details>;
      })}
      {panel === "opinions" && topic !== null && <StudioOpinions topic={topic} busy={busy} onSource={onOpenSource}
        onLocate={(opinion) => work(async () => locateOpinion(opinion, false))} onRevise={(opinion) => work(async () => locateOpinion(opinion, true))}
        onRecord={(opinion) => {
          if (opinion.target?.kind !== "chapter") { setError("请从正式选区提取事实。"); return; }
          invalidate();
          setFact({ source: { ...opinion.target, span: opinion.span }, suggestion: opinion.text });
          setPanel(null);
        }} />}
      {panel === "directions" && <LocalNote key={topic?.id} note={topic?.privateNote} busy={busy} onNote={saveNote} />}
      {panel === "directions" && topic !== null && <div className="zstudio-settings">
        {topic.messages.filter((message) => message.role === "author" && (message.premiseEdit === null || premiseText.has(message.id))).map((message) =>
          <form key={`${message.id}:${reference}`} className="zstudio-field" onSubmit={(event) => {
            event.preventDefault();
            const text = new FormData(event.currentTarget).get("premise");
            if (typeof text === "string") setPremise(message, text);
          }}>
            <button type="button" className="zstudio-link" onClick={() => {
              switchEntrance("discuss");
              requestAnimationFrame(() => desk.current?.querySelector(`[data-message-id="${CSS.escape(message.id)}"]`)?.scrollIntoView({ block: "center" }));
            }}>回到原话</button>
            <label>作者前提{message.premiseEdit === null ? " · 已撤回" : ""}<textarea rows={3} name="premise" data-testid="studio-premise"
              defaultValue={message.premiseEdit === null ? message.text : message.premiseEdit ?? premiseText.get(message.id)} required maxLength={24000} /></label>
            <div className="zstudio-inline"><button type="submit" className="btn" disabled={busy} data-testid="studio-update-premise">
              {message.premiseEdit === null ? "恢复前提" : "更正前提"}</button>
              {message.premiseEdit !== null && <button type="button" className="zstudio-link" data-testid="studio-withdraw-premise" disabled={busy}
                onClick={() => setPremise(message, null)}>撤回</button>}
            </div>
          </form>)}
        <BriefEditor key={`${topic.id}:${brief?.version}:${targetName}`} topic={topic} brief={brief} busy={busy}
          decisions={topic.decisions.filter((entry) => currentDecisions.some((ref) => sameDecision(entry.ref, ref)))}
          onSave={saveBrief} onLocate={(id) => {
            switchEntrance("discuss");
            requestAnimationFrame(() => desk.current?.querySelector(`[data-message-id="${CSS.escape(id)}"]`)?.scrollIntoView({ block: "center" }));
          }} />
        <label>带入其他主题的方向<select value={extraTopic === null ? "" : extraTopic.id} data-testid="studio-extra-topic" onChange={(event) => {
          const id = event.target.value;
          if (id === "") setExtraTopic(null);
          else work(async () => setExtraTopic(await client.readTopic(id)));
        }}><option value="">只看本主题</option>{topics.filter((item) => item.id !== topic.id).map((item) => <option key={item.id} value={item.id}>{item.title}</option>)}</select></label>
        {[...topic.decisions, ...(extraTopic === null ? [] : extraTopic.decisions)].map((item) => <label key={`${item.ref.topicId}:${item.ref.id}:${item.ref.version}`} className="zstudio-decision">
          <input type="checkbox" disabled={busy} checked={topic.selectedDecisions.some((ref) => sameDecision(ref, item.ref))} onChange={() => toggleDecision(item)} />
          <span>{item.option.title} · 版本 {item.ref.version}<small>{targetLabel(item.target)}</small><small>{item.option.scenes.join(" → ")}</small></span>
        </label>)}
        {topic.decisions.length === 0 && extraTopic === null && <p>先从讨论里选一个走向。</p>}
      </div>}
    </div>
  </aside>;

  const taskLabel = matrix ? "编排多线卷纲" : taskFocus?.parents?.length === 2 ? "合写新稿" : taskFocus?.parents?.length === 1 ? "另写一版" :
    taskFocus?.reviewMode === "facts" ? "提取事实提议" : intent === "discuss" && allowDraft ? "讨论并起草正文" :
    intent === "draft" && scope === "cursor" ? "从光标续写" : intent === "draft" && scope === "chapter" ? "重写本章" :
    intent === "discuss" && topic !== null ? "继续讨论" : intents[intent];

  const checking = pending !== null && panel === "materials" && selectedProfile !== undefined;
  const hasDraftTarget = taskFocus ? !focusedSpan : scope === "append" ? volume !== undefined :
    (scope === "chapter" || scope === "cursor") && chapter !== undefined;
  const canRace = intent === "draft" && hasDraftTarget && selectedProfile !== undefined &&
    !busy && !draftRace && live.length === 0 && !edit && !checking && !matrix && !pending?.task.audition;
  const dirtyForPreview = !sessionSnapshot.clean && session !== null && (
    (scope === "chapter" && taskFocus === null) ||
    (scope === "append" && taskFocus === null && preceding?.id === sessionSnapshot.chapterId)
  );
  const previewCapsule = formatPreviewCapsule({
    panelOpen: panel === "materials" && pending !== null,
    loading: livePreview.loading,
    summary: activeSummary,
    dirtyChapter: dirtyForPreview,
  });
  const activeEmptyContinuation = activeSummary !== null && isEmptyContinuationPreview(activeSummary.task, activeSummary.data);
  const showProfileNotice = !profilesCorrupt && (configured.length === 0 || selectedProfile === undefined);
  const submitLabel = selectedProfile === undefined
    ? (configured.length > 0 ? "选择模型" : "配置模型")
    : activeSummary?.data.blocked
      ? "查看拦下项"
      : activeEmptyContinuation
        ? "核对上章衔接"
        : matrix
          ? "生成大纲"
          : intent === "discuss"
            ? (allowDraft ? "讨论并起草" : "发送")
            : intent === "revise"
              ? "开始精修"
              : intent === "review"
                ? "开始审稿"
                : intent === "draft" && scope === "cursor"
                  ? "光标处续写"
                  : continuing
                    ? "续写下一章"
                    : "开始起草";
  const submitShowsArrow = !selectedProfile || Boolean(activeSummary?.data.blocked) || activeEmptyContinuation;
  const showDiscussCraftShortcuts =
    intent === "discuss" &&
    !continuing &&
    !matrix &&
    !readingTrials &&
    !readingOutline &&
    !pending?.task.audition &&
    ((!isEmptyWelcome && listing.chapters.length > 0) || rehearsalCast.length >= 2);
  const composer = <form className="zstudio-composer" data-testid="studio-composer" data-empty-welcome={isEmptyWelcome ? "true" : undefined} onChangeCapture={invalidate}
    onSubmit={(event) => { event.preventDefault(); if (!busy && !stream && !edit) submit(false); }}>
    {showProfileNotice && <div className="zstudio-profile-notice" role="status" data-testid="studio-profile-notice">
      <span>{configured.length === 0 ? "尚未连接 AI 模型，配好即可开始生成。" : "请选择一个可用的 AI 模型。"}</span>
      {configured.length === 0 && <button type="button" className="zstudio-link zstudio-profile-notice-btn" data-testid="studio-profile-configure-early" disabled={busy}
        onClick={() => work(onConfigure)}>去配置 <InkIcon name="right" size={13} /></button>}
    </div>}
    <div className="zstudio-inline zstudio-composer-context">
      {taskFocus === null ? <>
        <select aria-label="写作目标" data-testid="studio-target-mode" value={scope} disabled={busy} onChange={(event) => newScope(event.target.value as Scope | "none")}>
          {entrance === "discuss" && <option value="none">不限章节</option>}
          <option value="append">{preceding ? "写下一章" : "写第一章"}</option>
          <option value="chapter" disabled={chapter === undefined}>{entrance === "draft" ? "重写本章" : "当前章"}</option>
          <option value="selection" disabled={chapter === undefined}>{entrance === "draft" ? "返修正式选区" : "正式选区"}</option>
          <option value="cursor" disabled={chapter === undefined}>从光标续写</option>
        </select>
        <span className="zstudio-muted zstudio-target" data-testid="studio-target-label">{targetName}{scope === "append" && preceding !== undefined && ` · 接《${preceding.title}》之后`}</span>
        {hasDraftChoice && <label className="zstudio-check"><input type="checkbox" data-testid="studio-allow-draft"
          checked={allowDraft} onChange={(event) => { setAllowDraft(event.target.checked); if (scope === "none" && event.target.checked) setScope("append"); }} />同时起草正文</label>}
      </> : <>
        <strong>{taskLabel}</strong><span className="zstudio-muted" data-testid="studio-target-label">{targetName}
          {candidateAction !== undefined && topic !== null && ` · 稿版 ${candidateLabel(candidateAction.ref, topic.candidates)}`}</span>
        {taskFocus.intent === "review" && taskFocus.reviewMode !== "facts" && <select aria-label="审稿方式" data-testid="studio-review-mode" value={taskFocus.reviewMode}
          onChange={(event) => setTaskFocus({ ...taskFocus, readerJury: undefined, reviewMode: event.target.value as ReviewMode })}><option value="blind">盲读</option><option value="continuity">连续性审校</option></select>}
        {intent === "review" && taskFocus.reviewMode === "blind" && <button type="button" className="zstudio-chip"
          data-testid="studio-reader-jury-toggle" aria-pressed={!!taskFocus.readerJury} disabled={busy || !!stream}
          onClick={() => {
            invalidate();
            setTaskFocus({ ...taskFocus, readerJury: taskFocus.readerJury ? undefined : true });
          }}>三人读者团盲测</button>}
        {focusedSpan != null && <span className="zstudio-picked" data-testid="studio-selected-span" title={focusedSpan.quote}>{focusedSpan.quote}</span>}
        {taskFocus.opinion !== undefined && <span className="zstudio-picked" title={taskFocus.opinion.text}>按意见 · {taskFocus.opinion.text}</span>}
        {!companionSide && <button type="button" className="zstudio-link" data-testid="studio-unfocus" onClick={() => {
          if (taskFocus.priorInstruction !== undefined) setInstruction(taskFocus.priorInstruction);
          changeTask(null);
        }}>取消本次操作</button>}
      </>}
      {changedDirection && <label className="zstudio-check"><input type="checkbox" data-testid="studio-use-current" checked={useCurrent}
        onChange={(event) => setUseCurrent(event.target.checked)} />改用最新方向{currentDecisions.map((ref) => ` v${ref.version}`).join("、")}</label>}
      {intent === "revise" && !sidePrompt && <select aria-label="精修选区" data-testid="studio-polish" value={polish === undefined ? "" : polish}
        onChange={(event) => {
          const value = event.target.value;
          setPolish(value === "" ? undefined : value as Polish);
          if (value === "style") setPanel("settings");
        }}><option value="">自由返修</option>{Object.entries(polishLabels).map(([key, name]) => <option key={key} value={key}>{name}</option>)}</select>}
      {topic === null && !continuing && intent !== "review" && <button className="zstudio-link zstudio-local-trigger" type="button" data-testid="studio-note"
        title="仅保存在本机，不发给 AI" onClick={() => togglePanel("directions")}>私密便签</button>}
      {topic && !continuing && intent !== "review" && <button className="zstudio-link zstudio-picked" type="button" data-testid="studio-brief" onClick={() => togglePanel("directions")}>
        本章约定{brief ? ` v${brief.version} · ${brief.change || brief.cost || brief.visible || brief.preference || brief.keep || (brief.sample ? "已选写法" : "查看")}` :
          currentDecisions.length ? ` · ${topic.decisions.find((item) => sameDecision(item.ref, currentDecisions[0]!))?.option.title ?? "已选方向"}` : " · 私密便签"}</button>}
      {topic && !continuing && !matrix && !taskFocus && (scope === "append" || scope === "chapter" || scope === "none") &&
        <button type="button" className="zstudio-link" data-testid="studio-audition" disabled={busy || !!stream} onClick={() => submit(false, false, "audition")}>试两种写法</button>}
      {continuing && <button type="button" className="zstudio-link" data-testid="studio-handoff" disabled={busy} onClick={() => submit(true)}>上章衔接</button>}
      {continuing && (() => {
        const prevForNext = volume === undefined ? undefined : listing.chapters.findLast((item) => item.volumeIndex <= volume.index);
        if (prevForNext === undefined || sealedChapterIds.has(prevForNext.id)) return null;
        return (
          <button
            type="button"
            className="zstudio-link"
            data-testid="studio-seal-prev-btn"
            disabled={busy || sealBusy}
            title="整理上一章的时间跨度、章末定格位置与角色记忆，防止下一章时间线吃书"
            onClick={() => void requestSealChapter(prevForNext.id, true)}
          >
            {sealBusy ? "正在整理上章记忆…" : "先整理上章时间线与记忆"}
          </button>
        );
      })()}
      {visible && !continuing && taskFocus === null && topic?.adoptions.some((record) => record.chapterId === chapterId) && <button className="zstudio-link" type="button"
        data-testid="studio-next" title="只按正式稿继续，不带旧计划" onClick={startNext}>从正式稿写下一章</button>}
      {sources.length > 0 && <button className="zstudio-link" type="button" onClick={() => togglePanel("settings")}>圈选原文 {sources.length}</button>}
      {canUseLenses && <button className="zstudio-link zstudio-lens-trigger" type="button" data-testid="studio-lenses" data-lenses={activeLenses.join(",")}
        data-automatic={lensChoice === undefined} aria-expanded={panel === "settings"} onClick={() => togglePanel("settings")}
        title={activeLenses.length === 0 ? "选择本次使用的专业辅助" : lensNames(activeLenses)}>
        {activeLenses.length === 0 ? lensChoice === undefined ? "专业辅助" : "专业辅助：本次不用" : `${lensChoice === undefined ? "推荐" : "手选"}：${lensNames(activeLenses)}`}
      </button>}
      {taskFocus === null && (scope === "chapter" || scope === "selection") && chapter !== undefined && <button className="zstudio-link" type="button"
        data-testid="studio-review-formal" disabled={busy} onClick={() => work(async () => {
          const target = await captureTarget(scope, volumeId, title);
          changeTask({ intent: "review", target, reviewMode: "blind" });
        })}>审读正式稿</button>}
    </div>
    {canWeave && threadIds.length > 0 && nextHandoffView === null && <div className="zstudio-inline zstudio-weave" role="group" aria-label={intent === "review" ? "核对伏笔" : "织入伏笔"}>
      <span>{intent === "review" ? "核对伏笔" : "织入伏笔"}</span>
      {threadIds.map((id) => {
        const selected = weaveForeshadowIds.includes(id);
        const bookThread = listing.book.foreshadows.find((item) => item.id === id);
        const thread = publicThreads.find((item) => item.id === id) ?? bookThread;
        if (!thread) return null;
        const chapterTitles = new Map(listing.chapters.map((ch) => [ch.id, ch.title]));
        const chipLabel =
          bookThread && "after" in bookThread.plantedAt && bookThread.plantedAt.after.trim().length > 0
            ? formatBookPointLabel(bookThread.plantedAt, chapterTitles, { maxQuoteChars: 12 }).replace(/之后$/u, "")
            : bookThread
              ? `${formatBookPointLabel(bookThread.plantedAt, chapterTitles)}伏笔`
              : thread.note;
        return <button key={id} type="button" className="zstudio-chip" data-testid="studio-weave-thread" data-thread-id={id}
          disabled={busy || !!stream} aria-pressed={selected} title="只带入公开铺垫原句，绝不泄露伏笔备注"
          onClick={() => {
            invalidate();
            if (selected) setWeaveForeshadowIds((ids) => ids.filter((value) => value !== id));
            else selectThread(id);
          }}>{chipLabel}</button>;
      })}
      {weaveForeshadowIds.length > 3 && <button className="zstudio-link" type="button" disabled={busy || !!stream}
        onClick={() => { invalidate(); setWeaveForeshadowIds([]); }}>取消全部 {weaveForeshadowIds.length} 条</button>}
    </div>}
    {showDiscussCraftShortcuts && (
      <div className="zstudio-craft-shortcuts" role="group" aria-label="剧情推演快捷入口">
        {!isEmptyWelcome && listing.chapters.length > 0 && (
          <>
            <button
              type="button"
              className="zstudio-chip"
              data-testid="studio-discuss-proactive-next"
              disabled={busy || !!stream || !!edit || instructionComposing}
              title="结合前文期待感与公开伏笔，推荐 3 个差异化下一步抓手"
              onClick={() => submit(false, false, { craftMode: "proactive_next" })}
            >
              <InkIcon name="sparkle" size={12} />下一步抓手
            </button>
            <button
              type="button"
              className="zstudio-chip"
              data-testid="studio-discuss-plot-reversal"
              disabled={busy || !!stream || !!edit || instructionComposing}
              title="基于已公开伏笔与前文状态账本，设计 3 个回溯必然的反套路反转"
              onClick={() => submit(false, false, { craftMode: "plot_reversal" })}
            >
              <InkIcon name="swap" size={12} />设计反转
            </button>
          </>
        )}
        {rehearsalCast.length >= 2 && (
          <button
            type="button"
            className="zstudio-chip zstudio-mode-pill"
            data-testid="studio-rehearsal-toggle"
            aria-pressed={rehearsalEnabled}
            disabled={busy || !!stream}
            title="让选定角色先按各自信息差对戏推演潜台词"
            onClick={() => {
              invalidate();
              setRehearsalEnabled((prev) => !prev);
            }}
          >
            角色推演
          </button>
        )}
        {rehearsalEnabled && rehearsalCast.length > 2 && rehearsalCast.map((actor) => {
          const picked = selectedRehearsalActors.includes(actor);
          const lockedMin = picked && selectedRehearsalActors.length <= 2;
          return (
            <button
              key={actor}
              type="button"
              className="zstudio-taste-chip"
              data-testid="studio-rehearsal-actor"
              aria-pressed={picked}
              disabled={busy || !!stream || lockedMin}
              title={lockedMin ? "角色推演至少需要 2 名角色" : picked ? `暂不让「${actor}」上场` : `让「${actor}」加入对戏`}
              onClick={() => {
                invalidate();
                setRehearsalPicked(() => {
                  const base = selectedRehearsalActors;
                  return picked ? base.filter((item) => item !== actor) : [...base, actor];
                });
              }}
            >
              {picked ? "✓ " : ""}{actor}
            </button>
          );
        })}
      </div>
    )}
    {mentionQuery && mentionItems.length > 0 && (
      <div className="studio-mention-menu" role="listbox" aria-label="引用人物、章节或伏笔" data-testid="studio-mention-menu">
        {mentionItems.map((item, idx) => (
          <button
            key={item.id}
            type="button"
            role="option"
            aria-selected={idx === mentionActiveIdx}
            data-active={idx === mentionActiveIdx || undefined}
            className="studio-mention-item"
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => applyMentionInsert(item)}
          >
            <span>{item.label}</span>
            <span className="studio-mention-kind">{item.kind}</span>
          </button>
        ))}
      </div>
    )}
    <textarea aria-label="创作指令" data-testid="studio-instruction" className="zstudio-instruction" ref={input} value={instruction}
      rows={side ? isNew ? 4 : 2 : isNew ? 5 : 2} maxLength={24_000}
      onCompositionStart={() => { setInstructionComposing(true); setMentionQuery(null); }}
      onCompositionEnd={(event) => { setInstructionComposing(false); syncMentionTrigger(event.currentTarget.value, event.currentTarget.selectionStart ?? event.currentTarget.value.length, false); }}
      onChange={(event) => {
        setInstruction(event.target.value);
        syncMentionTrigger(event.target.value, event.target.selectionStart ?? event.target.value.length, instructionComposing);
      }}
      onKeyDown={(event) => {
        if (mentionQuery && mentionItems.length > 0 && !event.nativeEvent.isComposing && !instructionComposing) {
          if (event.key === "ArrowDown") { event.preventDefault(); setMentionActiveIdx((i) => (i + 1) % mentionItems.length); return; }
          if (event.key === "ArrowUp") { event.preventDefault(); setMentionActiveIdx((i) => (i - 1 + mentionItems.length) % mentionItems.length); return; }
          if (event.key === "Enter" || event.key === "Tab") { event.preventDefault(); applyMentionInsert(mentionItems[mentionActiveIdx]!); return; }
          if (event.key === "Escape") { event.preventDefault(); setMentionQuery(null); return; }
        }
        if (event.key === "Enter" && (event.metaKey || event.ctrlKey) && !event.nativeEvent.isComposing && !instructionComposing && !event.repeat && !busy && !stream && !edit) {
          event.preventDefault();
          submit(false);
        }
      }} placeholder={continuing ? "直接发送即可续写，输入 @ 可引用人物或章节…" : intent === "discuss" ? "想聊哪个人物、悬念或剧情走向？（输入 @ 可点名）" : intent === "revise" ? polish ? "补充要求，或直接按「" + polishLabels[polish] + "」精修…" : "写一句反馈，或选一种精修方式…" : intent === "review" ? "想重点核对什么？（可留空）" : taskFocus?.parents?.length === 2 ? "分别保留 A、B 的哪些部分？" : "几句话写下人物、要发生的事和希望停住的地方…"} />
    {tasteOpen && intent !== "review" && !companionSide && (
      <div className="zstudio-taste-row" aria-label="快捷创作叮嘱与模型分流">
        {["感情推拉", "群像博弈", "生活流质感", "强悬念钩子", "克制少形容词"].map((taste) => (
          <button
            key={taste}
            type="button"
            className="zstudio-taste-chip"
            onClick={() => {
              applyQuickDirective(taste, invalidate, setInstruction);
              focusInput();
            }}
          >
            + {taste}
          </button>
        ))}
        {configured.length >= 2 && (
          <button
            type="button"
            className="zstudio-link"
            data-testid="model-routing-toggle"
            aria-expanded={routingOpen}
            title="设置主力写作与轻量辅助（审稿/提炼）模型自动分流"
            onClick={() => setRoutingOpen((prev) => !prev)}
          >
            分流
          </button>
        )}
      </div>
    )}
    <div className="zstudio-composer-foot">
      <div className="zstudio-inline zstudio-composer-meta">
        <select aria-label="模型档案" data-testid="studio-profile" data-first-highlight={firstStage?.highlight === "profile" ? "true" : undefined} value={selectedProfile === undefined ? "" : selectedProfile.id}
          disabled={busy || configured.length === 0} onChange={(event) => {
            const nextId = event.target.value;
            setProfileChoice(nextId);
            if (intent !== "review" && nextId) {
              const nextRouting = { ...routingPref, primaryProfileId: nextId };
              setRoutingPref(nextRouting);
              saveModelRouting(nextRouting);
            }
          }}>
          {selectedProfile === undefined && <option value="">{configured.length === 0 ? "未配置模型" : "选择模型"}</option>}
          {profiles.map((item) => <option key={item.id} value={item.id} disabled={!item.configured}>{item.displayName}{item.configured ? "" : " · " + profileHint(item.id)}</option>)}
        </select>
        {intent === "draft" && !isEmptyWelcome && (
          <button
            type="button"
            className="zstudio-chip zstudio-mode-pill"
            data-testid="studio-deep-mode-toggle"
            aria-pressed={deepMode}
            disabled={busy || !!stream}
            title="AI 初稿后自动暗审吃书与 AI 味并自修一遍"
            onClick={() => {
              invalidate();
              setDeepMode((prev) => !prev);
            }}
          >
            深度精写
          </button>
        )}
        {intent !== "review" && !companionSide && (
          <button
            type="button"
            className="zstudio-link"
            aria-expanded={tasteOpen}
            title="展开风格叮嘱与模型分流"
            onClick={() => setTasteOpen((prev) => !prev)}
          >
            {tasteOpen ? "收起风格" : "+ 风格"}
          </button>
        )}
        <button type="button" className="zstudio-link" data-testid="studio-settings" aria-expanded={panel === "settings"} onClick={() => togglePanel("settings")}><InkIcon name="sliders" size={13} />视角与范围</button>
        <button
          type="button"
          className="zstudio-link zstudio-preview-capsule"
          data-testid="studio-preview"
          data-tone={previewCapsule.tone}
          data-first-highlight={highlightPreview ? "true" : undefined}
          aria-expanded={panel === "materials"}
          title={previewCapsule.title}
          disabled={busy}
          onClick={() => panel === "materials" && pending !== null ? setPanel(null) : submit(true)}
        >
          {previewCapsule.label}
        </button>
      </div>
      <div className="zstudio-inline zstudio-send-actions">
        {intent === "discuss" && !matrix && !readingTrials && !pending?.task.audition && !checking &&
          <button type="button" className="zstudio-chip" data-testid="studio-unstuck-btn"
            disabled={busy || !!stream || !!edit || instructionComposing}
            title="发送当前问题，只讨论三个不同走向" onClick={() => submit(false, false, "unstuck")}>反套路三选一</button>}
        {canRace && <button type="button" className="zstudio-chip" data-testid="studio-race-btn"
          title="用当前模型发送两次，对比动作博弈和潜台词感官两种写法" disabled={instructionComposing}
          onClick={() => submit(false, false, "race")}>写两版挑一版</button>}
        {hasDraftChoice && !allowDraft && !checking && <button className="btn btn-ghost zstudio-discuss-draft" type="button" data-testid="studio-discuss-draft"
          disabled={busy || edit !== null} onClick={() => submit(false, true)}>
          讨论并起草{scope === "none" && volume !== undefined ? ` · ${volumeEnd(volume.title)}` : ""}
        </button>}
        {checking ? <button key="return" type="button" className="btn btn-ghost" data-testid="studio-return-input"
          onClick={(event) => { event.preventDefault(); setPanel(null); focusInput(); }}><InkIcon name="edit" />修改指令</button> :
          <button key="submit" className="btn btn-primary zstudio-submit" type="submit" data-testid="studio-submit" aria-keyshortcuts="Meta+Enter Control+Enter"
            title="⌘ Enter 或 Ctrl Enter" disabled={busy || edit !== null || !!stream}>
            {submitLabel}
            <InkIcon name={submitShowsArrow ? "right" : "send"} />
          </button>}
      </div>
    </div>
    {routingOpen && configured.length >= 2 && (
      <div className="zstudio-routing-popover" data-testid="model-routing-popover">
        <label>
          轻量辅助模型（审稿与提炼设定自动选用，省钱提速）
          <select
            className="input"
            value={routingPref.fastProfileId ?? ""}
            onChange={(event) => {
              const next = { ...routingPref, fastProfileId: event.target.value || undefined };
              setRoutingPref(next);
              saveModelRouting(next);
            }}
          >
            <option value="">跟随主力模型（不分流）</option>
            {configured.map((item) => (
              <option key={item.id} value={item.id}>{item.displayName}</option>
            ))}
          </select>
        </label>
      </div>
    )}
  </form>;

  return <>
    {!visible && <>{launcher()}{runBar}{selectionBar()}
      {panel === "reference" && chapter !== undefined && <div className="zstudio zstudio-split">{rightPanel}</div>}
    </>}
    <section ref={desk} className="zstudio" aria-label="智能创作工作台" data-testid="studio-desk" data-side={side} data-side-kind={sideKind} hidden={!visible}
      onKeyDown={(event) => {
        if (event.key !== "Escape" || event.defaultPrevented || event.nativeEvent.isComposing || busy) return;
        if (historyOpen) {
          event.preventDefault();
          setHistoryOpen(false);
          desk.current?.querySelector<HTMLButtonElement>('[data-testid="studio-topics"]')?.focus();
        } else if (panel !== null) {
          event.preventDefault();
          returnToDraft();
        } else if (reading && expanded) {
          event.preventDefault();
          setExpanded(false);
        } else if (side) {
          event.preventDefault();
          closeDesk();
        }
      }}>
      {companionSide && companion ? <CompanionHeader task={companion} session={session} busy={busy || !!stream} reading={!!candidate || !!stream}
        hasSelection={hasSelection} previewMaterials={companionPreviewMaterials} previewBlocked={activeSummary?.data.blocked} onRetake={() => beginCompanion(companion.action, false)}
        onChoose={(action) => {
          if (panel === "reference") setPanel(null);
          if (companion.action !== action || candidate || !taskFocus) preparePassage(action, companion.snapshot, false);
        }}
        onExpand={() => setWide(true)} onClose={closeCompanion} reference={panel === "reference"}
        onReference={() => {
          if (panel === "reference") { returnToDraft(); return; }
          const index = listing.chapters.findIndex((row) => row.id === chapterId);
          pinChapter(pinned?.id ?? listing.chapters[Math.max(0, index - 1)]!.id);
        }} /> : <header className="zstudio-bar" data-compact={deskSide}>
        <div className="zstudio-inline zstudio-bar-primary">
          <div className="zstudio-mode-tabs" role="group" aria-label="AI 助手模式">
            <button className="btn btn-ghost" type="button" data-testid={visible ? "studio-open-draft" : undefined}
              aria-pressed={entrance === "draft"} disabled={busy} onClick={() => switchEntrance("draft")}><InkIcon name="sparkle" size={13} />写正文</button>
            <button className="btn btn-ghost" type="button" data-testid={visible ? "studio-open-discuss" : undefined}
              aria-pressed={entrance === "discuss" && !matrix} disabled={busy} onClick={() => switchEntrance("discuss")}><InkIcon name="chat" size={13} />聊剧情</button>
            {(!isEmptyWelcome || matrix) && <button className="btn btn-ghost" type="button" data-testid="studio-plan" aria-pressed={matrix} disabled={busy}
              onClick={openMatrix}><InkIcon name="grid" size={13} />大纲</button>}
          </div>
          <button className="btn btn-ghost zstudio-bar-topics" type="button" data-testid={visible ? "studio-topics" : undefined} aria-expanded={historyOpen}
            title="切换历史对话与主题记录" onClick={() => { setHistoryOpen(!historyOpen); setPanel(null); }}><InkIcon name="history" size={14} />记录</button>
        </div>
        <div className="zstudio-inline zstudio-bar-secondary">
          {visible && !deskSide && referenceButton()}
          {topic !== null && <>
            <button className="zstudio-link" type="button" data-testid="studio-decisions" aria-expanded={panel === "directions"} onClick={() => togglePanel("directions")}>方向</button>
            {topic.runs.some((run) => run.task.intent === "review") && <button className="zstudio-link" type="button" data-testid="studio-opinions" aria-expanded={panel === "opinions"} onClick={() => togglePanel("opinions")}>意见</button>}
          </>}
          {(chapter !== undefined || topic !== null) && (
            <details className="zstudio-more-menu">
              <summary className="zstudio-link" aria-label="更多写作辅助">···</summary>
              <div className="zstudio-more-popover">
                {visible && deskSide && referenceButton()}
                {visible && chapter !== undefined && (
                  <button
                    type="button"
                    className="zstudio-link zstudio-seal-trigger"
                    data-testid="studio-seal-chapter"
                    aria-expanded={panel === "seal"}
                    disabled={busy || sealBusy}
                    title="提炼本章摘要、经原文核验的设定变更与角色声纹"
                    onClick={() => panel === "seal" ? setPanel(null) : void requestSealChapter(chapter.id, true)}
                  >
                    {sealBusy ? "整理中…" : "整理本章记忆"}
                  </button>
                )}
                {topic !== null && (
                  <button className="zstudio-link" type="button" data-testid="studio-history" aria-expanded={panel === "history"} onClick={() => togglePanel("history")}>生成记录</button>
                )}
                {topic !== null && officialChapter !== undefined && (
                  <button className="zstudio-link" type="button" data-testid="studio-compare-official" onClick={inspectOfficial}>对照原稿</button>
                )}
              </div>
            </details>
          )}
          {canExpandWide && <button className="zstudio-link zstudio-wide-toggle" type="button" data-testid="studio-expand-wide"
            title="宽屏展开 AI 面板" onClick={() => setWide(true)}>{!deskSide && <InkIcon name="focus" size={13} />}宽屏</button>}
          {onSourceChapter && wide && !edit && !compare && <button className="zstudio-link" type="button" data-testid="companion-collapse"
            onClick={() => setWide(false)}><InkIcon name="compare" size={14} />回到伴写</button>}
          {canCollapseToDeskSplit && <button className="zstudio-link zstudio-wide-toggle" type="button" data-testid="studio-collapse-split"
            onClick={() => { if (matrix) invalidate(); setMatrix(false); setWide(false); }}><InkIcon name="compare" size={14} />分屏</button>}
          <button className="btn btn-ghost zstudio-bar-close" type="button" data-testid="studio-close" aria-label={deskSide ? "收起 AI 助手" : "回书稿"} title="收起 AI 助手 (Esc)" onClick={closeDesk}><InkIcon name="close" size={14} />{!deskSide && <span>回书稿</span>}</button>
        </div>
      </header>}
      {firstStage !== null && <FirstChapterStudio
        view={firstStage}
        busy={busy}
        onConfigure={() => work(onConfigure)}
        onWriteMyself={canWriteFirstMyself ? () => {
          if (volume === undefined || onQuickCreateChapter === undefined) return;
          const idea = instruction.trim() !== "" ? instruction : (latestRun?.task.instruction ?? firstChapterIdea);
          onQuickCreateChapter(volume.id, title, idea);
        } : undefined}
        onExit={onExitFirstChapter}
      />}
      {visible && runBar}
      {(status !== null || topError !== null) && <div className="zstudio-feedback" role={topError === null ? "status" : "alert"} data-testid="studio-feedback" data-error={topError !== null}>
        <span>{topError === null ? status : topError}</span>
        {topError && staleBrief && staleBrief.topicId === topic?.id && staleBrief.version === brief?.version && brief.sample && <>
          <button type="button" className="btn" disabled={busy} data-testid="studio-drop-sample"
            onClick={() => saveBrief({ ...brief, sample: undefined })}>只撤下样段</button>
          <button type="button" className="zstudio-link" disabled={busy} onClick={() => submit(true, false, "audition")}>预览重新试写</button>
        </>}
        <button type="button" className="zstudio-link" onClick={() => { setStatus(null); setError(null); }}>收起</button>
      </div>}
      <div className="zstudio-body">
        {historyOpen && <aside className="zstudio-index" aria-label="创作主题">
          <header className="zstudio-section-head"><h2>本书主题</h2><button className="zstudio-link" type="button" data-testid="studio-new-topic" onClick={() => startNew("discuss")}>新主题</button></header>
          {topics.length === 0 && <p className="zstudio-muted">发送第一条指令后，主题会留在这里。</p>}
          {topics.map((item) => <button key={item.id} type="button" className="nav-item" data-testid="studio-topic" data-topic-id={item.id}
            data-active={topic?.id === item.id} disabled={busy} onClick={() => work(() => openTopic(item.id))}>
            <span className="nav-item-title">{item.title}</span>
            {item.chapterIds.map((id) => <span className="zstudio-muted" key={id}>{listing.chapters.find((entry) => entry.id === id)?.title}</span>)}
          </button>)}
        </aside>}
        <div className="zstudio-work" data-new={isNew || !!sidePrompt}>
          {fact !== null ? <StudioFactForm key={`${fact.source.chapterId}:${fact.source.span.from}:${fact.source.span.to}`} listing={listing} client={factClient} source={fact.source}
            suggestion={fact.suggestion} onOpenSource={onOpenSource} onClose={() => setFact(null)} onSaved={() => {
              setFact(null); setStatus("事实已由作者确认并保存。"); resetPending(); onFactSaved();
            }} /> : <>
            {companionSide && candidate && view === "reading" ?
              <Replacement candidate={candidate} busy={busy} onAdopt={adopt} onClose={closeCompanion} onEdit={() => {
                invalidate();
                setWide(true); setExpanded(true); setEdit({ candidate, text: candidate.text, saving: false });
              }} /> : sidePrompt ? <div className="companion-welcome">
                <h3>{intent === "revise" ? "想怎么改这段？" : intent === "review" ? "想听哪种意见？" : "从这里聊起"}</h3>
                {intent === "revise" ?
                  <div className="companion-methods" role="group" aria-label="精修方式">
                    {(Object.keys(polishLabels) as Polish[]).map((key) => <button key={key} type="button" disabled={busy}
                      aria-pressed={polish === key} data-testid={"companion-method-" + key} onClick={() => {
                        invalidate();
                        setPolish(polish === key ? undefined : key);
                        if (key === "style" && polish !== key) setPanel("settings");
                        else focusInput();
                      }}><InkIcon name={polish === key ? "check" : key === "vivid" ? "sparkle" : key === "dialogue" ? "chat" : key === "senses" ? "focus" :
                        key === "plain" ? "edit" : "quill"} size={15} />{polishLabels[key]}</button>)}
                  </div> :
                  <p>{intent === "review" ? "盲读只看文字，连续性审校会核对可用前文。" :
                    "聊聊人物动机、情节走向，或先查一查前文。"}</p>}
              </div> : isNew ? <div className="zstudio-intro">
              {!deskSide && <span className="zstudio-kicker">{isEmptyWelcome ? listing.book.title : `${listing.book.title} · ${targetName}`}</span>}
              <h1>{continuing ? "接着上一章写" : matrix ? taskLabel : intent === "discuss" ? "聊一聊剧情走向" :
                intent === "draft" && scope === "append" && !preceding ? "从第一章开始" : taskLabel}</h1>
              {!deskSide && nextHandoffView === null && (continuing && preceding ? <p>从《{preceding.title}》最新正文往下接。</p> :
                intent === "draft" && scope === "append" ? <p>{isEmptyWelcome ? "写下几句想法生成初稿，或直接自己动笔。满意采纳后才会写入正式书稿。" : "写下这一章的想法生成初稿，满意采纳后才写入书中。"}</p> :
                intent === "discuss" && <p>{matrix ? "说说想交织的几条线，再把场景安排到章节里。" : "聊聊人物动机、冲突转折，或卡文时让 AI 给几个反套路走向。"}</p>)}
              {isEmptyWelcome && !matrix && (
                <div className="zstudio-quick-prompts" role="group" aria-label="零门槛起手灵感" data-testid="studio-quick-prompts">
                  <button
                    type="button"
                    className="zstudio-quick-chip zstudio-quick-chip-primary"
                    data-testid="studio-ignite-btn"
                    disabled={busy || !!stream}
                    onClick={() => submit(false, false, { craftMode: "story_ignite" })}
                  >
                    ✨ 帮我搭 3 个抓人开局
                  </button>
                  {instruction.trim() === "" && EMPTY_BOOK_SLOT_PROMPTS.map((slot) => (
                    <button
                      key={slot.id}
                      type="button"
                      className="zstudio-quick-chip"
                      data-testid={slot.testId}
                      disabled={busy || !!stream}
                      onClick={() => {
                        invalidate();
                        setInstruction(slot.template);
                        focusInput();
                      }}
                    >
                      {slot.label}
                    </button>
                  ))}
                </div>
              )}
              {nextHandoffView !== null && (
                <NextChapterHandoffCard
                  view={nextHandoffView}
                  instruction={instruction}
                  weaveForeshadowIds={weaveForeshadowIds}
                  disabled={busy || !!stream || instructionComposing}
                  onApplyPacing={(directive) => {
                    invalidate();
                    setInstruction((current) => {
                      if (current.includes(directive)) return current;
                      return current.trim() ? `${current.trim()}；${directive}` : directive;
                    });
                    focusInput();
                  }}
                  onToggleThread={(id, selectedThread) => {
                    invalidate();
                    if (selectedThread) setWeaveForeshadowIds((ids) => ids.filter((v) => v !== id));
                    else selectThread(id);
                  }}
                  onInsertActor={(actor) => {
                    const token = `「${actor}」`;
                    invalidate();
                    setInstruction((current) => (current.includes(actor) ? current : current.trim() ? `${current.trim()} ${token}` : `${token}在本章`));
                    focusInput();
                  }}
                  onProactiveNext={() => submit(false, false, { craftMode: "proactive_next" })}
                  onPlotReversal={() => submit(false, false, { craftMode: "plot_reversal" })}
                />
              )}
              {isEmptyWelcome && !matrix && (onQuickCreateChapter !== undefined || showTryExample || showClearExample) && <p className="zstudio-inline zstudio-intro-actions">
                {onQuickCreateChapter !== undefined && <>
                  <button type="button" className="btn btn-ghost" data-testid="studio-write-myself" data-first-highlight={highlightWriteMyself ? "true" : undefined} disabled={busy || volume === undefined}
                    onClick={() => { if (volume !== undefined) onQuickCreateChapter(volume.id, title, instruction); }}><InkIcon name="quill" size={14} />我自己写</button>
                  {entrance === "draft" ? <button type="button" className="zstudio-link" disabled={busy}
                    onClick={() => switchEntrance("discuss")}>先聊想法</button> :
                    <button type="button" className="zstudio-link" disabled={busy}
                      onClick={() => switchEntrance("draft")}>直接写第一章</button>}
                </>}
                {showTryExample && <button type="button" className="zstudio-link zstudio-example-chip" data-testid="onboarding-try-example" disabled={busy}
                  onClick={() => {
                    const example = applyStarterExample(instruction, entrance);
                    if (example === null) return;
                    invalidate();
                    setInstruction(example, true);
                    focusInput();
                  }}>试填示例</button>}
                {showClearExample && <button type="button" className="zstudio-link zstudio-example-chip" data-testid="onboarding-clear-example" disabled={busy}
                  onClick={() => {
                    invalidate();
                    setInstruction("");
                    focusInput();
                  }}>清空示例</button>}
              </p>}
            </div> : topic !== null && view === "reading" && candidate !== null ?
              <StudioManuscript candidate={candidate} versions={topic.candidates} compare={compare} compareOptions={compareOptions} raceNames={raceNames}
                materials={candidateRun?.materials ?? []} warnings={candidateRun?.warnings} usage={candidateRun?.usage ?? null}
                isOpeningChapter={(() => {
                  const candTarget = candidate.target;
                  return candTarget.kind === "append"
                    ? candTarget.previous === null && (listing.book.volumes.find((v) => v.id === candTarget.volumeId)?.index ?? 0) === 0
                    : listing.chapters[0]?.id === candTarget.chapterId;
                })()}
                onLocateIssue={(span) => setJump({ ref: candidate.ref, span })}
                onPolishIssue={({ span, kind, suggestion }) => {
                  const isFlatTelling = kind === "flat_telling";
                  changeTask({
                    intent: "revise",
                    candidate,
                    target: candidate.target,
                    span,
                    ...(isFlatTelling ? {} : { microPolish: true }),
                    priorInstruction: taskFocus?.priorInstruction ?? instruction,
                  });
                  setMentionQuery(null);
                  setJump({ ref: candidate.ref, span });
                  setPolish(isFlatTelling ? "vivid" : "plain");
                  if (isFlatTelling) {
                    setInstruction("把这处直白叙述化平为奇，用具体动作、器物细节和带潜台词的短句呈现，保留原意和人物口吻。");
                  } else {
                    const advice = kind === "explain_over_action" ? "用一个动作或停顿代替解释。" : suggestion;
                    setInstruction(`只精修选中的这一处，保留原意和人物口吻，给读者留白。${advice}不要补写解释。`);
                  }
                  requestAnimationFrame(() => input.current?.closest("form")?.scrollIntoView({ block: "nearest", inline: "nearest" }));
                }}
                onCraftRevise={({ span, craftMode: reviseCraftMode, hookArchetype: reviseHookArchetype }) => {
                  onCandidate(async (savedCandidate) => {
                    const focus: TaskFocus = {
                      intent: "revise",
                      candidate: savedCandidate,
                      target: savedCandidate.target,
                      span,
                      craftMode: reviseCraftMode,
                      ...(reviseHookArchetype === undefined ? {} : { hookArchetype: reviseHookArchetype }),
                      priorInstruction: taskFocus?.priorInstruction ?? instruction,
                    };
                    const defaultText = resolveStudioInstruction({
                      instruction: "",
                      intent: "revise",
                      audition: false,
                      continuing: false,
                      polish: undefined,
                      craftMode: reviseCraftMode,
                      hookArchetype: reviseHookArchetype,
                      hasBriefOrDecisions: false,
                      taskFocus: focus,
                    });
                    changeTask(focus);
                    setMentionQuery(null);
                    setJump({ ref: savedCandidate.ref, span });
                    setInstruction(defaultText);
                    if (selectedProfile === undefined) {
                      if (configured.length === 0) await onConfigure();
                      if (!profilesCorrupt) setStatus("选好模型档案后，点「开始精修」即可。");
                      return;
                    }
                    const currentTopic = topicRef.current;
                    const task = assembleStudioTask({
                      topic: currentTopic,
                      intent: "revise",
                      instruction: defaultText,
                      target: savedCandidate.target,
                      profileId: selectedProfile.id,
                      profileVersion: selectedVersion,
                      audition: false,
                      continuing: false,
                      allowDraft: false,
                      weaveForeshadowIds,
                      craftMode: reviseCraftMode,
                      hookArchetype: reviseHookArchetype,
                      matrix: false,
                      restricted,
                      polish: undefined,
                      useCurrent: false,
                      changedDirection: false,
                      decisions: currentTopic === null ? [] : taskDecisions(currentTopic, savedCandidate.target),
                      taskFocus: focus,
                      reply,
                      optionReply,
                      canUseLenses,
                      lensChoice,
                      sources,
                      scene: savedCandidate.scene,
                      omitted: [],
                    });
                    const data = await client.preview(currentTopic?.id ?? null, task);
                    const readiness = evaluateSendReadiness({
                      showOnly: false,
                      firstGuideActive,
                      topicId: currentTopic?.id ?? null,
                      freshTask: task,
                      freshPreview: data,
                      activeOmitted: [],
                      summary: null,
                    });
                    if (readiness.kind === "review") {
                      showPreview({
                        topicId: currentTopic?.id ?? null,
                        task,
                        data,
                        omitted: [],
                        removed: [],
                        checkedKeys: computeCheckedMaterialKeys(data.materials, []),
                        syncLivePreview: false,
                      });
                      setPanel("materials");
                      return;
                    }
                    await send(task, data, readiness.omitted, readiness.checkedKeys);
                  });
                }}
                onSwap={() => { if (compare !== null) { changeTask(null); setCompare([compare[1], compare[0]]); } }}
                onDiscard={onClose} onContinueRevision={(span) => {
                  changeTask({ intent: "revise", candidate, target: candidate.target, span });
                  setJump({ ref: candidate.ref, span });
                }}
                chapterId={chapterId} positions={positions.current} jump={jump} edit={edit}
                busy={busy} adoptedChapter={adoptedChapter}
                onPick={(item, keep) => onCandidate(() => pick(item, keep))} onAssignCompare={setCompared} onCompare={() => onCandidate(showComparison)}
                onMerge={(pair) => onCandidate((item) => changeTask({ intent: "draft", target: item.target, parents: pair }))}
                onEdit={(span) => {
                  generation.current += 1;
                  invalidate();
                  setTaskFocus(null);
                  setCompare(null);
                  setJump(span ? { ref: candidate.ref, span } : null);
                  setExpanded(true);
                  setEdit({ candidate, text: candidate.text, saving: false });
                }}
                onChange={(text) => setEdit({ candidate, text, saving: false })} onSave={() => void saveEdit().catch(report)}
                onVariant={() => onCandidate((item) => changeTask({ intent: "draft", target: item.target, parents: [item] }))}
                onReview={() => onCandidate(reviewCandidate)} onRevise={() => onCandidate(prepareRevision)}
                onOpenHunkDiff={onOpenHunkDiff !== undefined && candidate.target.kind === "chapter" ? () => {
                  const opened = onOpenHunkDiff(candidate, `稿版 ${candidateLabel(candidate.ref, topic.candidates)}`);
                  if (opened) setWide(false);
                  else setStatus("当前候选稿与正式稿无差异，或编辑器暂不可用。");
                } : undefined}
                onAdopt={adopt} onReadChapter={onReadChapter} />
              : topic !== null && view !== "stream" ? <StudioDiscussion onPick={saveBrief} brief={brief} key={topic.id} topic={topic} reference={reference} matrixJump={matrixJump} busy={busy}
                destination={destination} decisions={currentDecisions}
                onRead={(item) => { pick(item); setEntrance("draft"); setExpanded(false); }}
                onReference={(message) => { setReference(message.id); setExpanded(true); setAllowDraft(false); setEntrance("discuss"); invalidate(); focusInput(); }}
                target={scope === "none" && volume !== undefined ? volumeEnd(volume.title) : targetName}
                onDirection={chooseDirection} onInstantWrite={instantWriteDirection} onWrite={() => switchEntrance("draft")} onWriteSample={() => submit(true, false, "write")} /> :
              stream ? <StreamReader key={stream.runId} run={stream} onSource={onOpenSource} onRead={!side && chapter && !edit ? onClose : undefined}
                profile={profiles.find((item) => item.id === stream.task.profileId)?.displayName} /> :
              <section className="zstudio-stream zstudio-recovery" data-testid="studio-stream" data-recovery-kind={recovery?.kind}>
                <span className="zstudio-kicker">{recovery ? recovery.kicker : "未完成 · 仅供查看"}</span>
                {latestRun !== undefined && <>
                  {latestRun.message !== null && <div className="zstudio-notice" role="alert">{latestRun.message}</div>}
                  {recovery !== null && <div className="zstudio-recovery-meta">
                    <span className="zstudio-muted">{recovery.phaseLabel} · {recovery.usageLabel}</span>
                    <span className="zstudio-muted">{recovery.hint}</span>
                  </div>}
                  {latestRun.preview !== "" && <div className="zstudio-quote">
                    <span>已收到的未完成片段</span>
                    <blockquote>{latestRun.preview}</blockquote>
                  </div>}
                  <div className="zstudio-inline">
                    <button type="button" className="btn" data-testid="studio-retry" onClick={() => {
                      if (!recovery?.hasSameInstruction) setInstruction(latestRun.task.instruction);
                      invalidate();
                      focusInput();
                    }}>{recovery ? recovery.retryLabel : "带回指令"}</button>
                    {recovery?.showConfigureProfile && <button type="button" className="btn btn-ghost" data-testid="studio-recovery-profile" disabled={busy}
                      onClick={() => work(onConfigure)}>打开模型档案</button>}
                    {recovery?.showCheckBrief && topic !== null && <button type="button" className="zstudio-link" disabled={busy}
                      onClick={() => togglePanel("directions")}>核对本章约定</button>}
                  </div>
                </>}
              </section>}
            {view !== "reading" && candidate !== null && <button className="zstudio-link zstudio-reread" type="button" data-testid="studio-reread" onClick={() => pick(candidate)}>回到所读候选</button>}
            {reading && !companionSide && <div className="zstudio-inline zstudio-reading-bar">
              <button type="button" data-testid="studio-expand" aria-expanded={expanded} className="zstudio-link" onClick={() => {
                setExpanded(!expanded);
                if (!expanded) focusInput();
              }}><InkIcon name={expanded ? "down" : "edit"} size={14} /> {expanded ? "收起指令" : "写指令"}</button>
              {!expanded && <small>{readingTrials ? "选好写法或填写反馈，再起草整章" : readingOutline ? "点选上方章名可调整安排，或展开写指令继续改卷纲" : "选中原文或点「返修选区」定位"}</small>}
            </div>}
            {(!stream || view !== "stream") && (!reading || expanded) && !(companionSide && candidate && view === "reading") && composer}
          </>}
        </div>
        {(visible || panel !== "reference") && rightPanel}
      </div>
    </section>
  </>;
}
