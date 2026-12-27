import crypto from "node:crypto";
import YAML from "yaml";
import { splitFrontmatter } from "./chapter-format.js";
import type {
  BookFact,
  BookForeshadow,
  BookLorebookTrigger,
  BookNarrativeDiagnostic,
  BookPoint,
  BookPovChange,
  BookPovMode,
  BookPovSpec,
  BookQuoteRef,
  LineEndingKind,
} from "./types.js";

export interface DecodedUtf8File {
  readonly ok: true;
  readonly fileHashHex: string;
  readonly hasBom: boolean;
  readonly lineEnding: LineEndingKind;
  /** 剥离 UTF-8 BOM 后的完整原始文本（保留原始换行与全部注释） */
  readonly text: string;
}

export interface InvalidUtf8File {
  readonly ok: false;
  readonly fileHashHex: string;
  readonly hasBom: boolean;
  readonly lineEnding: LineEndingKind;
  readonly fallbackText: string;
  readonly message: string;
}

export type Utf8DecodeOutcome = DecodedUtf8File | InvalidUtf8File;

export function isPlainObject(val: unknown): val is Record<string, unknown> {
  return val !== null && typeof val === "object" && !Array.isArray(val);
}

export function sha256Hex(bytes: Uint8Array): string {
  return crypto.createHash("sha256").update(bytes).digest("hex");
}

export function decodeUtf8Bytes(rawBytes: Uint8Array): Utf8DecodeOutcome {
  const fileHashHex = sha256Hex(rawBytes);
  const hasBom =
    rawBytes.length >= 3 &&
    rawBytes[0] === 0xef &&
    rawBytes[1] === 0xbb &&
    rawBytes[2] === 0xbf;
  const payload = hasBom ? rawBytes.subarray(3) : rawBytes;

  try {
    const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
    const text = decoder.decode(payload);
    const lineEnding: LineEndingKind = text.includes("\r\n") ? "CRLF" : "LF";
    return {
      ok: true,
      fileHashHex,
      hasBom,
      lineEnding,
      text,
    };
  } catch {
    const fallback = new TextDecoder("utf-8", { fatal: false, ignoreBOM: true }).decode(payload);
    const lineEnding: LineEndingKind = fallback.includes("\r\n") ? "CRLF" : "LF";
    return {
      ok: false,
      fileHashHex,
      hasBom,
      lineEnding,
      fallbackText: fallback,
      message: "文件包含非法 UTF-8 字节序列",
    };
  }
}

export type YamlMapParseResult =
  | { readonly ok: true; readonly value: Record<string, unknown> }
  | {
      readonly ok: false;
      readonly message: string;
      readonly line?: number;
      readonly column?: number;
    };

interface YamlErrorWithLinePos extends Error {
  linePos?: Array<{ line: number; col: number }>;
}

/**
 * 解析 YAML 键值映射：允许注释，拒绝重复键（uniqueKeys: true），失败时返回精确行/列位置。
 */
export function parseStrictYamlMap(yamlText: string, lineOffset = 0): YamlMapParseResult {
  let parsed: unknown;
  try {
    parsed = YAML.parse(yamlText, {
      uniqueKeys: true,
      prettyErrors: true,
    });
  } catch (err) {
    const yamlErr = err as YamlErrorWithLinePos;
    const pos = yamlErr.linePos?.[0];
    // prettyErrors 的首行即错误摘要，其后是源码位置片段
    const lineBreak = yamlErr.message.indexOf("\n");
    const headline = (
      lineBreak === -1 ? yamlErr.message : yamlErr.message.slice(0, lineBreak)
    ).trim();
    return {
      ok: false,
      message: headline,
      ...(pos ? { line: pos.line + lineOffset, column: pos.col } : {}),
    };
  }

  if (!isPlainObject(parsed)) {
    return {
      ok: false,
      message: "YAML 顶层结构必须是键值映射对象",
      line: 1 + lineOffset,
      column: 1,
    };
  }

  return { ok: true, value: parsed };
}

function isNonblankText(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0 && !/[\0\ud800-\udfff]/u.test(value);
}

const MAX_NARRATIVE_ID_LENGTH = 160_000;

