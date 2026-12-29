import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { InkIcon } from "./InkIcon.js";
import { manuscriptCount } from "./chapter-editor-state.js";
import { analyzeNarrativeRetention, analyzeProseQuality, createProseSpanBuilder, publicProseLines } from "../shared/prose-quality.js";
import {
  exactSpan, locateSpan, sameCandidate, sameChapter, targetLabel, type CandidateRef, type ExactSpan, type HookArchetype,
  type NarrativeRetentionDiagnosis, type StudioCandidate, type StudioMaterial,
  type ProseIssue, type ProseIssueKind, type StudioUsage,
  type WritingTarget, repeatedOpening,
} from "../shared/studio-contract.js";

/** 判断两版候选稿是否指向同一写作目标：除章节/卷末身份外，同章内还须区分整章、局部选区与光标位置。 */
export function sameVersionTarget(a: WritingTarget, b: WritingTarget): boolean {
  if (!sameChapter(a, b)) return false;
  if (a.kind === "append") return b.kind === "append";
  if (b.kind !== "chapter") return false;
  if (a.span !== null || b.span !== null) {
    return a.span !== null && b.span !== null && a.span.from === b.span.from && a.span.to === b.span.to && a.cursor === b.cursor;
  }
  if (a.cursor !== undefined || b.cursor !== undefined) {
    return a.cursor !== undefined && a.cursor === b.cursor;
  }
  return true;
}

export function shortVersionTarget(target: WritingTarget, currentTarget?: WritingTarget): string {
  if (target.kind === "chapter") {
    const suffix = target.span !== null
      ? "·选区"
      : target.cursor !== undefined
        ? "·光标"
        : currentTarget !== undefined && sameChapter(target, currentTarget)
          ? "·全文"
          : "";
    return `《${target.title}》${suffix}`;
  }
  const end = target.volumeTitle.endsWith("卷") ? "末" : "卷末";
  return target.previous === null ? `${target.volumeTitle}${end}·起点` : `接《${target.previous.title}》后`;
}

export function versionTooltip(
  version: StudioCandidate,
  versionLabel: string,
  isSameTarget: boolean,
  sameChapterTarget = false,
): string {
  const base = targetLabel(version.target);
  const scope = version.target.kind === "chapter" && version.target.span === null
    ? version.target.cursor !== undefined
      ? `${base} · 光标处`
      : !isSameTarget && sameChapterTarget ? `${base} · 全文` : base
    : base;
  const relation = isSameTarget
    ? "（当前目标）"
    : sameChapterTarget
      ? "（同章其他范围，点击可回看）"
      : "（其他章/目标，点击可回看）";
  return `${versionLabel}《${version.title}》 · ${scope}${relation}`;
}

export function versionSplitLabel(versions: readonly StudioCandidate[], currentTarget: WritingTarget): string | null {
  let sameTargetCount = 0;
  let sameChapterOtherScopeCount = 0;
  let otherChapterCount = 0;
  for (const item of versions) {
    if (sameVersionTarget(item.target, currentTarget)) sameTargetCount += 1;
    else if (sameChapter(item.target, currentTarget)) sameChapterOtherScopeCount += 1;
    else otherChapterCount += 1;
  }
  const otherTargetCount = sameChapterOtherScopeCount + otherChapterCount;
  if (otherTargetCount === 0) return null;
  if (sameChapterOtherScopeCount > 0 && otherChapterCount === 0) {
    return `本目标 ${sameTargetCount} 版 · 同章其他范围 ${sameChapterOtherScopeCount} 版`;
  }
  if (sameChapterOtherScopeCount === 0) {
    return `本目标 ${sameTargetCount} 版 · 另含其他章 ${otherChapterCount} 版`;
  }
  return `本目标 ${sameTargetCount} 版 · 另含其他目标 ${otherTargetCount} 版`;
}

export function adoptMeta(candidate: StudioCandidate): { readonly label: string; readonly title: string } {
  const { target } = candidate;
  if (target.kind === "append") {
    const end = target.volumeTitle.endsWith("卷") ? "末" : "卷末";
    const chapterTitle = candidate.title.trim() || target.title;
    const after = target.previous === null ? "本卷首章" : `接《${target.previous.title}》之后`;
    return {
      label: "采用为新章",
      title: `追加到${target.volumeTitle}${end}（${after}），新建章节《${chapterTitle}》`,
    };
  }
  if (target.span !== null) {
    return {
      label: "只替换正式稿选区",
      title: `只替换正式稿《${target.title}》中圈选的原句，其余正文不变`,
    };
  }
  if (target.cursor !== undefined) {
    return {
      label: "插入正式稿光标处",
      title: `将此稿插入正式稿《${target.title}》光标位置`,
    };
  }
  return {
    label: `替换《${target.title}》全文`,
    title: `用此稿替换正式稿《${target.title}》全文`,
  };
}

