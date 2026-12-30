import { randomUUID } from "node:crypto";
import type { BookChapterDocument, BookRepository, BookWorkspaceListing } from "@zhibi/book";
import type { BoundProfile, CloudEvent, StreamOptions } from "@zhibi/cloud";
import { projectVisibleReviewText, type ApprovedRequest } from "@zhibi/narrative";
import { analyzeNarrativeRetention } from "../shared/prose-quality.js";
import type {
  ChapterSealBundle,
  ChapterSealFactProposal,
  ChapterSealTimelineEvent,
  ChapterSealVoiceprint,
  ChapterStateUpdate,
  MutableStateCategory,
} from "../shared/studio-contract.js";
import { items, MAX_STUDIO_TEXT, nonempty, record, StudioError } from "./studio-input.js";

const PROTOCOL_LEAK_RE = /<[｜|]{1,2}DSML[｜|]{1,2}|<\/?[｜|]*tool_call\b/u;
const ALLOWED_ENTITY_KINDS = new Set<ChapterSealFactProposal["entityKind"]>([
  "character", "place", "item", "organization", "concept", "rule",
]);
const ALLOWED_STATE_CATEGORIES = new Set<MutableStateCategory>([
  "countdown", "asset", "power", "injury", "inventory", "location", "relation", "status",
]);

const SEAL_SYSTEM_PROMPT = [
  "你是中文长篇小说的封章记忆官。只根据本次提供的公开章稿正文，提炼可供后续章节复用的客观记忆、时间线账本与动态数值状态变更。",
  "禁止捏造正文中未出现的事实、未出场的角色或隐秘心理推测；所有事实提案、时间线节点与动态状态变更的 quote 必须逐字摘自本次公开正文。",
  "只输出严格 JSON 对象，不要附加解释说明；JSON 字符串内部如需引号请用中文「」或“”，勿用未转义的英文 \"，字段如下：",
  '{"oneLiner":"一句话概括本章最核心的事件与状态变化（30至120字）","sceneBeats":"按顺序列出2至5个关键场景节拍（用分号或换行分隔）","storyTimeSpan":"本章正文覆盖的故事内起止时间（若跨过午夜须标明相对日数，如：第1夜23:40至第2日上午10:00后；无明确钟点则写相对时段）","chapterEndState":"章末定格的相对日数与时刻、主角所在地点与手头状态（若跨夜且前夜有「明天/明早」等相对约定，须换算为章末当日的具体时段如「此时已是第2日上午，前夜约定的次日深夜即第2日当晚23:00」，防止下一章误顺延或时间倒流）","elapsedHoursEstimate":0.5,"tensionScore":1到10的整数表示本章戏剧张力,"activeCharacters":["本章实际出场或发言的人物名"],"timelineEvents":[{"when":"时间锚点（如三十年前/上个月/三天前/清晨五点半/明早七点）","event":"对应发生或揭示的客观事件","quote":"本章公开正文中支撑该时间节点的逐字原句"}],"stateUpdates":[{"subject":"主体名（角色/家族/组织/器物）","slot":"可变状态槽位（如破产倒计时/账面资金/修为境界/伤势/持有器物/当前位置）","category":"countdown|asset|power|injury|inventory|location|relation|status","value":"本章结束时该槽位的最新客观数值或状态","asOfTime":"可选，记录该数值时的故事内时点","isCountdown":true,"quote":"本章公开正文中支撑该数值变更的逐字原句"}],"factProposals":[{"entityName":"实体名","entityKind":"character|place|item|organization|concept|rule","slot":"可选状态槽位如伤势/物件/位置/关系","text":"客观可验证的新增或变更事实","quote":"正文中支撑该事实的逐字原句"}],"voiceprints":[{"speaker":"发言人物名","quote":"本章最具代表性的原话台词","styleNote":"一句话概括说话习惯、节奏或潜台词特点"}]}',
  "elapsedHoursEstimate 为数字，估算本章正文实际推进的故事内小时数（如 0.5 / 2 / 16，未知或几乎未推进时间填 0）；stateUpdates 提取本章发生数值或状态变更的倒计时、资金债务、境界战力、伤势、关键器物归属、当前位置或关系变动，若无则返回 []。",
  "若本章没有新增设定事实、时间线节点、动态状态变更或代表对白，对应数组返回 []。",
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

function repairSealJsonStrings(raw: string): string {
  let out = "";
  let inString = false;
  let escaped = false;
  for (let i = 0; i < raw.length; i += 1) {
    const ch = raw[i]!;
    if (!inString) {
      if (ch === ",") {
        let j = i + 1;
        while (j < raw.length && /\s/u.test(raw[j]!)) j += 1;
        if (raw[j] === "}" || raw[j] === "]") continue;
      }
      out += ch;
      if (ch === "\"") inString = true;
      continue;
    }
    if (escaped) {
      out += ch;
      escaped = false;
      continue;
    }
    if (ch === "\\") {
      out += ch;
      escaped = true;
      continue;
    }
    if (ch === "\n") {
      out += "\\n";
      continue;
    }
    if (ch === "\r") continue;
    if (ch === "\"") {
      let j = i + 1;
      while (j < raw.length && /\s/u.test(raw[j]!)) j += 1;
      const next = raw[j];
      if (next === undefined || next === ":" || next === "," || next === "}" || next === "]") {
        out += ch;
        inString = false;
      } else {
        out += "”";
      }
      continue;
    }
    out += ch;
  }
  return out;
}

function normalizeSealEntityKind(raw: unknown): ChapterSealFactProposal["entityKind"] | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim().toLowerCase();
  if (ALLOWED_ENTITY_KINDS.has(trimmed as ChapterSealFactProposal["entityKind"])) {
    return trimmed as ChapterSealFactProposal["entityKind"];
  }
  if (trimmed === "faction" || trimmed === "org" || trimmed === "势力" || trimmed === "组织") return "organization";
  if (trimmed === "object" || trimmed === "prop" || trimmed === "器物" || trimmed === "道具") return "item";
  if (trimmed === "person" || trimmed === "role" || trimmed === "人物" || trimmed === "角色") return "character";
  if (trimmed === "location" || trimmed === "地点") return "place";
  return null;
}

