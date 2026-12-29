import type { BookPoint, BookPovSpec, BookQuoteRef } from "@zhibi/book/client";
import type { CreativeLens, DiscussionExpertise } from "./creative-lenses.js";
import type {
  ChapterBeatPlan,
  ChapterStateUpdate,
  DirectorDraftResult,
  DirectorProgressEvent,
  DirectorRefineMode,
  HitNovelDna,
  StoryDirectorBlueprint,
  WebNovelChannel,
} from "./webnovel-director-contract.js";

export type {
  BlueprintDriftNotice,
  BlueprintEntityKind,
  BlueprintEntitySeed,
  ChapterAuthorNote,
  ChapterBeatPlan,
  ChapterStateUpdate,
  DirectorDraftCheckpoint,
  DirectorDraftProgress,
  DirectorDraftResult,
  DirectorModelRouting,
  DirectorProgressEvent,
  DirectorRefineMode,
  FoldedMutableState,
  HitNovelDna,
  MutableStateCategory,
  SceneBeatItem,
  SceneBeatPhase,
  StoryDirectorBlueprint,
  TitleSynopsisCandidate,
  VolumeArcStage,
  WebNovelChannel,
  WebNovelChannelPreset,
} from "./webnovel-director-contract.js";
export {
  buildUntitledBookFolderName,
  computeRemainingCountdownHint,
  countWebNovelWords,
  detectBlueprintDrift,
  displayDirectorBookTitle,
  foldMutableStateLedger,
  formatChineseChapterNumber,
  getWebNovelChannelPreset,
  inheritChapterNumbering,
  normalizeMutableSlot,
  parentDirectoryOf,
  parseCountdownHours,
  resolveDirectorProfileIds,
  scrubSampleProperNouns,
  suggestSubfolderBookDir,
  WEB_NOVEL_CHANNEL_PRESETS,
} from "./webnovel-director-contract.js";

export interface ExactSpan {
  readonly from: number;
  readonly to: number;
  readonly quote: string;
  readonly prefix: string;
  readonly suffix: string;
}

export interface OfficialTarget {
  readonly kind: "chapter";
  readonly chapterId: string;
  readonly title: string;
  readonly fileHashHex: string;
  readonly checkoutToken: string;
  readonly editSessionId: string;
  readonly editSeq: number;
  readonly span: ExactSpan | null;
  readonly cursor?: number;
}

export interface AppendTarget {
  readonly kind: "append";
  readonly volumeId: string;
  readonly volumeTitle: string;
  readonly title: string;
  readonly authorTitle?: true;
  readonly previous: { readonly chapterId: string; readonly title: string; readonly fileHashHex: string; readonly checkoutToken: string } | null;
}

export type WritingTarget = OfficialTarget | AppendTarget;
export type StudioIntent = "discuss" | "draft" | "revise" | "review";
export type ReviewMode = "blind" | "continuity" | "facts";
export const polishLabels = { vivid: "化平为奇", dialogue: "对白精修", senses: "五感扩写", plain: "去套话", style: "个人文风" } as const;
export type Polish = keyof typeof polishLabels;
export type RaceVariant = "action" | "subtext";
export type ReaderPersona = "retention" | "deduction" | "character";
export type ProseIssueKind =
  | "cliche_phrase"
  | "structural_template"
  | "action_repetition"
  | "explain_over_action"
  | "tail_moralizing"
  | "flat_telling";

export interface ProseIssue {
  readonly id: string;
  readonly kind: ProseIssueKind;
  readonly message: string;
  readonly suggestion: string;
  readonly span: ExactSpan;
}

export type HookArchetype =
  | "suspense_question"
  | "imminent_crisis"
  | "cognitive_reversal"
  | "temptation_secret"
  | "identity_glimpse";

export type FlatEndingKiller =
  | "sleep_rest"
  | "scenic_fade"
  | "summary_closure"
  | "low_tension_flat";

export type OpeningSlowIssue =
  | "worldbuilding_dump"
  | "wakeup_mirror_trope"
  | "static_scenery_lead";

export type PacingPhase = "suppress" | "payoff" | "transition";

export type NarrativeCraftMode =
  | "story_ignite"
  | "opening_grab"
  | "chapter_hook"
  | "plot_reversal"
  | "proactive_next";

