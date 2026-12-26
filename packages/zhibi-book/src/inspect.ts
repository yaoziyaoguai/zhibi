import fs from "node:fs";
import path from "node:path";
import { inspectRelativeEntryBoundary, resolveExistingBookRoot } from "./boundary.js";
import { decodeUtf8Bytes, duplicateNarrativeIds, isPlainObject, parseBookForeshadow, parseStrictYamlMap } from "./parse.js";
import type {
  BookForeshadow,
  BookMetaSummary,
  BookNarrativeDiagnostic,
  BookVolumeItem,
  DirectoryDiagnostic,
  DirectoryInspectionResult,
} from "./types.js";

function isValidVolumeDirId(id: string): boolean {
  if (id.length === 0 || id !== id.trim()) return false;
  if (id === "." || id === ".." || id.startsWith(".")) return false;
  if (id.includes("/") || id.includes("\\")) return false;
  return true;
}

function peekOutlineDeclaresV1(realBookRoot: string): boolean {
  const boundary = inspectRelativeEntryBoundary(realBookRoot, "outline.yaml");
  if (boundary.status !== "inside_file") return false;
  const raw = fs.readFileSync(boundary.resolvedPath);
  const decoded = decodeUtf8Bytes(raw);
  if (!decoded.ok) return false;
  const parsed = parseStrictYamlMap(decoded.text, 0);
  if (!parsed.ok) return false;
  return parsed.value.format === "zhibi-book" && parsed.value.formatVersion === 1;
}

function makeDiagnosticResult(
  bookDir: string,
  diagnostic: DirectoryDiagnostic,
): DirectoryInspectionResult {
  return {
    kind: "diagnostic",
    bookDir,
    diagnostic,
  };
}

/**
 * 打开已有书目录前的只读识别器（宪章 §2.1）。
 * 严禁创建、修改或触碰任何文件，发现 `.zhibi/state.db` 时严禁建立 SQLite 连接。
 */
