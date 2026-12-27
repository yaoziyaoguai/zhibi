import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import {
  inspectRelativeEntryBoundary,
  shouldIgnoreDiscoveryEntry,
  verifyMountRootUnchanged,
} from "./boundary.js";
import { inspectBookDirectory } from "./inspect.js";
import { createMaintenanceService } from "./maintenance.js";
import { createMaintenanceStorage } from "./maintenance-transaction.js";
import {
  decodeUtf8Bytes,
  duplicateNarrativeIds,
  invalidFactEvidence,
  isPlainObject,
  parseBookFact,
  parseBookLorebookTrigger,
  parseBookQuoteRef,
  parseChapterMarkdown,
  parseStrictYamlMap,
  sha256Hex,
  type DecodedUtf8File,
  type ParsedChapterOutcome,
} from "./parse.js";
import {
  checkoutTokenOf,
  createBookSaveService,
  readGitCheckoutSnapshot,
} from "./save.js";
import {
  BookReadError,
  type BookChapterSummary,
  type BookCreateChapterRequest,
  type BookCreateChapterResult,
  type BookDiagnosticEntry,
  type BookDraftReceipt,
  type BookEntitySummary,
  type BookFact,
  type BookLorebookTrigger,
  type BookMetaSummary,
  type BookNarrativeDiagnostic,
  type BookPreserveDraftRequest,
  type BookQuoteRef,
  type BookReadRef,
  type BookReadResult,
  type BookRecoveryCandidate,
  type BookRecoveryDetail,
  type BookRepository,
  type BookSaveRequest,
  type BookSaveResult,
  type BookStyleProfileSummary,
  type BookVolumeItem,
  type BookWorkspaceListing,
  type PausedChapterGroup,
  type PausedEntityGroup,
} from "./types.js";

type ChapterHeader = Pick<Extract<ParsedChapterOutcome, { valid: true }>,
  "valid" | "id" | "order" | "title" | "pov" | "styleId" | "diagnostics" | "fileHashHex">;

interface CheckedHeader extends ChapterHeader {
  readonly identity?: string;
}

interface ScannedChapterRecord {
  readonly relPath: string;
  readonly volumeDirName: string;
  readonly registeredVolume: BookVolumeItem | null;
  readonly parsed: ChapterHeader | Extract<ParsedChapterOutcome, { valid: false }>;
}

type ParsedEntityOutcome =
  | {
      readonly valid: true;
      readonly extractedId: string;
      readonly name: string;
      readonly kind: string | null;
      readonly aliases: readonly string[];
      readonly facts: readonly BookFact[];
      readonly lorebook?: BookLorebookTrigger;
      readonly factCount: number;
      readonly diagnostics: readonly BookNarrativeDiagnostic[];
      readonly data: Record<string, unknown>;
      readonly decoded: DecodedUtf8File;
    }
  | {
      readonly valid: false;
      readonly extractedId: string | null;
      readonly message: string;
      readonly line?: number;
      readonly column?: number;
    };

interface ScannedEntityRecord {
  readonly relPath: string;
  readonly expectedFileId: string;
  readonly parsed: ParsedEntityOutcome;
}

interface DiscoveryState {
  readonly listing: BookWorkspaceListing;
  readonly headers: ReadonlyMap<string, CheckedHeader>;
  readonly healthyChaptersById: ReadonlyMap<string, BookChapterSummary>;
  readonly healthyEntitiesById: ReadonlyMap<string, BookEntitySummary>;
  readonly duplicateChapterPathsById: ReadonlyMap<string, ReadonlyArray<string>>;
  readonly pausedEntitiesById: ReadonlyMap<string, PausedEntityGroup>;
  readonly previewableDiagnosticsByPath: ReadonlyMap<string, ReadonlyArray<BookDiagnosticEntry>>;
}

function parseEntityYamlBytes(rawBytes: Uint8Array, relPath: string): ParsedEntityOutcome {
  const decoded = decodeUtf8Bytes(rawBytes);
  if (!decoded.ok) return { valid: false, extractedId: null, message: decoded.message };

  const yamlParsed = parseStrictYamlMap(decoded.text, 0);
  if (!yamlParsed.ok) {
    return {
      valid: false,
      extractedId: null,
      message: `设定 YAML 损坏：${yamlParsed.message}`,
      ...(yamlParsed.line !== undefined ? { line: yamlParsed.line } : {}),
      ...(yamlParsed.column !== undefined ? { column: yamlParsed.column } : {}),
    };
  }

  const doc = yamlParsed.value;
  const extractedId =
    typeof doc.id === "string" && doc.id.trim().length > 0 && doc.id === doc.id.trim()
      ? doc.id
      : null;
  if (extractedId === null) {
    return { valid: false, extractedId, message: "设定 YAML 缺少有效的非空字符串 id" };
  }
  if (typeof doc.name !== "string" || doc.name.trim().length === 0) {
    return { valid: false, extractedId, message: `设定 YAML 缺少有效的非空字符串 name（实体 ID: ${extractedId}）` };
  }

  let entityKind: string | null = null;
  if (doc.kind !== undefined && doc.kind !== null) {
    if (typeof doc.kind !== "string" || doc.kind.trim().length === 0) {
      return { valid: false, extractedId, message: "设定 YAML 的 kind 字段须为非空字符串" };
    }
    entityKind = doc.kind;
  }

  let aliases: readonly string[] = [];
  if (doc.aliases !== undefined && doc.aliases !== null) {
    if (!Array.isArray(doc.aliases) || !doc.aliases.every((a): a is string => typeof a === "string")) {
      return { valid: false, extractedId, message: "设定 YAML 的 aliases 字段须为字符串数组" };
    }
    aliases = doc.aliases;
  }

  let lorebook: BookLorebookTrigger | undefined;
  if (doc.lorebook !== undefined && doc.lorebook !== null) {
    const parsedLorebook = parseBookLorebookTrigger(doc.lorebook);
    if (!parsedLorebook.ok) {
      return { valid: false, extractedId, message: `设定 YAML 的 ${parsedLorebook.field} 无效：${parsedLorebook.message}` };
    }
    lorebook = parsedLorebook.value;
  }

  let rawFacts: readonly Record<string, unknown>[] = [];
  if (doc.facts !== undefined && doc.facts !== null) {
    if (!Array.isArray(doc.facts) || !doc.facts.every(isPlainObject)) {
      return { valid: false, extractedId, message: "设定 YAML 的 facts 字段须为对象数组" };
    }
    rawFacts = doc.facts;
  }

  const duplicateIds = duplicateNarrativeIds(rawFacts);
  const facts: BookFact[] = [];
  const diagnostics: BookNarrativeDiagnostic[] = [];
  for (const [i, item] of rawFacts.entries()) {
    const at = `facts[${i}]`;
    const parsed = parseBookFact(item, at);
    if (parsed.ok && !duplicateIds.has(parsed.value.id)) {
      facts.push(parsed.value);
      continue;
    }
    const issue = parsed.ok ? { field: `${at}.id`, message: "事实 ID 不唯一。" } : parsed;
    diagnostics.push({
      code: "INVALID_FACT", field: issue.field, message: `${issue.field}：${issue.message}`,
      diagnosticPath: relPath, category: "entity", entityId: extractedId, previewable: true,
      ...(typeof item.id === "string" ? { factId: item.id } : {}),
      evidence: invalidFactEvidence(item),
    });
  }
  return {
    valid: true, extractedId, name: doc.name, kind: entityKind, aliases, facts, diagnostics,
    ...(lorebook !== undefined ? { lorebook } : {}),
    factCount: rawFacts.length, data: doc, decoded,
  };
}

