import { useState } from "react";
import { InkIcon } from "./InkIcon.js";
import { voiceFeedback, type BriefRevision, type ChapterBrief, type StudioDecision, type StudioMessage, type StudioTopic } from "../shared/studio-contract.js";

const blank: ChapterBrief = { change: "", cost: "", visible: "", preference: "", keep: "" };

export function LocalNote({ note, busy, onNote }: { note?: string; busy: boolean; onNote: (text: string) => void }) {
  return <form className="zstudio-field zstudio-brief" onSubmit={(event) => {
    event.preventDefault();
    const text = new FormData(event.currentTarget).get("note");
    if (typeof text === "string") onNote(text);
  }}>
    <label>私密便签 · 仅留本机，不发给 AI<textarea name="note" rows={2} maxLength={8000} data-testid="studio-local-note"
      defaultValue={note} placeholder="暂不能揭晓的事或个人备忘，单独记在这里" /></label>
    <button disabled={busy} className="btn btn-ghost" data-testid="studio-save-note">保存私密便签</button>
  </form>;
}

export function BriefEditor({ topic, brief, decisions, busy, onSave, onLocate }: {
  topic: StudioTopic;
  brief?: BriefRevision;
  decisions: readonly StudioDecision[];
  busy: boolean;
  onSave: (value: ChapterBrief) => void;
  onLocate: (id: string) => void;
}) {
  const [value, setValue] = useState<ChapterBrief>(brief ?? blank);
  const sample = value.sample;
  const fields = [["change", "这章要改变什么"], ["cost", "谁在选择，代价是什么"], ["visible", "读者能看到什么"],
    ["preference", "写法偏好"], ["keep", "必留原句 · 逐字核对"]] as const;
  return <>
    {decisions.map(({ ref, option, messageId }) => <section className="zstudio-brief" key={ref.id}>
      <button className="zstudio-link" type="button" onClick={() => onLocate(messageId)}>回到走向 · v{ref.version}</button>
      <h3>本章变化 · {option.title}</h3>
      <p>选择与代价 · {option.consequence}</p>
      {option.plot?.lines.map((line) => <p key={line.name}>{line.choice} → {line.consequence}</p>)}
      <small>场景原案 · 实际带入以本次参考清单为准</small>
      <blockquote>{option.scenes.join(" → ")}</blockquote>
    </section>)}
    <form className="zstudio-field zstudio-brief" onSubmit={(event) => { event.preventDefault(); onSave(value); }}>
      <h3>本章约定{brief && ` · v${brief.version}`}</h3>
      <small>只填本章可发送的要求，留空即可撤下。计划不作为事实。</small>
      {sample && <div>
        <button type="button" className="zstudio-link" onClick={() => onLocate(sample.messageId)}>回到试写原文</button>
        <blockquote>{topic.messages.find((item) => item.id === sample.messageId)?.samples?.[sample.index]?.text}</blockquote>
        <button className="zstudio-link" type="button" onClick={() => setValue({ ...value, sample: undefined })}>放弃所选样段</button>
      </div>}
      {fields.map(([key, label]) => <label key={key}>{label}
        <textarea rows={2} data-testid={`studio-brief-${key}`} value={value[key]} maxLength={key === "preference" ? 2000 : 1000}
          onChange={(event) => setValue({ ...value, [key]: event.target.value })} /></label>)}
      <div className="zstudio-inline">
        <button className="btn" data-testid="studio-save-brief" disabled={busy}>采用约定</button>
        <button type="button" className="zstudio-link" disabled={busy} onClick={() => onSave(blank)}>撤回本章约定</button>
      </div>
      {topic.briefs && <details><summary>找回其他写法</summary>{[...topic.briefs].reverse().map((item) =>
        <button type="button" className="zstudio-segment" key={item.version} onClick={() => setValue(item)}>
          v{item.version} · {item.target.title} · {item.preference || item.change || item.keep || "查看约定"}</button>)}</details>}
    </form>
  </>;
}

