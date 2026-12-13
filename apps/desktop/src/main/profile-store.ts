import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { SafeStorage } from "electron";
import type {
  BoundProfile,
  ModelProfileKind,
  ModelProfileRuntimeState,
  ModelProfileState,
  ModelProfileStatus,
  ProfileChangeKind,
} from "../shared/shell-contract.js";
import {
  fsyncDirectory,
  ProfileWriteError,
  sameFile,
  withProfileWriteLock,
  isFilesystemError,
  isOwnDefaultAlias,
  META_CORRUPT_DIR_MESSAGE,
  META_CORRUPT_READ_MESSAGE,
  META_CORRUPT_WRITE_MESSAGE,
  PROFILE_META_VERSION,
  readProfileMeta,
  readRegularFileBytes,
  writeDurableExclusiveFile,
  writeProfileMetaAtomic,
  type ProfileMetaDocument,
  type ProfileMetaEntry,
} from "./profile-meta.js";
import {
  checkProfileAliasConflict,
  defaultProfileDisplayName,
  parseProfileCreateInput,
  parseProfileDraft,
  parseProfileId,
  parseProfileRenameInput,
  parseProfileSetEnabledInput,
  type AliasPeer,
  type ParsedProfileId,
  type ProfileMutationResult,
  type ProfileRenameInput,
  type ProfileSetEnabledInput,
  type ProfileResolveOutcome,
  type ProfileSaveResult,
  type ProfileShellSnapshot,
  type ProfileWindowRecord,
  type ProfileWindowSnapshot,
} from "./profile-policy.js";

const PROFILE_FILE = /^(openai|anthropic|compatible)-([1-9]\d{0,8})\.enc$/;
const MAX_ENC_BYTES = 1024 * 1024;
const SECURE_LINUX_BACKENDS = new Set(["gnome_libsecret", "kwallet", "kwallet5", "kwallet6"]);
const REVISION_CONFLICT_MESSAGE = "模型档案列表已被其他操作更新，请核对最新列表后重试。";

export type ProfileEncryption = Pick<SafeStorage,
  "isEncryptionAvailable" | "getSelectedStorageBackend" | "encryptString" | "decryptString">;

function supportsProfileEncryption(platform: NodeJS.Platform, storage: ProfileEncryption): boolean {
  if (platform !== "darwin" && platform !== "win32" && platform !== "linux") return false;
  return storage.isEncryptionAvailable() &&
    (platform !== "linux" || SECURE_LINUX_BACKENDS.has(storage.getSelectedStorageBackend()));
}

type DirectoryReadResult =
  | { readonly ok: true; readonly records: ReadonlyArray<ParsedProfileId> }
  | { readonly ok: false; readonly error: string };

type DiskState =
  | {
      readonly ok: true;
      readonly records: ReadonlyArray<ParsedProfileId>;
      readonly meta: ProfileMetaDocument;
      readonly hasMetaFile: boolean;
      readonly baseline: Buffer | null;
    }
  | {
      readonly ok: false;
      readonly records: ReadonlyArray<ParsedProfileId>;
      readonly metaError: string;
    };

function listRecords(dir: string): DirectoryReadResult {
  let stat: fs.Stats | undefined;
  try {
    stat = fs.lstatSync(dir, { throwIfNoEntry: false });
  } catch (error) {
    if (!isFilesystemError(error)) throw error;
    return { ok: false, error: META_CORRUPT_DIR_MESSAGE };
  }
  if (stat === undefined) return { ok: true, records: [] };
  if (stat.isSymbolicLink() || !stat.isDirectory()) {
    return { ok: false, error: META_CORRUPT_DIR_MESSAGE };
  }
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch (error) {
    if (!isFilesystemError(error)) throw error;
    return { ok: false, error: META_CORRUPT_DIR_MESSAGE };
  }
  const records: ParsedProfileId[] = [];
  for (const entry of entries) {
    if (!entry.isFile()) continue;
    const match = PROFILE_FILE.exec(entry.name);
    if (match !== null) {
      records.push({
        id: entry.name.slice(0, -4),
        kind: match[1] as ModelProfileKind,
        ordinal: Number(match[2]),
      });
    }
  }
  records.sort((a, b) => a.kind.localeCompare(b.kind) || a.ordinal - b.ordinal);
  return { ok: true, records };
}

