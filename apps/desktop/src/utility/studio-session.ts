import { AsyncLocalStorage } from "node:async_hooks";
import { randomUUID } from "node:crypto";
import { resolveBookQuote, type BookChapterDocument, type BookIndex, type BookRepository } from "@zhibi/book";
import type { BoundProfile, CloudEvent, StreamOptions } from "@zhibi/cloud";
import { privateNoteRanges, sentenceRanges, stripPrivateNoteLines, type NarrativeToolTurn } from "@zhibi/narrative";
import { preservesPrivateNoteLines } from "./studio-adoption.js";
import { adoptedNarration, amendPremises, currentPremises, extendLine, premiseLine } from "./studio-premises.js";
import { arrangeScenes, briefFor, checkLock, sampleFor } from "./studio-brief.js";
import { limitedInstruction } from "./creative-methods.js";
import { currentBrief, locateSpan, quotedLine, sameCandidate, sameChapter, sameKeepLine, type AuthorPremise, type BlindGuessAlert, type CandidateRef, type ChapterAuthorNote, type ChapterBeatPlan, type ChapterSealBundle, type DecisionRef, type DirectionOption, type DirectorDraftProgress, type DirectorDraftResult, type DirectorRefineMode, type ExactSpan, type HitNovelDna, type RunOutcome,
  type StoryDirectorBlueprint, type StudioCandidate, type StudioDecision, type StudioMessage, type StudioOpinion, type StudioRun, type StudioRunEvent,
  type StudioRunNotice, type StudioTaskInput, type StudioTopic, type StudioTopicSummary, type StudioUsage, type TopicEdit, type WebNovelChannel, type WritingTarget } from "../shared/studio-contract.js";
import { runChapterSeal } from "./chapter-seal.js";
import {
  bootstrapBlueprintFromManuscript as runBootstrapBlueprintFromManuscript,
  cascadeUpdatePlannedBeats as runCascadeUpdatePlannedBeats,
  deconstructHitSample as runDeconstructHitSample,
  draftChapterByBeats as runDraftChapterByBeats,
  generateChapterAuthorNote as runGenerateChapterAuthorNote,
  generateStoryBlueprint as runGenerateStoryBlueprint,
  refineDirectorDraft as runRefineDirectorDraft,
  regenerateChapterBeats as runRegenerateChapterBeats,
  regenerateTitleCandidates as runRegenerateTitleCandidates,
} from "./webnovel-director.js";
import { MAX_STUDIO_TEXT, StudioError } from "./studio-input.js";
import { verifyReplacementSafety } from "../shared/prose-quality.js";
import { suggestLenses, type CreativeLens } from "../shared/creative-lenses.js";
import { chapterDocument, checkAppend, currentBookVersion, evidenceFromHit, extractNoteClauses, findSource, foreshadowNotes, groundTask, noteSafeSource,
  SECRET_CLAUSE_SPLIT, type Grounded, type GroundingInput } from "./studio-materials.js";
import { clueCharacters, draftDelta, normalizedClue, noteSafeExactSpan, overlapsPrediction, readDiscussion, readDraft, readReplacement,
  readReviewBundle, taskInstructions } from "./studio-output.js";
import type { ProfileGuardDenialReason, ProfileResolutionGuard, ResolveProfileOptions } from "./profile-guard.js";
import { StudioStore } from "./studio-store.js";

const MAX_ROUNDS = 4;
const MAX_TOOL_HITS = 8;
const MAX_ACTIVE_RUNS = 4;
const LOCAL_OPINION_MESSAGE = "这条盲读意见触及本机未公开底牌，仅供本地参考；请直接输入不泄底的修改要求。";

type ProfileResolver = (id: string, mountId: string, options?: ResolveProfileOptions) => Promise<BoundProfile | null>;

interface ActiveRun {
  state: StudioRun;
  readonly abort: AbortController;
  readonly basePrivacy: string;
}

type PrivacyInputs = Pick<GroundingInput, "privateNotes" | "privateNoteClauses" | "relatedCandidateBodies" | "edits">;

function allCandidatePrivateNotes(bodies: readonly string[]) {
  return bodies.flatMap((body) => privateNoteRanges(body).map(({ fromU16, toU16 }) => body.slice(fromU16, toU16)));
}

function privacySnapshot({ privateNotes, privateNoteClauses, relatedCandidateBodies, edits }: PrivacyInputs): string {
  // 保留原行和重复次数。前提未编辑（undefined）与明确撤回（null）也必须区分。
  return JSON.stringify([privateNotes, privateNoteClauses, allCandidatePrivateNotes(relatedCandidateBodies ?? []),
    Array.from(edits, ([id, edit]) => ({ id, edit }))]);
}

function persistedSpan(body: string, { from, to }: ExactSpan) {
  const span = noteSafeExactSpan(body, from, to, privateNoteRanges(body));
  if (span !== null && locateSpan(body, span, true) === null) {
    throw new StudioError("TARGET_CHANGED", "去除私密邻文后选区无法唯一定位，请重新圈选。");
  }
  return span;
}

function persistedTask({ task, targetCandidate }: GroundingInput, chapters: Grounded["chapters"]): StudioTaskInput {
  // 正式章和候选选区各用自己的基稿。跨完整批注的审稿只在内存中保留原选区。
  const { target, span, sources, ...rest } = task;
  const savedTarget = target?.kind === "chapter" && target.span !== null
    ? { ...target, span: persistedSpan(chapters.get(target.chapterId)!.body, target.span) } : target;
  const savedSpan = span && targetCandidate ? persistedSpan(targetCandidate.text, span) : null;
  const savedSources = sources?.map((source) => {
    const doc = chapters.get(source.chapter)!;
    const range = resolveBookQuote(doc.body, source);
    const clipped = range && noteSafeSource(doc, range, source);
    if (!clipped) throw new StudioError("TARGET_CHANGED", "去除私密邻文后原句无法唯一定位，请重新选择。");
    return clipped;
  });
  return { ...rest, target: savedTarget, ...(savedSpan && { span: savedSpan }), ...(savedSources && { sources: savedSources }) };
}

export const sameWritingTarget = sameChapter;

export function evaluateBlindLeakRisk(prediction: string, secrets: readonly string[], publicNames?: ReadonlySet<string>): BlindGuessAlert {
  const guess = clueCharacters(prediction);
  const safe = { level: "safe", readerGuess: prediction } as const;
  if (guess.length < 4) return safe;
  const namesByFirst = new Map<string, string[][]>();
  for (const name of publicNames ?? []) {
    const chars = clueCharacters(name);
    if (chars.length < 2) continue;
    const bucket = namesByFirst.get(chars[0]!);
    if (bucket) bucket.push(chars);
    else namesByFirst.set(chars[0]!, [chars]);
  }
  function* windows(chars: readonly string[]) {
    let publicEnd = 0;
    for (let i = 0; i <= chars.length - 4; i++) {
      // 只看起点不晚于窗口的单个专名，四字在名内时六字仍可能越界。
      for (const name of namesByFirst.get(chars[i]!) ?? []) {
        if (name.every((char, offset) => chars[i + offset] === char)) publicEnd = Math.max(publicEnd, i + name.length);
      }
      yield {
        i,
        short: i + 4 > publicEnd ? chars.slice(i, i + 4).join("") : undefined,
        long: i + 6 > publicEnd && i + 6 <= chars.length ? chars.slice(i, i + 6).join("") : undefined,
      };
    }
  }
  // 只索引短预测。私密分句逐个比对，不把不同备注的首尾拼成一条线索。
  const guesses = [...windows(guess)];
  const keys = new Set<string>();
  for (const { short, long } of guesses) {
    if (short) keys.add(short);
    if (long) keys.add(long);
  }
  if (!keys.size) return safe;
  const hits = new Set<string>();
  for (const secret of secrets) {
    for (const clause of secret.split(SECRET_CLAUSE_SPLIT)) {
      const chars = clueCharacters(clause);
      for (const { i, short, long } of windows(chars)) {
        if (long && keys.has(long)) {
          return { level: "leak_risk", readerGuess: prediction, matchedHint: `「${chars.slice(i, i + 2).join("")}…」与本机长分句重合` };
        }
        if (short && keys.has(short)) hits.add(short);
      }
    }
  }
  // 五字短语的两个四字窗口有重叠，同一线索反复出现也只计一次。
  const first = new Set<string>();
  for (let i = 0; i < guesses.length; i++) {
    const key = guesses[i]!.short;
    if (!key || !hits.has(key)) continue;
    if (first.size && !first.has(key)) {
      return { level: "leak_risk", readerGuess: prediction, matchedHint: `「${guess.slice(i, i + 2).join("")}…」等多条线索重合` };
    }
    first.add(key);
    const nested = guesses[i + 1]?.short;
    if (nested && hits.has(nested)) first.add(nested);
    i += 3;
  }
  return first.size === 0 ? safe : { level: "fair_clue", readerGuess: prediction };
}

interface SecretBundle {
  readonly secrets: readonly string[];
  readonly publicNames: ReadonlySet<string>;
}

function containsProtectedSecret(text: string, bundle: SecretBundle): boolean {
  const normalized = normalizedClue(text);
  const matches = (value: string, minimum: number) => {
    const key = normalizedClue(value);
    return key.length >= minimum && !bundle.publicNames.has(key) && normalized.includes(key);
  };
  // 完整底牌即使只够构成一条公平线索，也不能进入返修请求。
  for (const secret of bundle.secrets) {
    if (matches(secret, 2)) return true;
    const clauses = secret.split(SECRET_CLAUSE_SPLIT);
    if (clauses.length > 1 && clauses.some((clause) => matches(clause, 4))) return true;
  }
  return evaluateBlindLeakRisk(text, bundle.secrets, bundle.publicNames).level === "leak_risk";
}

function touchesBlindSecret(text: string, local: SecretBundle, prediction?: BlindGuessAlert): boolean {
  return containsProtectedSecret(text, local) ||
    prediction !== undefined && prediction.level !== "safe" && overlapsPrediction(normalizedClue(text), prediction.readerGuess, 4);
}

// 任务经 IPC 校验后只含 JSON 数据。对象字段顺序不影响授权，数组顺序（尤其双亲）必须保留。
function raceTaskSnapshot({ raceVariant, ...fields }: StudioTaskInput): string {
  return JSON.stringify(fields, (_key, value: unknown) => {
    if (value === null || typeof value !== "object" || Array.isArray(value)) return value;
    return Object.fromEntries(Object.entries(value).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0));
  });
}

