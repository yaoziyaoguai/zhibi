import { parseBookPoint, parseBookPovSpec, parseBookQuoteRef } from "@zhibi/book";
import { creativeLensIds, type CreativeLens } from "../shared/creative-lenses.js";
import type { ChapterBrief, VoiceSample, AdoptionLink, CandidateRef, DecisionRef, ExactSpan, OfficialTarget, SceneChoice,
  PlotChapter, StudioCommand, StudioTaskInput, StudioTopic, TopicEdit, WritingTarget } from "../shared/studio-contract.js";

export const MAX_STUDIO_TEXT = 160_000;

export class StudioError extends Error {
  constructor(readonly code: string, message: string, readonly current?: StudioTopic) {
    super(message);
    this.name = "StudioError";
  }
}

function invalid(label: string): never {
  throw new StudioError("INVALID_STUDIO_REQUEST", `${label}无效。`);
}

export function record(value: unknown, label: string): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) invalid(label);
  return value as Record<string, unknown>;
}

export function text(value: unknown, label: string, max = MAX_STUDIO_TEXT): string {
  if (typeof value !== "string" || value.length > max || /[\u0000\ud800-\udfff]/u.test(value)) invalid(label);
  return value;
}

export function nonempty(value: unknown, label: string, max = MAX_STUDIO_TEXT): string {
  const result = text(value, label, max);
  if (result.trim().length === 0) invalid(label);
  return result;
}

export function identifier(value: unknown, label: string): string {
  const result = nonempty(value, label, 256);
  if (!/^[\w.:-]+$/u.test(result) || result === "." || result === "..") invalid(label);
  return result;
}

export function narrativeId(value: unknown, label: string): string {
  const result = nonempty(value, label, MAX_STUDIO_TEXT);
  if (result !== result.trim() || /[\u0000-\u001f\u007f]/u.test(result)) invalid(label);
  return result;
}

export function sequence(value: unknown, label: string, minimum = 0): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < minimum) invalid(label);
  return value;
}

function hash(value: unknown): string {
  if (typeof value !== "string" || !/^[0-9a-f]{64}$/u.test(value)) invalid("文件版本");
  return value;
}

export function items<T>(value: unknown, label: string, max: number, parse: (item: unknown) => T): T[] {
  if (!Array.isArray(value) || value.length > max) invalid(label);
  return value.map(parse);
}

export function candidateRef(raw: unknown): CandidateRef {
  const p = record(raw, "稿版");
  return { id: identifier(p.id, "稿件 ID"), version: sequence(p.version, "稿版", 1) };
}

export function decisionRef(raw: unknown): DecisionRef {
  const p = record(raw, "创作决定");
  return { ...candidateRef(p), topicId: identifier(p.topicId, "主题 ID") };
}

function span(raw: unknown): ExactSpan {
  const p = record(raw, "选区");
  const from = sequence(p.from, "选区起点");
  const to = sequence(p.to, "选区终点");
  const quote = text(p.quote, "选区原文");
  if (quote.length === 0 || to - from !== quote.length || quote.includes("\r")) invalid("选区原文与坐标");
  return { from, to, quote, prefix: text(p.prefix, "前邻文", 128), suffix: text(p.suffix, "后邻文", 128) };
}

export function writingTarget(raw: unknown): WritingTarget {
  const p = record(raw, "写作目标");
  if (p.kind === "append") {
    const prev = p.previous === null ? null : record(p.previous, "前章");
    if (p.authorTitle !== undefined && p.authorTitle !== true) invalid("所定章题");
    return { kind: "append", volumeId: nonempty(p.volumeId, "卷 ID", 512), volumeTitle: nonempty(p.volumeTitle, "卷名", 512),
      title: nonempty(p.title, "章题", 200), ...(p.authorTitle === true ? { authorTitle: true as const } : {}),
      previous: prev === null ? null : { chapterId: nonempty(prev.chapterId, "前章 ID", 512), title: nonempty(prev.title, "前章题", 512),
        fileHashHex: hash(prev.fileHashHex), checkoutToken: nonempty(prev.checkoutToken, "前章检出", 512) } };
  }
  if (p.kind === "chapter") {
    return { kind: "chapter", chapterId: nonempty(p.chapterId, "章 ID", 512), title: nonempty(p.title, "章题", 512),
      fileHashHex: hash(p.fileHashHex), checkoutToken: nonempty(p.checkoutToken, "检出", 512), editSessionId: identifier(p.editSessionId, "编辑会话"),
      editSeq: sequence(p.editSeq, "编辑序号"), span: p.span === null ? null : span(p.span),
      ...(p.cursor === undefined ? {} : { cursor: sequence(p.cursor, "光标位置") }) };
  }
  invalid("写作目标");
}