function decryptProfile(dir: string, record: ParsedProfileId, storage: ProfileEncryption): BoundProfile | null {
  const file = readRegularFileBytes(path.join(dir, `${record.id}.enc`), MAX_ENC_BYTES);
  if (!file.ok) return null;
  let text: string;
  try {
    text = storage.decryptString(file.data);
  } catch (error) {
    // 系统凭据不可用或密文不再可解密。不得向窗口、utility 或日志传播系统异常内容。
    if (!(error instanceof Error)) throw error;
    return null;
  }
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
    return null;
  }
  if (raw === null || typeof raw !== "object" || !("id" in raw) || raw.id !== record.id) return null;
  const parsed = parseProfileDraft(raw);
  return parsed.ok && parsed.draft.kind === record.kind ? { id: record.id, ...parsed.draft } : null;
}

function computeEntriesSignature(entries: Readonly<Record<string, ProfileMetaEntry>>): string {
  const ids = Object.keys(entries).sort();
  return ids.map((id) => {
    const entry = entries[id]!;
    return `${id}\u0000${entry.enabled ? "1" : "0"}\u0000${entry.stateVersion}\u0000${entry.alias ?? ""}`;
  }).join("\u0001");
}

function buildAliasPeers(
  records: ReadonlyArray<ParsedProfileId>,
  entries: Readonly<Record<string, ProfileMetaEntry>>,
): AliasPeer[] {
  const peers: AliasPeer[] = [];
  const seen = new Set<string>();
  for (const record of records) {
    seen.add(record.id);
    peers.push({
      id: record.id,
      defaultDisplayName: defaultProfileDisplayName(record.kind, record.ordinal),
      alias: entries[record.id]?.alias ?? null,
    });
  }
  for (const [id, entry] of Object.entries(entries)) {
    if (seen.has(id)) continue;
    const parsed = parseProfileId(id);
    if (parsed === null) continue;
    peers.push({
      id,
      defaultDisplayName: defaultProfileDisplayName(parsed.kind, parsed.ordinal),
      alias: entry.alias,
    });
  }
  return peers;
}

function computeNextOrdinal(
  kind: ModelProfileKind,
  records: ReadonlyArray<ParsedProfileId>,
  entries: Readonly<Record<string, ProfileMetaEntry>>,
): number {
  let maxOrdinal = 0;
  for (const record of records) {
    if (record.kind === kind && record.ordinal > maxOrdinal) maxOrdinal = record.ordinal;
  }
  for (const id of Object.keys(entries)) {
    const parsed = parseProfileId(id);
    if (parsed !== null && parsed.kind === kind && parsed.ordinal > maxOrdinal) {
      maxOrdinal = parsed.ordinal;
    }
  }
  return maxOrdinal + 1;
}

export class ProfileStore {
  private readonly unavailable = new Set<string>();
  private readonly dir: string;

  private unconfirmed = false;
  private initialized = false;
  private lastDiskCorrupt = false;
  private lastDiskHasMetaFile = false;
  private lastDiskRevision = 0;
  private lastDiskRecordSignature = "";
  private lastDiskEntrySignature = "";
  private lastDiskEntries = new Map<string, string>();

  private effectiveRevision = 0;
  private corruptVersionFloor = 0;
  private readonly effectiveStateVersions = new Map<string, number>();

  private lastResolveCorrupt = false;
  private readonly lastKnownStates = new Map<string, ModelProfileState>();

  constructor(
    userData: string,
    private readonly storage: ProfileEncryption,
    private readonly platform: NodeJS.Platform,
  ) {
    this.dir = path.join(userData, "model-profiles-v1");
  }

