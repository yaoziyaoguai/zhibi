// 执笔（Zhibi）v4.0 核心深模块与跨进程 RPC 完整类型契约（零第三方类型外泄）

/** UTF-16 code unit 半开区间 [from, to)，与 CodeMirror 6 文档偏移 1:1 对齐 */
export interface Utf16Range {
  readonly from: number;
  readonly to: number;
}

/** CodeMirror 6 ChangeSet.toJSON() 序列化结构 */
export type SerializedChangeSet = ReadonlyArray<number | ReadonlyArray<number | string>>;

export interface OpenChapterProposalEnvelope {
  chapterId: string;
  clientOpId: string;
  baseRevision: number;
  changes: SerializedChangeSet;
}

export type ScrapOperation =
  | { op: "stash"; clipId: string; text: string; note?: string }
  | { op: "consume_restored"; clipId: string };

export interface DraftSyncInput {
  chapterId: string;
  clientOpId: string;
  baseRevision: number;
  changes: SerializedChangeSet;
  appliedProposalIds?: string[];
  revertedProposalIds?: string[];
  scrapOps?: ReadonlyArray<ScrapOperation>;
}

export interface RevisionConflict {
  chapterId: string;
  clientBaseRevision: number;
  serverRevision: number;
  externalChangesSinceBase: SerializedChangeSet | null;
  serverContent: string;
}

export type DraftSyncResult =
  | { ok: true; revision: number }
  | { ok: false; conflict: RevisionConflict };

export interface BookMetaView {
  id: string;
  title: string;
  worldCharter: string;
  dirtyFromChapterSeq: number | null;
}

export type PovMode = "third_limited" | "first_person" | "omniscient";
export type ChapterStatus = "draft" | "sealed";

export interface ChapterListItem {
  id: string;
  volumeId: string;
  seqNum: number;
  relMdPath: string;
  title: string;
  povEntityId: string | null;
  povMode: PovMode;
  activeStyleId: string | null;
  status: ChapterStatus;
  revision: number;
  charCountU16: number;
  isSummaryStale: boolean;
}

export interface ChapterDetailView extends ChapterListItem {
  content: string;
  contentHashHex: string;
  indexedRevision: number;
  lastClientOpId: string | null;
  summary120: string | null;
  diagnostics: GateDiagnosticUtf16[];
}

export interface VolumeArcStep {
  phase: "qi" | "cheng" | "zhuan" | "he";
  title: string;
  fromChapterSeq: number;
  toChapterSeq: number;
  goalSummary: string;
  hook: string;
}

export interface VolumeView {
  id: string;
  seqNum: number;
  title: string;
  braindumpText: string;
  arcSteps: VolumeArcStep[];
}

export interface VolumeInput {
  id?: string;
  seqNum: number;
  title: string;
  braindumpText?: string;
  arcSteps?: VolumeArcStep[];
}

export interface VolumeActDigestView {
  volumeId: string;
  fromChapterSeq: number;
  toChapterSeq: number;
  digest300: string;
  isStale: boolean;
}

export interface VolumeDigestView {
  volumeId: string;
  digest600: string;
  sourceHashHex: string;
  isStale: boolean;
}

export type PlotThreadKind = "main" | "artifact" | "subplot" | "foreshadow";
export type BeatStatus = "planned" | "drafting" | "sealed";

export interface PlotThreadInput {
  id?: string;
  volumeId: string;
  name: string;
  kind: PlotThreadKind;
  dropoutWarnChapters?: number;
}

export interface BeatInput {
  chapterId: string;
  threadId: string;
  summary: string;
  status?: BeatStatus;
}

export interface PlotMatrixView {
  volume: VolumeView;
  chapters: ChapterListItem[];
  threads: ReadonlyArray<{
    id: string;
    volumeId: string;
    name: string;
    kind: PlotThreadKind;
    dropoutWarnChapters: number;
  }>;
  beats: ReadonlyArray<{
    id: string;
    chapterId: string;
    threadId: string;
    summary: string;
    status: BeatStatus;
  }>;
}