function scene(raw: unknown): SceneChoice {
  const p = record(raw, "场景");
  const pov = p.pov === undefined || p.pov === null ? p.pov : parseBookPovSpec(p.pov);
  if (p.pov !== null && pov === null) invalid("场景视角");
  const worldAsOf = p.worldAsOf === undefined ? undefined : parseBookPoint(p.worldAsOf);
  if (worldAsOf === null) invalid("故事时点");
  return { ...(pov === undefined ? {} : { pov }), ...(worldAsOf === undefined ? {} : { worldAsOf }),
    ...(p.styleId === undefined ? {} : { styleId: identifier(p.styleId, "文风档案") }) };
}

export function parsePlot(raw: unknown): PlotChapter {
  const chapter = record(raw, "大纲章节");
  const lines = items(chapter.lines, "剧情线", 12, (value) => {
    const line = record(value, "剧情线");
    return { name: nonempty(line.name, "线名", 80), relation: nonempty(line.relation, "人物关系", 500),
      choice: nonempty(line.choice, "人物选择", 1_000), consequence: nonempty(line.consequence, "后果", 1_000) };
  });
  const scenes = items(chapter.scenes, "场景", 24, (value) => nonempty(value, "场景", 2_000));
  if (lines.length < 2 || new Set(lines.map((line) => line.name)).size !== lines.length || scenes.length < 2) {
    invalid("章安排（至少两条不同名剧情线和两个场景）");
  }
  return { title: nonempty(chapter.title, "章名", 160), lines, scenes,
    meeting: nonempty(chapter.meeting, "交会点", 1_000), seed: nonempty(chapter.seed, "伏笔", 1_000) };
}

