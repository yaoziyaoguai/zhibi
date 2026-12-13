import { createHash } from "node:crypto";
import { resolveBookQuote, type BookChapterDocument, type BookEntityDocument, type BookIndex,
  type BookQuoteHit, type BookRepository, type BookWorkspaceListing } from "@zhibi/book";
import { comparePositions, compile, isObservableAction, observationRanges, privateFragmentCheck, resolvePoint, resolveQuote, selectionBoundaries, viewAt, type CompileResult, type NarrativeDiagnostic,
  type NarrativeSnapshot, type NarrativeSource, type NarrativeTarget, type NarrativeToolTurn,
  type QuoteEvidence, type SceneObservation, type TaskObject } from "@zhibi/narrative";
import { exactSpan, locateSpan, sameCandidate, type AppendTarget, type AuthorPremise, type BriefRevision, type StudioCandidate, type StudioDecision,
  type Polish, type StudioMaterial, type StudioMessage, type StudioOpinion, type StudioPreview, type StudioTaskInput } from "../shared/studio-contract.js";
import { StudioError } from "./studio-input.js";
import { directionBrief, discussionExcerpt, projectPremise, specialistInstructions, visibleCondition, withheldPlans, type SceneChoices } from "./creative-methods.js";
import { changedNarrator, changedSources, checkLock, sceneFilter, type sampleFor } from "./studio-brief.js";
import { withdrawnParts } from "./studio-premises.js";
import { signalLimit } from "./signal-limit.js";

const polish: Record<Polish, string> = {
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
    privateNotes: listing.book.foreshadows.map((item) => item.note),
  } satisfies NarrativeSnapshot;
}

export function evidenceFromHit(hit: BookQuoteHit): QuoteEvidence {
  return { ref: { chapter: hit.chapterId, quote: hit.quote, prefix: hit.prefix, suffix: hit.suffix }, fileHashHex: hit.fileHashHex,
    range: { fromU16: hit.fromU16, toU16: hit.toU16 } };
}

function evidenceKey({ ref, fileHashHex, range }: QuoteEvidence) {
  return `source:${createHash("sha256").update(JSON.stringify([ref.chapter, fileHashHex, range.fromU16, range.toU16, ref.quote])).digest("hex")}`;
}

export async function findSource(index: BookIndex, query: string, materials: readonly StudioMaterial[]) {
  const exact = await index.find({ kind: "text", query });
  if (exact.hits.length || exact.notice !== null || exact.progress.state !== "ready") return exact.hits;

  // 模型有时把几个关键词拼在一次调用里。只拆查已获准原句里的词，实际命中仍须按本轮权限重新编译。
  const parts = [...new Set(query.trim().split(/[\s、，,；;]+/u))].filter(Boolean);
  if (parts.length < 2) return [];
  const quotes = materials.filter((m) => m.key.startsWith("source:") && m.source?.quote === m.text);
  const terms = parts.filter((word) => Array.from(word).length >= 2 && quotes.some((m) => m.text.includes(word)))
    .sort((a, b) => b.length - a.length).slice(0, 4);
  const found = new Map<string, BookQuoteHit>();
  for (const word of terms) {
    const matches = await index.find({ kind: "text", query: word });
    if (matches.notice !== null || matches.progress.state !== "ready") return [];
    for (const hit of matches.hits) {
      const key = evidenceKey(evidenceFromHit(hit));
      if (quotes.some((m) => m.key === key)) found.set(key, hit);
    }
  }
  return [...found.values()];
}

function tailSentences(document: BookChapterDocument, continuation = false): QuoteEvidence[] {
  const eligible: QuoteEvidence[] = [];
  const tail = Math.max(0, document.body.length - 6_000);
  const from = tail === 0 ? 0 : document.body.indexOf("\n", tail) + 1;
  if (tail > 0 && from === 0) return [];
  for (const range of observationRanges(document.body.slice(from))) {
    const start = from + range.fromU16;
    const end = from + range.toU16;
    const quote = document.body.slice(start, end);
    if (quote.trim().length === 0 || quote.length > EXCERPT_CAP) continue;
    const { prefix, suffix } = exactSpan(document.body, start, end);
    const ref = { chapter: document.id, quote, prefix, suffix };
    if (resolveBookQuote(document.body, ref)?.fromU16 !== start) continue;
    eligible.push({ ref, fileHashHex: document.fileHashHex, range: { fromU16: start, toU16: end } });
  }
  if (!continuation) return eligible.slice(-SOURCE_CAP);
  // 兼取近期场面的起因和结果。中段的可见动作与对白单独留位，不被收尾的环境句挤走。
  // 此处只扩充候选池，最终仍以本轮视角、时点、公开范围和作者移除为准。
  if (eligible.length <= 24) return eligible;
  const middle = eligible.slice(8, -16).filter(({ ref }) => isObservableAction(ref.quote)).slice(-SOURCE_CAP);
  return [...eligible.slice(0, 8), ...middle, ...eligible.slice(-16)];
}

