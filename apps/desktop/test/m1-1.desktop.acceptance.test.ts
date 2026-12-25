import { spawn } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import type { DesktopShellState } from "../src/shared/shell-contract.js";
import { parseCompatibleBaseUrl } from "../src/main/profile-policy.js";
import { ProfileStore } from "../src/main/profile-store.js";
import {
  desktopEvidence, desktopRoot, repoRoot, electronBin, mainEntry, mainTripwireEntry, LSOF_BIN,
  launchDesktopWindow as launchWindow, ensureLauncherPanelOpen, readNdjson, sleep,
  type DesktopHarness, type LaunchDesktopOptions, type ObservationRecord, type TripwireEvent,
} from "./support/desktop-harness.js";

const evidenceDir = desktopEvidence("m1-1-desktop-acceptance");

// 探针与正向对照入口（仅测试使用，不属于产品装配）
const controlMainEntry = path.join(desktopRoot, "test/support/control-main.mjs");
const controlUtilityEntry = path.join(desktopRoot, "test/support/control-utility.mjs");
const engineKernelEntry = path.join(repoRoot, "packages/zhibi-engine/dist/workspace-kernel.js");
const utilityRealEntry = path.join(desktopRoot, "dist/utility/engine-entry.js");
const allowedChannels = [
  "zhibi:configure-profile", "zhibi:export-draft", "zhibi:get-state", "zhibi:leave-reply", "zhibi:list-recent",
  "zhibi:open-book", "zhibi:pick-directory",
];

/** 旧内核 / SQLite / pi-ai 及其原生依赖的识别模式 */
const LEGACY_MODULE_PATTERN = /better-sqlite3|pi-ai|zhibi-engine|workspace-kernel|jieba/i;

interface TreeSnapshotEntry {
  readonly kind: "dir" | "file" | "symlink";
  readonly sha256?: string;
  readonly linkTarget?: string;
  readonly ino: string;
  readonly size: string;
  readonly mtimeNs: string;
  readonly ctimeNs: string;
}

/**
 * 宪章 §6 原件快照与纳秒级同字节重写检测：
 * 比较书根内完整相对路径集合与每个普通文件的原始字节 SHA-256，
 * 仅排除 `.git` 元数据与 `.zhibi/cache/`，`.gitignore` 纳入比较，越界链接只记录链接自身；
 * 同时记录目录与文件的 (ino, size, mtimeNs, ctimeNs) 以捕获任何原地覆盖或 tmp+rename 同字节重写。
 */
function captureBookTreeSnapshot(bookDir: string): Record<string, TreeSnapshotEntry> {
  const out: Record<string, TreeSnapshotEntry> = {};
  const rootStat = fs.lstatSync(bookDir, { bigint: true });
  out["."] = {
    kind: "dir",
    ino: rootStat.ino.toString(),
    size: rootStat.size.toString(),
    mtimeNs: rootStat.mtimeNs.toString(),
    ctimeNs: rootStat.ctimeNs.toString(),
  };

  function walk(dir: string, relPrefix: string): void {
    const entries = fs.readdirSync(dir).sort();
    for (const name of entries) {
      const rel = relPrefix ? `${relPrefix}/${name}` : name;
      if (rel === ".git" || rel.startsWith(".git/")) continue;
      if (rel === ".zhibi/cache" || rel.startsWith(".zhibi/cache/")) continue;

      const full = path.join(dir, name);
      const lstat = fs.lstatSync(full, { bigint: true });

      if (lstat.isSymbolicLink()) {
        out[rel] = {
          kind: "symlink",
          linkTarget: fs.readlinkSync(full),
          ino: lstat.ino.toString(),
          size: lstat.size.toString(),
          mtimeNs: lstat.mtimeNs.toString(),
          ctimeNs: lstat.ctimeNs.toString(),
        };
      } else if (lstat.isDirectory()) {
        out[rel] = {
          kind: "dir",
          ino: lstat.ino.toString(),
          size: lstat.size.toString(),
          mtimeNs: lstat.mtimeNs.toString(),
          ctimeNs: lstat.ctimeNs.toString(),
        };
        walk(full, rel);
      } else if (lstat.isFile()) {
        const bytes = fs.readFileSync(full);
        out[rel] = {
          kind: "file",
          sha256: crypto.createHash("sha256").update(bytes).digest("hex"),
          ino: lstat.ino.toString(),
          size: lstat.size.toString(),
          mtimeNs: lstat.mtimeNs.toString(),
          ctimeNs: lstat.ctimeNs.toString(),
        };
      }
    }
  }

  walk(bookDir, "");
  return out;
}

function startWriteWatcher(bookDir: string): {
  events: Array<{ eventType: string; filename: string | null }>;
  close: () => void;
} {
  const events: Array<{ eventType: string; filename: string | null }> = [];
  const watcher = fs.watch(bookDir, { recursive: true }, (eventType, filename) => {
    const normalized = filename ? filename.replace(/\\/g, "/") : null;
    if (normalized && (normalized === ".git" || normalized.startsWith(".git/"))) return;
    events.push({ eventType, filename: normalized });
  });
  return {
    events,
    close: () => watcher.close(),
  };
}

/**
 * 将路径归一为真实路径（最近存在祖先的真实路径 + 剩余片段）。
 * macOS 的 /var 是指向 /private/var 的符号链接，同一目录会出现词法与真实两种写法；
 * 探针记录的是 utility 实际传入的原始字符串，因此比较前必须归一。
 */
function normalizeToRealPath(target: string): string {
  const abs = path.resolve(target);
  const trailing: string[] = [];
  let cursor = abs;
  while (true) {
    try {
      const real = fs.realpathSync.native(cursor);
      return trailing.length === 0 ? real : path.join(real, ...trailing.reverse());
    } catch {
      const parent = path.dirname(cursor);
      if (parent === cursor) return abs;
      trailing.push(path.basename(cursor));
      cursor = parent;
    }
  }
}

/** 等待空书完成端口交付与 client.list()：确认状态栏与工作区标题一致且面板已自动收起 */
async function waitForEmptyBookMounted(
  app: DesktopHarness,
  title: string,
  label: string,
): Promise<void> {
  await app.waitFor(async () => {
    const ready = await app.evalJs<boolean>(
      `(() => {
        const pill = document.querySelector('[data-testid="session-status-pill"]')?.textContent ?? "";
        const stageHeading = document.querySelector('[data-testid="mounted-empty-stage"] h1')?.textContent ?? "";
        const launcher = document.querySelector('[data-testid="launcher-panel"]');
        return pill.includes(${JSON.stringify(title)}) && stageHeading === ${JSON.stringify(title)} && !launcher;
      })()`,
    );
    return ready ? true : null;
  }, label);
}

interface LegacyExecutionProbe {
  /** 旧内核 / SQLite / pi-ai / 原生模块被加载的证据 */
  readonly legacyModules: readonly string[];
  /** 旧库 state.db（含 WAL/SHM）被打开文件或读取内容的证据；仅 lstat/stat 的存在性探测不算连接 */
  readonly legacyDbFiles: readonly string[];
  /** utility 发生的全部写操作（含仅 fd 的写入） */
  readonly writeCalls: readonly string[];
  /** 写操作中以绝对路径形式出现的参数，用于核对写入目标范围 */
  readonly writeTargets: readonly string[];
}

/** 仅探测路径存在性、不打开文件内容的 fs API：诊断识别旧库标记必须用它们，不算建立连接 */
const EXISTENCE_ONLY_APIS = new Set([
  "statSync",
  "lstatSync",
  "existsSync",
  "accessSync",
  "realpathSync",
  "readlinkSync",
  "readdirSync",
  "opendirSync",
  "promises.stat",
  "promises.lstat",
  "promises.readdir",
  "promises.realpath",
  "promises.readlink",
]);

function analyzeUtilityTripwire(events: readonly TripwireEvent[]): LegacyExecutionProbe {
  const legacyModules: string[] = [];
  const legacyDbFiles: string[] = [];
  const writeCalls: string[] = [];
  const writeTargets: string[] = [];

  for (const e of events) {
    if (e.kind === "require") {
      const request = String(e.request);
      if (LEGACY_MODULE_PATTERN.test(request)) legacyModules.push(`require ${request}`);
      continue;
    }
    if (e.kind === "dlopen") {
      const filename = String(e.filename);
      if (LEGACY_MODULE_PATTERN.test(filename) || filename.endsWith(".node")) {
        legacyModules.push(`dlopen ${filename}`);
      }
      continue;
    }
    if (e.kind === "esm_resolve") {
      const haystack = `${String(e.specifier)} ${String(e.url)}`;
      if (LEGACY_MODULE_PATTERN.test(haystack)) legacyModules.push(`esm ${String(e.url)}`);
      continue;
    }
    if (e.kind === "fs_call") {
      const api = String(e.api);
      const paths = (e.args as unknown[]).filter((a): a is string => typeof a === "string");
      if (!EXISTENCE_ONLY_APIS.has(api) && paths.some((p) => /state\.db(-wal|-shm)?$/.test(p))) {
        legacyDbFiles.push(`${api} ${paths.join(" ")}`);
      }
      if (e.write === true) {
        writeCalls.push(`${api} ${paths.join(" ")}`);
        writeTargets.push(...paths.filter((p) => path.isAbsolute(p)));
      }
    }
  }

  return { legacyModules, legacyDbFiles, writeCalls, writeTargets };
}

/** 外部 lsof 观测中属于旧能力持有的文件描述符 */
function findLegacyOpenFiles(openFiles: readonly string[]): string[] {
  return openFiles.filter(
    (f) => /state\.db(-wal|-shm)?$/.test(f) || /better-sqlite3.*\.node$/.test(f) || /jieba.*\.node$/.test(f),
  );
}

const activeHarnesses: DesktopHarness[] = [];
const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

async function launchDesktopWindow(opts: Omit<LaunchDesktopOptions, "evidenceDir">): Promise<DesktopHarness> {
  const app = await launchWindow({ ...opts, evidenceDir });
  activeHarnesses.push(app);
  return app;
}

const acceptanceEvidenceSummary: Record<string, unknown> = {};

/** 准备一个真实 SQLite 旧库，供正向对照连接（不能拿任意字节伪造，否则 sqlite 会报 SQLITE_NOTADB） */
function createRealLegacySqliteDb(dbPath: string): void {
  const requireFromEngine = createRequire(
    path.join(repoRoot, "packages/zhibi-engine/package.json"),
  );
  const Database = requireFromEngine("better-sqlite3") as new (
    file: string,
    opts?: { fileMustExist?: boolean },
  ) => { exec(sql: string): void; close(): void };
  fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  const db = new Database(dbPath);
  db.exec("CREATE TABLE IF NOT EXISTS legacy_meta (k TEXT PRIMARY KEY, v TEXT)");
  db.exec("INSERT OR REPLACE INTO legacy_meta (k, v) VALUES ('schema', 'v4')");
  db.close();
}

/**
 * 探针正向对照：用与正式验收完全相同的探针启动一个故意违反全部禁止项的控制夹具，
 * 证明探针与 lsof 确实能捕获旧 IPC 注册、safeStorage 加解密、旧内核/SQLite/pi-ai 加载、
 * 旧库 fd 与 utility 写入。探针为空只有在本次对照成立后才可作为「未发生」的证据。
 */
