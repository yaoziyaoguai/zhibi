import { createHash } from "node:crypto";
import { resolveBookQuote, type BookChapterDocument, type BookEntityDocument, type BookIndex, type BookPoint,
  type BookQuoteHit, type BookRepository, type BookWorkspaceListing } from "@zhibi/book";
import { comparePositions, compile, isObservableAction, observationRanges, privateFragmentCheck, privateNoteRanges, resolvePoint, resolveQuote, selectLorebookEntities, selectionBoundaries, stripPrivateNoteLines, viewAt, type CompileResult, type LorebookCandidateEntry, type NarrativeDiagnostic,
  type CompileInput, type NarrativeQuoteSource, type NarrativeSnapshot, type NarrativeSource, type NarrativeTarget, type NarrativeToolTurn,
  type QuoteEvidence, type SceneObservation, type TaskObject, type TextRange } from "@zhibi/narrative";
import { exactSpan, locateSpan, sameCandidate, type AppendTarget, type AuthorPremise, type BriefRevision, type ChapterSealBundle, type StoryDirectorBlueprint, type StudioCandidate, type StudioDecision,
  type OpenThreadItem, type Polish, type StudioMaterial, type StudioMessage, type StudioOpinion, type StudioPreview, type StudioTaskInput } from "../shared/studio-contract.js";
import { StudioError } from "./studio-input.js";
import { normalizedClue, noteSafeExactSpan } from "./studio-output.js";
import { directionBrief, discussionExcerpt, projectPremise, specialistInstructions, visibleCondition, withheldPlans, type SceneChoices } from "./creative-methods.js";
import { changedNarrator, changedSources, checkLock, sceneFilter, type sampleFor } from "./studio-brief.js";
import { withdrawnParts } from "./studio-premises.js";
import { signalLimit } from "./signal-limit.js";
import { collectPriorStateEvidence, collectTimelineEvidence, observationEvidence, priorObservationRanges } from "./studio-state-index.js";
import { collectCharacterVoiceAnchors } from "./studio-voice.js";
import { buildStyleRhythmGuidance, resolveEffectiveStyleId } from "./studio-style-evidence.js";

const polish: Record<Polish, string> = {
  vivid: "化平为奇：把抽象情绪标签和笼统过程流水账，改写为视点人物当场可感知的器物交互、肢体微动作、呼吸停顿与潜台词短句交锋；禁止堆砌「眼中闪过一丝/倒吸一口凉气/嘴角勾起一抹/空气仿佛凝固」等空洞套话，严守原意、数字、胜负关系与当前视角所知边界，不增添无依据的剧情事实。",
  dialogue: "对白精修：保留说话人的目的、言外之意和已知范围，改变措辞和停顿，使各人声音可辨。",
  senses: "五感扩写：从视点人物可感知的细节中取舍，写进动作，不机械罗列感官，不增添剧情事实。",
  plain: "去套话：删去重复总结和惯用比喻，用具体动作承载语气，保留原意。",
  style: "个人文风：只借所选文风及可用样章的句法、节奏与用词，不移植样章人物与事件。",
};
const SOURCE_CAP = 12;
const EXCERPT_CAP = 600;

export function chapterDocument(repo: BookRepository, id: string): BookChapterDocument {
  const document = repo.read({ id });
  if (document.kind !== "chapter") throw new StudioError("TARGET_CHANGED", "目标章节已不可用。");
  return document;
}

export function precedingChapter(listing: BookWorkspaceListing, volumeId: string) {
  const volume = listing.book.volumes.find((item) => item.id === volumeId);
  if (volume === undefined) throw new StudioError("TARGET_CHANGED", "目标卷已变化，请重新选择。");
  return listing.chapters.findLast((item) => item.volumeIndex <= volume.index);
}

export function checkAppend(target: AppendTarget, listing: BookWorkspaceListing, repo: BookRepository): BookChapterDocument | null {
  const preceding = precedingChapter(listing, target.volumeId);
  if (preceding === undefined && target.previous === null) return null;
  if (preceding === undefined || target.previous === null || preceding.id !== target.previous.chapterId || preceding.hasOrderConflict) {
    throw new StudioError("TARGET_CHANGED", "卷末接续位置已变化，请核对原稿和候选后重新准备。");
  }
  const document = chapterDocument(repo, preceding.id);
  if (document.fileHashHex !== target.previous.fileHashHex || document.checkoutToken !== target.previous.checkoutToken) {
    throw new StudioError("TARGET_CHANGED", "接续的上一章已有新版本，请重新查看本次参考。");
  }
  return document;
}

export const SECRET_CLAUSE_SPLIT = /[，,。！？!?；;、：:\r\n]+/u;

export function extractNoteClauses(text: string, minimum = 4): string[] {
  const parts = text.split(SECRET_CLAUSE_SPLIT).map((part) => part.trim()).filter(Boolean);
  if (parts.length === 0 || (parts.length === 1 && parts[0] === text.trim())) return [];
  return parts.filter((part) => normalizedClue(part).length >= minimum);
}

export function foreshadowNotes(listing: BookWorkspaceListing) {
  const notes = new Set<string>();
  for (const { note } of listing.book.foreshadows) notes.add(note);
  for (const entry of listing.diagnostics) {
    if (entry.code === "INVALID_FORESHADOW" && "protectedNote" in entry && typeof entry.protectedNote === "string") {
      notes.add(entry.protectedNote);
    }
  }
  return notes;
}

function snapshot(repo: BookRepository, listing: BookWorkspaceListing) {
  return {
    volumes: listing.book.volumes,
    chapters: listing.chapters.map((entry) => chapterDocument(repo, entry.id)),
    entities: listing.entities.map((entry): BookEntityDocument => {
      const doc = repo.read({ id: entry.id });
      if (doc.kind !== "entity") throw new StudioError("TARGET_CHANGED", "设定在取材时已发生变化，请刷新目录。");
      return doc;
    }),
    diagnostics: listing.diagnostics,
    privateNotes: [...foreshadowNotes(listing)],
  } satisfies NarrativeSnapshot;
}

function bookVersion(listing: BookWorkspaceListing, book: ReturnType<typeof snapshot>): string {
  // 保留完整诊断，失效伏笔即使只改变备注内容或可提取性，也必须撤销旧授权。
  const version = ({ id, relPath, fileHashHex }: BookChapterDocument | BookEntityDocument) => [id, relPath, fileHashHex];
  return createHash("sha256").update(JSON.stringify([
    listing.book, listing.diagnostics, listing.styles.fileHashHex, book.chapters.map(version), book.entities.map(version),
  ])).digest("hex");
}

export function currentBookVersion(repo: BookRepository): string {
  const listing = repo.list();
  return bookVersion(listing, snapshot(repo, listing));
}

const QUOTE_SPAN_BOUNDARY = /[\n。！？!?；;]/u;
const TRAILING_CLOSERS = /^[”’」』）】]+$/u;
const ONLY_CLOSERS_OR_SPACE = /^[”’」』）】\s]+$/u;

interface ObservationUnitMatch {
  readonly unit: TextRange;
  readonly trimmed: TextRange;
  readonly trimmedQuote: string;
}

interface ChapterObservationCache {
  readonly doc: BookChapterDocument;
  readonly units: readonly TextRange[];
}

export function evidenceFromHit(hit: BookQuoteHit): QuoteEvidence {
  return { ref: { chapter: hit.chapterId, quote: hit.quote, prefix: hit.prefix, suffix: hit.suffix }, fileHashHex: hit.fileHashHex,
    range: { fromU16: hit.fromU16, toU16: hit.toU16 } };
}

function evidenceKeyFor(chapter: string, fileHashHex: string, range: TextRange, quote: string): string {
  return `source:${createHash("sha256").update(JSON.stringify([chapter, fileHashHex, range.fromU16, range.toU16, quote])).digest("hex")}`;
}

function evidenceKey({ ref, fileHashHex, range }: QuoteEvidence): string {
  return evidenceKeyFor(ref.chapter, fileHashHex, range, ref.quote);
}

function validOffset(body: string, offset: number): boolean {
  if (!Number.isInteger(offset) || offset < 0 || offset > body.length) return false;
  const at = body.charCodeAt(offset);
  const before = body.charCodeAt(offset - 1);
  return !(at >= 0xdc00 && at <= 0xdfff && before >= 0xd800 && before <= 0xdbff);
}

function validTextRange(body: string, { fromU16, toU16 }: TextRange): boolean {
  return fromU16 < toU16 && validOffset(body, fromU16) && validOffset(body, toU16);
}

function matchSingleObservation(body: string, units: readonly TextRange[], range: TextRange): ObservationUnitMatch | null {
  if (!validTextRange(body, range)) return null;
  const selected = body.slice(range.fromU16, range.toU16);
  const trimmedQuote = selected.trim();
  if (!trimmedQuote || selected.includes("\n")) return null;
  const trimmedFrom = range.fromU16 + selected.length - selected.trimStart().length;
  const trimmedTo = trimmedFrom + trimmedQuote.length;
  for (const unit of units) {
    if (unit.toU16 <= trimmedFrom) continue;
    const sentence = body.slice(unit.fromU16, unit.toU16);
    if (sentence.includes("\n")) return null;
    const unitTrimmed = sentence.trim();
    const unitTrimmedFrom = unit.fromU16 + sentence.length - sentence.trimStart().length;
    if (unitTrimmed === trimmedQuote && unitTrimmedFrom === trimmedFrom) {
      return { unit, trimmed: { fromU16: trimmedFrom, toU16: trimmedTo }, trimmedQuote };
    }
    return null;
  }
  return null;
}

function matchEvidenceObservation(entry: ChapterObservationCache | null, evidence: QuoteEvidence): ObservationUnitMatch | null {
  if (entry === null || entry.doc.fileHashHex !== evidence.fileHashHex) return null;
  const { fromU16, toU16 } = evidence.range;
  if (!validTextRange(entry.doc.body, evidence.range)) return null;
  if (entry.doc.body.slice(fromU16, toU16) !== evidence.ref.quote) return null;
  return matchSingleObservation(entry.doc.body, entry.units, evidence.range);
}

function canonicalObservationKey(entry: ChapterObservationCache | null, evidence: QuoteEvidence): string | null {
  const matched = matchEvidenceObservation(entry, evidence);
  return matched === null ? null : evidenceKeyFor(evidence.ref.chapter, evidence.fileHashHex, matched.trimmed, matched.trimmedQuote);
}

/**
 * 将真实索引 quoteForSpan 产出的边界截断命中（如漏掉句末右引号、引号内分句、或带上前句句末右引号）
 * 严格对齐为唯一包络的单句 observationRanges 单元。
 * 过期哈希、跨句块或任意短片段一律原样返回，交由叙事编译器按原有规则拦截。
 */
