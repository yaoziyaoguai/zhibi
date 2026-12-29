import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import {
  computeReadingPopoverPosition,
  DEFAULT_PAPER_TONE,
  DEFAULT_READING,
  formatReadingPreference,
  loadPaperTone,
  loadReadingPreference,
  PAPER_TONE_STORAGE_KEY,
  parsePaperTone,
  parseReadingPreference,
  READING_STORAGE_KEY,
  ReadingSettings,
  shouldRestoreReadingTriggerFocus,
  syncInitialPaperTone,
  syncInitialReadingTheme,
  type ReadingStorageLike,
  type RectBox,
} from "../src/renderer/ReadingSettings.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const paperCssPath = path.resolve(__dirname, "../src/shared/paper.css");
const stylesCssPath = path.resolve(__dirname, "../src/renderer/styles.css");
const bookshelfCssPath = path.resolve(__dirname, "../src/renderer/bookshelf.css");
const firstChapterStartCssPath = path.resolve(__dirname, "../src/renderer/first-chapter-start.css");

function createMemoryStorage(initial: Readonly<Record<string, string>> = {}): {
  readonly storage: ReadingStorageLike;
  readonly store: Map<string, string>;
  readonly writes: Array<readonly [string, string]>;
} {
  const store = new Map<string, string>(Object.entries(initial));
  const writes: Array<readonly [string, string]> = [];
  return {
    store,
    writes,
    storage: {
      getItem: (key) => store.get(key) ?? null,
      setItem: (key, value) => {
        writes.push([key, value]);
        store.set(key, value);
      },
    },
  };
}

function overlaps(a: RectBox, b: RectBox, pad = 0): boolean {
  return (
    a.left < b.right + pad &&
    a.right > b.left - pad &&
    a.top < b.bottom + pad &&
    a.bottom > b.top - pad
  );
}

