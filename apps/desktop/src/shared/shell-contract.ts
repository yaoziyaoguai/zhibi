import type {
  BookSaveTargetSnapshot,
  CreateBookRejection,
  DirectoryDiagnostic,
} from "@zhibi/book/client";
import type { BoundProfile, CloudProfileKind } from "@zhibi/cloud";

export type { BoundProfile };

export interface RecentBookRecord {
  readonly bookDir: string;
  readonly title: string;
  readonly lastOpenedAt: number;
}

export type ActiveSessionStatus =
  | { readonly kind: "idle" }
  | {
      readonly kind: "mounted" | "reconnecting";
      readonly mountId: string;
      readonly bookDir: string;
      readonly realBookRoot: string;
      readonly title: string;
      readonly bookId: string;
    }
  | {
      readonly kind: "diagnostic";
      readonly bookDir: string;
      readonly diagnostic: DirectoryDiagnostic;
    };

export type ModelProfileKind = CloudProfileKind;

export type ModelProfileState = "active" | "disabled" | "unavailable" | "corrupt";

/** 写作窗可见的最小非敏感档案摘要（仅含 4 个最小字段，严禁出现端点、模型、密钥、路径或系统错误）。 */
export interface ModelProfileStatus {
  readonly id: string;
  readonly configured: boolean;
  readonly kind: ModelProfileKind;
  readonly displayName: string;
}

/** 写作窗用于区分停用/不可用/异常及预览后失效判断的非敏感状态（同源、不解密）。 */
export interface ModelProfileRuntimeState {
  readonly state: ModelProfileState;
  readonly stateVersion: number;
}

export type ProfileResolveDenialReason =
  | "disabled"
  | "corrupt"
  | "unavailable"
  | "not_found"
  | "session_inactive"
  | "version_mismatch";

export type ProfileChangeKind =
  | "added"
  | "renamed"
  | "disabled"
  | "restored"
  | "unavailable"
  | "recovered"
  | "corrupt";

/** Main 与当前 utility 的私有档案通道。 */
export interface ResolveProfileRequest {
  readonly type: "resolve_profile";
  readonly reqId: string;
  readonly profileId: string;
  readonly mountId: string;
  readonly expectedStateVersion?: number;
}

export interface ResolveProfileResponse {
  readonly type: "profile_resolved";
  readonly reqId: string;
  readonly profile: BoundProfile | null;
  readonly reason?: ProfileResolveDenialReason;
  readonly stateVersion?: number;
  readonly revision?: number;
}

/** Main -> utility 的非敏感档案状态变更通知，用于阻止失效档案继续进入后续回合。 */
export interface ProfileStateChangedMessage {
  readonly type: "profile_state_changed";
  readonly revision: number;
  /** 受影响的档案 ID；为 null 表示元数据整体损坏，全部档案均不可继续投递。 */
  readonly profileId: string | null;
  readonly state: ModelProfileState;
  readonly stateVersion: number;
  readonly change: ProfileChangeKind;
}

export interface DesktopShellState {
  readonly recentBooks: ReadonlyArray<RecentBookRecord>;
  readonly session: ActiveSessionStatus;
  readonly profiles: ReadonlyArray<ModelProfileStatus>;
  /** 档案列表与状态的单调修订号；新增、改名、停用、恢复、不可用或损坏切换均会递增。 */
  readonly profilesRevision?: number;
  /** 书外档案元数据损坏标记；为 true 时所有档案 configured 均为 false 且禁止投递。 */
  readonly profilesCorrupt?: boolean;
  /** 按档案 ID 索引的非敏感状态与版本号，供工作台区分状态并作废过期预览。 */
  readonly profileStates?: Readonly<Record<string, ModelProfileRuntimeState>>;
}

export type OpenBookRequest =
  | {
      readonly mode: "existing";
      readonly bookDir: string;
    }
  | {
      readonly mode: "new";
      readonly bookDir: string;
      readonly title?: string;
    };

export type OpenBookResponse =
  | {
      readonly ok: true;
      readonly state: DesktopShellState;
    }
  | {
      readonly ok: false;
      readonly reason: "create_rejected" | "invalid_request" | "open_failed" | "leave_cancelled";
      readonly message: string;
      readonly rejection?: CreateBookRejection;
      readonly state: DesktopShellState;
    };

export interface WorkspacePortDeliveryPayload {
  readonly mountId: string;
  readonly bookId: string;
  readonly realBookRoot: string;
  readonly isReconnect: boolean;
}

export interface LeaveRequest {
  readonly id: string;
  readonly reason: "switch-book" | "close-window" | "quit";
}

export const WORKSPACE_PORT_WINDOW_MSG_TYPE = "zhibi:workspace-port-transfer" as const;

export interface WorkspacePortWindowEnvelope {
  readonly type: typeof WORKSPACE_PORT_WINDOW_MSG_TYPE;
  readonly payload: WorkspacePortDeliveryPayload;
}

/** 工作区读写仍通过单书 MessagePort；壳桥只能打开档案窗口，不接触档案内容。 */
export interface DesktopShellBridge {
  configureProfile(): Promise<void>;
  getState(): Promise<DesktopShellState>;
  listRecent(): Promise<ReadonlyArray<RecentBookRecord>>;
  pickDirectory(): Promise<string | null>;
  openBook(request: OpenBookRequest): Promise<OpenBookResponse>;
  onSessionState(listener: (state: DesktopShellState) => void): () => void;
  onLeaveRequest(listener: (request: LeaveRequest) => Promise<boolean>, onFinished: () => void): () => void;
  exportDraft(snapshot: BookSaveTargetSnapshot): Promise<string | null>;
}