function alignQuoteEvidence(entry: ChapterObservationCache | null, evidence: QuoteEvidence): QuoteEvidence {
  if (entry === null || entry.doc.fileHashHex !== evidence.fileHashHex) return evidence;
  const { doc, units } = entry;
  const { fromU16: from, toU16: to } = evidence.range;
  if (!validTextRange(doc.body, evidence.range)) return evidence;
  if (doc.body.slice(from, to) !== evidence.ref.quote || evidence.ref.quote.includes("\n")) return evidence;
  if (matchSingleObservation(doc.body, units, evidence.range) !== null) return evidence;

  // 仅处理严格满足 quoteForSpan 起止边界的索引命中，绝不把任意短片段扩成整句。
  const validLeft = from === 0 || QUOTE_SPAN_BOUNDARY.test(doc.body.charAt(from - 1));
  const validRight = to === doc.body.length || doc.body.charAt(to) === "\n" || QUOTE_SPAN_BOUNDARY.test(doc.body.charAt(to - 1));
  if (!validLeft || !validRight) return evidence;

  const overlapping = units.filter((unit) => unit.fromU16 < to && from < unit.toU16);
  let target: TextRange | null = null;
  if (overlapping.length === 1) {
    const unit = overlapping[0]!;
    if (unit.fromU16 <= from && to <= unit.toU16 && !ONLY_CLOSERS_OR_SPACE.test(evidence.ref.quote)) {
      target = unit;
    }
  } else if (overlapping.length === 2) {
    const [prev, curr] = overlapping as [TextRange, TextRange];
    const leading = doc.body.slice(from, prev.toU16);
    const bodyPart = doc.body.slice(curr.fromU16, to);
    if (
      prev.fromU16 < from &&
      prev.toU16 === curr.fromU16 &&
      to <= curr.toU16 &&
      TRAILING_CLOSERS.test(leading) &&
      bodyPart.length > 0 &&
      !ONLY_CLOSERS_OR_SPACE.test(bodyPart)
    ) {
      target = curr;
    }
  }
  if (target === null) return evidence;

  const alignedQuote = doc.body.slice(target.fromU16, target.toU16);
  if (alignedQuote.includes("\n") || alignedQuote.trim().length === 0) return evidence;
  const { prefix, suffix } = exactSpan(doc.body, target.fromU16, target.toU16);
  const ref = { chapter: doc.id, quote: alignedQuote, prefix, suffix };
  const resolved = resolveBookQuote(doc.body, ref);
  if (resolved?.fromU16 !== target.fromU16 || resolved.toU16 !== target.toU16) return evidence;
  return { ref, fileHashHex: doc.fileHashHex, range: { fromU16: target.fromU16, toU16: target.toU16 } };
}

function alignQuoteHit(entry: ChapterObservationCache | null, hit: BookQuoteHit): BookQuoteHit {
  if (entry === null) return hit;
  const raw = evidenceFromHit(hit);
  const aligned = alignQuoteEvidence(entry, raw);
  if (aligned === raw) return hit;
  return {
    ...hit,
    fromU16: aligned.range.fromU16,
    toU16: aligned.range.toU16,
    quote: aligned.ref.quote,
    prefix: aligned.ref.prefix ?? "",
    suffix: aligned.ref.suffix ?? "",
  };
}

function lookupChapterCache(
  chapters: ReadonlyMap<string, BookChapterDocument> | undefined,
  chapterId: string,
  cache: Map<string, ChapterObservationCache | null>,
): ChapterObservationCache | null {
  if (chapters === undefined) return null;
  if (cache.has(chapterId)) return cache.get(chapterId)!;
  const doc = chapters.get(chapterId);
  const entry = doc === undefined ? null : { doc, units: [...observationRanges(doc.body)] };
  cache.set(chapterId, entry);
  return entry;
}

export async function findSource(
  index: BookIndex,
  query: string,
  materials: readonly StudioMaterial[],
  chapters?: ReadonlyMap<string, BookChapterDocument>,
) {
  const chapterCache = new Map<string, ChapterObservationCache | null>();
  const entryFor = (chapterId: string) => lookupChapterCache(chapters, chapterId, chapterCache);

  const exact = await index.find({ kind: "text", query });
  if (exact.hits.length || exact.notice !== null || exact.progress.state !== "ready") {
    if (!exact.hits.length || chapters === undefined) return exact.hits;
    const unique = new Map<string, BookQuoteHit>();
    for (const rawHit of exact.hits) {
      const entry = entryFor(rawHit.chapterId);
      const hit = alignQuoteHit(entry, rawHit);
      const ev = evidenceFromHit(hit);
      const key = canonicalObservationKey(entry, ev) ?? evidenceKey(ev);
      if (!unique.has(key)) unique.set(key, hit);
    }
    return [...unique.values()];
  }

  // 模型有时把几个关键词拼在一次调用里。已有获准原句时只拆查其中出现的词；
  // 若本轮尚未带入任何正文原句且已传入书稿快照，则按空白切分实词拆查，所有命中仍须经编译器严格复核视角与保密范围。
  const parts = [...new Set(query.trim().split(/[\s、，,；;]+/u))].filter(Boolean);
  if (parts.length < 2) return [];
  const quotes = materials.filter((m) => m.key.startsWith("source:") && m.source?.quote === m.text);
  const emptyQuoteFallback = quotes.length === 0 && chapters !== undefined && chapters.size > 0;
  if (quotes.length === 0 && !emptyQuoteFallback) return [];
  const terms = (emptyQuoteFallback
    ? parts.filter((word) => Array.from(word).length >= 2)
    : parts.filter((word) => Array.from(word).length >= 2 && quotes.some((m) => m.text.includes(word)))
  ).sort((a, b) => b.length - a.length).slice(0, 4);
  const allowedKeys = new Set(quotes.map((m) => m.key));
  if (chapters !== undefined && !emptyQuoteFallback) {
    for (const m of quotes) {
      if (!m.source || m.sourceOffset === undefined) continue;
      const entry = entryFor(m.source.chapter);
      const canonical = canonicalObservationKey(entry, {
        ref: { chapter: m.source.chapter, quote: m.source.quote, prefix: m.source.prefix, suffix: m.source.suffix },
        fileHashHex: m.source.fileHashHex,
        range: { fromU16: m.sourceOffset, toU16: m.sourceOffset + m.source.quote.length },
      });
      if (canonical !== null) allowedKeys.add(canonical);
    }
  }
  const found = new Map<string, BookQuoteHit>();
  for (const word of terms) {
    const matches = await index.find({ kind: "text", query: word });
    if (matches.notice !== null || matches.progress.state !== "ready") return [];
    for (const rawHit of matches.hits) {
      const entry = entryFor(rawHit.chapterId);
      const hit = alignQuoteHit(entry, rawHit);
      const ev = evidenceFromHit(hit);
      const exactKey = evidenceKey(ev);
      const canonical = canonicalObservationKey(entry, ev);
      if (emptyQuoteFallback || allowedKeys.has(exactKey) || (canonical !== null && allowedKeys.has(canonical))) {
        const dedupKey = canonical ?? exactKey;
        if (!found.has(dedupKey)) found.set(dedupKey, hit);
      }
    }
  }
  return [...found.values()];
}

const pureDialogue = /^(?:“[^“”\n]{1,160}”|「[^「」\n]{1,160}」|『[^『』\n]{1,160}』)$/u;
const cardlessPovShift = /(?:(?:换|改|切|转|用|以|从)[^，,。！？!?\n]{0,10}(?:视[角点]|人称)|(?:视[角点]|人称)(?:变|改|换|切))/u;

function shiftsToLimitedPov(instruction: string): boolean {
  return cardlessPovShift.test(instruction) && !/全知/u.test(instruction);
}

function isNarrativeAction(quote: string): boolean {
  const trimmed = quote.trim();
  return !pureDialogue.test(trimmed) && isObservableAction(trimmed);
}

function isNonDialogue(quote: string): boolean {
  return !pureDialogue.test(quote.trim());
}

export function noteSafeSource(doc: BookChapterDocument, { fromU16, toU16 }: TextRange, exact?: QuoteEvidence["ref"]) {
  const span = noteSafeExactSpan(doc.body, fromU16, toU16, privateNoteRanges(doc.body));
  if (span === null) return null;
  // 显式引文和查据也可能携带批注。裁剪时不扩大原有的邻文范围。
  const prefix = exact && (exact.prefix?.length ?? 0) <= span.prefix.length ? exact.prefix : span.prefix;
  const suffix = exact && (exact.suffix?.length ?? 0) <= span.suffix.length ? exact.suffix : span.suffix;
  const clipped = { chapter: doc.id, quote: span.quote, prefix, suffix };
  if (resolveBookQuote(doc.body, clipped)?.fromU16 !== fromU16) return null;
  return { ...clipped, fileHashHex: doc.fileHashHex };
}

function lastPublicOffset(body: string, noteRanges: readonly TextRange[]): number {
  let pos = body.length;
  let noteIndex = noteRanges.length - 1;
  while (pos > 0) {
    while (noteIndex >= 0 && noteRanges[noteIndex]!.fromU16 >= pos) noteIndex -= 1;
    if (noteIndex >= 0 && noteRanges[noteIndex]!.toU16 >= pos) {
      pos = noteRanges[noteIndex]!.fromU16;
      continue;
    }
    if (/\s/u.test(body[pos - 1]!)) {
      pos -= 1;
      continue;
    }
    break;
  }
  return pos;
}

function headSentences(document: BookChapterDocument, limit = 4): QuoteEvidence[] {
  const noteRanges = privateNoteRanges(document.body);
  const windowEnd = Math.min(document.body.length, 6_000);
  const eligible: QuoteEvidence[] = [];
  for (const range of observationRanges(document.body.slice(0, windowEnd))) {
    const start = range.fromU16;
    const end = range.toU16;
    if (end - start > EXCERPT_CAP) continue;
    const span = noteSafeExactSpan(document.body, start, end, noteRanges);
    if (!span || !span.quote.trim() || span.quote.trimStart().startsWith("%%")) continue;
    const ref = { chapter: document.id, quote: span.quote, prefix: span.prefix, suffix: span.suffix };
    if (resolveBookQuote(document.body, ref)?.fromU16 !== start) continue;
    eligible.push({ ref, fileHashHex: document.fileHashHex, range: { fromU16: start, toU16: end } });
    if (eligible.length >= limit) break;
  }
  return eligible;
}

function collectTailWindow(document: BookChapterDocument, noteRanges: readonly TextRange[], endOffset: number): QuoteEvidence[] {
  const eligible: QuoteEvidence[] = [];
  const tail = Math.max(0, endOffset - 6_000);
  const from = tail === 0 ? 0 : document.body.indexOf("\n", tail) + 1;
  if (tail > 0 && (from === 0 || from >= endOffset)) return [];
  for (const range of observationRanges(document.body.slice(from, endOffset))) {
    const start = from + range.fromU16;
    const end = from + range.toU16;
    if (end - start > EXCERPT_CAP) continue;
    const span = noteSafeExactSpan(document.body, start, end, noteRanges);
    if (!span || !span.quote.trim() || span.quote.trimStart().startsWith("%%")) continue;
    const ref = { chapter: document.id, quote: span.quote, prefix: span.prefix, suffix: span.suffix };
    if (resolveBookQuote(document.body, ref)?.fromU16 !== start) continue;
    eligible.push({ ref, fileHashHex: document.fileHashHex, range: { fromU16: start, toU16: end } });
  }
  return eligible;
}