  private readDiskState(): DiskState {
    const listed = listRecords(this.dir);
    if (!listed.ok) {
      return { ok: false, records: [], metaError: listed.error };
    }
    if (this.unconfirmed) {
      return { ok: false, records: listed.records, metaError: "模型档案写入未确认，已暂停使用，请重新打开应用核对。" };
    }
    const meta = readProfileMeta(this.dir, listed.records);
    if (!meta.ok) {
      return { ok: false, records: listed.records, metaError: meta.message };
    }
    if (!meta.hasFile && this.lastDiskHasMetaFile) {
      return { ok: false, records: listed.records, metaError: META_CORRUPT_READ_MESSAGE };
    }
    return {
      ok: true,
      baseline: meta.baseline,
      records: listed.records,
      meta: meta.doc,
      hasMetaFile: meta.hasFile,
    };
  }

  private reconcile(disk: DiskState): void {
    const recordSignature = disk.records.map((record) => record.id).join(",");

    if (!this.initialized) {
      this.initialized = true;
      this.lastDiskRecordSignature = recordSignature;
      if (disk.ok) {
        this.lastDiskCorrupt = false;
        this.lastDiskHasMetaFile = disk.hasMetaFile;
        this.lastDiskRevision = disk.meta.revision;
        this.lastDiskEntrySignature = computeEntriesSignature(disk.meta.entries);
        this.effectiveRevision = disk.meta.revision;
        this.rebuildDiskEntryCache(disk.records, disk.meta.entries, true);
      } else {
        this.lastDiskCorrupt = true;
        this.lastDiskHasMetaFile = true;
        this.lastDiskRevision = 0;
        this.lastDiskEntrySignature = "";
        this.effectiveRevision = 1;
        this.corruptVersionFloor = 1;
        for (const record of disk.records) {
          this.effectiveStateVersions.set(record.id, 1);
        }
      }
      return;
    }

    if (!disk.ok) {
      if (!this.lastDiskCorrupt || recordSignature !== this.lastDiskRecordSignature) {
        this.effectiveRevision += 1;
        let maxVersion = this.corruptVersionFloor;
        for (const v of this.effectiveStateVersions.values()) {
          if (v > maxVersion) maxVersion = v;
        }
        this.corruptVersionFloor = Math.max(maxVersion + 1, this.effectiveRevision);
        for (const record of disk.records) {
          this.effectiveStateVersions.set(record.id, this.corruptVersionFloor);
        }
        this.lastDiskCorrupt = true;
        this.lastDiskRecordSignature = recordSignature;
        this.lastDiskEntrySignature = "";
      }
      return;
    }

    const entrySignature = computeEntriesSignature(disk.meta.entries);
    const diskChanged =
      this.lastDiskCorrupt ||
      disk.hasMetaFile !== this.lastDiskHasMetaFile ||
      disk.meta.revision !== this.lastDiskRevision ||
      recordSignature !== this.lastDiskRecordSignature ||
      entrySignature !== this.lastDiskEntrySignature;

    if (!diskChanged) return;

    if (this.lastDiskCorrupt) {
      this.effectiveRevision = Math.max(this.effectiveRevision + 1, disk.meta.revision);
    } else if (disk.meta.revision > this.effectiveRevision) {
      this.effectiveRevision = disk.meta.revision;
    } else {
      this.effectiveRevision += 1;
    }

    const recoveredFromCorrupt = this.lastDiskCorrupt;
    for (const record of disk.records) {
      const entry = disk.meta.entries[record.id];
      const diskVersion = entry?.stateVersion ?? 0;
      const prevEff = this.effectiveStateVersions.get(record.id);
      const currSnapshot = this.entryFingerprint(entry);
      const prevSnapshot = this.lastDiskEntries.get(record.id);
      if (recoveredFromCorrupt) {
        this.effectiveStateVersions.set(
          record.id,
          Math.max((prevEff ?? 0) + 1, this.corruptVersionFloor + 1, diskVersion),
        );
      } else if (prevEff === undefined) {
        this.effectiveStateVersions.set(record.id, diskVersion);
      } else if (diskVersion > prevEff) {
        this.effectiveStateVersions.set(record.id, diskVersion);
      } else if (prevSnapshot !== undefined && currSnapshot !== prevSnapshot) {
        this.effectiveStateVersions.set(record.id, prevEff + 1);
      }
    }

    this.lastDiskCorrupt = false;
    this.lastDiskHasMetaFile = disk.hasMetaFile;
    this.lastDiskRevision = disk.meta.revision;
    this.lastDiskRecordSignature = recordSignature;
    this.lastDiskEntrySignature = entrySignature;
    this.rebuildDiskEntryCache(disk.records, disk.meta.entries, false);
  }

