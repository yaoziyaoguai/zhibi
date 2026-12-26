import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from "react";
import type { CreateBookRejection } from "@zhibi/book/client";
import type { RecentBookRecord } from "../shared/shell-contract.js";
import { InkIcon } from "./InkIcon.js";
import { ShelfOnboarding } from "./OnboardingGuide.js";
import {
  HERO_INSPIRATION_PRESETS,
  shelfPathGuidance,
  type OnboardingEntryIntent,
  type OnboardingPath,
} from "./onboarding-state.js";
import "./bookshelf.css";
import { FIRST_IDEA_MAX_LENGTH, FirstChapterStart, type FirstChapterStartStep } from "./FirstChapterStart.js";

const useIsomorphicLayoutEffect = typeof window !== "undefined" ? useLayoutEffect : useEffect;

export interface ShelfErrorDetail {
  readonly summary: string;
  readonly guidance?: string;
  readonly entries?: readonly string[];
  readonly detailTitle?: string;
}

export interface NewBookTargetHint {
  readonly bookDir: string;
  readonly folderName: string;
  readonly effectiveTitle: string;
  readonly usesFolderName: boolean;
}

export function formatCreateRejection(
  rejection: CreateBookRejection | undefined,
  fallbackMessage?: string,
): ShelfErrorDetail {
  if (!rejection) {
    return {
      summary: fallbackMessage?.trim() || "所选文件夹暂时不能用来新建这本书，请换一个空文件夹。",
      guidance: "已保留你填写的书名与保存位置，请改选空文件夹后再试。",
    };
  }
  const entries = rejection.offendingEntries.filter((entry) => entry.length > 0);
  if (rejection.code === "disallowed_existing_entries") {
    return {
      summary: "所选文件夹已有其他文件，不能用来新建这本书，请换一个空文件夹。",
      guidance: "新建需要空文件夹（可保留 .git、.gitignore、.DS_Store）。已保留你填写的书名与保存位置。",
      entries,
      detailTitle: entries.length > 0 ? `查看 ${entries.length} 项已有文件` : "查看详情",
    };
  }
  if (rejection.code === "target_not_directory") {
    return {
      summary: "所选位置已是同名文件，不能用来新建这本书，请换一个空文件夹。",
      guidance: "已保留你填写的书名与保存位置，请改选文件夹或更换名称。",
      entries,
      detailTitle: "查看冲突项",
    };
  }
  if (rejection.code === "parent_not_directory") {
    return {
      summary: "上级位置不是有效文件夹，暂时无法在这里新建这本书。",
      guidance: "请重新选择已存在的文件夹。已保留你填写的书名与保存位置。",
      entries,
    };
  }
  return {
    summary: fallbackMessage?.trim() || rejection.message || "所选文件夹暂时不能用来新建这本书，请换一个空文件夹。",
    guidance: "已保留你填写的书名与保存位置。",
    entries,
  };
}

export function createNewButtonLabel(directory: string): "新建一本书" | "选择新书目录" {
  return directory.trim().length > 0 ? "新建一本书" : "选择新书目录";
}

export function formatNewBookTargetHint(directory: string, title: string): NewBookTargetHint | null {
  const bookDir = directory.trim();
  if (bookDir.length === 0) return null;
  const segments = bookDir.split(/[\\/]+/).filter((part) => part.length > 0);
  const folderName = segments.at(-1) ?? bookDir;
  const trimmedTitle = title.trim();
  if (trimmedTitle.length > 0) {
    return { bookDir, folderName, effectiveTitle: trimmedTitle, usesFolderName: false };
  }
  return {
    bookDir,
    folderName,
    effectiveTitle: folderName || "未命名作品",
    usesFolderName: true,
  };
}

export function isRecentBookPath(directory: string, books: readonly RecentBookRecord[]): boolean {
  const trimmed = directory.trim();
  return trimmed.length > 0 && books.some((book) => book.bookDir === trimmed);
}

export function resolveShelfOpenPath(directory: string): string {
  return directory.trim().length > 0 ? directory : "";
}

// 切书抽屉打开或重回书架时，不把先前打开旧书遗留的目录带进下一次新建。
export function shouldClearStaleDirectoryOnMount(input: {
  readonly home: boolean;
  readonly directory: string;
  readonly books: readonly RecentBookRecord[];
  readonly hasError: boolean;
}): boolean {
  if (input.hasError || input.directory.trim().length === 0) return false;
  if (!input.home) return true;
  return isRecentBookPath(input.directory, input.books);
}