function sameRaceAuthorizedTask(a: StudioTaskInput, b: StudioTaskInput): boolean {
  return raceTaskSnapshot(a) === raceTaskSnapshot(b);
}

function changed(message: string, topic: StudioTopic): never { throw new StudioError("VERSION_CHANGED", message, topic); }

function topicSummary({ id, title, revision, chapterIds, updatedAt }: StudioTopic): StudioTopicSummary {
  return { id, title, revision, chapterIds, updatedAt };
}

function relatedChapters(topic: StudioTopic, target: WritingTarget | null): readonly string[] {
  return target?.kind === "chapter" && !topic.chapterIds.includes(target.chapterId) ? [...topic.chapterIds, target.chapterId] : topic.chapterIds;
}

function usageOver(rounds: readonly (StudioUsage | null)[]): StudioUsage | null {
  const total = { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, totalTokens: 0 };
  let reasoningTokens = 0;
  for (const used of rounds) {
    if (used === null) return null;
    total.inputTokens += used.inputTokens;
    total.outputTokens += used.outputTokens;
    reasoningTokens += used.reasoningTokens ?? 0;
    total.cacheReadTokens += used.cacheReadTokens;
    total.cacheWriteTokens += used.cacheWriteTokens;
    total.totalTokens += used.totalTokens;
  }
  return reasoningTokens > 0 ? { ...total, reasoningTokens } : total;
}

function prose(text: string, intent: StudioTaskInput["intent"]): string {
  return intent === "draft" ? draftDelta(text) : text;
}

function failedRound(reason: Exclude<Extract<CloudEvent, { type: "round" }>["reason"], "toolUse" | "stop">, intent?: StudioTaskInput["intent"]): string {
  switch (reason) {
    case "length":
      switch (intent) {
        case "discuss": return "模型达到输出上限，讨论回应未能完整生成。可缩短指令或调高模型输出上限后重试。";
        case "revise": return "模型达到输出上限，选区替换未能完整生成。已保留收到的文字，请缩小选区或调高模型输出上限后重试。";
        case "review": return "模型达到输出上限，审稿意见未能完整生成。请缩小审阅范围或调高模型输出上限后重试。";
        case "draft":
        default:
          return "模型达到输出上限。已保留收到的文字，此次草稿未完成。";
      }
    case "aborted": return "提供方停止了这次生成。";
    case "timeout": return "等待模型响应超时。可保留现有内容后重新发送。";
    case "error": return "模型请求失败。请检查档案和连接，已保留输入和收到的内容。";
  }
}

function profileDenialMessage(reason: ProfileGuardDenialReason | undefined, phase: "prepare" | "continue"): string {
  if (phase === "prepare") {
    switch (reason) {
      case "disabled":
        return "所选模型档案已停用，当前不可投递，已保留输入。请改选其他档案或在模型档案窗恢复后重新预览。";
      case "corrupt":
        return "模型档案元数据异常，当前不可投递，已保留输入。请先在模型档案窗核对后再试。";
      case "version_mismatch":
      case "invalidated":
        return "所选模型档案状态已变化，原预览确认已失效且不可投递，已保留输入。请重新选择并预览取材。";
      case "unavailable":
      case "not_found":
        return "所选模型档案不可用或不存在，当前不可投递，已保留输入。请检查模型档案后重试。";
      case "invalid_response":
        return "模型档案绑定校验失败，当前不可投递，已保留输入。请重新选择模型档案。";
      case "timeout":
      case "session_inactive":
      case "mount_closed":
        return "模型档案当前不可投递，已保留输入。请确认工作区和档案状态后重试。";
      default:
        return "请配置并选定有效的模型档案，当前档案不可投递，已保留输入。";
    }
  }
  switch (reason) {
    case "disabled":
      return "所选模型档案已停用，后续回合不可投递并已安全中止，未转投其他档案，已收到的内容保留在原主题。";
    case "corrupt":
      return "模型档案元数据异常，后续回合不可投递并已安全中止，未转投其他档案，已收到的内容保留在原主题。";
    case "version_mismatch":
    case "invalidated":
      return "所选模型档案状态已失效，后续回合不可投递并已安全中止，未转投其他档案，已收到的内容保留在原主题。";
    case "invalid_response":
      return "模型档案绑定已改变，后续回合不可投递并已安全中止，未转投其他档案，已收到的内容保留在原主题。";
    case "unavailable":
    case "not_found":
      return "所选模型档案已不可用，后续回合不可投递并已安全中止，未转投其他档案，已收到的内容保留在原主题。";
    default:
      return "模型档案已停用或不可投递，后续回合已安全中止，未转投其他档案，已收到的内容保留在原主题。";
  }
}

export class StudioSession {
  readonly store: StudioStore;
  private readonly active = new Map<string, ActiveRun>();
  private readonly terminalOverrides = new Map<string, StudioRun>();
  private readonly raceSnapshots = new Map<string, string>();
  private readonly sealGenerations = new Map<string, number>();
  private readonly directorOpContext = new AsyncLocalStorage<{ readonly runId: string; readonly pinnedProfiles: Set<string> }>();
  private activeDirectorCount = 0;
  private readonly directorAbort = new AbortController();
  private closed = false;

  constructor(readonly repo: BookRepository, private readonly index: BookIndex, bookId: string, root: string,
    private readonly resolveProfile: ProfileResolver, private readonly emit: (event: StudioRunEvent) => void,
    private readonly guard?: ProfileResolutionGuard) {
    this.store = new StudioStore(root, repo.realBookRoot, bookId);
  }

  listTopics(): readonly StudioTopicSummary[] {
    return this.store.current.topics.map(topicSummary).sort((a, b) => b.updatedAt - a.updatedAt);
  }

  readTopic(id: string): StudioTopic {
    return this.decorateTopic(this.storedTopic(id));
  }

  private decorateTopic(topic: StudioTopic): StudioTopic {
    return { ...topic, runs: topic.runs.map((run) => this.active.get(run.id)?.state ?? this.terminalOverrides.get(run.id) ?? run) };
  }

  storedTopic(id: string): StudioTopic {
    const topic = this.store.current.topics.find((item) => item.id === id);
    if (topic === undefined) throw new StudioError("UNKNOWN_TOPIC", "本书没有这个主题。");
    return topic;
  }

  candidate(topic: StudioTopic, ref: CandidateRef): StudioCandidate {
    const candidate = topic.candidates.find((item) => sameCandidate(item.ref, ref));
    if (candidate === undefined) return changed("该主题中找不到所选稿版。", this.decorateTopic(topic));
    return candidate;
  }

  private decision(ref: DecisionRef, current: boolean): StudioDecision {
    const topic = this.storedTopic(ref.topicId);
    const selected = topic.decisions.find((item) => sameCandidate(item.ref, ref));
    if (selected === undefined || (current && topic.decisions.some((item) => item.ref.id === ref.id && item.ref.version > ref.version))) {
      return changed("创作方向已更新，请核对所选版本。", this.decorateTopic(topic));
    }
    return selected;
  }

  private addDirection(topic: StudioTopic, message: StudioMessage, option: DirectionOption, scenes: readonly string[], target: WritingTarget | null) {
    const previous = topic.decisions.findLast((item) => item.messageId === message.id && item.option.id === option.id);
    const ref = { topicId: topic.id, id: previous?.ref.id ?? randomUUID(), version: previous === undefined ? 1 : previous.ref.version + 1 };
    const decision: StudioDecision = { ref, option: arrangeScenes(option, scenes), messageId: message.id, target };
    const otherSelections = topic.selectedDecisions.filter((item) => !sameWritingTarget(this.decision(item, false).target, target));
    return { decision, next: { ...topic, chapterIds: relatedChapters(topic, target),
      decisions: [...topic.decisions, decision], selectedDecisions: [...otherSelections, ref] } };
  }

  private reviseTopic(topic: StudioTopic, patch: Partial<StudioTopic> = {}) {
    return { ...topic, ...patch, revision: topic.revision + 1, updatedAt: Date.now() };
  }

  editTopic(edit: TopicEdit): StudioTopic {
    if (edit.kind === "create") {
      const topic: StudioTopic = { id: randomUUID(), title: edit.title, revision: 1, chapterIds: [], updatedAt: Date.now(),
        messages: [], decisions: [], selectedDecisions: [], candidates: [], opinions: [], runs: [], adoptions: [] };
      this.store.updateTopic(topic);
      return this.decorateTopic(topic);
    }
    const topic = this.storedTopic(edit.topicId);
    if (topic.revision !== edit.expectedRevision) return changed("主题已有新版本，请先核对。", this.decorateTopic(topic));
    let next: StudioTopic;
    if (edit.kind === "privateNote") {
      next = this.reviseTopic(topic, { privateNote: edit.text });
    } else if (edit.kind === "setBrief") {
      const decisions = topic.selectedDecisions.filter((ref) => {
        const target = this.decision(ref, false).target;
        return ref.topicId !== topic.id || target === null || sameChapter(target, edit.target);
      });
      const sample = sampleFor(topic, edit.brief.sample, edit.target, decisions);
      const context = topic.messages.find((message) => message.id === edit.contextId && message.role === "assistant");
      if (edit.contextId && !context) throw new StudioError("UNKNOWN_MESSAGE", "请核对约定来源。");
      const basis = sample?.premises ?? (context ? premiseLine(topic, context) : []);
      const { premises } = currentPremises(basis, (id) => this.storedTopic(id), false);
      const briefs = topic.briefs ?? [];
      next = this.reviseTopic(topic, { briefs: [...briefs, { ...edit.brief, version: briefs.length + 1,
        target: edit.target, decisions, premises }] });
    } else if (edit.kind === "editCandidate") {
      const base = this.candidate(topic, edit.candidate);
      if (edit.text.includes("\r")) throw new StudioError("INVALID_STUDIO_REQUEST", "候选正文须使用统一换行。");
      if (base.text === edit.text) return this.decorateTopic(topic);
      const keep = this.candidateLock(topic, base);
      checkLock(keep, edit.text);
      const candidate = { ...this.childVersion(topic, base, edit.text, base.runId), keep };
      next = this.reviseTopic(topic, { candidates: [...topic.candidates, candidate] });
    } else if (edit.kind === "setPremise") {
      const source = topic.messages.find((entry) => entry.role === "author" && entry.id === edit.messageId);
      if (source === undefined) throw new StudioError("UNKNOWN_MESSAGE", "请选择本主题的作者前提。");
      next = this.reviseTopic(topic, { messages: topic.messages.map((item) => item === source ? { ...source, premiseEdit: edit.text } : item) });
    } else if (edit.kind === "selectDecisions") {
      for (const ref of edit.decisions) this.decision(ref, false); // 作者可以明确选回旧版。
      next = this.reviseTopic(topic, { selectedDecisions: edit.decisions });
    } else {
      const message = topic.messages.find((item) => item.id === edit.messageId);
      const option = message?.options.find((item) => item.id === edit.optionId);
      if (message === undefined || option === undefined) throw new StudioError("UNKNOWN_DIRECTION", "请在对应讨论答复中选择走向。");
      if ((option.plot === undefined) !== (edit.plot === undefined)) throw new StudioError("UNKNOWN_DIRECTION", "请核对卷纲的原始章安排。");
      const selected = edit.plot === undefined ? option : { ...option, plot: edit.plot, title: edit.plot.title, consequence: edit.plot.meeting };
      next = this.reviseTopic(this.addDirection(topic, message, selected, edit.plot === undefined ? edit.scenes : edit.plot.scenes, edit.target).next);
    }
    this.store.updateTopic(next);
    if (edit.kind === "privateNote" || edit.kind === "setPremise" || edit.kind === "setBrief") {
      // 运行已冻结旧授权，不能把尚未发出的工具续轮或自动起草当作仍获许可。
      for (const { state, abort } of this.active.values()) {
        if (edit.kind === "privateNote" || state.task.topicId === topic.id ||
            state.task.decisions.some((ref) => ref.topicId === topic.id)) abort.abort();
      }
    }
    return this.decorateTopic(next);
  }