  private entryFingerprint(entry: ProfileMetaEntry | undefined): string {
    if (entry === undefined) return "none";
    return `${entry.enabled ? "1" : "0"}\u0000${entry.stateVersion}\u0000${entry.alias ?? ""}`;
  }

  private rebuildDiskEntryCache(
    records: ReadonlyArray<ParsedProfileId>,
    entries: Readonly<Record<string, ProfileMetaEntry>>,
    initEffectiveVersions: boolean,
  ): void {
    this.lastDiskEntries.clear();
    for (const record of records) {
      const entry = entries[record.id];
      this.lastDiskEntries.set(record.id, this.entryFingerprint(entry));
      if (initEffectiveVersions) {
        this.effectiveStateVersions.set(record.id, entry?.stateVersion ?? 0);
      }
    }
    for (const [id, entry] of Object.entries(entries)) {
      if (!this.lastDiskEntries.has(id)) {
        this.lastDiskEntries.set(id, this.entryFingerprint(entry));
      }
      if (initEffectiveVersions && !this.effectiveStateVersions.has(id)) {
        this.effectiveStateVersions.set(id, entry.stateVersion);
      }
    }
  }

  private syncCommittedWrite(
    records: ReadonlyArray<ParsedProfileId>,
    doc: ProfileMetaDocument,
    updatedId: string,
    updatedStateVersion: number,
  ): void {
    this.initialized = true;
    this.lastDiskCorrupt = false;
    this.lastResolveCorrupt = false;
    this.lastDiskHasMetaFile = true;
    this.lastDiskRevision = doc.revision;
    this.effectiveRevision = doc.revision;
    this.lastDiskRecordSignature = records.map((record) => record.id).join(",");
    this.lastDiskEntrySignature = computeEntriesSignature(doc.entries);
    for (const [id, entry] of Object.entries(doc.entries)) {
      const current = this.effectiveStateVersions.get(id) ?? 0;
      if (entry.stateVersion > current) {
        this.effectiveStateVersions.set(id, entry.stateVersion);
      }
    }
    this.effectiveStateVersions.set(updatedId, updatedStateVersion);
    this.rebuildDiskEntryCache(records, doc.entries, false);
  }

  private resolveState(id: string, disk: DiskState): ModelProfileState {
    if (!disk.ok) return "corrupt";
    if (disk.meta.entries[id]?.enabled === false) return "disabled";
    if (this.unavailable.has(id)) return "unavailable";
    return "active";
  }

  private getStateVersion(id: string, disk: DiskState): number {
    const tracked = this.effectiveStateVersions.get(id);
    if (tracked !== undefined) return tracked;
    if (!disk.ok) return this.corruptVersionFloor;
    return disk.meta.entries[id]?.stateVersion ?? 0;
  }

  private buildStatusList(disk: DiskState): ReadonlyArray<ModelProfileStatus> {
    return disk.records.map((record) => {
      const defaultName = defaultProfileDisplayName(record.kind, record.ordinal);
      const displayName = disk.ok ? (disk.meta.entries[record.id]?.alias ?? defaultName) : defaultName;
      const state = this.resolveState(record.id, disk);
      return {
        id: record.id,
        kind: record.kind,
        displayName,
        configured: state === "active",
      };
    });
  }

  private buildWindowRecords(disk: DiskState): ReadonlyArray<ProfileWindowRecord> {
    return disk.records.map((record) => {
      const defaultDisplayName = defaultProfileDisplayName(record.kind, record.ordinal);
      const alias = disk.ok ? (disk.meta.entries[record.id]?.alias ?? null) : null;
      const displayName = alias ?? defaultDisplayName;
      const state = this.resolveState(record.id, disk);
      return {
        id: record.id,
        kind: record.kind,
        displayName,
        defaultDisplayName,
        alias,
        state,
        configured: state === "active",
        stateVersion: this.getStateVersion(record.id, disk),
      };
    });
  }

