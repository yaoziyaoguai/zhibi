/**
 * 外部旧稿（.txt / .md）纯前端解码与智能切章解析器。
 * 绝不修改原文件；导出结果交由现有 openBook(new) + createChapter + save 流水线写入新目录。
 */

export interface ImportedManuscriptFile {
  readonly name: string;
  readonly bytes: Uint8Array;
}

export interface ImportedChapterDraft {
  readonly id: string;
  readonly title: string;
  readonly body: string;
  readonly charCount: number;
}

export interface ImportedBookDraft {
  readonly suggestedBookTitle: string;
  readonly totalChars: number;
  readonly encoding: "utf-8" | "gb18030" | "mixed";
  readonly chapters: readonly ImportedChapterDraft[];
}

const CHAPTER_HEADING_CN =
  /^[ \t]*(?:正文[ \t]+)?第[零一二三四五六七八九十百千万两0-9]{1,7}[章节回部篇](?:[\s：:、·—\-]+.{0,36})?[ \t]*$/u;
const CHAPTER_HEADING_MD = /^#{1,2}[ \t]+(.{1,48})[ \t]*$/u;
const CHAPTER_HEADING_EN = /^[ \t]*Chapter[ \t]+\d{1,5}(?:[\s：:—\-]+.{0,36})?[ \t]*$/iu;

const FRONTMATTER_BLOCK = /^---\n([\s\S]*?)\n---(?:\n|$)/;
const FRONTMATTER_TITLE = /^title\s*:\s*(.+)$/mu;

const naturalCollator = new Intl.Collator("zh-Hans-CN", { numeric: true, sensitivity: "base" });

function countVisibleChars(text: string): number {
  let count = 0;
  for (const ch of text) {
    if (!/\s/u.test(ch)) count += 1;
  }
  return count;
}

function stripFileExtension(name: string): string {
  const base = name.split(/[/\\]/).at(-1) ?? name;
  return base.replace(/\.(?:txt|md|markdown)$/iu, "").trim() || "未命名作品";
}

function stripQuotedYamlValue(raw: string): string {
  const trimmed = raw.trim();
  if (
    trimmed.length >= 2 &&
    ((trimmed.startsWith('"') && trimmed.endsWith('"')) ||
      (trimmed.startsWith("'") && trimmed.endsWith("'")))
  ) {
    return trimmed.slice(1, -1).trim();
  }
  return trimmed;
}

function isLikelyYamlFrontmatter(header: string): boolean {
  const lines = header.split("\n");
  let seenTopKey = false;
  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (trimmed.length === 0 || trimmed.startsWith("#")) continue;
    if (/^[A-Za-z_][\w-]*[ \t]*:(?:[ \t].*|$)/u.test(rawLine)) {
      seenTopKey = true;
      continue;
    }
    if (seenTopKey && /^[ \t]+\S/u.test(rawLine)) {
      continue;
    }
    return false;
  }
  return seenTopKey;
}

function stripMarkdownFrontmatter(text: string): { readonly title: string | null; readonly body: string } {
  const match = FRONTMATTER_BLOCK.exec(text);
  if (!match) return { title: null, body: text };
  const header = match[1] ?? "";
  if (!isLikelyYamlFrontmatter(header)) return { title: null, body: text };
  const titleMatch = FRONTMATTER_TITLE.exec(header);
  const title = titleMatch ? stripQuotedYamlValue(titleMatch[1]!) : null;
  return { title: title && title.length > 0 ? title : null, body: text.slice(match[0].length) };
}

function isSplitHeadingLine(line: string): string | null {
  const trimmed = line.trim();
  if (trimmed.length === 0 || trimmed.length > 52) return null;
  // 排除对话引号内提及“第一章”的句子或完整陈述句
  if (/[“”「」『』]/u.test(trimmed) || /[。！？!?]$/u.test(trimmed)) return null;
  const mdMatch = CHAPTER_HEADING_MD.exec(trimmed);
  if (mdMatch) return mdMatch[1]!.trim();
  if (CHAPTER_HEADING_CN.test(trimmed) || CHAPTER_HEADING_EN.test(trimmed)) {
    return trimmed;
  }
  return null;
}

/** 先按 UTF-8（strict）解码，失败则回退 GB18030 以兼容国内老旧 TXT 小说。 */
export function decodeManuscriptBytes(bytes: Uint8Array): {
  readonly text: string;
  readonly encoding: "utf-8" | "gb18030";
} {
  let slice = bytes;
  if (bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) {
    slice = bytes.subarray(3);
  }
  try {
    const text = new TextDecoder("utf-8", { fatal: true }).decode(slice);
    return { text: text.replace(/\r\n?/g, "\n"), encoding: "utf-8" };
  } catch (error) {
    if (!(error instanceof TypeError)) throw error;
    try {
      const text = new TextDecoder("gb18030", { fatal: true }).decode(bytes);
      if (text.includes("\uFFFD")) {
        throw new Error("解码结果包含替换字符，文件编码可能已损坏。");
      }
      return { text: text.replace(/\r\n?/g, "\n").replace(/^\uFEFF/, ""), encoding: "gb18030" };
    } catch {
      throw new Error("文件编码不完整或已损坏，无法按 UTF-8 或 GBK/GB18030 无损解码。");
    }
  }
}

