import type { BookFact, BookPoint, BookQuoteRef } from "@zhibi/book";
import {
  compare, literalRanges, locateBook, locateTarget, observationRanges, onChapter, orderedChapter, overlaps, pointAt, quoteAt,
  sameKnownViewer, sceneAt, scenesAt, sentenceRanges, slice, uniqueRange, validRange,
  type BookLocations, type ChapterLocation, type ViewLocation,
} from "./locations.js";
import { hasForeignExclusivePerception, isObservableAction } from "./observations.js";
import type {
  CompileInput, NarrativeDiagnostic, NarrativePosition, NarrativeSnapshot, NarrativeTarget, QuoteEvidence, SelectionResult,
  TextRange, ViewResult, VisibleFact, VisibleSpanSegment, VisibleTextProjection,
} from "./types.js";

interface Protection {
  readonly literals: Map<string, NarrativeDiagnostic>;
  readonly ranges: Map<string, { readonly range: TextRange; readonly diagnostic: NarrativeDiagnostic; readonly privateNote?: true }[]>;
}

const PRIVATE_NOTE_LINE_RE = /^[^\S\r\n\u2028\u2029]*%%[^\r\n\u2028\u2029]*(?:\r\n|[\r\n\u2028\u2029]|$)/gmu;
const SECRET_CLAUSE_SPLIT = /[，,。！？!?；;、：:\r\n\u2028\u2029]+/u;

// 常见停用短词与纯天气/时段环境背景词不作为跨章泛化封锁片段，避免误锁正常正文；
// 整条备注字面量锁定、%% 独占行区间剥离与真实秘密/未公开实体防线仍完全生效。
const GENERIC_BACKGROUND_PHRASES = new Set<string>([
  // 常见虚词与日常应答停用短词
  "但是", "然而", "不过", "可是", "所以", "因为", "如果", "虽然", "于是", "然后", "接着", "随后", "同时",
  "已经", "正在", "还是", "或者", "只是", "没有", "不是", "是的", "好的", "可以", "不行", "不会", "不能",
  "不要", "不用", "没事", "没关系", "不知道", "怎么了", "为什么", "什么", "怎么", "哪里", "这里", "那里",
  "这样", "那样", "现在", "刚才", "刚刚", "后来", "之后", "之前", "以前", "以后", "此时", "此刻", "当时",
  "片刻", "很快", "慢慢", "忽然", "突然", "终于", "依然", "依旧", "仍然", "继续", "开始", "结束", "等等",
  "走吧", "进来", "出去", "回来", "回去", "过来", "过去", "谢谢", "抱歉", "对不起", "算了", "如此", "因此",
  "并且", "而且", "以及", "还有", "另外", "此外", "待补", "待写", "待改", "待补充", "待修改", "待润色",
  // 常见天气与自然环境背景词
  "下雨", "下雪", "刮风", "起风", "起雾", "打雷", "闪电", "暴雨", "大雨", "中雨", "小雨", "细雨", "阵雨",
  "雷雨", "阴雨", "春雨", "秋雨", "夜雨", "雨点", "雨滴", "雨声", "雨幕", "雨雾", "大雪", "小雪", "暴雪",
  "风雪", "飞雪", "积雪", "雪花", "雪片", "霜雪", "寒风", "冷风", "微风", "大风", "狂风", "晚风", "夜风",
  "秋风", "春风", "北风", "南风", "海风", "江风", "山风", "风声", "大雾", "浓雾", "薄雾", "晨雾", "夜雾",
  "山雾", "江雾", "雾气", "乌云", "白云", "阴云", "云层", "晴天", "阴天", "雨天", "雪天", "天气", "气候",
  "降温", "回暖", "闷热", "寒冷", "冰冷", "温暖", "凉爽", "湿冷", "干燥", "潮湿", "阳光", "日光", "月光",
  "月色", "星光", "星空", "晚霞", "朝霞", "晨光", "暮色", "夜色", "天色",
  // 常见时间段与季节背景词
  "清晨", "早晨", "早上", "上午", "中午", "正午", "午后", "下午", "傍晚", "黄昏", "日落", "日出", "拂晓",
  "黎明", "破晓", "天亮", "天黑", "入夜", "夜晚", "晚上", "夜间", "深夜", "半夜", "午夜", "凌晨", "子夜",
  "三更", "五更", "今天", "今日", "明天", "明日", "昨天", "昨日", "昨晚", "今夜", "今晚", "明早", "次日",
  "翌日", "第二天", "那天", "当日", "当晚", "当天", "春天", "夏天", "秋天", "冬天", "春日", "夏日", "秋日",
  "冬日", "深秋", "寒冬", "初春", "盛夏",
  // 常见四字/短句天气与天色背景短语
  "风雪交加", "电闪雷鸣", "乌云密布", "万里无云", "晴空万里", "阳光明媚", "风和日丽", "倾盆大雨",
  "细雨蒙蒙", "绵绵细雨", "大雨倾盆", "大雪纷飞", "鹅毛大雪", "寒风呼啸", "寒风凛冽", "北风呼啸",
  "狂风大作", "风平浪静", "月黑风高", "夜色如墨", "夜色渐深", "夜色深沉", "夜幕降临", "夜幕低垂",
  "华灯初上", "暮色四合", "暮色渐沉", "天色渐暗", "天色已晚", "天色昏暗", "天色微明", "天色大亮",
  "天快亮了", "天快黑了", "雨停了", "雨小了", "雨大了", "雨下大了", "雨越下越大", "下雨了", "下雪了",
  "雪停了", "雪下大了", "雪越下越大", "风停了", "起风了", "起雾了", "雾散了", "天亮了", "天黑了",
  "夜深了", "天冷了", "变天了", "放晴了",
  // 常见英文停用词与天气词
  "the", "and", "but", "that", "this", "with", "from", "they", "there", "here", "then", "when", "what",
  "where", "today", "tomorrow", "yesterday", "morning", "evening", "night", "rain", "snow", "wind",
  "raining", "snowing", "weather",
]);

