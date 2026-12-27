import { useMemo, useState } from "react";
import type {
  BookEntityDocument,
  BookFact,
  BookPoint,
  BookQuoteRef,
  BookWorkspaceListing,
  WorkspacePortClient,
} from "@zhibi/book/client";
import { InkIcon } from "./InkIcon.js";
import { anchorableChapters, StudioFactForm } from "./StudioFactForm.js";
import "./entity-panel.css";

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

export function entityKindLabel(kind: string | null | undefined): string {
  const trimmed = kind?.trim() ?? "";
  if (trimmed.length === 0) return "设定";
  return ENTITY_KIND_LABELS.get(trimmed.toLowerCase()) ?? trimmed;
}

export function formatEntitySidebarBadge(
  kind: string | null | undefined,
  factCount: number,
): string {
  const label = entityKindLabel(kind);
  return factCount > 0 ? `${label} · ${factCount} 条设定` : label;
}

export function formatForeshadowExcerpt(note: string, maxChars = 24): string {
  const normalized = note.replace(/\s+/g, " ").trim();
  if (normalized.length === 0) return "";
  const chars = Array.from(normalized);
  if (chars.length <= maxChars) return normalized;
  return `${chars.slice(0, maxChars).join("")}…`;
}

type ChapterTitleLookup = ReadonlyMap<string, string> | Readonly<Record<string, string>>;

function lookupChapterTitle(chapterId: string, titles?: ChapterTitleLookup): string | undefined {
  if (!titles) return undefined;
  if (titles instanceof Map) return titles.get(chapterId);
  return Object.hasOwn(titles, chapterId) ? (titles as Readonly<Record<string, string>>)[chapterId] : undefined;
}

export function formatBookPointLabel(
  point: BookPoint | null | undefined,
  chapterTitles?: ChapterTitleLookup,
  options?: { readonly nullLabel?: string; readonly maxQuoteChars?: number },
): string {
  if (point === null || point === undefined) {
    return options?.nullLabel ?? "尚未向读者揭示";
  }
  const title = lookupChapterTitle(point.chapter, chapterTitles);
  const chapterLabel = title && title.trim().length > 0 ? `《${title.trim()}》` : `章节 ${point.chapter}`;
  if ("edge" in point) {
    return `${chapterLabel}${point.edge === "start" ? "章首" : "章末"}`;
  }
  const excerpt = formatForeshadowExcerpt(point.after, options?.maxQuoteChars ?? 18);
  return excerpt.length > 0 ? `${chapterLabel}「${excerpt}」之后` : `${chapterLabel}原句之后`;
}

export function formatFactTimeline(
  fact: Pick<BookFact, "validFrom" | "validTo" | "readerFrom">,
  chapterTitles?: ChapterTitleLookup,
): string {
  const parts: string[] = [`自${formatBookPointLabel(fact.validFrom, chapterTitles)}起生效`];
  if (fact.validTo !== undefined) {
    parts.push(`至${formatBookPointLabel(fact.validTo, chapterTitles)}止`);
  }
  parts.push(
    fact.readerFrom === null
      ? "尚未向读者揭示"
      : `读者自${formatBookPointLabel(fact.readerFrom, chapterTitles)}可知`,
  );
  return parts.join(" · ");
}

export function formatFactKnowledge(
  fact: Pick<BookFact, "knowledge">,
  chapterTitles?: ChapterTitleLookup,
  entityNames?: ReadonlyMap<string, string>,
): readonly string[] {
  const lines: string[] = [];
  if (fact.knowledge.commonFrom !== undefined) {
    lines.push(`成为常识：自${formatBookPointLabel(fact.knowledge.commonFrom, chapterTitles)}起`);
  }
  if (fact.knowledge.learned.length > 0) {
    const entries = fact.knowledge.learned.map((record) => {
      const name = entityNames?.get(record.who) ?? record.who;
      return `${name}（${formatBookPointLabel(record.at, chapterTitles)}）`;
    });
    lines.push(`知情人物：${entries.join("、")}`);
  }
  return lines;
}

type EditorMode =
  | null
  | { readonly kind: "add" }
  | { readonly kind: "edit"; readonly factId: string };

export interface EntityPanelProps {
  readonly doc: BookEntityDocument;
  readonly listing: BookWorkspaceListing;
  readonly client: WorkspacePortClient | null;
  readonly chapterTitles: ReadonlyMap<string, string>;
  readonly onTraceSource: (anchor: BookQuoteRef) => void;
  readonly onFactSaved: (entityId: string) => Promise<void>;
  readonly onReloadEntity: (entityId: string) => Promise<BookEntityDocument | null>;
  readonly onCreateFirstChapter?: () => void;
}

