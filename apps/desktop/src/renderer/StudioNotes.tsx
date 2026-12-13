import { useLayoutEffect, useRef, useState } from "react";
import {
  sameCandidate, sameChapter, sameRefs, targetLabel, type DecisionDestination, type DecisionRef, type StudioCandidate,
  type BriefRevision, type ChapterBrief, type DirectionOption, type PlotChapter, type ReviewMode, type StudioMaterial, type StudioMessage, type StudioOpinion,
  type StudioTopic,
} from "../shared/studio-contract.js";
import { candidateLabel } from "./StudioManuscript.js";
import { StudioExpertise } from "./StudioLenses.js";
import { VoicePair } from "./StudioBrief.js";
import { StudioMatrix } from "./StudioMatrix.js";

export type StudioSource = NonNullable<StudioMaterial["source"]>;

export const reviewLabels: Record<ReviewMode, string> = { blind: "盲读", continuity: "连续性审校", facts: "事实提议" };
const assessments: Record<NonNullable<StudioOpinion["assessment"]>, string> = {
  conflict: "规则冲突", mystery: "叙事留谜", deception: "人物声称或误导", uncertain: "证据不足",
};

export function MaterialList({ materials, omitted, onOmit, onSource, pickup, onPickup }: {
  readonly materials: readonly StudioMaterial[];
  readonly omitted: readonly string[];
  readonly onOmit?: (key: string) => void;
  readonly pickup?: string;
  readonly onPickup?: (key?: string) => void;
  readonly onSource: (source: StudioSource) => void;
}) {
  return <div className="zstudio-materials">
    {materials.map((material) => <article className="zstudio-material" key={material.key}
      data-testid="studio-material" data-material-key={material.key} data-omitted={omitted.includes(material.key)}>
      <div className="zstudio-inline zstudio-spread">
        <strong>{material.label}</strong>
        <div className="zstudio-inline">
          {onPickup && material.handoff === "tail" && !omitted.includes(material.key) &&
            <button type="button" className="zstudio-link" data-testid="studio-pickup" aria-pressed={pickup === material.key}
              onClick={() => onPickup(pickup === material.key ? undefined : material.key)}>
              {pickup === material.key ? "已选起点 · 取消" : "从这句接"}</button>}
          {material.source !== null && <button className="zstudio-link" type="button" data-testid="studio-open-source" onClick={() => {
            if (material.source !== null) onSource(material.source);
          }}>打开原句</button>}
          {onOmit !== undefined && material.removable && <button className="zstudio-link" type="button" data-testid="studio-toggle-material"
            onClick={() => onOmit(material.key)}>{omitted.includes(material.key) ? "恢复" : "不带入"}</button>}
        </div>
      </div>
      <blockquote>{material.text}</blockquote>
    </article>)}
  </div>;
}

export function handoffQuotes(materials: readonly StudioMaterial[]) {
  return materials.filter((item) => item.handoff === "tail").sort((a, b) => b.sourceOffset! - a.sourceOffset!);
}

export function Handoff({ materials, openThreads, ...actions }: Parameters<typeof MaterialList>[0] & {
  openThreads?: readonly string[];
}) {
  const tail = handoffQuotes(materials);
  const facts = materials.filter((item) => item.handoff === "fact");
  const other = materials.filter((item) => !item.handoff);
  return <>
    {tail.length > 0 ? <>
      <h3>上章最后的变化 · 从章尾回看</h3>
      <MaterialList materials={tail} {...actions} />
    </> : <p>暂无可用章尾原句。可以直接说接下来要写什么。</p>}
    {facts.length > 0 && <><h3>已确认的事实</h3><MaterialList materials={facts} {...actions} /></>}
    {openThreads && <details><summary>仍待铺垫 · 仅本机</summary>
      {openThreads.map((note, index) => <p key={index}>{note}</p>)}
    </details>}
    {other.length > 0 && <><h3>叙述要求与其他参考</h3><MaterialList materials={other} {...actions} /></>}
  </>;
}

export interface DirectionDraft { readonly message: StudioMessage; readonly option: DirectionOption; readonly scenes: readonly string[]; readonly plot?: PlotChapter }

