import { describe, expect, it } from "vitest";
import type { BookFact, BookNarrativeDiagnostic, BookPovSpec } from "@zhibi/book";
import {
  compile, resolvePoint, resolveQuote, selectionBoundaries, viewAt,
  type CompileInput, type NarrativeChapter, type NarrativeSnapshot, type NarrativeTarget,
  type NarrativeSource, type QuoteEvidence, type TextRange,
} from "../src/index.js";

const fold = "老崔把信纸折了两次。";
const secret = "崔掌柜是副统领的弟弟。";
const letter = `家书写明，${secret}`;
const learned = "陆沉读完了那封家书。";
const privateText = "袖中藏着另一封密令。";
const privateRaw = "他心里记得密令上写着乙卯。";
const inner = "他在心底发誓绝不回京。";
const note = "章记本机谜底青鹤";
const outline = "伏笔等到大结局才解开";
const cui: BookPovSpec = { mode: "third_limited", entity: "e_cui" };
const lu: BookPovSpec = { mode: "first_person", entity: "e_luchen" };
const all: BookPovSpec = { mode: "omniscient" };
const start = { chapter: "ch_inn", edge: "start" } as const;
const flashback = { chapter: "ch_inn", edge: "end" } as const;
const kinship: BookFact = {
  id: "f_cui_kinship", slot: "kinship_deputy", text: secret, validFrom: start,
  readerFrom: { chapter: "ch_letter", after: letter },
  knowledge: { learned: [{ who: "e_cui", at: start }, { who: "e_luchen", at: { chapter: "ch_show", after: learned } }] },
  source: { chapter: "ch_letter", quote: letter },
};
const privateFact: BookFact = {
  id: "f_private", text: privateText, validFrom: start, readerFrom: null,
  knowledge: { learned: [], commonFrom: start }, source: { chapter: "ch_inn", quote: privateRaw },
};
const common: BookFact = {
  id: "f_common", text: "茶寮开着。", validFrom: start, readerFrom: start,
  knowledge: { learned: [], commonFrom: start }, source: "author",
};

function chapter(id: string, order: number, body: string, pov: BookPovSpec | null): NarrativeChapter {
  return { id, volumeId: "v1", order, body, pov, worldAsOf: null, povChanges: [], hasOrderConflict: false, fileHashHex: `hash_${id}` };
}
const inn = { ...chapter("ch_inn", 10, `${fold}${inner}${privateRaw}`, cui), note };
const reveal = chapter("ch_letter", 20, `𠮷打开了门。${letter}门外有脚步声。`, cui);
const show = chapter("ch_show", 30, `灯亮了。${learned}天快亮了。`, lu);
const snapshot: NarrativeSnapshot = {
  volumes: [{ id: "v1", index: 0 }, { id: "v2", index: 1 }],
  chapters: [show, inn, reveal], entities: [{ id: "e_cui", facts: [kinship, privateFact, common] }],
  diagnostics: [], privateNotes: [outline],
};
const next = (pov: BookPovSpec | null): NarrativeTarget => ({ kind: "new", volumeId: "v1", pov, worldAsOf: null });
const at = (chapterId: string, offsetU16: number): NarrativeTarget => ({ kind: "position", chapterId, offsetU16 });
const exact = (body: string, quote: string): TextRange => {
  const fromU16 = body.indexOf(quote);
  if (fromU16 === -1) throw new Error("测试引文不在样书中");
  return { fromU16, toU16: fromU16 + quote.length };
};
const evidence = (chapter: NarrativeChapter, quote: string): QuoteEvidence => ({
  ref: { chapter: chapter.id, quote }, range: exact(chapter.body, quote), fileHashHex: chapter.fileHashHex,
});
const folded = { ...evidence(inn, fold), ref: { chapter: inn.id, quote: fold, suffix: `${inner}${privateRaw}` } };
const revealed = evidence(reveal, letter);
const hidden = evidence(inn, privateRaw);
const options = (target: NarrativeTarget): CompileInput => ({
  snapshot, target, intent: "draft", system: "只写正文。", instruction: "接着写。", tools: true,
  observations: [{ evidence: folded, audience: "public" }, { evidence: hidden, audience: "public" }],
  sources: [
    { role: "context", id: "local-fold", evidence: folded },
    { role: "search", id: "local-secret", evidence: revealed },
    { role: "style-example", id: "local-private", evidence: hidden },
    { role: "history", id: "local-history", text: `${privateRaw}${note}。${outline}。${inner}${fold}` },
  ],
});
function approved(input: CompileInput) {
  const output = compile(input);
  if (output.kind !== "approved") throw new Error(`Unexpected block: ${JSON.stringify(output.diagnostics)}`);
  return output;
}
function visibleIds(book: NarrativeSnapshot, target: NarrativeTarget) {
  const view = viewAt(book, target);
  if (view.kind !== "ready") throw new Error(`Unexpected block: ${JSON.stringify(view.diagnostics)}`);
  return view.facts.map(({ fact }) => fact.id);
}

