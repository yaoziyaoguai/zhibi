import { createHash, randomUUID } from "node:crypto";
import type {
  BoundProfile,
  ModelProfileKind,
  ModelProfileState,
  ProfileChangeKind,
  ProfileResolveDenialReason,
  ProfileStateChangedMessage,
  ResolveProfileRequest,
  ResolveProfileResponse,
} from "../shared/shell-contract.js";

const DEFAULT_RESOLVE_TIMEOUT_MS = 8_000;

const PROFILE_KINDS: ReadonlySet<string> = new Set<ModelProfileKind>(["openai", "anthropic", "compatible"]);
const PROFILE_STATES: ReadonlySet<string> = new Set<ModelProfileState>(["active", "disabled", "unavailable", "corrupt"]);
const DENIAL_REASONS: ReadonlySet<string> = new Set<ProfileResolveDenialReason>([
  "disabled",
  "corrupt",
  "unavailable",
  "not_found",
  "session_inactive",
  "version_mismatch",
]);
const CHANGE_KINDS: ReadonlySet<string> = new Set<ProfileChangeKind>([
  "added",
  "renamed",
  "disabled",
  "restored",
  "unavailable",
  "recovered",
  "corrupt",
]);

export type ProfileGuardDenialReason =
  | ProfileResolveDenialReason
  | "timeout"
  | "invalid_response"
  | "invalidated"
  | "mount_closed";

export type ProfileResolutionResult =
  | {
      readonly ok: true;
      readonly profile: BoundProfile;
      readonly stateVersion?: number;
      readonly revision?: number;
    }
  | {
      readonly ok: false;
      readonly profile: null;
      readonly reason: ProfileGuardDenialReason;
      readonly stateVersion?: number;
      readonly revision?: number;
    };

export interface KnownProfileState {
  readonly state: ModelProfileState;
  readonly stateVersion: number;
  readonly revision: number;
}

export interface ProfileDenialSnapshot {
  readonly reason: ProfileGuardDenialReason;
  readonly stateVersion?: number;
  readonly revision?: number;
}

export interface ProfileGuardOptions {
  readonly postRequest: (request: ResolveProfileRequest) => void;
  readonly timeoutMs?: number;
  readonly createReqId?: () => string;
}

export interface ResolveProfileOptions {
  readonly expectedStateVersion?: number;
}

type BoundProfileIdentity = Pick<BoundProfile, "id" | "kind" | "baseUrl" | "model" | "reasoningEffort">;

interface PendingResolution {
  readonly reqId: string;
  readonly profileId: string;
  readonly mountId: string;
  readonly expectedStateVersion?: number;
  readonly timer: ReturnType<typeof setTimeout>;
  readonly settle: (result: ProfileResolutionResult) => void;
}

