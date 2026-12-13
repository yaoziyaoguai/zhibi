import crypto from "node:crypto";
import { patchChapterOrder } from "./chapter-format.js";
import { patchForeshadow } from "./foreshadow-format.js";
import { initialImpact, inspectImpact, type Impact, type SourceChapter } from "./maintenance-impact.js";
import {
  MaintenanceConflict, MaintenancePending, maintenanceFile, type MaintenanceChange,
  type MaintenanceFile, type createMaintenanceStorage,
} from "./maintenance-transaction.js";
import {
  decodeUtf8Bytes, isPlainObject, parseBookPoint, parseChapterMarkdown, sha256Hex,
} from "./parse.js";
import { encodeTargetSnapshot, type BookSaveEnvironment, type BookSaveService } from "./save.js";
import {
  BookReadError, BookSaveError, type BookMaintenanceInput, type BookMaintenancePreview,
  type BookMaintenanceReceipt, type BookReadResult, type BookWorkspaceListing,
} from "./types.js";

function validateInput(raw: unknown): BookMaintenanceInput {
  const invalid = () => new BookSaveError("INVALID_MAINTENANCE_REQUEST", "请提供有效的维护动作、原句或章节标识。");
  if (!isPlainObject(raw)) throw invalid();
  const count = Object.keys(raw).length;
  const identifier = (id: unknown): id is string => typeof id === "string" && !!id && id.trim() === id &&
    !/[\0-\x1f\x7f\ud800-\udfff]/u.test(id);
  const { kind, chapterId, direction, id, note } = raw;
  if (kind === "move" && count === 3 && identifier(chapterId) && (direction === "up" || direction === "down")) {
    return { kind, chapterId, direction };
  }
  if (kind === "reopen" && count === 2 && identifier(id)) return { kind, id };
  if (count !== 3 || !isPlainObject(raw.at)) throw invalid();
  const at = parseBookPoint(raw.at);
  if (!at || Object.keys(raw.at).some(key => !["chapter", "after", "prefix", "suffix", "edge"].includes(key)) ||
      ("after" in at && [at.prefix, at.suffix].some(s => s !== undefined && /[\0\ud800-\udfff]/u.test(s)))) throw invalid();
  if (kind === "plant" && typeof note === "string" && note.trim() && !/[\0\ud800-\udfff]/u.test(note)) return { kind, note, at };
  if (kind === "resolve" && identifier(id)) return { kind, id, at };
  throw invalid();
}

function paths(listing: BookWorkspaceListing): string[] {
  return ["outline.yaml", ...listing.chapters.map(c => c.relPath), ...listing.entities.map(e => e.relPath),
    ...(listing.styles.present ? ["styles.yaml"] : [])].sort();
}

function sameFile(a: MaintenanceFile, b: MaintenanceFile) {
  return a.identity === b.identity && a.parent === b.parent && a.fileHashHex === b.fileHashHex && a.mode === b.mode;
}

function checkDrafts(impact: Impact, saves: BookSaveService): void {
  const chapters = new Set(impact.chapters.map(c => c.chapterId));
  const seen = new Set<string>();
  for (const candidate of saves.listRecoveries()) {
    if (!chapters.has(candidate.chapterId) || candidate.operation === "create") continue;
    // listRecoveries 按会话内序号降序排列，已保存的较新快照覆盖同一轮编辑的早期本机稿。
    const key = JSON.stringify([candidate.chapterId, candidate.editSessionId ?? candidate.saveId]);
    if (seen.has(key)) continue;
    seen.add(key);
    if (candidate.status !== "saved") {
      throw new MaintenanceConflict(`${candidate.chapterId} 有尚待处理的本机稿，请先核对恢复记录。`);
    }
  }
}

