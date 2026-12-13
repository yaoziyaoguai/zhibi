import {
  assertSegmentsSpoilerFree,
  buildSpoilerCanaryAutomaton,
  SpoilerEgressBlockedError,
  stripTaintedChunks,
  type LockedProgressionSource,
  type StrippableSourceChunk,
} from "../canary-gate.js";
import { groundModelScopedEdit, GroundingFailedError, type ParagraphCoordinateEntry } from "../grounding.js";
import { ProviderTimeoutError } from "../llm/pi-ai-adapter.js";
import type {
  AnchoredTextEditUtf16,
  CacheAlignedLlmRequest,
  CodexEntityView,
  ContextTrace,
  LlmPort,
  LlmToolDeclaration,
  ModelScopedEditDraft,
  OpaqueTurn,
  PovMode,
  ProposalView,
  SearchHitUtf16,
  SkillBranchId,
  SkillDescriptor,
  SkillInvokeInput,
  SkillRunError,
  SkillRunEvent,
  StyleProfileView,
  ToolExecutionResult,
} from "../types.js";
import { uuidv7 } from "../utf16.js";
import { StreamingProseProjector } from "./prose-projector.js";

const CJK_TOKENS_PER_CHAR = 1.35;
const MAX_TOOL_TURNS = 4;

export const WRITER_VIEW_TOOLS: ReadonlyArray<LlmToolDeclaration> = [
  {
    name: "search_manuscript_fts",
    description: "在已写前文（严格不超过当前章节）中按专名或关键词检索原文片段与事件。",
    parametersJsonSchema: {
      type: "object",
      properties: {
        query: { type: "string", description: "专名或检索词，如 鱼符、鬼市账册" },
        limit: { type: "number", description: "返回条数上限（1~10）" },
      },
      required: ["query"],
      additionalProperties: false,
    },
    strictJsonSchema: "prefer",
  },
  {
    name: "query_codex_timeline",
    description: "查询指定角色或信物截至当前章节已生效的公开设定状态。",
    parametersJsonSchema: {
      type: "object",
      properties: {
        entityNameOrId: { type: "string", description: "角色或器物名称/ID" },
      },
      required: ["entityNameOrId"],
      additionalProperties: false,
    },
    strictJsonSchema: "prefer",
  },
  {
    name: "propose_prose_patch",
    description:
      "提交小说正文续写或段落原位改写提案。严禁输出字符数字偏移，改写必须通过 paragraphId（如 p_002）与原句片段 searchQuote 锚定。",
    parametersJsonSchema: {
      type: "object",
      properties: {
        mode: {
          type: "string",
          enum: ["replace_range", "insert_at_cursor", "append_chapter"],
          description: "选区/原句替换用 replace_range，光标续写用 insert_at_cursor，章末续写用 append_chapter",
        },
        summaryNote: { type: "string", description: "一句话创作意图说明" },
        edits: {
          type: "array",
          items: {
            type: "object",
            properties: {
              paragraphId: {
                type: "string",
                description: "目标段落标签 ID（如 p_001；章末续写填最后一段 ID 或 append）",
              },
              searchQuote: {
                type: "string",
                description: "replace_range 模式下目标段内需被替换的唯一原句片段；续写模式留空字符串",
              },
              replacement: {
                type: "string",
                description: "新生成的纯净小说散文正文（严禁包含 [§p_xxx] 标签或解释废话）",
              },
            },
            required: ["paragraphId", "searchQuote", "replacement"],
            additionalProperties: false,
          },
        },
      },
      required: ["mode", "summaryNote", "edits"],
      additionalProperties: false,
    },
    strictJsonSchema: "prefer",
  },
];

