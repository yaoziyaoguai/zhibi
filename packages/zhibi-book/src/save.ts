import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import YAML from "yaml";
import {
  isInsideRealBookRoot,
  inspectRelativeEntryBoundary,
  resolveBestEffortRealPath,
  shouldIgnoreDiscoveryEntry,
  verifyMountRootUnchanged,
} from "./boundary.js";
import {
  directoryIdentity, errnoLabel, fsyncDirectory, fsyncDirectoryChain, isErrno,
  readRegularFile, readRegularSnapshot, removeTemporaryFile, runSwapHelper, swapHelperProblem,
  writeNewFileDurable, writeReplaceDurable, type FileSnapshot,
} from "./durable.js";
import { splitFrontmatter } from "./chapter-format.js";
import { patchEntityFact } from "./fact-format.js";
import { inspectBookDirectory } from "./inspect.js";
import {
  decodeUtf8Bytes, isPlainObject, parseBookFact, parseBookLorebookTrigger, parseBookPoint, parseBookPovSpec,
  parseBookQuoteRef, parseChapterMarkdown, parseStrictYamlMap, resolveBookQuote, sha256Hex,
} from "./parse.js";
import {
  BookSaveError,
  type BookChapterSummary,
  type BookCreateChapterRequest,
  type BookCreateChapterResult,
  type BookDraftReceipt,
  type BookFact,
  type BookPreserveDraftRequest,
  type BookPreservedVersions,
  type BookQuoteRef,
  type BookRecoveryCandidate,
  type BookRecoveryDetail,
  type BookRecoveryVersion,
  type BookSaveFactRequest,
  type BookSaveFactResult,
  type BookSaveReasonCode,
  type BookSaveRequest,
  type BookSaveResult,
  type BookSaveStyleRequest,
  type BookSaveStyleResult,
  type BookSaveStatus,
  type BookSaveTargetSnapshot,
  type BookWorkspaceListing,
} from "./types.js";

const JOURNAL_FILE = "journal.json";
const RESULT_FILE = "result.json";
const BASE_COPY_FILE = "base.md";
const TARGET_COPY_FILE = "target.md";
const SWAPPED_OUT_FILE = "swapped-out.md";
const EXTERNAL_FILE = "external.md";
const SWAP_VERIFIED_FILE = "swap-verified.json";
const STAGE_PREFIX = ".zhibi-stage-";
const SAVE_ID_PATTERN = /^[A-Za-z0-9._:-]{1,128}$/;
const HASH_PATTERN = /^[0-9a-f]{64}$/;
const CHECKOUT_TOKEN_PATTERN = /^git:[0-9a-f]{64}$/;
const GIT_OBJECT_ID_PATTERN = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;
const PRIVATE_NOTE_LINE = /^[^\S\r\n\u2028\u2029]*%%/mu;
const LINE_BREAK = /[\r\n\u2028\u2029]/u;
const NEW_CHAPTER_ORDER_BASE = 100;

const SAVE_STATUSES: ReadonlySet<string> = new Set(["saved", "conflict", "failed", "indeterminate"]);

const SAVE_REASON_CODES: ReadonlySet<string> = new Set([
  "saved",
  "already-saved",
  "no-change",
  "baseline-mismatch",
  "checkout-changed",
  "checkout-unconfirmed",
  "swapped-external",
  "swap-failed",
  "swap-unavailable",
  "recovery-unavailable",
  "write-failed",
  "pre-swap-terminated",
  "evidence-missing",
  "path-changed",
  "create-path-conflict",
  "create-not-applied",
]);

/**
 * Git 检出上下文快照。书即使位于仓库子目录或 linked worktree，也以工作树 HEAD 与
 * 实际 ref 值识别分支切换；无法确认时返回 unknown，保存流程据此拒绝写入。
 */
export interface GitCheckoutSnapshot {
  readonly kind: "none" | "git" | "unknown";
  readonly token: string | null;
  readonly detail: string;
}

export interface BookSaveEnvironment {
  readonly entryBookDir: string;
  readonly realBookRoot: string;
  readonly bookId: string;
  readonly mountId: string;
  readonly recoveryRoot: string | null;
  readonly swapHelperPath: string | null;
  readonly initialCheckout: GitCheckoutSnapshot;
  readonly list: (savingChapterId?: string) => BookWorkspaceListing;
}

export interface BookSaveService {
  save(request: BookSaveRequest): BookSaveResult;
  saveFact(request: BookSaveFactRequest): BookSaveFactResult;
  saveStyle(request: BookSaveStyleRequest): BookSaveStyleResult;
  createChapter(request: BookCreateChapterRequest): BookCreateChapterResult;
  recover(saveId: string): BookSaveResult | BookCreateChapterResult;
  preserveDraft(request: BookPreserveDraftRequest): BookDraftReceipt;
  readRecovery(saveId: string): BookRecoveryDetail;
  listRecoveries(): ReadonlyArray<BookRecoveryCandidate>;
}

interface SaveJournal {
  readonly schema: 1;
  readonly operation: BookRecoveryCandidate["operation"];
  readonly saveId: string;
  readonly mountId: string;
  readonly editSeq: number;
  readonly realBookRoot: string;
  readonly bookId: string;
  readonly chapterId: string;
  readonly volumeId: string;
  readonly order: number;
  readonly title: string | null;
  readonly relPath: string;
  readonly officialPath: string;
  readonly stageName: string | null;
  readonly stagePath: string | null;
  readonly baselineHashHex: string | null;
  readonly targetHashHex: string;
  readonly targetHasBom: boolean;
  readonly baseCopyPath: string | null;
  readonly targetCopyPath: string;
  readonly checkoutKind: GitCheckoutSnapshot["kind"];
  readonly checkoutToken: string | null;
  readonly expectedCheckoutToken?: string | null;
  readonly editSessionId?: string;
  readonly recoverySaveId?: string;
  readonly parentIdentity?: string;
  readonly stageIdentity?: string;
  readonly createdAt: string;
  readonly updatedAt: string;
}

interface SwapVerifiedMarker {
  readonly schema: 1;
  readonly saveId: string;
  readonly actualSwappedOutHashHex: string;
  readonly officialHashAtVerification: string | null;
  readonly verifiedAt: string;
}

interface OfficialSnapshot extends FileSnapshot {
  readonly officialPath: string;
  readonly parentIdentity: string;
}

type CheckoutConflict = "checkout-changed" | "checkout-unconfirmed";

type UpdateObservation = {
  readonly directory: string | null;
  readonly official: FileSnapshot | null;
  readonly stage: FileSnapshot | null;
};

/**
 * 只有磁盘/权限类 errno 才降级为 Failed 结果；其余错误沿调用栈传播。
 */
function isStorageAvailabilityError(err: unknown): boolean {
  if (!(err instanceof Error)) return false;
  const code = (err as NodeJS.ErrnoException).code;
  return (
    code === "ENOSPC" ||
    code === "EDQUOT" ||
    code === "EACCES" ||
    code === "EPERM" ||
    code === "EROFS"
  );
}

function readDirIfExists(dirPath: string): ReadonlyArray<fs.Dirent> {
  try {
    return fs.readdirSync(dirPath, { withFileTypes: true });
  } catch (err) {
    if (isErrno(err, "ENOENT") || isErrno(err, "ENOTDIR")) return [];
    throw err;
  }
}

function readFileIfExists(filePath: string): Buffer | null {
  try {
    return fs.readFileSync(filePath);
  } catch (err) {
    if (isErrno(err, "ENOENT") || isErrno(err, "ENOTDIR") || isErrno(err, "EISDIR")) {
      return null;
    }
    throw err;
  }
}

function preserveImmutableFile(filePath: string, bytes: Buffer): void {
  let existing = readRegularFile(filePath);
  if (existing === null) {
    try {
      writeReplaceDurable(filePath, bytes, true);
      return;
    } catch (err) {
      if (!isErrno(err, "EEXIST")) throw err;
      existing = readRegularFile(filePath);
    }
  }
  if (existing === null || !existing.equals(bytes)) {
    corruptRecord(`已登记的 ${path.basename(filePath)} 与待保全字节不一致`);
  }
  fsyncDirectory(path.dirname(filePath));
}

function writeJournal(sessionDir: string, journal: SaveJournal, exclusive = false): void {
  writeReplaceDurable(
    path.join(sessionDir, JOURNAL_FILE),
    Buffer.from(`${JSON.stringify(journal, null, 2)}\n`, "utf8"),
    exclusive,
  );
}

function writeSaveResultFile(sessionDir: string, result: BookSaveResult): void {
  writeReplaceDurable(
    path.join(sessionDir, RESULT_FILE),
    Buffer.from(`${JSON.stringify(result, null, 2)}\n`, "utf8"),
  );
}

function writeCreateResultFile(sessionDir: string, result: BookCreateChapterResult): void {
  writeReplaceDurable(
    path.join(sessionDir, RESULT_FILE),
    Buffer.from(`${JSON.stringify(result, null, 2)}\n`, "utf8"),
  );
}

function corruptRecord(message: string): never {
  throw new BookSaveError("CORRUPT_SAVE_RECORD", `恢复记录损坏：${message}`);
}

function corruptField(record: Record<string, unknown>, key: string, expected: string): never {
  corruptRecord(`字段 ${key} 须为${expected}（实际：${typeof record[key]}）`);
}

function fieldString(record: Record<string, unknown>, key: string): string {
  const value = record[key];
  if (typeof value !== "string") corruptField(record, key, "字符串");
  return value;
}

function fieldOptionalString(record: Record<string, unknown>, key: string): string | undefined {
  return record[key] === undefined ? undefined : fieldString(record, key);
}

function fieldNullableString(record: Record<string, unknown>, key: string): string | null {
  const value = record[key];
  if (value === null) return null;
  if (typeof value !== "string") corruptField(record, key, "字符串或 null");
  return value;
}

function fieldInteger(record: Record<string, unknown>, key: string): number {
  const value = record[key];
  if (typeof value !== "number" || !Number.isSafeInteger(value)) {
    corruptField(record, key, "安全整数");
  }
  return value;
}

function fieldNullableInteger(record: Record<string, unknown>, key: string): number | null {
  const value = record[key];
  if (value === null) return null;
  if (typeof value !== "number" || !Number.isSafeInteger(value)) {
    corruptField(record, key, "安全整数或 null");
  }
  return value;
}

function fieldBoolean(record: Record<string, unknown>, key: string): boolean {
  const value = record[key];
  if (typeof value !== "boolean") corruptField(record, key, "布尔值");
  return value;
}

function fieldHashOrNull(record: Record<string, unknown>, key: string): string | null {
  const value = fieldNullableString(record, key);
  if (value !== null && !HASH_PATTERN.test(value)) corruptField(record, key, "SHA-256 十六进制串");
  return value;
}

function fieldHash(record: Record<string, unknown>, key: string): string {
  const value = fieldString(record, key);
  if (!HASH_PATTERN.test(value)) corruptField(record, key, "SHA-256 十六进制串");
  return value;
}

function parseJournalValue(raw: string, sessionDir: string): SaveJournal {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    corruptRecord(`journal.json 不是有效 JSON（${sessionDir}）`);
  }
  if (!isPlainObject(parsed)) corruptRecord("journal.json 顶层须为对象");
  if (parsed.schema !== 1) corruptRecord("journal.json schema 须为 1");

  const operation = fieldString(parsed, "operation");
  if (operation !== "update" && operation !== "create" && operation !== "draft") {
    corruptRecord(`journal.operation 无效：${operation}`);
  }
  const checkoutKind = fieldString(parsed, "checkoutKind");
  if (checkoutKind !== "none" && checkoutKind !== "git" && checkoutKind !== "unknown") {
    corruptRecord(`journal.checkoutKind 无效：${checkoutKind}`);
  }

  return {
    schema: 1,
    operation,
    saveId: fieldString(parsed, "saveId"),
    mountId: fieldString(parsed, "mountId"),
    editSeq: fieldInteger(parsed, "editSeq"),
    realBookRoot: fieldString(parsed, "realBookRoot"),
    bookId: fieldString(parsed, "bookId"),
    chapterId: fieldString(parsed, "chapterId"),
    volumeId: fieldString(parsed, "volumeId"),
    order: fieldInteger(parsed, "order"),
    title: fieldNullableString(parsed, "title"),
    relPath: fieldString(parsed, "relPath"),
    officialPath: fieldString(parsed, "officialPath"),
    stageName: fieldNullableString(parsed, "stageName"),
    stagePath: fieldNullableString(parsed, "stagePath"),
    baselineHashHex: fieldHashOrNull(parsed, "baselineHashHex"),
    targetHashHex: fieldHash(parsed, "targetHashHex"),
    targetHasBom: fieldBoolean(parsed, "targetHasBom"),
    baseCopyPath: fieldNullableString(parsed, "baseCopyPath"),
    targetCopyPath: fieldString(parsed, "targetCopyPath"),
    checkoutKind,
    checkoutToken: fieldNullableString(parsed, "checkoutToken"),
    expectedCheckoutToken: parsed.expectedCheckoutToken === undefined
      ? undefined
      : fieldNullableString(parsed, "expectedCheckoutToken"),
    editSessionId: fieldOptionalString(parsed, "editSessionId"),
    recoverySaveId: fieldOptionalString(parsed, "recoverySaveId"),
    parentIdentity: fieldOptionalString(parsed, "parentIdentity"),
    stageIdentity: fieldOptionalString(parsed, "stageIdentity"),
    createdAt: fieldString(parsed, "createdAt"),
    updatedAt: fieldString(parsed, "updatedAt"),
  };
}

function parsePreservedVersions(value: unknown): BookPreservedVersions {
  if (!isPlainObject(value)) corruptRecord("preservedVersions 须为对象");
  return {
    basePath: fieldNullableString(value, "basePath"),
    targetPath: fieldNullableString(value, "targetPath"),
    swappedOutPath: fieldNullableString(value, "swappedOutPath"),
    externalPath: fieldNullableString(value, "externalPath"),
  };
}

function parseAck(value: unknown): BookSaveResult["ack"] {
  if (value === null) return null;
  if (!isPlainObject(value)) corruptRecord("ack 须为对象或 null");
  return {
    saveId: fieldString(value, "saveId"),
    editSeq: fieldInteger(value, "editSeq"),
    fileHashHex: fieldHash(value, "fileHashHex"),
  };
}

function parseSaveResultValue(value: unknown): BookSaveResult {
  if (!isPlainObject(value)) corruptRecord("result.json 顶层须为对象");
  if (value.kind !== "save_result") corruptRecord("result.kind 须为 save_result");

  const status = fieldString(value, "status");
  if (!SAVE_STATUSES.has(status)) corruptRecord(`result.status 无效：${status}`);
  const reasonCode = fieldString(value, "reasonCode");
  if (!SAVE_REASON_CODES.has(reasonCode)) corruptRecord(`result.reasonCode 无效：${reasonCode}`);
  const source = fieldString(value, "source");
  if (source !== "save" && source !== "recovery") corruptRecord(`result.source 无效：${source}`);
  const editSessionId = fieldOptionalString(value, "editSessionId");

  return {
    kind: "save_result",
    source,
    status: status as BookSaveStatus,
    reasonCode: reasonCode as BookSaveReasonCode,
    message: fieldString(value, "message"),
    saveId: fieldString(value, "saveId"),
    editSeq: fieldInteger(value, "editSeq"),
    mountId: fieldString(value, "mountId"),
    chapterId: fieldString(value, "chapterId"),
    ...(editSessionId !== undefined ? { editSessionId } : {}),
    volumeId: fieldNullableString(value, "volumeId"),
    order: fieldNullableInteger(value, "order"),
    relPath: fieldString(value, "relPath"),
    officialPath: fieldString(value, "officialPath"),
    expectedFileHash: fieldHashOrNull(value, "expectedFileHash"),
    targetHashHex: fieldHash(value, "targetHashHex"),
    currentOfficialHashHex: fieldHashOrNull(value, "currentOfficialHashHex"),
    actualSwappedOutHashHex: fieldHashOrNull(value, "actualSwappedOutHashHex"),
    ack: parseAck(value.ack),
    preservedVersions: parsePreservedVersions(value.preservedVersions),
    recordedAt: fieldString(value, "recordedAt"),
  };
}

