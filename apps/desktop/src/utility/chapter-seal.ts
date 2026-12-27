import { randomUUID } from "node:crypto";
import type { BookChapterDocument, BookRepository, BookWorkspaceListing } from "@zhibi/book";
import type { BoundProfile, CloudEvent, StreamOptions } from "@zhibi/cloud";
import { projectVisibleReviewText, type ApprovedRequest } from "@zhibi/narrative";
import type {
  ChapterSealBundle,
  ChapterSealFactProposal,
  ChapterSealTimelineEvent,
  ChapterSealVoiceprint,
} from "../shared/studio-contract.js";
import { items, MAX_STUDIO_TEXT, nonempty, record, StudioError } from "./studio-input.js";

const PROTOCOL_LEAK_RE = /<[｜|]{1,2}DSML[｜|]{1,2}|<\/?[｜|]*tool_call\b/u;
const ALLOWED_ENTITY_KINDS = new Set<ChapterSealFactProposal["entityKind"]>([
  "character", "place", "item", "organization", "concept", "rule",
]);

const SEAL_SYSTEM_PROMPT = [
  "你是中文长篇小说的封章记忆官。只根据本次提供的公开章稿正文，提炼可供后续章节复用的客观记忆与时间线账本。",
  "禁止捏造正文中未出现的事实、未出场的角色或隐秘心理推测；所有事实提案与时间线节点的 quote 必须逐字摘自本次公开正文。",
  "只输出严格 JSON 对象，不要附加解释说明；JSON 字符串内部如需引号请用中文「」或“”，勿用未转义的英文 \"，字段如下：",
  '{"oneLiner":"一句话概括本章最核心的事件与状态变化（30至120字）","sceneBeats":"按顺序列出2至5个关键场景节拍（用分号或换行分隔）","storyTimeSpan":"本章正文覆盖的故事内起止时间（如：夜班23:40至次日清晨05:30后；无明确钟点则写相对时段）","chapterEndState":"章末定格的时刻、主角所在地点与手头状态（供下一章无缝接续，防止时间倒流或地点瞬移）","tensionScore":1到10的整数表示本章戏剧张力,"activeCharacters":["本章实际出场或发言的人物名"],"timelineEvents":[{"when":"时间锚点（如三十年前/上个月/三天前/清晨五点半/明早七点）","event":"对应发生或揭示的客观事件","quote":"本章公开正文中支撑该时间节点的逐字原句"}],"factProposals":[{"entityName":"实体名","entityKind":"character|place|item|organization|concept|rule","slot":"可选状态槽位如伤势/物件/位置/关系","text":"客观可验证的新增或变更事实","quote":"正文中支撑该事实的逐字原句"}],"voiceprints":[{"speaker":"发言人物名","quote":"本章最具代表性的原话台词","styleNote":"一句话概括说话习惯、节奏或潜台词特点"}]}',
  "若本章没有新增设定事实、时间线节点或代表对白，对应数组返回 []。",
].join("\n");

function stripCodeFence(raw: string): string {
  const trimmed = raw.trim();
  const fenced = /^```(?:json)?[ \t]*\r?\n([\s\S]*?)\r?\n```$/u.exec(trimmed);
  if (fenced) return fenced[1]!.trim();
  const blocks = [...trimmed.matchAll(/```(?:json)?[ \t]*\r?\n([\s\S]*?)\r?\n```/gu)];
  return blocks.length === 1 ? blocks[0]![1]!.trim() : trimmed;
}

function resolveEntityId(
  entityName: string,
  providedId: string | undefined,
  entities: BookWorkspaceListing["entities"],
): string | undefined {
  if (providedId !== undefined) {
    const exact = entities.find((item) => item.id === providedId);
    if (exact) return exact.id;
  }
  const matches = entities.filter((item) => item.name === entityName || item.aliases.includes(entityName));
  return matches.length === 1 ? matches[0]!.id : undefined;
}