function discoverStyles(
  realBookRoot: string,
  diagnostics: BookDiagnosticEntry[],
): {
  readonly present: boolean;
  readonly healthy: boolean;
  readonly fileHashHex: string | null;
  readonly profiles: ReadonlyArray<BookStyleProfileSummary>;
} {
  const boundary = inspectRelativeEntryBoundary(realBookRoot, "styles.yaml");
  if (boundary.status === "missing") {
    return { present: false, healthy: true, fileHashHex: null, profiles: [] };
  }

  if (boundary.status === "outside_symlink") {
    diagnostics.push({
      diagnosticPath: "styles.yaml",
      category: "styles",
      code: "OUTSIDE_SYMLINK",
      message: "可选文风文件 styles.yaml 链接指向书根之外，已拦截目标读取。",
      previewable: true,
    });
    return { present: true, healthy: false, fileHashHex: null, profiles: [] };
  }

  if (boundary.status !== "inside_file") {
    diagnostics.push({
      diagnosticPath: "styles.yaml",
      category: "styles",
      code: "BROKEN_OR_NON_REGULAR_FILE",
      message: `styles.yaml 状态异常（${boundary.status}）。`,
      previewable: true,
    });
    return { present: true, healthy: false, fileHashHex: null, profiles: [] };
  }

  const rawBytes = fs.readFileSync(boundary.resolvedPath);
  const decoded = decodeUtf8Bytes(rawBytes);
  if (!decoded.ok) {
    diagnostics.push({
      diagnosticPath: "styles.yaml",
      category: "styles",
      code: "INVALID_STYLES_YAML",
      message: `styles.yaml 编码错误：${decoded.message}`,
      previewable: true,
    });
    return { present: true, healthy: false, fileHashHex: decoded.fileHashHex, profiles: [] };
  }

  const parsed = parseStrictYamlMap(decoded.text, 0);
  if (!parsed.ok) {
    diagnostics.push({
      diagnosticPath: "styles.yaml",
      category: "styles",
      code: "INVALID_STYLES_YAML",
      message: `styles.yaml 解析失败：${parsed.message}`,
      previewable: true,
      ...(parsed.line !== undefined ? { line: parsed.line } : {}),
      ...(parsed.column !== undefined ? { column: parsed.column } : {}),
    });
    return { present: true, healthy: false, fileHashHex: decoded.fileHashHex, profiles: [] };
  }

  const rawProfiles = parsed.value.profiles;
  if (!Array.isArray(rawProfiles)) {
    diagnostics.push({
      diagnosticPath: "styles.yaml",
      category: "styles",
      code: "INVALID_STYLES_YAML",
      message: "styles.yaml 缺少有效的 profiles 数组。",
      previewable: true,
    });
    return { present: true, healthy: false, fileHashHex: decoded.fileHashHex, profiles: [] };
  }

  const profiles: BookStyleProfileSummary[] = [];
  const seenIds = new Set<string>();
  for (let i = 0; i < rawProfiles.length; i++) {
    const item = rawProfiles[i];
    if (
      !isPlainObject(item) ||
      typeof item.id !== "string" ||
      item.id.trim().length === 0 ||
      typeof item.name !== "string" ||
      item.name.trim().length === 0
    ) {
      diagnostics.push({
        diagnosticPath: "styles.yaml",
        category: "styles",
        code: "INVALID_STYLES_YAML",
        message: `styles.yaml profiles[${i}] 缺少有效的 id 或 name。`,
        previewable: true,
      });
      return { present: true, healthy: false, fileHashHex: decoded.fileHashHex, profiles: [] };
    }
    if (seenIds.has(item.id)) {
      diagnostics.push({
        diagnosticPath: "styles.yaml",
        category: "styles",
        code: "INVALID_STYLES_YAML",
        message: `styles.yaml 中存在重复的文风档案 ID "${item.id}"。`,
        previewable: true,
      });
      return { present: true, healthy: false, fileHashHex: decoded.fileHashHex, profiles: [] };
    }
    seenIds.add(item.id);
    const directives = Array.isArray(item.directives)
      ? item.directives.filter((d): d is string => typeof d === "string")
      : [];
    const bannedTerms = Array.isArray(item.bannedTerms)
      ? item.bannedTerms.filter((b): b is string => typeof b === "string")
      : [];
    const examples: BookQuoteRef[] = [];
    const field = `profiles[${i}].examples`;
    const invalidExample = (field: string, message: string) => {
      diagnostics.push({
        diagnosticPath: "styles.yaml", category: "styles", previewable: true,
        code: "INVALID_STYLE_EXAMPLE", field, message: `${field}：${message}`,
      });
    };
    if (Array.isArray(item.examples)) {
      for (const [j, example] of item.examples.entries()) {
        const quote = parseBookQuoteRef(example);
        if (quote !== null) examples.push(quote);
        else invalidExample(`${field}[${j}]`, "样章引用须指定章 ID 与精确原句。");
      }
    } else if (item.examples !== undefined) {
      invalidExample(field, "样章引用须为数组。");
    }
    profiles.push({ id: item.id, name: item.name, directives, bannedTerms, examples });
  }

  return { present: true, healthy: true, fileHashHex: decoded.fileHashHex, profiles };
}

