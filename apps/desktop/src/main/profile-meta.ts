import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import {
  defaultProfileDisplayName,
  matchReservedDefaultDisplayNameId,
  normalizeAliasKey,
  parseProfileAlias,
  parseProfileId,
  type ParsedProfileId,
} from "./profile-policy.js";

export const PROFILE_META_FILE = "profiles-meta.v1.json";
export const PROFILE_META_VERSION = 1 as const;
const MANAGED = ".profiles-meta.managed";
const MAX_META_BYTES = 1024 * 1024;
const ALLOWED_ROOT_KEYS = new Set(["version", "revision", "entries"]);
const ALLOWED_ENTRY_KEYS = new Set(["alias", "enabled", "stateVersion"]);
const UTF8_STRICT = new TextDecoder("utf-8", { fatal: true });

export const META_CORRUPT_DIR_MESSAGE =
  "模型档案目录异常，已暂停使用所有档案以防误投；请核查应用数据目录。";
export const META_CORRUPT_READ_MESSAGE =
  "模型档案元数据异常，已暂停使用所有档案以防误投；请核查应用数据目录中的档案元数据文件。";
export const META_CORRUPT_WRITE_MESSAGE =
  "模型档案元数据异常，已阻止写入以防覆盖或误投；请先核查应用数据目录中的档案元数据文件。";

export interface ProfileMetaEntry {
  readonly alias: string | null;
  readonly enabled: boolean;
  readonly stateVersion: number;
}

export interface ProfileMetaDocument {
  readonly version: typeof PROFILE_META_VERSION;
  readonly revision: number;
  readonly entries: Readonly<Record<string, ProfileMetaEntry>>;
}

export type ProfileMetaReadResult =
  | {
      readonly ok: true;
      readonly hasFile: boolean;
      readonly doc: ProfileMetaDocument;
      readonly baseline: Buffer | null;
    }
  | {
      readonly ok: false;
      readonly message: string;
    };

export class ProfileWriteError extends Error {
  constructor(readonly reason: "revision_conflict" | "meta_corrupt" | "unconfirmed") {
    super(reason);
  }
}

export function isFilesystemError(error: unknown): error is NodeJS.ErrnoException & { code: string } {
  return error instanceof Error && "code" in error && typeof error.code === "string";
}

function isPlainObject(raw: unknown): raw is Record<string, unknown> {
  return raw !== null && typeof raw === "object" && !Array.isArray(raw);
}

function hasExactKeys(obj: Record<string, unknown>, allowed: ReadonlySet<string>): boolean {
  const keys = Object.keys(obj);
  return keys.length === allowed.size && keys.every((key) => allowed.has(key));
}

function isNonNegativeSafeInteger(raw: unknown): raw is number {
  return typeof raw === "number" && Number.isSafeInteger(raw) && raw >= 0;
}

export function readRegularFileBytes(
  filePath: string,
  maxBytes: number,
  expectedLinks = 1,
):
  | { readonly ok: true; readonly data: Buffer }
  | { readonly ok: false; readonly reason: "missing" | "invalid_file" | "io_error" } {
  let stat: fs.Stats | undefined;
  try {
    stat = fs.lstatSync(filePath, { throwIfNoEntry: false });
  } catch (error) {
    if (!isFilesystemError(error)) throw error;
    return { ok: false, reason: "io_error" };
  }
  if (stat === undefined) return { ok: false, reason: "missing" };
  if (stat.isSymbolicLink() || !stat.isFile() || stat.size > maxBytes) {
    return { ok: false, reason: "invalid_file" };
  }
  const flags = fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0);
  let fd: number | undefined;
  try {
    fd = fs.openSync(filePath, flags);
    const fdStat = fs.fstatSync(fd);
    if (!fdStat.isFile() || fdStat.nlink !== expectedLinks || fdStat.size > maxBytes) {
      return { ok: false, reason: "invalid_file" };
    }
    return { ok: true, data: fs.readFileSync(fd) };
  } catch (error) {
    if (!isFilesystemError(error)) throw error;
    if (error.code === "ENOENT") return { ok: false, reason: "missing" };
    if (error.code === "ELOOP" || error.code === "EISDIR") return { ok: false, reason: "invalid_file" };
    return { ok: false, reason: "io_error" };
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
  }
}