export const BUILTIN_SKILL_DESCRIPTORS: ReadonlyArray<SkillDescriptor> = [
  {
    id: "builtin:omni-director",
    name: "全能导演（单轮自路由）",
    description: "⌘K 统一创作入口：自动在同轮内完成前文伏笔检索答疑、光标续写或段落精修",
    scope: "builtin",
    sourceHash: null,
    approved: true,
    viewKind: "writer",
    outputKind: "prose_patch",
    requiresTools: true,
    minContextWindow: 16_000,
  },
  {
    id: "builtin:prose-director",
    name: "沉浸续写与改写",
    description: "严守个人文风与当前 POV 锁推进场景动作与张力",
    scope: "builtin",
    sourceHash: null,
    approved: true,
    viewKind: "writer",
    outputKind: "prose_patch",
    requiresTools: true,
    minContextWindow: 16_000,
  },
  {
    id: "builtin:sensory-expand",
    name: "五感动作分镜扩写",
    description: "结合角色当前伤势与器物状态强化听觉、触觉、嗅觉冷硬细节",
    scope: "builtin",
    sourceHash: null,
    approved: true,
    viewKind: "writer",
    outputKind: "prose_patch",
    requiresTools: true,
    minContextWindow: 16_000,
  },
  {
    id: "builtin:de-ai-humanizer",
    name: "去 AI 味冷硬洗练",
    description: "剥离网文 AI 套话与空洞形容词，用短句动作替代情绪直述",
    scope: "builtin",
    sourceHash: null,
    approved: true,
    viewKind: "writer",
    outputKind: "prose_patch",
    requiresTools: true,
    minContextWindow: 16_000,
  },
  {
    id: "builtin:dialogue-voice",
    name: "角色台词与潜台词打磨",
    description: "依据角色口癖档案与动作停顿打磨人物对白辨识度",
    scope: "builtin",
    sourceHash: null,
    approved: true,
    viewKind: "writer",
    outputKind: "prose_patch",
    requiresTools: true,
    minContextWindow: 16_000,
  },
  {
    id: "builtin:blind-reader-jury",
    name: "盲测毒舌读者陪审团",
    description: "纯读者已读视野（零后台设定集与零底牌）检验追读留存与考据漏洞",
    scope: "builtin",
    sourceHash: null,
    approved: true,
    viewKind: "reader",
    outputKind: "critique_cards",
    requiresTools: true,
    minContextWindow: 32_000,
  },
  {
    id: "builtin:braindump-architect",
    name: "卷纲起承转合拆拍",
    description: "将零散脑洞结晶为分卷四步弧光与多线交叉节拍矩阵",
    scope: "builtin",
    sourceHash: null,
    approved: true,
    viewKind: "omniscient",
    outputKind: "beat_matrix",
    requiresTools: true,
    minContextWindow: 32_000,
  },
  {
    id: "builtin:plot-unstuck",
    name: "反套路三岔卡文破局",
    description: "联合未回收伏笔提供 3 条互斥剧情破局走向",
    scope: "builtin",
    sourceHash: null,
    approved: true,
    viewKind: "omniscient",
    outputKind: "plot_options",
    requiresTools: true,
    minContextWindow: 32_000,
  },
  {
    id: "builtin:continuity-auditor",
    name: "跨章吃书与改设定雷达",
    description: "确定性引用漏斗预筛 + 跨章一致性核查",
    scope: "builtin",
    sourceHash: null,
    approved: true,
    viewKind: "omniscient",
    outputKind: "retcon_audit",
    requiresTools: true,
    minContextWindow: 32_000,
  },
  {
    id: "builtin:chapter-seal-clerk",
    name: "封章场记与状态提取",
    description: "提炼 120 字滚动摘要、设定演进子项与主谓宾因果事件",
    scope: "builtin",
    sourceHash: null,
    approved: true,
    viewKind: "seal",
    outputKind: "seal_bundle",
    requiresTools: true,
    minContextWindow: 32_000,
  },
];

export interface ChapterCompileSnapshot {
  bookId: string;
  bookTitle: string;
  worldCharter: string;
  chapterId: string;
  chapterSeq: number;
  chapterTitle: string;
  revision: number;
  content: string;
  povEntityId: string | null;
  povMode: PovMode;
  styleProfile: StyleProfileView | null;
  volumeTitle: string;
  volumeDigest600: string | null;
  recentSummaries: ReadonlyArray<{ seqNum: number; title: string; summary120: string }>;
  paragraphs: ReadonlyArray<ParagraphCoordinateEntry>;
  entitiesAtSlice: ReadonlyArray<CodexEntityView>;
  directMentionEntityIds: ReadonlySet<string>;
  cascadeEntityIds: ReadonlySet<string>;
  lockedProgressions: ReadonlyArray<LockedProgressionSource>;
}

export interface CheckpointHysteresisState {
  anchorParagraphId: string | null;
  anchorEndU16: number;
}

export interface OmniDirectorDeps {
  llm: LlmPort;
  resolveApiKey: (profileId: string) => Promise<string> | string;
  getHysteresis: (chapterId: string) => CheckpointHysteresisState | undefined;
  setHysteresis: (chapterId: string, state: CheckpointHysteresisState) => void;
  searchFtsUpTo: (query: string, upToChapterSeq: number, limit: number) => Promise<SearchHitUtf16[]>;
  saveProposal: (proposal: ProposalView) => void;
  saveRunLog: (entry: {
    runId: string;
    skillId: string;
    skillSourceHash: string | null;
    chapterId: string | null;
    directive: string | null;
    answerText: string | null;
    trace: ContextTrace;
  }) => void;
  customSkillPrompt?: { descriptor: SkillDescriptor; body: string };
}

function estimateTokens(text: string): number {
  return Math.ceil(text.length * CJK_TOKENS_PER_CHAR);
}

/**
 * 计算光标前 `[1,200, 1,800]` UTF-16 码元迟滞锁的 `chapter_checkpoint` 段落锚点：
 * - 锚点严格位于光标/选区所在段落之前（`endU16 <= cursorBoundU16`）；
 * - 只要上次锚点仍在光标前且距离光标不超过 `1,800` 码元，就原地冻结该锚点不移动，保证连续 `⌘K` 100% 命中缓存断点！
 */
