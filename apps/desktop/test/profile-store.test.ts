import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { OFFICIAL_PROFILE_URLS } from "../src/main/profile-policy.js";
import { ProfileStore } from "../src/main/profile-store.js";
import type { BoundProfile } from "../src/shared/shell-contract.js";

const tempDirs: string[] = [];

function makeUserData(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "zhibi-profile-store-test-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

interface FakeStorageOptions {
  available?: boolean;
  backend?: "gnome_libsecret" | "basic_text";
  throwOnDecrypt?: Error | null;
  throwOnEncrypt?: Error | null;
}

function createFakeStorage(opts: FakeStorageOptions = {}) {
  const state: Required<FakeStorageOptions> = {
    available: opts.available ?? true,
    backend: opts.backend ?? "gnome_libsecret",
    throwOnDecrypt: opts.throwOnDecrypt ?? null,
    throwOnEncrypt: opts.throwOnEncrypt ?? null,
  };
  const prefix = Buffer.from("FAKE_ENC_V1:");
  const encryptString = vi.fn((plain: string): Buffer => {
    if (state.throwOnEncrypt !== null) throw state.throwOnEncrypt;
    return Buffer.concat([prefix, Buffer.from(Buffer.from(plain, "utf8").toString("base64"), "utf8")]);
  });
  const decryptString = vi.fn((cipher: Buffer): string => {
    if (state.throwOnDecrypt !== null) throw state.throwOnDecrypt;
    if (!cipher.subarray(0, prefix.length).equals(prefix)) {
      throw new Error("corrupt ciphertext / SECRET_INTERNAL_ERROR");
    }
    return Buffer.from(cipher.subarray(prefix.length).toString("utf8"), "base64").toString("utf8");
  });
  const isEncryptionAvailable = vi.fn(() => state.available);
  const getSelectedStorageBackend = vi.fn(() => state.backend);
  return {
    state,
    storage: {
      isEncryptionAvailable,
      getSelectedStorageBackend,
      encryptString,
      decryptString,
    },
  };
}

function profileDir(userData: string): string {
  return path.join(userData, "model-profiles-v1");
}

function findMetaFile(userData: string): string {
  const dir = profileDir(userData);
  const files = fs.readdirSync(dir).filter((name) => !name.endsWith(".enc") && !name.endsWith(".tmp"));
  expect(files.sort()).toEqual([".profiles-meta.managed", "profiles-meta.v1.json"]);
  expect(fs.statSync(path.join(dir, ".profiles-meta.managed")).size).toBe(0);
  return path.join(dir, "profiles-meta.v1.json");
}

function listStrayTempFiles(userData: string): string[] {
  const dir = profileDir(userData);
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir).filter((name) => name.endsWith(".tmp") || name.includes(".tmp"));
}

const FICTIONAL_COMPAT_A = {
  kind: "compatible" as const,
  baseUrl: "https://alpha-gateway.example.test/v1",
  model: "zhibi-fiction-alpha-1",
  apiKey: "sk-fictional-alpha-secret-DO-NOT-LEAK-1111",
  contextWindow: 64000,
  maxOutputTokens: 8192,
  alias: "星港主线",
};

const FICTIONAL_COMPAT_B = {
  kind: "compatible" as const,
  baseUrl: "https://beta-gateway.example.test/v1",
  model: "zhibi-fiction-beta-2",
  apiKey: "sk-fictional-beta-secret-DO-NOT-LEAK-2222",
  contextWindow: 128000,
  maxOutputTokens: 16384,
  alias: "科幻推演",
};

const FICTIONAL_OPENAI_A = {
  kind: "openai" as const,
  baseUrl: OFFICIAL_PROFILE_URLS.openai,
  model: "gpt-fiction-a",
  apiKey: "sk-fictional-openai-a-DO-NOT-LEAK-3333",
  contextWindow: 32000,
  maxOutputTokens: 4096,
  alias: "润色一号",
};

