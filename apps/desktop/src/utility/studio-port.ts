import { BookReadError, BookSaveError, serveWorkspacePort, type MessagePortEndpoint,
  type ServeWorkspaceOptions, type WorkspacePortResponse } from "@zhibi/book";
import type { DirectorProgressEvent, DirectorRefineMode, StudioResponse, StudioTaskInput } from "../shared/studio-contract.js";
import { observeAdoption, prepareAdoption } from "./studio-adoption.js";
import { candidateRef as parseCandidateRef, identifier, items, nonempty, record, sequence, studioCommand, StudioError, text } from "./studio-input.js";
import type { StudioSession } from "./studio-session.js";
import {
  validateBlueprint,
  validateChapterBeatPlan,
  validateHitNovelDna,
  validateWebNovelChannel,
} from "./studio-store.js";

/** 在不改 studio-input.ts 的边界内，对扩展任务字段做严格 IPC 校验并附加到解析后的任务对象。 */
function withExtendedTaskFields(rawTask: unknown, parsed: StudioTaskInput): StudioTaskInput {
  if (rawTask === null || typeof rawTask !== "object" || Array.isArray(rawTask)) return parsed;
  const p = rawTask as Record<string, unknown>;
  let deepMode: true | undefined;
  if (p.deepMode !== undefined) {
    if (p.deepMode !== true || parsed.intent !== "draft") {
      throw new StudioError("INVALID_STUDIO_REQUEST", "深度精写仅适用于整章起草。");
    }
    deepMode = true;
  }
  let rehearsal: readonly string[] | undefined;
  if (p.rehearsal !== undefined) {
    if (parsed.intent !== "discuss" || parsed.matrix || parsed.audition) {
      throw new StudioError("INVALID_STUDIO_REQUEST", "角色推演仅适用于普通讨论。");
    }
    const cast = items(p.rehearsal, "角色推演名单", 8, (item) => nonempty(item, "角色名", 80).trim());
    if (cast.length === 0) throw new StudioError("INVALID_STUDIO_REQUEST", "角色推演名单不能为空。");
    rehearsal = [...new Set(cast)];
  }
  if (deepMode === undefined && rehearsal === undefined) return parsed;
  return {
    ...parsed,
    ...(deepMode === true ? { deepMode: true as const } : {}),
    ...(rehearsal === undefined ? {} : { rehearsal }),
  };
}