function isNarrativeId(value: unknown): value is string {
  return isNonblankText(value) && value.length <= MAX_NARRATIVE_ID_LENGTH &&
    value === value.trim() && !/[\u0000-\u001f\u007f]/.test(value);
}

function isPovMode(value: unknown): value is BookPovMode {
  return value === "first_person" || value === "third_limited" || value === "omniscient";
}

export function parseBookPovSpec(raw: unknown): BookPovSpec | null {
  if (!isPlainObject(raw) || !isPovMode(raw.mode)) return null;
  if (raw.entity === undefined) return { mode: raw.mode };
  return isNarrativeId(raw.entity) ? { mode: raw.mode, entity: raw.entity } : null;
}

export function parseBookPoint(raw: unknown): BookPoint | null {
  if (!isPlainObject(raw) || !isNarrativeId(raw.chapter) || raw.quote !== undefined) return null;
  const { edge, after, prefix, suffix } = raw;
  if (edge !== undefined) {
    return (edge === "start" || edge === "end") && after === undefined && prefix === undefined && suffix === undefined
      ? { chapter: raw.chapter, edge }
      : null;
  }
  if (!isNonblankText(after) || (prefix !== undefined && typeof prefix !== "string") ||
      (suffix !== undefined && typeof suffix !== "string")) return null;
  return {
    chapter: raw.chapter, after,
    ...(prefix !== undefined ? { prefix } : {}),
    ...(suffix !== undefined ? { suffix } : {}),
  };
}

export function parseBookQuoteRef(raw: unknown): BookQuoteRef | null {
  if (!isPlainObject(raw) || !isNarrativeId(raw.chapter) || raw.edge !== undefined || raw.after !== undefined) return null;
  const { quote, prefix, suffix } = raw;
  if (!isNonblankText(quote) || (prefix !== undefined && typeof prefix !== "string") ||
      (suffix !== undefined && typeof suffix !== "string")) return null;
  return {
    chapter: raw.chapter, quote,
    ...(prefix !== undefined ? { prefix } : {}),
    ...(suffix !== undefined ? { suffix } : {}),
  };
}

/** 正文须已统一 LF。原句和邻文逐 UTF-16 码元匹配，不猜测重句。 */
export function resolveBookQuote(
  body: string,
  ref: Pick<BookQuoteRef, "quote" | "prefix" | "suffix">,
): { readonly fromU16: number; readonly toU16: number } | null {
  const hit = locateBookQuote(body, ref);
  return typeof hit === "string" ? null : hit;
}

export function locateBookQuote(
  body: string,
  ref: Pick<BookQuoteRef, "quote" | "prefix" | "suffix">,
): { readonly fromU16: number; readonly toU16: number } | "invalid" | "missing" | "ambiguous" {
  if (!ref.quote.length || [ref.quote, ref.prefix, ref.suffix].some(s => s && /[\0\ud800-\udfff]/u.test(s))) {
    return "invalid";
  }
  let match: { fromU16: number; toU16: number } | null = null;
  let occurrences = 0;
  for (let from = body.indexOf(ref.quote); from !== -1; from = body.indexOf(ref.quote, from + 1)) {
    occurrences++;
    const to = from + ref.quote.length;
    if (ref.prefix !== undefined &&
        (from < ref.prefix.length || !body.startsWith(ref.prefix, from - ref.prefix.length))) continue;
    if (ref.suffix !== undefined && !body.startsWith(ref.suffix, to)) continue;
    if (match !== null) return "ambiguous";
    match = { fromU16: from, toU16: to };
  }
  // 邻文失效且原句有多处时，不能把歧义当成原句已删。
  return match ?? (occurrences > 1 ? "ambiguous" : "missing");
}

type NarrativeFieldResult<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly field: string; readonly message: string };

function invalidField(field: string, message: string): NarrativeFieldResult<never> {
  return { ok: false, field, message };
}

const LOREBOOK_TRIGGER_KEYS = new Set([
  "keywords",
  "secondaryKeys",
  "group",
  "sticky",
  "constant",
  "priority",
]);

function isNonblankStringArray(value: unknown): value is readonly string[] {
  return Array.isArray(value) && value.every(isNonblankText);
}