describe("ProfileStore: 两份同类虚构档案完整生命周期与原 ID 绑定", () => {
  it("创建、改名、冷重启、停用、恢复全程不改 .enc 密文字节，且每次解析精准绑定原端点、模型与模拟密钥", () => {
    const userData = makeUserData();
    const { storage } = createFakeStorage();
    const store = new ProfileStore(userData, storage, "darwin");

    // 1. 创建两份同类（compatible）虚构档案
    const addA = store.add(FICTIONAL_COMPAT_A);
    expect(addA.ok).toBe(true);
    if (!addA.ok) return;
    expect(addA.id).toBe("compatible-1");
    expect(addA.displayName).toBe("星港主线");

    const addB = store.add(FICTIONAL_COMPAT_B);
    expect(addB.ok).toBe(true);
    if (!addB.ok) return;
    expect(addB.id).toBe("compatible-2");
    expect(addB.displayName).toBe("科幻推演");

    // 记录创建后的原始 .enc 密文字节，之后任意改名/停用/恢复都必须逐字节不变
    const encPathA = path.join(profileDir(userData), "compatible-1.enc");
    const encPathB = path.join(profileDir(userData), "compatible-2.enc");
    const rawEncA = fs.readFileSync(encPathA);
    const rawEncB = fs.readFileSync(encPathB);

    // 验证写作窗 list() 严格保持 4 个最小键（M1.1 / M1.5 兼容契约）
    const list1 = store.list();
    expect(list1).toEqual([
      { id: "compatible-1", kind: "compatible", displayName: "星港主线", configured: true },
      { id: "compatible-2", kind: "compatible", displayName: "科幻推演", configured: true },
    ]);
    for (const row of list1) {
      expect(Object.keys(row).sort()).toEqual(["configured", "displayName", "id", "kind"]);
    }

    // 2. 改名（带两端空白自动 trim）
    const snapBeforeRename = store.listForWindow();
    const svABeforeRename = snapBeforeRename.profiles.find((p) => p.id === "compatible-1")!.stateVersion;
    const renamed = store.rename({
      id: "compatible-1",
      alias: "  主稿一号  ",
      expectedRevision: snapBeforeRename.revision,
    });
    expect(renamed.ok).toBe(true);
    if (!renamed.ok) return;
    expect(renamed.profile.displayName).toBe("主稿一号");
    expect(renamed.profile.alias).toBe("主稿一号");
    expect(renamed.profile.stateVersion).toBeGreaterThan(svABeforeRename);
    expect(renamed.snapshot.revision).toBeGreaterThan(snapBeforeRename.revision);

    // 3. 冷重启后别名、状态和修订号完整保留
    const cold1 = new ProfileStore(userData, storage, "darwin");
    const winAfterCold1 = cold1.listForWindow();
    expect(winAfterCold1.revision).toBe(renamed.snapshot.revision);
    expect(winAfterCold1.profiles.find((p) => p.id === "compatible-1")?.displayName).toBe("主稿一号");
    expect(winAfterCold1.profiles.find((p) => p.id === "compatible-2")?.displayName).toBe("科幻推演");

    // 4. 停用 compatible-1（可逆）
    const svBeforeDisable = winAfterCold1.profiles.find((p) => p.id === "compatible-1")!.stateVersion;
    const disabled = cold1.setEnabled({
      id: "compatible-1",
      enabled: false,
      expectedRevision: winAfterCold1.revision,
    });
    expect(disabled.ok).toBe(true);
    if (!disabled.ok) return;
    expect(disabled.profile.state).toBe("disabled");
    expect(disabled.profile.configured).toBe(false);
    expect(disabled.profile.stateVersion).toBeGreaterThan(svBeforeDisable);

    // 停用后 resolve(compatible-1) 必须拒绝且绝不转投 compatible-2
    const resDisabledA = cold1.resolve("compatible-1");
    expect(resDisabledA.profile).toBeNull();
    expect(resDisabledA.reason).toBe("disabled");

    // compatible-2 依然可用且精确绑定原参数
    const resActiveB = cold1.resolve("compatible-2");
    expect(resActiveB.profile).toEqual({
      id: "compatible-2",
      kind: "compatible",
      baseUrl: FICTIONAL_COMPAT_B.baseUrl,
      model: FICTIONAL_COMPAT_B.model,
      apiKey: FICTIONAL_COMPAT_B.apiKey,
      contextWindow: FICTIONAL_COMPAT_B.contextWindow,
      maxOutputTokens: FICTIONAL_COMPAT_B.maxOutputTokens,
    } satisfies BoundProfile);

    // 5. 停用态冷重启后仍然保持停用且拒绝解析
    const cold2 = new ProfileStore(userData, storage, "darwin");
    expect(cold2.shellSnapshot().profileStates["compatible-1"]?.state).toBe("disabled");
    expect(cold2.resolve("compatible-1").profile).toBeNull();
    expect(cold2.resolve("compatible-1").reason).toBe("disabled");

    // 6. 恢复 compatible-1：stateVersion 必须比停用前与停用态都严格递增（作废旧预览）
    const snapBeforeRestore = cold2.listForWindow();
    const svAtDisabled = snapBeforeRestore.profiles.find((p) => p.id === "compatible-1")!.stateVersion;
    const restored = cold2.setEnabled({
      id: "compatible-1",
      enabled: true,
      expectedRevision: snapBeforeRestore.revision,
    });
    expect(restored.ok).toBe(true);
    if (!restored.ok) return;
    expect(restored.profile.state).toBe("active");
    expect(restored.profile.configured).toBe(true);
    expect(restored.profile.stateVersion).toBeGreaterThan(svAtDisabled);
    expect(restored.profile.stateVersion).toBeGreaterThan(svBeforeDisable);

    // 恢复后再次解析，必须绑定回原始的 alpha 端点、模型与模拟密钥
    const resRestoredA = cold2.resolve("compatible-1");
    expect(resRestoredA.profile).toEqual({
      id: "compatible-1",
      kind: "compatible",
      baseUrl: FICTIONAL_COMPAT_A.baseUrl,
      model: FICTIONAL_COMPAT_A.model,
      apiKey: FICTIONAL_COMPAT_A.apiKey,
      contextWindow: FICTIONAL_COMPAT_A.contextWindow,
      maxOutputTokens: FICTIONAL_COMPAT_A.maxOutputTokens,
    } satisfies BoundProfile);

    // 7. 重置别名为默认名（支持 null 与与自身默认名规范化等价的文本）
    const resetByOwnDefault = cold2.rename({
      id: "compatible-1",
      alias: "  兼容网关   01 ",
      expectedRevision: restored.snapshot.revision,
    });
    expect(resetByOwnDefault.ok).toBe(true);
    if (!resetByOwnDefault.ok) return;
    expect(resetByOwnDefault.profile.alias).toBeNull();
    expect(resetByOwnDefault.profile.displayName).toBe("兼容网关 1");

    const resetByNull = cold2.rename({
      id: "compatible-2",
      alias: null,
      expectedRevision: resetByOwnDefault.snapshot.revision,
    });
    expect(resetByNull.ok).toBe(true);
    if (!resetByNull.ok) return;
    expect(resetByNull.profile.alias).toBeNull();
    expect(resetByNull.profile.displayName).toBe("兼容网关 2");

    // 8. 核对两份 .enc 原始密文字节全程 0 改动、无残留 .tmp
    expect(fs.readFileSync(encPathA).equals(rawEncA)).toBe(true);
    expect(fs.readFileSync(encPathB).equals(rawEncB)).toBe(true);
    expect(listStrayTempFiles(userData)).toEqual([]);
  });
});

