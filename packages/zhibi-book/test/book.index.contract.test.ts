import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build } from "esbuild";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { parseChapterMarkdown } from "../src/parse.js";
import type { BookIndex, startBookIndex as startIndexType } from "../src/search-index.js";

const fixtureRoots: string[] = [];
const indexes: BookIndex[] = [];
let bundleDir: string;
let startBookIndex: typeof startIndexType;

beforeAll(async () => {
  bundleDir = fs.mkdtempSync(path.join(os.tmpdir(), "zhibi-index-bundle-"));
  fs.writeFileSync(path.join(bundleDir, "package.json"), '{"type":"module"}');
  // 真 Worker 需要同目录的 JS 入口；独立编译目录不触碰共享 dist。
  await build({
    entryPoints: ["search-index.ts", "search-worker.ts"].map((file) => fileURLToPath(new URL(`../src/${file}`, import.meta.url))),
    outdir: bundleDir,
    bundle: true,
    format: "esm",
    platform: "node",
    target: "node22",
    banner: { js: 'import { createRequire } from "node:module"; const require = createRequire(import.meta.url);' },
  });
  ({ startBookIndex } = await import(pathToFileURL(path.join(bundleDir, "search-index.js")).href));
});

afterEach(() => {
  for (const index of indexes.splice(0)) index.close();
  for (const dir of fixtureRoots.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

afterAll(() => {
  fs.rmSync(bundleDir, { recursive: true, force: true });
});

function tempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "zhibi-index-book-"));
  fixtureRoots.push(dir);
  return fs.realpathSync.native(dir);
}

function fixture() {
  const bookDir = tempDir();
  const bookId = "book_search_sample";
  const write = (relPath: string, content: string) => {
    const destination = path.join(bookDir, relPath);
    fs.mkdirSync(path.dirname(destination), { recursive: true });
    const staged = `${destination}.tmp`;
    fs.writeFileSync(staged, content, { flag: "wx" });
    fs.renameSync(staged, destination);
    return destination;
  };
  write("outline.yaml", [
    "format: zhibi-book", "formatVersion: 1", `id: ${bookId}`, "title: 样书", "volumes:",
    "  - {id: z_prior, title: 前卷}", "  - {id: a_later, title: 后卷}", "foreshadows: []", "",
  ].join("\n"));
  const chapter = (id: string, order: number, body: string, volume = "z_prior") =>
    write(`manuscript/${volume}/${id}.md`, `---\nid: ${id}\norder: ${order}\ntitle: ${id}\n---\n${body}`);
  const start = () => {
    const index = startBookIndex({ bookDir, realBookRoot: bookDir, bookId });
    indexes.push(index);
    return index;
  };
  return { bookDir, chapter, start, write, db: path.join(bookDir, ".zhibi/cache/index.sqlite") };
}

async function state(index: BookIndex, expected: "ready" | "unavailable") {
  await expect.poll(async () => (await index.find({ kind: "status" })).progress.state).toBe(expected);
  return (await index.find({ kind: "status" })).progress;
}

function source(file: string) {
  const parsed = parseChapterMarkdown(fs.readFileSync(file));
  if (!parsed.valid) throw new Error(parsed.message);
  return parsed;
}

function text(index: BookIndex, query: string) {
  return index.find({ kind: "text", query });
}

