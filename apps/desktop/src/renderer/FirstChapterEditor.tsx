import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import type { ChapterSession } from "./chapter-session.js";
import { InkIcon } from "./InkIcon.js";
import {
  advanceFirstChapterProgress,
  completeFirstChapterProgress,
  createFirstChapterProgress,
  evaluateFirstChapterProgress,
  isCompletionStillValid,
  observeFirstChapterProgress,
  readChapterSessionSnapshot,
  sameSessionSnapshot,
  type FirstChapterProgressState,
  type FirstChapterSessionSnapshot,
} from "./first-chapter-progress.js";
import "./first-chapter-editor.css";

export interface FirstChapterEditorProps {
  readonly session: ChapterSession;
  readonly idea: string;
  readonly source: "manual" | "adopted";
  readonly hidden?: boolean;
  readonly onFocusBody?: () => void;
  readonly onExit: () => void;
  readonly onComplete: () => void;
}

/** 仅将焦点移至真实正文编辑区，不自动插入或改写任何文字。 */
export function focusChapterBody(
  root: ParentNode | null = typeof document !== "undefined" ? document : null,
): boolean {
  if (root === null) return false;
  const target =
    root.querySelector<HTMLElement>(".formal-stage .cm-content") ??
    root.querySelector<HTMLElement>('[data-testid="chapter-body"] .cm-content');
  if (target === null) return false;
  target.focus();
  return true;
}

function useChapterSessionSnapshot(session: ChapterSession): FirstChapterSessionSnapshot {
  const cacheRef = useRef<FirstChapterSessionSnapshot | null>(null);

  const subscribe = useCallback(
    (onStoreChange: () => void) => session.subscribe(onStoreChange),
    [session],
  );

  const getSnapshot = useCallback((): FirstChapterSessionSnapshot => {
    const next = readChapterSessionSnapshot(session);
    const prev = cacheRef.current;
    if (prev !== null && sameSessionSnapshot(prev, next)) {
      return prev;
    }
    cacheRef.current = next;
    return next;
  }, [session]);

  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}

export interface FirstChapterSuccessCardProps {
  readonly relPath: string;
  readonly onComplete: () => void;
}

export function FirstChapterSuccessCard({ relPath, onComplete }: FirstChapterSuccessCardProps) {
  return (
    <div className="first-editor-success" data-testid="first-success" role="status">
      <div className="first-editor-success-head">
        <h2 className="first-editor-success-title">
          <span className="first-editor-success-badge" aria-hidden="true">
            <InkIcon name="check" size={14} />
          </span>
          第一章已保存
        </h2>
        <button
          type="button"
          className="btn btn-primary first-editor-done"
          data-testid="first-done"
          onClick={onComplete}
        >
          <InkIcon name="check" size={13} />
          完成引导
        </button>
      </div>
      <div className="first-editor-success-body">
        <p>
          本机文件
          <code className="first-editor-path" data-testid="first-success-path">
            {relPath}
          </code>
          ，从左侧卷章目录就能回到本章。
        </p>
        <p>
          想接着写？点上方「写下一章」，就能从刚保存的正文继续。
        </p>
      </div>
    </div>
  );
}