describe("ProfileStore: 旧版无元数据 .enc 向后兼容", () => {
  it("既有 .enc 缺少元数据文件时沿用默认显示名与 active，且改名/停用/恢复不改动原 .enc", () => {
    const userData = makeUserData();
    const { storage } = createFakeStorage();
    const dir = profileDir(userData);
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });

    const legacyBound: BoundProfile = {
      id: "openai-1",
      kind: "openai",
      baseUrl: OFFICIAL_PROFILE_URLS.openai,
      model: "gpt-legacy-1",
      apiKey: "sk-fictional-legacy-secret-9999",
      contextWindow: 32000,
      maxOutputTokens: 4096,
    };
    const encPath = path.join(dir, "openai-1.enc");
    const legacyBytes = storage.encryptString(JSON.stringify(legacyBound));
    fs.writeFileSync(encPath, legacyBytes, { mode: 0o600 });
    storage.encryptString.mockClear();
    storage.decryptString.mockClear();

    const store = new ProfileStore(userData, storage, "darwin");
    expect(store.list()).toEqual([
      { id: "openai-1", kind: "openai", displayName: "OpenAI 1", configured: true },
    ]);
    expect(storage.decryptString).toHaveBeenCalledTimes(0);

    const shell = store.shellSnapshot();
    expect(shell.profilesCorrupt).toBe(false);
    expect(shell.profileStates["openai-1"]?.state).toBe("active");
    expect(storage.decryptString).toHaveBeenCalledTimes(0);

    const resolved = store.resolve("openai-1");
    expect(resolved.profile).toEqual(legacyBound);

    const win = store.listForWindow();
    const renamed = store.rename({ id: "openai-1", alias: "老稿主力", expectedRevision: win.revision });
    expect(renamed.ok).toBe(true);
    if (!renamed.ok) return;
    expect(renamed.profile.displayName).toBe("老稿主力");

    const disabled = store.setEnabled({ id: "openai-1", enabled: false, expectedRevision: renamed.snapshot.revision });
    expect(disabled.ok).toBe(true);
    if (!disabled.ok) return;

    const restored = store.setEnabled({ id: "openai-1", enabled: true, expectedRevision: disabled.snapshot.revision });
    expect(restored.ok).toBe(true);

    // 原 .enc 密文字节未变
    expect(fs.readFileSync(encPath).equals(legacyBytes)).toBe(true);
    expect(store.resolve("openai-1").profile).toEqual(legacyBound);
  });
});

describe("ProfileStore: 别名冲突防冒充、乐观并发锁与无孤儿文件", () => {
  it("新增或改名冒充已有别名或默认名时拒绝且不遗留孤儿 .enc", () => {
    const userData = makeUserData();
    const { storage } = createFakeStorage();
    const store = new ProfileStore(userData, storage, "darwin");

    const added1 = store.add(FICTIONAL_COMPAT_A);
    expect(added1.ok).toBe(true);
    if (!added1.ok) return;

    // 尝试用同名（全角/空白变体）或对方默认名新增
    const dupAliasAdd = store.add({ ...FICTIONAL_COMPAT_B, alias: "  星港主线  " });
    expect(dupAliasAdd.ok).toBe(false);
    if (!dupAliasAdd.ok) expect(dupAliasAdd.code).toBe("alias_conflict");
    expect(fs.existsSync(path.join(profileDir(userData), "compatible-2.enc"))).toBe(false);

    const impersonateDefaultAdd = store.add({ ...FICTIONAL_COMPAT_B, alias: "兼容网关 1" });
    expect(impersonateDefaultAdd.ok).toBe(false);
    if (!impersonateDefaultAdd.ok) expect(impersonateDefaultAdd.code).toBe("alias_conflict");
    expect(fs.existsSync(path.join(profileDir(userData), "compatible-2.enc"))).toBe(false);

    // 正常添加第 2 份（传入与自身默认名带前导零等价的别名，应自动归一为 null）
    const added2 = store.add({ ...FICTIONAL_COMPAT_B, alias: "  兼容网关   02 " });
    expect(added2.ok).toBe(true);
    if (!added2.ok) return;
    expect(added2.displayName).toBe("兼容网关 2");
    expect(added2.snapshot.profiles.find((p) => p.id === "compatible-2")?.alias).toBeNull();

    // 改名冒充对方别名或默认名
    const rev = added2.snapshot.revision;
    const conflictRename1 = store.rename({ id: "compatible-2", alias: "星港主线", expectedRevision: rev });
    expect(conflictRename1.ok).toBe(false);
    if (!conflictRename1.ok) expect(conflictRename1.code).toBe("alias_conflict");

    const conflictRename2 = store.rename({ id: "compatible-2", alias: "兼容网关  01", expectedRevision: rev });
    expect(conflictRename2.ok).toBe(false);
    if (!conflictRename2.ok) expect(conflictRename2.code).toBe("alias_conflict");

    expect(listStrayTempFiles(userData)).toEqual([]);
  });

  it("并发修改：过期 expectedRevision 必须被拒绝且不覆盖更新后的元数据（含跨实例并发）", () => {
    const userData = makeUserData();
    const { storage } = createFakeStorage();
    const storeA = new ProfileStore(userData, storage, "darwin");
    const storeB = new ProfileStore(userData, storage, "darwin");

    const added = storeA.add(FICTIONAL_OPENAI_A);
    expect(added.ok).toBe(true);
    if (!added.ok) return;

    const staleRevision = added.snapshot.revision;
    // 实例 B 先完成改名，推进磁盘修订号
    const bRename = storeB.rename({ id: "openai-1", alias: "并发胜出名", expectedRevision: staleRevision });
    expect(bRename.ok).toBe(true);
    if (!bRename.ok) return;

    // 实例 A 持旧 revision 改名必须失败并返回最新快照
    const aRename = storeA.rename({ id: "openai-1", alias: "迟到覆盖名", expectedRevision: staleRevision });
    expect(aRename.ok).toBe(false);
    if (!aRename.ok) {
      expect(aRename.code).toBe("revision_conflict");
      expect(aRename.snapshot.revision).toBe(bRename.snapshot.revision);
      expect(aRename.snapshot.profiles.find((p) => p.id === "openai-1")?.displayName).toBe("并发胜出名");
    }

    // 实例 A 持旧 revision 停用也必须失败且不能覆盖当前 active 状态
    const aDisable = storeA.setEnabled({ id: "openai-1", enabled: false, expectedRevision: staleRevision });
    expect(aDisable.ok).toBe(false);
    if (!aDisable.ok) {
      expect(aDisable.code).toBe("revision_conflict");
      expect(aDisable.snapshot.profiles.find((p) => p.id === "openai-1")?.state).toBe("active");
    }

    // 验证磁盘状态确实保持“并发胜出名”且 active，且无残留 .tmp
    const verifyCold = new ProfileStore(userData, storage, "darwin");
    expect(verifyCold.listForWindow().profiles.find((p) => p.id === "openai-1")?.displayName).toBe("并发胜出名");
    expect(verifyCold.resolve("openai-1").profile?.model).toBe(FICTIONAL_OPENAI_A.model);
    expect(listStrayTempFiles(userData)).toEqual([]);
  });
});

