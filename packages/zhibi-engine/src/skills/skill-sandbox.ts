import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { parseCanonicalYaml } from "../canonical-yaml.js";
import type { SkillDescriptor, SkillMountScope, SkillOutputKind, SkillViewKind } from "../types.js";
import { sha256Hex } from "../utf16.js";

const MAX_SKILL_FILE_BYTES = 128 * 1024;
const MAX_SKILL_TOTAL_FILES = 32;

export class SkillSandboxViolationError extends Error {
  constructor(detail: string) {
    super(`SkillSandboxViolation: ${detail}`);
    this.name = "SkillSandboxViolationError";
  }
}

export interface ParsedDeclarativeSkill {
  descriptor: SkillDescriptor;
  promptBody: string;
  installedDir: string;
}

export function resolveInsideDirectory(rootDir: string, relPath: string): string {
  const resolvedRoot = fs.realpathSync(rootDir);
  const candidate = path.resolve(resolvedRoot, relPath);
  const preCheckRel = path.relative(resolvedRoot, candidate);
  if (preCheckRel.length === 0 || preCheckRel.startsWith("..") || path.isAbsolute(preCheckRel)) {
    throw new SkillSandboxViolationError(`Path "${relPath}" escapes skill root`);
  }
  const lstat = fs.lstatSync(candidate);
  if (lstat.isSymbolicLink()) {
    throw new SkillSandboxViolationError(`Symlink "${relPath}" is forbidden inside skill sandbox`);
  }
  if (!lstat.isFile()) {
    throw new SkillSandboxViolationError(`Resource "${relPath}" is not a regular file`);
  }
  if (lstat.nlink > 1) {
    throw new SkillSandboxViolationError(`Hardlink (nlink=${lstat.nlink}) "${relPath}" is forbidden`);
  }
  if (lstat.size > MAX_SKILL_FILE_BYTES) {
    throw new SkillSandboxViolationError(
      `Resource "${relPath}" (${lstat.size} bytes) exceeds 128 KB limit`,
    );
  }
  const realTarget = fs.realpathSync(candidate);
  const realRel = path.relative(resolvedRoot, realTarget);
  if (realRel.length === 0 || realRel.startsWith("..") || path.isAbsolute(realRel)) {
    throw new SkillSandboxViolationError(`Resolved path "${relPath}" escapes skill root`);
  }
  return realTarget;
}

/**
 * 批准安装外部或书内第三方 Skill：
 * 扫描并拒绝任何符号链接、nlink > 1 硬链接、超 128KB 文件与非 UTF-8 二进制，
 * 将纯普通文件复制到内容寻址目录 `<storeRoot>/<sha256>/`，根除 TOCTOU 与目录逃逸。
 */
export function installExternalSkillToContentAddressableStore(
  sourceSkillDirOrFile: string,
  grants: ReadonlyArray<"view:reader" | "view:writer">,
  customStoreRoot?: string,
): ParsedDeclarativeSkill {
  const storeRoot = customStoreRoot ?? path.join(os.homedir(), ".zhibi", "skills");
  const srcLstat = fs.lstatSync(sourceSkillDirOrFile);
  if (srcLstat.isSymbolicLink()) {
    throw new SkillSandboxViolationError("Skill source path cannot be a symlink");
  }

  const srcDir = srcLstat.isDirectory() ? sourceSkillDirOrFile : path.dirname(sourceSkillDirOrFile);
  const realSrcDir = fs.realpathSync(srcDir);

  const collectedFiles: Array<{ relPath: string; contentUtf8: string }> = [];
  collectSafeFilesRecursive(realSrcDir, realSrcDir, collectedFiles);

  const skillMdEntry = collectedFiles.find((f) => f.relPath === "SKILL.md");
  if (!skillMdEntry) {
    throw new SkillSandboxViolationError("Skill directory must contain SKILL.md");
  }

  if (skillMdEntry.contentUtf8.startsWith("---")) {
    const parsedCheck = parseDeclarativeSkillMarkdown(skillMdEntry.contentUtf8, "book", null, false);
    const neededGrant = parsedCheck.viewKind === "writer" ? "view:writer" : "view:reader";
    if (!grants.includes(neededGrant)) {
      throw new SkillSandboxViolationError(
        `Skill requests "${parsedCheck.viewKind}" view, which is not in granted permissions [${grants.join(", ")}]`,
      );
    }
  }

  collectedFiles.sort((a, b) => (a.relPath < b.relPath ? -1 : a.relPath > b.relPath ? 1 : 0));
  const bundleDigestInput = collectedFiles.map((f) => `${f.relPath}\0${f.contentUtf8}`).join("\n---\n");
  const skillHash = sha256Hex(bundleDigestInput);

  const destDir = path.join(storeRoot, skillHash);
  if (!fs.existsSync(destDir)) {
    const stagingDir = `${destDir}.tmp-${process.pid}-${Date.now()}`;
    fs.mkdirSync(stagingDir, { recursive: true });
    for (const file of collectedFiles) {
      const target = path.join(stagingDir, file.relPath);
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(target, file.contentUtf8, { encoding: "utf8", mode: 0o444 });
    }
    fs.renameSync(stagingDir, destDir);
  }

  const parsed = parseDeclarativeSkillMarkdown(skillMdEntry.contentUtf8, "global", skillHash, true);
  return {
    descriptor: parsed,
    promptBody: extractMarkdownBody(skillMdEntry.contentUtf8),
    installedDir: destDir,
  };
}