async function runProbePositiveControl(): Promise<{
  mainProbe: TripwireEvent[];
  utilityProbe: TripwireEvent[];
  controlLsof: { pid: number; openFiles: string[] };
  scratchWritten: boolean;
}> {
  const tmp = makeTempDir("zhibi-probe-control-");
  const mainReport = path.join(tmp, "main.ndjson");
  const utilityReport = path.join(tmp, "utility.ndjson");
  const lsofFile = path.join(tmp, "lsof.json");
  fs.writeFileSync(mainReport, "", "utf8");
  fs.writeFileSync(utilityReport, "", "utf8");

  const legacyDbPath = path.join(tmp, "control-book/.zhibi/state.db");
  const scratchPath = path.join(tmp, "control-book/.zhibi/legacy-write.txt");
  createRealLegacySqliteDb(legacyDbPath);

  const piAiEntry = path.join(
    repoRoot,
    "packages/zhibi-engine/node_modules/@earendil-works/pi-ai/dist/index.js",
  );
  if (!fs.existsSync(piAiEntry)) {
    throw new Error(`正向对照缺少 pi-ai 入口：${piAiEntry}`);
  }
  if (!fs.existsSync(engineKernelEntry)) {
    throw new Error(`正向对照缺少旧内核产物：${engineKernelEntry}`);
  }

  const child = spawn(
    electronBin,
    [mainTripwireEntry, `--user-data-dir=${path.join(tmp, "userData")}`, "--remote-debugging-port=0"],
    {
      cwd: desktopRoot,
      env: {
        ...process.env,
        NO_PROXY: "127.0.0.1,localhost",
        no_proxy: "127.0.0.1,localhost",
        ZHIBI_TEST_TRIPWIRE_FILE: mainReport,
        ZHIBI_TEST_UTILITY_TRIPWIRE_FILE: utilityReport,
        // 正向对照仍须穿过调用探针，但不访问操作系统钥匙串。
        ZHIBI_TEST_SYNTHETIC_STORAGE: "1",
        ZHIBI_TEST_MAIN_ENTRY: controlMainEntry,
        ZHIBI_TEST_UTILITY_ENTRY: controlUtilityEntry,
        ZHIBI_TEST_CONTROL_LEGACY_DB: legacyDbPath,
        ZHIBI_TEST_CONTROL_SCRATCH: scratchPath,
        ZHIBI_TEST_CONTROL_LSOF_FILE: lsofFile,
        ZHIBI_TEST_CONTROL_KERNEL_ENTRY: engineKernelEntry,
        ZHIBI_TEST_CONTROL_PI_AI_ENTRY: piAiEntry,
      },
      stdio: ["ignore", "pipe", "pipe"],
    },
  );

  let stderrLog = "";
  child.stderr.on("data", (buf: Buffer) => {
    stderrLog += buf.toString();
  });

  const deadline = Date.now() + 90_000;
  while (!fs.existsSync(lsofFile)) {
    if (child.exitCode !== null) {
      throw new Error(`正向对照提前退出 (code=${child.exitCode}): ${stderrLog}`);
    }
    if (Date.now() > deadline) {
      child.kill("SIGKILL");
      throw new Error(`正向对照超时未产出 lsof 证据: ${stderrLog}`);
    }
    await sleep(150);
  }

  // 控制夹具在 lsof 采样后会自行 app.exit(0)，这里只需等它收尾
  const exitDeadline = Date.now() + 15_000;
  while (child.exitCode === null && Date.now() < exitDeadline) {
    await sleep(100);
  }
  if (child.exitCode === null) {
    child.kill("SIGKILL");
  }

  const controlLsof = JSON.parse(fs.readFileSync(lsofFile, "utf8")) as {
    pid: number;
    openFiles: string[];
  };

  return {
    mainProbe: readNdjson<TripwireEvent>(mainReport),
    utilityProbe: readNdjson<TripwireEvent>(utilityReport),
    controlLsof,
    scratchWritten: fs.existsSync(scratchPath),
  };
}

beforeAll(() => {
  if (!fs.existsSync(mainEntry)) {
    throw new Error(`桌面构建产物缺失，请先运行 pnpm --filter @zhibi/desktop build (${mainEntry})`);
  }
  if (!fs.existsSync(LSOF_BIN)) {
    throw new Error(`验收依赖外部 lsof 观测 utility 文件描述符，但 ${LSOF_BIN} 不存在`);
  }
  fs.mkdirSync(evidenceDir, { recursive: true });
});

afterEach(async () => {
  while (activeHarnesses.length > 0) {
    const h = activeHarnesses.pop()!;
    await h.close();
  }
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    fs.rmSync(dir, { recursive: true, force: true });
  }
  if (Object.keys(acceptanceEvidenceSummary).length === 0) return;
  fs.writeFileSync(
    path.join(evidenceDir, "acceptance-report.json"),
    JSON.stringify(acceptanceEvidenceSummary, null, 2),
    "utf8",
  );
});

describe("受信档案离线边界", () => {
  it("只接收公网 HTTPS API 根，不接受凭据、查询参数、片段或本机地址", () => {
    for (const url of [
      "http://gateway.example/v1", "https://user@gateway.example", "https://@gateway.example", "https://gateway.example/?",
      "https://gateway.example/v1#", "https://gateway.example/chat/completions/", "https://localhost", "https://foo.local",
      "https://internal", "https://127.1", "https://2130706433", "https://0x7f000001", "https://10.3.2.1",
      "https://100.64.0.1", "https://169.254.169.254", "https://192.168.1.1", "https://172.16.1.1",
      "https://[::1]", "https://[::ffff:7f00:1]", "https://[fd00::1]", "https://[fe80::1]",
    ]) expect(parseCompatibleBaseUrl(url), url).toBeNull();
    const parsed = parseCompatibleBaseUrl("https://Gateway.Example:8443/service/v1/")!;
    expect(parsed.origin).toBe("https://gateway.example:8443");
    expect(parsed.pathname).toBe("/service/v1");
  });

  it("重开后仍按档案 ID 成对取回；禁用弱后端且拒绝错配密文", () => {
    const root = makeTempDir("zhibi-isolated-profiles-");
    let encrypted = 0;
    let decrypted = 0;
    const storage = {
      isEncryptionAvailable: () => true,
      getSelectedStorageBackend: () => "gnome_libsecret" as const,
      encryptString(text: string) { encrypted++; return Buffer.from(text).reverse(); },
      decryptString(buffer: Buffer) { decrypted++; return Buffer.from(buffer).reverse().toString("utf8"); },
    };
    const first = { kind: "openai", model: "gpt-6.2-sol", baseUrl: "https://api.openai.com/v1", apiKey: crypto.randomUUID(),
      contextWindow: 32000, maxOutputTokens: 4096, reasoningEffort: "max" };
    const second = { ...first, kind: "compatible", model: "test-B", baseUrl: "https://gateway.example/v1", apiKey: crypto.randomUUID(),
      reasoningEffort: undefined };
    const store = new ProfileStore(root, storage, "darwin");
    expect(store.add({ ...first, baseUrl: second.baseUrl }).ok).toBe(false);
    expect(store.add({ ...second, reasoningEffort: "max" }).ok).toBe(false);
    expect(store.add({ ...second, maxOutputTokens: 32000 }).ok).toBe(false);
    expect(store.add(first).ok).toBe(true);
    expect(store.add(second).ok).toBe(true);
    const reopened = new ProfileStore(root, storage, "darwin");
    expect(reopened.list()).toEqual([
      { id: "compatible-1", kind: "compatible", configured: true, displayName: "兼容网关 1" },
      { id: "openai-1", kind: "openai", configured: true, displayName: "OpenAI 1" },
    ]);
    expect(reopened.resolve("../openai-1").profile).toBeNull();
    const vault = path.join(root, "model-profiles-v1");
    const a = path.join(vault, "openai-1.enc");
    const b = path.join(vault, "compatible-1.enc");
    expect(fs.readFileSync(a).includes(first.apiKey)).toBe(false);
    expect(fs.readFileSync(b).includes(second.apiKey)).toBe(false);
    for (const backend of ["unknown", "basic_text"] as const) {
      const weak = new ProfileStore(root, { ...storage, getSelectedStorageBackend: () => backend }, "linux");
      expect(weak.add(first).ok).toBe(false);
      expect(weak.resolve("openai-1").profile).toBeNull();
      expect(weak.list().find((p) => p.id === "openai-1")!.configured).toBe(false);
    }
    const unavailable = new ProfileStore(root, { ...storage, isEncryptionAvailable: () => false }, "win32");
    expect(unavailable.add(first).ok).toBe(false);
    expect(unavailable.resolve("openai-1").profile).toBeNull();
    expect(new ProfileStore(root, storage, "freebsd").add(first).ok).toBe(false);
    expect(encrypted).toBe(2);
    expect(decrypted).toBe(0);
    for (const [id, intended] of [["openai-1", first], ["compatible-1", second]] as const) {
      const profile = reopened.resolve(id).profile!;
      expect(profile.id).toBe(id);
      expect(profile.model).toBe(intended.model);
      expect(profile.baseUrl).toBe(intended.baseUrl);
      expect(profile.reasoningEffort).toBe(intended.reasoningEffort);
      expect(profile.apiKey === intended.apiKey).toBe(true);
    }
    fs.copyFileSync(a, b);
    const mismatched = reopened.resolve("compatible-1");
    expect(mismatched.profile === null && mismatched.statusChanged).toBe(true);
    expect(reopened.add(first).ok).toBe(true);
    expect(reopened.list().filter((p) => p.kind === "openai").map((p) => p.id)).toEqual(["openai-1", "openai-2"]);
  });
});