function tailSentences(document: BookChapterDocument, expanded = false): QuoteEvidence[] {
  const noteRanges = privateNoteRanges(document.body);
  let eligible = collectTailWindow(document, noteRanges, document.body.length);
  // 章尾大段 %% 私密批注撑爆最后 6000 码元窗口时，向前定位最后一个公开非空白字符再取 6000 码元公开窗口。
  if (eligible.length === 0 && noteRanges.length > 0) {
    const publicEnd = lastPublicOffset(document.body, noteRanges);
    if (publicEnd > 0 && publicEnd < document.body.length) {
      eligible = collectTailWindow(document, noteRanges, publicEnd);
    }
  }
  if (!expanded) {
    if (eligible.length <= SOURCE_CAP) return eligible;
    // 在总量上限内优先为尾段的物理动作与非对白叙述句留位，避免大量纯短对白挤走关键状态。
    // 所选候选保持原文先后顺序，最终仍全部交由叙事编译器逐句复核权限。
    const picked = new Set<number>();
    const actionLimit = Math.ceil((SOURCE_CAP * 2) / 3);
    for (let i = eligible.length - 1; i >= 0 && picked.size < actionLimit; i -= 1) {
      if (isNarrativeAction(eligible[i]!.ref.quote)) picked.add(i);
    }
    for (let i = eligible.length - 1; i >= 0 && picked.size < actionLimit; i -= 1) {
      if (isNonDialogue(eligible[i]!.ref.quote)) picked.add(i);
    }
    for (let i = eligible.length - 1; i >= 0 && picked.size < SOURCE_CAP; i -= 1) {
      picked.add(i);
    }
    return [...picked].sort((a, b) => a - b).map((i) => eligible[i]!);
  }
  // 兼取近期场面的起因和结果。中后段的物理动作与非对白叙述句优先留位，不被大量纯短对白或环境句挤走。
  // 此处只扩充候选池，最终仍以本轮视角、时点、公开范围和作者移除为准。
  if (eligible.length <= 24) return eligible;
  const headCap = 8;
  const tailCap = 16;
  const totalCap = headCap + SOURCE_CAP + tailCap;
  const picked = new Set<number>();
  for (let i = 0; i < headCap; i += 1) picked.add(i);
  const actionLimit = headCap + 20;
  for (let i = eligible.length - 1; i >= headCap && picked.size < actionLimit; i -= 1) {
    if (isNarrativeAction(eligible[i]!.ref.quote)) picked.add(i);
  }
  const recentFloor = Math.max(headCap, eligible.length - tailCap);
  for (let i = eligible.length - 1; i >= recentFloor && picked.size < totalCap; i -= 1) {
    picked.add(i);
  }
  for (let i = eligible.length - 1; i >= headCap && picked.size < totalCap; i -= 1) {
    if (isNonDialogue(eligible[i]!.ref.quote)) picked.add(i);
  }
  for (let i = eligible.length - 1; i >= headCap && picked.size < totalCap; i -= 1) {
    picked.add(i);
  }
  return [...picked].sort((a, b) => a - b).map((i) => eligible[i]!);
}

function selectActiveEntityIds(
  listing: BookWorkspaceListing,
  entitiesWithFacts: readonly BookEntityDocument[],
  scanText: string,
  recentHistoryTexts: readonly string[],
  explicitEntityIds: readonly string[],
): readonly string[] {
  if (listing.entities.length === 0) return [];
  const docById = new Map(entitiesWithFacts.map((doc) => [doc.id, doc]));
  const entries: LorebookCandidateEntry[] = listing.entities.map((entity) => {
    const doc = docById.get(entity.id);
    const factChars = doc ? doc.facts.reduce((sum, fact) => sum + fact.text.length, 0) : 0;
    const trigger = entity.lorebook;
    return {
      entityId: entity.id,
      name: entity.name,
      aliases: entity.aliases,
      ...(trigger === undefined ? {} : { trigger }),
      estimatedChars: Math.max(20, entity.name.length + factChars),
    };
  });
  return selectLorebookEntities({ entries, scanText, recentHistoryTexts, explicitEntityIds, maxBudgetChars: 12_000 });
}

function locateSealQuoteEvidence(chapter: BookChapterDocument, quoteText: string): QuoteEvidence | null {
  const needle = quoteText.trim();
  if (!needle) return null;
  let exactRange: TextRange | null = null;
  const containing: TextRange[] = [];
  for (const range of priorObservationRanges(chapter.body)) {
    const unit = chapter.body.slice(range.fromU16, range.toU16).trim();
    if (unit === needle) {
      if (exactRange !== null) return null;
      exactRange = range;
    } else if (unit.includes(needle)) {
      containing.push(range);
    }
  }
  const chosen = exactRange ?? (containing.length === 1 ? containing[0]! : null);
  return chosen === null ? null : observationEvidence(chapter, chosen);
}

async function relatedMentions(
  index: BookIndex,
  listing: BookWorkspaceListing,
  entitiesWithFacts: readonly BookEntityDocument[],
  document: BookChapterDocument,
  instruction: string,
  recentHistoryTexts: readonly string[],
) {
  const context = `${instruction}\n${stripPrivateNoteLines(document.body).slice(-3_000)}`;
  const activeIds = new Set(selectActiveEntityIds(listing, entitiesWithFacts, context, recentHistoryTexts, []));
  const relevant = listing.entities.filter((entity) => activeIds.has(entity.id)).slice(0, 4);
  const cutoff = { chapterId: document.id, fileHashHex: document.fileHashHex, offsetU16: document.body.length };
  const found = await Promise.all(relevant.map((entity) => entity.kind === "character"
    ? index.find({ kind: "lastMention", entityId: entity.id, cutoff })
    : index.find({ kind: "text", query: entity.name })));
  return found.flatMap((result) => result.hits.slice(0, 1).map(evidenceFromHit));
}

function plantEvidence(chapter: BookChapterDocument, point: BookPoint, offset: number): QuoteEvidence | null {
  for (const range of priorObservationRanges(chapter.body)) {
    if (!chapter.body.slice(range.fromU16, range.toU16).trim()) continue;
    // after 可以是句中锚点，但必须完整落在同一观察单元。章首章末只认紧邻边界的原句。
    const matches = "after" in point ? range.fromU16 <= offset - point.after.length && offset <= range.toU16 :
      point.edge === "start" ? !chapter.body.slice(0, range.fromU16).trim() : !chapter.body.slice(range.toU16).trim();
    if (matches) return observationEvidence(chapter, range);
  }
  return null;
}

const description: Record<NarrativeDiagnostic["code"], string> = {
  "target-unavailable": "目标位置无法确定。",
  "ambiguous-order": "卷章顺序有歧义，需先核对目录。",
  "unresolved-scene": "视角或故事时点的依据待复核。",
  "unresolved-point": "故事时点或揭示位置的原句待复核。",
  "invalid-range": "选区与原文不相符。",
  "selection-crosses-boundary": "选区跨视角或揭示位置，请选择其中一个范围。",
  "invalid-book-evidence": "设定的出站条件待复核。",
  "unresolved-source": "原句已经移动、改写或出现歧义，需重新圈选。",
  "stale-source": "原句的正式版本已变化。",
  "contradictory-slot": "同一设定存在有效值冲突。",
  "locked-material": "受限原文保留在本机。若指令直接引用它，请先修改指令或复核设定。",
  "outside-reader-range": "该材料超出本次读者位置。",
  "outside-world-range": "该材料在当前故事时点尚不可用。",
  "unverified-visibility": "缺少可见性依据的材料已留在本机。",
  "blind-review": "盲读只使用稿件和此处读者已知的内容。",
  "invalid-tool-turn": "查据回合的来源已变化，请重新发起。",
  "unavailable-tool-query": "查据词含受限内容，本次未发送。",
  budget: "本次参考超出档案的上下文额度，可缩小范围或移除参考。",
};

export interface GroundingInput {
  readonly edits: ReadonlyMap<string, string | null | undefined>;
  readonly privateNotes: readonly string[];
  readonly privateNoteClauses?: readonly string[];
  readonly relatedCandidateBodies?: readonly string[];
  readonly brief?: BriefRevision;
  readonly sample?: ReturnType<typeof sampleFor>;
  readonly keep?: string;
  readonly task: StudioTaskInput & { readonly lenses: NonNullable<StudioTaskInput["lenses"]> };
  readonly targetCandidate: StudioCandidate | null;
  readonly parents: readonly StudioCandidate[];
  readonly decisions: readonly StudioDecision[];
  readonly history: StudioMessage | null;
  readonly optionMessage: StudioMessage | null;
  readonly planning: readonly StudioMessage[];
  readonly premises: readonly AuthorPremise[];
  readonly priorPremises: readonly AuthorPremise[];
  readonly changedLine: boolean;
  readonly correction: boolean;
  readonly opinion: StudioOpinion | null;
  readonly system: string;
  readonly budget?: { readonly maxTokens: number };
  readonly turns?: readonly NarrativeToolTurn[];
  readonly finalRound?: boolean;
  readonly strict: boolean;
  readonly chapterSeals?: readonly ChapterSealBundle[];
  readonly blueprint?: StoryDirectorBlueprint | null;
}

export interface Grounded {
  readonly choices: SceneChoices;
  readonly premises: readonly AuthorPremise[];
  readonly compileResult: CompileResult;
  readonly preview: StudioPreview;
  readonly object: TaskObject | null;
  readonly objectBody: string | null;
  readonly chapters: ReadonlyMap<string, BookChapterDocument>;
  readonly visibleFactKeys: ReadonlySet<string>;
  readonly publicTerms: ReadonlySet<string>;
  readonly bookVersion: string;
}