export function selectCheckpointParagraphAnchor(
  paragraphs: ReadonlyArray<ParagraphCoordinateEntry>,
  cursorBoundU16: number,
  prev: CheckpointHysteresisState | undefined,
): { checkpointParagraphs: ParagraphCoordinateEntry[]; tailParagraphs: ParagraphCoordinateEntry[]; anchorId: string | null } {
  const beforeCursor: ParagraphCoordinateEntry[] = [];
  const tailParagraphs: ParagraphCoordinateEntry[] = [];

  // 至少保留光标前最后 1 段在 volatile_turn 以提供紧邻上下文，其余稳定前文进入 chapter_checkpoint
  for (let i = 0; i < paragraphs.length; i++) {
    const p = paragraphs[i]!;
    if (p.endU16 <= cursorBoundU16 && i < paragraphs.length - 1) {
      beforeCursor.push(p);
    } else {
      tailParagraphs.push(p);
    }
  }

  if (beforeCursor.length === 0) {
    return { checkpointParagraphs: [], tailParagraphs: [...paragraphs], anchorId: null };
  }

  if (prev?.anchorParagraphId) {
    const prevIdx = beforeCursor.findIndex((p) => p.paragraphId === prev.anchorParagraphId);
    if (prevIdx !== -1) {
      const prevAnchor = beforeCursor[prevIdx]!;
      const unanchoredChars = cursorBoundU16 - prevAnchor.endU16;
      if (unanchoredChars >= 0 && unanchoredChars <= 1800) {
        return {
          checkpointParagraphs: beforeCursor.slice(0, prevIdx + 1),
          tailParagraphs: [...beforeCursor.slice(prevIdx + 1), ...tailParagraphs],
          anchorId: prevAnchor.paragraphId,
        };
      }
    }
  }

  // 当未锚定前文累计 >= 1200 字（或首次超过阈值）时，推进锚点至 beforeCursor 末尾段落
  const lastBefore = beforeCursor[beforeCursor.length - 1]!;
  if (lastBefore.endU16 < 1200 && prev === undefined && beforeCursor.length <= 2) {
    return { checkpointParagraphs: [], tailParagraphs: [...paragraphs], anchorId: null };
  }

  return {
    checkpointParagraphs: beforeCursor,
    tailParagraphs,
    anchorId: lastBefore.paragraphId,
  };
}

