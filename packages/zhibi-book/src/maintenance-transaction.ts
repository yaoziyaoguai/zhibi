import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import {
  inspectRelativeEntryBoundary, isInsideRealBookRoot, resolveBestEffortRealPath,
  shouldIgnoreDiscoveryEntry, verifyMountRootUnchanged,
} from "./boundary.js";
import {
  directoryIdentity, fileIdentity, fsyncDirectory, fsyncDirectoryChain, isErrno,
  readRegularSnapshot, runSwapHelper, swapHelperProblem, writeNewFileDurable, writeReplaceDurable,
  type FileSnapshot,
} from "./durable.js";
import { inspectBookDirectory } from "./inspect.js";
import { isPlainObject, sha256Hex } from "./parse.js";
import { checkoutTokenOf, readGitCheckoutSnapshot, type BookSaveEnvironment } from "./save.js";
import { BookReadError, type BookMaintenanceReceipt } from "./types.js";

type Environment = Omit<BookSaveEnvironment, "list">;
export interface MaintenanceFile extends FileSnapshot {
  readonly relPath: string;
  readonly parent: string;
}
export interface MaintenanceChange {
  readonly base: MaintenanceFile;
  readonly target: Buffer;
}
interface Entry {
  readonly relPath: string;
  readonly parent: string;
  readonly original: string;
  readonly staged: string;
  readonly beforeHashHex: string;
  readonly fileHashHex: string;
}
interface Journal {
  readonly schema: 1;
  readonly id: string;
  readonly root: string;
  readonly bookId: string;
  readonly checkout: string;
  readonly entries: readonly Entry[];
}

const MARKER = ".zhibi-maintenance";
const HASH = /^[a-f0-9]{64}$/;
const INODE = /^\d+:\d+$/;

export function maintenancePending(root: string): boolean {
  return !!fs.lstatSync(path.join(root, MARKER), { throwIfNoEntry: false });
}

export class MaintenanceConflict extends Error {}
export class MaintenancePending extends Error {}

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function regular(file: string): FileSnapshot {
  const snapshot = readRegularSnapshot(file, true);
  if (!snapshot) {
    throw new MaintenanceConflict(`${path.basename(file)} 缺失、含链接或不是单一普通文件。`);
  }
  return snapshot;
}

// 仅在独占恢复内部记录时使用。link 发布和 unlink 临时名之间中断时，必须能证明
// 同目录下这两个名字恰好是同一文件的全部链接。内容通过事务校验后才移除临时名。
function publication(file: string) {
  const stat = fs.lstatSync(file, { bigint: true });
  if (stat.nlink === 1n) return { bytes: regular(file).bytes };
  const dir = path.dirname(file);
  const parent = directoryIdentity(dir);
  const invalid = () => new MaintenancePending(`${path.basename(file)} 的链接或内容无法确认，保留现场。`);
  if (!parent || !stat.isFile() || stat.nlink !== 2n) throw invalid();
  const identity = fileIdentity(stat);
  function matches(name: string) {
    const s = fs.lstatSync(name, { bigint: true, throwIfNoEntry: false });
    return s?.isFile() && s.nlink === 2n && fileIdentity(s) === identity;
  }
  const prefix = path.basename(file) + ".tmp-";
  const twin = fs.readdirSync(dir).find(name => name.startsWith(prefix) &&
    /^[1-9]\d*-[0-9a-f]{8}$/.test(name.slice(prefix.length)) && matches(path.join(dir, name)));
  if (!twin) throw invalid();
  const snapshot = readRegularSnapshot(file);
  if (!snapshot || snapshot.identity !== identity) throw invalid();
  const temp = path.join(dir, twin);
  const { bytes, fileHashHex } = snapshot;
  return {
    bytes,
    complete() {
      if (directoryIdentity(dir) !== parent || !matches(file) ||
          readRegularSnapshot(file)?.fileHashHex !== fileHashHex || !matches(temp)) throw invalid();
      fs.unlinkSync(temp);
      fsyncDirectory(dir);
      const final = regular(file);
      if (final.identity !== identity || final.fileHashHex !== fileHashHex) throw invalid();
    },
  };
}

