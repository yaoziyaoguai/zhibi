import {
  compare, isSingleObservation, onChapter, orderedChapter, overlaps, quoteAt, sameKnownViewer, sceneAt, scenesAt,
  sentenceRanges, slice, validRange, within, type ChapterLocation,
} from "./locations.js";
import { partitionSelection, protectedFragment, protectedRange, protectedText, type visibility } from "./visibility.js";
import { isObservableAction } from "./observations.js";
import type {
  CandidateOrigin, CompileInput, NarrativeDiagnostic, NarrativeQuoteSource, QuoteEvidence, TaskObject, TextRange,
} from "./types.js";

type View = Extract<ReturnType<typeof visibility>, { kind: "ready" }>;

function sameRange(a: TextRange, b: TextRange): boolean {
  return a.fromU16 === b.fromU16 && a.toU16 === b.toU16;
}

function sameEvidence(a: QuoteEvidence, b: QuoteEvidence): boolean {
  return a.ref.chapter === b.ref.chapter && a.fileHashHex === b.fileHashHex &&
    sameRange(a.range, b.range) && a.ref.quote === b.ref.quote;
}

function currentEvidence(view: View, evidence: QuoteEvidence): boolean {
  const current = quoteAt(view.book, evidence.ref);
  return current !== null && sameEvidence(evidence, current);
}

function chapterIssue(view: View, chapter: ChapterLocation, range: TextRange): NarrativeDiagnostic | undefined {
  const { document } = chapter;
  const at = { chapterId: document.id, range };
  const lock = protectedRange(view.protection, document.id, range);
  if (lock !== undefined) return lock;
  const end = onChapter(chapter, range.toU16);
  if (compare(end, view.location.reading) > 0) return { code: "outside-reader-range", ...at };
  const scenes = scenesAt(view.book, chapter);
  if (scenes === null) return { code: "unresolved-scene", ...at };
  if (scenes.some(({ fromU16 }) => range.fromU16 < fromU16 && fromU16 < range.toU16)) {
    return { code: "selection-crosses-boundary", ...at };
  }
  const sourceWorld = sceneAt(scenes, range.fromU16).world;
  if (compare(sourceWorld === null ? end : sourceWorld, view.location.world) > 0) {
    return { code: "outside-world-range", ...at };
  }
  return protectedText(view.protection, slice(document.body, range));
}

export function permittedEvidence(input: CompileInput, view: View, blind: boolean): readonly QuoteEvidence[] {
  const approved: QuoteEvidence[] = [];
  if (!blind) {
    for (const { evidence } of view.facts) {
      if (evidence === null) continue;
      const chapter = orderedChapter(view.book, evidence.ref.chapter)!;
      if (!isSingleObservation(chapter.document.body, evidence.range)) continue;
      if (chapterIssue(view, chapter, evidence.range) === undefined) approved.push(evidence);
    }
  }
  if (input.observations === undefined || input.target.kind === "discussion") return approved;
  const pov = view.location.pov;
  const viewer = pov?.entity === undefined ? undefined : input.snapshot.entities.find((item) => item.id === pov.entity);
  const names = viewer?.name === undefined ? [] : [viewer.name, ...(viewer.aliases ?? [])].filter((name) =>
    !input.snapshot.entities.some((other) => other !== viewer && (other.name === name || other.aliases?.includes(name))));
  for (const observation of input.observations) {
    const { evidence, audience } = observation;
    if (!currentEvidence(view, evidence)) continue;
    const chapter = orderedChapter(view.book, evidence.ref.chapter)!;
    if (!isSingleObservation(chapter.document.body, evidence.range)) continue;
    if (chapterIssue(view, chapter, evidence.range) !== undefined) continue;
    if (audience === "scene") {
      const scenes = scenesAt(view.book, chapter)!;
      if (!sameKnownViewer(sceneAt(scenes, evidence.range.fromU16).pov, view.location.pov)) continue;
    } else if (audience === "inferred") {
      const limited = observation.restricted || (pov !== null && pov.mode !== "omniscient");
      if (!isObservableAction(evidence.ref.quote, { names, limited })) continue;
    }
    approved.push(evidence);
  }
  return approved;
}

