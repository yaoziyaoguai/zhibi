import { useRef, type KeyboardEvent, type ReactNode } from "react";
import type {
  BookChapterSummary,
  BookDiagnosticEntry,
  BookMaintenanceInput,
  BookPoint,
  BookQuoteRef,
  BookRecoveryCandidate,
  BookWorkspaceListing,
  WorkspacePortClient,
} from "@zhibi/book/client";
import { formatEntitySidebarBadge } from "./EntityPanel.js";
import { InkIcon } from "./InkIcon.js";
import type { ChapterBeatPlan } from "../shared/studio-contract.js";
import "./navigation.css";
import "./director-workbench.css";

export type RailTab = "chapters" | "entities" | "threads";

export const RAIL_TAB_ORDER: readonly RailTab[] = ["chapters", "entities", "threads"];

const DIAGNOSTIC_BADGE_LABELS: Readonly<Record<string, string>> = {
  INVALID_FACT: "设定待补全",
  DUPLICATE_CHAPTER_ORDER: "章节序号重复",
  DUPLICATE_CHAPTER_ID: "章节标识冲突",
  OUTSIDE_SYMLINK: "越界链接已拦截",
  INVALID_STYLES_YAML: "文风档案待检查",
  INVALID_STYLE_EXAMPLE: "文风档案待检查",
  ORPHAN_VOLUME: "未登记卷目录",
  BROKEN_OR_NON_REGULAR_FILE: "文件不可读",
};

export function formatDiagnosticBadge(code: string): string {
  return DIAGNOSTIC_BADGE_LABELS[code] ?? "原件待核对";
}

export function resolveRailTabKey(current: RailTab, key: string): RailTab | null {
  const index = RAIL_TAB_ORDER.indexOf(current);
  if (index === -1) return null;
  if (key === "ArrowRight") return RAIL_TAB_ORDER[(index + 1) % RAIL_TAB_ORDER.length] ?? null;
  if (key === "ArrowLeft") return RAIL_TAB_ORDER[(index - 1 + RAIL_TAB_ORDER.length) % RAIL_TAB_ORDER.length] ?? null;
  if (key === "Home") return RAIL_TAB_ORDER[0] ?? null;
  if (key === "End") return RAIL_TAB_ORDER[RAIL_TAB_ORDER.length - 1] ?? null;
  return null;
}

export interface BookRailProps {
  readonly listing: BookWorkspaceListing;
  readonly client: WorkspacePortClient | null;
  readonly studioAvailable: boolean;
  readonly busy: boolean;
  readonly hasSelection: boolean;
  readonly selectionKey: string | null;
  readonly activeTab: RailTab;
  readonly onTabChange: (tab: RailTab) => void;
  readonly collapsedVolumes: ReadonlySet<string>;
  readonly onToggleVolume: (volumeId: string) => void;
  readonly openThreadIds: ReadonlySet<string>;
  readonly onToggleThread: (threadId: string) => void;
  readonly chaptersByVolume: ReadonlyMap<string, ReadonlyArray<BookChapterSummary>>;
  readonly chapterTitleMap: ReadonlyMap<string, string>;
  readonly diagnosticItems: ReadonlyArray<BookDiagnosticEntry>;
  readonly recoveries: ReadonlyArray<BookRecoveryCandidate>;
  readonly searchSlot: ReactNode;
  readonly impactSlot: ReactNode;
  readonly onCreateChapter: (volumeId: string, chapterCount: number) => void;
  readonly onReadById: (id: string) => void;
  readonly onReadDiagnosticPath: (diagnosticPath: string) => void;
  readonly onBeginMaintenance: (action: BookMaintenanceInput | { kind: "plant" } | { kind: "resolve"; id: string }) => void;
  readonly onOpenMatrix: () => void;
  readonly onTraceSource: (anchor: BookPoint | BookQuoteRef, discuss: boolean) => void;
  readonly onStartCreateEntity: () => void;
  readonly onShowCandidate: (item: BookRecoveryCandidate) => void;
  readonly onOpenStyleWorkshop?: () => void;
  readonly plannedChapters?: readonly ChapterBeatPlan[];
  readonly onMaterializePlannedChapter?: (plan: ChapterBeatPlan) => void;
}

