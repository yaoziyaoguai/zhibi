import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type {
  BookChapterDocument,
  BookEntityDocument,
  BookFindResult,
  BookWorkspaceListing,
  WorkspacePortClient,
} from "@zhibi/book/client";
import {
  buildImpactBookScopeKey,
  buildImpactRevisionInstruction,
  createImpactModalState,
  formatForeshadowOptionLabel,
  formatForeshadowQuickLabel,
  impactEntityKindLabel,
  impactModalReducer,
  MAX_QUICK_ENTITIES,
  MAX_QUICK_THREADS,
  normalizeImpactQuote,
  resolveImpactDialogKeyAction,
  resolveImpactInitialContext,
  resolveImpactReturnFocusTarget,
  selectImpactQuickPicks,
  StudioImpact,
  StudioImpactDialogBody,
  traceImpact,
  type FocusableElementLike,
  type ImpactReport,
} from "../src/renderer/StudioImpact.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const impactCssPath = path.resolve(__dirname, "../src/renderer/studio-impact.css");

const SECRET_NOTE_A = "秘阁暗门背后藏着半枚铜印与账册";
const SECRET_NOTE_B = "掌灯人在三年前调换了渡口名册";

function makeListing(overrides: Partial<BookWorkspaceListing> = {}): BookWorkspaceListing {
  return {
    mountId: "mount-alpha",
    bookDir: "/virtual/book-alpha",
    book: {
      id: "book-alpha",
      title: "霜桥夜话",
      formatVersion: 1,
      volumes: [{ id: "v1", title: "第一卷", index: 1 }],
      foreshadows: [
        {
          id: "fs_resolved",
          note: SECRET_NOTE_A,
          plantedAt: { chapter: "c1", after: "林知远把铜铃挂在廊柱下。" },
          resolvedAt: { chapter: "c2", after: "廊下那串铜铃忽然断了绳。" },
        },
        {
          id: "fs_open",
          note: SECRET_NOTE_B,
          plantedAt: { chapter: "c2", edge: "start" },
        },
      ],
    },
    chapters: [
      {
        id: "c1",
        volumeId: "v1",
        volumeTitle: "第一卷",
        volumeIndex: 1,
        order: 1,
        title: "廊下听雨",
        relPath: "manuscript/v1/c1.md",
        pov: null,
        styleId: null,
        hasOrderConflict: false,
        orderConflictPaths: [],
      },
      {
        id: "c2",
        volumeId: "v1",
        volumeTitle: "第一卷",
        volumeIndex: 1,
        order: 2,
        title: "断铃夜渡",
        relPath: "manuscript/v1/c2.md",
        pov: null,
        styleId: null,
        hasOrderConflict: false,
        orderConflictPaths: [],
      },
    ],
    entities: [
      {
        id: "e_bell",
        relPath: "codex/e_bell.yaml",
        kind: "item",
        name: "铜铃",
        aliases: [],
        factCount: 1,
      },
      {
        id: "e_lin",
        relPath: "codex/e_lin.yaml",
        kind: "character",
        name: "林知远",
        aliases: ["林先生"],
        factCount: 1,
      },
      {
        id: "e_shen",
        relPath: "codex/e_shen.yaml",
        kind: "character",
        name: "沈秋",
        aliases: [],
        factCount: 0,
      },
    ],
    styles: { present: false, healthy: true, profiles: [] },
    diagnostics: [],
    pausedChapterIds: [],
    pausedEntityIds: [],
    ...overrides,
  };
}