export interface ForeshadowView {
  id: string;
  threadId: string | null;
  plantedCh: number;
  dueFromCh: number;
  dueToCh: number;
  resolvedCh: number | null;
  description: string;
}

export interface ForeshadowInput {
  id?: string;
  threadId?: string | null;
  plantedCh: number;
  dueFromCh: number;
  dueToCh: number;
  resolvedCh?: number | null;
  description: string;
}

export type CodexEntityKind = "character" | "faction" | "artifact" | "location" | "rule";
export type CodexEntityLifecycle = "active" | "incapacitated" | "dead" | "destroyed" | "sealed_away";

export interface VoiceProfile {
  catchphrases: string[];
  addressTerms: Record<string, string>;
  avgSentenceCharsTarget?: number;
  toneDirectives: string;
}

export interface CodexEntityView {
  id: string;
  kind: CodexEntityKind;
  name: string;
  aliases: string[];
  allowSubstring: boolean;
  excludePatterns: string[];
  isReservedProtagonist: boolean;
  tokenWeight: number;
  voiceProfile: VoiceProfile | null;
  activeProgression: {
    id: string;
    effectiveChapter: number;
    lifecycle: CodexEntityLifecycle;
    stateSummary: string;
    visibilityScope: "public" | "restricted";
    knownByEntityIds: string[];
    hiddenTruth: string | null;
    spoilerCanaryTerms: string[];
    actingDirective: string | null;
    unlockChapter: number | null;
    sourceChapterId: string | null;
    isStale: boolean;
  } | null;
  hasLockedSpoilerAtSlice: boolean;
}

export interface CodexEntityInput {
  id?: string;
  kind: CodexEntityKind;
  name: string;
  aliases?: string[];
  allowSubstring?: boolean;
  excludePatterns?: string[];
  isReservedProtagonist?: boolean;
  tokenWeight?: number;
  voiceProfile?: VoiceProfile | null;
}

export interface CodexProgressionInput {
  id?: string;
  entityId: string;
  effectiveChapter: number;
  lifecycle?: CodexEntityLifecycle;
  stateSummary: string;
  visibilityScope?: "public" | "restricted";
  knownByEntityIds?: string[];
  hiddenTruth?: string | null;
  spoilerCanaryTerms?: string[];
  actingDirective?: string | null;
  unlockChapter?: number | null;
  sourceChapterId?: string | null;
}

export interface EntityRelationInput {
  id?: string;
  fromEntityId: string;
  toEntityId: string;
  relationKind: string;
  label: string;
  cascadeTrigger?: boolean;
  validFromCh: number;
  validToCh?: number | null;
}

export interface TemporalGraphPayload {
  nodes: ReadonlyArray<{
    entityId: string;
    name: string;
    kind: CodexEntityKind;
    tokenWeight: number;
    x: number | null;
    y: number | null;
    progressions: ReadonlyArray<{
      effectiveChapter: number;
      lifecycle: CodexEntityLifecycle;
      stateSummary: string;
      hasLockedSpoiler: boolean;
    }>;
  }>;
  edges: ReadonlyArray<{
    id: string;
    fromEntityId: string;
    toEntityId: string;
    relationKind: string;
    label: string;
    cascadeTrigger: boolean;
    validFromCh: number;
    validToCh: number | null;
  }>;
}

export interface HeatmapMatrixPayload {
  fromSeq: number;
  toSeq: number;
  rows: ReadonlyArray<{
    entityId: string;
    name: string;
    kind: CodexEntityKind;
    cells: ReadonlyArray<{
      chapterSeq: number;
      mentions: number;
      speakingLines: number;
      isKeyEvent: boolean;
    }>;
    trailingDropoutChapters: number;
  }>;
}

export interface StylometryBlueprint {
  medianSentenceChars: number;
  shortClauseRatioUnder10: number;
  dialogueRatio: number;
  maxAdverbDensityPer1k: number;
}

