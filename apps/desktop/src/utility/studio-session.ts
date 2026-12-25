import { randomUUID } from "node:crypto";
import type { BookIndex, BookRepository } from "@zhibi/book";
import type { BoundProfile, CloudEvent } from "@zhibi/cloud";
import { sentenceRanges, type NarrativeToolTurn } from "@zhibi/narrative";
import { adoptedNarration, amendPremises, currentPremises, extendLine, premiseLine } from "./studio-premises.js";
import { arrangeScenes, briefFor, checkLock, sampleFor } from "./studio-brief.js";
import { limitedInstruction } from "./creative-methods.js";
import { currentBrief, exactSpan, quotedLine, sameCandidate, sameChapter, sameKeepLine, type AuthorPremise, type CandidateRef, type DecisionRef, type DirectionOption, type RunOutcome,
  type StudioCandidate, type StudioDecision, type StudioMessage, type StudioOpinion, type StudioRun, type StudioRunEvent,
  type StudioRunNotice, type StudioTaskInput, type StudioTopic, type StudioTopicSummary, type StudioUsage, type TopicEdit, type WritingTarget } from "../shared/studio-contract.js";
import { MAX_STUDIO_TEXT, StudioError } from "./studio-input.js";
import { suggestLenses, type CreativeLens } from "../shared/creative-lenses.js";
import { checkAppend, evidenceFromHit, findSource, groundTask, type Grounded, type GroundingInput } from "./studio-materials.js";
import { draftDelta, readDiscussion, readDraft, readReplacement, readReview, taskInstructions } from "./studio-output.js";
import type { ProfileGuardDenialReason, ProfileResolutionGuard, ResolveProfileOptions } from "./profile-guard.js";
import { StudioStore } from "./studio-store.js";

const MAX_ROUNDS = 4;
const MAX_TOOL_HITS = 8;
const MAX_ACTIVE_RUNS = 4;

type ProfileResolver = (id: string, mountId: string, options?: ResolveProfileOptions) => Promise<BoundProfile | null>;

interface ActiveRun {
  state: StudioRun;
  readonly abort: AbortController;
}

export const sameWritingTarget = sameChapter;

function changed(message: string, topic?: StudioTopic): never { throw new StudioError("VERSION_CHANGED", message, topic); }

function topicSummary({ id, title, revision, chapterIds, updatedAt }: StudioTopic): StudioTopicSummary {
  return { id, title, revision, chapterIds, updatedAt };
}

function relatedChapters(topic: StudioTopic, target: WritingTarget | null): readonly string[] {
  return target?.kind === "chapter" && !topic.chapterIds.includes(target.chapterId) ? [...topic.chapterIds, target.chapterId] : topic.chapterIds;
}

function usageOver(rounds: readonly (StudioUsage | null)[]): StudioUsage | null {
  const total = { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, totalTokens: 0 };
  for (const used of rounds) {
    if (used === null) return null;
    total.inputTokens += used.inputTokens;
    total.outputTokens += used.outputTokens;
    total.cacheReadTokens += used.cacheReadTokens;
    total.cacheWriteTokens += used.cacheWriteTokens;
    total.totalTokens += used.totalTokens;
  }
  return total;
}

function prose(text: string, intent: StudioTaskInput["intent"]): string {
  return intent === "draft" ? draftDelta(text) : text;
}

