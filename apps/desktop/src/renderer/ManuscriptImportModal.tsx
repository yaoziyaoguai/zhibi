import { useRef, useState, type DragEvent } from "react";
import { InkIcon } from "./InkIcon.js";
import {
  mergeImportedChapterWithPrevious,
  parseImportedManuscriptFiles,
  type ImportedBookDraft,
  type ImportedChapterDraft,
} from "./manuscript-import.js";
import "./manuscript-import.css";

export interface ManuscriptImportConfirmPayload {
  readonly bookTitle: string;
  readonly chapters: readonly ImportedChapterDraft[];
}

interface Props {
  readonly busy?: boolean;
  readonly externalError?: string | null;
  readonly onCancel: () => void;
  readonly onConfirm: (payload: ManuscriptImportConfirmPayload) => void;
}

const ENCODING_LABELS = {
  "utf-8": "UTF-8",
  gb18030: "GBK / GB18030（已自动识别）",
  mixed: "UTF-8 + GBK 混合识别",
} as const;

export function ManuscriptImportModal({ busy = false, externalError = null, onCancel, onConfirm }: Props) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [draft, setDraft] = useState<ImportedBookDraft | null>(null);
  const [bookTitle, setBookTitle] = useState("");
  const [chapters, setChapters] = useState<readonly ImportedChapterDraft[]>([]);
  const [dragging, setDragging] = useState(false);
  const [parseError, setParseError] = useState<string | null>(null);

  async function ingestFiles(fileList: FileList | null) {
    if (!fileList || fileList.length === 0) return;
    setParseError(null);
    const items: { name: string; bytes: Uint8Array }[] = [];
    for (const file of Array.from(fileList)) {
      if (!/\.(?:txt|md|markdown)$/iu.test(file.name)) continue;
      const buf = await file.arrayBuffer();
      items.push({ name: file.name, bytes: new Uint8Array(buf) });
    }
    if (items.length === 0) {
      setDraft(null);
      setBookTitle("");
      setChapters([]);
      setParseError("请选择 .txt、.md 或 .markdown 格式的书稿文件。");
      return;
    }
    try {
      const parsed = parseImportedManuscriptFiles(items);
      if (parsed.chapters.length === 0) {
        setDraft(null);
        setBookTitle("");
        setChapters([]);
        setParseError("所选文件为空，未能识别出可导入的正文。");
        return;
      }
      setDraft(parsed);
      setBookTitle(parsed.suggestedBookTitle);
      setChapters(parsed.chapters);
    } catch (error) {
      setDraft(null);
      setBookTitle("");
      setChapters([]);
      setParseError(error instanceof Error ? error.message : String(error));
    }
  }

  function handleDrop(event: DragEvent<HTMLDivElement>) {
    event.preventDefault();
    setDragging(false);
    if (busy) return;
    void ingestFiles(event.dataTransfer.files);
  }

  const totalChars = chapters.reduce((sum, ch) => sum + ch.charCount, 0);

  return (
    <div
      className="import-modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-labelledby="import-modal-title"
      data-testid="manuscript-import-modal"
      onKeyDown={(event) => {
        if (event.key === "Escape" && !busy) {
          event.preventDefault();
          onCancel();
        }
      }}
    >
      <div className="import-modal-card">
        <header className="import-modal-head">
          <div>
            <h2 id="import-modal-title">导入已有书稿</h2>
            <p>原文件绝不会被改动。确认后请选择一个空文件夹，自动生成可编辑的执笔作品。</p>
          </div>
          <button
            type="button"
            className="btn btn-ghost"
            disabled={busy}
            onClick={onCancel}
            aria-label="关闭导入弹窗"
          >
            关闭
          </button>
        </header>

        <div
          className="import-dropzone"
          data-dragging={dragging || undefined}
          onDragOver={(event) => {
            event.preventDefault();
            setDragging(true);
          }}
          onDragLeave={() => setDragging(false)}
          onDrop={handleDrop}
        >
          <input
            ref={inputRef}
            type="file"
            accept=".txt,.md,.markdown"
            multiple
            className="import-file-input"
            data-testid="import-file-input"
            onChange={(event) => {
              void ingestFiles(event.target.files);
              event.target.value = "";
            }}
          />
          <InkIcon name="folder" size={20} />
          <div className="import-drop-copy">
            <strong>{draft ? "重新选择或继续拖入书稿文件" : "拖入 .txt / .md 文件，或点击选择"}</strong>
            <span>支持单本长篇 TXT（自动按「第X章」切分）或多份 Markdown 章节文件；自动兼容 GBK 编码。</span>
          </div>
          <button
            type="button"
            className="btn"
            disabled={busy}
            onClick={() => inputRef.current?.click()}
          >
            选择文件
          </button>
        </div>

        {(parseError ?? externalError) && (
          <div className="error-banner" role="alert" data-testid="import-modal-error">
            {parseError ?? externalError}
          </div>
        )}

        {draft && chapters.length > 0 && (
          <div className="import-preview-area">
            <div className="import-meta-bar">
              <label className="import-title-field">
                <span>新书名</span>
                <input
                  type="text"
                  className="input"
                  data-testid="import-book-title-input"
                  value={bookTitle}
                  disabled={busy}
                  onChange={(event) => setBookTitle(event.target.value)}
                  placeholder="输入书名"
                />
              </label>
              <div className="import-stats">
                <span className="import-stat-pill">共 {chapters.length} 章</span>
                <span className="import-stat-pill">{totalChars.toLocaleString("zh-CN")} 字</span>
                <span className="import-stat-pill">{ENCODING_LABELS[draft.encoding]}</span>
              </div>
            </div>

            <div className="import-chapter-list" data-testid="import-chapter-list">
              {chapters.map((chapter, index) => (
                <div key={chapter.id} className="import-chapter-row">
                  <span className="import-chapter-index">{String(index + 1).padStart(2, "0")}</span>
                  <input
                    type="text"
                    className="input import-chapter-title-input"
                    aria-label={`第 ${index + 1} 章标题`}
                    value={chapter.title}
                    disabled={busy}
                    onChange={(event) => {
                      const nextTitle = event.target.value;
                      setChapters((prev) =>
                        prev.map((item, idx) => (idx === index ? { ...item, title: nextTitle } : item)),
                      );
                    }}
                  />
                  <span className="import-chapter-chars">{chapter.charCount.toLocaleString("zh-CN")} 字</span>
                  {index > 0 && (
                    <button
                      type="button"
                      className="btn btn-ghost import-merge-btn"
                      disabled={busy}
                      title="若本章标题被误切，可将正文并入上一章"
                      onClick={() => setChapters((prev) => mergeImportedChapterWithPrevious(prev, index))}
                    >
                      并入上章
                    </button>
                  )}
                </div>
              ))}
            </div>
          </div>
        )}

        <footer className="import-modal-foot">
          <button type="button" className="btn btn-ghost" disabled={busy} onClick={onCancel}>
            取消
          </button>
          <button
            type="button"
            className="btn btn-primary"
            data-testid="confirm-import-book-btn"
            disabled={busy || chapters.length === 0}
            onClick={() =>
              onConfirm({
                bookTitle: bookTitle.trim() || draft?.suggestedBookTitle || "导入书稿",
                chapters,
              })
            }
          >
            {busy ? "正在导入…" : "选择空文件夹并导入"}
          </button>
        </footer>
      </div>
    </div>
  );
}