  private candidateLock(topic: StudioTopic, base: StudioCandidate) {
    const current = currentBrief(topic, base.target, base.decisions);
    return current && current.version !== base.briefVersion && current.keep === "" ? undefined : base.keep;
  }

  private childVersion(topic: StudioTopic, base: StudioCandidate, text: string, runId: string): StudioCandidate {
    const version = Math.max(...topic.candidates.filter((item) => item.ref.id === base.ref.id).map((item) => item.ref.version)) + 1;
    const target = base.target;
    let retained = base.retained;
    if (target.kind === "chapter" && retained !== undefined) {
      const chapter = this.repo.read({ id: target.chapterId });
      retained = chapter.kind === "chapter" && chapter.fileHashHex === target.fileHashHex ?
        retained.filter(({ fromU16, toU16 }) => text.includes(chapter.body.slice(fromU16, toU16))) : [];
    }
    return { ...base, retained, ref: { id: base.ref.id, version }, text, parents: [base.ref], runId, at: Date.now(),
      revision: undefined, replacement: base.replacement === null ? null : text };
  }

  private matchesRacePeer(topic: StudioTopic, task: StudioTaskInput, resolved?: StudioTaskInput): boolean {
    if (task.intent !== "draft" || task.raceVariant === undefined) return false;
    const peer = topic.runs.at(-1);
    if (!peer || peer.task.raceGroupId !== task.raceGroupId || topic.messages.at(-1)?.id !== peer.task.id ||
        peer.task.expectedRevision !== task.expectedRevision || peer.task.intent !== "draft" ||
        peer.task.raceVariant === undefined || peer.task.raceVariant === task.raceVariant ||
        this.raceSnapshots.get(peer.id) !== raceTaskSnapshot(task)) return false;
    // 先对比作者提交的原始授权，登记前再对比补全决定、视角和保密范围后的有效任务。
    if (resolved) {
      const { id, topicId, briefVersion, keep, premises, selection, ...peerInput } = peer.task;
      if (!sameRaceAuthorizedTask(peerInput, resolved)) return false;
    }
    if (task.raceGroupId !== undefined && topic.runs.filter((r) => r.task.raceGroupId === task.raceGroupId).length !== 1) return false;
    // 只豁免同组另一路的登记和终态。旧请求没有组号，只能与仍在运行的另一路配对。
    if (this.active.has(peer.id)) return topic.revision === task.expectedRevision + 1;
    return task.raceGroupId !== undefined && peer.state !== "running" && topic.revision === task.expectedRevision + 2;
  }

  private taskInputs(topicId: string | null, task: StudioTaskInput, preparing = false): GroundingInput {
    const topic = topicId === null ? null : this.storedTopic(topicId);
    if (topic !== null && topic.revision !== task.expectedRevision && !(preparing && this.matchesRacePeer(topic, task))) {
      return changed("主题、所选版本或决定已变化。", this.decorateTopic(topic));
    }
    const targetCandidate = task.candidate === undefined || topic === null ? null : this.candidate(topic, task.candidate);
    const parents = topic === null ? [] : (task.parents ?? []).map((ref) => this.candidate(topic, ref));
    if (task.candidate !== undefined && targetCandidate === null || (task.parents?.length ?? 0) !== parents.length) {
      throw new StudioError("UNKNOWN_CANDIDATE", "请先选择本主题的候选版本。");
    }
    if (targetCandidate !== null && JSON.stringify(task.target) !== JSON.stringify(targetCandidate.target)) {
      throw new StudioError("TARGET_CHANGED", "候选仍属于原写作目标，请用该稿版的原目标。");
    }
    if (parents.length === 2 && sameCandidate(parents[0]!.ref, parents[1]!.ref)) {
      throw new StudioError("UNKNOWN_CANDIDATE", "合写需要两份不同的稿版。");
    }
    if (parents.some((parent) => !sameWritingTarget(parent.target, task.target) ||
        parent.target.kind === "chapter" && task.target?.kind === "chapter" && (parent.target.fileHashHex !== task.target.fileHashHex ||
          parent.target.checkoutToken !== task.target.checkoutToken || parent.target.cursor !== task.target.cursor || parent.target.span !== null) ||
        parent.target.kind === "append" && task.target?.kind === "append" && (parent.target.previous?.fileHashHex !== task.target.previous?.fileHashHex ||
          parent.target.previous?.checkoutToken !== task.target.previous?.checkoutToken))) {
      throw new StudioError("TARGET_CHANGED", "合写只接受同一写作目标的两个版本。");
    }
    if (task.intent !== "discuss" && task.target === null) throw new StudioError("TARGET_REQUIRED", "请选择实际写作目标。");
    if (task.intent === "revise" && (targetCandidate !== null ? task.span === undefined : task.target?.kind !== "chapter" || task.target.span === null)) {
      throw new StudioError("TARGET_REQUIRED", "返修前请圈选需要修改的原文。");
    }
    if ((task.intent === "draft" || task.allowDraft || task.audition) && task.target?.kind === "chapter" && task.target.span !== null) {
      throw new StudioError("TARGET_REQUIRED", "局部选区请使用返修，整章起草请选择本章或卷末。");
    }
    const referencedReply = (id: string | undefined): StudioMessage | null => {
      if (id === undefined) return null;
      const message = topic?.messages.find((entry) => entry.role === "assistant" && entry.id === id);
      if (message === undefined || task.intent !== "discuss") throw new StudioError("UNKNOWN_MESSAGE", "被引用的答复不属于当前讨论。");
      return { ...message, premises: premiseLine(topic!, message) };
    };
    const history = referencedReply(task.messageId);
    const optionMessage = task.optionMessageId === undefined || task.optionMessageId === task.messageId
      ? history
      : referencedReply(task.optionMessageId);
    const opinion = task.opinionId === undefined || topic === null ? null : topic.opinions.find((entry) => entry.id === task.opinionId) ?? null;
    if (opinion?.restrictedLocalOnly === true) throw new StudioError("NEEDS_REVIEW", LOCAL_OPINION_MESSAGE);
    if (task.opinionId !== undefined && (opinion === null ||
      (opinion.candidate === null ? targetCandidate !== null || !sameWritingTarget(opinion.target, task.target) :
        targetCandidate === null || !sameCandidate(opinion.candidate, targetCandidate.ref)))) {
      throw new StudioError("VERSION_CHANGED", "这条意见属于其他稿版，请打开原稿版后返修。");
    }
    if (opinion) {
      const selected = targetCandidate ? task.span : task.target?.kind === "chapter" ? task.target.span : null;
      if (task.intent !== "revise" || !selected || selected.from < opinion.span.from || selected.to > opinion.span.to ||
          opinion.target?.kind === "chapter" && task.target?.kind === "chapter" && opinion.target.fileHashHex !== task.target.fileHashHex) {
        throw new StudioError("VERSION_CHANGED", "选区已离开这条意见的原句，请在原处缩小选区或单独返修。");
      }
    }
    const base = targetCandidate !== null ? targetCandidate : parents.length === 1 ? parents[0]! : null;
    const inherit = base !== null && task.useCurrent !== true;
    const refs = inherit ? base.decisions : task.decisions;
    const decisions = refs.map((ref) => this.decision(ref, !inherit && !topic?.selectedDecisions.some((item) =>
      item.topicId === ref.topicId && sameCandidate(item, ref))));
    const origins = decisions.map((decision) => {
      const message = this.storedTopic(decision.ref.topicId).messages.find((entry) => entry.id === decision.messageId);
      if (message === undefined) throw new StudioError("UNKNOWN_DIRECTION", "所选决定缺少对应的讨论答复。");
      return { ...message, premises: premiseLine(this.storedTopic(decision.ref.topicId), message) };
    });
    const planningById = new Map<string, StudioMessage>();
    for (const message of [history, optionMessage, ...origins]) {
      if (message !== null && !planningById.has(message.id)) planningById.set(message.id, message);
    }
    const planning = [...planningById.values()];
    const inherited: CreativeLens[] = planning.flatMap((message) => message.expertise === undefined ? [] : message.expertise.lenses);
    const original = base === null ? undefined : topic?.runs.find((run) => run.id === base.runId);
    if (base !== null && original === undefined) return changed("找不到候选的原始任务，请核对稿版。", this.decorateTopic(topic!));
    if (inherit && original?.task.lenses !== undefined) inherited.push(...original.task.lenses);
    const context = task.contextId === undefined ? history : topic?.messages.find((item) => item.id === task.contextId && item.role === "assistant");
    if (context === undefined) throw new StudioError("UNKNOWN_MESSAGE", "这条前提不在本主题中。");
    // 同主题显式回复的讨论线已包含继承的前提，包含“全部撤回”的空快照。不能再从更早的选项补回。
    const originLines = origins.flatMap((origin, i) => premiseLine(this.storedTopic(refs[i]!.topicId), origin));
    const lines = originLines.filter((source) => context === null || source.topicId !== topicId);
    if (context !== null && topic !== null) lines.push(...premiseLine(topic, context));
    let adoptedVoice: AuthorPremise | null = null;
    if (task.continuation && task.target?.kind === "append" && task.scene?.pov === undefined &&
        !/(?:人称|视角|视点|全知)/u.test(task.instruction)) {
      const previous = checkAppend(task.target, this.repo.list(), this.repo);
      // 前章视角不授予新章人物知情权。无视角卡时只回取已采纳任务中作者明说的叙述方式。
      const adoption = topic?.adoptions.findLast((item) => item.chapterId === previous?.id);
      if (topic && adoption && !previous?.pov) {
        const source = this.candidate(topic, adoption.candidate);
        const resolved = currentPremises(source.premises ?? [], (id) => this.storedTopic(id), false);
        const voice = adoptedNarration(topic, source.ref.id, resolved.premises);
        if (voice.length === 1) adoptedVoice = voice[0]!;
      }
    }
    const basis = inherit && base.premises !== undefined ? base.premises : lines;
    const priorPremises = [...basis, ...originLines];
    if (topic !== null && optionMessage !== null) priorPremises.push(...premiseLine(topic, optionMessage));
    // 续章中讨论前提仍可更正，采纳稿只复用叙述方式。
    const resolvedRegular = currentPremises(basis, (id) => this.storedTopic(id), false);
    const extraVoice = adoptedVoice !== null && !basis.some((item) => item.topicId === adoptedVoice.topicId && item.messageId === adoptedVoice.messageId)
      ? currentPremises([adoptedVoice], (id) => this.storedTopic(id), true)
      : null;
    const resolved = extraVoice === null ? resolvedRegular : {
      premises: [...resolvedRegular.premises, ...extraVoice.premises],
      changed: resolvedRegular.changed || extraVoice.changed,
    };
    const correction = task.intent === "discuss" ? amendPremises(task.instruction, resolved.premises) : null;
    const premises = correction === null ? resolved.premises : correction;
    const changedLine = resolved.changed || correction !== null;
    const lenses = task.intent === "review" && task.reviewMode !== "continuity" ? [] :
      task.lenses === undefined ? suggestLenses(task.instruction, inherited) : task.lenses;
    const brief = briefFor(topic, { ...task, decisions: refs }, inherit ? base : null);
    const sample = brief && topic && task.target && task.intent === "draft" ? sampleFor(topic, brief.sample, task.target, refs) : undefined;
    const requested = task.intent === "draft" || task.allowDraft ? quotedLine(task.instruction)?.keep : undefined;
    if (requested && (requested.length > 1000 || !requested.trim())) throw new StudioError("NEEDS_REVIEW", "必留句需为 1 到 1000 字的原文。");
    const previousLock = base && topic ? this.candidateLock(topic, base) : undefined;
    const existing = brief?.keep || previousLock;
    if (requested && existing && !sameKeepLine(requested, existing)) {
      throw new StudioError("NEEDS_REVIEW", "指令与本章必留句不同。请在约定中更换或解除后再试。");
    }
    // 外层定界引号兼容重申同一必留句时，沿用完整原锁 existing，不丢失原有引号。
    const keep = existing || requested;
    if (task.intent === "revise" && targetCandidate) {
      for (const lock of new Set([previousLock, keep])) checkLock(lock, targetCandidate.text, task.span);
    }
    const allowDraft = task.allowDraft === true && task.unstuck !== true && task.craftMode === undefined &&
      task.target !== null && optionMessage !== null && optionMessage.options.length > 0;
    const framing = parents.length === 2 ? "\n只按【候选 A】、【候选 B】的面板标记取材，正式基稿不是候选。按作者要求合写为一份连续章稿。" : "";
    const restricted = task.restricted || original?.task.restricted || context?.restricted || planning.some((reply) => reply.restricted) ||
      parents.some((parent) => topic?.runs.find((run) => run.id === parent.runId)?.task.restricted) ||
      limitedInstruction(task.instruction) || premises.some((p) => limitedInstruction(p.text));
    const sourceScene = inherit ? base.scene : task.scene;
    const scene = task.polish === "style" && task.scene?.styleId !== undefined ? { ...sourceScene, styleId: task.scene.styleId } : sourceScene;
    return { brief, sample, keep, ...this.privacyInputs({ priorPremises, premises }),
      task: { ...task, decisions: refs, lenses, scene, ...(restricted ? { restricted: true } : {}) },
      targetCandidate, parents, decisions, history, optionMessage, planning, opinion, premises, priorPremises, changedLine, correction: correction !== null,
      system: taskInstructions(task.intent, allowDraft, task.reviewMode, task.matrix, task.audition, {
        unstuck: task.unstuck, readerJury: task.readerJury, raceVariant: task.raceVariant,
        hasKeep: Boolean(keep), microPolish: task.microPolish, rehearsal: task.rehearsal,
        craftMode: task.craftMode, hookArchetype: task.hookArchetype, restricted: Boolean(restricted),
      }) + framing, strict: false };
  }

