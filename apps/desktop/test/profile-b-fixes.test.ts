import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mountV1Book, type BookFindResult, type BookIndex, type MessagePortEndpoint } from "@zhibi/book";
import type { CloudEvent, CloudUsage } from "@zhibi/cloud";
import { ProfileStore } from "../src/main/profile-store.js";
import type {
  BoundProfile,
  DesktopShellState,
  ProfileStateChangedMessage,
  ResolveProfileRequest,
  ResolveProfileResponse,
} from "../src/shared/shell-contract.js";
import type {
  DirectionOption,
  StudioMessage,
  StudioRunEvent,
  StudioTaskInput,
  StudioTopic,
} from "../src/shared/studio-contract.js";
import { ProfileResolutionGuard } from "../src/utility/profile-guard.js";
import { serveBookAndStudio } from "../src/utility/studio-port.js";
import { StudioSession } from "../src/utility/studio-session.js";

function seedBook(bookDir: string, chapters: ReadonlyArray<{ id: string; order: number; title: string; body: string }>): void {
  fs.mkdirSync(path.join(bookDir, "manuscript/v_river"), { recursive: true });
  fs.mkdirSync(path.join(bookDir, "codex"), { recursive: true });
  fs.writeFileSync(
    path.join(bookDir, "outline.yaml"),
    [
      "format: zhibi-book",
      "formatVersion: 1",
      "id: book_bfix",
      'title: "测试书"',
      "volumes:",
      "  - {id: v_river, title: 江岸}",
      "foreshadows: []",
      "",
    ].join("\n"),
    { flag: "wx" },
  );
  for (const ch of chapters) {
    fs.writeFileSync(
      path.join(bookDir, "manuscript/v_river", `${ch.id}.md`),
      `---\nid: ${ch.id}\norder: ${ch.order}\ntitle: ${JSON.stringify(ch.title)}\n---\n${ch.body}\n`,
      { flag: "wx" },
    );
  }
}

const EMPTY_FIND_RESULT: BookFindResult = {
  progress: { state: "ready", indexed: 1, total: 1 },
  hits: [],
  notice: null,
};

function sampleUsage(inputTokens = 10, outputTokens = 10): CloudUsage {
  return {
    inputTokens,
    outputTokens,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    totalTokens: inputTokens + outputTokens,
  };
}

type StreamHandler = (
  request: unknown,
  profile: BoundProfile,
  signal: AbortSignal,
) => AsyncGenerator<CloudEvent>;

const mockStreamCalls: Array<{ profile: BoundProfile; request: unknown }> = [];
let activeStreamHandler: StreamHandler | null = null;

vi.mock("@zhibi/cloud", () => ({
  async *stream(request: unknown, profile: BoundProfile, signal: AbortSignal): AsyncGenerator<CloudEvent> {
    mockStreamCalls.push({ profile, request });
    if (activeStreamHandler === null) {
      throw new Error("测试未配置 mock stream handler");
    }
    yield* activeStreamHandler(request, profile, signal);
  },
}));

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const desktopSrcDir = path.resolve(__dirname, "../src");
const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

beforeEach(() => {
  mockStreamCalls.length = 0;
  activeStreamHandler = null;
});

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

const SECRET_A = "sk-fictional-bfix-alpha-NEVER-LEAK-1111";
const SECRET_B = "sk-fictional-bfix-beta-NEVER-LEAK-2222";
const RAW_OS_SECRET_ERR = "KEYCHAIN_RAW_INTERNAL_PATH_DO_NOT_LEAK";

const PROFILE_INPUT_A = {
  kind: "compatible" as const,
  baseUrl: "https://bfix-alpha.example.test/v1",
  model: "bfix-model-alpha",
  apiKey: SECRET_A,
  contextWindow: 64000,
  maxOutputTokens: 8192,
  alias: "主力一档",
};

const PROFILE_INPUT_B = {
  kind: "compatible" as const,
  baseUrl: "https://bfix-beta.example.test/v1",
  model: "bfix-model-beta",
  apiKey: SECRET_B,
  contextWindow: 64000,
  maxOutputTokens: 8192,
  alias: "备用二档",
};

function createSpiedStorage() {
  const state = {
    available: true,
    throwOnDecrypt: null as Error | null,
  };
  const prefix = Buffer.from("FAKE_BFIX_ENC:");
  const encryptString = vi.fn((plain: string) =>
    Buffer.concat([prefix, Buffer.from(Buffer.from(plain, "utf8").toString("base64"), "utf8")]),
  );
  const decryptString = vi.fn((cipher: Buffer) => {
    if (state.throwOnDecrypt !== null) throw state.throwOnDecrypt;
    return Buffer.from(cipher.subarray(prefix.length).toString("utf8"), "base64").toString("utf8");
  });
  return {
    state,
    storage: {
      encryptString,
      decryptString,
      isEncryptionAvailable: vi.fn(() => state.available),
      getSelectedStorageBackend: vi.fn((): "gnome_libsecret" => "gnome_libsecret"),
    },
  };
}

function buildSimulatedVersionMismatchChange(
  profileId: string,
  state: "active" | "unavailable",
  stateVersion: number,
  revision: number,
  expectedStateVersion: number | undefined,
): ProfileStateChangedMessage {
  if (state === "unavailable") {
    return {
      type: "profile_state_changed",
      revision,
      profileId,
      state: "unavailable",
      stateVersion,
      change: "unavailable",
    };
  }
  const change =
    expectedStateVersion !== undefined && stateVersion > expectedStateVersion + 1
      ? "restored"
      : "renamed";
  return {
    type: "profile_state_changed",
    revision,
    profileId,
    state: "active",
    stateVersion,
    change,
  };
}

function buildSimulatedShellState(
  snapshot: ReturnType<ProfileStore["shellSnapshot"]>,
  mountId: string,
  bookDir: string,
): DesktopShellState {
  return {
    recentBooks: [],
    session: {
      kind: "mounted",
      mountId,
      bookDir,
      realBookRoot: bookDir,
      title: "测试书",
      bookId: "book_bfix",
    },
    profiles: snapshot.profiles,
    profilesRevision: snapshot.profilesRevision,
    profilesCorrupt: snapshot.profilesCorrupt,
    profileStates: snapshot.profileStates,
  };
}