function splitSingleDocument(
  rawText: string,
  fallbackTitle: string,
  idPrefix: string,
): ImportedChapterDraft[] {
  const lines = rawText.split("\n");
  const sections: { title: string; lines: string[] }[] = [];
  let current: { title: string; lines: string[] } | null = null;
  const preamble: string[] = [];

  for (const line of lines) {
    const heading = isSplitHeadingLine(line);
    if (heading !== null) {
      if (current !== null) sections.push(current);
      current = { title: heading, lines: [] };
      continue;
    }
    if (current === null) preamble.push(line);
    else current.lines.push(line);
  }
  if (current !== null) sections.push(current);

  if (sections.length === 0) {
    const body = rawText.trim();
    return body.length === 0
      ? []
      : [{ id: `${idPrefix}_1`, title: fallbackTitle, body: `${body}\n`, charCount: countVisibleChars(body) }];
  }

  const out: ImportedChapterDraft[] = [];
  const introText = preamble.join("\n").trim();
  if (countVisibleChars(introText) > 0) {
    out.push({
      id: `${idPrefix}_0`,
      title: "序章",
      body: `${introText}\n`,
      charCount: countVisibleChars(introText),
    });
  }

  sections.forEach((sec, index) => {
    const body = sec.lines.join("\n").trim();
    out.push({
      id: `${idPrefix}_${index + 1}`,
      title: sec.title,
      body: body.length > 0 ? `${body}\n` : "",
      charCount: countVisibleChars(body),
    });
  });
  return out;
}

export function parseImportedManuscriptFiles(
  files: ReadonlyArray<ImportedManuscriptFile>,
): ImportedBookDraft {
  if (files.length === 0) {
    return { suggestedBookTitle: "未命名作品", totalChars: 0, encoding: "utf-8", chapters: [] };
  }
  const sorted = [...files].sort((a, b) => naturalCollator.compare(a.name, b.name));
  const encodings = new Set<"utf-8" | "gb18030">();
  const chapters: ImportedChapterDraft[] = [];

  if (sorted.length === 1) {
    const file = sorted[0]!;
    let decoded: ReturnType<typeof decodeManuscriptBytes>;
    try {
      decoded = decodeManuscriptBytes(file.bytes);
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      throw new Error(`「${file.name}」${detail}`);
    }
    encodings.add(decoded.encoding);
    const isMd = /\.(?:md|markdown)$/iu.test(file.name);
    const fm = isMd ? stripMarkdownFrontmatter(decoded.text) : { title: null, body: decoded.text };
    const bookTitle = fm.title ?? stripFileExtension(file.name);
    chapters.push(...splitSingleDocument(fm.body, bookTitle, "imp_1"));
    const totalChars = chapters.reduce((sum, ch) => sum + ch.charCount, 0);
    return { suggestedBookTitle: bookTitle, totalChars, encoding: decoded.encoding, chapters };
  }

  sorted.forEach((file, index) => {
    let decoded: ReturnType<typeof decodeManuscriptBytes>;
    try {
      decoded = decodeManuscriptBytes(file.bytes);
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      throw new Error(`「${file.name}」${detail}`);
    }
    encodings.add(decoded.encoding);
    const isMd = /\.(?:md|markdown)$/iu.test(file.name);
    const fm = isMd ? stripMarkdownFrontmatter(decoded.text) : { title: null, body: decoded.text };
    const fallbackTitle = fm.title ?? stripFileExtension(file.name);
    const visible = countVisibleChars(fm.body);
    // 单个大文件（>1.5万字）且内部包含多个明确章头时自动按章拆分
    if (visible > 15_000) {
      const split = splitSingleDocument(fm.body, fallbackTitle, `imp_${index + 1}`);
      if (split.length > 1) {
        chapters.push(...split);
        return;
      }
    }
    const cleanBody = fm.body.trim();
    chapters.push({
      id: `imp_${index + 1}`,
      title: fallbackTitle,
      body: cleanBody.length > 0 ? `${cleanBody}\n` : "",
      charCount: countVisibleChars(cleanBody),
    });
  });

  const totalChars = chapters.reduce((sum, ch) => sum + ch.charCount, 0);
  const encoding = encodings.size > 1 ? "mixed" : (encodings.values().next().value ?? "utf-8");
  return {
    suggestedBookTitle: "导入书稿",
    totalChars,
    encoding,
    chapters,
  };
}

export function mergeImportedChapterWithPrevious(
  chapters: readonly ImportedChapterDraft[],
  index: number,
): readonly ImportedChapterDraft[] {
  if (index <= 0 || index >= chapters.length) return chapters;
  const prev = chapters[index - 1]!;
  const cur = chapters[index]!;
  const combinedBody = [prev.body.trimEnd(), cur.title, cur.body.trimEnd()]
    .filter((part) => part.length > 0)
    .join("\n\n");
  const merged: ImportedChapterDraft = {
    id: prev.id,
    title: prev.title,
    body: combinedBody.length > 0 ? `${combinedBody}\n` : "",
    charCount: countVisibleChars(combinedBody),
  };
  return [...chapters.slice(0, index - 1), merged, ...chapters.slice(index + 1)];
}
