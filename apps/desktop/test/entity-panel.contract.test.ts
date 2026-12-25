import { createElement, createRef } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import {
  validateBookSaveFactRequest,
  type BookChapterDocument,
  type BookEntityDocument,
  type BookRecoveryCandidate,
  type BookWorkspaceListing,
  type WorkspacePortClient,
} from "@zhibi/book";
import type { OfficialTarget } from "../src/shared/studio-contract.js";
import {
  resolveCreateDirectory,
  resolveImpactContext,
  resolveWorkspaceSplitLayout,
} from "../src/renderer/App.js";
import { BookRail, resolveRailTabKey } from "../src/renderer/BookRail.js";
import {
  CHAPTER_STATUS_LABELS,
  ChapterHeader,
  formatChapterPovLabel,
  formatChapterStyleLabel,
} from "../src/renderer/ChapterHeader.js";
import {
  EntityCreatePanel,
  EntityPanel,
  formatEntitySidebarBadge,
  formatFactKnowledge,
} from "../src/renderer/EntityPanel.js";
import {
  buildAuthorSaveFactRequest,
  collectReservedEntityIds,
  StudioFactForm,
  suggestEntityId,
  validateNewEntityId,
} from "../src/renderer/StudioFactForm.js";

const HASH_A = "a".repeat(64);
const HASH_B = "b".repeat(64);

function makeListing(overrides: Partial<BookWorkspaceListing> = {}): BookWorkspaceListing {
  return {
    mountId: "mount-1",
    bookDir: "/virtual/book",
    book: {
      id: "book_test",
      title: "渡口梅雨",
      formatVersion: 1,
      volumes: [
        { id: "v_1", title: "第一卷", index: 0 },
        { id: "v_2", title: "第二卷", index: 1 },
      ],
      foreshadows: [
        {
          id: "fs_umbrella",
          note: "红伞的伞骨里藏着一张当票",
          plantedAt: { chapter: "ch_1", after: "阿乔收起了红伞。" },
        },
      ],
    },
    chapters: [
      {
        id: "ch_1",
        volumeId: "v_1",
        volumeTitle: "第一卷",
        volumeIndex: 0,
        order: 10,
        title: "梅雨",
        relPath: "manuscript/v_1/01-meiyu.md",
        pov: { mode: "third_limited", entity: "e_qiao" },
        styleId: "s_baimiao",
        hasOrderConflict: false,
        orderConflictPaths: [],
      },
      {
        id: "ch_2",
        volumeId: "v_1",
        volumeTitle: "第一卷",
        volumeIndex: 0,
        order: 20,
        title: "渡口",
        relPath: "manuscript/v_1/02-dukou.md",
        pov: { mode: "omniscient" },
        styleId: null,
        hasOrderConflict: false,
        orderConflictPaths: [],
      },
      {
        id: "ch_3",
        volumeId: "v_2",
        volumeTitle: "第二卷",
        volumeIndex: 1,
        order: 10,
        title: "归舟",
        relPath: "manuscript/v_2/01-guizhou.md",
        pov: null,
        styleId: null,
        hasOrderConflict: false,
        orderConflictPaths: [],
      },
    ],
    entities: [
      {
        id: "e_qiao",
        relPath: "codex/e_qiao.yaml",
        kind: "character",
        name: "阿乔",
        aliases: ["乔姑娘", "渡头阿乔"],
        factCount: 1,
      },
      {
        id: "e_jin",
        relPath: "codex/e_jin.yaml",
        kind: "character",
        name: "阿锦",
        aliases: [],
        factCount: 0,
      },
    ],
    styles: {
      present: true,
      healthy: true,
      profiles: [
        {
          id: "s_baimiao",
          name: "白描",
          directives: ["少形容词"],
          bannedTerms: [],
          examples: [],
        },
      ],
    },
    diagnostics: [],
    pausedChapterIds: [],
    pausedEntityIds: [],
    ...overrides,
  };
}

function makeChapterDoc(overrides: Partial<BookChapterDocument> = {}): BookChapterDocument {
  return {
    kind: "chapter",
    mountId: "mount-1",
    id: "ch_1",
    volumeId: "v_1",
    volumeTitle: "第一卷",
    order: 10,
    title: "梅雨",
    relPath: "manuscript/v_1/01-meiyu.md",
    pov: { mode: "third_limited", entity: "e_qiao" },
    worldAsOf: null,
    povChanges: [],
    styleId: "s_baimiao",
    note: null,
    diagnostics: [],
    frontmatter: {},
    body: "阿乔收起了红伞。",
    rawText: "---\nid: ch_1\n---\n阿乔收起了红伞。",
    fileHashHex: HASH_A,
    checkoutToken: "none",
    hasBom: true,
    lineEnding: "CRLF",
    hasOrderConflict: false,
    orderConflictPaths: [],
    ...overrides,
  };
}

