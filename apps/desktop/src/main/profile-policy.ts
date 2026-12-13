import type {
  BoundProfile,
  ModelProfileKind,
  ModelProfileRuntimeState,
  ModelProfileState,
  ModelProfileStatus,
  ProfileResolveDenialReason,
  ProfileStateChangedMessage,
} from "../shared/shell-contract.js";

export const OFFICIAL_PROFILE_URLS = {
  openai: "https://api.openai.com/v1",
  anthropic: "https://api.anthropic.com",
} as const;

export const OPENAI_MAX_MODEL = "gpt-6.2-sol";

export const PROFILE_KIND_NAMES: Record<ModelProfileKind, string> = {
  openai: "OpenAI",
  anthropic: "Anthropic",
  compatible: "兼容网关",
};

function isPublicHost(host: string): boolean {
  if (host.startsWith("[")) {
    const [prefix, subnet] = host.slice(1, -1).split(":");
    const block = Number.parseInt(prefix!, 16);
    // 只接受全球单播，排除文档、协议专用和 6to4 地址。
    return block >= 0x2000 && block < 0x3fff && block !== 0x2002 &&
      (block !== 0x2001 || (Number.parseInt(subnet!, 16) >= 0x200 && subnet !== "db8"));
  }
  if (/^\d+\.\d+\.\d+\.\d+$/.test(host)) {
    // URL 已将十六进制、整数和简写 IPv4 规范化为四段十进制。
    const [a, b, c] = host.split(".").map(Number);
    return a !== 0 && a !== 10 && a !== 127 && a! < 224 &&
      !(a === 100 && b! >= 64 && b! <= 127) &&
      !(a === 169 && b === 254) && !(a === 172 && b! >= 16 && b! <= 31) &&
      !(a === 192 && (b === 168 || (b === 0 && (c === 0 || c === 2)) || (b === 88 && c === 99))) &&
      !(a === 198 && (b === 18 || b === 19 || (b === 51 && c === 100))) &&
      !(a === 203 && b === 0 && c === 113);
  }
  return host.length <= 253 && host.includes(".") &&
    host.split(".").every((label) => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label)) &&
    !/(?:^|\.)(?:localhost|localdomain|local|internal|lan|home|home\.arpa)$/.test(host);
}

/** 此处只做不联网的语法与字面地址检查。云适配器还须在实际连接时检查解析地址。 */
export function parseCompatibleBaseUrl(input: string): URL | null {
  if (input.length > 2048 || !/^https:\/\//i.test(input) || /[\s\\?#\u0000-\u001f\u007f]/.test(input)) return null;
  const authority = input.slice("https://".length).split("/", 1)[0]!;
  if (authority.length === 0 || authority.includes("@") || !URL.canParse(input)) return null;
  const url = new URL(input);
  const basePath = url.pathname.replace(/\/+$/, "");
  if (url.username !== "" || url.password !== "" || !isPublicHost(url.hostname) ||
      /\/chat\/completions$/i.test(basePath)) return null;
  return new URL(`${url.origin}${basePath}`);
}

export const PROFILE_ID_PATTERN = /^(openai|anthropic|compatible)-([1-9]\d{0,8})$/;
export const MAX_PROFILE_ALIAS_LENGTH = 40;

// 拒绝 ASCII 控制符、DEL、C1、零宽/双向格式控制符、行段分隔符与孤立代理项。
const DISALLOWED_ALIAS_CHARS = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\p{Cs}]/u;

export interface ParsedProfileId {
  readonly id: string;
  readonly kind: ModelProfileKind;
  readonly ordinal: number;
}

export function parseProfileId(raw: unknown): ParsedProfileId | null {
  if (typeof raw !== "string") return null;
  const match = PROFILE_ID_PATTERN.exec(raw);
  if (match === null) return null;
  return { id: raw, kind: match[1] as ModelProfileKind, ordinal: Number(match[2]) };
}

