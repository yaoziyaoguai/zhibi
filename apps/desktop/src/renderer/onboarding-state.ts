export const ONBOARDING_STORAGE_KEY = "zhibi.onboarding.v1";

export type OnboardingStatus = "pending" | "completed" | "skipped";
export type OnboardingPath = "draft" | "discuss" | "open";
export type OnboardingEntryIntent = "draft" | "discuss";

export interface OnboardingEntry {
  readonly id: string;
  readonly intent: OnboardingEntryIntent;
}

export interface PendingNewBookHandoff {
  readonly bookDir: string;
  readonly intent: OnboardingEntryIntent;
}

export interface PendingFirstChapterHandoff {
  readonly bookDir: string;
  readonly idea: string;
  readonly intent?: OnboardingEntryIntent;
}

export type FirstChapterSource = "manual" | "adopted";

export type FirstChapterGuideState =
  | {
      readonly stage: "studio";
      readonly mountId: string;
      readonly bookDir: string;
      readonly idea: string;
      readonly intent?: OnboardingEntryIntent;
    }
  | {
      readonly stage: "editor";
      readonly mountId: string;
      readonly bookDir: string;
      readonly chapterId: string;
      readonly idea: string;
      readonly source: FirstChapterSource;
    };

export interface OnboardingStepContent {
  readonly id: "start" | "create" | "adopt";
  readonly index: 0 | 1 | 2;
  readonly label: string;
  readonly title: string;
  readonly summary: string;
  readonly bullets: readonly string[];
}

export interface OnboardingStorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

export const ONBOARDING_STEPS: readonly OnboardingStepContent[] = [
  {
    id: "start",
    index: 0,
    label: "起步",
    title: "先写下第一段",
    summary: "想自己写？不配模型也能直接动笔。",
    bullets: [
      "选一个空文件夹，点「新建一本书」，再点「我自己写」。正文就保存在这个文件夹里。",
      "想让 AI 一起写，先到右上角「模型档案」配置模型。发送前可以预览它会读到哪些内容。",
    ],
  },
  {
    id: "create",
    index: 1,
    label: "创作",
    title: "让 AI 陪你改一段",
    summary: "只有一个念头？试着说说谁遇到了什么难题。",
    bullets: [
      "选「先聊想法」讨论走向，也可以试写两版。方向定了，点「写成整章」。",
      "只想改一段，就在正文圈选它，点「伴写」。试试说“把这句改得更克制，保留最后一句”。",
    ],
  },
  {
    id: "adopt",
    index: 2,
    label: "定稿",
    title: "满意了，再放进正文",
    summary: "担心试写覆盖原稿？讨论和候选都保存在书外。",
    bullets: [
      "比较不同写法，选好再点「采用为新章」或「仅替换选区」。等正文显示「已保存」，这一版就成了正式稿。",
      "你可以继续手改。保存后点「写下一章」，AI 会从你改过的正式稿接着写。",
    ],
  },
] as const;

const STARTER_EXAMPLES: Readonly<Record<OnboardingEntryIntent, string>> = {
  draft:
    "雨夜里，林青独自守着快打烊的旧书店，一位素未谋面的来客递来一把没有编号的铜钥匙。请用林青的第三人称有限视角写开篇，克制留白，不要直接点破来客的身份。",
  discuss:
    "我想写一对久未联络的兄妹在整理老宅遗物时发现一封未寄出的旧信。先给我两个会导致不同人物抉择的故事走向，别靠单纯误会推动。",
};

export interface HeroInspirationPreset {
  readonly id: "suspense" | "drama" | "wonder";
  readonly label: string;
  readonly testId: string;
  readonly draftText: string;
  readonly discussText: string;
}

