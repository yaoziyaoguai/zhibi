import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import { OFFICIAL_PROFILE_URLS, OPENAI_MAX_MODEL } from "../src/main/profile-policy.js";
import { ProfileStore } from "../src/main/profile-store.js";
import type { ProfileBridge } from "../src/preload/profile.js";
import {
  createProfileWindowController,
  DEFAULT_PROFILE_CONTEXT_WINDOW,
  DEFAULT_PROFILE_MAX_OUTPUT_TOKENS,
  findModelSuggestion,
  getModelSuggestions,
} from "../src/profile/controller.js";
import { mountProfileView } from "../src/profile/view.js";
import { DEFAULT_CLOUD_MODEL_PROFILES } from "../src/shared/presets.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const profileSrcDir = path.resolve(__dirname, "../src/profile");

const tempDirs: string[] = [];

function makeUserData(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "zhibi-profile-suggest-test-"));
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
  const prefix = Buffer.from("FAKE_SUGGEST_ENC:");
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

  removeAttribute(name: string): void {
    this.attributes.delete(name);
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

  dispatchEvent(type: string, extra: Record<string, unknown> = {}): { defaultPrevented: boolean; stopped: boolean } {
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
    return { defaultPrevented, stopped };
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
    const stripped = selector.replace(attrPattern, (_m, k: string, v: string | undefined) => {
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
    addToForm("div", "profile-model-suggestions");
    addToForm("p", "profile-model-hint");
    addToForm("div", "profile-reasoning-row", { hidden: true });
    addToForm("select", "profile-reasoning", { value: "" });
    addToForm("input", "profile-key", { type: "password" });
    addToForm("span", "profile-limits-summary", { textContent: "128,000 / 4,096" });
    addToForm("input", "profile-context-window", { value: "128000" });
    addToForm("input", "profile-max-output-tokens", { value: "4096" });
    addToForm("p", "profile-limits-hint");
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

const SYNTHETIC_KEY_A = "sk-synthetic-suggest-never-leak-1111";
const SYNTHETIC_KEY_B = "sk-synthetic-suggest-never-leak-2222";
const SYNTHETIC_GATEWAY = "https://compat-suggest.example.test/v1";

describe("模型 ID 候选目录与默认值契约", () => {
  it("按服务商来源自仓库 presets.ts 与已有示例，排除占位符，不臆造模型", () => {
    const openaiIds = getModelSuggestions("openai").map((item) => item.id);
    const anthropicIds = getModelSuggestions("anthropic").map((item) => item.id);
    const compatibleIds = getModelSuggestions("compatible").map((item) => item.id);

    expect(openaiIds).toEqual(["gpt-4.1", OPENAI_MAX_MODEL]);

    const presetAnthropicIds = DEFAULT_CLOUD_MODEL_PROFILES
      .filter((spec) => spec.api === "anthropic-messages")
      .map((spec) => spec.modelId);
    expect(anthropicIds.slice(0, presetAnthropicIds.length)).toEqual(presetAnthropicIds);
    expect(anthropicIds).toContain("claude-sonnet-4-5");

    const presetCompatibleIds = DEFAULT_CLOUD_MODEL_PROFILES
      .filter((spec) => spec.api === "openai-completions" && !spec.modelId.includes("replace-with"))
      .map((spec) => spec.modelId);
    expect(compatibleIds).toEqual(presetCompatibleIds);
    expect(compatibleIds).not.toContain("ep-replace-with-endpoint-id");

    // 精确校验来自 presets.ts 的令牌上限透传
    expect(findModelSuggestion("anthropic", "claude-sonnet-5-5")).toMatchObject({
      contextWindow: 200_000,
      maxOutputTokens: 8192,
      source: "preset",
    });
    expect(findModelSuggestion("compatible", "deepseek-flash")).toMatchObject({
      baseUrl: "https://api.deepseek.com/v1",
      contextWindow: 128_000,
      maxOutputTokens: 32_768,
      source: "preset",
    });
    expect(findModelSuggestion("compatible", "deepseek-reasoner")).toMatchObject({
      baseUrl: "https://api.deepseek.com/v1",
      contextWindow: 64_000,
      maxOutputTokens: 32_768,
      source: "preset",
    });
    expect(findModelSuggestion("openai", "")).toBeNull();
    expect(findModelSuggestion("openai", "claude-sonnet-5-5")).toBeNull();
  });

  it("无预设新建默认上下文 128000，支持自由输入与手动覆写，切换服务商/空模型正确回落，不改动既有档案与密钥策略", async () => {
    const userData = makeUserData();
    const storage = createFakeStorage();
    const store = new ProfileStore(userData, storage, "darwin");

    // 预置一份旧档案（使用旧默认 32000 与真实自定义模型 ID）
    const existingRes = store.add({
      kind: "compatible",
      baseUrl: SYNTHETIC_GATEWAY,
      model: "legacy/custom-writer-v1",
      apiKey: SYNTHETIC_KEY_A,
      contextWindow: 32_000,
      maxOutputTokens: 4096,
      alias: "旧版主力",
    });
    expect(existingRes.ok).toBe(true);

    const ctrl = createProfileWindowController({
      bridge: bridgeFromStore(store),
      closeWindow: vi.fn(),
    });
    await ctrl.load();

    // 1. 初始无预设默认 128000 / 4096
    expect(DEFAULT_PROFILE_CONTEXT_WINDOW).toBe(128_000);
    expect(DEFAULT_PROFILE_MAX_OUTPUT_TOKENS).toBe(4096);
    expect(ctrl.getState().form.contextWindow).toBe(128_000);
    expect(ctrl.getState().form.maxOutputTokens).toBe(4096);
    expect(ctrl.getState().form.matchedSuggestionId).toBeNull();
    expect(ctrl.getState().form.modelHint).toContain("不代表实时可用");

    // 2. 选中 OpenAI 示例 gpt-6.2-sol 展示 MAX 推理选项，保持默认 128000
    ctrl.selectModelSuggestion(OPENAI_MAX_MODEL);
    expect(ctrl.getState().form.showReasoning).toBe(true);
    expect(ctrl.getState().form.contextWindow).toBe(128_000);
    ctrl.setReasoningEffort("max");
    expect(ctrl.getState().form.reasoningEffort).toBe("max");

    // 3. 切到 Anthropic：清空密钥、reasoningEffort 与从 OpenAI 芯片选入的模型 ID；选中 presets.ts 模型自动匹配 200000 / 8192
    ctrl.setApiKey(SYNTHETIC_KEY_B);
    expect(ctrl.getState().form.hasApiKey).toBe(true);
    ctrl.setKind("anthropic");
    expect(ctrl.getState().form.hasApiKey).toBe(false);
    expect(ctrl.getState().form.baseUrl).toBe(OFFICIAL_PROFILE_URLS.anthropic);
    expect(ctrl.getState().form.model).toBe("");
    expect(ctrl.getState().form.showReasoning).toBe(false);
    expect(ctrl.getState().form.reasoningEffort).toBe("");
    expect(ctrl.getState().form.matchedSuggestionId).toBeNull();

    ctrl.selectModelSuggestion("claude-sonnet-5-5");
    expect(ctrl.getState().form.matchedSuggestionId).toBe("claude-sonnet-5-5");
    expect(ctrl.getState().form.contextWindow).toBe(200_000);
    expect(ctrl.getState().form.maxOutputTokens).toBe(8192);

    // 3b. 切回 OpenAI 后，从 Anthropic 芯片点选的模型清空且令牌上限回落 128000 / 4096；
    //     但手工输入 claude-sonnet-4-6 再切到 Anthropic 时完整保留并自动匹配预设
    ctrl.setKind("openai");
    expect(ctrl.getState().form.model).toBe("");
    expect(ctrl.getState().form.contextWindow).toBe(128_000);
    expect(ctrl.getState().form.maxOutputTokens).toBe(4096);
    ctrl.setModel("claude-sonnet-4-6");
    ctrl.setKind("anthropic");
    expect(ctrl.getState().form.model).toBe("claude-sonnet-4-6");
    expect(ctrl.getState().form.matchedSuggestionId).toBe("claude-sonnet-4-6");
    expect(ctrl.getState().form.contextWindow).toBe(200_000);
    expect(ctrl.getState().form.maxOutputTokens).toBe(8192);

    // 4. 清空模型后回落 128000 / 4096，且空模型提交仍按原策略拒绝
    ctrl.setModel("");
    expect(ctrl.getState().form.matchedSuggestionId).toBeNull();
    expect(ctrl.getState().form.contextWindow).toBe(128_000);
    expect(ctrl.getState().form.maxOutputTokens).toBe(4096);
    ctrl.setApiKey(SYNTHETIC_KEY_B);
    const emptySubmit = await ctrl.submitCreate({ returnToBook: false });
    expect(emptySubmit.ok).toBe(false);
    expect(ctrl.getState().form.statusTone).toBe("error");
    expect(ctrl.getState().form.hasApiKey).toBe(false);

    // 5. 切到兼容网关：提示“以所用网关为准”，点选候选不覆盖已填地址，不清空密钥
    ctrl.setKind("compatible");
    expect(ctrl.getState().form.modelHint).toContain("以所用网关为准");
    expect(ctrl.getState().form.limitsHint).toContain("以所用网关为准");
    ctrl.setEndpoint(SYNTHETIC_GATEWAY);
    ctrl.setApiKey(SYNTHETIC_KEY_B);
    ctrl.selectModelSuggestion("deepseek-reasoner");
    expect(ctrl.getState().form.baseUrl).toBe(SYNTHETIC_GATEWAY);
    expect(ctrl.getState().form.hasApiKey).toBe(true);
    expect(ctrl.getState().form.contextWindow).toBe(64_000);
    expect(ctrl.getState().form.maxOutputTokens).toBe(32_768);

    // 6. 自由输入任意自定义模型 ID 回落默认 128000，再手动覆写为 96000 并保存
    ctrl.setModel("my-gateway/novel-free-id");
    expect(ctrl.getState().form.matchedSuggestionId).toBeNull();
    expect(ctrl.getState().form.contextWindow).toBe(128_000);
    expect(ctrl.getState().form.maxOutputTokens).toBe(4096);

    ctrl.setContextWindow(96_000);
    ctrl.setMaxOutputTokens(6000);
    // 手动覆写后即使再次点击预设也不得覆盖作者设定
    ctrl.selectModelSuggestion("deepseek-reasoner");
    expect(ctrl.getState().form.contextWindow).toBe(96_000);
    expect(ctrl.getState().form.maxOutputTokens).toBe(6000);

    ctrl.setModel("my-gateway/novel-free-id");
    ctrl.setAlias("自定义自由模型");
    const saved = await ctrl.submitCreate({ returnToBook: false });
    expect(saved.ok).toBe(true);

    // 保存后下一条新表单回到 128000 / 4096 默认值
    expect(ctrl.getState().form.contextWindow).toBe(128_000);
    expect(ctrl.getState().form.maxOutputTokens).toBe(4096);
    expect(ctrl.getState().form.limitsOverridden).toBe(false);

    // 核对新旧两份档案的真实持久化值：旧档案 32000 丝毫未变，新档案保存作者覆写值
    const resolvedLegacy = store.resolve("compatible-1");
    expect(resolvedLegacy.profile).toMatchObject({
      model: "legacy/custom-writer-v1",
      contextWindow: 32_000,
      maxOutputTokens: 4096,
    });
    const resolvedNew = store.resolve("compatible-2");
    expect(resolvedNew.profile).toMatchObject({
      model: "my-gateway/novel-free-id",
      contextWindow: 96_000,
      maxOutputTokens: 6000,
    });
  });

  it("兼容网关空白端点点选 deepseek-flash 自动填入官方地址与 128000 / 32768，手工填写网关后点芯片不覆盖", async () => {
    const userData = makeUserData();
    const storage = createFakeStorage();
    const store = new ProfileStore(userData, storage, "darwin");
    const ctrl = createProfileWindowController({
      bridge: bridgeFromStore(store),
      closeWindow: vi.fn(),
    });
    await ctrl.load();

    // 1. 切到 compatible（此时端点为空）-> 点选 deepseek-flash 自动填入官方地址、origin 与令牌上限
    ctrl.setKind("compatible");
    expect(ctrl.getState().form.baseUrl).toBe("");
    expect(ctrl.getState().form.originValid).toBe(false);

    ctrl.selectModelSuggestion("deepseek-flash");
    expect(ctrl.getState().form.baseUrl).toBe("https://api.deepseek.com/v1");
    expect(ctrl.getState().form.originText).toBe("目标来源：https://api.deepseek.com");
    expect(ctrl.getState().form.originValid).toBe(true);
    expect(ctrl.getState().form.contextWindow).toBe(128_000);
    expect(ctrl.getState().form.maxOutputTokens).toBe(32_768);

    // 2. 端点仍来自建议芯片时，切换点选另一预设芯片会同步切换对应官方端点，并避免跨端点串投密钥
    ctrl.setApiKey(SYNTHETIC_KEY_A);
    expect(ctrl.getState().form.hasApiKey).toBe(true);
    ctrl.selectModelSuggestion("deepseek-ai/DeepSeek-V3");
    expect(ctrl.getState().form.baseUrl).toBe("https://api.siliconflow.cn/v1");
    expect(ctrl.getState().form.originText).toBe("目标来源：https://api.siliconflow.cn");
    expect(ctrl.getState().form.originValid).toBe(true);
    expect(ctrl.getState().form.hasApiKey).toBe(false);

    // 3. 手工填写自建中转网关后再点选芯片：绝不覆盖手工地址，也不清空密钥
    ctrl.setEndpoint(SYNTHETIC_GATEWAY);
    ctrl.setApiKey(SYNTHETIC_KEY_B);
    ctrl.selectModelSuggestion("deepseek-flash");
    expect(ctrl.getState().form.baseUrl).toBe(SYNTHETIC_GATEWAY);
    expect(ctrl.getState().form.originText).toBe("目标来源：https://compat-suggest.example.test");
    expect(ctrl.getState().form.originValid).toBe(true);
    expect(ctrl.getState().form.contextWindow).toBe(128_000);
    expect(ctrl.getState().form.maxOutputTokens).toBe(32_768);
    expect(ctrl.getState().form.hasApiKey).toBe(true);
  });
});

describe("模型名称真实点击与键盘选择（mountProfileView）", () => {
  it("支持芯片点击、输入框上下键+回车选中、Esc 分层退出、IME 不抢键与零明文", async () => {
    const userData = makeUserData();
    const storage = createFakeStorage();
    const store = new ProfileStore(userData, storage, "darwin");
    const doc = new MockDocument();
    const closeWindow = vi.fn();

    const mounted = mountProfileView(doc as unknown as Document, bridgeFromStore(store), closeWindow);
    try {
      await vi.waitFor(() => {
        expect(mounted.controller.getState().loading).toBe(false);
      });

      const kindEl = doc.querySelector("#profile-kind")!;
      const modelEl = doc.querySelector("#profile-model")!;
      const suggestionsEl = doc.querySelector("#profile-model-suggestions")!;
      const contextEl = doc.querySelector("#profile-context-window")!;
      const maxOutEl = doc.querySelector("#profile-max-output-tokens")!;
      const summaryEl = doc.querySelector("#profile-limits-summary")!;
      const keyEl = doc.querySelector("#profile-key")!;
      const formEl = doc.querySelector("#profile-form")!;
      const saveBtn = doc.querySelector("#profile-save")!;

      // 1. 初始 OpenAI 候选芯片渲染
      const initialChips = suggestionsEl.querySelectorAll('button[data-testid="profile-model-suggestion"]');
      expect(initialChips.map((btn) => btn.dataset.modelId)).toEqual(["gpt-4.1", OPENAI_MAX_MODEL]);
      expect(contextEl.value).toBe("128000");
      expect(summaryEl.textContent).toBe("128,000 / 4,096");

      // 2. 键盘：在模型输入框按 ArrowDown -> 高亮第一项，Enter 选中且阻止提交
      const down1 = modelEl.dispatchEvent("keydown", { key: "ArrowDown" });
      expect(down1.defaultPrevented).toBe(true);
      expect(initialChips[0]!.dataset.highlighted).toBe("true");
      expect(modelEl.getAttribute("aria-activedescendant")).toBe(initialChips[0]!.id);

      // 中文组字态下不拦截 ArrowDown / Enter / Escape
      const composingKey = modelEl.dispatchEvent("keydown", { key: "Enter", isComposing: true });
      expect(composingKey.defaultPrevented).toBe(false);
      expect(modelEl.value).toBe("");

      // 按 ArrowDown 到第二项 gpt-6.2-sol，按 Enter 确认
      modelEl.dispatchEvent("keydown", { key: "ArrowDown" });
      expect(initialChips[1]!.dataset.highlighted).toBe("true");
      const enterCommit = modelEl.dispatchEvent("keydown", { key: "Enter" });
      expect(enterCommit.defaultPrevented).toBe(true);
      expect(modelEl.value).toBe(OPENAI_MAX_MODEL);
      expect(initialChips[1]!.getAttribute("aria-selected")).toBe("true");
      expect(doc.querySelector("#profile-reasoning-row")!.hidden).toBe(false);

      // 高亮态按 Esc 仅取消候选高亮，不关窗
      modelEl.dispatchEvent("keydown", { key: "ArrowDown" });
      expect(initialChips[0]!.dataset.highlighted).toBe("true");
      const escHighlight = modelEl.dispatchEvent("keydown", { key: "Escape", bubbles: true });
      expect(escHighlight.defaultPrevented).toBe(true);
      expect(escHighlight.stopped).toBe(true);
      expect(initialChips[0]!.dataset.highlighted).toBe("false");
      expect(closeWindow).not.toHaveBeenCalled();

      // 3. 切到 Anthropic：芯片切换，真实点击 claude-sonnet-5-5 自动同步上下文 200000 / 8192
      kindEl.value = "anthropic";
      kindEl.dispatchEvent("change");
      const anthropicChips = suggestionsEl.querySelectorAll('button[data-testid="profile-model-suggestion"]');
      expect(anthropicChips.map((btn) => btn.dataset.modelId)).toContain("claude-sonnet-5-5");

      // 在芯片上用 ArrowRight 移焦点，按 Esc 回到输入框不关窗
      anthropicChips[0]!.focus();
      anthropicChips[0]!.dispatchEvent("keydown", { key: "ArrowRight" });
      expect(doc.activeElement).toBe(anthropicChips[1]);
      anthropicChips[1]!.dispatchEvent("keydown", { key: "Escape", bubbles: true });
      expect(doc.activeElement).toBe(modelEl);
      expect(closeWindow).not.toHaveBeenCalled();

      // 点击第一枚芯片（claude-sonnet-5-5）
      anthropicChips[0]!.dispatchEvent("click");
      expect(modelEl.value).toBe("claude-sonnet-5-5");
      expect(contextEl.value).toBe("200000");
      expect(maxOutEl.value).toBe("8192");
      expect(summaryEl.textContent).toBe("200,000 / 8,192");
      expect(anthropicChips[0]!.getAttribute("aria-selected")).toBe("true");

      // 4. 提交保存：未手动修改的预设值与密钥安全清空均生效，DOM 零明文
      keyEl.value = SYNTHETIC_KEY_A;
      keyEl.dispatchEvent("input");
      formEl.dispatchEvent("submit", { submitter: saveBtn });
      expect(keyEl.value).toBe("");

      await vi.waitFor(() => {
        expect(doc.querySelector("#profile-list")!.children.length).toBe(1);
      });
      expect(contextEl.value).toBe("128000");
      expect(maxOutEl.value).toBe("4096");
      expect(doc.root.collectAllTextAndAttributes()).not.toContain(SYNTHETIC_KEY_A);
      expect(doc.querySelector("#profile-list")!.collectAllTextAndAttributes()).not.toContain("claude-sonnet-5-5");

      // 5. 未触发 input 的直接覆写值在提交时不被预设覆盖
      modelEl.value = "claude-sonnet-4-6";
      contextEl.value = "160000";
      keyEl.value = SYNTHETIC_KEY_B;
      formEl.dispatchEvent("submit", { submitter: saveBtn });
      await vi.waitFor(() => {
        expect(doc.querySelector("#profile-list")!.children.length).toBe(2);
      });
      const resolved = store.resolve("anthropic-2");
      expect(resolved.profile).toMatchObject({
        model: "claude-sonnet-4-6",
        contextWindow: 160_000,
      });
    } finally {
      mounted.destroy();
    }
  });
});

describe("模型档案页静态结构、纸墨日夜与热区契约", () => {
  it("index.html 保留原有 ID 与严格 CSP，默认上下文 128000 并包含候选与提示节点", () => {
    const html = fs.readFileSync(path.join(profileSrcDir, "index.html"), "utf8");
    expect(html).toContain(
      "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'none'; base-uri 'none'; form-action 'none'; frame-src 'none'",
    );
    expect(html).not.toMatch(/<style\b/i);
    expect(html).not.toMatch(/<script(?![^>]*\bsrc=)/i);
    expect(html).not.toMatch(/\son[a-z]+\s*=/i);

    for (const id of [
      "profile-form",
      "profile-alias",
      "profile-kind",
      "profile-endpoint",
      "profile-model",
      "profile-model-suggestions",
      "profile-model-hint",
      "profile-reasoning",
      "profile-key",
      "profile-context-window",
      "profile-max-output-tokens",
      "profile-limits-summary",
      "profile-limits-hint",
      "profile-save",
      "profile-return",
      "profile-close",
    ]) {
      expect(html).toContain(`id="${id}"`);
    }
    expect(html).toMatch(/id="profile-context-window"[^>]*value="128000"/);
    expect(html).toContain('data-testid="profile-model-suggestions"');
    expect(html).toContain('data-testid="profile-model-hint"');
    expect(html).toContain('data-testid="profile-limits-summary"');
    expect(html).toContain('data-testid="profile-limits-hint"');
  });

  it("styles.css 遵循纸墨日夜系统且新旧交互控件热区均 ≥ 28px", () => {
    const css = fs.readFileSync(path.join(profileSrcDir, "styles.css"), "utf8");
    expect(css).toContain('@import "../shared/paper.css";');
    expect(css).toContain("color-scheme: light dark;");
    expect(css).toContain(':root[data-theme="day"]');
    expect(css).toContain(':root[data-theme="night"]');

    // 新控件与折叠开关热区均明确 >= 28px，且不硬编码色值
    const chipRule = css.match(/\.model-chip\s*\{[^}]*\}/)?.[0] ?? "";
    expect(chipRule).toContain("min-height: 28px;");
    expect(chipRule).toContain("min-width: 28px;");
    expect(chipRule).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);

    const summaryRule = css.match(/\.limits-disclosure summary\s*\{[^}]*\}/)?.[0] ?? "";
    expect(summaryRule).toContain("min-height: 28px;");
    expect(summaryRule).toContain("min-width: 28px;");
    expect(summaryRule).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
  });
});