  private *privateNoteSources() {
    for (const topic of this.store.current.topics) {
      if (topic.privateNote) yield { text: topic.privateNote, minimum: 3 };
      for (const message of topic.messages) {
        for (const option of message.options) if (option.secret) yield { text: option.secret, minimum: 4 };
      }
      for (const { option } of topic.decisions) if (option.secret) yield { text: option.secret, minimum: 4 };
    }
  }

  private privateNotes() {
    return [...new Set(Array.from(this.privateNoteSources(), ({ text }) => text))];
  }

  private privateNoteClauses() {
    const clauses = new Set<string>();
    for (const { text, minimum } of this.privateNoteSources()) {
      for (const clause of extractNoteClauses(text, minimum)) clauses.add(clause);
    }
    return [...clauses];
  }

  private allCandidateBodies(): readonly string[] {
    return this.store.current.topics.flatMap((topic) => topic.candidates.map((candidate) => candidate.text));
  }

  private privacyInputs({ priorPremises, premises }: Pick<GroundingInput, "priorPremises" | "premises">): PrivacyInputs {
    const edits = new Map([...priorPremises, ...premises].map(({ topicId, messageId }) => [JSON.stringify([topicId, messageId]),
      this.storedTopic(topicId).messages.find((item) => item.id === messageId)?.premiseEdit]));
    return { edits, privateNotes: this.privateNotes(), privateNoteClauses: this.privateNoteClauses(),
      relatedCandidateBodies: this.allCandidateBodies() };
  }

  private checkedPrivacy(input: GroundingInput, basePrivacy: string): PrivacyInputs {
    const live = this.privacyInputs(input);
    if (privacySnapshot(live) !== basePrivacy) {
      throw new StudioError("NEEDS_REVIEW", "前提或保密范围已变化，请按当前约定重新发起。");
    }
    return live;
  }

  private blindSecrets(prepared: Grounded) {
    return this.currentBookSecrets(prepared.chapters, prepared.visibleFactKeys, prepared.publicTerms);
  }

  private currentBookSecrets(chapters: Grounded["chapters"], visibleFacts: ReadonlySet<string>, publicTerms: ReadonlySet<string>): SecretBundle {
    const listing = this.repo.list();
    const secrets = foreshadowNotes(listing);
    for (const note of this.privateNotes()) secrets.add(note);
    const publicNames = new Set(Array.from(publicTerms, normalizedClue));
    const collectNotes = (body: string) => {
      for (const { fromU16, toU16 } of privateNoteRanges(body)) {
        secrets.add(body.slice(fromU16, toU16).replace(/^[^\S\r\n\u2028\u2029]*%%/u, "").trim());
      }
    };
    for (const { note, body } of chapters.values()) {
      if (note?.trim()) secrets.add(note);
      collectNotes(body);
    }
    for (const body of this.allCandidateBodies()) collectNotes(body);
    for (const entry of listing.entities) {
      const doc = this.repo.read({ id: entry.id });
      if (doc.kind !== "entity") throw new StudioError("TARGET_CHANGED", "设定在取材时已发生变化，请刷新目录。");
      for (const fact of doc.facts) {
        if (!visibleFacts.has(`${doc.id}:${fact.id}`)) secrets.add(fact.text);
      }
    }
    return { secrets: [...secrets], publicNames };
  }

  private assertBlindOpinion({ opinion }: GroundingInput, prepared: Grounded): void {
    // 兼容未打标的历史意见，也防止预览后新登记的底牌随返修或工具续轮出站。
    if (opinion?.kind === "blind") {
      const topic = this.store.current.topics.find((entry) => entry.opinions.some((item) => item.id === opinion.id));
      const originRun = topic?.runs.find((run) => run.opinionIds.includes(opinion.id));
      if (touchesBlindSecret(opinion.text, this.blindSecrets(prepared), originRun?.blindPrediction)) {
        throw new StudioError("NEEDS_REVIEW", LOCAL_OPINION_MESSAGE);
      }
    }
  }

  private assertSafeToDispatch(input: GroundingInput, basePrivacy: string, prepared?: Grounded): void {
    this.checkedPrivacy(input, basePrivacy);
    if (!prepared) return;
    this.assertBlindOpinion(input, prepared);
    if (currentBookVersion(this.repo) !== prepared.bookVersion) {
      throw new StudioError("NEEDS_REVIEW", "书稿或保密范围在等待期间已变化，请重新核对参考。");
    }
  }

  private async ground(input: GroundingInput, basePrivacy = privacySnapshot(input)): Promise<Grounded> {
    if (input.opinion?.restrictedLocalOnly) throw new StudioError("NEEDS_REVIEW", LOCAL_OPINION_MESSAGE);
    const live = this.checkedPrivacy(input, basePrivacy);
    const prepared = await groundTask(this.repo, this.index, {
      ...input,
      ...live,
      chapterSeals: input.chapterSeals ?? this.store.listChapterSeals(),
      blueprint: input.blueprint !== undefined ? input.blueprint : this.store.getBlueprint(),
    });
    this.checkedPrivacy(input, basePrivacy);
    this.assertBlindOpinion(input, prepared);
    if (input.task.intent === "review" && prepared.object === null && !prepared.preview.blocked) {
      throw new StudioError("TARGET_REQUIRED", "请选择可审阅的稿件或原文。");
    }
    return prepared;
  }

