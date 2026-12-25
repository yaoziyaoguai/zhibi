/**
 * 工作台右侧分屏裁决与选区工具条键盘导航纯逻辑。
 * 与 React / DOM 解耦，便于无窗口定向单测并守住真实伴写与普通分屏的边界。
 */

export type StudioSideKind = "companion" | "desk";

export interface StudioSplitInput {
  /** 当前是否已打开章节（空书无章时必须默认宽屏） */
  readonly hasChapter: boolean;
  /** 是否存在真实伴写且仍在原章节 */
  readonly onSourceChapter: boolean;
  /** 作者是否显式展开为宽屏 */
  readonly wide: boolean;
  /** 是否处于大纲矩阵编辑模式 */
  readonly matrix: boolean;
  /** 是否正在手改候选稿 */
  readonly editing: boolean;
  /** 是否正在双稿并排比较 */
  readonly comparing: boolean;
  /** 是否正在打开事实登记表单 */
  readonly factOpen: boolean;
  /** 当前工作区视图 */
  readonly view: "reading" | "discussion" | "stream";
  /** 当前是否存在候选稿 */
  readonly hasCandidate: boolean;
  /** 当前候选是否为伴写局部选区替换稿（整章候选不可在伴写替换卡内渲染） */
  readonly isSpanReplacementCandidate: boolean;
}

export interface StudioSplitState {
  /** 仅真实伴写分屏（有 OfficialTarget 快照，走 onDockChange） */
  readonly companionSide: boolean;
  /** 普通右侧分屏（无 companion 快照，走 onSplitChange） */
  readonly deskSide: boolean;
  /** 任一右侧分屏态（控制 StudioDesk data-side 侧栏视觉） */
  readonly side: boolean;
  /** 精确区分侧栏类别，避免伴写专属隐藏规则误伤普通分屏 */
  readonly sideKind: StudioSideKind | undefined;
  /** 普通分屏态是否允许展开宽屏 */
  readonly canExpandWide: boolean;
  /** 宽屏态是否可逆收起回普通右侧分屏（伴写收起仍由 onSourceChapter 单独控制） */
  readonly canCollapseToDeskSplit: boolean;
}

/**
 * 统一裁决工作台是真实伴写右侧分屏、普通右侧分屏，还是宽屏。
 * - 真实伴写与普通分屏互斥，绝不混淆 OfficialTarget 快照。
 * - 空书、大纲矩阵、双稿比较、展开手改、事实登记表单默认宽屏。
 */
export function resolveStudioSplitState(input: StudioSplitInput): StudioSplitState {
  const blockedByWideTask = input.matrix || input.editing || input.comparing;
  const companionReadingAllowed =
    input.view !== "reading" || !input.hasCandidate || input.isSpanReplacementCandidate;

  const companionSide =
    input.onSourceChapter &&
    !input.wide &&
    !blockedByWideTask &&
    !input.factOpen &&
    companionReadingAllowed;

  const deskEligible =
    input.hasChapter &&
    !input.onSourceChapter &&
    !blockedByWideTask &&
    !input.factOpen;

  // 若作者在伴写会话中查看整章候选稿（不再适合伴写替换卡），且未展开宽屏，也允许以普通右侧分屏阅读。
  const companionFallbackToDesk =
    input.hasChapter &&
    input.onSourceChapter &&
    !companionSide &&
    !input.wide &&
    !blockedByWideTask &&
    !input.factOpen;

  const deskSide = (deskEligible && !input.wide) || companionFallbackToDesk;
  const side = companionSide || deskSide;
  const sideKind: StudioSideKind | undefined = companionSide
    ? "companion"
    : deskSide
      ? "desk"
      : undefined;

  return {
    companionSide,
    deskSide,
    side,
    sideKind,
    canExpandWide: deskSide,
    canCollapseToDeskSplit: !side && !input.onSourceChapter && input.hasChapter && !input.editing && !input.comparing && !input.factOpen,
  };
}

/** 选区紧凑工具条的键盘左右/首尾焦点移动计算。 */
export function resolveSelectionToolbarFocusIndex(
  currentIndex: number,
  count: number,
  key: string,
): number | null {
  if (count <= 0) return null;
  if (key === "ArrowRight") return (currentIndex + 1 + count) % count;
  if (key === "ArrowLeft") return (currentIndex - 1 + count) % count;
  if (key === "Home") return 0;
  if (key === "End") return count - 1;
  return null;
}