function chapterNarrativeDiagnostics(
  relPath: string,
  volumeId: string,
  parsed: ChapterHeader,
): BookNarrativeDiagnostic[] {
  return parsed.diagnostics.map((diag) => ({
    ...diag, diagnosticPath: relPath, category: "chapter", chapterId: parsed.id, volumeId,
    message: `${diag.field}：${diag.message}`, previewable: true,
  }));
}

function chapterIdentity(file: string) {
  const stat = fs.lstatSync(file, { bigint: true, throwIfNoEntry: false });
  // 其他卷上不可靠的粗粒度时间、硬链接和非普通文件不能用于免读。
  if (!stat?.isFile() || stat.nlink !== 1n || stat.ctimeNs % 1_000_000n === 0n) return;
  return [stat.dev, stat.ino, stat.birthtimeNs, stat.ctimeNs, stat.mtimeNs, stat.size].join(":");
}

function mountedHeader(file: string, direct: boolean, known?: CheckedHeader, savingChapterId?: string):
    CheckedHeader | Extract<ParsedChapterOutcome, { valid: false }> {
  const before = direct && process.platform === "darwin" ? chapterIdentity(file) : undefined;
  // 仅保存时查重可复用未变邻章。目标、路径变更或普通 list 均读取原始字节，不能只凭大小和 mtime。
  if (savingChapterId && known && known.id !== savingChapterId && before && before === known.identity) return known;
  const raw = fs.readFileSync(file);
  const parsed = known && sha256Hex(raw) === known.fileHashHex ? known : parseChapterMarkdown(raw);
  if (!parsed.valid) return parsed;
  const { id, order, title, pov, styleId, diagnostics, fileHashHex } = parsed;
  const identity = before && before === chapterIdentity(file) ? before : undefined;
  return { valid: true, id, order, title, pov, styleId, diagnostics, fileHashHex, identity };
}

export function scanBookDiscovery(
  mountId: string,
  bookDir: string,
  realBookRoot: string,
  bookMeta: BookMetaSummary,
  outlineDiagnostics: readonly BookNarrativeDiagnostic[] = [],
) {
  // 索引 Worker 需要每一章的完整正文，不能沿用挂载端的目录摘要。
  return discoverBook(mountId, bookDir, realBookRoot, bookMeta, outlineDiagnostics);
}