function makeEntityDoc(overrides: Partial<BookEntityDocument> = {}): BookEntityDocument {
  return {
    kind: "entity",
    mountId: "mount-1",
    id: "e_qiao",
    relPath: "codex/e_qiao.yaml",
    entityKind: "character",
    name: "阿乔",
    aliases: ["乔姑娘", "渡头阿乔"],
    facts: [
      {
        id: "f_origin",
        text: "阿乔左腕有一道旧伤。",
        validFrom: { chapter: "ch_1", edge: "start" },
        readerFrom: null,
        knowledge: {
          learned: [{ who: "e_jin", at: { chapter: "ch_2", edge: "start" } }],
        },
        source: "author",
      },
      {
        id: "f_umbrella",
        slot: "持物",
        text: "阿乔在渡口收起了红伞。",
        validFrom: { chapter: "ch_1", after: "阿乔收起了红伞。" },
        readerFrom: { chapter: "ch_1", after: "阿乔收起了红伞。" },
        knowledge: {
          learned: [],
          commonFrom: { chapter: "ch_1", edge: "end" },
        },
        source: { chapter: "ch_1", quote: "阿乔收起了红伞。" },
      },
    ],
    diagnostics: [
      {
        diagnosticPath: "codex/e_qiao.yaml",
        category: "entity",
        code: "INVALID_FACT",
        field: "facts[2].validFrom",
        factId: "f_broken",
        message: "缺少有效生效时点",
        previewable: true,
        evidence: { text: "损坏待复核条目" },
      },
    ],
    data: {},
    rawText: "# 保留注释\nid: e_qiao\nkind: character\nname: 阿乔\n",
    fileHashHex: HASH_B,
    hasBom: false,
    lineEnding: "LF",
    ...overrides,
  };
}

const dummyClient = {} as unknown as WorkspacePortClient;

describe("P0-1 新建书空路径交互契约（resolveCreateDirectory）", () => {
  it("空路径且非引导时调用选目录；取消绝不创建", async () => {
    let pickedCount = 0;
    const picked = await resolveCreateDirectory({
      dirInput: "   ",
      pickDirectory: async () => {
        pickedCount += 1;
        return "  /tmp/new-novel  ";
      },
    });
    expect(pickedCount).toBe(1);
    expect(picked).toEqual({ kind: "ready", bookDir: "/tmp/new-novel" });

    const cancelled = await resolveCreateDirectory({
      dirInput: "",
      pickDirectory: async () => null,
    });
    expect(cancelled).toEqual({ kind: "cancelled" });

    const blankPicked = await resolveCreateDirectory({
      dirInput: "",
      pickDirectory: async () => "   ",
    });
    expect(blankPicked).toEqual({ kind: "cancelled" });
  });

  it("引导模式下空路径不静默弹窗并明确提示；已有路径直接返回", async () => {
    let called = false;
    const guided = await resolveCreateDirectory({
      dirInput: "",
      guidedIdea: "写一个雨夜故事",
      pickDirectory: async () => {
        called = true;
        return "/tmp/should-not-pick";
      },
    });
    expect(called).toBe(false);
    expect(guided.kind).toBe("error");

    const ready = await resolveCreateDirectory({
      dirInput: "/tmp/existing-empty",
      guidedIdea: "写一个雨夜故事",
      pickDirectory: async () => {
        called = true;
        return null;
      },
    });
    expect(called).toBe(false);
    expect(ready).toEqual({ kind: "ready", bookDir: "/tmp/existing-empty" });
  });
});