export function shouldAutoExpandShelfPath(input: {
  readonly recent: boolean;
  readonly directory: string;
  readonly title: string;
  readonly selectedPath: OnboardingPath | null;
  readonly error: string | ShelfErrorDetail | null;
}): boolean {
  if (input.directory.trim().length > 0) return true;
  if (input.error !== null && typeof input.error !== "string") return true;
  if (
    input.recent &&
    (input.title.trim().length > 0 || input.selectedPath === "discuss" || input.selectedPath === "draft")
  ) {
    return true;
  }
  return false;
}

export interface ShelfOnboardingConfig {
  readonly visible: boolean;
  readonly selectedPath: OnboardingPath | null;
  readonly hasConfiguredProfile: boolean;
  readonly notice?: string;
  readonly onSelectPath: (path: OnboardingPath | null) => void;
  readonly onOpenProfile: () => void;
  readonly onOpenPanel: () => void;
  readonly onSkip: () => void;
}

export function ShelfErrorBanner({ error }: { readonly error: string | ShelfErrorDetail | null }) {
  if (!error) return null;
  if (typeof error === "string") {
    return <div className="error-banner" role="alert" data-testid="action-error-banner">{error}</div>;
  }
  return (
    <div className="error-banner shelf-error-banner" role="alert" data-testid="action-error-banner">
      <p className="shelf-error-summary">{error.summary}</p>
      {error.guidance && <p className="shelf-error-guidance">{error.guidance}</p>}
      {error.entries && error.entries.length > 0 && (
        <details className="shelf-error-details" data-testid="create-rejection-details" open={error.entries.length <= 3}>
          <summary>{error.detailTitle ?? `查看 ${error.entries.length} 项已有文件`}</summary>
          <ul className="shelf-error-entries">
            {error.entries.map((entry) => <li key={entry}><code>{entry}</code></li>)}
          </ul>
        </details>
      )}
    </div>
  );
}

export interface ShelfProps {
  home: boolean;
  books: readonly RecentBookRecord[];
  busy: boolean;
  error: string | ShelfErrorDetail | null;
  directory: string;
  title: string;
  onDirectory: (directory: string) => void;
  onTitle: (title: string) => void;
  onPick: () => void;
  onOpen: (path: string) => void;
  onCreate: () => void;
  readonly onGuidedCreate?: (idea: string) => void;
  readonly onHeroCreate?: (idea: string, intent: OnboardingEntryIntent) => void;
  readonly onImportManuscript?: () => void;
  readonly guidedOpen?: boolean;
  readonly onGuidedOpenChange?: (open: boolean) => void;
  onDismiss: () => void;
  onboarding?: ShelfOnboardingConfig;
}

const openedDate = new Intl.DateTimeFormat("zh-CN", { month: "short", day: "numeric" });

function visualUnits(text: string): number {
  let units = 0;
  for (const ch of text) units += (ch.codePointAt(0) ?? 0) > 0x2e7f ? 2 : 1;
  return units;
}

// 尾段相同时逐级补回父目录。宁可换行，也要保留能够区分两个书根的那一层。
function compactPath(
  dir: string,
  allDirs: readonly string[],
  sameTitle: boolean,
  maxUnits: number,
): readonly [string, string] {
  if (visualUnits(dir) <= maxUnits) return ["", dir];
  const starts = Array.from(dir.matchAll(/[\\/](?=[^\\/])/g), (match) => match.index);
  let index = starts.length - 2;
  if (!sameTitle && visualUnits(dir.slice(starts[index] ?? 0)) > maxUnits) index++;
  for (; index >= 0; index--) {
    const start = starts[index]!;
    const tail = dir.slice(start);
    if (!allDirs.some((other) => other !== dir && other.endsWith(tail))) return [dir.slice(0, start), tail];
  }
  return ["", dir];
}

