import { useEffect, useRef, type KeyboardEvent as ReactKeyboardEvent, type RefObject } from "react";
import { InkIcon } from "./InkIcon.js";
import {
  clampOnboardingStep,
  ONBOARDING_STEPS,
  shelfPathGuidance,
  type OnboardingPath,
} from "./onboarding-state.js";
import "./onboarding.css";

export interface ShelfOnboardingProps {
  readonly selectedPath: OnboardingPath | null;
  readonly hasRecentBooks: boolean;
  readonly hasDir: boolean;
  readonly hasConfiguredProfile: boolean;
  readonly busy?: boolean;
  readonly notice?: string;
  readonly onSelectPath?: (path: OnboardingPath | null) => void;
  readonly onOpenPanel?: () => void;
  readonly onOpenProfile?: () => void;
  readonly onSkip: () => void;
}

export interface OnboardingPanelAction {
  readonly label: string;
  readonly onClick: () => void;
  readonly disabled?: boolean;
  readonly testId?: string;
}

export interface OnboardingPanelProps {
  readonly open: boolean;
  readonly step: number;
  readonly onStepChange: (step: 0 | 1 | 2) => void;
  readonly onClose: () => void;
  readonly onFinish: () => void;
  readonly finishLabel?: string;
  readonly onSkip: () => void;
  readonly returnFocusTo?: RefObject<HTMLElement | null>;
  readonly action?: OnboardingPanelAction | null;
  readonly notice?: string;
}

export interface BookOnboardingCueProps {
  readonly mode: "empty" | "chapters";
  readonly actionLabel?: string;
  readonly onAction?: () => void;
  readonly onDismiss: () => void;
}

export type OnboardingPanelKeyAction =
  | { readonly kind: "close" }
  | { readonly kind: "step"; readonly step: 0 | 1 | 2 }
  | null;

export function resolveOnboardingPanelKeyAction(
  input: {
    readonly key: string;
    readonly isComposing: boolean;
    readonly altKey?: boolean;
    readonly ctrlKey?: boolean;
    readonly metaKey?: boolean;
  },
  activeStep: 0 | 1 | 2,
): OnboardingPanelKeyAction {
  if (input.isComposing || input.altKey || input.ctrlKey || input.metaKey) {
    return null;
  }
  if (input.key === "Escape") {
    return { kind: "close" };
  }
  if (input.key === "ArrowLeft") {
    return activeStep > 0 ? { kind: "step", step: clampOnboardingStep(activeStep - 1) } : null;
  }
  if (input.key === "ArrowRight") {
    return activeStep < 2 ? { kind: "step", step: clampOnboardingStep(activeStep + 1) } : null;
  }
  return null;
}

export function ShelfOnboarding({
  selectedPath,
  hasRecentBooks,
  hasDir,
  hasConfiguredProfile,
  busy = false,
  notice,
  onSkip,
}: ShelfOnboardingProps) {
  const guidance = shelfPathGuidance(selectedPath, {
    hasRecentBooks,
    hasDir,
    hasConfiguredProfile,
  });

  return (
    <section
      className="shelf-onboarding"
      data-testid="shelf-onboarding"
      data-selected-path={selectedPath ?? "none"}
      aria-label="新手起步引导"
    >
      <div className="shelf-onboarding-bar">
        <span className="shelf-onboarding-status">
          {!hasConfiguredProfile
            ? "自己写不用配模型，需要 AI 一起写时可在顶部「AI 模型」设置。"
            : "正式稿保存在本机文件夹，随时可自己写或让 AI 帮忙。"}
        </span>

        <span className="shelf-onboarding-bar-actions">
          <button
            type="button"
            className="onboarding-link-btn onboarding-link-muted"
            data-testid="onboarding-skip"
            disabled={busy}
            onClick={onSkip}
          >
            跳过引导
          </button>
        </span>
      </div>

      {guidance.hint !== null && (
        <p className="shelf-onboarding-hint" data-testid="onboarding-next-hint" role="status">
          {guidance.hint}
        </p>
      )}

      {notice && (
        <p className="onboarding-notice" role="status">
          {notice}
        </p>
      )}
    </section>
  );
}