export function defaultProfileDisplayName(kind: ModelProfileKind, ordinal: number): string {
  return `${PROFILE_KIND_NAMES[kind]} ${ordinal}`;
}

/** 用于查重与防冒充的规范化键：NFKC 折合全半角与兼容字形、合并内部空白并统一大小写。 */
export function normalizeAliasKey(input: string): string {
  return input.normalize("NFKC").trim().replace(/\s+/gu, " ").toLowerCase();
}

const RESERVED_DEFAULT_NAME_KEYS: ReadonlyArray<readonly [ModelProfileKind, string]> = [
  ["openai", normalizeAliasKey(PROFILE_KIND_NAMES.openai)],
  ["anthropic", normalizeAliasKey(PROFILE_KIND_NAMES.anthropic)],
  ["compatible", normalizeAliasKey(PROFILE_KIND_NAMES.compatible)],
];

/** 若文本命中系统保留默认显示名格式（如 `OpenAI 2`、`兼容网关 1`），返回对应档案 ID；否则返回 null。 */
export function matchReservedDefaultDisplayNameId(alias: string): string | null {
  const key = normalizeAliasKey(alias);
  for (const [kind, prefix] of RESERVED_DEFAULT_NAME_KEYS) {
    if (!key.startsWith(`${prefix} `)) continue;
    const match = /^0*([1-9]\d{0,8})$/.exec(key.slice(prefix.length + 1));
    if (match !== null) return `${kind}-${Number(match[1])}`;
  }
  return null;
}

export function parseProfileAlias(
  raw: unknown,
): { readonly ok: true; readonly alias: string } | { readonly ok: false; readonly message: string } {
  if (typeof raw !== "string") {
    return { ok: false, message: "档案别名必须为文本。" };
  }
  if (DISALLOWED_ALIAS_CHARS.test(raw)) {
    return { ok: false, message: "档案别名不能包含换行或不可见控制字符。" };
  }
  const trimmed = raw.trim();
  if (trimmed.length === 0) {
    return { ok: false, message: "档案别名不能为空白。" };
  }
  if (trimmed.length > MAX_PROFILE_ALIAS_LENGTH * 2 || Array.from(trimmed).length > MAX_PROFILE_ALIAS_LENGTH) {
    return { ok: false, message: `档案别名不能超过 ${MAX_PROFILE_ALIAS_LENGTH} 个字符。` };
  }
  return { ok: true, alias: trimmed };
}

export interface AliasPeer {
  readonly id: string;
  readonly defaultDisplayName: string;
  readonly alias: string | null;
}

export function checkProfileAliasConflict(
  targetId: string,
  alias: string,
  peers: ReadonlyArray<AliasPeer>,
): { readonly ok: true } | { readonly ok: false; readonly message: string } {
  const key = normalizeAliasKey(alias);
  const reservedOwner = matchReservedDefaultDisplayNameId(alias);
  if (reservedOwner !== null && reservedOwner !== targetId) {
    return { ok: false, message: "别名不能冒充其他模型档案的默认名称。" };
  }
  for (const peer of peers) {
    if (peer.id === targetId) continue;
    if (normalizeAliasKey(peer.defaultDisplayName) === key) {
      return { ok: false, message: "别名不能与其他模型档案的默认名称重复。" };
    }
    if (peer.alias !== null && normalizeAliasKey(peer.alias) === key) {
      return { ok: false, message: "已有其他模型档案使用相同别名，请换一个名称。" };
    }
  }
  return { ok: true };
}

export type ProfileDraft = Omit<BoundProfile, "id">;

export interface ProfileCreateInput extends ProfileDraft {
  readonly alias?: string | null;
}

export interface ProfileRenameInput {
  readonly id: string;
  readonly alias: string | null;
  readonly expectedRevision: number;
}

export interface ProfileSetEnabledInput {
  readonly id: string;
  readonly enabled: boolean;
  readonly expectedRevision: number;
}