function normalizeStateCategory(raw: unknown, slotHint = ""): MutableStateCategory {
  if (typeof raw === "string") {
    const key = raw.trim().toLowerCase();
    if (ALLOWED_STATE_CATEGORIES.has(key as MutableStateCategory)) {
      return key as MutableStateCategory;
    }
    if (/countdown|timer|deadline|倒计时|剩余时间|期限|寿命|时限/u.test(key)) return "countdown";
    if (/asset|money|wealth|debt|balance|fund|资金|资产|债务|欠款|余额|存款|现金|身价|筹码/u.test(key)) return "asset";
    if (/power|realm|level|cultivation|combat|rank|境界|修为|战力|等级|段位|阶位/u.test(key)) return "power";
    if (/injury|wound|health|hp|伤势|受伤|健康|体能|中毒|血量/u.test(key)) return "injury";
    if (/inventory|item|prop|gear|weapon|equipment|possession|器物|物品|道具|装备|武器|持有|归属/u.test(key)) return "inventory";
    if (/location|place|position|位置|地点|所在|去向|住处|藏身/u.test(key)) return "location";
    if (/relation|relationship|faction|alliance|关系|阵营|立场|好感|婚约|盟友|敌对/u.test(key)) return "relation";
    if (/status|state|condition|状态|处境|状况|身份/u.test(key)) return "status";
  }
  const slot = slotHint.trim();
  if (/倒计时|剩余时间|期限|寿命|时限/u.test(slot)) return "countdown";
  if (/资金|资产|债务|欠款|余额|存款|现金|身价|筹码/u.test(slot)) return "asset";
  if (/境界|修为|战力|等级|段位|阶位/u.test(slot)) return "power";
  if (/伤势|健康|体能|中毒|血量/u.test(slot)) return "injury";
  if (/器物|物品|道具|装备|武器|持有|归属|钥匙|凭证/u.test(slot)) return "inventory";
  if (/位置|地点|所在|去向|住处|藏身/u.test(slot)) return "location";
  if (/关系|阵营|立场|好感|婚约|盟友|敌对/u.test(slot)) return "relation";
  return "status";
}