export function OnboardingPanel({
  open,
  step,
  onStepChange,
  onClose,
  onFinish,
  finishLabel = "完成引导",
  onSkip,
  returnFocusTo,
  action,
  notice,
}: OnboardingPanelProps) {
  const panelRef = useRef<HTMLElement>(null);
  const closeButtonRef = useRef<HTMLButtonElement>(null);
  const wasOpenRef = useRef(false);
  const openedByRef = useRef<HTMLElement | null>(null);
  const shouldRestoreFocusRef = useRef(false);
  const returnFocusRef = useRef(returnFocusTo);
  returnFocusRef.current = returnFocusTo;

  function restoreTriggerFocus() {
    const trigger = openedByRef.current;
    const triggerAvailable =
      trigger !== null &&
      trigger.isConnected &&
      !trigger.closest("[hidden]") &&
      !(trigger instanceof HTMLButtonElement && trigger.disabled);
    (triggerAvailable ? trigger : returnFocusRef.current?.current)?.focus();
  }

  useEffect(() => {
    if (open && !wasOpenRef.current) {
      const active = document.activeElement;
      openedByRef.current =
        active instanceof HTMLElement && active !== document.body && !panelRef.current?.contains(active)
          ? active
          : null;
      shouldRestoreFocusRef.current = false;
      (panelRef.current ?? closeButtonRef.current)?.focus();
    } else if (!open && wasOpenRef.current) {
      if (shouldRestoreFocusRef.current) {
        shouldRestoreFocusRef.current = false;
        restoreTriggerFocus();
      }
      openedByRef.current = null;
    }
    wasOpenRef.current = open;
  }, [open]);

  useEffect(() => {
    return () => {
      if (wasOpenRef.current) {
        wasOpenRef.current = false;
        if (shouldRestoreFocusRef.current) {
          shouldRestoreFocusRef.current = false;
          restoreTriggerFocus();
        }
        openedByRef.current = null;
      }
    };
  }, []);

  useEffect(() => {
    if (!open) return;
    const onWindowKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.isComposing || event.defaultPrevented) return;
      if (document.querySelector("dialog[open], :popover-open")) return;
      const target = event.target;
      if (
        target instanceof Element &&
        target.closest('input, textarea, select, [contenteditable="true"], .cm-editor')
      ) {
        return;
      }
      event.preventDefault();
      shouldRestoreFocusRef.current = true;
      onClose();
    };
    const onWindowPointerDown = (event: PointerEvent) => {
      const target = event.target;
      if (!(target instanceof Element)) return;
      if (panelRef.current?.contains(target)) return;
      if (returnFocusRef.current?.current?.contains(target)) return;
      shouldRestoreFocusRef.current = false;
      onClose();
    };
    window.addEventListener("keydown", onWindowKeyDown);
    window.addEventListener("pointerdown", onWindowPointerDown, true);
    return () => {
      window.removeEventListener("keydown", onWindowKeyDown);
      window.removeEventListener("pointerdown", onWindowPointerDown, true);
    };
  }, [open, onClose]);

  if (!open) return null;

  const activeIndex = clampOnboardingStep(step);
  const currentStep = ONBOARDING_STEPS[activeIndex]!;

  function handleKeyDown(event: ReactKeyboardEvent<HTMLElement>) {
    const keyAction = resolveOnboardingPanelKeyAction(
      {
        key: event.key,
        isComposing: event.nativeEvent.isComposing,
        altKey: event.altKey,
        ctrlKey: event.ctrlKey,
        metaKey: event.metaKey,
      },
      activeIndex,
    );
    if (keyAction === null) return;
    event.preventDefault();
    if (keyAction.kind === "close") {
      event.stopPropagation();
      shouldRestoreFocusRef.current = true;
      onClose();
      return;
    }
    onStepChange(keyAction.step);
  }

  return (
    <section
      ref={panelRef}
      tabIndex={-1}
      className="onboarding-panel"
      role="region"
      aria-label="新手引导"
      data-testid="onboarding-panel"
      data-step={String(activeIndex)}
      onKeyDown={handleKeyDown}
    >
      <header className="onboarding-panel-head">
        <div className="onboarding-panel-heading">
          <strong>新手引导</strong>
          <span className="onboarding-panel-progress">
            {activeIndex + 1} / {ONBOARDING_STEPS.length}
          </span>
        </div>
        <button
          ref={closeButtonRef}
          type="button"
          className="btn btn-ghost onboarding-close-btn"
          data-testid="onboarding-close"
          aria-label="关闭新手引导"
          title="收起引导（Esc）"
          onClick={() => {
            shouldRestoreFocusRef.current = true;
            onClose();
          }}
        >
          <InkIcon name="close" size={14} />
        </button>
      </header>

      <nav className="onboarding-steps" aria-label="引导步骤">
        {ONBOARDING_STEPS.map((item) => (
          <button
            key={item.id}
            type="button"
            className="onboarding-step-tab"
            data-testid={`onboarding-step-${item.index}`}
            aria-current={item.index === activeIndex ? "step" : undefined}
            onClick={() => onStepChange(item.index)}
          >
            <span className="onboarding-step-num">0{item.index + 1}</span>
            <span>{item.label}</span>
          </button>
        ))}
      </nav>

      <div className="onboarding-body">
        <h2 className="onboarding-title">{currentStep.title}</h2>
        <p className="onboarding-summary">{currentStep.summary}</p>
        <ul className="onboarding-bullets">
          {currentStep.bullets.map((bullet) => (
            <li key={bullet}>{bullet}</li>
          ))}
        </ul>

        {action && (
          <div className="onboarding-action-row">
            <button
              type="button"
              className="btn onboarding-panel-action"
              data-testid={action.testId ?? "onboarding-panel-action"}
              disabled={action.disabled}
              onClick={() => {
                shouldRestoreFocusRef.current = false;
                action.onClick();
              }}
            >
              {action.label}
              <InkIcon name="right" size={13} />
            </button>
          </div>
        )}

        {notice && (
          <p className="onboarding-notice" role="status">
            {notice}
          </p>
        )}
      </div>

      <footer className="onboarding-footer">
        <button
          type="button"
          className="onboarding-link-btn onboarding-link-muted"
          data-testid="onboarding-panel-skip"
          onClick={() => {
            shouldRestoreFocusRef.current = true;
            onSkip();
          }}
        >
          跳过引导
        </button>

        <div className="onboarding-nav-group">
          <button
            type="button"
            className="btn btn-ghost onboarding-nav-btn"
            data-testid="onboarding-prev"
            disabled={activeIndex === 0}
            onClick={() => onStepChange(clampOnboardingStep(activeIndex - 1))}
          >
            <InkIcon name="back" size={13} />
            上一步
          </button>

          {activeIndex < 2 ? (
            <button
              type="button"
              className="btn btn-primary onboarding-nav-btn"
              data-testid="onboarding-next"
              onClick={() => onStepChange(clampOnboardingStep(activeIndex + 1))}
            >
              下一步
              <InkIcon name="right" size={13} />
            </button>
          ) : (
            <button
              type="button"
              className="btn btn-primary onboarding-nav-btn"
              data-testid="onboarding-finish"
              onClick={() => {
                shouldRestoreFocusRef.current = true;
                onFinish();
              }}
            >
              <InkIcon name="check" size={13} />
              {finishLabel}
            </button>
          )}
        </div>
      </footer>
    </section>
  );
}