export interface NarrativeRetentionDiagnosis {
  readonly hook: {
    readonly tier: "strong" | "moderate" | "flat";
    readonly score: number;
    readonly archetype?: HookArchetype;
    readonly killer?: FlatEndingKiller;
    readonly label: string;
    readonly advice: string;
    readonly tailSpan: ExactSpan | null;
  };
  readonly opening: {
    readonly tier: "gripping" | "steady" | "slow";
    readonly issue?: OpeningSlowIssue;
    readonly label: string;
    readonly advice: string;
    readonly openingSpan: ExactSpan | null;
  };
  readonly pacingPhase: PacingPhase;
}

export interface BlindGuessAlert {
  readonly level: "safe" | "fair_clue" | "leak_risk";
  readonly readerGuess: string;
  readonly matchedHint?: string;
}

export interface OpenThreadItem {
  readonly id: string;
  readonly note: string;
  readonly hasPublicPlant: boolean;
}

export interface SceneChoice {
  readonly pov?: BookPovSpec | null;
  readonly worldAsOf?: BookPoint;
  readonly styleId?: string;
}

export interface CandidateRef { readonly id: string; readonly version: number }
export interface DecisionRef { readonly topicId: string; readonly id: string; readonly version: number }

export interface PlotLine {
  readonly name: string;
  readonly relation: string;
  readonly choice: string;
  readonly consequence: string;
}

export interface PlotChapter {
  readonly title: string;
  readonly lines: readonly PlotLine[];
  readonly meeting: string;
  readonly seed: string;
  readonly scenes: readonly string[];
}

export interface AuthorPremise {
  readonly topicId: string;
  readonly messageId: string;
  readonly text: string;
}

export interface VoiceSample {
  readonly text: string;
  readonly technique: string;
}

const OUTER_QUOTE_PAIRS: readonly (readonly [string, string])[] = [
  ["“", "”"],
  ["「", "」"],
  ["『", "』"],
  ["‘", "’"],
  ['"', '"'],
];

function matchOuterQuoteEnd(text: string, openIndex: number): number {
  const pair = OUTER_QUOTE_PAIRS.find(([open]) => text[openIndex] === open);
  if (!pair) return -1;
  const [open, close] = pair;
  if (open === close) {
    for (let i = openIndex + 1; i < text.length; i += 1) {
      if (text[i] === "\n") return -1;
      if (text[i] === close) return i;
    }
    return -1;
  }
  let depth = 0;
  for (let i = openIndex; i < text.length; i += 1) {
    const ch = text[i];
    if (ch === "\n") return -1;
    if (ch === open) depth += 1;
    else if (ch === close) {
      depth -= 1;
      if (depth === 0) return i;
    }
  }
  return -1;
}

/** 仅当整段文字被同一对成对外层定界引号完整包裹时剥离最外层引号；非成对或前后各有一组引号时不改写。 */
export function stripOuterQuotes(text: string): string {
  if (text.length < 3) return text;
  const closeIndex = matchOuterQuoteEnd(text, 0);
  return closeIndex === text.length - 1 ? text.slice(1, -1) : text;
}

/** 仅当两句必留原句完全一致，或差异纯粹来自成对外层定界引号且剥离后内核逐字（含标点）全等时返回 true。 */
export function sameKeepLine(requested: string, existing: string): boolean {
  if (requested === existing) return true;
  return stripOuterQuotes(requested) === stripOuterQuotes(existing);
}

// 只提取明确、成对引用的原句。选用哪个样段仍需作者在读到的那一侧确认。
export function quotedLine(instruction: string) {
  const prefix = /(?:^|(?<=[，,。！!?？；;\s]))(?:请|要|必须|务必)?(?:逐字|原样)?保留[：: ]*/gu;
  for (const match of instruction.matchAll(prefix)) {
    const quoteStart = match.index + match[0].length;
    const quoteEnd = matchOuterQuoteEnd(instruction, quoteStart);
    if (quoteEnd <= quoteStart + 1) continue;
    return { keep: instruction.slice(quoteStart + 1, quoteEnd), start: match.index, end: quoteEnd + 1 };
  }
  return;
}

export function voiceFeedback(text: string) {
  const choice = /^(?:请)?(?:用|选|采用|按)\s*(?:第?([一二12])(?:种写法|版|段)|([AB])(?:\s*版)?)(?:[。！,，\s]+|$)/iu.exec(text.trim());
  const side = choice ? (/[一1A]/iu.test(choice[1] ?? choice[2]!) ? 0 : 1) : undefined;
  const rest = text.trim().slice(choice?.[0].length ?? 0);
  const line = quotedLine(rest);
  const preference = line ? rest.slice(0, line.start).trimEnd().replace(/[，,]$/u, "") + rest.slice(line.end).replace(/^[。！,，\s]+/u, "") : rest;
  return { side, keep: line?.keep, preference };
}

