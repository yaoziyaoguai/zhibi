import type { StudioRun, WritingTarget } from "../shared/studio-contract.js";
import { InkIcon } from "./InkIcon.js";
import "./first-chapter-studio.css";

export type FirstChapterStudioStage =
  | "start"
  | "preview"
  | "running"
  | "discussion"
  | "ready-draft"
  | "reading"
  | "recovery"
  | "fallback";

export type FirstChapterStudioHighlight = "submit" | "preview" | "write-myself" | "profile" | null;
export type FirstChapterStudioTone = "accent" | "reference" | "warn";

export interface FirstChapterStudioStateInput {
  readonly isNew: boolean;
  readonly hasPending: boolean;
  readonly previewBlocked: boolean;
  readonly previewPanelOpen: boolean;
  readonly isStreaming: boolean;
  readonly hasTopic: boolean;
  readonly topicHasRuns: boolean;
  readonly view: "reading" | "discussion" | "stream";
  readonly entrance: "draft" | "discuss";
  readonly readingTrials?: boolean;
  readonly hasCandidate: boolean;
  readonly candidateTargetKind?: WritingTarget["kind"];
  readonly latestRunState?: StudioRun["state"];
  readonly hasConfiguredProfile: boolean;
  readonly hasSelectedProfile: boolean;
  readonly profilesCorrupt: boolean;
  readonly canWriteMyself: boolean;
}

export interface FirstChapterStudioStageView {
  readonly stage: FirstChapterStudioStage;
  readonly tone?: FirstChapterStudioTone;
  readonly icon: "quill" | "search" | "chat" | "edit" | "book" | "refresh";
  readonly badge: string;
  readonly message: string;
  readonly highlight: FirstChapterStudioHighlight;
  readonly showConfigure?: boolean;
  readonly showWriteMyself?: boolean;
}

export function resolveFirstChapterStudioStage(input: FirstChapterStudioStateInput): FirstChapterStudioStageView {
  if (input.isStreaming) {
    return {
      stage: "running", icon: "quill", badge: "生成中", highlight: null,
      message: "可以边写边读。想换个方向，随时可以点「停止」。",
    };
  }

  if (input.hasPending) {
    if (input.previewBlocked) {
      return {
        stage: "preview", tone: "warn", icon: "search", badge: "还没发送", highlight: null,
        message: "按取材清单里的提示修改指令或范围，再预览一次。",
      };
    }
    if (!input.hasSelectedProfile) {
      return {
        stage: "preview", icon: "search", badge: "核对取材", highlight: null,
        message: input.hasConfiguredProfile ? "收起预览，选好模型后再核对材料。" : "想发给 AI，先配置模型。也可以直接动笔。",
        showConfigure: !input.hasConfiguredProfile,
        showWriteMyself: input.canWriteMyself && !input.hasConfiguredProfile,
      };
    }
    return {
      stage: "preview", icon: "search", badge: "核对取材", highlight: null,
      message: input.previewPanelOpen
        ? "去掉不想交给 AI 的材料，再点「确认以上材料并发送」。"
        : "还没有发送。点「预览取材」再看一遍清单。",
    };
  }

  if (input.isNew && (!input.hasTopic || !input.topicHasRuns)) {
    if (input.hasConfiguredProfile && !input.hasSelectedProfile) {
      return {
        stage: "start", icon: "quill", badge: "起草", highlight: "profile",
        message: "先选一个可用模型，再直接发送。也可以先自己写。",
      };
    }
    if (input.hasConfiguredProfile) {
      return {
        stage: "start", icon: "quill", badge: "起草", highlight: "submit",
        message: input.entrance === "discuss"
          ? "想法已填入，直接点发送（⌘Enter）和 AI 聊走向，满意后再动笔。"
          : "想法已填入，直接点右下角发送（⌘Enter）即可生成首章初稿。",
      };
    }
    return {
      stage: "start", tone: input.profilesCorrupt ? "warn" : "accent", icon: "quill", badge: "起草",
      message: input.profilesCorrupt
        ? "模型设置需要检查。你可以先点「我自己写」。"
        : "点「我自己写」直接开始动笔；想让 AI 一起写，点右上角配置模型即可。",
      highlight: input.canWriteMyself ? "write-myself" : null,
    };
  }

  if (input.hasTopic && input.view === "reading" && input.hasCandidate) {
    return {
      stage: "reading", icon: "book", badge: "读初稿", highlight: null,
      message: input.candidateTargetKind === "chapter"
        ? "先读一遍，改到满意再采用。采用前不会改动正文。"
        : "先读一遍，改到满意再点「采用为新章」。",
    };
  }

  if (input.hasTopic && (input.view === "stream" || input.latestRunState === "failed" || input.latestRunState === "cancelled")) {
    return {
      stage: "recovery", tone: "warn", icon: "refresh", highlight: null,
      badge: input.latestRunState === "cancelled" ? "已停止" : "未完成",
      message: input.hasCandidate ? "这次没有改动正文。可以重试，也可以点「回到所读候选」。"
        : input.canWriteMyself ? "这次没有写入正文。可以重试，也可以自己接着写。" : "这次没有写入正文。调整指令后可以重试。",
      showWriteMyself: !input.hasCandidate && input.canWriteMyself,
    };
  }

  if (input.hasTopic && input.readingTrials) {
    return {
      stage: "discussion", tone: "reference", icon: "book", badge: "选写法", highlight: null,
      message: "读一读两段试写。选中喜欢的写法，再点「按所选写法起草」。",
    };
  }

  if (input.hasTopic && input.view === "discussion") {
    return {
      stage: "discussion", tone: "reference", icon: "chat", badge: "选方向", highlight: null,
      message: "挑一个喜欢的方向，切到「写成整章」试试。",
    };
  }

  if (input.hasTopic && input.view === "reading" && input.latestRunState === "completed") {
    return {
      stage: "ready-draft", icon: "edit", badge: "起草", highlight: "preview",
      message: "补充你对这一章的要求，再点「预览取材」。",
    };
  }

  return {
    stage: "fallback", icon: "quill", badge: "起草", highlight: null,
    message: "AI 写出的初稿可以反复修改。你点采用后，它才会成为正文。",
  };
}

