import { useEffect, useMemo, useRef, useState } from "react";
import type { BookWorkspaceListing, WorkspacePortClient } from "@zhibi/book/client";
import { analyzeNarrativeRetention } from "../shared/prose-quality.js";
import type { ModelProfileStatus } from "../shared/shell-contract.js";
import {
  countWebNovelWords,
  getWebNovelChannelPreset,
  resolveDirectorProfileIds,
  WEB_NOVEL_CHANNEL_PRESETS,
  type ChapterBeatPlan,
  type DirectorDraftProgress,
  type DirectorDraftResult,
  type DirectorModelRouting,
  type DirectorRefineMode,
  type HitNovelDna,
  type SceneBeatItem,
  type SceneBeatPhase,
  type StoryDirectorBlueprint,
  type TitleSynopsisCandidate,
  type WebNovelChannel,
} from "../shared/studio-contract.js";
import { errorMessage } from "./chapter-session.js";
import { entityKindLabel } from "./EntityPanel.js";
import { InkIcon } from "./InkIcon.js";
import type { StudioClient } from "./studio-client.js";
import "./director-workbench.css";

export type DirectorMemoryStatus =
  | { readonly state: "idle" }
  | { readonly state: "syncing"; readonly chapterId: string }
  | { readonly state: "synced"; readonly chapterId: string; readonly syncedCount: number; readonly oneLiner?: string }
  | { readonly state: "error"; readonly chapterId: string; readonly message: string };

export interface DirectorActiveChapter {
  readonly id: string;
  readonly order: number;
  readonly title: string;
  readonly body: string;
  readonly fileHashHex: string;
}

export interface DirectorWorkbenchProps {
  readonly studioClient: StudioClient;
  readonly bookClient: WorkspacePortClient;
  readonly listing: BookWorkspaceListing;
  readonly profiles: ReadonlyArray<ModelProfileStatus>;
  readonly profilesCorrupt?: boolean;
  readonly blueprint: StoryDirectorBlueprint | null;
  readonly onBlueprintChange: (next: StoryDirectorBlueprint | null) => void;
  readonly initialChannel: WebNovelChannel;
  readonly onChannelChange: (channel: WebNovelChannel) => void;
  readonly initialIdea?: string;
  readonly activeChapter: DirectorActiveChapter | null;
  readonly mode: "setup" | "chapter";
  readonly onCloseOverview?: () => void;
  readonly memoryStatus: DirectorMemoryStatus;
  readonly onConfigure: () => void;
  readonly onCommitBlueprint: (blueprint: StoryDirectorBlueprint) => Promise<void>;
  readonly onAdoptDraft: (result: DirectorDraftResult, plan: ChapterBeatPlan) => Promise<void>;
  readonly onAdvanceNextChapter: (currentOrder: number) => Promise<void>;
  readonly onRetryMemorySync?: (chapterId: string) => void;
}

const BEAT_PHASE_LABELS: Readonly<Record<SceneBeatPhase, string>> = {
  起: "起 · 0帧入局",
  承: "承 · 施压拉扯",
  转: "转 · 亮牌爽点",
  合: "合 · 悬念断章",
};

const WORD_TARGET_PRESETS = [
  { chars: 2000, label: "2,000 字" },
  { chars: 3000, label: "3,000 字大章" },
  { chars: 4000, label: "4,000 字肥章" },
] as const;

const PROGRESS_STAGE_PERCENT: Readonly<Record<DirectorDraftProgress["stage"], number>> = {
  preparing: 14,
  pass1: 36,
  pass2: 64,
  pass3: 84,
  reforging_hook: 89,
  polishing: 94,
  done: 100,
};

function stripPrivateLinesForPublish(body: string): string {
  return body
    .replace(/\r\n|[\r\u2028\u2029]/gu, "\n")
    .split("\n")
    .filter((line) => !/^[^\S\n]*%%/u.test(line))
    .join("\n")
    .trim();
}

function findMatchingPlan(
  blueprint: StoryDirectorBlueprint | null,
  activeChapter: DirectorActiveChapter | null,
  listing: BookWorkspaceListing,
): ChapterBeatPlan | null {
  if (blueprint === null || activeChapter === null) return null;
  const byId = blueprint.plannedChapters.find((plan) => plan.chapterId === activeChapter.id);
  if (byId !== undefined) return byId;
  const index = listing.chapters.findIndex((ch) => ch.id === activeChapter.id);
  if (index >= 0) {
    return blueprint.plannedChapters.find((plan) => !plan.chapterId && plan.order === index + 1) ?? null;
  }
  return null;
}