describe("P0-2 分屏工作台独立布局态契约（resolveWorkspaceSplitLayout）", () => {
  const dockedTarget: OfficialTarget = {
    kind: "chapter",
    chapterId: "ch_1",
    title: "梅雨",
    fileHashHex: HASH_A,
    checkoutToken: "none",
    editSessionId: "s1",
    editSeq: 1,
    span: null,
  };

  it("已打开章节时 splitStudio 或 docked 任一开启都进入 data-companion 且正文不隐藏", () => {
    expect(
      resolveWorkspaceSplitLayout({
        studioOpen: true,
        docked: null,
        splitStudio: true,
        hasChapter: true,
        hasStudio: true,
        leavePending: false,
        composing: false,
      }),
    ).toEqual({ companionLayout: true, formalStageHidden: false });

    expect(
      resolveWorkspaceSplitLayout({
        studioOpen: true,
        docked: dockedTarget,
        splitStudio: false,
        hasChapter: true,
        hasStudio: true,
        leavePending: false,
        composing: false,
      }),
    ).toEqual({ companionLayout: true, formalStageHidden: false });
  });

  it("宽屏工作台或无章节时隐藏正文；关闭工作台后恢复常规布局；组字或待离开不隐藏正文", () => {
    expect(
      resolveWorkspaceSplitLayout({
        studioOpen: true,
        docked: null,
        splitStudio: false,
        hasChapter: true,
        hasStudio: true,
        leavePending: false,
        composing: false,
      }),
    ).toEqual({ companionLayout: false, formalStageHidden: true });

    expect(
      resolveWorkspaceSplitLayout({
        studioOpen: true,
        docked: null,
        splitStudio: true,
        hasChapter: false,
        hasStudio: true,
        leavePending: false,
        composing: false,
      }),
    ).toEqual({ companionLayout: false, formalStageHidden: true });

    expect(
      resolveWorkspaceSplitLayout({
        studioOpen: false,
        docked: null,
        splitStudio: false,
        hasChapter: true,
        hasStudio: true,
        leavePending: false,
        composing: false,
      }),
    ).toEqual({ companionLayout: false, formalStageHidden: false });

    expect(
      resolveWorkspaceSplitLayout({
        studioOpen: true,
        docked: null,
        splitStudio: false,
        hasChapter: true,
        hasStudio: true,
        leavePending: false,
        composing: true,
      }),
    ).toEqual({ companionLayout: false, formalStageHidden: false });
  });
});

describe("UI-P0-4 章头中文视角/文风/文件属性与 disk 状态契约", () => {
  const listing = makeListing();

  it("初始 disk 状态展示为本地原稿而不伪称已获耐久保存回执", () => {
    expect(CHAPTER_STATUS_LABELS.disk).toBe("本地原稿");
    expect(CHAPTER_STATUS_LABELS.disk).not.toBe("已保存");
    expect(CHAPTER_STATUS_LABELS.saved).toBe("已保存");
  });

  it("将章节 POV 与文风 ID 映射为中文人物名与文风名", () => {
    expect(formatChapterPovLabel({ mode: "third_limited", entity: "e_qiao" }, listing.entities)).toEqual({
      label: "阿乔（第三人称）",
      detail: "第三人称有限 · 阿乔（e_qiao）",
      resolvedName: "阿乔",
    });
    expect(formatChapterPovLabel({ mode: "first_person", entity: "e_qiao" }, listing.entities)?.label).toBe("阿乔（第一人称）");
    expect(formatChapterPovLabel({ mode: "omniscient" }, listing.entities)?.label).toBe("全知视角");
    expect(formatChapterPovLabel({ mode: "third_limited", entity: "e_unknown" }, listing.entities)).toMatchObject({
      label: "第三人称有限（人物未登记）", detail: "第三人称有限 · e_unknown",
    });
    expect(formatChapterPovLabel(null, listing.entities)).toBeNull();

    expect(formatChapterStyleLabel("s_baimiao", listing.styles.profiles)).toEqual({
      label: "白描",
      detail: "白描（s_baimiao）",
      resolvedName: "白描",
    });
    expect(formatChapterStyleLabel("custom_tone", listing.styles.profiles)?.label).toBe("custom_tone");
    expect(formatChapterStyleLabel(null, listing.styles.profiles)).toBeNull();
  });

  it("ChapterHeader 渲染中文胶囊与默认收起的文件属性浮层，并保留原有测试选择器", () => {
    const html = renderToStaticMarkup(
      createElement(ChapterHeader, {
        doc: makeChapterDoc(),
        state: {
          state: "disk",
          title: "梅雨",
          sha: HASH_A,
          editSeq: 0,
          unsaved: false,
          connected: true,
          frozen: false,
          composing: false,
          titleRequired: false,
          leavePending: false,
          canLeaveDraft: false,
          currentDraft: false,
          draftId: undefined,
          draftError: null,
          issue: null,
        },
        initialTitle: "梅雨",
        titleRef: createRef<HTMLInputElement>(),
        counts: { total: 264, selection: 12 },
        entities: listing.entities,
        styles: listing.styles.profiles,
        onSave: () => {},
      }),
    );

    expect(html).toContain('data-testid="chapter-pov-badge"');
    expect(html).toContain("视角：阿乔（第三人称）");
    expect(html).toContain('data-testid="chapter-style-badge"');
    expect(html).toContain("文风：白描");
    expect(html).toContain('data-testid="chapter-count"');
    expect(html).toContain("本章 264 字符");
    expect(html).toContain("选中 12");
    expect(html).toContain('data-testid="save-status" data-state="disk">本地原稿</span>');
    expect(html).toContain('data-testid="chapter-file-attributes"');
    expect(html).not.toMatch(/data-testid="chapter-file-attributes"[^>]*open/);
    expect(html).toContain('data-testid="doc-id">ch_1</span>');
    expect(html).toContain('data-testid="doc-relpath">manuscript/v_1/01-meiyu.md</span>');
    expect(html).toContain('data-testid="doc-encoding">UTF-8 BOM · CRLF</span>');
    expect(html).toContain('data-testid="chapter-title-input"');
  });
});

