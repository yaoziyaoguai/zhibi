import YAML from "yaml";
import type { BookSaveTargetSnapshot } from "./types.js";

export function splitFrontmatter(text: string):
  | { readonly ok: true; readonly yamlStart: number; readonly yamlSlice: string;
      readonly bodyStart: number; readonly rawBody: string }
  | { readonly ok: false; readonly message: string; readonly line: number; readonly column: number } {
  const openMatch = /^---[ \t]*\r?\n/.exec(text);
  if (!openMatch) {
    return {
      ok: false,
      message: "章头缺失：文件须以 YAML 分隔行 --- 开始",
      line: 1,
      column: 1,
    };
  }

  const yamlStart = openMatch[0].length;
  let cursor = yamlStart;
  while (cursor <= text.length) {
    const lfIdx = text.indexOf("\n", cursor);
    const lineEnd = lfIdx === -1 ? text.length : lfIdx;
    const rawLine = text.slice(cursor, lineEnd).replace(/\r$/, "");
    if (/^---[ \t]*$/.test(rawLine)) {
      const bodyStart = lfIdx === -1 ? text.length : lfIdx + 1;
      return { ok: true, yamlStart, yamlSlice: text.slice(yamlStart, cursor),
        bodyStart, rawBody: text.slice(bodyStart) };
    }
    if (lfIdx === -1) break;
    cursor = lfIdx + 1;
  }
  return {
    ok: false,
    message: "章头未闭合：缺少结束分隔行 ---",
    line: 1,
    column: 1,
  };
}

export interface ChapterFileFormat {
  readonly rawBody: string;
  readonly lineEnding: "\n" | "\r\n";
  snapshot(title: string, rawBody: string): BookSaveTargetSnapshot;
}

/** 仅替换 YAML title 的源码跨度；不重新序列化章头。 */
export function chapterFileFormat(source: BookSaveTargetSnapshot, sourceTitle: string): ChapterFileFormat {
  const split = splitFrontmatter(source.rawText);
  if (!split.ok) throw new Error(split.message);
  const header = source.rawText.slice(0, split.bodyStart);
  const lineEnding = source.rawText.includes("\r\n") ? "\r\n" : "\n";
  let titleSpan: { from: number; to: number; suffix: string; plainBlock: boolean } | undefined;
  return {
    rawBody: split.rawBody,
    lineEnding,
    snapshot(title, rawBody) {
      let nextHeader = header;
      if (title !== sourceTitle) {
        if (titleSpan === undefined) {
          const doc = YAML.parseDocument(split.yamlSlice, { keepSourceTokens: true });
          if (doc.errors.length !== 0 || !YAML.isMap(doc.contents)) {
            throw new Error("无法定位章题：章头不是有效的 YAML 映射");
          }
          const pair = doc.contents.items.find((item) => YAML.isScalar(item.key) && item.key.value === "title");
          const node = pair?.value;
          if (!YAML.isNode(node) || node.range === undefined) {
            throw new Error("无法定位章头中的 title 值");
          }
          const [start, end] = node.range;
          let suffix = "";
          if (node.srcToken?.type === "block-scalar") {
            const marker = node.srcToken.props.find((token) => token.type === "block-scalar-header");
            if (marker === undefined || !("source" in marker)) throw new Error("无法定位多行章题的值");
            const last = split.yamlSlice.indexOf("\n", marker.offset);
            suffix = split.yamlSlice.slice(marker.offset + marker.source.length, last + 1);
          }
          titleSpan = { from: split.yamlStart + start, to: split.yamlStart + end, suffix,
            plainBlock: node.srcToken?.type === "scalar" && !doc.contents.flow };
        }
        const scalar = titleSpan.plainBlock ? YAML.stringify(title).trimEnd() : JSON.stringify(title);
        const inline = scalar.includes("\n") ? JSON.stringify(title) : scalar;
        nextHeader = header.slice(0, titleSpan.from) + inline + titleSpan.suffix + header.slice(titleSpan.to);
      }
      if (rawBody.length !== 0 && !nextHeader.endsWith("\n")) nextHeader += lineEnding;
      return { rawText: nextHeader + rawBody, hasBom: source.hasBom };
    },
  };
}

/** 只替换顶层数字标量，锚定的 order 可能同时修改别处的别名。 */
export function patchChapterOrder(rawText: string, order: number): string {
  const split = splitFrontmatter(rawText);
  if (!split.ok) throw new Error(split.message);
  const doc = YAML.parseDocument(split.yamlSlice, { uniqueKeys: true });
  const node = doc.get("order", true);
  if (doc.errors.length || !YAML.isScalar(node) || !node.range || node.anchor || node.tag ||
      typeof node.value !== "number" || !Number.isSafeInteger(order) || order < 1) {
    throw new Error("无法无损替换章头 order，请核对数字、标签和锚点。");
  }
  const [start, end] = node.range;
  return rawText.slice(0, split.yamlStart + start) + order + rawText.slice(split.yamlStart + end);
}