describe("M1.1 真实 Electron 桌面窗口四项验收", () => {
  it("探针正向对照：同一套探针必须能捕获旧 IPC、safeStorage、旧内核/SQLite/pi-ai、旧库 fd 与写入", async () => {
    const control = await runProbePositiveControl();

    // Main 探针必须捕获到旧特权通道注册与 safeStorage 加解密
    const channels = control.mainProbe
      .filter((e) => e.kind === "ipc_register")
      .map((e) => String(e.channel));
    expect(channels).toContain("zhibi:legacy:upsert-model-profile");
    expect(channels).toContain("zhibi:legacy:delete-api-key");
    expect(control.mainProbe.some((event) => event.kind === "synthetic_storage_installed")).toBe(true);
    const safeStorageMethods = control.mainProbe
      .filter((e) => e.kind === "safe_storage_call")
      .map((e) => String(e.method));
    expect(safeStorageMethods).toContain("encryptString");
    expect(safeStorageMethods).toContain("decryptStringAsync");

    // Main 探针必须捕获到 utility fork，且原始请求入口就是控制夹具
    const forks = control.mainProbe.filter((e) => e.kind === "utility_fork");
    expect(forks.length).toBe(1);
    expect(forks[0]!.requestedEntry).toBe(controlUtilityEntry);

    // Utility 探针必须捕获到旧内核/SQLite/pi-ai 加载、旧库读取与写入
    const utilProbe = analyzeUtilityTripwire(control.utilityProbe);
    expect(utilProbe.legacyModules.some((m) => m.includes("better-sqlite3"))).toBe(true);
    expect(utilProbe.legacyModules.some((m) => m.includes("workspace-kernel"))).toBe(true);
    expect(utilProbe.legacyModules.some((m) => m.includes("pi-ai"))).toBe(true);
    expect(utilProbe.legacyModules.some((m) => m.startsWith("dlopen "))).toBe(true);
    // 旧库内容读取必须被探针捕获（若仅靠 lsof，这项就没有 fs 层证据）
    expect(utilProbe.legacyDbFiles.some((f) => f.startsWith("readFileSync "))).toBe(true);
    expect(utilProbe.writeCalls.length).toBeGreaterThan(0);
    expect(control.scratchWritten).toBe(true);

    // 外部 lsof 必须能看到旧库 fd 与 better-sqlite3 原生模块
    const legacyFds = findLegacyOpenFiles(control.controlLsof.openFiles);
    expect(legacyFds.some((f) => /state\.db$/.test(f))).toBe(true);
    expect(legacyFds.some((f) => /better-sqlite3.*\.node$/.test(f))).toBe(true);

    acceptanceEvidenceSummary.probePositiveControl = {
      passed: true,
      mainProbeCapturedLegacyChannels: channels.filter((c) => c.includes("legacy")),
      mainProbeCapturedSafeStorage: [...new Set(safeStorageMethods)].sort(),
      utilityProbeLegacyModuleLoads: utilProbe.legacyModules.length,
      utilityProbeWriteCalls: utilProbe.writeCalls.length,
      lsofLegacyOpenFileDescriptors: legacyFds,
      controlUtilityPid: control.controlLsof.pid,
    };
  }, 150_000);

  it("验收 1：新建准入与重开（保全 Git 元数据，零写入拒绝散稿、旧库和无效 Git 指针）", async () => {
    const tmp = makeTempDir("zhibi-acc1-");
    const userDataDir = path.join(tmp, "userData");
    const obsFile = path.join(tmp, "obs-1.jsonl");
    const dialogFile = path.join(tmp, "dialog-1.json");

    const nonExistentBook = path.join(tmp, "new-nonexistent");
    const emptyBook = path.join(tmp, "new-empty");
    fs.mkdirSync(emptyBook);

    const gitPrepopulatedBook = path.join(tmp, "new-git-kept");
    fs.mkdirSync(path.join(gitPrepopulatedBook, ".git"), { recursive: true });
    const gitHeadPath = path.join(gitPrepopulatedBook, ".git", "HEAD");
    fs.writeFileSync(gitHeadPath, "ref: refs/heads/main\n");
    const gitignoreRawBytes = Buffer.from("# 原始作者忽略规则\r\n.zhibi/cache/\r\n*.swp\r\n", "utf8");
    const dsStoreRawBytes = Buffer.from([0x00, 0x00, 0x00, 0x01, 0x42, 0x75, 0x64, 0x31]);
    fs.writeFileSync(path.join(gitPrepopulatedBook, ".gitignore"), gitignoreRawBytes);
    fs.writeFileSync(path.join(gitPrepopulatedBook, ".DS_Store"), dsStoreRawBytes);
    const relativeGitBook = path.join(tmp, "relative-git-pointer");
    const absoluteGitBook = path.join(tmp, "absolute-git-pointer");
    const absoluteGitTarget = path.join(tmp, "absent git metadata", "worktree checkout");
    fs.mkdirSync(relativeGitBook);
    fs.mkdirSync(absoluteGitBook);
    fs.writeFileSync(path.join(relativeGitBook, ".git"), "gitdir: ../absent git metadata/worktree checkout\r\n");
    fs.writeFileSync(path.join(absoluteGitBook, ".git"), `gitdir: ${absoluteGitTarget}`);
    const allowedBooks = [
      [nonExistentBook, "北境新篇"],
      [emptyBook, "空谷新卷"],
      [gitPrepopulatedBook, "携库新书"],
      [relativeGitBook, "相对指针新书"],
      [absoluteGitBook, "绝对指针新书"],
    ] as const;

    // 通用快照排除 .git，单独读取这些元数据用于逐字节与同字节重写比对。
    const metadataFiles = [
      ["gitHead", gitHeadPath],
      ["gitignore", path.join(gitPrepopulatedBook, ".gitignore")],
      ["dsStore", path.join(gitPrepopulatedBook, ".DS_Store")],
      ["relativeGitPointer", path.join(relativeGitBook, ".git")],
      ["absoluteGitPointer", path.join(absoluteGitBook, ".git")],
    ] as const;
    const readMetadata = () => metadataFiles.map(([name, file]) => {
      const { ino, ctimeNs } = fs.lstatSync(file, { bigint: true });
      return { name, bytes: fs.readFileSync(file), ino, ctimeNs };
    });
    const metadataBefore = readMetadata();

    // 必须拒绝且零写入的新建目标
    const looseMdDir = path.join(tmp, "reject-loose-md");
    fs.mkdirSync(looseMdDir);
    fs.writeFileSync(path.join(looseMdDir, "第一章.md"), "手写散稿正文");
    const looseMdBefore = captureBookTreeSnapshot(looseMdDir);

    const hiddenDraftDir = path.join(tmp, "reject-hidden-draft");
    fs.mkdirSync(hiddenDraftDir);
    fs.writeFileSync(path.join(hiddenDraftDir, ".draft.md"), "隐藏散稿");
    const hiddenDraftBefore = captureBookTreeSnapshot(hiddenDraftDir);

    const legacyDbDir = path.join(tmp, "reject-legacy-db");
    fs.mkdirSync(path.join(legacyDbDir, ".zhibi"), { recursive: true });
    fs.writeFileSync(path.join(legacyDbDir, ".zhibi", "state.db"), "legacy-bytes");
    const legacyDbBefore = captureBookTreeSnapshot(legacyDbDir);

    const rejectedGitFiles = ([
      ["reject-fake-git", "随手记下的一段普通文本\n"],
      ["reject-empty-git-pointer", "gitdir:   \r\n"],
    ] as const).map(([name, contents]) => {
      const dir = path.join(tmp, name);
      fs.mkdirSync(dir);
      const file = path.join(dir, ".git");
      fs.writeFileSync(file, contents);
      return {
        dir,
        file,
        bytes: fs.readFileSync(file),
        stat: fs.lstatSync(file, { bigint: true }),
        snapshot: captureBookTreeSnapshot(dir),
      };
    });

    // 在同一个真实窗口先验证拒绝，再验证允许的新建。
    const app1 = await launchDesktopWindow({
      userDataDir,
      observationFile: obsFile,
      dialogQueueFile: dialogFile,
    });

    const rejectedTargets = [];
    for (const [rejDir, expectedEntry, beforeSnap] of [
      [looseMdDir, "第一章.md", looseMdBefore],
      [hiddenDraftDir, ".draft.md", hiddenDraftBefore],
      [legacyDbDir, ".zhibi", legacyDbBefore],
      ...rejectedGitFiles.map(({ dir, snapshot }) => [dir, ".git", snapshot] as const),
    ] as const) {
      await app1.setInputValue("book-dir-input", rejDir);
      await app1.setInputValue("new-book-title-input", "不应创建");
      await app1.clickTestId("create-new-btn");
      const rejection = await app1.waitFor(async () => app1.readObservations().find(
        (o) => o.event === "create_book_rejected" && o.bookDir === rejDir,
      ), `观察新建拒绝 ${rejDir}`);
      expect(rejection.code).toBe("disallowed_existing_entries");
      expect(rejection.offendingEntries).toEqual([expectedEntry]);
      const errText = await app1.waitFor(
        () => app1.getTextByTestId("action-error-banner"),
        `新建拒绝提示 (${expectedEntry})`,
      );
      expect(errText).toContain(expectedEntry);
      const outlineExists = fs.existsSync(path.join(rejDir, "outline.yaml"));
      expect(outlineExists).toBe(false);
      expect(captureBookTreeSnapshot(rejDir)).toEqual(beforeSnap);
      rejectedTargets.push({
        directory: path.basename(rejDir),
        code: rejection.code,
        offendingEntries: rejection.offendingEntries,
        outlineExists,
      });
    }
    const rejectedGitFilesPreserved = rejectedGitFiles.map(({ dir, file, bytes, stat }) => {
      const afterBytes = fs.readFileSync(file);
      const afterStat = fs.lstatSync(file, { bigint: true });
      expect(afterBytes).toEqual(bytes);
      expect(afterStat.ino).toBe(stat.ino);
      expect(afterStat.ctimeNs).toBe(stat.ctimeNs);
      return { directory: path.basename(dir), sha256: crypto.createHash("sha256").update(afterBytes).digest("hex") };
    });
    const rejectedUtilityWrites = analyzeUtilityTripwire(app1.readUtilityTripwire()).writeCalls.length;
    expect(rejectedUtilityWrites).toBe(0);

    type MountedSession = Extract<DesktopShellState["session"], { kind: "mounted" | "reconnecting" }>;
    const readCreatedSession = (app: DesktopHarness) => app.evalJs<MountedSession>(
      "window.zhibiShell.getState().then(state => state.session)",
    );
    const createdBookIds = new Map<string, string>();
    for (const [allowDir, title] of allowedBooks) {
      await ensureLauncherPanelOpen(app1);
      await app1.setInputValue("book-dir-input", allowDir);
      await app1.setInputValue("new-book-title-input", title);
      await app1.clickTestId("create-new-btn");
      await waitForEmptyBookMounted(app1, title, `新建并挂载 ${title}`);
      const session = await readCreatedSession(app1);
      expect(session).toMatchObject({ kind: "mounted", bookDir: allowDir, title, bookId: expect.any(String) });
      createdBookIds.set(allowDir, session.bookId);
    }
    expect(readMetadata()).toEqual(metadataBefore);
    expect(fs.existsSync(absoluteGitTarget)).toBe(false);

    await app1.close();

    // 关闭窗口后以相同 userData 启动新窗口，逐本重开。
    const obsFile2 = path.join(tmp, "obs-1-reopen.jsonl");
    const app2 = await launchDesktopWindow({
      userDataDir,
      observationFile: obsFile2,
      dialogQueueFile: dialogFile,
    });

    const reopenedTitles = [];
    for (const [allowDir, title] of allowedBooks) {
      await ensureLauncherPanelOpen(app2);
      await app2.setInputValue("book-dir-input", allowDir);
      await app2.clickTestId("open-existing-btn");
      await waitForEmptyBookMounted(app2, title, `重开 ${title}`);
      const session = await readCreatedSession(app2);
      expect(session).toMatchObject({ kind: "mounted", bookDir: allowDir, title });
      expect(session.bookId).toBe(createdBookIds.get(allowDir));
      reopenedTitles.push(session.title);
    }
    const metadataAfter = readMetadata();
    expect(metadataAfter).toEqual(metadataBefore);
    expect(fs.existsSync(absoluteGitTarget)).toBe(false);
    const preservedMetadataSha256 = Object.fromEntries(metadataAfter.map(({ name, bytes }) => [
      name, crypto.createHash("sha256").update(bytes).digest("hex"),
    ]));

    acceptanceEvidenceSummary.acceptance1 = {
      passed: true,
      createdAndReopened: reopenedTitles,
      preservedGitignoreSha256: preservedMetadataSha256.gitignore,
      preservedMetadataSha256,
      rejectedTargets,
      rejectedGitFilesPreserved,
      rejectedUtilityWrites,
    };
  });

  it("验收 2：首屏零挂载、A→B→A 保全原件、切书失败保留 A、只读诊断与真实 utility 重连", async () => {
    const tmp = makeTempDir("zhibi-acc2-");
    const userDataDir = path.join(tmp, "userData");
    const obsFile = path.join(tmp, "obs-2.jsonl");
    const dialogFile = path.join(tmp, "dialog-2.json");

    // 构造克隆书 A：UTF-8 BOM、CRLF、YAML 注释与未知字段、缺省 styles.yaml、含 .gitignore 与 .git
    const bookA = path.join(tmp, "clone-book-a");
    fs.mkdirSync(path.join(bookA, ".git"), { recursive: true });
    fs.writeFileSync(path.join(bookA, ".git", "HEAD"), "ref: refs/heads/main\n");
    fs.writeFileSync(path.join(bookA, ".gitignore"), ".zhibi/cache/\n");
    fs.mkdirSync(path.join(bookA, "manuscript", "v_north"), { recursive: true });
    fs.mkdirSync(path.join(bookA, "manuscript", "v_south"), { recursive: true });
    fs.mkdirSync(path.join(bookA, "codex"), { recursive: true });

    const bom = Buffer.from([0xef, 0xbb, 0xbf]);
    fs.writeFileSync(
      path.join(bookA, "outline.yaml"),
      [
        "# 克隆书 A 根清单注释",
        "format: zhibi-book",
        "formatVersion: 1",
        "id: book_fengxue",
        "title: 北境风雪",
        "unknownOutlineKey: keep-intact",
        "volumes:",
        "  - {id: v_north, title: 北境, customNote: vol1}",
        "  - {id: v_south, title: 江南}",
        "foreshadows: []",
        "",
      ].join("\r\n"),
    );

    fs.writeFileSync(
      path.join(bookA, "manuscript", "v_north", "茶寮.md"),
      Buffer.concat([
        bom,
        Buffer.from(
          [
            "---",
            "# 第一章注释",
            "id: ch_inn",
            "order: 100",
            "title: 茶寮",
            "pov: {mode: third_limited, entity: e_cui}",
            "authorCustomTag: snow-night",
            "---",
            "风雪压低了茶寮的草檐。",
            "老崔往铜壶里添了一瓢沸水。",
            "",
          ].join("\r\n"),
          "utf8",
        ),
      ]),
    );
    fs.writeFileSync(
      path.join(bookA, "manuscript", "v_north", "家书.md"),
      Buffer.concat([
        bom,
        Buffer.from(
          [
            "---",
            "id: ch_letter",
            "order: 200",
            "title: 家书",
            "pov: {mode: third_limited, entity: e_cui}",
            "---",
            "家书写明，崔掌柜是副统领的弟弟。",
            "老崔折起信纸。",
            "",
          ].join("\r\n"),
          "utf8",
        ),
      ]),
    );
    fs.writeFileSync(
      path.join(bookA, "manuscript", "v_south", "渡江.md"),
      "---\nid: ch_river\norder: 100\ntitle: 渡江\npov: {mode: third_limited, entity: e_luchen}\n---\n江南春雨湿透了船篷。\n",
    );

    fs.writeFileSync(
      path.join(bookA, "codex", "e_cui.yaml"),
      Buffer.concat([
        bom,
        Buffer.from(
          [
            "# 崔掌柜设定注释",
            "id: e_cui",
            "kind: character",
            "name: 崔掌柜",
            "aliases: [老崔]",
            "customFaction: 北镇抚司旧部",
            "facts:",
            "  - id: f_cui_kinship",
            "    slot: kinship_deputy",
            "    text: 崔掌柜是副统领的弟弟。",
            "    validFrom: {chapter: ch_inn, edge: start}",
            "    readerFrom: {chapter: ch_letter, edge: end}",
            "",
          ].join("\r\n"),
          "utf8",
        ),
      ]),
    );
    fs.writeFileSync(
      path.join(bookA, "codex", "e_luchen.yaml"),
      "id: e_luchen\nkind: character\nname: 陆沉\naliases: [陆七]\nfacts: []\n",
    );

    // 构造克隆书 B
    const bookB = path.join(tmp, "clone-book-b");
    fs.mkdirSync(path.join(bookB, "manuscript", "v_one"), { recursive: true });
    fs.mkdirSync(path.join(bookB, "codex"), { recursive: true });
    fs.writeFileSync(path.join(bookB, ".gitignore"), ".zhibi/cache/\n");
    fs.writeFileSync(
      path.join(bookB, "outline.yaml"),
      "format: zhibi-book\nformatVersion: 1\nid: book_jianyu\ntitle: 剑雨孤城\nvolumes:\n  - {id: v_one, title: 孤城}\nforeshadows: []\n",
    );
    fs.writeFileSync(
      path.join(bookB, "manuscript", "v_one", "城门.md"),
      "---\nid: ch_gate\norder: 100\ntitle: 城门\n---\n暮色里城门缓缓合拢。\n",
    );
    fs.writeFileSync(
      path.join(bookB, "codex", "e_city.yaml"),
      "id: e_city\nkind: location\nname: 白帝孤城\naliases: []\nfacts: []\n",
    );

    // 预置 userData 最近书记录，验证冷启动只查壳状态、零挂载请求、零端口交付
    fs.mkdirSync(userDataDir, { recursive: true });
    fs.writeFileSync(
      path.join(userDataDir, "shell-config.json"),
      JSON.stringify(
        {
          recentBooks: [
            { bookDir: bookA, title: "北境风雪", lastOpenedAt: Date.now() - 5000 },
            { bookDir: bookB, title: "剑雨孤城", lastOpenedAt: Date.now() - 10_000 },
          ],
        },
        null,
        2,
      ),
      "utf8",
    );

    // 固定容纳派生缓存的目录项，继续逐项比较其余目录和作者文件的原始快照。
    fs.mkdirSync(path.join(bookA, ".zhibi/cache"), { recursive: true });
    fs.mkdirSync(path.join(bookB, ".zhibi/cache"), { recursive: true });
    const snapABefore = captureBookTreeSnapshot(bookA);
    const snapBBefore = captureBookTreeSnapshot(bookB);
    const watcherA = startWriteWatcher(bookA);
    const watcherB = startWriteWatcher(bookB);

    const app = await launchDesktopWindow({
      userDataDir,
      observationFile: obsFile,
      dialogQueueFile: dialogFile,
      switchTimeoutControlDir: path.join(tmp, "switch-timeout-control"),
      switchTimeoutBookDir: bookB,
    });
    await app.evalJs(`
      window.__observedWorkspacePorts = [];
      window.addEventListener("message", (ev) => {
        if (ev.source === window && ev.data?.type === "zhibi:workspace-port-transfer" && ev.ports[0]) {
          window.__observedWorkspacePorts.push(ev.ports[0]);
        }
      });
    `);
    const readPortDeliveries = () => app.evalJs<number>("window.__observedWorkspacePorts.length");
    const readSession = async () =>
      (await app.evalJs<DesktopShellState>("window.zhibiShell.getState()")).session;
    const clickRecent = async (bookDir: string) => {
      await ensureLauncherPanelOpen(app);
      const selector = `[data-testid="recent-book-item"][data-book-dir=${JSON.stringify(bookDir)}]`;
      await app.waitFor(() => app.evalJs<boolean>(`(() => {
        const button = document.querySelector(${JSON.stringify(selector)});
        if (!button || button.disabled) return false;
        button.click();
        return true;
      })()`), `打开最近书库 ${bookDir}`);
    };
    const openByPath = async (bookDir: string) => {
      await ensureLauncherPanelOpen(app);
      await app.setInputValue("book-dir-input", bookDir);
      await app.clickTestId("open-existing-btn");
    };
    const waitForFirstChapterA = (label: string) => app.waitFor(async () => {
      const body = await app.getTextByTestId("chapter-body");
      return body && body.includes("风雪压低了茶寮的草檐") ? body : null;
    }, label);
    let portProbeSequence = 0;
    const listOnObservedPort = (index: number) => app.evalJs<string | null>(`new Promise((resolve) => {
      const port = window.__observedWorkspacePorts[${index}];
      const reqId = "acc2_list_${++portProbeSequence}";
      const receive = (ev) => {
        if (ev.data?.reqId !== reqId) return;
        clearTimeout(timer);
        port.removeEventListener("message", receive);
        resolve(ev.data.type === "workspace_ok" ? ev.data.result.book.id : ev.data.code);
      };
      const timer = setTimeout(() => {
        port.removeEventListener("message", receive);
        resolve(null);
      }, 1000);
      port.addEventListener("message", receive);
      port.postMessage({ type: "workspace_req", reqId, method: "list" });
    })`);

    // 1) 首屏核对：有最近书列表，但处于 idle，mountRequestCount === 0，portDeliveryCount === 0
    await sleep(300);
    const coldObs = app.readObservations();
    const stateEvents = coldObs.filter((o) => o.event === "shell_get_state");
    expect(stateEvents.length).toBeGreaterThanOrEqual(1);
    expect(coldObs.every((o) => o.mountRequestCount === 0 && o.portDeliveryCount === 0)).toBe(
      true,
    );
    expect(coldObs.some((o) => o.event === "utility_spawned")).toBe(false);
    // 外部探针佐证：冷启动阶段 Main 确实没有 fork 任何 utility 进程
    const coldMainProbe = app.readMainTripwire();
    expect(coldMainProbe.filter((e) => e.kind === "utility_fork")).toEqual([]);
    expect(await app.getTextByTestId("session-status-pill")).toBe("未打开书库");
    const recentCount = await app.evalJs<number>(
      `document.querySelectorAll('[data-testid="recent-book-item"]').length`,
    );
    expect(recentCount).toBe(2);
    const shotCold = await app.captureScreenshot("01-cold-start-zero-mount.png");

    // 2) 从最近书打开克隆书 A，先读首章
    await clickRecent(bookA);
    await waitForFirstChapterA("打开书 A 首章茶寮");

    // 验证章节阅读顺序与 BOM/CRLF 识别、缺省 styles.yaml 提示
    const orderedChapterIds = await app.evalJs<string[]>(
      `Array.from(document.querySelectorAll('[data-chapter-id]')).map(el => el.getAttribute('data-chapter-id'))`,
    );
    expect(orderedChapterIds).toEqual(["ch_inn", "ch_letter", "ch_river"]);
    expect(await app.getTextByTestId("doc-encoding")).toBe("UTF-8 BOM · CRLF");
    expect(await app.getTextByTestId("styles-summary-footer")).toContain("未配置 styles.yaml");
    const shotChapterA = await app.captureScreenshot("02-book-a-chapter-reader.png");
    expect(await listOnObservedPort(0)).toBe("book_fengxue");

    await app.clickTestId("chapter-item-ch_river");
    await app.waitFor(async () => {
      const body = await app.getTextByTestId("chapter-body");
      return body && body.includes("江南春雨湿透了船篷") ? body : null;
    }, "浏览书 A 第二卷渡江");

    // 浏览实体设定 Codex（验证事实与保留注释/未知字段的原始 YAML）
    await app.clickTestId("nav-entities");
    await app.clickTestId("entity-item-e_cui");
    await app.clickTestId("entity-yaml-toggle");
    const rawEntityYaml = await app.waitFor(
      () => app.getTextByTestId("entity-raw-yaml"),
      "查看实体崔掌柜设定",
    );
    expect(rawEntityYaml).toContain("# 崔掌柜设定注释");
    expect(rawEntityYaml).toContain("customFaction: 北镇抚司旧部");
    expect(await app.getTextByTestId("entity-facts")).toContain("崔掌柜是副统领的弟弟");
    expect(await app.getTextByTestId("entity-fact-needs-review")).toContain("待复核");
    const shotCodexA = await app.captureScreenshot("03-book-a-codex-entity.png");

    // 3) 切到有效的书 B，浏览后重开 A。
    const portsBeforeValidSwitch = await readPortDeliveries();
    await clickRecent(bookB);
    const bodyInValidB = await app.waitFor(async () => {
      const body = await app.getTextByTestId("chapter-body");
      return body && body.includes("暮色里城门缓缓合拢") ? body : null;
    }, "切换到书 B");
    const validBPortDeliveries = (await readPortDeliveries()) - portsBeforeValidSwitch;
    expect(validBPortDeliveries).toBe(1);
    const oldAListAfterValidB = await listOnObservedPort(portsBeforeValidSwitch - 1);
    expect(oldAListAfterValidB).toBeNull();
    await app.clickTestId("entity-item-e_city");
    await app.waitFor(async () => {
      const name = await app.getTextByTestId("entity-name");
      return name === "白帝孤城" ? name : null;
    }, "查看书 B 实体设定");

    await clickRecent(bookA);
    await waitForFirstChapterA("重开书 A");

    await sleep(150);
    watcherA.close();
    watcherB.close();

    // 分开核对派生索引事件与作者原件。原件仍比较路径、字节和 inode/ctime。
    expect(captureBookTreeSnapshot(bookA)).toEqual(snapABefore);
    expect(captureBookTreeSnapshot(bookB)).toEqual(snapBBefore);
    const cacheFile = path.join(".zhibi", "cache", "index.sqlite");
    const authorEventsA = watcherA.events.filter(({ filename }) => filename !== cacheFile);
    const authorEventsB = watcherB.events.filter(({ filename }) => filename !== cacheFile);
    expect(authorEventsA).toEqual([]);
    expect(authorEventsB).toEqual([]);
    expect(fs.statSync(path.join(bookA, cacheFile)).isFile()).toBe(true);
    expect(fs.statSync(path.join(bookB, cacheFile)).isFile()).toBe(true);
    expect(fs.existsSync(path.join(bookA, "styles.yaml"))).toBe(false);
    expect(fs.readdirSync(path.join(bookA, ".zhibi"))).toEqual(["cache"]);

    // 外部探针佐证：Main 实际 fork 的 utility 入口必须是真实产物，且全程只 fork 过真实产物
    const mountMainProbe = app.readMainTripwire();
    const forkEvents = mountMainProbe.filter((e) => e.kind === "utility_fork");
    expect(forkEvents.length).toBeGreaterThan(0);
    for (const fork of forkEvents) {
      expect(fork.requestedEntry).toBe(utilityRealEntry);
      expect(fork.serviceName).toBe("Zhibi Book Workspace Utility");
    }
    // Main 只注册了当前切片允许的窗口通道，未调用任何 safeStorage 加解密。
    const registeredChannels = mountMainProbe
      .filter((e) => e.kind === "ipc_register")
      .map((e) => String(e.channel))
      .sort();
    expect(registeredChannels).toEqual(allowedChannels);
    expect(mountMainProbe.filter((e) => e.kind === "safe_storage_call")).toEqual([]);

    // 外部 lsof + utility 探针：A→B→A 浏览期间旧内核/SQLite/pi-ai 未加载、旧库未被打开、无写入
    const browseUtility = app.sampleUtilityOpenFiles();
    const browseProbe = analyzeUtilityTripwire(browseUtility.tripwireEvents);
    expect(browseProbe.legacyModules).toEqual([]);
    expect(browseProbe.legacyDbFiles).toEqual([]);
    expect(findLegacyOpenFiles(browseUtility.openFiles)).toEqual([]);
    expect(browseProbe.writeCalls).toEqual([]);

    // 4) 纯浏览观测结束后移走 B。此后用新快照区分夹具移动与应用写入。
    const movedBookB = path.join(tmp, "moved-clone-book-b");
    fs.renameSync(bookB, movedBookB);
    const movedBBefore = captureBookTreeSnapshot(movedBookB);
    const sessionBeforeFailedSwitch = await readSession();
    const portsBeforeFailedSwitch = await readPortDeliveries();
    expect(sessionBeforeFailedSwitch).toMatchObject({ kind: "mounted", bookDir: bookA });
    const chapterBeforeFailedSwitch = await app.getTextByTestId("doc-id");
    expect(chapterBeforeFailedSwitch).toBe("ch_inn");

    await clickRecent(bookB);
    const failedSwitchError = await app.waitFor(
      () => app.getTextByTestId("action-error-banner"),
      "打开已移走的最近书 B 时显示错误",
    );
    expect(failedSwitchError).toBe(`书库目录不存在：${bookB}`);
    const sessionAfterFailedSwitch = await readSession();
    expect(sessionAfterFailedSwitch).toEqual(sessionBeforeFailedSwitch);
    expect(await app.getTextByTestId("doc-id")).toBe(chapterBeforeFailedSwitch);

    await app.clickTestId("nav-chapters");
    await app.clickTestId("chapter-item-ch_letter");
    const bodyAfterFailedSwitch = await app.waitFor(async () => {
      const body = await app.getTextByTestId("chapter-body");
      return body && body.includes("家书写明，崔掌柜是副统领的弟弟") ? body : null;
    }, "切书失败后通过 A 的活端口读出此前未预览的家书");
    expect(bodyAfterFailedSwitch).toBe("家书写明，崔掌柜是副统领的弟弟。\n老崔折起信纸。\n");
    const chapterAfterFailedSwitch = await app.getTextByTestId("doc-id");
    expect(chapterAfterFailedSwitch).toBe("ch_letter");
    const failedSwitchPortDeliveries = (await readPortDeliveries()) - portsBeforeFailedSwitch;
    expect(failedSwitchPortDeliveries).toBe(0);
    expect(fs.existsSync(bookB)).toBe(false);
    expect(captureBookTreeSnapshot(movedBookB)).toEqual(movedBBefore);
    expect(captureBookTreeSnapshot(bookA)).toEqual(snapABefore);
    const shotFailedSwitch = await app.captureScreenshot("06-failed-switch-keeps-book-a.png");
    fs.renameSync(movedBookB, bookB);

    // 专项回归：有效 B 的请求跨过 Main 的 15 秒超时期限，再放行迟到回执。
    // 探针只扣住这一次真实回包，不替换真实 Main、utility 或窗口。
    const timeoutControlDir = path.join(tmp, "switch-timeout-control");
    const timeoutHoldFile = path.join(timeoutControlDir, "hold.json");
    const timeoutReleaseFile = path.join(timeoutControlDir, "release.json");
    fs.mkdirSync(timeoutControlDir, { recursive: true });
    const timeoutSessionBefore = await readSession();
    const timeoutPortsBefore = await readPortDeliveries();
    expect(timeoutSessionBefore).toMatchObject({ kind: "mounted", bookDir: bookA });
    fs.writeFileSync(timeoutHoldFile, JSON.stringify({ hold: true }), "utf8");
    await clickRecent(bookB);
    const intercepted = await app.waitFor(
      () => app.readMainTripwire().find((event) => event.kind === "switch_timeout_gate" && event.state === "intercepted"),
      "测试侧探针捕获将跨过超时期限的有效 B 请求",
    );
    const held = await app.waitFor(
      () => app.readMainTripwire().find((event) => event.kind === "switch_timeout_gate" && event.state === "held"),
      "真实 utility 已挂载 B，但回执被测试侧扣住",
    );
    expect(held.reqId).toBe(intercepted.reqId);
    const timeoutError = await app.waitFor(
      () => app.getTextByTestId("action-error-banner"),
      "有效 B 超过 Main 的 15 秒期限后窗口报告失败",
      25_000,
    );
    expect(timeoutError).toBe("等待 utilityProcess 打开书库超时");
    const timeoutFailureObs = app.readObservations().find(
      (o) => o.event === "workspace_open_failed" && o.bookDir === bookB && o.message === timeoutError,
    );
    expect(timeoutFailureObs).toMatchObject({ isReconnect: false });
    expect(Number(timeoutFailureObs!.ts)).toBeGreaterThan(Number(held.ts));
    expect(await readSession()).toEqual(timeoutSessionBefore);
    expect(await readPortDeliveries()).toBe(timeoutPortsBefore);
    fs.writeFileSync(timeoutReleaseFile, JSON.stringify({ reqId: held.reqId }), "utf8");
    const released = await app.waitFor(
      () => app.readMainTripwire().find((event) => event.kind === "switch_timeout_gate" && event.state === "released"),
      "放行迟到的 B 回执",
    );
    expect(Number(released.ts)).toBeGreaterThan(Number(timeoutFailureObs!.ts));
    await sleep(250);
    const timeoutSessionAfter = await readSession();
    expect(timeoutSessionAfter).toEqual(timeoutSessionBefore);
    expect(await app.getTextByTestId("doc-id")).toBe(chapterAfterFailedSwitch);

    await app.clickTestId("chapter-item-ch_river");
    const bodyAfterLateReply = await app.waitFor(async () => {
      const body = await app.getTextByTestId("chapter-body");
      return body && body.includes("江南春雨湿透了船篷") ? body : null;
    }, "放行迟到的 B 回执后仍从 A 原端口读取另一章");
    expect(bodyAfterLateReply).toBe("江南春雨湿透了船篷。\n");
    const chapterAfterLateReply = await app.getTextByTestId("doc-id");
    expect(chapterAfterLateReply).toBe("ch_river");
    const timeoutPortDeliveries = (await readPortDeliveries()) - timeoutPortsBefore;
    expect(timeoutPortDeliveries).toBe(0);

    await clickRecent(bookB);
    const bodyAfterExplicitBReopen = await app.waitFor(async () => {
      const body = await app.getTextByTestId("chapter-body");
      return body && body.includes("暮色里城门缓缓合拢") ? body : null;
    }, "作者显式重新打开有效 B 成功");
    const explicitBReopenSession = await readSession();
    expect(explicitBReopenSession).toMatchObject({ kind: "mounted", bookDir: bookB, bookId: "book_jianyu" });
    const explicitBReopenPortDeliveries = (await readPortDeliveries()) - timeoutPortsBefore;
    expect(explicitBReopenPortDeliveries).toBe(1);
    expect(bodyAfterExplicitBReopen).toBe("暮色里城门缓缓合拢。\n");
    await clickRecent(bookA);
    await waitForFirstChapterA("超时回归后重开 A");

    // 5) B 的坏清单切入只读诊断并撤销 A。每次先写好夹具，再记录磁盘基线。
    const validBOutline = fs.readFileSync(path.join(bookB, "outline.yaml"), "utf8");
    const foreshadowsDiagnostics = [];
    for (const [variant, dir, field] of [
      ["missing", bookB, ""],
      ["null", path.join(tmp, "null-foreshadows"), "foreshadows: null\n"],
      ["mapping", path.join(tmp, "mapping-foreshadows"), "foreshadows: {id: f1}\n"],
    ] as const) {
      if (variant !== "missing") {
        await clickRecent(bookA);
        await waitForFirstChapterA("从坏清单诊断返回 A");
      }
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.join(dir, "outline.yaml"), validBOutline.replace("foreshadows: []\n", field));
      const before = captureBookTreeSnapshot(dir);
      const portsBefore = await readPortDeliveries();
      expect(await listOnObservedPort(portsBefore - 1)).toBe("book_fengxue");

      await openByPath(dir);
      const diagnosticPath = await app.waitFor(async () => {
        const text = await app.getTextByTestId("dir-diagnostic-path");
        return text === `${dir} → outline.yaml` ? text : null;
      }, `窗口诊断 foreshadows ${variant}`);
      const code = await app.getTextByTestId("dir-diagnostic-code");
      const portDeliveries = (await readPortDeliveries()) - portsBefore;
      expect(code).toBe("corrupt_outline");
      expect(portDeliveries).toBe(0);
      expect(await app.getTextByTestId("chapter-body")).toBeNull();
      expect(await readSession()).toMatchObject({
        kind: "diagnostic", bookDir: dir, diagnostic: { code, targetRelPath: "outline.yaml" },
      });
      expect(captureBookTreeSnapshot(dir)).toEqual(before);
      const oldPortListReply = await listOnObservedPort(portsBefore - 1);
      expect(oldPortListReply).toBeNull();
      foreshadowsDiagnostics.push({ variant, code, diagnosticPath, portDeliveries, oldPortListReply });
    }

    // 同一本 B 带旧库标记时，旧库诊断优先于缺失的 foreshadows。
    await clickRecent(bookA);
    await waitForFirstChapterA("从坏清单诊断返回 A");
    const portsBeforeLegacyB = await readPortDeliveries();
    expect(await listOnObservedPort(portsBeforeLegacyB - 1)).toBe("book_fengxue");
    fs.mkdirSync(path.join(bookB, ".zhibi"), { recursive: true });
    fs.writeFileSync(path.join(bookB, ".zhibi", "state.db"), "");
    fs.writeFileSync(path.join(bookB, ".zhibi", "state.db-wal"), "wal-bytes");
    fs.writeFileSync(path.join(bookB, ".zhibi", "state.db-shm"), "shm-bytes");
    const legacyBBefore = captureBookTreeSnapshot(bookB);
    await clickRecent(bookB);
    const legacyBPath = await app.waitFor(async () => {
      const text = await app.getTextByTestId("dir-diagnostic-path");
      return text === `${bookB} → .zhibi/state.db` ? text : null;
    }, "从 A 切换到 B 的旧库诊断");
    const legacyBCode = await app.getTextByTestId("dir-diagnostic-code");
    const legacyBPortDeliveries = (await readPortDeliveries()) - portsBeforeLegacyB;
    const oldAListAfterLegacyB = await listOnObservedPort(portsBeforeLegacyB - 1);
    expect(legacyBCode).toBe("legacy_db_v1_conflict");
    expect(legacyBPortDeliveries).toBe(0);
    expect(oldAListAfterLegacyB).toBeNull();
    expect(await app.getTextByTestId("chapter-body")).toBeNull();
    expect(captureBookTreeSnapshot(bookB)).toEqual(legacyBBefore);
    expect(captureBookTreeSnapshot(bookA)).toEqual(snapABefore);

    // 6) 终止真实 utility，验证有效目录重新挂载、目录丢失后退回空闲。
    await clickRecent(bookA);
    await waitForFirstChapterA("从旧库诊断返回 A");
    const liveSessionBeforeReconnect = await readSession();
    const livePortsBeforeReconnect = await readPortDeliveries();
    const validReconnectOldPid = app.sampleUtilityOpenFiles().pid;
    process.kill(validReconnectOldPid, "SIGKILL");
    const livePortsAfterReconnect = await app.waitFor(async () => {
      const deliveries = await readPortDeliveries();
      return deliveries > livePortsBeforeReconnect ? deliveries : null;
    }, "重连有效书重新交付工作区端口");
    expect(livePortsAfterReconnect - livePortsBeforeReconnect).toBe(1);
    const liveSessionAfterReconnect = await readSession();
    expect(liveSessionAfterReconnect).toMatchObject({ kind: "mounted", bookDir: bookA });
    expect(liveSessionAfterReconnect).not.toEqual(liveSessionBeforeReconnect);
    await waitForFirstChapterA("重连有效书仍能读取首章");
    expect(await listOnObservedPort(livePortsAfterReconnect - 1)).toBe("book_fengxue");
    const validReconnectNewPid = app.sampleUtilityOpenFiles().pid;
    expect(validReconnectNewPid).not.toBe(validReconnectOldPid);
    expect(captureBookTreeSnapshot(bookA)).toEqual(snapABefore);

    const movedBookA = path.join(tmp, "moved-clone-book-a");
    fs.renameSync(bookA, movedBookA);
    const movedABefore = captureBookTreeSnapshot(movedBookA);
    process.kill(validReconnectNewPid, "SIGKILL");
    const failedReconnect = await app.waitFor(async () => app.readObservations().find(
      (o) => o.event === "workspace_open_failed" && o.isReconnect === true && o.bookDir === bookA,
    ), "重连重新识别后报告目录不存在");
    expect(failedReconnect.message).toBe(`书库目录不存在：${bookA}`);
    const failedReconnectState = await readSession();
    expect(failedReconnectState).toEqual({ kind: "idle" });
    const failedReconnectStatus = await app.getTextByTestId("session-status-pill");
    expect(failedReconnectStatus).toBe("未打开书库");
    expect(await app.getTextByTestId("chapter-body")).toBeNull();
    const failedReconnectPortDeliveries = (await readPortDeliveries()) - livePortsAfterReconnect;
    expect(failedReconnectPortDeliveries).toBe(0);
    expect(fs.existsSync(bookA)).toBe(false);
    expect(captureBookTreeSnapshot(movedBookA)).toEqual(movedABefore);

    // 7) 恢复夹具，打开 A 后加入空的旧库标记，再取基线并终止真实 utility。
    fs.renameSync(movedBookA, bookA);
    await clickRecent(bookA);
    await waitForFirstChapterA("目录恢复后显式重开 A");
    fs.mkdirSync(path.join(bookA, ".zhibi"), { recursive: true });
    fs.writeFileSync(path.join(bookA, ".zhibi", "state.db"), "");
    const snapAMixedBaseline = captureBookTreeSnapshot(bookA);
    const portsBeforeMixedReconnect = await readPortDeliveries();
    const realUtilityPid = app.sampleUtilityOpenFiles().pid;
    process.kill(realUtilityPid, "SIGKILL");

    const diagCodeAfterKill = await app.waitFor(
      () => app.getTextByTestId("dir-diagnostic-code"),
      "utility 终止后自动重连并进入混合目录冲突只读诊断",
    );
    expect(diagCodeAfterKill).toBe("legacy_db_v1_conflict");
    expect(await app.getTextByTestId("dir-diagnostic-title")).toContain("并存");
    expect(await app.getTextByTestId("chapter-body")).toBeNull();
    const mixedReconnectPortDeliveries = (await readPortDeliveries()) - portsBeforeMixedReconnect;
    expect(mixedReconnectPortDeliveries).toBe(0);
    expect(captureBookTreeSnapshot(bookA)).toEqual(snapAMixedBaseline);
    const shotReconnectDiag = await app.captureScreenshot("04-reconnect-mixed-db-diagnostic.png");

    // 8) 逐例打开 §2.1 其余各类只读诊断目录并核对原件与 WAL 旁文件保全
    const diagCases: Array<{
      name: string;
      expectedCode: string;
      setup: (dir: string) => void;
    }> = [
      {
        name: "pure-legacy-db-with-wal",
        expectedCode: "legacy_state_db",
        setup: (dir) => {
          fs.mkdirSync(path.join(dir, ".zhibi"), { recursive: true });
          fs.writeFileSync(path.join(dir, ".zhibi", "state.db"), "sqlite-v4-bytes");
          fs.writeFileSync(path.join(dir, ".zhibi", "state.db-wal"), "uncheckpointed-wal-bytes");
          fs.writeFileSync(path.join(dir, ".zhibi", "state.db-shm"), "shm-header-bytes");
        },
      },
      {
        name: "v4-projection-without-db",
        expectedCode: "suspected_v4_projection",
        setup: (dir) => {
          fs.writeFileSync(
            path.join(dir, "outline.yaml"),
            "book:\n  id: b_old\n  title: 旧投影\nvolumes: []\nchapters: []\n",
          );
        },
      },
      {
        name: "missing-outline-with-md",
        expectedCode: "missing_outline",
        setup: (dir) => {
          fs.mkdirSync(path.join(dir, "manuscript", "v_1"), { recursive: true });
          fs.writeFileSync(
            path.join(dir, "manuscript", "v_1", "合法章.md"),
            "---\nid: ch_1\norder: 100\ntitle: 孤立合法章\n---\n虽有章头但缺根清单。\n",
          );
        },
      },
      {
        name: "corrupt-outline",
        expectedCode: "corrupt_outline",
        setup: (dir) => {
          fs.writeFileSync(
            path.join(dir, "outline.yaml"),
            "format: zhibi-book\nformatVersion: 1\nid: [broken\n",
          );
        },
      },
      {
        name: "unknown-version",
        expectedCode: "unknown_format_or_version",
        setup: (dir) => {
          fs.writeFileSync(
            path.join(dir, "outline.yaml"),
            "format: zhibi-book\nformatVersion: 2\nid: b_v2\ntitle: 未知版本\nvolumes: []\n",
          );
        },
      },
      {
        name: "duplicate-volume-id",
        expectedCode: "invalid_book_or_volume_identity",
        setup: (dir) => {
          fs.writeFileSync(
            path.join(dir, "outline.yaml"),
            "format: zhibi-book\nformatVersion: 1\nid: b_dupvol\ntitle: 重卷书\nvolumes:\n  - {id: v_dup, title: 卷一}\n  - {id: v_dup, title: 卷二}\n",
          );
        },
      },
      {
        name: "unrecognized-nonempty",
        expectedCode: "unrecognized_directory",
        setup: (dir) => {
          fs.writeFileSync(path.join(dir, "random-note.txt"), "随便写的笔记");
        },
      },
    ];

    const verifiedDiagnosticCodes = [diagCodeAfterKill];
    const portsBeforeOtherDiagnostics = await readPortDeliveries();
    for (const item of diagCases) {
      const caseDir = path.join(tmp, item.name);
      fs.mkdirSync(caseDir, { recursive: true });
      item.setup(caseDir);
      const beforeCaseSnap = captureBookTreeSnapshot(caseDir);
      await openByPath(caseDir);

      const code = await app.waitFor(async () => {
        const value = await app.getTextByTestId("dir-diagnostic-code");
        return value === item.expectedCode ? value : null;
      }, `诊断目录 ${item.name} -> ${item.expectedCode}`);
      expect(captureBookTreeSnapshot(caseDir)).toEqual(beforeCaseSnap);
      verifiedDiagnosticCodes.push(code);
    }
    expect(await readPortDeliveries()).toBe(portsBeforeOtherDiagnostics);

    // 全部诊断用例（含带真实 WAL/SHM 旁文件的旧库）跑完后，用外部 lsof + 探针核对：
    // 旧库连接从未建立、旧内核/SQLite/pi-ai 从未加载、utility 从未写入
    const finalUtility = app.sampleUtilityOpenFiles();
    const finalProbe = analyzeUtilityTripwire(finalUtility.tripwireEvents);
    expect(finalProbe.legacyModules).toEqual([]);
    expect(finalProbe.legacyDbFiles).toEqual([]);
    expect(findLegacyOpenFiles(finalUtility.openFiles)).toEqual([]);
    // 打开与浏览是纯只读路径：utility 不得产生任何写入
    expect(finalProbe.writeCalls).toEqual([]);

    const finalMainProbe = app.readMainTripwire();

    acceptanceEvidenceSummary.acceptance2 = {
      passed: true,
      coldStartMountRequests: Math.max(
        0,
        ...coldObs.map((o) => Number(o.mountRequestCount ?? 0)),
      ),
      coldStartPortDeliveries: Math.max(
        0,
        ...coldObs.map((o) => Number(o.portDeliveryCount ?? 0)),
      ),
      coldStartUtilityForks: coldMainProbe.filter((e) => e.kind === "utility_fork").length,
      cloneBookWriteEventsA: authorEventsA.length,
      cloneBookWriteEventsB: authorEventsB.length,
      cloneBookCacheEventsA: watcherA.events.length - authorEventsA.length,
      cloneBookCacheEventsB: watcherB.events.length - authorEventsB.length,
      failedSwitch: {
        error: failedSwitchError,
        sessionBefore: sessionBeforeFailedSwitch,
        sessionAfter: sessionAfterFailedSwitch,
        chapterBefore: chapterBeforeFailedSwitch,
        chapterAfter: chapterAfterFailedSwitch,
        bodyAfter: bodyAfterFailedSwitch,
        portDeliveries: failedSwitchPortDeliveries,
      },
      validBookSwitchTimeout: {
        error: timeoutError,
        requestInterceptedAt: intercepted.ts,
        utilityReplyHeldAt: held.ts,
        timeoutFailureAt: timeoutFailureObs!.ts,
        lateReplyReleasedAt: released.ts,
        sessionBefore: timeoutSessionBefore,
        sessionAfterLateReply: timeoutSessionAfter,
        chapterAfterLateReply,
        bodyAfterLateReply,
        failedSwitchPortDeliveries: timeoutPortDeliveries,
        explicitBReopenSession,
        explicitBReopenPortDeliveries,
        bodyAfterExplicitBReopen,
      },
      validSwitch: {
        bodyInB: bodyInValidB,
        portDeliveries: validBPortDeliveries,
        oldPortListReply: oldAListAfterValidB,
      },
      foreshadowsDiagnostics,
      legacySwitch: {
        code: legacyBCode,
        diagnosticPath: legacyBPath,
        portDeliveries: legacyBPortDeliveries,
        oldPortListReply: oldAListAfterLegacyB,
      },
      validReconnect: {
        oldUtilityPid: validReconnectOldPid,
        newUtilityPid: validReconnectNewPid,
        sessionBefore: liveSessionBeforeReconnect,
        sessionAfter: liveSessionAfterReconnect,
        portDeliveries: livePortsAfterReconnect - livePortsBeforeReconnect,
      },
      failedReconnect: {
        error: failedReconnect.message,
        session: failedReconnectState,
        statusText: failedReconnectStatus,
        portDeliveries: failedReconnectPortDeliveries,
      },
      killedRealUtilityPid: realUtilityPid,
      reconnectDiagnosticCode: diagCodeAfterKill,
      mixedReconnectPortDeliveries,
      registeredIpcChannels: finalMainProbe
        .filter((e) => e.kind === "ipc_register")
        .map((e) => String(e.channel))
        .sort(),
      safeStorageCalls: finalMainProbe.filter((e) => e.kind === "safe_storage_call").length,
      forkedUtilityEntries: [
        ...new Set(
          finalMainProbe
            .filter((e) => e.kind === "utility_fork")
            .map((e) => String(e.requestedEntry)),
        ),
      ],
      utilityProbe: {
        sampledPid: finalUtility.pid,
        legacyModulesLoaded: finalProbe.legacyModules.length,
        legacyDbFilesOpened: finalProbe.legacyDbFiles.length,
        legacyOpenFileDescriptors: findLegacyOpenFiles(finalUtility.openFiles).length,
        utilityWriteCalls: finalProbe.writeCalls.length,
      },
      verifiedDiagnosticCodes,
      shellGetStateCount: stateEvents.length,
      screenshots: [shotCold, shotChapterA, shotCodexA, shotReconnectDiag, shotFailedSwitch],
    };
  });

  it("验收 3：冲突原件逐份预览、按 ID 暂停、健康章与重 order 浏览、改名跨卷、路径别名与 TOCTOU 越界链接", async () => {
    const tmp = makeTempDir("zhibi-acc3-");
    const userDataDir = path.join(tmp, "userData");
    const obsFile = path.join(tmp, "obs-3.jsonl");
    const dialogFile = path.join(tmp, "dialog-3.json");

    const outsideDir = path.join(tmp, "outside-vault");
    fs.mkdirSync(outsideDir);
    const outsideSecretPath = path.join(outsideDir, "secret.md");
    const SECRET_MARKER = "OUTSIDE_SECRET_PAYLOAD_NEVER_ENTER_PREVIEW";
    fs.writeFileSync(outsideSecretPath, `---\nid: ch_leak\norder: 1\ntitle: 密件\n---\n${SECRET_MARKER}\n`);

    const realBookDir = path.join(tmp, "real-conflict-book");
    fs.mkdirSync(path.join(realBookDir, "manuscript", "v_north"), { recursive: true });
    fs.mkdirSync(path.join(realBookDir, "manuscript", "v_south"), { recursive: true });
    fs.mkdirSync(path.join(realBookDir, "manuscript", "v_orphan"), { recursive: true });
    fs.mkdirSync(path.join(realBookDir, "codex"), { recursive: true });

    fs.writeFileSync(
      path.join(realBookDir, "outline.yaml"),
      [
        "format: zhibi-book",
        "formatVersion: 1",
        "id: book_conflict_suite",
        "title: 冲突与边界样书",
        "volumes:",
        "  - {id: v_north, title: 北境卷}",
        "  - {id: v_south, title: 南疆卷}",
        "foreshadows: []",
        "",
      ].join("\n"),
    );

    // 登记卷与孤儿卷同章 ID (ch_same)、不同正文
    const dupPathNorth = "manuscript/v_north/家书_登记卷.md";
    const dupPathOrphan = "manuscript/v_orphan/家书_孤儿卷.md";
    fs.writeFileSync(
      path.join(realBookDir, dupPathNorth),
      "---\nid: ch_same\norder: 100\ntitle: 家书（登记卷原稿）\n---\n登记卷里的家书原文：风急天高。\n",
    );
    fs.writeFileSync(
      path.join(realBookDir, dupPathOrphan),
      "---\nid: ch_same\norder: 100\ntitle: 家书（孤儿卷异本）\n---\n孤儿卷里的家书原文：夜雪初霁。\n",
    );

    // 第三个健康章 + 同卷仅 order 重复的两章
    fs.writeFileSync(
      path.join(realBookDir, "manuscript", "v_north", "递信.md"),
      "---\nid: ch_healthy\norder: 150\ntitle: 递信\n---\n陆沉踏雪递出密信，此章完全健康可读。\n",
    );
    fs.writeFileSync(
      path.join(realBookDir, "manuscript", "v_north", "并序甲.md"),
      "---\nid: ch_ord_1\norder: 300\ntitle: 并序甲\n---\n同卷重复顺序甲章正文。\n",
    );
    fs.writeFileSync(
      path.join(realBookDir, "manuscript", "v_north", "并序乙.md"),
      "---\nid: ch_ord_2\norder: 300\ntitle: 并序乙\n---\n同卷重复顺序乙章正文。\n",
    );
    // 目标卷两章的文件名顺序与 order 相反，确保测试能区分两种排序。
    fs.writeFileSync(
      path.join(realBookDir, "manuscript", "v_south", "z-南疆渡口.md"),
      "---\nid: ch_south_100\norder: 100\ntitle: 南疆渡口\n---\n渡口潮水还未退去。\n",
    );
    fs.writeFileSync(
      path.join(realBookDir, "manuscript", "v_south", "a-南疆夜泊.md"),
      "---\nid: ch_south_200\norder: 200\ntitle: 南疆夜泊\n---\n灯火映出另一艘船。\n",
    );

    // 坏章头 + 一份稍后用于 list 后 TOCTOU 调包成越界链接的坏章头原件
    fs.writeFileSync(
      path.join(realBookDir, "manuscript", "v_north", "坏章头.md"),
      "缺少分隔符的残稿内容\n",
    );
    const toctouRelPath = "manuscript/v_north/待调包诊断稿.md";
    const toctouFullPath = path.join(realBookDir, toctouRelPath);
    fs.writeFileSync(toctouFullPath, "初始位于书内的坏章头诊断稿\n");

    // 异常实体 YAML：异名、重实体 ID、损坏 YAML，外加一个健康实体
    fs.writeFileSync(
      path.join(realBookDir, "codex", "e_ok.yaml"),
      "id: e_ok\nkind: character\nname: 崔掌柜\naliases: [老崔]\nfacts: []\n",
    );
    fs.writeFileSync(
      path.join(realBookDir, "codex", "wrong_filename.yaml"),
      "id: e_internal_other\nname: 异名人物\n",
    );
    fs.writeFileSync(
      path.join(realBookDir, "codex", "e_dup_ent.yaml"),
      "id: e_dup_ent\nname: 重复设定甲\n",
    );
    fs.writeFileSync(
      path.join(realBookDir, "codex", "e_dup_ent_2.yaml"),
      "id: e_dup_ent\nname: 重复设定乙\n",
    );
    fs.writeFileSync(
      path.join(realBookDir, "codex", "broken_entity.yaml"),
      "id: e_broken\nname: [unclosed_yaml\n",
    );

    // 各级越界链接：章节、设定、styles.yaml、上级卷目录
    fs.symlinkSync(outsideSecretPath, path.join(realBookDir, "manuscript", "v_north", "越界章.md"));
    fs.symlinkSync(outsideSecretPath, path.join(realBookDir, "codex", "e_escape.yaml"));
    fs.symlinkSync(outsideSecretPath, path.join(realBookDir, "styles.yaml"));
    const escapeVolumePath = "manuscript/v_escape_dir";
    fs.symlinkSync(outsideDir, path.join(realBookDir, escapeVolumePath));

    // 通过 macOS 路径别名（指向真实书目录的符号链接路径，且本身位于 macOS /var/folders 别名下）选书
    const macAliasBookPath = path.join(tmp, "macos-alias-to-book");
    fs.symlinkSync(realBookDir, macAliasBookPath);

    const app = await launchDesktopWindow({
      userDataDir,
      observationFile: obsFile,
      dialogQueueFile: dialogFile,
    });

    app.enqueueDialogPaths([macAliasBookPath]);
    await app.clickTestId("pick-dir-btn");
    await app.waitFor(async () => {
      const val = await app.evalJs<string>(
        `document.querySelector('[data-testid="book-dir-input"]')?.value ?? ""`,
      );
      return val === macAliasBookPath ? val : null;
    }, "通过 pickDirectory 选择路径别名");
    await app.clickTestId("open-existing-btn");

    // 1) 健康章可正常阅读
    await app.waitFor(async () => {
      const body = await app.getTextByTestId("chapter-body");
      return body && body.includes("陆沉踏雪递出密信") ? body : null;
    }, "健康章递信自动打开可读");

    // 2) 重 ID 暂停核对：窗口列出两条冲突路径，点击按 ID 读取校验触发 DUPLICATE_CHAPTER_ID 拒绝
    const pausedCardText = await app.getTextByTestId("paused-chapter-ch_same");
    expect(pausedCardText).toContain(dupPathNorth);
    expect(pausedCardText).toContain(dupPathOrphan);

    await app.clickTestId("probe-paused-id-ch_same");
    const pausedErr = await app.waitFor(
      () => app.getTextByTestId("read-error-banner"),
      "按重复章 ID 读取被暂停拒绝",
    );
    expect(pausedErr).toContain("ch_same");
    expect(pausedErr).toContain("已暂停按 ID 读取");

    // 3) 分别点开两份同 ID 冲突原件，看清各自路径与不同原文
    await app.clickTestId(`diagnostic-item-${dupPathNorth}`);
    await app.waitFor(async () => {
      const p = await app.getTextByTestId("diagnostic-preview-path");
      return p === dupPathNorth ? p : null;
    }, "预览登记卷冲突原件");
    expect(await app.getTextByTestId("diagnostic-preview-body")).toContain("登记卷里的家书原文：风急天高");
    const shotConflictPreview = await app.captureScreenshot("05-conflict-duplicate-id-preview.png");

    await app.clickTestId(`diagnostic-item-${dupPathOrphan}`);
    await app.waitFor(async () => {
      const p = await app.getTextByTestId("diagnostic-preview-path");
      return p === dupPathOrphan ? p : null;
    }, "预览孤儿卷冲突原件");
    expect(await app.getTextByTestId("diagnostic-preview-body")).toContain("孤儿卷里的家书原文：夜雪初霁");

    // 4) 切回健康章与同卷仅 order 重复的两章均正常按 ID 浏览
    await app.clickTestId("chapter-item-ch_healthy");
    await app.waitFor(async () => {
      const body = await app.getTextByTestId("chapter-body");
      return body && body.includes("陆沉踏雪递出密信") ? body : null;
    }, "切回健康章继续阅读");

    await app.clickTestId("chapter-item-ch_ord_1");
    await app.waitFor(async () => {
      const body = await app.getTextByTestId("chapter-body");
      return body && body.includes("同卷重复顺序甲章正文") ? body : null;
    }, "阅读同卷重复 order 甲章");
    expect(await app.getTextByTestId("order-conflict-notice")).toContain("order=300");

    await app.clickTestId("chapter-item-ch_ord_2");
    await app.waitFor(async () => {
      const body = await app.getTextByTestId("chapter-body");
      return body && body.includes("同卷重复顺序乙章正文") ? body : null;
    }, "阅读同卷重复 order 乙章");

    // 5) 逐份预览坏章头、异名实体、两份重复 ID 实体和坏实体 YAML。
    const diagnosticPreviews = [];
    for (const [diagRel, diagnosticCode, expectedSnippet] of [
      ["manuscript/v_north/坏章头.md", "INVALID_CHAPTER_FRONTMATTER", "缺少分隔符的残稿内容"],
      ["codex/wrong_filename.yaml", "ENTITY_ID_FILENAME_MISMATCH", "id: e_internal_other"],
      ["codex/e_dup_ent.yaml", "DUPLICATE_ENTITY_ID", "重复设定甲"],
      ["codex/e_dup_ent_2.yaml", "DUPLICATE_ENTITY_ID", "重复设定乙"],
      ["codex/broken_entity.yaml", "INVALID_ENTITY_YAML", "[unclosed_yaml"],
    ] as const) {
      await app.clickTestId(`diagnostic-item-${diagRel}`);
      const diagnosticPath = await app.waitFor(async () => {
        const p = await app.getTextByTestId("diagnostic-preview-path");
        return p === diagRel ? p : null;
      }, `预览异常原件 ${diagRel}`);
      const reasons = await app.getTextByTestId("diagnostic-preview-reasons");
      const rawText = await app.getTextByTestId("diagnostic-preview-raw");
      expect(reasons).toContain(`[${diagnosticCode}]`);
      expect(rawText).toContain(expectedSnippet);
      expect(rawText).toBe(fs.readFileSync(path.join(realBookDir, diagRel), "utf8"));
      diagnosticPreviews.push({ diagnosticPath, reasons, rawText });
    }

    // 6) 越界父卷只列链接本身，子文件不进入章节列表或诊断列表。
    const outsideParentVolume = await app.evalJs<{
      diagnosticPath: string | null;
      code: string | null;
      childDiagnosticPaths: string[];
      outsideChapterListed: boolean;
      outsideBodyVisible: boolean;
    }>(`(() => {
      const rel = ${JSON.stringify(escapeVolumePath)};
      const parent = document.querySelector('[data-diagnostic-path="' + rel + '"]');
      const children = document.querySelectorAll('[data-diagnostic-path^="' + rel + '/"]');
      return {
        diagnosticPath: parent?.getAttribute("data-diagnostic-path") ?? null,
        code: parent?.getAttribute("data-diagnostic-code") ?? null,
        childDiagnosticPaths: Array.from(children, el => el.getAttribute("data-diagnostic-path")),
        outsideChapterListed: Boolean(document.querySelector('[data-chapter-id="ch_leak"]')),
        outsideBodyVisible: document.documentElement.innerHTML.includes(${JSON.stringify(SECRET_MARKER)}),
      };
    })()`);
    expect(outsideParentVolume).toEqual({
      diagnosticPath: escapeVolumePath,
      code: "OUTSIDE_SYMLINK",
      childDiagnosticPaths: [],
      outsideChapterListed: false,
      outsideBodyVisible: false,
    });
    expect(await app.getTextByTestId(`diagnostic-item-${escapeVolumePath}`)).toContain("已拦截遍历");

    // 点开其余越界文件链接时只显示路径。
    for (const escapeRel of [
      "manuscript/v_north/越界章.md",
      "codex/e_escape.yaml",
      "styles.yaml",
    ]) {
      await app.clickTestId(`diagnostic-item-${escapeRel}`);
      await app.waitFor(async () => {
        const hasBoundary = await app.evalJs<boolean>(
          `Boolean(document.querySelector('[data-testid="diagnostic-boundary-notice"]'))`,
        );
        const p = await app.getTextByTestId("diagnostic-preview-path");
        return hasBoundary && p === escapeRel ? p : null;
      }, `越界链接边界拦截 ${escapeRel}`);
      const fullDom = await app.evalJs<string>(`document.documentElement.innerHTML`);
      expect(fullDom).not.toContain(SECRET_MARKER);
    }

    // 7) TOCTOU：在 list() 已列出 `待调包诊断稿.md` 后，不刷新列表，将其在磁盘替换为指向书外秘密的符号链接再点击
    fs.unlinkSync(toctouFullPath);
    fs.symlinkSync(outsideSecretPath, toctouFullPath);

    await app.clickTestId(`diagnostic-item-${toctouRelPath}`);
    await app.waitFor(async () => {
      const hasBoundary = await app.evalJs<boolean>(
        `Boolean(document.querySelector('[data-testid="diagnostic-boundary-notice"]'))`,
      );
      const p = await app.getTextByTestId("diagnostic-preview-path");
      return hasBoundary && p === toctouRelPath ? p : null;
    }, "TOCTOU 调包为越界链接后点开仍拦截");
    expect(await app.evalJs<string>(`document.documentElement.innerHTML`)).not.toContain(
      SECRET_MARKER,
    );

    // 8) 将 order=150 的健康章移入已有 order=100、200 的目标卷。
    const readVolumeOrder = (volume: "v_north" | "v_south") => app.evalJs<string[]>(
      `Array.from(document.querySelectorAll('[data-testid="volume-section-${volume}"] [data-chapter-id]'),
        el => el.getAttribute("data-chapter-id"))`,
    );
    const sourceOrderBeforeMove = await readVolumeOrder("v_north");
    expect(sourceOrderBeforeMove).toContain("ch_healthy");
    expect(await readVolumeOrder("v_south")).toEqual(["ch_south_100", "ch_south_200"]);
    const movedRelPath = "manuscript/v_south/m-密信南下_改名.md";
    fs.renameSync(
      path.join(realBookDir, "manuscript", "v_north", "递信.md"),
      path.join(realBookDir, movedRelPath),
    );
    const afterMoveBaseline = captureBookTreeSnapshot(realBookDir);
    await app.clickTestId("refresh-workspace-btn");
    const targetVolumeChapterIds = await app.waitFor(async () => {
      const ids = await readVolumeOrder("v_south");
      return ids.includes("ch_healthy") ? ids : null;
    }, "刷新后目标卷包含改名的健康章");
    expect(targetVolumeChapterIds).toEqual(["ch_south_100", "ch_healthy", "ch_south_200"]);
    const sourceVolumeChapterIds = await readVolumeOrder("v_north");
    expect(sourceVolumeChapterIds).toEqual(sourceOrderBeforeMove.filter((id) => id !== "ch_healthy"));
    await app.clickTestId("chapter-item-ch_healthy");
    const movedChapterPath = await app.waitFor(async () => {
      const rel = await app.getTextByTestId("doc-relpath");
      return rel === movedRelPath ? rel : null;
    }, "改名跨卷后按原 ID 正常打开");
    const movedChapterId = await app.getTextByTestId("doc-id");
    const movedChapterBody = await app.getTextByTestId("chapter-body");
    expect(movedChapterId).toBe("ch_healthy");
    expect(movedChapterBody).toContain("陆沉踏雪递出密信");
    expect(captureBookTreeSnapshot(realBookDir)).toEqual(afterMoveBaseline);

    // 9) 根清单 outline.yaml 本身为越界链接时只显示路径诊断，目标秘密不泄露
    const escapeOutlineBook = path.join(tmp, "escape-outline-book");
    fs.mkdirSync(escapeOutlineBook);
    fs.symlinkSync(outsideSecretPath, path.join(escapeOutlineBook, "outline.yaml"));
    await ensureLauncherPanelOpen(app);
    await app.setInputValue("book-dir-input", escapeOutlineBook);
    await app.clickTestId("open-existing-btn");
    await app.waitFor(async () => {
      const code = await app.getTextByTestId("dir-diagnostic-code");
      return code === "outline_outside_symlink" ? code : null;
    }, "根清单越界链接只读诊断");
    expect(await app.evalJs<string>(`document.documentElement.innerHTML`)).not.toContain(
      SECRET_MARKER,
    );

    acceptanceEvidenceSummary.acceptance3 = {
      passed: true,
      duplicateChapterPathsPreviewed: [dupPathNorth, dupPathOrphan],
      duplicateIdReadPausedVerified: true,
      sameVolumeDuplicateOrderReadable: ["ch_ord_1", "ch_ord_2"],
      renameAndCrossVolumeVerified: movedChapterPath,
      afterCrossVolumeMove: {
        sourceVolumeChapterIds,
        targetVolumeChapterIds,
        chapterId: movedChapterId,
        chapterPath: movedChapterPath,
        chapterBody: movedChapterBody,
      },
      duplicateEntityPreviews: diagnosticPreviews.filter(
        ({ reasons }) => reasons?.includes("[DUPLICATE_ENTITY_ID]"),
      ),
      outsideParentVolume,
      outsideSymlinkAndToctouBlocked: true,
      screenshots: [shotConflictPreview],
    };
  });

  it("验收 4：写作窗口权限边界（区分「未调用」与「不可达」：主动探测 Preload、Main IPC 与真实工作区端口）", async () => {
    const tmp = makeTempDir("zhibi-acc4-");
    const userDataDir = path.join(tmp, "userData");
    const obsFile = path.join(tmp, "obs-4.jsonl");
    const dialogFile = path.join(tmp, "dialog-4.json");

    const targetBook = path.join(tmp, "perm-book");

    const app = await launchDesktopWindow({
      userDataDir,
      observationFile: obsFile,
      dialogQueueFile: dialogFile,
    });

    // 1) 在窗口安装真实 MessagePort 捕获钩子，然后通过允许操作（选目录 + 新建 + 添加一章后重开浏览）拿到真实工作区端口
    await app.evalJs(`
      window.__capturedPorts = [];
      window.addEventListener("message", (ev) => {
        if (ev.data && ev.data.type === "zhibi:workspace-port-transfer" && ev.ports[0]) {
          window.__capturedPorts.push(ev.ports[0]);
        }
      });
    `);

    app.enqueueDialogPaths([targetBook]);
    await app.clickTestId("pick-dir-btn");
    await app.setInputValue("new-book-title-input", "权限核验书");
    await app.clickTestId("create-new-btn");
    await waitForEmptyBookMounted(app, "权限核验书", "允许的新建操作成功");
    await app.waitFor(() => app.evalJs<boolean>(`Boolean(document.querySelector('[data-testid="index-progress"][data-state="ready"]'))`),
      "空书派生缓存已初始化");

    // 写入一章健康原件并通过窗口显式重开浏览
    fs.mkdirSync(path.join(targetBook, "manuscript", "v_1"), { recursive: true });
    fs.writeFileSync(
      path.join(targetBook, "manuscript", "v_1", "首章.md"),
      "---\nid: ch_perm_1\norder: 100\ntitle: 权限首章\n---\n允许的读取操作正常返回正文。\n",
    );
    const snapBeforeProbes = captureBookTreeSnapshot(targetBook);

    await ensureLauncherPanelOpen(app);
    await app.setInputValue("book-dir-input", targetBook);
    await app.clickTestId("open-existing-btn");
    await app.waitFor(async () => {
      const body = await app.getTextByTestId("chapter-body");
      return body && body.includes("允许的读取操作正常返回正文") ? body : null;
    }, "允许的打开与读取操作成功");

    // 2) Preload 桥接面与沙箱隔离主动探测（证明未暴露且调用抛错，区分「未调用」与「不可达」）
    const preloadAudit = await app.evalJs<{
      exposedKeys: string[];
      recentListLen: number;
      legacyCallAttempts: Record<string, string>;
      profilePayloadRejected: boolean;
      nodeGlobalsPresent: boolean;
      networkBlockedByCsp: boolean;
      invalidModeResult: { ok: boolean; reason?: string };
    }>(`(async () => {
      const exposedKeys = Object.keys(window.zhibiShell).sort();
      const recentList = await window.zhibiShell.listRecent();
      const legacyNames = [
        "upsertModelProfile",
        "deleteApiKey",
        "setActiveModelProfile",
        "createBook",
        "resolveProfile",
      ];
      const legacyCallAttempts = {};
      for (const name of legacyNames) {
        try {
          await window.zhibiShell[name]({});
          legacyCallAttempts[name] = "UNEXPECTED_SUCCESS";
        } catch (err) {
          legacyCallAttempts[name] = err instanceof Error ? err.name + ": " + err.message : String(err);
        }
      }

      // 方法已存在，但旧的带参数录入方式仍必须由写作 Preload 直接拒绝。
      const profilePayloadRejected = await window.zhibiShell.configureProfile({}).then(
        () => false, (error) => String(error).includes("configureProfile 不接受参数"),
      );
      const nodeGlobalsPresent = Boolean(
        window.require || window.process || window.ipcRenderer || window.Buffer || window.zhibiProfile
      );

      const localProbe = 'http://127.0.0.1:49193/m11-csp';
      const violation = new Promise(resolve => {
        const timer = setTimeout(() => finish(false), 1500);
        const onViolation = event => {
          if (event.blockedURI === localProbe && event.effectiveDirective === 'connect-src') finish(true);
        };
        function finish(blocked) {
          clearTimeout(timer);
          document.removeEventListener('securitypolicyviolation', onViolation);
          resolve(blocked);
        }
        document.addEventListener('securitypolicyviolation', onViolation);
      });
      const fetchRejected = await fetch(localProbe, { signal: AbortSignal.timeout(1500) }).then(() => false, () => true);
      const networkBlockedByCsp = fetchRejected && await violation;

      const invalidModeResult = await window.zhibiShell.openBook({
        mode: "upsert_api_key",
        bookDir: "/tmp/nope",
      });

      return {
        exposedKeys,
        recentListLen: recentList.length,
        legacyCallAttempts,
        profilePayloadRejected,
        nodeGlobalsPresent,
        networkBlockedByCsp,
        invalidModeResult: { ok: invalidModeResult.ok, reason: invalidModeResult.reason },
      };
    })()`);

    expect(preloadAudit.exposedKeys).toEqual([
      "configureProfile",
      "exportDraft",
      "getState",
      "listRecent",
      "onLeaveRequest",
      "onSessionState",
      "openBook",
      "pickDirectory",
    ]);
    expect(preloadAudit.recentListLen).toBe(1);
    expect(preloadAudit.profilePayloadRejected).toBe(true);
    expect(preloadAudit.nodeGlobalsPresent).toBe(false);
    expect(preloadAudit.networkBlockedByCsp).toBe(true);
    expect(preloadAudit.invalidModeResult).toEqual({
      ok: false,
      reason: "invalid_request",
    });
    for (const outcome of Object.values(preloadAudit.legacyCallAttempts)) {
      expect(outcome).toContain("TypeError");
    }

    // 3) 通过真实端口核对 find 挂载状态、非法参数及旧内核拒绝边界。
    const portProbeResults = await app.evalJs<{
      rejectedResponses: Array<{ reqId: string; type: string; code: string; message: string }>;
      routedSaveProbe: { reqId: string; type: string; code: string; message: string };
      routedFindProbe: { reqId: string; type: string; result: { progress: { state: string } } };
      validReadAfterProbes: string;
    }>(`(async () => {
      const port = window.__capturedPorts[window.__capturedPorts.length - 1];
      if (!port) throw new Error("未捕获到真实工作区 MessagePort");

      function sendProbe(frame, expectedReqId) {
        return new Promise((resolve, reject) => {
          const timer = setTimeout(() => reject(new Error("Port probe timeout: " + expectedReqId)), 4000);
          const onMsg = (ev) => {
            const data = ev.data;
            if (data && data.reqId === expectedReqId) {
              clearTimeout(timer);
              port.removeEventListener("message", onMsg);
              resolve(data);
            }
          };
          port.addEventListener("message", onMsg);
          port.postMessage(frame);
        });
      }

      const probes = [
        [{ type: "workspace_req", reqId: "p_find", method: "find", params: { query: "权限" } }, "p_find"],
        [{ type: "workspace_req", reqId: "p_run", method: "run", params: { profileId: "p1" } }, "p_run"],
        [{ type: "workspace_req", reqId: "p_cancel", method: "cancel", params: { runId: "r1" } }, "p_cancel"],
        [{ kind: "rpc_call", reqId: "p_v4_sync", facet: "drafts", method: "sync", args: [{}] }, "p_v4_sync"],
        [{ kind: "rpc_call", reqId: "p_v4_get", facet: "drafts", method: "getChapter", args: ["ch_perm_1"] }, "p_v4_get"],
        [{ kind: "run_start", runId: "p_v4_run", input: {} }, "p_v4_run"],
        [{ kind: "job_start", clientJobRef: "p_v4_job", method: "importManuscript", args: [{}] }, "p_v4_job"],
      ];

      const rejectedResponses = [];
      for (const [frame, expectedId] of probes) {
        const res = await sendProbe(frame, expectedId);
        rejectedResponses.push(res);
      }

      // save 已是 M1.2 受理方法：非法参数必须被端口校验拒绝，且不会调用文件仓
      const routedSaveProbe = await sendProbe(
        { type: "workspace_req", reqId: "p_save_invalid", method: "save", params: { id: "ch_perm_1", body: "tamper" } },
        "p_save_invalid",
      );

      const routedFindProbe = await sendProbe(
        { type: "workspace_req", reqId: "p_find_status", method: "find", params: { kind: "status" } },
        "p_find_status",
      );
      const validRead = await sendProbe(
        { type: "workspace_req", reqId: "p_valid_read", method: "read", params: { id: "ch_perm_1" } },
        "p_valid_read",
      );

      return {
        rejectedResponses,
        routedSaveProbe,
        routedFindProbe,
        validReadAfterProbes: validRead.result?.body ?? "",
      };
    })()`);

    expect(portProbeResults.rejectedResponses).toHaveLength(7);
    for (const res of portProbeResults.rejectedResponses) {
      expect(res.type).toBe("workspace_err");
      expect(res.code).toBe(res.reqId === "p_find" ? "INVALID_FIND_REQUEST" : "UNSUPPORTED_METHOD");
    }
    expect(portProbeResults.routedFindProbe).toMatchObject({
      type: "workspace_ok", result: { progress: { state: expect.stringMatching(/^(building|ready)$/) } },
    });
    expect(portProbeResults.routedSaveProbe.type).toBe("workspace_err");
    expect(portProbeResults.routedSaveProbe.code).toBe("INVALID_SAVE_REQUEST");
    expect(portProbeResults.validReadAfterProbes).toContain("允许的读取操作正常返回正文");

    // 4) 核对 Main & Utility 观测日志：实际注册通道集合、7 次端口拦截记录、磁盘原件零改动
    await app.waitFor(async () => {
      const rejectedEvents = app
        .readObservations()
        .filter((o) => o.event === "utility:port_frame_rejected");
      return rejectedEvents.length === 7 ? rejectedEvents : null;
    }, "utility 记录全部 7 次端口非法请求拒绝事件");

    const obs = app.readObservations();
    const mainReady = obs.find((o) => o.event === "main_ready")!;
    expect([...(mainReady.registeredIpcChannels as string[])].sort()).toEqual(allowedChannels);

    // 核对全局 IPC 及注册方式。配置窗私有保存通道不得出现在写作窗口白名单。
    const mainProbe = app.readMainTripwire();
    const registrations = mainProbe.filter((e) => e.kind === "ipc_register");
    const registeredChannels = registrations.map((e) => String(e.channel));
    expect([...new Set(registeredChannels)].sort()).toEqual(allowedChannels);
    expect(registrations.map((e) => `${e.method} ${e.channel}`).sort()).toEqual(
      allowedChannels.map((channel) => `${channel === "zhibi:leave-reply" ? "on" : "handle"} ${channel}`).sort(),
    );
    expect(mainProbe.filter((e) => e.kind === "safe_storage_call")).toEqual([]);
    const forks = mainProbe.filter((e) => e.kind === "utility_fork");
    expect(forks.length).toBeGreaterThan(0);
    for (const fork of forks) {
      expect(fork.requestedEntry).toBe(utilityRealEntry);
    }

    // 外部 lsof + utility 探针：主动探测全程旧内核/SQLite/pi-ai 未加载、无旧库 fd
    const utilitySample = app.sampleUtilityOpenFiles();
    const utilityProbe = analyzeUtilityTripwire(utilitySample.tripwireEvents);
    expect(utilityProbe.legacyModules).toEqual([]);
    expect(utilityProbe.legacyDbFiles).toEqual([]);
    expect(findLegacyOpenFiles(utilitySample.openFiles)).toEqual([]);

    // 允许显式新建及派生索引写入。原件快照与旧库读写仍独立核对。
    const realTargetBook = fs.realpathSync.native(targetBook);
    const writeTargets = utilityProbe.writeTargets.map(normalizeToRealPath);
    // 列出越界写入目标，失败时可直接看到具体路径
    expect(
      writeTargets.filter(
        (t) => t !== realTargetBook && !t.startsWith(`${realTargetBook}${path.sep}`),
      ),
    ).toEqual([]);
    const internalDir = path.join(realTargetBook, ".zhibi");
    const cacheDir = path.join(internalDir, "cache");
    expect(writeTargets.filter((t) => t.startsWith(`${internalDir}${path.sep}`) &&
      t !== cacheDir && !t.startsWith(`${cacheDir}${path.sep}`))).toEqual([]);
    expect(writeTargets.filter((t) => /state\.db/.test(t))).toEqual([]);

    expect(captureBookTreeSnapshot(targetBook)).toEqual(snapBeforeProbes);

    acceptanceEvidenceSummary.acceptance4 = {
      passed: true,
      exposedPreloadMethods: preloadAudit.exposedKeys,
      registeredIpcChannels: mainReady.registeredIpcChannels,
      legacyCallAttemptsAllThrewTypeError: preloadAudit.legacyCallAttempts,
      profilePayloadRejected: preloadAudit.profilePayloadRejected,
      activePortProbesRejectedByUtility: portProbeResults.rejectedResponses.map((r) => ({
        reqId: r.reqId,
        code: r.code,
      })),
      routedSaveProbe: {
        reqId: portProbeResults.routedSaveProbe.reqId,
        code: portProbeResults.routedSaveProbe.code,
      },
      // 以下均来自测试侧外部探针与 lsof 实测，而非产品代码自报常量
      mainProbe: {
        registeredChannels: [...new Set(registeredChannels)].sort(),
        legacyChannelsRegistered: registeredChannels.filter((c) => c.includes("legacy")).length,
        safeStorageCalls: mainProbe.filter((e) => e.kind === "safe_storage_call").length,
        forkedUtilityEntries: [...new Set(forks.map((f) => String(f.requestedEntry)))],
      },
      utilityProbe: {
        sampledPid: utilitySample.pid,
        legacyModulesLoaded: utilityProbe.legacyModules.length,
        legacyDbFilesOpened: utilityProbe.legacyDbFiles.length,
        legacyOpenFileDescriptors: findLegacyOpenFiles(utilitySample.openFiles).length,
        utilityWriteCalls: utilityProbe.writeCalls.length,
        utilityWriteTargets: writeTargets,
      },
    };
  });
});