  isClosed(): boolean {
    return this.closed;
  }

  get directorSignal(): AbortSignal {
    return this.directorAbort.signal;
  }

  async resolveDirectorProfile(profileId: string): Promise<BoundProfile> {
    if (this.closed) throw new StudioError("WORKSPACE_CLOSED", "创作会话已断开。");
    let profile: BoundProfile | null;
    if (this.guard) {
      const ctx = this.directorOpContext.getStore();
      if (ctx !== undefined) {
        const pinKey = `${ctx.runId}:${profileId}`;
        if (!ctx.pinnedProfiles.has(profileId)) {
          const resolved = await this.guard.resolveDetailed(profileId, this.repo.mountId);
          if (this.closed) throw new StudioError("WORKSPACE_CLOSED", "创作会话已断开。");
          if (!resolved.ok || resolved.profile.id !== profileId) {
            throw new StudioError("PROFILE_REQUIRED", profileDenialMessage(resolved.ok ? "invalid_response" : resolved.reason, "prepare"));
          }
          this.guard.pinRun(pinKey, this.repo.mountId, resolved.profile, resolved.stateVersion);
          ctx.pinnedProfiles.add(profileId);
          profile = resolved.profile;
        } else {
          const verified = await this.guard.verifyRunContinuation(pinKey, this.repo.mountId);
          if (this.closed) throw new StudioError("WORKSPACE_CLOSED", "创作会话已断开。");
          if (!verified.ok || verified.profile.id !== profileId) {
            throw new StudioError("PROFILE_REQUIRED", profileDenialMessage(verified.ok ? "invalid_response" : verified.reason, "continue"));
          }
          profile = verified.profile;
        }
      } else {
        const resolved = await this.guard.resolveDetailed(profileId, this.repo.mountId);
        if (this.closed) throw new StudioError("WORKSPACE_CLOSED", "创作会话已断开。");
        if (!resolved.ok || resolved.profile.id !== profileId) {
          throw new StudioError("PROFILE_REQUIRED", profileDenialMessage(resolved.ok ? "invalid_response" : resolved.reason, "prepare"));
        }
        profile = resolved.profile;
      }
    } else {
      profile = await this.resolveProfile(profileId, this.repo.mountId);
      if (this.closed) throw new StudioError("WORKSPACE_CLOSED", "创作会话已断开。");
      if (profile === null || profile.id !== profileId) {
        throw new StudioError("PROFILE_REQUIRED", profileDenialMessage(undefined, "prepare"));
      }
    }
    return profile;
  }

  assertDirectorProfileActive(profileId: string): void {
    if (this.closed) throw new StudioError("WORKSPACE_CLOSED", "创作会话已断开。");
    if (!this.guard) return;
    const ctx = this.directorOpContext.getStore();
    if (ctx === undefined || !ctx.pinnedProfiles.has(profileId)) return;
    const reason = this.guard.isRunInvalidated(`${ctx.runId}:${profileId}`);
    if (reason !== null) {
      throw new StudioError("PROFILE_REQUIRED", profileDenialMessage(reason, "continue"));
    }
  }

  getBlueprint(): StoryDirectorBlueprint | null {
    return this.store.getBlueprint();
  }

  saveBlueprint(blueprint: StoryDirectorBlueprint | null): StoryDirectorBlueprint | null {
    return this.store.saveBlueprint(blueprint);
  }

  private async runDirectorOp<T>(fn: () => Promise<T>): Promise<T> {
    this.activeDirectorCount += 1;
    const ctx = { runId: `director_${randomUUID()}`, pinnedProfiles: new Set<string>() };
    try {
      return await this.directorOpContext.run(ctx, fn);
    } finally {
      this.activeDirectorCount -= 1;
      if (this.guard) {
        for (const pid of ctx.pinnedProfiles) {
          this.guard.releaseRun(`${ctx.runId}:${pid}`);
        }
      }
    }
  }

  deconstructHitSample(input: {
    readonly sampleText: string;
    readonly sampleTitle?: string;
    readonly profileId: string;
  }): Promise<HitNovelDna> {
    return this.runDirectorOp(() => runDeconstructHitSample(this, input));
  }

  generateStoryBlueprint(input: {
    readonly idea: string;
    readonly channel: WebNovelChannel;
    readonly referenceDna?: HitNovelDna;
    readonly profileId: string;
  }): Promise<StoryDirectorBlueprint> {
    return this.runDirectorOp(() => runGenerateStoryBlueprint(this, input));
  }

  regenerateChapterBeats(input: {
    readonly order: number;
    readonly twistHint?: string;
    readonly profileId: string;
  }): Promise<StoryDirectorBlueprint> {
    return this.runDirectorOp(() => runRegenerateChapterBeats(this, input));
  }

  draftChapterByBeats(input: {
    readonly chapterId?: string;
    readonly order: number;
    readonly beatPlan: ChapterBeatPlan;
    readonly targetChars: number;
    readonly profileId: string;
    readonly onProgress?: (progress: DirectorDraftProgress) => void;
  }): Promise<DirectorDraftResult> {
    return this.runDirectorOp(() => runDraftChapterByBeats(this, input));
  }

  refineDirectorDraft(input: {
    readonly candidateRef: CandidateRef;
    readonly order: number;
    readonly beatPlan: ChapterBeatPlan;
    readonly mode: DirectorRefineMode;
    readonly hint?: string;
    readonly profileId: string;
    readonly onProgress?: (progress: DirectorDraftProgress) => void;
  }): Promise<DirectorDraftResult> {
    return this.runDirectorOp(() => runRefineDirectorDraft(this, input));
  }

  bootstrapBlueprintFromManuscript(input: {
    readonly channel: WebNovelChannel;
    readonly hint?: string;
    readonly profileId: string;
  }): Promise<StoryDirectorBlueprint> {
    return this.runDirectorOp(() => runBootstrapBlueprintFromManuscript(this, input));
  }

  cascadeUpdatePlannedBeats(input: {
    readonly fromOrder: number;
    readonly driftReason?: string;
    readonly profileId: string;
  }): Promise<StoryDirectorBlueprint> {
    return this.runDirectorOp(() => runCascadeUpdatePlannedBeats(this, input));
  }

  regenerateTitleCandidates(input: {
    readonly profileId: string;
  }): Promise<StoryDirectorBlueprint> {
    return this.runDirectorOp(() => runRegenerateTitleCandidates(this, input));
  }

  generateChapterAuthorNote(input: {
    readonly chapterId: string;
    readonly order: number;
    readonly profileId: string;
  }): Promise<ChapterAuthorNote> {
    return this.runDirectorOp(() => runGenerateChapterAuthorNote(this, input));
  }

  listChapterSeals(): readonly ChapterSealBundle[] {
    return this.store.listChapterSeals();
  }

  async sealChapter(input: { readonly chapterId: string; readonly profileId: string }): Promise<ChapterSealBundle> {
    const gen = (this.sealGenerations.get(input.chapterId) ?? 0) + 1;
    this.sealGenerations.set(input.chapterId, gen);
    return this.runDirectorOp(async () => {
      const profile = await this.resolveDirectorProfile(input.profileId);
      const bundle = await runChapterSeal({
        repo: this.repo,
        chapterId: input.chapterId,
        profile,
        signal: this.directorSignal,
      });
      if (this.closed) throw new StudioError("WORKSPACE_CLOSED", "创作会话已断开。");
      if (this.sealGenerations.get(input.chapterId) !== gen) {
        throw new StudioError("TARGET_CHANGED", "封章任务已过期，请按最新正文重新封章。");
      }
      let currentDoc: BookChapterDocument;
      try {
        currentDoc = chapterDocument(this.repo, input.chapterId);
      } catch {
        throw new StudioError("TARGET_CHANGED", "目标章节已不存在或不可读取，已中止写入旧封章记忆。");
      }
      if (currentDoc.fileHashHex !== bundle.fileHashHex) {
        throw new StudioError("TARGET_CHANGED", "封章期间正文已修改，已拦截过期封章记忆。");
      }
      this.store.upsertChapterSeal(bundle);
      return bundle;
    });
  }

  async preview(topicId: string | null, task: StudioTaskInput) {
    return (await this.ground(this.taskInputs(topicId, task))).preview;
  }

  get hasActiveRun() { return this.active.size > 0; }
  get hasActiveDirectorOp() { return this.activeDirectorCount > 0; }

  private assertProfileReadyForPrepare(task: StudioTaskInput, afterResolve: boolean): void {
    if (!this.guard) return;
    if (this.guard.isCorrupt()) {
      throw new StudioError("PROFILE_REQUIRED", profileDenialMessage("corrupt", "prepare"));
    }
    if (task.profileVersion === undefined) {
      throw new StudioError("PROFILE_REQUIRED", profileDenialMessage("version_mismatch", "prepare"));
    }
    const state = this.guard.getKnownState(task.profileId);
    if (state === undefined) return;
    if (state.state === "disabled" || state.state === "corrupt") {
      throw new StudioError("PROFILE_REQUIRED", profileDenialMessage(state.state, "prepare"));
    }
    if (afterResolve && state.state !== "active") {
      throw new StudioError("PROFILE_REQUIRED", profileDenialMessage(state.state, "prepare"));
    }
    if (state.stateVersion !== task.profileVersion) {
      throw new StudioError("PROFILE_REQUIRED", profileDenialMessage("version_mismatch", "prepare"));
    }
  }

  private async verifyActiveProfile(
    active: ActiveRun,
    profile: BoundProfile,
  ): Promise<{ readonly ok: true } | { readonly ok: false; readonly reason: ProfileGuardDenialReason }> {
    if (!this.guard) return { ok: true };
    const verified = await this.guard.verifyRunContinuation(active.state.id, this.repo.mountId);
    active.abort.signal.throwIfAborted();
    if (!verified.ok) {
      return { ok: false, reason: verified.reason };
    }
    const next = verified.profile;
    if (next.id !== profile.id || next.kind !== profile.kind || next.model !== profile.model ||
        next.baseUrl !== profile.baseUrl || next.apiKey !== profile.apiKey) {
      return { ok: false, reason: "invalid_response" };
    }
    return { ok: true };
  }

