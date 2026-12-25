import { useLayoutEffect, useState } from "react";
import { locateSpan, type OfficialTarget, type StudioCandidate, type StudioMaterial } from "../shared/studio-contract.js";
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

export interface CompanionMaterialBreakdown {
  readonly chapterQuotes: number;
  readonly otherMaterials: number;
  readonly hasChapterTarget: boolean;
}

export function countCompanionMaterials(
  snapshot: OfficialTarget,
  materials: readonly StudioMaterial[] | null | undefined,
  omitted: readonly string[] = [],
): CompanionMaterialBreakdown | null {
  if (materials === null || materials === undefined) return null;
  const omittedSet = new Set(omitted);
  let chapterQuotes = 0;
  let otherMaterials = 0;
  let hasChapterTarget = false;
  for (const item of materials) {
    if (omittedSet.has(item.key)) continue;
    if (
      snapshot.span !== null &&
      !item.removable &&
      item.source?.chapter === snapshot.chapterId &&
      item.sourceOffset === snapshot.span.from &&
      item.text === snapshot.span.quote
    ) {
      continue;
    }
    // 整章任务对象（如整章审稿 target-text）单独标记，不计作本章摘句。
    if (snapshot.span === null && !item.removable && item.source?.chapter === snapshot.chapterId) {
      hasChapterTarget = true;
      continue;
    }
    if (item.source?.chapter === snapshot.chapterId) chapterQuotes += 1;
    else otherMaterials += 1;
  }
  return { chapterQuotes, otherMaterials, hasChapterTarget };
}

export function companionMaterialStatus(input: {
  readonly snapshot: OfficialTarget;
  readonly changed: boolean;
  readonly previewMaterials?: readonly StudioMaterial[] | null;
  readonly omitted?: readonly string[];
  readonly action?: CompanionAction;
  readonly previewBlocked?: boolean;
}): string {
  const { snapshot, changed, previewMaterials, omitted, action, previewBlocked } = input;
  if (changed) return "请先更新本次范围再预览";
  const breakdown = countCompanionMaterials(snapshot, previewMaterials, omitted);
  if (snapshot.span !== null) {
    const chars = Array.from(snapshot.span.quote).length;
    if (breakdown === null) return `围绕已选 ${chars} 字 · 可预览参考`;
    if (breakdown.chapterQuotes > 0 && breakdown.otherMaterials > 0) {
      return `围绕已选 ${chars} 字 · 本章 ${breakdown.chapterQuotes} 句 · 其他 ${breakdown.otherMaterials} 项`;
    }
    if (breakdown.chapterQuotes > 0) return `围绕已选 ${chars} 字 · 本章参考 ${breakdown.chapterQuotes} 句`;
    if (breakdown.otherMaterials > 0) return `围绕已选 ${chars} 字 · 其他参考 ${breakdown.otherMaterials} 项`;
    return `围绕已选 ${chars} 字 · 未带入其他参考`;
  }
  if (breakdown === null) return "发送前可预览本章带入原句";
  if (breakdown.hasChapterTarget) {
    const parts = ["已带入本章全文"];
    if (breakdown.chapterQuotes > 0) parts.push(`本章参考 ${breakdown.chapterQuotes} 句`);
    if (breakdown.otherMaterials > 0) parts.push(`其他参考 ${breakdown.otherMaterials} 项`);
    return parts.join(" · ");
  }
  if (breakdown.chapterQuotes > 0 && breakdown.otherMaterials > 0) {
    return `已带入本章 ${breakdown.chapterQuotes} 句 · 其他参考 ${breakdown.otherMaterials} 项`;
  }
  if (breakdown.chapterQuotes > 0) return `已带入本章 ${breakdown.chapterQuotes} 句`;
  if (breakdown.otherMaterials > 0) return `未带入本章原句 · 其他参考 ${breakdown.otherMaterials} 项`;
  if (previewBlocked) return "取材待核对 · 请先调整";
  if (action === "review") return "未带入本章正文 · 请先核对范围";
  return "未带入本章原句 · 仅按指令讨论";
}

const labels = { discuss: "讨论", revise: "精修", review: "审稿" };
export function CompanionHeader({ task, session, busy, reading, hasSelection, previewMaterials, previewBlocked, onChoose, onRetake, onExpand, onClose, onReference, reference }: {
  task: CompanionTask;
  session: ChapterSession | null;
  busy: boolean;
  reading: boolean;
  hasSelection: boolean;
  previewMaterials?: readonly StudioMaterial[] | null;
  previewBlocked?: boolean;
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
  const materialNote = companionMaterialStatus({ snapshot, changed, previewMaterials, action, previewBlocked });
  return <header className="companion-head" data-testid="companion-header">
    <div className="companion-title">
      <h2><InkIcon name="sparkle" size={16} />AI 伴写</h2>
      <div className="companion-title-actions">
        <button className="zstudio-link companion-expand" type="button" data-testid="companion-expand" onClick={onExpand}>
          <InkIcon name="focus" size={13} />宽屏</button>
        <button className="btn btn-ghost companion-close" type="button" data-testid="studio-close" aria-label="收起 AI 助手，回到书稿" title="收起 AI 助手 (Esc)" onClick={onClose}>
          <span className="companion-back">回书稿</span><InkIcon name="close" size={15} /></button>
      </div>
    </div>
    <nav className="companion-tabs" aria-label="AI 助手操作">
      {(["revise", "discuss", "review"] as const).map((key) =>
        <button key={key} type="button" disabled={busy || key === "revise" && !snapshot.span}
          aria-pressed={action === key && !reference} data-testid={"companion-" + key}
          onClick={() => onChoose(key)}>{labels[key]}</button>)}
      <button type="button" data-testid="studio-reference" aria-pressed={reference} onClick={onReference}>查前文</button>
    </nav>
    <div className="companion-source" data-changed={changed}>
      <div className="companion-source-head">
        <span className="companion-source-kicker">{changed ? "正文已变 · 原快照" : snapshot.span ? "已选片段" : "当前章节"}</span>
        <strong title={snapshot.title}>{snapshot.title}</strong>
        {!reading && <button className="zstudio-link companion-retake" type="button" data-testid="companion-retake"
          disabled={busy || !hasSelection && snapshot.span !== null} title="先在正文中选中一段，再更新本次范围"
          onClick={onRetake}>{hasSelection ? "同步选区" : snapshot.span ? "重选" : "同步本章"}</button>}
      </div>
      <p className="companion-source-note" data-testid="companion-material-status">{materialNote}</p>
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
