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
import { exactSpan, locateSpan } from "../shared/studio-contract.js";
import type { StudioSource } from "./StudioNotes.js";
import { errorMessage } from "./chapter-session.js";
import "./studio-impact.css";

interface Anchor {
  readonly ref: BookQuoteRef;
  readonly reason: string;
  readonly mention: boolean;
  readonly hash?: string;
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

export interface ImpactModalState {
  readonly open: boolean;
  readonly bookScopeKey: string;
  readonly choice: string;
  readonly term: string;
  readonly proposal: string;
  readonly prefillSource: "entity" | "quote" | "empty";
  readonly result: ImpactReport | null;
  readonly busy: boolean;
  readonly error: string | null;
  readonly revealThreadNote: boolean;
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
  | { readonly type: "setChoice"; readonly choice: string }
  | { readonly type: "setTerm"; readonly term: string }
  | { readonly type: "setProposal"; readonly proposal: string }
  | { readonly type: "pickQuick"; readonly choice: string }
  | { readonly type: "traceStart" }
  | { readonly type: "traceSuccess"; readonly result: ImpactReport }
  | { readonly type: "traceError"; readonly error: string }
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
    bookScopeKey,
    choice: "",
    term: "",
    proposal: "",
    prefillSource: "empty",
    result: null,
    busy: false,
    error: null,
    revealThreadNote: false,
  };
}

export function impactModalReducer(state: ImpactModalState, action: ImpactModalAction): ImpactModalState {
  switch (action.type) {
    case "open": {
      const initial = resolveImpactInitialContext(action.listing, action.initialEntityId, action.initialQuote);
      return {
        open: true,
        bookScopeKey: action.bookScopeKey,
        choice: initial.choice,
        term: initial.term,
        proposal: "",
        prefillSource: initial.source,
        result: null,
        busy: false,
        error: null,
        revealThreadNote: false,
      };
    }
    case "close":
      return createImpactModalState(state.bookScopeKey);
    case "switchBook":
      return state.bookScopeKey === action.bookScopeKey ? state : createImpactModalState(action.bookScopeKey);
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
  function add(ref: BookQuoteRef, reason: string, mention: boolean, hash?: string) {
    const items = anchors.get(ref.chapter);
    const anchor = { ref, reason, mention, hash };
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

  // 文字检索按相关性限量，不能把排序末项当成书中最后提及。
  const scanTerms: string[] = [];
  for (const name of new Set(names)) {
    const found = await client.find({ kind: "text", query: name });
    if (found.notice !== null) throw new Error(found.notice);
    if (found.hits.length === 32) {
      if (!character) {
        scanTerms.push(name);
        continue;
      }
      notices.add(`「${name}」仅列检索前 32 处；最后提及按角色索引另查。`);
    }
    for (const hit of found.hits) add({ chapter: hit.chapterId, quote: hit.quote, prefix: hit.prefix, suffix: hit.suffix },
      `正文提到「${name}」`, !character, hit.fileHashHex);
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
    const rows: Impact[] = [];
    let previous: Impact | undefined;
    let paragraph = 1;
    let offset = 0;
    for (const { fromU16: from, toU16: to } of sentenceRanges(doc.body)) {
      paragraph += doc.body.slice(offset, from).split("\n").length - 1;
      offset = to;
      const matched = hits.filter((hit) => hit.from < to && hit.to > from);
      const span = exactSpan(doc.body, from, to);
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

export interface StudioImpactDialogBodyProps {
  readonly listing: BookWorkspaceListing;
  readonly state: ImpactModalState;
  readonly closeButtonRef?: RefObject<HTMLButtonElement | null>;
  readonly sourceSelectRef?: RefObject<HTMLSelectElement | null>;
  readonly termInputRef?: RefObject<HTMLInputElement | null>;
  readonly changeInputRef?: RefObject<HTMLInputElement | null>;
  readonly onClose: () => void;
  readonly onChoiceChange: (choice: string) => void;
  readonly onTermChange: (term: string) => void;
  readonly onProposalChange: (proposal: string) => void;
  readonly onSubmit: () => void;
  readonly onPickQuick: (choice: string) => void;
  readonly onToggleThreadNote: () => void;
  readonly onOpenRow: (row: Impact, revise: boolean) => void;
}

export function StudioImpactDialogBody({
  listing,
  state,
  closeButtonRef,
  sourceSelectRef,
  termInputRef,
  changeInputRef,
  onClose,
  onChoiceChange,
  onTermChange,
  onProposalChange,
  onSubmit,
  onPickQuick,
  onToggleThreadNote,
  onOpenRow,
}: StudioImpactDialogBodyProps) {
  const { choice, term, proposal, prefillSource, result, busy, error, revealThreadNote } = state;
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
            <span className="impact-tagline">改设定查波及</span>
          </div>
          <p id="impact-desc" className="impact-subtitle">仅查本机正式稿，定位波及原句后再按处决定是否返修</p>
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
  const previousBookScopeRef = useRef(bookScopeKey);

  // 切书或重新挂载时立即作废在途检索并清空弹窗状态，防止旧书上下文残留。
  useLayoutEffect(() => {
    if (previousBookScopeRef.current === bookScopeKey) return;
    previousBookScopeRef.current = bookScopeKey;
    requestSeqRef.current += 1;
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
      const el = dialog.current;
      if (el !== null && el.open && typeof el.close === "function") el.close();
    };
  }, []);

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
    restoreFocusOnCloseRef.current = false;
    backdropPointerDownRef.current = false;
    openRef.current = false;
    // 先解除顶层模态惰性再交由外部跳转聚焦正文或审改框。
    const el = dialog.current;
    if (el !== null && el.open && typeof el.close === "function") el.close();
    dispatch({ type: "close" });
    onOpenSource(row.source, instruction);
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
            onChoiceChange={handleChoiceChange}
            onTermChange={handleTermChange}
            onProposalChange={handleProposalChange}
            onSubmit={() => void runTrace(state.choice, state.term, false)}
            onPickQuick={pickQuickChoice}
            onToggleThreadNote={() => dispatch({ type: "toggleThreadNote" })}
            onOpenRow={openSourceRow}
          />
        )}
      </dialog>
    </>
  );
}