export interface SceneStyleExemplars {
  action?: string;
  dialogue?: string;
  atmosphere?: string;
}

export interface StyleProfileView {
  id: string;
  name: string;
  fewShotSamples: string;
  sceneExemplars: SceneStyleExemplars;
  stylometryTarget: StylometryBlueprint | null;
  directives: string;
  bannedTerms: string[];
}

export interface StyleProfileInput {
  id?: string;
  name: string;
  fewShotSamples: string;
  sceneExemplars?: SceneStyleExemplars;
  stylometryTarget?: StylometryBlueprint | null;
  directives: string;
  bannedTerms?: string[];
}

export type PlatformRedactionScope = "all" | "qidian" | "fanqie" | "jjwxc";

export interface RedactionRuleView {
  id: string;
  term: string;
  replacement: string;
  platformScope: PlatformRedactionScope;
}

export interface RedactionRuleInput {
  id?: string;
  term: string;
  replacement: string;
  platformScope?: PlatformRedactionScope;
}

export interface ScrapyardClipView {
  id: string;
  sourceChapterId: string;
  sourceRevision: number;
  text: string;
  note: string | null;
  createdAt: number;
}

export interface SearchHitUtf16 {
  chapterId: string;
  chapterSeq: number;
  chapterTitle: string;
  revision: number;
  paragraphId: string;
  paragraphOrd: number;
  matchSource: "prose_fts" | "coref_shadow" | "sealed_event";
  rangeInChapter: Utf16Range;
  snippet: string;
  bm25Score: number;
}

export interface GateDiagnosticUtf16 {
  id: string;
  tier: "L0_lexical" | "L1_semantic";
  kind: "fact_conflict" | "pov_breach" | "banned_slop" | "platform_sensitive";
  severity: "warning" | "error";
  paragraphId: string;
  range: Utf16Range;
  matchedText: string;
  message: string;
  relatedEntityId?: string;
  suggestedReplacement?: string;
}

export type SkillMountScope = "builtin" | "global" | "book";
export type SkillViewKind = "writer" | "reader" | "omniscient" | "seal";
export type SkillBranchId = "A" | "B" | `persona:${string}`;
export type SkillOutputKind =
  | "answer"
  | "prose_patch"
  | "beat_matrix"
  | "plot_options"
  | "critique_cards"
  | "retcon_audit"
  | "seal_bundle";

export interface SkillDescriptor {
  id: string;
  name: string;
  description: string;
  scope: SkillMountScope;
  sourceHash: string | null;
  approved: boolean;
  viewKind: SkillViewKind;
  outputKind: SkillOutputKind;
  requiresTools: boolean;
  minContextWindow: number;
}

export interface ContextTrace {
  runId: string;
  skillId: string;
  cacheFamily: `${string}:${SkillViewKind}`;
  chapterId: string | null;
  atRevision: number | null;
  checkpointAnchorParagraphId: string | null;
  checkpointPageStartParagraphId: string | null;
  evictionTiersApplied: ReadonlyArray<1 | 2 | 3 | 4>;
  segmentTokenEstimates: {
    tools: number;
    book: number;
    styleAndVolume: number;
    chapterCheckpoint: number;
    volatileTurn: number;
    transcript: number;
    reservedOutput: number;
    hardInputBudget: number;
  };
  awakenedEntities: ReadonlyArray<{
    entityId: string;
    name: string;
    reason: "protagonist" | "pov" | "pinned" | "direct_mention" | "cascade_relation";
    effectiveChapter: number;
    spoilerShielded: boolean;
    epistemicBlindspotForPov: boolean;
  }>;
  droppedChunks: ReadonlyArray<{
    sourceKind: "cascade_entity" | "search_hit" | "style_sample" | "tool_result";
    sourceId: string;
    reason: "budget" | "spoiler_canary_stripped";
  }>;
}

export interface RunLogView {
  runId: string;
  skillId: string;
  skillSourceHash: string | null;
  chapterId: string | null;
  directive: string | null;
  answerText: string | null;
  trace: ContextTrace;
  createdAt: number;
}

