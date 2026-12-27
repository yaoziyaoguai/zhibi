import { resolveBookQuote, type BookChapterDocument, type BookWorkspaceListing } from "@zhibi/book";
import { observationRanges, privateNoteRanges, type QuoteEvidence, type TextRange } from "@zhibi/narrative";
import { exactSpan } from "../shared/studio-contract.js";

export interface PriorScene {
  readonly chapters: readonly BookChapterDocument[];
  /** 按书仓阅读顺序排列，卷末新增章的下标紧接其前章。 */
  readonly targetIndex: number;
  readonly entities: BookWorkspaceListing["entities"];
  readonly povEntity?: string;
  readonly instruction: string;
  readonly context: string;
  /** 已有更新鲜封章状态证据覆盖的章节，正则兜底跳过它们。 */
  readonly skipChapterIds?: ReadonlySet<string>;
  /** 已有封章声纹覆盖的角色实体 ID 或名称，正则声纹兜底跳过它们。 */
  readonly coveredSpeakers?: ReadonlySet<string>;
}

/** 只排除确定不能使用的单元。其余原句仍须逐轮通过编译器的时点和视角检查。 */
export function* priorObservationRanges(body: string): Generator<TextRange> {
  const notes = privateNoteRanges(body);
  let i = 0;
  for (const range of observationRanges(body)) {
    while (i < notes.length && notes[i]!.toU16 <= range.fromU16) i++;
    if (i < notes.length && notes[i]!.fromU16 < range.toU16) continue;
    if (range.toU16 - range.fromU16 > 600 || body.slice(range.fromU16, range.toU16).includes("\n")) continue;
    yield range;
  }
}

export function observationEvidence(chapter: BookChapterDocument, range: TextRange): QuoteEvidence | null {
  const { fromU16, toU16 } = range;
  const span = exactSpan(chapter.body, fromU16, toU16);
  // 邻文仅用于本机定位，避免把相邻批注带进材料的来源字段。
  const ref = { chapter: chapter.id, quote: span.quote,
    prefix: span.prefix.slice(span.prefix.lastIndexOf("\n") + 1), suffix: span.suffix.split("\n", 1)[0]! };
  const resolved = resolveBookQuote(chapter.body, ref);
  if (resolved?.fromU16 !== fromU16 || resolved.toU16 !== toU16) return null;
  return { ref, fileHashHex: chapter.fileHashHex, range };
}

const patterns = {
  possession: /交给|递给|抵押|借走|借给|借了|借枪|收起|藏进|遗落|打碎|用完|最后一发/u,
  injury: /受伤|骨折|[臂腿骨指肋腕筋手脚]断|断[了臂腿骨指肋腕筋手脚]|折断|流血|中毒|脱力|晕倒|包扎|血口|出血|鲜血|伤口|划破|划伤|划出|割破|割伤|刺伤|扭伤|脱臼|淤青|纱布|缠住/u,
  location: /抵达|到达|赶到|来到|走到|走进|走出|回到|迁往|搬进|搬到|驶入|离开|进站|靠岸/u,
  promise: /答应|约定|限期|三日|午时|明天|欠条|账/u,
  relationship: /决裂|背叛|立誓|翻脸|认出/u,
};
type StateKind = keyof typeof patterns;
const kinds = Object.keys(patterns) as StateKind[];

// 本地确定性时间推进与跨章纪年锚点，零云端调用且每条原句均经 compile() 视角与私密批注复核。
const clockTransitionPattern =
  /(?:[零〇一二两三四五六七八九十\d]{1,2}点(?:半|[零一二三四五六七八九十\d]{1,2}分|整)?|[子丑寅卯辰巳午未申酉戌亥]时(?:三刻|初|正)?|(?:凌晨|半夜|午夜|清晨|天刚亮|天亮|天快亮|破晓|拂晓|正午|中午|傍晚|黄昏|入夜|深夜|夜里|五更|三更)|换班|交班|下班|出早班)/u;
const exitMovePattern =
  /(?:出了[^，。！？；\n]{0,12}(?:大门|门|屋|房|院|站|馆|楼|口)|离开|走出|赶到|来到|抵达|回到|进了[^，。！？；\n]{0,12})/u;
const historicalAnchorPattern =
  /(?:[零〇一二两三四五六七八九十百千万\d]{1,4}(?:年|个月|星期|周|天|日|小时|个时辰)(?:前|后|之前|之后)|(?:上个?月|下个?月|去年|前年|明年|当年|那年|昨晚|昨夜|昨天|前天|明早|明天|明日|次日|第二天|第三天)|(?:\d{2,4}年|\d{1,2}月\d{1,2}[日号]))/u;

interface CachedChapterState {
  readonly entries: readonly { range: TextRange; kind: StateKind }[];
  readonly clockEntries: readonly TextRange[];
  readonly historicalEntries: readonly TextRange[];
}

// 跨轮只缓存原件上命中的位置和类别，不缓存人物、查询或任何可见性判断。
const cache = new Map<string, CachedChapterState>();

function chapterState(chapter: BookChapterDocument): CachedChapterState {
  const key = JSON.stringify([chapter.id, chapter.fileHashHex]);
  const cached = cache.get(key);
  if (cached) return cached;
  const entries = [];
  const clockEntries: TextRange[] = [];
  const historicalEntries: TextRange[] = [];
  for (const range of priorObservationRanges(chapter.body)) {
    const text = chapter.body.slice(range.fromU16, range.toU16);
    const kind = kinds.find((name) => patterns[name].test(text));
    if (kind) entries.push({ range, kind });
    if (clockTransitionPattern.test(text) || exitMovePattern.test(text)) clockEntries.push(range);
    if (historicalAnchorPattern.test(text)) historicalEntries.push(range);
  }
  if (cache.size >= 2000) cache.delete(cache.keys().next().value!);
  const state = { entries, clockEntries, historicalEntries };
  cache.set(key, state);
  return state;
}

