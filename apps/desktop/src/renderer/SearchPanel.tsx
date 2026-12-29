import { useEffect, useRef, useState } from "react";
import type { BookEntitySummary, BookFindResult, BookIndexProgress, BookQuoteHit, WorkspacePortClient } from "@zhibi/book/client";
import { errorMessage } from "./chapter-session.js";
import { InkIcon } from "./InkIcon.js";

const MAX_QUERY_LENGTH = 1024;
const BUILDING_POLL_MS = 250;
const SETTLED_POLL_MS = 2_000;
const progressLabels = { building: "索引中", ready: "索引就绪", unavailable: "索引不可用" };

export interface QuoteJump {
  readonly hit: BookQuoteHit;
  readonly isCurrent: () => boolean;
  readonly onNotice: (message: string | null) => void;
}

interface Props {
  readonly client: WorkspacePortClient;
  readonly entities: ReadonlyArray<BookEntitySummary>;
  readonly chapterCount: number;
  readonly hasChapter: boolean;
  readonly isWorkspaceCurrent: (client: WorkspacePortClient) => boolean;
  readonly onLastMention: (entityId: string, indexWasReady: boolean, isCurrent: () => boolean) => Promise<BookFindResult | null>;
  readonly onJump: (jump: QuoteJump) => Promise<void>;
}

