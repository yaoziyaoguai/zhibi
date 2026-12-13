import { spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build } from "esbuild";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import {
  connectWorkspacePort, createNewBook, mountV1Book, serveWorkspacePort, wrapDomMessagePort,
  type BookMaintenanceInput, type BookRepository, type startBookIndex,
} from "../src/index.js";

const tools = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "zhibi-maintenance-tools-")));
const helper = path.join(tools, "rename-swap");
const modulePath = path.join(tools, "repository.js");
beforeAll(async () => {
  const compiled = spawnSync("cc", ["-O2", "-o", helper, fileURLToPath(new URL("../native/rename-swap.c", import.meta.url))]);
  expect(compiled.status, compiled.stderr?.toString()).toBe(0);
  fs.writeFileSync(path.join(tools, "package.json"), '{"type":"module"}');
  await build({
    entryPoints: ["repository", "search-worker", "search-index"].map(name =>
      fileURLToPath(new URL(`../src/${name}.ts`, import.meta.url))),
    outdir: tools, bundle: true, format: "esm", platform: "node", target: "node22",
    banner: { js: 'import { createRequire } from "node:module"; const require = createRequire(import.meta.url);' },
  });
});
afterAll(() => fs.rmSync(tools, { recursive: true, force: true }));
const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true });
});

function fixture(orders = [1, 2, 3]) {
  const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "zhibi-maintenance-")));
  roots.push(root);
  const book = path.join(root, "book");
  expect(createNewBook({ bookDir: book, title: "三次钟声" }).ok).toBe(true);
  const volume = path.join(book, "manuscript", "v_1");
  fs.mkdirSync(volume, { recursive: true });
  const chapters = orders.map((order, i) => {
    const file = path.join(volume, `${i}.md`);
    fs.writeFileSync(file, `\uFEFF---\r\nid: c${i}\r\ntitle: 钟声${i}\r\ncustom: {order: 9}\r\norder: ${order} # 章序\r\n---\r\n钟响${i}。\r\n钟声。又是钟声。`);
    return file;
  });
  const mount = (swapHelperPath = helper) => mountV1Book(book, { recoveryRoot: path.join(root, "recovery"), swapHelperPath });
  return { root, book, volume, chapters, outline: path.join(book, "outline.yaml"), mount, repo: mount() };
}

const move = { kind: "move", chapterId: "c1", direction: "up" } as const;
const plant = { kind: "plant", note: "钟里藏信", at: { chapter: "c0", after: "钟响0。" } } as const;

function apply(repo: BookRepository, command: BookMaintenanceInput) {
  const preview = repo.previewMaintenance(command);
  expect(preview.blockers).toEqual([]);
  const receipt = repo.applyMaintenance(command, preview.token!);
  expect(receipt.status, receipt.message).toBe("saved");
  return receipt;
}

function hash(file: string) {
  return crypto.createHash("sha256").update(fs.readFileSync(file)).digest("hex");
}

describe("书仓维护", () => {
  it("连续 1,2,3 的第二章能上移，预览只读，提交仅替换两处章头顺序", () => {
    const { repo, mount, chapters } = fixture();
    const contents = () => chapters.map(file => fs.readFileSync(file, "utf8"));
    const before = contents();
    const preview = repo.previewMaintenance(move);
    expect(preview.blockers).toEqual([]);
    expect(preview.canApply).toBe(true);
    expect(contents()).toEqual(before);
    const result = repo.applyMaintenance(move, preview.token!);
    expect(result.status).toBe("saved");
    expect(result.files).toHaveLength(2);
    expect(contents()).toEqual([before[0]!.replace("order: 1", "order: 2"), before[1]!.replace("order: 2", "order: 1"), before[2]]);
    expect(mount().list().chapters.map(c => c.id)).toEqual(["c1", "c0", "c2"]);
  });

  it("只从唯一正式原句登记，确认时重验", () => {
    const { repo, chapters, outline } = fixture();
    const before = fs.readFileSync(outline);
    const ambiguous: BookMaintenanceInput = { ...plant, at: { chapter: "c0", after: "钟声。" } };
    expect(repo.previewMaintenance(ambiguous)).toMatchObject({ canApply: false, token: null });
    const preview = repo.previewMaintenance(plant);
    fs.appendFileSync(chapters[0]!, "外改");
    expect(repo.applyMaintenance(plant, preview.token!).status).toBe("conflict");
    expect(fs.readFileSync(outline)).toEqual(before);
  });
});