function parseCreateResultValue(value: unknown): BookCreateChapterResult {
  if (!isPlainObject(value)) corruptRecord("result.json 顶层须为对象");
  if (value.kind !== "create_result") corruptRecord("result.kind 须为 create_result");

  const status = fieldString(value, "status");
  if (status !== "saved" && status !== "failed" && status !== "indeterminate") {
    corruptRecord(`create_result.status 无效：${status}`);
  }
  const reasonCode = fieldString(value, "reasonCode");
  if (!SAVE_REASON_CODES.has(reasonCode)) corruptRecord(`result.reasonCode 无效：${reasonCode}`);

  return {
    kind: "create_result",
    status,
    reasonCode: reasonCode as BookSaveReasonCode,
    message: fieldString(value, "message"),
    saveId: fieldString(value, "saveId"),
    editSeq: fieldInteger(value, "editSeq"),
    mountId: fieldString(value, "mountId"),
    volumeId: fieldString(value, "volumeId"),
    chapterId: fieldString(value, "chapterId"),
    order: fieldNullableInteger(value, "order"),
    title: fieldString(value, "title"),
    relPath: fieldString(value, "relPath"),
    fileHashHex: fieldHashOrNull(value, "fileHashHex"),
    preservedTargetPath: fieldNullableString(value, "preservedTargetPath"),
    recordedAt: fieldString(value, "recordedAt"),
  };
}

function readStoredResult(sessionDir: string): BookSaveResult | BookCreateChapterResult | null {
  const raw = readRegularFile(path.join(sessionDir, RESULT_FILE));
  if (raw === null) return null;
  let value: unknown;
  try {
    value = JSON.parse(raw.toString("utf8"));
  } catch {
    corruptRecord(`result.json 不是有效 JSON（${sessionDir}）`);
  }
  if (!isPlainObject(value)) corruptRecord("result.json 顶层须为对象");
  if (value.kind === "save_result") return parseSaveResultValue(value);
  if (value.kind === "create_result") return parseCreateResultValue(value);
  corruptRecord("result.kind 须为 save_result 或 create_result");
}

function readSwapVerifiedMarker(sessionDir: string): SwapVerifiedMarker | null {
  const raw = readRegularFile(path.join(sessionDir, SWAP_VERIFIED_FILE));
  if (raw === null) return null;
  let value: unknown;
  try {
    value = JSON.parse(raw.toString("utf8"));
  } catch {
    corruptRecord("swap-verified.json 不是有效 JSON");
  }
  if (!isPlainObject(value)) corruptRecord("swap-verified.json 顶层须为对象");
  if (value.schema !== 1) corruptRecord("swap-verified.json schema 须为 1");
  return {
    schema: 1,
    saveId: fieldString(value, "saveId"),
    actualSwappedOutHashHex: fieldHash(value, "actualSwappedOutHashHex"),
    officialHashAtVerification: fieldHashOrNull(value, "officialHashAtVerification"),
    verifiedAt: fieldString(value, "verifiedAt"),
  };
}

function findGitEntry(realBookRoot: string): { readonly gitDir: string } | null {
  let cursor = realBookRoot;
  while (true) {
    const candidate = path.join(cursor, ".git");
    const lstat = fs.lstatSync(candidate, { throwIfNoEntry: false });
    if (lstat) {
      if (lstat.isSymbolicLink()) {
        const resolved = fs.realpathSync.native(candidate);
        if (!fs.statSync(resolved).isDirectory()) {
          throw new Error(`.git 符号链接未指向目录：${candidate}`);
        }
        return { gitDir: resolved };
      }
      if (lstat.isDirectory()) {
        return { gitDir: fs.realpathSync.native(candidate) };
      }
      if (lstat.isFile()) {
        const pointer = fs.readFileSync(candidate, "utf8");
        const match = /^gitdir:[ \t]*(.+?)[ \t]*$/m.exec(pointer);
        const target = match?.[1];
        if (!target || /[\r\n\0]/.test(target)) {
          throw new Error(`.git 指针文件格式无效：${candidate}`);
        }
        return { gitDir: fs.realpathSync.native(path.resolve(cursor, target)) };
      }
      throw new Error(`.git 既不是目录也不是指针文件：${candidate}`);
    }
    const parent = path.dirname(cursor);
    if (parent === cursor) return null;
    cursor = parent;
  }
}

function resolveGitToken(gitDir: string): string | null {
  const headBytes = readFileIfExists(path.join(gitDir, "HEAD"));
  if (headBytes === null) return null;
  const head = headBytes.toString("utf8").trim();
  if (head.length === 0) return null;

  const commondirBytes = readFileIfExists(path.join(gitDir, "commondir"));
  const commonDir = commondirBytes === null
    ? gitDir
    : fs.realpathSync.native(path.resolve(gitDir, commondirBytes.toString("utf8").trim()));

  let refValue: string | null = null;
  const symref = /^ref:[ \t]*(.+)$/.exec(head);
  if (symref) {
    const refName = symref[1]!.trim();
    if (!refName.startsWith("refs/") || !refName.split("/").every(isPathSafeSegment)) return null;
    const loose =
      readFileIfExists(path.join(gitDir, refName)) ??
      readFileIfExists(path.join(commonDir, refName));
    if (loose !== null) {
      refValue = loose.toString("utf8").trim();
    } else {
      const packed = readFileIfExists(path.join(commonDir, "packed-refs"));
      if (packed !== null) {
        for (const line of packed.toString("utf8").split("\n")) {
          const trimmed = line.trim();
          if (trimmed.length === 0 || trimmed.startsWith("#")) continue;
          const parts = trimmed.split(/\s+/);
          if (parts.length >= 2 && parts[1] === refName) {
            refValue = parts[0] ?? null;
            break;
          }
        }
      }
    }
    if (refValue !== null && !GIT_OBJECT_ID_PATTERN.test(refValue)) return null;
  } else if (!GIT_OBJECT_ID_PATTERN.test(head)) {
    return null;
  }

  return crypto
    .createHash("sha256")
    .update(JSON.stringify({ gitDir, commonDir, head, refValue }))
    .digest("hex");
}

export function readGitCheckoutSnapshot(realBookRoot: string): GitCheckoutSnapshot {
  let gitDir: string | null;
  try {
    gitDir = findGitEntry(realBookRoot)?.gitDir ?? null;
  } catch (err) {
    return {
      kind: "unknown",
      token: null,
      detail: `无法确认 Git 检出上下文：${errnoLabel(err)}`,
    };
  }
  if (gitDir === null) {
    return { kind: "none", token: null, detail: "书目录不在 Git 检出内" };
  }
  let token: string | null;
  try {
    token = resolveGitToken(gitDir);
  } catch (err) {
    return {
      kind: "unknown",
      token: null,
      detail: `无法读取 Git 检出状态：${errnoLabel(err)}`,
    };
  }
  if (token === null) {
    return { kind: "unknown", token: null, detail: `Git 检出缺少有效 HEAD：${gitDir}` };
  }
  return { kind: "git", token, detail: `Git 检出：${gitDir}` };
}

export function checkoutTokenOf(snapshot: Pick<GitCheckoutSnapshot, "kind" | "token">): string | null {
  if (snapshot.kind === "none") return "none";
  return snapshot.token === null ? null : `git:${snapshot.token}`;
}

function isValidCheckoutToken(value: unknown): value is string | null {
  return value === null || value === "none" ||
    (typeof value === "string" && CHECKOUT_TOKEN_PATTERN.test(value));
}

function isValidIdentifier(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.length > 0 &&
    value.length <= 512 &&
    value === value.trim() &&
    !/[\u0000-\u001f\u007f]/.test(value)
  );
}

function isPathSafeSegment(value: string): boolean {
  return (
    isValidIdentifier(value) &&
    value !== "." &&
    value !== ".." &&
    !value.includes("/") &&
    !value.includes("\\")
  );
}

function isManagedChapterPath(value: unknown): value is string {
  if (typeof value !== "string" || /[\\\x00-\x1f\x7f]/.test(value)) return false;
  const [manuscript, volume, file, ...trailing] = value.split("/");
  return manuscript === "manuscript" && volume !== undefined && file !== undefined &&
    trailing.length === 0 && isPathSafeSegment(volume) && !shouldIgnoreDiscoveryEntry(volume) &&
    file.endsWith(".md") && !shouldIgnoreDiscoveryEntry(file);
}

export function isValidSaveId(value: unknown): value is string {
  return (
    typeof value === "string" &&
    SAVE_ID_PATTERN.test(value) &&
    value !== "." &&
    value !== ".."
  );
}

export function validateBookSaveRequest(raw: unknown): BookSaveRequest {
  if (!isPlainObject(raw)) {
    throw new BookSaveError("INVALID_SAVE_REQUEST", "save 参数必须为对象");
  }
  const mountId = raw.mountId;
  if (!isValidIdentifier(mountId)) {
    throw new BookSaveError("INVALID_SAVE_REQUEST", "save.mountId 须为非空字符串");
  }
  const chapterId = raw.chapterId;
  if (!isValidIdentifier(chapterId)) {
    throw new BookSaveError("INVALID_SAVE_REQUEST", "save.chapterId 须为非空字符串");
  }
  const saveId = raw.saveId;
  if (!isValidSaveId(saveId)) {
    throw new BookSaveError("INVALID_SAVE_REQUEST", "save.saveId 格式无效");
  }
  const editSeq = raw.editSeq;
  if (typeof editSeq !== "number" || !Number.isSafeInteger(editSeq) || editSeq <= 0) {
    throw new BookSaveError("INVALID_SAVE_REQUEST", "save.editSeq 须为正安全整数");
  }
  const expectedFileHash = raw.expectedFileHash;
  if (typeof expectedFileHash !== "string" || !HASH_PATTERN.test(expectedFileHash)) {
    throw new BookSaveError("INVALID_SAVE_REQUEST", "save.expectedFileHash 须为 SHA-256 十六进制串");
  }
  const { editSessionId, expectedCheckoutToken, recoverySaveId } = raw;
  if (editSessionId !== undefined && !isValidIdentifier(editSessionId)) {
    throw new BookSaveError("INVALID_SAVE_REQUEST", "save.editSessionId 须为非空字符串");
  }
  if (expectedCheckoutToken !== undefined && !isValidCheckoutToken(expectedCheckoutToken)) {
    throw new BookSaveError("INVALID_SAVE_REQUEST", "save.expectedCheckoutToken 格式无效");
  }
  if (recoverySaveId !== undefined && (!isValidSaveId(recoverySaveId) || recoverySaveId === saveId)) {
    throw new BookSaveError("INVALID_SAVE_REQUEST", "save.recoverySaveId 须为不同的有效 saveId");
  }
  return {
    mountId,
    chapterId,
    saveId,
    editSeq,
    expectedFileHash,
    target: validateRequestSnapshot(raw.target, "target"),
    base: raw.base === undefined ? undefined : validateRequestSnapshot(raw.base, "base"),
    editSessionId,
    expectedCheckoutToken,
    recoverySaveId,
  };
}

function validateRequestSnapshot(raw: unknown, field: "target" | "base"): BookSaveTargetSnapshot {
  if (!isPlainObject(raw) || typeof raw.rawText !== "string" || typeof raw.hasBom !== "boolean") {
    throw new BookSaveError("INVALID_SAVE_REQUEST", `save.${field} 须含 rawText 字符串与 hasBom 布尔值`);
  }
  return { rawText: raw.rawText, hasBom: raw.hasBom };
}

export function validateBookPreserveDraftRequest(raw: unknown): BookPreserveDraftRequest {
  if (!isPlainObject(raw) || !isManagedChapterPath(raw.relPath)) {
    throw new BookSaveError("INVALID_SAVE_REQUEST", "preserveDraft.relPath 须为受管章节相对路径");
  }
  const request = validateBookSaveRequest(raw);
  if (request.editSessionId === undefined) {
    throw new BookSaveError("INVALID_SAVE_REQUEST", "preserveDraft.editSessionId 须为非空字符串");
  }
  return { ...request, editSessionId: request.editSessionId, relPath: raw.relPath };
}

export function validateBookCreateChapterRequest(raw: unknown): BookCreateChapterRequest {
  if (!isPlainObject(raw)) {
    throw new BookSaveError("INVALID_SAVE_REQUEST", "createChapter 参数必须为对象");
  }
  const mountId = raw.mountId;
  if (!isValidIdentifier(mountId)) {
    throw new BookSaveError("INVALID_SAVE_REQUEST", "createChapter.mountId 须为非空字符串");
  }
  const saveId = raw.saveId;
  if (!isValidSaveId(saveId)) {
    throw new BookSaveError("INVALID_SAVE_REQUEST", "createChapter.saveId 格式无效");
  }
  const editSeq = raw.editSeq;
  if (typeof editSeq !== "number" || !Number.isSafeInteger(editSeq) || editSeq <= 0) {
    throw new BookSaveError("INVALID_SAVE_REQUEST", "createChapter.editSeq 须为正安全整数");
  }
  const volumeId = raw.volumeId;
  if (typeof volumeId !== "string") {
    throw new BookSaveError("INVALID_SAVE_REQUEST", "createChapter.volumeId 须为字符串");
  }
  if (!isPathSafeSegment(volumeId)) {
    throw new BookSaveError("INVALID_SAVE_REQUEST", "createChapter.volumeId 不能用作书内目录名");
  }
  const title = raw.title;
  if (typeof title !== "string" || title.length > 4096) {
    throw new BookSaveError("INVALID_SAVE_REQUEST", "createChapter.title 须为不超过 4096 字符的字符串");
  }
  const pov = raw.pov === undefined ? undefined : parseBookPovSpec(raw.pov);
  if (pov === null) throw new BookSaveError("INVALID_SAVE_REQUEST", "createChapter.pov 格式无效");
  const worldAsOf = raw.worldAsOf === undefined ? undefined : parseBookPoint(raw.worldAsOf);
  if (worldAsOf === null) throw new BookSaveError("INVALID_SAVE_REQUEST", "createChapter.worldAsOf 格式无效");
  const { styleId } = raw;
  if (styleId !== undefined && !isValidIdentifier(styleId)) {
    throw new BookSaveError("INVALID_SAVE_REQUEST", "createChapter.styleId 须为非空的档案 ID");
  }
  return {
    mountId, saveId, editSeq, volumeId, title,
    ...(pov !== undefined ? { pov } : {}),
    ...(worldAsOf !== undefined ? { worldAsOf } : {}),
    ...(styleId !== undefined ? { styleId } : {}),
  };
}

const SAVE_FACT_FIELDS = new Set(["mountId", "entityId", "expectedFileHash", "fact", "archiveFacts", "newEntity", "sourceFileHash"]);
const NEW_ENTITY_FIELDS = new Set(["name", "kind", "lorebook"]);

