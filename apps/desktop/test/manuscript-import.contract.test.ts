import { describe, expect, it } from "vitest";
import {
  decodeManuscriptBytes,
  mergeImportedChapterWithPrevious,
  parseImportedManuscriptFiles,
} from "../src/renderer/manuscript-import.js";

describe("外部旧稿 TXT/Markdown 导入切章契约", () => {
  it("支持 UTF-8 与 GB18030 解码，并跳过对话引号里的伪章题", () => {
    const utf8Text = "这是一段引言，用来交代主角出发前在雪夜茶寮等待渡船的故事背景。\n\n第一章 雪夜渡口\n他说道：“第一章的故事还没完呢。”\n老崔添了热水。\n\n第二章 雾中来客\n船靠岸了。";
    const parsed = parseImportedManuscriptFiles([
      { name: "渡口旧事.txt", bytes: new TextEncoder().encode(utf8Text) },
    ]);
    expect(parsed.encoding).toBe("utf-8");
    expect(parsed.suggestedBookTitle).toBe("渡口旧事");
    expect(parsed.chapters).toHaveLength(3);
    expect(parsed.chapters[0]?.title).toBe("序章");
    expect(parsed.chapters[1]?.title).toBe("第一章 雪夜渡口");
    expect(parsed.chapters[1]?.body).toContain("第一章的故事还没完呢");
    expect(parsed.chapters[2]?.title).toBe("第二章 雾中来客");

    // 合并误切章节
    const merged = mergeImportedChapterWithPrevious(parsed.chapters, 2);
    expect(merged).toHaveLength(2);
    expect(merged[1]?.body).toContain("第二章 雾中来客");
    expect(merged[1]?.body).toContain("船靠岸了。");

    // 典型 GBK 字节序列“第一章”：B5 DA D2 BB D5 C2
    const gbkBytes = new Uint8Array([0xb5, 0xda, 0xd2, 0xbb, 0xd5, 0xc2]);
    const gbkDecoded = decodeManuscriptBytes(gbkBytes);
    expect(gbkDecoded.encoding).toBe("gb18030");
    expect(gbkDecoded.text).toBe("第一章");
  });

  it("多份 Markdown 文件剥离 Frontmatter 并按自然顺序导入", () => {
    const enc = new TextEncoder();
    const draft = parseImportedManuscriptFiles([
      { name: "ch10.md", bytes: enc.encode("---\ntitle: 终章\n---\n\n雨停了。") },
      { name: "ch2.md", bytes: enc.encode("---\ntitle: 启程\n---\n\n天亮了。") },
    ]);
    expect(draft.chapters.map((c) => c.title)).toEqual(["启程", "终章"]);
    expect(draft.chapters[0]?.body).not.toContain("---");
  });

  it("保留短序言与两条 --- 分隔线之间的普通正文，并拒绝截断损坏的 GBK 字节", () => {
    const enc = new TextEncoder();
    // B1：不足 20 字的短序言不得静默消失
    const shortIntro = "写给没能等到春天的外婆。";
    const r1 = parseImportedManuscriptFiles([
      { name: "回声.txt", bytes: enc.encode(`${shortIntro}\n第一章 归来\n初雪了。`) },
    ]);
    expect(r1.chapters.map((c) => c.body).join("")).toContain(shortIntro);

    // B2：开头两条 --- 之间为普通中文正文而非 YAML 键值头时，完整保留
    const r2 = parseImportedManuscriptFiles([
      { name: "海.md", bytes: enc.encode("---\n他下了船，靠在灯塔上。\n---\n天快亮了。") },
    ]);
    expect(r2.chapters.map((c) => c.body).join("")).toContain("他下了船，靠在灯塔上。");

    // B3：截断的 GBK 字节不得静默生成 U+FFFD 替换字符
    const brokenGbk = new Uint8Array([0xb5, 0xda, 0xd2, 0xbb, 0xd5, 0xc2, 0x81]);
    expect(() => decodeManuscriptBytes(brokenGbk)).toThrow(/编码|损坏|解码/u);
    expect(() => parseImportedManuscriptFiles([{ name: "断尾.txt", bytes: brokenGbk }])).toThrow(/断尾\.txt/u);
  });
});
