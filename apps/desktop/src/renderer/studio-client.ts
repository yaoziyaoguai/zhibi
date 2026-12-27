import { connectWorkspacePort, wrapDomMessagePort } from "@zhibi/book/client";
import type { ChapterSealBundle, StudioCommand, StudioPreview, StudioRequest, StudioResponse, StudioRunEvent, StudioTaskInput,
  StudioTopic, StudioTopicSummary, TopicEdit } from "../shared/studio-contract.js";

export class StudioRpcError extends Error {
  constructor(readonly code: string, message: string, readonly current?: StudioTopic) {
    super(message);
    this.name = "StudioRpcError";
  }
}

export interface StudioClient {
  listTopics(): Promise<readonly StudioTopicSummary[]>;
  readTopic(topicId: string): Promise<StudioTopic>;
  preview(topicId: string | null, task: StudioTaskInput): Promise<StudioPreview>;
  editTopic(change: TopicEdit): Promise<StudioTopic>;
  run(topicId: string, task: StudioTaskInput): Promise<{ runId: string }>;
  cancel(runId: string): Promise<{ accepted: boolean }>;
  sealChapter(input: { readonly chapterId: string; readonly profileId: string }): Promise<ChapterSealBundle>;
  listChapterSeals(): Promise<readonly ChapterSealBundle[]>;
  onRunEvent(listener: (event: StudioRunEvent) => void): () => void;
  dispose(): void;
}

export function connectBookAndStudio(port: MessagePort, mountId: string) {
  const endpoint = wrapDomMessagePort(port);
  const pending = new Map<string, { resolve(result: unknown): void; reject(error: Error): void }>();
  const listeners = new Set<(event: StudioRunEvent) => void>();
  let closed = false;
  let nextId = 0;
  let receiveBook: (message: unknown) => void;

  const off = endpoint.onMessage((raw) => {
    if (raw !== null && typeof raw === "object") {
      const frame = raw as StudioResponse | StudioRunEvent;
      if (frame.type === "studio_event") {
        if (frame.mountId === mountId) for (const listener of listeners) listener(frame);
        return;
      }
      if (frame.type === "studio_ok" || frame.type === "studio_err") {
        const waiter = pending.get(frame.reqId);
        if (waiter !== undefined) {
          pending.delete(frame.reqId);
          if (frame.type === "studio_ok") waiter.resolve(frame.result);
          else waiter.reject(new StudioRpcError(frame.code, frame.message, frame.current));
        }
        return;
      }
    }
    receiveBook(raw);
  });

  const book = connectWorkspacePort({ ...endpoint,
    onMessage(handler) { receiveBook = handler; return off; },
  });

  async function request<T>(command: StudioCommand): Promise<T> {
    if (closed) throw new StudioRpcError("WORKSPACE_CLOSED", "创作会话已断开。请重新打开书库。");
    const reqId = `studio_${++nextId}`;
    const frame: StudioRequest = { ...command, type: "studio_req", mountId, reqId };
    return await new Promise((resolve, reject) => {
      pending.set(reqId, { resolve: (value) => resolve(value as T), reject });
      endpoint.postMessage(frame);
    });
  }

  const studio: StudioClient = {
    listTopics: () => request({ method: "listTopics" }),
    readTopic: (topicId) => request({ method: "readTopic", params: { topicId } }),
    preview: (topicId, preview) => request({ method: "readTopic", params: { topicId, preview } }),
    editTopic: (params) => request({ method: "editTopic", params }),
    run: (topicId, task) => request({ method: "run", params: { topicId, task } }),
    cancel: (runId) => request({ method: "cancel", params: { runId } }),
    sealChapter: (params) => request({ method: "sealChapter", params }),
    listChapterSeals: () => request({ method: "listChapterSeals" }),
    onRunEvent(listener) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    dispose() {
      closed = true;
      listeners.clear();
      for (const waiter of pending.values()) waiter.reject(new StudioRpcError("WORKSPACE_CLOSED", "创作会话已断开，已存稿件可重新打开。"));
      pending.clear();
      book.dispose();
    },
  };
  return { book, studio };
}
