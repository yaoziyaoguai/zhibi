import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { mountV1Book, startBookIndex, type BookChapterDocument, type BookIndex, type BookQuoteHit } from "@zhibi/book";
import { resolveQuote, type NarrativeToolTurn, type QuoteEvidence } from "@zhibi/narrative";
import {
  exactSpan, type AppendTarget, type OfficialTarget, type StudioCandidate,
  type StudioMessage, type StudioRun, type StudioTaskInput, type StudioTopic,
} from "../src/shared/studio-contract.js";
import { evidenceFromHit, findSource, groundTask, type GroundingInput } from "../src/utility/studio-materials.js";
import { StudioSession } from "../src/utility/studio-session.js";

const scratch: string[] = [];
const openIndexes: BookIndex[] = [];
afterEach(() => {
  for (const idx of openIndexes.splice(0)) idx.close();
  for (const dir of scratch.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

interface ChapterSpec {
  readonly id: string;
  readonly title: string;
  readonly order: number;
  readonly body: string;
  readonly header?: string;
}

interface EntitySpec {
  readonly id: string;
  readonly kind: "character" | "place" | "item";
  readonly name: string;
  readonly yamlExtra?: string;
}

function createBook(chapters: readonly ChapterSpec[], options?: {
  readonly entities?: readonly EntitySpec[];
  readonly find?: BookIndex["find"];
  readonly realIndex?: true;
  readonly stylesYaml?: string;
}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "zhibi-materials-"));
  scratch.push(dir);
  const book = path.join(dir, "book");
  fs.mkdirSync(path.join(book, "manuscript/v1"), { recursive: true });
  fs.writeFileSync(
    path.join(book, "outline.yaml"),
    "format: zhibi-book\nformatVersion: 1\nid: book_materials\ntitle: 取材契约\nvolumes: [{id: v1, title: 卷一}]\nforeshadows: []\n",
  );
  if (options?.stylesYaml !== undefined) {
    fs.writeFileSync(path.join(book, "styles.yaml"), options.stylesYaml);
  }
  for (const chapter of chapters) {
    const extra = chapter.header ? `${chapter.header.trimEnd()}\n` : "";
    fs.writeFileSync(
      path.join(book, `manuscript/v1/${chapter.id}.md`),
      `---\nid: ${chapter.id}\ntitle: ${chapter.title}\norder: ${chapter.order}\n${extra}---\n${chapter.body}`,
    );
  }
  if (options?.entities && options.entities.length > 0) {
    fs.mkdirSync(path.join(book, "codex"), { recursive: true });
    for (const entity of options.entities) {
      const extra = entity.yamlExtra ? `${entity.yamlExtra.trimEnd()}\n` : "";
      fs.writeFileSync(
        path.join(book, `codex/${entity.id}.yaml`),
        `id: ${entity.id}\nkind: ${entity.kind}\nname: ${entity.name}\n${extra}`,
      );
    }
  }
  const repo = mountV1Book(book);
  const index: BookIndex = options?.realIndex
    ? (() => {
        const started = startBookIndex({ bookDir: book, realBookRoot: repo.realBookRoot, bookId: repo.list().book.id });
        openIndexes.push(started);
        return started;
      })()
    : {
        async find(request) {
          if (options?.find) return options.find(request);
          throw new Error(`无卡书不应查索引：${JSON.stringify(request)}`);
        },
        close() {},
        refresh() {},
      };
  const session = new StudioSession(repo, index, "book_materials", path.join(dir, "studio"), async () => null, () => {});
  const topic = session.editTopic({ kind: "create", title: "章节核对" });
  return { dir, book, repo, index, session, topic };
}

async function waitIndexReady(index: BookIndex): Promise<void> {
  await expect.poll(async () => (await index.find({ kind: "status" })).progress.state, { timeout: 5_000 }).toBe("ready");
}

function chaptersOf(repo: ReturnType<typeof mountV1Book>): ReadonlyMap<string, BookChapterDocument> {
  const map = new Map<string, BookChapterDocument>();
  for (const entry of repo.list().chapters) {
    const doc = repo.read({ id: entry.id });
    if (doc.kind === "chapter") map.set(doc.id, doc);
  }
  return map;
}

function officialTarget(repo: ReturnType<typeof mountV1Book>, chapterId: string, patch?: Partial<OfficialTarget>): OfficialTarget {
  const doc = repo.read({ id: chapterId });
  if (doc.kind !== "chapter" || doc.checkoutToken === null) throw new Error(`缺少章节：${chapterId}`);
  return {
    kind: "chapter",
    chapterId: doc.id,
    title: doc.title,
    fileHashHex: doc.fileHashHex,
    checkoutToken: doc.checkoutToken,
    editSessionId: "test-editor",
    editSeq: 0,
    span: null,
    ...patch,
  };
}

function appendTarget(repo: ReturnType<typeof mountV1Book>, previousId: string): AppendTarget {
  const doc = repo.read({ id: previousId });
  if (doc.kind !== "chapter" || doc.checkoutToken === null) throw new Error(`缺少前章：${previousId}`);
  return {
    kind: "append",
    volumeId: "v1",
    volumeTitle: "卷一",
    title: "新章",
    previous: {
      chapterId: doc.id,
      title: doc.title,
      fileHashHex: doc.fileHashHex,
      checkoutToken: doc.checkoutToken,
    },
  };
}

function quoteEvidence(repo: ReturnType<typeof mountV1Book>, chapterId: string, quote: string): QuoteEvidence {
  const doc = repo.read({ id: chapterId });
  if (doc.kind !== "chapter") throw new Error(`缺少章节：${chapterId}`);
  const fromU16 = doc.body.indexOf(quote);
  if (fromU16 < 0) throw new Error(`原文未命中：${quote}`);
  const toU16 = fromU16 + quote.length;
  const { prefix, suffix } = exactSpan(doc.body, fromU16, toU16);
  return {
    ref: { chapter: doc.id, quote, prefix, suffix },
    fileHashHex: doc.fileHashHex,
    range: { fromU16, toU16 },
  };
}

function quoteHit(repo: ReturnType<typeof mountV1Book>, chapterId: string, quote: string): BookQuoteHit {
  const doc = repo.read({ id: chapterId });
  if (doc.kind !== "chapter") throw new Error(`缺少章节：${chapterId}`);
  const ev = quoteEvidence(repo, chapterId, quote);
  return {
    chapterId: doc.id,
    chapterTitle: doc.title,
    fileHashHex: doc.fileHashHex,
    quote: ev.ref.quote,
    prefix: ev.ref.prefix ?? "",
    suffix: ev.ref.suffix ?? "",
    fromU16: ev.range.fromU16,
    toU16: ev.range.toU16,
    needsContext: false,
  };
}

function sourceKey({ ref, fileHashHex, range }: QuoteEvidence): string {
  return `source:${createHash("sha256").update(JSON.stringify([ref.chapter, fileHashHex, range.fromU16, range.toU16, ref.quote])).digest("hex")}`;
}

function baseGroundingInput(task: StudioTaskInput & { readonly lenses: NonNullable<StudioTaskInput["lenses"]> }, patch?: Partial<GroundingInput>): GroundingInput {
  return {
    edits: new Map(),
    privateNotes: [],
    task,
    targetCandidate: null,
    parents: [],
    decisions: [],
    history: null,
    optionMessage: null,
    planning: [],
    premises: [],
    priorPremises: [],
    changedLine: false,
    correction: false,
    opinion: null,
    system: "请根据已核对的正式依据作答。",
    strict: false,
    ...patch,
  };
}

describe("ZB-02 整章讨论阅读位置与全边界隔离", () => {
  it("首章无卡整章讨论带入本章合规原句，拦截私密邻句与本机备注，绝不无条件发全文", async () => {
    const action1 = "老崔把信纸折了两次。";
    const thought = "老崔暗想，自己就是当年伪造电报的人。";
    const concealed = "掌柜背着我收进柜子，在契上盖了个“讫”，把契书夹进账册。";
    const noteMatched = "船夫把桨留在茶寮门外。";
    const action2 = "林婶把铜铃挂在门框上。";
    const { repo, session, topic } = createBook([
      { id: "c1", title: "第一章", order: 1, body: `${action1}${thought}${concealed}${noteMatched}${action2}`, header: "note: 本机章记青鹤" },
    ]);
    const noted = session.editTopic({ kind: "privateNote", topicId: topic.id, expectedRevision: topic.revision, text: "茶寮门外" });
    const target = officialTarget(repo, "c1");
    const preview = await session.preview(topic.id, {
      expectedRevision: noted.revision,
      intent: "discuss",
      instruction: "帮我回顾这一章已经发生的动作。",
      profileId: "offline",
      decisions: [],
      target,
    });
    expect(preview.blocked).toBe(false);
    const texts = preview.materials.map((m) => m.text);
    expect(texts).toContain(action1);
    expect(texts).toContain(action2);
    expect(texts).not.toContain(thought);
    expect(texts).not.toContain(concealed);
    expect(texts).not.toContain(noteMatched);
    expect(texts.join("\n")).not.toContain("本机章记青鹤");
    // 绝不作为整章 task-object 无条件发全文
    expect(preview.materials.some((m) => m.key.startsWith("target-text"))).toBe(false);
  });

  it("受限 POV 首章整章讨论守住视角与未揭示事实边界", async () => {
    const publicLine = "老崔把信纸折了两次。";
    const ownSound = "只有程曦听见暗号是青杏。";
    const otherSound = "只有老崔听见暗号是白芍。";
    const lockedFactLine = "小满把瓷勺倒扣在笼屉边。";
    const { repo, session, topic } = createBook(
      [{
        id: "c1",
        title: "茶寮",
        order: 1,
        header: "pov: { mode: third_limited, entity: e_cheng }",
        body: `${publicLine}${ownSound}${otherSound}${lockedFactLine}`,
      }],
      {
        entities: [
          { id: "e_cheng", kind: "character", name: "程曦" },
          {
            id: "e_cui",
            kind: "character",
            name: "老崔",
            yamlExtra: `facts:
  - id: f_secret
    text: 瓷勺下面藏着密文。
    validFrom: { chapter: c1, edge: start }
    readerFrom: null
    knowledge: { learned: [], commonFrom: { chapter: c1, edge: start } }
    source: { chapter: c1, quote: "${lockedFactLine}" }`,
          },
        ],
        async find() {
          return { progress: { state: "ready", indexed: 1, total: 1 }, notice: null, hits: [] };
        },
      },
    );
    const target = officialTarget(repo, "c1");
    const preview = await session.preview(topic.id, {
      expectedRevision: topic.revision,
      intent: "discuss",
      instruction: "回顾这一章里当前视角看到的细节。",
      profileId: "offline",
      decisions: [],
      target,
    });
    expect(preview.blocked).toBe(false);
    const texts = preview.materials.map((m) => m.text);
    expect(texts).toContain(publicLine);
    expect(texts).toContain(ownSound);
    expect(texts).not.toContain(otherSound);
    expect(texts).not.toContain(lockedFactLine);
    expect(texts.join("\n")).not.toContain("密文");
  });

  it("多章整章讨论带入本章与前章合规句，拦截未来章与回溯时点外原句", async () => {
    const ch1Line = "陆沉把那半块鱼符交到了船夫手里。";
    const ch2Line = "林婶把铜铃挂在门框上。";
    const ch2Thought = "老崔暗想，自己就是当年伪造电报的人。";
    const ch2End = "小满把瓷勺倒扣在笼屉边。";
    const ch3Future = "船夫把桨留在茶寮门外。";
    let hitFuture: BookQuoteHit | null = null;
    const { repo, session, topic } = createBook(
      [
        { id: "c1", title: "第一章", order: 1, body: ch1Line },
        { id: "c2", title: "第二章", order: 2, body: `${ch2Line}${ch2Thought}${ch2End}` },
        { id: "c3", title: "第三章", order: 3, body: ch3Future },
      ],
      {
        entities: [{ id: "e_tea", kind: "place", name: "茶寮" }],
        async find() {
          return { progress: { state: "ready", indexed: 3, total: 3 }, notice: null, hits: hitFuture ? [hitFuture] : [] };
        },
      },
    );
    hitFuture = quoteHit(repo, "c3", ch3Future);
    const c2Target = officialTarget(repo, "c2");
    const preview = await session.preview(topic.id, {
      expectedRevision: topic.revision,
      intent: "discuss",
      instruction: "聊聊茶寮和这一章的发展。",
      profileId: "offline",
      decisions: [],
      target: c2Target,
    });
    expect(preview.blocked).toBe(false);
    const texts = preview.materials.map((m) => m.text);
    expect(texts).toContain(ch1Line);
    expect(texts).toContain(ch2Line);
    expect(texts).toContain(ch2End);
    expect(texts).not.toContain(ch2Thought);
    expect(texts).not.toContain(ch3Future);

    // 显式点名未来章必须被 outside-reader-range 阻断
    const c3Doc = repo.read({ id: "c3" });
    if (c3Doc.kind !== "chapter") throw new Error("缺第三章");
    const blockedFuture = await session.preview(topic.id, {
      expectedRevision: topic.revision,
      intent: "discuss",
      instruction: "核对第三章。",
      profileId: "offline",
      decisions: [],
      target: c2Target,
      sources: [{ chapter: "c3", fileHashHex: c3Doc.fileHashHex, quote: ch3Future }],
    });
    expect(blockedFuture.blocked).toBe(true);
    expect(blockedFuture.notices.join("")).toContain("超出本次读者位置");

    // 若本章声明了回溯 worldAsOf（指向第一章末），则仍受 sceneAt 的故事时点约束：
    // c2 虽在阅读顺序之前，但故事时点晚于 c1 末，仍被 outside-world-range 拦截。
    const ch3Flash = "周砚秋低头解开腰间的绳结。";
    const flash = createBook([
      { id: "c1", title: "第一章", order: 1, body: ch1Line },
      { id: "c2", title: "第二章", order: 2, body: ch2Line },
      { id: "c3", title: "回溯章", order: 3, header: "worldAsOf: { chapter: c1, edge: end }", body: ch3Flash },
    ]);
    const flashPreview = await flash.session.preview(flash.topic.id, {
      expectedRevision: flash.topic.revision,
      intent: "discuss",
      instruction: "回顾这一章回溯场景。",
      profileId: "offline",
      decisions: [],
      target: officialTarget(flash.repo, "c3"),
    });
    expect(flashPreview.blocked).toBe(false);
    const flashTexts = flashPreview.materials.map((m) => m.text);
    expect(flashTexts).toContain(ch3Flash);
    expect(flashTexts).not.toContain(ch2Line);
    const flashC2Doc = flash.repo.read({ id: "c2" });
    if (flashC2Doc.kind !== "chapter") throw new Error("缺第二章");
    const blockedWorld = await flash.session.preview(flash.topic.id, {
      expectedRevision: flash.topic.revision,
      intent: "discuss",
      instruction: "引用第二章。",
      profileId: "offline",
      decisions: [],
      target: officialTarget(flash.repo, "c3"),
      sources: [{ chapter: "c2", fileHashHex: flashC2Doc.fileHashHex, quote: ch2Line }],
    });
    expect(blockedWorld.blocked).toBe(true);
    expect(blockedWorld.notices.join("")).toContain("故事时点");
  });

  it("draft 整章、allowDraft、audition、span、cursor、无目标与盲读全部保持原有阅读界限", async () => {
    const ch1First = "老崔把信纸折了两次。";
    const ch1Second = "林婶把铜铃挂在门框上。";
    const ch2First = "小满把瓷勺倒扣在笼屉边。";
    const ch2Second = "船夫把桨留在茶寮门外。";
    const { repo, session, topic } = createBook([
      { id: "c1", title: "第一章", order: 1, body: `${ch1First}${ch1Second}` },
      { id: "c2", title: "第二章", order: 2, body: `${ch2First}${ch2Second}` },
    ]);
    const c1Doc = repo.read({ id: "c1" });
    const c2Doc = repo.read({ id: "c2" });
    if (c1Doc.kind !== "chapter" || c2Doc.kind !== "chapter") throw new Error("缺章");
    const c1Target = officialTarget(repo, "c1");
    const c2Target = officialTarget(repo, "c2");
    const citeC1 = [{ chapter: "c1", fileHashHex: c1Doc.fileHashHex, quote: ch1First }];

    // 1. 整章 draft：阅读截止仍在上一章末（首章即书首），不能把本章当读者已见材料引用
    const draftBlocked = await session.preview(topic.id, {
      expectedRevision: topic.revision,
      intent: "draft",
      instruction: "重写第一章。",
      profileId: "offline",
      decisions: [],
      target: c1Target,
      sources: citeC1,
    });
    expect(draftBlocked.blocked).toBe(true);
    expect(draftBlocked.notices.join("")).toContain("超出本次读者位置");

    // 2. allowDraft 讨论：保持原 chapter 位置，不提前把本章塞入 context
    const optionReply: StudioMessage = {
      id: "opt-reply",
      role: "assistant",
      text: "给你一个方向。",
      target: c1Target,
      options: [{ id: "o1", title: "开门", consequence: "推进冲突", scenes: ["门边有人跺了跺靴上的雪。"] }],
    };
    const withReply: StudioTopic = { ...topic, messages: [optionReply] };
    session.store.updateTopic(withReply);
    const allowDraftPreview = await session.preview(topic.id, {
      expectedRevision: withReply.revision,
      intent: "discuss",
      allowDraft: true,
      messageId: optionReply.id,
      instruction: "就按这个方向直接写。",
      profileId: "offline",
      decisions: [],
      target: c1Target,
    });
    expect(allowDraftPreview.blocked).toBe(false);
    expect(allowDraftPreview.materials.some((m) => m.text === ch1First)).toBe(false);

    // 3. audition 试写：保持原 chapter 位置，不自动装入本章正句
    const auditionPreview = await session.preview(topic.id, {
      expectedRevision: withReply.revision,
      intent: "discuss",
      audition: true,
      instruction: "试写两种开场。",
      profileId: "offline",
      decisions: [],
      target: c1Target,
    });
    expect(auditionPreview.blocked).toBe(false);
    expect(auditionPreview.materials.some((m) => m.text === ch1First)).toBe(false);

    // 4. span 选区讨论：只把选区作为任务对象，选区之后的句仍在阅读位置之外
    const span = exactSpan(c2Doc.body, 0, ch2First.length);
    const spanTarget = officialTarget(repo, "c2", { span });
    const spanPreview = await session.preview(topic.id, {
      expectedRevision: withReply.revision,
      intent: "discuss",
      instruction: "这段节奏怎么样？",
      profileId: "offline",
      decisions: [],
      target: spanTarget,
    });
    expect(spanPreview.blocked).toBe(false);
    expect(spanPreview.materials.some((m) => m.key.startsWith("target-text") && m.text === ch2First)).toBe(true);
    expect(spanPreview.materials.some((m) => m.text === ch2Second)).toBe(false);
    const spanAfterBlocked = await session.preview(topic.id, {
      expectedRevision: withReply.revision,
      intent: "discuss",
      instruction: "看看后文。",
      profileId: "offline",
      decisions: [],
      target: spanTarget,
      sources: [{ chapter: "c2", fileHashHex: c2Doc.fileHashHex, quote: ch2Second }],
    });
    expect(spanAfterBlocked.blocked).toBe(true);

    // 5. cursor 光标讨论：截止到 cursor，前句可入，后句不可入
    const cursorTarget = officialTarget(repo, "c2", { cursor: ch2First.length });
    const cursorPreview = await session.preview(topic.id, {
      expectedRevision: withReply.revision,
      intent: "discuss",
      instruction: "到这里停一下。",
      profileId: "offline",
      decisions: [],
      target: cursorTarget,
    });
    expect(cursorPreview.blocked).toBe(false);
    expect(cursorPreview.materials.some((m) => m.text === ch2First)).toBe(true);
    expect(cursorPreview.materials.some((m) => m.text === ch2Second)).toBe(false);

    // 6. 无目标讨论（target: null）：不带各章正句
    const targetless = await session.preview(topic.id, {
      expectedRevision: withReply.revision,
      intent: "discuss",
      instruction: "随便聊聊人物动机。",
      profileId: "offline",
      decisions: [],
      target: null,
    });
    expect(targetless.blocked).toBe(false);
    for (const line of [ch1First, ch1Second, ch2First, ch2Second]) {
      expect(targetless.materials.some((m) => m.text === line)).toBe(false);
    }

    // 7. 盲读审稿：不带前章与本章 context，只给指定稿件
    const blindReview = await session.preview(topic.id, {
      expectedRevision: withReply.revision,
      intent: "review",
      reviewMode: "blind",
      instruction: "像读者一样评价。",
      profileId: "offline",
      decisions: [],
      target: c2Target,
    });
    expect(blindReview.blocked).toBe(false);
    expect(blindReview.materials.some((m) => m.text === ch1First)).toBe(false);
    expect(blindReview.materials.some((m) => m.text === ch1Second)).toBe(false);
    expect(blindReview.materials.some((m) => m.key.startsWith("target-text"))).toBe(true);
  });
});

describe("ZB-01 连续性审校、续章与抗短对白挤占", () => {
  it("续章预览保留未发生变化的章尾原句，尊重本机备注和作者移除", async () => {
    const handover = "船夫把缆绳交给了水手。";
    const ending = "闸门还没升起。";
    const { repo, session, topic } = createBook([{
      id: "c1", title: "泊船", order: 1,
      body: handover + "他猜测闸门尚未升起。信号灯还没亮。" + ending,
    }]);
    const noted = session.editTopic({ kind: "privateNote", topicId: topic.id, expectedRevision: topic.revision, text: "信号灯还没亮。" });
    const target = appendTarget(repo, "c1");
    const preview = async (omitted: string[]) => {
      const result = await session.preview(topic.id, {
        expectedRevision: noted.revision, intent: "draft", continuation: true,
        instruction: "继续", profileId: "offline", decisions: [], target, omitted,
      });
      expect(result.blocked).toBe(false);
      return result.materials.filter((m) => m.source?.chapter === "c1");
    };
    const sources = await preview([]);
    expect(sources.map((m) => m.text)).toEqual([handover, ending]);
    const remaining = await preview([sources[1]!.key]);
    expect(remaining.map((m) => m.text)).toEqual([handover]);
  });

  it("前章末尾充满大量纯短对白时，连续性审校与续章均保留中后段交接动作并维持时间先后与上限", async () => {
    const opening = Array.from({ length: 8 }, (_, i) => `门外响了${i + 1}下。`).join("");
    const midHandover = "陆沉把那半块鱼符交到了船夫手里。";
    const lateHandover = "姐姐把表留在柜台，只拿走当票。";
    const hiddenThought = "老崔暗想，自己就是当年伪造电报的人。";
    const dialogues = Array.from({ length: 24 }, (_, i) => `“第${i + 1}句回话。”`).join("");
    const ch1Body = opening + midHandover + hiddenThought + lateHandover + dialogues;
    const ch2Body = "船夫把桨留在茶寮门外。";

    const { repo, session, topic } = createBook([
      { id: "c1", title: "第一章", order: 1, body: ch1Body },
      { id: "c2", title: "第二章", order: 2, body: ch2Body },
    ]);

    // 连续性审校（正式第二章）
    const continuityChapter = await session.preview(topic.id, {
      expectedRevision: topic.revision,
      intent: "review",
      reviewMode: "continuity",
      instruction: "核对鱼符与当票的归属。",
      profileId: "offline",
      decisions: [],
      target: officialTarget(repo, "c2"),
    });
    expect(continuityChapter.blocked).toBe(false);
    const reviewQuotes = continuityChapter.materials.filter((m) => m.source?.chapter === "c1");
    expect(reviewQuotes.map((m) => m.text)).toContain(midHandover);
    expect(reviewQuotes.map((m) => m.text)).toContain(lateHandover);
    expect(reviewQuotes.map((m) => m.text)).not.toContain(hiddenThought);
    expect(reviewQuotes.length).toBeLessThanOrEqual(36);
    const reviewOffsets = reviewQuotes.map((m) => m.sourceOffset!);
    expect(reviewOffsets).toEqual([...reviewOffsets].sort((a, b) => a - b));

    // 连续性审校（卷末候选稿）与续章起草（continuation: true）：单章卷末以 c1 为前章
    const single = createBook([{ id: "c1", title: "第一章", order: 1, body: ch1Body }]);
    const append = appendTarget(single.repo, "c1");
    const candidate: StudioCandidate = {
      ref: { id: "cand", version: 1 },
      target: append,
      title: "次日",
      text: "周砚秋低头解开腰间的绳结。",
      scene: {},
      decisions: [],
      parents: [],
      replacement: null,
      runId: "run1",
      at: 0,
    };
    const run: StudioRun = {
      id: "run1",
      task: {
        id: "t1",
        topicId: single.topic.id,
        expectedRevision: single.topic.revision,
        intent: "draft",
        instruction: "继续。",
        profileId: "offline",
        decisions: [],
        target: append,
      },
      state: "completed",
      phase: "finished",
      materials: [],
      result: candidate.ref,
      opinionIds: [],
      at: 0,
      message: null,
      usage: null,
      preview: "",
    };
    single.session.store.updateTopic({ ...single.topic, candidates: [candidate], runs: [run] });
    const continuityAppend = await single.session.preview(single.topic.id, {
      expectedRevision: single.topic.revision,
      intent: "review",
      reviewMode: "continuity",
      candidate: candidate.ref,
      instruction: "核对前章交接。",
      profileId: "offline",
      decisions: [],
      target: append,
    });
    expect(continuityAppend.blocked).toBe(false);
    expect(continuityAppend.materials.map((m) => m.text)).toContain(midHandover);
    expect(continuityAppend.materials.map((m) => m.text)).toContain(lateHandover);
    expect(continuityAppend.materials.map((m) => m.text)).not.toContain(hiddenThought);

    // 续章起草（continuation: true）
    const continuation = await single.session.preview(single.topic.id, {
      expectedRevision: single.topic.revision,
      intent: "draft",
      continuation: true,
      instruction: "从这里继续。",
      profileId: "offline",
      decisions: [],
      target: append,
    });
    expect(continuation.blocked).toBe(false);
    const contQuotes = continuation.materials.filter((m) => m.source?.chapter === "c1");
    expect(contQuotes.map((m) => m.text)).toContain(midHandover);
    expect(contQuotes.map((m) => m.text)).toContain(lateHandover);
    expect(contQuotes.map((m) => m.text)).not.toContain(hiddenThought);
    expect(contQuotes.length).toBeLessThanOrEqual(36);
    const contOffsets = contQuotes.map((m) => m.sourceOffset!);
    expect(contOffsets).toEqual([...contOffsets].sort((a, b) => a - b));
  });

  it("非扩充模式（如光标位置）同样防止大量纯短对白挤走紧邻的物理动作且守住 12 条上限", async () => {
    const action1 = "陆沉把那半块鱼符交到了船夫手里。";
    const action2 = "姐姐把表留在柜台，只拿走当票。";
    const dialogues = Array.from({ length: 16 }, (_, i) => `“短对白${i + 1}。”`).join("");
    const afterCursor = "船夫把桨留在茶寮门外。";
    const body = `${action1}${action2}${dialogues}${afterCursor}`;
    const { repo, session, topic } = createBook([{ id: "c1", title: "第一章", order: 1, body }]);
    const cursor = body.indexOf(afterCursor);
    const preview = await session.preview(topic.id, {
      expectedRevision: topic.revision,
      intent: "discuss",
      instruction: "检查光标前的推进。",
      profileId: "offline",
      decisions: [],
      target: officialTarget(repo, "c1", { cursor }),
    });
    expect(preview.blocked).toBe(false);
    const quotes = preview.materials.filter((m) => m.source?.chapter === "c1");
    expect(quotes.length).toBeLessThanOrEqual(12);
    expect(quotes.map((m) => m.text)).toContain(action1);
    expect(quotes.map((m) => m.text)).toContain(action2);
    expect(quotes.map((m) => m.text)).not.toContain(afterCursor);
    const offsets = quotes.map((m) => m.sourceOffset!);
    expect(offsets).toEqual([...offsets].sort((a, b) => a - b));
  });
});

describe("工具续轮同等观察补证（strict: true）", () => {
  it("放行合规的跨章/中段工具原句，同时严格拦截作者已移除(omitted)、私密邻句、本机备注、未来章、错 POV、旧哈希与跨句块", async () => {
    const ch1Early = "陆沉把那半块鱼符交到了船夫手里。";
    const ch1Mid = "周砚秋低头解开腰间的绳结。";
    const ch1Thought = "老崔暗想，自己就是当年伪造电报的人。";
    const ch1ExclusiveOther = "只有老崔听见暗号是白芍。";
    const ch1PrivateNoteHit = "小满把瓷勺倒扣在笼屉边。";
    const ch2Omitted = "林婶把铜铃挂在门框上。";
    const ch2Kept = "姐姐把表留在柜台，只拿走当票。";
    const ch3Future = "船夫把桨留在茶寮门外。";

    const { repo, index } = createBook(
      [
        { id: "c1", title: "第一章", order: 1, body: `${ch1Early}${ch1Mid}${ch1Thought}${ch1ExclusiveOther}${ch1PrivateNoteHit}` },
        { id: "c2", title: "第二章", order: 2, header: "pov: { mode: third_limited, entity: e_cheng }", body: `${ch2Omitted}${ch2Kept}` },
        { id: "c3", title: "第三章", order: 3, body: ch3Future },
      ],
      {
        entities: [
          { id: "e_cheng", kind: "character", name: "程曦" },
          { id: "e_cui", kind: "character", name: "老崔" },
        ],
        async find() {
          return { progress: { state: "ready", indexed: 3, total: 3 }, notice: null, hits: [] };
        },
      },
    );

    const evEarly = quoteEvidence(repo, "c1", ch1Early);
    const evMid = quoteEvidence(repo, "c1", ch1Mid);
    const evThought = quoteEvidence(repo, "c1", ch1Thought);
    const evExclusive = quoteEvidence(repo, "c1", ch1ExclusiveOther);
    const evPrivateNote = quoteEvidence(repo, "c1", ch1PrivateNoteHit);
    const evOmitted = quoteEvidence(repo, "c2", ch2Omitted);
    const evKept = quoteEvidence(repo, "c2", ch2Kept);
    const evFuture = quoteEvidence(repo, "c3", ch3Future);
    const evStale: QuoteEvidence = { ...evEarly, fileHashHex: "0".repeat(64) };
    const evMulti = quoteEvidence(repo, "c1", `${ch1Early}${ch1Mid}`);

    // 确认 resolveQuote 行为与单句引用一致
    const c1Doc = repo.read({ id: "c1" });
    if (c1Doc.kind !== "chapter") throw new Error("缺第一章");
    expect(resolveQuote({
      volumes: [{ id: "v1", index: 0 }],
      chapters: [{
        id: "c1", volumeId: "v1", order: 1, body: c1Doc.body, fileHashHex: c1Doc.fileHashHex,
        pov: null, worldAsOf: null, povChanges: [], hasOrderConflict: false,
      }],
      entities: [],
      diagnostics: [],
      privateNotes: [],
    }, evEarly.ref)).not.toBeNull();

    const turns: readonly NarrativeToolTurn[] = [{
      calls: [{ id: "q1", query: "鱼符" }],
      results: [{
        id: "q1",
        sources: [
          { id: "tool:0:q1:0", role: "tool-result", evidence: evEarly },
          { id: "tool:0:q1:1", role: "tool-result", evidence: evMid },
          { id: "tool:0:q1:2", role: "tool-result", evidence: evOmitted },
          { id: "tool:0:q1:3", role: "tool-result", evidence: evThought },
          { id: "tool:0:q1:4", role: "tool-result", evidence: evExclusive },
          { id: "tool:0:q1:5", role: "tool-result", evidence: evPrivateNote },
          { id: "tool:0:q1:6", role: "tool-result", evidence: evFuture },
          { id: "tool:0:q1:7", role: "tool-result", evidence: evStale },
          { id: "tool:0:q1:8", role: "tool-result", evidence: evMulti },
        ],
      }],
    }];

    const task: StudioTaskInput & { readonly lenses: NonNullable<StudioTaskInput["lenses"]> } = {
      expectedRevision: 1,
      intent: "discuss",
      instruction: "核对前两章已发生的交接。",
      profileId: "offline",
      decisions: [],
      lenses: [],
      target: officialTarget(repo, "c2"),
      omitted: [sourceKey(evOmitted)],
      reviewedMaterials: [sourceKey(evKept)],
    };

    const grounded = await groundTask(repo, index, baseGroundingInput(task, {
      strict: true,
      privateNotes: ["瓷勺倒扣"],
      turns,
    }));

    expect(grounded.compileResult.kind).toBe("approved");
    if (grounded.compileResult.kind !== "approved") throw new Error("不应阻断");
    const toolText = grounded.compileResult.request.turns[0]?.results[0]?.text ?? "";
    expect(toolText).toContain(ch1Early);
    expect(toolText).toContain(ch1Mid);
    for (const forbidden of [ch2Omitted, ch1Thought, ch1ExclusiveOther, ch1PrivateNoteHit, ch3Future]) {
      expect(toolText, forbidden).not.toContain(forbidden);
      expect(JSON.stringify(grounded.compileResult.request), forbidden).not.toContain(forbidden);
    }

    const byId = new Map(grounded.compileResult.manifest.map((entry) => [entry.id, entry]));
    expect(byId.get("tool:0:q1:0")).toMatchObject({ state: "included", text: ch1Early });
    expect(byId.get("tool:0:q1:1")).toMatchObject({ state: "included", text: ch1Mid });
    expect(byId.has("tool:0:q1:2")).toBe(false); // 作者已移除的句子在入编前即剥离
    expect(byId.get("tool:0:q1:3")).toMatchObject({ state: "omitted", reason: "unverified-visibility" });
    expect(byId.get("tool:0:q1:4")).toMatchObject({ state: "omitted", reason: "unverified-visibility" });
    expect(byId.get("tool:0:q1:5")).toMatchObject({ state: "omitted", reason: "locked-material" });
    expect(byId.get("tool:0:q1:6")).toMatchObject({ state: "omitted", reason: "outside-reader-range" });
    expect(byId.get("tool:0:q1:7")).toMatchObject({ state: "omitted", reason: "stale-source" });
    expect(byId.get("tool:0:q1:8")).toMatchObject({ state: "omitted", reason: "unverified-visibility" });

    // 盲读审稿仍完全屏蔽工具回合
    const blindGrounded = await groundTask(repo, index, baseGroundingInput({
      ...task,
      intent: "review",
      reviewMode: "blind",
      omitted: [],
      reviewedMaterials: [],
    }, { strict: true, turns }));
    expect(blindGrounded.compileResult.kind).toBe("approved");
    if (blindGrounded.compileResult.kind === "approved") {
      expect(blindGrounded.compileResult.request.turns).toEqual([]);
    }
  });
});

describe("C-02 真实索引单句对齐与段首缩进排除边界", () => {
  it("真实 BookIndex 命中的带引号对白、引号内多句对白与同段右引号后句经对齐后在查据续轮、多词兜底与 relatedMentions 中均正常放行", async () => {
    const factDialogue = "老崔低声说：“铜扣在渡口。”";
    const actionDialogue = "老崔抬头说：“青铜钥匙在码头。”";
    const multiInsideQuotes = "老崔抬头说：“先记账。明早来取。”";
    const quotedPrefix = "“进来吧。”";
    const afterRightQuote = "周叔推门走了进来。";
    const filler = Array.from({ length: 18 }, (_, i) => `雨点敲了窗棂第${i + 1}下。`).join("");
    const ch1Body = `${factDialogue}\n${actionDialogue}\n${multiInsideQuotes}\n${quotedPrefix}${afterRightQuote}\n${filler}`;
    const ch2Body = "小满把瓷勺倒扣在笼屉边。";

    const { repo, index, session, topic } = createBook(
      [
        { id: "c1", title: "第一章", order: 1, body: ch1Body },
        { id: "c2", title: "第二章", order: 2, body: ch2Body },
      ],
      {
        realIndex: true,
        entities: [
          {
            id: "e_cui",
            kind: "character",
            name: "老崔",
            yamlExtra: `facts:
  - id: f_buckle
    text: 老崔说过铜扣在渡口。
    validFrom: { chapter: c1, edge: start }
    readerFrom: { chapter: c1, edge: start }
    knowledge: { learned: [], commonFrom: { chapter: c1, edge: start } }
    source: { chapter: c1, quote: "${factDialogue}" }`,
          },
          { id: "e_zhou", kind: "character", name: "周叔" },
          { id: "e_wharf", kind: "place", name: "码头" },
        ],
      },
    );
    await waitIndexReady(index);

    // 1. 直接验证真实 BookIndex (quoteForSpan) 确实产出截断/带前句右引号的原始命中
    const rawFactHit = (await index.find({ kind: "text", query: "铜扣" })).hits[0]!;
    const rawActionHit = (await index.find({ kind: "text", query: "青铜钥匙" })).hits[0]!;
    const rawMultiFirst = (await index.find({ kind: "text", query: "先记账" })).hits[0]!;
    const rawMultiSecond = (await index.find({ kind: "text", query: "明早来取" })).hits[0]!;
    const rawAfterQuote = (await index.find({ kind: "text", query: "周叔" })).hits[0]!;

    expect(rawFactHit.quote).toBe("老崔低声说：“铜扣在渡口。");
    expect(rawActionHit.quote).toBe("老崔抬头说：“青铜钥匙在码头。");
    expect(rawMultiFirst.quote).toBe("老崔抬头说：“先记账。");
    expect(rawMultiSecond.quote).toBe("明早来取。");
    expect(rawAfterQuote.quote).toBe("”周叔推门走了进来。");

    // 2. 经 findSource(..., chapters) 对齐后返回完整单句
    const chapters = chaptersOf(repo);
    const alignedActionHits = await findSource(index, "青铜钥匙", [], chapters);
    expect(alignedActionHits).toHaveLength(1);
    expect(alignedActionHits[0]!.quote).toBe(actionDialogue);

    const alignedMultiHits = await findSource(index, "明早来取", [], chapters);
    expect(alignedMultiHits).toHaveLength(1);
    expect(alignedMultiHits[0]!.quote).toBe(multiInsideQuotes);

    const alignedAfterHits = await findSource(index, "周叔", [], chapters);
    expect(alignedAfterHits).toHaveLength(1);
    expect(alignedAfterHits[0]!.quote).toBe(afterRightQuote);

    // 3. 即使将真实索引原始未对齐的 evidenceFromHit 直接传入 groundTask turns（strict: true），同样正确对齐并放行
    const baseTask: StudioTaskInput & { readonly lenses: NonNullable<StudioTaskInput["lenses"]> } = {
      expectedRevision: 1,
      intent: "discuss",
      instruction: "核对前章的对白和人物动作。",
      profileId: "offline",
      decisions: [],
      lenses: [],
      target: officialTarget(repo, "c2"),
    };
    const turns: readonly NarrativeToolTurn[] = [{
      calls: [
        { id: "q_fact", query: "铜扣" },
        { id: "q_action", query: "青铜钥匙" },
        { id: "q_multi1", query: "先记账" },
        { id: "q_multi2", query: "明早来取" },
        { id: "q_after", query: "周叔" },
      ],
      results: [
        { id: "q_fact", sources: [{ id: "tool:0:q_fact:0", role: "tool-result", evidence: evidenceFromHit(rawFactHit) }] },
        { id: "q_action", sources: [{ id: "tool:0:q_action:0", role: "tool-result", evidence: evidenceFromHit(rawActionHit) }] },
        { id: "q_multi1", sources: [{ id: "tool:0:q_multi1:0", role: "tool-result", evidence: evidenceFromHit(rawMultiFirst) }] },
        { id: "q_multi2", sources: [{ id: "tool:0:q_multi2:0", role: "tool-result", evidence: evidenceFromHit(rawMultiSecond) }] },
        { id: "q_after", sources: [{ id: "tool:0:q_after:0", role: "tool-result", evidence: evidenceFromHit(rawAfterQuote) }] },
      ],
    }];

    const grounded = await groundTask(repo, index, baseGroundingInput(baseTask, { strict: true, turns }));
    expect(grounded.compileResult.kind).toBe("approved");
    if (grounded.compileResult.kind !== "approved") throw new Error("不应阻断");
    const byId = new Map(grounded.compileResult.manifest.map((entry) => [entry.id, entry]));
    expect(byId.get("tool:0:q_fact:0")).toMatchObject({ state: "included", text: factDialogue });
    expect(byId.get("tool:0:q_action:0")).toMatchObject({ state: "included", text: actionDialogue });
    expect(byId.get("tool:0:q_multi1:0")).toMatchObject({ state: "included", text: multiInsideQuotes });
    expect(byId.get("tool:0:q_multi2:0")).toMatchObject({ state: "included", text: multiInsideQuotes });
    expect(byId.get("tool:0:q_after:0")).toMatchObject({ state: "included", text: afterRightQuote });

    // 4. relatedMentions 经真实索引命中前章带引号句与同段右引号后句，在预览中完整带入
    const preview = await session.preview(topic.id, {
      expectedRevision: topic.revision,
      intent: "discuss",
      instruction: "核对周叔和码头的线索。",
      profileId: "offline",
      decisions: [],
      target: officialTarget(repo, "c2"),
    });
    expect(preview.blocked).toBe(false);
    const previewTexts = preview.materials.map((m) => m.text);
    expect(previewTexts).toContain(actionDialogue);
    expect(previewTexts).toContain(afterRightQuote);

    // 5. findSource 多词拆分兜底对带引号句按对齐后的规范键匹配已获准原句，不失配也不重复
    const multiWordHits = await findSource(index, "青铜钥匙 码头", preview.materials, chapters);
    expect(multiWordHits).toHaveLength(1);
    expect(multiWordHits[0]!.quote).toBe(actionDialogue);

    const multiWordWithSpeaker = await findSource(index, "青铜钥匙 码头 老崔", preview.materials, chapters);
    expect(multiWordWithSpeaker.filter((h) => h.quote === actionDialogue)).toHaveLength(1);
    expect(multiWordWithSpeaker.every((h) => preview.materials.some((m) => m.text === h.quote))).toBe(true);
  });

  it("真实 BookIndex 命中的私密/内心带引号句、非句界任意短片段、跨句块与过期哈希均严格拦截不扩大边界", async () => {
    const secretThought = "老崔暗想：“铜扣在渡口。”";
    const visibleAction = "老崔抬头说：“灯油在柜底。”";
    const nextAction = "周叔推门走了进来。";
    const ch1Body = `${secretThought}\n${visibleAction}${nextAction}`;
    const ch2Body = "小满把瓷勺倒扣在笼屉边。";

    const { repo, index } = createBook(
      [
        { id: "c1", title: "第一章", order: 1, body: ch1Body },
        { id: "c2", title: "第二章", order: 2, body: ch2Body },
      ],
      { realIndex: true },
    );
    await waitIndexReady(index);

    const rawSecretHit = (await index.find({ kind: "text", query: "铜扣" })).hits[0]!;
    expect(rawSecretHit.quote).toBe("老崔暗想：“铜扣在渡口。");

    const evSecret = evidenceFromHit(rawSecretHit);
    const evShortMid = quoteEvidence(repo, "c1", "灯油");
    const evShortLeft = quoteEvidence(repo, "c1", "老崔抬头说");
    const evShortRight = quoteEvidence(repo, "c1", "灯油在柜底。");
    const evMulti = quoteEvidence(repo, "c1", `${visibleAction}${nextAction}`);
    const evStale: QuoteEvidence = { ...evidenceFromHit((await index.find({ kind: "text", query: "灯油" })).hits[0]!), fileHashHex: "0".repeat(64) };

    const turns: readonly NarrativeToolTurn[] = [{
      calls: [{ id: "q1", query: "铜扣" }],
      results: [{
        id: "q1",
        sources: [
          { id: "tool:0:q1:secret", role: "tool-result", evidence: evSecret },
          { id: "tool:0:q1:shortMid", role: "tool-result", evidence: evShortMid },
          { id: "tool:0:q1:shortLeft", role: "tool-result", evidence: evShortLeft },
          { id: "tool:0:q1:shortRight", role: "tool-result", evidence: evShortRight },
          { id: "tool:0:q1:multi", role: "tool-result", evidence: evMulti },
          { id: "tool:0:q1:stale", role: "tool-result", evidence: evStale },
        ],
      }],
    }];

    const task: StudioTaskInput & { readonly lenses: NonNullable<StudioTaskInput["lenses"]> } = {
      expectedRevision: 1,
      intent: "discuss",
      instruction: "核对前章。",
      profileId: "offline",
      decisions: [],
      lenses: [],
      target: officialTarget(repo, "c2"),
    };

    const grounded = await groundTask(repo, index, baseGroundingInput(task, { strict: true, turns }));
    expect(grounded.compileResult.kind).toBe("approved");
    if (grounded.compileResult.kind !== "approved") throw new Error("不应阻断");
    const byId = new Map(grounded.compileResult.manifest.map((entry) => [entry.id, entry]));
    expect(byId.get("tool:0:q1:secret")).toMatchObject({ state: "omitted", reason: "unverified-visibility" });
    expect(byId.get("tool:0:q1:shortMid")).toMatchObject({ state: "omitted", reason: "unverified-visibility" });
    expect(byId.get("tool:0:q1:shortLeft")).toMatchObject({ state: "omitted", reason: "unverified-visibility" });
    expect(byId.get("tool:0:q1:shortRight")).toMatchObject({ state: "omitted", reason: "unverified-visibility" });
    expect(byId.get("tool:0:q1:multi")).toMatchObject({ state: "omitted", reason: "unverified-visibility" });
    expect(byId.get("tool:0:q1:stale")).toMatchObject({ state: "omitted", reason: "stale-source" });
    expect(JSON.stringify(grounded.compileResult.request)).not.toContain("铜扣在渡口");
  });

  it("段首全角缩进变体在双向 omitted 排除下均严密拦截，且预览去重并与 pickup 兼容", async () => {
    const plainLine = "林婶把铜铃挂在门框上。";
    const indentedLine = `　　${plainLine}`;
    const halfIndentedLine = `　${plainLine}`;
    const plainQuoteLine = "老崔抬头说：“铜扣在渡口。”";
    const indentedQuoteLine = `　　${plainQuoteLine}`;
    const keptPlain = "小满把瓷勺倒扣在笼屉边。";
    const keptIndented = `　　${keptPlain}`;
    const ch1Body = `${indentedLine}\n${indentedQuoteLine}\n${keptIndented}`;
    const ch2Body = "船夫把桨留在茶寮门外。";

    const { repo, index, session, topic } = createBook(
      [
        { id: "c1", title: "第一章", order: 1, body: ch1Body },
        { id: "c2", title: "第二章", order: 2, body: ch2Body },
      ],
      {
        realIndex: true,
        entities: [{ id: "e_lin", kind: "character", name: "林婶" }],
        stylesYaml: `profiles:
  - id: s1
    name: 简洁
    directives: [句式简练]
    bannedTerms: []
    examples:
      - chapter: c1
        quote: "${plainLine}"
`,
      },
    );
    await waitIndexReady(index);

    const c1Doc = repo.read({ id: "c1" });
    if (c1Doc.kind !== "chapter") throw new Error("缺第一章");

    const evPlain = quoteEvidence(repo, "c1", plainLine);
    const evIndented = quoteEvidence(repo, "c1", indentedLine);
    const evHalfIndented = quoteEvidence(repo, "c1", halfIndentedLine);
    const evPlainQuote = quoteEvidence(repo, "c1", plainQuoteLine);
    const evKeptPlain = quoteEvidence(repo, "c1", keptPlain);

    expect(sourceKey(evPlain)).not.toBe(sourceKey(evIndented));
    const chapters = chaptersOf(repo);

    // 1. 显式引用无缩进版时，与 tailSentences / relatedMentions 的含缩进版统一使用裁去首尾空白的规范键，自动去重不出现重复卡
    const dedupPreview = await session.preview(topic.id, {
      expectedRevision: topic.revision,
      intent: "discuss",
      instruction: "看看林婶的动作。",
      profileId: "offline",
      decisions: [],
      target: officialTarget(repo, "c2"),
      sources: [{ chapter: "c1", fileHashHex: c1Doc.fileHashHex, quote: plainLine }],
    });
    expect(dedupPreview.blocked).toBe(false);
    const linCards = dedupPreview.materials.filter((m) => m.text.includes("林婶把铜铃挂在门框上。"));
    expect(linCards).toHaveLength(1);
    expect(linCards[0]!.key).toBe(sourceKey(evPlain));
    const keptPreviewCard = dedupPreview.materials.find((m) => m.text === keptIndented);
    expect(keptPreviewCard?.key).toBe(sourceKey(evKeptPlain));

    // 多词兜底时，materials 中为无缩进显式引用而真实索引返回含缩进命中，按同一规范单句键正常匹配
    const indentedMultiHits = await findSource(index, "林婶 铜铃 门框", dedupPreview.materials, chapters);
    expect(indentedMultiHits).toHaveLength(1);
    expect(indentedMultiHits[0]!.quote).toBe(indentedLine);

    // 2. 正向排除：作者排除无缩进版 omitted 后，tailSentences、relatedMentions 与真实索引 find_source 返回的含缩进版（以及含缩进+缺右引号版）全部拦截
    const rawIndentedHit = (await index.find({ kind: "text", query: "铜铃" })).hits[0]!;
    const rawIndentedQuoteHit = (await index.find({ kind: "text", query: "铜扣" })).hits[0]!;
    expect(rawIndentedHit.quote).toBe(indentedLine);
    expect(rawIndentedQuoteHit.quote).toBe("　　老崔抬头说：“铜扣在渡口。");

    const forwardOmitted = [sourceKey(evPlain), sourceKey(evPlainQuote)];
    const forwardPreview = await session.preview(topic.id, {
      expectedRevision: topic.revision,
      intent: "discuss",
      instruction: "核对林婶和前章细节。",
      profileId: "offline",
      decisions: [],
      target: officialTarget(repo, "c2"),
      sources: [{ chapter: "c1", fileHashHex: c1Doc.fileHashHex, quote: plainLine }],
      omitted: forwardOmitted,
    });
    expect(forwardPreview.blocked).toBe(false);
    expect(forwardPreview.materials.some((m) => m.text.includes(plainLine))).toBe(false);
    expect(forwardPreview.materials.some((m) => m.text.includes(plainQuoteLine))).toBe(false);
    expect(forwardPreview.materials.some((m) => m.text === keptIndented)).toBe(true);

    const forwardTurns: readonly NarrativeToolTurn[] = [{
      calls: [
        { id: "q_bell", query: "铜铃" },
        { id: "q_buckle", query: "铜扣" },
      ],
      results: [
        { id: "q_bell", sources: [{ id: "tool:0:q_bell:0", role: "tool-result", evidence: evidenceFromHit(rawIndentedHit) }] },
        { id: "q_buckle", sources: [{ id: "tool:0:q_buckle:0", role: "tool-result", evidence: evidenceFromHit(rawIndentedQuoteHit) }] },
      ],
    }];
    const forwardGrounded = await groundTask(repo, index, baseGroundingInput({
      expectedRevision: 1,
      intent: "discuss",
      instruction: "核对前章。",
      profileId: "offline",
      decisions: [],
      lenses: [],
      target: officialTarget(repo, "c2"),
      omitted: forwardOmitted,
      reviewedMaterials: [sourceKey(evKeptPlain)],
    }, { strict: true, turns: forwardTurns }));
    expect(forwardGrounded.compileResult.kind).toBe("approved");
    if (forwardGrounded.compileResult.kind !== "approved") throw new Error("不应阻断");
    const forwardReqJson = JSON.stringify(forwardGrounded.compileResult.request);
    expect(forwardReqJson).not.toContain("林婶把铜铃挂在门框上");
    expect(forwardReqJson).not.toContain("铜扣在渡口");
    expect(forwardGrounded.compileResult.manifest.some((m) => m.id === "tool:0:q_bell:0")).toBe(false);
    expect(forwardGrounded.compileResult.manifest.some((m) => m.id === "tool:0:q_buckle:0")).toBe(false);

    // 3. 反向排除：作者排除含缩进版 omitted 后，显式 task.sources 无缩进版、style.examples 无缩进版、turns 无缩进/半缩进/含缩进变体全部拦截
    const reverseTurns: readonly NarrativeToolTurn[] = [{
      calls: [{ id: "q_rev", query: "铜铃" }],
      results: [{
        id: "q_rev",
        sources: [
          { id: "tool:0:q_rev:plain", role: "tool-result", evidence: evPlain },
          { id: "tool:0:q_rev:half", role: "tool-result", evidence: evHalfIndented },
          { id: "tool:0:q_rev:full", role: "tool-result", evidence: evIndented },
        ],
      }],
    }];
    const reverseGrounded = await groundTask(repo, index, baseGroundingInput({
      expectedRevision: 1,
      intent: "discuss",
      instruction: "核对前章。",
      profileId: "offline",
      decisions: [],
      lenses: [],
      scene: { styleId: "s1" },
      target: officialTarget(repo, "c2"),
      sources: [{ chapter: "c1", fileHashHex: c1Doc.fileHashHex, quote: plainLine }],
      omitted: [sourceKey(evIndented)],
      reviewedMaterials: [sourceKey(evKeptPlain)],
    }, { strict: true, turns: reverseTurns }));
    expect(reverseGrounded.compileResult.kind).toBe("approved");
    if (reverseGrounded.compileResult.kind !== "approved") throw new Error("不应阻断");
    expect(JSON.stringify(reverseGrounded.compileResult.request)).not.toContain("林婶把铜铃挂在门框上");
    expect(reverseGrounded.preview.materials.some((m) => m.text.includes(plainLine))).toBe(false);

    // 4. pickup 与含缩进 tailSentences 兼容，且排除其无缩进变体时正确拒绝过期/已移除起点
    const single = createBook([{ id: "c1", title: "第一章", order: 1, body: ch1Body }], { realIndex: true });
    await waitIndexReady(single.index);
    const append = appendTarget(single.repo, "c1");
    const handoffPreview = await single.session.preview(single.topic.id, {
      expectedRevision: single.topic.revision,
      intent: "draft",
      continuation: true,
      instruction: "继续写下去。",
      profileId: "offline",
      decisions: [],
      target: append,
    });
    expect(handoffPreview.blocked).toBe(false);
    const keptCard = handoffPreview.materials.find((m) => m.handoff === "tail" && m.text === keptIndented);
    expect(keptCard).toBeDefined();

    const pickedPreview = await single.session.preview(single.topic.id, {
      expectedRevision: single.topic.revision,
      intent: "draft",
      continuation: true,
      pickup: keptCard!.key,
      instruction: "从这句接着写。",
      profileId: "offline",
      decisions: [],
      target: append,
    });
    expect(pickedPreview.blocked).toBe(false);
    expect(pickedPreview.materials.find((m) => m.handoff === "tail")?.key).toBe(keptCard!.key);

    const singleKeptPlain = quoteEvidence(single.repo, "c1", keptPlain);
    const singleKeptIndented = quoteEvidence(single.repo, "c1", keptIndented);
    expect(keptCard!.key).toBe(sourceKey(singleKeptPlain));

    // 兼容旧含缩进 pickup 键
    const legacyPickedPreview = await single.session.preview(single.topic.id, {
      expectedRevision: single.topic.revision,
      intent: "draft",
      continuation: true,
      pickup: sourceKey(singleKeptIndented),
      instruction: "从旧起点键接着写。",
      profileId: "offline",
      decisions: [],
      target: append,
    });
    expect(legacyPickedPreview.blocked).toBe(false);
    expect(legacyPickedPreview.materials.find((m) => m.handoff === "tail")?.key).toBe(keptCard!.key);

    await expect(single.session.preview(single.topic.id, {
      expectedRevision: single.topic.revision,
      intent: "draft",
      continuation: true,
      pickup: keptCard!.key,
      omitted: [sourceKey(singleKeptPlain)],
      instruction: "从这句接着写。",
      profileId: "offline",
      decisions: [],
      target: append,
    })).rejects.toThrow("接续原句已变化或移除");

    await expect(single.session.preview(single.topic.id, {
      expectedRevision: single.topic.revision,
      intent: "draft",
      continuation: true,
      pickup: keptCard!.key,
      omitted: [sourceKey(singleKeptIndented)],
      instruction: "从这句接着写。",
      profileId: "offline",
      decisions: [],
      target: append,
    })).rejects.toThrow("接续原句已变化或移除");
  });
});
