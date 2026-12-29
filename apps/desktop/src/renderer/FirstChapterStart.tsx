import { useEffect, useId, useRef, useState } from "react";
import { InkIcon } from "./InkIcon.js";
import {
  appendSeedSpark,
  applyStarterExample,
  SEED_SPARK_PROMPTS,
  shouldShowSeedSparks,
  starterExampleText,
} from "./onboarding-state.js";
import {
  createNewButtonLabel,
  formatNewBookTargetHint,
  ShelfErrorBanner,
  type ShelfErrorDetail,
} from "./BookShelf.js";
import "./first-chapter-start.css";

export const FIRST_IDEA_MAX_LENGTH = 24_000;

export type FirstChapterStartStep = 1 | 2;

export interface FirstChapterStartProps {
  readonly step: FirstChapterStartStep;
  readonly idea: string;
  readonly directory: string;
  readonly title: string;
  readonly busy: boolean;
  readonly error: string | ShelfErrorDetail | null;
  readonly onIdea: (idea: string) => void;
  readonly onStepChange: (step: FirstChapterStartStep) => void;
  readonly onDirectory: (directory: string) => void;
  readonly onTitle: (title: string) => void;
  readonly onPick: () => void;
  readonly onCreate: (idea: string) => void;
  readonly onExit: () => void;
  readonly onAutoSubfolder?: () => void;
  readonly autoSubfolderPath?: string;
  readonly hasRecentDefaultDir?: boolean;
}

export function formatFirstIdeaPreview(idea: string, maxChars = 180): string {
  const normalized = idea.replace(/\s+/g, " ").trim();
  if (normalized.length === 0) return "";
  const chars = Array.from(normalized);
  if (chars.length <= maxChars) return normalized;
  return `${chars.slice(0, maxChars).join("")}…`;
}