export function StudioDiscussion({ onPick, brief, topic, reference, busy, onReference, onDirection, onWrite, onWriteSample,
  target, destination, decisions, onRead }: {
  readonly target: string;
  readonly destination: DecisionDestination | null;
  readonly decisions: readonly DecisionRef[];
  readonly onRead: (item: StudioCandidate) => void;
  readonly brief?: BriefRevision;
  readonly onPick: (value: ChapterBrief) => void;
  readonly topic: StudioTopic;
  readonly reference: string | undefined;
  readonly busy: boolean;
  readonly onReference: (message: StudioMessage) => void;
  readonly onDirection: (draft: DirectionDraft) => Promise<boolean>;
  readonly onWrite: () => void;
  readonly onWriteSample: () => void;
}) {
  const [direction, setDirection] = useState<DirectionDraft | null>(null);
  const thread = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const node = thread.current;
    if (node === null) return;
    // 成稿和接续也会留下作者指令，回读试写时应落在所引用的两段文字上。
    const trial = topic.messages.find((item) => item.id === reference && item.samples);
    const message = trial ?? topic.messages.at(-1);
    const article = trial ? node.querySelector(`[data-message-id="${CSS.escape(trial.id)}"]`) : node.lastElementChild;
    if (article !== null && (message?.samples || message?.expertise || message?.outline)) {
      const directions = article.querySelector(".zstudio-directions");
      const first = directions === null ? article : directions;
      node.scrollTop += first.getBoundingClientRect().top - node.getBoundingClientRect().top - 12;
    } else node.scrollTop = node.scrollHeight;
  }, [topic.messages.length, reference]);

  function reorder(from: number, to: number) {
    if (direction === null) return;
    const scenes = [...direction.scenes];
    const [scene] = scenes.splice(from, 1);
    if (scene === undefined) throw new Error("场景位置已变化。");
    scenes.splice(to, 0, scene);
    setDirection({ ...direction, scenes });
  }

  function trialPair(message: StudioMessage) {
    const trial = topic.runs.find((run) => run.task.id === message.replyTo && run.task.audition);
    const current = trial && sameChapter(message.target, destination) && sameRefs(trial.task.decisions, decisions);
    // 选择过样段不等于用它写过章。只链接确实带着该版样段生成的稿件。
    const history = current ? undefined : topic.runs.flatMap(({ task, result, materials }) => {
      if (task.intent !== "draft" || !result || !task.briefVersion) return [];
      const sample = topic.briefs?.[task.briefVersion - 1]?.sample;
      if (sample?.messageId !== message.id || !materials.some((m) => m.key.startsWith(`sample:${message.id}|`))) return [];
      const item = topic.candidates.find((candidate) => sameCandidate(candidate.ref, result));
      if (!item) return [];
      const label = `稿版 ${candidateLabel(result, topic.candidates)}《${item.title}》`;
      return [{ index: sample.index, label, read: () => onRead(item) }];
    });
    return <VoicePair key={current ? "active" : "history"} message={message} brief={brief} busy={busy}
      history={history} onPick={onPick} onWrite={onWriteSample} />;
  }

  return <div className="zstudio-thread" data-testid="studio-discussion" ref={thread}>
    {topic.messages.map((message) => <article key={message.id} className="zstudio-message" data-role={message.role} data-message-id={message.id}>
      <header className="zstudio-inline zstudio-spread">
        <span className="zstudio-kicker">{message.role === "author" ? "你的想法" : "讨论回信"}</span>
        {message.role === "assistant" && <button className="zstudio-link" type="button" aria-pressed={reference === message.id}
          data-testid="studio-reference-message" onClick={() => onReference(message)}>{reference === message.id ? "已选为回复对象" : "回复这条"}</button>}
      </header>
      {message.text !== "" && <p>{message.text}</p>}
      {message.samples && trialPair(message)}
      {message.expertise !== undefined && <StudioExpertise notes={message.expertise} />}
      {message.outline !== undefined ? <StudioMatrix message={message} topic={topic} busy={busy} onUse={onDirection} target={target} /> :
        message.options.length > 0 && <div className="zstudio-directions">
        {message.options.map((option, index) => {
          const focused = direction?.message.id === message.id && direction.option.id === option.id;
          const decision = topic.decisions.find((item) => item.messageId === message.id && item.option.id === option.id &&
            topic.selectedDecisions.some((ref) => ref.topicId === item.ref.topicId && ref.id === item.ref.id && ref.version === item.ref.version));
          return <section key={option.id} className="zstudio-direction" data-active={focused || decision !== undefined}>
            <header className="zstudio-inline zstudio-spread">
              <h3><span>{String(index + 1).padStart(2, "0")}</span>{option.title}</h3>
              <button className="btn btn-ghost" type="button" data-testid="studio-direction" data-option-id={option.id}
                aria-expanded={focused} disabled={busy} onClick={() => setDirection(focused ? null : { message, option, scenes: decision === undefined ? option.scenes : decision.option.scenes })}>
                {focused ? "收起安排" : decision === undefined ? "选择此方向" : "调整安排"}
              </button>
            </header>
            {option.consequence !== "" && <p>{option.consequence}</p>}
            {option.clue !== undefined && <p className="zstudio-option-clue" data-testid="studio-clue"><strong>可见线索</strong>{option.clue}</p>}
            {!focused && (message.expertise !== undefined || option.clue !== undefined || option.secret !== undefined) && option.scenes.length > 0 &&
              <ol className="zstudio-option-scenes" data-testid="studio-option-scenes" aria-label="场景安排">{(decision === undefined ? option.scenes : decision.option.scenes).map((scene, i) => <li key={i}>{scene}</li>)}</ol>}
            {option.secret !== undefined && <details className="zstudio-secret" data-testid="studio-secret">
              <summary data-testid="studio-secret-toggle">真相 · 仅本机创作计划</summary><p>{option.secret}</p>
            </details>}
            {decision !== undefined && !focused && <div className="zstudio-inline"><span className="zstudio-muted">已选 · {targetLabel(decision.target)}</span>
              <button className="zstudio-link" type="button" data-testid="studio-write-direction" onClick={onWrite}>按这个方向写</button></div>}
            {focused && direction !== null && <div className="zstudio-scene-editor">
              {direction.scenes.length > 0 && <ol aria-label="场景次序" data-testid="studio-scenes">
                {direction.scenes.map((scene, sceneIndex) => <li key={sceneIndex}>
                  <input aria-label={`场景 ${sceneIndex + 1}`} value={scene} maxLength={2_000} onChange={(event) => {
                    const text = event.target.value;
                    setDirection({ ...direction, scenes: direction.scenes.map((value, i) => i === sceneIndex ? text : value) });
                  }} />
                  <button className="btn btn-ghost" type="button" data-testid="studio-scene-up" aria-label={`上移场景 ${sceneIndex + 1}`}
                    disabled={sceneIndex === 0} onClick={() => reorder(sceneIndex, sceneIndex - 1)}>↑</button>
                  <button className="btn btn-ghost" type="button" data-testid="studio-scene-down" aria-label={`下移场景 ${sceneIndex + 1}`}
                    disabled={sceneIndex === direction.scenes.length - 1} onClick={() => reorder(sceneIndex, sceneIndex + 1)}>↓</button>
                </li>)}
              </ol>}
              <button className="btn" type="button" data-testid="studio-confirm-direction" disabled={busy || direction.scenes.some((scene) => scene.trim() === "")}
                onClick={() => void onDirection(direction).then((ok) => { if (ok) setDirection(null); })}>确认方向</button>
            </div>}
          </section>;
        })}
      </div>}
    </article>)}
    {topic.messages.length === 0 && <p className="zstudio-muted">这份主题还没有讨论。可以从下面问起。</p>}
  </div>;
}

