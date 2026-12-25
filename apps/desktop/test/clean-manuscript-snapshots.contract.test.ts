import { describe, expect, it } from "vitest";
import {
  detectPunctuationWarnings,
  formatPlatformCleanManuscript,
  stripAuthorPrivateNotes,
} from "../src/renderer/clean-manuscript.js";
import {
  createChapterSnapshot,
  deleteChapterSnapshot,
  loadChapterSnapshots,
  MAX_CHAPTER_SNAPSHOTS,
  summarizeSnapshotDiff,
} from "../src/renderer/chapter-snapshots.js";

function memoryStorage() {
  const map = new Map<string, string>();
  return {
    getItem: (key: string) => map.get(key) ?? null,
    setItem: (key: string, value: string) => {
      map.set(key, value);
    },
  };
}

describe("平台发布净稿与单章本地快照契约", () => {
  it("剥离独占一行的 %% 私密备注，保留正文百分号与全角首行缩进", () => {
    const raw = [
      "%% 记得把这里改成老崔主动递票",
      "第一段说利润只剩 50%。",
      "  %% 缩进的私密备注也要剥离",
      "“天亮就开船。",
    ].join("\n");
    const stripped = stripAuthorPrivateNotes(raw);
    expect(stripped).not.toContain("老崔主动递票");
    expect(stripped).toContain("50%");

    const clean = formatPlatformCleanManuscript({
      title: "渡口",
      body: raw,
      includeTitle: false,
      indentParagraphs: true,
    });
    expect(clean.paragraphCount).toBe(2);
    expect(clean.text.startsWith("\u3000\u3000第一段说利润只剩 50%。")).toBe(true);
    expect(clean.warnings).toContain("检测到未闭合的双引号（“”）");
    expect(detectPunctuationWarnings("《风雪》里他说：“走吧。”")).toEqual([]);
  });

  it("单章快照支持创建、上限淘汰、差异摘要与删除", () => {
    const store = memoryStorage();
    for (let i = 0; i < MAX_CHAPTER_SNAPSHOTS + 3; i += 1) {
      createChapterSnapshot(
        "book_a",
        "ch_1",
        { title: "测试章", body: `版本 ${i}\n第二行`, label: `S${i}` },
        { storage: store, now: 1_000 + i, id: `snap_${i}` },
      );
    }
    const loaded = loadChapterSnapshots("book_a", "ch_1", store);
    expect(loaded).toHaveLength(MAX_CHAPTER_SNAPSHOTS);
    expect(loaded[0]?.label).toBe(`S${MAX_CHAPTER_SNAPSHOTS + 2}`);

    const diff = summarizeSnapshotDiff("版本 17\n新第二行\n第三行", "版本 17\n第二行");
    expect(diff.identical).toBe(false);
    expect(diff.changedParagraphs).toBe(2);

    const afterDelete = deleteChapterSnapshot("book_a", "ch_1", loaded[0]!.id, store);
    expect(afterDelete).toHaveLength(MAX_CHAPTER_SNAPSHOTS - 1);
  });
});