export function parseBookLorebookTrigger(
  raw: unknown,
  options?: { readonly strictKeys?: boolean },
): NarrativeFieldResult<BookLorebookTrigger> {
  if (!isPlainObject(raw)) {
    return invalidField("lorebook", "lorebook 须为对象。");
  }
  if (options?.strictKeys && Object.keys(raw).some((key) => !LOREBOOK_TRIGGER_KEYS.has(key))) {
    return invalidField("lorebook", "lorebook 包含未支持的字段。");
  }
  const value: {
    keywords?: readonly string[];
    secondaryKeys?: readonly string[];
    group?: string;
    sticky?: number;
    constant?: boolean;
    priority?: number;
  } = {};
  if (raw.keywords !== undefined) {
    if (!isNonblankStringArray(raw.keywords)) {
      return invalidField("lorebook.keywords", "lorebook.keywords 须为非空字符串数组。");
    }
    value.keywords = [...raw.keywords];
  }
  if (raw.secondaryKeys !== undefined) {
    if (!isNonblankStringArray(raw.secondaryKeys)) {
      return invalidField("lorebook.secondaryKeys", "lorebook.secondaryKeys 须为非空字符串数组。");
    }
    value.secondaryKeys = [...raw.secondaryKeys];
  }
  if (raw.group !== undefined) {
    if (!isNonblankText(raw.group)) {
      return invalidField("lorebook.group", "lorebook.group 须为非空字符串。");
    }
    value.group = raw.group;
  }
  if (raw.sticky !== undefined) {
    if (typeof raw.sticky !== "number" || !Number.isInteger(raw.sticky) || raw.sticky < 0) {
      return invalidField("lorebook.sticky", "lorebook.sticky 须为非负整数。");
    }
    value.sticky = raw.sticky;
  }
  if (raw.constant !== undefined) {
    if (typeof raw.constant !== "boolean") {
      return invalidField("lorebook.constant", "lorebook.constant 须为布尔值。");
    }
    value.constant = raw.constant;
  }
  if (raw.priority !== undefined) {
    if (typeof raw.priority !== "number" || !Number.isFinite(raw.priority)) {
      return invalidField("lorebook.priority", "lorebook.priority 须为有限数值。");
    }
    value.priority = raw.priority;
  }
  return { ok: true, value };
}

export function parseBookFact(raw: unknown, field: string): NarrativeFieldResult<BookFact> {
  if (!isPlainObject(raw)) return invalidField(field, "事实须为对象。");
  const { id, slot, text, knowledge } = raw;
  if (!isNarrativeId(id)) return invalidField(`${field}.id`, "事实须有明确的 ID。");
  if (slot !== undefined && !isNarrativeId(slot)) return invalidField(`${field}.slot`, "状态槽须为非空标识。");
  if (!isNonblankText(text)) return invalidField(`${field}.text`, "事实须有非空正文。");
  const validFrom = parseBookPoint(raw.validFrom);
  if (validFrom === null) return invalidField(`${field}.validFrom`, "须指定有效的生效时点。");
  const validTo = raw.validTo === undefined ? undefined : parseBookPoint(raw.validTo);
  if (validTo === null) return invalidField(`${field}.validTo`, "失效时点格式无效。");
  const readerFrom = parseBookPoint(raw.readerFrom);
  if (readerFrom === null && raw.readerFrom !== null) {
    return invalidField(`${field}.readerFrom`, "须指定读者揭示位置；作者私有请明确填写 null。");
  }
  if (!isPlainObject(knowledge) || !Array.isArray(knowledge.learned)) {
    return invalidField(`${field}.knowledge.learned`, "须提供明确的知情记录数组。");
  }
  const learned: BookFact["knowledge"]["learned"][number][] = [];
  for (const [index, entry] of knowledge.learned.entries()) {
    const learnedField = `${field}.knowledge.learned[${index}]`;
    if (!isPlainObject(entry) || !isNarrativeId(entry.who)) {
      return invalidField(`${learnedField}.who`, "知情记录须指定人物 ID。");
    }
    const at = parseBookPoint(entry.at);
    if (at === null) return invalidField(`${learnedField}.at`, "知情记录须有有效的时点。");
    learned.push({ who: entry.who, at });
  }
  const commonFrom = knowledge.commonFrom === undefined ? undefined : parseBookPoint(knowledge.commonFrom);
  if (commonFrom === null) return invalidField(`${field}.knowledge.commonFrom`, "常识生效时点格式无效。");
  const source = raw.source === "author" ? "author" : parseBookQuoteRef(raw.source);
  if (source === null) return invalidField(`${field}.source`, "须提供正式原句引用或明确写为 author。");
  return { ok: true, value: {
    id, text, validFrom, readerFrom, source, knowledge: { learned, ...(commonFrom !== undefined ? { commonFrom } : {}) },
    ...(slot !== undefined ? { slot } : {}),
    ...(validTo !== undefined ? { validTo } : {}),
  } };
}

