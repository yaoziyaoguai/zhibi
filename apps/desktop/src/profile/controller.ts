import {
  checkProfileAliasConflict,
  MAX_PROFILE_ALIAS_LENGTH,
  OFFICIAL_PROFILE_URLS,
  OPENAI_MAX_MODEL,
  parseCompatibleBaseUrl,
  parseProfileAlias,
  parseProfileCreateInput,
  parseProfileId,
  PROFILE_KIND_NAMES,
  type ProfileCreateInput,
  type ProfileWindowRecord,
  type ProfileWindowSnapshot,
} from "../main/profile-policy.js";
import type { ProfileBridge } from "../preload/profile.js";
import { DEFAULT_CLOUD_MODEL_PROFILES } from "../shared/presets.js";
import type { ModelProfileKind, ModelProfileState } from "../shared/shell-contract.js";

export const DEFAULT_PROFILE_CONTEXT_WINDOW = 128_000;
export const DEFAULT_PROFILE_MAX_OUTPUT_TOKENS = 4096;

export type StatusTone = "idle" | "pending" | "success" | "error";

export interface ModelSuggestion {
  readonly kind: ModelProfileKind;
  readonly id: string;
  readonly label: string;
  readonly note?: string;
  readonly baseUrl?: string;
  readonly contextWindow?: number;
  readonly maxOutputTokens?: number;
  readonly source: "preset" | "example";
}

export interface ProfileStatusMeta {
  readonly label: string;
  readonly tone: "ok" | "warn" | "conflict";
  readonly note: string | null;
}

export interface ProfileListNotice {
  readonly tone: "success" | "warn" | "error";
  readonly message: string;
}

export interface ProfileCreateFormState {
  readonly kind: ModelProfileKind;
  readonly baseUrl: string;
  readonly endpointReadOnly: boolean;
  readonly originVisible: boolean;
  readonly originText: string;
  readonly originValid: boolean;
  readonly model: string;
  readonly modelPlaceholder: string;
  readonly modelHint: string;
  readonly modelSuggestions: ReadonlyArray<ModelSuggestion>;
  readonly matchedSuggestionId: string | null;
  readonly activeSuggestionIndex: number;
  readonly alias: string;
  readonly aliasHint: string;
  readonly aliasHintTone: "hint" | "ok" | "error";
  readonly showReasoning: boolean;
  readonly reasoningEffort: "" | "max";
  readonly contextWindow: number;
  readonly maxOutputTokens: number;
  readonly limitsSummary: string;
  readonly limitsHint: string;
  readonly limitsHintTone: "hint" | "ok";
  readonly limitsOverridden: boolean;
  readonly hasApiKey: boolean;
  readonly apiKeyClearToken: number;
  readonly submitting: boolean;
  readonly status: string;
  readonly statusTone: StatusTone;
}

export interface ProfileWindowState {
  readonly loading: boolean;
  readonly loadError: string | null;
  readonly revision: number;
  readonly metaCorrupt: boolean;
  readonly metaError: string | null;
  readonly profiles: ReadonlyArray<ProfileWindowRecord>;
  readonly editingId: string | null;
  readonly editingValue: string;
  readonly editingError: string | null;
  readonly mutatingId: string | null;
  readonly highlightId: string | null;
  readonly listNotice: ProfileListNotice | null;
  readonly form: ProfileCreateFormState;
}

export interface SubmitCreateOutcome {
  readonly ok: boolean;
  readonly closed: boolean;
  readonly focusTarget?: "alias" | "model";
}

export interface ProfileWindowControllerOptions {
  readonly bridge: ProfileBridge;
  readonly closeWindow: () => void;
  readonly onChange?: (state: ProfileWindowState) => void;
}