export function FirstChapterEditor({
  session,
  idea,
  source,
  hidden = false,
  onFocusBody,
  onExit,
  onComplete,
}: FirstChapterEditorProps) {
  const snap = useChapterSessionSnapshot(session);
  const [progress, setProgress] = useState<FirstChapterProgressState>(() =>
    createFirstChapterProgress(source, snap),
  );
  const progressRef = useRef<FirstChapterProgressState>(progress);

  const needsReset = progress.sessionId !== snap.sessionId || progress.source !== source;
  const activeProgress = observeFirstChapterProgress(
    needsReset ? createFirstChapterProgress(source, snap) : progress,
    snap,
  );
  progressRef.current = activeProgress;

  useEffect(() => {
    setProgress((prev) => {
      const base =
        prev.sessionId !== snap.sessionId || prev.source !== source
          ? createFirstChapterProgress(source, snap)
          : prev;
      return observeFirstChapterProgress(base, snap);
    });
  }, [snap, source]);

  const evaluated = evaluateFirstChapterProgress(activeProgress, snap);
  const trimmedIdea = idea.trim();

  function returnFocusToEditor() {
    const live = readChapterSessionSnapshot(session);
    if (live.view.composing || live.view.frozen) return;
    if (onFocusBody !== undefined) onFocusBody();
    else focusChapterBody();
  }

  function handleAdvance() {
    const live = readChapterSessionSnapshot(session);
    const prev = progressRef.current;
    const base =
      prev.sessionId !== live.sessionId || prev.source !== source
        ? createFirstChapterProgress(source, live)
        : observeFirstChapterProgress(prev, live);
    const next = advanceFirstChapterProgress(base, live);
    progressRef.current = next;
    setProgress(next);
    if (next.stepIndex !== base.stepIndex && !live.view.composing && !live.view.frozen) {
      requestAnimationFrame(() => {
        returnFocusToEditor();
      });
    }
  }

  function handleFinish() {
    const live = readChapterSessionSnapshot(session);
    setProgress((prev) => {
      const base =
        prev.sessionId !== live.sessionId || prev.source !== source
          ? createFirstChapterProgress(source, live)
          : observeFirstChapterProgress(prev, live);
      return completeFirstChapterProgress(base, live);
    });
  }

  function handleDone() {
    const live = readChapterSessionSnapshot(session);
    const prev = progressRef.current;
    const base =
      prev.sessionId !== live.sessionId || prev.source !== source
        ? createFirstChapterProgress(source, live)
        : prev;
    if (!isCompletionStillValid(base, live)) {
      const reverted = observeFirstChapterProgress(base, live);
      progressRef.current = reverted;
      setProgress(reverted);
      return;
    }
    onComplete();
  }

  // 专注模式下保持同章组件挂载不重置进度，仅隐藏界面。
  if (hidden) return null;

  if (activeProgress.completed) {
    return (
      <section
        className="first-editor"
        data-testid="first-editor"
        data-source={source}
        data-phase="success"
        aria-label="第一章已完成"
      >
        <FirstChapterSuccessCard relPath={snap.relPath} onComplete={handleDone} />
      </section>
    );
  }

  return (
    <section
      className="first-editor"
      data-testid="first-editor"
      data-source={source}
      data-phase="writing"
      data-step={evaluated.step.id}
      aria-label="写出第一章"
    >
      <header className="first-editor-head">
        <div className="first-editor-head-left">
          <span className="first-editor-kicker">
            <InkIcon name="quill" size={13} />
            4 / 4 · 定稿
          </span>
          <ol className="first-editor-steps" aria-label="首章进度">
            {evaluated.steps.map((step) => {
              const stepState =
                step.index < evaluated.step.index
                  ? "done"
                  : step.index === evaluated.step.index
                    ? "current"
                    : "upcoming";
              return (
                <li
                  key={step.id}
                  className="first-editor-step"
                  data-step-id={step.id}
                  data-step-state={stepState}
                  aria-current={stepState === "current" ? "step" : undefined}
                >
                  {stepState === "done" ? (
                    <InkIcon name="check" size={11} />
                  ) : (
                    <span className="first-editor-step-num">{step.index + 1}</span>
                  )}
                  <span>{step.label}</span>
                </li>
              );
            })}
          </ol>
        </div>

        <div className="first-editor-head-actions">
          <button
            type="button"
            className="first-editor-link first-editor-focus"
            data-testid="first-editor-focus"
            disabled={snap.view.frozen}
            onClick={returnFocusToEditor}
          >
            <InkIcon name="edit" size={12} />
            回到正文
          </button>
          <button
            type="button"
            className="first-editor-link first-editor-exit"
            data-testid="first-editor-exit"
            title="退出引导，保留已写的正文"
            onClick={onExit}
          >
            退出引导
          </button>
        </div>
      </header>

      <div className="first-editor-main">
        <p className="first-editor-prompt" data-testid="first-editor-prompt">
          {evaluated.step.prompt}
        </p>

        {!evaluated.isLastStep ? (
          <button
            type="button"
            className="btn btn-primary first-editor-cta"
            data-testid="first-editor-next"
            disabled={!evaluated.canAdvance}
            onClick={handleAdvance}
          >
            {evaluated.step.nextLabel}
            <InkIcon name="right" size={13} />
          </button>
        ) : (
          <button
            type="button"
            className="btn btn-primary first-editor-cta"
            data-testid="first-finish"
            disabled={!evaluated.canFinish}
            onClick={handleFinish}
          >
            <InkIcon name="check" size={13} />
            完成第一章
          </button>
        )}
      </div>

      <footer className="first-editor-foot">
        <p
          className="first-editor-status"
          role="status"
          data-testid="first-editor-status"
          data-tone={evaluated.tone}
          data-blocker={evaluated.blocker}
        >
          {evaluated.statusMessage}
        </p>

        {trimmedIdea.length > 0 && (
          <details className="first-editor-idea" data-testid="first-editor-idea">
            <summary className="first-editor-idea-summary">
              <span className="first-editor-idea-label">最初的想法</span>
              <span className="first-editor-idea-preview">{trimmedIdea}</span>
            </summary>
            <p className="first-editor-idea-body">{trimmedIdea}</p>
          </details>
        )}
      </footer>
    </section>
  );
}
