// @zhibi/book v1 文件仓与工作区消息契约（跨进程通用）

export type BookPovMode = "first_person" | "third_limited" | "omniscient";

export interface BookPovSpec {
  readonly mode: BookPovMode;
  readonly entity?: string;
}

export type BookPoint =
  | { readonly chapter: string; readonly edge: "start" | "end" }
  | { readonly chapter: string; readonly after: string; readonly prefix?: string; readonly suffix?: string };

export interface BookQuoteRef {
  readonly chapter: string;
  readonly quote: string;
  readonly prefix?: string;
  readonly suffix?: string;
}

export interface BookFact {
  readonly id: string;
  readonly slot?: string;
  readonly text: string;
  readonly validFrom: BookPoint;
  readonly validTo?: BookPoint;
  readonly readerFrom: BookPoint | null;
  readonly knowledge: {
    readonly learned: readonly { readonly who: string; readonly at: BookPoint }[];
    readonly commonFrom?: BookPoint;
  };
  readonly source: BookQuoteRef | "author";
}

export interface BookForeshadow {
  readonly id: string;
  readonly note: string;
  readonly plantedAt: BookPoint;
  readonly dueAt?: BookPoint;
  readonly resolvedAt?: BookPoint;
}

export type BookMaintenanceInput =
  | { readonly kind: "move"; readonly chapterId: string; readonly direction: "up" | "down" }
  | { readonly kind: "plant"; readonly note: string; readonly at: BookPoint }
  | { readonly kind: "resolve"; readonly id: string; readonly at: BookPoint }
  | { readonly kind: "reopen"; readonly id: string };

export interface BookMaintenanceChapter {
  readonly chapterId: string;
  readonly title: string;
  readonly volumeId: string;
  readonly volumeTitle: string;
  readonly beforeOrder: number;
  readonly afterOrder: number;
  readonly fileHashHex: string;
}

/** 仅供本机作者核对。包括未揭示的规划和引文，不可用作模型取材。 */
export interface BookMaintenancePreview {
  readonly mountId: string;
  readonly canApply: boolean;
  /** 仅在可应用时提供，绑定本次挂载、输入和预览版本。 */
  readonly token: string | null;
  readonly summary: string;
  readonly blockers: readonly string[];
  readonly chapters: readonly BookMaintenanceChapter[];
  readonly entities: readonly string[];
  readonly timeline: readonly string[];
  readonly references: readonly string[];
  readonly foreshadows: readonly string[];
  /** 预定改写的相对路径。 */
  readonly files: readonly string[];
}

export interface BookMaintenanceReceipt {
  readonly mountId: string;
  readonly status: BookSaveStatus;
  readonly message: string;
  /** 仅成功时给出逐文件耐久回执和涉及的伏笔 ID。 */
  readonly files: readonly {
    readonly relPath: string;
    readonly beforeHashHex: string;
    readonly fileHashHex: string;
  }[];
  readonly foreshadowId: string | null;
}

export interface BookPovChange {
  readonly at: BookPoint;
  readonly pov: BookPovSpec;
  readonly worldAsOf?: BookPoint;
}

export interface BookVolumeItem {
  readonly id: string;
  readonly title: string;
  readonly index: number;
}

export interface BookMetaSummary {
  readonly id: string;
  readonly title: string;
  readonly formatVersion: 1;
  readonly volumes: ReadonlyArray<BookVolumeItem>;
  readonly foreshadows: readonly BookForeshadow[];
}

export interface BookChapterSummary {
  readonly id: string;
  readonly volumeId: string;
  readonly volumeTitle: string;
  readonly volumeIndex: number;
  readonly order: number;
  readonly title: string;
  readonly relPath: string;
  readonly pov: BookPovSpec | null;
  readonly styleId: string | null;
  readonly hasOrderConflict: boolean;
  readonly orderConflictPaths: ReadonlyArray<string>;
}

export interface BookLorebookTrigger {
  readonly keywords?: readonly string[];
  readonly secondaryKeys?: readonly string[];
  readonly group?: string;
  readonly sticky?: number;
  readonly constant?: boolean;
  readonly priority?: number;
}

export interface BookEntitySummary {
  readonly id: string;
  readonly relPath: string;
  readonly kind: string | null;
  readonly name: string;
  readonly aliases: ReadonlyArray<string>;
  readonly factCount: number;
  readonly lorebook?: BookLorebookTrigger;
}