export function BookShelf({
  home,
  books,
  busy,
  error,
  directory,
  title,
  onDirectory,
  onTitle,
  onPick,
  onOpen,
  onCreate,
  onGuidedCreate,
  onHeroCreate,
  onImportManuscript,
  guidedOpen,
  onGuidedOpenChange,
  onDismiss,
  onboarding,
}: ShelfProps) {
  const pathInput = useRef<HTMLInputElement>(null);
  const titleInputRef = useRef<HTMLInputElement>(null);
  const createNewBtnRef = useRef<HTMLButtonElement>(null);
  const firstStartBtnRef = useRef<HTMLButtonElement>(null);
  const heroIdeaRef = useRef<HTMLTextAreaElement>(null);
  const heroIdeaComposingRef = useRef(false);
  const dirEditedRef = useRef(false);
  const pickingForOpenRef = useRef(false);
  const clearedOnMountRef = useRef(false);

  const [uncontrolledGuidedOpen, setUncontrolledGuidedOpen] = useState(false);
  const isGuidedOpen = guidedOpen ?? uncontrolledGuidedOpen;
  const setGuidedOpen = (next: boolean) => {
    if (guidedOpen === undefined) setUncontrolledGuidedOpen(next);
    onGuidedOpenChange?.(next);
  };
  const [guidedStep, setGuidedStep] = useState<FirstChapterStartStep>(1);
  const [guidedIdea, setGuidedIdea] = useState("");
  const [heroEmptyHint, setHeroEmptyHint] = useState(false);
  const [localDiscussMode, setLocalDiscussMode] = useState(false);

  const recent = books.length > 0;
  const bookDirs = books.map((book) => book.bookDir);
  const hasDir = directory.trim().length > 0;
  const hasTitle = title.trim().length > 0;
  const hasHeroIdea = guidedIdea.trim().length > 0;
  const newBookTarget = formatNewBookTargetHint(directory, title);
  const showOnboarding = home && Boolean(onboarding?.visible);
  const showGuided = home && isGuidedOpen && (guidedOpen !== undefined || showOnboarding);
  const activeSelectedPath = showOnboarding ? (onboarding?.selectedPath ?? null) : null;
  const autoExpandPath = shouldAutoExpandShelfPath({
    recent,
    directory,
    title,
    selectedPath: activeSelectedPath,
    error,
  });
  const [pathOpen, setPathOpen] = useState(
    () =>
      !shouldClearStaleDirectoryOnMount({
        home,
        directory,
        books,
        hasError: error !== null,
      }) && autoExpandPath,
  );

  useIsomorphicLayoutEffect(() => {
    if (
      !dirEditedRef.current &&
      shouldClearStaleDirectoryOnMount({
        home,
        directory,
        books,
        hasError: error !== null,
      })
    ) {
      clearedOnMountRef.current = true;
      onDirectory("");
    }
    if (!home) pathInput.current?.focus();
  }, [home]);

  useEffect(() => {
    if (clearedOnMountRef.current) {
      clearedOnMountRef.current = false;
      return;
    }
    if (pickingForOpenRef.current) {
      if (directory.trim().length > 0) {
        pickingForOpenRef.current = false;
        onDirectory("");
      }
      return;
    }
    if (autoExpandPath) {
      setPathOpen(true);
    }
  }, [directory, onDirectory, autoExpandPath]);

  useEffect(() => {
    if ((!home || (guidedOpen === undefined && !showOnboarding)) && isGuidedOpen) {
      if (guidedOpen === undefined) setUncontrolledGuidedOpen(false);
      onGuidedOpenChange?.(false);
    }
  }, [home, guidedOpen, showOnboarding, isGuidedOpen, onGuidedOpenChange]);

  const guidance = showOnboarding && onboarding
    ? shelfPathGuidance(onboarding.selectedPath, {
        hasRecentBooks: recent,
        hasDir,
        hasConfiguredProfile: onboarding.hasConfiguredProfile,
      })
    : { highlight: "none" as const, hint: null };

  const isCreatePath = showOnboarding && guidance.highlight === "create";
  const isOpenPath = guidance.highlight === "open";
  const discussActive = showOnboarding
    ? onboarding?.selectedPath === "discuss"
    : localDiscussMode;
  const heroIntent: OnboardingEntryIntent = discussActive ? "discuss" : "draft";

  const welcomeOpenClass = isOpenPath ? "btn btn-primary" : "btn";
  const welcomeCreateClass = isOpenPath
    ? "btn"
    : !showOnboarding || isCreatePath || hasDir
      ? "btn btn-primary"
      : "btn shelf-action-ready";
  const recentOpenClass = isOpenPath ? "btn btn-primary"
    : !isCreatePath && hasDir ? "btn shelf-action-ready" : "btn";
  const recentCreateClass = isOpenPath
    ? "btn"
    : isCreatePath
      ? "btn btn-primary"
      : hasDir && hasTitle
        ? "btn shelf-action-ready"
        : "btn";
  const drawerOpenClass = hasDir && !hasTitle ? "btn shelf-action-ready" : "btn";
  const drawerCreateClass = !recent || (hasDir && hasTitle) ? "btn btn-primary" : "btn";

  function handleDirectoryChange(value: string) {
    dirEditedRef.current = true;
    pickingForOpenRef.current = false;
    onDirectory(value);
  }

  function handlePickFromShelf() {
    if (busy) return;
    dirEditedRef.current = true;
    pickingForOpenRef.current = false;
    onPick();
  }

  function handleOpenFromShelf() {
    if (busy) return;
    const target = resolveShelfOpenPath(directory);
    if (target.length > 0) {
      pickingForOpenRef.current = false;
      onOpen(target);
      onDirectory("");
      return;
    }
    pickingForOpenRef.current = true;
    onOpen("");
  }

  function handleOpenRecent(bookDir: string) {
    if (busy) return;
    pickingForOpenRef.current = false;
    onOpen(bookDir);
    onDirectory("");
  }

  function handleCreateFromShelf() {
    if (busy) return;
    pickingForOpenRef.current = false;
    onCreate();
  }

  function handleHeroLaunch() {
    if (busy) return;
    pickingForOpenRef.current = false;
    if (hasHeroIdea) {
      setHeroEmptyHint(false);
      if (isRecentBookPath(directory, books) && error === null) {
        onDirectory("");
      }
      if (onHeroCreate) {
        onHeroCreate(guidedIdea, heroIntent);
      } else if (onGuidedCreate) {
        onGuidedCreate(guidedIdea);
      }
      return;
    }
    if (!onHeroCreate && showOnboarding) {
      setGuidedStep(1);
      setGuidedOpen(true);
      return;
    }
    setHeroEmptyHint(true);
    heroIdeaRef.current?.focus();
  }

  function handleExitGuided() {
    setGuidedOpen(false);
    requestAnimationFrame(() => {
      firstStartBtnRef.current?.focus();
    });
  }

  function handleSelectHeroMode(nextIntent: OnboardingEntryIntent) {
    if (busy) return;
    pickingForOpenRef.current = false;
    if (showOnboarding && onboarding) {
      onboarding.onSelectPath(nextIntent === "discuss" ? "discuss" : null);
    } else {
      setLocalDiscussMode(nextIntent === "discuss");
    }
    heroIdeaRef.current?.focus();
  }

  function handleToggleDiscuss() {
    if (busy) return;
    pickingForOpenRef.current = false;
    if (showOnboarding && onboarding) {
      const next: OnboardingPath | null = onboarding.selectedPath === "discuss" ? null : "discuss";
      onboarding.onSelectPath(next);
      return;
    }
    setLocalDiscussMode((prev) => !prev);
  }

  function handlePresetClick(presetId: (typeof HERO_INSPIRATION_PRESETS)[number]["id"]) {
    if (busy) return;
    const preset = HERO_INSPIRATION_PRESETS.find((item) => item.id === presetId);
    if (!preset) return;
    const presetText = heroIntent === "discuss" ? preset.discussText : preset.draftText;
    const isSame = guidedIdea === presetText;
    setGuidedIdea(isSame ? "" : presetText);
    setHeroEmptyHint(false);
    heroIdeaRef.current?.focus();
  }

  function handlePathKeyDown(event: ReactKeyboardEvent<HTMLInputElement>) {
    if (event.key !== "Enter" || event.nativeEvent.isComposing || event.repeat || busy) return;
    event.preventDefault();
    if (isCreatePath) {
      if (hasDir) titleInputRef.current?.focus();
      else handlePickFromShelf();
      return;
    }
    handleOpenFromShelf();
  }

  function handleTitleKeyDown(event: ReactKeyboardEvent<HTMLInputElement>) {
    if (event.key !== "Enter" || event.nativeEvent.isComposing || event.repeat || busy) return;
    event.preventDefault();
    handleCreateFromShelf();
  }

  function renderRecentList() {
    return (
      <div className="recent-list" data-testid="recent-books-list">
        {books.map((book, index) => {
          const featured = home && index === 0;
          const sameTitle = books.some((other) => other.bookDir !== book.bookDir && other.title === book.title);
          const [pathPrefix, pathTail] = compactPath(book.bookDir, bookDirs, sameTitle, featured ? 42 : 26);
          const dateLabel = Number.isFinite(new Date(book.lastOpenedAt).getTime())
            ? openedDate.format(book.lastOpenedAt)
            : null;
          const tone = Array.from(book.title).reduce((shade, letter) => (shade * 3 + letter.codePointAt(0)!) % 5, 0);
          return (
            <button
              type="button"
              key={book.bookDir}
              className="recent-chip"
              data-testid="recent-book-item"
              data-book-dir={book.bookDir}
              data-featured={featured || undefined}
              disabled={busy}
              title={book.bookDir}
              onClick={() => handleOpenRecent(book.bookDir)}
            >
              <span className="book-spine" aria-hidden="true" data-ink={tone}>
                <span className="book-slip">{Array.from(book.title)[0]}</span>
              </span>
              <span className="recent-copy">
                {featured && (
                  <span className="recent-eyebrow">
                    上次打开{dateLabel ? ` · ${dateLabel}` : ""}
                  </span>
                )}
                <span className="recent-chip-title">{book.title}</span>
                <span className="recent-chip-path" data-truncated={pathPrefix.length > 0}>
                  {pathPrefix && <span className="sr-only">{pathPrefix}</span>}
                  <span className="path-tail">{pathTail}</span>
                </span>
              </span>
              {featured ? (
                <span className="recent-open-cue" aria-hidden="true">
                  继续写<InkIcon name="right" size={14} />
                </span>
              ) : (
                <>
                  {dateLabel && <span className="recent-time">{dateLabel}</span>}
                  <InkIcon name="right" size={14} />
                </>
              )}
            </button>
          );
        })}
      </div>
    );
  }

  function renderTargetHint() {
    if (!newBookTarget) return null;
    return (
      <p className="shelf-target-hint" data-testid="new-book-target-hint" title={newBookTarget.bookDir}>
        将在文件夹「{newBookTarget.folderName}」中新建
        {newBookTarget.usesFolderName ? "，默认以此作为书名" : `《${newBookTarget.effectiveTitle}》`}
      </p>
    );
  }

  return (
    <section
      className="book-shelf"
      data-home={home}
      data-testid="launcher-panel"
      aria-label="书架"
      onKeyDown={(event) => {
        if (!event.nativeEvent.isComposing && event.key === "Escape" && !home && !busy) {
          event.preventDefault();
          onDismiss();
        }
      }}
    >
      <div className="shelf-inner" data-testid={home ? "idle-welcome-view" : undefined}>
        {showGuided ? (
          <FirstChapterStart
            step={guidedStep}
            idea={guidedIdea}
            directory={directory}
            title={title}
            busy={busy}
            error={error}
            onIdea={setGuidedIdea}
            onStepChange={setGuidedStep}
            onDirectory={handleDirectoryChange}
            onTitle={onTitle}
            onPick={handlePickFromShelf}
            onCreate={(idea) => onGuidedCreate?.(idea)}
            onExit={handleExitGuided}
          />
        ) : home ? (
          <div className="shelf-hero-layout">
            <header className="shelf-heading" data-onboarding={showOnboarding || undefined}>
              <div className="shelf-heading-badge">
                <InkIcon name="sparkle" size={13} />
                <span>本地 Markdown · AI 协创工作台</span>
              </div>
              <h1>{showOnboarding ? "今天想写什么故事？" : recent ? "继续你的创作" : "写下第一章"}</h1>
              <p>
                {showOnboarding
                  ? "输入一句话灵感即可直接开新书起草，或从下方新建空白书、打开本机书稿。"
                  : recent
                    ? "点开最近的作品继续写，或在上方用一句新灵感开启新书。"
                    : "正文以 Markdown 保存在本机文件夹，随时自己写或让 AI 陪写。"}
              </p>
              {showOnboarding && onboarding && (
                <ShelfOnboarding
                  hasRecentBooks={recent}
                  hasDir={hasDir}
                  hasConfiguredProfile={onboarding.hasConfiguredProfile}
                  selectedPath={onboarding.selectedPath}
                  busy={busy}
                  notice={onboarding.notice}
                  onSelectPath={onboarding.onSelectPath}
                  onOpenProfile={onboarding.onOpenProfile}
                  onOpenPanel={onboarding.onOpenPanel}
                  onSkip={onboarding.onSkip}
                />
              )}
            </header>

            <section
              className="hero-composer-card"
              data-testid="hero-inspiration-card"
              aria-label="一句话开始新故事"
            >
              <textarea
                ref={heroIdeaRef}
                className="hero-idea-input"
                data-testid="first-idea"
                aria-label="你的故事想法"
                maxLength={FIRST_IDEA_MAX_LENGTH}
                rows={recent ? 2 : 3}
                value={guidedIdea}
                onChange={(event) => {
                  setGuidedIdea(event.target.value);
                  if (heroEmptyHint && event.target.value.trim().length > 0) setHeroEmptyHint(false);
                }}
                onCompositionStart={() => {
                  heroIdeaComposingRef.current = true;
                }}
                onCompositionEnd={() => {
                  heroIdeaComposingRef.current = false;
                }}
                onKeyDown={(event) => {
                  if (
                    event.key === "Enter" &&
                    (event.metaKey || event.ctrlKey) &&
                    !event.nativeEvent.isComposing &&
                    !heroIdeaComposingRef.current &&
                    !event.repeat
                  ) {
                    event.preventDefault();
                    handleHeroLaunch();
                  }
                }}
                placeholder={
                  discussActive
                    ? "说说你想聊的人物冲突、悬念设定，建书后先和 AI 一起推演走向…"
                    : "写下一句话灵感或开场画面，选好文件夹就能生成第一章初稿…"
                }
              />

              <div className="hero-presets-row" aria-label="灵感示例">
                {HERO_INSPIRATION_PRESETS.map((preset) => {
                  const text = heroIntent === "discuss" ? preset.discussText : preset.draftText;
                  const active = guidedIdea === text;
                  return (
                    <button
                      key={preset.id}
                      type="button"
                      className="hero-preset-chip"
                      data-testid={preset.testId}
                      aria-pressed={active}
                      disabled={busy}
                      onClick={() => handlePresetClick(preset.id)}
                    >
                      <InkIcon name="sparkle" size={12} />
                      <span>{active ? `清空 · ${preset.label}` : preset.label}</span>
                    </button>
                  );
                })}
              </div>

              {heroEmptyHint && (
                <p className="hero-inline-hint" role="status">
                  先写下一句故事念头，或点击上方灵感示例，再点开始创作。
                </p>
              )}

              <div className="hero-composer-foot">
                <div className="hero-mode-segment" role="group" aria-label="开篇方式">
                  <button
                    type="button"
                    className="hero-mode-btn"
                    aria-pressed={!discussActive}
                    disabled={busy}
                    onClick={() => handleSelectHeroMode("draft")}
                  >
                    <InkIcon name="wand" size={13} />
                    直出首章
                  </button>
                  <button
                    type="button"
                    className="hero-mode-btn"
                    data-testid={showOnboarding ? "onboarding-path-discuss" : "hero-mode-discuss"}
                    aria-pressed={discussActive}
                    disabled={busy}
                    onClick={handleToggleDiscuss}
                  >
                    <InkIcon name="chat" size={13} />
                    先聊走向
                  </button>
                </div>

                <div className="hero-submit-group">
                  <span className="hero-shortcut-cue">⌘Enter</span>
                  <button
                    ref={firstStartBtnRef}
                    type="button"
                    className="btn btn-primary hero-start-btn"
                    data-testid={showOnboarding ? "first-start" : "hero-start-btn"}
                    disabled={busy}
                    onClick={handleHeroLaunch}
                  >
                    <InkIcon name="sparkle" size={15} />
                    {hasHeroIdea
                      ? hasDir
                        ? "建书并开始创作"
                        : "选文件夹并开始"
                      : "带我写第一章"}
                    <InkIcon name="right" size={14} />
                  </button>
                </div>
              </div>
            </section>

            <ShelfErrorBanner error={error} />
            {renderTargetHint()}

            {recent ? (
              <div className="shelf-home-recent">
                <section className="shelf-recent" data-onboarding-highlight={isOpenPath ? "true" : undefined}>
                  <div className="shelf-recent-head">
                    <h2>最近作品 <span>{books.length}</span></h2>
                    <div className="shelf-recent-actions">
                      {onImportManuscript && (
                        <button
                          type="button"
                          className="btn shelf-import-btn"
                          data-testid="import-manuscript-btn"
                          disabled={busy}
                          onClick={onImportManuscript}
                        >
                          <InkIcon name="folder" size={14} />导入已有书稿
                        </button>
                      )}
                      <button
                        type="button"
                        className={recentOpenClass}
                        data-testid="open-existing-btn"
                        disabled={busy}
                        onClick={handleOpenFromShelf}
                      >
                        <InkIcon name="folder" size={14} />打开文件夹
                      </button>
                      <button
                        type="button"
                        ref={createNewBtnRef}
                        className={recentCreateClass}
                        data-testid="create-new-btn"
                        disabled={busy}
                        onClick={handleCreateFromShelf}
                      >
                        <InkIcon name="add" size={14} />{hasDir ? "新建一本书" : "新建空白书"}
                      </button>
                    </div>
                  </div>
                  {renderRecentList()}
                </section>

                <div className="shelf-utility-row">
                  <details className="shelf-path-fold" open={pathOpen}>
                    <summary
                      className="shelf-path-toggle"
                      data-testid="shelf-path-toggle"
                      onClick={(event) => {
                        event.preventDefault();
                        setPathOpen((prev) => !prev);
                      }}
                    >
                      <InkIcon name="down" size={13} />
                      <span>手动输入路径或填写新书名</span>
                      {(hasDir || hasTitle) && <span className="shelf-path-badge">已填写</span>}
                    </summary>
                    <div className="shelf-path-body shelf-path-body-recent">
                      <div className="shelf-location">
                        <label className="field-group">
                          <span className="field-label">本地路径</span>
                          <input
                            ref={pathInput}
                            type="text"
                            className="text-input"
                            data-testid="book-dir-input"
                            value={directory}
                            onChange={(event) => handleDirectoryChange(event.target.value)}
                            onKeyDown={handlePathKeyDown}
                            placeholder="粘贴本地文件夹路径，或点右侧选择目录"
                          />
                        </label>
                        <button
                          type="button"
                          className="btn"
                          data-testid="pick-dir-btn"
                          disabled={busy}
                          onClick={handlePickFromShelf}
                        >
                          <InkIcon name="folder" size={14} />选择目录
                        </button>
                      </div>
                      <label className="field-group shelf-title-field">
                        <span className="field-label">新建书名 <span>选填</span></span>
                        <input
                          ref={titleInputRef}
                          type="text"
                          className="text-input text-input-sans"
                          data-testid="new-book-title-input"
                          value={title}
                          onKeyDown={handleTitleKeyDown}
                          onChange={(event) => {
                            pickingForOpenRef.current = false;
                            onTitle(event.target.value);
                          }}
                          placeholder="默认使用文件夹名"
                        />
                      </label>
                    </div>
                  </details>
                  {!showOnboarding && onboarding && (
                    <button
                      type="button"
                      className="onboarding-link-btn onboarding-link-muted shelf-reopen-guide"
                      data-testid="shelf-reopen-guide"
                      disabled={busy}
                      onClick={() => {
                        pickingForOpenRef.current = false;
                        onboarding.onOpenPanel();
                      }}
                    >
                      重看引导
                    </button>
                  )}
                </div>
              </div>
            ) : (
              <div className="shelf-welcome-stack">
                <div className="shelf-welcome-grid" data-columns="2">
                  <section
                    className="shelf-intent-card shelf-mode-create"
                    aria-label="新建空白书"
                    data-onboarding-highlight={isCreatePath ? "true" : undefined}
                  >
                    <div className="shelf-intent-head">
                      <span className="shelf-intent-icon" aria-hidden="true">
                        <InkIcon name="add" size={16} />
                      </span>
                      <div className="shelf-intent-copy">
                        <h2>新建空白书</h2>
                        <p className="shelf-mode-desc">不配模型也能直接自己动笔，随时再用 AI 协助。</p>
                      </div>
                    </div>
                    <div className="shelf-intent-inline-form">
                      <input
                        ref={titleInputRef}
                        type="text"
                        aria-label="新建书名"
                        className="text-input text-input-sans"
                        data-testid="new-book-title-input"
                        value={title}
                        onKeyDown={handleTitleKeyDown}
                        onChange={(event) => {
                          pickingForOpenRef.current = false;
                          onTitle(event.target.value);
                        }}
                        placeholder="新书名（选填，默认用文件夹名）"
                      />
                      <button
                        type="button"
                        ref={createNewBtnRef}
                        className={welcomeCreateClass}
                        data-testid="create-new-btn"
                        disabled={busy}
                        onClick={handleCreateFromShelf}
                      >
                        <InkIcon name="add" size={14} />{createNewButtonLabel(directory)}
                      </button>
                    </div>
                  </section>

                  <section
                    className="shelf-intent-card shelf-mode-open"
                    aria-label="打开已有书"
                    data-onboarding-highlight={isOpenPath ? "true" : undefined}
                  >
                    <div className="shelf-intent-head">
                      <span className="shelf-intent-icon shelf-intent-icon-muted" aria-hidden="true">
                        <InkIcon name="folder" size={16} />
                      </span>
                      <div className="shelf-intent-copy">
                        <h2>打开本地书稿</h2>
                        <p className="shelf-mode-desc">打开电脑上已有的执笔作品文件夹，接着上次继续写。</p>
                      </div>
                    </div>
                    <div className="shelf-intent-foot">
                      <button
                        type="button"
                        className={welcomeOpenClass}
                        data-testid="open-existing-btn"
                        disabled={busy}
                        onClick={handleOpenFromShelf}
                      >
                        <InkIcon name="book" size={14} />打开已有书
                      </button>
                      {onImportManuscript && (
                        <button
                          type="button"
                          className="btn shelf-import-btn"
                          data-testid="import-manuscript-btn"
                          disabled={busy}
                          onClick={onImportManuscript}
                        >
                          <InkIcon name="folder" size={14} />导入旧稿
                        </button>
                      )}
                    </div>
                  </section>
                </div>

                <div className="shelf-utility-row">
                  <details className="shelf-path-fold" open={pathOpen}>
                    <summary
                      className="shelf-path-toggle"
                      data-testid="shelf-path-toggle"
                      onClick={(event) => {
                        event.preventDefault();
                        setPathOpen((prev) => !prev);
                      }}
                    >
                      <InkIcon name="down" size={13} />
                      <span>手动输入文件夹路径</span>
                      {hasDir && <span className="shelf-path-badge">已填路径</span>}
                    </summary>
                    <div className="shelf-path-body">
                      <div className="shelf-location">
                        <label className="field-group">
                          <span className="field-label">本地路径</span>
                          <input
                            ref={pathInput}
                            type="text"
                            className="text-input"
                            data-testid="book-dir-input"
                            value={directory}
                            onChange={(event) => handleDirectoryChange(event.target.value)}
                            onKeyDown={handlePathKeyDown}
                            placeholder="粘贴本地文件夹路径，或点右侧选择目录"
                          />
                        </label>
                        <button
                          type="button"
                          className="btn"
                          data-testid="pick-dir-btn"
                          disabled={busy}
                          onClick={handlePickFromShelf}
                        >
                          <InkIcon name="folder" size={14} />选择目录
                        </button>
                      </div>
                    </div>
                  </details>
                  {!showOnboarding && onboarding && (
                    <button
                      type="button"
                      className="onboarding-link-btn onboarding-link-muted shelf-reopen-guide"
                      data-testid="shelf-reopen-guide"
                      disabled={busy}
                      onClick={() => {
                        pickingForOpenRef.current = false;
                        onboarding.onOpenPanel();
                      }}
                    >
                      重看引导
                    </button>
                  )}
                </div>

                <p className="shelf-hint">正文以标准 Markdown 保存在本机，随时可用任意编辑器打开或 Git 备份。</p>
              </div>
            )}
          </div>
        ) : (
          <div className="shelf-content shelf-drawer" data-recent={recent}>
            {recent && (
              <section className="shelf-recent">
                <h2>最近作品 <span>{books.length}</span></h2>
                {renderRecentList()}
              </section>
            )}
            <section className="shelf-actions shelf-drawer-actions">
              <h2>打开或新建作品</h2>
              <div className="shelf-location">
                <label className="field-group">
                  <span className="field-label">本地路径</span>
                  <input
                    ref={pathInput}
                    type="text"
                    className="text-input"
                    data-testid="book-dir-input"
                    value={directory}
                    onChange={(event) => handleDirectoryChange(event.target.value)}
                    onKeyDown={handlePathKeyDown}
                    placeholder="输入或粘贴路径，留空点下方直接选目录"
                  />
                </label>
                <button
                  type="button"
                  className="btn"
                  data-testid="pick-dir-btn"
                  disabled={busy}
                  onClick={handlePickFromShelf}
                >
                  <InkIcon name="folder" size={14} />选择目录
                </button>
              </div>
              <div className="shelf-drawer-row">
                <label className="field-group">
                  <span className="field-label">新建书名 <span>选填</span></span>
                  <input
                    ref={titleInputRef}
                    type="text"
                    className="text-input text-input-sans"
                    data-testid="new-book-title-input"
                    value={title}
                    onKeyDown={handleTitleKeyDown}
                    onChange={(event) => {
                      pickingForOpenRef.current = false;
                      onTitle(event.target.value);
                    }}
                    placeholder="默认使用文件夹名"
                  />
                </label>
                <div className="shelf-drawer-btns">
                  <button
                    type="button"
                    className={drawerOpenClass}
                    data-testid="open-existing-btn"
                    disabled={busy}
                    onClick={handleOpenFromShelf}
                  >
                    <InkIcon name="book" size={14} />打开已有书
                  </button>
                  <button
                    type="button"
                    ref={createNewBtnRef}
                    className={drawerCreateClass}
                    data-testid="create-new-btn"
                    disabled={busy}
                    onClick={handleCreateFromShelf}
                  >
                    <InkIcon name="add" size={14} />{createNewButtonLabel(directory)}
                  </button>
                </div>
              </div>
              {renderTargetHint()}
              <ShelfErrorBanner error={error} />
            </section>
          </div>
        )}
      </div>
    </section>
  );
}