/** 独立模型档案窗专用记录：非敏感，不含端点、模型 ID、密钥、路径或系统错误。 */
export interface ProfileWindowRecord {
  readonly id: string;
  readonly kind: ModelProfileKind;
  readonly displayName: string;
  readonly defaultDisplayName: string;
  readonly alias: string | null;
  readonly state: ModelProfileState;
  readonly configured: boolean;
  readonly stateVersion: number;
}

export interface ProfileWindowSnapshot {
  readonly revision: number;
  readonly metaCorrupt: boolean;
  readonly metaError?: string;
  readonly profiles: ReadonlyArray<ProfileWindowRecord>;
}

/** 供 Main 构建 DesktopShellState 的非解密快照。 */
export interface ProfileShellSnapshot {
  readonly profiles: ReadonlyArray<ModelProfileStatus>;
  readonly profilesRevision: number;
  readonly profilesCorrupt: boolean;
  readonly profileStates: Readonly<Record<string, ModelProfileRuntimeState>>;
}

export interface ProfileResolveOutcome {
  readonly profile: BoundProfile | null;
  readonly statusChanged: boolean;
  readonly reason?: ProfileResolveDenialReason;
  readonly stateVersion?: number;
  readonly revision: number;
  readonly change?: ProfileStateChangedMessage;
}

export type ProfileMutationErrorCode =
  | "invalid_input"
  | "alias_conflict"
  | "not_found"
  | "revision_conflict"
  | "meta_corrupt"
  | "encryption_unavailable"
  | "io_error";

export type ProfileSaveResult =
  | {
      readonly ok: true;
      readonly id: string;
      readonly displayName: string;
      readonly snapshot: ProfileWindowSnapshot;
    }
  | {
      readonly ok: false;
      readonly code?: ProfileMutationErrorCode;
      readonly message: string;
      readonly snapshot?: ProfileWindowSnapshot;
    };

export type ProfileMutationResult =
  | {
      readonly ok: true;
      readonly profile: ProfileWindowRecord;
      readonly snapshot: ProfileWindowSnapshot;
    }
  | {
      readonly ok: false;
      readonly code: ProfileMutationErrorCode;
      readonly message: string;
      readonly snapshot: ProfileWindowSnapshot;
    };

export const PROFILE_LIST_CHANNEL = "zhibi:profile-list";
export const PROFILE_SAVE_CHANNEL = "zhibi:profile-save";
export const PROFILE_RENAME_CHANNEL = "zhibi:profile-rename";
export const PROFILE_SET_ENABLED_CHANNEL = "zhibi:profile-set-enabled";

function isPlainObject(raw: unknown): raw is Record<string, unknown> {
  return raw !== null && typeof raw === "object" && !Array.isArray(raw);
}

function isValidRevision(raw: unknown): raw is number {
  return typeof raw === "number" && Number.isSafeInteger(raw) && raw >= 0;
}