export interface BookStyleProfileSummary {
  readonly id: string;
  readonly name: string;
  readonly directives: ReadonlyArray<string>;
  readonly bannedTerms: ReadonlyArray<string>;
  readonly examples: readonly BookQuoteRef[];
}

export type DirectoryDiagnosticCode =
  | "legacy_state_db"
  | "legacy_db_v1_conflict"
  | "suspected_v4_projection"
  | "missing_outline"
  | "outline_outside_symlink"
  | "corrupt_outline"
  | "unknown_format_or_version"
  | "invalid_book_or_volume_identity"
  | "unrecognized_directory";

export interface DirectoryDiagnostic {
  readonly code: DirectoryDiagnosticCode;
  readonly bookDir: string;
  readonly targetRelPath: string | null;
  readonly title: string;
  readonly detail: string;
  readonly line?: number;
  readonly column?: number;
  readonly hasWalSidecars?: boolean;
}

export type DirectoryInspectionResult =
  | {
      readonly kind: "v1";
      readonly bookDir: string;
      readonly realBookRoot: string;
      readonly book: BookMetaSummary;
      readonly diagnostics: readonly BookNarrativeDiagnostic[];
    }
  | {
      readonly kind: "diagnostic";
      readonly bookDir: string;
      readonly diagnostic: DirectoryDiagnostic;
    };

export type CreateBookRejectionCode =
  | "target_not_directory"
  | "parent_not_directory"
  | "disallowed_existing_entries";

export interface CreateBookRejection {
  readonly code: CreateBookRejectionCode;
  readonly bookDir: string;
  readonly offendingEntries: ReadonlyArray<string>;
  readonly message: string;
}

export type BookNarrativeDiagnosticCode =
  | "INVALID_FACT"
  | "INVALID_FORESHADOW"
  | "INVALID_POV_CHANGE"
  | "INVALID_WORLD_AS_OF"
  | "INVALID_STYLE_EXAMPLE";

export type BookItemDiagnosticCode =
  | BookNarrativeDiagnosticCode
  | "DUPLICATE_CHAPTER_ID"
  | "ORPHAN_VOLUME_CHAPTER"
  | "INVALID_CHAPTER_FRONTMATTER"
  | "DUPLICATE_CHAPTER_ORDER"
  | "ENTITY_ID_FILENAME_MISMATCH"
  | "DUPLICATE_ENTITY_ID"
  | "INVALID_ENTITY_YAML"
  | "INVALID_STYLES_YAML"
  | "OUTSIDE_SYMLINK"
  | "BROKEN_OR_NON_REGULAR_FILE";

export interface BookDiagnosticEntry {
  readonly diagnosticPath: string;
  readonly category: "chapter" | "entity" | "styles" | "directory" | "outline";
  readonly code: BookItemDiagnosticCode;
  readonly message: string;
  readonly previewable: boolean;
  readonly field?: string;
  readonly chapterId?: string;
  readonly entityId?: string;
  readonly factId?: string;
  /** 仅用于本地隔离损坏事实涉及的内容，不是可出站的事实。 */
  readonly evidence?: {
    readonly source?: BookQuoteRef | "author";
    readonly text?: string;
    readonly readerFrom?: BookPoint | null;
    readonly slot?: string;
  };
  readonly volumeId?: string;
  readonly isOrphanVolume?: boolean;
  readonly relatedPaths?: ReadonlyArray<string>;
  readonly line?: number;
  readonly column?: number;
}

export interface BookNarrativeDiagnostic extends BookDiagnosticEntry {
  readonly code: BookNarrativeDiagnosticCode;
  readonly field: string;
  /** 失效伏笔的备注仅供本地隔离，无法可靠提取时须暂停出站。 */
  readonly protectedNote?: string;
  readonly hasUnextractableNote?: true;
}

export interface PausedChapterGroup {
  readonly id: string;
  readonly paths: ReadonlyArray<string>;
}

export interface PausedEntityGroup {
  readonly id: string;
  readonly paths: ReadonlyArray<string>;
  readonly reason: string;
}

