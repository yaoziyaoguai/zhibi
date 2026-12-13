import { creativeLabels, creativeLensIds, type CreativeLens, type DiscussionExpertise } from "../shared/creative-lenses.js";

export function lensNames(lenses: readonly CreativeLens[]) {
  return lenses.map((lens) => creativeLabels[lens]).join("、");
}

export function StudioLensSettings({ active, automatic, recommended, busy, onChange }: {
  readonly active: readonly CreativeLens[];
  readonly automatic: boolean;
  readonly recommended: readonly CreativeLens[];
  readonly busy: boolean;
  readonly onChange: (next: readonly CreativeLens[] | undefined) => void;
}) {
  return <fieldset className="zstudio-lens-settings" data-testid="studio-lens-settings" disabled={busy}>
    <legend>本次专业辅助</legend>
    <div className="zstudio-lens-options">
      {creativeLensIds.map((lens) => <label key={lens}>
        <input type="checkbox" data-testid={`studio-lens-${lens}`} checked={active.includes(lens)} onChange={(event) => {
          const include = event.currentTarget.checked;
          onChange(creativeLensIds.filter((id) => id === lens ? include : active.includes(id)));
        }} />{creativeLabels[lens]}
      </label>)}
    </div>
    <p className="zstudio-muted">{recommended.length === 0 ? "当前指令没有推荐方向" : `按指令推荐：${lensNames(recommended)}`}</p>
    <div className="zstudio-inline">
      <button className="zstudio-link" type="button" data-testid="studio-lenses-auto" aria-pressed={automatic} onClick={() => onChange(undefined)}>跟随推荐</button>
      <button className="zstudio-link" type="button" data-testid="studio-lenses-off" aria-pressed={!automatic && active.length === 0} onClick={() => onChange([])}>本次不用</button>
    </div>
  </fieldset>;
}

export function StudioPreviewLenses({ lenses, busy, onChange }: {
  readonly lenses: readonly CreativeLens[];
  readonly busy: boolean;
  readonly onChange: (next: readonly CreativeLens[]) => void;
}) {
  return <section className="zstudio-preview-lenses" data-testid="studio-preview-lenses" data-lenses={lenses.join(",")}>
    <h3>本次专业辅助</h3>
    {lenses.length === 0 ? <p className="zstudio-muted">无 · 普通任务</p> : <div className="zstudio-inline">
      {lenses.map((lens) => <button key={lens} className="btn btn-ghost" type="button" data-testid={`studio-remove-lens-${lens}`}
        aria-label={`本次移除${creativeLabels[lens]}`} disabled={busy} onClick={() => onChange(lenses.filter((id) => id !== lens))}>{creativeLabels[lens]} <span aria-hidden="true">×</span></button>)}
    </div>}
  </section>;
}

const insightLabels = { known: "可核实的常识", inference: "合理外推", assumption: "虚构假设", uncertain: "待核实" } as const;
const insightKinds = ["known", "inference", "assumption", "uncertain"] as const;

export function StudioExpertise({ notes }: { readonly notes: DiscussionExpertise }) {
  if (notes.rules.length + notes.insights.length + notes.projections.length === 0) {
    return <small data-testid="studio-expertise" className="zstudio-muted">本次辅助：{lensNames(notes.lenses)}</small>;
  }
  return <section className="zstudio-expertise" data-testid="studio-expertise" data-lenses={notes.lenses.join(",")} aria-label="本次推演笔记">
    <header className="zstudio-inline"><h3>推演笔记</h3><span className="zstudio-muted">{lensNames(notes.lenses)}</span></header>
    {notes.rules.length > 0 && <section><h4>本轮规则</h4>
      <ul>{notes.rules.map((rule, index) => <li key={index} data-testid="studio-rule">{rule}</li>)}</ul></section>}
    {insightKinds.map((kind) => {
      const items = notes.insights.filter((item) => item.kind === kind);
      return items.length === 0 ? null : <section key={kind}><h4>{insightLabels[kind]}</h4>
        <ul>{items.map((item, index) => <li key={index} data-testid="studio-insight" data-kind={kind}>{item.text}</li>)}</ul></section>;
    })}
    {notes.projections.length > 0 && <section><h4>社会演化</h4>
      <dl className="zstudio-projections">{notes.projections.map((item, index) => <div key={index} data-testid="studio-projection">
        <dt>{item.horizon}</dt><dd>{item.change}</dd><dd><span>人物面临的压力</span>{item.pressure}</dd>
      </div>)}</dl>
    </section>}
  </section>;
}