export type ProposalStatus = "pending" | "accepted" | "discarded" | "superseded" | "conflicted" | "reverted";

export interface ModelScopedEditDraft {
  paragraphId: string;
  searchQuote?: string;
  replacement: string;
  rationale?: string;
}

export interface AnchoredTextEditUtf16 {
  paragraphId?: string;
  range: Utf16Range;
  originalText: string;
  replacement: string;
  rationale?: string;
}

export interface ProposalBaseView {
  id: string;
  runId: string;
  groupId: string | null;
  groupMode: "single" | "exclusive";
  schemaVersion: 1;
  status: ProposalStatus;
  revertInvalidatedByExternal: boolean;
  createdAt: number;
  resolvedAt: number | null;
}

export interface ProposalItemCheckable<TPayload> {
  itemId: string;
  accepted: boolean;
  payload: TPayload;
}

export type BeatMatrixItemPayload =
  | { itemKind: "arc_step"; volumeId: string; step: VolumeArcStep }
  | { itemKind: "thread_upsert"; thread: PlotThreadInput }
  | { itemKind: "beat_upsert"; beat: BeatInput };

export type RetconAuditItemPayload =
  | { itemKind: "entity_update"; entityId: string; beforeName: string; patch: Partial<CodexEntityInput> }
  | { itemKind: "progression_upsert"; progression: CodexProgressionInput }
  | { itemKind: "foreshadow_update"; foreshadow: ForeshadowInput }
  | {
      itemKind: "chapter_prose_patch";
      chapterId: string;
      chapterSeq: number;
      baseRevision: number;
      edits: ReadonlyArray<AnchoredTextEditUtf16>;
    };

export type SealBundleItemPayload =
  | { itemKind: "progression_new"; progression: CodexProgressionInput }
  | { itemKind: "relation_new"; relation: EntityRelationInput }
  | { itemKind: "foreshadow_resolve"; foreshadowId: string; resolvedCh: number }
  | { itemKind: "foreshadow_plant"; foreshadow: ForeshadowInput }
  | { itemKind: "beat_mark_sealed"; chapterId: string; threadId: string }
  | { itemKind: "event_extract"; normalizedEvent: string; entityIds: string[]; paragraphId?: string };

export type ProposalView =
  | (ProposalBaseView & {
      kind: "prose_patch";
      chapterId: string;
      baseRevision: number;
      payload: {
        mode: "replace_range" | "insert_at_cursor" | "append_chapter";
        edits: ReadonlyArray<AnchoredTextEditUtf16>;
        summaryNote: string;
      };
      items: readonly [];
    })
  | (ProposalBaseView & {
      kind: "beat_matrix";
      chapterId: null;
      baseRevision: null;
      payload: { volumeId: string; rationale: string };
      items: ReadonlyArray<ProposalItemCheckable<BeatMatrixItemPayload>>;
    })
  | (ProposalBaseView & {
      kind: "plot_options";
      groupId: string;
      groupMode: "exclusive";
      chapterId: string | null;
      baseRevision: null;
      payload: {
        optionKey: "A" | "B" | "C";
        headline: string;
        riskAndPayoff: string;
        beatsToUpsert: ReadonlyArray<BeatInput>;
        foreshadowsToUpsert: ReadonlyArray<ForeshadowInput>;
      };
      items: readonly [];
    })
  | (ProposalBaseView & {
      kind: "critique_cards";
      chapterId: string;
      baseRevision: number;
      payload: {
        cards: ReadonlyArray<{
          personaId: "veteran_qidian" | "binge_chaser" | "nitpick_editor";
          personaName: string;
          verdict: "hooked" | "confused" | "drop_risk";
          anchorRange?: Utf16Range;
          anchorQuote?: string;
          critique: string;
          suggestedDirection: string;
        }>;
      };
      items: readonly [];
    })
  | (ProposalBaseView & {
      kind: "retcon_audit";
      chapterId: string | null;
      baseRevision: number | null;
      payload: { auditSummary: string; impactedChapterIds: string[] };
      items: ReadonlyArray<ProposalItemCheckable<RetconAuditItemPayload>>;
    })
  | (ProposalBaseView & {
      kind: "seal_bundle";
      chapterId: string;
      baseRevision: number;
      payload: { draftSummary120: string; gateCleanAtSeal: boolean };
      items: ReadonlyArray<ProposalItemCheckable<SealBundleItemPayload>>;
    });