function makeFakeClient(
  chapters: Readonly<Record<string, { title: string; body: string; hash: string }>>,
  entities: Readonly<Record<string, BookEntityDocument>>,
): WorkspacePortClient {
  return {
    list: async () => makeListing(),
    read: async (ref) => {
      if ("diagnosticPath" in ref && ref.diagnosticPath !== undefined) {
        throw new Error("unexpected diagnostic read");
      }
      const entity = entities[ref.id];
      if (entity !== undefined) return entity;
      const chapter = chapters[ref.id];
      if (chapter === undefined) throw new Error(`missing chapter ${ref.id}`);
      const doc: BookChapterDocument = {
        kind: "chapter",
        mountId: "mount-alpha",
        id: ref.id,
        volumeId: "v1",
        volumeTitle: "第一卷",
        order: ref.id === "c1" ? 1 : 2,
        title: chapter.title,
        relPath: `manuscript/v1/${ref.id}.md`,
        pov: null,
        worldAsOf: null,
        povChanges: [],
        styleId: null,
        note: null,
        diagnostics: [],
        hasOrderConflict: false,
        orderConflictPaths: [],
        fileHashHex: chapter.hash,
        checkoutToken: `tok-${ref.id}`,
        hasBom: false,
        lineEnding: "LF",
        frontmatter: {},
        body: chapter.body,
        rawText: chapter.body,
      };
      return doc;
    },
    find: async (req): Promise<BookFindResult> => {
      const progress = { state: "ready" as const, indexed: 2, total: 2 };
      if (req.kind === "text") {
        const hits: BookFindResult["hits"][number][] = [];
        for (const [chapterId, chapter] of Object.entries(chapters)) {
          const index = chapter.body.indexOf(req.query);
          if (index >= 0) {
            hits.push({
              chapterId,
              chapterTitle: chapter.title,
              fileHashHex: chapter.hash,
              fromU16: index,
              toU16: index + req.query.length,
              quote: req.query,
              prefix: chapter.body.slice(Math.max(0, index - 8), index),
              suffix: chapter.body.slice(index + req.query.length, index + req.query.length + 8),
              needsContext: false,
            });
          }
        }
        return { progress, hits, notice: null };
      }
      if (req.kind === "lastMention") {
        const c2 = chapters.c2;
        if (c2 !== undefined && req.entityId === "e_lin") {
          const idx = c2.body.indexOf("林先生");
          if (idx >= 0) {
            return {
              progress,
              hits: [
                {
                  chapterId: "c2",
                  chapterTitle: c2.title,
                  fileHashHex: c2.hash,
                  fromU16: idx,
                  toU16: idx + 3,
                  quote: "林先生",
                  prefix: c2.body.slice(Math.max(0, idx - 8), idx),
                  suffix: c2.body.slice(idx + 3, idx + 11),
                  needsContext: false,
                },
              ],
              notice: null,
            };
          }
        }
      }
      return { progress, hits: [], notice: null };
    },
    save: async () => {
      throw new Error("read-only test");
    },
    saveFact: async () => {
      throw new Error("read-only test");
    },
    createChapter: async () => {
      throw new Error("read-only test");
    },
    previewMaintenance: async () => {
      throw new Error("read-only test");
    },
    applyMaintenance: async () => {
      throw new Error("read-only test");
    },
    recover: async () => {
      throw new Error("read-only test");
    },
    preserveDraft: async () => {
      throw new Error("read-only test");
    },
    listRecoveries: async () => [],
    readRecovery: async () => {
      throw new Error("read-only test");
    },
    sendRawProbe: async () => {
      throw new Error("read-only test");
    },
    dispose: () => {},
  };
}

