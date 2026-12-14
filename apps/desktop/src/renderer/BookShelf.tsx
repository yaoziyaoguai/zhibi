import { useEffect, useId, useRef, useState } from "react";
import type { CreateBookRejection } from "@zhibi/book/client";
import type { RecentBookRecord } from "../shared/shell-contract.js";
import { InkIcon } from "./InkIcon.js";
import { ShelfOnboarding } from "./OnboardingGuide.js";
import { shelfPathGuidance, type OnboardingPath } from "./onboarding-state.js";
import "./bookshelf.css";
import { FirstChapterStart, type FirstChapterStartStep } from "./FirstChapterStart.js";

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
  readonly guidedOpen?: boolean;
  readonly onGuidedOpenChange?: (open: boolean) => void;
  onDismiss: () => void;
  onboarding?: ShelfOnboardingConfig;
}

export function Landscape() {
  const id = useId();
  return <svg className="shelf-landscape" viewBox="0 0 680 180" preserveAspectRatio="xMaxYMax meet" fill="none" aria-hidden="true">
    <defs>
      <radialGradient id={`${id}-halo`} cx="50%" cy="50%" r="50%">
        <stop offset="0%" stopColor="var(--accent)" stopOpacity="0.28" />
        <stop offset="48%" stopColor="var(--accent)" stopOpacity="0.09" />
        <stop offset="100%" stopColor="var(--accent)" stopOpacity="0" />
      </radialGradient>
      <linearGradient id={`${id}-sun`} x1="0" y1="0" x2="0" y2="1">
        <stop offset="0%" stopColor="var(--accent)" stopOpacity="0.86" />
        <stop offset="72%" stopColor="var(--accent)" stopOpacity="0.68" />
        <stop offset="100%" stopColor="var(--accent)" stopOpacity="0.32" />
      </linearGradient>
      <linearGradient id={`${id}-r0`} x1="0" y1="0" x2="0" y2="1">
        <stop offset="0%" stopColor="var(--ridge-0)" stopOpacity="0.86" />
        <stop offset="72%" stopColor="var(--ridge-0)" stopOpacity="0.48" />
        <stop offset="100%" stopColor="var(--ridge-0)" stopOpacity="0.08" />
      </linearGradient>
      <radialGradient id={`${id}-mist`} cx="50%" cy="50%" r="50%">
        <stop offset="0%" stopColor="var(--landscape-paper, var(--bg-stage))" stopOpacity="0.58" />
        <stop offset="65%" stopColor="var(--landscape-paper, var(--bg-stage))" stopOpacity="0.18" />
        <stop offset="100%" stopColor="var(--landscape-paper, var(--bg-stage))" stopOpacity="0" />
      </radialGradient>
      <linearGradient id={`${id}-r1`} x1="0" y1="0" x2="0" y2="1">
        <stop offset="0%" stopColor="var(--ridge-1)" stopOpacity="0.94" />
        <stop offset="76%" stopColor="var(--ridge-1)" stopOpacity="0.62" />
        <stop offset="100%" stopColor="var(--ridge-1)" stopOpacity="0.18" />
      </linearGradient>
      <linearGradient id={`${id}-r2`} x1="0" y1="0" x2="0" y2="1">
        <stop offset="0%" stopColor="var(--ridge-2)" stopOpacity="0.96" />
        <stop offset="82%" stopColor="var(--ridge-2)" stopOpacity="0.72" />
        <stop offset="100%" stopColor="var(--ridge-2)" stopOpacity="0.34" />
      </linearGradient>
      <linearGradient id={`${id}-water`} x1="0" y1="0" x2="1" y2="0">
        <stop offset="0%" stopColor="var(--accent)" stopOpacity="0" />
        <stop offset="32%" stopColor="var(--accent)" stopOpacity="0.18" />
        <stop offset="56%" stopColor="var(--accent)" stopOpacity="0.44" />
        <stop offset="78%" stopColor="var(--accent)" stopOpacity="0.2" />
        <stop offset="100%" stopColor="var(--accent)" stopOpacity="0" />
      </linearGradient>
    </defs>

    <g className="landscape-sun">
      <circle cx="436" cy="64" r="66" fill={`url(#${id}-halo)`} />
      <circle cx="436" cy="64" r="33" fill="var(--accent)" opacity="0.14" />
      <circle cx="436" cy="64" r="23" fill={`url(#${id}-sun)`} />
    </g>

    <g className="landscape-ridges">
      <path fill={`url(#${id}-r0)`}
        d="M0 156C58 152 104 140 152 126C192 114 224 98 262 100C298 102 326 120 364 115C402 110 432 82 470 84C502 86 526 102 556 89C588 75 616 52 648 54C662 55 672 60 680 65V180H0Z" />
      <ellipse cx="476" cy="116" rx="188" ry="22" fill={`url(#${id}-mist)`} />
      <path fill={`url(#${id}-r1)`}
        d="M0 164C70 159 128 147 186 132C228 121 260 112 296 118C334 124 364 136 406 127C448 118 480 95 520 97C552 99 576 111 606 94C632 79 656 71 680 76V180H0Z" />
      <path d="M406 127C448 118 480 95 520 97C552 99 576 111 606 94C632 79 656 71 680 76"
        stroke="var(--accent)" strokeWidth="0.85" strokeLinecap="round" opacity="0.26" />
      <path fill={`url(#${id}-r2)`}
        d="M0 170C58 166 116 157 170 149C214 142 256 140 298 146C340 152 384 156 434 149C482 142 526 128 574 122C614 117 650 102 680 96V180H0Z" />
      <path d="M124 162Q350 157 596 160" stroke={`url(#${id}-water)`} strokeWidth="6" strokeLinecap="round" opacity="0.44" />
    </g>

    <g className="landscape-craft" stroke="var(--accent)" strokeLinecap="round" strokeLinejoin="round">
      <path d="M396 153h72" strokeWidth="1.15" opacity="0.54" />
      <path d="M412 158h44" strokeWidth="1" opacity="0.44" />
      <path d="M422 163h26" strokeWidth="0.9" opacity="0.34" />
      <path d="M184 164h92m18 0h54m120 0h68" strokeWidth="1" opacity="0.34" />
      <path d="M228 170h164m16 0h86m22 0h50" strokeWidth="0.95" opacity="0.28" />
      <path d="M146 157h66m286-1h56" strokeWidth="0.9" opacity="0.24" />

      <path d="M353 125C343 132 340 140 342 147.5H352.5Z" fill="var(--accent)" stroke="none" opacity="0.22" />
      <path d="M354.5 131.5C360.5 136 362.5 142 361.5 147.5H354Z" fill="var(--accent)" stroke="none" opacity="0.14" />
      <path d="M326 150.5C340 155.8 364 155.8 379 149.8C370.5 152.6 342 153.2 326 150.5Z" fill="var(--accent)" stroke="none" opacity="0.84" />
      <path d="M353.2 150.5V123.5" strokeWidth="1.2" opacity="0.86" />
      <path d="M353 125C343 132 340 140 342 147.5H353" strokeWidth="1.15" opacity="0.82" />
      <path d="M354.5 131.5C360.5 136 362.5 142 361.5 147.5H354" strokeWidth="1" opacity="0.72" />
      <path d="M326 150.5C341 155.5 364 155.5 379 149.8" strokeWidth="1.25" opacity="0.88" />
      <path d="M333 157Q353 158.6 374 156.6" strokeWidth="0.95" opacity="0.46" />

      <path d="M282 58q6-4.5 12 2q4.5-8.5 13-9.5" strokeWidth="1.25" opacity="0.68" />
      <path d="M316 41q5-3.5 9.5 1.5q4-6 11-7" strokeWidth="1.1" opacity="0.56" />
      <path d="M250 69q4.5-3.5 8.5 1q3.5-5.5 9.5-6.5" strokeWidth="1" opacity="0.46" />
      <path d="M344 52q3.5-2.5 6.5 1q2.5-4 7.5-4.5" strokeWidth="0.9" opacity="0.38" />
    </g>

    <g className="landscape-seal">
      <rect className="landscape-seal-mark" x="560" y="18" width="18" height="18" rx="2.4" />
      <rect className="landscape-seal-frame" x="561.7" y="19.7" width="14.6" height="14.6" rx="1.4" strokeWidth="0.65" />
      <path className="landscape-seal-glyph"
        d="M563.6 24.6h4m-2-2.6v10.2m-2-2.8 4-1.6m3.4-5.8v6.8c0 2-.9 3-2.2 3.6m.4-7.8h4.2v6.2c0 1.1.5 1.4 1.2 1.4m-4.9-4.7 2.4 1.5"
        strokeWidth="1.2" strokeLinecap="square" strokeLinejoin="round" />
    </g>
  </svg>;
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
  const starts = Array.from(dir.matchAll(/[\\/](?=[^\\/])/g), match => match.index);
  let index = starts.length - 2;
  if (!sameTitle && visualUnits(dir.slice(starts[index] ?? 0)) > maxUnits) index++;
  for (; index >= 0; index--) {
    const start = starts[index]!;
    const tail = dir.slice(start);
    if (!allDirs.some(other => other !== dir && other.endsWith(tail))) return [dir.slice(0, start), tail];
  }
  return ["", dir];
}

