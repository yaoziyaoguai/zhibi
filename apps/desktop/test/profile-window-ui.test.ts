import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  OFFICIAL_PROFILE_URLS,
  PROFILE_LIST_CHANNEL,
  PROFILE_RENAME_CHANNEL,
  PROFILE_SAVE_CHANNEL,
  PROFILE_SET_ENABLED_CHANNEL,
} from "../src/main/profile-policy.js";
import { ProfileStore } from "../src/main/profile-store.js";
import type { ProfileBridge } from "../src/preload/profile.js";
import {
  createProfileWindowController,
  getProfileStatusMeta,
  getProviderBadgeLabel,
} from "../src/profile/controller.js";
import { mountProfileView } from "../src/profile/view.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const desktopSrcDir = path.resolve(__dirname, "../src");

const tempDirs: string[] = [];

function makeUserData(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "zhibi-profile-ui-test-"));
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
  const prefix = Buffer.from("FAKE_UI_ENC:");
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

function bridgeFromStore(store: ProfileStore): ProfileBridge {
  return {
    list: async () => store.listForWindow(),
    save: async (input) => store.add(input),
    rename: async (input) => store.rename(input),
    setEnabled: async (input) => store.setEnabled(input),
  };
}

// 轻量无头 DOM 模拟：足以驱动 mountProfileView() 做真实 DOM 交互、事件与零明文遍历断言。
type Listener = (event: Record<string, unknown>) => void;

class MockElement {
  readonly tagName: string;
  id = "";
  className = "";
  readonly dataset: Record<string, string | undefined> = {};
  readonly attributes = new Map<string, string>();
  readonly children: MockElement[] = [];
  parent: MockElement | null = null;
  textContent = "";
  hidden = false;
  disabled = false;
  readOnly = false;
  value = "";
  type = "";
  placeholder = "";
  title = "";
  autocomplete = "";
  spellcheck = false;
  maxLength = 0;
  htmlFor = "";
  private readonly listeners = new Map<string, Set<Listener>>();
  private readonly ownerDoc: MockDocument;

  constructor(tagName: string, ownerDoc: MockDocument) {
    this.tagName = tagName.toLowerCase();
    this.ownerDoc = ownerDoc;
  }

  get valueAsNumber(): number {
    return this.value.trim() === "" ? Number.NaN : Number(this.value);
  }

  setAttribute(name: string, val: string): void {
    this.attributes.set(name, val);
    if (name === "id") this.id = val;
    if (name === "class") this.className = val;
  }

  getAttribute(name: string): string | null {
    return this.attributes.get(name) ?? null;
  }

  append(...nodes: MockElement[]): void {
    for (const node of nodes) {
      if (node.tagName === "#fragment") {
        this.append(...node.children.splice(0));
      } else {
        node.parent = this;
        this.children.push(node);
      }
    }
  }

  replaceChildren(...nodes: MockElement[]): void {
    for (const child of this.children) child.parent = null;
    this.children.length = 0;
    this.append(...nodes);
  }

  addEventListener(type: string, fn: Listener): void {
    let set = this.listeners.get(type);
    if (!set) {
      set = new Set();
      this.listeners.set(type, set);
    }
    set.add(fn);
  }

  removeEventListener(type: string, fn: Listener): void {
    this.listeners.get(type)?.delete(fn);
  }

  dispatchEvent(type: string, extra: Record<string, unknown> = {}): { defaultPrevented: boolean } {
    let defaultPrevented = false;
    let stopped = false;
    const event = {
      type,
      target: this,
      isComposing: false,
      preventDefault() {
        defaultPrevented = true;
      },
      stopPropagation() {
        stopped = true;
      },
      ...extra,
    };
    for (const fn of this.listeners.get(type) ?? []) {
      fn(event);
    }
    if (!stopped && extra.bubbles === true) {
      if (this.parent !== null) {
        this.parent.dispatchEvent(type, extra);
      } else {
        this.ownerDoc.dispatchEvent(type, extra);
      }
    }
    return { defaultPrevented };
  }

  focus(): void {
    this.ownerDoc.activeElement = this;
  }

  select(): void {
    this.focus();
  }