describe("ProfileStore: 元数据损坏保护（标记损坏时禁止误投、禁止静默覆盖）", () => {
  function setupTwoProfiles() {
    const userData = makeUserData();
    const { storage } = createFakeStorage();
    const store = new ProfileStore(userData, storage, "darwin");
    const a = store.add(FICTIONAL_COMPAT_A);
    const b = store.add(FICTIONAL_COMPAT_B);
    expect(a.ok && b.ok).toBe(true);
    const metaPath = findMetaFile(userData);
    return { userData, storage, metaPath };
  }

  function assertCorruptLocked(userData: string, storage: ReturnType<typeof createFakeStorage>["storage"], metaPath: string) {
    const originalCorruptBytes = fs.lstatSync(metaPath).isSymbolicLink()
      ? null
      : fs.readFileSync(metaPath);

    storage.decryptString.mockClear();
    const store = new ProfileStore(userData, storage, "darwin");

    // 1. list() 全部置为 configured: false，不解密、不回退 active
    const shellList = store.list();
    expect(shellList).toHaveLength(2);
    for (const item of shellList) {
      expect(item.configured).toBe(false);
      expect(Object.keys(item).sort()).toEqual(["configured", "displayName", "id", "kind"]);
    }

    // 2. shellSnapshot() 标记 profilesCorrupt: true 且全部 state === "corrupt"
    const shellSnap = store.shellSnapshot();
    expect(shellSnap.profilesCorrupt).toBe(true);
    expect(shellSnap.profileStates["compatible-1"]?.state).toBe("corrupt");
    expect(shellSnap.profileStates["compatible-2"]?.state).toBe("corrupt");

    // 3. listForWindow() 标记 metaCorrupt: true 且提供非敏感错误提示
    const winSnap = store.listForWindow();
    expect(winSnap.metaCorrupt).toBe(true);
    expect(typeof winSnap.metaError).toBe("string");
    expect(winSnap.metaError!.length).toBeGreaterThan(0);
    expect(storage.decryptString).toHaveBeenCalledTimes(0);

    // 4. resolve() 必须拒绝并报 reason: "corrupt"，禁止误投
    for (const id of ["compatible-1", "compatible-2"]) {
      const resolved = store.resolve(id);
      expect(resolved.profile).toBeNull();
      expect(resolved.reason).toBe("corrupt");
    }

    // 5. rename / setEnabled / add 全部拒绝 (meta_corrupt)，不静默覆盖损坏文件、不产生孤儿 .enc
    const rRename = store.rename({ id: "compatible-1", alias: "试图覆盖", expectedRevision: winSnap.revision });
    expect(rRename.ok).toBe(false);
    if (!rRename.ok) expect(rRename.code).toBe("meta_corrupt");

    const rToggle = store.setEnabled({ id: "compatible-1", enabled: false, expectedRevision: winSnap.revision });
    expect(rToggle.ok).toBe(false);
    if (!rToggle.ok) expect(rToggle.code).toBe("meta_corrupt");

    const rAdd = store.add(FICTIONAL_OPENAI_A);
    expect(rAdd.ok).toBe(false);
    if (!rAdd.ok) expect(rAdd.code).toBe("meta_corrupt");
    expect(fs.existsSync(path.join(profileDir(userData), "openai-1.enc"))).toBe(false);

    // 损坏文件未被静默覆盖
    if (originalCorruptBytes !== null) {
      expect(fs.readFileSync(metaPath).equals(originalCorruptBytes)).toBe(true);
    } else {
      expect(fs.lstatSync(metaPath).isSymbolicLink()).toBe(true);
    }
    expect(listStrayTempFiles(userData)).toEqual([]);
  }

  it("损坏 JSON 时所有档案标 corrupt 且禁止投递与静默覆盖", () => {
    const { userData, storage, metaPath } = setupTwoProfiles();
    fs.writeFileSync(metaPath, "{not-valid-json", "utf8");
    assertCorruptLocked(userData, storage, metaPath);
  });

  it("非法 schema（错误 version / 非法 revision / 非法字段类型）时标 corrupt 且禁止投递", () => {
    const { userData, storage, metaPath } = setupTwoProfiles();
    fs.writeFileSync(metaPath, JSON.stringify({ version: 999, revision: -5, profiles: "broken" }), "utf8");
    assertCorruptLocked(userData, storage, metaPath);
  });

  it("篡改元数据制造重复别名或含控制字符别名时标 corrupt 且禁止投递", () => {
    const { userData, storage, metaPath } = setupTwoProfiles();
    const rawJson = JSON.parse(fs.readFileSync(metaPath, "utf8")) as Record<string, unknown>;
    // 找到存有各档案条目的对象字段（如 entries / profiles）并篡改为重复别名
    const containerKey = Object.keys(rawJson).find((k) => {
      const val = rawJson[k];
      return val !== null && typeof val === "object" && !Array.isArray(val) &&
        "compatible-1" in (val as Record<string, unknown>) &&
        "compatible-2" in (val as Record<string, unknown>);
    });
    expect(containerKey, `未在元数据中找到档案映射键: ${JSON.stringify(rawJson)}`).toBeDefined();
    const map = rawJson[containerKey!] as Record<string, Record<string, unknown>>;
    map["compatible-2"] = { ...map["compatible-2"], alias: "  星港主线  " };
    fs.writeFileSync(metaPath, JSON.stringify(rawJson), "utf8");
    assertCorruptLocked(userData, storage, metaPath);
  });

  it("元数据文件被替换为符号链接时标 corrupt 且禁止跟随读写", () => {
    const { userData, storage, metaPath } = setupTwoProfiles();
    const decoy = path.join(userData, "decoy-meta.json");
    fs.copyFileSync(metaPath, decoy);
    fs.rmSync(metaPath);
    fs.symlinkSync(decoy, metaPath);
    assertCorruptLocked(userData, storage, metaPath);
  });
});