interface PinnedRunRecord {
  readonly runId: string;
  readonly mountId: string;
  readonly profileId: string;
  readonly bindingFingerprint: string;
  stateVersion?: number;
  invalidatedReason: ProfileGuardDenialReason | null;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function isNonNegativeSafeInteger(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

function denialReasonFromState(state: Exclude<ModelProfileState, "active">): ProfileResolveDenialReason {
  switch (state) {
    case "disabled":
      return "disabled";
    case "corrupt":
      return "corrupt";
    case "unavailable":
      return "unavailable";
  }
}

/** 在 utility IPC 边界校验解析回包中的 BoundProfile，严禁跨 ID 静默转投。 */
export function isValidBoundProfile(value: unknown, expectedProfileId: string): value is BoundProfile {
  if (!isPlainObject(value) || expectedProfileId.length === 0) return false;
  if (value.id !== expectedProfileId) return false;
  if (typeof value.kind !== "string" || !PROFILE_KINDS.has(value.kind)) return false;
  if (typeof value.baseUrl !== "string" || value.baseUrl.trim().length === 0) return false;
  if (typeof value.model !== "string" || value.model.trim().length === 0) return false;
  if (typeof value.apiKey !== "string" || value.apiKey.length === 0) return false;
  if (typeof value.contextWindow !== "number" || !Number.isSafeInteger(value.contextWindow)) return false;
  if (typeof value.maxOutputTokens !== "number" || !Number.isSafeInteger(value.maxOutputTokens)) return false;
  if (value.maxOutputTokens < 1 || value.maxOutputTokens >= value.contextWindow) return false;
  if (value.reasoningEffort !== undefined && (value.reasoningEffort !== "max" || value.kind !== "openai")) {
    return false;
  }
  return true;
}

/** 生成不含密钥的档案绑定指纹，用于在多回合期间核对端点、模型和档案身份未漂移。 */
export function profileBindingFingerprint(profile: BoundProfileIdentity): string {
  return createHash("sha256")
    .update(JSON.stringify([profile.id, profile.kind, profile.baseUrl, profile.model, profile.reasoningEffort ?? null]))
    .digest("hex");
}

/** 核对续轮解析结果与首轮档案是否严格绑定到同一 ID、服务商、端点与模型。 */
export function matchesBoundProfileIdentity(initial: BoundProfileIdentity, next: BoundProfileIdentity): boolean {
  return (
    next.id === initial.id &&
    next.kind === initial.kind &&
    next.baseUrl === initial.baseUrl &&
    next.model === initial.model &&
    next.reasoningEffort === initial.reasoningEffort
  );
}

/** 在 utility IPC 边界解析并收敛 Main 发回的 profile_resolved 消息。 */
export function parseResolveProfileResponse(raw: unknown): ResolveProfileResponse | null {
  if (!isPlainObject(raw) || raw.type !== "profile_resolved") return null;
  if (typeof raw.reqId !== "string" || raw.reqId.length === 0) return null;
  if (raw.profile !== null && !isPlainObject(raw.profile)) return null;
  if (raw.reason !== undefined && (typeof raw.reason !== "string" || !DENIAL_REASONS.has(raw.reason))) {
    return null;
  }
  if (raw.stateVersion !== undefined && !isNonNegativeSafeInteger(raw.stateVersion)) return null;
  if (raw.revision !== undefined && !isNonNegativeSafeInteger(raw.revision)) return null;
  return {
    type: "profile_resolved",
    reqId: raw.reqId,
    profile: raw.profile as BoundProfile | null,
    ...(raw.reason !== undefined ? { reason: raw.reason as ProfileResolveDenialReason } : {}),
    ...(raw.stateVersion !== undefined ? { stateVersion: raw.stateVersion } : {}),
    ...(raw.revision !== undefined ? { revision: raw.revision } : {}),
  };
}

/** 在 utility IPC 边界解析并收敛 Main 推送的 profile_state_changed 通知。 */
export function parseProfileStateChangedMessage(raw: unknown): ProfileStateChangedMessage | null {
  if (!isPlainObject(raw) || raw.type !== "profile_state_changed") return null;
  if (!isNonNegativeSafeInteger(raw.revision)) return null;
  if (raw.profileId !== null && (typeof raw.profileId !== "string" || raw.profileId.length === 0)) return null;
  if (typeof raw.state !== "string" || !PROFILE_STATES.has(raw.state)) return null;
  if (!isNonNegativeSafeInteger(raw.stateVersion)) return null;
  if (typeof raw.change !== "string" || !CHANGE_KINDS.has(raw.change)) return null;
  return {
    type: "profile_state_changed",
    revision: raw.revision,
    profileId: raw.profileId,
    state: raw.state as ModelProfileState,
    stateVersion: raw.stateVersion,
    change: raw.change as ProfileChangeKind,
  };
}

/**
 * Utility 侧模型档案解析与失效护栏：
 * - 不缓存 BoundProfile 或明文凭据，每次解析均向 Main 实时核验；
 * - 严格校验回包 profile.id === requestedProfileId，绝不静默转投其他档案或隐式重试；
 * - 跟踪 Main 推送的 profile_state_changed，立即作废在途失效解析与已固定运行的后续回合。
 */
export class ProfileResolutionGuard {
  private readonly postRequest: (request: ResolveProfileRequest) => void;
  private readonly timeoutMs: number;
  private readonly createReqId: () => string;

  private readonly pending = new Map<string, PendingResolution>();
  private readonly knownStates = new Map<string, KnownProfileState>();
  private readonly lastDenials = new Map<string, ProfileDenialSnapshot>();
  private readonly pinnedRuns = new Map<string, PinnedRunRecord>();
  private readonly listeners = new Set<(message: ProfileStateChangedMessage) => void>();

  private activeMountId: string | null | undefined = undefined;
  private latestRevision = 0;
  private corrupt = false;
  private corruptRevision = -1;
  private disposed = false;

  constructor(options: ProfileGuardOptions) {
    this.postRequest = options.postRequest;
    this.timeoutMs = options.timeoutMs ?? DEFAULT_RESOLVE_TIMEOUT_MS;
    this.createReqId = options.createReqId ?? randomUUID;
  }

  /** 与 StudioSession 构造函数兼容的解析入口；失败返回 null，不回退、不重试。 */
  resolve(profileId: string, mountId: string, options?: ResolveProfileOptions): Promise<BoundProfile | null> {
    return this.resolveDetailed(profileId, mountId, options).then((result) => (result.ok ? result.profile : null));
  }

  /** 发起单次实时解析，返回带明确拒绝原因的结果，供准备期零解密前置校验与多回合核验使用。 */
  resolveDetailed(
    profileId: string,
    mountId: string,
    options?: ResolveProfileOptions,
  ): Promise<ProfileResolutionResult> {
    if (this.disposed || this.activeMountId === null) {
      return Promise.resolve(this.recordDenial(profileId, "mount_closed"));
    }
    if (typeof profileId !== "string" || profileId.length === 0) {
      return Promise.resolve({ ok: false, profile: null, reason: "not_found" });
    }
    if (typeof mountId !== "string" || mountId.length === 0) {
      return Promise.resolve(this.recordDenial(profileId, "session_inactive"));
    }
    if (this.activeMountId !== undefined && this.activeMountId !== mountId) {
      return Promise.resolve(this.recordDenial(profileId, "session_inactive"));
    }
    const expectedStateVersion = options?.expectedStateVersion;
    if (expectedStateVersion !== undefined && !isNonNegativeSafeInteger(expectedStateVersion)) {
      return Promise.resolve(this.recordDenial(profileId, "version_mismatch"));
    }
    // 本地已知全局损坏、档案停用/损坏或状态版本不符时直接零 IPC 拒收，绝不触发 Main 解密。
    if (this.corrupt) {
      return Promise.resolve(
        this.recordDenial(profileId, "corrupt", undefined, this.corruptRevision >= 0 ? this.corruptRevision : undefined),
      );
    }
    const known = this.knownStates.get(profileId);
    if (known !== undefined) {
      if (known.state === "disabled" || known.state === "corrupt") {
        return Promise.resolve(this.recordDenial(profileId, known.state, known.stateVersion, known.revision));
      }
      if (expectedStateVersion !== undefined && known.stateVersion !== expectedStateVersion) {
        return Promise.resolve(this.recordDenial(profileId, "version_mismatch", known.stateVersion, known.revision));
      }
    }

    const reqId = this.createReqId();
    return new Promise<ProfileResolutionResult>((resolve) => {
      const timer = setTimeout(() => {
        const current = this.pending.get(reqId);
        if (current === undefined) return;
        this.pending.delete(reqId);
        resolve(this.recordDenial(profileId, "timeout"));
      }, this.timeoutMs);

      this.pending.set(reqId, {
        reqId,
        profileId,
        mountId,
        ...(expectedStateVersion !== undefined ? { expectedStateVersion } : {}),
        timer,
        settle: (result) => {
          clearTimeout(timer);
          resolve(result);
        },
      });

      try {
        this.postRequest({
          type: "resolve_profile",
          reqId,
          profileId,
          mountId,
          ...(expectedStateVersion !== undefined ? { expectedStateVersion } : {}),
        });
      } catch {
        const current = this.pending.get(reqId);
        if (current !== undefined) {
          this.pending.delete(reqId);
          current.settle(this.recordDenial(profileId, "session_inactive"));
        }
      }
    });
  }

  /** 处理 Main 发回的 profile_resolved 消息；返回是否命中当前在途请求。 */
  handleResolved(raw: unknown): boolean {
    if (!isPlainObject(raw) || raw.type !== "profile_resolved" || typeof raw.reqId !== "string" || raw.reqId.length === 0) {
      return false;
    }
    const waiting = this.pending.get(raw.reqId);
    if (waiting === undefined) return false;
    this.pending.delete(raw.reqId);

    const parsed = parseResolveProfileResponse(raw);
    if (parsed === null) {
      waiting.settle(this.recordDenial(waiting.profileId, "invalid_response"));
      return true;
    }

    if (parsed.revision !== undefined && parsed.revision > this.latestRevision) {
      this.latestRevision = parsed.revision;
    }

    if (this.activeMountId !== undefined && this.activeMountId !== waiting.mountId) {
      waiting.settle(this.recordDenial(waiting.profileId, "mount_closed", parsed.stateVersion, parsed.revision));
      return true;
    }

    if (parsed.profile === null) {
      const reason: ProfileGuardDenialReason = parsed.reason ?? "unavailable";
      this.noteDenialState(waiting.profileId, reason, parsed.stateVersion, parsed.revision);
      waiting.settle(this.recordDenial(waiting.profileId, reason, parsed.stateVersion, parsed.revision));
      return true;
    }

    // 元数据已标损坏且回包不是更新的恢复修订号时，禁止放行过期积极回包。
    if (this.corrupt && (parsed.revision === undefined || parsed.revision <= this.corruptRevision)) {
      waiting.settle(this.recordDenial(waiting.profileId, "corrupt", parsed.stateVersion, parsed.revision));
      return true;
    }

    // 若已收到针对该档案的停用/损坏/不可用状态通知，拒绝不新于该状态的积极回包。
    const known = this.knownStates.get(waiting.profileId);
    if (known !== undefined && known.state !== "active") {
      const unversioned = parsed.revision === undefined && parsed.stateVersion === undefined;
      const staleRevision = parsed.revision !== undefined && parsed.revision <= known.revision;
      const staleVersion = parsed.stateVersion !== undefined && parsed.stateVersion <= known.stateVersion;
      if (unversioned || staleRevision || staleVersion) {
        const reason = denialReasonFromState(known.state);
        waiting.settle(this.recordDenial(waiting.profileId, reason, known.stateVersion, known.revision));
        return true;
      }
    }

    if (!isValidBoundProfile(parsed.profile, waiting.profileId)) {
      waiting.settle(this.recordDenial(waiting.profileId, "invalid_response", parsed.stateVersion, parsed.revision));
      return true;
    }

    if (
      waiting.expectedStateVersion !== undefined &&
      parsed.stateVersion !== undefined &&
      parsed.stateVersion !== waiting.expectedStateVersion
    ) {
      waiting.settle(this.recordDenial(waiting.profileId, "version_mismatch", parsed.stateVersion, parsed.revision));
      return true;
    }

    if (this.corrupt && parsed.revision !== undefined && parsed.revision > this.corruptRevision) {
      this.corrupt = false;
    }
    if (parsed.stateVersion !== undefined || parsed.revision !== undefined) {
      this.updateKnownState(
        waiting.profileId,
        "active",
        parsed.stateVersion ?? known?.stateVersion ?? 0,
        parsed.revision ?? this.latestRevision,
      );
    }
    this.lastDenials.delete(waiting.profileId);
    waiting.settle({
      ok: true,
      profile: parsed.profile,
      ...(parsed.stateVersion !== undefined ? { stateVersion: parsed.stateVersion } : {}),
      ...(parsed.revision !== undefined ? { revision: parsed.revision } : {}),
    });
    return true;
  }

  /** 处理 Main 推送的 profile_state_changed 通知，立即作废失效解析与在途运行后续回合。 */
  handleStateChanged(raw: unknown): ProfileStateChangedMessage | null {
    const parsed = parseProfileStateChangedMessage(raw);
    if (parsed === null) return null;

    if (parsed.revision < this.latestRevision) {
      return null;
    }
    this.latestRevision = parsed.revision;

    if (parsed.profileId === null) {
      if (parsed.state === "corrupt") {
        this.corrupt = true;
        this.corruptRevision = Math.max(this.corruptRevision, parsed.revision);
        this.rejectPendingMatching(() => true, "corrupt", parsed.stateVersion, parsed.revision);
        this.invalidatePinnedRuns(() => true, "corrupt");
      } else if (parsed.state === "active" && parsed.revision > this.corruptRevision) {
        this.corrupt = false;
      }
    } else {
      this.updateKnownState(parsed.profileId, parsed.state, parsed.stateVersion, parsed.revision);
      if (parsed.state === "active" && this.corrupt && parsed.revision > this.corruptRevision) {
        this.corrupt = false;
      }

      if (parsed.state !== "active") {
        const reason = denialReasonFromState(parsed.state);
        this.rejectPendingMatching(
          (entry) => entry.profileId === parsed.profileId,
          reason,
          parsed.stateVersion,
          parsed.revision,
        );
        this.invalidatePinnedRuns((run) => run.profileId === parsed.profileId, reason);
      } else if (parsed.change === "restored") {
        // 停用后又快速恢复：在途解析和停用前启动的运行均不得沿旧确认续跑。
        this.rejectPendingMatching(
          (entry) => entry.profileId === parsed.profileId,
          "invalidated",
          parsed.stateVersion,
          parsed.revision,
        );
        this.invalidatePinnedRuns((run) => run.profileId === parsed.profileId, "invalidated");
      } else if (parsed.change === "renamed") {
        // 准备期按预览版本锁定的在途解析遇改名立刻作废；已受理运行在途纯改名不中断，同步其版本号。
        this.rejectPendingMatching(
          (entry) =>
            entry.profileId === parsed.profileId &&
            entry.expectedStateVersion !== undefined &&
            entry.expectedStateVersion !== parsed.stateVersion,
          "version_mismatch",
          parsed.stateVersion,
          parsed.revision,
        );
        for (const run of this.pinnedRuns.values()) {
          if (
            run.profileId === parsed.profileId &&
            run.invalidatedReason === null &&
            run.stateVersion !== undefined &&
            parsed.stateVersion > run.stateVersion
          ) {
            run.stateVersion = parsed.stateVersion;
          }
        }
      }
    }

    for (const listener of this.listeners) {
      listener(parsed);
    }
    return parsed;
  }

  /** 登记已启动运行的非敏感档案绑定信息，用于拦截多回合运行期间停用或损坏后的后续回合。 */
  pinRun(
    runId: string,
    mountId: string,
    profile: BoundProfileIdentity,
    stateVersion?: number,
  ): void {
    this.pinnedRuns.set(runId, {
      runId,
      mountId,
      profileId: profile.id,
      bindingFingerprint: profileBindingFingerprint(profile),
      ...(stateVersion !== undefined ? { stateVersion } : {}),
      invalidatedReason: null,
    });
  }

  /** 查询已登记运行是否已在途失效（含停用后再恢复）。 */
  isRunInvalidated(runId: string): ProfileGuardDenialReason | null {
    return this.pinnedRuns.get(runId)?.invalidatedReason ?? null;
  }

  /** 在多回合运行的后续回合（工具续轮或讨论转起草）前实时复核档案可用性与绑定一致性。 */
  async verifyRunContinuation(runId: string, mountId: string): Promise<ProfileResolutionResult> {
    const pinned = this.pinnedRuns.get(runId);
    if (pinned === undefined || pinned.mountId !== mountId) {
      return { ok: false, profile: null, reason: "session_inactive" };
    }
    if (pinned.invalidatedReason !== null) {
      return { ok: false, profile: null, reason: pinned.invalidatedReason };
    }
    const result = await this.resolveDetailed(pinned.profileId, mountId);
    // 异步解析期间可能收到停用/损坏/恢复通知，须再次复核。
    if (pinned.invalidatedReason !== null) {
      return { ok: false, profile: null, reason: pinned.invalidatedReason };
    }
    if (!result.ok) {
      pinned.invalidatedReason = result.reason;
      return result;
    }
    if (profileBindingFingerprint(result.profile) !== pinned.bindingFingerprint) {
      pinned.invalidatedReason = "invalid_response";
      return this.recordDenial(pinned.profileId, "invalid_response", result.stateVersion, result.revision);
    }
    if (
      pinned.stateVersion !== undefined &&
      result.stateVersion !== undefined &&
      result.stateVersion !== pinned.stateVersion
    ) {
      pinned.invalidatedReason = "invalidated";
      return this.recordDenial(pinned.profileId, "invalidated", result.stateVersion, result.revision);
    }
    return result;
  }

  /** 运行结束或取消时释放登记。 */
  releaseRun(runId: string): void {
    this.pinnedRuns.delete(runId);
  }

  /** 切换当前挂载的书会话，立即拒绝所有旧挂载上的在途解析并清理其运行登记。 */
  setActiveMount(mountId: string | null): void {
    this.activeMountId = mountId;
    this.rejectPendingMatching((entry) => mountId === null || entry.mountId !== mountId, "mount_closed");
    for (const [runId, run] of this.pinnedRuns) {
      if (mountId === null || run.mountId !== mountId) {
        this.pinnedRuns.delete(runId);
      }
    }
  }

  /** 按指定 mountId 清理已关闭的工作区端口，不影响随后新挂载的书会话。 */
  clearMount(mountId: string): void {
    this.rejectPendingMatching((entry) => entry.mountId === mountId, "mount_closed");
    for (const [runId, run] of this.pinnedRuns) {
      if (run.mountId === mountId) {
        this.pinnedRuns.delete(runId);
      }
    }
    if (this.activeMountId === mountId) {
      this.activeMountId = null;
    }
  }

  /** 进程退出时终止全部在途解析并清除定时器。 */
  dispose(): void {
    this.disposed = true;
    this.activeMountId = null;
    this.rejectPendingMatching(() => true, "mount_closed");
    this.pinnedRuns.clear();
    this.listeners.clear();
  }

  onStateChanged(listener: (message: ProfileStateChangedMessage) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  getRevision(): number {
    return this.latestRevision;
  }

  isCorrupt(): boolean {
    return this.corrupt;
  }

  getKnownState(profileId: string): KnownProfileState | undefined {
    return this.knownStates.get(profileId);
  }

  getLastDenial(profileId: string): ProfileDenialSnapshot | undefined {
    return this.lastDenials.get(profileId);
  }

  pendingCount(): number {
    return this.pending.size;
  }

  private recordDenial(
    profileId: string,
    reason: ProfileGuardDenialReason,
    stateVersion?: number,
    revision?: number,
  ): Extract<ProfileResolutionResult, { ok: false }> {
    const snapshot: ProfileDenialSnapshot = {
      reason,
      ...(stateVersion !== undefined ? { stateVersion } : {}),
      ...(revision !== undefined ? { revision } : {}),
    };
    if (profileId.length > 0) {
      this.lastDenials.set(profileId, snapshot);
    }
    return {
      ok: false,
      profile: null,
      reason,
      ...(stateVersion !== undefined ? { stateVersion } : {}),
      ...(revision !== undefined ? { revision } : {}),
    };
  }

  private noteDenialState(
    profileId: string,
    reason: ProfileGuardDenialReason,
    stateVersion?: number,
    revision?: number,
  ): void {
    if (reason === "disabled" || reason === "unavailable" || reason === "corrupt") {
      if (reason === "corrupt") {
        this.corrupt = true;
        this.corruptRevision = Math.max(this.corruptRevision, revision ?? this.latestRevision);
      }
      if (stateVersion !== undefined || revision !== undefined) {
        const previous = this.knownStates.get(profileId);
        this.updateKnownState(
          profileId,
          reason,
          stateVersion ?? previous?.stateVersion ?? 0,
          revision ?? this.latestRevision,
        );
      }
      this.invalidatePinnedRuns((run) => run.profileId === profileId, reason);
    }
  }

  private updateKnownState(
    profileId: string,
    state: ModelProfileState,
    stateVersion: number,
    revision: number,
  ): void {
    const previous = this.knownStates.get(profileId);
    if (
      previous !== undefined &&
      (revision < previous.revision || (revision === previous.revision && stateVersion < previous.stateVersion))
    ) {
      return;
    }
    this.knownStates.set(profileId, { state, stateVersion, revision });
  }

  private rejectPendingMatching(
    predicate: (entry: PendingResolution) => boolean,
    reason: ProfileGuardDenialReason,
    stateVersion?: number,
    revision?: number,
  ): void {
    for (const [reqId, entry] of this.pending) {
      if (!predicate(entry)) continue;
      this.pending.delete(reqId);
      entry.settle(this.recordDenial(entry.profileId, reason, stateVersion, revision));
    }
  }

  private invalidatePinnedRuns(
    predicate: (run: PinnedRunRecord) => boolean,
    reason: ProfileGuardDenialReason,
  ): void {
    for (const run of this.pinnedRuns.values()) {
      if (run.invalidatedReason === null && predicate(run)) {
        run.invalidatedReason = reason;
      }
    }
  }
}
