import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { CandidateRef, ChapterSealBundle, StudioTopic } from "../shared/studio-contract.js";
import { decisionRef, identifier, items, nonempty, parseBrief, parseSamples, record, sequence, StudioError, text, writingTarget } from "./studio-input.js";

export interface AdoptionAttempt {
  readonly kind: "create" | "save";
  readonly topicId: string;
  readonly candidate: CandidateRef;
  readonly saveId: string;
  readonly mountId: string;
  readonly editSeq: number;
  readonly chapterId?: string;
  readonly editSessionId?: string;
  readonly targetHashHex?: string;
}

export interface CreatedTarget {
  readonly topicId: string;
  readonly candidate: CandidateRef;
  readonly chapterId: string;
  readonly fileHashHex: string;
  readonly saveId: string;
}

interface StudioState {
  readonly version: 1;
  readonly topics: readonly StudioTopic[];
  readonly attempts: readonly AdoptionAttempt[];
  readonly created: readonly CreatedTarget[];
  readonly seals?: readonly ChapterSealBundle[];
}

const SEAL_ENTITY_KINDS = new Set(["character", "place", "item", "organization", "concept", "rule"]);

function validateSealBundle(raw: unknown): void {
  const bundle = record(raw, "封章记忆");
  nonempty(bundle.chapterId, "封章 ID", 512);
  nonempty(bundle.chapterTitle, "封章题", 512);
  if (typeof bundle.fileHashHex !== "string" || !/^[0-9a-f]{64}$/u.test(bundle.fileHashHex)) {
    throw new StudioError("STUDIO_RECORD_INVALID", "封章版本哈希无效，已保留原件。");
  }
  if (typeof bundle.generatedAt !== "number" || !Number.isFinite(bundle.generatedAt)) {
    throw new StudioError("STUDIO_RECORD_INVALID", "封章时间无效，已保留原件。");
  }
  text(bundle.oneLiner, "封章一句话摘要", 1_000);
  text(bundle.sceneBeats, "封章节拍", 4_000);
  if (typeof bundle.tensionScore !== "number" || !Number.isFinite(bundle.tensionScore)) {
    throw new StudioError("STUDIO_RECORD_INVALID", "封章张力分无效，已保留原件。");
  }
  items(bundle.activeCharacters, "出场人物", 64, (item) => nonempty(item, "人物名", 160));
  items(bundle.factProposals, "设定提案", 64, (item) => {
    const proposal = record(item, "设定提案");
    nonempty(proposal.id, "提案 ID", 256);
    nonempty(proposal.entityName, "实体名", 160);
    if (proposal.entityId !== undefined) nonempty(proposal.entityId, "实体 ID", 256);
    if (typeof proposal.entityKind !== "string" || !SEAL_ENTITY_KINDS.has(proposal.entityKind)) {
      throw new StudioError("STUDIO_RECORD_INVALID", "封章实体类别无效，已保留原件。");
    }
    if (proposal.slot !== undefined) nonempty(proposal.slot, "设定槽位", 160);
    nonempty(proposal.text, "设定陈述", 2_000);
    nonempty(proposal.quote, "设定引文", 4_000);
    if (typeof proposal.quoteVerified !== "boolean") {
      throw new StudioError("STUDIO_RECORD_INVALID", "封章引文核验标记无效，已保留原件。");
    }
    if (proposal.resolveOldFactId !== undefined) nonempty(proposal.resolveOldFactId, "旧事实 ID", 256);
  });
  items(bundle.voiceprints, "封章声纹", 32, (item) => {
    const vp = record(item, "封章声纹");
    nonempty(vp.speaker, "说话人", 160);
    nonempty(vp.quote, "声纹台词", 2_000);
    nonempty(vp.styleNote, "声纹注记", 1_000);
  });
  if (bundle.storyTimeSpan !== undefined) text(bundle.storyTimeSpan, "封章时间跨度", 600);
  if (bundle.chapterEndState !== undefined) text(bundle.chapterEndState, "封章章末定格", 1_000);
  if (bundle.timelineEvents !== undefined) {
    items(bundle.timelineEvents, "封章时间线", 32, (item) => {
      const ev = record(item, "封章时间线节点");
      nonempty(ev.id, "时间线节点 ID", 256);
      nonempty(ev.when, "时间锚点", 240);
      nonempty(ev.event, "时间线事件", 1_200);
      nonempty(ev.quote, "时间线引文", 4_000);
      if (typeof ev.quoteVerified !== "boolean") {
        throw new StudioError("STUDIO_RECORD_INVALID", "封章时间线引文核验标记无效，已保留原件。");
      }
    });
  }
}