/** 精确镜像 main/index.ts 的非解密前置校验、写作窗与 utility 状态同步逻辑。 */
function simulateMainResolveProfile(
  store: ProfileStore,
  req: ResolveProfileRequest,
  mountId: string,
  bookDir: string,
): {
  response: ResolveProfileResponse;
  change?: ProfileStateChangedMessage;
  pushedShellState?: DesktopShellState;
} {
  const snap = store.shellSnapshot();
  const runtimeState = Object.hasOwn(snap.profileStates, req.profileId)
    ? snap.profileStates[req.profileId]
    : undefined;
  if (snap.profilesCorrupt) {
    return {
      response: {
        type: "profile_resolved",
        reqId: req.reqId,
        profile: null,
        reason: "corrupt",
        revision: snap.profilesRevision,
      },
      pushedShellState: buildSimulatedShellState(snap, mountId, bookDir),
      change: {
        type: "profile_state_changed",
        revision: snap.profilesRevision,
        profileId: null,
        state: "corrupt",
        stateVersion: runtimeState?.stateVersion ?? snap.profilesRevision,
        change: "corrupt",
      },
    };
  }
  if (runtimeState === undefined) {
    return {
      response: {
        type: "profile_resolved",
        reqId: req.reqId,
        profile: null,
        reason: "not_found",
        revision: snap.profilesRevision,
      },
      pushedShellState: buildSimulatedShellState(snap, mountId, bookDir),
      change: {
        type: "profile_state_changed",
        revision: snap.profilesRevision,
        profileId: req.profileId,
        state: "unavailable",
        stateVersion: 0,
        change: "unavailable",
      },
    };
  }
  if (runtimeState.state === "disabled" || runtimeState.state === "corrupt") {
    return {
      response: {
        type: "profile_resolved",
        reqId: req.reqId,
        profile: null,
        reason: runtimeState.state,
        stateVersion: runtimeState.stateVersion,
        revision: snap.profilesRevision,
      },
      pushedShellState: buildSimulatedShellState(snap, mountId, bookDir),
      change:
        runtimeState.state === "disabled"
          ? {
              type: "profile_state_changed",
              revision: snap.profilesRevision,
              profileId: req.profileId,
              state: "disabled",
              stateVersion: runtimeState.stateVersion,
              change: "disabled",
            }
          : {
              type: "profile_state_changed",
              revision: snap.profilesRevision,
              profileId: null,
              state: "corrupt",
              stateVersion: runtimeState.stateVersion,
              change: "corrupt",
            },
    };
  }
  const hasExpectedVersion = req.expectedStateVersion !== undefined;
  const expectedStateVersion =
    hasExpectedVersion &&
    typeof req.expectedStateVersion === "number" &&
    Number.isSafeInteger(req.expectedStateVersion) &&
    req.expectedStateVersion >= 0
      ? req.expectedStateVersion
      : undefined;
  if (hasExpectedVersion && (expectedStateVersion === undefined || runtimeState.stateVersion !== expectedStateVersion)) {
    return {
      response: {
        type: "profile_resolved",
        reqId: req.reqId,
        profile: null,
        reason: "version_mismatch",
        stateVersion: runtimeState.stateVersion,
        revision: snap.profilesRevision,
      },
      pushedShellState: buildSimulatedShellState(snap, mountId, bookDir),
      change: buildSimulatedVersionMismatchChange(
        req.profileId,
        runtimeState.state,
        runtimeState.stateVersion,
        snap.profilesRevision,
        expectedStateVersion,
      ),
    };
  }
  const resolved = store.resolve(req.profileId);
  const versionMismatch =
    hasExpectedVersion &&
    resolved.profile !== null &&
    resolved.stateVersion !== expectedStateVersion;
  const profile =
    !versionMismatch && resolved.profile !== null && resolved.profile.id === req.profileId
      ? resolved.profile
      : null;
  const reason = versionMismatch
    ? ("version_mismatch" as const)
    : profile === null
      ? (resolved.reason ?? "unavailable")
      : undefined;
  let change = resolved.change;
  let pushedShellState: DesktopShellState | undefined;
  if (
    resolved.statusChanged ||
    versionMismatch ||
    (profile === null &&
      (reason === "corrupt" || reason === "disabled" || reason === "not_found" || reason === "version_mismatch"))
  ) {
    if (change === undefined) {
      if (versionMismatch || reason === "version_mismatch") {
        change = buildSimulatedVersionMismatchChange(
          req.profileId,
          "active",
          resolved.stateVersion ?? runtimeState.stateVersion,
          resolved.revision,
          expectedStateVersion,
        );
      } else if (reason === "corrupt") {
        change = {
          type: "profile_state_changed",
          revision: resolved.revision,
          profileId: null,
          state: "corrupt",
          stateVersion: resolved.stateVersion ?? resolved.revision,
          change: "corrupt",
        };
      } else if (reason === "disabled") {
        change = {
          type: "profile_state_changed",
          revision: resolved.revision,
          profileId: req.profileId,
          state: "disabled",
          stateVersion: resolved.stateVersion ?? runtimeState.stateVersion,
          change: "disabled",
        };
      } else if (reason === "not_found") {
        change = {
          type: "profile_state_changed",
          revision: resolved.revision,
          profileId: req.profileId,
          state: "unavailable",
          stateVersion: resolved.stateVersion ?? 0,
          change: "unavailable",
        };
      }
    }
    pushedShellState = buildSimulatedShellState(store.shellSnapshot(), mountId, bookDir);
  }
  return {
    response: {
      type: "profile_resolved",
      reqId: req.reqId,
      profile,
      ...(reason !== undefined ? { reason } : {}),
      ...(resolved.stateVersion !== undefined ? { stateVersion: resolved.stateVersion } : {}),
      revision: resolved.revision,
    },
    ...(change !== undefined ? { change } : {}),
    ...(pushedShellState !== undefined ? { pushedShellState } : {}),
  };
}

function setupStudioHarness() {
  const root = makeTempDir("zhibi-bfix-");
  const bookDir = path.join(root, "book");
  const userData = path.join(root, "userData");
  const studioRoot = path.join(root, "studio");
  seedBook(bookDir, [{ id: "ch_1", title: "潮池", order: 1, body: "潮水漫过石阶，桂花糕摆在案边。" }]);

  const repo = mountV1Book(bookDir);
  const { storage, state: storageState } = createSpiedStorage();
  const store = new ProfileStore(userData, storage, "darwin");
  expect(store.add(PROFILE_INPUT_A).ok).toBe(true);
  expect(store.add(PROFILE_INPUT_B).ok).toBe(true);
  storage.decryptString.mockClear();

  const wireRequests: ResolveProfileRequest[] = [];
  const wireResponses: ResolveProfileResponse[] = [];
  const pushedWindowStates: DesktopShellState[] = [];
  const pushedUtilityChanges: ProfileStateChangedMessage[] = [];
  const guard = new ProfileResolutionGuard({
    timeoutMs: 2_000,
    postRequest(req) {
      wireRequests.push(req);
      const { response, change, pushedShellState } = simulateMainResolveProfile(store, req, repo.mountId, bookDir);
      wireResponses.push(response);
      if (pushedShellState !== undefined) {
        pushedWindowStates.push(pushedShellState);
      }
      if (change !== undefined) {
        pushedUtilityChanges.push(change);
      }
      queueMicrotask(() => {
        guard.handleResolved(response);
        if (change !== undefined) guard.handleStateChanged(change);
      });
    },
  });
  guard.setActiveMount(repo.mountId);

  const indexFind = vi.fn<BookIndex["find"]>(async () => EMPTY_FIND_RESULT);
  const index: BookIndex = {
    find: indexFind,
    close() {},
    refresh() {},
  };

  const events: StudioRunEvent[] = [];
  const resolveProfile = (id: string, mountId: string) => guard.resolve(id, mountId);
  const session = new StudioSession(repo, index, "book_bfix", studioRoot, resolveProfile, (ev) => events.push(ev), guard);
  const created = session.editTopic({ kind: "create", title: "测试主题" });

  const doc = repo.read({ id: "ch_1" });
  if (doc.kind !== "chapter" || doc.checkoutToken === null) {
    throw new Error("测试书缺少有效章节");
  }
  const appendTarget = {
    kind: "append" as const,
    volumeId: doc.volumeId,
    volumeTitle: doc.volumeTitle,
    title: "第二章",
    previous: {
      fileHashHex: doc.fileHashHex,
      chapterId: doc.id,
      title: doc.title,
      checkoutToken: doc.checkoutToken,
    },
  };

  async function waitTerminal(runId: string) {
    await vi.waitFor(() => {
      const done = events.find((e) => e.runId === runId && e.event === "terminal");
      expect(done).toBeDefined();
    });
    return events.find((e) => e.runId === runId && e.event === "terminal")!;
  }

  return {
    root,
    userData,
    bookDir,
    repo,
    store,
    storage,
    storageState,
    guard,
    indexFind,
    session,
    topic: created,
    appendTarget,
    events,
    wireRequests,
    wireResponses,
    pushedWindowStates,
    pushedUtilityChanges,
    waitTerminal,
  };
}

function assertProfileDenialMessage(message: string | null | undefined) {
  expect(typeof message).toBe("string");
  expect(message).toContain("档案");
  expect(message).toMatch(/停用|损坏|异常|变化|不可|停止|未发送|中止|失效|漂移|未找到|重选/);
  expect(message).not.toContain(SECRET_A);
  expect(message).not.toContain(SECRET_B);
  expect(message).not.toContain(RAW_OS_SECRET_ERR);
}

