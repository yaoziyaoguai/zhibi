import { describe, expect, it } from "vitest";
import type { CreateBookRejection } from "@zhibi/book/client";
import {
  entityKindLabel,
  formatBookPointLabel,
  formatFactTimeline,
  formatForeshadowExcerpt,
} from "../src/renderer/App.js";
import { matchMaintenanceRowChapter } from "../src/renderer/BookMaintenance.js";
import { formatCreateRejection, formatNewBookTargetHint } from "../src/renderer/BookShelf.js";
import { isWholeChapterChange } from "../src/renderer/ChapterEditor.js";

describe("entityKindLabel", () => {
  it("将常见英文实体类型统一映射为作者语言中文", () => {
    expect(entityKindLabel("character")).toBe("人物");
    expect(entityKindLabel(" Character ")).toBe("人物");
    expect(entityKindLabel("place")).toBe("地点");
    expect(entityKindLabel("location")).toBe("地点");
    expect(entityKindLabel("item")).toBe("物件");
    expect(entityKindLabel("object")).toBe("物件");
    expect(entityKindLabel("ARTIFACT")).toBe("物件");
    expect(entityKindLabel("faction")).toBe("势力");
    expect(entityKindLabel("organization")).toBe("势力");
    expect(entityKindLabel("group")).toBe("势力");
    expect(entityKindLabel("concept")).toBe("设定");
    expect(entityKindLabel("rule")).toBe("设定");
    expect(entityKindLabel("system")).toBe("设定");
  });

  it("空值兜底为设定，保留作者自定义类型，且不受原型链属性名污染", () => {
    expect(entityKindLabel(null)).toBe("设定");
    expect(entityKindLabel(undefined)).toBe("设定");
    expect(entityKindLabel("")).toBe("设定");
    expect(entityKindLabel("   ")).toBe("设定");
    expect(entityKindLabel("阵法")).toBe("阵法");
    expect(entityKindLabel("法器")).toBe("法器");
    expect(entityKindLabel("器物")).toBe("器物");
    expect(entityKindLabel("constructor")).toBe("constructor");
    expect(entityKindLabel("__proto__")).toBe("__proto__");
    expect(entityKindLabel("toString")).toBe("toString");
    expect(typeof entityKindLabel("constructor")).toBe("string");
    expect(typeof entityKindLabel("toString")).toBe("string");
  });
});

describe("formatForeshadowExcerpt", () => {
  it("折叠多行空白并按码点安全截断，不拆断代理对字符", () => {
    expect(formatForeshadowExcerpt("半个澄字")).toBe("半个澄字");
    expect(formatForeshadowExcerpt("  第一行\n\n  第二行  ")).toBe("第一行 第二行");
    expect(formatForeshadowExcerpt("甲𠮷乙丙丁", 3)).toBe("甲𠮷乙…");
    expect(formatForeshadowExcerpt("   \n\t  ")).toBe("");
  });
});

describe("formatBookPointLabel & formatFactTimeline", () => {
  const chapterMap = new Map([
    ["ch_inn", "风雪客栈"],
    ["ch_letter", "家书"],
    ["ch_river", "渡江"],
  ]);

  it("将章首、章末、原句后与未揭示格式化为自然中文", () => {
    expect(formatBookPointLabel({ chapter: "ch_inn", edge: "start" }, chapterMap)).toBe("《风雪客栈》章首");
    expect(formatBookPointLabel({ chapter: "ch_letter", edge: "end" }, chapterMap)).toBe("《家书》章末");
    expect(
      formatBookPointLabel({ chapter: "ch_inn", after: "老崔折起信纸。" }, chapterMap),
    ).toBe("《风雪客栈》「老崔折起信纸。」之后");
    expect(formatBookPointLabel(null, chapterMap)).toBe("尚未向读者揭示");
    expect(formatBookPointLabel(undefined, chapterMap, { nullLabel: "作者私有" })).toBe("作者私有");
  });

  it("正确处理未知章 ID、原型键名、空原句及长原句截断", () => {
    expect(formatBookPointLabel({ chapter: "ch_missing", edge: "start" }, chapterMap)).toBe("章节 ch_missing章首");
    expect(formatBookPointLabel({ chapter: "toString", edge: "end" }, { ch_inn: "风雪客栈" })).toBe("章节 toString章末");
    expect(formatBookPointLabel({ chapter: "ch_inn", after: "   " }, chapterMap)).toBe("《风雪客栈》原句之后");
    const longQuote = "经过门房暗影时，他顺手把那枚带缺口的黄铜秤砣塞进了码头更夫老马手里。";
    const formatted = formatBookPointLabel({ chapter: "ch_inn", after: longQuote }, chapterMap, { maxQuoteChars: 10 });
    expect(formatted).toBe("《风雪客栈》「经过门房暗影时，他顺…」之后");
  });

  it("格式化实体事实时间线时不暴露原始 JSON 字段名", () => {
    const revealed = formatFactTimeline(
      {
        validFrom: { chapter: "ch_inn", edge: "start" },
        readerFrom: { chapter: "ch_letter", after: "家书写明，崔掌柜是副统领的弟弟。" },
      },
      chapterMap,
    );
    expect(revealed).toContain("自《风雪客栈》章首起生效");
    expect(revealed).toContain("读者自《家书》「家书写明，崔掌柜是副统领的弟弟。」之后可知");
    expect(revealed).not.toMatch(/validFrom|readerFrom|[{}]/);

    const hiddenWithEnd = formatFactTimeline(
      {
        validFrom: { chapter: "ch_inn", edge: "start" },
        validTo: { chapter: "ch_river", edge: "end" },
        readerFrom: null,
      },
      chapterMap,
    );
    expect(hiddenWithEnd).toBe("自《风雪客栈》章首起生效 · 至《渡江》章末止 · 尚未向读者揭示");
  });
});