describe("ProfileStore: 零明文泄漏与列表零 safeStorage 解密", () => {
  it("list() / shellSnapshot() / listForWindow() 绝对不调用 safeStorage.decryptString，且输出与错误零明文", () => {
    const userData = makeUserData();
    const { storage, state } = createFakeStorage();
    const store = new ProfileStore(userData, storage, "darwin");

    const addA = store.add(FICTIONAL_COMPAT_A);
    const addB = store.add(FICTIONAL_COMPAT_B);
    expect(addA.ok && addB.ok).toBe(true);

    storage.encryptString.mockClear();
    storage.decryptString.mockClear();

    const listOut = store.list();
    const shellOut = store.shellSnapshot();
    const windowOut = store.listForWindow();

    expect(storage.decryptString).toHaveBeenCalledTimes(0);
    expect(storage.encryptString).toHaveBeenCalledTimes(0);

    const serializedPublic = JSON.stringify({ listOut, shellOut, windowOut });
    for (const secretOrSensitive of [
      FICTIONAL_COMPAT_A.apiKey,
      FICTIONAL_COMPAT_B.apiKey,
      FICTIONAL_COMPAT_A.baseUrl,
      FICTIONAL_COMPAT_B.baseUrl,
      FICTIONAL_COMPAT_A.model,
      FICTIONAL_COMPAT_B.model,
    ]) {
      expect(serializedPublic).not.toContain(secretOrSensitive);
    }

    // 解密抛出含敏感路径/密钥的系统异常时，错误与状态不可泄漏系统异常原文
    state.throwOnDecrypt = new Error(`OS_KEYCHAIN_ERR:${FICTIONAL_COMPAT_A.apiKey}:${userData}`);
    const failedResolve = store.resolve("compatible-1");
    expect(failedResolve.profile).toBeNull();
    expect(failedResolve.reason).toBe("unavailable");
    expect(failedResolve.statusChanged).toBe(true);
    const serializedAfterError = JSON.stringify({
      failedResolve,
      list: store.list(),
      shell: store.shellSnapshot(),
      win: store.listForWindow(),
    });
    expect(serializedAfterError).not.toContain("OS_KEYCHAIN_ERR");
    expect(serializedAfterError).not.toContain(FICTIONAL_COMPAT_A.apiKey);
    expect(serializedAfterError).not.toContain(userData);
  });

  it("Linux basic_text 后端被拒绝保存与解析，绝不降级明文存储", () => {
    const userData = makeUserData();
    const { storage } = createFakeStorage({ available: true, backend: "basic_text" });
    const store = new ProfileStore(userData, storage, "linux");

    const addRes = store.add(FICTIONAL_COMPAT_A);
    expect(addRes.ok).toBe(false);
    if (!addRes.ok) {
      expect(addRes.code).toBe("encryption_unavailable");
      expect(addRes.message).not.toContain(FICTIONAL_COMPAT_A.apiKey);
    }
    expect(storage.encryptString).toHaveBeenCalledTimes(0);
  });
});