/** 只为诊断收集可独立核对的线索，不能替代完整的事实权限条件。 */
export function invalidFactEvidence(raw: Record<string, unknown>): NonNullable<BookNarrativeDiagnostic["evidence"]> {
  const source = raw.source === "author" ? "author" : parseBookQuoteRef(raw.source);
  const readerFrom = parseBookPoint(raw.readerFrom);
  return {
    ...(source !== null ? { source } : {}),
    ...(isNonblankText(raw.text) ? { text: raw.text } : {}),
    ...(readerFrom !== null || raw.readerFrom === null ? { readerFrom } : {}),
    ...(isNarrativeId(raw.slot) ? { slot: raw.slot } : {}),
  };
}

export function duplicateNarrativeIds(items: readonly Record<string, unknown>[]): ReadonlySet<string> {
  const seen = new Set<string>();
  const duplicates = new Set<string>();
  for (const { id } of items) {
    if (!isNarrativeId(id)) continue;
    if (seen.has(id)) duplicates.add(id);
    seen.add(id);
  }
  return duplicates;
}

export function parseBookForeshadow(raw: Record<string, unknown>, field: string): NarrativeFieldResult<BookForeshadow> {
  if (!isNarrativeId(raw.id)) return invalidField(`${field}.id`, "伏笔须有明确的 ID。");
  if (!isNonblankText(raw.note)) return invalidField(`${field}.note`, "伏笔须有非空章记。");
  const plantedAt = parseBookPoint(raw.plantedAt);
  if (plantedAt === null) return invalidField(`${field}.plantedAt`, "须指定有效的埋伏位置。");
  const dueAt = raw.dueAt === undefined ? undefined : parseBookPoint(raw.dueAt);
  if (dueAt === null) return invalidField(`${field}.dueAt`, "预计回收位置格式无效。");
  const resolvedAt = raw.resolvedAt === undefined ? undefined : parseBookPoint(raw.resolvedAt);
  if (resolvedAt === null) return invalidField(`${field}.resolvedAt`, "回收位置格式无效。");
  return { ok: true, value: {
    id: raw.id, note: raw.note, plantedAt,
    ...(dueAt !== undefined ? { dueAt } : {}),
    ...(resolvedAt !== undefined ? { resolvedAt } : {}),
  } };
}

function parseBookPovChange(raw: unknown, chapterId: string, field: string): NarrativeFieldResult<BookPovChange> {
  if (!isPlainObject(raw)) return invalidField(field, "视角切换须为对象。");
  const at = parseBookPoint(raw.at);
  if (at === null || at.chapter !== chapterId) return invalidField(`${field}.at`, "须指定本章内的切换位置。");
  const pov = parseBookPovSpec(raw.pov);
  if (pov === null) return invalidField(`${field}.pov`, "切换后的视角格式无效。");
  const worldAsOf = raw.worldAsOf === undefined ? undefined : parseBookPoint(raw.worldAsOf);
  if (worldAsOf === null) return invalidField(`${field}.worldAsOf`, "场景时点格式无效。");
  return { ok: true, value: { at, pov, ...(worldAsOf !== undefined ? { worldAsOf } : {}) } };
}