export function EntityPanel({
  doc,
  listing,
  client,
  chapterTitles,
  onTraceSource,
  onFactSaved,
  onReloadEntity,
  onCreateFirstChapter,
}: EntityPanelProps) {
  const [editorMode, setEditorMode] = useState<EditorMode>(null);

  const entityNames = useMemo(() => {
    const map = new Map<string, string>();
    for (const item of listing.entities) map.set(item.id, item.name);
    return map;
  }, [listing.entities]);

  const anchors = useMemo(() => anchorableChapters(listing.chapters), [listing.chapters]);

  return (
    <article className="entity-panel" data-testid="entity-viewer">
      <header className="doc-header entity-card-head">
        <div className="entity-card-main">
          <div className="entity-card-badges">
            <span className="entity-kind-pill" data-testid="entity-kind-label">
              {entityKindLabel(doc.entityKind)}
            </span>
            <span className="entity-count-pill" data-testid="entity-fact-count">
              {doc.facts.length > 0 ? `${doc.facts.length} 条设定` : "暂无设定"}
            </span>
          </div>
          <h1 className="entity-title" data-testid="entity-name">{doc.name}</h1>
          {doc.aliases.length > 0 && (
            <div className="entity-aliases" data-testid="entity-aliases">
              <span className="entity-aliases-label">别名</span>
              {doc.aliases.map((alias) => (
                <span key={alias} className="entity-alias-chip">{alias}</span>
              ))}
            </div>
          )}
        </div>
        <div className="entity-card-actions">
          <button
            type="button"
            className="btn btn-primary"
            data-testid="entity-add-fact-btn"
            disabled={client === null}
            onClick={() => setEditorMode({ kind: "add" })}
          >
            <InkIcon name="add" size={14} />新增设定
          </button>
        </div>
      </header>

      {editorMode !== null && client !== null && (
        <section className="entity-editor-sheet" data-testid="entity-fact-editor">
          <StudioFactForm
            key={`${doc.id}:${editorMode.kind === "edit" ? editorMode.factId : "add"}`}
            listing={listing}
            client={client}
            authorMode={
              editorMode.kind === "add"
                ? { kind: "add-fact", entity: doc }
                : { kind: "edit-fact", entity: doc, factId: editorMode.factId }
            }
            onClose={() => setEditorMode(null)}
            onOpenQuoteRef={onTraceSource}
            onCreateFirstChapter={onCreateFirstChapter}
            onReloadEntity={onReloadEntity}
            onSaved={(savedId) => {
              setEditorMode(null);
              void onFactSaved(savedId ?? doc.id);
            }}
          />
        </section>
      )}

      <section className="facts-list entity-facts-section" data-testid="entity-facts" aria-label="已登记设定事实">
        {doc.facts.length === 0 && doc.diagnostics.length === 0 && (
          <div className="entity-empty-facts" data-testid="entity-empty-facts">
            <p>还没有为「{doc.name}」登记设定事实。</p>
            {anchors.length === 0 && listing.chapters.length === 0 && onCreateFirstChapter !== undefined ? (
              <div className="entity-empty-actions">
                <span>登记设定需要章节时间锚点，请先新建第一章。</span>
                <button
                  type="button"
                  className="btn btn-primary"
                  data-testid="entity-create-first-chapter"
                  onClick={onCreateFirstChapter}
                >
                  新建第一章
                </button>
              </div>
            ) : (
              client !== null && editorMode === null && (
                <button
                  type="button"
                  className="btn"
                  onClick={() => setEditorMode({ kind: "add" })}
                >
                  <InkIcon name="add" size={14} />添加首条设定
                </button>
              )
            )}
          </div>
        )}

        {doc.facts.map((fact) => {
          const knowledgeLines = formatFactKnowledge(fact, chapterTitles, entityNames);
          const isEditingThis = editorMode?.kind === "edit" && editorMode.factId === fact.id;
          return (
            <div
              key={fact.id}
              className="fact-card entity-fact-card"
              data-testid="entity-fact-card"
              data-fact-id={fact.id}
              data-editing={isEditingThis || undefined}
            >
              <div className="entity-fact-top">
                <div className="entity-fact-statuses">
                  <span
                    className="entity-status-pill"
                    data-testid="entity-fact-visibility"
                    data-tone={fact.readerFrom === null ? "private" : "public"}
                  >
                    {fact.readerFrom === null ? "仅作者可见 · 不发给 AI" : "读者可知"}
                  </span>
                  <span
                    className="entity-status-pill"
                    data-testid="entity-fact-source-kind"
                    data-tone={fact.source === "author" ? "author" : "quote"}
                  >
                    {fact.source === "author" ? "作者设定" : "原句依据"}
                  </span>
                  {fact.slot !== undefined && (
                    <span className="entity-status-pill" data-tone="slot">
                      {fact.slot.trim() === "状态" ? "当前状态" : `同类状态 · ${fact.slot}`}
                    </span>
                  )}
                </div>
                <button
                  type="button"
                  className="btn btn-ghost entity-fact-edit-btn"
                  data-testid={`entity-edit-fact-${fact.id}`}
                  disabled={client === null}
                  onClick={() => setEditorMode({ kind: "edit", factId: fact.id })}
                >
                  <InkIcon name="edit" size={13} />修订
                </button>
              </div>

              <div className="fact-text">{fact.text}</div>

              {fact.source !== "author" && (
                <div className="entity-fact-quote-bar">
                  <span className="entity-fact-quote-text" title={fact.source.quote}>
                    原句：{chapterTitles.get(fact.source.chapter)
                      ? `《${chapterTitles.get(fact.source.chapter)}》`
                      : `章节 ${fact.source.chapter}`}「{formatForeshadowExcerpt(fact.source.quote, 36)}」
                  </span>
                  <button
                    type="button"
                    className="zstudio-link"
                    data-testid="studio-fact-source"
                    onClick={() => { if (fact.source !== "author") onTraceSource(fact.source); }}
                  >
                    查看原句依据
                  </button>
                </div>
              )}

              <div className="fact-timeline" data-testid="entity-fact-timeline">
                {formatFactTimeline(fact, chapterTitles)}
              </div>

              {knowledgeLines.length > 0 && (
                <div className="entity-fact-knowledge" data-testid="entity-fact-knowledge">
                  {knowledgeLines.map((line) => (
                    <div key={line}>{line}</div>
                  ))}
                </div>
              )}
            </div>
          );
        })}

        {doc.diagnostics.map((diagnostic) => (
          <div key={diagnostic.field} className="fact-card entity-fact-diagnostic" data-testid="entity-fact-needs-review">
            <div className="doc-meta-row">
              <span className="badge badge-warn">待复核</span>
              <span className="nav-item-meta">该条设定缺少生效章节或知情范围，补全前不会发给 AI</span>
            </div>
            {diagnostic.evidence?.text !== undefined && <div className="fact-text">{diagnostic.evidence.text}</div>}
            <div className="nav-item-meta">{diagnostic.message}</div>
          </div>
        ))}
      </section>

      <details className="entity-source-drawer" data-testid="entity-yaml-drawer">
        <summary className="entity-source-summary" data-testid="entity-yaml-toggle">
          高级 · 查看底层原件
        </summary>
        <div className="entity-source-body">
          <div className="doc-meta-row">
            <span className="mono-tag" data-testid="doc-id">{doc.id}</span>
            <span className="mono-tag" data-testid="doc-relpath">{doc.relPath}</span>
            <span className="mono-tag">
              {doc.hasBom ? "UTF-8 BOM" : "UTF-8"} · {doc.lineEnding}
            </span>
          </div>
          <pre className="raw-block" data-testid="entity-raw-yaml">
            {doc.rawText}
          </pre>
        </div>
      </details>
    </article>
  );
}

export interface EntityCreatePanelProps {
  readonly listing: BookWorkspaceListing;
  readonly client: WorkspacePortClient;
  readonly onCancel: () => void;
  readonly onCreated: (entityId: string) => Promise<void>;
  readonly onCreateFirstChapter?: () => void;
}

export function EntityCreatePanel({
  listing,
  client,
  onCancel,
  onCreated,
  onCreateFirstChapter,
}: EntityCreatePanelProps) {
  return (
    <article className="entity-panel entity-create-panel" data-testid="entity-create-panel">
      <section className="entity-editor-sheet">
        <StudioFactForm
          key={`create:${listing.mountId}`}
          listing={listing}
          client={client}
          authorMode={{ kind: "create-entity" }}
          onClose={onCancel}
          onCreateFirstChapter={onCreateFirstChapter}
          onSaved={(savedId) => {
            if (savedId !== undefined) void onCreated(savedId);
            else onCancel();
          }}
        />
      </section>
    </article>
  );
}