function planChanges(
  input: BookMaintenanceInput, token: string, impact: Impact, env: BookSaveEnvironment,
  readById: (id: string) => BookReadResult, saves: BookSaveService,
) {
  const listing = env.list();
  if (listing.diagnostics.length) {
    for (const issue of listing.diagnostics) impact.blockers.push(`${issue.diagnosticPath} · ${issue.message}`);
    return null;
  }
  const files = new Map<string, MaintenanceFile>();
  const sourcePaths = paths(listing);
  for (const rel of sourcePaths) files.set(rel, maintenanceFile(env.realBookRoot, rel));
  const chapters = new Map<string, SourceChapter>();
  for (const c of listing.chapters) {
    const parsed = parseChapterMarkdown(files.get(c.relPath)!.bytes);
    if (!parsed.valid || parsed.id !== c.id || parsed.order !== c.order || parsed.diagnostics.length) {
      throw new MaintenanceConflict(`${c.relPath} 章头已改变，请刷新目录。`);
    }
    chapters.set(c.id, parsed);
  }
  const entities = listing.entities.map(({ id, relPath }) => {
    const doc = readById(id);
    if (doc.kind !== "entity" || doc.fileHashHex !== files.get(relPath)!.fileHashHex || doc.diagnostics.length) {
      throw new MaintenanceConflict(`${relPath} 设定已变化，请刷新目录。`);
    }
    return doc;
  });
  const next = inspectImpact(input, `fs_${token.slice(0, 20)}`, listing, chapters, entities, impact);
  if (impact.blockers.length) return null;
  checkDrafts(impact, saves);
  const changes: MaintenanceChange[] = [];
  if (input.kind === "move") {
    for (const c of impact.chapters) {
      if (c.beforeOrder === c.afterOrder) continue;
      const chapter = chapters.get(c.chapterId)!;
      const rel = listing.chapters.find(item => item.id === c.chapterId)!.relPath;
      const rawText = patchChapterOrder(chapter.rawText, c.afterOrder);
      const target = encodeTargetSnapshot({ rawText, hasBom: chapter.hasBom });
      const parsed = parseChapterMarkdown(target);
      if (!parsed.valid || parsed.id !== chapter.id || parsed.order !== c.afterOrder ||
          parsed.body !== chapter.body || parsed.diagnostics.length) throw new Error("无法安全改动章头。");
      changes.push({ base: files.get(rel)!, target });
    }
  } else {
    const base = files.get("outline.yaml")!;
    const file = decodeUtf8Bytes(base.bytes);
    if (!file.ok) throw new Error(file.message);
    const rawText = patchForeshadow(file, input.kind, next!);
    changes.push({ base, target: encodeTargetSnapshot({ rawText, hasBom: file.hasBom }) });
  }
  if (!changes.length) throw new Error("没有可应用的变更。");
  const targets = new Map(changes.map(({ base, target }) => [base.relPath, sha256Hex(target)]));
  const digest = sha256Hex(Buffer.from(JSON.stringify([
    input, listing.book, impact, [...targets],
    [...files.values()].map(file => [file.relPath, file.identity, file.parent, file.fileHashHex, file.mode]),
  ])));
  // 新增、移走、重名和改卷要重扫目录。双文件交换的中间态只核对逐文件版本，不发布同序目录。
  function verify(applied: number) {
    const published = new Set(changes.slice(0, applied).map(item => item.base.relPath));
    if (applied === 0 || applied === changes.length) {
      const current = env.list();
      if (current.diagnostics.length || JSON.stringify(paths(current)) !== JSON.stringify(sourcePaths)) {
        throw new MaintenanceConflict("目录、身份或引用已改变，请重新预览。");
      }
      checkDrafts(impact, saves);
    }
    for (const [relPath, before] of files) {
      const current = maintenanceFile(env.realBookRoot, relPath);
      if (published.has(relPath) ? current.parent !== before.parent || current.fileHashHex !== targets.get(relPath)
        : !sameFile(current, before)) throw new MaintenanceConflict(`${relPath} 已更改，请重新预览。`);
    }
  }
  return { digest, changes, verify, foreshadowId: next?.id ?? null };
}

function detail(error: unknown) {
  return error instanceof Error ? error.message : String(error);
}

export function createMaintenanceService(
  env: BookSaveEnvironment,
  storage: ReturnType<typeof createMaintenanceStorage>,
  readById: (id: string) => BookReadResult,
  saves: BookSaveService,
) {
  const { mountId } = env;
  let confirmation: { token: string; digest: string } | undefined;

  function previewMaintenance(raw: BookMaintenanceInput): BookMaintenancePreview {
    const input = validateInput(raw);
    const impact = initialImpact(input);
    confirmation = undefined;
    let files: string[] = [];
    try {
      const token = crypto.randomBytes(32).toString("hex");
      const plan = storage.shared(() => planChanges(input, token, impact, env, readById, saves));
      if (plan) {
        files = plan.changes.map(c => c.base.relPath);
        storage.preflight(plan.changes);
        confirmation = { token, digest: plan.digest };
        return { mountId, ...impact, canApply: true, token, files };
      }
    } catch (error) {
      impact.blockers.push(detail(error));
    }
    return { mountId, ...impact, canApply: false, token: null, files };
  }

  function applyMaintenance(raw: BookMaintenanceInput, token: string): BookMaintenanceReceipt {
    const input = validateInput(raw);
    if (typeof token !== "string" || !token) throw new BookSaveError("INVALID_MAINTENANCE_REQUEST", "缺少确认令牌。");
    const failure = (status: "conflict" | "failed" | "indeterminate", message: string): BookMaintenanceReceipt =>
      ({ mountId, status, message, files: [], foreshadowId: null });
    if (!confirmation || token !== confirmation.token) return failure("conflict", "确认已过期，请重新预览。");
    const { digest } = confirmation;
    confirmation = undefined;
    const impact = initialImpact(input);
    let committing = false;
    try {
      const plan = storage.shared(() => planChanges(input, token, impact, env, readById, saves));
      if (!plan || plan.digest !== digest) return failure("conflict", impact.blockers.join(" ") || "预览版本已改变，请重新核对。");
      committing = true;
      const files = storage.commit(plan.changes, plan.verify);
      return { mountId, status: "saved", message: `已${impact.summary}。`, files, foreshadowId: plan.foreshadowId };
    } catch (error) {
      if (error instanceof MaintenancePending) return failure("indeterminate", detail(error));
      const conflict = !committing || error instanceof MaintenanceConflict || error instanceof BookReadError;
      return failure(conflict ? "conflict" : "failed", detail(error));
    }
  }
  return { previewMaintenance, applyMaintenance };
}