  async prepareRun(topicId: string, task: StudioTaskInput): Promise<{ runId: string; start(): void }> {
    if (task.raceVariant !== undefined) task = structuredClone(task);
    const input = this.taskInputs(topicId, task, true);
    const basePrivacy = privacySnapshot(input);
    // 准备期在触发解密前先以本地已知状态与预览版本做零解密前置校验；再带 expectedStateVersion 交由 Main 非解密前置复核。
    this.assertProfileReadyForPrepare(task, false);
    let profile: BoundProfile | null;
    let resolvedStateVersion: number | undefined = task.profileVersion;
    if (this.guard) {
      const resolved = await this.guard.resolveDetailed(task.profileId, this.repo.mountId, {
        expectedStateVersion: task.profileVersion,
      });
      if (this.closed) throw new StudioError("WORKSPACE_CLOSED", "创作会话已断开。");
      if (!resolved.ok || resolved.profile.id !== task.profileId) {
        throw new StudioError(
          "PROFILE_REQUIRED",
          profileDenialMessage(resolved.ok ? "invalid_response" : resolved.reason, "prepare"),
        );
      }
      profile = resolved.profile;
      if (resolved.stateVersion !== undefined) resolvedStateVersion = resolved.stateVersion;
    } else {
      profile = await this.resolveProfile(task.profileId, this.repo.mountId);
      if (this.closed) throw new StudioError("WORKSPACE_CLOSED", "创作会话已断开。");
      if (profile === null || profile.id !== task.profileId) {
        throw new StudioError("PROFILE_REQUIRED", profileDenialMessage(undefined, "prepare"));
      }
    }
    this.assertProfileReadyForPrepare(task, true);
    const budget = { maxTokens: profile.contextWindow - profile.maxOutputTokens };
    const preflight = await this.ground({ ...input, budget }, basePrivacy);
    this.assertSafeToDispatch(input, basePrivacy);
    this.assertGrounded(preflight, task);
    if (this.closed) throw new StudioError("WORKSPACE_CLOSED", "创作会话已断开。");
    this.assertProfileReadyForPrepare(task, true);
    if (this.active.size >= MAX_ACTIVE_RUNS) throw new StudioError("TOO_MANY_RUNS", "当前书已有多项运行，请等待或停止其中一项。");
    const topic = this.storedTopic(topicId);
    const savedTask = persistedTask(input, preflight.chapters);
    if (topic.revision !== task.expectedRevision && !this.matchesRacePeer(topic, task, savedTask)) {
      return changed("准备期间主题已变化，请确认使用的版本。", this.decorateTopic(topic));
    }
    const run: StudioRun = { id: randomUUID(), task: { ...savedTask, briefVersion: input.brief?.version,
      keep: input.keep, premises: preflight.premises, id: randomUUID(), topicId }, state: "running", phase: "grounding", preview: "",
      message: null, usage: null, materials: preflight.preview.materials, result: null, opinionIds: [], at: Date.now() };
    const message: StudioMessage = { id: run.task.id, role: "author", text: task.instruction, options: [], target: savedTask.target };
    this.store.updateTopic(this.reviseTopic(topic, { chapterIds: relatedChapters(topic, task.target), messages: [...topic.messages, message], runs: [...topic.runs, run] }));
    const previous = topic.runs.at(-1);
    if (previous) this.raceSnapshots.delete(previous.id);
    if (task.raceVariant !== undefined && topic.revision === task.expectedRevision) {
      this.raceSnapshots.set(run.id, raceTaskSnapshot(task));
    }
    const active = { state: run, abort: new AbortController(), basePrivacy };
    this.guard?.pinRun(run.id, this.repo.mountId, profile, resolvedStateVersion);
    this.active.set(run.id, active);
    return { runId: run.id, start: () => { void this.execute(active, { ...input, strict: false, budget }, profile); } };
  }

  private assertGrounded(prepared: Grounded, task: StudioTaskInput) {
    if (task.weaveForeshadowIds?.length) {
      const allowed = new Set(prepared.preview.openThreadItems?.filter((item) => item.hasPublicPlant).map((item) => item.id));
      if (task.weaveForeshadowIds.some((id) => !allowed.has(id))) {
        throw new StudioError("NEEDS_REVIEW", "只能织入已埋下并对当前视角公开的伏笔，备注会留在本机。");
      }
    }
    if (prepared.preview.blocked) throw new StudioError("NEEDS_REVIEW", prepared.preview.notices.join(" ") || "请先复核本次参考。");
  }

  cancel(id: string): { accepted: boolean } {
    const run = this.active.get(id);
    if (run === undefined) return { accepted: false };
    run.abort.abort();
    return { accepted: true };
  }

  private event(run: StudioRun, notice: StudioRunNotice) {
    if (!this.closed) this.emit({ ...notice, type: "studio_event", mountId: this.repo.mountId, topicId: run.task.topicId, runId: run.id });
  }

  private async rounds(active: ActiveRun, input: GroundingInput, profile: BoundProfile, usages: (StudioUsage | null)[]) {
    const { stream } = await import("@zhibi/cloud");
    const { basePrivacy } = active;
    const turns: NarrativeToolTurn[] = [];
    for (let round = 0; round < MAX_ROUNDS; round += 1) {
      // 最后一轮只交付结果。此前的工具问答仍须与本轮正文按同一规则重新编译。
      const prepared = await this.ground({ ...input, turns, finalRound: round + 1 === MAX_ROUNDS }, basePrivacy);
      active.abort.signal.throwIfAborted();
      this.assertGrounded(prepared, input.task);
      if (prepared.compileResult.kind !== "approved") throw new StudioError("NEEDS_REVIEW", "本次创作材料待核对。");
      // 准备完成并经历取材/工具等待后，首轮与全部后续回合开流前均统一实时复核同一档案。
      // 已受理任务纯改名不误杀；停用、损坏、快速恢复、外部篡改或绑定漂移均安全中止、不转投、不重试。
      if (this.guard) {
        const verified = await this.verifyActiveProfile(active, profile);
        if (!verified.ok) {
          throw new StudioError("PROFILE_REQUIRED", profileDenialMessage(verified.reason, "continue"));
        }
      } else if (usages.length > 0) {
        const next = await this.resolveProfile(profile.id, this.repo.mountId);
        active.abort.signal.throwIfAborted();
        if (!next || next.id !== profile.id || next.kind !== profile.kind || next.model !== profile.model ||
            next.baseUrl !== profile.baseUrl || next.apiKey !== profile.apiKey) {
          throw new StudioError("PROFILE_REQUIRED", profileDenialMessage("invalid_response", "continue"));
        }
      }
      active.state = { ...active.state, phase: "streaming", materials: prepared.preview.materials };
      this.event(active.state, { event: "phase", phase: "streaming" });
      let response = "";
      let display = "";
      let ending: Extract<CloudEvent, { type: "round" }> | null = null;
      // SDK 异步准备期间仍可能新增底牌。传输层只返回通用错误，原始原因只在本机保留。
      let beforeSendError: unknown = null;
      const beforeSend = () => {
        try {
          active.abort.signal.throwIfAborted();
          this.assertSafeToDispatch(input, basePrivacy, prepared);
        } catch (error) {
          if (beforeSendError === null) beforeSendError = error;
          throw error;
        }
      };
      let thinkingNotified = false;
      let hasDelta = false;
      const streamOptions: StreamOptions = {
        beforeSend,
        onThinking: () => {
          if (thinkingNotified || hasDelta || active.abort.signal.aborted) return;
          thinkingNotified = true;
          this.event(active.state, { event: "thinking" });
        },
        ...(profile.kind === "anthropic" ? { cacheRetention: "short" as const } : {}),
      };
      this.assertSafeToDispatch(input, basePrivacy, prepared);
      for await (const cloud of stream(prepared.compileResult.request, profile, active.abort.signal, streamOptions)) {
        active.abort.signal.throwIfAborted();
        if (cloud.type === "delta") {
          if (cloud.text.length > 0) hasDelta = true;
          response += cloud.text;
          if (response.length > MAX_STUDIO_TEXT) throw new StudioError("OUTPUT_LIMIT", "收到的模型内容超过稿件上限。");
          if (input.task.intent === "draft" || input.task.intent === "revise") {
            const next = prose(response, input.task.intent);
            if (next.length > display.length) this.event(active.state, { event: "delta", text: next.slice(display.length) });
            display = next;
            active.state = { ...active.state, preview: display };
          }
        } else {
          if (ending !== null) throw new StudioError("MODEL_STREAM", "模型返回了多个结束事件。");
          ending = cloud;
        }
      }
      if (beforeSendError !== null) throw beforeSendError;
      if (ending === null) throw new StudioError("MODEL_STREAM", "模型流已中断，未收到结束原因。");
      usages.push(ending.usage);
      active.state = { ...active.state, usage: usageOver(usages) };
      this.event(active.state, { event: "usage", usage: active.state.usage });
      if (ending.reason === "stop") return { response, prepared, cleanStop: true };
      if (ending.reason !== "toolUse") throw new StudioError(`MODEL_${ending.reason.toUpperCase()}`, failedRound(ending.reason, input.task.intent));
      if (!prepared.compileResult.request.tools || ending.calls.length === 0 || round + 1 === MAX_ROUNDS) {
        throw new StudioError("MODEL_TOOL_LIMIT", "查据回合未完成。可调整指令或手工选择前文后重新发送。");
      }
      if (this.guard) {
        const verified = await this.verifyActiveProfile(active, profile);
        if (!verified.ok) {
          throw new StudioError("PROFILE_REQUIRED", profileDenialMessage(verified.reason, "continue"));
        }
        // 筛查本身可能查实体索引，先核对上轮授权，再用当前材料筛查询词。
        this.assertSafeToDispatch(input, basePrivacy, prepared);
      }
      active.state = { ...active.state, phase: "tool", preview: "" };
      this.event(active.state, { event: "phase", phase: "tool" });
      const calls = ending.calls;
      const probe = { calls, results: calls.map(({ id }) => ({ id, sources: [] })) };
      const screened = await this.ground({ ...input, turns: [...turns, probe] }, basePrivacy);
      active.abort.signal.throwIfAborted();
      this.assertGrounded(screened, input.task);
      this.assertSafeToDispatch(input, basePrivacy, screened);
      const permitted = new Set(screened.compileResult.manifest.filter((entry) => entry.role === "tool-query" && entry.state === "included")
        .map((entry) => entry.id));
      const results = await Promise.all(calls.map(async (call) => {
        if (!permitted.has(`tool:${round}:${call.id}`)) return { id: call.id, sources: [] };
        const hits = await findSource(this.index, call.query, screened.preview.materials, screened.chapters);
        return { id: call.id, sources: hits.slice(0, MAX_TOOL_HITS).map((hit, i) => ({ id: `tool:${round}:${call.id}:${i}`,
          role: "tool-result" as const, evidence: evidenceFromHit(hit) })) };
      }));
      this.assertSafeToDispatch(input, basePrivacy, screened);
      turns.push({ calls, results });
    }
    throw new StudioError("MODEL_TOOL_LIMIT", "查据回合已用完。");
  }

