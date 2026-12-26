import { describe, expect, it } from "vitest";
import type { BookChapterDocument, BookNarrativeDiagnostic } from "@zhibi/book";
import {
  compile, privateFragmentCheck, privateNoteRanges, projectVisibleReviewText, selectionBoundaries, sentenceRanges,
  stripPrivateNoteLines, viewAt,
  type NarrativeSnapshot, type NarrativeTarget, type TaskObject,
} from "../src/index.js";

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

const volumes = [{ id: "v1", title: "第一卷", index: 0 }];

function makeSnapshot(): NarrativeSnapshot {
  const ch1Body = "风雪压低了茶寮的草檐。\n%% 真凶其实是崔掌柜，第三卷才揭底\n陆沉往铜壶里添了热水。\n";
  return {
    volumes,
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

describe("F01 审稿选区必须按整稿判定私密行", () => {
  const body = "雨停了。\n%% 红伞是暗号\n她收起伞。";
  const chapter = makeChapter("ch_1", 1, "雨", body);
  const snapshot = { ...makeSnapshot(), chapters: [chapter], entities: [] };
  const range = { fromU16: 8, toU16: 13 };
  const text = body.slice(range.fromU16, range.toU16);

  it.each([
    ["U+2028", "\u2028"], ["U+2029", "\u2029"], ["CR", "\r"], ["CRLF", "\r\n"], ["LF", "\n"],
  ])("%s 分隔的全角缩进批注整行隔离，前后句均可独立返修", (_, lineBreak) => {
    const first = "灯灭了。";
    const note = "\u3000%% 私密批注";
    const last = "夜色如墨。";
    const body = [first, note, last].join(lineBreak);
    const visible = first + lineBreak + last;
    const fromU16 = first.length + lineBreak.length;
    const toU16 = body.indexOf(last);
    const range = { fromU16: 0, toU16: body.length };
    expect(privateNoteRanges(body)).toEqual([{ fromU16, toU16 }]);
    expect(privateNoteRanges.literals(new Set(), [body])).toEqual(new Set(["私密批注"]));
    expect(stripPrivateNoteLines(body)).toBe(visible);
    const projection = projectVisibleReviewText(body, range)!;
    expect(projection.visibleText).toBe(visible);
    expect(projection.toOriginalRange(fromU16, visible.length)).toEqual({ fromU16: toU16, toU16: body.length });
    expect([...sentenceRanges(body)].map(({ fromU16, toU16 }) => body.slice(fromU16, toU16))).toEqual([first, note, last]);

    const chapter = makeChapter("ch_1", 1, "灯", body);
    const run = (intent: "review" | "revise", text: string) => {
      const start = body.indexOf(text);
      return compile({
        snapshot: { volumes, chapters: [chapter], entities: [], diagnostics: [] }, intent, system: "写作", instruction: "检查正文",
        target: { kind: "position", chapterId: chapter.id, offsetU16: start },
        sources: [{ id: "target-text", role: "task-object", object: {
          kind: "chapter", chapterId: chapter.id, fileHashHex: chapter.fileHashHex,
          text, range: { fromU16: start, toU16: start + text.length },
        } }],
      });
    };
    const review = run("review", body);
    expect(review.kind).toBe("approved");
    if (review.kind === "approved") {
      expect(review.request.prompt).toContain(visible);
      expect(review.request.prompt).not.toContain("私密批注");
    }
    for (const sentence of [first, last]) {
      expect(run("revise", sentence)).toMatchObject({ kind: "approved", request: { prompt: expect.stringContaining(sentence) } });
    }
    expect(run("revise", note)).toMatchObject({ kind: "blocked", manifest: [{ reason: "locked-material" }] });
  });

  it("拒绝局部批注、切入行尾换行的端点和仅含批注的选区", () => {
    expect(text).toBe("红伞是暗号");
    for (const selected of [range, { fromU16: 0, toU16: 13 }, { fromU16: 8, toU16: body.length }, { fromU16: 5, toU16: 14 }]) {
      expect(selectionBoundaries(snapshot, { chapterId: chapter.id, ...selected }, { allowMaskedNotes: true }))
        .toEqual({ kind: "blocked", diagnostics: [{ code: "locked-material", chapterId: chapter.id, range: selected }] });
    }
  });

  for (const mode of ["blind", "continuity", "facts"] as const) {
    it(`${mode} 拦截正式稿和候选的短批注，整章只发可见原文`, () => {
      const review = (object: TaskObject) => compile({
        snapshot, intent: "review", system: "审稿", instruction: "检查正文",
        // 桌面端的 facts 只在本地核对事实，出站沿用盲读契约。
        reviewMode: mode === "facts" ? "blind" : mode,
        target: { kind: "position", chapterId: chapter.id, offsetU16: object.range.fromU16 },
        sources: [{ id: "target-text", role: "task-object", object }],
      });
      const official = { kind: "chapter", chapterId: chapter.id, fileHashHex: chapter.fileHashHex } as const;
      for (const object of [official, { kind: "candidate", versionId: "v1", body } as const]) {
        expect(review({ ...object, range, text })).toMatchObject({ kind: "blocked", manifest: [
          { id: "target-text", reason: "locked-material" },
        ] });
      }
      const result = review({ ...official, range: { fromU16: 0, toU16: body.length }, text: body });
      expect(result.kind).toBe("approved");
      if (result.kind === "approved") {
        expect(result.request.prompt).toContain("雨停了。\n她收起伞。");
        expect(JSON.stringify(result.request)).not.toContain(text);
      }
    });
  }

  it("仅回映同一可见段内的 UTF-16 区间，不能跨越剔除的批注", () => {
    const projection = projectVisibleReviewText(body, { fromU16: 0, toU16: body.length })!;
    expect(projection.visibleText).toBe("雨停了。\n她收起伞。");
    expect(projection.segments).toEqual([
      { visibleFrom: 0, visibleTo: 5, originalFrom: 0, originalTo: 5 },
      { visibleFrom: 5, visibleTo: 10, originalFrom: 14, originalTo: 19 },
    ]);
    expect(projection.toOriginalRange(5, 10)).toEqual({ fromU16: 14, toU16: 19 });
    expect(projection.toOriginalRange(1, 5)).toEqual({ fromU16: 1, toU16: 5 });
    expect(projection.toOriginalRange(1, 6)).toBeNull();
    expect(projection.toOriginalRange(-1, 4)).toBeNull();
    expect(projection.toOriginalRange(9, 11)).toBeNull();
    const crlf = "甲\r\n  %% 乙\r\n🌂丙\n%% 丁";
    const last = crlf.indexOf("🌂");
    expect(projectVisibleReviewText(crlf, { fromU16: 0, toU16: last - 1 })).toBeNull();
    const inner = projectVisibleReviewText(crlf, { fromU16: 3, toU16: crlf.length })!;
    expect(inner.visibleText).toBe("🌂丙\n");
    expect(inner.toOriginalRange(0, 1)).toBeNull();
    expect(inner.toOriginalRange(0, 2)).toEqual({ fromU16: last, toU16: last + 2 });
  });

  it("候选保留句按批注之后的原始位置复核，不能借投影改掉句末标点", () => {
    const range = { fromU16: 0, toU16: body.length };
    const origin = { chapterId: chapter.id, fileHashHex: chapter.fileHashHex, range };
    const review = (text: string) => compile({
      snapshot, intent: "review", reviewMode: "blind", system: "审稿", instruction: "",
      target: { kind: "chapter", chapterId: chapter.id },
      sources: [{ id: "candidate", role: "task-object", object: {
        kind: "candidate", versionId: "v1", body: text, text, range, origin,
      } }],
    });
    const result = review(body);
    expect(result.kind).toBe("approved");
    if (result.kind === "approved") expect(result.request.prompt).toContain("雨停了。\n她收起伞。");
    expect(review(body.slice(0, -1) + "！").kind).toBe("blocked");
  });
});

describe("候选稿的私密行与整稿字面量保护", () => {
  const secret = "只有账房知道禁令";
  const body = `门开了。\n%% ${secret}\n风吹灭了灯。`;
  const base = {
    snapshot: makeSnapshot(), target: { kind: "chapter", chapterId: "ch_2" },
    system: "协助写作。", instruction: "检查这段文字。", intent: "revise",
  } as const;
  function candidate(fullBody: string, fromU16 = 0, toU16 = fullBody.length) {
    return { id: "candidate", role: "task-object", object: {
      kind: "candidate", versionId: "v2", body: fullBody, text: fullBody.slice(fromU16, toU16), range: { fromU16, toU16 },
    } } as const;
  }

  for (const kind of ["chapter", "candidate"] as const) {
    it.each([
      ["红伞是暗号", "红伞是暗号"],
      ["王叔弑君", "王叔弑君"],
      ["密道", "密道"],
      ["阿锦", "阿锦"],
      ["暂缓揭晓，王叔弑君。", "王叔弑君"],
    ])(`${kind} 选区外批注「%s」不能经指令、连续性审稿、决定或查据回显「%s」`, (note, literal) => {
      const text = "门开了。";
      const full = `${text}\n%% ${note}`;
      const chapter = makeChapter("ch_1", 1, "茶寮", kind === "chapter" ? full : "雨停了。");
      const source = kind === "candidate" ? candidate(full, 0, text.length) : {
        id: "official", role: "task-object", object: { kind, chapterId: chapter.id, fileHashHex: chapter.fileHashHex,
          text, range: { fromU16: 0, toU16: text.length } },
      } as const;
      const input = { ...base, snapshot: { volumes, chapters: [chapter], entities: [], diagnostics: [] },
        target: { kind: "position", chapterId: chapter.id, offsetU16: 0 }, sources: [source] } as const;
      const instruction = literal === "阿锦" ? "阿 锦出场太早。" : `别写出${literal}。`;
      for (const result of [compile({ ...input, instruction }),
        compile({ ...input, intent: "review", reviewMode: "continuity", instruction })]) {
        expect(result).toMatchObject({ kind: "blocked", manifest: [{ id: "instruction", reason: "locked-material" }] });
        expect(result).not.toHaveProperty("request");
      }
      expect(compile({ ...input, sources: [{ id: "plan", role: "decision", text: literal }, source] })).toMatchObject({
        kind: "blocked", manifest: [{ id: "plan", reason: "locked-material" }],
      });
      const result = compile({ ...input, tools: true, turns: [
        { calls: [{ id: "call_1", query: literal }], results: [{ id: "call_1", sources: [] }] },
      ] });
      expect(result.manifest).toContainEqual(expect.objectContaining({
        role: "tool-query", state: "omitted", reason: "unavailable-tool-query",
      }));
      expect(result).toMatchObject({ kind: "approved", request: { turns: [] } });
      if (result.kind === "approved") {
        expect(result.request.prompt).toContain(text);
        expect(JSON.stringify(result.request)).not.toContain(literal);
      }
    });
  }

  it.each(["正式稿", "候选稿", "章记"])("P0-R4-01 %s的复合秘密不能经普通起草或返修指令回显", (kind) => {
    const text = "门开了。";
    const note = "红伞是暗号、青灯是陷阱";
    const full = `${text}\n%% ${note}`;
    const chapter = {
      ...makeChapter("ch_1", 1, "茶寮", kind === "正式稿" ? full : "雨停了。"),
      note: kind === "章记" ? `${note}\r\n暗道在桥下` : null,
    };
    const snapshot = { volumes, chapters: [chapter], entities: [], diagnostics: [] };
    const target = { kind: "position", chapterId: chapter.id, offsetU16: 0 } as const;
    const sources = kind === "候选稿" ? [candidate(full, 0, text.length)] : [];
    for (const intent of ["draft", "revise"] as const) {
      const input = { ...base, snapshot, target, sources, intent };
      expect(compile(input).kind).toBe("approved");
      for (const literal of kind === "章记" ? ["红伞是暗号", "青灯是陷阱", "暗道在桥下"] : ["红伞是暗号", "青灯是陷阱"]) {
        const result = compile({ ...input, instruction: `别写出${literal}。` });
        expect(result).toMatchObject({ kind: "blocked", manifest: [{ id: "instruction", reason: "locked-material" }] });
        expect(result).not.toHaveProperty("request");
      }
    }
  });

  it.each(["正式稿", "候选稿", "章记"])("P0-R5-01 %s的秘密分句不会被词间空格拆散", (kind) => {
    const note = "红伞 是暗号、青灯是陷阱";
    const text = "门开了。";
    const full = `${text}\n%% ${note}`;
    const chapter = {
      ...makeChapter("ch_1", 1, "茶寮", kind === "正式稿" ? full : "雨停了。"),
      note: kind === "章记" ? note : null,
    };
    const input = {
      ...base, snapshot: { volumes, chapters: [chapter], entities: [], diagnostics: [] },
      target: { kind: "position", chapterId: chapter.id, offsetU16: 0 },
      sources: kind === "候选稿" ? [candidate(full, 0, text.length)] : [],
    } as const;
    expect(compile(input).kind).toBe("approved");
    expect(compile({ ...input, instruction: "别写出红伞是暗号。" })).toMatchObject({
      kind: "blocked", manifest: [{ id: "instruction", reason: "locked-material" }],
    });
  });

  it("P1-R5-01 仅凭失效伏笔诊断也能拦截复合备注中的任一秘密分句", () => {
    const issue: BookNarrativeDiagnostic = {
      code: "INVALID_FORESHADOW", field: "foreshadows[0].id", message: "伏笔 ID 不唯一。",
      diagnosticPath: "outline.yaml", category: "outline", previewable: true,
      protectedNote: "红伞是暗号、青灯是陷阱",
    };
    const snapshot = { volumes, chapters: [makeChapter("ch_2", 2, "渡江", "江雾还没有散。")], entities: [], diagnostics: [issue] };
    const input = { ...base, snapshot, intent: "draft", sources: [] } as const;
    expect(compile(input).kind).toBe("approved");
    for (const instruction of ["别写出红伞是暗号。", "别写出青灯是陷阱。"]) {
      const result = compile({ ...input, instruction });
      expect(result).toMatchObject({ kind: "blocked", manifest: [{ id: "instruction", reason: "locked-material" }] });
      expect(result).not.toHaveProperty("request");
    }
  });

  it("P0-R4-04 失效伏笔的原文仍受保护，无法提取备注时暂停出站", () => {
    const issue: BookNarrativeDiagnostic = {
      code: "INVALID_FORESHADOW", field: "foreshadows[0].id", message: "伏笔 ID 不唯一。",
      diagnosticPath: "outline.yaml", category: "outline", previewable: true,
    };
    const draft = (diagnostic: BookNarrativeDiagnostic, instruction: string) => compile({
      ...base, snapshot: { ...base.snapshot, diagnostics: [diagnostic] }, intent: "draft", instruction, sources: [],
    });
    const protectedIssue = { ...issue, protectedNote: "红伞是暗号" };
    expect(draft(protectedIssue, "继续写。").kind).toBe("approved");
    const echo = draft(protectedIssue, "别写出红伞是暗号。");
    expect(echo).toMatchObject({ kind: "blocked", manifest: [{ id: "instruction", reason: "locked-material" }] });
    expect(JSON.stringify(echo)).not.toContain(protectedIssue.protectedNote);
    const query = protectedIssue.protectedNote;
    const lookup = compile({
      ...base, snapshot: { ...base.snapshot, diagnostics: [protectedIssue],
        entities: [{ id: "e_cui", name: "老崔", aliases: [query], facts: [] }] },
      intent: "draft", sources: [], tools: true, turns: [
        { calls: [{ id: "call_1", query }], results: [{ id: "call_1", sources: [] }] },
      ],
    });
    expect(lookup).toMatchObject({ kind: "blocked", manifest: [{ role: "tool-query", reason: "locked-material" }] });
    expect(draft({ ...issue, hasUnextractableNote: true }, "继续写。")).toMatchObject({
      kind: "blocked", diagnostics: [{ code: "invalid-book-evidence", diagnosticPath: "outline.yaml" }],
    });
  });

  it("单字标记只隔离所在行，短于四字的分句不单独封锁", () => {
    const source = candidate("门开了。\n%% 甲\n%% 乙\n%% 另记，密道", 0, 4);
    expect(compile({ ...base, sources: [source], instruction: "让甲乙从密道离开。" }).kind).toBe("approved");
  });

  for (const intent of ["draft", "revise", "discuss"] as const) {
    it(`${intent} 拒绝候选稿中整行和局部批注，包括短书签`, () => {
      const start = body.indexOf(secret);
      for (const source of [candidate(body), candidate(body, start, start + 2), candidate("门开了。\n%% 崔掌柜")]) {
        const result = compile({ ...base, intent, sources: [source] });
        expect(result).toMatchObject({ kind: "blocked", manifest: [{ id: source.id, reason: "locked-material" }] });
        expect(result).not.toHaveProperty("request");
        expect(JSON.stringify(result)).not.toMatch(/%%|只有账房知道禁令/u);
      }
    });
  }

  it("选区外的秘密分句不能经指令、前置材料或查据回显，公开书签仍可用", () => {
    const publicName = "江南渡口崔掌柜";
    const statement = `众人都叫他${publicName}。`;
    const snapshot = { ...base.snapshot,
      chapters: [makeChapter("ch_1", 100, "茶寮", `“${statement}”`), base.snapshot.chapters[1]!],
      entities: [{ id: "cui", name: "崔掌柜", aliases: [publicName], facts: [] }] };
    const source = candidate(`门开了。\n%% 先保密，${secret}。\n%% 崔掌柜\n%% ${publicName}`, 0, 4);
    const input = { ...base, snapshot, sources: [source] };
    const unconfirmed = { ...snapshot, chapters: [{ ...snapshot.chapters[0]!, body: statement }, snapshot.chapters[1]!] };
    expect(compile({ ...input, snapshot: unconfirmed, instruction: `让${publicName}出场。` })).toMatchObject({
      kind: "blocked", manifest: [{ id: "instruction", reason: "locked-material" }],
    });
    expect(compile({ ...input, instruction: `补写${secret}。` })).toMatchObject({
      kind: "blocked", manifest: [{ id: "instruction", reason: "locked-material" }],
    });
    expect(compile({ ...input, sources: [{ id: "plan", role: "decision", text: secret }, source] })).toMatchObject({
      kind: "blocked", manifest: [{ id: "plan", reason: "locked-material" }],
    });
    const result = compile({ ...input, instruction: `让${publicName}出场。`, tools: true,
      turns: [{ calls: [{ id: "call_1", query: secret }], results: [{ id: "call_1", sources: [] }] }] });
    expect(result.kind).toBe("approved");
    if (result.kind === "approved") {
      expect(result.request.prompt).toContain(publicName);
      expect(result.request.turns).toEqual([]);
      expect(JSON.stringify(result.request)).not.toContain(secret);
    }
  });

  it("合写先检查所有父稿，第二稿选区外的批注也保护系统提示、第一稿和自动事实", () => {
    const second = { ...candidate(body, 0, body.indexOf("\n")), id: "second" };
    const input = { ...base, intent: "draft", sources: [candidate("灯芯跳了跳。"), second] } as const;
    expect(compile({ ...input, system: secret })).toMatchObject({
      kind: "blocked", manifest: [{ id: "system", reason: "locked-material" }],
    });
    expect(compile({ ...input, sources: [candidate(secret), second] })).toMatchObject({
      kind: "blocked", manifest: [{ id: "candidate", reason: "locked-material" }],
    });
    const start = { chapter: "ch_1", edge: "start" } as const;
    const snapshot: NarrativeSnapshot = { ...base.snapshot, entities: [{ id: "bookkeeper", facts: [{
      id: "ban", text: secret, source: "author", validFrom: start, readerFrom: start, knowledge: { learned: [], commonFrom: start },
    }] }] };
    const normal = compile({ ...input, snapshot, sources: [] });
    expect(normal.kind === "approved" && normal.request.prompt).toContain(secret);
    const result = compile({ ...input, snapshot });
    expect(result.kind).toBe("approved");
    if (result.kind === "approved") expect(JSON.stringify(result.request)).not.toContain(secret);
  });

  it("P1-R6-01 独立 compile 在候选批注撤销唯一可见事实后重新保护别名", () => {
    const start = { chapter: "ch_1", edge: "start" } as const;
    const fact = { id: "token", text: "白衣判官持有朱雀令牌", source: "author", validFrom: start, readerFrom: start,
      knowledge: { learned: [], commonFrom: start } } as const;
    const snapshot = { ...base.snapshot, entities: [{ id: "judge", name: "沈衡", aliases: ["白衣判官"], facts: [fact] }] };
    const text = "门开了。";
    const single = `${text}\n%% 白衣判官`;
    const instruction = "让白衣判官出场。";
    const control = compile({ ...base, snapshot, instruction, sources: [candidate(single, 0, text.length)] });
    expect(control.kind === "approved" && control.request.prompt).toContain(fact.text);

    const input = { ...base, snapshot, sources: [candidate(`${single}\n%% 朱雀令牌`, 0, text.length)] };
    const safe = compile(input);
    expect(safe.kind).toBe("approved");
    if (safe.kind === "approved") expect(safe.request.prompt).not.toMatch(/白衣判官|朱雀令牌/u);
    const result = compile({ ...input, instruction });
    expect(result).toMatchObject({ kind: "blocked", manifest: [{ id: "instruction", reason: "locked-material" }] });
    expect(result).not.toHaveProperty("request");
    const query = compile({ ...input, tools: true, turns: [
      { calls: [{ id: "call_1", query: "白衣判官" }], results: [{ id: "call_1", sources: [] }] },
    ] });
    expect(query).toMatchObject({ kind: "blocked", manifest: [{ role: "tool-query", reason: "locked-material" }] });
  });

  it("审稿剥离完整批注，拒绝半行和纯批注选区", () => {
    const review = (source: ReturnType<typeof candidate>) => compile({ ...base, intent: "review", sources: [source] });
    const full = review(candidate(body));
    expect(full.kind).toBe("approved");
    if (full.kind === "approved") {
      expect(full.request.prompt).toContain("门开了。\n风吹灭了灯。");
      expect(JSON.stringify(full.request)).not.toMatch(/%%|只有账房知道禁令/u);
    }
    for (const source of [candidate(body, 0, body.indexOf(secret) + 2), candidate(body, body.indexOf("%%"), body.indexOf("风"))]) {
      expect(review(source)).toMatchObject({ kind: "blocked", manifest: [{ reason: "locked-material" }] });
    }
  });
});

describe("P0-R3-02 公开专名只认当前阅读进度、故事时点与视角", () => {
  const secret = "红伞是暗号";
  const first = makeChapter("ch_1", 100, "茶寮", "老崔把门闩推了回去。");
  const second = makeChapter("ch_2", 200, "渡江", `%% ${secret}\n天亮了。`);
  const target = { kind: "chapter", chapterId: first.id } as const;
  const start = { chapter: first.id, edge: "start" } as const;
  const fact = { id: "key", text: "另有密令。", source: "author", validFrom: start, readerFrom: start,
    knowledge: { learned: [], commonFrom: start } } as const;
  const card = { id: "e_cui", name: "崔掌柜", aliases: [secret], facts: [] };
  const base = { volumes, chapters: [first, second], entities: [], diagnostics: [] };
  const clean = "门外传来敲门声。";

  function ready(snapshot: NarrativeSnapshot, at: NarrativeTarget = target) {
    const view = viewAt(snapshot, at);
    if (view.kind !== "ready") throw new Error(JSON.stringify(view.diagnostics));
    return view;
  }

  function invalidForeshadow(protectedNote: string): BookNarrativeDiagnostic {
    return {
      code: "INVALID_FORESHADOW", field: "foreshadows[0].id", message: "伏笔 ID 不唯一。",
      diagnosticPath: "outline.yaml", category: "outline", previewable: true, protectedNote,
    };
  }

  it.each(["快照备注", "失效伏笔", "章记"])("%s中的公开人名和章名分句可用于事实、视角指令及正文，秘密分句仍受保护", (kind) => {
    const title = "江南渡口";
    const hidden = "第三卷揭晓身世";
    const protagonistNote = `林晚星：${hidden}`;
    const otherNote = `欧阳明日：${hidden}，${title}`;
    const chapter = {
      ...makeChapter(first.id, 1, title, "林晚星向欧阳明日招了招手。"),
      pov: { mode: "third_limited", entity: "lin" } as const, note: kind === "章记" ? protagonistNote : null,
    };
    const publicFact = { ...fact, text: "林晚星曾在江南渡口见过欧阳明日。" };
    const snapshot: NarrativeSnapshot = {
      volumes, entities: [{ id: "lin", name: "林晚星", facts: [publicFact] }, { id: "ou", name: "欧阳明日", facts: [] }],
      chapters: [chapter, { ...second, body: clean, note: kind === "章记" ? otherNote : null }],
      diagnostics: kind === "失效伏笔" ? [invalidForeshadow(protagonistNote), invalidForeshadow(otherNote)] : [],
      privateNotes: kind === "快照备注" ? [protagonistNote, otherNote] : [],
    };
    const at = { kind: "position", chapterId: chapter.id, offsetU16: 0 } as const;
    expect(ready(snapshot, at).facts.map(({ fact }) => fact)).toEqual([publicFact]);
    const input = { snapshot, target: at, intent: "revise", system: "协助写作。", sources: [
      { id: "official", role: "task-object", object: { kind: "chapter", chapterId: chapter.id,
        fileHashHex: chapter.fileHashHex, text: chapter.body, range: { fromU16: 0, toU16: chapter.body.length } } },
    ] } as const;
    const instruction = "以林晚星的视角写她在江南渡口遇见欧阳明日。";
    const result = compile({ ...input, instruction });
    expect(result.kind).toBe("approved");
    if (result.kind === "approved") {
      expect(result.request.prompt).toContain(instruction);
      expect(result.request.prompt).toContain(chapter.body);
      expect(JSON.stringify(result.request)).not.toContain(hidden);
    }
    expect(compile({ ...input, instruction: `别写出${hidden}。` })).toMatchObject({
      kind: "blocked", manifest: [{ id: "instruction", reason: "locked-material" }],
    });
  });

  it("整条备注仅含公开人名时仍严格阻断，正文 %% 批注则豁免该人名", () => {
    const name = "林晚星";
    const snapshot = { ...base, chapters: [first], entities: [{ id: "lin", name, facts: [] }] };
    const input = { target, intent: "draft", system: "协助写作。", instruction: `让${name}出场。`, sources: [] } as const;
    for (const locked of [
      { ...snapshot, privateNotes: [name] },
      { ...snapshot, diagnostics: [invalidForeshadow(name)] },
      { ...snapshot, chapters: [{ ...first, note: name }] },
    ]) {
      expect(ready(locked).publicTerms.has(name)).toBe(true);
      expect(compile({ ...input, snapshot: locked })).toMatchObject({
        kind: "blocked", manifest: [{ id: "instruction", reason: "locked-material" }],
      });
    }
    const annotated = { ...snapshot, chapters: [{ ...first, body: `${first.body}\n%% ${name}` }] };
    expect(compile({ ...input, snapshot: annotated }).kind).toBe("approved");
  });

  it.each([
    ["正文单句", "朱雀令牌"], ["单条事实", "朱雀令牌"],
    ["正文单句", "线索：朱雀令牌"], ["单条事实", "线索：朱雀令牌"],
  ])("别名的唯一依据是%s时，章记「%s」锁住依据后须重新保护别名", (kind, note) => {
    const alias = "白衣判官";
    const statement = "白衣判官举起朱雀令牌。";
    const chapter = { ...first, body: kind === "正文单句" ? statement : first.body, pov: { mode: "omniscient" } as const };
    const at = { kind: "position", chapterId: chapter.id, offsetU16: chapter.body.length } as const;
    const snapshot = { ...base, chapters: [chapter], privateNotes: [`${alias}：幕后计划`], entities: [
      { ...card, aliases: [alias], facts: kind === "单条事实" ? [{ ...fact, text: statement }] : [] },
    ] };
    const input = { target: at, intent: "draft", system: "协助写作。", instruction: `让${alias}出场。`, sources: [] } as const;
    const control = ready(snapshot, at);
    expect(control.publicTerms.has(alias)).toBe(true);
    expect(control.facts).toHaveLength(kind === "单条事实" ? 1 : 0);
    expect(compile({ ...input, snapshot }).kind).toBe("approved");

    const locked = { ...snapshot, chapters: [{ ...chapter, note }] };
    const view = ready(locked, at);
    expect(view.facts).toEqual([]);
    expect(view.publicTerms.has(alias)).toBe(false);
    expect(compile({ ...input, snapshot: locked })).toMatchObject({
      kind: "blocked", manifest: [{ id: "instruction", reason: "locked-material" }],
    });
    for (const privateNotes of [locked.privateNotes, [alias]]) {
      const lookup = compile({ ...input, snapshot: { ...locked, privateNotes }, instruction: "继续写。", tools: true, turns: [
        { calls: [{ id: "call_1", query: alias }], results: [{ id: "call_1", sources: [] }] },
      ] });
      expect(lookup, privateNotes[0]).toMatchObject({
        kind: "blocked", manifest: [{ role: "tool-query", reason: "locked-material" }],
      });
    }
  });

  it("摘录筛查仅豁免已确认的规范化专名，仍拦截秘密片段", () => {
    const notes = ["林晚星：其实是前朝遗孤"];
    expect(privateFragmentCheck(notes)("“林晚星！”他喊道。")).toBe(true);
    const blocked = privateFragmentCheck(notes, new Set(["林晚星"]));
    expect(blocked("“林晚星！”他喊道。")).toBe(false);
    expect(blocked("“林 晚星！”他喊道。")).toBe(false);
    expect(blocked("“其实是前朝遗孤”")).toBe(true);
    expect(blocked("“林晚星！”他低声说：“前朝遗孤。”")).toBe(true);
    expect(blocked("林晚星：其实是前朝遗孤")).toBe(true);
  });

  it.each(["林晚星", "林 晚星"])("整条备注「%s」锁定公开人名时，摘录仍须拦截", (note) => {
    const blocked = privateFragmentCheck([note], new Set(["林晚星"]));
    expect(blocked("“林晚星！”他喊道。")).toBe(true);
    expect(blocked("林晚星走了。")).toBe(true);
  });

  const cases: [string, NarrativeSnapshot][] = [
    ["未来章名", { ...base, chapters: [{ ...second, title: secret }, first] }],
    ["未出现的别名", { ...base, entities: [card] }],
    ["仅有私密事实且未出场的本名", { ...base, entities: [
      { id: card.id, name: secret, facts: [{ ...fact, readerFrom: null }] },
    ] }],
  ];
  for (const [label, snapshot] of cases) {
    const input = { snapshot, target, system: "协助创作。", instruction: "继续写。", tools: true } as const;
    const range = { fromU16: 0, toU16: first.body.length };
    const objects: TaskObject[] = [
      { kind: "chapter", chapterId: first.id, fileHashHex: first.fileHashHex, range, text: first.body },
      { kind: "candidate", versionId: "v2", body: clean, text: clean, range: { fromU16: 0, toU16: clean.length } },
    ];
    it(`${label}不能豁免正式稿或候选稿指令中的批注`, () => {
      for (const object of objects) {
        const sources = [{ id: "object", role: "task-object", object }] as const;
        for (const intent of ["draft", "revise", "review"] as const) {
          const task = { ...input, sources, intent, reviewMode: "continuity" } as const;
          expect(compile(task).kind).toBe("approved");
          const result = compile({ ...task, instruction: `别写出${secret}。` });
          expect(result).toMatchObject({ kind: "blocked", manifest: [{ id: "instruction", reason: "locked-material" }] });
          expect(result).not.toHaveProperty("request");
        }
      }
      expect(ready(snapshot).publicTerms.has(secret)).toBe(false);
    });

    it(`${label}与批注重合时硬阻断工具回显`, () => {
      for (const query of [secret, "红伞，是暗号"]) {
        const result = compile({ ...input, intent: "draft", sources: [], turns: [
          { calls: [{ id: "call_1", query }], results: [{ id: "call_1", sources: [] }] },
        ] });
        expect(result).toMatchObject({ kind: "blocked", manifest: [
          { role: "tool-query", state: "blocked", reason: "locked-material" },
        ] });
        expect(result).not.toHaveProperty("request");
      }
    });
  }

  it("整章只提前接纳本章标题，卷末不越卷，全局讨论不凭标题自行解密", () => {
    const next = { ...second, title: secret, volumeId: "v2" };
    const snapshot = { ...base, volumes: [...volumes, { id: "v2", index: 1 }], chapters: [next, first] };
    expect(ready(snapshot).publicTerms).toEqual(new Set(["茶寮"]));
    expect(ready(snapshot, { kind: "chapter", chapterId: next.id }).publicTerms).toEqual(new Set(["茶寮", secret]));
    expect(ready(snapshot, { kind: "new", volumeId: "v1", pov: null, worldAsOf: null }).publicTerms).toEqual(new Set(["茶寮"]));
    expect(ready(snapshot, { kind: "discussion" }).publicTerms.has(secret)).toBe(false);
    expect(ready({ ...snapshot, chapters: [first, { ...next, body: next.body + `众人都知道${secret}。` }] },
      { kind: "discussion" }).publicTerms.has(secret)).toBe(false);
    const spoken = { ...snapshot, chapters: [first, { ...next, body: next.body + `“${secret}。”` }] };
    expect(ready(spoken, { kind: "discussion" }).publicTerms.has(secret)).toBe(true);
    expect(ready({ ...spoken, privateNotes: ["红伞"] }, { kind: "discussion" }).publicTerms.has(secret)).toBe(false);
  });

  it("旧关联稿调用未提供阅读目标时，只有无事实卡本名可以直接豁免", () => {
    const snapshot = { ...base, entities: [card] };
    const bodies = [`%% ${card.name}\n%% ${secret}\n%% ${second.title}`];
    expect(privateNoteRanges.literals(snapshot, bodies)).toEqual(new Set([secret, second.title]));
  });

  it("只取光标前的规范化正文，不能从批注、隔离锚点或跨缺口拼出别名", () => {
    const body = `%% ${secret}\n🌂红伞，是暗号。红伞遮住了暗号。`;
    const at = (offsetU16: number) => ({ kind: "position", chapterId: first.id, offsetU16 } as const);
    const snapshot = { ...base, chapters: [{ ...first, body, pov: { mode: "omniscient" } as const }], entities: [card] };
    const end = body.indexOf("。");
    expect(ready(snapshot, at(end - 1)).publicTerms.has(secret)).toBe(false);
    expect(ready(snapshot, at(end)).publicTerms.has(secret)).toBe(false);
    expect(ready(snapshot, at(end + 1)).publicTerms.has(secret)).toBe(true);
    const hidden = ["红伞，是暗号", "遮住了"].map((quote) => ({
      ...fact, id: quote, readerFrom: null, source: { chapter: first.id, quote },
    }));
    const guarded = ready({ ...snapshot, entities: [{ ...card, aliases: [secret, "红伞暗号"], facts: hidden }] }, at(body.length));
    expect(guarded.publicTerms.has(secret)).toBe(false);
    expect(guarded.publicTerms.has("红伞暗号")).toBe(false);
  });

  it("本名可凭视角、出场或可见事实确认，别名必须有独立可见字样", () => {
    const pov = { mode: "first_person", entity: card.id } as const;
    const next = { kind: "new", volumeId: "v1", pov, worldAsOf: null } as const;
    const hidden = { ...fact, readerFrom: null };
    const snapshot = { ...base, entities: [{ ...card, facts: [hidden] }] };
    expect(ready(snapshot, next).publicTerms).toEqual(new Set(["茶寮", "渡江", card.name]));
    expect(ready({ ...base, entities: [{ ...card, name: "老崔", facts: [hidden] }] },
      { ...next, pov: null }).publicTerms.has("老崔")).toBe(true);
    const visible = { ...fact, text: `他说${secret}。`, knowledge: { learned: [{ who: "witness", at: start }] } };
    const witnessed = { ...base, entities: [{ ...card, facts: [visible] }] };
    const witness = { ...next, pov: { ...pov, entity: "witness" } };
    expect(ready(witnessed, witness).publicTerms).toEqual(new Set(["茶寮", "渡江", card.name, secret]));
    expect(ready(witnessed, next).publicTerms.has(secret)).toBe(false);
    expect(ready({ ...base, entities: [{ ...card, facts: [fact] }] }, { ...next, pov: null }).publicTerms.has(secret)).toBe(false);
  });

  it("关联候选复用目标视图，回溯到事实生效前时重新隔离别名", () => {
    const later = { chapter: second.id, edge: "start" } as const;
    const snapshot = { ...base, chapters: [first, { ...second, body: "天亮了。" }], entities: [
      { ...card, facts: [{ ...fact, text: `约定${secret}。`, validFrom: later, readerFrom: later }] },
    ] };
    const body = `${clean}\n%% ${secret}`;
    const object = { kind: "candidate", versionId: "v2", body, text: clean, range: { fromU16: 0, toU16: clean.length } } as const;
    const now = { kind: "new", volumeId: "v1", pov: null, worldAsOf: null } as const;
    const past = { ...now, worldAsOf: start };
    expect(privateNoteRanges.literals(ready(snapshot, now).publicTerms, [body])).toEqual(new Set());
    expect(privateNoteRanges.literals(ready(snapshot, past).publicTerms, [body])).toEqual(new Set([secret]));
    const task = { snapshot, intent: "revise", system: "写作", instruction: "继续。", tools: true,
      sources: [{ id: "candidate", role: "task-object", object }],
      turns: [{ calls: [{ id: "call_1", query: secret }], results: [{ id: "call_1", sources: [] }] }] } as const;
    expect(compile({ ...task, target: now })).toMatchObject({
      kind: "approved", request: { turns: [{ calls: [{ query: secret }] }] },
    });
    expect(compile({ ...task, target: past })).toMatchObject({ kind: "blocked", manifest: [{ reason: "locked-material" }] });
  });

  it("即使事实声明已公开，也不能把批注行当成可见的事实来源", () => {
    const snapshot = { ...base, entities: [{ ...card, facts: [
      { ...fact, text: `约定${secret}。`, source: { chapter: second.id, quote: secret } },
    ] }] };
    const view = ready(snapshot, { kind: "position", chapterId: second.id, offsetU16: second.body.length });
    expect(view.facts).toEqual([]);
    expect(view.publicTerms.has(secret)).toBe(false);
  });

  it("批注不得借自动事实回流，也不能用已撤销的事实继续证明别名", () => {
    const chapter = { ...first, body: `%% ${secret}\n%% 秘密口令` };
    const snapshot = { ...base, chapters: [chapter], entities: [
      { ...card, facts: [{ ...fact, text: `秘密口令是${secret}。` }] },
    ] };
    const at = { kind: "position", chapterId: first.id, offsetU16: chapter.body.length } as const;
    const view = ready(snapshot, at);
    expect(view.facts).toEqual([]);
    expect(view.publicTerms.has(secret)).toBe(false);
    const result = compile({ snapshot, target: at, intent: "draft", sources: [], system: "写作", instruction: "继续。" });
    expect(result.kind).toBe("approved");
    expect(JSON.stringify(result)).not.toContain(secret);
  });
});

describe("P0-R4-02 别名的正文依据受阅读进度、世界时点和来源视角限制", () => {
  const secret = "红伞是暗号";
  const cui = { mode: "third_limited", entity: "e_cui" } as const;
  const lu = { mode: "third_limited", entity: "e_lu" } as const;
  const all = { mode: "omniscient" } as const;
  const first = { ...makeChapter("ch_1", 1, "茶寮", "老崔心想，只有我知道红伞是暗号，绝不能告诉陆沉。"), pov: cui };
  const second = { ...makeChapter("ch_2", 2, "渡江", "老崔把门闩推了回去。"), pov: lu };
  const third = makeChapter("ch_3", 3, "夜雨", `%% ${secret}`);
  const target = { kind: "position", chapterId: second.id, offsetU16: 0 } as const;
  const start = { chapter: first.id, edge: "start" } as const;
  const snapshot = {
    volumes, chapters: [first, second, third], diagnostics: [],
    entities: [
      { id: cui.entity, name: "老崔", aliases: [secret, "锦娘"], facts: [] },
      { id: lu.entity, name: "陆沉", facts: [] },
    ],
  };

  function terms(book: NarrativeSnapshot) {
    const view = viewAt(book, target);
    if (view.kind !== "ready") throw new Error(JSON.stringify(view.diagnostics));
    return view.publicTerms;
  }

  it.each([
    { label: "陆沉", pov: lu, worldAsOf: null },
    { label: "未指定人物", pov: null, worldAsOf: null },
    { label: "老崔回溯", pov: cui, worldAsOf: start },
    { label: "全知回溯", pov: all, worldAsOf: start },
  ])("$label 不能用未获准的内心话解除批注保护", ({ pov, worldAsOf }) => {
    const book = { ...snapshot, chapters: [first, { ...second, pov, worldAsOf }, third] };
    expect(terms(book).has(secret)).toBe(false);
    const input = { snapshot: book, target, system: "协助写作。", intent: "revise", sources: [
      { id: "official", role: "task-object", object: { kind: "chapter", chapterId: second.id,
        fileHashHex: second.fileHashHex, text: second.body, range: { fromU16: 0, toU16: second.body.length } } },
    ] } as const;
    expect(compile({ ...input, instruction: "改得简短些。" }).kind).toBe("approved");
    const result = compile({ ...input, instruction: `别写出${secret}。` });
    expect(result).toMatchObject({ kind: "blocked", manifest: [{ id: "instruction", reason: "locked-material" }] });
    expect(result).not.toHaveProperty("request");
  });

  const alias = "白衣判官";
  const action = `${alias}推开门。`;
  const future = { chapter: third.id, edge: "start" } as const;
  function aliasBook(source: BookChapterDocument): NarrativeSnapshot {
    return {
      ...snapshot, chapters: [source, second, { ...third, body: `%% ${alias}` }],
      entities: [...snapshot.entities, { id: "e_judge", name: "沈衡", aliases: [alias], facts: [] }],
    };
  }

  it.each([
    { label: "其他角色的多句独白", source: { ...first, body: `他心想：“不行。${action}得赶快离开。”` } },
    { label: "跨场景的动作", source: { ...first, body: action,
      povChanges: [{ at: { chapter: first.id, after: alias }, pov: lu }] } },
    { label: "第一章的预叙", source: { ...first, body: action, worldAsOf: future } },
    { label: "切换到同视角后的预叙", source: { ...first, body: `雨停了。${action}`,
      povChanges: [{ at: { chapter: first.id, after: "雨停了。" }, pov: lu, worldAsOf: future }] } },
  ])("P0-R5-02 $label 不能让陆沉在第二章获知批注中的别名", ({ source }) => {
    const book = aliasBook(source);
    expect(terms(book).has(alias)).toBe(false);
    const input = { snapshot: book, target, system: "协助写作。", intent: "draft", sources: [] } as const;
    expect(compile({ ...input, instruction: "继续写。" }).kind).toBe("approved");
    const result = compile({ ...input, instruction: `别写出${alias}。` });
    expect(result).toMatchObject({ kind: "blocked", manifest: [{ id: "instruction", reason: "locked-material" }] });
    expect(result).not.toHaveProperty("request");
  });

  it("P0-R6-01 同为阿乔视角也不能凭阿锦独有的感知公开后章批注中的别名", () => {
    const pov = { mode: "third_limited", entity: "e_qiao" } as const;
    const source = { ...first, pov, body: "只有阿锦听见白衣判官的脚步声。" };
    const note = { ...third, body: `%% ${alias}` };
    const book = {
      ...snapshot, chapters: [source, { ...second, pov }, note],
      entities: [{ id: pov.entity, name: "阿乔", facts: [] }, { id: "e_jin", name: "阿锦", facts: [] },
        { id: "e_judge", name: "沈衡", aliases: [alias], facts: [] }],
    };
    expect(terms(book).has(alias)).toBe(false);
    const result = compile({ snapshot: book, target, intent: "draft", system: "写作", instruction: `让${alias}出场。`, sources: [] });
    expect(result).toMatchObject({ kind: "blocked", manifest: [{ id: "instruction", reason: "locked-material" }] });
    expect(result).not.toHaveProperty("request");
    expect(terms({ ...book, chapters: [source, { ...second, pov: all }, note] }).has(alias)).toBe(true);
    const own = { ...source, pov: { ...pov, mode: "first_person" } as const, body: "只有我听见白衣判官的脚步声。" };
    expect(terms({ ...book, chapters: [own, { ...second, pov }, note] }).has(alias)).toBe(true);
  });

  it("P0-R5-02 动作完整落在场景内且来源时点恰好等于当前时点时可确认别名", () => {
    const book = aliasBook({ ...first, body: `${action}雨停了。`, worldAsOf: { chapter: second.id, edge: "start" },
      povChanges: [{ at: { chapter: first.id, after: action }, pov: lu, worldAsOf: future }] });
    expect(terms(book).has(alias)).toBe(true);
  });

  it("同一人物和全知视角可见既往内心，切换场景后按句首视角判断", () => {
    for (const pov of [cui, all]) {
      expect(terms({ ...snapshot, chapters: [first, { ...second, pov }, third] }).has(secret)).toBe(true);
    }
    const lead = "门开了。";
    const changed = { ...first, pov: lu, body: lead + first.body, povChanges: [{ at: { chapter: first.id, after: lead }, pov: cui }] };
    expect(terms({ ...snapshot, chapters: [changed, second, third] }).has(secret)).toBe(false);
  });

  it("跨视角可见动作可确认别名，回溯或来源场景无法定位时不可确认", () => {
    const visible = { ...first, body: "老崔在茶寮门口摆下茶摊，锦娘提着油纸伞走过来。" };
    expect(terms({ ...snapshot, chapters: [visible, second, third] }).has("锦娘")).toBe(true);
    expect(terms({ ...snapshot, chapters: [visible, { ...second, worldAsOf: start }, third] }).has("锦娘")).toBe(false);
    const broken = { ...visible, worldAsOf: { chapter: "missing", edge: "end" } as const };
    expect(terms({ ...snapshot, chapters: [broken, second, third] }).has("锦娘")).toBe(false);
  });

  it("世界时点领先时仍以阅读进度为限，回溯到句中也不能用半句作证", () => {
    const future = { ...second, pov: all, body: "锦娘提着油纸伞走过来。", worldAsOf: { chapter: third.id, edge: "end" } as const };
    expect(terms({ ...snapshot, chapters: [first, future, third] }).has("锦娘")).toBe(false);
    const partial = { ...second, pov: all, worldAsOf: { chapter: first.id, after: secret } };
    expect(terms({ ...snapshot, chapters: [first, partial, third] }).has(secret)).toBe(false);
  });
});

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
      volumes,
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
