import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { defaultKeymap, historyKeymap, isolateHistory, redo, undo } from "@codemirror/commands";
import { Compartment, EditorSelection, EditorState, Transaction, type Text } from "@codemirror/state";
import { Decoration, EditorView, keymap, placeholder } from "@codemirror/view";
import type { BookChapterDocument, BookQuoteHit, BookRecoveryCandidate, BookRecoveryVersion, WorkspacePortClient } from "@zhibi/book/client";
import { locateSpan, type ExactSpan } from "../shared/studio-contract.js";
import { chapterEditorExtensions, chapterTextField, changeRawBody, changeTitle, characterCount,
  manuscriptCount, normalizedBody, setChapterFormat } from "./chapter-editor-state.js";
import { chapterText, errorMessage, type ChapterSession, type ChapterText } from "./chapter-session.js";
import { comparisonExternalVersions, readComparison, RecoveryComparison, type Comparison } from "./RecoveryComparison.js";

const statusLabels = {
  disk: "磁盘稿", saved: "已保存", dirty: "待保存", saving: "正在保存…", conflict: "正式稿有冲突",
  draft: "本机稿已保留", disconnected: "文件仓已断开", composition: "输入法组字中", failed: "保存失败",
  indeterminate: "上次保存待核对",
};

const quoteChanged = "原文已变化，请重新搜索。";
const quoteAmbiguous = "原文位置不唯一，请重新搜索。";
const sentenceBoundary = /[\n。！？!?；;]/u;

export function isWholeChapterChange(
  change: { readonly from: number; readonly to: number },
  docLength: number,
): boolean {
  return change.from === 0 && change.to === docLength;
}

export function quoteRange(body: string, { quote, prefix, suffix, needsContext }: BookQuoteHit) {
  if (quote.length === 0) throw new Error("检索结果缺少原句");
  let first: number | null = null;
  let contextual: number | null = null;
  let hasMultiple = false;
  for (let from = body.indexOf(quote); from !== -1; from = body.indexOf(quote, from + 1)) {
    const to = from + quote.length;
    // 索引返回完整原句（LF 不计入引文），句首加字后不能把旧句当成子串跳转。
    if (from > 0 && !sentenceBoundary.test(body.charAt(from - 1))) continue;
    if (to < body.length && body.charAt(to) !== "\n" && !sentenceBoundary.test(body.charAt(to - 1))) continue;
    if (first === null) first = from;
    else hasMultiple = true;
    if (from >= prefix.length && body.startsWith(prefix, from - prefix.length) && body.startsWith(suffix, to)) {
      if (contextual !== null) return quoteAmbiguous;
      contextual = from;
    }
  }
  const from = needsContext || hasMultiple ? contextual : first;
  if (from === null) return hasMultiple ? quoteAmbiguous : quoteChanged;
  return { from, to: from + quote.length };
}

export interface ChapterEditorAccess {
  readonly session: ChapterSession;
  focusBody(preventScroll?: boolean): void;
  visibleAnchor(): number | null;
  lineTop(pos: number): number | null;
  readCursor(): { readonly doc: Text; readonly head: number } | null;
  readSelection(): { readonly doc: Text; readonly from: number; readonly to: number; readonly head: number } | null;
  selectQuote(hit: BookQuoteHit): string | null;
  selectSpan(span: ExactSpan): string | null;
  acceptNewOrder(doc: BookChapterDocument): void;
  applyWritingChange(change: { readonly from: number; readonly to: number; readonly insert: string }): void;
}

interface Props {
  readonly session: ChapterSession;
  readonly companionSpan: ExactSpan | null;
  readonly client: WorkspacePortClient | null;
  readonly candidate: BookRecoveryCandidate | null;
  readonly clearCandidate: () => void;
  readonly onSelectionChange: (selected: boolean) => void;
  readonly onEditorReady: (editor: ChapterEditorAccess) => () => void;
}

type OpenComparison = { readonly data: Comparison } & (
  | { readonly fromEditor: true; readonly sourceId?: string; readonly wholeSnapshot?: boolean }
  | { readonly fromEditor: false; readonly sourceId: string }
);

function editorExtensions(text: ChapterText, lock: Compartment, frozen: boolean) {
  return [
    chapterEditorExtensions(text),
    keymap.of([...historyKeymap, ...defaultKeymap]),
    lock.of([EditorState.readOnly.of(frozen), EditorView.editable.of(!frozen)]),
    EditorView.lineWrapping,
    EditorView.contentAttributes.of({ "aria-label": "章节正文", spellcheck: "false" }),
    placeholder("开始写正文…"),
  ];
}

