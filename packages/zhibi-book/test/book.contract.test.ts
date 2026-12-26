import crypto from "node:crypto";
import fs from "node:fs";
import { MessageChannel } from "node:worker_threads";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import YAML from "yaml";
import {
  BookReadError,
  connectWorkspacePort,
  createNewBook,
  inspectBookDirectory,
  mountV1Book,
  parseBookPoint,
  parseBookPovSpec,
  parseBookQuoteRef,
  resolveBookQuote,
  serveWorkspacePort,
  type MessagePortEndpoint,
} from "../src/index.js";

interface FileSnapshotEntry {
  readonly kind: "file" | "symlink";
  readonly sha256?: string;
  readonly linkTarget?: string;
  readonly ino: bigint;
  readonly size: bigint;
  readonly mtimeNs: bigint;
  readonly ctimeNs: bigint;
}

/**
 * 按宪章 §6 采集书根快照：
 * 比较完整相对路径集合与每个普通文件原始字节 SHA-256，仅排除 `.git` 元数据与 `.zhibi/cache/`，
 * `.gitignore` 纳入比较，越界或普通符号链接记录链接自身，同时记录纳秒级 ino/mtimeNs/ctimeNs 检测同字节重写。
 */
function captureBookSnapshot(bookDir: string): Record<string, FileSnapshotEntry> {
  const result: Record<string, FileSnapshotEntry> = {};

  function walk(currentDir: string, relPrefix: string): void {
    const names = fs.readdirSync(currentDir).sort();
    for (const name of names) {
      const relPath = relPrefix ? `${relPrefix}/${name}` : name;
      if (relPath === ".git" || relPath.startsWith(".git/")) continue;
      if (relPath === ".zhibi/cache" || relPath.startsWith(".zhibi/cache/")) continue;

      const fullPath = path.join(currentDir, name);
      const lstat = fs.lstatSync(fullPath, { bigint: true });
      if (lstat.isSymbolicLink()) {
        result[relPath] = {
          kind: "symlink",
          linkTarget: fs.readlinkSync(fullPath),
          ino: lstat.ino,
          size: lstat.size,
          mtimeNs: lstat.mtimeNs,
          ctimeNs: lstat.ctimeNs,
        };
      } else if (lstat.isDirectory()) {
        walk(fullPath, relPath);
      } else if (lstat.isFile()) {
        const bytes = fs.readFileSync(fullPath);
        result[relPath] = {
          kind: "file",
          sha256: crypto.createHash("sha256").update(bytes).digest("hex"),
          ino: lstat.ino,
          size: lstat.size,
          mtimeNs: lstat.mtimeNs,
          ctimeNs: lstat.ctimeNs,
        };
      }
    }
  }

  walk(bookDir, "");
  return result;
}

function wrapNodePort(port: MessageChannel["port1"]): MessagePortEndpoint {
  return {
    postMessage: (msg) => port.postMessage(msg),
    onMessage: (handler) => {
      const fn = (msg: unknown) => handler(msg);
      port.on("message", fn);
      return () => port.off("message", fn);
    },
    onClose: (handler) => {
      port.once("close", handler);
      return () => {};
    },
    start: () => port.start(),
  };
}

const tempRoots: string[] = [];

function makeTempRoot(prefix = "zhibi-book-test-"): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempRoots.push(dir);
  return dir;
}