export interface ChapterBrief {
  readonly change: string;
  readonly cost: string;
  readonly visible: string;
  readonly preference: string;
  readonly keep: string;
  readonly sample?: { readonly messageId: string; readonly index: 0 | 1 };
}

export interface BriefRevision extends ChapterBrief {
  readonly version: number;
  readonly target: WritingTarget;
  readonly decisions: readonly DecisionRef[];
  readonly premises: readonly AuthorPremise[];
}

export type DecisionDestination = Pick<OfficialTarget, "kind" | "chapterId"> |
  (Pick<AppendTarget, "kind" | "volumeId"> & { readonly previous: { readonly chapterId: string } | null });

export function sameRefs(a: readonly DecisionRef[], b: readonly DecisionRef[]) {
  return a.length === b.length && a.every((ref, i) => b[i]?.topicId === ref.topicId && sameCandidate(ref, b[i]!));
}

export function currentBrief(topic: StudioTopic, target: DecisionDestination | null, decisions: readonly DecisionRef[]) {
  return topic.briefs?.findLast((item) => sameChapter(item.target, target) && sameRefs(item.decisions, decisions));
}

export function sameChapter(a: DecisionDestination | null, b: DecisionDestination | null): boolean {
  if (a === null || b === null) return a === b;
  if (a.kind === "chapter") return b.kind === "chapter" && a.chapterId === b.chapterId;
  return b.kind === "append" && a.volumeId === b.volumeId && a.previous?.chapterId === b.previous?.chapterId;
}

export interface DirectionOption {
  readonly sceneSources?: readonly (readonly string[])[];
  readonly plot?: PlotChapter;
  readonly id: string;
  readonly title: string;
  readonly consequence: string;
  readonly scenes: readonly string[];
  readonly clue?: string;
  readonly secret?: string;
}

export interface StudioMessage {
  readonly samples?: readonly VoiceSample[];
  readonly id: string;
  readonly role: "author" | "assistant";
  readonly text: string;
  readonly expertise?: DiscussionExpertise;
  readonly replyTo?: string;
  readonly restricted?: true;
  readonly premiseEdit?: string | null;
  readonly premises?: readonly AuthorPremise[];
  readonly outline?: string;
  readonly options: readonly DirectionOption[];
  readonly target: WritingTarget | null;
}

export interface StudioDecision {
  readonly ref: DecisionRef;
  readonly option: DirectionOption;
  readonly messageId: string;
  readonly target: WritingTarget | null;
}

export interface StudioMaterial {
  readonly handoff?: "tail" | "fact";
  readonly key: string;
  readonly label: string;
  readonly text: string;
  readonly source: (BookQuoteRef & { readonly fileHashHex: string }) | null;
  readonly sourceOffset?: number;
  readonly removable: boolean;
}

export interface StudioTaskInput {
  readonly audition?: true;
  readonly continuation?: true;
  readonly pickup?: string;
  readonly expectedRevision: number;
  readonly intent: StudioIntent;
  readonly instruction: string;
  readonly target: WritingTarget | null;
  readonly profileId: string;
  readonly profileVersion?: number;
  readonly decisions: readonly DecisionRef[];
  readonly candidate?: CandidateRef;
  readonly parents?: readonly CandidateRef[];
  readonly span?: ExactSpan;
  readonly opinionId?: string;
  readonly reviewMode?: ReviewMode;
  readonly messageId?: string;
  readonly optionMessageId?: string;
  readonly lenses?: readonly CreativeLens[];
  readonly scene?: SceneChoice;
  readonly omitted?: readonly string[];
  readonly sources?: readonly (BookQuoteRef & { readonly fileHashHex: string })[];
  readonly reviewedMaterials?: readonly string[];
  /** 仅为本次视角逐句确认的在场观察，不能从批量核对推导。 */
  readonly witnessed?: readonly string[];
  readonly allowDraft?: boolean;
  readonly polish?: Polish;
  readonly matrix?: true;
  readonly useCurrent?: true;
  readonly contextId?: string;
  readonly restricted?: true;
  readonly weaveForeshadowIds?: readonly string[];
  readonly unstuck?: true;
  readonly readerJury?: true;
  readonly raceVariant?: RaceVariant;
  readonly raceGroupId?: string;
  readonly microPolish?: true;
  readonly deepMode?: true;
  readonly rehearsal?: readonly string[];
  readonly craftMode?: NarrativeCraftMode;
  readonly hookArchetype?: HookArchetype;
}

