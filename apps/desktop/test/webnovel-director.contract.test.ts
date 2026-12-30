import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createNewBook, mountV1Book, type BookIndex } from "@zhibi/book";
import { stream, type BoundProfile, type CloudEvent, type StreamOptions } from "@zhibi/cloud";
import { viewAt, type ApprovedRequest } from "@zhibi/narrative";
import { ProfileStore } from "../src/main/profile-store.js";
import type { ResolveProfileRequest, ResolveProfileResponse } from "../src/shared/shell-contract.js";
import { ProfileResolutionGuard } from "../src/utility/profile-guard.js";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { analyzeNarrativeRetention } from "../src/shared/prose-quality.js";
import {
  buildUntitledBookFolderName,
  computeRemainingCountdownHint,
  countWebNovelWords,
  detectBlueprintDrift,
  displayDirectorBookTitle,
  foldMutableStateLedger,
  inheritChapterNumbering,
  normalizeMutableSlot,
  parentDirectoryOf,
  parseCountdownHours,
  resolveDirectorProfileIds,
  scrubSampleProperNouns,
  suggestSubfolderBookDir,
  WEB_NOVEL_CHANNEL_PRESETS,
  type ChapterBeatPlan,
  type ChapterSealBundle,
  type StoryDirectorBlueprint,
} from "../src/shared/studio-contract.js";
import { parseChapterSealResponse } from "../src/utility/chapter-seal.js";
import { StudioSession } from "../src/utility/studio-session.js";
import { StudioStore } from "../src/utility/studio-store.js";
import {
  buildWebNovelVoicePrompt,
  cleanProseChunk,
  repairJsonStrings,
  stitchProsePasses,
  stitchTailReplacement,
} from "../src/utility/webnovel-director.js";
import { autoSealAndSyncChapter, seedBlueprintToBookCodex } from "../src/renderer/director-codex-sync.js";
import { BookShelf, formatCreateRejection } from "../src/renderer/BookShelf.js";
import { DirectorWorkbench } from "../src/renderer/DirectorWorkbench.js";

const capturedPrompts: Array<{ readonly system: string; readonly prompt: string }> = [];
const queuedResponses: Array<string | { readonly failReason: "timeout" | "error" }> = [];

vi.mock("@zhibi/cloud", () => ({
  stream: vi.fn(async function* (
    request: ApprovedRequest,
    _profile: BoundProfile,
    _signal?: AbortSignal,
    options?: StreamOptions,
  ): AsyncGenerator<CloudEvent> {
    options?.beforeSend?.();
    const prompt = Array.isArray((request as { messages?: unknown[] }).messages)
      ? ((request as { messages: Array<{ content?: string }> }).messages).map((m) => m.content ?? "").join("\n\n")
      : String((request as { user?: string }).user ?? JSON.stringify(request));
    capturedPrompts.push({ system: request.system, prompt });
    const next = queuedResponses.shift() ?? "";
    if (typeof next !== "string") {
      yield {
        type: "round",
        reason: next.failReason,
        calls: [],
        usage: { inputTokens: 100, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, totalTokens: 100 },
      };
      return;
    }
    yield { type: "delta", text: next };
    yield {
      type: "round",
      reason: "stop",
      calls: [],
      usage: { inputTokens: 100, outputTokens: next.length, cacheReadTokens: 0, cacheWriteTokens: 0, totalTokens: 100 + next.length },
    };
  }),
}));

const tempRoots: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempRoots.push(dir);
  return dir;
}