export const HERO_INSPIRATION_PRESETS: readonly HeroInspirationPreset[] = [
  {
    id: "suspense",
    label: "悬疑 · 雨夜旧书店",
    testId: "first-example",
    draftText: STARTER_EXAMPLES.draft,
    discussText: STARTER_EXAMPLES.discuss,
  },
  {
    id: "drama",
    label: "都市 · 凌晨末班车",
    testId: "hero-preset-drama",
    draftText:
      "凌晨一点的环线公交只剩两名乘客，刚辞职的录音师发现前排女生背包拉链里露出一盘写着自己名字的磁带。用克制的都市白描写两人开口前的试探。",
    discussText:
      "想写两位阔别七年的大学室友在搬家清算旧物时各自隐瞒了一件当年真相。给我两个能让情绪逐渐升温的冲突推进方案。",
  },
  {
    id: "wonder",
    label: "奇想 · 失重旧灯塔",
    testId: "hero-preset-wonder",
    draftText:
      "海平面退去十年的小岛上，守塔人每天仍按时点亮灯塔，今晚却在雾里听见了早已停航的汽笛声。用第一人称写出孤独与骤然被打破的悬念。",
    discussText:
      "我想设定一座每逢暴雨就会交换住客记忆片段的旧公寓，先帮我推演两条互相关联的人物线和核心代价。",
  },
] as const;

export const SEED_SPARK_MAX_CHARS = 60;

export interface SeedSparkPrompt {
  readonly id: "contrast" | "dilemma" | "anomaly";
  readonly label: "+ 主角反差" | "+ 开场困境" | "+ 反常细节";
  readonly snippet: string;
}

export const SEED_SPARK_PROMPTS: readonly SeedSparkPrompt[] = [
  {
    id: "contrast",
    label: "+ 主角反差",
    snippet: "主角表面沉稳寻常，私下却藏着不为人知的反差底牌",
  },
  {
    id: "dilemma",
    label: "+ 开场困境",
    snippet: "开场便陷入两难困局，必须在极短时间内做出抉择",
  },
  {
    id: "anomaly",
    label: "+ 反常细节",
    snippet: "现场露出一处反常的器物细节，暗示事情远非表面那样简单",
  },
] as const;

export function shouldShowSeedSparks(idea: string): boolean {
  const trimmed = idea.trim();
  if (trimmed.length === 0) return false;
  return Array.from(trimmed).length < SEED_SPARK_MAX_CHARS;
}

