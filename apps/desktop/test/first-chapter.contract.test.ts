import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { BookShelf, type ShelfOnboardingConfig } from "../src/renderer/BookShelf.js";
import { FirstChapterStart } from "../src/renderer/FirstChapterStart.js";
import {
  FirstChapterStudio,
  resolveFirstChapterStudioStage,
  type FirstChapterStudioStateInput,
} from "../src/renderer/FirstChapterStudio.js";
import {
  advanceFirstChapterToEditor,
  consumeFirstChapterHandoff,
  isFirstChapterEditorActive,
  isFirstChapterStudioActive,
  loadOnboardingStatus,
  ONBOARDING_STORAGE_KEY,
  rebindFirstChapterOnReconnect,
  resolveFirstChapterHandoff,
  saveOnboardingStatus,
  type FirstChapterGuideState,
  type OnboardingStorageLike,
  type PendingFirstChapterHandoff,
} from "../src/renderer/onboarding-state.js";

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

describe("首章实操新建交接边界（resolveFirstChapterHandoff / consumeFirstChapterHandoff）", () => {
  it("仅在新建成功、目录非空且想法非空时保留作者原样想法，不依赖三路径状态", () => {
    const rawIdea = "  雪夜客栈停电，掌柜把半张旧当票塞进旅人衣袋。\n第一段先写风雪压门。 ";
    expect(
      resolveFirstChapterHandoff({
        mode: "new",
        ok: true,
        bookDir: "/tmp/books/snow-inn",
        idea: rawIdea,
      }),
    ).toEqual({
      bookDir: "/tmp/books/snow-inn",
      idea: rawIdea,
    });

    // 打开已有书、失败/取消、空目录、空/纯空白想法均拒绝
    expect(
      resolveFirstChapterHandoff({
        mode: "existing",
        ok: true,
        bookDir: "/tmp/books/snow-inn",
        idea: rawIdea,
      }),
    ).toBeNull();
    expect(
      resolveFirstChapterHandoff({
        mode: "new",
        ok: false,
        bookDir: "/tmp/books/snow-inn",
        idea: rawIdea,
      }),
    ).toBeNull();
    expect(
      resolveFirstChapterHandoff({
        mode: "new",
        ok: true,
        bookDir: "   ",
        idea: rawIdea,
      }),
    ).toBeNull();
    expect(
      resolveFirstChapterHandoff({
        mode: "new",
        ok: true,
        bookDir: "/tmp/books/snow-inn",
        idea: "  \n\t ",
      }),
    ).toBeNull();
    expect(
      resolveFirstChapterHandoff({
        mode: "new",
        ok: true,
        bookDir: "/tmp/books/snow-inn",
        idea: null,
      }),
    ).toBeNull();
  });

  it("仅在同书空书且 mountId 对齐时激活一次，不串书、不误触发且不提前写 completed", () => {
    const { storage, store } = createMemoryStorage();
    const pending: PendingFirstChapterHandoff = {
      bookDir: "/tmp/books/fresh-guided",
      idea: "一位修钟人在老车站捡到倒着走的怀表。",
    };

    // 同书短暂重连与未对齐 mountId 暂保，不提前触发
    expect(
      consumeFirstChapterHandoff({
        pending,
        sessionKind: "reconnecting",
        sessionBookDir: "/tmp/books/fresh-guided",
      }),
    ).toEqual({ active: null, nextPending: pending });

    expect(
      consumeFirstChapterHandoff({
        pending,
        sessionKind: "mounted",
        sessionBookDir: "/tmp/books/fresh-guided",
        sessionMountId: "mount-new",
        listingMountId: "mount-old",
        chapterCount: 0,
      }),
    ).toEqual({ active: null, nextPending: pending });

    // 同书、空书、mountId 对齐：仅消费一次并进入 studio 阶段
    const consumed = consumeFirstChapterHandoff({
      pending,
      sessionKind: "mounted",
      sessionBookDir: "/tmp/books/fresh-guided",
      sessionMountId: "mount-new",
      listingMountId: "mount-new",
      chapterCount: 0,
    });
    expect(consumed).toEqual({
      active: {
        stage: "studio",
        mountId: "mount-new",
        bookDir: "/tmp/books/fresh-guided",
        idea: "一位修钟人在老车站捡到倒着走的怀表。",
      },
      nextPending: null,
    });

    // 激活阶段绝不写入本机偏好或泄露 idea / bookDir
    expect(store.size).toBe(0);
    expect(loadOnboardingStatus(storage)).toEqual({ status: "pending", notice: "" });

    // 切他书、非空书、idle、diagnostic、他书 reconnecting 立即清零不串书
    expect(
      consumeFirstChapterHandoff({
        pending,
        sessionKind: "mounted",
        sessionBookDir: "/tmp/books/other-book",
        sessionMountId: "mount-2",
        listingMountId: "mount-2",
        chapterCount: 0,
      }),
    ).toEqual({ active: null, nextPending: null });

    expect(
      consumeFirstChapterHandoff({
        pending,
        sessionKind: "mounted",
        sessionBookDir: "/tmp/books/fresh-guided",
        sessionMountId: "mount-new",
        listingMountId: "mount-new",
        chapterCount: 1,
      }),
    ).toEqual({ active: null, nextPending: null });

    expect(
      consumeFirstChapterHandoff({
        pending,
        sessionKind: "idle",
      }),
    ).toEqual({ active: null, nextPending: null });

    expect(
      consumeFirstChapterHandoff({
        pending,
        sessionKind: "diagnostic",
        sessionBookDir: "/tmp/books/fresh-guided",
      }),
    ).toEqual({ active: null, nextPending: null });

    expect(
      consumeFirstChapterHandoff({
        pending,
        sessionKind: "reconnecting",
        sessionBookDir: "/tmp/books/other-book",
      }),
    ).toEqual({ active: null, nextPending: null });
  });
});

