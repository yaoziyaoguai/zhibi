import { useState } from "react";
import { targetLabel, type PlotChapter, type PlotLine, type StudioMessage, type StudioTopic } from "../shared/studio-contract.js";
import type { DirectionDraft } from "./StudioNotes.js";

const fields: ReadonlyArray<[keyof PlotLine, string]> = [["name", "剧情线"], ["relation", "人物关系"], ["choice", "选择"], ["consequence", "后果"]];

export function StudioMatrix({ message, topic, busy, target, onUse }: {
  message: StudioMessage; topic: StudioTopic; busy: boolean; target: string;
  onUse: (draft: DirectionDraft) => Promise<boolean>;
}) {
  const [index, setIndex] = useState(0);
  const [editing, setEditing] = useState<PlotChapter>();
  const option = message.options[index]!;
  const versions = topic.decisions.filter((item) => item.option.id === option.id);
  const latest = versions.at(-1);
  const chapter = editing ?? (latest === undefined ? option.plot! : latest.option.plot!);
  const columns = [...new Set(message.options.flatMap((item) => item.plot!.lines.map((line) => line.name)))];
  function reorder(i: number, j: number) {
    const scenes = [...chapter.scenes];
    [scenes[i], scenes[j]] = [scenes[j]!, scenes[i]!];
    setEditing({ ...chapter, scenes });
  }
  const valid = chapter.lines.every((line) => fields.every(([key]) => line[key].trim() !== "")) &&
    chapter.scenes.every((scene) => scene.trim() !== "") && chapter.meeting.trim() !== "" && chapter.seed.trim() !== "";
  return <section className="zstudio-matrix" data-testid="studio-matrix">
    <h3>卷纲</h3><p>{message.outline}</p>
    <div className="zstudio-matrix-scroll">
      <table><thead><tr><th>章节</th>{columns.map((name) => <th key={name}>{name}</th>)}<th>交会与伏笔</th></tr></thead>
        <tbody>{message.options.map((item, i) => {
          const saved = topic.decisions.findLast((row) => row.option.id === item.id);
          const plan = i === index ? chapter : saved === undefined ? item.plot! : saved.option.plot!;
          return <tr key={item.id} data-active={index === i}><th><button type="button" className="zstudio-link" data-testid="matrix-chapter"
            aria-pressed={index === i} disabled={editing !== undefined || busy} onClick={() => setIndex(i)}>{plan.title}</button></th>
            {columns.map((name) => {
              const line = plan.lines.find((row) => row.name === name);
              return <td key={name}>{line === undefined ? "—" : <><small>{line.relation}</small>{line.choice} → {line.consequence}</>}</td>;
            })}
            <td>{plan.meeting}<small>{plan.seed}</small></td></tr>;
        })}</tbody>
      </table>
    </div>
    <header className="zstudio-inline zstudio-spread"><h3>{chapter.title}</h3>
      <select data-testid="matrix-version" aria-label="章安排版本" value={editing !== undefined ? "edit" : String(versions.length)} disabled={busy}
        onChange={(event) => {
          const n = Number(event.target.value);
          setEditing(n === 0 ? option.plot : versions[n - 1]!.option.plot);
        }}>
        <option value="0">最初安排</option>{versions.map((v, i) => <option key={v.ref.version} value={i + 1}>v{v.ref.version} · {targetLabel(v.target)}</option>)}
        {editing !== undefined && <option value="edit" disabled>待选定</option>}
      </select>
    </header>
    <div className="zstudio-plot-lines">{chapter.lines.map((line, i) => <fieldset key={i} disabled={busy}><legend>{line.name}</legend>
      {fields.slice(1).map(([key, label]) => <label key={key}>{label}<textarea rows={2} data-testid={`matrix-${key}`} value={line[key]}
        onChange={(event) => setEditing({ ...chapter, lines: chapter.lines.map((row, n) => n === i ? { ...row, [key]: event.target.value } : row) })} /></label>)}</fieldset>)}</div>
    <div className="zstudio-plot-pair"><label>交会点<input value={chapter.meeting} onChange={(e) => setEditing({ ...chapter, meeting: e.target.value })} /></label>
      <label>伏笔<input value={chapter.seed} onChange={(e) => setEditing({ ...chapter, seed: e.target.value })} /></label></div>
    <div className="zstudio-scene-editor"><ol>{chapter.scenes.map((scene, i) => <li key={i}>
      <textarea rows={2} aria-label={`场景 ${i + 1}`} data-testid="matrix-scene" value={scene} onChange={(e) => setEditing({ ...chapter,
        scenes: chapter.scenes.map((s, n) => n === i ? e.target.value : s) })} />
      <button className="btn btn-ghost" type="button" data-testid="matrix-up" disabled={busy || i === 0} aria-label="上移" onClick={() => reorder(i, i - 1)}>↑</button>
      <button className="btn btn-ghost" type="button" disabled={busy || i === chapter.scenes.length - 1} aria-label="下移" onClick={() => reorder(i, i + 1)}>↓</button>
    </li>)}</ol></div>
    <div className="zstudio-inline">{editing !== undefined && <button className="zstudio-link" type="button" onClick={() => setEditing(undefined)}>放弃调整</button>}
      <button type="button" className="btn" data-testid="matrix-use" disabled={busy || !valid} onClick={() => void onUse({ message, option, scenes: chapter.scenes,
        plot: chapter }).then((ok) => { if (ok) setEditing(undefined); })}>保存安排 · 用于{target}</button>
    </div>
  </section>;
}
