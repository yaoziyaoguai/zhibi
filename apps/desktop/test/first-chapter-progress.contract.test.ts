import { createHash } from "node:crypto";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type {
  BookChapterDocument,
  BookDraftReceipt,
  BookPreserveDraftRequest,
  BookSaveRequest,
  BookSaveResult,
  WorkspacePortClient,
} from "@zhibi/book/client";
import { ChapterSession, chapterText } from "../src/renderer/chapter-session.js";
import {
  FirstChapterEditor,
  FirstChapterSuccessCard,
  focusChapterBody,
} from "../src/renderer/FirstChapterEditor.js";
import {
  ADOPTED_FIRST_CHAPTER_STEPS,
  MANUAL_FIRST_CHAPTER_STEPS,
  advanceFirstChapterProgress,
  completeFirstChapterProgress,
  createFirstChapterProgress,
  evaluateFirstChapterProgress,
  hasMeaningfulBodyChange,
  hasSemanticBodyText,
  isCompletionStillValid,
  observeFirstChapterProgress,
  readChapterSessionSnapshot,
  sameSessionSnapshot,
  semanticBodyText,
  type FirstChapterSessionSnapshot,
} from "../src/renderer/first-chapter-progress.js";

const FORBIDDEN_JARGON_RE =
  /受控窗口|提前解密|保存回执|事实依据|落稿|仅回填路径|选区外逐字不变|随时可撤销/u;

function digest(target: { readonly rawText: string; readonly hasBom: boolean }): string {
  return createHash("sha256")
    .update(`${target.hasBom ? "\uFEFF" : ""}${target.rawText}`)
    .digest("hex");
}

function makeChapterDocument(options?: {
  readonly id?: string;
  readonly mountId?: string;
  readonly title?: string;
  readonly relPath?: string;
  readonly rawBody?: string;
}): BookChapterDocument {
  const id = options?.id ?? "ch_01";
  const mountId = options?.mountId ?? "mount-first";
  const title = options?.title ?? "第一章";
  const relPath = options?.relPath ?? "manuscript/v_one/第一章.md";
  const rawBody = options?.rawBody ?? "";
  const header = `---\nid: ${id}\norder: 100\ntitle: ${title}\n---\n`;
  const rawText = header + rawBody;
  return {
    kind: "chapter",
    mountId,
    id,
    volumeId: "v_one",
    volumeTitle: "卷一",
    order: 100,
    title,
    relPath,
    pov: null,
    styleId: null,
    note: null,
    worldAsOf: null,
    povChanges: [],
    diagnostics: [],
    frontmatter: { id, order: 100, title },
    body: rawBody.replace(/\r\n?/g, "\n"),
    rawText,
    fileHashHex: digest({ rawText, hasBom: false }),
    checkoutToken: "tok-1",
    hasBom: false,
    lineEnding: "LF",
    hasOrderConflict: false,
    orderConflictPaths: [],
  };
}

function makeSaveResult(
  doc: BookChapterDocument,
  req: BookSaveRequest,
  status: "saved" | "conflict" | "indeterminate" = "saved",
): BookSaveResult {
  const hash = digest(req.target);
  return {
    kind: "save_result",
    source: "save",
    status,
    reasonCode:
      status === "saved"
        ? "saved"
        : status === "conflict"
          ? "baseline-mismatch"
          : "evidence-missing",
    message:
      status === "saved"
        ? "已保存"
        : status === "conflict"
          ? "磁盘稿已变化"
          : "上次保存结果待核对",
    saveId: req.saveId,
    editSeq: req.editSeq,
    mountId: req.mountId,
    chapterId: req.chapterId,
    editSessionId: req.editSessionId,
    volumeId: doc.volumeId,
    order: doc.order,
    relPath: doc.relPath,
    officialPath: `/book/${doc.relPath}`,
    expectedFileHash: req.expectedFileHash,
    targetHashHex: hash,
    currentOfficialHashHex: status === "saved" ? hash : doc.fileHashHex,
    actualSwappedOutHashHex: null,
    ack: status === "saved" ? { saveId: req.saveId, editSeq: req.editSeq, fileHashHex: hash } : null,
    recordedAt: new Date().toISOString(),
    preservedVersions: {
      basePath: null,
      targetPath: null,
      externalPath: null,
      swappedOutPath: null,
    },
  };
}

function makeDraftReceipt(req: BookPreserveDraftRequest): BookDraftReceipt {
  return {
    mountId: req.mountId,
    chapterId: req.chapterId,
    editSessionId: req.editSessionId,
    saveId: req.saveId,
    editSeq: req.editSeq,
    targetHashHex: digest(req.target),
  };
}

