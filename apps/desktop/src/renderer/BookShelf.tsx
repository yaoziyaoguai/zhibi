import { useEffect, useId, useRef } from "react";
import type { RecentBookRecord } from "../shared/shell-contract.js";
import { InkIcon } from "./InkIcon.js";
import "./bookshelf.css";

interface ShelfProps {
  home: boolean;
  books: readonly RecentBookRecord[];
  busy: boolean;
  error: string | null;
  directory: string;
  title: string;
  onDirectory: (directory: string) => void;
  onTitle: (title: string) => void;
  onPick: () => void;
  onOpen: (path: string) => void;
  onCreate: () => void;
  onDismiss: () => void;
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

export function BookShelf({ home, books, busy, error, directory, title, onDirectory, onTitle, onPick, onOpen, onCreate, onDismiss }: ShelfProps) {
  const pathInput = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (!home) pathInput.current?.focus();
  }, [home]);

  const recent = books.length > 0;
  const bookDirs = books.map((book) => book.bookDir);
  const hasDir = directory.trim().length > 0;
  const hasTitle = title.trim().length > 0;
  return <section className="book-shelf" data-home={home} data-testid="launcher-panel" aria-label="书架"
    onKeyDown={(event) => {
      if (!event.nativeEvent.isComposing && event.key === "Escape" && !home && !busy) onDismiss();
    }}>
    <div className="shelf-inner" data-testid={home ? "idle-welcome-view" : undefined}>
      {home && <header className="shelf-heading">
        <Landscape />
        <h1>{recent ? "我的书架" : "写下第一章"}</h1>
        <p>{recent ? "打开一本书，接着上次的故事写。" : "选一个空文件夹建书，或打开已有的书稿目录。"}</p>
      </header>}
      <div className="shelf-content" data-recent={recent}>
        {recent && <section className="shelf-recent">
          <h2>最近打开 <span>{books.length}</span></h2>
          <div className="recent-list" data-testid="recent-books-list">
            {books.map((book, index) => {
              const featured = home && index === 0;
              const sameTitle = books.some((other) => other.bookDir !== book.bookDir && other.title === book.title);
              const [pathPrefix, pathTail] = compactPath(book.bookDir, bookDirs, sameTitle, featured ? 44 : 24);
              const dateLabel = Number.isFinite(new Date(book.lastOpenedAt).getTime())
                ? openedDate.format(book.lastOpenedAt) : null;
              return <button type="button" key={book.bookDir} className="recent-chip" data-testid="recent-book-item"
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
              <span className="field-label">书稿目录</span>
              <input ref={pathInput} type="text" className="text-input" data-testid="book-dir-input"
                value={directory} onChange={(event) => onDirectory(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key !== "Enter" || event.nativeEvent.isComposing || event.repeat || busy) return;
                  event.preventDefault();
                  onOpen(directory);
                }} placeholder="选择文件夹，或粘贴路径" />
            </label>
            <button type="button" className="btn" data-testid="pick-dir-btn" disabled={busy} onClick={onPick}><InkIcon name="folder" />选择目录</button>
          </div>
          <button type="button" className={recent && hasDir ? "btn shelf-action-ready" : "btn"} data-testid="open-existing-btn" disabled={busy}
            onClick={() => onOpen(directory)}><InkIcon name="book" />打开已有书</button>
          <div className="shelf-create">
            <label className="field-group">
              <span className="field-label">新建书名 <span>选填</span></span>
              <input type="text" className="text-input text-input-sans" data-testid="new-book-title-input" value={title}
                onKeyDown={(event) => {
                  if (event.key === "Enter" && !event.nativeEvent.isComposing && !event.repeat && !busy) {
                    event.preventDefault();
                    if (directory.trim()) onCreate();
                    else onPick();
                  }
                }}
                onChange={(event) => onTitle(event.target.value)} placeholder="默认使用目录名" />
            </label>
            <button type="button" className={!recent ? "btn btn-primary" : hasDir && hasTitle ? "btn shelf-action-ready" : "btn"}
              data-testid="create-new-btn" disabled={busy}
              onClick={hasDir ? onCreate : onPick}><InkIcon name="add" />{hasDir ? "新建一本书" : "选择新书目录"}</button>
          </div>
          {error && <div className="error-banner" role="alert" data-testid="action-error-banner">{error}</div>}
          {home && <p className="shelf-hint">新书需要一个空目录。正文以 Markdown 保存，随时可以在本机打开。</p>}
        </section>
      </div>
    </div>
  </section>;
}
