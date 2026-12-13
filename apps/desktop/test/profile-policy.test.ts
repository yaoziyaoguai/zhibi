import { describe, expect, it } from "vitest";
import {
  checkProfileAliasConflict,
  defaultProfileDisplayName,
  matchReservedDefaultDisplayNameId,
  MAX_PROFILE_ALIAS_LENGTH,
  normalizeAliasKey,
  OFFICIAL_PROFILE_URLS,
  OPENAI_MAX_MODEL,
  parseProfileAlias,
  parseProfileCreateInput,
  parseProfileDraft,
  parseProfileId,
  parseProfileRenameInput,
  parseProfileSetEnabledInput,
  PROFILE_ID_PATTERN,
  PROFILE_LIST_CHANNEL,
  PROFILE_RENAME_CHANNEL,
  PROFILE_SAVE_CHANNEL,
  PROFILE_SET_ENABLED_CHANNEL,
  type AliasPeer,
} from "../src/main/profile-policy.js";

describe("profile-policy: 标识、通道与默认显示名", () => {
  it("导出全部 4 个隔离档案窗 IPC 通道常量", () => {
    expect(PROFILE_LIST_CHANNEL).toBe("zhibi:profile-list");
    expect(PROFILE_SAVE_CHANNEL).toBe("zhibi:profile-save");
    expect(PROFILE_RENAME_CHANNEL).toBe("zhibi:profile-rename");
    expect(PROFILE_SET_ENABLED_CHANNEL).toBe("zhibi:profile-set-enabled");
  });

  it("严格校验档案稳定 ID 并拒绝前导零、路径穿越和非法服务类别", () => {
    expect(parseProfileId("openai-1")).toEqual({ id: "openai-1", kind: "openai", ordinal: 1 });
    expect(parseProfileId("anthropic-12")).toEqual({ id: "anthropic-12", kind: "anthropic", ordinal: 12 });
    expect(parseProfileId("compatible-999999999")).toEqual({ id: "compatible-999999999", kind: "compatible", ordinal: 999999999 });

    for (const invalid of [
      "",
      "openai-0",
      "openai-01",
      "openai-1000000000",
      "openai-1.enc",
      "../openai-1",
      "gemini-1",
      "OpenAI-1",
      "openai-1 ",
      null,
      undefined,
      123,
    ]) {
      expect(parseProfileId(invalid)).toBeNull();
    }
    expect(PROFILE_ID_PATTERN.test("compatible-2")).toBe(true);
    expect(defaultProfileDisplayName("openai", 1)).toBe("OpenAI 1");
    expect(defaultProfileDisplayName("anthropic", 2)).toBe("Anthropic 2");
    expect(defaultProfileDisplayName("compatible", 3)).toBe("兼容网关 3");
  });
});

describe("profile-policy: 别名合法性校验（空白、控制字符、长度与码点）", () => {
  it("去除两端普通与全角空白并保留合法中间内容", () => {
    expect(parseProfileAlias("  主力写章  ")).toEqual({ ok: true, alias: "主力写章" });
    expect(parseProfileAlias("\u3000科幻推演 A\u00a0")).toEqual({ ok: true, alias: "科幻推演 A" });
    expect(parseProfileAlias("审稿-2026")).toEqual({ ok: true, alias: "审稿-2026" });
  });

  it("拒绝非字符串与纯空白别名", () => {
    for (const bad of [null, undefined, 42, {}, [], "", " ", "   ", "\u00a0\u3000  "]) {
      const res = parseProfileAlias(bad);
      expect(res.ok).toBe(false);
    }
  });

  it("拒绝 C0/DEL/C1 控制字符、零宽字符、双向控制符、行段分隔符与孤立代理项", () => {
    const disallowedInputs = [
      "主力\0写章", // NUL (C0)
      "主力\t写章", // TAB (C0)
      "主力\n写章", // LF (C0)
      "主力\r写章", // CR (C0)
      "\x1b[31m红名", // ESC (C0)
      "主力\x7f写章", // DEL
      "主力\u0080写章", // C1
      "主力\u0085写章", // NEL (C1)
      "主力\u009f写章", // C1
      "主力\u200b写章", // ZWSP
      "主力\u200c写章", // ZWNJ
      "主力\u200d写章", // ZWJ
      "主力\u200e写章", // LRM
      "主力\u200f写章", // RLM
      "主力\u202a写章", // LRE
      "主力\u202e写章", // RLO (Bidi override)
      "主力\u2066写章\u2069", // Bidi isolate
      "\ufeff主力写章", // BOM / ZWNBSP
      "主力\u00ad写章", // Soft hyphen (Cf)
      "主力\u2028写章", // Line separator (Zl)
      "主力\u2029写章", // Paragraph separator (Zp)
      "主力\ud800写章", // Lone high surrogate (Cs)
      "主力\udfff写章", // Lone low surrogate (Cs)
      "\t  正常名  ", // Leading control char before trim must still be rejected
    ];
    for (const bad of disallowedInputs) {
      const res = parseProfileAlias(bad);
      expect(res.ok, `应拒绝包含非法字符的别名: ${JSON.stringify(bad)}`).toBe(false);
    }
  });

  it("按 Unicode 码点严格限制最大长度（含扩展汉字/代理对）", () => {
    expect(MAX_PROFILE_ALIAS_LENGTH).toBe(40);
    const exactAscii = "a".repeat(MAX_PROFILE_ALIAS_LENGTH);
    const overAscii = "a".repeat(MAX_PROFILE_ALIAS_LENGTH + 1);
    expect(parseProfileAlias(exactAscii)).toEqual({ ok: true, alias: exactAscii });
    expect(parseProfileAlias(overAscii).ok).toBe(false);

    // 扩展汉字 𠮷 每个占 2 个 UTF-16 码元但只计 1 个 Unicode 码点
    const exactExtCjk = "𠮷".repeat(MAX_PROFILE_ALIAS_LENGTH);
    const overExtCjk = "𠮷".repeat(MAX_PROFILE_ALIAS_LENGTH + 1);
    expect(exactExtCjk.length).toBe(MAX_PROFILE_ALIAS_LENGTH * 2);
    expect(parseProfileAlias(exactExtCjk)).toEqual({ ok: true, alias: exactExtCjk });
    expect(parseProfileAlias(overExtCjk).ok).toBe(false);

    // 两端空白不计入有效长度
    expect(parseProfileAlias(`  ${exactAscii}  `)).toEqual({ ok: true, alias: exactAscii });
  });
});