describe("档案并发发布与目录耐久确认", () => {
  const ioError = () => Object.assign(new Error("simulated IO error"), { code: "EIO" });

  it("两个写者交错进入最终替换窗口时只允许一笔成功", () => {
    const userData = makeUserData();
    const { storage } = createFakeStorage();
    const a = new ProfileStore(userData, storage, "darwin");
    const b = new ProfileStore(userData, storage, "darwin");
    expect(a.add(FICTIONAL_OPENAI_A).ok).toBe(true);
    const id = "openai-1";
    const expectedRevision = b.listForWindow().revision;
    const rename = fs.renameSync;
    let other: ReturnType<typeof b.setEnabled> | undefined;
    const hook = vi.spyOn(fs, "renameSync").mockImplementationOnce((from, to) => {
      if (process.platform === "darwin") {
        const contender = spawnSync(process.execPath, ["-e", `
          const fs = require("node:fs");
          try {
            fs.openSync(process.argv[1], fs.constants.O_DIRECTORY | fs.constants.O_NONBLOCK | 0x20);
            process.exitCode = 1;
          } catch (error) {
            if (error.code !== "EAGAIN") throw error;
          }
        `, profileDir(userData)]);
        expect(contender.status).toBe(0);
      }
      other = b.setEnabled({ id, expectedRevision, enabled: false });
      rename(from, to);
    });
    try {
      const result = a.rename({ id, alias: "主进程甲", expectedRevision });
      expect(result.ok).toBe(true);
      expect(other).toMatchObject({ ok: false, code: "revision_conflict" });
      expect(b.listForWindow().profiles[0]).toMatchObject({ displayName: "主进程甲", state: "active" });
    } finally {
      hook.mockRestore();
    }
  });

  it("元数据 rename 后 fsync 失败须报告未确认，保留对应密文并暂停解析", () => {
    const userData = makeUserData();
    const { storage } = createFakeStorage();
    const store = new ProfileStore(userData, storage, "darwin");
    const sync = fs.fsyncSync;
    const hook = vi.spyOn(fs, "fsyncSync").mockImplementation(fd => {
      if (fs.fstatSync(fd).isDirectory() && fs.existsSync(path.join(profileDir(userData), "profiles-meta.v1.json"))) throw ioError();
      sync(fd);
    });
    try {
      const result = store.add(FICTIONAL_OPENAI_A);
      expect(result).toMatchObject({ ok: false, code: "io_error", message: expect.stringMatching(/未确认/), snapshot: { metaCorrupt: true } });
      expect(fs.existsSync(path.join(profileDir(userData), "openai-1.enc"))).toBe(true);
      expect(store.resolve("openai-1").profile).toBeNull();
      expect(storage.decryptString).not.toHaveBeenCalled();
    } finally {
      hook.mockRestore();
    }
    expect(new ProfileStore(userData, storage, "darwin").resolve("openai-1").profile?.model).toBe(FICTIONAL_OPENAI_A.model);
  });

  it("提交前失败时被替换的 .enc 不得被误删", () => {
    const userData = makeUserData();
    const { storage } = createFakeStorage();
    const store = new ProfileStore(userData, storage, "darwin");
    const enc = path.join(profileDir(userData), "openai-1.enc");
    const other = storage.encryptString("其他文件");
    const hook = vi.spyOn(fs, "renameSync").mockImplementationOnce(() => {
      fs.unlinkSync(enc);
      fs.writeFileSync(enc, other, { flag: "wx" });
      throw ioError();
    });
    try {
      expect(store.add(FICTIONAL_OPENAI_A).ok).toBe(false);
      expect(fs.readFileSync(enc)).toEqual(other);
    } finally {
      hook.mockRestore();
    }
  });

  it("已管理的停用档案缺少元数据条目时禁止回退成旧版 active", () => {
    const userData = makeUserData();
    const { storage } = createFakeStorage();
    const store = new ProfileStore(userData, storage, "darwin");
    expect(store.add(FICTIONAL_OPENAI_A).ok).toBe(true);
    const id = "openai-1";
    expect(store.setEnabled({ id, enabled: false, expectedRevision: store.listForWindow().revision }).ok).toBe(true);
    const meta = findMetaFile(userData);
    fs.writeFileSync(meta, JSON.stringify({ version: 1, revision: 2, entries: {} }));
    expect(new ProfileStore(userData, storage, "darwin").resolve(id)).toMatchObject({ profile: null, reason: "corrupt" });
    fs.unlinkSync(meta);
    expect(new ProfileStore(userData, storage, "darwin").resolve(id)).toMatchObject({ profile: null, reason: "corrupt" });
    expect(store.resolve(id)).toMatchObject({ profile: null, reason: "corrupt" });
    expect(storage.decryptString).not.toHaveBeenCalled();
  });
});

it("同修订号的锁外元数据变化在替换前被识别，停用状态不被覆盖", () => {
  const userData = makeUserData();
  const { storage } = createFakeStorage();
  const store = new ProfileStore(userData, storage, "darwin");
  expect(store.add(FICTIONAL_OPENAI_A).ok).toBe(true);
  const meta = findMetaFile(userData);
  const expectedRevision = store.listForWindow().revision;
  const other = fs.readFileSync(meta, "utf8").replace('"enabled": true', '"enabled": false');
  const sync = fs.fsyncSync;
  const hook = vi.spyOn(fs, "fsyncSync").mockImplementationOnce(fd => {
    sync(fd);
    fs.writeFileSync(meta, other);
  });
  try {
    expect(store.rename({ id: "openai-1", alias: "另名", expectedRevision }))
      .toMatchObject({ ok: false, code: "revision_conflict" });
    expect(fs.readFileSync(meta, "utf8")).toBe(other);
    expect(store.resolve("openai-1").reason).toBe("disabled");
  } finally {
    hook.mockRestore();
  }
});

it("新建遇到被抢占的 .enc 不能覆盖或移除，元数据不得冒认", () => {
  const userData = makeUserData();
  const { storage } = createFakeStorage();
  const store = new ProfileStore(userData, storage, "darwin");
  const enc = path.join(profileDir(userData), "compatible-1.enc");
  const existing = storage.encryptString("其他档案");
  const link = fs.linkSync;
  const hook = vi.spyOn(fs, "linkSync").mockImplementationOnce((from, to) => {
    fs.writeFileSync(enc, existing, { flag: "wx" });
    link(from, to);
  });
  try {
    expect(store.add(FICTIONAL_COMPAT_A)).toMatchObject({ ok: false, code: "revision_conflict" });
    expect(fs.readFileSync(enc)).toEqual(existing);
    expect(listStrayTempFiles(userData)).toEqual([]);
  } finally {
    hook.mockRestore();
  }
});

it("首次维护登记所有旧版档案，冷开拒绝内部 ID 错配的旧密文", () => {
  const userData = makeUserData();
  const { storage } = createFakeStorage();
  const dir = profileDir(userData);
  fs.mkdirSync(dir);
  for (const id of ["openai-1", "openai-2"]) {
    fs.writeFileSync(path.join(dir, id + ".enc"), storage.encryptString(JSON.stringify({ id, ...FICTIONAL_OPENAI_A })));
  }
  const store = new ProfileStore(userData, storage, "darwin");
  expect(store.setEnabled({ id: "openai-1", enabled: false, expectedRevision: 0 }).ok).toBe(true);
  const cold = new ProfileStore(userData, storage, "darwin");
  expect(cold.resolve("openai-1").reason).toBe("disabled");
  expect(cold.resolve("openai-2").profile?.id).toBe("openai-2");
  fs.copyFileSync(path.join(dir, "openai-1.enc"), path.join(dir, "openai-2.enc"));
  expect(cold.resolve("openai-2")).toMatchObject({ profile: null, reason: "unavailable" });
});