describe("首章实操阶段流转、重连与专注隐藏（advance / rebind / active）", () => {
  const studioState: FirstChapterGuideState = {
    stage: "studio",
    mountId: "mount-a",
    bookDir: "/tmp/books/guided-1",
    idea: "原始想法：梅雨季的旧船坞来了匿名买家。",
  };

  it("手写路径仅在同挂载建章成功时进入 editor，保留或同步更新非空想法，不串挂载", () => {
    // 跨挂载请求被拒绝，状态保持不变
    expect(
      advanceFirstChapterToEditor(studioState, {
        mountId: "mount-other",
        chapterId: "ch-1",
        source: "manual",
      }),
    ).toBe(studioState);

    // 空白 chapterId 被拒绝
    expect(
      advanceFirstChapterToEditor(studioState, {
        mountId: "mount-a",
        chapterId: "   ",
        source: "manual",
      }),
    ).toBe(studioState);

    // 同步作者在工作台改过的想法
    const withUpdated = advanceFirstChapterToEditor(studioState, {
      mountId: "mount-a",
      chapterId: "ch-1",
      source: "manual",
      updatedIdea: "改后的想法：买家带来十年前沉船的黄铜铭牌。",
    });
    expect(withUpdated).toEqual({
      stage: "editor",
      mountId: "mount-a",
      bookDir: "/tmp/books/guided-1",
      chapterId: "ch-1",
      idea: "改后的想法：买家带来十年前沉船的黄铜铭牌。",
      source: "manual",
    });

    // 若工作台输入为空白，回退保留原想法不丢字
    const fallbackIdea = advanceFirstChapterToEditor(studioState, {
      mountId: "mount-a",
      chapterId: "ch-1",
      source: "manual",
      updatedIdea: "  \n ",
    });
    expect(fallbackIdea).toEqual({
      stage: "editor",
      mountId: "mount-a",
      bookDir: "/tmp/books/guided-1",
      chapterId: "ch-1",
      idea: studioState.idea,
      source: "manual",
    });

    // 已进入 editor 后再次新建其他章节绝不改绑章 ID
    expect(
      advanceFirstChapterToEditor(withUpdated, {
        mountId: "mount-a",
        chapterId: "ch-2",
        source: "manual",
      }),
    ).toBe(withUpdated);
  });

  it("AI 采纳路径仅在同书首章 append 核对成功后进入 editor，拒绝非首章/局部采纳", () => {
    expect(
      advanceFirstChapterToEditor(studioState, {
        mountId: "mount-a",
        chapterId: "ch-1",
        source: "adopted",
        isFirstChapterAppend: false,
      }),
    ).toBe(studioState);

    expect(
      advanceFirstChapterToEditor(studioState, {
        mountId: "mount-a",
        chapterId: "ch-1",
        source: "adopted",
      }),
    ).toBe(studioState);

    const adopted = advanceFirstChapterToEditor(studioState, {
      mountId: "mount-a",
      chapterId: "ch-adopted-1",
      source: "adopted",
      isFirstChapterAppend: true,
    });
    expect(adopted).toEqual({
      stage: "editor",
      mountId: "mount-a",
      bookDir: "/tmp/books/guided-1",
      chapterId: "ch-adopted-1",
      idea: studioState.idea,
      source: "adopted",
    });
  });

  it("重连不重复填入 studio 想法，同书 editor 阶段平滑更新 mountId，切书一律清零", () => {
    // 切书无论哪一阶段均清零
    expect(
      rebindFirstChapterOnReconnect(studioState, { sameBook: false, nextMountId: "mount-b" }),
    ).toBeNull();

    // 同书重连时 studio 阶段清零，确保重挂载 StudioDesk 绝不重复灌入想法
    expect(
      rebindFirstChapterOnReconnect(studioState, { sameBook: true, nextMountId: "mount-a2" }),
    ).toBeNull();

    const editorState: FirstChapterGuideState = {
      stage: "editor",
      mountId: "mount-a",
      bookDir: "/tmp/books/guided-1",
      chapterId: "ch-1",
      idea: studioState.idea,
      source: "manual",
    };
    expect(
      rebindFirstChapterOnReconnect(editorState, { sameBook: false, nextMountId: "mount-other" }),
    ).toBeNull();
    expect(
      rebindFirstChapterOnReconnect(editorState, { sameBook: true, nextMountId: "mount-a2" }),
    ).toEqual({
      ...editorState,
      mountId: "mount-a2",
    });
  });

  it("严格绑定具体章与挂载并在专注模式下隐藏，切章、切书不乱提示", () => {
    expect(
      isFirstChapterStudioActive(studioState, { mountId: "mount-a", focused: false }),
    ).toBe(true);
    expect(
      isFirstChapterStudioActive(studioState, { mountId: "mount-a", focused: true }),
    ).toBe(false);
    expect(
      isFirstChapterStudioActive(studioState, { mountId: "mount-other", focused: false }),
    ).toBe(false);

    const editorState: FirstChapterGuideState = {
      stage: "editor",
      mountId: "mount-a",
      bookDir: "/tmp/books/guided-1",
      chapterId: "ch-1",
      idea: studioState.idea,
      source: "adopted",
    };
    expect(
      isFirstChapterEditorActive(editorState, { mountId: "mount-a", chapterId: "ch-1", focused: false }),
    ).toBe(true);
    // 换章不显示
    expect(
      isFirstChapterEditorActive(editorState, { mountId: "mount-a", chapterId: "ch-2", focused: false }),
    ).toBe(false);
    // 专注模式隐藏
    expect(
      isFirstChapterEditorActive(editorState, { mountId: "mount-a", chapterId: "ch-1", focused: true }),
    ).toBe(false);
    // 切挂载不显示
    expect(
      isFirstChapterEditorActive(editorState, { mountId: "mount-b", chapterId: "ch-1", focused: false }),
    ).toBe(false);
    // studio 状态下 editor 不激活
    expect(
      isFirstChapterEditorActive(studioState, { mountId: "mount-a", chapterId: "ch-1", focused: false }),
    ).toBe(false);
  });

  it("仅完成回调写本机 completed，绝不向本机偏好持久化想法、目录或书名", () => {
    const { storage, store } = createMemoryStorage();
    const res = saveOnboardingStatus("completed", storage);
    expect(res).toEqual({ saved: true, notice: "" });
    expect(Array.from(store.entries())).toEqual([[ONBOARDING_STORAGE_KEY, "completed"]]);
    expect(store.get(ONBOARDING_STORAGE_KEY)).not.toContain("梅雨季");
    expect(store.get(ONBOARDING_STORAGE_KEY)).not.toContain("/tmp/");
  });
});

