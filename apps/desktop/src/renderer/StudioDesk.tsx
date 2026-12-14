import { useEffect, useLayoutEffect, useRef, useState, type SetStateAction } from "react";
import type { BookPovSpec, BookWorkspaceListing, WorkspacePortClient } from "@zhibi/book/client";
import type { DesktopShellState } from "../shared/shell-contract.js";
import { suggestLenses, type CreativeLens } from "../shared/creative-lenses.js";
import { lensNames, StudioLensSettings, StudioPreviewLenses } from "./StudioLenses.js";
import {
  currentBrief, sameChapter, type DecisionDestination, type ChapterBrief, exactSpan, polishLabels, sameCandidate, targetLabel, type Polish, type CandidateRef, type DecisionRef, type ExactSpan, type OfficialTarget,
  type ReviewMode, type SceneChoice, type StudioCandidate, type StudioDecision, type StudioIntent, type StudioMessage, type StudioOpinion,
  type StudioPreview, type StudioRun, type StudioTaskInput, type StudioTopic, type StudioTopicSummary, type WritingTarget,
} from "../shared/studio-contract.js";
import { errorMessage } from "./chapter-session.js";
import { StudioRpcError, type StudioClient } from "./studio-client.js";
import { StudioFactForm, StudioPointOptions, chapterPoint } from "./StudioFactForm.js";
import { BriefEditor, LocalNote } from "./StudioBrief.js";
import { PassagePicker, candidateKey, candidateLabel, StudioManuscript, type ComparePair, type ReaderJump, type ReaderPosition } from "./StudioManuscript.js";
import { Handoff, handoffQuotes, latestMatrixMessage, MaterialList, reviewLabels, StudioDiscussion, StudioOpinions, type DirectionDraft, type StudioSource } from "./StudioNotes.js";
import { InkIcon } from "./InkIcon.js";
import { Landscape } from "./BookShelf.js";
import { formatUsageBrief, formatUsageDetail, RunProgress, StreamReader, type LiveRun } from "./StudioProgress.js";
import "./studio.css";
import type { ChapterSession } from "./chapter-session.js";
import { CompanionHeader, countCompanionMaterials, matchesSnapshot, Replacement, type CompanionAction, type CompanionTask } from "./Companion.js";
import { applyStarterExample, isStarterExampleText, starterExampleText, type OnboardingEntry } from "./onboarding-state.js";
import { FirstChapterStudio, resolveFirstChapterStudioStage, type FirstChapterStudioStateInput } from "./FirstChapterStudio.js";

type Scope = "append" | "chapter" | "selection" | "cursor";
type Entrance = "draft" | "discuss";
type Panel = "passages" | "materials" | "opinions" | "directions" | "settings" | "history" | "official" | "reference";
type SelectedSource = OfficialTarget & { readonly span: ExactSpan };
type TaskFocus = {
  readonly companion?: true;
  readonly intent: StudioIntent;
  readonly target: WritingTarget;
  readonly candidate?: StudioCandidate;
  readonly parents?: ComparePair | readonly [StudioCandidate];
  readonly span?: ExactSpan;
  readonly opinion?: StudioOpinion;
  readonly reviewMode?: ReviewMode;
};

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
  readonly visible: boolean;
  readonly onShow: () => void;
  readonly onClose: () => void;
  readonly captureTarget: (scope: Scope, volumeId: string, title: string) => Promise<WritingTarget>;
  readonly onAdopt: (topicId: string, candidate: StudioCandidate) => Promise<string>;
  readonly onReadChapter: (chapterId: string) => void;
  readonly onFocusBody: () => void;
  readonly onOpenSource: (source: StudioSource) => void;
  readonly onConfigure: () => Promise<void>;
  readonly factClient: WorkspacePortClient;
  readonly onFactSaved: () => void;
  readonly onQuickCreateChapter?: (volumeId: string, title?: string, currentIdea?: string) => void;
  readonly launchRequest?: { readonly id: string; readonly source?: StudioSource; readonly instruction?: string; readonly matrix?: boolean; readonly revise?: boolean };
  readonly onboardingEntry?: OnboardingEntry;
  readonly showStarterExample?: boolean;
  readonly firstChapterIdea?: string;
  readonly onExitFirstChapter?: () => void;
}

interface PendingPreview {
  readonly task: StudioTaskInput;
  readonly data: StudioPreview;
  readonly removed?: StudioPreview["materials"];
  readonly omitted: readonly string[];
}
interface EditBuffer {
  readonly candidate: StudioCandidate;
  readonly text: string;
  readonly saving: boolean;
}

const intents = { draft: "写成整章", discuss: "聊一个主题", revise: "返修选区", review: "审稿" };
const outcomes = { running: "进行中", failed: "未完成", cancelled: "已停止", completed: "已完成" };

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