export type ParsedChapterOutcome =
  | {
      readonly valid: true;
      readonly id: string;
      readonly order: number;
      readonly title: string;
      readonly pov: BookPovSpec | null;
      readonly worldAsOf: BookPoint | null;
      readonly povChanges: readonly BookPovChange[];
      readonly diagnostics: readonly Pick<BookNarrativeDiagnostic, "code" | "field" | "message">[];
      readonly styleId: string | null;
      readonly note: string | null;
      readonly frontmatter: Record<string, unknown>;
      readonly body: string;
      readonly rawText: string;
      readonly fileHashHex: string;
      readonly hasBom: boolean;
      readonly lineEnding: LineEndingKind;
    }
  | {
      readonly valid: false;
      /** 即使缺少 order 等字段，只要章头 YAML 无歧义解析出非空字符串 id，仍提取供全书查重 */
      readonly extractedId: string | null;
      readonly extractedTitle: string | null;
      readonly body: string | null;
      readonly rawText: string;
      readonly fileHashHex: string;
      readonly hasBom: boolean;
      readonly lineEnding: LineEndingKind;
      readonly message: string;
      readonly line?: number;
      readonly column?: number;
    };

export function parseChapterMarkdown(rawBytes: Uint8Array): ParsedChapterOutcome {
  const decoded = decodeUtf8Bytes(rawBytes);
  if (!decoded.ok) {
    return {
      valid: false,
      extractedId: null,
      extractedTitle: null,
      body: null,
      rawText: decoded.fallbackText,
      fileHashHex: decoded.fileHashHex,
      hasBom: decoded.hasBom,
      lineEnding: decoded.lineEnding,
      message: decoded.message,
    };
  }

  const split = splitFrontmatter(decoded.text);
  if (!split.ok) {
    return {
      valid: false,
      extractedId: null,
      extractedTitle: null,
      body: null,
      rawText: decoded.text,
      fileHashHex: decoded.fileHashHex,
      hasBom: decoded.hasBom,
      lineEnding: decoded.lineEnding,
      message: split.message,
      line: split.line,
      column: split.column,
    };
  }

  // 正文仅去除章头并将 CRLF/CR 统一为 LF；严禁做 NFC、trim() 或自动增删末尾换行
  const normalizedBody = split.rawBody.replace(/\r\n?/g, "\n");
  const yamlParsed = parseStrictYamlMap(split.yamlSlice, 1);
  if (!yamlParsed.ok) {
    return {
      valid: false,
      extractedId: null,
      extractedTitle: null,
      body: normalizedBody,
      rawText: decoded.text,
      fileHashHex: decoded.fileHashHex,
      hasBom: decoded.hasBom,
      lineEnding: decoded.lineEnding,
      message: `章头 YAML 损坏：${yamlParsed.message}`,
      ...(yamlParsed.line !== undefined ? { line: yamlParsed.line } : {}),
      ...(yamlParsed.column !== undefined ? { column: yamlParsed.column } : {}),
    };
  }

  const fm = yamlParsed.value;
  const extractedId =
    typeof fm.id === "string" && fm.id.trim().length > 0 && fm.id === fm.id.trim()
      ? fm.id
      : null;
  const extractedTitle =
    typeof fm.title === "string" && fm.title.trim().length > 0 ? fm.title : null;

  if (extractedId === null) {
    return {
      valid: false,
      extractedId: null,
      extractedTitle,
      body: normalizedBody,
      rawText: decoded.text,
      fileHashHex: decoded.fileHashHex,
      hasBom: decoded.hasBom,
      lineEnding: decoded.lineEnding,
      message: "章头缺少有效的非空字符串 id",
    };
  }

  const orderVal = fm.order;
  if (typeof orderVal !== "number" || !Number.isInteger(orderVal) || orderVal <= 0) {
    return {
      valid: false,
      extractedId,
      extractedTitle,
      body: normalizedBody,
      rawText: decoded.text,
      fileHashHex: decoded.fileHashHex,
      hasBom: decoded.hasBom,
      lineEnding: decoded.lineEnding,
      message: `章头 order 必须为正整数（章 ID: ${extractedId}）`,
    };
  }

  if (extractedTitle === null) {
    return {
      valid: false,
      extractedId,
      extractedTitle: null,
      body: normalizedBody,
      rawText: decoded.text,
      fileHashHex: decoded.fileHashHex,
      hasBom: decoded.hasBom,
      lineEnding: decoded.lineEnding,
      message: `章头缺少有效的非空字符串 title（章 ID: ${extractedId}）`,
    };
  }

  let pov: BookPovSpec | null = null;
  if (fm.pov !== undefined && fm.pov !== null) {
    if (!isPlainObject(fm.pov) || !isPovMode(fm.pov.mode)) {
      return {
        valid: false,
        extractedId,
        extractedTitle,
        body: normalizedBody,
        rawText: decoded.text,
        fileHashHex: decoded.fileHashHex,
        hasBom: decoded.hasBom,
        lineEnding: decoded.lineEnding,
        message: `章头 pov.mode 无效（须为 first_person / third_limited / omniscient）`,
      };
    }
    if (fm.pov.entity !== undefined && fm.pov.entity !== null) {
      if (typeof fm.pov.entity !== "string" || fm.pov.entity.trim().length === 0) {
        return {
          valid: false,
          extractedId,
          extractedTitle,
          body: normalizedBody,
          rawText: decoded.text,
          fileHashHex: decoded.fileHashHex,
          hasBom: decoded.hasBom,
          lineEnding: decoded.lineEnding,
          message: "章头 pov.entity 须为非空字符串",
        };
      }
      pov = { mode: fm.pov.mode, entity: fm.pov.entity };
    } else {
      pov = { mode: fm.pov.mode };
    }
  }

  let styleId: string | null = null;
  if (fm.styleId !== undefined && fm.styleId !== null) {
    if (typeof fm.styleId !== "string" || fm.styleId.trim().length === 0) {
      return {
        valid: false,
        extractedId,
        extractedTitle,
        body: normalizedBody,
        rawText: decoded.text,
        fileHashHex: decoded.fileHashHex,
        hasBom: decoded.hasBom,
        lineEnding: decoded.lineEnding,
        message: "章头 styleId 须为非空字符串",
      };
    }
    styleId = fm.styleId;
  }

  let note: string | null = null;
  if (fm.note !== undefined && fm.note !== null) {
    if (typeof fm.note !== "string") {
      return {
        valid: false,
        extractedId,
        extractedTitle,
        body: normalizedBody,
        rawText: decoded.text,
        fileHashHex: decoded.fileHashHex,
        hasBom: decoded.hasBom,
        lineEnding: decoded.lineEnding,
        message: "章头 note 须为字符串",
      };
    }
    note = fm.note;
  }

  if (fm.povChanges !== undefined && !Array.isArray(fm.povChanges)) {
    return {
      valid: false,
      extractedId,
      extractedTitle,
      body: normalizedBody,
      rawText: decoded.text,
      fileHashHex: decoded.fileHashHex,
      hasBom: decoded.hasBom,
      lineEnding: decoded.lineEnding,
      message: "章头 povChanges 须为数组",
    };
  }

  const diagnostics: Pick<BookNarrativeDiagnostic, "code" | "field" | "message">[] = [];
  const worldAsOf = fm.worldAsOf === undefined ? null : parseBookPoint(fm.worldAsOf);
  if (fm.worldAsOf !== undefined && worldAsOf === null) {
    diagnostics.push({ code: "INVALID_WORLD_AS_OF", field: "worldAsOf", message: "章头场景时点格式无效。" });
  }
  const povChanges: BookPovChange[] = [];
  if (fm.povChanges !== undefined) {
    for (const [i, item] of fm.povChanges.entries()) {
      const change = parseBookPovChange(item, extractedId, `povChanges[${i}]`);
      if (change.ok) povChanges.push(change.value);
      else diagnostics.push({ code: "INVALID_POV_CHANGE", field: change.field, message: change.message });
    }
  }

  return {
    valid: true,
    id: extractedId,
    order: orderVal,
    title: extractedTitle,
    pov,
    worldAsOf,
    povChanges,
    diagnostics,
    styleId,
    note,
    frontmatter: fm,
    body: normalizedBody,
    rawText: decoded.text,
    fileHashHex: decoded.fileHashHex,
    hasBom: decoded.hasBom,
    lineEnding: decoded.lineEnding,
  };
}