function task(raw: unknown): StudioTaskInput {
  const p = record(raw, "创作任务");
  if (p.intent !== "draft" && p.intent !== "discuss" && p.intent !== "revise" && p.intent !== "review") invalid("创作意图");
  if (p.candidate !== undefined && p.intent !== "revise" && p.intent !== "review") invalid("候选稿操作对象");
  const reviewMode = p.reviewMode;
  if (reviewMode !== undefined && reviewMode !== "blind" && reviewMode !== "continuity" && reviewMode !== "facts") invalid("审稿方式");
  if (p.allowDraft !== undefined && typeof p.allowDraft !== "boolean") invalid("讨论的起草权限");
  const polish = p.polish;
  if (polish !== undefined && (p.intent !== "revise" || (polish !== "vivid" && polish !== "dialogue" && polish !== "senses" && polish !== "plain" && polish !== "style"))) invalid("精修方式");
  if (p.audition !== undefined && (p.audition !== true || p.intent !== "discuss" || p.matrix || p.allowDraft || p.target === null)) invalid("试写任务");
  if (p.continuation !== undefined && (p.continuation !== true || p.intent !== "draft" || writingTarget(p.target).kind !== "append" ||
      p.parents !== undefined || p.contextId !== undefined || !Array.isArray(p.decisions) || p.decisions.length > 0)) invalid("正式稿接续");
  if (p.pickup !== undefined && (!p.continuation || typeof p.pickup !== "string" || !/^source:[0-9a-f]{64}$/u.test(p.pickup))) invalid("接续起点");
  if (p.matrix !== undefined && (p.matrix !== true || p.intent !== "discuss" || p.allowDraft === true)) invalid("卷纲任务");
  if (p.useCurrent !== undefined && p.useCurrent !== true) invalid("决定版本");
  if (p.restricted !== undefined && p.restricted !== true) invalid("保密要求");
  if (p.unstuck !== undefined && (p.unstuck !== true || p.intent !== "discuss" || p.matrix || p.audition || p.allowDraft === true)) {
    invalid("反套路破局任务");
  }
  if (p.readerJury !== undefined && (p.readerJury !== true || p.intent !== "review" || (reviewMode !== undefined && reviewMode !== "blind"))) {
    invalid("读者团盲测任务");
  }
  const raceVariant = p.raceVariant;
  if (raceVariant !== undefined && (p.intent !== "draft" || (raceVariant !== "action" && raceVariant !== "subtext"))) {
    invalid("赛马镜头");
  }
  if (p.raceGroupId !== undefined && (p.intent !== "draft" || raceVariant === undefined)) {
    invalid("赛马组标识");
  }
  const raceGroupId = p.raceGroupId === undefined ? undefined : identifier(p.raceGroupId, "赛马组标识");
  const parsedTarget = p.target === null ? null : writingTarget(p.target);
  const parsedSpan = p.span === undefined ? undefined : span(p.span);
  if (p.microPolish !== undefined && (p.microPolish !== true || p.intent !== "revise" ||
      (parsedSpan === undefined && (parsedTarget?.kind !== "chapter" || parsedTarget.span === null)))) {
    invalid("微创润色任务");
  }
  const hasReviseSpan = parsedSpan !== undefined || (parsedTarget?.kind === "chapter" && parsedTarget.span !== null);
  const isPlainDiscuss = p.intent === "discuss" && !p.matrix && !p.audition && p.allowDraft !== true;
  const craftMode = p.craftMode;
  if (craftMode !== undefined) {
    if (
      (craftMode !== "story_ignite" &&
        craftMode !== "opening_grab" &&
        craftMode !== "chapter_hook" &&
        craftMode !== "plot_reversal" &&
        craftMode !== "proactive_next") ||
      p.unstuck === true
    ) {
      invalid("叙事技法模式");
    }
    if ((craftMode === "story_ignite" || craftMode === "proactive_next") && !isPlainDiscuss) {
      invalid("叙事技法模式");
    }
    if (craftMode === "opening_grab" && (p.intent !== "revise" || !hasReviseSpan)) {
      invalid("叙事技法模式");
    }
    if ((craftMode === "chapter_hook" || craftMode === "plot_reversal") &&
        !((p.intent === "revise" && hasReviseSpan) || isPlainDiscuss)) {
      invalid("叙事技法模式");
    }
  }
  const hookArchetype = p.hookArchetype;
  if (hookArchetype !== undefined) {
    if (
      craftMode !== "chapter_hook" ||
      (hookArchetype !== "suspense_question" &&
        hookArchetype !== "imminent_crisis" &&
        hookArchetype !== "cognitive_reversal" &&
        hookArchetype !== "temptation_secret" &&
        hookArchetype !== "identity_glimpse")
    ) {
      invalid("章末钩子母型");
    }
  }
  const weaveForeshadowIds = p.weaveForeshadowIds === undefined
    ? undefined
    : items(p.weaveForeshadowIds, "推进伏笔", 8, (item) => narrativeId(item, "伏笔 ID"));
  if (weaveForeshadowIds !== undefined && new Set(weaveForeshadowIds).size !== weaveForeshadowIds.length) {
    invalid("重复的推进伏笔");
  }
  const keys = (value: unknown) => items(value, "参考项", 128, (item) => nonempty(item, "参考项", 512));
  const lenses = p.lenses === undefined ? undefined : items<CreativeLens>(p.lenses, "专业辅助", creativeLensIds.length, (value) => {
    const id = creativeLensIds.find((lens) => lens === value);
    if (id === undefined) invalid("专业辅助");
    return id;
  });
  if (lenses !== undefined && new Set(lenses).size !== lenses.length) invalid("重复的专业辅助");
  return {
    intent: p.intent, expectedRevision: sequence(p.expectedRevision, "主题版本"), instruction: nonempty(p.instruction, "创作指令", 24_000),
    target: parsedTarget, profileId: identifier(p.profileId, "模型档案"),
    ...(p.profileVersion === undefined ? {} : { profileVersion: sequence(p.profileVersion, "档案状态版本") }),
    decisions: items(p.decisions, "创作决定", 24, decisionRef),
    ...(p.candidate === undefined ? {} : { candidate: candidateRef(p.candidate) }),
    ...(p.parents === undefined ? {} : { parents: items(p.parents, "父稿版", 2, candidateRef) }),
    ...(parsedSpan === undefined ? {} : { span: parsedSpan }),
    ...(p.opinionId === undefined ? {} : { opinionId: identifier(p.opinionId, "审稿意见") }),
    ...(reviewMode === undefined ? {} : { reviewMode }),
    ...(p.messageId === undefined ? {} : { messageId: identifier(p.messageId, "讨论消息") }),
    ...(p.optionMessageId === undefined ? {} : { optionMessageId: identifier(p.optionMessageId, "走向来源") }),
    ...(lenses === undefined ? {} : { lenses }),
    ...(p.scene === undefined ? {} : { scene: scene(p.scene) }),
    ...(p.omitted === undefined ? {} : { omitted: keys(p.omitted) }),
    ...(p.sources === undefined ? {} : { sources: items(p.sources, "选定原文", 24, (rawSource) => {
      const source = record(rawSource, "原文引用");
      const { fileHashHex, ...quote } = source;
      const ref = parseBookQuoteRef(quote);
      if (ref === null) invalid("原文引用");
      return { ...ref, fileHashHex: hash(fileHashHex) };
    }) }),
    ...(p.witnessed === undefined ? {} : { witnessed: items(p.witnessed, "在场原句", 128, (item) => hash(item)) }),
    ...(p.reviewedMaterials === undefined ? {} : { reviewedMaterials: keys(p.reviewedMaterials) }),
    ...(p.allowDraft === undefined ? {} : { allowDraft: p.allowDraft }),
    ...(polish === undefined ? {} : { polish }),
    ...(p.useCurrent === true ? { useCurrent: true } : {}),
    ...(p.audition === true ? { audition: true } : {}),
    ...(p.continuation === true ? { continuation: true } : {}),
    ...(p.pickup === undefined ? {} : { pickup: p.pickup }),
    ...(p.matrix === true ? { matrix: true } : {}),
    ...(p.restricted === true ? { restricted: true } : {}),
    ...(p.unstuck === true ? { unstuck: true } : {}),
    ...(p.readerJury === true ? { readerJury: true } : {}),
    ...(raceVariant === undefined ? {} : { raceVariant }),
    ...(raceGroupId === undefined ? {} : { raceGroupId }),
    ...(p.microPolish === true ? { microPolish: true } : {}),
    ...(weaveForeshadowIds === undefined || weaveForeshadowIds.length === 0 ? {} : { weaveForeshadowIds }),
    ...(p.contextId === undefined ? {} : { contextId: identifier(p.contextId, "前提来源") }),
    ...(craftMode === undefined ? {} : { craftMode }),
    ...(hookArchetype === undefined ? {} : { hookArchetype }),
  };
}