describe("M1.3 书库索引工作线程", () => {
  it("用真实 FTS5 冷建、召回原句和邻文，并保留 Unicode 与 BOM/CRLF 原件", async () => {
    const f = fixture();
    const path1 = f.chapter("ch_one", 1, "\n起初。\n  𠮷站在渡口。\n后来。\n  𠮷站在渡口。\n\"OR\" : * 还在等人！雾散了。\n见陆沉。不曾见陆沉。\n");
    fs.writeFileSync(path1, "﻿" + fs.readFileSync(path1, "utf8").replaceAll("\n", "\r\n"));
    const original = fs.readFileSync(path1);
    const { body, fileHashHex } = source(path1);
    const index = f.start();
    expect((await index.find({ kind: "status" })).progress).toEqual({ state: "building", indexed: 0, total: 0 });
    expect(await state(index, "ready")).toEqual({ state: "ready", indexed: 1, total: 1 });
    const hits = (await text(index, "𠮷")).hits;
    expect(hits).toHaveLength(2);
    for (const hit of hits) {
      expect(hit).toMatchObject({ quote: "  𠮷站在渡口。", needsContext: true, fileHashHex, chapterId: "ch_one" });
      expect(body.slice(hit.fromU16, hit.toU16)).toBe(hit.quote);
      expect(body.slice(hit.fromU16 + 2, hit.fromU16 + 4)).toBe("𠮷");
      expect(body.slice(hit.fromU16 - hit.prefix.length, hit.fromU16)).toBe(hit.prefix);
      expect(body.slice(hit.toU16, hit.toU16 + hit.suffix.length)).toBe(hit.suffix);
    }
    expect(hits[0]?.prefix).not.toBe(hits[1]?.prefix);
    expect((await text(index, '"OR" : *')).hits[0]?.quote).toBe('"OR" : * 还在等人！');
    expect((await text(index, "等人！雾")).hits[0]?.quote).toBe('"OR" : * 还在等人！雾散了。');
    const distinctSentence = (await text(index, "见陆沉")).hits.find(({ quote }) => quote === "见陆沉。");
    expect(distinctSentence?.needsContext).toBe(false);
    expect((await text(index, '" OR * NOT ')).hits).toEqual([]);
    expect(fs.readFileSync(path1)).toEqual(original);

    const db = new DatabaseSync(f.db, { readOnly: true });
    try {
      const row = db.prepare("SELECT count(*) AS n FROM fragments_fts WHERE fragments_fts MATCH ?").get('words:"渡口"');
      expect(row?.n).toBe(1);
    } finally {
      db.close();
    }
  });

  it("最后提及复核截止哈希和提及结束偏移，按卷顺排序且不误认复合词或共享别名", async () => {
    const f = fixture();
    f.write("codex/e_luchen.yaml", "id: e_luchen\nname: 陆沉\nkind: character\naliases: [陆七, 老客]\n");
    f.write("codex/e_other.yaml", "id: e_other\nname: 方二\nkind: character\naliases: [老客]\n");
    f.chapter("ch_earliest", 830, "陆沉在渡口。\n");
    f.chapter("ch_before", 1, "陆七收起了纸。\n", "a_later");
    const cutoffPath = f.chapter("ch_cutoff", 2, "史书记下大陆沉没。\n老客去了渡口。\n他认出陆七，转身而去。\n陆沉推门。\n", "a_later");
    f.chapter("ch_after", 3, "陆沉说了实话。\n", "a_later");
    const index = f.start();
    await state(index, "ready");
    const { body, fileHashHex } = source(cutoffPath);
    const mentionEnd = body.indexOf("陆七") + "陆七".length;
    const last = (offsetU16: number, hash = fileHashHex) => index.find({
      kind: "lastMention", entityId: "e_luchen", cutoff: { chapterId: "ch_cutoff", offsetU16, fileHashHex: hash },
    });
    expect((await last(mentionEnd - 1)).hits[0]?.chapterId).toBe("ch_before");
    expect((await last(mentionEnd - 1)).notice).toMatch(/别名/u);
    expect((await last(mentionEnd)).hits[0]?.quote).toBe("他认出陆七，转身而去。");
    expect((await last(body.length)).hits[0]?.quote).toBe("陆沉推门。");
    expect(await last(mentionEnd, "0".repeat(64))).toMatchObject({ hits: [], notice: expect.stringMatching(/版本/u) });
    const matches = (await text(index, "陆沉")).hits.map(({ quote }) => quote);
    expect(matches).toContain("陆沉在渡口。");
    expect(matches).not.toContain("史书记下大陆沉没。");
  });

  it("目录刷新重新验证角色身份与别名候选，而不要求正文更新", async () => {
    const f = fixture();
    f.write("codex/e_land.yaml", "id: e_land\nname: 陆沉\nkind: location\naliases: [陆七]\n");
    f.chapter("ch_mention", 1, "陆七收起了纸。\n");
    const cutoffPath = f.chapter("ch_end", 2, "灯熄灭了。\n");
    const { fileHashHex } = source(cutoffPath);
    const index = f.start();
    await state(index, "ready");
    const last = () => index.find({
      kind: "lastMention", entityId: "e_land", cutoff: { chapterId: "ch_end", offsetU16: 0, fileHashHex },
    });
    expect(await last()).toMatchObject({ hits: [], notice: expect.stringMatching(/角色/u) });
    f.write("codex/e_land.yaml", "id: e_land\nname: 陆沉\nkind: character\naliases: [陆七]\n");
    index.refresh();
    await state(index, "ready");
    expect((await last()).hits[0]?.quote).toBe("陆七收起了纸。");
  });

  it("只在最后提及实际依赖重复 order 先后时拒绝猜测", async () => {
    const f = fixture();
    f.write("codex/e_luchen.yaml", "id: e_luchen\nname: 陆沉\nkind: character\n");
    f.chapter("ch_a", 1, "陆沉在渡口。\n");
    f.chapter("ch_b", 1, "渡口起雾了。\n");
    const cutoffPath = f.chapter("ch_tail", 2, "陆沉回到渡口。\n");
    const { body, fileHashHex } = source(cutoffPath);
    const index = f.start();
    await state(index, "ready");
    const last = (offsetU16: number) => index.find({
      kind: "lastMention", entityId: "e_luchen", cutoff: { chapterId: "ch_tail", offsetU16, fileHashHex },
    });
    expect((await last(0)).hits[0]?.chapterId).toBe("ch_a");
    f.chapter("ch_b", 1, "陆沉看见有人。\n");
    index.refresh("ch_b");
    await state(index, "ready");
    expect(await last(0)).toMatchObject({ hits: [], notice: expect.stringMatching(/重复 order/u) });
    expect((await last(body.length)).hits[0]?.chapterId).toBe("ch_tail");
  });

  it("合并已知章通知、保留文件仓身份、复核热索引来源并在轮转后重建", async () => {
    const f = fixture();
    f.chapter("ch_one", 1, "初版在渡头。\n");
    f.chapter("ch_two", 2, "遥岸有江风。\n");
    f.chapter("ch_dup", 3, "冲突的正式章。\n");
    f.write("manuscript/orphan/copy.md", "---\nid: ch_dup\ntitle: 孤儿\n---\n孤儿章虽缺 order 仍参与查重。\n");
    const outside = path.join(tempDir(), "outside.md");
    fs.writeFileSync(outside, "---\nid: ch_outside\norder: 4\ntitle: 外部\n---\n不应读入越界。\n");
    fs.symlinkSync(outside, path.join(f.bookDir, "manuscript/z_prior/link.md"));
    let index = f.start();
    expect(await state(index, "ready")).toEqual({ state: "ready", indexed: 2, total: 2 });
    expect((await text(index, "冲突的正式章")).hits).toEqual([]);
    expect((await text(index, "不应读入越界")).hits).toEqual([]);
    f.chapter("ch_two", 2, "雁鸣落在北岸。\n");
    f.chapter("ch_one", 1, "较早一次保存。\n");
    index.refresh("ch_one");
    const newest = f.chapter("ch_one", 1, "新稿先过河。\n");
    index.refresh("ch_one");
    expect((await index.find({ kind: "status" })).progress.state).toBe("building");
    await state(index, "ready");
    expect((await text(index, "新稿")).hits[0]?.fileHashHex).toBe(source(newest).fileHashHex);
    expect((await text(index, "较早一次")).hits).toEqual([]);
    expect((await text(index, "雁鸣")).hits).toEqual([]);
    expect(await text(index, "江风")).toMatchObject({ hits: [], notice: expect.stringMatching(/来源已变化/u) });
    await state(index, "ready");
    expect((await text(index, "雁鸣")).hits[0]?.chapterId).toBe("ch_two");

    const moved = path.join(f.bookDir, "manuscript/a_later/moved.md");
    fs.mkdirSync(path.dirname(moved));
    fs.renameSync(newest, moved);
    f.chapter("ch_new", 4, "新建章落定。\n");
    index.refresh("ch_new");
    expect(await state(index, "ready")).toEqual({ state: "ready", indexed: 3, total: 3 });
    const beforeRotation = await text(index, "新稿");
    fs.renameSync(f.db, path.join(tempDir(), "rotated.sqlite"));
    expect(await text(index, "新稿")).toMatchObject({ hits: [], notice: expect.stringMatching(/正在更新/u) });
    await state(index, "ready");
    expect(await text(index, "新稿")).toEqual(beforeRotation);

    index.close();
    fs.writeFileSync(moved, fs.readFileSync(moved, "utf8").replace("新稿", "修订稿"));
    index = f.start();
    await state(index, "ready");
    expect((await text(index, "新稿")).hits).toEqual([]);
    const updated = await text(index, "修订稿");
    expect(updated.hits[0]?.fileHashHex).toBe(source(moved).fileHashHex);
    fs.unlinkSync(f.db);
    index.refresh();
    await state(index, "ready");
    expect(await text(index, "修订稿")).toEqual(updated);
    const pending = text(index, "修订稿");
    index.close();
    expect((await pending).progress.state).toBe("unavailable");
    expect(() => { index.refresh("ch_one"); index.close(); }).not.toThrow();
  });

  it("拒绝在旧库标记出现时连接 SQLite，并保全旧库与旁文件", async () => {
    const f = fixture();
    const originals = ["state.db", "state.db-wal", "state.db-shm"].map((file) => f.write(`.zhibi/${file}`, file));
    const index = f.start();
    await state(index, "unavailable");
    expect(fs.existsSync(f.db)).toBe(false);
    for (const file of originals) expect(fs.readFileSync(file, "utf8")).toBe(path.basename(file));
    expect(() => index.refresh()).not.toThrow();
    await state(index, "unavailable");
  });

  it("拒绝将缓存路径下的其他 SQLite 当成可覆盖的派生缓存", async () => {
    const f = fixture();
    fs.mkdirSync(path.dirname(f.db), { recursive: true });
    const unrelated = new DatabaseSync(f.db);
    try {
      unrelated.exec("CREATE TABLE original(value TEXT); INSERT INTO original VALUES ('保全原文件');");
    } finally {
      unrelated.close();
    }
    const original = fs.readFileSync(f.db);
    const index = f.start();
    await state(index, "unavailable");
    expect(fs.readFileSync(f.db)).toEqual(original);
  });

  it.each(["parent", "directory", "file", "hardlink", "sidecar"] as const)("拒绝链接缓存路径（%s）并保全目标", async (target) => {
    const f = fixture();
    const external = tempDir();
    const original = path.join(external, "keep");
    fs.writeFileSync(original, "不应写入");
    const cache = path.dirname(f.db);
    if (target === "parent") {
      fs.symlinkSync(external, path.dirname(cache));
    } else if (target === "directory") {
      fs.mkdirSync(path.dirname(cache));
      fs.symlinkSync(external, cache);
    } else {
      fs.mkdirSync(cache, { recursive: true });
      if (target === "hardlink") fs.linkSync(original, f.db);
      else fs.symlinkSync(original, target === "sidecar" ? `${f.db}-wal` : f.db);
    }
    const index = f.start();
    await state(index, "unavailable");
    expect(fs.readdirSync(external)).toEqual(["keep"]);
    expect(fs.readFileSync(original, "utf8")).toBe("不应写入");
  });

  it("同章正文与 %% 批注含同一关键词或角色名时仅命中正文、不泄漏批注到引文或邻文", async () => {
    const f = fixture();
    f.write("codex/e_luchen.yaml", "id: e_luchen\nname: 陆沉\nkind: character\naliases: [陆七]\n");
    const noteLine1 = "  %% 陆沉其实偷走了渡口钥匙";
    const noteLine2 = "\u3000%% 仅在批注出现的暗号玄武门";
    const body = [
      "陆沉站在渡口灯下。",
      noteLine1,
      "渡口起了大雾。",
      noteLine2,
      "远岸传来更声。",
    ].join("\n") + "\n";
    const chPath = f.chapter("ch_private", 1, body);
    const { fileHashHex } = source(chPath);
    const index = f.start();
    await state(index, "ready");

    // 1. 正文与 %% 批注含同一关键词「渡口」：仅返回正文两处，绝不返回批注行，且邻文不含 %% 或批注内容
    const portHits = (await text(index, "渡口")).hits;
    expect(portHits.map(({ quote }) => quote)).toEqual(["陆沉站在渡口灯下。", "渡口起了大雾。"]);
    for (const hit of portHits) {
      expect(hit.quote + hit.prefix + hit.suffix).not.toMatch(/%%|偷走了|钥匙|玄武门/u);
      expect(body.slice(hit.fromU16, hit.toU16)).toBe(hit.quote);
      expect(body.slice(hit.fromU16 - hit.prefix.length, hit.fromU16)).toBe(hit.prefix);
      expect(body.slice(hit.toU16, hit.toU16 + hit.suffix.length)).toBe(hit.suffix);
    }

    // 2. 正文与 %% 批注含同一角色名「陆沉」：全文检索和最后提及都只命中正文且邻文不泄密
    const nameHits = (await text(index, "陆沉")).hits;
    expect(nameHits.map(({ quote }) => quote)).toEqual(["陆沉站在渡口灯下。"]);
    expect(nameHits[0]!.prefix + nameHits[0]!.suffix).not.toMatch(/%%|偷走了|钥匙/u);

    const lastHit = (await index.find({
      kind: "lastMention",
      entityId: "e_luchen",
      cutoff: { chapterId: "ch_private", offsetU16: body.length, fileHashHex },
    })).hits;
    expect(lastHit).toHaveLength(1);
    expect(lastHit[0]!.quote).toBe("陆沉站在渡口灯下。");
    expect(lastHit[0]!.prefix + lastHit[0]!.suffix).not.toMatch(/%%|偷走了|钥匙/u);

    // 3. 仅在 %% 批注中出现的关键词与片段均零命中
    expect((await text(index, "玄武门")).hits).toEqual([]);
    expect((await text(index, "偷走了")).hits).toEqual([]);
  });
});