const innEnd = at(inn.id, inn.body.length);
const revealAt = exact(reveal.body, letter);
const learnAt = exact(show.body, learned);
const matrix: readonly [string, NarrativeTarget, boolean, boolean][] = [
  ["茶寮本人知情但未揭示", innEnd, false, false],
  ["家书差一个字之前", at(reveal.id, revealAt.toU16 - 1), false, false],
  ["揭示句末端老崔可用", at(reveal.id, revealAt.toU16), true, true],
  ["陆沉尚未读信", at(show.id, learnAt.fromU16), false, false],
  ["陆沉读信后", at(show.id, learnAt.toU16), true, true],
  ["回退光标", at(show.id, learnAt.toU16 - 1), false, false],
  ["闪回仍依茶寮世界时点", { kind: "new", volumeId: "v1", pov: lu, worldAsOf: flashback }, false, false],
  ["全知闪回知已生效身世，但彼时尚无家书原句", { kind: "new", volumeId: "v1", pov: all, worldAsOf: flashback }, true, false],
  ["全知可用已生效已揭示事实", next(all), true, true],
  ["未知视角只给公共事实与已证实观察", next(null), false, false],
  ["有限视角人物未知", next({ mode: "first_person" }), false, false],
];

describe("家书矩阵：逐轮检查未包装的最终请求", () => {
  for (const [name, target, visible, rawVisible] of matrix) {
    it(name, () => {
      const input = options(target);
      const followup = {
        calls: [{ id: "call_one", query: "信纸" }, { id: "call_two", query: privateText }],
        results: [
          { id: "call_one", sources: [
            { role: "tool-result", id: "tool-fold", evidence: folded },
            { role: "tool-result", id: "tool-secret", evidence: revealed },
            { role: "tool-result", id: "tool-private", evidence: hidden },
          ] },
          { id: "call_two", sources: [{ role: "tool-result", id: "untrusted", evidence: hidden }] },
        ],
      } as const;
      const first = approved(input);
      const second = approved({ ...input, turns: [followup] });
      for (const { request } of [first, second]) {
        const json = JSON.stringify(request);
        expect(Object.keys(request).sort()).toEqual(["prompt", "system", "tools", "turns"]);
        expect(request.prompt).toContain(fold);
        expect(request.prompt).toContain(common.text);
        expect(request.prompt.includes(secret)).toBe(visible);
        expect(request.prompt.includes(letter)).toBe(rawVisible);
        for (const forbidden of [inner, privateRaw, privateText, note, outline, "local-", "tool-fold", "ch_inn", "e_cui",
          "call_two", "hash_", "<epistemic_blindspot>"]) expect(json).not.toContain(forbidden);
      }
      expect(first.request.turns).toEqual([]);
      expect(second.request.turns).toEqual([{
        calls: [{ id: "call_one", query: "信纸" }], results: [{ id: "call_one", text: rawVisible ? `${fold}\n${letter}` : fold }],
      }]);
      expect(second.manifest.find(({ id }) => id === "tool-fold")).toMatchObject({ state: "included", text: fold, range: folded.range });
      expect(second.manifest.find(({ id }) => id === "tool-private")).toMatchObject({ state: "omitted" });
    });
  }
});