export function StudioDesk({ client, listing, profiles, profileStates, profilesCorrupt, chapterId, hasSelection, session, onDockChange, onPlant, maintenanceEpoch, visible, onShow, onClose, captureTarget, onAdopt,
  onReadChapter, onFocusBody, onOpenSource, onConfigure, factClient, onFactSaved, onQuickCreateChapter, launchRequest, onboardingEntry, showStarterExample, firstChapterIdea, onExitFirstChapter }: Props) {
  const chapter = listing.chapters.find((item) => item.id === chapterId);
  const initialVolume = chapter === undefined ? listing.book.volumes[0] : listing.book.volumes.find((item) => item.id === chapter.volumeId);
  const [volumeId, setVolumeId] = useState(initialVolume === undefined ? "" : initialVolume.id);
  const [title, setTitle] = useState("");
  const [entrance, setEntrance] = useState<Entrance>("draft");
  const [scope, setScope] = useState<Scope | "none">("append");
  const [instruction, updateInstruction] = useState("");
  const [starterExampleApplied, setStarterExampleApplied] = useState(false);
  const [companion, setCompanion] = useState<CompanionTask | null>(null);
  const [wide, setWide] = useState(false);
  const [profileChoice, setProfileChoice] = useState<string | null>(null);
  const [povMode, setPovMode] = useState<BookPovSpec["mode"] | "inherit" | "none">("inherit");
  const [entityId, setEntityId] = useState("");
  const [world, setWorld] = useState("");
  const [styleId, setStyleId] = useState("");
  const [sources, setSources] = useState<readonly StudioSource[]>([]);
  const [allowDraft, setAllowDraft] = useState(false);
  const [lensChoice, setLensChoice] = useState<readonly CreativeLens[]>();
  const [reference, setReference] = useState<string>();
  const [continuing, setContinuing] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [matrix, setMatrix] = useState(false);
  const [useCurrent, setUseCurrent] = useState(false);
  const [restricted, setRestricted] = useState(false);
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
  const [panel, setPanel] = useState<Panel | null>(null);
  const [pending, setPending] = useState<PendingPreview | null>(null);
  const [live, setLive] = useState<readonly LiveRun[]>([]);
  const [status, setStatus] = useState<string | null>(null);
  const [taskError, setError] = useState<string | null>(null);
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
  const follow = useRef(new Map<string, number>());
  const generation = useRef(0);
  const launchId = useRef<string | undefined>(undefined);
  const onboardingEntryId = useRef<string | undefined>(undefined);
  const firstChapterAppliedRef = useRef(false);
  const firstChapterPendingFocusRef = useRef(false);
  const candidate = topic === null || version === null ? null : resolveCandidate(topic, version);
  const adoptedChapter = candidate === null ? undefined :
    topic?.adoptions.findLast((record) => sameCandidate(record.candidate, candidate.ref))?.chapterId;
  const officialChapter = candidate?.target.kind === "chapter" ? candidate.target.chapterId : adoptedChapter;
  const compareOptions = candidate === null || topic === null ? [] : topic.candidates.filter((item) => sameDestination(item.target, candidate.target));
  const inTopic = live.filter((run) => run.topicId === topic?.id);
  const stream = inTopic.at(-1);
  const latestRun = topic?.runs.at(-1);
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
  const selectedVersion = selectedProfile && profileStates?.[selectedProfile.id]?.stateVersion;
  const currentChoice = useRef({ id: selectedProfile?.id, version: selectedVersion });
  useLayoutEffect(() => {
    currentChoice.current = { id: selectedProfile?.id, version: selectedVersion };
    const lost = !!profileChoice && !selectedProfile;
    const stale = pending !== null && (pending.task.profileId !== (selectedProfile?.id ?? "preview") ||
      pending.task.profileVersion !== selectedVersion);
    if (!lost && !stale && !profilesCorrupt) return;
    if (lost) setProfileChoice("");
    if (pending) {
      setPending(null);
      setPanel((open) => open === "materials" ? null : open);
    }
    setError(profilesCorrupt ? null :
      lost ? "档案" + profileHint(profileChoice) + "。输入已保留，请重新选择。" :
      "档案已变化，原确认已失效。请重新预览取材。");
  }, [profileChoice, profilesCorrupt, selectedProfile, selectedVersion, pending]);
  const volume = listing.book.volumes.find((item) => item.id === volumeId);
  const preceding = volume === undefined ? undefined : listing.chapters.findLast((item) => item.volumeIndex <= volume.index);
  const nextTitle = `第${listing.chapters.filter((item) => item.volumeId === volumeId).length + 1}章`;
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
  const reading = !isNew && (readingTrials || view === "reading" && candidate !== null) && taskFocus === null && stream === undefined;
  const brief = topic && !continuing ? currentBrief(topic, destination, currentDecisions) : undefined;

  const onSourceChapter = companion !== null && chapter !== undefined && companion.snapshot.chapterId === chapterId;
  const side = onSourceChapter && !wide && !matrix && !edit && !compare &&
    (view !== "reading" || !candidate || candidate.replacement !== null && candidate.target.kind === "chapter" && candidate.target.span !== null);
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
  // 旧候选可以留在宽工作台供阅读。自由指令应按当下的正式稿取材。
  const companionTarget = side || taskFocus?.companion ? companion?.snapshot : undefined;
  const sidePrompt = side && !stream && view !== "stream" && taskFocus !== null && (isNew || taskFocus.intent !== "discuss" && !taskFocus.opinion);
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
  const previewMaterials = pending === null ? null :
    pending.data.materials.filter((item) => !pending.omitted.includes(item.key));
  const emptyPreview = pending !== null && !pending.task.continuation && pending.data.materials.length === 0
    ? describeEmptyPreview(pending.task, pending.data, pending.omitted.length, chapter !== undefined) : null;
  const referenceRead = useRef(0);
  useLayoutEffect(() => {
    const sync = () => { if (!session?.view.composing) onDockChange(visible && side ? companion.snapshot : null); };
    if (!session?.view.composing) { sync(); return; }
    const stop = session.subscribe(() => {
      if (!session.view.composing) { stop(); sync(); }
    });
    return stop;
  }, [visible, side, companion, onDockChange, session]);

  useLayoutEffect(() => {
    if (!pending || !companionTarget) return;
    const sync = () => {
      if (session?.view.composing || matchesSnapshot(session, companionTarget)) return;
      setPending(null);
      setPanel((open) => open === "materials" ? null : open);
      setError("正式稿已变化，预览已失效。请核对原文并更新本次选区或章节。");
    };
    sync();
    return session?.subscribe(sync);
  }, [pending, session, companionTarget]);

  useLayoutEffect(() => {
    if (!maintenanceEpoch) return;
    setPending(null);
    setPanel(null);
    referenceRead.current += 1;
    setPinned(undefined);
    if (pending || pinned) setStatus("卷章或伏笔已更新，请重新核对取材。");
  }, [maintenanceEpoch]);

  function setActive(next: StudioTopic | null) {
    topicRef.current = next;
    setTopic(next);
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

  function invalidate() {
    setPending(null);
    setError(null);
    setStatus(null);
  }

  function focusInput() {
    const owner = document.activeElement;
    requestAnimationFrame(() => {
      // 作者已转到前提、备注或正文时，迟一帧挂载的指令框不能夺走输入。
      if (document.activeElement === owner || document.activeElement === document.body) input.current?.focus({ preventScroll: true });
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
      matrixJumpCounter.current += 1;
      setMatrixJump(matrixJumpCounter.current);
      return;
    }
    if (decision.kind === "new-matrix-topic") {
      startNew("discuss", decision.resetInstruction);
      setMatrix(true);
      setScope(chapter === undefined ? "append" : "chapter");
      setExpanded(true);
      return;
    }
    if (decision.kind === "toggle-matrix") {
      invalidate();
      setPanel((open) => open === "materials" ? null : open);
      setMatrix(decision.nextMatrix);
      if (decision.ensureScope) {
        setScope((current) => current === "none" ? (chapter === undefined ? "append" : "chapter") : current);
        setExpanded(true);
      }
      focusInput();
      return;
    }
    switchEntrance("discuss");
    setMatrix(true);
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
      side,
    }));
  }

  function startNew(next: Entrance, reset = true) {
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
        side,
      }));
      return;
    }
    const preserveMatrixInstruction = Boolean(launchRequest.matrix) && launchRequest.instruction === "";
    startNew(launchRequest.revise ? "draft" : "discuss", !preserveMatrixInstruction);
    if (launchRequest.matrix) {
      setMatrix(true);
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

  // 首章实操仅在当前实例空书起步态把初始想法一次性灌入原生 draft 指令框，绝不覆写手改、退出时绝不清空。
  useEffect(() => {
    if (firstChapterIdea === undefined || firstChapterAppliedRef.current) return;
    firstChapterAppliedRef.current = true;
    if (listing.chapters.length !== 0 || topicRef.current !== null || continuing) return;
    setEntrance("draft");
    setScope("append");
    setInstruction((current) => (current.length === 0 ? firstChapterIdea : current), false);
    setStarterExampleApplied(false);
    if (visible) focusInput();
    else firstChapterPendingFocusRef.current = true;
  }, [firstChapterIdea]);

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
          if (event.event === "delta") return { ...run, preview: run.preview + event.text };
          if (event.draftOption !== undefined) {
            return { ...run, phase: event.phase, draftOption: event.draftOption, preview: "", lookups: 0 };
          }
          if (event.phase === "tool") return { ...run, phase: event.phase, preview: "", lookups: run.lookups + 1 };
          return { ...run, phase: event.phase };
        }));
        return;
      }
      const ticket = follow.current.get(event.runId);
      follow.current.delete(event.runId);
      void client.readTopic(event.topicId).then((fresh) => {
        if (!open) return;
        update(fresh);
        if (event.topicId !== topicRef.current?.id) return;
        const result = fresh.runs.find((run) => run.id === event.runId);
        if (result === undefined) throw new Error("运行已经结束，但主题中找不到对应记录。");
        if (ticket !== generation.current) {
          setStatus(event.result === null ? "原任务已结束，可在运行记录中查看。" : `新稿 ${candidateLabel(event.result, fresh.candidates)} 已留下，当前所读稿件未切换。`);
          return;
        }
        if (event.state !== "completed") {
          if (event.state === "failed") setInstruction((value) => value || result.task.instruction);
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
        setPending(null);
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
          setView(result.task.candidate === undefined ? "discussion" : "reading");
          setPanel("opinions");
        } else {
          setView("discussion");
          if (result.task.audition) setExpanded(false);
          setReference(activeReference(fresh));
        }
      }).catch(report).finally(() => {
        if (open) setLive((runs) => runs.filter((run) => run.runId !== event.runId));
      });
      void refresh().catch(report);
    });
    return () => { open = false; off(); };
  }, [client]);

  async function openTopic(id: string) {
    if (edit !== null) await saveEdit();
    setCompanion(null);
    const previous = topicRef.current?.id;
    const next = await client.readTopic(id);
    const latest = next.runs.at(-1);
    const last = next.candidates.at(-1);
    const target = latest?.task.target;
    const ticket = ++generation.current;
    if (latest?.state === "running") follow.current.set(latest.id, ticket);
    setActive(next);
    setContinuing(false);
    setExpanded(false);
    setVersion(last === undefined ? null : last.ref);
    setView(last !== undefined ? "reading" : latest !== undefined && latest.state !== "completed" ? "stream" : "discussion");
    setEntrance(last === undefined ? "discuss" : "draft");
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
    setPending(null);
    setHistoryOpen(false);
    setPanel(null);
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

  function closeCompanion() {
    referenceRead.current += 1;
    refocus.current = true;
    onClose();
  }

  function captureFact(extract: boolean) {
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

  function taskInstruction(intent: StudioIntent): string {
    if (instruction.trim().length > 0) return instruction;
    if (continuing) return "继续";
    if (taskFocus?.opinion !== undefined) return "只对照这条审稿意见，修改指定范围的文字。";
    if (intent === "revise" && polish !== undefined) return `对指定选区进行${polishLabels[polish]}。`;
    if (intent === "review") return taskFocus?.reviewMode === "continuity" ? "核对连续性，引用可查证的前文原句。" : "请以读者的角度指出具体的阅读问题。";
    if (taskFocus?.parents?.length === 1) return "在相同目标与创作要求下另写一版，提供不同的叙事选择。";
    if (intent === "draft" && (brief || currentDecisions.length > 0)) return "按本次已选的方向与场景顺序写成完整章节。";
    throw new Error("请先写下这次想说的话。");
  }

  function submit(showOnly: boolean, withDraft = allowDraft, mode?: "audition" | "write") {
    if (companion && !companionTarget) setCompanion(null);
    const audition = mode === "audition";
    const requested = audition ? "discuss" : mode === "write" ? "draft" : intent;
    if (pending !== null && pending.task.intent === requested && !!pending.task.audition === audition && (pending.task.allowDraft === true) === withDraft) { setPanel("materials"); return; }
    const requestScope = (withDraft || audition) && scope === "none" ? "append" : scope;
    if (audition) setScope(requestScope);
    if (withDraft) { setAllowDraft(true); setScope(requestScope); }
    setPending(null);
    work(async () => {
      if (selectedProfile === undefined && !showOnly) {
        if (configured.length > 0) throw new Error("上次选择的档案已不可用，请明确选择另一个模型档案。");
        await onConfigure();
        if (!profilesCorrupt) setStatus("指令已保留。选好模型档案后，再点发送。");
        return;
      }
      checkCompanion();
      const text = audition && !instruction.trim() ? "按当前选择试写同一场面。" : taskInstruction(requested);
      const target = await getTarget(requestScope);
      if (target === null && requested !== "discuss") throw new Error("请先选定写作目标。");
      if (withDraft && (target === null || optionReply === undefined)) throw new Error("请为起草选定走向的原答复与章节目标。");
      const selection = taskFocus?.span;
      const scene = candidateAction === undefined ? sceneChoice() : { ...candidateAction.scene,
        ...(polish === "style" && styleId !== "" ? { styleId } : {}) };
      const task: StudioTaskInput = {
        expectedRevision: topic === null ? 0 : topic.revision,
        intent: requested, instruction: text, target, profileId: selectedProfile?.id ?? "preview",
        ...(selectedVersion === undefined ? {} : { profileVersion: selectedVersion }),
        ...(audition ? { audition: true } : {}),
        ...(continuing ? { continuation: true } : {}),
        decisions: continuing || topic === null || requested === "review" && candidateAction === undefined ? [] : taskDecisions(topic, target),
        ...(useCurrent && changedDirection ? { useCurrent: true } : {}),
        ...(intent === "revise" && polish !== undefined ? { polish } : {}),
        ...(restricted ? { restricted: true } : {}),
        ...(matrix && requested === "discuss" ? { matrix: true } : {}),
        ...(!continuing && requested === "draft" && taskFocus === null && reply !== undefined && (reply.target === null || target !== null && sameDestination(reply.target, target)) ? { contextId: reply.id } : {}),
        ...(taskFocus?.candidate === undefined ? {} : { candidate: taskFocus.candidate.ref }),
        ...(taskFocus?.parents === undefined ? {} : { parents: taskFocus.parents.map((parent) => parent.ref) }),
        ...(selection === undefined ? {} : { span: selection }),
        ...(taskFocus?.opinion === undefined ? {} : { opinionId: taskFocus.opinion.id }),
        ...(taskFocus?.reviewMode === undefined ? {} : { reviewMode: taskFocus.reviewMode }),
        ...(requested === "discuss" && reply !== undefined ? {
          messageId: reply.id, allowDraft: withDraft,
          ...(optionReply !== undefined && optionReply.id !== reply.id ? { optionMessageId: optionReply.id } : {}),
        } : {}),
        ...(canUseLenses && lensChoice !== undefined ? { lenses: lensChoice } : {}),
        ...(sources.length === 0 || requested === "review" ? {} : { sources }),
        scene,
      };
      const data = await client.preview(topic === null ? null : topic.id, task);
      if (showOnly || data.blocked || data.materials.length > 0 || (data.lenses !== undefined && data.lenses.length > 0)) {
        setPending({ task, data, omitted: [] });
        setPanel("materials");
        return;
      }
      await send(task, data, []);
    });
  }

  async function send(task: StudioTaskInput, preview: StudioPreview, omitted: readonly string[]) {
    checkCompanion();
    if (preview.blocked) throw new Error("这次取材需要先核对，请调整后再发送。");
    const verifyProfile = () => {
      if (currentChoice.current.id !== task.profileId || currentChoice.current.version !== task.profileVersion) {
        setPending(null);
        throw new Error("模型档案已变更，请重新预览。");
      }
    };
    verifyProfile();
    let current = topicRef.current;
    if (current === null) {
      current = await client.editTopic({ kind: "create", title: Array.from(task.instruction.trim().split("\n")[0]!).slice(0, 60).join("") });
      setActive(current);
    } else if (current.revision !== task.expectedRevision) {
      setPending(null);
      throw new Error("主题已有新内容，请核对版本后重新预览。");
    }
    const materials = preview.materials.filter((item) => !omitted.includes(item.key));
    const approved: StudioTaskInput = { ...task, expectedRevision: current.revision, omitted,
      reviewedMaterials: materials.map((item) => item.key) };
    checkCompanion();
    verifyProfile();
    const { runId } = await client.run(current.id, approved);
    const ticket = ++generation.current;
    follow.current.set(runId, ticket);
    const quotes = task.continuation ? handoffQuotes(materials) : [];
    const start = task.pickup ? quotes.find((item) => item.key === task.pickup) : quotes[0];
    setLive((runs) => [...runs, { topicId: current.id, runId, task, phase: "grounding", preview: "", stopping: false,
      startedAt: Date.now(), lookups: 0, handoff: start?.source }]);
    if (candidate === null || view === "discussion") setView("stream");
    setLensChoice(undefined);
    setAllowDraft(false);
    setSources([]);
    setPending(null);
    setPanel(null);
    setInstruction((value) => value === instruction ? "" : value);
    const fresh = await client.readTopic(current.id);
    update(fresh);
    setTopics(await client.listTopics());
  }

  function toggleMaterial(from: PendingPreview, key: string) {
    const omitted = from.omitted.includes(key) ? from.omitted.filter((value) => value !== key) : [...from.omitted, key];
    const removed = [...from.data.materials, ...(from.removed ?? [])].filter((item) => omitted.includes(item.key));
    const task = from.task.pickup === key ? { ...from.task, pickup: undefined } : from.task;
    refreshMaterials(from, task, omitted, removed);
  }

  function refreshMaterials(from: PendingPreview, task: StudioTaskInput, omitted = from.omitted, removed = from.removed) {
    work(async () => {
      const data = await client.preview(topic?.id ?? null, { ...task, omitted });
      setPending((current) => current === from ? { task, data, omitted, removed } : current);
    });
  }

  function updatePreviewLenses(lenses: readonly CreativeLens[], from: PendingPreview) {
    const task = { ...from.task, lenses };
    const omitted = from.omitted;
    setLensChoice(lenses);
    setPending(null);
    work(async () => {
      const data = await client.preview(topic?.id ?? null, { ...task, omitted });
      setPending({ task, data, omitted, removed: from.removed });
    });
  }

  function chooseSegment(span: ExactSpan) {
    if (pending === null || pending.task.target?.kind !== "chapter") throw new Error("没有可分段的正式原文。");
    const target = { ...pending.task.target, span };
    const task: StudioTaskInput = { ...pending.task, target, intent: pending.task.intent === "draft" ? "revise" : pending.task.intent };
    work(async () => {
      const data = await client.preview(topic === null ? null : topic.id, task);
      setTaskFocus({ ...taskFocus, intent: task.intent, target });
      if (companion) setCompanion({ ...companion, snapshot: target });
      setScope("selection");
      setPending({ task, data, omitted: [] });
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
        setPending(null);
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
    setCompanion(null);
    setVersion(item.ref);
    if (!keepCompare) setCompare(null);
    setView("reading");
    setMatrixJump(0);
    setTaskFocus(null);
    setJump(null);
    setPending(null);
    setPanel(null);
    setError(null);
    setStatus(null);
  }

  function showComparison(item: StudioCandidate) {
    generation.current += 1;
    setExpanded(false);
    if (compare !== null) { setCompare(null); return; }
    const other = compareOptions.findLast((option) => !sameCandidate(option.ref, item.ref));
    if (other === undefined) throw new Error("该目标还没有另一份稿件。");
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

  function toggleDecision(item: StudioDecision) {
    if (topic === null) return;
    const decisions = topic.selectedDecisions.some((ref) => sameDecision(ref, item.ref)) ?
      topic.selectedDecisions.filter((ref) => !sameDecision(ref, item.ref)) :
      [...topic.selectedDecisions.filter((ref) => ref.topicId !== item.ref.topicId || ref.id !== item.ref.id), item.ref];
    work(async () => {
      update(await client.editTopic({ kind: "selectDecisions", topicId: topic.id, expectedRevision: topic.revision, decisions }));
      setPending(null);
    });
  }

  function locateOpinion(opinion: StudioOpinion, revise: boolean) {
    if (topic === null) return;
    if (opinion.candidate === null) {
      if (opinion.target?.kind !== "chapter") throw new Error("这条意见没有对应的正式章节。");
      const source = { ...opinion.target, span: opinion.span };
      if (revise) {
        changeTask({ intent: "revise", opinion, target: source, ...(companion && { companion: true as const }) });
        if (companion) setCompanion({ action: "revise", snapshot: source });
      }
      else onOpenSource(sourceOf(source));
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
      setPending(null);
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
      setPending(null);
      setStatus(text === "" ? "本机备注已清空。" : "备注已保存在本机。");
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
      setPending(null);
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

  function launcher() {
    return <div className="zstudio-launcher" data-testid="studio-launcher">
      {!chapter && <span className="zstudio-kicker">沉浸写作</span>}
      {chapter && <button type="button" className="btn zstudio-advance" data-testid="studio-next" disabled={busy}
        title="以正式稿为准，可先看接续依据" onClick={startNext}>写下一章 <InkIcon name="right" size={14} /></button>}
      <button type="button" className={chapter ? "btn btn-ghost" : "btn btn-primary"} data-testid="studio-open-draft" onClick={() => resumeOrStart("draft")}><InkIcon name="edit" />写成整章</button>
      <button type="button" className="btn btn-ghost" data-testid="studio-open-discuss" onClick={() => resumeOrStart("discuss")}><InkIcon name="chat" />聊一个主题</button>
      {chapter && <button className="zstudio-link companion-launch" type="button" data-testid="companion-open" disabled={busy}
        onClick={() => beginCompanion("discuss")}><InkIcon name="quill" />伴写</button>}
      {chapter && referenceButton()}
      {(companion || topic !== null || instruction !== "" || fact !== null || pending !== null) && <button type="button" className="zstudio-link zstudio-resume-pill" data-testid="studio-resume" onClick={onShow}>{side ? "回到伴写" : "回工作台"}</button>}
      {adopted !== null && adopted.chapterId === chapterId && <span className="zstudio-success zstudio-adopted-pill" data-testid="studio-adopted"
        data-chapter-id={adopted.chapterId} title={adopted.title} role="status"><InkIcon name="check" size={14} />已采纳 {adopted.label} · {adopted.title}</span>}
      <button type="button" className="zstudio-link zstudio-launch-history" data-testid="studio-topics" onClick={() => { onShow(); setHistoryOpen(true); }}><InkIcon name="history" />主题记录</button>
      {error !== null && <button className="zstudio-link zstudio-error" type="button" onClick={onShow}>{error}</button>}
    </div>;
  }

  function selectionBar() {
    if (chapter === undefined) return null;
    // 保留原位高度与按钮禁用契约，无选区时仅展示静默提示，避免正文首行跳动。
    return <div className="zstudio-selection" role="group" aria-label="选区操作" data-active={hasSelection}
      onMouseDown={(event) => { if (hasSelection) event.preventDefault(); }}>
      <span className="zstudio-selection-hint" aria-hidden={hasSelection}>圈选正文后可精修、讨论、审稿或记伏笔</span>
      <span className="zstudio-selection-badge" aria-hidden={!hasSelection}><InkIcon name="select" size={14} />已选正文</span>
      <div className="zstudio-selection-actions">
        <button type="button" className="zstudio-link" data-testid="studio-polish-formal" disabled={busy || !hasSelection}
          onClick={() => beginCompanion("revise")}>精修选区</button>
        <button type="button" className="zstudio-link" data-testid="studio-discuss-quote" disabled={busy || !hasSelection} onClick={() => beginCompanion("discuss")}>从选区开主题</button>
        <button type="button" className="zstudio-link" data-testid="studio-check-passage" disabled={busy || !hasSelection} onClick={() => beginCompanion("review")}>审稿</button>
        <button type="button" className="zstudio-link" data-testid="thread-plant" disabled={busy || !hasSelection} onClick={onPlant}>埋伏笔</button>
        <button type="button" className="zstudio-link" data-testid="studio-record-fact" disabled={busy || !hasSelection} onClick={() => captureFact(false)}>记为事实</button>
        <button type="button" className="zstudio-link" data-testid="studio-extract-fact" disabled={busy || !hasSelection} onClick={() => captureFact(true)}>提取事实</button>
      </div>
    </div>;
  }

  const runBar = live.length === 0 ? null : <div className="zstudio-runs" aria-label="正在运行的任务">
    {live.map((run) => <div className="zstudio-inline" key={run.runId} data-testid="studio-running" data-run-id={run.runId}>
      <button className="zstudio-link" type="button" data-testid="studio-show-run" onClick={() => {
        if (run.topicId === topic?.id) { setView("stream"); onShow(); } else work(async () => openTopic(run.topicId));
      }}>{run.draftOption ? `第 ${run.draftOption} 个方向 · 起草` : run.task.allowDraft ? "讨论并起草" :
        run.task.audition ? "试两种写法" : intents[run.task.intent]} · {targetLabel(run.task.target)}</button>
      <RunProgress run={run} />
      <button className="btn btn-ghost" type="button" data-testid="studio-stop" disabled={run.stopping} onClick={() => cancel(run)}><InkIcon name="stop" size={14} />{run.stopping ? "停止中…" : "停止"}</button>
    </div>)}
  </div>;

  const notices = pending?.data.notices.map((note) => <p className="zstudio-notice" key={note}>{note}</p>);
  const previewChapterCounts = pending?.task.target?.kind === "chapter" && pending.task.target.span === null
    ? countCompanionMaterials(pending.task.target, previewMaterials) : null;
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
    {pending.data.decisions !== undefined && pending.data.decisions.length > 0 && <p data-testid="studio-preview-versions">
      {useCurrent ? "已改用当前决定" : candidateAction !== undefined ? "沿用原稿决定" : "所选决定"} · {pending.data.decisions.map((ref) => `v${ref.version}`).join("、")}
    </p>}
    {pending.data.lenses !== undefined && <StudioPreviewLenses lenses={pending.data.lenses} busy={busy} onChange={(next) => updatePreviewLenses(next, pending)} />}
    {pending.data.blocked && <div role="alert" data-testid="studio-blocked" className="zstudio-blocked">
      <strong>已在本机拦下，尚未发送</strong>
      <p>{pending.data.segments?.length ? "请缩小到一个范围再预览。" :
        pending.data.notices.at(-1) ?? "请核对指令和取材范围。"}</p>
      <div className="zstudio-inline">
        <button type="button" className="btn" onClick={() => { setPanel(null); focusInput(); }}>修改指令</button>
        {topic && <button type="button" className="zstudio-link" data-testid="studio-check-conditions" onClick={() => togglePanel("directions")}>核对前提与方向</button>}
      </div>
    </div>}
    {pending.data.notices.length < 2 ? pending.data.blocked && !pending.data.segments?.length ? null : notices :
      <details className="zstudio-notice-group">
        <summary data-testid="studio-show-notices">有 {pending.data.notices.length} 条取材提示，展开核对</summary>
        {notices}
      </details>}
    {pending.data.segments?.map((span) => <button className="zstudio-segment" type="button" key={span.from} data-testid="studio-segment" disabled={busy}
      onClick={() => chooseSegment(span)}><span>选这一段</span>{span.quote}</button>)}
    {pending.task.continuation ? <Handoff materials={[...pending.data.materials, ...(pending.removed ?? [])]} omitted={pending.omitted}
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
      <MaterialList materials={[...pending.data.materials, ...(pending.removed ?? [])]} omitted={pending.omitted}
        onSource={onOpenSource} onOmit={(key) => { if (!busy) toggleMaterial(pending, key); }} />
    </>}
    <div className="zstudio-confirm"><button className="btn btn-primary" type="button" data-testid="studio-confirm-send" disabled={pending.data.blocked || busy || selectedProfile === undefined}
      onClick={() => work(() => send(pending.task, pending.data, pending.omitted))}>
        {pending.data.blocked ? "请先调整取材" : firstGuideActive && !selectedProfile
          ? configured.length ? "请先选择模型档案" : "请先配置模型档案"
          : "确认以上材料并发送"}
      </button></div>
  </>;

  const rightPanel = panel === null ? null : <aside className="zstudio-panel" data-testid="studio-panel">
    <header className="zstudio-section-head">
      <h2>{{ passages: "定位返修范围", materials: "本次参考", settings: "取材设置", history: "运行记录", opinions: "审稿意见", directions: "作者前提与方向", official: "正式稿对照", reference: "分屏参考" }[panel]}</h2>
      <button className="zstudio-link" type="button" aria-label="收起侧栏" title="Esc 收起" data-testid="studio-hide-panel"
        onClick={() => panel === "reference" ? returnToDraft() : setPanel(null)}>{panel === "reference" ? "回到当前稿" : "收起"}</button>
    </header>
    <div className="zstudio-panel-scroll">
      {panel === "passages" && candidate && <PassagePicker key={candidateKey(candidate.ref)} candidate={candidate} onPick={(span) => {
        changeTask({ intent: "revise", candidate, target: candidate.target, span });
        setJump({ ref: candidate.ref, span });
      }} />}
      {panel === "materials" && <div data-testid="studio-material-preview">{pending === null ? <p>请在指令框旁点「预览取材」。</p> : preview}</div>}
      {panel === "official" && official !== null && <article className="zstudio-official"><h3>{official.title}</h3><p>{official.text}</p></article>}
      {panel === "reference" && pinned !== undefined && <article className="zstudio-official">
        <select aria-label="本机参考章" data-testid="studio-pin-chapter" value={pinned.id} onChange={(e) => pinChapter(e.target.value)}>
          {listing.chapters.map((row) => <option value={row.id} key={row.id}>{row.title}</option>)}
        </select><p data-testid="studio-pinned-text">{pinned.body}</p>
      </article>}
      {panel === "settings" && <div className="zstudio-settings" onChangeCapture={invalidate}>
        <label className="zstudio-decision"><input type="checkbox" data-testid="studio-restricted" checked={restricted}
          onChange={(event) => setRestricted(event.target.checked)} />仅带可见线索，幕后计划留在本机</label>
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
          setPending(null);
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
    taskFocus?.reviewMode === "facts" ? "提取事实提议" : intent === "discuss" && allowDraft ? "讨论并按指令起草" :
    intent === "draft" && scope === "cursor" ? "从光标续写" : intent === "draft" && scope === "chapter" ? "重写本章" :
    intent === "discuss" && topic !== null ? "继续讨论" : intents[intent];

  const checking = pending !== null && panel === "materials" && selectedProfile !== undefined;
  const composer = <form className="zstudio-composer" data-testid="studio-composer" onChangeCapture={invalidate}
    onSubmit={(event) => { event.preventDefault(); if (!busy && !stream && !edit) submit(false); }}>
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
          checked={allowDraft} onChange={(event) => { setAllowDraft(event.target.checked); if (scope === "none" && event.target.checked) setScope("append"); }} />允许按指令起草</label>}
      </> : <>
        <strong>{taskLabel}</strong><span className="zstudio-muted" data-testid="studio-target-label">{targetName}
          {candidateAction !== undefined && topic !== null && ` · 稿版 ${candidateLabel(candidateAction.ref, topic.candidates)}`}</span>
        {taskFocus.intent === "review" && taskFocus.reviewMode !== "facts" && <select aria-label="审稿方式" data-testid="studio-review-mode" value={taskFocus.reviewMode}
          onChange={(event) => setTaskFocus({ ...taskFocus, reviewMode: event.target.value as ReviewMode })}><option value="blind">盲读</option><option value="continuity">连续性审校</option></select>}
        {focusedSpan != null && <span className="zstudio-picked" data-testid="studio-selected-span" title={focusedSpan.quote}>{focusedSpan.quote}</span>}
        {taskFocus.opinion !== undefined && <span className="zstudio-picked" title={taskFocus.opinion.text}>按意见 · {taskFocus.opinion.text}</span>}
        {!side && <button type="button" className="zstudio-link" data-testid="studio-unfocus" onClick={() => changeTask(null)}>取消本次操作</button>}
      </>}
      {changedDirection && <label className="zstudio-check"><input type="checkbox" data-testid="studio-use-current" checked={useCurrent}
        onChange={(event) => setUseCurrent(event.target.checked)} />改用当前决定{currentDecisions.map((ref) => ` v${ref.version}`).join("、")}</label>}
      {intent === "revise" && !sidePrompt && <select aria-label="精修选区" data-testid="studio-polish" value={polish === undefined ? "" : polish}
        onChange={(event) => {
          const value = event.target.value;
          setPolish(value === "" ? undefined : value as Polish);
          if (value === "style") setPanel("settings");
        }}><option value="">自由返修</option>{Object.entries(polishLabels).map(([key, name]) => <option key={key} value={key}>{name}</option>)}</select>}
      {topic === null && !continuing && intent !== "review" && <button className="zstudio-link zstudio-local-trigger" type="button" data-testid="studio-note"
        onClick={() => togglePanel("directions")}>只留本机</button>}
      {topic && !continuing && intent !== "review" && <button className="zstudio-link zstudio-picked" type="button" data-testid="studio-brief" onClick={() => togglePanel("directions")}>
        本章约定{brief ? ` v${brief.version} · ${brief.change || brief.cost || brief.visible || brief.preference || brief.keep || (brief.sample ? "已选写法" : "查看")}` :
          currentDecisions.length ? ` · ${topic.decisions.find((item) => sameDecision(item.ref, currentDecisions[0]!))?.option.title ?? "已选方向"}` : " · 本机备注"}</button>}
      {topic && !continuing && !matrix && !taskFocus && (scope === "append" || scope === "chapter" || scope === "none") &&
        <button type="button" className="zstudio-link" data-testid="studio-audition" disabled={busy || !!stream} onClick={() => submit(false, false, "audition")}>试两种写法</button>}
      {continuing && <button type="button" className="zstudio-link" data-testid="studio-handoff" disabled={busy} onClick={() => submit(true)}>接续依据</button>}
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
    <textarea aria-label="创作指令" data-testid="studio-instruction" className="zstudio-instruction" ref={input} value={instruction}
      rows={side ? isNew ? 4 : 2 : isNew ? 5 : 2} maxLength={24_000} onChange={(event) => setInstruction(event.target.value)}
      onKeyDown={(event) => {
        if (event.key === "Enter" && (event.metaKey || event.ctrlKey) && !event.nativeEvent.isComposing && !event.repeat && !busy && !stream && !edit) {
          event.preventDefault();
          submit(false);
        }
      }} placeholder={continuing ? "只说「继续」，或告诉我从哪一句接下去…" : intent === "discuss" ? "想聊哪个人物、悬念或剧情走向？" : intent === "revise" ? polish ? "补充要求，或直接按「" + polishLabels[polish] + "」精修…" : "写一句反馈，或选一种精修方式…" : intent === "review" ? "想重点核对什么？（可留空）" : taskFocus?.parents?.length === 2 ? "分别保留 A、B 的哪些部分？" : "几句话写下人物、要发生的事和希望停住的地方…"} />
    <div className="zstudio-composer-foot">
      <div className="zstudio-inline">
        <span className="zstudio-muted">指令和取材发给</span>
        <select aria-label="模型档案" data-testid="studio-profile" data-first-highlight={firstStage?.highlight === "profile" ? "true" : undefined} value={selectedProfile === undefined ? "" : selectedProfile.id}
          disabled={busy || configured.length === 0} onChange={(event) => setProfileChoice(event.target.value)}>
          {selectedProfile === undefined && <option value="">请选择模型档案</option>}
          {profiles.map((item) => <option key={item.id} value={item.id} disabled={!item.configured}>{item.displayName}{item.configured ? "" : " · " + profileHint(item.id)}</option>)}
        </select>
        <button type="button" className="zstudio-link" data-testid="studio-settings" aria-expanded={panel === "settings"} onClick={() => togglePanel("settings")}><InkIcon name="tune" size={14} /> 取材设置</button>
        <button type="button" className="zstudio-link" data-testid="studio-preview" data-first-highlight={highlightPreview ? "true" : undefined} aria-expanded={panel === "materials"} disabled={busy} onClick={() => pending === null ? submit(true) : togglePanel("materials")}>{panel === "materials" && pending ? "收起预览" : "预览取材"}</button>
      </div>
      <div className="zstudio-inline zstudio-send-actions">
        {hasDraftChoice && !allowDraft && !checking && <button className="btn btn-ghost zstudio-discuss-draft" type="button" data-testid="studio-discuss-draft"
          disabled={busy || edit !== null} onClick={() => submit(false, true)}>
          讨论并起草{scope === "none" && volume !== undefined ? ` · ${volumeEnd(volume.title)}` : ""}
        </button>}
        {checking ? <button type="button" className="btn btn-ghost" data-testid="studio-return-input"
          onClick={() => { setPanel(null); focusInput(); }}><InkIcon name="edit" />修改指令</button> :
          <button className="btn btn-primary zstudio-submit" type="submit" data-testid="studio-submit" aria-keyshortcuts="Meta+Enter Control+Enter"
            title="⌘ Enter 或 Ctrl Enter" disabled={busy || edit !== null || !!stream}>
            {selectedProfile === undefined ? configured.length > 0 ? "请选择档案" : "配置模型档案" : pending !== null ? "查看待确认的取材" :
              `${taskLabel}${scope === "none" && taskFocus === null ? "" : ` · ${targetName}`}`}
            <InkIcon name={pending || !selectedProfile ? "right" : "send"} />
          </button>}
      </div>
    </div>
  </form>;

  return <>
    {!visible && <>{launcher()}{runBar}{selectionBar()}
      {panel === "reference" && chapter !== undefined && <div className="zstudio zstudio-split">{rightPanel}</div>}
    </>}
    <section ref={desk} className="zstudio" aria-label="智能创作工作台" data-testid="studio-desk" data-side={side} hidden={!visible}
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
          closeCompanion();
        }
      }}>
      {side && companion ? <CompanionHeader task={companion} session={session} busy={busy || !!stream} reading={!!candidate || !!stream}
        hasSelection={hasSelection} previewMaterials={previewMaterials} previewBlocked={pending?.data.blocked} onRetake={() => beginCompanion(companion.action, false)}
        onChoose={(action) => {
          if (panel === "reference") setPanel(null);
          if (companion.action !== action || candidate || !taskFocus) preparePassage(action, companion.snapshot, false);
        }}
        onExpand={() => setWide(true)} onClose={closeCompanion} reference={panel === "reference"}
        onReference={() => {
          if (panel === "reference") { returnToDraft(); return; }
          const index = listing.chapters.findIndex((row) => row.id === chapterId);
          pinChapter(pinned?.id ?? listing.chapters[Math.max(0, index - 1)]!.id);
        }} /> : <header className="zstudio-bar">
        <div className="zstudio-inline">
          <button className="btn btn-ghost zstudio-bar-topics" type="button" data-testid={visible ? "studio-topics" : undefined} aria-expanded={historyOpen}
            onClick={() => { setHistoryOpen(!historyOpen); setPanel(null); }}><InkIcon name="history" />主题记录</button>
          <div className="zstudio-mode-tabs" role="group" aria-label="创作模式">
            <button className="btn btn-ghost" type="button" data-testid={visible ? "studio-open-discuss" : undefined}
              aria-pressed={entrance === "discuss"} disabled={busy} onClick={() => switchEntrance("discuss")}><InkIcon name="chat" />聊一个主题</button>
            <button className="btn btn-ghost" type="button" data-testid={visible ? "studio-open-draft" : undefined}
              aria-pressed={entrance === "draft"} disabled={busy} onClick={() => switchEntrance("draft")}><InkIcon name="edit" />写成整章</button>
          </div>
          {(!isEmptyWelcome || matrix) && <button className="zstudio-link" type="button" data-testid="studio-plan" aria-pressed={matrix} disabled={busy}
            onClick={openMatrix}><InkIcon name="grid" size={14} /> 大纲矩阵</button>}
          {visible && referenceButton()}
        </div>
        <div className="zstudio-inline">
          {topic !== null && <>
            <button className="zstudio-link" type="button" data-testid="studio-decisions" aria-expanded={panel === "directions"} onClick={() => togglePanel("directions")}>方向</button>
            {topic.runs.some((run) => run.task.intent === "review") && <button className="zstudio-link" type="button" data-testid="studio-opinions" aria-expanded={panel === "opinions"} onClick={() => togglePanel("opinions")}>意见</button>}
            <button className="zstudio-link" type="button" data-testid="studio-history" aria-expanded={panel === "history"} onClick={() => togglePanel("history")}>运行记录</button>
            {officialChapter !== undefined && <button className="zstudio-link" type="button" data-testid="studio-compare-official" onClick={inspectOfficial}>对照正式稿</button>}
          </>}
          {onSourceChapter && wide && !edit && !compare && <button className="zstudio-link" type="button" data-testid="companion-collapse"
            onClick={() => setWide(false)}><InkIcon name="compare" size={14} />回到伴写</button>}
          <button className="btn btn-ghost zstudio-bar-close" type="button" data-testid="studio-close" onClick={() => edit === null ? onClose() : onCandidate(onClose)}><InkIcon name="back" />回到书稿</button>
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
              setFact(null); setStatus("事实已由作者确认并保存。"); setPending(null); onFactSaved();
            }} /> : <>
            {side && candidate && view === "reading" ?
              <Replacement candidate={candidate} busy={busy} onAdopt={adopt} onClose={closeCompanion} onEdit={() => {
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
                      }}><InkIcon name={polish === key ? "check" : key === "dialogue" ? "chat" : key === "senses" ? "focus" :
                        key === "plain" ? "edit" : "quill"} size={15} />{polishLabels[key]}</button>)}
                  </div> :
                  <p>{intent === "review" ? "盲读只看文字，连续性审校会核对可用前文。" :
                    "聊聊人物动机、情节走向，或先查一查前文。"}</p>}
              </div> : isNew ? <div className="zstudio-intro">
              {isEmptyWelcome && <Landscape />}
              <span className="zstudio-kicker">{isEmptyWelcome ? listing.book.title : `${listing.book.title} / ${targetName}`}</span>
              <h1>{continuing ? "接着上一章写" : matrix ? taskLabel : intent === "discuss" ? "聊一个主题" :
                intent === "draft" && scope === "append" && !preceding ? "从第一章开始" : taskLabel}</h1>
              {continuing && preceding ? <p>从《{preceding.title}》的正式稿接起，可先看接续依据。</p> :
                intent === "draft" && scope === "append" ? <p>{isEmptyWelcome ? "写下几句想法生成初稿，或直接自己动笔。采纳后才写入书中。" : "写下几句想法，先读一版完整章稿。采纳后才写入书中。"}</p> :
                intent === "discuss" && <p>{matrix ? "说说想交织的几条线，再把场景安排到章节里。" : "从一个人物、一场冲突或一个还没想好的结局聊起。"}</p>}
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
              <StudioManuscript candidate={candidate} versions={topic.candidates} compare={compare} compareOptions={compareOptions}
                materials={topic.runs.find((run) => run.id === candidate.runId)?.materials ?? []}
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
                onReview={() => onCandidate(reviewCandidate)} onRevise={() => onCandidate(prepareRevision)} onAdopt={adopt} onReadChapter={onReadChapter} />
              : topic !== null && view !== "stream" ? <StudioDiscussion onPick={saveBrief} brief={brief} key={topic.id} topic={topic} reference={reference} matrixJump={matrixJump} busy={busy}
                destination={destination} decisions={currentDecisions}
                onRead={(item) => { pick(item); setEntrance("draft"); setExpanded(false); }}
                onReference={(message) => { setReference(message.id); setExpanded(true); setAllowDraft(false); setEntrance("discuss"); invalidate(); focusInput(); }}
                target={scope === "none" && volume !== undefined ? volumeEnd(volume.title) : targetName}
                onDirection={chooseDirection} onWrite={() => switchEntrance("draft")} onWriteSample={() => submit(true, false, "write")} /> :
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
            {reading && !side && <div className="zstudio-inline zstudio-reading-bar">
              <button type="button" data-testid="studio-expand" aria-expanded={expanded} className="zstudio-link" onClick={() => {
                setExpanded(!expanded);
                if (!expanded) focusInput();
              }}><InkIcon name={expanded ? "down" : "edit"} size={14} /> {expanded ? "收起指令" : "写指令"}</button>
              {!expanded && <small>{readingTrials ? "选好写法或填写反馈，再起草整章" : "选中原文或点「返修选区」定位"}</small>}
            </div>}
            {(!stream || view !== "stream") && (!reading || expanded) && !(side && candidate && view === "reading") && composer}
          </>}
        </div>
        {(visible || panel !== "reference") && rightPanel}
      </div>
    </section>
  </>;
}