describe("UI-P0-4 人物与设定面板、YAML 默认收起及 saveFact 契约", () => {
  const listing = makeListing();
  const chapterTitles = new Map(listing.chapters.map((ch) => [ch.id, ch.title]));
  const entityNames = new Map(listing.entities.map((ent) => [ent.id, ent.name]));

  it("侧栏实体徽标展示 1 条设定，0 条时隐藏数字仅显类别", () => {
    expect(formatEntitySidebarBadge("character", 1)).toBe("人物 · 1 条设定");
    expect(formatEntitySidebarBadge("character", 0)).toBe("人物");
    expect(formatEntitySidebarBadge("object", 3)).toBe("物件 · 3 条设定");
  });

  it("EntityPanel 渲染名片/别名、可读事实与知情状态、修订入口，并默认收起原始 YAML", () => {
    const doc = makeEntityDoc();
    expect(formatFactKnowledge(doc.facts[0]!, chapterTitles, entityNames)).toEqual([
      "知情人物：阿锦（《渡口》章首）",
    ]);

    const html = renderToStaticMarkup(
      createElement(EntityPanel, {
        doc,
        listing,
        client: dummyClient,
        chapterTitles,
        onTraceSource: () => {},
        onFactSaved: async () => {},
        onReloadEntity: async () => doc,
      }),
    );

    expect(html).toContain('data-testid="entity-viewer"');
    expect(html).toContain('data-testid="entity-name">阿乔</h1>');
    expect(html).toContain('data-testid="entity-kind-label">人物</span>');
    expect(html).toContain('data-testid="entity-fact-count">2 条设定</span>');
    expect(html).toContain("乔姑娘");
    expect(html).toContain("渡头阿乔");
    expect(html).toContain('data-testid="entity-add-fact-btn"');
    expect(html).toContain("新增设定");
    expect(html).toContain('data-testid="entity-edit-fact-f_origin"');
    expect(html).toContain('data-testid="entity-edit-fact-f_umbrella"');
    expect(html).toContain("仅作者可见 · 不发给 AI");
    expect(html).toContain("读者可知");
    expect(html).toContain("作者设定");
    expect(html).toContain("原句依据");
    expect(html).toContain("知情人物：阿锦（《渡口》章首）");
    expect(html).toContain('data-testid="studio-fact-source"');
    expect(html).toContain('data-testid="entity-fact-needs-review"');
    expect(html).toContain("待复核");
    // 原始 YAML 抽屉默认收起（无 open 属性），但保留原 DOM 选择器与完整原件文本
    expect(html).toContain('data-testid="entity-yaml-drawer"');
    expect(html).not.toMatch(/data-testid="entity-yaml-drawer"[^>]*open/);
    expect(html).toContain('data-testid="entity-raw-yaml"');
    expect(html).toContain("# 保留注释");
    expect(html).toContain('data-testid="doc-id">e_qiao</span>');
    expect(html).toContain('data-testid="doc-relpath">codex/e_qiao.yaml</span>');
  });

  it("buildAuthorSaveFactRequest 严格遵循 @zhibi/book saveFact 契约并保留原句来源", () => {
    const reserved = collectReservedEntityIds(listing);
    const suggested = suggestEntityId("character", reserved, () => "deadbeef");
    expect(suggested).toBe("e_char_deadbeef");
    expect(validateNewEntityId(".hidden", reserved)).not.toBeNull();
    expect(validateNewEntityId("e_qiao", reserved)).not.toBeNull();
    expect(validateNewEntityId("ch_1", reserved)).not.toBeNull();
    expect(validateNewEntityId("a/b", reserved)).not.toBeNull();

    // 1) 新建实体 + 首条作者设定事实（默认私有，source: "author"，不带 sourceFileHash）
    const createReq = buildAuthorSaveFactRequest({
      mountId: listing.mountId,
      mode: { kind: "create-entity" },
      reservedIds: reserved,
      newEntity: { id: "e_shen", name: "沈砚", kind: "character" },
      text: "沈砚随身带着半块铜鱼符。",
      slot: "",
      validFrom: { chapter: "ch_1", edge: "start" },
      readerFrom: null,
      learned: [{ who: "e_qiao", at: { chapter: "ch_1", edge: "end" } }],
      newFactId: "f_first",
    });
    expect(createReq.expectedFileHash).toBeNull();
    expect(createReq.newEntity).toEqual({ name: "沈砚", kind: "character" });
    expect(createReq.sourceFileHash).toBeUndefined();
    expect(createReq.fact.source).toBe("author");
    expect(createReq.fact.readerFrom).toBeNull();
    expect(() => validateBookSaveFactRequest(createReq)).not.toThrow();

    // 2) 既有实体新增设定（带文件哈希，不带 newEntity）
    const doc = makeEntityDoc();
    const addReq = buildAuthorSaveFactRequest({
      mountId: listing.mountId,
      mode: { kind: "add-fact", entity: doc },
      reservedIds: reserved,
      text: "阿乔不识水性。",
      slot: "技能",
      validFrom: { chapter: "ch_1", edge: "start" },
      readerFrom: null,
      learned: [],
      newFactId: "f_added",
    });
    expect(addReq.expectedFileHash).toBe(doc.fileHashHex);
    expect(addReq.newEntity).toBeUndefined();
    expect(addReq.fact.source).toBe("author");
    expect(() => validateBookSaveFactRequest(addReq)).not.toThrow();

    // 3) 修订带原句依据的事实：完整保留 BookQuoteRef 来源，不退化为 author 或伪造引用
    const editQuoteReq = buildAuthorSaveFactRequest({
      mountId: listing.mountId,
      mode: { kind: "edit-fact", entity: doc, factId: "f_umbrella" },
      reservedIds: reserved,
      text: "阿乔在渡口悄悄收起了红伞。",
      slot: "持物",
      validFrom: { chapter: "ch_1", after: "阿乔收起了红伞。" },
      readerFrom: { chapter: "ch_1", after: "阿乔收起了红伞。" },
      commonFrom: { chapter: "ch_1", edge: "end" },
      learned: [],
    });
    expect(editQuoteReq.fact.id).toBe("f_umbrella");
    expect(editQuoteReq.fact.source).toEqual({ chapter: "ch_1", quote: "阿乔收起了红伞。" });
    expect(editQuoteReq.expectedFileHash).toBe(doc.fileHashHex);
    expect(editQuoteReq.sourceFileHash).toBeUndefined();
    expect(() => validateBookSaveFactRequest(editQuoteReq)).not.toThrow();

    // 4) 禁止同一人物重复知情记录
    expect(() =>
      buildAuthorSaveFactRequest({
        mountId: listing.mountId,
        mode: { kind: "add-fact", entity: doc },
        reservedIds: reserved,
        text: "重复知情测试",
        slot: "",
        validFrom: { chapter: "ch_1", edge: "start" },
        readerFrom: null,
        learned: [
          { who: "e_jin", at: { chapter: "ch_1", edge: "start" } },
          { who: "e_jin", at: { chapter: "ch_2", edge: "start" } },
        ],
      }),
    ).toThrow("每个人只需登记一次知情时点");
  });

  it("空书缺少时间锚点时明确给出新建第一章动作并禁用提交，绝不伪造锚点", () => {
    const emptyListing = makeListing({ chapters: [], entities: [] });
    const html = renderToStaticMarkup(
      createElement(EntityCreatePanel, {
        listing: emptyListing,
        client: dummyClient,
        onCancel: () => {},
        onCreated: async () => {},
        onCreateFirstChapter: () => {},
      }),
    );

    expect(html).toContain('data-testid="entity-create-panel"');
    expect(html).toContain('data-testid="entity-missing-anchor-notice"');
    expect(html).toContain('data-testid="entity-create-first-chapter"');
    expect(html).toContain("新建第一章");
    expect(html).toMatch(/<button[^>]*data-testid="studio-fact-save"[^>]*disabled=""/);
  });

  it("有章节时新建设定卡片默认作者私有不出站并允许按契约创建首条事实", () => {
    const html = renderToStaticMarkup(
      createElement(EntityCreatePanel, {
        listing,
        client: dummyClient,
        onCancel: () => {},
        onCreated: async () => {},
      }),
    );

    expect(html).not.toContain('data-testid="entity-missing-anchor-notice"');
    expect(html).toContain('<option value="private" selected="">仅作者可见 · 不发给 AI</option>');
    expect(html).toMatch(/<button[^>]*data-testid="studio-fact-save"(?![^>]*disabled)/);
  });

  it("StudioFactForm 在修订原句事实、全冲突缺锚点、以及原有选区模式下各自守住契约", () => {
    const doc = makeEntityDoc();

    // 1) 修订带原句来源的事实：展示保留的原句依据并启用提交
    const editQuoteHtml = renderToStaticMarkup(
      createElement(StudioFactForm, {
        listing,
        client: dummyClient,
        authorMode: { kind: "edit-fact", entity: doc, factId: "f_umbrella" },
        onClose: () => {},
        onSaved: () => {},
      }),
    );
    expect(editQuoteHtml).toContain('data-testid="entity-preserved-quote-source"');
    expect(editQuoteHtml).toContain("阿乔收起了红伞。");
    expect(editQuoteHtml).toContain("阿乔在渡口收起了红伞。");
    expect(editQuoteHtml).toMatch(/<button[^>]*data-testid="studio-fact-save"(?![^>]*disabled)/);

    // 2) 全章 order 冲突时新增设定：明确提示缺可用锚点并禁用提交，不伪造时点
    const conflictListing = makeListing({
      chapters: listing.chapters.map((ch) => ({ ...ch, hasOrderConflict: true })),
    });
    const conflictHtml = renderToStaticMarkup(
      createElement(StudioFactForm, {
        listing: conflictListing,
        client: dummyClient,
        authorMode: { kind: "add-fact", entity: doc },
        onClose: () => {},
        onSaved: () => {},
      }),
    );
    expect(conflictHtml).toContain('data-testid="entity-missing-anchor-notice"');
    expect(conflictHtml).toContain("顺序冲突");
    expect(conflictHtml).toMatch(/<button[^>]*data-testid="studio-fact-save"[^>]*disabled=""/);

    // 3) 既有 StudioDesk 选区记为事实模式完全向后兼容
    const quoteModeHtml = renderToStaticMarkup(
      createElement(StudioFactForm, {
        listing,
        client: dummyClient,
        source: {
          kind: "chapter",
          chapterId: "ch_1",
          title: "梅雨",
          fileHashHex: HASH_A,
          checkoutToken: "none",
          editSessionId: "s1",
          editSeq: 1,
          span: { from: 0, to: 8, quote: "阿乔收起了红伞。", prefix: "", suffix: "" },
        },
        onClose: () => {},
        onOpenSource: () => {},
        onSaved: () => {},
      }),
    );
    expect(quoteModeHtml).toContain('data-testid="studio-fact-entity"');
    expect(quoteModeHtml).toContain('data-testid="studio-fact-text"');
    expect(quoteModeHtml).toContain('data-testid="studio-fact-reader"');
    expect(quoteModeHtml).toContain("本次圈选原句之后");
    expect(quoteModeHtml).toContain("返回工作台");
  });
});