function* discoverBook(
  mountId: string,
  bookDir: string,
  realBookRoot: string,
  bookMeta: BookMetaSummary,
  outlineDiagnostics: readonly BookNarrativeDiagnostic[],
  previous?: ReadonlyMap<string, CheckedHeader>,
  savingChapterId?: string,
): Generator<{ relPath: string; parsed: ParsedChapterOutcome } | null, DiscoveryState, void> {
  const diagnostics: BookDiagnosticEntry[] = [...outlineDiagnostics];
  const headers = new Map<string, CheckedHeader>();
  const styles = discoverStyles(realBookRoot, diagnostics);

  // ─── 1. 扫描章节候选（manuscript/<volumeId>/*.md） ───
  const registeredVolumesById = new Map<string, BookVolumeItem>();
  for (const vol of bookMeta.volumes) {
    registeredVolumesById.set(vol.id, vol);
  }

  const scannedChapters: ScannedChapterRecord[] = [];
  const allPathsByChapterId = new Map<string, string[]>();

  const manuscriptBoundary = inspectRelativeEntryBoundary(realBookRoot, "manuscript");
  if (manuscriptBoundary.status === "outside_symlink") {
    diagnostics.push({
      diagnosticPath: "manuscript",
      category: "directory",
      code: "OUTSIDE_SYMLINK",
      message: "章节目录 manuscript 为指向书根之外的符号链接，已拦截遍历。",
      previewable: false,
    });
  } else if (
    manuscriptBoundary.status !== "missing" &&
    manuscriptBoundary.status !== "inside_directory"
  ) {
    diagnostics.push({
      diagnosticPath: "manuscript",
      category: "directory",
      code: "BROKEN_OR_NON_REGULAR_FILE",
      message: `manuscript 条目不是有效目录（${manuscriptBoundary.status}）。`,
      previewable: false,
    });
  } else if (manuscriptBoundary.status === "inside_directory") {
    const volDirNames = fs.readdirSync(manuscriptBoundary.resolvedPath).sort();
    for (const volDirName of volDirNames) {
      if (shouldIgnoreDiscoveryEntry(volDirName)) continue;

      const volRel = `manuscript/${volDirName}`;
      const volBoundary = inspectRelativeEntryBoundary(realBookRoot, volRel);
      if (volBoundary.status === "outside_symlink") {
        diagnostics.push({
          diagnosticPath: volRel,
          category: "directory",
          code: "OUTSIDE_SYMLINK",
          volumeId: volDirName,
          isOrphanVolume: !registeredVolumesById.has(volDirName),
          message: `卷目录 ${volRel} 链接指向书根之外，已拦截遍历。`,
          previewable: false,
        });
        continue;
      }
      if (volBoundary.status === "broken_symlink") {
        diagnostics.push({
          diagnosticPath: volRel,
          category: "directory",
          code: "BROKEN_OR_NON_REGULAR_FILE",
          volumeId: volDirName,
          isOrphanVolume: !registeredVolumesById.has(volDirName),
          message: `卷目录 ${volRel} 为损坏链接。`,
          previewable: false,
        });
        continue;
      }
      if (volBoundary.status !== "inside_directory") {
        // manuscript/ 根下的普通文件不在约定层级 manuscript/<volumeId>/*.md 内
        continue;
      }

      const registeredVolume = registeredVolumesById.get(volDirName) ?? null;
      const isOrphanVolume = registeredVolume === null;
      const fileNames = fs.readdirSync(volBoundary.resolvedPath).sort();

      for (const fileName of fileNames) {
        if (shouldIgnoreDiscoveryEntry(fileName)) continue;
        if (!fileName.endsWith(".md")) continue;

        const relPath = `${volRel}/${fileName}`;
        const fileBoundary = inspectRelativeEntryBoundary(realBookRoot, relPath);
        if (fileBoundary.status === "outside_symlink") {
          diagnostics.push({
            diagnosticPath: relPath,
            category: "chapter",
            code: "OUTSIDE_SYMLINK",
            volumeId: volDirName,
            isOrphanVolume,
            message: `章节文件 ${relPath} 链接指向书根之外，仅显示链接路径。`,
            previewable: true,
          });
          continue;
        }
        if (fileBoundary.status !== "inside_file") {
          diagnostics.push({
            diagnosticPath: relPath,
            category: "chapter",
            code: "BROKEN_OR_NON_REGULAR_FILE",
            volumeId: volDirName,
            isOrphanVolume,
            message: `章节条目 ${relPath} 状态异常（${fileBoundary.status}）。`,
            previewable: true,
          });
          continue;
        }

        const file = fileBoundary.resolvedPath;
        let parsed: ScannedChapterRecord["parsed"];
        if (previous) {
          parsed = mountedHeader(file, file === path.join(realBookRoot, relPath), previous.get(relPath), savingChapterId);
          if (parsed.valid) headers.set(relPath, parsed);
        } else {
          const result = parseChapterMarkdown(fs.readFileSync(file));
          parsed = result;
          yield { relPath, parsed: result };
        }
        const candidateId = parsed.valid ? parsed.id : parsed.extractedId;
        if (candidateId !== null) {
          const list = allPathsByChapterId.get(candidateId);
          if (list) list.push(relPath);
          else allPathsByChapterId.set(candidateId, [relPath]);
        }

        scannedChapters.push({
          relPath,
          volumeDirName: volDirName,
          registeredVolume,
          parsed,
        });
      }
    }
  }

  // 全书章 ID 查重（包含已登记卷、孤儿卷、以及缺 order 等不完整章头中可确定的章 ID）
  const duplicateChapterPathsById = new Map<string, ReadonlyArray<string>>();
  const pausedChapterIds: PausedChapterGroup[] = [];
  for (const [chId, paths] of [...allPathsByChapterId.entries()].sort(([a], [b]) =>
    a < b ? -1 : a > b ? 1 : 0,
  )) {
    if (paths.length > 1) {
      duplicateChapterPathsById.set(chId, paths);
      pausedChapterIds.push({ id: chId, paths });
    }
  }

  interface HealthyChapterCandidate {
    readonly id: string;
    readonly volumeId: string;
    readonly volumeTitle: string;
    readonly volumeIndex: number;
    readonly order: number;
    readonly title: string;
    readonly relPath: string;
    readonly pov: BookChapterSummary["pov"];
    readonly styleId: string | null;
  }

  const healthyChapterCandidates: HealthyChapterCandidate[] = [];

  for (const item of scannedChapters) {
    const { relPath, volumeDirName, registeredVolume, parsed } = item;
    const isOrphanVolume = registeredVolume === null;
    const candidateId = parsed.valid ? parsed.id : parsed.extractedId;
    const dupPaths = candidateId ? duplicateChapterPathsById.get(candidateId) : undefined;

    if (dupPaths) {
      const peerPaths = dupPaths.filter((p) => p !== relPath);
      const extraNotes: string[] = [];
      if (isOrphanVolume) {
        extraNotes.push(`位于孤儿卷 "${volumeDirName}"`);
      }
      if (!parsed.valid) {
        extraNotes.push(parsed.message);
      }
      const suffix = extraNotes.length > 0 ? `（另：${extraNotes.join("；")}）` : "";
      diagnostics.push({
        diagnosticPath: relPath,
        category: "chapter",
        code: "DUPLICATE_CHAPTER_ID",
        chapterId: candidateId!,
        volumeId: volumeDirName,
        isOrphanVolume,
        relatedPaths: dupPaths,
        message: `章 ID "${candidateId}" 与 ${peerPaths.join("、")} 重复，已暂停按该 ID 读写${suffix}。`,
        previewable: true,
      });
      continue;
    }

    if (!parsed.valid) {
      diagnostics.push({
        diagnosticPath: relPath,
        category: "chapter",
        code: "INVALID_CHAPTER_FRONTMATTER",
        ...(parsed.extractedId ? { chapterId: parsed.extractedId } : {}),
        volumeId: volumeDirName,
        isOrphanVolume,
        ...(parsed.line !== undefined ? { line: parsed.line } : {}),
        ...(parsed.column !== undefined ? { column: parsed.column } : {}),
        message: parsed.message,
        previewable: true,
      });
      continue;
    }

    if (isOrphanVolume) {
      diagnostics.push({
        diagnosticPath: relPath,
        category: "chapter",
        code: "ORPHAN_VOLUME_CHAPTER",
        chapterId: parsed.id,
        volumeId: volumeDirName,
        isOrphanVolume: true,
        message: `所在子目录 "${volumeDirName}" 未在 outline.yaml 登记为卷，不纳入阅读顺序，仅供按路径只读预览。`,
        previewable: true,
      });
      continue;
    }

    diagnostics.push(...chapterNarrativeDiagnostics(relPath, registeredVolume.id, parsed));
    healthyChapterCandidates.push({
      id: parsed.id,
      volumeId: registeredVolume.id,
      volumeTitle: registeredVolume.title,
      volumeIndex: registeredVolume.index,
      order: parsed.order,
      title: parsed.title,
      relPath,
      pov: parsed.pov && { ...parsed.pov },
      styleId: parsed.styleId,
    });
  }

  // 检查同卷 order 重复（ID 各自唯一时仍可按 ID 独立读取，但记录顺序冲突诊断）
  const chaptersByVolAndOrder = new Map<string, HealthyChapterCandidate[]>();
  for (const ch of healthyChapterCandidates) {
    const key = `${ch.volumeId}::${ch.order}`;
    const bucket = chaptersByVolAndOrder.get(key);
    if (bucket) bucket.push(ch);
    else chaptersByVolAndOrder.set(key, [ch]);
  }

  healthyChapterCandidates.sort((a, b) => {
    if (a.volumeIndex !== b.volumeIndex) return a.volumeIndex - b.volumeIndex;
    if (a.order !== b.order) return a.order - b.order;
    return a.relPath < b.relPath ? -1 : a.relPath > b.relPath ? 1 : 0;
  });

  const chapters: BookChapterSummary[] = [];
  const healthyChaptersById = new Map<string, BookChapterSummary>();

  for (const ch of healthyChapterCandidates) {
    const group = chaptersByVolAndOrder.get(`${ch.volumeId}::${ch.order}`)!;
    const hasOrderConflict = group.length > 1;
    const orderConflictPaths = hasOrderConflict ? group.map((g) => g.relPath) : [];

    if (hasOrderConflict) {
      const peers = group.filter((g) => g.relPath !== ch.relPath).map((g) => `${g.id} (${g.relPath})`);
      diagnostics.push({
        diagnosticPath: ch.relPath,
        category: "chapter",
        code: "DUPLICATE_CHAPTER_ORDER",
        chapterId: ch.id,
        volumeId: ch.volumeId,
        isOrphanVolume: false,
        relatedPaths: orderConflictPaths,
        message: `卷 "${ch.volumeId}" 内 order=${ch.order} 与 ${peers.join("、")} 重复；各章仍可按唯一章 ID 独立读取，依赖该先后次序的操作已暂停。`,
        previewable: false,
      });
    }

    const summary: BookChapterSummary = {
      ...ch,
      hasOrderConflict,
      orderConflictPaths,
    };
    chapters.push(summary);
    healthyChaptersById.set(summary.id, summary);
  }

  // ─── 2. 扫描实体设定候选（codex/<entityId>.yaml） ───
  const scannedEntities: ScannedEntityRecord[] = [];
  const allPathsByEntityId = new Map<string, string[]>();

  const codexBoundary = inspectRelativeEntryBoundary(realBookRoot, "codex");
  if (codexBoundary.status === "outside_symlink") {
    diagnostics.push({
      diagnosticPath: "codex",
      category: "directory",
      code: "OUTSIDE_SYMLINK",
      message: "设定目录 codex 为指向书根之外的符号链接，已拦截遍历。",
      previewable: false,
    });
  } else if (codexBoundary.status !== "missing" && codexBoundary.status !== "inside_directory") {
    diagnostics.push({
      diagnosticPath: "codex",
      category: "directory",
      code: "BROKEN_OR_NON_REGULAR_FILE",
      message: `codex 条目不是有效目录（${codexBoundary.status}）。`,
      previewable: false,
    });
  } else if (codexBoundary.status === "inside_directory") {
    const fileNames = fs.readdirSync(codexBoundary.resolvedPath).sort();
    for (const fileName of fileNames) {
      if (shouldIgnoreDiscoveryEntry(fileName)) continue;
      if (!fileName.endsWith(".yaml")) continue;

      const relPath = `codex/${fileName}`;
      const expectedFileId = fileName.slice(0, -".yaml".length);
      const fileBoundary = inspectRelativeEntryBoundary(realBookRoot, relPath);

      if (fileBoundary.status === "outside_symlink") {
        diagnostics.push({
          diagnosticPath: relPath,
          category: "entity",
          code: "OUTSIDE_SYMLINK",
          message: `设定文件 ${relPath} 链接指向书根之外，仅显示链接路径。`,
          previewable: true,
        });
        continue;
      }
      if (fileBoundary.status !== "inside_file") {
        diagnostics.push({
          diagnosticPath: relPath,
          category: "entity",
          code: "BROKEN_OR_NON_REGULAR_FILE",
          message: `设定条目 ${relPath} 状态异常（${fileBoundary.status}）。`,
          previewable: true,
        });
        continue;
      }

      const rawBytes = fs.readFileSync(fileBoundary.resolvedPath);
      const parsed = parseEntityYamlBytes(rawBytes, relPath);
      if (parsed.extractedId !== null) {
        const list = allPathsByEntityId.get(parsed.extractedId);
        if (list) list.push(relPath);
        else allPathsByEntityId.set(parsed.extractedId, [relPath]);
      }
      scannedEntities.push({
        relPath,
        expectedFileId,
        parsed,
      });
      yield null;
    }
  }

  const entities: BookEntitySummary[] = [];
  const healthyEntitiesById = new Map<string, BookEntitySummary>();
  const pausedEntitiesById = new Map<string, PausedEntityGroup>();

  const recordPausedEntity = (id: string, pathItem: string, reason: string) => {
    const existing = pausedEntitiesById.get(id);
    if (!existing) {
      pausedEntitiesById.set(id, { id, paths: [pathItem], reason });
    } else if (!existing.paths.includes(pathItem)) {
      pausedEntitiesById.set(id, {
        id,
        paths: [...existing.paths, pathItem],
        reason: existing.reason,
      });
    }
  };

  for (const item of scannedEntities) {
    const { relPath, expectedFileId, parsed } = item;
    const extractedId = parsed.extractedId;
    const sameIdPaths = extractedId ? allPathsByEntityId.get(extractedId) : undefined;

    if (extractedId && sameIdPaths && sameIdPaths.length > 1) {
      const peers = sameIdPaths.filter((p) => p !== relPath);
      diagnostics.push({
        diagnosticPath: relPath,
        category: "entity",
        code: "DUPLICATE_ENTITY_ID",
        entityId: extractedId,
        relatedPaths: sameIdPaths,
        message: `实体 ID "${extractedId}" 与 ${peers.join("、")} 重复，该实体待复核，已暂停按 ID 读取。`,
        previewable: true,
      });
      recordPausedEntity(extractedId, relPath, "多个设定文件声明同一实体 ID");
      continue;
    }

    if (!parsed.valid) {
      diagnostics.push({
        diagnosticPath: relPath,
        category: "entity",
        code: "INVALID_ENTITY_YAML",
        ...(extractedId ? { entityId: extractedId } : {}),
        ...(parsed.line !== undefined ? { line: parsed.line } : {}),
        ...(parsed.column !== undefined ? { column: parsed.column } : {}),
        message: parsed.message,
        previewable: true,
      });
      if (extractedId) {
        recordPausedEntity(extractedId, relPath, parsed.message);
      }
      continue;
    }

    if (parsed.extractedId !== expectedFileId) {
      diagnostics.push({
        diagnosticPath: relPath,
        category: "entity",
        code: "ENTITY_ID_FILENAME_MISMATCH",
        entityId: parsed.extractedId,
        message: `设定文件名 "${expectedFileId}.yaml" 与内部 id "${parsed.extractedId}" 不一致，待复核，已暂停按 ID 读取。`,
        previewable: true,
      });
      recordPausedEntity(
        parsed.extractedId,
        relPath,
        `文件名与内部实体 ID "${parsed.extractedId}" 不符`,
      );
      continue;
    }

    diagnostics.push(...parsed.diagnostics);
    const summary: BookEntitySummary = {
      id: parsed.extractedId,
      relPath,
      kind: parsed.kind,
      name: parsed.name,
      aliases: parsed.aliases,
      factCount: parsed.factCount,
      ...(parsed.lorebook !== undefined ? { lorebook: parsed.lorebook } : {}),
    };
    entities.push(summary);
    healthyEntitiesById.set(summary.id, summary);
  }

  const pausedEntityIds = [...pausedEntitiesById.values()].sort((a, b) =>
    a.id < b.id ? -1 : a.id > b.id ? 1 : 0,
  );

  const previewableDiagnosticsByPath = new Map<string, BookDiagnosticEntry[]>();
  for (const diag of diagnostics) {
    if (!diag.previewable) continue;
    const bucket = previewableDiagnosticsByPath.get(diag.diagnosticPath);
    if (bucket) bucket.push(diag);
    else previewableDiagnosticsByPath.set(diag.diagnosticPath, [diag]);
  }

  const listing: BookWorkspaceListing = {
    mountId,
    bookDir,
    book: bookMeta,
    chapters,
    entities,
    styles,
    diagnostics,
    pausedChapterIds,
    pausedEntityIds,
  };

  return {
    listing,
    headers,
    healthyChaptersById,
    healthyEntitiesById,
    duplicateChapterPathsById,
    pausedEntitiesById,
    previewableDiagnosticsByPath,
  };
}