export interface FirstChapterStudioProps {
  readonly view: FirstChapterStudioStageView;
  readonly busy?: boolean;
  readonly onConfigure?: () => void;
  readonly onWriteMyself?: () => void;
  readonly onExit?: () => void;
}

export function FirstChapterStudio({ view, busy = false, onConfigure, onWriteMyself, onExit }: FirstChapterStudioProps) {
  return (
    <aside
      className="first-studio"
      data-testid="first-studio"
      data-stage={view.stage}
      data-tone={view.tone ?? "accent"}
      aria-label="写出第一章"
    >
      <div className="first-studio-main">
        <span className="first-studio-badge">
          {view.stage === "running" ? (
            <span className="first-studio-pulse" aria-hidden="true" />
          ) : (
            <InkIcon name={view.icon} size={13} />
          )}
          <span>3 / 4 · {view.badge}</span>
        </span>
        <p className="first-studio-message" role="status">
          {view.message}
        </p>
      </div>
      <div className="first-studio-actions">
        {view.showConfigure && onConfigure !== undefined && (
          <button
            type="button"
            className="first-studio-action"
            data-testid="first-studio-configure"
            disabled={busy}
            onClick={onConfigure}
          >
            <InkIcon name="tune" size={13} />
            模型档案
          </button>
        )}
        {view.showWriteMyself && onWriteMyself !== undefined && (
          <button
            type="button"
            className="first-studio-action"
            data-testid="first-studio-write-myself"
            disabled={busy}
            onClick={onWriteMyself}
          >
            <InkIcon name="quill" size={13} />
            我自己写
          </button>
        )}
        <button
          type="button"
          className="first-studio-exit"
          data-testid="first-studio-exit"
          title="退出引导，保留想法和草稿"
          onClick={() => onExit?.()}
        >
          退出引导
        </button>
      </div>
    </aside>
  );
}