export function maintenanceFile(root: string, relPath: string): MaintenanceFile {
  const boundary = inspectRelativeEntryBoundary(root, relPath);
  const file = path.join(root, relPath);
  const parent = directoryIdentity(path.dirname(file));
  if (!parent || boundary.status !== "inside_file" || boundary.resolvedPath !== file) {
    throw new MaintenanceConflict(`${relPath} 路径已变化或含链接。`);
  }
  const snapshot = regular(file);
  if (directoryIdentity(path.dirname(file)) !== parent) throw new MaintenanceConflict("文件目录已改变。");
  return { ...snapshot, relPath, parent };
}

function checkWritable(file: string, directory: boolean): void {
  const stat = fs.lstatSync(file);
  if ((directory ? !stat.isDirectory() : !stat.isFile()) || !(stat.mode & 0o222)) {
    throw new Error(`${path.basename(file)} 只读或类型不符。`);
  }
  fs.accessSync(file, fs.constants.W_OK | (directory ? fs.constants.X_OK : 0));
}

function isEntry(value: unknown): value is Entry {
  if (!isPlainObject(value) || Object.keys(value).length !== 6 || typeof value.relPath !== "string") return false;
  const rel = value.relPath;
  const parts = rel.split("/");
  if (rel !== "outline.yaml" && (parts.length !== 3 || parts[0] !== "manuscript" ||
      !rel.endsWith(".md") || /[\\\0]/.test(rel) ||
      parts.some(part => !part || shouldIgnoreDiscoveryEntry(part)))) return false;
  return [value.parent, value.original, value.staged].every(v => typeof v === "string" && INODE.test(v)) &&
    [value.beforeHashHex, value.fileHashHex].every(v => typeof v === "string" && HASH.test(v)) &&
    value.original !== value.staged && value.beforeHashHex !== value.fileHashHex;
}

function parseJournal(bytes: Buffer, id: string, root: string, bookId: string, checkout: string): Journal {
  const raw: unknown = JSON.parse(bytes.toString("utf8"));
  if (!isPlainObject(raw) || raw.schema !== 1 || raw.id !== id || raw.root !== root ||
      raw.bookId !== bookId || raw.checkout !== checkout || !Array.isArray(raw.entries) ||
      raw.entries.length < 1 || raw.entries.length > 2 || !raw.entries.every(isEntry) ||
      new Set(raw.entries.map(e => e.relPath)).size !== raw.entries.length ||
      new Set(raw.entries.map(e => path.dirname(e.relPath))).size !== 1) {
    throw new Error("维护记录、检出版本或书目录身份不匹配。");
  }
  const journal: Journal = { schema: 1, id, root, bookId, checkout, entries: raw.entries };
  if (!bytes.equals(Buffer.from(JSON.stringify(journal)))) throw new Error("维护计划与原记录格式不符。");
  return journal;
}

function resultBytes(journal: Journal, committed: boolean): Buffer {
  return Buffer.from(JSON.stringify({ id: journal.id, committed, entries: journal.entries }));
}

/** Darwin 的 O_SHLOCK / O_EXLOCK 在关闭描述符或进程退出时释放，不靠 PID 或超时猜测崩溃。
 *  普通操作共享，维护与崩溃恢复独占。外部编辑器不持锁，仍须核实实际换出原件。 */