export function ChapterEditor({ session, companionSpan, client, candidate, clearCandidate, onSelectionChange, onEditorReady }: Props) {
  const doc = session.document;
  const [state, setState] = useState(session.view);
  const [counts, setCounts] = useState(() => ({ total: manuscriptCount(session.initialText.rawBody), selection: 0 }));
  const [comparison, setComparison] = useState<OpenComparison | null>(null);
  const [working, setWorking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const titleHost = useRef<HTMLInputElement>(null);
  const editorHost = useRef<HTMLDivElement>(null);
  const editor = useRef<{ view: EditorView; replace(text: ChapterText): void; reset(text: ChapterText): void } | null>(null);
  const compareRequest = useRef(0);
  const [passage] = useState(() => new Compartment());

  useEffect(() => {
    const parent = editorHost.current!;
    const title = titleHost.current!;
    const lock = new Compartment();
    let frozen = session.view.frozen;
    type Source = "title" | "body";
    const composing = new Set<Source>();
    const ending = new Map<Source, ReturnType<typeof setTimeout>>();

    const begin = (source: Source) => {
      clearTimeout(ending.get(source));
      ending.delete(source);
      composing.add(source);
      session.setComposing(true);
    };
    const changeInputTitle = () => {
      if (title.value !== view.state.field(chapterTextField).title) {
        view.dispatch({ effects: changeTitle.of(title.value), annotations: isolateHistory.of("full") });
      }
    };
    // Chromium 可能在 compositionend 之后才送最后一次 input；让 CM6 先吸收该轮 DOM 变更。
    const end = (source: Source) => {
      if (!composing.has(source) || ending.has(source)) return;
      const timer = setTimeout(() => {
        ending.delete(source);
        if (source === "body" && view.compositionStarted) return;
        if (source === "title") changeInputTitle();
        composing.delete(source);
        if (composing.size === 0) {
          session.confirm(view.state.field(chapterTextField));
          session.setComposing(false);
        }
      }, 0);
      ending.set(source, timer);
    };
    function makeState(text: ChapterText) {
      return EditorState.create({
        doc: normalizedBody(text),
        extensions: [
          editorExtensions(text, lock, frozen),
          passage.of([]),
          EditorView.domEventObservers({
            compositionstart: () => begin("body"),
            compositionupdate: () => begin("body"),
            compositionend: () => end("body"),
          }),
          EditorView.updateListener.of((update) => {
            if (update.docChanged || update.selectionSet) {
              const { from, to } = update.state.selection.main;
              const total = update.state.field(characterCount);
              const selection = from === 0 && to === update.state.doc.length ? total : manuscriptCount(update.state.sliceDoc(from, to));
              setCounts((old) => old.total === total && old.selection === selection ? old : { total, selection });
            }
            if (update.startState.selection.main.empty !== update.state.selection.main.empty) {
              onSelectionChange(!update.state.selection.main.empty);
            }
            if (update.view.compositionStarted) {
              if (!composing.has("body")) begin("body");
            } else if (composing.has("body")) end("body");
            const current = update.state.field(chapterTextField);
            if (!composing.has("title") && title.value !== current.title) title.value = current.title;
            if (composing.size === 0 && current !== update.startState.field(chapterTextField)) session.confirm(current);
          }),
        ],
      });
    }
    const view = new EditorView({ state: makeState(session.initialText), parent });
    editor.current = {
      view,
      replace(text) {
        view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: normalizedBody(text) },
          effects: [changeRawBody.of(text.rawBody), changeTitle.of(text.title), setChapterFormat.of(text.format)],
          annotations: isolateHistory.of("full") });
      },
      reset(text) {
        view.setState(makeState(text));
        setCounts({ total: view.state.field(characterCount), selection: 0 });
        onSelectionChange(false);
        title.value = text.title;
      },
    };

    const titleStart = () => begin("title");
    const titleEnd = () => end("title");
    const titleInput = (event: Event) => {
      if (event instanceof InputEvent && event.isComposing && !composing.has("title")) begin("title");
      if (!composing.has("title")) changeInputTitle();
    };
    const titleKey = (event: KeyboardEvent) => {
      if (!(event.metaKey || event.ctrlKey) || event.key.toLowerCase() !== "z" ||
          event.isComposing || composing.size > 0 || frozen) return;
      event.preventDefault();
      if (event.shiftKey) redo(view);
      else undo(view);
    };
    title.addEventListener("input", titleInput);
    title.addEventListener("compositionstart", titleStart);
    title.addEventListener("compositionend", titleEnd);
    title.addEventListener("keydown", titleKey);

    const unsubscribe = session.subscribe(() => {
      const next = session.view;
      if (next.frozen !== frozen) {
        frozen = next.frozen;
        title.readOnly = frozen;
        view.dispatch({ effects: lock.reconfigure([EditorState.readOnly.of(frozen), EditorView.editable.of(!frozen)]) });
      }
      setState(next);
    });
    setState(session.view);
    const isComposing = () => composing.size > 0 || view.compositionStarted;
    function selectRange(range: { from: number; to: number } | string | null): string | null {
      if (isComposing()) return "请先确认或取消输入法组字，再跳转。";
      if (frozen) return "当前章节正在离开，请稍后再试。";
      if (range === null) return "原文已变化或位置不唯一，请重新核对。";
      if (typeof range === "string") return range;
      const selection = EditorSelection.single(range.from, range.to);
      view.dispatch({ selection, effects: EditorView.scrollIntoView(selection.main, { y: "center" }),
        annotations: Transaction.addToHistory.of(false) });
      view.focus();
      return null;
    }
    const unbind = onEditorReady({
      session,
      focusBody: (preventScroll) => preventScroll ? view.contentDOM.focus({ preventScroll: true }) : view.focus(),
      visibleAnchor() {
        const stage = view.dom.closest<HTMLElement>(".formal-stage");
        if (!stage?.clientHeight) return null;
        const rect = view.contentDOM.getBoundingClientRect();
        return view.posAtCoords({ x: rect.left + rect.width / 2, y: stage.getBoundingClientRect().top + stage.clientHeight / 3 });
      },
      lineTop: (pos) => pos <= view.state.doc.length ? view.coordsAtPos(pos)?.top ?? null : null,
      readCursor() {
        if (isComposing()) return null;
        return { doc: view.state.doc, head: view.state.selection.main.head };
      },
      readSelection() {
        if (isComposing()) return null;
        const { from, to, head } = view.state.selection.main;
        return { doc: view.state.doc, from, to, head };
      },
      selectQuote(hit) { return selectRange(quoteRange(view.state.doc.toString(), hit)); },
      selectSpan(span) { return selectRange(locateSpan(view.state.doc.toString(), span, false)); },
      acceptNewOrder(doc) {
        const text = chapterText(doc, doc.title);
        const before = view.state.field(chapterTextField);
        if (!session.view.frozen || session.needsProtection || doc.id !== session.document.id ||
            doc.checkoutToken === null || doc.checkoutToken !== session.document.checkoutToken ||
            text.title !== before.title || text.rawBody !== before.rawBody) throw new Error("移动后正式稿有变化，请重新核对。");
        // 只重置章头基线，保持 CM6 实例、选区和正文撤销栈。
        session.acceptDisk(doc, text);
        view.dispatch({ effects: setChapterFormat.of(text.format), annotations: Transaction.addToHistory.of(false) });
      },
      applyWritingChange(change) {
        if (isComposing() || frozen) throw new Error("编辑器正在组字或离开，请稍后再采用。");
        const isWholeChapter = isWholeChapterChange(change, view.state.doc.length);
        if (isWholeChapter) {
          // 整章采纳回到章首，避免把视口拖到文末而遮住章题与保存回执。
          view.dispatch({
            changes: change,
            selection: EditorSelection.cursor(0),
            effects: EditorView.scrollIntoView(0, { y: "start" }),
            annotations: isolateHistory.of("full"),
          });
          const stage = view.dom.closest<HTMLElement>(".formal-stage");
          if (stage) {
            stage.scrollTop = 0;
            requestAnimationFrame(() => {
              if (editor.current?.view === view && !stage.hidden &&
                  view.state.selection.main.from === 0 && view.state.selection.main.to === 0) {
                stage.scrollTop = 0;
              }
            });
          }
          return;
        }
        const selection = EditorSelection.single(change.from, change.from + change.insert.length);
        view.dispatch({
          changes: change,
          selection,
          effects: EditorView.scrollIntoView(selection.main, { y: "nearest" }),
          annotations: isolateHistory.of("full"),
        });
      },
    });
    return () => {
      unbind();
      unsubscribe();
      title.removeEventListener("input", titleInput);
      title.removeEventListener("compositionstart", titleStart);
      title.removeEventListener("compositionend", titleEnd);
      title.removeEventListener("keydown", titleKey);
      for (const timer of ending.values()) clearTimeout(timer);
      view.destroy();
      editor.current = null;
    };
  }, [session, onSelectionChange, onEditorReady, passage]);

  useLayoutEffect(() => {
    const view = editor.current?.view;
    if (!view || state.composing || session.view.composing || view.compositionStarted) return;
    // 圈选留在原文上，焦点可以自由移去伴写栏。正文变化后只追踪完整且唯一的邻文。
    const highlight = (span: ExactSpan) => EditorView.decorations.compute(["doc"], ({ doc }) => {
      const match = locateSpan(doc.toString(), span, false);
      return match ? Decoration.set([Decoration.mark({ class: "companion-mark" }).range(match.from, match.to)]) : Decoration.none;
    });
    const mark = passage.reconfigure(companionSpan ? highlight(companionSpan) : []);
    const range = companionSpan && locateSpan(view.state.doc.toString(), companionSpan, false);
    view.dispatch({ effects: range && !view.compositionStarted ?
      [mark, EditorView.scrollIntoView(EditorSelection.range(range.from, range.to), { y: "nearest" })] : [mark],
      annotations: Transaction.addToHistory.of(false) });
    if (!range) return;
    const stage = view.dom.closest<HTMLElement>(".formal-stage");
    if (!stage) return;
    // 换字号、展开和收拢会重新折行。只在版面尺寸变化时把仍有效的选句移回可读区。
    const doc = view.state.doc;
    const resize = new ResizeObserver(() => {
      if (stage.dataset.freeReading || !stage.clientHeight || view.compositionStarted || doc !== view.state.doc ||
          view.state.selection.main.from !== range.from) return;
      const rect = stage.getBoundingClientRect();
      const start = view.coordsAtPos(range.from);
      const end = view.coordsAtPos(range.to, -1);
      if (!start || !end || start.top < rect.top || end.bottom > rect.bottom) {
        view.dispatch({ effects: EditorView.scrollIntoView(EditorSelection.range(range.from, range.to), { y: "center" }) });
      }
    });
    resize.observe(view.dom);
    return () => resize.disconnect();
  }, [session, passage, companionSpan, state.composing]);

  useEffect(() => {
    const save = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "s") {
        event.preventDefault();
        void session.flush();
      }
    };
    window.addEventListener("keydown", save, true);
    return () => window.removeEventListener("keydown", save, true);
  }, [session]);

  useEffect(() => {
    if (candidate === null || client === null) return;
    const request = ++compareRequest.current;
    setError(null);
    void readComparison(client, doc.id, candidate.saveId,
      candidate.operation !== "draft" && candidate.status === "pending").then((data) => {
      if (request === compareRequest.current) setComparison({ data, fromEditor: false, sourceId: candidate.saveId });
    }, (cause: unknown) => {
      if (request === compareRequest.current) setError(errorMessage(cause));
    });
    return () => { compareRequest.current += 1; };
  }, [candidate, client, doc.id]);

  async function compareCurrent(sourceId = session.view.issue?.saveId ?? session.view.draftId, wholeSnapshot = false) {
    const request = ++compareRequest.current;
    setError(null);
    try {
      const data = client === null ? { official: null, detail: null, warnings: ["文件仓未连接；仍可另存内存中的稿件。"] } :
        await readComparison(client, doc.id, session.view.issue?.saveId ?? session.view.draftId);
      if (request === compareRequest.current) setComparison({ data, fromEditor: true, sourceId, wholeSnapshot });
    } catch (cause) {
      if (request === compareRequest.current) setError(errorMessage(cause));
    }
  }

  function closeComparison() {
    compareRequest.current += 1;
    setComparison(null);
    clearCandidate();
  }

  async function compareAction(action: () => Promise<void>) {
    setWorking(true);
    setError(null);
    try {
      await action();
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      setWorking(false);
    }
  }

  async function preserveBeforeReplacing(): Promise<boolean> {
    if (!session.needsProtection) return true;
    session.flagExternal("已停止自动写回，先保留当前本机稿。");
    await session.flush();
    if (!session.needsProtection || session.view.currentDraft) return true;
    setError("当前最新编辑还在内存中。请先另存或复制，再处理其他版本。");
    return false;
  }

  function textFromRecovery(version: BookRecoveryVersion): ChapterText {
    if (version.body === null) throw new Error("这份原件无法作为有效章节写回，请另存查看");
    return chapterText(version.snapshot, version.title === null ? "" : version.title);
  }

  function adoptCompared(open: OpenComparison, version?: BookRecoveryVersion) {
    return compareAction(async () => {
      const official = open.data.official;
      if (official === null || official.checkoutToken === null || client === null) return;
      const live = open.fromEditor && version === undefined;
      const merge = live && !open.wholeSnapshot;
      if (live) await session.flush();
      else if (!(await preserveBeforeReplacing())) return;
      if (session.view.composing || !session.view.connected || session.view.frozen) return;
      const cm = editor.current;
      if (cm === null) return;
      let text = cm.view.state.field(chapterTextField);
      if (!live) {
        const selected = version === undefined ? open.data.detail?.target : version;
        if (selected === undefined) throw new Error("待采用的恢复版本不可用");
        text = textFromRecovery(selected);
      } else if (merge) {
        const baseTitle = open.data.detail?.base?.title ?? session.baseChapterTitle;
        const disk = chapterText(official, official.title);
        text = { ...text, format: disk.format, title: text.title === baseTitle ? disk.title : text.title };
      }
      if (text.title.trim().length === 0) throw new Error("请先填写章题，再写回正式稿");
      if (!live) cm.replace(text);
      const saving = session.adopt(official, text, open.sourceId);
      if (merge) {
        // 撤销文字时仍使用这次核对过的磁盘章头。
        cm.view.dispatch({ effects: [setChapterFormat.of(text.format), changeTitle.of(text.title)],
          annotations: Transaction.addToHistory.of(false) });
      }
      if (await saving) closeComparison();
      else await compareCurrent(open.sourceId, !merge);
    });
  }

  function useComparedDisk(official: BookChapterDocument) {
    return compareAction(async () => {
      if (client === null || !(await preserveBeforeReplacing())) return;
      const current = await readComparison(client, doc.id);
      if (current.official === null || current.official.fileHashHex !== official.fileHashHex ||
          current.official.checkoutToken !== official.checkoutToken || official.checkoutToken === null) {
        setError("正式路径或 Git 检出已再次变化，请先核对新版本。");
        await compareCurrent(comparison?.sourceId);
        return;
      }
      if (session.view.composing || session.view.frozen || session.view.state === "saving") return;
      if (session.needsProtection && !session.view.currentDraft) {
        setError("期间出现了新的编辑，请先保留最新编辑再采用磁盘稿。");
        return;
      }
      const text = chapterText(current.official, current.official.title);
      editor.current?.reset(text);
      session.acceptDisk(current.official, text);
      closeComparison();
    });
  }

  function stageCompared(open: Extract<OpenComparison, { fromEditor: false }>, version: BookRecoveryVersion) {
    return compareAction(async () => {
      if (!(await preserveBeforeReplacing()) || session.view.composing || session.view.frozen) return;
      const text = textFromRecovery(version);
      session.stageRecovery(open.sourceId, text);
      editor.current?.replace(text);
      setComparison({ ...open, fromEditor: true });
      editor.current?.view.focus();
    });
  }

  const issue = state.issue;
  const local = comparison === null ? null : comparison.fromEditor ? session.snapshot : comparison.data.detail?.target.snapshot ?? null;
  const shownDisk = comparison?.data.official;
  const shownDetail = comparison?.data.detail;
  const shownTarget = shownDetail?.target;
  const candidateWritable = shownTarget !== undefined && shownTarget.body !== null;
  const canAdopt = shownDisk !== null && shownDisk !== undefined && shownDisk.checkoutToken !== null &&
    (comparison?.fromEditor ? state.title.trim().length !== 0 : candidateWritable && shownTarget.title !== null);
  const versions = comparison === null ? null : comparisonExternalVersions(comparison.data);
  const archivedExternal = versions?.displaced ?? versions?.observed;
  const canUseExternal = shownDisk?.checkoutToken != null && archivedExternal?.body != null && archivedExternal.title !== null;
  const hasFailure = issue !== null || !state.connected;
  return (
    <article data-testid="chapter-reader">
      <header className="doc-header chapter-editor-header">
        <div className="chapter-header-row">
          <div>
            <div className="chapter-volume">
              <span>{doc.volumeTitle} · 正式稿</span>
              <span className="chapter-count" data-testid="chapter-count" title="不计空白，含标点">
                本章 {counts.total} 字符{counts.selection > 0 && <strong> · 选中 {counts.selection}</strong>}
              </span>
            </div>
            <h1 data-testid="doc-title"><input ref={titleHost} className="chapter-heading-input" data-testid="chapter-title-input"
              aria-label="章题" defaultValue={session.initialText.title} spellCheck={false} /></h1>
          </div>
          <div className="chapter-actions">
            <span role="status" className="save-status" data-testid="save-status" data-state={state.state}>{statusLabels[state.state]}</span>
            <button className="btn btn-ghost" type="button" data-testid="save-chapter" title="⌘S" disabled={state.frozen || !state.connected} onClick={() => void session.flush()}>保存</button>
          </div>
        </div>
        <details className="chapter-file-details">
          <summary>文件信息</summary>
          <div className="doc-meta-row">
            <span className="mono-tag" data-testid="doc-id">{doc.id}</span>
            <span className="mono-tag" data-testid="doc-relpath">{doc.relPath}</span>
            <span className="mono-tag">order {doc.order}</span>
            {doc.pov !== null && <span className="mono-tag">
              {{ first_person: "第一人称", third_limited: "第三人称有限", omniscient: "全知视角" }[doc.pov.mode]}
              {doc.pov.entity !== undefined && ` · ${doc.pov.entity}`}
            </span>}
            <span className="mono-tag" data-testid="doc-encoding">{doc.hasBom ? "UTF-8 BOM" : "UTF-8"} · {doc.lineEnding}</span>
            <span className="mono-tag">sha256:{state.sha.slice(0, 12)}</span>
          </div>
        </details>
      </header>
      {doc.hasOrderConflict && <div className="notice-box" data-testid="order-conflict-notice">
        同卷内存在重复的 order={doc.order}（{doc.orderConflictPaths.join("、")}）。本章仍可独立编辑，依赖先后次序的操作已暂停。
      </div>}
      {(hasFailure || state.titleRequired || state.leavePending || error !== null) && (
        <section className="chapter-notice notice-box" aria-label="保存与离开">
          {issue !== null && <div>{issue.message}</div>}
          {state.titleRequired && <div>填好章题后即可保存正式稿。</div>}
          {!state.connected && <div>文件仓未连接，编辑器保留在当前章节。</div>}
          {hasFailure && (state.unsaved || issue !== null) && <div>{state.currentDraft ? "本机稿已保留，正式稿仍待核对。" : "最新本机稿仅在内存中。"}</div>}
          {state.draftError !== null && <div>{state.draftError}</div>}
          {error !== null && <div role="alert">{error}</div>}
          {state.leavePending && <div>{state.composing ? "等待输入法确认或取消后再离开。" : "离开前须保存正式稿，或明确保留最新本机稿。"}</div>}
          <div className="comparison-actions">
            {hasFailure && <button className="btn" type="button" data-testid="compare-recovery-btn" onClick={() => void compareCurrent()}>比较稿件</button>}
            {state.leavePending && <>
              <button className="btn" type="button" data-testid="keep-draft-and-leave" disabled={!state.canLeaveDraft} onClick={() => session.keepDraftAndLeave()}>保留本机稿并离开</button>
              <button className="btn btn-ghost" type="button" data-testid="cancel-leave" onClick={() => session.cancelLeave()}>留在本章</button>
            </>}
          </div>
        </section>
      )}
      {comparison !== null && (
        <RecoveryComparison comparison={comparison.data} local={local} base={comparison.fromEditor ? session.baseSnapshot : undefined}
          disabled={working || state.composing || state.frozen || !state.connected}
          merge={comparison.fromEditor && !comparison.wholeSnapshot}
          onEdit={!comparison.fromEditor && candidateWritable ? () => void stageCompared(comparison, shownTarget) : undefined}
          onAdopt={canAdopt ? () => void adoptCompared(comparison) : undefined}
          onUseDisk={shownDisk ? () => void useComparedDisk(shownDisk) : undefined}
          onUseExternal={canUseExternal ? () => void adoptCompared(comparison, archivedExternal) : undefined}
          onClose={closeComparison} />
      )}
      <div className="chapter-writing-sheet" data-testid="chapter-body" ref={editorHost} />
    </article>
  );
}
