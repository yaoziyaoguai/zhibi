import fs from "node:fs";
import path from "node:path";
import { expect, it } from "vitest";
import type { BookEntityDocument } from "@zhibi/book/client";
import { clickWindow, openChapter, requestOnPort, waitForEditorFrames } from "./support/m12-window.js";
import {
  authorFiles, chapter, configureProfiles, exists, instruct, nextWire, respond, screenshot, selectFormal, selectOption,
  studioSample, studioWindow, viewports, waitCandidate, wires, writeChapters, writeEvidence,
} from "./support/m15-window.js";

const official = "戏院落了锁，台口只剩一盏小灯。";
const privateFact = "后台的铜盒里有一份旧契。";
const editedFact = "后台的木匣里有一份旧契。";

function theatre(size: typeof viewports[number]) {
  const sample = studioSample("theatre", size);
  writeChapters(sample.book, [{ id: "stage", order: 1, title: "落幕", body: official,
    header: "pov: { mode: third_limited, entity: e_shen }\n" }], "最后一班戏");
  fs.writeFileSync(path.join(sample.book, "codex/e_shen.yaml"),
    "id: e_shen\nkind: character\nname: 沈棠\naliases: [小棠]\nfacts: []\n", { flag: "wx" });
  return sample;
}

for (const size of viewports) it.runIf(process.platform === "darwin")(
  `审计复核 · ${size.width} 分屏保留正文、改指令重新取材、单次发送`, async () => {
    const sample = theatre(size);
    try {
      await studioWindow(sample, "split", async (session) => {
        const { app } = session;
        const click = (id: string) => clickWindow(app, id);
        const before = authorFiles(sample.book);
        app.enqueueDialogPaths([sample.book]);
        await click("open-existing-btn");
        await openChapter(app, "stage");
        await waitForEditorFrames(app);
        expect(await app.getTextByTestId("chapter-pov-badge")).toContain("沈棠");
        await app.evalJs("window.auditPaper = document.querySelector('.cm-content'); true");
        const geometry = [];
        for (const entry of ["studio-open-discuss", "studio-open-draft", "studio-next"]) {
          await click(entry);
          await app.waitFor(() => exists(app, "studio-instruction"), "分屏指令框");
          await waitForEditorFrames(app);
          const layout = await app.evalJs<{ same: boolean; left: number; right: number; width: number; height: number; viewport: number }>(`(() => {
            const editor = document.querySelector('.cm-content');
            const paper = editor.getBoundingClientRect();
            const input = document.querySelector('[data-testid=studio-instruction]').getBoundingClientRect();
            return {same: window.auditPaper === editor, left: paper.left, right: paper.right, width: paper.width,
              height: paper.height, viewport: input.left};
          })()`);
          expect(layout.same).toBe(true);
          expect(layout.width).toBeGreaterThan(170);
          expect(layout.height).toBeGreaterThan(0);
          expect(layout.left).toBeGreaterThanOrEqual(0);
          expect(layout.right).toBeLessThanOrEqual(layout.viewport + 1);
          expect(await app.getTextByTestId("chapter-body")).toContain(official);
          geometry.push({ entry, ...layout });
          await screenshot(app, entry);
          if (entry === "studio-next") {
            await click("studio-expand-wide");
            await app.waitFor(() => app.evalJs<boolean>("document.querySelector('.formal-stage').hidden"), "手动展开宽屏");
            await click("studio-collapse-split");
            await app.waitFor(() => app.evalJs<boolean>("window.auditPaper.getBoundingClientRect().width > 170"), "恢复原编辑器");
          } else await click("studio-close");
        }
        writeEvidence(session.phaseDir, "geometry.json", geometry);
        await click("profile-manage");
        await configureProfiles(app);
        await selectOption(app, "studio-profile", "compatible-1");
        await instruct(app, "继续");
        await app.waitFor(async () => (await app.getTextByTestId("studio-preview"))?.includes("未带入上章原句"), "没有接收视角时先提示空接续");
        await click("studio-submit");
        await app.waitFor(() => exists(app, "studio-confirm-send"), "空接续停在核对面板");
        expect(wires(app)).toEqual([]);
        await click("studio-hide-panel");
        await click("studio-settings");
        await selectOption(app, "studio-pov", "third_limited");
        await selectOption(app, "studio-pov-entity", "e_shen");
        await click("studio-hide-panel");
        await instruct(app, "把戏台搬到河边。");
        const direction = "沿用落幕前的灯光，接着写散场。";
        await instruct(app, direction);
        await app.waitFor(() => app.evalJs<boolean>(
          "Boolean(document.querySelector('[data-testid=studio-preview][data-tone=ready]'))"), "最新材料摘要已就绪");
        expect(wires(app)).toEqual([]);
        await screenshot(app, "ready");
        if (size.width === 1000) {
          await click("studio-submit");
        } else {
          await click("studio-instruction");
          for (const type of ["rawKeyDown", "keyUp"]) await app.sendCdp("Input.dispatchKeyEvent",
            { type, key: "Enter", code: "Enter", modifiers: 4, windowsVirtualKeyCode: 13 });
        }
        const request = await nextWire(session);
        expect(request.body).toContain(direction);
        expect(request.body).not.toContain("搬到河边");
        expect(request.body).toContain(official);
        expect(await exists(app, "studio-confirm-send")).toBe(false);
        const response = "台口的小灯熄了。";
        respond(session, (wire) => {
          expect(wire.body).toContain(direction);
          expect(wire.body).toContain(official);
          return { text: chapter("散场", response) };
        });
        await waitCandidate(app, response);
        expect(wires(app)).toHaveLength(1);
        expect(authorFiles(sample.book)).toEqual(before);
      });
    } finally {
      fs.rmSync(sample.scratch, { recursive: true });
    }
  }, 90_000,
);