function fakeClient(impl: Partial<WorkspacePortClient>): WorkspacePortClient {
  const unexpected = (): never => {
    throw new Error("unexpected port call");
  };
  return {
    previewMaintenance: unexpected,
    applyMaintenance: unexpected,
    save: unexpected,
    saveFact: unexpected,
    preserveDraft: unexpected,
    createChapter: unexpected,
    recover: unexpected,
    readRecovery: unexpected,
    list: unexpected,
    read: unexpected,
    find: unexpected,
    listRecoveries: unexpected,
    sendRawProbe: unexpected,
    dispose() {},
    ...impl,
  };
}

describe("语义非空文本与基线变化判断（无硬字数门槛）", () => {
  it("忽略空格、全角空格、制表符、换行与零宽字符", () => {
    expect(semanticBodyText("")).toBe("");
    expect(semanticBodyText("   \t\r\n\u3000\u00A0\u200B\u200C\u200D\uFEFF")).toBe("");
    expect(hasSemanticBodyText("  \n\u3000\t")).toBe(false);
    expect(hasSemanticBodyText("雨")).toBe(true);
    expect(semanticBodyText("雨夜 里，\n\u3000林青 推门。")).toBe("雨夜里，林青推门。");
  });

  it("纯空白变动、未改动与回删成空均不计为有效正文变化，单字真实内容即认可", () => {
    expect(hasMeaningfulBodyChange("", "")).toBe(false);
    expect(hasMeaningfulBodyChange("", "   \n\u3000\t")).toBe(false);
    expect(hasMeaningfulBodyChange("", "。，！")).toBe(false);
    expect(hasMeaningfulBodyChange("雨", "雨。")).toBe(false);
    expect(hasMeaningfulBodyChange("雨", "雨。三更。")).toBe(true);
    expect(hasMeaningfulBodyChange("", "雨")).toBe(true);
    expect(hasMeaningfulBodyChange("雨落下来。", "  雨落下来。\n\n\u3000")).toBe(false);
    expect(hasMeaningfulBodyChange("雨落下来。", "   \n")).toBe(false);
    expect(hasMeaningfulBodyChange("雨落下来。", "雨越下越大。")).toBe(true);
  });

  it("使用会话已确认的正文，不为引导重新序列化章头，损坏的章头仍由会话拒绝", () => {
    const doc = makeChapterDocument({ rawBody: "雨夜推门。" });
    const session = new ChapterSession(doc, fakeClient({}), () => {}, () => {});
    try {
      Object.defineProperty(session, "snapshot", { get() { throw new Error("不应序列化"); } });
      expect(readChapterSessionSnapshot(session).body).toBe("雨夜推门。");
      session.confirm({ ...session.initialText, title: "", rawBody: "" });
      expect(readChapterSessionSnapshot(session).body).toBe("");
    } finally {
      session.dispose();
    }
    expect(() => chapterText({ rawText: "没有章头的非法原件", hasBom: false }, doc.title)).toThrow();
  });
});