describe("快照位置与选择范围", () => {
  it("空书直接起草，不添加不存在的风格和前文", () => {
    const empty = { ...snapshot, chapters: [], entities: [], privateNotes: [] };
    const result = approved({ ...options(next(null)), snapshot: empty, sources: [], observations: [] });
    expect(result.request.prompt).toBe("【本次要求】\n接着写。");
    expect(viewAt(empty, { kind: "new", volumeId: "missing", pov: null, worldAsOf: null }).kind).toBe("blocked");
    expect(viewAt(empty, { kind: "discussion" }).kind).toBe("ready");
  });

  it("重写整章止于前章末，卷末不等于全书末；重叠引文也须唯一消歧", () => {
    const body = "𠮷aaa。再来aaa。";
    const formal = chapter("repeat", 10, body, null);
    const book = { ...snapshot, chapters: [formal], entities: [] };
    const ref = { chapter: formal.id, quote: "aa" };
    expect(resolveQuote(book, ref)).toBeNull();
    expect(resolveQuote(book, { ...ref, prefix: "𠮷", suffix: "a。" })?.range).toEqual({ fromU16: 2, toU16: 4 });
    expect(resolvePoint(book, { chapter: formal.id, after: "aa", prefix: "𠮷" })?.offsetU16).toBe(4);
    expect(resolvePoint(book, { chapter: formal.id, after: "aa", prefix: "错别字" })).toBeNull();
    expect(viewAt(book, at(formal.id, 1)).kind).toBe("blocked");
    expect(viewAt(snapshot, { kind: "chapter", chapterId: reveal.id })).toMatchObject({
      kind: "ready", reading: { chapterId: inn.id, offsetU16: inn.body.length }, pov: cui,
    });
    const earlier = { ...snapshot, chapters: [inn, { ...reveal, volumeId: "v2" }, { ...show, volumeId: "v2" }] };
    expect(visibleIds(earlier, next(all))).toEqual([common.id]);
    expect(visibleIds({ ...snapshot, chapters: [{ ...inn, pov: all }, show, reveal] }, innEnd)).toEqual([common.id]);
  });

  it("场景切换和揭示前、原句、揭示后分开，未解析或重复切换暂停", () => {
    const turn = { at: { chapter: reveal.id, after: letter }, pov: lu, worldAsOf: flashback };
    const book = { ...snapshot, chapters: [inn, { ...reveal, povChanges: [turn] }, show] };
    const range = { chapterId: reveal.id, fromU16: 0, toU16: reveal.body.length };
    expect(selectionBoundaries(book, range)).toMatchObject({ kind: "ready", segments: [
      { fromU16: 0, toU16: revealAt.fromU16 }, revealAt, { fromU16: revealAt.toU16, toU16: reveal.body.length },
    ] });
    expect(viewAt(book, at(reveal.id, revealAt.toU16))).toMatchObject({ kind: "ready", world: { chapterId: inn.id }, pov: lu });
    const unsafe = { ...book, chapters: [inn, { ...reveal, povChanges: [turn, turn] }, show] };
    expect(viewAt(unsafe, at(reveal.id, revealAt.toU16)).kind).toBe("blocked");
    expect(selectionBoundaries(unsafe, range).kind).toBe("blocked");
    const unresolved = { ...book, chapters: [inn, { ...reveal, worldAsOf: { chapter: "missing", after: letter } }, show] };
    expect(viewAt(unresolved, at(reveal.id, 0)).kind).toBe("blocked");
  });

  it("同卷顺序冲突与重复章身份不凭数组顺序授权", () => {
    const book = { ...snapshot, chapters: [inn, { ...reveal, order: inn.order }, show] };
    expect(viewAt(book, at(reveal.id, reveal.body.length)).kind).toBe("blocked");
    expect(resolveQuote(book, revealed.ref)).toBeNull();
    expect(visibleIds(book, next(all))).toEqual([]);
    expect(resolveQuote({ ...snapshot, chapters: [inn, reveal, reveal] }, revealed.ref)).toBeNull();
  });
});