const GENERIC_WEATHER_CLAUSE_RE =
  /^(?:窗外|门外|外面|外头|屋外|室外|空中|天上|今夜|今晚|今天|今日|明天|昨晚|清晨|傍晚|黄昏|深夜|午后|凌晨|此时|这时)?(?:已经|渐渐|正在|突然|忽然|还是|依然|依旧|还在|越来越)?(?:(?:下着|下了|飘着|吹着|起了|刮着)(?:大雨|小雨|细雨|暴雨|中雨|阵雨|大雪|小雪|暴雪|风雪|大雾|浓雾|薄雾|寒风|冷风|微风|大风|狂风|雨|雪|风|雾)|(?:雨|雪|风|雾|风雪|风雨|大雨|小雨|细雨|大雪|寒风|夜风|北风|大雾|浓雾|薄雾|乌云|天|天色|夜色|暮色|月色|天气|气温)(?:已经|渐渐|越来越|快|刚|还没|还没有|仍未|依然|依旧|很|太)?(?:停了|小了|大了|下大了|越下越大|下起来了|落了下来|渐暗|渐深|已晚|昏暗|微明|大亮|亮了|黑了|放晴了|转晴了|阴沉|阴冷|闷热|潮湿|寒冷|刺骨|凛冽|呼啸|交加|纷飞|降临|低垂|深沉|如墨|密布|散了|未散|没散|大|冷|凉|暗|黑|亮))了?$/u;

function isGenericBackgroundPhrase(normalizedKey: string): boolean {
  if (normalizedKey.length === 0) return true;
  if (GENERIC_BACKGROUND_PHRASES.has(normalizedKey)) return true;
  return normalizedKey.length <= 12 && GENERIC_WEATHER_CLAUSE_RE.test(normalizedKey);
}

function isGenericBackgroundFragment(rawText: string): boolean {
  const key = normalized(rawText);
  if (isGenericBackgroundPhrase(key)) return true;
  const clauses = rawText.split(/[，,、]+/u).map(normalized).filter((part) => part.length > 0);
  return clauses.length > 1 && clauses.every(isGenericBackgroundPhrase);
}

export function privateNoteRanges(body: string): readonly TextRange[] {
  const ranges: TextRange[] = [];
  for (const match of body.matchAll(PRIVATE_NOTE_LINE_RE)) {
    ranges.push({ fromU16: match.index, toU16: match.index + match[0].length });
  }
  return ranges;
}

export function stripPrivateNoteLines(text: string): string {
  return text.replace(PRIVATE_NOTE_LINE_RE, "");
}

/** 在完整正文上识别批注。只有完整覆盖一行（含换行）才允许将其剔除。 */
export function projectVisibleReviewText(fullBody: string, range: TextRange): VisibleTextProjection | null {
  if (!validRange(fullBody, range)) return null;
  const segments: VisibleSpanSegment[] = [];
  let visibleText = "";
  let cursor = range.fromU16;
  function append(end: number) {
    if (cursor >= end) return;
    const visibleFrom = visibleText.length;
    visibleText += fullBody.slice(cursor, end);
    segments.push({ visibleFrom, visibleTo: visibleText.length, originalFrom: cursor, originalTo: end });
  }
  for (const note of privateNoteRanges(fullBody)) {
    if (note.toU16 <= range.fromU16) continue;
    if (note.fromU16 >= range.toU16) break;
    if (note.fromU16 < range.fromU16 || note.toU16 > range.toU16) return null;
    append(note.fromU16);
    cursor = note.toU16;
  }
  append(range.toU16);
  if (!visibleText.trim()) return null;
  return {
    visibleText, segments,
    toOriginalRange(visibleFrom, visibleTo) {
      if (!validRange(visibleText, { fromU16: visibleFrom, toU16: visibleTo })) return null;
      const segment = segments.find((s) => s.visibleFrom <= visibleFrom && visibleTo <= s.visibleTo);
      if (!segment) return null;
      const offset = segment.originalFrom - segment.visibleFrom;
      return { fromU16: visibleFrom + offset, toU16: visibleTo + offset };
    },
  };
}

type Visibility = { readonly kind: "blocked"; readonly diagnostics: readonly NarrativeDiagnostic[] } | {
  readonly kind: "ready";
  readonly book: BookLocations;
  readonly location: ViewLocation;
  readonly facts: readonly VisibleFact[];
  readonly protection: Protection;
  readonly knownPublicTerms: ReadonlySet<string>;
  readonly diagnostics: readonly NarrativeDiagnostic[];
};

export const normalized = (text: string): string => text.normalize("NFC").toLowerCase().replace(/[\p{White_Space}\p{P}\p{Cf}]+/gu, "");