describe("profile-policy: 规范化查重与防冒充规则", () => {
  const peers: ReadonlyArray<AliasPeer> = [
    { id: "openai-1", defaultDisplayName: "OpenAI 1", alias: "主力写章" },
    { id: "openai-2", defaultDisplayName: "OpenAI 2", alias: null },
    { id: "compatible-1", defaultDisplayName: "兼容网关 1", alias: "Sci-Fi Draft" },
  ];

  it("normalizeAliasKey 统一 NFKC、折合内部空白并忽略大小写", () => {
    expect(normalizeAliasKey("  ＯｐｅｎＡＩ　　２ ")).toBe("openai 2");
    expect(normalizeAliasKey("Sci-Fi   DRAFT")).toBe("sci-fi draft");
    expect(normalizeAliasKey("兼容网关\u3000\u00a001")).toBe("兼容网关 01");
  });

  it("识别各种空白/全角/前导零/大小写变体的系统保留默认名", () => {
    expect(matchReservedDefaultDisplayNameId("OpenAI 2")).toBe("openai-2");
    expect(matchReservedDefaultDisplayNameId("  ｏｐｅｎａｉ　　０２ ")).toBe("openai-2");
    expect(matchReservedDefaultDisplayNameId("ANTHROPIC 1")).toBe("anthropic-1");
    expect(matchReservedDefaultDisplayNameId("兼容网关  3")).toBe("compatible-3");
    expect(matchReservedDefaultDisplayNameId("OpenAI 0")).toBeNull();
    expect(matchReservedDefaultDisplayNameId("OpenAI 主力")).toBeNull();
  });

  it("禁止冒充其他档案的别名或默认显示名（含空白/大小写/全角变体）及未创建序号的默认名", () => {
    // 冒充其他档案别名
    expect(checkProfileAliasConflict("openai-2", "主力写章", peers).ok).toBe(false);
    expect(checkProfileAliasConflict("openai-2", "  ｓｃｉ-ｆｉ　　ｄｒａｆｔ ", peers).ok).toBe(false);

    // 冒充其他已存在档案的默认显示名（即便对方当前用了别名）
    expect(checkProfileAliasConflict("openai-2", "OpenAI 1", peers).ok).toBe(false);
    expect(checkProfileAliasConflict("openai-2", "openai   01", peers).ok).toBe(false);
    expect(checkProfileAliasConflict("openai-1", "ＯｐｅｎＡＩ　2", peers).ok).toBe(false);
    expect(checkProfileAliasConflict("openai-1", "兼容网关 1", peers).ok).toBe(false);

    // 禁止预占尚未创建的其他档案默认名
    expect(checkProfileAliasConflict("openai-1", "Anthropic 1", peers).ok).toBe(false);
    expect(checkProfileAliasConflict("openai-1", "兼容网关 99", peers).ok).toBe(false);
  });

  it("允许保留自身别名或重置为自身默认名", () => {
    expect(checkProfileAliasConflict("openai-1", "主力写章", peers)).toEqual({ ok: true });
    expect(checkProfileAliasConflict("openai-1", "OpenAI 1", peers)).toEqual({ ok: true });
    expect(checkProfileAliasConflict("openai-1", "  openai  01 ", peers)).toEqual({ ok: true });
    expect(checkProfileAliasConflict("openai-2", "科幻大纲推演", peers)).toEqual({ ok: true });
  });
});