describe("手写路径（manual）：起笔 → 变化 → 收尾 与真实耐久保存把关", () => {
  it("三步结构准确，且纯标题、空白、组字、连点、撤回均无法混过", async () => {
    const doc = makeChapterDocument({ rawBody: "" });
    const pendingSaves: Array<{
      readonly req: BookSaveRequest;
      readonly resolve: (res: BookSaveResult) => void;
    }> = [];
    const client = fakeClient({
      save: (req) =>
        new Promise<BookSaveResult>((resolve) => {
          pendingSaves.push({ req, resolve });
        }),
    });
    const session = new ChapterSession(doc, client, () => {}, () => {});

    try {
      expect(MANUAL_FIRST_CHAPTER_STEPS.map((s) => s.label)).toEqual(["起笔", "变化", "收尾"]);

      let progress = createFirstChapterProgress("manual", readChapterSessionSnapshot(session));
      let snap = readChapterSessionSnapshot(session);
      let evaluated = evaluateFirstChapterProgress(progress, snap);

      // 刚建完空章（disk）：不能推进也不能完成
      expect(evaluated.step.id).toBe("opening");
      expect(evaluated.canAdvance).toBe(false);
      expect(evaluated.canFinish).toBe(false);
      expect(evaluated.blocker).toBe("awaiting_edit");

      // 只改章题，不动正文 -> 禁用下一步
      session.confirm({ ...session.initialText, title: "雨夜旧书店" });
      snap = readChapterSessionSnapshot(session);
      evaluated = evaluateFirstChapterProgress(progress, snap);
      expect(evaluated.canAdvance).toBe(false);
      expect(evaluated.blocker).toBe("title_only");

      // 只敲空格、全角空格、换行 -> 禁用下一步
      session.confirm({ ...session.initialText, title: "雨夜旧书店", rawBody: "  \n\u3000\t\n" });
      snap = readChapterSessionSnapshot(session);
      evaluated = evaluateFirstChapterProgress(progress, snap);
      expect(evaluated.canAdvance).toBe(false);
      expect(evaluated.blocker).toBe("whitespace_only");

      // 写下一句真实正文，但处于输入法组字中 -> 仍禁用下一步
      session.confirm({
        ...session.initialText,
        title: "雨夜旧书店",
        rawBody: "雨落在旧书店的玻璃门上。",
      });
      session.setComposing(true);
      snap = readChapterSessionSnapshot(session);
      evaluated = evaluateFirstChapterProgress(progress, snap);
      expect(evaluated.canAdvance).toBe(false);
      expect(evaluated.blocker).toBe("composing");

      // 组字结束 -> 可推进到第 2 步「变化」
      session.setComposing(false);
      snap = readChapterSessionSnapshot(session);
      progress = observeFirstChapterProgress(progress, snap);
      evaluated = evaluateFirstChapterProgress(progress, snap);
      expect(evaluated.canAdvance).toBe(true);
      expect(evaluated.canFinish).toBe(false);

      // 回删成空 -> 立即收回推进资格并提示正文已清空
      session.confirm({ ...session.initialText, title: "雨夜旧书店", rawBody: "" });
      snap = readChapterSessionSnapshot(session);
      evaluated = evaluateFirstChapterProgress(progress, snap);
      expect(evaluated.canAdvance).toBe(false);
      expect(evaluated.blocker).toBe("reverted_empty");

      // 即使不设硬字数门槛，写下很短的真实开头也允许推进
      session.confirm({ ...session.initialText, title: "雨夜旧书店", rawBody: "雨落下来。" });
      snap = readChapterSessionSnapshot(session);
      progress = observeFirstChapterProgress(progress, snap);
      expect(evaluateFirstChapterProgress(progress, snap).canAdvance).toBe(true);

      // 点击推进到第 2 步「变化」后，立刻记录新基线；连点无法跳到第 3 步
      progress = advanceFirstChapterProgress(progress, snap);
      expect(progress.stepIndex).toBe(1);
      const afterRapidClick = advanceFirstChapterProgress(progress, snap);
      expect(afterRapidClick.stepIndex).toBe(1);
      expect(evaluateFirstChapterProgress(progress, snap).canAdvance).toBe(false);

      // 第 2 步仅加换行 -> 仍不可推进
      session.confirm({
        ...session.initialText,
        title: "雨夜旧书店",
        rawBody: "雨落下来。\n\n   ",
      });
      snap = readChapterSessionSnapshot(session);
      expect(evaluateFirstChapterProgress(progress, snap).canAdvance).toBe(false);
      expect(evaluateFirstChapterProgress(progress, snap).blocker).toBe("whitespace_only");

      // 第 2 步写下变化后撤回原样 -> 不可推进并提示已撤回
      session.confirm({
        ...session.initialText,
        title: "雨夜旧书店",
        rawBody: "雨落下来。\n门外有人敲响了玻璃。",
      });
      snap = readChapterSessionSnapshot(session);
      progress = observeFirstChapterProgress(progress, snap);
      expect(evaluateFirstChapterProgress(progress, snap).canAdvance).toBe(true);

      session.confirm({ ...session.initialText, title: "雨夜旧书店", rawBody: "雨落下来。" });
      snap = readChapterSessionSnapshot(session);
      expect(evaluateFirstChapterProgress(progress, snap).canAdvance).toBe(false);
      expect(evaluateFirstChapterProgress(progress, snap).blocker).toBe("reverted_baseline");

      // 重新写下变化并推进到第 3 步「收尾」
      session.confirm({
        ...session.initialText,
        title: "雨夜旧书店",
        rawBody: "雨落下来。\n门外有人敲响了玻璃。",
      });
      snap = readChapterSessionSnapshot(session);
      progress = advanceFirstChapterProgress(progress, snap);
      expect(progress.stepIndex).toBe(2);
      expect(evaluateFirstChapterProgress(progress, snap).isLastStep).toBe(true);
      expect(evaluateFirstChapterProgress(progress, snap).canFinish).toBe(false);

      // 第 3 步若撤销回第 1 步基线（绕过第 2 步）也不可完成
      session.confirm({ ...session.initialText, title: "雨夜旧书店", rawBody: "雨落下来。" });
      snap = readChapterSessionSnapshot(session);
      expect(evaluateFirstChapterProgress(progress, snap).canFinish).toBe(false);

      // 写下收尾，但此时仍为 dirty（尚未保存）-> 禁止完成
      session.confirm({
        ...session.initialText,
        title: "雨夜旧书店",
        rawBody: "雨落下来。\n门外有人敲响了玻璃。\n林青接过那把没有编号的铜钥匙。",
      });
      snap = readChapterSessionSnapshot(session);
      progress = observeFirstChapterProgress(progress, snap);
      evaluated = evaluateFirstChapterProgress(progress, snap);
      expect(evaluated.stepBodyChanged).toBe(true);
      expect(evaluated.canFinish).toBe(false);
      expect(evaluated.blocker).toBe("unsaved_dirty");
      expect(completeFirstChapterProgress(progress, snap).completed).toBe(false);

      // 触发 flush() 进入 saving，在回执未返回前仍绝不能算完成
      const flushing = session.flush();
      await vi.waitFor(() => expect(pendingSaves).toHaveLength(1));
      snap = readChapterSessionSnapshot(session);
      evaluated = evaluateFirstChapterProgress(progress, snap);
      expect(snap.view.state).toBe("saving");
      expect(evaluated.canFinish).toBe(false);
      expect(evaluated.blocker).toBe("saving");

      // 书仓返回真实耐久保存回执 -> state === "saved"，所有 5 项条件全部成立
      const sent = pendingSaves[0]!;
      sent.resolve(makeSaveResult(doc, sent.req, "saved"));
      expect(await flushing).toBe(true);

      snap = readChapterSessionSnapshot(session);
      evaluated = evaluateFirstChapterProgress(progress, snap);
      expect(snap.view.state).toBe("saved");
      expect(evaluated.canFinish).toBe(true);
      expect(evaluated.blocker).toBe("none");
      expect(evaluated.tone).toBe("ready");

      // 作者主动点击确认完成 -> 进入成功态
      const completed = completeFirstChapterProgress(progress, snap);
      expect(completed.completed).toBe(true);
    } finally {
      session.dispose();
    }
  });
});