export interface ChapterSealFactProposal {
  readonly id: string;
  readonly entityName: string;
  readonly entityId?: string;
  readonly entityKind: "character" | "place" | "item" | "organization" | "concept" | "rule";
  readonly slot?: string;
  readonly text: string;
  readonly quote: string;
  readonly quoteVerified: boolean;
  readonly resolveOldFactId?: string;
}

export interface ChapterSealVoiceprint {
  readonly speaker: string;
  readonly quote: string;
  readonly styleNote: string;
}

export interface ChapterSealTimelineEvent {
  readonly id: string;
  readonly when: string;
  readonly event: string;
  readonly quote: string;
  readonly quoteVerified: boolean;
}

export interface ChapterSealBundle {
  readonly chapterId: string;
  readonly chapterTitle: string;
  readonly fileHashHex: string;
  readonly generatedAt: number;
  readonly oneLiner: string;
  readonly sceneBeats: string;
  readonly tensionScore: number;
  readonly activeCharacters: readonly string[];
  readonly factProposals: readonly ChapterSealFactProposal[];
  readonly voiceprints: readonly ChapterSealVoiceprint[];
  /** 本章正文覆盖的故事内起止时间（如“夜班23:40至次日清晨05:30后”）。 */
  readonly storyTimeSpan?: string;
  /** 章末定格时刻、主角所在地点与手头状态，供下一章无缝接续防时间倒流。 */
  readonly chapterEndState?: string;
  /** 本章发生或揭示的关键时间线节点（含倒推往事与当日钟点，逐条经公开正文原句核验）。 */
  readonly timelineEvents?: readonly ChapterSealTimelineEvent[];
  /** 本章发生变化的动态数值/可变量状态槽位（倒计时、余额、境界、伤势、位置等，逐条经公开正文原句核验）。 */
  readonly stateUpdates?: readonly ChapterStateUpdate[];
  /** 本章正文估算推进的故事内小时数，用于跨章扣减倒计时防止复读过期旧数字。 */
  readonly elapsedHoursEstimate?: number;
  readonly endingHookTier?: "strong" | "moderate" | "flat";
  readonly pacingPhase?: PacingPhase;
}

export interface StudioTask extends StudioTaskInput {
  readonly briefVersion?: number;
  readonly keep?: string;
  readonly premises?: readonly AuthorPremise[];
  readonly selection?: { readonly decisions: readonly DecisionRef[]; readonly materials: readonly StudioMaterial[] };
  readonly id: string;
  readonly topicId: string;
}

export interface StudioCandidate {
  readonly briefVersion?: number;
  readonly keep?: string;
  readonly ref: CandidateRef;
  readonly title: string;
  readonly text: string;
  readonly target: WritingTarget;
  readonly parents: readonly CandidateRef[];
  readonly decisions: readonly DecisionRef[];
  readonly runId: string;
  readonly scene: SceneChoice;
  readonly premises?: readonly AuthorPremise[];
  readonly retained?: readonly { readonly fromU16: number; readonly toU16: number }[];
  readonly replacement: string | null;
  readonly revision?: { readonly span: ExactSpan; readonly insert: string };
  readonly at: number;
}

export interface StudioOpinion {
  readonly id: string;
  readonly candidate: CandidateRef | null;
  readonly target: WritingTarget | null;
  readonly kind: ReviewMode;
  readonly text: string;
  readonly span: ExactSpan;
  readonly evidence: StudioMaterial | null;
  readonly assessment?: "conflict" | "mystery" | "deception" | "uncertain";
  readonly persona?: ReaderPersona;
  readonly restrictedLocalOnly?: true;
}

export interface StudioUsage {
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly reasoningTokens?: number;
  readonly cacheReadTokens: number;
  readonly cacheWriteTokens: number;
  readonly totalTokens: number;
}

export type RunOutcome = "completed" | "cancelled" | "failed";

export interface StudioRun {
  readonly id: string;
  readonly task: StudioTask;
  readonly state: "running" | RunOutcome;
  readonly phase: "grounding" | "streaming" | "tool" | "finished";
  readonly preview: string;
  readonly message: string | null;
  readonly usage: StudioUsage | null;
  readonly materials: readonly StudioMaterial[];
  readonly result: CandidateRef | null;
  readonly opinionIds: readonly string[];
  readonly blindPrediction?: BlindGuessAlert;
  readonly warnings?: readonly string[];
  readonly at: number;
}