describe("正式原句和局部 YAML", () => {
  it("用邻文消歧，登记、回收、撤销再冷开，保留清单注释、BOM 和 CRLF", () => {
    const { repo, mount, chapters, outline } = fixture();
    const before = "\uFEFF" + fs.readFileSync(outline, "utf8")
      .replace("foreshadows: []", "foreshadows: [] # 不能丢\nextra: {key: 1}").replaceAll("\n", "\r\n");
    fs.writeFileSync(outline, before);
    const chapterHashes = chapters.map(hash);
    const input = { ...plant, note: "信 #1\n藏在钟里", at: { chapter: "c0", after: "钟声。", prefix: "又是" } };
    const receipt = apply(repo, input);
    const id = receipt.foreshadowId!;
    expect(receipt.files).toMatchObject([{ relPath: "outline.yaml", fileHashHex: hash(outline) }]);
    const item = { id, note: input.note, plantedAt: input.at };
    const planted = before.replace("[]", `[${JSON.stringify(item)}]`);
    expect(fs.readFileSync(outline, "utf8")).toBe(planted);
    expect(mount().list().book.foreshadows).toEqual([item]);
    const at = { chapter: "c1", after: "钟响1。" };
    const resolve = { kind: "resolve", id, at } as const;
    const tooSoon = repo.previewMaintenance({ ...resolve, at: plant.at });
    expect(tooSoon).toMatchObject({ canApply: false, token: null });
    expect(tooSoon.blockers.join("")).toContain("回收早于埋设");
    expect(repo.previewMaintenance({ kind: "reopen", id }).canApply).toBe(false);
    apply(repo, resolve);
    expect(mount().list().book.foreshadows).toEqual([{ ...item, resolvedAt: at }]);
    expect(repo.previewMaintenance(resolve).canApply).toBe(false);
    expect(repo.previewMaintenance(move).blockers.join("")).toContain("回收早于埋设");
    apply(repo, { kind: "reopen", id });
    expect(fs.readFileSync(outline, "utf8")).toBe(planted);
    expect(mount().list().book.foreshadows).toEqual([item]);
    expect(chapters.map(hash)).toEqual(chapterHashes);
  });

  it("块式清单只改目标项，预定回收、其他伏笔、未知键和相邻注释逐字保留", () => {
    const { repo, outline } = fixture();
    const before = fs.readFileSync(outline, "utf8").replace("foreshadows: []", [
      "foreshadows:", "  - id: old # 手写", "    note: 旧信", "    plantedAt: {chapter: c0, edge: start}",
      "    dueAt: {chapter: c1, edge: end}", "    unknown: {extra: 保留} # 原注",
      "  - {id: other, note: 旧钟, plantedAt: {chapter: c2, edge: end}}",
      "extra: '#不变'",
    ].join("\n")).replaceAll("\n", "\r\n");
    fs.writeFileSync(outline, before);
    expect(repo.previewMaintenance(move).blockers.join("")).toContain("预计回收早于埋设");
    const at = { chapter: "c1", after: "钟响1。" };
    apply(repo, { kind: "resolve", id: "old", at });
    expect(fs.readFileSync(outline, "utf8")).toBe(before.replace("  - {id: other", `    resolvedAt: ${JSON.stringify(at)}\r\n  - {id: other`));
    apply(repo, { kind: "reopen", id: "old" });
    expect(fs.readFileSync(outline, "utf8")).toBe(before);
    apply(repo, plant);
    expect(repo.list().book.foreshadows.map(f => f.note)).toEqual(["旧信", "旧钟", plant.note]);
  });

  it("不能在撤销时抹掉扩展字段，不能修改带别名的 order，不能用章末伪造正式原句", () => {
    const { repo, outline, chapters } = fixture();
    const before = fs.readFileSync(outline, "utf8").replace("[]", [
      "[{id: old, note: 旧信, plantedAt: {chapter: c0, edge: start},",
      "resolvedAt: {chapter: c0, edge: end, custom: 保留}}]",
    ].join(" "));
    fs.writeFileSync(outline, before);
    expect(repo.previewMaintenance({ kind: "reopen", id: "old" })).toMatchObject({ token: null, canApply: false });
    expect(repo.previewMaintenance({ ...plant, at: { chapter: "c0", edge: "end" } }).canApply).toBe(false);
    const first = chapters[0]!;
    fs.writeFileSync(first, fs.readFileSync(first, "utf8").replace("order: 1", "order: &num 1").replace("custom: {order: 9}", "custom: 9"));
    expect(repo.previewMaintenance(move).blockers.join("")).toContain("order");
    expect(fs.readFileSync(outline, "utf8")).toBe(before);
  });

  it("列出受影响的世界时点、知情、读者揭示、事实原句、样章和视角变化，拦截倒置与失配", () => {
    const { repo, book, chapters } = fixture();
    fs.mkdirSync(path.join(book, "codex"));
    const entity = path.join(book, "codex", "keeper.yaml");
    const yaml = [
      "id: keeper", "name: 守钟人", "kind: character", "facts:", "  - id: vow", "    text: 他守着钟。",
      "    validFrom: {chapter: c0, edge: start}", "    validTo: {chapter: c1, edge: end}",
      "    readerFrom: {chapter: c1, after: 钟响1。}", "    source: {chapter: c0, quote: 钟响0。}",
      "    knowledge:", "      learned:", "        - who: keeper", "          at: {chapter: c0, edge: start}",
    ].join("\n");
    fs.writeFileSync(entity, yaml);
    fs.writeFileSync(path.join(book, "styles.yaml"), "profiles: [{id: a, name: 旧调, examples: [{chapter: c1, quote: 钟响1。}]}]");
    fs.writeFileSync(chapters[2]!, fs.readFileSync(chapters[2]!, "utf8").replace("id: c2", [
      "id: c2", "worldAsOf: {chapter: c0, edge: end}",
      "povChanges: [{at: {chapter: c2, after: 钟响2。}, pov: {mode: first_person, entity: keeper}}]",
    ].join("\r\n")));
    const preview = repo.previewMaintenance(move);
    expect(preview.canApply).toBe(false);
    expect(preview.entities.join("")).toContain("守钟人");
    expect(preview.timeline.join("")).toMatch(/故事时点.*第一人称.*读者获知.*守钟人知情/);
    expect(preview.references.join("")).toMatch(/依据.*钟响0。.*旧调样章.*钟响1。/);
    expect(preview.blockers.join("")).toContain("失效时点");
    fs.writeFileSync(entity, yaml.replace("validTo: {chapter: c1", "validTo: {chapter: c2").replace("quote: 钟响0。", "quote: 不在书里"));
    expect(repo.previewMaintenance(move).blockers.join("")).toMatch(/依据.*唯一原句/);
    fs.writeFileSync(entity, yaml.replace("validTo: {chapter: c1", "validTo: {chapter: c2"));
    const okay = repo.previewMaintenance(move);
    expect(okay.blockers).toEqual([]);
    fs.appendFileSync(entity, "\n# 核对后外改");
    expect(repo.applyMaintenance(move, okay.token!).status).toBe("conflict");
  });
});