function collectSafeFilesRecursive(
  rootDir: string,
  currentDir: string,
  acc: Array<{ relPath: string; contentUtf8: string }>,
): void {
  const entries = fs.readdirSync(currentDir);
  for (const name of entries) {
    if (name.startsWith(".")) continue;
    if (acc.length >= MAX_SKILL_TOTAL_FILES) {
      throw new SkillSandboxViolationError(`Skill exceeds maximum file count (${MAX_SKILL_TOTAL_FILES})`);
    }
    const full = path.join(currentDir, name);
    const lstat = fs.lstatSync(full);
    if (lstat.isSymbolicLink()) {
      throw new SkillSandboxViolationError(`Symlink "${name}" is forbidden in skill bundle`);
    }
    if (lstat.isDirectory()) {
      collectSafeFilesRecursive(rootDir, full, acc);
      continue;
    }
    if (!lstat.isFile()) {
      throw new SkillSandboxViolationError(`Non-regular file "${name}" is forbidden`);
    }
    if (lstat.nlink > 1) {
      throw new SkillSandboxViolationError(`Hardlink "${name}" (nlink=${lstat.nlink}) is forbidden`);
    }
    if (lstat.size > MAX_SKILL_FILE_BYTES) {
      throw new SkillSandboxViolationError(`File "${name}" (${lstat.size}B) exceeds 128 KB limit`);
    }
    const buf = fs.readFileSync(full);
    if (buf.includes(0)) {
      throw new SkillSandboxViolationError(`Binary NUL byte detected in "${name}"`);
    }
    const relPath = path.relative(rootDir, full).split(path.sep).join("/");
    acc.push({ relPath, contentUtf8: buf.toString("utf8") });
  }
}

/**
 * 解析第三方 `SKILL.md` Frontmatter：
 * - 严禁第三方抢注 `builtin:` 前缀；
 * - v1 第三方严格限制 `view ∈ { reader, writer }`、`output ∈ { prose_patch, answer }`；
 * - 缺省 `zhibi:` 字段时按最小权限默认降级为 `view: "reader", output: "answer"`。
 */
export function parseDeclarativeSkillMarkdown(
  markdown: string,
  scope: Exclude<SkillMountScope, "builtin">,
  sourceHash: string | null,
  approved: boolean,
): SkillDescriptor {
  const fm = extractFrontmatter(markdown);
  const rawName = typeof fm.name === "string" && fm.name.trim().length > 0 ? fm.name.trim() : "custom-skill";
  if (rawName.startsWith("builtin:")) {
    throw new SkillSandboxViolationError(`External skill cannot claim reserved "builtin:" namespace ("${rawName}")`);
  }
  const description = typeof fm.description === "string" ? fm.description.trim() : "";

  const zhibi = (typeof fm.zhibi === "object" && fm.zhibi !== null ? fm.zhibi : {}) as Record<
    string,
    unknown
  >;
  const rawView = zhibi.view;
  let viewKind: SkillViewKind = "reader";
  if (rawView !== undefined) {
    if (rawView !== "reader" && rawView !== "writer") {
      throw new SkillSandboxViolationError(
        `External skill "${rawName}" requested privileged view "${String(rawView)}" (only reader | writer allowed in v1)`,
      );
    }
    viewKind = rawView;
  }

  const rawOutput = zhibi.output;
  let outputKind: SkillOutputKind = "answer";
  if (rawOutput !== undefined) {
    if (rawOutput !== "answer" && rawOutput !== "prose_patch") {
      throw new SkillSandboxViolationError(
        `External skill "${rawName}" requested structured output "${String(rawOutput)}" (only answer | prose_patch allowed in v1)`,
      );
    }
    outputKind = rawOutput;
  }

  const requires = (typeof zhibi.requires === "object" && zhibi.requires !== null
    ? zhibi.requires
    : {}) as Record<string, unknown>;

  return {
    id: rawName,
    name: rawName,
    description,
    scope,
    sourceHash,
    approved,
    viewKind,
    outputKind,
    requiresTools: requires.tools === true || outputKind === "prose_patch",
    minContextWindow: typeof requires.minContextTokens === "number" ? requires.minContextTokens : 16_000,
  };
}

function extractFrontmatter(markdown: string): Record<string, unknown> {
  const normalized = markdown.replace(/\r\n?/g, "\n");
  if (!normalized.startsWith("---\n")) return {};
  const endIdx = normalized.indexOf("\n---\n", 4);
  if (endIdx === -1) return {};
  const yamlSlice = normalized.slice(4, endIdx);
  const parsed = parseCanonicalYaml(yamlSlice);
  return typeof parsed === "object" && parsed !== null ? (parsed as Record<string, unknown>) : {};
}

export function extractMarkdownBody(markdown: string): string {
  const normalized = markdown.replace(/\r\n?/g, "\n");
  if (!normalized.startsWith("---\n")) return normalized.trim();
  const endIdx = normalized.indexOf("\n---\n", 4);
  if (endIdx === -1) return normalized.trim();
  return normalized.slice(endIdx + 5).trim();
}