  private buildWindowSnapshot(disk: DiskState): ProfileWindowSnapshot {
    return {
      revision: this.effectiveRevision,
      metaCorrupt: !disk.ok,
      ...(disk.ok ? {} : { metaError: disk.metaError }),
      profiles: this.buildWindowRecords(disk),
    };
  }

  private buildShellSnapshot(disk: DiskState): ProfileShellSnapshot {
    const profileStates: Record<string, ModelProfileRuntimeState> = {};
    for (const record of disk.records) {
      const state = this.resolveState(record.id, disk);
      profileStates[record.id] = {
        state,
        stateVersion: this.getStateVersion(record.id, disk),
      };
      this.lastKnownStates.set(record.id, state);
    }
    return {
      profiles: this.buildStatusList(disk),
      profilesRevision: this.effectiveRevision,
      profilesCorrupt: !disk.ok,
      profileStates,
    };
  }

  list(): ReadonlyArray<ModelProfileStatus> {
    // 壳状态只读取目录名与书外非敏感元数据，不打开 .enc 文件，不调用 safeStorage。
    const disk = this.readDiskState();
    this.reconcile(disk);
    return this.buildStatusList(disk);
  }

  shellSnapshot(): ProfileShellSnapshot {
    // 非解密壳快照，不打开 .enc 文件，不调用 safeStorage。
    const disk = this.readDiskState();
    this.reconcile(disk);
    return this.buildShellSnapshot(disk);
  }

  listForWindow(): ProfileWindowSnapshot {
    // 独立档案窗只读非敏感元数据，不打开 .enc 文件，不调用 safeStorage。
    const disk = this.readDiskState();
    this.reconcile(disk);
    return this.buildWindowSnapshot(disk);
  }

  private write<T>(work: () => T): T | Extract<ProfileMutationResult, { ok: false }> {
    try {
      return withProfileWriteLock(this.dir, work);
    } catch (error) {
      if (!(error instanceof ProfileWriteError) && !isFilesystemError(error)) throw error;
      const reason = error instanceof ProfileWriteError ? error.reason : "io_error";
      if (reason === "unconfirmed") this.unconfirmed = true;
      const snapshot = this.listForWindow();
      if (this.unconfirmed) {
        return { ok: false, code: "io_error", message: "档案写入未确认，已暂停使用，请重新打开应用核对。", snapshot };
      }
      if (reason === "meta_corrupt" || snapshot.metaCorrupt) {
        return { ok: false, code: "meta_corrupt", message: META_CORRUPT_WRITE_MESSAGE, snapshot };
      }
      if (reason === "revision_conflict" || (isFilesystemError(error) && error.code === "EEXIST")) {
        return { ok: false, code: "revision_conflict", message: REVISION_CONFLICT_MESSAGE, snapshot };
      }
      return { ok: false, code: "io_error", message: "无法写入本机档案，请核对应用数据目录。", snapshot };
    }
  }

  add(raw: unknown): ProfileSaveResult {
    const parsed = parseProfileCreateInput(raw);
    if (!parsed.ok) {
      return { ok: false, code: "invalid_input", message: parsed.message, snapshot: this.listForWindow() };
    }
    if (!supportsProfileEncryption(this.platform, this.storage)) {
      return {
        ok: false,
        code: "encryption_unavailable",
        message: "系统没有可用的安全凭据存储，未保存密钥。",
        snapshot: this.listForWindow(),
      };
    }

    return this.write(() => this.addLocked(parsed));
  }