export interface BookWorkspaceListing {
  readonly mountId: string;
  readonly bookDir: string;
  readonly book: BookMetaSummary;
  readonly chapters: ReadonlyArray<BookChapterSummary>;
  readonly entities: ReadonlyArray<BookEntitySummary>;
  readonly styles: {
    readonly present: boolean;
    readonly healthy: boolean;
    readonly fileHashHex?: string | null;
    readonly profiles: ReadonlyArray<BookStyleProfileSummary>;
  };
  readonly diagnostics: ReadonlyArray<BookDiagnosticEntry>;
  readonly pausedChapterIds: ReadonlyArray<PausedChapterGroup>;
  readonly pausedEntityIds: ReadonlyArray<PausedEntityGroup>;
}

export type BookReadRef =
  | { readonly id: string; readonly diagnosticPath?: undefined }
  | { readonly diagnosticPath: string; readonly id?: undefined };

export type LineEndingKind = "LF" | "CRLF";

export interface BookChapterDocument {
  readonly kind: "chapter";
  readonly mountId: string;
  readonly id: string;
  readonly volumeId: string;
  readonly volumeTitle: string;
  readonly order: number;
  readonly title: string;
  readonly relPath: string;
  readonly pov: BookPovSpec | null;
  readonly worldAsOf: BookPoint | null;
  readonly povChanges: readonly BookPovChange[];
  readonly styleId: string | null;
  readonly note: string | null;
  /** 字段损坏不妨碍浏览；有时点或视角诊断时不能把缺省值视为已确认。 */
  readonly diagnostics: readonly BookNarrativeDiagnostic[];
  readonly frontmatter: Record<string, unknown>;
  /** 去除章头、统一 LF 后的正文，不做 NFC、trim 或增删末尾换行 */
  readonly body: string;
  readonly rawText: string;
  readonly fileHashHex: string;
  /** 读取章节时的检出上下文，无法确认时为 null */
  readonly checkoutToken: string | null;
  readonly hasBom: boolean;
  readonly lineEnding: LineEndingKind;
  readonly hasOrderConflict: boolean;
  readonly orderConflictPaths: ReadonlyArray<string>;
}

export interface BookEntityDocument {
  readonly kind: "entity";
  readonly mountId: string;
  readonly id: string;
  readonly relPath: string;
  readonly entityKind: string | null;
  readonly name: string;
  readonly aliases: ReadonlyArray<string>;
  readonly facts: readonly BookFact[];
  readonly lorebook?: BookLorebookTrigger;
  readonly diagnostics: readonly BookNarrativeDiagnostic[];
  readonly data: Record<string, unknown>;
  readonly rawText: string;
  readonly fileHashHex: string;
  readonly hasBom: boolean;
  readonly lineEnding: LineEndingKind;
}

export interface BookDiagnosticFileDocument {
  readonly kind: "diagnostic_file";
  readonly mountId: string;
  readonly diagnosticPath: string;
  readonly reasons: ReadonlyArray<BookDiagnosticEntry>;
  readonly rawText: string;
  readonly body: string | null;
  readonly title: string | null;
  readonly chapterId: string | null;
  readonly fileHashHex: string;
  readonly hasBom: boolean;
  readonly lineEnding: LineEndingKind;
}

export interface BookDiagnosticBoundaryNotice {
  readonly kind: "diagnostic_outside_symlink" | "diagnostic_unavailable";
  readonly mountId: string;
  readonly diagnosticPath: string;
  readonly reasons: ReadonlyArray<BookDiagnosticEntry>;
  readonly message: string;
}

export type BookReadResult =
  | BookChapterDocument
  | BookEntityDocument
  | BookDiagnosticFileDocument
  | BookDiagnosticBoundaryNotice;

export type BookReadErrorCode =
  | "INVALID_READ_REF"
  | "DUPLICATE_CHAPTER_ID"
  | "PAUSED_ENTITY_ID"
  | "UNKNOWN_DOCUMENT_ID"
  | "AMBIGUOUS_DOCUMENT_ID"
  | "UNLISTED_DIAGNOSTIC_PATH"
  | "OUTSIDE_BOOK_BOUNDARY"
  | "DOCUMENT_CHANGED_ON_DISK";

export class BookReadError extends Error {
  readonly code: BookReadErrorCode;

  constructor(code: BookReadErrorCode, message: string) {
    super(message);
    this.name = "BookReadError";
    this.code = code;
  }
}

export interface BookSaveTargetSnapshot {
  /** 完整文件文本（不含 BOM），换行、注释和未触及字段原样保留 */
  readonly rawText: string;
  readonly hasBom: boolean;
}