export function FirstChapterStart({
  step,
  idea,
  directory,
  title,
  busy,
  error,
  onIdea,
  onStepChange,
  onDirectory,
  onTitle,
  onPick,
  onCreate,
  onExit,
  onAutoSubfolder,
  autoSubfolderPath,
  hasRecentDefaultDir,
}: FirstChapterStartProps) {
  const ideaFieldId = useId();
  const ideaInputRef = useRef<HTMLTextAreaElement>(null);
  const dirInputRef = useRef<HTMLInputElement>(null);
  const titleInputRef = useRef<HTMLInputElement>(null);
  const ideaComposingRef = useRef(false);
  const dirComposingRef = useRef(false);
  const titleComposingRef = useRef(false);

  const hasIdea = idea.trim().length > 0;
  const showSeedSparks = shouldShowSeedSparks(idea);
  const [exampleApplied, setExampleApplied] = useState(false);
  const canClearExample = exampleApplied && idea === starterExampleText("draft");
  const canAdvance = hasIdea && !busy;
  const hasDir = directory.trim().length > 0;
  const newBookTarget = formatNewBookTargetHint(directory, title);
  const ideaPreview = formatFirstIdeaPreview(idea);

  useEffect(() => {
    ideaComposingRef.current = false;
    dirComposingRef.current = false;
    titleComposingRef.current = false;
    if (step === 1) {
      const el = ideaInputRef.current;
      if (!el) return;
      el.focus();
      const end = el.value.length;
      el.setSelectionRange(end, end);
      return;
    }
    const dirEl = dirInputRef.current;
    if (dirEl && dirEl.value.trim().length > 0) {
      titleInputRef.current?.focus();
    } else {
      dirEl?.focus();
    }
  }, [step]);

  function handleApplyExample() {
    if (busy) return;
    const next = canClearExample ? "" : applyStarterExample(idea, "draft");
    if (next === null) return;
    setExampleApplied(!canClearExample);
    onIdea(next);
    ideaInputRef.current?.focus();
    requestAnimationFrame(() => {
      const el = ideaInputRef.current;
      if (!el) return;
      el.focus();
      const end = el.value.length;
      el.setSelectionRange(end, end);
    });
  }

  function handleSeedSpark(snippet: string) {
    if (busy) return;
    const next = appendSeedSpark(idea, snippet).slice(0, FIRST_IDEA_MAX_LENGTH);
    setExampleApplied(false);
    onIdea(next);
    ideaInputRef.current?.focus();
    if (typeof requestAnimationFrame === "function") {
      requestAnimationFrame(() => {
        const el = ideaInputRef.current;
        if (!el) return;
        el.focus();
        const end = el.value.length;
        el.setSelectionRange(end, end);
      });
    }
  }

  function handleAdvance() {
    if (!canAdvance) return;
    onStepChange(2);
  }

  function handleSubmitCreate() {
    if (busy) return;
    if (!hasDir && !hasRecentDefaultDir) {
      onPick();
      return;
    }
    if (!hasIdea) return;
    onCreate(idea);
  }

  return (
    <section
      className="first-start-flow"
      data-testid="first-start-flow"
      data-step={String(step)}
      aria-label="带我写第一章"
    >
      <header className="first-start-head">
        <div className="first-start-topbar">
          <ol className="first-start-progress" aria-label="写出第一章">
            {["想法", "建书", "起草", "定稿"].map((label, index) => (
              <li key={label} aria-current={step === index + 1 ? "step" : undefined} data-passed={step > index + 1}>
                <span>{step > index + 1 ? <InkIcon name="check" size={13} /> : index + 1}</span>
                {label}
              </li>
            ))}
          </ol>
          <button
            type="button"
            className="btn btn-ghost first-start-exit"
            data-testid="first-exit"
            disabled={busy}
            onClick={onExit}
          >
            <InkIcon name="back" size={14} />
            返回书架
          </button>
        </div>

        <h1>{step === 1 ? "故事从哪一幕开始？" : "给故事建一本书"}</h1>
        <p className="first-start-question">
          {step === 1
            ? "写下谁遇到了什么事。接下来可以自己写，也可以让 AI 起草。"
            : "选一个空文件夹存放正文。书名还没想好，可以先留空。"}
        </p>
      </header>

      <div className="first-start-card">
        {step === 1 ? (
          <>
            <div className="first-start-idea-field">
              <div className="first-start-field-head">
                <label htmlFor={ideaFieldId} className="first-start-field-title">
                  你的想法
                </label>
                {idea.length > 0 && (
                  <span className="first-start-counter">
                    {idea.length.toLocaleString("zh-CN")} / {FIRST_IDEA_MAX_LENGTH.toLocaleString("zh-CN")}
                  </span>
                )}
              </div>
              <textarea
                ref={ideaInputRef}
                id={ideaFieldId}
                className="first-start-textarea"
                data-testid="first-idea"
                maxLength={FIRST_IDEA_MAX_LENGTH}
                value={idea}
                onChange={(event) => { setExampleApplied(false); onIdea(event.target.value); }}
                onCompositionStart={() => {
                  ideaComposingRef.current = true;
                }}
                onCompositionEnd={() => {
                  ideaComposingRef.current = false;
                }}
                onKeyDown={(event) => {
                  if (
                    event.key !== "Enter" ||
                    !(event.metaKey || event.ctrlKey) ||
                    event.nativeEvent.isComposing ||
                    ideaComposingRef.current ||
                    event.repeat ||
                    !canAdvance
                  ) {
                    return;
                  }
                  event.preventDefault();
                  onStepChange(2);
                }}
                placeholder="凌晨四点，最后一班渡船靠岸，船上只有一把撑开的红伞。"
              />
              {showSeedSparks && (
                <div className="hero-seed-sparks first-start-seed-sparks" role="group" aria-label="顺着补半句细节（可选）">
                  <span className="hero-seed-sparks-label">顺着补半句（可选）</span>
                  {SEED_SPARK_PROMPTS.map((spark) => {
                    const applied = idea.includes(spark.snippet);
                    return (
                      <button
                        key={spark.id}
                        type="button"
                        className="hero-seed-spark-chip"
                        data-testid="hero-seed-spark"
                        data-spark-id={spark.id}
                        aria-pressed={applied}
                        disabled={busy}
                        onClick={() => handleSeedSpark(spark.snippet)}
                      >
                        {spark.label}
                      </button>
                    );
                  })}
                </div>
              )}
              <div className="first-start-assist-row">
                <button
                  type="button"
                  className="btn first-start-example-btn"
                  data-testid="first-example"
                  disabled={busy || (hasIdea && !canClearExample)}
                  title={hasIdea && !canClearExample ? "清空输入框后可以再试一次" : undefined}
                  onClick={handleApplyExample}
                >
                  <InkIcon name="quill" size={13} />
                  {canClearExample ? "清空示例" : "试填示例"}
                </button>
                <span className="first-start-shortcut-hint">只在本机填写，下一步不会发给 AI</span>
              </div>
            </div>

            <div className="first-start-actions" data-step="1">
              <button
                type="button"
                className="btn btn-primary first-start-primary"
                data-testid="first-next"
                aria-keyshortcuts="Meta+Enter Control+Enter"
                disabled={!canAdvance}
                onClick={handleAdvance}
              >
                选保存位置
                <InkIcon name="right" size={14} />
              </button>
            </div>
          </>
        ) : (
          <>
            {ideaPreview.length > 0 && (
              <div className="first-start-preview" aria-label="你的故事想法">
                <span className="first-start-preview-label">你的想法</span>
                <p className="first-start-preview-text">
                  {ideaPreview}
                </p>
              </div>
            )}

            <div className="first-start-fields">
              <div className="first-start-location">
                <label className="field-group">
                  <span className="field-label">保存位置</span>
                  <input
                    ref={dirInputRef}
                    type="text"
                    className="text-input"
                    data-testid="book-dir-input"
                    value={directory}
                    onChange={(event) => onDirectory(event.target.value)}
                    onCompositionStart={() => {
                      dirComposingRef.current = true;
                    }}
                    onCompositionEnd={() => {
                      dirComposingRef.current = false;
                    }}
                    onKeyDown={(event) => {
                      if (
                        event.key !== "Enter" ||
                        event.nativeEvent.isComposing ||
                        dirComposingRef.current ||
                        event.repeat ||
                        busy
                      ) {
                        return;
                      }
                      event.preventDefault();
                      if (hasDir) titleInputRef.current?.focus();
                      else onPick();
                    }}
                    placeholder="选择空文件夹，或粘贴本地路径"
                  />
                </label>
                <button
                  type="button"
                  className="btn"
                  data-testid="pick-dir-btn"
                  disabled={busy}
                  onClick={onPick}
                >
                  <InkIcon name="folder" />
                  选择目录
                </button>
              </div>

              <label className="field-group">
                <span className="field-label">
                  书名 <span>选填</span>
                </span>
                <input
                  ref={titleInputRef}
                  type="text"
                  className="text-input text-input-sans"
                  data-testid="new-book-title-input"
                  value={title}
                  onChange={(event) => onTitle(event.target.value)}
                  onCompositionStart={() => {
                    titleComposingRef.current = true;
                  }}
                  onCompositionEnd={() => {
                    titleComposingRef.current = false;
                  }}
                  onKeyDown={(event) => {
                    if (
                      event.key !== "Enter" ||
                      event.nativeEvent.isComposing ||
                      titleComposingRef.current ||
                      event.repeat ||
                      busy
                    ) {
                      return;
                    }
                    event.preventDefault();
                      if (hasDir || hasRecentDefaultDir) {
                        if (hasIdea) onCreate(idea);
                      } else {
                        onPick();
                      }
                  }}
                  placeholder="默认使用文件夹名"
                />
              </label>
            </div>

            {newBookTarget && (
              <p className="shelf-target-hint" data-testid="new-book-target-hint" title={newBookTarget.bookDir}>
                将在文件夹「{newBookTarget.folderName}」中新建
                {newBookTarget.usesFolderName ? "，默认以此作为书名" : `《${newBookTarget.effectiveTitle}》`}
              </p>
            )}

            <ShelfErrorBanner
              error={error}
              onAutoSubfolder={onAutoSubfolder}
              autoSubfolderPath={autoSubfolderPath}
              busy={busy}
            />

            <div className="first-start-actions" data-step="2">
              <button
                type="button"
                className="btn"
                data-testid="first-back"
                disabled={busy}
                onClick={() => onStepChange(1)}
              >
                <InkIcon name="back" size={14} />
                上一步
              </button>
              <button
                type="button"
                className="btn btn-primary first-start-primary"
                data-testid="first-create"
                disabled={busy || (hasDir && !hasIdea)}
                onClick={handleSubmitCreate}
              >
                <InkIcon name={hasDir ? "add" : "folder"} size={15} />
                {createNewButtonLabel(directory)}
              </button>
            </div>

            <p className="shelf-hint first-start-footnote">
              正文会保存为本机 Markdown 文件。建书后，你的想法会带到工作台。
            </p>
          </>
        )}
      </div>
    </section>
  );
}