afterEach(() => {
  capturedPrompts.length = 0;
  queuedResponses.length = 0;
  while (tempRoots.length > 0) {
    const dir = tempRoots.pop()!;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

function fakeProfile(): BoundProfile {
  return {
    id: "compatible-1",
    displayName: "DeepSeek Flash",
    kind: "compatible",
    baseUrl: "https://api.deepseek.com/v1",
    modelId: "deepseek-flash",
    apiKey: "test-not-sent",
    contextWindow: 128_000,
    maxOutputTokens: 8_192,
    stateVersion: 1,
  };
}

const fakeIndex: BookIndex = {
  search: () => ({ status: "ready", hits: [] }),
  lastMention: () => ({ status: "ready", hit: null }),
  status: () => ({ status: "ready", indexedChapters: 0, totalChapters: 0, stale: false }),
  scheduleReindex: () => {},
  waitReady: async () => {},
  dispose: () => {},
} as unknown as BookIndex;

function sampleBlueprint(): StoryDirectorBlueprint {
  const beats = (prefix: string) => [
    { id: `${prefix}-1`, phase: "起" as const, title: "0帧冲突入局", actionSummary: "退婚书当场拍在修表台玻璃上", targetChars: 700 },
    { id: `${prefix}-2`, phase: "承" as const, title: "反派施压拉扯", actionSummary: "周少当众逼债并羞辱主角学徒身份", targetChars: 750 },
    { id: `${prefix}-3`, phase: "转" as const, title: "金手指初显反制", actionSummary: "主角看见对方头顶七十二小时破产倒计时反手押注", targetChars: 800 },
    { id: `${prefix}-4`, phase: "合" as const, title: "惊天悬念断章", actionSummary: "豪门管家冲进门喊出账目暴雷的绝密号码", targetChars: 750 },
  ];
  return {
    version: 1,
    channel: "urban_hook",
    rawIdea: "修表学徒被退婚当场看见未婚妻家族七十二小时破产倒计时",
    suggestedTitle: "倒计时七十二小时，退婚未婚妻跪求修表",
    commercialSynopsis: "被退婚当天，陈默看见全城权贵头顶的倒霉倒计时与标价。",
    coreSellingPoint: "明牌倒计时信息差打脸 + 步步反杀权贵",
    goldenFinger: "可见他人倒霉倒计时与资产暴雷标价",
    entities: [
      {
        name: "陈默",
        kind: "character",
        roleLabel: "腹黑逆袭主角",
        publicSummary: "城中村修表铺学徒，表面沉默寡言实则嘴毒心狠。",
        secretTrumpCard: "陈默其实是十年前失踪的钟表大亨陈氏唯一继承人，手中握有海外信托密钥。",
        voiceCatchphrase: "急什么，你的表已经慢了三天。",
      },
      {
        name: "周明远",
        kind: "character",
        roleLabel: "前期施压反派",
        publicSummary: "周家大少，带着退婚书上门逼债羞辱。",
      },
    ],
    plannedChapters: [1, 2, 3, 4, 5, 6].map((order) => ({
      order,
      title: `第${["一", "二", "三", "四", "五", "六"][order - 1]}章 破局第${order}幕`,
      phaseLabel: order <= 3 ? `黄金第${order}章` : "首卷强推进",
      corePayoff: `第${order}章核心打脸爽点`,
      endingHook: `第${order}章生死危机钩子`,
      targetChars: 3000,
      beats: beats(`ch${order}`),
      status: "planned",
    })),
    autoMemoryEnabled: true,
    updatedAt: 1_700_000_000_000,
  };
}

describe("爆款网文总导演契约与纯确定性工具", () => {
  it("inheritChapterNumbering 自动继承全书章名序号并消除重复前缀", () => {
    expect(inheritChapterNumbering([], 1, "铁门")).toBe("第一章 铁门");
    expect(inheritChapterNumbering(["第一章 夜渡", "第二章 铜锁", "第三章 暗账"], 4, "铁门")).toBe("第四章 铁门");
    expect(inheritChapterNumbering(["第一章 夜渡", "第二章 铜锁"], 4, "第四章 第四章 铁门")).toBe("第四章 铁门");
    expect(inheritChapterNumbering(["第1章 夜渡", "第2章 铜锁"], 3, "暗账")).toBe("第3章 暗账");
    expect(inheritChapterNumbering(["01 夜渡", "02 铜锁"], 3, "暗账")).toBe("03 暗账");
    expect(inheritChapterNumbering(["第一章 夜渡"], 12, "破局")).toBe("第十二章 破局");
  });

  it("countWebNovelWords 剥离 %% 私密行与空白，scrubSampleProperNouns 脱敏原样章专名，suggestSubfolderBookDir 生成安全子目录", () => {
    const sample = "第一章正文。\n%% 私密批注：不该计入字数的秘密底牌\n  “你好！” ";
    expect(countWebNovelWords(sample)).toBe(11);
    expect(scrubSampleProperNouns("林凡在青云宗用九阳神功反杀赵无极", ["林凡", "青云宗", "赵无极"]))
      .toBe("【某角色/专名】在【某角色/专名】用九阳神功反杀【某角色/专名】");
    expect(suggestSubfolderBookDir("/Users/demo/Desktop/", "倒计时：72小时/逆袭")).toBe("/Users/demo/Desktop/倒计时：72小时-逆袭");
    expect(parentDirectoryOf("/Users/demo/Books/BookA")).toBe("/Users/demo/Books");
    expect(WEB_NOVEL_CHANNEL_PRESETS).toHaveLength(6);
  });

  it("StudioStore 持久化保存并严格校验 blueprint，且支持 null 清除", () => {
    const root = makeTempDir("zhibi-dir-store-");
    const store = new StudioStore(root, "/tmp/book-dir", "book_test_1");
    expect(store.getBlueprint()).toBeNull();

    const bp = sampleBlueprint();
    store.saveBlueprint(bp);

    const reloaded = new StudioStore(root, "/tmp/book-dir", "book_test_1");
    expect(reloaded.getBlueprint()?.suggestedTitle).toBe(bp.suggestedTitle);
    expect(reloaded.getBlueprint()?.plannedChapters).toHaveLength(6);

    reloaded.saveBlueprint(null);
    const cleared = new StudioStore(root, "/tmp/book-dir", "book_test_1");
    expect(cleared.getBlueprint()).toBeNull();
  });

  it("stitchProsePasses 与 cleanProseChunk 剥离代码块围栏、[[章末]] 与裸 Markdown **星号**，并保留 %% 私密行", () => {
    const pass1 = "周明远冷笑一声，把退婚书拍在玻璃柜台上。\n\n**老周 · 鑫源表行｜破产清算倒计时 4:12:07**\n%% **私密批注：保留星号**\n\n陈默抬眼看着他头顶跳动的红色数字。";
    const pass2 = "```markdown\n陈默抬眼看着他头顶跳动的红色数字。\n\n“七十二小时。”陈默把**螺丝刀**往桌上一放，眼前闪过**【系统提示：已锁定】**。\n[[章末]]\n```";
    const merged = stitchProsePasses(pass1, pass2);
    expect(merged).not.toContain("```");
    expect(merged).not.toContain("[[章末]]");
    expect(merged).toContain("【老周 · 鑫源表行｜破产清算倒计时 4:12:07】");
    expect(merged).toContain("把螺丝刀往桌上一放");
    expect(merged).toContain("【系统提示：已锁定】");
    expect(merged).toContain("%% **私密批注：保留星号**");
    // 除 %% 私密行外，公开正文零裸星号
    const publicLines = merged.split("\n").filter((l) => !l.trim().startsWith("%%")).join("\n");
    expect(publicLines).not.toContain("**");
    expect(merged.match(/陈默抬眼看着他头顶跳动的红色数字。/g)).toHaveLength(1);
    expect(cleanProseChunk("普通段落里出现**加粗词**直接剥离。")).toBe("普通段落里出现加粗词直接剥离。");
    expect(
      cleanProseChunk("陈默收起齿轮。\n\n【初评：开篇0帧冲突直入，已踩到承幕临界点，尚未进入下半场保留节拍。】\n\n他抬眼看向前方。"),
    ).toBe("陈默收起齿轮。\n\n他抬眼看向前方。");
  });

  it("buildUntitledBookFolderName 与 displayDirectorBookTitle 防半截残句书名，并精准识别商业网文强钩子", () => {
    const folder = buildUntitledBookFolderName(new Date(2026, 3, 5, 9, 8, 7));
    expect(folder).toBe("新作品-0405-090807");

    const bp = sampleBlueprint();
    expect(displayDirectorBookTitle("未命名新书", bp)).toBe(bp.suggestedTitle);
    expect(displayDirectorBookTitle("新作品-0405-090807", bp)).toBe(bp.suggestedTitle);
    expect(displayDirectorBookTitle("作者自定书名", bp)).toBe("作者自定书名");

    const shoutExit = analyzeNarrativeRetention(
      "雨幕里传来老周变了调的嘶吼：“哪家今天封盘了？！”\n\n陈默没回头，把黑伞往肩上一扛，迈步走进了雨幕里。",
    );
    expect(shoutExit.hook.tier).toBe("strong");

    const blackoutReveal = analyzeNarrativeRetention(
      "全屏切出紧急插播的红底白字：【鑫源表行今日正式完成破产重组，新任实控人——】\n\n屏幕啪地断电黑屏。角落里那个穿旧夹克的年轻人，座位已经空了。",
    );
    expect(blackoutReveal.hook.tier).toBe("strong");
  });
});

describe("爆款网文总导演引擎端到端行为（离线模拟云流）", () => {
  function writeChapterBody(
    repo: ReturnType<typeof mountV1Book>,
    chapterId: string,
    body: string,
    _editSeq: number,
  ) {
    const listing = repo.list();
    const entry = listing.chapters.find((c) => c.id === chapterId);
    expect(entry).toBeDefined();
    const fullPath = path.join(repo.realBookRoot, entry!.relPath);
    const rawDisk = fs.readFileSync(fullPath, "utf8");
    const fmEnd = rawDisk.indexOf("\n---\n", 4);
    const frontmatter = fmEnd >= 0 ? rawDisk.slice(0, fmEnd + 4) : rawDisk.trimEnd();
    fs.writeFileSync(fullPath, `${frontmatter}\n\n${body}\n`, "utf8");
    repo.list();
    const fresh = repo.read({ id: chapterId });
    if (fresh.kind !== "chapter") throw new Error("unreachable");
    return fresh;
  }

  function setupSession(
    responses: readonly (string | { readonly failReason: "timeout" | "error" })[],
    options?: { restrictedPov?: boolean },
  ) {
    const bookDir = path.join(makeTempDir("zhibi-dir-book-"), "novel");
    const storeDir = makeTempDir("zhibi-dir-studio-");
    const recoveryDir = makeTempDir("zhibi-dir-rec-");
    const created = createNewBook({ bookDir, title: "测试爆款书" });
    expect(created.ok).toBe(true);
    const swapHelperPath = path.resolve(process.cwd(), "dist/native/rename-swap");
    const repo = mountV1Book(bookDir, {
      recoveryRoot: recoveryDir,
      ...(fs.existsSync(swapHelperPath) ? { swapHelperPath } : {}),
    });
    const listing = repo.list();
    const volId = listing.book.volumes[0]!.id;

    // 先建一个有公开与秘密设定的角色和第一章，用于验证受限 POV 防泄底
    const ch = repo.createChapter({
      mountId: repo.mountId,
      volumeId: volId,
      title: "第一章 退婚现场",
      saveId: "save-ch1",
      editSeq: 1,
      ...(options?.restrictedPov ? { pov: { mode: "third_limited", entity: "e_zhou" } } : {}),
    });
    expect(ch.status).toBe("saved");
    repo.list();

    if (options?.restrictedPov) {
      repo.saveFact({
        mountId: repo.mountId,
        entityId: "e_zhou",
        expectedFileHash: null,
        newEntity: { name: "周明远", kind: "character" },
        fact: {
          id: "f_zhou_pub",
          text: "周明远是上门退婚的周家大少。",
          validFrom: { chapter: ch.chapterId, edge: "start" },
          readerFrom: { chapter: ch.chapterId, edge: "start" },
          knowledge: { learned: [], commonFrom: { chapter: ch.chapterId, edge: "start" } },
          source: "author",
        },
      });
      repo.saveFact({
        mountId: repo.mountId,
        entityId: "e_chen",
        expectedFileHash: null,
        newEntity: { name: "陈默", kind: "character" },
        fact: {
          id: "f_chen_secret",
          text: "绝密底牌：陈默暗中收购了周家全部银行坏账。",
          validFrom: { chapter: ch.chapterId, edge: "start" },
          readerFrom: null,
          knowledge: { learned: [] },
          source: "author",
        },
      });
      repo.list();
    }

    capturedPrompts.length = 0;
    queuedResponses.length = 0;
    queuedResponses.push(...responses);
    const session = new StudioSession(
      repo,
      fakeIndex,
      listing.book.id,
      storeDir,
      async () => fakeProfile(),
      () => {},
    );
    return { repo, session, chId: ch.chapterId, storeDir, prompts: capturedPrompts };
  }

  it("deconstructHitSample 提取爆款基因并彻底清洗原样章专名", async () => {
    const sample = "退婚书甩在脸上那一秒，叶辰盯着苏清雪头顶冒出来的血红色数字笑了。".repeat(12);
    const { session } = setupSession([
      JSON.stringify({
        openingFormula: "开篇第一句直接由叶辰被苏清雪甩退婚书引爆当场羞辱，迅速抛出头顶血红倒计时反差。",
        sentenceRhythm: "每段不超过两句，以叶辰干脆吐槽带动节奏。",
        payoffCadence: "先压足苏清雪与围观亲戚的势利眼，再让叶辰亮出底牌反手打脸。",
        hookPattern: "结尾停在苏清雪父亲突然接到破产电话的一刻。",
        antiLiteraryBans: ["空气仿佛凝固", "叶辰的宿命"],
        sampleProperNouns: ["叶辰", "苏清雪"],
      }),
    ]);

    const dna = await session.deconstructHitSample({
      sampleText: sample,
      sampleTitle: "某爆款样章",
      profileId: "compatible-1",
    });
    expect(dna.openingFormula).not.toContain("叶辰");
    expect(dna.openingFormula).not.toContain("苏清雪");
    expect(dna.sentenceRhythm).not.toContain("叶辰");
    expect(dna.antiLiteraryBans).not.toContain("叶辰的宿命");
    expect(dna.antiLiteraryBans).toContain("空气仿佛凝固");
  });

  it("generateStoryBlueprint 生成 6 章黄金三章活蓝图并自动持久化，regenerateChapterBeats 支持超界自动续排后 3 章", async () => {
    const bpJson = {
      suggestedTitle: "退婚当天，我看见权贵破产倒计时",
      commercialSynopsis: "陈默被退婚当天觉醒资产倒计时之眼，开局反手做空豪门。",
      coreSellingPoint: "明牌倒计时信息差打脸",
      goldenFinger: "可见头顶倒霉倒计时与暴雷标价",
      entities: sampleBlueprint().entities,
      plannedChapters: sampleBlueprint().plannedChapters.map((c) => ({
        order: c.order,
        title: c.title.replace(/^第.章\s+/, ""),
        phaseLabel: c.phaseLabel,
        corePayoff: c.corePayoff,
        endingHook: c.endingHook,
        targetChars: 3000,
        beats: c.beats.map(({ phase, title, actionSummary, targetChars }) => ({ phase, title, actionSummary, targetChars })),
      })),
    };
    const extendJson = {
      chapters: [7, 8, 9].map((order) => ({
        order,
        title: `新地图第${order}幕`,
        phaseLabel: "二卷开启",
        corePayoff: `第${order}章反杀爽点`,
        endingHook: `第${order}章强钩子`,
        targetChars: 3000,
        beats: sampleBlueprint().plannedChapters[0]!.beats.map(({ phase, title, actionSummary, targetChars }) => ({
          phase, title, actionSummary, targetChars,
        })),
      })),
    };
    const { session } = setupSession([JSON.stringify(bpJson), JSON.stringify(extendJson)]);
    const generated = await session.generateStoryBlueprint({
      idea: "被退婚的修表学徒看见未婚妻家族破产倒计时",
      channel: "urban_hook",
      profileId: "compatible-1",
    });
    expect(generated.plannedChapters).toHaveLength(6);
    expect(generated.plannedChapters[0]!.title.startsWith("第一章 ")).toBe(true);
    expect(session.getBlueprint()?.suggestedTitle).toBe("退婚当天，我看见权贵破产倒计时");

    const extended = await session.regenerateChapterBeats({ order: 7, profileId: "compatible-1" });
    expect(extended.plannedChapters).toHaveLength(9);
    expect(extended.plannedChapters[6]!.order).toBe(7);
  });

  it("draftChapterByBeats 自动跑 2-Pass + 不足 75% 触发 Pass 3 保底，受限视角下绝不外泄 secretTrumpCard 与私有事实", async () => {
    const chunk1 = "退婚书甩在玻璃柜台上，周明远冷哼着逼陈默签字，周围看客哄笑一团，陈默擦了擦螺丝刀反问他敢不敢赌七十二小时。".repeat(22);
    const chunk2 = "“你一个修表的也配谈赌局？”周明远把支票甩到地上，谁知手机突然疯狂震动，银行风控电话当场打爆，全场瞬间安静。".repeat(16);
    const chunk3 = "就在周明远脸色煞白准备抢回退婚书时，门外急刹停下三辆黑色迈巴赫，下来的人当众朝陈默鞠了一躬：“少爷，周氏的债全收齐了。”".repeat(14)
      + "\n\n话音未落，屏幕啪地断电黑屏，角落里那个年轻人的座位已经空了。";

    const { session, chId, prompts } = setupSession([chunk1, chunk2, chunk3], { restrictedPov: true });
    const bp = sampleBlueprint();
    session.saveBlueprint(bp);
    const plan: ChapterBeatPlan = { ...bp.plannedChapters[0]!, chapterId: chId };

    const stages: string[] = [];
    const result = await session.draftChapterByBeats({
      chapterId: chId,
      order: 1,
      beatPlan: plan,
      targetChars: 3000,
      profileId: "compatible-1",
      onProgress: (p) => { stages.push(p.stage); },
    });

    // Pass1(~1188) + Pass2(~912) = ~2100 < 2250(75%), 应触发 Pass 3 保底补足至 ~3000 字；结尾已是强钩子不触发回炉
    expect(prompts).toHaveLength(3);
    expect(stages).toContain("pass1");
    expect(stages).toContain("pass2");
    expect(stages).toContain("pass3");
    expect(stages).not.toContain("reforging_hook");
    expect(result.wordCount).toBeGreaterThanOrEqual(2400);
    expect(result.candidate.target.kind).toBe("chapter");

    // 核验上下半场防抢写（Pass 1 不再暴露下半场具体节拍，避免粉红大象越界）与防时光倒流围栏已注入提示词
    expect(prompts[0]!.prompt).toContain("【上半场停笔红线】");
    expect(prompts[0]!.prompt).not.toContain("【下半场保留节拍");
    expect(prompts[0]!.system).toContain("仅撰写本章【上半场（起·承）】");
    expect(prompts[1]!.prompt).toContain("绝对禁止时光倒流重新演一遍");
    // 严格核验受限视角出站零泄底：secretTrumpCard 与 readerFrom: null 事实绝不进入任何一轮提示词
    for (const p of prompts) {
      expect(p.prompt).not.toContain("海外信托密钥");
      expect(p.prompt).not.toContain("暗中收购了周家全部银行坏账");
    }
    const voicePrompt = buildWebNovelVoicePrompt("urban_hook", undefined, 3000);
    expect(voicePrompt).toContain("0 帧冲突直入");
    expect(voicePrompt).toContain("**加粗**");
  });

  it("P0 动态数值与时间演进账本：跨章扣减倒计时上限、过滤旧静态倒计时，且 autoSealAndSyncChapter 自动用 validTo 归档旧槽位", async () => {
    expect(normalizeMutableSlot("破产倒计时")).toBe("倒计时");
    expect(normalizeMutableSlot("基础人设")).toBe("");
    expect(parseCountdownHours("71小时58分")).toBeCloseTo(71 + 58 / 60, 2);
    const hint = computeRemainingCountdownHint("71小时58分", 24);
    expect(hint).toContain("47 小时");
    expect(hint).toContain("严禁原样复读");

    const { repo, session, chId: ch1Id, prompts } = setupSession([]);
    const listing1 = repo.list();
    const volId = listing1.book.volumes[0]!.id;

    // 写入带正文的 3 章
    const ch1Body = "林振邦头顶血红倒计时写着71小时58分，陈默收好表盘转身进了雨幕。";
    const ch1Fresh = writeChapterBody(repo, ch1Id, ch1Body, 2);

    // 建第 2 章（次日推进 24 小时，倒计时变成 47小时58分）
    const ch2Body = "次日深夜，林振邦头顶那行血红倒计时已经缩到了47小时58分，他手里的电话不停震动。";
    const ch2 = repo.createChapter({
      mountId: repo.mountId,
      volumeId: volId,
      title: "第二章 午夜催债",
      saveId: "save-p0-ch2",
      editSeq: 3,
    });
    expect(ch2.status).toBe("saved");
    const ch2Fresh = writeChapterBody(repo, ch2.chapterId, ch2Body, 4);

    const ch3 = repo.createChapter({
      mountId: repo.mountId,
      volumeId: volId,
      title: "第三章 宴会摊牌",
      saveId: "save-p0-ch3",
      editSeq: 5,
    });
    expect(ch3.status).toBe("saved");
    repo.list();

    // 解析封章响应（含 stateUpdates + elapsedHoursEstimate）并校验 quoteVerified
    const seal1 = parseChapterSealResponse(
      JSON.stringify({
        oneLiner: "退婚现场陈默觉醒倒计时之眼，看见林振邦剩71小时58分。",
        sceneBeats: "退婚羞辱；雷击觉醒；撕支票反击",
        storyTimeSpan: "第1日下午16:00至17:00",
        chapterEndState: "第1日下午17:00，修表摊门口",
        elapsedHoursEstimate: 1,
        tensionScore: 8,
        activeCharacters: ["陈默", "林振邦"],
        factProposals: [
          {
            entityName: "林振邦",
            entityKind: "character",
            slot: "破产倒计时",
            text: "林振邦头顶倒计时71小时58分",
            quote: "林振邦头顶血红倒计时写着71小时58分",
          },
        ],
        stateUpdates: [
          {
            subject: "林振邦",
            slot: "破产倒计时",
            category: "countdown",
            value: "71小时58分",
            asOfTime: "第1日下午16:30",
            isCountdown: true,
            quote: "林振邦头顶血红倒计时写着71小时58分",
          },
        ],
        voiceprints: [],
      }),
      ch1Fresh,
      ch1Fresh.body,
      repo.list().entities,
    );
    expect(seal1.stateUpdates?.[0]?.quoteVerified).toBe(true);
    session.store.upsertChapterSeal(seal1);

    const seal2 = parseChapterSealResponse(
      JSON.stringify({
        oneLiner: "次日深夜林氏担保雷将炸，林振邦倒计时已推进24小时。",
        sceneBeats: "夜市打赌；过桥爆雷",
        storyTimeSpan: "第2日白天至午夜",
        chapterEndState: "第2日午夜00:05",
        elapsedHoursEstimate: 24,
        tensionScore: 8,
        activeCharacters: ["陈默", "林振邦"],
        factProposals: [],
        stateUpdates: [
          {
            subject: "林振邦",
            slot: "破产倒计时",
            category: "countdown",
            value: "47小时58分",
            asOfTime: "第2日午夜00:05",
            isCountdown: true,
            quote: "林振邦头顶那行血红倒计时已经缩到了47小时58分",
          },
        ],
        voiceprints: [],
      }),
      ch2Fresh,
      ch2Fresh.body,
      repo.list().entities,
    );
    session.store.upsertChapterSeal(seal2);

    // 验证 autoSealAndSyncChapter 自动给第 1 章的旧“倒计时”事实写入 validTo
    const mockBookClient = {
      read: async (ref: { id: string }) => repo.read(ref),
      saveFact: async (req: Parameters<typeof repo.saveFact>[0]) => repo.saveFact(req),
    };
    await autoSealAndSyncChapter({
      studioClient: { sealChapter: async () => seal1 } as never,
      bookClient: mockBookClient as never,
      listing: repo.list(),
      chapterId: ch1Id,
      profileId: "compatible-1",
    });
    const sync2 = await autoSealAndSyncChapter({
      studioClient: { sealChapter: async () => seal2 } as never,
      bookClient: mockBookClient as never,
      listing: repo.list(),
      chapterId: ch2.chapterId,
      profileId: "compatible-1",
    });
    expect(sync2.syncedCount).toBeGreaterThanOrEqual(1);
    // 回头再次重封第 1 章，严禁把第 2 章的新事实误标 validTo <= validFrom
    await autoSealAndSyncChapter({
      studioClient: { sealChapter: async () => seal1 } as never,
      bookClient: mockBookClient as never,
      listing: repo.list(),
      chapterId: ch1Id,
      profileId: "compatible-1",
    });
    const linEntityEntry = repo.list().entities.find((e) => e.name === "林振邦");
    expect(linEntityEntry).toBeDefined();
    const linDoc = repo.read({ id: linEntityEntry!.id });
    expect(linDoc.kind).toBe("entity");
    if (linDoc.kind === "entity") {
      const archived = linDoc.facts.filter((f) => f.text.includes("71小时58分") && f.validTo !== undefined);
      const active = linDoc.facts.filter((f) => f.text.includes("47小时58分") && f.validTo === undefined);
      expect(archived.length).toBeGreaterThanOrEqual(1);
      expect(active.length).toBeGreaterThanOrEqual(1);
    }

    // 验证 foldMutableStateLedger：若第 2 章未刷新倒计时但推进 24h，应算出剩余上限提示
    const seal2NoCountdown: ChapterSealBundle = { ...seal2, stateUpdates: [] };
    const folded = foldMutableStateLedger(
      [
        { id: ch1Fresh.id, title: ch1Fresh.title, order: 1, fileHashHex: ch1Fresh.fileHashHex },
        { id: ch2Fresh.id, title: ch2Fresh.title, order: 2, fileHashHex: ch2Fresh.fileHashHex },
      ],
      new Map([[ch1Fresh.id, seal1], [ch2Fresh.id, seal2NoCountdown]]),
    );
    expect(folded[0]!.hoursElapsedSinceRecord).toBe(24);

    // 验证第 3 章起草注入【动态数值与倒计时实时账本】包含最新值 47小时58分
    const bp = sampleBlueprint();
    session.saveBlueprint(bp);
    queuedResponses.push(
      "宴会厅灯光骤亮，陈默推门走进去，林振邦站在主桌脸色铁青。".repeat(36),
      "大屏亮起价目表，众人倒吸冷气，电话骤然响起：“周行长，空号了？！”".repeat(36),
    );
    await session.draftChapterByBeats({
      chapterId: ch3.chapterId,
      order: 3,
      beatPlan: { ...bp.plannedChapters[2]!, chapterId: ch3.chapterId },
      targetChars: 3000,
      profileId: "compatible-1",
    });
    expect(prompts[0]!.prompt).toContain("【动态数值与倒计时实时账本");
    expect(prompts[0]!.prompt).toContain("47小时58分");
  });

  it("P1 Pass 1 断点续传 + 平淡收尾自动回炉 + refineDirectorDraft 一键加爽换钩", async () => {
    const pass1Text = "退婚书甩在修表台上，林知夏冷笑连连，全场宾客跟着起哄，陈默只拧紧最后一枚螺丝。".repeat(26);
    const flatPass2 = "陈默当众亮出证据打脸反派，大家惊呆了。".repeat(24)
      + "\n\n事毕之后陈默收起工具回家洗漱一番，倒头钻进被窝沉沉睡去，一夜无话。";
    const reforgedTail = "话音未落，包间大门被人猛地踹开，紧急插播的红底字幕闪过大屏：【新任实控人——】\n\n屏幕啪地断电黑屏，角落里那人的座位已经空了。";
    const boostedHook = "手机骤然震动，屏幕跳出一行血红提示：你的名字也上了今晚清算名单——倒计时00:09:59！";

    // 第 1 次调用：Pass 1 成功，Pass 2 超时失败 → 应锁存 Pass 1 断点并在错误里提示
    const { session, chId, prompts } = setupSession([pass1Text, { failReason: "timeout" }]);
    const bp = sampleBlueprint();
    session.saveBlueprint(bp);
    const plan: ChapterBeatPlan = { ...bp.plannedChapters[0]!, chapterId: chId };

    await expect(
      session.draftChapterByBeats({
        chapterId: chId,
        order: 1,
        beatPlan: plan,
        targetChars: 2400,
        profileId: "compatible-1",
      }),
    ).rejects.toThrow("已安全锁存");
    expect(prompts).toHaveLength(2);

    // 第 2 次重试：直接跳过 Pass 1（resumedFromCheckpoint: true），跑 Pass 2（平淡收尾）→ 自动触发 reforging_hook
    prompts.length = 0;
    queuedResponses.push(flatPass2, reforgedTail);
    const stages: string[] = [];
    const resumed = await session.draftChapterByBeats({
      chapterId: chId,
      order: 1,
      beatPlan: plan,
      targetChars: 2400,
      profileId: "compatible-1",
      onProgress: (p) => { stages.push(p.stage); },
    });
    expect(resumed.resumedFromCheckpoint).toBe(true);
    expect(resumed.autoReforgedHook).toBe(true);
    expect(stages).toContain("reforging_hook");
    expect(resumed.retention.hook.tier).toBe("strong");
    // 跳过 Pass 1 后，仅发出 Pass 2 + 自动回炉 2 次云请求！
    expect(prompts).toHaveLength(2);

    // 一键换钩 refineDirectorDraft 生成 v2 新版本候选
    prompts.length = 0;
    queuedResponses.push(boostedHook);
    const refined = await session.refineDirectorDraft({
      candidateRef: resumed.candidate.ref,
      order: 1,
      beatPlan: plan,
      mode: "sharpen_hook",
      hint: "把危机直指主角自己",
      profileId: "compatible-1",
    });
    expect(refined.candidate.ref.id).toBe(resumed.candidate.ref.id);
    expect(refined.candidate.ref.version).toBe(2);
    expect(refined.candidate.text).toContain("清算名单");
  });

  it("P2 百章 Lorebook 预算裁剪无关背景路人 + 续排注入近 5 章爽点排重表", async () => {
    const { repo, session, chId, prompts } = setupSession([]);
    // 写入 1 个主角 + 40 个无关路人实体，每个附 260 字长设定（总字符 > 11,000，远超 5,500 预算）
    const heroRes = repo.saveFact({
      mountId: repo.mountId,
      entityId: "e_hero",
      expectedFileHash: null,
      newEntity: { name: "陈默", kind: "character", lorebook: { constant: true, priority: 100 } },
      fact: {
        id: "f_hero_1",
        text: "陈默是城南修表铺学徒，能看见倒霉倒计时。",
        validFrom: { chapter: chId, edge: "start" },
        readerFrom: { chapter: chId, edge: "start" },
        knowledge: { learned: [], commonFrom: { chapter: chId, edge: "start" } },
        source: "author",
      },
    });
    expect(heroRes.status).toBe("saved");
    for (let i = 1; i <= 40; i += 1) {
      repo.saveFact({
        mountId: repo.mountId,
        entityId: `e_bg_${i}`,
        expectedFileHash: null,
        newEntity: { name: `远方路人甲${i}号`, kind: "character" },
        fact: {
          id: `f_bg_${i}`,
          text: `远方路人甲${i}号住在千里之外的海岛码头，日常打渔修网，与当前修表铺退婚事件毫无交集。`.repeat(6),
          validFrom: { chapter: chId, edge: "start" },
          readerFrom: { chapter: chId, edge: "start" },
          knowledge: { learned: [], commonFrom: { chapter: chId, edge: "start" } },
          source: "author",
        },
      });
    }
    repo.list();

    const bp: StoryDirectorBlueprint = {
      ...sampleBlueprint(),
      volumeArc: [
        { stageName: "立威破局期", chapterRange: "1-6", mapArena: "城南修表街", bossTarget: "林振邦", escalationGoal: "站稳脚跟" },
        { stageName: "势力反扑期", chapterRange: "7-15", mapArena: "金融中心拍卖行", bossTarget: "沈亦舟", escalationGoal: "升维破圈" },
      ],
      plannedChapters: sampleBlueprint().plannedChapters.map((c) => ({
        ...c,
        arena: `场地${c.order}`,
        payoffArchetype: `打脸套路${c.order}`,
      })),
    };
    session.saveBlueprint(bp);
    queuedResponses.push(
      "退婚书拍在柜台上，陈默低头拧好最后一枚表螺丝。".repeat(36),
      "话音未落，屏幕啪地断电黑屏，角落座位已经空了。".repeat(36),
    );
    await session.draftChapterByBeats({
      chapterId: chId,
      order: 1,
      beatPlan: { ...bp.plannedChapters[0]!, chapterId: chId },
      targetChars: 2400,
      profileId: "compatible-1",
    });
    expect(prompts[0]!.prompt).toContain("陈默是城南修表铺学徒");
    expect(prompts[0]!.prompt).not.toContain("远方路人甲38号");

    // 续排第 7 章必注入【近 5 章已用爽点套路与场地排重表】
    prompts.length = 0;
    queuedResponses.push(
      JSON.stringify({
        chapters: [7, 8, 9].map((order) => ({
          order,
          title: `升维第${order}幕`,
          phaseLabel: "换地图升级",
          arena: "国际拍卖大厅",
          payoffArchetype: "截胡竞价反杀",
          corePayoff: `第${order}章新地图打脸`,
          endingHook: `第${order}章危机钩子`,
          targetChars: 3000,
          beats: bp.plannedChapters[0]!.beats.map(({ phase, title, actionSummary, targetChars }) => ({
            phase, title, actionSummary, targetChars,
          })),
        })),
      }),
    );
    const ext = await session.regenerateChapterBeats({ order: 7, profileId: "compatible-1" });
    expect(ext.plannedChapters).toHaveLength(9);
    expect(prompts[0]!.prompt).toContain("排重");
    expect(prompts[0]!.prompt).toContain("打脸套路6");
  });

  it("P3 半截旧书一键反推蓝图（严格剥离 %% 私密批注）+ 手改漂移检测与顺延调纲", async () => {
    const { repo, session, chId: ch1Id, prompts } = setupSession([]);
    const secretLine = "%% 绝密大纲：其实陈默是幕后总局长亲儿子";
    writeChapterBody(
      repo,
      ch1Id,
      `婚戒砸进修表盘，林知夏当场退婚。\n${secretLine}\n陈默抬头看见她头顶七十二小时倒计时。`,
      2,
    );

    queuedResponses.push(
      JSON.stringify({
        rawIdea: "修表学徒退婚后靠倒计时之眼反杀豪门",
        suggestedTitle: "退婚当天：我靠倒计时掀翻豪门",
        commercialSynopsis: "退婚当天觉醒倒计时之眼。",
        coreSellingPoint: "信息差倒计时打脸",
        goldenFinger: "可见头顶倒霉倒计时",
        titleCandidates: [
          { title: "退婚当天：我靠倒计时掀翻豪门", angleLabel: "直给反差", synopsis: "简介A" },
          { title: "修表摊前读秒，全城大佬慌了", angleLabel: "爽感流", synopsis: "简介B" },
        ],
        volumeArc: [
          { stageName: "立威破局", chapterRange: "1-6", mapArena: "城南街", bossTarget: "林振邦", escalationGoal: "破产反杀" },
        ],
        entities: [{ name: "陈默", kind: "character", roleLabel: "主角", publicSummary: "修表学徒" }],
        recentDraftedChapters: [
          { order: 1, title: "第一章 退婚现场", phaseLabel: "已写", corePayoff: "觉醒外挂", endingHook: "看见72小时倒计时" },
        ],
        nextChapters: [2, 3, 4].map((order) => ({
          order,
          title: `接管续排第${order}章`,
          phaseLabel: "接管续排",
          corePayoff: `第${order}章反杀`,
          endingHook: `第${order}章强钩子`,
          targetChars: 3000,
          beats: sampleBlueprint().plannedChapters[0]!.beats.map(({ phase, title, actionSummary, targetChars }) => ({
            phase, title, actionSummary, targetChars,
          })),
        })),
      }),
    );

    const bootstrapped = await session.bootstrapBlueprintFromManuscript({
      channel: "urban_hook",
      profileId: "compatible-1",
    });
    // 严格校验 %% 私密批注零出站
    expect(prompts[0]!.prompt).not.toContain("幕后总局长亲儿子");
    expect(bootstrapped.plannedChapters.some((c) => c.status === "drafted" && c.chapterId === ch1Id)).toBe(true);
    expect(bootstrapped.plannedChapters.filter((c) => c.status === "planned")).toHaveLength(3);

    // 验证手改漂移检测 + 顺延调纲（已存在最新封章时直接顺延，不修改 drafted 章，仅更新 planned 章并清空 driftNotice）
    const ch1DiskDoc = repo.read({ id: ch1Id });
    const fakeSeal: ChapterSealBundle = {
      chapterId: ch1Id,
      chapterTitle: "第一章 退婚现场",
      fileHashHex: ch1DiskDoc.kind === "chapter" ? ch1DiskDoc.fileHashHex : "a".repeat(64),
      generatedAt: Date.now(),
      oneLiner: "陈默手改后提前揭穿假戒指并把林家告上法庭。",
      sceneBeats: "退婚；揭穿；起诉",
      tensionScore: 8,
      activeCharacters: ["陈默", "林知夏"],
      factProposals: [],
      voiceprints: [],
    };
    session.store.upsertChapterSeal(fakeSeal);
    const drift = detectBlueprintDrift({
      chapterOrder: 1,
      chapterBody: "完全重写的新剧情：陈默直接报警当场查封了林家商铺并带走账本。".repeat(8),
      baselineAdoptedBody: "旧剧情：陈默沉默地看着退婚书没有说话，慢慢收拾桌上的工具。".repeat(8),
      seal: fakeSeal,
      blueprint: bootstrapped,
    });
    expect(drift).not.toBeNull();
    session.saveBlueprint({ ...bootstrapped, driftNotice: drift });

    queuedResponses.push(
      JSON.stringify({
        chapters: [2, 3, 4].map((order) => ({
          order,
          title: `顺延新版第${order}章`,
          phaseLabel: "顺延调整",
          corePayoff: `顺延后第${order}章高潮`,
          endingHook: `顺延后第${order}章钩子`,
          targetChars: 3000,
          beats: sampleBlueprint().plannedChapters[0]!.beats.map(({ phase, title, actionSummary, targetChars }) => ({
            phase, title, actionSummary, targetChars,
          })),
        })),
      }),
    );
    const cascaded = await session.cascadeUpdatePlannedBeats({
      fromOrder: 2,
      driftReason: drift!.reason,
      profileId: "compatible-1",
    });
    expect(cascaded.driftNotice).toBeNull();
    expect(cascaded.plannedChapters.find((c) => c.order === 1)?.status).toBe("drafted");
    expect(cascaded.plannedChapters.find((c) => c.order === 2)?.title).toContain("顺延新版第2章");
  });

  it("P4 双模型分工路由 + 4 套书名重抽 + 独立作者有话说绝不污染 .md 正文", async () => {
    const single = resolveDirectorProfileIds([{ id: "flash-1", configured: true }]);
    expect(single).toEqual({ plannerProfileId: "flash-1", writerProfileId: "flash-1" });

    const dual = resolveDirectorProfileIds(
      [
        { id: "flash-1", configured: true },
        { id: "gpt-pro", configured: true },
        { id: "gemini-dead", configured: false },
      ],
      { plannerProfileId: "gpt-pro", writerProfileId: "flash-1" },
    );
    expect(dual).toEqual({ plannerProfileId: "gpt-pro", writerProfileId: "flash-1" });

    const fallbackInvalid = resolveDirectorProfileIds(
      [{ id: "flash-1", configured: true }],
      { plannerProfileId: "gemini-dead", writerProfileId: "flash-1" },
    );
    expect(fallbackInvalid).toEqual({ plannerProfileId: "flash-1", writerProfileId: "flash-1" });

    const { repo, session, chId } = setupSession([]);
    const originalBody = "婚戒砸进修表盘，陈默报出假戒批次号，全场哄笑声瞬间凝固。";
    const beforeDoc = writeChapterBody(repo, chId, originalBody, 2);
    const bp = sampleBlueprint();
    session.saveBlueprint({
      ...bp,
      plannedChapters: bp.plannedChapters.map((c, idx) => (idx === 0 ? { ...c, chapterId: chId, status: "drafted" as const } : c)),
    });

    queuedResponses.push(
      JSON.stringify({
        titleCandidates: [
          { title: "退婚现场：我报出假戒批次号", angleLabel: "反差打脸", synopsis: "简介1" },
          { title: "全城倒计时：修表匠靠读秒翻盘", angleLabel: "悬念数字", synopsis: "简介2" },
          { title: "七十二小时破产，未婚妻跪求修表", angleLabel: "高燃爽感", synopsis: "简介3" },
          { title: "别急，你头顶只剩十八小时了", angleLabel: "口语钩子", synopsis: "简介4" },
        ],
      }),
      JSON.stringify({
        hookAsk: "林家父女还差两分钟一起爆雷，沈少头顶只剩十八小时！下一章夜市直接开盘，各位老板追读点起来！",
        miniTheater: "林知夏：这表真是定制的！\n陈默（推眼镜）：江门小厂 KF2311，拼夕夕包邮九块九。",
      }),
    );

    const rerolled = await session.regenerateTitleCandidates({ profileId: "compatible-1" });
    expect(rerolled.titleCandidates).toHaveLength(4);

    const note = await session.generateChapterAuthorNote({ chapterId: chId, order: 1, profileId: "compatible-1" });
    expect(note.hookAsk).toContain("追读");
    expect(note.miniTheater).toContain("KF2311");
    expect(session.getBlueprint()?.plannedChapters[0]?.authorNote?.hookAsk).toBe(note.hookAsk);

    // 确认 .md 正文原件一字节未动
    const afterDoc = repo.read({ id: chId });
    expect(afterDoc.kind === "chapter" ? afterDoc.body : "").toBe(beforeDoc.body);
    expect(afterDoc.kind === "chapter" ? afterDoc.fileHashHex : "").toBe(beforeDoc.fileHashHex);
  });

  it("深水区收官回归：剥离段中（接续上半场）与孤立右括号、修复 Value 内未转义冒号/逗号引号并自动重试、尾段重铸锚点去重、势力实体类型推断、本地章末手改漂移与顺延保留 chapterId", async () => {
    // 1. 段中元备注与行尾孤立右括号清洗
    const cleaned = cleanProseChunk(
      "表盘上秒针倒跳了一格。\n\n（接续上半场）\n\n他抬起头，正对上林晚晴的眼睛。\n那行血字还悬在她头顶没散。）\n\n（尾段重铸）\n林晚晴脸色唰地白了。",
    );
    expect(cleaned).not.toContain("接续上半场");
    expect(cleaned).not.toContain("尾段重铸");
    expect(cleaned).not.toContain("没散。）");
    expect(cleaned).toContain("那行血字还悬在她头顶没散。");

    // 2. repairJsonStrings 对 Value 内含 `":` 与 `", 中文` 未转义双引号的精准修复
    const brokenJson = '{"title":"破产"72":00倒计时","synopsis":"她冷笑："滚", 他淡定掏出红牌","ok":true}';
    const parsed = JSON.parse(repairJsonStrings(brokenJson)) as { title: string; synopsis: string; ok: boolean };
    expect(parsed.ok).toBe(true);
    expect(parsed.title).toContain("72");
    expect(parsed.synopsis).toContain("滚");

    // 3. generateStoryBlueprint 首轮返回截断/非法 JSON 时自动内部静默重试 1 次成功
    const bpJson = JSON.stringify(sampleBlueprint());
    const { session, prompts } = setupSession([
      '{"suggestedTitle":"截断了一半的坏JSON',
      bpJson,
    ]);
    const recoveredBp = await session.generateStoryBlueprint({
      idea: "退婚现场发现前未婚妻家族倒计时",
      channel: "urban_hook",
      profileId: "compatible-1",
    });
    expect(recoveredBp.suggestedTitle).toBe(sampleBlueprint().suggestedTitle);
    expect(prompts).toHaveLength(2);
    expect(prompts[1]!.prompt).toContain("重要格式纠偏");

    // 4. stitchTailReplacement 当模型回抄 prefix 末尾锚点句时自动截断去重，绝不翻倍
    const prefix = "陈默把收条折好塞进围裙。\n\n林晚晴咬牙上了黑车，车窗忽然摇下来一半。\n\n秒针逆着刻度猛跳三格，表壳里传出一声脆响。";
    const fullOrig = `${prefix}\n\n陈默拍了拍灰起身回家睡觉。`;
    const echoedTail = "秒针逆着刻度猛跳三格，表壳里传出一声脆响。\n\n林晚晴瞳孔骤缩，手机屏上同时弹出三条银行冻结短信：“大小姐，出大事了！”";
    const stitched = stitchTailReplacement(prefix, echoedTail, fullOrig);
    expect(stitched.match(/秒针逆着刻度猛跳三格/gu)?.length).toBe(1);
    expect(stitched).toContain("三条银行冻结短信");
    expect(countWebNovelWords(stitched)).toBeLessThan(countWebNovelWords(fullOrig) + 80);

    // 5. autoSealAndSyncChapter 对“林氏集团”动态状态推断为 organization 并跨章 validTo 归档
    const { repo, session: session2, chId: ch1Id, prompts: prompts2 } = setupSession([]);
    const listing1 = repo.list();
    const volId = listing1.book.volumes[0]!.id;
    const ch1Fresh = writeChapterBody(repo, ch1Id, "林氏集团头顶浮着倒计时72小时，陈默收好收条。", 2);
    const ch2Res = repo.createChapter({
      mountId: repo.mountId,
      volumeId: volId,
      title: "第二章 集团崩盘前夜",
      saveId: "save-org-ch2",
      editSeq: 3,
    });
    expect(ch2Res.status).toBe("saved");
    const ch2LongPrefix = `次日林氏集团头顶倒计时骤降为48小时，${"股民堵在门口吵成一团，保安拉起警戒线维持秩序。".repeat(35)}`;
    const ch2Original = `${ch2LongPrefix}林晚晴冷笑着坐进豪车，约定三天后在海港拍卖会再决高下。`;
    const ch2HandEdited = `${ch2LongPrefix}陈默当场捏碎那枚旧铜表芯，当众宣布今晚零点直接闯进城南林氏老祠堂开箱验账，一分钟都不多等，围观街坊瞬间炸开了锅，老周吓得连手里的热水壶都掉在地上摔了个粉碎！`;
    const ch2Fresh = writeChapterBody(repo, ch2Res.chapterId, ch2HandEdited, 4);

    // 物化第 3 章为空章（模拟点「下一章」后的真实状态）
    const ch3Res = repo.createChapter({
      mountId: repo.mountId,
      volumeId: volId,
      title: "第三章 原拍卖会计划",
      saveId: "save-org-ch3",
      editSeq: 5,
    });
    expect(ch3Res.status).toBe("saved");
    repo.list();

    // 6. 纯本地无 seal 调用 detectBlueprintDrift：仅改写章末 360 字走向即触发偏离提醒
    const bp2 = sampleBlueprint();
    const bpWithCh3Id: StoryDirectorBlueprint = {
      ...bp2,
      plannedChapters: bp2.plannedChapters.map((p) =>
        p.order === 1
          ? { ...p, chapterId: ch1Id, status: "drafted" }
          : p.order === 2
            ? { ...p, chapterId: ch2Res.chapterId, status: "drafted" }
            : p.order === 3
              ? { ...p, chapterId: ch3Res.chapterId, status: "planned" }
              : p,
      ),
    };
    const localTailDrift = detectBlueprintDrift({
      chapterId: ch2Res.chapterId,
      chapterOrder: 2,
      chapterBody: ch2HandEdited,
      baselineAdoptedBody: ch2Original,
      blueprint: bpWithCh3Id,
    });
    expect(localTailDrift).not.toBeNull();
    expect(localTailDrift?.fromChapterId).toBe(ch2Res.chapterId);
    expect(localTailDrift?.fromOrder).toBe(2);

    // 7. cascadeUpdatePlannedBeats 自动重封刚被手改的第 2 章、跳过空第 3 章读取第 2 章手改末尾，并保留第 3 章 chapterId
    session2.saveBlueprint({ ...bpWithCh3Id, driftNotice: localTailDrift });
    queuedResponses.push(
      JSON.stringify({
        oneLiner: "次日林氏集团倒计时降至48小时，陈默当众宣布今晚零点闯城南林氏老祠堂开箱验账。",
        sceneBeats: "倒计时骤降；砸碎表芯；零点闯祠堂宣战",
        storyTimeSpan: "第2日白天至傍晚",
        chapterEndState: "第2日傍晚，修表巷口，陈默宣布今晚零点闯城南林氏老祠堂验账",
        elapsedHoursEstimate: 24,
        tensionScore: 9,
        activeCharacters: ["陈默", "林晚晴"],
        factProposals: [],
        stateUpdates: [
          {
            subject: "林氏集团",
            slot: "破产倒计时",
            category: "countdown",
            value: "48小时",
            asOfTime: "第2日傍晚",
            isCountdown: true,
            quote: "次日林氏集团头顶倒计时骤降为48小时",
          },
        ],
        voiceprints: [],
      }),
      JSON.stringify({
        chapters: [
          {
            order: 3,
            title: "零点闯林氏老祠堂",
            phaseLabel: "顺延高潮",
            arena: "城南林氏老祠堂",
            payoffArchetype: "夜闯开箱翻账",
            corePayoff: "零点强闯祠堂当众揭开假账",
            endingHook: "祠堂暗格里竟藏着另一块带血的怀表",
            targetChars: 3000,
            beats: [
              { phase: "起", title: "零点抵祠堂", actionSummary: "陈默带街坊直抵林氏老祠堂", targetChars: 700 },
              { phase: "承", title: "族老阻拦", actionSummary: "族老调来打手封门威逼", targetChars: 750 },
              { phase: "转", title: "砸锁验账", actionSummary: "当众撬开暗箱抖出真账本", targetChars: 800 },
              { phase: "合", title: "带血怀表", actionSummary: "箱底露出一块刻着陈默生辰的旧怀表", targetChars: 750 },
            ],
          },
          ...[4, 5].map((order) => ({
            order,
            title: `顺延第${order}章`,
            phaseLabel: "顺延高潮",
            arena: `新舞台${order}`,
            payoffArchetype: `新套路${order}`,
            corePayoff: `第${order}章承接老祠堂新线索反击`,
            endingHook: `第${order}章新悬念钩子`,
            targetChars: 3000,
            beats: [
              { phase: "起", title: "入局", actionSummary: "承接上章线索", targetChars: 700 },
              { phase: "承", title: "施压", actionSummary: "对手加码施压", targetChars: 750 },
              { phase: "转", title: "亮牌", actionSummary: "当场反制", targetChars: 800 },
              { phase: "合", title: "钩子", actionSummary: "新变数出现", targetChars: 750 },
            ],
          })),
        ],
      }),
    );
    const cascaded = await session2.cascadeUpdatePlannedBeats({
      fromOrder: 3,
      driftReason: localTailDrift!.reason,
      profileId: "compatible-1",
    });
    expect(prompts2).toHaveLength(2);
    expect(prompts2[1]!.prompt).toContain("最新已写第 2 章");
    expect(prompts2[1]!.prompt).toContain("城南林氏老祠堂开箱验账");
    const updatedCh3 = cascaded.plannedChapters.find((p) => p.order === 3);
    expect(updatedCh3?.chapterId).toBe(ch3Res.chapterId);
    expect(updatedCh3?.title).toContain("祠堂");
    expect(cascaded.driftNotice).toBeNull();

    // 8. 验证手改后未重封（fileHashHex 变化）时：foldMutableStateLedger 仍保留未删原句的状态并剔除已删原句，且 draftChapterByBeats 不漏第 2 章实况
    const staleFold = foldMutableStateLedger(
      [
        {
          id: ch2Res.chapterId,
          title: ch2Fresh.title,
          order: 2,
          fileHashHex: "f".repeat(64),
          publicBody: "次日林氏集团头顶倒计时骤降为48小时，其余段落被作者彻底重写。",
        },
      ],
      new Map([
        [
          ch2Res.chapterId,
          {
            chapterId: ch2Res.chapterId,
            chapterTitle: ch2Fresh.title,
            fileHashHex: ch2Fresh.fileHashHex,
            generatedAt: Date.now(),
            oneLiner: "旧封章",
            sceneBeats: "旧节拍",
            elapsedHoursEstimate: 12,
            tensionScore: 8,
            activeCharacters: ["陈默"],
            factProposals: [],
            stateUpdates: [
              {
                subject: "林氏集团",
                slot: "破产倒计时",
                category: "countdown",
                value: "48小时",
                isCountdown: true,
                quote: "次日林氏集团头顶倒计时骤降为48小时",
                quoteVerified: true,
              },
              {
                subject: "陈默",
                slot: "外债金额",
                category: "asset",
                value: "欠债50万",
                quote: "陈默还欠着50万外债",
                quoteVerified: true,
              },
            ],
            voiceprints: [],
          },
        ],
      ]),
    );
    expect(staleFold.some((s) => s.subject === "林氏集团" && s.latestValue === "48小时")).toBe(true);
    expect(staleFold.some((s) => s.subject === "陈默" && s.latestValue === "欠债50万")).toBe(false);

    // 再次手改第 2 章使封章哈希失配，不重封直接起草第 3 章，核验提示词仍包含第 2 章最新实况
    writeChapterBody(repo, ch2Res.chapterId, `${ch2Fresh.body}\n\n陈默临走前把祠堂铜钥匙拍在老周手里。`, 6);
    queuedResponses.push(
      "零点刚过，城南林氏老祠堂红灯骤亮，陈默推门而入，满堂族老齐刷刷变了脸色。".repeat(38),
      "暗箱撬开的一瞬间，真账本哗啦散满供桌，林兆当场瘫倒在地，箱底竟滚出一块带血怀表！".repeat(38),
    );
    await session2.draftChapterByBeats({
      chapterId: ch3Res.chapterId,
      order: 3,
      beatPlan: updatedCh3!,
      targetChars: 3000,
      profileId: "compatible-1",
    });
    expect(prompts2[2]!.prompt).toContain("（手改后最新实况）");
    expect(prompts2[2]!.prompt).toContain("把祠堂铜钥匙拍在老周手里");

    const ch1Fresh2 = repo.read({ id: ch1Id });
    const ch2Fresh2 = repo.read({ id: ch2Res.chapterId });
    if (ch1Fresh2.kind !== "chapter" || ch2Fresh2.kind !== "chapter") throw new Error("expected chapters");
    const seal1 = parseChapterSealResponse(
      JSON.stringify({
        oneLiner: "林氏集团倒计时72小时。",
        sceneBeats: "退婚；立威",
        storyTimeSpan: "第1日",
        chapterEndState: "第1日傍晚",
        elapsedHoursEstimate: 1,
        tensionScore: 8,
        activeCharacters: ["陈默"],
        factProposals: [],
        stateUpdates: [
          {
            subject: "林氏集团",
            slot: "破产倒计时",
            category: "countdown",
            value: "72小时",
            asOfTime: "第1日",
            isCountdown: true,
            quote: "林氏集团头顶浮着倒计时72小时",
          },
        ],
        voiceprints: [],
      }),
      ch1Fresh2,
      ch1Fresh2.body,
      repo.list().entities,
    );
    const seal2 = parseChapterSealResponse(
      JSON.stringify({
        oneLiner: "次日林氏集团倒计时降至48小时。",
        sceneBeats: "次日风波",
        storyTimeSpan: "第2日",
        chapterEndState: "第2日中午",
        elapsedHoursEstimate: 24,
        tensionScore: 8,
        activeCharacters: ["陈默"],
        factProposals: [],
        stateUpdates: [
          {
            subject: "林氏集团",
            slot: "破产倒计时",
            category: "countdown",
            value: "48小时",
            asOfTime: "第2日",
            isCountdown: true,
            quote: "次日林氏集团头顶倒计时骤降为48小时",
          },
        ],
        voiceprints: [],
      }),
      ch2Fresh2,
      ch2Fresh2.body,
      repo.list().entities,
    );
    const mockBookClient = {
      read: async (ref: { id: string }) => repo.read(ref),
      saveFact: async (req: Parameters<typeof repo.saveFact>[0]) => repo.saveFact(req),
    };
    const sync1 = await autoSealAndSyncChapter({
      studioClient: { sealChapter: async () => seal1 } as never,
      bookClient: mockBookClient as never,
      listing: repo.list(),
      chapterId: ch1Id,
      profileId: "compatible-1",
    });
    expect(sync1.warnings).toEqual([]);
    const sync2 = await autoSealAndSyncChapter({
      studioClient: { sealChapter: async () => seal2 } as never,
      bookClient: mockBookClient as never,
      listing: repo.list(),
      chapterId: ch2Res.chapterId,
      profileId: "compatible-1",
    });
    expect(sync2.warnings).toEqual([]);
    const orgEntry = repo.list().entities.find((e) => e.name === "林氏集团");
    expect(orgEntry).toBeDefined();
    const orgDoc = repo.read({ id: orgEntry!.id });
    expect(orgDoc.kind === "entity").toBe(true);
    if (orgDoc.kind === "entity") {
      expect(orgDoc.entityKind).toBe("organization");
      expect(orgDoc.facts.some((f) => f.text.includes("72小时") && f.validTo !== undefined)).toBe(true);
      expect(orgDoc.facts.some((f) => f.text.includes("48小时") && f.validTo === undefined)).toBe(true);
    }
  });

  it("回归：1->2->1 逆序重封章零冲突、现金与债务不互相吞没、引文失效绝不降级为 author、手改未重封不累计旧耗时", async () => {
    // 1. 现金与债务及不同物品不互相归档
    expect(normalizeMutableSlot("现金余额")).toBe("资金资产");
    expect(normalizeMutableSlot("高利贷债务")).toBe("负债欠款");
    expect(normalizeMutableSlot("持有铜镜")).not.toBe(normalizeMutableSlot("持有当票"));

    // 2. 手改未重封章不累加旧 elapsedHoursEstimate
    const folded = foldMutableStateLedger(
      [
        { id: "c1", title: "一", order: 1, fileHashHex: "a".repeat(64) },
        { id: "c2", title: "二", order: 2, fileHashHex: "new-hash", publicBody: "只是普通对话。" },
      ],
      new Map([
        ["c1", {
          chapterId: "c1", chapterTitle: "一", fileHashHex: "a".repeat(64), generatedAt: 1,
          oneLiner: "x", sceneBeats: "y", tensionScore: 8, activeCharacters: [], factProposals: [], voiceprints: [],
          elapsedHoursEstimate: 0,
          stateUpdates: [{
            id: "s1", subject: "林家", slot: "破产倒计时", category: "countdown",
            value: "72小时", isCountdown: true, quote: "72小时", quoteVerified: true,
          }],
        }],
        ["c2", {
          chapterId: "c2", chapterTitle: "二", fileHashHex: "old-hash", generatedAt: 2,
          oneLiner: "x", sceneBeats: "y", tensionScore: 8, activeCharacters: [], factProposals: [], voiceprints: [],
          elapsedHoursEstimate: 24,
          stateUpdates: [],
        }],
      ]),
    );
    expect(folded[0]!.hoursElapsedSinceRecord).toBe(0);

    // 3. 1 -> 2 -> 1 逆序重封章，同槽位区间保持 [ch1, ch2) 与 [ch2, ∞)，零重复且引文失效跳过
    const dir = makeTempDir("zhibi-director-reseal-");
    const created = createNewBook({ bookDir: path.join(dir, "book"), title: "逆序重封测试" });
    expect(created.ok).toBe(true);
    const swapHelperPath = path.resolve(process.cwd(), "dist/native/rename-swap");
    const repo = mountV1Book(path.join(dir, "book"), {
      recoveryRoot: path.join(dir, "rec"),
      ...(fs.existsSync(swapHelperPath) ? { swapHelperPath } : {}),
    });
    const volId = repo.list().book.volumes[0]!.id;
    const c1 = repo.createChapter({ mountId: repo.mountId, volumeId: volId, title: "第一章", saveId: "r1", editSeq: 1 });
    expect(c1.status).toBe("saved");
    if (c1.status !== "saved") return;
    repo.list();
    const c1Body = "林氏集团还剩72小时就破产。\n%% 隐藏引文";
    writeChapterBody(repo, c1.chapterId, c1Body, 2);
    const c2 = repo.createChapter({ mountId: repo.mountId, volumeId: volId, title: "第二章", saveId: "r2", editSeq: 1 });
    expect(c2.status).toBe("saved");
    if (c2.status !== "saved") return;
    repo.list();
    const c2Body = "林氏集团倒计时缩短到48小时。";
    writeChapterBody(repo, c2.chapterId, c2Body, 2);
    const ch1Fresh = repo.read({ id: c1.chapterId });
    const ch2Fresh = repo.read({ id: c2.chapterId });
    if (ch1Fresh.kind !== "chapter" || ch2Fresh.kind !== "chapter") throw new Error("expected chapters");
    const mockBookClient = {
      read: async (ref: { id: string }) => repo.read(ref),
      saveFact: async (req: Parameters<typeof repo.saveFact>[0]) => repo.saveFact(req),
    };
    const makeSeal = (doc: typeof ch1Fresh, val: string, quote: string) => ({
      chapterId: doc.id, chapterTitle: doc.title, fileHashHex: doc.fileHashHex, generatedAt: Date.now(),
      oneLiner: "摘要", sceneBeats: "节拍", tensionScore: 8, activeCharacters: [], factProposals: [], voiceprints: [],
      stateUpdates: [{
        id: "st", subject: "林氏集团", slot: "破产倒计时", category: "countdown" as const,
        value: val, isCountdown: true, quote, quoteVerified: true,
      }],
    });
    await autoSealAndSyncChapter({ studioClient: { sealChapter: async () => makeSeal(ch1Fresh, "72小时", "林氏集团还剩72小时就破产") } as never, bookClient: mockBookClient as never, listing: repo.list(), chapterId: ch1Fresh.id, profileId: "compatible-1" });
    await autoSealAndSyncChapter({ studioClient: { sealChapter: async () => makeSeal(ch2Fresh, "48小时", "林氏集团倒计时缩短到48小时") } as never, bookClient: mockBookClient as never, listing: repo.list(), chapterId: ch2Fresh.id, profileId: "compatible-1" });
    const resealRes = await autoSealAndSyncChapter({ studioClient: { sealChapter: async () => makeSeal(ch1Fresh, "72小时整", "林氏集团还剩72小时就破产") } as never, bookClient: mockBookClient as never, listing: repo.list(), chapterId: ch1Fresh.id, profileId: "compatible-1" });
    expect(resealRes.warnings).toEqual([]);
    const orgId = repo.list().entities.find((e) => e.name === "林氏集团")!.id;
    const orgDoc = repo.read({ id: orgId });
    if (orgDoc.kind !== "entity") throw new Error("expected entity");
    expect(orgDoc.facts.filter((f) => f.validTo === undefined)).toHaveLength(1);
    const ch1Fact = orgDoc.facts.find((f) => f.validFrom.chapter === ch1Fresh.id)!;
    expect(ch1Fact.validTo?.chapter).toBe(ch2Fresh.id);
    // 引文落入 %% 或被删除时，严禁降级成 source: "author"
    const privateRes = await autoSealAndSyncChapter({ studioClient: { sealChapter: async () => makeSeal(ch1Fresh, "99小时", "隐藏引文") } as never, bookClient: mockBookClient as never, listing: repo.list(), chapterId: ch1Fresh.id, profileId: "compatible-1" });
    expect(privateRes.syncedCount).toBe(0);
    expect(privateRes.warnings.length).toBeGreaterThan(0);
  });

  it("回归：repairJsonStrings 保留字符串内 ,]、stitchTailReplacement 保护首尾呼应短尾段、sceneBeats 数组超长不锁死 StudioStore", () => {
    const fixed = repairJsonStrings('{"text":"保留,]原符号",}');
    expect(JSON.parse(fixed)).toEqual({ text: "保留,]原符号" });

    const prefix = "陈默把那块缺了秒针的旧表放在玻璃柜台上，冷冷盯着门口。" + "雨点敲在铁皮卷帘门上发出急促的闷响。".repeat(35);
    const echoedTail = "陈默把那块缺了秒针的旧表放在玻璃柜台上，突然发现表盘背面渗出了鲜血。";
    const stitched = stitchTailReplacement(prefix, echoedTail, `${prefix}\n\n旧平淡结尾。`);
    expect(stitched.length).toBeGreaterThan(prefix.length);
    expect(stitched).toContain("雨点敲在铁皮卷帘门上");
    expect(stitched).toContain("渗出了鲜血");

    const dir = makeTempDir("zhibi-director-seal-len-");
    const created = createNewBook({ bookDir: path.join(dir, "book"), title: "超长节拍测试" });
    if (!created.ok) throw new Error("create failed");
    const swapHelperPath = path.resolve(process.cwd(), "dist/native/rename-swap");
    const repo = mountV1Book(path.join(dir, "book"), {
      recoveryRoot: path.join(dir, "rec"),
      ...(fs.existsSync(swapHelperPath) ? { swapHelperPath } : {}),
    });
    const volId = repo.list().book.volumes[0]!.id;
    const ch = repo.createChapter({ mountId: repo.mountId, volumeId: volId, title: "一", saveId: "sl1", editSeq: 1 });
    if (ch.status !== "saved") throw new Error("ch failed");
    repo.list();
    const chDoc = repo.read({ id: ch.chapterId });
    if (chDoc.kind !== "chapter") throw new Error("doc failed");
    const longSeal = parseChapterSealResponse(
      JSON.stringify({
        oneLiner: "摘要",
        sceneBeats: Array.from({ length: 16 }, (_, i) => `幕${i}${"详".repeat(380)}`),
        tensionScore: 7,
        activeCharacters: [],
        factProposals: [],
        voiceprints: [],
      }),
      chDoc,
      "正文。",
      [],
    );
    expect(longSeal.sceneBeats.length).toBeLessThanOrEqual(2_500);
    const store1 = new StudioStore(path.join(dir, "studio"), repo.realBookRoot, repo.list().book.id);
    store1.upsertChapterSeal(longSeal);
    const store2 = new StudioStore(path.join(dir, "studio"), repo.realBookRoot, repo.list().book.id);
    expect(store2.listChapterSeals()).toHaveLength(1);
  });

  it("回归：拆书与Pass1->Pass2全链路剥离 %%、无效 chapterId 拒追加、Pass2 空返保断点、接管旧书重排不重复、重复播种幂等", async () => {
    const bp = sampleBlueprint();
    const sparseBp: StoryDirectorBlueprint = {
      ...bp,
      plannedChapters: [5, 6, 7, 8, 9, 10].map((order) => ({
        ...bp.plannedChapters[0]!,
        order,
        title: `第${order}章`,
        status: order <= 7 ? "drafted" : "planned",
      })),
    };
    const reroll8Json = JSON.stringify({
      order: 8,
      title: "重排第八章",
      phaseLabel: "接管续排",
      corePayoff: "新爽点",
      endingHook: "新钩子",
      targetChars: 3000,
      beats: bp.plannedChapters[0]!.beats.map(({ phase, title, actionSummary, targetChars }) => ({
        phase, title, actionSummary, targetChars,
      })),
    });
    const { session: sparseSession } = setupSession([reroll8Json]);
    sparseSession.store.saveBlueprint(sparseBp);
    capturedPrompts.length = 0;
    const afterReroll = await sparseSession.regenerateChapterBeats({ order: 8, twistHint: "改写\n%% 私有暗线勿出站", profileId: "compatible-1" });
    expect(afterReroll.plannedChapters.map((c) => c.order)).toEqual([5, 6, 7, 8, 9, 10]);
    expect(capturedPrompts[0]!.prompt).not.toContain("私有暗线勿出站");

    // 无效 chapterId 必须抛 TARGET_CHANGED 而非静默追加
    const { session: badTargetSession } = setupSession([]);
    await expect(
      badTargetSession.draftChapterByBeats({
        chapterId: "c_nonexistent",
        order: 1,
        beatPlan: bp.plannedChapters[0]!,
        targetChars: 2000,
        profileId: "compatible-1",
      }),
    ).rejects.toMatchObject({ code: "TARGET_CHANGED" });

    // Pass 1 含 %% 不泄入 Pass 2；Pass 2 空返抛错且保留断点
    const pass1WithNote = "%% 内置绝密批注\n" + "林雨棠当众把退婚书甩在陈默脸上，周围街坊纷纷围观指点，冷笑他一辈子只能窝在城中村修表。".repeat(4);
    const { session: passSession } = setupSession([pass1WithNote, "   "]);
    capturedPrompts.length = 0;
    await expect(
      passSession.draftChapterByBeats({
        order: 1,
        beatPlan: { ...bp.plannedChapters[0]!, targetChars: 2000 },
        targetChars: 2000,
        profileId: "compatible-1",
      }),
    ).rejects.toMatchObject({ code: "INVALID_MODEL_OUTPUT" });
    expect(capturedPrompts[1]!.prompt).not.toContain("内置绝密批注");
    expect(Object.keys(passSession.store.current.directorCheckpoints ?? {})).toHaveLength(1);

    // seedBlueprintToBookCodex 重复执行幂等，不产生重复 UUID 事实
    const dir = makeTempDir("zhibi-director-idempotent-");
    const created = createNewBook({ bookDir: path.join(dir, "book"), title: "幂等播种" });
    if (!created.ok) throw new Error("create failed");
    const swapHelperPath = path.resolve(process.cwd(), "dist/native/rename-swap");
    const repo = mountV1Book(path.join(dir, "book"), {
      recoveryRoot: path.join(dir, "rec"),
      ...(fs.existsSync(swapHelperPath) ? { swapHelperPath } : {}),
    });
    const ch = repo.createChapter({ mountId: repo.mountId, volumeId: repo.list().book.volumes[0]!.id, title: "一", saveId: "id1", editSeq: 1 });
    if (ch.status !== "saved") throw new Error("ch failed");
    const mockClient = {
      read: async (ref: { id: string }) => repo.read(ref),
      saveFact: async (req: Parameters<typeof repo.saveFact>[0]) => repo.saveFact(req),
      saveStyle: async (req: Parameters<typeof repo.saveStyle>[0]) => repo.saveStyle(req),
    };
    const r1 = await seedBlueprintToBookCodex({ client: mockClient as never, listing: repo.list(), chapterId: ch.chapterId, blueprint: bp });
    const r2 = await seedBlueprintToBookCodex({ client: mockClient as never, listing: repo.list(), chapterId: ch.chapterId, blueprint: bp });
    expect(r1.seededEntities).toBeGreaterThan(0);
    expect(r2.seededFacts).toBe(0);

    // 整章采纳私密批注保留校验：仅含 %% 批注的章节成章时自动保全原私密行
    const noteCh = repo.createChapter({ mountId: repo.mountId, volumeId: repo.list().book.volumes[0]!.id, title: "二", saveId: "note-ch", editSeq: 1 });
    if (noteCh.status !== "saved") throw new Error("noteCh failed");
    repo.list();
    writeChapterBody(repo, noteCh.chapterId, "%% 仅作者可见的伏笔备忘", 2);
    const { session: noteSession } = setupSession([
      "开篇陈默推开修表铺铁门，迎面撞见林家保镖拦路。".repeat(6),
      "陈默冷笑掏出泛黄借条拍在桌上，全场死寂，手机屏幕突然弹出一条匿名血字短信！".repeat(6),
    ]);
    const noteListing = noteSession.repo.list();
    const noteTargetId = noteListing.chapters[0]!.id;
    writeChapterBody(noteSession.repo, noteTargetId, "%% 仅作者可见的章首秘注", 2);
    const draftedWithNote = await noteSession.draftChapterByBeats({
      chapterId: noteTargetId,
      order: 1,
      beatPlan: { ...bp.plannedChapters[0]!, targetChars: 1500 },
      targetChars: 1500,
      profileId: "compatible-1",
    });
    expect(draftedWithNote.candidate.text).toContain("%% 仅作者可见的章首秘注");
  });

  it("Wave 2 回归：全角缩进 %% 精修保全、旧档重复章序兼容加载、短尾回抄防截断、并发 authorNote 不覆盖 chapterId", async () => {
    const bp = sampleBlueprint();

    // 1. 全角缩进首行 %% 批注在 refineDirectorDraft 后完整保留（含缩进）
    const { session: refineSession } = setupSession([
      "开篇陈默推开修表铺铁门，迎面撞见林家保镖拦路。".repeat(6),
      "陈默冷笑掏出泛黄借条拍在桌上，全场死寂。".repeat(6) + "\n\n屏幕啪地断电黑屏。角落里那个年轻人的座位已经空了。",
      "林雨棠脸色煞白地后退半步，角落里的老人忽然放下茶杯，低声说出陈默早已遗忘的暗号！".repeat(6),
    ]);
    const refineListing = refineSession.repo.list();
    const refineChId = refineListing.chapters[0]!.id;
    writeChapterBody(refineSession.repo, refineChId, "\u3000\u3000%% 全角缩进私密伏笔", 2);
    const drafted = await refineSession.draftChapterByBeats({
      chapterId: refineChId,
      order: 1,
      beatPlan: { ...bp.plannedChapters[0]!, targetChars: 1500 },
      targetChars: 1500,
      profileId: "compatible-1",
    });
    expect(drafted.candidate.text).toContain("\u3000\u3000%% 全角缩进私密伏笔");
    const refined = await refineSession.refineDirectorDraft({
      candidateRef: drafted.candidate.ref,
      order: 1,
      beatPlan: { ...bp.plannedChapters[0]!, targetChars: 1500 },
      mode: "sharpen_hook",
      profileId: "compatible-1",
    });
    expect(refined.candidate.text).toContain("\u3000\u3000%% 全角缩进私密伏笔");

    // 2. stitchTailReplacement 短锚点误命中前半段时不得截断长前文
    const sharedAnchor = "林雨棠站在门口冷笑了一声，目光扫过破旧的修表台";
    const longPrefix = `${sharedAnchor}，周围街坊纷纷低头避让。` + "陈默低头拆解机芯，铜齿轮在台灯下咔哒作响，没有急着开口反驳。".repeat(20);
    const fullOriginal = `${longPrefix}\n\n结尾原来是平淡收场。`;
    const shortEchoTail = `${sharedAnchor}，转身摔门而去。`;
    const stitched = stitchTailReplacement(longPrefix, shortEchoTail, fullOriginal);
    expect(stitched.length).toBeGreaterThan(longPrefix.length);
    expect(stitched).toContain("铜齿轮在台灯下咔哒作响");

    // 3. 旧 workspace.json 含重复 plannedChapters 章序时可安全加载，而 saveBlueprint 仍严格拒绝重复章序
    const legacyDir = makeTempDir("zhibi-legacy-dup-");
    const legacyBook = path.join(legacyDir, "book");
    const legacyCreated = createNewBook({ bookDir: legacyBook, title: "旧档兼容" });
    if (!legacyCreated.ok) throw new Error("create failed");
    const legacyStore = new StudioStore(path.join(legacyDir, "studio"), fs.realpathSync(legacyBook), "legacy-book");
    const dupBp: StoryDirectorBlueprint = {
      ...bp,
      plannedChapters: [bp.plannedChapters[0]!, { ...bp.plannedChapters[0]!, title: "重复第一章" }],
    };
    expect(() => legacyStore.saveBlueprint(dupBp)).toThrow(/重复章序/u);
    const storeFile = (legacyStore as unknown as { file: string }).file;
    fs.mkdirSync(path.dirname(storeFile), { recursive: true });
    fs.writeFileSync(storeFile, JSON.stringify({ version: 1, topics: [], attempts: [], created: [], blueprint: dupBp }));
    const reloadedStore = new StudioStore(path.join(legacyDir, "studio"), fs.realpathSync(legacyBook), "legacy-book");
    expect(reloadedStore.getBlueprint()?.plannedChapters.map((c) => c.order)).toEqual([1]);

    // 4. generateChapterAuthorNote 晚到落盘时不得覆盖期间新绑定的 chapterId 与 status
    const { repo: noteRepo, session: raceSession, chId: noteChId } = setupSession([]);
    writeChapterBody(noteRepo, noteChId, "陈默把泛黄借条拍在桌上，林雨棠脸色一白。".repeat(8), 2);
    raceSession.store.saveBlueprint({
      ...bp,
      plannedChapters: bp.plannedChapters.map((c) =>
        c.order === 1 ? { ...c, chapterId: undefined, status: "planned" as const } : c,
      ),
    });
    let resolveNoteStream!: () => void;
    const noteStarted = new Promise<void>((resolve) => {
      resolveNoteStream = resolve;
    });
    vi.mocked(stream).mockImplementationOnce(async function* (
      _request: ApprovedRequest,
      _profile: BoundProfile,
      _signal?: AbortSignal,
      options?: StreamOptions,
    ): AsyncGenerator<CloudEvent> {
      options?.beforeSend?.();
      resolveNoteStream();
      await new Promise((r) => setTimeout(r, 40));
      const text = JSON.stringify({ hookAsk: "下章反转拉满，求追读！", miniTheater: "陈默：表修好了，账该算了。" });
      yield { type: "delta", text };
      yield {
        type: "round",
        reason: "stop",
        calls: [],
        usage: { inputTokens: 100, outputTokens: text.length, cacheReadTokens: 0, cacheWriteTokens: 0, totalTokens: 100 + text.length },
      };
    });
    const notePromise = raceSession.generateChapterAuthorNote({ chapterId: noteChId, order: 1, profileId: "compatible-1" });
    await noteStarted;
    const midBp = raceSession.store.getBlueprint()!;
    raceSession.store.saveBlueprint({
      ...midBp,
      plannedChapters: midBp.plannedChapters.map((c) =>
        c.order === 1 ? { ...c, chapterId: noteChId, status: "drafted" as const } : c,
      ),
    });
    await notePromise;
    const finalPlan1 = raceSession.store.getBlueprint()!.plannedChapters.find((c) => c.order === 1)!;
    expect(finalPlan1.chapterId).toBe(noteChId);
    expect(finalPlan1.status).toBe("drafted");
    expect(finalPlan1.authorNote?.hookAsk).toContain("求追读");
  });

  it("全项目审计回归：跨视角/闪回/未揭示底牌/精修私有拦截、档案停用再恢复、原子归档与无槽幂等、声纹核验、断点与用量追溯", async () => {
    const bp = sampleBlueprint();
    const secret = "绝密底牌：陈默暗中收购了周家全部银行坏账。";
    const replies = () => [
      "客人放下斗笠问渡船什么时候开。女子把灯拨亮了，往海边指了指。".repeat(55),
      "走到码头尽头，谁也不吭声。帆船慢慢驶进一片浓雾，灯忽然灭了。".repeat(50),
      "老船工惊呼：“水底还有一个人！”".repeat(25),
    ];

    // 1. A1/A2/A3/A4：跨有限视角尾文、下章预告、未选视角 readerFrom:null 底牌、重排已绑定有限视角章均不外发隐藏事实
    {
      const s = setupSession(replies(), { restrictedPov: true });
      writeChapterBody(s.repo, s.chId, `周明远心中默念：${secret}\n%%旁批只留本地`, 2);
      const ch2 = s.repo.createChapter({
        mountId: s.repo.mountId,
        volumeId: s.repo.list().book.volumes[0]!.id,
        title: "第二章 雨",
        saveId: "audit-c2",
        editSeq: 1,
        pov: { mode: "third_limited", entity: "e_chen" },
      });
      expect(ch2.status).toBe("saved");
      if (ch2.status !== "saved") return;
      s.repo.list();
      const bpWithNextSecret: StoryDirectorBlueprint = {
        ...bp,
        plannedChapters: bp.plannedChapters.map((c) => (c.order === 3 ? { ...c, corePayoff: secret } : c)),
      };
      s.session.saveBlueprint(bpWithNextSecret);
      const res = await s.session.draftChapterByBeats({
        chapterId: ch2.chapterId,
        order: 2,
        beatPlan: { ...bpWithNextSecret.plannedChapters[1]!, chapterId: ch2.chapterId },
        targetChars: 3000,
        profileId: "compatible-1",
      });
      const sentBlob = s.prompts.map((p) => `${p.system}\n${p.prompt}`).join("\n");
      expect(sentBlob).not.toContain(secret);
      expect(sentBlob).not.toContain("旁批只留本地");
      // D4：runRecord 记录真实材料与累计用量
      const run = s.session.readTopic(res.topicId).runs.at(-1)!;
      expect(run.materials.length).toBeGreaterThan(0);
      expect(run.usage).not.toBeNull();
      expect(run.usage!.totalTokens).toBeGreaterThan(0);
    }

    // 2. A5：闪回章 worldAsOf 指向首章开头时，绝不携带首章后半段未来正文
    {
      const s = setupSession(replies());
      const futureLine = "第二天黎明时他才从码头乘船离开。";
      writeChapterBody(s.repo, s.chId, `傍晚，他问渡船什么时候开。\n${futureLine}`, 2);
      const flashback = s.repo.createChapter({
        mountId: s.repo.mountId,
        volumeId: s.repo.list().book.volumes[0]!.id,
        title: "第二章 闪回",
        saveId: "audit-fb",
        editSeq: 1,
        worldAsOf: { chapter: s.chId, edge: "start" },
      });
      expect(flashback.status).toBe("saved");
      if (flashback.status !== "saved") return;
      s.repo.list();
      s.session.saveBlueprint(bp);
      await s.session.draftChapterByBeats({
        chapterId: flashback.chapterId,
        order: 2,
        beatPlan: { ...bp.plannedChapters[1]!, chapterId: flashback.chapterId },
        targetChars: 3000,
        profileId: "compatible-1",
      });
      expect(s.prompts.some((p) => p.prompt.includes(futureLine))).toBe(false);
    }

    // 3. A6/E2：旧书接管不外发仅含隐藏事实的未出场角色名，且不把后章揭露身份倒填为第一章首行全员常识
    {
      const s = setupSession([]);
      const hiddenName = "幕后代号薄荷绒布熊";
      const revealLine = "顾言是失散多年的老船工的儿子。";
      writeChapterBody(s.repo, s.chId, "天色昏暗，无人认识这个陌生人。", 2);
      const c2 = s.repo.createChapter({
        mountId: s.repo.mountId,
        volumeId: s.repo.list().book.volumes[0]!.id,
        title: "第二章 揭露",
        saveId: "audit-e2",
        editSeq: 1,
      });
      if (c2.status !== "saved") throw new Error("c2 failed");
      s.repo.list();
      writeChapterBody(s.repo, c2.chapterId, revealLine, 2);
      s.repo.saveFact({
        mountId: s.repo.mountId,
        entityId: "e_hidden_only",
        expectedFileHash: null,
        newEntity: { name: hiddenName, kind: "character" },
        fact: {
          id: "f_hidden_only",
          text: "另一本账的持有人。",
          validFrom: { chapter: s.chId, edge: "start" },
          readerFrom: null,
          knowledge: { learned: [] },
          source: "author",
        },
      });
      queuedResponses.push(
        JSON.stringify({
          ...bp,
          nextChapters: bp.plannedChapters.slice(2, 5),
          entities: [{ name: "顾言", kind: "character", roleLabel: "渡客", publicSummary: revealLine }],
        }),
      );
      const bootstrapped = await s.session.bootstrapBlueprintFromManuscript({
        channel: "urban_hook",
        profileId: "compatible-1",
      });
      expect(s.prompts.some((p) => p.prompt.includes(hiddenName))).toBe(false);
      const seedRes = await seedBlueprintToBookCodex({
        client: {
          read: async (ref: { id: string }) => s.repo.read(ref),
          saveFact: async (req: Parameters<typeof s.repo.saveFact>[0]) => s.repo.saveFact(req),
        } as never,
        listing: s.repo.list(),
        chapterId: s.chId,
        blueprint: bootstrapped,
      });
      expect(seedRes.warnings).toEqual([]);
      const guEntry = s.repo.list().entities.find((e) => e.name === "顾言")!;
      const guDoc = s.repo.read({ id: guEntry.id });
      if (guDoc.kind !== "entity") throw new Error("expected entity");
      const backdated = guDoc.facts.filter(
        (f) => f.text.includes(revealLine) && f.readerFrom?.chapter === s.chId && f.knowledge.commonFrom?.chapter === s.chId,
      );
      expect(backdated).toHaveLength(0);
    }

    // 4. A7/E1：候选末段登记为 readerFrom:null 后精修拦截；已绑定蓝图不被未确认立项覆盖
    {
      const s = setupSession(replies(), { restrictedPov: true });
      const bound = s.session.saveBlueprint({
        ...bp,
        plannedChapters: bp.plannedChapters.map((c, i) => (i === 0 ? { ...c, chapterId: s.chId, status: "drafted" as const } : c)),
      })!;
      const drafted = await s.session.draftChapterByBeats({
        chapterId: s.chId,
        order: 1,
        beatPlan: bound.plannedChapters[0]!,
        targetChars: 3000,
        profileId: "compatible-1",
      });
      const tailSecret = drafted.candidate.text.trim().slice(-32);
      s.repo.saveFact({
        mountId: s.repo.mountId,
        entityId: "e_priv_tail",
        expectedFileHash: null,
        newEntity: { name: "密信", kind: "item" },
        fact: {
          id: "f_priv_tail",
          text: tailSecret,
          validFrom: { chapter: s.chId, edge: "start" },
          readerFrom: null,
          knowledge: { learned: [] },
          source: "author",
        },
      });
      s.prompts.length = 0;
      await expect(
        s.session.refineDirectorDraft({
          candidateRef: drafted.candidate.ref,
          order: 1,
          beatPlan: bound.plannedChapters[0]!,
          mode: "sharpen_hook",
          profileId: "compatible-1",
        }),
      ).rejects.toMatchObject({ code: "NEEDS_REVIEW" });
      expect(s.prompts).toHaveLength(0);

      queuedResponses.push(JSON.stringify({ ...bp, suggestedTitle: "未确认新方案" }));
      const previewBp = await s.session.generateStoryBlueprint({
        channel: "urban_hook",
        idea: "新的厨师穿越菜谱脑洞",
        profileId: "compatible-1",
      });
      expect(previewBp.suggestedTitle).toBe("未确认新方案");
      const coldStore = new StudioStore(s.storeDir, s.repo.realBookRoot, s.repo.list().book.id);
      expect(coldStore.getBlueprint()?.plannedChapters[0]?.chapterId).toBe(s.chId);
    }

    // 5. C1/C2/C3/C4/F2：无槽重封幂等、原子归档失败不截断旧事实、虚构声纹剔除、受限/内心独知不授 commonFrom
    {
      const s = setupSession([], { restrictedPov: true });
      const innerQuote = "周明远悄悄背下了渡口金库暗号。";
      writeChapterBody(s.repo, s.chId, `${innerQuote}\n渔船停在南岸。`, 2);
      const c2 = s.repo.createChapter({
        mountId: s.repo.mountId,
        volumeId: s.repo.list().book.volumes[0]!.id,
        title: "第二章 移船",
        saveId: "audit-c2-sync",
        editSeq: 1,
        pov: { mode: "third_limited", entity: "e_chen" },
      });
      if (c2.status !== "saved") throw new Error("c2 failed");
      s.repo.list();
      writeChapterBody(s.repo, c2.chapterId, "渔船移到了北岸。", 2);

      const ch1Doc = s.repo.read({ id: s.chId });
      const ch2Doc = s.repo.read({ id: c2.chapterId });
      if (ch1Doc.kind !== "chapter" || ch2Doc.kind !== "chapter") throw new Error("expected chapters");
      const seal1 = parseChapterSealResponse(
        JSON.stringify({
          oneLiner: "摘要",
          sceneBeats: "节拍",
          tensionScore: 6,
          activeCharacters: ["周明远"],
          factProposals: [{ entityName: "周明远", entityKind: "character", text: innerQuote, quote: innerQuote }],
          stateUpdates: [{ subject: "渔船", slot: "位置", category: "location", value: "南岸", isCountdown: false, quote: "渔船停在南岸。" }],
          voiceprints: [{ speaker: "周明远", quote: "根本不存在的捏造台词", styleNote: "冷淡" }],
        }),
        ch1Doc,
        ch1Doc.body,
        s.repo.list().entities,
      );
      // C3：虚构声纹在封章解析期已被过滤
      expect(seal1.voiceprints).toEqual([]);
      const mockBook = {
        read: async (ref: { id: string }) => s.repo.read(ref),
        saveFact: async (req: Parameters<typeof s.repo.saveFact>[0]) => s.repo.saveFact(req),
      };
      await autoSealAndSyncChapter({ studioClient: { sealChapter: async () => seal1 } as never, bookClient: mockBook as never, listing: s.repo.list(), chapterId: s.chId, profileId: "compatible-1" });
      // C1：重复同步同一无槽事实幂等
      await autoSealAndSyncChapter({ studioClient: { sealChapter: async () => seal1 } as never, bookClient: mockBook as never, listing: s.repo.list(), chapterId: s.chId, profileId: "compatible-1" });
      const zhouDoc = s.repo.read({ id: "e_zhou" });
      if (zhouDoc.kind !== "entity") throw new Error("expected entity");
      const innerFacts = zhouDoc.facts.filter((f) => f.text === innerQuote);
      expect(innerFacts).toHaveLength(1);
      expect(innerFacts[0]!.knowledge.commonFrom).toBeUndefined();
      // F2：另一有限视角 e_chen 看不到周明远心里独知的暗号
      const listNow = s.repo.list();
      const v2 = viewAt(
        {
          volumes: listNow.book.volumes,
          chapters: listNow.chapters.map((c) => s.repo.read({ id: c.id })) as never,
          entities: listNow.entities.map((e) => s.repo.read({ id: e.id })) as never,
          diagnostics: listNow.diagnostics,
          privateNotes: [],
        },
        { kind: "position", chapterId: c2.chapterId, offsetU16: 0 },
      );
      expect(v2.kind).toBe("ready");
      if (v2.kind === "ready") {
        expect(v2.facts.map((item) => item.fact.text)).not.toContain(innerQuote);
      }

      // C2：新状态保存前引文被删除触发 source-changed，旧状态 validTo 不得被截断
      const boatId = s.repo.list().entities.find((e) => e.name === "渔船")!.id;
      const boatBefore = s.repo.read({ id: boatId });
      if (boatBefore.kind !== "entity") throw new Error("expected boat");
      const seal2 = parseChapterSealResponse(
        JSON.stringify({
          oneLiner: "摘要",
          sceneBeats: "节拍",
          tensionScore: 6,
          activeCharacters: [],
          factProposals: [],
          stateUpdates: [{ subject: "渔船", slot: "位置", category: "location", value: "北岸", isCountdown: false, quote: "渔船移到了北岸。" }],
          voiceprints: [],
        }),
        ch2Doc,
        ch2Doc.body,
        s.repo.list().entities,
      );
      const c2Sync = await autoSealAndSyncChapter({
        studioClient: { sealChapter: async () => seal2 } as never,
        bookClient: {
          read: async (ref: { id: string }) => s.repo.read(ref),
          saveFact: async (req: Parameters<typeof s.repo.saveFact>[0]) => {
            if (req.fact.text.includes("北岸")) writeChapterBody(s.repo, c2.chapterId, "作者删掉了到岸记录。", 3);
            return s.repo.saveFact(req);
          },
        } as never,
        listing: s.repo.list(),
        chapterId: c2.chapterId,
        profileId: "compatible-1",
      });
      expect(c2Sync.warnings.length).toBeGreaterThan(0);
      const boatAfter = s.repo.read({ id: boatId });
      if (boatAfter.kind !== "entity") throw new Error("expected boat");
      expect(boatAfter.facts).toEqual(boatBefore.facts);
    }

    // 6. D1/D2/D3/F1：跨轮改 %% 不泄入后续轮、档案停用再恢复不复活旧任务、换赛道断点失效而改第4幕仍命中续传
    {
      const s = setupSession(replies());
      const line = "楼上的老太太把纸条折成了七只小船。";
      writeChapterBody(s.repo, s.chId, line, 2);
      const ch2 = s.repo.createChapter({
        mountId: s.repo.mountId,
        volumeId: s.repo.list().book.volumes[0]!.id,
        title: "第二章 续",
        saveId: "audit-d1",
        editSeq: 1,
      });
      if (ch2.status !== "saved") throw new Error("ch2 failed");
      s.repo.list();
      s.session.saveBlueprint(bp);
      let mutated = false;
      await s.session.draftChapterByBeats({
        chapterId: ch2.chapterId,
        order: 2,
        beatPlan: { ...bp.plannedChapters[1]!, chapterId: ch2.chapterId },
        targetChars: 3000,
        profileId: "compatible-1",
        onProgress: (ev) => {
          if (ev.stage === "pass1" && s.prompts.length === 1 && !mutated) {
            writeChapterBody(s.repo, s.chId, `%% ${line}\n天快亮了。`, 3);
            mutated = true;
          }
        },
      });
      expect(mutated).toBe(true);
      expect(s.prompts[0]!.prompt).toContain(line);
      expect(s.prompts.slice(1).some((p) => p.prompt.includes(line))).toBe(false);
    }
    {
      const s = setupSession(replies());
      const storage = {
        encryptString: (plain: string) => Buffer.concat([Buffer.from("ENC:"), Buffer.from(Buffer.from(plain, "utf8").toString("base64"), "utf8")]),
        decryptString: (cipher: Buffer) => Buffer.from(cipher.subarray(4).toString("utf8"), "base64").toString("utf8"),
        isEncryptionAvailable: () => true,
        getSelectedStorageBackend: () => "gnome_libsecret" as const,
      };
      const pStore = new ProfileStore(makeTempDir("zhibi-d2-prof-"), storage, "darwin");
      expect(pStore.add({
        kind: "compatible",
        baseUrl: "https://example.invalid/v1",
        model: "mock-model",
        apiKey: "sk-fictional-test-only-0000",
        contextWindow: 64000,
        maxOutputTokens: 8192,
        alias: "主线",
      }).ok).toBe(true);
      const guard = new ProfileResolutionGuard({
        timeoutMs: 2_000,
        postRequest(req: ResolveProfileRequest) {
          const out = pStore.resolve(req.profileId);
          const profile = out.profile !== null && out.profile.id === req.profileId ? out.profile : null;
          const resp: ResolveProfileResponse = {
            type: "profile_resolved",
            reqId: req.reqId,
            profile,
            ...(profile === null ? { reason: out.reason ?? "unavailable" } : {}),
            ...(out.stateVersion !== undefined ? { stateVersion: out.stateVersion } : {}),
            revision: out.revision,
          };
          queueMicrotask(() => guard.handleResolved(resp));
        },
      });
      guard.setActiveMount(s.repo.mountId);
      const gSess = new StudioSession(s.repo, fakeIndex, s.repo.list().book.id, makeTempDir("zhibi-d2-sess-"), async () => null, () => {}, guard);
      gSess.saveBlueprint(bp);
      let toggled = false;
      await expect(
        gSess.draftChapterByBeats({
          chapterId: s.chId,
          order: 1,
          beatPlan: { ...bp.plannedChapters[0]!, chapterId: s.chId },
          targetChars: 3000,
          profileId: "compatible-1",
          onProgress: (ev) => {
            if (toggled || s.prompts.length !== 1 || ev.stage !== "pass1") return;
            for (const enabled of [false, true]) {
              const r = pStore.setEnabled({ id: "compatible-1", enabled, expectedRevision: pStore.listForWindow().revision });
              if (!r.ok) throw new Error("toggle failed");
              guard.handleStateChanged({
                type: "profile_state_changed",
                revision: r.snapshot.revision,
                profileId: "compatible-1",
                state: enabled ? "active" : "disabled",
                stateVersion: r.profile.stateVersion,
                change: enabled ? "restored" : "disabled",
              });
            }
            toggled = true;
          },
        }),
      ).rejects.toMatchObject({ code: "PROFILE_REQUIRED" });
      expect(s.prompts).toHaveLength(1);
    }
    {
      const s = setupSession([replies()[0]!, { failReason: "timeout" }]);
      s.session.saveBlueprint(bp);
      const baseInput = {
        chapterId: s.chId,
        order: 1,
        beatPlan: { ...bp.plannedChapters[0]!, chapterId: s.chId },
        targetChars: 3000,
        profileId: "compatible-1",
      };
      await expect(s.session.draftChapterByBeats(baseInput)).rejects.toThrow("已安全锁存");
      // D3：换赛道后断点失效
      s.session.saveBlueprint({ ...bp, channel: "suspense_rules" });
      queuedResponses.push(replies()[0]!, replies()[1]!, replies()[2]!);
      const channelSwitched = await s.session.draftChapterByBeats(baseInput);
      expect(channelSwitched.resumedFromCheckpoint).toBe(false);

      // F1：仅修改第 4 幕（后半场）仍合法命中前半场断点
      queuedResponses.push(replies()[0]!, { failReason: "timeout" });
      await expect(s.session.draftChapterByBeats(baseInput)).rejects.toThrow("已安全锁存");
      queuedResponses.push(replies()[1]!, replies()[2]!);
      const editedBeat4 = await s.session.draftChapterByBeats({
        ...baseInput,
        beatPlan: {
          ...baseInput.beatPlan,
          beats: baseInput.beatPlan.beats.map((b) => (b.phase === "合" ? { ...b, actionSummary: "钟楼倒了" } : b)),
        },
      });
      expect(editedBeat4.resumedFromCheckpoint).toBe(true);
    }
  });
});

describe("总导演主航道界面与书架非空文件夹一键救援 SSR 契约", () => {
  it("BookShelf 在 disallowed_existing_entries 时渲染一键子目录救援按钮 shelf-auto-subfolder-btn", () => {
    const err = formatCreateRejection({
      code: "disallowed_existing_entries",
      bookDir: "/Users/demo/Desktop",
      offendingEntries: ["notes.txt"],
      message: "已有其他内容",
    });
    const html = renderToStaticMarkup(
      createElement(BookShelf, {
        home: true,
        books: [],
        directory: "/Users/demo/Desktop",
        title: "爆款新书",
        busy: false,
        error: err,
        onDirectory: () => {},
        onTitle: () => {},
        onPick: () => {},
        onOpen: () => {},
        onCreate: () => {},
        onAutoSubfolderCreate: () => {},
      }),
    );
    expect(html).toContain('data-testid="hero-channel-chip"');
    expect(html).toContain('data-testid="shelf-auto-subfolder-btn"');

    // 已开书时的「切换或新建」抽屉（home: false）同样保留「导入旧稿」入口
    const drawerHtml = renderToStaticMarkup(
      createElement(BookShelf, {
        home: false,
        books: [],
        directory: "/Users/demo/Desktop",
        title: "爆款新书",
        busy: false,
        error: null,
        onDirectory: () => {},
        onTitle: () => {},
        onPick: () => {},
        onOpen: () => {},
        onCreate: () => {},
        onImportManuscript: () => {},
        onDismiss: () => {},
      }),
    );
    expect(drawerHtml).toContain('data-testid="import-manuscript-btn"');

    // 接缝后隔段重复的系统/热搜框自动去重 + 陌生警告短信钩子识别为强钩子
    const boxed = "【第三天23:47，醉驾撞人案地点由西城区改为北环高架辅道，顶包人已被更换。】";
    const stitchedBox = stitchProsePasses(`前文段落。\n\n${boxed}`, `他刚跨上电瓶车，手机又是一震。\n\n${boxed}\n\n地点换了。`);
    expect(stitchedBox.split(boxed).length - 1).toBe(1);
    const smsRetention = analyzeNarrativeRetention(
      "他把手机往兜里一塞，车头拐向夜市外头那条黑路。刚驶出去十来米，车把上手机又震了，是一条陌生号码发来的短信：\n\n「今晚仓库，别回家。」",
      { isOpeningChapter: false },
    );
    expect(smsRetention.hook.tier).toBe("strong");
  });

  it("DirectorWorkbench 完整渲染立项舱、4幕分场卡与已成章单行验收条", () => {
    const bp = sampleBlueprint();
    const fakeStudioClient = {
      listTopics: async () => [],
      readTopic: async () => { throw new Error("unused"); },
      preview: async () => { throw new Error("unused"); },
      editTopic: async () => { throw new Error("unused"); },
      run: async () => ({ runId: "r1" }),
      cancel: async () => ({ accepted: true }),
      sealChapter: async () => { throw new Error("unused"); },
      listChapterSeals: async () => [],
      getBlueprint: async () => bp,
      saveBlueprint: async () => bp,
      deconstructHitSample: async () => { throw new Error("unused"); },
      generateStoryBlueprint: async () => bp,
      regenerateChapterBeats: async () => bp,
      draftChapterByBeats: async () => { throw new Error("unused"); },
      refineDirectorDraft: async () => { throw new Error("unused"); },
      bootstrapBlueprintFromManuscript: async () => bp,
      cascadeUpdatePlannedBeats: async () => bp,
      regenerateTitleCandidates: async () => bp,
      generateChapterAuthorNote: async () => { throw new Error("unused"); },
      onRunEvent: () => () => {},
      onDirectorEvent: () => () => {},
      dispose: () => {},
    };

    const fakeListing = {
      mountId: "m_1",
      bookDir: "/tmp/book",
      realBookRoot: "/tmp/book",
      book: { id: "b_1", title: "测试书", formatVersion: 1 as const, volumes: [{ id: "v_1", title: "第一卷", index: 1 }], foreshadows: [] },
      chapters: [{ id: "ch_1", volumeId: "v_1", volumeTitle: "第一卷", volumeIndex: 1, order: 1, title: "第一章 破局第1幕", relPath: "v_1/001.md", pov: null, styleId: null, hasOrderConflict: false, orderConflictPaths: [] }],
      entities: [],
      styles: { present: false, healthy: true, fileHashHex: null, profiles: [] },
      diagnostics: [],
      pausedChapterIds: [],
      pausedEntityIds: [],
      pausedDuplicateGroups: [],
      pausedEntityGroups: [],
    };
    const fakeBookClient = {} as never;
    const baseProps = {
      studioClient: fakeStudioClient,
      bookClient: fakeBookClient,
      listing: fakeListing,
      profiles: [{ id: "compatible-1", displayName: "DeepSeek Flash", kind: "compatible" as const, baseUrl: "https://api.deepseek.com/v1", modelId: "deepseek-flash", enabled: true, stateVersion: 1, contextWindow: 128000, maxOutputTokens: 8192 }],
      profilesCorrupt: false,
      initialChannel: "urban_hook" as const,
      onChannelChange: () => {},
      onBlueprintChange: () => {},
      onConfigure: () => {},
      onCommitBlueprint: async () => {},
      onAdoptDraft: async () => {},
      onAdvanceNextChapter: async () => {},
      onRetryMemorySync: () => {},
    };

    const setupHtml = renderToStaticMarkup(
      createElement(DirectorWorkbench, {
        ...baseProps,
        mode: "setup",
        blueprint: null,
        initialIdea: "一句话脑洞",
        activeChapter: null,
        memoryStatus: { state: "idle" },
      }),
    );
    expect(setupHtml).toContain('data-testid="director-setup-stage"');
    expect(setupHtml).toContain('data-testid="director-channel-card"');
    expect(setupHtml).toContain('data-testid="director-deconstruct-toggle"');
    expect(setupHtml).toContain('data-testid="director-generate-blueprint"');

    const emptyChapterHtml = renderToStaticMarkup(
      createElement(DirectorWorkbench, {
        ...baseProps,
        mode: "chapter",
        blueprint: bp,
        initialIdea: "",
        activeChapter: { id: "ch_1", order: 1, title: "第一章 破局第1幕", body: "", fileHashHex: "a".repeat(64) },
        memoryStatus: { state: "idle" },
      }),
    );
    expect(emptyChapterHtml).toContain('data-testid="director-chapter-card"');
    expect(emptyChapterHtml).toContain('data-testid="director-draft-chapter"');
    expect(emptyChapterHtml).toContain('data-testid="director-reroll-beats"');

    const draftedChapterHtml = renderToStaticMarkup(
      createElement(DirectorWorkbench, {
        ...baseProps,
        mode: "chapter",
        blueprint: bp,
        initialIdea: "",
        activeChapter: {
          id: "ch_1",
          order: 1,
          title: "第一章 破局第1幕",
          body: "退婚书甩在桌上的瞬间，全场死寂。".repeat(40) + "\n\n屏幕啪地断电黑屏。角落里那个年轻人的座位已经空了。",
          fileHashHex: "b".repeat(64),
        },
        memoryStatus: { state: "synced", chapterId: "ch_1", syncedCount: 3, oneLiner: "陈默当众反制周少" },
      }),
    );
    expect(draftedChapterHtml).toContain('data-testid="director-completed-bar"');
    expect(draftedChapterHtml).toContain('data-testid="director-memory-status"');
    expect(draftedChapterHtml).toContain('data-testid="director-next-chapter"');
    expect(draftedChapterHtml).toContain("强钩子");
    expect(draftedChapterHtml).not.toContain("钩子 · 强钩子");
  });
});
