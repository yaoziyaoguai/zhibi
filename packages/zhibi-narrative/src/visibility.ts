import type { BookFact, BookPoint, BookQuoteRef } from "@zhibi/book";
import {
  compare, literalRanges, locateBook, locateTarget, orderedChapter, overlaps, pointAt, quoteAt,
  scenesAt, sentenceRanges, slice, uniqueRange, validRange,
  type BookLocations, type ChapterLocation, type ViewLocation,
} from "./locations.js";
import type {
  NarrativeDiagnostic, NarrativePosition, NarrativeSnapshot, NarrativeTarget, QuoteEvidence, SelectionResult,
  TextRange, ViewResult, VisibleFact,
} from "./types.js";

interface Protection {
  readonly literals: Map<string, NarrativeDiagnostic>;
  readonly ranges: Map<string, { readonly range: TextRange; readonly diagnostic: NarrativeDiagnostic; readonly privateNote?: true }[]>;
}

const PRIVATE_NOTE_LINE_RE = /^[ \t]*%%[^\r\n]*/gmu;
const PRIVATE_NOTE_LINE_STRIP_RE = /^[ \t]*%%[^\r\n]*(?:\r?\n|$)/gmu;

export function privateNoteRanges(body: string): readonly TextRange[] {
  const ranges: TextRange[] = [];
  for (const match of body.matchAll(PRIVATE_NOTE_LINE_RE)) {
    if (match[0].length > 0) {
      ranges.push({ fromU16: match.index, toU16: match.index + match[0].length });
    }
  }
  return ranges;
}

export function stripPrivateNoteLines(text: string): string {
  return text.replace(PRIVATE_NOTE_LINE_STRIP_RE, "");
}

type Visibility = { readonly kind: "blocked"; readonly diagnostics: readonly NarrativeDiagnostic[] } | {
  readonly kind: "ready";
  readonly book: BookLocations;
  readonly location: ViewLocation;
  readonly facts: readonly VisibleFact[];
  readonly protection: Protection;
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

export function protectedFragment(protection: Protection, text: string): NarrativeDiagnostic | undefined {
  const complete = protectedText(protection, text);
  if (complete !== undefined) return complete;
  // 逐条核对被直接引用的短语，避免工具只回显一截受限原句。
  for (const value of text.split(/[“”‘’「」《》：:"\n。！？；]/u)) {
    const fragment = normalized(value);
    if (fragment.length < 2) continue;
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
  for (const literal of protection.literals.keys()) {
    if (parts.some((part) => part.length >= 2 && literal.includes(part) && !isPublic(part))) return true;
    // 防止将受限摘句接在其他关键词后绕过分词。
    if (overlapBlocked(whole, literal, isPublic)) return true;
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

function protectNotes(notes: readonly string[]): Protection {
  const protection: Protection = { literals: new Map(), ranges: new Map() };
  for (const text of notes) protectLiteral(protection, text, { code: "locked-material" });
  return protection;
}

/** 组装讨论摘录前逐项筛查，整条请求仍须独立通过编译。 */
export function privateFragmentCheck(notes: readonly string[]): (text: string) => boolean {
  const protection = protectNotes(notes);
  return (text) => protectedFragment(protection, text) !== undefined;
}

export function visibility(snapshot: NarrativeSnapshot, target: NarrativeTarget): Visibility {
  const book = locateBook(snapshot);
  const location = locateTarget(book, target);
  if ("code" in location) return { kind: "blocked", diagnostics: [location] };
  const diagnostics: NarrativeDiagnostic[] = [];
  const protection = protectNotes(snapshot.privateNotes ?? []);
  const knownPublicTerms = new Set<string>();
  for (const entity of snapshot.entities) {
    if (typeof entity.name === "string") {
      const key = normalized(entity.name);
      if (key.length > 0) knownPublicTerms.add(key);
    }
    if (Array.isArray(entity.aliases)) {
      for (const alias of entity.aliases) {
        if (typeof alias === "string") {
          const key = normalized(alias);
          if (key.length > 0) knownPublicTerms.add(key);
        }
      }
    }
  }
  for (const chapter of snapshot.chapters) {
    if ("title" in chapter && typeof chapter.title === "string") {
      const key = normalized(chapter.title);
      if (key.length > 0) knownPublicTerms.add(key);
    }
  }
  for (const chapter of snapshot.chapters) {
    if (chapter.note !== undefined && chapter.note !== null) {
      protectLiteral(protection, chapter.note, { code: "locked-material", chapterId: chapter.id });
    }
    const noteRanges = privateNoteRanges(chapter.body);
    if (noteRanges.length > 0) {
      const list = protection.ranges.get(chapter.id) ?? [];
      for (const range of noteRanges) {
        const diagnostic: NarrativeDiagnostic = { code: "locked-material", chapterId: chapter.id, range };
        list.push({ range, diagnostic, privateNote: true });
        const rawLine = slice(chapter.body, range);
        const payload = rawLine.replace(/^[ \t]*%%[ \t]*/u, "").trim();
        if (payload.length > 0) {
          // 仅对长度足够且不是公开人名/别名/章名的实质备忘或其分句加入字面量黑名单，
          // 防止“%% 崔掌柜”这类短书签被去掉标点后误杀全书正常人名；该行本身仍由 ranges 硬隔离。
          const payloadKey = normalized(payload);
          if (payloadKey.length >= 6 && !knownPublicTerms.has(payloadKey)) {
            protectLiteral(protection, payload, diagnostic);
          }
          for (const clause of payload.split(/[，,。！？!?；;：:\s]+/u)) {
            const clauseKey = normalized(clause);
            if (clauseKey.length >= 6 && !knownPublicTerms.has(clauseKey)) {
              protectLiteral(protection, clause, diagnostic);
            }
          }
        }
      }
      protection.ranges.set(chapter.id, list);
    }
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
    if (kept.length === candidates.length) break;
    candidates = kept;
  }
  const facts = candidates.map(({ entityId, fact, source }) => ({ entityId, fact, evidence: source }));
  return { kind: "ready", book, location, facts, protection, diagnostics };
}

export function viewAt(snapshot: NarrativeSnapshot, target: NarrativeTarget): ViewResult {
  const view = visibility(snapshot, target);
  if (view.kind === "blocked") return view;
  const { reading, world, pov } = view.location;
  return { kind: "ready", reading, world, pov, facts: view.facts, diagnostics: view.diagnostics };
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
  if (noteRanges.length > 0) {
    for (const nr of noteRanges) {
      cuts.add(nr.fromU16);
      cuts.add(nr.toU16);
      if (chapter.document.body[nr.toU16] === "\n") cuts.add(nr.toU16 + 1);
    }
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