export function DirectorWorkbench({
  studioClient,
  listing,
  profiles,
  profilesCorrupt,
  blueprint,
  onBlueprintChange,
  initialChannel,
  onChannelChange,
  initialIdea,
  activeChapter,
  mode,
  onCloseOverview,
  memoryStatus,
  onConfigure,
  onCommitBlueprint,
  onAdoptDraft,
  onAdvanceNextChapter,
  onRetryMemorySync,
}: DirectorWorkbenchProps) {
  const effectiveProfiles = useMemo(
    () => (profilesCorrupt ? [] : profiles),
    [profiles, profilesCorrupt],
  );
  const configuredProfiles = useMemo(
    () => effectiveProfiles.filter((item) => item.configured),
    [effectiveProfiles],
  );

  // 形态 A 状态
  const [channel, setChannel] = useState<WebNovelChannel>(() => blueprint?.channel ?? initialChannel);
  const [idea, setIdea] = useState<string>(() => blueprint?.rawIdea ?? initialIdea ?? "");
  const [deconstructOpen, setDeconstructOpen] = useState(false);
  const [sampleTitle, setSampleTitle] = useState("");
  const [sampleText, setSampleText] = useState("");
  const [referenceDna, setReferenceDna] = useState<HitNovelDna | undefined>(() => blueprint?.referenceDna);
  const [draftBlueprint, setDraftBlueprint] = useState<StoryDirectorBlueprint | null>(() => blueprint);
  const [bootstrapHint, setBootstrapHint] = useState("");

  // 快慢双模型分工状态
  const [localModelRouting, setLocalModelRouting] = useState<DirectorModelRouting | undefined>(
    () => blueprint?.modelRouting,
  );
  const [routingExpanded, setRoutingExpanded] = useState(false);

  // 形态 B / C 状态
  const [collapsed, setCollapsed] = useState(false);
  const [beatsExpanded, setBeatsExpanded] = useState(false);
  const [targetChars, setTargetChars] = useState<number>(3000);
  const [editableBeats, setEditableBeats] = useState<readonly SceneBeatItem[]>([]);
  const [draftProgress, setDraftProgress] = useState<DirectorDraftProgress | null>(null);
  const [draftResult, setDraftResult] = useState<DirectorDraftResult | null>(null);
  const [lastRetentionByChapter, setLastRetentionByChapter] = useState<
    Readonly<Record<string, DirectorDraftResult["retention"]>>
  >({});

  // 作者有话说抽屉状态（严格独立于 CM6 正文）
  const [authorNoteOpen, setAuthorNoteOpen] = useState(false);
  const [authorNoteTab, setAuthorNoteTab] = useState<"hookAsk" | "miniTheater">("hookAsk");
  const [authorNoteDraft, setAuthorNoteDraft] = useState<{ hookAsk: string; miniTheater: string } | null>(null);
  const [generatingAuthorNote, setGeneratingAuthorNote] = useState(false);
  const [copyFeedback, setCopyFeedback] = useState<string | null>(null);

  // 通用异步状态
  const [deconstructing, setDeconstructing] = useState(false);
  const [generatingBlueprint, setGeneratingBlueprint] = useState(false);
  const [bootstrapping, setBootstrapping] = useState(false);
  const [rerollingTitles, setRerollingTitles] = useState(false);
  const [committing, setCommitting] = useState(false);
  const [rerolling, setRerolling] = useState(false);
  const [cascading, setCascading] = useState(false);
  const [drafting, setDrafting] = useState(false);
  const [refiningMode, setRefiningMode] = useState<DirectorRefineMode | null>(null);
  const activeChapterIdRef = useRef<string | null>(activeChapter?.id ?? null);
  activeChapterIdRef.current = activeChapter?.id ?? null;
  const draftOpTokenRef = useRef(0);
  const activeDirectorReqIdRef = useRef<string | null>(null);
  const seenDirectorReqIdsRef = useRef<Set<string>>(new Set());
  const draftingRef = useRef(false);
  const refiningRef = useRef(false);
  draftingRef.current = drafting;
  refiningRef.current = refiningMode !== null;
  const [adopting, setAdopting] = useState(false);
  const [advancing, setAdvancing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [needsProfilePrompt, setNeedsProfilePrompt] = useState(false);
  const aliveRef = useRef(true);

  const activeBp = mode === "setup" ? (draftBlueprint ?? blueprint) : blueprint;
  const effectiveRouting = activeBp?.modelRouting ?? localModelRouting;
  const { plannerProfileId, writerProfileId } = useMemo(
    () => resolveDirectorProfileIds(effectiveProfiles, effectiveRouting),
    [effectiveProfiles, effectiveRouting],
  );
  const hasAnyConfiguredProfile = plannerProfileId !== null || writerProfileId !== null;

  useEffect(() => {
    aliveRef.current = true;
    return () => {
      aliveRef.current = false;
    };
  }, []);

  // 当外部 initialChannel 或 initialIdea 更新时，若本地仍空则同步
  useEffect(() => {
    if (blueprint === null) {
      setChannel(initialChannel);
    }
  }, [initialChannel, blueprint]);

  useEffect(() => {
    if (initialIdea && idea.trim().length === 0 && blueprint === null) {
      setIdea(initialIdea);
    }
  }, [initialIdea, idea, blueprint]);

  // 当切书或外部 blueprint 更新时同步预览态
  useEffect(() => {
    setDraftBlueprint(blueprint);
    if (blueprint !== null) {
      setChannel(blueprint.channel);
      if (blueprint.rawIdea.trim().length > 0) setIdea(blueprint.rawIdea);
      setReferenceDna(blueprint.referenceDna);
      setLocalModelRouting(blueprint.modelRouting);
    } else {
      setReferenceDna(undefined);
      setLocalModelRouting(undefined);
    }
  }, [blueprint, listing.mountId]);

  const matchedPlan = useMemo(
    () => findMatchingPlan(blueprint, activeChapter, listing),
    [blueprint, activeChapter, listing],
  );

  // 切换章节时重置本章草稿流式预览、作者有话说抽屉与展开态，并作废旧章节在途请求令牌
  useEffect(() => {
    draftOpTokenRef.current += 1;
    setDraftResult(null);
    setDraftProgress(null);
    setDrafting(false);
    setRefiningMode(null);
    setBeatsExpanded(false);
    setAuthorNoteOpen(false);
    setAuthorNoteDraft(null);
    setGeneratingAuthorNote(false);
    setCopyFeedback(null);
    setError(null);
  }, [activeChapter?.id]);

  // 当匹配的章纲已有持久化作者有话说时自动回填
  useEffect(() => {
    if (
      activeChapter !== null &&
      matchedPlan?.authorNote !== undefined &&
      matchedPlan.authorNote.chapterId === activeChapter.id
    ) {
      setAuthorNoteDraft({
        hookAsk: matchedPlan.authorNote.hookAsk,
        miniTheater: matchedPlan.authorNote.miniTheater,
      });
    }
  }, [activeChapter?.id, matchedPlan?.authorNote]);

  useEffect(() => {
    if (copyFeedback === null) return;
    const timer = setTimeout(() => {
      if (aliveRef.current) setCopyFeedback(null);
    }, 2200);
    return () => clearTimeout(timer);
  }, [copyFeedback]);

  // 同步当前章的 4 幕可编辑节拍与目标字数
  useEffect(() => {
    if (matchedPlan !== null) {
      setEditableBeats(matchedPlan.beats);
      setTargetChars(matchedPlan.targetChars || 3000);
    } else {
      setEditableBeats([]);
    }
  }, [matchedPlan]);

  // 监听总导演实时成章事件流（按当前章节 ID + reqId 双重隔离，防切章与重启串流）
  useEffect(() => {
    if (!studioClient.onDirectorEvent) return;
    return studioClient.onDirectorEvent((event) => {
      if (!aliveRef.current) return;
      if (!draftingRef.current && !refiningRef.current) return;
      if (event.chapterId !== undefined && event.chapterId !== activeChapterIdRef.current) return;
      if (activeDirectorReqIdRef.current === null) {
        if (seenDirectorReqIdsRef.current.has(event.reqId)) return;
        activeDirectorReqIdRef.current = event.reqId;
        seenDirectorReqIdsRef.current.add(event.reqId);
      } else if (event.reqId !== activeDirectorReqIdRef.current) {
        return;
      }
      setDraftProgress(event.progress);
    });
  }, [studioClient]);

  const currentWordCount = activeChapter ? countWebNovelWords(activeChapter.body) : 0;
  const isChapterEmpty = activeChapter !== null && currentWordCount === 0;
  const isChapterCardVisible =
    mode === "chapter" &&
    activeChapter !== null &&
    matchedPlan !== null &&
    (isChapterEmpty || beatsExpanded || drafting || draftResult !== null);

  // 计算当前 4 步进度条所处步骤（1..4）
  const activeStep: 1 | 2 | 3 | 4 = useMemo(() => {
    if (mode === "setup") {
      return draftBlueprint !== null ? 2 : 1;
    }
    if (isChapterCardVisible) return 3;
    return 4;
  }, [mode, draftBlueprint, isChapterCardVisible]);

  function ensureProfile(role: "planner" | "writer"): string | null {
    const resolvedId = role === "planner" ? plannerProfileId : writerProfileId;
    if (resolvedId !== null) {
      setNeedsProfilePrompt(false);
      return resolvedId;
    }
    setNeedsProfilePrompt(true);
    setError("请先配置一个可用的 AI 模型档案，再让总导演为你拆书或规划章节。");
    onConfigure();
    return null;
  }

  async function persistBlueprintPatch(updated: StoryDirectorBlueprint) {
    setDraftBlueprint(updated);
    if (blueprint !== null) {
      onBlueprintChange(updated);
    }
    try {
      const saved = await studioClient.saveBlueprint(updated);
      if (aliveRef.current && saved !== null) {
        setDraftBlueprint(saved);
        if (blueprint !== null) onBlueprintChange(saved);
      }
    } catch (cause) {
      if (aliveRef.current) setError(errorMessage(cause));
    }
  }

  async function handleModelRoutingChange(role: "planner" | "writer", nextProfileId: string) {
    const nextRouting: DirectorModelRouting = {
      plannerProfileId: role === "planner" ? nextProfileId : (plannerProfileId ?? nextProfileId),
      writerProfileId: role === "writer" ? nextProfileId : (writerProfileId ?? nextProfileId),
    };
    setLocalModelRouting(nextRouting);
    if (activeBp !== null) {
      await persistBlueprintPatch({
        ...activeBp,
        modelRouting: nextRouting,
        updatedAt: Date.now(),
      });
    }
  }

  function handleSelectChannel(nextChannel: WebNovelChannel) {
    setChannel(nextChannel);
    onChannelChange(nextChannel);
    if (nextChannel === "custom_deconstruct") {
      setDeconstructOpen(true);
    }
  }

  async function handleDeconstruct() {
    const profileId = ensureProfile("planner");
    if (profileId === null) return;
    const trimmed = sampleText.trim();
    if (trimmed.length < 40) {
      setError("请至少粘贴 40 字以上的爆款网文片段，再一键提取网感基因。");
      return;
    }
    setError(null);
    setDeconstructing(true);
    try {
      const dna = await studioClient.deconstructHitSample({
        sampleText: trimmed,
        ...(sampleTitle.trim().length > 0 ? { sampleTitle: sampleTitle.trim() } : {}),
        profileId,
      });
      if (!aliveRef.current) return;
      setReferenceDna(dna);
      setDeconstructOpen(false);
    } catch (cause) {
      if (aliveRef.current) setError(errorMessage(cause));
    } finally {
      if (aliveRef.current) setDeconstructing(false);
    }
  }

  async function handleGenerateBlueprint() {
    const profileId = ensureProfile("planner");
    if (profileId === null) return;
    const trimmedIdea = idea.trim();
    if (trimmedIdea.length === 0) {
      setError("请先写下一句话核心脑洞，或点上方「填入赛道范例」快速起步。");
      return;
    }
    setError(null);
    setGeneratingBlueprint(true);
    try {
      const generated = await studioClient.generateStoryBlueprint({
        idea: trimmedIdea,
        channel,
        ...(referenceDna !== undefined ? { referenceDna } : {}),
        profileId,
      });
      if (!aliveRef.current) return;
      const withRouting =
        localModelRouting !== undefined && generated.modelRouting === undefined
          ? { ...generated, modelRouting: localModelRouting }
          : generated;
      setDraftBlueprint(withRouting);
      const hasCommittedBoundWork =
        blueprint !== null &&
        blueprint.plannedChapters.some((ch) => ch.chapterId !== undefined || ch.status === "drafted");
      if (withRouting !== generated && !hasCommittedBoundWork) {
        void studioClient.saveBlueprint(withRouting).catch(() => {});
      }
    } catch (cause) {
      if (aliveRef.current) setError(errorMessage(cause));
    } finally {
      if (aliveRef.current) setGeneratingBlueprint(false);
    }
  }

  async function handleBootstrapFromManuscript() {
    const profileId = ensureProfile("planner");
    if (profileId === null || bootstrapping) return;
    setError(null);
    setBootstrapping(true);
    try {
      const bootstrapped = await studioClient.bootstrapBlueprintFromManuscript({
        channel,
        ...(bootstrapHint.trim().length > 0 ? { hint: bootstrapHint.trim() } : {}),
        profileId,
      });
      if (!aliveRef.current) return;
      const withRouting =
        localModelRouting !== undefined && bootstrapped.modelRouting === undefined
          ? { ...bootstrapped, modelRouting: localModelRouting }
          : bootstrapped;
      setDraftBlueprint(withRouting);
      // 总览舱中生成反推方案后先呈给作者预览，待显式点「确认接管」再写设定与覆盖生效蓝图。
      if (mode !== "setup") {
        onBlueprintChange(withRouting);
        if (withRouting !== bootstrapped) {
          void studioClient.saveBlueprint(withRouting).catch(() => {});
        }
      }
    } catch (cause) {
      if (aliveRef.current) setError(errorMessage(cause));
    } finally {
      if (aliveRef.current) setBootstrapping(false);
    }
  }

  async function handleSelectTitleCandidate(option: TitleSynopsisCandidate) {
    if (draftBlueprint === null) return;
    const updated: StoryDirectorBlueprint = {
      ...draftBlueprint,
      suggestedTitle: option.title,
      commercialSynopsis: option.synopsis,
      updatedAt: Date.now(),
    };
    const isUncommittedPreviewOverBound =
      blueprint !== null &&
      blueprint !== draftBlueprint &&
      blueprint.plannedChapters.some((ch) => ch.chapterId !== undefined || ch.status === "drafted");
    if (isUncommittedPreviewOverBound) {
      setDraftBlueprint(updated);
      return;
    }
    await persistBlueprintPatch(updated);
  }

  async function handleRerollTitles() {
    const profileId = ensureProfile("planner");
    if (profileId === null || draftBlueprint === null || rerollingTitles) return;
    setError(null);
    setRerollingTitles(true);
    try {
      const updated = await studioClient.regenerateTitleCandidates({ profileId });
      if (!aliveRef.current) return;
      setDraftBlueprint(updated);
      if (blueprint !== null) onBlueprintChange(updated);
    } catch (cause) {
      if (aliveRef.current) setError(errorMessage(cause));
    } finally {
      if (aliveRef.current) setRerollingTitles(false);
    }
  }

  async function handleCommit() {
    if (draftBlueprint === null || committing) return;
    setError(null);
    setCommitting(true);
    try {
      const toCommit: StoryDirectorBlueprint =
        localModelRouting !== undefined && draftBlueprint.modelRouting === undefined
          ? { ...draftBlueprint, modelRouting: localModelRouting }
          : draftBlueprint;
      await onCommitBlueprint(toCommit);
    } catch (cause) {
      if (aliveRef.current) setError(errorMessage(cause));
    } finally {
      if (aliveRef.current) setCommitting(false);
    }
  }

  function handleEditBeat(beatId: string, field: "title" | "actionSummary", value: string) {
    setEditableBeats((prev) =>
      prev.map((beat) => (beat.id === beatId ? { ...beat, [field]: value } : beat)),
    );
  }

  async function persistBeatEdits(nextBeats: readonly SceneBeatItem[], nextTargetChars = targetChars) {
    if (blueprint === null || matchedPlan === null) return;
    const updatedPlan: ChapterBeatPlan = {
      ...matchedPlan,
      targetChars: nextTargetChars,
      beats: nextBeats,
    };
    const updatedBlueprint: StoryDirectorBlueprint = {
      ...blueprint,
      plannedChapters: blueprint.plannedChapters.map((plan) =>
        plan.order === matchedPlan.order ? updatedPlan : plan,
      ),
      updatedAt: Date.now(),
    };
    onBlueprintChange(updatedBlueprint);
    try {
      const saved = await studioClient.saveBlueprint(updatedBlueprint);
      if (aliveRef.current && saved !== null) onBlueprintChange(saved);
    } catch (cause) {
      if (aliveRef.current) setError(errorMessage(cause));
    }
  }

  async function handleRerollBeats() {
    const profileId = ensureProfile("planner");
    if (profileId === null || matchedPlan === null || rerolling) return;
    setError(null);
    setRerolling(true);
    try {
      const updated = await studioClient.regenerateChapterBeats({
        order: matchedPlan.order,
        profileId,
      });
      if (!aliveRef.current) return;
      onBlueprintChange(updated);
      setDraftResult(null);
    } catch (cause) {
      if (aliveRef.current) setError(errorMessage(cause));
    } finally {
      if (aliveRef.current) setRerolling(false);
    }
  }

  async function handleCascadePlannedBeats() {
    const profileId = ensureProfile("planner");
    if (profileId === null || blueprint?.driftNotice == null || cascading) return;
    setError(null);
    setCascading(true);
    try {
      const updated = await studioClient.cascadeUpdatePlannedBeats({
        fromOrder: blueprint.driftNotice.fromOrder + 1,
        driftReason: blueprint.driftNotice.reason,
        profileId,
      });
      if (!aliveRef.current) return;
      onBlueprintChange(updated);
      setDraftResult(null);
    } catch (cause) {
      if (aliveRef.current) setError(errorMessage(cause));
    } finally {
      if (aliveRef.current) setCascading(false);
    }
  }

  async function handleDismissDriftNotice() {
    if (blueprint == null) return;
    const updated: StoryDirectorBlueprint = {
      ...blueprint,
      driftNotice: null,
      updatedAt: Date.now(),
    };
    onBlueprintChange(updated);
    try {
      const saved = await studioClient.saveBlueprint(updated);
      if (aliveRef.current && saved !== null) onBlueprintChange(saved);
    } catch (cause) {
      if (aliveRef.current) setError(errorMessage(cause));
    }
  }

  async function handleDraftChapter() {
    const profileId = ensureProfile("writer");
    if (profileId === null || matchedPlan === null || activeChapter === null || drafting || refiningMode !== null) return;
    const startedChapterId = activeChapter.id;
    const token = ++draftOpTokenRef.current;
    activeDirectorReqIdRef.current = null;
    setError(null);
    setDraftResult(null);
    setDrafting(true);
    setDraftProgress({
      stage: "preparing",
      label: "总导演正在载入前文记忆、底牌隔离与 4 幕爽点节奏…",
      text: "",
      wordCount: 0,
    });
    const currentBeatPlan: ChapterBeatPlan = {
      ...matchedPlan,
      targetChars,
      beats: editableBeats.length > 0 ? editableBeats : matchedPlan.beats,
    };
    try {
      const result = await studioClient.draftChapterByBeats({
        chapterId: startedChapterId,
        order: currentBeatPlan.order,
        beatPlan: currentBeatPlan,
        targetChars,
        profileId,
      });
      if (!aliveRef.current || activeChapterIdRef.current !== startedChapterId || draftOpTokenRef.current !== token) return;
      setDraftResult(result);
      setLastRetentionByChapter((prev) => ({ ...prev, [startedChapterId]: result.retention }));
      setDraftProgress(null);
    } catch (cause) {
      if (aliveRef.current && activeChapterIdRef.current === startedChapterId && draftOpTokenRef.current === token) {
        setError(errorMessage(cause));
        setDraftProgress(null);
      }
    } finally {
      if (aliveRef.current && activeChapterIdRef.current === startedChapterId && draftOpTokenRef.current === token) {
        setDrafting(false);
      }
    }
  }

  async function handleRefineDraft(refineMode: DirectorRefineMode) {
    const profileId = ensureProfile("writer");
    if (
      profileId === null ||
      draftResult === null ||
      matchedPlan === null ||
      activeChapter === null ||
      refiningMode !== null ||
      adopting
    ) {
      return;
    }
    const startedChapterId = activeChapter.id;
    const token = ++draftOpTokenRef.current;
    activeDirectorReqIdRef.current = null;
    setError(null);
    setRefiningMode(refineMode);
    setDraftProgress({
      stage: refineMode === "sharpen_hook" ? "reforging_hook" : "polishing",
      label:
        refineMode === "sharpen_hook"
          ? "正在重铸更炸的章末断章钩子…"
          : "正在强化下半场打脸高潮与旁人震撼反应…",
      text: "",
      wordCount: draftResult.wordCount,
    });
    const currentBeatPlan: ChapterBeatPlan = {
      ...matchedPlan,
      targetChars,
      beats: editableBeats.length > 0 ? editableBeats : matchedPlan.beats,
    };
    try {
      const refined = await studioClient.refineDirectorDraft({
        candidateRef: draftResult.candidate.ref,
        order: currentBeatPlan.order,
        beatPlan: currentBeatPlan,
        mode: refineMode,
        profileId,
      });
      if (!aliveRef.current || activeChapterIdRef.current !== startedChapterId || draftOpTokenRef.current !== token) return;
      setDraftResult(refined);
      setLastRetentionByChapter((prev) => ({ ...prev, [startedChapterId]: refined.retention }));
      setDraftProgress(null);
    } catch (cause) {
      if (aliveRef.current && activeChapterIdRef.current === startedChapterId && draftOpTokenRef.current === token) {
        setError(errorMessage(cause));
        setDraftProgress(null);
      }
    } finally {
      if (aliveRef.current && activeChapterIdRef.current === startedChapterId && draftOpTokenRef.current === token) {
        setRefiningMode(null);
      }
    }
  }

  async function handleGenerateAuthorNote() {
    const profileId = ensureProfile("writer");
    if (profileId === null || activeChapter === null || generatingAuthorNote) return;
    const startedChapterId = activeChapter.id;
    const token = draftOpTokenRef.current;
    setError(null);
    setGeneratingAuthorNote(true);
    try {
      const note = await studioClient.generateChapterAuthorNote({
        chapterId: startedChapterId,
        order: currentOrderForNext,
        profileId,
      });
      if (!aliveRef.current || activeChapterIdRef.current !== startedChapterId || draftOpTokenRef.current !== token) return;
      setAuthorNoteDraft({
        hookAsk: note.hookAsk,
        miniTheater: note.miniTheater,
      });
      if (blueprint !== null && matchedPlan !== null) {
        const updated: StoryDirectorBlueprint = {
          ...blueprint,
          plannedChapters: blueprint.plannedChapters.map((plan) =>
            plan.order === matchedPlan.order ? { ...plan, authorNote: note } : plan,
          ),
          updatedAt: Date.now(),
        };
        onBlueprintChange(updated);
      }
    } catch (cause) {
      if (aliveRef.current && activeChapterIdRef.current === startedChapterId && draftOpTokenRef.current === token) {
        setError(errorMessage(cause));
      }
    } finally {
      if (aliveRef.current && activeChapterIdRef.current === startedChapterId && draftOpTokenRef.current === token) {
        setGeneratingAuthorNote(false);
      }
    }
  }

  function handleToggleAuthorNote() {
    if (authorNoteOpen) {
      setAuthorNoteOpen(false);
      return;
    }
    setAuthorNoteOpen(true);
    if (authorNoteDraft === null) {
      if (
        activeChapter !== null &&
        matchedPlan?.authorNote !== undefined &&
        matchedPlan.authorNote.chapterId === activeChapter.id
      ) {
        setAuthorNoteDraft({
          hookAsk: matchedPlan.authorNote.hookAsk,
          miniTheater: matchedPlan.authorNote.miniTheater,
        });
      } else {
        void handleGenerateAuthorNote();
      }
    }
  }

  async function copyTextToClipboard(text: string, label: string) {
    if (typeof navigator === "undefined" || !navigator.clipboard?.writeText) {
      setError("当前环境不支持直接写入剪贴板，请手动全选复制。");
      return;
    }
    try {
      await navigator.clipboard.writeText(text);
      if (aliveRef.current) setCopyFeedback(label);
    } catch (cause) {
      if (aliveRef.current) setError(`复制失败：${errorMessage(cause)}`);
    }
  }

  async function handleAdoptDraft() {
    if (draftResult === null || matchedPlan === null || adopting) return;
    setError(null);
    setAdopting(true);
    const currentBeatPlan: ChapterBeatPlan = {
      ...matchedPlan,
      targetChars,
      beats: editableBeats.length > 0 ? editableBeats : matchedPlan.beats,
    };
    try {
      await onAdoptDraft(draftResult, currentBeatPlan);
      if (!aliveRef.current) return;
      setDraftResult(null);
      setBeatsExpanded(false);
    } catch (cause) {
      if (aliveRef.current) setError(errorMessage(cause));
    } finally {
      if (aliveRef.current) setAdopting(false);
    }
  }

  async function handleAdvanceNext() {
    if (activeChapter === null || advancing) return;
    setError(null);
    setAdvancing(true);
    try {
      const currentOrder =
        matchedPlan?.order ??
        Math.max(1, listing.chapters.findIndex((c) => c.id === activeChapter.id) + 1);
      await onAdvanceNextChapter(currentOrder);
    } catch (cause) {
      if (aliveRef.current) setError(errorMessage(cause));
    } finally {
      if (aliveRef.current) setAdvancing(false);
    }
  }

  const currentOrderForNext = useMemo(() => {
    if (matchedPlan !== null) return matchedPlan.order;
    if (activeChapter === null) return 1;
    const idx = listing.chapters.findIndex((c) => c.id === activeChapter.id);
    return idx >= 0 ? idx + 1 : Math.max(1, activeChapter.order);
  }, [matchedPlan, activeChapter, listing.chapters]);

  const nextPlannedChapter = useMemo(() => {
    if (blueprint === null) return null;
    return blueprint.plannedChapters.find((plan) => plan.order === currentOrderForNext + 1) ?? null;
  }, [blueprint, currentOrderForNext]);

  const completedHookInfo = useMemo(() => {
    if (activeChapter === null) return { tier: "moderate" as const, label: "待评估" };
    if (activeChapter.body.trim().length > 0) {
      const live = analyzeNarrativeRetention(activeChapter.body, {
        isOpeningChapter: currentOrderForNext === 1,
      });
      return { tier: live.hook.tier, label: live.hook.label, advice: live.hook.advice };
    }
    const cached = lastRetentionByChapter[activeChapter.id];
    if (cached !== undefined) {
      return { tier: cached.hook.tier, label: cached.hook.label, advice: cached.hook.advice };
    }
    return { tier: "flat" as const, label: "待起草" };
  }, [activeChapter, currentOrderForNext, lastRetentionByChapter]);

  const currentPreset = getWebNovelChannelPreset(channel);

  const renderModelRoutingBar = () => {
    if (configuredProfiles.length === 0) return null;
    const isSingle = configuredProfiles.length === 1;
    const showSelectors = !isSingle || routingExpanded;
    const busyRouting =
      generatingBlueprint || bootstrapping || drafting || refiningMode !== null || cascading || committing;

    return (
      <div className="director-routing-bar" data-single={isSingle ? "true" : "false"}>
        {isSingle && (
          <div className="director-routing-summary">
            <span className="director-routing-summary-text">
              当前模型：<strong>{configuredProfiles[0]!.displayName}</strong>（主脑规划与快笔码字共用）
            </span>
            <button
              type="button"
              className="btn btn-ghost director-collapse-btn"
              data-testid="director-model-routing-toggle"
              aria-expanded={routingExpanded}
              onClick={() => setRoutingExpanded((prev) => !prev)}
            >
              ⚙️ 双模型分工
            </button>
          </div>
        )}

        {showSelectors && (
          <div className="director-routing-selectors">
            <label className="director-routing-field">
              <span>🧠 主脑规划模型</span>
              <select
                className="director-routing-select"
                data-testid="director-planner-profile"
                value={plannerProfileId ?? ""}
                disabled={busyRouting}
                onChange={(event) => void handleModelRoutingChange("planner", event.target.value)}
              >
                {configuredProfiles.map((profile) => (
                  <option key={profile.id} value={profile.id}>
                    {profile.displayName}
                  </option>
                ))}
              </select>
            </label>
            <label className="director-routing-field">
              <span>⚡ 快笔码字模型</span>
              <select
                className="director-routing-select"
                data-testid="director-writer-profile"
                value={writerProfileId ?? ""}
                disabled={busyRouting}
                onChange={(event) => void handleModelRoutingChange("writer", event.target.value)}
              >
                {configuredProfiles.map((profile) => (
                  <option key={profile.id} value={profile.id}>
                    {profile.displayName}
                  </option>
                ))}
              </select>
            </label>
            {isSingle && (
              <button
                type="button"
                className="btn btn-ghost director-collapse-btn"
                onClick={onConfigure}
              >
                添加第二模型
              </button>
            )}
          </div>
        )}
      </div>
    );
  };

  // 形态 C · 已成章清爽单行总导演验收条（正文非空且未展开分场卡时直接呈现，不额外叠高顶部进度条）
  if (mode === "chapter" && activeChapter !== null && !isChapterCardVisible) {
    const isThisChapterMem =
      memoryStatus.state !== "idle" && memoryStatus.chapterId === activeChapter.id;
    const memState = isThisChapterMem ? memoryStatus.state : "idle";
    const activeNoteText =
      authorNoteDraft !== null ? authorNoteDraft[authorNoteTab] : "";
    return (
      <section className="director-shell" data-mode="chapter" aria-label="总导演章末验收条">
        <div className="director-completed-bar" data-testid="director-completed-bar">
          <div className="director-completed-left">
            <span className="director-metric-pill" title="已自动扣除 %% 私密批注与空白字符">
              网文实字数 {currentWordCount.toLocaleString("zh-CN")} 字
            </span>
            <span
              className="director-metric-pill"
              data-tone={completedHookInfo.tier}
              title={"advice" in completedHookInfo ? completedHookInfo.advice : "章末断章钩子检测"}
            >
              {completedHookInfo.label.includes("钩子")
                ? completedHookInfo.label
                : `钩子 · ${completedHookInfo.label}`}
            </span>
            <span
              className="director-memory-pill"
              data-testid="director-memory-status"
              data-state={memState}
              title={
                isThisChapterMem && memoryStatus.state === "error"
                  ? memoryStatus.message
                  : isThisChapterMem && memoryStatus.state === "synced" && memoryStatus.oneLiner
                    ? memoryStatus.oneLiner
                    : "采纳成章后自动同步人物状态与时间线"
              }
            >
              {memState === "syncing" && "🧠 同步记忆中…"}
              {memState === "synced" &&
                `🧠 已自动记下本章时间线与设定${
                  isThisChapterMem && memoryStatus.state === "synced" && memoryStatus.syncedCount > 0
                    ? `（+${memoryStatus.syncedCount}）`
                    : ""
                }`}
              {memState === "error" && "🧠 记忆同步失败"}
              {memState === "idle" && "🧠 自动记忆已开启"}
            </span>
            {memState === "error" && onRetryMemorySync && (
              <button
                type="button"
                className="btn btn-ghost director-collapse-btn"
                onClick={() => onRetryMemorySync(activeChapter.id)}
              >
                重试同步
              </button>
            )}
          </div>

          <div className="director-completed-right">
            <button
              type="button"
              className="btn btn-ghost director-collapse-btn"
              data-testid="director-author-note-btn"
              aria-expanded={authorNoteOpen}
              onClick={handleToggleAuthorNote}
            >
              💬 作者有话说
            </button>
            {matchedPlan !== null && (
              <button
                type="button"
                className="btn btn-ghost director-collapse-btn"
                onClick={() => setBeatsExpanded(true)}
              >
                查看分场细纲
              </button>
            )}
            <button
              type="button"
              className="btn btn-primary director-primary-cta director-next-btn"
              data-testid="director-next-chapter"
              disabled={advancing}
              onClick={() => void handleAdvanceNext()}
            >
              {advancing
                ? "正在准备下一章…"
                : nextPlannedChapter !== null
                  ? `➡️ 下一章：《${
                      /^第\s*[零一二三四五六七八九十百千万两\d]+\s*章/u.test(nextPlannedChapter.title.trim())
                        ? nextPlannedChapter.title.trim()
                        : `第 ${nextPlannedChapter.order} 章 ${nextPlannedChapter.title.trim()}`
                    }》`
                  : `➡️ 下一章：续排第 ${currentOrderForNext + 1} 章`}
            </button>
          </div>
        </div>

        {authorNoteOpen && (
          <div className="director-author-note-drawer" data-testid="director-author-note-drawer" role="region" aria-label="章末作者有话说独立卡片">
            <div className="director-author-note-head">
              <div className="director-author-note-tabs" role="tablist" aria-label="作者有话说风格">
                <button
                  type="button"
                  role="tab"
                  aria-selected={authorNoteTab === "hookAsk"}
                  className="director-word-target-btn"
                  aria-pressed={authorNoteTab === "hookAsk"}
                  onClick={() => setAuthorNoteTab("hookAsk")}
                >
                  🪝 悬念求追读
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={authorNoteTab === "miniTheater"}
                  className="director-word-target-btn"
                  aria-pressed={authorNoteTab === "miniTheater"}
                  onClick={() => setAuthorNoteTab("miniTheater")}
                >
                  🎭 角色小剧场
                </button>
              </div>
              <div className="director-author-note-head-actions">
                <span className="director-subtitle">独立发布附言，绝不写入正文文件</span>
                <button
                  type="button"
                  className="btn btn-ghost director-collapse-btn"
                  disabled={generatingAuthorNote}
                  onClick={() => void handleGenerateAuthorNote()}
                >
                  {generatingAuthorNote ? "生成中…" : "重新生成"}
                </button>
                <button
                  type="button"
                  className="btn btn-ghost director-collapse-btn"
                  onClick={() => setAuthorNoteOpen(false)}
                >
                  收起
                </button>
              </div>
            </div>

            {generatingAuthorNote && authorNoteDraft === null ? (
              <div className="director-author-note-loading" role="status">
                正在结合本章结尾钩子生成求追读话术与角色小剧场…
              </div>
            ) : (
              <textarea
                className="director-textarea director-author-note-input"
                rows={3}
                value={activeNoteText}
                disabled={generatingAuthorNote}
                onChange={(event) => {
                  const val = event.target.value;
                  setAuthorNoteDraft((prev) => ({
                    hookAsk: authorNoteTab === "hookAsk" ? val : (prev?.hookAsk ?? ""),
                    miniTheater: authorNoteTab === "miniTheater" ? val : (prev?.miniTheater ?? ""),
                  }));
                }}
                placeholder="可在此微调本章发布附言…"
              />
            )}

            <div className="director-action-row">
              <span className="director-copy-feedback" role="status" aria-live="polite">
                {copyFeedback ?? ""}
              </span>
              <div className="director-controls-right">
                <button
                  type="button"
                  className="btn btn-ghost director-collapse-btn"
                  disabled={generatingAuthorNote || activeNoteText.trim().length === 0}
                  onClick={() => void copyTextToClipboard(activeNoteText.trim(), "已复制「作者有话说」")}
                >
                  仅复制有话说
                </button>
                <button
                  type="button"
                  className="btn btn-primary director-primary-cta director-next-btn"
                  data-testid="director-copy-with-note"
                  disabled={generatingAuthorNote}
                  onClick={() => {
                    const cleanBody = stripPrivateLinesForPublish(activeChapter.body);
                    const note = activeNoteText.trim();
                    const fullPublishText =
                      note.length > 0 ? `${cleanBody}\n\n———\n【作者有话说】\n${note}` : cleanBody;
                    void copyTextToClipboard(fullPublishText, "已复制发布稿（已剥离 %% 私密批注）");
                  }}
                >
                  📋 连同本章正文复制发布稿
                </button>
              </div>
            </div>
          </div>
        )}

        {error && (
          <div className="error-banner" role="alert">
            {error}
          </div>
        )}
      </section>
    );
  }

  const steps = [
    { num: 1, label: "选赛道/拆爆款" },
    { num: 2, label: "黄金三章与人设" },
    { num: 3, label: "4幕分场出大章" },
    { num: 4, label: "自动记账进下一章" },
  ] as const;

  return (
    <section className="director-shell" data-mode={mode} aria-label="爆款网文总导演工作台">
      <div className="director-stepper-bar">
        <ol className="director-stepper-list" aria-label="总导演 4 步创作流">
          {steps.map((step, index) => {
            const state =
              step.num < activeStep ? "done" : step.num === activeStep ? "active" : "todo";
            return (
              <li key={step.num} className="director-step-item" data-state={state}>
                <span className="director-step-num">
                  {state === "done" ? <InkIcon name="check" size={11} /> : step.num}
                </span>
                <span>{step.label}</span>
                {index < steps.length - 1 && (
                  <span className="director-step-arrow" aria-hidden="true">→</span>
                )}
              </li>
            );
          })}
        </ol>

        <div className="director-stepper-actions">
          {mode === "setup" && onCloseOverview && (
            <button
              type="button"
              className="btn btn-ghost director-collapse-btn"
              onClick={onCloseOverview}
            >
              返回正文
            </button>
          )}
          <button
            type="button"
            className="btn btn-ghost director-collapse-btn"
            aria-expanded={!collapsed}
            onClick={() => setCollapsed((prev) => !prev)}
          >
            <InkIcon name={collapsed ? "down" : "up"} size={13} />
            {collapsed ? "展开总导演" : "收起"}
          </button>
        </div>
      </div>

      {!collapsed && mode === "setup" && (
        <div className="director-panel" data-testid="director-setup-stage">
          {listing.chapters.length > 0 && (
            <div className="director-bootstrap-card" data-testid="director-bootstrap-manuscript">
              <div className="director-bootstrap-head">
                <div>
                  <span className="director-kicker">
                    <InkIcon name="sparkle" size={11} />
                    半截旧书一键接管
                  </span>
                  <h3 className="director-bootstrap-title">
                    检测到本书已有 {listing.chapters.length} 章手稿，可一键反推总导演蓝图与后 3 章分场
                  </h3>
                  <p className="director-subtitle">
                    按开篇 + 中段 + 近期末章分层通读（自动剥离 %% 私密行、绝不改动原稿），提取角色底牌、卷级地图并紧接续排后 3 章。
                  </p>
                </div>
              </div>
              <div className="director-bootstrap-controls">
                <input
                  type="text"
                  className="text-input text-input-sans director-bootstrap-input"
                  value={bootstrapHint}
                  disabled={bootstrapping || committing}
                  onChange={(event) => setBootstrapHint(event.target.value)}
                  placeholder="补充接管方向或下阶段重点（选填，例如：接下来主角准备打入省城拍卖会）"
                />
                <button
                  type="button"
                  className="btn btn-primary director-primary-cta"
                  data-testid="director-bootstrap-submit"
                  disabled={bootstrapping || committing || generatingBlueprint}
                  onClick={() => void handleBootstrapFromManuscript()}
                >
                  {bootstrapping
                    ? "正在通读手稿并反推总导演蓝图…"
                    : "🎬 一键反推接管并续排后 3 章"}
                </button>
              </div>
            </div>
          )}

          <div className="director-section-head">
            <div>
              <span className="director-kicker">
                <InkIcon name="sparkle" size={12} />
                爆款网文总导演立项舱
              </span>
              <h2 className="director-title">选赛道、贴样文拆骨架，一键生成黄金三章与主角底牌</h2>
              <p className="director-subtitle">
                只提炼网感节奏与爽点结构、绝不抄袭原名；隐藏底牌自动隔离，防后续章节提前泄底。
              </p>
            </div>
          </div>

          {renderModelRoutingBar()}

          <div className="director-channel-grid" role="group" aria-label="6 大网文赛道">
            {WEB_NOVEL_CHANNEL_PRESETS.map((preset) => {
              const selected = channel === preset.id;
              return (
                <button
                  key={preset.id}
                  type="button"
                  className="director-channel-card"
                  data-testid="director-channel-card"
                  data-channel={preset.id}
                  aria-pressed={selected}
                  disabled={generatingBlueprint || committing}
                  onClick={() => handleSelectChannel(preset.id)}
                >
                  <span className="director-channel-top">
                    <span className="director-channel-name">{preset.shortLabel}</span>
                    <span className="director-channel-badge">{preset.badge}</span>
                  </span>
                  <span className="director-channel-tagline">{preset.tagline}</span>
                </button>
              );
            })}
          </div>

          {/* 可折叠爆款拆书面板 */}
          <div className="director-deconstruct-box">
            <button
              type="button"
              className="director-deconstruct-toggle"
              data-testid="director-deconstruct-toggle"
              aria-expanded={deconstructOpen}
              onClick={() => setDeconstructOpen((prev) => !prev)}
            >
              <span className="director-deconstruct-toggle-left">
                <span>📖 贴爆款样文一键拆书（可选 · 零抄袭学网感节奏）</span>
                {referenceDna !== undefined && (
                  <span className="director-deconstruct-status">已提取 4 维基因</span>
                )}
              </span>
              <InkIcon name={deconstructOpen ? "up" : "down"} size={14} />
            </button>

            {deconstructOpen && (
              <div className="director-deconstruct-body">
                <input
                  type="text"
                  className="text-input text-input-sans"
                  data-testid="director-sample-title"
                  value={sampleTitle}
                  disabled={deconstructing}
                  onChange={(event) => setSampleTitle(event.target.value)}
                  placeholder="样文来源书名（选填，例如：十日终焉、斩神）"
                />
                <textarea
                  className="director-textarea"
                  data-testid="director-sample-input"
                  rows={4}
                  value={sampleText}
                  disabled={deconstructing}
                  onChange={(event) => setSampleText(event.target.value)}
                  placeholder="粘贴 800～3000 字让你上头的爆款开头或高潮片段，总导演只提取它的开篇公式、短句节奏、压拉爽点和断章钩子…"
                />
                <div className="director-action-row">
                  <span className="director-subtitle">
                    已输入 {sampleText.trim().length.toLocaleString("zh-CN")} 字 · 原样文专名会自动剥离
                  </span>
                  <button
                    type="button"
                    className="btn btn-primary director-primary-cta"
                    data-testid="director-deconstruct-btn"
                    disabled={deconstructing || sampleText.trim().length < 40}
                    onClick={() => void handleDeconstruct()}
                  >
                    <InkIcon name="wand" size={14} />
                    {deconstructing ? "正在拆解爆款网感…" : "提取 4 维爆款基因"}
                  </button>
                </div>
              </div>
            )}
          </div>

          {referenceDna !== undefined && (
            <div className="director-dna-card" data-testid="director-dna-summary">
              <div className="director-dna-head">
                <span>🧬 爆款网感基因 · {referenceDna.sourceTitle || "对标样文"}</span>
                <button
                  type="button"
                  className="btn btn-ghost director-collapse-btn"
                  onClick={() => setReferenceDna(undefined)}
                >
                  清除拆书基因
                </button>
              </div>
              <div className="director-dna-grid">
                <div className="director-dna-cell">
                  <strong>开篇公式</strong>
                  <span>{referenceDna.openingFormula}</span>
                </div>
                <div className="director-dna-cell">
                  <strong>短句节奏</strong>
                  <span>{referenceDna.sentenceRhythm}</span>
                </div>
                <div className="director-dna-cell">
                  <strong>爽点压拉</strong>
                  <span>{referenceDna.payoffCadence}</span>
                </div>
                <div className="director-dna-cell">
                  <strong>章末钩子</strong>
                  <span>{referenceDna.hookPattern}</span>
                </div>
              </div>
              {referenceDna.antiLiteraryBans.length > 0 && (
                <div className="director-ban-row">
                  <span className="director-subtitle">禁用文艺套话：</span>
                  {referenceDna.antiLiteraryBans.slice(0, 8).map((term) => (
                    <span key={term} className="director-ban-chip">{term}</span>
                  ))}
                </div>
              )}
            </div>
          )}

          {/* 灵感输入 + 一键生成蓝图 */}
          <div className="director-idea-box">
            <div className="director-idea-head">
              <label htmlFor="director-idea-textarea">你的核心脑洞 / 一句话故事点子</label>
              <button
                type="button"
                className="btn btn-ghost director-collapse-btn"
                disabled={generatingBlueprint}
                onClick={() => setIdea(currentPreset.exampleIdea)}
              >
                <InkIcon name="sparkle" size={12} />
                填入「{currentPreset.shortLabel}」爆款脑洞
              </button>
            </div>
            <textarea
              id="director-idea-textarea"
              className="director-textarea"
              data-testid="director-idea-input"
              rows={3}
              value={idea}
              disabled={generatingBlueprint || committing}
              onChange={(event) => setIdea(event.target.value)}
              placeholder={currentPreset.exampleIdea}
            />

            {(needsProfilePrompt || !hasAnyConfiguredProfile) && (
              <div className="director-profile-warning" role="status">
                <span>尚未配置可用 AI 模型档案，配置后即可一键生成黄金三章与人设方案。</span>
                <button type="button" className="btn btn-primary" onClick={onConfigure}>
                  <InkIcon name="sliders" size={13} />
                  打开模型设置
                </button>
              </div>
            )}

            {error && (
              <div className="error-banner" role="alert">
                {error}
              </div>
            )}

            <div className="director-action-row">
              <span className="director-subtitle">
                当前赛道：{currentPreset.label}（默认目标 {currentPreset.defaultTargetChars.toLocaleString("zh-CN")} 字/章）
              </span>
              <button
                type="button"
                className="btn btn-primary director-primary-cta"
                data-testid="director-generate-blueprint"
                disabled={generatingBlueprint || committing}
                onClick={() => void handleGenerateBlueprint()}
              >
                <InkIcon name="sparkle" size={14} />
                {generatingBlueprint
                  ? "总导演正在排布黄金三章与人设…"
                  : "✨ 一键生成黄金三章 + 主角人设方案"}
              </button>
            </div>
          </div>

          {/* 立项预览卡 */}
          {draftBlueprint !== null && (
            <div className="director-blueprint-preview" data-testid="director-blueprint-preview">
              <div className="director-bp-header">
                <div className="director-bp-title-row">
                  <span className="director-kicker">立项方案预览</span>
                  <h3 className="director-bp-title">《{draftBlueprint.suggestedTitle}》</h3>
                  <button
                    type="button"
                    className="btn btn-ghost director-collapse-btn director-reroll-titles-btn"
                    data-testid="director-reroll-titles"
                    disabled={rerollingTitles || generatingBlueprint || bootstrapping || committing}
                    onClick={() => void handleRerollTitles()}
                  >
                    {rerollingTitles ? "正在换书名简介…" : "🎲 再换 4 套书名简介"}
                  </button>
                </div>
                <p className="director-bp-synopsis">{draftBlueprint.commercialSynopsis}</p>
              </div>

              {draftBlueprint.titleCandidates && draftBlueprint.titleCandidates.length > 0 && (
                <div className="director-title-picker">
                  <h4 className="director-sub-heading">
                    4 套商业切角书名 / 简介（点选即刻切换并保存）
                  </h4>
                  <div className="director-title-grid" role="group" aria-label="4 套爆款书名与简介备选">
                    {draftBlueprint.titleCandidates.slice(0, 4).map((opt, idx) => {
                      const selected =
                        draftBlueprint.suggestedTitle.trim() === opt.title.trim();
                      return (
                        <button
                          key={`${opt.title}-${idx}`}
                          type="button"
                          className="director-title-option"
                          data-testid="director-title-option"
                          aria-pressed={selected}
                          disabled={rerollingTitles || committing}
                          onClick={() => void handleSelectTitleCandidate(opt)}
                        >
                          <span className="director-title-option-top">
                            <span className="director-title-angle">{opt.angleLabel}</span>
                            {selected && <span className="director-title-selected-tag">当前选用</span>}
                          </span>
                          <strong className="director-title-option-name">《{opt.title}》</strong>
                          <span className="director-title-option-synopsis">{opt.synopsis}</span>
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}

              <div className="director-bp-hooks">
                <div className="director-bp-hook-box">
                  <span>⚡ 金手指 / 核心外挂</span>
                  <p>{draftBlueprint.goldenFinger}</p>
                </div>
                <div className="director-bp-hook-box">
                  <span>🎯 商业核心卖点</span>
                  <p>{draftBlueprint.coreSellingPoint}</p>
                </div>
              </div>

              {draftBlueprint.volumeArc && draftBlueprint.volumeArc.length > 0 && (
                <div className="director-volume-arc-section" data-testid="director-volume-arc">
                  <h4 className="director-sub-heading">
                    卷级阶段地图弧光（防百章套路重复 · 换地图升维）
                  </h4>
                  <ol className="director-volume-arc-list">
                    {draftBlueprint.volumeArc.map((stage, idx) => (
                      <li key={`${stage.stageName}-${idx}`} className="director-volume-arc-stage">
                        <div className="director-volume-arc-head">
                          <span className="director-volume-arc-step">{idx + 1}</span>
                          <strong className="director-volume-arc-name">{stage.stageName}</strong>
                          <span className="director-phase-pill">{stage.chapterRange}</span>
                        </div>
                        <div className="director-volume-arc-meta">
                          <span><strong>舞台：</strong>{stage.mapArena}</span>
                          <span><strong>对手：</strong>{stage.bossTarget}</span>
                        </div>
                        {stage.escalationGoal.trim().length > 0 && (
                          <div className="director-volume-arc-goal">{stage.escalationGoal}</div>
                        )}
                      </li>
                    ))}
                  </ol>
                </div>
              )}

              {draftBlueprint.entities.length > 0 && (
                <>
                  <h4 className="director-sub-heading">
                    核心人物与设定卡（共 {draftBlueprint.entities.length} 项 · 隐藏底牌自动隔离不泄底）
                  </h4>
                  <div className="director-entity-grid">
                    {draftBlueprint.entities.map((ent, idx) => (
                      <div key={`${ent.name}-${idx}`} className="director-entity-card">
                        <div className="director-entity-head">
                          <span className="director-entity-name">{ent.name}</span>
                          <span className="director-entity-role">
                            {ent.roleLabel || entityKindLabel(ent.kind)}
                          </span>
                        </div>
                        <div className="director-fact-line">
                          <span className="director-tag-public">明牌</span>
                          <span>{ent.publicSummary}</span>
                        </div>
                        {ent.secretTrumpCard && ent.secretTrumpCard.trim().length > 0 && (
                          <div className="director-fact-line">
                            <span className="director-tag-secret">🔒 隐藏底牌</span>
                            <span>{ent.secretTrumpCard}</span>
                          </div>
                        )}
                        {ent.voiceCatchphrase && ent.voiceCatchphrase.trim().length > 0 && (
                          <div className="director-catchphrase">口癖：「{ent.voiceCatchphrase}」</div>
                        )}
                      </div>
                    ))}
                  </div>
                </>
              )}

              {draftBlueprint.plannedChapters.length > 0 && (
                <>
                  <h4 className="director-sub-heading">
                    黄金三章与首卷章纲（共 {draftBlueprint.plannedChapters.length} 章 · 每章 4 幕爽点分场）
                  </h4>
                  <div className="director-chapter-plan-list">
                    {draftBlueprint.plannedChapters.map((plan) => (
                      <div key={plan.order} className="director-plan-row">
                        <div className="director-plan-row-head">
                          <span className="director-plan-row-title">
                            <span className="director-phase-pill">{plan.phaseLabel || `第 ${plan.order} 章`}</span>
                            <span>第 {plan.order} 章 · {plan.title}</span>
                          </span>
                          <span className="director-beat-chars">约 {plan.targetChars.toLocaleString("zh-CN")} 字</span>
                        </div>
                        <div className="director-plan-meta">
                          <strong>核心爽点：</strong>{plan.corePayoff} · <strong>章末钩子：</strong>{plan.endingHook}
                        </div>
                        {plan.beats.length > 0 && (
                          <div className="director-beat-mini-row">
                            {plan.beats.map((beat) => (
                              <span key={beat.id} className="director-beat-mini" title={beat.actionSummary}>
                                <strong>{beat.phase}</strong>{beat.title}
                              </span>
                            ))}
                          </div>
                        )}
                      </div>
                    ))}
                  </div>
                </>
              )}

              <div className="director-action-row">
                <span className="director-subtitle">
                  {listing.chapters.length > 0
                    ? `确认接管后将同步写入人物设定与隐藏底牌隔离规则${draftBlueprint.referenceDna ? "及拆书文风" : ""}，不改写既有章节。`
                    : `确认立项后将自动写入人物设定、隐藏底牌隔离规则${draftBlueprint.referenceDna ? "与拆书文风" : ""}，并直接打开第一章。`}
                </span>
                <button
                  type="button"
                  className="btn btn-primary director-primary-cta"
                  data-testid="director-commit-blueprint"
                  disabled={committing || generatingBlueprint || bootstrapping}
                  onClick={() => void handleCommit()}
                >
                  {committing
                    ? "正在写入人设与蓝图…"
                    : listing.chapters.length > 0
                      ? "🚀 确认接管 · 同步人设并返回继续写作"
                      : "🚀 确认立项 · 自动建好人设并开写第一章"}
                </button>
              </div>
            </div>
          )}
        </div>
      )}

      {/* 形态 B · 本章 4 幕分场爽点导演卡 */}
      {!collapsed && mode === "chapter" && activeChapter !== null && matchedPlan !== null && (
        <div className="director-panel" data-testid="director-chapter-card">
          {blueprint?.driftNotice != null && matchedPlan.order > blueprint.driftNotice.fromOrder && (
            <div className="director-drift-banner" data-testid="director-drift-banner" role="status">
              <div className="director-drift-copy">
                <strong>⚠️ 剧情偏离提醒（第 {blueprint.driftNotice.fromOrder} 章）</strong>
                <span>{blueprint.driftNotice.reason}</span>
              </div>
              <div className="director-drift-actions">
                <button
                  type="button"
                  className="btn btn-primary director-primary-cta director-next-btn"
                  data-testid="director-cascade-beats"
                  disabled={cascading || drafting || rerolling || adopting}
                  onClick={() => void handleCascadePlannedBeats()}
                >
                  {cascading ? "正在顺延重排后续分场…" : "一键顺延调整后续待写分场"}
                </button>
                <button
                  type="button"
                  className="btn btn-ghost director-collapse-btn"
                  disabled={cascading}
                  onClick={() => void handleDismissDriftNotice()}
                >
                  忽略
                </button>
              </div>
            </div>
          )}

          <div className="director-section-head">
            <div>
              <span className="director-kicker">{matchedPlan.phaseLabel || `第 ${matchedPlan.order} 章`}</span>
              <h2 className="director-title">{activeChapter.title || matchedPlan.title}</h2>
              <div className="director-chapter-meta-badges">
                <span className="director-payoff-badge">🔥 爽点 · {matchedPlan.corePayoff}</span>
                <span className="director-hook-badge">🪝 章末钩子 · {matchedPlan.endingHook}</span>
              </div>
            </div>
            {!isChapterEmpty && !drafting && draftResult === null && (
              <button
                type="button"
                className="btn btn-ghost director-collapse-btn"
                onClick={() => setBeatsExpanded(false)}
              >
                收起细纲
              </button>
            )}
          </div>

          {renderModelRoutingBar()}

          <div className="director-beats-grid">
            {(editableBeats.length > 0 ? editableBeats : matchedPlan.beats).map((beat) => (
              <div key={beat.id} className="director-beat-card">
                <div className="director-beat-card-head">
                  <span className="director-beat-phase">{BEAT_PHASE_LABELS[beat.phase]}</span>
                  <span className="director-beat-chars">约 {beat.targetChars} 字</span>
                </div>
                <input
                  type="text"
                  className="director-beat-title-input"
                  aria-label={`${beat.phase} 幕标题`}
                  value={beat.title}
                  disabled={drafting || rerolling || adopting}
                  onChange={(event) => handleEditBeat(beat.id, "title", event.target.value)}
                  onBlur={() => void persistBeatEdits(editableBeats)}
                />
                <textarea
                  className="director-beat-desc-input"
                  aria-label={`${beat.phase} 幕白话动作描述`}
                  value={beat.actionSummary}
                  disabled={drafting || rerolling || adopting}
                  onChange={(event) => handleEditBeat(beat.id, "actionSummary", event.target.value)}
                  onBlur={() => void persistBeatEdits(editableBeats)}
                />
              </div>
            ))}
          </div>

          {(needsProfilePrompt || !hasAnyConfiguredProfile) && (
            <div className="director-profile-warning" role="status">
              <span>尚未配置可用 AI 模型档案，请先配置模型再按分场成章。</span>
              <button type="button" className="btn btn-primary" onClick={onConfigure}>
                <InkIcon name="sliders" size={13} />
                打开模型设置
              </button>
            </div>
          )}

          {error && (
            <div className="error-banner" role="alert">
              {error}
            </div>
          )}

          <div className="director-controls-bar">
            <div
              className="director-word-targets"
              data-testid="director-word-target"
              role="group"
              aria-label="本章目标字数档位"
            >
              {WORD_TARGET_PRESETS.map((preset) => (
                <button
                  key={preset.chars}
                  type="button"
                  className="director-word-target-btn"
                  data-testid={`director-word-target-${preset.chars}`}
                  data-target-chars={preset.chars}
                  aria-pressed={targetChars === preset.chars}
                  disabled={drafting || refiningMode !== null || adopting}
                  onClick={() => {
                    setTargetChars(preset.chars);
                    void persistBeatEdits(editableBeats, preset.chars);
                  }}
                >
                  {preset.label}
                </button>
              ))}
            </div>

            <div className="director-controls-right">
              <button
                type="button"
                className="btn"
                data-testid="director-reroll-beats"
                disabled={drafting || refiningMode !== null || rerolling || adopting}
                onClick={() => void handleRerollBeats()}
              >
                {rerolling ? "正在重排分场…" : "🎲 换一版分场走向"}
              </button>
              <button
                type="button"
                className="btn btn-primary director-primary-cta"
                data-testid="director-draft-chapter"
                disabled={drafting || refiningMode !== null || rerolling || adopting}
                onClick={() => void handleDraftChapter()}
              >
                {drafting
                  ? "总导演正在分场扩写…"
                  : `🔥 按此分场写出本章（约 ${targetChars.toLocaleString("zh-CN")} 字）`}
              </button>
            </div>
          </div>

          {drafting && draftProgress !== null && (
            <div className="director-streaming-box" role="status" aria-live="polite">
              <div className="director-progress-head">
                <span>{draftProgress.label}</span>
                <span>{draftProgress.wordCount.toLocaleString("zh-CN")} 字</span>
              </div>
              <div className="director-progress-track">
                <div
                  className="director-progress-fill"
                  style={{ width: `${PROGRESS_STAGE_PERCENT[draftProgress.stage]}%` }}
                />
              </div>
              {draftProgress.text.trim().length > 0 && (
                <div className="director-prose-preview">{draftProgress.text}</div>
              )}
            </div>
          )}

          {draftResult !== null && (
            <div className="director-draft-preview" data-testid="director-draft-preview">
              <div className="director-preview-metrics">
                <span className="director-metric-pill">
                  实字数 {countWebNovelWords(draftResult.candidate.text).toLocaleString("zh-CN")} 字
                </span>
                <span
                  className="director-metric-pill"
                  data-tone={draftResult.retention.hook.tier}
                  title={draftResult.retention.hook.advice}
                >
                  章末钩子 · {draftResult.retention.hook.label}
                </span>
                <span
                  className="director-metric-pill"
                  data-tone={
                    draftResult.retention.opening.tier === "gripping"
                      ? "strong"
                      : draftResult.retention.opening.tier === "steady"
                        ? "moderate"
                        : "flat"
                  }
                  title={draftResult.retention.opening.advice}
                >
                  开篇 · {draftResult.retention.opening.label}
                </span>
                {draftResult.autoReforgedHook && (
                  <span className="director-metric-pill director-badge-special" data-testid="director-badge-reforged">
                    ⚡ 主编已自动回炉强断章
                  </span>
                )}
                {draftResult.resumedFromCheckpoint && (
                  <span className="director-metric-pill director-badge-special" data-testid="director-badge-resumed">
                    ⚡ 已从前半场断点续接
                  </span>
                )}
              </div>

              {refiningMode !== null && draftProgress !== null && (
                <div className="director-streaming-box" role="status" aria-live="polite">
                  <div className="director-progress-head">
                    <span>{draftProgress.label}</span>
                    <span>{draftProgress.wordCount.toLocaleString("zh-CN")} 字</span>
                  </div>
                  <div className="director-progress-track">
                    <div
                      className="director-progress-fill"
                      style={{ width: `${PROGRESS_STAGE_PERCENT[draftProgress.stage]}%` }}
                    />
                  </div>
                </div>
              )}

              <div className="director-prose-preview">{draftResult.candidate.text}</div>

              <div className="director-action-row">
                <div className="director-preview-refine-group">
                  <button
                    type="button"
                    className="btn btn-ghost"
                    disabled={adopting || refiningMode !== null}
                    onClick={() => setDraftResult(null)}
                  >
                    丢弃草稿
                  </button>
                  <button
                    type="button"
                    className="btn director-refine-btn"
                    data-testid="director-boost-payoff"
                    disabled={adopting || refiningMode !== null}
                    onClick={() => void handleRefineDraft("amplify_payoff")}
                  >
                    {refiningMode === "amplify_payoff" ? "正在拉狠高潮…" : "🔥 打脸再拉狠一点"}
                  </button>
                  <button
                    type="button"
                    className="btn director-refine-btn"
                    data-testid="director-boost-hook"
                    disabled={adopting || refiningMode !== null}
                    onClick={() => void handleRefineDraft("sharpen_hook")}
                  >
                    {refiningMode === "sharpen_hook" ? "正在重铸钩子…" : "🪝 换个更炸的结尾钩子"}
                  </button>
                </div>
                <button
                  type="button"
                  className="btn btn-primary director-primary-cta"
                  data-testid="director-adopt-chapter"
                  disabled={adopting || refiningMode !== null}
                  onClick={() => void handleAdoptDraft()}
                >
                  {adopting ? "正在采纳并落盘…" : "✅ 采纳落稿并自动同步记忆"}
                </button>
              </div>
            </div>
          )}
        </div>
      )}
    </section>
  );
}
