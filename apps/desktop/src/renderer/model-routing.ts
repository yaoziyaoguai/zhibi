/**
 * 主力写作模型 + 轻量辅助模型双槽路由（纯前端非敏感档案 ID 选择，不触碰密钥通道）。
 */

export const MODEL_ROUTING_STORAGE_KEY = "zhibi.model-routing.v1";

export interface ModelRoutingPreference {
  readonly primaryProfileId?: string;
  readonly fastProfileId?: string;
}

export interface RoutingStorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

function defaultStorage(): RoutingStorageLike | null {
  if (typeof window === "undefined") return null;
  return window.localStorage;
}

export function loadModelRouting(storage?: RoutingStorageLike | null): ModelRoutingPreference {
  const store = storage === undefined ? defaultStorage() : storage;
  if (store === null) return {};
  try {
    const raw = store.getItem(MODEL_ROUTING_STORAGE_KEY);
    if (raw === null) return {};
    const parsed: unknown = JSON.parse(raw);
    if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    const rec = parsed as Record<string, unknown>;
    return {
      ...(typeof rec.primaryProfileId === "string" && rec.primaryProfileId.length > 0
        ? { primaryProfileId: rec.primaryProfileId }
        : {}),
      ...(typeof rec.fastProfileId === "string" && rec.fastProfileId.length > 0
        ? { fastProfileId: rec.fastProfileId }
        : {}),
    };
  } catch (error) {
    if (error instanceof SyntaxError || error instanceof DOMException) return {};
    throw error;
  }
}

export function saveModelRouting(
  pref: ModelRoutingPreference,
  storage?: RoutingStorageLike | null,
): void {
  const store = storage === undefined ? defaultStorage() : storage;
  if (store === null) return;
  try {
    store.setItem(MODEL_ROUTING_STORAGE_KEY, JSON.stringify(pref));
  } catch (error) {
    if (!(error instanceof DOMException)) throw error;
  }
}

/** 审稿/提炼等轻量任务优先使用配置的 fastProfileId（须仍处于可用状态），否则回退主力模型。 */
export function resolveRoutedProfileId(options: {
  readonly intent: "discuss" | "draft" | "revise" | "review";
  readonly routing: ModelRoutingPreference;
  readonly availableIds: readonly string[];
  readonly fallbackId: string;
}): string {
  const usable = new Set(options.availableIds);
  if (options.intent === "review" && options.routing.fastProfileId && usable.has(options.routing.fastProfileId)) {
    return options.routing.fastProfileId;
  }
  if (options.routing.primaryProfileId && usable.has(options.routing.primaryProfileId)) {
    return options.routing.primaryProfileId;
  }
  return options.fallbackId;
}