  private async deepRefineDraft(
    active: ActiveRun,
    input: GroundingInput,
    prepared: Grounded,
    v1: StudioCandidate,
    profile: BoundProfile,
    usages: (StudioUsage | null)[],
  ): Promise<StudioCandidate | null> {
    const { stream } = await import("@zhibi/cloud");
    const { basePrivacy } = active;
    const secretBundle = this.blindSecrets(prepared);
    const localLeakDetected = touchesBlindSecret(v1.text, secretBundle);

    const streamSingleRound = async (
      roundInput: GroundingInput,
      roundPrepared: Grounded,
    ): Promise<{ readonly response: string; readonly cleanStop: boolean }> => {
      if (this.guard) {
        const verified = await this.verifyActiveProfile(active, profile);
        if (!verified.ok) throw new StudioError("PROFILE_REQUIRED", profileDenialMessage(verified.reason, "continue"));
      } else {
        const next = await this.resolveProfile(profile.id, this.repo.mountId);
        active.abort.signal.throwIfAborted();
        if (!next || next.id !== profile.id || next.kind !== profile.kind || next.model !== profile.model ||
            next.baseUrl !== profile.baseUrl || next.apiKey !== profile.apiKey) {
          throw new StudioError("PROFILE_REQUIRED", profileDenialMessage("invalid_response", "continue"));
        }
      }
      let beforeSendError: unknown = null;
      const beforeSend = () => {
        try {
          active.abort.signal.throwIfAborted();
          this.assertSafeToDispatch(roundInput, basePrivacy, roundPrepared);
        } catch (error) {
          if (beforeSendError === null) beforeSendError = error;
          throw error;
        }
      };
      const streamOptions: StreamOptions = {
        beforeSend,
        ...(profile.kind === "anthropic" ? { cacheRetention: "short" as const } : {}),
      };
      this.assertSafeToDispatch(roundInput, basePrivacy, roundPrepared);
      let response = "";
      let ending: Extract<CloudEvent, { type: "round" }> | null = null;
      if (roundPrepared.compileResult.kind !== "approved") {
        throw new StudioError("NEEDS_REVIEW", "深度精写复核材料被拦截。");
      }
      for await (const cloud of stream(roundPrepared.compileResult.request, profile, active.abort.signal, streamOptions)) {
        active.abort.signal.throwIfAborted();
        if (cloud.type === "delta") {
          response += cloud.text;
          if (response.length > MAX_STUDIO_TEXT) throw new StudioError("OUTPUT_LIMIT", "深度精写响应超过长度上限。");
        } else {
          if (ending !== null) throw new StudioError("MODEL_STREAM", "模型返回了多个结束事件。");
          ending = cloud;
        }
      }
      if (beforeSendError !== null) throw beforeSendError;
      if (ending === null) throw new StudioError("MODEL_STREAM", "模型流已中断，未收到结束原因。");
      usages.push(ending.usage);
      active.state = { ...active.state, usage: usageOver(usages) };
      this.event(active.state, { event: "usage", usage: active.state.usage });
      if (ending.reason !== "stop") {
        const message = ending.reason === "toolUse"
          ? "模型在无工具回合返回了工具调用，已中止。"
          : failedRound(ending.reason, roundInput.task.intent);
        throw new StudioError(`MODEL_${ending.reason.toUpperCase()}`, message);
      }
      return { response, cleanStop: true };
    };

    const issuesToFix: string[] = [];
    if (localLeakDetected) {
      issuesToFix.push("初稿疑似提前触及尚未公开的幕后信息或未来设定，请删除提前点破悬念的表述，只保留当前视角合理可见的动作与线索。");
    }

    // 1 轮有界暗审（无工具、单回合），检查时间线倒流/连续性吃书、专名票证改写、中英混写与防泄底红线。
    const auditSystem = [
      "你是中文长篇小说的深度暗审编辑。请审阅这份初稿，仅挑出真正影响成稿质量的硬伤：",
      "1. 时间线倒流或钟点重演（例如前章已过五点半交班离场，本章开头却退回五点半前重演值班）、人物所在地点无故瞬移回退，或与已获准前文事实/人物状态/视角矛盾的连续性吃书；",
      "2. 擅自篡改前文已确立的人物姓名、姓氏、票据字样、日期或编号；",
      "3. 中文叙述里夹杂无意义英文单词（如把“坚持”漏写成英文）、明显的 AI 总结腔、翻译腔、说教式章尾或用心理说明替代具体动作；",
      "4. 越权描写非视角人物内心或提前泄底。",
      '只输出严格 JSON：{"pass":true或false,"issues":[{"quote":"初稿原句","reason":"具体硬伤","fix":"定向改法"}]}。若无实质硬伤，返回 {"pass":true,"issues":[]}。',
    ].join("\n");
    const auditInput: GroundingInput = {
      ...input,
      task: {
        ...input.task,
        intent: "review",
        reviewMode: "continuity",
        candidate: v1.ref,
        instruction: "请对初稿做连续性吃书、AI 腔与防泄底暗审。",
      },
      targetCandidate: v1,
      parents: [],
      system: auditSystem,
      finalRound: true,
      strict: false,
    };
    const auditPrepared = await this.ground(auditInput, basePrivacy);
    active.abort.signal.throwIfAborted();
    if (auditPrepared.compileResult.kind === "approved") {
      const { response: auditRaw } = await streamSingleRound(auditInput, auditPrepared);
      const trimmed = auditRaw.trim();
      const fenced = /^```(?:json)?[ \t]*\r?\n([\s\S]*?)\r?\n```$/u.exec(trimmed);
      const parsed = JSON.parse(fenced ? fenced[1]!.trim() : trimmed) as unknown;
      if (parsed !== null && typeof parsed === "object" && !Array.isArray(parsed)) {
        const obj = parsed as Record<string, unknown>;
        if (obj.pass === false && Array.isArray(obj.issues)) {
          for (const rawItem of obj.issues.slice(0, 5)) {
            if (rawItem === null || typeof rawItem !== "object" || Array.isArray(rawItem)) continue;
            const item = rawItem as Record<string, unknown>;
            const quote = typeof item.quote === "string" ? item.quote.trim() : "";
            const reason = typeof item.reason === "string" ? item.reason.trim() : "";
            const fix = typeof item.fix === "string" ? item.fix.trim() : "";
            const combined = `${quote}\n${reason}\n${fix}`;
            // 暗审意见本身若触及本机未公开底牌，严禁流入自修请求。
            if (touchesBlindSecret(combined, secretBundle)) {
              if (!localLeakDetected) {
                issuesToFix.push("初稿某处疑似触及尚未公开的幕后信息，请删去提前点破悬念的语句。");
              }
              continue;
            }
            if (reason || fix) {
              issuesToFix.push([quote ? `原句「${quote}」` : "", reason, fix ? `改法：${fix}` : ""].filter(Boolean).join("；"));
            }
          }
        }
      }
    }

    if (issuesToFix.length === 0) return null;

    // 命中真实问题：执行至多 1 轮定向自修（无工具、单回合）。
    const revisionInstruction = [
      input.task.instruction,
      "以下为初稿暗审发现的定向问题，请逐项修正后重新输出完整章稿，保留其余精彩场面与原有节奏：",
      ...issuesToFix.map((line, i) => `${i + 1}. ${line}`),
    ].join("\n");
    const reviseInput: GroundingInput = {
      ...input,
      task: {
        ...input.task,
        intent: "draft",
        instruction: revisionInstruction,
        parents: [v1.ref],
      },
      targetCandidate: null,
      parents: [v1],
      system: taskInstructions("draft", false, undefined, false, false, {
        raceVariant: input.task.raceVariant,
        hasKeep: Boolean(input.keep),
      }),
      finalRound: true,
      strict: false,
    };
    const revisePrepared = await this.ground(reviseInput, basePrivacy);
    active.abort.signal.throwIfAborted();
    if (revisePrepared.compileResult.kind !== "approved") return null;
    const { response: revResponse, cleanStop: revCleanStop } = await streamSingleRound(reviseInput, revisePrepared);
    const v2Draft = readDraft(revResponse, { cleanStop: revCleanStop, fallbackTitle: v1.title, keep: active.state.task.keep });
    checkLock(active.state.task.keep, v2Draft.body);
    if (v2Draft.body.trim() === v1.text.trim()) return null;
    const target = v1.target;
    const title = target.kind === "append" && target.authorTitle === true ? target.title : v2Draft.title;
    const source = prepared.object;
    const retained = source?.kind === "chapter" ? [...sentenceRanges(source.text)]
      .filter(({ fromU16, toU16 }) => v2Draft.body.includes(source.text.slice(fromU16, toU16))) : undefined;
    return {
      ...v1,
      ref: { id: v1.ref.id, version: 2 },
      title,
      text: v2Draft.body,
      retained,
      parents: [v1.ref],
      replacement: target.kind === "chapter" && target.cursor !== undefined ? v2Draft.body : null,
      at: Date.now(),
    };
  }