it("解密期间其他写者停用档案，本轮也不能交付已解密内容", () => {
  const userData = makeUserData();
  const { storage } = createFakeStorage();
  const store = new ProfileStore(userData, storage, "darwin");
  const other = new ProfileStore(userData, storage, "darwin");
  expect(store.add(FICTIONAL_OPENAI_A).ok).toBe(true);
  const plain = storage.decryptString.getMockImplementation()!;
  storage.decryptString.mockImplementationOnce(bytes => {
    const result = other.setEnabled({ id: "openai-1", enabled: false, expectedRevision: other.listForWindow().revision });
    expect(result.ok).toBe(true);
    return plain(bytes);
  });
  expect(store.resolve("openai-1")).toMatchObject({ profile: null, reason: "disabled" });
});

it("首次发布元数据前失败时只撤回本次新建的档案，保留已有档案及状态", () => {
  const userData = makeUserData();
  const { storage } = createFakeStorage();
  const store = new ProfileStore(userData, storage, "darwin");
  expect(store.add(FICTIONAL_COMPAT_A).ok).toBe(true);
  const dir = profileDir(userData);
  const existing = fs.readFileSync(path.join(dir, "compatible-1.enc"));
  const meta = findMetaFile(userData);
  const prior = fs.readFileSync(meta);
  const hook = vi.spyOn(fs, "renameSync").mockImplementationOnce(() => {
    throw Object.assign(new Error("simulated"), { code: "EIO" });
  });
  try {
    expect(store.add(FICTIONAL_COMPAT_B)).toMatchObject({ ok: false, code: "io_error" });
    expect(fs.readFileSync(path.join(dir, "compatible-1.enc"))).toEqual(existing);
    expect(fs.readFileSync(meta)).toEqual(prior);
    expect(fs.existsSync(path.join(dir, "compatible-2.enc"))).toBe(false);
    expect(listStrayTempFiles(userData)).toEqual([]);
  } finally {
    hook.mockRestore();
  }
});

it("停用替换后目录同步失败，返回未确认且冷开以磁盘停用状态为准", () => {
  const userData = makeUserData();
  const { storage } = createFakeStorage();
  const store = new ProfileStore(userData, storage, "darwin");
  expect(store.add(FICTIONAL_COMPAT_A).ok).toBe(true);
  const id = "compatible-1";
  const expectedRevision = store.listForWindow().revision;
  const sync = fs.fsyncSync;
  const hook = vi.spyOn(fs, "fsyncSync").mockImplementation(fd => {
    if (fs.fstatSync(fd).isDirectory()) throw Object.assign(new Error("simulated"), { code: "EIO" });
    sync(fd);
  });
  try {
    expect(store.setEnabled({ id, expectedRevision, enabled: false })).toMatchObject({
      ok: false, code: "io_error", message: expect.stringMatching(/未确认/), snapshot: { metaCorrupt: true },
    });
    expect(store.shellSnapshot().profilesCorrupt).toBe(true);
  } finally {
    hook.mockRestore();
  }
  expect(new ProfileStore(userData, storage, "darwin").resolve(id)).toMatchObject({ profile: null, reason: "disabled" });
  expect(storage.decryptString).not.toHaveBeenCalled();
});

it("首次保存失败又无法撤回密文时，冷开不能把遗留件当作可用旧档案", () => {
  const userData = makeUserData();
  const { storage } = createFakeStorage();
  const store = new ProfileStore(userData, storage, "darwin");
  const fail = () => { throw Object.assign(new Error("simulated"), { code: "EIO" }); };
  const rename = vi.spyOn(fs, "renameSync").mockImplementationOnce(fail);
  const unlink = fs.unlinkSync;
  const remove = vi.spyOn(fs, "unlinkSync").mockImplementation(file => {
    if (String(file).endsWith(".enc")) fail();
    unlink(file);
  });
  try {
    expect(store.add(FICTIONAL_OPENAI_A)).toMatchObject({ ok: false, code: "io_error", snapshot: { metaCorrupt: true } });
    expect(new ProfileStore(userData, storage, "darwin").resolve("openai-1").profile).toBeNull();
    expect(storage.decryptString).not.toHaveBeenCalled();
  } finally {
    rename.mockRestore();
    remove.mockRestore();
  }
});

