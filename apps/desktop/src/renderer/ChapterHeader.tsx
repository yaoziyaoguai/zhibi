import { useEffect, useRef, useState, type RefObject } from "react";
import type {
  BookChapterDocument,
  BookEntitySummary,
  BookPovSpec,
  BookStyleProfileSummary,
} from "@zhibi/book/client";
import { formatPlatformCleanManuscript } from "./clean-manuscript.js";
import {
  createChapterSnapshot,
  deleteChapterSnapshot,
  loadChapterSnapshots,
  summarizeSnapshotDiff,
  type ChapterSnapshot,
} from "./chapter-snapshots.js";
import type { ChapterSession } from "./chapter-session.js";
import "./chapter-header.css";

export const CHAPTER_STATUS_LABELS = {
  disk: "本地原稿",
  saved: "已保存",
  dirty: "待保存",
  saving: "正在保存…",
  conflict: "正式稿有冲突",
  draft: "本机稿已保留",
  disconnected: "文件仓已断开",
  composition: "输入法组字中",
  failed: "保存失败",
  indeterminate: "上次保存待核对",
} as const;

export interface ChapterPovDisplay {
  readonly label: string;
  readonly detail: string;
  readonly resolvedName: string | null;
}

export interface ChapterStyleDisplay {
  readonly label: string;
  readonly detail: string;
  readonly resolvedName: string | null;
}

export function formatChapterPovLabel(
  pov: BookPovSpec | null,
  entities: ReadonlyArray<Pick<BookEntitySummary, "id" | "name">>,
): ChapterPovDisplay | null {
  if (pov === null) return null;
  const matched =
    pov.entity !== undefined
      ? entities.find((item) => item.id === pov.entity)
      : undefined;
  const resolvedName = matched !== undefined && matched.name.trim().length > 0 ? matched.name.trim() : null;
  if (pov.mode === "omniscient") {
    return { label: "全知视角", detail: "全知视角", resolvedName: null };
  }
  const modeShort = pov.mode === "first_person" ? "第一人称" : "第三人称";
  const modeFull = pov.mode === "first_person" ? "第一人称" : "第三人称有限";
  if (pov.entity === undefined || pov.entity.trim().length === 0) {
    return { label: modeFull, detail: modeFull, resolvedName: null };
  }
  const detail = resolvedName !== null
    ? `${modeFull} · ${resolvedName}（${pov.entity}）`
    : `${modeFull} · ${pov.entity}`;
  return {
    label: resolvedName === null ? `${modeFull}（人物未登记）` : `${resolvedName}（${modeShort}）`,
    detail,
    resolvedName,
  };
}

export function formatChapterStyleLabel(
  styleId: string | null,
  styles: ReadonlyArray<Pick<BookStyleProfileSummary, "id" | "name">>,
): ChapterStyleDisplay | null {
  if (styleId === null) return null;
  const trimmed = styleId.trim();
  if (trimmed.length === 0) return null;
  const matched = styles.find((item) => item.id === trimmed);
  const resolvedName = matched !== undefined && matched.name.trim().length > 0 ? matched.name.trim() : null;
  const label = resolvedName ?? trimmed;
  const detail = resolvedName !== null ? `${resolvedName}（${trimmed}）` : trimmed;
  return { label, detail, resolvedName };
}

export interface ChapterHeaderProps {
  readonly doc: BookChapterDocument;
  readonly state: ChapterSession["view"];
  readonly initialTitle: string;
  readonly titleRef: RefObject<HTMLInputElement | null>;
  readonly counts: { readonly total: number; readonly selection: number };
  readonly entities: ReadonlyArray<BookEntitySummary>;
  readonly styles: ReadonlyArray<BookStyleProfileSummary>;
  readonly onSave: () => void;
  readonly bookId?: string;
  readonly getBodyText?: () => string;
  readonly onRestoreSnapshot?: (snapshot: { readonly title: string; readonly body: string }) => void;
}