describe("AI 采纳路径（adopted）：单步手改一句与保存把关", () => {
  it("刚采用并已保存的正式稿未亲手改过前不能完成；仅改标题、空白、清空、撤回均拦截", async () => {
    const adoptedBody = "雨夜里，林青关掉柜台台灯，听见玻璃门被人轻叩了两下。";
    const doc = makeChapterDocument({ rawBody: adoptedBody });
    const client = fakeClient({
      save: async (req) => makeSaveResult(doc, req, "saved"),
    });
    const session = new ChapterSession(doc, client, () => {}, () => {});

    try {
      expect(ADOPTED_FIRST_CHAPTER_STEPS).toHaveLength(1);

      // 模拟采纳写入并已收到耐久保存回执（state === "saved"）
      session.confirm({ ...session.initialText, rawBody: adoptedBody + " " });
      expect(await session.flush()).toBe(true);
      expect(session.view.state).toBe("saved");

      let snap = readChapterSessionSnapshot(session);
      let progress = createFirstChapterProgress("adopted", snap);

      // 即使已 saved 且正文非空，作者还没亲手改一句 -> 禁止完成
      let evaluated = evaluateFirstChapterProgress(progress, snap);
      expect(evaluated.isDurablySaved).toBe(true);
      expect(evaluated.canFinish).toBe(false);
      expect(evaluated.blocker).toBe("awaiting_edit");

      // 只改章题并保存 -> 仍禁止完成
      session.confirm({ ...session.initialText, title: "无号铜钥匙", rawBody: adoptedBody + " " });
      expect(await session.flush()).toBe(true);
      snap = readChapterSessionSnapshot(session);
      evaluated = evaluateFirstChapterProgress(progress, snap);
      expect(evaluated.canFinish).toBe(false);
      expect(evaluated.blocker).toBe("title_only");

      // 只加空白并保存 -> 仍禁止完成
      session.confirm({
        ...session.initialText,
        title: "无号铜钥匙",
        rawBody: `\n\u3000${adoptedBody}\n\n`,
      });
      expect(await session.flush()).toBe(true);
      snap = readChapterSessionSnapshot(session);
      evaluated = evaluateFirstChapterProgress(progress, snap);
      expect(evaluated.canFinish).toBe(false);
      expect(evaluated.blocker).toBe("whitespace_only");

      // 把整章删成空并保存 -> 禁止完成
      session.confirm({ ...session.initialText, title: "无号铜钥匙", rawBody: "   \n" });
      expect(await session.flush()).toBe(true);
      snap = readChapterSessionSnapshot(session);
      evaluated = evaluateFirstChapterProgress(progress, snap);
      expect(evaluated.canFinish).toBe(false);
      expect(evaluated.blocker).toBe("reverted_empty");

      // 亲手改了一句但尚未保存 -> 禁止完成（unsaved_dirty）
      const revisedBody = "雨夜里，林青拧熄台灯，听见玻璃门被人轻叩了两下，门缝下塞进一张湿透的字条。";
      session.confirm({ ...session.initialText, title: "无号铜钥匙", rawBody: revisedBody });
      snap = readChapterSessionSnapshot(session);
      progress = observeFirstChapterProgress(progress, snap);
      evaluated = evaluateFirstChapterProgress(progress, snap);
      expect(evaluated.stepBodyChanged).toBe(true);
      expect(evaluated.canFinish).toBe(false);
      expect(evaluated.blocker).toBe("unsaved_dirty");

      // 撤回刚采用的原文并保存 -> 禁止完成（reverted_baseline）
      session.confirm({ ...session.initialText, title: "无号铜钥匙", rawBody: adoptedBody });
      expect(await session.flush()).toBe(true);
      snap = readChapterSessionSnapshot(session);
      evaluated = evaluateFirstChapterProgress(progress, snap);
      expect(evaluated.canFinish).toBe(false);
      expect(evaluated.blocker).toBe("reverted_baseline");

      // 重新亲手改一句并真实保存 -> 允许完成
      session.confirm({ ...session.initialText, title: "无号铜钥匙", rawBody: revisedBody });
      expect(await session.flush()).toBe(true);
      snap = readChapterSessionSnapshot(session);
      evaluated = evaluateFirstChapterProgress(progress, snap);
      expect(evaluated.canFinish).toBe(true);
      expect(evaluated.blocker).toBe("none");
      expect(evaluated.statusMessage).not.toMatch(FORBIDDEN_JARGON_RE);
      expect(completeFirstChapterProgress(progress, snap).completed).toBe(true);
    } finally {
      session.dispose();
    }
  });
});

