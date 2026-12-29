import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useReducer,
  useRef,
  type KeyboardEvent,
  type MouseEvent,
  type PointerEvent,
  type RefObject,
} from "react";
import type {
  BookEntitySummary,
  BookForeshadow,
  BookPoint,
  BookQuoteRef,
  BookWorkspaceListing,
  WorkspacePortClient,
} from "@zhibi/book/client";
import { sentenceRanges } from "@zhibi/narrative";
import {
  exactSpan,
  locateSpan,
  type ExactSpan,
  type HookArchetype,
  type PacingPhase,
} from "../shared/studio-contract.js";
import { analyzeNarrativeRetention } from "../shared/prose-quality.js";
import type { StudioSource } from "./StudioNotes.js";
import { errorMessage } from "./chapter-session.js";
import "./studio-impact.css";

interface Anchor {
  readonly ref: BookQuoteRef;
  readonly reason: string;
  readonly mention: boolean;
  readonly hash?: string;
  readonly term?: string;
}

export interface Impact {
  readonly source: StudioSource;
  readonly reason: string;
  readonly direct: boolean;
  readonly paragraph: number;
}

export interface ImpactGroup {
  readonly chapter: string;
  readonly title: string;
  readonly rows: readonly Impact[];
}

export interface ImpactReport {
  readonly groups: readonly ImpactGroup[];
  readonly last: Impact | null;
  readonly notices: readonly string[];
}

export interface StudioImpactProps {
  readonly client: WorkspacePortClient;
  readonly listing: BookWorkspaceListing;
  readonly onOpenSource: (source: StudioSource, instruction?: string) => void;
  readonly initialEntityId?: string;
  readonly initialQuote?: string;
}

export interface ImpactInitialContext {
  readonly choice: string;
  readonly term: string;
  readonly source: "entity" | "quote" | "empty";
}

export type ImpactModalTab = "impact" | "radar";

export interface RadarForeshadowDebt {
  readonly id: string;
  readonly anchorLabel: string;
  readonly plantedChapterId: string;
  readonly plantedIndex: number;
  readonly chaptersElapsed: number;
  readonly overdue: boolean;
}

export interface RadarCharacterAbsence {
  readonly entityId: string;
  readonly name: string;
  readonly totalMentions: number;
  readonly lastChapterId: string | null;
  readonly lastChapterTitle: string | null;
  readonly absentChapters: number;
  readonly warning: boolean;
}

export interface RadarChapterRhythm {
  readonly chapterId: string;
  readonly title: string;
  readonly orderLabel: string;
  readonly charCount: number;
  readonly dialogueChars: number;
  readonly dialogueRatio: number;
  readonly hookTier: "strong" | "moderate" | "flat" | "empty";
  readonly hookArchetype?: HookArchetype;
  readonly hookTag: string;
  readonly hookLabel: string;
  readonly pacingPhase: PacingPhase;
  readonly tailSource: StudioSource | null;
}

export interface RadarRhythmAlert {
  readonly id: string;
  readonly kind: "suppress_streak" | "flat_streak";
  readonly count: number;
  readonly fromChapterId: string;
  readonly toChapterId: string;
  readonly rangeLabel: string;
  readonly message: string;
  readonly jumpSource: StudioSource | null;
}

export interface BookRadarReport {
  readonly totalChapters: number;
  readonly openForeshadows: readonly RadarForeshadowDebt[];
  readonly overdueForeshadowCount: number;
  readonly characterAbsences: readonly RadarCharacterAbsence[];
  readonly chapterRhythms: readonly RadarChapterRhythm[];
  readonly maxChapterChars: number;
  readonly strongHookCount: number;
  readonly flatEndingCount: number;
  readonly maxSuppressStreak: number;
  readonly maxFlatEndingStreak: number;
  readonly rhythmAlerts: readonly RadarRhythmAlert[];
}

export interface ImpactModalState {
  readonly open: boolean;
  readonly activeTab: ImpactModalTab;
  readonly bookScopeKey: string;
  readonly choice: string;
  readonly term: string;
  readonly proposal: string;
  readonly prefillSource: "entity" | "quote" | "empty";
  readonly result: ImpactReport | null;
  readonly busy: boolean;
  readonly error: string | null;
  readonly revealThreadNote: boolean;
  readonly radar: BookRadarReport | null;
  readonly radarBusy: boolean;
  readonly radarError: string | null;
}

export type ImpactModalAction =
  | {
      readonly type: "open";
      readonly bookScopeKey: string;
      readonly listing: Pick<BookWorkspaceListing, "entities">;
      readonly initialEntityId?: string;
      readonly initialQuote?: string;
    }
  | { readonly type: "close" }
  | { readonly type: "switchBook"; readonly bookScopeKey: string }
  | { readonly type: "setTab"; readonly tab: ImpactModalTab }
  | { readonly type: "setChoice"; readonly choice: string }
  | { readonly type: "setTerm"; readonly term: string }
  | { readonly type: "setProposal"; readonly proposal: string }
  | { readonly type: "pickQuick"; readonly choice: string }
  | { readonly type: "traceStart" }
  | { readonly type: "traceSuccess"; readonly result: ImpactReport }
  | { readonly type: "traceError"; readonly error: string }
  | { readonly type: "radarStart" }
  | { readonly type: "radarSuccess"; readonly report: BookRadarReport }
  | { readonly type: "radarError"; readonly error: string }
  | { readonly type: "toggleThreadNote" };

export interface ImpactQuickEntity {
  readonly id: string;
  readonly choice: string;
  readonly kindLabel: string;
  readonly name: string;
  readonly isCharacter: boolean;
}

export interface ImpactQuickThread {
  readonly id: string;
  readonly choice: string;
  readonly statusLabel: "待回收" | "已回收";
  readonly label: string;
}

export interface ImpactQuickPicks {
  readonly entities: readonly ImpactQuickEntity[];
  readonly threads: readonly ImpactQuickThread[];
  readonly hiddenCount: number;
}

export interface FocusableElementLike {
  readonly isConnected?: boolean;
  readonly disabled?: boolean;
  closest?(selector: string): unknown;
  focus(): void;
}

export type ImpactDialogKeyAction =
  | { readonly kind: "close"; readonly restoreFocus: true }
  | { readonly kind: "focusFirst" }
  | { readonly kind: "focusLast" }
  | { readonly kind: "focusDialog" }
  | { readonly kind: "noop" };

export const MAX_QUICK_ENTITIES = 8;
export const MAX_QUICK_THREADS = 6;

const ENTITY_KIND_LABELS = new Map<string, string>([
  ["character", "人物"],
  ["place", "地点"],
  ["location", "地点"],
  ["item", "物件"],
  ["object", "物件"],
  ["artifact", "物件"],
  ["faction", "势力"],
  ["organization", "势力"],
  ["group", "势力"],
  ["concept", "设定"],
  ["rule", "设定"],
  ["system", "设定"],
]);

const FOCUSABLE_SELECTOR = [
  "button:not([disabled])",
  "select:not([disabled])",
  "input:not([disabled])",
  "textarea:not([disabled])",
  "a[href]",
  '[tabindex]:not([tabindex="-1"])',
].join(", ");

export function buildImpactBookScopeKey(listing: Pick<BookWorkspaceListing, "mountId" | "book">): string {
  return `${listing.mountId}\0${listing.book.id}`;
}

export function impactEntityKindLabel(kind: string | null | undefined): string {
  const trimmed = typeof kind === "string" ? kind.trim() : "";
  if (trimmed === "") return "设定";
  return ENTITY_KIND_LABELS.get(trimmed.toLowerCase()) ?? trimmed;
}

function truncateCodePoints(text: string, maxChars: number): string {
  const collapsed = text.replace(/\s+/gu, " ").trim();
  if (collapsed === "") return "";
  const chars = Array.from(collapsed);
  if (chars.length <= maxChars) return collapsed;
  return `${chars.slice(0, maxChars).join("")}…`;
}

