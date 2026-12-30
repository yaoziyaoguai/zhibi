import { BookMaintenance, type MaintenanceRequest } from "./BookMaintenance.js";
import { BookRail, type RailTab } from "./BookRail.js";
import { FirstChapterEditor } from "./FirstChapterEditor.js";
import { OnboardingPanel, type OnboardingPanelAction } from "./OnboardingGuide.js";
import { ReadingSettings } from "./ReadingSettings.js";
import {
  advanceFirstChapterToEditor,
  clampOnboardingStep,
  consumeFirstChapterHandoff,
  consumeNewBookHandoff,
  isFirstChapterEditorActive,
  isFirstChapterStudioActive,
  loadOnboardingStatus,
  rebindFirstChapterOnReconnect,
  resolveFirstChapterHandoff,
  resolveNewBookHandoff,
  saveOnboardingStatus,
  type FirstChapterGuideState,
  type OnboardingEntry,
  type OnboardingEntryIntent,
  type OnboardingPath,
  type OnboardingStatus,
  type PendingFirstChapterHandoff,
  type PendingNewBookHandoff,
} from "./onboarding-state.js";
import { useCallback, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import {
  BookReadError,
  WorkspaceRpcError,
  type BookChapterSummary,
  type BookCreateChapterRequest,
  type BookDiagnosticEntry,
  type BookEntitySummary,
  type BookFindCutoff,
  type BookFindResult,
  type BookMaintenanceInput, type BookMaintenancePreview,
  type BookPoint,
  type BookQuoteRef,
  type BookReadRef,
  type BookReadResult,
  type BookRecoveryCandidate,
  type BookWorkspaceListing,
  type WorkspacePortClient,
} from "@zhibi/book/client";
import { privateNoteRanges } from "@zhibi/narrative";
import {
  WORKSPACE_PORT_WINDOW_MSG_TYPE,
  type DesktopShellState,
  type OpenBookRequest,
  type WorkspacePortDeliveryPayload,
  type WorkspacePortWindowEnvelope,
} from "../shared/shell-contract.js";
import { ChapterEditor, quoteRange, type ChapterCritiqueAnchor, type ChapterEditorAccess } from "./ChapterEditor.js";
import {
  DAILY_TARGET_PRESETS,
  loadDailyProgress,
  localDateKey,
  observeChapterWordCount,
  recentSevenDayBars,
  saveDailyProgress,
  type DailyProgressState,
} from "./daily-progress.js";
import { ManuscriptImportModal, type ManuscriptImportConfirmPayload } from "./ManuscriptImportModal.js";
import { StyleWorkshopModal } from "./StyleWorkshopModal.js";
import "./editor-flow.css";
import { ChapterSession, errorMessage } from "./chapter-session.js";
import {
  EntityCreatePanel,
  EntityPanel,
  entityKindLabel,
  formatBookPointLabel,
  formatFactTimeline,
  formatForeshadowExcerpt,
} from "./EntityPanel.js";
import { OrphanRecovery, readComparison, type Comparison } from "./RecoveryComparison.js";
import { BookShelf, formatCreateRejection, type ShelfErrorDetail } from "./BookShelf.js";
import { Brand, InkIcon } from "./InkIcon.js";
import { SearchPanel, type QuoteJump } from "./SearchPanel.js";
import { StudioDesk, type StudioOpenSource as Source } from "./StudioDesk.js";
import { StudioImpact } from "./StudioImpact.js";
import { connectBookAndStudio, type StudioClient } from "./studio-client.js";
import { DirectorWorkbench, type DirectorMemoryStatus } from "./DirectorWorkbench.js";
import { autoSealAndSyncChapter, seedBlueprintToBookCodex } from "./director-codex-sync.js";
import "./navigation.css";
import {
  adoptionCreationId,
  buildUntitledBookFolderName,
  detectBlueprintDrift,
  displayDirectorBookTitle,
  exactSpan,
  inheritChapterNumbering,
  locateSpan,
  parentDirectoryOf,
  resolveDirectorProfileIds,
  sameCandidate,
  suggestSubfolderBookDir,
  type ChapterBeatPlan,
  type DirectorDraftResult,
  type HookArchetype,
  type NarrativeCraftMode,
  type OfficialTarget,
  type Polish,
  type StoryDirectorBlueprint,
  type StudioCandidate,
  type WebNovelChannel,
  type WritingTarget,
} from "../shared/studio-contract.js";

interface WorkspaceBinding {
  readonly payload: WorkspacePortDeliveryPayload;
  readonly client: WorkspacePortClient;
  readonly studio: StudioClient;
}

type CaptureScope = "append" | "chapter" | "selection" | "cursor";

const LAST_MENTION_INDEX_WAIT_MS = 2_000;
const LAST_MENTION_INDEX_POLL_MS = 125;

export { entityKindLabel, formatBookPointLabel, formatFactTimeline, formatForeshadowExcerpt };

export async function resolveCreateDirectory(options: {
  readonly dirInput: string;
  readonly guidedIdea?: string;
  readonly pickDirectory: () => Promise<string | null>;
}): Promise<
  | { readonly kind: "ready"; readonly bookDir: string }
  | { readonly kind: "cancelled" }
  | { readonly kind: "error"; readonly message: string }
> {
  const trimmed = options.dirInput.trim();
  if (trimmed.length > 0) return { kind: "ready", bookDir: trimmed };
  if (options.guidedIdea !== undefined) {
    return { kind: "error", message: "请先选一个空文件夹，再新建这本书" };
  }
  const picked = await options.pickDirectory();
  if (picked === null || picked.trim().length === 0) return { kind: "cancelled" };
  return { kind: "ready", bookDir: picked.trim() };
}

export function resolveWorkspaceSplitLayout(state: {
  readonly studioOpen: boolean;
  readonly docked: OfficialTarget | null;
  readonly splitStudio: boolean;
  readonly hasChapter: boolean;
  readonly hasStudio: boolean;
  readonly leavePending: boolean;
  readonly composing: boolean;
}): { readonly companionLayout: boolean; readonly formalStageHidden: boolean } {
  const sideVisible = state.docked !== null || state.splitStudio;
  const companionLayout = state.studioOpen && sideVisible && state.hasChapter;
  const formalStageHidden =
    state.studioOpen &&
    (!sideVisible || !state.hasChapter) &&
    state.hasStudio &&
    !state.leavePending &&
    !state.composing;
  return { companionLayout, formalStageHidden };
}

export function resolveImpactContext(state: {
  readonly activeDoc: BookReadResult | null;
  readonly entities: ReadonlyArray<Pick<BookEntitySummary, "id">>;
  readonly hasChapter: boolean;
  readonly selectedQuote: string | undefined;
}): { readonly initialEntityId: string | undefined; readonly initialQuote: string | undefined } {
  const activeEntityId = state.activeDoc?.kind === "entity" ? state.activeDoc.id : undefined;
  const initialEntityId =
    activeEntityId !== undefined && state.entities.some((item) => item.id === activeEntityId)
      ? activeEntityId
      : undefined;
  const trimmedQuote = state.selectedQuote?.trim() ?? "";
  const initialQuote =
    state.hasChapter && trimmedQuote.length > 0 ? trimmedQuote : undefined;
  return { initialEntityId, initialQuote };
}

export function retainsAllPrivateNoteLines(before: string, after: string): boolean {
  const required = privateNoteRanges(before)
    .map(({ fromU16, toU16 }) => before.slice(fromU16, toU16).replace(/(?:\r\n|[\r\n\u2028\u2029])$/u, ""))
    .filter((line) => line.length > 0);
  if (required.length === 0) return true;
  const remaining = new Map<string, number>();
  for (const { fromU16, toU16 } of privateNoteRanges(after)) {
    const line = after.slice(fromU16, toU16).replace(/(?:\r\n|[\r\n\u2028\u2029])$/u, "");
    if (line.length > 0) remaining.set(line, (remaining.get(line) ?? 0) + 1);
  }
  for (const line of required) {
    const count = remaining.get(line) ?? 0;
    if (count <= 0) return false;
    remaining.set(line, count - 1);
  }
  return true;
}

export function preservesPrivateNoteLines(before: string, range: { readonly from: number; readonly to: number }, replacement: string): boolean {
  const notes = privateNoteRanges(before);
  if (!notes.length) return true;
  const after = before.slice(0, range.from) + replacement + before.slice(range.to);
  const delta = replacement.length - (range.to - range.from);
  const lines = new Map(privateNoteRanges(after).map(({ fromU16, toU16 }) =>
    [fromU16, after.slice(fromU16, toU16).replace(/(?:\r\n|[\r\n\u2028\u2029])$/u, "")]));
  return notes.every(({ fromU16, toU16 }) => {
    if (fromU16 < range.to && range.from < toU16) return false;
    // 两端一起平移，光标在批注换行之后插入时，前一行的终点不动。
    const shift = fromU16 >= range.to ? delta : 0;
    const nextFrom = fromU16 + shift;
    const nextTo = toU16 + shift;
    const original = before.slice(fromU16, toU16);
    const atLineStart = nextFrom === 0 || (/[\r\n\u2028\u2029]/u.test(after[nextFrom - 1]!) &&
      !(after[nextFrom - 1] === "\r" && after[nextFrom] === "\n"));
    return atLineStart && after.slice(nextFrom, nextTo) === original &&
      lines.get(nextFrom) === original.replace(/(?:\r\n|[\r\n\u2028\u2029])$/u, "");
  });
}

export function App() {
  const [shellState, setShellState] = useState<DesktopShellState>({
    recentBooks: [],
    session: { kind: "idle" },
    profiles: [],
  });
  const shelfToggle = useRef<HTMLButtonElement>(null);
  const moreMenuRef = useRef<HTMLDetailsElement>(null);
  const moreMenuTrigger = useRef<HTMLElement>(null);
  const [onboardingPref, setOnboardingPref] = useState<{ readonly status: OnboardingStatus; readonly notice: string }>(() => loadOnboardingStatus());
  const [guideOpen, setGuideOpen] = useState(false);
  const [guideStep, setGuideStep] = useState<0 | 1 | 2>(0);
  const [selectedShelfPath, setSelectedShelfPath] = useState<OnboardingPath | null>(null);
  const [shelfOnboardingReplay, setShelfOnboardingReplay] = useState(false);
  const [shelfGuidedOpen, setShelfGuidedOpen] = useState(false);
  const [pendingHandoff, setPendingHandoff] = useState<PendingNewBookHandoff | PendingFirstChapterHandoff | null>(null);
  const [firstChapter, setFirstChapter] = useState<FirstChapterGuideState | null>(null);
  const [resumableFirstChapter, setResumableFirstChapter] =
    useState<Extract<FirstChapterGuideState, { stage: "studio" }> | null>(null);
  const [onboardingEntry, setOnboardingEntry] = useState<OnboardingEntry | undefined>(undefined);
  const [showStarterExample, setShowStarterExample] = useState(false);
  const [launcherOpen, setLauncherOpen] = useState(true);
  const [dirInput, setDirInput] = useState("");
  const [titleInput, setTitleInput] = useState("");
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState<string | ShelfErrorDetail | null>(null);

  const [listing, setListing] = useState<BookWorkspaceListing | null>(null);
  const [activeDoc, setActiveDoc] = useState<BookReadResult | null>(null);
  const [selectionKey, setSelectionKey] = useState<string | null>(null);
  const [readError, setReadError] = useState<string | null>(null);

  const [client, setClient] = useState<WorkspacePortClient | null>(null);
  const [studio, setStudio] = useState<StudioClient | null>(null);
  const [focused, setFocused] = useState(false);
  const [railCollapsed, setRailCollapsed] = useState(false);
  const [hasSelection, setHasSelection] = useState(false);
  const [selectedQuote, setSelectedQuote] = useState<string | undefined>(undefined);
  const [inlineAiOpen, setInlineAiOpen] = useState(false);
  const [docked, setDocked] = useState<OfficialTarget | null>(null);
  const [splitStudio, setSplitStudio] = useState(false);
  const [creatingEntity, setCreatingEntity] = useState(false);
  const [railTab, setRailTab] = useState<RailTab>("chapters");
  const [collapsedVolumes, setCollapsedVolumes] = useState<ReadonlySet<string>>(() => new Set());
  const [openThreadIds, setOpenThreadIds] = useState<ReadonlySet<string>>(() => new Set());
  const [maintenance, setMaintenance] = useState<MaintenanceRequest | null>(null);
  const [maintenanceNotice, setMaintenanceNotice] = useState<string | { error: string } | null>(null);
  const [maintenanceEpoch, setMaintenanceEpoch] = useState(0);
  useEffect(() => {
    if (typeof maintenanceNotice !== "string") return;
    const clear = setTimeout(() => setMaintenanceNotice(null), 4200);
    return () => clearTimeout(clear);
  }, [maintenanceNotice]);
  const [studioOpen, setStudioOpen] = useState(false);
  const closeStudio = useCallback(() => {
    setStudioOpen(false);
    setSplitStudio(false);
  }, []);
  const [showStudioChapters, setShowStudioChapters] = useState(false);
  const [launchRequest, setLaunchRequest] = useState<{
    id: string;
    source?: Source;
    instruction?: string;
    matrix?: boolean;
    revise?: boolean;
    inlineMode?: "selection" | "cursor";
    polish?: Polish;
    craftMode?: NarrativeCraftMode;
    hookArchetype?: HookArchetype;
    autoSubmit?: boolean;
  }>();
  const [importModalOpen, setImportModalOpen] = useState(false);
  const [importError, setImportError] = useState<string | null>(null);
  const [styleWorkshopOpen, setStyleWorkshopOpen] = useState(false);
  const pendingImportRef = useRef<{ readonly requestedBookDir: string; readonly payload: ManuscriptImportConfirmPayload } | null>(null);
  const [dailyProgress, setDailyProgress] = useState<DailyProgressState>(() => loadDailyProgress());
  const [dailyOpen, setDailyOpen] = useState(false);
  const dailyPopoverRef = useRef<HTMLDivElement>(null);
  const [critiqueAnchors, setCritiqueAnchors] = useState<readonly ChapterCritiqueAnchor[]>([]);
  const [focusOpinionRequest, setFocusOpinionRequest] = useState<{ id: string; opinionId: string }>();
  const [selectedChannel, setSelectedChannel] = useState<WebNovelChannel>("urban_hook");
  const [heroIdeaForDirector, setHeroIdeaForDirector] = useState("");
  const [directorBlueprint, setDirectorBlueprint] = useState<StoryDirectorBlueprint | null>(null);
  const [directorBlueprintLoadedMountId, setDirectorBlueprintLoadedMountId] = useState<string | null>(null);
  const [dismissedTakeoverMountId, setDismissedTakeoverMountId] = useState<string | null>(null);
  const [takeoverBootstrapping, setTakeoverBootstrapping] = useState(false);
  const [directorOverviewOpen, setDirectorOverviewOpen] = useState(false);
  const [directorMemoryStatus, setDirectorMemoryStatus] = useState<DirectorMemoryStatus>({ state: "idle" });
  const lastAdoptedDirectorBodyRef = useRef<Map<string, string>>(new Map());
  const directorBlueprintRef = useRef<StoryDirectorBlueprint | null>(null);
  directorBlueprintRef.current = directorBlueprint;
  const lastCreateContextRef = useRef<{ readonly idea?: string; readonly intent?: OnboardingEntryIntent }>({});

  const mountedBookId = shellState.session.kind === "mounted" ? shellState.session.bookId : null;
  const handleWordCountChange = useCallback((chapterId: string, count: number) => {
    if (!mountedBookId) return;
    setDailyProgress((cur) => {
      const next = observeChapterWordCount(cur, { bookId: mountedBookId, chapterId, count });
      if (next !== cur) saveDailyProgress(next);
      return next;
    });
  }, [mountedBookId]);

  useEffect(() => {
    if (!dailyOpen) return;
    const onPointer = (event: PointerEvent) => {
      if (event.target instanceof Node && !dailyPopoverRef.current?.contains(event.target)) {
        setDailyOpen(false);
      }
    };
    document.addEventListener("pointerdown", onPointer);
    return () => document.removeEventListener("pointerdown", onPointer);
  }, [dailyOpen]);
  const [chapter, setChapter] = useState<ChapterSession | null>(null);
  const composing = useSyncExternalStore(
    useCallback((notify) => chapter?.subscribe(notify) ?? (() => {}), [chapter]),
    () => chapter?.view.composing ?? false,
  );
  const activeChapterBody = useSyncExternalStore(
    useCallback((notify) => chapter?.subscribe(notify) ?? (() => {}), [chapter]),
    () => chapter?.confirmedBody ?? "",
  );
  const activeChapterTitle = useSyncExternalStore(
    useCallback((notify) => chapter?.subscribe(notify) ?? (() => {}), [chapter]),
    () => chapter?.view.title ?? "",
  );
  const activeChapterSha = useSyncExternalStore(
    useCallback((notify) => chapter?.subscribe(notify) ?? (() => {}), [chapter]),
    () => chapter?.view.sha ?? "",
  );
  const [recoveries, setRecoveries] = useState<ReadonlyArray<BookRecoveryCandidate>>([]);
  const [candidate, setCandidate] = useState<BookRecoveryCandidate | null>(null);
  const [orphan, setOrphan] = useState<{ candidate: BookRecoveryCandidate; comparison: Comparison } | null>(null);
  const formalStage = useRef<HTMLElement>(null);
  const readingPosition = useRef<{ session: ChapterSession; seq: number; top: number; y: number | null; anchor?: number; from: number; to: number } | null>(null);
  const pendingWholeChapterTop = useRef<ChapterSession | null>(null);
  function rememberReading() {
    const stage = formalStage.current;
    const access = chapterEditorRef.current;
    const range = access?.readSelection();
    if (!stage?.clientHeight || !studioOpen || !chapter || !docked || !access || !range || chapter.view.composing ||
        (!stage.dataset.freeReading && readingPosition.current?.seq === chapter.view.editSeq)) return;
    const anchor = access.visibleAnchor() ?? range.from;
    readingPosition.current = { session: chapter, seq: chapter.view.editSeq, top: stage.scrollTop,
      y: access.lineTop(anchor), anchor, from: range.from, to: range.to };
  }
  useLayoutEffect(() => {
    const stage = formalStage.current;
    const access = chapterEditorRef.current;
    const resetToTop = pendingWholeChapterTop.current;
    if (!studioOpen && resetToTop !== null && resetToTop === chapter) {
      pendingWholeChapterTop.current = null;
      readingPosition.current = null;
      if (stage) {
        delete stage.dataset.freeReading;
        stage.scrollTop = 0;
        const frame = requestAnimationFrame(() => {
          const range = access?.readSelection();
          if (chapterRef.current === resetToTop && !stage.hidden &&
              (range === undefined || range === null || (range.from === 0 && range.to === 0))) {
            stage.scrollTop = 0;
          }
        });
        return () => cancelAnimationFrame(frame);
      }
      return;
    }
    const saved = readingPosition.current;
    if (!saved || studioOpen && (!docked || saved.anchor === undefined)) return;
    if (!studioOpen) readingPosition.current = null;
    if (stage && !studioOpen) delete stage.dataset.freeReading;
    const restore = () => {
      const range = access?.readSelection();
      if (!access || !stage || chapterRef.current !== saved.session || chapter !== saved.session ||
          chapter.view.editSeq !== saved.seq || range?.from !== saved.from || range.to !== saved.to) return;
      // CM6 只排版可见段落。先落到原滚动区域，再按原句的视口坐标校正折行误差。
      const y = access.lineTop(saved.anchor ?? saved.from);
      stage.scrollTop = y !== null && saved.y !== null ? stage.scrollTop + y - saved.y : saved.top;
    };
    restore();
    const frame = requestAnimationFrame(restore);
    return () => cancelAnimationFrame(frame);
  }, [studioOpen, docked, chapter]);

  const bindingRef = useRef<WorkspaceBinding | null>(null);
  const lastBook = useRef<WorkspacePortDeliveryPayload | null>(null);
  const chapterRef = useRef<ChapterSession | null>(null);
  const chapterEditorRef = useRef<ChapterEditorAccess | null>(null);
  const pendingQuote = useRef<(QuoteJump & { readonly session: ChapterSession }) | null>(null);
  const navigating = useRef(false);
  const mainLeaving = useRef(false);
  const adopting = useRef(false);
  const editorReady = useRef<{ session: ChapterSession; show(editor: ChapterEditorAccess): void } | null>(null);
  const interruptedCreate = useRef<BookCreateChapterRequest | null>(null);

  const isWorkspaceCurrent = useCallback((workspace: WorkspacePortClient) => bindingRef.current?.client === workspace, []);
  const registerChapterEditor = useCallback((editor: ChapterEditorAccess) => {
    chapterEditorRef.current = editor;
    if (editorReady.current?.session === editor.session) editorReady.current.show(editor);
    const jump = pendingQuote.current;
    if (jump?.session === editor.session && chapterRef.current === editor.session && jump.isCurrent()) {
      jump.onNotice(editor.selectQuote(jump.hit));
    }
    return () => {
      if (chapterEditorRef.current === editor) chapterEditorRef.current = null;
    };
  }, []);

  async function refreshRecoveries() {
    const binding = bindingRef.current;
    if (binding === null) return;
    try {
      const found = await binding.client.listRecoveries();
      if (bindingRef.current === binding) setRecoveries(found.filter((item) => item.status !== "saved"));
    } catch (error) {
      if (bindingRef.current === binding) setReadError(errorMessage(error));
    }
  }

  function showDocument(doc: BookReadResult | null, key: string | null, workspace: WorkspacePortClient | null, jump?: QuoteJump) {
    chapterRef.current?.dispose();
    setHasSelection(false);
    setSelectedQuote(undefined);
    setInlineAiOpen(false);
    const nextChapter = doc?.kind === "chapter" && workspace !== null
      ? new ChapterSession(doc, workspace, () => void refreshRecoveries(), (title) => {
          setListing((previous) => previous === null ? null : {
            ...previous,
            chapters: previous.chapters.map((item) => item.id === doc.id ? { ...item, title } : item),
          });
        }) : null;
    chapterRef.current = nextChapter;
    pendingQuote.current = nextChapter !== null && jump !== undefined ? { ...jump, session: nextChapter } : null;
    setChapter(nextChapter);
    setActiveDoc(doc);
    setSelectionKey(key);
    setCreatingEntity(false);
    setCandidate(null);
    setOrphan(null);
    return nextChapter;
  }

  function waitForEditor(session: ChapterSession): Promise<ChapterEditorAccess> {
    const ready = chapterEditorRef.current;
    if (ready?.session === session) return Promise.resolve(ready);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        editorReady.current = null;
        reject(new Error("等待目标章节编辑器就绪超时。"));
      }, 5_000);
      editorReady.current = { session, show(editor) { clearTimeout(timer); editorReady.current = null; resolve(editor); } };
    });
  }

  useEffect(() => {
    function detach() {
      const binding = bindingRef.current;
      bindingRef.current = null;
      pendingQuote.current = null;
      pendingWholeChapterTop.current = null;
      chapterRef.current?.disconnect();
      binding?.studio.dispose();
      setClient(null);
      setStudio(null);
      setDocked(null);
      setSplitStudio(false);
      setCreatingEntity(false);
      setSelectedQuote(undefined);
      setInlineAiOpen(false);
      setMaintenance(null);
      setMaintenanceNotice(null);
    }

    function applyShellState(next: DesktopShellState) {
      setShellState(next);
      if (next.session.kind === "mounted") return;
      detach();
      const current = chapterRef.current;
      if (next.session.kind === "reconnecting" || (current?.needsProtection && !current.view.frozen)) return;
      lastBook.current = null;
      interruptedCreate.current = null;
      setListing(null);
      setRecoveries([]);
      setReadError(null);
      setOnboardingEntry(undefined);
      setShowStarterExample(false);
      setFirstChapter(null);
      setResumableFirstChapter(null);
      setGuideOpen(false);
      setDirectorBlueprint(null);
      setDirectorBlueprintLoadedMountId(null);
      setDismissedTakeoverMountId(null);
      setTakeoverBootstrapping(false);
      setDirectorOverviewOpen(false);
      setDirectorMemoryStatus({ state: "idle" });
      lastAdoptedDirectorBodyRef.current.clear();
      showDocument(null, null, null);
      if (next.session.kind === "diagnostic") {
        mainLeaving.current = false;
        setShelfGuidedOpen(false);
        setLauncherOpen(false);
      }
    }

    async function handlePort(port: MessagePort, payload: WorkspacePortDeliveryPayload) {
      const previous = lastBook.current;
      const sameBook = payload.isReconnect && previous?.realBookRoot === payload.realBookRoot && previous.bookId === payload.bookId;
      const current = chapterRef.current;
      if (payload.isReconnect && !sameBook && current?.needsProtection) {
        port.close();
        setReadError("重新挂载的书库身份不同，原编辑现场保持离线，未重送保存。");
        return;
      }
      detach();
      if (!sameBook) {
        interruptedCreate.current = null;
        setListing(null);
        setRecoveries([]);
        setStudioOpen(false);
        setSplitStudio(false);
        setCreatingEntity(false);
        setSelectedQuote(undefined);
        setInlineAiOpen(false);
        setRailTab("chapters");
        setCollapsedVolumes(new Set());
        setOpenThreadIds(new Set());
        setFocused(false);
        setRailCollapsed(false);
        setShowStudioChapters(false);
        setLaunchRequest(undefined);
        setOnboardingEntry(undefined);
        setShowStarterExample(false);
        setSelectedShelfPath(null);
        setShelfOnboardingReplay(false);
        setShelfGuidedOpen(false);
        setGuideOpen(false);
        setDirectorBlueprint(null);
        setDirectorBlueprintLoadedMountId(null);
        setDismissedTakeoverMountId(null);
        setTakeoverBootstrapping(false);
        setDirectorOverviewOpen(false);
        setDirectorMemoryStatus({ state: "idle" });
        lastAdoptedDirectorBodyRef.current.clear();
        showDocument(null, null, null);
        mainLeaving.current = false;
      }
      setResumableFirstChapter(null);
      setFirstChapter((prev) =>
        rebindFirstChapterOnReconnect(prev, { sameBook, nextMountId: payload.mountId }),
      );
      const connectedPorts = connectBookAndStudio(port, payload.mountId);
      const connected = connectedPorts.book;
      const binding = { client: connected, studio: connectedPorts.studio, payload };
      bindingRef.current = binding;
      lastBook.current = payload;
      try {
        const nextListing = await connected.list();
        if (bindingRef.current !== binding) return;
        if (!sameBook && pendingImportRef.current !== null && nextListing.chapters.length === 0 &&
            nextListing.diagnostics.length === 0 && nextListing.entities.length === 0 && nextListing.book.volumes[0]) {
          const pending = pendingImportRef.current;
          pendingImportRef.current = null;
          const batch = pending.payload;
          const volId = nextListing.book.volumes[0].id;
          let firstCreatedId: string | null = null;
          let importedCount = 0;
          let importFailure: string | null = null;
          setMaintenanceNotice(`正在导入「${batch.bookTitle}」（共 ${batch.chapters.length} 章）…`);
          try {
            for (let i = 0; i < batch.chapters.length; i += 1) {
              if (bindingRef.current !== binding) return;
              const item = batch.chapters[i]!;
              const created = await connected.createChapter({
                mountId: payload.mountId,
                saveId: `imp_create_${crypto.randomUUID()}`,
                volumeId: volId,
                title: item.title,
                editSeq: 1,
              });
              if (created.status !== "saved") {
                importFailure = `导入第 ${i + 1} 章《${item.title}》失败：${created.message}`;
                break;
              }
              // createChapter 落盘后须刷新一次目录索引，否则紧随其后的 read({ id }) 会在旧缓存快照中报 UNKNOWN_DOCUMENT_ID。
              await connected.list();
              if (bindingRef.current !== binding) return;
              const disk = await connected.read({ id: created.chapterId });
              if (disk.kind === "chapter" && item.body.length > 0) {
                const head = disk.rawText.endsWith("\n") ? disk.rawText : `${disk.rawText}\n`;
                const saved = await connected.save({
                  mountId: payload.mountId,
                  saveId: `imp_save_${crypto.randomUUID()}`,
                  chapterId: disk.id,
                  editSeq: 2,
                  expectedFileHash: disk.fileHashHex,
                  expectedCheckoutToken: disk.checkoutToken,
                  target: {
                    rawText: `${head}${item.body}`,
                    hasBom: disk.hasBom,
                  },
                });
                if (saved.status !== "saved") {
                  importFailure = `写入第 ${i + 1} 章正文失败：${saved.message}`;
                  break;
                }
              }
              importedCount += 1;
              if (firstCreatedId === null) firstCreatedId = created.chapterId;
            }
          } catch (importErr) {
            importFailure = `导入「${batch.bookTitle}」中断：${errorMessage(importErr)}`;
          } finally {
            if (bindingRef.current === binding) {
              const refreshed = await connected.list().catch(() => nextListing);
              if (bindingRef.current === binding) {
                setListing(refreshed);
                setClient(connected);
                setStudio(connectedPorts.studio);
                setDirectorBlueprint(null);
                setDirectorBlueprintLoadedMountId(payload.mountId);
                setLauncherOpen(false);
                setActionError(null);
                if (importFailure !== null) {
                  setReadError(importFailure);
                  setMaintenanceNotice({ error: importFailure });
                } else {
                  setReadError(null);
                  setMaintenanceNotice(`已完成导入「${batch.bookTitle}」，共 ${importedCount} 章。`);
                }
                const targetChapterId = firstCreatedId ?? refreshed.chapters[0]?.id ?? null;
                if (targetChapterId) {
                  const firstDoc = await connected.read({ id: targetChapterId }).catch(() => null);
                  if (bindingRef.current === binding && firstDoc?.kind === "chapter") {
                    showDocument(firstDoc, `id:${firstDoc.id}`, connected);
                  }
                }
              }
            }
          }
          return;
        }
        setListing(nextListing);
        setClient(connected);
        setStudio(connectedPorts.studio);
        if (!sameBook) lastAdoptedDirectorBodyRef.current.clear();
        void connectedPorts.studio.getBlueprint?.().then((bp) => {
          if (bindingRef.current === binding) {
            setDirectorBlueprint(bp ?? null);
            setDirectorBlueprintLoadedMountId(payload.mountId);
          }
        }).catch(() => {
          if (bindingRef.current === binding) {
            setDirectorBlueprintLoadedMountId(payload.mountId);
          }
        });
        // 冷开书库时从「总导演成章记录」恢复各章最近一次采纳正文基线，确保冷开后手改仍能触发偏离提醒。
        void connectedPorts.studio.listTopics?.().then(async (topics) => {
          if (bindingRef.current !== binding) return;
          const directorSummary = topics.find((t) => t.title === "总导演成章记录");
          if (directorSummary === undefined) return;
          const fullTopic = await connectedPorts.studio.readTopic(directorSummary.id);
          if (bindingRef.current !== binding) return;
          for (const adoption of fullTopic.adoptions) {
            const matchedCand = fullTopic.candidates.find(
              (c) => c.ref.id === adoption.candidate.id && c.ref.version === adoption.candidate.version,
            );
            if (matchedCand !== undefined) {
              lastAdoptedDirectorBodyRef.current.set(adoption.chapterId, matchedCand.text);
            }
          }
        }).catch(() => {});
        if (!sameBook && nextListing.chapters.length === 0 && nextListing.book.volumes.length > 0 &&
            nextListing.diagnostics.length === 0 && nextListing.entities.length === 0) {
          setStudioOpen(true);
          setShowStudioChapters(true);
        }
        setLauncherOpen(false);
        setActionError(null);
        setReadError(null);
        if (sameBook && current !== null) {
          current.reconnect(payload.mountId, connected);
          await current.checkDisk(connected, (disk) => showDocument(disk, `id:${disk.id}`, connected));
        } else {
          const first = nextListing.chapters[0];
          if (first !== undefined) {
            const doc = await connected.read({ id: first.id });
            if (bindingRef.current !== binding) return;
            if (chapterRef.current === null && !navigating.current && !mainLeaving.current) {
              showDocument(doc, `id:${first.id}`, connected);
            }
          }
        }
        if (bindingRef.current !== binding) return;
        void refreshRecoveries();
        if (interruptedCreate.current !== null) {
          setReadError("上次新建未收到回执；可在同一卷再次点新建以核对，不会重复创建同一请求。");
        }
      } catch (error) {
        if (bindingRef.current === binding) setReadError(errorMessage(error));
      }
    }

    const onWindowMessage = (ev: MessageEvent) => {
      if (ev.source !== window) return;
      const data = ev.data as Partial<WorkspacePortWindowEnvelope> | null;
      if (!data || data.type !== WORKSPACE_PORT_WINDOW_MSG_TYPE || !data.payload) return;
      const port = ev.ports[0];
      if (port) void handlePort(port, data.payload);
    };

    const onFocus = () => {
      const current = chapterRef.current;
      const binding = bindingRef.current;
      if (current === null || binding === null || adopting.current) return;
      void current.checkDisk(binding.client, (disk) => {
        if (chapterRef.current === current && !navigating.current && !mainLeaving.current) {
          showDocument(disk, `id:${disk.id}`, binding.client);
        }
      }).catch((error: unknown) => setReadError(errorMessage(error)));
    };

    let receivedState = false;
    let alive = true;
    const offSession = window.zhibiShell.onSessionState((next) => {
      receivedState = true;
      applyShellState(next);
    });
    const offLeave = window.zhibiShell.onLeaveRequest(async () => {
      if (navigating.current || adopting.current) return false;
      mainLeaving.current = true;
      const current = chapterRef.current;
      if (current?.needsProtection) closeStudio();
      return current === null || await current.prepareLeave();
    }, () => {
      mainLeaving.current = false;
      chapterRef.current?.releaseLeave();
    });
    window.addEventListener("message", onWindowMessage);
    window.addEventListener("focus", onFocus);
    void window.zhibiShell.getState().then((initial) => {
      if (alive && !receivedState) applyShellState(initial);
    });

    return () => {
      alive = false;
      offSession();
      offLeave();
      window.removeEventListener("message", onWindowMessage);
      window.removeEventListener("focus", onFocus);
      detach();
      chapterRef.current?.dispose();
    };
  }, []);

  useEffect(() => {
    const onPointerDown = (event: PointerEvent) => {
      const menu = moreMenuRef.current;
      if (!menu?.open) return;
      if (event.target instanceof Node && menu.contains(event.target)) return;
      menu.open = false;
    };
    document.addEventListener("pointerdown", onPointerDown);
    return () => document.removeEventListener("pointerdown", onPointerDown);
  }, []);

  function closeMoreMenu() {
    if (moreMenuRef.current) moreMenuRef.current.open = false;
  }

  function updateOnboardingStatus(nextStatus: Exclude<OnboardingStatus, "pending">) {
    const result = saveOnboardingStatus(nextStatus);
    setOnboardingPref({ status: nextStatus, notice: "" });
    if (!result.saved) setMaintenanceNotice({ error: result.notice });
  }

  function handleSkipOnboarding() {
    updateOnboardingStatus("skipped");
    setSelectedShelfPath(null);
    setShelfOnboardingReplay(false);
    setShelfGuidedOpen(false);
    setPendingHandoff(null);
    setFirstChapter(null);
    setResumableFirstChapter(null);
    setShowStarterExample(false);
    setGuideOpen(false);
  }

  const practicingFirstChapter = (shellState.session.kind === "idle" && shelfGuidedOpen) ||
    firstChapter !== null || (pendingHandoff !== null && "idea" in pendingHandoff);

  function handleFinishOnboarding() {
    if (practicingFirstChapter) {
      setGuideOpen(false);
      return;
    }
    updateOnboardingStatus("completed");
    setShelfOnboardingReplay(false);
    setShowStarterExample(false);
    setGuideOpen(false);
  }

  function handleOpenGuide(initialStep?: number) {
    setGuideStep(clampOnboardingStep(initialStep ?? 0));
    setGuideOpen(true);
  }

  function handleToggleGuide() {
    if (!guideOpen) setGuideStep(0);
    setGuideOpen((open) => !open);
  }

  useEffect(() => {
    if (pendingHandoff === null) return;
    const currentSession = shellState.session;
    const context = {
      sessionKind: currentSession.kind,
      sessionBookDir: currentSession.kind === "mounted" || currentSession.kind === "reconnecting"
        ? currentSession.bookDir : undefined,
      sessionMountId: currentSession.kind === "mounted" ? currentSession.mountId : undefined,
      listingMountId: listing?.mountId,
      chapterCount: listing?.chapters.length,
    };
    if ("idea" in pendingHandoff) {
      const { active, nextPending } = consumeFirstChapterHandoff({ ...context, pending: pendingHandoff });
      setPendingHandoff(nextPending);
      if (active === null) return;
      setFirstChapter(active);
      setHeroIdeaForDirector(active.idea);
      setResumableFirstChapter(null);
      setOnboardingEntry(undefined);
      setShowStarterExample(false);
      setSelectedShelfPath(null);
      setShelfOnboardingReplay(false);
      // 携带灵感新建的空白书默认直达「爆款网文总导演立项舱」，不再被旧侧栏全屏盖住；作者仍可随时切去自由伴写台。
      setStudioOpen(false);
      setShowStudioChapters(false);
      return;
    } else {
      const { entry, nextPending } = consumeNewBookHandoff({ ...context, pending: pendingHandoff });
      setPendingHandoff(nextPending);
      if (entry === null) return;
      setOnboardingEntry({ id: crypto.randomUUID(), intent: entry });
      setShowStarterExample(true);
      updateOnboardingStatus("completed");
    }
    setSelectedShelfPath(null);
    setShelfOnboardingReplay(false);
    setStudioOpen(true);
    setShowStudioChapters(true);
  }, [pendingHandoff, shellState.session, listing]);

  async function handlePickDirectory() {
    setActionError(null);
    try {
      const picked = await window.zhibiShell.pickDirectory();
      if (picked !== null) setDirInput(picked);
      return picked;
    } catch (error) {
      setActionError(errorMessage(error));
      return null;
    }
  }

  async function openBook(request: OpenBookRequest, guidedIdea?: string, guidedIntent?: OnboardingEntryIntent): Promise<{ ok: boolean; errorMessage?: string }> {
    const isGuided = typeof guidedIdea === "string" && guidedIdea.trim().length > 0;
    const shelfPath = !isGuided && shellState.session.kind === "idle" ? selectedShelfPath : null;
    setGuideOpen(false);
    setBusy(true);
    setActionError(null);
    try {
      const res = await window.zhibiShell.openBook(request);
      let errText: string | undefined;
      if (!res.ok && res.reason !== "leave_cancelled") {
        const formatted = res.reason === "create_rejected"
          ? formatCreateRejection(res.rejection, res.message)
          : res.message;
        setActionError(formatted);
        errText = typeof formatted === "string" ? formatted : `${formatted.summary}${formatted.guidance ? `（${formatted.guidance}）` : ""}`;
      }
      if (res.ok && request.mode === "new") {
        setTitleInput("");
        setShelfOnboardingReplay(false);
        setShelfGuidedOpen(false);
        setResumableFirstChapter(null);
        const canonicalDir = res.state.session.kind === "mounted" || res.state.session.kind === "reconnecting"
          ? res.state.session.bookDir
          : request.bookDir;
        if (isGuided) setSelectedShelfPath(null);
        const handoff = { mode: request.mode, ok: res.ok, bookDir: canonicalDir };
        setPendingHandoff(isGuided
          ? resolveFirstChapterHandoff({
              ...handoff,
              idea: guidedIdea,
              ...(guidedIntent !== undefined ? { intent: guidedIntent } : {}),
            })
          : resolveNewBookHandoff({ ...handoff, selectedPath: shelfPath }));
      } else {
        setPendingHandoff(null);
        if (res.ok) {
          setSelectedShelfPath(null);
          setShelfOnboardingReplay(false);
          setShelfGuidedOpen(false);
          setResumableFirstChapter(null);
        }
      }
      return { ok: res.ok, errorMessage: errText };
    } catch (error) {
      setPendingHandoff(null);
      const msg = errorMessage(error);
      setActionError(msg);
      return { ok: false, errorMessage: msg };
    } finally {
      setBusy(false);
    }
  }

  function suggestRecentBookSubfolder(rawTitle: string): string | null {
    const recentFirst = shellState.recentBooks[0];
    if (!recentFirst) return null;
    const parent = parentDirectoryOf(recentFirst.bookDir);
    if (parent.length === 0) return null;
    const effectiveFolder = rawTitle.trim() || buildUntitledBookFolderName();
    return suggestSubfolderBookDir(parent, effectiveFolder, "新作品");
  }

  async function handleHeroCreate(idea: string, intent: OnboardingEntryIntent) {
    pendingImportRef.current = null;
    setHeroIdeaForDirector(idea);
    lastCreateContextRef.current = { idea, intent };
    const trimmedDir = dirInput.trim();
    const title = titleInput.trim();
    const autoDir = trimmedDir.length === 0 ? suggestRecentBookSubfolder(title) : null;
    const targetDir = trimmedDir.length > 0 ? trimmedDir : (autoDir ?? await handlePickDirectory());
    if (targetDir === null || targetDir.trim().length === 0) return;
    await openBook(
      { mode: "new", bookDir: targetDir.trim(), title: title || "未命名新书" },
      idea,
      intent,
    );
  }

  async function handleOpenExisting(directory: string) {
    pendingImportRef.current = null;
    const target = directory.trim() || await handlePickDirectory();
    if (target === null) return;
    await openBook({ mode: "existing", bookDir: target });
  }

  async function handleCreateNew(guidedIdea?: string) {
    pendingImportRef.current = null;
    if (guidedIdea !== undefined && guidedIdea.trim().length > 0) {
      setHeroIdeaForDirector(guidedIdea);
      lastCreateContextRef.current = { idea: guidedIdea };
    } else {
      lastCreateContextRef.current = {};
    }
    const title = titleInput.trim();
    if (dirInput.trim().length === 0 && guidedIdea !== undefined) {
      const autoDir = suggestRecentBookSubfolder(title);
      if (autoDir !== null) {
        await openBook(
          { mode: "new", bookDir: autoDir, title: title || "未命名新书" },
          guidedIdea,
        );
        return;
      }
    }
    const resolved = await resolveCreateDirectory({
      dirInput,
      guidedIdea,
      pickDirectory: handlePickDirectory,
    });
    if (resolved.kind === "cancelled") return;
    if (resolved.kind === "error") {
      setActionError(resolved.message);
      return;
    }
    await openBook(
      {
        mode: "new",
        bookDir: resolved.bookDir,
        ...(title.length > 0 ? { title } : guidedIdea !== undefined ? { title: "未命名新书" } : {}),
      },
      guidedIdea,
    );
  }

  async function handleAutoSubfolderCreate(baseDir: string, idea?: string, intent?: OnboardingEntryIntent) {
    pendingImportRef.current = null;
    const effectiveIdea = idea?.trim() || lastCreateContextRef.current.idea;
    const effectiveIntent = intent ?? lastCreateContextRef.current.intent;
    if (effectiveIdea) setHeroIdeaForDirector(effectiveIdea);
    const title = titleInput.trim();
    const subfolder = suggestSubfolderBookDir(baseDir, title || buildUntitledBookFolderName(), "新作品");
    setDirInput(subfolder);
    await openBook(
      {
        mode: "new",
        bookDir: subfolder,
        ...(title.length > 0 ? { title } : effectiveIdea ? { title: "未命名新书" } : {}),
      },
      effectiveIdea,
      effectiveIntent,
    );
  }

  async function handleConfirmImport(payload: ManuscriptImportConfirmPayload) {
    const targetDir = await handlePickDirectory();
    if (targetDir === null || targetDir.trim().length === 0) return;
    const trimmedDir = targetDir.trim();
    setImportError(null);
    pendingImportRef.current = { requestedBookDir: trimmedDir, payload };
    const result = await openBook({
      mode: "new",
      bookDir: trimmedDir,
      title: payload.bookTitle,
    });
    if (!result.ok) {
      pendingImportRef.current = null;
      setImportError(result.errorMessage ?? "所选目录无法新建作品，请另选一个空文件夹。");
      return;
    }
    setImportModalOpen(false);
  }

  async function handleRefreshListing() {
    const binding = bindingRef.current;
    if (binding === null) return;
    setReadError(null);
    try {
      const nextListing = await binding.client.list();
      if (bindingRef.current === binding) {
        setListing(nextListing);
        if (nextListing.chapters.length > 0) setResumableFirstChapter(null);
      }
    } catch (error) {
      if (bindingRef.current === binding) setReadError(errorMessage(error));
    }
    void refreshRecoveries();
  }

  async function navigate(action: (binding: WorkspaceBinding) => Promise<void>, reportError: (message: string) => void = setReadError) {
    if (navigating.current || mainLeaving.current || adopting.current) return;
    const binding = bindingRef.current;
    if (binding === null) return;
    navigating.current = true;
    const previous = chapterRef.current;
    setReadError(null);
    try {
      if (previous !== null && !(await previous.prepareLeave())) return;
      if (bindingRef.current !== binding) return;
      // 离开当前章时仅执行纯本地手改偏离检测并落盘至本机 studio.json（零云端请求）
      const activeBp = directorBlueprintRef.current;
      const baseline = previous !== null ? lastAdoptedDirectorBodyRef.current.get(previous.document.id) : undefined;
      if (previous !== null && baseline !== undefined && activeBp !== null && previous.confirmedBody !== baseline) {
        const chapterOrder =
          activeBp.plannedChapters.find((p) => p.chapterId === previous.document.id)?.order ??
          (() => {
            const idx = listing?.chapters.findIndex((c) => c.id === previous.document.id) ?? -1;
            return idx >= 0 ? idx + 1 : 0;
          })();
        if (chapterOrder > 0) {
          const drift = detectBlueprintDrift({
            chapterId: previous.document.id,
            chapterOrder,
            chapterBody: previous.confirmedBody,
            baselineAdoptedBody: baseline,
            blueprint: activeBp,
          });
          if (drift !== null) {
            lastAdoptedDirectorBodyRef.current.set(previous.document.id, previous.confirmedBody);
            const bpWithDrift: StoryDirectorBlueprint = {
              ...activeBp,
              driftNotice: drift,
              updatedAt: Date.now(),
            };
            try {
              const persisted = await binding.studio.saveBlueprint(bpWithDrift);
              if (bindingRef.current === binding && persisted !== null) {
                directorBlueprintRef.current = persisted;
                setDirectorBlueprint(persisted);
              }
            } catch {
              // 蓝图落盘失败时不伪装已持久化状态
            }
          }
        }
      }
      if (bindingRef.current === binding) await action(binding);
    } catch (error) {
      if (bindingRef.current === binding) reportError(errorMessage(error));
    } finally {
      previous?.releaseLeave();
      navigating.current = false;
    }
  }

  async function findLastMention(entityId: string, indexWasReady: boolean, isCurrent: () => boolean): Promise<BookFindResult | null> {
    const binding = bindingRef.current;
    if (binding === null || navigating.current || mainLeaving.current || !isCurrent()) return null;
    const source = chapterRef.current;
    const editor = chapterEditorRef.current;
    if (source === null || editor?.session !== source) throw new Error("请先定位章节正文。");
    const cursor = editor.readCursor();
    if (cursor === null) throw new Error("请先确认或取消输入法组字，再查最后提及。");
    const { editSeq, sha } = source.view;
    const verifyCursor = (expectedHash?: string) => {
      if (!isCurrent()) return false;
      if (chapterRef.current === source && chapterEditorRef.current === editor && !navigating.current && !mainLeaving.current) {
        const live = editor.readCursor();
        const current = source.view;
        if (live?.doc === cursor.doc && live.head === cursor.head && current.editSeq === editSeq &&
            (expectedHash === undefined || (current.sha === expectedHash && current.issue === null))) return true;
      }
      throw new Error("阅读位置或正式稿已变化，请重新查找。");
    };

    // 光标坐标必须对应已收到正式耐久回执的同一份正文。
    const saved = await source.flush();
    if (!verifyCursor()) return null;
    if (!saved) throw new Error("请先将当前稿保存为正式稿，再查最后提及。");
    const cutoff: BookFindCutoff = { chapterId: source.document.id, fileHashHex: source.view.sha, offsetU16: cursor.head };
    if (indexWasReady && cutoff.fileHashHex !== sha) {
      const deadline = performance.now() + LAST_MENTION_INDEX_WAIT_MS;
      for (;;) {
        const status = await binding.client.find({ kind: "status" });
        if (!verifyCursor(cutoff.fileHashHex)) return null;
        if (status.progress.state === "ready") break;
        if (status.progress.state === "unavailable" || performance.now() >= deadline) return status;
        await new Promise<void>((resolve) => setTimeout(resolve, LAST_MENTION_INDEX_POLL_MS));
        if (!verifyCursor(cutoff.fileHashHex)) return null;
      }
    }
    const found = await binding.client.find({ kind: "lastMention", entityId, cutoff });
    return verifyCursor(cutoff.fileHashHex) ? found : null;
  }

  async function jumpToQuote({ hit, isCurrent, onNotice }: QuoteJump) {
    if (navigating.current || mainLeaving.current || !isCurrent()) return;
    const previous = chapterRef.current;
    const inCurrentChapter = previous?.document.id === hit.chapterId;
    const selectInEditor = () => {
      const editor = chapterEditorRef.current;
      onNotice(editor !== null && editor.session === previous ? editor.selectQuote(hit) : "编辑器尚未就绪，请稍后再试。");
    };
    if (inCurrentChapter && previous.needsProtection) {
      selectInEditor();
      return;
    }
    const canJump = () => isCurrent() && !mainLeaving.current;
    let selectAfterLeave = false;
    await navigate(async (binding) => {
      if (!canJump()) return;
      const doc = await binding.client.read({ id: hit.chapterId });
      if (!canJump() || chapterRef.current !== previous) return;
      if (doc.kind !== "chapter") throw new Error("引用的章节已不可用。");
      const range = quoteRange(doc.body, hit);
      if (typeof range === "string") {
        onNotice(range);
        return;
      }
      if (inCurrentChapter && doc.fileHashHex === previous.view.sha) {
        selectAfterLeave = true;
        return;
      }
      showDocument(doc, `id:${doc.id}`, binding.client, { hit, isCurrent: canJump, onNotice });
    }, (message) => {
      if (canJump()) onNotice(message);
    });
    if (selectAfterLeave && chapterRef.current === previous && canJump()) selectInEditor();
  }

  async function captureWritingTarget(scope: CaptureScope, volumeId: string, title: string): Promise<WritingTarget> {
    const binding = bindingRef.current;
    if (binding === null || listing === null || navigating.current || mainLeaving.current || adopting.current) {
      throw new Error("请先打开书库并结束当前切换操作。");
    }
    const current = chapterRef.current;
    const access = chapterEditorRef.current;
    const selection = access?.readSelection();
    const verify = () => {
      if (bindingRef.current !== binding || chapterRef.current !== current || navigating.current || mainLeaving.current) {
        throw new Error("阅读位置已变化，请重新选择写作目标。");
      }
    };
    if (current !== null) {
      if (current.view.composing) throw new Error("请先确认或取消输入法组字。");
      if (!(await current.flush())) throw new Error("请先将当前编辑保存到正式稿，再准备创作任务。");
    }
    verify();
    if (scope === "append") {
      const volume = listing.book.volumes.find((item) => item.id === volumeId);
      if (volume === undefined) throw new Error("请先选择已登记的卷。");
      const predecessor = listing.chapters.findLast((item) => item.volumeIndex <= volume.index);
      const named = title.trim();
      const append = { kind: "append" as const, volumeId, volumeTitle: volume.title,
        title: named || `第 ${listing.chapters.filter((item) => item.volumeId === volumeId).length + 1} 章`,
        ...(named === "" ? {} : { authorTitle: true as const }) };
      if (predecessor === undefined) return { ...append, previous: null };
      const previous = await binding.client.read({ id: predecessor.id });
      verify();
      if (previous.kind !== "chapter" || previous.checkoutToken === null || previous.hasOrderConflict) {
        throw new Error("卷末前章或 Git 检出无法确认，请核对目录。");
      }
      return { ...append, previous: { chapterId: previous.id, fileHashHex: previous.fileHashHex, checkoutToken: previous.checkoutToken, title: previous.title } };
    }
    if (current === null || access?.session !== current || selection === undefined || selection === null) throw new Error("请先打开目标章节正文。");
    if (scope === "selection" && selection.from === selection.to) throw new Error("请在正文中圈选要使用的文字。");
    const official = await binding.client.read({ id: current.document.id });
    verify();
    const live = access.readSelection();
    if (official.kind !== "chapter" || official.checkoutToken === null || official.fileHashHex !== current.view.sha || live?.doc !== selection.doc ||
        (scope !== "chapter" && (live.from !== selection.from || live.to !== selection.to || live.head !== selection.head))) {
      throw new Error("正式稿或选区已变化，请重新核对。");
    }
    if (!studioOpen && formalStage.current) {
      delete formalStage.current.dataset.freeReading;
      readingPosition.current = { session: current, seq: current.view.editSeq, top: formalStage.current.scrollTop,
        y: access.lineTop(selection.from), from: selection.from, to: selection.to };
    }
    return { kind: "chapter", chapterId: official.id, fileHashHex: official.fileHashHex, checkoutToken: official.checkoutToken,
      title: official.title, editSessionId: current.id, editSeq: current.view.editSeq,
      span: scope === "selection" ? exactSpan(official.body, selection.from, selection.to) : null,
      ...(scope === "cursor" ? { cursor: selection.head } : {}) };
  }

  function beginMaintenance(action: BookMaintenanceInput | { kind: "plant" } | { kind: "resolve"; id: string }) {
    const binding = bindingRef.current;
    const current = chapterRef.current;
    if (!binding || !listing || navigating.current || mainLeaving.current || adopting.current) return;
    setReadError(null);
    setMaintenanceNotice(null);
    const seq = current?.view.editSeq;
    const hash = current?.view.sha;
    const access = chapterEditorRef.current;
    const quote = action.kind === "plant" || action.kind === "resolve" ? access?.readSelection() : null;
    const { mountId } = listing;
    function check(plan?: BookMaintenancePreview) {
      if (bindingRef.current !== binding || chapterRef.current !== current || navigating.current || mainLeaving.current ||
          current?.view.editSeq !== seq || current?.view.sha !== hash || plan && plan.mountId !== mountId) {
        throw new Error("书稿或编辑位置已变，请重新打开预览。");
      }
      if (current && (current.needsProtection || !current.view.connected || current.view.state === "saving")) {
        throw new Error("当前章节尚未保存或有冲突，请先处理正式稿。");
      }
      if (quote) {
        const now = access?.readSelection();
        if (now?.doc !== quote.doc || now.from !== quote.from || now.to !== quote.to) throw new Error("选区已变，请重新圈选正式原句。");
      }
      const affected = current && plan?.chapters.find((item) => item.chapterId === current.document.id);
      if (affected && affected.fileHashHex !== hash) throw new Error("正在阅读的章与磁盘版本不同，请核对后重新预览。");
    }
    try {
      check();
      let input: BookMaintenanceInput;
      let title = "";
      if (action.kind === "plant" || action.kind === "resolve") {
        if (!current || !quote || access?.session !== current || quote.from === quote.to) {
          throw new Error("请先在正式稿中选中" + (action.kind === "plant" ? "埋下伏笔" : "回收伏笔") + "的原句。");
        }
        const span = exactSpan(quote.doc.toString(), quote.from, quote.to);
        const at = { chapter: current.document.id, after: span.quote,
          ...(span.prefix && { prefix: span.prefix }), ...(span.suffix && { suffix: span.suffix }) };
        input = action.kind === "plant" ? { kind: "plant", note: "", at } : { kind: "resolve", id: action.id, at };
        title = "《" + current.view.title + "》";
      } else input = action;
      if ("id" in action) title += listing.book.foreshadows.find((item) => item.id === action.id)?.note ?? "";
      setMaintenance({ input, title,
        async preview(next) {
          check();
          const plan = await binding.client.previewMaintenance(next);
          check(plan);
          return plan;
        },
        async apply(next: BookMaintenanceInput, plan: BookMaintenancePreview) {
          check(plan);
          if (adopting.current || !plan.canApply || !plan.token) throw new Error("请先重新核对本次影响。");
          adopting.current = true;
          let saved = false;
          try {
            if (current && !await current.prepareLeave()) throw new Error("正式稿仍在编辑，请先保存。");
            check(plan);
            const receipt = await binding.client.applyMaintenance(next, plan.token);
            if (receipt.mountId !== mountId || bindingRef.current !== binding) throw new Error("书库连接已变化，请重开核对文件。");
            if (receipt.status !== "saved") throw new Error(receipt.message);
            saved = true;
            setMaintenanceEpoch((value) => value + 1);
            const changed = current && receipt.files.find((entry) => entry.relPath === current.document.relPath);
            const fresh = await binding.client.list();
            if (bindingRef.current !== binding) return;
            setListing(fresh);
            if (changed && current) {
              const doc = await binding.client.read({ id: current.document.id });
              if (bindingRef.current !== binding) return;
              if (doc.kind !== "chapter" || changed.beforeHashHex !== hash || doc.fileHashHex !== changed.fileHashHex ||
                  access?.session !== current || chapterRef.current !== current) throw new Error("章节已被再次更改。");
              access.acceptNewOrder(doc);
              setActiveDoc(doc);
            }
            setMaintenanceNotice(next.kind === "move" ? "同卷章序已更新" :
              next.kind === "plant" ? "伏笔已登记" : next.kind === "resolve" ? "已标记回收" : "已撤销回收");
          } catch (error) {
            if (!saved) throw error;
            if (bindingRef.current === binding) {
              const message = "已写入，刷新时发现变动，请核对原件。" + errorMessage(error);
              current?.flagExternal(message);
              setReadError(message);
            }
          } finally {
            current?.releaseLeave();
            adopting.current = false;
          }
        },
      });
    } catch (error) {
      setMaintenanceNotice({ error: errorMessage(error) });
    }
  }

  async function adoptWritingCandidate(topicId: string, candidateVersion: StudioCandidate): Promise<string> {
    const binding = bindingRef.current;
    if (binding === null || navigating.current || mainLeaving.current || adopting.current) throw new Error("请等当前操作完成后再采用。");
    const original = chapterRef.current;
    const target = candidateVersion.target;
    const isFirstChapterAppend =
      target.kind === "append" &&
      target.previous === null &&
      (listing?.chapters.length ?? 0) === 0;
    if (target.kind === "chapter" && original?.document.id !== target.chapterId) {
      await handleRead({ id: target.chapterId }, `id:${target.chapterId}`);
      throw new Error("候选仍属于原目标章。请核对该章后再次选择采用。");
    }
    adopting.current = true;
    try {
      let session = original;
      if (target.kind === "append") {
        if (original?.needsProtection) closeStudio();
        if (original !== null && !(await original.prepareLeave())) throw new Error("已保留原章编辑，请在原章处理后再采用。");
        if (bindingRef.current !== binding) throw new Error("书库已断开，候选可在重开后继续处理。");
        const created = await binding.client.createChapter({ mountId: binding.payload.mountId, volumeId: target.volumeId,
          title: candidateVersion.title, saveId: adoptionCreationId(candidateVersion.ref), editSeq: 1,
          ...(candidateVersion.scene.pov == null ? {} : { pov: candidateVersion.scene.pov }),
          ...(candidateVersion.scene.worldAsOf === undefined ? {} : { worldAsOf: candidateVersion.scene.worldAsOf }),
          ...(candidateVersion.scene.styleId === undefined ? {} : { styleId: candidateVersion.scene.styleId }),
        }, { kind: "create", topicId, candidate: candidateVersion.ref });
        if (created.status !== "saved") throw new Error(created.message);
        const next = await binding.client.list();
        const disk = await binding.client.read({ id: created.chapterId });
        if (bindingRef.current !== binding) throw new Error("书库已断开，请重开核对已创建的章节。");
        if (disk.kind !== "chapter" || created.fileHashHex !== disk.fileHashHex || disk.body.length !== 0) {
          throw new Error("空章基线已变化，当前候选仍保留。");
        }
        setListing(next);
        session = showDocument(disk, `id:${disk.id}`, binding.client);
      }
      if (session === null || session.view.composing || !(await session.flush())) {
        closeStudio();
        throw new Error("请先完成当前章节的编辑和保存。");
      }
      const access = await waitForEditor(session);
      const disk = await binding.client.read({ id: session.document.id });
      const live = access.readSelection();
      if (bindingRef.current !== binding || chapterRef.current !== session || disk.kind !== "chapter" || disk.checkoutToken === null ||
          session.view.unsaved || session.view.issue !== null || disk.fileHashHex !== session.view.sha || live === null || live.doc.toString() !== disk.body) {
        throw new Error("正式稿已变化，请打开原章核对后再采用。候选仍保留。");
      }
      let from = 0;
      let to = disk.body.length;
      let insert = candidateVersion.text;
      if (target.kind === "chapter") {
        if (target.checkoutToken !== disk.checkoutToken) throw new Error("Git 检出已变化，请重新核对候选。");
        const unchanged = target.fileHashHex === disk.fileHashHex;
        if (candidateVersion.replacement === null) {
          if (!unchanged) throw new Error("整章基线已有新编辑。请比较当前正文和候选后再写。");
          if (!retainsAllPrivateNoteLines(disk.body, candidateVersion.text)) {
            throw new Error("原章包含私密批注，整章采用须保留原有私密批注行，或改用选区/分段对比采用。");
          }
        } else {
          insert = candidateVersion.replacement;
          if (target.span !== null) {
            if (!unchanged) throw new Error("选区对应的正式稿基线已变化，请比较原文并重新圈选。");
            const range = locateSpan(disk.body, target.span, true);
            if (range === null || privateNoteRanges(disk.body).some((note) => note.fromU16 < range.to && range.from < note.toU16)) {
              throw new Error("选区已有改动、落入私密批注或位置不唯一。请比较原文并重新圈选。");
            }
            ({ from, to } = range);
          } else {
            if (!unchanged || target.cursor === undefined) throw new Error("续写光标已变化，请重新捕获。");
            from = to = target.cursor;
          }
          if (!preservesPrivateNoteLines(disk.body, { from, to }, insert)) {
            throw new Error("替换结果破坏了相邻私密批注的行首边界，请调整选区或保留换行。");
          }
        }
      }
      if (disk.body.slice(from, to) === insert) throw new Error("当前正式稿已包含同样的文字。");
      const accepted: OfficialTarget = { kind: "chapter", chapterId: disk.id, title: disk.title, fileHashHex: disk.fileHashHex,
        checkoutToken: disk.checkoutToken, editSessionId: session.id, editSeq: session.view.editSeq,
        span: candidateVersion.replacement !== null && from < to ? exactSpan(disk.body, from, to) : null };
      if (from === 0 && to === disk.body.length) {
        readingPosition.current = null;
        pendingWholeChapterTop.current = session;
      } else {
        pendingWholeChapterTop.current = null;
      }
      access.applyWritingChange({ from, to, insert });
      const receipt = await session.saveStudioAdoption({ kind: "save", candidate: candidateVersion.ref, topicId, target: accepted });
      const topic = await binding.studio.readTopic(topicId);
      if (!topic.adoptions.some((item) => item.saveId === receipt.saveId && item.editSeq === receipt.editSeq &&
          item.fileHashHex === receipt.targetHashHex && item.chapterId === disk.id && sameCandidate(item.candidate, candidateVersion.ref))) {
        throw new Error("正式稿已保存，创作记录的采纳关联仍待核对。");
      }
      setResumableFirstChapter(null);
      if (isFirstChapterAppend) {
        setFirstChapter((prev) =>
          advanceFirstChapterToEditor(prev, {
            mountId: binding.payload.mountId,
            chapterId: disk.id,
            source: "adopted",
            isFirstChapterAppend: true,
          }),
        );
      }
      return disk.id;
    } finally {
      if (target.kind === "append") original?.releaseLeave();
      adopting.current = false;
    }
  }

  async function showStudioSource(source: Source, revise?: string) {
    const binding = bindingRef.current;
    closeStudio();
    const from = source.from ?? 0;
    const span = { from, to: source.to ?? from + source.quote.length, quote: source.quote,
      prefix: source.prefix ?? "", suffix: source.suffix ?? "" };
    if (chapterRef.current?.document.id !== source.chapter) await handleRead({ id: source.chapter }, `id:${source.chapter}`);
    const current = chapterRef.current;
    if (current?.document.id !== source.chapter || bindingRef.current !== binding) return;
    const access = await waitForEditor(current);
    if (chapterRef.current !== current || bindingRef.current !== binding) return;
    if (revise !== undefined && (current.view.unsaved || current.view.sha !== source.fileHashHex)) {
      throw new Error("正式稿已变化，请保存后重新预演影响。");
    }
    const notice = access.selectSpan(span, {
      fileHashHex: source.fileHashHex, opinionId: source.opinionId, exact: source.from !== undefined,
    });
    setReadError(notice);
    if (notice === null && revise !== undefined) {
      setLaunchRequest({ id: crypto.randomUUID(), instruction: revise, revise: true });
      setStudioOpen(true);
    }
  }

  function openSource(source: Source, revise?: string) {
    void showStudioSource(source, revise).catch((error: unknown) => setReadError(errorMessage(error)));
  }

  function handleOpenHunkDiff(cand: StudioCandidate, label: string): boolean {
    const editor = chapterEditorRef.current;
    const current = chapterRef.current;
    if (
      !editor?.openHunkReview ||
      current === null ||
      cand.target.kind !== "chapter" ||
      cand.target.chapterId !== current.document.id
    ) {
      return false;
    }
    let proposedBody = cand.text;
    if (cand.replacement !== null) {
      const liveSelection = editor.readSelection();
      const currentBody = liveSelection?.doc.toString() ?? current.document.body;
      if (cand.target.span !== null) {
        const range = locateSpan(currentBody, cand.target.span, false);
        if (range === null) return false;
        proposedBody = currentBody.slice(0, range.from) + cand.replacement + currentBody.slice(range.to);
      } else if (cand.target.cursor !== undefined && cand.target.cursor <= currentBody.length) {
        proposedBody = currentBody.slice(0, cand.target.cursor) + cand.replacement + currentBody.slice(cand.target.cursor);
      } else {
        return false;
      }
    }
    const opened = editor.openHunkReview(proposedBody, label);
    if (opened) {
      setSplitStudio(true);
      setStudioOpen(true);
    }
    return opened;
  }

  async function traceSource(anchor: BookPoint | BookQuoteRef, discuss: boolean) {
    const binding = bindingRef.current;
    if (binding === null) return;
    if ("edge" in anchor) {
      handleReadById(anchor.chapter);
      return;
    }
    try {
      const doc = await binding.client.read({ id: anchor.chapter });
      if (bindingRef.current !== binding) return;
      if (doc.kind !== "chapter" || doc.hasOrderConflict) throw new Error("线索的来源章或顺序待复核。");
      const quote = "after" in anchor ? anchor.after : anchor.quote;
      const span = { from: 0, to: quote.length, quote, prefix: anchor.prefix ?? "", suffix: anchor.suffix ?? "" };
      const range = locateSpan(doc.body, span, false);
      if (range === null) throw new Error("这条线索的原句已变化或位置不唯一，请重新圈选。");
      const source = { chapter: doc.id, fileHashHex: doc.fileHashHex, quote, prefix: span.prefix, suffix: span.suffix };
      if (discuss) {
        setLaunchRequest({ id: crypto.randomUUID(), source });
        setStudioOpen(true);
      } else await showStudioSource(source);
    } catch (error) {
      if (bindingRef.current === binding) { closeStudio(); setReadError(errorMessage(error)); }
    }
  }

  function triggerBackgroundMemorySync(
    chapterId: string,
    listingSnapshot: BookWorkspaceListing,
    blueprintOverride?: StoryDirectorBlueprint | null,
  ) {
    const binding = bindingRef.current;
    const activeBlueprint = blueprintOverride !== undefined ? blueprintOverride : directorBlueprintRef.current;
    const { writerProfileId } = resolveDirectorProfileIds(
      shellState.profilesCorrupt ? [] : shellState.profiles,
      activeBlueprint?.modelRouting,
    );
    if (binding === null || writerProfileId === null) return;
    const matchedIdx = listingSnapshot.chapters.findIndex((item) => item.id === chapterId);
    const matchedPlanOrder = activeBlueprint?.plannedChapters.find((plan) => plan.chapterId === chapterId)?.order;
    const chapterOrder = matchedPlanOrder ?? (matchedIdx >= 0 ? matchedIdx + 1 : undefined);
    const baselineAdoptedBody = lastAdoptedDirectorBodyRef.current.get(chapterId);
    setDirectorMemoryStatus({ state: "syncing", chapterId });
    void autoSealAndSyncChapter({
      studioClient: binding.studio,
      bookClient: binding.client,
      listing: listingSnapshot,
      chapterId,
      profileId: writerProfileId,
      blueprint: activeBlueprint,
      ...(chapterOrder !== undefined ? { chapterOrder } : {}),
      ...(baselineAdoptedBody !== undefined ? { baselineAdoptedBody } : {}),
    }).then(async (result) => {
      if (bindingRef.current !== binding) return;
      setDirectorMemoryStatus({
        state: "synced",
        chapterId,
        syncedCount: result.syncedCount,
        oneLiner:
          result.warnings.length > 0
            ? `${result.seal.oneLiner}（注意：${result.warnings[0]}）`
            : result.seal.oneLiner,
      });
      if (result.warnings.length > 0) {
        setMaintenanceNotice({
          error: `后台记忆同步有 ${result.warnings.length} 条提示：${result.warnings[0]}`,
        });
      }
      if (result.driftNotice !== null && activeBlueprint !== null) {
        const latestBp = (await binding.studio.getBlueprint().catch(() => null)) ?? activeBlueprint;
        if (bindingRef.current === binding && latestBp !== null) {
          const bpWithDrift: StoryDirectorBlueprint = {
            ...latestBp,
            driftNotice: result.driftNotice,
            updatedAt: Date.now(),
          };
          try {
            const persisted = await binding.studio.saveBlueprint(bpWithDrift);
            if (bindingRef.current === binding && persisted !== null) {
              directorBlueprintRef.current = persisted;
              setDirectorBlueprint(persisted);
            }
          } catch (saveErr) {
            if (bindingRef.current === binding) {
              setMaintenanceNotice({ error: `剧情偏离提醒未能持久化：${errorMessage(saveErr)}` });
            }
          }
        }
      }
      const freshListing = await binding.client.list().catch(() => null);
      if (bindingRef.current === binding && freshListing !== null) {
        setListing(freshListing);
      }
    }).catch((cause: unknown) => {
      if (bindingRef.current !== binding) return;
      setDirectorMemoryStatus({
        state: "error",
        chapterId,
        message: errorMessage(cause),
      });
    });
  }

  async function seedTakeoverCodexInBackground(
    binding: WorkspaceBinding,
    currentListing: BookWorkspaceListing,
    bootstrapped: StoryDirectorBlueprint,
  ): Promise<number> {
    const firstChapterId = currentListing.chapters[0]?.id;
    if (!firstChapterId || bootstrapped.entities.length === 0) return 0;
    const seedResult = await seedBlueprintToBookCodex({
      client: binding.client,
      listing: currentListing,
      chapterId: firstChapterId,
      blueprint: bootstrapped,
    }).catch(() => ({ seededEntities: 0, seededFacts: 0, styleSaved: false, warnings: [] }));
    if (bindingRef.current !== binding) return 0;
    if (seedResult.seededEntities > 0 || seedResult.seededFacts > 0 || seedResult.styleSaved) {
      const freshListing = await binding.client.list().catch(() => null);
      if (bindingRef.current === binding && freshListing !== null) {
        setListing(freshListing);
      }
    }
    return seedResult.seededEntities;
  }

  function handleDirectorBlueprintChange(nextBp: StoryDirectorBlueprint | null) {
    const prevBp = directorBlueprintRef.current;
    directorBlueprintRef.current = nextBp;
    setDirectorBlueprint(nextBp);

    const binding = bindingRef.current;
    if (binding === null || listing === null || nextBp === null) return;

    // 若当前打开的是刚物化但尚未写正文的空章，且计划标题确实发生变更，则安全同步空章章题（绝不触碰已有正文或 %% 批注，回读时严核 editSeq）
    const cur = chapterRef.current;
    if (
      cur !== null &&
      cur.confirmedBody.length === 0 &&
      !cur.needsProtection &&
      !cur.view.unsaved &&
      !cur.view.composing
    ) {
      const matched = nextBp.plannedChapters.find((plan) => plan.chapterId === cur.document.id);
      const prevMatched = prevBp?.plannedChapters.find((plan) => plan.chapterId === cur.document.id);
      const titleChanged = prevMatched === undefined || prevMatched.title !== matched?.title;
      if (titleChanged && matched !== undefined && matched.title.trim().length > 0) {
        const otherTitles = listing.chapters.filter((c) => c.id !== cur.document.id).map((c) => c.title);
        const desiredTitle = inheritChapterNumbering(otherTitles, matched.order, matched.title);
        if (desiredTitle.length > 0 && desiredTitle !== cur.document.title) {
          cur.confirm({ ...cur.initialText, title: desiredTitle, rawBody: cur.confirmedBody });
          const expectedSeq = cur.view.editSeq;
          void cur.flush().then(async (ok) => {
            if (!ok || bindingRef.current !== binding || chapterRef.current !== cur) return;
            if (cur.view.editSeq !== expectedSeq || cur.confirmedBody.length !== 0 || cur.view.unsaved || cur.view.composing || cur.needsProtection) {
              return;
            }
            const fresh = await binding.client.read({ id: cur.document.id }).catch(() => null);
            if (
              bindingRef.current === binding &&
              chapterRef.current === cur &&
              cur.view.editSeq === expectedSeq &&
              cur.confirmedBody.length === 0 &&
              !cur.view.unsaved &&
              !cur.view.composing &&
              !cur.needsProtection &&
              fresh?.kind === "chapter" &&
              fresh.body.length === 0 &&
              fresh.fileHashHex === cur.view.sha
            ) {
              showDocument(fresh, `id:${fresh.id}`, binding.client);
            }
          });
        }
      }
    }
  }

  async function handleQuickTakeoverManuscript() {
    const binding = bindingRef.current;
    if (binding === null || listing === null || takeoverBootstrapping) return;
    const { plannerProfileId } = resolveDirectorProfileIds(
      shellState.profilesCorrupt ? [] : shellState.profiles,
    );
    if (plannerProfileId === null) {
      setDirectorOverviewOpen(true);
      openProfileWindow();
      return;
    }
    setTakeoverBootstrapping(true);
    setReadError(null);
    try {
      const bootstrapped = await binding.studio.bootstrapBlueprintFromManuscript({
        channel: selectedChannel,
        profileId: plannerProfileId,
      });
      if (bindingRef.current !== binding) return;
      directorBlueprintRef.current = bootstrapped;
      setDirectorBlueprint(bootstrapped);
      setDirectorOverviewOpen(true);
      const seededCount = await seedTakeoverCodexInBackground(binding, listing, bootstrapped);
      if (bindingRef.current !== binding) return;
      setMaintenanceNotice(
        seededCount > 0
          ? `已通读现有章节、同步 ${seededCount} 项人物设定并续排后 3 章分场，请确认或直接切去写作。`
          : "已通读现有章节并反推总导演蓝图与后 3 章分场，请确认或直接切去写作。",
      );
    } catch (cause) {
      if (bindingRef.current === binding) {
        setMaintenanceNotice({ error: `反推接管失败：${errorMessage(cause)}` });
      }
    } finally {
      if (bindingRef.current === binding) setTakeoverBootstrapping(false);
    }
  }

  async function handleCommitDirectorBlueprint(nextBlueprint: StoryDirectorBlueprint) {
    const binding = bindingRef.current;
    if (binding === null || listing === null) {
      throw new Error("当前书库尚未就绪，请稍后再试。");
    }
    const firstVolume = listing.book.volumes[0];
    if (firstVolume === undefined) {
      throw new Error("当前书库缺少可用卷目录，无法创建第一章。");
    }
    const hadExistingChapters = listing.chapters.length > 0;
    let workingListing = listing;
    let firstChapterId = listing.chapters[0]?.id ?? null;
    const firstPlan = nextBlueprint.plannedChapters[0];
    if (firstChapterId === null) {
      const ch1Title = inheritChapterNumbering(
        listing.chapters.map((ch) => ch.title),
        firstPlan?.order ?? 1,
        firstPlan?.title || "开篇",
      );
      const created = await binding.client.createChapter({
        mountId: binding.payload.mountId,
        volumeId: firstVolume.id,
        title: ch1Title,
        saveId: crypto.randomUUID(),
        editSeq: 1,
      });
      if (created.status !== "saved") {
        throw new Error(created.message);
      }
      workingListing = await binding.client.list();
      if (bindingRef.current !== binding) return;
      firstChapterId = created.chapterId;
    }

    const seedResult = await seedBlueprintToBookCodex({
      client: binding.client,
      listing: workingListing,
      chapterId: firstChapterId,
      blueprint: nextBlueprint,
    });
    if (bindingRef.current !== binding) return;

    const linkedBlueprint: StoryDirectorBlueprint = {
      ...nextBlueprint,
      plannedChapters: nextBlueprint.plannedChapters.map((plan, idx) =>
        plan.chapterId
          ? plan
          : idx === 0 && plan.order === 1
            ? { ...plan, chapterId: firstChapterId }
            : plan,
      ),
      updatedAt: Date.now(),
    };
    const savedBlueprint = await binding.studio.saveBlueprint(linkedBlueprint);
    if (bindingRef.current !== binding) return;

    const refreshedListing = await binding.client.list();
    if (bindingRef.current !== binding) return;

    setDirectorBlueprint(savedBlueprint ?? linkedBlueprint);
    setDirectorOverviewOpen(false);
    setListing(refreshedListing);
    setResumableFirstChapter(null);
    setRailTab("chapters");
    closeStudio();

    if (!hadExistingChapters || chapterRef.current === null) {
      const firstDoc = await binding.client.read({ id: firstChapterId });
      if (bindingRef.current !== binding) return;
      showDocument(firstDoc, `id:${firstChapterId}`, binding.client);
    }
    const seedSummary = hadExistingChapters
      ? `已接管本书并同步写入 ${seedResult.seededEntities} 项设定${seedResult.styleSaved ? "与拆书文风" : ""}。`
      : `已立项并写入 ${seedResult.seededEntities} 项设定${seedResult.styleSaved ? "与拆书文风" : ""}，开始撰写第一章。`;
    setMaintenanceNotice(seedResult.warnings.length > 0 ? { error: `${seedSummary}（注意：${seedResult.warnings[0]}）` } : seedSummary);
  }

  async function handleMaterializePlannedChapter(plan: ChapterBeatPlan) {
    const binding = bindingRef.current;
    if (binding === null || listing === null) return;
    const existingById = plan.chapterId ? listing.chapters.find((ch) => ch.id === plan.chapterId) : undefined;
    const narrativeCandidate = !plan.chapterId ? listing.chapters[plan.order - 1] : undefined;
    const alreadyClaimed =
      narrativeCandidate !== undefined &&
      (directorBlueprintRef.current?.plannedChapters.some((p) => p.chapterId === narrativeCandidate.id) ?? false);
    const existing = existingById ?? (!alreadyClaimed ? narrativeCandidate : undefined);
    if (existing !== undefined) {
      setDirectorOverviewOpen(false);
      handleReadById(existing.id);
      return;
    }
    const targetVolume = listing.book.volumes.at(-1) ?? listing.book.volumes[0];
    if (targetVolume === undefined) return;
    const chapterTitle = inheritChapterNumbering(
      listing.chapters.map((ch) => ch.title),
      plan.order,
      plan.title,
    );
    await navigate(async (b) => {
      const created = await b.client.createChapter({
        mountId: b.payload.mountId,
        volumeId: targetVolume.id,
        title: chapterTitle,
        saveId: crypto.randomUUID(),
        editSeq: 1,
      });
      if (created.status !== "saved") {
        throw new Error(created.message);
      }
      let nextListing = await b.client.list();
      const latestBp = directorBlueprintRef.current;
      // 跳点未来章节后再回补靠前章节时，按蓝图章序自动上移归位，保证磁盘目录顺序与计划章序一致。
      if (
        latestBp !== null &&
        typeof b.client.previewMaintenance === "function" &&
        typeof b.client.applyMaintenance === "function"
      ) {
        const orderByChapterId = new Map<string, number>();
        for (const item of latestBp.plannedChapters) {
          if (item.chapterId) orderByChapterId.set(item.chapterId, item.order);
        }
        for (let step = 0; step < nextListing.chapters.length; step += 1) {
          const volChs = nextListing.chapters.filter((ch) => ch.volumeId === targetVolume.id);
          const curIdx = volChs.findIndex((ch) => ch.id === created.chapterId);
          if (curIdx <= 0) break;
          const prevCh = volChs[curIdx - 1]!;
          const prevPlanOrder = orderByChapterId.get(prevCh.id);
          if (prevPlanOrder === undefined || prevPlanOrder <= plan.order) break;
          const moveInput = { kind: "move" as const, chapterId: created.chapterId, direction: "up" as const };
          const preview = await b.client.previewMaintenance(moveInput);
          if (!preview.canApply || !preview.token) break;
          const receipt = await b.client.applyMaintenance(moveInput, preview.token);
          if (receipt.status !== "saved") break;
          nextListing = await b.client.list();
        }
      }
      const doc = await b.client.read({ id: created.chapterId });
      if (bindingRef.current !== b) return;
      if (latestBp !== null) {
        const updatedBp: StoryDirectorBlueprint = {
          ...latestBp,
          plannedChapters: latestBp.plannedChapters.map((item) =>
            item.order === plan.order ? { ...item, chapterId: created.chapterId } : item,
          ),
          updatedAt: Date.now(),
        };
        try {
          const persisted = await b.studio.saveBlueprint(updatedBp);
          if (bindingRef.current === b && persisted !== null) {
            directorBlueprintRef.current = persisted;
            setDirectorBlueprint(persisted);
          }
        } catch {
          // 章节已安全落盘但章纲持久化失败：绝不伪装内存状态已持久化绑定。
        }
      }
      setListing(nextListing);
      setRailTab("chapters");
      setCollapsedVolumes((prev) => {
        if (!prev.has(targetVolume.id)) return prev;
        const next = new Set(prev);
        next.delete(targetVolume.id);
        return next;
      });
      setDirectorOverviewOpen(false);
      closeStudio();
      showDocument(doc, `id:${created.chapterId}`, b.client);
    });
  }

  async function handleAdoptDirectorDraft(result: DirectorDraftResult, plan: ChapterBeatPlan) {
    const binding = bindingRef.current;
    if (binding === null) throw new Error("当前书库尚未连接，请稍后重试。");
    const adoptedChapterId = await adoptWritingCandidate(result.topicId, result.candidate);
    if (bindingRef.current !== binding) return;
    lastAdoptedDirectorBodyRef.current.set(adoptedChapterId, result.candidate.text);

    let nextBlueprint = directorBlueprintRef.current;
    let blueprintSaveError: string | null = null;
    if (nextBlueprint !== null) {
      const updated: StoryDirectorBlueprint = {
        ...nextBlueprint,
        plannedChapters: nextBlueprint.plannedChapters.map((item) =>
          item.order === plan.order
            ? { ...plan, chapterId: adoptedChapterId, status: "drafted" }
            : item,
        ),
        updatedAt: Date.now(),
      };
      try {
        const persisted = await binding.studio.saveBlueprint(updated);
        if (bindingRef.current === binding && persisted !== null) {
          nextBlueprint = persisted;
          directorBlueprintRef.current = persisted;
          setDirectorBlueprint(persisted);
        }
      } catch (saveErr) {
        blueprintSaveError = errorMessage(saveErr);
      }
    }

    const refreshedListing = await binding.client.list().catch(() => listing);
    if (bindingRef.current !== binding) return;
    if (refreshedListing !== null) {
      setListing(refreshedListing);
      if (nextBlueprint === null || nextBlueprint.autoMemoryEnabled) {
        triggerBackgroundMemorySync(adoptedChapterId, refreshedListing, nextBlueprint);
      }
    }
    setMaintenanceNotice(
      blueprintSaveError !== null
        ? { error: `正文已安全采纳落盘，但章纲状态暂未更新（${blueprintSaveError}）。` }
        : "已采纳落稿，正在后台同步本章时间线与人物设定。",
    );
  }

  async function handleAdvanceToNextPlannedChapter(currentOrder: number) {
    const binding = bindingRef.current;
    if (binding === null || listing === null) return;
    const nextOrder = currentOrder + 1;
    const existingPlan = directorBlueprint?.plannedChapters.find((item) => item.order === nextOrder);
    if (existingPlan !== undefined) {
      await handleMaterializePlannedChapter(existingPlan);
      return;
    }
    const { plannerProfileId } = resolveDirectorProfileIds(
      shellState.profilesCorrupt ? [] : shellState.profiles,
      directorBlueprint?.modelRouting,
    );
    if (plannerProfileId === null) {
      setMaintenanceNotice({ error: "已到达当前章纲末尾，请先配置可用 AI 模型以续排后续章节。" });
      openProfileWindow();
      return;
    }
    const extended = await binding.studio.regenerateChapterBeats({
      order: nextOrder,
      twistHint: "紧接上一章章末钩子，自动续排后 3 章剧情推进与爽点高潮",
      profileId: plannerProfileId,
    });
    if (bindingRef.current !== binding) return;
    setDirectorBlueprint(extended);
    const nextPlan =
      extended.plannedChapters.find((item) => item.order === nextOrder) ??
      extended.plannedChapters.find((item) => !item.chapterId && item.order > currentOrder);
    if (nextPlan !== undefined) {
      await handleMaterializePlannedChapter(nextPlan);
    }
  }

  function handleRead(ref: BookReadRef, key: string) {
    return navigate(async (binding) => {
      const doc = await binding.client.read(ref);
      if (bindingRef.current === binding) showDocument(doc, key, binding.client);
    });
  }

  function handleReadById(id: string) {
    closeStudio();
    if (chapterRef.current?.document.id === id) return;
    void handleRead({ id }, `id:${id}`);
  }

  function handleStartCreateEntity() {
    void navigate(async () => {
      closeStudio();
      showDocument(null, null, null);
      setRailTab("entities");
      setCreatingEntity(true);
    });
  }

  async function handleEntityFactSaved(entityId: string) {
    const binding = bindingRef.current;
    if (binding === null) return;
    setReadError(null);
    try {
      const [nextListing, doc] = await Promise.all([
        binding.client.list(),
        binding.client.read({ id: entityId }),
      ]);
      if (bindingRef.current !== binding) return;
      setListing(nextListing);
      setRailTab("entities");
      showDocument(doc, `id:${entityId}`, binding.client);
      setMaintenanceNotice("设定已保存");
    } catch (error) {
      if (bindingRef.current === binding) setReadError(errorMessage(error));
    }
  }

  async function handleReloadEntity(entityId: string) {
    const binding = bindingRef.current;
    if (binding === null) return null;
    const [nextListing, doc] = await Promise.all([
      binding.client.list(),
      binding.client.read({ id: entityId }),
    ]);
    if (bindingRef.current !== binding) return null;
    setListing(nextListing);
    if (doc.kind !== "entity") return null;
    setActiveDoc((prev) => (prev?.kind === "entity" && prev.id === entityId ? doc : prev));
    return doc;
  }

  function handleReadDiagnosticPath(diagnosticPath: string) {
    void handleRead({ diagnosticPath }, `diag:${diagnosticPath}`);
  }

  function handleCreateChapter(
    volumeId: string,
    chapterCount: number,
    proposedTitle?: string,
    updatedIdea?: string,
  ) {
    return navigate(async (binding) => {
      const pending = interruptedCreate.current;
      if (pending !== null && pending.volumeId !== volumeId) {
        throw new Error("请先在原卷核对上次未确认的新建请求");
      }
      const isEmptyBookOnMount =
        listing !== null &&
        listing.mountId === binding.payload.mountId &&
        listing.chapters.length === 0;
      const named = proposedTitle?.trim() ?? "";
      const request: BookCreateChapterRequest = pending === null ? {
        mountId: binding.payload.mountId, volumeId, title: named || `第 ${chapterCount + 1} 章`, saveId: crypto.randomUUID(), editSeq: 1,
      } : { ...pending, mountId: binding.payload.mountId };
      interruptedCreate.current = request;
      let result;
      try {
        result = await binding.client.createChapter(request);
      } catch (error) {
        if (!(error instanceof WorkspaceRpcError) || error.code !== "WORKSPACE_CLOSED") interruptedCreate.current = null;
        throw error;
      }
      interruptedCreate.current = null;
      if (result.status !== "saved") {
        void refreshRecoveries();
        throw new Error(result.message);
      }
      const [nextListing, doc] = await Promise.all([binding.client.list(), binding.client.read({ id: result.chapterId })]);
      if (bindingRef.current !== binding) return;
      setListing(nextListing);
      setResumableFirstChapter(null);
      setRailTab("chapters");
      setCollapsedVolumes((prev) => {
        if (!prev.has(volumeId)) return prev;
        const next = new Set(prev);
        next.delete(volumeId);
        return next;
      });
      closeStudio();
      const created = showDocument(doc, `id:${result.chapterId}`, binding.client);
      if (created !== null) {
        if (
          isEmptyBookOnMount &&
          nextListing.mountId === binding.payload.mountId &&
          nextListing.chapters.length === 1
        ) {
          setFirstChapter((prev) =>
            advanceFirstChapterToEditor(prev, {
              mountId: binding.payload.mountId,
              chapterId: result.chapterId,
              source: "manual",
              updatedIdea,
            }),
          );
        }
        const editor = await waitForEditor(created);
        if (bindingRef.current === binding && chapterRef.current === created) editor.focusBody();
      }
    });
  }

  function showCandidate(item: BookRecoveryCandidate) {
    if (chapterRef.current?.document.id === item.chapterId) {
      setCandidate(item);
      return;
    }
    return navigate(async (binding) => {
      try {
        const doc = await binding.client.read({ id: item.chapterId });
        if (bindingRef.current !== binding) return;
        if (doc.kind !== "chapter") throw new Error("恢复记录不对应有效章节");
        showDocument(doc, `id:${doc.id}`, binding.client);
        setCandidate(item);
      } catch (error) {
        if (!(error instanceof BookReadError)) throw error;
        const comparison = await readComparison(binding.client, item.chapterId, item.saveId,
          item.operation !== "draft" && item.status === "pending");
        if (bindingRef.current === binding) setOrphan({ candidate: item, comparison });
      }
    });
  }

  const session = shellState.session;
  const sessionTone =
    session.kind === "mounted" ? "ok" : session.kind === "diagnostic" ? "warn" : "idle";

  const chaptersByVolume = new Map<string, BookChapterSummary[]>();
  const chapterTitleMap = new Map<string, string>();
  if (listing) {
    for (const ch of listing.chapters) {
      chapterTitleMap.set(ch.id, ch.title);
      const group = chaptersByVolume.get(ch.volumeId);
      if (group) group.push(ch);
      else chaptersByVolume.set(ch.volumeId, [ch]);
    }
  }

  // 非顺序重复类的异常条目分组展示在诊断区；同卷顺序重复在章节上直接带标签提示并在诊断区保留可见记录
  const diagnosticItems: ReadonlyArray<BookDiagnosticEntry> = listing ? listing.diagnostics : [];
  const hasConfiguredProfile = shellState.profiles.some((item) => item.configured);
  const showShelfOnboarding =
    session.kind === "idle" &&
    (onboardingPref.status === "pending" || shelfOnboardingReplay || selectedShelfPath !== null || shelfGuidedOpen);
  const activeFirstStudio = isFirstChapterStudioActive(firstChapter, {
    mountId: listing?.mountId,
    focused,
  }) ? firstChapter : null;
  const firstChapterStudioActive = activeFirstStudio !== null;
  const firstChapterEditorMounted = isFirstChapterEditorActive(firstChapter, {
    mountId: listing?.mountId,
    chapterId: chapter?.document.id ?? null,
    focused: false,
  });
  const resumeTarget =
    session.kind === "mounted" &&
    studio !== null &&
    listing !== null &&
    listing.chapters.length === 0 &&
    firstChapter === null &&
    resumableFirstChapter !== null &&
    resumableFirstChapter.mountId === session.mountId &&
    resumableFirstChapter.mountId === listing.mountId &&
    resumableFirstChapter.bookDir === session.bookDir
      ? resumableFirstChapter
      : null;
  function exitFirstChapterStudio() {
    setResumableFirstChapter(listing?.chapters.length === 0 ? activeFirstStudio : null);
    setFirstChapter(null);
  }
  const openProfileWindow = () => {
    void window.zhibiShell.configureProfile().catch((error: unknown) => setMaintenanceNotice({ error: errorMessage(error) }));
  };
  let panelAction: OnboardingPanelAction | null = null;
  if (guideStep === 0) {
    if (session.kind === "idle" && !showShelfOnboarding) {
      panelAction = {
        label: "重新选择起步方式",
        testId: "onboarding-replay",
        onClick: () => {
          setGuideOpen(false);
          setShelfOnboardingReplay(true);
        },
        disabled: busy,
      };
    } else if (resumeTarget !== null) {
      panelAction = {
        label: "继续写第一章",
        testId: "first-resume",
        onClick: () => {
          setGuideOpen(false);
          setLauncherOpen(false);
          setFirstChapter(resumeTarget);
          setResumableFirstChapter(null);
          setStudioOpen(true);
        },
        disabled: busy,
      };
    } else if (!hasConfiguredProfile) {
      panelAction = { label: "打开模型档案", onClick: () => { setGuideOpen(false); openProfileWindow(); }, disabled: busy };
    } else if (session.kind === "idle") {
      panelAction = { label: "选择文件夹", onClick: () => { setGuideOpen(false); void handlePickDirectory(); }, disabled: busy };
    } else if (listing !== null && listing.chapters.length === 0 && listing.book.volumes[0]) {
      const firstVolume = listing.book.volumes[0];
      panelAction = {
        label: "新建第一章",
        onClick: () => { setGuideOpen(false); void handleCreateChapter(firstVolume.id, 0); },
        disabled: client === null || busy,
      };
    }
  } else if (guideStep === 1 && session.kind === "mounted" && studio !== null && !studioOpen) {
    panelAction = { label: "打开创作工作台", onClick: () => { setGuideOpen(false); setStudioOpen(true); } };
  } else if (guideStep === 2 && session.kind === "mounted" && studio !== null && studioOpen && chapter !== null) {
    panelAction = { label: "回到正式稿", onClick: () => { setGuideOpen(false); closeStudio(); } };
  }

  const firstVolumeForAnchor = listing?.book.volumes[0];
  const handleCreateFirstChapterFromEntity =
    listing !== null && firstVolumeForAnchor !== undefined && client !== null && !busy
      ? () => {
          void handleCreateChapter(
            firstVolumeForAnchor.id,
            listing.chapters.filter((ch) => ch.volumeId === firstVolumeForAnchor.id).length,
          );
        }
      : undefined;
  const { companionLayout, formalStageHidden } = resolveWorkspaceSplitLayout({
    studioOpen,
    docked,
    splitStudio,
    hasChapter: chapter !== null,
    hasStudio: studio !== null,
    leavePending: Boolean(chapter?.view.leavePending),
    composing,
  });
  const hasMoreMenuItems = !focused || session.kind === "mounted";
  const { initialEntityId: impactInitialEntityId, initialQuote: impactInitialQuote } = resolveImpactContext({
    activeDoc,
    entities: listing?.entities ?? [],
    hasChapter: chapter !== null,
    selectedQuote,
  });

  // 专注模式下即使焦点落在 document.body（左侧栏已卸载），按 Esc 也必须稳定退出专注。
  useEffect(() => {
    if (!focused) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (
        event.key !== "Escape" ||
        event.isComposing ||
        event.defaultPrevented ||
        launcherOpen ||
        guideOpen ||
        importModalOpen ||
        styleWorkshopOpen ||
        document.querySelector("dialog[open], :popover-open")
      ) {
        return;
      }
      if (studioOpen && (docked !== null || splitStudio) && event.target instanceof Element && event.target.closest(".formal-stage")) {
        return;
      }
      event.preventDefault();
      setFocused(false);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [focused, launcherOpen, guideOpen, importModalOpen, styleWorkshopOpen, studioOpen, docked, splitStudio]);

  function handleToggleVolume(volumeId: string) {
    setCollapsedVolumes((prev) => {
      const next = new Set(prev);
      if (next.has(volumeId)) next.delete(volumeId);
      else next.add(volumeId);
      return next;
    });
  }

  function handleToggleThread(threadId: string) {
    setOpenThreadIds((prev) => {
      const next = new Set(prev);
      if (next.has(threadId)) next.delete(threadId);
      else next.add(threadId);
      return next;
    });
  }

  return (
    <div className="studio-shell" data-focused={focused}
      onKeyDown={(event) => {
        if ((event.metaKey || event.ctrlKey) && event.key === "\\" && !event.nativeEvent.isComposing && listing !== null && !focused) {
          event.preventDefault();
          setRailCollapsed((prev) => !prev);
          return;
        }
        if (event.key !== "Escape" || event.nativeEvent.isComposing || event.defaultPrevented || launcherOpen ||
            guideOpen || document.querySelector("dialog[open], :popover-open")) return;
        if (studioOpen && (docked !== null || splitStudio) && (event.target as Element).closest(".formal-stage")) {
          const side = event.currentTarget.querySelector('.zstudio[data-side="true"]:not([hidden])');
          const button = side?.querySelector<HTMLButtonElement>('[data-testid="studio-hide-panel"]') ??
            side?.querySelector<HTMLButtonElement>('[data-testid="studio-close"]');
          if (button) {
            event.preventDefault();
            button.click();
          }
        } else if (focused) setFocused(false);
      }}>
      <header className="chrome-bar">
        <div className="chrome-left">
          {listing !== null && !focused && (
            <button
              type="button"
              className="btn btn-ghost rail-toggle-btn"
              data-testid="toggle-rail-btn"
              aria-pressed={railCollapsed}
              aria-label={railCollapsed ? "展开目录栏" : "收起目录栏"}
              title={railCollapsed ? "展开目录栏 (⌘\\)" : "收起目录栏 (⌘\\)"}
              onClick={() => setRailCollapsed((prev) => !prev)}
            >
              <InkIcon name="sidebar" size={15} />
            </button>
          )}
          <Brand />
          <span
            className="session-pill"
            data-tone={sessionTone}
            title={session.kind === "mounted" ? `${session.bookDir} · v1 (${session.bookId})` : undefined}
            data-testid="session-status-pill"
          >
            {session.kind === "idle" && "未打开书库"}
            {session.kind === "mounted" && displayDirectorBookTitle(session.title, directorBlueprint)}
            {session.kind === "reconnecting" && `${displayDirectorBookTitle(session.title, directorBlueprint)} · 正在重新连接文件仓`}
            {session.kind === "diagnostic" &&
              `只读诊断 · ${session.diagnostic.code} · ${session.bookDir}`}
          </span>
        </div>

        <div className="chrome-actions">
          {listing !== null && studio !== null && !focused && (
            <button
              type="button"
              className="btn btn-ghost"
              data-testid="director-blueprint-toggle"
              aria-pressed={directorOverviewOpen || (listing.chapters.length === 0 && !studioOpen)}
              title="打开或收起爆款网文总导演蓝图总览"
              onClick={() => {
                setGuideOpen(false);
                closeMoreMenu();
                if (listing.chapters.length === 0) {
                  if (studioOpen) closeStudio();
                  setDirectorOverviewOpen(false);
                  return;
                }
                if (studioOpen) {
                  closeStudio();
                  setDirectorOverviewOpen(true);
                } else {
                  setDirectorOverviewOpen((prev) => !prev);
                }
              }}
            >
              <InkIcon name="sparkle" size={14} />总导演
            </button>
          )}
          {!focused && <button type="button" className="btn btn-ghost" data-testid="profile-manage"
            title="管理 AI 模型、密钥与切换常用档案" onClick={openProfileWindow}>
            <span className="profile-status-dot" data-ready={hasConfiguredProfile && !shellState.profilesCorrupt} aria-hidden="true" />
            <InkIcon name="sliders" size={14} />AI 模型
          </button>}
          {listing !== null && (() => {
            const todayKey = localDateKey();
            const todayWords = dailyProgress.byDate[todayKey] ?? 0;
            const ratio = Math.min(1, dailyProgress.target > 0 ? todayWords / dailyProgress.target : 0);
            const circumference = 2 * Math.PI * 5.2;
            const bars = recentSevenDayBars(dailyProgress);
            return (
              <div className="daily-word-wrap" ref={dailyPopoverRef}>
                <button
                  type="button"
                  className="daily-word-pill"
                  data-testid="daily-word-pill"
                  aria-expanded={dailyOpen}
                  title="查看今日码字进度与近 7 日记录（纯本地统计）"
                  onClick={() => setDailyOpen((prev) => !prev)}
                >
                  <svg className="daily-word-ring" viewBox="0 0 14 14" aria-hidden="true">
                    <circle className="daily-word-ring-track" cx="7" cy="7" r="5.2" />
                    <circle
                      className="daily-word-ring-fill"
                      cx="7"
                      cy="7"
                      r="5.2"
                      strokeDasharray={circumference}
                      strokeDashoffset={circumference * (1 - ratio)}
                    />
                  </svg>
                  <span>
                    <span className="daily-word-label-prefix">今日 </span>
                    {todayWords.toLocaleString("zh-CN")}
                    <span className="daily-word-target"> / {dailyProgress.target.toLocaleString("zh-CN")}</span>
                  </span>
                </button>
                {dailyOpen && (
                  <div className="daily-word-popover" data-testid="daily-word-popover" role="region" aria-label="今日码字进度">
                    <div className="daily-word-summary">
                      <div>
                        <strong>{todayWords.toLocaleString("zh-CN")}</strong> 字
                      </div>
                      <span>目标 {dailyProgress.target.toLocaleString("zh-CN")} 字 · {Math.round(ratio * 100)}%</span>
                    </div>
                    <div className="daily-word-bars">
                      {bars.map((bar) => (
                        <div key={bar.dateKey} className="daily-bar-col" title={`${bar.label}：${bar.words} 字`}>
                          <div className="daily-bar-track">
                            <div className="daily-bar-fill" style={{ height: `${Math.max(4, Math.round(bar.ratio * 100))}%` }} />
                          </div>
                          <span className="daily-bar-label">{bar.label === "今天" ? "今" : bar.label.split("/")[1]}</span>
                        </div>
                      ))}
                    </div>
                    <div className="daily-target-chips" aria-label="切换每日目标">
                      {DAILY_TARGET_PRESETS.map((preset) => (
                        <button
                          key={preset}
                          type="button"
                          className="daily-target-chip"
                          data-active={dailyProgress.target === preset || undefined}
                          onClick={() => {
                            const next = { ...dailyProgress, target: preset };
                            setDailyProgress(next);
                            saveDailyProgress(next);
                          }}
                        >
                          {preset.toLocaleString("zh-CN")}
                        </button>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            );
          })()}
          <ReadingSettings />
          {listing !== null && (chapter !== null || studioOpen || focused) && <button type="button" className="btn btn-ghost"
            data-testid="focus-writing" aria-pressed={focused} title={focused ? "按 Esc 退出专注" : "收起侧栏，保留当前稿件"}
            onClick={() => { setGuideOpen(false); closeMoreMenu(); setFocused(!focused); }}>
            <InkIcon name={focused ? "restore" : "focus"} />{focused ? "退出专注" : "专注"}
          </button>}
          {!focused && studioOpen && listing !== null && <button className="btn btn-ghost studio-chapter-toggle" type="button"
            aria-expanded={showStudioChapters} data-testid="studio-chapters" onClick={() => setShowStudioChapters((shown) => !shown)}><InkIcon name="list" />卷章</button>}
          {hasMoreMenuItems && (
            <details
              ref={moreMenuRef}
              className="chrome-more-menu"
              data-testid="chrome-more-menu"
              onKeyDown={(event) => {
                if (event.key === "Escape" && moreMenuRef.current?.open) {
                  event.preventDefault();
                  event.stopPropagation();
                  moreMenuRef.current.open = false;
                  moreMenuTrigger.current?.focus();
                }
              }}
            >
              <summary
                ref={moreMenuTrigger}
                className="btn btn-ghost chrome-more-trigger"
                data-testid="chrome-more-toggle"
                aria-label="更多操作"
                title="更多操作"
              >
                ⋯
              </summary>
              <div className="chrome-more-popover" role="menu" aria-label="更多操作">
                {!focused && (
                  <button
                    type="button"
                    role="menuitem"
                    className="btn btn-ghost chrome-more-item"
                    data-testid="onboarding-toggle"
                    aria-expanded={guideOpen}
                    title="随时查看或翻阅新手引导"
                    onClick={() => {
                      closeMoreMenu();
                      handleToggleGuide();
                    }}
                  >
                    <InkIcon name="book" />新手引导
                  </button>
                )}
                {session.kind === "mounted" && (
                  <button
                    type="button"
                    role="menuitem"
                    className="btn btn-ghost chrome-more-item"
                    data-testid="refresh-workspace-btn"
                    onClick={() => {
                      closeMoreMenu();
                      void handleRefreshListing();
                    }}
                  >
                    <InkIcon name="refresh" />刷新目录
                  </button>
                )}
              </div>
            </details>
          )}
          {session.kind !== "idle" && <button type="button" ref={shelfToggle} className="btn chrome-shelf-btn"
            data-testid="toggle-launcher-btn" aria-expanded={launcherOpen} onClick={() => setLauncherOpen((prev) => !prev)}>
            <InkIcon name={launcherOpen ? "close" : "shelf"} />{launcherOpen ? "收起书架" : "切换或新建"}
          </button>}
        </div>
      </header>

      <OnboardingPanel
        open={guideOpen}
        step={guideStep}
        onStepChange={setGuideStep}
        onClose={() => setGuideOpen(false)}
        finishLabel={practicingFirstChapter ? "回到练习" : "完成引导"}
        onFinish={handleFinishOnboarding}
        onSkip={handleSkipOnboarding}
        returnFocusTo={moreMenuTrigger}
        action={panelAction}
        notice={onboardingPref.notice}
      />

      {maintenanceNotice && <div className="maintenance-feedback" role={typeof maintenanceNotice === "string" ? "status" : "alert"}
        data-testid="maintenance-feedback">
        {typeof maintenanceNotice === "string" ? <span className="maintenance-saved"><InkIcon name="check" />{maintenanceNotice}</span> : maintenanceNotice.error}
        <button type="button" className="btn btn-ghost" aria-label="关闭提示" onClick={() => setMaintenanceNotice(null)}><InkIcon name="close" size={14} /></button>
      </div>}

      {(launcherOpen || session.kind === "idle") && <BookShelf home={session.kind === "idle"} books={shellState.recentBooks}
        directory={dirInput} title={titleInput} busy={busy} error={actionError} onDirectory={setDirInput} onTitle={setTitleInput}
        onPick={() => void handlePickDirectory()} onOpen={(dir) => { setDirInput(dir); void handleOpenExisting(dir); }}
        onCreate={() => void handleCreateNew()}
        onGuidedCreate={(idea) => void handleCreateNew(idea)}
        onHeroCreate={(idea, intent) => void handleHeroCreate(idea, intent)}
        onImportManuscript={() => setImportModalOpen(true)}
        selectedChannel={selectedChannel}
        onSelectChannel={setSelectedChannel}
        onAutoSubfolderCreate={(baseDir, idea, intent) => void handleAutoSubfolderCreate(baseDir, idea, intent)}
        guidedOpen={shelfGuidedOpen}
        onGuidedOpenChange={setShelfGuidedOpen}
        onDismiss={() => { setLauncherOpen(false); shelfToggle.current?.focus(); }}
        onboarding={{
          visible: showShelfOnboarding,
          selectedPath: selectedShelfPath,
          hasConfiguredProfile,
          notice: onboardingPref.notice,
          onSelectPath: setSelectedShelfPath,
          onOpenProfile: openProfileWindow,
          onOpenPanel: () => handleOpenGuide(0),
          onSkip: handleSkipOnboarding,
        }} />}

      {session.kind === "diagnostic" && chapter === null && (
        <main className="stage-center" data-testid="directory-diagnostic-view">
          <div className="diagnostic-card">
            <div className="doc-meta-row">
              <span className="badge badge-conflict" data-testid="dir-diagnostic-code">
                {session.diagnostic.code}
              </span>
              <span className="mono-tag" data-testid="dir-diagnostic-path">
                {session.diagnostic.bookDir}
                {session.diagnostic.targetRelPath
                  ? ` → ${session.diagnostic.targetRelPath}`
                  : ""}
                {session.diagnostic.line !== undefined
                  ? ` (行 ${session.diagnostic.line}${session.diagnostic.column !== undefined ? `, 列 ${session.diagnostic.column}` : ""})`
                  : ""}
              </span>
              {session.diagnostic.hasWalSidecars && (
                <span className="badge badge-warn">已保全 WAL/SHM 旁文件</span>
              )}
            </div>
            <h1 data-testid="dir-diagnostic-title">{session.diagnostic.title}</h1>
            <div data-testid="dir-diagnostic-detail">{session.diagnostic.detail}</div>
            <div className="empty-stage-actions">
              <button
                type="button"
                className="btn btn-primary"
                data-testid="diagnostic-import-btn"
                onClick={() => setImportModalOpen(true)}
              >
                导入旧稿建新书（原文件夹零改动）
              </button>
            </div>
          </div>
        </main>
      )}

      {listing !== null && (session.kind === "mounted" || session.kind === "reconnecting" || chapter !== null) && (
        <div className="workspace-body" data-testid="mounted-workspace-view" data-studio-open={studioOpen} data-studio-chapters={showStudioChapters} data-rail-collapsed={railCollapsed || undefined}>
          {maintenance && <BookMaintenance request={maintenance} onClose={() => setMaintenance(null)} onOpenChapter={handleReadById} />}
          <BookRail
            listing={listing}
            client={client}
            studioAvailable={studio !== null}
            busy={busy}
            hasSelection={hasSelection}
            selectionKey={selectionKey}
            activeTab={railTab}
            onTabChange={setRailTab}
            collapsedVolumes={collapsedVolumes}
            onToggleVolume={handleToggleVolume}
            openThreadIds={openThreadIds}
            onToggleThread={handleToggleThread}
            chaptersByVolume={chaptersByVolume}
            chapterTitleMap={chapterTitleMap}
            diagnosticItems={diagnosticItems}
            recoveries={recoveries}
            searchSlot={
              session.kind === "mounted" && client !== null ? (
                <SearchPanel
                  key={listing.mountId + ":" + maintenanceEpoch}
                  client={client}
                  entities={listing.entities}
                  chapterCount={listing.chapters.length}
                  hasChapter={chapter !== null}
                  isWorkspaceCurrent={isWorkspaceCurrent}
                  onLastMention={findLastMention}
                  onJump={jumpToQuote}
                />
              ) : null
            }
            impactSlot={
              studio !== null && client !== null ? (
                <StudioImpact
                  key={listing.mountId + ":" + maintenanceEpoch}
                  client={client}
                  listing={listing}
                  onOpenSource={openSource}
                  initialEntityId={impactInitialEntityId}
                  initialQuote={impactInitialQuote}
                />
              ) : null
            }
            onCreateChapter={(volumeId, chapterCount) => void handleCreateChapter(volumeId, chapterCount)}
            onReadById={handleReadById}
            onReadDiagnosticPath={handleReadDiagnosticPath}
            onBeginMaintenance={beginMaintenance}
            onOpenMatrix={() => {
              setLaunchRequest({ id: crypto.randomUUID(), instruction: "", matrix: true });
              setStudioOpen(true);
            }}
            onTraceSource={(anchor, discuss) => void traceSource(anchor, discuss)}
            onStartCreateEntity={handleStartCreateEntity}
            onShowCandidate={(item) => void showCandidate(item)}
            onOpenStyleWorkshop={client !== null ? () => setStyleWorkshopOpen(true) : undefined}
            plannedChapters={directorBlueprint?.plannedChapters}
            onMaterializePlannedChapter={(plan) => void handleMaterializePlannedChapter(plan)}
          />

          <div className="workspace-center" data-companion={companionLayout}>
            {studio !== null && client !== null && <StudioDesk key={listing.mountId} client={studio} listing={listing}
              profiles={shellState.profiles} profileStates={shellState.profileStates} profilesCorrupt={shellState.profilesCorrupt}
              chapterId={chapter?.document.id ?? null} visible={studioOpen}
              onShow={() => { setStudioOpen(true); setShowStudioChapters(false); }} onClose={closeStudio}
              captureTarget={captureWritingTarget} onAdopt={adoptWritingCandidate} onReadChapter={handleReadById}
              onOpenHunkDiff={handleOpenHunkDiff}
              inlineAiOpen={inlineAiOpen}
              onRequestInlineAi={() => {
                chapterEditorRef.current?.openInlineAi?.("selection");
              }}
              hasSelection={hasSelection} session={chapter} onDockChange={setDocked} onSplitChange={setSplitStudio}
              onPlant={() => beginMaintenance({ kind: "plant" })} maintenanceEpoch={maintenanceEpoch}
              onOpenSource={openSource} onFocusBody={() => chapterEditorRef.current?.focusBody(true)}
              onConfigure={() => window.zhibiShell.configureProfile()} factClient={client}
              onFactSaved={() => void handleRefreshListing()} launchRequest={launchRequest}
              onCritiqueAnchorsChange={setCritiqueAnchors}
              focusOpinionRequest={focusOpinionRequest}
              onboardingEntry={firstChapterStudioActive ? undefined : onboardingEntry}
              firstChapterIdea={activeFirstStudio?.idea}
              firstChapterIntent={activeFirstStudio?.intent}
              onExitFirstChapter={exitFirstChapterStudio}
              showStarterExample={!firstChapterStudioActive && (showStarterExample || (onboardingPref.status === "pending" && listing.chapters.length === 0 && listing.entities.length === 0 && listing.diagnostics.length === 0))}
              onQuickCreateChapter={listing.book.volumes.length > 0 ? (targetVolumeId, proposedTitle, currentIdea) => {
                const targetVolume = listing.book.volumes.find((item) => item.id === targetVolumeId);
                if (targetVolume === undefined) return;
                void handleCreateChapter(
                  targetVolume.id,
                  listing.chapters.filter((ch) => ch.volumeId === targetVolume.id).length,
                  proposedTitle,
                  currentIdea,
                );
              } : undefined} />}
            {firstChapterEditorMounted && chapter !== null && (
              <FirstChapterEditor
                key={`${chapter.id}:${firstChapter.source}`}
                session={chapter}
                idea={firstChapter.idea}
                source={firstChapter.source}
                hidden={focused || studioOpen}
                onFocusBody={() => chapterEditorRef.current?.focusBody(true)}
                onExit={() => {
                  setFirstChapter(null);
                  setResumableFirstChapter(null);
                }}
                onComplete={() => {
                  setFirstChapter(null);
                  setResumableFirstChapter(null);
                  updateOnboardingStatus("completed");
                }}
              />
            )}
            <main ref={formalStage} className="stage-center formal-stage" data-composing={composing}
              onWheelCapture={(event) => { if (docked) event.currentTarget.dataset.freeReading = "true"; }}
              onPointerDownCapture={(event) => { if (docked) event.currentTarget.dataset.freeReading = "true"; }}
              onKeyDownCapture={(event) => { if (docked && ["PageUp", "PageDown", "Home", "End"].includes(event.key)) event.currentTarget.dataset.freeReading = "true"; }}
              onScroll={rememberReading}
              hidden={formalStageHidden}>
            <div className="stage-inner">
              {readError && (
                <div className="error-banner" role="alert" data-testid="read-error-banner">
                  {readError}
                </div>
              )}

              {!activeDoc && !creatingEntity && (() => {
                const emptyStageDirectorActive =
                  studio !== null && client !== null && listing.chapters.length === 0 && listing.book.volumes.length > 0;
                const stageTitle = displayDirectorBookTitle(listing.book.title, directorBlueprint);
                return (
                  <div
                    className={emptyStageDirectorActive ? "empty-stage empty-stage-director" : "empty-stage"}
                    data-testid="mounted-empty-stage"
                  >
                    {emptyStageDirectorActive && (
                      <DirectorWorkbench
                        studioClient={studio}
                        bookClient={client}
                        listing={listing}
                        profiles={shellState.profiles}
                        profilesCorrupt={shellState.profilesCorrupt}
                        blueprint={directorBlueprint}
                        onBlueprintChange={setDirectorBlueprint}
                        initialChannel={selectedChannel}
                        onChannelChange={setSelectedChannel}
                        initialIdea={heroIdeaForDirector || activeFirstStudio?.idea}
                        activeChapter={null}
                        mode="setup"
                        memoryStatus={directorMemoryStatus}
                        onConfigure={openProfileWindow}
                        onCommitBlueprint={handleCommitDirectorBlueprint}
                        onAdoptDraft={handleAdoptDirectorDraft}
                        onAdvanceNextChapter={handleAdvanceToNextPlannedChapter}
                      />
                    )}
                    <div className={emptyStageDirectorActive ? "director-empty-fallback" : undefined}>
                      <div className={emptyStageDirectorActive ? "director-empty-fallback-meta" : undefined}>
                        <h1>{stageTitle}</h1>
                        <p>{listing.book.volumes.length} 卷 · {listing.chapters.length} 章 · {listing.entities.length} 项设定</p>
                        {diagnosticItems.length > 0 ? <p>左侧有 {diagnosticItems.length} 条文件诊断待核对。</p> :
                          firstChapterStudioActive && listing.chapters.length === 0 ? (
                            <p data-testid="first-empty-cue">
                              点「新建第一章」就能跟着提示动笔。想用 AI 起草，可以回到工作台。
                            </p>
                          ) : (
                            <p>
                              {emptyStageDirectorActive
                                ? "不想走总导演引导？也可直接手动新建空白第一章或打开自由伴写台。"
                                : "直接新建第一章开始自己写，或打开创作工作台构思与起草。"}
                            </p>
                          )}
                      </div>
                      {listing.chapters.length === 0 && listing.book.volumes[0] && (
                        <div className="empty-stage-actions">
                          <button
                            type="button"
                            className={emptyStageDirectorActive ? "btn btn-ghost" : "btn btn-primary"}
                            data-testid="empty-stage-new-chapter"
                            disabled={client === null || busy}
                            onClick={() => void handleCreateChapter(
                              listing.book.volumes[0]!.id,
                              listing.chapters.filter((ch) => ch.volumeId === listing.book.volumes[0]!.id).length,
                            )}
                          >
                            <InkIcon name="add" />新建第一章
                          </button>
                          {studio !== null && (
                            <button
                              type="button"
                              className={emptyStageDirectorActive ? "btn btn-ghost" : "btn"}
                              data-testid="empty-stage-open-studio"
                              onClick={() => setStudioOpen(true)}
                            >
                              <InkIcon name="quill" />打开创作工作台
                            </button>
                          )}
                        </div>
                      )}
                    </div>
                  </div>
                );
              })()}

              {orphan !== null && <OrphanRecovery candidate={orphan.candidate} comparison={orphan.comparison} onClose={() => setOrphan(null)} />}
              {creatingEntity && client !== null && (
                <EntityCreatePanel
                  listing={listing}
                  client={client}
                  onCancel={() => setCreatingEntity(false)}
                  onCreated={handleEntityFactSaved}
                  onCreateFirstChapter={handleCreateFirstChapterFromEntity}
                />
              )}
              {chapter !== null &&
                studio !== null &&
                client !== null &&
                !studioOpen &&
                !directorOverviewOpen &&
                directorBlueprint === null &&
                directorBlueprintLoadedMountId === listing.mountId &&
                listing.chapters.length > 0 &&
                dismissedTakeoverMountId !== listing.mountId && (
                  <div
                    className="director-takeover-bar"
                    data-testid="director-takeover-bar"
                    role="region"
                    aria-label="总导演旧书接管提示"
                  >
                    <div className="director-takeover-bar-left">
                      <span className="director-kicker">
                        <InkIcon name="sparkle" size={11} />
                        总导演接管
                      </span>
                      <span className="director-takeover-bar-text">
                        检测到本书已有 {listing.chapters.length} 章手稿，可一键反推人设与卷级地图并续排后 3 章分场
                      </span>
                    </div>
                    <div className="director-takeover-bar-actions">
                      <button
                        type="button"
                        className="btn btn-primary director-primary-cta director-next-btn"
                        data-testid="director-takeover-btn"
                        disabled={takeoverBootstrapping}
                        onClick={() => void handleQuickTakeoverManuscript()}
                      >
                        {takeoverBootstrapping ? "正在通读并反推蓝图…" : "🎬 一键接管并续排后 3 章"}
                      </button>
                      <button
                        type="button"
                        className="btn btn-ghost director-collapse-btn"
                        data-testid="director-takeover-dismiss"
                        disabled={takeoverBootstrapping}
                        onClick={() => setDismissedTakeoverMountId(listing.mountId)}
                      >
                        暂不需要
                      </button>
                    </div>
                  </div>
                )}
              {chapter !== null && studio !== null && client !== null && (directorOverviewOpen || directorBlueprint !== null) && (
                <DirectorWorkbench
                  studioClient={studio}
                  bookClient={client}
                  listing={listing}
                  profiles={shellState.profiles}
                  profilesCorrupt={shellState.profilesCorrupt}
                  blueprint={directorBlueprint}
                  onBlueprintChange={handleDirectorBlueprintChange}
                  initialChannel={selectedChannel}
                  onChannelChange={setSelectedChannel}
                  initialIdea={heroIdeaForDirector || activeFirstStudio?.idea}
                  activeChapter={{
                    id: chapter.document.id,
                    order:
                      listing.chapters.find((item) => item.id === chapter.document.id)?.order ??
                      Math.max(1, listing.chapters.findIndex((item) => item.id === chapter.document.id) + 1),
                    title: activeChapterTitle || chapter.document.title,
                    body: activeChapterBody,
                    fileHashHex: activeChapterSha || chapter.document.fileHashHex,
                  }}
                  mode={directorOverviewOpen ? "setup" : "chapter"}
                  onCloseOverview={directorOverviewOpen ? () => setDirectorOverviewOpen(false) : undefined}
                  memoryStatus={directorMemoryStatus}
                  onConfigure={openProfileWindow}
                  onCommitBlueprint={handleCommitDirectorBlueprint}
                  onAdoptDraft={handleAdoptDirectorDraft}
                  onAdvanceNextChapter={handleAdvanceToNextPlannedChapter}
                  onRetryMemorySync={(chapterId) => triggerBackgroundMemorySync(chapterId, listing)}
                />
              )}
              {chapter !== null && <ChapterEditor key={chapter.id} session={chapter}
                bookId={session.kind === "mounted" ? session.bookId : undefined}
                orderedChapterIds={listing.chapters.map((item) => item.id)}
                companionSpan={studioOpen && docked?.chapterId === chapter.document.id && docked.checkoutToken === chapter.document.checkoutToken ? docked.span : null} client={client} candidate={candidate}
                entities={listing.entities} styles={listing.styles.profiles}
                critiqueAnchors={critiqueAnchors}
                onSelectionChange={setHasSelection} onSelectionQuoteChange={setSelectedQuote}
                onInlineAiOpenChange={setInlineAiOpen}
                onInlineAiCommand={(cmd) => {
                  setLaunchRequest({
                    id: crypto.randomUUID(),
                    instruction: cmd.instruction,
                    inlineMode: cmd.mode,
                    polish: cmd.polish,
                    craftMode: cmd.craftMode,
                    hookArchetype: cmd.hookArchetype,
                    autoSubmit: cmd.autoSubmit,
                  });
                  setStudioOpen(true);
                }}
                onOpenEntity={(id) => {
                  setRailTab("entities");
                  handleReadById(id);
                }}
                onSelectCritique={(opinionId) => {
                  setFocusOpinionRequest({ id: crypto.randomUUID(), opinionId });
                  setStudioOpen(true);
                }}
                onWordCountChange={handleWordCountChange}
                clearCandidate={() => setCandidate(null)} onEditorReady={registerChapterEditor} />}

              {activeDoc?.kind === "entity" && (
                <EntityPanel
                  key={activeDoc.id}
                  doc={activeDoc}
                  listing={listing}
                  client={client}
                  chapterTitles={chapterTitleMap}
                  onTraceSource={(anchor) => void traceSource(anchor, false)}
                  onFactSaved={handleEntityFactSaved}
                  onReloadEntity={handleReloadEntity}
                  onCreateFirstChapter={handleCreateFirstChapterFromEntity}
                />
              )}

              {activeDoc?.kind === "diagnostic_file" && (
                <article data-testid="diagnostic-preview">
                  <header className="doc-header">
                    <h1>
                      原件只读诊断预览{activeDoc.title ? ` · ${activeDoc.title}` : ""}
                    </h1>
                    <div className="doc-meta-row">
                      <span className="mono-tag" data-testid="diagnostic-preview-path">
                        {activeDoc.diagnosticPath}
                      </span>
                      {activeDoc.chapterId && (
                        <span className="mono-tag">声明章 ID: {activeDoc.chapterId}</span>
                      )}
                      <span className="mono-tag">
                        {activeDoc.hasBom ? "UTF-8 BOM" : "UTF-8"} · {activeDoc.lineEnding}
                      </span>
                      <span className="mono-tag">
                        sha256:{activeDoc.fileHashHex.slice(0, 12)}
                      </span>
                    </div>
                  </header>

                  <div className="error-banner" data-testid="diagnostic-preview-reasons">
                    {activeDoc.reasons.map((r, i) => (
                      <div key={i}>
                        [{r.code}] {r.message}
                      </div>
                    ))}
                  </div>

                  {activeDoc.body !== null && (
                    <div className="prose-sheet" data-testid="diagnostic-preview-body">
                      {activeDoc.body}
                    </div>
                  )}

                  <pre className="raw-block" data-testid="diagnostic-preview-raw">
                    {activeDoc.rawText}
                  </pre>
                </article>
              )}

              {(activeDoc?.kind === "diagnostic_outside_symlink" ||
                activeDoc?.kind === "diagnostic_unavailable") && (
                <article data-testid="diagnostic-boundary-notice">
                  <header className="doc-header">
                    <h1>路径边界只读诊断</h1>
                    <div className="doc-meta-row">
                      <span className="mono-tag" data-testid="diagnostic-preview-path">
                        {activeDoc.diagnosticPath}
                      </span>
                      <span className="badge badge-conflict">{activeDoc.kind}</span>
                    </div>
                  </header>

                  <div className="error-banner" data-testid="diagnostic-boundary-message">
                    {activeDoc.message}
                  </div>
                </article>
              )}
            </div>
            </main>
          </div>
        </div>
      )}
      {importModalOpen && (
        <ManuscriptImportModal
          busy={busy}
          externalError={importError}
          onCancel={() => {
            pendingImportRef.current = null;
            setImportError(null);
            setImportModalOpen(false);
          }}
          onConfirm={(payload) => void handleConfirmImport(payload)}
        />
      )}
      {styleWorkshopOpen && listing !== null && client !== null && (
        <StyleWorkshopModal
          listing={listing}
          client={client}
          activeChapterId={chapter?.document.id ?? null}
          onSaved={(name) => {
            setStyleWorkshopOpen(false);
            setMaintenanceNotice(`已保存个人文风「${name}」。`);
            void handleRefreshListing();
          }}
          onClose={() => setStyleWorkshopOpen(false)}
        />
      )}
    </div>
  );
}
