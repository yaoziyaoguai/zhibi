import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { createNewBook, mountV1Book } from "../src/index.js";
import { indexFragments, locateMentions, makeMentionLexicon, maskPrivateNoteLines, quoteForSpan } from "../src/search-content.js";

const testDir = path.dirname(fileURLToPath(import.meta.url));
const swapHelperPath = path.resolve(testDir, "../dist/native/rename-swap");
const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe("saveStyle 受控原子写入契约", () => {
  it("首次创建 styles.yaml 并校验样章引文，重复保存按 ID 更新并保留其他档案", () => {
    const bookDir = makeTempDir("zhibi-style-book-");
    const recoveryRoot = makeTempDir("zhibi-style-rec-");
    const createdBook = createNewBook({ bookDir, title: "测试书" });
    expect(createdBook.ok).toBe(true);
    const repo = mountV1Book(bookDir, { recoveryRoot, swapHelperPath });
    const created = repo.createChapter({
      mountId: repo.mountId,
      saveId: "ch_init_1",
      volumeId: repo.list().book.volumes[0]!.id,
      title: "开篇",
      editSeq: 1,
    });
    expect(created.status).toBe("saved");
    repo.list();
    const chDoc = repo.read({ id: created.chapterId });
    expect(chDoc.kind).toBe("chapter");
    if (chDoc.kind !== "chapter") return;

    const quote = "风雪压低了茶寮的草檐，老崔往铜壶里添了一瓢沸水。";
    const savedChapter = repo.save({
      mountId: repo.mountId,
      saveId: "ch_save_1",
      chapterId: chDoc.id,
      editSeq: 2,
      expectedFileHash: chDoc.fileHashHex,
      expectedCheckoutToken: chDoc.checkoutToken,
      target: { rawText: `${chDoc.rawText}${quote}\n`, hasBom: false },
    });
    expect(savedChapter.status).toBe("saved");

    // 无效样章引文必须被拒绝，且不会创建 styles.yaml
    const invalidQuote = repo.saveStyle({
      mountId: repo.mountId,
      profile: {
        id: "s_main",
        name: "短句流",
        directives: ["句式克制"],
        bannedTerms: ["眼中闪过一丝"],
        examples: [{ chapter: chDoc.id, quote: "根本不存在的一句话。" }],
      },
    });
    expect(invalidQuote.status).toBe("conflict");
    expect(fs.existsSync(path.join(bookDir, "styles.yaml"))).toBe(false);

    // 首次合法保存创建 styles.yaml
    const first = repo.saveStyle({
      mountId: repo.mountId,
      profile: {
        id: "s_main",
        name: "短句流",
        directives: ["句式短促利落"],
        bannedTerms: ["眼中闪过一丝"],
        examples: [{ chapter: chDoc.id, quote }],
      },
    });
    expect(first.status).toBe("saved");
    expect(first.fileHashHex).toMatch(/^[0-9a-f]{64}$/);
    expect(repo.list().styles.present).toBe(true);
    expect(repo.list().styles.profiles).toHaveLength(1);

    // 在已有 styles.yaml 上追加第二套档案（验证原子交换更新与共存）
    const second = repo.saveStyle({
      mountId: repo.mountId,
      expectedFileHash: first.fileHashHex,
      profile: {
        id: "s_second",
        name: "叙事调",
        directives: ["句式舒展克制"],
        bannedTerms: ["空气仿佛凝固"],
        examples: [{ chapter: chDoc.id, quote }],
      },
    });
    expect(second.status).toBe("saved");
    const ids = repo.list().styles.profiles.map((item) => item.id).sort();
    expect(ids).toEqual(["s_main", "s_second"]);
    // RENAME_SWAP 后不得在书根目录残留任何 .zhibi-stage-* 隐藏临时文件
    const leftover = fs.readdirSync(bookDir).filter((name) => name.startsWith(".zhibi-stage-"));
    expect(leftover).toEqual([]);
    expect(repo.list().styles.fileHashHex).toBe(second.fileHashHex);

    // 保留原 styles.yaml 的 UTF-8 BOM、CRLF、注释与顶层自定义字段
    const rawCustom = `\uFEFF# 顶部手写注释\r\ncustomMeta: keep-me\r\nprofiles:\r\n  # 原档注释\r\n  - id: s_main\r\n    name: 原文风\r\n    directives: [短句]\r\n    bannedTerms: []\r\n    examples: []\r\n`;
    const customDir = makeTempDir("zhibi-style-lossless-");
    expect(createNewBook({ bookDir: customDir, title: "无损书" }).ok).toBe(true);
    fs.writeFileSync(path.join(customDir, "styles.yaml"), rawCustom, "utf8");
    const customRepo = mountV1Book(customDir, { recoveryRoot, swapHelperPath });
    const beforeHash = customRepo.list().styles.fileHashHex;
    const updated = customRepo.saveStyle({
      mountId: customRepo.mountId,
      expectedFileHash: beforeHash,
      profile: { id: "s_main", name: "新文风", directives: ["凝练"], bannedTerms: ["眼中闪过一丝"], examples: [] },
    });
    expect(updated.status).toBe("saved");
    const afterBytes = fs.readFileSync(path.join(customDir, "styles.yaml"));
    expect(afterBytes.subarray(0, 3).equals(Buffer.from([0xef, 0xbb, 0xbf]))).toBe(true);
    const afterText = afterBytes.subarray(3).toString("utf8");
    expect(afterText).toContain("\r\n");
    expect(afterText).toContain("# 顶部手写注释");
    expect(afterText).toContain("customMeta: keep-me");
    expect(afterText).toContain("# 原档注释");
    expect(fs.readdirSync(customDir).filter((name) => name.startsWith(".zhibi-stage-"))).toEqual([]);

    // 已存在 styles.yaml 时缺少 expectedFileHash 必须拒绝覆盖
    const missingBaseline = repo.saveStyle({
      mountId: repo.mountId,
      profile: {
        id: "s_no_base",
        name: "无基线",
        directives: ["克制"],
        bannedTerms: [],
        examples: [],
      },
    });
    expect(missingBaseline.status).toBe("conflict");

    // 引用章节中 %% 私密批注行的句子必须被 saveStyle 拒绝
    const noteQuote = "第三卷才揭开崔掌柜真正的底牌。";
    const noteCh = repo.createChapter({
      mountId: repo.mountId,
      saveId: "ch_note_1",
      volumeId: repo.list().book.volumes[0]!.id,
      title: "批注章",
      editSeq: 1,
    });
    expect(noteCh.status).toBe("saved");
    repo.list();
    const noteDoc = repo.read({ id: noteCh.chapterId });
    expect(noteDoc.kind).toBe("chapter");
    if (noteDoc.kind !== "chapter") return;
    expect(repo.save({
      mountId: repo.mountId,
      saveId: "ch_note_save_1",
      chapterId: noteDoc.id,
      editSeq: 2,
      expectedFileHash: noteDoc.fileHashHex,
      expectedCheckoutToken: noteDoc.checkoutToken,
      target: { rawText: `${noteDoc.rawText}%% 备忘。${noteQuote}\n风雪漫过了石阶。\n`, hasBom: false },
    }).status).toBe("saved");
    const privateExample = repo.saveStyle({
      mountId: repo.mountId,
      expectedFileHash: second.fileHashHex,
      profile: {
        id: "s_private",
        name: "误提私注",
        directives: ["克制"],
        bannedTerms: [],
        examples: [{ chapter: noteDoc.id, quote: noteQuote }],
      },
    });
    expect(privateExample.status).toBe("conflict");

    // 过期基线哈希拒绝覆盖
    const stale = repo.saveStyle({
      mountId: repo.mountId,
      expectedFileHash: "0".repeat(64),
      profile: {
        id: "s_other",
        name: "另一套",
        directives: ["舒展"],
        bannedTerms: [],
        examples: [],
      },
    });
    expect(stale.status).toBe("conflict");

    // 存在越界软链接时严格拦截，不触碰书根外文件
    const symlinkDir = makeTempDir("zhibi-style-sym-");
    const secretFile = path.join(makeTempDir("zhibi-style-secret-"), "secret.yaml");
    fs.writeFileSync(secretFile, "SECRET");
    const symBook = createNewBook({ bookDir: symlinkDir, title: "软链书" });
    expect(symBook.ok).toBe(true);
    fs.symlinkSync(secretFile, path.join(symlinkDir, "styles.yaml"));
    const symRepo = mountV1Book(symlinkDir, { recoveryRoot, swapHelperPath });
    expect(() =>
      symRepo.saveStyle({
        mountId: symRepo.mountId,
        profile: { id: "s_x", name: "测试", directives: [], bannedTerms: [], examples: [] },
      }),
    ).toThrow(/书根之外/);
    expect(fs.readFileSync(secretFile, "utf8")).toBe("SECRET");
  });

  it("saveStyle 拒绝全角缩进及 Unicode 换行后的批注引文与邻文，仍允许相邻正文", () => {
    const bookDir = makeTempDir("zhibi-style-notes-");
    expect(createNewBook({ bookDir, title: "批注书" }).ok).toBe(true);
    const volume = path.join(bookDir, "manuscript", "v_1");
    fs.mkdirSync(volume, { recursive: true });
    const body = "灯灭了。\n\u3000%% 备忘。暗号是月亮。\u2028夜色如墨。\n雷响了。\u2028%% 备忘。钥匙在井里。\u2029风停了。";
    fs.writeFileSync(path.join(volume, "notes.md"), "---\nid: ch_notes\norder: 1\ntitle: 灯\n---\n" + body);
    const repo = mountV1Book(bookDir, { recoveryRoot: makeTempDir("zhibi-style-rec-"), swapHelperPath });
    expect(repo.read({ id: "ch_notes" })).toMatchObject({ kind: "chapter", body });
    const saveExample = (example: { quote: string; prefix?: string; suffix?: string }) => repo.saveStyle({
      mountId: repo.mountId,
      profile: {
        id: "s_notes", name: "短句", directives: [], bannedTerms: [],
        examples: [{ chapter: "ch_notes", ...example }],
      },
    });
    expect(saveExample({ quote: "暗号是月亮。" }).status).toBe("conflict");
    expect(saveExample({ quote: "钥匙在井里。" }).status).toBe("conflict");
    expect(saveExample({ quote: "夜色如墨。", prefix: "\u3000%% 备忘。暗号是月亮。\u2028" }).status).toBe("conflict");
    expect(saveExample({ quote: "夜色如墨。", prefix: "暗号是月亮。\u2028" }).status).toBe("conflict");
    expect(saveExample({ quote: "灯灭了。", suffix: "\n\u3000%% 备忘。" }).status).toBe("conflict");
    expect(fs.existsSync(path.join(bookDir, "styles.yaml"))).toBe(false);
    expect(saveExample({ quote: "夜色如墨。\n雷响了。", prefix: "\u2028", suffix: "\u2028" }).status).toBe("saved");
  });

  it.each([
    ["LF", "\n", "\u3000"], ["CRLF", "\r\n", "\u3000"], ["CR", "\r", "\u3000"],
    ["LS", "\u2028", ""], ["PS", "\u2029", "\u3000"],
  ])("%s 批注等长屏蔽，前后引文保留 UTF-16 坐标且不包含换行符", (_, lineBreak, indent) => {
    const note = indent + "%% 私密批注🌙";
    const body = ["灯灭了", note, "夜色如墨"].join(lineBreak);
    const masked = maskPrivateNoteLines(body);
    expect(masked).toBe(["灯灭了", " ".repeat(note.length), "夜色如墨"].join(lineBreak));
    expect(masked.indexOf("夜色")).toBe(body.indexOf("夜色"));
    const source = { id: "ch_notes", title: "灯", fileHashHex: "0".repeat(64), body };
    expect(quoteForSpan(source, { from: 0, to: 1 })).toMatchObject({ quote: "灯灭了", fromU16: 0, toU16: 3 });
    const from = body.indexOf("夜色");
    expect(quoteForSpan(source, { from, to: from + 2 })).toMatchObject({
      quote: "夜色如墨", fromU16: from, toU16: body.length,
    });
    const repeated = body + lineBreak + "灯灭了";
    expect(quoteForSpan({ ...source, body: repeated }, {
      from: repeated.lastIndexOf("灯灭了"), to: repeated.length,
    }).needsContext).toBe(true);
  });

  it("maskPrivateNoteLines 屏蔽 %% 批注不进分词/提及索引且保持后续正文 UTF-16 偏移不变", () => {
    const body = "%% 老崔其实是卧底\n陆沉推开了茶寮的木门。";
    const masked = maskPrivateNoteLines(body);
    expect(masked.length).toBe(body.length);
    const lexicon = makeMentionLexicon([
      { id: "e_cui", relPath: "codex/e_cui.yaml", name: "老崔", kind: "character", aliases: [], factCount: 0 },
      { id: "e_lu", relPath: "codex/e_lu.yaml", name: "陆沉", kind: "character", aliases: [], factCount: 0 },
    ]);
    const mentions = locateMentions(body, lexicon);
    expect(mentions.map((m) => body.slice(m.from, m.to))).toEqual(["陆沉"]);
    expect(mentions[0]?.from).toBe(body.indexOf("陆沉"));
    const fragments = [...indexFragments(body)];
    const wordsJoined = fragments.map((f) => f.words).join(" ");
    expect(wordsJoined).not.toContain("老");
    expect(wordsJoined).not.toContain("崔");
    expect(wordsJoined).not.toContain("卧底");
    expect(wordsJoined).toContain("茶寮");
    const literalJoined = fragments.map((f) => f.literal).join(" ");
    expect(literalJoined).not.toContain(`u${"老".codePointAt(0)!.toString(16)}`);
    expect(literalJoined).toContain(`u${"陆".codePointAt(0)!.toString(16)}`);
  });
});