export type SupportedWireApi =
  | "anthropic-messages"
  | "openai-completions"
  | "openai-responses"
  | "openai-codex-responses"
  | "azure-openai-responses"
  | "google-generative-ai"
  | "google-vertex"
  | "bedrock-converse-stream"
  | "mistral-conversations";

export type ZhibiThinkingLevel = "off" | "minimal" | "low" | "medium" | "high" | "xhigh" | "max";

export interface ModelCapabilities {
  supportsTools: boolean;
  supportsReasoning: boolean;
  supportsJsonSchemaSampling: boolean;
  supportsPromptCache: boolean;
  contextWindow: number;
  maxOutputTokens: number;
}

export interface OpenAiCompatOverrides {
  supportsStore?: boolean;
  supportsDeveloperRole?: boolean;
  maxTokensField?: "max_tokens" | "max_completion_tokens";
  thinkingFormat?: "openai" | "deepseek" | "qwen" | "qwen-chat-template" | "zai" | "openrouter" | "chat-template";
  requiresReasoningContentOnAssistantMessages?: boolean;
  supportsReasoningEffort?: boolean;
  supportsStrictMode?: boolean;
  promptCacheKeyMode?: "auto" | "enabled" | "disabled";
  sendSessionAffinityHeaders?: boolean;
  sessionAffinityFormat?: "openai" | "openai-nosession" | "openrouter";
  chatTemplateKwargs?: Record<string, string | number | boolean | null>;
}

export interface ModelSpec {
  profileId: string;
  providerId: string;
  modelId: string;
  displayName: string;
  api: SupportedWireApi;
  baseUrl: string;
  customHeaders?: Readonly<Record<string, string>>;
  capabilities: ModelCapabilities;
  thinkingLevel?: ZhibiThinkingLevel;
  temperature?: number;
  cacheRetention?: "none" | "short" | "long";
  pricingPerMillionUsd?: {
    input: number;
    output: number;
    cacheRead: number;
    cacheWrite: number;
  };
  extraSamplingParams?: Readonly<Record<string, string | number | boolean>>;
  openaiCompat?: OpenAiCompatOverrides;
}

export interface LlmToolDeclaration {
  name: string;
  description: string;
  parametersJsonSchema: Record<string, unknown>;
  strictJsonSchema?: "prefer";
}

export interface OpaqueTurn {
  readonly __brand: "OpaqueTurn";
  readonly text: string;
  readonly toolCalls: ReadonlyArray<{
    id: string;
    name: string;
    args: Record<string, unknown>;
    argumentsError?: string;
  }>;
}

export interface TokenAndCacheUsage {
  inputTokens: number;
  outputTokens: number;
  reasoningTokens?: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  totalTokens: number;
  estimatedCostUsd: number;
}

export interface ToolExecutionResult {
  toolCallId: string;
  toolName: string;
  contentText: string;
  isError: boolean;
}

export type LlmStreamDelta =
  | { type: "thinking_delta"; text: string }
  | { type: "text_delta"; text: string }
  | { type: "tool_call_delta"; callId: string; toolName: string; argsJsonDelta: string }
  | { type: "turn_complete"; turn: OpaqueTurn; stopReason: "stop" | "length" | "toolUse"; usage: TokenAndCacheUsage };