describe("异常保存态、断连、空题草稿、磁盘替换与跨章失配的严格拦阻", () => {
  it("外部冲突（conflict）、保存失败（failed）、待核对（indeterminate）均不可完成", async () => {
    for (const mode of ["conflict", "indeterminate", "failed"] as const) {
      const doc = makeChapterDocument({ rawBody: "原始采纳正文。" });
      const client = fakeClient({
        save: async (req) => {
          if (mode === "failed") throw new Error("磁盘已满");
          return makeSaveResult(doc, req, mode);
        },
        preserveDraft: async (req) => makeDraftReceipt(req),
      });
      const session = new ChapterSession(doc, client, () => {}, () => {});
      try {
        const progress = createFirstChapterProgress("adopted", readChapterSessionSnapshot(session));
        session.confirm({ ...session.initialText, rawBody: "亲手改过的一句正式稿。" });
        expect(await session.flush()).toBe(false);

        const snap = readChapterSessionSnapshot(session);
        const evaluated = evaluateFirstChapterProgress(progress, snap);
        expect(snap.view.issue?.state).toBe(mode);
        expect(evaluated.canFinish).toBe(false);
        expect(evaluated.blocker).toBe(
          mode === "conflict"
            ? "save_conflict"
            : mode === "indeterminate"
              ? "save_indeterminate"
              : "save_failed",
        );
      } finally {
        session.dispose();
      }
    }
  });

  it("文件仓断开、章题清空仅留本机稿、组字中、或 acceptDisk 覆盖后均不可完成", async () => {
    const doc = makeChapterDocument({ rawBody: "初始采纳稿。" });
    const client = fakeClient({
      save: async (req) => makeSaveResult(doc, req, "saved"),
      preserveDraft: async (req) => makeDraftReceipt(req),
    });
    const session = new ChapterSession(doc, client, () => {}, () => {});
    try {
      const progress = createFirstChapterProgress("adopted", readChapterSessionSnapshot(session));

      // 章题被清空 -> flush() 仅保全本机稿（state === "draft"），绝不算正式保存
      session.confirm({ ...session.initialText, title: "   ", rawBody: "亲手修改后的正文。" });
      expect(await session.flush()).toBe(false);
      let snap = readChapterSessionSnapshot(session);
      expect(snap.view.state).toBe("draft");
      expect(snap.view.titleRequired).toBe(true);
      let evaluated = evaluateFirstChapterProgress(progress, snap);
      expect(evaluated.canFinish).toBe(false);
      expect(evaluated.blocker).toBe("title_required");

      // 补回章题并真实保存
      session.confirm({ ...session.initialText, title: "第一章", rawBody: "亲手修改后的正文。" });
      expect(await session.flush()).toBe(true);
      expect(evaluateFirstChapterProgress(progress, readChapterSessionSnapshot(session)).canFinish).toBe(true);

      // 已保存但正在输入法组字 -> 禁止完成
      session.setComposing(true);
      snap = readChapterSessionSnapshot(session);
      evaluated = evaluateFirstChapterProgress(progress, snap);
      expect(evaluated.canFinish).toBe(false);
      expect(evaluated.blocker).toBe("composing");
      session.setComposing(false);

      // 断开文件仓 -> 禁止完成
      session.disconnect();
      snap = readChapterSessionSnapshot(session);
      evaluated = evaluateFirstChapterProgress(progress, snap);
      expect(evaluated.canFinish).toBe(false);
      expect(evaluated.blocker).toBe("disconnected");

      // 重连后恢复可完成
      session.reconnect(doc.mountId, client);
      expect(evaluateFirstChapterProgress(progress, readChapterSessionSnapshot(session)).canFinish).toBe(true);

      // 采用磁盘版本（acceptDisk）后 state 退回 "disk" -> 未在本会话保存，禁止完成
      const diskDoc = makeChapterDocument({ rawBody: "磁盘上另一版正文。" });
      session.acceptDisk(diskDoc, chapterText(diskDoc, diskDoc.title));
      snap = readChapterSessionSnapshot(session);
      expect(snap.view.state).toBe("disk");
      evaluated = evaluateFirstChapterProgress(progress, snap);
      expect(evaluated.canFinish).toBe(false);
      expect(evaluated.blocker).toBe("not_saved_here");
    } finally {
      session.dispose();
    }
  });

  it("章节 ID、挂载 ID 或会话 ID 不一致时禁止推进与完成", () => {
    const baseSnap: FirstChapterSessionSnapshot = {
      sessionId: "sess-1",
      chapterId: "ch_01",
      mountId: "mount-1",
      relPath: "manuscript/v_one/第一章.md",
      body: "初始正文",
      view: {
        state: "saved",
        editSeq: 1,
        frozen: false,
        composing: false,
        connected: true,
        title: "第一章",
        titleRequired: false,
        unsaved: false,
        issue: null,
        currentDraft: false,
        draftError: null,
      },
    };
    const progress = createFirstChapterProgress("adopted", baseSnap);
    const otherChapter: FirstChapterSessionSnapshot = {
      ...baseSnap,
      chapterId: "ch_02",
      body: "另一章的正文改动",
    };
    const evaluated = evaluateFirstChapterProgress(progress, otherChapter);
    expect(evaluated.sameChapter).toBe(false);
    expect(evaluated.canAdvance).toBe(false);
    expect(evaluated.canFinish).toBe(false);
    expect(evaluated.blocker).toBe("chapter_mismatch");

    const otherMount: FirstChapterSessionSnapshot = {
      ...baseSnap,
      mountId: "mount-2",
      body: "另一本书的正文改动",
    };
    expect(evaluateFirstChapterProgress(progress, otherMount).canFinish).toBe(false);
    expect(evaluateFirstChapterProgress(progress, otherMount).blocker).toBe("chapter_mismatch");
  });

  it("sameSessionSnapshot 精确识别快照稳定与字段变化", () => {
    const doc = makeChapterDocument({ rawBody: "初稿" });
    const session = new ChapterSession(doc, fakeClient({}), () => {}, () => {});
    try {
      const a = readChapterSessionSnapshot(session);
      const b = readChapterSessionSnapshot(session);
      expect(sameSessionSnapshot(a, b)).toBe(true);

      session.confirm({ ...session.initialText, rawBody: "初稿续句" });
      const c = readChapterSessionSnapshot(session);
      expect(sameSessionSnapshot(a, c)).toBe(false);
    } finally {
      session.dispose();
    }
  });
});