  private addLocked(parsed: Extract<ReturnType<typeof parseProfileCreateInput>, { ok: true }>): ProfileSaveResult {
    const disk = this.readDiskState();
    this.reconcile(disk);
    if (!disk.ok) {
      return {
        ok: false,
        code: "meta_corrupt",
        message: META_CORRUPT_WRITE_MESSAGE,
        snapshot: this.buildWindowSnapshot(disk),
      };
    }

    const { kind } = parsed.draft;
    const ordinal = computeNextOrdinal(kind, disk.records, disk.meta.entries);
    const id = `${kind}-${ordinal}`;
    if (!parseProfileId(id)) throw new ProfileWriteError("meta_corrupt");
    const defaultName = defaultProfileDisplayName(kind, ordinal);

    let effectiveAlias: string | null = parsed.alias;
    if (effectiveAlias !== null) {
      const conflict = checkProfileAliasConflict(id, effectiveAlias, buildAliasPeers(disk.records, disk.meta.entries));
      if (!conflict.ok) {
        return {
          ok: false,
          code: "alias_conflict",
          message: conflict.message,
          snapshot: this.buildWindowSnapshot(disk),
        };
      }
      if (isOwnDefaultAlias(id, defaultName, effectiveAlias)) {
        effectiveAlias = null;
      }
    }

    const payload = JSON.stringify({ id, ...parsed.draft } satisfies BoundProfile);
    let ciphertext: Buffer;
    try {
      ciphertext = this.storage.encryptString(payload);
    } catch (error) {
      if (!(error instanceof Error)) throw error;
      return {
        ok: false,
        code: "io_error",
        message: "系统无法加密档案，未保存密钥。",
        snapshot: this.buildWindowSnapshot(disk),
      };
    }

    const { dir } = this;
    const encPath = path.join(dir, `${id}.enc`);
    const tempPath = path.join(dir, `.${crypto.randomUUID()}.tmp`);
    const nextRevision = this.effectiveRevision + 1;
    const nextStateVersion = (this.effectiveStateVersions.get(id) ?? 0) + 1;
    const nextDoc: ProfileMetaDocument = {
      version: PROFILE_META_VERSION,
      revision: nextRevision,
      entries: {
        ...disk.meta.entries,
        [id]: {
          alias: effectiveAlias,
          enabled: true,
          stateVersion: nextStateVersion,
        },
      },
    };
    // 留住临时硬链接直到元数据提交，既能核对所有权，也避免新档案被当作旧档案提前解密。
    const own = writeDurableExclusiveFile(tempPath, ciphertext);
    const verifyOwnership = () => {
      const staged = readRegularFileBytes(tempPath, MAX_ENC_BYTES, 2);
      if (!staged.ok || !staged.data.equals(ciphertext) || !sameFile(encPath, own)) {
        throw new ProfileWriteError("unconfirmed");
      }
    };
    let linked = false;
    let retainStage = false;
    try {
      if (!sameFile(tempPath, own)) throw new ProfileWriteError("revision_conflict");
      fs.linkSync(tempPath, encPath);
      linked = true;
      fsyncDirectory(dir);
      verifyOwnership();
      writeProfileMetaAtomic(dir, nextDoc, disk.baseline);
      verifyOwnership();
    } catch (error) {
      if (linked && !(error instanceof ProfileWriteError && error.reason === "unconfirmed")) {
        try {
          verifyOwnership();
          fs.unlinkSync(encPath);
          linked = false;
        } catch {
          // 无法撤回时保留第二个链接，冷开也不能把未提交的密文当作旧档案解密。
          retainStage = sameFile(encPath, own);
          throw new ProfileWriteError("unconfirmed");
        }
      }
      throw error;
    } finally {
      try {
        if (!retainStage && sameFile(tempPath, own)) fs.unlinkSync(tempPath);
        fsyncDirectory(dir);
      } catch (error) {
        if (linked) throw new ProfileWriteError("unconfirmed");
        throw error;
      }
    }

    this.unavailable.delete(id);
    this.lastKnownStates.set(id, "active");
    const snapshot = this.listForWindow();
    if (snapshot.metaCorrupt || snapshot.revision !== nextRevision || !snapshot.profiles.some(p => p.id === id)) {
      throw new ProfileWriteError("unconfirmed");
    }
    return { ok: true, id, displayName: effectiveAlias ?? defaultName, snapshot };
  }

  rename(raw: unknown): ProfileMutationResult {
    const parsed = parseProfileRenameInput(raw);
    if (!parsed.ok) return { ok: false, code: "invalid_input", message: parsed.message, snapshot: this.listForWindow() };
    return this.write(() => this.updateLocked(parsed.input));
  }

  setEnabled(raw: unknown): ProfileMutationResult {
    const parsed = parseProfileSetEnabledInput(raw);
    if (!parsed.ok) return { ok: false, code: "invalid_input", message: parsed.message, snapshot: this.listForWindow() };
    return this.write(() => this.updateLocked(parsed.input));
  }