describe("因果排查：入口按钮、关闭态与私密伏笔隔离", () => {
  it("关闭态入口直白展示「因果排查」并附「改设定查波及」说明，且不向 DOM 泄漏任何私密伏笔 note", () => {
    const listing = makeListing();
    const html = renderToStaticMarkup(
      createElement(StudioImpact, {
        client: makeFakeClient({}, {}),
        listing,
        initialEntityId: "e_lin",
        initialQuote: "铜铃",
        onOpenSource: () => {},
      }),
    );

    expect(html).toContain('data-testid="studio-impact"');
    expect(html).toContain(">因果排查</button>");
    expect(html).toContain("改设定查波及");
    expect(html).toContain('aria-haspopup="dialog"');
    expect(html).toContain('aria-expanded="false"');
    expect(html).toContain('aria-modal="true"');
    expect(html).toContain('data-testid="impact-dialog"');
    // 关闭态不渲染弹窗体，私密伏笔 note 绝不进入 DOM
    expect(html).not.toContain(SECRET_NOTE_A);
    expect(html).not.toContain(SECRET_NOTE_B);
    expect(html).not.toContain('data-testid="impact-source"');
  });

  it("打开态下拉选项与伏笔快捷入口仅展示公开锚点与状态，私密 note 仅在显式展开后本地可见", () => {
    const listing = makeListing();
    const scopeKey = buildImpactBookScopeKey(listing);
    const opened = impactModalReducer(createImpactModalState(scopeKey), {
      type: "open",
      bookScopeKey: scopeKey,
      listing,
    });
    const openHtml = renderToStaticMarkup(
      createElement(StudioImpactDialogBody, {
        listing,
        state: opened,
        onClose: () => {},
        onChoiceChange: () => {},
        onTermChange: () => {},
        onProposalChange: () => {},
        onSubmit: () => {},
        onPickQuick: () => {},
        onToggleThreadNote: () => {},
        onOpenRow: () => {},
      }),
    );

    expect(openHtml).toContain("因果排查");
    expect(openHtml).toContain("改设定查波及");
    expect(openHtml).toContain('data-testid="impact-quick-picks"');
    expect(openHtml).toContain('data-choice="entity:e_lin"');
    expect(openHtml).toContain('data-choice="thread:fs_open"');
    expect(openHtml).toContain('data-choice="thread:fs_resolved"');
    expect(openHtml).toContain("《断铃夜渡》章首");
    expect(openHtml).toContain("《廊下听雨》「林知远把铜铃挂在廊柱下。」");
    expect(openHtml).not.toContain(SECRET_NOTE_A);
    expect(openHtml).not.toContain(SECRET_NOTE_B);

    // 选中伏笔快捷入口后，默认仍隐藏私密备注
    const picked = impactModalReducer(opened, { type: "pickQuick", choice: "thread:fs_resolved" });
    const pickedHtml = renderToStaticMarkup(
      createElement(StudioImpactDialogBody, {
        listing,
        state: { ...picked, busy: false },
        onClose: () => {},
        onChoiceChange: () => {},
        onTermChange: () => {},
        onProposalChange: () => {},
        onSubmit: () => {},
        onPickQuick: () => {},
        onToggleThreadNote: () => {},
        onOpenRow: () => {},
      }),
    );
    expect(pickedHtml).toContain('data-testid="impact-thread-note-toggle"');
    expect(pickedHtml).not.toContain(SECRET_NOTE_A);

    // 仅在显式切换后展示，且切回其他项或关闭立即重新隐藏
    const revealed = impactModalReducer({ ...picked, busy: false }, { type: "toggleThreadNote" });
    expect(revealed.revealThreadNote).toBe(true);
    const revealedHtml = renderToStaticMarkup(
      createElement(StudioImpactDialogBody, {
        listing,
        state: revealed,
        onClose: () => {},
        onChoiceChange: () => {},
        onTermChange: () => {},
        onProposalChange: () => {},
        onSubmit: () => {},
        onPickQuick: () => {},
        onToggleThreadNote: () => {},
        onOpenRow: () => {},
      }),
    );
    expect(revealedHtml).toContain('data-testid="impact-thread-note"');
    expect(revealedHtml).toContain(SECRET_NOTE_A);

    expect(impactModalReducer(revealed, { type: "setChoice", choice: "entity:e_lin" }).revealThreadNote).toBe(false);
    expect(impactModalReducer(revealed, { type: "close" }).revealThreadNote).toBe(false);
  });
});