function durableWrite(target: string, state: StudioState) {
  const dir = path.dirname(target);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const temp = path.join(dir, `.${randomUUID()}.tmp`);
  const fd = fs.openSync(temp, "wx", 0o600);
  try {
    try {
      fs.writeFileSync(fd, JSON.stringify(state));
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
    fs.renameSync(temp, target);
    const parent = fs.openSync(dir, "r");
    try { fs.fsyncSync(parent); } finally { fs.closeSync(parent); }
  } finally {
    fs.rmSync(temp, { force: true });
  }
}

function load(target: string): StudioState {
  let bytes: string;
  try { bytes = fs.readFileSync(target, "utf8"); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return { version: 1, topics: [], attempts: [], created: [] };
    throw error;
  }
  const state = record(JSON.parse(bytes), "创作记录");
  if (state.version !== 1 || !Array.isArray(state.topics) || !Array.isArray(state.attempts) || !Array.isArray(state.created)) {
    throw new StudioError("STUDIO_RECORD_INVALID", "本机创作记录格式无法读取，已保留原件。");
  }
  for (const raw of state.topics) {
    const topic = record(raw, "本机主题");
    if (typeof topic.id !== "string" || typeof topic.title !== "string" || !Number.isSafeInteger(topic.revision) ||
        !Number.isFinite(topic.updatedAt) || !Array.isArray(topic.chapterIds) || !Array.isArray(topic.messages) ||
        !Array.isArray(topic.decisions) || !Array.isArray(topic.selectedDecisions) || !Array.isArray(topic.candidates) ||
        !Array.isArray(topic.opinions) || !Array.isArray(topic.runs) || !Array.isArray(topic.adoptions)) {
      throw new StudioError("STUDIO_RECORD_INVALID", "本机主题格式无法读取，已保留原件。");
    }
    if (topic.privateNote !== undefined) text(topic.privateNote, "本机备注", 8000);
    for (const rawMessage of topic.messages) {
      const message = record(rawMessage, "讨论消息");
      if (message.samples !== undefined) parseSamples(message.samples);
      if (Array.isArray(message.options)) for (const rawOption of message.options) {
        const option = record(rawOption, "走向");
        if (option.sceneSources !== undefined) {
          const refs = items(option.sceneSources, "场景来源", 24, (row) =>
            items(row, "场景依据", 12, (part) => nonempty(part, "原话", 500)));
          if (!Array.isArray(option.scenes) || option.scenes.length !== refs.length) {
            throw new StudioError("STUDIO_RECORD_INVALID", "场景来源与走向不符，已保留原件。");
          }
        }
      }
    }
    if (topic.briefs !== undefined) {
      if (!Array.isArray(topic.briefs)) throw new StudioError("STUDIO_RECORD_INVALID", "约定历史无法读取。");
      for (const [i, rawBrief] of topic.briefs.entries()) {
        const brief = record(rawBrief, "约定");
        parseBrief(brief);
        if (brief.version !== i + 1) throw new StudioError("STUDIO_RECORD_INVALID", "约定版本不连续。");
        writingTarget(brief.target);
        items(brief.decisions, "方向", 24, decisionRef);
        if (!Array.isArray(brief.premises)) throw new StudioError("STUDIO_RECORD_INVALID", "约定缺少前提来源。");
        for (const value of brief.premises) {
          const premise = record(value, "前提");
          identifier(premise.topicId, "来源主题");
          identifier(premise.messageId, "来源消息");
          nonempty(premise.text, "原话");
        }
      }
    }
    for (const value of topic.candidates) {
      const candidate = record(value, "本机稿件");
      if (candidate.keep !== undefined) {
        const keep = nonempty(candidate.keep, "必留句", 1000);
        if (typeof candidate.text !== "string" || !candidate.text.includes(keep)) {
          throw new StudioError("STUDIO_RECORD_INVALID", "候选中找不到标记的必留原句，已保留原件。");
        }
      }
      if (candidate.briefVersion !== undefined) sequence(candidate.briefVersion, "约定版本", 1);
    }
  }
  if (state.seals !== undefined) {
    if (!Array.isArray(state.seals)) throw new StudioError("STUDIO_RECORD_INVALID", "本机封章记录格式无法读取，已保留原件。");
    for (const rawSeal of state.seals) validateSealBundle(rawSeal);
  }
  return state as unknown as StudioState;
}

export class StudioStore {
  private state: StudioState | null = null;
  private readonly file: string;

  constructor(root: string, realBookRoot: string, bookId: string) {
    const key = createHash("sha256").update(JSON.stringify([realBookRoot, bookId])).digest("hex");
    this.file = path.join(root, key, "workspace.json");
  }

  get current(): StudioState {
    if (this.state === null) {
      const fromDisk = load(this.file);
      this.state = { ...fromDisk, topics: fromDisk.topics.map((topic) => ({ ...topic, runs: topic.runs.map((run) =>
        run.state === "running" ? { ...run, state: "failed", phase: "finished", message: "上次运行已中断。可重读已存稿件。" } : run),
      })) };
    }
    return this.state;
  }

  commit(next: StudioState): void {
    durableWrite(this.file, next);
    this.state = next;
  }

  updateTopic(topic: StudioTopic, also: Partial<Pick<StudioState, "attempts" | "created">> = {}): void {
    const { topics } = this.current;
    const existing = topics.some((item) => item.id === topic.id);
    this.commit({ ...this.current, ...also, topics: existing ? topics.map((item) => item.id === topic.id ? topic : item) : [...topics, topic] });
  }

  listChapterSeals(): readonly ChapterSealBundle[] {
    return this.current.seals ?? [];
  }

  upsertChapterSeal(bundle: ChapterSealBundle): void {
    const existing = this.current.seals ?? [];
    const found = existing.some((item) => item.chapterId === bundle.chapterId);
    const seals = found
      ? existing.map((item) => item.chapterId === bundle.chapterId ? bundle : item)
      : [...existing, bundle];
    this.commit({ ...this.current, seals });
  }
}