  private updateLocked(input: ProfileRenameInput | ProfileSetEnabledInput): ProfileMutationResult {
    const disk = this.readDiskState();
    this.reconcile(disk);
    if (!disk.ok) throw new ProfileWriteError("meta_corrupt");
    if (input.expectedRevision !== this.effectiveRevision) throw new ProfileWriteError("revision_conflict");
    const record = disk.records.find(entry => entry.id === input.id);
    if (!record) {
      return { ok: false, code: "not_found", message: "未找到指定的模型档案。", snapshot: this.buildWindowSnapshot(disk) };
    }

    const existing = disk.meta.entries[record.id]!;
    let alias = existing.alias;
    if ("alias" in input) {
      alias = input.alias;
      if (alias !== null) {
        const conflict = checkProfileAliasConflict(record.id, alias, buildAliasPeers(disk.records, disk.meta.entries));
        if (!conflict.ok) {
          return { ok: false, code: "alias_conflict", message: conflict.message, snapshot: this.buildWindowSnapshot(disk) };
        }
        if (isOwnDefaultAlias(record.id, defaultProfileDisplayName(record.kind, record.ordinal), alias)) alias = null;
      }
    }
    const stateVersion = this.getStateVersion(record.id, disk) + 1;
    const nextDoc: ProfileMetaDocument = {
      version: PROFILE_META_VERSION,
      revision: this.effectiveRevision + 1,
      entries: {
        ...disk.meta.entries,
        [record.id]: { alias, enabled: "enabled" in input ? input.enabled : existing.enabled, stateVersion },
      },
    };
    writeProfileMetaAtomic(this.dir, nextDoc, disk.baseline);
    if ("enabled" in input && input.enabled) this.unavailable.delete(record.id);
    this.syncCommittedWrite(disk.records, nextDoc, record.id, stateVersion);
    const snapshot = this.buildWindowSnapshot({ ...disk, meta: nextDoc, hasMetaFile: true });
    const profile = snapshot.profiles.find(item => item.id === record.id)!;
    this.lastKnownStates.set(record.id, profile.state);
    return { ok: true, profile, snapshot };
  }