export function parseProfileDraft(raw: unknown): { ok: true; draft: ProfileDraft } | { ok: false; message: string } {
  if (!isPlainObject(raw)) {
    return { ok: false, message: "档案表单无效。" };
  }
  const { kind, baseUrl, model, apiKey, contextWindow, maxOutputTokens, reasoningEffort } = raw;
  if (kind !== "openai" && kind !== "anthropic" && kind !== "compatible") {
    return { ok: false, message: "请选择模型服务。" };
  }
  let endpoint: string;
  if (kind === "compatible") {
    const url = typeof baseUrl === "string" ? parseCompatibleBaseUrl(baseUrl.trim()) : null;
    if (url === null) return { ok: false, message: "请输入公网 HTTPS API 基础地址，地址不能含账号、查询参数或片段。" };
    endpoint = url.href.replace(/\/$/, "");
  } else {
    endpoint = OFFICIAL_PROFILE_URLS[kind];
    if (baseUrl !== endpoint) return { ok: false, message: "商业服务只能使用官方端点。" };
  }
  if (typeof model !== "string" || !/^[!-~]{1,256}$/.test(model.trim())) {
    return { ok: false, message: "请输入模型 ID，不含空格。" };
  }
  if (typeof apiKey !== "string" || !/^[!-~]{1,4096}$/.test(apiKey.trim())) {
    return { ok: false, message: "请输入有效的 API 密钥，不含空格。" };
  }
  if (typeof contextWindow !== "number" || typeof maxOutputTokens !== "number" ||
      !Number.isSafeInteger(contextWindow) || !Number.isSafeInteger(maxOutputTokens) ||
      maxOutputTokens < 1 || maxOutputTokens >= contextWindow) {
    return { ok: false, message: "令牌上限须为整数，且上下文上限须大于输出上限。" };
  }
  const modelId = model.trim();
  if (reasoningEffort !== undefined && (reasoningEffort !== "max" || kind !== "openai" || modelId !== OPENAI_MAX_MODEL)) {
    return { ok: false, message: "请在 OpenAI GPT 6.2 Sol 档案上选择 MAX。" };
  }
  return { ok: true, draft: { kind, baseUrl: endpoint, model: modelId, apiKey: apiKey.trim(), contextWindow, maxOutputTokens,
    ...(reasoningEffort === undefined ? {} : { reasoningEffort }) } };
}

export function parseProfileCreateInput(
  raw: unknown,
): { readonly ok: true; readonly draft: ProfileDraft; readonly alias: string | null } | { readonly ok: false; readonly message: string } {
  if (!isPlainObject(raw)) {
    return { ok: false, message: "档案表单无效。" };
  }
  let alias: string | null = null;
  if (raw.alias !== undefined && raw.alias !== null && raw.alias !== "") {
    const parsedAlias = parseProfileAlias(raw.alias);
    if (!parsedAlias.ok) return parsedAlias;
    alias = parsedAlias.alias;
  }
  const parsedDraft = parseProfileDraft(raw);
  if (!parsedDraft.ok) return parsedDraft;
  return { ok: true, draft: parsedDraft.draft, alias };
}

export function parseProfileRenameInput(
  raw: unknown,
): { readonly ok: true; readonly input: ProfileRenameInput } | { readonly ok: false; readonly message: string } {
  if (!isPlainObject(raw)) {
    return { ok: false, message: "改名请求无效。" };
  }
  const parsedId = parseProfileId(raw.id);
  if (parsedId === null) {
    return { ok: false, message: "模型档案标识无效。" };
  }
  if (!isValidRevision(raw.expectedRevision)) {
    return { ok: false, message: "档案版本参数无效，请刷新列表后重试。" };
  }
  if (raw.alias === null) {
    return { ok: true, input: { id: parsedId.id, alias: null, expectedRevision: raw.expectedRevision } };
  }
  const parsedAlias = parseProfileAlias(raw.alias);
  if (!parsedAlias.ok) return parsedAlias;
  return { ok: true, input: { id: parsedId.id, alias: parsedAlias.alias, expectedRevision: raw.expectedRevision } };
}

export function parseProfileSetEnabledInput(
  raw: unknown,
): { readonly ok: true; readonly input: ProfileSetEnabledInput } | { readonly ok: false; readonly message: string } {
  if (!isPlainObject(raw)) {
    return { ok: false, message: "状态变更请求无效。" };
  }
  const parsedId = parseProfileId(raw.id);
  if (parsedId === null) {
    return { ok: false, message: "模型档案标识无效。" };
  }
  if (typeof raw.enabled !== "boolean") {
    return { ok: false, message: "启停状态参数无效。" };
  }
  if (!isValidRevision(raw.expectedRevision)) {
    return { ok: false, message: "档案版本参数无效，请刷新列表后重试。" };
  }
  return { ok: true, input: { id: parsedId.id, enabled: raw.enabled, expectedRevision: raw.expectedRevision } };
}
