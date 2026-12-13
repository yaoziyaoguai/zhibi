import YAML from "yaml";
import { isPlainObject, parseBookFact, parseStrictYamlMap, type DecodedUtf8File } from "./parse.js";
import type { BookFact } from "./types.js";

type FactPatch =
  | { readonly ok: true; readonly rawText: string }
  | { readonly ok: false; readonly reason: "entity-conflict" | "unsupported-yaml" };

const unsupported: FactPatch = { ok: false, reason: "unsupported-yaml" };

// 在流式集合的最后一个值后插入，保留已有尾逗号及其后的注释。
export function appendYamlItem(
  file: DecodedUtf8File, collection: YAML.YAMLMap | YAML.YAMLSeq, flow: string, block: string,
): { from: number; to: number; insert: string } | null {
  const text = file.text;
  const eol = file.lineEnding === "CRLF" ? "\r\n" : "\n";
  if (!collection.range || !collection.srcToken || collection.anchor !== undefined) return null;
  const [start, end] = collection.range;
  if (collection.flow) {
    const last = collection.items.at(-1);
    const value = YAML.isPair(last) ? last.value : last;
    let offset = start + 1;
    if (last !== undefined) {
      if (!YAML.isNode(value) || !value.range) return null;
      offset = value.range[1];
    }
    return { from: offset, to: offset, insert: last === undefined ? flow : `, ${flow}` };
  } else {
    if (collection.srcToken.type !== "block-map" && collection.srcToken.type !== "block-seq") return null;
    const indent = " ".repeat(collection.srcToken.indent);
    const lines = block.trimEnd().split("\n").map((line) => indent + line).join(eol);
    const newline = text[end - 1] === "\n";
    return { from: end, to: end, insert: newline ? lines + eol : eol + lines };
  }
}

/**
 * 只改本条事实的已知字段；不序列化整份文档。已有注释、未知字段、相邻事实
 * 和 CRLF 均沿用原文。引用、锚点或复杂替换无法保证无损时交还作者核对。
 */