export interface StudioAdoption {
  readonly candidate: CandidateRef;
  readonly chapterId: string;
  readonly editSessionId: string;
  readonly saveId: string;
  readonly editSeq: number;
  readonly fileHashHex: string;
  readonly at: number;
}

export interface StudioTopicSummary {
  readonly id: string;
  readonly title: string;
  readonly revision: number;
  readonly chapterIds: readonly string[];
  readonly updatedAt: number;
}

export interface StudioTopic extends StudioTopicSummary {
  readonly briefs?: readonly BriefRevision[];
  readonly privateNote?: string;
  readonly messages: readonly StudioMessage[];
  readonly decisions: readonly StudioDecision[];
  readonly selectedDecisions: readonly DecisionRef[];
  readonly candidates: readonly StudioCandidate[];
  readonly opinions: readonly StudioOpinion[];
  readonly runs: readonly StudioRun[];
  readonly adoptions: readonly StudioAdoption[];
}

export type TopicEdit =
  | { readonly kind: "privateNote"; readonly topicId: string; readonly expectedRevision: number; readonly text: string }
  | { readonly kind: "setBrief"; readonly topicId: string; readonly expectedRevision: number;
      readonly target: WritingTarget; readonly brief: ChapterBrief; readonly contextId?: string }
  | { readonly kind: "create"; readonly title: string }
  | { readonly kind: "selectDirection"; readonly topicId: string; readonly expectedRevision: number;
      readonly messageId: string; readonly optionId: string; readonly scenes: readonly string[]; readonly target: WritingTarget | null; readonly plot?: PlotChapter }
  | { readonly kind: "setPremise"; readonly topicId: string; readonly expectedRevision: number; readonly messageId: string; readonly text: string | null }
  | { readonly kind: "editCandidate"; readonly topicId: string; readonly expectedRevision: number;
      readonly candidate: CandidateRef; readonly text: string }
  | { readonly kind: "selectDecisions"; readonly topicId: string; readonly expectedRevision: number; readonly decisions: readonly DecisionRef[] };

export interface StudioPreview {
  readonly localObservations?: readonly { readonly key: string; readonly quote: string }[];
  readonly emptyHandoff?: true;
  readonly openThreads?: readonly string[];
  readonly openThreadItems?: readonly OpenThreadItem[];
  readonly decisions?: readonly DecisionRef[];
  readonly lenses?: readonly CreativeLens[];
  readonly materials: readonly StudioMaterial[];
  readonly notices: readonly string[];
  readonly blocked: boolean;
  readonly segments?: readonly ExactSpan[];
}

export type StudioCommand =
  | { readonly method: "listTopics" }
  | { readonly method: "readTopic"; readonly params: { readonly topicId: string } | { readonly preview: StudioTaskInput; readonly topicId: string | null } }
  | { readonly method: "editTopic"; readonly params: TopicEdit }
  | { readonly method: "run"; readonly params: { readonly topicId: string; readonly task: StudioTaskInput } }
  | { readonly method: "cancel"; readonly params: { readonly runId: string } }
  | { readonly method: "sealChapter"; readonly params: { readonly chapterId: string; readonly profileId: string } }
  | { readonly method: "listChapterSeals" }
  | { readonly method: "getBlueprint" }
  | { readonly method: "saveBlueprint"; readonly params: { readonly blueprint: StoryDirectorBlueprint | null } }
  | { readonly method: "deconstructHitSample"; readonly params: { readonly sampleText: string; readonly sampleTitle?: string; readonly profileId: string } }
  | { readonly method: "generateStoryBlueprint"; readonly params: { readonly idea: string; readonly channel: WebNovelChannel; readonly referenceDna?: HitNovelDna; readonly profileId: string } }
  | { readonly method: "regenerateChapterBeats"; readonly params: { readonly order: number; readonly twistHint?: string; readonly profileId: string } }
  | { readonly method: "draftChapterByBeats"; readonly params: { readonly chapterId?: string; readonly order: number; readonly beatPlan: ChapterBeatPlan; readonly targetChars: number; readonly profileId: string } }
  | { readonly method: "refineDirectorDraft"; readonly params: { readonly candidateRef: CandidateRef; readonly order: number; readonly beatPlan: ChapterBeatPlan; readonly mode: DirectorRefineMode; readonly hint?: string; readonly profileId: string } }
  | { readonly method: "bootstrapBlueprintFromManuscript"; readonly params: { readonly channel: WebNovelChannel; readonly hint?: string; readonly profileId: string } }
  | { readonly method: "cascadeUpdatePlannedBeats"; readonly params: { readonly fromOrder: number; readonly driftReason?: string; readonly profileId: string } }
  | { readonly method: "regenerateTitleCandidates"; readonly params: { readonly profileId: string } }
  | { readonly method: "generateChapterAuthorNote"; readonly params: { readonly chapterId: string; readonly order: number; readonly profileId: string } };

