import { locateBookQuote, type ParsedChapterOutcome } from "./parse.js";
import { locateMentions, makeMentionLexicon } from "./search-content.js";
import type {
  BookChapterSummary, BookEntityDocument, BookForeshadow, BookMaintenanceChapter,
  BookMaintenanceInput, BookPoint, BookPovSpec, BookQuoteRef, BookWorkspaceListing,
} from "./types.js";

export type SourceChapter = Extract<ParsedChapterOutcome, { valid: true }>;

export interface Impact {
  summary: string;
  blockers: string[];
  chapters: BookMaintenanceChapter[];
  entities: string[];
  timeline: string[];
  references: string[];
  foreshadows: string[];
}

export function initialImpact(input: BookMaintenanceInput): Impact {
  const summary = input.kind === "move" ? (input.direction === "up" ? "同卷上移一章" : "同卷下移一章")
    : input.kind === "plant" ? "登记伏笔" : input.kind === "resolve" ? "标记回收" : "撤销回收";
  return { summary, blockers: [], chapters: [], entities: [], timeline: [], references: [], foreshadows: [] };
}

function moveOrders(
  list: readonly BookChapterSummary[], chapterId: string, direction: "up" | "down", impact: Impact,
): Map<string, number> {
  const from = list.findIndex(c => c.id === chapterId);
  const to = from + (direction === "up" ? -1 : 1);
  const selected = list[from];
  const neighbor = list[to];
  if (!selected) throw new Error("没有可唯一定位的目标章节。");
  if (!neighbor || neighbor.volumeId !== selected.volumeId) throw new Error("已到本卷边界，不能跨卷移动。");
  const lo = Math.min(from, to);
  const left = list[lo]!;
  const right = list[lo + 1]!;
  impact.summary = `《${selected.title}》移到《${neighbor.title}》${direction === "up" ? "之前" : "之后"}`;
  const prior = list[lo - 1];
  const following = list[lo + 2];
  const lower = prior?.volumeId === left.volumeId ? prior.order : 0;
  const upper = following?.volumeId === right.volumeId ? following.order : Number.MAX_SAFE_INTEGER;
  if (![lower, left.order, right.order, upper].every(Number.isSafeInteger)) {
    throw new Error("章序超出可精确计算的整数范围。");
  }
  // 优先只改选中章，其次只改相邻章。两侧都没有空位时才交换两个 order。
  const before = left.order - lower > 1 ? lower + Math.floor((left.order - lower) / 2) : null;
  const after = upper - right.order > 1 ? right.order + Math.min(100, Math.floor((upper - right.order) / 2)) : null;
  if (before !== null && (direction === "up" || after === null)) return new Map([[right.id, before], [left.id, left.order]]);
  if (after !== null) return new Map([[right.id, right.order], [left.id, after]]);
  return new Map([[right.id, left.order], [left.id, right.order]]);
}

function nextForeshadow(
  items: readonly BookForeshadow[], input: Exclude<BookMaintenanceInput, { kind: "move" }>, id: string,
): BookForeshadow {
  if (input.kind !== "reopen" && "edge" in input.at) throw new Error("请在正式稿圈选一处原句。");
  if (input.kind === "plant") return { id, note: input.note, plantedAt: input.at };
  const current = items.find(f => f.id === input.id);
  if (!current) throw new Error("未找到唯一有效的伏笔。");
  if (input.kind === "resolve") {
    if (current.resolvedAt) throw new Error("这条伏笔已经回收。");
    return { ...current, resolvedAt: input.at };
  }
  if (!current.resolvedAt) throw new Error("这条伏笔尚未回收。");
  const { resolvedAt, ...reopened } = current;
  return reopened;
}

type Anchor = BookPoint | BookQuoteRef;
type Position = { rank: number; offset: number };

function compare(a: Position, b: Position) {
  return a.rank - b.rank || a.offset - b.offset;
}

