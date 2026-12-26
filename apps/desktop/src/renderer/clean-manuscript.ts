/**
 * 一键平台发布净稿：剥离作者独占一行的 %% 私密批注、检查成对中文标点，
 * 并按起点/番茄/晋江等连载后台习惯输出纯文本段落（不修改底层 Markdown 原件）。
 */

const PRIVATE_NOTE_LINE = /^[^\S\r\n\u2028\u2029]*%%[^\r\n\u2028\u2029]*(?:\r\n|[\r\n\u2028\u2029]|$)/gmu;

const PAIRED_MARKS: ReadonlyArray<readonly [string, string, string]> = [
  ["“", "”", "双引号（“”）"],
  ["‘", "’", "单引号（‘’）"],
  ["《", "》", "书名号（《》）"],
  ["「", "」", "直角引号（「」）"],
  ["『", "』", "双直角引号（『』）"],
];

export interface CleanManuscriptOptions {
  readonly title: string;
  readonly body: string;
  readonly includeTitle?: boolean;
  readonly indentParagraphs?: boolean;
  readonly blankLineBetweenParagraphs?: boolean;
}

export interface CleanManuscriptResult {
  readonly text: string;
  readonly charCount: number;
  readonly paragraphCount: number;
  readonly warnings: readonly string[];
}

/** 仅删除独占一行的 %% 私密批注，正文内的百分号（如 50%）原样保留。 */
export function stripAuthorPrivateNotes(body: string): string {
  return body.replace(/\r\n|[\r\n\u2028\u2029]/gu, "\n").replace(PRIVATE_NOTE_LINE, "");
}

export function detectPunctuationWarnings(text: string): readonly string[] {
  const warnings: string[] = [];
  for (const [open, close, label] of PAIRED_MARKS) {
    let balance = 0;
    let unmatchedClose = false;
    for (const ch of text) {
      if (ch === open) balance += 1;
      else if (ch === close) {
        balance -= 1;
        if (balance < 0) {
          unmatchedClose = true;
          balance = 0;
        }
      }
    }
    if (unmatchedClose || balance !== 0) {
      warnings.push(`检测到未闭合的${label}`);
    }
  }
  return warnings;
}

function countVisibleChars(text: string): number {
  let count = 0;
  for (const ch of text) {
    if (!/\s/u.test(ch)) count += 1;
  }
  return count;
}

export function formatPlatformCleanManuscript(
  options: CleanManuscriptOptions,
): CleanManuscriptResult {
  const stripped = stripAuthorPrivateNotes(options.body);
  const indent = options.indentParagraphs !== false ? "\u3000\u3000" : "";
  const separator = options.blankLineBetweenParagraphs === false ? "\n" : "\n\n";

  const paragraphs = stripped
    .split("\n")
    .map((line) => line.replace(/^[\s\u3000]+/u, "").trimEnd())
    .filter((line) => line.length > 0)
    .map((line) => `${indent}${line}`);

  const trimmedTitle = options.title.trim();
  const bodyText = paragraphs.join(separator);
  const parts: string[] = [];
  if (options.includeTitle && trimmedTitle.length > 0) {
    parts.push(trimmedTitle);
  }
  if (bodyText.length > 0) {
    parts.push(bodyText);
  }
  const text = parts.join("\n\n");
  return {
    text,
    charCount: countVisibleChars(bodyText),
    paragraphCount: paragraphs.length,
    warnings: detectPunctuationWarnings(stripped),
  };
}