export function normalizeImpactQuote(quote: string | undefined, maxCodeUnits = 1024): string {
  if (typeof quote !== "string") return "";
  // 多行选区优先取首条非空行，避免拼接跨段正文导致本机精确检索失效。
  const firstLine = quote
    .split(/\r?\n/u)
    .map((line) => line.trim())
    .find((line) => line.length > 0);
  if (firstLine === undefined) return "";
  if (firstLine.length <= maxCodeUnits) return firstLine;
  let out = "";
  for (const ch of firstLine) {
    if (out.length + ch.length > maxCodeUnits) break;
    out += ch;
  }
  return out;
}

export function resolveImpactInitialContext(
  listing: Pick<BookWorkspaceListing, "entities">,
  initialEntityId?: string,
  initialQuote?: string,
): ImpactInitialContext {
  const entityId = typeof initialEntityId === "string" ? initialEntityId.trim() : "";
  if (entityId !== "" && listing.entities.some((item) => item.id === entityId)) {
    return { choice: `entity:${entityId}`, term: "", source: "entity" };
  }
  const quote = normalizeImpactQuote(initialQuote);
  if (quote !== "") {
    return { choice: "", term: quote, source: "quote" };
  }
  return { choice: "", term: "", source: "empty" };
}

// 仅接收公开锚点与状态字段，从类型层阻断私密 note 流入快捷入口与下拉标签。
export function formatForeshadowQuickLabel(
  line: Pick<BookForeshadow, "id" | "plantedAt" | "resolvedAt">,
  chapterTitleMap: ReadonlyMap<string, string>,
): string {
  const title = chapterTitleMap.get(line.plantedAt.chapter);
  const chapterLabel = title !== undefined ? `《${title}》` : line.plantedAt.chapter;
  if ("edge" in line.plantedAt) {
    return `${chapterLabel}${line.plantedAt.edge === "start" ? "章首" : "章末"}`;
  }
  const excerpt = truncateCodePoints(line.plantedAt.after, 12);
  return excerpt === "" ? `${chapterLabel}原句处` : `${chapterLabel}「${excerpt}」`;
}

export function formatForeshadowOptionLabel(
  line: Pick<BookForeshadow, "id" | "plantedAt" | "resolvedAt">,
  index: number,
  chapterTitleMap: ReadonlyMap<string, string>,
): string {
  const status = line.resolvedAt === undefined ? "待回收" : "已回收";
  const anchor = formatForeshadowQuickLabel(line, chapterTitleMap);
  return `伏笔 ${index + 1} · ${anchor}（${status}）`;
}

export function selectImpactQuickPicks(
  listing: Pick<BookWorkspaceListing, "chapters" | "entities" | "book">,
  currentChoice: string,
): ImpactQuickPicks {
  const chapterTitleMap = new Map(listing.chapters.map((chapter) => [chapter.id, chapter.title]));

  const orderedEntities: BookEntitySummary[] = [
    ...listing.entities.filter((item) => item.kind?.trim().toLowerCase() === "character"),
    ...listing.entities.filter((item) => item.kind?.trim().toLowerCase() !== "character"),
  ];
  const pickedEntities = orderedEntities.slice(0, MAX_QUICK_ENTITIES);
  if (currentChoice.startsWith("entity:")) {
    const activeId = currentChoice.slice("entity:".length);
    if (!pickedEntities.some((item) => item.id === activeId)) {
      const found = orderedEntities.find((item) => item.id === activeId);
      if (found !== undefined) {
        if (pickedEntities.length >= MAX_QUICK_ENTITIES) pickedEntities[pickedEntities.length - 1] = found;
        else pickedEntities.push(found);
      }
    }
  }

  const indexedThreads = listing.book.foreshadows.map((line, index) => ({ line, index }));
  const orderedThreads = [
    ...indexedThreads.filter(({ line }) => line.resolvedAt === undefined),
    ...indexedThreads.filter(({ line }) => line.resolvedAt !== undefined),
  ];
  const pickedThreads = orderedThreads.slice(0, MAX_QUICK_THREADS);
  if (currentChoice.startsWith("thread:")) {
    const activeId = currentChoice.slice("thread:".length);
    if (!pickedThreads.some(({ line }) => line.id === activeId)) {
      const found = orderedThreads.find(({ line }) => line.id === activeId);
      if (found !== undefined) {
        if (pickedThreads.length >= MAX_QUICK_THREADS) pickedThreads[pickedThreads.length - 1] = found;
        else pickedThreads.push(found);
      }
    }
  }

  return {
    entities: pickedEntities.map((entity) => ({
      id: entity.id,
      choice: `entity:${entity.id}`,
      kindLabel: impactEntityKindLabel(entity.kind),
      name: entity.name,
      isCharacter: entity.kind?.trim().toLowerCase() === "character",
    })),
    threads: pickedThreads.map(({ line }) => ({
      id: line.id,
      choice: `thread:${line.id}`,
      statusLabel: line.resolvedAt === undefined ? "待回收" : "已回收",
      label: formatForeshadowQuickLabel(line, chapterTitleMap),
    })),
    hiddenCount:
      Math.max(0, listing.entities.length - pickedEntities.length) +
      Math.max(0, listing.book.foreshadows.length - pickedThreads.length),
  };
}

export function buildImpactRevisionInstruction(
  listing: Pick<BookWorkspaceListing, "entities">,
  choice: string,
  term: string,
  proposal: string,
): string {
  const entity = listing.entities.find((item) => `entity:${item.id}` === choice);
  const subject = choice === "" ? term.trim() : entity === undefined ? "这条伏笔" : entity.name;
  // 预演可以看私有备注和相邻线索，返修只带作者的改动要求和明确选中的操作对象。
  return `拟将「${subject}」改为「${proposal.trim()}」。只调整选中的原句，不改其他地方。`;
}

export function createImpactModalState(bookScopeKey: string): ImpactModalState {
  return {
    open: false,
    activeTab: "impact",
    bookScopeKey,
    choice: "",
    term: "",
    proposal: "",
    prefillSource: "empty",
    result: null,
    busy: false,
    error: null,
    revealThreadNote: false,
    radar: null,
    radarBusy: false,
    radarError: null,
  };
}

export function impactModalReducer(state: ImpactModalState, action: ImpactModalAction): ImpactModalState {
  switch (action.type) {
    case "open": {
      const initial = resolveImpactInitialContext(action.listing, action.initialEntityId, action.initialQuote);
      return {
        open: true,
        activeTab: "impact",
        bookScopeKey: action.bookScopeKey,
        choice: initial.choice,
        term: initial.term,
        proposal: "",
        prefillSource: initial.source,
        result: null,
        busy: false,
        error: null,
        revealThreadNote: false,
        radar: null,
        radarBusy: false,
        radarError: null,
      };
    }
    case "close":
      return createImpactModalState(state.bookScopeKey);
    case "switchBook":
      return state.bookScopeKey === action.bookScopeKey ? state : createImpactModalState(action.bookScopeKey);
    case "setTab":
      return { ...state, activeTab: action.tab };
    case "setChoice":
      return {
        ...state,
        choice: action.choice,
        prefillSource: "empty",
        result: null,
        error: null,
        revealThreadNote: false,
      };
    case "setTerm":
      return {
        ...state,
        term: action.term,
        prefillSource: "empty",
        result: null,
        error: null,
      };
    case "setProposal":
      return { ...state, proposal: action.proposal };
    case "pickQuick":
      return {
        ...state,
        choice: action.choice,
        term: "",
        prefillSource: "empty",
        result: null,
        error: null,
        busy: true,
        revealThreadNote: false,
      };
    case "traceStart":
      return { ...state, prefillSource: "empty", result: null, error: null, busy: true };
    case "traceSuccess":
      return { ...state, result: action.result, error: null, busy: false };
    case "traceError":
      return { ...state, result: null, error: action.error, busy: false };
    case "radarStart":
      return { ...state, radarBusy: true, radarError: null };
    case "radarSuccess":
      return { ...state, radar: action.report, radarBusy: false, radarError: null };
    case "radarError":
      return { ...state, radarBusy: false, radarError: action.error };
    case "toggleThreadNote":
      return { ...state, revealThreadNote: !state.revealThreadNote };
  }
}

