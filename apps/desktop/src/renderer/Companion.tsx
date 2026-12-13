import { useLayoutEffect, useState } from "react";
import { locateSpan, type OfficialTarget, type StudioCandidate } from "../shared/studio-contract.js";
import type { ChapterSession } from "./chapter-session.js";
import { InkIcon } from "./InkIcon.js";
import "./companion.css";

export type CompanionAction = "discuss" | "revise" | "review";
export interface CompanionTask {
  action: CompanionAction;
  snapshot: OfficialTarget;
}

// 用户可以继续在左侧写作。只有明确重选才能改变右侧指令已经圈定的范围。
export function matchesSnapshot(session: ChapterSession | null, target: OfficialTarget) {
  if (!session || session.document.id !== target.chapterId || session.document.checkoutToken !== target.checkoutToken) return false;
  const view = session.view;
  if (view.sha !== target.fileHashHex || session.needsProtection || view.frozen || !view.connected) return false;
  if (session.id === target.editSessionId) return view.editSeq === target.editSeq;
  // 切回原章后编辑器已重建，只有重读的同一版原件和精确引文仍吻合才能继续。
  return session.document.fileHashHex === target.fileHashHex && view.editSeq === 0 &&
    (target.span === null || locateSpan(session.document.body, target.span, true) !== null);
}

const labels = { discuss: "讨论", revise: "精修", review: "审稿" };
export function CompanionHeader({ task, session, busy, reading, hasSelection, onChoose, onRetake, onExpand, onClose, onReference, reference }: {
  task: CompanionTask;
  session: ChapterSession | null;
  busy: boolean;
  reading: boolean;
  hasSelection: boolean;
  onChoose: (action: CompanionAction) => void;
  onRetake: () => void;
  onExpand: () => void;
  onClose: () => void;
  onReference: () => void;
  reference: boolean;
}) {
  const { snapshot, action } = task;
  const [changed, setChanged] = useState(false);
  useLayoutEffect(() => {
    const sync = () => setChanged(!matchesSnapshot(session, snapshot));
    sync();
    return session?.subscribe(sync);
  }, [session, snapshot]);
  return <header className="companion-head" data-testid="companion-header">
    <div className="companion-title">
      <h2><InkIcon name="quill" size={17} />伴写</h2>
      <div className="companion-title-actions">
        <button className="zstudio-link companion-expand" type="button" data-testid="companion-expand" onClick={onExpand}>
          <InkIcon name="focus" size={13} />展开工作台</button>
        <button className="btn btn-ghost companion-close" type="button" data-testid="studio-close" aria-label="收起伴写，回到书稿" title="收起伴写 (Esc)" onClick={onClose}>
          <span className="companion-back">回书稿</span><InkIcon name="close" size={15} /></button>
      </div>
    </div>
    <nav className="companion-tabs" aria-label="伴写操作">
      {(["discuss", "revise", "review"] as const).map((key) =>
        <button key={key} type="button" disabled={busy || key === "revise" && !snapshot.span}
          aria-pressed={action === key && !reference} data-testid={"companion-" + key}
          onClick={() => onChoose(key)}>{labels[key]}</button>)}
      <button type="button" data-testid="studio-reference" aria-pressed={reference} onClick={onReference}>查前文</button>
    </nav>
    <div className="companion-source" data-changed={changed}>
      <div className="companion-source-head">
        <span className="companion-source-kicker">{changed ? "正文已变 · 原快照" : snapshot.span ? "本次选区" : "本次章节"}</span>
        <strong title={snapshot.title}>{snapshot.title}</strong>
        {!reading && <button className="zstudio-link companion-retake" type="button" data-testid="companion-retake"
          disabled={busy || !hasSelection && snapshot.span !== null} title="先在正文中选中一段，再更新本次范围"
          onClick={onRetake}>{hasSelection ? "更新选区" : snapshot.span ? "重新圈选" : "更新本章"}</button>}
      </div>
      {snapshot.span && <blockquote data-testid="companion-anchor" title={snapshot.span.quote}>{snapshot.span.quote}</blockquote>}
    </div>
  </header>;
}

export function Replacement({ candidate, onAdopt, onEdit, onClose, busy }: {
  candidate: StudioCandidate;
  onAdopt: () => void;
  onEdit: () => void;
  onClose: () => void;
  busy: boolean;
}) {
  return <article className="companion-change" data-testid="studio-result" data-candidate-id={candidate.ref.id} data-version={candidate.ref.version}>
    <header className="companion-change-head zstudio-inline zstudio-spread">
      <strong className="companion-change-kicker">{candidate.text ? "拟替换为" : "拟删除选区"}</strong>
      <button className="zstudio-link companion-change-edit" type="button" disabled={busy} onClick={onEdit}>
        <InkIcon name="edit" size={13} />展开手改</button>
    </header>
    {candidate.text && <textarea className="companion-change-body" aria-label="拟替换文字" data-testid="studio-candidate-editor" readOnly value={candidate.text} />}
    <footer>
      <button className="btn btn-ghost" type="button" onClick={onClose}>暂不采用</button>
      <button className="btn btn-primary" type="button" disabled={busy} data-testid="studio-adopt" onClick={onAdopt}>
        <InkIcon name="check" size={15} />{candidate.text ? "仅替换选区" : "确认删除选区"}</button>
    </footer>
  </article>;
}
