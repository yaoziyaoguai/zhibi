import childProcess, { spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { MessageChannel } from "node:worker_threads";
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import {
  BookSaveError,
  connectWorkspacePort,
  createNewBook,
  encodeTargetSnapshot,
  mountV1Book,
  serveWorkspacePort,
  wrapDomMessagePort,
  type BookChapterDocument,
  type BookCreateChapterRequest,
  type BookFact,
  type BookPreserveDraftRequest,
  type BookSaveFactRequest,
  type BookSaveRequest,
  type MessagePortEndpoint,
} from "../src/index.js";

const testDir = path.dirname(fileURLToPath(import.meta.url));
const tempRoots: string[] = [];

function makeTempRoot(prefix = "zhibi-save-test-"): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempRoots.push(dir);
  return dir;
}

afterEach(() => {
  while (tempRoots.length > 0) {
    fs.rmSync(tempRoots.pop()!, { recursive: true, force: true });
  }
});

let cachedHelperPath: string | null = null;
let helperRoot: string | null = null;

function nativeHelper(): string {
  if (cachedHelperPath !== null) return cachedHelperPath;
  if (process.platform !== "darwin") {
    throw new Error("rename-swap contract tests require Darwin");
  }
  helperRoot = fs.mkdtempSync(path.join(os.tmpdir(), "zhibi-native-helper-"));
  const outPath = path.join(helperRoot, "rename-swap");
  const result = spawnSync(
    process.env.CC ?? "cc",
    ["-O2", "-Wall", "-Wextra", "-o", outPath, path.join(testDir, "../native/rename-swap.c")],
    { encoding: "utf8" },
  );
  if (result.error || result.status !== 0) {
    throw new Error(`无法编译 rename-swap helper：${result.stderr ?? String(result.error)}`);
  }
  fs.chmodSync(outPath, 0o755);
  cachedHelperPath = outPath;
  return outPath;
}

afterAll(() => {
  if (helperRoot !== null) {
    fs.rmSync(helperRoot, { recursive: true, force: true });
  }
});

function sha256(bytes: Uint8Array): string {
  return crypto.createHash("sha256").update(bytes).digest("hex");
}

function writeChapterFile(bookDir: string, fileName: string, bytes: Uint8Array): string {
  const volumeDir = path.join(bookDir, "manuscript", "v_1");
  fs.mkdirSync(volumeDir, { recursive: true });
  const filePath = path.join(volumeDir, fileName);
  fs.writeFileSync(filePath, bytes);
  return filePath;
}

function makeBookWithChapter(root: string, rawBytes: Buffer): string {
  const bookDir = path.join(root, "book");
  const created = createNewBook({ bookDir, title: "保存契约书" });
  expect(created.ok).toBe(true);
  writeChapterFile(bookDir, "第一章.md", rawBytes);
  return bookDir;
}

function baseChapterText(): string {
  return [
    "---",
    "id: ch_existing",
    "order: 100",
    "title: 旧章题",
    "customField: keep-me",
    "# 作者注释应原样保留",
    "---",
    "第一段。",
    "第二段。",
    "",
  ].join("\n");
}

function makeSaveRequest(
  overrides: Partial<BookSaveRequest> & {
    mountId: string;
    targetText?: string;
    targetHasBom?: boolean;
  },
): BookSaveRequest {
  const rawText = overrides.targetText ?? baseChapterText();
  const hasBom = overrides.targetHasBom ?? false;
  return {
    mountId: overrides.mountId,
    chapterId: overrides.chapterId ?? "ch_existing",
    saveId: overrides.saveId ?? "s_save_1",
    editSeq: overrides.editSeq ?? 1,
    // 默认基线是尚未保存的原始章文件字节；目标快照变化不应改变保存请求声明的基线
    expectedFileHash:
      overrides.expectedFileHash ?? sha256(Buffer.from(baseChapterText(), "utf8")),
    target: { rawText, hasBom },
  };
}

function mountWithRuntime(bookDir: string, root: string) {
  return mountV1Book(bookDir, {
    recoveryRoot: path.join(root, "recovery"),
    swapHelperPath: nativeHelper(),
  });
}

function mountInterruptedBeforeSwap(bookDir: string, root: string) {
  const helper = path.join(root, "stop-before-swap.sh");
  fs.writeFileSync(helper, "#!/bin/sh\nexit 75\n", { mode: 0o755 });
  return mountV1Book(bookDir, { recoveryRoot: path.join(root, "recovery"), swapHelperPath: helper });
}

function readChapter(repo: ReturnType<typeof mountV1Book>, id = "ch_existing"): BookChapterDocument {
  const doc = repo.read({ id });
  expect(doc.kind).toBe("chapter");
  return doc as BookChapterDocument;
}

function editorSnapshot(
  doc: BookChapterDocument,
  saveId: string,
  editSeq: number,
  rawText: string,
): BookPreserveDraftRequest {
  return {
    mountId: doc.mountId,
    chapterId: doc.id,
    editSessionId: "editor-session",
    relPath: doc.relPath,
    saveId,
    editSeq,
    expectedFileHash: doc.fileHashHex,
    expectedCheckoutToken: doc.checkoutToken,
    base: { rawText: doc.rawText, hasBom: doc.hasBom },
    target: { rawText, hasBom: doc.hasBom },
  };
}

function wrapNodePort(port: MessageChannel["port1"]): MessagePortEndpoint {
  return {
    postMessage: (msg) => port.postMessage(msg),
    onMessage: (handler) => {
      const fn = (msg: unknown) => handler(msg);
      port.on("message", fn);
      return () => port.off("message", fn);
    },
    onClose: (handler) => {
      port.once("close", handler);
      return () => {};
    },
    start: () => port.start(),
  };
}