  matches(selector: string): boolean {
    if (selector.startsWith("#")) {
      return this.id === selector.slice(1);
    }
    const attrPattern = /\[([^=\]]+)(?:="([^"]*)")?\]/g;
    const attrs: Array<[string, string | undefined]> = [];
    let stripped = selector.replace(attrPattern, (_m, k: string, v: string | undefined) => {
      attrs.push([k, v]);
      return "";
    });
    const classParts = stripped.split(".");
    const tagPart = classParts[0]!;
    const requiredClasses = classParts.slice(1).filter(Boolean);
    if (tagPart && this.tagName !== tagPart.toLowerCase()) return false;
    const myClasses = new Set(this.className.split(/\s+/).filter(Boolean));
    for (const cls of requiredClasses) {
      if (!myClasses.has(cls)) return false;
    }
    for (const [k, v] of attrs) {
      const actual = k.startsWith("data-")
        ? this.dataset[k.slice(5).replace(/-([a-z])/g, (_m, ch: string) => ch.toUpperCase())]
        : this.getAttribute(k) ?? undefined;
      if (v === undefined) {
        if (actual === undefined) return false;
      } else if (actual !== v) {
        return false;
      }
    }
    return true;
  }

  querySelectorAll(selector: string): MockElement[] {
    const found: MockElement[] = [];
    const walk = (node: MockElement) => {
      for (const child of node.children) {
        if (child.matches(selector)) found.push(child);
        walk(child);
      }
    };
    walk(this);
    return found;
  }

  querySelector(selector: string): MockElement | null {
    return this.querySelectorAll(selector)[0] ?? null;
  }

  collectAllTextAndAttributes(): string {
    const parts: string[] = [
      this.textContent,
      this.value,
      this.placeholder,
      this.title,
      ...this.attributes.values(),
      ...Object.values(this.dataset).filter((v): v is string => v !== undefined),
    ];
    for (const child of this.children) {
      parts.push(child.collectAllTextAndAttributes());
    }
    return parts.join("\n");
  }
}

class MockDocument {
  readonly root: MockElement;
  activeElement: MockElement | null = null;
  private readonly listeners = new Map<string, Set<Listener>>();

  constructor() {
    this.root = new MockElement("body", this);
    const add = (tag: string, id: string, init?: Partial<MockElement>) => {
      const el = new MockElement(tag, this);
      el.id = id;
      if (init) Object.assign(el, init);
      this.root.append(el);
      return el;
    };
    add("section", "profile-corrupt-banner", { hidden: true });
    add("p", "profile-corrupt-detail");
    add("button", "profile-corrupt-refresh");
    add("span", "profile-count");
    add("button", "profile-refresh");
    add("p", "profile-list-notice", { hidden: true });
    add("div", "profile-loading", { hidden: true });
    add("div", "profile-empty", { hidden: true });
    add("ul", "profile-list");

    const form = add("form", "profile-form");
    const addToForm = (tag: string, id: string, init?: Partial<MockElement>) => {
      const el = new MockElement(tag, this);
      el.id = id;
      if (init) Object.assign(el, init);
      form.append(el);
      return el;
    };
    addToForm("input", "profile-alias");
    addToForm("p", "profile-alias-hint");
    addToForm("select", "profile-kind", { value: "openai" });
    addToForm("input", "profile-endpoint", { readOnly: true });
    addToForm("p", "profile-origin", { hidden: true });
    addToForm("input", "profile-model");
    addToForm("div", "profile-reasoning-row", { hidden: true });
    addToForm("select", "profile-reasoning", { value: "" });
    addToForm("input", "profile-key", { type: "password" });
    addToForm("input", "profile-context-window", { value: "32000" });
    addToForm("input", "profile-max-output-tokens", { value: "4096" });
    addToForm("p", "profile-status");
    addToForm("button", "profile-close");
    addToForm("button", "profile-save");
    addToForm("button", "profile-return");
  }

  createElement(tag: string): MockElement {
    return new MockElement(tag, this);
  }

  createDocumentFragment(): MockElement {
    return new MockElement("#fragment", this);
  }

  querySelector(selector: string): MockElement | null {
    return this.root.querySelector(selector);
  }

