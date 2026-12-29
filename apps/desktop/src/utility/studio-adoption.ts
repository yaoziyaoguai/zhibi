import { BookSaveError, parseChapterMarkdown, validateBookCreateChapterRequest, validateBookSaveRequest,
  type WorkspacePortResponse } from "@zhibi/book";
import { privateNoteRanges } from "@zhibi/narrative";
import { adoptionCreationId, locateSpan, sameCandidate, type AdoptionLink, type ExactSpan, type StudioCandidate } from "../shared/studio-contract.js";
import { adoptionLink, StudioError } from "./studio-input.js";
import { chapterDocument, checkAppend } from "./studio-materials.js";
import type { StudioSession } from "./studio-session.js";
import type { AdoptionAttempt, CreatedTarget } from "./studio-store.js";

function changed(message: string): never { throw new StudioError("ADOPTION_NEEDS_REVIEW", message); }

function remember(session: StudioSession, attempt: AdoptionAttempt) {
  const state = session.store.current;
  const existing = state.attempts.find((item) => item.saveId === attempt.saveId);
  if (existing !== undefined) {
    if (existing.kind !== attempt.kind || existing.topicId !== attempt.topicId || !sameCandidate(existing.candidate, attempt.candidate) ||
        existing.chapterId !== attempt.chapterId || existing.editSessionId !== attempt.editSessionId || existing.editSeq !== attempt.editSeq ||
        existing.targetHashHex !== attempt.targetHashHex) changed("此保存已绑定另一份采纳快照。");
    if (existing.mountId !== attempt.mountId) session.store.commit({ ...state,
      attempts: state.attempts.map((item) => item.saveId === attempt.saveId ? attempt : item) });
    return;
  }
  session.store.commit({ ...state, attempts: [...state.attempts, attempt] });
}

function checkCreatedBeforeReplay(session: StudioSession, saveId: string): boolean {
  if (session.store.current.created.some((item) => item.saveId === saveId)) return true;
  if (!session.store.current.attempts.some((item) => item.saveId === saveId && item.kind === "create")) return false;
  try {
    return session.repo.readRecovery(saveId).candidate.operation === "create";
  } catch (error) {
    if (error instanceof BookSaveError && error.code === "UNKNOWN_SAVE_ID") return false;
    throw error;
  }
}

export function resolveAdoptionSpan(body: string, span: ExactSpan, sameFile: boolean): { readonly from: number; readonly to: number } | null {
  // 私密批注会裁掉邻文，跨版本唯一匹配的也可能是另一处重句。
  if (!sameFile) return null;
  const range = locateSpan(body, span, true);
  if (range === null || privateNoteRanges(body).some((note) => note.fromU16 < range.to && range.from < note.toU16)) return null;
  return range;
}

export function preservesPrivateNoteLines(before: string, range: { readonly from: number; readonly to: number }, replacement: string): boolean {
  const notes = privateNoteRanges(before);
  if (!notes.length) return true;
  const after = before.slice(0, range.from) + replacement + before.slice(range.to);
  const delta = replacement.length - (range.to - range.from);
  const lines = new Map(privateNoteRanges(after).map(({ fromU16, toU16 }) =>
    [fromU16, after.slice(fromU16, toU16).replace(/(?:\r\n|[\r\n\u2028\u2029])$/u, "")]));
  return notes.every(({ fromU16, toU16 }) => {
    if (fromU16 < range.to && range.from < toU16) return false;
    // 两端一起平移，光标在批注换行之后插入时，前一行的终点不动。
    const shift = fromU16 >= range.to ? delta : 0;
    const nextFrom = fromU16 + shift;
    const nextTo = toU16 + shift;
    const original = before.slice(fromU16, toU16);
    const atLineStart = nextFrom === 0 || (/[\r\n\u2028\u2029]/u.test(after[nextFrom - 1]!) &&
      !(after[nextFrom - 1] === "\r" && after[nextFrom] === "\n"));
    return atLineStart && after.slice(nextFrom, nextTo) === original &&
      lines.get(nextFrom) === original.replace(/(?:\r\n|[\r\n\u2028\u2029])$/u, "");
  });
}

/** 提取文本中全部 `%%` 私密批注行（去除行尾换行符，保留原行首空白与批注内容）。 */
export function extractPrivateNoteLines(body: string): readonly string[] {
  return privateNoteRanges(body)
    .map(({ fromU16, toU16 }) => body.slice(fromU16, toU16).replace(/(?:\r\n|[\r\n\u2028\u2029])$/u, ""))
    .filter((line) => line.length > 0);
}