describe("@zhibi/book M1.4 事实确认与建章", () => {
  const start = { chapter: "ch_existing", edge: "start" } as const;
  const source = { chapter: "ch_existing", quote: "第一段。", suffix: "\n" };
  const fact: BookFact = {
    id: "f_one", text: "第一件事。", validFrom: start,
    readerFrom: { chapter: source.chapter, after: source.quote },
    knowledge: { learned: [{ who: "e_one", at: start }] }, source,
  };
  const newEntity = { name: "人物甲", kind: "character" };

  function fixture() {
    const root = makeTempRoot();
    const bookDir = makeBookWithChapter(root, Buffer.from(baseChapterText()));
    const repo = mountWithRuntime(bookDir, root);
    const chapterPath = path.join(bookDir, "manuscript", "v_1", "第一章.md");
    const entityPath = path.join(bookDir, "codex", "e_one.yaml");
    const create: BookSaveFactRequest = {
      mountId: repo.mountId, entityId: "e_one", expectedFileHash: null, newEntity, fact,
      sourceFileHash: sha256(fs.readFileSync(chapterPath)),
    };
    return { root, bookDir, repo, chapterPath, entityPath, create };
  }

  it("正式来源确认后只新建目标实体；重开可读，旧提案、重句和失效版本不写入", () => {
    const { bookDir, repo, chapterPath, entityPath, create } = fixture();
    const original = fs.readFileSync(chapterPath);
    const outline = fs.readFileSync(path.join(bookDir, "outline.yaml"));
    const saved = repo.saveFact(create);
    expect(saved).toMatchObject({
      kind: "save_fact_result", status: "saved", reasonCode: "saved", entityId: "e_one",
      fileHashHex: sha256(fs.readFileSync(entityPath)), preservedExternalPath: null,
    });
    expect(repo.read({ id: "e_one" })).toMatchObject({ kind: "entity", facts: [fact], diagnostics: [] });
    expect(mountV1Book(bookDir).read({ id: "e_one" })).toMatchObject({
      kind: "entity", entityKind: newEntity.kind, name: newEntity.name, facts: [fact], hasBom: false, lineEnding: "LF",
    });
    const bytes = fs.readFileSync(entityPath);
    expect(repo.saveFact(create)).toMatchObject({ status: "conflict", reasonCode: "baseline-mismatch" });
    expect(fs.readFileSync(chapterPath)).toEqual(original);
    expect(fs.readFileSync(path.join(bookDir, "outline.yaml"))).toEqual(outline);
    const update = { ...create, newEntity: undefined, expectedFileHash: saved.fileHashHex, fact: { ...fact, text: "更正。" } };
    fs.writeFileSync(chapterPath, baseChapterText().replace("第二段。", "另一处的修改。"));
    expect(repo.saveFact(update)).toMatchObject({ status: "conflict", reasonCode: "source-changed" });
    fs.writeFileSync(chapterPath, baseChapterText().replace("第二段。", "第一段。"));
    expect(repo.saveFact({ ...update, sourceFileHash: undefined })).toMatchObject({ status: "conflict", reasonCode: "source-changed" });
    fs.writeFileSync(chapterPath, baseChapterText().replace("第一段。", "原文已改。"));
    expect(repo.saveFact({ ...update, sourceFileHash: undefined })).toMatchObject({ status: "conflict", reasonCode: "source-changed" });
    expect(fs.readFileSync(entityPath)).toEqual(bytes);
    const correction = {
      ...fact, source: { ...source, quote: "原文已改。" }, readerFrom: { chapter: source.chapter, after: "原文已改。" },
    };
    expect(repo.saveFact({ ...update, sourceFileHash: sha256(fs.readFileSync(chapterPath)), fact: correction }).status).toBe("saved");
    expect(mountV1Book(bookDir).read({ id: "e_one" })).toMatchObject({ facts: [correction] });
    expect(fs.readdirSync(path.dirname(entityPath))).toEqual(["e_one.yaml"]);
  });

  it("同一事实重新圈选保留原有 YAML、注释、BOM 与 CRLF，另一事实按 ID 新增；文件外改不覆盖", () => {
    const { repo, entityPath, create } = fixture();
    const dir = path.dirname(entityPath);
    fs.mkdirSync(dir);
    fs.writeFileSync(path.join(dir, "e_two.yaml"), "id: e_two\nname: 乙\n");
    const text = [
      "﻿# 作者注释", "id: e_one", "name: '甲'", "metadata: {  spacing: [ A, B ] } # tail", "facts: # keep",
      "  - id: f_one # id", "    extra: {  custom: 'keep' }  # unknown", "    text: 原记录 # text",
      "    slot: old # slot", "    validFrom: {chapter: ch_existing, edge: start}",
      "    readerFrom: null", "    knowledge: # local", "      learned: []", "      hidden: [ 1, 2 ] # hidden",
      "    source: author # author", "  # other", "  - id: untyped", "    text: 旧记录",
      "# after", "more: some value", "",
    ].join("\r\n");
    fs.writeFileSync(entityPath, text);
    const update = { ...create, newEntity: undefined, expectedFileHash: sha256(Buffer.from(text)) };
    const saved = repo.saveFact(update);
    expect(saved.status).toBe("saved");
    const second = { ...fact, id: "f_two", text: "同章另一件事。", source: "author" as const, readerFrom: null };
    const added = repo.saveFact({ ...update, expectedFileHash: saved.fileHashHex, fact: second, sourceFileHash: undefined });
    expect(added.status).toBe("saved");
    const after = fs.readFileSync(entityPath, "utf8");
    for (const original of [text.slice(0, text.indexOf("    text: 原记录")), "# text", "# slot", "# author",
      "    knowledge: # local", "      hidden: [ 1, 2 ] # hidden", "  # other\r\n  - id: untyped\r\n    text: 旧记录",
      "# after\r\nmore: some value\r\n"]) expect(after).toContain(original);
    expect(after.replaceAll("\r\n", "")).not.toContain("\n");
    const reread = repo.read({ id: "e_one" });
    if (reread.kind !== "entity") throw new Error("须能重读目标实体。");
    expect(reread.facts).toEqual([fact, second]);
    expect(reread.diagnostics).toHaveLength(1);
    expect(reread.fileHashHex).toBe(added.fileHashHex);
    const external = after + "# 外部修改\r\n";
    fs.writeFileSync(entityPath, external);
    expect(repo.saveFact({ ...update, expectedFileHash: added.fileHashHex })).toMatchObject({
      status: "conflict", reasonCode: "baseline-mismatch",
    });
    expect(fs.readFileSync(entityPath, "utf8")).toBe(external);
    expect(fs.readFileSync(path.join(dir, "e_two.yaml"), "utf8")).toBe("id: e_two\nname: 乙\n");
    expect(fs.readdirSync(dir).sort()).toEqual(["e_one.yaml", "e_two.yaml"]);
  });

  it("不重写外层流式 YAML；修正引用时能移除旧邻文并保留未知字段，重复 ID 不择一", () => {
    const { repo, entityPath, create } = fixture();
    fs.mkdirSync(path.dirname(entityPath));
    const text = "{id: e_one, name: 甲, facts: [ ], other: [ x , y ]} # untouched\n";
    fs.writeFileSync(entityPath, text);
    const update = {
      ...create, newEntity: undefined, expectedFileHash: sha256(Buffer.from(text)),
      fact: { ...fact, validTo: { ...start, edge: "end" as const }, slot: "previous", source: { ...source, prefix: "" } },
    };
    const saved = repo.saveFact(update);
    expect(saved.status).toBe("saved");
    const next = { ...fact, source: { chapter: source.chapter, quote: source.quote } };
    const changed = repo.saveFact({ ...update, expectedFileHash: saved.fileHashHex, fact: next });
    expect(changed.status).toBe("saved");
    expect(repo.read({ id: "e_one" })).toMatchObject({ facts: [next], diagnostics: [] });
    expect(fs.readFileSync(entityPath, "utf8")).toContain(", other: [ x , y ]} # untouched\n");
    const empty = "id: e_one\nname: 甲\nfacts: # 待补录\n";
    fs.writeFileSync(entityPath, empty);
    expect(repo.saveFact({ ...update, expectedFileHash: sha256(Buffer.from(empty)) }).status).toBe("saved");
    expect(fs.readFileSync(entityPath, "utf8")).toContain(" # 待补录\n");
    const duplicate = JSON.stringify({ id: "e_one", name: "甲", facts: [fact, fact] });
    fs.writeFileSync(entityPath, duplicate);
    expect(repo.saveFact({ ...update, expectedFileHash: sha256(Buffer.from(duplicate)) }))
      .toMatchObject({ status: "conflict", reasonCode: "entity-conflict" });
    expect(fs.readFileSync(entityPath, "utf8")).toBe(duplicate);
  });

  it("最后复核之后换入 Hx，冲突返回书外原字节，不将 H1 冒认为成功", () => {
    const { root, bookDir, entityPath, create } = fixture();
    fs.mkdirSync(path.dirname(entityPath));
    const base = "# 仅有实体\nid: e_one\nname: 甲\n";
    fs.writeFileSync(entityPath, base);
    const hx = Buffer.from("﻿# 外部版本\r\nid: e_one\r\nname: 外部甲\r\n");
    const pathHx = path.join(root, "external.yaml");
    fs.writeFileSync(pathHx, hx);
    const helper = path.join(root, "swap-after-replace.sh");
    fs.writeFileSync(helper, `#!/bin/sh\nset -e\nmv "${pathHx}" "$2"\nexec "${nativeHelper()}" "$1" "$2"\n`, { mode: 0o755 });
    const repo = mountV1Book(bookDir, { recoveryRoot: path.join(root, "recovery"), swapHelperPath: helper });
    const result = repo.saveFact({
      ...create, mountId: repo.mountId, newEntity: undefined, expectedFileHash: sha256(Buffer.from(base)),
    });
    expect(result).toMatchObject({ status: "conflict", reasonCode: "swapped-external", fileHashHex: sha256(fs.readFileSync(entityPath)) });
    expect(result.preservedExternalPath?.startsWith(path.join(root, "recovery"))).toBe(true);
    expect(fs.readFileSync(result.preservedExternalPath!)).toEqual(hx);
    expect(repo.listRecoveries()).toEqual([]);
    expect(fs.readdirSync(path.dirname(entityPath))).toEqual(["e_one.yaml"]);
  });

  it("拒绝歧义身份、外链、伪造路径和缺失权限条件，缺少原子交换能力不改已有实体", () => {
    const { root, bookDir, entityPath, repo, create } = fixture();
    for (const raw of [
      { ...create, mountId: "other" }, { ...create, newEntity: undefined }, { ...create, entityId: "../outside" },
      { ...create, entityId: ".hidden" }, { ...create, entityId: "~$temp" }, { ...create, path: "elsewhere" },
      { ...create, fact: { ...fact, readerFrom: undefined } }, { ...create, fact: { ...fact, knowledge: {} } },
      { ...create, fact: { ...fact, source: "author" } }, { ...create, sourceFileHash: "123" },
    ]) expect(() => repo.saveFact(raw as BookSaveFactRequest)).toThrowError(BookSaveError);
    expect(fs.existsSync(path.dirname(entityPath))).toBe(false);
    const outside = path.join(root, "outside");
    fs.mkdirSync(outside);
    fs.symlinkSync(outside, path.dirname(entityPath));
    expect(() => repo.saveFact(create)).toThrowError(BookSaveError);
    expect(fs.readdirSync(outside)).toEqual([]);
    fs.unlinkSync(path.dirname(entityPath));
    fs.mkdirSync(path.dirname(entityPath));
    const base = "id: e_one\nname: 甲\nfacts: []\n";
    fs.writeFileSync(entityPath, base);
    const noSwap = mountV1Book(bookDir, { recoveryRoot: path.join(root, "recovery") });
    const update = { ...create, newEntity: undefined, expectedFileHash: sha256(Buffer.from(base)) };
    expect(noSwap.saveFact({ ...update, mountId: noSwap.mountId })).toMatchObject({ status: "failed", reasonCode: "swap-unavailable" });
    fs.writeFileSync(path.join(bookDir, "codex", "other.yaml"), base);
    expect(repo.saveFact(update)).toMatchObject({ status: "conflict", reasonCode: "entity-conflict" });
    expect(fs.readFileSync(entityPath, "utf8")).toBe(base);
  });

  it("固定 saveFact 端口校验和新章元数据重送，采纳信息只以保存及建章的帧旁路透传", async () => {
    const { repo, create } = fixture();
    const channel = new MessageChannel();
    const endpoint = wrapNodePort(channel.port2);
    const sent: unknown[] = [];
    const server = serveWorkspacePort(wrapNodePort(channel.port1), repo);
    const client = connectWorkspacePort({ ...endpoint, postMessage(frame) { sent.push(frame); endpoint.postMessage(frame); } });
    const metadata = { pov: { mode: "third_limited", entity: "e_one" } as const, worldAsOf: start, styleId: "s_plain" };
    const request = { mountId: repo.mountId, saveId: "s_create_meta", editSeq: 1, volumeId: "v_1", title: "回忆", ...metadata };
    const extra = { opaque: "adopt-123" };
    try {
      expect(await client.saveFact(create)).toMatchObject({ status: "saved" });
      expect(sent[0]).not.toHaveProperty("adoption");
      await expect(client.saveFact({ ...create, entityId: "../x" })).rejects.toMatchObject({ code: "INVALID_SAVE_FACT_REQUEST" });
      const created = await client.createChapter(request, extra);
      expect(sent[2]).toMatchObject({ method: "createChapter", params: request, adoption: extra });
      expect(created.status).toBe("saved");
      await client.list();
      expect(await client.read({ id: created.chapterId })).toMatchObject({
        ...metadata, kind: "chapter", body: "", povChanges: [], diagnostics: [], fileHashHex: created.fileHashHex,
      });
      expect((await client.createChapter(request)).chapterId).toBe(created.chapterId);
      expect(sent.at(-1)).not.toHaveProperty("adoption");
      await expect(client.createChapter({ ...request, styleId: "other" })).rejects.toMatchObject({ code: "SAVE_ID_REUSED" });
      await expect(client.createChapter({ ...request, saveId: "invalid", styleId: " " })).rejects.toMatchObject({ code: "INVALID_SAVE_REQUEST" });
      const saveRequest = makeSaveRequest({ mountId: repo.mountId, targetText: baseChapterText() + "续写。" });
      expect((await client.save(saveRequest, extra)).status).toBe("saved");
      expect(sent.at(-1)).toMatchObject({ method: "save", params: saveRequest, adoption: extra });
      const dynamic = await client.sendRawProbe({ type: "workspace_req", reqId: "dynamic", method: "codex.saveFact", params: create }, "dynamic");
      expect(dynamic).toMatchObject({ type: "workspace_err", code: "UNSUPPORTED_METHOD" });
      const extraRoute = await client.sendRawProbe({
        type: "workspace_req", reqId: "extra", method: "saveFact", facet: "codex", params: create,
      }, "extra");
      expect(extraRoute).toMatchObject({ type: "workspace_err", code: "INVALID_SAVE_FACT_REQUEST" });
    } finally {
      client.dispose();
      server.close();
      channel.port1.close();
      channel.port2.close();
    }
  });

  it("支持实体可选 lorebook 触发字段往返读取、缺省不写多余键及 saveFact 无损保留", () => {
    const { bookDir, repo, entityPath, create } = fixture();
    // 1. 不含 lorebook 的新建实体：不写入多余 lorebook 键，summary/document 不含 lorebook 属性
    const plain = repo.saveFact(create);
    expect(plain.status).toBe("saved");
    const plainYaml = fs.readFileSync(entityPath, "utf8");
    expect(plainYaml).not.toContain("lorebook");
    const plainSummary = repo.list().entities.find((item) => item.id === "e_one");
    expect(plainSummary).toBeDefined();
    expect(plainSummary).not.toHaveProperty("lorebook");
    const plainDoc = repo.read({ id: "e_one" });
    expect(plainDoc.kind).toBe("entity");
    expect(plainDoc).not.toHaveProperty("lorebook");

    // 2. 含 lorebook 与注释/CRLF/BOM 的实体：list/read 完整解析，saveFact 增量写入后原样无损保留
    const lorebookYaml = [
      "\ufeff# 角色触发规则",
      "id: e_lore",
      "kind: character",
      "name: 沈舟",
      "aliases: [舟哥]",
      "lorebook: # 触发配置注释",
      "  keywords: [沉船, 雾钟]",
      "  secondaryKeys: [铜铃]",
      "  group: 渡口派",
      "  sticky: 3",
      "  constant: false",
      "  priority: 80",
      "facts:",
      "  - id: f_one",
      "    text: 原事实。",
      "    validFrom: {chapter: ch_existing, edge: start}",
      "    readerFrom: null",
      "    knowledge:",
      "      learned: []",
      "    source: author",
      "",
    ].join("\r\n");
    const lorePath = path.join(bookDir, "codex", "e_lore.yaml");
    fs.writeFileSync(lorePath, lorebookYaml);
    const expectedLorebook = {
      keywords: ["沉船", "雾钟"],
      secondaryKeys: ["铜铃"],
      group: "渡口派",
      sticky: 3,
      constant: false,
      priority: 80,
    };
    const listing = repo.list();
    expect(listing.entities.find((item) => item.id === "e_lore")?.lorebook).toEqual(expectedLorebook);
    const beforeDoc = repo.read({ id: "e_lore" });
    if (beforeDoc.kind !== "entity") throw new Error("须能读取含 lorebook 的实体");
    expect(beforeDoc.lorebook).toEqual(expectedLorebook);

    const addedFact: BookFact = {
      ...fact,
      id: "f_lore_added",
      text: "补充事实。",
      source: "author",
      readerFrom: null,
    };
    const updated = repo.saveFact({
      mountId: repo.mountId,
      entityId: "e_lore",
      expectedFileHash: beforeDoc.fileHashHex,
      fact: addedFact,
    });
    expect(updated.status).toBe("saved");
    const afterYaml = fs.readFileSync(lorePath, "utf8");
    const loreBlock = [
      "lorebook: # 触发配置注释",
      "  keywords: [沉船, 雾钟]",
      "  secondaryKeys: [铜铃]",
      "  group: 渡口派",
      "  sticky: 3",
      "  constant: false",
      "  priority: 80",
    ].join("\r\n");
    expect(afterYaml).toContain(loreBlock);
    expect(afterYaml.replaceAll("\r\n", "")).not.toContain("\n");
    const reread = mountV1Book(bookDir).read({ id: "e_lore" });
    if (reread.kind !== "entity") throw new Error("重开后须可读含 lorebook 的实体");
    expect(reread.lorebook).toEqual(expectedLorebook);
    expect(reread.facts).toHaveLength(2);

    // 3. 新建实体显式带 lorebook 也能落盘并往返读取
    const createdWithLore = repo.saveFact({
      ...create,
      entityId: "e_new_lore",
      newEntity: { name: "雾灯", kind: "item", lorebook: { keywords: ["雾灯"], constant: true, priority: 100 } },
    });
    expect(createdWithLore.status).toBe("saved");
    const newLoreDoc = repo.read({ id: "e_new_lore" });
    expect(newLoreDoc).toMatchObject({
      kind: "entity",
      lorebook: { keywords: ["雾灯"], constant: true, priority: 100 },
    });

    // 4. 非法 lorebook 字段归入 INVALID_ENTITY_YAML 诊断
    fs.writeFileSync(path.join(bookDir, "codex", "e_bad_lore.yaml"), "id: e_bad_lore\nname: 坏配置\nlorebook:\n  sticky: -1\n");
    const diagListing = repo.list();
    expect(diagListing.diagnostics).toContainEqual(expect.objectContaining({
      diagnosticPath: "codex/e_bad_lore.yaml",
      code: "INVALID_ENTITY_YAML",
    }));
  });
});