describe("N2: 解密窗口并发改名与停用再恢复不得误标健康档案 unavailable", () => {
  it("解密期间并发纯改名：返回 version_mismatch 与 change=renamed，不放行旧凭据、不自动重试、保持 active 且可立即恢复解析", () => {
    const userData = makeUserData();
    const { storage } = createFakeStorage();
    const store = new ProfileStore(userData, storage, "darwin");
    const other = new ProfileStore(userData, storage, "darwin");

    const added = store.add(FICTIONAL_COMPAT_A);
    expect(added.ok).toBe(true);
    if (!added.ok) return;
    storage.decryptString.mockClear();

    const plainDecrypt = storage.decryptString.getMockImplementation()!;
    let renamedRevision = -1;
    let renamedStateVersion = -1;
    storage.decryptString.mockImplementationOnce((bytes) => {
      const renamed = other.rename({
        id: "compatible-1",
        alias: "并发新别名",
        expectedRevision: other.listForWindow().revision,
      });
      expect(renamed.ok).toBe(true);
      if (renamed.ok) {
        renamedRevision = renamed.snapshot.revision;
        renamedStateVersion = renamed.profile.stateVersion;
      }
      return plainDecrypt(bytes);
    });

    const outcome = store.resolve("compatible-1");
    // 严格 1 次解密（绝无内部自动重试）、零旧凭据放行
    expect(storage.decryptString).toHaveBeenCalledTimes(1);
    expect(outcome).toEqual({
      profile: null,
      statusChanged: true,
      reason: "version_mismatch",
      stateVersion: renamedStateVersion,
      revision: renamedRevision,
      change: {
        type: "profile_state_changed",
        revision: renamedRevision,
        profileId: "compatible-1",
        state: "active",
        stateVersion: renamedStateVersion,
        change: "renamed",
      },
    });

    // 列表、壳快照与档案窗均保持 active / configured: true 与新别名，绝不被误标 unavailable
    storage.decryptString.mockClear();
    expect(store.list()).toEqual([
      { id: "compatible-1", kind: "compatible", displayName: "并发新别名", configured: true },
    ]);
    expect(store.shellSnapshot()).toMatchObject({
      profilesCorrupt: false,
      profilesRevision: renamedRevision,
      profileStates: {
        "compatible-1": { state: "active", stateVersion: renamedStateVersion },
      },
    });
    expect(store.listForWindow().profiles[0]).toMatchObject({
      id: "compatible-1",
      displayName: "并发新别名",
      state: "active",
      configured: true,
      stateVersion: renamedStateVersion,
    });
    expect(storage.decryptString).toHaveBeenCalledTimes(0);

    // 紧接着下一次 resolve 立即成功返回绑定档案（无需人工停用/恢复或重启）
    const nextResolve = store.resolve("compatible-1");
    expect(nextResolve.profile).toEqual({
      id: "compatible-1",
      kind: "compatible",
      baseUrl: FICTIONAL_COMPAT_A.baseUrl,
      model: FICTIONAL_COMPAT_A.model,
      apiKey: FICTIONAL_COMPAT_A.apiKey,
      contextWindow: FICTIONAL_COMPAT_A.contextWindow,
      maxOutputTokens: FICTIONAL_COMPAT_A.maxOutputTokens,
    } satisfies BoundProfile);
    expect(nextResolve.stateVersion).toBe(renamedStateVersion);
    expect(nextResolve.revision).toBe(renamedRevision);
    expect(nextResolve.statusChanged).toBe(false);
  });

  it("解密期间并发停用再恢复：返回 version_mismatch 与 change=restored，不放行旧凭据、不自动重试、保持 active 且可立即重新解析", () => {
    const userData = makeUserData();
    const { storage } = createFakeStorage();
    const store = new ProfileStore(userData, storage, "darwin");
    const other = new ProfileStore(userData, storage, "darwin");

    const added = store.add(FICTIONAL_COMPAT_A);
    expect(added.ok).toBe(true);
    if (!added.ok) return;
    storage.decryptString.mockClear();

    const plainDecrypt = storage.decryptString.getMockImplementation()!;
    let restoredRevision = -1;
    let restoredStateVersion = -1;
    storage.decryptString.mockImplementationOnce((bytes) => {
      const disabled = other.setEnabled({
        id: "compatible-1",
        enabled: false,
        expectedRevision: other.listForWindow().revision,
      });
      expect(disabled.ok).toBe(true);
      if (disabled.ok) {
        const restored = other.setEnabled({
          id: "compatible-1",
          enabled: true,
          expectedRevision: disabled.snapshot.revision,
        });
        expect(restored.ok).toBe(true);
        if (restored.ok) {
          restoredRevision = restored.snapshot.revision;
          restoredStateVersion = restored.profile.stateVersion;
        }
      }
      return plainDecrypt(bytes);
    });

    const outcome = store.resolve("compatible-1");
    // 严格 1 次解密（绝不自动重试）、零旧凭据放行、准确归类为 restored
    expect(storage.decryptString).toHaveBeenCalledTimes(1);
    expect(outcome).toEqual({
      profile: null,
      statusChanged: true,
      reason: "version_mismatch",
      stateVersion: restoredStateVersion,
      revision: restoredRevision,
      change: {
        type: "profile_state_changed",
        revision: restoredRevision,
        profileId: "compatible-1",
        state: "active",
        stateVersion: restoredStateVersion,
        change: "restored",
      },
    });

    // 档案维持 active 与 configured: true，绝不误标 unavailable
    storage.decryptString.mockClear();
    expect(store.list()).toEqual([
      { id: "compatible-1", kind: "compatible", displayName: FICTIONAL_COMPAT_A.alias, configured: true },
    ]);
    expect(store.shellSnapshot().profileStates["compatible-1"]).toEqual({
      state: "active",
      stateVersion: restoredStateVersion,
    });
    expect(store.listForWindow().profiles[0]).toMatchObject({
      id: "compatible-1",
      state: "active",
      configured: true,
      stateVersion: restoredStateVersion,
    });
    expect(storage.decryptString).toHaveBeenCalledTimes(0);

    // 随后再次 resolve 立即成功
    const nextResolve = store.resolve("compatible-1");
    expect(nextResolve.profile?.id).toBe("compatible-1");
    expect(nextResolve.profile?.apiKey).toBe(FICTIONAL_COMPAT_A.apiKey);
    expect(nextResolve.stateVersion).toBe(restoredStateVersion);
    expect(nextResolve.statusChanged).toBe(false);
  });

  it("真实解密失败即使恰逢并发改名仍标 unavailable 且不泄露系统错误", () => {
    const userData = makeUserData();
    const { storage } = createFakeStorage();
    const store = new ProfileStore(userData, storage, "darwin");
    const other = new ProfileStore(userData, storage, "darwin");

    expect(store.add(FICTIONAL_COMPAT_A).ok).toBe(true);
    storage.decryptString.mockClear();

    storage.decryptString.mockImplementationOnce(() => {
      const renamed = other.rename({
        id: "compatible-1",
        alias: "失败时改名",
        expectedRevision: other.listForWindow().revision,
      });
      expect(renamed.ok).toBe(true);
      throw new Error(`RAW_KEYCHAIN_ERR:${FICTIONAL_COMPAT_A.apiKey}`);
    });

    const outcome = store.resolve("compatible-1");
    expect(outcome.profile).toBeNull();
    expect(outcome.reason).toBe("unavailable");
    expect(outcome.statusChanged).toBe(true);
    expect(outcome.change?.change).toBe("unavailable");
    expect(store.shellSnapshot().profileStates["compatible-1"]?.state).toBe("unavailable");
    expect(store.list()[0]?.configured).toBe(false);
    expect(JSON.stringify(outcome)).not.toContain("RAW_KEYCHAIN_ERR");
    expect(JSON.stringify(outcome)).not.toContain(FICTIONAL_COMPAT_A.apiKey);
  });
});