export function serveBookAndStudio(endpoint: MessagePortEndpoint, studio: StudioSession, options: ServeWorkspaceOptions) {
  let receiveBook: (frame: unknown) => void;
  let closed = false;
  let launching = 0;
  let applying: string | null = null;
  const pending = new Map<string, { saveId: string; recovering: boolean }>();
  const sendStudio = (frame: StudioResponse) => { if (!closed) endpoint.postMessage(frame); };

  async function studioMessage(frame: Record<string, unknown>) {
    const reqId = typeof frame.reqId === "string" ? frame.reqId : "invalid";
    try {
      identifier(frame.reqId, "创作请求编号");
      if (frame.mountId !== studio.repo.mountId || "kind" in frame || "facet" in frame) {
        throw new StudioError("INVALID_STUDIO_REQUEST", "创作命令不属于当前书会话。");
      }
      let result: unknown;
      let start: (() => void) | undefined;
      if (frame.method === "listChapterSeals") {
        if (frame.params !== undefined) throw new StudioError("INVALID_STUDIO_REQUEST", "封章列表命令不接受参数。");
        result = studio.listChapterSeals();
      } else if (frame.method === "sealChapter") {
        const params = record(frame.params, "封章参数");
        const chapterId = nonempty(params.chapterId, "章 ID", 512);
        const profileId = identifier(params.profileId, "模型档案");
        result = await studio.sealChapter({ chapterId, profileId });
      } else if (frame.method === "getBlueprint") {
        if (frame.params !== undefined) throw new StudioError("INVALID_STUDIO_REQUEST", "读取蓝图命令不接受参数。");
        result = studio.getBlueprint();
      } else if (frame.method === "saveBlueprint") {
        const params = record(frame.params, "保存蓝图参数");
        const blueprint = params.blueprint === null
          ? null
          : validateBlueprint(params.blueprint, "INVALID_STUDIO_REQUEST");
        result = studio.saveBlueprint(blueprint);
      } else if (frame.method === "deconstructHitSample") {
        const params = record(frame.params, "爆款拆书参数");
        const sampleText = nonempty(params.sampleText, "爆款样章", 32_000);
        const rawTitle = params.sampleTitle === undefined ? undefined : text(params.sampleTitle, "样章标题", 200).trim();
        const profileId = identifier(params.profileId, "模型档案");
        result = await studio.deconstructHitSample({
          sampleText,
          ...(rawTitle ? { sampleTitle: rawTitle } : {}),
          profileId,
        });
      } else if (frame.method === "generateStoryBlueprint") {
        const params = record(frame.params, "生成立项蓝图参数");
        const idea = nonempty(params.idea, "核心脑洞", 4_000);
        const channel = validateWebNovelChannel(params.channel, "INVALID_STUDIO_REQUEST");
        const referenceDna = params.referenceDna === undefined
          ? undefined
          : validateHitNovelDna(params.referenceDna, "INVALID_STUDIO_REQUEST");
        const profileId = identifier(params.profileId, "模型档案");
        result = await studio.generateStoryBlueprint({
          idea,
          channel,
          ...(referenceDna === undefined ? {} : { referenceDna }),
          profileId,
        });
      } else if (frame.method === "regenerateChapterBeats") {
        const params = record(frame.params, "重排章纲节拍参数");
        const order = sequence(params.order, "章序", 1);
        const rawTwist = params.twistHint === undefined ? undefined : text(params.twistHint, "改写指令", 2_000).trim();
        const profileId = identifier(params.profileId, "模型档案");
        result = await studio.regenerateChapterBeats({
          order,
          ...(rawTwist ? { twistHint: rawTwist } : {}),
          profileId,
        });
      } else if (frame.method === "draftChapterByBeats") {
        const params = record(frame.params, "分场成章参数");
        const chapterId = params.chapterId === undefined ? undefined : nonempty(params.chapterId, "章 ID", 512).trim();
        const order = sequence(params.order, "章序", 1);
        const beatPlan = validateChapterBeatPlan(params.beatPlan, "INVALID_STUDIO_REQUEST");
        const targetChars = sequence(params.targetChars, "目标字数", 500);
        if (targetChars > 20_000) throw new StudioError("INVALID_STUDIO_REQUEST", "目标字数超出上限。");
        const profileId = identifier(params.profileId, "模型档案");
        result = await studio.draftChapterByBeats({
          ...(chapterId === undefined ? {} : { chapterId }),
          order,
          beatPlan,
          targetChars,
          profileId,
          onProgress: (progress) => {
            if (!closed) {
              endpoint.postMessage({
                type: "director_event",
                mountId: studio.repo.mountId,
                reqId,
                ...(chapterId === undefined ? {} : { chapterId }),
                progress,
              } satisfies DirectorProgressEvent);
            }
          },
        });
      } else if (frame.method === "refineDirectorDraft") {
        const params = record(frame.params, "总导演精修成稿参数");
        const candidateRef = parseCandidateRef(params.candidateRef);
        const order = sequence(params.order, "章序", 1);
        const beatPlan = validateChapterBeatPlan(params.beatPlan, "INVALID_STUDIO_REQUEST");
        if (params.mode !== "amplify_payoff" && params.mode !== "sharpen_hook") {
          throw new StudioError("INVALID_STUDIO_REQUEST", "精修模式须为 amplify_payoff 或 sharpen_hook。");
        }
        const mode: DirectorRefineMode = params.mode;
        const rawHint = params.hint === undefined ? undefined : text(params.hint, "精修补充指令", 2_000).trim();
        const profileId = identifier(params.profileId, "模型档案");
        const refineChapterId = (() => {
          const topic = studio.store.current.topics.find((t) => t.title === "总导演成章记录");
          const cand = topic?.candidates.find((c) => c.ref.id === candidateRef.id && c.ref.version === candidateRef.version);
          return cand?.target.kind === "chapter" ? cand.target.chapterId : undefined;
        })();
        result = await studio.refineDirectorDraft({
          candidateRef,
          order,
          beatPlan,
          mode,
          ...(rawHint ? { hint: rawHint } : {}),
          profileId,
          onProgress: (progress) => {
            if (!closed) {
              endpoint.postMessage({
                type: "director_event",
                mountId: studio.repo.mountId,
                reqId,
                ...(refineChapterId === undefined ? {} : { chapterId: refineChapterId }),
                progress,
              } satisfies DirectorProgressEvent);
            }
          },
        });
      } else if (frame.method === "bootstrapBlueprintFromManuscript") {
        const params = record(frame.params, "旧书反推蓝图参数");
        const channel = validateWebNovelChannel(params.channel, "INVALID_STUDIO_REQUEST");
        const rawHint = params.hint === undefined ? undefined : text(params.hint, "接管补充方向", 2_000).trim();
        const profileId = identifier(params.profileId, "模型档案");
        result = await studio.bootstrapBlueprintFromManuscript({
          channel,
          ...(rawHint ? { hint: rawHint } : {}),
          profileId,
        });
      } else if (frame.method === "cascadeUpdatePlannedBeats") {
        const params = record(frame.params, "顺延调纲参数");
        const fromOrder = sequence(params.fromOrder, "起始章序", 1);
        const rawReason = params.driftReason === undefined ? undefined : text(params.driftReason, "偏离原因", 2_000).trim();
        const profileId = identifier(params.profileId, "模型档案");
        result = await studio.cascadeUpdatePlannedBeats({
          fromOrder,
          ...(rawReason ? { driftReason: rawReason } : {}),
          profileId,
        });
      } else if (frame.method === "regenerateTitleCandidates") {
        const params = record(frame.params, "重抽书名简介参数");
        const profileId = identifier(params.profileId, "模型档案");
        result = await studio.regenerateTitleCandidates({ profileId });
      } else if (frame.method === "generateChapterAuthorNote") {
        const params = record(frame.params, "生成作者有话说参数");
        const chapterId = nonempty(params.chapterId, "章 ID", 512).trim();
        const order = sequence(params.order, "章序", 1);
        const profileId = identifier(params.profileId, "模型档案");
        result = await studio.generateChapterAuthorNote({ chapterId, order, profileId });
      } else {
        const command = studioCommand(frame.method, frame.params);
        switch (command.method) {
          case "listTopics": result = studio.listTopics(); break;
          case "readTopic":
            if ("preview" in command.params) {
              const rawPreview = frame.params !== null && typeof frame.params === "object"
                ? (frame.params as Record<string, unknown>).preview : undefined;
              result = await studio.preview(command.params.topicId, withExtendedTaskFields(rawPreview, command.params.preview));
            } else {
              result = studio.readTopic(command.params.topicId);
            }
            break;
          case "editTopic": result = studio.editTopic(command.params); break;
          case "run": {
            if (applying !== null) throw new StudioError("NEEDS_REVIEW", "卷章或伏笔正在变更，请稍后重新核对取材。");
            launching++;
            try {
              const rawTask = frame.params !== null && typeof frame.params === "object"
                ? (frame.params as Record<string, unknown>).task : undefined;
              const prepared = await studio.prepareRun(command.params.topicId, withExtendedTaskFields(rawTask, command.params.task));
              result = { runId: prepared.runId };
              start = prepared.start;
            } finally { launching--; }
            break;
          }
          case "cancel": result = studio.cancel(command.params.runId); break;
          default:
            throw new StudioError("UNSUPPORTED_STUDIO_METHOD", "此创作命令不可用。");
        }
      }
      sendStudio({ type: "studio_ok", reqId, result });
      if (!closed) start?.();
    } catch (error) {
      const safe = error instanceof StudioError || error instanceof BookReadError;
      sendStudio({ type: "studio_err", reqId, code: safe ? error.code : "STUDIO_UNAVAILABLE",
        message: safe ? error.message : "创作会话本机操作失败，作者文件仍由文件仓处理。",
        ...(error instanceof StudioError && error.current !== undefined ? { current: error.current } : {}) });
    }
  }

  const off = endpoint.onMessage((raw) => {
    if (closed) return;
    if (raw === null || typeof raw !== "object") { receiveBook(raw); return; }
    const frame = raw as Record<string, unknown>;
    if (frame.type === "studio_req") {
      void studioMessage(frame);
      return;
    }
    if (frame.type === "workspace_req" && typeof frame.reqId === "string" && frame.reqId.length > 0) {
      if (frame.adoption !== undefined) {
        try {
          const saveId = prepareAdoption(studio, frame);
          pending.set(frame.reqId, { saveId, recovering: false });
        } catch (error) {
          endpoint.postMessage({ type: "workspace_err", reqId: frame.reqId, code: "INVALID_SAVE_REQUEST",
            message: error instanceof StudioError || error instanceof BookSaveError || error instanceof BookReadError ? error.message :
              "无法保全采纳关系。请检查本机存储后重试。" } satisfies WorkspacePortResponse);
          return;
        }
        const { adoption, ...bookFrame } = frame;
        receiveBook(bookFrame);
        return;
      }
      if (frame.method === "applyMaintenance") {
        if (launching || studio.hasActiveRun || studio.hasActiveDirectorOp || applying !== null) {
          endpoint.postMessage({ type: "workspace_err", reqId: frame.reqId, code: "INVALID_MAINTENANCE_REQUEST",
            message: "请先等待当前创作或维护完成，再重新预览。" } satisfies WorkspacePortResponse);
          return;
        }
        const maintenanceReqId = frame.reqId;
        applying = maintenanceReqId;
        try {
          receiveBook(raw);
        } finally {
          if (applying === maintenanceReqId) applying = null;
        }
        return;
      }
      if (frame.method === "recover" && frame.params !== null && typeof frame.params === "object" && "saveId" in frame.params &&
          typeof frame.params.saveId === "string") pending.set(frame.reqId, { saveId: frame.params.saveId, recovering: true });
    }
    receiveBook(raw);
  });

  const bookBinding = serveWorkspacePort({ ...endpoint,
    onMessage(handler) { receiveBook = handler; return off; },
    postMessage(message) {
      const reply = message as WorkspacePortResponse;
      if (applying === reply.reqId) applying = null;
      const tracked = pending.get(reply.reqId);
      if (tracked !== undefined) {
        pending.delete(reply.reqId);
        try {
          observeAdoption(studio, reply, tracked.saveId, tracked.recovering);
        } catch {
          // 文件仓真实回执不受本机创作记录写入影响。界面以已读回的采纳记录单独确认关联。
        }
      }
      endpoint.postMessage(reply);
    },
  }, studio.repo, options);

  const close = () => {
    if (closed) return;
    closed = true;
    applying = null;
    pending.clear();
    studio.close();
    bookBinding.close();
  };
  endpoint.onClose(close);
  return { close };
}