export function SearchPanel({ client, entities, chapterCount, hasChapter, isWorkspaceCurrent, onLastMention, onJump }: Props) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [entityId, setEntityId] = useState("");
  const [snapshot, setSnapshot] = useState<{ chapterCount: number; progress: BookIndexProgress | null; error: string | null } | null>(null);
  // 目录变动后先撤掉旧的就绪状态。可索引章数由 Worker 确定，不能直接拿目录数代替。
  const current = snapshot?.chapterCount === chapterCount ? snapshot : null;
  const progress = current?.progress ?? null;
  const progressError = current?.error ?? null;
  const [result, setResult] = useState<{ request: number; hits: ReadonlyArray<BookQuoteHit> } | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [jumpNotice, setJumpNotice] = useState<string | null>(null);
  const latestRequest = useRef(0);

  useEffect(() => () => { latestRequest.current += 1; }, [client]);

  useEffect(() => {
    let active = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const isCurrent = () => active && isWorkspaceCurrent(client);
    async function poll() {
      if (!isCurrent()) return;
      try {
        const status = await client.find({ kind: "status" });
        if (!isCurrent()) return;
        setSnapshot({ chapterCount, progress: status.progress, error: null });
        timer = setTimeout(() => void poll(), status.progress.state === "building" ? BUILDING_POLL_MS : SETTLED_POLL_MS);
      } catch (error) {
        if (isCurrent()) {
          setSnapshot({ chapterCount, progress: null, error: errorMessage(error) });
        }
      }
    }
    void poll();
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [client, isWorkspaceCurrent, chapterCount]);

  function clearResults() {
    latestRequest.current += 1;
    setResult(null);
    setNotice(null);
    setJumpNotice(null);
    return latestRequest.current;
  }

  function isLatest(request: number) {
    return latestRequest.current === request && isWorkspaceCurrent(client);
  }

  async function search(
    find: (isCurrent: () => boolean) => Promise<BookFindResult | null>,
    emptyMessage = "未找到原文。",
  ) {
    const request = clearResults();
    const isCurrent = () => isLatest(request);
    if (!isCurrent()) return;
    setNotice("正在查找…");
    try {
      const found = await find(isCurrent);
      if (!isCurrent()) return;
      if (found === null) {
        setNotice(null);
        return;
      }
      setResult({ request, hits: found.hits });
      const { progress: index, notice: message } = found;
      setNotice(message !== null ? message : found.hits.length > 0 ? null :
        index.state === "unavailable" ? index.message : index.state === "ready" ? emptyMessage : "索引尚未完成。");
    } catch (error) {
      if (isCurrent()) setNotice(errorMessage(error));
    }
  }

  const characters = entities.filter((entity) => entity.kind === "character");
  const selected = characters.find((entity) => entity.id === entityId);
  const terms = query.trim();
  const unavailable = progress?.state === "unavailable";

  return (
    <section className="rail-section search-panel" aria-label="原文搜索">
      <div className="rail-heading search-heading">
        <button type="button" className="btn btn-ghost search-pill-trigger" data-testid="search-toggle" aria-expanded={open}
          onClick={() => {
            if (open) clearResults();
            setOpen(!open);
          }}><InkIcon name="search" size={13} /><span>搜索正文与角色…</span></button>
        <span className="save-status" role="status" data-testid="index-progress" data-state={progress?.state}
          data-indexed={progress?.indexed} data-total={progress?.total}>
          {progress !== null ? `${progressLabels[progress.state]} · ${progress.indexed}/${progress.total}` :
            progressError === null ? "索引中…" : "索引异常"}
        </span>
      </div>
      {progressError !== null && <div className="search-notice notice-box">{progressError}</div>}
      {unavailable && <div className="search-notice notice-box">{progress.message}</div>}
      {open && <>
        <form className="search-row" role="search" onSubmit={(event) => {
          event.preventDefault();
          if (terms.length === 0 || terms.length > MAX_QUERY_LENGTH || unavailable) return;
          void search(() => client.find({ kind: "text", query: terms }));
        }}>
          <input className="text-input text-input-sans" type="search" aria-label="搜索正文" data-testid="search-query"
            autoFocus maxLength={MAX_QUERY_LENGTH} value={query} placeholder="输入词句" spellCheck={false}
            onKeyDown={(event) => {
              if (event.key === "Enter" && event.nativeEvent.isComposing) event.preventDefault();
            }}
            onChange={(event) => {
              setQuery(event.target.value);
              clearResults();
            }} />
          <button type="submit" className="btn" data-testid="search-submit"
            disabled={terms.length === 0 || terms.length > MAX_QUERY_LENGTH || unavailable}>查找</button>
        </form>
        <div className="search-row">
          <select className="text-input text-input-sans" aria-label="角色" data-testid="search-entity"
            value={selected === undefined ? "" : selected.id} disabled={characters.length === 0}
            onChange={(event) => {
              setEntityId(event.target.value);
              clearResults();
            }}>
            <option value="">选择角色</option>
            {characters.map((entity) => <option key={entity.id} value={entity.id}>{entity.name}</option>)}
          </select>
          <button type="button" className="btn" data-testid="search-last-mention"
            disabled={!hasChapter || selected === undefined || unavailable}
            onClick={() => void search(
              (isCurrent) => onLastMention(entityId, progress?.state === "ready", isCurrent),
              `当前光标之前未提及「${selected?.name ?? "该角色"}」（可将光标移至后章末尾再查）。`,
            )}>最后提及</button>
        </div>
        {notice !== null && <div className="search-notice" role="status">{notice}</div>}
        {jumpNotice !== null && <div className="search-notice notice-box" role="status" data-testid="quote-jump-notice">{jumpNotice}</div>}
        {result !== null && result.hits.length > 0 && <div className="search-results">
          {result.hits.map((hit) => <button key={`${hit.chapterId}:${hit.fromU16}:${hit.toU16}`} type="button"
            className="nav-item" data-testid="search-result" data-chapter-id={hit.chapterId}
            data-from-u16={hit.fromU16} data-to-u16={hit.toU16}
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => {
              const isCurrent = () => isLatest(result.request);
              if (!isCurrent()) return;
              setJumpNotice(null);
              void onJump({ hit, isCurrent, onNotice: setJumpNotice });
            }}>
            <span className="nav-item-title">{hit.chapterTitle}</span>
            <span className="search-snippet">{hit.prefix}<mark>{hit.quote}</mark>{hit.suffix}</span>
          </button>)}
        </div>}
      </>}
    </section>
  );
}