it.runIf(process.platform === "darwin")("审计复核 · 人物设定可从侧栏登记和修订，因果排查承接当前人物与选区", async () => {
  const sample = theatre(viewports[1]!);
  try {
    await studioWindow(sample, "facts", async ({ app }) => {
      const click = (id: string) => clickWindow(app, id);
      const read = () => requestOnPort<BookEntityDocument>(app, "read", { id: "e_shen" });
      app.enqueueDialogPaths([sample.book]);
      await click("open-existing-btn");
      await openChapter(app, "stage");
      await click("nav-entities");
      await click("entity-item-e_shen");
      await app.waitFor(() => exists(app, "entity-viewer"), "打开人物名片");
      expect(await app.getTextByTestId("entity-aliases")).toContain("小棠");
      expect(await app.evalJs("document.querySelector('[data-testid=entity-yaml-drawer]').open")).toBe(false);
      await click("entity-add-fact-btn");
      expect(await app.evalJs("document.querySelector('[data-testid=studio-fact-reader]').value")).toBe("private");
      await app.setInputValue("studio-fact-text", privateFact);
      await click("studio-fact-save");
      await app.waitFor(async () => (await app.getTextByTestId("entity-fact-card"))?.includes(privateFact), "新设定落盘");
      const original = await read();
      const saved = original.facts[0]!;
      expect(saved).toMatchObject({ text: privateFact, source: "author", readerFrom: null });
      await click(`entity-edit-fact-${saved.id}`);
      await app.setInputValue("studio-fact-text", editedFact);
      await click("studio-fact-save");
      await app.waitFor(async () => (await app.getTextByTestId("entity-fact-card"))?.includes(editedFact), "修订设定落盘");
      const revised = await read();
      expect(revised.fileHashHex).not.toEqual(original.fileHashHex);
      expect(revised.facts).toEqual([{ ...saved, text: editedFact }]);
      await screenshot(app, "entity");
      await click("nav-threads");
      await click("studio-impact");
      await app.waitFor(() => app.evalJs<boolean>("Boolean(document.querySelector('[data-testid=impact-source]')?.selectedOptions[0]?.textContent.includes('沈棠'))"), "带入当前人物");
      await screenshot(app, "impact");
      await click("impact-close");
      await click("nav-entities");
      await click("new-entity-btn");
      const newcomer = "宋知";
      const firstFact = "每周五都在后台调弦。";
      await app.waitFor(() => exists(app, "studio-fact-new-name"), "直接从侧栏创建人物");
      await app.setInputValue("studio-fact-new-name", newcomer);
      await app.setInputValue("studio-fact-text", firstFact);
      await screenshot(app, "create-entity");
      await click("studio-fact-save");
      await app.waitFor(async () => await app.getTextByTestId("entity-name") === newcomer, "新人物已登记");
      const id = await app.getTextByTestId("doc-id");
      expect(id).toBeTruthy();
      expect(await requestOnPort<BookEntityDocument>(app, "read", { id: id! })).toMatchObject({
        name: newcomer, kind: "entity", entityKind: "character", facts: [{ text: firstFact, source: "author", readerFrom: null }],
      });
      expect(await read()).toEqual(revised);
      await click("nav-chapters");
      await openChapter(app, "stage");
      await selectFormal(app, "台口只剩一盏小灯");
      await click("nav-threads");
      await click("studio-impact");
      await app.waitFor(() => app.evalJs<boolean>("document.querySelector('[data-testid=impact-term]')?.value === '台口只剩一盏小灯'"), "用当前选区作原设定");
      await click("impact-close");
      expect(wires(app)).toHaveLength(0);
      expect(await app.getTextByTestId("chapter-body")).toContain(official);
    });
  } finally {
    fs.rmSync(sample.scratch, { recursive: true });
  }
}, 90_000);
