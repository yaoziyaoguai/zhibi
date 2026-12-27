import { sha256Hex } from "./parse.js";
import type { BookEntitySummary, BookQuoteHit } from "./types.js";

const words = new Intl.Segmenter("zh-Hans", { granularity: "word" });
const SENTENCE_BOUNDARY = /[\r\n\u2028\u2029。！？!?；;]/u;
const LINE_BREAK = /[\r\n\u2028\u2029]/u;
const PRIVATE_NOTE_LINE_MASK = /^[^\S\r\n\u2028\u2029]*%%[^\r\n\u2028\u2029]*/gmu;
const CONTEXT_U16 = 24;
const FRAGMENT_U16 = 1024;
export const MAX_BOOK_TEXT_QUERY_U16 = 1024;

/** 将独占一行的 %% 私密批注等长替换为空格，阻止进入索引与实体提及且保持 UTF-16 偏移不变。 */
export function maskPrivateNoteLines(body: string): string {
  return body.replace(PRIVATE_NOTE_LINE_MASK, (line) => " ".repeat(line.length));
}

interface TextSpan {
  readonly from: number;
  readonly to: number;
}

interface Mention extends TextSpan {
  readonly entities: ReadonlyArray<string>;
}

interface EntityTerm {
  readonly text: string;
  readonly entities: ReadonlyArray<string>;
}

export interface MentionLexicon {
  readonly byInitial: ReadonlyMap<string, ReadonlyArray<EntityTerm>>;
  readonly characterIds: ReadonlySet<string>;
  readonly characterTerms: ReadonlySet<string>;
  readonly hash: string;
}

export function makeMentionLexicon(entities: ReadonlyArray<BookEntitySummary>): MentionLexicon {
  const ownersByTerm = new Map<string, Set<string>>();
  const characterIds = new Set<string>();
  const characterTerms = new Set<string>();
  for (const entity of entities) {
    if (entity.kind === "character") characterIds.add(entity.id);
    for (const value of [entity.name, ...entity.aliases]) {
      const term = value.trim();
      if (term.length === 0) continue;
      let owners = ownersByTerm.get(term);
      if (owners === undefined) {
        owners = new Set();
        ownersByTerm.set(term, owners);
      }
      owners.add(entity.id);
      if (entity.kind === "character") characterTerms.add(term);
    }
  }
  const entries = [...ownersByTerm.entries()]
    .sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)
    .map(([text, owners]) => ({ text, entities: [...owners].sort() }));
  const hash = sha256Hex(Buffer.from(JSON.stringify([process.versions.icu, entries, [...characterIds].sort()])));
  const byInitial = new Map<string, EntityTerm[]>();
  for (const term of entries.sort((a, b) => b.text.length - a.text.length)) {
    const initial = term.text.charAt(0);
    const bucket = byInitial.get(initial);
    if (bucket === undefined) byInitial.set(initial, [term]);
    else bucket.push(term);
  }
  return { byInitial, characterIds, characterTerms, hash };
}

export function wordBoundaries(text: string): ReadonlySet<number> {
  const offsets = new Set<number>();
  for (const { index } of words.segment(text)) offsets.add(index);
  offsets.add(text.length);
  return offsets;
}

export function locateMentions(body: string, lexicon: MentionLexicon): ReadonlyArray<Mention> {
  if (lexicon.byInitial.size === 0) return [];
  const masked = maskPrivateNoteLines(body);
  const boundaries = wordBoundaries(masked);
  const matches: Mention[] = [];
  for (const from of boundaries) {
    const terms = lexicon.byInitial.get(masked.charAt(from));
    if (terms === undefined) continue;
    const term = terms.find(({ text }) => masked.startsWith(text, from) && boundaries.has(from + text.length));
    if (term === undefined) continue;
    const to = from + term.text.length;
    const previous = matches.at(-1);
    if (previous !== undefined && from < previous.to) {
      if (to <= previous.to) continue;
      // 包含的短称谓归长称谓；交叠但互不包含的专名不能归给不同实体之一。
      matches[matches.length - 1] = {
        from: previous.from,
        to,
        entities: [...new Set([...previous.entities, ...term.entities])],
      };
    } else {
      matches.push({ from, to, entities: term.entities });
    }
  }
  return matches;
}