function protectLiteral(protection: Protection, text: string, diagnostic: NarrativeDiagnostic): void {
  const key = normalized(text);
  if (key.length > 0 && !protection.literals.has(key)) protection.literals.set(key, diagnostic);
}

export function protectedText(protection: Protection, text: string): NarrativeDiagnostic | undefined {
  const key = normalized(text);
  for (const [literal, diagnostic] of protection.literals) {
    if (key.includes(literal)) return diagnostic;
  }
}

export function protectedFragment(
  protection: Protection, text: string, knownPublicTerms?: ReadonlySet<string>,
): NarrativeDiagnostic | undefined {
  const complete = protectedText(protection, text);
  if (complete !== undefined) return complete;
  // 逐条核对被直接引用的短语，避免工具只回显一截受限原句。
  for (const value of text.split(/[“”‘’「」《》：:"\r\n\u2028\u2029。！？；]/u)) {
    const fragment = normalized(value);
    if (fragment.length < 2) continue;
    if (knownPublicTerms?.has(fragment)) continue;
    if (isGenericBackgroundFragment(value)) continue;
    for (const [literal, diagnostic] of protection.literals) {
      if (literal.includes(fragment)) return diagnostic;
    }
  }
}

const CALL_ID_PREFIXES = new Set(["call", "tool", "find", "func", "function", "item", "turn", "query", "source", "search", "toolu"]);

export function toolTokens(id: string): string[] {
  return id.split(/[_\-\s/|:.]+/u).map(normalized)
    .filter((token) => token.length >= 4 && !/^\d+$/u.test(token) && !CALL_ID_PREFIXES.has(token));
}

/** 仅检查工具参数的字面边界。命中原句仍要单独按其来源、视角和时点核对。 */
export function toolLiteralBlocked(
  protection: Protection, query: string, isPublic: (key: string) => boolean,
): boolean {
  if (protectedText(protection, query) !== undefined) return true;
  const whole = normalized(query);
  const parts = [whole, ...query.split(/[\p{White_Space}\p{P}|]+/u).map(normalized)];
  const exempt = (part: string) => isPublic(part) || isGenericBackgroundPhrase(part);
  for (const literal of protection.literals.keys()) {
    if (parts.some((part) => part.length >= 2 && literal.includes(part) && !exempt(part))) return true;
    // 防止将受限摘句接在其他关键词后绕过分词。
    if (overlapBlocked(whole, literal, exempt)) return true;
  }
  return false;
}

export function overlapBlocked(query: string, source: string, isPublic: (key: string) => boolean): boolean {
  const chars = Array.from(query);
  for (let start = 0; start + 4 <= chars.length; start++) {
    let part = chars.slice(start, start + 4).join("");
    if (!source.includes(part)) continue;
    for (let end = start + 4; end < chars.length && source.includes(part + chars[end]!); end++) part += chars[end]!;
    if (!isPublic(part)) return true;
  }
  return false;
}

export function protectedRange(
  protection: Protection,
  chapterId: string,
  range: TextRange,
  options?: { readonly ignorePrivateNotes?: boolean },
): NarrativeDiagnostic | undefined {
  return protection.ranges.get(chapterId)?.find((item) =>
    !(options?.ignorePrivateNotes && item.privateNote) && overlaps(item.range, range),
  )?.diagnostic;
}

function pointQuote(point: BookPoint | null | undefined): BookQuoteRef | null {
  return point === null || point === undefined || !("after" in point) ? null : {
    chapter: point.chapter, quote: point.after, prefix: point.prefix, suffix: point.suffix,
  };
}

function quarantine(book: BookLocations, chapter: ChapterLocation, ref: BookQuoteRef): readonly TextRange[] {
  const { body } = chapter.document;
  const resolved = quoteAt(book, ref);
  if (resolved !== null) return [resolved.range];
  const prefix = ref.prefix === undefined ? null : uniqueRange(body, { quote: ref.prefix });
  const suffix = ref.suffix === undefined ? null : uniqueRange(body, { quote: ref.suffix });
  if (prefix !== null && suffix !== null && prefix.toU16 <= suffix.fromU16) {
    return [{ fromU16: prefix.toU16, toU16: suffix.fromU16 }];
  }
  // 一侧仍可定位时，单段原句隔离该段，跨段依据退到相邻的已知场景边界。
  if (prefix !== null && suffix === null) {
    const fromU16 = prefix.toU16;
    const end = body.indexOf("\n", fromU16);
    if (!ref.quote.includes("\n") && end > fromU16) return [{ fromU16, toU16: end }];
    const next = scenesAt(book, chapter)?.find((scene) => scene.fromU16 > fromU16);
    return [{ fromU16, toU16: next === undefined ? body.length : next.fromU16 }];
  }
  if (suffix !== null && prefix === null) {
    const toU16 = suffix.fromU16;
    const start = body.lastIndexOf("\n", toU16 - 1) + 1;
    if (!ref.quote.includes("\n") && start < toU16) return [{ fromU16: start, toU16 }];
    const previous = scenesAt(book, chapter)?.findLast((scene) => scene.fromU16 < toU16);
    return [{ fromU16: previous === undefined ? 0 : previous.fromU16, toU16 }];
  }
  if (!ref.prefix && !ref.suffix) {
    const exact = [...literalRanges(body, ref.quote)];
    if (exact.length > 0) return exact;
  }
  return [{ fromU16: 0, toU16: body.length }];
}

function protectAnchor(book: BookLocations, protection: Protection, ref: BookQuoteRef, reason: NarrativeDiagnostic): void {
  const diagnostic = { ...reason, chapterId: ref.chapter };
  const chapter = book.chapters.get(ref.chapter);
  const exact = quoteAt(book, ref);
  protectLiteral(protection, ref.quote, exact === null ? diagnostic : { ...diagnostic, range: exact.range });
  if (chapter === undefined) return;
  let entries = protection.ranges.get(ref.chapter);
  if (entries === undefined) {
    entries = [];
    protection.ranges.set(ref.chapter, entries);
  }
  for (const range of quarantine(book, chapter, ref)) {
    const atRange = { ...diagnostic, range };
    entries.push({ range, diagnostic: atRange });
    const raw = slice(chapter.document.body, range);
    protectLiteral(protection, raw, atRange);
    if (exact === null) {
      for (const unit of sentenceRanges(raw)) protectLiteral(protection, slice(raw, unit), atRange);
    }
  }
}

interface FactEvidence {
  readonly entityId: string;
  readonly fact: BookFact;
  readonly source: QuoteEvidence | null;
  readonly reveal: BookQuoteRef | null;
  readonly from: NarrativePosition | null;
  readonly to: NarrativePosition | null;
  readonly reader: NarrativePosition | null;
  readonly learned: readonly { readonly who: string; readonly at: NarrativePosition | null }[];
  readonly common: NarrativePosition | null;
  readonly issue: NarrativeDiagnostic | undefined;
}

function prepareFact(book: BookLocations, entityId: string, fact: BookFact): FactEvidence {
  const source = fact.source === "author" ? null : quoteAt(book, fact.source);
  const from = pointAt(book, fact.validFrom);
  const to = fact.validTo === undefined ? null : pointAt(book, fact.validTo);
  const reader = fact.readerFrom === null ? null : pointAt(book, fact.readerFrom);
  const learned = fact.knowledge.learned.map(({ who, at }) => ({ who, point: at, at: pointAt(book, at) }));
  const common = fact.knowledge.commonFrom === undefined ? null : pointAt(book, fact.knowledge.commonFrom);
  const unresolved = [
    from === null ? fact.validFrom : undefined,
    to === null ? fact.validTo : undefined,
    reader === null && fact.readerFrom !== null ? fact.readerFrom : undefined,
    common === null ? fact.knowledge.commonFrom : undefined,
    learned.find(({ at }) => at === null)?.point,
  ].find((point) => point !== undefined);
  let issue: NarrativeDiagnostic | undefined;
  if (fact.source !== "author" && source === null) {
    issue = { code: "unresolved-source", entityId, factId: fact.id, chapterId: fact.source.chapter };
  } else if (unresolved !== undefined) {
    issue = { code: "unresolved-point", entityId, factId: fact.id, chapterId: unresolved.chapter };
  } else if (from !== null && to !== null && compare(from, to) >= 0) {
    issue = { code: "invalid-book-evidence", entityId, factId: fact.id, chapterId: from.chapterId! };
  }
  return { entityId, fact, source, reveal: pointQuote(fact.readerFrom), from, to, reader, learned, common, issue };
}

function effective({ from, to, fact }: FactEvidence, world: NarrativePosition): boolean {
  return from !== null && compare(from, world) <= 0 &&
    (to === null ? fact.validTo === undefined : compare(world, to) < 0);
}

function visible(record: FactEvidence, { reading, world, pov }: ViewLocation): boolean {
  if (!effective(record, world) || record.reader === null || compare(record.reader, reading) > 0) return false;
  if (pov?.mode === "omniscient" || (record.common !== null && compare(record.common, world) <= 0)) return true;
  const viewer = pov?.entity;
  return viewer !== undefined && record.learned.some(({ who, at }) => who === viewer && at !== null && compare(at, world) <= 0);
}

function factKey(entityId: string, id: string): string {
  return JSON.stringify([entityId, id]);
}

function slotConflicts(records: readonly FactEvidence[], world: NarrativePosition): ReadonlySet<string> {
  const active = new Map<string, string>();
  const conflicts = new Set<string>();
  for (const { entityId, fact } of records.filter((record) => effective(record, world))) {
    if (fact.slot === undefined) continue;
    const key = factKey(entityId, fact.slot);
    const previous = active.get(key);
    if (previous !== undefined && previous !== fact.text) conflicts.add(key);
    else active.set(key, fact.text);
  }
  return conflicts;
}

function protectReferences(
  book: BookLocations, protection: Protection, issue: NarrativeDiagnostic,
  source: BookQuoteRef | "author" | undefined, reveal: BookQuoteRef | null,
): void {
  const hasSource = source !== undefined && source !== "author";
  if (hasSource && reveal !== null && source.chapter === reveal.chapter && source.quote === reveal.quote) {
    // 同一句兼作依据和揭示时，缺邻文的一方不应把另一方能界定的缺口放大为整章。
    if (!reveal.prefix && !reveal.suffix) return protectAnchor(book, protection, source, issue);
    if (!source.prefix && !source.suffix) return protectAnchor(book, protection, reveal, issue);
  }
  if (hasSource) protectAnchor(book, protection, source, issue);
  if (reveal !== null) protectAnchor(book, protection, reveal, issue);
}

function concealFact(book: BookLocations, protection: Protection, record: FactEvidence, issue: NarrativeDiagnostic): void {
  protectReferences(book, protection, issue, record.fact.source, record.reveal);
  const evidence = record.source;
  const diagnostic = evidence === null ? issue : { ...issue, chapterId: evidence.ref.chapter, range: evidence.range };
  protectLiteral(protection, record.fact.text, diagnostic);
}

function invalidFactDiagnostics(book: BookLocations) {
  return book.diagnostics.filter((entry) => entry.code === "INVALID_FACT");
}

function* rawSnapshotNotes(snapshot: NarrativeSnapshot): Generator<string> {
  yield* snapshot.privateNotes ?? [];
  for (const entry of snapshot.diagnostics) {
    if (entry.code === "INVALID_FORESHADOW" && "protectedNote" in entry && typeof entry.protectedNote === "string") {
      yield entry.protectedNote;
    }
  }
}

// 查据预检先取全部重名项，再按当前视图核对公开专名。
function* snapshotPrivateNotes(snapshot: NarrativeSnapshot): Generator<string> {
  for (const text of rawSnapshotNotes(snapshot)) {
    yield text;
    yield* secretClauses(text);
  }
}

/** 组装讨论摘录前逐项筛查，整条请求仍须独立通过编译。 */
export function privateFragmentCheck(notes: readonly string[], knownPublicTerms?: ReadonlySet<string>): (text: string) => boolean {
  const protection: Protection = { literals: new Map(), ranges: new Map() };
  for (const text of notes) protectLiteral(protection, text, { code: "locked-material" });
  return (text) => protectedFragment(protection, text, knownPublicTerms) !== undefined;
}

function* secretClauses(text: string, knownPublicTerms?: ReadonlySet<string>): Generator<string> {
  for (const clause of text.split(SECRET_CLAUSE_SPLIT)) {
    const key = normalized(clause);
    if (key.length >= 4 && !knownPublicTerms?.has(key) && !isGenericBackgroundPhrase(key)) yield clause;
  }
}

function* noteLiterals(body: string, range: TextRange, knownPublicTerms: ReadonlySet<string>): Generator<string> {
  const payload = slice(body, range).replace(/^[^\S\r\n\u2028\u2029]*%%[^\S\r\n\u2028\u2029]*/u, "").trim();
  // 单字标记、公开专名和纯天气/停用背景词只隔离所在行。保留原文交给出站检查，避免重复归一化改变组合字符。
  const payloadKey = normalized(payload);
  if (payloadKey.length >= 2 && !knownPublicTerms.has(payloadKey) && !isGenericBackgroundPhrase(payloadKey)) yield payload;
  yield* secretClauses(payload, knownPublicTerms);
}

export function protectPrivateNoteBodyLiterals(
  protection: Protection, knownPublicTerms: ReadonlySet<string>, body: string, chapterId?: string,
  notes = privateNoteRanges(body),
): void {
  for (const range of notes) {
    const diagnostic: NarrativeDiagnostic = { code: "locked-material", chapterId, range };
    for (const text of noteLiterals(body, range, knownPublicTerms)) protectLiteral(protection, text, diagnostic);
  }
}

function publicTerms(
  snapshot: NarrativeSnapshot, book: BookLocations,
  view?: { target: NarrativeTarget; location: ViewLocation; facts: readonly VisibleFact[]; protection: Protection },
): ReadonlySet<string> {
  const terms = new Set<string>();
  const pending = new Set<string>();
  const visibleEntities = new Set(view?.facts.map(({ entityId }) => entityId));
  const invalidEntities = new Set(invalidFactDiagnostics(book).map(({ entityId }) => entityId));
  for (const entity of snapshot.entities) {
    const name = entity.name && normalized(entity.name);
    if (name) {
      const known = visibleEntities.has(entity.id) || view?.location.pov?.entity === entity.id ||
        (entity.facts.length === 0 && !invalidEntities.has(entity.id));
      if (known) terms.add(name);
      else pending.add(name);
    }
    if (!view) continue;
    for (const alias of entity.aliases ?? []) {
      const key = normalized(alias);
      if (key) pending.add(key);
    }
  }
  if (!view) return terms;
  const { target, location, facts, protection } = view;

  function matchingTerms(text: string) {
    const key = normalized(text);
    const matches: string[] = [];
    for (const term of pending) {
      if (key.includes(term)) matches.push(term);
    }
    return matches;
  }
  function confirm(matches: readonly string[]) {
    for (const term of matches) {
      terms.add(term);
      pending.delete(term);
    }
  }
  for (const { fact } of facts) {
    if (!pending.size) break;
    confirm(matchingTerms(fact.text));
  }
  const { reading } = location;
  for (const entry of book.orderedEntries) {
    const { id, title } = entry.document;
    if (!entry.ordered || !title) continue;
    // 整章起草的正文截止于前章末，但目标章题已知。全局讨论没有指定章，章题须有正文佐证。
    if (compare(onChapter(entry, 0), reading) > 0 && !(target.kind === "chapter" && target.chapterId === id)) continue;
    const key = normalized(title);
    if (!key) continue;
    if (target.kind === "discussion") pending.add(key);
    else terms.add(key);
  }
  if (!pending.size) return terms;
  const textCutoff = compare(location.world, location.reading) <= 0 ? location.world : location.reading;
  // 感知动词的主语只认当前视角人物独有的名字，不能拿其他人物的别名代替。
  const viewer = snapshot.entities.find(({ id }) => id === location.pov?.entity);
  const entityNames = viewer?.name === undefined ? [] : [viewer.name, ...(viewer.aliases ?? [])].filter((name) =>
    !snapshot.entities.some((other) => other !== viewer && (other.name === name || other.aliases?.includes(name))));
  for (const entry of book.orderedEntries) {
    if (!pending.size || compare(onChapter(entry, 0), textCutoff) > 0) break;
    if (!entry.ordered) continue;
    const { id, body } = entry.document;
    const endOffset = id === textCutoff.chapterId ? textCutoff.offsetU16 : body.length;
    if (endOffset === 0) continue;
    const scenes = scenesAt(book, entry);
    if (scenes === null) continue;
    const excluded = (protection.ranges.get(id) ?? []).map(({ range }) => range).sort((a, b) => a.fromU16 - b.fromU16);
    // 引语须连同引入语一起判断，整段不能跨越场景或隔离区间。
    let cursor = 0;
    for (const range of observationRanges(body)) {
      if (!pending.size || range.toU16 > endOffset) break;
      while (cursor < excluded.length && excluded[cursor]!.toU16 <= range.fromU16) cursor++;
      if (cursor < excluded.length && overlaps(excluded[cursor]!, range)) continue;
      const sentence = slice(body, range);
      if (protectedText(protection, sentence) !== undefined) continue;
      const matches = matchingTerms(sentence);
      if (!matches.length) continue;
      const scene = sceneAt(scenes, range.fromU16);
      if (scene !== sceneAt(scenes, range.toU16 - 1)) continue;
      if (scene.world !== null && compare(scene.world, location.world) > 0) continue;
      if (location.pov?.mode !== "omniscient") {
        const sameViewer = sameKnownViewer(scene.pov, location.pov);
        const names = sameViewer && scene.pov?.mode === "first_person" ? [...entityNames, "我"] : entityNames;
        if (hasForeignExclusivePerception(sentence, names)) continue;
        if (!sameViewer && !isObservableAction(sentence, { names: entityNames, limited: true })) continue;
      }
      confirm(matches);
    }
  }
  return terms;
}

/** 关联稿不提供公开依据。仅有快照时，只能确认不依赖目标的无事实卡本名。 */
privateNoteRanges.literals = (scope: ReadonlySet<string> | NarrativeSnapshot, bodies: Iterable<string>): ReadonlySet<string> => {
  const literals = new Set<string>();
  const knownPublicTerms = "entities" in scope ? publicTerms(scope, locateBook(scope)) : scope;
  for (const body of bodies) {
    for (const range of privateNoteRanges(body)) {
      for (const text of noteLiterals(body, range, knownPublicTerms)) literals.add(text);
    }
  }
  return literals;
};

export function visibility(snapshot: NarrativeSnapshot, target: NarrativeTarget): Visibility {
  const book = locateBook(snapshot);
  const location = locateTarget(book, target);
  if ("code" in location) return { kind: "blocked", diagnostics: [location] };
  const diagnostics: NarrativeDiagnostic[] = [];
  const protection: Protection = { literals: new Map(), ranges: new Map() };
  // 整条备注始终锁定。只有拆出的分句和正文批注可按当轮公开专名豁免。
  const snapshotNotes = [...rawSnapshotNotes(snapshot)];
  for (const text of snapshotNotes) protectLiteral(protection, text, { code: "locked-material" });
  const annotated = [];
  for (const chapter of snapshot.chapters) {
    if (chapter.note != null) protectLiteral(protection, chapter.note, { code: "locked-material", chapterId: chapter.id });
    // 先隔离正式稿坐标，防止批注成为事实来源或别名依据。
    const notes = privateNoteRanges(chapter.body);
    if (notes.length || chapter.note) annotated.push({ chapter, notes });
    if (!notes.length) continue;
    const ranges = protection.ranges.get(chapter.id) ?? [];
    for (const range of notes) {
      ranges.push({ range, privateNote: true, diagnostic: { code: "locked-material", chapterId: chapter.id, range } });
    }
    protection.ranges.set(chapter.id, ranges);
  }

  const invalidFacts = new Set<string>();
  const invalidSlots = new Set<string>();
  let unbounded = false;
  const entities = new Set<string>();
  for (const entity of snapshot.entities) {
    if (entities.has(entity.id)) return { kind: "blocked", diagnostics: [{ code: "invalid-book-evidence", entityId: entity.id }] };
    entities.add(entity.id);
  }
  for (const entry of book.diagnostics) {
    if (entry.code === "INVALID_FORESHADOW" && "hasUnextractableNote" in entry && entry.hasUnextractableNote === true) {
      unbounded = true;
      diagnostics.push({ code: "invalid-book-evidence", diagnosticPath: entry.diagnosticPath });
    }
    if (entry.category === "entity" && entry.code !== "INVALID_FACT") {
      unbounded = true;
      diagnostics.push({ code: "invalid-book-evidence", entityId: entry.entityId, diagnosticPath: entry.diagnosticPath });
    }
  }
  for (const entry of invalidFactDiagnostics(book)) {
    const { entityId, factId, evidence } = entry;
    const issue: NarrativeDiagnostic = { code: "invalid-book-evidence", entityId, factId, diagnosticPath: entry.diagnosticPath };
    diagnostics.push(issue);
    if (entityId !== undefined && factId !== undefined) invalidFacts.add(factKey(entityId, factId));
    if (entityId !== undefined && evidence?.slot !== undefined) invalidSlots.add(factKey(entityId, evidence.slot));
    const source = evidence?.source;
    const reveal = pointQuote(evidence?.readerFrom);
    if (evidence?.text !== undefined) protectLiteral(protection, evidence.text, issue);
    protectReferences(book, protection, issue, source, reveal);
    if (reveal === null && (source === undefined || (source === "author" && evidence?.text === undefined))) unbounded = true;
  }
  if (unbounded) return { kind: "blocked", diagnostics };

  const records = snapshot.entities.flatMap(({ id, facts }) => facts.map((fact) => prepareFact(book, id, fact)));
  const conflicts = slotConflicts(records, location.world);
  let candidates: FactEvidence[] = [];
  const keys = new Set<string>();
  for (const { entityId, fact, from, to } of records) {
    const key = factKey(entityId, fact.id);
    if (keys.has(key)) invalidFacts.add(key);
    keys.add(key);
    if (fact.slot !== undefined && (from === null || (fact.validTo !== undefined && to === null))) {
      invalidSlots.add(factKey(entityId, fact.slot));
    }
  }
  for (const record of records) {
    const { entityId, fact, issue } = record;
    let reason = issue;
    const slot = fact.slot === undefined ? undefined : factKey(entityId, fact.slot);
    if (reason === undefined && (invalidFacts.has(factKey(entityId, fact.id)) || (slot !== undefined && invalidSlots.has(slot)))) {
      reason = { code: "invalid-book-evidence", entityId, factId: fact.id };
    } else if (reason === undefined && slot !== undefined && conflicts.has(slot)) {
      reason = { code: "contradictory-slot", entityId, factId: fact.id };
    }
    if (reason !== undefined) diagnostics.push(reason);
    if (reason === undefined && visible(record, location)) candidates.push(record);
    else concealFact(book, protection, record, reason === undefined ? { code: "locked-material", entityId, factId: fact.id } : reason);
  }
  // 一条事实的措辞或原文也可能包含另一条未获准的事实，不能借重叠来源提权。
  for (;;) {
    const kept: FactEvidence[] = [];
    for (const record of candidates) {
      const locked = protectedText(protection, record.fact.text) !== undefined ||
        (record.source !== null && protectedRange(protection, record.source.ref.chapter, record.source.range) !== undefined);
      if (locked) concealFact(book, protection, record, { code: "locked-material", entityId: record.entityId, factId: record.fact.id });
      else kept.push(record);
    }
    if (kept.length !== candidates.length) {
      candidates = kept;
      continue;
    }
    const facts = candidates.map(({ entityId, fact, source }) => ({ entityId, fact, evidence: source }));
    const knownPublicTerms = publicTerms(snapshot, book, { target, location, facts, protection });
    const previous = protection.literals.size;
    for (const text of snapshotNotes) {
      for (const clause of secretClauses(text, knownPublicTerms)) {
        protectLiteral(protection, clause, { code: "locked-material" });
      }
    }
    for (const { chapter, notes } of annotated) {
      if (chapter.note) {
        const diagnostic = { code: "locked-material", chapterId: chapter.id } as const;
        for (const clause of secretClauses(chapter.note, knownPublicTerms)) {
          protectLiteral(protection, clause, diagnostic);
        }
      }
      protectPrivateNoteBodyLiterals(protection, knownPublicTerms, chapter.body, chapter.id, notes);
    }
    // 新增保护可能撤掉事实或正文句的佐证。候选字面量有限且只增不减，直到专名不再失去依据。
    if (protection.literals.size > previous) continue;
    return { kind: "ready", book, location, facts, protection, knownPublicTerms, diagnostics };
  }
}

/** 整稿批注可能撤销别名的唯一事实依据。编译和查据预检都只追加保护，直到没有新秘密。 */
export function visibilityWithCandidateNotes(
  snapshot: NarrativeSnapshot, target: NarrativeTarget, candidateBodies: readonly string[],
): Visibility {
  const maxTerms = new Set(privateNoteRanges.literals(new Set(), candidateBodies)).size;
  if (!maxTerms) return visibility(snapshot, target);

  const privateNotes = new Set(snapshot.privateNotes);
  let current = snapshot;
  for (let step = 0; step < maxTerms + 2; step++) {
    const view = visibility(current, target);
    if (view.kind === "blocked") return view;
    const previous = privateNotes.size;
    for (const text of privateNoteRanges.literals(view.knownPublicTerms, candidateBodies)) privateNotes.add(text);
    if (privateNotes.size === previous) return view;
    current = { ...snapshot, privateNotes: [...privateNotes] };
  }
  return { kind: "blocked", diagnostics: [{ code: "locked-material" }] };
}

export function viewAt(snapshot: NarrativeSnapshot, target: NarrativeTarget): ViewResult {
  const view = visibility(snapshot, target);
  if (view.kind === "blocked") return view;
  const { reading, world, pov } = view.location;
  return { kind: "ready", reading, world, pov, facts: view.facts, publicTerms: view.knownPublicTerms, diagnostics: view.diagnostics };
}

/** 普通不可用查询仍可省略。工具复述与未公开专名重合的批注时，整轮停止。 */
export function lockedTermQuery(input: CompileInput): (NarrativeDiagnostic & { sourceId: string }) | undefined {
  if (!input.turns?.length || (input.intent === "review" && input.reviewMode !== "continuity")) return;
  const { snapshot } = input;
  const calls = input.turns.flatMap(({ calls }, i) => calls.map(({ id, query }) => ({
    sourceId: `tool:${i}:${id}`, key: normalized(query),
  })));
  // 目录仅用来识别待核对的重名项，不授予任何豁免。
  const matches = new Set<string>();
  function check(name: string | undefined) {
    if (!name) return;
    const key = normalized(name);
    if (key.length >= 2 && calls.some((call) => call.key.includes(key))) matches.add(key);
  }
  for (const { title } of snapshot.chapters) check(title);
  for (const { name, aliases } of snapshot.entities) {
    check(name);
    for (const alias of aliases ?? []) check(alias);
  }
  if (!matches.size) return;
  const candidateBodies = input.sources.flatMap((source) =>
    source.role === "task-object" && source.object.kind === "candidate" ? [source.object.body] : []);
  const notes = privateNoteRanges.literals(new Set(), [...snapshot.chapters.map(({ body }) => body), ...candidateBodies]);
  const collisions = [...notes, ...snapshotPrivateNotes(snapshot)].map(normalized).filter((key) => matches.has(key));
  if (!collisions.length) return;
  const view = visibilityWithCandidateNotes(snapshot, input.target, candidateBodies);
  if (view.kind !== "ready") return;
  const unknownTerms = new Set(collisions.filter((term) => !view.knownPublicTerms.has(term)));
  if (!unknownTerms.size) return;
  // 整条锁会遮住该专名的公开前文。仅在副本中排除自身锁，判断应省略调用还是阻断整轮。
  // 编译仍使用完整锁，查询和命中原文都不能回显。
  const wholeNotes = new Set([...rawSnapshotNotes(snapshot)].map(normalized));
  const blockedTerms = [...unknownTerms].filter((term) => {
    if (!wholeNotes.has(term)) return true;
    const literals = new Map(view.protection.literals);
    literals.delete(term);
    const terms = publicTerms(snapshot, view.book, {
      target: input.target, location: view.location, facts: view.facts, protection: { ...view.protection, literals },
    });
    return !terms.has(term);
  });
  const call = calls.find(({ key }) => blockedTerms.some((term) => key.includes(term)));
  if (call) return { code: "locked-material", sourceId: call.sourceId };
}

export function selectionBoundaries(
  snapshot: NarrativeSnapshot,
  selection: TextRange & { readonly chapterId: string },
  options?: { readonly allowMaskedNotes?: boolean },
): SelectionResult {
  const book = locateBook(snapshot);
  return partitionSelection(book, snapshot, selection, options);
}

export function partitionSelection(
  book: BookLocations,
  snapshot: NarrativeSnapshot,
  { chapterId, fromU16, toU16 }: TextRange & { readonly chapterId: string },
  options?: { readonly allowMaskedNotes?: boolean },
): SelectionResult {
  const chapter = orderedChapter(book, chapterId);
  if (chapter === undefined) return { kind: "blocked", diagnostics: [{ code: "target-unavailable", chapterId }] };
  if (!validRange(chapter.document.body, { fromU16, toU16 })) {
    return { kind: "blocked", diagnostics: [{ code: "invalid-range", chapterId }] };
  }
  if (options?.allowMaskedNotes && projectVisibleReviewText(chapter.document.body, { fromU16, toU16 }) === null) {
    return { kind: "blocked", diagnostics: [{ code: "locked-material", chapterId, range: { fromU16, toU16 } }] };
  }
  const scenes = scenesAt(book, chapter);
  if (scenes === null) return { kind: "blocked", diagnostics: [{ code: "unresolved-scene", chapterId }] };
  const cuts = new Set(scenes.map((scene) => scene.fromU16));
  const reveals = [
    ...snapshot.entities.flatMap(({ facts }) => facts.map(({ readerFrom }) => readerFrom)),
    ...invalidFactDiagnostics(book).map(({ evidence }) => evidence?.readerFrom),
  ];
  for (const reveal of reveals) {
    if (reveal?.chapter !== chapterId) continue;
    const quote = pointQuote(reveal);
    if (quote === null) continue;
    for (const range of quarantine(book, chapter, quote)) {
      cuts.add(range.fromU16);
      cuts.add(range.toU16);
    }
  }
  const noteRanges = !options?.allowMaskedNotes ? privateNoteRanges(chapter.document.body) : [];
  for (const nr of noteRanges) {
    cuts.add(nr.fromU16);
    cuts.add(nr.toU16);
  }
  const rawSegments: TextRange[] = [];
  let start = fromU16;
  for (const cut of [...cuts].filter((offset) => fromU16 < offset && offset < toU16).sort((a, b) => a - b)) {
    rawSegments.push({ fromU16: start, toU16: cut });
    start = cut;
  }
  rawSegments.push({ fromU16: start, toU16 });
  const segments = noteRanges.length === 0
    ? rawSegments
    : rawSegments.filter((seg) =>
        !noteRanges.some((nr) => overlaps(nr, seg)) && slice(chapter.document.body, seg).trim().length > 0,
      );
  if (noteRanges.length > 0 && segments.length === 0) {
    return { kind: "blocked", diagnostics: [{ code: "locked-material", chapterId, range: { fromU16, toU16 } }] };
  }
  return { kind: "ready", segments, diagnostics: [] };
}