describe("上下文预填与零泄漏（初次打开、再次打开、切实体、切选区、切书）", () => {
  it("按当前实体或选区自动填入，并对多行与超长选区按码点安全规范化", () => {
    const listing = makeListing();

    expect(resolveImpactInitialContext(listing, "e_lin", "旧选区")).toEqual({
      choice: "entity:e_lin",
      term: "",
      source: "entity",
    });

    expect(resolveImpactInitialContext(listing, undefined, "  \n  廊下那串铜铃忽然断了绳。\n窗外起风了。")).toEqual({
      choice: "",
      term: "廊下那串铜铃忽然断了绳。",
      source: "quote",
    });

    // 不存在于当前书的实体 ID 绝不泄漏，回退到当前选区或空态
    expect(resolveImpactInitialContext(listing, "e_other_book", "铜铃")).toEqual({
      choice: "",
      term: "铜铃",
      source: "quote",
    });
    expect(resolveImpactInitialContext(listing, "e_other_book", "   \n  ")).toEqual({
      choice: "",
      term: "",
      source: "empty",
    });

    // 代理对截断不产生孤立半代理
    const longEmoji = "𠮷".repeat(10);
    const truncated = normalizeImpactQuote(longEmoji, 5);
    expect(truncated).toBe("𠮷𠮷");
    expect(truncated.length).toBeLessThanOrEqual(5);
  });

  it("初次与再次打开都使用当下上下文，切实体/清空选区/切书绝不残留上次查询、拟改或结果", () => {
    const bookA = makeListing();
    const scopeA = buildImpactBookScopeKey(bookA);
    let state = createImpactModalState(scopeA);

    // 初次打开：当前实体 e_lin
    state = impactModalReducer(state, {
      type: "open",
      bookScopeKey: scopeA,
      listing: bookA,
      initialEntityId: "e_lin",
    });
    expect(state).toMatchObject({ open: true, choice: "entity:e_lin", term: "", proposal: "", prefillSource: "entity" });

    // 用户输入拟改并查出结果，随后关闭
    state = impactModalReducer(state, { type: "setProposal", proposal: "林知遥" });
    state = impactModalReducer(state, {
      type: "traceSuccess",
      result: { groups: [], last: null, notices: ["旧结果提示"] },
    });
    state = impactModalReducer(state, { type: "close" });
    expect(state).toMatchObject({ open: false, choice: "", term: "", proposal: "", result: null, error: null });

    // 再次打开：切到另一个实体 e_shen，不得泄漏 e_lin、林知遥或旧结果
    state = impactModalReducer(state, {
      type: "open",
      bookScopeKey: scopeA,
      listing: bookA,
      initialEntityId: "e_shen",
    });
    expect(state).toMatchObject({
      open: true,
      choice: "entity:e_shen",
      term: "",
      proposal: "",
      result: null,
      error: null,
      prefillSource: "entity",
    });

    // 再次打开：切到正文选区，不再残留 e_shen
    state = impactModalReducer(state, { type: "close" });
    state = impactModalReducer(state, {
      type: "open",
      bookScopeKey: scopeA,
      listing: bookA,
      initialQuote: "铜铃",
    });
    expect(state).toMatchObject({ open: true, choice: "", term: "铜铃", proposal: "", prefillSource: "quote" });

    // 再次打开：无实体无选区，清空不残留 "铜铃"
    state = impactModalReducer(state, { type: "close" });
    state = impactModalReducer(state, {
      type: "open",
      bookScopeKey: scopeA,
      listing: bookA,
    });
    expect(state).toMatchObject({ open: true, choice: "", term: "", prefillSource: "empty" });

    // 切到另一本书：即使未先手动关闭，也立即关闭弹窗并彻底清零旧书状态
    const bookB = makeListing({
      mountId: "mount-beta",
      book: { id: "book-beta", title: "北港晨雾", formatVersion: 1, volumes: [], foreshadows: [] },
      entities: [{ id: "e_port", relPath: "codex/e_port.yaml", kind: "place", name: "北港", aliases: [], factCount: 0 }],
    });
    const scopeB = buildImpactBookScopeKey(bookB);
    state = impactModalReducer(state, { type: "setTerm", term: "旧书词条" });
    state = impactModalReducer(state, { type: "setProposal", proposal: "旧书改动" });
    state = impactModalReducer(state, { type: "switchBook", bookScopeKey: scopeB });
    expect(state).toMatchObject({
      open: false,
      bookScopeKey: scopeB,
      choice: "",
      term: "",
      proposal: "",
      result: null,
      error: null,
      busy: false,
    });
  });
});