export function quoteIssue(view: View, approved: readonly QuoteEvidence[], { evidence }: NarrativeQuoteSource): NarrativeDiagnostic | undefined {
  const chapterId = evidence.ref.chapter;
  const chapter = orderedChapter(view.book, chapterId);
  const at = { chapterId, range: evidence.range };
  if (chapter === undefined) return { code: "unresolved-source", ...at };
  if (!currentEvidence(view, evidence)) return { code: "stale-source", ...at };
  const issue = chapterIssue(view, chapter, evidence.range);
  if (issue !== undefined) return issue;
  if (!approved.some((anchor) => sameEvidence(anchor, evidence))) return { code: "unverified-visibility", ...at };
}

function operationIssue(input: CompileInput, view: View, origin: CandidateOrigin, original?: string): NarrativeDiagnostic | undefined {
  const { chapterId, range } = origin;
  const chapter = orderedChapter(view.book, chapterId);
  const at = { chapterId, range };
  if (chapter === undefined || chapter.document.fileHashHex !== origin.fileHashHex) return { code: "stale-source", ...at };
  if (!validRange(chapter.document.body, range) || (original !== undefined && slice(chapter.document.body, range) !== original)) {
    return { code: "invalid-range", ...at };
  }
  const { target } = input;
  if ((target.kind !== "position" && target.kind !== "chapter") || target.chapterId !== chapterId ||
      (target.kind === "position" && target.offsetU16 !== range.fromU16) ||
      (target.kind === "chapter" && (range.fromU16 !== 0 || range.toU16 !== chapter.document.body.length))) {
    return { code: "target-unavailable", ...at };
  }
  const partition = partitionSelection(view.book, input.snapshot, { ...range, chapterId });
  if (partition.kind === "blocked") return partition.diagnostics[0]!;
  if (partition.segments.length > 1) return { code: "selection-crosses-boundary", ...at };
  return protectedRange(view.protection, chapterId, range);
}

export function objectIssue(input: CompileInput, view: View, approved: readonly QuoteEvidence[], object: TaskObject): NarrativeDiagnostic | undefined {
  const { range, text } = object;
  if (object.kind === "chapter") {
    const issue = operationIssue(input, view, object, text);
    return issue === undefined ? protectedFragment(view.protection, text) : issue;
  }
  if (!validRange(object.body, range) || slice(object.body, range) !== text) return { code: "invalid-range", range };
  if (object.origin !== undefined) {
    const issue = operationIssue(input, view, object.origin);
    if (issue !== undefined) return issue;
  }
  return rawSourceIssue(view, approved, text, input.intent === "discuss" ? undefined : object);
}

// 选区可以止于句号之前。每一次命中都须在候选正文的对应位置保留完整原句。
function stillIntact(candidate: Extract<TaskObject, { kind: "candidate" }>, sentence: string, original: string): boolean {
  for (let at = candidate.text.indexOf(sentence); at >= 0; at = candidate.text.indexOf(sentence, at + 1)) {
    if (!candidate.body.startsWith(original, candidate.range.fromU16 + at)) return false;
  }
  return true;
}

/** 操作对象的保留句仅在该对象内有效，不扩展到对话、其他稿件或工具参数。 */
export function rawSourceIssue(
  view: View,
  approved: readonly QuoteEvidence[],
  text: string,
  candidate?: Extract<TaskObject, { kind: "candidate" }>,
): NarrativeDiagnostic | undefined {
  const origin = candidate?.origin;
  const lock = protectedFragment(view.protection, text);
  if (lock !== undefined) return lock;
  for (const chapter of view.book.orderedEntries) {
    const { body, id } = chapter.document;
    for (const range of sentenceRanges(body)) {
      const original = slice(body, range).trim();
      const sentence = original.replace(/[。！？!?；;.]+$/u, "");
      if (sentence.length < 2 || !text.includes(sentence)) continue;
      if (candidate !== undefined && origin !== undefined && origin.chapterId === id && within(range, origin.range) &&
          (origin.retained === undefined || origin.retained.some((kept) => sameRange(range, kept))) &&
          stillIntact(candidate, sentence, original)) continue;
      const permitted = approved.some((grant) => grant.ref.chapter === id &&
        (within(range, grant.range) || (overlaps(grant.range, range) && grant.ref.quote.includes(sentence))));
      if (permitted) continue;
      const issue = chapterIssue(view, chapter, range);
      return issue === undefined ? { code: "unverified-visibility", chapterId: id, range } : issue;
    }
  }
}
