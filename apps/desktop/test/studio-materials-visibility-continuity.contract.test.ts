import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { mountV1Book, startBookIndex, type BookChapterDocument, type BookIndex } from "@zhibi/book";
import type { NarrativeToolTurn } from "@zhibi/narrative";
import { exactSpan, type AppendTarget, type StudioTaskInput } from "../src/shared/studio-contract.js";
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
  readonly stylesYaml?: string;
  readonly realIndex?: true;
}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "zhibi-vis-cont-"));
  scratch.push(dir);
  const book = path.join(dir, "book");
  fs.mkdirSync(path.join(book, "manuscript/v1"), { recursive: true });
  fs.writeFileSync(
    path.join(book, "outline.yaml"),
    "format: zhibi-book\nformatVersion: 1\nid: book_vis_cont\ntitle: 视角续章回归\nvolumes: [{id: v1, title: 卷一}]\nforeshadows: []\n",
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
        async find() {
          return { progress: { state: "ready", indexed: chapters.length, total: chapters.length }, notice: null, hits: [] };
        },
        close() {},
        refresh() {},
      };
  const session = new StudioSession(repo, index, "book_vis_cont", path.join(dir, "studio"), async () => null, () => {});
  const topic = session.editTopic({ kind: "create", title: "续章验证" });
  return { dir, book, repo, index, session, topic };
}

async function waitIndexReady(index: BookIndex): Promise<void> {
  await expect.poll(async () => (await index.find({ kind: "status" })).progress.state, { timeout: 5_000 }).toBe("ready");
}

function appendTarget(repo: ReturnType<typeof mountV1Book>, previousId: string): AppendTarget {
  const doc = repo.read({ id: previousId });
  if (doc.kind !== "chapter" || doc.checkoutToken === null) throw new Error(`缺少前章：${previousId}`);
  return {
    kind: "append",
    volumeId: "v1",
    volumeTitle: "卷一",
    title: "下一章",
    previous: {
      chapterId: doc.id,
      title: doc.title,
      fileHashHex: doc.fileHashHex,
      checkoutToken: doc.checkoutToken,
    },
  };
}

function chaptersOf(repo: ReturnType<typeof mountV1Book>): ReadonlyMap<string, BookChapterDocument> {
  const map = new Map<string, BookChapterDocument>();
  for (const entry of repo.list().chapters) {
    const doc = repo.read({ id: entry.id });
    if (doc.kind === "chapter") map.set(doc.id, doc);
  }
  return map;
}

function groundingInput(task: StudioTaskInput & { readonly lenses: NonNullable<StudioTaskInput["lenses"]> }, patch?: Partial<GroundingInput>): GroundingInput {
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
    system: "请续写正文。",
    strict: true,
    ...patch,
  };
}

