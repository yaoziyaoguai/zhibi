import { spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { sha256Hex } from "./parse.js";

const SWAP_HELPER_TIMEOUT_MS = 15_000;

export interface FileSnapshot {
  readonly bytes: Buffer;
  readonly fileHashHex: string;
  readonly identity: string;
  readonly mode: number;
}

export function isErrno(err: unknown, code: string): boolean {
  return err instanceof Error && (err as NodeJS.ErrnoException).code === code;
}

export function errnoLabel(err: unknown): string {
  if (err instanceof Error) {
    const code = (err as NodeJS.ErrnoException).code;
    return code ?? err.message;
  }
  return String(err);
}

export function fsyncDirectory(dir: string): void {
  const fd = fs.openSync(dir, "r");
  try {
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
}

/**
 * 逐级 fsync 新建目录，直到 recoveryRoot；确保交换前保全的恢复稿目录项本身也耐久。
 */
export function fsyncDirectoryChain(dir: string, stopAt: string): void {
  let cursor = dir;
  while (true) {
    fsyncDirectory(cursor);
    if (cursor === stopAt) return;
    const parent = path.dirname(cursor);
    if (parent === cursor) return;
    cursor = parent;
  }
}

export function fileIdentity(stat: fs.BigIntStats): string {
  return `${stat.dev}:${stat.ino}`;
}

export function directoryIdentity(dir: string): string | null {
  try {
    if (fs.realpathSync.native(dir) !== dir) return null;
    const stat = fs.lstatSync(dir, { bigint: true, throwIfNoEntry: false });
    return stat?.isDirectory() ? fileIdentity(stat) : null;
  } catch (err) {
    if (isErrno(err, "ENOENT") || isErrno(err, "ENOTDIR") || isErrno(err, "ELOOP")) return null;
    throw err;
  }
}

export function readRegularSnapshot(filePath: string, singleLink = false): FileSnapshot | null {
  if (!fs.lstatSync(filePath, { throwIfNoEntry: false })?.isFile()) return null;
  let fd: number;
  try {
    fd = fs.openSync(filePath, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
  } catch (err) {
    if (isErrno(err, "ENOENT") || isErrno(err, "ENOTDIR") || isErrno(err, "ELOOP")) return null;
    throw err;
  }
  try {
    const stat = fs.fstatSync(fd, { bigint: true });
    if (!stat.isFile() || (singleLink && stat.nlink !== 1n)) return null;
    const bytes = fs.readFileSync(fd);
    return {
      bytes,
      fileHashHex: sha256Hex(bytes),
      identity: fileIdentity(stat),
      mode: Number(stat.mode & 0o7777n),
    };
  } finally {
    fs.closeSync(fd);
  }
}

export function readRegularFile(filePath: string): Buffer | null {
  return readRegularSnapshot(filePath)?.bytes ?? null;
}

export function removeTemporaryFile(filePath: string): void {
  try {
    fs.unlinkSync(filePath);
  } catch (err) {
    if (!isErrno(err, "ENOENT")) throw err;
  }
}

/**
 * 先同步临时文件，再发布目录项。首次登记操作身份与快照时独占发布。
 */
export function writeReplaceDurable(filePath: string, bytes: Uint8Array, exclusive = false): void {
  const tempPath = `${filePath}.tmp-${process.pid}-${crypto.randomBytes(4).toString("hex")}`;
  let renamed = false;
  try {
    const fd = fs.openSync(tempPath, "wx", 0o600);
    try {
      fs.writeFileSync(fd, bytes);
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
    if (exclusive) {
      fs.linkSync(tempPath, filePath);
      removeTemporaryFile(tempPath);
    } else {
      fs.renameSync(tempPath, filePath);
    }
    renamed = true;
    fsyncDirectory(path.dirname(filePath));
  } catch (err) {
    if (!renamed) {
      try {
        removeTemporaryFile(tempPath);
      } catch {
        // 清理失败的临时文件不影响向调用方报告原始错误
      }
    }
    throw err;
  }
}

/**
 * 无覆盖创建（wx）：完整写入并 fsync；失败时删除半成品，避免留下可被误认的新章。
 */
export function writeNewFileDurable(filePath: string, bytes: Uint8Array, mode: number): void {
  const fd = fs.openSync(filePath, "wx", mode);
  let complete = false;
  try {
    try {
      fs.writeFileSync(fd, bytes);
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
    fsyncDirectory(path.dirname(filePath));
    complete = true;
  } finally {
    if (!complete) {
      try {
        removeTemporaryFile(filePath);
      } catch {
        // 同上：不掩盖创建失败的原始错误
      }
    }
  }
}

export function swapHelperProblem(helperPath: string | null): string | null {
  if (helperPath === null) return "未配置原子交换 helper";
  try {
    const st = fs.statSync(helperPath);
    if (!st.isFile()) return `helper 不是常规文件：${helperPath}`;
    fs.accessSync(helperPath, fs.constants.X_OK);
    return null;
  } catch (err) {
    return `helper 不可用（${errnoLabel(err)}）：${helperPath}`;
  }
}

export function runSwapHelper(
  helperPath: string,
  stagePath: string,
  officialPath: string,
  parentIdentity: string,
): string {
  // 先让子进程进入目录，再校验其 inode。交换使用该工作目录中的文件名。
  const script = 'set -e; [ "$(/usr/bin/stat -f "%d:%i" .)" = "$4" ]; exec "$1" "./${2##*/}" "./${3##*/}"';
  const proc = spawnSync("/bin/sh", ["-c", script, "book-rename-swap", path.resolve(helperPath), stagePath, officialPath, parentIdentity], {
    cwd: path.dirname(officialPath),
    encoding: "utf8",
    timeout: SWAP_HELPER_TIMEOUT_MS,
  });
  if (proc.error) {
    return `helper 启动或执行失败：${errnoLabel(proc.error)}`;
  }
  const stderr = (proc.stderr ?? "").trim();
  const stdout = (proc.stdout ?? "").trim();
  const detail =
    proc.status === 0
      ? stdout.length > 0
        ? stdout
        : "helper 返回 0"
      : `helper 退出码 ${String(proc.status)}${stderr.length > 0 ? `：${stderr}` : ""}`;
  return detail;
}