export function fsyncDirectory(dir: string): void {
  const fd = fs.openSync(dir, fs.constants.O_RDONLY | (fs.constants.O_DIRECTORY ?? 0) | (fs.constants.O_NOFOLLOW ?? 0));
  try {
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
}

export function sameFile(file: string, original: fs.BigIntStats): boolean {
  const stat = fs.lstatSync(file, { bigint: true, throwIfNoEntry: false });
  return stat !== undefined && stat.dev === original.dev && stat.ino === original.ino;
}

/** 写锁覆盖首次读取、版本核对、密文发布、元数据替换与目录同步。 */
export function withProfileWriteLock<T>(dir: string, work: () => T): T {
  if (!fs.lstatSync(dir, { throwIfNoEntry: false })) {
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    fsyncDirectory(path.dirname(dir));
  }
  const directory = fs.lstatSync(dir, { bigint: true });
  if (!directory.isDirectory()) throw new ProfileWriteError("meta_corrupt");
  // Darwin 目录 O_EXLOCK 在进程退出时自动释放。其他平台用独占建目录，绝不抢占未知锁。
  const lock = path.join(dir, ".profiles-write-lock");
  let fd: number | undefined;
  let owner: fs.BigIntStats | undefined;
  try {
    if (process.platform === "darwin") {
      fd = fs.openSync(dir, fs.constants.O_DIRECTORY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK | 0x20);
    } else {
      fs.mkdirSync(lock, { mode: 0o700 });
    }
  } catch (error) {
    if (isFilesystemError(error) && (error.code === "EAGAIN" || error.code === "EEXIST")) {
      throw new ProfileWriteError("revision_conflict");
    }
    throw error;
  }
  try {
    owner = fd === undefined ? fs.lstatSync(lock, { bigint: true }) : fs.fstatSync(fd, { bigint: true });
    if (!sameFile(dir, directory) || (fd !== undefined && !sameFile(dir, owner))) {
      throw new ProfileWriteError("revision_conflict");
    }
    return work();
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
    else if (owner && sameFile(lock, owner)) fs.rmdirSync(lock);
  }
}

export function writeDurableExclusiveFile(filePath: string, data: Buffer | string): fs.BigIntStats {
  const flags = fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL;
  const fd = fs.openSync(filePath, flags, 0o600);
  try {
    fs.writeFileSync(fd, data);
    fs.fsyncSync(fd);
    return fs.fstatSync(fd, { bigint: true });
  } catch (error) {
    if (sameFile(filePath, fs.fstatSync(fd, { bigint: true }))) fs.unlinkSync(filePath);
    throw error;
  } finally {
    fs.closeSync(fd);
  }
}

export function isOwnDefaultAlias(id: string, defaultDisplayName: string, alias: string): boolean {
  return (
    normalizeAliasKey(alias) === normalizeAliasKey(defaultDisplayName) ||
    matchReservedDefaultDisplayNameId(alias) === id
  );
}

export function readProfileMeta(
  dir: string,
  records: ReadonlyArray<ParsedProfileId>,
): ProfileMetaReadResult {
  const metaPath = path.join(dir, PROFILE_META_FILE);
  const managed = readRegularFileBytes(path.join(dir, MANAGED), 0);
  if (!managed.ok && managed.reason !== "missing") return { ok: false, message: META_CORRUPT_READ_MESSAGE };
  const rawBytes = readRegularFileBytes(metaPath, MAX_META_BYTES);
  if (!rawBytes.ok) {
    if (rawBytes.reason === "missing" && !managed.ok) {
      // 首次修改时把全部旧档案登记完整，之后缺少任一标记都不能推定为启用。
      const legacy = Object.fromEntries(records.map(({ id }) => [id, { alias: null, enabled: true, stateVersion: 0 }]));
      return {
        ok: true,
        hasFile: false,
        baseline: null,
        doc: {
          version: PROFILE_META_VERSION,
          revision: 0,
          entries: legacy,
        },
      };
    }
    return { ok: false, message: META_CORRUPT_READ_MESSAGE };
  }

  let text: string;
  try {
    text = UTF8_STRICT.decode(rawBytes.data);
  } catch (error) {
    if (!(error instanceof TypeError)) throw error;
    return { ok: false, message: META_CORRUPT_READ_MESSAGE };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
    return { ok: false, message: META_CORRUPT_READ_MESSAGE };
  }

  if (!isPlainObject(parsed) || !hasExactKeys(parsed, ALLOWED_ROOT_KEYS)) {
    return { ok: false, message: META_CORRUPT_READ_MESSAGE };
  }
  if (parsed.version !== PROFILE_META_VERSION || !isNonNegativeSafeInteger(parsed.revision)) {
    return { ok: false, message: META_CORRUPT_READ_MESSAGE };
  }
  if (!isPlainObject(parsed.entries)) {
    return { ok: false, message: META_CORRUPT_READ_MESSAGE };
  }

  // 先登记现有 .enc 默认显示名，防止元数据被篡改冒充任意其他档案。
  const seenAliasKeys = new Map<string, string>();
  for (const record of records) {
    seenAliasKeys.set(
      normalizeAliasKey(defaultProfileDisplayName(record.kind, record.ordinal)),
      record.id,
    );
  }

  const entries: Record<string, ProfileMetaEntry> = Object.create(null) as Record<string, ProfileMetaEntry>;
  for (const [rawId, rawEntry] of Object.entries(parsed.entries)) {
    const parsedId = parseProfileId(rawId);
    if (parsedId === null || !isPlainObject(rawEntry) || !hasExactKeys(rawEntry, ALLOWED_ENTRY_KEYS)) {
      return { ok: false, message: META_CORRUPT_READ_MESSAGE };
    }
    if (typeof rawEntry.enabled !== "boolean" || !isNonNegativeSafeInteger(rawEntry.stateVersion)) {
      return { ok: false, message: META_CORRUPT_READ_MESSAGE };
    }

    let alias: string | null;
    if (rawEntry.alias === null) {
      alias = null;
    } else {
      const checkedAlias = parseProfileAlias(rawEntry.alias);
      if (!checkedAlias.ok || checkedAlias.alias !== rawEntry.alias) {
        return { ok: false, message: META_CORRUPT_READ_MESSAGE };
      }
      const reservedOwner = matchReservedDefaultDisplayNameId(checkedAlias.alias);
      if (reservedOwner !== null && reservedOwner !== parsedId.id) {
        return { ok: false, message: META_CORRUPT_READ_MESSAGE };
      }
      const ownDefaultName = defaultProfileDisplayName(parsedId.kind, parsedId.ordinal);
      const aliasKey = normalizeAliasKey(checkedAlias.alias);
      if (isOwnDefaultAlias(parsedId.id, ownDefaultName, checkedAlias.alias)) {
        alias = null;
      } else {
        const existingOwner = seenAliasKeys.get(aliasKey);
        if (existingOwner !== undefined && existingOwner !== parsedId.id) {
          return { ok: false, message: META_CORRUPT_READ_MESSAGE };
        }
        seenAliasKeys.set(aliasKey, parsedId.id);
        alias = checkedAlias.alias;
      }
    }

    entries[parsedId.id] = {
      alias,
      enabled: rawEntry.enabled,
      stateVersion: rawEntry.stateVersion,
    };
  }

  if (records.some(({ id }) => !Object.hasOwn(entries, id))) {
    return { ok: false, message: META_CORRUPT_READ_MESSAGE };
  }
  return {
    ok: true,
    hasFile: true,
    baseline: rawBytes.data,
    doc: {
      version: PROFILE_META_VERSION,
      revision: parsed.revision,
      entries,
    },
  };
}

function serializeMetaDocument(doc: ProfileMetaDocument): string {
  const sortedEntries: Record<string, ProfileMetaEntry> = {};
  for (const id of Object.keys(doc.entries).sort()) {
    const entry = doc.entries[id]!;
    sortedEntries[id] = {
      alias: entry.alias,
      enabled: entry.enabled,
      stateVersion: entry.stateVersion,
    };
  }
  return `${JSON.stringify({
    version: PROFILE_META_VERSION,
    revision: doc.revision,
    entries: sortedEntries,
  }, null, 2)}\n`;
}

/** 调用方持目录锁。再核对读取时的原始字节，拒绝锁外改写和同版本替换。 */
export function writeProfileMetaAtomic(dir: string, doc: ProfileMetaDocument, baseline: Buffer | null): void {
  const metaPath = path.join(dir, PROFILE_META_FILE);
  const tempPath = path.join(dir, `.profiles-meta.${crypto.randomUUID()}.tmp`);
  const payload = serializeMetaDocument(doc);
  if (!Number.isSafeInteger(doc.revision) || Buffer.byteLength(payload) > MAX_META_BYTES) {
    throw new ProfileWriteError("meta_corrupt");
  }
  const staged = writeDurableExclusiveFile(tempPath, payload);
  let published = false;
  try {
    const current = readRegularFileBytes(metaPath, MAX_META_BYTES);
    if (!current.ok && current.reason !== "missing") throw new ProfileWriteError("meta_corrupt");
    if (!sameFile(tempPath, staged) || (current.ok ? !baseline?.equals(current.data) : baseline !== null)) {
      throw new ProfileWriteError("revision_conflict");
    }
    fs.renameSync(tempPath, metaPath);
    published = true;
    // 仅有旧 .enc 的目录仍可迁移。迁移过的目录丢失整份清单时，冷开也须阻断。
    const marker = path.join(dir, MANAGED);
    if (!fs.lstatSync(marker, { throwIfNoEntry: false })) writeDurableExclusiveFile(marker, "");
    fsyncDirectory(dir);
    const actual = readRegularFileBytes(metaPath, MAX_META_BYTES);
    if (!actual.ok || !actual.data.equals(Buffer.from(payload))) throw new ProfileWriteError("unconfirmed");
  } catch (error) {
    if (published || !sameFile(tempPath, staged)) throw new ProfileWriteError("unconfirmed");
    throw error;
  } finally {
    if (!published && sameFile(tempPath, staged)) fs.unlinkSync(tempPath);
  }
}
