import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type {
  BlueprintDriftNotice,
  BlueprintEntityKind,
  BlueprintEntitySeed,
  CandidateRef,
  ChapterAuthorNote,
  ChapterBeatPlan,
  ChapterSealBundle,
  DirectorDraftCheckpoint,
  DirectorModelRouting,
  HitNovelDna,
  MutableStateCategory,
  SceneBeatItem,
  SceneBeatPhase,
  StoryDirectorBlueprint,
  StudioTopic,
  TitleSynopsisCandidate,
  VolumeArcStage,
  WebNovelChannel,
} from "../shared/studio-contract.js";
import { decisionRef, identifier, items, nonempty, parseBrief, parseSamples, record, sequence, StudioError, text, writingTarget } from "./studio-input.js";

export interface AdoptionAttempt {
  readonly kind: "create" | "save";
  readonly topicId: string;
  readonly candidate: CandidateRef;
  readonly saveId: string;
  readonly mountId: string;
  readonly editSeq: number;
  readonly chapterId?: string;
  readonly editSessionId?: string;
  readonly targetHashHex?: string;
}

export interface CreatedTarget {
  readonly topicId: string;
  readonly candidate: CandidateRef;
  readonly chapterId: string;
  readonly fileHashHex: string;
  readonly saveId: string;
}

interface StudioState {
  readonly version: 1;
  readonly topics: readonly StudioTopic[];
  readonly attempts: readonly AdoptionAttempt[];
  readonly created: readonly CreatedTarget[];
  readonly seals?: readonly ChapterSealBundle[];
  readonly blueprint?: StoryDirectorBlueprint;
  readonly directorCheckpoints?: Readonly<Record<string, DirectorDraftCheckpoint>>;
}

const SEAL_ENTITY_KINDS = new Set(["character", "place", "item", "organization", "concept", "rule"]);
const SEAL_HOOK_TIERS = new Set(["strong", "moderate", "flat"]);
const SEAL_PACING_PHASES = new Set(["suppress", "payoff", "transition"]);
const MUTABLE_STATE_CATEGORIES = new Set<MutableStateCategory>([
  "countdown",
  "asset",
  "power",
  "injury",
  "inventory",
  "location",
  "relation",
  "status",
]);
const MAX_DIRECTOR_CHECKPOINTS = 12;
const BLUEPRINT_CHANNELS = new Set<WebNovelChannel>([
  "urban_hook",
  "suspense_rules",
  "fantasy_system",
  "romance_tension",
  "scifi_apocalypse",
  "custom_deconstruct",
]);
const BLUEPRINT_ENTITY_KINDS = new Set<BlueprintEntityKind>([
  "character",
  "item",
  "organization",
  "rule",
  "place",
]);
const BEAT_PHASES = new Set<SceneBeatPhase>(["起", "承", "转", "合"]);
const CHAPTER_PLAN_STATUSES = new Set(["planned", "drafted"]);

function failBlueprint(errorCode: string, message: string): never {
  throw new StudioError(errorCode, message);
}

function wrapBlueprintValidation<T>(errorCode: string, fn: () => T): T {
  try {
    return fn();
  } catch (error) {
    if (error instanceof StudioError && error.code === "INVALID_STUDIO_REQUEST" && errorCode !== "INVALID_STUDIO_REQUEST") {
      throw new StudioError(errorCode, error.message);
    }
    throw error;
  }
}

export function validateWebNovelChannel(raw: unknown, errorCode = "INVALID_STUDIO_REQUEST"): WebNovelChannel {
  if (typeof raw !== "string" || !BLUEPRINT_CHANNELS.has(raw as WebNovelChannel)) {
    failBlueprint(errorCode, "网文赛道标识无效。");
  }
  return raw as WebNovelChannel;
}

