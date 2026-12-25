import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const desktopRoot = path.resolve(__dirname, "../..");
export const repoRoot = path.resolve(desktopRoot, "../..");

/** 联合验收可将同一构建的实窗证据放入独立目录，避免覆盖以往的固定文件名。 */
export function desktopEvidence(folder: string) {
  const root = process.env.ZHIBI_TEST_EVIDENCE_ROOT;
  return root === undefined ? path.join(repoRoot, ".project-workflow", folder) : path.resolve(repoRoot, root, path.basename(folder));
}
export const electronBin = path.join(desktopRoot, "node_modules/.bin/electron");
export const mainEntry = path.join(desktopRoot, "dist/main/index.js");
export const mainTripwireEntry = path.join(desktopRoot, "test/support/main-tripwire.mjs");
export const LSOF_BIN = "/usr/sbin/lsof";

export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** 面板可见性取决于挂载/诊断完成时序（完成后自动收起），在单次轮询中复核并展开以消除瞬时竞态 */
export async function ensureLauncherPanelOpen(app: DesktopHarness): Promise<void> {
  await app.waitFor(async () => {
    const visible = await app.evalJs<boolean>(
      `Boolean(document.querySelector('[data-testid="launcher-panel"]'))`,
    );
    if (visible) return true;
    await app.clickTestId("toggle-launcher-btn");
    return app.evalJs<boolean>(
      `Boolean(document.querySelector('[data-testid="launcher-panel"]'))`,
    );
  }, "书库面板展开");
}

export interface ObservationRecord {
  readonly source: string;
  readonly event: string;
  readonly mountRequestCount: number;
  readonly portDeliveryCount: number;
  readonly [key: string]: unknown;
}

export interface TripwireEvent {
  readonly kind: string;
  readonly pid: number;
  readonly [key: string]: unknown;
}

/** 一次 utility 存活的外部观测结果 */
interface UtilityProbeSnapshot {
  readonly pid: number;
  readonly openFiles: readonly string[];
  readonly tripwireEvents: readonly TripwireEvent[];
}

export interface DesktopPage {
  evalJs<T = unknown>(expression: string): Promise<T>;
  sendCdp<T = Record<string, unknown>>(method: string, params?: Record<string, unknown>): Promise<T>;
  onCdpEvent(method: string, callback: (params: Record<string, unknown>) => void): () => void;
  waitFor<T>(fn: () => T | null | false | undefined | Promise<T | null | false | undefined>, label: string, timeoutMs?: number): Promise<T>;
  closeCdp(): void;
}

export interface DesktopHarness extends DesktopPage {
  readonly child: ChildProcess;
  readonly userDataDir: string;
  readonly observationFile: string;
  readonly dialogQueueFile: string;
  readonly controlDir?: string;
  readonly mainTripwireFile: string;
  readonly utilityTripwireFile: string;
  connectPage(urlSuffix: string): Promise<DesktopPage>;
  clickTestId(testId: string): Promise<void>;
  setInputValue(testId: string, value: string): Promise<void>;
  getTextByTestId(testId: string): Promise<string | null>;
  enqueueDialogPaths(paths: string[]): void;
  readObservations(): ObservationRecord[];
  readMainTripwire(): TripwireEvent[];
  readUtilityTripwire(): TripwireEvent[];
  /** 用 lsof 采样当前存活 utility 进程真实打开的文件描述符 */
  sampleUtilityOpenFiles(): UtilityProbeSnapshot;
  captureScreenshot(fileName: string): Promise<string>;
  close(): Promise<void>;
}

export function readNdjson<T>(file: string): T[] {
  if (!fs.existsSync(file)) return [];
  return fs
    .readFileSync(file, "utf8")
    .split("\n")
    .filter((line) => line.trim().length > 0)
    .map((line) => JSON.parse(line) as T);
}

/**
 * 读取指定 pid 真实打开的文件路径（外部观测，不依赖被测代码自报）。
 * better-sqlite3 在 C++ 层直接 open 文件，绕过 node:fs，因此必须用 lsof 才能观测到。
 */
function readProcessOpenFiles(pid: number): string[] {
  const res = spawnSync(LSOF_BIN, ["-p", String(pid), "-Fn"], {
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  });
  if (res.error) {
    throw new Error(`lsof 无法执行（${LSOF_BIN}）：${res.error.message}`);
  }
  if (res.status !== 0 && !res.stdout.includes("\nn")) {
    throw new Error(`lsof 采样 pid=${pid} 失败：${res.stderr.trim()}`);
  }
  return res.stdout
    .split("\n")
    .filter((line) => line.startsWith("n"))
    .map((line) => line.slice(1));
}

