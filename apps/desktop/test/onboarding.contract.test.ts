import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { RecentBookRecord } from "../src/shared/shell-contract.js";
import { BookShelf, type ShelfOnboardingConfig } from "../src/renderer/BookShelf.js";
import {
  BookOnboardingCue,
  OnboardingPanel,
  resolveOnboardingPanelKeyAction,
  ShelfOnboarding,
} from "../src/renderer/OnboardingGuide.js";
import {
  applyStarterExample,
  clampOnboardingStep,
  consumeNewBookHandoff,
  isStarterExampleText,
  loadOnboardingStatus,
  ONBOARDING_STEPS,
  ONBOARDING_STORAGE_KEY,
  resolveNewBookHandoff,
  saveOnboardingStatus,
  shelfPathGuidance,
  starterExampleText,
  type OnboardingPath,
  type OnboardingStorageLike,
  type PendingNewBookHandoff,
} from "../src/renderer/onboarding-state.js";

// 独立体验审查禁止出现的工程术语与泛化承诺
const FORBIDDEN_JARGON_RE =
  /受控窗口|提前解密|保存回执|事实依据|落稿|仅回填路径|选区外逐字不变|随时可撤销/u;

function createMemoryStorage(initial: Readonly<Record<string, string>> = {}): {
  readonly storage: OnboardingStorageLike;
  readonly store: Map<string, string>;
} {
  const store = new Map<string, string>(Object.entries(initial));
  return {
    store,
    storage: {
      getItem: (key) => store.get(key) ?? null,
      setItem: (key, value) => {
        store.set(key, value);
      },
    },
  };
}

function makeRecentBooks(count: number): readonly RecentBookRecord[] {
  const titles = [
    "盐仓借火",
    "渡口长风",
    "旧书店雨夜",
    "北港信笺",
    "栖港来电",
    "松烟记事",
    "冬河摆渡",
    "青瓷手札",
    "白露茶寮",
  ];
  const baseTime = Date.UTC(2026, 11, 14, 12, 0, 0);
  return Array.from({ length: count }, (_, index) => ({
    bookDir: `/tmp/zhibi-trial/book-${index + 1}`,
    title: titles[index] ?? `试用作品 ${index + 1}`,
    lastOpenedAt: baseTime - index * 86_400_000,
  }));
}

function makeShelfOnboarding(overrides: Partial<ShelfOnboardingConfig> = {}): ShelfOnboardingConfig {
  return {
    visible: true,
    selectedPath: null,
    hasConfiguredProfile: false,
    onSelectPath: () => {},
    onOpenProfile: () => {},
    onOpenPanel: () => {},
    onSkip: () => {},
    ...overrides,
  };
}

function renderBookShelf(overrides: Partial<Parameters<typeof BookShelf>[0]> = {}): string {
  return renderToStaticMarkup(
    createElement(BookShelf, {
      home: true,
      books: [],
      busy: false,
      error: null,
      directory: "",
      title: "",
      onDirectory: () => {},
      onTitle: () => {},
      onPick: () => {},
      onOpen: () => {},
      onCreate: () => {},
      onDismiss: () => {},
      ...overrides,
    }),
  );
}

function extractSection(html: string, marker: string): string {
  const start = html.indexOf(marker);
  expect(start).toBeGreaterThan(-1);
  const tagStart = html.lastIndexOf("<section", start);
  expect(tagStart).toBeGreaterThan(-1);
  const tagEnd = html.indexOf("</section>", start);
  expect(tagEnd).toBeGreaterThan(start);
  return html.slice(tagStart, tagEnd + "</section>".length);
}

