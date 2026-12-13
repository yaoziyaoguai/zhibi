import { createHash } from "node:crypto";
import { undo, redo, isolateHistory } from "@codemirror/commands";
import { EditorState, type Transaction } from "@codemirror/state";
import { expect, it, vi } from "vitest";
import { WorkspaceRpcError, type BookChapterDocument, type BookDraftReceipt,
  type BookPreserveDraftRequest, type BookSaveRequest, type BookSaveResult, type WorkspacePortClient,
} from "@zhibi/book/client";
import { chapterEditorExtensions, chapterTextField, changeTitle, characterCount, normalizedBody } from "../src/renderer/chapter-editor-state.js";
import { ChapterSession, chapterText } from "../src/renderer/chapter-session.js";

function digest(target: { rawText: string; hasBom: boolean }) {
  return createHash("sha256").update(`${target.hasBom ? "﻿" : ""}${target.rawText}`).digest("hex");
}

const chapterHeader = "---\r\nid: ch_sample\r\norder: 100\r\ntitle: >- # 保留章题注释\r\n  测试章\r\n未说明的字段: [原样, 1]\r\n---\r\n";
const rawBody = "甲𠮷\r\n乙\n丙\r\n";
const document: BookChapterDocument = {
  kind: "chapter", mountId: "mount-a", id: "ch_sample", volumeId: "v_one", volumeTitle: "卷一", order: 100,
  title: "测试章", relPath: "manuscript/v_one/测试章.md", pov: null, styleId: null, note: null,
  worldAsOf: null, povChanges: [], diagnostics: [],
  frontmatter: { id: "ch_sample", order: 100, title: "测试章", 未说明的字段: ["原样", 1] },
  body: "甲𠮷\n乙\n丙\n", rawText: chapterHeader + rawBody,
  fileHashHex: digest({ rawText: chapterHeader + rawBody, hasBom: true }), checkoutToken: "none",
  hasBom: true, lineEnding: "CRLF", hasOrderConflict: false, orderConflictPaths: [],
};

function saveResult(req: BookSaveRequest, status: "saved" | "conflict" = "saved", mountId = req.mountId): BookSaveResult {
  const hash = digest(req.target);
  return {
    kind: "save_result", source: "save", status, reasonCode: status === "saved" ? "saved" : "baseline-mismatch",
    message: status, saveId: req.saveId, editSeq: req.editSeq, mountId, chapterId: req.chapterId,
    editSessionId: req.editSessionId, volumeId: document.volumeId, order: document.order, relPath: document.relPath,
    officialPath: `/sample/${document.relPath}`, expectedFileHash: req.expectedFileHash, targetHashHex: hash,
    currentOfficialHashHex: status === "saved" ? hash : document.fileHashHex, actualSwappedOutHashHex: null,
    ack: status === "saved" ? { saveId: req.saveId, editSeq: req.editSeq, fileHashHex: hash } : null,
    recordedAt: new Date().toISOString(), preservedVersions: { basePath: null, targetPath: null, externalPath: null, swappedOutPath: null },
  };
}

function draftReceipt(req: BookPreserveDraftRequest): BookDraftReceipt {
  return { mountId: req.mountId, chapterId: req.chapterId, editSessionId: req.editSessionId,
    saveId: req.saveId, editSeq: req.editSeq, targetHashHex: digest(req.target) };
}

function fakeClient(impl: Partial<WorkspacePortClient>): WorkspacePortClient {
  const unexpected = (): never => { throw new Error("unexpected port call"); };
  return { previewMaintenance: unexpected, applyMaintenance: unexpected, save: unexpected, saveFact: unexpected, preserveDraft: unexpected, createChapter: unexpected,
    recover: unexpected, readRecovery: unexpected, list: unexpected, read: unexpected, find: unexpected, listRecoveries: unexpected,
    sendRawProbe: unexpected, dispose() {}, ...impl };
}

it("改题和正文共用撤销链，未改的混合换行、YAML 注释和未知字段保持原字节", () => {
  const text = chapterText(document, document.title);
  let state = EditorState.create({ doc: normalizedBody(text), extensions: chapterEditorExtensions(text) });
  expect(state.field(characterCount)).toBe(4);
  const dispatch = (tr: Transaction) => { state = tr.state; };
  dispatch(state.update({ effects: changeTitle.of("渡江: #壹"), annotations: isolateHistory.of("full") }));
  dispatch(state.update({ changes: { from: 4, to: 5, insert: "乙新\n再行" }, annotations: isolateHistory.of("full") }));
  const capture = () => {
    const current = state.field(chapterTextField);
    return current.format.snapshot(current.title, current.rawBody);
  };
  const changed = capture();
  expect(state.field(characterCount)).toBe(7);
  expect(changed).toEqual({ hasBom: true, rawText: chapterHeader.replace(">- # 保留章题注释\r\n  测试章\r\n", '"渡江: #壹" # 保留章题注释\r\n') + "甲𠮷\r\n乙新\r\n再行\n丙\r\n" });
  expect(undo({ state, dispatch })).toBe(true);
  expect(capture().rawText.endsWith(rawBody)).toBe(true);
  expect(state.field(characterCount)).toBe(4);
  expect(undo({ state, dispatch })).toBe(true);
  expect(capture()).toEqual({ rawText: document.rawText, hasBom: true });
  expect(redo({ state, dispatch })).toBe(true);
  expect(redo({ state, dispatch })).toBe(true);
  expect(capture()).toEqual(changed);
});

