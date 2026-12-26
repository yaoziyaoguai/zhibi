import type { BookPovSpec } from "@zhibi/book";
import {
  compare, isSingleObservation, observationRanges, onChapter, orderedChapter, overlaps, quoteAt, sameKnownViewer, sceneAt, scenesAt,
  sentenceRanges, slice, validRange, within, type ChapterLocation,
} from "./locations.js";
import {
  normalized, overlapBlocked, partitionSelection, privateNoteRanges, protectedFragment, protectedRange, protectedText,
  projectVisibleReviewText, toolLiteralBlocked, toolTokens, type visibility,
} from "./visibility.js";
import { hasForeignExclusivePerception, isCardlessContinuableStatement, isObservableAction } from "./observations.js";
import type {
  CandidateOrigin, CompileInput, NarrativeDiagnostic, NarrativeQuoteSource, QuoteEvidence, TaskObject, TextRange, VisibleTextProjection,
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

/** 候选取材和查据参数共用场景准入。仅在调用者核对过原文、范围与时点后使用。 */
function observationCheck(input: CompileInput, view: View) {
  const targetPov = view.location.pov;
  const knownEntities = new Set(input.snapshot.entities.map((item) => item.id));
  const isKnownCharacter = (spec: BookPovSpec | null): boolean =>
    spec !== null && spec.mode !== "omniscient" && spec.entity !== undefined && knownEntities.has(spec.entity);
  const viewer = targetPov?.entity === undefined ? undefined : input.snapshot.entities.find((item) => item.id === targetPov.entity);
  const entityNames = viewer?.name === undefined ? [] : [viewer.name, ...(viewer.aliases ?? [])].filter((name) =>
    !input.snapshot.entities.some((other) => other !== viewer && (other.name === name || other.aliases?.includes(name))));
  return (quote: string, sourcePov: BookPovSpec | null, restricted: boolean): boolean => {
    const limitedSource = sourcePov !== null && sourcePov.mode !== "omniscient";
    if (!restricted && targetPov?.mode === "omniscient") {
      // 缺少人物档案的旧书仍只能自动带入能独立核实的外部叙述。
      return !limitedSource || isKnownCharacter(sourcePov) || isCardlessContinuableStatement(quote);
    }
    if (!restricted && sourcePov?.mode === "omniscient" && targetPov === null) return true;
    if (limitedSource) {
      // 章头或段内声明已经划分视角，删除人物卡不等于公开那场戏。
      if (!sameKnownViewer(sourcePov, view.location.pov)) return false;
      const names = sourcePov.mode === "first_person" ? [...entityNames, "我"] : entityNames;
      return !hasForeignExclusivePerception(quote, names);
    }
    if (sourcePov === null && targetPov === null && !restricted) return isCardlessContinuableStatement(quote);
    return isObservableAction(quote, { names: entityNames, limited: true });
  };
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
  const infer = observationCheck(input, view);
  for (const observation of input.observations) {
    const { evidence, audience } = observation;
    if (!currentEvidence(view, evidence)) continue;
    const chapter = orderedChapter(view.book, evidence.ref.chapter)!;
    if (!isSingleObservation(chapter.document.body, evidence.range)) continue;
    if (chapterIssue(view, chapter, evidence.range) !== undefined) continue;
    const scenes = scenesAt(view.book, chapter)!;
    const sourcePov = sceneAt(scenes, evidence.range.fromU16).pov;
    if (audience === "scene") {
      if (!sameKnownViewer(sourcePov, view.location.pov)) continue;
    } else if (audience === "inferred") {
      if (!infer(evidence.ref.quote, sourcePov, observation.restricted)) {
        continue;
      }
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
  const allowMaskedNotes = input.intent === "review";
  const partition = partitionSelection(view.book, input.snapshot, { ...range, chapterId }, { allowMaskedNotes });
  if (partition.kind === "blocked") return partition.diagnostics[0]!;
  if (partition.segments.length > 1) return { code: "selection-crosses-boundary", ...at };
  return protectedRange(view.protection, chapterId, range, { ignorePrivateNotes: allowMaskedNotes });
}

/** 只把实际通过检查的文本交给请求组装，避免组装时回退到带批注的原文。 */
export function objectIssue(
  input: CompileInput, view: View, approved: readonly QuoteEvidence[], object: TaskObject,
): NarrativeDiagnostic | { readonly text: string } {
  const { range } = object;
  if (object.kind === "chapter") {
    const issue = operationIssue(input, view, object, object.text);
    if (issue !== undefined) return issue;
  } else {
    if (!validRange(object.body, range) || slice(object.body, range) !== object.text) return { code: "invalid-range", range };
    if (input.intent !== "review" && privateNoteRanges(object.body).some((note) => overlaps(note, range))) {
      return { code: "locked-material", range };
    }
    if (object.origin !== undefined) {
      const issue = operationIssue(input, view, object.origin);
      if (issue !== undefined) return issue;
    }
  }
  let text = object.text;
  let projection: VisibleTextProjection | undefined;
  if (input.intent === "review") {
    const body = object.kind === "chapter" ? view.book.chapters.get(object.chapterId)!.document.body : object.body;
    const visible = projectVisibleReviewText(body, range);
    if (visible === null) return { code: "locked-material", chapterId: object.kind === "chapter" ? object.chapterId : undefined, range };
    projection = visible;
    text = visible.visibleText;
  }
  if (object.kind === "chapter") return protectedFragment(view.protection, text, view.knownPublicTerms) ?? { text };
  const candidate = input.intent === "discuss" ? undefined : { ...object, text, projection };
  return rawSourceIssue(view, approved, text, candidate) ?? { text };
}

type CheckedCandidate = Extract<TaskObject, { kind: "candidate" }> & { readonly projection?: VisibleTextProjection };

// 选区可以止于句号之前。每一次命中都须在候选正文的对应位置保留完整原句。
function stillIntact(candidate: CheckedCandidate, sentence: string, original: string): boolean {
  for (let at = candidate.text.indexOf(sentence); at >= 0; at = candidate.text.indexOf(sentence, at + 1)) {
    const from = candidate.projection === undefined ? candidate.range.fromU16 + at
      : candidate.projection.toOriginalRange(at, at + sentence.length)?.fromU16;
    if (from === undefined || !candidate.body.startsWith(original, from)) return false;
  }
  return true;
}

/** 操作对象的保留句仅在该对象内有效，不扩展到对话、其他稿件或工具参数。 */
export function rawSourceIssue(
  view: View,
  approved: readonly QuoteEvidence[],
  text: string,
  candidate?: CheckedCandidate,
): NarrativeDiagnostic | undefined {
  return protectedFragment(view.protection, text, view.knownPublicTerms) ?? quotedSentenceIssue(view, approved, text, candidate);
}

function quotedSentenceIssue(
  view: View, approved: readonly QuoteEvidence[], text: string,
  candidate?: CheckedCandidate,
): NarrativeDiagnostic | undefined {
  const origin = candidate?.origin;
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

/** 在发送查据历史前核对回显内容，不以命中本身作为知情证据。缓存只在这次编译内有效。 */
export function toolScreen(input: CompileInput, view: View, approved: readonly QuoteEvidence[], visible: readonly string[]) {
  if (!input.turns?.length) return () => false;
  const keys = [...visible, ...approved.map(({ ref }) => ref.quote)].map(normalized);
  const grounded = (term: string) => keys.some((text) => text.includes(term));
  const infer = observationCheck(input, view);
  const restricted = input.observations?.some((item) => item.audience === "inferred" && item.restricted) ?? false;
  const checked = new Map<string, boolean>();
  const normalizedChapters = new Map<ChapterLocation, string>();
  function bodyKey(chapter: ChapterLocation): string {
    let value = normalizedChapters.get(chapter);
    if (value === undefined) {
      value = normalized(chapter.document.body);
      normalizedChapters.set(chapter, value);
    }
    return value;
  }

  // 预检时工具命中尚未返回。仅当普通词也出现在私密备注里，才查找独立的可见出处。
  function publicTerm(term: string): boolean {
    if (grounded(term)) return true;
    if (input.target.kind === "discussion" || input.omit?.some((id) => id.startsWith("source:")) || !term) return false;
    const prior = checked.get(term);
    if (prior !== undefined) return prior;
    const found = view.book.orderedEntries.some((chapter) => {
      if (!chapter.ordered || !bodyKey(chapter).includes(term)) return false;
      const scenes = scenesAt(view.book, chapter);
      if (scenes === null) return false;
      for (const unit of observationRanges(chapter.document.body)) {
        const quote = slice(chapter.document.body, unit);
        if (normalized(quote).includes(term) && isCardlessContinuableStatement(quote) && chapterIssue(view, chapter, unit) === undefined &&
            infer(quote, sceneAt(scenes, unit.fromU16).pov, restricted)) return true;
      }
      return false;
    });
    checked.set(term, found);
    return found;
  }

  return (query: string, id: string): boolean => {
    if (rawSourceIssue(view, approved, id) || quotedSentenceIssue(view, approved, query)) return false;
    const key = normalized(query);
    if (toolLiteralBlocked(view.protection, query, publicTerm)) return false;
    const tokens = toolTokens(id);
    if (tokens.some((token) => [...view.protection.literals.keys()].some((text) => text.includes(token)))) return false;
    const checkLong = key.length >= 4 && !grounded(key);
    if (!checkLong && !tokens.length) return true;
    return !view.book.orderedEntries.some((chapter) => {
      const body = bodyKey(chapter);
      return tokens.some((token) => body.includes(token)) || (checkLong && overlapBlocked(key, body, publicTerm));
    });
  };
}