describe("预览、复验和端口", () => {
  it("稀疏顺序只动选中章，下移和反向上移都保留其余文件，不能越卷", () => {
    const { repo, mount, chapters, outline, book } = fixture([100, 200, 300]);
    const before = chapters.map(hash);
    const down = { kind: "move", chapterId: "c0", direction: "down" } as const;
    const preview = repo.previewMaintenance(down);
    expect(preview.files).toEqual(["manuscript/v_1/0.md"]);
    expect(preview.chapters.map(c => c.chapterId)).toEqual(["c1", "c0"]);
    const ack = repo.applyMaintenance(down, preview.token!);
    expect(ack.files).toEqual([{ relPath: preview.files[0], beforeHashHex: before[0], fileHashHex: hash(chapters[0]!) }]);
    expect(chapters.slice(1).map(hash)).toEqual(before.slice(1));
    expect(mount().list().chapters.map(c => c.id)).toEqual(["c1", "c0", "c2"]);
    apply(repo, { ...down, direction: "up" });
    expect(mount().list().chapters.map(c => c.id)).toEqual(["c0", "c1", "c2"]);
    fs.writeFileSync(outline, fs.readFileSync(outline, "utf8").replace("foreshadows:", "  - {id: v2, title: 二卷}\nforeshadows:"));
    const volume = path.join(book, "manuscript", "v2");
    fs.mkdirSync(volume);
    fs.writeFileSync(path.join(volume, "x.md"), "---\nid: x\ntitle: 其他卷\norder: 1\n---\n");
    expect(repo.previewMaintenance({ ...down, chapterId: "c2" }).blockers.join("")).toContain("跨卷");
  });

  it.each(["重号", "同序", "孤儿卷", "损坏清单", "根外链接", "同根链接", "硬链接", "只读文件", "只读恢复区", "缺少交换能力"] as const)(
    "%s 只读阻断，预览前后作者目录和原件不变", problem => {
      const { repo, root, chapters, outline, book, volume } = fixture();
      const file = chapters[1]!;
      const raw = fs.readFileSync(file, "utf8");
      let mounted = repo;
      if (problem === "重号") fs.writeFileSync(file, raw.replace("c1", "c0"));
      if (problem === "同序") fs.writeFileSync(file, raw.replace("order: 2", "order: 1"));
      if (problem === "孤儿卷") fs.renameSync(volume, path.join(book, "manuscript", "lost"));
      if (problem === "损坏清单") fs.writeFileSync(outline, "bad: [");
      if (problem === "根外链接" || problem === "同根链接" || problem === "硬链接") {
        const to = path.join(problem === "同根链接" ? book : root, "actual");
        fs.renameSync(file, to);
        if (problem === "硬链接") fs.linkSync(to, file);
        else fs.symlinkSync(to, file);
      }
      if (problem === "只读文件") {
        fs.renameSync(file, path.join(root, "previous"));
        fs.writeFileSync(file, raw, { mode: 0o444 });
      }
      if (problem === "只读恢复区") fs.mkdirSync(path.join(root, "recovery"), { mode: 0o555 });
      if (problem === "缺少交换能力") mounted = mountV1Book(book, { recoveryRoot: path.join(root, "recovery") });
      const inventory = () => fs.readdirSync(root, { recursive: true, encoding: "utf8" }).sort().map(rel => {
        const file = path.join(root, rel);
        const stat = fs.lstatSync(file);
        return [rel, stat.ino, stat.isFile() ? hash(file) : null, stat.isSymbolicLink() && fs.readlinkSync(file)];
      });
      const original = inventory();
      const preview = mounted.previewMaintenance(move);
      expect(preview.canApply).toBe(false);
      expect(preview.token).toBeNull();
      expect(preview.blockers.length).toBeGreaterThan(0);
      expect(mounted.applyMaintenance(move, "forged").status).toBe("conflict");
      expect(inventory()).toEqual(original);
    },
  );

  it("确认绑定挂载、输入、路径、卷序和分支，旧令牌不能再用", () => {
    const { mount, chapters, book, outline } = fixture();
    const git = path.join(book, ".git");
    fs.mkdirSync(git);
    const head = path.join(git, "HEAD");
    fs.writeFileSync(head, "ref: refs/heads/a\n");
    const repo = mount();
    const first = repo.previewMaintenance(move);
    expect(mount().applyMaintenance(move, first.token!).status).toBe("conflict");
    expect(repo.applyMaintenance({ ...move, chapterId: "c2" }, first.token!).status).toBe("conflict");
    expect(repo.applyMaintenance(move, first.token!).status).toBe("conflict");
    const changed = repo.previewMaintenance(move);
    fs.appendFileSync(outline, "\n# 外部补充");
    expect(repo.applyMaintenance(move, changed.token!).status).toBe("conflict");
    const renamed = repo.previewMaintenance(move);
    fs.renameSync(chapters[1]!, chapters[1]! + ".md");
    expect(repo.applyMaintenance(move, renamed.token!).status).toBe("conflict");
    const checkout = repo.previewMaintenance(move);
    fs.writeFileSync(head, "ref: refs/heads/b\n");
    expect(repo.applyMaintenance(move, checkout.token!).status).toBe("conflict");
    expect(repo.previewMaintenance(move).blockers.join("")).toMatch(/检出|分支/);
    expect(repo.list().chapters.map(c => c.id)).toEqual(["c0", "c1", "c2"]);
  });

  it("旧客户端保存不绕开调序，预览后出现本机在编稿也须停止", () => {
    const { repo } = fixture();
    const doc = repo.read({ id: "c0" });
    if (doc.kind !== "chapter") throw new Error("缺少章节");
    const request = {
      mountId: repo.mountId, chapterId: doc.id, editSeq: 1, saveId: "legacy",
      expectedFileHash: doc.fileHashHex, target: { rawText: doc.rawText.replace("order: 1", "order: 4"), hasBom: doc.hasBom },
    };
    expect(() => repo.save(request)).toThrow(/章序/);
    const preview = repo.previewMaintenance(move);
    repo.preserveDraft({
      ...request, editSessionId: "typing", relPath: doc.relPath,
      target: { rawText: doc.rawText + "未落稿", hasBom: doc.hasBom },
    });
    expect(repo.applyMaintenance(move, preview.token!).status).toBe("conflict");
    expect(repo.previewMaintenance(move).blockers.join("")).toContain("本机稿");
    expect(repo.listRecoveries()).toHaveLength(1);
  });

  it("真实端口拒绝多余参数和采纳，成功只刷新一次，旧 read 仍能核对回执", async () => {
    const { repo } = fixture();
    const { port1, port2 } = new globalThis.MessageChannel();
    const refresh = vi.fn();
    const server = serveWorkspacePort(wrapDomMessagePort(port1), repo, { index: {
      refresh, close: vi.fn(),
      find: async () => ({ progress: { state: "ready", indexed: 3, total: 3 }, hits: [], notice: null }),
    } });
    const client = connectWorkspacePort(wrapDomMessagePort(port2));
    try {
      const preview = await client.previewMaintenance(move);
      const token = preview.token!;
      expect(preview.canApply).toBe(true);
      expect(refresh).not.toHaveBeenCalled();
      for (const frame of [
        { method: "previewMaintenance", params: { ...plant, at: { ...plant.at, path: "outside" } } },
        { method: "previewMaintenance", params: { ...move, direction: "other" } },
        { method: "applyMaintenance", params: { input: move, token, path: "outline.yaml" } },
        { method: "applyMaintenance", params: { input: move, token }, adoption: {} },
      ]) {
        expect(await client.sendRawProbe({ type: "workspace_req", reqId: "bad", ...frame }, "bad"))
          .toMatchObject({ type: "workspace_err", code: "INVALID_MAINTENANCE_REQUEST" });
      }
      const saved = await client.applyMaintenance(move, token);
      expect(saved.status).toBe("saved");
      expect(await client.applyMaintenance(move, token)).toMatchObject({ status: "conflict", files: [] });
      expect(refresh).toHaveBeenCalledExactlyOnceWith();
      for (const c of preview.chapters) {
        const doc = await client.read({ id: c.chapterId });
        expect(doc).toMatchObject({ kind: "chapter", order: c.afterOrder });
        if (doc.kind === "chapter") expect(saved.files).toContainEqual({
          relPath: doc.relPath, beforeHashHex: c.fileHashHex, fileHashHex: doc.fileHashHex,
        });
      }
    } finally {
      client.dispose();
      server.close();
    }
  });
});