export async function* executeWriterSkillLoop(
  runId: string,
  input: SkillInvokeInput,
  descriptor: SkillDescriptor,
  snap: ChapterCompileSnapshot,
  deps: OmniDirectorDeps,
  signal: AbortSignal,
): AsyncIterable<SkillRunEvent> {
  const branch: SkillBranchId = input.branchLabel ?? "A";

  if (descriptor.requiresTools && !input.model.capabilities.supportsTools) {
    yield {
      type: "failed",
      error: {
        code: "MODEL_CAPABILITY_MISMATCH",
        detail: `模型 ${input.model.displayName} 不支持工具调用，无法运行 ${descriptor.name}`,
      },
    };
    return;
  }

  if (input.model.capabilities.contextWindow < descriptor.minContextWindow) {
    yield {
      type: "failed",
      error: {
        code: "MODEL_CAPABILITY_MISMATCH",
        detail: `模型上下文窗口 (${input.model.capabilities.contextWindow}) 小于技能最低要求 (${descriptor.minContextWindow})`,
      },
    };
    return;
  }

  let apiKey: string;
  try {
    apiKey = (await deps.resolveApiKey(input.model.profileId)).trim();
  } catch (err) {
    yield {
      type: "failed",
      error: {
        code: "MISSING_API_KEY",
        detail: err instanceof Error ? err.message : String(err),
      },
    };
    return;
  }
  if (apiKey.length === 0) {
    yield {
      type: "failed",
      error: {
        code: "MISSING_API_KEY",
        detail: `尚未为云端模型「${input.model.displayName}」配置 API Key，请先在右上角云端密钥箱中填入密钥。`,
      },
    };
    return;
  }

  const cursorBoundU16 =
    input.selection !== undefined
      ? input.selection.from
      : input.cursorOffsetU16 !== undefined
        ? input.cursorOffsetU16
        : snap.content.length;

  const prevHysteresis = deps.getHysteresis(snap.chapterId);
  const { checkpointParagraphs, tailParagraphs, anchorId } = selectCheckpointParagraphAnchor(
    snap.paragraphs,
    cursorBoundU16,
    prevHysteresis,
  );
  if (anchorId !== null) {
    const anchorPara = checkpointParagraphs[checkpointParagraphs.length - 1]!;
    deps.setHysteresis(snap.chapterId, {
      anchorParagraphId: anchorId,
      anchorEndU16: anchorPara.endU16,
    });
  }

  // 组装可剥离上下文块（按主角保底 -> POV -> @显式挂载 -> 本章直接提及 -> 级联唤醒优先级排序）
  const pinnedSet = new Set(input.pinnedEntityIds ?? []);
  const awakenedEntities: Array<ContextTrace["awakenedEntities"][number]> = [];
  const entityChunks: StrippableSourceChunk[] = [];
  const blindspotLines: string[] = [];

  const rankedEntities = [...snap.entitiesAtSlice]
    .map((ent) => {
      let reason: ContextTrace["awakenedEntities"][number]["reason"] | null = null;
      let score = 0;
      if (ent.isReservedProtagonist) {
        reason = "protagonist";
        score = 1000;
      } else if (snap.povEntityId === ent.id) {
        reason = "pov";
        score = 950;
      } else if (pinnedSet.has(ent.id)) {
        reason = "pinned";
        score = 900;
      } else if (snap.directMentionEntityIds.has(ent.id)) {
        reason = "direct_mention";
        score = 700 * ent.tokenWeight;
      } else if (snap.cascadeEntityIds.has(ent.id)) {
        reason = "cascade_relation";
        score = 450 * ent.tokenWeight;
      }
      return { ent, reason, score };
    })
    .filter((x): x is { ent: CodexEntityView; reason: NonNullable<typeof x.reason>; score: number } => x.reason !== null)
    .sort((a, b) => b.score - a.score);

  for (const { ent, reason } of rankedEntities) {
    const prog = ent.activeProgression;
    const isRestrictedFromPov =
      snap.povMode !== "omniscient" &&
      snap.povEntityId !== null &&
      snap.povEntityId !== ent.id &&
      prog !== null &&
      prog.visibilityScope === "restricted" &&
      !prog.knownByEntityIds.includes(snap.povEntityId);

    awakenedEntities.push({
      entityId: ent.id,
      name: ent.name,
      reason,
      effectiveChapter: prog ? prog.effectiveChapter : 0,
      spoilerShielded: ent.hasLockedSpoilerAtSlice,
      epistemicBlindspotForPov: isRestrictedFromPov,
    });

    if (isRestrictedFromPov && prog) {
      blindspotLines.push(
        `- 读者已知【${ent.name}】：${prog.stateSummary} —— 但当前视角人物对此毫不知情，严禁在心理、直觉或台词中开天眼透露！`,
      );
      continue;
    }

    const lines = [`### ${ent.name}（${ent.kind}）`];
    if (prog) {
      lines.push(`当前生效状态 (@Ch.${prog.effectiveChapter}, ${prog.lifecycle}): ${prog.stateSummary}`);
      // 未解锁期间 hiddenTruth 绝对物理剔除；非本人 POV 时仅注入表面克制微表情指令 actingDirective
      if (ent.hasLockedSpoilerAtSlice && prog.actingDirective && snap.povEntityId !== ent.id) {
        lines.push(`表面行为演技约束: ${prog.actingDirective}`);
      }
    }
    if (ent.voiceProfile) {
      lines.push(`台词腔调: ${ent.voiceProfile.toneDirectives}`);
    }
    entityChunks.push({
      sourceKind: "cascade_entity",
      sourceId: ent.id,
      text: lines.join("\n"),
    });
  }

  // 构建出站防剧透双层金丝雀自动机并外科手术式剥离污染块
  const { automaton: canaryAc, ruleCount: canaryRuleCount } = buildSpoilerCanaryAutomaton(
    descriptor.viewKind === "omniscient" ? [] : snap.lockedProgressions,
  );
  const { cleanChunks: cleanEntityChunks, dropped: strippedDrops } = stripTaintedChunks(
    entityChunks,
    canaryAc,
    canaryRuleCount,
  );

  const droppedChunks: Array<ContextTrace["droppedChunks"][number]> = [...strippedDrops];

  const bookSegmentText = [
    `# 执笔长篇叙事工作台 ·《${snap.bookTitle}》总宪章`,
    snap.worldCharter.trim().length > 0 ? snap.worldCharter.trim() : "保持冷硬写实叙事质感，人物言行严守前文因果与伤势器物约束。",
    "硬性写作纪律：",
    "1. 严禁使用“嘴角勾起一抹弧度”“空气仿佛凝固”“眼中闪过一丝不易察觉的寒芒”等网文 AI 套话；用具体动作、器物触感与环境声响承载张力。",
    "2. 若需改写或续写小说正文，必须调用 `propose_prose_patch` 工具提交纯净正文补丁（严禁在工具外直接把正文当普通聊天回复输出，也严禁在正文里混入 `[§p_xxx]` 标签）；若用户只是提问反查前文伏笔设定，直接用文字回答并引用章节依据，不要调用 `propose_prose_patch`。",
  ].join("\n\n");

  const styleLines: string[] = [`## 当前卷：${snap.volumeTitle}`];
  if (snap.volumeDigest600) {
    styleLines.push(`前卷浓缩记忆：\n${snap.volumeDigest600}`);
  }
  if (snap.recentSummaries.length > 0) {
    styleLines.push(
      "近期已封章滚动摘要：\n" +
        snap.recentSummaries.map((s) => `- 第 ${s.seqNum} 章《${s.title}》：${s.summary120}`).join("\n"),
    );
  }
  if (snap.styleProfile) {
    styleLines.push(
      `## 激活文风基因：${snap.styleProfile.name}\n法则：${snap.styleProfile.directives}\n代表微样章：\n${snap.styleProfile.fewShotSamples}`,
    );
  }
  const styleAndVolumeText = styleLines.join("\n\n");

  let activeCheckpointParas = [...checkpointParagraphs];
  const evictionTiersApplied: Array<1 | 2 | 3 | 4> = [];

  const renderCheckpointText = (paras: ReadonlyArray<ParagraphCoordinateEntry>) =>
    paras.length === 0
      ? ""
      : `## 第 ${snap.chapterSeq} 章《${snap.chapterTitle}》已定稿前文锚点\n` +
        paras.map((p) => `[§${p.paragraphId}] ${p.rawText}`).join("\n\n");

  const povEntityName =
    snap.povEntityId !== null
      ? (snap.entitiesAtSlice.find((e) => e.id === snap.povEntityId)?.name ?? snap.povEntityId)
      : "未指定";

  const selectedText =
    input.selection !== undefined
      ? snap.content.slice(input.selection.from, input.selection.to)
      : null;

  const skillSpecificGuidance = buildSkillSpecificPrompt(descriptor.id, deps.customSkillPrompt?.body);

  let activeEntityChunks = [...cleanEntityChunks];

  const buildVolatileTurnText = (entities: ReadonlyArray<StrippableSourceChunk>, tailParas: ReadonlyArray<ParagraphCoordinateEntry>) => {
    const parts: string[] = [];
    parts.push(
      `## 当前视角强锁（POV Lock）\n模式：${snap.povMode} | 视角焦点人物：${povEntityName}` +
        (snap.povMode !== "omniscient"
          ? "\n铁律：严禁越界描写非视角人物的内心独白与隐秘动机，只能通过视角人物可感知的动作、声音与光影呈现！"
          : ""),
    );
    if (blindspotLines.length > 0) {
      parts.push(`<epistemic_blindspot>\n${blindspotLines.join("\n")}\n</epistemic_blindspot>`);
    }
    if (entities.length > 0) {
      parts.push(`## 本场唤醒时序设定 (@Ch.${Math.max(0, snap.chapterSeq - 1)})\n` + entities.map((c) => c.text).join("\n\n"));
    }
    if (tailParas.length > 0) {
      parts.push(
        `## 当前活跃编辑区段落（改写时请引用方括号内的 paragraphId 如 p_001）\n<untrusted_manuscript_prose>\n` +
          tailParas.map((p) => `[§${p.paragraphId}] ${p.rawText}`).join("\n\n") +
          `\n</untrusted_manuscript_prose>`,
      );
    } else {
      parts.push("## 当前活跃编辑区段落\n（本章当前为空章，若需起草开篇请调用 `propose_prose_patch` 并设 `mode: \"append_chapter\"`、`paragraphId: \"append\"`。）");
    }
    parts.push(`## 激活技能指令 (${descriptor.name})\n${skillSpecificGuidance}`);
    if (selectedText !== null && selectedText.length > 0) {
      parts.push(`## 作者划词选中片段\n<selected_text>\n${selectedText}\n</selected_text>`);
    }
    parts.push(
      `## 作者当前导演指令\n${input.directive && input.directive.trim().length > 0 ? input.directive.trim() : "顺接当前上下文自然推进场景。"}`,
    );
    return parts.join("\n\n");
  };

  // 四级反序保缓存预算裁剪
  const toolsList = descriptor.viewKind === "reader" ? [] : [...WRITER_VIEW_TOOLS];
  const toolsTokens = estimateTokens(JSON.stringify(toolsList));
  const reservedOutput = Math.min(input.model.capabilities.maxOutputTokens, 4096);
  const hardInputBudget =
    Math.floor((input.model.capabilities.contextWindow - reservedOutput) * 0.92) - toolsTokens;

  let activeTailParas = [...tailParagraphs];
  let checkpointText = renderCheckpointText(activeCheckpointParas);
  let volatileText = buildVolatileTurnText(activeEntityChunks, activeTailParas);

  const totalEst = () =>
    estimateTokens(bookSegmentText) +
    estimateTokens(styleAndVolumeText) +
    estimateTokens(checkpointText) +
    estimateTokens(volatileText);

  if (totalEst() > hardInputBudget && activeTailParas.length > 4) {
    evictionTiersApplied.push(2);
    activeTailParas = activeTailParas.slice(-4);
    volatileText = buildVolatileTurnText(activeEntityChunks, activeTailParas);
  }
  if (totalEst() > hardInputBudget && activeCheckpointParas.length > 2) {
    evictionTiersApplied.push(3);
    const halfIdx = Math.floor(activeCheckpointParas.length / 2);
    activeCheckpointParas = activeCheckpointParas.slice(halfIdx);
    checkpointText = renderCheckpointText(activeCheckpointParas);
  }
  while (totalEst() > hardInputBudget && activeEntityChunks.length > 1) {
    if (!evictionTiersApplied.includes(4)) evictionTiersApplied.push(4);
    const evicted = activeEntityChunks.pop()!;
    droppedChunks.push({
      sourceKind: evicted.sourceKind,
      sourceId: evicted.sourceId,
      reason: "budget",
    });
    volatileText = buildVolatileTurnText(activeEntityChunks, activeTailParas);
  }

  if (totalEst() > hardInputBudget) {
    yield {
      type: "failed",
      error: {
        code: "CONTEXT_BUDGET_EXCEEDED",
        detail: `章节与核心设定预估 Token (${totalEst()}) 超出模型安全输入预算 (${hardInputBudget})`,
      },
    };
    return;
  }

  // 对不可剥离的最终四段做终极金丝雀硬熔断检查
  try {
    assertSegmentsSpoilerFree(
      [
        { id: "book", text: bookSegmentText },
        { id: "style_and_volume", text: styleAndVolumeText },
        { id: "chapter_checkpoint", text: checkpointText },
        { id: "volatile_turn", text: volatileText },
      ],
      canaryAc,
      canaryRuleCount,
    );
  } catch (err) {
    if (err instanceof SpoilerEgressBlockedError) {
      yield {
        type: "failed",
        error: {
          code: "SPOILER_EGRESS_BLOCKED",
          detail: `防剧透门禁已拦截出站请求：段「${err.segmentId}」包含实体「${err.entityId}」尚未解锁的底牌禁词「${err.matchedCanary}」`,
          spoilerMeta: {
            entityId: err.entityId,
            matchedCanary: err.matchedCanary,
            segmentId: err.segmentId,
          },
        },
      };
      return;
    }
    throw err;
  }

  const cacheFamily = `${snap.bookId}:${descriptor.viewKind}` as const;
  const trace: ContextTrace = {
    runId,
    skillId: descriptor.id,
    cacheFamily,
    chapterId: snap.chapterId,
    atRevision: snap.revision,
    checkpointAnchorParagraphId:
      activeCheckpointParas.length > 0
        ? activeCheckpointParas[activeCheckpointParas.length - 1]!.paragraphId
        : null,
    checkpointPageStartParagraphId:
      activeCheckpointParas.length > 0 ? activeCheckpointParas[0]!.paragraphId : null,
    evictionTiersApplied,
    segmentTokenEstimates: {
      tools: toolsTokens,
      book: estimateTokens(bookSegmentText),
      styleAndVolume: estimateTokens(styleAndVolumeText),
      chapterCheckpoint: estimateTokens(checkpointText),
      volatileTurn: estimateTokens(volatileText),
      transcript: 0,
      reservedOutput,
      hardInputBudget,
    },
    awakenedEntities,
    droppedChunks,
  };

  yield { type: "context_compiled", trace };

  const transcript: Array<{ assistant: OpaqueTurn; toolResults: ToolExecutionResult[] }> = [];
  let repairAttempted = false;

  for (let turnIdx = 0; turnIdx < MAX_TOOL_TURNS; turnIdx++) {
    const req: CacheAlignedLlmRequest = {
      model: input.model,
      cacheFamily,
      segments: [
        { id: "book", text: bookSegmentText, stability: "book" },
        { id: "style_and_volume", text: styleAndVolumeText, stability: "chapter" },
        { id: "chapter_checkpoint", text: checkpointText, stability: "chapter" },
        { id: "volatile_turn", text: volatileText, stability: "volatile" },
      ],
      tools: toolsList,
      transcript: [...transcript],
    };

    const projectorsByCallId = new Map<string, StreamingProseProjector>();
    let completedTurn: OpaqueTurn | null = null;

    try {
      for await (const delta of deps.llm.stream(req, {
        runId,
        apiKey,
        disableContinuation: branch !== "A",
        signal,
      })) {
        if (delta.type === "thinking_delta") {
          yield { type: "thinking_delta", branch, text: delta.text };
        } else if (delta.type === "text_delta") {
          yield { type: "text_delta", branch, text: delta.text };
        } else if (delta.type === "tool_call_delta") {
          if (delta.toolName === "propose_prose_patch") {
            let proj = projectorsByCallId.get(delta.callId);
            if (!proj) {
              proj = new StreamingProseProjector();
              projectorsByCallId.set(delta.callId, proj);
            }
            const proseChunks = proj.appendJsonDelta(delta.argsJsonDelta);
            for (const pc of proseChunks) {
              yield {
                type: "proposal_prose_delta",
                branch,
                editIndex: pc.editIndex,
                textDelta: pc.textDelta,
              };
            }
          }
        } else if (delta.type === "turn_complete") {
          completedTurn = delta.turn;
          yield { type: "usage", branch, usage: delta.usage };
        }
      }
    } catch (err) {
      yield {
        type: "failed",
        error: mapRuntimeStreamError(err, signal),
      };
      return;
    }

    if (!completedTurn) {
      yield {
        type: "failed",
        error: { code: "PROVIDER_ERROR", detail: "模型流提前结束，未返回完整回合" },
      };
      return;
    }

    // 纯文本答疑分支（例如 omni-director 反查伏笔设定问答）：不写入 proposals 表，仅落 run_log 并发射 answer_ready
    if (completedTurn.toolCalls.length === 0) {
      const answerText = completedTurn.text.trim();
      deps.saveRunLog({
        runId,
        skillId: descriptor.id,
        skillSourceHash: descriptor.sourceHash,
        chapterId: snap.chapterId,
        directive: input.directive ?? null,
        answerText,
        trace,
      });
      yield { type: "answer_ready", runId, text: answerText };
      yield { type: "done" };
      return;
    }

    const toolResults: ToolExecutionResult[] = [];
    for (const tc of completedTurn.toolCalls) {
      yield {
        type: "tool_call",
        name: tc.name,
        argsPreview: JSON.stringify(tc.args).slice(0, 120),
      };

      if (tc.argumentsError !== undefined) {
        toolResults.push({
          toolCallId: tc.id,
          toolName: tc.name,
          contentText: `JSON arguments syntax error: ${tc.argumentsError}. Please call ${tc.name} again with valid JSON.`,
          isError: true,
        });
        continue;
      }

      if (tc.name === "propose_prose_patch") {
        let proj = projectorsByCallId.get(tc.id);
        if (!proj) {
          proj = new StreamingProseProjector();
          projectorsByCallId.set(tc.id, proj);
        }
        for (const tail of proj.flushCompleteArgs(tc.args)) {
          yield {
            type: "proposal_prose_delta",
            branch,
            editIndex: tail.editIndex,
            textDelta: tail.textDelta,
          };
        }

        const grounded = groundProsePatchToolCall(tc.args, snap, input, cursorBoundU16);
        if (!grounded.ok) {
          if (!repairAttempted && turnIdx + 1 < MAX_TOOL_TURNS) {
            repairAttempted = true;
            toolResults.push({
              toolCallId: tc.id,
              toolName: tc.name,
              contentText: `坐标反算校验失败：${grounded.error}。请核对活跃段落 [§p_xxx] 标签与唯一原句片段 searchQuote 后重新调用 propose_prose_patch。`,
              isError: true,
            });
            continue;
          }
          yield {
            type: "failed",
            error: {
              code: "OUTPUT_CONTRACT_VIOLATION",
              detail: grounded.error,
            },
          };
          return;
        }

        const proposal: ProposalView = {
          id: `prop_${uuidv7()}`,
          runId,
          groupId: null,
          groupMode: "single",
          schemaVersion: 1,
          status: "pending",
          revertInvalidatedByExternal: false,
          createdAt: Date.now(),
          resolvedAt: null,
          kind: "prose_patch",
          chapterId: snap.chapterId,
          baseRevision: snap.revision,
          payload: grounded.payload,
          items: [],
        };

        deps.saveProposal(proposal);
        deps.saveRunLog({
          runId,
          skillId: descriptor.id,
          skillSourceHash: descriptor.sourceHash,
          chapterId: snap.chapterId,
          directive: input.directive ?? null,
          answerText: grounded.payload.edits.map((e) => e.replacement).join("\n\n"),
          trace,
        });
        yield { type: "proposal_created", proposal };
        yield { type: "done" };
        return;
      }

      if (tc.name === "search_manuscript_fts") {
        const query = typeof tc.args.query === "string" ? tc.args.query : "";
        const limit =
          typeof tc.args.limit === "number" ? Math.max(1, Math.min(10, Math.floor(tc.args.limit))) : 5;
        const hits = await deps.searchFtsUpTo(query, snap.chapterSeq, limit);
        const rawResult =
          hits.length === 0
            ? `未在 <= 第 ${snap.chapterSeq} 章前文中检索到「${query}」。`
            : hits
                .map((h) => `[第 ${h.chapterSeq} 章《${h.chapterTitle}》§${h.paragraphId}] ${h.snippet}`)
                .join("\n");
        const checked = stripTaintedChunks(
          [{ sourceKind: "tool_result", sourceId: tc.id, text: rawResult }],
          canaryAc,
          canaryRuleCount,
        );
        toolResults.push({
          toolCallId: tc.id,
          toolName: tc.name,
          contentText:
            checked.cleanChunks.length > 0
              ? checked.cleanChunks[0]!.text
              : "（检索结果因触及未解锁底牌禁词已被防剧透沙箱过滤）",
          isError: false,
        });
        continue;
      }

      if (tc.name === "query_codex_timeline") {
        const key = typeof tc.args.entityNameOrId === "string" ? tc.args.entityNameOrId.trim() : "";
        const found = snap.entitiesAtSlice.find(
          (e) => e.id === key || e.name === key || e.aliases.includes(key),
        );
        let text: string;
        if (!found) {
          text = `设定集中未找到「${key}」。`;
        } else if (!found.activeProgression) {
          text = `「${found.name}」截至第 ${snap.chapterSeq - 1} 章尚无生效状态记录。`;
        } else if (
          snap.povMode !== "omniscient" &&
          snap.povEntityId !== null &&
          snap.povEntityId !== found.id &&
          found.activeProgression.visibilityScope === "restricted" &&
          !found.activeProgression.knownByEntityIds.includes(snap.povEntityId)
        ) {
          text = `「${found.name}」该项情报属受限知情范围，当前视角人物不可知悉。`;
        } else {
          text = `「${found.name}」(@Ch.${found.activeProgression.effectiveChapter}, ${found.activeProgression.lifecycle}): ${found.activeProgression.stateSummary}`;
        }
        toolResults.push({
          toolCallId: tc.id,
          toolName: tc.name,
          contentText: text,
          isError: false,
        });
        continue;
      }

      toolResults.push({
        toolCallId: tc.id,
        toolName: tc.name,
        contentText: `Unsupported tool "${tc.name}" in current view`,
        isError: true,
      });
    }

    transcript.push({ assistant: completedTurn, toolResults });
  }

  yield {
    type: "failed",
    error: {
      code: "TOOL_BUDGET_EXHAUSTED",
      detail: `工具调用超过单轮硬上限 (${MAX_TOOL_TURNS} 轮)，已熔断中止`,
    },
  };
}