describe("B1: studio-port applyMaintenance 互斥锁防空 reqId 与同步异常死锁", () => {
  it("空 reqId 的 applyMaintenance 帧不会把 applying 锁死，后续维护和 studio_req(run) 均不被阻断", async () => {
    const h = setupStudioHarness();
    const sent: unknown[] = [];
    let onMsg: ((msg: unknown) => void) | null = null;
    const endpoint: MessagePortEndpoint = {
      postMessage(msg) {
        sent.push(msg);
      },
      onMessage(handler) {
        onMsg = handler;
        return () => {
          onMsg = null;
        };
      },
      onClose() {
        return () => {};
      },
      start() {},
    };

    const binding = serveBookAndStudio(endpoint, h.session, {});
    try {
      // 1. 发送空 reqId 的 applyMaintenance 帧（旧实现会设 applying = "" 并永久死锁）
      onMsg!({
        type: "workspace_req",
        reqId: "",
        method: "applyMaintenance",
        params: {},
      });

      // 2. 紧接着发送正常 reqId 的 applyMaintenance：绝不能被“请先等待当前创作或维护完成”锁死
      sent.length = 0;
      onMsg!({
        type: "workspace_req",
        reqId: "maint-after-empty",
        method: "applyMaintenance",
        params: {},
      });
      expect(sent.length).toBeGreaterThan(0);
      const maintReply = sent[0] as { type: string; reqId: string; message?: string };
      expect(maintReply.reqId).toBe("maint-after-empty");
      expect(maintReply.message ?? "").not.toContain("等待当前创作或维护完成");

      // 3. 模拟 receiveBook / repo.applyMaintenance 同步抛错：finally 必须释放 applying 锁
      const origApply = h.repo.applyMaintenance.bind(h.repo);
      const applySpy = vi.spyOn(h.repo, "applyMaintenance").mockImplementationOnce(() => {
        throw new Error("simulated sync throw during applyMaintenance");
      });
      sent.length = 0;
      onMsg!({
        type: "workspace_req",
        reqId: "maint-sync-throw",
        method: "applyMaintenance",
        params: { operation: { kind: "noop" } },
      });
      applySpy.mockImplementation(origApply);

      // 4. 随后发送 studio_req(run)：绝不能被“卷章或伏笔正在变更”误拦死锁
      const sv = h.store.shellSnapshot().profileStates["compatible-1"]!.stateVersion;
      const preview = await h.session.preview(h.topic.id, {
        expectedRevision: h.topic.revision,
        intent: "discuss",
        instruction: "聊一下潮池气氛。",
        target: null,
        profileId: "compatible-1",
        profileVersion: sv,
        decisions: [],
      });
      activeStreamHandler = async function* () {
        yield { type: "delta", text: JSON.stringify({ reply: "潮池很安静。", options: [] }) };
        yield { type: "round", reason: "stop", calls: [], usage: sampleUsage(5, 5) };
      };
      sent.length = 0;
      onMsg!({
        type: "studio_req",
        reqId: "run-after-maint",
        mountId: h.repo.mountId,
        method: "run",
        params: {
          topicId: h.topic.id,
          task: {
            expectedRevision: h.topic.revision,
            intent: "discuss",
            instruction: "聊一下潮池气氛。",
            target: null,
            profileId: "compatible-1",
            profileVersion: sv,
            decisions: [],
            reviewedMaterials: preview.materials.filter((m) => m.removable).map((m) => m.key),
          },
        },
      });
      let startedRunId = "";
      await vi.waitFor(() => {
        const okFrame = sent.find(
          (f) => typeof f === "object" && f !== null && (f as Record<string, unknown>).reqId === "run-after-maint",
        ) as { type: string; message?: string; result?: { runId?: string } } | undefined;
        expect(okFrame).toBeDefined();
        expect(okFrame!.type).toBe("studio_ok");
        expect(okFrame!.message ?? "").not.toContain("卷章或伏笔正在变更");
        startedRunId = okFrame!.result?.runId ?? "";
      });
      if (startedRunId) {
        await h.waitTerminal(startedRunId);
      }
    } finally {
      binding.close();
    }
  });
});

