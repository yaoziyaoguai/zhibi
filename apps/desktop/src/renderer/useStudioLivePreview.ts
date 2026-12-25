import { useCallback, useEffect, useRef, useState } from "react";
import type { PreviewSnapshot } from "./studio-preview-state.js";

export interface LivePreviewState {
  readonly summary: PreviewSnapshot | null;
  readonly loading: boolean;
}

export interface LivePreviewScheduler {
  schedule(fingerprint: string, runPreview: () => Promise<PreviewSnapshot | null>): void;
  pauseForComposing(): void;
  pauseForPanel(): void;
  disable(): void;
  applyManual(snapshot: PreviewSnapshot, completedFingerprint?: string): void;
  clear(): void;
  dispose(): void;
  getState(): LivePreviewState;
}

/**
 * 与 React 解耦的本地 preview 去抖调度器：
 * - 单调递增序号严格抛弃晚到的过时响应；
 * - 组字期与面板核对期静默暂停，不抢焦点、不覆盖手动移除项；
 * - 便于在无浏览器环境下用 fake timers 做确定性回归测试。
 */
export function createLivePreviewScheduler(options: {
  readonly debounceMs?: number;
  readonly onStateChange: (state: LivePreviewState) => void;
}): LivePreviewScheduler {
  const debounceMs = options.debounceMs ?? 220;
  let state: LivePreviewState = { summary: null, loading: false };
  let seq = 0;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let completedFingerprint: string | null = null;
  let disposed = false;

  function emit(next: LivePreviewState) {
    if (disposed) return;
    if (state.summary === next.summary && state.loading === next.loading) return;
    state = next;
    options.onStateChange(next);
  }

  function clearTimer() {
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
  }

  return {
    schedule(fingerprint, runPreview) {
      if (disposed) return;
      if (completedFingerprint === fingerprint) {
        // 回到已完成指纹时仍须取消待触发定时、作废在途请求并退出加载态，避免晚到响应覆盖当前摘要。
        clearTimer();
        seq += 1;
        emit({ ...state, loading: false });
        return;
      }
      clearTimer();
      const ticket = ++seq;
      timer = setTimeout(() => {
        timer = null;
        if (disposed || ticket !== seq) return;
        emit({ ...state, loading: true });
        void runPreview()
          .then((snapshot) => {
            if (disposed || ticket !== seq) return;
            completedFingerprint = fingerprint;
            emit({ summary: snapshot, loading: false });
          })
          .catch(() => {
            // 后台预览失败不打断输入；用户显式预览或发送时再走真实错误提示。
            if (disposed || ticket !== seq) return;
            completedFingerprint = null;
            emit({ summary: null, loading: false });
          });
      }, debounceMs);
    },

    pauseForComposing() {
      // 取消待触发定时并作废在途请求，输入法组字期间绝不刷新摘要。
      clearTimer();
      seq += 1;
      emit({ ...state, loading: false });
    },

    pauseForPanel() {
      clearTimer();
      seq += 1;
      emit({ ...state, loading: false });
    },

    disable() {
      clearTimer();
      seq += 1;
      emit({ ...state, loading: false });
    },

    applyManual(snapshot, fingerprint) {
      clearTimer();
      seq += 1;
      completedFingerprint = fingerprint ?? null;
      emit({ summary: snapshot, loading: false });
    },

    clear() {
      clearTimer();
      seq += 1;
      completedFingerprint = null;
      emit({ summary: null, loading: false });
    },

    dispose() {
      disposed = true;
      clearTimer();
      seq += 1;
    },

    getState() {
      return state;
    },
  };
}

export interface UseStudioLivePreviewOptions {
  /** 仅当工作台可见且指令区处于可输入态时启用 */
  readonly enabled: boolean;
  /** 正文或指令框处于输入法组字期时完全暂停，绝不干扰 IME */
  readonly composing: boolean;
  /** 用户正在预览抽屉内手动核对/剔除时暂停后台覆盖 */
  readonly pausedByPanel: boolean;
  /** 作用域键：目标/主题/模式变化时立即清空旧摘要 */
  readonly scopeKey: string;
  /** 完整输入指纹：变化后经去抖重新执行只读本地 preview */
  readonly fingerprint: string;
  /** 去抖时长（毫秒），默认 220ms */
  readonly debounceMs?: number;
  /** 实际执行的只读本地 preview；绝不触发 flush、联网或创建主题 */
  readonly runPreview: () => Promise<PreviewSnapshot | null>;
}

export interface StudioLivePreviewController {
  readonly summary: PreviewSnapshot | null;
  readonly loading: boolean;
  /** 将用户显式预览或剔除/选起点后的快照同步回摘要，并作废在途旧请求 */
  readonly applyManualSnapshot: (snapshot: PreviewSnapshot, fingerprint?: string) => void;
  /** 立即作废当前摘要与在途请求（如档案失效或正式稿快照过期） */
  readonly clearSummary: () => void;
}

export function useStudioLivePreview(options: UseStudioLivePreviewOptions): StudioLivePreviewController {
  const { enabled, composing, pausedByPanel, scopeKey, fingerprint, debounceMs = 220, runPreview } = options;
  const [state, setState] = useState<LivePreviewState>({ summary: null, loading: false });

  const runPreviewRef = useRef(runPreview);
  runPreviewRef.current = runPreview;
  const schedulerRef = useRef<LivePreviewScheduler | null>(null);
  const ensureScheduler = useCallback((): LivePreviewScheduler => {
    if (schedulerRef.current === null) {
      schedulerRef.current = createLivePreviewScheduler({
        debounceMs,
        onStateChange: setState,
      });
    }
    return schedulerRef.current;
  }, [debounceMs]);
  const prevScopeKeyRef = useRef(scopeKey);

  const clearSummary = useCallback(() => {
    schedulerRef.current?.clear();
  }, []);

  const applyManualSnapshot = useCallback(
    (snapshot: PreviewSnapshot, completedFingerprint?: string) => {
      ensureScheduler().applyManual(snapshot, completedFingerprint);
    },
    [ensureScheduler],
  );

  // 目标、主题、模式或目录维护变更时，立即丢弃旧摘要，防止跨目标误用。
  useEffect(() => {
    if (prevScopeKeyRef.current === scopeKey) return;
    prevScopeKeyRef.current = scopeKey;
    schedulerRef.current?.clear();
  }, [scopeKey]);

  useEffect(() => {
    const scheduler = ensureScheduler();
    if (!enabled) {
      scheduler.disable();
      return;
    }
    if (composing) {
      scheduler.pauseForComposing();
      return;
    }
    if (pausedByPanel) {
      scheduler.pauseForPanel();
      return;
    }
    scheduler.schedule(fingerprint, () => runPreviewRef.current());
  }, [enabled, composing, pausedByPanel, fingerprint, ensureScheduler]);

  useEffect(() => {
    ensureScheduler();
    return () => {
      schedulerRef.current?.dispose();
      schedulerRef.current = null;
    };
  }, [ensureScheduler]);

  return { summary: state.summary, loading: state.loading, applyManualSnapshot, clearSummary };
}