export function validateBookSaveFactRequest(raw: unknown): BookSaveFactRequest {
  if (!isPlainObject(raw) || Object.keys(raw).some((key) => !SAVE_FACT_FIELDS.has(key))) {
    throw new BookSaveError("INVALID_SAVE_FACT_REQUEST", "saveFact 只接受单个实体和已确认事实。");
  }
  const { mountId, entityId, expectedFileHash, sourceFileHash, newEntity } = raw;
  if (!isValidIdentifier(mountId) || typeof entityId !== "string" || !isPathSafeSegment(entityId) ||
      shouldIgnoreDiscoveryEntry(`${entityId}.yaml`)) {
    throw new BookSaveError("INVALID_SAVE_FACT_REQUEST", "saveFact 的挂载或实体 ID 无效。");
  }
  const fact = parseBookFact(raw.fact, "fact");
  if (!fact.ok) throw new BookSaveError("INVALID_SAVE_FACT_REQUEST", `${fact.field}：${fact.message}`);
  if (sourceFileHash !== undefined && (fact.value.source === "author" ||
      typeof sourceFileHash !== "string" || !HASH_PATTERN.test(sourceFileHash))) {
    throw new BookSaveError("INVALID_SAVE_FACT_REQUEST", "sourceFileHash 只接受正式源章的整文件 SHA-256。");
  }
  const base = { mountId, entityId, fact: fact.value, ...(sourceFileHash !== undefined ? { sourceFileHash } : {}) };
  if (expectedFileHash === null) {
    if (raw.archiveFacts !== undefined) {
      throw new BookSaveError("INVALID_SAVE_FACT_REQUEST", "新建实体不可同时归档旧事实。");
    }
    if (!isPlainObject(newEntity) || Object.keys(newEntity).some((key) => !NEW_ENTITY_FIELDS.has(key)) ||
        !isValidIdentifier(newEntity.name) || !isValidIdentifier(newEntity.kind)) {
      throw new BookSaveError("INVALID_SAVE_FACT_REQUEST", "新建实体须提供名称和种类。");
    }
    let lorebook;
    if (newEntity.lorebook !== undefined) {
      const parsedLorebook = parseBookLorebookTrigger(newEntity.lorebook, { strictKeys: true });
      if (!parsedLorebook.ok) {
        throw new BookSaveError("INVALID_SAVE_FACT_REQUEST", `${parsedLorebook.field}：${parsedLorebook.message}`);
      }
      lorebook = parsedLorebook.value;
    }
    return {
      ...base,
      expectedFileHash,
      newEntity: {
        name: newEntity.name,
        kind: newEntity.kind,
        ...(lorebook !== undefined ? { lorebook } : {}),
      },
    };
  }
  if (typeof expectedFileHash !== "string" || !HASH_PATTERN.test(expectedFileHash) || newEntity !== undefined) {
    throw new BookSaveError("INVALID_SAVE_FACT_REQUEST", "更新实体须提供原文件 SHA-256，不能同时指定 newEntity。");
  }
  let archiveFacts: BookFact[] | undefined;
  if (raw.archiveFacts !== undefined) {
    if (!Array.isArray(raw.archiveFacts) || raw.archiveFacts.length > 32) {
      throw new BookSaveError("INVALID_SAVE_FACT_REQUEST", "archiveFacts 须为长度不超过 32 的数组。");
    }
    const seenIds = new Set<string>([fact.value.id]);
    archiveFacts = [];
    for (let i = 0; i < raw.archiveFacts.length; i += 1) {
      const parsed = parseBookFact(raw.archiveFacts[i], `archiveFacts[${i}]`);
      if (!parsed.ok) {
        throw new BookSaveError("INVALID_SAVE_FACT_REQUEST", `${parsed.field}：${parsed.message}`);
      }
      if (seenIds.has(parsed.value.id)) {
        throw new BookSaveError("INVALID_SAVE_FACT_REQUEST", "archiveFacts 中存在重复或与当前事实冲突的 ID。");
      }
      seenIds.add(parsed.value.id);
      archiveFacts.push(parsed.value);
    }
  }
  return { ...base, expectedFileHash, ...(archiveFacts !== undefined && archiveFacts.length > 0 ? { archiveFacts } : {}) };
}

export function validateRecoverParams(raw: unknown): { readonly saveId: string } {
  if (!isPlainObject(raw)) {
    throw new BookSaveError("INVALID_SAVE_REQUEST", "recover 参数必须为对象");
  }
  const saveId = raw.saveId;
  if (!isValidSaveId(saveId)) {
    throw new BookSaveError("INVALID_SAVE_REQUEST", "recover.saveId 格式无效");
  }
  return { saveId };
}

/**
 * 校验并把目标快照编码为待发布字节。BOM 只由 hasBom 表示，避免重复写入。
 */
export function encodeTargetSnapshot(target: BookSaveTargetSnapshot): Buffer {
  if (target.rawText.startsWith("﻿")) {
    throw new BookSaveError(
      "INVALID_SAVE_REQUEST",
      "目标快照不得以 BOM 字符开头；BOM 仅由 hasBom 表示",
    );
  }
  const text = target.hasBom ? `﻿${target.rawText}` : target.rawText;
  const bytes = Buffer.from(text, "utf8");
  if (bytes.toString("utf8") !== text) {
    throw new BookSaveError("INVALID_SAVE_REQUEST", "目标快照包含无法编码为 UTF-8 的字符");
  }
  return bytes;
}

function blankTitleDraftOrder(
  request: BookPreserveDraftRequest,
  parsed: ReturnType<typeof parseChapterMarkdown>,
): number {
  if (!parsed.valid && parsed.extractedId === request.chapterId && parsed.extractedTitle === null) {
    const split = splitFrontmatter(request.target.rawText);
    if (split.ok) {
      const yaml = parseStrictYamlMap(split.yamlSlice, 1);
      if (yaml.ok && (yaml.value.title === null ||
          (typeof yaml.value.title === "string" && yaml.value.title.trim().length === 0))) {
        // 只替换用于校验的标题，再复用正常章头规则；原字节经原快照保存。
        const frontmatter = YAML.stringify({ ...yaml.value, title: "草稿" }, { lineWidth: 0 });
        const checked = parseChapterMarkdown(Buffer.from(`---\n${frontmatter}---\n`));
        if (checked.valid) return checked.order;
      }
    }
  }
  throw new BookSaveError("INVALID_SAVE_REQUEST", "草稿须含该章的完整 Markdown，标题可以暂时为空");
}

function timestampNow(): string {
  return new Date().toISOString();
}

function preservedVersionsOf(sessionDir: string): BookPreservedVersions {
  const exists = (name: string): string | null => {
    const filePath = path.join(sessionDir, name);
    return fs.lstatSync(filePath, { throwIfNoEntry: false })?.isFile() ? filePath : null;
  };
  return {
    basePath: exists(BASE_COPY_FILE),
    targetPath: exists(TARGET_COPY_FILE),
    swappedOutPath: exists(SWAPPED_OUT_FILE),
    externalPath: exists(EXTERNAL_FILE),
  };
}

function messageWithWarnings(message: string, warnings: ReadonlyArray<string | null>): string {
  const present = warnings.filter((w): w is string => w !== null && w.length > 0);
  return present.length === 0 ? message : `${message}（${present.join("；")}）`;
}

function tryRemoveStage(stagePath: string | null): string | null {
  if (stagePath === null) return null;
  try {
    fs.rmSync(stagePath, { force: true });
    return null;
  } catch (err) {
    return `暂存件清理失败：${errnoLabel(err)}`;
  }
}

function buildNewChapterBytes(chapterId: string, order: number, title: string, request: BookCreateChapterRequest): Buffer {
  const { pov, worldAsOf, styleId } = request;
  const yamlText = YAML.stringify({ id: chapterId, order, title, pov, worldAsOf, styleId }, { lineWidth: 0 }).replace(
    /\r\n?/g,
    "\n",
  );
  const terminated = yamlText.endsWith("\n") ? yamlText : `${yamlText}\n`;
  return Buffer.from(`---\n${terminated}---\n`, "utf8");
}