describe("ReadingSettings 默认跟随系统与偏好持久契约", () => {
  it("首次打开缺省跟随系统日夜（system/serif/18），且不主动写入覆盖本地存储", () => {
    const { storage, writes } = createMemoryStorage();
    const loaded = loadReadingPreference(storage);
    expect(loaded).toEqual({
      value: { theme: "system", typeface: "serif", size: "18" },
      notice: "",
      stored: false,
    });
    expect(writes).toEqual([]);
  });

  it("完整保留用户已有明确偏好，绝不覆盖为 system", () => {
    for (const saved of ["night/serif/18", "day/sans/20", "system/serif/22"] as const) {
      const { storage, writes } = createMemoryStorage({ [READING_STORAGE_KEY]: saved });
      const loaded = loadReadingPreference(storage);
      expect(loaded.stored).toBe(true);
      expect(loaded.notice).toBe("");
      expect(formatReadingPreference(loaded.value)).toBe(saved);
      expect(writes).toEqual([]);
    }
  });

  it("初始同步校正静态 HTML 初始属性，但同样尊重已保存偏好且不写入存储", () => {
    const freshRoot = { dataset: { theme: "night" } as Record<string, string | undefined> };
    const freshStorage = createMemoryStorage();
    const fresh = syncInitialReadingTheme(freshRoot, freshStorage.storage);
    expect(fresh.value).toEqual(DEFAULT_READING);
    expect(freshRoot.dataset).toEqual({ theme: "system", typeface: "serif", size: "18" });
    expect(freshStorage.writes).toEqual([]);

    const savedRoot = { dataset: { theme: "night" } as Record<string, string | undefined> };
    const savedStorage = createMemoryStorage({ [READING_STORAGE_KEY]: "day/sans/20" });
    const saved = syncInitialReadingTheme(savedRoot, savedStorage.storage);
    expect(saved.value).toEqual({ theme: "day", typeface: "sans", size: "20" });
    expect(savedRoot.dataset).toEqual({ theme: "day", typeface: "sans", size: "20" });
    expect(savedStorage.writes).toEqual([]);

    const nightRoot = { dataset: { theme: "system" } as Record<string, string | undefined> };
    const nightStorage = createMemoryStorage({ [READING_STORAGE_KEY]: "night/serif/18" });
    syncInitialReadingTheme(nightRoot, nightStorage.storage);
    expect(nightRoot.dataset.theme).toBe("night");
  });

  it("拒绝损坏格式与原型链键名，DOMException 降级提示而不吞非 DOM 异常", () => {
    for (const invalid of [
      "",
      "night/serif",
      "night/serif/18/extra",
      "constructor/serif/18",
      "__proto__/sans/18",
      "day/mono/18",
      "day/serif/14",
    ]) {
      expect(parseReadingPreference(invalid)).toBeNull();
      const { storage } = createMemoryStorage({ [READING_STORAGE_KEY]: invalid });
      const loaded = loadReadingPreference(storage);
      expect(loaded.value).toEqual(DEFAULT_READING);
      expect(loaded.stored).toBe(false);
      expect(loaded.notice).toContain("恢复默认");
    }

    const deniedStorage: ReadingStorageLike = {
      getItem: () => {
        throw new DOMException("blocked", "SecurityError");
      },
      setItem: () => {},
    };
    const denied = loadReadingPreference(deniedStorage);
    expect(denied.value).toEqual(DEFAULT_READING);
    expect(denied.notice).toContain("无法读取");

    const brokenStorage: ReadingStorageLike = {
      getItem: () => {
        throw new TypeError("unexpected failure");
      },
      setItem: () => {},
    };
    expect(() => loadReadingPreference(brokenStorage)).toThrow(TypeError);
  });

  it("渲染保留全部既有 data-testid、Popover 语义属性与默认选中态", () => {
    const html = renderToStaticMarkup(createElement(ReadingSettings));
    for (const testId of [
      "reading-toggle",
      "reading-system",
      "reading-day",
      "reading-night",
      "reading-serif",
      "reading-sans",
      "reading-16",
      "reading-18",
      "reading-20",
      "reading-22",
      "reading-paper-clean",
      "reading-paper-warm",
    ]) {
      expect(html).toContain(`data-testid="${testId}"`);
    }
    expect(html).toContain("浅色");
    expect(html).toContain("深色");
    expect(html).toContain("纯白");
    expect(html).toContain("暖纸");
    expect(html).toContain('id="reading-settings"');
    expect(html).toContain('popover="auto"');
    expect(html).toMatch(/popovertarget="reading-settings"/i);
    expect(html).toMatch(/popovertargetaction="hide"/i);
    expect(html).toContain('aria-controls="reading-settings"');
    expect(html).toMatch(/aria-pressed="true"[^>]*data-testid="reading-system"/);
  });

  it("独立稿纸底色偏好（zhibi.paper.v1）默认纯白并支持暖纸护眼，不污染主外观键", () => {
    const empty = createMemoryStorage();
    expect(loadPaperTone(empty.storage)).toBe(DEFAULT_PAPER_TONE);
    expect(parsePaperTone("warm")).toBe("warm");
    expect(parsePaperTone("clean")).toBe("clean");
    expect(parsePaperTone("sepia")).toBeNull();

    const warmStorage = createMemoryStorage({ [PAPER_TONE_STORAGE_KEY]: "warm" });
    const root = { dataset: {} as Record<string, string | undefined> };
    expect(syncInitialPaperTone(root, warmStorage.storage)).toBe("warm");
    expect(root.dataset.paper).toBe("warm");
  });
});

