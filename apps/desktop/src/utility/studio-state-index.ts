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

interface CachedChapterState {
  readonly entries: readonly { range: TextRange; kind: StateKind }[];
}

// 跨轮只缓存原件上命中的位置和类别，不缓存人物、查询或任何可见性判断。
const cache = new Map<string, CachedChapterState>();

function chapterState(chapter: BookChapterDocument): CachedChapterState {
  const key = JSON.stringify([chapter.id, chapter.fileHashHex]);
  const cached = cache.get(key);
  if (cached) return cached;
  const entries = [];
  for (const range of priorObservationRanges(chapter.body)) {
    const text = chapter.body.slice(range.fromU16, range.toU16);
    const kind = kinds.find((name) => patterns[name].test(text));
    if (kind) entries.push({ range, kind });
  }
  if (cache.size >= 2000) cache.delete(cache.keys().next().value!);
  const state = { entries };
  cache.set(key, state);
  return state;
}

export function collectPriorStateEvidence(input: PriorScene & { readonly tailStart: number }): QuoteEvidence[] {
  const { chapters, targetIndex, tailStart, entities, instruction, context, povEntity } = input;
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
    if (limit <= 0 || chapter.hasOrderConflict) continue;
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