export interface ProfileWindowController {
  getState(): ProfileWindowState;
  subscribe(listener: (state: ProfileWindowState) => void): () => void;
  load(): Promise<void>;
  setKind(kind: ModelProfileKind): void;
  setEndpoint(value: string): void;
  setModel(value: string): void;
  selectModelSuggestion(modelId: string): void;
  moveActiveSuggestion(delta: -1 | 1): void;
  commitActiveSuggestion(): boolean;
  clearActiveSuggestion(): boolean;
  setAlias(value: string): void;
  setReasoningEffort(value: "" | "max"): void;
  setApiKey(value: string): void;
  setContextWindow(value: number): void;
  setMaxOutputTokens(value: number): void;
  submitCreate(options?: { readonly returnToBook?: boolean }): Promise<SubmitCreateOutcome>;
  startRename(id: string): void;
  setRenameValue(value: string): void;
  cancelRename(): boolean;
  submitRename(id: string, aliasOverride?: string | null): Promise<boolean>;
  resetAlias(id: string): Promise<boolean>;
  setEnabled(id: string, enabled: boolean): Promise<boolean>;
  handleEscape(): "cancelled-rename" | "closed-window";
  close(): void;
}

export function getProviderBadgeLabel(kind: ModelProfileKind): string {
  return PROFILE_KIND_NAMES[kind];
}

function isPlaceholderModelId(modelId: string): boolean {
  const normalized = modelId.trim().toLowerCase();
  return normalized.length === 0 || normalized.includes("replace-with");
}

function formatContextBadge(contextWindow: number): string {
  return contextWindow % 1000 === 0 ? `${contextWindow / 1000}K` : String(contextWindow);
}

function formatTokenNumber(value: number): string {
  return String(value).replace(/\B(?=(\d{3})+(?!\d))/g, ",");
}

// 仅收录仓库 presets.ts 与已有示例中的模型 ID，不臆造不存在的模型，也不声称在线可用。
const REPO_EXAMPLE_SUGGESTIONS: Readonly<Record<ModelProfileKind, ReadonlyArray<ModelSuggestion>>> = {
  openai: [
    { kind: "openai", id: "gpt-4.1", label: "gpt-4.1", source: "example" },
    { kind: "openai", id: OPENAI_MAX_MODEL, label: OPENAI_MAX_MODEL, note: "支持 MAX", source: "example" },
  ],
  anthropic: [
    { kind: "anthropic", id: "claude-sonnet-4-5", label: "claude-sonnet-4-5", source: "example" },
  ],
  compatible: [],
};

function buildModelSuggestionCatalog(): Readonly<Record<ModelProfileKind, ReadonlyArray<ModelSuggestion>>> {
  const buckets: Record<ModelProfileKind, ModelSuggestion[]> = {
    openai: [],
    anthropic: [],
    compatible: [],
  };
  const seen: Record<ModelProfileKind, Set<string>> = {
    openai: new Set(),
    anthropic: new Set(),
    compatible: new Set(),
  };

  for (const spec of DEFAULT_CLOUD_MODEL_PROFILES) {
    if (isPlaceholderModelId(spec.modelId)) continue;
    const targetKind: ModelProfileKind | null =
      spec.api === "anthropic-messages"
        ? "anthropic"
        : spec.api === "openai-responses"
          ? "openai"
          : spec.api === "openai-completions"
            ? "compatible"
            : null;
    if (targetKind === null) continue;
    const modelId = spec.modelId.trim();
    if (seen[targetKind].has(modelId)) continue;
    seen[targetKind].add(modelId);
    const contextWindow = spec.capabilities.contextWindow;
    const maxOutputTokens = spec.capabilities.maxOutputTokens;
    const baseUrl = targetKind === "compatible" && spec.baseUrl.trim().length > 0 ? spec.baseUrl.trim() : undefined;
    buckets[targetKind].push({
      kind: targetKind,
      id: modelId,
      label: modelId,
      note: formatContextBadge(contextWindow),
      ...(baseUrl === undefined ? {} : { baseUrl }),
      contextWindow,
      maxOutputTokens,
      source: "preset",
    });
  }

  for (const targetKind of ["openai", "anthropic", "compatible"] as const) {
    for (const example of REPO_EXAMPLE_SUGGESTIONS[targetKind]) {
      if (seen[targetKind].has(example.id)) continue;
      seen[targetKind].add(example.id);
      buckets[targetKind].push(example);
    }
  }

  return buckets;
}

