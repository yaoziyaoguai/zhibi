import { describe, expect, it } from "vitest";
import type { BookChapterDocument } from "@zhibi/book";
import { compile, selectionBoundaries, type NarrativeSnapshot } from "../src/index.js";

function makeChapter(id: string, order: number, title: string, body: string): BookChapterDocument {
  return {
    kind: "chapter",
    mountId: "m1",
    id,
    volumeId: "v1",
    volumeTitle: "第一卷",
    order,
    title,
    relPath: `manuscript/v1/${id}.md`,
    pov: null,
    worldAsOf: null,
    povChanges: [],
    styleId: null,
    note: null,
    diagnostics: [],
    frontmatter: {},
    body,
    rawText: body,
    fileHashHex: "a".repeat(64),
    checkoutToken: "none",
    hasBom: false,
    lineEnding: "LF",
    hasOrderConflict: false,
    orderConflictPaths: [],
  };
}

function makeSnapshot(): NarrativeSnapshot {
  const ch1Body = "风雪压低了茶寮的草檐。\n%% 真凶其实是崔掌柜，第三卷才揭底\n陆沉往铜壶里添了热水。\n";
  return {
    volumes: [{ id: "v1", title: "第一卷", index: 0 }],
    chapters: [
      makeChapter("ch_1", 100, "茶寮", ch1Body),
      makeChapter("ch_2", 200, "渡江", "江雾还没有散。\n"),
    ],
    entities: [
      {
        id: "e_cui",
        name: "崔掌柜",
        facts: [
          {
            id: "f_secret",
            text: "铜壶暗格里藏着密信",
            source: "author",
            validFrom: { chapter: "ch_1", edge: "start" },
            readerFrom: null,
            knowledge: { learned: [] },
          },
        ],
      },
    ],
    diagnostics: [],
  };
}

describe("%% 行内私密批注出站隔离契约", () => {
  it("非审稿模式下拦截 %% 私密行，整章审稿剥离 %% 行同时保留其他未揭示事实防线", () => {
    const snap = makeSnapshot();
    const ch1 = snap.chapters[0]!;

    // 1) 单独框选 %% 行执行 revise，直接 blocked
    const noteStart = ch1.body.indexOf("%%");
    const noteEnd = ch1.body.indexOf("\n", noteStart);
    const onlyNote = selectionBoundaries(snap, { chapterId: "ch_1", fromU16: noteStart, toU16: noteEnd });
    expect(onlyNote.kind).toBe("blocked");

    // 2) 跨越 %% 行的选区在 revise 模式下被切分为前后两段干净正文
    const split = selectionBoundaries(snap, { chapterId: "ch_1", fromU16: 0, toU16: ch1.body.length });
    expect(split.kind).toBe("ready");
    if (split.kind === "ready") {
      expect(split.segments.length).toBe(2);
      for (const seg of split.segments) {
        expect(ch1.body.slice(seg.fromU16, seg.toU16)).not.toContain("%%");
        expect(ch1.body.slice(seg.fromU16, seg.toU16)).not.toContain("真凶其实是崔掌柜");
      }
    }

    // 3) 讨论/续写请求若直接夹带 %% 备忘正文，必须被拦截
    const leakInInstruction = compile({
      snapshot: snap,
      target: { kind: "chapter", chapterId: "ch_2" },
      intent: "draft",
      system: "协助写作。",
      instruction: "让陆沉发现真凶其实是崔掌柜。",
      sources: [],
    });
    expect(leakInInstruction.kind).toBe("blocked");

    // 4) 整章 review 时放行正常正文且 prompt 完全剥离 %% 行，不包含私密备忘
    const review = compile({
      snapshot: snap,
      target: { kind: "chapter", chapterId: "ch_1" },
      intent: "review",
      reviewMode: "blind",
      system: "盲读。",
      instruction: "给出阅读意见。",
      sources: [
        {
          id: "target-text",
          role: "task-object",
          required: true,
          object: {
            kind: "chapter",
            chapterId: "ch_1",
            fileHashHex: ch1.fileHashHex,
            range: { fromU16: 0, toU16: ch1.body.length },
            text: ch1.body,
          },
        },
      ],
    });
    expect(review.kind).toBe("approved");
    if (review.kind === "approved") {
      expect(review.request.prompt).toContain("风雪压低了茶寮的草檐。");
      expect(review.request.prompt).toContain("陆沉往铜壶里添了热水。");
      expect(review.request.prompt).not.toContain("%%");
      expect(review.request.prompt).not.toContain("真凶其实是崔掌柜");
      expect(review.request.prompt).not.toContain("密信");
    }
  });

  it("短词书签 %% 崔掌柜 / %% 茶寮 不误杀全书公开专名，但该行本身仍隔离且长句秘密仍拦截", () => {
    const ch1Body = "风雪压低了茶寮的草檐。\n%% 崔掌柜\n%% 茶寮\n%% 真凶其实是崔掌柜，第三卷才揭底\n陆沉往铜壶里添了热水。\n";
    const ch1 = makeChapter("ch_1", 100, "茶寮", ch1Body);
    const snap: NarrativeSnapshot = {
      volumes: [{ id: "v1", title: "第一卷", index: 0 }],
      chapters: [ch1, makeChapter("ch_2", 200, "渡江", "江雾还没有散。\n")],
      entities: [
        {
          id: "e_cui",
          name: "崔掌柜",
          facts: [],
        },
      ],
      diagnostics: [],
    };

    // 1) 正常起草指令提及公开人名/地点，不被短词 %% 书签误杀
    const normalDraft = compile({
      snapshot: snap,
      target: { kind: "chapter", chapterId: "ch_2" },
      intent: "draft",
      system: "协助写作。",
      instruction: "让崔掌柜在茶寮门口迎客。",
      sources: [],
    });
    expect(normalDraft.kind).toBe("approved");

    // 2) 直接框选 %% 崔掌柜 所在行仍被拦截
    const markStart = ch1Body.indexOf("%% 崔掌柜");
    const markEnd = ch1Body.indexOf("\n", markStart);
    expect(selectionBoundaries(snap, { chapterId: "ch_1", fromU16: markStart, toU16: markEnd }).kind).toBe("blocked");

    // 3) 整章 review 仍完全剔除短词书签行与实质秘密行
    const review = compile({
      snapshot: snap,
      target: { kind: "chapter", chapterId: "ch_1" },
      intent: "review",
      reviewMode: "blind",
      system: "盲读。",
      instruction: "给出阅读意见。",
      sources: [
        {
          id: "target-text",
          role: "task-object",
          required: true,
          object: {
            kind: "chapter",
            chapterId: "ch_1",
            fileHashHex: ch1.fileHashHex,
            range: { fromU16: 0, toU16: ch1.body.length },
            text: ch1.body,
          },
        },
      ],
    });
    expect(review.kind).toBe("approved");
    if (review.kind === "approved") {
      expect(review.request.prompt).not.toContain("%% 崔掌柜");
      expect(review.request.prompt).not.toContain("%% 茶寮");
      expect(review.request.prompt).not.toContain("真凶其实是崔掌柜");
    }

    // 4) 指令复述长句秘密仍被拦截
    const leakLong = compile({
      snapshot: snap,
      target: { kind: "chapter", chapterId: "ch_2" },
      intent: "draft",
      system: "协助写作。",
      instruction: "让陆沉发现真凶其实是崔掌柜。",
      sources: [],
    });
    expect(leakLong.kind).toBe("blocked");
  });
});