export function VoicePair({ message, brief, busy, history, onPick, onWrite }: {
  message: StudioMessage;
  brief?: BriefRevision;
  busy: boolean;
  history?: readonly { index: 0 | 1; label: string; read: () => void }[];
  onPick: (value: ChapterBrief) => void;
  onWrite: () => void;
}) {
  const [reverse, setReverse] = useState(false);
  // 侧栏采用或撤回后按新约定显示，不复活旧表单里的原句。左右位置由读者单独控制。
  const saved = { version: brief?.version, feedback: brief?.preference ?? "", manualKeep: brief?.keep ?? "", preferManual: true };
  const [edits, setEdits] = useState<typeof saved>();
  const fields = edits && edits.version === saved.version ? edits : saved;
  const { feedback, manualKeep, preferManual } = fields;
  const { side, preference, keep: extracted } = voiceFeedback(feedback);
  // 反馈中的引文只是试填。删掉它时应回到手填或已采用的原句。
  const keep = preferManual ? manualKeep : extracted ?? manualKeep;
  const order = reverse ? [1, 0] as const : [0, 1] as const;
  const active = brief?.sample?.messageId === message.id ? brief.sample.index : undefined;
  const requested = side === undefined ? active : order[side];
  const samples = message.samples!;
  function choose(index?: 0 | 1, quote = keep) {
    onPick({ ...(brief ?? blank), preference, keep: quote, sample: index === undefined ? undefined : { messageId: message.id, index } });
  }
  return <section className="zstudio-trials" data-testid="studio-trials">
    <div className="zstudio-inline zstudio-spread">
      <small>{history ? "试写记录 · 仅供回读" : "选写法 · 不改变走向，不落正文"}</small>
      <button type="button" className="zstudio-link" data-testid="studio-swap-samples" onClick={() => setReverse(!reverse)}><InkIcon name="swap" /> 交换左右</button>
    </div>
    <div className="zstudio-pair">
      {order.map((index, position) => {
        const item = samples[index]!;
        const used = history?.findLast((entry) => entry.index === index);
        const label = position === 0 ? "写法 A" : "写法 B";
        return <article key={index} data-used={!!used}>
          {history ? <div className="zstudio-trial-history" data-testid="studio-trial-history">
            <span>{label}</span>
            {used && <button type="button" className="zstudio-link" data-testid="studio-trial-read" disabled={busy}
              onClick={used.read} title={used.label}>回读{used.label}</button>}
          </div> : <button type="button" className="btn btn-ghost" aria-pressed={active === index} disabled={busy} data-testid="studio-choose-sample"
            onClick={() => choose(index)}>{active === index && <InkIcon name="check" />}{active === index ? "已选" : "采用"}{label}</button>}
          <p data-testid="studio-sample">{item.text}</p>
          <details><summary>{history ? "写法区别" : "写法区别 · 选一句保留"}</summary><p>{item.technique}</p>
            {!history && item.text.match(/[^。！？\n]+[。！？]?[”」』]?/gu)?.map((sentence, i) =>
              <button key={i} className="zstudio-segment" type="button" disabled={busy} data-testid="studio-keep-line"
                onClick={() => choose(index, sentence)}>这句保留 · {sentence}</button>)}
          </details>
        </article>;
      })}
    </div>
    {!history && <>
      <label className="zstudio-field">给写法一句反馈<input data-testid="studio-voice-feedback" value={feedback}
        placeholder="用第二版。对白再短些。保留‘……’" maxLength={2000} onChange={(event) => {
          const text = event.target.value;
          setEdits({ ...fields, feedback: text, preferManual: preferManual && voiceFeedback(text).keep === extracted });
        }} /></label>
      <label className="zstudio-field">必留原句<input data-testid="studio-voice-keep" value={keep}
        maxLength={1000} onChange={(event) => setEdits({ ...fields, manualKeep: event.target.value, preferManual: true })} /></label>
      <div className="zstudio-inline">
        {requested !== undefined && <button type="button" className="btn" data-testid="studio-apply-feedback" disabled={busy}
          onClick={() => choose(requested)}>采用反馈 · 用写法 {order[0] === requested ? "A" : "B"}</button>}
        <button type="button" className="zstudio-link" data-testid="studio-neither" disabled={busy}
          onClick={() => choose()}>两份都不要，只用我的要求</button>
        {active !== undefined && active === requested && brief?.preference === preference && brief.keep === keep &&
          <button type="button" className="btn btn-primary" disabled={busy} data-testid="studio-write-sample" onClick={onWrite}>按所选写法起草</button>}
        {active === undefined && <small className="zstudio-muted">点上方「采用写法 A / B」，即可按所选写法起草整章</small>}
      </div>
    </>}
  </section>;
}