function parseElapsedHoursEstimate(raw: unknown): number | undefined {
  if (raw === undefined || raw === null) return undefined;
  let value: number;
  if (typeof raw === "number") {
    value = raw;
  } else if (typeof raw === "string" && raw.trim().length > 0) {
    const numeric = Number(raw.trim().replace(/小时$/u, "").trim());
    if (!Number.isFinite(numeric)) return undefined;
    value = numeric;
  } else {
    return undefined;
  }
  if (!Number.isFinite(value) || value < 0 || value > 876_000) return undefined;
  return Math.round(value * 100) / 100;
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
      const start = payload.indexOf("{");
      const end = payload.lastIndexOf("}");
      const slice = start >= 0 && end > start ? payload.slice(start, end + 1) : payload;
      try {
        parsed = JSON.parse(repairSealJsonStrings(slice));
      } catch {
        throw new StudioError("INVALID_MODEL_OUTPUT", "封章记忆未按严格 JSON 格式返回，请重试。");
      }
    } else {
      throw error;
    }
  }
  const data = record(parsed, "封章记忆输出");
  const oneLiner = nonempty(data.oneLiner, "一句话摘要", 500).trim();
  let sceneBeats: string;
  if (Array.isArray(data.sceneBeats)) {
    const lines = items(data.sceneBeats, "场景节拍", 16, (item) => nonempty(item, "场景节拍", 400).trim());
    if (lines.length === 0) throw new StudioError("INVALID_MODEL_OUTPUT", "封章场景节拍不能为空。");
    const joined = lines.join("\n");
    sceneBeats = joined.length <= 2_500 ? joined : Array.from(joined).slice(0, 2_400).join("").trimEnd();
  } else {
    sceneBeats = nonempty(data.sceneBeats, "场景节拍", 2_500).trim();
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
    const entityKind = normalizeSealEntityKind(proposal.entityKind);
    if (entityKind === null) {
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
  }).filter((vp) => vp.quote.length >= 2 && visibleText.includes(vp.quote));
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
  let stateSeq = 0;
  const stateUpdates = data.stateUpdates === undefined
    ? undefined
    : items<ChapterStateUpdate>(data.stateUpdates, "动态状态变更", 32, (rawUpd) => {
        stateSeq += 1;
        const upd = record(rawUpd, "动态状态变更");
        const subject = nonempty(upd.subject, "状态主体", 160).trim();
        const slot = nonempty(upd.slot, "状态槽位", 120).trim();
        const category = normalizeStateCategory(upd.category, slot);
        const value = nonempty(upd.value, "最新数值或状态", 800).trim();
        const quote = nonempty(upd.quote, "状态引文", 2_000).trim();
        const asOfTime = typeof upd.asOfTime === "string" && upd.asOfTime.trim().length > 0
          ? nonempty(upd.asOfTime, "记录时点", 240).trim()
          : undefined;
        const isCountdown = typeof upd.isCountdown === "boolean"
          ? upd.isCountdown
          : (category === "countdown" ? true : undefined);
        const id = typeof upd.id === "string" && upd.id.trim().length > 0 && upd.id.trim().length <= 128
          ? upd.id.trim()
          : `seal-state-${stateSeq}-${randomUUID().slice(0, 8)}`;
        // 严格在剥离 %% 私密批注后的公开正文中逐字核验，绝不采信模型自报结果。
        const quoteVerified = quote.length > 0 && visibleText.includes(quote);
        return {
          id,
          subject,
          slot,
          category,
          value,
          ...(asOfTime === undefined ? {} : { asOfTime }),
          ...(isCountdown === undefined ? {} : { isCountdown }),
          quote,
          quoteVerified,
        };
      });
  const elapsedHoursEstimate = parseElapsedHoursEstimate(data.elapsedHoursEstimate);
  const retention = analyzeNarrativeRetention(visibleText);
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
    ...(stateUpdates === undefined || stateUpdates.length === 0 ? {} : { stateUpdates }),
    ...(elapsedHoursEstimate === undefined ? {} : { elapsedHoursEstimate }),
    endingHookTier: retention.hook.tier,
    pacingPhase: retention.pacingPhase,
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