describe("B2: 首轮开流前真实复核、纯改名不误杀、停用与停用再快速恢复安全中止", () => {
  it("已受理运行在首轮 ground() 期间纯改名不被误杀并正常完成", async () => {
    const h = setupStudioHarness();
    const sv = h.store.shellSnapshot().profileStates["compatible-1"]!.stateVersion;
    const rev = h.store.shellSnapshot().profilesRevision;
    const task: StudioTaskInput = {
      expectedRevision: h.topic.revision,
      intent: "discuss",
      instruction: "聊一聊潮池光线。",
      target: null,
      profileId: "compatible-1",
      profileVersion: sv,
      decisions: [],
    };
    const preview = await h.session.preview(h.topic.id, task);
    const fullTask: StudioTaskInput = {
      ...task,
      reviewedMaterials: preview.materials.filter((m) => m.removable).map((m) => m.key),
    };

    const prepared = await h.session.prepareRun(h.topic.id, fullTask);
    // 在首轮 ground() 执行期间模拟作者纯改名（并推送 renamed 通知）
    let renamedOnce = false;
    const origList = h.repo.list.bind(h.repo);
    vi.spyOn(h.repo, "list").mockImplementation(() => {
      if (!renamedOnce) {
        renamedOnce = true;
        const renamed = h.store.rename({
          id: "compatible-1",
          alias: "首轮纯改名",
          expectedRevision: rev,
        });
        expect(renamed.ok).toBe(true);
        if (renamed.ok) {
          h.guard.handleStateChanged({
            type: "profile_state_changed",
            revision: renamed.snapshot.revision,
            profileId: "compatible-1",
            state: "active",
            stateVersion: renamed.profile.stateVersion,
            change: "renamed",
          });
        }
      }
      return origList();
    });

    activeStreamHandler = async function* () {
      yield { type: "delta", text: JSON.stringify({ reply: "潮池泛起微光。", options: [] }) };
      yield { type: "round", reason: "stop", calls: [], usage: sampleUsage(10, 10) };
    };

    prepared.start();
    const terminal = await h.waitTerminal(prepared.runId);
    expect(terminal).toMatchObject({ event: "terminal", state: "completed", message: null });
    expect(mockStreamCalls).toHaveLength(1);
    expect(mockStreamCalls[0]!.profile.id).toBe("compatible-1");
  });

  it("首轮 ground() 期间外部直接修改磁盘停用或损坏元数据（无推送通知），开流前真实复核必须拦截且 0 次模型请求", async () => {
    for (const mode of ["external_disable", "external_corrupt"] as const) {
      const h = setupStudioHarness();
      const sv = h.store.shellSnapshot().profileStates["compatible-1"]!.stateVersion;
      const task: StudioTaskInput = {
        expectedRevision: h.topic.revision,
        intent: "discuss",
        instruction: "继续讨论人物。",
        target: null,
        profileId: "compatible-1",
        profileVersion: sv,
        decisions: [],
      };
      const preview = await h.session.preview(h.topic.id, task);
      const fullTask: StudioTaskInput = {
        ...task,
        reviewedMaterials: preview.materials.filter((m) => m.removable).map((m) => m.key),
      };

      const prepared = await h.session.prepareRun(h.topic.id, fullTask);
      // 模拟外部进程绕过推送直接改写磁盘（不调 guard.handleStateChanged!）
      let mutated = false;
      const origList = h.repo.list.bind(h.repo);
      vi.spyOn(h.repo, "list").mockImplementation(() => {
        if (!mutated) {
          mutated = true;
          const metaPath = path.join(h.userData, "model-profiles-v1", "profiles-meta.v1.json");
          if (mode === "external_disable") {
            const externalStore = new ProfileStore(h.userData, h.storage, "darwin");
            const extRev = externalStore.listForWindow().revision;
            expect(externalStore.setEnabled({ id: "compatible-1", enabled: false, expectedRevision: extRev }).ok).toBe(true);
          } else {
            fs.writeFileSync(metaPath, "{external-corrupt", "utf8");
          }
        }
        return origList();
      });

      activeStreamHandler = async function* () {
        yield { type: "delta", text: JSON.stringify({ reply: "不应发出", options: [] }) };
        yield { type: "round", reason: "stop", calls: [], usage: null };
      };

      prepared.start();
      const terminal = await h.waitTerminal(prepared.runId);
      expect(terminal.event === "terminal" && terminal.state).toBe("failed");
      expect(mockStreamCalls).toHaveLength(0); // 零模型请求！
      if (terminal.event === "terminal") {
        assertProfileDenialMessage(terminal.message);
      }
      mockStreamCalls.length = 0;
    }
  });

  it("多回合续轮期间停用或停用再快速恢复：安全中止、不转投其他档案、无隐式重试且提示含档案不可投递", async () => {
    for (const quickRestore of [false, true]) {
      const h = setupStudioHarness();
      const sv = h.store.shellSnapshot().profileStates["compatible-1"]!.stateVersion;
      const task: StudioTaskInput = {
        expectedRevision: h.topic.revision,
        intent: "discuss",
        instruction: "查一查桂花糕在文中的位置。",
        target: null,
        profileId: "compatible-1",
        profileVersion: sv,
        decisions: [],
      };
      const preview = await h.session.preview(h.topic.id, task);
      const fullTask: StudioTaskInput = {
        ...task,
        reviewedMaterials: preview.materials.filter((m) => m.removable).map((m) => m.key),
      };

      const prepared = await h.session.prepareRun(h.topic.id, fullTask);
      // 工具查据执行时触发停用（及可选快速恢复），拦截第二轮开流
      h.indexFind.mockImplementationOnce(async () => {
        const r1 = h.store.listForWindow().revision;
        const disabled = h.store.setEnabled({ id: "compatible-1", enabled: false, expectedRevision: r1 });
        expect(disabled.ok).toBe(true);
        if (disabled.ok) {
          h.guard.handleStateChanged({
            type: "profile_state_changed",
            revision: disabled.snapshot.revision,
            profileId: "compatible-1",
            state: "disabled",
            stateVersion: disabled.profile.stateVersion,
            change: "disabled",
          });
          if (quickRestore) {
            const restored = h.store.setEnabled({
              id: "compatible-1",
              enabled: true,
              expectedRevision: disabled.snapshot.revision,
            });
            expect(restored.ok).toBe(true);
            if (restored.ok) {
              h.guard.handleStateChanged({
                type: "profile_state_changed",
                revision: restored.snapshot.revision,
                profileId: "compatible-1",
                state: "active",
                stateVersion: restored.profile.stateVersion,
                change: "restored",
              });
            }
          }
        }
        return EMPTY_FIND_RESULT;
      });

      activeStreamHandler = async function* () {
        yield {
          type: "round",
          reason: "toolUse",
          calls: [{ id: "tc-1", query: "桂花糕" }],
          usage: sampleUsage(10, 5),
        };
      };

      prepared.start();
      const terminal = await h.waitTerminal(prepared.runId);
      expect(terminal.event === "terminal" && terminal.state).toBe("failed");
      expect(mockStreamCalls).toHaveLength(1); // 仅首轮，绝无第 2 轮或转投 compatible-2！
      expect(mockStreamCalls[0]!.profile.id).toBe("compatible-1");
      if (terminal.event === "terminal") {
        assertProfileDenialMessage(terminal.message);
      }
      mockStreamCalls.length = 0;
    }
  });
});

describe("B3: 预览后版本不符/停用/恢复/损坏调用 prepareRun 与 resolve_profile 零 safeStorage 解密", () => {
  it("改名、停用、停用再恢复、元数据损坏 4 类失效态在冷 guard 与热 guard 下均严格 0 次 decryptString 且零明文跨进程", async () => {
    const cases = ["renamed", "disabled", "disabled_then_restored", "corrupt"] as const;
    for (const kind of cases) {
      for (const coldGuard of [true, false]) {
        const h = setupStudioHarness();
        const previewSv = h.store.shellSnapshot().profileStates["compatible-1"]!.stateVersion;
        const previewRev = h.store.shellSnapshot().profilesRevision;
        const baseTask: StudioTaskInput = {
          expectedRevision: h.topic.revision,
          intent: "discuss",
          instruction: "讨论大纲。",
          target: null,
          profileId: "compatible-1",
          profileVersion: previewSv,
          decisions: [],
        };
        const preview = await h.session.preview(h.topic.id, baseTask);
        const task: StudioTaskInput = {
          ...baseTask,
          reviewedMaterials: preview.materials.filter((m) => m.removable).map((m) => m.key),
        };

        // 预览后发生状态变化
        if (kind === "renamed") {
          const r = h.store.rename({ id: "compatible-1", alias: "预览后改名", expectedRevision: previewRev });
          expect(r.ok).toBe(true);
          if (!coldGuard && r.ok) {
            h.guard.handleStateChanged({
              type: "profile_state_changed",
              revision: r.snapshot.revision,
              profileId: "compatible-1",
              state: "active",
              stateVersion: r.profile.stateVersion,
              change: "renamed",
            });
          }
        } else if (kind === "disabled") {
          const d = h.store.setEnabled({ id: "compatible-1", enabled: false, expectedRevision: previewRev });
          expect(d.ok).toBe(true);
          if (!coldGuard && d.ok) {
            h.guard.handleStateChanged({
              type: "profile_state_changed",
              revision: d.snapshot.revision,
              profileId: "compatible-1",
              state: "disabled",
              stateVersion: d.profile.stateVersion,
              change: "disabled",
            });
          }
        } else if (kind === "disabled_then_restored") {
          const d = h.store.setEnabled({ id: "compatible-1", enabled: false, expectedRevision: previewRev });
          expect(d.ok).toBe(true);
          if (!d.ok) return;
          const r = h.store.setEnabled({ id: "compatible-1", enabled: true, expectedRevision: d.snapshot.revision });
          expect(r.ok).toBe(true);
          if (!coldGuard && r.ok) {
            h.guard.handleStateChanged({
              type: "profile_state_changed",
              revision: r.snapshot.revision,
              profileId: "compatible-1",
              state: "active",
              stateVersion: r.profile.stateVersion,
              change: "restored",
            });
          }
        } else {
          fs.writeFileSync(path.join(h.userData, "model-profiles-v1", "profiles-meta.v1.json"), "{corrupt-b3", "utf8");
          if (!coldGuard) {
            const snap = h.store.shellSnapshot();
            h.guard.handleStateChanged({
              type: "profile_state_changed",
              revision: snap.profilesRevision,
              profileId: null,
              state: "corrupt",
              stateVersion: snap.profilesRevision,
              change: "corrupt",
            });
          }
        }

        h.storage.decryptString.mockClear();
        h.wireResponses.length = 0;

        let caught: Error | null = null;
        try {
          await h.session.prepareRun(h.topic.id, task);
        } catch (err) {
          caught = err as Error;
        }
        expect(caught, `场景 ${kind} (coldGuard=${coldGuard}) 必须拒绝 prepareRun`).not.toBeNull();
        assertProfileDenialMessage(caught?.message);

        // 核心安全红线：严格 0 次 safeStorage.decryptString，且 wire 响应里零明文！
        expect(
          h.storage.decryptString,
          `场景 ${kind} (coldGuard=${coldGuard}) 不得触发 safeStorage 解密`,
        ).toHaveBeenCalledTimes(0);
        const wireDump = JSON.stringify(h.wireResponses);
        expect(wireDump).not.toContain(SECRET_A);
        expect(wireDump).not.toContain(SECRET_B);
        for (const resp of h.wireResponses) {
          expect(resp.profile).toBeNull();
        }
      }
    }
  });

  it("main/index.ts 源码核查：resolve_profile 先跑非解密 shellSnapshot 前置校验，再调 profiles.resolve；ModelProfileStatus 仍精确 4 键", () => {
    const mainSrc = fs.readFileSync(path.join(desktopSrcDir, "main/index.ts"), "utf8");
    const startIdx = mainSrc.indexOf('if (msg.type === "resolve_profile")');
    const endIdx = mainSrc.indexOf('if (msg.type === "utility_telemetry")', startIdx);
    expect(startIdx).toBeGreaterThan(-1);
    expect(endIdx).toBeGreaterThan(startIdx);
    const block = mainSrc.slice(startIdx, endIdx);

    const snapPos = block.indexOf("profiles.shellSnapshot()");
    const corruptPos = block.indexOf("snap.profilesCorrupt");
    const disabledPos = block.indexOf('"disabled"');
    const versionMismatchPos = block.indexOf('"version_mismatch"');
    const resolvePos = block.indexOf("profiles.resolve(msg.profileId)");

    expect(snapPos).toBeGreaterThan(-1);
    expect(corruptPos).toBeGreaterThan(snapPos);
    expect(disabledPos).toBeGreaterThan(snapPos);
    expect(versionMismatchPos).toBeGreaterThan(snapPos);
    expect(resolvePos).toBeGreaterThan(versionMismatchPos);
    expect(block).not.toContain("emitObservation");
    expect(block).not.toContain("apiKey");

    // ModelProfileStatus 严格保持 4 键（零回归）
    const h = setupStudioHarness();
    for (const row of h.store.list()) {
      expect(Object.keys(row).sort()).toEqual(["configured", "displayName", "id", "kind"]);
    }
  });
});