export interface BookSaveRequest {
  readonly mountId: string;
  readonly chapterId: string;
  readonly saveId: string;
  readonly editSeq: number;
  readonly expectedFileHash: string;
  readonly target: BookSaveTargetSnapshot;
  readonly editSessionId?: string;
  readonly expectedCheckoutToken?: string | null;
  readonly base?: BookSaveTargetSnapshot;
  readonly recoverySaveId?: string;
}

export interface BookPreserveDraftRequest extends BookSaveRequest {
  readonly editSessionId: string;
  readonly relPath: string;
}

export interface BookDraftReceipt {
  readonly mountId: string;
  readonly chapterId: string;
  readonly editSessionId: string;
  readonly saveId: string;
  readonly editSeq: number;
  readonly targetHashHex: string;
}

export interface BookCreateChapterRequest {
  readonly mountId: string;
  readonly saveId: string;
  readonly editSeq: number;
  readonly volumeId: string;
  readonly title: string;
  readonly pov?: BookPovSpec;
  readonly worldAsOf?: BookPoint;
  readonly styleId?: string;
}

export interface BookSaveFactRequest {
  readonly mountId: string;
  readonly entityId: string;
  /** 更新时给出作者看过的实体文件哈希，新建时明确传 null。 */
  readonly expectedFileHash: string | null;
  readonly fact: BookFact;
  /** 可选：同一实体在本次原子提交中一并归档（写入 validTo）的旧事实。 */
  readonly archiveFacts?: readonly BookFact[];
  readonly newEntity?: {
    readonly name: string;
    readonly kind: string;
    readonly lorebook?: BookLorebookTrigger;
  };
  /** 若提案来自书稿选区，给出圈选时见到的正式源章整文件哈希。 */
  readonly sourceFileHash?: string;
}

export type BookSaveFactReasonCode =
  | "saved"
  | "baseline-mismatch"
  | "source-changed"
  | "entity-conflict"
  | "checkout-changed"
  | "checkout-unconfirmed"
  | "swapped-external"
  | "swap-unavailable"
  | "unsupported-yaml"
  | "write-failed"
  | "evidence-missing";

export interface BookSaveFactResult {
  readonly kind: "save_fact_result";
  readonly mountId: string;
  readonly entityId: string;
  readonly relPath: string;
  readonly status: BookSaveStatus;
  readonly reasonCode: BookSaveFactReasonCode;
  readonly message: string;
  /** 可核对的正式文件哈希；冲突时也可能非空，以 status 判定是否提交。 */
  readonly fileHashHex: string | null;
  /** 如交换换出外部稿，返回已保全的原始字节位置。 */
  readonly preservedExternalPath: string | null;
}

export type BookSaveStatus = "saved" | "conflict" | "failed" | "indeterminate";

export type BookSaveReasonCode =
  | "saved"
  | "already-saved"
  | "no-change"
  | "baseline-mismatch"
  | "checkout-changed"
  | "checkout-unconfirmed"
  | "swapped-external"
  | "swap-failed"
  | "swap-unavailable"
  | "recovery-unavailable"
  | "write-failed"
  | "pre-swap-terminated"
  | "evidence-missing"
  | "path-changed"
  | "create-path-conflict"
  | "create-not-applied";

export interface BookPreservedVersions {
  readonly basePath: string | null;
  readonly targetPath: string | null;
  readonly swappedOutPath: string | null;
  readonly externalPath: string | null;
}

export interface BookSaveAcknowledgement {
  readonly saveId: string;
  readonly editSeq: number;
  readonly fileHashHex: string;
}

export interface BookSaveResult {
  readonly kind: "save_result";
  readonly source: "save" | "recovery";
  readonly status: BookSaveStatus;
  readonly reasonCode: BookSaveReasonCode;
  readonly message: string;
  readonly saveId: string;
  readonly editSeq: number;
  readonly mountId: string;
  readonly chapterId: string;
  readonly editSessionId?: string;
  readonly volumeId: string | null;
  readonly order: number | null;
  readonly relPath: string;
  readonly officialPath: string;
  readonly expectedFileHash: string | null;
  readonly targetHashHex: string;
  readonly currentOfficialHashHex: string | null;
  readonly actualSwappedOutHashHex: string | null;
  /** 仅最新目标版已在正式路径耐久落定时非空 */
  readonly ack: BookSaveAcknowledgement | null;
  readonly preservedVersions: BookPreservedVersions;
  readonly recordedAt: string;
}

