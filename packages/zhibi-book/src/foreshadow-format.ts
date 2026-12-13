import YAML from "yaml";
import { appendYamlItem } from "./fact-format.js";
import { isPlainObject, parseStrictYamlMap, type DecodedUtf8File } from "./parse.js";
import type { BookForeshadow } from "./types.js";

type Edit = { from: number; to: number; insert: string };

function removeResolution(text: string, item: YAML.YAMLMap): Edit | null {
  const index = item.items.findIndex(({ key }) => YAML.isScalar(key) && key.value === "resolvedAt");
  const pair = item.items[index];
  if (!pair || !YAML.isScalar(pair.key) || !pair.key.range || !YAML.isMap(pair.value) ||
      !pair.value.range || pair.value.anchor || pair.key.anchor || pair.key.tag || pair.value.tag) return null;
  const point = pair.value;
  // 不能随回收点一起丢掉手写的子字段、内嵌注释、标签或锚点。
  let cursor = pair.key.range[1];
  for (const { key, value } of point.items) {
    if (!YAML.isScalar(key) || typeof key.value !== "string" || !["chapter", "edge", "after", "prefix", "suffix"].includes(key.value) ||
        !YAML.isScalar(value) || !value.range || key.anchor || value.anchor || key.tag || value.tag ||
        key.comment || key.commentBefore || value.comment || value.commentBefore) return null;
    // 只跳过标量本身。引文中的 # 是正文，流式末尾的注释则可能只挂在 map 上。
    if (text.slice(cursor, value.range[0]).includes("#")) return null;
    cursor = value.range[1];
  }
  let from = pair.key.range[0];
  let to = pair.value.range[1];
  if (point.commentBefore || text.slice(cursor, to).includes("#")) return null;
  if (item.flow) {
    const comma = (index === 0 ? item.items[1] : pair)?.srcToken?.start.find(t => t.type === "comma");
    if (!comma) return null;
    if (index === 0) {
      if (!/^\s*$/.test(text.slice(to, comma.offset))) return null;
      to = comma.offset + 1;
    } else {
      if (!/^\s*$/.test(text.slice(comma.offset + 1, from))) return null;
      from = comma.offset;
    }
  } else {
    const start = text.lastIndexOf("\n", from - 1) + 1;
    // 独占一行的字段连同该行删除。行末有注释时保留原行与注释。
    if (/^[ \t]*$/.test(text.slice(start, from))) {
      const newline = /^[ \t]*\r?\n/.exec(text.slice(to));
      if (text[to - 1] === "\n" || newline) {
        from = start;
        if (text[to - 1] !== "\n") to += newline![0].length;
      } else if (to === text.length && start > 0) {
        from = start - (text[start - 2] === "\r" ? 2 : 1);
      }
    }
  }
  return { from, to, insert: "" };
}

/** 仅追加一项或改动 resolvedAt。再次解析核对整份映射，避免别名间接改到其他字段。 */
export function patchForeshadow(
  file: DecodedUtf8File, action: "plant" | "resolve" | "reopen", next: BookForeshadow,
): string {
  const { text } = file;
  const original = parseStrictYamlMap(text);
  const doc = YAML.parseDocument(text, { uniqueKeys: true, keepSourceTokens: true });
  const seq = doc.get("foreshadows", true);
  const fail = () => new Error("无法无损修改 outline.yaml 的伏笔，请核对注释、扩展字段或锚点。");
  if (!original.ok || !Array.isArray(original.value.foreshadows) || doc.errors.length ||
      !YAML.isSeq(seq) || seq.anchor || seq.tag) throw fail();
  const expected = [...original.value.foreshadows];
  const index = expected.findIndex(item => isPlainObject(item) && item.id === next.id);
  let edit: Edit | null;
  if (action === "plant") {
    if (index !== -1) throw fail();
    const entry = JSON.stringify(next);
    edit = appendYamlItem(file, seq, entry, `- ${entry}`);
    expected.push(next);
  } else {
    const entry = seq.items[index];
    if (!YAML.isMap(entry) || entry.anchor || entry.tag || !isPlainObject(expected[index])) throw fail();
    const edited = { ...expected[index] };
    if (action === "resolve") {
      const field = `resolvedAt: ${JSON.stringify(next.resolvedAt)}`;
      edit = appendYamlItem(file, entry, field, field);
      edited.resolvedAt = next.resolvedAt;
    } else {
      edit = removeResolution(text, entry);
      delete edited.resolvedAt;
    }
    expected[index] = edited;
  }
  if (!edit) throw fail();
  const patched = text.slice(0, edit.from) + edit.insert + text.slice(edit.to);
  const checked = parseStrictYamlMap(patched);
  if (!checked.ok || JSON.stringify(checked.value) !== JSON.stringify({ ...original.value, foreshadows: expected })) {
    throw fail();
  }
  return patched;
}