export function BookOnboardingCue({ mode, actionLabel, onAction, onDismiss }: BookOnboardingCueProps) {
  const copy =
    mode === "empty"
      ? "点「新建第一章」自己写。AI 草稿要经你采用才进正式稿。"
      : "圈选一段用「伴写」，采用后进正式稿。手改后可写下一章。";
  const buttonText = actionLabel ?? (mode === "empty" ? "打开工作台" : "查看新手引导");

  return (
    <aside
      className="book-onboarding-cue"
      data-testid="book-onboarding-cue"
      data-mode={mode}
      aria-label="写作提示"
    >
      <span className="book-onboarding-cue-text" title={copy}>
        <InkIcon name={mode === "empty" ? "quill" : "select"} size={13} />
        <span className="book-onboarding-cue-copy">{copy}</span>
      </span>
      <span className="book-onboarding-cue-actions">
        {onAction && (
          <button
            type="button"
            className="book-onboarding-cue-action"
            data-testid="book-onboarding-action"
            onClick={onAction}
          >
            {buttonText}
          </button>
        )}
        <button
          type="button"
          className="book-onboarding-cue-dismiss"
          data-testid="book-onboarding-dismiss"
          onClick={onDismiss}
        >
          知道了
        </button>
      </span>
    </aside>
  );
}