export function resolveImpactReturnFocusTarget<T extends FocusableElementLike>(
  openedBy: T | null,
  trigger: T | null,
): T | null {
  const isAvailable = (el: T | null): el is T =>
    el !== null &&
    el.isConnected !== false &&
    el.disabled !== true &&
    (typeof el.closest !== "function" || el.closest("[hidden]") === null);
  if (isAvailable(openedBy)) return openedBy;
  if (isAvailable(trigger)) return trigger;
  return null;
}

export function resolveImpactDialogKeyAction(
  key: string,
  shiftKey: boolean,
  focus: {
    readonly count: number;
    readonly activeIndex: number;
    readonly activeIsDialog: boolean;
    readonly activeInsideDialog: boolean;
  },
): ImpactDialogKeyAction {
  if (key === "Escape") return { kind: "close", restoreFocus: true };
  if (key !== "Tab") return { kind: "noop" };
  if (focus.count <= 0) return { kind: "focusDialog" };
  if (shiftKey) {
    if (focus.activeIndex === 0 || focus.activeIsDialog || !focus.activeInsideDialog) {
      return { kind: "focusLast" };
    }
    return { kind: "noop" };
  }
  if (focus.activeIndex === focus.count - 1 || !focus.activeInsideDialog) {
    return { kind: "focusFirst" };
  }
  return { kind: "noop" };
}

function collectFocusableElements(container: HTMLElement): HTMLElement[] {
  return Array.from(container.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)).filter(
    (el) => !el.hidden && el.closest("[hidden]") === null && el.getAttribute("aria-hidden") !== "true",
  );
}

export async function traceImpact(
  client: WorkspacePortClient,
  listing: BookWorkspaceListing,
  choice: string,
  term: string,
): Promise<ImpactReport> {
  const { chapters, book, entities } = listing;
  const entity = entities.find((item) => `entity:${item.id}` === choice);
  const thread = book.foreshadows.find((item) => `thread:${item.id}` === choice);
  if (choice !== "" && entity === undefined && thread === undefined) throw new Error("选定的设定或伏笔已变化，请刷新目录。");
  const character = entity?.kind === "character";
  const names = entity !== undefined ? [entity.name, ...entity.aliases] : thread === undefined ? [term] : [];
  const notices = new Set<string>();
  const anchors = new Map<string, Anchor[]>();
  function add(ref: BookQuoteRef, reason: string, mention: boolean, hash?: string, term?: string) {
    const items = anchors.get(ref.chapter);
    const anchor = { ref, reason, mention, hash, ...(term === undefined ? {} : { term }) };
    if (items === undefined) anchors.set(ref.chapter, [anchor]);
    else items.push(anchor);
  }
  function point(at: BookPoint, reason: string) {
    if ("edge" in at) notices.add(`${reason}只标了章${at.edge === "start" ? "首" : "尾"}，没有原句。`);
    else add({ ...at, quote: at.after }, reason, thread !== undefined);
  }
  if (entity !== undefined) {
    const doc = await client.read({ id: entity.id });
    if (doc.kind !== "entity") throw new Error("这条设定已不可用。");
    for (const fact of doc.facts) if (fact.source !== "author") add(fact.source, `设定依据：${fact.text}`, false);
  }
  for (const line of book.foreshadows) {
    if (thread !== undefined ? thread.id !== line.id : !names.some((name) => line.note.includes(name) ||
      ("after" in line.plantedAt && line.plantedAt.after.includes(name)))) continue;
    point(line.plantedAt, "伏笔埋设");
    if (line.resolvedAt !== undefined) point(line.resolvedAt, "伏笔回收");
  }

  // 文字检索达到 32 条上限时统一改走全书逐章扫描，彻底解除人物与设定的 32 处提及截断上限。
  const scanTerms: string[] = [];
  for (const name of new Set(names)) {
    const found = await client.find({ kind: "text", query: name });
    if (found.notice !== null) throw new Error(found.notice);
    if (found.hits.length >= 32) {
      scanTerms.push(name);
      continue;
    }
    for (const hit of found.hits) add({ chapter: hit.chapterId, quote: hit.quote, prefix: hit.prefix, suffix: hit.suffix },
      `正文提到「${name}」`, !character, hit.fileHashHex, name);
  }
  const end = chapters.at(-1);
  if (character && end !== undefined) {
    const doc = await client.read({ id: end.id });
    if (doc.kind !== "chapter") throw new Error("卷末已变化，请刷新目录。");
    const result = await client.find({ kind: "lastMention", entityId: entity.id,
      cutoff: { chapterId: doc.id, fileHashHex: doc.fileHashHex, offsetU16: doc.body.length } });
    if (result.notice !== null) notices.add(result.notice);
    for (const hit of result.hits) add({ chapter: hit.chapterId, quote: hit.quote, prefix: hit.prefix, suffix: hit.suffix },
      "角色提及", true, hit.fileHashHex);
  }

  const groups: ImpactGroup[] = [];
  let last: Impact | null = null;
  let unordered = false;
  for (const chapter of chapters) {
    const refs = anchors.get(chapter.id);
    if (refs === undefined && scanTerms.length === 0) continue;
    const doc = await client.read({ id: chapter.id });
    if (doc.kind !== "chapter") throw new Error("来源章已变化，请刷新目录。");
    const hits = [];
    if (refs !== undefined) for (const anchor of refs) {
      if (anchor.hash !== undefined && anchor.hash !== doc.fileHashHex) throw new Error("检索期间正式稿已变化，请重新预演。");
      const { quote, prefix, suffix } = anchor.ref;
      const range = locateSpan(doc.body, { quote, prefix: prefix ?? "", suffix: suffix ?? "", from: 0, to: quote.length }, false);
      if (range === null) notices.add(`《${doc.title}》有原句已变化或无法唯一定位，请重新核对。`);
      else hits.push({ ...range, ...anchor });
    }
    anchors.delete(chapter.id);
    const sentences = [...sentenceRanges(doc.body)];
    // 带 term 的正文检索片段常跨入相邻前句：仅在至少一句完整包含 term 时按句精确命中，避免误标不含该词的前一句。
    const exactTermHits = new Set<(typeof hits)[number]>();
    for (const hit of hits) {
      if (hit.term === undefined) continue;
      if (sentences.some(({ fromU16, toU16 }) => hit.from < toU16 && hit.to > fromU16 && doc.body.slice(fromU16, toU16).includes(hit.term!))) {
        exactTermHits.add(hit);
      }
    }
    const rows: Impact[] = [];
    let previous: Impact | undefined;
    let paragraph = 1;
    let offset = 0;
    for (const { fromU16: from, toU16: to } of sentences) {
      paragraph += doc.body.slice(offset, from).split("\n").length - 1;
      offset = to;
      const span = exactSpan(doc.body, from, to);
      const matched = hits.filter((hit) => {
        if (!(hit.from < to && hit.to > from)) return false;
        if (hit.term !== undefined && exactTermHits.has(hit)) return span.quote.includes(hit.term);
        return true;
      });
      const literal = scanTerms.filter((name) => span.quote.includes(name));
      const direct = matched.length + literal.length > 0;
      if (!direct && (!previous?.direct || previous.paragraph !== paragraph || span.quote.trim() === "")) continue;
      const reasons = [...new Set([...matched.map((item) => item.reason), ...literal.map((name) => `正文提到「${name}」`)])];
      const row: Impact = { source: { chapter: doc.id, fileHashHex: doc.fileHashHex, quote: span.quote, prefix: span.prefix, suffix: span.suffix },
        direct, paragraph, reason: direct ? reasons.join(" · ") : "与上一句同段相邻，可能承接其中的指代或动作" };
      rows.push(row);
      previous = row;
      if (literal.length > 0 || matched.some((hit) => hit.mention)) last = row;
    }
    if (rows.length > 0) {
      groups.push({ chapter: doc.id, title: `${doc.volumeTitle} · ${doc.title}`, rows });
      if (doc.hasOrderConflict) unordered = true;
    }
  }
  if (anchors.size > 0) notices.add("有引用的来源章不在有效目录中，请核对原文。");
  if (unordered) notices.add("涉及的章节顺序有冲突，无法确定最后提及。");
  return { groups, last: unordered ? null : last, notices: [...notices] };
}