function injectedHelper(root: string, before: string) {
  const file = path.join(root, "swap-once");
  fs.writeFileSync(file, `#!/bin/sh\nset -eu\n${before}\nexec "${helper}" "$1" "$2"\n`, { mode: 0o700 });
  return file;
}

function crashInChild(f: ReturnType<typeof fixture>,
  point: "first" | "second" | "committed" | ".zhibi-maintenance" | "result.json" | "swapped-0.json") {
  // 仅终止这个独立测试进程自身，不执行 finally。每次交换仍使用真实的 Darwin helper。
  const code = `
    import fs from "node:fs";
    import child from "node:child_process";
    import { syncBuiltinESMExports } from "node:module";
    const stop = () => process.kill(process.pid, "SIGKILL");
    const swap = child.spawnSync;
    const remove = fs.unlinkSync;
    const link = fs.linkSync;
    fs.linkSync = (source, dest) => {
      link(source, dest);
      if (dest.endsWith(${JSON.stringify("/" + point)})) stop();
    };
    let count = 0;
    child.spawnSync = (...args) => {
      const result = swap(...args);
      if (args[1]?.[2] === "book-rename-swap" && result.status === 0 && ++count === ${point === "first" ? 1 : point === "second" ? 2 : -1}) stop();
      return result;
    };
    fs.unlinkSync = file => {
      if (${point === "committed"} && file.includes(".zhibi-maint-")) stop();
      return remove(file);
    };
    syncBuiltinESMExports();
    const { mountV1Book } = await import(${JSON.stringify(pathToFileURL(modulePath).href)});
    const repo = mountV1Book(${JSON.stringify(f.book)}, ${JSON.stringify({ recoveryRoot: path.join(f.root, "recovery"), swapHelperPath: helper })});
    const input = ${JSON.stringify(move)};
    const preview = repo.previewMaintenance(input);
    if (!preview.canApply) throw new Error(preview.blockers.join(" "));
    const result = repo.applyMaintenance(input, preview.token);
    throw new Error(result.message);
  `;
  const child = spawnSync(process.execPath, ["--input-type=module", "-e", code], { timeout: 15_000 });
  expect(child.signal, child.stderr?.toString()).toBe("SIGKILL");
}