describe("排版 Popover 安全区定位与 Esc 焦点恢复（1000×660 & 1380×880）", () => {
  const popoverSize = { width: 312, height: 356 };

  it("1380×880 普通开书：优先向左避让右上角保存状态区，不遮挡且完整留在视口内", () => {
    const viewport = { width: 1380, height: 880 };
    const trigger: RectBox = { left: 1044, top: 7, right: 1104, bottom: 37 };
    const saveZone: RectBox = { left: 980, top: 104, right: 1208, bottom: 136 };

    const placed = computeReadingPopoverPosition({
      viewport,
      trigger,
      popover: popoverSize,
      avoid: [saveZone],
    });
    const box: RectBox = {
      left: placed.left,
      top: placed.top,
      right: placed.left + popoverSize.width,
      bottom: placed.top + Math.min(popoverSize.height, placed.maxHeight),
    };

    expect(placed.strategy).toBe("avoid-left");
    expect(overlaps(box, saveZone, 12)).toBe(false);
    expect(box.right).toBeLessThanOrEqual(saveZone.left - 12);
    expect(box.left).toBeGreaterThanOrEqual(12);
    expect(box.right).toBeLessThanOrEqual(viewport.width - 12);
    expect(box.bottom).toBeLessThanOrEqual(viewport.height - 12);
  });

  it("1000×660 普通开书与长保存文案：贴近按钮向左展开或左移避让，全程零重叠且不裁切", () => {
    const viewport = { width: 1000, height: 660 };
    const trigger: RectBox = { left: 664, top: 7, right: 724, bottom: 37 };

    // 常规保存状态
    const normalSaveZone: RectBox = { left: 752, top: 96, right: 978, bottom: 128 };
    const normalPlaced = computeReadingPopoverPosition({
      viewport,
      trigger,
      popover: popoverSize,
      avoid: [normalSaveZone],
    });
    const normalBox: RectBox = {
      left: normalPlaced.left,
      top: normalPlaced.top,
      right: normalPlaced.left + popoverSize.width,
      bottom: normalPlaced.top + Math.min(popoverSize.height, normalPlaced.maxHeight),
    };
    expect(normalPlaced.strategy).toBe("anchored-left");
    expect(overlaps(normalBox, normalSaveZone, 12)).toBe(false);
    expect(normalBox.left).toBeGreaterThanOrEqual(12);
    expect(normalBox.bottom).toBeLessThanOrEqual(viewport.height - 12);

    // 长保存状态（如“上次保存待核对”）向左延伸
    const wideSaveZone: RectBox = { left: 688, top: 96, right: 978, bottom: 128 };
    const widePlaced = computeReadingPopoverPosition({
      viewport,
      trigger,
      popover: popoverSize,
      avoid: [wideSaveZone],
    });
    const wideBox: RectBox = {
      left: widePlaced.left,
      top: widePlaced.top,
      right: widePlaced.left + popoverSize.width,
      bottom: widePlaced.top + Math.min(popoverSize.height, widePlaced.maxHeight),
    };
    expect(widePlaced.strategy).toBe("avoid-left");
    expect(overlaps(wideBox, wideSaveZone, 12)).toBe(false);
    expect(wideBox.left).toBeGreaterThanOrEqual(12);
    expect(wideBox.bottom).toBeLessThanOrEqual(viewport.height - 12);
  });

  it("1000×660 与 1380×880 专注模式（左栏收起）：同样向左避让且不压住居中舞台保存状态", () => {
    for (const [viewport, trigger, saveZone] of [
      [
        { width: 1000, height: 660 },
        { left: 684, top: 7, right: 744, bottom: 37 },
        { left: 650, top: 64, right: 870, bottom: 96 },
      ],
      [
        { width: 1380, height: 880 },
        { left: 1064, top: 7, right: 1124, bottom: 37 },
        { left: 840, top: 72, right: 1060, bottom: 104 },
      ],
    ] as const) {
      const placed = computeReadingPopoverPosition({
        viewport,
        trigger,
        popover: popoverSize,
        avoid: [saveZone],
      });
      const box: RectBox = {
        left: placed.left,
        top: placed.top,
        right: placed.left + popoverSize.width,
        bottom: placed.top + Math.min(popoverSize.height, placed.maxHeight),
      };
      expect(placed.strategy).toBe("avoid-left");
      expect(overlaps(box, saveZone, 12)).toBe(false);
      expect(box.left).toBeGreaterThanOrEqual(12);
    }
  });

  it("左侧空间不足时自动切至右侧或下方，无避让区（书架）时贴合触发键向左展开", () => {
    // 左侧塞不下 -> 退到避让区右侧
    const narrowLeftSave: RectBox = { left: 180, top: 92, right: 410, bottom: 124 };
    const rightPlaced = computeReadingPopoverPosition({
      viewport: { width: 1000, height: 660 },
      trigger: { left: 664, top: 7, right: 724, bottom: 37 },
      popover: popoverSize,
      avoid: [narrowLeftSave],
    });
    expect(rightPlaced.strategy).toBe("avoid-right");
    expect(rightPlaced.left).toBeGreaterThanOrEqual(narrowLeftSave.right + 12);

    // 左右均塞不下 -> 顺延到避让区下方且保持可滚动高度
    const wideCenterSave: RectBox = { left: 190, top: 88, right: 450, bottom: 120 };
    const belowPlaced = computeReadingPopoverPosition({
      viewport: { width: 640, height: 660 },
      trigger: { left: 420, top: 7, right: 480, bottom: 37 },
      popover: popoverSize,
      avoid: [wideCenterSave],
    });
    expect(belowPlaced.strategy).toBe("avoid-below");
    expect(belowPlaced.top).toBeGreaterThanOrEqual(wideCenterSave.bottom + 12);
    expect(belowPlaced.maxHeight).toBeGreaterThanOrEqual(180);

    // 书架无避让区 -> 贴合按钮右缘向左展开
    const shelfPlaced = computeReadingPopoverPosition({
      viewport: { width: 1380, height: 880 },
      trigger: { left: 1044, top: 7, right: 1104, bottom: 37 },
      popover: popoverSize,
      avoid: [],
    });
    expect(shelfPlaced.strategy).toBe("anchored-left");
    expect(shelfPlaced.left).toBe(1104 - popoverSize.width);
  });

  it("Esc 或关闭按钮关闭后恢复焦点至触发键，点击外部其他控件时不抢焦点", () => {
    expect(
      shouldRestoreReadingTriggerFocus({
        explicitClose: true,
        hadFocusInside: false,
        focusLostOrInside: false,
      }),
    ).toBe(true);
    expect(
      shouldRestoreReadingTriggerFocus({
        explicitClose: false,
        hadFocusInside: true,
        focusLostOrInside: true,
      }),
    ).toBe(true);
    expect(
      shouldRestoreReadingTriggerFocus({
        explicitClose: false,
        hadFocusInside: true,
        focusLostOrInside: false,
      }),
    ).toBe(false);
    expect(
      shouldRestoreReadingTriggerFocus({
        explicitClose: false,
        hadFocusInside: false,
        focusLostOrInside: true,
      }),
    ).toBe(false);
  });
});

