import { useRef, useState } from "react";
import type { BookPoint, BookQuoteRef, BookWorkspaceListing, WorkspacePortClient } from "@zhibi/book/client";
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

interface Impact {
  readonly source: StudioSource;
  readonly reason: string;
  readonly direct: boolean;
  readonly paragraph: number;
}

interface Props {
  readonly client: WorkspacePortClient;
  readonly listing: BookWorkspaceListing;
  readonly onOpenSource: (source: StudioSource, instruction?: string) => void;
}

async function traceImpact(client: WorkspacePortClient, listing: BookWorkspaceListing, choice: string, term: string) {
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

  const groups: { chapter: string; title: string; rows: Impact[] }[] = [];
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

export function StudioImpact({ client, listing, onOpenSource }: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [choice, setChoice] = useState("");
  const [term, setTerm] = useState("");
  const [proposal, setProposal] = useState("");
  const [result, setResult] = useState<Awaited<ReturnType<typeof traceImpact>> | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const canTrace = !busy && (choice !== "" || term.trim() !== "");
  async function preview() {
    setResult(null);
    setError(null);
    setBusy(true);
    try {
      setResult(await traceImpact(client, listing, choice, term.trim()));
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      setBusy(false);
    }
  }
  function open(row: Impact, revise: boolean) {
    dialog.current!.close();
    const entity = listing.entities.find((item) => `entity:${item.id}` === choice);
    const subject = choice === "" ? term.trim() : entity === undefined ? "这条伏笔" : entity.name;
    // 预演可以看私有备注和相邻线索，返修只带作者的改动要求和明确选中的操作对象。
    onOpenSource(row.source, revise ? `拟将「${subject}」改为「${proposal.trim()}」。只调整选中的原句，不改其他地方。` : undefined);
  }
  return <>
    <button type="button" className="zstudio-link" data-testid="studio-impact" onClick={() => {
      setResult(null); setError(null); dialog.current!.showModal();
    }}>因果热力</button>
    <dialog ref={dialog} aria-labelledby="impact-title" className="impact-preview">
      <header><h2 id="impact-title">因果热力</h2><button type="button" className="zstudio-link" data-testid="impact-close"
        onClick={() => dialog.current!.close()}>回到书稿</button></header>
      <form onSubmit={(event) => { event.preventDefault(); if (canTrace) void preview(); }}>
        <label>从哪里查<select className="text-input text-input-sans" data-testid="impact-source" value={choice} disabled={busy}
          onChange={(event) => { setChoice(event.target.value); setResult(null); setError(null); }}>
          <option value="">直接输入原设定</option>
          {listing.entities.map((entity) => <option key={entity.id} value={`entity:${entity.id}`}>{entity.kind === "character" ? "人物" : "设定"} · {entity.name}</option>)}
          {listing.book.foreshadows.map((line) => <option key={line.id} value={`thread:${line.id}`}>伏笔 · {line.note}</option>)}
        </select></label>
        {choice === "" && <label>原设定<input className="text-input text-input-sans" data-testid="impact-term" maxLength={1024}
          disabled={busy} value={term} placeholder="人名、道具或关系" onChange={(event) => { setTerm(event.target.value); setResult(null); setError(null); }} /></label>}
        <label>拟改成<input className="text-input text-input-sans" data-testid="impact-change" value={proposal} maxLength={2000}
          placeholder="留空只查据" onChange={(event) => setProposal(event.target.value)} /></label>
        <button type="submit" className="btn btn-primary" data-testid="impact-trace" disabled={!canTrace}>{busy ? "查据中…" : "预演影响"}</button>
      </form>
      {error !== null && <div role="alert" className="error-banner">{error}</div>}
      {result !== null && <div className="impact-report" data-testid="impact-report">
        {result.notices.map((notice) => <p role="status" className="zstudio-notice" key={notice}>{notice}</p>)}
        <header><strong>{result.groups.length === 0 ? "没有可定位的关联原句" : `涉及 ${result.groups.length} 章`}</strong>
          {result.last !== null && <button type="button" className="zstudio-link" data-testid="impact-last" onClick={() => open(result.last!, false)}>
            最后提及 · {result.last.source.quote}</button>}
        </header>
        {result.groups.map(({ chapter, title, rows }) => <section key={chapter} data-testid="impact-chapter" data-chapter-id={chapter}>
          <h3>{title}</h3>
          {rows.map((row, i) => <article key={i} data-testid="impact-row" data-direct={row.direct}>
            <div className="impact-evidence"><span>{row.direct ? "明确关联" : "待核推断"} · 第 {row.paragraph} 段</span>{row.reason}</div>
            <blockquote>{row.source.quote}</blockquote>
            <div className="impact-links"><button className="zstudio-link" type="button" data-testid="impact-jump" onClick={() => open(row, false)}>查看原句</button>
              {proposal.trim() !== "" && <button className="btn btn-ghost" type="button" data-testid="impact-revise" onClick={() => open(row, true)}>只返修此处</button>}
            </div>
          </article>)}
        </section>)}
      </div>}
    </dialog>
  </>;
}
