import { useEffect, useRef } from "react";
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
  return <svg className="shelf-landscape" viewBox="0 0 640 164" fill="none" aria-hidden="true">
    <circle cx="447" cy="67" r="37" fill="var(--accent)" opacity=".77" />
    <path fill="var(--ridge-0)" d="M0 135 120 120 217 86 267 102 315 89 345 96 395 75 479 104 550 66 592 79 640 59V164H0Z" />
    <path fill="var(--ridge-1)" d="m0 160 112-14 122-27 60 7 55-15 58-8 57 10 48-30 47-6 38-22 43-14v123H0Z" />
    <path fill="var(--ridge-2)" d="m0 160 94-4 108-16 98-23 42 3 45 14 54-12 94-9 105-41v92H0Z" />
    <g stroke="currentColor" strokeWidth="1.4" strokeLinecap="round">
      <path d="M277 54q7-1 12 6 1-8 13-12m9-14q7 0 10 5 2-6 10-8m-67 10q5 0 7 3 2-5 7-6" />
      <path d="M155 154h195m15 0h59m-33-7h99m21 0h33m-109-8h33m-213 8h28" opacity=".52" />
      <path d="m331 144 8 3h28l9-4m-22-4v-25m-3 6-12 19h12zm6 6 7 13h-7z" />
    </g>
  </svg>;
}

const openedDate = new Intl.DateTimeFormat("zh-CN", { month: "short", day: "numeric" });

export function BookShelf({ home, books, busy, error, directory, title, onDirectory, onTitle, onPick, onOpen, onCreate, onDismiss }: ShelfProps) {
  const pathInput = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (!home) pathInput.current?.focus();
  }, [home]);

  const recent = books.length > 0;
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
            {books.map((book) => (
              <button type="button" key={book.bookDir} className="recent-chip" data-testid="recent-book-item"
                data-book-dir={book.bookDir} disabled={busy} title={book.bookDir} onClick={() => onOpen(book.bookDir)}>
                <span className="book-spine" aria-hidden="true" data-ink={Array.from(book.title).reduce((shade, letter) => (shade * 3 + letter.codePointAt(0)!) % 5, 0)}>
                  {Array.from(book.title)[0]}
                </span>
                <span className="recent-copy">
                  <span className="recent-chip-title">{book.title}</span>
                  <span className="recent-chip-path"><bdi>{book.bookDir}</bdi></span>
                </span>
                {Number.isFinite(new Date(book.lastOpenedAt).getTime()) &&
                  <span className="recent-time">{openedDate.format(book.lastOpenedAt)}</span>}
                <InkIcon name="right" />
              </button>
            ))}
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
          <button type="button" className={recent ? "btn btn-primary" : "btn"} data-testid="open-existing-btn" disabled={busy}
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
            <button type="button" className={recent ? "btn" : "btn btn-primary"} data-testid="create-new-btn" disabled={busy}
              onClick={directory.trim() ? onCreate : onPick}><InkIcon name="add" />{directory.trim() ? "新建一本书" : "选择新书目录"}</button>
          </div>
          {error && <div className="error-banner" role="alert" data-testid="action-error-banner">{error}</div>}
          {home && <p className="shelf-hint">新书需要一个空目录。正文以 Markdown 保存，随时可以在本机打开。</p>}
        </section>
      </div>
    </div>
  </section>;
}
