import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import YAML from "yaml";
import { resolveExistingBookRoot } from "./boundary.js";
import type { CreateBookRejection } from "./types.js";

export interface CreateNewBookInput {
  readonly bookDir: string;
  readonly title?: string;
  readonly bookId?: string;
}

export type CreateNewBookOutcome =
  | {
      readonly ok: true;
      readonly bookDir: string;
      readonly realBookRoot: string;
      readonly bookId: string;
      readonly title: string;
    }
  | {
      readonly ok: false;
      readonly rejection: CreateBookRejection;
    };

/**
 * 路径结构不可用的两类 errno：`ENOTDIR`（上级是普通文件）与 `ELOOP`（符号链接环）。
 * 其余错误（权限、IO 等）属于真实环境故障，不得伪装成准入拒绝。
 */
function isUnusablePathErrno(err: unknown): boolean {
  if (!(err instanceof Error)) return false;
  const code = (err as NodeJS.ErrnoException).code;
  return code === "ENOTDIR" || code === "ELOOP";
}

function rejectParentNotDirectory(resolvedDir: string): CreateNewBookOutcome {
  return {
    ok: false,
    rejection: {
      code: "parent_not_directory",
      bookDir: resolvedDir,
      offendingEntries: [],
      message: `无法创建书库目录：上级路径不是有效目录（${resolvedDir}）`,
    },
  };
}

function rejectTargetNotDirectory(resolvedDir: string): CreateNewBookOutcome {
  return {
    ok: false,
    rejection: {
      code: "target_not_directory",
      bookDir: resolvedDir,
      offendingEntries: [path.basename(resolvedDir)],
      message: `目标路径已存在且不是目录：${resolvedDir}`,
    },
  };
}

function checkNearestExistingAncestorIsDirectory(targetDir: string): boolean {
  let cursor = path.dirname(targetDir);
  while (true) {
    const st = fs.statSync(cursor, { throwIfNoEntry: false });
    if (st) {
      return st.isDirectory();
    }
    const parent = path.dirname(cursor);
    if (parent === cursor) return false;
    cursor = parent;
  }
}

function isAllowedPreexistingEntry(parentDir: string, entryName: string): boolean {
  const fullPath = path.join(parentDir, entryName);
  const lstat = fs.lstatSync(fullPath, { throwIfNoEntry: false });
  if (!lstat || lstat.isSymbolicLink()) return false;

  if (entryName === ".git") {
    if (lstat.isDirectory()) return true;
    if (!lstat.isFile()) return false;

    // 指针目标可以位于书根外或尚不存在，准入只检查文本格式。
    const prefix = "gitdir: ";
    const pointer = fs.readFileSync(fullPath, "utf8").replace(/\r?\n$/, "");
    return pointer.startsWith(prefix) && !/[\r\n\0]/.test(pointer) &&
      pointer.slice(prefix.length).trim().length > 0;
  }
  if (entryName === ".gitignore" || entryName === ".DS_Store") {
    return lstat.isFile();
  }
  return false;
}

function generateBookId(): string {
  return `book_${crypto.randomBytes(6).toString("hex")}`;
}

/**
 * 显式新建 v1 书库（宪章 §2.1 `openBook(new)`）：
 * 1. 首次写入前完成严格准入校验，不合规则零写入拒绝；
 * 2. 原样保留允许的 `.git`、`.gitignore`、`.DS_Store`；
 * 3. 以 `wx` 禁止覆盖语义仅写入 UTF-8 LF 的最小有效 `outline.yaml`。
 */
export function createNewBook(input: CreateNewBookInput): CreateNewBookOutcome {
  const resolvedDir = path.resolve(input.bookDir);

  // lstat 不解析末级组件，因此此处的 ENOTDIR/ELOOP 均说明上级路径不可用
  let targetLstat: fs.Stats | undefined;
  try {
    targetLstat = fs.lstatSync(resolvedDir, { throwIfNoEntry: false });
  } catch (err) {
    if (isUnusablePathErrno(err)) return rejectParentNotDirectory(resolvedDir);
    throw err;
  }

  if (!targetLstat) {
    // 上面的 lstat 已覆盖祖先链的 ENOTDIR/ELOOP，此处遍历只会返回 stat 或 undefined
    if (!checkNearestExistingAncestorIsDirectory(resolvedDir)) {
      return rejectParentNotDirectory(resolvedDir);
    }
  } else {
    // 目标自身已存在（含符号链接），解析末级时可能遇到链接环
    let targetStat: fs.Stats | undefined;
    try {
      targetStat = fs.statSync(resolvedDir, { throwIfNoEntry: false });
    } catch (err) {
      if (isUnusablePathErrno(err)) return rejectTargetNotDirectory(resolvedDir);
      throw err;
    }
    if (!targetStat || !targetStat.isDirectory()) {
      return rejectTargetNotDirectory(resolvedDir);
    }

    const entries = fs.readdirSync(resolvedDir).sort();
    const offending: string[] = [];
    for (const name of entries) {
      if (!isAllowedPreexistingEntry(resolvedDir, name)) {
        offending.push(name);
      }
    }

    if (offending.length > 0) {
      return {
        ok: false,
        rejection: {
          code: "disallowed_existing_entries",
          bookDir: resolvedDir,
          offendingEntries: offending,
          message: `拒绝在已有其他内容的目录新建书库（发现：${offending.join("、")}）。已有目录仅允许 .git 目录或有效 Git 指针，以及普通 .gitignore、.DS_Store 文件。`,
        },
      };
    }
  }

  // 准入校验通过后才允许执行首次文件系统变更
  if (!targetLstat) {
    fs.mkdirSync(resolvedDir, { recursive: true });
  }

  const realBookRoot = resolveExistingBookRoot(resolvedDir);
  const rawTitle = input.title?.trim();
  const title = rawTitle && rawTitle.length > 0 ? rawTitle : path.basename(resolvedDir);
  const rawBookId = input.bookId?.trim();
  const bookId = rawBookId && rawBookId.length > 0 ? rawBookId : generateBookId();

  const outlineDoc = {
    format: "zhibi-book",
    formatVersion: 1,
    id: bookId,
    title,
    volumes: [{ id: "v_1", title: "第一卷" }],
    foreshadows: [],
  };

  const yamlText = YAML.stringify(outlineDoc, { lineWidth: 0 }).replace(/\r\n?/g, "\n");
  const outlinePath = path.join(realBookRoot, "outline.yaml");

  const fd = fs.openSync(outlinePath, "wx", 0o644);
  try {
    fs.writeFileSync(fd, yamlText, "utf8");
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }

  if (process.platform !== "win32") {
    const dirFd = fs.openSync(realBookRoot, "r");
    try {
      fs.fsyncSync(dirFd);
    } finally {
      fs.closeSync(dirFd);
    }
  }

  return {
    ok: true,
    bookDir: resolvedDir,
    realBookRoot,
    bookId,
    title,
  };
}