describe("B4: 首轮在途停用阻断 toolUse 查索引与 discuss+allowDraft 落盘/闪现，且各拒因提示清晰无泄露", () => {
  it("首轮流式期间档案被停用后遇 toolUse：不发 phase:tool、0 次 index.find，安全中止并提示档案不可投递", async () => {
    const h = setupStudioHarness();
    const sv = h.store.shellSnapshot().profileStates["compatible-1"]!.stateVersion;
    const rev = h.store.shellSnapshot().profilesRevision;
    const task: StudioTaskInput = {
      expectedRevision: h.topic.revision,
      intent: "discuss",
      instruction: "核对桂花糕细节。",
      target: null,
      profileId: "compatible-1",
      profileVersion: sv,
      decisions: [],
    };
    const preview = await h.session.preview(h.topic.id, task);
    const fullTask: StudioTaskInput = {
      ...task,
      reviewedMaterials: preview.materials.filter((m) => m.removable).map((m) => m.key),
    };

    const prepared = await h.session.prepareRun(h.topic.id, fullTask);
    activeStreamHandler = async function* () {
      yield { type: "delta", text: "准备核对原文" };
      // 首轮在途停用该档案
      const disabled = h.store.setEnabled({ id: "compatible-1", enabled: false, expectedRevision: rev });
      expect(disabled.ok).toBe(true);
      if (disabled.ok) {
        h.guard.handleStateChanged({
          type: "profile_state_changed",
          revision: disabled.snapshot.revision,
          profileId: "compatible-1",
          state: "disabled",
          stateVersion: disabled.profile.stateVersion,
          change: "disabled",
        });
      }
      yield {
        type: "round",
        reason: "toolUse",
        calls: [{ id: "tc-stop", query: "桂花糕" }],
        usage: sampleUsage(10, 5),
      };
    };

    prepared.start();
    const terminal = await h.waitTerminal(prepared.runId);
    expect(terminal.event === "terminal" && terminal.state).toBe("failed");
    expect(h.indexFind).toHaveBeenCalledTimes(0); // 绝不触发查索引！
    expect(h.events.some((e) => e.event === "phase" && e.phase === "tool")).toBe(false);
    expect(mockStreamCalls).toHaveLength(1);
    if (terminal.event === "terminal") {
      assertProfileDenialMessage(terminal.message);
    }
  });

  it("首轮在途停用后遇 discuss+allowDraft：不执行 addDirection 落盘、不闪现 draftOption 起草态、不发第二轮", async () => {
    const h = setupStudioHarness();
    const option: DirectionOption = {
      id: "opt-1",
      title: "潮池电机",
      consequence: "港务局停电。",
      scenes: ["堤坝电表停转。"],
    };
    const optionMsg: StudioMessage = {
      id: "msg-opt-1",
      role: "assistant",
      text: "可按方向一推进。",
      target: h.appendTarget,
      options: [option],
    };
    const seededTopic: StudioTopic = {
      ...h.topic,
      revision: h.topic.revision + 1,
      messages: [optionMsg],
    };
    h.session.store.updateTopic(seededTopic);
    const decisionsBefore = h.session.readTopic(seededTopic.id).decisions.length;

    const sv = h.store.shellSnapshot().profileStates["compatible-1"]!.stateVersion;
    const rev = h.store.shellSnapshot().profilesRevision;
    const task: StudioTaskInput = {
      expectedRevision: seededTopic.revision,
      intent: "discuss",
      allowDraft: true,
      optionMessageId: optionMsg.id,
      instruction: "按方向一写下一章。",
      target: h.appendTarget,
      profileId: "compatible-1",
      profileVersion: sv,
      decisions: [],
    };
    const preview = await h.session.preview(seededTopic.id, task);
    const fullTask: StudioTaskInput = {
      ...task,
      reviewedMaterials: preview.materials.filter((m) => m.removable).map((m) => m.key),
    };

    const prepared = await h.session.prepareRun(seededTopic.id, fullTask);
    activeStreamHandler = async function* () {
      const replyPayload = JSON.stringify({
        reply: "沿用方向一开写。",
        options: [],
        draft: { option: 1, order: "original" },
      });
      yield { type: "delta", text: replyPayload };
      // 首轮流式期间停用该档案
      const disabled = h.store.setEnabled({ id: "compatible-1", enabled: false, expectedRevision: rev });
      expect(disabled.ok).toBe(true);
      if (disabled.ok) {
        h.guard.handleStateChanged({
          type: "profile_state_changed",
          revision: disabled.snapshot.revision,
          profileId: "compatible-1",
          state: "disabled",
          stateVersion: disabled.profile.stateVersion,
          change: "disabled",
        });
      }
      yield { type: "round", reason: "stop", calls: [], usage: sampleUsage(12, 18) };
    };

    prepared.start();
    const terminal = await h.waitTerminal(prepared.runId);
    expect(terminal.event === "terminal" && terminal.state).toBe("failed");
    expect(mockStreamCalls).toHaveLength(1); // 绝不进入二次 rounds()！
    // 绝不落盘多余决定，也绝不闪现 draftOption 起草态！
    expect(h.session.readTopic(seededTopic.id).decisions.length).toBe(decisionsBefore);
    expect(h.events.some((e) => e.event === "phase" && "draftOption" in e && e.draftOption !== undefined)).toBe(false);
    if (terminal.event === "terminal") {
      assertProfileDenialMessage(terminal.message);
    }
  });

  it("凭据不可用（解密抛出含内部路径的 OS 错误）与不存在档案：报错均含“档案”且零系统错误/密钥泄露", async () => {
    const h = setupStudioHarness();
    const sv = h.store.shellSnapshot().profileStates["compatible-1"]!.stateVersion;
    h.storageState.throwOnDecrypt = new Error(`${RAW_OS_SECRET_ERR}:${SECRET_A}`);

    const taskUnavailable: StudioTaskInput = {
      expectedRevision: h.topic.revision,
      intent: "discuss",
      instruction: "测试凭据不可用。",
      target: null,
      profileId: "compatible-1",
      profileVersion: sv,
      decisions: [],
    };
    const preview = await h.session.preview(h.topic.id, taskUnavailable);
    const reviewed = preview.materials.filter((m) => m.removable).map((m) => m.key);

    await expect(h.session.prepareRun(h.topic.id, { ...taskUnavailable, reviewedMaterials: reviewed }))
      .rejects.toSatisfy((err: unknown) => {
        expect(err).toBeInstanceOf(Error);
        assertProfileDenialMessage((err as Error).message);
        return true;
      });

    await expect(
      h.session.prepareRun(h.topic.id, {
        ...taskUnavailable,
        profileId: "compatible-99",
        profileVersion: 1,
        reviewedMaterials: reviewed,
      }),
    ).rejects.toSatisfy((err: unknown) => {
      expect(err).toBeInstanceOf(Error);
      assertProfileDenialMessage((err as Error).message);
      return true;
    });
  });
});