function buildDiscoveryState(
  mountId: string,
  bookDir: string,
  realBookRoot: string,
  bookMeta: BookMetaSummary,
  outlineDiagnostics: readonly BookNarrativeDiagnostic[],
  previous: ReadonlyMap<string, CheckedHeader> = new Map(),
  savingChapterId?: string,
): DiscoveryState {
  const scan = discoverBook(mountId, bookDir, realBookRoot, bookMeta, outlineDiagnostics, previous, savingChapterId);
  let step = scan.next();
  while (!step.done) step = scan.next();
  return step.value;
}

function validateReadRef(ref: unknown): BookReadRef {
  if (!isPlainObject(ref)) {
    throw new BookReadError("INVALID_READ_REF", "read(ref) 参数必须为对象");
  }
  const hasId = ref.id !== undefined;
  const hasDiag = ref.diagnosticPath !== undefined;
  if (hasId === hasDiag) {
    throw new BookReadError(
      "INVALID_READ_REF",
      "read(ref) 必须且只能传入 { id } 或 { diagnosticPath } 之一",
    );
  }
  if (hasId) {
    if (typeof ref.id !== "string" || ref.id.trim().length === 0) {
      throw new BookReadError("INVALID_READ_REF", "read({ id }) 的 id 须为非空字符串");
    }
    return { id: ref.id };
  }
  if (typeof ref.diagnosticPath !== "string" || ref.diagnosticPath.trim().length === 0) {
    throw new BookReadError(
      "INVALID_READ_REF",
      "read({ diagnosticPath }) 的 diagnosticPath 须为非空书内相对路径",
    );
  }
  return { diagnosticPath: ref.diagnosticPath };
}