const RADAR_PRIVATE_LINE_RE = /^[^\S\r\n\u2028\u2029]*%%/u;
const RADAR_DIALOGUE_RE = /[“「『"]([^”」』"\r\n]+)[”」』"]/gu;
export const FORESHADOW_OVERDUE_CHAPTERS = 10;
export const CHARACTER_ABSENCE_WARNING_CHAPTERS = 5;
export const SUPPRESS_STREAK_WARNING_CHAPTERS = 3;
export const FLAT_ENDING_STREAK_WARNING_CHAPTERS = 2;

const HOOK_ARCHETYPE_SHORT_LABELS: Readonly<Record<HookArchetype, string>> = {
  suspense_question: "悬念",
  imminent_crisis: "危机",
  cognitive_reversal: "颠覆",
  temptation_secret: "诱惑",
  identity_glimpse: "底牌",
};

function stripPrivateNoteLines(body: string): string {
  return body
    .split(/\r?\n/u)
    .filter((line) => !RADAR_PRIVATE_LINE_RE.test(line))
    .join("\n");
}

function formatRadarHookTag(
  tier: "strong" | "moderate" | "flat",
  archetype?: HookArchetype,
): string {
  if (tier === "flat") return "平收";
  if (tier === "strong") {
    return archetype !== undefined ? `强钩子·${HOOK_ARCHETYPE_SHORT_LABELS[archetype]}` : "强钩子";
  }
  return archetype !== undefined ? `钩子·${HOOK_ARCHETYPE_SHORT_LABELS[archetype]}` : "微钩";
}

function fallbackLastPublicLineSpan(rawBody: string, publicText: string): ExactSpan | null {
  const lines = publicText
    .split(/\r?\n/u)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
  const lastLine = lines.at(-1);
  if (lastLine === undefined) return null;
  const pos = rawBody.lastIndexOf(lastLine);
  if (pos < 0) return null;
  const span = exactSpan(rawBody, pos, pos + lastLine.length);
  return locateSpan(rawBody, span, false) !== null ? span : null;
}

function buildRadarTailSource(
  chapterId: string,
  rawBody: string,
  publicText: string,
  publicTailSpan: ExactSpan | null,
  fileHashHex?: string,
): StudioSource | null {
  const rawSpan =
    rawBody === publicText
      ? publicTailSpan
      : analyzeNarrativeRetention(rawBody, { isOpeningChapter: false }).hook.tailSpan;
  const usableRawSpan =
    rawSpan !== null && locateSpan(rawBody, rawSpan, false) !== null ? rawSpan : null;
  const resolved = usableRawSpan ?? fallbackLastPublicLineSpan(rawBody, publicText);
  if (resolved === null || resolved.quote.trim() === "") return null;
  return {
    chapter: chapterId,
    fileHashHex: fileHashHex ?? "",
    quote: resolved.quote,
    ...(resolved.prefix !== "" ? { prefix: resolved.prefix } : {}),
    ...(resolved.suffix !== "" ? { suffix: resolved.suffix } : {}),
  };
}

function countOccurrences(haystack: string, needles: readonly string[]): number {
  let total = 0;
  for (const raw of needles) {
    const needle = raw.trim();
    if (needle.length === 0) continue;
    for (let pos = haystack.indexOf(needle); pos !== -1; pos = haystack.indexOf(needle, pos + needle.length)) {
      total += 1;
    }
  }
  return total;
}

/** 0 Token 纯本机实时计算伏笔债务、核心人物缺席、各章字数/对白节奏与钩子/压抑预警，严禁泄漏私密备注。 */
export function computeBookRadar(
  listing: Pick<BookWorkspaceListing, "chapters" | "entities" | "book">,
  chapterBodies: ReadonlyMap<string, string>,
  chapterFileHashes?: ReadonlyMap<string, string>,
): BookRadarReport {
  const { chapters, entities, book } = listing;
  const totalChapters = chapters.length;
  const chapterIndexMap = new Map(chapters.map((ch, idx) => [ch.id, idx]));
  const chapterTitleMap = new Map(chapters.map((ch, idx) => [ch.id, ch.title || `第 ${idx + 1} 章`]));

  // 1) 未回收伏笔债务（只使用公开锚点标签，绝不渲染或外发私有 note）
  const openForeshadows: RadarForeshadowDebt[] = [];
  for (const line of book.foreshadows) {
    if (line.resolvedAt !== undefined) continue;
    const plantedIdx = chapterIndexMap.get(line.plantedAt.chapter);
    const chaptersElapsed = plantedIdx === undefined || totalChapters === 0
      ? 0
      : Math.max(0, totalChapters - 1 - plantedIdx);
    openForeshadows.push({
      id: line.id,
      anchorLabel: formatForeshadowQuickLabel(line, chapterTitleMap),
      plantedChapterId: line.plantedAt.chapter,
      plantedIndex: plantedIdx === undefined ? 0 : plantedIdx + 1,
      chaptersElapsed,
      overdue: chaptersElapsed >= FORESHADOW_OVERDUE_CHAPTERS,
    });
  }
  openForeshadows.sort((a, b) => b.chaptersElapsed - a.chaptersElapsed);

  // 2) 各章公开正文（剔除 %% 私密批注行）字数、对白节奏与离线追读留存钩子诊断
  const publicBodies = new Map<string, string>();
  const chapterRhythms: RadarChapterRhythm[] = [];
  let maxChapterChars = 0;
  let strongHookCount = 0;
  let flatEndingCount = 0;

  for (let i = 0; i < chapters.length; i += 1) {
    const ch = chapters[i]!;
    const rawBody = chapterBodies.get(ch.id) ?? "";
    const publicText = stripPrivateNoteLines(rawBody);
    publicBodies.set(ch.id, publicText);
    const charCount = publicText.replace(/\s+/gu, "").length;
    let dialogueChars = 0;
    for (const match of publicText.matchAll(RADAR_DIALOGUE_RE)) {
      dialogueChars += (match[1] ?? "").replace(/\s+/gu, "").length;
    }
    const dialogueRatio = charCount > 0 ? Math.min(1, dialogueChars / charCount) : 0;
    if (charCount > maxChapterChars) maxChapterChars = charCount;

    const retention = analyzeNarrativeRetention(publicText, { isOpeningChapter: i === 0 });
    if (charCount === 0) {
      chapterRhythms.push({
        chapterId: ch.id,
        title: ch.title,
        orderLabel: `第 ${i + 1} 章`,
        charCount,
        dialogueChars,
        dialogueRatio,
        hookTier: "empty",
        hookTag: "未写",
        hookLabel: "本章暂无公开正文",
        pacingPhase: "transition",
        tailSource: null,
      });
    } else {
      const hookTier = retention.hook.tier;
      if (hookTier === "strong") strongHookCount += 1;
      if (hookTier === "flat") flatEndingCount += 1;
      const tailSource = buildRadarTailSource(
        ch.id,
        rawBody,
        publicText,
        retention.hook.tailSpan,
        chapterFileHashes?.get(ch.id),
      );
      chapterRhythms.push({
        chapterId: ch.id,
        title: ch.title,
        orderLabel: `第 ${i + 1} 章`,
        charCount,
        dialogueChars,
        dialogueRatio,
        hookTier,
        ...(retention.hook.archetype !== undefined ? { hookArchetype: retention.hook.archetype } : {}),
        hookTag: formatRadarHookTag(hookTier, retention.hook.archetype),
        hookLabel: retention.hook.label,
        pacingPhase: retention.pacingPhase,
        tailSource,
      });
    }
  }

  // 2b) 汇总连续 >= 3 章压抑未兑现与连续 >= 2 章平收预警
  const rhythmAlerts: RadarRhythmAlert[] = [];
  let maxSuppressStreak = 0;
  let maxFlatEndingStreak = 0;
  let suppressStart = -1;
  let flatStart = -1;

  const flushSuppressStreak = (endIdx: number) => {
    if (suppressStart < 0) return;
    const count = endIdx - suppressStart + 1;
    if (count > maxSuppressStreak) maxSuppressStreak = count;
    if (count >= SUPPRESS_STREAK_WARNING_CHAPTERS) {
      const firstRow = chapterRhythms[suppressStart]!;
      const lastRow = chapterRhythms[endIdx]!;
      const rangeLabel = `第 ${suppressStart + 1}–${endIdx + 1} 章`;
      rhythmAlerts.push({
        id: `suppress:${firstRow.chapterId}:${lastRow.chapterId}`,
        kind: "suppress_streak",
        count,
        fromChapterId: firstRow.chapterId,
        toChapterId: lastRow.chapterId,
        rangeLabel,
        message: `${rangeLabel}连续 ${count} 章蓄力压抑未兑现，建议在下一章安排阶段性反击或线索兑现`,
        jumpSource: lastRow.tailSource,
      });
    }
    suppressStart = -1;
  };

  const flushFlatStreak = (endIdx: number) => {
    if (flatStart < 0) return;
    const count = endIdx - flatStart + 1;
    if (count > maxFlatEndingStreak) maxFlatEndingStreak = count;
    if (count >= FLAT_ENDING_STREAK_WARNING_CHAPTERS) {
      const firstRow = chapterRhythms[flatStart]!;
      const lastRow = chapterRhythms[endIdx]!;
      const rangeLabel = `第 ${flatStart + 1}–${endIdx + 1} 章`;
      rhythmAlerts.push({
        id: `flat:${firstRow.chapterId}:${lastRow.chapterId}`,
        kind: "flat_streak",
        count,
        fromChapterId: firstRow.chapterId,
        toChapterId: lastRow.chapterId,
        rangeLabel,
        message: `${rangeLabel}连续 ${count} 章章末平收，建议补入悬念或危机断章钩子稳住追读`,
        jumpSource: lastRow.tailSource,
      });
    }
    flatStart = -1;
  };

  for (let i = 0; i < chapterRhythms.length; i += 1) {
    const row = chapterRhythms[i]!;
    if (row.hookTier !== "empty" && row.pacingPhase === "suppress") {
      if (suppressStart < 0) suppressStart = i;
    } else {
      flushSuppressStreak(i - 1);
    }

    if (row.hookTier === "flat") {
      if (flatStart < 0) flatStart = i;
    } else {
      flushFlatStreak(i - 1);
    }
  }
  flushSuppressStreak(chapterRhythms.length - 1);
  flushFlatStreak(chapterRhythms.length - 1);
  rhythmAlerts.sort((a, b) => (a.kind === b.kind ? 0 : a.kind === "suppress_streak" ? -1 : 1));

  // 3) 核心人物缺席章数提醒
  const characterAbsences: RadarCharacterAbsence[] = [];
  for (const entity of entities) {
    if (entity.kind?.trim().toLowerCase() !== "character") continue;
    const names = [...new Set([entity.name, ...entity.aliases].map((item) => item.trim()).filter((item) => item.length > 0))];
    let totalMentions = 0;
    let lastIdx = -1;
    for (let i = 0; i < chapters.length; i += 1) {
      const ch = chapters[i]!;
      const hits = countOccurrences(publicBodies.get(ch.id) ?? "", names);
      if (hits > 0) {
        totalMentions += hits;
        lastIdx = i;
      }
    }
    const absentChapters = lastIdx < 0 ? totalChapters : Math.max(0, totalChapters - 1 - lastIdx);
    const lastChapter = lastIdx >= 0 ? chapters[lastIdx] : undefined;
    characterAbsences.push({
      entityId: entity.id,
      name: entity.name,
      totalMentions,
      lastChapterId: lastChapter?.id ?? null,
      lastChapterTitle: lastChapter?.title ?? null,
      absentChapters,
      warning: absentChapters >= CHARACTER_ABSENCE_WARNING_CHAPTERS,
    });
  }
  characterAbsences.sort((a, b) => b.absentChapters - a.absentChapters || b.totalMentions - a.totalMentions);

  return {
    totalChapters,
    openForeshadows,
    overdueForeshadowCount: openForeshadows.filter((item) => item.overdue).length,
    characterAbsences,
    chapterRhythms,
    maxChapterChars,
    strongHookCount,
    flatEndingCount,
    maxSuppressStreak,
    maxFlatEndingStreak,
    rhythmAlerts,
  };
}

export async function loadBookRadar(
  client: WorkspacePortClient,
  listing: BookWorkspaceListing,
): Promise<BookRadarReport> {
  const bodies = new Map<string, string>();
  const hashes = new Map<string, string>();
  for (const ch of listing.chapters) {
    const doc = await client.read({ id: ch.id });
    if (doc.kind === "chapter") {
      bodies.set(ch.id, doc.body);
      hashes.set(ch.id, doc.fileHashHex);
    }
  }
  return computeBookRadar(listing, bodies, hashes);
}

export interface StudioImpactDialogBodyProps {
  readonly listing: BookWorkspaceListing;
  readonly state: ImpactModalState;
  readonly closeButtonRef?: RefObject<HTMLButtonElement | null>;
  readonly sourceSelectRef?: RefObject<HTMLSelectElement | null>;
  readonly termInputRef?: RefObject<HTMLInputElement | null>;
  readonly changeInputRef?: RefObject<HTMLInputElement | null>;
  readonly onClose: () => void;
  readonly onTabChange?: (tab: ImpactModalTab) => void;
  readonly onChoiceChange: (choice: string) => void;
  readonly onTermChange: (term: string) => void;
  readonly onProposalChange: (proposal: string) => void;
  readonly onSubmit: () => void;
  readonly onPickQuick: (choice: string) => void;
  readonly onToggleThreadNote: () => void;
  readonly onOpenRow: (row: Impact, revise: boolean) => void;
  readonly onJumpRadarSource?: (source: StudioSource) => void;
}

export function StudioImpactDialogBody({
  listing,
  state,
  closeButtonRef,
  sourceSelectRef,
  termInputRef,
  changeInputRef,
  onClose,
  onTabChange,
  onChoiceChange,
  onTermChange,
  onProposalChange,
  onSubmit,
  onPickQuick,
  onToggleThreadNote,
  onOpenRow,
  onJumpRadarSource,
}: StudioImpactDialogBodyProps) {
  const { activeTab, choice, term, proposal, prefillSource, result, busy, error, revealThreadNote, radar, radarBusy, radarError } = state;
  const canTrace = !busy && (choice !== "" || term.trim() !== "");

  const chapterTitleMap = useMemo(
    () => new Map(listing.chapters.map((chapter) => [chapter.id, chapter.title])),
    [listing.chapters],
  );
  const quickPicks = useMemo(() => selectImpactQuickPicks(listing, choice), [listing, choice]);
  const selectedEntity = useMemo(
    () => listing.entities.find((entity) => `entity:${entity.id}` === choice),
    [listing.entities, choice],
  );
  const selectedThread = useMemo(
    () => listing.book.foreshadows.find((line) => `thread:${line.id}` === choice),
    [listing.book.foreshadows, choice],
  );
  const hasQuickPicks = quickPicks.entities.length > 0 || quickPicks.threads.length > 0;
  const totalMatches = result === null ? 0 : result.groups.reduce((sum, group) => sum + group.rows.length, 0);

  let prefillHint: string | null = null;
  if (result === null && !busy && error === null) {
    if (prefillSource === "entity" && selectedEntity !== undefined) {
      prefillHint = `已按当前查看的「${selectedEntity.name}」自动填入，可直接点「预演影响」。`;
    } else if (prefillSource === "quote" && term !== "") {
      prefillHint = "已按当前选区自动填入，可直接点「预演影响」。";
    }
  }

  return (
    <div className="impact-surface">
      <header className="impact-header">
        <div className="impact-heading">
          <div className="impact-title-row">
            <h2 id="impact-title">因果排查</h2>
            <span className="impact-tagline">{activeTab === "radar" ? "全书节奏与伏笔账本" : "改设定查波及"}</span>
            <div className="impact-tabs" role="tablist" aria-label="因果与节奏视图">
              <button
                type="button"
                role="tab"
                className="impact-tab"
                data-testid="impact-tab-causal"
                aria-selected={activeTab === "impact"}
                onClick={() => onTabChange?.("impact")}
              >
                改设定波及
              </button>
              <button
                type="button"
                role="tab"
                className="impact-tab"
                data-testid="impact-tab-radar"
                aria-selected={activeTab === "radar"}
                onClick={() => onTabChange?.("radar")}
              >
                伏笔与节奏雷达
              </button>
            </div>
          </div>
          <p id="impact-desc" className="impact-subtitle">
            {activeTab === "radar"
              ? "纯本机即时统计（不消耗模型额度）：未回收伏笔、人物出场与各章字数对白节奏"
              : "仅查本机正式稿，定位波及原句后再按处决定是否返修"}
          </p>
        </div>
        <button
          ref={closeButtonRef}
          type="button"
          className="btn btn-ghost impact-close"
          data-testid="impact-close"
          onClick={onClose}
        >
          回到书稿
        </button>
      </header>

      {activeTab === "radar" ? (
        <div className="impact-scroll impact-radar" data-testid="impact-radar-panel">
          {radarBusy && <p className="impact-empty-hint">正在本地扫描全书章节与伏笔节奏…</p>}
          {radarError !== null && <div role="alert" className="error-banner">{radarError}</div>}
          {!radarBusy && radar !== null && (
            <>
              <section className="radar-section" data-testid="radar-foreshadows" aria-label="未回收伏笔债务">
                <header className="radar-section-head">
                  <h3>悬置未回收伏笔（{radar.openForeshadows.length}）</h3>
                  {radar.overdueForeshadowCount > 0 && (
                    <span className="radar-pill radar-pill-warn" data-testid="radar-overdue-count">
                      {radar.overdueForeshadowCount} 条冷置超 {FORESHADOW_OVERDUE_CHAPTERS} 章
                    </span>
                  )}
                </header>
                {radar.openForeshadows.length === 0 ? (
                  <p className="impact-empty-hint">当前没有悬置未回收的伏笔。</p>
                ) : (
                  <ul className="radar-list">
                    {radar.openForeshadows.map((item) => (
                      <li key={item.id} className="radar-row" data-overdue={item.overdue}>
                        <span className="radar-row-main">
                          <strong>{item.anchorLabel}</strong>
                          <span className="radar-row-meta">第 {item.plantedIndex} 章埋下 · 已跨 {item.chaptersElapsed} 章</span>
                        </span>
                        <span className={item.overdue ? "radar-pill radar-pill-alert" : "radar-pill"}>
                          {item.overdue ? `冷置预警（${item.chaptersElapsed} 章）` : "待回收"}
                        </span>
                      </li>
                    ))}
                  </ul>
                )}
              </section>

              <section className="radar-section" data-testid="radar-characters" aria-label="核心人物缺席提醒">
                <header className="radar-section-head">
                  <h3>核心人物出场与缺席（{radar.characterAbsences.length}）</h3>
                </header>
                {radar.characterAbsences.length === 0 ? (
                  <p className="impact-empty-hint">尚未登记人物卡片，登记后可追踪全书缺席章数。</p>
                ) : (
                  <ul className="radar-list">
                    {radar.characterAbsences.map((char) => (
                      <li key={char.entityId} className="radar-row" data-warning={char.warning}>
                        <span className="radar-row-main">
                          <strong>{char.name}</strong>
                          <span className="radar-row-meta">
                            全书提及 {char.totalMentions} 次
                            {char.lastChapterTitle !== null ? ` · 最后见于《${char.lastChapterTitle}》` : " · 尚未在正文出场"}
                          </span>
                        </span>
                        <span className={char.warning ? "radar-pill radar-pill-warn" : "radar-pill"}>
                          {char.absentChapters === 0 ? "最新章在场" : `已缺席 ${char.absentChapters} 章`}
                        </span>
                      </li>
                    ))}
                  </ul>
                )}
              </section>

              <section className="radar-section" data-testid="radar-rhythm" aria-label="各章字数与对白节奏">
                <header className="radar-section-head">
                  <h3>各章字数与对白节奏（共 {radar.totalChapters} 章）</h3>
                  <span className="radar-legend">
                    <span className="radar-legend-item"><i className="radar-swatch radar-swatch-prose" />叙述字数</span>
                    <span className="radar-legend-item"><i className="radar-swatch radar-swatch-dialogue" />对白占比</span>
                  </span>
                </header>
                {radar.rhythmAlerts.length > 0 && (
                  <ul className="radar-alert-list" data-testid="radar-rhythm-alerts" aria-label="追读节奏预警">
                    {radar.rhythmAlerts.map((alert) => (
                      <li
                        key={alert.id}
                        className="radar-alert-item"
                        data-testid="radar-rhythm-alert"
                        data-alert-kind={alert.kind}
                      >
                        <span className="radar-alert-text">{alert.message}</span>
                        {alert.jumpSource !== null && (
                          <button
                            type="button"
                            className="zstudio-link radar-alert-jump"
                            data-testid="radar-alert-jump"
                            onClick={() => {
                              if (onJumpRadarSource) {
                                onJumpRadarSource(alert.jumpSource!);
                              } else {
                                onOpenRow(
                                  { source: alert.jumpSource!, reason: alert.message, direct: true, paragraph: 1 },
                                  false,
                                );
                              }
                            }}
                          >
                            定位章末
                          </button>
                        )}
                      </li>
                    ))}
                  </ul>
                )}
                {radar.chapterRhythms.length === 0 ? (
                  <p className="impact-empty-hint">暂无章节可统计节奏。</p>
                ) : (
                  <div className="radar-bars">
                    {radar.chapterRhythms.map((row) => {
                      const widthPct = radar.maxChapterChars > 0
                        ? Math.max(4, Math.round((row.charCount / radar.maxChapterChars) * 100))
                        : 0;
                      const dialoguePct = Math.round(row.dialogueRatio * 100);
                      return (
                        <div
                          key={row.chapterId}
                          className="radar-bar-row"
                          data-testid="radar-rhythm-row"
                          data-hook-tier={row.hookTier}
                          data-pacing-phase={row.pacingPhase}
                        >
                          <div className="radar-bar-label" title={`${row.orderLabel} · ${row.title}`}>
                            <span>{row.orderLabel}</span>
                            <strong>{row.title}</strong>
                          </div>
                          <div className="radar-bar-track" aria-hidden="true">
                            <div className="radar-bar-fill" style={{ width: `${widthPct}%` }}>
                              <div className="radar-bar-dialogue" style={{ width: `${dialoguePct}%` }} />
                            </div>
                          </div>
                          <div className="radar-bar-stats">
                            <span>{row.charCount.toLocaleString("zh-CN")} 字</span>
                            <span>对白 {dialoguePct}%</span>
                            {row.hookTier === "flat" && row.tailSource !== null ? (
                              <button
                                type="button"
                                className="radar-hook-tag radar-hook-tag-flat"
                                data-testid="radar-hook-jump"
                                data-chapter-id={row.chapterId}
                                title={`${row.hookLabel} · 点击定位到《${row.title}》章末原句`}
                                onClick={() => {
                                  if (onJumpRadarSource) {
                                    onJumpRadarSource(row.tailSource!);
                                  } else {
                                    onOpenRow(
                                      { source: row.tailSource!, reason: row.hookLabel, direct: true, paragraph: 1 },
                                      false,
                                    );
                                  }
                                }}
                              >
                                {row.hookTag}
                              </button>
                            ) : (
                              <span
                                className={`radar-hook-tag radar-hook-tag-${row.hookTier}`}
                                data-testid="radar-hook-badge"
                                data-hook-tier={row.hookTier}
                                title={row.hookLabel}
                              >
                                {row.hookTag}
                              </span>
                            )}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </section>
            </>
          )}
        </div>
      ) : (
      <>
      <div className="impact-form-band">
        <form
          className="impact-form"
          onSubmit={(event) => {
            event.preventDefault();
            if (canTrace) onSubmit();
          }}
        >
          <label className="impact-field impact-field-source">
            <span>从哪里查</span>
            <select
              ref={sourceSelectRef}
              className="text-input text-input-sans"
              data-testid="impact-source"
              value={choice}
              disabled={busy}
              onChange={(event) => onChoiceChange(event.target.value)}
            >
              <option value="">直接输入原设定</option>
              {listing.entities.map((entity) => (
                <option key={entity.id} value={`entity:${entity.id}`}>
                  {impactEntityKindLabel(entity.kind)} · {entity.name}
                </option>
              ))}
              {listing.book.foreshadows.map((line, index) => (
                <option key={line.id} value={`thread:${line.id}`}>
                  {formatForeshadowOptionLabel(line, index, chapterTitleMap)}
                </option>
              ))}
            </select>
          </label>
          {choice === "" && (
            <label className="impact-field impact-field-term">
              <span>原设定</span>
              <input
                ref={termInputRef}
                className="text-input text-input-sans"
                data-testid="impact-term"
                maxLength={1024}
                disabled={busy}
                value={term}
                placeholder="人名、道具或关系"
                onChange={(event) => onTermChange(event.target.value)}
              />
            </label>
          )}
          <label className="impact-field impact-field-change">
            <span>拟改成</span>
            <input
              ref={changeInputRef}
              className="text-input text-input-sans"
              data-testid="impact-change"
              value={proposal}
              maxLength={2000}
              placeholder="留空只查据"
              onChange={(event) => onProposalChange(event.target.value)}
            />
          </label>
          <button
            type="submit"
            className="btn btn-primary impact-submit"
            data-testid="impact-trace"
            disabled={!canTrace}
          >
            {busy ? "查据中…" : "预演影响"}
          </button>
        </form>
        {prefillHint !== null && (
          <p className="impact-prefill-hint" data-testid="impact-prefill-hint">{prefillHint}</p>
        )}
      </div>

      <div className="impact-scroll">
        {selectedThread !== undefined && selectedThread.note.trim() !== "" && (
          <div className="impact-thread-privacy">
            <div className="impact-thread-privacy-bar">
              <span>已选伏笔（私密备注默认隐藏，不会外发）</span>
              <button
                type="button"
                className="zstudio-link impact-note-toggle"
                data-testid="impact-thread-note-toggle"
                aria-expanded={revealThreadNote}
                onClick={onToggleThreadNote}
              >
                {revealThreadNote ? "隐藏私密备注" : "查看私密备注"}
              </button>
            </div>
            {revealThreadNote && (
              <p className="impact-thread-note" data-testid="impact-thread-note">{selectedThread.note}</p>
            )}
          </div>
        )}

        {hasQuickPicks && (
          <section className="impact-quick" aria-label="快捷入口" data-testid="impact-quick-picks">
            {quickPicks.entities.length > 0 && (
              <div className="impact-quick-group">
                <span className="impact-quick-label">角色与设定</span>
                <div className="impact-quick-list">
                  {quickPicks.entities.map((entity) => (
                    <button
                      key={entity.id}
                      type="button"
                      className="impact-chip"
                      data-testid="impact-quick-item"
                      data-choice={entity.choice}
                      data-kind="entity"
                      data-character={entity.isCharacter}
                      aria-pressed={choice === entity.choice}
                      disabled={busy}
                      onClick={() => onPickQuick(entity.choice)}
                    >
                      <span className="impact-chip-tag">{entity.kindLabel}</span>
                      <span className="impact-chip-text">{entity.name}</span>
                    </button>
                  ))}
                </div>
              </div>
            )}
            {quickPicks.threads.length > 0 && (
              <div className="impact-quick-group">
                <span className="impact-quick-label">伏笔线索</span>
                <div className="impact-quick-list">
                  {quickPicks.threads.map((thread) => (
                    <button
                      key={thread.id}
                      type="button"
                      className="impact-chip impact-chip-thread"
                      data-testid="impact-quick-item"
                      data-choice={thread.choice}
                      data-kind="thread"
                      aria-pressed={choice === thread.choice}
                      disabled={busy}
                      onClick={() => onPickQuick(thread.choice)}
                    >
                      <span className="impact-chip-tag">{thread.statusLabel}</span>
                      <span className="impact-chip-text">{thread.label}</span>
                    </button>
                  ))}
                </div>
              </div>
            )}
            {quickPicks.hiddenCount > 0 && (
              <p className="impact-quick-more">另有 {quickPicks.hiddenCount} 项，可在上方「从哪里查」列表中选择。</p>
            )}
          </section>
        )}

        {!busy && error === null && result === null && !hasQuickPicks && (
          <p className="impact-empty-hint" data-testid="impact-empty-hint">
            输入人名、道具或关键词后点「预演影响」，即可查看全书关联原句。
          </p>
        )}

        {error !== null && <div role="alert" className="error-banner">{error}</div>}

        {result !== null && (
          <div className="impact-report" data-testid="impact-report">
            {result.notices.map((notice) => (
              <p role="status" className="zstudio-notice" key={notice}>{notice}</p>
            ))}
            <header className="impact-report-head">
              <strong>
                {result.groups.length === 0 ? "没有可定位的关联原句" : `涉及 ${result.groups.length} 章 · ${totalMatches} 处关联`}
              </strong>
              {result.last !== null && (
                <button
                  type="button"
                  className="zstudio-link impact-last-btn"
                  data-testid="impact-last"
                  title={result.last.source.quote}
                  onClick={() => onOpenRow(result.last!, false)}
                >
                  最后提及 · {result.last.source.quote}
                </button>
              )}
            </header>
            {result.groups.map(({ chapter, title, rows }) => (
              <section key={chapter} className="impact-chapter" data-testid="impact-chapter" data-chapter-id={chapter}>
                <h3>{title}</h3>
                {rows.map((row, i) => (
                  <article key={i} className="impact-row" data-testid="impact-row" data-direct={row.direct}>
                    <div className="impact-evidence">
                      <span className="impact-badge">{row.direct ? "明确关联" : "待核推断"} · 第 {row.paragraph} 段</span>
                      <span className="impact-reason">{row.reason}</span>
                    </div>
                    <blockquote className="impact-quote">
                      <button
                        type="button"
                        className="impact-quote-btn"
                        data-testid="impact-quote-jump"
                        title="点击跳转到该处原句"
                        onClick={() => onOpenRow(row, false)}
                      >
                        {row.source.quote}
                      </button>
                    </blockquote>
                    <div className="impact-links">
                      <button
                        className="zstudio-link"
                        type="button"
                        data-testid="impact-jump"
                        onClick={() => onOpenRow(row, false)}
                      >
                        查看原句
                      </button>
                      {proposal.trim() !== "" && (
                        <button
                          className="btn btn-ghost"
                          type="button"
                          data-testid="impact-revise"
                          onClick={() => onOpenRow(row, true)}
                        >
                          只返修此处
                        </button>
                      )}
                    </div>
                  </article>
                ))}
              </section>
            ))}
          </div>
        )}
      </div>
      </>
      )}
    </div>
  );
}

export function StudioImpact({ client, listing, onOpenSource, initialEntityId, initialQuote }: StudioImpactProps) {
  const bookScopeKey = buildImpactBookScopeKey(listing);
  const [state, dispatch] = useReducer(impactModalReducer, bookScopeKey, createImpactModalState);

  const dialog = useRef<HTMLDialogElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const closeButtonRef = useRef<HTMLButtonElement>(null);
  const sourceSelectRef = useRef<HTMLSelectElement>(null);
  const termInputRef = useRef<HTMLInputElement>(null);
  const changeInputRef = useRef<HTMLInputElement>(null);

  const openRef = useRef(false);
  const wasOpenRef = useRef(false);
  const openedByRef = useRef<HTMLElement | null>(null);
  const restoreFocusOnCloseRef = useRef(true);
  const backdropPointerDownRef = useRef(false);
  const requestSeqRef = useRef(0);
  const radarSeqRef = useRef(0);
  const previousBookScopeRef = useRef(bookScopeKey);

  // 切书或重新挂载时立即作废在途检索并清空弹窗状态，防止旧书上下文残留。
  useLayoutEffect(() => {
    if (previousBookScopeRef.current === bookScopeKey) return;
    previousBookScopeRef.current = bookScopeKey;
    requestSeqRef.current += 1;
    radarSeqRef.current += 1;
    restoreFocusOnCloseRef.current = false;
    openRef.current = false;
    const el = dialog.current;
    if (el !== null && el.open && typeof el.close === "function") el.close();
    dispatch({ type: "switchBook", bookScopeKey });
  }, [bookScopeKey]);

  useLayoutEffect(() => {
    const el = dialog.current;
    if (state.open && !wasOpenRef.current) {
      if (el !== null && !el.open && typeof el.showModal === "function") el.showModal();
      const target =
        termInputRef.current ??
        changeInputRef.current ??
        sourceSelectRef.current ??
        closeButtonRef.current ??
        el;
      target?.focus();
    } else if (!state.open && wasOpenRef.current) {
      if (el !== null && el.open && typeof el.close === "function") el.close();
      if (restoreFocusOnCloseRef.current) {
        resolveImpactReturnFocusTarget(openedByRef.current, triggerRef.current)?.focus();
      }
      openedByRef.current = null;
    }
    wasOpenRef.current = state.open;
  }, [state.open]);

  useEffect(() => {
    if (!state.open || state.busy) return;
    const el = dialog.current;
    if (el === null || typeof document === "undefined") return;
    const active = document.activeElement;
    if (active === null || active === document.body || !el.contains(active)) {
      el.focus();
    }
  }, [state.open, state.busy]);

  useEffect(() => {
    return () => {
      requestSeqRef.current += 1;
      radarSeqRef.current += 1;
      const el = dialog.current;
      if (el !== null && el.open && typeof el.close === "function") el.close();
    };
  }, []);

  async function runRadar() {
    const reqId = ++radarSeqRef.current;
    dispatch({ type: "radarStart" });
    try {
      const report = await loadBookRadar(client, listing);
      if (radarSeqRef.current !== reqId) return;
      dispatch({ type: "radarSuccess", report });
    } catch (cause) {
      if (radarSeqRef.current !== reqId) return;
      dispatch({ type: "radarError", error: errorMessage(cause) });
    }
  }

  function handleTabChange(nextTab: ImpactModalTab) {
    dispatch({ type: "setTab", tab: nextTab });
    if (nextTab === "radar" && state.radar === null && !state.radarBusy) {
      void runRadar();
    }
  }

  async function runTrace(targetChoice: string, targetTerm: string, alreadyMarkedBusy: boolean) {
    const trimmedTerm = targetTerm.trim();
    if (targetChoice === "" && trimmedTerm === "") return;
    const reqId = ++requestSeqRef.current;
    if (!alreadyMarkedBusy) dispatch({ type: "traceStart" });
    try {
      const report = await traceImpact(client, listing, targetChoice, trimmedTerm);
      if (requestSeqRef.current !== reqId) return;
      dispatch({ type: "traceSuccess", result: report });
    } catch (cause) {
      if (requestSeqRef.current !== reqId) return;
      dispatch({ type: "traceError", error: errorMessage(cause) });
    }
  }

  function openDialog() {
    const active = typeof document !== "undefined" ? document.activeElement : null;
    openedByRef.current =
      active instanceof HTMLElement && active !== document.body && !dialog.current?.contains(active)
        ? active
        : triggerRef.current;
    restoreFocusOnCloseRef.current = true;
    backdropPointerDownRef.current = false;
    requestSeqRef.current += 1;
    openRef.current = true;
    dispatch({
      type: "open",
      bookScopeKey,
      listing,
      initialEntityId,
      initialQuote,
    });
  }

  function closeDialog(restoreFocus: boolean) {
    if (!openRef.current) return;
    requestSeqRef.current += 1;
    radarSeqRef.current += 1;
    restoreFocusOnCloseRef.current = restoreFocus;
    backdropPointerDownRef.current = false;
    openRef.current = false;
    dispatch({ type: "close" });
  }

  function openSourceRow(row: Impact, revise: boolean) {
    const instruction = revise
      ? buildImpactRevisionInstruction(listing, state.choice, state.term, state.proposal)
      : undefined;
    requestSeqRef.current += 1;
    radarSeqRef.current += 1;
    restoreFocusOnCloseRef.current = false;
    backdropPointerDownRef.current = false;
    openRef.current = false;
    // 先解除顶层模态惰性再交由外部跳转聚焦正文或审改框。
    const el = dialog.current;
    if (el !== null && el.open && typeof el.close === "function") el.close();
    dispatch({ type: "close" });
    onOpenSource(row.source, instruction);
  }

  function jumpToRadarSource(source: StudioSource) {
    requestSeqRef.current += 1;
    radarSeqRef.current += 1;
    restoreFocusOnCloseRef.current = false;
    backdropPointerDownRef.current = false;
    openRef.current = false;
    const el = dialog.current;
    if (el !== null && el.open && typeof el.close === "function") el.close();
    dispatch({ type: "close" });
    onOpenSource(source);
  }

  function handleChoiceChange(nextChoice: string) {
    requestSeqRef.current += 1;
    dispatch({ type: "setChoice", choice: nextChoice });
  }

  function handleTermChange(nextTerm: string) {
    requestSeqRef.current += 1;
    dispatch({ type: "setTerm", term: nextTerm });
  }

  function handleProposalChange(nextProposal: string) {
    dispatch({ type: "setProposal", proposal: nextProposal });
  }

  function pickQuickChoice(nextChoice: string) {
    if (state.busy || nextChoice === "") return;
    dispatch({ type: "pickQuick", choice: nextChoice });
    void runTrace(nextChoice, "", true);
  }

  function handleDialogKeyDown(event: KeyboardEvent<HTMLDialogElement>) {
    const el = dialog.current;
    if (el === null) return;
    const focusables = event.key === "Tab" ? collectFocusableElements(el) : [];
    const active = typeof document !== "undefined" ? document.activeElement : null;
    const action = resolveImpactDialogKeyAction(event.key, event.shiftKey, {
      count: focusables.length,
      activeIndex: active instanceof HTMLElement ? focusables.indexOf(active) : -1,
      activeIsDialog: active === el,
      activeInsideDialog: active !== null && el.contains(active),
    });
    if (action.kind === "close") {
      event.preventDefault();
      event.stopPropagation();
      closeDialog(action.restoreFocus);
    } else if (action.kind === "focusFirst") {
      event.preventDefault();
      focusables[0]?.focus();
    } else if (action.kind === "focusLast") {
      event.preventDefault();
      focusables[focusables.length - 1]?.focus();
    } else if (action.kind === "focusDialog") {
      event.preventDefault();
      el.focus();
    }
  }

  function handleDialogPointerDown(event: PointerEvent<HTMLDialogElement>) {
    backdropPointerDownRef.current = event.target === dialog.current;
  }

  function handleDialogClick(event: MouseEvent<HTMLDialogElement>) {
    const clickedBackdrop = backdropPointerDownRef.current && event.target === dialog.current;
    backdropPointerDownRef.current = false;
    if (clickedBackdrop) closeDialog(true);
  }

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        className="zstudio-link impact-trigger"
        data-testid="studio-impact"
        title="因果排查 · 改设定查波及"
        aria-description="改设定查波及"
        aria-haspopup="dialog"
        aria-expanded={state.open}
        onClick={openDialog}
      >
        因果排查
      </button>
      <dialog
        ref={dialog}
        aria-labelledby="impact-title"
        aria-describedby="impact-desc"
        aria-modal="true"
        className="impact-preview"
        data-testid="impact-dialog"
        tabIndex={-1}
        onCancel={(event) => {
          event.preventDefault();
          closeDialog(true);
        }}
        onClose={(event) => {
          // 跳转后可立即重开。上一轮排队的 close 不能关掉新一轮弹窗。
          if (!event.currentTarget.open && openRef.current) closeDialog(true);
        }}
        onKeyDown={handleDialogKeyDown}
        onPointerDown={handleDialogPointerDown}
        onClick={handleDialogClick}
      >
        {state.open && (
          <StudioImpactDialogBody
            listing={listing}
            state={state}
            closeButtonRef={closeButtonRef}
            sourceSelectRef={sourceSelectRef}
            termInputRef={termInputRef}
            changeInputRef={changeInputRef}
            onClose={() => closeDialog(true)}
            onTabChange={handleTabChange}
            onChoiceChange={handleChoiceChange}
            onTermChange={handleTermChange}
            onProposalChange={handleProposalChange}
            onSubmit={() => void runTrace(state.choice, state.term, false)}
            onPickQuick={pickQuickChoice}
            onToggleThreadNote={() => dispatch({ type: "toggleThreadNote" })}
            onOpenRow={openSourceRow}
            onJumpRadarSource={jumpToRadarSource}
          />
        )}
      </dialog>
    </>
  );
}