export function inspectBookDirectory(bookDir: string): DirectoryInspectionResult {
  const resolvedInput = path.resolve(bookDir);
  const rootLstat = fs.lstatSync(resolvedInput, { throwIfNoEntry: false });
  if (!rootLstat) {
    throw new Error(`书库目录不存在：${resolvedInput}`);
  }

  const realBookRoot = resolveExistingBookRoot(resolvedInput);

  // 1. 最高优先级：检查书内 `.zhibi/state.db` 旧库标记（绝不打开 SQLite 连接，保全 WAL 旁文件）
  const zhibiBoundary = inspectRelativeEntryBoundary(realBookRoot, ".zhibi");
  if (zhibiBoundary.status === "inside_directory") {
    const zhibiRealDir = zhibiBoundary.resolvedPath;
    const stateDbLstat = fs.lstatSync(path.join(zhibiRealDir, "state.db"), {
      throwIfNoEntry: false,
    });
    if (stateDbLstat) {
      const hasWal = Boolean(
        fs.lstatSync(path.join(zhibiRealDir, "state.db-wal"), { throwIfNoEntry: false }) ||
          fs.lstatSync(path.join(zhibiRealDir, "state.db-shm"), { throwIfNoEntry: false }),
      );
      const declaresV1 = peekOutlineDeclaresV1(realBookRoot);
      if (declaresV1) {
        return makeDiagnosticResult(resolvedInput, {
          code: "legacy_db_v1_conflict",
          bookDir: resolvedInput,
          targetRelPath: ".zhibi/state.db",
          title: "v1 清单与旧库标记并存（标记冲突）",
          detail:
            "目录同时存在 .zhibi/state.db 旧库标记与 formatVersion: 1 的 outline.yaml。已进入只读诊断，未连接 state.db，原件与 WAL/SHM 旁文件均已保全。",
          hasWalSidecars: hasWal,
        });
      }
      return makeDiagnosticResult(resolvedInput, {
        code: "legacy_state_db",
        bookDir: resolvedInput,
        targetRelPath: ".zhibi/state.db",
        title: "检测到旧版数据库标记 .zhibi/state.db",
        detail:
          "目录包含 .zhibi/state.db，按宪章 §2.1 进入只读诊断，不挂载 v1 工作区且不连接 state.db，整目录及已有 WAL/SHM 旁文件原样保全。",
        hasWalSidecars: hasWal,
      });
    }
  }

  // 2. 检查根清单 `outline.yaml` 的存在性与书根符号链接边界
  const outlineBoundary = inspectRelativeEntryBoundary(realBookRoot, "outline.yaml");
  if (outlineBoundary.status === "outside_symlink") {
    return makeDiagnosticResult(resolvedInput, {
      code: "outline_outside_symlink",
      bookDir: resolvedInput,
      targetRelPath: "outline.yaml",
      title: "根清单 outline.yaml 链接指向书根之外",
      detail: "outline.yaml 为越界符号链接，已拦截目标读取并进入只读诊断。",
    });
  }

  if (
    outlineBoundary.status === "broken_symlink" ||
    outlineBoundary.status === "inside_directory" ||
    outlineBoundary.status === "non_regular"
  ) {
    return makeDiagnosticResult(resolvedInput, {
      code: "corrupt_outline",
      bookDir: resolvedInput,
      targetRelPath: "outline.yaml",
      title: "根清单 outline.yaml 不是有效的普通文件",
      detail: `outline.yaml 状态异常（${outlineBoundary.status}），无法作为 v1 书库挂载。`,
    });
  }

  if (outlineBoundary.status === "missing") {
    const entries = fs.readdirSync(realBookRoot);
    const substantiveEntries = entries.filter(
      (name) => name !== ".DS_Store" && name !== ".git" && name !== ".gitignore",
    );
    if (substantiveEntries.length === 0) {
      return makeDiagnosticResult(resolvedInput, {
        code: "missing_outline",
        bookDir: resolvedInput,
        targetRelPath: "outline.yaml",
        title: "缺少根清单 outline.yaml",
        detail: "目录中未找到 outline.yaml。打开已有书失败不会自动转入新建，原目录保持不变。",
      });
    }
    const looksLikePartialBook = substantiveEntries.some(
      (name) => name === "manuscript" || name === "codex" || name === "styles.yaml",
    );
    if (looksLikePartialBook) {
      return makeDiagnosticResult(resolvedInput, {
        code: "missing_outline",
        bookDir: resolvedInput,
        targetRelPath: "outline.yaml",
        title: "根清单 outline.yaml 缺失",
        detail:
          "目录包含章节或设定子项但缺少根清单 outline.yaml，即使存在合法章头的 Markdown 也不挂载为可写书库。",
      });
    }
    return makeDiagnosticResult(resolvedInput, {
      code: "unrecognized_directory",
      bookDir: resolvedInput,
      targetRelPath: null,
      title: "非空目录归属不明",
      detail: `目录缺少 outline.yaml 且包含未识别条目（${substantiveEntries.slice(0, 5).join("、")}），已进入只读诊断以保全原件。`,
    });
  }

  // 3. 解析书内普通文件 `outline.yaml`
  const rawBytes = fs.readFileSync(outlineBoundary.resolvedPath);
  const decoded = decodeUtf8Bytes(rawBytes);
  if (!decoded.ok) {
    return makeDiagnosticResult(resolvedInput, {
      code: "corrupt_outline",
      bookDir: resolvedInput,
      targetRelPath: "outline.yaml",
      title: "根清单 outline.yaml 编码损坏",
      detail: decoded.message,
    });
  }

  const parsed = parseStrictYamlMap(decoded.text, 0);
  if (!parsed.ok) {
    return makeDiagnosticResult(resolvedInput, {
      code: "corrupt_outline",
      bookDir: resolvedInput,
      targetRelPath: "outline.yaml",
      title: "根清单 outline.yaml 解析失败",
      detail: parsed.message,
      ...(parsed.line !== undefined ? { line: parsed.line } : {}),
      ...(parsed.column !== undefined ? { column: parsed.column } : {}),
    });
  }

  const doc = parsed.value;

  // 4. 判定疑似缺库的 v4 旧投影（缺少 v1 声明，但具备 book / volumes / chapters 结构）
  if (
    doc.format === undefined &&
    doc.formatVersion === undefined &&
    isPlainObject(doc.book) &&
    Array.isArray(doc.volumes) &&
    Array.isArray(doc.chapters)
  ) {
    return makeDiagnosticResult(resolvedInput, {
      code: "suspected_v4_projection",
      bookDir: resolvedInput,
      targetRelPath: "outline.yaml",
      title: "疑似缺库的 v4 投影",
      detail:
        "outline.yaml 缺少 v1 格式声明，但含有旧投影的 book、volumes、chapters 结构。已进入只读诊断并保全原件，不挂载旧工作区。",
    });
  }

  // 5. 判定格式与版本
  if (doc.format !== "zhibi-book" || doc.formatVersion !== 1) {
    const fmtDesc = `format=${JSON.stringify(doc.format)}, formatVersion=${JSON.stringify(doc.formatVersion)}`;
    return makeDiagnosticResult(resolvedInput, {
      code: "unknown_format_or_version",
      bookDir: resolvedInput,
      targetRelPath: "outline.yaml",
      title: "书库清单格式或版本未知",
      detail: `仅支持 format: "zhibi-book" 且 formatVersion: 1，当前读取为 ${fmtDesc}。`,
    });
  }

  // 6. 校验书 ID、书名与有序卷列表唯一性
  if (typeof doc.id !== "string" || doc.id.trim().length === 0 || doc.id !== doc.id.trim()) {
    return makeDiagnosticResult(resolvedInput, {
      code: "invalid_book_or_volume_identity",
      bookDir: resolvedInput,
      targetRelPath: "outline.yaml",
      title: "书身份无法确定",
      detail: "outline.yaml 缺少明确的非空字符串书 ID（id）。",
    });
  }

  if (typeof doc.title !== "string" || doc.title.trim().length === 0) {
    return makeDiagnosticResult(resolvedInput, {
      code: "invalid_book_or_volume_identity",
      bookDir: resolvedInput,
      targetRelPath: "outline.yaml",
      title: "书标题缺失或无效",
      detail: "outline.yaml 缺少非空字符串书名（title）。",
    });
  }

  if (!Array.isArray(doc.volumes)) {
    return makeDiagnosticResult(resolvedInput, {
      code: "invalid_book_or_volume_identity",
      bookDir: resolvedInput,
      targetRelPath: "outline.yaml",
      title: "有序卷列表无效",
      detail: "outline.yaml 的 volumes 必须为有序数组。",
    });
  }

  const volumes: BookVolumeItem[] = [];
  const seenVolumeIds = new Set<string>();
  for (let i = 0; i < doc.volumes.length; i++) {
    const rawVol = doc.volumes[i];
    if (!isPlainObject(rawVol)) {
      return makeDiagnosticResult(resolvedInput, {
        code: "invalid_book_or_volume_identity",
        bookDir: resolvedInput,
        targetRelPath: "outline.yaml",
        title: "卷定义格式无效",
        detail: `outline.yaml volumes[${i}] 必须为对象。`,
      });
    }
    if (typeof rawVol.id !== "string" || !isValidVolumeDirId(rawVol.id)) {
      return makeDiagnosticResult(resolvedInput, {
        code: "invalid_book_or_volume_identity",
        bookDir: resolvedInput,
        targetRelPath: "outline.yaml",
        title: "卷 ID 无法确定或非法",
        detail: `outline.yaml volumes[${i}].id 必须为合法的单级非隐藏卷目录标识符。`,
      });
    }
    if (typeof rawVol.title !== "string" || rawVol.title.trim().length === 0) {
      return makeDiagnosticResult(resolvedInput, {
        code: "invalid_book_or_volume_identity",
        bookDir: resolvedInput,
        targetRelPath: "outline.yaml",
        title: "卷标题缺失",
        detail: `outline.yaml 卷 "${rawVol.id}" 缺少有效的非空字符串 title。`,
      });
    }
    if (seenVolumeIds.has(rawVol.id)) {
      return makeDiagnosticResult(resolvedInput, {
        code: "invalid_book_or_volume_identity",
        bookDir: resolvedInput,
        targetRelPath: "outline.yaml",
        title: "有序卷列表中存在重复卷 ID",
        detail: `outline.yaml 的 volumes 中卷 ID "${rawVol.id}" 重复，无法唯一确定卷顺序。`,
      });
    }
    seenVolumeIds.add(rawVol.id);
    volumes.push({
      id: rawVol.id,
      title: rawVol.title,
      index: i,
    });
  }

  if (!Array.isArray(doc.foreshadows)) {
    return makeDiagnosticResult(resolvedInput, {
      code: "corrupt_outline",
      bookDir: resolvedInput,
      targetRelPath: "outline.yaml",
      title: "根清单 foreshadows 缺失或格式无效",
      detail: "outline.yaml 须包含数组字段 foreshadows，暂无伏笔时使用 []。",
    });
  }

  const rawForeshadows: Record<string, unknown>[] = [];
  for (const [i, item] of doc.foreshadows.entries()) {
    if (!isPlainObject(item)) {
      return makeDiagnosticResult(resolvedInput, {
        code: "corrupt_outline",
        bookDir: resolvedInput,
        targetRelPath: "outline.yaml",
        title: "根清单伏笔条目格式损坏",
        detail: `outline.yaml foreshadows[${i}] 须为对象。`,
      });
    }
    rawForeshadows.push(item);
  }

  const duplicateIds = duplicateNarrativeIds(rawForeshadows);
  const foreshadows: BookForeshadow[] = [];
  const diagnostics: BookNarrativeDiagnostic[] = [];
  for (const [i, item] of rawForeshadows.entries()) {
    const at = `foreshadows[${i}]`;
    const parsed = parseBookForeshadow(item, at);
    if (parsed.ok && !duplicateIds.has(parsed.value.id)) {
      foreshadows.push(parsed.value);
      continue;
    }
    const issue = parsed.ok ? { field: `${at}.id`, message: "伏笔 ID 不唯一。" } : parsed;
    const { note } = item;
    diagnostics.push({
      code: "INVALID_FORESHADOW", field: issue.field, message: `${issue.field}：${issue.message}`,
      diagnosticPath: "outline.yaml", category: "outline", previewable: true,
      ...(typeof note === "string" && note.trim().length > 0 ? { protectedNote: note } : {}),
      ...(note !== undefined && typeof note !== "string" ? { hasUnextractableNote: true } : {}),
    });
  }

  const book: BookMetaSummary = {
    id: doc.id,
    title: doc.title,
    formatVersion: 1,
    volumes,
    foreshadows,
  };

  return {
    kind: "v1",
    bookDir: resolvedInput,
    realBookRoot,
    book,
    diagnostics,
  };
}