  resolve(id: string): ProfileResolveOutcome {
    if (parseProfileId(id) === null) {
      return {
        profile: null,
        statusChanged: false,
        reason: "not_found",
        revision: this.effectiveRevision,
      };
    }

    const prevCorrupt = this.lastResolveCorrupt;
    const prevState = this.lastKnownStates.get(id);
    let disk = this.readDiskState();
    this.reconcile(disk);
    let profile: BoundProfile | null = null;
    let decrypted: BoundProfile | null = null;
    let beforeEntry: ProfileMetaEntry | undefined;
    let entryChangedDuringDecrypt = false;
    const candidate = disk.records.find(entry => entry.id === id);
    if (disk.ok && candidate && disk.meta.entries[id]?.enabled !== false && supportsProfileEncryption(this.platform, this.storage)) {
      beforeEntry = disk.meta.entries[id];
      decrypted = decryptProfile(this.dir, candidate, this.storage);
      // 系统解密可能等待授权。在返回凭据前重读，期间停用、改名、恢复或损坏都不能沿用旧授权。
      disk = this.readDiskState();
      this.reconcile(disk);
      entryChangedDuringDecrypt =
        disk.ok && this.entryFingerprint(beforeEntry) !== this.entryFingerprint(disk.meta.entries[id]);
      profile = disk.ok && !entryChangedDuringDecrypt ? decrypted : null;
    }

    if (!disk.ok) {
      const statusChanged = !prevCorrupt;
      this.lastResolveCorrupt = true;
      const stateVersion = this.getStateVersion(id, disk);
      const revision = this.effectiveRevision;
      this.lastKnownStates.set(id, "corrupt");
      return {
        profile: null,
        statusChanged,
        reason: "corrupt",
        stateVersion,
        revision,
        ...(statusChanged
          ? {
              change: {
                type: "profile_state_changed" as const,
                revision,
                profileId: null,
                state: "corrupt" as const,
                stateVersion,
                change: "corrupt" as const,
              },
            }
          : {}),
      };
    }

    this.lastResolveCorrupt = false;
    const record = disk.records.find((entry) => entry.id === id);
    if (record === undefined) {
      const hadActive = prevState !== undefined && prevState !== "corrupt";
      this.unavailable.delete(id);
      this.lastKnownStates.delete(id);
      return {
        profile: null,
        statusChanged: hadActive,
        reason: "not_found",
        revision: this.effectiveRevision,
      };
    }

    if (disk.meta.entries[id]?.enabled === false) {
      const stateVersion = this.getStateVersion(id, disk);
      const revision = this.effectiveRevision;
      const statusChanged = prevState === "active" || prevState === "unavailable" || prevCorrupt;
      this.lastKnownStates.set(id, "disabled");
      return {
        profile: null,
        statusChanged,
        reason: "disabled",
        stateVersion,
        revision,
        ...(statusChanged
          ? {
              change: {
                type: "profile_state_changed" as const,
                revision,
                profileId: id,
                state: "disabled" as const,
                stateVersion,
                change: "disabled" as const,
              },
            }
          : {}),
      };
    }

    if (profile !== null) {
      const wasUnavailable = this.unavailable.delete(id);
      if (wasUnavailable) {
        this.effectiveRevision += 1;
        this.effectiveStateVersions.set(id, this.getStateVersion(id, disk) + 1);
      }
      const statusChanged = wasUnavailable || prevCorrupt;
      const stateVersion = this.getStateVersion(id, disk);
      const revision = this.effectiveRevision;
      this.lastKnownStates.set(id, "active");
      return {
        profile,
        statusChanged,
        stateVersion,
        revision,
        ...(statusChanged
          ? {
              change: {
                type: "profile_state_changed" as const,
                revision,
                profileId: id,
                state: "active" as const,
                stateVersion,
                change: "recovered" as const,
              },
            }
          : {}),
      };
    }

    if (decrypted !== null && entryChangedDuringDecrypt) {
      // 解密本身成功但等待期间发生改名或停用再恢复：拒绝放行旧凭据且不自动重试，也不把健康档案误标为不可用。
      this.unavailable.delete(id);
      const beforeNormalized: ProfileMetaEntry = beforeEntry ?? {
        alias: null,
        enabled: true,
        stateVersion: 1,
      };
      const afterNormalized: ProfileMetaEntry = disk.meta.entries[id] ?? {
        alias: null,
        enabled: true,
        stateVersion: 1,
      };
      const isConcurrentPureRename =
        beforeNormalized.enabled === true &&
        afterNormalized.enabled === true &&
        afterNormalized.stateVersion === beforeNormalized.stateVersion + 1 &&
        beforeNormalized.alias !== afterNormalized.alias;
      const changeKind: ProfileChangeKind = isConcurrentPureRename ? "renamed" : "restored";
      const stateVersion = this.getStateVersion(id, disk);
      const revision = this.effectiveRevision;
      this.lastKnownStates.set(id, "active");
      return {
        profile: null,
        statusChanged: true,
        reason: "version_mismatch",
        stateVersion,
        revision,
        change: {
          type: "profile_state_changed" as const,
          revision,
          profileId: id,
          state: "active" as const,
          stateVersion,
          change: changeKind,
        },
      };
    }

    const newlyUnavailable = !this.unavailable.has(id);
    this.unavailable.add(id);
    if (newlyUnavailable) {
      this.effectiveRevision += 1;
      this.effectiveStateVersions.set(id, this.getStateVersion(id, disk) + 1);
    }
    const statusChanged = newlyUnavailable || prevCorrupt;
    const stateVersion = this.getStateVersion(id, disk);
    const revision = this.effectiveRevision;
    this.lastKnownStates.set(id, "unavailable");
    return {
      profile: null,
      statusChanged,
      reason: "unavailable",
      stateVersion,
      revision,
      ...(statusChanged
        ? {
            change: {
              type: "profile_state_changed" as const,
              revision,
              profileId: id,
              state: "unavailable" as const,
              stateVersion,
              change: "unavailable" as const,
            },
          }
        : {}),
    };
  }
}