describe("逐文件交换和崩溃恢复", () => {
  it.each([".zhibi-maintenance", "swapped-0.json", "result.json"] as const)(
    "独占发布 %s 已建立硬链接但未移除临时名时中断，重开仅清理同 inode 临时名", point => {
      const f = fixture();
      const before = f.chapters.map(hash);
      crashInChild(f, point);
      const modified = f.chapters.map(hash);
      const target = fs.readdirSync(f.root, { recursive: true, encoding: "utf8" }).find(rel => path.basename(rel) === point)!;
      const file = path.join(f.root, target);
      expect(fs.lstatSync(file).nlink).toBe(2);
      const extra = file + ".tmp-1-abcdef01";
      fs.writeFileSync(extra, "独立文件", { flag: "wx" });
      const expected = point === "result.json" ? modified : before;
      expect(f.mount().list().diagnostics).toEqual([]);
      expect(f.chapters.map(hash)).toEqual(expected);
      expect(fs.readFileSync(extra, "utf8")).toBe("独立文件");
      expect(fs.readdirSync(path.dirname(file)).filter(n => n.startsWith(point + ".tmp-"))).toEqual([path.basename(extra)]);
      expect(fs.existsSync(path.join(f.book, ".zhibi-maintenance"))).toBe(false);
      expect(f.mount().list().diagnostics).toEqual([]);
    },
  );

  it("恢复标记的另一硬链接不在当前目录时，不接受同名伪临时文件", () => {
    const f = fixture();
    crashInChild(f, "first");
    const marker = path.join(f.book, ".zhibi-maintenance");
    const outside = path.join(f.root, "outside");
    fs.linkSync(marker, outside);
    const unrelated = marker + ".tmp-1-abcdef01";
    fs.copyFileSync(marker, unrelated);
    const before = f.chapters.map(hash);
    expect(() => f.mount()).toThrow();
    expect(f.chapters.map(hash)).toEqual(before);
    expect(hash(outside)).toBe(hash(marker));
    expect(hash(unrelated)).toBe(hash(marker));
  });

  it("双链接回执出现未知字段，重开不能清除标记、临时名或原稿", () => {
    const f = fixture();
    crashInChild(f, "result.json");
    const rel = fs.readdirSync(f.root, { recursive: true, encoding: "utf8" })
      .find(name => path.basename(name) === "result.json")!;
    const result = path.join(f.root, rel);
    fs.writeFileSync(result, JSON.stringify({ ...JSON.parse(fs.readFileSync(result, "utf8")), unknown: "外改" }));
    const before = fs.readdirSync(f.volume).sort().map(name => hash(path.join(f.volume, name)));
    expect(() => f.mount()).toThrow(/回执/);
    expect(fs.lstatSync(result).nlink).toBe(2);
    expect(fs.existsSync(path.join(f.book, ".zhibi-maintenance"))).toBe(true);
    expect(fs.readdirSync(f.volume).sort().map(name => hash(path.join(f.volume, name)))).toEqual(before);
  });

  it("反向交换前一刻外改，书外保全新稿并阻断重开，不盲目再次交换", () => {
    const f = fixture();
    const repo = f.mount(injectedHelper(f.root, `case "$1" in
      *-1) touch "${f.root}/rollback"; exit 74 ;;
      *-0) if [ -e "${f.root}/rollback" ]; then
        printf '反向交换时作者的新稿。' >> "$2"
        cp "$2" "${f.root}/expected"
      fi ;;
    esac`));
    const receipt = repo.applyMaintenance(move, repo.previewMaintenance(move).token!);
    expect(receipt.status).toBe("indeterminate");
    const copies = fs.readdirSync(path.join(f.root, "recovery"), { recursive: true, encoding: "utf8" })
      .filter(rel => path.basename(rel) === "rollback-external-0");
    expect(copies).toHaveLength(1);
    const copy = path.join(f.root, "recovery", copies[0]!);
    expect(hash(copy)).toBe(hash(path.join(f.root, "expected")));
    expect(receipt.message).toContain("rollback-external-0");
    const before = f.chapters.map(hash);
    expect(() => f.mount()).toThrow();
    expect(f.chapters.map(hash)).toEqual(before);
    expect(hash(copy)).toBe(hash(path.join(f.root, "expected")));
  });

  it("第二次交换被拒绝时第一份也回退，原 inode 和哈希均还原", () => {
    const { mount, chapters, volume, root, book } = fixture();
    const before = chapters.map(file => [hash(file), fs.statSync(file).ino]);
    const repo = mount(injectedHelper(root, 'case "$1" in *-1) exit 74;; esac'));
    const preview = repo.previewMaintenance(move);
    const receipt = repo.applyMaintenance(move, preview.token!);
    expect(receipt).toMatchObject({ status: "failed", files: [] });
    expect(chapters.map(file => [hash(file), fs.statSync(file).ino])).toEqual(before);
    expect(fs.readdirSync(volume).sort()).toEqual(["0.md", "1.md", "2.md"]);
    expect(fs.existsSync(path.join(book, ".zhibi-maintenance"))).toBe(false);
    expect(mount().list().diagnostics).toEqual([]);
  });

  it("最后校验之后实际换出了外部版本，不报成功；原位还回外部稿，另一章完整回退", () => {
    const { mount, chapters, root } = fixture();
    const repo = mount(injectedHelper(root, `case "$1" in
      *-1) if [ ! -e "${root}/changed" ]; then
        echo done > "${root}/changed"
        printf '同时外改。' >> "$2"
        cp "$2" "${root}/expected"
        echo "$2" > "${root}/changed"
      fi ;;
    esac`));
    const originals = chapters.map(file => fs.readFileSync(file));
    const preview = repo.previewMaintenance(move);
    const receipt = repo.applyMaintenance(move, preview.token!);
    expect(receipt).toMatchObject({ status: "conflict", files: [] });
    const changed = path.basename(fs.readFileSync(path.join(root, "changed"), "utf8").trim());
    for (const [i, file] of chapters.entries()) {
      expect(fs.readFileSync(file)).toEqual(path.basename(file) === changed ? fs.readFileSync(path.join(root, "expected")) : originals[i]);
    }
    expect(mount().list().diagnostics).toEqual([]);
  });

  it.each(["first", "second", "committed"] as const)("进程在 %s 中断，重开按提交点一次性恢复", point => {
    const f = fixture();
    const original = f.chapters.map(hash);
    crashInChild(f, point);
    const modified = f.chapters.map(hash);
    expect(modified.filter((h, i) => h !== original[i])).toHaveLength(point === "first" ? 1 : 2);
    expect(() => f.repo.list()).toThrow(/重新开书/);
    expect(() => mountV1Book(f.book)).toThrow(/恢复区/);
    const reopened = f.mount();
    expect(reopened.list().diagnostics).toEqual([]);
    expect(reopened.list().chapters.map(c => c.id)).toEqual(point === "committed" ? ["c1", "c0", "c2"] : ["c0", "c1", "c2"]);
    expect(f.chapters.map(hash)).toEqual(point === "committed" ? modified : original);
    expect(fs.readdirSync(f.volume).sort()).toEqual(["0.md", "1.md", "2.md"]);
    expect(f.mount().list().chapters).toEqual(reopened.list().chapters);
  });

  it("中断后未交换章被外改，恢复不动该章；伪造恢复目录链接不能回放", () => {
    const f = fixture();
    const hashes = f.chapters.map(hash);
    crashInChild(f, "first");
    const unmodified = f.chapters.find((file, i) => hash(file) === hashes[i])!;
    fs.appendFileSync(unmodified, "断电后外改");
    hashes[f.chapters.indexOf(unmodified)] = hash(unmodified);
    const real = path.join(f.root, "saved");
    const recovery = path.join(f.root, "recovery");
    fs.renameSync(recovery, real);
    fs.symlinkSync(real, recovery);
    expect(() => f.mount()).toThrow(/恢复/);
    fs.unlinkSync(recovery);
    fs.renameSync(real, recovery);
    expect(f.mount().list().diagnostics).toEqual([]);
    expect(f.chapters.map(hash)).toEqual(hashes);
  });

  it("中断后已交换的文件被外改，禁止覆盖，不开放半次维护的目录", () => {
    const f = fixture();
    const before = f.chapters.map(hash);
    crashInChild(f, "first");
    const changed = f.chapters.find((file, i) => hash(file) !== before[i])!;
    fs.appendFileSync(changed, "重开前编辑");
    const after = hash(changed);
    expect(() => f.mount()).toThrow(/另有修改/);
    expect(hash(changed)).toBe(after);
    expect(() => f.repo.list()).toThrow(/重新开书/);
  });
});

