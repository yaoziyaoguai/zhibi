import fs from "node:fs";
import path from "node:path";
import { expect, it } from "vitest";
import { ProfileStore } from "../src/main/profile-store.js";
import { chord, clickWindow, focusWritingWindow, insertText, openBook, waitBody, waitForEditorFrames } from "./support/m12-window.js";
import { authorFiles, configureProfiles, exists, instruct, nextWire, release, respond, savedChapter, screenshot, selectFormal, selectOption, type StudioSession,
  studioSample, studioWindow, submit, viewports, waitCandidate, wires, writeChapters, writeEvidence } from "./support/m15-window.js";
import { ferryReply } from "./support/m15-ferry.js";

const first = "雾还没散，船已从江心靠过来。\n\n阿澄抿了抿嘴，把一枚旧铜扣缝进衣领。\n\n“这条船明天还来吗？”";
const second = "她解开衣领，从夹层摸出那枚铜扣。";
function sampleBook(name: string, size: typeof viewports[number]) {
  const sample = studioSample(name, size);
  writeChapters(sample.book, [
    { id: "ch_dawn", order: 1, title: "靠岸以前", body: first },
    { id: "ch_collar", order: 2, title: "迟到的船", body: second },
    { id: "ch_fog", order: 3, title: "雾里的回声", body: "晚班船的灯，在雾里一盏盏亮起来。" },
  ], "渡口的铜扣");
  return sample;
}