function codePointBoundary(text: string, offset: number, direction: -1 | 1): number {
  const current = text.charCodeAt(offset);
  const previous = text.charCodeAt(offset - 1);
  return current >= 0xdc00 && current <= 0xdfff && previous >= 0xd800 && previous <= 0xdbff
    ? offset + direction
    : offset;
}

function segmentedWords(text: string): string {
  const terms: string[] = [];
  for (const { segment, isWordLike } of words.segment(text)) {
    if (isWordLike) terms.push(segment);
  }
  return terms.join(" ");
}

function literalTokens(text: string): string {
  // 以 Unicode 码点编码片段，补充分词边界不一致的查询，也支持标点和扩展汉字。
  return Array.from(text, (cp) => `u${cp.codePointAt(0)!.toString(16)}`).join(" ");
}

export function* indexFragments(body: string): Generator<TextSpan & { words: string; literal: string }> {
  const masked = maskPrivateNoteLines(body);
  for (let from = 0; from < masked.length;) {
    const next = codePointBoundary(masked, Math.min(masked.length, from + FRAGMENT_U16), 1);
    const to = codePointBoundary(masked, Math.min(masked.length, next + MAX_BOOK_TEXT_QUERY_U16 - 1), 1);
    const fragment = masked.slice(from, to);
    yield { from, to, words: segmentedWords(fragment), literal: literalTokens(fragment) };
    from = next;
  }
}

export function ftsQuery(text: string): string {
  const quote = (phrase: string) => `"${phrase.replaceAll('"', '""')}"`;
  const phrase = segmentedWords(text);
  const literal = `literal:${quote(literalTokens(text))}`;
  return phrase.length === 0 ? literal : `words:${quote(phrase)} OR ${literal}`;
}

function privateNoteRanges(body: string): ReadonlyArray<TextSpan> {
  const ranges: TextSpan[] = [];
  for (const match of body.matchAll(PRIVATE_NOTE_LINE_MASK)) {
    ranges.push({ from: match.index, to: match.index + match[0].length });
  }
  return ranges;
}

export function quoteForSpan(
  source: { readonly id: string; readonly title: string; readonly fileHashHex: string; readonly body: string },
  span: TextSpan,
): BookQuoteHit {
  const { body } = source;
  const masked = maskPrivateNoteLines(body);
  let { from, to } = span;
  while (from > 0 && !SENTENCE_BOUNDARY.test(masked.charAt(from - 1))) from--;
  while (to < masked.length && !SENTENCE_BOUNDARY.test(masked.charAt(to - 1)) && !LINE_BREAK.test(masked.charAt(to))) to++;
  const quote = body.slice(from, to);
  let needsContext = false;
  for (let other = masked.indexOf(quote); other !== -1; other = masked.indexOf(quote, other + 1)) {
    const end = other + quote.length;
    if (other === from || (other > 0 && !SENTENCE_BOUNDARY.test(masked.charAt(other - 1)))) continue;
    if (end < masked.length && !LINE_BREAK.test(masked.charAt(end)) && !SENTENCE_BOUNDARY.test(masked.charAt(end - 1))) continue;
    needsContext = true;
    break;
  }
  // 邻文裁剪到私密批注边界，避免 prefix/suffix 泄漏 %% 内容，同时保持在原始正文中的精确前缀/后缀匹配。
  let prefixStart = Math.max(0, from - CONTEXT_U16);
  let suffixEnd = Math.min(body.length, to + CONTEXT_U16);
  for (const note of privateNoteRanges(body)) {
    if (note.to <= from && note.to > prefixStart) prefixStart = note.to;
    if (note.from >= to && note.from < suffixEnd) {
      suffixEnd = note.from;
      break;
    }
  }
  return {
    chapterId: source.id,
    chapterTitle: source.title,
    fileHashHex: source.fileHashHex,
    fromU16: from,
    toU16: to,
    quote,
    prefix: body.slice(codePointBoundary(body, prefixStart, -1), from),
    suffix: body.slice(to, codePointBoundary(body, suffixEnd, 1)),
    needsContext,
  };
}