afterEach(() => {
  while (tempRoots.length > 0) {
    const dir = tempRoots.pop()!;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe("@zhibi/book v1 文件仓契约", () => {
  it("新建准入与重开：支持尚不存在目录、空目录、仅含 .git/.gitignore/.DS_Store 目录，其他条目零写入拒绝", () => {
    const root = makeTempRoot();

    // 1. 尚不存在的目录
    const nonExistentDir = path.join(root, "brand-new-book");
    const created1 = createNewBook({ bookDir: nonExistentDir, title: "北境新书" });
    expect(created1.ok).toBe(true);
    const recheck1 = inspectBookDirectory(nonExistentDir);
    expect(recheck1.kind).toBe("v1");
    if (recheck1.kind === "v1") {
      expect(recheck1.book.title).toBe("北境新书");
      expect(recheck1.book.formatVersion).toBe(1);
    }

    // 2. 空目录
    const emptyDir = path.join(root, "empty-book");
    fs.mkdirSync(emptyDir);
    const created2 = createNewBook({ bookDir: emptyDir });
    expect(created2.ok).toBe(true);
    expect(mountV1Book(emptyDir).list().book.title).toBe("empty-book");

    // 3. 仅含 .git + .gitignore + .DS_Store 的目录，原样保留字节与 inode
    const gitReadyDir = path.join(root, "git-ready-book");
    fs.mkdirSync(path.join(gitReadyDir, ".git"), { recursive: true });
    const gitHeadPath = path.join(gitReadyDir, ".git", "HEAD");
    fs.writeFileSync(gitHeadPath, "ref: refs/heads/main\n");
    const gitHeadBefore = fs.readFileSync(gitHeadPath);
    const gitignoreBytes = Buffer.from(".zhibi/cache/\n*.bak\r\n", "utf8");
    const dsStoreBytes = Buffer.from([0x00, 0x01, 0x02, 0x03]);
    fs.writeFileSync(path.join(gitReadyDir, ".gitignore"), gitignoreBytes);
    fs.writeFileSync(path.join(gitReadyDir, ".DS_Store"), dsStoreBytes);
    const beforeGitignoreStat = fs.lstatSync(path.join(gitReadyDir, ".gitignore"), { bigint: true });

    const created3 = createNewBook({ bookDir: gitReadyDir, title: "带 Git 的书" });
    expect(created3.ok).toBe(true);
    expect(mountV1Book(gitReadyDir).list().book.title).toBe("带 Git 的书");
    expect(fs.readFileSync(gitHeadPath)).toEqual(gitHeadBefore);
    expect(fs.readFileSync(path.join(gitReadyDir, ".DS_Store"))).toEqual(dsStoreBytes);
    const afterGitignoreBytes = fs.readFileSync(path.join(gitReadyDir, ".gitignore"));
    const afterGitignoreStat = fs.lstatSync(path.join(gitReadyDir, ".gitignore"), { bigint: true });
    expect(Buffer.compare(afterGitignoreBytes, gitignoreBytes)).toBe(0);
    expect(afterGitignoreStat.ino).toBe(beforeGitignoreStat.ino);
    expect(afterGitignoreStat.ctimeNs).toBe(beforeGitignoreStat.ctimeNs);

    // 4. 拒绝：仅有散稿 `第一章.md`、隐藏散稿 `.draft.md`、或 `.zhibi/state.db`
    for (const [subName, relFile] of [
      ["has-loose-md", "第一章.md"],
      ["has-hidden-draft", ".draft.md"],
      ["has-legacy-db", ".zhibi/state.db"],
    ] as const) {
      const rejectDir = path.join(root, subName);
      const targetFile = path.join(rejectDir, relFile);
      fs.mkdirSync(path.dirname(targetFile), { recursive: true });
      fs.writeFileSync(targetFile, "original-bytes");
      const beforeSnap = captureBookSnapshot(rejectDir);

      const attempt = createNewBook({ bookDir: rejectDir, title: "不应创建" });
      expect(attempt.ok).toBe(false);
      expect(fs.existsSync(path.join(rejectDir, "outline.yaml"))).toBe(false);
      expect(captureBookSnapshot(rejectDir)).toEqual(beforeSnap);
    }
  });

  it("新建 Git 指针准入：保留相对与绝对指针原件，拒绝冒名、空指针和 .git 符号链接", () => {
    const root = makeTempRoot();
    const absoluteTarget = path.join(root, "不存在的元数据", "worktree checkout");
    for (const [name, contents] of [
      ["relative", "gitdir: ../separate git dir/worktree checkout\r\n"],
      ["absolute", `gitdir: ${absoluteTarget}`],
    ] as const) {
      const dir = path.join(root, name);
      fs.mkdirSync(dir);
      const gitFile = path.join(dir, ".git");
      fs.writeFileSync(gitFile, contents);
      const before = fs.readFileSync(gitFile);

      expect(createNewBook({ bookDir: dir, title: name }).ok).toBe(true);
      expect(fs.readFileSync(gitFile)).toEqual(before);
      expect(mountV1Book(dir).list().book.title).toBe(name);
      expect(fs.readFileSync(gitFile)).toEqual(before);
    }
    expect(fs.existsSync(absoluteTarget)).toBe(false);

    for (const [name, contents] of [
      ["plain-text", "作者笔记\n"],
      ["empty-pointer", "gitdir:    \r\n"],
      ["multiline", "gitdir: ../metadata\n作者笔记\n"],
    ] as const) {
      const dir = path.join(root, name);
      fs.mkdirSync(dir);
      const gitFile = path.join(dir, ".git");
      fs.writeFileSync(gitFile, contents);
      const before = fs.readFileSync(gitFile);
      const beforeStat = fs.lstatSync(gitFile, { bigint: true });

      expect(createNewBook({ bookDir: dir })).toMatchObject({
        ok: false,
        rejection: { code: "disallowed_existing_entries", offendingEntries: [".git"] },
      });
      expect(fs.existsSync(path.join(dir, "outline.yaml"))).toBe(false);
      expect(fs.readdirSync(dir)).toEqual([".git"]);
      expect(fs.readFileSync(gitFile)).toEqual(before);
      const afterStat = fs.lstatSync(gitFile, { bigint: true });
      expect(afterStat.ino).toBe(beforeStat.ino);
      expect(afterStat.ctimeNs).toBe(beforeStat.ctimeNs);
    }

    const linkedDir = path.join(root, "linked-git");
    fs.mkdirSync(linkedDir);
    const gitLink = path.join(linkedDir, ".git");
    const pointer = path.join(root, "relative", ".git");
    fs.symlinkSync(pointer, gitLink);
    expect(createNewBook({ bookDir: linkedDir })).toMatchObject({
      ok: false,
      rejection: { code: "disallowed_existing_entries", offendingEntries: [".git"] },
    });
    expect(fs.readdirSync(linkedDir)).toEqual([".git"]);
    expect(fs.readlinkSync(gitLink)).toBe(pointer);
  });

  it("新建路径边界：符号链接与上级路径异常一律返回结构化拒绝且零写入，不泄漏原始 errno", () => {
    const root = makeTempRoot();

    const regularFile = path.join(root, "afile");
    fs.writeFileSync(regularFile, "original-bytes");
    const realEmptyDir = path.join(root, "real-empty");
    fs.mkdirSync(realEmptyDir);

    const loopLink = path.join(root, "loop");
    fs.symlinkSync(loopLink, loopLink);
    const danglingLink = path.join(root, "dangling");
    fs.symlinkSync(path.join(root, "nope"), danglingLink);
    const aliasToFile = path.join(root, "alias-file");
    fs.symlinkSync(regularFile, aliasToFile);

    const beforeSnap = captureBookSnapshot(root);

    // 末级路径不可解析为目录：环、悬空链接、指向文件、目标本身是文件
    for (const target of [loopLink, danglingLink, aliasToFile, regularFile]) {
      const attempt = createNewBook({ bookDir: target, title: "不应创建" });
      expect(attempt.ok).toBe(false);
      if (!attempt.ok) expect(attempt.rejection.code).toBe("target_not_directory");
    }

    // 上级路径是普通文件（mkdir 必然 ENOTDIR），同样必须在写入前结构化拒绝
    const underFile = path.join(regularFile, "sub");
    const underFileAttempt = createNewBook({ bookDir: underFile, title: "不应创建" });
    expect(underFileAttempt.ok).toBe(false);
    if (!underFileAttempt.ok) {
      expect(underFileAttempt.rejection.code).toBe("parent_not_directory");
    }

    // 全部拒绝均零写入：整个父目录树（含链接自身与文件字节）逐项未变
    expect(captureBookSnapshot(root)).toEqual(beforeSnap);
    expect(fs.existsSync(path.join(realEmptyDir, "outline.yaml"))).toBe(false);

    // 指向目录的别名链接与「别名选书」一致：允许新建，书根落到链接的真实目标
    const aliasToDir = path.join(root, "alias-dir");
    fs.symlinkSync(realEmptyDir, aliasToDir);
    const aliasAttempt = createNewBook({ bookDir: aliasToDir, title: "别名新书" });
    expect(aliasAttempt.ok).toBe(true);
    if (aliasAttempt.ok) {
      expect(aliasAttempt.realBookRoot).toBe(fs.realpathSync.native(realEmptyDir));
    }
    expect(fs.existsSync(path.join(realEmptyDir, "outline.yaml"))).toBe(true);
    expect(fs.readFileSync(regularFile, "utf8")).toBe("original-bytes");
  });

  it("目录识别（§2.1）：优先识别 .zhibi/state.db 与标记冲突、v4 旧投影、坏清单、未知版本、重复卷 ID 及不明目录", () => {
    const root = makeTempRoot();

    // 1. 纯旧库（含 WAL/SHM 旁文件）
    const legacyDir = path.join(root, "legacy");
    fs.mkdirSync(path.join(legacyDir, ".zhibi"), { recursive: true });
    fs.writeFileSync(path.join(legacyDir, ".zhibi", "state.db"), "not-opened-sqlite");
    fs.writeFileSync(path.join(legacyDir, ".zhibi", "state.db-wal"), "wal-bytes");
    fs.writeFileSync(path.join(legacyDir, ".zhibi", "state.db-shm"), "shm-bytes");
    const legacySnap = captureBookSnapshot(legacyDir);
    const resLegacy = inspectBookDirectory(legacyDir);
    expect(resLegacy.kind).toBe("diagnostic");
    if (resLegacy.kind === "diagnostic") {
      expect(resLegacy.diagnostic.code).toBe("legacy_state_db");
      expect(resLegacy.diagnostic.hasWalSidecars).toBe(true);
    }
    expect(captureBookSnapshot(legacyDir)).toEqual(legacySnap);

    // 2. v1 清单 + .zhibi/state.db 并存（标记冲突）
    const conflictDir = path.join(root, "mixed");
    createNewBook({ bookDir: conflictDir, title: "混合目录" });
    fs.mkdirSync(path.join(conflictDir, ".zhibi"), { recursive: true });
    fs.writeFileSync(path.join(conflictDir, ".zhibi", "state.db"), "");
    const mixedSnap = captureBookSnapshot(conflictDir);
    const resMixed = inspectBookDirectory(conflictDir);
    expect(resMixed.kind).toBe("diagnostic");
    if (resMixed.kind === "diagnostic") {
      expect(resMixed.diagnostic.code).toBe("legacy_db_v1_conflict");
    }
    expect(() => mountV1Book(conflictDir)).toThrow();
    expect(captureBookSnapshot(conflictDir)).toEqual(mixedSnap);

    // 3. 疑似缺库的 v4 旧投影
    const v4ProjDir = path.join(root, "v4-proj");
    fs.mkdirSync(v4ProjDir);
    fs.writeFileSync(
      path.join(v4ProjDir, "outline.yaml"),
      "book:\n  id: b1\n  title: 旧书\nvolumes: []\nchapters: []\n",
    );
    const resProj = inspectBookDirectory(v4ProjDir);
    expect(resProj.kind === "diagnostic" && resProj.diagnostic.code).toBe(
      "suspected_v4_projection",
    );

    // 4. 重复键损坏清单（附带行号）
    const dupKeyDir = path.join(root, "dup-key");
    fs.mkdirSync(dupKeyDir);
    fs.writeFileSync(
      path.join(dupKeyDir, "outline.yaml"),
      "format: zhibi-book\nformatVersion: 1\nid: b1\nid: b2\ntitle: 坏书\nvolumes: []\n",
    );
    const resDupKey = inspectBookDirectory(dupKeyDir);
    expect(resDupKey.kind).toBe("diagnostic");
    if (resDupKey.kind === "diagnostic") {
      expect(resDupKey.diagnostic.code).toBe("corrupt_outline");
      expect(resDupKey.diagnostic.line).toBe(4);
    }

    // 5. 未知版本
    const unknownVerDir = path.join(root, "unknown-ver");
    fs.mkdirSync(unknownVerDir);
    fs.writeFileSync(
      path.join(unknownVerDir, "outline.yaml"),
      "format: zhibi-book\nformatVersion: 99\nid: b1\ntitle: 未来书\nvolumes: []\n",
    );
    const resUnknown = inspectBookDirectory(unknownVerDir);
    expect(resUnknown.kind === "diagnostic" && resUnknown.diagnostic.code).toBe(
      "unknown_format_or_version",
    );

    // 6. 重复卷 ID
    const dupVolDir = path.join(root, "dup-vol");
    fs.mkdirSync(dupVolDir);
    fs.writeFileSync(
      path.join(dupVolDir, "outline.yaml"),
      "format: zhibi-book\nformatVersion: 1\nid: b1\ntitle: 重卷书\nvolumes:\n  - {id: v_1, title: 一}\n  - {id: v_1, title: 二}\n",
    );
    const resDupVol = inspectBookDirectory(dupVolDir);
    expect(resDupVol.kind === "diagnostic" && resDupVol.diagnostic.code).toBe(
      "invalid_book_or_volume_identity",
    );

    // 7. 非空归属不明目录
    const unknownDir = path.join(root, "unknown-nonempty");
    fs.mkdirSync(unknownDir);
    fs.writeFileSync(path.join(unknownDir, "随笔.txt"), "杂记");
    const resUnrec = inspectBookDirectory(unknownDir);
    expect(resUnrec.kind === "diagnostic" && resUnrec.diagnostic.code).toBe(
      "unrecognized_directory",
    );
  });

  it("v1 根清单要求有 foreshadows 数组，旧库标记仍优先诊断", () => {
    const root = makeTempRoot();
    const outline = "format: zhibi-book\nformatVersion: 1\nid: b_outline\ntitle: 清单测试\nvolumes: []\n";
    const outlinePath = path.join(root, "outline.yaml");

    fs.writeFileSync(outlinePath, `${outline}foreshadows: []\n`);
    const validSnapshot = captureBookSnapshot(root);
    expect(mountV1Book(root).list().book.foreshadows).toEqual([]);
    expect(captureBookSnapshot(root)).toEqual(validSnapshot);

    for (const field of ["", "foreshadows: null\n", "foreshadows: {id: f1}\n"]) {
      fs.writeFileSync(outlinePath, outline + field);
      const before = captureBookSnapshot(root);
      expect(inspectBookDirectory(root), field || "缺少 foreshadows").toMatchObject({
        kind: "diagnostic",
        diagnostic: { code: "corrupt_outline", targetRelPath: "outline.yaml" },
      });
      expect(captureBookSnapshot(root)).toEqual(before);
    }

    const legacyDir = path.join(root, ".zhibi");
    fs.mkdirSync(legacyDir);
    fs.writeFileSync(path.join(legacyDir, "state.db"), "");
    fs.writeFileSync(path.join(legacyDir, "state.db-wal"), "wal-bytes");
    fs.writeFileSync(path.join(legacyDir, "state.db-shm"), "shm-bytes");
    const mixedSnapshot = captureBookSnapshot(root);
    expect(inspectBookDirectory(root)).toMatchObject({
      kind: "diagnostic",
      diagnostic: { code: "legacy_db_v1_conflict", targetRelPath: ".zhibi/state.db", hasWalSidecars: true },
    });
    expect(captureBookSnapshot(root)).toEqual(mixedSnapshot);
  });

  it("纯 MD/YAML 书（含 BOM、CRLF、YAML 注释与未知字段、缺省 styles.yaml）零重写读取与顺序/改名/跨卷", () => {
    const root = makeTempRoot();
    const bookDir = path.join(root, "clone-a");
    fs.mkdirSync(path.join(bookDir, "manuscript", "v_south"), { recursive: true });
    fs.mkdirSync(path.join(bookDir, "manuscript", "v_north"), { recursive: true });
    fs.mkdirSync(path.join(bookDir, "codex"), { recursive: true });

    fs.writeFileSync(path.join(bookDir, ".gitignore"), ".zhibi/cache/\n");
    fs.writeFileSync(
      path.join(bookDir, "outline.yaml"),
      [
        "# 书库清单注释",
        "format: zhibi-book",
        "formatVersion: 1",
        "id: book_fengxue",
        "title: 北境风雪",
        "customBookTag: preserved",
        "volumes:",
        "  - {id: v_north, title: 北境, customVolNote: keep}",
        "  - {id: v_south, title: 南渡}",
        "foreshadows: []",
        "",
      ].join("\r\n"),
    );

    // UTF-8 BOM + CRLF + 未知章头字段 + 首尾空格与空行（验证不 trim、不做 NFC）
    const bom = Buffer.from([0xef, 0xbb, 0xbf]);
    const ch1Text = [
      "---",
      "# 章头注释",
      "id: ch_inn",
      "order: 200",
      "title: 临时客栈",
      "pov: {mode: third_limited, entity: e_cui}",
      "extraField: 42",
      "---",
      "  首行保留前导空格。",
      "茶寮风雪急。",
      "",
    ].join("\r\n");
    const ch1Bytes = Buffer.concat([bom, Buffer.from(ch1Text, "utf8")]);
    fs.writeFileSync(path.join(bookDir, "manuscript", "v_north", "临时客栈.md"), ch1Bytes);

    fs.writeFileSync(
      path.join(bookDir, "manuscript", "v_north", "draft.tmp.md"),
      "---\nid: ch_prologue\norder: 100\ntitle: 楔子\n---\n北风起。\n",
    );
    // 隐藏文件与备份文件不参与发现
    fs.writeFileSync(
      path.join(bookDir, "manuscript", "v_north", ".hidden.md"),
      "---\nid: ch_prologue\norder: 50\ntitle: 隐藏\n---\n不应参与查重\n",
    );
    fs.writeFileSync(
      path.join(bookDir, "manuscript", "v_north", "临时客栈.md~"),
      "---\nid: ch_inn\norder: 200\ntitle: 备份\n---\n不应参与查重\n",
    );

    fs.writeFileSync(
      path.join(bookDir, "codex", "e_cui.yaml"),
      Buffer.concat([
        bom,
        Buffer.from(
          "# 角色设定注释\nid: e_cui\nkind: character\nname: 崔掌柜\naliases: [老崔]\ncustomMeta: {tier: core}\nfacts:\n  - id: f_1\n    text: 崔掌柜守着茶寮。\n",
          "utf8",
        ),
      ]),
    );

    const beforeSnap = captureBookSnapshot(bookDir);
    const repo = mountV1Book(bookDir);
    const listing = repo.list();

    expect(listing.styles.present).toBe(false);
    // 原有 v1 简写仍可浏览，但没有时点与权限条件的事实不能进入取材。
    expect(listing.diagnostics).toEqual([expect.objectContaining({
      diagnosticPath: "codex/e_cui.yaml", code: "INVALID_FACT", field: "facts[0].validFrom", factId: "f_1",
    })]);
    expect(listing.entities[0]?.factCount).toBe(1);
    expect(listing.chapters.map((c) => c.id)).toEqual(["ch_prologue", "ch_inn"]);

    const chDoc = repo.read({ id: "ch_inn" });
    expect(chDoc.kind).toBe("chapter");
    if (chDoc.kind === "chapter") {
      expect(chDoc.hasBom).toBe(true);
      expect(chDoc.lineEnding).toBe("CRLF");
      expect(chDoc.frontmatter.extraField).toBe(42);
      expect(chDoc.body).toBe("  首行保留前导空格。\n茶寮风雪急。\n");
      expect(chDoc.fileHashHex).toBe(
        crypto.createHash("sha256").update(ch1Bytes).digest("hex"),
      );
    }

    const entDoc = repo.read({ id: "e_cui" });
    expect(entDoc.kind).toBe("entity");
    if (entDoc.kind === "entity") {
      expect(entDoc.hasBom).toBe(true);
      expect(entDoc.facts).toEqual([]);
      expect(entDoc.diagnostics).toEqual(listing.diagnostics);
      expect(entDoc.data.facts).toEqual([{ id: "f_1", text: "崔掌柜守着茶寮。" }]);
      expect(entDoc.data.customMeta).toEqual({ tier: "core" });
      expect(entDoc.rawText).toContain("# 角色设定注释");
    }

    // 路径集合、SHA-256、inode、ctimeNs 100% 恒等，且未创建 styles.yaml 或 .zhibi
    expect(captureBookSnapshot(bookDir)).toEqual(beforeSnap);

    // 验证改名保留身份 + 跨卷移动到 v_south 后按目标卷顺序排列
    const renamedInSouth = path.join(bookDir, "manuscript", "v_south", "南渡茶寮_改名.md");
    fs.renameSync(path.join(bookDir, "manuscript", "v_north", "临时客栈.md"), renamedInSouth);
    const relisted = repo.list();
    expect(relisted.chapters.map((c) => `${c.volumeId}:${c.id}`)).toEqual([
      "v_north:ch_prologue",
      "v_south:ch_inn",
    ]);
    const afterMoveDoc = repo.read({ id: "ch_inn" });
    expect(afterMoveDoc.kind === "chapter" && afterMoveDoc.relPath).toBe(
      "manuscript/v_south/南渡茶寮_改名.md",
    );
  });

  it("同挂载只重解析原始字节有变的章节，同长同时间戳的外改仍参与查重和诊断", () => {
    const book = makeTempRoot();
    const dir = path.join(book, "manuscript", "v_a");
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(book, "outline.yaml"),
      "format: zhibi-book\nformatVersion: 1\nid: book_a\ntitle: 回读\nvolumes: [{id: v_a, title: 上册}]\nforeshadows: []\n");
    const chapter = (id: string, order: number) =>
      `---\nid: ${id}\norder: ${order}\ntitle: 夜班\npov: {mode: first_person, entity: e_lin}\n---\n手电亮了。`;
    const first = path.join(dir, "甲.md");
    const second = path.join(dir, "乙.md");
    fs.writeFileSync(first, chapter("c_a", 1));
    fs.writeFileSync(second, chapter("c_b", 2));
    const time = new Date("2025-04-01T00:00:00Z");
    fs.utimesSync(second, time, time);
    const repo = mountV1Book(book);
    const parse = vi.spyOn(YAML, "parse");
    const headers = () => parse.mock.calls.filter(([source]) => source.startsWith("id: c_"));
    try {
      const listing = repo.list();
      expect(listing.chapters.map((row) => row.id)).toEqual(["c_a", "c_b"]);
      expect(headers()).toHaveLength(0);
      fs.writeFileSync(second, chapter("c_a", 2));
      fs.utimesSync(second, time, time);
      const duplicates = repo.list().pausedChapterIds;
      expect(duplicates).toEqual([{ id: "c_a", paths: ["manuscript/v_a/乙.md", "manuscript/v_a/甲.md"] }]);
      expect(headers()).toHaveLength(1);
      expect(() => repo.read({ id: "c_a" })).toThrow("冲突");
      fs.writeFileSync(second, chapter("c_b", 2).replace("手电亮了", "手电灭了"));
      expect(repo.list().chapters).toEqual(listing.chapters);
      expect(headers()).toHaveLength(2);
      expect(repo.read({ id: "c_b" })).toMatchObject({ body: "手电灭了。" });
      fs.writeFileSync(second, chapter("c_a", 2).replace("order: 2\n", ""));
      expect(repo.list().pausedChapterIds).toEqual(duplicates);
      fs.renameSync(second, path.join(dir, "乙.bak"));
      expect(repo.list().chapters.map((row) => row.id)).toEqual(["c_a"]);
    } finally {
      parse.mockRestore();
    }
  });

  it("冲突与局部降级：登记卷与孤儿卷重 ID、缺 order 仍参与查重、同卷重 order、坏章头、异常实体 YAML", () => {
    const root = makeTempRoot();
    const bookDir = path.join(root, "conflict-book");
    fs.mkdirSync(path.join(bookDir, "manuscript", "v_north"), { recursive: true });
    fs.mkdirSync(path.join(bookDir, "manuscript", "v_orphan"), { recursive: true });
    fs.mkdirSync(path.join(bookDir, "codex"), { recursive: true });

    fs.writeFileSync(
      path.join(bookDir, "outline.yaml"),
      "format: zhibi-book\nformatVersion: 1\nid: b_conf\ntitle: 冲突测试书\nvolumes:\n  - {id: v_north, title: 北境}\nforeshadows: []\n",
    );

    // 1. 登记卷与孤儿卷各有一份 id: ch_dup，且孤儿卷那份故意缺少 order 以同时验证缺 order 查重
    fs.writeFileSync(
      path.join(bookDir, "manuscript", "v_north", "家书_主卷.md"),
      "---\nid: ch_dup\norder: 100\ntitle: 家书（北境版）\n---\n北境版家书正文。\n",
    );
    fs.writeFileSync(
      path.join(bookDir, "manuscript", "v_orphan", "家书_孤儿卷.md"),
      "---\nid: ch_dup\ntitle: 家书（孤儿草稿版）\n---\n孤儿卷草稿家书正文。\n",
    );

    // 2. 健康章 + 同卷 order 重复的两章
    fs.writeFileSync(
      path.join(bookDir, "manuscript", "v_north", "健康章.md"),
      "---\nid: ch_healthy\norder: 200\ntitle: 健康第三章\n---\n健康章节正常可读。\n",
    );
    fs.writeFileSync(
      path.join(bookDir, "manuscript", "v_north", "并列甲.md"),
      "---\nid: ch_ord_a\norder: 300\ntitle: 并列甲\n---\n甲章正文。\n",
    );
    fs.writeFileSync(
      path.join(bookDir, "manuscript", "v_north", "并列乙.md"),
      "---\nid: ch_ord_b\norder: 300\ntitle: 并列乙\n---\n乙章正文。\n",
    );

    // 3. 坏章头
    fs.writeFileSync(
      path.join(bookDir, "manuscript", "v_north", "坏章头.md"),
      "没有分隔符的裸文本章节\n",
    );

    // 4. 异名实体、重 ID 实体、坏实体 YAML
    fs.writeFileSync(
      path.join(bookDir, "codex", "wrong_file.yaml"),
      "id: e_mismatch\nname: 异名角色\n",
    );
    fs.writeFileSync(
      path.join(bookDir, "codex", "e_dup.yaml"),
      "id: e_dup\nname: 重复角色一\n",
    );
    fs.writeFileSync(
      path.join(bookDir, "codex", "e_dup_copy.yaml"),
      "id: e_dup\nname: 重复角色二\n",
    );
    fs.writeFileSync(
      path.join(bookDir, "codex", "corrupt.yaml"),
      "id: [unclosed\n",
    );

    const repo = mountV1Book(bookDir);
    const listing = repo.list();

    // 重 ID 暂停按 ID 读
    expect(listing.pausedChapterIds).toEqual([
      {
        id: "ch_dup",
        paths: ["manuscript/v_north/家书_主卷.md", "manuscript/v_orphan/家书_孤儿卷.md"],
      },
    ]);
    expect(() => repo.read({ id: "ch_dup" })).toThrowError(BookReadError);
    try {
      repo.read({ id: "ch_dup" });
    } catch (err) {
      expect((err as BookReadError).code).toBe("DUPLICATE_CHAPTER_ID");
    }

    // 两份重 ID 原件均可按各自 diagnosticPath 只读预览
    const preview1 = repo.read({ diagnosticPath: "manuscript/v_north/家书_主卷.md" });
    const preview2 = repo.read({ diagnosticPath: "manuscript/v_orphan/家书_孤儿卷.md" });
    expect(preview1.kind).toBe("diagnostic_file");
    expect(preview2.kind).toBe("diagnostic_file");
    if (preview1.kind === "diagnostic_file" && preview2.kind === "diagnostic_file") {
      expect(preview1.body).toBe("北境版家书正文。\n");
      expect(preview2.body).toBe("孤儿卷草稿家书正文。\n");
    }

    // 健康章及同卷仅 order 重复的两章均可按 ID 独立读取
    const healthy = repo.read({ id: "ch_healthy" });
    expect(healthy.kind === "chapter" && healthy.body).toBe("健康章节正常可读。\n");
    const ordA = repo.read({ id: "ch_ord_a" });
    const ordB = repo.read({ id: "ch_ord_b" });
    expect(ordA.kind === "chapter" && ordA.hasOrderConflict).toBe(true);
    expect(ordB.kind === "chapter" && ordB.body).toBe("乙章正文。\n");

    // 健康章不允许伪造 diagnosticPath 读取
    expect(() => repo.read({ diagnosticPath: "manuscript/v_north/健康章.md" })).toThrowError(
      BookReadError,
    );

    // 异常实体按 ID 暂停，按 diagnosticPath 可预览原件
    expect(() => repo.read({ id: "e_mismatch" })).toThrowError(BookReadError);
    expect(() => repo.read({ id: "e_dup" })).toThrowError(BookReadError);
    const badEntPreview = repo.read({ diagnosticPath: "codex/corrupt.yaml" });
    expect(badEntPreview.kind === "diagnostic_file" && badEntPreview.rawText).toContain("[unclosed");
  });

  it("路径别名与越界链接防护：含 macOS 路径别名选书、各级越界符号链接及 list 后的 TOCTOU 替换", () => {
    const root = makeTempRoot();
    const outsideDir = path.join(root, "outside-secrets");
    fs.mkdirSync(outsideDir);
    const secretFile = path.join(outsideDir, "secret.txt");
    fs.writeFileSync(secretFile, "TOP_SECRET_NEVER_READ");

    const realBookDir = path.join(root, "real-book");
    fs.mkdirSync(path.join(realBookDir, "manuscript", "v_north"), { recursive: true });
    fs.mkdirSync(path.join(realBookDir, "codex"), { recursive: true });
    fs.writeFileSync(
      path.join(realBookDir, "outline.yaml"),
      "format: zhibi-book\nformatVersion: 1\nid: b_sym\ntitle: 链接边界书\nvolumes:\n  - {id: v_north, title: 北境}\nforeshadows: []\n",
    );
    fs.writeFileSync(
      path.join(realBookDir, "manuscript", "v_north", "正常章.md"),
      "---\nid: ch_ok\norder: 100\ntitle: 正常章\n---\n正常正文。\n",
    );
    const badChapterPath = path.join(realBookDir, "manuscript", "v_north", "待调包坏章.md");
    fs.writeFileSync(badChapterPath, "坏章头初始本地内容\n");

    // 越界章节、设定、styles.yaml 与越界上级卷目录链接
    fs.symlinkSync(secretFile, path.join(realBookDir, "manuscript", "v_north", "越界章.md"));
    fs.symlinkSync(secretFile, path.join(realBookDir, "codex", "e_escape.yaml"));
    fs.symlinkSync(secretFile, path.join(realBookDir, "styles.yaml"));
    fs.symlinkSync(outsideDir, path.join(realBookDir, "manuscript", "v_escape_vol"));

    // 通过符号链接路径别名选书（模拟 macOS 路径别名）
    const aliasBookDir = path.join(root, "book-alias-link");
    fs.symlinkSync(realBookDir, aliasBookDir);

    const repo = mountV1Book(aliasBookDir);
    const listing = repo.list();
    expect(JSON.stringify(listing)).not.toContain("TOP_SECRET_NEVER_READ");

    const okDoc = repo.read({ id: "ch_ok" });
    expect(okDoc.kind === "chapter" && okDoc.body).toBe("正常正文。\n");

    for (const escapeRel of [
      "manuscript/v_north/越界章.md",
      "codex/e_escape.yaml",
      "styles.yaml",
    ]) {
      const notice = repo.read({ diagnosticPath: escapeRel });
      expect(notice.kind).toBe("diagnostic_outside_symlink");
      expect(JSON.stringify(notice)).not.toContain("TOP_SECRET_NEVER_READ");
    }

    // TOCTOU：list() 返回后，将已列出的本地诊断原件替换为指向书外秘密的符号链接
    fs.unlinkSync(badChapterPath);
    fs.symlinkSync(secretFile, badChapterPath);

    const toctouNotice = repo.read({ diagnosticPath: "manuscript/v_north/待调包坏章.md" });
    expect(toctouNotice.kind).toBe("diagnostic_outside_symlink");
    expect(JSON.stringify(toctouNotice)).not.toContain("TOP_SECRET_NEVER_READ");
  });

  it("章内锚点按 LF 正文的 UTF-16 坐标精确消歧，不用首个、相似或重叠命中代替唯一匹配", () => {
    const chapter = "ch_letter";
    expect(parseBookPoint({ chapter, edge: "end" })).toEqual({ chapter, edge: "end" });
    expect(parseBookPoint({ chapter, after: " 信。", prefix: "", suffix: "\n" }))
      .toEqual({ chapter, after: " 信。", prefix: "", suffix: "\n" });
    for (const raw of [null, { chapter }, { chapter, edge: "middle" }, { chapter, edge: "start", after: "信" },
      { chapter, edge: "end", suffix: "甲" }, { chapter, after: " " }, { chapter, after: "信", prefix: 1 }]) {
      expect(parseBookPoint(raw)).toBeNull();
    }
    expect(parseBookPovSpec({ mode: "third_limited" })).toEqual({ mode: "third_limited" });
    expect(parseBookPovSpec({ mode: "omniscient", entity: [] })).toBeNull();
    expect(parseBookQuoteRef({ chapter, quote: "信", after: "信" })).toBeNull();
    const body = "𠮷看信。\n他看信。";
    expect(resolveBookQuote(body, { quote: "看信。" })).toBeNull();
    expect(resolveBookQuote(body, { quote: body.slice(0, 1) })).toBeNull();
    expect(resolveBookQuote(body, { quote: "𠮷" })).toEqual({ fromU16: 0, toU16: 2 });
    expect(resolveBookQuote(body, { quote: "看信。", prefix: "𠮷", suffix: "\n" })).toEqual({ fromU16: 2, toU16: 5 });
    expect(resolveBookQuote(body, { quote: "看信。", prefix: "他", suffix: "\n" })).toBeNull();
    expect(resolveBookQuote(body, { quote: "没看信。" })).toBeNull();
    expect(resolveBookQuote("哈哈哈", { quote: "哈哈" })).toBeNull();
    expect(resolveBookQuote("á", { quote: "á" })).toBeNull();
  });

  it("P0-R4-04 超长或重复 ID 的伏笔从有效列表移除，诊断保留私密备注与不可提取标记", () => {
    const bookDir = makeTempRoot();
    const plantedAt = { chapter: "ch_1", edge: "start" };
    const valid = { id: "x".repeat(160_000), note: "合法伏笔", plantedAt };
    fs.writeFileSync(path.join(bookDir, "outline.yaml"), JSON.stringify({
      format: "zhibi-book", formatVersion: 1, id: "book_1", title: "茶寮", volumes: [{ id: "v_1", title: "卷" }],
      foreshadows: [
        valid,
        { id: valid.id + "x", note: "红伞是暗号", plantedAt },
        { id: "object", note: { text: "青灯是陷阱" }, plantedAt },
        { id: "array", note: ["暗道在桥下"], plantedAt },
        { id: "duplicate", note: "  私密原文  ", plantedAt },
        { id: "duplicate", note: "另一条备注", plantedAt },
        { id: "blank", note: "  ", plantedAt },
        { id: "missing", plantedAt },
      ],
    }));
    const result = inspectBookDirectory(bookDir);
    if (result.kind !== "v1") throw new Error(result.diagnostic.detail);
    expect(result.book.foreshadows).toEqual([valid]);
    expect(result.diagnostics).toMatchObject([
      { code: "INVALID_FORESHADOW", field: "foreshadows[1].id", protectedNote: "红伞是暗号" },
      { code: "INVALID_FORESHADOW", field: "foreshadows[2].note", hasUnextractableNote: true },
      { code: "INVALID_FORESHADOW", field: "foreshadows[3].note", hasUnextractableNote: true },
      { code: "INVALID_FORESHADOW", field: "foreshadows[4].id", protectedNote: "  私密原文  " },
      { code: "INVALID_FORESHADOW", field: "foreshadows[5].id", protectedNote: "另一条备注" },
      { code: "INVALID_FORESHADOW", field: "foreshadows[6].note" },
      { code: "INVALID_FORESHADOW", field: "foreshadows[7].note" },
    ]);
    for (const issue of result.diagnostics.slice(-2)) {
      expect(issue).not.toHaveProperty("protectedNote");
      expect(issue).not.toHaveProperty("hasUnextractableNote");
    }
  });

  it("逐项收敛正式事实、伏笔、场景和样章；损坏或重复的权限项只留下带源诊断与原件", () => {
    const bookDir = makeTempRoot();
    const chapter = "ch_letter";
    const start = { chapter, edge: "start" };
    const reveal = { chapter, after: "家书送到。" };
    const source = { chapter, quote: "家书送到。", suffix: "\n" };
    const change = { at: reveal, pov: { mode: "first_person", entity: "e_cui" }, worldAsOf: start };
    const shadow = { id: "shadow", note: "作者计划", plantedAt: start, dueAt: reveal, resolvedAt: reveal };
    const fact = {
      id: "f_letter", slot: "sender", text: "老崔收到了信。", validFrom: start, readerFrom: reveal,
      knowledge: { learned: [{ who: "e_cui", at: reveal }], commonFrom: reveal }, source,
    };
    const privateFact = { ...fact, id: "f_private", readerFrom: null, source: "author", validTo: reveal };
    const invalid = [
      { ...fact, id: "f_reader", readerFrom: undefined },
      { ...fact, id: "f_source", source: { chapter, quote: 3 } },
      { ...fact, id: "f_knowledge", knowledge: { commonFrom: start } },
      { ...fact, id: "f_at", knowledge: { learned: [{ who: "e_cui", at: { chapter, edge: "middle" } }] } },
      { ...fact, id: "f_validTo", validTo: null },
      { ...fact, id: "f_dupe" }, { ...fact, id: "f_dupe", text: "同 ID 的另一条记载" },
    ];
    fs.mkdirSync(path.join(bookDir, "manuscript", "v_1"), { recursive: true });
    fs.mkdirSync(path.join(bookDir, "codex"));
    fs.writeFileSync(path.join(bookDir, "outline.yaml"), JSON.stringify({
      format: "zhibi-book", formatVersion: 1, id: "book_letter", title: "家书", volumes: [{ id: "v_1", title: "卷" }],
      foreshadows: [shadow, { ...shadow, id: "other", dueAt: true }],
    }));
    fs.writeFileSync(path.join(bookDir, "manuscript", "v_1", "letter.md"), [
      "---", "id: ch_letter", "title: 家书", "order: 1", `worldAsOf: ${JSON.stringify(start)}`,
      `povChanges: ${JSON.stringify([change, { ...change, at: { ...reveal, chapter: "other" } }])}`,
      "---", "家书送到。", "老崔把信纸折了两次。", "",
    ].join("\r\n"));
    fs.writeFileSync(path.join(bookDir, "manuscript", "v_1", "broken.md"),
      "---\nid: ch_broken\ntitle: 仍可浏览\norder: 2\nworldAsOf: now\n---\n可读正文");
    fs.writeFileSync(path.join(bookDir, "codex", "e_cui.yaml"), JSON.stringify({
      id: "e_cui", name: "老崔", facts: [{ ...fact, privateNote: "不通过类型输出" }, privateFact, ...invalid],
    }));
    fs.writeFileSync(path.join(bookDir, "styles.yaml"), JSON.stringify({
      profiles: [{ id: "s_plain", name: "白描", examples: [source, { ...source, prefix: 123 }] }],
    }));
    const before = captureBookSnapshot(bookDir);
    const repo = mountV1Book(bookDir);
    const list = repo.list();
    expect(list.book.foreshadows).toEqual([shadow]);
    expect(list.styles.profiles[0]?.examples).toEqual([source]);
    expect(list.diagnostics).toContainEqual(expect.objectContaining({
      diagnosticPath: "outline.yaml", code: "INVALID_FORESHADOW", field: "foreshadows[1].dueAt", protectedNote: shadow.note,
    }));
    expect(list.diagnostics).toContainEqual(expect.objectContaining({
      diagnosticPath: "styles.yaml", code: "INVALID_STYLE_EXAMPLE", field: "profiles[0].examples[1]",
    }));
    expect(repo.read({ diagnosticPath: "outline.yaml" }).kind).toBe("diagnostic_file");
    expect(repo.read({ id: chapter })).toMatchObject({
      kind: "chapter", worldAsOf: start, povChanges: [change],
      diagnostics: [{ code: "INVALID_POV_CHANGE", field: "povChanges[1].at", chapterId: chapter }],
    });
    expect(repo.read({ id: "ch_broken" })).toMatchObject({
      kind: "chapter", body: "可读正文", worldAsOf: null, povChanges: [],
      diagnostics: [{ code: "INVALID_WORLD_AS_OF", field: "worldAsOf" }],
    });
    const doc = repo.read({ id: "e_cui" });
    if (doc.kind !== "entity") throw new Error("须保留有效的实体身份");
    expect(doc.facts).toEqual([fact, privateFact]);
    expect(doc.diagnostics).toEqual(list.diagnostics.filter((diag) => diag.code === "INVALID_FACT"));
    expect(doc.diagnostics.map((diag) => diag.field)).toEqual([
      "facts[2].readerFrom", "facts[3].source", "facts[4].knowledge.learned", "facts[5].knowledge.learned[0].at",
      "facts[6].validTo", "facts[7].id", "facts[8].id",
    ]);
    expect(doc.diagnostics[0]?.evidence).toEqual({ source, text: fact.text, slot: fact.slot });
    expect(doc.diagnostics[1]?.evidence).toEqual({ readerFrom: reveal, text: fact.text, slot: fact.slot });
    expect(captureBookSnapshot(bookDir)).toEqual(before);
  });

  it("工作区端口门禁：校验已路由的 find，拒绝 run/cancel 与旧 v4 协议帧", async () => {
    const root = makeTempRoot();
    const bookDir = path.join(root, "port-book");
    createNewBook({ bookDir, title: "端口门禁书" });

    const repo = mountV1Book(bookDir);
    const channel = new MessageChannel();
    const rejected: string[] = [];

    const server = serveWorkspacePort(wrapNodePort(channel.port1), repo, {
      onRejectedFrame: ({ methodOrKind }) => rejected.push(methodOrKind),
    });
    const client = connectWorkspacePort(wrapNodePort(channel.port2));

    const listing = await client.list();
    expect(listing.book.title).toBe("端口门禁书");

    // 未配置恢复区：写入类方法不再属于未知方法，而是明确返回能力不可用
    const saveProbe = await client.sendRawProbe(
      {
        type: "workspace_req",
        reqId: "p_save",
        method: "save",
        params: {
          mountId: repo.mountId,
          chapterId: "ch_probe",
          saveId: "s_probe_1",
          editSeq: 1,
          expectedFileHash: "0".repeat(64),
          target: {
            rawText: "---\nid: ch_probe\norder: 1\ntitle: 探针\n---\n",
            hasBom: false,
          },
        },
      },
      "p_save",
    );
    expect(saveProbe.type === "workspace_err" && saveProbe.code).toBe("SAVE_UNAVAILABLE");

    const createProbe = await client.sendRawProbe(
      {
        type: "workspace_req",
        reqId: "p_create",
        method: "createChapter",
        params: {
          mountId: repo.mountId,
          saveId: "s_probe_2",
          editSeq: 1,
          volumeId: "v_1",
          title: "探针新章",
        },
      },
      "p_create",
    );
    expect(createProbe.type === "workspace_err" && createProbe.code).toBe("SAVE_UNAVAILABLE");

    const recoverProbe = await client.sendRawProbe(
      {
        type: "workspace_req",
        reqId: "p_recover",
        method: "recover",
        params: { saveId: "s_probe_1" },
      },
      "p_recover",
    );
    expect(recoverProbe.type === "workspace_err" && recoverProbe.code).toBe("SAVE_UNAVAILABLE");

    const listRecoveriesProbe = await client.sendRawProbe(
      { type: "workspace_req", reqId: "p_list_recoveries", method: "listRecoveries" },
      "p_list_recoveries",
    );
    expect(
      listRecoveriesProbe.type === "workspace_ok" && Array.isArray(listRecoveriesProbe.result),
    ).toBe(true);

    expect(await client.find({ kind: "status" })).toMatchObject({ progress: { state: "unavailable" }, hits: [] });
    for (const [i, params] of [
      { query: "旧形状" },
      { kind: "text", query: "原句", path: "/outside.md" },
      { kind: "lastMention", entityId: "e_cui", cutoff: { chapterId: "ch_probe", fileHashHex: "0".repeat(64), offsetU16: -1 } },
    ].entries()) {
      const reqId = `p_find_invalid_${i}`;
      expect(await client.sendRawProbe({ type: "workspace_req", reqId, method: "find", params }, reqId))
        .toMatchObject({ type: "workspace_err", code: "INVALID_FIND_REQUEST" });
    }

    for (const forbiddenMethod of ["run", "cancel"]) {
      const resp = await client.sendRawProbe(
        { type: "workspace_req", reqId: `p_${forbiddenMethod}`, method: forbiddenMethod },
        `p_${forbiddenMethod}`,
      );
      expect(resp.type).toBe("workspace_err");
      if (resp.type === "workspace_err") {
        expect(resp.code).toBe("UNSUPPORTED_METHOD");
      }
    }

    const legacyRpcResp = await client.sendRawProbe(
      { kind: "rpc_call", reqId: "legacy_1", facet: "drafts", method: "sync", args: [] },
      "legacy_1",
    );
    expect(legacyRpcResp.type === "workspace_err" && legacyRpcResp.code).toBe("UNSUPPORTED_METHOD");

    const legacyRunResp = await client.sendRawProbe(
      { kind: "run_start", runId: "legacy_run_1", input: {} },
      "legacy_run_1",
    );
    expect(legacyRunResp.type === "workspace_err" && legacyRunResp.code).toBe("UNSUPPORTED_METHOD");

    expect(rejected).toEqual(["find", "find", "find", "run", "cancel", "legacy:rpc_call", "legacy:run_start"]);

    client.dispose();
    server.close();
    channel.port1.close();
    channel.port2.close();
  });
});