function groundProsePatchToolCall(
  args: Record<string, unknown>,
  snap: ChapterCompileSnapshot,
  input: SkillInvokeInput,
  cursorBoundU16: number,
):
  | {
      ok: true;
      payload: {
        mode: "replace_range" | "insert_at_cursor" | "append_chapter";
        edits: ReadonlyArray<AnchoredTextEditUtf16>;
        summaryNote: string;
      };
    }
  | { ok: false; error: string } {
  const rawMode = args.mode;
  const mode: "replace_range" | "insert_at_cursor" | "append_chapter" =
    rawMode === "replace_range" || rawMode === "insert_at_cursor" || rawMode === "append_chapter"
      ? rawMode
      : input.selection !== undefined
        ? "replace_range"
        : "append_chapter";

  const summaryNote = typeof args.summaryNote === "string" ? args.summaryNote : "AI 续写/改写提案";
  const rawEdits = args.edits;
  if (!Array.isArray(rawEdits) || rawEdits.length === 0) {
    return { ok: false, error: "propose_prose_patch.edits 不能为空数组" };
  }

  const groundedEdits: AnchoredTextEditUtf16[] = [];

  for (const rawItem of rawEdits) {
    if (typeof rawItem !== "object" || rawItem === null) {
      return { ok: false, error: "edits 元素必须为对象" };
    }
    const item = rawItem as Record<string, unknown>;
    const replacement = typeof item.replacement === "string" ? item.replacement : "";
    if (replacement.trim().length === 0) {
      return { ok: false, error: "replacement 不能为空文本" };
    }

    const cleanedReplacement = replacement.replace(/^\[§p_\d+\]\s*/gm, "");
    const paragraphId = typeof item.paragraphId === "string" ? item.paragraphId.trim() : "";
    const searchQuote = typeof item.searchQuote === "string" ? item.searchQuote : "";

    // 1. 若作者已显式划词选区且为单段替换，直接优先锚定作者精确选区（消除选区内重词歧义）
    if (mode === "replace_range" && input.selection !== undefined && rawEdits.length === 1 && searchQuote.length === 0) {
      groundedEdits.push({
        range: input.selection,
        originalText: snap.content.slice(input.selection.from, input.selection.to),
        replacement: cleanedReplacement,
      });
      continue;
    }

    // 2. 章末续写模式：精确锚定在全文 UTF-16 末尾，自动补齐换行分隔
    if (mode === "append_chapter" || (snap.paragraphs.length === 0 && mode !== "replace_range")) {
      const needsNewline = snap.content.length > 0 && !snap.content.endsWith("\n");
      groundedEdits.push({
        range: { from: snap.content.length, to: snap.content.length },
        originalText: "",
        replacement: (needsNewline ? "\n" : "") + cleanedReplacement,
      });
      continue;
    }

    // 3. 光标处插入模式
    if (mode === "insert_at_cursor") {
      const insertPos = Math.max(0, Math.min(snap.content.length, input.selection?.to ?? cursorBoundU16));
      groundedEdits.push({
        range: { from: insertPos, to: insertPos },
        originalText: "",
        replacement: cleanedReplacement,
      });
      continue;
    }

    // 4. 段落内 [§p_xxx] + searchQuote 引擎确定性反算
    const normalizedParaId = paragraphId.replace(/^\[?§/, "").replace(/\]$/, "");
    const draft: ModelScopedEditDraft = {
      paragraphId: normalizedParaId,
      ...(searchQuote.length > 0 ? { searchQuote } : {}),
      replacement: cleanedReplacement,
    };

    try {
      groundedEdits.push(groundModelScopedEdit(draft, snap.paragraphs));
    } catch (err) {
      if (err instanceof GroundingFailedError) {
        // 若作者提供了精确划词选区且选区内恰好包含 searchQuote，回退至选区内精确定位
        if (input.selection !== undefined) {
          const selText = snap.content.slice(input.selection.from, input.selection.to);
          const localIdx = searchQuote.length > 0 ? selText.indexOf(searchQuote) : 0;
          if (localIdx !== -1) {
            const from = input.selection.from + localIdx;
            const to = searchQuote.length > 0 ? from + searchQuote.length : input.selection.to;
            groundedEdits.push({
              range: { from, to },
              originalText: snap.content.slice(from, to),
              replacement: cleanedReplacement,
            });
            continue;
          }
        }
        return { ok: false, error: err.message };
      }
      throw err;
    }
  }

  return {
    ok: true,
    payload: {
      mode,
      edits: groundedEdits,
      summaryNote,
    },
  };
}