describe("证据失配与任务来源", () => {
  it("当前来源和揭示句同时改动：锁住新旧原文，只隔离可证实的缺口", () => {
    const replacement = "信中是宣抚使和兄长的往事。";
    const before = "门口风停了。";
    const after = "又响了三下。";
    const changed = { ...reveal, fileHashHex: "edited", body: `${before}${replacement}${after}${fold}` };
    const ref = { chapter: changed.id, prefix: before, suffix: after };
    const fact = { ...kinship, source: { ...ref, quote: letter }, readerFrom: { ...ref, after: letter } };
    const book = { ...snapshot, chapters: [inn, changed, show], entities: [{ id: "e_cui", facts: [fact] }] };
    const now = evidence(changed, replacement);
    const action = evidence(changed, fold);
    const input: CompileInput = {
      ...options(next(all)), snapshot: book,
      observations: [{ audience: "public", evidence: now }, { audience: "public", evidence: action }],
      sources: [
        { id: "old", role: "search", evidence: revealed }, { id: "new", role: "context", evidence: now },
        { id: "fold", role: "context", evidence: action }, { id: "old-history", role: "history", text: `${secret}${letter}${replacement}` },
      ],
    };
    const output = approved(input);
    expect(output.diagnostics.map(({ code }) => code)).toContain("unresolved-source");
    expect(output.request.prompt).toContain(fold);
    expect(output.request.prompt).not.toContain(secret);
    expect(output.request.prompt).not.toContain(replacement);
    expect(compile({ ...input, instruction: `照着${replacement}写` }).kind).toBe("blocked");
    expect(compile({ ...input, sources: [{ id: "selected", required: true, role: "context", evidence: now }] }).kind).toBe("blocked");
  });

  it("单独改动揭示句、时点、哈希或正文范围均不能沿用历史授权", () => {
    const altered = { ...kinship, readerFrom: { chapter: reveal.id, after: "不再存在的揭示。" } };
    const book = { ...snapshot, entities: [{ id: "e_cui", facts: [altered] }] };
    expect(viewAt(book, next(all))).toMatchObject({ kind: "ready", facts: [], diagnostics: [{ code: "unresolved-point" }] });
    const wrong = { ...folded, fileHashHex: "old" };
    for (const evidence of [wrong, { ...folded, range: { fromU16: 1, toU16: fold.length } }]) {
      const input = { ...options(innEnd), sources: [{ id: "bad", role: "context", evidence }] } as const;
      expect(approved(input).request.prompt).not.toContain(fold);
    }
    expect(approved({ ...options(next(all)), snapshot: book }).request.prompt).not.toContain(secret);
    const stale = { ...snapshot, chapters: [inn, reveal, { ...show, body: "陆沉没有读那封信。" }] };
    expect(visibleIds(stale, next(all))).toEqual([common.id]);
  });

  it("仅矛盾的有效槽撤下，旧值 validTo 不含端点；私有的冲突值不能补出旧值", () => {
    const incompatible = { ...kinship, id: "another", text: "不是兄弟。", source: "author", readerFrom: null } as const;
    const book = (other: BookFact) => ({ ...snapshot, entities: [{ id: "e_cui", facts: [kinship, common, other] }] });
    expect(visibleIds(book(incompatible), next(cui))).toEqual([common.id]);
    expect(visibleIds(book({ ...incompatible, validTo: { chapter: show.id, edge: "start" } }), at(show.id, learnAt.toU16)))
      .toEqual([kinship.id, common.id]);
  });

  it("损坏条目只用于阻止，未能界定权限时暂停；诊断可在书清单或实体读结果", () => {
    const diagnostic: BookNarrativeDiagnostic = {
      code: "INVALID_FACT", category: "entity", field: "facts[0].knowledge", diagnosticPath: "codex/example.yaml",
      entityId: "e", factId: "bad", evidence: { text: secret, source: revealed.ref }, message: "无效", previewable: true,
    };
    const book = { ...snapshot, entities: [{ id: "e", facts: [], diagnostics: [diagnostic] }] };
    const output = approved({ ...options(next(all)), snapshot: book, observations: [
      { audience: "public", evidence: folded }, { audience: "public", evidence: revealed },
    ] });
    expect(output.request.prompt).toContain(fold);
    expect(output.request.prompt).not.toContain(secret);
    expect(compile({ ...options(next(all)), snapshot: { ...book, diagnostics: [{ ...diagnostic, evidence: undefined }] } }).kind).toBe("blocked");
    const invalid = { ...diagnostic, code: "INVALID_POV_CHANGE", category: "chapter", chapterId: inn.id } as const;
    expect(viewAt({ ...snapshot, diagnostics: [invalid] }, innEnd).kind).toBe("blocked");
  });

  it("无明示现场授权不带同视角原文；单场授权不跨人、不默认常识，私密邻句不随行", () => {
    const bulk = evidence(inn, fold + inner);
    const context = (evidence: QuoteEvidence) => [{ role: "context", id: "context", evidence }] as const;
    expect(approved({ ...options(innEnd), sources: context(folded), observations: [] }).request.prompt).not.toContain(fold);
    for (const target of [next(lu), next(null)]) {
      const input = { ...options(target), sources: context(folded), observations: [{ audience: "scene", evidence: folded }] } as const;
      expect(approved(input).request.prompt).not.toContain(fold);
    }
    const same = approved({ ...options(innEnd), sources: context(folded), observations: [{ audience: "scene", evidence: folded }] });
    expect(same.request.prompt).toContain(fold);
    const many = approved({ ...options(innEnd), sources: context(bulk), observations: [{ audience: "public", evidence: bulk }] });
    expect(many.request.prompt).not.toContain(fold);
    expect(many.request.prompt).not.toContain(inner);
    const later = evidence(show, learned);
    const early = approved({ ...options(innEnd), sources: context(later), observations: [{ audience: "public", evidence: later }] });
    expect(early.request.prompt).not.toContain(learned);
    const earlier = approved({ ...options({ kind: "new", volumeId: "v1", pov: all, worldAsOf: flashback }),
      sources: context(later), observations: [{ audience: "public", evidence: later }] });
    expect(earlier.request.prompt).not.toContain(learned);
  });

  it("作者点名、方向、历史、意见、文风与候选改稿分别受本轮约束", () => {
    const input = options(innEnd);
    for (const text of [secret, letter, privateText, privateRaw, note, outline, inner, learned]) {
      expect(compile({ ...input, instruction: `请明确使用${text}` }).kind, text).toBe("blocked");
    }
    expect(compile({ ...input, sources: [{ id: "choice-1", role: "decision", text: `采用：${secret}` }] }).kind).toBe("blocked");
    for (const role of ["history", "review", "style"] as const) {
      const result = approved({ ...input, sources: [{ role, id: "mixed", text: `保留停顿。${secret}${privateRaw}` }] });
      expect(result.request.prompt).toContain("保留停顿。");
      expect(result.request.prompt).not.toContain(secret);
      expect(result.request.prompt).not.toContain(privateRaw);
    }
    const candidate = `${fold}${secret}`;
    const object = { kind: "candidate", versionId: "local-v2", body: candidate, range: exact(candidate, secret), text: secret } as const;
    const task = { id: "candidate", role: "task-object", object } as const;
    expect(compile({ ...input, sources: [task] }).kind).toBe("blocked");
    const update = { ...object, text: fold, range: exact(candidate, fold) };
    const output = approved({ ...input, sources: [{ ...task, object: update }] });
    expect(output.request.prompt).toContain(fold);
    expect(output.request.prompt).not.toContain(secret);
    expect(output.request.prompt).not.toContain("local-v2");
  });

  it("换视角或回退后不通过候选、查询词带回早前未授权的原句或私有片段", () => {
    const input = options(innEnd);
    for (const text of [inner, learned, "副统领的弟弟", "密令上写着乙卯"]) {
      const body = `备选：${text}。`;
      const object = { kind: "candidate", versionId: "parent-b", body, range: exact(body, text), text } as const;
      const output = compile({ ...input, sources: [{ role: "task-object", id: "parent-b", object }] });
      expect(output.kind, text).toBe("blocked");
      const tool = { calls: [{ id: "ask", query: text }], results: [{ id: "ask", sources: [] }] };
      expect(approved({ ...input, turns: [tool] }).request.turns, text).toEqual([]);
    }
  });

  it("同一失效原句兼作揭示点时，准确来源邻文可缩小隔离；无法举证则隔离全章", () => {
    const revised = "正文外改后的真相。";
    const left = "甲。";
    const right = "乙。";
    const changed = { ...reveal, body: `${left}${revised}${right}${fold}` };
    const action = evidence(changed, fold);
    const fact = { ...kinship, source: { ...revealed.ref, prefix: left, suffix: right } };
    const request: CompileInput = { ...options(next(all)),
      snapshot: { ...snapshot, chapters: [inn, changed, show], entities: [{ id: "c", facts: [fact] }] },
      sources: [{ role: "context", id: "action", evidence: action }], observations: [{ audience: "public", evidence: action }],
    };
    expect(approved(request).request.prompt).toContain(fold);
    const noContext = { ...request.snapshot, entities: [{ id: "c", facts: [kinship] }] };
    expect(approved({ ...request, snapshot: noContext }).request.prompt).not.toContain(fold);
    expect(compile({ ...request, instruction: revised }).kind).toBe("blocked");
  });

  it("失效依据只有单侧邻文时隔离该段，另一段的公开动作仍可查", () => {
    const revised = "新写的机密身份。";
    const left = "窄门打开。";
    const changed = { ...reveal, body: `${left}${revised}\n${fold}` };
    const action = evidence(changed, fold);
    const raw = evidence(changed, revised);
    const fact = { ...kinship, source: { ...revealed.ref, prefix: left } };
    const output = approved({ ...options(next(all)),
      snapshot: { ...snapshot, chapters: [inn, changed, show], entities: [{ id: "c", facts: [fact] }] },
      sources: [{ id: "raw", role: "context", evidence: raw }, { role: "context", id: "action", evidence: action }],
      observations: [{ audience: "public", evidence: action }, { audience: "public", evidence: raw }],
    });
    expect(output.request.prompt).toContain(fold);
    expect(output.request.prompt).not.toContain(revised);
  });

  it("工具原句在回退与旧文件哈希下重审，结果不借任务历史续接", () => {
    const followup = { calls: [{ id: "q", query: "纸" }], results: [{ id: "q", sources: [
      { role: "tool-result", id: "hit-1", evidence: folded }, { role: "tool-result", id: "hit-2", evidence: revealed },
    ] }] } as const;
    const input = { ...options(next(lu)), turns: [followup] };
    expect(approved(input).request.turns[0]?.results[0]?.text).toBe(`${fold}\n${letter}`);
    const back = approved({ ...input, target: innEnd });
    expect(back.request.turns[0]?.results[0]?.text).toBe(fold);
    expect(JSON.stringify(back.request)).not.toContain(secret);
    const newer = { ...snapshot, chapters: [inn, { ...reveal, fileHashHex: "new" }, show] };
    const checked = approved({ ...input, snapshot: newer });
    expect(checked.request.turns[0]?.results[0]?.text).toBe(fold);
    expect(checked.manifest.find(({ id }) => id === "hit-2")).toMatchObject({ state: "omitted", reason: "stale-source" });
  });

  it("揭示时点本身不会授权另一句无关私密原文；不会把多句长来源作为获准动作", () => {
    const publicPlan = { ...common, readerFrom: { chapter: inn.id, after: inner } };
    const publicLong = { ...common, id: "second", text: "天色昏暗。", source: { chapter: inn.id, quote: fold + inner } };
    const book = { ...snapshot, entities: [{ id: "c", facts: [publicPlan, publicLong] }] };
    const result = approved({ ...options(next(all)), snapshot: book, observations: [], sources: [
      { id: "not-source", role: "search", evidence: evidence(inn, inner) },
      { id: "many", role: "search", evidence: evidence(inn, fold + inner) },
    ] });
    expect(result.request.prompt).toContain(common.text);
    expect(result.request.prompt).toContain(publicLong.text);
    expect(result.request.prompt).not.toContain(inner);
  });

  it("未选章讨论只给已有书公开常识，不附场景、人物内心或未获准设定", () => {
    const output = approved({ ...options({ kind: "discussion" }), intent: "discuss", sources: [
      { role: "context", id: "action", evidence: folded }, { role: "context", id: "letter", evidence: revealed },
    ] });
    expect(output.request.prompt).toContain(common.text);
    for (const forbidden of [fold, secret, letter, privateText, privateRaw]) expect(output.request.prompt).not.toContain(forbidden);
  });

  it("正式四字返修只给目标范围，不附邻文，不接受越区、跨界或旧范围", () => {
    const text = "把信纸折";
    const range = exact(inn.body, text);
    const object = { kind: "chapter", chapterId: inn.id, fileHashHex: inn.fileHashHex, text, range } as const;
    const task = { id: "selected", role: "task-object", object } as const;
    const input = { ...options(at(inn.id, range.fromU16)), intent: "revise", instruction: "克制一点", observations: [], sources: [task] } as const;
    const output = approved(input);
    expect(output.request.prompt).toContain(text);
    expect(output.request.prompt).not.toContain(fold);
    expect(output.request.prompt).not.toContain(inner);
    expect(compile({ ...input, target: at(inn.id, 0) }).kind).toBe("blocked");
    expect(compile({ ...input, sources: [{ ...task, object: { ...object, text: "换了原文" } }] }).kind).toBe("blocked");
    const full = { ...object, chapterId: reveal.id, fileHashHex: reveal.fileHashHex, text: reveal.body, range: exact(reveal.body, reveal.body) };
    const crossing = compile({ ...input, target: { kind: "chapter", chapterId: reveal.id }, sources: [{ ...task, object: full }] });
    expect(crossing).toMatchObject({ kind: "blocked", diagnostics: [{ code: "selection-crosses-boundary" }] });
  });

  it("盲读只给所选稿件和可见观察，去掉作者规划、旧答复、工具与事实提示", () => {
    const text = "雪落在码头。";
    const object = { kind: "candidate", versionId: "latest", body: text, text, range: exact(text, text) } as const;
    const input = { ...options(next(lu)), intent: "review", reviewMode: "blind", instruction: "他其实认出来了。",
      sources: [
        { role: "task-object", id: "candidate", object }, { role: "decision", id: "plan", text: "第三章揭密" },
        { role: "history", id: "answer", text: "上一轮答案" }, { role: "review", id: "comment", text: "这个不对" },
        { role: "context", id: "public", evidence: folded },
      ], turns: [{ calls: [{ id: "call_1", query: "找到线索" }], results: [{ id: "call_1", sources: [] }] }],
    } as const;
    const output = approved(input);
    expect(output.request.tools).toBe(false);
    expect(output.request.turns).toEqual([]);
    expect(output.request.prompt).toContain(text);
    expect(output.request.prompt).toContain(fold);
    for (const excluded of [input.instruction, "上一轮答案", "第三章揭密", "这个不对", secret, common.text]) {
      expect(output.request.prompt).not.toContain(excluded);
    }
  });

  it("可逐次移除事实；先筛权限再按整条优先级取舍，必要项与工具历史超过预算则不签发", () => {
    const input = { ...options(next(lu)), sources: [], omit: ["fact:e_cui:f_cui_kinship", "fact:e_cui:f_common"] };
    const base = approved(input);
    expect(base.request.prompt).not.toContain(secret);
    expect(base.request.prompt).not.toContain(common.text);
    expect(base.manifest.find(({ id }) => id === input.omit[0])?.state).toBe("omitted");
    const maxCharacters = JSON.stringify(base.request).length + 20;
    const sources: NarrativeSource[] = [
      { id: "earlier", role: "history", text: "留下低优先级。", priority: 1 },
      { id: "recent", role: "history", text: "确定高优先级。", priority: 2 },
      { id: "private", role: "history", text: privateText, priority: 5 },
    ];
    const result = approved({ ...input, sources, budget: { maxCharacters } });
    expect(result.request.prompt).toContain("确定高优先级。");
    expect(result.request.prompt).not.toContain("留下");
    expect(result.manifest.find(({ id }) => id === "earlier")).toMatchObject({ state: "omitted", reason: "budget" });
    expect(result.manifest.find(({ id }) => id === "private")).toMatchObject({ state: "omitted", reason: "locked-material" });
    expect(compile({ ...input, budget: { maxTokens: 1 } }).kind).toBe("blocked");
    expect(compile({ ...input, budget: { maxCharacters }, sources: [{ id: "hard", role: "decision", text: "必选".repeat(50) }] }).kind).toBe("blocked");
    const turn = { calls: [{ id: "t1", query: "灯" }], results: [{ id: "t1", sources: [] }] };
    expect(compile({ ...input, budget: { maxCharacters }, turns: [turn] }).kind).toBe("blocked");
    expect(compile({ ...input, turns: [{ ...turn, results: [] }] }).kind).toBe("blocked");
  });
});
