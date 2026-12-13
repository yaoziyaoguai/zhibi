import { Worker } from "node:worker_threads";
import type { BookFindRequest, BookFindResult, BookIndexProgress } from "./types.js";

export interface BookIndex {
  find(request: BookFindRequest): Promise<BookFindResult>;
  refresh(chapterId?: string): void;
  close(): void;
}

export interface BookIndexOptions {
  readonly bookDir: string;
  readonly realBookRoot: string;
  readonly bookId: string;
}

// 私有 worker 通道：工作区请求进入前已由 protocol 收敛为公共类型。
export type IndexWorkerRequest =
  | { readonly type: "find"; readonly id: number; readonly request: BookFindRequest }
  | { readonly type: "refresh"; readonly revision: number; readonly chapterId?: string }
  | { readonly type: "close" };

export type IndexWorkerResponse =
  | { readonly type: "progress"; readonly revision: number; readonly progress: BookIndexProgress }
  | { readonly type: "result"; readonly revision: number; readonly id: number; readonly result: BookFindResult };

export function startBookIndex(options: BookIndexOptions): BookIndex {
  let progress: BookIndexProgress = { state: "building", indexed: 0, total: 0 };
  let revision = 0;
  let nextId = 0;
  let closed = false;
  let worker: Worker | null = null;
  const pending = new Map<number, (result: BookFindResult) => void>();

  function status(notice: string | null = null): BookFindResult {
    return { progress, hits: [], notice: progress.state === "unavailable" ? progress.message : notice };
  }

  function settle(message: string): void {
    progress = { state: "unavailable", indexed: progress.indexed, total: progress.total, message };
    const result = status();
    for (const resolve of pending.values()) resolve(result);
    pending.clear();
  }

  function send(message: IndexWorkerRequest): void {
    try {
      worker?.postMessage(message);
    } catch {
      settle("无法与书库索引线程通信。");
    }
  }

  try {
    worker = new Worker(new URL("./search-worker.js", import.meta.url), { workerData: options });
    worker.on("message", (message: IndexWorkerResponse) => {
      if (closed) return;
      if (message.type === "progress") {
        if (message.revision === revision) progress = message.progress;
        return;
      }
      const resolve = pending.get(message.id);
      pending.delete(message.id);
      resolve?.(message.revision === revision ? message.result : status("索引已刷新，请重新查询。"));
    });
    worker.on("error", (error) => {
      if (!closed) settle(`书库索引线程无法运行：${error.message}`);
    });
    worker.on("messageerror", () => {
      if (!closed) settle("无法读取书库索引线程的消息。");
    });
    worker.on("exit", () => {
      worker = null;
      if (!closed && progress.state !== "unavailable") settle("书库索引线程已退出。");
    });
  } catch (error) {
    settle(`无法启动书库索引线程：${String(error)}`);
  }

  return {
    find(request) {
      if (request.kind === "status" || closed || worker === null || progress.state === "unavailable") {
        return Promise.resolve(status());
      }
      const id = nextId++;
      return new Promise((resolve) => {
        pending.set(id, resolve);
        send({ type: "find", id, request });
      });
    },
    refresh(chapterId) {
      if (closed || worker === null) return;
      revision++;
      progress = { state: "building", indexed: chapterId === undefined ? 0 : progress.indexed, total: progress.total };
      send({ type: "refresh", revision, chapterId });
    },
    close() {
      if (closed) return;
      closed = true;
      settle("书库索引已关闭。");
      send({ type: "close" });
    },
  };
}
