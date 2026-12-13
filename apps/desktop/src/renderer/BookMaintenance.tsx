import { useLayoutEffect, useRef, useState } from "react";
import type { BookMaintenanceInput, BookMaintenancePreview } from "@zhibi/book/client";
import { errorMessage } from "./chapter-session.js";
import { InkIcon } from "./InkIcon.js";
import "./maintenance.css";

export interface MaintenanceRequest {
  input: BookMaintenanceInput;
  title: string;
  preview(input: BookMaintenanceInput): Promise<BookMaintenancePreview>;
  apply(input: BookMaintenanceInput, plan: BookMaintenancePreview): Promise<void>;
}

const actions = { plant: "埋下伏笔", resolve: "标记回收", reopen: "撤销回收", move: "调整章序" };

function Impact({ plan }: { plan: BookMaintenancePreview }) {
  const sections = [
    ["关联设定", plan.entities], ["时间线", plan.timeline], ["原文引用", plan.references],
    ["相关伏笔", plan.foreshadows], ["将写入的文件", plan.files],
  ] as const;
  return <>
    <h3>{plan.summary}</h3>
    {!plan.canApply && <section className="maintenance-warning" data-testid="maintenance-blocked" role="alert">
      <strong>暂时不能应用</strong>
      {plan.blockers.map((reason, i) => <p key={i}>{reason}</p>)}
    </section>}
    {plan.chapters.length > 0 && <ol className="maintenance-chapters">
      {plan.chapters.map((item) => <li key={item.chapterId}>
        <span>{item.volumeTitle}</span><b>{item.title}</b>
        {item.beforeOrder !== item.afterOrder &&
          <span className="maintenance-order">章序 {item.beforeOrder} <InkIcon name="right" size={14} /> <b>{item.afterOrder}</b></span>}
      </li>)}
    </ol>}
    <dl>{sections.map(([name, rows]) => <div key={name}>
      <dt>{name}</dt>
      <dd>{rows.length === 0 ? "无" : rows.map((text, i) => <p key={i}>{text}</p>)}</dd>
    </div>)}</dl>
  </>;
}

export function BookMaintenance({ request, onClose }: { request: MaintenanceRequest; onClose(): void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const noteBox = useRef<HTMLTextAreaElement>(null);
  const [input, setInput] = useState(request.input);
  const [plan, setPlan] = useState<BookMaintenancePreview | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<"checking" | "saving" | null>(null);
  const started = useRef(false);

  async function preview() {
    setError(null);
    setBusy("checking");
    try {
      setPlan(await request.preview(input));
      dialog.current?.querySelector(".maintenance-content")?.scrollTo(0, 0);
    } catch (reason) { setError(errorMessage(reason)); }
    finally { setBusy(null); }
  }
  useLayoutEffect(() => {
    const element = dialog.current!;
    element.showModal();
    if (input.kind === "plant") noteBox.current?.focus();
    else if (!started.current) {
      started.current = true;
      void preview();
    }
    return () => element.close();
  }, [request]);

  async function apply() {
    if (busy || !plan?.canApply || !plan.token) return;
    setBusy("saving");
    try {
      await request.apply(input, plan);
      onClose();
    } catch (reason) {
      setPlan(null);
      setError(errorMessage(reason));
      setBusy(null);
    }
  }

  const action = actions[input.kind];
  return <dialog ref={dialog} className="maintenance" aria-labelledby="maintenance-title"
    onCancel={(event) => { event.preventDefault(); if (busy !== "saving") onClose(); }}>
    <header>
      <h2 id="maintenance-title"><InkIcon name={input.kind === "move" ? "list" : "pin"} size={20} />{action}</h2>
      <span>仅在本机{plan ? " · 影响预览" : ""}</span>
    </header>
    <div className="maintenance-content">
      {request.title && <p className="maintenance-origin">{request.title}</p>}
      {"at" in input && "after" in input.at && <blockquote>{input.at.after}</blockquote>}
      {input.kind === "plant" && <label>伏笔笔记
        <textarea ref={noteBox} data-testid="maintenance-note" placeholder="记下这处细节将来会怎样呼应…" value={input.note}
          disabled={busy !== null} onChange={(event) => {
            setPlan(null); setError(null); setInput({ ...input, note: event.target.value });
          }} />
      </label>}
      {plan && <Impact plan={plan} />}
      {busy === "checking" && <p role="status">正在核对原句、卷章和设定…</p>}
    </div>
    {error && <p role="alert" className="maintenance-warning">{error}</p>}
    <footer>
      <button type="button" className="btn btn-ghost" data-testid="maintenance-cancel" disabled={busy === "saving"} onClick={onClose}>取消</button>
      {plan === null ? <button type="button" className="btn btn-primary" data-testid="maintenance-preview"
        disabled={busy !== null || input.kind === "plant" && !input.note.trim()} onClick={() => void preview()}>
        预览影响<InkIcon name="right" size={15} /></button> :
        plan.canApply && plan.token && <button type="button" className="btn btn-primary" data-testid="maintenance-apply"
          disabled={busy !== null} onClick={() => void apply()}><InkIcon name="check" size={15} />
          {busy === "saving" ? "正在写入…" : "确认" + action}</button>}
    </footer>
  </dialog>;
}
