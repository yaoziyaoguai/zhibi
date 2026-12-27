import type {
  BookChapterDocument,
  BookDiagnosticEntry,
  BookEntityDocument,
  BookFact,
  BookPoint,
  BookPovSpec,
  BookQuoteRef,
  BookVolumeItem,
} from "@zhibi/book";

export type NarrativeChapter = Pick<BookChapterDocument,
  "id" | "volumeId" | "order" | "body" | "pov" | "worldAsOf" | "povChanges" | "fileHashHex" | "hasOrderConflict"
> & Partial<Pick<BookChapterDocument, "title" | "note" | "diagnostics">>;

export interface NarrativeSnapshot {
  readonly volumes: readonly Pick<BookVolumeItem, "id" | "index">[];
  readonly chapters: readonly NarrativeChapter[];
  readonly entities: readonly (Pick<BookEntityDocument, "id" | "facts"> & Partial<Pick<BookEntityDocument, "name" | "aliases" | "diagnostics">>)[];
  readonly diagnostics: readonly BookDiagnosticEntry[];
  /** 例如提纲里的私有伏笔记事；仅供拦截，绝不构造请求材料。 */
  readonly privateNotes?: readonly string[];
}

export type NarrativeTarget =
  | { readonly kind: "discussion" }
  | { readonly kind: "new"; readonly volumeId: string; readonly pov: BookPovSpec | null; readonly worldAsOf: BookPoint | null }
  | { readonly kind: "chapter"; readonly chapterId: string }
  | { readonly kind: "position"; readonly chapterId: string; readonly offsetU16: number };

export interface TextRange {
  readonly fromU16: number;
  readonly toU16: number;
}

export interface NarrativePosition {
  readonly volumeIndex: number;
  /** null 表示卷末拟插入章，或空书起点（volumeIndex 为 -1）。 */
  readonly chapterOrder: number | null;
  readonly chapterId: string | null;
  readonly offsetU16: number;
}

export interface QuoteEvidence {
  readonly ref: BookQuoteRef;
  readonly fileHashHex: string;
  readonly range: TextRange;
}

/** 自动取材只有候选资格。public 保留给显式授权，两者都不覆盖时点和受限范围。 */
export type SceneObservation = { readonly evidence: QuoteEvidence } & (
  | { readonly audience: "scene" | "public" }
  | { readonly audience: "inferred"; readonly restricted: boolean }
);

export interface VisibleFact {
  readonly entityId: string;
  readonly fact: BookFact;
  readonly evidence: QuoteEvidence | null;
}

export type NarrativeDiagnosticCode =
  | "target-unavailable" | "ambiguous-order" | "unresolved-scene" | "unresolved-point"
  | "invalid-range" | "selection-crosses-boundary" | "invalid-book-evidence"
  | "unresolved-source" | "stale-source" | "contradictory-slot"
  | "locked-material" | "outside-reader-range" | "outside-world-range" | "unverified-visibility"
  | "blind-review" | "invalid-tool-turn" | "unavailable-tool-query" | "budget";

export interface NarrativeDiagnostic {
  readonly code: NarrativeDiagnosticCode;
  readonly sourceId?: string;
  readonly chapterId?: string;
  readonly entityId?: string;
  readonly factId?: string;
  readonly range?: TextRange;
  readonly diagnosticPath?: string;
}

interface LocalResult {
  readonly diagnostics: readonly NarrativeDiagnostic[];
}

export type ViewResult = ({
  readonly kind: "ready";
  readonly reading: NarrativePosition;
  readonly world: NarrativePosition;
  readonly pov: BookPovSpec | null;
  readonly facts: readonly VisibleFact[];
  /** 当前视角与时点可豁免批注字面量的规范化专名，不授予原文引用权限。 */
  readonly publicTerms: ReadonlySet<string>;
} & LocalResult) | ({ readonly kind: "blocked" } & LocalResult);

export type SelectionResult = ({ readonly kind: "ready"; readonly segments: readonly TextRange[] } & LocalResult)
  | ({ readonly kind: "blocked" } & LocalResult);

interface SourceOptions {
  readonly id: string;
  readonly priority?: number;
  readonly required?: boolean;
}

export type NarrativeTextSource = SourceOptions & {
  readonly role: "decision" | "history" | "review" | "style" | "premise";
  readonly text: string;
};