export function validateHitNovelDna(raw: unknown, errorCode = "STUDIO_RECORD_INVALID"): HitNovelDna {
  return wrapBlueprintValidation(errorCode, () => {
    const dna = record(raw, "爆款拆书基因");
    const sourceTitle = nonempty(dna.sourceTitle, "样章标题", 200).trim();
    const openingFormula = nonempty(dna.openingFormula, "开篇公式", 1_500).trim();
    const sentenceRhythm = nonempty(dna.sentenceRhythm, "句式节奏", 1_500).trim();
    const payoffCadence = nonempty(dna.payoffCadence, "爽点节奏", 1_500).trim();
    const hookPattern = nonempty(dna.hookPattern, "断章钩子规律", 1_500).trim();
    const antiLiteraryBans = items(dna.antiLiteraryBans, "反文艺腔禁词", 32, (item) => nonempty(item, "禁词", 120).trim());
    if (typeof dna.extractedAt !== "number" || !Number.isFinite(dna.extractedAt) || dna.extractedAt < 0) {
      failBlueprint(errorCode, "拆书提取时间无效。");
    }
    return {
      sourceTitle,
      openingFormula,
      sentenceRhythm,
      payoffCadence,
      hookPattern,
      antiLiteraryBans,
      extractedAt: dna.extractedAt,
    };
  });
}

export function validateChapterBeatPlan(
  raw: unknown,
  errorCode = "STUDIO_RECORD_INVALID",
  strict = true,
): ChapterBeatPlan {
  return wrapBlueprintValidation(errorCode, () => {
    const ch = record(raw, "章节节拍计划");
    const order = sequence(ch.order, "章序", 1);
    const title = nonempty(ch.title, "章题", 200).trim();
    const phaseLabel = nonempty(ch.phaseLabel, "阶段标签", 160).trim();
    const corePayoff = nonempty(ch.corePayoff, "核心爽点", 1_200).trim();
    const endingHook = nonempty(ch.endingHook, "章末钩子", 1_200).trim();
    const targetChars = sequence(ch.targetChars, "目标字数", 500);
    if (targetChars > 20_000) failBlueprint(errorCode, "章节目标字数超出上限。");
    const beats = items<SceneBeatItem>(ch.beats, "四幕节拍", 8, (rawBeat) => {
      const b = record(rawBeat, "场景节拍");
      const id = nonempty(b.id, "节拍 ID", 128).trim();
      if (typeof b.phase !== "string" || !BEAT_PHASES.has(b.phase as SceneBeatPhase)) {
        failBlueprint(errorCode, "场景节拍幕次须为「起 / 承 / 转 / 合」。");
      }
      const beatTitle = nonempty(b.title, "节拍标题", 200).trim();
      const actionSummary = nonempty(b.actionSummary, "节拍动作摘要", 1_500).trim();
      const beatTargetChars = sequence(b.targetChars, "节拍字数", 100);
      if (beatTargetChars > 10_000) failBlueprint(errorCode, "单幕节拍目标字数超出上限。");
      return {
        id,
        phase: b.phase as SceneBeatPhase,
        title: beatTitle,
        actionSummary,
        targetChars: beatTargetChars,
      };
    });
    if (beats.length === 0) {
      failBlueprint(errorCode, "章节至少需包含有效的四幕节拍。");
    }
    if (strict) {
      if (beats.length !== 4) {
        failBlueprint(errorCode, "章节节拍规划须恰好包含 4 幕（起 / 承 / 转 / 合）。");
      }
      const uniquePhases = new Set(beats.map((b) => b.phase));
      if (uniquePhases.size !== 4) {
        failBlueprint(errorCode, "章节四幕节拍须分别覆盖「起 / 承 / 转 / 合」，不可重复。");
      }
    }
    const chapterId = ch.chapterId === undefined ? undefined : nonempty(ch.chapterId, "关联章 ID", 512).trim();
    if (typeof ch.status !== "string" || !CHAPTER_PLAN_STATUSES.has(ch.status)) {
      failBlueprint(errorCode, "章节计划状态无效。");
    }
    const rawPayoffArchetype = ch.payoffArchetype === undefined
      ? undefined
      : text(ch.payoffArchetype, "爽点套路标签", 200).trim();
    const rawArena = ch.arena === undefined
      ? undefined
      : text(ch.arena, "章节主舞台", 200).trim();
    let authorNote: ChapterAuthorNote | undefined;
    if (ch.authorNote !== undefined) {
      const note = record(ch.authorNote, "作者有话说");
      const noteChapterId = nonempty(note.chapterId, "有话说章 ID", 512).trim();
      const hookAsk = text(note.hookAsk, "悬念求追读话术", 2_000).trim();
      const miniTheater = text(note.miniTheater, "角色小剧场", 2_000).trim();
      if (typeof note.updatedAt !== "number" || !Number.isFinite(note.updatedAt) || note.updatedAt < 0) {
        failBlueprint(errorCode, "作者有话说更新时间无效。");
      }
      authorNote = {
        chapterId: noteChapterId,
        hookAsk,
        miniTheater,
        updatedAt: note.updatedAt,
      };
    }
    return {
      order,
      title,
      phaseLabel,
      corePayoff,
      endingHook,
      targetChars,
      beats,
      ...(chapterId === undefined ? {} : { chapterId }),
      status: ch.status as ChapterBeatPlan["status"],
      ...(rawPayoffArchetype ? { payoffArchetype: rawPayoffArchetype } : {}),
      ...(rawArena ? { arena: rawArena } : {}),
      ...(authorNote === undefined ? {} : { authorNote }),
    };
  });
}