export function parseBrief(raw: unknown): ChapterBrief {
  const p = record(raw, "本章约定");
  const source = p.sample === undefined ? undefined : record(p.sample, "试写来源");
  let sample: ChapterBrief["sample"];
  if (source !== undefined) {
    if (source.index !== 0 && source.index !== 1) invalid("样段序号");
    sample = { messageId: identifier(source.messageId, "试写答复"), index: source.index };
  }
  const keep = text(p.keep, "必留原句", 1000);
  if (keep !== "" && (!keep.trim() || /[\r\n]/u.test(keep))) invalid("必留原句");
  return { change: text(p.change, "本章变化", 1000), cost: text(p.cost, "选择和代价", 1000),
    visible: text(p.visible, "读者可见", 1000), preference: text(p.preference, "写法要求", 2000),
    keep, sample };
}

export function parseSamples(raw: unknown): VoiceSample[] {
  const samples = items(raw, "试写", 2, (item) => {
    const value = record(item, "样段");
    const prose = nonempty(value.text, "样段正文", 600);
    const size = Array.from(prose.trim()).length;
    if (size < 100 || size > 250 || prose.includes("\r")) invalid("样段长度或换行");
    return { text: prose, technique: nonempty(value.technique, "写法区别", 500) };
  });
  const prose = samples.map((item) => item.text.normalize("NFKC").replace(/[\p{White_Space}\p{P}]/gu, ""));
  if (prose.length !== 2 || prose.some((text) => !text.length) || prose[0] === prose[1]) invalid("两种不同写法");
  return samples;
}