describe("N1: 外部改盘触发 resolve_profile 零解密短路时同步推送写作窗与 utility 状态", () => {
  it("main/index.ts 源码核查：全部 4 类前置短路分支及 resolve 后置分支均调用 syncResolvedProfileState 推送壳状态与 utility 通知", () => {
    const mainSrc = fs.readFileSync(path.join(desktopSrcDir, "main/index.ts"), "utf8");

    const helperStart = mainSrc.indexOf("function syncResolvedProfileState(");
    const helperEnd = mainSrc.indexOf("function buildVersionMismatchChange(", helperStart);
    expect(helperStart).toBeGreaterThan(-1);
    expect(helperEnd).toBeGreaterThan(helperStart);
    const helperBody = mainSrc.slice(helperStart, helperEnd);
    expect(helperBody).toContain("pushSessionStateToWindow(snapshot)");
    expect(helperBody).toContain("child.postMessage(change satisfies ProfileStateChangedMessage)");

    const startIdx = mainSrc.indexOf('if (msg.type === "resolve_profile")');
    const endIdx = mainSrc.indexOf('if (msg.type === "utility_telemetry")', startIdx);
    expect(startIdx).toBeGreaterThan(-1);
    expect(endIdx).toBeGreaterThan(startIdx);
    const block = mainSrc.slice(startIdx, endIdx);

    const resolvePos = block.indexOf("const resolved = profiles.resolve(msg.profileId);");
    expect(resolvePos).toBeGreaterThan(-1);

    const preCheckBlock = block.slice(0, resolvePos);
    const postResolveBlock = block.slice(resolvePos);

    // 4 个前置零解密短路分支（corrupt / not_found / disabled|corrupt / version_mismatch）每个都必须触发 syncResolvedProfileState(..., snap)
    const corruptBranch = preCheckBlock.slice(
      preCheckBlock.indexOf("if (snap.profilesCorrupt)"),
      preCheckBlock.indexOf("if (runtimeState === undefined)"),
    );
    const notFoundBranch = preCheckBlock.slice(
      preCheckBlock.indexOf("if (runtimeState === undefined)"),
      preCheckBlock.indexOf('if (runtimeState.state === "disabled" || runtimeState.state === "corrupt")'),
    );
    const disabledBranch = preCheckBlock.slice(
      preCheckBlock.indexOf('if (runtimeState.state === "disabled" || runtimeState.state === "corrupt")'),
      preCheckBlock.indexOf("const hasExpectedVersion ="),
    );
    const mismatchBranch = preCheckBlock.slice(preCheckBlock.indexOf("const hasExpectedVersion ="));

    for (const [label, branch] of [
      ["corrupt", corruptBranch],
      ["not_found", notFoundBranch],
      ["disabled/corrupt", disabledBranch],
      ["version_mismatch", mismatchBranch],
    ] as const) {
      expect(branch, `前置短路分支 ${label} 必须同步推送壳状态与 utility 状态`).toContain(
        "syncResolvedProfileState(",
      );
      expect(branch, `前置短路分支 ${label} 必须复用非解密 snap`).toContain(",\n          snap,");
    }

    // 后置 resolve 路径也必须同步推送状态（含 N2 version_mismatch 与 statusChanged）
    expect(postResolveBlock).toContain("syncResolvedProfileState(child, change)");
    expect(postResolveBlock).toContain("resolved.statusChanged");
    expect(postResolveBlock).toContain('reason === "version_mismatch"');
    expect(block).not.toContain("emitObservation");
    expect(block).not.toContain("apiKey");
  });

  it("外部改盘（损坏/删除/停用/改名推进/停用再恢复推进）触发 0 解密拒收，并即时同步写作窗 DesktopShellState 与 utility knownStates 消除重复拒收", async () => {
    const scenarios = [
      "external_corrupt",
      "external_delete",
      "external_disable",
      "external_rename",
      "external_disable_restore",
    ] as const;

    for (const scenario of scenarios) {
      const h = setupStudioHarness();
      const initialSv = h.store.shellSnapshot().profileStates["compatible-1"]!.stateVersion;
      const baseTask: StudioTaskInput = {
        expectedRevision: h.topic.revision,
        intent: "discuss",
        instruction: "外部改盘后尝试发起讨论。",
        target: null,
        profileId: "compatible-1",
        profileVersion: initialSv,
        decisions: [],
      };
      const preview = await h.session.preview(h.topic.id, baseTask);
      const staleTask: StudioTaskInput = {
        ...baseTask,
        reviewedMaterials: preview.materials.filter((m) => m.removable).map((m) => m.key),
      };

      // 绕过档案窗，外部直接改动磁盘，不调用 guard.handleStateChanged
      let expectedFreshSv: number | undefined;
      if (scenario === "external_corrupt") {
        fs.writeFileSync(path.join(h.userData, "model-profiles-v1", "profiles-meta.v1.json"), "{n1-corrupt", "utf8");
      } else if (scenario === "external_delete") {
        fs.unlinkSync(path.join(h.userData, "model-profiles-v1", "compatible-1.enc"));
      } else if (scenario === "external_disable") {
        const externalStore = new ProfileStore(h.userData, h.storage, "darwin");
        const dis = externalStore.setEnabled({
          id: "compatible-1",
          enabled: false,
          expectedRevision: externalStore.listForWindow().revision,
        });
        expect(dis.ok).toBe(true);
        if (dis.ok) expectedFreshSv = dis.profile.stateVersion;
      } else if (scenario === "external_rename") {
        const externalStore = new ProfileStore(h.userData, h.storage, "darwin");
        const ren = externalStore.rename({
          id: "compatible-1",
          alias: "外部同步改名",
          expectedRevision: externalStore.listForWindow().revision,
        });
        expect(ren.ok).toBe(true);
        if (ren.ok) expectedFreshSv = ren.profile.stateVersion;
      } else {
        const externalStore = new ProfileStore(h.userData, h.storage, "darwin");
        const dis = externalStore.setEnabled({
          id: "compatible-1",
          enabled: false,
          expectedRevision: externalStore.listForWindow().revision,
        });
        expect(dis.ok).toBe(true);
        if (!dis.ok) return;
        const res = externalStore.setEnabled({
          id: "compatible-1",
          enabled: true,
          expectedRevision: dis.snapshot.revision,
        });
        expect(res.ok).toBe(true);
        if (res.ok) expectedFreshSv = res.profile.stateVersion;
      }

      h.storage.decryptString.mockClear();
      h.wireRequests.length = 0;
      h.wireResponses.length = 0;
      h.pushedWindowStates.length = 0;
      h.pushedUtilityChanges.length = 0;

      // 第 1 次用过期预览版本发送 -> 触发 Main 零解密短路拒收并同步双端状态
      let firstErr: Error | null = null;
      try {
        await h.session.prepareRun(h.topic.id, staleTask);
      } catch (err) {
        firstErr = err as Error;
      }
      expect(firstErr, `场景 ${scenario} 必须拒绝过期请求`).not.toBeNull();
      assertProfileDenialMessage(firstErr?.message);
      expect(h.storage.decryptString, `场景 ${scenario} 不得触发 safeStorage 解密`).toHaveBeenCalledTimes(0);
      expect(h.wireRequests).toHaveLength(1);
      expect(h.wireResponses[0]?.profile).toBeNull();

      // 写作窗立即收到非解密 DesktopShellState，零明文且 ModelProfileStatus 严守 4 键
      expect(h.pushedWindowStates.length, `场景 ${scenario} 必须向写作窗推送最新壳状态`).toBeGreaterThanOrEqual(1);
      const latestWindowState = h.pushedWindowStates.at(-1)!;
      for (const row of latestWindowState.profiles) {
        expect(Object.keys(row).sort()).toEqual(["configured", "displayName", "id", "kind"]);
      }
      const dumpedPush = JSON.stringify({ latestWindowState, changes: h.pushedUtilityChanges });
      expect(dumpedPush).not.toContain(SECRET_A);
      expect(dumpedPush).not.toContain(SECRET_B);
      expect(h.storage.decryptString).toHaveBeenCalledTimes(0);

      // Utility 立即收到 ProfileStateChangedMessage 并刷新 knownStates / corrupt
      expect(h.pushedUtilityChanges.length, `场景 ${scenario} 必须向 utility 推送状态变更`).toBeGreaterThanOrEqual(1);

      if (scenario === "external_corrupt") {
        expect(latestWindowState.profilesCorrupt).toBe(true);
        expect(latestWindowState.profiles.every((p) => p.configured === false)).toBe(true);
        expect(h.guard.isCorrupt()).toBe(true);
      } else if (scenario === "external_delete") {
        expect(latestWindowState.profiles.some((p) => p.id === "compatible-1")).toBe(false);
        expect(latestWindowState.profileStates?.["compatible-1"]).toBeUndefined();
        expect(h.guard.getKnownState("compatible-1")?.state).toBe("unavailable");
      } else if (scenario === "external_disable") {
        expect(latestWindowState.profileStates?.["compatible-1"]).toEqual({
          state: "disabled",
          stateVersion: expectedFreshSv,
        });
        expect(latestWindowState.profiles.find((p) => p.id === "compatible-1")?.configured).toBe(false);
        expect(h.guard.getKnownState("compatible-1")).toMatchObject({
          state: "disabled",
          stateVersion: expectedFreshSv,
        });
      } else if (scenario === "external_rename") {
        expect(latestWindowState.profileStates?.["compatible-1"]).toEqual({
          state: "active",
          stateVersion: expectedFreshSv,
        });
        expect(latestWindowState.profiles.find((p) => p.id === "compatible-1")).toMatchObject({
          displayName: "外部同步改名",
          configured: true,
        });
        expect(h.pushedUtilityChanges.at(-1)?.change).toBe("renamed");
        expect(h.guard.getKnownState("compatible-1")).toMatchObject({
          state: "active",
          stateVersion: expectedFreshSv,
        });
      } else {
        expect(latestWindowState.profileStates?.["compatible-1"]).toEqual({
          state: "active",
          stateVersion: expectedFreshSv,
        });
        expect(latestWindowState.profiles.find((p) => p.id === "compatible-1")?.configured).toBe(true);
        expect(h.pushedUtilityChanges.at(-1)?.change).toBe("restored");
        expect(h.guard.getKnownState("compatible-1")).toMatchObject({
          state: "active",
          stateVersion: expectedFreshSv,
        });
      }

      // 关键闭环验证：
      // 1) 若再拿旧 stateVersion 重试，utility 本地 knownStates/corrupt 直接 0 IPC 拦截，绝不再打扰 Main
      if (scenario !== "external_delete") {
        const reqCountBefore = h.wireRequests.length;
        await expect(h.session.prepareRun(h.topic.id, staleTask)).rejects.toThrow();
        expect(h.wireRequests.length).toBe(reqCountBefore);
        expect(h.storage.decryptString).toHaveBeenCalledTimes(0);
      }

      // 2) 对外部改名/停用再恢复场景，写作窗依据刚推送的新 stateVersion 重新预览发送，无需重启或开档案窗即可直接成功
      if (scenario === "external_rename" || scenario === "external_disable_restore") {
        const syncedSv = latestWindowState.profileStates!["compatible-1"]!.stateVersion;
        const freshBase: StudioTaskInput = {
          ...baseTask,
          profileVersion: syncedSv,
        };
        const freshPreview = await h.session.preview(h.topic.id, freshBase);
        const prepared = await h.session.prepareRun(h.topic.id, {
          ...freshBase,
          reviewedMaterials: freshPreview.materials.filter((m) => m.removable).map((m) => m.key),
        });
        expect(prepared.runId.length).toBeGreaterThan(0);
        h.guard.releaseRun(prepared.runId);
      }
    }
  });
});