export function validateBlueprint(
  raw: unknown,
  errorCode = "STUDIO_RECORD_INVALID",
  options?: { readonly strict?: boolean },
): StoryDirectorBlueprint {
  const strict = options?.strict ?? true;
  return wrapBlueprintValidation(errorCode, () => {
    const bp = record(raw, "总导演活蓝图");
    if (bp.version !== 1) failBlueprint(errorCode, "总导演蓝图版本号不受支持，已保留原件。");
    const channel = validateWebNovelChannel(bp.channel, errorCode);
    const rawIdea = text(bp.rawIdea, "核心脑洞", 4_000).trim();
    const suggestedTitle = nonempty(bp.suggestedTitle, "推荐书名", 200).trim();
    const commercialSynopsis = nonempty(bp.commercialSynopsis, "商业简介", 3_000).trim();
    const coreSellingPoint = nonempty(bp.coreSellingPoint, "核心卖点", 1_200).trim();
    const goldenFinger = text(bp.goldenFinger, "金手指与核心底牌", 1_200).trim();
    const referenceDna = bp.referenceDna === undefined ? undefined : validateHitNovelDna(bp.referenceDna, errorCode);
    const entities = items<BlueprintEntitySeed>(bp.entities, "核心角色与设定种子", 24, (rawEntity) => {
      const entity = record(rawEntity, "蓝图角色/要素");
      const name = nonempty(entity.name, "角色/要素名", 160).trim();
      if (typeof entity.kind !== "string" || !BLUEPRINT_ENTITY_KINDS.has(entity.kind as BlueprintEntityKind)) {
        failBlueprint(errorCode, "蓝图实体类别无效。");
      }
      const roleLabel = nonempty(entity.roleLabel, "定位标签", 160).trim();
      const publicSummary = nonempty(entity.publicSummary, "明牌人设简介", 1_500).trim();
      const rawSecret = entity.secretTrumpCard === undefined ? undefined : text(entity.secretTrumpCard, "暗线底牌", 1_500).trim();
      const rawCatchphrase = entity.voiceCatchphrase === undefined ? undefined : text(entity.voiceCatchphrase, "口头禅/声纹", 500).trim();
      return {
        name,
        kind: entity.kind as BlueprintEntityKind,
        roleLabel,
        publicSummary,
        ...(rawSecret ? { secretTrumpCard: rawSecret } : {}),
        ...(rawCatchphrase ? { voiceCatchphrase: rawCatchphrase } : {}),
      };
    });
    const rawPlannedChapters = items<ChapterBeatPlan>(bp.plannedChapters, "章节规划列表", 500, (rawCh) =>
      validateChapterBeatPlan(rawCh, errorCode, strict),
    );
    const seenOrders = new Set<number>();
    const seenChapterIds = new Set<string>();
    const plannedChapters: ChapterBeatPlan[] = [];
    for (const ch of rawPlannedChapters) {
      if (seenOrders.has(ch.order)) {
        if (strict) {
          failBlueprint(errorCode, `蓝图章节规划存在重复章序：第 ${ch.order} 章。`);
        }
        // 读取旧档时容忍历史重复章序（保留首条，避免整份 workspace.json 无法加载）。
        continue;
      }
      seenOrders.add(ch.order);
      if (ch.chapterId !== undefined) {
        if (seenChapterIds.has(ch.chapterId)) {
          if (strict) {
            failBlueprint(errorCode, "蓝图章节规划存在重复绑定的章节 ID。");
          }
          const { chapterId: _dup, ...unbound } = ch;
          plannedChapters.push(unbound);
          continue;
        }
        seenChapterIds.add(ch.chapterId);
      }
      plannedChapters.push(ch);
    }
    if (typeof bp.autoMemoryEnabled !== "boolean") {
      failBlueprint(errorCode, "蓝图自动记忆开关无效。");
    }
    if (typeof bp.updatedAt !== "number" || !Number.isFinite(bp.updatedAt) || bp.updatedAt < 0) {
      failBlueprint(errorCode, "蓝图更新时间无效。");
    }
    const volumeArc = bp.volumeArc === undefined
      ? undefined
      : items<VolumeArcStage>(bp.volumeArc, "卷级弧光", 12, (rawStage) => {
          const s = record(rawStage, "卷级阶段");
          return {
            stageName: nonempty(s.stageName, "阶段名", 160).trim(),
            chapterRange: nonempty(s.chapterRange, "章节区间", 120).trim(),
            mapArena: nonempty(s.mapArena, "阶段舞台", 300).trim(),
            bossTarget: nonempty(s.bossTarget, "阶段对手/目标", 300).trim(),
            escalationGoal: nonempty(s.escalationGoal, "阶段升级目标", 1_000).trim(),
          };
        });
    const titleCandidates = bp.titleCandidates === undefined
      ? undefined
      : items<TitleSynopsisCandidate>(bp.titleCandidates, "备选书名简介", 12, (rawCand) => {
          const c = record(rawCand, "备选书名方案");
          return {
            title: nonempty(c.title, "备选书名", 200).trim(),
            angleLabel: nonempty(c.angleLabel, "卖点切角", 120).trim(),
            synopsis: nonempty(c.synopsis, "备选商业简介", 3_000).trim(),
          };
        });
    let modelRouting: DirectorModelRouting | undefined;
    if (bp.modelRouting !== undefined) {
      const routing = record(bp.modelRouting, "双模型分工路由");
      const plannerProfileId = routing.plannerProfileId === undefined
        ? undefined
        : identifier(routing.plannerProfileId, "主脑规划模型档案");
      const writerProfileId = routing.writerProfileId === undefined
        ? undefined
        : identifier(routing.writerProfileId, "快笔成章模型档案");
      modelRouting = {
        ...(plannerProfileId === undefined ? {} : { plannerProfileId }),
        ...(writerProfileId === undefined ? {} : { writerProfileId }),
      };
    }
    let driftNotice: BlueprintDriftNotice | null | undefined;
    if (bp.driftNotice !== undefined) {
      if (bp.driftNotice === null) {
        driftNotice = null;
      } else {
        const notice = record(bp.driftNotice, "剧情漂移提示");
        const fromChapterId = nonempty(notice.fromChapterId, "漂移来源章 ID", 512).trim();
        const fromOrder = sequence(notice.fromOrder, "漂移来源章序", 1);
        const reason = nonempty(notice.reason, "漂移原因", 1_200).trim();
        if (typeof notice.detectedAt !== "number" || !Number.isFinite(notice.detectedAt) || notice.detectedAt < 0) {
          failBlueprint(errorCode, "剧情漂移检测时间无效。");
        }
        driftNotice = {
          fromChapterId,
          fromOrder,
          reason,
          detectedAt: notice.detectedAt,
        };
      }
    }
    return {
      version: 1,
      channel,
      rawIdea,
      suggestedTitle,
      commercialSynopsis,
      coreSellingPoint,
      goldenFinger,
      ...(referenceDna === undefined ? {} : { referenceDna }),
      entities,
      plannedChapters,
      autoMemoryEnabled: bp.autoMemoryEnabled,
      updatedAt: bp.updatedAt,
      ...(volumeArc === undefined ? {} : { volumeArc }),
      ...(titleCandidates === undefined ? {} : { titleCandidates }),
      ...(modelRouting === undefined ? {} : { modelRouting }),
      ...(driftNotice === undefined ? {} : { driftNotice }),
    };
  });
}

