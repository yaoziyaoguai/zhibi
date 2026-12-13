import fs from "node:fs";
import path from "node:path";
import type { BookFindResult } from "../../../../packages/zhibi-book/src/types.js";
import { launchDesktopWindow, type DesktopHarness } from "./desktop-harness.js";
import { clickWindow, installRendererObserver, requestOnPort, windowCommand } from "./m12-window.js";

export async function launchSearchWindow(scratch: string, evidenceDir: string, name: string) {
  const controlDir = path.join(scratch, `${name}-control`);
  const homeDir = path.join(scratch, `${name}-home`);
  for (const dir of [evidenceDir, controlDir, homeDir]) fs.mkdirSync(dir, { recursive: true });
  const app = await launchDesktopWindow({ evidenceDir, userDataDir: path.join(scratch, "userData"),
    observationFile: path.join(evidenceDir, "observation.ndjson"), dialogQueueFile: path.join(controlDir, "dialog.json"),
    m12: { controlDir, homeDir } });
  try {
    const network = await installRendererObserver(app);
    const presentation = process.env.ZHIBI_M13_VIEWPORT_DIAGNOSTIC === "1" ? "cdp-viewport-diagnostic" : "foreground-window";
    if (presentation === "cdp-viewport-diagnostic") {
      await app.sendCdp("Page.bringToFront");
    } else {
      windowCommand(controlDir, "focus");
      await app.waitFor(async () => app.readMainTripwire().some((row) => row.kind === "m12_window_command" && row.command === "focus") &&
        await app.evalJs<boolean>(`document.hasFocus() && document.visibilityState === "visible"`), "检索测试窗口获得真实焦点");
    }
    return { app, controlDir, network, presentation };
  } catch (error) {
    await app.close();
    throw error;
  }
}

export const indexStatus = (app: DesktopHarness) => requestOnPort<BookFindResult>(app, "find", { kind: "status" });

export function waitIndexDisplay(app: DesktopHarness, state: "ready" | "unavailable") {
  return app.waitFor(() => app.evalJs<boolean>(`Boolean(document.querySelector('[data-testid="index-progress"][data-state="${state}"]'))`),
    `真实窗口显示索引 ${state}`, 30_000);
}

export async function openSearch(app: DesktopHarness) {
  await clickWindow(app, "search-toggle");
  await app.waitFor(() => app.evalJs<boolean>(`Boolean(document.querySelector('[data-testid="search-query"]'))`), "正文检索面板展开");
}

export async function searchPhrase(app: DesktopHarness, query: string) {
  await app.setInputValue("search-query", query);
  await clickWindow(app, "search-submit");
}

export function waitSearchResult(app: DesktopHarness, chapterId: string, quote: string) {
  return app.waitFor(() => app.evalJs<{ text: string; quote: string; fromU16: number; toU16: number } | null>(`(() => {
    const results = Array.from(document.querySelectorAll('[data-testid="search-result"]'));
    const result = results.find(el => el.dataset.chapterId === ${JSON.stringify(chapterId)} && el.querySelector('mark').textContent === ${JSON.stringify(quote)});
    if (!result) return null;
    return { text: result.textContent, quote: result.querySelector('mark').textContent,
      fromU16: Number(result.dataset.fromU16), toU16: Number(result.dataset.toU16) };
  })()`), `检索显示 ${chapterId} 原句`);
}

export async function readSelection(app: DesktopHarness) {
  return app.evalJs<{ text: string; line: string | null }>(`(() => {
    const selection = window.getSelection();
    return { text: selection.toString(), line: selection.anchorNode?.parentElement?.closest('.cm-line')?.textContent ?? null };
  })()`);
}

export async function waitSelectedQuote(app: DesktopHarness, chapterId: string, quote: string) {
  await app.waitFor(async () => await app.getTextByTestId("doc-id") === chapterId &&
    (await readSelection(app)).text === quote, `CM6 在 ${chapterId} 选中完整原句`);
}