  addEventListener(type: string, fn: Listener): void {
    let set = this.listeners.get(type);
    if (!set) {
      set = new Set();
      this.listeners.set(type, set);
    }
    set.add(fn);
  }

  removeEventListener(type: string, fn: Listener): void {
    this.listeners.get(type)?.delete(fn);
  }

  dispatchEvent(type: string, extra: Record<string, unknown> = {}): void {
    const event = {
      type,
      isComposing: false,
      preventDefault() {},
      stopPropagation() {},
      ...extra,
    };
    for (const fn of this.listeners.get(type) ?? []) {
      fn(event);
    }
  }
}

const FICTIONAL_SECRET_1 = "sk-fictional-ui-secret-NEVER-LEAK-7777";
const FICTIONAL_SECRET_2 = "sk-fictional-ui-secret-NEVER-LEAK-8888";
const FICTIONAL_ENDPOINT_1 = "https://ui-alpha.example.test/v1";
const FICTIONAL_MODEL_1 = "zhibi-ui-alpha-model";

describe("profile-window UI controller: 完整无头交互、并发冲突与零明文", () => {
  it("保存档案刷新列表并清空密钥/模型/别名，保存并回到书稿成功关窗，失败停在原窗保留非敏感输入", async () => {
    const userData = makeUserData();
    const storage = createFakeStorage();
    const store = new ProfileStore(userData, storage, "darwin");
    const closeWindow = vi.fn();
    const ctrl = createProfileWindowController({
      bridge: bridgeFromStore(store),
      closeWindow,
    });

    await ctrl.load();
    expect(ctrl.getState().profiles).toEqual([]);
    expect(storage.decryptString).toHaveBeenCalledTimes(0);

    // 1. 保存失败场景（非法别名）：停在原窗、保留非敏感字段、清空密钥
    ctrl.setKind("compatible");
    ctrl.setEndpoint(FICTIONAL_ENDPOINT_1);
    ctrl.setModel(FICTIONAL_MODEL_1);
    ctrl.setAlias("非法\u202e控制符");
    ctrl.setApiKey(FICTIONAL_SECRET_1);

    // 即便正在输入密钥，公开状态也绝不包含明文密钥
    expect(JSON.stringify(ctrl.getState())).not.toContain(FICTIONAL_SECRET_1);
    expect(ctrl.getState().form.hasApiKey).toBe(true);

    const tokenBeforeInvalid = ctrl.getState().form.apiKeyClearToken;
    const badOutcome = await ctrl.submitCreate({ returnToBook: false });
    expect(badOutcome).toEqual({ ok: false, closed: false });
    expect(closeWindow).not.toHaveBeenCalled();
    expect(ctrl.getState().form.statusTone).toBe("error");
    expect(ctrl.getState().form.hasApiKey).toBe(false);
    expect(ctrl.getState().form.apiKeyClearToken).toBeGreaterThan(tokenBeforeInvalid);
    // 非敏感字段保留，避免作者重填
    expect(ctrl.getState().form.baseUrl).toBe(FICTIONAL_ENDPOINT_1);
    expect(ctrl.getState().form.model).toBe(FICTIONAL_MODEL_1);
    expect(ctrl.getState().form.alias).toBe("非法\u202e控制符");

    // 2. 切换服务或改地址立即清空密钥
    ctrl.setApiKey(FICTIONAL_SECRET_1);
    expect(ctrl.getState().form.hasApiKey).toBe(true);
    ctrl.setEndpoint("https://ui-alpha-2.example.test/v1");
    expect(ctrl.getState().form.hasApiKey).toBe(false);
    ctrl.setEndpoint(FICTIONAL_ENDPOINT_1);

    // 3. 「保存档案」成功：刷新列表、高亮新项、清空 alias/model/key、停在原窗
    ctrl.setAlias("  主力写章  ");
    ctrl.setApiKey(FICTIONAL_SECRET_1);
    const saveOutcome = await ctrl.submitCreate({ returnToBook: false });
    expect(saveOutcome).toEqual({ ok: true, closed: false, focusTarget: "alias" });
    expect(closeWindow).not.toHaveBeenCalled();
    expect(ctrl.getState().profiles).toHaveLength(1);
    expect(ctrl.getState().profiles[0]).toMatchObject({
      id: "compatible-1",
      kind: "compatible",
      displayName: "主力写章",
      defaultDisplayName: "兼容网关 1",
      state: "active",
      configured: true,
    });
    expect(ctrl.getState().highlightId).toBe("compatible-1");
    expect(ctrl.getState().form.model).toBe("");
    expect(ctrl.getState().form.alias).toBe("");
    expect(ctrl.getState().form.hasApiKey).toBe(false);
    expect(ctrl.getState().form.statusTone).toBe("success");

    // 4. 「保存并回到书稿」成功：关闭窗口且零明文滞留
    ctrl.setKind("openai");
    expect(ctrl.getState().form.baseUrl).toBe(OFFICIAL_PROFILE_URLS.openai);
    ctrl.setAlias("科幻推演");
    ctrl.setModel("gpt-fiction-2");
    ctrl.setApiKey(FICTIONAL_SECRET_2);
    const returnOutcome = await ctrl.submitCreate({ returnToBook: true });
    expect(returnOutcome).toEqual({ ok: true, closed: true });
    expect(closeWindow).toHaveBeenCalledTimes(1);
    expect(ctrl.getState().profiles).toHaveLength(2);
    expect(ctrl.getState().form.hasApiKey).toBe(false);

    // 全程零 safeStorage 解密，状态零明文
    expect(storage.decryptString).toHaveBeenCalledTimes(0);
    const stateJson = JSON.stringify(ctrl.getState());
    expect(stateJson).not.toContain(FICTIONAL_SECRET_1);
    expect(stateJson).not.toContain(FICTIONAL_SECRET_2);
    expect(stateJson).not.toContain(FICTIONAL_ENDPOINT_1);
    expect(stateJson).not.toContain(FICTIONAL_MODEL_1);
  });

  it("行内改名、Esc 分层退出、恢复默认名、可逆停用恢复与并发冲突保留表单输入", async () => {
    const userData = makeUserData();
    const storage = createFakeStorage();
    const store = new ProfileStore(userData, storage, "darwin");
    store.add({
      kind: "compatible",
      baseUrl: FICTIONAL_ENDPOINT_1,
      model: FICTIONAL_MODEL_1,
      apiKey: FICTIONAL_SECRET_1,
      contextWindow: 32000,
      maxOutputTokens: 4096,
      alias: "初版名字",
    });

    const closeWindow = vi.fn();
    const ctrl = createProfileWindowController({
      bridge: bridgeFromStore(store),
      closeWindow,
    });
    await ctrl.load();

    // 1. Esc 分层退出：改名态先取消改名不关窗；非改名态才关窗
    ctrl.startRename("compatible-1");
    expect(ctrl.getState().editingId).toBe("compatible-1");
    ctrl.setRenameValue("临时输入");
    expect(ctrl.handleEscape()).toBe("cancelled-rename");
    expect(ctrl.getState().editingId).toBeNull();
    expect(closeWindow).not.toHaveBeenCalled();

    expect(ctrl.handleEscape()).toBe("closed-window");
    expect(closeWindow).toHaveBeenCalledTimes(1);

    // 2. 改名、恢复默认名、可逆停用与恢复
    ctrl.startRename("compatible-1");
    ctrl.setRenameValue("  新主力  ");
    expect(await ctrl.submitRename("compatible-1")).toBe(true);
    expect(ctrl.getState().profiles[0]?.displayName).toBe("新主力");

    expect(await ctrl.resetAlias("compatible-1")).toBe(true);
    expect(ctrl.getState().profiles[0]?.alias).toBeNull();
    expect(ctrl.getState().profiles[0]?.displayName).toBe("兼容网关 1");

    expect(await ctrl.setEnabled("compatible-1", false)).toBe(true);
    expect(ctrl.getState().profiles[0]?.state).toBe("disabled");
    expect(ctrl.getState().profiles[0]?.configured).toBe(false);
    expect(getProfileStatusMeta("disabled").label).toBe("已停用");

    expect(await ctrl.setEnabled("compatible-1", true)).toBe(true);
    expect(ctrl.getState().profiles[0]?.state).toBe("active");
    expect(ctrl.getState().profiles[0]?.configured).toBe(true);
    expect(getProviderBadgeLabel("compatible")).toBe("兼容网关");

    // 3. 并发 revision 冲突：先填好右侧未提交输入，外部推进版本后再触发停用
    ctrl.setKind("openai");
    ctrl.setAlias("右侧草稿别名");
    ctrl.setModel("draft-model-unsaved");
    const externalStore = new ProfileStore(userData, storage, "darwin");
    const extRev = externalStore.listForWindow().revision;
    expect(externalStore.rename({ id: "compatible-1", alias: "外部先改", expectedRevision: extRev }).ok).toBe(true);

    expect(await ctrl.setEnabled("compatible-1", false)).toBe(false);
    expect(ctrl.getState().listNotice?.tone).toBe("warn");
    expect(ctrl.getState().profiles[0]?.displayName).toBe("外部先改");
    // 右侧未提交非敏感表单输入完整保留
    expect(ctrl.getState().form.alias).toBe("右侧草稿别名");
    expect(ctrl.getState().form.model).toBe("draft-model-unsaved");
    expect(storage.decryptString).toHaveBeenCalledTimes(0);
  });

  it("元数据损坏时展示错误横幅并阻断保存/改名", async () => {
    const userData = makeUserData();
    const storage = createFakeStorage();
    const store = new ProfileStore(userData, storage, "darwin");
    store.add({
      kind: "openai",
      baseUrl: OFFICIAL_PROFILE_URLS.openai,
      model: "gpt-fiction-corrupt",
      apiKey: FICTIONAL_SECRET_1,
      contextWindow: 32000,
      maxOutputTokens: 4096,
      alias: "正常名",
    });
    fs.writeFileSync(path.join(userData, "model-profiles-v1", "profiles-meta.v1.json"), "{corrupt!", "utf8");

    const closeWindow = vi.fn();
    const ctrl = createProfileWindowController({
      bridge: bridgeFromStore(store),
      closeWindow,
    });
    await ctrl.load();

    expect(ctrl.getState().metaCorrupt).toBe(true);
    expect(ctrl.getState().metaError).toBeTruthy();
    expect(ctrl.getState().profiles[0]?.state).toBe("corrupt");

    // 损坏态尝试新建应被拒绝并停在原窗
    ctrl.setModel("gpt-new");
    ctrl.setApiKey(FICTIONAL_SECRET_2);
    const res = await ctrl.submitCreate({ returnToBook: true });
    expect(res).toEqual({ ok: false, closed: false });
    expect(closeWindow).not.toHaveBeenCalled();
    expect(ctrl.getState().form.statusTone).toBe("error");
    expect(ctrl.getState().form.hasApiKey).toBe(false);
  });
});

