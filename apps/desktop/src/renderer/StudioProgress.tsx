import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { StudioRun, StudioTaskInput } from "../shared/studio-contract.js";
import { InkIcon } from "./InkIcon.js";
import type { StudioSource } from "./StudioNotes.js";

export interface LiveRun {
  readonly topicId: string;
  readonly runId: string;
  readonly task: StudioTaskInput;
  readonly phase: StudioRun["phase"];
  readonly preview: string;
  readonly stopping: boolean;
  readonly startedAt: number;
  readonly lookups: number;
  readonly draftOption?: number;
  readonly handoff?: StudioSource | null;
  readonly usage?: StudioRun["usage"];
  readonly thinking?: boolean;
}

export function hasKnownUsage(usage: StudioRun["usage"] | undefined): usage is NonNullable<StudioRun["usage"]> {
  return usage !== null && usage !== undefined;
}

export function formatUsageBrief(usage: StudioRun["usage"] | undefined): string {
  if (!hasKnownUsage(usage)) return "用量未知";
  return `共 ${usage.totalTokens} tokens`;
}

export function formatUsageDetail(usage: StudioRun["usage"] | undefined): string {
  if (!hasKnownUsage(usage)) return "用量未知";
  return `输入 ${usage.inputTokens} · 输出 ${usage.outputTokens} tokens`;
}

function phaseLabel(run: LiveRun) {
  if (run.stopping) return "正在停止";
  if (run.phase === "grounding") return "核对取材";
  if (run.phase === "tool") return "查找前文";
  if (run.phase === "finished") return "整理结果";
  if (run.thinking === true && run.preview === "") return "模型正在思考构思…";
  return run.preview ? "正在写作" : run.lookups > 0 ? "已查前文，等待回复" : "等待模型回复";
}

export function RunProgress({ run }: { run: LiveRun }) {
  const [seconds, setSeconds] = useState(0);
  useEffect(() => {
    const tick = () => setSeconds(Math.max(0, Math.floor((Date.now() - run.startedAt) / 1000)));
    tick();
    const timer = window.setInterval(tick, 1000);
    return () => window.clearInterval(timer);
  }, [run.startedAt]);
  return <span className="zstudio-progress">
    <span role="status">{phaseLabel(run)}{run.lookups > 0 && !run.stopping && ` · 已查 ${run.lookups} 轮`}</span>
    <span role="timer" data-testid="studio-elapsed">{Math.floor(seconds / 60)}:{String(seconds % 60).padStart(2, "0")}</span>
    {hasKnownUsage(run.usage) && <span className="zstudio-meter">已结束轮次 {run.usage.totalTokens} tokens</span>}
  </span>;
}

export function StreamReader({ run, profile, onSource, onRead }: {
  run: LiveRun; profile: string | undefined; onSource: (source: StudioSource) => void; onRead?: () => void;
}) {
  const sheet = useRef<HTMLDivElement>(null);
  const [follow, setFollow] = useState(true);
  const waiting = !run.preview;
  const handoff = run.handoff;
  useLayoutEffect(() => {
    const node = sheet.current;
    if (follow && node !== null) node.scrollTop = node.scrollHeight;
  }, [run.preview, follow]);
  return <section className="zstudio-stream" data-testid="studio-stream" aria-label="生成中的内容">
    {waiting ? <div className="zstudio-wait">
      <div className="zstudio-wait-mark"><InkIcon name={run.phase === "tool" ? "search" : "edit"} size={23} /></div>
      <h2>{!run.stopping && run.thinking === true && run.preview === "" ? "模型正在思考构思…" : run.draftOption ? `正按第 ${run.draftOption} 个方向起草` : run.task.allowDraft ? "等待模型核对走向" :
        run.task.audition ? "试写同一场面" : run.task.intent === "draft" ? "等待章稿" :
        run.task.intent === "revise" ? "等待改稿" : run.task.intent === "review" ? "等待审稿意见" : "等待讨论回信"}</h2>
      {handoff && <div className="zstudio-wait-source" data-testid="studio-wait-source">
        <div className="zstudio-inline">
          <span className="zstudio-kicker">{run.task.pickup ? "选定的起点" : "本次带入的章尾原句"}</span>
          <button className="zstudio-link" type="button" data-testid="studio-wait-locate" onClick={() => onSource(handoff)}>
            回看原句 <InkIcon name="back" size={14} />
          </button>
        </div>
        <blockquote>{handoff.quote}</blockquote>
      </div>}
      {(!handoff || run.task.instruction.trim() !== "继续") && <blockquote>{run.task.instruction}</blockquote>}
      <div>{profile && <strong>{profile} · </strong>}完成后可在本书的主题记录里查看。</div>
      {onRead && <button type="button" className="btn btn-ghost" data-testid="studio-wait-read" onClick={onRead}>
        <InkIcon name="book" />先读书稿，继续生成</button>}
    </div> : <>
      <div className="zstudio-kicker">生成中 · 完整返回后可核对</div>
      <div ref={sheet} className="zstudio-deltas" tabIndex={0} aria-label="当前稿件预览"
        onScroll={({ currentTarget: node }) => setFollow(node.scrollHeight - node.scrollTop - node.clientHeight < 24)}>
        <p>{run.preview}</p>
      </div>
      {!follow && <button type="button" className="btn zstudio-latest" data-testid="studio-follow"
        onClick={() => setFollow(true)}><InkIcon name="down" />跟随新段落</button>}
    </>}
  </section>;
}