export function candidateKey(ref: CandidateRef): string {
  return `${ref.id}:${ref.version}`;
}

export function candidateLabel(ref: CandidateRef, versions: readonly StudioCandidate[]): string {
  const roots = [...new Set(versions.map((candidate) => candidate.ref.id))];
  const position = roots.indexOf(ref.id);
  if (position < 0) throw new Error("稿版不属于当前主题。");
  const name = position < 26 ? String.fromCharCode(65 + position) : `稿 ${position + 1}`;
  return ref.version === 1 ? name : `${name}${ref.version}`;
}

export interface ReaderPosition { readonly from: number; readonly to: number; readonly scrollTop: number }
export type ComparePair = readonly [StudioCandidate, StudioCandidate];
export type ReaderJump = { readonly ref: CandidateRef; readonly span: ExactSpan };

function rememberPosition(node: HTMLTextAreaElement, key: string, positions: Map<string, ReaderPosition>) {
  // 窄窗切稿后收到的延迟滚动事件可能来自已经隐藏的文本框。
  if (node.clientHeight === 0) return;
  positions.set(key, { from: node.selectionStart, to: node.selectionEnd, scrollTop: node.scrollTop });
}

interface ReaderProps {
  readonly candidate: StudioCandidate;
  readonly label: string;
  readonly text: string;
  readonly active: boolean;
  readonly editing: boolean;
  readonly jump: ReaderJump | null;
  readonly position: Map<string, ReaderPosition>;
  readonly onChange: (text: string) => void;
  readonly onBlur: () => void;
  readonly onSelect: (from: number, to: number) => void;
}

function RevisionLines({ before, after }: { before: string; after: string }) {
  const parts = useMemo(() => {
    // 只在显示时收拢相同的首尾。选区坐标和真正的替换仍使用整段原文。
    const segmenter = new Intl.Segmenter("zh", { granularity: "grapheme" });
    const units = (value: string) => Array.from(segmenter.segment(value), (part) => part.segment);
    const a = units(before);
    const b = units(after);
    const limit = Math.min(a.length, b.length);
    let start = 0;
    let end = 0;
    while (start < limit && a[start] === b[start]) start++;
    while (start + end < limit && a[a.length - 1 - end] === b[b.length - 1 - end]) end++;
    return {
      head: a.slice(0, start).join(""), tail: a.slice(a.length - end).join(""),
      deleted: a.slice(start, a.length - end).join(""), inserted: b.slice(start, b.length - end).join(""),
    };
  }, [before, after]);
  return <>
    <div><span>原句</span><p>{parts.head}<del>{parts.deleted}</del>{parts.tail}</p></div>
    <div><span>改成</span><p>{parts.head}<ins>{after === "" ? "（删除）" : parts.inserted}</ins>{parts.tail}</p></div>
  </>;
}

function Reader({ candidate, label, text, active, editing, jump, position, onChange, onBlur, onSelect }: ReaderProps) {
  const element = useRef<HTMLTextAreaElement>(null);
  const key = candidateKey(candidate.ref);

  useLayoutEffect(() => {
    const node = element.current;
    if (node === null) return;
    const previous = position.get(key);
    if (previous !== undefined) {
      node.setSelectionRange(previous.from, previous.to);
      node.scrollTop = previous.scrollTop;
    }
  }, [active, key, position]);

  useLayoutEffect(() => {
    const node = element.current;
    if (node === null || !active || jump === null || !sameCandidate(jump.ref, candidate.ref)) return;
    node.focus({ preventScroll: true });
    node.setSelectionRange(jump.span.from, jump.span.to);
    // 用同宽副本计入自动折行，而不是把文本行号当作屏幕行号。
    const prefix = node.cloneNode(false) as HTMLTextAreaElement;
    prefix.value = node.value.slice(0, jump.span.from);
    prefix.style.cssText = `position:absolute;visibility:hidden;width:${node.clientWidth}px;height:0;min-height:0;overflow:hidden`;
    node.after(prefix);
    node.scrollTop = Math.max(0, prefix.scrollHeight - node.clientHeight / 2);
    prefix.remove();
    position.set(key, { from: jump.span.from, to: jump.span.to, scrollTop: node.scrollTop });
  }, [active, jump, key, position]);

  useLayoutEffect(() => {
    if (editing) element.current?.focus({ preventScroll: true });
  }, [editing]);

  useLayoutEffect(() => {
    const node = element.current;
    if (node === null) return;
    const selected = () => {
      // 还原并排稿件时两个文本框都会收到事件，只有正被阅读的那一侧可以切换返修对象。
      if (node !== document.activeElement || node.clientHeight === 0) return;
      rememberPosition(node, key, position);
      if (!editing) onSelect(node.selectionStart, node.selectionEnd);
    };
    node.addEventListener("selectionchange", selected);
    return () => node.removeEventListener("selectionchange", selected);
  }, [key, editing, onSelect, position]);

  const remember = (node: HTMLTextAreaElement) => rememberPosition(node, key, position);

  return <textarea ref={element} className="zstudio-prose" data-testid={active ? "studio-candidate-editor" : "studio-compare-editor"}
    aria-label={`稿版 ${label} 正文`} readOnly={!editing} spellCheck={false} value={text}
    onScroll={(event) => remember(event.currentTarget)}
    onChange={(event) => { remember(event.currentTarget); onChange(event.currentTarget.value); }}
    onBlur={(event) => { remember(event.currentTarget); if (editing) onBlur(); }} />;
}