describe("profile-window DOM 视图（mountProfileView）无头交互与零明文检查", () => {
  it("渲染服务类别、非敏感显示名与状态，支持行内改名 Esc 不关窗、无删除按钮、提交同步清密钥且 DOM 零明文", async () => {
    const userData = makeUserData();
    const storage = createFakeStorage();
    const store = new ProfileStore(userData, storage, "darwin");
    store.add({
      kind: "compatible",
      baseUrl: FICTIONAL_ENDPOINT_1,
      model: FICTIONAL_MODEL_1,
      apiKey: FICTIONAL_SECRET_1,
      contextWindow: 32000,
      maxOutputTokens: 4096,
      alias: "星港一号",
    });

    const doc = new MockDocument();
    const closeWindow = vi.fn();
    let resolveDelayedSave: (() => void) | null = null;
    const realBridge = bridgeFromStore(store);
    const delayedBridge: ProfileBridge = {
      ...realBridge,
      save: async (input) => {
        await new Promise<void>((resolve) => {
          resolveDelayedSave = resolve;
        });
        return realBridge.save(input);
      },
    };

    const mounted = mountProfileView(doc as unknown as Document, delayedBridge, closeWindow);
    try {
      await vi.waitFor(() => {
        expect(doc.querySelector("#profile-list")!.children.length).toBe(1);
      });

      const listEl = doc.querySelector("#profile-list")!;
      const card = listEl.children[0]!;
      expect(card.dataset.profileId).toBe("compatible-1");
      expect(card.dataset.state).toBe("active");
      expect(card.querySelector(".provider-badge")?.textContent).toBe("兼容网关");
      expect(card.querySelector(".profile-name")?.textContent).toBe("星港一号");
      expect(card.querySelector(".profile-default-name")?.textContent).toContain("兼容网关 1");
      const statusPillText = card.querySelector(".status-pill")?.collectAllTextAndAttributes() ?? "";
      expect(statusPillText).toContain("已启用");
      expect(statusPillText).not.toMatch(/可用|已验证/u);
      const activeNote = card.querySelector(".card-note")?.textContent ?? "";
      expect(activeNote).toContain("将在实际发送时核验本机凭据与连接");
      expect(activeNote).not.toMatch(/可用|已验证/u);

      // 无删除按钮
      const allButtons = doc.root.querySelectorAll("button");
      for (const btn of allButtons) {
        expect(btn.textContent).not.toContain("删除");
        expect(btn.dataset.action ?? "").not.toContain("delete");
      }

      // 点击改名 -> 打开行内编辑器 -> Esc 仅取消改名不关窗（IME 组字态不拦截）
      const renameBtn = card.querySelector('button[data-action="rename"]')!;
      renameBtn.dispatchEvent("click");
      const renameInput = listEl.querySelector("#rename-input-compatible-1")!;
      expect(renameInput).not.toBeNull();
      expect(doc.activeElement).toBe(renameInput);

      // 中文组字期间按 Esc 不退出改名也不关窗
      renameInput.dispatchEvent("keydown", { key: "Escape", isComposing: true, bubbles: true });
      expect(mounted.controller.getState().editingId).toBe("compatible-1");
      expect(closeWindow).not.toHaveBeenCalled();

      // 非组字态按 Esc 仅取消改名，不关闭窗口
      renameInput.dispatchEvent("keydown", { key: "Escape", isComposing: false, bubbles: true });
      expect(mounted.controller.getState().editingId).toBeNull();
      expect(closeWindow).not.toHaveBeenCalled();

      // 退出改名态后按 Esc 才关闭窗口
      doc.dispatchEvent("keydown", { key: "Escape", isComposing: false });
      expect(closeWindow).toHaveBeenCalledTimes(1);

      // 点击「停用」-> 状态变为「已停用」且按钮变为「恢复」
      const toggleBtn = listEl.querySelector('button[data-action="toggle-enabled"]')!;
      expect(toggleBtn.textContent).toBe("停用");
      toggleBtn.dispatchEvent("click");
      await vi.waitFor(() => {
        expect(listEl.children[0]?.dataset.state).toBe("disabled");
      });
      const restoreBtn = listEl.querySelector('button[data-action="toggle-enabled"]')!;
      expect(restoreBtn.textContent).toBe("恢复");

      // 提交表单时：在 bridge.save() 尚未返回前，#profile-key.value 必须已同步清空（m15-window.ts:232 契约）
      const kindEl = doc.querySelector("#profile-kind")!;
      const modelEl = doc.querySelector("#profile-model")!;
      const keyEl = doc.querySelector("#profile-key")!;
      const formEl = doc.querySelector("#profile-form")!;
      const saveBtn = doc.querySelector("#profile-save")!;
      kindEl.value = "openai";
      kindEl.dispatchEvent("change");
      modelEl.value = "gpt-sync-clear";
      modelEl.dispatchEvent("input");
      keyEl.value = FICTIONAL_SECRET_2;
      keyEl.dispatchEvent("input");

      formEl.dispatchEvent("submit", { submitter: saveBtn });
      expect(keyEl.value).toBe(""); // 同步清空！

      resolveDelayedSave!();
      await vi.waitFor(() => {
        expect(listEl.children.length).toBe(2);
      });

      // 全 DOM 树零明文密钥；左侧列表零端点与模型 ID
      const fullDomDump = doc.root.collectAllTextAndAttributes();
      expect(fullDomDump).not.toContain(FICTIONAL_SECRET_1);
      expect(fullDomDump).not.toContain(FICTIONAL_SECRET_2);

      const listDomDump = listEl.collectAllTextAndAttributes();
      expect(listDomDump).not.toContain(FICTIONAL_ENDPOINT_1);
      expect(listDomDump).not.toContain(FICTIONAL_MODEL_1);
      expect(listDomDump).not.toContain("gpt-sync-clear");
    } finally {
      mounted.destroy();
    }
  });

  it("ZB-06 状态文案正反例：列表加载零解密，启用态标「已启用」不暗示已验证，解密失败后显示可行动「不可用」且不泄露系统异常", async () => {
    // 1. 纯状态元信息核对
    const activeMeta = getProfileStatusMeta("active");
    expect(activeMeta.label).toBe("已启用");
    expect(activeMeta.tone).toBe("ok");
    expect(activeMeta.note).toBeTruthy();
    expect(activeMeta.note).toContain("实际发送时核验本机凭据");
    expect(`${activeMeta.label} ${activeMeta.note}`).not.toMatch(/可用|已验证/u);

    const unavailableMeta = getProfileStatusMeta("unavailable");
    expect(unavailableMeta.label).toBe("不可用");
    expect(unavailableMeta.tone).toBe("conflict");
    expect(unavailableMeta.note).toContain("不同构建或系统钥匙串已变更");
    expect(unavailableMeta.note).toContain("请新建并重新保存一份档案");
    expect(unavailableMeta.note).not.toMatch(/Error:|Exception|\/Users\/|\/var\/|keychain\.db/i);

    expect(getProfileStatusMeta("disabled").label).toBe("已停用");
    expect(getProfileStatusMeta("corrupt").label).toBe("元数据异常");

    // 2. 正例（未解密前置状态）：即使本机密文来自其他构建导致解密会抛错，列表加载也不得提前解密，且仅标「已启用」
    const userData = makeUserData();
    const storage = createFakeStorage();
    const store = new ProfileStore(userData, storage, "darwin");
    store.add({
      kind: "compatible",
      baseUrl: FICTIONAL_ENDPOINT_1,
      model: FICTIONAL_MODEL_1,
      apiKey: FICTIONAL_SECRET_1,
      contextWindow: 32000,
      maxOutputTokens: 4096,
      alias: "跨构建样本",
    });

    const rawOsError = "OSStatus -25300 /Users/author/Library/Keychains/login.keychain-db";
    storage.decryptString.mockImplementation(() => {
      throw new Error(rawOsError);
    });

    const doc = new MockDocument();
    const mounted = mountProfileView(doc as unknown as Document, bridgeFromStore(store), vi.fn());
    try {
      await vi.waitFor(() => {
        expect(doc.querySelector("#profile-list")!.children.length).toBe(1);
      });
      // 列表与渲染严禁触发 safeStorage 解密
      expect(storage.decryptString).toHaveBeenCalledTimes(0);

      const listEl = doc.querySelector("#profile-list")!;
      const activeCard = listEl.children[0]!;
      expect(activeCard.dataset.state).toBe("active");
      const activePill = activeCard.querySelector(".status-pill")?.collectAllTextAndAttributes() ?? "";
      expect(activePill).toContain("已启用");
      expect(activePill).not.toMatch(/可用|已验证/u);
      const activeCardNote = activeCard.querySelector(".card-note");
      expect(activeCardNote?.dataset.tone).toBe("ok");
      expect(activeCardNote?.textContent).toContain("实际发送时核验本机凭据");
      expect(activeCardNote?.textContent).not.toMatch(/可用|已验证/u);

      // 3. 反例（实际发送触发解密失败后）：状态变为「不可用」，给出重存引导，列表刷新仍不重复解密且零系统异常/路径/密钥泄露
      const resolved = store.resolve("compatible-1");
      expect(resolved.profile).toBeNull();
      expect(resolved.reason).toBe("unavailable");
      expect(storage.decryptString).toHaveBeenCalledTimes(1);

      await mounted.controller.load();
      expect(storage.decryptString).toHaveBeenCalledTimes(1);

      const unavailableCard = listEl.children[0]!;
      expect(unavailableCard.dataset.state).toBe("unavailable");
      expect(unavailableCard.querySelector(".status-pill")?.collectAllTextAndAttributes()).toContain("不可用");
      const conflictNote = unavailableCard.querySelector(".card-note");
      expect(conflictNote?.dataset.tone).toBe("conflict");
      expect(conflictNote?.textContent).toContain("不同构建或系统钥匙串已变更");
      expect(conflictNote?.textContent).toContain("请新建并重新保存一份档案");

      const fullDom = doc.root.collectAllTextAndAttributes();
      expect(fullDom).not.toContain(rawOsError);
      expect(fullDom).not.toContain("login.keychain-db");
      expect(fullDom).not.toContain(FICTIONAL_SECRET_1);
    } finally {
      mounted.destroy();
    }
  });
});