export interface CacheAlignedLlmRequest {
  model: ModelSpec;
  cacheFamily: `${string}:${SkillViewKind}`;
  segments: ReadonlyArray<{
    id: "book" | "style_and_volume" | "chapter_checkpoint" | "volatile_turn";
    text: string;
    stability: "book" | "chapter" | "volatile";
  }>;
  tools: LlmToolDeclaration[];
  transcript: ReadonlyArray<{ assistant: OpaqueTurn; toolResults: ToolExecutionResult[] }>;
}

export interface LlmPort {
  stream(
    req: CacheAlignedLlmRequest,
    ctx: {
      runId: string;
      apiKey: string;
      disableContinuation?: boolean;
      ttftTimeoutMs?: number;
      idleChunkTimeoutMs?: number;
      signal: AbortSignal;
    },
  ): AsyncIterable<LlmStreamDelta>;
}

export type SkillRunEvent =
  | { type: "context_compiled"; trace: ContextTrace }
  | { type: "thinking_delta"; branch: SkillBranchId; text: string }
  | { type: "text_delta"; branch: SkillBranchId; text: string }
  | { type: "proposal_prose_delta"; branch: SkillBranchId; editIndex: number; textDelta: string }
  | { type: "tool_call"; name: string; argsPreview: string }
  | { type: "proposal_created"; proposal: ProposalView }
  | { type: "answer_ready"; runId: string; text: string }
  | { type: "usage"; branch: SkillBranchId; usage: TokenAndCacheUsage }
  | { type: "failed"; error: SkillRunError }
  | { type: "done" };

export type SkillRunError = {
  code:
    | "SKILL_NOT_FOUND"
    | "SKILL_MANIFEST_INVALID"
    | "SKILL_NOT_APPROVED"
    | "MODEL_CAPABILITY_MISMATCH"
    | "CONTEXT_BUDGET_EXCEEDED"
    | "REVISION_AHEAD"
    | "SPOILER_EGRESS_BLOCKED"
    | "TOOL_BUDGET_EXHAUSTED"
    | "OUTPUT_CONTRACT_VIOLATION"
    | "MISSING_API_KEY"
    | "PROVIDER_TIMEOUT"
    | "PROVIDER_ERROR"
    | "ABORTED"
    | "ENGINE_DISCONNECTED";
  detail: string;
  spoilerMeta?: { entityId: string; matchedCanary: string; segmentId: string };
};

export interface SkillInvokeInput {
  skillId: string;
  chapterId?: string;
  atRevision?: number;
  cursorOffsetU16?: number;
  selection?: Utf16Range;
  pinnedEntityIds?: string[];
  directive?: string;
  model: ModelSpec;
  branchLabel?: SkillBranchId;
}

export interface SkillRunHandle {
  readonly runId: string;
  readonly events: AsyncIterable<SkillRunEvent>;
  steer(correctiveDirective: string): SkillRunHandle;
  abort(): void;
}

export interface BackgroundJobView {
  jobId: string;
  kind: "import_manuscript" | "batch_audit";
  status: "running" | "paused" | "completed" | "failed" | "cancelled";
  cursorChapterSeq: number;
  totalChapters: number;
  spentUsd: number;
  budgetUsd: number | null;
  errorDetail: string | null;
  updatedAt: number;
}

export type AsyncJobEvent =
  | { type: "progress"; completedChapters: number; totalChapters: number; spentUsd: number }
  | { type: "paused"; reason: "USER" | "BUDGET_REACHED" | "PROVIDER_RATE_LIMIT" }
  | { type: "completed" }
  | { type: "failed"; detail: string };

export interface AsyncJobHandle {
  readonly jobId: string;
  readonly events: AsyncIterable<AsyncJobEvent>;
  pause(): void;
  resume(): void;
  cancel(): void;
}

export type WorkspaceEvent =
  | { type: "diagnostics_updated"; chapterId: string; revision: number; diagnostics: GateDiagnosticUtf16[] }
  | { type: "chapters_updated_by_proposal"; chapterIds: string[]; proposalId: string }
  | {
      type: "external_imported";
      chapterIds: string[];
      codexChanged: boolean;
      outlineChanged: boolean;
      stylesChanged: boolean;
    }
  | { type: "external_import_error"; relPath: string; line?: number; column?: number; reason: string }
  | { type: "dirty_watermark_changed"; dirtyFromChapterSeq: number | null }
  | { type: "outbox_error"; relPath: string; error: string };