export async function groundTask(repo: BookRepository, index: BookIndex, input: GroundingInput): Promise<Grounded> {
  const { task, targetCandidate, parents, decisions, history, optionMessage, planning, opinion, strict } = input;
  const listing = repo.list();
  const rawBook = snapshot(repo, listing);
  const version = bookVersion(listing, rawBook);
  const target = task.target;
  const sources: NarrativeSource[] = [];
  let choices: SceneChoices = [];
  const observations: SceneObservation[] = [];
  const observedKeys = new Set<string>();
  const evidence = new Map<string, QuoteEvidence>();
  const removed = new Set(task.omitted?.map((key) => key.replace(/\|[a-f0-9]{64}$/u, "")));
  const examined = new Set(task.reviewedMaterials);
  const notices = new Set<string>();
  const chapterById = new Map(rawBook.chapters.map((doc) => [doc.id, doc]));
  const chapterUnitsCache = new Map<string, ChapterObservationCache | null>();
  let position: NarrativeTarget = { kind: "discussion" };
  let previous: BookChapterDocument | null = null;
  let official: BookChapterDocument | null = null;
  let chapterReviewDiscussion = false;
  let object: TaskObject | null = null;
  let segments: ReturnType<typeof exactSpan>[] | undefined;

  function chapterEntry(chapterId: string): ChapterObservationCache | null {
    return lookupChapterCache(chapterById, chapterId, chapterUnitsCache);
  }

  function alignEvidence(source: QuoteEvidence): QuoteEvidence {
    return alignQuoteEvidence(chapterEntry(source.ref.chapter), source);
  }

  function sourceKey(source: QuoteEvidence): string {
    return canonicalObservationKey(chapterEntry(source.ref.chapter), source) ?? evidenceKey(source);
  }

  function isRemoved(source: QuoteEvidence): boolean {
    if (removed.has(evidenceKey(source))) return true;
    const entry = chapterEntry(source.ref.chapter);
    const matched = matchEvidenceObservation(entry, source);
    if (matched === null || entry === null) return false;
    const canonicalKey = evidenceKeyFor(source.ref.chapter, source.fileHashHex, matched.trimmed, matched.trimmedQuote);
    if (removed.has(canonicalKey)) return true;
    const unitQuote = entry.doc.body.slice(matched.unit.fromU16, matched.unit.toU16);
    const unitKey = evidenceKeyFor(source.ref.chapter, source.fileHashHex, matched.unit, unitQuote);
    return removed.has(unitKey);
  }

  // 确认只对该书稿版本、句位和接收场景有效。锁定事实、时点和引语边界仍由编译器逐句核对。
  function witnessKey(source: QuoteEvidence): string | null {
    if (blind || view.kind !== "ready" || previous?.id !== source.ref.chapter ||
        !isObservableAction(source.ref.quote, { names: [], limited: true })) return null;
    return createHash("sha256").update(JSON.stringify([
      sourceKey(source), position, view.pov, view.world, view.reading, task.instruction, observationRestricted,
    ])).digest("hex");
  }

  function addObservation(source: QuoteEvidence) {
    const key = evidenceKey(source);
    if (observedKeys.has(key)) return;
    observedKeys.add(key);
    const witness = task.witnessed?.length && !isRemoved(source) ? witnessKey(source) : null;
    if (witness && task.witnessed?.includes(witness)) observations.push({ evidence: source, audience: "public" });
    else observations.push({ evidence: source, audience: "inferred", restricted: observationRestricted });
  }

  function quote(source: QuoteEvidence, role: Exclude<NarrativeQuoteSource["role"], "tool-result">, required = false) {
    if (isRemoved(source)) return;
    const id = sourceKey(source);
    if (evidence.has(id)) {
      if (required) {
        const index = sources.findIndex((item) => item.id === id);
        sources[index] = { ...sources[index]!, required: true };
        if (!strict || examined.has(id)) addObservation(source);
      }
      return;
    }
    evidence.set(id, source);
    const priority = role === "context" ? 15 : role === "search" || role === "style-example" ? 5 : undefined;
    sources.push({ id, role, evidence: source, required, priority });
    // 作者点名的原句不可无声丢弃，但点名本身不能把他人的内心话变成公开观察。
    if (!strict || examined.has(id)) {
      addObservation(source);
    }
  }

  if (target?.kind === "append") {
    previous = checkAppend(target, listing, repo);
    position = { kind: "new", volumeId: target.volumeId, pov: task.scene?.pov ?? null, worldAsOf: task.scene?.worldAsOf ?? null };
  } else if (target?.kind === "chapter") {
    official = chapterDocument(repo, target.chapterId);
    if (official.checkoutToken !== target.checkoutToken || official.fileHashHex !== target.fileHashHex) {
      throw new StudioError("TARGET_CHANGED", "正式稿已变化，请回到原章核对再发起。");
    }
    if (target.span !== null && locateSpan(official.body, target.span, true) === null) {
      throw new StudioError("TARGET_CHANGED", "选区原文重复或已有改动，请重新圈选。");
    }
    if (task.intent === "revise" && targetCandidate === null && target.span) {
      checkLock(input.keep, official.body, target.span);
    }
    if (target.cursor !== undefined && target.cursor > official.body.length) throw new StudioError("TARGET_CHANGED", "光标已变化。");
    const offsetU16 = target.span?.from ?? target.cursor;
    // 整章回顾讨论（无选区、无光标、非起草/试写）阅读截止到本章末；整章起草、审稿与选区/光标保持原界限。
    chapterReviewDiscussion = target.span === null && target.cursor === undefined &&
      task.intent === "discuss" && !task.allowDraft && !task.audition;
    position = offsetU16 !== undefined ? { kind: "position", chapterId: target.chapterId, offsetU16 }
      : chapterReviewDiscussion ? { kind: "position", chapterId: target.chapterId, offsetU16: official.body.length }
      : { kind: "chapter", chapterId: target.chapterId };
    const previousIndex = listing.chapters.findIndex((entry) => entry.id === target.chapterId) - 1;
    const entry = listing.chapters[previousIndex];
    if (entry !== undefined) previous = chapterDocument(repo, entry.id);
  }

  const view = viewAt(rawBook, position);
  const blind = task.intent === "review" && task.reviewMode !== "continuity";
  // 只在本机显示此时已经埋下、尚未回收的伏笔。备注本身不进入取材清单和运行记录。
  const pending = view.kind === "ready" && (task.continuation || !blind && target !== null) ? listing.book.foreshadows.flatMap((thread) => {
    const start = resolvePoint(rawBook, thread.plantedAt);
    if (!start || comparePositions(start, view.reading) > 0 || comparePositions(start, view.world) > 0) return [];
    if (thread.resolvedAt) {
      const end = resolvePoint(rawBook, thread.resolvedAt);
      if (!end || comparePositions(end, view.reading) <= 0 && comparePositions(end, view.world) <= 0) return [];
    }
    const chapter = chapterById.get(thread.plantedAt.chapter);
    const plant = chapter && !blind ? plantEvidence(chapter, thread.plantedAt, start.offsetU16) : null;
    return [{ thread, plant, start }];
  }) : [];
  const openThreads = task.continuation ? pending.map(({ thread }) => thread.note) : [];
  const limited = view.kind === "ready" && view.pov !== null && view.pov.mode !== "omniscient";
  const restricted = limited || task.restricted === true;
  // 无卡缺省下作者以自然语言要求切换人称或视角时，自动取材按受限路径复核，避免沿用无卡放宽。
  const observationRestricted = restricted || (view.kind === "ready" && view.pov === null && shiftsToLimitedPov(task.instruction));
  const withheld = withheldPlans(planning, decisions.map(({ option }) => option), task.intent !== "discuss", restricted);
  const premises: AuthorPremise[] = [];
  for (const source of input.premises) {
    const id = `author:${source.messageId}`;
    if (removed.has(id)) continue;
    let text = source.text;
    if (restricted) {
      const projection = projectPremise(text, withheld);
      text = projection.visible;
      withheld.push(...projection.withheld);
      if (projection.withheld.length > 0) notices.add("部分前提暂无法确认可见范围，已留在本机。可在方向栏更正。");
    }
    if (text.trim() === "") continue;
    premises.push({ ...source, text });
    if (!blind) sources.push({ id, role: "premise", required: true, text });
  }
  const effective = input.premises.filter((p) => !removed.has(`author:${p.messageId}`));
  const discussing = task.intent === "discuss" && !task.audition && !input.correction;
  const activeScenes = discussing ? undefined : new Set(decisions.flatMap(({ option }) => option.scenes));
  const stale = sceneFilter(planning, premises, notices, activeScenes, effective);
  const withdrawn = withdrawnParts([...input.priorPremises, ...(input.brief?.premises ?? [])], effective);
  const excluded = [...withdrawn, ...withheld];
  const current = (text: string) => {
    for (const scene of stale) if (text.includes(scene)) return false;
    if (!excluded.some((part) => text.includes(part))) return true;
    notices.add("关联旧前提或幕后信息的安排已留在本机，请核对本次参考。");
    return false;
  };
  // 构建伏笔私有锁：对落在有序公开章节可见范围内的 plantedAt.after 文本不施加整串/分句自锁，只锁超出该可见原句的幕后分句。
  const foreshadowBaseNotes = new Set<string>();
  const foreshadowClauses = new Set<string>();
  const probeBook = { ...rawBook, privateNotes: [] as readonly string[] };
  for (const entry of listing.diagnostics) {
    if (entry.code === "INVALID_FORESHADOW" && "protectedNote" in entry && typeof entry.protectedNote === "string") {
      foreshadowBaseNotes.add(entry.protectedNote);
      for (const clause of extractNoteClauses(entry.protectedNote, 4)) foreshadowClauses.add(clause);
    }
  }
  for (const thread of listing.book.foreshadows) {
    let visibleAfterNorm: string | null = null;
    if ("after" in thread.plantedAt && view.kind === "ready") {
      const start = resolvePoint(rawBook, thread.plantedAt);
      const chapter = chapterById.get(thread.plantedAt.chapter);
      if (start && chapter && !chapter.hasOrderConflict &&
          comparePositions(start, view.reading) <= 0 && comparePositions(start, view.world) <= 0) {
        const plant = plantEvidence(chapter, thread.plantedAt, start.offsetU16);
        if (plant !== null) {
          const visible = compile({
            snapshot: probeBook, target: position, intent: "draft", system: "", instruction: "",
            sources: [{ id: thread.id, role: "state-evidence", evidence: plant }],
            observations: [{ evidence: plant, audience: "inferred", restricted: observationRestricted }],
          }).manifest.some((item) => item.id === thread.id && item.state === "included");
          if (visible) {
            const norm = normalizedClue(thread.plantedAt.after);
            if (norm.length > 0) visibleAfterNorm = norm;
          }
        }
      }
    }
    const noteNorm = normalizedClue(thread.note);
    if (visibleAfterNorm !== null && noteNorm.length > 0) {
      if (visibleAfterNorm.includes(noteNorm)) {
        // 整条备注与可见埋设原句重合：不加整串/分句锁，避免自锁。
        continue;
      }
      const rawParts = thread.note.split(SECRET_CLAUSE_SPLIT).map((part) => part.trim()).filter(Boolean);
      const overlapsPart = rawParts.some((part) => {
        const partNorm = normalizedClue(part);
        return partNorm.length > 0 && visibleAfterNorm!.includes(partNorm);
      });
      if (overlapsPart) {
        for (const part of rawParts) {
          const partNorm = normalizedClue(part);
          if (partNorm.length >= 2 && !visibleAfterNorm.includes(partNorm)) {
            foreshadowBaseNotes.add(part);
            if (partNorm.length >= 4) foreshadowClauses.add(part);
          }
        }
        continue;
      }
      if (noteNorm.includes(visibleAfterNorm) && "after" in thread.plantedAt) {
        const remainder = thread.note.replace(thread.plantedAt.after, "").trim();
        if (normalizedClue(remainder).length >= 2) {
          foreshadowBaseNotes.add(remainder);
          for (const clause of extractNoteClauses(remainder, 4)) foreshadowClauses.add(clause);
        }
        continue;
      }
    }
    foreshadowBaseNotes.add(thread.note);
    for (const clause of extractNoteClauses(thread.note, 4)) foreshadowClauses.add(clause);
  }
  const basePrivateNotes = [...foreshadowBaseNotes, ...input.privateNotes, ...excluded, ...stale];
  const candidateBodies = new Set(input.relatedCandidateBodies);
  if (targetCandidate !== null) candidateBodies.add(targetCandidate.text);
  for (const parent of parents) candidateBodies.add(parent.text);
  // 完整备注始终保留。每轮只对衍生分句和候选批注重新核对公开依据。
  const rawNoteClauses = [...new Set([...foreshadowClauses, ...(input.privateNoteClauses ?? [])])];
  const rawCandidateNoteTerms = [...privateNoteRanges.literals(new Set<string>(), candidateBodies)];
  // 公开依据只会减少，每轮未稳定时至少新增一条保护条款。
  const maxSteps = rawNoteClauses.length + rawCandidateNoteTerms.length + 2;
  const normalizePublicKey = (value: string) => value.normalize("NFC").toLowerCase().replace(/[\p{White_Space}\p{P}\p{Cf}]+/gu, "");
  let converged = false;
  let effectiveNotes = basePrivateNotes;
  let finalView = viewAt({ ...rawBook, privateNotes: effectiveNotes }, position);
  for (let step = 0; step < maxSteps; step += 1) {
    const knownPublic = finalView.kind === "ready" ? finalView.publicTerms : new Set<string>();
    const activeClauses = rawNoteClauses.length === 0 || knownPublic.size === 0
      ? rawNoteClauses : rawNoteClauses.filter((clause) => !knownPublic.has(normalizePublicKey(clause)));
    const candidateNotes = rawCandidateNoteTerms.length === 0 || knownPublic.size === 0
      ? rawCandidateNoteTerms : privateNoteRanges.literals(knownPublic, candidateBodies);
    const merged = [...basePrivateNotes, ...activeClauses, ...candidateNotes];
    const same = merged.length === effectiveNotes.length && merged.every((value, i) => value === effectiveNotes[i]);
    if (same) {
      converged = true;
      break;
    }
    effectiveNotes = merged;
    finalView = viewAt({ ...rawBook, privateNotes: effectiveNotes }, position);
  }
  if (!converged) throw new StudioError("NEEDS_REVIEW", "保密范围在收敛核对时未稳定，请精简私密备注后重试。");
  const book = { ...rawBook, privateNotes: effectiveNotes };
  const publicTerms = finalView.kind === "ready" ? finalView.publicTerms : new Set<string>();
  // 单独在本机核验可选的铺垫，不让未选伏笔成为正式请求的知情证据。
  // 仅有 edge（无 after 句）且备注含私密分句的伏笔不可作为公开铺垫。
  const plants = pending.flatMap(({ thread, plant }): NarrativeQuoteSource[] => {
    if (!plant) return [];
    if (!("after" in thread.plantedAt) && (extractNoteClauses(thread.note, 4).length > 0 || !visibleCondition(thread.note))) {
      return [];
    }
    return [{ id: thread.id, role: "state-evidence", evidence: plant }];
  });
  const publicPlants = new Set(plants.length ? compile({
    snapshot: book, target: position, intent: "draft", system: "", instruction: "", sources: plants,
    observations: plants.map(({ evidence }) => ({ evidence, audience: "inferred", restricted: observationRestricted })),
  }).manifest.filter((item) => item.role === "state-evidence" && item.state === "included").map((item) => item.id) : []);
  const openThreadItems: OpenThreadItem[] = pending.map(({ thread }) => ({
    id: thread.id, note: thread.note, hasPublicPlant: publicPlants.has(thread.id),
  }));
  const revisedPremises = input.changedLine || withdrawn.length > 0 || [...removed].some((key) => key.startsWith("author:"));
  const expanded = Boolean(task.continuation || task.reviewMode === "continuity");
  // append 且 worldAsOf 指向早于物理上一章的闪回章节时，改用该 worldAsOf 对应章节并截断到其锚点取材，避免拉取物理上一章撞 outside-world-range。
  // 同时单独维护 sealCutoffIndex，避免覆盖 collectPriorStateEvidence / stateTailStart 所需的物理 targetIndex。
  let tailChapter: BookChapterDocument | null = previous;
  let tailCutoff: number | undefined;
  let sealCutoffIndex: number | undefined;
  const activeWorldAsOf =
    target?.kind === "append" ? task.scene?.worldAsOf ?? null :
    target?.kind === "chapter" ? official?.worldAsOf ?? null :
    null;
  if (previous !== null && activeWorldAsOf !== null) {
    const worldPoint = resolvePoint(rawBook, activeWorldAsOf);
    if (worldPoint !== null && worldPoint.chapterId !== null) {
      const prevIndex = rawBook.chapters.findIndex((chapter) => chapter.id === previous.id);
      const worldIndex = rawBook.chapters.findIndex((chapter) => chapter.id === worldPoint.chapterId);
      const worldChapter = chapterById.get(worldPoint.chapterId);
      if (
        worldChapter &&
        !worldChapter.hasOrderConflict &&
        worldIndex >= 0 &&
        (worldIndex < prevIndex || (worldIndex === prevIndex && worldPoint.offsetU16 < worldChapter.body.length))
      ) {
        if (target?.kind === "append") {
          tailChapter = worldChapter;
          tailCutoff = worldPoint.offsetU16;
        }
        // 时点落在闪回章开头或中途时，不得引入该章末尾的完整封章摘要，避免章末剧透。
        sealCutoffIndex = worldPoint.offsetU16 >= worldChapter.body.length ? worldIndex + 1 : worldIndex;
      }
    }
  }
  const rawTail = tailChapter && !blind
    ? tailSentences(tailCutoff === undefined ? tailChapter : { ...tailChapter, body: tailChapter.body.slice(0, tailCutoff) }, expanded)
    : [];
  const tail = tailChapter && tailCutoff !== undefined
    ? rawTail.filter((item) => resolveBookQuote(tailChapter!.body, item.ref)?.fromU16 === item.range.fromU16)
    : rawTail;
  // 章尾兼作原声或铺垫时，去重后仍能用作接续起点。
  const tailKeys = new Set(tail.map(sourceKey));
  if (task.pickup !== undefined) {
    let selected = tail.find((item) => sourceKey(item) === task.pickup || evidenceKey(item) === task.pickup);
    if (selected === undefined && tailCutoff !== undefined && !removed.has(task.pickup)) {
      const fullCandidates = [
        ...(tailChapter !== null ? tailSentences(tailChapter, expanded) : []),
        ...(previous !== null && previous.id !== tailChapter?.id ? tailSentences(previous, expanded) : []),
      ];
      selected = fullCandidates.find((item) => sourceKey(item) === task.pickup || evidenceKey(item) === task.pickup);
    }
    if (!selected || removed.has(task.pickup) || isRemoved(selected)) throw new StudioError("TARGET_CHANGED", "接续原句已变化或移除，请重新选择起点。");
    quote(selected, "context", true);
  }
  for (const requested of task.sources ?? []) {
    const source = resolveQuote(book, requested);
    if (source === null || source.fileHashHex !== requested.fileHashHex) {
      throw new StudioError("TARGET_CHANGED", "显式选定的原文已有变更或重复，请重新定位。");
    }
    quote(source, "search", true);
  }

  const recentSealHistoryTexts: string[] = [];
  const lorebookOmit = new Set<string>();
  if (!blind) {
    for (const { id, evidence } of plants) {
      if (task.weaveForeshadowIds?.includes(id) && publicPlants.has(id)) quote(evidence, "state-evidence", true);
    }
    if (task.craftMode === "plot_reversal" || task.craftMode === "proactive_next") {
      const recentPublicPlants = pending
        .filter((item): item is typeof item & { readonly plant: QuoteEvidence } =>
          item.plant !== null && publicPlants.has(item.thread.id))
        .sort((a, b) => comparePositions(b.start, a.start))
        .slice(0, 4);
      for (const { plant } of recentPublicPlants) {
        quote(plant, "state-evidence", false);
      }
    }
    if (previous !== null) {
      const anchorChapter = tailChapter ?? previous;
      const targetIndex = rawBook.chapters.findIndex((chapter) => chapter.id === previous.id) + 1;
      const maxSealIndex = Math.min(targetIndex, sealCutoffIndex ?? targetIndex);
      const currentBody = targetCandidate?.text ?? official?.body ?? "";
      const end = target?.kind === "chapter" && !targetCandidate ? target.cursor ?? target.span?.to : undefined;
      const anchorContextBody = tailCutoff === undefined ? anchorChapter.body : anchorChapter.body.slice(0, tailCutoff);
      const sceneContext = [stripPrivateNoteLines(anchorContextBody).slice(-3000), stripPrivateNoteLines(currentBody.slice(0, end)).slice(-3000)].join("\n");
      const povEntity = view.kind === "ready" ? view.pov?.entity : undefined;
      const currentPov = view.kind === "ready" ? view.pov : null;
      const isPovCompatible = (chapter: BookChapterDocument): boolean => {
        if (!restricted && (currentPov === null || currentPov.mode === "omniscient")) return true;
        if (chapter.povChanges.length > 0) return false;
        if (chapter.pov === null) return !restricted;
        if (chapter.pov.mode === "omniscient") return true;
        return currentPov !== null && currentPov.mode !== "omniscient" && currentPov.entity === chapter.pov.entity;
      };

      // 优先从新鲜且版本匹配的先前封章记忆注入滚动摘要、时间线账本、声纹与已核验状态；无封章时无缝降级至本地确定性时间线与正则兜底。
      const sealByChapterId = new Map((input.chapterSeals ?? []).map((seal) => [seal.chapterId, seal]));
      const eligibleSealed: { readonly chapter: BookChapterDocument; readonly seal: ChapterSealBundle }[] = [];
      for (let i = 0; i < maxSealIndex; i += 1) {
        const chapter = rawBook.chapters[i]!;
        if (chapter.hasOrderConflict) continue;
        const seal = sealByChapterId.get(chapter.id);
        if (seal && seal.fileHashHex === chapter.fileHashHex) {
          eligibleSealed.push({ chapter, seal });
        }
      }
      const isPrivateSealText = privateFragmentCheck(book.privateNotes, publicTerms);
      const sealedTimelineChapters = new Set<string>();
      const recentSealed = eligibleSealed.slice(-6);
      const earlierSealed = eligibleSealed.slice(0, -6);
      // 更早历史章（超过近 6 章）保留经原文核验的时间线账本，避免长篇连载早期纪年与时间锚点丢失。
      if (earlierSealed.length > 0 && !removed.has("seal-timeline-ledger")) {
        const ledgerLines: string[] = [];
        for (const { chapter, seal } of earlierSealed) {
          if (!isPovCompatible(chapter)) continue;
          const verifiedEvents = (seal.timelineEvents ?? []).filter((ev) =>
            ev.quoteVerified && locateSealQuoteEvidence(chapter, ev.quote) !== null,
          );
          if (verifiedEvents.length > 0) sealedTimelineChapters.add(chapter.id);
          const spanPart = seal.storyTimeSpan?.trim() ? `[${seal.storyTimeSpan.trim()}] ` : "";
          const eventParts = verifiedEvents.slice(0, 3).map((ev) => `${ev.when}：${ev.event}`);
          if (!spanPart && eventParts.length === 0) continue;
          const line = `《${seal.chapterTitle}》${spanPart}${eventParts.join("；") || seal.oneLiner}`.trim();
          if (!isPrivateSealText(line) && current(line)) ledgerLines.push(line);
        }
        if (ledgerLines.length > 0) {
          const ledgerText = ledgerLines.slice(-24).join("\n");
          recentSealHistoryTexts.push(ledgerText);
          sources.push({ id: "seal-timeline-ledger", role: "history", priority: 33, required: false, text: ledgerText });
        }
      }
      for (const { chapter, seal } of recentSealed) {
        if (!isPovCompatible(chapter)) continue;
        const summaryLines = [`《${seal.chapterTitle}》摘要：${seal.oneLiner}`];
        if (seal.storyTimeSpan?.trim()) summaryLines.push(`时间跨度：${seal.storyTimeSpan.trim()}`);
        if (seal.chapterEndState?.trim()) summaryLines.push(`章末定格：${seal.chapterEndState.trim()}`);
        if (seal.sceneBeats.trim()) summaryLines.push(`节拍：${seal.sceneBeats}`);
        const verifiedEvents = (seal.timelineEvents ?? []).filter((ev) =>
          ev.quoteVerified && locateSealQuoteEvidence(chapter, ev.quote) !== null,
        );
        if (verifiedEvents.length > 0) {
          sealedTimelineChapters.add(chapter.id);
          const safeTimeline = verifiedEvents
            .map((ev) => `${ev.when}：${ev.event}`)
            .filter((line) => !isPrivateSealText(line) && current(line));
          if (safeTimeline.length > 0) summaryLines.push(`关键时间线：${safeTimeline.join("；")}`);
        }
        if (seal.activeCharacters.length) summaryLines.push(`出场人物：${seal.activeCharacters.join("、")}`);
        const summaryText = summaryLines.join("\n");
        recentSealHistoryTexts.push(summaryText);
        const summaryId = `seal-summary:${seal.chapterId}`;
        if (!removed.has(summaryId)) {
          sources.push({ id: summaryId, role: "history", priority: 34, required: false, text: summaryText });
        }
      }

      const activeLorebookIds = new Set(selectActiveEntityIds(
        listing,
        rawBook.entities,
        `${task.instruction}\n${sceneContext}`,
        recentSealHistoryTexts,
        povEntity ? [povEntity] : [],
      ));
      // 仅对显式配置了 lorebook 触发条件的实体应用按需裁剪；W/R/POV 与保密过滤仍 100% 由 compile() 执行。
      for (const entity of listing.entities) {
        if (entity.lorebook !== undefined && !activeLorebookIds.has(entity.id)) {
          const doc = rawBook.entities.find((item) => item.id === entity.id);
          if (doc) for (const fact of doc.facts) lorebookOmit.add(`fact:${entity.id}:${fact.id}`);
        }
      }

      const coveredSpeakers = new Set<string>();
      const speakerQuoteCount = new Map<string, number>();
      const activeCharacterTerms = new Set<string>();
      for (const entity of listing.entities) {
        if (entity.kind !== "character") continue;
        const terms = [entity.name, ...entity.aliases].filter(Boolean);
        const isRelevant = entity.id === povEntity || activeLorebookIds.has(entity.id) ||
          terms.some((term) => task.instruction.includes(term) || sceneContext.includes(term));
        if (isRelevant) for (const term of terms) activeCharacterTerms.add(term);
      }
      for (let i = eligibleSealed.length - 1; i >= 0 && speakerQuoteCount.size < 2; i -= 1) {
        const { chapter, seal } = eligibleSealed[i]!;
        for (const [vpIdx, vp] of seal.voiceprints.entries()) {
          const speaker = vp.speaker.trim();
          if (!speaker) continue;
          const isRelevant = activeCharacterTerms.has(speaker) || task.instruction.includes(speaker) || sceneContext.includes(speaker);
          if (!isRelevant) continue;
          const used = speakerQuoteCount.get(speaker) ?? 0;
          if (used >= 2) continue;
          if (used === 0 && speakerQuoteCount.size >= 2) continue;
          const ev = locateSealQuoteEvidence(chapter, vp.quote);
          if (ev !== null) {
            quote(ev, "voice-example");
            speakerQuoteCount.set(speaker, used + 1);
            coveredSpeakers.add(speaker);
            const matchedEntity = listing.entities.find((entity) =>
              entity.kind === "character" && (entity.name === speaker || entity.aliases.includes(speaker)));
            if (matchedEntity) coveredSpeakers.add(matchedEntity.id);
            if (isPovCompatible(chapter) && vp.styleNote.trim()) {
              const voiceId = `seal-voice:${seal.chapterId}:${vpIdx}`;
              if (!removed.has(voiceId)) {
                sources.push({ id: voiceId, role: "style", priority: 22, required: false, text: `${speaker}声纹特征：${vp.styleNote}` });
              }
            }
          }
        }
      }

      const sealedStateChapters = new Set<string>();
      let sealedStateCount = 0;
      for (const { chapter, seal } of eligibleSealed) {
        if (sealedStateCount >= 6) break;
        for (const proposal of seal.factProposals) {
          if (sealedStateCount >= 6) break;
          if (!proposal.quoteVerified) continue;
          const ev = locateSealQuoteEvidence(chapter, proposal.quote);
          if (ev === null) continue;
          quote(ev, "state-evidence");
          sealedStateChapters.add(chapter.id);
          sealedStateCount += 1;
        }
      }
      // 将近章封章中已原文核验的时间线原句（优先上一章）直接挂入 state-evidence，交由 compile() 复核视角与保密边界。
      let sealedTimelineQuotes = 0;
      for (let i = recentSealed.length - 1; i >= 0 && sealedTimelineQuotes < 4; i -= 1) {
        const { chapter, seal } = recentSealed[i]!;
        for (const evItem of seal.timelineEvents ?? []) {
          if (sealedTimelineQuotes >= 4) break;
          if (!evItem.quoteVerified) continue;
          const ev = locateSealQuoteEvidence(chapter, evItem.quote);
          if (ev === null) continue;
          quote(ev, "state-evidence");
          sealedTimelineQuotes += 1;
        }
      }

      const scene = {
        chapters: rawBook.chapters, targetIndex, entities: listing.entities, instruction: task.instruction,
        povEntity,
        context: sceneContext,
        ...(coveredSpeakers.size > 0 ? { coveredSpeakers } : {}),
        ...(sealedStateChapters.size > 0 ? { skipChapterIds: sealedStateChapters } : {}),
      };
      for (const source of collectCharacterVoiceAnchors(scene)) quote(source, "voice-example");
      const stateTailStart = tail[0]?.range.fromU16 ?? tailCutoff ?? anchorChapter.body.length;
      for (const source of collectPriorStateEvidence({ ...scene, tailStart: stateTailStart })) {
        quote(source, "state-evidence");
      }
      // 单章普通取材共用十二条额度，先去重，再给最近的现场原句留位。
      const cap = rawBook.chapters.length === 1 && !expanded ? SOURCE_CAP : Infinity;
      // 续写、连续性审稿或多章书自动运行本地确定性时间线提取（前章钟表离场链 + 跨章纪年锚点），不挤占单章非续写 12 条上限。
      if (expanded || rawBook.chapters.length > 1) {
        for (const source of collectTimelineEvidence({
          ...scene,
          tailStart: stateTailStart,
          skipChapterIds: sealedTimelineChapters.size > 0 ? sealedTimelineChapters : undefined,
        })) {
          if (evidence.size >= cap) break;
          quote(source, "state-evidence");
        }
      }
      const remaining = tail.filter((source) => !evidence.has(sourceKey(source)));
      const skip = Math.max(0, remaining.length + evidence.size - cap);
      for (const source of remaining.slice(skip)) quote(source, "context");
      for (const raw of await relatedMentions(index, listing, rawBook.entities, previous, task.instruction, recentSealHistoryTexts)) {
        if (evidence.size >= cap) break;
        if (!isRemoved(raw)) quote(alignEvidence(raw), "search");
      }
    } else if (listing.entities.some((entity) => entity.lorebook !== undefined)) {
      const povEntity = view.kind === "ready" ? view.pov?.entity : undefined;
      const currentBody = targetCandidate?.text ?? official?.body ?? "";
      const activeLorebookIds = new Set(selectActiveEntityIds(
        listing,
        rawBook.entities,
        `${task.instruction}\n${stripPrivateNoteLines(currentBody).slice(-3000)}`,
        [],
        povEntity ? [povEntity] : [],
      ));
      for (const entity of listing.entities) {
        if (entity.lorebook !== undefined && !activeLorebookIds.has(entity.id)) {
          const doc = rawBook.entities.find((item) => item.id === entity.id);
          if (doc) for (const fact of doc.facts) lorebookOmit.add(`fact:${entity.id}:${fact.id}`);
        }
      }
    }
    if (official !== null && target?.kind === "chapter" && target.cursor !== undefined) {
      const prefixDoc = { ...official, body: official.body.slice(0, target.cursor) };
      const cursorTail = tailSentences(prefixDoc)
        .filter((item) => resolveBookQuote(official.body, item.ref)?.fromU16 === item.range.fromU16);
      const officialIndex = rawBook.chapters.findIndex((item) => item.id === official.id);
      if (officialIndex >= 0) {
        const povEntity = view.kind === "ready" ? view.pov?.entity : undefined;
        const cursorScene = {
          chapters: [...rawBook.chapters.slice(0, officialIndex), prefixDoc],
          targetIndex: officialIndex + 1,
          entities: listing.entities,
          instruction: task.instruction,
          povEntity,
          context: cursorTail.map((item) => item.ref.quote).join("\n"),
          tailStart: target.cursor,
        };
        for (const source of collectPriorStateEvidence(cursorScene)) {
          const aligned = alignEvidence(source);
          if (aligned.ref.chapter !== official.id || resolveBookQuote(official.body, aligned.ref)?.fromU16 === aligned.range.fromU16) {
            quote(aligned, "state-evidence");
          }
        }
        for (const source of collectTimelineEvidence(cursorScene)) {
          const aligned = alignEvidence(source);
          if (aligned.ref.chapter !== official.id || resolveBookQuote(official.body, aligned.ref)?.fromU16 === aligned.range.fromU16) {
            quote(aligned, "state-evidence");
          }
        }
      }
      for (const source of cursorTail) quote(source, "context");
    } else if (official !== null && chapterReviewDiscussion) {
      for (const source of headSentences(official, 4)) quote(source, "context");
      const officialIndex = rawBook.chapters.findIndex((item) => item.id === official.id);
      if (officialIndex >= 0) {
        const povEntity = view.kind === "ready" ? view.pov?.entity : undefined;
        const reviewScene = {
          chapters: rawBook.chapters,
          targetIndex: officialIndex + 1,
          entities: listing.entities,
          instruction: task.instruction,
          povEntity,
          context: stripPrivateNoteLines(official.body).slice(-3000),
          tailStart: official.body.length,
        };
        if (task.craftMode === "plot_reversal" || task.craftMode === "proactive_next") {
          for (const source of collectPriorStateEvidence(reviewScene)) {
            quote(alignEvidence(source), "state-evidence");
          }
        }
        for (const source of collectTimelineEvidence({
          ...reviewScene,
          context: official.body.slice(0, 1500),
        })) {
          quote(alignEvidence(source), "state-evidence");
        }
      }
      for (const source of tailSentences(official, true)) quote(source, "context");
      for (const raw of await relatedMentions(index, listing, rawBook.entities, official, task.instruction, recentSealHistoryTexts)) {
        if (!isRemoved(raw)) quote(alignEvidence(raw), "search");
      }
    }
  }

  if (!blind) {
    const { brief, sample, keep } = input;
    if (brief) {
      // 作者亲自填写的每一项都是独立要求。只移除冲突项，样段则需复核完整的试写条件。
      const fields = [["本章变化", brief.change], ["选择与代价", brief.cost], ["读者可见", brief.visible], ["写法偏好", brief.preference]] as const;
      for (const [label, text] of fields) {
        if (!text.trim()) continue;
        if (!current(text) || !visibleCondition(text)) {
          notices.add(`${label}需核对，未带入。请在本章约定中重新确认。`);
          continue;
        }
        sources.push({ id: `brief:${brief.version}:${label}`, role: "decision", required: true, text: `${label}（本章计划）：${text}` });
      }
      if (sample && !task.audition && task.intent === "draft") {
        const origin = sample.trial.task;
        const reason = JSON.stringify(origin.scene?.pov) !== JSON.stringify(task.scene?.pov) ||
          changedNarrator(origin, sample.premises, task.instruction) ||
          restricted && !origin.restricted && !limited ? "本次视角或保密范围与试写时不同" :
          JSON.stringify(origin.scene?.worldAsOf) !== JSON.stringify(task.scene?.worldAsOf) ? "故事时点已改变" :
          changedSources(sample.premises, premises).length ? "试写所用的前提已改变或本次不可见" :
          !current(sample.selected.text) || !visibleCondition(sample.selected.text) ? "样段含有本次不能带入的内容" : null;
        if (reason) {
          throw new StudioError("STALE_SAMPLE", reason + "，未发送。可只撤下样段，保留偏好与必留句，或按新条件重新试写。");
        }
        sources.push({ id: `sample:${sample.messageId}`, role: "style", required: true,
          text: `所选样段（只借写法，不据此设定事实）：\n${sample.selected.text}` });
      }
    }
    if (keep && task.intent === "draft") {
      sources.push({ id: "keep", role: "decision", required: true, text: `必留原句（逐字）：${keep}` });
    }
    if (input.blueprint != null && !restricted && (task.intent === "draft" || task.intent === "discuss") && !removed.has("director-blueprint")) {
      const bp = input.blueprint;
      const chapterIndex = target?.kind === "chapter" ? listing.chapters.findIndex((c) => c.id === target.chapterId) : -1;
      const matchedPlan = target?.kind === "chapter"
        ? (bp.plannedChapters.find((c) => c.chapterId === target.chapterId)
          ?? (chapterIndex >= 0 ? bp.plannedChapters.find((c) => c.order === chapterIndex + 1) : undefined))
        : target?.kind === "append"
          ? bp.plannedChapters.find((c) => c.order === listing.chapters.length + 1)
          : (bp.plannedChapters.find((c) => c.status === "planned") ?? bp.plannedChapters[0]);
      const anchorLines: string[] = [
        `【本书网文总导演章纲锚点】`,
        `书名：《${bp.suggestedTitle}》｜核心卖点：${bp.coreSellingPoint}${bp.goldenFinger ? `｜金手指/杠杆：${bp.goldenFinger}` : ""}`,
      ];
      if (matchedPlan !== undefined) {
        anchorLines.push(`当前章规划：第${matchedPlan.order}章《${matchedPlan.title}》（${matchedPlan.phaseLabel}）`);
        anchorLines.push(`核心爽点：${matchedPlan.corePayoff}｜章末钩子：${matchedPlan.endingHook}`);
        const beatsBrief = matchedPlan.beats.map((b) => `${b.phase}·${b.title}（${b.actionSummary}）`).join(" → ");
        if (beatsBrief) anchorLines.push(`四幕节拍：${beatsBrief}`);
      }
      const anchorText = anchorLines.join("\n");
      const isPrivateAnchor = privateFragmentCheck(book.privateNotes, publicTerms);
      if (!isPrivateAnchor(anchorText) && current(anchorText)) {
        sources.push({ id: "director-blueprint", role: "history", priority: 18, required: false, text: anchorText });
      }
    }
  }

  if (task.lenses.length > 0 && !blind) {
    if (task.lenses.includes("science") && !removed.has("signal-minimum")) {
      const limit = signalLimit(task.instruction);
      if (limit !== null) sources.push({ id: "signal-minimum", role: "premise", text: limit, required: true });
    }
    const seen = new Set<string>();
    for (const message of planning) {
      if (revisedPremises || message.expertise === undefined || !task.lenses.includes("science")) continue;
      for (const [index, text] of message.expertise.rules.entries()) {
        const id = `rule:${message.id}:${index}`;
        if (seen.has(text) || (restricted && !visibleCondition(text))) continue;
        seen.add(text);
        if (!removed.has(id)) sources.push({ id, role: "premise", required: true, text });
      }
    }
  }
  if (!blind && !(task.intent === "discuss" && task.allowDraft) && !input.correction) {
    for (const decision of decisions) {
      const id = `decision:${decision.ref.id}:${decision.ref.version}`;
      const option = decision.option;
      const affected = option.scenes.some((scene) => stale.has(scene));
      if (affected && !option.clue && !option.plot && !option.scenes.some(current)) {
        notices.add("这条走向的场景均待核对。可以只按其他要求写，或在方向里调整场景。");
        continue;
      }
      const usable = (text: string) => !(affected && (text === option.title || text === option.consequence)) && current(text);
      sources.push({ id, role: "decision", required: true, text: directionBrief(option, restricted, usable) });
    }
  }
  if (task.intent !== "review") {
    if (discussing) {
      // 不让一条未选场景中的受限引文挡住其余走向。作者指令和最终拼接的摘录仍逐轮严格复核。
      const isPrivate = privateFragmentCheck(book.privateNotes, publicTerms);
      const available = (part: string) => {
        if (!current(part)) return false;
        if (!isPrivate(part)) return true;
        notices.add("讨论中与受限内容重合的片段已留在本机，走向编号保持不变。");
        return false;
      };
      for (const message of new Set([history, optionMessage])) {
        if (message === null || message.samples) continue;
        const excerpt = discussionExcerpt(message, restricted || revisedPremises, available);
        if (excerpt.text === "") continue;
        if (task.allowDraft && message === optionMessage) choices = excerpt.choices;
        sources.push({ id: `message:${message.id}`, role: "history", required: true, text: excerpt.text });
      }
    }
    if (opinion !== null) sources.push({ id: `opinion:${opinion.id}`, role: "review", required: true, text: opinion.text });
  }
  const styleId = blind ? undefined : resolveEffectiveStyleId(listing, task, official, previous);
  const exampleKeys = new Set<string>();
  if (styleId !== undefined) {
    const style = listing.styles.profiles.find((entry) => entry.id === styleId);
    if (style === undefined) notices.add("所选文风档案不可用，可用当前参考继续。");
    else {
      const id = `style:${style.id}`;
      if (!removed.has(id)) sources.push({ id, role: "style", priority: 20,
        text: [...style.directives, ...style.bannedTerms.map((word) => `避免措辞：${word}`)].join("\n") });
      for (const ref of style.examples) {
        const source = resolveQuote(book, ref);
        if (source === null) notices.add("一处文风样章原句待复核。");
        else {
          quote(source, "style-example");
          exampleKeys.add(sourceKey(source));
        }
      }
    }
  }

  const candidateObject = (candidate: StudioCandidate, part = task.span): TaskObject => {
    const range = part === undefined ? { from: 0, to: candidate.text.length } : locateSpan(candidate.text, part, true);
    if (range === null) throw new StudioError("TARGET_CHANGED", "请在对应稿版重新圈选原文。");
    const base = candidate.target;
    const origin = base.kind === "chapter" && base.span === null && base.cursor === undefined && official !== null && candidate.retained !== undefined
      ? { chapterId: base.chapterId, fileHashHex: base.fileHashHex, retained: candidate.retained, range: { fromU16: 0, toU16: official.body.length } } : undefined;
    return { kind: "candidate", versionId: `${candidate.ref.id}:${candidate.ref.version}`, body: candidate.text, origin,
      range: { fromU16: range.from, toU16: range.to }, text: candidate.text.slice(range.from, range.to) };
  };

  if (targetCandidate !== null && task.intent !== "draft" && task.intent !== "discuss") {
    object = candidateObject(targetCandidate);
  } else if (official !== null && target?.kind === "chapter" && ((task.intent === "draft" && target.cursor === undefined) ||
      // 明确圈选的讨论对象只在这次操作中可用，仍逐段校验时点、视角与保密。它不会给一般引用授权。
      task.intent === "discuss" && target.span !== null || task.intent === "revise" || task.intent === "review")) {
    const from = target.span?.from ?? 0;
    const to = target.span?.to ?? official.body.length;
    if (to > from) {
      const portions = selectionBoundaries(book, { chapterId: official.id, fromU16: from, toU16: to }, { allowMaskedNotes: task.intent === "review" });
      if (portions.kind === "blocked") throw new StudioError("TARGET_CHANGED", "选区的视角、私密批注或揭示位置待复核。");
      const shrank =
        portions.segments.length === 1 &&
        (portions.segments[0]!.fromU16 !== from || portions.segments[0]!.toU16 !== to);
      if (portions.segments.length > 1 || shrank) {
        segments = portions.segments.map((part) => exactSpan(official.body, part.fromU16, part.toU16));
        notices.add(description["selection-crosses-boundary"]);
      }
    }
    if (to > from && segments === undefined) object = { kind: "chapter", chapterId: official.id, fileHashHex: official.fileHashHex,
      range: { fromU16: from, toU16: to }, text: official.body.slice(from, to) };
  }
  if (object !== null) sources.push({ id: "target-text", role: "task-object", required: true, object,
    ...(parents.length > 0 ? { label: "正式基稿" } : {}) });
  for (const [i, parent] of parents.entries()) {
    if (object !== null && targetCandidate !== null && sameCandidate(parent.ref, targetCandidate.ref)) continue;
    sources.push({ id: `version:${parent.ref.id}:${parent.ref.version}`, role: "task-object", required: true,
      label: parents.length === 1 ? "另写底稿" : i === 0 ? "候选 A" : "候选 B", object: candidateObject(parent) });
  }

  const turns = input.turns?.map(({ calls, results }) => ({ calls, results: results.map(({ id, sources }) => ({ id,
    sources: sources.flatMap((item) => {
      if (removed.has(item.id) || isRemoved(item.evidence)) return [];
      const aligned = alignEvidence(item.evidence);
      if (isRemoved(aligned)) return [];
      return [{ ...item, evidence: aligned }];
    }),
  })) }));
  for (const turn of turns ?? []) for (const result of turn.results) for (const source of result.sources) {
    evidence.set(source.id, source.evidence);
    // 查据命中不直接越权放行，仅作为推断观察候选交由编译器逐条复核原件、单句边界、W/R/POV 与保密范围。
    if (!blind) addObservation(source.evidence);
  }

  const tools = !blind && !input.finalRound && listing.chapters.length > 0;
  const lookup = tools ? "\n需要核对前文时，用 find_source 查正式原句。每次调用只传原文中连续的一个关键词，不拼接章名、多个词或问题。已有依据足够或查不到新依据时直接作答。" :
    input.finalRound ? "\n查据已结束。现在根据已给出的材料完成任务。查不到的部分保持未知，不要把推测当作前文事实。" : "";
  const compileInput: CompileInput = { snapshot: book, target: position, intent: task.intent,
    system: input.system + lookup + (target?.kind === "append" && previous && task.intent === "draft" ?
      (task.pickup ? "\n第一条【现场原句】是作者指定的接续起点。" : "\n从正式前文最后发生的变化接起。") +
      "引文可能来自更早章节。角色原声只供参考说话方式，从最新现场写新的行动，勿复抄或重演。严守单向时间线与离场位置：必须从上一章最后定格的时刻与人物所在地点往下推进（除非作者明确要求闪回或回忆），上一章已经度过的钟点、交班或离场动作绝不可在本章开头倒流重演；若跨夜或跳时且读者需要定位，用场景变化自然交代时间。前文已确立的人物姓名、姓氏、票据字样、编号与日期必须逐字沿用，严禁擅自改姓或篡改既有票证文字。沿用叙述者、在场人的身份和物件归属，不要调换说话人或另补一个人顶替原角色。接续前核对物件最后的位置、尚未兑现的约定和期限。改变现状要写出动作，让人物的选择在本章产生具体后果。保留尚无依据揭晓的悬念，区分台词与事实。没有引文支持时可创作新事件，不能说前文已经交代。可慢写或开放结尾。" : "") +
      (target?.kind === "chapter" && target.cursor !== undefined && task.intent === "draft" ?
        "\n本次为章内光标处续写：只输出从光标处往后接续的新增段落，绝不重复光标前已写过的句子或段落；严守本章前文已出现的时间先后与人物状态，钟点只能顺延不可倒退，人物姓名与既定物件保持一致。" : "") +
      specialistInstructions(task) + (task.polish === undefined ? "" : `\n${polish[task.polish]}`),
    instruction: input.correction ? "以本次列出的作者前提为准，重新讨论变化后的安排。" : task.instruction,
    sources, observations, tools,
    ...(turns === undefined ? {} : { turns }), ...(input.budget === undefined ? {} : { budget: input.budget }),
    ...(task.intent === "review" ? { reviewMode: task.reviewMode === "continuity" ? "continuity" : "blind" } : {}),
    omit: [...new Set([...removed, ...lorebookOmit])],
  };
  let compileResult = compile(compileInput);
  if (compileResult.kind === "approved" && exampleKeys.size >= 2 && !removed.has(`style:${styleId}`)) {
    const id = `style-rhythm:${styleId}`;
    const examples = compileResult.manifest.flatMap((item) =>
      item.state === "included" && exampleKeys.has(item.id) && item.text !== undefined ? [item.text] : []);
    const guidance = buildStyleRhythmGuidance(examples);
    if (guidance && !removed.has(id)) {
      // 节奏提示也经过完整出站检查，最低优先级保证不会挤掉所依据的例句。
      compileResult = compile({ ...compileInput, sources: [...sources, { id, role: "style", text: guidance, priority: 0 }] });
    }
  }
  const materials: StudioMaterial[] = [];
  const seenSourceDisplay = new Set<string>();
  for (const item of compileResult.manifest) {
    if (item.state !== "included" || item.text === undefined || item.role === "instruction" || item.role === "system" || item.role === "tool-query") continue;
    const origin = item.chapterId === undefined ? undefined : chapterById.get(item.chapterId);
    const ref = origin !== undefined && origin.fileHashHex === item.fileHashHex && item.range !== undefined
      ? noteSafeSource(origin, item.range, evidence.get(item.id)?.ref) : null;
    if (ref !== null) {
      const displayKey = JSON.stringify([ref.chapter, ref.fileHashHex, item.range?.fromU16, item.text]);
      if (item.role === "tool-result" && seenSourceDisplay.has(displayKey)) continue;
      seenSourceDisplay.add(displayKey);
    }
    const title = ref === null ? null : listing.chapters.find((entry) => entry.id === ref.chapter)?.title;
    const removable = !item.id.startsWith("sample:") && (item.id.startsWith("seal-summary:") || item.id.startsWith("seal-voice:") ||
      item.id === "seal-timeline-ledger" || item.id === "director-blueprint" ||
      item.role === "context" || item.role === "search" || item.role === "style-example" ||
      item.role === "voice-example" || item.role === "state-evidence" || item.role === "tool-result" ||
      item.role === "fact" || item.role === "style" || item.role === "premise");
    const hash = createHash("sha256").update(JSON.stringify([item.text, ref?.fileHashHex])).digest("hex");
    const key = item.id.startsWith("source:") ? item.id : `${item.id}|${hash}`;
    const handoff = !task.continuation ? undefined : item.role === "context" || tailKeys.has(item.id) ? "tail" : item.role === "fact" ? "fact" : undefined;
    materials.push({ key, ...(handoff && { handoff }), label: item.label !== undefined ? item.label : item.id.startsWith("author:") ? "作者前提" :
      item.id === "keep" ? "必留原句" : item.id.startsWith("brief:") ? "本章约定" : item.id.startsWith("sample:") ? "所选写法" :
      item.id === "seal-timeline-ledger" ? "全书时间线账本" :
      item.id === "director-blueprint" ? "本书网文总导演章纲锚点" :
      item.id.startsWith("seal-summary:") ? "封章滚动摘要" : item.id.startsWith("seal-voice:") ? "封章角色声纹" :
      item.id === "signal-minimum" ? "传播时间下限 · 按条件推算" : title !== null && title !== undefined ?
        `《${title}》${item.role === "voice-example" ? "角色原声" : item.role === "state-evidence" ? "前文状态" : "原文"}` :
      item.role === "task-object" ? task.intent === "discuss" ? "本次讨论的选区" : "指定稿件" : item.role === "decision" ? "创作方向" : item.role === "fact" ? "已确认事实" :
      item.role === "history" ? "这条讨论" : item.role === "review" ? "这条审稿意见" : item.role === "premise" ? "讨论前提 · 未记为事实" : "文风资料",
    text: item.text, source: ref, sourceOffset: item.range?.fromU16, removable });
  }
  if (task.polish === "style" && !compileResult.manifest.some((item) => item.state === "included" && (exampleKeys.has(item.id) || item.role === "style" && item.text !== ""))) {
    throw new StudioError("NEEDS_REVIEW", "请在取材设置选择有可用要求或样章的文风档案。");
  }
  for (const diagnostic of compileResult.diagnostics) notices.add(description[diagnostic.code]);
  // 未准入的句子不属于本次材料，也不会进入模型。只向作者列出可单独确认的现场动作。
  const localObservations = compileResult.manifest.flatMap(({ id, reason, role }) => {
    if (reason !== "unverified-visibility" || (role !== "context" && role !== "search" && !tailKeys.has(id))) return [];
    const source = evidence.get(id);
    if (!source || isRemoved(source)) return [];
    const key = witnessKey(source);
    return key === null ? [] : [{ key, quote: source.ref.quote }];
  });
  const emptyHandoff = task.continuation && previous && !blind && compileResult.kind === "approved" &&
    !materials.some((item) => item.handoff === "tail" || item.source?.chapter === previous!.id);
  if (emptyHandoff && previous) {
    const title = `上一章《${previous.title}》`;
    if (!previous.body.trim()) notices.add(`${title}暂无可用正文原句。请写明起点，或先补写上一章。`);
    else if (tail.some(isRemoved)) notices.add(`已取消带入${title}的可用原句。可恢复原句或写明本章起点。`);
    else if (previous.pov || previous.povChanges.length) notices.add(`未带入${title}原句。请核对视角和时点，或写明本章起点。`);
    else notices.add(`未带入${title}可用原句。可调整视角和时点，或写明本章起点。`);
  }
  const objectBody = object === null ? null : object.kind === "candidate" ? object.body : official!.body;
  const visibleFactKeys = new Set(finalView.kind === "ready" ? finalView.facts.map((item) => `${item.entityId}:${item.fact.id}`) : []);
  return { object, objectBody, compileResult, premises, choices, chapters: chapterById, visibleFactKeys,
    publicTerms, bookVersion: version,
    preview: { materials, decisions: task.decisions, lenses: task.lenses, notices: [...notices],
    ...(localObservations.length ? { localObservations } : {}),
    ...(emptyHandoff ? { emptyHandoff: true as const } : {}),
    ...(openThreads.length ? { openThreads } : {}),
    ...(!blind && openThreadItems.length ? { openThreadItems } : {}),
    blocked: compileResult.kind === "blocked" || segments !== undefined,
    ...(segments === undefined ? {} : { segments }) } };
}
