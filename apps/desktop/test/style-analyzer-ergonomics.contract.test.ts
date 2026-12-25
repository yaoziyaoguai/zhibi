import { describe, expect, it } from "vitest";
import { analyzeProseStyle } from "../src/renderer/style-analyzer.js";
import {
  DEFAULT_ERGONOMICS,
  loadEditorErgonomics,
  saveEditorErgonomics,
} from "../src/renderer/editor-ergonomics.js";
import {
  observeChapterWordCount,
  recordDailyWordDelta,
  recentSevenDayBars,
} from "../src/renderer/daily-progress.js";
import { filterEntityFactsAtChapter } from "../src/renderer/ChapterEditor.js";
import { matchMentionAtCursor } from "../src/renderer/StudioDesk.js";
import { resolveRoutedProfileId } from "../src/renderer/model-routing.js";
import { formatDiagnosticBadge } from "../src/renderer/BookRail.js";

function memoryStorage() {
  const map = new Map<string, string>();
  return {
    getItem: (key: string) => map.get(key) ?? null,
    setItem: (key: string, value: string) => {
      map.set(key, value);
    },
  };
}

describe("文风提取、人体工学、日更统计、双槽路由与诊断人话化", () => {
  it("离线提取文风指纹时不把作者样章真实用词加入忌用词", () => {
    const draft = analyzeProseStyle([
      {
        chapterId: "ch_1",
        body: "风雪拍打着旧木门，他不由自主地攥紧了袖口。\n“进来吧。”\n“外头太冷。”\n铜壶咕嘟响着。",
      },
    ]);
    expect(draft.directives.length).toBeGreaterThanOrEqual(2);
    expect(draft.bannedTerms).not.toContain("不由自主地");
    expect(draft.examples.length).toBe(1);
    expect(draft.examples[0]?.chapter).toBe("ch_1");
  });

  it("人体工学独立持久化，日更目标忽略负增量，双模型路由在审稿时优先轻量模型", () => {
    const store = memoryStorage();
    expect(loadEditorErgonomics(store)).toEqual(DEFAULT_ERGONOMICS);
    saveEditorErgonomics({ ...DEFAULT_ERGONOMICS, firstLineIndent: true, typewriterScroll: true }, store);
    expect(loadEditorErgonomics(store).firstLineIndent).toBe(true);
    expect(loadEditorErgonomics(store).typewriterScroll).toBe(true);

    const start = { target: 4000, byDate: {} };
    const afterNeg = recordDailyWordDelta(start, -120, "2026-12-25");
    expect(afterNeg.byDate["2026-12-25"]).toBeUndefined();
    const afterPos = recordDailyWordDelta(start, 1800, "2026-12-25");
    const bars = recentSevenDayBars(afterPos, new Date(2026, 11, 25));
    expect(bars.at(-1)?.words).toBe(1800);

    expect(
      resolveRoutedProfileId({
        intent: "review",
        routing: { primaryProfileId: "pro", fastProfileId: "flash" },
        availableIds: ["pro", "flash"],
        fallbackId: "pro",
      }),
    ).toBe("flash");
    expect(
      resolveRoutedProfileId({
        intent: "review",
        routing: { primaryProfileId: "pro", fastProfileId: "flash" },
        availableIds: ["pro"],
        fallbackId: "pro",
      }),
    ).toBe("pro");

    expect(formatDiagnosticBadge("INVALID_FACT")).toBe("设定待补全");
    expect(formatDiagnosticBadge("OUTSIDE_SYMLINK")).toBe("越界链接已拦截");
  });

  it("悬停卡严格按当前章过滤未来/过期事实，日更最高水位线防撤销虚增，@ 点名屏蔽邮箱", () => {
    const filtered = filterEntityFactsAtChapter(
      [
        {
          id: "f_past",
          text: "早已过期的旧身份",
          source: "author",
          validFrom: { chapter: "ch_1", edge: "start" },
          validTo: { chapter: "ch_2", edge: "start" },
          readerFrom: { chapter: "ch_1", edge: "start" },
          knowledge: { learned: [] },
        },
        {
          id: "f_now",
          text: "当前可见的身份",
          source: "author",
          validFrom: { chapter: "ch_1", edge: "start" },
          readerFrom: { chapter: "ch_2", edge: "end" },
          knowledge: { learned: [] },
        },
        {
          id: "f_future",
          text: "第十章才揭示的阵亡",
          source: "author",
          validFrom: { chapter: "ch_10", edge: "start" },
          readerFrom: { chapter: "ch_10", edge: "end" },
          knowledge: { learned: [] },
        },
      ],
      "ch_2",
      ["ch_1", "ch_2", "ch_10"],
    );
    expect(filtered.visible.map((f) => f.id)).toEqual(["f_now"]);
    expect(filtered.hiddenCount).toBe(2);

    // 打开 3000 字旧章 -> 删到 0 -> 撤销回 3000 -> 再写 50 字
    let state = observeChapterWordCount({ target: 4000, byDate: {} }, { bookId: "b1", chapterId: "c1", count: 3000, dateKey: "2026-12-26" });
    state = observeChapterWordCount(state, { bookId: "b1", chapterId: "c1", count: 0, dateKey: "2026-12-26" });
    state = observeChapterWordCount(state, { bookId: "b1", chapterId: "c1", count: 3000, dateKey: "2026-12-26" });
    expect(state.byDate["2026-12-26"] ?? 0).toBe(0);
    state = observeChapterWordCount(state, { bookId: "b1", chapterId: "c1", count: 3050, dateKey: "2026-12-26" });
    expect(state.byDate["2026-12-26"]).toBe(50);

    // @ 点名边界：忽略邮箱，允许行首与空白/标点后触发
    expect(matchMentionAtCursor("联系 test@example", "联系 test@example".length)).toBeNull();
    expect(matchMentionAtCursor("@老崔", 3)).toEqual({ start: 0, end: 3, query: "老崔" });
    expect(matchMentionAtCursor("聊聊 @老", 5)).toEqual({ start: 3, end: 5, query: "老" });
  });

  it("文风样章提取跳过多句 %% 批注且 prefix/suffix 不跨行；悬停卡支持 worldAsOf 回溯过滤", () => {
    const draft = analyzeProseStyle([
      {
        chapterId: "ch_note",
        body: "%% 真凶其实是崔掌柜。第三卷渡江时再揭开这层暗线冷意，记住这里要留伏笔。\n风雪漫过了茶寮的石阶，陆沉轻轻推开旧木门听着铜壶低鸣。\n%% 另一条秘密批注：暗格里藏着密信。",
      },
    ]);
    expect(draft.examples).toHaveLength(1);
    const ex = draft.examples[0]!;
    expect(ex.quote).not.toContain("%%");
    expect(ex.quote).not.toContain("第三卷");
    expect(ex.prefix ?? "").not.toContain("%%");
    expect(ex.prefix ?? "").not.toContain("伏笔");
    expect(ex.suffix ?? "").not.toContain("%%");
    expect(ex.suffix ?? "").not.toContain("密信");

    // 回溯章（阅读位置 ch_10，故事时点 worldAsOf = ch_2）：应展示 ch_2 有效事实，过滤 ch_5 才发生的新身份
    const flashback = filterEntityFactsAtChapter(
      [
        {
          id: "f_early",
          text: "少年时曾住在茶寮",
          source: "author",
          validFrom: { chapter: "ch_1", edge: "start" },
          validTo: { chapter: "ch_5", edge: "start" },
          readerFrom: { chapter: "ch_1", edge: "end" },
          knowledge: { learned: [] },
        },
        {
          id: "f_later",
          text: "第五章后拜入师门",
          source: "author",
          validFrom: { chapter: "ch_5", edge: "start" },
          readerFrom: { chapter: "ch_5", edge: "end" },
          knowledge: { learned: [] },
        },
        {
          id: "f_reader_hidden",
          text: "第十一章才对读者揭示",
          source: "author",
          validFrom: { chapter: "ch_1", edge: "start" },
          readerFrom: { chapter: "ch_11", edge: "end" },
          knowledge: { learned: [] },
        },
      ],
      "ch_10",
      ["ch_1", "ch_2", "ch_5", "ch_10", "ch_11"],
      { chapter: "ch_2", edge: "end" },
    );
    expect(flashback.visible.map((f) => f.id)).toEqual(["f_early"]);
    expect(flashback.hiddenCount).toBe(2);
  });
});