export interface LaunchDesktopOptions {
  evidenceDir: string;
  userDataDir: string;
  observationFile: string;
  dialogQueueFile: string;
  switchTimeoutControlDir?: string;
  switchTimeoutBookDir?: string;
  m12?: { controlDir: string; homeDir: string; positiveNetworkUrl?: string; controlledStudio?: true };
}

export const selectorFor = (testId: string) => `[data-testid=${JSON.stringify(testId)}]`;

export const chapterBodyExpression = `(() => {
  const host = document.querySelector('[data-testid="chapter-body"]');
  if (!host) return null;
  const lines = host.querySelectorAll('.cm-content > .cm-line');
  return lines.length ? Array.from(lines, line => Array.from(line.childNodes, node =>
    node instanceof Element && node.classList.contains('cm-placeholder') ? '' : node.textContent
  ).join('')).join('\\n') : host.textContent;
})()`;

async function launchDesktopProcess(opts: LaunchDesktopOptions) {
  if (!fs.existsSync(opts.dialogQueueFile)) {
    fs.writeFileSync(opts.dialogQueueFile, "[]", "utf8");
  }

  // 探针报告文件：必须预先存在，避免探针的首个 appendFileSync 被误记为被测行为
  const mainTripwireFile = path.join(path.dirname(opts.observationFile), "main-tripwire.ndjson");
  const utilityTripwireFile = path.join(
    path.dirname(opts.observationFile),
    "utility-tripwire.ndjson",
  );
  fs.writeFileSync(mainTripwireFile, "", "utf8");
  fs.writeFileSync(utilityTripwireFile, "", "utf8");

  const env: NodeJS.ProcessEnv = {
    ...(opts.m12 ? {
      PATH: "/usr/bin:/bin:/usr/sbin:/sbin",
      HOME: opts.m12.homeDir,
      TMPDIR: opts.m12.homeDir,
      LANG: "en_US.UTF-8",
      ZHIBI_TEST_M12_CONTROL: opts.m12.controlDir,
      ZHIBI_TEST_M12_NETWORK_CONTROL_URL: opts.m12.positiveNetworkUrl,
      ZHIBI_TEST_M15_CONTROL: opts.m12.controlledStudio ? opts.m12.controlDir : undefined,
    } : { ...process.env, ZHIBI_OBSERVATION_FILE: opts.observationFile }),
    NO_PROXY: "127.0.0.1,localhost",
    no_proxy: "127.0.0.1,localhost",
    ZHIBI_DIALOG_MOCK_QUEUE_FILE: opts.dialogQueueFile,
    ZHIBI_TEST_TRIPWIRE_FILE: mainTripwireFile,
    ZHIBI_TEST_UTILITY_TRIPWIRE_FILE: utilityTripwireFile,
    ...(opts.switchTimeoutControlDir
      ? { ZHIBI_TEST_SWITCH_TIMEOUT_CONTROL: opts.switchTimeoutControlDir }
      : {}),
    ...(opts.switchTimeoutBookDir
      ? { ZHIBI_TEST_SWITCH_TIMEOUT_BOOK: opts.switchTimeoutBookDir }
      : {}),
  };

  // 始终经探针包装器启动：它导入真实 dist/main/index.js，并在不改产品代码的前提下
  // 记录实际注册的 IPC 通道、实际 safeStorage 调用、实际 fork 的 utility 入口。
  const bin = opts.m12
    ? path.join(desktopRoot, "node_modules/electron/dist/Electron.app/Contents/MacOS/Electron")
    : electronBin;
  const args = [mainTripwireEntry, `--user-data-dir=${opts.userDataDir}`, "--remote-debugging-port=0"];
  if (opts.m12) args.push("--disable-background-networking", "--no-proxy-server");
  // 隔离实窗只恢复自己 userData 里的状态，不向 AppKit 请求其他 Electron 测试进程的窗口。
  if (opts.m12 && process.platform === "darwin") args.push("-ApplePersistenceIgnoreState", "YES");
  const child = spawn(bin, args, { cwd: desktopRoot, env, stdio: ["ignore", "pipe", "pipe"] });
  const childExited = () => child.exitCode !== null || child.signalCode !== null;
  let spawnError: Error | undefined;
  child.on("error", (err) => { spawnError = err; });
  child.stdout.resume();

  let debugPort: number | null = null;
  let stderrLog = "";
  child.stderr.on("data", (buf: Buffer) => {
    const chunk = buf.toString();
    stderrLog += chunk;
    const match = chunk.match(/DevTools listening on ws:\/\/127\.0\.0\.1:(\d+)\//);
    if (match && debugPort === null) {
      debugPort = Number(match[1]);
    }
  });

  const startWait = Date.now();
  while (debugPort === null) {
    if (spawnError) throw spawnError;
    if (childExited()) {
      throw new Error(`Electron 提前退出 (${child.exitCode}/${child.signalCode}): ${stderrLog}`);
    }
    if (Date.now() - startWait > 15_000) {
      child.kill("SIGKILL");
      throw new Error(`等待 Electron CDP 端口超时: ${stderrLog}`);
    }
    await sleep(50);
  }

  async function connectPage(urlSuffix: string): Promise<DesktopPage> {
    for (let i = 0; i < 80; i++) {
      if (childExited()) throw new Error(`Electron 未交付窗口: ${stderrLog}`);
      const res = await fetch(`http://127.0.0.1:${debugPort}/json/list`, { signal: AbortSignal.timeout(3000) });
      const targets = (await res.json()) as Array<{
        type: string;
        url: string;
        webSocketDebuggerUrl?: string;
      }>;
      const page = targets.find((t) => t.type === "page" && t.url.endsWith(urlSuffix) && t.webSocketDebuggerUrl);
      if (page?.webSocketDebuggerUrl) return connectDesktopPage(page.webSocketDebuggerUrl);
      await sleep(100);
    }
    throw new Error(`未找到窗口 ${urlSuffix} 的 CDP Target`);
  }

  const page = await connectPage("/renderer/index.html").catch((error: unknown) => {
    child.kill("SIGKILL");
    throw error;
  });
  return { page, connectPage, child, childExited, mainTripwireFile, utilityTripwireFile };
}

async function connectDesktopPage(wsUrl: string): Promise<DesktopPage> {
  const ws = new WebSocket(wsUrl);
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("CDP WebSocket 连接超时")), 5000);
    ws.addEventListener("open", () => { clearTimeout(timer); resolve(); }, { once: true });
    ws.addEventListener("error", () => { clearTimeout(timer); reject(new Error("CDP WebSocket 连接失败")); }, { once: true });
  }).catch((error: unknown) => {
    ws.close();
    throw error;
  });

  let cdpSeq = 1;
  function sendCdp<T = Record<string, unknown>>(
    method: string,
    params: Record<string, unknown> = {},
  ): Promise<T> {
    const id = cdpSeq++;
    return new Promise<T>((resolve, reject) => {
      if (ws.readyState !== WebSocket.OPEN) {
        reject(new Error(`CDP ${method}: 窗口连接已关闭`));
        return;
      }
      const cleanup = () => {
        clearTimeout(timer);
        ws.removeEventListener("message", onMessage);
        ws.removeEventListener("close", onClose);
      };
      const onClose = () => {
        cleanup();
        reject(new Error(`CDP ${method}: 窗口连接已关闭`));
      };
      const onMessage = (ev: MessageEvent) => {
        const msg = JSON.parse(String(ev.data)) as {
          id?: number;
          result?: T;
          error?: { message: string };
        };
        if (msg.id !== id) return;
        cleanup();
        if (msg.error) reject(new Error(`CDP ${method}: ${msg.error.message}`));
        else resolve(msg.result as T);
      };
      const timer = setTimeout(() => {
        cleanup();
        reject(new Error(`CDP ${method}: 请求超时`));
      }, 22_000);
      ws.addEventListener("message", onMessage);
      ws.addEventListener("close", onClose);
      ws.send(JSON.stringify({ id, method, params }));
    });
  }

  async function evalJs<T = unknown>(expression: string): Promise<T> {
    const res = await sendCdp<{
      result: { value?: T };
      exceptionDetails?: { text: string; exception?: { description?: string } };
    }>("Runtime.evaluate", {
      expression,
      awaitPromise: true,
      returnByValue: true,
    });
    if (res.exceptionDetails) {
      throw new Error(
        res.exceptionDetails.exception?.description ?? res.exceptionDetails.text,
      );
    }
    return res.result.value as T;
  }

  async function waitFor<T>(
    fn: () => T | null | false | undefined | Promise<T | null | false | undefined>,
    label: string,
    timeoutMs = 10_000,
  ): Promise<T> {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      const val = await fn();
      if (val !== null && val !== false && val !== undefined) {
        return val;
      }
      await sleep(80);
    }
    throw new Error(`等待窗口条件超时: ${label}`);
  }

  return {
    evalJs, sendCdp, waitFor,
    onCdpEvent(method, callback) {
      const onMessage = (event: MessageEvent) => {
        const frame = JSON.parse(String(event.data));
        if (frame.method === method) callback(frame.params);
      };
      ws.addEventListener("message", onMessage);
      return () => ws.removeEventListener("message", onMessage);
    },
    closeCdp() { ws.close(); },
  };
}