  private async execute(active: ActiveRun, input: GroundingInput, profile: BoundProfile) {
    const usages: (StudioUsage | null)[] = [];
    try {
      let { response, prepared, cleanStop } = await this.rounds(active, input, profile, usages);
      active.abort.signal.throwIfAborted();
      const { task } = active.state;
      let reply: StudioMessage | undefined;
      let results: StudioCandidate[] = [];
      let opinions: StudioOpinion[] = [];
      let effectiveTask = input.task;
      let decisionRefs = task.decisions;
      const line = input.correction || task.audition || task.continuation ? prepared.premises : extendLine(task, prepared.premises, task.topicId, task.id);
      if (task.intent === "discuss") {
        const discussion = readDiscussion(
          response,
          input.task.lenses,
          task.matrix,
          task.audition,
          prepared.choices,
          task.unstuck === true || task.craftMode !== undefined,
          task.craftMode,
          Boolean(task.rehearsal?.length),
        );
        reply = { id: randomUUID(), role: "assistant", text: discussion.reply, target: task.target,
          replyTo: task.id, premises: line, restricted: task.restricted,
          ...("samples" in discussion ? { samples: discussion.samples } : {}),
          ...("outline" in discussion ? { outline: discussion.outline } : {}),
          ...(discussion.expertise === undefined ? {} : { expertise: discussion.expertise }),
          options: discussion.options.map((option) => ({ ...option, id: randomUUID() })) };
        if (discussion.choice !== null) {
          const history = input.optionMessage;
          const option = history?.options[discussion.choice.number - 1];
          if (task.allowDraft !== true || task.target === null || history === null || option === undefined) {
            throw new StudioError("DIRECTION_UNCLEAR", "请从原答复选定方向，再发起整章生成。");
          }
          if (this.guard) {
            const verified = await this.verifyActiveProfile(active, profile);
            if (!verified.ok) {
              // 档案已在途失效：保留首轮已收到的讨论答复，绝不落盘自动选定的起草决定，也不闪现起草阶段。
              this.finish(active, "failed", profileDenialMessage(verified.reason, "continue"), [], [], reply);
              return;
            }
          }
          this.assertSafeToDispatch(input, active.basePrivacy, prepared);
          const latest = this.storedTopic(task.topicId);
          const { decision, next } = this.addDirection(latest, history, option, discussion.choice.scenes, task.target);
          this.store.updateTopic(this.reviseTopic(next, { messages: [...latest.messages, reply] }));
          reply = undefined;
          decisionRefs = [decision.ref];
          const draftInstruction = discussion.choice.reordered
            ? `${input.task.instruction}\n（注：创作方向中的场景顺序已按上述要求调整完毕，请严格按当前列出的场景先后顺序起草，切勿再次调换。）`
            : input.task.instruction;
          effectiveTask = { ...input.task, intent: "draft", instruction: draftInstruction, decisions: decisionRefs, messageId: undefined, optionMessageId: undefined };
          active.state = { ...active.state, phase: "grounding", preview: "",
            task: { ...task, decisions: decisionRefs, selection: { decisions: task.decisions, materials: prepared.preview.materials } } };
          this.event(active.state, { event: "phase", phase: "grounding", draftOption: discussion.choice.number });
          // 选定后和手动起草共用同一条决定投递路径，讨论线及未选走向不作为正文材料。
          ({ response, prepared, cleanStop } = await this.rounds(active, { ...input, task: effectiveTask, decisions: [decision],
            history: null, optionMessage: null, planning: [history],
            system: taskInstructions("draft", false, undefined, false, false, {
              raceVariant: effectiveTask.raceVariant, hasKeep: Boolean(input.keep),
            }) }, profile, usages));
        }
      }
      if (effectiveTask.intent === "draft" && effectiveTask.target !== null) {
        const draft = readDraft(response, { cleanStop, fallbackTitle: effectiveTask.target.title, keep: task.keep });
        if (draft.missingEndMarker) {
          active.state = { ...active.state, warnings: [...(active.state.warnings ?? []), "模型未输出章末标记，请核对结尾是否完整。"] };
        }
        checkLock(task.keep, draft.body);
        const title = effectiveTask.target.kind === "append" && effectiveTask.target.authorTitle === true ? effectiveTask.target.title : draft.title;
        const source = prepared.object;
        const retained = source?.kind === "chapter" ? [...sentenceRanges(source.text)]
          .filter(({ fromU16, toU16 }) => draft.body.includes(source.text.slice(fromU16, toU16))) : undefined;
        const v1: StudioCandidate = { ref: { id: randomUUID(), version: 1 }, title, text: draft.body, briefVersion: task.briefVersion, keep: task.keep, target: effectiveTask.target, retained, premises: line,
          parents: effectiveTask.parents ?? [], decisions: decisionRefs, runId: active.state.id, scene: effectiveTask.scene ?? {},
          replacement: effectiveTask.target.kind === "chapter" && effectiveTask.target.cursor !== undefined ? draft.body : null, at: Date.now() };
        results = [v1];
        if (effectiveTask.deepMode === true) {
          try {
            const v2 = await this.deepRefineDraft(active, { ...input, task: effectiveTask }, prepared, v1, profile, usages);
            if (v2 !== null) {
              results = [v1, v2];
              active.state = { ...active.state, preview: v2.text };
            }
          } catch (error) {
            if (active.abort.signal.aborted) throw error;
            // 暗审或自修失败/超时时优雅回退至初稿 v1，绝不丢稿。
            active.state = { ...active.state, warnings: [...(active.state.warnings ?? []), "深度精写暗审或自修未完成，已保留初稿。"] };
          }
        }
      } else if (task.intent === "revise" && task.target !== null) {
        if ((task.microPolish || task.craftMode !== undefined) && response.trim() === "[[删除选区]]") {
          throw new StudioError("INVALID_MODEL_OUTPUT", "微创润色不允许把原选区替换为纯空白或删除标记。");
        }
        const replacement = readReplacement(response, { keep: input.keep });
        const parent = input.targetCandidate;
        const object = prepared.object;
        if (object === null) throw new StudioError("TARGET_REQUIRED", "返修没有对应原文。");
        if (task.microPolish || task.craftMode !== undefined) {
          const safety = verifyReplacementSafety(object.text, replacement, input.keep);
          if (!safety.ok) throw new StudioError("INVALID_MODEL_OUTPUT", safety.reason);
          const nextWarnings = [...(active.state.warnings ?? []), ...safety.warnings];
          if (task.craftMode !== undefined && touchesBlindSecret(replacement, this.blindSecrets(prepared))) {
            nextWarnings.push("改写结果疑似触及本机未公开底牌，采纳前请核对是否提前剧透。");
          }
          if (nextWarnings.length) active.state = { ...active.state, warnings: nextWarnings };
        }
        if (parent === null) {
          results = [{ ref: { id: randomUUID(), version: 1 }, title: task.target.title, text: replacement, target: task.target,
            parents: [], decisions: task.decisions, premises: line, runId: active.state.id, scene: task.scene ?? {}, replacement, at: Date.now() }];
        } else {
          const { fromU16: from, toU16: to } = object.range;
          if (!preservesPrivateNoteLines(parent.text, { from, to }, replacement)) {
            throw new StudioError("INVALID_MODEL_OUTPUT", "替换结果破坏了相邻私密批注的行首边界，请调整选区或保留换行。");
          }
          const changedText = parent.text.slice(0, from) + replacement + parent.text.slice(to);
          const span = noteSafeExactSpan(parent.text, from, to, privateNoteRanges(parent.text)) ??
            { from, to, quote: stripPrivateNoteLines(object.text), prefix: "", suffix: "" };
          checkLock(task.keep, changedText);
          results = [{ ...this.childVersion(this.storedTopic(task.topicId), parent, changedText, active.state.id), briefVersion: task.briefVersion, keep: task.keep, decisions: task.decisions, premises: line,
            scene: task.scene === undefined ? parent.scene : task.scene,
            revision: { span, insert: replacement } }];
        }
      } else if (task.intent === "review") {
        const { object, objectBody } = prepared;
        if (object === null || objectBody === null) throw new StudioError("TARGET_REQUIRED", "审稿没有对应原文。");
        const kind = task.reviewMode ?? "blind";
        const bundle = readReviewBundle(response, objectBody, object.range.fromU16, object.range.toU16, prepared.preview.materials, kind);
        const local = kind === "blind" ? this.blindSecrets(prepared) : null;
        const blindPrediction = bundle.prediction !== undefined && local !== null
          ? evaluateBlindLeakRisk(bundle.prediction, local.secrets, local.publicNames) : undefined;
        if (blindPrediction) active.state = { ...active.state, blindPrediction };
        opinions = bundle.opinions.map((opinion) => {
          if (task.reviewMode === "continuity" && task.lenses?.includes("science") && opinion.assessment === undefined) {
            throw new StudioError("INVALID_MODEL_OUTPUT", "审稿意见缺少判断类别，暂不能按这条意见返修。");
          }
          const restricted = local !== null && touchesBlindSecret(opinion.text, local, blindPrediction);
          return { ...opinion, id: randomUUID(), candidate: task.candidate ?? null, target: task.target, kind,
            ...(restricted ? { restrictedLocalOnly: true } : {}) };
        });
      }
      active.abort.signal.throwIfAborted();
      this.finish(active, "completed", null, results, opinions, reply);
    } catch (error) {
      if (!this.active.has(active.state.id)) return;
      this.finish(active, active.abort.signal.aborted ? "cancelled" : "failed", active.abort.signal.aborted ? "已停止，未完成片段仍可查看。" :
        error instanceof StudioError ? error.message : "创作运行中断，未生成可采用的结果。", [], []);
    }
  }

  private finish(active: ActiveRun, state: RunOutcome, message: string | null,
    candidates: readonly StudioCandidate[], opinions: readonly StudioOpinion[], reply?: StudioMessage) {
    const result = candidates.at(-1)?.ref ?? null;
    const run: StudioRun = { ...active.state, state, phase: "finished", message, result, opinionIds: opinions.map((item) => item.id) };
    let failedRun: StudioRun | undefined;
    try {
      const latest = this.storedTopic(active.state.task.topicId);
      this.store.updateTopic(this.reviseTopic(latest, {
        runs: latest.runs.map((item) => item.id === run.id ? run : item),
        ...(reply && { messages: [...latest.messages, reply] }),
        ...(candidates.length > 0 && { candidates: [...latest.candidates, ...candidates] }),
        ...(opinions.length > 0 && { opinions: [...latest.opinions, ...opinions] }),
      }));
    } catch {
      failedRun = { ...run, state: "failed", message: "创作结果无法写入本机，待核对存储空间和权限。", result: null, opinionIds: [] };
      this.terminalOverrides.set(run.id, failedRun);
    }
    if (!failedRun) this.terminalOverrides.delete(run.id);
    this.active.delete(run.id);
    this.guard?.releaseRun(run.id);
    // 监听器可能立即重读主题，也可能抛错。此时终态已经确定。
    if (failedRun) this.event(failedRun, { event: "terminal", state: "failed", message: failedRun.message, result: null });
    else this.event(run, { event: "terminal", state, message, result });
  }

  close(): void {
    this.closed = true;
    this.directorAbort.abort();
    for (const active of this.active.values()) {
      active.abort.abort();
      this.finish(active, "cancelled", "书库已切换或断开。", [], []);
    }
  }
}