function failedRound(reason: Exclude<Extract<CloudEvent, { type: "round" }>["reason"], "toolUse" | "stop">): string {
  switch (reason) {
    case "length": return "模型达到输出上限。已保留收到的文字，此次草稿未完成。";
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
    const topic = this.storedTopic(id);
    return { ...topic, runs: topic.runs.map((run) => this.active.get(run.id)?.state ?? run) };
  }

  storedTopic(id: string): StudioTopic {
    const topic = this.store.current.topics.find((item) => item.id === id);
    if (topic === undefined) throw new StudioError("UNKNOWN_TOPIC", "本书没有这个主题。");
    return topic;
  }

  candidate(topic: StudioTopic, ref: CandidateRef): StudioCandidate {
    const candidate = topic.candidates.find((item) => sameCandidate(item.ref, ref));
    if (candidate === undefined) return changed("该主题中找不到所选稿版。", topic);
    return candidate;
  }

  private decision(ref: DecisionRef, current: boolean): StudioDecision {
    const topic = this.storedTopic(ref.topicId);
    const selected = topic.decisions.find((item) => sameCandidate(item.ref, ref));
    if (selected === undefined || (current && topic.decisions.some((item) => item.ref.id === ref.id && item.ref.version > ref.version))) {
      return changed("创作方向已更新，请核对所选版本。", topic);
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
      return topic;
    }
    const topic = this.storedTopic(edit.topicId);
    if (topic.revision !== edit.expectedRevision) return changed("主题已有新版本，请先核对。", this.readTopic(topic.id));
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
      if (base.text === edit.text) return topic;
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
    return this.readTopic(next.id);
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

  private taskInputs(topicId: string | null, task: StudioTaskInput): GroundingInput {
    const topic = topicId === null ? null : this.storedTopic(topicId);
    if (topic !== null && topic.revision !== task.expectedRevision) return changed("主题、所选版本或决定已变化。", this.readTopic(topic.id));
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
    const optionMessage = task.optionMessageId === undefined ? history : referencedReply(task.optionMessageId);
    const opinion = task.opinionId === undefined || topic === null ? null : topic.opinions.find((entry) => entry.id === task.opinionId) ?? null;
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
    const planning = [...new Set([history, optionMessage, ...origins].filter((message) => message !== null))];
    const inherited: CreativeLens[] = planning.flatMap((message) => message.expertise === undefined ? [] : message.expertise.lenses);
    const original = base === null ? undefined : topic?.runs.find((run) => run.id === base.runId);
    if (base !== null && original === undefined) return changed("找不到候选的原始任务，请核对稿版。", topic!);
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
    const allowDraft = task.allowDraft === true && task.target !== null && optionMessage !== null && optionMessage.options.length > 0;
    const framing = parents.length === 2 ? "\n只按【候选 A】、【候选 B】的面板标记取材，正式基稿不是候选。按作者要求合写为一份连续章稿。" : "";
    const restricted = task.restricted || original?.task.restricted || context?.restricted || planning.some((reply) => reply.restricted) ||
      parents.some((parent) => topic?.runs.find((run) => run.id === parent.runId)?.task.restricted) ||
      limitedInstruction(task.instruction) || premises.some((p) => limitedInstruction(p.text));
    const sourceScene = inherit ? base.scene : task.scene;
    const scene = task.polish === "style" && task.scene?.styleId !== undefined ? { ...sourceScene, styleId: task.scene.styleId } : sourceScene;
    const edits = new Map([...priorPremises, ...premises].map((source) => [source.messageId,
      this.storedTopic(source.topicId).messages.find((item) => item.id === source.messageId)?.premiseEdit]));
    return { brief, sample, keep, edits, privateNotes: this.privateNotes(),
      task: { ...task, decisions: refs, lenses, scene, ...(restricted ? { restricted: true } : {}) },
      targetCandidate, parents, decisions, history, optionMessage, planning, opinion, premises, priorPremises, changedLine, correction: correction !== null,
      system: taskInstructions(task.intent, allowDraft, task.reviewMode, task.matrix, task.audition) + framing, strict: false };
  }

  private privateNotes() {
    return this.store.current.topics.flatMap((topic) => topic.privateNote ?
      [topic.privateNote, ...topic.privateNote.split(/[。！？；，,\n]/u).map((part) => part.trim()).filter((part) => part.length >= 3)] : []);
  }

  private async ground(input: GroundingInput): Promise<Grounded> {
    const prepared = await groundTask(this.repo, this.index, input);
    if (input.task.intent === "review" && prepared.object === null && !prepared.preview.blocked) {
      throw new StudioError("TARGET_REQUIRED", "请选择可审阅的稿件或原文。");
    }
    return prepared;
  }

  async preview(topicId: string | null, task: StudioTaskInput) {
    return (await this.ground(this.taskInputs(topicId, task))).preview;
  }

  get hasActiveRun() { return this.active.size > 0; }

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
    const input = this.taskInputs(topicId, task);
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
    const preflight = await this.ground({ ...input, budget });
    this.assertGrounded(preflight, task);
    if (this.closed) throw new StudioError("WORKSPACE_CLOSED", "创作会话已断开。");
    this.assertProfileReadyForPrepare(task, true);
    if (this.active.size >= MAX_ACTIVE_RUNS) throw new StudioError("TOO_MANY_RUNS", "当前书已有多项运行，请等待或停止其中一项。");
    const topic = this.storedTopic(topicId);
    if (topic.revision !== task.expectedRevision) return changed("准备期间主题已变化，请确认使用的版本。", this.readTopic(topicId));
    const run: StudioRun = { id: randomUUID(), task: { ...input.task, briefVersion: input.brief?.version, keep: input.keep, premises: preflight.premises, id: randomUUID(), topicId }, state: "running", phase: "grounding", preview: "",
      message: null, usage: null, materials: preflight.preview.materials, result: null, opinionIds: [], at: Date.now() };
    const message: StudioMessage = { id: run.task.id, role: "author", text: task.instruction, options: [], target: task.target };
    this.store.updateTopic(this.reviseTopic(topic, { chapterIds: relatedChapters(topic, task.target), messages: [...topic.messages, message], runs: [...topic.runs, run] }));
    const active = { state: run, abort: new AbortController() };
    this.guard?.pinRun(run.id, this.repo.mountId, profile, resolvedStateVersion);
    this.active.set(run.id, active);
    return { runId: run.id, start: () => { void this.execute(active, { ...input, strict: true, budget }, profile); } };
  }

  private assertGrounded(prepared: Grounded, task: StudioTaskInput, followup = false) {
    if (prepared.preview.blocked) throw new StudioError("NEEDS_REVIEW", prepared.preview.notices.join(" ") || "请先复核本次参考。");
    const reviewed = new Set(task.reviewedMaterials);
    if (prepared.preview.materials.some((item) => item.removable && !reviewed.has(item.key) &&
        !(followup && item.key.startsWith("tool:")))) {
      throw new StudioError("NEEDS_REVIEW", "本次参考有新增或变动，请查看实际原句再发送。");
    }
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
    const turns: NarrativeToolTurn[] = [];
    for (let round = 0; round < MAX_ROUNDS; round += 1) {
      // 最后一轮只交付结果。此前的工具问答仍须与本轮正文按同一规则重新编译。
      const prepared = await this.ground({ ...input, turns, finalRound: round + 1 === MAX_ROUNDS });
      if (JSON.stringify(input.privateNotes) !== JSON.stringify(this.privateNotes()) ||
          [...input.priorPremises, ...input.premises].some((source) => {
            const live = this.storedTopic(source.topicId).messages.find((item) => item.id === source.messageId);
            return live?.premiseEdit !== input.edits.get(source.messageId);
          })) throw new StudioError("NEEDS_REVIEW", "前提或保密范围已变化，请按当前约定重新发起。");
      active.abort.signal.throwIfAborted();
      this.assertGrounded(prepared, input.task, turns.length > 0);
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
      for await (const cloud of stream(prepared.compileResult.request, profile, active.abort.signal)) {
        active.abort.signal.throwIfAborted();
        if (cloud.type === "delta") {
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
      if (ending === null) throw new StudioError("MODEL_STREAM", "模型流已中断，未收到结束原因。");
      usages.push(ending.usage);
      active.state = { ...active.state, usage: usageOver(usages) };
      this.event(active.state, { event: "usage", usage: active.state.usage });
      if (ending.reason === "stop") return { response, prepared };
      if (ending.reason !== "toolUse") throw new StudioError(`MODEL_${ending.reason.toUpperCase()}`, failedRound(ending.reason));
      if (!prepared.compileResult.request.tools || ending.calls.length === 0 || round + 1 === MAX_ROUNDS) {
        throw new StudioError("MODEL_TOOL_LIMIT", "查据回合未完成。可调整指令或手工选择前文后重新发送。");
      }
      if (this.guard) {
        const verified = await this.verifyActiveProfile(active, profile);
        if (!verified.ok) {
          throw new StudioError("PROFILE_REQUIRED", profileDenialMessage(verified.reason, "continue"));
        }
      }
      active.state = { ...active.state, phase: "tool", preview: "" };
      this.event(active.state, { event: "phase", phase: "tool" });
      const calls = ending.calls;
      // 先用本轮同一套准入规则筛查询词，再读索引。真实命中在下一轮仍逐条检查。
      const probe = { calls, results: calls.map(({ id }) => ({ id, sources: [] })) };
      const screened = await this.ground({ ...input, turns: [...turns, probe] });
      active.abort.signal.throwIfAborted();
      this.assertGrounded(screened, input.task, true);
      const permitted = new Set(screened.compileResult.manifest.filter((entry) => entry.role === "tool-query" && entry.state === "included")
        .map((entry) => entry.id));
      const results = await Promise.all(calls.map(async (call) => {
        if (!permitted.has(`tool:${round}:${call.id}`)) return { id: call.id, sources: [] };
        const hits = await findSource(this.index, call.query, screened.preview.materials, screened.chapters);
        return { id: call.id, sources: hits.slice(0, MAX_TOOL_HITS).map((hit, i) => ({ id: `tool:${round}:${call.id}:${i}`,
          role: "tool-result" as const, evidence: evidenceFromHit(hit) })) };
      }));
      turns.push({ calls, results });
    }
    throw new StudioError("MODEL_TOOL_LIMIT", "查据回合已用完。");
  }

  private async execute(active: ActiveRun, input: GroundingInput, profile: BoundProfile) {
    const usages: (StudioUsage | null)[] = [];
    try {
      let { response, prepared } = await this.rounds(active, input, profile, usages);
      active.abort.signal.throwIfAborted();
      const { task } = active.state;
      let topic = this.storedTopic(task.topicId);
      let result: StudioCandidate | null = null;
      let opinions: StudioOpinion[] = [];
      let effectiveTask = input.task;
      let decisionRefs = task.decisions;
      const line = input.correction || task.audition || task.continuation ? prepared.premises : extendLine(task, prepared.premises, task.topicId, task.id);
      if (task.intent === "discuss") {
        const discussion = readDiscussion(response, input.task.lenses, task.matrix, task.audition, prepared.choices);
        const message: StudioMessage = { id: randomUUID(), role: "assistant", text: discussion.reply, target: task.target,
          replyTo: task.id, premises: line, restricted: task.restricted,
          ...("samples" in discussion ? { samples: discussion.samples } : {}),
          ...("outline" in discussion ? { outline: discussion.outline } : {}),
          ...(discussion.expertise === undefined ? {} : { expertise: discussion.expertise }),
          options: discussion.options.map((option) => ({ ...option, id: randomUUID() })) };
        topic = { ...topic, messages: [...topic.messages, message] };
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
              this.finish(active, "failed", profileDenialMessage(verified.reason, "continue"), topic, null, []);
              return;
            }
          }
          const { decision, next } = this.addDirection(topic, history, option, discussion.choice.scenes, task.target);
          this.store.updateTopic(this.reviseTopic(next));
          decisionRefs = [decision.ref];
          effectiveTask = { ...input.task, intent: "draft", decisions: decisionRefs, messageId: undefined, optionMessageId: undefined };
          active.state = { ...active.state, phase: "grounding", preview: "",
            task: { ...task, decisions: decisionRefs, selection: { decisions: task.decisions, materials: prepared.preview.materials } } };
          this.event(active.state, { event: "phase", phase: "grounding", draftOption: discussion.choice.number });
          // 选定后和手动起草共用同一条决定投递路径，讨论线及未选走向不作为正文材料。
          ({ response, prepared } = await this.rounds(active, { ...input, task: effectiveTask, decisions: [decision],
            history: null, optionMessage: null, planning: [history], system: taskInstructions("draft", false) }, profile, usages));
          topic = this.storedTopic(task.topicId);
        }
      }
      if (effectiveTask.intent === "draft" && effectiveTask.target !== null) {
        const draft = readDraft(response);
        checkLock(task.keep, draft.body);
        const title = effectiveTask.target.kind === "append" && effectiveTask.target.authorTitle === true ? effectiveTask.target.title : draft.title;
        const source = prepared.object;
        const retained = source?.kind === "chapter" ? [...sentenceRanges(source.text)]
          .filter(({ fromU16, toU16 }) => draft.body.includes(source.text.slice(fromU16, toU16))) : undefined;
        result = { ref: { id: randomUUID(), version: 1 }, title, text: draft.body, briefVersion: task.briefVersion, keep: task.keep, target: effectiveTask.target, retained, premises: line,
          parents: effectiveTask.parents ?? [], decisions: decisionRefs, runId: active.state.id, scene: effectiveTask.scene ?? {},
          replacement: effectiveTask.target.kind === "chapter" && effectiveTask.target.cursor !== undefined ? draft.body : null, at: Date.now() };
      } else if (task.intent === "revise" && task.target !== null) {
        const replacement = readReplacement(response);
        const parent = input.targetCandidate;
        const object = prepared.object;
        if (object === null) throw new StudioError("TARGET_REQUIRED", "返修没有对应原文。");
        if (parent === null) {
          result = { ref: { id: randomUUID(), version: 1 }, title: task.target.title, text: replacement, target: task.target,
            parents: [], decisions: task.decisions, premises: line, runId: active.state.id, scene: task.scene ?? {}, replacement, at: Date.now() };
        } else {
          const changedText = parent.text.slice(0, object.range.fromU16) + replacement + parent.text.slice(object.range.toU16);
          checkLock(task.keep, changedText);
          result = { ...this.childVersion(topic, parent, changedText, active.state.id), briefVersion: task.briefVersion, keep: task.keep, decisions: task.decisions, premises: line,
            scene: task.scene === undefined ? parent.scene : task.scene,
            revision: { span: exactSpan(parent.text, object.range.fromU16, object.range.toU16), insert: replacement } };
        }
      } else if (task.intent === "review") {
        const { object, objectBody } = prepared;
        if (object === null || objectBody === null) throw new StudioError("TARGET_REQUIRED", "审稿没有对应原文。");
        opinions = readReview(response, objectBody, object.range.fromU16, object.range.toU16, prepared.preview.materials).map((opinion) => {
          if (task.reviewMode === "continuity" && task.lenses?.includes("science") && opinion.assessment === undefined) {
            throw new StudioError("INVALID_MODEL_OUTPUT", "审稿意见缺少判断类别，暂不能按这条意见返修。");
          }
          return { ...opinion, id: randomUUID(), candidate: task.candidate ?? null, target: task.target, kind: task.reviewMode ?? "blind" };
        });
      }
      active.abort.signal.throwIfAborted();
      this.finish(active, "completed", null, topic, result, opinions);
    } catch (error) {
      if (!this.active.has(active.state.id)) return;
      this.finish(active, active.abort.signal.aborted ? "cancelled" : "failed", active.abort.signal.aborted ? "已停止，未完成片段仍可查看。" :
        error instanceof StudioError ? error.message : "创作运行中断，未生成可采用的结果。", this.storedTopic(active.state.task.topicId), null, []);
    }
  }

  private finish(active: ActiveRun, state: RunOutcome, message: string | null, topic: StudioTopic,
    candidate: StudioCandidate | null, opinions: readonly StudioOpinion[]) {
    const result = candidate?.ref ?? null;
    const run: StudioRun = { ...active.state, state, phase: "finished", message, result, opinionIds: opinions.map((item) => item.id) };
    try {
      this.store.updateTopic(this.reviseTopic(topic, { runs: topic.runs.map((item) => item.id === run.id ? run : item),
        candidates: candidate === null ? topic.candidates : [...topic.candidates, candidate], opinions: [...topic.opinions, ...opinions] }));
      this.event(run, { event: "terminal", state, message, result });
    } catch {
      this.event(run, { event: "terminal", state: "failed", message: "创作结果无法写入本机，待核对存储空间和权限。", result: null });
    } finally {
      this.guard?.releaseRun(run.id);
      this.active.delete(run.id);
    }
  }

  close(): void {
    this.closed = true;
    for (const active of this.active.values()) {
      active.abort.abort();
      this.finish(active, "cancelled", "书库已切换或断开。", this.storedTopic(active.state.task.topicId), null, []);
    }
  }
}