export type NarrativeQuoteSource = SourceOptions & {
  readonly role: "context" | "search" | "style-example" | "voice-example" | "state-evidence" | "tool-result";
  readonly evidence: QuoteEvidence;
};

export interface VisibleSpanSegment {
  readonly visibleFrom: number;
  readonly visibleTo: number;
  readonly originalFrom: number;
  readonly originalTo: number;
}

export interface VisibleTextProjection {
  readonly visibleText: string;
  readonly segments: readonly VisibleSpanSegment[];
  readonly toOriginalRange: (visibleFrom: number, visibleTo: number) => TextRange | null;
}

export interface CandidateOrigin {
  readonly chapterId: string;
  readonly fileHashHex: string;
  /** 当初授权重写的范围与该稿仍保留的原句，均为正式版上的坐标。 */
  readonly range: TextRange;
  readonly retained?: readonly TextRange[];
}

export type TaskObject =
  | { readonly kind: "chapter"; readonly chapterId: string; readonly fileHashHex: string; readonly range: TextRange; readonly text: string }
  | { readonly kind: "candidate"; readonly versionId: string; readonly body: string; readonly range: TextRange; readonly text: string;
      readonly origin?: CandidateOrigin };

export type TaskObjectLabel = "候选 A" | "候选 B" | "正式基稿" | "另写底稿";

export type NarrativeSource = NarrativeTextSource | NarrativeQuoteSource | (SourceOptions & {
  readonly role: "task-object";
  readonly object: TaskObject;
  readonly label?: TaskObjectLabel;
});

export interface NarrativeToolCall {
  readonly id: string;
  readonly query: string;
}

export interface NarrativeToolTurn {
  readonly calls: readonly NarrativeToolCall[];
  readonly results: readonly { readonly id: string; readonly sources: readonly NarrativeQuoteSource[] }[];
}

export interface CompileInput {
  readonly snapshot: NarrativeSnapshot;
  readonly target: NarrativeTarget;
  readonly intent: "discuss" | "draft" | "revise" | "review";
  /** 受信的每意图固定说明，不得拼接书稿或过去的请求。 */
  readonly system: string;
  readonly instruction: string;
  readonly sources: readonly NarrativeSource[];
  readonly observations?: readonly SceneObservation[];
  readonly tools?: boolean;
  readonly turns?: readonly NarrativeToolTurn[];
  readonly reviewMode?: "blind" | "continuity";
  /** 本次不自动加入的事实材料 ID：fact:<entityId>:<factId>。不改变可见性。 */
  readonly omit?: readonly string[];
  readonly budget?: { readonly maxCharacters?: number; readonly maxTokens?: number };
}

export interface ApprovedToolTurn {
  readonly calls: readonly NarrativeToolCall[];
  readonly results: readonly { readonly id: string; readonly text: string }[];
}

// 仅有编译器能签发结构相同的普通对象；展开该对象不会保留名义类型。
declare class ApprovedRequest {
  private readonly compiled: true;
  readonly system: string;
  readonly prompt: string;
  readonly tools: boolean;
  readonly turns: readonly ApprovedToolTurn[];
}

export type { ApprovedRequest };

export interface MaterialEntry {
  readonly id: string;
  readonly label?: TaskObjectLabel;
  readonly role: NarrativeSource["role"] | "system" | "instruction" | "fact" | "tool-query";
  readonly state: "included" | "omitted" | "blocked";
  readonly reason?: NarrativeDiagnosticCode;
  readonly chapterId?: string;
  readonly fileHashHex?: string;
  readonly range?: TextRange;
  readonly entityId?: string;
  readonly factId?: string;
  readonly text?: string;
}

export type CompileResult = ({ readonly kind: "approved"; readonly request: ApprovedRequest } | { readonly kind: "blocked" })
  & LocalResult & { readonly manifest: readonly MaterialEntry[] };

export interface LorebookTriggerConfig {
  readonly keywords?: readonly string[];
  readonly secondaryKeys?: readonly string[];
  readonly group?: string;
  readonly sticky?: number;
  readonly constant?: boolean;
  readonly priority?: number;
  readonly relatedEntityIds?: readonly string[];
}

export interface LorebookCandidateEntry {
  readonly entityId: string;
  readonly name: string;
  readonly aliases?: readonly string[];
  readonly trigger?: LorebookTriggerConfig;
  readonly estimatedChars: number;
}