export function inspectImpact(
  input: BookMaintenanceInput, proposedId: string, listing: BookWorkspaceListing,
  sources: ReadonlyMap<string, SourceChapter>, entities: readonly BookEntityDocument[], impact: Impact,
): BookForeshadow | null {
  const { chapters, book } = listing;
  const orders = input.kind === "move" ? moveOrders(chapters, input.chapterId, input.direction, impact) : new Map<string, number>();
  const next = input.kind === "move" ? null : nextForeshadow(book.foreshadows, input, proposedId);
  const focus = new Set(orders.keys());
  const items = book.foreshadows.filter(f => f.id !== next?.id);
  const previous = book.foreshadows.find(f => f.id === next?.id);
  if (next) {
    items.push(next);
    impact.summary += `「${next.note}」`;
    for (const at of [next.plantedAt, next.dueAt, next.resolvedAt, previous?.resolvedAt]) if (at) focus.add(at.chapter);
  }
  const shown = new Set(focus);
  const ordered = [...chapters].sort((a, b) => a.volumeIndex - b.volumeIndex ||
    (orders.get(a.id) ?? a.order) - (orders.get(b.id) ?? b.order));
  const rank = new Map(ordered.map((c, i) => [c.id, i]));
  const names = new Map(entities.map(entity => [entity.id, entity.name]));
  const entityLines = new Set<string>();
  const lexicon = makeMentionLexicon(listing.entities);

  function anchor(at: Anchor, label: string, removingResolution = false): Position | undefined {
    const chapter = sources.get(at.chapter);
    const index = rank.get(at.chapter);
    if (!chapter || index === undefined) {
      impact.blockers.push(`${label}引用了无法定位的章节 ${at.chapter}。`);
      return;
    }
    shown.add(at.chapter);
    const where = `《${chapter.title}》`;
    if ("edge" in at) {
      impact.timeline.push(`${label} · ${where}${at.edge === "start" ? "章首" : "章末"}`);
      return { rank: index, offset: at.edge === "start" ? 0 : chapter.body.length };
    }
    const quote = "quote" in at ? at.quote : at.after;
    const hit = locateBookQuote(chapter.body, { quote, prefix: at.prefix, suffix: at.suffix });
    const reference = `${label} · ${where}「${quote}」`;
    if (removingResolution && hit === "missing") {
      impact.summary += "（原回收引文已失效，仅移除该回收点）";
      impact.references.push(`${reference} · 引文或邻文已失效`);
      return;
    }
    impact.references.push(reference);
    if (typeof hit === "string") {
      impact.blockers.push(`${label}在${where}找不到唯一原句，请核对原文和邻文。`);
      return;
    }
    if ("after" in at) impact.timeline.push(`${label} · ${where}「${quote}」之后`);
    return { rank: index, offset: hit.toU16 };
  }

  function touches(...points: (Anchor | null | undefined)[]) {
    return points.some(point => point && focus.has(point.chapter));
  }

  for (const item of items) {
    if (item !== next && !touches(item.plantedAt, item.dueAt, item.resolvedAt)) continue;
    const label = `「${item.note}」`;
    impact.foreshadows.push(`${label} · ${item.resolvedAt ? "已回收" : "待回收"}`);
    const start = anchor(item.plantedAt, label + "埋设");
    if (item === next && input.kind === "reopen" && previous?.resolvedAt) {
      anchor(previous.resolvedAt, label + "原回收", true);
    }
    for (const [at, name] of [[item.dueAt, "预计回收"], [item.resolvedAt, "回收"]] as const) {
      if (!at) continue;
      const end = anchor(at, label + name);
      if (start && end && compare(end, start) < 0) impact.blockers.push(`${label}${name}早于埋设。`);
    }
  }

  function povName(pov: BookPovSpec | null) {
    if (!pov) return "未指定视角";
    const mode = pov.mode === "first_person" ? "第一人称" : pov.mode === "omniscient" ? "全知" : "第三人称有限";
    if (pov.entity && names.has(pov.entity)) entityLines.add(`${names.get(pov.entity)} · 视角人物`);
    return pov.entity ? `${mode} · ${names.get(pov.entity) ?? pov.entity}` : mode;
  }

  for (const chapter of sources.values()) {
    const direct = focus.has(chapter.id);
    const label = `《${chapter.title}》`;
    if (direct) {
      impact.timeline.push(`${label} · 第 ${rank.get(chapter.id)! + 1} 章 · ${povName(chapter.pov)}`);
      for (const mention of locateMentions(chapter.body, lexicon)) {
        for (const id of mention.entities) entityLines.add(`${names.get(id)} · ${label}提及，待核对`);
      }
    }
    if (!direct && !touches(chapter.worldAsOf, ...chapter.povChanges.map(p => p.worldAsOf))) continue;
    shown.add(chapter.id);
    if (chapter.worldAsOf) anchor(chapter.worldAsOf, label + "故事时点");
    const switches = new Set<number>();
    for (const change of chapter.povChanges) {
      const at = anchor(change.at, `${label}切换到${povName(change.pov)}`);
      if (at && switches.has(at.offset)) impact.blockers.push(`${label}在同一处有多个视角切换。`);
      if (at) switches.add(at.offset);
      if (change.worldAsOf) anchor(change.worldAsOf, label + "切换后故事时点");
    }
  }

  for (const entity of entities) {
    const affected = new Set(entity.facts.filter(f => touches(f.validFrom, f.validTo, f.readerFrom,
      f.source === "author" ? null : f.source, f.knowledge.commonFrom, ...f.knowledge.learned.map(v => v.at))));
    const slots = new Set([...affected].flatMap(f => f.slot ? [f.slot] : []));
    const intervals = new Map<string, { from: Position; to?: Position; text: string }[]>();
    for (const fact of entity.facts) {
      if (!affected.has(fact) && !(fact.slot && slots.has(fact.slot))) continue;
      const label = `${entity.name} · ${fact.id}`;
      entityLines.add(`${label} · ${fact.text}`);
      const from = anchor(fact.validFrom, label + " 生效");
      const to = fact.validTo && anchor(fact.validTo, label + " 失效");
      if (from && to && compare(from, to) >= 0) impact.blockers.push(`${label} 失效时点须晚于生效时点。`);
      if (fact.slot && from) {
        const group = intervals.get(fact.slot) ?? [];
        if (group.some(v => v.text !== fact.text && (!v.to || compare(from, v.to) < 0) && (!to || compare(v.from, to) < 0))) {
          impact.blockers.push(`${entity.name} 的「${fact.slot}」有效期重叠，请核对。`);
        }
        group.push({ from, to, text: fact.text });
        intervals.set(fact.slot, group);
      }
      if (fact.readerFrom) anchor(fact.readerFrom, label + " 读者获知");
      else impact.timeline.push(`${label} · 作者私有`);
      if (fact.knowledge.commonFrom) anchor(fact.knowledge.commonFrom, label + " 成为常识");
      for (const { who, at } of fact.knowledge.learned) anchor(at, `${label} · ${names.get(who) ?? who}知情`);
      if (fact.source !== "author") anchor(fact.source, label + " 依据");
    }
  }
  for (const style of listing.styles.profiles) {
    for (const example of style.examples) if (touches(example)) anchor(example, `${style.name}样章`);
  }
  impact.entities.push(...entityLines);
  for (const c of ordered) {
    if (!shown.has(c.id)) continue;
    impact.chapters.push({
      chapterId: c.id, title: c.title, volumeId: c.volumeId, volumeTitle: c.volumeTitle,
      beforeOrder: c.order, afterOrder: orders.get(c.id) ?? c.order, fileHashHex: sources.get(c.id)!.fileHashHex,
    });
  }
  return next;
}
