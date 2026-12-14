import { BookReadError, BookSaveError, WorkspaceRpcError,
  type BookChapterDocument, type BookDraftReceipt, type BookSaveRequest,
  type BookSaveResult, type BookSaveTargetSnapshot, type WorkspacePortClient,
} from "@zhibi/book/client";
import { chapterFileFormat, type ChapterFileFormat } from "@zhibi/book/chapter-format";
import type { AdoptionLink } from "../shared/studio-contract.js";

const IDLE_MS = 1_000;
const CONTINUOUS_MS = 5_000;

export interface ChapterText {
  readonly title: string;
  readonly rawBody: string;
  readonly format: ChapterFileFormat;
}

export function chapterText(snapshot: BookSaveTargetSnapshot, title: string): ChapterText {
  const format = chapterFileFormat(snapshot, title);
  return { format, title, rawBody: format.rawBody };
}

interface Connection {
  readonly mountId: string;
  readonly client: WorkspacePortClient;
}

type StudioAdoptionLink = Extract<AdoptionLink, { kind: "save" }>;

interface SentSnapshot {
  readonly request: BookSaveRequest;
  readonly hash: string;
  readonly title: string;
  readonly adoption: StudioAdoptionLink | null;
}

type EditorStatus = "disk" | "saved" | "dirty" | "saving" | "composition" | "disconnected" | "draft" | SaveIssue["state"];

interface SaveIssue {
  readonly state: "conflict" | "failed" | "indeterminate";
  readonly message: string;
  readonly saveId: string | null;
}

interface LeaveIntent {
  resolve(allowed: boolean): void;
}