describe("@zhibi/book M1.2 保存与恢复契约", () => {
  it("单章保存复核原件与同卷身份，未变邻章免重读，外改重号和链接替换均拦截", () => {
    const root = makeTempRoot();
    const text = baseChapterText();
    const book = makeBookWithChapter(root, Buffer.from(text));
    const neighbor = text.replace("ch_existing", "ch_neighbor").replace("100", "200");
    const other = writeChapterFile(book, "邻章.md", Buffer.from(neighbor));
    const official = path.join(path.dirname(other), "第一章.md");
    const time = new Date("2025-04-01T00:00:00Z");
    fs.utimesSync(other, time, time);
    const repo = mountWithRuntime(book, root);
    const edited = text + "第三段。";
    const read = vi.spyOn(fs, "readFileSync");
    try {
      repo.list();
      const paths = () => read.mock.calls.map(([file]) => String(file));
      expect(paths()).toContain(fs.realpathSync.native(other));
      read.mockClear();
      const saved = repo.save(makeSaveRequest({ mountId: repo.mountId, targetText: edited }));
      expect(saved.status).toBe("saved");
      expect(paths()).toContain(fs.realpathSync.native(official));
      expect(paths()).not.toContain(fs.realpathSync.native(other));
    } finally {
      read.mockRestore();
    }

    const next = makeSaveRequest({ mountId: repo.mountId, saveId: "s_next", editSeq: 2,
      expectedFileHash: sha256(Buffer.from(edited)), targetText: edited + "末行。" });
    const duplicate = neighbor.replace("ch_neighbor", "ch_existing");
    const conflict = expect.objectContaining({ code: "DUPLICATE_CHAPTER_ID",
      message: expect.stringMatching(/ch_existing.*第一章\.md.*邻章\.md.*暂停保存/u) });
    fs.writeFileSync(other, duplicate);
    fs.utimesSync(other, time, time);
    expect(() => repo.save(next)).toThrow(conflict);
    fs.writeFileSync(other, neighbor);
    expect(repo.list().pausedChapterIds).toEqual([]);
    const replacement = path.join(path.dirname(other), ".替换");
    fs.writeFileSync(replacement, duplicate);
    fs.utimesSync(replacement, time, time);
    fs.renameSync(replacement, other);
    expect(() => repo.save(next)).toThrow(conflict);
    fs.renameSync(other, replacement);
    fs.writeFileSync(other, neighbor);
    expect(repo.list().pausedChapterIds).toEqual([]);
    fs.unlinkSync(other);
    fs.symlinkSync(replacement, other);
    expect(() => repo.save(next)).toThrow(conflict);
    expect(fs.readFileSync(official, "utf8")).toBe(edited);
  });

  it("新建章节：UTF-8/LF 无覆盖落盘，正文为空也落盘；同一 saveId 重送只有一章", () => {
    const root = makeTempRoot();
    const bookDir = path.join(root, "book");
    const createdBook = createNewBook({ bookDir, title: "新建章书" });
    expect(createdBook.ok).toBe(true);
    fs.mkdirSync(path.join(bookDir, "manuscript", "v_1"), { recursive: true });

    const repo = mountWithRuntime(bookDir, root);
    const request: BookCreateChapterRequest = {
      mountId: repo.mountId,
      saveId: "s_create_1",
      editSeq: 1,
      volumeId: "v_1",
      title: "第一章 初雪",
    };
    const result = repo.createChapter(request);
    expect(result.kind).toBe("create_result");
    expect(result.status).toBe("saved");
    expect(result.reasonCode).toBe("saved");
    expect(result.chapterId).toMatch(/^ch_[0-9a-f]{12}$/);
    expect(result.relPath).toBe(result.relPath.trim());
    expect(result.relPath.startsWith("manuscript/v_1/")).toBe(true);

    const volumeDir = path.join(bookDir, "manuscript", "v_1");
    const files = fs.readdirSync(volumeDir).filter((name) => name.endsWith(".md"));
    expect(files).toHaveLength(1);
    expect(result.relPath).toBe(`manuscript/v_1/${files[0]}`);
    expect(files[0]).toBe("第一章 初雪.md");

    const bytes = fs.readFileSync(path.join(bookDir, result.relPath));
    expect(bytes.includes(Buffer.from("\r"))).toBe(false);
    expect(bytes[0]).not.toBe(0xef);
    const expectedText = [
      "---",
      `id: ${result.chapterId}`,
      `order: ${result.order}`,
      "title: 第一章 初雪",
      "---",
      "",
    ].join("\n");
    expect(bytes.toString("utf8")).toBe(expectedText);

    // 同一 saveId 重送：返回同一章，不产生第二个文件
    const resend = repo.createChapter(request);
    expect(resend.status).toBe("saved");
    expect(resend.chapterId).toBe(result.chapterId);
    expect(resend.relPath).toBe(result.relPath);
    expect(fs.readdirSync(volumeDir).filter((name) => name.endsWith(".md"))).toHaveLength(1);

    // 列表刷新后可读取新章
    const listing = repo.list();
    expect(listing.chapters.map((c) => c.id)).toContain(result.chapterId);
  });

  it("改章题保留文件名：目标快照逐字节发布，章 ID 与文件名不变", () => {
    const root = makeTempRoot();
    const bookDir = path.join(root, "book");
    const createdBook = createNewBook({ bookDir, title: "改题书" });
    expect(createdBook.ok).toBe(true);

    const repo = mountWithRuntime(bookDir, root);
    const created = repo.createChapter({
      mountId: repo.mountId,
      saveId: "s_create_title",
      editSeq: 1,
      volumeId: "v_1",
      title: "初雪",
    });
    expect(created.status).toBe("saved");
    repo.list();

    const doc = readChapter(repo, created.chapterId);
    const originalBytes = fs.readFileSync(path.join(bookDir, doc.relPath));
    const targetText = doc.rawText.replace("title: 初雪", "title: 初雪（改）");
    const targetBytes = Buffer.from(targetText, "utf8");
    expect(targetBytes.equals(originalBytes)).toBe(false);

    const saved = repo.save({
      mountId: repo.mountId,
      chapterId: created.chapterId,
      saveId: "s_title_1",
      editSeq: 2,
      expectedFileHash: doc.fileHashHex,
      target: { rawText: targetText, hasBom: false },
    });
    expect(saved.status).toBe("saved");
    expect(saved.ack).toEqual({
      saveId: "s_title_1",
      editSeq: 2,
      fileHashHex: sha256(targetBytes),
    });
    expect(saved.officialPath).toBe(
      path.join(fs.realpathSync.native(bookDir), doc.relPath),
    );
    expect(fs.readFileSync(path.join(bookDir, doc.relPath)).equals(targetBytes)).toBe(true);
    expect(fs.readdirSync(path.join(bookDir, "manuscript", "v_1"))).toHaveLength(1);
    expect(repo.read({ id: created.chapterId }).kind).toBe("chapter");
  });

  it("字节保真：BOM、CRLF、注释和未知字段原样保留，仅正文变化", () => {
    const root = makeTempRoot();
    const originalText = [
      "---",
      "id: ch_existing",
      "order: 200",
      "title: 兼容章",
      "unknown: 保留字段",
      "# 注释必须保留",
      "---",
      "旧正文甲",
      "旧正文乙",
    ].join("\r\n");
    const originalBytes = Buffer.concat([
      Buffer.from([0xef, 0xbb, 0xbf]),
      Buffer.from(`${originalText}\r\n`, "utf8"),
    ]);
    const bookDir = makeBookWithChapter(root, originalBytes);
    const repo = mountWithRuntime(bookDir, root);

    const doc = readChapter(repo);
    expect(doc.hasBom).toBe(true);
    expect(doc.lineEnding).toBe("CRLF");
    const targetText = doc.rawText.replace("旧正文甲\r\n旧正文乙", "新正文甲\r\n新正文乙\r\n新正文丙");
    const saved = repo.save(
      makeSaveRequest({
        mountId: repo.mountId,
        targetText,
        targetHasBom: true,
        expectedFileHash: doc.fileHashHex,
      }),
    );
    expect(saved.status).toBe("saved");

    const afterBytes = fs.readFileSync(path.join(bookDir, "manuscript", "v_1", "第一章.md"));
    const expectedBytes = Buffer.concat([
      Buffer.from([0xef, 0xbb, 0xbf]),
      Buffer.from(targetText, "utf8"),
    ]);
    expect(afterBytes.equals(expectedBytes)).toBe(true);
    expect(afterBytes.toString("utf8")).toContain("unknown: 保留字段");
    expect(afterBytes.toString("utf8")).toContain("# 注释必须保留");
    expect(afterBytes.toString("utf8").includes("\r\n")).toBe(true);
    expect(repo.read({ id: "ch_existing" }).kind).toBe("chapter");
  });

  it("整文件基线不符：返回 Conflict 并保全当前外部版本、目标版本，不碰正式路径", () => {
    const root = makeTempRoot();
    const baseText = baseChapterText();
    const bookDir = makeBookWithChapter(root, Buffer.from(baseText, "utf8"));
    const repo = mountWithRuntime(bookDir, root);
    const officialPath = path.join(bookDir, "manuscript", "v_1", "第一章.md");
    const beforeBytes = fs.readFileSync(officialPath);
    const beforeStat = fs.statSync(officialPath);

    const targetText = baseText.replace("第二段。", "本机新稿。");
    const result = repo.save(
      makeSaveRequest({
        mountId: repo.mountId,
        targetText,
        expectedFileHash: "0".repeat(64),
      }),
    );

    expect(result.status).toBe("conflict");
    expect(result.reasonCode).toBe("baseline-mismatch");
    expect(result.ack).toBeNull();
    expect(result.currentOfficialHashHex).toBe(sha256(beforeBytes));

    const afterBytes = fs.readFileSync(officialPath);
    expect(afterBytes.equals(beforeBytes)).toBe(true);
    expect(fs.statSync(officialPath).ino).toBe(beforeStat.ino);

    expect(result.preservedVersions.basePath).toBeNull();
    expect(result.preservedVersions.targetPath).not.toBeNull();
    expect(result.preservedVersions.externalPath).not.toBeNull();
    expect(fs.readFileSync(result.preservedVersions.targetPath!).equals(
      Buffer.from(targetText, "utf8"),
    )).toBe(true);
    expect(fs.readFileSync(result.preservedVersions.externalPath!).equals(beforeBytes)).toBe(true);
    for (const p of [
      result.preservedVersions.targetPath,
      result.preservedVersions.externalPath,
    ]) {
      expect(p!.startsWith(path.join(root, "recovery"))).toBe(true);
      expect(p!.startsWith(bookDir)).toBe(false);
    }

    // 同一 saveId 重送返回同一 Conflict，不再次尝试发布
    const resend = repo.save(
      makeSaveRequest({
        mountId: repo.mountId,
        targetText,
        expectedFileHash: "0".repeat(64),
      }),
    );
    expect(resend).toEqual(result);
  });

  it("交换窗口外部写入：实际换出 Hx 被取回并保全，返回 Conflict(swapped-external)", () => {
    const root = makeTempRoot();
    const baseText = baseChapterText();
    const bookDir = makeBookWithChapter(root, Buffer.from(baseText, "utf8"));
    const repo = mountWithRuntime(bookDir, root);
    const officialPath = path.join(bookDir, "manuscript", "v_1", "第一章.md");
    const targetText = baseText.replace("第二段。", "本机目标稿。");
    const targetBytes = Buffer.from(targetText, "utf8");

    // 外部写者在最后一次基线复核之后、helper 交换之前写入 Hx
    const hxText = baseText.replace("第一段。", "外部窗口稿 Hx。").replace("第二段。", "外部第二段。");
    const hxBytes = Buffer.from(hxText, "utf8");
    const hxPath = path.join(root, "external-hx.md");
    fs.writeFileSync(hxPath, hxBytes);
    const wrapperPath = path.join(root, "swap-with-external.sh");
    fs.writeFileSync(
      wrapperPath,
      [
        "#!/bin/sh",
        "set -e",
        `cp "${hxPath}" "$2"`,
        `exec "${nativeHelper()}" "$1" "$2"`,
        "",
      ].join("\n"),
      { mode: 0o755 },
    );
    const racingRepo = mountV1Book(bookDir, {
      recoveryRoot: path.join(root, "recovery"),
      swapHelperPath: wrapperPath,
    });

    const result = racingRepo.save(
      makeSaveRequest({
        mountId: racingRepo.mountId,
        targetText,
        expectedFileHash: sha256(Buffer.from(baseText, "utf8")),
      }),
    );

    expect(result.status).toBe("conflict");
    expect(result.reasonCode).toBe("swapped-external");
    expect(result.ack).toBeNull();
    expect(result.actualSwappedOutHashHex).toBe(sha256(hxBytes));
    expect(result.currentOfficialHashHex).toBe(sha256(targetBytes));
    expect(fs.readFileSync(officialPath).equals(targetBytes)).toBe(true);

    const preserved = result.preservedVersions;
    expect(preserved.basePath).not.toBeNull();
    expect(preserved.targetPath).not.toBeNull();
    expect(preserved.swappedOutPath).not.toBeNull();
    expect(fs.readFileSync(preserved.swappedOutPath!).equals(hxBytes)).toBe(true);
    expect(fs.readFileSync(preserved.basePath!).equals(Buffer.from(baseText, "utf8"))).toBe(true);
    expect(fs.readFileSync(preserved.targetPath!).equals(targetBytes)).toBe(true);

    // 结果回执丢失后，全新恢复调用仍能从 journal + 等价证据取回同一结论
    fs.rmSync(path.join(path.dirname(preserved.targetPath!), "result.json"), { force: true });
    const recovered = racingRepo.recover("s_save_1");
    expect(recovered.kind).toBe("save_result");
    if (recovered.kind === "save_result") {
      expect(recovered.source).toBe("recovery");
      expect(recovered.status).toBe("conflict");
      expect(recovered.reasonCode).toBe("swapped-external");
      expect(recovered.actualSwappedOutHashHex).toBe(sha256(hxBytes));
    }
    expect(fs.readFileSync(preserved.swappedOutPath!).equals(hxBytes)).toBe(true);
    expect(repo.list().chapters).toHaveLength(1);
  });

  it("交换能力缺失：返回 Failed(swap-unavailable)，正式路径与目录保持原样", () => {
    const root = makeTempRoot();
    const baseText = baseChapterText();
    const bookDir = makeBookWithChapter(root, Buffer.from(baseText, "utf8"));
    const repo = mountV1Book(bookDir, { recoveryRoot: path.join(root, "recovery") });
    const officialPath = path.join(bookDir, "manuscript", "v_1", "第一章.md");
    const beforeBytes = fs.readFileSync(officialPath);
    const beforeEntries = fs.readdirSync(path.dirname(officialPath)).sort();

    const result = repo.save(
      makeSaveRequest({
        mountId: repo.mountId,
        targetText: baseText.replace("第二段。", "新稿。"),
      }),
    );
    expect(result.status).toBe("failed");
    expect(result.reasonCode).toBe("swap-unavailable");
    expect(result.ack).toBeNull();
    expect(fs.readFileSync(officialPath).equals(beforeBytes)).toBe(true);
    expect(fs.readdirSync(path.dirname(officialPath)).sort()).toEqual(beforeEntries);
    expect(result.preservedVersions.targetPath).not.toBeNull();
  });

  it("交换前终止：不冒认成功；恢复只报告 pre-swap-terminated，不再次交换", () => {
    const root = makeTempRoot();
    const baseText = baseChapterText();
    const bookDir = makeBookWithChapter(root, Buffer.from(baseText, "utf8"));
    const officialPath = path.join(bookDir, "manuscript", "v_1", "第一章.md");
    const beforeBytes = fs.readFileSync(officialPath);
    const noopHelper = path.join(root, "noop-helper.sh");
    fs.writeFileSync(noopHelper, "#!/bin/sh\nexit 75\n", { mode: 0o755 });

    const repo = mountV1Book(bookDir, {
      recoveryRoot: path.join(root, "recovery"),
      swapHelperPath: noopHelper,
    });
    const targetText = baseText.replace("第一段。", "目标甲。");
    const result = repo.save(makeSaveRequest({ mountId: repo.mountId, targetText }));

    expect(result.status).toBe("failed");
    expect(result.reasonCode).toBe("swap-failed");
    expect(result.ack).toBeNull();
    expect(fs.readFileSync(officialPath).equals(beforeBytes)).toBe(true);

    const sessionDir = path.dirname(result.preservedVersions.targetPath!);
    expect(
      fs.readdirSync(path.dirname(officialPath)).some((name) => name.startsWith(".zhibi-stage-")),
    ).toBe(true);
    fs.rmSync(path.join(sessionDir, "result.json"), { force: true });

    const recovered = repo.recover("s_save_1");
    expect(recovered.kind).toBe("save_result");
    if (recovered.kind === "save_result") {
      expect(recovered.status).toBe("failed");
      expect(recovered.reasonCode).toBe("pre-swap-terminated");
      expect(recovered.ack).toBeNull();
    }
    expect(fs.readFileSync(officialPath).equals(beforeBytes)).toBe(true);

    // 再恢复一次仍然只报告未交换，不会擅自补做
    const again = repo.recover("s_save_1");
    expect(again.kind === "save_result" && again.reasonCode).toBe("pre-swap-terminated");
    expect(fs.readFileSync(officialPath).equals(beforeBytes)).toBe(true);
  });

  it("结果回执丢失：正常交换后从等价耐久证据补 Saved(already-saved)；证据全缺时 Indeterminate", () => {
    const root = makeTempRoot();
    const baseText = baseChapterText();
    const bookDir = makeBookWithChapter(root, Buffer.from(baseText, "utf8"));
    const repo = mountWithRuntime(bookDir, root);
    const targetText = baseText.replace("第二段。", "目标乙。");
    const targetBytes = Buffer.from(targetText, "utf8");

    const saved = repo.save(makeSaveRequest({ mountId: repo.mountId, targetText }));
    expect(saved.status).toBe("saved");
    const sessionDir = path.dirname(saved.preservedVersions.targetPath!);

    fs.rmSync(path.join(sessionDir, "result.json"), { force: true });
    const recovered = repo.recover("s_save_1");
    expect(recovered.kind === "save_result" && recovered.status).toBe("saved");
    expect(recovered.kind === "save_result" && recovered.reasonCode).toBe("already-saved");
    expect(recovered.kind === "save_result" && recovered.ack?.fileHashHex).toBe(sha256(targetBytes));

    // 证据全部缺失：不得冒认 Saved
    fs.rmSync(path.join(sessionDir, "result.json"), { force: true });
    fs.rmSync(path.join(sessionDir, "swapped-out.md"), { force: true });
    fs.rmSync(path.join(sessionDir, "swap-verified.json"), { force: true });
    const missing = repo.recover("s_save_1");
    expect(missing.kind === "save_result" && missing.status).toBe("indeterminate");
    expect(missing.kind === "save_result" && missing.reasonCode).toBe("evidence-missing");
    expect(missing.kind === "save_result" && missing.ack).toBeNull();
  });

  it("同一已保存 saveId 重送不重写文件；换目标字节则 SAVE_ID_REUSED", () => {
    const root = makeTempRoot();
    const baseText = baseChapterText();
    const bookDir = makeBookWithChapter(root, Buffer.from(baseText, "utf8"));
    const repo = mountWithRuntime(bookDir, root);
    const officialPath = path.join(bookDir, "manuscript", "v_1", "第一章.md");
    const targetText = baseText.replace("第二段。", "重送目标。");

    const first = repo.save(makeSaveRequest({ mountId: repo.mountId, targetText }));
    expect(first.status).toBe("saved");
    const inode = fs.statSync(officialPath).ino;
    const mtime = fs.statSync(officialPath).mtimeMs;

    const resend = repo.save(makeSaveRequest({ mountId: repo.mountId, targetText }));
    expect(resend).toEqual(first);
    expect(fs.statSync(officialPath).ino).toBe(inode);
    expect(fs.statSync(officialPath).mtimeMs).toBe(mtime);

    expect(() =>
      repo.save(
        makeSaveRequest({
          mountId: repo.mountId,
          targetText: baseText.replace("第二段。", "另一份目标。"),
        }),
      ),
    ).toThrowError(BookSaveError);
  });

  it("Git 上下文：书在仓库子目录时切分支（章节字节未变）返回 Conflict 且不改动文件", () => {
    const root = makeTempRoot();
    const repoRoot = path.join(root, "repo");
    const bookDir = path.join(repoRoot, "books", "novel");
    const createdBook = createNewBook({ bookDir, title: "Git 子目录书" });
    expect(createdBook.ok).toBe(true);
    const baseText = baseChapterText();
    const officialPath = writeChapterFile(bookDir, "第一章.md", Buffer.from(baseText, "utf8"));
    fs.mkdirSync(path.join(repoRoot, ".git", "refs", "heads"), { recursive: true });
    fs.writeFileSync(path.join(repoRoot, ".git", "HEAD"), "ref: refs/heads/main\n");
    fs.writeFileSync(path.join(repoRoot, ".git", "refs", "heads", "main"), `${"a".repeat(40)}\n`);

    const repo = mountWithRuntime(bookDir, root);
    const beforeBytes = fs.readFileSync(officialPath);

    // 切换分支：HEAD 与 ref 改变，但章节文件字节完全未变
    fs.writeFileSync(path.join(repoRoot, ".git", "HEAD"), "ref: refs/heads/feature\n");
    fs.writeFileSync(
      path.join(repoRoot, ".git", "refs", "heads", "feature"),
      `${"b".repeat(40)}\n`,
    );

    const result = repo.save(
      makeSaveRequest({ mountId: repo.mountId, targetText: baseText.replace("第一段。", "切换后目标。") }),
    );
    expect(result.status).toBe("conflict");
    expect(result.reasonCode).toBe("checkout-changed");
    expect(result.ack).toBeNull();
    expect(fs.readFileSync(officialPath).equals(beforeBytes)).toBe(true);
    expect(result.preservedVersions.targetPath).not.toBeNull();
  });

  it("Git 指针与 linked worktree：gitdir 指针、commondir 与 packed-refs 可识别，检出变化保守拒绝", () => {
    const root = makeTempRoot();
    const bookDir = path.join(root, "worktree-book");
    const createdBook = createNewBook({ bookDir, title: "Worktree 书" });
    expect(createdBook.ok).toBe(true);
    const baseText = baseChapterText();
    const officialPath = writeChapterFile(bookDir, "第一章.md", Buffer.from(baseText, "utf8"));

    const commonDir = path.join(root, "main-repo", ".git");
    const worktreeGitDir = path.join(commonDir, "worktrees", "novel");
    fs.mkdirSync(worktreeGitDir, { recursive: true });
    fs.writeFileSync(path.join(commonDir, "packed-refs"), `${"c".repeat(40)} refs/heads/main\n`);
    fs.writeFileSync(path.join(worktreeGitDir, "commondir"), "../..\n");
    fs.writeFileSync(path.join(worktreeGitDir, "HEAD"), "ref: refs/heads/main\n");
    fs.writeFileSync(path.join(bookDir, ".git"), `gitdir: ${worktreeGitDir}\n`);

    const repo = mountWithRuntime(bookDir, root);
    const targetText = baseText.replace("第二段。", "worktree 目标。");
    const result = repo.save(makeSaveRequest({ mountId: repo.mountId, targetText }));
    expect(result.status).toBe("saved");

    // 换一个 HEAD 后，同一检出必须保守拒绝
    fs.writeFileSync(path.join(worktreeGitDir, "HEAD"), "ref: refs/heads/other\n");
    const nextText = targetText.replace("第二段。", "worktree 第二目标。");
    const blocked = repo.save({
      mountId: repo.mountId,
      chapterId: "ch_existing",
      saveId: "s_save_2",
      editSeq: 2,
      expectedFileHash: sha256(fs.readFileSync(officialPath)),
      target: { rawText: nextText, hasBom: false },
    });
    expect(blocked.status).toBe("conflict");
    expect(blocked.reasonCode).toBe("checkout-changed");
    expect(fs.readFileSync(officialPath).equals(Buffer.from(targetText, "utf8"))).toBe(true);
  });

  it("外改时从请求保全带 BOM/CRLF 的真正 H0；预览逐字节核对且可在删章后读取", () => {
    const root = makeTempRoot();
    const original = Buffer.from(`﻿${baseChapterText().replaceAll("\n", "\r\n")}`);
    const bookDir = makeBookWithChapter(root, original);
    const repo = mountWithRuntime(bookDir, root);
    const doc = readChapter(repo);
    const officialPath = path.join(bookDir, doc.relPath);
    const request = editorSnapshot(doc, "origin_bytes", 2, doc.rawText.replace("第二段。", "本机稿。"));
    const external = Buffer.from(baseChapterText().replace("第二段。", "外部稿。"));
    fs.writeFileSync(officialPath, external);

    expect(() => repo.save({ ...request, base: { rawText: doc.rawText, hasBom: false } }))
      .toThrow(expect.objectContaining({ code: "INVALID_SAVE_REQUEST" }));
    expect(repo.listRecoveries()).toHaveLength(0);
    const conflict = repo.save(request);
    expect(conflict).toMatchObject({
      status: "conflict",
      reasonCode: "baseline-mismatch",
      mountId: repo.mountId,
      editSessionId: request.editSessionId,
      expectedFileHash: sha256(original),
      currentOfficialHashHex: sha256(external),
      ack: null,
    });
    expect(fs.readFileSync(conflict.preservedVersions.basePath!)).toEqual(original);
    expect(fs.readFileSync(officialPath)).toEqual(external);
    fs.unlinkSync(officialPath);

    const reopened = mountWithRuntime(bookDir, root);
    const resultPath = path.join(path.dirname(conflict.preservedVersions.basePath!), "result.json");
    const before = fs.statSync(resultPath);
    const detail = reopened.readRecovery(request.saveId);
    expect(detail.result).toMatchObject({ mountId: reopened.mountId, editSessionId: request.editSessionId });
    expect(detail.base).toMatchObject({ fileHashHex: sha256(original), body: "第一段。\n第二段。\n" });
    expect(encodeTargetSnapshot(detail.base!.snapshot)).toEqual(original);
    expect(encodeTargetSnapshot(detail.target.snapshot)).toEqual(encodeTargetSnapshot(request.target));
    expect(encodeTargetSnapshot(detail.external!.snapshot)).toEqual(external);
    expect(detail.swappedOut).toBeNull();
    expect(fs.statSync(resultPath).ino).toBe(before.ino);
    expect(fs.statSync(resultPath).mtimeMs).toBe(before.mtimeMs);
    expect(fs.existsSync(officialPath)).toBe(false);

    fs.writeFileSync(conflict.preservedVersions.externalPath!, "外部版本的副本已损坏");
    expect(reopened.readRecovery(request.saveId).external).toBeNull();
    fs.writeFileSync(conflict.preservedVersions.targetPath!, "目标版本的副本已损坏");
    expect(() => reopened.readRecovery(request.saveId)).toThrow(expect.objectContaining({ code: "CORRUPT_SAVE_RECORD" }));
  });

  it("草稿只写恢复区，章已移走仍可保留空标题正文，较旧序号晚到时最新稿优先", () => {
    const root = makeTempRoot();
    const bookDir = makeBookWithChapter(root, Buffer.from(baseChapterText()));
    const repo = mountWithRuntime(bookDir, root);
    const doc = readChapter(repo);
    expect(doc.checkoutToken).toBe("none");
    const officialPath = path.join(bookDir, doc.relPath);
    const movedPath = path.join(root, "removed-from-manuscript.md");
    fs.renameSync(officialPath, movedPath);

    const latest = editorSnapshot(doc, "draft_latest", 8,
      doc.rawText.replace("title: 旧章题", 'title: ""').replace("第二段。", "最新的已确认文字。"));
    const older = editorSnapshot(doc, "draft_older", 7, doc.rawText.replace("第二段。", "较早文字。"));
    const receipt = repo.preserveDraft(latest);
    expect(receipt).toEqual({
      mountId: repo.mountId,
      chapterId: doc.id,
      editSessionId: latest.editSessionId,
      saveId: latest.saveId,
      editSeq: 8,
      targetHashHex: sha256(encodeTargetSnapshot(latest.target)),
    });
    repo.preserveDraft(older);
    expect(repo.preserveDraft(latest)).toEqual(receipt);
    expect(repo.listRecoveries().map((candidate) => candidate.saveId)).toEqual([latest.saveId, older.saveId]);
    expect(repo.listRecoveries()[0]).toMatchObject({ operation: "draft", editSessionId: latest.editSessionId, status: "pending" });
    expect(() => repo.preserveDraft({ ...latest, target: older.target }))
      .toThrow(expect.objectContaining({ code: "SAVE_ID_REUSED" }));
    expect(() => repo.preserveDraft({ ...latest, relPath: "manuscript/../外部.md" }))
      .toThrow(expect.objectContaining({ code: "INVALID_SAVE_REQUEST" }));
    expect(() => repo.preserveDraft({ ...latest, saveId: "draft_bad_order", target: {
      ...latest.target, rawText: latest.target.rawText.replace("order: 100", "order: 0"),
    } })).toThrow(expect.objectContaining({ code: "INVALID_SAVE_REQUEST" }));
    expect(() => repo.preserveDraft({ ...latest, saveId: "draft_bad_pov", target: {
      ...latest.target, rawText: latest.target.rawText.replace('title: ""', 'title: ""\npov: {mode: invalid}'),
    } })).toThrow(expect.objectContaining({ code: "INVALID_SAVE_REQUEST" }));
    expect(() => repo.save({ ...latest, saveId: "save_empty_title" }))
      .toThrow(expect.objectContaining({ code: "INVALID_SAVE_REQUEST" }));

    const reopened = mountWithRuntime(bookDir, root);
    expect(reopened.preserveDraft({ ...latest, mountId: reopened.mountId })).toEqual({ ...receipt, mountId: reopened.mountId });
    expect(reopened.readRecovery(latest.saveId)).toMatchObject({
      result: null,
      target: { snapshot: latest.target, title: null, body: "第一段。\n最新的已确认文字。\n" },
    });
    expect(fs.existsSync(officialPath)).toBe(false);
    expect(fs.readFileSync(movedPath)).toEqual(Buffer.from(baseChapterText()));
  });

  it("冷开采用恢复原件可还原旧章头，不能借来源 ID 夹带调序或伪造不同章序的草稿", () => {
    const root = makeTempRoot();
    const bookDir = makeBookWithChapter(root, Buffer.from(baseChapterText()));
    const repo = mountWithRuntime(bookDir, root);
    const original = readChapter(repo);
    const file = path.join(bookDir, original.relPath);
    const saved = editorSnapshot(original, "r2_order", 2, original.rawText + "要保住这句。");
    repo.preserveDraft(saved);
    const newer = original.rawText.replace("order: 100", "order: 125");
    fs.writeFileSync(file, newer);

    const cold = mountWithRuntime(bookDir, root);
    const current = readChapter(cold);
    const adopt = { ...editorSnapshot(current, "r2_confirm", 1, saved.target.rawText), recoverySaveId: saved.saveId };
    const change = editorSnapshot(current, "arbitrary_order", 2, current.rawText.replace("order: 125", "order: 126"));
    expect(() => cold.save({ ...change, recoverySaveId: saved.saveId })).toThrow(/章序/);
    cold.preserveDraft(change);
    expect(() => cold.save({ ...change, saveId: "try_other", recoverySaveId: change.saveId })).toThrow(/章序/);
    expect(() => cold.save({ ...adopt, saveId: "not_recovery", recoverySaveId: undefined })).toThrow(/章序/);
    expect(fs.readFileSync(file, "utf8")).toBe(newer);
    expect(cold.save(adopt)).toMatchObject({ status: "saved", saveId: adopt.saveId });
    expect(fs.readFileSync(file)).toEqual(encodeTargetSnapshot(saved.target));
    expect(readChapter(cold).order).toBe(100);
  });

  it("仅正式采用成功才隐藏对应来源，后续最新草稿仍可预览和采用", () => {
    const root = makeTempRoot();
    const bookDir = makeBookWithChapter(root, Buffer.from(baseChapterText()));
    const repo = mountWithRuntime(bookDir, root);
    const doc = readChapter(repo);
    const officialPath = path.join(bookDir, doc.relPath);
    const adopted = editorSnapshot(doc, "draft_adopt", 4, doc.rawText.replace("第二段。", "原恢复稿。"));
    const newer = editorSnapshot(doc, "draft_keep", 5, doc.rawText.replace("第二段。", "继续编辑的稿。"));
    repo.preserveDraft(adopted);
    repo.preserveDraft(newer);
    const attempt = { ...adopted, saveId: "adopt_attempt", recoverySaveId: adopted.saveId };
    const external = Buffer.from(doc.rawText.replace("第一段。", "比较期间新外改。"));
    fs.writeFileSync(officialPath, external);
    expect(repo.save(attempt)).toMatchObject({ status: "conflict", reasonCode: "baseline-mismatch" });
    expect(repo.listRecoveries().map((candidate) => candidate.saveId)).toContain(adopted.saveId);

    const current = readChapter(repo);
    const confirmed = {
      ...editorSnapshot(current, "adopt_confirmed", 6, adopted.target.rawText.replace("第一段。", "确认后的合并。")),
      recoverySaveId: adopted.saveId,
    };
    expect(repo.save(confirmed)).toMatchObject({ status: "saved", editSessionId: confirmed.editSessionId });
    const after = fs.statSync(officialPath);
    expect(repo.save(confirmed).status).toBe("saved");
    expect(fs.statSync(officialPath).ino).toBe(after.ino);
    expect(fs.readFileSync(officialPath)).toEqual(encodeTargetSnapshot(confirmed.target));
    const reopened = mountWithRuntime(bookDir, root);
    expect(reopened.listRecoveries().map((candidate) => candidate.saveId)).not.toContain(adopted.saveId);
    expect(reopened.listRecoveries().map((candidate) => candidate.saveId)).toContain(newer.saveId);
    expect(reopened.readRecovery(adopted.saveId).target.snapshot).toEqual(adopted.target);
    expect(reopened.readRecovery(newer.saveId).target.snapshot).toEqual(newer.target);
  });

  it("冷恢复只核对，热重连以同会话原请求发布一次；旧成果回执随现版失效", () => {
    const root = makeTempRoot();
    const bookDir = makeBookWithChapter(root, Buffer.from(baseChapterText()));
    const interrupted = mountInterruptedBeforeSwap(bookDir, root);
    const doc = readChapter(interrupted);
    const officialPath = path.join(bookDir, doc.relPath);
    const request = editorSnapshot(doc, "hot_retry", 9, doc.rawText.replace("第二段。", "续写只落一次。"));
    const stopped = interrupted.save(request);
    expect(stopped).toMatchObject({ status: "failed", reasonCode: "swap-failed", ack: null });
    const sessionDir = path.dirname(stopped.preservedVersions.targetPath!);
    const journalPath = path.join(sessionDir, "journal.json");
    const { stageIdentity, ...stagedBeforeRegistration } = JSON.parse(fs.readFileSync(journalPath, "utf8"));
    expect(stageIdentity).toBeDefined();
    fs.writeFileSync(journalPath, JSON.stringify(stagedBeforeRegistration));
    fs.unlinkSync(path.join(sessionDir, "result.json"));
    const oldInode = fs.statSync(officialPath).ino;

    const reopened = mountWithRuntime(bookDir, root);
    expect(reopened.recover(request.saveId)).toMatchObject({
      status: "failed", reasonCode: "pre-swap-terminated", mountId: reopened.mountId, editSessionId: request.editSessionId, ack: null,
    });
    expect(reopened.recover(request.saveId)).toMatchObject({ reasonCode: "pre-swap-terminated", ack: null });
    expect(fs.statSync(officialPath).ino).toBe(oldInode);
    const retry = { ...request, mountId: reopened.mountId };
    for (const changed of [
      { editSeq: 10 }, { editSessionId: "other-session" },
      { expectedCheckoutToken: null }, { expectedFileHash: "f".repeat(64), base: undefined },
    ]) {
      expect(() => reopened.save({ ...retry, ...changed })).toThrow(expect.objectContaining({ code: "SAVE_ID_REUSED" }));
    }
    expect(fs.readFileSync(officialPath)).toEqual(encodeTargetSnapshot(request.base!));
    const saved = reopened.save(retry);
    expect(saved).toMatchObject({ status: "saved", mountId: reopened.mountId, editSessionId: request.editSessionId,
      ack: { saveId: request.saveId, editSeq: request.editSeq, fileHashHex: sha256(encodeTargetSnapshot(request.target)) } });
    const newInode = fs.statSync(officialPath).ino;
    expect(newInode).not.toBe(oldInode);
    expect(reopened.save(retry)).toEqual(saved);
    expect(fs.statSync(officialPath).ino).toBe(newInode);

    const later = Buffer.from(doc.rawText.replace("第二段。", "另一次保存的现版。"));
    fs.writeFileSync(officialPath, later);
    const laterMount = mountWithRuntime(bookDir, root);
    const current = { status: "conflict", reasonCode: "baseline-mismatch", mountId: laterMount.mountId,
      currentOfficialHashHex: sha256(later), ack: null };
    expect(laterMount.save({ ...request, mountId: laterMount.mountId })).toMatchObject(current);
    expect(laterMount.recover(request.saveId)).toMatchObject(current);
    expect(laterMount.readRecovery(request.saveId).result).toMatchObject(current);
    expect(fs.readFileSync(officialPath)).toEqual(later);
    expect(fs.statSync(officialPath).ino).toBe(newInode);
  });

  it("正式路径已是 H2 时，恢复从真实交换留下的暂存件取回 Hx，重送也不交换", () => {
    const root = makeTempRoot();
    const bookDir = makeBookWithChapter(root, Buffer.from(baseChapterText()));
    const interrupted = mountInterruptedBeforeSwap(bookDir, root);
    const doc = readChapter(interrupted);
    const officialPath = path.join(bookDir, doc.relPath);
    const request = editorSnapshot(doc, "h2_after_exchange", 4, doc.rawText.replace("第二段。", "本机合并稿 H1。"));
    const interruptedResult = interrupted.save(request);
    expect(interruptedResult.reasonCode).toBe("swap-failed");
    const sessionDir = path.dirname(interruptedResult.preservedVersions.targetPath!);
    const stagePath = path.join(path.dirname(officialPath), `.zhibi-stage-${request.saveId}`);
    const hx = Buffer.from(doc.rawText.replace("第二段。", "真实换出稿 Hx。"));
    const h2 = Buffer.from(doc.rawText.replace("第二段。", "随后落盘的 H2。"));
    fs.writeFileSync(officialPath, hx);
    const swap = spawnSync(nativeHelper(), [stagePath, officialPath], { encoding: "utf8" });
    expect(swap.status, swap.stderr).toBe(0);
    expect(fs.readFileSync(stagePath)).toEqual(hx);
    expect(fs.readFileSync(officialPath)).toEqual(encodeTargetSnapshot(request.target));
    fs.writeFileSync(officialPath, h2);
    fs.unlinkSync(path.join(sessionDir, "result.json"));
    const h2Stat = fs.statSync(officialPath);
    expect(fs.existsSync(path.join(sessionDir, "swap-verified.json"))).toBe(false);

    const reopened = mountWithRuntime(bookDir, root);
    const recovered = reopened.recover(request.saveId);
    expect(recovered).toMatchObject({
      status: "conflict", reasonCode: "swapped-external", source: "recovery", ack: null,
      currentOfficialHashHex: sha256(h2), actualSwappedOutHashHex: sha256(hx), mountId: reopened.mountId,
    });
    const detail = reopened.readRecovery(request.saveId);
    expect(encodeTargetSnapshot(detail.swappedOut!.snapshot)).toEqual(hx);
    expect(encodeTargetSnapshot(detail.external!.snapshot)).toEqual(h2);
    expect(encodeTargetSnapshot(detail.base!.snapshot)).toEqual(encodeTargetSnapshot(request.base!));
    expect(detail.target.snapshot).toEqual(request.target);
    expect(fs.existsSync(stagePath)).toBe(false);
    expect(reopened.save({ ...request, mountId: reopened.mountId })).toMatchObject({
      status: "conflict", reasonCode: "swapped-external", currentOfficialHashHex: sha256(h2), ack: null,
    });
    expect(fs.statSync(officialPath).ino).toBe(h2Stat.ino);
    expect(fs.statSync(officialPath).mtimeMs).toBe(h2Stat.mtimeMs);
    expect(fs.readFileSync(officialPath)).toEqual(h2);
  });

  it("同路径卷目录换了 inode 或被换成越界链接时，原保存重送不能使用替代目录", () => {
    const root = makeTempRoot();
    const bookDir = makeBookWithChapter(root, Buffer.from(baseChapterText()));
    const interrupted = mountInterruptedBeforeSwap(bookDir, root);
    const doc = readChapter(interrupted);
    const officialPath = path.join(bookDir, doc.relPath);
    const request = editorSnapshot(doc, "directory_swap", 5, doc.rawText.replace("第二段。", "仍在恢复区的稿。"));
    expect(interrupted.save(request)).toMatchObject({ reasonCode: "swap-failed" });
    const volume = path.dirname(officialPath);
    const oldVolume = path.join(root, "original-volume");
    const outside = path.join(root, "outside-volume");
    fs.renameSync(volume, oldVolume);
    fs.mkdirSync(volume);
    const stageName = `.zhibi-stage-${request.saveId}`;
    fs.writeFileSync(officialPath, encodeTargetSnapshot(request.base!));
    fs.writeFileSync(path.join(volume, stageName), encodeTargetSnapshot(request.target));

    const reopened = mountWithRuntime(bookDir, root);
    const retry = { ...request, mountId: reopened.mountId };
    expect(reopened.recover(request.saveId)).toMatchObject({ status: "conflict", reasonCode: "path-changed", ack: null });
    expect(reopened.save(retry)).toMatchObject({ status: "conflict", reasonCode: "path-changed", ack: null });
    expect(fs.readFileSync(officialPath)).toEqual(encodeTargetSnapshot(request.base!));
    fs.renameSync(volume, outside);
    fs.symlinkSync(outside, volume, "dir");
    expect(reopened.recover(request.saveId)).toMatchObject({ currentOfficialHashHex: null, ack: null });
    expect(reopened.readRecovery(request.saveId).target.snapshot).toEqual(request.target);
    expect(fs.readFileSync(path.join(outside, path.basename(officialPath)))).toEqual(encodeTargetSnapshot(request.base!));
    expect(fs.readFileSync(path.join(outside, stageName))).toEqual(encodeTargetSnapshot(request.target));
    expect(fs.readFileSync(path.join(oldVolume, stageName))).toEqual(encodeTargetSnapshot(request.target));
  });

  it("最终复核后卷目录被替换，交换进程核对目录身份并退出", () => {
    const root = makeTempRoot();
    const bookDir = makeBookWithChapter(root, Buffer.from(baseChapterText()));
    const repo = mountWithRuntime(bookDir, root);
    const doc = readChapter(repo);
    const request = editorSnapshot(doc, "parent_replaced_at_spawn", 3, doc.rawText.replace("第二段。", "只留恢复区。"));
    const officialPath = path.join(repo.realBookRoot, doc.relPath);
    const volume = path.dirname(officialPath);
    const originalVolume = path.join(root, "original-volume");
    const launch = childProcess.spawnSync;
    const spy = vi.spyOn(childProcess, "spawnSync").mockImplementation((command, args, options) => {
      if (command === "/bin/sh" && args?.[2] === "book-rename-swap") {
        fs.renameSync(volume, originalVolume);
        fs.mkdirSync(volume);
        fs.writeFileSync(officialPath, encodeTargetSnapshot(request.base!));
        fs.writeFileSync(path.join(volume, `.zhibi-stage-${request.saveId}`), encodeTargetSnapshot(request.target));
      }
      return launch(command, args, options);
    });
    syncBuiltinESMExports();
    try {
      expect(repo.save(request)).toMatchObject({ status: "conflict", reasonCode: "path-changed", ack: null });
      expect(fs.readFileSync(officialPath)).toEqual(encodeTargetSnapshot(request.base!));
      expect(fs.readFileSync(path.join(originalVolume, path.basename(officialPath)))).toEqual(encodeTargetSnapshot(request.base!));
      expect(repo.readRecovery(request.saveId).target.snapshot).toEqual(request.target);
    } finally {
      spy.mockRestore();
      syncBuiltinESMExports();
    }
  });

  it("两个 linked worktree 分别绑定恢复记录，同 commit 切分支后只能按新读取的检出发起新保存", () => {
    const root = makeTempRoot();
    const bookDir = makeBookWithChapter(root, Buffer.from(baseChapterText()));
    const secondBook = path.join(root, "second-worktree");
    writeChapterFile(secondBook, "第一章.md", Buffer.from(baseChapterText()));
    fs.copyFileSync(path.join(bookDir, "outline.yaml"), path.join(secondBook, "outline.yaml"));
    const commonDir = path.join(root, "shared", ".git");
    const worktrees = ["first", "second"].map((name) => path.join(commonDir, "worktrees", name));
    for (const gitDir of worktrees) {
      fs.mkdirSync(gitDir, { recursive: true });
      fs.writeFileSync(path.join(gitDir, "commondir"), "../..\n");
      fs.writeFileSync(path.join(gitDir, "HEAD"), "ref: refs/heads/first\n");
    }
    fs.writeFileSync(path.join(bookDir, ".git"), `gitdir: ${worktrees[0]}\n`);
    fs.writeFileSync(path.join(secondBook, ".git"), `gitdir: ${worktrees[1]}\n`);
    const commit = "a".repeat(40);
    fs.writeFileSync(path.join(commonDir, "packed-refs"), `${commit} refs/heads/first\n${commit} refs/heads/second\n`);
    const interrupted = mountInterruptedBeforeSwap(bookDir, root);
    const currentWriter = mountWithRuntime(bookDir, root);
    const other = mountWithRuntime(secondBook, root);
    const doc = readChapter(interrupted);
    const otherDoc = readChapter(other);
    expect(doc.checkoutToken).toMatch(/^git:[0-9a-f]{64}$/);
    expect(otherDoc.checkoutToken).toMatch(/^git:[0-9a-f]{64}$/);
    expect(otherDoc.checkoutToken).not.toBe(doc.checkoutToken);
    expect(otherDoc.fileHashHex).toBe(doc.fileHashHex);
    const pending = editorSnapshot(doc, "branch_pending", 1, doc.rawText.replace("第二段。", "原分支未发布稿。"));
    expect(interrupted.save(pending).reasonCode).toBe("swap-failed");
    expect(other.listRecoveries()).toEqual([]);
    expect(() => other.readRecovery(pending.saveId)).toThrow(expect.objectContaining({ code: "UNKNOWN_SAVE_ID" }));

    fs.writeFileSync(path.join(worktrees[0]!, "HEAD"), "ref: refs/heads/second\n");
    const current = readChapter(currentWriter);
    expect(current.checkoutToken).not.toBe(doc.checkoutToken);
    expect(current.fileHashHex).toBe(doc.fileHashHex);
    expect(readChapter(other).checkoutToken).toBe(otherDoc.checkoutToken);
    const reopened = mountWithRuntime(bookDir, root);
    expect(reopened.save({ ...pending, mountId: reopened.mountId })).toMatchObject({
      status: "conflict", reasonCode: "checkout-changed", ack: null, currentOfficialHashHex: doc.fileHashHex,
    });
    expect(readChapter(reopened).fileHashHex).toBe(doc.fileHashHex);
    // 原挂载重新读取后也可以用新分支的基线保存，无须沿用挂载时的分支。
    const fresh = editorSnapshot(current, "fresh_branch", 2, current.rawText.replace("第二段。", "新分支的正式稿。"));
    expect(currentWriter.save(fresh).status).toBe("saved");
    expect(readChapter(other).fileHashHex).toBe(otherDoc.fileHashHex);
    expect(reopened.readRecovery(pending.saveId).target.snapshot).toEqual(pending.target);
    fs.writeFileSync(path.join(worktrees[0]!, "HEAD"), "ref: refs/heads/first\n");
    expect(currentWriter.recover(fresh.saveId)).toMatchObject({ status: "conflict", reasonCode: "checkout-changed", ack: null });
  });

  it("无法核对 Git HEAD 时，读取和保留草稿可用，显式 null 检出标识阻止正式写入", () => {
    const root = makeTempRoot();
    const bookDir = makeBookWithChapter(root, Buffer.from(baseChapterText()));
    fs.mkdirSync(path.join(bookDir, ".git"));
    fs.writeFileSync(path.join(bookDir, ".git", "HEAD"), "无法解释的 HEAD\n");
    const repo = mountWithRuntime(bookDir, root);
    const doc = readChapter(repo);
    expect(doc.checkoutToken).toBeNull();
    const request = editorSnapshot(doc, "unknown_checkout", 1, doc.rawText.replace("第二段。", "保全未确认检出稿。"));
    expect(repo.save(request)).toMatchObject({ status: "conflict", reasonCode: "checkout-unconfirmed", ack: null });
    expect(repo.preserveDraft({ ...request, saveId: "unknown_checkout_draft" })).toMatchObject({ editSeq: 1 });
    expect(readChapter(repo).rawText).toBe(doc.rawText);
  });

  it("工作区端口：保存、草稿、预览与恢复可用，释放客户端关闭 DOM 端口", async () => {
    const root = makeTempRoot();
    const baseText = baseChapterText();
    const bookDir = makeBookWithChapter(root, Buffer.from(baseText, "utf8"));
    const repo = mountWithRuntime(bookDir, root);
    const channel = new MessageChannel();
    const server = serveWorkspacePort(wrapNodePort(channel.port1), repo);
    if (!(channel.port2 instanceof globalThis.MessagePort)) throw new Error("需要真实的 DOM MessagePort");
    const client = connectWorkspacePort(wrapDomMessagePort(channel.port2));

    const created = await client.createChapter({
      mountId: repo.mountId,
      saveId: "s_port_create",
      editSeq: 1,
      volumeId: "v_1",
      title: "端口新章",
    });
    expect(created.status).toBe("saved");

    const listing = await client.list();
    expect(listing.chapters.some((c) => c.id === created.chapterId)).toBe(true);

    const doc = (await client.read({ id: "ch_existing" })) as BookChapterDocument;
    const targetText = doc.rawText.replace("第二段。", "端口保存。");
    const saved = await client.save({
      mountId: repo.mountId,
      chapterId: "ch_existing",
      saveId: "s_port_save",
      editSeq: 2,
      expectedFileHash: doc.fileHashHex,
      target: { rawText: targetText, hasBom: false },
    });
    expect(saved.status).toBe("saved");
    expect(saved.ack?.saveId).toBe("s_port_save");

    const draft = editorSnapshot(doc, "s_port_draft", 3, doc.rawText.replace("第二段。", "端口草稿。"));
    const receipt = await client.preserveDraft(draft);
    expect(receipt).toMatchObject({ saveId: draft.saveId, editSessionId: draft.editSessionId, mountId: repo.mountId });
    expect(await client.readRecovery(receipt.saveId)).toMatchObject({ result: null, target: { snapshot: draft.target } });
    await expect(client.readRecovery("../book.md")).rejects.toMatchObject({ code: "INVALID_SAVE_REQUEST" });
    await expect(client.preserveDraft({ ...draft, relPath: "codex/entity.md" }))
      .rejects.toMatchObject({ code: "INVALID_SAVE_REQUEST" });
    const candidates = await client.listRecoveries();
    expect(candidates.map((c) => c.saveId).sort()).toEqual(["s_port_create", "s_port_draft", "s_port_save"]);

    const recovered = await client.recover("s_port_save");
    expect(recovered.kind).toBe("save_result");
    if (recovered.kind === "save_result") {
      expect(recovered.source).toBe("recovery");
      expect(recovered.status).toBe("saved");
    }

    const closed = new Promise<void>((resolve) => channel.port1.once("close", resolve));
    client.dispose();
    await closed;
    server.close();
  });
});