const MODEL_SUGGESTION_CATALOG = buildModelSuggestionCatalog();

export function getModelSuggestions(kind: ModelProfileKind): ReadonlyArray<ModelSuggestion> {
  return MODEL_SUGGESTION_CATALOG[kind];
}

export function findModelSuggestion(kind: ModelProfileKind, modelId: string): ModelSuggestion | null {
  const trimmed = modelId.trim();
  if (trimmed.length === 0) return null;
  return MODEL_SUGGESTION_CATALOG[kind].find((entry) => entry.id === trimmed) ?? null;
}

function getModelPlaceholder(kind: ModelProfileKind): string {
  switch (kind) {
    case "openai":
      return "例如：gpt-4.1，或直接输入其他 OpenAI 模型 ID";
    case "anthropic":
      return "例如：claude-sonnet-5-5，或直接输入其他 Anthropic 模型 ID";
    case "compatible":
      return "例如：deepseek-reasoner，或填写网关提供的模型 / 接入点 ID";
  }
}

function getModelHint(kind: ModelProfileKind): string {
  if (kind === "compatible") {
    return "以上为仓库内置常见参考，不代表实时可用；实际模型 ID 与上下文上限请以所用网关为准，支持自由输入。";
  }
  return "以上为仓库内置参考，不代表实时可用；可直接点击选用，或自由输入任意模型 ID。";
}

function computeLimitsSummary(contextWindow: number, maxOutputTokens: number): string {
  if (
    Number.isSafeInteger(contextWindow) &&
    Number.isSafeInteger(maxOutputTokens) &&
    contextWindow >= 2 &&
    maxOutputTokens >= 1
  ) {
    return `${formatTokenNumber(contextWindow)} / ${formatTokenNumber(maxOutputTokens)}`;
  }
  return "请填写有效整数";
}

function computeLimitsHint(
  kind: ModelProfileKind,
  matchedSuggestion: ModelSuggestion | null,
  limitsOverridden: boolean,
): { readonly text: string; readonly tone: "hint" | "ok" } {
  const hasPresetLimits = matchedSuggestion?.contextWindow !== undefined;
  if (kind === "compatible") {
    if (limitsOverridden) {
      return {
        text: "已使用你填写的令牌上限；兼容网关的实际窗口与输出上限请以所用网关为准。",
        tone: "ok",
      };
    }
    if (hasPresetLimits) {
      return {
        text: "已按参考预设填入令牌上限；兼容网关的实际窗口与输出上限请以所用网关为准，可直接覆写。",
        tone: "ok",
      };
    }
    return {
      text: `未命中预设时默认上下文 ${formatTokenNumber(DEFAULT_PROFILE_CONTEXT_WINDOW)}；兼容网关的实际窗口与输出上限请以所用网关为准，可直接覆写。`,
      tone: "ok",
    };
  }
  if (limitsOverridden) {
    return {
      text: "已使用你自定义的令牌上限，将原样保存到新档案。",
      tone: "hint",
    };
  }
  if (hasPresetLimits) {
    return {
      text: "已按所选预设参考填入令牌上限，可随时按需覆写。",
      tone: "ok",
    };
  }
  return {
    text: `未命中预设时默认上下文 ${formatTokenNumber(DEFAULT_PROFILE_CONTEXT_WINDOW)}、单次输出 ${formatTokenNumber(DEFAULT_PROFILE_MAX_OUTPUT_TOKENS)}，可按模型规格自由覆写。`,
    tone: "hint",
  };
}

export function getProfileStatusMeta(state: ModelProfileState): ProfileStatusMeta {
  switch (state) {
    case "active":
      return {
        label: "已启用",
        tone: "ok",
        note: "已启用，将在实际发送时核验本机凭据与连接。",
      };
    case "disabled":
      return {
        label: "已停用",
        tone: "warn",
        note: "已停用，不会参与发送；可随时恢复，加密密钥仍在。",
      };
    case "unavailable":
      return {
        label: "不可用",
        tone: "conflict",
        note: "本机凭据当前无法解密（可能来自不同构建或系统钥匙串已变更），发送时会被拦截。请新建并重新保存一份档案。",
      };
    case "corrupt":
      return {
        label: "元数据异常",
        tone: "conflict",
        note: "元数据异常，已暂停使用以防误投。",
      };
  }
}

