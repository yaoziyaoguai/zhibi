import fs from "node:fs";
import path from "node:path";

export type BoundaryCheckResult =
  | { readonly status: "inside_file"; readonly resolvedPath: string }
  | { readonly status: "inside_directory"; readonly resolvedPath: string }
  | { readonly status: "missing" }
  | { readonly status: "outside_symlink"; readonly offendingRelPath: string }
  | { readonly status: "broken_symlink"; readonly offendingRelPath: string }
  | { readonly status: "non_regular"; readonly offendingRelPath: string };

/**
 * 判断解析后的真实路径是否位于真实书根目录之内（含书根自身或后代）。
 */
export function isInsideRealBookRoot(realBookRoot: string, candidateRealPath: string): boolean {
  const rel = path.relative(realBookRoot, candidateRealPath);
  if (rel === "") return true;
  return !rel.startsWith("..") && !path.isAbsolute(rel);
}

/**
 * 解析存在路径（或其最近存在祖先拼接剩余片段）对应的真实绝对位置，用于悬空符号链接的越界判定。
 */
export function resolveBestEffortRealPath(targetPath: string): string {
  const abs = path.resolve(targetPath);
  const trailingSegments: string[] = [];
  let cursor = abs;

  while (true) {
    try {
      const realCursor = fs.realpathSync.native(cursor);
      return trailingSegments.length === 0
        ? realCursor
        : path.join(realCursor, ...trailingSegments.reverse());
    } catch {
      const parent = path.dirname(cursor);
      if (parent === cursor) {
        return abs;
      }
      trailingSegments.push(path.basename(cursor));
      cursor = parent;
    }
  }
}

export function resolveExistingBookRoot(bookDir: string): string {
  const realRoot = fs.realpathSync.native(bookDir);
  const st = fs.statSync(realRoot);
  if (!st.isDirectory()) {
    throw new Error(`目标路径不是目录：${bookDir}`);
  }
  return realRoot;
}

export function verifyMountRootUnchanged(entryBookDir: string, expectedRealBookRoot: string): boolean {
  try {
    const currentReal = fs.realpathSync.native(entryBookDir);
    return currentReal === expectedRealBookRoot;
  } catch {
    return false;
  }
}

/**
 * 逐级校验书内 POSIX 相对路径（从第一级子目录到最终条目）的符号链接与文件类型边界。
 * 任一级符号链接指向 realBookRoot 之外时立即终止并返回 outside_symlink，绝不打开或读取越界目标。
 */
export function inspectRelativeEntryBoundary(
  realBookRoot: string,
  relPosixPath: string,
): BoundaryCheckResult {
  if (relPosixPath.length === 0 || relPosixPath.startsWith("/") || relPosixPath.includes("\\")) {
    return { status: "non_regular", offendingRelPath: relPosixPath };
  }
  const segments = relPosixPath.split("/");
  for (const seg of segments) {
    if (seg.length === 0 || seg === "." || seg === "..") {
      return { status: "non_regular", offendingRelPath: relPosixPath };
    }
  }

  let currentRealDir = realBookRoot;
  for (let i = 0; i < segments.length; i++) {
    const seg = segments[i]!;
    const relPrefix = segments.slice(0, i + 1).join("/");
    const candidatePath = path.join(currentRealDir, seg);
    const lstat = fs.lstatSync(candidatePath, { throwIfNoEntry: false });
    if (!lstat) {
      return { status: "missing" };
    }

    const isLast = i === segments.length - 1;

    if (lstat.isSymbolicLink()) {
      let resolvedTarget: string;
      try {
        resolvedTarget = fs.realpathSync.native(candidatePath);
      } catch (err) {
        const code = (err as NodeJS.ErrnoException).code;
        if (code === "ENOENT") {
          const rawLink = fs.readlinkSync(candidatePath);
          const lexicalTarget = path.resolve(currentRealDir, rawLink);
          const bestEffortReal = resolveBestEffortRealPath(lexicalTarget);
          if (!isInsideRealBookRoot(realBookRoot, bestEffortReal)) {
            return { status: "outside_symlink", offendingRelPath: relPrefix };
          }
        }
        return { status: "broken_symlink", offendingRelPath: relPrefix };
      }

      // 符号链接目标不得跳出书根，文件条目也不得指向书根目录自身
      if (
        !isInsideRealBookRoot(realBookRoot, resolvedTarget) ||
        (isLast && resolvedTarget === realBookRoot)
      ) {
        return { status: "outside_symlink", offendingRelPath: relPrefix };
      }

      const targetStat = fs.statSync(resolvedTarget);
      if (!isLast) {
        if (!targetStat.isDirectory()) {
          return { status: "non_regular", offendingRelPath: relPrefix };
        }
        currentRealDir = resolvedTarget;
        continue;
      }

      if (targetStat.isFile()) {
        return { status: "inside_file", resolvedPath: resolvedTarget };
      }
      if (targetStat.isDirectory()) {
        return { status: "inside_directory", resolvedPath: resolvedTarget };
      }
      return { status: "non_regular", offendingRelPath: relPrefix };
    }

    if (!isLast) {
      if (!lstat.isDirectory()) {
        return { status: "non_regular", offendingRelPath: relPrefix };
      }
      currentRealDir = candidatePath;
      continue;
    }

    if (lstat.isFile()) {
      return { status: "inside_file", resolvedPath: candidatePath };
    }
    if (lstat.isDirectory()) {
      return { status: "inside_directory", resolvedPath: candidatePath };
    }
    return { status: "non_regular", offendingRelPath: relPrefix };
  }

  return { status: "missing" };
}

/**
 * 隐藏文件与编辑器锁/交换临时文件不参与身份发现。
 * 注意：按宪章 §2.2，`临时客栈.md` 与 `draft.tmp.md` 属于正常候选文件，不得过滤。
 */
export function shouldIgnoreDiscoveryEntry(entryName: string): boolean {
  if (entryName.startsWith(".")) return true;
  if (entryName.startsWith("#") || entryName.endsWith("#")) return true;
  if (entryName.startsWith("~$")) return true;
  return false;
}