describe("FirstChapterEditor 渲染契约、按钮属性与无第二文本框保障", () => {
  function assertAllButtonsHaveTypeButton(html: string): void {
    const buttons = html.match(/<button\b[^>]*>/g) ?? [];
    expect(buttons.length).toBeGreaterThan(0);
    for (const tag of buttons) {
      expect(tag).toMatch(/\btype="button"/);
    }
  }

  function assertNoSecondEditorInput(html: string): void {
    expect(html).not.toMatch(/<input\b/i);
    expect(html).not.toMatch(/<textarea\b/i);
    expect(html).not.toMatch(/\bcontenteditable\b/i);
  }

  it("手写模式渲染关键 testid、三步进度、可折叠想法、禁用下一步，且无第二文本框与工程黑话", () => {
    const doc = makeChapterDocument({ rawBody: "" });
    const session = new ChapterSession(doc, fakeClient({}), () => {}, () => {});
    try {
      const html = renderToStaticMarkup(
        createElement(FirstChapterEditor, {
          session,
          idea: "雨夜里，林青守着旧书店，来客递来一把无号铜钥匙。",
          source: "manual",
          onExit: () => {},
          onComplete: () => {},
        }),
      );

      expect(html).toContain('data-testid="first-editor"');
      expect(html).toContain('data-testid="first-editor-exit"');
      expect(html).toContain('data-testid="first-editor-focus"');
      expect(html).toContain('data-testid="first-editor-next"');
      expect(html).toContain('data-testid="first-editor-idea"');
      expect(html).toContain("<details");
      expect(html).toContain("起笔");
      expect(html).toContain("变化");
      expect(html).toContain("收尾");
      expect(html).toContain("雨夜里，林青守着旧书店，来客递来一把无号铜钥匙。");
      expect(html).not.toContain('data-testid="first-finish"');
      expect(html).not.toContain('data-testid="first-success"');
      expect(html).toMatch(/data-testid="first-editor-next"[^>]*disabled/);
      assertAllButtonsHaveTypeButton(html);
      assertNoSecondEditorInput(html);
      expect(html).not.toMatch(FORBIDDEN_JARGON_RE);
    } finally {
      session.dispose();
    }
  });

  it("AI 采纳模式渲染单步手改提示与禁用的完成按钮，空白想法时不渲染空折叠块", () => {
    const doc = makeChapterDocument({ rawBody: "AI 起草的正式稿正文。" });
    const session = new ChapterSession(doc, fakeClient({}), () => {}, () => {});
    try {
      const html = renderToStaticMarkup(
        createElement(FirstChapterEditor, {
          session,
          idea: "   ",
          source: "adopted",
          onExit: () => {},
          onComplete: () => {},
        }),
      );

      expect(html).toContain('data-testid="first-editor"');
      expect(html).toContain('data-testid="first-editor-exit"');
      expect(html).toContain('data-testid="first-finish"');
      expect(html).toContain("亲手改一句");
      expect(html).toMatch(/data-testid="first-finish"[^>]*disabled/);
      expect(html).not.toContain('data-testid="first-editor-next"');
      expect(html).not.toContain('data-testid="first-editor-idea"');
      assertAllButtonsHaveTypeButton(html);
      assertNoSecondEditorInput(html);
      expect(html).not.toMatch(FORBIDDEN_JARGON_RE);
    } finally {
      session.dispose();
    }
  });

  it("完成成功态卡片渲染真实路径、写下一章指引与 first-done 按钮", () => {
    const html = renderToStaticMarkup(
      createElement(FirstChapterSuccessCard, {
        relPath: "manuscript/v_one/第一章.md",
        onComplete: () => {},
      }),
    );

    expect(html).toContain('data-testid="first-success"');
    expect(html).toContain('data-testid="first-done"');
    expect(html).toContain("manuscript/v_one/第一章.md");
    expect(html).toContain("写下一章");
    assertAllButtonsHaveTypeButton(html);
    assertNoSecondEditorInput(html);
    expect(html).not.toMatch(FORBIDDEN_JARGON_RE);
  });

  it("focusChapterBody 只聚焦真实正文编辑区 .formal-stage .cm-content 且不写字", () => {
    const focus = vi.fn();
    const fakeEl = { focus } as unknown as HTMLElement;
    const fakeRoot = {
      querySelector: vi.fn((selector: string) =>
        selector === ".formal-stage .cm-content" ? fakeEl : null,
      ),
    } as unknown as ParentNode;

    expect(focusChapterBody(fakeRoot)).toBe(true);
    expect(focus).toHaveBeenCalledTimes(1);
    expect(focusChapterBody(null)).toBe(false);
  });

  it("所有状态提示文案均不使用工程术语", () => {
    const base: FirstChapterSessionSnapshot = {
      sessionId: "sess-copy",
      chapterId: "ch_01",
      mountId: "mount-1",
      relPath: "manuscript/v_one/第一章.md",
      body: "原始正文",
      view: {
        state: "saved",
        editSeq: 1,
        frozen: false,
        composing: false,
        connected: true,
        title: "第一章",
        titleRequired: false,
        unsaved: false,
        issue: null,
        currentDraft: false,
        draftError: null,
      },
    };
    const progress = createFirstChapterProgress("adopted", base);
    const edited = observeFirstChapterProgress(progress, { ...base, body: "原始正文改一句" });
    const variants: FirstChapterSessionSnapshot[] = [
      base,
      { ...base, chapterId: "ch_other" },
      { ...base, view: { ...base.view, composing: true, state: "composition" } },
      { ...base, view: { ...base.view, frozen: true } },
      { ...base, view: { ...base.view, connected: false, state: "disconnected" } },
      {
        ...base,
        view: {
          ...base.view,
          state: "conflict",
          issue: { state: "conflict", message: "磁盘变化", saveId: "s1" },
        },
      },
      {
        ...base,
        view: {
          ...base.view,
          state: "failed",
          issue: { state: "failed", message: "写入失败", saveId: null },
        },
      },
      {
        ...base,
        view: {
          ...base.view,
          state: "indeterminate",
          issue: { state: "indeterminate", message: "待核对", saveId: "s2" },
        },
      },
      { ...base, body: "" },
      { ...base, body: "原始正文   \n" },
      { ...base, view: { ...base.view, title: "新章题" } },
      { ...base, body: "原始正文改一句", view: { ...base.view, titleRequired: true, state: "draft" } },
      { ...base, body: "原始正文改一句", view: { ...base.view, state: "saving", unsaved: true } },
      { ...base, body: "原始正文改一句", view: { ...base.view, state: "dirty", unsaved: true } },
      { ...base, body: "原始正文改一句", view: { ...base.view, state: "disk", unsaved: false } },
      { ...base, body: "原始正文改一句", view: { ...base.view, state: "saved", unsaved: false } },
    ];
    for (const variant of variants) {
      expect(evaluateFirstChapterProgress(progress, variant).statusMessage).not.toMatch(FORBIDDEN_JARGON_RE);
      expect(evaluateFirstChapterProgress(edited, variant).statusMessage).not.toMatch(FORBIDDEN_JARGON_RE);
    }
    const done = completeFirstChapterProgress(edited, { ...base, body: "原始正文改一句" });
    expect(done.completed).toBe(true);
    expect(evaluateFirstChapterProgress(done, { ...base, body: "原始正文改一句" }).statusMessage).not.toMatch(
      FORBIDDEN_JARGON_RE,
    );
  });

  it("完成成功态绑定章节与 editSeq：删空、撤回、编辑、保存冲突或换章均立即失效，须再次真实保存才能重确认", async () => {
    const doc = makeChapterDocument({ rawBody: "AI 起草的旧开篇。" });
    let nextMode: "saved" | "conflict" = "saved";
    const client = fakeClient({
      save: async (req) => makeSaveResult(doc, req, nextMode),
      preserveDraft: async (req) => makeDraftReceipt(req),
    });
    const session = new ChapterSession(doc, client, () => {}, () => {});

    try {
      let progress = createFirstChapterProgress("adopted", readChapterSessionSnapshot(session));
      // 1. 改一句并真实保存 -> 确认完成
      session.confirm({ ...session.initialText, rawBody: "AI 起草的旧开篇，我亲手改了一句。" });
      await session.flush();
      const savedSnap = readChapterSessionSnapshot(session);
      progress = observeFirstChapterProgress(progress, savedSnap);
      const completed = completeFirstChapterProgress(progress, savedSnap);
      expect(completed.completed).toBe(true);
      expect(completed.completedAt?.editSeq).toBe(savedSnap.view.editSeq);
      expect(isCompletionStillValid(completed, savedSnap)).toBe(true);

      // 2. 换章快照校验立即失效
      expect(
        isCompletionStillValid(completed, {
          ...savedSnap,
          chapterId: "ch_other",
        }),
      ).toBe(false);

      // 3. 在原章删空 -> 立即失效回到当前步且不可完成
      session.confirm({ ...session.initialText, rawBody: "" });
      const emptySnap = readChapterSessionSnapshot(session);
      expect(isCompletionStillValid(completed, emptySnap)).toBe(false);
      const afterEmptyEval = evaluateFirstChapterProgress(completed, emptySnap);
      expect(afterEmptyEval.canFinish).toBe(false);
      expect(afterEmptyEval.blocker).toBe("reverted_empty");

      // 4. 撤回刚采用的原文 -> 同样失效且提示撤回
      session.confirm({ ...session.initialText, rawBody: "AI 起草的旧开篇。" });
      const revertedSnap = readChapterSessionSnapshot(session);
      expect(isCompletionStillValid(completed, revertedSnap)).toBe(false);
      expect(evaluateFirstChapterProgress(completed, revertedSnap).blocker).toBe("reverted_baseline");

      // 5. 继续编辑未保存 -> 失效，再次真实保存后才能以新 editSeq 重新确认
      session.confirm({ ...session.initialText, rawBody: "AI 起草的旧开篇，第二轮手改。" });
      const dirtySnap = readChapterSessionSnapshot(session);
      expect(isCompletionStillValid(completed, dirtySnap)).toBe(false);
      expect(evaluateFirstChapterProgress(completed, dirtySnap).blocker).toBe("unsaved_dirty");

      await session.flush();
      const resavedSnap = readChapterSessionSnapshot(session);
      const observedResaved = observeFirstChapterProgress(completed, resavedSnap);
      expect(observedResaved.completed).toBe(false);
      expect(evaluateFirstChapterProgress(observedResaved, resavedSnap).canFinish).toBe(true);
      const reconfirmed = completeFirstChapterProgress(observedResaved, resavedSnap);
      expect(reconfirmed.completed).toBe(true);
      expect(reconfirmed.completedAt?.editSeq).toBe(resavedSnap.view.editSeq);
      expect(reconfirmed.completedAt?.editSeq).not.toBe(savedSnap.view.editSeq);
      expect(isCompletionStillValid(reconfirmed, resavedSnap)).toBe(true);

      // 6. 重确认后再次编辑并遇到保存冲突 -> 立即失效且不可完成
      nextMode = "conflict";
      session.confirm({ ...session.initialText, rawBody: "AI 起草的旧开篇，冲突测试编辑。" });
      await session.flush();
      const conflictSnap = readChapterSessionSnapshot(session);
      expect(isCompletionStillValid(reconfirmed, conflictSnap)).toBe(false);
      expect(evaluateFirstChapterProgress(reconfirmed, conflictSnap).canFinish).toBe(false);
      expect(evaluateFirstChapterProgress(reconfirmed, conflictSnap).blocker).toBe("save_conflict");
    } finally {
      session.dispose();
    }
  });

  it("FirstChapterEditor hidden=true 时不渲染界面，供专注模式保持组件挂载且不丢进度", () => {
    const doc = makeChapterDocument({ rawBody: "雨夜开篇。" });
    const session = new ChapterSession(doc, fakeClient({}), () => {}, () => {});
    try {
      const hiddenHtml = renderToStaticMarkup(
        createElement(FirstChapterEditor, {
          session,
          idea: "旧书店雨夜",
          source: "manual",
          hidden: true,
          onExit: () => {},
          onComplete: () => {},
        }),
      );
      expect(hiddenHtml).toBe("");
    } finally {
      session.dispose();
    }
  });
});