describe("paper.css 与 styles.css 六档语义字号、默认日夜与按钮热区契约", () => {
  const paperCss = fs.readFileSync(paperCssPath, "utf8");
  const stylesCss = fs.readFileSync(stylesCssPath, "utf8");

  it("paper.css 默认跟随系统日夜，显式声明三态 theme 与六档语义字号 token", () => {
    expect(paperCss).toMatch(/:root\s*\{[^}]*color-scheme:\s*light dark;/s);
    expect(paperCss).toMatch(/:root\[data-theme="day"\]\s*\{\s*color-scheme:\s*light;\s*\}/);
    expect(paperCss).toMatch(/:root\[data-theme="night"\]\s*\{\s*color-scheme:\s*dark;\s*\}/);
    expect(paperCss).toMatch(/:root\[data-theme="system"\]\s*\{\s*color-scheme:\s*light dark;\s*\}/);

    const expectedScale: ReadonlyArray<readonly [string, string]> = [
      ["--type-xxs", "11px"],
      ["--type-xs", "12px"],
      ["--type-sm", "13px"],
      ["--type-md", "14px"],
      ["--type-lg", "16px"],
      ["--type-xl", "18px"],
    ];
    for (const [token, value] of expectedScale) {
      expect(paperCss).toMatch(new RegExp(`${token}:\\s*${value};`));
    }
    // 保留可调正文排版例外
    expect(paperCss).toMatch(/--text-size:\s*18px;/);
    expect(paperCss).toContain(':root[data-size="16"]');
    expect(paperCss).toContain(':root[data-size="20"]');
    expect(paperCss).toContain(':root[data-size="22"]');
  });

  it("styles.css 消除散装字号，统一使用 --type-*（仅保留主标题与可调正文合理例外）", () => {
    const allowedLiteralSizes = new Set(["22px", "24px", "28px"]);
    const fontSizeMatches = [...stylesCss.matchAll(/font-size:\s*([^;]+);/g)].map((m) => m[1]!.trim());
    expect(fontSizeMatches.length).toBeGreaterThan(20);
    for (const value of fontSizeMatches) {
      const ok =
        value === "inherit" ||
        value === "var(--text-size)" ||
        /^var\(--type-(xxs|xs|sm|md|lg|xl)\)$/.test(value) ||
        allowedLiteralSizes.has(value);
      expect(ok, `发现未收敛的 font-size: ${value}`).toBe(true);
    }

    const fontShorthandMatches = [...stylesCss.matchAll(/\bfont:\s*([^;]+);/g)].map((m) => m[1]!.trim());
    for (const value of fontShorthandMatches) {
      if (value === "inherit") continue;
      const literalPx = [...value.matchAll(/\b(\d+(?:\.\d+)?)px\b/g)].map((m) => `${m[1]}px`);
      for (const px of literalPx) {
        expect(allowedLiteralSizes.has(px), `发现未收敛的 font 简写字号: ${value}`).toBe(true);
      }
      if (literalPx.length === 0) {
        expect(value).toMatch(/var\(--type-(xxs|xs|sm|md|lg|xl)\)|var\(--text-size\)/);
      }
    }

    // 保留 CM6 读写正文与可调排版示例
    expect(stylesCss).toMatch(/\.chapter-writing-sheet\s*\{[^}]*var\(--text-size\)/s);
    expect(stylesCss).toMatch(/\.prose-sheet\s*\{[^}]*var\(--text-size\)/s);
    expect(stylesCss).toMatch(/\.reading-specimen\s*\{[^}]*var\(--text-size\)/s);
  });

  it("styles.css 遵循热区 >=28px 与主次 32/36 约定，无业务 !important，弹层使用安全区变量", () => {
    expect(stylesCss).toMatch(/:where\(\.btn\)\s*\{[^}]*height:\s*32px;[^}]*min-height:\s*28px;/s);
    expect(stylesCss).toMatch(/:where\(\.btn-primary\)\s*\{[^}]*min-height:\s*36px;/s);
    expect(stylesCss).toMatch(/\.paused-probe-btn\s*\{[^}]*min-height:\s*28px;/s);
    expect(stylesCss).toMatch(/\.new-chapter-btn\s*\{[^}]*min-height:\s*28px;/s);

    // 排版弹层不再硬编码贴右上角 inset: 48px 16px auto auto
    expect(stylesCss).not.toMatch(/#reading-settings\s*\{[^}]*inset:\s*48px\s+16px/s);
    expect(stylesCss).toContain("--reading-popover-left");
    expect(stylesCss).toContain("--reading-popover-top");

    // 仅允许过渡保护与减少动态效果块使用 !important
    const stripped = stylesCss
      .replace(/:root\[data-changing-paper\][^{]*\{[^}]*\}/gs, "")
      .replace(/@media\s*\(prefers-reduced-motion:\s*reduce\)\s*\{[\s\S]*?\n\}/g, "");
    expect(stripped).not.toContain("!important");

    // 校验所有按钮相关规则的热区高度均 >= 28px
    const buttonRuleBlocks = [
      ...stylesCss.matchAll(/([^{}]*(?:\.btn\b|button\b|-btn\b|zstudio-link\b|search-toggle)[^{}]*)\{([^}]*)\}/g),
    ];
    expect(buttonRuleBlocks.length).toBeGreaterThan(8);
    for (const [, selector, body] of buttonRuleBlocks) {
      for (const [, prop, raw] of body!.matchAll(/(?:^|[\s;])(height|min-height):\s*(\d+(?:\.\d+)?)px\s*;/g)) {
        const px = Number(raw);
        expect(px, `${selector!.trim()} 的 ${prop} 不应小于 28px`).toBeGreaterThanOrEqual(28);
      }
    }

    // --type-xxs (11px) 仅用于纯英文副标与纯数字序号，避免压缩中文清晰度
    const xxsRules = [...stylesCss.matchAll(/([^{}]+)\{[^}]*var\(--type-xxs\)[^}]*\}/g)].map((m) =>
      m[1]!.trim(),
    );
    expect(xxsRules).toEqual([".brand-mark small", ".chapter-number"]);
  });

  it("paper.css 暗色 5 级微表面阶梯（void -> rail -> studio -> stage -> elevated）亮度严格单调递增", () => {
    const parseHexRgb = (hex: string): readonly [number, number, number] => {
      const clean = hex.replace(/^#/, "");
      expect(clean).toMatch(/^[0-9a-fA-F]{6}$/);
      return [
        Number.parseInt(clean.slice(0, 2), 16),
        Number.parseInt(clean.slice(2, 4), 16),
        Number.parseInt(clean.slice(4, 6), 16),
      ];
    };
    const relativeLuminance = (hex: string): number => {
      const [r, g, b] = parseHexRgb(hex).map((v) => {
        const s = v / 255;
        return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
      });
      return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
    };

    const expectedLadder: ReadonlyArray<readonly [string, string, string]> = [
      ["--bg-void", "#f6f6f4", "#111113"],
      ["--bg-rail", "#f6f6f4", "#141417"],
      ["--bg-studio", "#fafafa", "#17171b"],
      ["--bg-stage", "#ffffff", "#1b1b1f"],
      ["--bg-elevated", "#ffffff", "#222227"],
    ];

    const lightLums: number[] = [];
    const darkLums: number[] = [];
    const darkRgbs: Array<readonly [number, number, number]> = [];

    for (const [token, expectedLight, expectedDark] of expectedLadder) {
      const match = paperCss.match(
        new RegExp(`${token}:\\s*light-dark\\(\\s*(#[0-9a-fA-F]{6})\\s*,\\s*(#[0-9a-fA-F]{6})\\s*\\);`),
      );
      expect(match, `缺少 ${token} 的 light-dark 定义`).not.toBeNull();
      const [, lightHex, darkHex] = match!;
      expect(lightHex!.toLowerCase()).toBe(expectedLight);
      expect(darkHex!.toLowerCase()).toBe(expectedDark);
      lightLums.push(relativeLuminance(lightHex!));
      darkLums.push(relativeLuminance(darkHex!));
      darkRgbs.push(parseHexRgb(darkHex!));
    }

    for (let i = 1; i < darkLums.length; i++) {
      expect(darkLums[i]!).toBeGreaterThan(darkLums[i - 1]!);
      expect(lightLums[i]!).toBeGreaterThanOrEqual(lightLums[i - 1]!);
      // 暗色相邻层级至少拉开 >= 3 阶 RGB，杜绝 1 阶粘连
      const prevRgb = darkRgbs[i - 1]!;
      const currRgb = darkRgbs[i]!;
      expect(currRgb[0] - prevRgb[0]).toBeGreaterThanOrEqual(3);
      expect(currRgb[1] - prevRgb[1]).toBeGreaterThanOrEqual(3);
      expect(currRgb[2] - prevRgb[2]).toBeGreaterThanOrEqual(3);
    }
    expect(lightLums.at(-1)!).toBeGreaterThan(lightLums[0]!);
  });

  it("书架与首章起步微表面升级：微高光内缘、柔和灵光提示、>=28px 追问胶囊、矿物书脊折痕与死样式清零", () => {
    const bookshelfCss = fs.readFileSync(bookshelfCssPath, "utf8");
    const firstStartCss = fs.readFileSync(firstChapterStartCssPath, "utf8");

    expect(bookshelfCss).toMatch(/\.hero-composer-card\s*\{[^}]*inset 0 1px 0 var\(--line-specular\)/s);
    expect(bookshelfCss).toMatch(/\.hero-composer-card:focus-within\s*\{[^}]*var\(--line-focus\)/s);
    expect(bookshelfCss).toMatch(/\.hero-inline-hint\s*\{[^}]*background:\s*var\(--accent-soft\);/s);
    expect(bookshelfCss).not.toMatch(/\.hero-inline-hint\s*\{[^}]*--signal-warn/s);
    expect(bookshelfCss).toMatch(/\.hero-seed-spark-chip\s*\{[^}]*min-height:\s*28px;/s);
    expect(bookshelfCss).toMatch(/\.hero-inline-hint-btn\s*\{[^}]*min-height:\s*28px;/s);
    expect(bookshelfCss).toMatch(/\.book-spine\s*\{[^}]*inset 2px 0 0 rgba\(255,\s*255,\s*255,\s*0\.18\)/s);
    expect(bookshelfCss).not.toMatch(/#ec4899|#f43f5e|#06b6d4/i);
    expect(firstStartCss).not.toContain(".shelf-landscape");
  });
});
