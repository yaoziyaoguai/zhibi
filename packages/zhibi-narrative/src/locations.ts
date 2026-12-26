import type { BookDiagnosticEntry, BookPoint, BookPovSpec, BookQuoteRef } from "@zhibi/book";
import { postedHeading } from "./observations.js";
import type {
  NarrativeChapter, NarrativeDiagnostic, NarrativePosition, NarrativeSnapshot, NarrativeTarget, QuoteEvidence, TextRange,
} from "./types.js";

export interface ChapterLocation {
  readonly document: NarrativeChapter;
  readonly volumeIndex: number;
  readonly ordered: boolean;
}

export interface BookLocations {
  readonly chapters: ReadonlyMap<string, ChapterLocation>;
  readonly volumes: ReadonlyMap<string, number>;
  readonly orderedEntries: readonly ChapterLocation[];
  readonly diagnostics: readonly BookDiagnosticEntry[];
}

export function locateBook(snapshot: NarrativeSnapshot): BookLocations {
  function duplicates<T>(items: readonly T[]): Set<T> {
    const seen = new Set<T>();
    const repeated = new Set<T>();
    for (const item of items) {
      if (seen.has(item)) repeated.add(item);
      else seen.add(item);
    }
    return repeated;
  }
  const volumeIds = duplicates(snapshot.volumes.map(({ id }) => id));
  const volumeIndices = duplicates(snapshot.volumes.map(({ index }) => index));
  const volumes = new Map(snapshot.volumes
    .filter(({ id, index }) => !volumeIds.has(id) && !volumeIndices.has(index))
    .map(({ id, index }) => [id, index] as const));
  const diagnostics = [...new Map([
    ...snapshot.diagnostics,
    ...snapshot.chapters.flatMap(({ diagnostics }) => diagnostics === undefined ? [] : diagnostics),
    ...snapshot.entities.flatMap(({ diagnostics }) => diagnostics === undefined ? [] : diagnostics),
  ].map((entry) => [JSON.stringify(entry), entry])).values()];
  const chapterIds = new Set([
    ...duplicates(snapshot.chapters.map(({ id }) => id)),
    ...diagnostics.flatMap((d) => d.code === "DUPLICATE_CHAPTER_ID" && d.chapterId !== undefined ? [d.chapterId] : []),
  ]);
  const orders = duplicates(snapshot.chapters.map(({ volumeId, order }) => JSON.stringify([volumeId, order])));
  const orderedEntries = snapshot.chapters.flatMap((document): ChapterLocation[] => {
    const volumeIndex = volumes.get(document.volumeId);
    if (volumeIndex === undefined) return [];
    return [{
      document,
      volumeIndex,
      ordered: !chapterIds.has(document.id) && !document.hasOrderConflict &&
        !orders.has(JSON.stringify([document.volumeId, document.order])),
    }];
  }).sort((a, b) => a.volumeIndex - b.volumeIndex || a.document.order - b.document.order);
  const chapters = new Map(orderedEntries.filter(({ document }) => !chapterIds.has(document.id))
    .map((chapter) => [chapter.document.id, chapter]));
  return { chapters, volumes, orderedEntries, diagnostics };
}

export function orderedChapter(book: BookLocations, id: string): ChapterLocation | undefined {
  const chapter = book.chapters.get(id);
  return chapter?.ordered ? chapter : undefined;
}

export function onChapter(chapter: ChapterLocation, offsetU16: number): NarrativePosition {
  return { volumeIndex: chapter.volumeIndex, chapterOrder: chapter.document.order, chapterId: chapter.document.id, offsetU16 };
}

export function compare(a: NarrativePosition, b: NarrativePosition): number {
  const orderA = a.chapterOrder === null ? Infinity : a.chapterOrder;
  const orderB = b.chapterOrder === null ? Infinity : b.chapterOrder;
  return a.volumeIndex - b.volumeIndex || (orderA === orderB ? a.offsetU16 - b.offsetU16 : orderA < orderB ? -1 : 1);
}

function validOffset(body: string, offset: number): boolean {
  if (!Number.isInteger(offset) || offset < 0 || offset > body.length) return false;
  const at = body.charCodeAt(offset);
  const before = body.charCodeAt(offset - 1);
  return !(at >= 0xdc00 && at <= 0xdfff && before >= 0xd800 && before <= 0xdbff);
}

export function validRange(body: string, { fromU16, toU16 }: TextRange): boolean {
  return fromU16 <= toU16 && validOffset(body, fromU16) && validOffset(body, toU16);
}

export function within(inner: TextRange, outer: TextRange): boolean {
  return outer.fromU16 <= inner.fromU16 && inner.toU16 <= outer.toU16;
}