export type StudioEventFrame = StudioRunEvent | DirectorProgressEvent;

export type StudioRequest = StudioCommand & { readonly type: "studio_req"; readonly reqId: string; readonly mountId: string };
export type StudioResponse =
  | { readonly type: "studio_ok"; readonly reqId: string; readonly result: unknown }
  | { readonly type: "studio_err"; readonly reqId: string; readonly code: string; readonly message: string; readonly current?: StudioTopic };

export type StudioRunNotice =
  | { readonly event: "phase"; readonly phase: StudioRun["phase"]; readonly draftOption?: number }
  | { readonly event: "thinking" }
  | { readonly event: "delta"; readonly text: string }
  | { readonly event: "usage"; readonly usage: StudioUsage | null }
  | { readonly event: "terminal"; readonly state: RunOutcome; readonly message: string | null; readonly result: CandidateRef | null };

export type StudioRunEvent = StudioRunNotice & { readonly type: "studio_event"; readonly mountId: string; readonly topicId: string; readonly runId: string };

export type AdoptionLink =
  | { readonly kind: "create"; readonly topicId: string; readonly candidate: CandidateRef }
  | { readonly kind: "save"; readonly topicId: string; readonly candidate: CandidateRef; readonly target: OfficialTarget };

export function adoptionCreationId(ref: CandidateRef): string {
  return `studio-create-${ref.id}-${ref.version}`;
}

export function sameCandidate(a: CandidateRef, b: CandidateRef): boolean {
  return a.id === b.id && a.version === b.version;
}

export function targetLabel(target: WritingTarget | null): string {
  if (target === null) return "不限定章节";
  if (target.kind === "chapter") return `《${target.title}》${target.span === null ? "" : " · 选区"}`;
  const end = target.volumeTitle.endsWith("卷") ? "末" : "卷末";
  return `${target.volumeTitle}${end}${target.previous === null ? " · 起点" : ` · 接《${target.previous.title}》之后`}`;
}

export function exactSpan(text: string, from: number, to: number): ExactSpan {
  return { from, to, quote: text.slice(from, to),
    prefix: text.slice(Math.max(0, from - 32), from).replace(/^[\udc00-\udfff]/u, ""),
    suffix: text.slice(to, to + 32).replace(/[\ud800-\udbff]$/u, "") };
}

/** 只提示起草时实际引用的前章原句。相似句、指定保留的开头和旧快照不作建议。 */
export function repeatedOpening({ target, text, keep }: Pick<StudioCandidate, "target" | "text" | "keep">,
  materials: readonly StudioMaterial[]): ExactSpan | null {
  if (target.kind !== "append" || !target.previous) return null;
  const start = text.trimStart();
  let length = 0;
  for (const { source, text: excerpt } of materials) {
    if (source?.chapter !== target.previous.chapterId || source.fileHashHex !== target.previous.fileHashHex ||
      source.quote !== excerpt) continue;
    const quote = excerpt.trim();
    if (quote.length > length && /[。！？!?…][”’」』]?$/u.test(quote) && start.startsWith(quote) &&
      Array.from(quote).length >= 8) length = quote.length;
  }
  if (length === 0) return null;
  const rest = start.slice(length).replace(/^(?:[ \t]*\n)+/u, "");
  const end = text.length - rest.length;
  if (!rest.trim() || (keep && text.indexOf(keep) >= 0 && text.indexOf(keep) < end)) return null;
  return exactSpan(text, 0, end);
}

/** 坐标用于同版。跨版本只用唯一且完整的邻文恢复任意选区。 */
export function locateSpan(text: string, span: ExactSpan, sameVersion: boolean): { from: number; to: number } | null {
  if (span.quote.length === 0) return null;
  const anchor = span.prefix + span.quote + span.suffix;
  const start = text.indexOf(anchor);
  if (start < 0 || text.indexOf(anchor, start + 1) !== -1) return null;
  const from = start + span.prefix.length;
  const to = from + span.quote.length;
  return sameVersion && (from !== span.from || to !== span.to) ? null : { from, to };
}