export function countCodePoints(value: string): number {
  return Array.from(value).length;
}

function predictNextProfileId(kind: ModelProfileKind, profiles: ReadonlyArray<ProfileWindowRecord>): string {
  let maxOrdinal = 0;
  for (const profile of profiles) {
    if (profile.kind !== kind) continue;
    const parsed = parseProfileId(profile.id);
    if (parsed !== null && parsed.ordinal > maxOrdinal) {
      maxOrdinal = parsed.ordinal;
    }
  }
  return `${kind}-${maxOrdinal + 1}`;
}

function computeAliasHint(
  alias: string,
  kind: ModelProfileKind,
  profiles: ReadonlyArray<ProfileWindowRecord>,
): { readonly text: string; readonly tone: "hint" | "ok" | "error" } {
  if (alias === "") {
    return {
      text: `留空将自动使用默认名（如 ${PROFILE_KIND_NAMES[kind]} 1），最多 ${MAX_PROFILE_ALIAS_LENGTH} 个字符。`,
      tone: "hint",
    };
  }
  const parsed = parseProfileAlias(alias);
  if (!parsed.ok) {
    return { text: parsed.message, tone: "error" };
  }
  const predictedId = predictNextProfileId(kind, profiles);
  const conflict = checkProfileAliasConflict(predictedId, parsed.alias, profiles);
  if (!conflict.ok) {
    return { text: conflict.message, tone: "error" };
  }
  return {
    text: `将显示为「${parsed.alias}」（${countCodePoints(parsed.alias)}/${MAX_PROFILE_ALIAS_LENGTH}）`,
    tone: "ok",
  };
}

function computeOriginHint(
  kind: ModelProfileKind,
  baseUrl: string,
): { readonly visible: boolean; readonly text: string; readonly valid: boolean } {
  if (kind !== "compatible") {
    return { visible: false, text: "", valid: true };
  }
  const url = parseCompatibleBaseUrl(baseUrl.trim());
  if (url === null) {
    return {
      visible: true,
      text: "请输入公网 HTTPS 基础地址（例如服务商提供的 /v1 地址）。",
      valid: false,
    };
  }
  return {
    visible: true,
    text: `目标来源：${url.origin}`,
    valid: true,
  };
}