export interface BookCreateChapterResult {
  readonly kind: "create_result";
  readonly status: "saved" | "failed" | "indeterminate";
  readonly reasonCode: BookSaveReasonCode;
  readonly message: string;
  readonly saveId: string;
  readonly editSeq: number;
  readonly mountId: string;
  readonly volumeId: string;
  readonly chapterId: string;
  readonly order: number | null;
  readonly title: string;
  readonly relPath: string;
  readonly fileHashHex: string | null;
  readonly preservedTargetPath: string | null;
  readonly recordedAt: string;
}

export interface BookRecoveryCandidate {
  readonly saveId: string;
  readonly operation: "update" | "create" | "draft";
  readonly chapterId: string;
  readonly editSessionId?: string;
  readonly editSeq: number;
  readonly relPath: string;
  readonly status: BookSaveStatus | "pending";
  readonly targetHashHex: string;
  readonly baselineHashHex: string | null;
  readonly updatedAt: string;
}

export interface BookRecoveryVersion {
  readonly snapshot: BookSaveTargetSnapshot;
  readonly fileHashHex: string;
  readonly title: string | null;
  readonly body: string | null;
}

export interface BookRecoveryDetail {
  readonly candidate: BookRecoveryCandidate;
  readonly result: BookSaveResult | BookCreateChapterResult | null;
  readonly base: BookRecoveryVersion | null;
  readonly target: BookRecoveryVersion;
  readonly external: BookRecoveryVersion | null;
  readonly swappedOut: BookRecoveryVersion | null;
}

export interface BookStyleProfileInput {
  readonly id: string;
  readonly name: string;
  readonly directives: readonly string[];
  readonly bannedTerms: readonly string[];
  readonly examples: readonly BookQuoteRef[];
}

export interface BookSaveStyleRequest {
  readonly mountId: string;
  readonly profile: BookStyleProfileInput;
  readonly expectedFileHash?: string | null;
}

export interface BookSaveStyleResult {
  readonly kind: "save_style_result";
  readonly mountId: string;
  readonly status: BookSaveStatus;
  readonly message: string;
  readonly fileHashHex: string | null;
}

export type BookSaveErrorCode =
  | "INVALID_MAINTENANCE_REQUEST"
  | "INVALID_SAVE_REQUEST"
  | "INVALID_SAVE_FACT_REQUEST"
  | "INVALID_SAVE_STYLE_REQUEST"
  | "SAVE_UNAVAILABLE"
  | "SAVE_ID_REUSED"
  | "UNKNOWN_SAVE_ID"
  | "CORRUPT_SAVE_RECORD"
  | "UNKNOWN_CHAPTER_ID"
  | "UNKNOWN_VOLUME_ID"
  | "DUPLICATE_CHAPTER_ID"
  | "OUTSIDE_BOOK_BOUNDARY"
  | "DOCUMENT_CHANGED_ON_DISK";

export class BookSaveError extends Error {
  readonly code: BookSaveErrorCode;

  constructor(code: BookSaveErrorCode, message: string) {
    super(message);
    this.name = "BookSaveError";
    this.code = code;
  }
}

export interface BookRepository {
  readonly mountId: string;
  readonly bookDir: string;
  readonly realBookRoot: string;
  list(): BookWorkspaceListing;
  read(ref: BookReadRef): BookReadResult;
  save(request: BookSaveRequest): BookSaveResult;
  createChapter(request: BookCreateChapterRequest): BookCreateChapterResult;
  saveFact(request: BookSaveFactRequest): BookSaveFactResult;
  saveStyle(request: BookSaveStyleRequest): BookSaveStyleResult;
  previewMaintenance(input: BookMaintenanceInput): BookMaintenancePreview;
  applyMaintenance(input: BookMaintenanceInput, token: string): BookMaintenanceReceipt;
  recover(saveId: string): BookSaveResult | BookCreateChapterResult;
  preserveDraft(request: BookPreserveDraftRequest): BookDraftReceipt;
  readRecovery(saveId: string): BookRecoveryDetail;
  listRecoveries(): ReadonlyArray<BookRecoveryCandidate>;
}