export type ProposalResolveResult =
  | {
      ok: true;
      updatedChapterRevisions?: Record<string, number>;
      downstreamImpactedChapters?: ReadonlyArray<{ chapterId: string; chapterSeq: number; entityIds: string[] }>;
    }
  | {
      ok: false;
      reason:
        | "ALREADY_RESOLVED"
        | "REQUIRES_CM6_DRAFT_SYNC"
        | "MISSING_OPEN_CHAPTER_ENVELOPE"
        | "STALE_CONFLICT";
      conflictChapterId?: string;
    };

export type ProposalRevertResult =
  | { ok: true }
  | { ok: false; reason: "NOT_ACCEPTED" | "INVALIDATED_BY_EXTERNAL_GIT" | "STATE_DRIFT" };

export interface BookWorkspaceKernel {
  readonly book: {
    getMeta(): BookMetaView;
    updateMeta(input: { title?: string; worldCharter?: string; clearDirtyWatermark?: boolean }): void;
    resolveQuarantine(input: {
      relPath: string;
      strategy: "retry_import" | "overwrite_disk_with_db";
    }): { ok: true } | { ok: false; error: string };
  };

  readonly drafts: {
    sync(input: DraftSyncInput): DraftSyncResult;
    reconnectHandshake(
      openChapters: ReadonlyArray<{ chapterId: string; ackedRevision: number }>,
    ): Record<string, { revision: number; lastClientOpId: string | null; contentHashHex: string }>;
    getChapter(chapterId: string): ChapterDetailView;
    auditDirtyParagraphs(input: {
      chapterId: string;
      paragraphIds?: string[];
      model: ModelSpec;
    }): Promise<GateDiagnosticUtf16[]>;
  };

  readonly chapters: {
    list(): ChapterListItem[];
    create(input: { volumeId: string; title: string; povEntityId?: string }): ChapterListItem;
    setMeta(input: {
      chapterId: string;
      title?: string;
      povEntityId?: string | null;
      povMode?: PovMode;
      activeStyleId?: string | null;
    }): void;
    acknowledgeMinorEdit(chapterId: string): { dirtyFromChapterSeq: number | null };
  };

  readonly codex: {
    listEntities(atChapterSeq?: number): CodexEntityView[];
    upsertEntity(input: CodexEntityInput): { entityId: string };
    addProgression(input: CodexProgressionInput): {
      progressionId: string;
      canaryPublicHitsWarning: ReadonlyArray<{ term: string; publicHitCount: number }>;
    };
    upsertRelation(input: EntityRelationInput): { relationId: string };
    saveGraphLayout(positions: ReadonlyArray<{ entityId: string; x: number; y: number }>): void;
    getTemporalGraph(): Promise<TemporalGraphPayload>;
    getAppearanceHeatmap(range: { fromSeq: number; toSeq: number }): Promise<HeatmapMatrixPayload>;
  };

  readonly outline: {
    listVolumes(): VolumeView[];
    getVolume(volumeId: string): VolumeView;
    upsertVolume(input: VolumeInput): { volumeId: string };
    getVolumeDigest(volumeId: string): VolumeDigestView | null;
    listVolumeActDigests(volumeId: string): VolumeActDigestView[];
    getPlotMatrix(volumeId: string): PlotMatrixView;
    upsertThread(input: PlotThreadInput): { threadId: string };
    upsertBeat(input: BeatInput): { beatId: string };
    listForeshadows(): ForeshadowView[];
    upsertForeshadow(input: ForeshadowInput): { foreshadowId: string };
  };

  readonly styles: {
    listProfiles(): StyleProfileView[];
    upsertProfile(input: StyleProfileInput): { styleId: string };
    computeStylometry(sampleText: string): StylometryBlueprint;
    listRedactionRules(): RedactionRuleView[];
    upsertRedactionRule(input: RedactionRuleInput): { ruleId: string };
  };