it("较早回执只推进基线，离开等待组合结束及最后一个已确认字符", async () => {
  const sent: BookSaveRequest[] = [];
  const replies: Array<(r: BookSaveResult) => void> = [];
  const client = fakeClient({ save: (req) => {
    sent.push(req);
    return new Promise((resolve) => replies.push(resolve));
  } });
  const session = new ChapterSession(document, client, () => {}, () => {});
  try {
    session.confirm({ ...session.initialText, rawBody: rawBody + "前文" });
    const first = session.flush();
    await vi.waitFor(() => expect(sent).toHaveLength(1));
    session.setComposing(true);
    const leave = session.prepareLeave();
    replies[0]!(saveResult(sent[0]!));
    await vi.waitFor(() => expect(session.view.sha).toBe(digest(sent[0]!.target)));
    expect(session.view.state).toBe("composition");
    expect(session.view.frozen).toBe(false);
    expect(sent).toHaveLength(1);
    session.confirm({ ...session.initialText, rawBody: rawBody + "前文。" });
    session.setComposing(false);
    await vi.waitFor(() => expect(sent).toHaveLength(2));
    expect(sent[1]!.target.rawText.endsWith("前文。")).toBe(true);
    expect(sent[1]!.expectedFileHash).toBe(digest(sent[0]!.target));
    replies[1]!(saveResult(sent[1]!));
    expect(await first).toBe(true);
    expect(await leave).toBe(true);
    expect(session.view.state).toBe("saved");
  } finally { session.dispose(); }
});

it("冲突后只保全本机稿，旧恢复回执不能放行最新编辑", async () => {
  const formal = vi.fn((request: BookSaveRequest) => Promise.resolve(saveResult(request, "conflict")));
  const drafts: BookPreserveDraftRequest[] = [];
  const replies: Array<(r: BookDraftReceipt) => void> = [];
  const client = fakeClient({ save: formal, preserveDraft: (request) => {
    drafts.push(request);
    return new Promise((resolve) => replies.push(resolve));
  } });
  const session = new ChapterSession(document, client, () => {}, () => {});
  try {
    session.confirm({ ...session.initialText, rawBody: "第一稿" });
    const leave = session.prepareLeave();
    await vi.waitFor(() => expect(drafts).toHaveLength(1));
    session.confirm({ ...session.initialText, rawBody: "最新稿。" });
    replies[0]!(draftReceipt(drafts[0]!));
    await vi.waitFor(() => expect(drafts).toHaveLength(2));
    expect(session.view.canLeaveDraft).toBe(false);
    expect(drafts[1]!.target.rawText.endsWith("最新稿。")).toBe(true);
    replies[1]!(draftReceipt(drafts[1]!));
    await vi.waitFor(() => expect(session.view.canLeaveDraft).toBe(true));
    expect(session.view.state).toBe("draft");
    expect(formal).toHaveBeenCalledTimes(1);
    expect(session.view.frozen).toBe(false);
    session.keepDraftAndLeave();
    expect(await leave).toBe(true);
  } finally { session.dispose(); }
});

it("断连后核对原 saveId，另一会话或错误快照不能点亮正式稿", async () => {
  let rejectFirst!: (error: Error) => void;
  const first = new Promise<BookSaveResult>((_resolve, reject) => { rejectFirst = reject; });
  const send = vi.fn((_request: BookSaveRequest) => first);
  const session = new ChapterSession(document, fakeClient({ save: send }), () => {}, () => {});
  try {
    session.confirm({ ...session.initialText, rawBody: "已确认" });
    const flush = session.flush();
    await vi.waitFor(() => expect(send).toHaveBeenCalledTimes(1));
    const request = send.mock.calls[0]![0];
    session.disconnect();
    rejectFirst(new WorkspaceRpcError("WORKSPACE_CLOSED", "fixture closure"));
    expect(await flush).toBe(false);
    const recover = vi.fn(async (_id: string) => ({ ...saveResult(request, "saved", "mount-b"), editSessionId: "wrong-session" }));
    session.reconnect("mount-b", fakeClient({ recover, preserveDraft: async (req) => draftReceipt(req) }));
    await vi.waitFor(() => expect(session.view.state).toBe("draft"));
    expect(recover).toHaveBeenCalledExactlyOnceWith(request.saveId);
    expect(session.view.sha).toBe(document.fileHashHex);
    expect(session.view.issue?.message).toContain("在途章节快照不符");
  } finally { session.dispose(); }
});