describe("profile-policy: 表单、改名与启停输入解析", () => {
  const validBase = {
    kind: "compatible" as const,
    baseUrl: "https://gateway.example.test/v1",
    model: "fiction-model-1",
    apiKey: "fake-key-do-not-leak-001",
    contextWindow: 32000,
    maxOutputTokens: 4096,
  };

  it("parseProfileDraft 剥离 alias 字段，保持 .enc 绑定结构纯洁", () => {
    const parsed = parseProfileDraft({ ...validBase, alias: "不应进入密文" });
    expect(parsed.ok).toBe(true);
    if (parsed.ok) {
      expect("alias" in parsed.draft).toBe(false);
      expect(parsed.draft.apiKey).toBe(validBase.apiKey);
      expect(parsed.draft.baseUrl).toBe(validBase.baseUrl);
    }
  });

  it("parseProfileCreateInput 分离可选 alias 与加密 draft，且拒绝纯空白/非法别名", () => {
    const withoutAlias = parseProfileCreateInput(validBase);
    expect(withoutAlias.ok).toBe(true);
    if (withoutAlias.ok) {
      expect(withoutAlias.alias).toBeNull();
      expect("alias" in withoutAlias.draft).toBe(false);
    }

    const emptyAlias = parseProfileCreateInput({ ...validBase, alias: "" });
    expect(emptyAlias.ok).toBe(true);
    if (emptyAlias.ok) expect(emptyAlias.alias).toBeNull();

    const nullAlias = parseProfileCreateInput({ ...validBase, alias: null });
    expect(nullAlias.ok).toBe(true);
    if (nullAlias.ok) expect(nullAlias.alias).toBeNull();

    const validAlias = parseProfileCreateInput({ ...validBase, alias: "  悬疑细纲  " });
    expect(validAlias.ok).toBe(true);
    if (validAlias.ok) expect(validAlias.alias).toBe("悬疑细纲");

    expect(parseProfileCreateInput({ ...validBase, alias: "   " }).ok).toBe(false);
    expect(parseProfileCreateInput({ ...validBase, alias: "悬疑\u202e细纲" }).ok).toBe(false);
    expect(parseProfileCreateInput({ ...validBase, alias: 123 }).ok).toBe(false);

    // 校验商业模型官方端点与 MAX 推理约束仍然生效
    const openaiMax = parseProfileCreateInput({
      kind: "openai",
      baseUrl: OFFICIAL_PROFILE_URLS.openai,
      model: OPENAI_MAX_MODEL,
      apiKey: "fake-openai-key",
      contextWindow: 64000,
      maxOutputTokens: 8192,
      reasoningEffort: "max",
      alias: "主笔 MAX",
    });
    expect(openaiMax.ok).toBe(true);
    if (openaiMax.ok) {
      expect(openaiMax.alias).toBe("主笔 MAX");
      expect(openaiMax.draft.reasoningEffort).toBe("max");
    }
  });

  it("parseProfileRenameInput 支持 alias: null 重置默认名，并严查 ID、别名与修订号", () => {
    expect(parseProfileRenameInput({ id: "openai-1", alias: null, expectedRevision: 0 })).toEqual({
      ok: true,
      input: { id: "openai-1", alias: null, expectedRevision: 0 },
    });
    expect(parseProfileRenameInput({ id: "compatible-2", alias: "  长篇主笔  ", expectedRevision: 3 })).toEqual({
      ok: true,
      input: { id: "compatible-2", alias: "长篇主笔", expectedRevision: 3 },
    });

    for (const bad of [
      null,
      [],
      { id: "bad-1", alias: "正常", expectedRevision: 0 },
      { id: "openai-1", alias: "", expectedRevision: 0 },
      { id: "openai-1", alias: "   ", expectedRevision: 0 },
      { id: "openai-1", alias: "坏\n名", expectedRevision: 0 },
      { id: "openai-1", alias: "正常", expectedRevision: -1 },
      { id: "openai-1", alias: "正常", expectedRevision: 1.5 },
      { id: "openai-1", alias: "正常", expectedRevision: "1" },
      { id: "openai-1", alias: "正常" },
    ]) {
      expect(parseProfileRenameInput(bad).ok).toBe(false);
    }
  });

  it("parseProfileSetEnabledInput 严查 ID、布尔启停值与非负整数修订号", () => {
    expect(parseProfileSetEnabledInput({ id: "openai-1", enabled: false, expectedRevision: 0 })).toEqual({
      ok: true,
      input: { id: "openai-1", enabled: false, expectedRevision: 0 },
    });
    expect(parseProfileSetEnabledInput({ id: "compatible-3", enabled: true, expectedRevision: 7 })).toEqual({
      ok: true,
      input: { id: "compatible-3", enabled: true, expectedRevision: 7 },
    });

    for (const bad of [
      null,
      { id: "openai-0", enabled: false, expectedRevision: 0 },
      { id: "openai-1", enabled: "false", expectedRevision: 0 },
      { id: "openai-1", enabled: 0, expectedRevision: 0 },
      { id: "openai-1", enabled: false, expectedRevision: -1 },
      { id: "openai-1", enabled: false, expectedRevision: Number.NaN },
      { id: "openai-1", enabled: false, expectedRevision: Number.POSITIVE_INFINITY },
    ]) {
      expect(parseProfileSetEnabledInput(bad).ok).toBe(false);
    }
  });
});