describe("本机偏好持久化与隐私边界（loadOnboardingStatus / saveOnboardingStatus）", () => {
  it("空存储与缺省存储默认返回 pending 且无多余提示", () => {
    expect(ONBOARDING_STORAGE_KEY).toBe("zhibi.onboarding.v1");

    const { storage } = createMemoryStorage();
    expect(loadOnboardingStatus(storage)).toEqual({ status: "pending", notice: "" });
    expect(loadOnboardingStatus(null)).toEqual({ status: "pending", notice: "" });

    // 无头 Node 环境下未传入 storage 时安全回退 pending
    if (typeof localStorage === "undefined") {
      expect(loadOnboardingStatus()).toEqual({ status: "pending", notice: "" });
      const fallbackSave = saveOnboardingStatus("completed");
      expect(fallbackSave.saved).toBe(false);
      expect(fallbackSave.notice).toMatch(/[\u4e00-\u9fff]/u);
    }
  });

  it("保存 completed / skipped 仅向独立版本键写入纯枚举，绝不含路径、书名或书稿内容", () => {
    const { storage, store } = createMemoryStorage();

    expect(saveOnboardingStatus("completed", storage)).toEqual({ saved: true, notice: "" });
    expect(Array.from(store.keys())).toEqual(["zhibi.onboarding.v1"]);
    expect(store.get(ONBOARDING_STORAGE_KEY)).toBe("completed");
    expect(loadOnboardingStatus(storage)).toEqual({ status: "completed", notice: "" });

    expect(saveOnboardingStatus("skipped", storage)).toEqual({ saved: true, notice: "" });
    expect(Array.from(store.keys())).toEqual(["zhibi.onboarding.v1"]);
    expect(store.get(ONBOARDING_STORAGE_KEY)).toBe("skipped");
    expect(loadOnboardingStatus(storage)).toEqual({ status: "skipped", notice: "" });

    // 存储值严格仅限两个纯状态枚举，不可能夹带任何本地路径、书名、正文或序列化对象
    for (const [key, value] of store.entries()) {
      expect(key).toBe("zhibi.onboarding.v1");
      expect(["completed", "skipped"]).toContain(value);
      expect(value).not.toMatch(/[\\/{}:"]/u);
    }

    // 外部越界传入非法枚举值时明确拒绝且不污染存储
    expect(() => saveOnboardingStatus("pending" as never, storage)).toThrow(TypeError);
    expect(() => saveOnboardingStatus("/Users/demo/book" as never, storage)).toThrow(TypeError);
    expect(store.get(ONBOARDING_STORAGE_KEY)).toBe("skipped");
  });

  it("损坏或伪造的存储值安全回退 pending 并给出自然中文提示", () => {
    const corruptedValues = [
      "",
      "pending",
      "true",
      "completed ",
      " skipped",
      '{"status":"completed","bookDir":"/tmp/a"}',
      "/Users/demo/secret-novel",
      "__proto__",
    ];

    for (const raw of corruptedValues) {
      const { storage } = createMemoryStorage({ [ONBOARDING_STORAGE_KEY]: raw });
      const loaded = loadOnboardingStatus(storage);
      expect(loaded.status).toBe("pending");
      expect(loaded.notice.length).toBeGreaterThan(0);
      expect(loaded.notice).toMatch(/[\u4e00-\u9fff]/u);
      expect(loaded.notice).not.toMatch(FORBIDDEN_JARGON_RE);
    }
  });

  it("localStorage 抛 DOMException 时安全降级，非 DOMException 原样上抛", () => {
    const domDeniedStorage: OnboardingStorageLike = {
      getItem: () => {
        throw new DOMException("Storage disabled in private mode", "SecurityError");
      },
      setItem: () => {
        throw new DOMException("Storage quota exceeded", "QuotaExceededError");
      },
    };

    const readFallback = loadOnboardingStatus(domDeniedStorage);
    expect(readFallback.status).toBe("pending");
    expect(readFallback.notice).toMatch(/[\u4e00-\u9fff]/u);

    const writeFallback = saveOnboardingStatus("completed", domDeniedStorage);
    expect(writeFallback.saved).toBe(false);
    expect(writeFallback.notice).toMatch(/[\u4e00-\u9fff]/u);

    const nullSave = saveOnboardingStatus("skipped", null);
    expect(nullSave.saved).toBe(false);
    expect(nullSave.notice).toMatch(/[\u4e00-\u9fff]/u);

    const unexpectedError = new Error("storage bridge exploded");
    const brokenStorage: OnboardingStorageLike = {
      getItem: () => {
        throw unexpectedError;
      },
      setItem: () => {
        throw unexpectedError;
      },
    };

    expect(() => loadOnboardingStatus(brokenStorage)).toThrow(unexpectedError);
    expect(() => saveOnboardingStatus("completed", brokenStorage)).toThrow(unexpectedError);

    // 默认读取全局 localStorage 路径：当 getter 本身抛 DOMException（如受限沙盒/隐私窗口）时同样安全降级
    const originalDescriptor = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
    try {
      Object.defineProperty(globalThis, "localStorage", {
        configurable: true,
        get() {
          throw new DOMException("Access to localStorage is denied", "SecurityError");
        },
      });
      const globalRead = loadOnboardingStatus();
      expect(globalRead.status).toBe("pending");
      expect(globalRead.notice).toMatch(/[\u4e00-\u9fff]/u);
      const globalWrite = saveOnboardingStatus("skipped");
      expect(globalWrite.saved).toBe(false);
      expect(globalWrite.notice).toMatch(/[\u4e00-\u9fff]/u);
    } finally {
      if (originalDescriptor) {
        Object.defineProperty(globalThis, "localStorage", originalDescriptor);
      } else {
        Reflect.deleteProperty(globalThis, "localStorage");
      }
    }
  });
});

describe("书架三路径分流、高亮与不自动建书（shelfPathGuidance / ShelfOnboarding / BookShelf）", () => {
  it("shelfPathGuidance 精确分流高亮并给出一句简洁自然提示，明确确认新建才进入且无工程术语", () => {
    expect(
      shelfPathGuidance(null, { hasRecentBooks: false, hasDir: false, hasConfiguredProfile: false }),
    ).toEqual({ highlight: "none", hint: null });

    const draftNoDir = shelfPathGuidance("draft", {
      hasRecentBooks: false,
      hasDir: false,
      hasConfiguredProfile: false,
    });
    const draftWithDir = shelfPathGuidance("draft", {
      hasRecentBooks: true,
      hasDir: true,
      hasConfiguredProfile: true,
    });
    expect(draftNoDir.highlight).toBe("create");
    expect(draftWithDir.highlight).toBe("create");
    expect(draftNoDir.hint).toContain("空文件夹");
    expect(draftNoDir.hint).toContain("新建一本书");
    expect(draftNoDir.hint).toContain("确认后才会进入");
    expect(draftWithDir.hint).toContain("新建一本书");
    expect(draftWithDir.hint).toContain("确认后");
    expect(draftNoDir.hint).not.toBe(draftWithDir.hint);

    const discussNoDir = shelfPathGuidance("discuss", {
      hasRecentBooks: false,
      hasDir: false,
      hasConfiguredProfile: false,
    });
    const discussWithDir = shelfPathGuidance("discuss", {
      hasRecentBooks: true,
      hasDir: true,
      hasConfiguredProfile: true,
    });
    expect(discussNoDir.highlight).toBe("create");
    expect(discussWithDir.highlight).toBe("create");
    expect(discussNoDir.hint).toContain("新建一本书");
    expect(discussNoDir.hint).toContain("先聊想法");
    expect(discussWithDir.hint).toContain("确认后");
    expect(discussNoDir.hint).not.toBe(discussWithDir.hint);

    const openWithRecentNoDir = shelfPathGuidance("open", {
      hasRecentBooks: true,
      hasDir: false,
      hasConfiguredProfile: false,
    });
    const openWithRecentAndDir = shelfPathGuidance("open", {
      hasRecentBooks: true,
      hasDir: true,
      hasConfiguredProfile: true,
    });
    const openEmptyNoDir = shelfPathGuidance("open", {
      hasRecentBooks: false,
      hasDir: false,
      hasConfiguredProfile: false,
    });
    const openEmptyWithDir = shelfPathGuidance("open", {
      hasRecentBooks: false,
      hasDir: true,
      hasConfiguredProfile: true,
    });
    expect(openWithRecentNoDir.highlight).toBe("open");
    expect(openWithRecentAndDir.highlight).toBe("open");
    expect(openEmptyNoDir.highlight).toBe("open");
    expect(openEmptyWithDir.highlight).toBe("open");
    expect(openWithRecentNoDir.hint).toContain("最近作品");
    expect(openWithRecentAndDir.hint).toContain("打开已有书");
    expect(openEmptyNoDir.hint).toContain("已有书文件夹");
    expect(openEmptyWithDir.hint).toContain("打开已有书");

    // 全部提示均为简短一句、不含重复「无模型」「选目录」说明，也不含禁词
    const allHints = [
      draftNoDir.hint,
      draftWithDir.hint,
      discussNoDir.hint,
      discussWithDir.hint,
      openWithRecentNoDir.hint,
      openWithRecentAndDir.hint,
      openEmptyNoDir.hint,
      openEmptyWithDir.hint,
    ];
    for (const hint of allHints) {
      expect(hint).not.toBeNull();
      expect(hint!).not.toContain("\n");
      expect(hint!.length).toBeLessThanOrEqual(48);
      expect(hint!).not.toContain("无模型");
      expect(hint!).not.toContain("选目录");
      expect(hint!).not.toMatch(FORBIDDEN_JARGON_RE);
    }
  });

  it("空架（0 本）与九本试用架（9 本）在 home=true 且未完成时均渲染完整三路径引导并保留全部原控件", () => {
    const emptyHtml = renderBookShelf({
      home: true,
      books: [],
      onboarding: makeShelfOnboarding({ selectedPath: null, hasConfiguredProfile: false }),
    });
    const nineBooks = makeRecentBooks(9);
    const trialHtml = renderBookShelf({
      home: true,
      books: nineBooks,
      onboarding: makeShelfOnboarding({ selectedPath: null, hasConfiguredProfile: false }),
    });

    for (const html of [emptyHtml, trialHtml]) {
      expect(html).toContain('data-testid="shelf-onboarding"');
      expect(html).toContain('data-selected-path="none"');
      expect(html).toContain('data-testid="onboarding-path-draft"');
      expect(html).toContain('data-testid="onboarding-path-discuss"');
      expect(html).toContain('data-testid="onboarding-path-open"');
      expect(html).toContain('data-testid="onboarding-skip"');
      expect(html).toContain('data-testid="onboarding-open-panel"');
      // 未选路径时不展示下一步提示，不亮卡片高亮
      expect(html).not.toContain('data-testid="onboarding-next-hint"');
      expect(html).not.toContain('data-onboarding-highlight="true"');
      // 原有表单入口完整保留
      expect(html).toContain('data-testid="book-dir-input"');
      expect(html).toContain('data-testid="pick-dir-btn"');
      expect(html).toContain('data-testid="open-existing-btn"');
      expect(html).toContain('data-testid="new-book-title-input"');
      expect(html).toContain('data-testid="create-new-btn"');
      expect(html).not.toMatch(FORBIDDEN_JARGON_RE);
    }

    // 九本试用架完整保留 recent-books-list 与全部 9 项 recent-book-item（首本 featured）
    expect(trialHtml).toContain('data-testid="recent-books-list"');
    const recentItems = trialHtml.match(/data-testid="recent-book-item"/gu) ?? [];
    expect(recentItems).toHaveLength(9);
    expect(trialHtml).toContain(`data-book-dir="${nineBooks[0]!.bookDir}" data-featured="true"`);
    expect(trialHtml).toContain(nineBooks[8]!.title);
    expect(emptyHtml).not.toContain('data-testid="recent-books-list"');
  });

  it("抽屉切书态（home=false）不渲染 shelf-onboarding 且不高亮任何卡片", () => {
    const drawerHtml = renderBookShelf({
      home: false,
      books: makeRecentBooks(9),
      directory: "/tmp/zhibi-trial/book-1",
      onboarding: makeShelfOnboarding({
        visible: true,
        selectedPath: "draft",
        hasConfiguredProfile: false,
      }),
    });

    expect(drawerHtml).not.toContain('data-testid="shelf-onboarding"');
    expect(drawerHtml).not.toContain('data-testid="onboarding-path-draft"');
    expect(drawerHtml).not.toContain('data-onboarding-highlight="true"');
    expect(drawerHtml).toContain('data-testid="recent-books-list"');
    expect(drawerHtml).toContain('data-testid="book-dir-input"');
    expect(drawerHtml).toContain('data-testid="create-new-btn"');
  });

  it("选择 draft / discuss 高亮新建卡，选择 open 高亮已有书区与打开卡，保留已选路径与书名并按档案状态切换提示", () => {
    const nineBooks = makeRecentBooks(9);

    for (const path of ["draft", "discuss"] as const) {
      const html = renderBookShelf({
        home: true,
        books: nineBooks,
        directory: "/tmp/new-novel",
        title: "冬河旧事",
        onboarding: makeShelfOnboarding({
          visible: true,
          selectedPath: path,
          hasConfiguredProfile: false,
        }),
      });

      expect(html).toContain(`data-selected-path="${path}"`);
      expect(html).toContain(`data-testid="onboarding-path-${path}" aria-pressed="true"`);
      expect(html).toContain('data-testid="onboarding-next-hint"');
      // 高亮新建卡，不高亮已有书区与打开卡
      const createCard = extractSection(html, 'class="shelf-mode-card shelf-mode-create"');
      const openCard = extractSection(html, 'class="shelf-mode-card shelf-mode-open"');
      const recentSection = extractSection(html, 'class="shelf-recent"');
      expect(createCard).toContain('data-onboarding-highlight="true"');
      expect(openCard).not.toContain('data-onboarding-highlight="true"');
      expect(recentSection).not.toContain('data-onboarding-highlight="true"');
      // 创建路径下仅高亮新建按钮，打开已有书不再呈金色；书名留空时新建同样醒目
      expect(openCard).not.toContain("shelf-action-ready");
      expect(createCard).toContain('class="btn btn-primary" data-testid="create-new-btn"');
      // 保留已填路径、书名与新建目标提示
      expect(html).toContain('value="/tmp/new-novel"');
      expect(html).toContain('value="冬河旧事"');
      expect(html).toContain('data-testid="new-book-target-hint"');
      expect(html).toContain("《冬河旧事》");
      // 只在没有可用档案时说明一次，自己动笔无需先设置模型。
      expect(html).toContain('data-testid="onboarding-open-profile"');
      expect(html).toContain("自己写不用配模型");
      expect(html.match(/不用配模型/gu)).toHaveLength(1);

      const blankTitleHtml = renderBookShelf({
        home: true,
        books: nineBooks,
        directory: "/tmp/new-novel-blank",
        title: "",
        onboarding: makeShelfOnboarding({
          visible: true,
          selectedPath: path,
          hasConfiguredProfile: true,
        }),
      });
      const blankCreateCard = extractSection(blankTitleHtml, 'class="shelf-mode-card shelf-mode-create"');
      const blankOpenCard = extractSection(blankTitleHtml, 'class="shelf-mode-card shelf-mode-open"');
      expect(blankCreateCard).toContain('class="btn btn-primary" data-testid="create-new-btn"');
      expect(blankOpenCard).not.toContain("shelf-action-ready");
    }

    // 选 open 且有可用模型档案：高亮已有书区与打开卡，隐藏多余配档案提示
    const openConfiguredHtml = renderBookShelf({
      home: true,
      books: nineBooks,
      directory: "/tmp/existing-novel",
      title: "保留书名草稿",
      onboarding: makeShelfOnboarding({
        visible: true,
        selectedPath: "open",
        hasConfiguredProfile: true,
      }),
    });
    expect(openConfiguredHtml).toContain('data-selected-path="open"');
    expect(openConfiguredHtml).toContain('data-testid="onboarding-path-open" aria-pressed="true"');
    const createCardOpen = extractSection(openConfiguredHtml, 'class="shelf-mode-card shelf-mode-create"');
    const openCardOpen = extractSection(openConfiguredHtml, 'class="shelf-mode-card shelf-mode-open"');
    const recentSectionOpen = extractSection(openConfiguredHtml, 'class="shelf-recent"');
    expect(openCardOpen).toContain('data-onboarding-highlight="true"');
    expect(openCardOpen).toContain('class="btn btn-primary" data-testid="open-existing-btn"');
    expect(createCardOpen).toContain('class="btn" data-testid="create-new-btn"');
    expect(recentSectionOpen).toContain('data-onboarding-highlight="true"');
    expect(createCardOpen).not.toContain('data-onboarding-highlight="true"');
    expect(openConfiguredHtml).toContain('value="/tmp/existing-novel"');
    expect(openConfiguredHtml).toContain('value="保留书名草稿"');
    expect(openConfiguredHtml).not.toContain('data-testid="onboarding-open-profile"');
    expect(openConfiguredHtml).not.toContain("无模型");
    expect(openConfiguredHtml).not.toContain("不用配模型");

    // 空架（0 本）选 open 时同样高亮打开已有书卡、不高亮新建卡，且不渲染最近书列表
    const emptyOpenHtml = renderBookShelf({
      home: true,
      books: [],
      onboarding: makeShelfOnboarding({
        visible: true,
        selectedPath: "open",
        hasConfiguredProfile: true,
      }),
    });
    expect(emptyOpenHtml).not.toContain('class="shelf-recent"');
    expect(emptyOpenHtml).toContain('class="btn btn-primary" data-testid="open-existing-btn"');
    expect(emptyOpenHtml).toContain('class="btn" data-testid="create-new-btn"');
    expect(extractSection(emptyOpenHtml, 'class="shelf-mode-card shelf-mode-open"')).toContain(
      'data-onboarding-highlight="true"',
    );
    expect(extractSection(emptyOpenHtml, 'class="shelf-mode-card shelf-mode-create"')).not.toContain(
      'data-onboarding-highlight="true"',
    );

    // 单独验证 ShelfOnboarding 的 busy 禁用配置按钮与 notice 渲染
    const busyOnboardingHtml = renderToStaticMarkup(
      createElement(ShelfOnboarding, {
        selectedPath: "draft",
        hasRecentBooks: false,
        hasDir: false,
        hasConfiguredProfile: false,
        busy: true,
        notice: "无法保存引导状态，本次设置仅对当前窗口生效。",
        onSelectPath: () => {},
        onOpenPanel: () => {},
        onOpenProfile: () => {},
        onSkip: () => {},
      }),
    );
    expect(busyOnboardingHtml).toContain('data-testid="onboarding-open-profile" disabled=""');
    expect(busyOnboardingHtml).toContain("无法保存引导状态，本次设置仅对当前窗口生效。");
    expect(busyOnboardingHtml).not.toMatch(FORBIDDEN_JARGON_RE);
  });

  it("跳过引导后 shelf-onboarding 消失、标题与副标题恢复正常，不挡原表单与首本书", () => {
    const emptySkipped = renderBookShelf({
      home: true,
      books: [],
      onboarding: makeShelfOnboarding({ visible: false, selectedPath: "draft" }),
    });
    expect(emptySkipped).not.toContain('data-testid="shelf-onboarding"');
    expect(emptySkipped).not.toContain('data-onboarding-highlight="true"');
    expect(emptySkipped).toContain("<h1>写下第一章</h1>");
    expect(emptySkipped).toContain("<p>先选一个文件夹，再决定打开已有书或新建一本书。</p>");
    expect(emptySkipped).toContain('data-testid="book-dir-input"');
    expect(emptySkipped).toContain('data-testid="create-new-btn"');

    const nineBooks = makeRecentBooks(9);
    const trialSkipped = renderBookShelf({
      home: true,
      books: nineBooks,
      onboarding: makeShelfOnboarding({ visible: false, selectedPath: "open" }),
    });
    expect(trialSkipped).not.toContain('data-testid="shelf-onboarding"');
    expect(trialSkipped).not.toContain('data-onboarding-highlight="true"');
    expect(trialSkipped).toContain("<h1>我的书架</h1>");
    expect(trialSkipped).toContain("<p>打开一本书，接着上次的故事写。</p>");
    expect(trialSkipped).toContain('data-testid="recent-books-list"');
    expect(trialSkipped).toContain(`data-book-dir="${nineBooks[0]!.bookDir}" data-featured="true"`);
    expect(trialSkipped).toContain('data-testid="open-existing-btn"');
    expect(trialSkipped).toContain('data-testid="create-new-btn"');

    // 未传 onboarding（向后兼容既有调用方）时同样不渲染引导且保持原书架
    const omittedOnboarding = renderBookShelf({ home: true, books: nineBooks });
    expect(omittedOnboarding).not.toContain('data-testid="shelf-onboarding"');
    expect(omittedOnboarding).toContain("<h1>我的书架</h1>");
    expect(omittedOnboarding).toContain('data-testid="recent-books-list"');
  });
});

describe("新书交接严控边界（resolveNewBookHandoff / consumeNewBookHandoff）", () => {
  it("仅在新建成功且选中 draft / discuss 且目录非空时生成交接，其余场景一律返回 null", () => {
    expect(
      resolveNewBookHandoff({
        mode: "new",
        ok: true,
        bookDir: "/tmp/books/new-draft",
        selectedPath: "draft",
      }),
    ).toEqual({ bookDir: "/tmp/books/new-draft", intent: "draft" });

    expect(
      resolveNewBookHandoff({
        mode: "new",
        ok: true,
        bookDir: "/tmp/books/new-discuss",
        selectedPath: "discuss",
      }),
    ).toEqual({ bookDir: "/tmp/books/new-discuss", intent: "discuss" });

    // 打开已有书 / 点击最近书（mode: "existing"）绝不生成新书交接
    for (const path of ["draft", "discuss", "open", null] as const satisfies readonly (OnboardingPath | null)[]) {
      expect(
        resolveNewBookHandoff({
          mode: "existing",
          ok: true,
          bookDir: "/tmp/books/existing",
          selectedPath: path,
        }),
      ).toBeNull();
    }

    // 选中 open 或未选路径、新建被拒或取消、空目录均返回 null
    expect(
      resolveNewBookHandoff({ mode: "new", ok: true, bookDir: "/tmp/books/a", selectedPath: "open" }),
    ).toBeNull();
    expect(
      resolveNewBookHandoff({ mode: "new", ok: true, bookDir: "/tmp/books/a", selectedPath: null }),
    ).toBeNull();
    expect(
      resolveNewBookHandoff({ mode: "new", ok: false, bookDir: "/tmp/books/a", selectedPath: "draft" }),
    ).toBeNull();
    expect(
      resolveNewBookHandoff({ mode: "new", ok: false, bookDir: "/tmp/books/a", selectedPath: "discuss" }),
    ).toBeNull();
    expect(
      resolveNewBookHandoff({ mode: "new", ok: true, bookDir: "", selectedPath: "draft" }),
    ).toBeNull();
    expect(
      resolveNewBookHandoff({ mode: "new", ok: true, bookDir: "   ", selectedPath: "discuss" }),
    ).toBeNull();
  });

  it("挂载同书同 mountId 且空书（chapterCount=0）时仅消费一次并清空，重连绝不重复触发", () => {
    for (const intent of ["draft", "discuss"] as const) {
      const pending: PendingNewBookHandoff = { bookDir: "/tmp/books/fresh", intent };

      const first = consumeNewBookHandoff({
        pending,
        sessionKind: "mounted",
        sessionBookDir: "/tmp/books/fresh",
        sessionMountId: "mount-1",
        listingMountId: "mount-1",
        chapterCount: 0,
      });
      expect(first).toEqual({ entry: intent, nextPending: null });

      // 消费后再次挂载或重连同一本书不会重复触发
      const replay = consumeNewBookHandoff({
        pending: first.nextPending,
        sessionKind: "mounted",
        sessionBookDir: "/tmp/books/fresh",
        sessionMountId: "mount-2",
        listingMountId: "mount-2",
        chapterCount: 0,
      });
      expect(replay).toEqual({ entry: null, nextPending: null });
    }
  });

  it("挂载他书目录、非空书、切回 idle、进入 diagnostic 或他书 reconnecting 均立即清零不继承", () => {
    // pending 为 null 时任意会话状态均保持空返回
    for (const sessionKind of ["idle", "mounted", "reconnecting", "diagnostic"] as const) {
      expect(
        consumeNewBookHandoff({
          pending: null,
          sessionKind,
          sessionBookDir: "/tmp/books/fresh",
          sessionMountId: "mount-1",
          listingMountId: "mount-1",
          chapterCount: 0,
        }),
      ).toEqual({ entry: null, nextPending: null });
    }

    const pending: PendingNewBookHandoff = { bookDir: "/tmp/books/fresh", intent: "draft" };

    // 打开了另一本书
    expect(
      consumeNewBookHandoff({
        pending,
        sessionKind: "mounted",
        sessionBookDir: "/tmp/books/other",
        sessionMountId: "mount-2",
        listingMountId: "mount-2",
        chapterCount: 0,
      }),
    ).toEqual({ entry: null, nextPending: null });

    // 同目录但已有章节（非空书）
    expect(
      consumeNewBookHandoff({
        pending,
        sessionKind: "mounted",
        sessionBookDir: "/tmp/books/fresh",
        sessionMountId: "mount-1",
        listingMountId: "mount-1",
        chapterCount: 2,
      }),
    ).toEqual({ entry: null, nextPending: null });

    // 回到书架 idle
    expect(
      consumeNewBookHandoff({
        pending,
        sessionKind: "idle",
      }),
    ).toEqual({ entry: null, nextPending: null });

    // 进入只读诊断态 diagnostic
    expect(
      consumeNewBookHandoff({
        pending,
        sessionKind: "diagnostic",
        sessionBookDir: "/tmp/books/fresh",
      }),
    ).toEqual({ entry: null, nextPending: null });

    // 切往其他书的 reconnecting 也立即清零
    expect(
      consumeNewBookHandoff({
        pending,
        sessionKind: "reconnecting",
        sessionBookDir: "/tmp/books/other",
      }),
    ).toEqual({ entry: null, nextPending: null });
  });

  it("清单尚未对齐本次 mountId 或同书短暂 reconnecting 时暂不提前误清也不提前触发", () => {
    const pending = resolveNewBookHandoff({
      mode: "new",
      ok: true,
      bookDir: "/tmp/books/fresh",
      selectedPath: "discuss",
    });
    expect(pending).not.toBeNull();

    // 1) 同书短暂 reconnecting：保留 pending、不提前触发
    const stepReconnect = consumeNewBookHandoff({
      pending,
      sessionKind: "reconnecting",
      sessionBookDir: "/tmp/books/fresh",
    });
    expect(stepReconnect).toEqual({ entry: null, nextPending: pending });

    // 2) 已 mounted 但 listing 仍停在旧 mountId：保留 pending、不提前触发
    const stepStaleListing = consumeNewBookHandoff({
      pending: stepReconnect.nextPending,
      sessionKind: "mounted",
      sessionBookDir: "/tmp/books/fresh",
      sessionMountId: "mount-new",
      listingMountId: "mount-old",
      chapterCount: 0,
    });
    expect(stepStaleListing).toEqual({ entry: null, nextPending: pending });

    // 3) mountId 对齐但 chapterCount 尚未返回：保留 pending
    const stepNoCount = consumeNewBookHandoff({
      pending: stepStaleListing.nextPending,
      sessionKind: "mounted",
      sessionBookDir: "/tmp/books/fresh",
      sessionMountId: "mount-new",
      listingMountId: "mount-new",
      chapterCount: undefined,
    });
    expect(stepNoCount).toEqual({ entry: null, nextPending: pending });

    // 4) sessionMountId 为空字符串：保留 pending、不误触发
    const stepEmptyMountId = consumeNewBookHandoff({
      pending: stepNoCount.nextPending,
      sessionKind: "mounted",
      sessionBookDir: "/tmp/books/fresh",
      sessionMountId: "",
      listingMountId: "",
      chapterCount: 0,
    });
    expect(stepEmptyMountId).toEqual({ entry: null, nextPending: pending });

    // 5) 最终 mountId 与空书清单对齐：准确消费一次并清零
    const stepAligned = consumeNewBookHandoff({
      pending: stepEmptyMountId.nextPending,
      sessionKind: "mounted",
      sessionBookDir: "/tmp/books/fresh",
      sessionMountId: "mount-new",
      listingMountId: "mount-new",
      chapterCount: 0,
    });
    expect(stepAligned).toEqual({ entry: "discuss", nextPending: null });
  });
});

describe("起步示例安全边界（starterExampleText / applyStarterExample / isStarterExampleText）", () => {
  it("draft 与 discuss 示例文案自然中文且非空、互不重复、不锁特定题材或样书", () => {
    const draftExample = starterExampleText("draft");
    const discussExample = starterExampleText("discuss");

    expect(draftExample.trim().length).toBeGreaterThan(20);
    expect(discussExample.trim().length).toBeGreaterThan(20);
    expect(draftExample).not.toBe(discussExample);
    expect(draftExample).toMatch(/[\u4e00-\u9fff]/u);
    expect(discussExample).toMatch(/[\u4e00-\u9fff]/u);

    // 不绑定科幻、栖港或项目测试样书词句，也不含工程术语
    const lockedGenreOrFixtureRe = /栖港|光年|停战令|殖民地|陆沉|老崔|鱼符|修表摊/u;
    expect(draftExample).not.toMatch(lockedGenreOrFixtureRe);
    expect(discussExample).not.toMatch(lockedGenreOrFixtureRe);
    expect(draftExample).not.toMatch(FORBIDDEN_JARGON_RE);
    expect(discussExample).not.toMatch(FORBIDDEN_JARGON_RE);
  });

  it("applyStarterExample 仅在空串或纯空白时返回示例，已有任意作者文字时返回 null 绝不覆盖", () => {
    for (const blank of ["", "   ", "\n\t  \u3000 "]) {
      expect(applyStarterExample(blank, "draft")).toBe(starterExampleText("draft"));
      expect(applyStarterExample(blank, "discuss")).toBe(starterExampleText("discuss"));
    }

    const nonEmptyInputs = [
      "雪",
      "  写一场雨夜重逢  ",
      starterExampleText("draft"),
      `${starterExampleText("discuss")}再加一条暗线`,
    ];
    for (const text of nonEmptyInputs) {
      expect(applyStarterExample(text, "draft")).toBeNull();
      expect(applyStarterExample(text, "discuss")).toBeNull();
    }
  });

  it("isStarterExampleText 仅在完全等于原示例时为 true，手改任意一字即返回 false", () => {
    const draftExample = starterExampleText("draft");
    const discussExample = starterExampleText("discuss");

    expect(isStarterExampleText(draftExample)).toBe(true);
    expect(isStarterExampleText(discussExample)).toBe(true);

    // 增、删、改任一字符或包裹空白均立即识别为作者已改写
    expect(isStarterExampleText(`${draftExample}。`)).toBe(false);
    expect(isStarterExampleText(` ${draftExample}`)).toBe(false);
    expect(isStarterExampleText(draftExample.slice(0, -1))).toBe(false);
    expect(isStarterExampleText(draftExample.replace("林青", "沈青"))).toBe(false);
    expect(isStarterExampleText(discussExample.slice(1))).toBe(false);
    expect(isStarterExampleText(`${discussExample} `)).toBe(false);
    expect(isStarterExampleText("")).toBe(false);
    expect(isStarterExampleText("我自己写的开头")).toBe(false);
  });
});

describe("随时重看面板、键盘控制与进书轻提示契约（OnboardingPanel / BookOnboardingCue）", () => {
  it("ONBOARDING_STEPS 符合三步自然作者文案契约：指定标题、自然提问、每步严格 2 条短建议、零工程术语", () => {
    expect(ONBOARDING_STEPS).toHaveLength(3);
    expect(ONBOARDING_STEPS.map((step) => [step.index, step.id, step.title])).toEqual([
      [0, "start", "先写下第一段"],
      [1, "create", "让 AI 陪你改一段"],
      [2, "adopt", "满意了，再放进正文"],
    ]);

    for (const step of ONBOARDING_STEPS) {
      expect(step.summary).toContain("？");
      expect(step.bullets).toHaveLength(2);
      const combined = `${step.label}\n${step.title}\n${step.summary}\n${step.bullets.join("\n")}`;
      expect(combined).not.toMatch(FORBIDDEN_JARGON_RE);
    }

    // 覆盖三步核心任务：自己写与配模型、先聊/试写/伴写、采纳与写下一章
    const step0Text = `${ONBOARDING_STEPS[0]!.summary}${ONBOARDING_STEPS[0]!.bullets.join("")}`;
    expect(step0Text).toContain("自己写");
    expect(step0Text).toContain("模型档案");
    expect(step0Text).toContain("不配模型");

    const step1Text = `${ONBOARDING_STEPS[1]!.summary}${ONBOARDING_STEPS[1]!.bullets.join("")}`;
    expect(step1Text).toContain("先聊想法");
    expect(step1Text).toContain("试写");
    expect(step1Text).toContain("写成整章");
    expect(step1Text).toContain("伴写");

    const step2Text = `${ONBOARDING_STEPS[2]!.summary}${ONBOARDING_STEPS[2]!.bullets.join("")}`;
    expect(step2Text).toContain("书外");
    expect(step2Text).toContain("采用为新章");
    expect(step2Text).toContain("仅替换选区");
    expect(step2Text).toContain("正式稿");
    expect(step2Text).toContain("写下一章");
  });

  it("clampOnboardingStep 安全收敛越界、NaN、Infinity 与小数输入", () => {
    expect(clampOnboardingStep(0)).toBe(0);
    expect(clampOnboardingStep(1)).toBe(1);
    expect(clampOnboardingStep(2)).toBe(2);
    expect(clampOnboardingStep(-1)).toBe(0);
    expect(clampOnboardingStep(-99)).toBe(0);
    expect(clampOnboardingStep(Number.NEGATIVE_INFINITY)).toBe(0);
    expect(clampOnboardingStep(Number.NaN)).toBe(0);
    expect(clampOnboardingStep(0.9)).toBe(0);
    expect(clampOnboardingStep(1.8)).toBe(1);
    expect(clampOnboardingStep(3)).toBe(2);
    expect(clampOnboardingStep(99)).toBe(2);
    expect(clampOnboardingStep(Number.POSITIVE_INFINITY)).toBe(2);
  });

  it("resolveOnboardingPanelKeyAction 支持 Esc 与方向键翻页，并严格遵守组字与修饰键保护", () => {
    expect(resolveOnboardingPanelKeyAction({ key: "Escape", isComposing: false }, 0)).toEqual({
      kind: "close",
    });
    expect(resolveOnboardingPanelKeyAction({ key: "Escape", isComposing: true }, 0)).toBeNull();

    expect(resolveOnboardingPanelKeyAction({ key: "ArrowRight", isComposing: false }, 0)).toEqual({
      kind: "step",
      step: 1,
    });
    expect(resolveOnboardingPanelKeyAction({ key: "ArrowRight", isComposing: false }, 1)).toEqual({
      kind: "step",
      step: 2,
    });
    expect(resolveOnboardingPanelKeyAction({ key: "ArrowRight", isComposing: false }, 2)).toBeNull();

    expect(resolveOnboardingPanelKeyAction({ key: "ArrowLeft", isComposing: false }, 2)).toEqual({
      kind: "step",
      step: 1,
    });
    expect(resolveOnboardingPanelKeyAction({ key: "ArrowLeft", isComposing: false }, 1)).toEqual({
      kind: "step",
      step: 0,
    });
    expect(resolveOnboardingPanelKeyAction({ key: "ArrowLeft", isComposing: false }, 0)).toBeNull();

    // 组字输入与组合快捷键一律不劫持
    expect(resolveOnboardingPanelKeyAction({ key: "ArrowRight", isComposing: true }, 0)).toBeNull();
    expect(resolveOnboardingPanelKeyAction({ key: "ArrowLeft", isComposing: true }, 2)).toBeNull();
    expect(
      resolveOnboardingPanelKeyAction({ key: "ArrowRight", isComposing: false, metaKey: true }, 0),
    ).toBeNull();
    expect(
      resolveOnboardingPanelKeyAction({ key: "ArrowLeft", isComposing: false, ctrlKey: true }, 1),
    ).toBeNull();
    expect(
      resolveOnboardingPanelKeyAction({ key: "Escape", isComposing: false, altKey: true }, 1),
    ).toBeNull();
    expect(resolveOnboardingPanelKeyAction({ key: "Enter", isComposing: false }, 1)).toBeNull();
  });

  it("OnboardingPanel 关闭态返回 null，打开态渲染非模态三步翻阅、切换点与操作按钮契约", () => {
    const baseProps = {
      onStepChange: () => {},
      onClose: () => {},
      onFinish: () => {},
      onSkip: () => {},
    };

    const closedHtml = renderToStaticMarkup(
      createElement(OnboardingPanel, { ...baseProps, open: false, step: 0 }),
    );
    expect(closedHtml).toBe("");

    // Step 0（同时验证负越界输入被安全收敛至 0）
    const step0Html = renderToStaticMarkup(
      createElement(OnboardingPanel, {
        ...baseProps,
        open: true,
        step: -3,
        action: { label: "配置模型档案", onClick: () => {} },
        notice: "引导记录无效，已恢复默认引导。",
      }),
    );
    expect(step0Html).toContain('role="region"');
    expect(step0Html).toContain('aria-label="新手引导"');
    expect(step0Html).toContain('data-testid="onboarding-panel"');
    expect(step0Html).toContain('data-step="0"');
    expect(step0Html).not.toContain("<dialog");
    expect(step0Html).toContain('data-testid="onboarding-step-0" aria-current="step"');
    expect(step0Html).toContain('data-testid="onboarding-step-1"');
    expect(step0Html).not.toContain('data-testid="onboarding-step-1" aria-current="step"');
    expect(step0Html).toContain('data-testid="onboarding-step-2"');
    expect(step0Html).toContain('data-testid="onboarding-prev" disabled=""');
    expect(step0Html).toContain('data-testid="onboarding-next"');
    expect(step0Html).not.toContain('data-testid="onboarding-finish"');
    expect(step0Html).toContain('data-testid="onboarding-panel-skip"');
    expect(step0Html).toContain('data-testid="onboarding-close"');
    expect(step0Html).toContain('data-testid="onboarding-panel-action"');
    expect(step0Html).toContain("配置模型档案");
    expect(step0Html).toContain("先写下第一段");
    expect(step0Html).toContain("引导记录无效，已恢复默认引导。");
    expect(step0Html).not.toMatch(FORBIDDEN_JARGON_RE);

    // 首页已隐藏引导时支持以 onboarding-replay 取代默认 panel-action
    const replayHtml = renderToStaticMarkup(
      createElement(OnboardingPanel, {
        ...baseProps,
        open: true,
        step: 0,
        action: { label: "重新选择起步方式", testId: "onboarding-replay", onClick: () => {} },
      }),
    );
    expect(replayHtml).toContain('data-testid="onboarding-replay"');
    expect(replayHtml).toContain("重新选择起步方式");
    expect(replayHtml).not.toContain('data-testid="onboarding-panel-action"');

    // Step 1：上下步皆可用，无 action 时不渲染快捷按钮
    const step1Html = renderToStaticMarkup(
      createElement(OnboardingPanel, { ...baseProps, open: true, step: 1, action: null }),
    );
    expect(step1Html).toContain('data-step="1"');
    expect(step1Html).toContain('data-testid="onboarding-step-1" aria-current="step"');
    expect(step1Html).toContain('data-testid="onboarding-prev"');
    expect(step1Html).not.toContain('data-testid="onboarding-prev" disabled=""');
    expect(step1Html).toContain('data-testid="onboarding-next"');
    expect(step1Html).not.toContain('data-testid="onboarding-finish"');
    expect(step1Html).not.toContain('data-testid="onboarding-panel-action"');
    expect(step1Html).toContain("让 AI 陪你改一段");
    expect(step1Html).not.toMatch(FORBIDDEN_JARGON_RE);

    // Step 2（同时验证超上限输入被安全收敛至 2）：展示完成按钮、隐藏下一步按钮
    const step2Html = renderToStaticMarkup(
      createElement(OnboardingPanel, {
        ...baseProps,
        open: true,
        step: 99,
        action: { label: "回到写作", onClick: () => {}, disabled: true },
      }),
    );
    expect(step2Html).toContain('data-step="2"');
    expect(step2Html).toContain('data-testid="onboarding-step-2" aria-current="step"');
    expect(step2Html).not.toContain('data-testid="onboarding-prev" disabled=""');
    expect(step2Html).not.toContain('data-testid="onboarding-next"');
    expect(step2Html).toContain('data-testid="onboarding-finish"');
    expect(step2Html).toContain("完成引导");
    expect(step2Html).toContain('data-testid="onboarding-panel-action" disabled=""');
    expect(step2Html).toContain("满意了，再放进正文");
    expect(step2Html).not.toMatch(FORBIDDEN_JARGON_RE);
  });

  it("BookOnboardingCue 在空书与有章书分别渲染正确文案与操作选择器", () => {
    const emptyCueHtml = renderToStaticMarkup(
      createElement(BookOnboardingCue, {
        mode: "empty",
        onAction: () => {},
        onDismiss: () => {},
      }),
    );
    expect(emptyCueHtml).toContain('data-testid="book-onboarding-cue"');
    expect(emptyCueHtml).toContain('data-mode="empty"');
    expect(emptyCueHtml).toContain("新建第一章");
    expect(emptyCueHtml).toContain("采用");
    expect(emptyCueHtml).toContain("正式稿");
    expect(emptyCueHtml).toContain('data-testid="book-onboarding-action"');
    expect(emptyCueHtml).toContain("打开工作台");
    expect(emptyCueHtml).toContain('data-testid="book-onboarding-dismiss"');
    expect(emptyCueHtml).toContain("知道了");
    expect(emptyCueHtml).not.toMatch(FORBIDDEN_JARGON_RE);

    // 无 onAction 时隐藏快捷动作按钮，仍保留收起按钮
    const emptyNoActionHtml = renderToStaticMarkup(
      createElement(BookOnboardingCue, {
        mode: "empty",
        onDismiss: () => {},
      }),
    );
    expect(emptyNoActionHtml).not.toContain('data-testid="book-onboarding-action"');
    expect(emptyNoActionHtml).toContain('data-testid="book-onboarding-dismiss"');

    // 有章书突出圈选伴写、采纳才入正式稿、手改后写下一章
    const chaptersCueHtml = renderToStaticMarkup(
      createElement(BookOnboardingCue, {
        mode: "chapters",
        onAction: () => {},
        onDismiss: () => {},
      }),
    );
    expect(chaptersCueHtml).toContain('data-testid="book-onboarding-cue"');
    expect(chaptersCueHtml).toContain('data-mode="chapters"');
    expect(chaptersCueHtml).toContain("圈选");
    expect(chaptersCueHtml).toContain("伴写");
    expect(chaptersCueHtml).toContain("采用");
    expect(chaptersCueHtml).toContain("正式稿");
    expect(chaptersCueHtml).toContain("手改");
    expect(chaptersCueHtml).toContain("写下一章");
    expect(chaptersCueHtml).toContain('data-testid="book-onboarding-action"');
    expect(chaptersCueHtml).toContain("查看新手引导");
    expect(chaptersCueHtml).toContain('data-testid="book-onboarding-dismiss"');
    expect(chaptersCueHtml).not.toMatch(FORBIDDEN_JARGON_RE);

    // 自定义 actionLabel 生效
    const customActionHtml = renderToStaticMarkup(
      createElement(BookOnboardingCue, {
        mode: "chapters",
        actionLabel: "重看三步引导",
        onAction: () => {},
        onDismiss: () => {},
      }),
    );
    expect(customActionHtml).toContain("重看三步引导");
  });
});
