import { useLayoutEffect, useRef, useState } from "react";
import {
  sameCandidate, sameChapter, sameRefs, targetLabel, type DecisionDestination, type DecisionRef, type StudioCandidate,
  type BriefRevision, type ChapterBrief, type DirectionOption, type PlotChapter, type ReviewMode, type StudioDecision, type StudioMaterial, type StudioMessage, type StudioOpinion,
  type BlindGuessAlert, type ReaderPersona, type StudioTopic,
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
const personaLabels: Record<ReaderPersona, string> = {
  retention: "追更体感", deduction: "推理预期", character: "人物逻辑",
};
const predictionLabels: Record<BlindGuessAlert["level"], string> = {
  leak_risk: "疑似过早漏底", fair_clue: "线索可回看", safe: "未命中已登记底牌",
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

export interface HandoffPartition {
  readonly lead: StudioMaterial | null;
  readonly explicitPickup: boolean;
  readonly earlier: readonly StudioMaterial[];
}

export function partitionHandoffTail(tail: readonly StudioMaterial[], omitted: readonly string[], pickup?: string): HandoffPartition {
  const omittedSet = new Set(omitted);
  const picked = pickup === undefined ? undefined : tail.find((item) => item.key === pickup && !omittedSet.has(item.key));
  const lead = picked ?? tail.find((item) => !omittedSet.has(item.key)) ?? null;
  const earlier = lead === null ? tail : tail.filter((item) => item.key !== lead.key);
  return { lead, explicitPickup: picked !== undefined, earlier };
}

export function Handoff({ materials, openThreads, ...actions }: Parameters<typeof MaterialList>[0] & {
  openThreads?: readonly string[];
}) {
  const tail = handoffQuotes(materials);
  const { lead, explicitPickup, earlier } = partitionHandoffTail(tail, actions.omitted, actions.pickup);
  const facts = materials.filter((item) => item.handoff === "fact");
  const other = materials.filter((item) => !item.handoff);
  return <>
    {tail.length > 0 ? <>
      {lead !== null ? <section className="zstudio-handoff-lead" data-testid="studio-handoff-lead" data-explicit={explicitPickup}>
        <div className="zstudio-inline zstudio-spread">
          <h3>{explicitPickup ? "已选定从这句之后接续" : "最新带入的原句"}</h3>
          <span className="zstudio-kicker">{explicitPickup ? "指定起点" : "章尾参考"}</span>
        </div>
        <MaterialList materials={[lead]} {...actions} />
      </section> : <p className="zstudio-muted">章尾原句已全部取消带入，可在下方恢复或直接写下接下来要发生的事。</p>}
      {earlier.length > 0 && <details open className="zstudio-handoff-earlier">
        <summary>其他前文参考（{earlier.length} 句）</summary>
        <MaterialList materials={earlier} {...actions} />
      </details>}
    </> : <p>暂无可用章尾原句。可以直接说接下来要写什么。</p>}
    {facts.length > 0 && <><h3>已确认的事实</h3><MaterialList materials={facts} {...actions} /></>}
    {openThreads && <details><summary>仍待铺垫 · 仅留本机</summary>
      {openThreads.map((note, index) => <p key={index}>{note}</p>)}
    </details>}
    {other.length > 0 && <><h3>叙述要求与其他参考</h3><MaterialList materials={other} {...actions} /></>}
  </>;
}

export interface DirectionDraft { readonly message: StudioMessage; readonly option: DirectionOption; readonly scenes: readonly string[]; readonly plot?: PlotChapter }

export interface DirectionCardState {
  readonly selected: boolean;
  readonly editing: boolean;
  readonly active: boolean;
  readonly badge: { readonly kind: "selected" | "editing"; readonly label: string } | null;
}

export function directionCardState(selected: boolean, editing: boolean): DirectionCardState {
  if (selected) {
    return { selected: true, editing, active: true, badge: { kind: "selected", label: "已选用" } };
  }
  if (editing) {
    return { selected: false, editing: true, active: false, badge: { kind: "editing", label: "编辑中 · 未切换决定" } };
  }
  return { selected: false, editing: false, active: false, badge: null };
}

function sameDecisionRef(a: DecisionRef, b: DecisionRef): boolean {
  return a.topicId === b.topicId && sameCandidate(a, b);
}

export interface DirectionDecisionMatch {
  readonly currentDecision: StudioDecision | undefined;
  readonly otherDecision: StudioDecision | undefined;
}

export interface DirectionCardPresentation {
  readonly card: DirectionCardState;
  readonly scenes: readonly string[];
  readonly actionLabel: "收起安排" | "调整安排" | "选择此方向";
  readonly canWrite: boolean;
  readonly targetNotice: string | null;
}

/** 按当前目标生效的 decisions 区分本目标已选与同主题他章已选，避免切章后旧决定冒充当前选用。 */
export function resolveDirectionDecision(
  topic: Pick<StudioTopic, "decisions" | "selectedDecisions">,
  message: Pick<StudioMessage, "id">,
  option: Pick<DirectionOption, "id">,
  activeDecisions: readonly DecisionRef[],
): DirectionDecisionMatch {
  const matchesOption = (item: StudioDecision) => item.messageId === message.id && item.option.id === option.id;
  const inActive = (ref: DecisionRef) => activeDecisions.some((active) => sameDecisionRef(active, ref));
  const inTopicSelected = (ref: DecisionRef) => topic.selectedDecisions.some((selected) => sameDecisionRef(selected, ref));

  const currentDecision = topic.decisions.findLast((item) => matchesOption(item) && inActive(item.ref));
  const otherDecision = topic.decisions.findLast((item) => matchesOption(item) && !inActive(item.ref) && inTopicSelected(item.ref));
  return { currentDecision, otherDecision };
}

export function directionCardPresentation(
  match: DirectionDecisionMatch,
  option: Pick<DirectionOption, "scenes">,
  editing: boolean,
): DirectionCardPresentation {
  const hasCurrent = match.currentDecision !== undefined;
  const card = directionCardState(hasCurrent, editing);
  const scenes = hasCurrent ? match.currentDecision.option.scenes : option.scenes;
  const actionLabel = editing ? "收起安排" : hasCurrent ? "调整安排" : "选择此方向";
  const canWrite = hasCurrent && !editing;
  const targetNotice = editing
    ? null
    : hasCurrent
      ? `已选 · ${targetLabel(match.currentDecision.target)}`
      : match.otherDecision !== undefined
        ? `已用于其他目标 · ${targetLabel(match.otherDecision.target)}`
        : null;
  return { card, scenes, actionLabel, canWrite, targetNotice };
}

export type DiscussionScrollTarget =
  | { readonly kind: "matrix"; readonly messageId: string }
  | { readonly kind: "message"; readonly messageId: string; readonly preferDirections: boolean }
  | { readonly kind: "bottom" };

export function latestMatrixMessage(messages: readonly StudioMessage[]): StudioMessage | undefined {
  return messages.findLast((item) => item.outline !== undefined);
}

export function resolveDiscussionScrollTarget(input: {
  readonly messages: readonly StudioMessage[];
  readonly reference?: string;
  readonly jumpToMatrix: boolean;
}): DiscussionScrollTarget {
  if (input.jumpToMatrix) {
    const matrixMessage = latestMatrixMessage(input.messages);
    if (matrixMessage !== undefined) return { kind: "matrix", messageId: matrixMessage.id };
  }
  const trial = input.messages.find((item) => item.id === input.reference && item.samples !== undefined);
  const message = trial ?? input.messages.at(-1);
  if (
    message !== undefined &&
    (message.samples !== undefined ||
      message.expertise !== undefined ||
      message.outline !== undefined ||
      message.options.length > 0)
  ) {
    return {
      kind: "message",
      messageId: message.id,
      preferDirections:
        message.expertise !== undefined &&
        message.samples === undefined &&
        message.outline === undefined,
    };
  }
  return { kind: "bottom" };
}

export function StudioDiscussion({ onPick, brief, topic, reference, matrixJump, busy, onReference, onDirection, onInstantWrite, onWrite, onWriteSample,
  target, destination, decisions, onRead }: {
  readonly target: string;
  readonly destination: DecisionDestination | null;
  readonly decisions: readonly DecisionRef[];
  readonly onRead: (item: StudioCandidate) => void;
  readonly brief?: BriefRevision;
  readonly onPick: (value: ChapterBrief) => void;
  readonly topic: StudioTopic;
  readonly reference: string | undefined;
  readonly matrixJump?: number;
  readonly busy: boolean;
  readonly onReference: (message: StudioMessage) => void;
  readonly onDirection: (draft: DirectionDraft) => Promise<boolean>;
  readonly onInstantWrite?: (draft: DirectionDraft) => void;
  readonly onWrite: () => void;
  readonly onWriteSample: () => void;
}) {
  const [direction, setDirection] = useState<DirectionDraft | null>(null);
  const thread = useRef<HTMLDivElement>(null);
  const lastMatrixJump = useRef(0);
  useLayoutEffect(() => {
    const node = thread.current;
    if (node === null) return;
    const jumpToMatrix = matrixJump !== undefined && matrixJump > 0 && matrixJump !== lastMatrixJump.current;
    lastMatrixJump.current = matrixJump ?? 0;
    const scrollTarget = resolveDiscussionScrollTarget({ messages: topic.messages, reference, jumpToMatrix });
    if (scrollTarget.kind === "matrix") {
      const matrices = node.querySelectorAll('[data-testid="studio-matrix"]');
      const matrixNode = matrices.item(matrices.length - 1) ??
        node.querySelector(`[data-message-id="${CSS.escape(scrollTarget.messageId)}"]`);
      if (matrixNode !== null) {
        const top = Math.max(0, node.scrollTop + matrixNode.getBoundingClientRect().top - node.getBoundingClientRect().top - 12);
        const reduced = typeof window !== "undefined" && window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
        if (typeof node.scrollTo === "function") node.scrollTo({ top, behavior: reduced ? "auto" : "smooth" });
        else node.scrollTop = top;
        return;
      }
    }
    if (scrollTarget.kind === "message") {
      const article = node.querySelector(`[data-message-id="${CSS.escape(scrollTarget.messageId)}"]`);
      if (article !== null) {
        const directions = scrollTarget.preferDirections ? article.querySelector(".zstudio-directions") : null;
        const first = directions === null ? article : directions;
        node.scrollTop += first.getBoundingClientRect().top - node.getBoundingClientRect().top - 12;
        return;
      }
    }
    node.scrollTop = node.scrollHeight;
  }, [topic.messages.length, reference, matrixJump]);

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
          const match = resolveDirectionDecision(topic, message, option, decisions);
          const view = directionCardPresentation(match, option, focused);
          const { card } = view;
          return <section key={option.id} className="zstudio-direction" data-active={card.active} data-selected={card.selected} data-editing={card.editing}>
            <header className="zstudio-inline zstudio-spread">
              <div className="zstudio-inline">
                <h3><span>{String(index + 1).padStart(2, "0")}</span>{option.title}</h3>
                {card.badge !== null && <span className="zstudio-direction-state" data-state={card.badge.kind}>{card.badge.label}</span>}
              </div>
              <div className="zstudio-inline zstudio-direction-actions">
                {onInstantWrite !== undefined && (
                  <button
                    className="btn btn-primary zstudio-direction-instant"
                    type="button"
                    data-testid="studio-direction-instant-write"
                    data-option-id={option.id}
                    disabled={busy}
                    onClick={() => onInstantWrite({ message, option, scenes: focused && direction !== null ? direction.scenes : view.scenes })}
                  >
                    就按这个写
                  </button>
                )}
                <button className="btn btn-ghost" type="button" data-testid="studio-direction" data-option-id={option.id}
                  aria-expanded={focused} disabled={busy} onClick={() => setDirection(focused ? null : { message, option, scenes: view.scenes })}>
                  {view.actionLabel}
                </button>
              </div>
            </header>
            {option.consequence !== "" && <p>{option.consequence}</p>}
            {option.clue !== undefined && <p className="zstudio-option-clue" data-testid="studio-clue"><strong>可见线索</strong>{option.clue}</p>}
            {!focused && (message.expertise !== undefined || option.clue !== undefined || option.secret !== undefined) && view.scenes.length > 0 &&
              <ol className="zstudio-option-scenes" data-testid="studio-option-scenes" aria-label="场景安排">{view.scenes.map((scene, i) => <li key={i}>{scene}</li>)}</ol>}
            {option.secret !== undefined && <details className="zstudio-secret" data-testid="studio-secret">
              <summary data-testid="studio-secret-toggle">真相 · 仅本机创作计划</summary><p>{option.secret}</p>
            </details>}
            {view.targetNotice !== null && <div className="zstudio-inline"><span className="zstudio-muted">{view.targetNotice}</span>
              {view.canWrite && <button className="zstudio-link" type="button" data-testid="studio-write-direction" onClick={onWrite}>按这个方向写</button>}</div>}
            {focused && direction !== null && <div className="zstudio-scene-editor">
              {direction.scenes.length > 0 && <ol aria-label="场景次序" data-testid="studio-scenes">
                {direction.scenes.map((scene, sceneIndex) => <li key={sceneIndex}>
                  <textarea rows={2} aria-label={`场景 ${sceneIndex + 1}`} value={scene} maxLength={2_000} onChange={(event) => {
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
        {run.blindPrediction && <div className="zstudio-prediction" data-testid="studio-blind-prediction">
          <span className="zstudio-badge" data-level={run.blindPrediction.level}>{predictionLabels[run.blindPrediction.level]}</span>
          <p>推理读者猜测「{run.blindPrediction.readerGuess}」</p>
          <small>本机比对，未将底牌发往云端</small>
        </div>}
        {result.length === 0 && <p className="zstudio-muted" data-testid="studio-review-empty">这次没有给出意见。</p>}
        {result.map((opinion) => <article key={opinion.id} className="zstudio-opinion" data-testid="studio-opinion" data-opinion-id={opinion.id}>
          {opinion.persona && <span className="zstudio-badge" data-persona={opinion.persona}>{personaLabels[opinion.persona]}</span>}
          {opinion.restrictedLocalOnly && <span className="zstudio-badge">触及本机底牌 · 仅本地参考</span>}
          {opinion.assessment !== undefined && <span className="zstudio-assessment" data-testid="studio-assessment" data-assessment={opinion.assessment}>{assessments[opinion.assessment]}</span>}
          <p>{opinion.text}</p>
          <blockquote>{opinion.span.quote}</blockquote>
          {opinion.evidence !== null && <MaterialList materials={[opinion.evidence]} omitted={[]} onSource={onSource} />}
          <div className="zstudio-inline">
            <button className="zstudio-link" type="button" data-testid="studio-opinion-jump" onClick={() => onLocate(opinion)}>定位所指原句</button>
            {opinion.kind === "facts" ? <button className="btn" type="button" data-testid="studio-fact-from-opinion" disabled={busy}
              onClick={() => onRecord(opinion)}>核对这条事实</button> : <button className="btn" type="button" data-testid="studio-opinion-revise"
              disabled={busy || opinion.restrictedLocalOnly === true}
              title={opinion.restrictedLocalOnly ? "这条意见仅供本地参考，请直接输入不泄底的修改要求。" : undefined}
              onClick={() => onRevise(opinion)}>按这条返修</button>}
          </div>
        </article>)}
      </section>;
    })}
    {reviews.length === 0 && <p className="zstudio-muted">暂无已完成的审稿。</p>}
  </div>;
}