it("真实索引 Worker 在调序后重算最后提及，旧版本截止点失效，删缓存冷开仍取新顺序", async () => {
  const f = fixture();
  fs.mkdirSync(path.join(f.book, "codex"));
  fs.writeFileSync(path.join(f.book, "codex", "keeper.yaml"), "id: keeper\nname: 陆沉\nkind: character\n");
  fs.appendFileSync(f.chapters[0]!, "\n陆沉留下旧信。");
  fs.appendFileSync(f.chapters[1]!, "\n陆沉取走旧钟。");
  const indexModule: { startBookIndex: typeof startBookIndex } = await import(pathToFileURL(path.join(tools, "search-index.js")).href);
  const connect = (repo: BookRepository) => {
    const { port1, port2 } = new globalThis.MessageChannel();
    const index = indexModule.startBookIndex({ bookDir: f.book, realBookRoot: repo.realBookRoot, bookId: repo.list().book.id });
    const server = serveWorkspacePort(wrapDomMessagePort(port1), repo, { index });
    const client = connectWorkspacePort(wrapDomMessagePort(port2));
    return {
      client,
      ready: () => expect.poll(async () => (await client.find({ kind: "status" })).progress.state, { timeout: 5000 }).toBe("ready"),
      last: () => client.find({ kind: "lastMention", entityId: "keeper", cutoff: {
        chapterId: "c2", fileHashHex: hash(f.chapters[2]!), offsetU16: 0,
      } }),
      close() { client.dispose(); server.close(); index.close(); },
    };
  };
  const hot = connect(f.repo);
  try {
    await hot.ready();
    expect((await hot.last()).hits[0]?.chapterId).toBe("c1");
    const old = (await hot.client.find({ kind: "text", query: "取走旧钟" })).hits[0]!;
    const preview = await hot.client.previewMaintenance(move);
    const result = await hot.client.applyMaintenance(move, preview.token!);
    expect(result.status, result.message).toBe("saved");
    await hot.ready();
    expect((await hot.last()).hits[0]?.chapterId).toBe("c0");
    const prior = await hot.client.find({ kind: "lastMention", entityId: "keeper", cutoff: {
      chapterId: old.chapterId, fileHashHex: old.fileHashHex, offsetU16: old.toU16,
    } });
    expect(prior.hits).toEqual([]);
    expect(prior.notice).toMatch(/版本/);
    expect((await hot.client.find({ kind: "text", query: "取走旧钟" })).hits[0]).toMatchObject({
      quote: old.quote, fileHashHex: hash(f.chapters[1]!),
    });
  } finally {
    hot.close();
  }
  fs.rmSync(path.join(f.book, ".zhibi", "cache"), { recursive: true });
  const cold = connect(f.mount());
  try {
    await cold.ready();
    expect((await cold.last()).hits[0]?.chapterId).toBe("c0");
  } finally {
    cold.close();
  }
}, 15_000);

it("外部进程在交换前一刻换入根外符号链接，不能移动链接或写入其指向的文件", () => {
  const f = fixture();
  const outside = path.join(f.root, "outside");
  fs.writeFileSync(outside, "外部原件");
  const repo = f.mount(injectedHelper(f.root, `if [ ! -e "${f.root}/moved" ]; then
    mv "$2" "${f.root}/moved"
    echo "$2" > "${f.root}/linked"
    ln -s "${outside}" "$2"
  fi`));
  const preview = repo.previewMaintenance(move);
  const receipt = repo.applyMaintenance(move, preview.token!);
  expect(receipt.status).toBe("conflict");
  const linked = path.join(f.volume, fs.readFileSync(path.join(f.root, "linked"), "utf8").trim());
  expect(fs.readlinkSync(linked)).toBe(outside);
  expect(fs.readFileSync(outside, "utf8")).toBe("外部原件");
  expect(fs.existsSync(path.join(f.book, ".zhibi-maintenance"))).toBe(false);
});