const issueLabels: Record<ProseIssueKind, string> = {
  cliche_phrase: "AI 套话", structural_template: "句式雷同", action_repetition: "动作雷同",
  explain_over_action: "解释过满", tail_moralizing: "章末说理", flat_telling: "直白流水账",
};

const HOOK_ARCHETYPE_OPTIONS: ReadonlyArray<{ readonly value: HookArchetype; readonly label: string }> = [
  { value: "suspense_question", label: "悬念未决" },
  { value: "imminent_crisis", label: "危机降临" },
  { value: "cognitive_reversal", label: "认知颠覆" },
  { value: "temptation_secret", label: "利益诱惑" },
  { value: "identity_glimpse", label: "底牌半露" },
];

function RetentionPulseBar({
  retention,
  isOpeningChapter,
  busy,
  onLocateSpan,
  onCraftRevise,
}: {
  readonly retention: NarrativeRetentionDiagnosis;
  readonly isOpeningChapter: boolean;
  readonly busy: boolean;
  readonly onLocateSpan: (span: ExactSpan) => void;
  readonly onCraftRevise?: (input: {
    readonly span: ExactSpan;
    readonly craftMode: "chapter_hook" | "opening_grab";
    readonly hookArchetype?: HookArchetype;
  }) => void;
}) {
  const [archetype, setArchetype] = useState<HookArchetype | "">("");
  const flatTailSpan = retention.hook.tier === "flat" ? retention.hook.tailSpan : null;
  const slowOpeningSpan = isOpeningChapter && retention.opening.tier === "slow" ? retention.opening.openingSpan : null;
  if (flatTailSpan === null && slowOpeningSpan === null) return null;

  const primarySpan = slowOpeningSpan ?? flatTailSpan!;
  const summaryParts: string[] = [];
  const adviceParts: string[] = [];
  if (slowOpeningSpan !== null) {
    summaryParts.push(retention.opening.label);
    adviceParts.push(retention.opening.advice);
  }
  if (flatTailSpan !== null) {
    summaryParts.push(retention.hook.label);
    adviceParts.push(retention.hook.advice);
  }

  return (
    <section className="zstudio-retention-bar" data-testid="studio-retention-bar" aria-label="追读留存提示">
      <button
        type="button"
        className="zstudio-link zstudio-retention-summary"
        disabled={busy}
        title={adviceParts.join(" ")}
        onClick={() => onLocateSpan(primarySpan)}
      >
        <InkIcon name="sparkle" size={13} />
        <span>{summaryParts.join(" · ")}</span>
      </button>
      <div className="zstudio-retention-actions">
        {slowOpeningSpan !== null && (
          <button
            type="button"
            className="zstudio-retention-btn"
            data-testid="studio-craft-opening-btn"
            disabled={busy}
            title={retention.opening.advice}
            onClick={() => {
              if (onCraftRevise) onCraftRevise({ span: slowOpeningSpan, craftMode: "opening_grab" });
              else onLocateSpan(slowOpeningSpan);
            }}
          >
            强化开篇抓手
          </button>
        )}
        {flatTailSpan !== null && (
          <>
            <select
              aria-label="章末钩子类型"
              className="zstudio-retention-select"
              data-testid="studio-hook-archetype-select"
              value={archetype}
              disabled={busy}
              onChange={(event) => setArchetype(event.target.value as HookArchetype | "")}
            >
              <option value="">自动选钩子</option>
              {HOOK_ARCHETYPE_OPTIONS.map((opt) => (
                <option key={opt.value} value={opt.value}>{opt.label}</option>
              ))}
            </select>
            <button
              type="button"
              className="zstudio-retention-btn"
              data-testid="studio-craft-hook-btn"
              disabled={busy}
              title={retention.hook.advice}
              onClick={() => {
                if (onCraftRevise) {
                  onCraftRevise({
                    span: flatTailSpan,
                    craftMode: "chapter_hook",
                    ...(archetype === "" ? {} : { hookArchetype: archetype }),
                  });
                } else {
                  onLocateSpan(flatTailSpan);
                }
              }}
            >
              章末留钩子
            </button>
          </>
        )}
      </div>
    </section>
  );
}