export function createProfileWindowController(
  options: ProfileWindowControllerOptions,
): ProfileWindowController {
  const { bridge, closeWindow } = options;
  const listeners = new Set<(state: ProfileWindowState) => void>();
  if (options.onChange !== undefined) {
    listeners.add(options.onChange);
  }

  // 密钥只保留在控制器私有闭包中，绝不写入公开 state、DOM 文本或错误消息。
  let pendingApiKey = "";
  let compatibleEndpoint = "";
  let endpointFromSuggestion = false;
  let snapshotEpoch = 0;

  let loading = true;
  let loadError: string | null = null;
  let revision = 0;
  let metaCorrupt = false;
  let metaError: string | null = null;
  let profiles: ReadonlyArray<ProfileWindowRecord> = [];
  let editingId: string | null = null;
  let editingValue = "";
  let editingError: string | null = null;
  let mutatingId: string | null = null;
  let highlightId: string | null = null;
  let listNotice: ProfileListNotice | null = null;

  let kind: ModelProfileKind = "openai";
  let baseUrl: string = OFFICIAL_PROFILE_URLS.openai;
  let model = "";
  let alias = "";
  let reasoningEffort: "" | "max" = "";
  let contextWindow = DEFAULT_PROFILE_CONTEXT_WINDOW;
  let maxOutputTokens = DEFAULT_PROFILE_MAX_OUTPUT_TOKENS;
  let contextWindowTouched = false;
  let maxOutputTokensTouched = false;
  let activeSuggestionIndex = -1;
  let lastSelectedSuggestion: { readonly kind: ModelProfileKind; readonly id: string } | null = null;
  let apiKeyClearToken = 0;
  let submitting = false;
  let status = "";
  let statusTone: StatusTone = "idle";

  let currentState = buildState();

  function syncModelDerivedState(): void {
    if (kind !== "openai" || model.trim() !== OPENAI_MAX_MODEL) {
      reasoningEffort = "";
    }
    const matched = findModelSuggestion(kind, model);
    if (!contextWindowTouched) {
      contextWindow = matched?.contextWindow ?? DEFAULT_PROFILE_CONTEXT_WINDOW;
    }
    if (!maxOutputTokensTouched) {
      maxOutputTokens = matched?.maxOutputTokens ?? DEFAULT_PROFILE_MAX_OUTPUT_TOKENS;
    }
  }

  function buildState(): ProfileWindowState {
    const showReasoning = kind === "openai" && model.trim() === OPENAI_MAX_MODEL;
    const effectiveReasoning: "" | "max" = showReasoning ? reasoningEffort : "";
    const origin = computeOriginHint(kind, baseUrl);
    const aliasFeedback = computeAliasHint(alias, kind, profiles);
    const modelSuggestions = getModelSuggestions(kind);
    const matchedSuggestion = findModelSuggestion(kind, model);
    const clampedActiveIndex =
      activeSuggestionIndex >= 0 && activeSuggestionIndex < modelSuggestions.length
        ? activeSuggestionIndex
        : -1;
    const limitsOverridden = contextWindowTouched || maxOutputTokensTouched;
    const limitsFeedback = computeLimitsHint(kind, matchedSuggestion, limitsOverridden);
    return {
      loading,
      loadError,
      revision,
      metaCorrupt,
      metaError,
      profiles,
      editingId,
      editingValue,
      editingError,
      mutatingId,
      highlightId,
      listNotice,
      form: {
        kind,
        baseUrl,
        endpointReadOnly: kind !== "compatible",
        originVisible: origin.visible,
        originText: origin.text,
        originValid: origin.valid,
        model,
        modelPlaceholder: getModelPlaceholder(kind),
        modelHint: getModelHint(kind),
        modelSuggestions,
        matchedSuggestionId: matchedSuggestion?.id ?? null,
        activeSuggestionIndex: clampedActiveIndex,
        alias,
        aliasHint: aliasFeedback.text,
        aliasHintTone: aliasFeedback.tone,
        showReasoning,
        reasoningEffort: effectiveReasoning,
        contextWindow,
        maxOutputTokens,
        limitsSummary: computeLimitsSummary(contextWindow, maxOutputTokens),
        limitsHint: limitsFeedback.text,
        limitsHintTone: limitsFeedback.tone,
        limitsOverridden,
        hasApiKey: pendingApiKey.length > 0,
        apiKeyClearToken,
        submitting,
        status,
        statusTone,
      },
    };
  }

  function notify(): void {
    currentState = buildState();
    for (const listener of listeners) {
      listener(currentState);
    }
  }

  function clearPendingApiKey(): void {
    pendingApiKey = "";
    apiKeyClearToken += 1;
  }

  function applySnapshot(snapshot: ProfileWindowSnapshot): void {
    revision = snapshot.revision;
    metaCorrupt = snapshot.metaCorrupt;
    metaError = snapshot.metaError ?? null;
    profiles = snapshot.profiles;
    loadError = null;
    loading = false;
    if (metaCorrupt || (editingId !== null && !profiles.some((entry) => entry.id === editingId))) {
      editingId = null;
      editingValue = "";
      editingError = null;
    }
  }

  async function load(): Promise<void> {
    const myEpoch = snapshotEpoch;
    loading = true;
    loadError = null;
    notify();
    try {
      const snapshot = await bridge.list();
      if (myEpoch !== snapshotEpoch) return;
      applySnapshot(snapshot);
      notify();
    } catch (error) {
      if (!(error instanceof Error)) throw error;
      if (myEpoch !== snapshotEpoch) return;
      loading = false;
      loadError = "无法读取已保存的模型档案，请稍后重试。";
      notify();
    }
  }

  function setKind(nextKind: ModelProfileKind): void {
    const prevKind = kind;
    if (kind === "compatible") {
      compatibleEndpoint = baseUrl;
    }
    kind = nextKind;
    baseUrl = nextKind === "compatible" ? compatibleEndpoint : OFFICIAL_PROFILE_URLS[nextKind];
    endpointFromSuggestion = false;
    activeSuggestionIndex = -1;
    // 若当前模型 ID 是从上一个服务商的候选芯片点选填入的，切换到另一官方服务商时清空，避免带入跨服务无效 ID；
    // 手工输入的模型 ID（或切往兼容网关）完整保留，避免误清作者输入。
    if (
      nextKind !== prevKind &&
      nextKind !== "compatible" &&
      lastSelectedSuggestion !== null &&
      lastSelectedSuggestion.kind === prevKind &&
      model === lastSelectedSuggestion.id
    ) {
      model = "";
      lastSelectedSuggestion = null;
    }
    syncModelDerivedState();
    // 换服务后立即清空尚未提交的密钥，避免串投。
    clearPendingApiKey();
    notify();
  }

  function setEndpoint(value: string): void {
    if (kind !== "compatible") return;
    baseUrl = value;
    compatibleEndpoint = value;
    endpointFromSuggestion = false;
    // 换地址后立即清空尚未提交的密钥，避免串投。
    clearPendingApiKey();
    notify();
  }

  function setModel(value: string): void {
    model = value;
    activeSuggestionIndex = -1;
    lastSelectedSuggestion = null;
    syncModelDerivedState();
    notify();
  }

  function selectModelSuggestion(modelId: string): void {
    model = modelId;
    activeSuggestionIndex = -1;
    lastSelectedSuggestion = { kind, id: modelId };
    const matched = findModelSuggestion(kind, modelId);
    if (
      kind === "compatible" &&
      matched?.baseUrl !== undefined &&
      (baseUrl.trim() === "" || endpointFromSuggestion)
    ) {
      const prevEndpoint = baseUrl.trim();
      baseUrl = matched.baseUrl;
      compatibleEndpoint = matched.baseUrl;
      endpointFromSuggestion = true;
      // 仅当由另一预设端点切换至不同预设端点时清空密钥，避免跨服务商串投。
      if (prevEndpoint !== "" && prevEndpoint !== matched.baseUrl && pendingApiKey.length > 0) {
        clearPendingApiKey();
      }
    }
    syncModelDerivedState();
    notify();
  }

  function moveActiveSuggestion(delta: -1 | 1): void {
    const suggestions = getModelSuggestions(kind);
    if (suggestions.length === 0) {
      if (activeSuggestionIndex !== -1) {
        activeSuggestionIndex = -1;
        notify();
      }
      return;
    }
    if (activeSuggestionIndex < 0 || activeSuggestionIndex >= suggestions.length) {
      activeSuggestionIndex = delta > 0 ? 0 : suggestions.length - 1;
    } else {
      activeSuggestionIndex = (activeSuggestionIndex + delta + suggestions.length) % suggestions.length;
    }
    notify();
  }

  function commitActiveSuggestion(): boolean {
    const suggestions = getModelSuggestions(kind);
    if (activeSuggestionIndex < 0 || activeSuggestionIndex >= suggestions.length) {
      return false;
    }
    selectModelSuggestion(suggestions[activeSuggestionIndex]!.id);
    return true;
  }

  function clearActiveSuggestion(): boolean {
    if (activeSuggestionIndex < 0) return false;
    activeSuggestionIndex = -1;
    notify();
    return true;
  }

  function setAlias(value: string): void {
    alias = value;
    notify();
  }

  function setReasoningEffort(value: "" | "max"): void {
    reasoningEffort = kind === "openai" && model.trim() === OPENAI_MAX_MODEL && value === "max" ? "max" : "";
    notify();
  }

  function setApiKey(value: string): void {
    pendingApiKey = value;
    notify();
  }

  function setContextWindow(value: number): void {
    contextWindow = value;
    contextWindowTouched = true;
    notify();
  }

  function setMaxOutputTokens(value: number): void {
    maxOutputTokens = value;
    maxOutputTokensTouched = true;
    notify();
  }

  async function submitCreate(
    submitOptions?: { readonly returnToBook?: boolean },
  ): Promise<SubmitCreateOutcome> {
    if (submitting) return { ok: false, closed: false };
    const returnToBook = submitOptions?.returnToBook === true;
    const capturedApiKey = pendingApiKey;
    // 无论校验是否通过，提交动作触发时立即清空密钥输入，永不滞留或回显。
    clearPendingApiKey();

    if (metaCorrupt) {
      status = "档案元数据异常，已暂停保存；请先恢复元数据文件后刷新重试。";
      statusTone = "error";
      notify();
      return { ok: false, closed: false };
    }

    const showReasoning = kind === "openai" && model.trim() === OPENAI_MAX_MODEL;
    const effectiveReasoning = showReasoning && reasoningEffort === "max" ? "max" : undefined;

    const checked = parseProfileCreateInput({
      kind,
      baseUrl,
      model,
      apiKey: capturedApiKey,
      contextWindow,
      maxOutputTokens,
      ...(effectiveReasoning === undefined ? {} : { reasoningEffort: effectiveReasoning }),
      ...(alias === "" ? {} : { alias }),
    });
    if (!checked.ok) {
      status = checked.message;
      statusTone = "error";
      notify();
      return { ok: false, closed: false };
    }

    submitting = true;
    status = "正在保存档案…";
    statusTone = "pending";
    notify();

    const payload: ProfileCreateInput = checked.alias === null
      ? checked.draft
      : { ...checked.draft, alias: checked.alias };

    try {
      const result = await bridge.save(payload);
      if (!result.ok) {
        if (result.snapshot !== undefined) {
          snapshotEpoch += 1;
          applySnapshot(result.snapshot);
        }
        submitting = false;
        status = result.message;
        statusTone = "error";
        notify();
        return { ok: false, closed: false };
      }

      snapshotEpoch += 1;
      applySnapshot(result.snapshot);
      highlightId = result.id;
      submitting = false;

      if (returnToBook) {
        status = "";
        statusTone = "idle";
        notify();
        closeWindow();
        return { ok: true, closed: true };
      }

      model = "";
      alias = "";
      reasoningEffort = "";
      activeSuggestionIndex = -1;
      lastSelectedSuggestion = null;
      contextWindowTouched = false;
      maxOutputTokensTouched = false;
      contextWindow = DEFAULT_PROFILE_CONTEXT_WINDOW;
      maxOutputTokens = DEFAULT_PROFILE_MAX_OUTPUT_TOKENS;
      status = `已保存「${result.displayName}」`;
      statusTone = "success";
      listNotice = null;
      notify();
      return { ok: true, closed: false, focusTarget: "alias" };
    } catch (error) {
      if (!(error instanceof Error)) throw error;
      submitting = false;
      status = "无法保存模型档案，请关闭窗口后重试。";
      statusTone = "error";
      notify();
      return { ok: false, closed: false };
    }
  }

  function startRename(id: string): void {
    if (metaCorrupt || mutatingId !== null) return;
    const record = profiles.find((entry) => entry.id === id);
    if (record === undefined) return;
    editingId = record.id;
    editingValue = record.alias ?? "";
    editingError = null;
    notify();
  }

  function setRenameValue(value: string): void {
    if (editingId === null) return;
    editingValue = value;
    editingError = null;
    notify();
  }

  function cancelRename(): boolean {
    if (editingId === null) return false;
    editingId = null;
    editingValue = "";
    editingError = null;
    notify();
    return true;
  }

  async function submitRename(id: string, aliasOverride?: string | null): Promise<boolean> {
    if (mutatingId !== null) return false;
    const record = profiles.find((entry) => entry.id === id);
    const rawAlias = aliasOverride !== undefined ? aliasOverride : editingValue;

    let normalizedAlias: string | null = null;
    if (rawAlias !== null) {
      const parsed = parseProfileAlias(rawAlias);
      if (!parsed.ok) {
        const message = rawAlias.trim().length === 0 && record?.alias !== null
          ? "档案别名不能为空白；若要恢复默认名，请点击「恢复默认名」。"
          : parsed.message;
        if (editingId === id) {
          editingError = message;
        } else {
          listNotice = { tone: "error", message };
        }
        notify();
        return false;
      }
      normalizedAlias = parsed.alias;
    }

    mutatingId = id;
    editingError = null;
    notify();

    try {
      const result = await bridge.rename({
        id,
        alias: normalizedAlias,
        expectedRevision: revision,
      });
      snapshotEpoch += 1;
      applySnapshot(result.snapshot);
      mutatingId = null;

      if (result.ok) {
        editingId = null;
        editingValue = "";
        editingError = null;
        highlightId = result.profile.id;
        listNotice = {
          tone: "success",
          message: result.profile.alias === null
            ? `已恢复默认名称「${result.profile.displayName}」。`
            : `已将档案改名为「${result.profile.displayName}」。`,
        };
        notify();
        return true;
      }

      if (result.code === "meta_corrupt" || result.snapshot.metaCorrupt) {
        editingId = null;
        editingValue = "";
        editingError = null;
        listNotice = { tone: "error", message: result.message };
      } else if (result.code === "revision_conflict") {
        if (editingId === id) {
          editingError = result.message;
        }
        listNotice = { tone: "warn", message: result.message };
      } else if (editingId === id && normalizedAlias !== null) {
        editingError = result.message;
      } else {
        listNotice = { tone: "error", message: result.message };
      }
      notify();
      return false;
    } catch (error) {
      if (!(error instanceof Error)) throw error;
      mutatingId = null;
      const message = "无法保存档案名称，请刷新列表后重试。";
      if (editingId === id) {
        editingError = message;
      } else {
        listNotice = { tone: "error", message };
      }
      notify();
      return false;
    }
  }

  async function resetAlias(id: string): Promise<boolean> {
    return submitRename(id, null);
  }

  async function setEnabled(id: string, enabled: boolean): Promise<boolean> {
    if (mutatingId !== null) return false;
    mutatingId = id;
    notify();

    try {
      const result = await bridge.setEnabled({
        id,
        enabled,
        expectedRevision: revision,
      });
      snapshotEpoch += 1;
      applySnapshot(result.snapshot);
      mutatingId = null;

      if (result.ok) {
        highlightId = result.profile.id;
        if (result.profile.state === "disabled") {
          listNotice = {
            tone: "success",
            message: `已停用「${result.profile.displayName}」，可随时恢复，加密密钥已保留。`,
          };
        } else if (result.profile.state === "active") {
          listNotice = {
            tone: "success",
            message: `已恢复「${result.profile.displayName}」，可在写作窗口中重新选用。`,
          };
        } else {
          listNotice = {
            tone: "warn",
            message: `已取消「${result.profile.displayName}」的停用状态，但当前本机凭据不可用。`,
          };
        }
        notify();
        return true;
      }

      listNotice = {
        tone: result.code === "revision_conflict" ? "warn" : "error",
        message: result.message,
      };
      notify();
      return false;
    } catch (error) {
      if (!(error instanceof Error)) throw error;
      mutatingId = null;
      listNotice = { tone: "error", message: "无法更新档案状态，请刷新列表后重试。" };
      notify();
      return false;
    }
  }

  function handleEscape(): "cancelled-rename" | "closed-window" {
    if (editingId !== null) {
      cancelRename();
      return "cancelled-rename";
    }
    closeWindow();
    return "closed-window";
  }

  function close(): void {
    closeWindow();
  }

  return {
    getState: () => currentState,
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    load,
    setKind,
    setEndpoint,
    setModel,
    selectModelSuggestion,
    moveActiveSuggestion,
    commitActiveSuggestion,
    clearActiveSuggestion,
    setAlias,
    setReasoningEffort,
    setApiKey,
    setContextWindow,
    setMaxOutputTokens,
    submitCreate,
    startRename,
    setRenameValue,
    cancelRename,
    submitRename,
    resetAlias,
    setEnabled,
    handleEscape,
    close,
  };
}