describe("N2 + Guard: 解密期间并发改名/停用再恢复与 ProfileResolutionGuard 联动", () => {
  it("解密期间并发纯改名（change=renamed）：过期预览请求被 version_mismatch 拒绝且零旧凭据放行，已授权在途运行不被误杀且档案保持 active", async () => {
    const h = setupStudioHarness();
    const initialSv = h.store.shellSnapshot().profileStates["compatible-1"]!.stateVersion;

    // 1. 启动并固定一个已授权的在途多回合运行（在首轮 toolUse 的 index.find 处挂起）
    const runTaskBase: StudioTaskInput = {
      expectedRevision: h.topic.revision,
      intent: "discuss",
      instruction: "核查潮池桂花糕细节。",
      target: null,
      profileId: "compatible-1",
      profileVersion: initialSv,
      decisions: [],
    };
    const runPreview = await h.session.preview(h.topic.id, runTaskBase);
    const preparedRun1 = await h.session.prepareRun(h.topic.id, {
      ...runTaskBase,
      reviewedMaterials: runPreview.materials.filter((m) => m.removable).map((m) => m.key),
    });

    let releaseToolFind!: () => void;
    let enteredToolFind!: () => void;
    const toolFindEntered = new Promise<void>((resolve) => {
      enteredToolFind = resolve;
    });
    const toolFindGate = new Promise<void>((resolve) => {
      releaseToolFind = resolve;
    });
    h.indexFind.mockImplementationOnce(async () => {
      enteredToolFind();
      await toolFindGate;
      return EMPTY_FIND_RESULT;
    });

    let streamRound = 0;
    activeStreamHandler = async function* () {
      streamRound += 1;
      if (streamRound === 1) {
        yield {
          type: "round",
          reason: "toolUse",
          calls: [{ id: "tc-n2-rename", query: "桂花糕" }],
          usage: sampleUsage(10, 5),
        };
      } else {
        yield { type: "delta", text: JSON.stringify({ reply: "纯改名后在途运行顺利续跑完成。", options: [] }) };
        yield { type: "round", reason: "stop", calls: [], usage: sampleUsage(12, 12) };
      }
    };

    preparedRun1.start();
    await toolFindEntered;
    expect(h.guard.isRunInvalidated(preparedRun1.runId)).toBeNull();

    // 2. 此时另一份过期预览请求（expectedStateVersion === initialSv）进入 decryptString，
    //    在解密等待期间外部实例对 compatible-1 执行纯改名。
    h.storage.decryptString.mockClear();
    h.pushedWindowStates.length = 0;
    h.pushedUtilityChanges.length = 0;
    h.wireResponses.length = 0;

    const plainDecrypt = h.storage.decryptString.getMockImplementation()!;
    let renamedSv = -1;
    h.storage.decryptString.mockImplementationOnce((bytes) => {
      const external = new ProfileStore(h.userData, h.storage, "darwin");
      const renamed = external.rename({
        id: "compatible-1",
        alias: "解密窗口纯改名",
        expectedRevision: external.listForWindow().revision,
      });
      expect(renamed.ok).toBe(true);
      if (renamed.ok) renamedSv = renamed.profile.stateVersion;
      return plainDecrypt(bytes);
    });

    const staleAttempt = await h.guard.resolveDetailed("compatible-1", h.repo.mountId, {
      expectedStateVersion: initialSv,
    });
    expect(staleAttempt).toMatchObject({
      ok: false,
      profile: null,
      reason: "version_mismatch",
      stateVersion: renamedSv,
    });
    // 严格 1 次解密（无自动重试）、wire 响应零旧凭据/零密钥
    expect(h.storage.decryptString).toHaveBeenCalledTimes(1);
    expect(h.wireResponses[0]?.profile).toBeNull();
    expect(JSON.stringify(h.wireResponses)).not.toContain(SECRET_A);

    // 写作窗与档案仓均保持 active / configured: true（绝不误标 unavailable），utility 收到 renamed 通知
    const latestWin = h.pushedWindowStates.at(-1)!;
    expect(latestWin.profileStates?.["compatible-1"]).toEqual({ state: "active", stateVersion: renamedSv });
    expect(latestWin.profiles.find((p) => p.id === "compatible-1")).toMatchObject({
      displayName: "解密窗口纯改名",
      configured: true,
    });
    expect(h.pushedUtilityChanges.at(-1)).toMatchObject({
      profileId: "compatible-1",
      state: "active",
      stateVersion: renamedSv,
      change: "renamed",
    });

    // 3. 已授权在途运行保持纯改名语义（未被误杀），放行工具后第 2 轮顺利完成！
    expect(h.guard.isRunInvalidated(preparedRun1.runId)).toBeNull();
    releaseToolFind();
    const terminal = await h.waitTerminal(preparedRun1.runId);
    expect(terminal).toMatchObject({ event: "terminal", state: "completed", message: null });
    expect(mockStreamCalls).toHaveLength(2);
    expect(mockStreamCalls.every((c) => c.profile.id === "compatible-1")).toBe(true);
  });

  it("解密期间并发停用再恢复（change=restored）：过期请求拒收零旧凭据，已授权在途运行被安全作废（零转投/零付费重试），且档案保持 active 可重新选用", async () => {
    const h = setupStudioHarness();
    const initialSv = h.store.shellSnapshot().profileStates["compatible-1"]!.stateVersion;

    // 1. 启动并固定一个已授权的在途多回合运行（在 toolUse 查索引处挂起）
    const runTaskBase: StudioTaskInput = {
      expectedRevision: h.topic.revision,
      intent: "discuss",
      instruction: "核查潮池石阶描写。",
      target: null,
      profileId: "compatible-1",
      profileVersion: initialSv,
      decisions: [],
    };
    const runPreview = await h.session.preview(h.topic.id, runTaskBase);
    const preparedRun1 = await h.session.prepareRun(h.topic.id, {
      ...runTaskBase,
      reviewedMaterials: runPreview.materials.filter((m) => m.removable).map((m) => m.key),
    });

    let releaseToolFind!: () => void;
    let enteredToolFind!: () => void;
    const toolFindEntered = new Promise<void>((resolve) => {
      enteredToolFind = resolve;
    });
    const toolFindGate = new Promise<void>((resolve) => {
      releaseToolFind = resolve;
    });
    h.indexFind.mockImplementationOnce(async () => {
      enteredToolFind();
      await toolFindGate;
      return EMPTY_FIND_RESULT;
    });

    activeStreamHandler = async function* () {
      yield {
        type: "round",
        reason: "toolUse",
        calls: [{ id: "tc-n2-restore", query: "石阶" }],
        usage: sampleUsage(10, 5),
      };
    };

    preparedRun1.start();
    await toolFindEntered;
    expect(mockStreamCalls).toHaveLength(1);
    expect(h.guard.isRunInvalidated(preparedRun1.runId)).toBeNull();

    // 2. 在另一次解析等待 decryptString 期间，外部执行停用再恢复
    h.storage.decryptString.mockClear();
    h.pushedWindowStates.length = 0;
    h.pushedUtilityChanges.length = 0;
    h.wireResponses.length = 0;

    const plainDecrypt = h.storage.decryptString.getMockImplementation()!;
    let restoredSv = -1;
    h.storage.decryptString.mockImplementationOnce((bytes) => {
      const external = new ProfileStore(h.userData, h.storage, "darwin");
      const dis = external.setEnabled({
        id: "compatible-1",
        enabled: false,
        expectedRevision: external.listForWindow().revision,
      });
      expect(dis.ok).toBe(true);
      if (dis.ok) {
        const res = external.setEnabled({
          id: "compatible-1",
          enabled: true,
          expectedRevision: dis.snapshot.revision,
        });
        expect(res.ok).toBe(true);
        if (res.ok) restoredSv = res.profile.stateVersion;
      }
      return plainDecrypt(bytes);
    });

    const staleAttempt = await h.guard.resolveDetailed("compatible-1", h.repo.mountId, {
      expectedStateVersion: initialSv,
    });
    expect(staleAttempt).toMatchObject({
      ok: false,
      profile: null,
      reason: "version_mismatch",
      stateVersion: restoredSv,
    });
    // 严格 1 次解密（绝无自动重试）、零旧凭据放行
    expect(h.storage.decryptString).toHaveBeenCalledTimes(1);
    expect(h.wireResponses[0]?.profile).toBeNull();
    expect(JSON.stringify(h.wireResponses)).not.toContain(SECRET_A);

    // 写作窗与档案仓保持 active / configured: true（绝不误标 unavailable），utility 收到 restored 通知
    const latestWin = h.pushedWindowStates.at(-1)!;
    expect(latestWin.profileStates?.["compatible-1"]).toEqual({ state: "active", stateVersion: restoredSv });
    expect(latestWin.profiles.find((p) => p.id === "compatible-1")?.configured).toBe(true);
    expect(h.store.shellSnapshot().profileStates["compatible-1"]).toEqual({
      state: "active",
      stateVersion: restoredSv,
    });
    expect(h.pushedUtilityChanges.at(-1)).toMatchObject({
      profileId: "compatible-1",
      state: "active",
      stateVersion: restoredSv,
      change: "restored",
    });

    // 3. 已授权在途运行必须已被作废，放行工具后安全中止：零转投 compatible-2，零第 2 轮付费重试
    expect(h.guard.isRunInvalidated(preparedRun1.runId)).toBe("invalidated");
    releaseToolFind();
    const terminal = await h.waitTerminal(preparedRun1.runId);
    expect(terminal.event === "terminal" && terminal.state).toBe("failed");
    expect(mockStreamCalls).toHaveLength(1); // 绝无第 2 轮付费请求或转投！
    expect(mockStreamCalls[0]!.profile.id).toBe("compatible-1");
    if (terminal.event === "terminal") {
      assertProfileDenialMessage(terminal.message);
    }

    // 4. 档案保持健康 active，按同步后的 restoredSv 重新预览即可立即启动新运行（无需人工停用/恢复）
    const freshTopic = h.session.readTopic(h.topic.id);
    const freshTask: StudioTaskInput = {
      expectedRevision: freshTopic.revision,
      intent: "discuss",
      instruction: "恢复后以最新确认重新讨论。",
      target: null,
      profileId: "compatible-1",
      profileVersion: restoredSv,
      decisions: [],
    };
    const freshPreview = await h.session.preview(freshTopic.id, freshTask);
    const preparedRun2 = await h.session.prepareRun(freshTopic.id, {
      ...freshTask,
      reviewedMaterials: freshPreview.materials.filter((m) => m.removable).map((m) => m.key),
    });
    expect(preparedRun2.runId.length).toBeGreaterThan(0);
    h.guard.releaseRun(preparedRun2.runId);
  });
});