it("崩溃后暂存原件遭替换，不能把未知字节当作交换时的外部版本写回", () => {
  const f = fixture();
  const hashes = f.chapters.map(hash);
  crashInChild(f, "first");
  const swappedOut = fs.readdirSync(f.volume).find(file => file.endsWith("-0") && file.startsWith(".zhibi-maint-"))!;
  const stage = path.join(f.volume, swappedOut);
  expect(hashes).toContain(hash(stage));
  fs.appendFileSync(stage, "未证实的外部字节");
  const remaining = f.chapters.map(hash);
  expect(() => f.mount()).toThrow(/原件|换出/);
  expect(f.chapters.map(hash)).toEqual(remaining);
  expect(fs.readFileSync(stage, "utf8")).toContain("未证实的外部字节");
});

it("另一个进程不能抢先恢复在途事务，已挂载的旧预览也不能回写", () => {
  const f = fixture();
  const probe = path.join(f.root, "probe.mjs");
  const probeLog = path.join(f.root, "blocked");
  fs.writeFileSync(probe, `
    import fs from "node:fs";
    import { mountV1Book } from ${JSON.stringify(pathToFileURL(modulePath).href)};
    try {
      mountV1Book(${JSON.stringify(f.book)}, ${JSON.stringify({ recoveryRoot: path.join(f.root, "recovery"), swapHelperPath: helper })});
      process.exitCode = 2;
    } catch (error) {
      fs.writeFileSync(${JSON.stringify(probeLog)}, error.message);
    }
  `);
  const repo = f.mount(injectedHelper(f.root, `case "$1" in *-1) "${process.execPath}" "${probe}";; esac`));
  const old = f.repo.previewMaintenance(move);
  apply(repo, move);
  expect(fs.readFileSync(probeLog, "utf8")).toMatch(/正在维护/);
  expect(f.repo.applyMaintenance(move, old.token!).status).toBe("conflict");
  expect(f.mount().list().chapters.map(c => c.id)).toEqual(["c1", "c0", "c2"]);
});

it("连续五章中段下移后可再上移，首尾章和同卷其他文件逐字不变", () => {
  const { repo, chapters, mount } = fixture([1, 2, 3, 4, 5]);
  const original = chapters.map(hash);
  const down = { kind: "move", chapterId: "c2", direction: "down" } as const;
  expect(apply(repo, down).files).toHaveLength(2);
  expect(mount().list().chapters.map(c => c.id)).toEqual(["c0", "c1", "c3", "c2", "c4"]);
  for (const i of [0, 1, 4]) expect(hash(chapters[i]!)).toBe(original[i]);
  expect(apply(repo, { ...down, direction: "up" }).files).toHaveLength(2);
  expect(chapters.map(hash)).toEqual(original);
});

describe("撤销回收的边界", () => {
  const reopen = { kind: "reopen", id: "old" } as const;
  function block(field: string) {
    const f = fixture();
    const before = "\uFEFF" + fs.readFileSync(f.outline, "utf8").replace("foreshadows: []", "").trimEnd() + "\r\n" +
      ["foreshadows:", "  - id: old # 手写", "    note: 旧信", "    plantedAt: {chapter: c0, after: 钟响0。}",
        "    dueAt: {chapter: c2, edge: end}", "    more: 原留 # 备注"].join("\r\n");
    const text = before + (field ? "\r\n    " + field.replaceAll("\n", "\r\n") : "");
    fs.writeFileSync(f.outline, text);
    return { ...f, before, text };
  }

  it("唯一章节里旧回收原句已失效，须明示风险，核对新预览后仅移除该回收点", () => {
    const { repo, chapters, outline, before, text, mount } = block("resolvedAt: {chapter: c1, after: 已删原句}");
    expect(repo.previewMaintenance(move).canApply).toBe(false);
    const preview = repo.previewMaintenance(reopen);
    expect(preview.blockers).toEqual([]);
    expect(preview.summary).toMatch(/失效/);
    expect(preview.references.join("")).toMatch(/已删原句.*失效/);
    fs.appendFileSync(chapters[1]!, "外改。");
    expect(repo.applyMaintenance(reopen, preview.token!).status).toBe("conflict");
    expect(fs.readFileSync(outline, "utf8")).toBe(text);
    const hashes = chapters.map(hash);
    const receipt = apply(repo, reopen);
    expect(receipt.message).toContain("失效");
    expect(receipt.files.map(file => file.relPath)).toEqual(["outline.yaml"]);
    expect(fs.readFileSync(outline, "utf8")).toBe(before);
    expect(chapters.map(hash)).toEqual(hashes);
    expect(mount().list().book.foreshadows[0]?.resolvedAt).toBeUndefined();
  });

  it.each([
    "resolvedAt: {chapter: c1, after: 钟声。}",
    "resolvedAt: {chapter: c1, after: 钟声。, prefix: 失效邻文}",
    'resolvedAt: {chapter: c1, after: 已删原句, prefix: "\\0"}',
    "resolvedAt: {chapter: missing, after: 已删原句}",
    "resolvedAt: {chapter: c1, after: 已删原句, extra: 保留}",
    "resolvedAt: {\n      chapter: c1,\n      after: 钟响1。,\n      # 流式尾注\n    }",
    "resolvedAt: !!map {chapter: c1, after: 钟响1。}",
    "!!str resolvedAt: {chapter: c1, after: 钟响1。}",
    "resolvedAt: # 回收备注\n      chapter: c1\n      after: 钟响1。",
  ])("不能带走歧义、未知字段、标签和内部注释 %s", field => {
    const { repo, text, outline } = block(field);
    expect(repo.list().book.foreshadows[0]?.resolvedAt).toBeDefined();
    expect(repo.previewMaintenance(reopen)).toMatchObject({ canApply: false, token: null });
    expect(fs.readFileSync(outline, "utf8")).toBe(text);
  });

  it("有其他失效的埋设点时不能单独豁免", () => {
    const { repo, chapters, outline, text } = block("resolvedAt: {chapter: c1, after: 已删原句}");
    const chapter = chapters[0]!;
    fs.writeFileSync(chapter, fs.readFileSync(chapter, "utf8").replace("钟响0。", "已改。"));
    expect(repo.previewMaintenance(reopen).blockers.join("")).toContain("埋设");
    expect(fs.readFileSync(outline, "utf8")).toBe(text);
  });

  it("无尾换行的块式清单回收再撤销，保留 BOM、CRLF 和末行注释，末尾不留缩进", () => {
    const { repo, outline, before } = block("");
    apply(repo, { kind: "resolve", id: "old", at: { chapter: "c1", after: "钟响1。" } });
    apply(repo, reopen);
    expect(fs.readFileSync(outline, "utf8")).toBe(before);
  });

  it("回收字段末尾独立可保留的行内注释不能随字段消失", () => {
    const { repo, outline, text } = block("resolvedAt: {chapter: c1, after: 钟响1。} # 作者批注");
    apply(repo, reopen);
    expect(fs.readFileSync(outline, "utf8")).toBe(text.replace("resolvedAt: {chapter: c1, after: 钟响1。}", ""));
  });

  it("引文正文含 # 不当作内嵌注释，邻文失效且原句仍唯一时可明确撤销", () => {
    const { repo, chapters, outline, before } = block('resolvedAt: {chapter: c1, after: "钟 #1", prefix: 旧邻文}');
    fs.appendFileSync(chapters[1]!, "新邻文钟 #1");
    expect(apply(repo, reopen).message).toContain("失效");
    expect(fs.readFileSync(outline, "utf8")).toBe(before);
  });
});