export function collectPriorStateEvidence(input: PriorScene & { readonly tailStart: number }): QuoteEvidence[] {
  const { chapters, targetIndex, tailStart, entities, instruction, context, povEntity, skipChapterIds } = input;
  if (chapters.length < 1 || targetIndex <= 0 || targetIndex > chapters.length) return [];
  const names = entities.flatMap((entity) => {
    const terms = [entity.name, ...entity.aliases].filter(Boolean);
    return entity.id === povEntity || terms.some((term) => instruction.includes(term) || context.includes(term)) ? terms : [];
  });
  // 中文指令常不分词，只用连续双字匹配相关性，不向索引或模型发送查询。
  const keywords = [...new Set([...instruction.matchAll(/(?=([\p{L}\p{N}]{2}))/gu)].map((match) => match[1]!))];
  const ranked = [];
  for (let index = 0; index < targetIndex; index++) {
    const chapter = chapters[index]!;
    const limit = index === targetIndex - 1 ? tailStart : chapter.body.length;
    if (limit <= 0 || chapter.hasOrderConflict || skipChapterIds?.has(chapter.id)) continue;
    for (const { range } of chapterState(chapter).entries) {
      if (range.toU16 > limit) break;
      const text = chapter.body.slice(range.fromU16, range.toU16);
      const relevant = names.some((name) => text.includes(name)) || keywords.some((word) => text.includes(word));
      ranked.push({ index, range, relevant });
    }
  }
  ranked.sort((a, b) => Number(b.relevant) - Number(a.relevant) || b.index - a.index || b.range.fromU16 - a.range.fromU16);
  const picked = [];
  for (const { index, range } of ranked) {
    const evidence = observationEvidence(chapters[index]!, range);
    if (evidence) picked.push({ index, evidence });
    if (picked.length === 6) break;
  }
  return picked.sort((a, b) => a.index - b.index || a.evidence.range.fromU16 - b.evidence.range.fromU16)
    .map(({ evidence }) => evidence);
}

/**
 * 本地确定性时间线取材（不消耗额外模型调用）：
 * 1. 上一章在 tailStart 之前的最后 4 条钟点/交班/离场位移原句，封死中段已离场却在下章开头时间倒流的吃书；
 * 2. 全书先前章节中至多 6 条纪年/倒推日期锚点（如“三十年前”“前年冬天”“上个月”“三天前”），按相关性与近章排序。
 */
export function collectTimelineEvidence(input: PriorScene & { readonly tailStart: number }): QuoteEvidence[] {
  const { chapters, targetIndex, tailStart, entities, instruction, context, povEntity, skipChapterIds } = input;
  if (chapters.length < 1 || targetIndex <= 0 || targetIndex > chapters.length) return [];

  const picked: { index: number; evidence: QuoteEvidence }[] = [];
  const seen = new Set<string>();
  const add = (index: number, range: TextRange) => {
    const key = `${index}:${range.fromU16}:${range.toU16}`;
    if (seen.has(key)) return false;
    const evidence = observationEvidence(chapters[index]!, range);
    if (!evidence) return false;
    seen.add(key);
    picked.push({ index, evidence });
    return true;
  };

  // 1. 紧邻上一章的钟点推进与离场位移链（取靠近章尾的最后 4 处，按正文先后排序）。
  const prevIdx = targetIndex - 1;
  const prevChapter = chapters[prevIdx]!;
  if (tailStart > 0 && !prevChapter.hasOrderConflict) {
    const prevClocks = chapterState(prevChapter).clockEntries.filter((range) => range.toU16 <= tailStart);
    for (const range of prevClocks.slice(-4)) add(prevIdx, range);
  }

  // 2. 全书跨章历史/倒推纪年锚点（跳过已有新鲜封章时间线覆盖的早期章）。
  const names = entities.flatMap((entity) => {
    const terms = [entity.name, ...entity.aliases].filter(Boolean);
    return entity.id === povEntity || terms.some((term) => instruction.includes(term) || context.includes(term)) ? terms : [];
  });
  const keywords = [...new Set([...instruction.matchAll(/(?=([\p{L}\p{N}]{2}))/gu)].map((match) => match[1]!))];
  const ranked: { index: number; range: TextRange; relevant: boolean }[] = [];
  for (let index = 0; index < targetIndex; index += 1) {
    const chapter = chapters[index]!;
    const limit = index === targetIndex - 1 ? tailStart : chapter.body.length;
    if (limit <= 0 || chapter.hasOrderConflict || skipChapterIds?.has(chapter.id)) continue;
    for (const range of chapterState(chapter).historicalEntries) {
      if (range.toU16 > limit) break;
      const text = chapter.body.slice(range.fromU16, range.toU16);
      const relevant = names.some((name) => text.includes(name)) || keywords.some((word) => text.includes(word));
      ranked.push({ index, range, relevant });
    }
  }
  ranked.sort((a, b) => Number(b.relevant) - Number(a.relevant) || b.index - a.index || b.range.fromU16 - a.range.fromU16);
  let historicalCount = 0;
  for (const { index, range } of ranked) {
    if (add(index, range)) {
      historicalCount += 1;
      if (historicalCount === 6) break;
    }
  }

  return picked
    .sort((a, b) => a.index - b.index || a.evidence.range.fromU16 - b.evidence.range.fromU16)
    .map(({ evidence }) => evidence);
}