describe("Core-1 & Core-2 桌面取材、查据续轮与空续章提示回归", () => {
  const cast: readonly EntitySpec[] = [
    { id: "e_qiao", kind: "character", name: "阿乔" },
    { id: "e_jin", kind: "character", name: "阿锦" },
  ];

  it("复现 batch4 / batch10：第一人称与第三人称同视角完整带入所见、所闻与内心决定，无接收视角不泄私场并给预览提示", async () => {
    const seen = "我看见阿锦把钥匙塞进鞋底。";
    const heard = "我听见门外有人咳嗽。";
    const decide = "我心里一沉，决定今晚就离开。";
    const { repo, session, topic } = createBook(
      [{ id: "c1", title: "雨夜", order: 1, header: "pov: { mode: first_person, entity: e_qiao }", body: `${seen}${heard}${decide}` }],
      { entities: cast },
    );
    const target = appendTarget(repo, "c1");

    // 同为阿乔第一人称：全部带入且无空续章提示
    const sameFirst = await session.preview(topic.id, {
      expectedRevision: topic.revision,
      intent: "draft",
      continuation: true,
      instruction: "继续",
      profileId: "offline",
      decisions: [],
      target,
      scene: { pov: { mode: "first_person", entity: "e_qiao" } },
    });
    expect(sameFirst.blocked).toBe(false);
    expect(sameFirst.materials.map((m) => m.text)).toEqual([seen, heard, decide]);
    expect(sameFirst.notices).toEqual([]);

    // 未指定新章视角（null）：不向无明确接收方泄露阿乔第一人称私场，不硬拦死，但给出清楚预览提示
    const noTargetPov = await session.preview(topic.id, {
      expectedRevision: topic.revision,
      intent: "draft",
      continuation: true,
      instruction: "继续",
      profileId: "offline",
      decisions: [],
      target,
    });
    expect(noTargetPov.blocked).toBe(false);
    expect(noTargetPov.materials).toEqual([]);
    expect(noTargetPov.notices.join("\n")).toContain("未带入上一章《雨夜》原句");
    expect(noTargetPov.notices.join("\n")).not.toMatch(/钥匙|鞋底|e_qiao|e_jin/u);
  });

  it("复现 batch9：个人文风样章在同视角与明确全知下可用，跨已知角色与裸缺省下不越权带出他人内心", async () => {
    const sampleLine = "阿锦心里一沉，知道自己回不去了。";
    const c2Line = "老崔把茶碗放下。";
    const { repo, session, topic } = createBook(
      [
        { id: "c1", title: "一", order: 1, header: "styleId: s1\npov: { mode: third_limited, entity: e_jin }", body: `${sampleLine}雨停了。` },
        { id: "c2", title: "二", order: 2, header: "styleId: s1", body: c2Line },
      ],
      {
        entities: cast,
        stylesYaml: `profiles:
  - id: s1
    name: 内省
    directives: [多写心理]
    examples:
      - { chapter: c1, quote: "${sampleLine}" }
    bannedTerms: []
`,
      },
    );
    const target = appendTarget(repo, "c2");
    const runPreview = (pov?: { mode: "third_limited"; entity: string } | { mode: "omniscient" }) =>
      session.preview(topic.id, {
        expectedRevision: topic.revision,
        intent: "draft",
        continuation: true,
        instruction: "继续",
        profileId: "offline",
        decisions: [],
        target,
        ...(pov === undefined ? {} : { scene: { pov } }),
      });

    // S3 跨已知角色（阿乔）与 S4 裸缺省（无 POV）：不带阿锦内心样章，仍保留 c2 公开句
    for (const pov of [{ mode: "third_limited" as const, entity: "e_qiao" }, undefined]) {
      const preview = await runPreview(pov);
      expect(preview.blocked).toBe(false);
      expect(preview.materials.map((m) => m.text)).toContain(c2Line);
      expect(preview.materials.map((m) => m.text)).not.toContain(sampleLine);
    }

    // S5 同视角（阿锦）与明确全知：正常带入内心文风样章
    for (const pov of [{ mode: "third_limited" as const, entity: "e_jin" }, { mode: "omniscient" as const }]) {
      const preview = await runPreview(pov);
      expect(preview.blocked).toBe(false);
      expect(preview.materials.map((m) => m.text)).toContain(sampleLine);
      expect(preview.materials.map((m) => m.text)).toContain(c2Line);
    }
  });

  it("复现 Core-2（probe-scene / leak2）与章内切换：中性动词版与“独自”版跨 POV 首轮与真实索引查据均拦截，同视角/全知/事实授权放行", async () => {
    const neutral = "阿锦把钥匙塞进鞋底。";
    const solitary = "阿锦独自把钥匙塞进鞋底。";
    const qiaoOwn = "阿乔推开院门，心里一沉，发现锁已经坏了。";
    const { repo, index, session, topic } = createBook(
      [
        {
          id: "c1",
          title: "藏钥",
          order: 1,
          header: `pov: { mode: third_limited, entity: e_jin }
povChanges:
  - at: { chapter: c1, after: "${solitary}" }
    pov: { mode: third_limited, entity: e_qiao }`,
          body: `${neutral}${solitary}\n${qiaoOwn}`,
        },
      ],
      { entities: cast, realIndex: true },
    );
    await waitIndexReady(index);
    const target = appendTarget(repo, "c1");
    const chapters = chaptersOf(repo);

    // 1. 目标跟随阿乔：首轮只带入章内切换后的阿乔段落，两版阿锦藏钥匙均不出站
    const qiaoPreview = await session.preview(topic.id, {
      expectedRevision: topic.revision,
      intent: "draft",
      continuation: true,
      instruction: "继续",
      profileId: "offline",
      decisions: [],
      target,
      scene: { pov: { mode: "third_limited", entity: "e_qiao" } },
    });
    expect(qiaoPreview.blocked).toBe(false);
    expect(qiaoPreview.materials.map((m) => m.text)).toEqual([qiaoOwn]);

    // 真实索引查据“钥匙”：两版均命中索引，但在阿乔视角下经编译器逐条拦截
    const keyHits = await findSource(index, "钥匙", qiaoPreview.materials, chapters);
    expect(keyHits.length).toBeGreaterThanOrEqual(2);
    const turns: readonly NarrativeToolTurn[] = [{
      calls: [{ id: "q_key", query: "钥匙" }],
      results: [{
        id: "q_key",
        sources: keyHits.map((hit, i) => ({ id: `tool:0:q_key:${i}`, role: "tool-result", evidence: evidenceFromHit(hit) })),
      }],
    }];
    const qiaoGrounded = await groundTask(repo, index, groundingInput({
      expectedRevision: topic.revision,
      intent: "draft",
      continuation: true,
      instruction: "继续",
      profileId: "offline",
      decisions: [],
      lenses: [],
      target,
      scene: { pov: { mode: "third_limited", entity: "e_qiao" } },
      reviewedMaterials: qiaoPreview.materials.map((m) => m.key),
    }, { turns }));
    expect(qiaoGrounded.compileResult.kind).toBe("approved");
    if (qiaoGrounded.compileResult.kind !== "approved") throw new Error("不应阻断");
    expect(qiaoGrounded.compileResult.request.turns[0]?.results[0]?.text).toBe("");
    expect(qiaoGrounded.compileResult.request.prompt).not.toContain("钥匙");
    expect(JSON.stringify(qiaoGrounded.compileResult.request)).not.toContain("鞋底");

    // 2. 切回阿锦本人 POV 或明确全知：两版（中性与“独自”）在首轮与真实查据均正常出站
    for (const pov of [{ mode: "third_limited" as const, entity: "e_jin" }, { mode: "omniscient" as const }]) {
      const preview = await session.preview(topic.id, {
        expectedRevision: topic.revision,
        intent: "draft",
        continuation: true,
        instruction: "继续",
        profileId: "offline",
        decisions: [],
        target,
        scene: { pov },
      });
      expect(preview.materials.map((m) => m.text)).toContain(neutral);
      expect(preview.materials.map((m) => m.text)).toContain(solitary);
      if (pov.mode === "third_limited") {
        expect(preview.materials.map((m) => m.text)).not.toContain(qiaoOwn);
      } else {
        expect(preview.materials.map((m) => m.text)).toContain(qiaoOwn);
      }

      const grounded = await groundTask(repo, index, groundingInput({
        expectedRevision: topic.revision,
        intent: "draft",
        continuation: true,
        instruction: "继续",
        profileId: "offline",
        decisions: [],
        lenses: [],
        target,
        scene: { pov },
        reviewedMaterials: preview.materials.map((m) => m.key),
      }, { turns }));
      expect(grounded.compileResult.kind).toBe("approved");
      if (grounded.compileResult.kind !== "approved") throw new Error("不应阻断");
      const toolOut = grounded.compileResult.request.turns[0]?.results[0]?.text ?? "";
      expect(toolOut).toContain(neutral);
      expect(toolOut).toContain(solitary);
    }
  });

  it("无卡普通续章承接跨题材陈述与多种交接写法，守住推测/内心/私密/视角变更，且空上章给清楚预览提示不硬拦死", async () => {
    const allowed = [
      "老崔死了。",
      "阿锦的左臂受伤了。",
      "因为下雨，集市散了。",
      "沈砚把玉佩押在当铺，换了三两银子。",
      "是夜，月黑风高，二人策马出城。",
      "陆沉拔刀，雪落在刀背上。",
      "她站在雨里，看着那辆车开远，把伞收起来，慢慢走回了家。",
      "临走前，阿乔把红伞给了阿锦。",
      "红伞被阿乔交给了阿锦。",
      "阿锦从阿乔手中拿走了红伞。",
      "红伞到了阿锦手里。",
      "阿乔把红伞塞给阿锦，转身就走。",
      "“明早六点，码头见。”",
      "阿乔说。",
    ];
    const blocked = [
      "阿乔大概把红伞给了阿锦。",
      "也许凶手早就离开了。",
      "他终于决定离开这座城市。",
      "老崔暗想，自己就是当年伪造电报的人。",
      "阿锦独自把钥匙塞进鞋底。",
      "门真的锁好了吗？",
    ];
    const { repo, index, session, topic } = createBook(
      [{ id: "c1", title: "雨巷", order: 1, body: [...allowed, ...blocked].join("") }],
      { realIndex: true },
    );
    await waitIndexReady(index);
    const target = appendTarget(repo, "c1");

    // 1. 无卡普通续章：跨题材陈述全部进入预览与真实查据，私密/内心/猜测/疑问全部拦下
    const preview = await session.preview(topic.id, {
      expectedRevision: topic.revision,
      intent: "draft",
      continuation: true,
      instruction: "继续",
      profileId: "offline",
      decisions: [],
      target,
    });
    expect(preview.blocked).toBe(false);
    const texts = preview.materials.map((m) => m.text);
    for (const line of allowed) expect(texts, `allow: ${line}`).toContain(line);
    for (const line of blocked) expect(texts, `block: ${line}`).not.toContain(line);

    // 真实索引查据“雨”：长复句“她站在雨里…”也能查出
    const rainHits = await findSource(index, "雨", preview.materials, chaptersOf(repo));
    const rainGrounded = await groundTask(repo, index, groundingInput({
      expectedRevision: topic.revision,
      intent: "draft",
      continuation: true,
      instruction: "继续",
      profileId: "offline",
      decisions: [],
      lenses: [],
      target,
      reviewedMaterials: preview.materials.map((m) => m.key),
    }, {
      turns: [{
        calls: [{ id: "q_rain", query: "雨" }],
        results: [{
          id: "q_rain",
          sources: rainHits.map((hit, i) => ({ id: `tool:0:q_rain:${i}`, role: "tool-result", evidence: evidenceFromHit(hit) })),
        }],
      }],
    }));
    expect(rainGrounded.compileResult.kind).toBe("approved");
    if (rainGrounded.compileResult.kind !== "approved") throw new Error("不应阻断");
    expect(rainGrounded.compileResult.request.turns[0]?.results[0]?.text).toContain("她站在雨里，看着那辆车开远，把伞收起来，慢慢走回了家。");

    // 2. 无卡视角变更指令：收紧到保守可观测动作，不放行无卡放宽句
    const shifted = await session.preview(topic.id, {
      expectedRevision: topic.revision,
      intent: "draft",
      continuation: true,
      instruction: "换成阿乔的视角继续写下一章。",
      profileId: "offline",
      decisions: [],
      target,
    });
    expect(shifted.blocked).toBe(false);
    expect(shifted.materials.map((m) => m.text)).not.toContain("老崔死了。");
    expect(shifted.materials.map((m) => m.text)).not.toContain("阿锦的左臂受伤了。");

    // 3. 手动全部移除上一章可用原句：不硬拦死，给出明确的空续章预览提示
    const allOmitted = await session.preview(topic.id, {
      expectedRevision: topic.revision,
      intent: "draft",
      continuation: true,
      instruction: "继续",
      profileId: "offline",
      decisions: [],
      target,
      omitted: preview.materials.map((m) => m.key),
    });
    expect(allOmitted.blocked).toBe(false);
    expect(allOmitted.materials).toEqual([]);
    expect(allOmitted.notices.join("\n")).toContain("已取消带入上一章《雨巷》的可用原句");

    // 4. 上一章全为私密/内心句或空白正文：均不硬拦死，且均给出清楚预览提示
    const privateOnly = createBook([{ id: "c1", title: "心事", order: 1, body: "老崔暗想，自己就是当年伪造电报的人。他终于决定离开这座城市。" }]);
    const privatePreview = await privateOnly.session.preview(privateOnly.topic.id, {
      expectedRevision: privateOnly.topic.revision,
      intent: "draft",
      continuation: true,
      instruction: "继续",
      profileId: "offline",
      decisions: [],
      target: appendTarget(privateOnly.repo, "c1"),
    });
    expect(privatePreview.blocked).toBe(false);
    expect(privatePreview.materials).toEqual([]);
    expect(privatePreview.notices.join("\n")).toContain("未带入上一章《心事》可用原句");
    expect(privatePreview.notices.join("\n")).not.toContain("伪造电报");

    const emptyPrev = createBook([{ id: "c1", title: "留白", order: 1, body: "" }]);
    const emptyPreview = await emptyPrev.session.preview(emptyPrev.topic.id, {
      expectedRevision: emptyPrev.topic.revision,
      intent: "draft",
      continuation: true,
      instruction: "继续",
      profileId: "offline",
      decisions: [],
      target: appendTarget(emptyPrev.repo, "c1"),
    });
    expect(emptyPreview.blocked).toBe(false);
    expect(emptyPreview.materials).toEqual([]);
    expect(emptyPreview.notices.join("\n")).toContain("上一章《留白》暂无可用正文原句");
  });

  it("复现 probe-pov 全知章续写、无卡跨视角基线（M1.4 D）、跨视角事实授权与私密备注隔离", async () => {
    // 1. 来源章明确标为 omniscient，续章不另设 scene.pov：全部已读正式原句（含伤亡、内心决定、发现）均带入
    const omniBody = "老崔死了。阿锦发现门开着。阿锦心里一沉，决定今晚就离开。灯还没亮。";
    const omniBook = createBook([{ id: "c1", title: "全知章", order: 1, header: "pov: { mode: omniscient }", body: omniBody }]);
    const omniPreview = await omniBook.session.preview(omniBook.topic.id, {
      expectedRevision: omniBook.topic.revision,
      intent: "draft",
      continuation: true,
      instruction: "继续",
      profileId: "offline",
      decisions: [],
      target: appendTarget(omniBook.repo, "c1"),
    });
    expect(omniPreview.blocked).toBe(false);
    expect(omniPreview.materials.map((m) => m.text)).toEqual([
      "老崔死了。", "阿锦发现门开着。", "阿锦心里一沉，决定今晚就离开。", "灯还没亮。",
    ]);
    expect(omniPreview.notices).toEqual([]);

    // 2. 无卡跨视角（来源章 e_cui 不在 codex 中，仅存在 e_luchen）：无论切有限或全知，仍守住内心与他人独听
    const fold = "老崔把信纸折了两次。";
    const thought = "老崔暗想，自己就是当年伪造电报的人。";
    const onlyOther = "只有老崔听见暗号是白芍。";
    const uncardedCross = createBook(
      [{ id: "c1", title: "纸灯", order: 1, header: "pov: { mode: third_limited, entity: e_cui }", body: `${fold}${thought}${onlyOther}` }],
      { entities: [{ id: "e_luchen", kind: "character", name: "陆沉" }] },
    );
    for (const pov of [
      { mode: "first_person" as const, entity: "e_luchen" },
      { mode: "third_limited" as const, entity: "e_luchen" },
      { mode: "omniscient" as const },
    ]) {
      const task = {
        expectedRevision: uncardedCross.topic.revision,
        intent: "draft",
        continuation: true,
        instruction: "继续",
        profileId: "offline",
        decisions: [],
        target: appendTarget(uncardedCross.repo, "c1"),
        scene: { pov },
      } as const;
      const initial = await uncardedCross.session.preview(uncardedCross.topic.id, task);
      if (pov.mode !== "omniscient") {
        expect(initial.materials).toEqual([]);
        expect(initial.localObservations?.map((entry) => entry.quote)).toEqual([fold]);
        expect(initial.emptyHandoff).toBe(true);
      }
      const preview = pov.mode === "omniscient" ? initial : await uncardedCross.session.preview(uncardedCross.topic.id,
        { ...task, witnessed: [initial.localObservations![0]!.key] });
      const joined = preview.materials.map((m) => m.text).join("\n");
      expect(joined, pov.mode).toContain(fold);
      expect(joined, pov.mode).not.toMatch(/暗想|伪造|电报|暗号|白芍/u);
    }

    // 3. 跨已知角色凭有效 Fact 授权放行，回溯到获知前撤回，本机备注始终隔离
    const keyMove = "阿锦把钥匙塞进鞋底。";
    const learnedLine = "阿乔拆开了信纸。";
    const factBook = createBook(
      [
        { id: "c1", title: "一", order: 1, header: "pov: { mode: third_limited, entity: e_jin }", body: keyMove },
        { id: "c2", title: "二", order: 2, header: "pov: { mode: third_limited, entity: e_qiao }", body: learnedLine },
      ],
      {
        entities: [
          { id: "e_qiao", kind: "character", name: "阿乔" },
          {
            id: "e_jin",
            kind: "character",
            name: "阿锦",
            yamlExtra: `facts:
  - id: f_key
    text: 钥匙被阿锦藏进鞋底。
    validFrom: { chapter: c1, edge: start }
    readerFrom: { chapter: c1, after: "${keyMove}" }
    knowledge:
      learned:
        - who: e_qiao
          at: { chapter: c2, after: "${learnedLine}" }
    source: { chapter: c1, quote: "${keyMove}" }`,
          },
        ],
        realIndex: true,
      },
    );
    await waitIndexReady(factBook.index);
    const factTarget = appendTarget(factBook.repo, "c2");
    const factPreview = await factBook.session.preview(factBook.topic.id, {
      expectedRevision: factBook.topic.revision,
      intent: "draft",
      continuation: true,
      instruction: "继续核对钥匙",
      profileId: "offline",
      decisions: [],
      target: factTarget,
      scene: { pov: { mode: "third_limited", entity: "e_qiao" } },
    });
    expect(factPreview.materials.map((m) => m.text)).toContain("钥匙被阿锦藏进鞋底。");

    const flashbackPreview = await factBook.session.preview(factBook.topic.id, {
      expectedRevision: factBook.topic.revision,
      intent: "draft",
      continuation: true,
      instruction: "回溯到第一章末尾继续",
      profileId: "offline",
      decisions: [],
      target: factTarget,
      scene: { pov: { mode: "third_limited", entity: "e_qiao" }, worldAsOf: { chapter: "c1", edge: "end" } },
    });
    expect(flashbackPreview.materials.map((m) => m.text)).not.toContain(keyMove);
    expect(flashbackPreview.materials.map((m) => m.text)).not.toContain("钥匙被阿锦藏进鞋底。");
    expect(flashbackPreview.blocked).toBe(false);
    expect(flashbackPreview.notices.join("\n")).toContain("未带入上一章《二》");
  });

  it("1 段干净正文 + 1 行 %% 私密批注全选 revise 时提供裁剪后的干净单段供点选，不直接阻塞", async () => {
    const cleanLine = "风雪压低了茶寮的草檐。";
    const noteLine = "%% 真凶其实是崔掌柜，第三卷才揭底。";
    const body = `${cleanLine}\n${noteLine}\n`;
    const { repo, session, topic } = createBook([
      { id: "c_note", title: "茶寮", order: 1, body },
    ]);
    const doc = repo.read({ id: "c_note" });
    expect(doc.kind).toBe("chapter");
    if (doc.kind !== "chapter") return;
    const preview = await session.preview(topic.id, {
      expectedRevision: topic.revision,
      intent: "revise",
      continuation: false,
      instruction: "把这段描写润色得更有画面感",
      profileId: "offline",
      decisions: [],
      target: {
        kind: "chapter",
        chapterId: doc.id,
        title: doc.title,
        fileHashHex: doc.fileHashHex,
        checkoutToken: doc.checkoutToken,
        span: exactSpan(body, 0, body.length),
      },
    });
    expect(preview.segments).toBeDefined();
    expect(preview.segments).toHaveLength(1);
    expect(preview.segments?.[0]?.quote).toContain(cleanLine);
    expect(preview.segments?.[0]?.quote).not.toContain("%%");
    expect(preview.segments?.[0]?.quote).not.toContain("真凶其实是崔掌柜");
  });
});