/** 校验整章替换后是否按出现频次完整保留了原章全部 `%%` 私密批注行。 */
export function retainsAllPrivateNoteLines(before: string, after: string): boolean {
  const required = extractPrivateNoteLines(before);
  if (required.length === 0) return true;
  const remaining = new Map<string, number>();
  for (const line of extractPrivateNoteLines(after)) {
    remaining.set(line, (remaining.get(line) ?? 0) + 1);
  }
  for (const line of required) {
    const count = remaining.get(line) ?? 0;
    if (count <= 0) return false;
    remaining.set(line, count - 1);
  }
  return true;
}

function adoptedBody(candidate: StudioCandidate, body: string, sameFile: boolean): string {
  if (candidate.target.kind === "append" || candidate.replacement === null) {
    if (candidate.target.kind === "chapter" && !retainsAllPrivateNoteLines(body, candidate.text)) {
      return changed("原章包含私密批注，整章采用须保留原有私密批注行，或改用选区/分段对比采用。");
    }
    return candidate.text;
  }
  let range: { readonly from: number; readonly to: number } | null;
  if (candidate.target.span !== null) {
    if (!sameFile) return changed("原选区对应的正式稿基线已变化，请比较原文并重新圈选。");
    range = resolveAdoptionSpan(body, candidate.target.span, sameFile);
    if (range === null) return changed("原选区已变化、落入私密批注或无法唯一定位，请重新比较。");
  } else {
    const cursor = candidate.target.cursor;
    if (!sameFile || cursor === undefined || cursor > body.length) return changed("正文光标周围已变化，请重新捕获续写位置。");
    range = { from: cursor, to: cursor };
  }
  if (!preservesPrivateNoteLines(body, range, candidate.replacement)) {
    return changed("替换结果破坏了相邻私密批注的行首边界，请调整选区或保留换行。");
  }
  return body.slice(0, range.from) + candidate.replacement + body.slice(range.to);
}

/** 采纳元数据只停留在桌面层，书仓接到的是原有写入参数。 */
export function prepareAdoption(session: StudioSession, frame: Record<string, unknown>): string {
  const link: AdoptionLink = adoptionLink(frame.adoption);
  const repo = session.repo;
  const topic = session.storedTopic(link.topicId);
  const candidate = session.candidate(topic, link.candidate);
  if (frame.method === "createChapter" && link.kind === "create") {
    const request = validateBookCreateChapterRequest(frame.params);
    const target = candidate.target;
    if (target.kind !== "append" || request.mountId !== repo.mountId || request.volumeId !== target.volumeId ||
        request.title !== candidate.title || request.saveId !== adoptionCreationId(candidate.ref) || request.editSeq !== 1 ||
        JSON.stringify(request.pov) !== JSON.stringify(candidate.scene.pov ?? undefined) ||
        JSON.stringify(request.worldAsOf) !== JSON.stringify(candidate.scene.worldAsOf) || request.styleId !== candidate.scene.styleId) {
      return changed("新章请求与所选候选及卷末位置不相符。");
    }
    if (!checkCreatedBeforeReplay(session, request.saveId)) checkAppend(target, repo.list(), repo);
    remember(session, { kind: "create", topicId: topic.id, candidate: candidate.ref, saveId: request.saveId,
      mountId: request.mountId, editSeq: request.editSeq });
    return request.saveId;
  }
  if (frame.method !== "save" || link.kind !== "save") return changed("创作采纳只能关联新建或本次正式保存。");
  const request = validateBookSaveRequest(frame.params);
  const intended = link.target;
  if (request.mountId !== repo.mountId || request.chapterId !== intended.chapterId || request.editSessionId !== intended.editSessionId ||
      request.editSeq !== intended.editSeq + 1 || request.expectedFileHash !== intended.fileHashHex ||
      request.expectedCheckoutToken !== intended.checkoutToken) return changed("采纳与章节编辑会话、序号或基线不符。");

  const held = session.store.current.attempts.find((attempt) => attempt.saveId === request.saveId);
  // 丢失 ACK 后可核对同一笔快照，不能把旧采纳关系带到另一次保存。
  const parsed = parseChapterMarkdown(Buffer.from(`${request.target.hasBom ? "﻿" : ""}${request.target.rawText}`, "utf8"));
  if (!parsed.valid || parsed.id !== request.chapterId) return changed("采纳目标无法解析为指定章节。");
  if (held !== undefined) {
    remember(session, { kind: "save", topicId: topic.id, candidate: candidate.ref, saveId: request.saveId, mountId: request.mountId,
      chapterId: request.chapterId, editSessionId: request.editSessionId, editSeq: request.editSeq, targetHashHex: parsed.fileHashHex });
    return request.saveId;
  }

  repo.list();
  const disk = chapterDocument(repo, request.chapterId);
  if (disk.checkoutToken !== intended.checkoutToken || disk.fileHashHex !== intended.fileHashHex || parsed.title !== disk.title) {
    return changed("正式稿或 Git 检出已变化，请先核对磁盘稿。候选仍保留。");
  }
  const target = candidate.target;
  if (target.kind === "append") {
    const created = session.store.current.created.find((item) => item.chapterId === disk.id && item.fileHashHex === disk.fileHashHex &&
      item.topicId === topic.id && sameCandidate(item.candidate, candidate.ref));
    if (created === undefined) return changed("该候选尚未在目标卷创建空章，或空章已被修改。");
  } else if (target.chapterId !== disk.id || target.checkoutToken !== disk.checkoutToken ||
      (candidate.replacement === null && target.fileHashHex !== disk.fileHashHex)) {
    return changed("候选对应的整章基线或检出已变化，请比较后再采用。");
  }
  if (parsed.body !== adoptedBody(candidate, disk.body, target.kind === "chapter" && target.fileHashHex === disk.fileHashHex)) {
    return changed("保存快照含有采纳范围外的变化。请核对 CM6 中的实际稿件。");
  }
  if (intended.span !== null && resolveAdoptionSpan(disk.body, intended.span, true) === null) {
    return changed("采纳选区已变化、落入私密批注或无法唯一定位，请重新比较。");
  }
  remember(session, { kind: "save", topicId: topic.id, candidate: candidate.ref, saveId: request.saveId, mountId: request.mountId,
    chapterId: request.chapterId, editSessionId: intended.editSessionId, editSeq: request.editSeq, targetHashHex: parsed.fileHashHex });
  return request.saveId;
}