describe("书架首章实操入口呈现边界（BookShelf first-start）", () => {
  it("仅在 home 欢迎引导可见时渲染唯一 first-start 且保留讨论入口与折叠路径表单，隐藏或抽屉态不渲染", () => {
    const visibleHtml = renderToStaticMarkup(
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
        onGuidedCreate: () => {},
        onDismiss: () => {},
        onboarding: makeShelfOnboarding({ visible: true }),
      }),
    );
    expect(visibleHtml.match(/data-testid="first-start"/gu)).toHaveLength(1);
    expect(visibleHtml).toContain("带我写第一章");
    expect(visibleHtml).toContain('data-testid="shelf-onboarding"');
    expect(visibleHtml).toContain('data-testid="onboarding-path-discuss"');
    expect(visibleHtml).not.toContain('data-testid="onboarding-path-draft"');
    expect(visibleHtml).not.toContain('data-testid="onboarding-path-open"');
    expect(visibleHtml).toContain('data-testid="shelf-path-toggle"');
    expect(visibleHtml).toContain('data-testid="book-dir-input"');
    expect(visibleHtml).toContain('data-testid="pick-dir-btn"');
    expect(visibleHtml).toContain('data-testid="new-book-title-input"');
    expect(visibleHtml).toContain('data-testid="create-new-btn"');
    expect(visibleHtml).toContain('data-testid="open-existing-btn"');

    const guidedOpenHtml = renderToStaticMarkup(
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
        onGuidedCreate: () => {},
        guidedOpen: true,
        onDismiss: () => {},
        onboarding: makeShelfOnboarding({ visible: true }),
      }),
    );
    expect(guidedOpenHtml).toContain('data-testid="first-start-flow"');
    expect(guidedOpenHtml).toContain('data-testid="first-idea"');
    expect(guidedOpenHtml).toContain('data-testid="first-exit"');

    const hiddenHtml = renderToStaticMarkup(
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
        onGuidedCreate: () => {},
        onDismiss: () => {},
        onboarding: makeShelfOnboarding({ visible: false }),
      }),
    );
    expect(hiddenHtml).not.toContain('data-testid="first-start"');

    const drawerHtml = renderToStaticMarkup(
      createElement(BookShelf, {
        home: false,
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
        onGuidedCreate: () => {},
        guidedOpen: true,
        onDismiss: () => {},
        onboarding: makeShelfOnboarding({ visible: true }),
      }),
    );
    expect(drawerHtml).not.toContain('data-testid="first-start"');
    expect(drawerHtml).not.toContain('data-testid="first-start-flow"');
  });

  it("FirstChapterStart 两步契约：第 1 步空想法禁继续、第 2 步复用原目录/书名控件并保留报错", () => {
    const step1Empty = renderToStaticMarkup(
      createElement(FirstChapterStart, {
        step: 1,
        idea: "   ",
        directory: "",
        title: "",
        busy: false,
        error: null,
        onIdea: () => {},
        onStepChange: () => {},
        onDirectory: () => {},
        onTitle: () => {},
        onPick: () => {},
        onCreate: () => {},
        onExit: () => {},
      }),
    );
    expect(step1Empty).toContain('data-testid="first-idea"');
    expect(step1Empty).toContain('maxLength="24000"');
    expect(step1Empty).toContain('data-testid="first-example"');
    expect(step1Empty).not.toContain('data-testid="hero-seed-spark"');
    expect(step1Empty).toContain('data-testid="first-next"');
    expect(step1Empty).toMatch(/data-testid="first-next"[^>]*disabled=""/u);
    expect(step1Empty).toContain('data-testid="first-exit"');

    const step1ShortIdea = renderToStaticMarkup(
      createElement(FirstChapterStart, {
        step: 1,
        idea: "凌晨四点渡船靠岸，船上只有一把红伞",
        directory: "",
        title: "",
        busy: false,
        error: null,
        onIdea: () => {},
        onStepChange: () => {},
        onDirectory: () => {},
        onTitle: () => {},
        onPick: () => {},
        onCreate: () => {},
        onExit: () => {},
      }),
    );
    expect(step1ShortIdea.match(/data-testid="hero-seed-spark"/gu)).toHaveLength(3);
    expect(step1ShortIdea).toContain("+ 主角反差");
    expect(step1ShortIdea).toContain("+ 开场困境");
    expect(step1ShortIdea).toContain("+ 反常细节");
    expect(step1ShortIdea).toContain('data-testid="first-example"');

    const step1LongIdea = renderToStaticMarkup(
      createElement(FirstChapterStart, {
        step: 1,
        idea: "雨".repeat(60),
        directory: "",
        title: "",
        busy: false,
        error: null,
        onIdea: () => {},
        onStepChange: () => {},
        onDirectory: () => {},
        onTitle: () => {},
        onPick: () => {},
        onCreate: () => {},
        onExit: () => {},
      }),
    );
    expect(step1LongIdea).not.toContain('data-testid="hero-seed-spark"');

    const step2WithError = renderToStaticMarkup(
      createElement(FirstChapterStart, {
        step: 2,
        idea: "雪夜客栈来了不速之客。",
        directory: "/tmp/occupied-dir",
        title: "冬夜客栈",
        busy: false,
        error: {
          summary: "所选文件夹已有其他文件，不能用来新建这本书，请换一个空文件夹。",
          entries: ["notes.txt"],
        },
        onIdea: () => {},
        onStepChange: () => {},
        onDirectory: () => {},
        onTitle: () => {},
        onPick: () => {},
        onCreate: () => {},
        onExit: () => {},
      }),
    );
    expect(step2WithError).toContain('data-testid="first-back"');
    expect(step2WithError).toContain('data-testid="first-exit"');
    expect(step2WithError).toContain('data-testid="book-dir-input"');
    expect(step2WithError).toContain('value="/tmp/occupied-dir"');
    expect(step2WithError).toContain('data-testid="new-book-title-input"');
    expect(step2WithError).toContain('value="冬夜客栈"');
    expect(step2WithError).toContain('data-testid="pick-dir-btn"');
    expect(step2WithError).toContain('data-testid="first-create"');
    expect(step2WithError).toContain('data-testid="action-error-banner"');
    expect(step2WithError).toContain("notes.txt");
    expect(step2WithError).toContain("雪夜客栈来了不速之客。");
  });

  it("FirstChapterStudio 按真实模型与运行态动态高亮「我自己写」或「预览取材」，并渲染退出按钮", () => {
    const baseState: FirstChapterStudioStateInput = {
      isNew: true,
      hasPending: false,
      previewBlocked: false,
      previewPanelOpen: false,
      isStreaming: false,
      hasTopic: false,
      topicHasRuns: false,
      view: "reading",
      entrance: "draft",
      hasCandidate: false,
      hasConfiguredProfile: false,
      hasSelectedProfile: false,
      profilesCorrupt: false,
      canWriteMyself: true,
    };

    const offline = resolveFirstChapterStudioStage(baseState);
    expect(offline.stage).toBe("start");
    expect(offline.highlight).toBe("write-myself");

    const configured = resolveFirstChapterStudioStage({
      ...baseState,
      hasConfiguredProfile: true,
      hasSelectedProfile: true,
    });
    expect(configured.stage).toBe("start");
    expect(configured.highlight).toBe("submit");

    const noSelection = resolveFirstChapterStudioStage({ ...baseState, hasConfiguredProfile: true });
    expect(noSelection.highlight).toBe("profile");
    const samples = resolveFirstChapterStudioStage({
      ...baseState, isNew: false, hasTopic: true, topicHasRuns: true, view: "discussion", readingTrials: true,
    });
    expect(samples.message).toContain("按所选写法起草");

    const previewing = resolveFirstChapterStudioStage({
      ...baseState,
      hasPending: true,
      previewPanelOpen: true,
      hasConfiguredProfile: true,
      hasSelectedProfile: true,
    });
    expect(previewing.stage).toBe("preview");
    expect(previewing.highlight).toBeNull();

    const html = renderToStaticMarkup(
      createElement(FirstChapterStudio, {
        view: offline,
        onExit: () => {},
      }),
    );
    expect(html).toContain('data-testid="first-studio"');
    expect(html).toContain('data-testid="first-studio-exit"');
  });
});