function validateDirectorCheckpoint(
  raw: unknown,
  expectedKey?: string,
  errorCode = "STUDIO_RECORD_INVALID",
): DirectorDraftCheckpoint {
  return wrapBlueprintValidation(errorCode, () => {
    const cp = record(raw, "总导演成章断点");
    const key = nonempty(cp.key, "断点键", 256).trim();
    if (expectedKey !== undefined && key !== expectedKey) {
      failBlueprint(errorCode, "断点键与索引不匹配，已保留原件。");
    }
    const order = sequence(cp.order, "断点章序", 1);
    const chapterId = cp.chapterId === undefined ? undefined : nonempty(cp.chapterId, "断点章 ID", 512).trim();
    const pass1Body = nonempty(cp.pass1Body, "断点前半场正文");
    if (typeof cp.updatedAt !== "number" || !Number.isFinite(cp.updatedAt) || cp.updatedAt < 0) {
      failBlueprint(errorCode, "断点更新时间无效。");
    }
    return {
      key,
      order,
      ...(chapterId === undefined ? {} : { chapterId }),
      pass1Body,
      updatedAt: cp.updatedAt,
    };
  });
}

function validateSealBundle(raw: unknown): void {
  const bundle = record(raw, "封章记忆");
  nonempty(bundle.chapterId, "封章 ID", 512);
  nonempty(bundle.chapterTitle, "封章题", 512);
  if (typeof bundle.fileHashHex !== "string" || !/^[0-9a-f]{64}$/u.test(bundle.fileHashHex)) {
    throw new StudioError("STUDIO_RECORD_INVALID", "封章版本哈希无效，已保留原件。");
  }
  if (typeof bundle.generatedAt !== "number" || !Number.isFinite(bundle.generatedAt)) {
    throw new StudioError("STUDIO_RECORD_INVALID", "封章时间无效，已保留原件。");
  }
  text(bundle.oneLiner, "封章一句话摘要", 1_000);
  text(bundle.sceneBeats, "封章节拍", 4_000);
  if (typeof bundle.tensionScore !== "number" || !Number.isFinite(bundle.tensionScore)) {
    throw new StudioError("STUDIO_RECORD_INVALID", "封章张力分无效，已保留原件。");
  }
  items(bundle.activeCharacters, "出场人物", 64, (item) => nonempty(item, "人物名", 160));
  items(bundle.factProposals, "设定提案", 64, (item) => {
    const proposal = record(item, "设定提案");
    nonempty(proposal.id, "提案 ID", 256);
    nonempty(proposal.entityName, "实体名", 160);
    if (proposal.entityId !== undefined) nonempty(proposal.entityId, "实体 ID", 256);
    if (typeof proposal.entityKind !== "string" || !SEAL_ENTITY_KINDS.has(proposal.entityKind)) {
      throw new StudioError("STUDIO_RECORD_INVALID", "封章实体类别无效，已保留原件。");
    }
    if (proposal.slot !== undefined) nonempty(proposal.slot, "设定槽位", 160);
    nonempty(proposal.text, "设定陈述", 2_000);
    nonempty(proposal.quote, "设定引文", 4_000);
    if (typeof proposal.quoteVerified !== "boolean") {
      throw new StudioError("STUDIO_RECORD_INVALID", "封章引文核验标记无效，已保留原件。");
    }
    if (proposal.resolveOldFactId !== undefined) nonempty(proposal.resolveOldFactId, "旧事实 ID", 256);
  });
  items(bundle.voiceprints, "封章声纹", 32, (item) => {
    const vp = record(item, "封章声纹");
    nonempty(vp.speaker, "说话人", 160);
    nonempty(vp.quote, "声纹台词", 2_000);
    nonempty(vp.styleNote, "声纹注记", 1_000);
  });
  if (bundle.storyTimeSpan !== undefined) text(bundle.storyTimeSpan, "封章时间跨度", 600);
  if (bundle.chapterEndState !== undefined) text(bundle.chapterEndState, "封章章末定格", 1_000);
  if (bundle.timelineEvents !== undefined) {
    items(bundle.timelineEvents, "封章时间线", 32, (item) => {
      const ev = record(item, "封章时间线节点");
      nonempty(ev.id, "时间线节点 ID", 256);
      nonempty(ev.when, "时间锚点", 240);
      nonempty(ev.event, "时间线事件", 1_200);
      nonempty(ev.quote, "时间线引文", 4_000);
      if (typeof ev.quoteVerified !== "boolean") {
        throw new StudioError("STUDIO_RECORD_INVALID", "封章时间线引文核验标记无效，已保留原件。");
      }
    });
  }
  if (bundle.stateUpdates !== undefined) {
    items(bundle.stateUpdates, "封章动态状态变更", 48, (item) => {
      const upd = record(item, "动态状态变更");
      nonempty(upd.id, "状态变更 ID", 256);
      nonempty(upd.subject, "状态主体", 160);
      nonempty(upd.slot, "状态槽位", 160);
      if (typeof upd.category !== "string" || !MUTABLE_STATE_CATEGORIES.has(upd.category as MutableStateCategory)) {
        throw new StudioError("STUDIO_RECORD_INVALID", "封章动态状态类别无效，已保留原件。");
      }
      nonempty(upd.value, "最新数值或状态", 1_000);
      if (upd.asOfTime !== undefined) text(upd.asOfTime, "状态记录时点", 300);
      if (upd.isCountdown !== undefined && typeof upd.isCountdown !== "boolean") {
        throw new StudioError("STUDIO_RECORD_INVALID", "封章倒计时标记无效，已保留原件。");
      }
      nonempty(upd.quote, "状态引文", 4_000);
      if (typeof upd.quoteVerified !== "boolean") {
        throw new StudioError("STUDIO_RECORD_INVALID", "封章状态引文核验标记无效，已保留原件。");
      }
    });
  }
  if (bundle.elapsedHoursEstimate !== undefined &&
      (typeof bundle.elapsedHoursEstimate !== "number" || !Number.isFinite(bundle.elapsedHoursEstimate) ||
        bundle.elapsedHoursEstimate < 0 || bundle.elapsedHoursEstimate > 876_000)) {
    throw new StudioError("STUDIO_RECORD_INVALID", "封章故事流逝小时数无效，已保留原件。");
  }
  if (bundle.endingHookTier !== undefined &&
      (typeof bundle.endingHookTier !== "string" || !SEAL_HOOK_TIERS.has(bundle.endingHookTier))) {
    throw new StudioError("STUDIO_RECORD_INVALID", "封章钩子强度标记无效，已保留原件。");
  }
  if (bundle.pacingPhase !== undefined &&
      (typeof bundle.pacingPhase !== "string" || !SEAL_PACING_PHASES.has(bundle.pacingPhase))) {
    throw new StudioError("STUDIO_RECORD_INVALID", "封章节奏相位标记无效，已保留原件。");
  }
}