export interface MountV1BookOptions {
  /** 本机恢复区根目录（userData/recovery）；缺失时保存与恢复返回能力不可用 */
  readonly recoveryRoot?: string;
  /** Darwin 原子交换 helper 可执行文件；缺失时保存拒绝改动正式路径 */
  readonly swapHelperPath?: string;
}

/**
 * 挂载一本已识别的 v1 书库。读取路径从不修改书内文件；新建与保存只通过
 * 受控 save 端口进行，并依赖恢复区与同目录原子交换 helper。
 */
export function mountV1Book(
  bookDir: string,
  options: MountV1BookOptions = {},
): BookRepository {
  const initialInspection = inspectBookDirectory(bookDir);
  if (initialInspection.kind !== "v1") {
    throw new Error(
      `拒绝挂载非 v1 书库目录（${initialInspection.diagnostic.code}）：${initialInspection.diagnostic.title}`,
    );
  }

  const mountId = `mount_${crypto.randomBytes(6).toString("hex")}`;
  const entryBookDir = initialInspection.bookDir;
  const realBookRoot = initialInspection.realBookRoot;
  const bookId = initialInspection.book.id;

  const environment = {
    entryBookDir, realBookRoot, bookId, mountId,
    recoveryRoot: options.recoveryRoot ?? null,
    swapHelperPath: options.swapHelperPath ?? null,
    initialCheckout: readGitCheckoutSnapshot(realBookRoot),
    list: refreshAndList,
  };
  const storage = createMaintenanceStorage(environment);
  storage.recover();
  let currentState: DiscoveryState;
  storage.shared(() => refreshAndList());

  function refreshAndList(savingChapterId?: string): BookWorkspaceListing {
    if (!verifyMountRootUnchanged(entryBookDir, realBookRoot)) {
      throw new BookReadError(
        "OUTSIDE_BOOK_BOUNDARY",
        `书库根目录实际位置已发生变更，拒绝继续访问：${entryBookDir}`,
      );
    }
    const rechecked = inspectBookDirectory(entryBookDir);
    if (
      rechecked.kind !== "v1" || rechecked.realBookRoot !== realBookRoot ||
      rechecked.book.id !== bookId
    ) {
      throw new BookReadError(
        "DOCUMENT_CHANGED_ON_DISK",
        rechecked.kind === "diagnostic"
          ? `书库目录状态已变更为只读诊断（${rechecked.diagnostic.code}）：${rechecked.diagnostic.title}`
          : "书库根目录实际位置已发生变更",
      );
    }
    currentState = buildDiscoveryState(mountId, entryBookDir, realBookRoot, rechecked.book, rechecked.diagnostics,
      currentState?.headers, savingChapterId);
    return currentState.listing;
  }

  function readById(id: string): BookReadResult {
    if (!verifyMountRootUnchanged(entryBookDir, realBookRoot)) {
      throw new BookReadError(
        "OUTSIDE_BOOK_BOUNDARY",
        `书库根目录实际位置已发生变更，拒绝读取 ID "${id}"`,
      );
    }

    const dupChapterPaths = currentState.duplicateChapterPathsById.get(id);
    if (dupChapterPaths) {
      throw new BookReadError(
        "DUPLICATE_CHAPTER_ID",
        `章 ID "${id}" 存在多份冲突原件（${dupChapterPaths.join("、")}），已暂停按 ID 读取，请按 diagnosticPath 分别预览各份原件。`,
      );
    }

    const pausedEntity = currentState.pausedEntitiesById.get(id);
    if (pausedEntity) {
      throw new BookReadError(
        "PAUSED_ENTITY_ID",
        `实体 ID "${id}" 处于待复核状态（${pausedEntity.reason}：${pausedEntity.paths.join("、")}），已暂停按 ID 读取，请按 diagnosticPath 预览原件。`,
      );
    }

    const chapterSummary = currentState.healthyChaptersById.get(id);
    const entitySummary = currentState.healthyEntitiesById.get(id);

    if (chapterSummary && entitySummary) {
      throw new BookReadError(
        "AMBIGUOUS_DOCUMENT_ID",
        `ID "${id}" 同时存在于章节 (${chapterSummary.relPath}) 与设定 (${entitySummary.relPath})，身份存在歧义。`,
      );
    }

    if (chapterSummary) {
      const checkoutBefore = checkoutTokenOf(readGitCheckoutSnapshot(realBookRoot));
      const boundary = inspectRelativeEntryBoundary(realBookRoot, chapterSummary.relPath);
      if (boundary.status === "outside_symlink") {
        throw new BookReadError(
          "OUTSIDE_BOOK_BOUNDARY",
          `章节路径已变为越界符号链接，已拒绝读取：${chapterSummary.relPath}`,
        );
      }
      if (boundary.status !== "inside_file") {
        throw new BookReadError(
          "DOCUMENT_CHANGED_ON_DISK",
          `章节文件已不存在或不可用（${boundary.status}）：${chapterSummary.relPath}`,
        );
      }

      const rawBytes = fs.readFileSync(boundary.resolvedPath);
      const parsed = parseChapterMarkdown(rawBytes);
      if (!parsed.valid || parsed.id !== id) {
        throw new BookReadError(
          "DOCUMENT_CHANGED_ON_DISK",
          `磁盘上的章节文件身份或章头已发生变更，请刷新目录列表：${chapterSummary.relPath}`,
        );
      }

      const checkoutAfter = checkoutTokenOf(readGitCheckoutSnapshot(realBookRoot));
      return {
        kind: "chapter",
        mountId,
        id: parsed.id,
        volumeId: chapterSummary.volumeId,
        volumeTitle: chapterSummary.volumeTitle,
        order: parsed.order,
        title: parsed.title,
        relPath: chapterSummary.relPath,
        pov: parsed.pov,
        worldAsOf: parsed.worldAsOf,
        povChanges: parsed.povChanges,
        styleId: parsed.styleId,
        note: parsed.note,
        diagnostics: chapterNarrativeDiagnostics(chapterSummary.relPath, chapterSummary.volumeId, parsed),
        frontmatter: parsed.frontmatter,
        body: parsed.body,
        rawText: parsed.rawText,
        fileHashHex: parsed.fileHashHex,
        checkoutToken: checkoutBefore === checkoutAfter ? checkoutAfter : null,
        hasBom: parsed.hasBom,
        lineEnding: parsed.lineEnding,
        hasOrderConflict: chapterSummary.hasOrderConflict,
        orderConflictPaths: chapterSummary.orderConflictPaths,
      };
    }

    if (entitySummary) {
      const boundary = inspectRelativeEntryBoundary(realBookRoot, entitySummary.relPath);
      if (boundary.status === "outside_symlink") {
        throw new BookReadError(
          "OUTSIDE_BOOK_BOUNDARY",
          `设定路径已变为越界符号链接，已拒绝读取：${entitySummary.relPath}`,
        );
      }
      if (boundary.status !== "inside_file") {
        throw new BookReadError(
          "DOCUMENT_CHANGED_ON_DISK",
          `设定文件已不存在或不可用（${boundary.status}）：${entitySummary.relPath}`,
        );
      }

      const rawBytes = fs.readFileSync(boundary.resolvedPath);
      const entityCheck = parseEntityYamlBytes(rawBytes, entitySummary.relPath);
      if (!entityCheck.valid) throw new BookReadError("DOCUMENT_CHANGED_ON_DISK", entityCheck.message);
      if (entityCheck.extractedId !== id) {
        throw new BookReadError(
          "DOCUMENT_CHANGED_ON_DISK",
          `磁盘上的设定文件身份已发生变更，请刷新目录列表：${entitySummary.relPath}`,
        );
      }

      return {
        kind: "entity",
        mountId,
        id,
        relPath: entitySummary.relPath,
        entityKind: entityCheck.kind,
        name: entityCheck.name,
        aliases: entityCheck.aliases,
        facts: entityCheck.facts,
        ...(entityCheck.lorebook !== undefined ? { lorebook: entityCheck.lorebook } : {}),
        diagnostics: entityCheck.diagnostics,
        data: entityCheck.data,
        rawText: entityCheck.decoded.text,
        fileHashHex: entityCheck.decoded.fileHashHex,
        hasBom: entityCheck.decoded.hasBom,
        lineEnding: entityCheck.decoded.lineEnding,
      };
    }

    throw new BookReadError(
      "UNKNOWN_DOCUMENT_ID",
      `未找到唯一有效 ID 为 "${id}" 的已挂载章节或实体。`,
    );
  }

  function readByDiagnosticPath(diagnosticPath: string): BookReadResult {
    const reasons = currentState.previewableDiagnosticsByPath.get(diagnosticPath);
    if (!reasons) {
      throw new BookReadError(
        "UNLISTED_DIAGNOSTIC_PATH",
        `路径 "${diagnosticPath}" 不属于当前挂载 list() 已列出的异常 MD/YAML 原件。`,
      );
    }

    // 点开时实时复核书根自身及每一级父目录与文件实际位置
    if (!verifyMountRootUnchanged(entryBookDir, realBookRoot)) {
      return {
        kind: "diagnostic_outside_symlink",
        mountId,
        diagnosticPath,
        reasons,
        message: `书库根目录位置已变更或指向外部链接，仅显示诊断路径 "${diagnosticPath}"，未读取任何目标内容。`,
      };
    }

    const boundary = inspectRelativeEntryBoundary(realBookRoot, diagnosticPath);
    if (boundary.status === "outside_symlink") {
      return {
        kind: "diagnostic_outside_symlink",
        mountId,
        diagnosticPath,
        reasons,
        message: `检测到越界符号链接（${boundary.offendingRelPath} 指向书根之外），仅显示链接路径 "${diagnosticPath}"，未读取外部目标内容。`,
      };
    }

    if (boundary.status !== "inside_file") {
      return {
        kind: "diagnostic_unavailable",
        mountId,
        diagnosticPath,
        reasons,
        message: `诊断原件当前不可作为普通文件预览（状态：${boundary.status}）：${diagnosticPath}`,
      };
    }

    const rawBytes = fs.readFileSync(boundary.resolvedPath);
    const decoded = decodeUtf8Bytes(rawBytes);
    const rawText = decoded.ok ? decoded.text : decoded.fallbackText;

    let body: string | null = null;
    let title: string | null = null;
    let chapterId: string | null = null;
    if (diagnosticPath.endsWith(".md") && decoded.ok) {
      const parsedMd = parseChapterMarkdown(rawBytes);
      if (parsedMd.valid) {
        body = parsedMd.body;
        title = parsedMd.title;
        chapterId = parsedMd.id;
      } else {
        body = parsedMd.body;
        title = parsedMd.extractedTitle;
        chapterId = parsedMd.extractedId;
      }
    }

    return {
      kind: "diagnostic_file",
      mountId,
      diagnosticPath,
      reasons,
      rawText,
      body,
      title,
      chapterId,
      fileHashHex: decoded.fileHashHex,
      hasBom: decoded.hasBom,
      lineEnding: decoded.lineEnding,
    };
  }

  const saveService = createBookSaveService(environment);

  return {
    mountId,
    bookDir: entryBookDir,
    realBookRoot,
    ...createMaintenanceService(environment, storage, readById, saveService),
    list: () => storage.shared(() => refreshAndList()),
    read(rawRef: BookReadRef): BookReadResult {
      const ref = validateReadRef(rawRef);
      if ("id" in ref && ref.id !== undefined) {
        return storage.shared(() => readById(ref.id));
      }
      return storage.shared(() => readByDiagnosticPath(ref.diagnosticPath));
    },
    save(request: BookSaveRequest): BookSaveResult {
      return storage.shared(() => saveService.save(request));
    },
    saveFact: request => storage.shared(() => saveService.saveFact(request)),
    saveStyle: request => storage.shared(() => saveService.saveStyle(request)),
    createChapter(request: BookCreateChapterRequest): BookCreateChapterResult {
      return storage.shared(() => saveService.createChapter(request));
    },
    recover(saveId: string): BookSaveResult | BookCreateChapterResult {
      return storage.shared(() => saveService.recover(saveId));
    },
    preserveDraft(request: BookPreserveDraftRequest): BookDraftReceipt {
      return storage.shared(() => saveService.preserveDraft(request));
    },
    readRecovery(saveId: string): BookRecoveryDetail {
      return saveService.readRecovery(saveId);
    },
    listRecoveries(): ReadonlyArray<BookRecoveryCandidate> {
      return saveService.listRecoveries();
    },
  };
}