export interface BookFindCutoff {
  readonly chapterId: string;
  readonly fileHashHex: string;
  readonly offsetU16: number;
}

export type BookFindRequest =
  | { readonly kind: "status" }
  | { readonly kind: "text"; readonly query: string }
  | { readonly kind: "lastMention"; readonly entityId: string; readonly cutoff: BookFindCutoff };

export type BookIndexProgress =
  | { readonly state: "building" | "ready"; readonly indexed: number; readonly total: number }
  | { readonly state: "unavailable"; readonly indexed: number; readonly total: number; readonly message: string };

export interface BookQuoteHit {
  readonly chapterId: string;
  readonly chapterTitle: string;
  readonly fileHashHex: string;
  readonly fromU16: number;
  readonly toU16: number;
  readonly quote: string;
  readonly prefix: string;
  readonly suffix: string;
  /** 来源版本有重句时，跳转必须以邻文消歧。 */
  readonly needsContext: boolean;
}

export interface BookFindResult {
  readonly progress: BookIndexProgress;
  readonly hits: ReadonlyArray<BookQuoteHit>;
  readonly notice: string | null;
}

export type WorkspaceErrorCode =
  | BookReadErrorCode
  | BookSaveErrorCode
  | "INVALID_FIND_REQUEST"
  | "INVALID_FRAME"
  | "UNSUPPORTED_METHOD"
  | "WORKSPACE_CLOSED"
  | "INTERNAL_ERROR";

export type WorkspacePortRequest =
  | {
      readonly type: "workspace_req";
      readonly reqId: string;
      readonly method: "previewMaintenance";
      readonly params: BookMaintenanceInput;
    }
  | {
      readonly type: "workspace_req";
      readonly reqId: string;
      readonly method: "applyMaintenance";
      readonly params: { readonly input: BookMaintenanceInput; readonly token: string };
    }
  | {
      readonly type: "workspace_req";
      readonly reqId: string;
      readonly method: "list";
      readonly params?: undefined;
    }
  | {
      readonly type: "workspace_req";
      readonly reqId: string;
      readonly method: "read";
      readonly params: BookReadRef;
    }
  | {
      readonly type: "workspace_req";
      readonly reqId: string;
      readonly method: "find";
      readonly params: BookFindRequest;
    }
  | {
      readonly type: "workspace_req";
      readonly reqId: string;
      readonly method: "save";
      readonly params: BookSaveRequest;
      readonly adoption?: unknown;
    }
  | {
      readonly type: "workspace_req";
      readonly reqId: string;
      readonly method: "createChapter";
      readonly params: BookCreateChapterRequest;
      readonly adoption?: unknown;
    }
  | {
      readonly type: "workspace_req";
      readonly reqId: string;
      readonly method: "saveFact";
      readonly params: BookSaveFactRequest;
    }
  | {
      readonly type: "workspace_req";
      readonly reqId: string;
      readonly method: "saveStyle";
      readonly params: BookSaveStyleRequest;
    }
  | {
      readonly type: "workspace_req";
      readonly reqId: string;
      readonly method: "recover";
      readonly params: { readonly saveId: string };
    }
  | {
      readonly type: "workspace_req";
      readonly reqId: string;
      readonly method: "readRecovery";
      readonly params: { readonly saveId: string };
    }
  | {
      readonly type: "workspace_req";
      readonly reqId: string;
      readonly method: "preserveDraft";
      readonly params: BookPreserveDraftRequest;
    }
  | {
      readonly type: "workspace_req";
      readonly reqId: string;
      readonly method: "listRecoveries";
      readonly params?: undefined;
    };

export type WorkspacePortResult =
  | BookMaintenancePreview
  | BookMaintenanceReceipt
  | BookWorkspaceListing
  | BookReadResult
  | BookFindResult
  | BookSaveResult
  | BookCreateChapterResult
  | BookSaveFactResult
  | BookSaveStyleResult
  | BookDraftReceipt
  | BookRecoveryDetail
  | ReadonlyArray<BookRecoveryCandidate>;

export type WorkspacePortResponse =
  | {
      readonly type: "workspace_ok";
      readonly reqId: string;
      readonly result: WorkspacePortResult;
    }
  | {
      readonly type: "workspace_err";
      readonly reqId: string;
      readonly code: WorkspaceErrorCode;
      readonly message: string;
    };
