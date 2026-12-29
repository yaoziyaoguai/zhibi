import { useState } from "react";
import { InkIcon } from "./InkIcon.js";
import {
  voiceFeedback,
  type BriefRevision,
  type ChapterBrief,
  type DirectionOption,
  type StudioDecision,
  type StudioMessage,
  type StudioTopic,
} from "../shared/studio-contract.js";

const blank: ChapterBrief = { change: "", cost: "", visible: "", preference: "", keep: "" };

const BRIEF_FIELD_META = [
  ["change", "这章要改变什么", "可留空 · 例：两人从互相试探变成彻底撕破脸，主角拿到半张残图"],
  ["cost", "谁在选择，代价是什么", "可留空 · 例：主角决定冒险开箱，代价是暴露行踪、失去退路"],
  ["visible", "读者能看到什么", "可留空 · 例：只写门外脚步声和桌上的裂痕，暂不揭开来人身份"],
  ["preference", "写法偏好", "可留空 · 例：多用动作和短对白推进，少写心理总结"],
  ["keep", "必留原句 · 逐字核对", "可留空 · 填入正文必须原封不动保留的一句话（不含换行）"],
] as const;

export const BRIEF_PREFERENCE_PRESETS: ReadonlyArray<{ readonly label: string; readonly value: string }> = [
  { label: "短句快节奏", value: "短句快节奏，靠动作推进" },
  { label: "潜台词交锋", value: "多用带潜台词的短对白与停顿" },
  { label: "器物五感细节", value: "融入现场器物与五感细节，少直白解释" },
  { label: "克制留白", value: "克制少形容词，结尾停在未决动作处" },
];

const BACKSTAGE_GUARD_RE =
  /(?:真相[是为：:]|幕后|底牌|谜底|秘密|暗中|私下|偷偷|内心|心里|暗想|伪造|造假|作假|嫁祸|实际[上是]|其实|原来是|凶手|主使|不要告诉|只有.+知道)/u;

/** 从已选走向提取公开内容一键回填至本章约定，严禁读取或回填 option.secret 及受限隐藏字段。 */
export function fillBriefFromDecision(current: ChapterBrief, option: DirectionOption): ChapterBrief {
  const safeScenes = option.scenes.filter((scene) => scene.trim() !== "" && !BACKSTAGE_GUARD_RE.test(scene));
  const hasSecretTrack = option.secret !== undefined || option.clue !== undefined;
  if (hasSecretTrack) {
    const safeClue = option.clue !== undefined && !BACKSTAGE_GUARD_RE.test(option.clue) ? option.clue.trim() : "";
    return {
      ...current,
      change: safeScenes[0] ?? current.change,
      visible: [safeClue, safeScenes.join(" → ")].filter(Boolean).join(" · ").slice(0, 1000) || current.visible,
    };
  }
  const nextCost = option.plot
    ? option.plot.lines.map((line) => `${line.name}：${line.choice} → ${line.consequence}`).join("；")
    : option.consequence;
  return {
    ...current,
    change: option.title.trim().slice(0, 1000) || current.change,
    cost: nextCost.trim().slice(0, 1000) || current.cost,
    visible: (option.scenes.join(" → ").trim() || current.visible).slice(0, 1000),
  };
}

export function appendBriefPreference(current: string, snippet: string): string {
  const trimmed = current.trim();
  if (!trimmed) return snippet;
  if (trimmed.includes(snippet)) return current;
  const sep = /[。；;，,]$/.test(trimmed) ? "" : "；";
  return `${trimmed}${sep}${snippet}`.slice(0, 2000);
}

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
  const primaryDecision = decisions.at(-1);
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
      <div className="zstudio-inline zstudio-spread">
        <h3>本章约定{brief && ` · v${brief.version}`}</h3>
        {primaryDecision !== undefined && (
          <button
            type="button"
            className="zstudio-link zstudio-brief-autofill"
            data-testid="studio-brief-fill-decision"
            disabled={busy}
            title="将当前已选走向的公开要点填入下方，不包含幕后秘密"
            onClick={() => setValue((prev) => fillBriefFromDecision(prev, primaryDecision.option))}
          >
            <InkIcon name="sparkle" size={13} />填入已选走向公开要点
          </button>
        )}
      </div>
      <small>只填本章可发送的要求，全部可留空；留空保存即可撤下。</small>
      {sample && <div>
        <button type="button" className="zstudio-link" onClick={() => onLocate(sample.messageId)}>回到试写原文</button>
        <blockquote>{topic.messages.find((item) => item.id === sample.messageId)?.samples?.[sample.index]?.text}</blockquote>
        <button className="zstudio-link" type="button" onClick={() => setValue({ ...value, sample: undefined })}>放弃所选样段</button>
      </div>}
      {BRIEF_FIELD_META.map(([key, label, placeholder]) => <div key={key} className="zstudio-field">
        <label>{label}
          <textarea rows={2} data-testid={`studio-brief-${key}`} value={value[key]} placeholder={placeholder}
            maxLength={key === "preference" ? 2000 : 1000}
            onChange={(event) => setValue({ ...value, [key]: event.target.value })} /></label>
        {key === "preference" && (
          <div className="zstudio-brief-chips" role="group" aria-label="快捷写法偏好">
            {BRIEF_PREFERENCE_PRESETS.map((preset) => (
              <button
                key={preset.label}
                type="button"
                className="zstudio-chip"
                data-testid="studio-brief-pref-chip"
                aria-pressed={value.preference.includes(preset.value)}
                disabled={busy}
                onClick={() => setValue((prev) => ({ ...prev, preference: appendBriefPreference(prev.preference, preset.value) }))}
              >
                + {preset.label}
              </button>
            ))}
          </div>
        )}
      </div>)}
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
          <div className="zstudio-trial-technique" data-testid="studio-sample-technique">{item.technique}</div>
          <p data-testid="studio-sample">{item.text}</p>
          {!history && <details><summary>选一句保留</summary>
            {item.text.match(/[^。！？\n]+[。！？]?[”」』]?/gu)?.map((sentence, i) =>
              <button key={i} className="zstudio-segment" type="button" disabled={busy} data-testid="studio-keep-line"
                onClick={() => choose(index, sentence)}>这句保留 · {sentence}</button>)}
          </details>}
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
