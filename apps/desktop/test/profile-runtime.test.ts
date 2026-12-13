import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import { OFFICIAL_PROFILE_URLS } from "../src/main/profile-policy.js";
import { ProfileStore } from "../src/main/profile-store.js";
import type {
  BoundProfile,
  ProfileStateChangedMessage,
  ResolveProfileRequest,
  ResolveProfileResponse,
} from "../src/shared/shell-contract.js";
import {
  isValidBoundProfile,
  matchesBoundProfileIdentity,
  parseProfileStateChangedMessage,
  parseResolveProfileResponse,
  profileBindingFingerprint,
  ProfileResolutionGuard,
} from "../src/utility/profile-guard.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const desktopSrcDir = path.resolve(__dirname, "../src");

const tempDirs: string[] = [];

function makeUserData(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "zhibi-profile-runtime-test-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

function createFakeStorage() {
  const prefix = Buffer.from("FAKE_RT_ENC:");
  const encryptString = vi.fn((plain: string) =>
    Buffer.concat([prefix, Buffer.from(Buffer.from(plain, "utf8").toString("base64"), "utf8")]),
  );
  const decryptString = vi.fn((cipher: Buffer) =>
    Buffer.from(cipher.subarray(prefix.length).toString("utf8"), "base64").toString("utf8"),
  );
  return {
    encryptString,
    decryptString,
    isEncryptionAvailable: vi.fn(() => true),
    getSelectedStorageBackend: vi.fn(() => "gnome_libsecret" as const),
  };
}

const FICTIONAL_PROFILE_A = {
  kind: "compatible" as const,
  baseUrl: "https://rt-alpha.example.test/v1",
  model: "rt-model-alpha",
  apiKey: "sk-fictional-rt-alpha-NEVER-LEAK-1010",
  contextWindow: 64000,
  maxOutputTokens: 8192,
  alias: "主线写作",
};

const FICTIONAL_PROFILE_B = {
  kind: "compatible" as const,
  baseUrl: "https://rt-beta.example.test/v1",
  model: "rt-model-beta",
  apiKey: "sk-fictional-rt-beta-NEVER-LEAK-2020",
  contextWindow: 64000,
  maxOutputTokens: 8192,
  alias: "科幻备选",
};

function createMainUtilityBridge(store: ProfileStore, activeMountId = "mount-1") {
  const postedRequests: ResolveProfileRequest[] = [];
  let autoRespond = true;
  const queuedResponses: Array<{ request: ResolveProfileRequest; response: ResolveProfileResponse }> = [];

  const guard = new ProfileResolutionGuard({
    timeoutMs: 2_000,
    postRequest(request) {
      postedRequests.push(request);
      const outcome = store.resolve(request.profileId);
      const profile = outcome.profile !== null && outcome.profile.id === request.profileId ? outcome.profile : null;
      const reason = profile === null ? (outcome.reason ?? "unavailable") : undefined;
      const response: ResolveProfileResponse = {
        type: "profile_resolved",
        reqId: request.reqId,
        profile,
        ...(reason !== undefined ? { reason } : {}),
        ...(outcome.stateVersion !== undefined ? { stateVersion: outcome.stateVersion } : {}),
        revision: outcome.revision,
      };
      if (autoRespond) {
        queueMicrotask(() => {
          guard.handleResolved(response);
          if (outcome.statusChanged && outcome.change !== undefined) {
            guard.handleStateChanged(outcome.change);
          }
        });
      } else {
        queuedResponses.push({ request, response });
      }
    },
  });
  guard.setActiveMount(activeMountId);

  return {
    guard,
    postedRequests,
    setAutoRespond(enabled: boolean) {
      autoRespond = enabled;
    },
    flushQueuedResponses() {
      while (queuedResponses.length > 0) {
        const next = queuedResponses.shift()!;
        guard.handleResolved(next.response);
      }
    },
  };
}

describe("profile-runtime: 预览后版本作废不变量（改名 / 停用 / 恢复 / 损坏）", () => {
  it("改名、停用、恢复、不可用与损坏每次均递增 stateVersion 与 profilesRevision，确保停用再恢复仍作废旧预览", () => {
    const userData = makeUserData();
    const storage = createFakeStorage();
    const store = new ProfileStore(userData, storage, "darwin");

    expect(store.add(FICTIONAL_PROFILE_A).ok).toBe(true);
    expect(store.add(FICTIONAL_PROFILE_B).ok).toBe(true);

    // 预览时记录 compatible-1 的 stateVersion 与全局 profilesRevision
    const previewSnap = store.shellSnapshot();
    const previewSv = previewSnap.profileStates["compatible-1"]!.stateVersion;
    const previewRev = previewSnap.profilesRevision;
    expect(previewSnap.profileStates["compatible-1"]?.state).toBe("active");

    // 1. 改名使 stateVersion 与 profilesRevision 严格递增
    const renamed = store.rename({
      id: "compatible-1",
      alias: "主线修订版",
      expectedRevision: previewRev,
    });
    expect(renamed.ok).toBe(true);
    const afterRename = store.shellSnapshot();
    expect(afterRename.profilesRevision).toBeGreaterThan(previewRev);
    expect(afterRename.profileStates["compatible-1"]!.stateVersion).toBeGreaterThan(previewSv);

    // 2. 停用使 state 变为 disabled 且 stateVersion 再次递增
    const svAfterRename = afterRename.profileStates["compatible-1"]!.stateVersion;
    const disabled = store.setEnabled({
      id: "compatible-1",
      enabled: false,
      expectedRevision: afterRename.profilesRevision,
    });
    expect(disabled.ok).toBe(true);
    const afterDisable = store.shellSnapshot();
    expect(afterDisable.profileStates["compatible-1"]?.state).toBe("disabled");
    expect(afterDisable.profileStates["compatible-1"]!.stateVersion).toBeGreaterThan(svAfterRename);

    // 3. 恢复后虽然 state 回到 active 且 configured === true，但 stateVersion 必须严格大于停用前和预览时
    const svAtDisable = afterDisable.profileStates["compatible-1"]!.stateVersion;
    const restored = store.setEnabled({
      id: "compatible-1",
      enabled: true,
      expectedRevision: afterDisable.profilesRevision,
    });
    expect(restored.ok).toBe(true);
    const afterRestore = store.shellSnapshot();
    expect(afterRestore.profileStates["compatible-1"]?.state).toBe("active");
    expect(afterRestore.profileStates["compatible-1"]!.stateVersion).toBeGreaterThan(svAtDisable);
    expect(afterRestore.profileStates["compatible-1"]!.stateVersion).toBeGreaterThan(previewSv);

    // 4. 元数据损坏时 profilesCorrupt 为 true，所有档案 state 为 corrupt 且 stateVersion 递增
    const svAtRestore = afterRestore.profileStates["compatible-1"]!.stateVersion;
    fs.writeFileSync(path.join(userData, "model-profiles-v1", "profiles-meta.v1.json"), "{broken", "utf8");
    const afterCorrupt = store.shellSnapshot();
    expect(afterCorrupt.profilesCorrupt).toBe(true);
    expect(afterCorrupt.profileStates["compatible-1"]?.state).toBe("corrupt");
    expect(afterCorrupt.profileStates["compatible-2"]?.state).toBe("corrupt");
    expect(afterCorrupt.profileStates["compatible-1"]!.stateVersion).toBeGreaterThan(svAtRestore);
  });
});

describe("profile-runtime: ProfileResolutionGuard 在途安全、无转投、无隐式重试与多回合保护", () => {
  it("正常解析严格绑定原 ID/端点/模型/密钥，且绝不接受跨 ID 错配回包（无转投）", async () => {
    const userData = makeUserData();
    const storage = createFakeStorage();
    const store = new ProfileStore(userData, storage, "darwin");
    expect(store.add(FICTIONAL_PROFILE_A).ok).toBe(true);
    expect(store.add(FICTIONAL_PROFILE_B).ok).toBe(true);

    const { guard, postedRequests } = createMainUtilityBridge(store);
    const resA = await guard.resolveDetailed("compatible-1", "mount-1");
    expect(resA.ok).toBe(true);
    if (resA.ok) {
      expect(resA.profile.id).toBe("compatible-1");
      expect(resA.profile.baseUrl).toBe(FICTIONAL_PROFILE_A.baseUrl);
      expect(resA.profile.model).toBe(FICTIONAL_PROFILE_A.model);
      expect(resA.profile.apiKey).toBe(FICTIONAL_PROFILE_A.apiKey);
    }
    expect(postedRequests).toHaveLength(1);

    // 模拟异常/伪造回包：请求 compatible-1 却返回 compatible-2 的凭据 -> 必须严格拒收，绝不转投
    const forgedRequests: ResolveProfileRequest[] = [];
    const strictGuard = new ProfileResolutionGuard({
      timeoutMs: 1_000,
      postRequest(req) {
        forgedRequests.push(req);
        const swappedProfile: BoundProfile = {
          id: "compatible-2",
          kind: "compatible",
          baseUrl: FICTIONAL_PROFILE_B.baseUrl,
          model: FICTIONAL_PROFILE_B.model,
          apiKey: FICTIONAL_PROFILE_B.apiKey,
          contextWindow: 64000,
          maxOutputTokens: 8192,
        };
        queueMicrotask(() => {
          strictGuard.handleResolved({
            type: "profile_resolved",
            reqId: req.reqId,
            profile: swappedProfile,
            stateVersion: 1,
            revision: 1,
          } satisfies ResolveProfileResponse);
        });
      },
    });
    strictGuard.setActiveMount("mount-1");

    const forgedRes = await strictGuard.resolveDetailed("compatible-1", "mount-1");
    expect(forgedRes.ok).toBe(false);
    if (!forgedRes.ok) {
      expect(forgedRes.reason).toBe("invalid_response");
      expect(forgedRes.profile).toBeNull();
    }
    // 绝不隐式重试
    expect(forgedRequests).toHaveLength(1);
    expect(await strictGuard.resolve("compatible-1", "mount-1")).toBeNull();
    expect(forgedRequests).toHaveLength(2);
  });

  it("在途解析期间收到停用或损坏通知时立即作废，迟到的积极回包被丢弃且绝不转投其他档案", async () => {
    const userData = makeUserData();
    const storage = createFakeStorage();
    const store = new ProfileStore(userData, storage, "darwin");
    expect(store.add(FICTIONAL_PROFILE_A).ok).toBe(true);
    expect(store.add(FICTIONAL_PROFILE_B).ok).toBe(true);

    const bridge = createMainUtilityBridge(store);
    bridge.setAutoRespond(false);

    // 发起 compatible-1 解析，暂缓回包模拟在途
    const inFlight = bridge.guard.resolveDetailed("compatible-1", "mount-1");
    expect(bridge.guard.pendingCount()).toBe(1);

    // 在途期间作者停用 compatible-1，Main 推送 profile_state_changed
    const rev = store.listForWindow().revision;
    const disabled = store.setEnabled({ id: "compatible-1", enabled: false, expectedRevision: rev });
    expect(disabled.ok).toBe(true);
    if (!disabled.ok) return;
    bridge.guard.handleStateChanged({
      type: "profile_state_changed",
      revision: disabled.snapshot.revision,
      profileId: "compatible-1",
      state: "disabled",
      stateVersion: disabled.profile.stateVersion,
      change: "disabled",
    } satisfies ProfileStateChangedMessage);

    // 在途解析应立刻以 disabled 拒绝（未等迟到回包，也未转投 compatible-2）
    const outcome = await inFlight;
    expect(outcome.ok).toBe(false);
    if (!outcome.ok) {
      expect(outcome.reason).toBe("disabled");
      expect(outcome.profile).toBeNull();
    }
    expect(bridge.postedRequests).toHaveLength(1);

    // 即使先前生成的积极回包迟到，也不会影响状态或唤醒任何请求
    bridge.flushQueuedResponses();
    expect(bridge.guard.pendingCount()).toBe(0);

    // compatible-2 仍可正常独立解析
    bridge.setAutoRespond(true);
    const resB = await bridge.guard.resolveDetailed("compatible-2", "mount-1");
    expect(resB.ok).toBe(true);
    if (resB.ok) expect(resB.profile.id).toBe("compatible-2");
  });

  it("多回合运行：停用、停用后快速恢复、元数据损坏或端点漂移均安全中止后续回合，纯改名不中断已发运行", async () => {
    const userData = makeUserData();
    const storage = createFakeStorage();
    const store = new ProfileStore(userData, storage, "darwin");
    expect(store.add(FICTIONAL_PROFILE_A).ok).toBe(true);
    expect(store.add(FICTIONAL_PROFILE_B).ok).toBe(true);

    const bridge = createMainUtilityBridge(store);

    // 首轮启动并固定运行 run-1 到 compatible-1
    const turn1 = await bridge.guard.resolveDetailed("compatible-1", "mount-1");
    expect(turn1.ok).toBe(true);
    if (!turn1.ok) return;
    bridge.guard.pinRun("run-1", "mount-1", turn1.profile, turn1.stateVersion);

    // 绑定指纹不含明文密钥
    const fp = profileBindingFingerprint(turn1.profile);
    expect(fp).not.toContain(FICTIONAL_PROFILE_A.apiKey);
    expect(matchesBoundProfileIdentity(turn1.profile, turn1.profile)).toBe(true);

    // 正常续轮：通过
    const turn2 = await bridge.guard.verifyRunContinuation("run-1", "mount-1");
    expect(turn2.ok).toBe(true);

    // 运行期间纯改名：同步通知后，端点/模型未变，续轮继续安全放行
    const revBeforeRename = store.listForWindow().revision;
    const renamed = store.rename({ id: "compatible-1", alias: "运行中改名", expectedRevision: revBeforeRename });
    expect(renamed.ok).toBe(true);
    if (!renamed.ok) return;
    bridge.guard.handleStateChanged({
      type: "profile_state_changed",
      revision: renamed.snapshot.revision,
      profileId: "compatible-1",
      state: "active",
      stateVersion: renamed.profile.stateVersion,
      change: "renamed",
    });
    const turn3AfterRename = await bridge.guard.verifyRunContinuation("run-1", "mount-1");
    expect(turn3AfterRename.ok).toBe(true);

    // 停用 compatible-1 后，run-1 后续回合安全中止，不发额外解析也不转投 compatible-2
    const reqCountBeforeDisable = bridge.postedRequests.length;
    const disabled = store.setEnabled({
      id: "compatible-1",
      enabled: false,
      expectedRevision: renamed.snapshot.revision,
    });
    expect(disabled.ok).toBe(true);
    if (!disabled.ok) return;
    bridge.guard.handleStateChanged({
      type: "profile_state_changed",
      revision: disabled.snapshot.revision,
      profileId: "compatible-1",
      state: "disabled",
      stateVersion: disabled.profile.stateVersion,
      change: "disabled",
    });
    expect(bridge.guard.isRunInvalidated("run-1")).toBe("disabled");
    const turn4Disabled = await bridge.guard.verifyRunContinuation("run-1", "mount-1");
    expect(turn4Disabled.ok).toBe(false);
    if (!turn4Disabled.ok) expect(turn4Disabled.reason).toBe("disabled");
    expect(bridge.postedRequests.length).toBe(reqCountBeforeDisable);

    // 即使马上恢复 compatible-1，旧运行 run-1 也必须保持作废，不得复活续跑
    const restored = store.setEnabled({
      id: "compatible-1",
      enabled: true,
      expectedRevision: disabled.snapshot.revision,
    });
    expect(restored.ok).toBe(true);
    if (!restored.ok) return;
    bridge.guard.handleStateChanged({
      type: "profile_state_changed",
      revision: restored.snapshot.revision,
      profileId: "compatible-1",
      state: "active",
      stateVersion: restored.profile.stateVersion,
      change: "restored",
    });
    const turn5AfterRestore = await bridge.guard.verifyRunContinuation("run-1", "mount-1");
    expect(turn5AfterRestore.ok).toBe(false);
    bridge.guard.releaseRun("run-1");

    // 场景 B：即使“停用+恢复”期间通知丢失，仅凭 stateVersion 变化也能拦截旧运行续跑
    const run2Turn1 = await bridge.guard.resolveDetailed("compatible-1", "mount-1");
    expect(run2Turn1.ok).toBe(true);
    if (!run2Turn1.ok) return;
    bridge.guard.pinRun("run-2", "mount-1", run2Turn1.profile, run2Turn1.stateVersion);

    const d2 = store.setEnabled({ id: "compatible-1", enabled: false, expectedRevision: restored.snapshot.revision });
    expect(d2.ok).toBe(true);
    if (!d2.ok) return;
    const r2 = store.setEnabled({ id: "compatible-1", enabled: true, expectedRevision: d2.snapshot.revision });
    expect(r2.ok).toBe(true);
    // 故意不调用 handleStateChanged，直接进入续轮复核
    const run2Turn2 = await bridge.guard.verifyRunContinuation("run-2", "mount-1");
    expect(run2Turn2.ok).toBe(false);
    if (!run2Turn2.ok) expect(run2Turn2.reason).toBe("invalidated");
    bridge.guard.releaseRun("run-2");

    // 场景 C：元数据损坏（profileId: null）立即作废所有档案的在途运行
    const run3Turn1 = await bridge.guard.resolveDetailed("compatible-2", "mount-1");
    expect(run3Turn1.ok).toBe(true);
    if (!run3Turn1.ok) return;
    bridge.guard.pinRun("run-3", "mount-1", run3Turn1.profile, run3Turn1.stateVersion);

    fs.writeFileSync(path.join(userData, "model-profiles-v1", "profiles-meta.v1.json"), "{corrupt", "utf8");
    const corruptRev = store.shellSnapshot().profilesRevision;
    bridge.guard.handleStateChanged({
      type: "profile_state_changed",
      revision: corruptRev,
      profileId: null,
      state: "corrupt",
      stateVersion: corruptRev,
      change: "corrupt",
    });
    expect(bridge.guard.isCorrupt()).toBe(true);
    expect(bridge.guard.isRunInvalidated("run-3")).toBe("corrupt");
    const run3Turn2 = await bridge.guard.verifyRunContinuation("run-3", "mount-1");
    expect(run3Turn2.ok).toBe(false);
    if (!run3Turn2.ok) expect(run3Turn2.reason).toBe("corrupt");
    bridge.guard.releaseRun("run-3");
  });

  it("超时、切书/关端口与边界解析器严守无重试与零异常吞没", async () => {
    // 1. 超时无重试
    let sent = 0;
    const timeoutGuard = new ProfileResolutionGuard({
      timeoutMs: 30,
      postRequest() {
        sent += 1;
      },
    });
    timeoutGuard.setActiveMount("mount-a");
    const timedOut = await timeoutGuard.resolveDetailed("openai-1", "mount-a");
    expect(timedOut).toEqual({ ok: false, profile: null, reason: "timeout" });
    expect(sent).toBe(1);

    // 2. 切书 / clearMount / dispose 立即拒绝旧挂载的在途解析
    const mountGuard = new ProfileResolutionGuard({
      timeoutMs: 5_000,
      postRequest() {},
    });
    mountGuard.setActiveMount("mount-a");
    const wrongMount = await mountGuard.resolveDetailed("openai-1", "mount-b");
    expect(wrongMount.ok).toBe(false);
    if (!wrongMount.ok) expect(wrongMount.reason).toBe("session_inactive");

    const pendingOnA = mountGuard.resolveDetailed("openai-1", "mount-a");
    mountGuard.clearMount("mount-a");
    expect(await pendingOnA).toEqual({ ok: false, profile: null, reason: "mount_closed" });

    mountGuard.dispose();
    expect(await mountGuard.resolveDetailed("openai-1", "mount-a")).toEqual({
      ok: false,
      profile: null,
      reason: "mount_closed",
    });

    // 3. 边界解析器拒绝畸形消息与非法 BoundProfile
    expect(parseResolveProfileResponse({ type: "wrong" })).toBeNull();
    expect(parseResolveProfileResponse({ type: "profile_resolved", reqId: "", profile: null })).toBeNull();
    expect(parseResolveProfileResponse({ type: "profile_resolved", reqId: "r1", profile: null, reason: "bogus" })).toBeNull();
    expect(parseProfileStateChangedMessage({ type: "profile_state_changed", revision: -1, profileId: null, state: "corrupt", stateVersion: 1, change: "corrupt" })).toBeNull();
    expect(
      isValidBoundProfile(
        {
          id: "openai-1",
          kind: "openai",
          baseUrl: OFFICIAL_PROFILE_URLS.openai,
          model: "gpt-test",
          apiKey: "sk-fictional",
          contextWindow: 32000,
          maxOutputTokens: 4096,
        },
        "openai-1",
      ),
    ).toBe(true);
    expect(
      isValidBoundProfile(
        {
          id: "openai-2",
          kind: "openai",
          baseUrl: OFFICIAL_PROFILE_URLS.openai,
          model: "gpt-test",
          apiKey: "sk-fictional",
          contextWindow: 32000,
          maxOutputTokens: 4096,
        },
        "openai-1",
      ),
    ).toBe(false);
  });
});

describe("profile-runtime: main/index.ts 与 utility/engine-entry.ts 接线与零泄漏核查", () => {
  it("main/index.ts 使用非解密 shellSnapshot、实时校验 resolve_profile 并同步推送 profile_state_changed", () => {
    const mainSrc = fs.readFileSync(path.join(desktopSrcDir, "main/index.ts"), "utf8");
    expect(mainSrc).toContain("profiles.shellSnapshot()");
    expect(mainSrc).toContain("profilesRevision: snapshot.profilesRevision");
    expect(mainSrc).toContain("profilesCorrupt: snapshot.profilesCorrupt");
    expect(mainSrc).toContain("profileStates: snapshot.profileStates");
    expect(mainSrc).toContain("openProfileWindow(mainWindow!, profiles, handleProfileChanged)");
    expect(mainSrc).toContain("notifyUtilityProfileStateChanged");
    expect(mainSrc).toContain("resolved.profile.id === msg.profileId");
    // 确认 resolve_profile 分支未把档案凭据/详情写入观测日志
    const resolveBlockMatch = /if \(msg\.type === "resolve_profile"\) \{[\s\S]*?return;\s*\}/.exec(mainSrc);
    expect(resolveBlockMatch).not.toBeNull();
    expect(resolveBlockMatch![0]).not.toContain("emitObservation");
    expect(resolveBlockMatch![0]).not.toContain("console.log");
    expect(resolveBlockMatch![0]).not.toContain("apiKey");
  });

  it("utility/engine-entry.ts 接入 ProfileResolutionGuard、保持 StudioSession 6 参构造并完整处理生命周期", () => {
    const entrySrc = fs.readFileSync(path.join(desktopSrcDir, "utility/engine-entry.ts"), "utf8");
    expect(entrySrc).toContain("new ProfileResolutionGuard(");
    expect(entrySrc).toContain("profileGuard.handleResolved(raw)");
    expect(entrySrc).toContain("profileGuard.handleStateChanged(raw)");
    expect(entrySrc).toContain("profileGuard.setActiveMount(mountedId)");
    expect(entrySrc).toContain("profileGuard.clearMount(mountedId)");
    expect(entrySrc).toContain("profileGuard.dispose()");
    expect(entrySrc).toContain("new StudioSession(candidate.repo, mountedIndex, candidate.bookId, candidate.studioRoot, resolveProfile,");
  });
});