export function overlaps(a: TextRange, b: TextRange): boolean {
  return a.fromU16 < b.toU16 && b.fromU16 < a.toU16;
}

export function slice(body: string, range: TextRange): string {
  return body.slice(range.fromU16, range.toU16);
}

export function* literalRanges(body: string, quote: string): Generator<TextRange> {
  if (quote.length === 0) return;
  for (let from = body.indexOf(quote); from !== -1; from = body.indexOf(quote, from + 1)) {
    const range = { fromU16: from, toU16: from + quote.length };
    if (validRange(body, range)) yield range;
  }
}

export function uniqueRange(body: string, { quote, prefix, suffix }: Omit<BookQuoteRef, "chapter">): TextRange | null {
  let exact: TextRange | null = null;
  for (const range of literalRanges(body, quote)) {
    if (prefix !== undefined && (range.fromU16 < prefix.length || !body.startsWith(prefix, range.fromU16 - prefix.length))) continue;
    if (suffix !== undefined && !body.startsWith(suffix, range.toU16)) continue;
    if (exact !== null) return null;
    exact = range;
  }
  return exact;
}

export function quoteAt(book: BookLocations, ref: BookQuoteRef): QuoteEvidence | null {
  const chapter = orderedChapter(book, ref.chapter);
  if (chapter === undefined) return null;
  const range = uniqueRange(chapter.document.body, ref);
  return range === null ? null : { ref, fileHashHex: chapter.document.fileHashHex, range };
}

export function pointAt(book: BookLocations, point: BookPoint): NarrativePosition | null {
  const chapter = orderedChapter(book, point.chapter);
  if (chapter === undefined) return null;
  if ("edge" in point) return onChapter(chapter, point.edge === "start" ? 0 : chapter.document.body.length);
  const range = uniqueRange(chapter.document.body, { quote: point.after, prefix: point.prefix, suffix: point.suffix });
  return range === null ? null : onChapter(chapter, range.toU16);
}

export function resolveQuote(snapshot: NarrativeSnapshot, ref: BookQuoteRef): QuoteEvidence | null {
  return quoteAt(locateBook(snapshot), ref);
}

export function resolvePoint(snapshot: NarrativeSnapshot, point: BookPoint): NarrativePosition | null {
  return pointAt(locateBook(snapshot), point);
}

export interface Scene {
  readonly chapterId: string;
  readonly fromU16: number;
  readonly pov: BookPovSpec | null;
  readonly world: NarrativePosition | null;
}

export function scenesAt(book: BookLocations, chapter: ChapterLocation): readonly Scene[] | null {
  const { document } = chapter;
  if (book.diagnostics.some((d) => d.chapterId === document.id && (d.code === "INVALID_POV_CHANGE" || d.code === "INVALID_WORLD_AS_OF"))) {
    return null;
  }
  const headerWorld = document.worldAsOf === null ? null : pointAt(book, document.worldAsOf);
  if (document.worldAsOf !== null && headerWorld === null) return null;
  const scenes: Scene[] = [{ chapterId: document.id, fromU16: 0, pov: document.pov, world: headerWorld }];
  const starts = new Set<number>();
  for (const change of document.povChanges) {
    if (change.at.chapter !== document.id) return null;
    const at = pointAt(book, change.at);
    const world = change.worldAsOf === undefined ? headerWorld : pointAt(book, change.worldAsOf);
    if (at === null || starts.has(at.offsetU16) || (change.worldAsOf !== undefined && world === null)) return null;
    starts.add(at.offsetU16);
    scenes.push({ chapterId: document.id, fromU16: at.offsetU16, pov: change.pov, world });
  }
  // 章首切换合法，且覆盖章头默认值。
  return scenes.sort((a, b) => a.fromU16 - b.fromU16);
}

export function sceneAt(scenes: readonly Scene[], offset: number): Scene {
  return scenes.findLast(({ fromU16 }) => fromU16 <= offset)!;
}

export function sameKnownViewer(a: BookPovSpec | null, b: BookPovSpec | null): boolean {
  if (a === null || b === null) return false;
  if (a.mode === "omniscient" || b.mode === "omniscient") return a.mode === b.mode;
  return a.entity !== undefined && a.entity === b.entity;
}

export interface ViewLocation {
  readonly reading: NarrativePosition;
  readonly world: NarrativePosition;
  readonly pov: BookPovSpec | null;
}

const BOOK_ORIGIN: NarrativePosition = { volumeIndex: -1, chapterOrder: null, chapterId: null, offsetU16: 0 };