  readonly scrapyard: {
    list(chapterId?: string): ScrapyardClipView[];
  };

  readonly search: {
    queryManuscript(query: string, opts?: { upToChapterSeq?: number; limit?: number }): Promise<SearchHitUtf16[]>;
  };

  readonly skills: {
    list(filter?: { scope?: SkillMountScope; model?: ModelCapabilities }): SkillDescriptor[];
    listRuns(opts?: { chapterId?: string; limit?: number }): RunLogView[];
    approveExternal(
      skillPath: string,
      grants: ReadonlyArray<"view:reader" | "view:writer">,
    ): Promise<{ skillHash: string }>;
    invoke(input: SkillInvokeInput): SkillRunHandle;
  };

  readonly proposals: {
    listPending(chapterId?: string): ProposalView[];
    resolve(input: {
      proposalId: string;
      action: "accept" | "discard";
      acceptedItemIds?: string[];
      summaryOverride120?: string;
      openChapterEnvelopes?: ReadonlyArray<OpenChapterProposalEnvelope>;
    }): ProposalResolveResult;
    revert(proposalId: string): ProposalRevertResult;
  };

  readonly jobs: {
    listIncompleteJobs(): BackgroundJobView[];
    resumeJob(jobId: string): AsyncJobHandle;
    importManuscript(input: {
      sourcePath: string;
      encoding?: "auto" | "utf-8" | "gb18030";
      chapterRegex?: string;
      sealMode: "deterministic_only" | "summaries" | "full_codex";
      budgetUsd?: number;
    }): AsyncJobHandle;
    exportManuscript(input: {
      chapterIds: string[];
      target: "clipboard_qidian" | "clipboard_fanqie" | "txt" | "docx" | "epub";
      applyRedaction: boolean;
    }): Promise<{ exportedText?: string; outputPath?: string; redactedCount: number }>;
  };

  subscribe(listener: (event: WorkspaceEvent) => void): () => void;
  close(): Promise<void>;
}

export type PromisifyMember<M> = M extends (...args: infer A) => infer R
  ? [R] extends [Promise<unknown> | SkillRunHandle | AsyncJobHandle | (() => void)]
    ? M
    : (...args: A) => Promise<R>
  : { [K in keyof M]: PromisifyMember<M[K]> };

export type BookWorkspaceClient = {
  [K in keyof BookWorkspaceKernel]: K extends "drafts"
    ? PromisifyMember<BookWorkspaceKernel["drafts"]> & {
        flushAck(chapterId: string): Promise<number>;
      }
    : PromisifyMember<BookWorkspaceKernel[K]>;
};

// ─── AppShell 跨书壳层与云端密钥托管最小契约（Main ↔ Preload ↔ Renderer） ───
export interface RecentBookEntry {
  bookDir: string;
  title: string;
  lastOpenedAt: number;
}

export interface ModelProfileSummary {
  spec: ModelSpec;
  hasStoredApiKey: boolean;
}

export interface AppShellState {
  activeBookDir: string | null;
  recentBooks: RecentBookEntry[];
  modelProfiles: ModelProfileSummary[];
  activeProfileId: string;
  keyStorageSecure: boolean;
  keyStorageBackend: string;
}

export interface AppShellApi<TPort = unknown> {
  getState(): Promise<AppShellState>;
  pickDirectory(): Promise<string | null>;
  createBook(input: { bookDir: string; title: string; worldCharter?: string }): Promise<AppShellState>;
  openBook(bookDir: string): Promise<AppShellState>;
  upsertModelProfile(input: { spec: ModelSpec; plainApiKey?: string }): Promise<AppShellState>;
  deleteApiKey(profileId: string): Promise<AppShellState>;
  setActiveModelProfile(profileId: string): Promise<AppShellState>;
  onWorkspacePort(listener: (port: TPort, bookDir: string) => void): () => void;
}