export function parseChapterSealResponse(
  raw: string,
  doc: Pick<BookChapterDocument, "id" | "title" | "fileHashHex">,
  visibleText: string,
  entities: BookWorkspaceListing["entities"],
  generatedAt = Date.now(),
): ChapterSealBundle {
  if (PROTOCOL_LEAK_RE.test(raw)) {
    throw new StudioError("INVALID_MODEL_OUTPUT", "封章输出包含工具调用标记，已拦截该结果，请重试。");
  }
  const payload = stripCodeFence(raw);
  let parsed: unknown;
  try {
    parsed = JSON.parse(payload);
  } catch (error) {
    if (error instanceof SyntaxError) {
      throw new StudioError("INVALID_MODEL_OUTPUT", "封章记忆未按严格 JSON 格式返回，请重试。");
    }
    throw error;
  }
  const data = record(parsed, "封章记忆输出");
  const oneLiner = nonempty(data.oneLiner, "一句话摘要", 300).trim();
  let sceneBeats: string;
  if (Array.isArray(data.sceneBeats)) {
    const lines = items(data.sceneBeats, "场景节拍", 16, (item) => nonempty(item, "场景节拍", 300).trim());
    if (lines.length === 0) throw new StudioError("INVALID_MODEL_OUTPUT", "封章场景节拍不能为空。");
    sceneBeats = lines.join("\n");
  } else {
    sceneBeats = nonempty(data.sceneBeats, "场景节拍", 2_000).trim();
  }
  if (typeof data.tensionScore !== "number" || !Number.isFinite(data.tensionScore) ||
      data.tensionScore < 0 || data.tensionScore > 10) {
    throw new StudioError("INVALID_MODEL_OUTPUT", "封章张力分须为 0 至 10 的有效数字。");
  }
  const tensionScore = Math.round(data.tensionScore * 10) / 10;
  const rawCharacters = items(data.activeCharacters, "出场人物", 32, (item) => nonempty(item, "出场人物", 120).trim());
  const activeCharacters = [...new Set(rawCharacters)];
  let proposalSeq = 0;
  const factProposals = items<ChapterSealFactProposal>(data.factProposals, "设定提案", 24, (rawProposal) => {
    proposalSeq += 1;
    const proposal = record(rawProposal, "设定提案");
    const entityName = nonempty(proposal.entityName, "实体名", 160).trim();
    const entityKind = proposal.entityKind;
    if (typeof entityKind !== "string" || !ALLOWED_ENTITY_KINDS.has(entityKind as ChapterSealFactProposal["entityKind"])) {
      throw new StudioError("INVALID_MODEL_OUTPUT", "封章设定提案的实体类别无效。");
    }
    const entityId = resolveEntityId(entityName, undefined, entities);
    const slot = proposal.slot === undefined ? undefined : nonempty(proposal.slot, "设定槽位", 120).trim();
    const text = nonempty(proposal.text, "设定陈述", 1_000).trim();
    const quote = nonempty(proposal.quote, "设定引文", 2_000).trim();
    const resolveOldFactId = proposal.resolveOldFactId === undefined
      ? undefined
      : nonempty(proposal.resolveOldFactId, "旧事实 ID", 256).trim();
    const id = typeof proposal.id === "string" && proposal.id.trim().length > 0 && proposal.id.trim().length <= 128
      ? proposal.id.trim()
      : `seal-fact-${proposalSeq}-${randomUUID().slice(0, 8)}`;
    // 严格在剥离 %% 私密批注后的正式正文里做精确核验，绝不采信模型自报结果。
    const quoteVerified = quote.length > 0 && visibleText.includes(quote);
    return {
      id,
      entityName,
      ...(entityId === undefined ? {} : { entityId }),
      entityKind: entityKind as ChapterSealFactProposal["entityKind"],
      ...(slot === undefined ? {} : { slot }),
      text,
      quote,
      quoteVerified,
      ...(resolveOldFactId === undefined ? {} : { resolveOldFactId }),
    };
  });
  const voiceprints = items<ChapterSealVoiceprint>(data.voiceprints, "角色声纹", 12, (rawVp) => {
    const vp = record(rawVp, "角色声纹");
    return {
      speaker: nonempty(vp.speaker, "说话人", 160).trim(),
      quote: nonempty(vp.quote, "代表台词", 1_000).trim(),
      styleNote: nonempty(vp.styleNote, "声纹注记", 500).trim(),
    };
  });
  const storyTimeSpan = typeof data.storyTimeSpan === "string" && data.storyTimeSpan.trim().length > 0
    ? nonempty(data.storyTimeSpan, "故事时间跨度", 300).trim()
    : undefined;
  const chapterEndState = typeof data.chapterEndState === "string" && data.chapterEndState.trim().length > 0
    ? nonempty(data.chapterEndState, "章末定格状态", 500).trim()
    : undefined;
  let timelineSeq = 0;
  const timelineEvents = data.timelineEvents === undefined
    ? undefined
    : items<ChapterSealTimelineEvent>(data.timelineEvents, "时间线节点", 24, (rawEvent) => {
        timelineSeq += 1;
        const ev = record(rawEvent, "时间线节点");
        const when = nonempty(ev.when, "时间锚点", 120).trim();
        const event = nonempty(ev.event, "时间线事件", 600).trim();
        const quote = nonempty(ev.quote, "时间线引文", 2_000).trim();
        const id = typeof ev.id === "string" && ev.id.trim().length > 0 && ev.id.trim().length <= 128
          ? ev.id.trim()
          : `seal-time-${timelineSeq}-${randomUUID().slice(0, 8)}`;
        // 严格在剥离 %% 私密批注后的公开正文中逐字核验，绝不采信模型自报结果。
        const quoteVerified = quote.length > 0 && visibleText.includes(quote);
        return { id, when, event, quote, quoteVerified };
      });
  return {
    chapterId: doc.id,
    chapterTitle: doc.title,
    fileHashHex: doc.fileHashHex,
    generatedAt,
    oneLiner,
    sceneBeats,
    tensionScore,
    activeCharacters,
    factProposals,
    voiceprints,
    ...(storyTimeSpan === undefined ? {} : { storyTimeSpan }),
    ...(chapterEndState === undefined ? {} : { chapterEndState }),
    ...(timelineEvents === undefined || timelineEvents.length === 0 ? {} : { timelineEvents }),
  };
}

