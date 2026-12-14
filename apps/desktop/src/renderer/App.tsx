import { BookMaintenance, type MaintenanceRequest } from "./BookMaintenance.js";
import { FirstChapterEditor } from "./FirstChapterEditor.js";
import { BookOnboardingCue, OnboardingPanel, type OnboardingPanelAction } from "./OnboardingGuide.js";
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
  type BookFact,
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
import {
  WORKSPACE_PORT_WINDOW_MSG_TYPE,
  type DesktopShellState,
  type OpenBookRequest,
  type WorkspacePortDeliveryPayload,
  type WorkspacePortWindowEnvelope,
} from "../shared/shell-contract.js";
import { ChapterEditor, quoteRange, type ChapterEditorAccess } from "./ChapterEditor.js";
import { ChapterSession, errorMessage } from "./chapter-session.js";
import { OrphanRecovery, readComparison, type Comparison } from "./RecoveryComparison.js";
import { BookShelf, formatCreateRejection, type ShelfErrorDetail } from "./BookShelf.js";
import { Brand, InkIcon } from "./InkIcon.js";
import { SearchPanel, type QuoteJump } from "./SearchPanel.js";
import { StudioDesk } from "./StudioDesk.js";
import { StudioImpact } from "./StudioImpact.js";
import { connectBookAndStudio, type StudioClient } from "./studio-client.js";
import { adoptionCreationId, exactSpan, locateSpan, sameCandidate, type OfficialTarget, type StudioCandidate,
  type StudioMaterial, type WritingTarget } from "../shared/studio-contract.js";

interface WorkspaceBinding {
  readonly payload: WorkspacePortDeliveryPayload;
  readonly client: WorkspacePortClient;
  readonly studio: StudioClient;
}

type Source = NonNullable<StudioMaterial["source"]>;
type CaptureScope = "append" | "chapter" | "selection" | "cursor";

const LAST_MENTION_INDEX_WAIT_MS = 2_000;
const LAST_MENTION_INDEX_POLL_MS = 125;

const ENTITY_KIND_LABELS = new Map<string, string>([
  ["character", "人物"],
  ["place", "地点"],
  ["location", "地点"],
  ["item", "物件"],
  ["object", "物件"],
  ["artifact", "物件"],
  ["faction", "势力"],
  ["organization", "势力"],
  ["group", "势力"],
  ["concept", "设定"],
  ["rule", "设定"],
  ["system", "设定"],
]);

export function entityKindLabel(kind: string | null | undefined): string {
  const trimmed = kind?.trim() ?? "";
  if (trimmed.length === 0) return "设定";
  return ENTITY_KIND_LABELS.get(trimmed.toLowerCase()) ?? trimmed;
}

export function formatForeshadowExcerpt(note: string, maxChars = 24): string {
  const normalized = note.replace(/\s+/g, " ").trim();
  if (normalized.length === 0) return "";
  const chars = Array.from(normalized);
  if (chars.length <= maxChars) return normalized;
  return `${chars.slice(0, maxChars).join("")}…`;
}

type ChapterTitleLookup = ReadonlyMap<string, string> | Readonly<Record<string, string>>;

function lookupChapterTitle(chapterId: string, titles?: ChapterTitleLookup): string | undefined {
  if (!titles) return undefined;
  if (titles instanceof Map) return titles.get(chapterId);
  return Object.hasOwn(titles, chapterId) ? (titles as Readonly<Record<string, string>>)[chapterId] : undefined;
}

export function formatBookPointLabel(
  point: BookPoint | null | undefined,
  chapterTitles?: ChapterTitleLookup,
  options?: { readonly nullLabel?: string; readonly maxQuoteChars?: number },
): string {
  if (point === null || point === undefined) {
    return options?.nullLabel ?? "尚未向读者揭示";
  }
  const title = lookupChapterTitle(point.chapter, chapterTitles);
  const chapterLabel = title && title.trim().length > 0 ? `《${title.trim()}》` : `章节 ${point.chapter}`;
  if ("edge" in point) {
    return `${chapterLabel}${point.edge === "start" ? "章首" : "章末"}`;
  }
  const excerpt = formatForeshadowExcerpt(point.after, options?.maxQuoteChars ?? 18);
  return excerpt.length > 0 ? `${chapterLabel}「${excerpt}」之后` : `${chapterLabel}原句之后`;
}