async function testIndex(f: ReturnType<typeof fixture>, inWorker?: string) {
  const dir = inWorker ? fs.mkdtempSync(path.join(tools, "worker-")) : tools;
  if (inWorker) {
    fs.copyFileSync(path.join(tools, "search-index.js"), path.join(dir, "search-index.js"));
    fs.writeFileSync(path.join(dir, "search-worker.js"), `
      import fs from "node:fs";
      import { workerData } from "node:worker_threads";
      const marker = workerData.bookDir + "/.zhibi-maintenance";
      ${inWorker}
      await import("../search-worker.js");
    `);
  }
  const entry: { startBookIndex: typeof startBookIndex } = await import(pathToFileURL(path.join(dir, "search-index.js")).href);
  return entry.startBookIndex({ bookDir: f.book, realBookRoot: f.repo.realBookRoot, bookId: f.repo.list().book.id });
}

describe("索引与维护并发", () => {
  it("端口在维护回滚后补唤醒尚未就绪的索引", async () => {
    const f = fixture();
    const repo = f.mount(injectedHelper(f.root, 'case "$1" in *-1) exit 74;; esac'));
    const { port1, port2 } = new globalThis.MessageChannel();
    const refresh = vi.fn();
    const server = serveWorkspacePort(wrapDomMessagePort(port1), repo, { index: {
      refresh, close: vi.fn(),
      find: async () => ({ progress: { state: "building", indexed: 0, total: 3 }, hits: [], notice: null }),
    } });
    const client = connectWorkspacePort(wrapDomMessagePort(port2));
    try {
      const preview = await client.previewMaintenance(move);
      expect((await client.applyMaintenance(move, preview.token!)).status).toBe("failed");
      expect(refresh).toHaveBeenCalledExactlyOnceWith();
    } finally {
      client.dispose();
      server.close();
    }
  });

  const request = { kind: "text", query: "钟响0" } as const;
  const ready = (index: ReturnType<typeof startBookIndex>) =>
    expect.poll(async () => (await index.find({ kind: "status" })).progress.state, { timeout: 5000 }).toBe("ready");

  it("查询撞上维护标记不返回命中，标记消失后无须另发刷新即可恢复", async () => {
    const f = fixture();
    const index = await testIndex(f);
    const marker = path.join(f.book, ".zhibi-maintenance");
    try {
      await ready(index);
      fs.writeFileSync(marker, "维护中");
      const paused = await index.find(request);
      expect(paused.hits).toEqual([]);
      expect(paused.notice).toMatch(/维护/);
      expect(paused.progress.state).toBe("building");
      fs.unlinkSync(marker);
      await ready(index);
      expect((await index.find(request)).hits[0]?.chapterId).toBe("c0");
    } finally {
      index.close();
    }
  });

  it("扫描首批读取后遇到维护，不能发布半换序结果，回滚后自行重扫", async () => {
    const f = fixture(Array.from({ length: 26 }, (_, i) => i + 1));
    const index = await testIndex(f, `
      const read = fs.readFileSync;
      fs.readFileSync = (file, ...args) => {
        if (file !== ${JSON.stringify(f.chapters[0])}) return read(file, ...args);
        fs.readFileSync = read;
        const before = read(file);
        fs.writeFileSync(marker, "维护中", { flag: "wx" });
        fs.writeFileSync(file, before.toString().replace("order: 1 #", "order: 2 #"));
        try { return read(file, ...args); }
        finally {
          fs.writeFileSync(file, before);
          fs.unlinkSync(marker);
        }
      };
    `);
    try {
      await ready(index);
      const found = await index.find(request);
      expect(found.hits[0]).toMatchObject({ chapterId: "c0", fileHashHex: hash(f.chapters[0]!) });
    } finally {
      index.close();
    }
  });
});