async function hashSnapshot(target: BookSaveTargetSnapshot): Promise<string> {
  const bytes = new TextEncoder().encode(`${target.hasBom ? "﻿" : ""}${target.rawText}`);
  const hash = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(hash), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

function checkoutChanged(doc: BookChapterDocument, token: string | null): boolean {
  return doc.checkoutToken === null || doc.checkoutToken !== token;
}

/** 单章单队列。编辑、在途快照、正式基线和恢复回执是四个不同的版本。 */
export class ChapterSession {
  readonly id = crypto.randomUUID();
  readonly initialText: ChapterText;
  private confirmed: ChapterText;
  private base: BookSaveTargetSnapshot;
  private baseHash: string;
  private baseTitle: string;
  private checkoutToken: string | null;
  private connection: Connection | null;
  private editSeq = 0;
  private savedSeq = 0;
  private savedHere = false;
  private composing = false;
  private compositionWaiters: Array<() => void> = [];
  private inFlight: Promise<void> | null = null;
  private pendingFormal: SentSnapshot | null = null;
  private draft: BookDraftReceipt | null = null;
  private draftAttempt: { readonly saveId: string; readonly editSeq: number } | null = null;
  private issue: SaveIssue | null = null;
  private draftError: string | null = null;
  private adoptionSource: string | undefined;
  private studioAdoption: StudioAdoptionLink | null = null;
  private studioReceipt: BookSaveResult | null = null;
  private leave: LeaveIntent | null = null;
  private frozen = false;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private dirtySince: number | null = null;
  private lastEditAt = 0;
  private listeners = new Set<() => void>();

  private currentDocument: BookChapterDocument;
  get document() { return this.currentDocument; }

  constructor(document: BookChapterDocument, client: WorkspacePortClient,
    private readonly onRecoveryChange: () => void, private readonly onSaved: (title: string) => void) {
    this.currentDocument = document;
    this.base = { rawText: document.rawText, hasBom: document.hasBom };
    this.baseHash = document.fileHashHex;
    this.baseTitle = document.title;
    this.checkoutToken = document.checkoutToken;
    this.initialText = chapterText(this.base, document.title);
    this.confirmed = this.initialText;
    this.connection = { mountId: document.mountId, client };
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  }

  private emit(): void {
    for (const listener of this.listeners) listener();
  }

  get snapshot(): BookSaveTargetSnapshot {
    return this.confirmed.format.snapshot(this.confirmed.title, this.confirmed.rawBody);
  }

  get confirmedBody(): string { return this.confirmed.rawBody; }
  get baseSnapshot(): BookSaveTargetSnapshot { return this.base; }
  get baseChapterTitle(): string { return this.baseTitle; }

  private get titleRequired(): boolean { return this.confirmed.title.trim().length === 0; }

  private get draftOnly(): boolean { return this.issue !== null || this.titleRequired; }

  get view() {
    const currentDraft = this.currentDraft();
    const state: EditorStatus = this.composing ? "composition" : this.connection === null ? "disconnected" :
      currentDraft && this.draftOnly ? "draft" : this.issue !== null ? this.issue.state :
        this.inFlight !== null ? "saving" : this.savedSeq !== this.editSeq ? "dirty" : this.savedHere ? "saved" : "disk";
    return {
      state, editSeq: this.editSeq, sha: this.baseHash, frozen: this.frozen,
      composing: this.composing, connected: this.connection !== null, title: this.confirmed.title, titleRequired: this.titleRequired,
      unsaved: this.editSeq !== this.savedSeq,
      leavePending: this.leave !== null,
      issue: this.issue, draftError: this.draftError, currentDraft, draftId: this.draft?.saveId,
      canLeaveDraft: this.leave !== null && currentDraft && !this.composing && this.inFlight === null,
    };
  }

  get needsProtection(): boolean {
    return this.composing || this.editSeq !== this.savedSeq || this.issue !== null;
  }

  private currentDraft(): boolean {
    return this.draft !== null && this.draft.editSeq === this.editSeq;
  }

  setComposing(value: boolean): void {
    if (this.composing === value) return;
    this.composing = value;
    if (!value) {
      for (const resolve of this.compositionWaiters.splice(0)) resolve();
    }
    if (!this.needsProtection && this.inFlight === null) this.finishLeave(true);
    this.emit();
  }

  confirm(text: ChapterText): void {
    if (this.confirmed.title === text.title && this.confirmed.rawBody === text.rawBody &&
        this.confirmed.format === text.format) return;
    this.confirmed = text;
    this.editSeq += 1;
    this.markDirty();
  }

  private markDirty(): void {
    this.lastEditAt = Date.now();
    if (this.dirtySince === null) this.dirtySince = this.lastEditAt;
    this.schedule();
    this.emit();
  }

  private schedule(): void {
    clearTimeout(this.timer);
    if (this.dirtySince === null || this.connection === null || this.frozen || this.inFlight !== null) return;
    // 改题中短暂留空时等待补齐。主动 flush 仍可保全空题本机稿。
    if (this.titleRequired && this.issue === null && this.pendingFormal === null) return;
    const due = Math.min(this.lastEditAt + IDLE_MS, this.dirtySince + CONTINUOUS_MS);
    this.timer = setTimeout(() => { void this.start(); }, due - Date.now());
  }

  disconnect(): void {
    this.connection = null;
    clearTimeout(this.timer);
    this.emit();
  }

  reconnect(mountId: string, client: WorkspacePortClient): void {
    this.connection = { mountId, client };
    this.emit();
    if (this.pendingFormal !== null || this.editSeq !== this.savedSeq) void this.flush();
  }

  dispose(): void {
    this.disconnect();
    this.cancelLeave();
    this.setComposing(false);
    this.listeners.clear();
  }

  private request(connection: Connection, saveId: string): BookSaveRequest {
    return {
      mountId: connection.mountId, chapterId: this.document.id, editSessionId: this.id,
      saveId, editSeq: this.editSeq, expectedFileHash: this.baseHash,
      expectedCheckoutToken: this.checkoutToken, target: this.snapshot, base: this.base,
      ...(this.adoptionSource !== undefined ? { recoverySaveId: this.adoptionSource } : {}),
    };
  }

  private start(): Promise<void> {
    if (this.inFlight !== null) return this.inFlight;
    const connection = this.connection;
    if (connection === null || this.frozen) return Promise.resolve();
    clearTimeout(this.timer);
    this.dirtySince = null;
    const work = this.draftOnly && this.pendingFormal === null ? this.saveDraft(connection) : this.saveFormal(connection);
    this.inFlight = work.finally(() => {
      this.inFlight = null;
      this.schedule();
      if (!this.needsProtection) this.finishLeave(true);
      this.emit();
    });
    this.emit();
    return this.inFlight;
  }

  private async sendFormal(connection: Connection, sent: SentSnapshot, reconnect: boolean): Promise<BookSaveResult> {
    const { client, mountId } = connection;
    if (reconnect) {
      try {
        const found = await client.recover(sent.request.saveId);
        if (found.kind !== "save_result") throw new Error("恢复记录不是章节保存");
        if (found.reasonCode !== "pre-swap-terminated") return found;
      } catch (error) {
        if (!(error instanceof BookSaveError) || error.code !== "UNKNOWN_SAVE_ID") throw error;
      }
    }
    return sent.adoption === null ? client.save({ ...sent.request, mountId }) : client.save({ ...sent.request, mountId }, sent.adoption);
  }

  private async saveFormal(connection: Connection): Promise<void> {
    const pending = this.pendingFormal;
    let saveId: string | null = null;
    try {
      const request = pending === null ? this.request(connection, crypto.randomUUID()) : pending.request;
      saveId = request.saveId;
      const adoption = this.studioAdoption;
      this.studioAdoption = null;
      const sent = pending === null ? { request, title: this.confirmed.title, adoption, hash: await hashSnapshot(request.target) } : pending;
      this.pendingFormal = sent;
      if (connection !== this.connection) return;
      const result = await this.sendFormal(connection, sent, pending !== null);
      if (connection !== this.connection) return;
      if (result.saveId !== request.saveId || result.editSeq !== request.editSeq ||
          result.mountId !== connection.mountId || result.chapterId !== this.document.id ||
          result.editSessionId !== this.id || result.targetHashHex !== sent.hash) {
        throw new Error("保存结果与在途章节快照不符");
      }
      this.pendingFormal = null;
      if (result.status === "saved") {
        const ack = result.ack;
        if (ack === null || ack.fileHashHex !== sent.hash || ack.editSeq !== request.editSeq ||
            ack.saveId !== request.saveId || result.currentOfficialHashHex !== sent.hash) {
          throw new Error("正式稿耐久回执与在途快照不符");
        }
        if (sent.adoption !== null) this.studioReceipt = result;
        this.savedSeq = ack.editSeq;
        this.savedHere = true;
        this.base = request.target;
        this.baseHash = ack.fileHashHex;
        this.baseTitle = sent.title;
        this.draftError = null;
        if (request.recoverySaveId !== undefined) {
          this.adoptionSource = undefined;
          this.onRecoveryChange();
        }
        this.onSaved(sent.title);
        return;
      }
      this.issue = { state: result.status, message: result.message, saveId };
    } catch (error) {
      if (connection !== this.connection ||
          (error instanceof WorkspaceRpcError && error.code === "WORKSPACE_CLOSED")) return;
      this.pendingFormal = null;
      const changed = (error instanceof BookSaveError || error instanceof BookReadError) &&
        (error.code === "DOCUMENT_CHANGED_ON_DISK" || error.code === "UNKNOWN_CHAPTER_ID" ||
          error.code === "DUPLICATE_CHAPTER_ID" || error.code === "OUTSIDE_BOOK_BOUNDARY");
      this.issue = { state: changed ? "conflict" : "failed", message: errorMessage(error), saveId: null };
    }
    this.onRecoveryChange();
    await this.saveDraft(connection);
  }

  private async saveDraft(connection: Connection): Promise<void> {
    if (this.currentDraft()) return;
    if (this.draftAttempt?.editSeq !== this.editSeq) {
      this.draftAttempt = { saveId: crypto.randomUUID(), editSeq: this.editSeq };
    }
    try {
      const request = this.request(connection, this.draftAttempt.saveId);
      const hash = await hashSnapshot(request.target);
      if (connection !== this.connection) return;
      const receipt = await connection.client.preserveDraft({ ...request, editSessionId: this.id, relPath: this.document.relPath });
      if (connection !== this.connection) return;
      if (receipt.saveId !== request.saveId || receipt.editSeq !== request.editSeq ||
          receipt.mountId !== connection.mountId || receipt.chapterId !== this.document.id ||
          receipt.editSessionId !== this.id || receipt.targetHashHex !== hash) {
        throw new Error("本机稿耐久回执与该次编辑不符");
      }
      this.draft = receipt;
      this.draftError = null;
      this.onRecoveryChange();
    } catch (error) {
      if (connection === this.connection) this.draftError = errorMessage(error);
    }
  }

  async flush(): Promise<boolean> {
    let attemptedDraftSeq = -1;
    for (;;) {
      if (this.composing) {
        await new Promise<void>((resolve) => this.compositionWaiters.push(resolve));
        continue;
      }
      if (this.frozen) return !this.needsProtection;
      if (this.inFlight !== null) {
        await this.inFlight;
        continue;
      }
      if (!this.needsProtection && this.pendingFormal === null) return true;
      if (this.connection === null) return false;
      if (this.draftOnly && this.pendingFormal === null) {
        if (this.currentDraft() || attemptedDraftSeq === this.editSeq) return false;
        attemptedDraftSeq = this.editSeq;
      }
      await this.start();
      if (this.pendingFormal !== null) return false; // 端口丢失，等同书重连核对该 saveId。
    }
  }

  async saveStudioAdoption(adoption: StudioAdoptionLink): Promise<BookSaveResult> {
    if (this.composing || this.frozen || this.inFlight !== null || this.pendingFormal !== null ||
        this.connection === null || this.draftOnly || this.editSeq !== adoption.target.editSeq + 1) {
      throw new Error("尚未捕获到本次采纳的独立编辑快照。");
    }
    this.studioReceipt = null;
    this.studioAdoption = adoption;
    await this.start();
    const receipt: BookSaveResult | null = this.studioReceipt;
    if (receipt === null) throw new Error("本次采纳尚未收到正式耐久回执。请查看章节保存状态，候选仍在主题中。");
    return receipt;
  }

  prepareLeave(): Promise<boolean> {
    if (this.leave !== null) throw new Error("当前章节已有离开请求");
    return new Promise((resolve) => {
      const intent = { resolve };
      this.leave = intent;
      this.emit();
      void this.flush().then((saved) => {
        if (this.leave === intent && saved && !this.needsProtection) this.finishLeave(true);
      });
    });
  }

  private finishLeave(allowed: boolean): void {
    const leave = this.leave;
    if (leave === null) return;
    this.leave = null;
    this.frozen = allowed;
    this.emit();
    leave.resolve(allowed);
  }

  keepDraftAndLeave(): void {
    if (this.view.canLeaveDraft) this.finishLeave(true);
  }

  cancelLeave(): void { this.finishLeave(false); }

  releaseLeave(): void {
    this.frozen = false;
    this.schedule();
    this.emit();
  }

  /** 把读到的新磁盘版本显示给作者；未明确选择前不改变基线。 */
  flagExternal(message: string, state: SaveIssue["state"] = "conflict"): void {
    if (this.issue !== null) return;
    this.issue = { state, message, saveId: null };
    this.markDirty();
  }

  stageRecovery(saveId: string, text: ChapterText): void {
    this.adoptionSource = saveId;
    this.issue = { state: "conflict", message: "恢复稿尚未采用，编辑仅写入本机恢复区。", saveId };
    this.confirm(text);
    this.markDirty();
  }

  adopt(official: BookChapterDocument, text: ChapterText, recoverySaveId?: string): Promise<boolean> {
    if (this.composing || this.inFlight !== null || this.frozen) return Promise.resolve(false);
    this.adoptionSource = recoverySaveId;
    this.base = { rawText: official.rawText, hasBom: official.hasBom };
    this.baseHash = official.fileHashHex;
    this.baseTitle = official.title;
    this.checkoutToken = official.checkoutToken;
    this.issue = null;
    this.pendingFormal = null;
    this.confirmed = text;
    this.editSeq += 1;
    this.markDirty();
    return this.flush();
  }

  acceptDisk(doc: BookChapterDocument, text: ChapterText): void {
    this.currentDocument = doc;
    this.base = { rawText: doc.rawText, hasBom: doc.hasBom };
    this.baseHash = doc.fileHashHex;
    this.baseTitle = doc.title;
    this.checkoutToken = doc.checkoutToken;
    this.issue = null;
    this.draftError = null;
    this.pendingFormal = null;
    this.adoptionSource = undefined;
    this.confirmed = text;
    this.editSeq += 1;
    this.savedSeq = this.editSeq;
    this.savedHere = false;
    this.dirtySince = null;
    clearTimeout(this.timer);
    this.finishLeave(true);
    this.emit();
  }

  async checkDisk(client: WorkspacePortClient, updateClean: (doc: BookChapterDocument) => void): Promise<void> {
    const connection = this.connection;
    if (connection?.client !== client || this.inFlight !== null || this.issue !== null || this.frozen) return;
    const baseHash = this.baseHash;
    const isCurrent = () => connection === this.connection && baseHash === this.baseHash && this.inFlight === null && !this.frozen;
    let disk;
    try {
      disk = await client.read({ id: this.document.id });
    } catch (error) {
      if (!isCurrent()) return;
      if (!(error instanceof BookReadError) || !this.needsProtection) throw error;
      this.flagExternal(error.message);
      return;
    }
    if (!isCurrent()) return;
    if (disk.kind !== "chapter") throw new Error("当前文档不再是有效章节");
    const changedCheckout = checkoutChanged(disk, this.checkoutToken);
    if (!changedCheckout && disk.fileHashHex === baseHash) return;
    if (!this.needsProtection && this.pendingFormal === null) {
      updateClean(disk);
    } else {
      this.flagExternal(changedCheckout
        ? "Git 检出上下文已变化或无法确认，先比较当前磁盘稿。"
        : "磁盘稿已变化，未覆盖该版本。");
    }
  }
}

export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