describe("快捷入口筛选排序与结果契约（保留原 testid 与点引用跳转）", () => {
  it("快捷入口优先展示角色与待回收伏笔、控制上限并保留当前选中项", () => {
    const manyEntities = Array.from({ length: MAX_QUICK_ENTITIES + 3 }, (_, i) => ({
      id: `e_${i}`,
      relPath: `codex/e_${i}.yaml`,
      kind: i % 2 === 0 ? "item" : "character",
      name: `条目${i}`,
      aliases: [],
      factCount: 0,
    }));
    const manyThreads = Array.from({ length: MAX_QUICK_THREADS + 2 }, (_, i) => ({
      id: `t_${i}`,
      note: `绝密备注-${i}`,
      plantedAt: { chapter: "c1", edge: "start" as const },
      resolvedAt: i < 4 ? { chapter: "c2", edge: "end" as const } : undefined,
    }));
    const listing = makeListing({
      entities: manyEntities,
      book: { ...makeListing().book, foreshadows: manyThreads },
    });

    const picks = selectImpactQuickPicks(listing, "entity:e_0");
    expect(picks.entities).toHaveLength(MAX_QUICK_ENTITIES);
    expect(picks.entities[0]?.isCharacter).toBe(true);
    expect(picks.entities.some((item) => item.id === "e_0")).toBe(true);
    expect(picks.threads).toHaveLength(MAX_QUICK_THREADS);
    expect(picks.threads[0]?.statusLabel).toBe("待回收");
    expect(picks.hiddenCount).toBe(5);
    for (const thread of picks.threads) {
      expect(thread.label).not.toContain("绝密备注");
    }

    const chapterMap = new Map([["c1", "廊下听雨"]]);
    expect(formatForeshadowQuickLabel(manyThreads[0]!, chapterMap)).toBe("《廊下听雨》章首");
    expect(formatForeshadowOptionLabel(manyThreads[0]!, 0, chapterMap)).toBe("伏笔 1 · 《廊下听雨》章首（已回收）");
    expect(impactEntityKindLabel("character")).toBe("人物");
    expect(impactEntityKindLabel("item")).toBe("物件");
    expect(impactEntityKindLabel("constructor")).toBe("constructor");
  });

  it("结果视图保留全部既有 testid、blockquote 纯原文与点引用跳转按钮，且返修指令不泄密", async () => {
    const listing = makeListing();
    const body1 = "风起得早。\n林知远把铜铃挂在廊柱下。木梯还在颤。\n庭院静了下来。";
    const body2 = "天快亮了。\n林先生解下腰间旧铃。";
    const entityDoc: BookEntityDocument = {
      kind: "entity",
      mountId: "mount-alpha",
      id: "e_lin",
      relPath: "codex/e_lin.yaml",
      fileHashHex: "h-lin",
      hasBom: false,
      lineEnding: "LF",
      entityKind: "character",
      name: "林知远",
      aliases: ["林先生"],
      facts: [
        {
          id: "f1",
          text: "林知远把铜铃挂在廊下作记号。",
          validFrom: { chapter: "c1", edge: "start" },
          readerFrom: { chapter: "c1", edge: "start" },
          knowledge: { learned: [], commonFrom: { chapter: "c1", edge: "start" } },
          source: { chapter: "c1", quote: "林知远把铜铃挂在廊柱下。" },
        },
      ],
      diagnostics: [],
      data: {},
      rawText: "",
    };
    const client = makeFakeClient(
      {
        c1: { title: "廊下听雨", body: body1, hash: "h-c1" },
        c2: { title: "断铃夜渡", body: body2, hash: "h-c2" },
      },
      { e_lin: entityDoc },
    );

    const report: ImpactReport = await traceImpact(client, listing, "entity:e_lin", "");
    expect(report.groups).toHaveLength(2);
    expect(report.last?.source.quote).toBe("林先生解下腰间旧铃。");
    expect(JSON.stringify(report)).not.toContain(SECRET_NOTE_A);
    expect(JSON.stringify(report)).not.toContain(SECRET_NOTE_B);

    const scopeKey = buildImpactBookScopeKey(listing);
    const state = {
      ...createImpactModalState(scopeKey),
      open: true,
      choice: "entity:e_lin",
      proposal: "林知遥",
      result: report,
    };
    const html = renderToStaticMarkup(
      createElement(StudioImpactDialogBody, {
        listing,
        state,
        onClose: () => {},
        onChoiceChange: () => {},
        onTermChange: () => {},
        onProposalChange: () => {},
        onSubmit: () => {},
        onPickQuick: () => {},
        onToggleThreadNote: () => {},
        onOpenRow: () => {},
      }),
    );

    // 保留原 testid 契约
    for (const testId of [
      "impact-close",
      "impact-source",
      "impact-change",
      "impact-trace",
      "impact-report",
      "impact-last",
      "impact-chapter",
      "impact-row",
      "impact-jump",
      "impact-revise",
      "impact-quote-jump",
    ]) {
      expect(html).toContain(`data-testid="${testId}"`);
    }
    expect(html).toContain('data-chapter-id="c1"');
    expect(html).toContain('data-direct="true"');
    expect(html).toContain('data-direct="false"');

    // blockquote 内部按钮纯文本严格等于原句，保持既有实窗选择器 row.querySelector('blockquote').textContent 契约
    const blockquotes = [...html.matchAll(/<blockquote[^>]*>(.*?)<\/blockquote>/gu)].map((m) =>
      (m[1] ?? "").replace(/<[^>]+>/gu, ""),
    );
    expect(blockquotes).toContain("林知远把铜铃挂在廊柱下。");
    expect(blockquotes).toContain("木梯还在颤。");
    expect(blockquotes).toContain("林先生解下腰间旧铃。");

    // 返修指令对伏笔使用「这条伏笔」，不带入私密 note
    expect(buildImpactRevisionInstruction(listing, "entity:e_lin", "", "林知遥")).toBe(
      "拟将「林知远」改为「林知遥」。只调整选中的原句，不改其他地方。",
    );
    expect(buildImpactRevisionInstruction(listing, "thread:fs_resolved", "", "银铃")).toBe(
      "拟将「这条伏笔」改为「银铃」。只调整选中的原句，不改其他地方。",
    );
    expect(buildImpactRevisionInstruction(listing, "", "铜铃", "铁铃")).toBe(
      "拟将「铜铃」改为「铁铃」。只调整选中的原句，不改其他地方。",
    );
  });
});