describe("隔离模型档案窗安全与通道边界源码核查", () => {
  it("profile-window.ts 强制隔离会话、内容保护、无 devTools、防导航与 isFromLocalWindow 校验全部 4 通道", () => {
    const src = fs.readFileSync(path.join(desktopSrcDir, "main/profile-window.ts"), "utf8");
    expect(src).toContain('session.fromPartition("zhibi-model-profile", { cache: false })');
    expect(src).toContain("setContentProtection(true)");
    expect(src).toContain("preventLocalWindowNavigation(window)");
    expect(src).toContain("sandbox: true");
    expect(src).toContain("contextIsolation: true");
    expect(src).toContain("nodeIntegration: false");
    expect(src).toContain("webSecurity: true");
    expect(src).toContain("spellcheck: false");
    expect(src).toContain("devTools: false");
    expect(src).toContain("setPermissionCheckHandler(() => false)");
    expect(src).toContain("setPermissionRequestHandler(");

    // 所有 4 个通道均注册在 window.webContents.ipc.handle，而非 ipcMain.handle
    expect(src).not.toMatch(/\bipcMain\.handle\b/);
    for (const sym of [
      "PROFILE_LIST_CHANNEL",
      "PROFILE_SAVE_CHANNEL",
      "PROFILE_RENAME_CHANNEL",
      "PROFILE_SET_ENABLED_CHANNEL",
    ]) {
      expect(src).toContain(`window.webContents.ipc.handle(${sym}`);
    }
    const localChecks = src.match(/isFromLocalWindow\(event,\s*window,\s*pageUrl\)/g) ?? [];
    expect(localChecks.length).toBeGreaterThanOrEqual(4);
  });

  it("profile/index.html 维持严格 CSP 且零内联脚本、零内联样式、零删除按钮", () => {
    const html = fs.readFileSync(path.join(desktopSrcDir, "profile/index.html"), "utf8");
    expect(html).toContain(
      "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'none'; base-uri 'none'; form-action 'none'; frame-src 'none'",
    );
    expect(html).not.toMatch(/<style\b/i);
    expect(html).not.toMatch(/<script(?![^>]*\bsrc=)/i);
    expect(html).not.toMatch(/\son[a-z]+\s*=/i);
    // 静态 HTML 允许“不会删除本机加密密钥”安抚文案，但绝不允许存在删除按钮或 delete 动作。
    expect(html).not.toMatch(/<button\b[^>]*>[^<]*(?:删除|delete)/i);
    expect(html).not.toMatch(/data-action\s*=\s*"[^"]*delete/i);
  });

  it("preload/profile.ts 仅暴露 4 个档案方法，写作窗 main/index.ts 与 preload/index.ts 未注册任何档案读写通道", () => {
    const profilePreload = fs.readFileSync(path.join(desktopSrcDir, "preload/profile.ts"), "utf8");
    expect(profilePreload).toContain('exposeInMainWorld("zhibiProfile"');
    expect(profilePreload).not.toContain("zhibiShell");
    expect(profilePreload).not.toMatch(/delete/i);

    const writingPreload = fs.readFileSync(path.join(desktopSrcDir, "preload/index.ts"), "utf8");
    const mainIndex = fs.readFileSync(path.join(desktopSrcDir, "main/index.ts"), "utf8");
    for (const ch of [
      PROFILE_LIST_CHANNEL,
      PROFILE_SAVE_CHANNEL,
      PROFILE_RENAME_CHANNEL,
      PROFILE_SET_ENABLED_CHANNEL,
    ]) {
      expect(writingPreload).not.toContain(ch);
      expect(mainIndex).not.toContain(ch);
    }
  });
});