interface QualityProps {
  readonly candidate: StudioCandidate;
  readonly busy: boolean;
  readonly onLocateIssue: (span: ExactSpan) => void;
  readonly onPolishIssue: (issue: ProseIssue) => void;
}

function QualityBar({ candidate, busy, onLocateIssue, onPolishIssue }: QualityProps) {
  const issues = useMemo(() => analyzeProseQuality(candidate.text, { keep: candidate.keep }), [candidate.text, candidate.keep]);
  const [expanded, setExpanded] = useState(false);
  if (!issues.length) return null;
  const counts = new Map<ProseIssueKind, number>();
  for (const issue of issues) counts.set(issue.kind, (counts.get(issue.kind) ?? 0) + 1);
  const summary = [...counts].map(([kind, count]) => `${issueLabels[kind]} ${count}`).join(" · ");
  return <section className="zstudio-quality" data-testid="studio-quality-bar" aria-label="本机文字检查">
    <div className="zstudio-inline">
      <button type="button" className="zstudio-link zstudio-quality-summary" aria-expanded={expanded}
        title={summary} onClick={() => setExpanded(!expanded)}>
        {expanded ? "▴" : "▾"} 发现 {issues.length} 处可打磨 · {summary}
      </button>
      <button type="button" className="zstudio-link" data-testid="studio-quality-polish-btn"
        title="选中第一处并准备返修指令，确认后再发送" disabled={busy} onClick={() => {
          const first = issues.find(({ span }) => locateSpan(candidate.text, span, true));
          if (!first) return;
          setExpanded(false);
          onPolishIssue(first);
        }}>微创去 AI 味</button>
    </div>
    {expanded && <div className="zstudio-quality-list">
      {issues.map(({ id, kind, span, message, suggestion }) =>
        <button key={id} type="button" className="zstudio-segment" disabled={busy} onClick={() => onLocateIssue(span)}>
          <span>{issueLabels[kind]} · <mark>{span.quote}</mark></span>
          {message}{suggestion}
        </button>)}
    </div>}
  </section>;
}

function formatManuscriptUsage(usage: StudioUsage): { readonly label: string; readonly title: string } {
  const reasoningTokens = (usage as StudioUsage & { readonly reasoningTokens?: number }).reasoningTokens;
  const parts = [
    `输入 ${usage.inputTokens.toLocaleString()}`,
    `输出 ${usage.outputTokens.toLocaleString()}`,
  ];
  if (typeof reasoningTokens === "number" && reasoningTokens > 0) {
    parts.push(`思考 ${reasoningTokens.toLocaleString()}`);
  }
  parts.push(`缓存命中 ${usage.cacheReadTokens.toLocaleString()}`);
  if (usage.cacheWriteTokens > 0) {
    parts.push(`缓存写入 ${usage.cacheWriteTokens.toLocaleString()}`);
  }
  return {
    label: `共 ${usage.totalTokens.toLocaleString()} tokens`,
    title: `本次用量 · ${parts.join(" · ")}`,
  };
}

interface Props extends QualityProps {
  readonly materials: readonly StudioMaterial[];
  readonly warnings?: readonly string[];
  readonly usage?: StudioUsage | null;
  readonly versions: readonly StudioCandidate[];
  readonly compare: ComparePair | null;
  readonly compareOptions: readonly StudioCandidate[];
  readonly raceNames?: ReadonlyMap<string, string>;
  readonly chapterId: string | null;
  readonly positions: Map<string, ReaderPosition>;
  readonly jump: ReaderJump | null;
  readonly edit: { readonly text: string; readonly saving: boolean } | null;
  readonly adoptedChapter?: string;
  readonly isOpeningChapter?: boolean;
  readonly onCraftRevise?: (input: {
    readonly span: ExactSpan;
    readonly craftMode: "chapter_hook" | "opening_grab";
    readonly hookArchetype?: HookArchetype;
  }) => void;
  readonly onPick: (candidate: StudioCandidate, keepCompare?: boolean) => void;
  readonly onAssignCompare: (side: 0 | 1, candidate: StudioCandidate) => void;
  readonly onCompare: () => void;
  readonly onMerge: (pair: ComparePair) => void;
  readonly onSwap: () => void;
  readonly onContinueRevision: (span: ExactSpan) => void;
  readonly onDiscard: () => void;
  readonly onEdit: (span?: ExactSpan) => void;
  readonly onChange: (text: string) => void;
  readonly onSave: () => void;
  readonly onVariant: () => void;
  readonly onReview: () => void;
  readonly onRevise: () => void;
  readonly onOpenHunkDiff?: () => void;
  readonly onReadChapter: (chapterId: string) => void;
  readonly onAdopt: () => void;
}