function readableFileBase(title: string, fallback: string): string {
  const cleaned = title
    .replace(/[\u0000-\u001f\u007f/\\:*?"<>|]/g, " ")
    .replace(/^[.\s]+/, "")
    .replace(/\s+/g, " ")
    .trim();
  const base = cleaned.length > 0 ? cleaned : fallback;
  return base.slice(0, 60);
}

export function createBookSaveService(env: BookSaveEnvironment): BookSaveService {
  const bookKey = crypto
    .createHash("sha256")
    .update(`${env.realBookRoot}\u0000${env.bookId}`)
    .digest("hex")
    .slice(0, 32);

  const recoveryRoot = env.recoveryRoot === null ? null : path.resolve(env.recoveryRoot);
  const realRecoveryRoot = recoveryRoot === null ? null : resolveBestEffortRealPath(recoveryRoot);

  function recoveryDirectory(saveId?: string): string {
    if (recoveryRoot === null || realRecoveryRoot === null) {
      throw new BookSaveError("SAVE_UNAVAILABLE", "未配置恢复区");
    }
    if (resolveBestEffortRealPath(recoveryRoot) !== realRecoveryRoot ||
        isInsideRealBookRoot(env.realBookRoot, realRecoveryRoot)) {
      throw new BookSaveError("SAVE_UNAVAILABLE", "恢复区位置已变化或位于书内");
    }
    const segments = ["books", bookKey, "sessions"];
    if (saveId !== undefined) segments.push(saveId);
    let directory = recoveryRoot;
    for (const segment of segments) {
      directory = path.join(directory, segment);
      const stat = fs.lstatSync(directory, { throwIfNoEntry: false });
      if (stat === undefined) return path.join(recoveryRoot, ...segments);
      if (!stat.isDirectory()) corruptRecord("恢复目录包含链接或非目录条目");
    }
    return directory;
  }

  function sessionDirFor(saveId: string): string {
    return recoveryDirectory(saveId);
  }

  function ensureSessionDir(saveId: string): string {
    const sessionDir = sessionDirFor(saveId);
    try {
      fs.mkdirSync(sessionDir, { recursive: true, mode: 0o700 });
      fsyncDirectoryChain(sessionDirFor(saveId), recoveryRoot!);
    } catch (err) {
      if (!isStorageAvailabilityError(err)) throw err;
      throw new BookSaveError("SAVE_UNAVAILABLE", `恢复区不可用（${errnoLabel(err)}）`);
    }
    return sessionDir;
  }

  function isCurrentBook(): boolean {
    if (!verifyMountRootUnchanged(env.entryBookDir, env.realBookRoot)) return false;
    const inspection = inspectBookDirectory(env.entryBookDir);
    return inspection.kind === "v1" && inspection.realBookRoot === env.realBookRoot &&
      inspection.book.id === env.bookId;
  }

  function readJournal(sessionDir: string): SaveJournal | null {
    const raw = readRegularFile(path.join(sessionDir, JOURNAL_FILE));
    if (raw === null) return null;
    const journal = parseJournalValue(raw.toString("utf8"), sessionDir);
    if (journal.saveId !== path.basename(sessionDir) || !isValidSaveId(journal.saveId) ||
        journal.realBookRoot !== env.realBookRoot || journal.bookId !== env.bookId) {
      corruptRecord("记录归属与当前书或保存 ID 不一致");
    }
    if (!path.isAbsolute(journal.officialPath) || path.normalize(journal.officialPath) !== journal.officialPath ||
        !isInsideRealBookRoot(env.realBookRoot, journal.officialPath) ||
        journal.officialPath === env.realBookRoot) {
      corruptRecord("正式路径不属于书根内的文件");
    }
    if (journal.targetCopyPath !== path.join(sessionDir, TARGET_COPY_FILE) ||
        (journal.baseCopyPath !== null && journal.baseCopyPath !== path.join(sessionDir, BASE_COPY_FILE))) {
      corruptRecord("快照路径不属于该保存记录");
    }
    if (journal.operation !== "create" && !isManagedChapterPath(journal.relPath)) {
      corruptRecord("记录未关联受管章节路径");
    }
    if (journal.operation === "update") {
      const stageName = `${STAGE_PREFIX}${journal.saveId}`;
      const stagePath = path.join(path.dirname(journal.officialPath), stageName);
      if (journal.baselineHashHex === null || journal.stageName !== stageName || journal.stagePath !== stagePath) {
        corruptRecord("原稿基线或同目录暂存件与记录不一致");
      }
    } else if (journal.stageName !== null || journal.stagePath !== null) {
      corruptRecord("新章或草稿记录含多余的交换路径");
    }
    if (journal.operation === "draft" && journal.editSessionId === undefined) {
      corruptRecord("草稿记录缺少编辑会话");
    }
    if (journal.expectedCheckoutToken !== undefined && !isValidCheckoutToken(journal.expectedCheckoutToken)) {
      corruptRecord("记录的检出标识无效");
    }
    if (journal.recoverySaveId !== undefined &&
        (!isValidSaveId(journal.recoverySaveId) || journal.recoverySaveId === journal.saveId)) {
      corruptRecord("恢复来源的 saveId 无效");
    }
    return journal;
  }

  function readResultFor(journal: SaveJournal, sessionDir: string): BookSaveResult | BookCreateChapterResult | null {
    const result = readStoredResult(sessionDir);
    if (result === null) return null;
    if (result.saveId !== journal.saveId || result.chapterId !== journal.chapterId || result.editSeq !== journal.editSeq) {
      corruptRecord("结果回执与操作身份不一致");
    }
    if (result.kind === "save_result") {
      if (journal.operation !== "update" || result.editSessionId !== journal.editSessionId ||
          result.targetHashHex !== journal.targetHashHex || result.expectedFileHash !== journal.baselineHashHex ||
          result.officialPath !== journal.officialPath || result.relPath !== journal.relPath ||
          (result.status === "saved" && (result.ack?.fileHashHex !== journal.targetHashHex ||
            result.ack.saveId !== journal.saveId || result.ack.editSeq !== journal.editSeq)) ||
          (result.status !== "saved" && result.ack !== null)) {
        corruptRecord("保存结果与恢复记录不一致");
      }
    } else if (journal.operation !== "create") {
      corruptRecord("新建结果与恢复记录不一致");
    }
    return result;
  }

  function checkoutVerdict(expected: string | null = checkoutTokenOf(env.initialCheckout)): "ok" | CheckoutConflict {
    const current = checkoutTokenOf(readGitCheckoutSnapshot(env.realBookRoot));
    if (expected === null) return "checkout-unconfirmed";
    if (current === expected) return "ok";
    return current === null ? "checkout-unconfirmed" : "checkout-changed";
  }

  function journalCheckout(journal: SaveJournal): string | null {
    if (journal.expectedCheckoutToken !== undefined) return journal.expectedCheckoutToken;
    return checkoutTokenOf({ kind: journal.checkoutKind, token: journal.checkoutToken });
  }

  function makeSaveResult(
    journal: Pick<
      SaveJournal,
      | "saveId"
      | "editSeq"
      | "editSessionId"
      | "chapterId"
      | "volumeId"
      | "order"
      | "relPath"
      | "officialPath"
      | "baselineHashHex"
      | "targetHashHex"
    >,
    sessionDir: string,
    source: "save" | "recovery",
    status: BookSaveStatus,
    reasonCode: BookSaveReasonCode,
    message: string,
    extras: {
      readonly currentOfficialHashHex: string | null;
      readonly actualSwappedOutHashHex: string | null;
    },
  ): BookSaveResult {
    const ack =
      status === "saved"
        ? {
            saveId: journal.saveId,
            editSeq: journal.editSeq,
            fileHashHex: journal.targetHashHex,
          }
        : null;
    return {
      kind: "save_result",
      source,
      status,
      reasonCode,
      message,
      saveId: journal.saveId,
      editSeq: journal.editSeq,
      mountId: env.mountId,
      chapterId: journal.chapterId,
      ...(journal.editSessionId !== undefined ? { editSessionId: journal.editSessionId } : {}),
      volumeId: journal.volumeId,
      order: journal.order,
      relPath: journal.relPath,
      officialPath: journal.officialPath,
      expectedFileHash: journal.baselineHashHex,
      targetHashHex: journal.targetHashHex,
      currentOfficialHashHex: extras.currentOfficialHashHex,
      actualSwappedOutHashHex: extras.actualSwappedOutHashHex,
      ack,
      preservedVersions: preservedVersionsOf(sessionDir),
      recordedAt: timestampNow(),
    };
  }

  function makeCreateResult(
    journal: Pick<
      SaveJournal,
      "saveId" | "editSeq" | "volumeId" | "chapterId" | "order" | "title" | "relPath"
    >,
    sessionDir: string,
    status: BookCreateChapterResult["status"],
    reasonCode: BookSaveReasonCode,
    message: string,
    fileHashHex: string | null,
    overrides?: { readonly relPath?: string; readonly order?: number | null },
  ): BookCreateChapterResult {
    return {
      kind: "create_result",
      status,
      reasonCode,
      message,
      saveId: journal.saveId,
      editSeq: journal.editSeq,
      mountId: env.mountId,
      volumeId: journal.volumeId,
      chapterId: journal.chapterId,
      order: overrides?.order ?? journal.order,
      title: journal.title ?? "",
      relPath: overrides?.relPath ?? journal.relPath,
      fileHashHex,
      preservedTargetPath: preservedVersionsOf(sessionDir).targetPath,
      recordedAt: timestampNow(),
    };
  }

  /**
   * 保存结果必须耐久落盘后才允许点亮“已保存”；结果记录写不进去时降为 Indeterminate。
   */
  function persistSaveResult(sessionDir: string, result: BookSaveResult): BookSaveResult {
    try {
      writeSaveResultFile(sessionDir, result);
      return result;
    } catch (err) {
      if (!isStorageAvailabilityError(err)) throw err;
      const label = errnoLabel(err);
      if (result.status === "saved") {
        return {
          ...result,
          status: "indeterminate",
          reasonCode: "evidence-missing",
          message: `${result.message}；但结果回执无法写入恢复区（${label}），不能确认保存已耐久完成`,
          ack: null,
        };
      }
      return { ...result, message: `${result.message}（结果回执写入失败：${label}）` };
    }
  }

  function persistCreateResult(
    sessionDir: string,
    result: BookCreateChapterResult,
  ): BookCreateChapterResult {
    try {
      writeCreateResultFile(sessionDir, result);
      return result;
    } catch (err) {
      if (!isStorageAvailabilityError(err)) throw err;
      const label = errnoLabel(err);
      if (result.status === "saved") {
        return {
          ...result,
          status: "indeterminate",
          reasonCode: "evidence-missing",
          message: `${result.message}；但结果回执无法写入恢复区（${label}），不能确认新建已耐久完成`,
        };
      }
      return { ...result, message: `${result.message}（结果回执写入失败：${label}）` };
    }
  }

  function findChapterSummary(chapterId: string): BookChapterSummary {
    const listing = env.list(chapterId);
    const paused = listing.pausedChapterIds.find((group) => group.id === chapterId);
    if (paused) {
      throw new BookSaveError(
        "DUPLICATE_CHAPTER_ID",
        `章 ID "${chapterId}" 存在多份冲突原件（${paused.paths.join("、")}），已暂停保存`,
      );
    }
    const chapter = listing.chapters.find((entry) => entry.id === chapterId);
    if (!chapter) {
      throw new BookSaveError(
        "UNKNOWN_CHAPTER_ID",
        `当前书库未找到唯一有效章 ID "${chapterId}"`,
      );
    }
    return chapter;
  }

  function inspectOfficialForUpdate(chapter: BookChapterSummary): OfficialSnapshot {
    const boundary = inspectRelativeEntryBoundary(env.realBookRoot, chapter.relPath);
    if (boundary.status === "outside_symlink") {
      throw new BookSaveError("OUTSIDE_BOOK_BOUNDARY", `章节路径已成为越界链接：${chapter.relPath}`);
    }
    if (boundary.status === "inside_file") {
      const directory = path.dirname(boundary.resolvedPath);
      const parentIdentity = directoryIdentity(directory);
      if (parentIdentity !== null) {
        const official = readRegularSnapshot(boundary.resolvedPath);
        if (official !== null && directoryIdentity(directory) === parentIdentity) {
          const parsed = parseChapterMarkdown(official.bytes);
          if (parsed.valid && parsed.id === chapter.id) {
            return { ...official, officialPath: boundary.resolvedPath, parentIdentity };
          }
        }
      }
    }
    throw new BookSaveError("DOCUMENT_CHANGED_ON_DISK", `章节文件的身份或路径已经变化：${chapter.relPath}`);
  }

  function observeUpdate(journal: SaveJournal, includeStage = true): UpdateObservation {
    const unavailable = { directory: null, official: null, stage: null };
    if (!isCurrentBook()) return unavailable;
    const directory = path.dirname(journal.officialPath);
    const identity = directoryIdentity(directory);
    if (identity === null || (journal.parentIdentity !== undefined && identity !== journal.parentIdentity)) {
      return unavailable;
    }
    const boundary = inspectRelativeEntryBoundary(env.realBookRoot, journal.relPath);
    const official = boundary.status === "inside_file" && boundary.resolvedPath === journal.officialPath
      ? readRegularSnapshot(journal.officialPath)
      : null;
    const stage = includeStage ? readRegularSnapshot(journal.stagePath!) : null;
    return directoryIdentity(directory) === identity ? { directory, official, stage } : unavailable;
  }

  function updateResult(
    journal: SaveJournal,
    sessionDir: string,
    source: BookSaveResult["source"],
    status: BookSaveStatus,
    reason: BookSaveReasonCode,
    message: string,
    official: FileSnapshot | null,
    swappedOutHash: string | null = null,
  ): BookSaveResult {
    let warning: string | null = null;
    if (official !== null && (status === "conflict" || status === "indeterminate") &&
        official.fileHashHex !== journal.targetHashHex) {
      try {
        const externalPath = path.join(sessionDir, EXTERNAL_FILE);
        const prior = readRegularFile(externalPath);
        if (prior !== null && !prior.equals(official.bytes)) {
          preserveImmutableFile(path.join(sessionDir, `external-${sha256Hex(prior)}.md`), prior);
        }
        if (prior === null || !prior.equals(official.bytes)) writeReplaceDurable(externalPath, official.bytes);
      } catch (err) {
        if (!isStorageAvailabilityError(err)) throw err;
        warning = `外部版本保全失败：${errnoLabel(err)}`;
      }
    }
    return persistSaveResult(sessionDir, makeSaveResult(
      journal, sessionDir, source, status, reason, messageWithWarnings(message, [warning]),
      { currentOfficialHashHex: official?.fileHashHex ?? null, actualSwappedOutHashHex: swappedOutHash },
    ));
  }

  function readBoundSwapMarker(journal: SaveJournal, sessionDir: string): SwapVerifiedMarker | null {
    const marker = readSwapVerifiedMarker(sessionDir);
    if (marker !== null && (journal.operation !== "update" || marker.saveId !== journal.saveId)) {
      corruptRecord("原子交换证据与保存记录不一致");
    }
    return marker;
  }

  function stageIsUnswapped(journal: SaveJournal, observation: UpdateObservation): boolean {
    const { directory, stage } = observation;
    if (directory === null) return false;
    if (journal.stageIdentity !== undefined) {
      return stage?.identity === journal.stageIdentity && stage.fileHashHex === journal.targetHashHex;
    }
    return stage === null || stage.fileHashHex === journal.targetHashHex;
  }

  function updateBlockReason(
    journal: SaveJournal,
    official: FileSnapshot | null,
    acceptableHash: string | null,
  ): CheckoutConflict | "path-changed" | "baseline-mismatch" | null {
    if (official === null) return "path-changed";
    const checkout = checkoutVerdict(journalCheckout(journal));
    if (checkout !== "ok") return checkout;
    return official.fileHashHex === acceptableHash ? null : "baseline-mismatch";
  }

  function updateBlockMessage(reason: CheckoutConflict | "path-changed" | "baseline-mismatch"): string {
    switch (reason) {
      case "path-changed": return "找不到原保存路径上的章节，路径可能已变化";
      case "checkout-unconfirmed": return "无法确认原保存的 Git 检出上下文";
      case "checkout-changed": return "Git 检出上下文已变化";
      case "baseline-mismatch": return "正式路径已出现不同的章节版本";
    }
  }

  function reconcileUpdate(
    journal: SaveJournal,
    sessionDir: string,
    source: BookSaveResult["source"],
    observation: UpdateObservation,
    helperDetail?: string,
  ): BookSaveResult {
    const { directory, stage } = observation;
    let { official } = observation;
    const marker = readBoundSwapMarker(journal, sessionDir);
    const stageWasSwapped = stage !== null && (journal.stageIdentity !== undefined
      ? stage.identity !== journal.stageIdentity
      : journal.parentIdentity === undefined && official?.fileHashHex === journal.targetHashHex &&
        stage.fileHashHex !== journal.targetHashHex);
    let swappedOutHash = marker?.actualSwappedOutHashHex ?? null;
    let cleanupWarning: string | null = null;
    if (directory !== null && stageWasSwapped &&
        (swappedOutHash === null || swappedOutHash === stage.fileHashHex)) {
      try {
        // 即使正式路径已是 H2，暂存名转移到另一 inode 仍能找回实际换出的原件。
        fsyncDirectory(directory);
        const copyPath = path.join(sessionDir, SWAPPED_OUT_FILE);
        preserveImmutableFile(copyPath, stage.bytes);
        if (readRegularSnapshot(copyPath)?.fileHashHex !== stage.fileHashHex) {
          corruptRecord("耐久副本与实际换出件不一致");
        }
        if (marker === null) {
          const verified: SwapVerifiedMarker = {
            schema: 1,
            saveId: journal.saveId,
            actualSwappedOutHashHex: stage.fileHashHex,
            officialHashAtVerification: official?.fileHashHex ?? null,
            verifiedAt: timestampNow(),
          };
          writeReplaceDurable(path.join(sessionDir, SWAP_VERIFIED_FILE), Buffer.from(JSON.stringify(verified)), true);
        }
        swappedOutHash = stage.fileHashHex;
        const afterPreservation = observeUpdate(journal);
        official = afterPreservation.official;
        const currentStage = afterPreservation.stage;
        if (currentStage?.identity === stage.identity && currentStage.fileHashHex === stage.fileHashHex) {
          cleanupWarning = tryRemoveStage(journal.stagePath);
        }
      } catch (err) {
        if (!isStorageAvailabilityError(err)) throw err;
        return updateResult(journal, sessionDir, source, "indeterminate", "evidence-missing",
          `实际换出版本或目录同步未能保全（${errnoLabel(err)}）`, official, stage.fileHashHex);
      }
    }

    if (swappedOutHash !== null) {
      const verified = readRegularSnapshot(path.join(sessionDir, SWAPPED_OUT_FILE));
      if (verified?.fileHashHex !== swappedOutHash) {
        return updateResult(journal, sessionDir, source, "indeterminate", "evidence-missing",
          "实际换出件副本已缺失或无法通过字节校验", official, swappedOutHash);
      }
      if (swappedOutHash !== journal.baselineHashHex) {
        return updateResult(journal, sessionDir, source, "conflict", "swapped-external",
          messageWithWarnings("已保全实际换出的外部稿和本机目标稿，请核对正式路径的现版", [cleanupWarning]),
          official, swappedOutHash);
      }
      const blocked = updateBlockReason(journal, official, journal.targetHashHex);
      if (blocked !== null) {
        return updateResult(journal, sessionDir, source, "conflict", blocked,
          messageWithWarnings(`${updateBlockMessage(blocked)}，已保全该次实际换出的基版`, [cleanupWarning]),
          official, swappedOutHash);
      }
      return updateResult(journal, sessionDir, source, "saved", helperDetail === undefined ? "already-saved" : "saved",
        messageWithWarnings("正式路径的目标版本及实际换出的基版均已核对", [cleanupWarning]), official, swappedOutHash);
    }

    if (stageIsUnswapped(journal, observation)) {
      const blocked = updateBlockReason(journal, official, journal.baselineHashHex);
      if (blocked === null && journal.targetHashHex === journal.baselineHashHex) {
        return updateResult(journal, sessionDir, source, "saved", "already-saved",
          "目标与基版一致，已核对正式路径", official);
      }
      if (blocked === null) {
        return helperDetail === undefined
          ? updateResult(journal, sessionDir, source, "failed", "pre-swap-terminated", "正式路径仍是基版，目标稿留在恢复区", official)
          : updateResult(journal, sessionDir, source, "failed", "swap-failed", `该次交换未发生（${helperDetail}）`, official);
      }
      if (journal.parentIdentity !== undefined || stage !== null) {
        return updateResult(journal, sessionDir, source, "conflict", blocked, updateBlockMessage(blocked), official);
      }
    }
    if (directory === null) {
      return updateResult(journal, sessionDir, source, "conflict", "path-changed", "保存记录绑定的章节目录已变化", official);
    }
    return updateResult(journal, sessionDir, source, "indeterminate", "evidence-missing",
      "缺少可核对的实际换出版本，保存结果待核对", official);
  }

  function publishUpdate(journal: SaveJournal, sessionDir: string, targetBytes: Buffer): BookSaveResult {
    const observation = observeUpdate(journal);
    const blocked = updateBlockReason(journal, observation.official, journal.baselineHashHex);
    if (blocked !== null) {
      return updateResult(journal, sessionDir, "save", "conflict", blocked, updateBlockMessage(blocked), observation.official);
    }
    if (journal.targetHashHex === journal.baselineHashHex) {
      return updateResult(journal, sessionDir, "save", "saved", "no-change", "目标快照与磁盘基线一致，无需发布", observation.official);
    }
    const helperPath = env.swapHelperPath;
    const helperProblem = swapHelperProblem(helperPath);
    if (helperProblem !== null || helperPath === null) {
      return updateResult(journal, sessionDir, "save", "failed", "swap-unavailable",
        `原子交换能力不可用：${helperProblem}`, observation.official);
    }
    const stagePath = journal.stagePath!;
    let staged = observation.stage;
    try {
      if (staged === null && journal.stageIdentity === undefined) {
        writeNewFileDurable(stagePath, targetBytes, observation.official!.mode);
        staged = observeUpdate(journal).stage;
      }
      if (staged === null || staged.fileHashHex !== journal.targetHashHex ||
          (journal.stageIdentity !== undefined && journal.stageIdentity !== staged.identity)) {
        return updateResult(journal, sessionDir, "save", "indeterminate", "evidence-missing",
          "无法核对同目录暂存件的身份与目标字节", observation.official);
      }
      journal = { ...journal, stageIdentity: staged.identity };
      writeJournal(sessionDir, journal);
    } catch (err) {
      if (isErrno(err, "EEXIST")) {
        return updateResult(journal, sessionDir, "save", "indeterminate", "evidence-missing",
          "同目录暂存件被占用", observation.official);
      }
      if (!isStorageAvailabilityError(err)) throw err;
      return updateResult(journal, sessionDir, "save", "failed", "write-failed",
        `暂存件或交换记录写入失败（${errnoLabel(err)}）`, observation.official);
    }

    const latest = observeUpdate(journal);
    const latestBlock = updateBlockReason(journal, latest.official, journal.baselineHashHex);
    if (latestBlock !== null) {
      return updateResult(journal, sessionDir, "save", "conflict", latestBlock, updateBlockMessage(latestBlock), latest.official);
    }
    if (!stageIsUnswapped(journal, latest)) {
      return updateResult(journal, sessionDir, "save", "indeterminate", "evidence-missing",
        "同目录暂存件在交换前已发生变化", latest.official);
    }
    const detail = runSwapHelper(helperPath, stagePath, journal.officialPath, journal.parentIdentity!);
    return reconcileUpdate(journal, sessionDir, "save", observeUpdate(journal), detail);
  }

  function plannedChapterAt(
    journal: SaveJournal,
  ):
    | { readonly kind: "absent" }
    | { readonly kind: "file"; readonly bytes: Buffer }
    | { readonly kind: "unavailable"; readonly status: string } {
    const boundary = inspectRelativeEntryBoundary(env.realBookRoot, journal.relPath);
    if (boundary.status === "missing") return { kind: "absent" };
    if (boundary.status === "inside_file") {
      const bytes = readRegularFile(boundary.resolvedPath);
      if (bytes === null) return { kind: "unavailable", status: "not_regular" };
      return { kind: "file", bytes };
    }
    return { kind: "unavailable", status: boundary.status };
  }

  function locateCreatedChapter(
    journal: SaveJournal,
  ): { readonly kind: "found"; readonly chapter: BookChapterSummary; readonly bytes: Buffer } | {
    readonly kind: "diagnostic";
    readonly message: string;
  } | null {
    const listing = env.list();
    const found = listing.chapters.find((chapter) => chapter.id === journal.chapterId);
    if (!found) {
      const paused = listing.pausedChapterIds.find((group) => group.id === journal.chapterId);
      if (paused) {
        return {
          kind: "diagnostic",
          message: `章 ID "${journal.chapterId}" 出现多份冲突原件：${paused.paths.join("、")}`,
        };
      }
      const conflictingDiagnostic = listing.diagnostics.find(
        (entry) => entry.chapterId === journal.chapterId,
      );
      if (conflictingDiagnostic) {
        return {
          kind: "diagnostic",
          message: `章 ID "${journal.chapterId}" 出现在异常原件中：${conflictingDiagnostic.diagnosticPath}`,
        };
      }
      return null;
    }
    const boundary = inspectRelativeEntryBoundary(env.realBookRoot, found.relPath);
    if (boundary.status === "outside_symlink") {
      throw new BookSaveError("OUTSIDE_BOOK_BOUNDARY", "新建章节路径已成为越界符号链接");
    }
    if (boundary.status !== "inside_file") {
      return {
        kind: "diagnostic",
        message: `新建章节文件当前不可用（${boundary.status}）：${found.relPath}`,
      };
    }
    const bytes = readRegularFile(boundary.resolvedPath);
    if (bytes === null) {
      return { kind: "diagnostic", message: `新建章节文件不是常规文件：${found.relPath}` };
    }
    return { kind: "found", chapter: found, bytes };
  }

  function adoptCreatedChapter(
    journal: SaveJournal,
    sessionDir: string,
    chapter: BookChapterSummary,
    bytes: Buffer,
  ): BookCreateChapterResult {
    const parsed = parseChapterMarkdown(bytes);
    const result = makeCreateResult(
      journal,
      sessionDir,
      "saved",
      "saved",
      "新建章节已存在且身份与目标版本一致",
      parsed.valid ? parsed.fileHashHex : sha256Hex(bytes),
      { relPath: chapter.relPath, order: chapter.order },
    );
    return persistCreateResult(sessionDir, result);
  }

  function writeCreatedChapter(
    journal: SaveJournal,
    sessionDir: string,
    targetBytes: Buffer,
  ): BookCreateChapterResult {
    const volumeDirBoundary = inspectRelativeEntryBoundary(
      env.realBookRoot,
      `manuscript/${journal.volumeId}`,
    );
    if (volumeDirBoundary.status === "outside_symlink") {
      throw new BookSaveError("OUTSIDE_BOOK_BOUNDARY", "卷目录已成为越界符号链接");
    }
    if (volumeDirBoundary.status !== "inside_directory") {
      return persistCreateResult(
        sessionDir,
        makeCreateResult(
          journal,
          sessionDir,
          "failed",
          "path-changed",
          `卷目录已不存在或不是目录（${volumeDirBoundary.status}），未写入新章`,
          null,
        ),
      );
    }
    const targetPath = path.join(volumeDirBoundary.resolvedPath, path.basename(journal.relPath));
    const planned = inspectRelativeEntryBoundary(env.realBookRoot, journal.relPath);
    if (planned.status === "outside_symlink") {
      throw new BookSaveError("OUTSIDE_BOOK_BOUNDARY", "新章路径已成为越界符号链接");
    }
    if (planned.status !== "missing") {
      const existing =
        planned.status === "inside_file" ? readRegularFile(planned.resolvedPath) : null;
      if (existing !== null) {
        const parsed = parseChapterMarkdown(existing);
        if (parsed.valid && parsed.id === journal.chapterId) {
          const listing = env.list();
          const chapter = listing.chapters.find((entry) => entry.id === journal.chapterId);
          if (chapter) {
            return adoptCreatedChapter(journal, sessionDir, chapter, existing);
          }
        }
      }
      return persistCreateResult(
        sessionDir,
        makeCreateResult(
          journal,
          sessionDir,
          "indeterminate",
          "create-path-conflict",
          "预定路径已被其他内容占用，未覆盖写入",
          existing === null ? null : sha256Hex(existing),
        ),
      );
    }

    try {
      writeNewFileDurable(targetPath, targetBytes, 0o644);
    } catch (err) {
      if (isErrno(err, "EEXIST")) {
        const existing = readRegularFile(targetPath);
        if (existing !== null) {
          const parsed = parseChapterMarkdown(existing);
          if (parsed.valid && parsed.id === journal.chapterId) {
            const listing = env.list();
            const chapter = listing.chapters.find((entry) => entry.id === journal.chapterId);
            if (chapter) {
              return adoptCreatedChapter(journal, sessionDir, chapter, existing);
            }
          }
        }
        return persistCreateResult(
          sessionDir,
          makeCreateResult(
            journal,
            sessionDir,
            "indeterminate",
            "create-path-conflict",
            "创建时路径已被占用且内容不属于本次新建，未覆盖",
            existing === null ? null : sha256Hex(existing),
          ),
        );
      }
      if (isStorageAvailabilityError(err)) {
        const existing = readRegularFile(targetPath);
        if (existing !== null) {
          return persistCreateResult(
            sessionDir,
            makeCreateResult(
              journal,
              sessionDir,
              "indeterminate",
              "evidence-missing",
              `新章写入未能确认耐久（${errnoLabel(err)}），但路径上已有内容，需人工核对`,
              sha256Hex(existing),
            ),
          );
        }
        return persistCreateResult(
          sessionDir,
          makeCreateResult(
            journal,
            sessionDir,
            "failed",
            "write-failed",
            `新章写入失败，书内未留下新文件：${errnoLabel(err)}`,
            null,
          ),
        );
      }
      throw err;
    }

    const writtenBytes = readRegularFile(targetPath);
    const parsed = writtenBytes === null ? null : parseChapterMarkdown(writtenBytes);
    if (
      writtenBytes === null ||
      parsed === null ||
      !parsed.valid ||
      parsed.id !== journal.chapterId ||
      parsed.fileHashHex !== journal.targetHashHex
    ) {
      return persistCreateResult(
        sessionDir,
        makeCreateResult(
          journal,
          sessionDir,
          "indeterminate",
          "evidence-missing",
          "新章写入后无法读回与目标完全一致的字节，需人工核对",
          writtenBytes === null ? null : sha256Hex(writtenBytes),
        ),
      );
    }

    return persistCreateResult(
      sessionDir,
      makeCreateResult(journal, sessionDir, "saved", "saved", "新章已无覆盖落盘", parsed.fileHashHex),
    );
  }

  function createContextBlock(journal: SaveJournal): CheckoutConflict | "path-changed" | null {
    if (!isCurrentBook()) return "path-changed";
    const checkout = checkoutVerdict(journalCheckout(journal));
    return checkout === "ok" ? null : checkout;
  }

  type CreateReconcileMode = "save" | "recovery";

  function reconcileCreate(
    journal: SaveJournal,
    sessionDir: string,
    mode: CreateReconcileMode,
  ): BookCreateChapterResult {
    if (journal.operation !== "create") {
      throw new BookSaveError("CORRUPT_SAVE_RECORD", "恢复记录操作类型与请求不一致");
    }
    const blocked = createContextBlock(journal);
    if (blocked !== null) {
      return makeCreateResult(journal, sessionDir, "indeterminate", blocked, "书身份或 Git 检出已变化，无法核对或重送该新章", null);
    }
    const located = locateCreatedChapter(journal);
    if (located !== null) {
      if (located.kind === "diagnostic") {
        return persistCreateResult(
          sessionDir,
          makeCreateResult(
            journal,
            sessionDir,
            "indeterminate",
            "create-path-conflict",
            located.message,
            null,
          ),
        );
      }
      return adoptCreatedChapter(journal, sessionDir, located.chapter, located.bytes);
    }

    const targetBytes = readRegularFile(journal.targetCopyPath);
    if (targetBytes === null || sha256Hex(targetBytes) !== journal.targetHashHex) {
      return persistCreateResult(
        sessionDir,
        makeCreateResult(
          journal,
          sessionDir,
          "indeterminate",
          "evidence-missing",
          "恢复区中的新章目标版本缺失或被篡改，无法确认创建结果",
          null,
        ),
      );
    }

    const planned = plannedChapterAt(journal);
    if (planned.kind === "unavailable") {
      return persistCreateResult(
        sessionDir,
        makeCreateResult(
          journal,
          sessionDir,
          "indeterminate",
          "create-path-conflict",
          `预定路径当前不可用于新建（${planned.status}）`,
          null,
        ),
      );
    }
    if (planned.kind === "file") {
      const parsed = parseChapterMarkdown(planned.bytes);
      if (!parsed.valid || parsed.id !== journal.chapterId) {
        return persistCreateResult(
          sessionDir,
          makeCreateResult(
            journal,
            sessionDir,
            "indeterminate",
            "create-path-conflict",
            "预定路径已有其他内容，未覆盖",
            sha256Hex(planned.bytes),
          ),
        );
      }
      const listing = env.list();
      const chapter = listing.chapters.find((entry) => entry.id === journal.chapterId);
      if (chapter) {
        return adoptCreatedChapter(journal, sessionDir, chapter, planned.bytes);
      }
      return persistCreateResult(
        sessionDir,
        makeCreateResult(
          journal,
          sessionDir,
          "indeterminate",
          "create-path-conflict",
          "预定路径存在同章 ID 文件，但目录发现未将其列为健康章节",
          sha256Hex(planned.bytes),
        ),
      );
    }

    if (mode === "recovery") {
      return persistCreateResult(
        sessionDir,
        makeCreateResult(
          journal,
          sessionDir,
          "failed",
          "create-not-applied",
          "恢复检查未发现该章已落盘；恢复流程不会替作者补写新章",
          null,
        ),
      );
    }

    return writeCreatedChapter(journal, sessionDir, targetBytes);
  }

  function factSourceMatches(request: BookSaveFactRequest, listing: BookWorkspaceListing): boolean {
    const { source } = request.fact;
    if (source === "author") return true;
    const chapter = listing.chapters.find((item) => item.id === source.chapter);
    if (chapter === undefined || chapter.hasOrderConflict ||
        listing.entities.some((item) => item.id === source.chapter) ||
        listing.pausedEntityIds.some((item) => item.id === source.chapter)) return false;
    const boundary = inspectRelativeEntryBoundary(env.realBookRoot, chapter.relPath);
    if (boundary.status !== "inside_file") return false;
    const bytes = readRegularFile(boundary.resolvedPath);
    if (bytes === null) return false;
    const parsed = parseChapterMarkdown(bytes);
    return parsed.valid && parsed.id === source.chapter && parsed.order === chapter.order &&
      (request.sourceFileHash === undefined || parsed.fileHashHex === request.sourceFileHash) &&
      resolveBookQuote(parsed.body, source) !== null;
  }

  function styleExampleMatches(example: BookQuoteRef, listing: BookWorkspaceListing): boolean {
    if (PRIVATE_NOTE_LINE.test(example.quote) ||
        (example.prefix !== undefined && PRIVATE_NOTE_LINE.test(example.prefix)) ||
        (example.suffix !== undefined && PRIVATE_NOTE_LINE.test(example.suffix))) {
      return false;
    }
    const chapter = listing.chapters.find((item) => item.id === example.chapter);
    if (chapter === undefined || chapter.hasOrderConflict) return false;
    const boundary = inspectRelativeEntryBoundary(env.realBookRoot, chapter.relPath);
    if (boundary.status !== "inside_file") return false;
    const bytes = readRegularFile(boundary.resolvedPath);
    if (bytes === null) return false;
    const parsed = parseChapterMarkdown(bytes);
    if (!parsed.valid || parsed.id !== example.chapter) return false;
    const resolved = resolveBookQuote(parsed.body, example);
    if (resolved === null) return false;
    // 只展开引文及邻文实际覆盖的行，避免截断的批注漏检，或把末尾换行后的批注算进来。
    let before = resolved.fromU16 - (example.prefix?.length ?? 0);
    let after = resolved.toU16 + (example.suffix?.length ?? 0) - 1;
    while (before >= 0 && !LINE_BREAK.test(parsed.body.charAt(before))) before--;
    while (after < parsed.body.length && !LINE_BREAK.test(parsed.body.charAt(after))) after++;
    return !PRIVATE_NOTE_LINE.test(parsed.body.slice(before + 1, after));
  }

  function validateStyleProfile(raw: unknown): BookSaveStyleRequest["profile"] {
    if (!isPlainObject(raw)) {
      throw new BookSaveError("INVALID_SAVE_STYLE_REQUEST", "文风档案须为对象。");
    }
    const id = typeof raw.id === "string" ? raw.id.trim() : "";
    const name = typeof raw.name === "string" ? raw.name.trim() : "";
    if (!isPathSafeSegment(id) || id.startsWith(".")) {
      throw new BookSaveError("INVALID_SAVE_STYLE_REQUEST", "文风档案 ID 无效。");
    }
    if (name.length === 0 || name.length > 80) {
      throw new BookSaveError("INVALID_SAVE_STYLE_REQUEST", "文风名称须为 1 至 80 字符。");
    }
    const cleanStringList = (value: unknown, field: string, maxItems: number): readonly string[] => {
      if (!Array.isArray(value) || value.length > maxItems || !value.every((v) => typeof v === "string")) {
        throw new BookSaveError("INVALID_SAVE_STYLE_REQUEST", `${field} 须为字符串数组。`);
      }
      return value.map((item) => item.trim()).filter((item) => item.length > 0 && item.length <= 240);
    };
    const directives = cleanStringList(raw.directives, "directives", 24);
    const bannedTerms = cleanStringList(raw.bannedTerms, "bannedTerms", 64);
    if (!Array.isArray(raw.examples) || raw.examples.length > 12) {
      throw new BookSaveError("INVALID_SAVE_STYLE_REQUEST", "examples 须为数组（最多 12 条）。");
    }
    const examples: BookQuoteRef[] = [];
    for (const item of raw.examples) {
      const parsed = parseBookQuoteRef(item);
      if (parsed === null) {
        throw new BookSaveError("INVALID_SAVE_STYLE_REQUEST", "样章引文须包含有效的章 ID 与原句。");
      }
      examples.push(parsed);
    }
    return { id, name, directives, bannedTerms, examples };
  }

  function saveStyle(raw: BookSaveStyleRequest): BookSaveStyleResult {
    if (!isPlainObject(raw) || typeof raw.mountId !== "string") {
      throw new BookSaveError("INVALID_SAVE_STYLE_REQUEST", "saveStyle 请求格式无效。");
    }
    if (raw.mountId !== env.mountId) {
      throw new BookSaveError("INVALID_SAVE_STYLE_REQUEST", "saveStyle.mountId 不匹配当前挂载。");
    }
    const profile = validateStyleProfile(raw.profile);
    if (raw.expectedFileHash !== undefined && raw.expectedFileHash !== null &&
        (typeof raw.expectedFileHash !== "string" || !/^[0-9a-f]{64}$/.test(raw.expectedFileHash))) {
      throw new BookSaveError("INVALID_SAVE_STYLE_REQUEST", "expectedFileHash 格式无效。");
    }

    if (!isCurrentBook()) {
      return {
        kind: "save_style_result",
        mountId: env.mountId,
        status: "conflict",
        message: "书身份已变更，未写入 styles.yaml。",
        fileHashHex: null,
      };
    }
    const initialCheckout = checkoutVerdict();
    if (initialCheckout !== "ok") {
      return {
        kind: "save_style_result",
        mountId: env.mountId,
        status: "conflict",
        message: initialCheckout === "checkout-changed"
          ? "Git 检出上下文已变化，未写入 styles.yaml。"
          : "无法确认 Git 检出上下文，未写入 styles.yaml。",
        fileHashHex: null,
      };
    }

    const listing = env.list();
    for (const example of profile.examples) {
      if (!styleExampleMatches(example, listing)) {
        return {
          kind: "save_style_result",
          mountId: env.mountId,
          status: "conflict",
          message: `样章引文「${example.quote.slice(0, 24)}」未在当前健康章节的非批注正文中命中，请重新提取。`,
          fileHashHex: null,
        };
      }
    }

    const officialPath = path.join(env.realBookRoot, "styles.yaml");
    const boundary = inspectRelativeEntryBoundary(env.realBookRoot, "styles.yaml");
    if (boundary.status === "outside_symlink") {
      throw new BookSaveError("OUTSIDE_BOOK_BOUNDARY", "styles.yaml 指向书根之外，已拒绝写入。");
    }
    if (boundary.status !== "missing" && boundary.status !== "inside_file") {
      return {
        kind: "save_style_result",
        mountId: env.mountId,
        status: "failed",
        message: `styles.yaml 状态异常（${boundary.status}），未覆盖原件。`,
        fileHashHex: null,
      };
    }

    let base: FileSnapshot | null = null;
    let baseHasBom = false;
    let baseLineEnding: "LF" | "CRLF" = "LF";
    let existingDoc: YAML.Document.Parsed | null = null;
    let existingSeq: YAML.YAMLSeq | null = null;
    if (boundary.status === "inside_file") {
      base = readRegularSnapshot(officialPath);
      if (base === null) {
        return {
          kind: "save_style_result",
          mountId: env.mountId,
          status: "conflict",
          message: "styles.yaml 已在磁盘变更，请重新加载后再试。",
          fileHashHex: null,
        };
      }
      if (typeof raw.expectedFileHash !== "string" || raw.expectedFileHash !== base.fileHashHex) {
        return {
          kind: "save_style_result",
          mountId: env.mountId,
          status: "conflict",
          message: "styles.yaml 基线哈希未确认或已改变，未覆盖现有文件。",
          fileHashHex: base.fileHashHex,
        };
      }
      const decoded = decodeUtf8Bytes(base.bytes);
      if (!decoded.ok) {
        return {
          kind: "save_style_result",
          mountId: env.mountId,
          status: "failed",
          message: "styles.yaml 编码异常，未覆盖原件。",
          fileHashHex: base.fileHashHex,
        };
      }
      baseHasBom = decoded.hasBom;
      baseLineEnding = decoded.lineEnding;
      const strictMap = parseStrictYamlMap(decoded.text, 0);
      if (!strictMap.ok || !Array.isArray(strictMap.value.profiles)) {
        return {
          kind: "save_style_result",
          mountId: env.mountId,
          status: "failed",
          message: "现有 styles.yaml 结构异常，请先核对诊断原件。",
          fileHashHex: base.fileHashHex,
        };
      }
      const parsedDoc = YAML.parseDocument(decoded.text, { uniqueKeys: true, keepSourceTokens: true });
      const seqNode = parsedDoc.get("profiles", true);
      if (parsedDoc.errors.length !== 0 || !YAML.isSeq(seqNode)) {
        return {
          kind: "save_style_result",
          mountId: env.mountId,
          status: "failed",
          message: "现有 styles.yaml 无法无损更新，请先核对原件。",
          fileHashHex: base.fileHashHex,
        };
      }
      existingDoc = parsedDoc;
      existingSeq = seqNode;
    } else if (typeof raw.expectedFileHash === "string") {
      return {
        kind: "save_style_result",
        mountId: env.mountId,
        status: "conflict",
        message: "styles.yaml 已被移走，请刷新后重试。",
        fileHashHex: null,
      };
    }

    const nextEntry: Record<string, unknown> = {
      id: profile.id,
      name: profile.name,
      directives: [...profile.directives],
      bannedTerms: [...profile.bannedTerms],
      examples: profile.examples.map((ex) => ({
        chapter: ex.chapter,
        quote: ex.quote,
        ...(ex.prefix !== undefined ? { prefix: ex.prefix } : {}),
        ...(ex.suffix !== undefined ? { suffix: ex.suffix } : {}),
      })),
    };

    let yamlText: string;
    if (existingDoc !== null && existingSeq !== null) {
      const idx = existingSeq.items.findIndex((item) => YAML.isMap(item) && item.get("id") === profile.id);
      const node = existingDoc.createNode(nextEntry);
      if (idx >= 0) {
        const prevItem = existingSeq.items[idx];
        if (YAML.isNode(prevItem) && prevItem.commentBefore !== undefined) {
          node.commentBefore = prevItem.commentBefore;
        }
        existingSeq.items[idx] = node;
      } else {
        existingSeq.items.push(node);
      }
      const normalized = existingDoc.toString({ lineWidth: 0 }).replace(/\r\n?/g, "\n");
      yamlText = baseLineEnding === "CRLF" ? normalized.replace(/\n/g, "\r\n") : normalized;
    } else {
      yamlText = YAML.stringify({ profiles: [nextEntry] }, { lineWidth: 0 });
    }
    const target = encodeTargetSnapshot({ rawText: yamlText, hasBom: baseHasBom });
    if (base !== null && target.equals(base.bytes)) {
      if (!isCurrentBook()) {
        return {
          kind: "save_style_result",
          mountId: env.mountId,
          status: "conflict",
          message: "书身份已变更，未确认 styles.yaml。",
          fileHashHex: null,
        };
      }
      const noChangeCheckout = checkoutVerdict();
      if (noChangeCheckout !== "ok") {
        return {
          kind: "save_style_result",
          mountId: env.mountId,
          status: "conflict",
          message: noChangeCheckout === "checkout-changed"
            ? "Git 检出上下文已变化，未确认 styles.yaml。"
            : "无法确认 Git 检出上下文，未确认 styles.yaml。",
          fileHashHex: null,
        };
      }
      if (readRegularSnapshot(officialPath)?.fileHashHex !== base.fileHashHex) {
        return {
          kind: "save_style_result",
          mountId: env.mountId,
          status: "conflict",
          message: "styles.yaml 基线哈希已改变，请重新核对。",
          fileHashHex: readRegularSnapshot(officialPath)?.fileHashHex ?? null,
        };
      }
      return {
        kind: "save_style_result",
        mountId: env.mountId,
        status: "saved",
        message: "文风档案与当前磁盘原件一致。",
        fileHashHex: base.fileHashHex,
      };
    }
    const targetHash = sha256Hex(target);
    const parent = directoryIdentity(env.realBookRoot);
    if (parent === null) {
      return {
        kind: "save_style_result",
        mountId: env.mountId,
        status: "conflict",
        message: "书目录状态已变更，未写入 styles.yaml。",
        fileHashHex: null,
      };
    }

    const helper = env.swapHelperPath;
    if (base !== null && swapHelperProblem(helper) !== null) {
      return {
        kind: "save_style_result",
        mountId: env.mountId,
        status: "failed",
        message: "原子交换能力不可用，未覆盖现有 styles.yaml。",
        fileHashHex: base.fileHashHex,
      };
    }

    const stagePath = path.join(env.realBookRoot, `${STAGE_PREFIX}style_${crypto.randomBytes(12).toString("hex")}`);
    try {
      writeNewFileDurable(stagePath, target, base === null ? 0o644 : base.mode);
      const stage = readRegularSnapshot(stagePath);
      const discardStage = () => {
        if (stage !== null && directoryIdentity(env.realBookRoot) === parent &&
            readRegularSnapshot(stagePath)?.identity === stage.identity) {
          removeTemporaryFile(stagePath);
        }
      };
      if (stage?.fileHashHex !== targetHash) {
        discardStage();
        return {
          kind: "save_style_result",
          mountId: env.mountId,
          status: "failed",
          message: "styles.yaml 暂存件校验失败。",
          fileHashHex: null,
        };
      }
      if (!isCurrentBook() || directoryIdentity(env.realBookRoot) !== parent) {
        discardStage();
        return {
          kind: "save_style_result",
          mountId: env.mountId,
          status: "conflict",
          message: "书目录状态已变更，未写入 styles.yaml。",
          fileHashHex: null,
        };
      }
      const preSwapCheckout = checkoutVerdict();
      if (preSwapCheckout !== "ok") {
        discardStage();
        return {
          kind: "save_style_result",
          mountId: env.mountId,
          status: "conflict",
          message: preSwapCheckout === "checkout-changed"
            ? "写入前 Git 检出上下文已变化，未写入 styles.yaml。"
            : "写入前无法确认 Git 检出上下文，未写入 styles.yaml。",
          fileHashHex: null,
        };
      }
      if (base === null) {
        try {
          fs.linkSync(stagePath, officialPath);
        } finally {
          discardStage();
        }
      } else {
        if (readRegularSnapshot(officialPath)?.fileHashHex !== base.fileHashHex) {
          discardStage();
          return {
            kind: "save_style_result",
            mountId: env.mountId,
            status: "conflict",
            message: "styles.yaml 在保存期间被外部修改，已中止覆盖。",
            fileHashHex: readRegularSnapshot(officialPath)?.fileHashHex ?? null,
          };
        }
        const detail = runSwapHelper(helper!, stagePath, officialPath, parent);
        if (directoryIdentity(env.realBookRoot) !== parent) {
          return {
            kind: "save_style_result",
            mountId: env.mountId,
            status: "indeterminate",
            message: "交换目录已改变，styles.yaml 结果待核对。",
            fileHashHex: null,
          };
        }
        const swapped = readRegularSnapshot(stagePath);
        if (swapped === null) {
          return {
            kind: "save_style_result",
            mountId: env.mountId,
            status: "indeterminate",
            message: "缺少可核对的 styles.yaml 换出原件。",
            fileHashHex: null,
          };
        }
        if (swapped.identity === stage.identity) {
          discardStage();
          return {
            kind: "save_style_result",
            mountId: env.mountId,
            status: "failed",
            message: `未发生 styles.yaml 交换（${detail}）。`,
            fileHashHex: readRegularSnapshot(officialPath)?.fileHashHex ?? null,
          };
        }
        if (swapped.fileHashHex !== base.fileHashHex) {
          // 交换瞬间被外部并发改写：有恢复区则先保全至恢复区再清理书根暂存件，避免书目录残留隐藏文件。
          if (recoveryRoot !== null) {
            try {
              const session = ensureSessionDir(`style_${crypto.randomBytes(12).toString("hex")}`);
              const copy = path.join(session, "swapped-out.yaml");
              preserveImmutableFile(copy, swapped.bytes);
              preserveImmutableFile(path.join(session, "base.yaml"), base.bytes);
              preserveImmutableFile(path.join(session, "target.yaml"), target);
              if (readRegularSnapshot(copy)?.fileHashHex === swapped.fileHashHex) {
                const stillStaged = directoryIdentity(env.realBookRoot) === parent ? readRegularSnapshot(stagePath) : null;
                if (stillStaged?.identity === swapped.identity && stillStaged.fileHashHex === swapped.fileHashHex) {
                  removeTemporaryFile(stagePath);
                }
              }
            } catch (err) {
              if (!isStorageAvailabilityError(err) && !(err instanceof BookSaveError)) throw err;
              // 恢复区不可写时保留暂存换出件，不丢失外部稿
            }
          }
          return {
            kind: "save_style_result",
            mountId: env.mountId,
            status: "conflict",
            message: "styles.yaml 在交换瞬间被外部修改，已保留换出原件。",
            fileHashHex: readRegularSnapshot(officialPath)?.fileHashHex ?? null,
          };
        }
        removeTemporaryFile(stagePath);
      }
      fsyncDirectory(env.realBookRoot);
      if (!isCurrentBook() || directoryIdentity(env.realBookRoot) !== parent ||
          readRegularSnapshot(officialPath)?.fileHashHex !== targetHash) {
        return {
          kind: "save_style_result",
          mountId: env.mountId,
          status: "indeterminate",
          message: "styles.yaml 写入后内容或目录变化，结果待核对。",
          fileHashHex: null,
        };
      }
      const finalCheckout = checkoutVerdict();
      if (finalCheckout !== "ok") {
        return {
          kind: "save_style_result",
          mountId: env.mountId,
          status: "conflict",
          message: finalCheckout === "checkout-changed"
            ? "写入后 Git 检出上下文已变化，请核对 styles.yaml。"
            : "写入后无法确认 Git 检出上下文，请核对 styles.yaml。",
          fileHashHex: targetHash,
        };
      }
      return {
        kind: "save_style_result",
        mountId: env.mountId,
        status: "saved",
        message: "已保存本书个人文风档案。",
        fileHashHex: targetHash,
      };
    } catch (err) {
      if (isErrno(err, "EEXIST")) {
        return {
          kind: "save_style_result",
          mountId: env.mountId,
          status: "conflict",
          message: "styles.yaml 已被其他进程创建，未覆盖。",
          fileHashHex: null,
        };
      }
      if (!isStorageAvailabilityError(err)) throw err;
      return {
        kind: "save_style_result",
        mountId: env.mountId,
        status: "failed",
        message: `未能写入 styles.yaml（${errnoLabel(err)}）。`,
        fileHashHex: null,
      };
    }
  }

  function saveFact(raw: BookSaveFactRequest): BookSaveFactResult {
    const request = validateBookSaveFactRequest(raw);
    if (request.mountId !== env.mountId) {
      throw new BookSaveError("INVALID_SAVE_FACT_REQUEST", "saveFact.mountId 不匹配当前挂载。");
    }
    recoveryDirectory();
    const { entityId, fact, expectedFileHash, newEntity } = request;
    const relPath = `codex/${entityId}.yaml`;
    const directory = path.join(env.realBookRoot, "codex");
    const officialPath = path.join(env.realBookRoot, relPath);
    const result = (
      status: BookSaveStatus, reasonCode: BookSaveFactResult["reasonCode"], message: string,
      fileHashHex: string | null = null, preservedExternalPath: string | null = null,
    ): BookSaveFactResult => ({
      kind: "save_fact_result", mountId: env.mountId, entityId, relPath, status, reasonCode, message,
      fileHashHex, preservedExternalPath,
    });
    const sourceChanged = () => result("conflict", "source-changed", "正式原句、来源版本或章节顺序已变化，请重新圈选。");
    const entityConflict = () => result("conflict", "entity-conflict", "实体身份或文件路径已变化或不唯一，请核对原件。");
    const baselineMismatch = () => result("conflict", "baseline-mismatch", "实体文件基线已改变，请重新核对。");
    const listing = env.list();
    const checkout = checkoutVerdict();
    if (checkout !== "ok") return result("conflict", checkout, "检出上下文已变化或无法确认。");
    if (listing.pausedEntityIds.some((group) => group.id === entityId) ||
        listing.chapters.some((item) => item.id === entityId) ||
        listing.diagnostics.some((diag) => diag.chapterId === entityId)) return entityConflict();
    const codex = inspectRelativeEntryBoundary(env.realBookRoot, "codex");
    const boundary = inspectRelativeEntryBoundary(env.realBookRoot, relPath);
    if (codex.status === "outside_symlink" || boundary.status === "outside_symlink") {
      throw new BookSaveError("OUTSIDE_BOOK_BOUNDARY", "实体文件或所在目录已成为越界链接。");
    }
    if (codex.status !== "missing" && (codex.status !== "inside_directory" || codex.resolvedPath !== directory)) {
      return entityConflict();
    }
    if (!factSourceMatches(request, listing)) return sourceChanged();

    let base: FileSnapshot | null = null;
    let target: Buffer;
    if (newEntity !== undefined) {
      if (boundary.status !== "missing" || listing.entities.some((item) => item.id === entityId)) return baselineMismatch();
      const yaml = YAML.stringify(
        {
          id: entityId,
          kind: newEntity.kind,
          name: newEntity.name,
          ...(newEntity.lorebook !== undefined ? { lorebook: newEntity.lorebook } : {}),
          facts: [fact],
        },
        { lineWidth: 0 },
      );
      target = encodeTargetSnapshot({ rawText: yaml, hasBom: false });
    } else {
      if (boundary.status !== "inside_file" || boundary.resolvedPath !== officialPath ||
          !listing.entities.some((item) => item.id === entityId && item.relPath === relPath)) return entityConflict();
      base = readRegularSnapshot(officialPath);
      if (base === null || base.fileHashHex !== expectedFileHash) return baselineMismatch();
      const decoded = decodeUtf8Bytes(base.bytes);
      if (!decoded.ok) return entityConflict();
      let currentText = decoded.text;
      for (const archiveFact of request.archiveFacts ?? []) {
        const archivePatch = patchEntityFact({ ...decoded, text: currentText }, entityId, archiveFact);
        if (!archivePatch.ok) {
          if (archivePatch.reason === "entity-conflict") return entityConflict();
          return result("failed", archivePatch.reason, "无法无损局部修改此处 YAML，未覆盖原件。");
        }
        currentText = archivePatch.rawText;
      }
      const patch = patchEntityFact({ ...decoded, text: currentText }, entityId, fact);
      if (!patch.ok) {
        if (patch.reason === "entity-conflict") return entityConflict();
        return result("failed", patch.reason, "无法无损局部修改此处 YAML，未覆盖原件。");
      }
      target = encodeTargetSnapshot({ rawText: patch.rawText, hasBom: decoded.hasBom });
      if (target.equals(base.bytes)) {
        if (!factSourceMatches(request, listing)) return sourceChanged();
        if (readRegularSnapshot(officialPath)?.fileHashHex !== expectedFileHash) return baselineMismatch();
        return result("saved", "saved", "事实与已核对的原件一致。", base.fileHashHex);
      }
    }

    const helper = env.swapHelperPath;
    if (base !== null && swapHelperProblem(helper) !== null) {
      return result("failed", "swap-unavailable", "原子交换能力不可用，未覆盖实体文件。");
    }
    const operation = `fact_${crypto.randomBytes(16).toString("hex")}`;
    const stagePath = path.join(directory, `${STAGE_PREFIX}${operation}`);
    const targetHash = sha256Hex(target);
    let published = false;
    let externalPath: string | null = null;
    try {
      if (codex.status === "missing") {
        fs.mkdirSync(directory, { mode: 0o755 });
        fsyncDirectory(env.realBookRoot);
      }
      const parent = directoryIdentity(directory);
      if (parent === null) return entityConflict();
      writeNewFileDurable(stagePath, target, base === null ? 0o644 : base.mode);
      if (directoryIdentity(directory) !== parent) return entityConflict();
      const stage = readRegularSnapshot(stagePath);
      if (stage?.fileHashHex !== targetHash) return result("failed", "write-failed", "实体暂存件校验失败。");
      const discardStage = () => {
        if (directoryIdentity(directory) === parent && readRegularSnapshot(stagePath)?.identity === stage.identity) {
          removeTemporaryFile(stagePath);
        }
      };
      if (!isCurrentBook() || directoryIdentity(directory) !== parent) {
        discardStage();
        return entityConflict();
      }
      const latestCheckout = checkoutVerdict();
      if (latestCheckout !== "ok") {
        discardStage();
        return result("conflict", latestCheckout, "写入前检出上下文已变化或无法确认。");
      }
      if (!factSourceMatches(request, listing)) {
        discardStage();
        return sourceChanged();
      }
      if (base === null) {
        // 同目录硬链接独占发布，路径被外部写者抢占时绝不覆盖。
        try {
          fs.linkSync(stagePath, officialPath);
          published = true;
        } finally {
          discardStage();
        }
      } else {
        if (readRegularSnapshot(officialPath)?.fileHashHex !== expectedFileHash) {
          discardStage();
          return baselineMismatch();
        }
        const detail = runSwapHelper(helper!, stagePath, officialPath, parent);
        published = true;
        if (directoryIdentity(directory) !== parent) return result("indeterminate", "evidence-missing", "交换目录已改变。");
        const swapped = readRegularSnapshot(stagePath);
        if (swapped === null) return result("indeterminate", "evidence-missing", "缺少可核对的实体换出原件。");
        if (swapped.identity === stage.identity) {
          discardStage();
          if (readRegularSnapshot(officialPath)?.fileHashHex !== expectedFileHash) return baselineMismatch();
          return result("failed", "write-failed", `未发生实体交换（${detail}）。`);
        }
        // 基线复核和交换之间仍可能换入 Hx。先保全实际换出件，再回收暂存名。
        if (swapped.fileHashHex !== expectedFileHash) externalPath = stagePath;
        fsyncDirectory(directory);
        if (externalPath !== null) {
          const session = ensureSessionDir(operation);
          const copy = path.join(session, "swapped-out.yaml");
          preserveImmutableFile(copy, swapped.bytes);
          preserveImmutableFile(path.join(session, "base.yaml"), base.bytes);
          preserveImmutableFile(path.join(session, "target.yaml"), target);
          if (readRegularSnapshot(copy)?.fileHashHex !== swapped.fileHashHex) {
            return result("indeterminate", "evidence-missing", "未能核对外部实体稿副本。", null, stagePath);
          }
          externalPath = copy;
        }
        const stillStaged = directoryIdentity(directory) === parent ? readRegularSnapshot(stagePath) : null;
        if (stillStaged?.identity !== swapped.identity || stillStaged.fileHashHex !== swapped.fileHashHex) {
          return result("indeterminate", "evidence-missing", "实际换出件位置或内容已变化。", null, externalPath);
        }
        removeTemporaryFile(stagePath);
        if (externalPath !== null) {
          const observed = readRegularSnapshot(officialPath);
          return result("conflict", "swapped-external", "已保全交换窗口写入的外部实体稿，请核对正式文件。",
            observed === null ? null : observed.fileHashHex, externalPath);
        }
      }
      fsyncDirectory(directory);
      if (!isCurrentBook() || directoryIdentity(directory) !== parent ||
          readRegularSnapshot(officialPath)?.fileHashHex !== targetHash) {
        return result("indeterminate", "evidence-missing", "正式实体文件已变化，写入结果待核对。");
      }
      const finalCheckout = checkoutVerdict();
      if (finalCheckout !== "ok") return result("conflict", finalCheckout, "写入后检出归属待核对。");
      const latest = env.list();
      if (!latest.entities.some((item) => item.id === entityId && item.relPath === relPath)) return entityConflict();
      if (!factSourceMatches(request, latest)) return sourceChanged();
      return result("saved", "saved", "已核对正式实体文件与来源。", targetHash);
    } catch (err) {
      if (!published && isErrno(err, "EEXIST")) return baselineMismatch();
      if (published && err instanceof BookSaveError && err.code === "SAVE_UNAVAILABLE") {
        return result("indeterminate", "evidence-missing", "恢复区不可用，外部实体原稿仍在暂存路径。", null, externalPath);
      }
      if (!isStorageAvailabilityError(err)) throw err;
      return published
        ? result("indeterminate", "evidence-missing", `实体写入后无法确认耐久状态（${errnoLabel(err)}）。`, null, externalPath)
        : result("failed", "write-failed", `未能写入实体（${errnoLabel(err)}）。`);
    }
  }

  function performFreshCreate(request: BookCreateChapterRequest): BookCreateChapterResult {
    if (request.mountId !== env.mountId) {
      throw new BookSaveError("INVALID_SAVE_REQUEST", "createChapter.mountId 不匹配当前挂载");
    }
    if (env.recoveryRoot === null) {
      throw new BookSaveError("SAVE_UNAVAILABLE", "未配置恢复区，拒绝新建章节");
    }

    const listing = env.list();
    const volume = listing.book.volumes.find((entry) => entry.id === request.volumeId);
    if (!volume) {
      throw new BookSaveError(
        "UNKNOWN_VOLUME_ID",
        `outline.yaml 中不存在卷 ID "${request.volumeId}"`,
      );
    }

    const knownIds = new Set<string>();
    for (const chapter of listing.chapters) knownIds.add(chapter.id);
    for (const paused of listing.pausedChapterIds) knownIds.add(paused.id);
    for (const diagnostic of listing.diagnostics) {
      if (diagnostic.chapterId !== undefined) knownIds.add(diagnostic.chapterId);
    }

    let chapterId = "";
    for (let attempt = 0; attempt < 100; attempt++) {
      const candidate = `ch_${crypto.randomBytes(6).toString("hex")}`;
      if (!knownIds.has(candidate)) {
        chapterId = candidate;
        break;
      }
    }
    if (chapterId.length === 0) {
      throw new Error("无法在 100 次尝试内分配唯一章 ID");
    }

    const checkout = checkoutVerdict();
    if (checkout !== "ok") {
      const reasonCode: BookSaveReasonCode =
        checkout === "checkout-changed" ? "checkout-changed" : "checkout-unconfirmed";
      return {
        kind: "create_result",
        status: "failed",
        reasonCode,
        message:
          checkout === "checkout-changed"
            ? "Git 检出上下文已变化，未创建新章"
            : "无法确认 Git 检出上下文，未创建新章",
        saveId: request.saveId,
        editSeq: request.editSeq,
        mountId: env.mountId,
        volumeId: request.volumeId,
        chapterId,
        order: null,
        title: request.title,
        relPath: "",
        fileHashHex: null,
        preservedTargetPath: null,
        recordedAt: timestampNow(),
      };
    }

    const manuscriptBoundary = inspectRelativeEntryBoundary(env.realBookRoot, "manuscript");
    if (manuscriptBoundary.status === "outside_symlink") {
      throw new BookSaveError("OUTSIDE_BOOK_BOUNDARY", "manuscript 已成为越界符号链接");
    }
    let manuscriptDir: string;
    if (manuscriptBoundary.status === "missing") {
      manuscriptDir = path.join(env.realBookRoot, "manuscript");
      fs.mkdirSync(manuscriptDir, { recursive: true, mode: 0o755 });
      fsyncDirectory(env.realBookRoot);
    } else if (manuscriptBoundary.status === "inside_directory") {
      manuscriptDir = manuscriptBoundary.resolvedPath;
    } else {
      throw new BookSaveError(
        "DOCUMENT_CHANGED_ON_DISK",
        `manuscript 已不是目录（${manuscriptBoundary.status}）`,
      );
    }

    const volumeRel = `manuscript/${request.volumeId}`;
    const volumeBoundary = inspectRelativeEntryBoundary(env.realBookRoot, volumeRel);
    if (volumeBoundary.status === "outside_symlink") {
      throw new BookSaveError("OUTSIDE_BOOK_BOUNDARY", "卷目录已成为越界符号链接");
    }
    let volumeDir: string;
    if (volumeBoundary.status === "missing") {
      volumeDir = path.join(manuscriptDir, request.volumeId);
      fs.mkdirSync(volumeDir, { mode: 0o755 });
      fsyncDirectory(manuscriptDir);
    } else if (volumeBoundary.status === "inside_directory") {
      volumeDir = volumeBoundary.resolvedPath;
    } else {
      throw new BookSaveError(
        "DOCUMENT_CHANGED_ON_DISK",
        `卷目录不可用（${volumeBoundary.status}）：${volumeRel}`,
      );
    }

    let maxOrder = 0;
    for (const entry of fs.readdirSync(volumeDir, { withFileTypes: true })) {
      if (!entry.isFile() || !entry.name.endsWith(".md") || entry.name.startsWith(".")) continue;
      const bytes = readRegularFile(path.join(volumeDir, entry.name));
      if (bytes === null) continue;
      const parsed = parseChapterMarkdown(bytes);
      if (parsed.valid && parsed.order > maxOrder) maxOrder = parsed.order;
    }
    const order = Math.max(NEW_CHAPTER_ORDER_BASE, maxOrder + 1);

    const title = request.title.trim().length > 0 ? request.title.trim() : "未命名章节";
    const fallbackBase = "未命名章节";
    const baseName = readableFileBase(title, fallbackBase);
    let fileName = `${baseName}.md`;
    for (let suffix = 2; fs.existsSync(path.join(volumeDir, fileName)); suffix++) {
      fileName = `${baseName}-${suffix}.md`;
      if (suffix > 1000) {
        throw new BookSaveError("INVALID_SAVE_REQUEST", "无法为该卷分配可读文件名");
      }
    }
    const relPath = `${volumeRel}/${fileName}`;
    const targetBytes = buildNewChapterBytes(chapterId, order, title, request);
    const targetHash = sha256Hex(targetBytes);
    const parsedTarget = parseChapterMarkdown(targetBytes);
    if (!parsedTarget.valid || parsedTarget.id !== chapterId || parsedTarget.order !== order) {
      throw new Error("生成的新章 Markdown 未通过解析复核");
    }

    const sessionDir = ensureSessionDir(request.saveId);
    const now = timestampNow();
    const journal: SaveJournal = {
      schema: 1,
      operation: "create",
      saveId: request.saveId,
      mountId: request.mountId,
      editSeq: request.editSeq,
      realBookRoot: env.realBookRoot,
      bookId: env.bookId,
      chapterId,
      volumeId: request.volumeId,
      order,
      title,
      relPath,
      officialPath: path.join(volumeDir, fileName),
      stageName: null,
      stagePath: null,
      baselineHashHex: null,
      targetHashHex: targetHash,
      targetHasBom: false,
      baseCopyPath: null,
      targetCopyPath: path.join(sessionDir, TARGET_COPY_FILE),
      checkoutKind: env.initialCheckout.kind,
      checkoutToken: env.initialCheckout.token,
      createdAt: now,
      updatedAt: now,
    };

    try {
      writeReplaceDurable(path.join(sessionDir, TARGET_COPY_FILE), targetBytes);
      writeJournal(sessionDir, journal);
    } catch (err) {
      if (!isStorageAvailabilityError(err)) throw err;
      return {
        kind: "create_result",
        status: "failed",
        reasonCode: "recovery-unavailable",
        message: `恢复区无法耐久保全新章目标版本（${errnoLabel(err)}），未在书内创建文件`,
        saveId: journal.saveId,
        editSeq: journal.editSeq,
        mountId: env.mountId,
        volumeId: journal.volumeId,
        chapterId: journal.chapterId,
        order: journal.order,
        title,
        relPath: journal.relPath,
        fileHashHex: null,
        preservedTargetPath: null,
        recordedAt: timestampNow(),
      };
    }

    return writeCreatedChapter(journal, sessionDir, targetBytes);
  }

  function prepareBase(request: BookSaveRequest): Buffer | null {
    if (request.base === undefined) return null;
    const bytes = encodeTargetSnapshot(request.base);
    if (sha256Hex(bytes) !== request.expectedFileHash) {
      throw new BookSaveError("INVALID_SAVE_REQUEST", "base 的 SHA-256 与 expectedFileHash 不一致");
    }
    return bytes;
  }

  function verifiedVersion(filePath: string | null, expectedHash: string | null): BookRecoveryVersion | null {
    if (filePath === null || expectedHash === null) return null;
    const bytes = readRegularFile(filePath);
    if (bytes === null) return null;
    const decoded = decodeUtf8Bytes(bytes);
    if (!decoded.ok || decoded.fileHashHex !== expectedHash) return null;
    const parsed = parseChapterMarkdown(bytes);
    return {
      snapshot: { rawText: decoded.text, hasBom: decoded.hasBom },
      fileHashHex: decoded.fileHashHex,
      title: parsed.valid ? parsed.title : parsed.extractedTitle,
      body: parsed.body,
    };
  }

  function verifyRecoverySource(request: BookSaveRequest): void {
    const sourceId = request.recoverySaveId;
    if (sourceId === undefined) return;
    const source = readJournal(sessionDirFor(sourceId));
    if (source === null || source.chapterId !== request.chapterId) {
      throw new BookSaveError("UNKNOWN_SAVE_ID", "该恢复来源不属于当前书的同一章");
    }
    if (verifiedVersion(source.targetCopyPath, source.targetHashHex) === null) {
      corruptRecord("恢复来源的目标字节无法核对");
    }
  }

  // 恢复整份原件时，作者确认的是包含旧章头的精确版本。仅携带来源 ID 不能获得调序权。
  function restoresVerifiedOrder(request: BookSaveRequest, chapter: BookChapterSummary, order: number, hash: string): boolean {
    if (request.recoverySaveId === undefined) return false;
    const recovery = readRecovery(request.recoverySaveId);
    if (recovery.candidate.chapterId !== chapter.id) return false;
    if (hash !== recovery.external?.fileHashHex && hash !== recovery.swappedOut?.fileHashHex) {
      if (hash !== recovery.target.fileHashHex || !recovery.base) return false;
      const base = parseChapterMarkdown(encodeTargetSnapshot(recovery.base.snapshot));
      if (!base.valid || base.id !== chapter.id || base.order !== order) return false;
    }
    return !env.list().chapters.some((other) =>
      other.id !== chapter.id && other.volumeId === chapter.volumeId && other.order === order);
  }

  function startSnapshotJournal(
    request: BookSaveRequest,
    operation: "update" | "draft",
    location: Pick<SaveJournal, "relPath" | "officialPath" | "volumeId" | "order" | "title" | "parentIdentity">,
    targetBytes: Buffer,
    baseBytes: Buffer | null,
    sessionDir: string,
  ): SaveJournal {
    const now = timestampNow();
    const stageName = operation === "update" ? `${STAGE_PREFIX}${request.saveId}` : null;
    const journal: SaveJournal = {
      ...location,
      schema: 1,
      operation,
      saveId: request.saveId,
      mountId: env.mountId,
      editSeq: request.editSeq,
      realBookRoot: env.realBookRoot,
      bookId: env.bookId,
      chapterId: request.chapterId,
      editSessionId: request.editSessionId,
      recoverySaveId: request.recoverySaveId,
      stageName,
      stagePath: stageName === null ? null : path.join(path.dirname(location.officialPath), stageName),
      baselineHashHex: request.expectedFileHash,
      targetHashHex: sha256Hex(targetBytes),
      targetHasBom: request.target.hasBom,
      baseCopyPath: baseBytes === null ? null : path.join(sessionDir, BASE_COPY_FILE),
      targetCopyPath: path.join(sessionDir, TARGET_COPY_FILE),
      checkoutKind: env.initialCheckout.kind,
      checkoutToken: env.initialCheckout.token,
      expectedCheckoutToken: request.expectedCheckoutToken,
      createdAt: now,
      updatedAt: now,
    };
    try {
      writeJournal(sessionDir, journal, true);
    } catch (err) {
      if (!isErrno(err, "EEXIST")) throw err;
      throw new BookSaveError("SAVE_ID_REUSED", "该 saveId 已有恢复记录，请核对后重送");
    }
    return journal;
  }

  function persistPreparedVersions(journal: SaveJournal, target: Buffer, base: Buffer | null): void {
    preserveImmutableFile(journal.targetCopyPath, target);
    if (journal.baseCopyPath !== null && base !== null) preserveImmutableFile(journal.baseCopyPath, base);
  }

  function verifySnapshotResend(
    journal: SaveJournal,
    request: BookSaveRequest,
    targetHash: string,
    operation: "update" | "draft",
  ): void {
    // 早期更新记录未必保留请求的 H0。这些记录只能核对历史保存，不能重新交换。
    const canVerifyBaseline = operation === "draft" || journal.parentIdentity !== undefined;
    if (journal.operation !== operation || journal.chapterId !== request.chapterId ||
        journal.editSessionId !== request.editSessionId || journal.editSeq !== request.editSeq ||
        journal.targetHashHex !== targetHash || (canVerifyBaseline && journal.baselineHashHex !== request.expectedFileHash) ||
        journal.expectedCheckoutToken !== request.expectedCheckoutToken || journal.recoverySaveId !== request.recoverySaveId) {
      throw new BookSaveError("SAVE_ID_REUSED", `saveId "${request.saveId}" 已绑定其他操作或快照`);
    }
  }

  function rebindUpdateResult(
    journal: SaveJournal,
    sessionDir: string,
    stored: BookSaveResult,
    source: BookSaveResult["source"],
    official: FileSnapshot | null,
  ): BookSaveResult {
    const current = {
      ...stored,
      mountId: env.mountId,
      source,
      currentOfficialHashHex: official?.fileHashHex ?? null,
      preservedVersions: preservedVersionsOf(sessionDir),
    };
    if (stored.status !== "saved") return current;
    const blocked = updateBlockReason(journal, official, journal.targetHashHex);
    if (blocked !== null) {
      return { ...current, status: "conflict", reasonCode: blocked, message: updateBlockMessage(blocked), ack: null };
    }
    if (stored.actualSwappedOutHashHex !== null) {
      const marker = readBoundSwapMarker(journal, sessionDir);
      const copy = readRegularSnapshot(path.join(sessionDir, SWAPPED_OUT_FILE));
      if (marker?.actualSwappedOutHashHex !== stored.actualSwappedOutHashHex ||
          copy?.fileHashHex !== stored.actualSwappedOutHashHex) {
        return { ...current, status: "indeterminate", reasonCode: "evidence-missing",
          message: "已记录保存回执，但实际换出稿已无法核对", ack: null };
      }
    }
    return current;
  }

  function isPreSwapResult(stored: BookSaveResult): boolean {
    return stored.reasonCode === "pre-swap-terminated" || stored.reasonCode === "swap-failed";
  }

  function reviewUpdate(
    journal: SaveJournal,
    sessionDir: string,
    stored: BookSaveResult | null,
    source: BookSaveResult["source"],
    observation: UpdateObservation,
  ): BookSaveResult {
    if (stored === null || isPreSwapResult(stored) || stored.status === "indeterminate" ||
        (stored.reasonCode === "swapped-external" && stored.currentOfficialHashHex !== (observation.official?.fileHashHex ?? null))) {
      return reconcileUpdate(journal, sessionDir, source, observation);
    }
    return rebindUpdateResult(journal, sessionDir, stored, source, observation.official);
  }

  function save(raw: BookSaveRequest): BookSaveResult {
    const request = validateBookSaveRequest(raw);
    if (request.mountId !== env.mountId) {
      throw new BookSaveError("INVALID_SAVE_REQUEST", "save.mountId 不匹配当前挂载");
    }
    const target = encodeTargetSnapshot(request.target);
    const parsed = parseChapterMarkdown(target);
    if (!parsed.valid || parsed.id !== request.chapterId) {
      throw new BookSaveError("INVALID_SAVE_REQUEST", "目标快照必须是该章的有效 Markdown");
    }
    const suppliedBase = prepareBase(request);
    const sessionDir = sessionDirFor(request.saveId);
    const existing = readJournal(sessionDir);
    if (existing !== null) {
      verifySnapshotResend(existing, request, parsed.fileHashHex, "update");
      const stored = readResultFor(existing, sessionDir) as BookSaveResult | null;
      const observation = observeUpdate(existing, stored?.status !== "saved");
      if (request.editSessionId !== undefined && request.expectedCheckoutToken !== undefined &&
          existing.parentIdentity !== undefined && (stored === null || isPreSwapResult(stored)) &&
          readBoundSwapMarker(existing, sessionDir) === null && stageIsUnswapped(existing, observation) &&
          observation.official !== null && updateBlockReason(existing, observation.official, existing.baselineHashHex) === null) {
        const listed = env.list().chapters.some((chapter) => chapter.id === request.chapterId && chapter.relPath === existing.relPath);
        if (!listed) {
          return updateResult(existing, sessionDir, "save", "conflict", "path-changed", "无法在原路径确认唯一章 ID", observation.official);
        }
        try {
          persistPreparedVersions(existing, target, suppliedBase ?? observation.official.bytes);
        } catch (err) {
          if (!isStorageAvailabilityError(err)) throw err;
          return updateResult(existing, sessionDir, "save", "failed", "recovery-unavailable",
            `恢复区无法保全原快照（${errnoLabel(err)}）`, observation.official);
        }
        return publishUpdate(existing, sessionDir, target);
      }
      return reviewUpdate(existing, sessionDir, stored, "save", observation);
    }
    if (readStoredResult(sessionDir) !== null) corruptRecord("已有结果但缺少保存记录");
    verifyRecoverySource(request);
    const chapter = findChapterSummary(request.chapterId);
    const official = inspectOfficialForUpdate(chapter);
    if (official.fileHashHex === request.expectedFileHash && parsed.order !== chapter.order &&
        !restoresVerifiedOrder(request, chapter, parsed.order, parsed.fileHashHex)) {
      throw new BookSaveError("INVALID_SAVE_REQUEST", "正文保存不能改动章序，请预览后单独应用。");
    }
    const base = suppliedBase ?? (official.fileHashHex === request.expectedFileHash ? official.bytes : null);
    ensureSessionDir(request.saveId);
    let journal: SaveJournal | undefined;
    try {
      journal = startSnapshotJournal(request, "update", {
        relPath: chapter.relPath,
        officialPath: official.officialPath,
        volumeId: chapter.volumeId,
        order: chapter.order,
        title: null,
        parentIdentity: official.parentIdentity,
      }, target, base, sessionDir);
      persistPreparedVersions(journal, target, base);
    } catch (err) {
      if (!isStorageAvailabilityError(err)) throw err;
      if (journal === undefined) throw new BookSaveError("SAVE_UNAVAILABLE", `恢复区无法登记操作（${errnoLabel(err)}）`);
      return makeSaveResult(journal, sessionDir, "save", "failed", "recovery-unavailable",
        `恢复区无法保全基版与目标稿（${errnoLabel(err)}）`,
        { currentOfficialHashHex: official.fileHashHex, actualSwappedOutHashHex: null });
    }
    return publishUpdate(journal, sessionDir, target);
  }

  function preserveDraft(raw: BookPreserveDraftRequest): BookDraftReceipt {
    const request = validateBookPreserveDraftRequest(raw);
    if (request.mountId !== env.mountId) {
      throw new BookSaveError("INVALID_SAVE_REQUEST", "preserveDraft.mountId 不匹配当前挂载");
    }
    if (!isCurrentBook()) {
      throw new BookSaveError("DOCUMENT_CHANGED_ON_DISK", "书身份已变化，无法为当前挂载保留新草稿");
    }
    const target = encodeTargetSnapshot(request.target);
    const parsed = parseChapterMarkdown(target);
    const order = parsed.valid && parsed.id === request.chapterId
      ? parsed.order
      : blankTitleDraftOrder(request, parsed);
    const base = prepareBase(request);
    const sessionDir = ensureSessionDir(request.saveId);
    const existing = readJournal(sessionDir);
    if (existing !== null) {
      verifySnapshotResend(existing, request, parsed.fileHashHex, "draft");
      if (request.relPath !== existing.relPath) {
        throw new BookSaveError("SAVE_ID_REUSED", "该 saveId 已绑定其他草稿路径");
      }
    } else {
      if (readStoredResult(sessionDir) !== null) corruptRecord("已有结果但缺少草稿记录");
      verifyRecoverySource(request);
    }
    try {
      const journal = existing ?? startSnapshotJournal(request, "draft", {
        relPath: request.relPath,
        officialPath: path.join(env.realBookRoot, request.relPath),
        volumeId: request.relPath.split("/")[1]!,
        order,
        title: parsed.valid ? parsed.title : null,
      }, target, base, sessionDir);
      persistPreparedVersions(journal, target, base);
    } catch (err) {
      if (!isStorageAvailabilityError(err)) throw err;
      throw new BookSaveError("SAVE_UNAVAILABLE", `恢复区无法耐久保留草稿（${errnoLabel(err)}）`);
    }
    return {
      mountId: env.mountId,
      chapterId: request.chapterId,
      editSessionId: request.editSessionId,
      saveId: request.saveId,
      editSeq: request.editSeq,
      targetHashHex: parsed.fileHashHex,
    };
  }

  function createChapter(request: BookCreateChapterRequest): BookCreateChapterResult {
    const validated = validateBookCreateChapterRequest(request);
    if (validated.mountId !== env.mountId) {
      throw new BookSaveError("INVALID_SAVE_REQUEST", "createChapter.mountId 不匹配当前挂载");
    }
    const sessionDir = ensureSessionDir(validated.saveId);
    const existing = readJournal(sessionDir);
    if (existing === null) {
      if (readStoredResult(sessionDir) !== null) corruptRecord("已有结果但缺少创建记录");
      return performFreshCreate(validated);
    }
    if (existing.operation !== "create" || existing.volumeId !== validated.volumeId ||
        existing.editSeq !== validated.editSeq ||
        existing.title !== (validated.title.trim().length > 0 ? validated.title.trim() : "未命名章节") ||
        existing.targetHashHex !== sha256Hex(buildNewChapterBytes(existing.chapterId, existing.order, existing.title, validated))) {
      throw new BookSaveError("SAVE_ID_REUSED", "该 saveId 已绑定其他操作或新章快照");
    }
    const stored = readResultFor(existing, sessionDir) as BookCreateChapterResult | null;
    return stored === null
      ? reconcileCreate(existing, sessionDir, "save")
      : rebindCreateResult(existing, stored);
  }

  function rebindCreateResult(journal: SaveJournal, stored: BookCreateChapterResult): BookCreateChapterResult {
    const result = { ...stored, mountId: env.mountId };
    if (stored.status !== "saved") return result;
    const blocked = createContextBlock(journal);
    const located = blocked === null ? locateCreatedChapter(journal) : null;
    if (located?.kind !== "found") {
      return {
        ...result,
        status: "indeterminate",
        reasonCode: blocked === null ? "path-changed" : blocked,
        message: "新建回执已存在，当前路径或检出待核对",
        fileHashHex: null,
      };
    }
    return { ...result, fileHashHex: sha256Hex(located.bytes), relPath: located.chapter.relPath, order: located.chapter.order };
  }

  function requireJournal(saveId: string): { journal: SaveJournal; sessionDir: string } {
    if (!isValidSaveId(saveId)) {
      throw new BookSaveError("INVALID_SAVE_REQUEST", "恢复请求的 saveId 格式无效");
    }
    const sessionDir = sessionDirFor(saveId);
    const journal = readJournal(sessionDir);
    if (journal === null) throw new BookSaveError("UNKNOWN_SAVE_ID", `恢复区不存在 saveId "${saveId}"`);
    return { journal, sessionDir };
  }

  function recover(saveId: string): BookSaveResult | BookCreateChapterResult {
    const { journal, sessionDir } = requireJournal(saveId);
    if (journal.operation === "draft") {
      throw new BookSaveError("INVALID_SAVE_REQUEST", "草稿可用 readRecovery 预览");
    }
    const stored = readResultFor(journal, sessionDir);
    if (journal.operation === "create") {
      return stored === null ? reconcileCreate(journal, sessionDir, "recovery")
        : rebindCreateResult(journal, stored as BookCreateChapterResult);
    }
    return reviewUpdate(journal, sessionDir, stored as BookSaveResult | null, "recovery",
      observeUpdate(journal, stored?.status !== "saved"));
  }

  function recoveryCandidate(journal: SaveJournal, result: BookSaveResult | BookCreateChapterResult | null): BookRecoveryCandidate {
    return {
      saveId: journal.saveId,
      operation: journal.operation,
      chapterId: journal.chapterId,
      ...(journal.editSessionId !== undefined ? { editSessionId: journal.editSessionId } : {}),
      editSeq: journal.editSeq,
      relPath: journal.relPath,
      status: result?.status ?? "pending",
      targetHashHex: journal.targetHashHex,
      baselineHashHex: journal.baselineHashHex,
      updatedAt: journal.updatedAt,
    };
  }

  function readRecovery(saveId: string): BookRecoveryDetail {
    const { journal, sessionDir } = requireJournal(saveId);
    const target = verifiedVersion(journal.targetCopyPath, journal.targetHashHex);
    if (target === null || target.snapshot.hasBom !== journal.targetHasBom) {
      corruptRecord("目标版本无法通过字节校验");
    }
    const stored = readResultFor(journal, sessionDir);
    const marker = readBoundSwapMarker(journal, sessionDir);
    const externalHash = stored?.kind === "save_result"
      ? stored.currentOfficialHashHex
      : marker?.officialHashAtVerification ?? null;
    const swapHash = marker?.actualSwappedOutHashHex ??
      (stored?.kind === "save_result" ? stored.actualSwappedOutHashHex : null);
    let result: BookRecoveryDetail["result"] = null;
    if (stored?.kind === "save_result") {
      result = rebindUpdateResult(journal, sessionDir, stored, "recovery", observeUpdate(journal, false).official);
    } else if (stored?.kind === "create_result") {
      result = rebindCreateResult(journal, stored);
    }
    // 早期冲突记录有时把已改的磁盘稿标成基版。原 H0 不在记录时，仅呈现已核实的证据。
    const legacyWrongBase = journal.parentIdentity === undefined && journal.operation === "update" &&
      stored?.reasonCode === "baseline-mismatch" && externalHash === journal.baselineHashHex;
    return {
      candidate: recoveryCandidate(journal, stored),
      result,
      target,
      base: legacyWrongBase ? null : verifiedVersion(journal.baseCopyPath, journal.baselineHashHex),
      external: verifiedVersion(path.join(sessionDir, EXTERNAL_FILE), externalHash) ??
        (externalHash === null ? null : verifiedVersion(path.join(sessionDir, `external-${externalHash}.md`), externalHash)),
      swappedOut: verifiedVersion(path.join(sessionDir, SWAPPED_OUT_FILE), swapHash),
    };
  }

  function listRecoveries(): ReadonlyArray<BookRecoveryCandidate> {
    if (recoveryRoot === null) return [];
    const candidates: BookRecoveryCandidate[] = [];
    const journals = new Map<string, SaveJournal>();
    const adopted = new Set<string>();
    for (const entry of readDirIfExists(recoveryDirectory())) {
      if (!entry.isDirectory() || !isValidSaveId(entry.name)) continue;
      const sessionDir = sessionDirFor(entry.name);
      const journal = readJournal(sessionDir);
      if (journal === null) continue;
      journals.set(journal.saveId, journal);
      const stored = readResultFor(journal, sessionDir);
      if (stored?.status === "saved" && journal.recoverySaveId !== undefined) adopted.add(journal.recoverySaveId);
      if (preservedVersionsOf(sessionDir).targetPath !== null) candidates.push(recoveryCandidate(journal, stored));
    }
    const originOf = (journal: SaveJournal) => {
      const checkout = journalCheckout(journal);
      return journal.editSessionId === undefined || checkout === null ? null :
        JSON.stringify([journal.chapterId, journal.editSessionId, checkout]);
    };
    // 按被采用稿的来源序号收起更早待办，恢复原件仍可按 saveId 读取。
    const adoptedSeq = new Map<string, number>();
    for (const id of adopted) {
      const source = journals.get(id);
      if (source === undefined) continue;
      const origin = originOf(source);
      if (origin === null) continue;
      const previous = adoptedSeq.get(origin);
      if (previous === undefined || source.editSeq > previous) adoptedSeq.set(origin, source.editSeq);
    }
    const visible = candidates.filter((candidate) => {
      if (adopted.has(candidate.saveId)) return false;
      if (candidate.status === "saved") return true;
      const origin = originOf(journals.get(candidate.saveId)!);
      const covered = origin === null ? undefined : adoptedSeq.get(origin);
      return covered === undefined || candidate.editSeq >= covered;
    });
    // 延迟到达的旧序号不改变同一编辑会话中哪份稿最新。
    const groupOf = (candidate: BookRecoveryCandidate) => JSON.stringify(candidate.editSessionId === undefined
      ? [candidate.saveId]
      : [candidate.chapterId, candidate.editSessionId]);
    const latest = new Map<string, BookRecoveryCandidate>();
    for (const candidate of visible) {
      const group = groupOf(candidate);
      const existing = latest.get(group);
      if (existing === undefined || candidate.editSeq > existing.editSeq ||
          (candidate.editSeq === existing.editSeq && candidate.updatedAt > existing.updatedAt)) latest.set(group, candidate);
    }
    return visible.sort((a, b) => {
      const groupA = groupOf(a);
      const groupB = groupOf(b);
      return latest.get(groupB)!.updatedAt.localeCompare(latest.get(groupA)!.updatedAt) ||
        groupA.localeCompare(groupB) || b.editSeq - a.editSeq || b.updatedAt.localeCompare(a.updatedAt) ||
        a.saveId.localeCompare(b.saveId);
    });
  }

  return { save, saveFact, saveStyle, createChapter, recover, preserveDraft, readRecovery, listRecoveries };
}