function durableWrite(target: string, state: StudioState) {
  const dir = path.dirname(target);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const temp = path.join(dir, `.${randomUUID()}.tmp`);
  const fd = fs.openSync(temp, "wx", 0o600);
  try {
    try {
      fs.writeFileSync(fd, JSON.stringify(state));
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
    fs.renameSync(temp, target);
    const parent = fs.openSync(dir, "r");
    try { fs.fsyncSync(parent); } finally { fs.closeSync(parent); }
  } finally {
    fs.rmSync(temp, { force: true });
  }
}

function load(target: string): StudioState {
  let bytes: string;
  try { bytes = fs.readFileSync(target, "utf8"); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return { version: 1, topics: [], attempts: [], created: [] };
    throw error;
  }
  const state = record(JSON.parse(bytes), "创作记录");
  if (state.version !== 1 || !Array.isArray(state.topics) || !Array.isArray(state.attempts) || !Array.isArray(state.created)) {
    throw new StudioError("STUDIO_RECORD_INVALID", "本机创作记录格式无法读取，已保留原件。");
  }
  for (const raw of state.topics) {
    const topic = record(raw, "本机主题");
    if (typeof topic.id !== "string" || typeof topic.title !== "string" || !Number.isSafeInteger(topic.revision) ||
        !Number.isFinite(topic.updatedAt) || !Array.isArray(topic.chapterIds) || !Array.isArray(topic.messages) ||
        !Array.isArray(topic.decisions) || !Array.isArray(topic.selectedDecisions) || !Array.isArray(topic.candidates) ||
        !Array.isArray(topic.opinions) || !Array.isArray(topic.runs) || !Array.isArray(topic.adoptions)) {
      throw new StudioError("STUDIO_RECORD_INVALID", "本机主题格式无法读取，已保留原件。");
    }
    if (topic.privateNote !== undefined) text(topic.privateNote, "本机备注", 8000);
    for (const rawMessage of topic.messages) {
      const message = record(rawMessage, "讨论消息");
      if (message.samples !== undefined) parseSamples(message.samples);
      if (Array.isArray(message.options)) for (const rawOption of message.options) {
        const option = record(rawOption, "走向");
        if (option.sceneSources !== undefined) {
          const refs = items(option.sceneSources, "场景来源", 24, (row) =>
            items(row, "场景依据", 12, (part) => nonempty(part, "原话", 500)));
          if (!Array.isArray(option.scenes) || option.scenes.length !== refs.length) {
            throw new StudioError("STUDIO_RECORD_INVALID", "场景来源与走向不符，已保留原件。");
          }
        }
      }
    }
    if (topic.briefs !== undefined) {
      if (!Array.isArray(topic.briefs)) throw new StudioError("STUDIO_RECORD_INVALID", "约定历史无法读取。");
      for (const [i, rawBrief] of topic.briefs.entries()) {
        const brief = record(rawBrief, "约定");
        parseBrief(brief);
        if (brief.version !== i + 1) throw new StudioError("STUDIO_RECORD_INVALID", "约定版本不连续。");
        writingTarget(brief.target);
        items(brief.decisions, "方向", 24, decisionRef);
        if (!Array.isArray(brief.premises)) throw new StudioError("STUDIO_RECORD_INVALID", "约定缺少前提来源。");
        for (const value of brief.premises) {
          const premise = record(value, "前提");
          identifier(premise.topicId, "来源主题");
          identifier(premise.messageId, "来源消息");
          nonempty(premise.text, "原话");
        }
      }
    }
    for (const value of topic.candidates) {
      const candidate = record(value, "本机稿件");
      if (candidate.keep !== undefined) {
        const keep = nonempty(candidate.keep, "必留句", 1000);
        if (typeof candidate.text !== "string" || !candidate.text.includes(keep)) {
          throw new StudioError("STUDIO_RECORD_INVALID", "候选中找不到标记的必留原句，已保留原件。");
        }
      }
      if (candidate.briefVersion !== undefined) sequence(candidate.briefVersion, "约定版本", 1);
    }
  }
  if (state.seals !== undefined) {
    if (!Array.isArray(state.seals)) throw new StudioError("STUDIO_RECORD_INVALID", "本机封章记录格式无法读取，已保留原件。");
    for (const rawSeal of state.seals) validateSealBundle(rawSeal);
  }
  if (state.blueprint !== undefined) {
    state.blueprint = validateBlueprint(state.blueprint, "STUDIO_RECORD_INVALID", { strict: false });
  }
  if (state.directorCheckpoints !== undefined) {
    const checkpoints = record(state.directorCheckpoints, "总导演断点记录");
    const entries = Object.entries(checkpoints);
    if (entries.length > 64) {
      throw new StudioError("STUDIO_RECORD_INVALID", "本机总导演断点记录数量超出上限，已保留原件。");
    }
    for (const [key, rawCp] of entries) {
      validateDirectorCheckpoint(rawCp, key, "STUDIO_RECORD_INVALID");
    }
  }
  return state as unknown as StudioState;
}

export class StudioStore {
  private state: StudioState | null = null;
  private readonly file: string;

  constructor(root: string, realBookRoot: string, bookId: string) {
    const key = createHash("sha256").update(JSON.stringify([realBookRoot, bookId])).digest("hex");
    this.file = path.join(root, key, "workspace.json");
  }

  get current(): StudioState {
    if (this.state === null) {
      const fromDisk = load(this.file);
      this.state = { ...fromDisk, topics: fromDisk.topics.map((topic) => ({ ...topic, runs: topic.runs.map((run) =>
        run.state === "running" ? { ...run, state: "failed", phase: "finished", message: "上次运行已中断。可重读已存稿件。" } : run),
      })) };
    }
    return this.state;
  }

  commit(next: StudioState): void {
    durableWrite(this.file, next);
    this.state = next;
  }

  updateTopic(topic: StudioTopic, also: Partial<Pick<StudioState, "attempts" | "created">> = {}): void {
    const { topics } = this.current;
    const existing = topics.some((item) => item.id === topic.id);
    this.commit({ ...this.current, ...also, topics: existing ? topics.map((item) => item.id === topic.id ? topic : item) : [...topics, topic] });
  }

  listChapterSeals(): readonly ChapterSealBundle[] {
    return this.current.seals ?? [];
  }

  upsertChapterSeal(bundle: ChapterSealBundle): void {
    validateSealBundle(bundle);
    const existing = this.current.seals ?? [];
    const found = existing.some((item) => item.chapterId === bundle.chapterId);
    const seals = found
      ? existing.map((item) => item.chapterId === bundle.chapterId ? bundle : item)
      : [...existing, bundle];
    this.commit({ ...this.current, seals });
  }

  getBlueprint(): StoryDirectorBlueprint | null {
    return this.current.blueprint ?? null;
  }

  saveBlueprint(blueprint: StoryDirectorBlueprint | null): StoryDirectorBlueprint | null {
    if (blueprint === null) {
      const { blueprint: _removed, ...rest } = this.current;
      this.commit(rest);
      return null;
    }
    const validated = validateBlueprint(blueprint, "INVALID_STUDIO_REQUEST");
    this.commit({ ...this.current, blueprint: validated });
    return validated;
  }

  getDirectorCheckpoint(key: string): DirectorDraftCheckpoint | null {
    const trimmed = key.trim();
    if (!trimmed) return null;
    return this.current.directorCheckpoints?.[trimmed] ?? null;
  }

  saveDirectorCheckpoint(cp: DirectorDraftCheckpoint): void {
    const validated = validateDirectorCheckpoint(cp, undefined, "INVALID_STUDIO_REQUEST");
    const merged: Record<string, DirectorDraftCheckpoint> = {
      ...(this.current.directorCheckpoints ?? {}),
      [validated.key]: validated,
    };
    // 仅保留最近 12 条断点，防止本机 workspace.json 膨胀。
    const trimmedEntries = Object.entries(merged)
      .sort((a, b) => b[1].updatedAt - a[1].updatedAt)
      .slice(0, MAX_DIRECTOR_CHECKPOINTS);
    const directorCheckpoints: Record<string, DirectorDraftCheckpoint> = Object.fromEntries(trimmedEntries);
    this.commit({ ...this.current, directorCheckpoints });
  }

  clearDirectorCheckpoint(key: string): void {
    const existing = this.current.directorCheckpoints;
    if (!existing || !(key in existing)) return;
    const { [key]: _removed, ...remaining } = existing;
    if (Object.keys(remaining).length === 0) {
      const { directorCheckpoints: _empty, ...rest } = this.current;
      this.commit(rest);
      return;
    }
    this.commit({ ...this.current, directorCheckpoints: remaining });
  }
}