export function BookShelf({ home, books, busy, error, directory, title, onDirectory, onTitle, onPick, onOpen, onCreate, onGuidedCreate, guidedOpen, onGuidedOpenChange, onDismiss, onboarding }: ShelfProps) {
  const pathInput = useRef<HTMLInputElement>(null);
  const titleInputRef = useRef<HTMLInputElement>(null);
  const createNewBtnRef = useRef<HTMLButtonElement>(null);
  const firstRecentBtn = useRef<HTMLButtonElement>(null);
  const firstStartBtnRef = useRef<HTMLButtonElement>(null);
  const [uncontrolledGuidedOpen, setUncontrolledGuidedOpen] = useState(false);
  const isGuidedOpen = guidedOpen ?? uncontrolledGuidedOpen;
  const setGuidedOpen = (next: boolean) => {
    if (guidedOpen === undefined) setUncontrolledGuidedOpen(next);
    onGuidedOpenChange?.(next);
  };
  const [guidedStep, setGuidedStep] = useState<FirstChapterStartStep>(1);
  const [guidedIdea, setGuidedIdea] = useState("");
  useEffect(() => {
    if (!home) pathInput.current?.focus();
  }, [home]);

  const recent = books.length > 0;
  const bookDirs = books.map((book) => book.bookDir);
  const hasDir = directory.trim().length > 0;
  const hasTitle = title.trim().length > 0;
  const newBookTarget = formatNewBookTargetHint(directory, title);
  const showOnboarding = home && Boolean(onboarding?.visible);
  const showGuided = home && isGuidedOpen && (guidedOpen !== undefined || showOnboarding);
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
  const openStyle = isOpenPath ? "btn btn-primary"
    : !isCreatePath && recent && hasDir ? "btn shelf-action-ready" : "btn";
  const createStyle = isOpenPath || (showOnboarding && !isCreatePath && !hasDir) ? "btn"
    : !recent || (isCreatePath && hasDir) ? "btn btn-primary"
    : isCreatePath || (hasDir && hasTitle) ? "btn shelf-action-ready" : "btn";

  function handleEnterGuided() {
    if (busy || !showOnboarding) return;
    setGuidedStep(1);
    setGuidedOpen(true);
  }

  function handleExitGuided() {
    setGuidedOpen(false);
    requestAnimationFrame(() => {
      firstStartBtnRef.current?.focus();
    });
  }

  function handleSelectOnboardingPath(path: OnboardingPath | null) {
    onboarding?.onSelectPath(path);
    if (path === null) return;
    requestAnimationFrame(() => {
      if (path === "draft" || path === "discuss") {
        const nextEl = hasDir ? titleInputRef.current : createNewBtnRef.current;
        nextEl?.focus();
        nextEl?.scrollIntoView?.({ block: "nearest" });
      } else {
        const nextEl = recent ? firstRecentBtn.current : pathInput.current;
        nextEl?.focus();
        nextEl?.scrollIntoView?.({ block: "nearest" });
      }
    });
  }

  return <section className="book-shelf" data-home={home} data-testid="launcher-panel" aria-label="书架"
    onKeyDown={(event) => {
      if (!event.nativeEvent.isComposing && event.key === "Escape" && !home && !busy) onDismiss();
    }}>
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
          onDirectory={onDirectory}
          onTitle={onTitle}
          onPick={onPick}
          onCreate={(idea) => onGuidedCreate?.(idea)}
          onExit={handleExitGuided}
        />
      ) : (
        <>
          {home && <header className="shelf-heading" data-onboarding={showOnboarding || undefined}>
            <Landscape />
            {showOnboarding ? (
              <div className="first-start-title-row">
                <h1>欢迎使用执笔</h1>
                <button
                  ref={firstStartBtnRef}
                  type="button"
                  className="btn btn-primary first-start-btn"
                  data-testid="first-start"
                  disabled={busy}
                  onClick={handleEnterGuided}
                >
                  <InkIcon name="quill" size={15} />
                  带我写第一章
                  <InkIcon name="right" size={14} />
                </button>
              </div>
            ) : (
              <h1>{recent ? "我的书架" : "写下第一章"}</h1>
            )}
            <p>{showOnboarding
              ? "跟着引导，把一个想法写成第一章。也可以直接开书。"
              : recent ? "打开一本书，接着上次的故事写。" : "先选一个文件夹，再决定打开已有书或新建一本书。"}</p>
            {showOnboarding && onboarding && (
              <ShelfOnboarding
                hasRecentBooks={recent}
                hasDir={hasDir}
                hasConfiguredProfile={onboarding.hasConfiguredProfile}
                selectedPath={onboarding.selectedPath}
                busy={busy}
                notice={onboarding.notice}
                onSelectPath={handleSelectOnboardingPath}
                onOpenProfile={onboarding.onOpenProfile}
                onOpenPanel={onboarding.onOpenPanel}
                onSkip={onboarding.onSkip}
              />
            )}
          </header>}
          <div className="shelf-content" data-recent={recent}>
        {recent && <section className="shelf-recent" data-onboarding-highlight={guidance.highlight === "open" ? "true" : undefined}>
          <h2>最近打开 <span>{books.length}</span></h2>
          <div className="recent-list" data-testid="recent-books-list">
            {books.map((book, index) => {
              const featured = home && index === 0;
              const sameTitle = books.some((other) => other.bookDir !== book.bookDir && other.title === book.title);
              const [pathPrefix, pathTail] = compactPath(book.bookDir, bookDirs, sameTitle, featured ? 44 : 24);
              const dateLabel = Number.isFinite(new Date(book.lastOpenedAt).getTime())
                ? openedDate.format(book.lastOpenedAt) : null;
              return <button type="button" ref={index === 0 ? firstRecentBtn : undefined} key={book.bookDir} className="recent-chip" data-testid="recent-book-item"
                data-book-dir={book.bookDir} data-featured={featured || undefined} disabled={busy} title={book.bookDir}
                onClick={() => onOpen(book.bookDir)}>
                <span className="book-spine" aria-hidden="true"
                  data-ink={Array.from(book.title).reduce((shade, letter) => (shade * 3 + letter.codePointAt(0)!) % 5, 0)}>
                  <span className="book-slip">{Array.from(book.title)[0]}</span>
                </span>
                <span className="recent-copy">
                  {featured && <span className="recent-eyebrow">上次打开{dateLabel ? ` · ${dateLabel}` : ""}</span>}
                  <span className="recent-chip-title">{book.title}</span>
                  <span className="recent-chip-path" data-truncated={pathPrefix.length > 0}>
                    {pathPrefix && <span className="sr-only">{pathPrefix}</span>}
                    <span className="path-tail">{pathTail}</span>
                  </span>
                </span>
                {featured ? <span className="recent-open-cue" aria-hidden="true">打开<InkIcon name="right" size={14} /></span>
                  : <>
                    {dateLabel && <span className="recent-time">{dateLabel}</span>}
                    <InkIcon name="right" size={14} />
                  </>}
              </button>;
            })}
          </div>
        </section>}
        <section className="shelf-actions">
          <h2>本地书稿</h2>
          <div className="shelf-location">
            <label className="field-group">
              <span className="field-label">保存位置</span>
              <input ref={pathInput} type="text" className="text-input" data-testid="book-dir-input"
                value={directory} onChange={(event) => onDirectory(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key !== "Enter" || event.nativeEvent.isComposing || event.repeat || busy) return;
                  event.preventDefault();
                  if (isCreatePath) {
                    if (hasDir) titleInputRef.current?.focus();
                    else onPick();
                    return;
                  }
                  onOpen(directory);
                }} placeholder="选择文件夹，或粘贴本地路径" />
            </label>
            <button type="button" className="btn" data-testid="pick-dir-btn" disabled={busy} onClick={onPick}><InkIcon name="folder" />选择目录</button>
          </div>
          <div className="shelf-modes">
            <section className="shelf-mode-card shelf-mode-open" aria-label="打开已有书"
              data-onboarding-highlight={guidance.highlight === "open" ? "true" : undefined}>
              <div className="shelf-mode-head">
                <h3>打开已有书</h3>
                {home && <p className="shelf-mode-desc">打开本机已有的书稿文件夹，接着上次继续写。</p>}
              </div>
              <div className="shelf-mode-foot">
                <button type="button" className={openStyle}
                  data-testid="open-existing-btn" disabled={busy}
                  onClick={() => onOpen(directory)}><InkIcon name="book" />打开已有书</button>
              </div>
            </section>
            <section className="shelf-mode-card shelf-mode-create" aria-label="新建一本书"
              data-onboarding-highlight={guidance.highlight === "create" ? "true" : undefined}>
              <div className="shelf-mode-head">
                <h3>新建一本书</h3>
                {home && <p className="shelf-mode-desc">在选定的空文件夹里新建这本书，确认后才写入文件。</p>}
              </div>
              <div className="shelf-create">
                <label className="field-group">
                  <span className="field-label">新建书名 <span>选填</span></span>
                  <input ref={titleInputRef} type="text" className="text-input text-input-sans" data-testid="new-book-title-input" value={title}
                    onKeyDown={(event) => {
                      if (event.key === "Enter" && !event.nativeEvent.isComposing && !event.repeat && !busy) {
                        event.preventDefault();
                        if (hasDir) onCreate();
                        else onPick();
                      }
                    }}
                    onChange={(event) => onTitle(event.target.value)} placeholder="默认使用文件夹名" />
                </label>
                <button type="button" ref={createNewBtnRef} className={createStyle}
                  data-testid="create-new-btn" disabled={busy}
                  onClick={hasDir ? onCreate : onPick}><InkIcon name="add" />{createNewButtonLabel(directory)}</button>
              </div>
              {newBookTarget && (
                <p className="shelf-target-hint" data-testid="new-book-target-hint" title={newBookTarget.bookDir}>
                  将在文件夹「{newBookTarget.folderName}」中新建
                  {newBookTarget.usesFolderName ? "，默认以此作为书名" : `《${newBookTarget.effectiveTitle}》`}
                </p>
              )}
            </section>
          </div>
          <ShelfErrorBanner error={error} />
          {home && <p className="shelf-hint">新书需要空文件夹（可保留 .git、.gitignore 或 .DS_Store）。正文以 Markdown 保存，随时可以在本机打开。</p>}
        </section>
      </div>
        </>
      )}
    </div>
  </section>;
}