export function ChapterHeader({
  doc,
  state,
  initialTitle,
  titleRef,
  counts,
  entities,
  styles,
  onSave,
  bookId,
  getBodyText,
  onRestoreSnapshot,
}: ChapterHeaderProps) {
  const attrDetailsRef = useRef<HTMLDetailsElement>(null);
  const attrSummaryRef = useRef<HTMLElement>(null);
  const snapDetailsRef = useRef<HTMLDetailsElement>(null);
  const snapSummaryRef = useRef<HTMLElement>(null);
  const [copyFeedback, setCopyFeedback] = useState<{ readonly label: string; readonly warnings: readonly string[] } | null>(null);
  const [snapshots, setSnapshots] = useState<readonly ChapterSnapshot[]>([]);
  const [previewSnapId, setPreviewSnapId] = useState<string | null>(null);
  const [snapLabel, setSnapLabel] = useState("");
  const copyTimerRef = useRef<number | null>(null);

  useEffect(() => {
    const onPointerDown = (event: PointerEvent) => {
      if (!(event.target instanceof Node)) return;
      const details = attrDetailsRef.current;
      if (details?.open && !details.contains(event.target)) {
        details.open = false;
      }
      const snap = snapDetailsRef.current;
      if (snap?.open && !snap.contains(event.target)) {
        snap.open = false;
      }
    };
    document.addEventListener("pointerdown", onPointerDown);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
    };
  }, []);

  useEffect(() => {
    if (bookId) {
      setSnapshots(loadChapterSnapshots(bookId, doc.id));
    } else {
      setSnapshots([]);
    }
    setPreviewSnapId(null);
  }, [bookId, doc.id]);

  async function handleCopyClean() {
    const body = getBodyText ? getBodyText() : doc.body;
    const title = titleRef.current?.value ?? doc.title;
    const result = formatPlatformCleanManuscript({
      title,
      body,
      includeTitle: false,
      indentParagraphs: true,
      blankLineBetweenParagraphs: true,
    });
    let copied = false;
    try {
      if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(result.text);
        copied = true;
      }
    } catch {
      copied = false;
    }
    if (!copied && typeof document !== "undefined") {
      const helper = document.createElement("textarea");
      helper.value = result.text;
      helper.style.position = "fixed";
      helper.style.opacity = "0";
      document.body.appendChild(helper);
      helper.select();
      try {
        copied = document.execCommand("copy");
      } finally {
        document.body.removeChild(helper);
      }
    }
    if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
    setCopyFeedback({
      label: copied ? `已复制 ${result.charCount} 字净稿` : "复制失败，请手动复制",
      warnings: copied ? result.warnings : [],
    });
    copyTimerRef.current = window.setTimeout(() => setCopyFeedback(null), result.warnings.length > 0 ? 4500 : 2400);
  }

  function handleTakeSnapshot() {
    if (!bookId) return;
    const body = getBodyText ? getBodyText() : doc.body;
    const title = titleRef.current?.value ?? doc.title;
    const { snapshots: next } = createChapterSnapshot(bookId, doc.id, {
      title,
      body,
      label: snapLabel,
    });
    setSnapshots(next);
    setSnapLabel("");
    if (next[0]) setPreviewSnapId(next[0].id);
  }

  function handleDeleteSnapshot(id: string) {
    if (!bookId) return;
    const next = deleteChapterSnapshot(bookId, doc.id, id);
    setSnapshots(next);
    if (previewSnapId === id) setPreviewSnapId(null);
  }

  const currentBodyForDiff = snapDetailsRef.current?.open ? (getBodyText ? getBodyText() : doc.body) : doc.body;
  const previewSnap = previewSnapId ? snapshots.find((item) => item.id === previewSnapId) ?? null : null;

  const povInfo = formatChapterPovLabel(doc.pov, entities);
  const styleInfo = formatChapterStyleLabel(doc.styleId, styles);
  const statusLabel = CHAPTER_STATUS_LABELS[state.state];

  return (
    <header className="doc-header chapter-editor-header chapter-header-enhanced">
      <div className="chapter-header-row">
        <div className="chapter-header-main">
          <div className="chapter-volume chapter-meta-line">
            <span className="chapter-volume-tag">{doc.volumeTitle}</span>
            {povInfo !== null && (
              <span
                className="chapter-meta-pill"
                data-testid="chapter-pov-badge"
                title={povInfo.detail}
              >
                视角：{povInfo.label}
              </span>
            )}
            {styleInfo !== null && (
              <span
                className="chapter-meta-pill chapter-meta-pill-style"
                data-testid="chapter-style-badge"
                title={styleInfo.detail}
              >
                文风：{styleInfo.label}
              </span>
            )}
            <span className="chapter-count" data-testid="chapter-count" title="不计空白，含标点">
              本章 {counts.total} 字符{counts.selection > 0 && <strong> · 选中 {counts.selection}</strong>}
            </span>
          </div>
          <h1 data-testid="doc-title">
            <input
              ref={titleRef}
              className="chapter-heading-input"
              data-testid="chapter-title-input"
              aria-label="章题"
              defaultValue={initialTitle}
              spellCheck={false}
            />
          </h1>
        </div>
        <div className="chapter-actions">
          <span
            role="status"
            className="save-status"
            data-testid="save-status"
            data-state={state.state}
          >
            {statusLabel}
          </span>
          <button
            className="btn btn-ghost chapter-tool-btn"
            type="button"
            data-testid="copy-clean-manuscript-btn"
            title="剥离 %% 私密批注并按段首两格缩进复制纯文本净稿"
            onClick={() => void handleCopyClean()}
          >
            复制发布稿
          </button>
          {bookId && onRestoreSnapshot && (
            <details
              ref={snapDetailsRef}
              className="chapter-file-popover chapter-snap-popover"
              data-testid="chapter-snapshots"
              onToggle={(event) => {
                if (event.currentTarget.open) {
                  setSnapshots(loadChapterSnapshots(bookId, doc.id));
                }
              }}
              onKeyDown={(event) => {
                if (event.key === "Escape" && snapDetailsRef.current?.open) {
                  event.preventDefault();
                  event.stopPropagation();
                  snapDetailsRef.current.open = false;
                  snapSummaryRef.current?.focus();
                }
              }}
            >
              <summary
                ref={snapSummaryRef}
                className="btn btn-ghost chapter-attr-trigger"
                data-testid="chapter-snapshots-toggle"
                aria-label="单章快照"
                title="大改前一键留影，随时对比还原"
              >
                快照{snapshots.length > 0 ? ` ${snapshots.length}` : ""}
              </summary>
              <div className="chapter-attr-card chapter-snap-card" role="region" aria-label="单章本地快照">
                <div className="chapter-snap-create">
                  <input
                    className="input chapter-snap-input"
                    type="text"
                    maxLength={32}
                    placeholder="备注（如：改结尾前）"
                    value={snapLabel}
                    onChange={(event) => setSnapLabel(event.target.value)}
                    onKeyDown={(event) => {
                      if (event.nativeEvent.isComposing) return;
                      if (event.key === "Enter") {
                        event.preventDefault();
                        handleTakeSnapshot();
                      }
                    }}
                  />
                  <button
                    type="button"
                    className="btn btn-primary"
                    data-testid="take-snapshot-btn"
                    onClick={handleTakeSnapshot}
                  >
                    拍快照
                  </button>
                </div>
                {snapshots.length === 0 ? (
                  <p className="chapter-snap-empty">还没有快照。大改前点一下「拍快照」，随时可对比回滚。</p>
                ) : (
                  <ul className="chapter-snap-list">
                    {snapshots.map((snap) => {
                      const diff = summarizeSnapshotDiff(currentBodyForDiff, snap.body);
                      const active = previewSnapId === snap.id;
                      return (
                        <li key={snap.id} className="chapter-snap-item" data-active={active || undefined}>
                          <button
                            type="button"
                            className="chapter-snap-select"
                            onClick={() => setPreviewSnapId(active ? null : snap.id)}
                          >
                            <span className="chapter-snap-name">{snap.label}</span>
                            <span className="chapter-snap-meta">
                              {snap.charCount} 字 · {diff.identical ? "与当前相同" : `改 ${diff.changedParagraphs} 段`}
                            </span>
                          </button>
                          <button
                            type="button"
                            className="btn btn-ghost chapter-snap-del"
                            aria-label={`删除快照 ${snap.label}`}
                            onClick={() => handleDeleteSnapshot(snap.id)}
                          >
                            ×
                          </button>
                        </li>
                      );
                    })}
                  </ul>
                )}
                {previewSnap && (
                  <div className="chapter-snap-preview">
                    <div className="chapter-snap-preview-head">
                      <span>{previewSnap.title || "未命名章节"}</span>
                      <button
                        type="button"
                        className="btn btn-primary"
                        data-testid="restore-snapshot-btn"
                        disabled={state.frozen || state.composing}
                        onClick={() => {
                          onRestoreSnapshot({ title: previewSnap.title, body: previewSnap.body });
                          if (snapDetailsRef.current) snapDetailsRef.current.open = false;
                        }}
                      >
                        还原此版
                      </button>
                    </div>
                    <pre className="chapter-snap-excerpt">{previewSnap.body.slice(0, 260) || "（空白正文）"}{previewSnap.body.length > 260 ? "…" : ""}</pre>
                  </div>
                )}
              </div>
            </details>
          )}
          <button
            className="btn btn-ghost"
            type="button"
            data-testid="save-chapter"
            title="⌘S"
            disabled={state.frozen || !state.connected}
            onClick={onSave}
          >
            保存
          </button>
          <details
            ref={attrDetailsRef}
            className="chapter-file-popover"
            data-testid="chapter-file-attributes"
            onKeyDown={(event) => {
              if (event.key === "Escape" && attrDetailsRef.current?.open) {
                event.preventDefault();
                event.stopPropagation();
                attrDetailsRef.current.open = false;
                attrSummaryRef.current?.focus();
              }
            }}
          >
            <summary
              ref={attrSummaryRef}
              className="btn btn-ghost chapter-attr-trigger"
              data-testid="chapter-attr-toggle"
              aria-label="章节信息"
              title="查看章节信息"
            >
              章节信息
            </summary>
            <div className="chapter-attr-card" role="region" aria-label="章节文件属性">
              <dl className="chapter-attr-grid">
                <dt>章节标识</dt>
                <dd><span className="mono-tag" data-testid="doc-id">{doc.id}</span></dd>
                <dt>文件路径</dt>
                <dd><span className="mono-tag" data-testid="doc-relpath">{doc.relPath}</span></dd>
                <dt>卷内序号</dt>
                <dd><span className="mono-tag">order {doc.order}</span></dd>
                {povInfo !== null && (
                  <>
                    <dt>本章视角</dt>
                    <dd className="chapter-attr-text">{povInfo.detail}</dd>
                  </>
                )}
                {styleInfo !== null && (
                  <>
                    <dt>本章文风</dt>
                    <dd className="chapter-attr-text">{styleInfo.detail}</dd>
                  </>
                )}
                <dt>编码换行</dt>
                <dd>
                  <span className="mono-tag" data-testid="doc-encoding">
                    {doc.hasBom ? "UTF-8 BOM" : "UTF-8"} · {doc.lineEnding}
                  </span>
                </dd>
                <dt>文件摘要</dt>
                <dd><span className="mono-tag">sha256:{state.sha.slice(0, 12)}</span></dd>
              </dl>
            </div>
          </details>
        </div>
      </div>
      {copyFeedback !== null && (
        <div className="chapter-copy-toast" role="status" data-testid="copy-clean-toast">
          <span>{copyFeedback.label}</span>
          {copyFeedback.warnings.length > 0 && (
            <span className="chapter-copy-warn"> · {copyFeedback.warnings.join("；")}</span>
          )}
        </div>
      )}
    </header>
  );
}