export async function runChapterSeal(input: {
  readonly repo: BookRepository;
  readonly chapterId: string;
  readonly profile: BoundProfile;
  readonly signal?: AbortSignal;
}): Promise<ChapterSealBundle> {
  const { repo, chapterId, profile, signal } = input;
  const doc = repo.read({ id: chapterId });
  if (doc.kind !== "chapter") {
    throw new StudioError("TARGET_CHANGED", "目标章节已不可用，无法整理本章记忆。");
  }
  // 严格剥离所有 %% 私密批注行，绝不发送 doc.note、foreshadow.note 或未公开设定。
  const projection = projectVisibleReviewText(doc.body, { fromU16: 0, toU16: doc.body.length });
  if (projection === null) {
    throw new StudioError("NEEDS_REVIEW", "本章包含未闭合或异常的私密批注，暂无法整理本章记忆。");
  }
  const visibleText = projection.visibleText;
  if (visibleText.trim().length === 0) {
    throw new StudioError("TARGET_REQUIRED", "本章暂无公开正文，无法整理本章记忆。");
  }
  const listing = repo.list();
  // 仅当实体正名已直接出现在本章公开正文中时才提供命名与类别提示；
  // 绝不因别名命中反向暴露未出现的真名，也绝不向云端透传内部 entity.id。
  const mentionedEntities = listing.entities.filter((entity) =>
    entity.name.length > 0 && visibleText.includes(entity.name),
  );
  const entityHint = mentionedEntities.length === 0
    ? ""
    : `\n\n【本章提及的既有设定名录（仅供参考命名与类别）】\n${mentionedEntities.map((entity) =>
      `- ${entity.name}（类别: ${entity.kind}）`).join("\n")}`;
  const request = {
    system: SEAL_SYSTEM_PROMPT,
    prompt: `【章题】\n${doc.title}\n\n【本章公开正文】\n${visibleText}${entityHint}`,
    tools: false,
    turns: [],
  } as unknown as ApprovedRequest;

  const { stream } = await import("@zhibi/cloud");
  const streamOptions: StreamOptions = {
    ...(profile.kind === "anthropic" ? { cacheRetention: "short" as const } : {}),
  };
  let response = "";
  let ending: Extract<CloudEvent, { type: "round" }> | null = null;
  for await (const cloud of stream(request, profile, signal, streamOptions)) {
    signal?.throwIfAborted();
    if (cloud.type === "delta") {
      response += cloud.text;
      if (response.length > MAX_STUDIO_TEXT) {
        throw new StudioError("OUTPUT_LIMIT", "封章记忆响应超过长度上限。");
      }
    } else {
      if (ending !== null) throw new StudioError("MODEL_STREAM", "封章记忆流返回了多个结束事件。");
      ending = cloud;
    }
  }
  if (ending === null || ending.reason !== "stop") {
    throw new StudioError("MODEL_ERROR", "整理本章记忆未正常完成，请重试。");
  }
  return parseChapterSealResponse(response, doc, visibleText, listing.entities);
}
