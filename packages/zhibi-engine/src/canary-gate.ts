import { AhoCorasick } from "./aho-corasick.js";

export interface LockedProgressionSource {
  entityId: string;
  unlockChapter: number;
  hiddenTruth: string | null;
  spoilerCanaryTerms: ReadonlyArray<string>;
}

export interface CanaryRuleMeta {
  entityId: string;
  matchedCanary: string;
  unlockChapter: number;
}

export interface StrippableSourceChunk {
  sourceKind: "cascade_entity" | "search_hit" | "style_sample" | "tool_result";
  sourceId: string;
  text: string;
}

export class SpoilerEgressBlockedError extends Error {
  readonly entityId: string;
  readonly matchedCanary: string;
  readonly segmentId: string;

  constructor(meta: { entityId: string; matchedCanary: string; segmentId: string }) {
    super(
      `Spoiler egress blocked in segment "${meta.segmentId}": entity "${meta.entityId}" matched locked canary "${meta.matchedCanary}"`,
    );
    this.name = "SpoilerEgressBlockedError";
    this.entityId = meta.entityId;
    this.matchedCanary = meta.matchedCanary;
    this.segmentId = meta.segmentId;
  }
}

const CLAUSE_SPLIT_RE = /[，,。.！!？?；;：:、\n\r（）()【】\[\]“”"'—…]+/u;
const HAN_RE = /\p{Script=Han}/gu;

/**
 * 构建非 omniscient 视野出站防剧透双层 Aho-Corasick 熔断树：
 * 1. 作者显式登记的 spoilerCanaryTerms（trim 后长度 >= 2 码点）；
 * 2. hiddenTruth 按标点切分后汉字数 >= 8 的长连续分句（防止短公共词误杀全书请求）。
 */
export function buildSpoilerCanaryAutomaton(
  lockedProgressions: ReadonlyArray<LockedProgressionSource>,
): { automaton: AhoCorasick<CanaryRuleMeta>; ruleCount: number } {
  const ac = new AhoCorasick<CanaryRuleMeta>();
  const seen = new Set<string>();
  let ruleCount = 0;

  for (const item of lockedProgressions) {
    for (const rawTerm of item.spoilerCanaryTerms) {
      const term = rawTerm.trim();
      if (Array.from(term).length < 2) continue;
      const dedupKey = `${item.entityId}\0${term}`;
      if (seen.has(dedupKey)) continue;
      seen.add(dedupKey);
      ac.addPattern(term, {
        entityId: item.entityId,
        matchedCanary: term,
        unlockChapter: item.unlockChapter,
      });
      ruleCount++;
    }

    if (item.hiddenTruth !== null) {
      const clauses = item.hiddenTruth.split(CLAUSE_SPLIT_RE);
      for (const rawClause of clauses) {
        const cleaned = rawClause.replace(/\s+/g, "");
        const hanMatches = cleaned.match(HAN_RE);
        if (hanMatches && hanMatches.length >= 8) {
          const dedupKey = `${item.entityId}\0${cleaned}`;
          if (seen.has(dedupKey)) continue;
          seen.add(dedupKey);
          ac.addPattern(cleaned, {
            entityId: item.entityId,
            matchedCanary: cleaned,
            unlockChapter: item.unlockChapter,
          });
          ruleCount++;
        }
      }
    }
  }

  ac.build();
  return { automaton: ac, ruleCount };
}

/**
 * 外科手术式剥离污染上下文块：
 * 命中禁词的级联设定块 / 检索片段 / 样章 / 工具结果自动静默剥离并记入 droppedChunks，不中断作者创作流。
 */
export function stripTaintedChunks(
  chunks: ReadonlyArray<StrippableSourceChunk>,
  automaton: AhoCorasick<CanaryRuleMeta>,
  ruleCount: number,
): {
  cleanChunks: StrippableSourceChunk[];
  dropped: Array<{
    sourceKind: StrippableSourceChunk["sourceKind"];
    sourceId: string;
    reason: "spoiler_canary_stripped";
  }>;
} {
  if (ruleCount === 0) {
    return { cleanChunks: [...chunks], dropped: [] };
  }
  const cleanChunks: StrippableSourceChunk[] = [];
  const dropped: Array<{
    sourceKind: StrippableSourceChunk["sourceKind"];
    sourceId: string;
    reason: "spoiler_canary_stripped";
  }> = [];

  for (const chunk of chunks) {
    const hits = automaton.findAll(chunk.text);
    if (hits.length > 0) {
      dropped.push({
        sourceKind: chunk.sourceKind,
        sourceId: chunk.sourceId,
        reason: "spoiler_canary_stripped",
      });
    } else {
      cleanChunks.push(chunk);
    }
  }
  return { cleanChunks, dropped };
}

/**
 * 对不可剥离的最终出站段（book / chapter_checkpoint / 用户显式指令与选区）执行硬熔断扫描。
 */
export function assertSegmentsSpoilerFree(
  segments: ReadonlyArray<{ id: string; text: string }>,
  automaton: AhoCorasick<CanaryRuleMeta>,
  ruleCount: number,
): void {
  if (ruleCount === 0) return;
  for (const seg of segments) {
    if (seg.text.length === 0) continue;
    const hits = automaton.findAll(seg.text);
    if (hits.length > 0) {
      const first = hits[0]!;
      throw new SpoilerEgressBlockedError({
        entityId: first.meta.entityId,
        matchedCanary: first.meta.matchedCanary,
        segmentId: seg.id,
      });
    }
  }
}
