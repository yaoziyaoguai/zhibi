import { describe, expect, it } from "vitest";
import { history, undo } from "@codemirror/commands";
import { EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { privateNoteRanges } from "@zhibi/narrative";
import {
  computeParagraphHunks,
  resolveHunkRange,
  type ParagraphDiffHunk,
} from "../src/renderer/editor-hunk-diff.js";
import {
  hunkDiffField,
  removeHunkEffect,
  setHunkReviewEffect,
} from "../src/renderer/ChapterEditor.js";

function applySingle(doc: string, hunk: ParagraphDiffHunk): string {
  const resolved = resolveHunkRange(doc, hunk);
  if (resolved === null) {
    throw new Error(`Hunk ${hunk.id} 无法定位`);
  }
  return doc.slice(0, resolved.from) + hunk.proposed + doc.slice(resolved.to);
}

function applyAllBackToFront(doc: string, hunks: readonly ParagraphDiffHunk[]): string {
  let out = doc;
  for (let i = hunks.length - 1; i >= 0; i -= 1) {
    const hunk = hunks[i]!;
    out = out.slice(0, hunk.from) + hunk.proposed + out.slice(hunk.to);
  }
  return out;
}

function extractNoteLines(text: string): string[] {
  return privateNoteRanges(text).map(({ fromU16, toU16 }) => text.slice(fromU16, toU16).replace(/(?:\r\n|[\r\n\u2028\u2029])$/u, ""));
}

describe("editor-hunk-diff 段落级原位 Hunk Diff 纯函数契约", () => {
  it("相同文本（含空文本与多段文本）返回 0 Hunk", () => {
    expect(computeParagraphHunks("", "")).toEqual([]);
    const prose = "雨落在瓦檐上。\n\n他推开木门，屋内灯火未熄。\n桌案上放着半封信。";
    expect(computeParagraphHunks(prose, prose)).toEqual([]);
    // 仅尾换行差异且正文未改时不生成噪音 Hunk
    expect(computeParagraphHunks("第一段。\n", "第一段。")).toEqual([]);
  });

  it("增、删、改多段计算精确 UTF-16 坐标并可完整还原目标稿", () => {
    const base = [
      "第一段保持不变。",
      "第二段将被改写。",
      "第三段同样不变。",
      "第四段将被删除。",
      "第五段保持不变。",
    ].join("\n");

    const proposed = [
      "第一段保持不变。",
      "第二段已彻底改写，加入了环境描写。",
      "第三段同样不变。",
      "第五段保持不变。",
      "第六段是文末新增的尾声。",
    ].join("\n");

    const hunks = computeParagraphHunks(base, proposed);
    expect(hunks.map((h) => h.kind)).toEqual(["replace", "delete", "insert"]);

    // 校验每条 Hunk 的精确原文切片与 UTF-16 坐标
    for (const hunk of hunks) {
      expect(base.slice(hunk.from, hunk.to)).toBe(hunk.original);
    }
    expect(hunks[0]!.original).toBe("第二段将被改写。");
    expect(hunks[0]!.proposed).toBe("第二段已彻底改写，加入了环境描写。");
    expect(hunks[1]!.original).toBe("第四段将被删除。\n");
    expect(hunks[1]!.proposed).toBe("");
    expect(hunks[2]!.original).toBe("");
    expect(hunks[2]!.proposed).toBe("\n第六段是文末新增的尾声。");

    // 一次性全部采纳精确得到 proposed
    expect(applyAllBackToFront(base, hunks)).toBe(proposed);
  });

  it("支持文首新增、段间新增、删除末段与空文档起草", () => {
    // 空文档起草
    const draftHunks = computeParagraphHunks("", "开篇第一段。\n第二段。");
    expect(draftHunks).toHaveLength(1);
    expect(draftHunks[0]!.kind).toBe("insert");
    expect(applyAllBackToFront("", draftHunks)).toBe("开篇第一段。\n第二段。");

    // 文首新增
    const headBase = "正文第一段。\n正文第二段。";
    const headProp = "新增序幕。\n正文第一段。\n正文第二段。";
    const headHunks = computeParagraphHunks(headBase, headProp);
    expect(headHunks).toHaveLength(1);
    expect(headHunks[0]!.kind).toBe("insert");
    expect(headHunks[0]!.from).toBe(0);
    expect(headHunks[0]!.to).toBe(0);
    expect(applyAllBackToFront(headBase, headHunks)).toBe(headProp);

    // 段间新增
    const midBase = "第一段。\n第三段。";
    const midProp = "第一段。\n第二段。\n第三段。";
    const midHunks = computeParagraphHunks(midBase, midProp);
    expect(midHunks).toHaveLength(1);
    expect(midHunks[0]!.kind).toBe("insert");
    expect(applyAllBackToFront(midBase, midHunks)).toBe(midProp);

    // 删除末段（精确吞掉前一个换行符）
    const tailBase = "第一段。\n第二段。\n多余尾段。";
    const tailProp = "第一段。\n第二段。";
    const tailHunks = computeParagraphHunks(tailBase, tailProp);
    expect(tailHunks).toHaveLength(1);
    expect(tailHunks[0]!.kind).toBe("delete");
    expect(applyAllBackToFront(tailBase, tailHunks)).toBe(tailProp);
  });

  it("硬性底线：含 %% 独占行批注（含全角缩进、Tab、CRLF、U+2028/U+2029）时 100% 保护不删除不覆盖", () => {
    const base =
      "%% 顶部私密大纲：切勿泄露真凶\n" +
      "第一段原稿。\n" +
      "\u3000\u3000%% 全角缩进批注：主角此刻并不知道信是伪造的\n" +
      " \t%% 混排空白批注：下一章回收玉佩伏笔\n" +
      "第二段原稿。\u2028" +
      "\u3000%% 行分隔符后的私密批注\u2029" +
      "第三段原稿。\n" +
      "%% 文末私密提醒：结尾留白";

    // 模拟 AI 仅看见净稿并大改全部公开段落（输出中不含任何 %% 行）
    const aiProposed = [
      "第一段精修后的新文字，节奏更紧。",
      "第二段彻底重写，补足动作与光影。",
      "第三段精修收束，埋下悬念。",
      "第四段新增尾声。",
    ].join("\n");

    const baseNotes = privateNoteRanges(base);
    expect(baseNotes.length).toBe(5);
    const originalNoteContents = extractNoteLines(base);

    const hunks = computeParagraphHunks(base, aiProposed);
    expect(hunks.length).toBeGreaterThanOrEqual(3);

    // 断言任何 Hunk 都绝不与任意 %% 范围重叠或侵入其内部
    for (const hunk of hunks) {
      for (const note of baseNotes) {
        if (hunk.kind === "insert") {
          expect(note.fromU16 < hunk.from && hunk.from < note.toU16).toBe(false);
        } else {
          expect(hunk.from < note.toU16 && hunk.to > note.fromU16).toBe(false);
        }
      }
    }

    // 1. 一次性全部采纳后，5 条 %% 私密批注 100% 原样保留且依然可被 privateNoteRanges 精确识别
    const afterAll = applyAllBackToFront(base, hunks);
    expect(extractNoteLines(afterAll)).toEqual(originalNoteContents);
    expect(afterAll).toContain("第一段精修后的新文字，节奏更紧。");
    expect(afterAll).toContain("第二段彻底重写，补足动作与光影。");
    expect(afterAll).toContain("第三段精修收束，埋下悬念。");
    expect(afterAll).toContain("第四段新增尾声。");

    // 2. 顺序逐段采纳每条 Hunk，每一步之后 %% 批注都 100% 原样保留
    let sequential = base;
    for (const hunk of hunks) {
      sequential = applySingle(sequential, hunk);
      expect(extractNoteLines(sequential)).toEqual(originalNoteContents);
    }
    expect(sequential).toBe(afterAll);
  });

  it("当 AI 仅省略 %% 批注、篡改 %% 批注或删除所有公开正文时，%% 批注仍 100% 完好", () => {
    const base = "第一段。\r\n\u3000%% 绝对私密\r\n第二段。\r\n%% 尾注";

    // 情况 1：AI 返回完全相同的公开正文（不含 %%）-> 0 Hunk
    expect(computeParagraphHunks(base, "第一段。\n第二段。")).toEqual([]);

    // 情况 2：提案试图改写 %% 行内容 -> 仅改公开段，%% 行纹丝不动
    const tamperHunks = computeParagraphHunks(base, "第一段改。\n%% 被篡改的批注\n第二段。");
    expect(tamperHunks).toHaveLength(1);
    const afterTamper = applyAllBackToFront(base, tamperHunks);
    expect(extractNoteLines(afterTamper)).toEqual(["\u3000%% 绝对私密", "%% 尾注"]);
    expect(afterTamper).not.toContain("被篡改的批注");

    // 情况 3：提案删除全部公开正文 -> 仅删除公开段，所有 %% 行原样存活
    const deleteAllHunks = computeParagraphHunks(base, "");
    const afterDelete = applyAllBackToFront(base, deleteAllHunks);
    expect(extractNoteLines(afterDelete)).toEqual(["\u3000%% 绝对私密", "%% 尾注"]);

    // 情况 4：全文仅有 %% 行且无尾换行时插入正文 -> 自动补换行分隔，绝不污染 %% 行
    const noteOnly = "\u3000%% 仅批注无尾换行";
    const insertIntoNoteOnly = computeParagraphHunks(noteOnly, "新增第一章正文。");
    expect(insertIntoNoteOnly).toHaveLength(1);
    const afterInsert = applyAllBackToFront(noteOnly, insertIntoNoteOnly);
    expect(extractNoteLines(afterInsert)).toEqual(["\u3000%% 仅批注无尾换行"]);
    expect(afterInsert).toBe("\u3000%% 仅批注无尾换行\n新增第一章正文。");
  });

  it("连续逐段采纳（正序、逆序、乱序）在大幅长度偏移后仍能稳定重定位", () => {
    const base = [
      "甲段。",
      "固定过渡一。",
      "乙段将被删掉。",
      "固定过渡二。",
      "丙段较短。",
      "固定过渡三。",
      "丁段结尾。",
    ].join("\n");

    const proposed = [
      "甲段扩写成非常长的一整段，包含大量新增文字以造成显著的 UTF-16 偏移变化！",
      "固定过渡一。",
      "固定过渡二。",
      "新增插段，位于固定过渡二之后。",
      "丙段改写完成。",
      "固定过渡三。",
      "丁段收尾加强。",
    ].join("\n");

    const hunks = computeParagraphHunks(base, proposed);
    expect(hunks.length).toBeGreaterThanOrEqual(4);
    const expected = applyAllBackToFront(base, hunks);
    expect(expected).toBe(proposed);

    // 正序逐段采纳（每采纳一段，后续所有 Hunk 坐标都会偏移）
    let forward = base;
    for (const hunk of hunks) {
      forward = applySingle(forward, hunk);
    }
    expect(forward).toBe(expected);

    // 逆序逐段采纳
    let backward = base;
    for (let i = hunks.length - 1; i >= 0; i -= 1) {
      backward = applySingle(backward, hunks[i]!);
    }
    expect(backward).toBe(expected);

    // 乱序采纳（先中间再首尾）
    const shuffled = [...hunks].sort((a, b) => (a.id > b.id ? -1 : 1));
    const reordered = [shuffled[1]!, shuffled[0]!, ...shuffled.slice(2)];
    let mixed = base;
    for (const hunk of reordered) {
      mixed = applySingle(mixed, hunk);
    }
    expect(mixed).toBe(expected);
  });

  it("resolveHunkRange 冲突拒绝：目标段被改写、转为私密批注、重复段歧义或插槽破裂均返回 null", () => {
    // 1. 目标原文已被手动改写 -> 返回 null
    const base1 = "第一段。\n第二段原句。\n第三段。";
    const [hunk1] = computeParagraphHunks(base1, "第一段。\n第二段建议。\n第三段。");
    expect(hunk1).toBeDefined();
    expect(resolveHunkRange("第一段。\n第二段已被作者手工改掉。\n第三段。", hunk1!)).toBeNull();

    // 2. 目标原文行首被作者加上 %% 变成私密批注 -> 返回 null
    expect(resolveHunkRange("第一段。\n%% 第二段原句。\n第三段。", hunk1!)).toBeNull();

    // 3. 目标原文仅作为某行中段子串出现（不满足行边界）-> 返回 null
    expect(resolveHunkRange("第一段。\n前缀文字第二段原句。\n第三段。", hunk1!)).toBeNull();

    // 4. 文中存在两个完全相同的段落，且两侧上下文都被改写造成歧义 -> 返回 null
    const dupBase = "重复段落。\n中段A。\n重复段落。\n尾段B。";
    const [dupHunk] = computeParagraphHunks(dupBase, "重复段落。\n中段A。\n改后段落。\n尾段B。");
    expect(dupHunk).toBeDefined();
    // 仅改一侧上下文仍可唯一消歧
    const modifiedDup = "重复段落。\n中段A被微调。\n重复段落。\n尾段B。";
    const disambiguated = resolveHunkRange(modifiedDup, dupHunk!);
    expect(disambiguated).toEqual({ from: 14, to: 19 });
    expect(modifiedDup.slice(disambiguated!.from, disambiguated!.to)).toBe("重复段落。");
    // 两侧上下文全失且仍有两处相同段 -> 拒绝歧义
    expect(resolveHunkRange("重复段落。\n中段A全改。\n重复段落。\n尾段B也全改。", dupHunk!)).toBeNull();

    // 5. insert Hunk 夹层被手工插入新内容（前后上下文分离到不同位置）-> 返回 null
    const insBase = "前段。\n后段。";
    const [insHunk] = computeParagraphHunks(insBase, "前段。\n新增段。\n后段。");
    expect(insHunk).toBeDefined();
    expect(resolveHunkRange("前段。\n作者手工插入的段落。\n后段。", insHunk!)).toBeNull();
  });
});

describe("CM6 hunkDiffField 状态机与撤销安全契约", () => {
  it("进入原位对比后生成红底删除标记与建议卡片，逐段采纳可映射剩余坐标并支持 Cmd+Z 撤销", () => {
    const base = "第一段。\n%% 保密线索\n第二段。";
    const proposed = "第一段新写。\n第二段新写。";
    const hunks = computeParagraphHunks(base, proposed);
    expect(hunks).toHaveLength(2);

    let state = EditorState.create({
      doc: base,
      extensions: [history(), hunkDiffField],
    });

    // 进入原位对比态
    state = state.update({
      effects: setHunkReviewEffect.of({ label: "AI 润色", hunks }),
    }).state;
    expect(state.field(hunkDiffField)?.hunks).toHaveLength(2);

    // 验证 CM6 装饰包含两段 cm-hunk-removed 标记
    const removedIds: string[] = [];
    for (const set of state.facet(EditorView.decorations)) {
      if (typeof set === "function") continue;
      set.between(0, state.doc.length, (_from, _to, deco) => {
        if (deco.spec.class === "cm-hunk-removed") {
          removedIds.push(deco.spec.attributes["data-hunk-id"]);
        }
      });
    }
    expect(removedIds).toEqual(["hunk-1", "hunk-2"]);

    // 采纳第一段，第二段坐标应自动前移并保持有效，%% 保密线索毫发无伤
    const first = state.field(hunkDiffField)!.hunks[0]!;
    state = state.update({
      changes: { from: first.from, to: first.to, insert: first.proposed },
      effects: removeHunkEffect.of(first.id),
    }).state;

    expect(state.doc.toString()).toBe("第一段新写。\n%% 保密线索\n第二段。");
    const remaining = state.field(hunkDiffField)?.hunks ?? [];
    expect(remaining).toHaveLength(1);
    expect(remaining[0]!.id).toBe("hunk-2");
    expect(state.sliceDoc(remaining[0]!.from, remaining[0]!.to)).toBe("第二段。");

    // 模拟大幅手工替换文档 -> 安全自动退出原位对比态
    const bigInsert = "这是一段超过四十八个字符的手工粘贴大段正文内容，用来验证编辑器在作者大幅改写正文时会自动安全退出原位对比态。";
    state = state.update({
      changes: { from: 0, to: state.doc.length, insert: bigInsert },
    }).state;
    expect(state.field(hunkDiffField)).toBeNull();
  });

  it("Cmd+Z 撤销采纳变更时同步退出对比态并恢复原正文", () => {
    const base = "旧第一段。\n旧第二段。";
    const proposed = "新第一段。\n新第二段。";
    const hunks = computeParagraphHunks(base, proposed);

    let state = EditorState.create({
      doc: base,
      extensions: [history(), hunkDiffField],
    });
    state = state.update({ effects: setHunkReviewEffect.of({ hunks }) }).state;

    // 采纳全部
    state = state.update({
      changes: hunks.map((h) => ({ from: h.from, to: h.to, insert: h.proposed })),
      effects: setHunkReviewEffect.of(null),
    }).state;
    expect(state.doc.toString()).toBe(proposed);
    expect(state.field(hunkDiffField)).toBeNull();

    // 标准 CM6 undo 完整回滚到原文
    let undone = state;
    const ok = undo({
      state,
      dispatch(tr) {
        undone = tr.state;
      },
    });
    expect(ok).toBe(true);
    expect(undone.doc.toString()).toBe(base);
  });
});