describe("UI-P1-2 左栏分段 Tab、常驻诊断恢复、调序可见性与伏笔防剧透", () => {
  const listing = makeListing({
    diagnostics: [
      {
        diagnosticPath: "manuscript/v_1/broken.md",
        category: "chapter",
        code: "INVALID_CHAPTER_FRONTMATTER",
        message: "章头缺少 title",
        previewable: true,
      },
    ],
  });
  const chaptersByVolume = new Map([
    ["v_1", listing.chapters.filter((ch) => ch.volumeId === "v_1")],
    ["v_2", listing.chapters.filter((ch) => ch.volumeId === "v_2")],
  ]);
  const chapterTitleMap = new Map(listing.chapters.map((ch) => [ch.id, ch.title]));
  const recoveries: ReadonlyArray<BookRecoveryCandidate> = [
    {
      saveId: "rec-1",
      operation: "draft",
      chapterId: "ch_1",
      editSeq: 2,
      relPath: "manuscript/v_1/01-meiyu.md",
      status: "failed",
      targetHashHex: HASH_A,
      baselineHashHex: HASH_B,
      updatedAt: "2026-12-20T05:00:00.000Z",
    },
  ];

  it("resolveRailTabKey 支持方向键与 Home/End 焦点循环导航", () => {
    expect(resolveRailTabKey("chapters", "ArrowRight")).toBe("entities");
    expect(resolveRailTabKey("entities", "ArrowRight")).toBe("threads");
    expect(resolveRailTabKey("threads", "ArrowRight")).toBe("chapters");
    expect(resolveRailTabKey("chapters", "ArrowLeft")).toBe("threads");
    expect(resolveRailTabKey("threads", "Home")).toBe("chapters");
    expect(resolveRailTabKey("chapters", "End")).toBe("threads");
    expect(resolveRailTabKey("chapters", "Enter")).toBeNull();
  });

  it("分段 Tab 保留内部选择器，单章卷不渲染调序箭头，恢复与诊断跨 Tab 常驻，搜索在滚动区外固定", () => {
    const renderRail = (activeTab: "chapters" | "entities" | "threads", openThreadIds: ReadonlySet<string> = new Set()) =>
      renderToStaticMarkup(
        createElement(BookRail, {
          listing,
          client: dummyClient,
          studioAvailable: true,
          busy: false,
          hasSelection: false,
          selectionKey: "id:ch_1",
          activeTab,
          onTabChange: () => {},
          collapsedVolumes: new Set(),
          onToggleVolume: () => {},
          openThreadIds,
          onToggleThread: () => {},
          chaptersByVolume,
          chapterTitleMap,
          diagnosticItems: listing.diagnostics,
          recoveries,
          searchSlot: createElement("div", { "data-testid": "stub-search-slot" }, "搜索"),
          impactSlot: createElement("button", { type: "button", "data-testid": "studio-impact" }, "因果热力"),
          onCreateChapter: () => {},
          onReadById: () => {},
          onReadDiagnosticPath: () => {},
          onBeginMaintenance: () => {},
          onOpenMatrix: () => {},
          onTraceSource: () => {},
          onStartCreateEntity: () => {},
          onShowCandidate: () => {},
        }),
      );

    const chaptersHtml = renderRail("chapters");
    expect(chaptersHtml).toContain('data-testid="nav-chapters" aria-selected="true" aria-controls="rail-panel-chapters" tabindex="0"');
    expect(chaptersHtml).toContain('data-testid="nav-entities" aria-selected="false" aria-controls="rail-panel-entities" tabindex="-1"');
    expect(chaptersHtml).toContain('data-testid="nav-threads" aria-selected="false" aria-controls="rail-panel-threads" tabindex="-1"');
    // 搜索位于固定顶部区、在滚动列表区之前
    expect(chaptersHtml.indexOf('data-testid="stub-search-slot"')).toBeLessThan(
      chaptersHtml.indexOf('class="rail-scroll-body"'),
    );
    // 多章卷（v_1）有调序按钮；单章卷（v_2: ch_3）不渲染调序按钮
    expect(chaptersHtml).toContain('data-testid="chapter-up-ch_1"');
    expect(chaptersHtml).toContain('data-testid="chapter-down-ch_2"');
    expect(chaptersHtml).not.toContain('data-testid="chapter-up-ch_3"');
    expect(chaptersHtml).not.toContain('data-testid="chapter-down-ch_3"');
    // 诊断与恢复常驻
    expect(chaptersHtml).toContain('data-testid="workspace-diagnostics-section"');
    expect(chaptersHtml).toContain('data-testid="recovery-item-rec-1"');

    // 切到设定 Tab：诊断与恢复依然常驻，实体徽标为 1 条设定 / 人物
    const entitiesHtml = renderRail("entities");
    expect(entitiesHtml).toContain('data-testid="nav-entities" aria-selected="true"');
    expect(entitiesHtml).toContain('data-testid="workspace-diagnostics-section"');
    expect(entitiesHtml).toContain('data-testid="recovery-item-rec-1"');
    expect(entitiesHtml).toContain('data-testid="new-entity-btn"');
    expect(entitiesHtml).toContain("人物 · 1 条设定");

    // 伏笔收起时绝不渲染私密备注文本、title 或 aria 标签
    const threadsCollapsedHtml = renderRail("threads", new Set());
    expect(threadsCollapsedHtml).toContain('data-testid="nav-threads" aria-selected="true"');
    expect(threadsCollapsedHtml).toContain('data-testid="studio-thread"');
    expect(threadsCollapsedHtml).toContain('data-testid="thread-summary"');
    expect(threadsCollapsedHtml).not.toContain("红伞的伞骨里藏着一张当票");
    expect(threadsCollapsedHtml).not.toContain("伞骨");
    expect(threadsCollapsedHtml).not.toContain("当票");
    expect(threadsCollapsedHtml).not.toContain('data-testid="thread-private-note"');

    // 伏笔展开后才渲染私密备注与操作按钮
    const threadsExpandedHtml = renderRail("threads", new Set(["fs_umbrella"]));
    expect(threadsExpandedHtml).toContain('data-testid="thread-private-note">红伞的伞骨里藏着一张当票</p>');
    expect(threadsExpandedHtml).toContain('data-testid="thread-resolve"');
    expect(threadsExpandedHtml).toContain('data-testid="studio-thread-source"');
    expect(threadsExpandedHtml).toContain('data-testid="studio-thread-discuss"');
  });

  it("卷折叠后隐藏该卷章节并更新 aria-expanded，不影响其他展开卷", () => {
    const collapsedHtml = renderToStaticMarkup(
      createElement(BookRail, {
        listing,
        client: dummyClient,
        studioAvailable: true,
        busy: false,
        hasSelection: false,
        selectionKey: "id:ch_3",
        activeTab: "chapters",
        onTabChange: () => {},
        collapsedVolumes: new Set(["v_1"]),
        onToggleVolume: () => {},
        openThreadIds: new Set(),
        onToggleThread: () => {},
        chaptersByVolume,
        chapterTitleMap,
        diagnosticItems: [],
        recoveries: [],
        searchSlot: null,
        impactSlot: null,
        onCreateChapter: () => {},
        onReadById: () => {},
        onReadDiagnosticPath: () => {},
        onBeginMaintenance: () => {},
        onOpenMatrix: () => {},
        onTraceSource: () => {},
        onStartCreateEntity: () => {},
        onShowCandidate: () => {},
      }),
    );

    expect(collapsedHtml).toContain('data-testid="volume-toggle-v_1" aria-expanded="false"');
    expect(collapsedHtml).not.toContain('data-testid="chapter-item-ch_1"');
    expect(collapsedHtml).not.toContain('data-testid="chapter-item-ch_2"');
    expect(collapsedHtml).toContain('data-testid="volume-toggle-v_2" aria-expanded="true"');
    expect(collapsedHtml).toContain('data-testid="chapter-item-ch_3"');
  });
});

