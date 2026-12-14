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
import type { ModelProfileKind, ModelProfileState } from "../shared/shell-contract.js";

export type StatusTone = "idle" | "pending" | "success" | "error";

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
  readonly alias: string;
  readonly aliasHint: string;
  readonly aliasHintTone: "hint" | "ok" | "error";
  readonly showReasoning: boolean;
  readonly reasoningEffort: "" | "max";
  readonly contextWindow: number;
  readonly maxOutputTokens: number;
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
  let contextWindow = 32000;
  let maxOutputTokens = 4096;
  let apiKeyClearToken = 0;
  let submitting = false;
  let status = "";
  let statusTone: StatusTone = "idle";

  let currentState = buildState();

  function buildState(): ProfileWindowState {
    const showReasoning = kind === "openai" && model.trim() === OPENAI_MAX_MODEL;
    const effectiveReasoning: "" | "max" = showReasoning ? reasoningEffort : "";
    const origin = computeOriginHint(kind, baseUrl);
    const aliasFeedback = computeAliasHint(alias, kind, profiles);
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
        alias,
        aliasHint: aliasFeedback.text,
        aliasHintTone: aliasFeedback.tone,
        showReasoning,
        reasoningEffort: effectiveReasoning,
        contextWindow,
        maxOutputTokens,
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
    if (kind === "compatible") {
      compatibleEndpoint = baseUrl;
    }
    kind = nextKind;
    baseUrl = nextKind === "compatible" ? compatibleEndpoint : OFFICIAL_PROFILE_URLS[nextKind];
    if (nextKind !== "openai" || model.trim() !== OPENAI_MAX_MODEL) {
      reasoningEffort = "";
    }
    // 换服务后立即清空尚未提交的密钥，避免串投。
    clearPendingApiKey();
    notify();
  }

  function setEndpoint(value: string): void {
    if (kind !== "compatible") return;
    baseUrl = value;
    compatibleEndpoint = value;
    // 换地址后立即清空尚未提交的密钥，避免串投。
    clearPendingApiKey();
    notify();
  }

  function setModel(value: string): void {
    model = value;
    if (kind !== "openai" || model.trim() !== OPENAI_MAX_MODEL) {
      reasoningEffort = "";
    }
    notify();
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
    notify();
  }

  function setMaxOutputTokens(value: number): void {
    maxOutputTokens = value;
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