describe("formatCreateRejection & formatNewBookTargetHint", () => {
  it("非空文件夹新建被拒时给出自然作者中文提示并保留冲突项列表，且不重复整段路径", () => {
    const rejection: CreateBookRejection = {
      code: "disallowed_existing_entries",
      bookDir: "/tmp/occupied",
      offendingEntries: ["第一章.md", ".zhibi"],
      message: "拒绝在已有其他内容的目录新建书库（发现：第一章.md、.zhibi）。",
    };
    const formatted = formatCreateRejection(rejection);
    expect(formatted.summary).toBe("所选文件夹已有其他文件，不能用来新建这本书，请换一个空文件夹。");
    expect(formatted.summary).not.toMatch(/落盘|初始化|书库|\/tmp\/occupied/);
    expect(formatted.guidance).toContain("已保留你填写的书名与保存位置");
    expect(formatted.entries).toEqual(["第一章.md", ".zhibi"]);
    expect(formatted.detailTitle).toContain("2");
  });

  it("区分同名文件、无效上级位置与缺少结构化拒绝详情的兜底场景", () => {
    const notDir = formatCreateRejection({
      code: "target_not_directory",
      bookDir: "/tmp/file.txt",
      offendingEntries: ["file.txt"],
      message: "目标路径已存在且不是目录：/tmp/file.txt",
    });
    expect(notDir.summary).toContain("同名文件");
    expect(notDir.summary).not.toMatch(/落盘|初始化|书库/);
    expect(notDir.entries).toEqual(["file.txt"]);

    const badParent = formatCreateRejection({
      code: "parent_not_directory",
      bookDir: "/tmp/file.txt/sub",
      offendingEntries: [],
      message: "无法创建书库目录：上级路径不是有效目录",
    });
    expect(badParent.summary).toContain("上级位置");
    expect(badParent.summary).not.toMatch(/落盘|初始化|书库/);

    const fallback = formatCreateRejection(undefined, "原始兜底说明");
    expect(fallback.summary).toBe("原始兜底说明");
    expect(formatCreateRejection(undefined).summary).toContain("请换一个空文件夹");
  });

  it("按输入文件夹与书名生成简洁提示，空路径返回 null", () => {
    expect(formatNewBookTargetHint("   ", "盐仓借火")).toBeNull();
    expect(formatNewBookTargetHint("/tmp/books/salt-ledger/", "盐仓借火")).toEqual({
      bookDir: "/tmp/books/salt-ledger/",
      folderName: "salt-ledger",
      effectiveTitle: "盐仓借火",
      usesFolderName: false,
    });
    expect(formatNewBookTargetHint("/tmp/books/盐仓借火/", "")).toEqual({
      bookDir: "/tmp/books/盐仓借火/",
      folderName: "盐仓借火",
      effectiveTitle: "盐仓借火",
      usesFolderName: true,
    });
    expect(formatNewBookTargetHint("C:\\novels\\渡口\\", "  ")).toEqual({
      bookDir: "C:\\novels\\渡口\\",
      folderName: "渡口",
      effectiveTitle: "渡口",
      usesFolderName: true,
    });
  });
});

describe("isWholeChapterChange", () => {
  it("仅在替换整篇正文或向空章首次写入时判为整章采纳", () => {
    expect(isWholeChapterChange({ from: 0, to: 120 }, 120)).toBe(true);
    expect(isWholeChapterChange({ from: 0, to: 0 }, 0)).toBe(true);
  });

  it("局部选区替换、章首光标插入或段尾追加均判为局改", () => {
    expect(isWholeChapterChange({ from: 0, to: 0 }, 120)).toBe(false);
    expect(isWholeChapterChange({ from: 12, to: 48 }, 120)).toBe(false);
    expect(isWholeChapterChange({ from: 0, to: 50 }, 120)).toBe(false);
    expect(isWholeChapterChange({ from: 120, to: 120 }, 120)).toBe(false);
  });
});

describe("matchMaintenanceRowChapter", () => {
  const chapters = [
    { chapterId: "ch_dawn", title: "靠岸以前" },
    { chapterId: "ch_collar", title: "旧衣领" },
  ];

  it("条目中通过《章名》唯一指向预览章节时返回目标章节", () => {
    expect(
      matchMaintenanceRowChapter("「半个澄字」埋设 · 《靠岸以前》「一枚旧铜扣」", chapters),
    ).toEqual({ chapterId: "ch_dawn", title: "靠岸以前" });
    expect(
      matchMaintenanceRowChapter("《旧衣领》中引用了《旧衣领》原句", chapters),
    ).toEqual({ chapterId: "ch_collar", title: "旧衣领" });
  });

  it("未提章名、同时涉及多章、未知章或同名章歧义时返回 null 不猜测", () => {
    expect(matchMaintenanceRowChapter("「半个澄字」回收早于埋设。", chapters)).toBeNull();
    expect(matchMaintenanceRowChapter("《靠岸以前》移到《旧衣领》之后", chapters)).toBeNull();
    expect(matchMaintenanceRowChapter("《未知章》原句已失效", chapters)).toBeNull();
    expect(
      matchMaintenanceRowChapter("《楔子》原句已失效", [
        { chapterId: "ch_1", title: "楔子" },
        { chapterId: "ch_2", title: "楔子" },
      ]),
    ).toBeNull();
  });
});