describe("UI-P1-3 因果热力上下文接线契约（resolveImpactContext）", () => {
  const listing = makeListing();

  it("浏览人物/设定时传 initialEntityId，选中正文时传 initialQuote，无则 undefined", () => {
    expect(
      resolveImpactContext({
        activeDoc: makeEntityDoc(),
        entities: listing.entities,
        hasChapter: false,
        selectedQuote: undefined,
      }),
    ).toEqual({ initialEntityId: "e_qiao", initialQuote: undefined });

    expect(
      resolveImpactContext({
        activeDoc: makeChapterDoc(),
        entities: listing.entities,
        hasChapter: true,
        selectedQuote: "  红伞  ",
      }),
    ).toEqual({ initialEntityId: undefined, initialQuote: "红伞" });

    expect(
      resolveImpactContext({
        activeDoc: makeChapterDoc(),
        entities: listing.entities,
        hasChapter: true,
        selectedQuote: "   ",
      }),
    ).toEqual({ initialEntityId: undefined, initialQuote: undefined });

    expect(
      resolveImpactContext({
        activeDoc: null,
        entities: listing.entities,
        hasChapter: false,
        selectedQuote: "残留选区",
      }),
    ).toEqual({ initialEntityId: undefined, initialQuote: undefined });

    expect(
      resolveImpactContext({
        activeDoc: makeEntityDoc({ id: "e_removed" }),
        entities: listing.entities,
        hasChapter: false,
        selectedQuote: undefined,
      }),
    ).toEqual({ initialEntityId: undefined, initialQuote: undefined });
  });
});
