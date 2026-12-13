import { StreamingJsonParser } from "@earendil-works/pi-ai/utils/streaming-json";

export interface ProjectedProseChunk {
  editIndex: number;
  textDelta: string;
}

/**
 * 基于 `@earendil-works/pi-ai/utils/streaming-json` 的 O(N) 增量散文流投射器。
 * 实时从 `propose_prose_patch` 的 JSON 工具参数流中提取 `edits[i].replacement` 的纯文本差量，
 * 并在 `turn_complete` 兜底补齐不发 `toolcall_delta` 的厂商一次性完整参数。
 */
export class StreamingProseProjector {
  private readonly parser = new StreamingJsonParser();
  private readonly emittedLengths = new Map<number, number>();

  appendJsonDelta(argsJsonDelta: string): ProjectedProseChunk[] {
    if (argsJsonDelta.length === 0) return [];
    const changes = this.parser.append(argsJsonDelta);
    const out: ProjectedProseChunk[] = [];

    for (const ch of changes) {
      // 匹配路径 ["edits", <number>, "replacement"]
      if (
        ch.path.length === 3 &&
        ch.path[0] === "edits" &&
        typeof ch.path[1] === "number" &&
        ch.path[2] === "replacement"
      ) {
        const editIdx = ch.path[1];
        if (ch.kind === "set" && typeof ch.value === "string") {
          if (ch.value.length > 0) {
            this.emittedLengths.set(editIdx, (this.emittedLengths.get(editIdx) ?? 0) + ch.value.length);
            out.push({ editIndex: editIdx, textDelta: ch.value });
          } else if (!this.emittedLengths.has(editIdx)) {
            this.emittedLengths.set(editIdx, 0);
          }
        } else if (ch.kind === "append") {
          if (ch.text.length > 0) {
            this.emittedLengths.set(editIdx, (this.emittedLengths.get(editIdx) ?? 0) + ch.text.length);
            out.push({ editIndex: editIdx, textDelta: ch.text });
          }
        }
      }
    }
    return out;
  }

  /** 在工具调用收束时对比完整解析结果，补齐未在 delta 阶段发出的残余字符（如转义尾字符或整包返回厂商） */
  flushCompleteArgs(finalArgs: Record<string, unknown>): ProjectedProseChunk[] {
    const edits = finalArgs.edits;
    if (!Array.isArray(edits)) return [];
    const out: ProjectedProseChunk[] = [];
    for (let i = 0; i < edits.length; i++) {
      const item = edits[i] as Record<string, unknown> | null | undefined;
      if (!item || typeof item.replacement !== "string") continue;
      const already = this.emittedLengths.get(i) ?? 0;
      if (item.replacement.length > already) {
        const tail = item.replacement.slice(already);
        this.emittedLengths.set(i, item.replacement.length);
        out.push({ editIndex: i, textDelta: tail });
      }
    }
    return out;
  }
}
