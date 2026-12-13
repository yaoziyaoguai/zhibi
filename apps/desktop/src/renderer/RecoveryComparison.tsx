import { useState } from "react";
import { BookReadError, BookSaveError,
  type BookChapterDocument, type BookRecoveryCandidate, type BookRecoveryDetail,
  type BookSaveTargetSnapshot, type WorkspacePortClient,
} from "@zhibi/book/client";
import { errorMessage } from "./chapter-session.js";

export interface Comparison {
  readonly official: BookChapterDocument | null;
  readonly detail: BookRecoveryDetail | null;
  readonly warnings: readonly string[];
}

export async function readComparison(client: WorkspacePortClient, chapterId: string,
  saveId?: string, checkPending = false): Promise<Comparison> {
  const warnings: string[] = [];
  let detail: BookRecoveryDetail | null = null;
  if (saveId !== undefined) {
    try {
      if (checkPending) await client.recover(saveId);
      detail = await client.readRecovery(saveId);
    } catch (error) {
      if (!(error instanceof BookSaveError)) throw error;
      warnings.push(error.message);
    }
  }
  let official: BookChapterDocument | null = null;
  try {
    const doc = await client.read({ id: chapterId });
    if (doc.kind !== "chapter") throw new Error("该 ID 不再对应有效章节");
    official = doc;
  } catch (error) {
    if (!(error instanceof BookReadError)) throw error;
    warnings.push(error.message);
  }
  return { official, detail, warnings };
}

interface Props {
  readonly comparison: Comparison;
  readonly local: BookSaveTargetSnapshot | null;
  readonly base?: BookSaveTargetSnapshot;
  readonly disabled?: boolean;
  readonly merge?: boolean;
  readonly onAdopt?: () => void;
  readonly onEdit?: () => void;
  readonly onUseDisk?: () => void;
  readonly onUseExternal?: () => void;
  readonly onClose: () => void;
}

export function comparisonExternalVersions({ official, detail }: Comparison) {
  const swapped = detail?.swappedOut;
  const external = detail?.external;
  const displaced = swapped && swapped.fileHashHex !== detail.candidate.baselineHashHex &&
    swapped.fileHashHex !== official?.fileHashHex ? swapped : null;
  const observed = external && external.fileHashHex !== official?.fileHashHex &&
    external.fileHashHex !== displaced?.fileHashHex ? external : null;
  return { displaced, observed };
}

export function RecoveryComparison({ comparison, local, base, disabled, merge, onAdopt, onEdit, onUseDisk, onUseExternal, onClose }: Props) {
  const [exportMessage, setExportMessage] = useState<string | null>(null);
  const [exporting, setExporting] = useState(false);
  const { official, detail, warnings } = comparison;
  const { displaced, observed } = comparisonExternalVersions(comparison);
  const baseVersion = detail?.base?.snapshot ?? base;

  async function exportLocal(snapshot: BookSaveTargetSnapshot) {
    setExporting(true);
    setExportMessage(null);
    try {
      const out = await window.zhibiShell.exportDraft(snapshot);
      if (out !== null) setExportMessage(`已另存：${out}`);
    } catch (error) {
      setExportMessage(errorMessage(error));
    } finally {
      setExporting(false);
    }
  }

  return (
    <section className="recovery-compare" data-testid="recovery-compare" aria-label="稿件比较">
      <div className="comparison-heading">
        <h2>稿件比较</h2>
        <button className="btn btn-ghost" type="button" data-testid="recovery-later" onClick={onClose}>稍后处理</button>
      </div>
      {warnings.length > 0 && <div className="notice-box" role="status">{warnings.join("；")}</div>}
      <div className="comparison-columns">
        {official === null
          ? <section><h3>正式路径</h3><p>磁盘稿不可用</p></section>
          : <Version label="正式路径现版" testId="recovery-official" snapshot={official} hash={official.fileHashHex} />}
        {local !== null && <Version label="本机稿" testId="recovery-local" snapshot={local} />}
      </div>
      {displaced !== null && <Version label="实际换出的外部稿" testId="recovery-external" snapshot={displaced.snapshot} hash={displaced.fileHashHex} />}
      {observed !== null && <Version label="保全的外部稿" testId={displaced === null ? "recovery-external" : "recovery-observed"}
        snapshot={observed.snapshot} hash={observed.fileHashHex} />}
      {baseVersion !== undefined && (
        <details><summary>共同基版</summary><pre className="raw-block" data-testid="recovery-base">{baseVersion.rawText}</pre></details>
      )}
      <div className="comparison-actions">
        {onAdopt && <button className="btn btn-primary" type="button" data-testid="recovery-adopt" disabled={disabled} onClick={onAdopt}>
          {merge ? "保存合并稿" : "采用本机稿并保存"}
        </button>}
        {onEdit && <button className="btn" type="button" data-testid="recovery-edit" disabled={disabled} onClick={onEdit}>载入本机稿修改</button>}
        {onUseDisk && <button className="btn" type="button" data-testid="recovery-use-disk" disabled={disabled} onClick={onUseDisk}>采用磁盘稿</button>}
        {onUseExternal && <button className="btn" type="button" data-testid="recovery-use-external" disabled={disabled} onClick={onUseExternal}>采用外部稿并保存</button>}
        {local && <button className="btn" type="button" data-testid="recovery-export" disabled={exporting} onClick={() => void exportLocal(local)}>另存本机稿…</button>}
      </div>
      {exportMessage !== null && <div role="status" data-testid="recovery-export-result">{exportMessage}</div>}
    </section>
  );
}

function Version({ label, testId, snapshot, hash }: {
  readonly label: string;
  readonly testId: string;
  readonly snapshot: BookSaveTargetSnapshot;
  readonly hash?: string;
}) {
  return (
    <section className="comparison-version">
      <h3>{label} {hash !== undefined && <span className="mono-tag">{hash.slice(0, 12)}</span>}
        {snapshot.hasBom && <span className="badge badge-neutral">BOM</span>}
      </h3>
      <pre className="raw-block" data-testid={testId}>{snapshot.rawText}</pre>
    </section>
  );
}

export function OrphanRecovery({ candidate, comparison, onClose }: {
  readonly candidate: BookRecoveryCandidate;
  readonly comparison: Comparison;
  readonly onClose: () => void;
}) {
  return (
    <section aria-label={`恢复 ${candidate.relPath}`}>
      <RecoveryComparison comparison={comparison} local={comparison.detail?.target.snapshot ?? null} onClose={onClose} />
    </section>
  );
}