async function relatedMentions(index: BookIndex, listing: BookWorkspaceListing, document: BookChapterDocument, instruction: string) {
  const context = `${instruction}\n${document.body.slice(-3_000)}`;
  const relevant = listing.entities.filter((entity) => [entity.name, ...entity.aliases].some((name) => context.includes(name))).slice(0, 4);
  const cutoff = { chapterId: document.id, fileHashHex: document.fileHashHex, offsetU16: document.body.length };
  const found = await Promise.all(relevant.map((entity) => entity.kind === "character"
    ? index.find({ kind: "lastMention", entityId: entity.id, cutoff })
    : index.find({ kind: "text", query: entity.name })));
  return found.flatMap((result) => result.hits.slice(0, 1).map(evidenceFromHit));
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
}

export interface Grounded {
  readonly choices: SceneChoices;
  readonly premises: readonly AuthorPremise[];
  readonly compileResult: CompileResult;
  readonly preview: StudioPreview;
  readonly object: TaskObject | null;
  readonly objectBody: string | null;
}

export async function groundTask(repo: BookRepository, index: BookIndex, input: GroundingInput): Promise<Grounded> {
  const { task, targetCandidate, parents, decisions, history, optionMessage, planning, opinion, strict } = input;
  const listing = repo.list();
  const rawBook = snapshot(repo, listing);
  const target = task.target;
  const sources: NarrativeSource[] = [];
  let choices: SceneChoices = [];
  const observations: SceneObservation[] = [];
  const evidence = new Map<string, QuoteEvidence>();
  const removed = new Set(task.omitted?.map((key) => key.replace(/\|[a-f0-9]{64}$/u, "")));
  const examined = new Set(task.reviewedMaterials);
  const notices = new Set<string>();
  let position: NarrativeTarget = { kind: "discussion" };
  let previous: BookChapterDocument | null = null;
  let official: BookChapterDocument | null = null;
  let object: TaskObject | null = null;
  let segments: ReturnType<typeof exactSpan>[] | undefined;

  function quote(source: QuoteEvidence, role: "context" | "search" | "style-example", required = false) {
    const id = evidenceKey(source);
    if (removed.has(id) || evidence.has(id)) return;
    evidence.set(id, source);
    sources.push({ id, role, evidence: source, required, priority: role === "context" ? 15 : 5 });
    // 作者点名的原句不可无声丢弃，但点名本身不能把他人的内心话变成公开观察。
    if (!strict || examined.has(id)) {
      observations.push({ evidence: source, audience: "inferred", restricted });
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
    position = offsetU16 === undefined ? { kind: "chapter", chapterId: target.chapterId }
      : { kind: "position", chapterId: target.chapterId, offsetU16 };
    const previousIndex = listing.chapters.findIndex((entry) => entry.id === target.chapterId) - 1;
    const entry = listing.chapters[previousIndex];
    if (entry !== undefined) previous = chapterDocument(repo, entry.id);
  }

  const view = viewAt(rawBook, position);
  // 只在本机显示此时已经埋下、尚未回收的伏笔。备注本身不进入取材清单和运行记录。
  const openThreads = task.continuation && view.kind === "ready" ? listing.book.foreshadows.flatMap((thread) => {
    const start = resolvePoint(rawBook, thread.plantedAt);
    if (!start || comparePositions(start, view.reading) > 0 || comparePositions(start, view.world) > 0) return [];
    if (thread.resolvedAt) {
      const end = resolvePoint(rawBook, thread.resolvedAt);
      if (!end || comparePositions(end, view.reading) <= 0 && comparePositions(end, view.world) <= 0) return [];
    }
    return [thread.note];
  }) : [];
  const limited = view.kind === "ready" && view.pov !== null && view.pov.mode !== "omniscient";
  const restricted = limited || task.restricted === true;
  const withheld = withheldPlans(planning, decisions.map(({ option }) => option), task.intent !== "discuss", restricted);
  const premises: AuthorPremise[] = [];
  const blind = task.intent === "review" && task.reviewMode !== "continuity";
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
  const stale = sceneFilter(planning, premises, notices, activeScenes);
  const withdrawn = withdrawnParts([...input.priorPremises, ...(input.brief?.premises ?? [])], effective);
  const excluded = [...withdrawn, ...withheld];
  const current = (text: string) => {
    for (const scene of stale) if (text.includes(scene)) return false;
    if (!excluded.some((part) => text.includes(part))) return true;
    notices.add("关联旧前提或幕后信息的安排已留在本机，请核对本次参考。");
    return false;
  };
  const book = { ...rawBook, privateNotes: [...rawBook.privateNotes, ...input.privateNotes, ...excluded, ...stale] };
  const revisedPremises = input.changedLine || withdrawn.length > 0 || [...removed].some((key) => key.startsWith("author:"));
  const tail = previous && !blind ? tailSentences(previous, task.continuation) : [];
  if (task.pickup !== undefined) {
    const selected = tail.find((item) => evidenceKey(item) === task.pickup);
    if (!selected || removed.has(task.pickup)) throw new StudioError("TARGET_CHANGED", "接续原句已变化或移除，请重新选择起点。");
    quote(selected, "context", true);
  }
  for (const requested of task.sources ?? []) {
    const source = resolveQuote(book, requested);
    if (source === null || source.fileHashHex !== requested.fileHashHex) {
      throw new StudioError("TARGET_CHANGED", "显式选定的原文已有变更或重复，请重新定位。");
    }
    quote(source, "search", true);
  }

  if (task.intent !== "review" || task.reviewMode === "continuity") {
    if (previous !== null) {
      for (const source of tail) quote(source, "context");
      for (const source of await relatedMentions(index, listing, previous, task.instruction)) quote(source, "search");
    }
    if (official !== null && target?.kind === "chapter" && target.cursor !== undefined) {
      for (const source of tailSentences({ ...official, body: official.body.slice(0, target.cursor) })) quote(source, "context");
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
      const isPrivate = privateFragmentCheck(book.privateNotes);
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
    const styleId = task.scene?.styleId ?? official?.styleId ?? previous?.styleId;
    if (styleId !== undefined && styleId !== null) {
      const style = listing.styles.profiles.find((entry) => entry.id === styleId);
      if (style === undefined) notices.add("所选文风档案不可用，可用当前参考继续。");
      else {
        const id = `style:${style.id}`;
        if (!removed.has(id)) sources.push({ id, role: "style", priority: 20,
          text: [...style.directives, ...style.bannedTerms.map((word) => `避免措辞：${word}`)].join("\n") });
        for (const ref of style.examples) {
          const source = resolveQuote(book, ref);
          if (source !== null) quote(source, "style-example");
          else notices.add("一处文风样章原句待复核。");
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
      const portions = selectionBoundaries(book, { chapterId: official.id, fromU16: from, toU16: to });
      if (portions.kind === "blocked") throw new StudioError("TARGET_CHANGED", "选区的视角或揭示位置待复核。");
      if (portions.segments.length > 1) {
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
    sources: sources.filter((item) => !removed.has(evidenceKey(item.evidence))),
  })) }));
  for (const turn of turns ?? []) for (const result of turn.results) for (const source of result.sources) {
    evidence.set(source.id, source.evidence);
    // 工具命中本身不追加观察授权；由本轮复核过的同一条原句提供资格。
  }

  const tools = !blind && !input.finalRound && listing.chapters.length > 0;
  const lookup = tools ? "\n需要核对前文时，用 find_source 查正式原句。每次调用只传原文中连续的一个关键词，不拼接章名、多个词或问题。已有依据足够或查不到新依据时直接作答。" :
    input.finalRound ? "\n查据已结束。现在根据已给出的材料完成任务。查不到的部分保持未知，不要把推测当作前文事实。" : "";
  const compileResult = compile({ snapshot: book, target: position, intent: task.intent,
    system: input.system + lookup + (target?.kind === "append" && previous && task.intent === "draft" ?
      (task.pickup ? "\n第一条【现场原句】是作者指定的接续起点。" : "\n从正式前文最后发生的变化接起。") +
      "引文是上章已经发生的片段，从其后写新的行动，勿复抄或重演。若跨夜或跳时且读者需要定位，用场景变化自然交代时间。沿用叙述者、在场人的身份和物件归属，不要调换说话人或另补一个人顶替原角色。接续前核对物件最后的位置、尚未兑现的约定和期限。改变现状要写出动作，让人物的选择在本章产生具体后果。保留尚无依据揭晓的悬念，区分台词与事实。没有引文支持时可创作新事件，不能说前文已经交代。可慢写或开放结尾。" : "") + specialistInstructions(task) + (task.polish === undefined ? "" : `\n${polish[task.polish]}`),
    instruction: input.correction ? "以本次列出的作者前提为准，重新讨论变化后的安排。" : task.instruction,
    sources, observations, tools,
    ...(turns === undefined ? {} : { turns }), ...(input.budget === undefined ? {} : { budget: input.budget }),
    ...(task.intent === "review" ? { reviewMode: task.reviewMode === "continuity" ? "continuity" : "blind" } : {}),
    omit: [...removed],
  });
  const materials: StudioMaterial[] = [];
  for (const item of compileResult.manifest) {
    if (item.state !== "included" || item.text === undefined || item.role === "instruction" || item.role === "system" || item.role === "tool-query") continue;
    const exact = evidence.get(item.id);
    const origin = book.chapters.find((chapter) => chapter.id === item.chapterId && chapter.fileHashHex === item.fileHashHex);
    const ref = exact !== undefined ? { ...exact.ref, fileHashHex: exact.fileHashHex } : origin !== undefined && item.range !== undefined
      ? (() => {
        const { quote, prefix, suffix } = exactSpan(origin.body, item.range.fromU16, item.range.toU16);
        return { chapter: origin.id, quote, prefix, suffix, fileHashHex: origin.fileHashHex };
      })() : null;
    const title = ref === null ? null : listing.chapters.find((entry) => entry.id === ref.chapter)?.title;
    const removable = !item.id.startsWith("sample:") && (item.role === "context" || item.role === "search" || item.role === "style-example" || item.role === "tool-result" ||
      item.role === "fact" || item.role === "style" || item.role === "premise");
    const hash = createHash("sha256").update(JSON.stringify([item.text, ref?.fileHashHex])).digest("hex");
    const key = item.id.startsWith("source:") ? item.id : `${item.id}|${hash}`;
    const handoff = !task.continuation ? undefined : item.role === "context" ? "tail" : item.role === "fact" ? "fact" : undefined;
    materials.push({ key, ...(handoff && { handoff }), label: item.label !== undefined ? item.label : item.id.startsWith("author:") ? "作者前提" :
      item.id === "keep" ? "必留原句" : item.id.startsWith("brief:") ? "本章约定" : item.id.startsWith("sample:") ? "所选写法" :
      item.id === "signal-minimum" ? "传播时间下限 · 按条件推算" : title !== null && title !== undefined ? `《${title}》原文` :
      item.role === "task-object" ? task.intent === "discuss" ? "本次讨论的选区" : "指定稿件" : item.role === "decision" ? "创作方向" : item.role === "fact" ? "已确认事实" :
      item.role === "history" ? "这条讨论" : item.role === "review" ? "这条审稿意见" : item.role === "premise" ? "讨论前提 · 未记为事实" : "文风资料",
    text: item.text, source: ref, sourceOffset: item.range?.fromU16, removable });
  }
  if (task.polish === "style" && !compileResult.manifest.some((item) => item.state === "included" && (item.role === "style-example" || item.role === "style" && item.text !== ""))) {
    throw new StudioError("NEEDS_REVIEW", "请在取材设置选择有可用要求或样章的文风档案。");
  }
  for (const diagnostic of compileResult.diagnostics) notices.add(description[diagnostic.code]);
  const objectBody = object === null ? null : object.kind === "candidate" ? object.body : official!.body;
  return { object, objectBody, compileResult, premises, choices, preview: { materials, decisions: task.decisions, lenses: task.lenses, notices: [...notices],
    ...(openThreads.length ? { openThreads } : {}),
    blocked: compileResult.kind === "blocked" || segments !== undefined,
    ...(segments === undefined ? {} : { segments }) } };
}