export function StudioOpinions({ topic, busy, onLocate, onRevise, onRecord, onSource }: {
  readonly topic: StudioTopic;
  readonly busy: boolean;
  readonly onLocate: (opinion: StudioOpinion) => void;
  readonly onRevise: (opinion: StudioOpinion) => void;
  readonly onRecord: (opinion: StudioOpinion) => void;
  readonly onSource: (source: StudioSource) => void;
}) {
  const reviews = topic.runs.filter((run) => run.task.intent === "review" && run.state === "completed");
  return <div className="zstudio-opinions">
    {[...reviews].reverse().map((run) => {
      const mode = run.task.reviewMode;
      const result = topic.opinions.filter((opinion) => run.opinionIds.includes(opinion.id));
      const ref = run.task.candidate;
      return <section key={run.id}>
        <header className="zstudio-inline zstudio-spread"><h3>{mode === undefined ? "审稿" : reviewLabels[mode]}</h3>
          <span className="zstudio-muted">{ref === undefined ? targetLabel(run.task.target) : `稿版 ${candidateLabel(ref, topic.candidates)}`}</span></header>
        {result.length === 0 && <p className="zstudio-muted" data-testid="studio-review-empty">这次没有给出意见。</p>}
        {result.map((opinion) => <article key={opinion.id} className="zstudio-opinion" data-testid="studio-opinion" data-opinion-id={opinion.id}>
          {opinion.assessment !== undefined && <span className="zstudio-assessment" data-testid="studio-assessment" data-assessment={opinion.assessment}>{assessments[opinion.assessment]}</span>}
          <p>{opinion.text}</p>
          <blockquote>{opinion.span.quote}</blockquote>
          {opinion.evidence !== null && <MaterialList materials={[opinion.evidence]} omitted={[]} onSource={onSource} />}
          <div className="zstudio-inline">
            <button className="zstudio-link" type="button" data-testid="studio-opinion-jump" onClick={() => onLocate(opinion)}>定位所指原句</button>
            {opinion.kind === "facts" ? <button className="btn" type="button" data-testid="studio-fact-from-opinion" disabled={busy}
              onClick={() => onRecord(opinion)}>核对这条事实</button> : <button className="btn" type="button" data-testid="studio-opinion-revise" disabled={busy}
              onClick={() => onRevise(opinion)}>按这条返修</button>}
          </div>
        </article>)}
      </section>;
    })}
    {reviews.length === 0 && <p className="zstudio-muted">暂无已完成的审稿。</p>}
  </div>;
}