function locked<T>(root: string, exclusive: boolean, work: () => T): T {
  if (process.platform !== "darwin") {
    if (exclusive) throw new Error("当前平台缺少维护所需的目录锁和原子交换。");
    return work();
  }
  const { O_DIRECTORY, O_NOFOLLOW, O_NONBLOCK } = fs.constants;
  const flags = O_DIRECTORY | O_NOFOLLOW | O_NONBLOCK | (exclusive ? 0x20 : 0x10);
  let fd: number;
  try {
    fd = fs.openSync(root, flags);
  } catch (error) {
    if (isErrno(error, "EAGAIN")) throw new MaintenanceConflict("书库正在维护或读写，请稍后重试。");
    throw error;
  }
  try {
    if (fileIdentity(fs.fstatSync(fd, { bigint: true })) !== directoryIdentity(root)) {
      throw new MaintenanceConflict("书目录已被替换。");
    }
    return work();
  } finally {
    fs.closeSync(fd);
  }
}

export function withBookReadLock<T>(root: string, work: () => T): T {
  return locked(root, false, work);
}

export function createMaintenanceStorage(env: Environment) {
  const root = env.realBookRoot;
  const rootId = directoryIdentity(root);
  const marker = path.join(root, MARKER);
  const checkout = checkoutTokenOf(env.initialCheckout);
  const recovery = env.recoveryRoot && path.resolve(env.recoveryRoot);
  const realRecovery = recovery && resolveBestEffortRealPath(recovery);
  const bookKey = sha256Hex(Buffer.from(`${root}\0${env.bookId}`)).slice(0, 32);

  function guardBook(): void {
    if (!rootId || directoryIdentity(root) !== rootId || !verifyMountRootUnchanged(env.entryBookDir, root)) {
      throw new MaintenanceConflict("书目录已变化，请重新开书。");
    }
    if (!checkout || checkoutTokenOf(readGitCheckoutSnapshot(root)) !== checkout) {
      throw new MaintenanceConflict("无法确认当前检出版本或分支已变化，请重新开书。");
    }
    const inspection = inspectBookDirectory(env.entryBookDir);
    if (inspection.kind !== "v1" || inspection.realBookRoot !== root || inspection.book.id !== env.bookId) {
      throw new MaintenanceConflict("书清单或书身份已变化，请重新开书。");
    }
  }

  function transactionDirectory(id: string, writable = false): string {
    if (!recovery || !realRecovery || resolveBestEffortRealPath(recovery) !== realRecovery ||
        isInsideRealBookRoot(root, realRecovery) || fs.lstatSync(recovery, { throwIfNoEntry: false })?.isSymbolicLink()) {
      throw new Error("未配置独立可用的书外恢复区，或恢复目录已变化。");
    }
    const dir = path.join(realRecovery, "books", bookKey, "maintenance", id);
    let parent = dir;
    while (!fs.lstatSync(parent, { throwIfNoEntry: false })) parent = path.dirname(parent);
    if (!directoryIdentity(parent) || resolveBestEffortRealPath(dir) !== dir) {
      throw new Error("恢复区含链接或目录不可用。");
    }
    if (writable) checkWritable(parent, true);
    return dir;
  }

  function shared<T>(work: () => T): T {
    return withBookReadLock(root, () => {
      if (maintenancePending(root)) throw new BookReadError("DOCUMENT_CHANGED_ON_DISK", "书库维护尚未完成，请重新开书恢复。");
      return work();
    });
  }

  function preflight(changes: readonly MaintenanceChange[]): void {
    guardBook();
    if (maintenancePending(root)) throw new MaintenancePending("书库维护尚未完成，请重新开书恢复。");
    if (process.platform !== "darwin") throw new Error("当前平台不支持安全交换。");
    const problem = swapHelperProblem(env.swapHelperPath);
    if (problem) throw new Error(problem);
    transactionDirectory("preflight", true);
    checkWritable(root, true);
    for (const { base } of changes) {
      const file = path.join(root, base.relPath);
      checkWritable(path.dirname(file), true);
      checkWritable(file, false);
    }
  }

  function paths(id: string, entry: Entry, index: number) {
    const official = path.join(root, entry.relPath);
    const dir = path.dirname(official);
    if (directoryIdentity(dir) !== entry.parent) {
      throw new MaintenanceConflict(`${entry.relPath} 的父目录已变化，禁止交换。`);
    }
    return { dir, official, stage: path.join(dir, `.zhibi-maint-${id}-${index}`) };
  }

  function exchange(id: string, entry: Entry, index: number, source: FileSnapshot, target: FileSnapshot) {
    const { dir, official, stage } = paths(id, entry, index);
    const helper = env.swapHelperPath;
    if (!helper || swapHelperProblem(helper)) throw new Error("原子交换不可用。");
    const detail = runSwapHelper(helper, stage, official, entry.parent);
    paths(id, entry, index);
    const out = regular(stage);
    const displaced = out.identity !== source.identity || out.fileHashHex !== source.fileHashHex;
    const reverse = source.identity === entry.staged;
    let preserved = "";
    if (displaced && out.identity !== target.identity) {
      // 正向、反向交换都可能在最后校验后换出外改。先保全，再检查正式路径和目录同步。
      const name = reverse ? `rollback-external-${index}` : `external-${index}`;
      const copy = path.join(transactionDirectory(id), name);
      writeReplaceDurable(copy, out.bytes, true);
      if (regular(copy).fileHashHex !== out.fileHashHex) throw new Error("外部原件未能保全。");
      preserved = ` 已在书外恢复区 maintenance/${id}/${name} 保全换出版本。`;
    }
    fsyncDirectory(dir);
    const current = regular(official);
    if (out.identity === target.identity && current.identity === source.identity) {
      throw new Error(`${entry.relPath} 未交换，${detail}`);
    }
    if (!reverse && current.identity === entry.staged && current.fileHashHex === entry.fileHashHex) {
      // 只能在交换现场登记实际换出版本。重开时不能把被人改过的暂存件倒推成当时的原件。
      const record = transactionDirectory(id);
      writeReplaceDurable(path.join(record, `swapped-${index}.json`), swapEvidence(id, entry, out), true);
    }
    if (displaced || current.identity !== target.identity || current.fileHashHex !== target.fileHashHex) {
      throw new MaintenanceConflict(`${entry.relPath} 交换期间发生外改。${preserved}`);
    }
  }

  function swapEvidence(id: string, entry: Entry, actual: FileSnapshot) {
    return Buffer.from(JSON.stringify({ id, entry, actual: actual.identity, hash: actual.fileHashHex }));
  }

  function verifyCopies(journal: Journal): string {
    const dir = transactionDirectory(journal.id);
    for (const [i, entry] of journal.entries.entries()) {
      if (regular(path.join(dir, `base-${i}`)).fileHashHex !== entry.beforeHashHex ||
          regular(path.join(dir, `target-${i}`)).fileHashHex !== entry.fileHashHex) {
        throw new Error("维护基版或目标版与恢复记录不符。");
      }
    }
    return dir;
  }

  function checkMarker(journal: Journal): void {
    const digest = sha256Hex(Buffer.from(JSON.stringify(journal)));
    if (directoryIdentity(root) !== journal.root || regular(marker).bytes.toString("utf8") !== `${journal.id}:${digest}`) {
      throw new MaintenancePending("维护标记已改变，保留所有版本待复核。");
    }
  }

  function verifyEntry(id: string, entry: Entry, index: number, swapped: boolean) {
    const { official, stage } = paths(id, entry, index);
    const base = regular(swapped ? stage : official);
    const target = regular(swapped ? official : stage);
    if (base.identity !== entry.original || base.fileHashHex !== entry.beforeHashHex ||
        target.identity !== entry.staged || target.fileHashHex !== entry.fileHashHex) {
      throw new MaintenanceConflict(`${entry.relPath} 或暂存版本已改变。`);
    }
    return { base, target };
  }

  // 只反向交换仍可证明属于本次操作的目标。即使某项已外改，其余项也分别回退。
  function rollback(journal: Journal): void {
    const errors: string[] = [];
    for (const [i, entry] of [...journal.entries.entries()].reverse()) {
      try {
        checkMarker(journal);
        guardBook();
        const { official, stage } = paths(journal.id, entry, i);
        const held = regular(stage);
        if (held.identity === entry.staged && held.fileHashHex === entry.fileHashHex) continue;
        const current = regular(official);
        if (current.identity !== entry.staged || current.fileHashHex !== entry.fileHashHex) {
          throw new Error(`${entry.relPath} 在交换后另有修改，已保留现场。`);
        }
        const dir = transactionDirectory(journal.id);
        const evidence = path.join(dir, `swapped-${i}.json`);
        const proof = fs.lstatSync(evidence, { throwIfNoEntry: false }) && publication(evidence);
        const external = held.identity !== entry.original || held.fileHashHex !== entry.beforeHashHex;
        if ((proof && !proof.bytes.equals(swapEvidence(journal.id, entry, held))) ||
            (external && (!proof || regular(path.join(dir, `external-${i}`)).fileHashHex !== held.fileHashHex))) {
          throw new Error("无法确认暂存原件为交换时换出的版本，已保留现场。");
        }
        proof?.complete?.();
        exchange(journal.id, entry, i, current, held);
      } catch (error) {
        errors.push(message(error));
      }
    }
    if (errors.length) throw new MaintenancePending(errors.join(" "));
  }

  function cleanup(journal: Journal, committed: boolean): void {
    checkMarker(journal);
    for (const [i, entry] of journal.entries.entries()) {
      const { dir, stage } = paths(journal.id, entry, i);
      if (fs.lstatSync(stage, { throwIfNoEntry: false })) {
        const held = regular(stage);
        if (held.identity !== (committed ? entry.original : entry.staged) ||
            held.fileHashHex !== (committed ? entry.beforeHashHex : entry.fileHashHex)) {
          throw new MaintenancePending("暂存原件与维护记录不符，已保留现场。");
        }
        fs.unlinkSync(stage);
      }
      fsyncDirectory(dir);
    }
    checkMarker(journal);
    fs.unlinkSync(marker);
    fsyncDirectory(root);
  }

  function finish(journal: Journal, committed: boolean): void {
    checkMarker(journal);
    const dir = verifyCopies(journal);
    if (!committed) {
      rollback(journal);
    } else {
      guardBook();
      for (const [i, entry] of journal.entries.entries()) {
        const { base } = verifyEntry(journal.id, entry, i, true);
        if (!regular(path.join(dir, `swapped-${i}.json`)).bytes.equals(swapEvidence(journal.id, entry, base))) {
          throw new Error("实际换出版本与逐项回执不符。");
        }
      }
    }
    writeReplaceDurable(path.join(dir, "result.json"), resultBytes(journal, committed), true);
    cleanup(journal, committed);
  }

  function recover(): void {
    if (!maintenancePending(root)) return;
    locked(root, true, () => {
      if (!maintenancePending(root)) return;
      guardBook();
      const pointer = publication(marker);
      const match = /^([a-f0-9]{32}):([a-f0-9]{64})$/.exec(pointer.bytes.toString("utf8"));
      if (!match) throw new Error("未识别的维护标记，已保留原件。");
      const id = match[1]!;
      const dir = transactionDirectory(id);
      const bytes = regular(path.join(dir, "plan.json"));
      if (bytes.fileHashHex !== match[2]) throw new Error("维护计划与书内标记不匹配。");
      const journal = parseJournal(bytes.bytes, id, rootId!, env.bookId, checkout!);
      verifyCopies(journal);
      pointer.complete?.();
      const resultPath = path.join(dir, "result.json");
      if (!fs.lstatSync(resultPath, { throwIfNoEntry: false })) {
        finish(journal, false);
        return;
      }
      const receipt = publication(resultPath);
      const committed = receipt.bytes.equals(resultBytes(journal, true));
      if (!committed && !receipt.bytes.equals(resultBytes(journal, false))) {
        throw new Error("无法核对维护回执，已保留原件。");
      }
      if (receipt.complete) receipt.complete();
      else fsyncDirectory(dir);
      cleanup(journal, committed);
    });
  }

  function commit(changes: readonly MaintenanceChange[], verify: (applied: number) => void): BookMaintenanceReceipt["files"] {
    return locked(root, true, () => {
      preflight(changes);
      verify(0);
      const id = crypto.randomBytes(16).toString("hex");
      const dir = transactionDirectory(id, true);
      fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
      fsyncDirectoryChain(transactionDirectory(id), path.dirname(realRecovery!));
      const entries: Entry[] = [];
      let journal: Journal | undefined;
      try {
        for (const [i, { base, target }] of changes.entries()) {
          const { relPath, parent, identity: original, fileHashHex: beforeHashHex } = base;
          const fileHashHex = sha256Hex(target);
          writeReplaceDurable(path.join(dir, `base-${i}`), base.bytes, true);
          writeReplaceDurable(path.join(dir, `target-${i}`), target, true);
          const folder = path.dirname(path.join(root, relPath));
          if (directoryIdentity(folder) !== parent) throw new MaintenanceConflict("暂存目录已改变。");
          const stage = path.join(folder, `.zhibi-maint-${id}-${i}`);
          writeNewFileDurable(stage, target, base.mode);
          const staged = regular(stage);
          if (staged.fileHashHex !== fileHashHex) throw new MaintenanceConflict("暂存版本已变化。");
          entries.push({ relPath, parent, original, staged: staged.identity, beforeHashHex, fileHashHex });
        }
        journal = { schema: 1, id, root: rootId!, bookId: env.bookId, checkout: checkout!, entries };
        const bytes = Buffer.from(JSON.stringify(journal));
        writeReplaceDurable(path.join(dir, "plan.json"), bytes, true);
        if (!regular(path.join(dir, "plan.json")).bytes.equals(bytes)) throw new Error("无法核对维护记录。");
        verifyCopies(journal);
        // 书内只留不含正文的临时指针。丢失恢复目录或换机器时也不能列出半次调整。
        writeReplaceDurable(marker, Buffer.from(`${id}:${sha256Hex(bytes)}`), true);
        for (const [i, entry] of entries.entries()) {
          guardBook();
          checkMarker(journal);
          verify(i);
          const { base, target } = verifyEntry(id, entry, i, false);
          exchange(id, entry, i, base, target);
        }
        guardBook();
        verify(entries.length);
        finish(journal, true);
        for (const [i, entry] of entries.entries()) {
          const file = regular(paths(id, entry, i).official);
          if (file.identity !== entry.staged || file.fileHashHex !== entry.fileHashHex) {
            throw new MaintenancePending(`${entry.relPath} 已在提交后修改，请重新核对。`);
          }
        }
        return entries.map(({ relPath, beforeHashHex, fileHashHex }) => ({ relPath, beforeHashHex, fileHashHex }));
      } catch (error) {
        try {
          if (journal && fs.lstatSync(path.join(dir, "result.json"), { throwIfNoEntry: false })) {
            throw new Error("维护结果待重开核对。");
          }
          if (journal && maintenancePending(root)) {
            finish(journal, false);
          } else {
            for (const [i, entry] of entries.entries()) {
              const { stage } = paths(id, entry, i);
              const held = regular(stage);
              if (held.identity === entry.staged && held.fileHashHex === entry.fileHashHex) fs.unlinkSync(stage);
            }
          }
        } catch (failure) {
          throw new MaintenancePending(`${message(error)} ${message(failure)} 请重新开书核对维护记录。`);
        }
        throw error;
      }
    });
  }

  return { recover, preflight, commit, shared };
}