export async function launchDesktopWindow(opts: LaunchDesktopOptions): Promise<DesktopHarness> {
  const { page, connectPage, child, childExited, mainTripwireFile, utilityTripwireFile } = await launchDesktopProcess(opts);
  const { sendCdp, evalJs, waitFor } = page;

  let closed = false;
  async function revealManualPath() {
    const closed = await evalJs<boolean>(`Boolean(document.querySelector('details:not([open]) > [data-testid=shelf-path-toggle]'))`);
    if (closed) await harness.clickTestId("shelf-path-toggle");
  }
  const harness: DesktopHarness = {
    ...page,
    child,
    userDataDir: opts.userDataDir,
    observationFile: opts.observationFile,
    dialogQueueFile: opts.dialogQueueFile,
    controlDir: opts.m12?.controlDir,
    mainTripwireFile,
    utilityTripwireFile,
    connectPage,
    async clickTestId(testId: string) {
      if (testId === "pick-dir-btn") await revealManualPath();
      await waitFor(
        () =>
          evalJs<boolean>(
            `(() => {
              const el = document.querySelector(${JSON.stringify(`[data-testid=${JSON.stringify(testId)}]`)});
              if (!el || el.disabled) return false;
              el.click();
              return true;
            })()`,
          ),
        `click [data-testid="${testId}"]`,
      );
    },
    async setInputValue(testId: string, value: string) {
      if (testId === "book-dir-input") await revealManualPath();
      await waitFor(
        () =>
          evalJs<boolean>(
            `(() => {
              const el = document.querySelector(${JSON.stringify(`[data-testid=${JSON.stringify(testId)}]`)});
              if (!el) return false;
              const prototype = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
              const setter = Object.getOwnPropertyDescriptor(prototype, "value").set;
              setter.call(el, ${JSON.stringify(value)});
              el.dispatchEvent(new Event("input", { bubbles: true }));
              return true;
            })()`,
          ),
        `setInput [data-testid="${testId}"]`,
      );
    },
    async getTextByTestId(testId: string) {
      return evalJs<string | null>(testId === "chapter-body"
        ? chapterBodyExpression
        : `document.querySelector(${JSON.stringify(selectorFor(testId))})?.textContent ?? null`);
    },
    enqueueDialogPaths(paths: string[]) {
      fs.writeFileSync(opts.dialogQueueFile, JSON.stringify(paths), "utf8");
    },
    readObservations(): ObservationRecord[] {
      return readNdjson<ObservationRecord>(opts.observationFile);
    },
    readMainTripwire(): TripwireEvent[] {
      return readNdjson<TripwireEvent>(mainTripwireFile);
    },
    readUtilityTripwire(): TripwireEvent[] {
      return readNdjson<TripwireEvent>(utilityTripwireFile);
    },
    sampleUtilityOpenFiles(): UtilityProbeSnapshot {
      const spawns = [...harness.readObservations()]
        .reverse()
        .filter((o) => o.event === "utility_spawned" && typeof o.utilityPid === "number");
      if (spawns.length === 0) {
        throw new Error("没有存活 utility 进程可采样");
      }
      const pid = spawns[0]!.utilityPid as number;
      return {
        pid,
        openFiles: readProcessOpenFiles(pid),
        tripwireEvents: readNdjson<TripwireEvent>(utilityTripwireFile),
      };
    },
    async captureScreenshot(fileName: string) {
      fs.mkdirSync(opts.evidenceDir, { recursive: true });
      const shot = await sendCdp<{ data: string }>("Page.captureScreenshot", {
        format: "png",
      });
      const outPath = path.join(opts.evidenceDir, fileName);
      fs.writeFileSync(outPath, Buffer.from(shot.data, "base64"));
      return outPath;
    },
    async close() {
      if (closed) return;
      closed = true;
      page.closeCdp();
      if (childExited()) return;
      child.kill("SIGTERM");
      const exitDeadline = Date.now() + 5000;
      while (!childExited() && Date.now() < exitDeadline) await sleep(60);
      if (!childExited()) child.kill("SIGKILL");
      await waitFor(async () => childExited(), "测试 Electron 退出", 5000);
    },
  };

  try {
    await sendCdp("Page.enable");
    await sendCdp("Runtime.enable");
    await harness.waitFor(
      () => harness.evalJs<boolean>(`Boolean(document.querySelector('[data-testid="session-status-pill"]'))`),
      "React 首屏加载完成",
    );
    if (!opts.m12) {
      await harness.waitFor(
        async () => harness.readObservations().some((o) => o.event === "shell_get_state"),
        "首屏 shell_get_state 完成",
      );
    }
    return harness;
  } catch (error) {
    await harness.close();
    throw error;
  }
}