export function patchEntityFact(file: DecodedUtf8File, entityId: string, fact: BookFact): FactPatch {
  const text = file.text;
  const eol = file.lineEnding === "CRLF" ? "\r\n" : "\n";
  const doc = YAML.parseDocument(text, { uniqueKeys: true, keepSourceTokens: true });
  const root = doc.contents;
  if (doc.errors.length !== 0 || !YAML.isMap(root)) return unsupported;
  if (doc.get("id") !== entityId) return unsupported;
  const edits: { from: number; to: number; insert: string }[] = [];

  function append(collection: YAML.YAMLMap | YAML.YAMLSeq, flow: string, block: string): boolean {
    const edit = appendYamlItem(file, collection, flow, block);
    if (!edit) return false;
    edits.push(edit);
    return true;
  }

  // 删掉或整体替换嵌套结构前，不能丢失作者增加的子字段、注释或锚点。
  function disposable(node: YAML.Node, keys: readonly string[]): boolean {
    if (YAML.isAlias(node) || node.anchor !== undefined) return false;
    if (YAML.isScalar(node)) return true;
    if (!node.range || text.slice(node.range[0], node.range[1]).includes("#")) return false;
    if (YAML.isSeq(node)) return node.items.every((item) => YAML.isMap(item) && disposable(item, ["who", "at"]));
    return node.items.every(({ key, value }) => YAML.isScalar(key) && typeof key.value === "string" && keys.includes(key.value) &&
      YAML.isNode(value) && disposable(value, ["chapter", "edge", "after", "prefix", "suffix"]));
  }

  function replace(node: YAML.Node, value: unknown): boolean {
    if (!node.range || YAML.isAlias(node) || node.anchor !== undefined) return false;
    if (YAML.isScalar(node) && node.value === value) return true;
    if (YAML.isMap(node) && isPlainObject(value)) {
      const optional = "learned" in value ? ["commonFrom"]
        : "chapter" in value ? ["edge", "after", "prefix", "suffix", "quote"] : [];
      return updateMap(node, value, optional);
    }
    if (YAML.isSeq(node) && Array.isArray(value) && node.items.length === value.length) {
      return node.items.every((item, i) => YAML.isNode(item) && replace(item, value[i]));
    }
    if (!disposable(node, ["chapter", "edge", "after", "quote", "prefix", "suffix"])) return false;
    const [from, to] = node.range;
    let insert = JSON.stringify(value);
    if (from === to) {
      if (text[from - 1] === ":") insert = " " + insert;
      if (text[to] === "#") insert += " ";
    }
    if (node.srcToken?.type === "block-scalar") {
      const marker = node.srcToken.props[0];
      if (marker?.type !== "block-scalar-header") return false;
      const lf = text.indexOf("\n", from);
      insert += text.slice(from + marker.source.length, lf === -1 ? to : lf + 1);
    } else if (text[to - 1] === "\n") {
      insert += eol;
    }
    edits.push({ from, to, insert });
    return true;
  }

  function updateMap(map: YAML.YAMLMap, next: Record<string, unknown>, optional: readonly string[]): boolean {
    if (map.anchor !== undefined) return false;
    const missing = new Map(Object.entries(next));
    let kept = 0;
    for (const { key, value, srcToken } of map.items) {
      if (!YAML.isScalar(key) || typeof key.value !== "string" || !key.range || !YAML.isNode(value) || !value.range) {
        return false;
      }
      const name = key.value;
      const remove = optional.includes(name) && !missing.has(name);
      if (map.flow && (remove || kept === 0)) {
        const comma = srcToken?.start.find((item) => item.type === "comma");
        if (comma !== undefined) edits.push({ from: comma.offset, to: comma.offset + 1, insert: "" });
      }
      if (remove) {
        if (!disposable(value, ["chapter", "edge", "after", "prefix", "suffix"])) return false;
        const to = value.range[1];
        if (text.slice(key.range[1], value.range[0]).includes("#")) return false;
        edits.push({ from: key.range[0], to, insert: text[to - 1] === "\n" ? eol : "" });
        continue;
      }
      kept++;
      if (!missing.has(name)) continue;
      if (!replace(value, missing.get(name))) return false;
      missing.delete(name);
    }
    if (missing.size === 0) return true;
    const entries = [...missing].map(([key, value]) => `${key}: ${JSON.stringify(value)}`);
    return append(map, entries.join(", "), entries.join("\n"));
  }

  const seq = root.get("facts", true);
  if (seq === undefined) {
    if (!append(root, `facts: [${JSON.stringify(fact)}]`, YAML.stringify({ facts: [fact] }, { lineWidth: 0 }))) return unsupported;
  } else if (YAML.isScalar(seq) && seq.value === null) {
    if (!replace(seq, [fact])) return unsupported;
  } else if (YAML.isSeq(seq) && seq.anchor === undefined) {
    let current: YAML.YAMLMap | undefined;
    for (const item of seq.items) {
      if (!YAML.isMap(item) || item.get("id") !== fact.id) continue;
      if (current !== undefined) return { ok: false, reason: "entity-conflict" };
      current = item;
    }
    if (current === undefined) {
      if (!append(seq, JSON.stringify(fact), YAML.stringify([fact], { lineWidth: 0 }))) return unsupported;
    } else if (!updateMap(current, { ...fact }, ["slot", "validTo"])) {
      return unsupported;
    }
  } else {
    return unsupported;
  }

  let rawText = text;
  for (const { from, to, insert } of edits.sort((a, b) => b.from - a.from)) {
    rawText = rawText.slice(0, from) + insert + rawText.slice(to);
  }
  const check = parseStrictYamlMap(rawText);
  if (!check.ok || check.value.id !== entityId || !Array.isArray(check.value.facts)) return unsupported;
  const updated = check.value.facts.filter((item) => isPlainObject(item) && item.id === fact.id);
  if (updated.length !== 1) return unsupported;
  const parsed = parseBookFact(updated[0], "fact");
  if (!parsed.ok || JSON.stringify(parsed.value) !== JSON.stringify(fact)) return unsupported;
  return { ok: true, rawText };
}