export function StudioManuscript({ candidate, materials, warnings, usage, versions, compare, compareOptions, raceNames, chapterId, positions, jump, edit, busy,
  onLocateIssue, onPolishIssue,
  adoptedChapter, isOpeningChapter, onCraftRevise, onPick, onAssignCompare, onCompare, onMerge, onSwap, onContinueRevision, onDiscard, onEdit, onChange, onSave, onVariant, onReview, onRevise, onOpenHunkDiff, onReadChapter, onAdopt }: Props) {
  const label = candidateLabel(candidate.ref, versions);
  const offChapter = candidate.target.kind === "chapter" && chapterId !== candidate.target.chapterId ? candidate.target.chapterId : null;
  const original = candidate.revision === undefined ? (candidate.target.kind === "chapter" ? candidate.target.span : null) : candidate.revision.span;
  const insert = candidate.revision === undefined ? candidate.replacement : candidate.revision.insert;
  const canCompare = compareOptions.length > 1;
  const readers = compare === null ? [candidate] : compare;
  const toolbarDisabled = busy || (edit !== null && edit.saving);
  const parentRef = candidate.parents[0];
  const previous = parentRef === undefined ? undefined : versions.find((item) => sameCandidate(item.ref, parentRef));
  const [selection, setSelection] = useState<{ key: string; from: number; to: number }>();
  const key = candidateKey(candidate.ref);
  const versionBar = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const bar = versionBar.current;
    const active = bar?.querySelector<HTMLButtonElement>('button[aria-pressed="true"]');
    if (!bar || !active || compare !== null) return;
    // 侧栏挤窄稿纸时只移动横向标签，保住正文选区和阅读位置。
    const reveal = () => {
      const bounds = bar.getBoundingClientRect();
      const tab = active.getBoundingClientRect();
      if (tab.left < bounds.left) bar.scrollLeft += tab.left - bounds.left;
      else if (tab.right > bounds.right) bar.scrollLeft += tab.right - bounds.right;
    };
    reveal();
    const resize = new ResizeObserver(reveal);
    resize.observe(bar);
    return () => resize.disconnect();
  }, [key, compare]);
  const range = selection?.key === key ? selection : positions.get(key);
  const body = edit === null ? candidate.text : edit.text;
  const length = useMemo(() => manuscriptCount(body), [body]);
  const [linked, setLinked] = useState(false);
  const following = useRef<{ node: HTMLTextAreaElement; top: number } | null>(null);
  useLayoutEffect(() => {
    following.current = null;
    if (!compare) setLinked(false);
  }, [compare]);
  const overlap = useMemo(() => repeatedOpening(candidate, materials), [candidate, materials]);
  const selected = range && range.to > range.from && edit === null ? manuscriptCount(body.slice(range.from, range.to)) : 0;
  const targetSplit = useMemo(
    () => versionSplitLabel(versions, candidate.target),
    [versions, candidate.target],
  );
  const hasOtherTargets = targetSplit !== null;
  const adopt = adoptMeta(candidate);
  const usageDisplay = usage != null ? formatManuscriptUsage(usage) : null;
  const openingFlag = Boolean(isOpeningChapter);
  const retention = useMemo(
    () => (candidate.replacement === null ? analyzeNarrativeRetention(candidate.text, { isOpeningChapter: openingFlag }) : null),
    [candidate.replacement, candidate.text, openingFlag],
  );

  return <article className="zstudio-manuscript" data-testid="studio-result" data-compare={compare !== null} data-candidate-id={candidate.ref.id} data-version={candidate.ref.version}
    onClickCapture={(event) => {
      if (!(event.target instanceof Element) || !event.target.closest("button")) return;
      const reader = event.currentTarget.querySelector<HTMLTextAreaElement>(".zstudio-reader[data-active=true] textarea");
      if (reader) rememberPosition(reader, candidateKey(candidate.ref), positions);
    }}
    onMouseDownCapture={(event) => {
      // 工具栏操作自行等待保存；先失焦会在 click 之前卸下当前按钮。
      if (edit !== null && event.target instanceof Element && event.target.closest(".zstudio-manuscript-toolbar button, .zstudio-versionbar button") !== null) event.preventDefault();
    }}>
    <header className="zstudio-manuscript-head">
      <div className="zstudio-manuscript-eyebrow">
        <span className="zstudio-kicker">{compare === null ? "候选稿" : "双稿对照"} · {label}{adoptedChapter !== undefined && " · 已有正式采纳记录"}</span>
        <small className="zstudio-count" data-testid="studio-count" title="不计空白，含标点">{length} 字符</small>
        {retention !== null && retention.hook.tier === "strong" && (
          <small className="zstudio-hook-badge" data-testid="studio-hook-badge" title={retention.hook.advice}>
            {retention.hook.label}
          </small>
        )}
        {usageDisplay !== null && (
          <small className="zstudio-usage-badge" data-testid="studio-usage-badge" title={usageDisplay.title}>
            {usageDisplay.label}
          </small>
        )}
        {candidate.target.kind === "chapter" && <button className="zstudio-link" type="button" data-testid="studio-return-target"
          onClick={() => { if (candidate.target.kind === "chapter") onReadChapter(candidate.target.chapterId); }}>{targetLabel(candidate.target)} · 看正式原稿</button>}
        {candidate.target.kind === "append" && <p>{targetLabel(candidate.target)}</p>}
        {candidate.parents.length > 0 && <p>来自 {candidate.parents.map((ref) => candidateLabel(ref, versions)).join(" ＋ ")}</p>}
        {targetSplit !== null && <small className="zstudio-target-split" data-testid="studio-version-split">{targetSplit}</small>}
        {candidate.keep && <small className="zstudio-picked" title={candidate.keep}>已核对 · {candidate.keep}</small>}
      </div>
      <h2 title={candidate.title}>{candidate.title}</h2>
      {warnings && warnings.length > 0 && <p className="zstudio-muted" role="status" data-testid="studio-polish-warnings">{warnings.join(" ")}</p>}
    </header>
    <div className="zstudio-versionbar" ref={versionBar} role="group" aria-label="按稿版浏览">
      {versions.map((version, index) => {
        const versionLabel = candidateLabel(version.ref, versions);
        const isSameTarget = sameVersionTarget(version.target, candidate.target);
        const isSameChapter = sameChapter(version.target, candidate.target);
        const isTargetBreak = hasOtherTargets && index > 0 && !sameVersionTarget(versions[index - 1]!.target, version.target);
        return <button key={candidateKey(version.ref)} className="btn btn-ghost" type="button" data-testid="studio-version"
          data-candidate-id={version.ref.id} data-version={version.ref.version}
          data-same-target={isSameTarget} data-target-break={isTargetBreak}
          aria-pressed={sameCandidate(version.ref, candidate.ref)}
          title={versionTooltip(version, versionLabel, isSameTarget, isSameChapter)}
          disabled={toolbarDisabled} onClick={() => onPick(version)}>
          {versionLabel}<span>{version.title}</span>
          {!isSameTarget && <small className="zstudio-version-scope">{shortVersionTarget(version.target, candidate.target)}</small>}
        </button>;
      })}
    </div>
    <div className="zstudio-manuscript-toolbar">
      <div className="zstudio-inline" aria-label="稿件操作">
        {edit === null ? <button className="btn btn-ghost" type="button" data-testid="studio-edit-candidate" disabled={toolbarDisabled} onClick={() => onEdit()}>手改</button>
          : <button className="btn" type="button" data-testid="studio-save-candidate" disabled={edit.saving} onClick={onSave}>{edit.saving ? "保存中…" : "保存手改"}</button>}
        <button className="btn btn-ghost" type="button" data-testid="studio-variant" disabled={toolbarDisabled} onClick={onVariant}>另写一版</button>
        <button className="btn btn-ghost" type="button" data-testid="studio-compare" disabled={!canCompare || toolbarDisabled}
          title={canCompare ? "对照同一目标的两个版本" : "另写一版后可以对照"} aria-pressed={compare !== null} onClick={onCompare}>
          <InkIcon name="compare" size={15} />{compare === null ? "双稿对照 · A/B" : "结束比较"}
        </button>
        <button className="btn btn-ghost" type="button" data-testid="studio-review" disabled={toolbarDisabled} onClick={onReview}>审稿</button>
        <button className="btn btn-ghost" type="button" data-testid="studio-revise" data-selected={selected > 0}
          disabled={toolbarDisabled} onClick={onRevise}>{selected ? `返修已选 ${selected} 字符` : "返修选区"}</button>
        {candidate.target.kind === "chapter" && onOpenHunkDiff !== undefined && (
          <button
            className="btn btn-ghost zstudio-hunk-trigger"
            type="button"
            data-testid="studio-open-hunk-diff"
            disabled={toolbarDisabled || offChapter !== null || edit !== null}
            title={offChapter !== null ? "回到原章后即可在正文区逐段对比" : "在左侧正文区拉起逐段原位对比，可逐段采纳或保留"}
            onClick={onOpenHunkDiff}
          >
            <InkIcon name="compare" size={14} />逐段原位对比
          </button>
        )}
      </div>
      <div className="zstudio-inline zstudio-adopt-wrap">
        {offChapter !== null && <span className="zstudio-muted zstudio-off-chapter" title="回到结果所指的原章核对后，才可采用。">回原章核对后才可采用</span>}
        {candidate.target.kind === "append" && adoptedChapter !== undefined && edit === null ?
          <button className="btn btn-primary zstudio-adopt" type="button" data-testid="studio-read-adopted"
            disabled={busy} onClick={() => onReadChapter(adoptedChapter)}><InkIcon name="book" />查看正式稿</button> :
          <button className="btn btn-primary zstudio-adopt" type="button" data-testid="studio-adopt" disabled={offChapter !== null || busy}
            title={adopt.title} onClick={onAdopt}><span className="zstudio-adopt-label">{busy && offChapter === null ? "正在写入正式稿…" : adopt.label}</span></button>}
      </div>
    </div>
    {overlap && !edit && !compare && adoptedChapter === undefined && candidate.target.kind === "append" && candidate.target.previous &&
      <div className="zstudio-opening">
        <span title={overlap.quote.trim()}>开头与起草时引用的《{candidate.target.previous.title}》原句相同</span>
        <button className="zstudio-link" type="button" data-testid="studio-match-opening" disabled={toolbarDisabled}
          onClick={() => onEdit(overlap)}>选中重句手改</button>
      </div>}
    {compare !== null && <div className="zstudio-compare-controls" role="region" aria-label="双稿比较与切换">
      {compare.map((side, index) => {
        const sideActive = sameCandidate(side.ref, candidate.ref);
        return <div className="zstudio-compare-side" key={index} data-side={index === 0 ? "a" : "b"} data-active={sideActive}>
          <button className="btn btn-ghost zstudio-compare-pick" type="button"
            data-testid={index === 0 ? "studio-pick-a" : "studio-pick-b"} aria-pressed={sideActive}
            onClick={() => onPick(side, true)}>{index === 0 ? "读 A" : "读 B"}{sideActive && " · 当前稿"}</button>
          <select aria-label={index === 0 ? "对照 A" : "对照 B"} data-testid={index === 0 ? "studio-compare-a" : "studio-compare-b"}
            value={candidateKey(side.ref)} onChange={(event) => {
              const next = compareOptions.find((item) => candidateKey(item.ref) === event.target.value);
              if (next !== undefined) onAssignCompare(index === 0 ? 0 : 1, next);
            }}>
            {compareOptions.filter((item) => !sameCandidate(item.ref, compare[index === 0 ? 1 : 0].ref))
              .map((item) => {
                const name = raceNames?.get(item.runId);
                return <option key={candidateKey(item.ref)} value={candidateKey(item.ref)}>
                  {name && `${name} · `}{candidateLabel(item.ref, versions)} · {item.title}
                </option>;
              })}
          </select>
          {index === 0 ? <button className="zstudio-link zstudio-compare-action" type="button" data-testid="studio-swap"
            disabled={toolbarDisabled} onClick={onSwap}>交换 A/B</button> :
            <div className="zstudio-compare-actions">
              <button className="btn btn-ghost zstudio-link-scroll" type="button" data-testid="studio-sync-scroll" aria-pressed={linked}
                onClick={() => { following.current = null; setLinked(!linked); }} title="两稿按阅读进度同步，保留各自的选区">
                {linked && <InkIcon name="check" size={14} />}同步滚动</button>
              <button className="btn zstudio-compare-merge" type="button" data-testid="studio-merge" disabled={toolbarDisabled}
                onClick={() => onMerge(compare)}>合写新稿</button>
            </div>}
        </div>;
      })}
    </div>}
    <div className="zstudio-readers" data-compare={compare !== null} onScrollCapture={(event) => {
      const source = event.target;
      if (!linked || !compare || !(source instanceof HTMLTextAreaElement) || !source.clientHeight) return;
      // 忽略随动栏自己的滚动回调，避免两个长短不同的滚动范围反复取整。
      if (following.current?.node === source && following.current.top === source.scrollTop) return;
      const peer = Array.from(event.currentTarget.querySelectorAll("textarea")).find((node) => node !== source);
      if (!peer?.clientHeight || source.scrollHeight <= source.clientHeight) return;
      peer.scrollTop = source.scrollTop / (source.scrollHeight - source.clientHeight) * (peer.scrollHeight - peer.clientHeight);
      following.current = { node: peer, top: peer.scrollTop };
    }}>
      {readers.map((reader) => {
        const active = sameCandidate(reader.ref, candidate.ref);
        return <div className="zstudio-reader" key={candidateKey(reader.ref)} data-active={active}>
          <Reader candidate={reader} label={candidateLabel(reader.ref, versions)} text={active ? body : reader.text} active={active}
            onSelect={(from, to) => {
              if (!active && (from === to || toolbarDisabled)) return;
              if (!active) onPick(reader, true);
              setSelection({ key: candidateKey(reader.ref), from, to });
            }}
            editing={active && edit !== null && !edit.saving} jump={jump} position={positions} onChange={onChange} onBlur={onSave} />
        </div>;
      })}
    </div>
    {edit === null && retention !== null && (
      <RetentionPulseBar
        key={`retention:${key}`}
        retention={retention}
        isOpeningChapter={openingFlag}
        busy={busy}
        onLocateSpan={onLocateIssue}
        onCraftRevise={onCraftRevise}
      />
    )}
    {edit === null && <QualityBar key={key} candidate={candidate} busy={busy}
      onLocateIssue={onLocateIssue} onPolishIssue={onPolishIssue} />}
    {original !== null && insert !== null && <details className="zstudio-change" data-testid="studio-diff" open>
      <summary>看选区前后</summary>
      <div className="zstudio-change-lines">
        <RevisionLines before={original.quote} after={insert} />
      </div>
      <div className="zstudio-inline zstudio-change-actions">
        {insert !== "" && <button className="zstudio-link" type="button" data-testid="studio-refine-again" disabled={toolbarDisabled || edit !== null} onClick={() => {
          const start = candidate.revision === undefined ? 0 : original.from;
          onContinueRevision(exactSpan(candidate.text, start, start + insert.length));
        }}>在这处继续改</button>}
        <button className="zstudio-link" type="button" data-testid="studio-discard-revision" disabled={toolbarDisabled}
          onClick={() => previous === undefined ? onDiscard() : onPick(previous)}>{previous === undefined ? "舍弃，回正式稿" : "舍弃这次修改，读回父稿"}</button>
      </div>
    </details>}
  </article>;
}