export function formatFactTimeline(
  fact: Pick<BookFact, "validFrom" | "validTo" | "readerFrom">,
  chapterTitles?: ChapterTitleLookup,
): string {
  const parts: string[] = [`自${formatBookPointLabel(fact.validFrom, chapterTitles)}起生效`];
  if (fact.validTo !== undefined) {
    parts.push(`至${formatBookPointLabel(fact.validTo, chapterTitles)}止`);
  }
  parts.push(
    fact.readerFrom === null
      ? "尚未向读者揭示"
      : `读者自${formatBookPointLabel(fact.readerFrom, chapterTitles)}可知`,
  );
  return parts.join(" · ");
}

export function App() {
  const [shellState, setShellState] = useState<DesktopShellState>({
    recentBooks: [],
    session: { kind: "idle" },
    profiles: [],
  });
  const shelfToggle = useRef<HTMLButtonElement>(null);
  const onboardingToggle = useRef<HTMLButtonElement>(null);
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
  const [bookCueDismissed, setBookCueDismissed] = useState(false);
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
  const [hasSelection, setHasSelection] = useState(false);
  const [docked, setDocked] = useState<OfficialTarget | null>(null);
  const [maintenance, setMaintenance] = useState<MaintenanceRequest | null>(null);
  const [maintenanceNotice, setMaintenanceNotice] = useState<string | { error: string } | null>(null);
  const [maintenanceEpoch, setMaintenanceEpoch] = useState(0);
  useEffect(() => {
    if (typeof maintenanceNotice !== "string") return;
    const clear = setTimeout(() => setMaintenanceNotice(null), 4200);
    return () => clearTimeout(clear);
  }, [maintenanceNotice]);
  const [studioOpen, setStudioOpen] = useState(false);
  const [showStudioChapters, setShowStudioChapters] = useState(false);
  const [launchRequest, setLaunchRequest] = useState<{ id: string; source?: Source; instruction?: string; matrix?: boolean; revise?: boolean }>();
  const [chapter, setChapter] = useState<ChapterSession | null>(null);
  const composing = useSyncExternalStore(
    useCallback((notify) => chapter?.subscribe(notify) ?? (() => {}), [chapter]),
    () => chapter?.view.composing ?? false,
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
        setFocused(false);
        setShowStudioChapters(false);
        setLaunchRequest(undefined);
        setOnboardingEntry(undefined);
        setShowStarterExample(false);
        if (previous !== null) setBookCueDismissed(true);
        setSelectedShelfPath(null);
        setShelfOnboardingReplay(false);
        setShelfGuidedOpen(false);
        setGuideOpen(false);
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
        setListing(nextListing);
        setClient(connected);
        setStudio(connectedPorts.studio);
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
      if (current?.needsProtection) setStudioOpen(false);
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
    setBookCueDismissed(true);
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
    setBookCueDismissed(true);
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
      setResumableFirstChapter(null);
      setOnboardingEntry(undefined);
      setShowStarterExample(false);
    } else {
      const { entry, nextPending } = consumeNewBookHandoff({ ...context, pending: pendingHandoff });
      setPendingHandoff(nextPending);
      if (entry === null) return;
      setOnboardingEntry({ id: crypto.randomUUID(), intent: entry });
      setShowStarterExample(true);
      setBookCueDismissed(false);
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

  async function openBook(request: OpenBookRequest, guidedIdea?: string) {
    const isGuided = typeof guidedIdea === "string" && guidedIdea.trim().length > 0;
    const shelfPath = !isGuided && shellState.session.kind === "idle" ? selectedShelfPath : null;
    setGuideOpen(false);
    setBusy(true);
    setActionError(null);
    try {
      const res = await window.zhibiShell.openBook(request);
      if (!res.ok && res.reason !== "leave_cancelled") {
        setActionError(
          res.reason === "create_rejected"
            ? formatCreateRejection(res.rejection, res.message)
            : res.message,
        );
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
          ? resolveFirstChapterHandoff({ ...handoff, idea: guidedIdea })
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
    } catch (error) {
      setPendingHandoff(null);
      setActionError(errorMessage(error));
    } finally {
      setBusy(false);
    }
  }

  async function handleOpenExisting(directory: string) {
    const target = directory.trim() || await handlePickDirectory();
    if (target === null) return;
    await openBook({ mode: "existing", bookDir: target });
  }

  async function handleCreateNew(guidedIdea?: string) {
    const target = dirInput.trim();
    if (target.length === 0) {
      setActionError("请先选一个空文件夹，再新建这本书");
      return;
    }
    const title = titleInput.trim();
    await openBook(
      { mode: "new", bookDir: target, ...(title.length > 0 ? { title } : {}) },
      guidedIdea,
    );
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
        if (original?.needsProtection) setStudioOpen(false);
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
        setStudioOpen(false);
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
        } else {
          insert = candidateVersion.replacement;
          if (target.span !== null) {
            const range = locateSpan(disk.body, target.span, unchanged);
            if (range === null) throw new Error("选区已有改动或位置不唯一。请比较原文并重新圈选。");
            ({ from, to } = range);
          } else {
            if (!unchanged || target.cursor === undefined) throw new Error("续写光标已变化，请重新捕获。");
            from = to = target.cursor;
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
    setStudioOpen(false);
    const span = { from: 0, to: source.quote.length, quote: source.quote, prefix: source.prefix ?? "", suffix: source.suffix ?? "" };
    if (chapterRef.current?.document.id !== source.chapter) await handleRead({ id: source.chapter }, `id:${source.chapter}`);
    const current = chapterRef.current;
    if (current?.document.id !== source.chapter || bindingRef.current !== binding) return;
    const access = await waitForEditor(current);
    if (chapterRef.current !== current || bindingRef.current !== binding) return;
    if (revise !== undefined && (current.view.unsaved || current.view.sha !== source.fileHashHex)) {
      throw new Error("正式稿已变化，请保存后重新预演影响。");
    }
    const notice = access.selectSpan(span);
    if (notice !== null) setReadError(notice);
    else if (revise !== undefined) {
      setReadError(null);
      setLaunchRequest({ id: crypto.randomUUID(), instruction: revise, revise: true });
      setStudioOpen(true);
    }
  }

  function openSource(source: Source, revise?: string) {
    void showStudioSource(source, revise).catch((error: unknown) => setReadError(errorMessage(error)));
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
      if (bindingRef.current === binding) { setStudioOpen(false); setReadError(errorMessage(error)); }
    }
  }

  function handleRead(ref: BookReadRef, key: string) {
    return navigate(async (binding) => {
      const doc = await binding.client.read(ref);
      if (bindingRef.current === binding) showDocument(doc, key, binding.client);
    });
  }

  function handleReadById(id: string) {
    setStudioOpen(false);
    if (chapterRef.current?.document.id === id) return;
    void handleRead({ id }, `id:${id}`);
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
      setStudioOpen(false);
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
    setBookCueDismissed(true);
  }
  const showBookCue =
    session.kind === "mounted" &&
    !focused &&
    !bookCueDismissed &&
    firstChapter === null &&
    (onboardingPref.status === "pending" || showStarterExample) &&
    (activeDoc === null || activeDoc.kind === "chapter");
  const bookCueMode: "empty" | "chapters" = (listing?.chapters.length ?? 0) === 0 ? "empty" : "chapters";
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
    panelAction = { label: "回到正式稿", onClick: () => { setGuideOpen(false); setStudioOpen(false); } };
  }

  return (
    <div className="studio-shell" data-focused={focused}
      onKeyDown={(event) => {
        if (event.key !== "Escape" || event.nativeEvent.isComposing || event.defaultPrevented || launcherOpen ||
            guideOpen || document.querySelector("dialog[open], :popover-open")) return;
        if (studioOpen && docked && (event.target as Element).closest(".formal-stage")) {
          event.preventDefault();
          const side = event.currentTarget.querySelector('.zstudio[data-side="true"]:not([hidden])');
          const button = side?.querySelector<HTMLButtonElement>('[data-testid="studio-hide-panel"]') ??
            side?.querySelector<HTMLButtonElement>('[data-testid="studio-close"]');
          button?.click();
        } else if (focused) setFocused(false);
      }}>
      <header className="chrome-bar">
        <div className="chrome-left">
          <Brand />
          <span
            className="session-pill"
            data-tone={sessionTone}
            title={session.kind === "mounted" ? `${session.bookDir} · v1 (${session.bookId})` : undefined}
            data-testid="session-status-pill"
          >
            {session.kind === "idle" && "未打开书库"}
            {session.kind === "mounted" && session.title}
            {session.kind === "reconnecting" && `${session.title} · 正在重新连接文件仓`}
            {session.kind === "diagnostic" &&
              `只读诊断 · ${session.diagnostic.code} · ${session.bookDir}`}
          </span>
        </div>

        <div className="chrome-actions">
          {!focused && <button type="button" ref={onboardingToggle} className="btn btn-ghost" data-testid="onboarding-toggle"
            aria-expanded={guideOpen} title="随时查看或翻阅新手引导" onClick={handleToggleGuide}>
            <InkIcon name="book" />新手引导
          </button>}
          {!focused && <button type="button" className="btn btn-ghost" data-testid="profile-manage"
            title="管理模型档案、别名和启用状态" onClick={openProfileWindow}><InkIcon name="tune" />模型档案</button>}
          <ReadingSettings />
          {listing !== null && (chapter !== null || studioOpen || focused) && <button type="button" className="btn btn-ghost"
            data-testid="focus-writing" aria-pressed={focused} title={focused ? "按 Esc 退出专注" : "收起侧栏，保留当前稿件"}
            onClick={() => { setGuideOpen(false); setFocused(!focused); }}>
            <InkIcon name={focused ? "restore" : "focus"} />{focused ? "退出专注" : "专注"}
          </button>}
          {!focused && studioOpen && listing !== null && <button className="btn btn-ghost studio-chapter-toggle" type="button"
            aria-expanded={showStudioChapters} data-testid="studio-chapters" onClick={() => setShowStudioChapters((shown) => !shown)}><InkIcon name="list" />卷章</button>}
          {session.kind === "mounted" && (
            <button
              type="button"
              className="btn btn-ghost"
              data-testid="refresh-workspace-btn"
              onClick={() => void handleRefreshListing()}
            >
              <InkIcon name="refresh" />刷新目录
            </button>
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
        returnFocusTo={onboardingToggle}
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
          </div>
        </main>
      )}

      {listing !== null && (session.kind === "mounted" || session.kind === "reconnecting" || chapter !== null) && (
        <div className="workspace-body" data-testid="mounted-workspace-view" data-studio-open={studioOpen} data-studio-chapters={showStudioChapters}>
          {maintenance && <BookMaintenance request={maintenance} onClose={() => setMaintenance(null)} onOpenChapter={handleReadById} />}
          <aside className="rail-left" aria-label="卷章目录、设定集与原件诊断">
            {session.kind === "mounted" && client !== null && <SearchPanel key={listing.mountId + ":" + maintenanceEpoch}
              client={client} entities={listing.entities} chapterCount={listing.chapters.length}
              hasChapter={chapter !== null} isWorkspaceCurrent={isWorkspaceCurrent}
              onLastMention={findLastMention} onJump={jumpToQuote} />}
            <section className="rail-section">
              <div className="rail-heading">
                <span>卷章目录</span>
                <span>{listing.chapters.length} 章</span>
              </div>

              {listing.book.volumes.length === 0 && (
                <div className="empty-volume-note">暂无已登记卷</div>
              )}

              {listing.book.volumes.map((vol) => {
                const volChapters = chaptersByVolume.get(vol.id) ?? [];
                return (
                  <div
                    key={vol.id}
                    className="volume-block"
                    data-testid={`volume-section-${vol.id}`}
                  >
                    <div className="volume-title">
                      <span title={vol.id}>{vol.title}</span>
                      <button type="button" className="btn btn-ghost new-chapter-btn" data-testid={`new-chapter-${vol.id}`}
                        disabled={client === null || busy} onClick={() => void handleCreateChapter(vol.id, volChapters.length)}>
                        <InkIcon name="add" size={14} />新建章节
                      </button>
                    </div>
                    {volChapters.length === 0 ? (
                      <div className="empty-volume-note">本卷暂无可读章节</div>
                    ) : (
                      volChapters.map((ch, index) => (
                        <div key={ch.id} className="chapter-row">
                        <button
                          type="button"
                          aria-keyshortcuts="Alt+ArrowUp Alt+ArrowDown"
                          onKeyDown={(event) => {
                            if (!event.altKey || event.nativeEvent.isComposing || event.repeat ||
                              (event.key !== "ArrowUp" && event.key !== "ArrowDown")) return;
                            event.preventDefault();
                            beginMaintenance({ kind: "move", chapterId: ch.id, direction: event.key === "ArrowUp" ? "up" : "down" });
                          }}
                          className="nav-item"
                          data-testid={`chapter-item-${ch.id}`}
                          data-chapter-id={ch.id}
                          title={`${ch.title} · ${ch.relPath} · ${ch.id} · order ${ch.order}`}
                          aria-current={selectionKey === `id:${ch.id}` ? "page" : undefined}
                          data-active={selectionKey === `id:${ch.id}`}
                          onClick={() => void handleReadById(ch.id)}
                        >
                          <div className="nav-item-main">
                            <span className="chapter-number">{String(index + 1).padStart(2, "0")}</span>
                            <span className="nav-item-title">{ch.title}</span>
                          </div>
                          {ch.hasOrderConflict && <div className="nav-item-meta">同卷 order 重复 · {ch.order}</div>}
                        </button>
                        <div className="chapter-step">
                          {(["up", "down"] as const).map((direction) => {
                            const up = direction === "up";
                            const label = (up ? "前移" : "后移") + "《" + ch.title + "》";
                            return <button key={direction} type="button" data-testid={"chapter-" + direction + "-" + ch.id}
                              title={label + (up ? " · ⌥ ↑" : " · ⌥ ↓")} aria-label={label}
                              disabled={client === null || busy || (up ? index === 0 : index === volChapters.length - 1)}
                              onClick={() => beginMaintenance({ kind: "move", chapterId: ch.id, direction })}>
                              <InkIcon name={direction} size={16} /></button>;
                          })}
                        </div>
                        </div>
                      ))
                    )}
                  </div>
                );
              })}
            </section>

            {studio !== null && client !== null && <section className="rail-section" aria-label="剧情与伏笔">
              <div className="rail-heading">
                <span>剧情与伏笔</span>
                <span>{listing.book.foreshadows.length} 条</span>
              </div>
              <div className="rail-tools impact-actions">
                <button type="button" className="zstudio-link" data-testid="studio-outline-discuss" onClick={() => {
                  setLaunchRequest({ id: crypto.randomUUID(), instruction: "", matrix: true });
                  setStudioOpen(true);
                }}>大纲矩阵</button>
                <StudioImpact key={listing.mountId + ":" + maintenanceEpoch} client={client} listing={listing} onOpenSource={openSource} />
              </div>
              {listing.book.foreshadows.map((line) => {
                const summaryNote = formatForeshadowExcerpt(line.note);
                return <details key={line.id} className="thread-anchor" data-testid="studio-thread">
                <summary data-testid="thread-summary" title={line.note}>
                  <span className="thread-summary-head">
                    <span className="thread-summary-chapter">{chapterTitleMap.get(line.plantedAt.chapter) ?? line.plantedAt.chapter}</span>
                    <span className="thread-summary-status">{line.resolvedAt === undefined ? "待回收" : "已记回收"}</span>
                  </span>
                  {summaryNote.length > 0 && (
                    <span className="thread-summary-note" data-testid="thread-summary-note">{summaryNote}</span>
                  )}
                </summary>
                <p>{line.note}</p>
                <div className="thread-actions">
                  {line.resolvedAt === undefined ?
                    <button type="button" className="zstudio-link thread-change" data-testid="thread-resolve"
                      onClick={() => beginMaintenance({ kind: "resolve", id: line.id })}>{hasSelection ? "在选区回收" : "标记回收"}</button> :
                    <button type="button" className="zstudio-link thread-change" data-testid="thread-reopen"
                      onClick={() => beginMaintenance({ kind: "reopen", id: line.id })}>撤销回收</button>}
                  <button type="button" className="zstudio-link" data-testid="studio-thread-source" onClick={() => void traceSource(line.plantedAt, false)}>查看来源</button>
                  {"after" in line.plantedAt && <button type="button" className="zstudio-link" data-testid="studio-thread-discuss"
                    onClick={() => void traceSource(line.plantedAt, true)}>从原句开主题</button>}
                  {line.resolvedAt !== undefined && <button type="button" className="zstudio-link"
                    onClick={() => void traceSource(line.resolvedAt!, false)}>查看回收处</button>}
                </div>
              </details>;
              })}
            </section>}
            <section className="rail-section">
              <div className="rail-heading">
                <span>人物与设定</span>
                <span>{listing.entities.length} 项</span>
              </div>
              {listing.entities.length === 0 ? (
                <div className="empty-volume-note">暂无人物或设定</div>
              ) : (
                listing.entities.map((ent) => (
                  <button
                    key={ent.id}
                    type="button"
                    className="nav-item"
                    data-testid={`entity-item-${ent.id}`}
                    data-entity-id={ent.id}
                    data-active={selectionKey === `id:${ent.id}`}
                    onClick={() => void handleReadById(ent.id)}
                  >
                    <div className="nav-item-main">
                      <span className="nav-item-title">{ent.name}</span>
                      <span className="badge badge-neutral">
                        {entityKindLabel(ent.kind)} · {ent.factCount}
                      </span>
                    </div>
                    {ent.aliases.length > 0 && <div className="nav-item-meta">{ent.aliases.join(" / ")}</div>}
                  </button>
                ))
              )}
            </section>

            {(listing.pausedChapterIds.length > 0 ||
              listing.pausedEntityIds.length > 0 ||
              diagnosticItems.length > 0) && (
              <section className="rail-section" data-testid="workspace-diagnostics-section">
                <div className="rail-heading">
                  <span>冲突与异常原件</span>
                  <span>{diagnosticItems.length} 条</span>
                </div>

                {listing.pausedChapterIds.map((group) => (
                  <div
                    key={group.id}
                    className="paused-card"
                    data-testid={`paused-chapter-${group.id}`}
                  >
                    <div className="paused-card-head">
                      <span>章 ID {group.id} · 按 ID 读取已暂停</span>
                      <button
                        type="button"
                        className="btn btn-ghost paused-probe-btn"
                        data-testid={`probe-paused-id-${group.id}`}
                        onClick={() => void handleReadById(group.id)}
                      >
                        校验按 ID 暂停
                      </button>
                    </div>
                    <div className="paused-card-paths">{group.paths.join(" | ")}</div>
                  </div>
                ))}

                {listing.pausedEntityIds.map((group) => (
                  <div
                    key={group.id}
                    className="paused-card"
                    data-testid={`paused-entity-${group.id}`}
                  >
                    <div className="paused-card-head">
                      <span>实体 ID {group.id} · 待复核</span>
                    </div>
                    <div className="paused-card-paths">
                      {group.reason}：{group.paths.join(" | ")}
                    </div>
                  </div>
                ))}

                {diagnosticItems.map((diag, idx) => (
                  <button
                    key={`${diag.diagnosticPath}::${diag.code}::${idx}`}
                    type="button"
                    className="nav-item"
                    data-testid={`diagnostic-item-${diag.diagnosticPath}`}
                    data-diagnostic-path={diag.diagnosticPath}
                    data-diagnostic-code={diag.code}
                    data-active={selectionKey === `diag:${diag.diagnosticPath}`}
                    onClick={() => {
                      if (diag.previewable) {
                        void handleReadDiagnosticPath(diag.diagnosticPath);
                      } else if (diag.code === "DUPLICATE_CHAPTER_ORDER" && diag.chapterId) {
                        void handleReadById(diag.chapterId);
                      }
                    }}
                  >
                    <div className="nav-item-main">
                      <span className="badge badge-conflict">{diag.code}</span>
                      {diag.line !== undefined && (
                        <span className="badge badge-warn">
                          L{diag.line}
                          {diag.column !== undefined ? `:${diag.column}` : ""}
                        </span>
                      )}
                    </div>
                    <div className="nav-item-meta">{diag.diagnosticPath}</div>
                    <div className="nav-item-desc">{diag.message}</div>
                  </button>
                ))}
              </section>
            )}

            {recoveries.length > 0 && (
              <section className="rail-section" aria-label="待处理的本机稿">
                <div className="rail-heading"><span>本机恢复稿</span><span>{recoveries.length}</span></div>
                {recoveries.map((item) => (
                  <button key={item.saveId} type="button" className="nav-item" disabled={client === null}
                    data-testid={`recovery-item-${item.saveId}`} onClick={() => void showCandidate(item)}>
                    <span className="nav-item-title">{item.relPath.split("/").at(-1)}</span>
                    <span className="nav-item-meta">{new Date(item.updatedAt).toLocaleString("zh-CN")} · 版本 {item.editSeq}</span>
                  </button>
                ))}
              </section>
            )}

            <div className="rail-footer" data-testid="styles-summary-footer"
              title={!listing.styles.present ? "可以直接写，也可以在指令里说明想要的文风。" : undefined}>
              {!listing.styles.present
                ? "文风自定 · 未配置 styles.yaml"
                : listing.styles.healthy
                  ? `文风 · 已加载 ${listing.styles.profiles.length} 个档案`
                  : "文风待复核 · 见诊断列表"}
            </div>
          </aside>

          <div className="workspace-center" data-companion={studioOpen && docked !== null && chapter !== null}>
            {studio !== null && client !== null && <StudioDesk key={listing.mountId} client={studio} listing={listing}
              profiles={shellState.profiles} profileStates={shellState.profileStates} profilesCorrupt={shellState.profilesCorrupt}
              chapterId={chapter?.document.id ?? null} visible={studioOpen}
              onShow={() => { setStudioOpen(true); setShowStudioChapters(false); }} onClose={() => setStudioOpen(false)}
              captureTarget={captureWritingTarget} onAdopt={adoptWritingCandidate} onReadChapter={handleReadById}
              hasSelection={hasSelection} session={chapter} onDockChange={setDocked}
              onPlant={() => beginMaintenance({ kind: "plant" })} maintenanceEpoch={maintenanceEpoch}
              onOpenSource={openSource} onFocusBody={() => chapterEditorRef.current?.focusBody(true)}
              onConfigure={() => window.zhibiShell.configureProfile()} factClient={client}
              onFactSaved={() => void handleRefreshListing()} launchRequest={launchRequest}
              onboardingEntry={firstChapterStudioActive ? undefined : onboardingEntry}
              firstChapterIdea={activeFirstStudio?.idea}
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
                  setBookCueDismissed(true);
                }}
                onComplete={() => {
                  setFirstChapter(null);
                  setResumableFirstChapter(null);
                  setBookCueDismissed(true);
                  updateOnboardingStatus("completed");
                }}
              />
            )}
            <main ref={formalStage} className="stage-center formal-stage" data-composing={composing}
              onWheelCapture={(event) => { if (docked) event.currentTarget.dataset.freeReading = "true"; }}
              onPointerDownCapture={(event) => { if (docked) event.currentTarget.dataset.freeReading = "true"; }}
              onKeyDownCapture={(event) => { if (docked && ["PageUp", "PageDown", "Home", "End"].includes(event.key)) event.currentTarget.dataset.freeReading = "true"; }}
              onScroll={rememberReading}
              hidden={studioOpen && (!docked || chapter === null) && studio !== null && !chapter?.view.leavePending && !composing}>
            <div className="stage-inner">
              {showBookCue && (
                <BookOnboardingCue
                  mode={bookCueMode}
                  actionLabel={bookCueMode === "empty" && studio !== null ? "打开工作台" : "查看新手引导"}
                  onAction={() => {
                    if (bookCueMode === "empty" && studio !== null) setStudioOpen(true);
                    else handleOpenGuide(1);
                  }}
                  onDismiss={() => {
                    setBookCueDismissed(true);
                    if (onboardingPref.status === "pending") updateOnboardingStatus("completed");
                  }}
                />
              )}
              {readError && (
                <div className="error-banner" role="alert" data-testid="read-error-banner">
                  {readError}
                </div>
              )}

              {!activeDoc && (
                <div className="empty-stage" data-testid="mounted-empty-stage">
                  <h1>{listing.book.title}</h1>
                  <p>{listing.book.volumes.length} 卷 · {listing.chapters.length} 章 · {listing.entities.length} 项设定</p>
                  {diagnosticItems.length > 0 ? <p>左侧有 {diagnosticItems.length} 条文件诊断待核对。</p> :
                    firstChapterStudioActive && listing.chapters.length === 0 ? (
                      <p data-testid="first-empty-cue">
                        点「新建第一章」就能跟着提示动笔。想用 AI 起草，可以回到工作台。
                      </p>
                    ) : (
                      <p>直接新建第一章开始自己写，或打开创作工作台构思与起草。</p>
                    )}
                  {listing.chapters.length === 0 && listing.book.volumes[0] && (
                    <div className="empty-stage-actions">
                      <button
                        type="button"
                        className="btn btn-primary"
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
                          className="btn"
                          data-testid="empty-stage-open-studio"
                          onClick={() => setStudioOpen(true)}
                        >
                          <InkIcon name="quill" />打开创作工作台
                        </button>
                      )}
                    </div>
                  )}
                </div>
              )}

              {orphan !== null && <OrphanRecovery candidate={orphan.candidate} comparison={orphan.comparison} onClose={() => setOrphan(null)} />}
              {chapter !== null && <ChapterEditor key={chapter.id} session={chapter}
                companionSpan={studioOpen && docked?.chapterId === chapter.document.id && docked.checkoutToken === chapter.document.checkoutToken ? docked.span : null} client={client} candidate={candidate}
                onSelectionChange={setHasSelection} clearCandidate={() => setCandidate(null)} onEditorReady={registerChapterEditor} />}

              {activeDoc?.kind === "entity" && (
                <article data-testid="entity-viewer">
                  <header className="doc-header">
                    <h1 data-testid="entity-name">{activeDoc.name}</h1>
                    <div className="doc-meta-row">
                      <span className="mono-tag" data-testid="doc-id">
                        {activeDoc.id}
                      </span>
                      <span className="mono-tag" data-testid="doc-relpath">
                        {activeDoc.relPath}
                      </span>
                      <span className="badge badge-neutral" data-testid="entity-kind-label">
                        {entityKindLabel(activeDoc.entityKind)}
                      </span>
                      {activeDoc.aliases.length > 0 && (
                        <span className="mono-tag">
                          别名：{activeDoc.aliases.join("、")}
                        </span>
                      )}
                      <span className="mono-tag">
                        {activeDoc.hasBom ? "UTF-8 BOM" : "UTF-8"} · {activeDoc.lineEnding}
                      </span>
                    </div>
                  </header>

                  <div className="facts-list" data-testid="entity-facts">
                    {activeDoc.facts.length === 0 && activeDoc.diagnostics.length === 0 && (
                      <div className="empty-volume-note">该实体尚未登记事实条目</div>
                    )}
                    {activeDoc.facts.map((fact) => (
                      <div key={fact.id} className="fact-card" data-testid="entity-fact-card">
                        <div className="doc-meta-row">
                          <span className="mono-tag">{fact.id}</span>
                          {fact.slot !== undefined && <span className="badge badge-neutral">状态槽：{fact.slot}</span>}
                        </div>
                        <div className="fact-text">{fact.text}</div>
                        {fact.source !== "author" && <div className="thread-actions">
                          <button type="button" className="zstudio-link" data-testid="studio-fact-source"
                            onClick={() => { if (fact.source !== "author") void traceSource(fact.source, false); }}>查看原句依据</button>
                        </div>}
                        <div className="fact-timeline" data-testid="entity-fact-timeline">
                          {formatFactTimeline(fact, chapterTitleMap)}
                        </div>
                      </div>
                    ))}
                    {activeDoc.diagnostics.map((diagnostic) => (
                      <div key={diagnostic.field} className="fact-card" data-testid="entity-fact-needs-review">
                        <div className="doc-meta-row">
                          <span className="badge badge-warn">待复核</span>
                          {diagnostic.factId !== undefined && <span className="mono-tag">{diagnostic.factId}</span>}
                        </div>
                        {diagnostic.evidence?.text !== undefined && <div className="fact-text">{diagnostic.evidence.text}</div>}
                        <div className="nav-item-meta">{diagnostic.message}</div>
                      </div>
                    ))}
                  </div>

                  <pre className="raw-block" data-testid="entity-raw-yaml">
                    {activeDoc.rawText}
                  </pre>
                </article>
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
    </div>
  );
}