export function BookRail({
  listing,
  client,
  studioAvailable,
  busy,
  hasSelection,
  selectionKey,
  activeTab,
  onTabChange,
  collapsedVolumes,
  onToggleVolume,
  openThreadIds,
  onToggleThread,
  chaptersByVolume,
  chapterTitleMap,
  diagnosticItems,
  recoveries,
  searchSlot,
  impactSlot,
  onCreateChapter,
  onReadById,
  onReadDiagnosticPath,
  onBeginMaintenance,
  onOpenMatrix,
  onTraceSource,
  onStartCreateEntity,
  onShowCandidate,
  onOpenStyleWorkshop,
  plannedChapters,
  onMaterializePlannedChapter,
}: BookRailProps) {
  const tabRefs = useRef<Partial<Record<RailTab, HTMLButtonElement | null>>>({});

  const hasDiagnostics =
    listing.pausedChapterIds.length > 0 ||
    listing.pausedEntityIds.length > 0 ||
    diagnosticItems.length > 0;
  const hasPinnedAlerts = hasDiagnostics || recoveries.length > 0;

  function handleTabKeyDown(event: KeyboardEvent<HTMLButtonElement>, current: RailTab) {
    if (event.nativeEvent.isComposing || event.altKey || event.ctrlKey || event.metaKey) return;
    const next = resolveRailTabKey(current, event.key);
    if (next === null) return;
    event.preventDefault();
    onTabChange(next);
    tabRefs.current[next]?.focus();
  }

  const tabs: ReadonlyArray<{
    readonly id: RailTab;
    readonly testId: "nav-chapters" | "nav-entities" | "nav-threads";
    readonly label: string;
    readonly count: number;
  }> = [
    { id: "chapters", testId: "nav-chapters", label: "目录", count: listing.chapters.length },
    { id: "entities", testId: "nav-entities", label: "设定", count: listing.entities.length },
    { id: "threads", testId: "nav-threads", label: "伏笔与大纲", count: listing.book.foreshadows.length },
  ];

  return (
    <aside className="rail-left rail-tabbed" aria-label="卷章目录、设定集与原件诊断">
      <div className="rail-sticky-top">
        {searchSlot}
        <div className="rail-tabs" role="tablist" aria-label="书库导航">
          {tabs.map((tab) => {
            const selected = activeTab === tab.id;
            return (
              <button
                key={tab.id}
                ref={(node) => {
                  tabRefs.current[tab.id] = node;
                }}
                id={`rail-tab-${tab.id}`}
                type="button"
                role="tab"
                className="rail-tab-btn"
                data-testid={tab.testId}
                aria-selected={selected}
                aria-controls={`rail-panel-${tab.id}`}
                tabIndex={selected ? 0 : -1}
                onClick={() => onTabChange(tab.id)}
                onKeyDown={(event) => handleTabKeyDown(event, tab.id)}
              >
                <span className="rail-tab-label">{tab.label}</span>
                {tab.count > 0 && <span className="rail-tab-count">{tab.count}</span>}
              </button>
            );
          })}
        </div>
      </div>

      {hasPinnedAlerts && (
        <div className="rail-pinned-alerts" data-testid="rail-pinned-alerts">
          {hasDiagnostics && (
            <section className="rail-section rail-alert-block" data-testid="workspace-diagnostics-section">
              <div className="rail-heading rail-alert-heading">
                <span>冲突与异常原件</span>
                <span>{diagnosticItems.length} 条</span>
              </div>

              {listing.pausedChapterIds.map((group) => (
                <div
                  key={group.id}
                  className="paused-card"
                  data-testid={`paused-chapter-${group.id}`}
                >
                  <div className="paused-card-head">
                    <span>章 ID {group.id} · 按 ID 读取已暂停</span>
                    <button
                      type="button"
                      className="btn btn-ghost paused-probe-btn"
                      data-testid={`probe-paused-id-${group.id}`}
                      onClick={() => onReadById(group.id)}
                    >
                      校验按 ID 暂停
                    </button>
                  </div>
                  <div className="paused-card-paths">{group.paths.join(" | ")}</div>
                </div>
              ))}

              {listing.pausedEntityIds.map((group) => (
                <div
                  key={group.id}
                  className="paused-card"
                  data-testid={`paused-entity-${group.id}`}
                >
                  <div className="paused-card-head">
                    <span>实体 ID {group.id} · 待复核</span>
                  </div>
                  <div className="paused-card-paths">
                    {group.reason}：{group.paths.join(" | ")}
                  </div>
                </div>
              ))}

              {diagnosticItems.map((diag, idx) => (
                <button
                  key={`${diag.diagnosticPath}::${diag.code}::${idx}`}
                  type="button"
                  className="nav-item"
                  data-testid={`diagnostic-item-${diag.diagnosticPath}`}
                  data-diagnostic-path={diag.diagnosticPath}
                  data-diagnostic-code={diag.code}
                  data-active={selectionKey === `diag:${diag.diagnosticPath}`}
                  onClick={() => {
                    if (diag.previewable) {
                      onReadDiagnosticPath(diag.diagnosticPath);
                    } else if (diag.code === "DUPLICATE_CHAPTER_ORDER" && diag.chapterId) {
                      onReadById(diag.chapterId);
                    }
                  }}
                >
                  <div className="nav-item-main">
                    <span className="badge badge-conflict" title={diag.code}>
                      {formatDiagnosticBadge(diag.code)}
                    </span>
                    {diag.line !== undefined && (
                      <span className="badge badge-warn">
                        L{diag.line}
                        {diag.column !== undefined ? `:${diag.column}` : ""}
                      </span>
                    )}
                  </div>
                  <div className="nav-item-meta">{diag.diagnosticPath}</div>
                  <div className="nav-item-desc">{diag.message}</div>
                </button>
              ))}
            </section>
          )}

          {recoveries.length > 0 && (
            <section className="rail-section rail-alert-block rail-recovery-block" aria-label="待处理的本机稿">
              <div className="rail-heading rail-alert-heading">
                <span>本机恢复稿</span>
                <span>{recoveries.length}</span>
              </div>
              {recoveries.map((item) => (
                <button
                  key={item.saveId}
                  type="button"
                  className="nav-item"
                  disabled={client === null}
                  data-testid={`recovery-item-${item.saveId}`}
                  onClick={() => onShowCandidate(item)}
                >
                  <span className="nav-item-title">{item.relPath.split("/").at(-1)}</span>
                  <span className="nav-item-meta">
                    {new Date(item.updatedAt).toLocaleString("zh-CN")} · 版本 {item.editSeq}
                  </span>
                </button>
              ))}
            </section>
          )}
        </div>
      )}

      <div className="rail-scroll-body">
        <section
          id="rail-panel-chapters"
          role="tabpanel"
          aria-labelledby="rail-tab-chapters"
          className="rail-section"
          hidden={activeTab !== "chapters"}
        >
          <div className="rail-heading">
            <span>卷章目录</span>
            <span>{listing.chapters.length} 章</span>
          </div>

          {listing.book.volumes.length === 0 && (
            <div className="empty-volume-note">暂无已登记卷</div>
          )}

          {listing.book.volumes.map((vol, volIndex) => {
            const volChapters = chaptersByVolume.get(vol.id) ?? [];
            const collapsed = collapsedVolumes.has(vol.id);
            const canReorder = volChapters.length > 1;
            const isTargetPlanVolume = volIndex === listing.book.volumes.length - 1;
            const unmaterializedPlans = isTargetPlanVolume
              ? (plannedChapters ?? []).filter((plan) => {
                  if (plan.chapterId) return false;
                  const narrativeMatch = listing.chapters[plan.order - 1];
                  if (narrativeMatch !== undefined) {
                    const alreadyClaimed = (plannedChapters ?? []).some((p) => p.chapterId === narrativeMatch.id);
                    if (!alreadyClaimed) return false;
                  }
                  return true;
                })
              : [];
            return (
              <div
                key={vol.id}
                className="volume-block"
                data-testid={`volume-section-${vol.id}`}
                data-collapsed={collapsed || undefined}
              >
                <div className="volume-title">
                  <button
                    type="button"
                    className="volume-toggle-btn"
                    data-testid={`volume-toggle-${vol.id}`}
                    aria-expanded={!collapsed}
                    title={vol.title}
                    onClick={() => onToggleVolume(vol.id)}
                  >
                    <InkIcon name={collapsed ? "right" : "down"} size={13} />
                    <span className="volume-toggle-title">{vol.title}</span>
                    {volChapters.length > 0 && (
                      <span className="volume-toggle-count">{volChapters.length}</span>
                    )}
                  </button>
                  <button
                    type="button"
                    className="btn btn-ghost new-chapter-btn"
                    aria-label={`在${vol.title}新建章节`}
                    data-testid={`new-chapter-${vol.id}`}
                    disabled={client === null || busy}
                    onClick={() => onCreateChapter(vol.id, volChapters.length)}
                  >
                    <InkIcon name="add" size={14} />新章
                  </button>
                </div>

                {!collapsed && (
                  volChapters.length === 0 && unmaterializedPlans.length === 0 ? (
                    <div className="empty-volume-note">本卷暂无可读章节</div>
                  ) : (
                    <>
                      {volChapters.map((ch, index) => (
                        <div key={ch.id} className="chapter-row">
                          <button
                            type="button"
                            aria-keyshortcuts="Alt+ArrowUp Alt+ArrowDown"
                            onKeyDown={(event) => {
                              if (!event.altKey || event.nativeEvent.isComposing || event.repeat ||
                                (event.key !== "ArrowUp" && event.key !== "ArrowDown")) return;
                              event.preventDefault();
                              onBeginMaintenance({ kind: "move", chapterId: ch.id, direction: event.key === "ArrowUp" ? "up" : "down" });
                            }}
                            className="nav-item"
                            data-testid={`chapter-item-${ch.id}`}
                            data-chapter-id={ch.id}
                            title={`${ch.title} · ${ch.relPath} · ${ch.id} · order ${ch.order}`}
                            aria-current={selectionKey === `id:${ch.id}` ? "page" : undefined}
                            data-active={selectionKey === `id:${ch.id}`}
                            onClick={() => onReadById(ch.id)}
                          >
                            <div className="nav-item-main">
                              <span className="chapter-number">{String(index + 1).padStart(2, "0")}</span>
                              <span className="nav-item-title">{ch.title}</span>
                            </div>
                            {ch.hasOrderConflict && <div className="nav-item-meta">同卷 order 重复 · {ch.order}</div>}
                          </button>
                          {canReorder && (
                            <div className="chapter-step">
                              {(["up", "down"] as const).map((direction) => {
                                const up = direction === "up";
                                const label = (up ? "前移" : "后移") + "《" + ch.title + "》";
                                return (
                                  <button
                                    key={direction}
                                    type="button"
                                    data-testid={"chapter-" + direction + "-" + ch.id}
                                    title={label + (up ? " · ⌥ ↑" : " · ⌥ ↓")}
                                    aria-label={label}
                                    disabled={client === null || busy || (up ? index === 0 : index === volChapters.length - 1)}
                                    onClick={() => onBeginMaintenance({ kind: "move", chapterId: ch.id, direction })}
                                  >
                                    <InkIcon name={direction} size={14} />
                                  </button>
                                );
                              })}
                            </div>
                          )}
                        </div>
                      ))}
                      {unmaterializedPlans.map((plan) => (
                        <button
                          key={`planned-${plan.order}`}
                          type="button"
                          className="rail-planned-chapter"
                          data-testid="rail-planned-chapter"
                          data-planned-order={plan.order}
                          disabled={client === null || busy}
                          title={`${plan.phaseLabel || `第 ${plan.order} 章`} · 爽点：${plan.corePayoff}`}
                          onClick={() => onMaterializePlannedChapter?.(plan)}
                        >
                          <span className="rail-planned-main">
                            <span className="chapter-number">{String(plan.order).padStart(2, "0")}</span>
                            <span className="rail-planned-title">{plan.title}</span>
                          </span>
                          <span className="rail-planned-tag">待写</span>
                        </button>
                      ))}
                    </>
                  )
                )}
              </div>
            );
          })}
        </section>

        <section
          id="rail-panel-entities"
          role="tabpanel"
          aria-labelledby="rail-tab-entities"
          className="rail-section"
          hidden={activeTab !== "entities"}
        >
          <div className="rail-heading">
            <span>人物与设定</span>
            <span className="rail-heading-actions">
              <span>{listing.entities.length} 项</span>
              <button
                type="button"
                className="btn btn-ghost new-chapter-btn"
                data-testid="new-entity-btn"
                disabled={client === null || busy}
                onClick={onStartCreateEntity}
              >
                <InkIcon name="add" size={13} />新建
              </button>
            </span>
          </div>
          {listing.entities.length === 0 ? (
            <div className="empty-volume-note">暂无人物或设定，点右上角「新建」登记角色或世界设定。</div>
          ) : (
            listing.entities.map((ent) => (
              <button
                key={ent.id}
                type="button"
                className="nav-item"
                data-testid={`entity-item-${ent.id}`}
                data-entity-id={ent.id}
                data-active={selectionKey === `id:${ent.id}`}
                onClick={() => onReadById(ent.id)}
              >
                <div className="nav-item-main">
                  <span className="nav-item-title">{ent.name}</span>
                  <span className="badge badge-neutral">
                    {formatEntitySidebarBadge(ent.kind, ent.factCount)}
                  </span>
                </div>
                {ent.aliases.length > 0 && <div className="nav-item-meta">{ent.aliases.join(" / ")}</div>}
              </button>
            ))
          )}
        </section>

        <section
          id="rail-panel-threads"
          role="tabpanel"
          aria-labelledby="rail-tab-threads"
          className="rail-section"
          aria-label="剧情与伏笔"
          hidden={activeTab !== "threads"}
        >
          <div className="rail-heading">
            <span>剧情与伏笔</span>
            <span>{listing.book.foreshadows.length} 条</span>
          </div>

          {studioAvailable && client !== null ? (
            <>
              <div className="rail-tools impact-actions">
                <button
                  type="button"
                  className="zstudio-link"
                  data-testid="studio-outline-discuss"
                  onClick={onOpenMatrix}
                >
                  大纲矩阵
                </button>
                {impactSlot}
              </div>

              {listing.book.foreshadows.length === 0 ? (
                <div className="empty-volume-note">暂无伏笔线索。圈选正文原句后可点击「埋伏笔」，或点上方「因果排查」查看全书张力与伏笔回响雷达。</div>
              ) : (
                listing.book.foreshadows.map((line, index) => {
                  const isOpen = openThreadIds.has(line.id);
                  const chapterName = chapterTitleMap.get(line.plantedAt.chapter) ?? line.plantedAt.chapter;
                  const statusText = line.resolvedAt === undefined ? "待回收" : "已记回收";
                  return (
                    <details
                      key={line.id}
                      className="thread-anchor"
                      data-testid="studio-thread"
                      data-thread-id={line.id}
                      open={isOpen}
                    >
                      <summary
                        data-testid="thread-summary"
                        onClick={(event) => {
                          event.preventDefault();
                          onToggleThread(line.id);
                        }}
                      >
                        <span className="thread-summary-head">
                          <span className="thread-summary-chapter">{chapterName}</span>
                          <span className="thread-summary-status">{statusText}</span>
                        </span>
                        <span className="thread-summary-cue" data-testid="thread-summary-cue">
                          {isOpen ? `线索 #${index + 1} · 收起私密备注` : `线索 #${index + 1} · 展开查看私密备注`}
                        </span>
                      </summary>
                      {isOpen && (
                        <>
                          <p data-testid="thread-private-note">{line.note}</p>
                          <div className="thread-actions">
                            {line.resolvedAt === undefined ? (
                              <button
                                type="button"
                                className="zstudio-link thread-change"
                                data-testid="thread-resolve"
                                onClick={() => onBeginMaintenance({ kind: "resolve", id: line.id })}
                              >
                                {hasSelection ? "在选区回收" : "标记回收"}
                              </button>
                            ) : (
                              <button
                                type="button"
                                className="zstudio-link thread-change"
                                data-testid="thread-reopen"
                                onClick={() => onBeginMaintenance({ kind: "reopen", id: line.id })}
                              >
                                撤销回收
                              </button>
                            )}
                            <button
                              type="button"
                              className="zstudio-link"
                              data-testid="studio-thread-source"
                              onClick={() => onTraceSource(line.plantedAt, false)}
                            >
                              查看来源
                            </button>
                            {"after" in line.plantedAt && (
                              <button
                                type="button"
                                className="zstudio-link"
                                data-testid="studio-thread-discuss"
                                onClick={() => onTraceSource(line.plantedAt, true)}
                              >
                                从原句开主题
                              </button>
                            )}
                            {line.resolvedAt !== undefined && (() => {
                              const resolvedAt = line.resolvedAt;
                              return (
                                <button
                                  type="button"
                                  className="zstudio-link"
                                  onClick={() => onTraceSource(resolvedAt, false)}
                                >
                                  查看回收处
                                </button>
                              );
                            })()}
                          </div>
                        </>
                      )}
                    </details>
                  );
                })
              )}
            </>
          ) : (
            <div className="empty-volume-note">工作区重连中，稍后可查看伏笔与大纲。</div>
          )}
        </section>
      </div>

      <div
        className="rail-footer"
        data-testid="styles-summary-footer"
        title={!listing.styles.present ? "从已有章节或样段一键提取个人文风，无需手写配置文件。" : undefined}
      >
        {!listing.styles.present ? (
          onOpenStyleWorkshop ? (
            <button
              type="button"
              className="rail-style-trigger"
              data-testid="open-style-workshop-btn"
              onClick={onOpenStyleWorkshop}
            >
              <InkIcon name="sparkle" size={13} />
              <span>个人文风 · 从样章提取</span>
              <span className="sr-only">（未配置 styles.yaml）</span>
            </button>
          ) : (
            <span>
              个人文风 · 从样章提取<span className="sr-only">（未配置 styles.yaml）</span>
            </span>
          )
        ) : listing.styles.healthy ? (
          onOpenStyleWorkshop ? (
            <button
              type="button"
              className="rail-style-trigger"
              data-testid="open-style-workshop-btn"
              onClick={onOpenStyleWorkshop}
            >
              <InkIcon name="sparkle" size={13} />
              <span>个人文风 · 已启用 {listing.styles.profiles.length} 套</span>
            </button>
          ) : (
            <span>个人文风 · 已启用 {listing.styles.profiles.length} 套</span>
          )
        ) : (
          <span>文风待检查 · 查看诊断</span>
        )}
      </div>
    </aside>
  );
}