for (const size of viewports) {
  it.runIf(process.platform === "darwin")(`伴写 · ${size.width} 圈选、原位看稿、正式采纳与手改保护`, async () => {
    const sample = sampleBook("side", size);
    try {
      await studioWindow(sample, "writing", async (session) => {
        const { app, phaseDir } = session;
        const click = (id: string) => clickWindow(app, id);
        await openBook(app, sample.book, "ch_dawn");
        const firstLineTop = () => app.evalJs<number>("document.querySelector('.cm-content > .cm-line').getBoundingClientRect().top");
        await waitForEditorFrames(app);
        const top = await firstLineTop();
        await selectFormal(app, "抿了抿嘴");
        await waitForEditorFrames(app);
        expect(Math.abs(await firstLineTop() - top), "圈选时原文留在原位").toBeLessThanOrEqual(1);
        await app.evalJs("window.originalEditor = document.querySelector('.cm-content'); true");
        await click("studio-polish-formal");
        await waitForEditorFrames(app);
        await app.waitFor(() => exists(app, "companion-header"), "选区伴写", 2500);
        await instruct(app, "改成一个更轻的动作。");
        const geometry = () => app.evalJs<{ same: boolean; left: number; width: number; adjacent: boolean; lines: number; clipped: boolean }>(`(() => {
          const editor = document.querySelector('.cm-content'), paper = document.querySelector('.formal-stage');
          const left = paper.getBoundingClientRect(), right = document.querySelector('[data-testid=studio-desk]').getBoundingClientRect();
          return { same: editor === window.originalEditor, left: left.width, width: right.width, adjacent: left.right <= right.left,
            lines: editor.clientHeight / parseFloat(getComputedStyle(editor).lineHeight),
            clipped: [...document.querySelectorAll('[data-testid=studio-composer], [data-testid=companion-header]')].some(x=>x.scrollWidth>x.clientWidth+1) };
        })()`);
        const measured = await geometry();
        const distance = await app.evalJs<number>(`(() => {
          const methods = document.querySelector('.companion-methods').getBoundingClientRect();
          const composer = document.querySelector('[data-testid=studio-composer]').getBoundingClientRect();
          return composer.top - methods.bottom;
        })()`);
        expect(distance, "输入框不能盖住精修方式").toBeGreaterThanOrEqual(0);
        expect(distance, "精修方式与输入框应在相邻的两行").toBeLessThanOrEqual(48);
        expect(measured.same).toBe(true);
        expect(measured.clipped).toBe(false);
        if (size.width === 1380) {
          expect(await app.evalJs("document.querySelector('.companion-mark')?.textContent")).toBe("抿了抿嘴");
          expect(measured.left).toBeGreaterThan(480);
          expect(measured.width).toBeGreaterThanOrEqual(360);
          expect(measured.width).toBeLessThanOrEqual(440);
          expect(measured.adjacent).toBe(true);
          expect(measured.lines).toBeGreaterThanOrEqual(5);
        } else {
          expect(measured.left).toBeGreaterThan(420);
          expect(measured.width).toBeGreaterThanOrEqual(360);
          expect(measured.adjacent).toBe(true);
          await click("studio-close");
          await waitBody(app, first);
          await click("studio-resume");
          expect(await app.evalJs("document.querySelector('[data-testid=studio-instruction]').value")).toBe("改成一个更轻的动作。");
        }
        writeEvidence(phaseDir, "geometry.json", { ...measured, methodGap: distance });
        expect(await app.getTextByTestId("companion-anchor")).toContain("抿了抿嘴");
        await screenshot(app, "01-伴写");
        await click("companion-expand");
        await click("companion-collapse");
        expect((await geometry()).same).toBe(true);
        await click("studio-submit");
        await configureProfiles(app, true);
        await app.waitFor(() => app.evalJs<boolean>("!!document.querySelector('[data-testid=studio-profile]')?.value"), "档案就绪");
        expect(wires(app)).toHaveLength(0);
        const request = await submit(session);
        expect(request.body).toContain("抿了抿嘴");
        respond(session, ferryReply);
        const ref = await waitCandidate(app, "垂下眼");
        await screenshot(app, "02-待采用");
        await click("studio-adopt");
        const changed = first.replace("抿了抿嘴", "垂下眼");
        await savedChapter(session, changed, "同屏采纳", ref);
        await app.evalJs("document.querySelector('.cm-content').focus()");
        await chord(app, "z");
        await waitBody(app, first);
        await chord(app, "s");
        await savedChapter(session, first, "撤销");
        await chord(app, "z", true);
        await waitBody(app, changed);
        await chord(app, "s");
        await savedChapter(session, changed, "重做");
        await selectFormal(app, "垂下眼");
        await click("studio-polish-formal");
        await instruct(app, "换一种反应。");
        await submit(session);
        respond(session, ferryReply);
        if (size.width === 1000) await click("studio-close");
        await selectFormal(app, "垂下眼");
        await insertText(app, "按住衣领");
        await chord(app, "s");
        const edited = changed.replace("垂下眼", "按住衣领");
        await savedChapter(session, edited, "等待时手改");
        release(session);
        if (size.width === 1000) await click("studio-resume");
        await waitCandidate(app, "捻了捻手指");
        await click("studio-adopt");
        await app.waitFor(() => app.evalJs<boolean>("!!document.querySelector('[data-testid=studio-feedback][data-error=true]')"), "旧建议与当前手改冲突");
        await screenshot(app, "03-保留当前文字");
        await click("companion-expand");
        await click("studio-close");
        await waitBody(app, edited);
        expect((await geometry()).same).toBe(true);
        await click("chapter-item-ch_collar");
        await waitBody(app, second);
        await selectFormal(app, "从夹层摸出");
        await click("studio-resume");
        if (!(await exists(app, "studio-instruction"))) await click("studio-expand");
        await instruct(app, "只改这个动作。");
        await click("studio-preview");
        await app.waitFor(async () => await exists(app, "studio-confirm-send") ||
          await app.evalJs<boolean>("!!document.querySelector('[data-testid=studio-feedback][data-error=true]')"), "宽工作台新选区");
        expect((await app.getTextByTestId("studio-feedback")) ?? "").not.toContain("正式稿已变化");
        expect(await app.getTextByTestId("studio-material-preview")).toContain("从夹层摸出");
        await click("studio-hide-panel");
        await click("studio-close");
        await click("chapter-item-ch_dawn");
        await waitBody(app, edited);
        expect(wires(app)).toHaveLength(2);
        await selectFormal(app, "按住衣领");
        await click("studio-check-passage");
        await app.waitFor(() => exists(app, "studio-review-mode"), "已切入原句审稿");
        for (let i = 0; i < 2; i++) {
          expect(await app.evalJs("document.querySelector('[data-testid=studio-review-mode]')?.value")).toBe("blind");
          await submit(session);
          respond(session, (wire) => {
            expect(wire.body).toContain("检查阅读效果");
            expect(wire.body).toContain("按住衣领");
            expect(wire.body).not.toContain("换一种反应");
            return { text: JSON.stringify({ opinions: [] }) };
          });
          await app.waitFor(() => app.evalJs<boolean>("document.querySelector('.zstudio-panel h2')?.textContent==='审稿意见'"), "原句审稿完成");
          await click("studio-hide-panel");
        }
        expect(wires(app)).toHaveLength(4);
        await click("studio-close");
        await click("chapter-item-ch_collar");
        await waitBody(app, second);
        await click("studio-resume");
        expect(await app.evalJs("document.querySelector('[data-testid=studio-desk]').dataset.side")).toBe("false");
        await click("studio-close");
        await click("chapter-item-ch_dawn");
        await waitBody(app, edited);
        await click("studio-resume");
        await app.waitFor(() => exists(app, "companion-header"), "返回同版原章");
        expect(await app.getTextByTestId("companion-header")).not.toContain("正文已变");
        if (size.width === 1380) expect(await app.evalJs("document.querySelector('.companion-mark')?.textContent")).toBe("按住衣领");
        await click("studio-preview");
        await app.waitFor(() => exists(app, "studio-confirm-send"), "再次预览");
        if (size.width === 1380) {
          await selectFormal(app, "按住衣领");
          await insertText(app, "拍拍衣领");
          await app.waitFor(async () => !(await exists(app, "studio-confirm-send")), "手改立即作废预览");
          expect(await app.getTextByTestId("studio-feedback")).toContain("预览已失效");
          await chord(app, "s");
          await savedChapter(session, edited.replace("按住衣领", "拍拍衣领"), "预览后手改");
          expect(await app.evalJs("document.activeElement.matches('.cm-content')")).toBe(true);
          for (const type of ["keyDown", "keyUp"]) await app.sendCdp("Input.dispatchKeyEvent", { type, key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
          await app.waitFor(() => exists(app, "studio-resume"), "从正文收起伴写");
        }
      });
    } finally {
      fs.rmSync(sample.scratch, { recursive: true });
    }
  }, 90_000);

  it.runIf(process.platform === "darwin")(`伏笔与卷章 · ${size.width} 取消、正式登记、回收、撤销和移动`, async () => {
    const sample = sampleBook("continuity", size);
    try {
      await studioWindow(sample, "maintenance", async ({ app, book }) => {
        const click = async (id: string) => {
          await clickWindow(app, id);
          if (id === "maintenance-apply") {
            await app.waitFor(() => app.evalJs<boolean>("!document.querySelector('dialog.maintenance[open]') || !!document.querySelector('dialog.maintenance [role=alert]')"), "维护回执");
            const failure = await app.evalJs<string | null>("document.querySelector('dialog.maintenance [role=alert], [data-testid=read-error-banner]')?.innerText ?? null");
            if (failure) {
              await screenshot(app, "未写入");
              throw new Error(failure);
            }
          }
        };
        await openBook(app, book, "ch_dawn");
        const before = authorFiles(book);
        await selectFormal(app, "一枚旧铜扣");
        expect(await exists(app, "thread-plant")).toBe(true);
        await click("thread-plant");
        await click("maintenance-note");
        await insertText(app, "铜扣是船票的另一半");
        await click("maintenance-preview");
        await app.waitFor(() => exists(app, "maintenance-apply"), "预览");
        expect(authorFiles(book)).toEqual(before);
        await screenshot(app, "01-埋伏笔");
        await click("maintenance-apply");
        await click("nav-threads");
        await app.waitFor(() => exists(app, "studio-thread"), "新伏笔");
        expect(await app.getTextByTestId("thread-summary")).not.toContain("铜扣是船票的另一半");
        await click("nav-chapters");
        await click("chapter-item-ch_collar");
        await waitBody(app, second);
        await selectFormal(app, "那枚铜扣");
        await click("nav-threads");
        await click("thread-summary");
        await click("thread-resolve");
        await click("maintenance-apply");
        await app.waitFor(() => exists(app, "thread-reopen"), "回收完成");
        const resolved = authorFiles(book);
        expect(resolved["outline.yaml"]).not.toBe(before["outline.yaml"]);
        await click("nav-chapters");
        async function hoverChapter() {
          const point = await app.evalJs<{ x: number; y: number }>(`(() => {
            const rect = document.querySelector('[data-testid=chapter-item-ch_collar]').getBoundingClientRect();
            return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
          })()`);
          await app.sendCdp("Input.dispatchMouseEvent", { type: "mouseMoved", ...point });
        }
        await hoverChapter();
        await click("chapter-up-ch_collar");
        await app.waitFor(() => exists(app, "maintenance-blocked"), "回收不能早于埋下");
        await screenshot(app, "02-时间矛盾");
        await click("maintenance-cancel");
        expect(authorFiles(book)).toEqual(resolved);
        await click("nav-threads");
        if (!(await exists(app, "thread-reopen"))) await click("thread-summary");
        await click("thread-reopen");
        await click("maintenance-apply");
        await app.waitFor(() => exists(app, "thread-resolve"), "撤销回收");
        await click("nav-chapters");
        await hoverChapter();
        await click("chapter-up-ch_collar");
        await app.waitFor(() => exists(app, "maintenance-apply"), "章序预览");
        await screenshot(app, "03-换序预览");
        await click("maintenance-apply");
        await app.waitFor(() => app.evalJs<boolean>("document.querySelector('[data-chapter-id]').dataset.chapterId==='ch_collar'"), "卷内顺序已更新");
        await waitBody(app, second);
        await screenshot(app, "04-换序完成");
        expect(wires(app)).toEqual([]);
        expect(fs.readFileSync(path.join(book, "outline.yaml"), "utf8")).toContain("铜扣是船票的另一半");
      });
      await studioWindow(sample, "reopened", async ({ app }) => {
        await openBook(app, sample.book, "ch_collar");
        expect(await app.evalJs("document.querySelector('[data-chapter-id]').dataset.chapterId")).toBe("ch_collar");
        await clickWindow(app, "nav-threads");
        await clickWindow(app, "thread-summary");
        await clickWindow(app, "studio-thread-source");
        await waitBody(app, first);
        expect(wires(app)).toEqual([]);
      });
    } finally {
      fs.rmSync(sample.scratch, { recursive: true });
    }
  }, 90_000);
}

async function manage(session: StudioSession, actions: readonly { id: number; alias?: string; state?: "active" | "disabled" }[]) {
  const { app } = session;
  await clickWindow(app, "profile-manage");
  const page = await app.connectPage("/profile/index.html");
  const closed = () => app.readMainTripwire().filter((row) => row.kind === "m12_window_closed").length;
  const before = closed();
  try {
    await page.waitFor(() => page.evalJs<boolean>("document.querySelectorAll('.profile-card').length===2"), "两个非敏感档案摘要");
    for (const { id, alias, state } of actions) {
      const card = ".profile-card[data-profile-id=compatible-" + id + "]";
      const act = async (name: string) => {
        const selector = JSON.stringify(card + " [data-action=" + name + "]");
        await page.waitFor(() => page.evalJs<boolean>("document.querySelector(" + selector + ")?.disabled === false"), name);
        await page.evalJs("document.querySelector(" + selector + ").click()");
      };
      if (alias !== undefined) {
        await act("rename");
        await page.evalJs(`(() => { const field=document.querySelector('${card} input');
          field.value=${JSON.stringify(alias)}; field.dispatchEvent(new Event("input",{bubbles:true})); })()`);
        await act("rename-save");
        await page.waitFor(() => page.evalJs<boolean>(`document.querySelector('${card}').innerText.includes(${JSON.stringify(alias)}) && !document.querySelector('${card} input')`), "保存名称");
      }
      if (state !== undefined) {
        await act("toggle-enabled");
        await page.waitFor(() => page.evalJs<boolean>(`document.querySelector('${card}').dataset.state==='${state}'`), "停用或恢复完成");
      }
    }
    expect(await page.evalJs("document.querySelector('#profile-key').value.length")).toBe(0);
    expect(await page.evalJs("document.documentElement.scrollWidth <= innerWidth")).toBe(true);
    if (actions.length === 2 && actions[0]?.alias) {
      // 此次只打开过管理列表。没有录入凭据，不从受信页读取或记录输入框内容。
      const layouts = [];
      for (const [width, height] of [[840, 570], [554, 472]] as const) {
        await page.sendCdp("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: false });
        const layout = await page.evalJs<{ width: number; height: number; overflow: number; actions: boolean }>(`(() => {
          const actions = [...document.querySelectorAll("button[data-action], #profile-save, #profile-return")];
          return { width: innerWidth, height: innerHeight, overflow: document.documentElement.scrollWidth-innerWidth,
            actions: actions.length>=6 && actions.every(item => {
              item.scrollIntoView({block:"nearest"});
              const b=item.getBoundingClientRect();
              return b.width>=24 && b.height>=24 && b.left>=0 && b.right<=innerWidth+1 &&
                item.contains(document.elementFromPoint(b.left+b.width/2,b.top+b.height/2));
            }) };
        })()`);
        await page.evalJs("document.querySelector('.profile-card')?.scrollIntoView({block:'center'})");
        const shot = await page.sendCdp<{ data: string }>("Page.captureScreenshot", { format: "png" });
        fs.writeFileSync(path.join(session.phaseDir, "档案列表-" + width + ".png"), Buffer.from(shot.data, "base64"));
        layouts.push(layout);
        expect(layout).toEqual({ width, height, overflow: 0, actions: true });
      }
      await page.sendCdp("Emulation.clearDeviceMetricsOverride");
      writeEvidence(session.phaseDir, "profiles-layout.json", layouts);
    }
    try { await page.evalJs("document.querySelector('#profile-close').click()"); }
    catch (error) {
      if (!(error instanceof Error) || error.message !== "CDP Runtime.evaluate: 窗口连接已关闭") throw error;
    }
    await app.waitFor(() => closed() === before + 1, "档案窗关闭");
  } finally { page.closeCdp(); }
  await app.sendCdp("Page.bringToFront");
  await focusWritingWindow(app);
}

for (const size of viewports) {
  it.runIf(process.platform === "darwin")(`档案 · ${size.width} 改名、作废预览、恢复重选与工具续轮停发`, async () => {
    const sample = sampleBook("profiles", size);
    const instruction = "改成一个更轻的动作。";
    try {
      await studioWindow(sample, "aliases", async (session) => {
        const { app } = session;
        const click = (id: string) => clickWindow(app, id);
        const choice = () => app.evalJs<string>("document.querySelector('[data-testid=studio-profile]').value");
        const before = authorFiles(sample.book);
        await openBook(app, sample.book, "ch_dawn");
        await selectFormal(app, "抿了抿嘴");
        await click("studio-polish-formal");
        await instruct(app, instruction);
        await click("studio-submit");
        await configureProfiles(app, true);
        await app.waitFor(async () => await choice() === "compatible-1", "新档案就绪");
        await click("studio-preview");
        await app.waitFor(() => exists(app, "studio-confirm-send"), "首次预览");
        // 另一实例在预览之后改名，不经过本窗的推送。Main 的拒收也必须带回最新状态。
        const forbidden = (): never => { throw new Error("元数据更新不能读写密钥"); };
        const other = new ProfileStore(sample.userDataDir, { isEncryptionAvailable: () => true,
          getSelectedStorageBackend: forbidden, encryptString: forbidden, decryptString: forbidden }, "darwin");
        const externalName = "夜班渡船";
        expect(other.rename({ id: "compatible-1", alias: externalName, expectedRevision: other.listForWindow().revision }).ok).toBe(true);
        await click("studio-confirm-send");
        await app.waitFor(async () => (await app.getTextByTestId("studio-profile"))?.includes(externalName) &&
          !(await exists(app, "studio-confirm-send")), "失效确认推回当前档案名");
        expect(await app.evalJs("document.querySelector('[data-testid=studio-instruction]').value")).toBe(instruction);
        expect(wires(app)).toHaveLength(0);
        await screenshot(app, "00-外部改名后拒发");
        await click("studio-preview");
        await app.waitFor(() => exists(app, "studio-confirm-send"), "外部改名后显式重新预览");
        await manage(session, [{ id: 1, alias: "渡口初稿" }, { id: 2, alias: "船上的对白" }]);
        expect(await exists(app, "studio-confirm-send")).toBe(false);
        expect(await app.getTextByTestId("studio-profile")).toContain("渡口初稿");
        await click("studio-preview");
        await app.waitFor(() => exists(app, "studio-confirm-send"), "改名后预览");
        await manage(session, [{ id: 1, state: "disabled" }]);
        expect(await exists(app, "studio-confirm-send")).toBe(false);
        expect(await choice()).toBe("");
        expect(await app.getTextByTestId("studio-feedback")).toContain("已停用");
        await screenshot(app, "01-停用不转投");
        await manage(session, [{ id: 1, state: "active" }]);
        expect(await choice()).toBe("");
        expect(await app.evalJs("document.querySelector('[data-testid=studio-instruction]').value")).toBe(instruction);
        expect(await app.getTextByTestId("companion-anchor")).toContain("抿了抿嘴");
        expect(app.readMainTripwire().filter((row) => row.kind === "safe_storage_call" && String(row.method).includes("decrypt"))).toEqual([]);
        expect(wires(app)).toHaveLength(0);
        await selectOption(app, "studio-profile", "compatible-2");
        const sent = await submit(session, "compatible-2");
        expect(sent.body).toContain(instruction);
        expect(sent.body).not.toContain("船上的对白");
        respond(session, ferryReply);
        await waitCandidate(app, "垂下眼");
        expect(authorFiles(sample.book)).toEqual(before);
        await click("studio-close");
        await waitForEditorFrames(app);
        await selectFormal(app, "一枚旧铜扣");
        await click("studio-discuss-quote");
        await instruct(app, "查查铜扣在前文中有何用处。");
        await click("studio-preview");
        await app.waitFor(() => exists(app, "studio-confirm-send"), "选句讨论预览");
        if (await exists(app, "studio-blocked")) {
          await screenshot(app, "讨论被阻止");
          throw new Error(await app.getTextByTestId("studio-material-preview") ?? "讨论缺少取材预览");
        }
        await click("studio-confirm-send");
        const wire = await nextWire(session, "compatible-2");
        expect(wire.body).toContain("一枚旧铜扣");
        expect(wire.body).not.toContain("这条船明天还来吗");
        await manage(session, [{ id: 2, state: "disabled" }, { id: 2, state: "active" }]);
        respond(session, (request) => {
          const query = request.body.match(/一枚旧铜扣/u)?.[0];
          if (!query) throw new Error("请求没有选区引文");
          return { toolQuery: query };
        });
        await app.waitFor(() => app.evalJs<boolean>("window.studioTrace.stream.some(x => x.event==='terminal' && x.state==='failed' && x.message.includes('档案'))"), "已停用的档案不再续轮");
        expect(wires(app)).toHaveLength(2);
        expect(authorFiles(sample.book)).toEqual(before);
        await screenshot(app, "02-后续中止");
      });
      await studioWindow(sample, "persisted", async ({ app }) => {
        await openBook(app, sample.book, "ch_dawn");
        const state = await app.evalJs<{ profiles: { displayName: string; configured: boolean }[] }>("window.zhibiShell.getState()");
        expect(state.profiles.map((p) => [p.displayName, p.configured])).toEqual([["渡口初稿", true], ["船上的对白", true]]);
        expect(wires(app)).toEqual([]);
      });
    } finally { fs.rmSync(sample.scratch, { recursive: true }); }
  }, 110_000);
}

for (const size of viewports) {
  it.runIf(process.platform === "darwin")(`伴写 · ${size.width} 长段跨行、重复句、查前文和审稿保留同一处阅读位置`, async () => {
    const sample = studioSample("passage", size);
    const quote = "她又敲了一下。\n𠮷字还在。";
    const body = Array.from({ length: 38 }, (_, i) => "江风把雨吹进廊里。".repeat(6) + "门牌上写着" + (i + 1) +
      "号。她又敲了一下。\n𠮷字还在。第" + (i + 1) + "扇门后，雨还在下。").join("\n");
    writeChapters(sample.book, [
      { id: "old", title: "雨声", body: "她把伞放在了码头。", order: 1 },
      { id: "long", title: "敲门", body, order: 2 },
    ], "三十八次敲门");
    try {
      const folders = ["江北", "南岸", "西渡"];
      const recentBooks = folders.map((name, i) => ({
        title: "归航记", lastOpenedAt: Date.now() - i * 1000,
        bookDir: path.join(sample.scratch, name, "同一项目", "人物对白草稿和回看", "归航记"),
      }));
      fs.mkdirSync(sample.userDataDir, { recursive: true });
      fs.writeFileSync(path.join(sample.userDataDir, "shell-config.json"), JSON.stringify({ recentBooks }), { flag: "wx" });
      await studioWindow(sample, "reread", async ({ app, book, phaseDir }) => {
        const click = (id: string) => clickWindow(app, id);
        await app.waitFor(() => app.evalJs<boolean>("document.querySelectorAll('[data-testid=recent-book-item]').length === 3"), "同名书架");
        const paths = await app.evalJs<Array<{ full: string; visible: string; clipped: boolean }>>(`(() =>
          [...document.querySelectorAll('.recent-chip-path')].map(node => ({
            full: node.textContent, visible: node.querySelector('.path-tail').textContent,
            clipped: node.scrollWidth > node.clientWidth + 1 || node.scrollHeight > node.clientHeight + 1,
          })))()`);
        expect(paths.map(p => p.full)).toEqual(recentBooks.map(item => item.bookDir));
        for (const [i, folder] of folders.entries()) {
          expect(paths[i]!.visible).toContain(folder);
          expect(paths[i]!.clipped).toBe(false);
        }
        writeEvidence(phaseDir, "shelf-paths.json", paths);
        await screenshot(app, "00-同名书架");
        await openBook(app, book, "old");
        await click("chapter-item-long");
        await app.waitFor(() => app.evalJs<boolean>("document.querySelector('[data-testid=doc-id]')?.textContent==='long'"), "长章打开");
        const before = authorFiles(book);
        await app.waitFor(() => app.evalJs<boolean>(`(() => {
          const paper=document.querySelector(".formal-stage"); paper.scrollTop=paper.scrollHeight;
          return paper.scrollTop > 500 && document.querySelector(".cm-line:last-child")?.textContent.includes("第38扇门后");
        })()`), "完整章尾");
        await waitForEditorFrames(app);
        await app.evalJs(`(() => {
          const editor=document.querySelector(".cm-content"); editor.focus({preventScroll:true});
          const end=editor.querySelector(".cm-line:last-child"), start=end.previousElementSibling;
          const range=document.createRange();
          range.setStart(start.firstChild, start.textContent.lastIndexOf("她又敲"));
          range.setEnd(end.firstChild, "𠮷字还在。".length);
          const selection=window.getSelection(); selection.removeAllRanges(); selection.addRange(range);
        })()`);
        await waitForEditorFrames(app);
        const pos = () => app.evalJs<{ top: number; selection: string; view: number }>(`(() => {
          const paper=document.querySelector(".formal-stage");
          return {top:paper.scrollTop, selection:getSelection().toString(), view:getSelection().getRangeAt(0).getBoundingClientRect().top};
        })()`);
        const original = await pos();
        // 卷末选中时，固定工具栏也不能盖住视口上沿正在读的字。
        const covered = await app.evalJs<boolean>(`(() => {
          const top = document.querySelector('.formal-stage').getBoundingClientRect().top;
          const tools = document.querySelector('.zstudio-selection').getBoundingClientRect();
          const range = document.createRange();
          range.selectNodeContents(document.querySelector('.cm-content'));
          return Array.from(range.getClientRects()).some(r => r.width > 0 && r.top >= top &&
            r.top < tools.bottom && r.bottom > tools.top && r.left < tools.right && r.right > tools.left);
        })()`);
        expect(covered, "选区工具不能遮住卷末上沿的正文").toBe(false);
        expect(original.selection).toBe(quote);
        expect(original.top).toBeGreaterThan(500);
        await click("studio-check-passage");
        await app.waitFor(() => exists(app, "companion-header"), "审稿侧栏");
        expect(await app.getTextByTestId("companion-anchor")).toBe(quote);
        await instruct(app, "这里需要加一段对白吗？");
        await click("studio-reference");
        await app.waitFor(async () => await app.getTextByTestId("studio-pinned-text") === "她把伞放在了码头。", "参考前一章");
        await click("studio-hide-panel");
        await click("reading-toggle");
        await click("reading-day");
        await click("reading-22");
        await click("reading-toggle");
        await selectOption(app, "studio-review-mode", "continuity");
        await screenshot(app, "01-温纸跨行审稿");
        await click("studio-preview");
        await app.waitFor(() => exists(app, "studio-confirm-send"), "审稿预览");
        const opaque = await app.evalJs<boolean>(`(() => {
          const panel = document.querySelector('.zstudio-panel');
          return getComputedStyle(panel).opacity === '1' &&
            panel.getAnimations().every(animation => animation.effect.getKeyframes()
              .every(frame => frame.opacity === undefined || Number(frame.opacity) === 1));
        })()`);
        expect(opaque, "切到预览时，面板不能透出下面的文字").toBe(true);
        expect(await exists(app, "studio-blocked")).toBe(false);
        expect(await app.getTextByTestId("studio-material-preview")).toContain(quote);
        await click("studio-hide-panel");
        await click("studio-settings");
        await click("studio-restricted");
        await click("studio-lenses-off");
        await click("studio-hide-panel");
        await click("companion-retake");
        await app.waitFor(() => app.evalJs<boolean>("!document.querySelector('[data-testid=companion-review]').disabled"), "更新原选区");
        expect(await app.evalJs("document.querySelector('[data-testid=studio-review-mode]').value")).toBe("continuity");
        await click("companion-revise");
        await click("studio-settings");
        expect(await app.evalJs("document.querySelector('[data-testid=studio-restricted]').checked")).toBe(true);
        expect(await app.evalJs("document.querySelector('[data-testid=studio-lenses-off]').getAttribute('aria-pressed')")).toBe("true");
        await click("studio-hide-panel");
        await click("companion-expand");
        await click("companion-collapse");
        await click("companion-method-dialogue");
        expect(await app.evalJs("document.querySelector('[data-testid=studio-instruction]').value")).toBe("这里需要加一段对白吗？");
        await screenshot(app, "02-对白精修");
        await click("reading-toggle");
        await click("reading-18");
        await click("reading-toggle");
        await click("studio-close");
        await waitForEditorFrames(app);
        const returned = await pos();
        writeEvidence(phaseDir, "position.json", { original, returned });
        expect(returned.selection).toBe(quote);
        expect(Math.abs(returned.view - original.view)).toBeLessThanOrEqual(2);
        expect(authorFiles(book)).toEqual(before);
        expect(wires(app)).toEqual([]);
      });
    } finally { fs.rmSync(sample.scratch, { recursive: true }); }
  }, 60_000);
}