export function observeAdoption(session: StudioSession, reply: WorkspacePortResponse, saveId: string, recovering: boolean): void {
  if (reply.type !== "workspace_ok") return;
  const value = reply.result;
  if (!("kind" in value) || (value.kind !== "save_result" && value.kind !== "create_result")) return;
  const state = session.store.current;
  const attempt = state.attempts.find((item) => item.saveId === saveId);
  if (attempt === undefined || value.saveId !== attempt.saveId || value.editSeq !== attempt.editSeq ||
      value.mountId !== session.repo.mountId || (!recovering && value.mountId !== attempt.mountId)) return;
  const attempts = state.attempts.filter((item) => item.saveId !== saveId);
  if (value.status !== "saved") {
    if (value.status !== "indeterminate") session.store.commit({ ...state, attempts });
    return;
  }
  if (attempt.kind === "create" && value.kind === "create_result" && value.fileHashHex !== null) {
    const created: CreatedTarget = { topicId: attempt.topicId, candidate: attempt.candidate, chapterId: value.chapterId,
      fileHashHex: value.fileHashHex, saveId: value.saveId };
    session.store.commit({ ...state, attempts, created: [...state.created.filter((item) => item.saveId !== saveId), created] });
    return;
  }
  if (attempt.kind !== "save" || value.kind !== "save_result" || value.ack === null || value.editSessionId === undefined ||
      value.chapterId !== attempt.chapterId || value.editSessionId !== attempt.editSessionId || value.targetHashHex !== attempt.targetHashHex ||
      value.currentOfficialHashHex !== attempt.targetHashHex || value.ack.saveId !== value.saveId ||
      value.ack.editSeq !== value.editSeq || value.ack.fileHashHex !== attempt.targetHashHex) return;
  const topic = session.storedTopic(attempt.topicId);
  const { chapterId, editSessionId, editSeq, ack } = value;
  session.store.updateTopic({ ...topic, revision: topic.revision + 1, updatedAt: Date.now(),
    chapterIds: topic.chapterIds.includes(chapterId) ? topic.chapterIds : [...topic.chapterIds, chapterId],
    adoptions: [...topic.adoptions, { candidate: attempt.candidate, chapterId, editSessionId, editSeq,
      saveId, fileHashHex: ack.fileHashHex, at: Date.now() }],
  }, { attempts });
}