export function findPassages(text: string, query: string): readonly ExactSpan[] {
  const proseSpan = createProseSpanBuilder(text);
  // 同一组公开邻文出现多次就无法唯一定位，先排除再做全文查找。
  const unique = new Map<string, ExactSpan | null>();
  function collect(from: number, length: number) {
    const span = proseSpan(from, from + length);
    if (!span) return;
    const key = span.prefix + "\0" + span.quote + "\0" + span.suffix;
    unique.set(key, unique.has(key) ? null : span);
  }
  for (const match of publicProseLines(text)) {
    const paragraph = match[0];
    if (query === "") collect(match.index, paragraph.length);
    else for (let i = paragraph.indexOf(query); i !== -1; i = paragraph.indexOf(query, i + 1)) {
      collect(match.index + i, query.length);
    }
  }
  const hits: ExactSpan[] = [];
  for (const span of unique.values()) {
    if (span && locateSpan(text, span, true)) hits.push(span);
    if (hits.length >= 100) break;
  }
  return hits;
}

export function PassagePicker({ candidate, onPick }: { candidate: StudioCandidate; onPick: (span: ExactSpan) => void }) {
  const [query, setQuery] = useState("");
  const hits = useMemo(() => findPassages(candidate.text, query), [candidate.text, query]);
  return <div className="zstudio-field">
    <label>点一段，或输入要改的原句<input data-testid="studio-find-passage" value={query}
      onChange={(event) => setQuery(event.target.value)} /></label>
    <small>{hits.length >= 100 ? "只列前 100 处，请缩小范围" : `${hits.length} 处 · 仅改点选的文字`}</small>
    {hits.slice(0, 100).map((hit) => <button type="button" className="zstudio-segment" data-testid="studio-passage"
      key={hit.from} onClick={() => onPick(hit)}>
      <small>第 {hit.from + 1} 字起</small>{hit.prefix.slice(-14)}<mark>{hit.quote}</mark>{hit.suffix.slice(0, 14)}
    </button>)}
  </div>;
}