// 按句尾既有标点自然衔接追问短句，保留用户已写内容不覆盖。
export function appendSeedSpark(current: string, snippet: string): string {
  const cleanSnippet = snippet.trim().replace(/^[，,、；;：:\s]+/u, "");
  if (cleanSnippet.length === 0) return current;
  if (current.trim().length === 0) return cleanSnippet;
  const base = current.replace(/[ \t\u3000]+$/u, "");
  if (base.includes(cleanSnippet)) return current;
  if (/[\r\n]$/u.test(base) || /[，、；：…—。！？]$/u.test(base) || /[。！？.!?][”’"'）)】》]$/u.test(base)) {
    return `${base}${cleanSnippet}`;
  }
  if (/[,;:.!?]$/u.test(base)) {
    return `${base} ${cleanSnippet}`;
  }
  return `${base}，${cleanSnippet}`;
}

export function pickRandomHeroPresetText(
  intent: OnboardingEntryIntent,
  currentIdea = "",
  randomValue = Math.random(),
): string {
  const candidates = HERO_INSPIRATION_PRESETS.map((preset) =>
    intent === "discuss" ? preset.discussText : preset.draftText,
  );
  const trimmedCurrent = currentIdea.trim();
  const filtered =
    trimmedCurrent.length > 0 ? candidates.filter((item) => item !== currentIdea && item !== trimmedCurrent) : candidates;
  const pool = filtered.length > 0 ? filtered : candidates;
  const safeRandom = Number.isFinite(randomValue) ? randomValue : 0;
  const index = Math.min(pool.length - 1, Math.max(0, Math.floor(safeRandom * pool.length)));
  return pool[index]!;
}

function resolveStorage(storage?: OnboardingStorageLike | null): OnboardingStorageLike | null {
  if (storage !== undefined) return storage;
  return typeof localStorage !== "undefined" ? localStorage : null;
}

export function loadOnboardingStatus(
  storage?: OnboardingStorageLike | null,
): { readonly status: OnboardingStatus; readonly notice: string } {
  try {
    const target = resolveStorage(storage);
    if (target === null) return { status: "pending", notice: "" };
    const saved = target.getItem(ONBOARDING_STORAGE_KEY);
    if (saved === null) return { status: "pending", notice: "" };
    if (saved === "completed" || saved === "skipped") {
      return { status: saved, notice: "" };
    }
    return { status: "pending", notice: "引导记录无效，已恢复默认引导。" };
  } catch (error) {
    if (!(error instanceof DOMException)) throw error;
    return { status: "pending", notice: "无法读取引导记录，已按默认状态显示。" };
  }
}

export function saveOnboardingStatus(
  status: Exclude<OnboardingStatus, "pending">,
  storage?: OnboardingStorageLike | null,
): { readonly saved: boolean; readonly notice: string } {
  if (status !== "completed" && status !== "skipped") {
    throw new TypeError(`Invalid onboarding status: ${String(status)}`);
  }
  try {
    const target = resolveStorage(storage);
    if (target === null) {
      return { saved: false, notice: "无法保存引导状态，本次设置仅对当前窗口生效。" };
    }
    target.setItem(ONBOARDING_STORAGE_KEY, status);
    return { saved: true, notice: "" };
  } catch (error) {
    if (!(error instanceof DOMException)) throw error;
    return { saved: false, notice: "无法保存引导状态，本次设置仅对当前窗口生效。" };
  }
}

export function resolveNewBookHandoff(input: {
  readonly mode: "existing" | "new";
  readonly ok: boolean;
  readonly bookDir: string;
  readonly selectedPath: OnboardingPath | null;
}): PendingNewBookHandoff | null {
  if (input.mode !== "new" || !input.ok) return null;
  if (input.selectedPath !== "draft" && input.selectedPath !== "discuss") return null;
  if (input.bookDir.trim() === "") return null;
  return { bookDir: input.bookDir, intent: input.selectedPath };
}

interface HandoffContext {
  readonly sessionKind: "idle" | "mounted" | "reconnecting" | "diagnostic";
  readonly sessionBookDir?: string;
  readonly sessionMountId?: string;
  readonly listingMountId?: string;
  readonly chapterCount?: number;
}

// 新书的挂载通知与书目可能先后到达。只有同一挂载确认的空书才接收起步内容。
function matchNewBook(input: HandoffContext, bookDir: string): "drop" | "wait" | { mountId: string } {
  if (input.sessionKind === "idle" || input.sessionKind === "diagnostic" || input.sessionBookDir !== bookDir) {
    return "drop";
  }
  const { sessionMountId, listingMountId, chapterCount } = input;
  if (input.sessionKind === "reconnecting" || !sessionMountId || listingMountId !== sessionMountId || chapterCount === undefined) {
    return "wait";
  }
  return chapterCount === 0 ? { mountId: sessionMountId } : "drop";
}

export function consumeNewBookHandoff(input: HandoffContext & { readonly pending: PendingNewBookHandoff | null }) {
  const { pending } = input;
  if (pending === null) return { entry: null, nextPending: null };
  const match = matchNewBook(input, pending.bookDir);
  return {
    entry: typeof match === "object" ? pending.intent : null,
    nextPending: match === "wait" ? pending : null,
  };
}

export function resolveFirstChapterHandoff(input: {
  readonly mode: "existing" | "new";
  readonly ok: boolean;
  readonly bookDir: string;
  readonly idea: string | null | undefined;
  readonly intent?: OnboardingEntryIntent;
}): PendingFirstChapterHandoff | null {
  if (input.mode !== "new" || !input.ok) return null;
  if (input.bookDir.trim() === "") return null;
  if (typeof input.idea !== "string" || input.idea.trim() === "") return null;
  return {
    bookDir: input.bookDir,
    idea: input.idea,
    ...(input.intent !== undefined ? { intent: input.intent } : {}),
  };
}

export function consumeFirstChapterHandoff(input: HandoffContext & { readonly pending: PendingFirstChapterHandoff | null }) {
  const { pending } = input;
  if (pending === null) return { active: null, nextPending: null };
  const match = matchNewBook(input, pending.bookDir);
  return {
    active: typeof match === "object" ? { stage: "studio" as const, mountId: match.mountId, ...pending } : null,
    nextPending: match === "wait" ? pending : null,
  };
}

export function advanceFirstChapterToEditor(
  state: FirstChapterGuideState | null,
  input: {
    readonly mountId: string;
    readonly chapterId: string;
    readonly source: FirstChapterSource;
    readonly isFirstChapterAppend?: boolean;
    readonly updatedIdea?: string;
  },
): FirstChapterGuideState | null {
  if (state === null || state.stage !== "studio") return state;
  if (state.mountId !== input.mountId) return state;
  if (input.chapterId.trim() === "") return state;
  if (input.source === "adopted" && input.isFirstChapterAppend !== true) return state;
  const nextIdea =
    typeof input.updatedIdea === "string" && input.updatedIdea.trim() !== ""
      ? input.updatedIdea
      : state.idea;
  return {
    stage: "editor",
    mountId: state.mountId,
    bookDir: state.bookDir,
    chapterId: input.chapterId,
    idea: nextIdea,
    source: input.source,
  };
}

export function rebindFirstChapterOnReconnect(
  state: FirstChapterGuideState | null,
  input: {
    readonly sameBook: boolean;
    readonly nextMountId: string;
  },
): FirstChapterGuideState | null {
  if (state === null || !input.sameBook) return null;
  // 重连时 StudioDesk 按 mountId 重挂载，清掉 studio 阶段引导避免重复填入想法。
  if (state.stage === "studio") return null;
  if (input.nextMountId.trim() === "") return null;
  return { ...state, mountId: input.nextMountId };
}

export function isFirstChapterStudioActive(
  state: FirstChapterGuideState | null,
  input: { readonly mountId: string | null | undefined; readonly focused: boolean },
): state is Extract<FirstChapterGuideState, { readonly stage: "studio" }> {
  return (
    state !== null &&
    state.stage === "studio" &&
    !input.focused &&
    typeof input.mountId === "string" &&
    input.mountId.length > 0 &&
    state.mountId === input.mountId
  );
}

export function isFirstChapterEditorActive(
  state: FirstChapterGuideState | null,
  input: {
    readonly mountId: string | null | undefined;
    readonly chapterId: string | null | undefined;
    readonly focused: boolean;
  },
): state is Extract<FirstChapterGuideState, { readonly stage: "editor" }> {
  return (
    state !== null &&
    state.stage === "editor" &&
    !input.focused &&
    typeof input.mountId === "string" &&
    input.mountId.length > 0 &&
    typeof input.chapterId === "string" &&
    input.chapterId.length > 0 &&
    state.mountId === input.mountId &&
    state.chapterId === input.chapterId
  );
}

export function clampOnboardingStep(step: number): 0 | 1 | 2 {
  if (step >= 2) return 2;
  return step >= 1 ? 1 : 0;
}

export function starterExampleText(entrance: OnboardingEntryIntent): string {
  return STARTER_EXAMPLES[entrance];
}

export function applyStarterExample(currentInstruction: string, entrance: OnboardingEntryIntent): string | null {
  if (currentInstruction.trim() !== "") return null;
  return STARTER_EXAMPLES[entrance];
}

export function isStarterExampleText(currentInstruction: string): boolean {
  return currentInstruction === STARTER_EXAMPLES.draft || currentInstruction === STARTER_EXAMPLES.discuss;
}

export function shelfPathGuidance(
  path: OnboardingPath | null,
  options: {
    readonly hasRecentBooks: boolean;
    readonly hasDir: boolean;
    readonly hasConfiguredProfile: boolean;
  },
): { readonly highlight: "none" | "create" | "open"; readonly hint: string | null } {
  if (path === null) {
    return { highlight: "none", hint: null };
  }
  if (path === "draft" || path === "discuss") {
    const next = path === "discuss" ? "先聊想法" : "写第一章";
    const hint = options.hasDir
      ? `位置已选好，点「新建一本书」确认后才会进入「${next}」。`
      : `点新建并挑一个空文件夹，确认后才会进入「${next}」。`;
    return { highlight: "create", hint };
  }
  if (options.hasRecentBooks) {
    const hint = options.hasDir
      ? "点最近作品，或点「打开文件夹」打开已选路径继续写。"
      : "点最近作品，或点「打开文件夹」挑一个本地书稿继续写。";
    return { highlight: "open", hint };
  }
  const hint = options.hasDir
    ? "位置已选好，点「打开已有书」继续写。"
    : "点「打开已有书」直接挑一个本机书稿文件夹继续写。";
  return { highlight: "open", hint };
}