export function locateTarget(book: BookLocations, target: NarrativeTarget): ViewLocation | NarrativeDiagnostic {
  switch (target.kind) {
    case "discussion": {
      const last = book.orderedEntries.at(-1);
      if (last !== undefined && !last.ordered) return { code: "ambiguous-order", chapterId: last.document.id };
      const end = last === undefined ? BOOK_ORIGIN : onChapter(last, last.document.body.length);
      return { reading: end, world: end, pov: null };
    }
    case "new": {
      const volumeIndex = book.volumes.get(target.volumeId);
      if (volumeIndex === undefined) return { code: "target-unavailable" };
      const last = book.orderedEntries.findLast((chapter) => chapter.volumeIndex <= volumeIndex);
      if (last !== undefined && !last.ordered) return { code: "ambiguous-order", chapterId: last.document.id };
      const reading: NarrativePosition = { volumeIndex, chapterOrder: null, chapterId: null, offsetU16: 0 };
      const world = target.worldAsOf === null ? reading : pointAt(book, target.worldAsOf);
      if (world === null) return { code: "unresolved-point", chapterId: target.worldAsOf!.chapter };
      return { reading, world, pov: target.pov };
    }
    case "chapter":
    case "position": {
      const chapter = orderedChapter(book, target.chapterId);
      if (chapter === undefined) {
        return { code: book.chapters.has(target.chapterId) ? "ambiguous-order" : "target-unavailable", chapterId: target.chapterId };
      }
      const offset = target.kind === "position" ? target.offsetU16 : 0;
      if (!validOffset(chapter.document.body, offset)) return { code: "invalid-range", chapterId: target.chapterId };
      const scenes = scenesAt(book, chapter);
      if (scenes === null) return { code: "unresolved-scene", chapterId: target.chapterId };
      const scene = sceneAt(scenes, offset);
      let reading = onChapter(chapter, offset);
      if (target.kind === "chapter") {
        const previous = book.orderedEntries.findLast((candidate) => compare(onChapter(candidate, 0), reading) < 0);
        if (previous !== undefined && !previous.ordered) return { code: "ambiguous-order", chapterId: previous.document.id };
        reading = previous === undefined ? BOOK_ORIGIN : onChapter(previous, previous.document.body.length);
      }
      return { reading, world: scene.world === null ? reading : scene.world, pov: scene.pov };
    }
  }
}

const LINE_BREAK = /[\r\n\u2028\u2029]/u;

export function* sentenceRanges(body: string): Generator<TextRange> {
  let fromU16 = 0;
  // 句末的引号和括号属于本句，避免把右引号当作独立现场材料。
  for (const match of body.matchAll(/\r\n|[\r\n\u2028\u2029]|(?:[。！？!?；;]+|\.(?=[\s”’」』）】]|$))[”’」』）】]*/gu)) {
    const toU16 = LINE_BREAK.test(match[0]) ? match.index : match.index + match[0].length;
    if (fromU16 < toU16) yield { fromU16, toU16 };
    fromU16 = match.index + match[0].length;
  }
  if (fromU16 < body.length) yield { fromU16, toU16: body.length };
}

// 可见性要连同引语的引入语一起判断。句中的私念不能靠第二个句号变成独立的现场动作。
// 匹配保留句和受限原文仍逐句进行，不扩大稿件的修改授权。
export function* observationRanges(body: string): Generator<TextRange> {
  const closing = new Map([["“", "”"], ["「", "」"], ["『", "』"], ["‘", "’"], ['"', '"']]);
  const stack: string[] = [];
  let start: number | undefined;
  let posted = false;
  for (const unit of sentenceRanges(body)) {
    if (start === undefined) {
      start = unit.fromU16;
      posted = postedHeading.test(slice(body, unit).trimStart());
    }
    for (const mark of slice(body, unit).match(/[“”「」『』‘’"]/gu) ?? []) {
      if (mark === stack.at(-1)) stack.pop();
      else {
        const end = closing.get(mark);
        if (end) stack.push(end);
      }
    }
    // 换行不能解除引语的可见性限制。标牌上分号分隔的数值也须连同出处整组核对。
    if (stack.length) continue;
    if (posted && /[；;]/u.test(body[unit.toU16 - 1]!) && unit.toU16 < body.length && !LINE_BREAK.test(body[unit.toU16]!)) continue;
    yield { fromU16: start, toU16: unit.toU16 };
    start = undefined;
  }
}

export function isSingleObservation(body: string, range: TextRange): boolean {
  const selected = slice(body, range);
  const text = selected.trim();
  if (!text || LINE_BREAK.test(selected)) return false;
  const start = range.fromU16 + selected.length - selected.trimStart().length;
  for (const unit of observationRanges(body)) {
    if (unit.toU16 <= start) continue;
    const sentence = slice(body, unit);
    return sentence.trim() === text && unit.fromU16 + sentence.length - sentence.trimStart().length === start;
  }
  return false;
}