describe("真模态键盘焦点循环、Esc/关闭焦点返回与温纸/墨夜样式契约", () => {
  it("Esc 关闭并要求返回焦点，Tab / Shift+Tab 在弹窗内循环不漏出", () => {
    expect(
      resolveImpactDialogKeyAction("Escape", false, {
        count: 4,
        activeIndex: 1,
        activeIsDialog: false,
        activeInsideDialog: true,
      }),
    ).toEqual({ kind: "close", restoreFocus: true });

    expect(
      resolveImpactDialogKeyAction("Tab", false, {
        count: 4,
        activeIndex: 3,
        activeIsDialog: false,
        activeInsideDialog: true,
      }),
    ).toEqual({ kind: "focusFirst" });

    expect(
      resolveImpactDialogKeyAction("Tab", true, {
        count: 4,
        activeIndex: 0,
        activeIsDialog: false,
        activeInsideDialog: true,
      }),
    ).toEqual({ kind: "focusLast" });

    expect(
      resolveImpactDialogKeyAction("Tab", true, {
        count: 4,
        activeIndex: -1,
        activeIsDialog: true,
        activeInsideDialog: true,
      }),
    ).toEqual({ kind: "focusLast" });

    expect(
      resolveImpactDialogKeyAction("Tab", false, {
        count: 4,
        activeIndex: 1,
        activeIsDialog: false,
        activeInsideDialog: true,
      }),
    ).toEqual({ kind: "noop" });

    expect(
      resolveImpactDialogKeyAction("Tab", false, {
        count: 0,
        activeIndex: -1,
        activeIsDialog: true,
        activeInsideDialog: true,
      }),
    ).toEqual({ kind: "focusDialog" });
  });

  it("关闭返回焦点时优先回到触发源，触发源失效时安全回退到因果排查按钮", () => {
    const makeNode = (opts: Partial<FocusableElementLike> = {}): FocusableElementLike => ({
      isConnected: true,
      disabled: false,
      closest: () => null,
      focus: () => {},
      ...opts,
    });

    const opener = makeNode();
    const trigger = makeNode();
    expect(resolveImpactReturnFocusTarget(opener, trigger)).toBe(opener);

    const hiddenOpener = makeNode({ closest: () => ({}) });
    expect(resolveImpactReturnFocusTarget(hiddenOpener, trigger)).toBe(trigger);

    const detachedOpener = makeNode({ isConnected: false });
    expect(resolveImpactReturnFocusTarget(detachedOpener, trigger)).toBe(trigger);

    const disabledTrigger = makeNode({ disabled: true });
    expect(resolveImpactReturnFocusTarget(detachedOpener, disabledTrigger)).toBeNull();
  });

  it("样式完全基于现有温纸/墨夜语义变量，具备真模态遮罩与 1000×660 防横向溢出约束", () => {
    const css = fs.readFileSync(impactCssPath, "utf8");
    expect(css).toContain(".impact-preview::backdrop");
    expect(css).toContain("var(--backdrop)");
    expect(css).toContain("var(--bg-elevated)");
    expect(css).toContain("var(--bg-rail)");
    expect(css).toContain("var(--bg-stage)");
    expect(css).toContain("var(--shadow-popover)");
    expect(css).toContain("var(--font-reading)");
    expect(css).toContain("overflow-x: hidden");
    // 不硬编码十六进制色或纯黑 rgba/rgb 遮罩，确保温纸与墨夜一致适配
    expect(css).not.toMatch(/#[0-9a-fA-F]{3,8}\b/u);
    expect(css).not.toMatch(/\brgba?\(/u);
  });
});