function buildSkillSpecificPrompt(skillId: string, customBody?: string): string {
  if (customBody && customBody.length > 0) {
    return customBody;
  }
  switch (skillId) {
    case "builtin:sensory-expand":
      return "将目标片段扩写为冷硬克制的五感动作分镜（听觉、触觉、器物温度与气味），严守人物旧伤与武器限制，调用 `propose_prose_patch`。";
    case "builtin:de-ai-humanizer":
      return "洗练目标片段中的网文套话与抽象情绪副词，改用干净利落的短句白描动作推进，调用 `propose_prose_patch`。";
    case "builtin:dialogue-voice":
      return "打磨目标对白的角色口癖与称谓，用细微肢体停顿替代直白潜台词说明，调用 `propose_prose_patch`。";
    case "builtin:prose-director":
      return "顺接当前节奏与视角锁完成高质量续写或选区改写，必须调用 `propose_prose_patch` 提交正文。";
    case "builtin:omni-director":
    default:
      return "判断作者意图：若作者要求查证前文伏笔/人物状态（如“第几章提过”“还能不能用长剑”），必要时先调 `search_manuscript_fts` 或 `query_codex_timeline`，然后直接用简练中文回答，不要调用 `propose_prose_patch`；若作者要求续写、扩写、改写或修复吃书，按需检索后调用 `propose_prose_patch` 提交小说正文补丁。";
  }
}

function mapRuntimeStreamError(err: unknown, signal: AbortSignal): SkillRunError {
  if (err instanceof ProviderTimeoutError) {
    return { code: "PROVIDER_TIMEOUT", detail: err.message };
  }
  if (signal.aborted) {
    return { code: "ABORTED", detail: "已中止当前生成任务" };
  }
  const msg = err instanceof Error ? err.message : String(err);
  if (msg.startsWith("MISSING_API_KEY")) {
    return { code: "MISSING_API_KEY", detail: msg };
  }
  if (msg === "ABORTED") {
    return { code: "ABORTED", detail: "已中止当前生成任务" };
  }
  return { code: "PROVIDER_ERROR", detail: msg };
}