function edit(raw: unknown): TopicEdit {
  const p = record(raw, "主题修改");
  if (p.kind === "create") return { kind: "create", title: nonempty(p.title, "主题名", 160) };
  const common = { topicId: identifier(p.topicId, "主题 ID"), expectedRevision: sequence(p.expectedRevision, "主题版本", 1) };
  if (p.kind === "privateNote") return { ...common, kind: p.kind, text: text(p.text, "本机备注", 8000) };
  if (p.kind === "setBrief") return { ...common, kind: p.kind, target: writingTarget(p.target), brief: parseBrief(p.brief),
    ...(p.contextId === undefined ? {} : { contextId: identifier(p.contextId, "约定来源") }) };
  if (p.kind === "editCandidate") return { ...common, kind: p.kind, candidate: candidateRef(p.candidate), text: nonempty(p.text, "候选正文") };
  if (p.kind === "selectDecisions") return { ...common, kind: p.kind, decisions: items(p.decisions, "当前决定", 24, decisionRef) };
  if (p.kind === "setPremise") return { ...common, kind: p.kind, messageId: identifier(p.messageId, "前提来源"),
    text: p.text === null ? null : nonempty(p.text, "更正后的前提", 24_000) };
  if (p.kind === "selectDirection") return { ...common, kind: p.kind,
    ...(p.plot === undefined ? {} : { plot: parsePlot(p.plot) }),
    messageId: identifier(p.messageId, "讨论消息"), optionId: identifier(p.optionId, "备选走向"),
    scenes: items(p.scenes, "场景顺序", 24, (item) => nonempty(item, "场景", 2_000)),
    target: p.target === null ? null : writingTarget(p.target) };
  invalid("主题修改");
}

export function studioCommand(method: unknown, params: unknown): StudioCommand {
  if (method === "listTopics" && params === undefined) return { method };
  if (method === "editTopic") return { method, params: edit(params) };
  if (method === "readTopic" || method === "run" || method === "cancel") {
    const p = record(params, "创作命令参数");
    if (method === "cancel") return { method, params: { runId: identifier(p.runId, "运行 ID") } };
    if (method === "readTopic" && p.preview !== undefined) return { method, params: {
      topicId: p.topicId === null ? null : identifier(p.topicId, "主题 ID"), preview: task(p.preview),
    } };
    const topicId = identifier(p.topicId, "主题 ID");
    if (method === "readTopic") return { method, params: { topicId } };
    return { method, params: { topicId, task: task(p.task) } };
  }
  throw new StudioError("UNSUPPORTED_STUDIO_METHOD", "此创作命令不可用。");
}

export function adoptionLink(raw: unknown): AdoptionLink {
  const p = record(raw, "采纳关系");
  const topicId = identifier(p.topicId, "主题 ID");
  const candidate = candidateRef(p.candidate);
  if (p.kind === "create") return { kind: p.kind, topicId, candidate };
  if (p.kind === "save") {
    const target = writingTarget(p.target);
    if (target.kind === "chapter") return { kind: p.kind, topicId, candidate, target: target satisfies OfficialTarget };
  }
  return invalid("采纳关系");
}
