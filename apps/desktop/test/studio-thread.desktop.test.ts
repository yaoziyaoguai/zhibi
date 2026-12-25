import fs from "node:fs";
import path from "node:path";
import { expect, it } from "vitest";
import { clickWindow, openBook } from "./support/m12-window.js";
import { authorFiles, configureProfiles, exists, instruct, nextWire, respond, screenshot, studioSample, studioWindow, submit, wires,
  writeChapters } from "./support/m15-window.js";
import { waitIndexDisplay } from "./support/m13-window.js";

it.runIf(process.platform === "darwin")("伏笔原句开主题与本轮专业选择相互独立，隐私章记和未选材料始终留在本机", async () => {
  const sample = studioSample("m15-threads", { width: 1000, height: 660 });
  const visible = "小满把瓷勺倒扣在笼屉边。";
  const secret = "木匣里另放着祖母的老账本。";
  try {
    writeChapters(sample.book, [{ id: "ch_kitchen", order: 10, title: "桂花糕", body: `${visible}\n天色刚亮。` }]);
    const outline = path.join(sample.book, "outline.yaml");
    const original = fs.readFileSync(outline, "utf8");
    fs.writeFileSync(outline, original.replace("foreshadows: []", `foreshadows: ${JSON.stringify([
      { id: "hint", note: secret, plantedAt: { chapter: "ch_kitchen", after: visible } },
    ])}`));
    const before = authorFiles(sample.book);
    await studioWindow(sample, "from-quote", async (session) => {
      const { app } = session;
      await openBook(app, sample.book, "ch_kitchen");
      await waitIndexDisplay(app, "ready");
      await clickWindow(app, "nav-threads");
      expect(await app.getTextByTestId("thread-summary")).not.toContain(secret);
      expect(await app.evalJs("document.body.innerText")).not.toContain(secret);
      await clickWindow(app, "thread-summary");
      expect(await app.getTextByTestId("studio-thread")).toContain(secret);
      await clickWindow(app, "studio-thread-source");
      await app.waitFor(() => app.evalJs<boolean>(`window.getSelection().toString() === ${JSON.stringify(visible)}`), "定位伏笔原句");
      await clickWindow(app, "studio-thread-discuss");
      await instruct(app, "用回忆写这个动作的后果，先聊人物关系。");
      await clickWindow(app, "studio-submit");
      await configureProfiles(app);
      await clickWindow(app, "studio-lenses");
      await clickWindow(app, "studio-lens-mystery");
      await clickWindow(app, "studio-lens-perspective");
      await clickWindow(app, "studio-hide-panel");
      await clickWindow(app, "studio-preview");
      await app.waitFor(() => exists(app, "studio-remove-lens-mystery"), "可在实际发送前撤下专业方法");
      expect(await app.getTextByTestId("studio-material-preview")).not.toContain(secret);
      await clickWindow(app, "studio-remove-lens-mystery");
      await app.waitFor(() => exists(app, "studio-remove-lens-perspective"), "保留本次选中的角色认知");
      await screenshot(app, "从伏笔原句到专业辅助");
      expect(wires(app)).toHaveLength(0);
      await clickWindow(app, "studio-confirm-send");
      const question = await nextWire(session);
      expect(question.body).toContain(visible);
      expect(question.body).toContain("角色认知");
      expect(question.body).not.toContain("悬疑线索");
      expect(question.body).not.toContain(secret);
      respond(session, ({ messages, body }) => {
        expect(messages[0]!.content).toContain("角色认知");
        expect(messages[1]!.content).toContain("用回忆写这个动作的后果，先聊人物关系。");
        expect(body).not.toContain(secret);
        expect(body).not.toContain("悬疑线索");
        const clue = String(messages[1]!.content).match(/小满把([^。]+)倒扣在笼屉边。/u);
        if (clue === null) throw new Error("缺少已选择的正式伏笔原句");
        return { text: JSON.stringify({ reply: `她说小时候常把${clue[1]}藏起来。`, options: [], rules: [], insights: [], projections: [] }) };
      });
      await app.waitFor(() => exists(app, "studio-expertise"), "显示已读讨论");
      await instruct(app, "让祖孙聊天时提到一本科幻杂志，只聊语气。");
      await clickWindow(app, "studio-lenses");
      await clickWindow(app, "studio-lenses-off");
      await clickWindow(app, "studio-hide-panel");
      const plain = await submit(session);
      expect(plain.body).not.toMatch(/科技推演|角色认知|悬疑线索|社会演化/u);
      expect(plain.body).not.toContain(secret);
      respond(session, ({ messages, body }) => {
        expect(messages[1]!.content).toContain("让祖孙聊天时提到一本科幻杂志，只聊语气。");
        expect(body).not.toMatch(/科技推演|角色认知|悬疑线索|社会演化/u);
        expect(body).not.toContain(secret);
        return { text: JSON.stringify({ reply: "可以从祖孙俩说话的停顿入手。", options: [] }) };
      });
      await app.waitFor(async () => (await app.getTextByTestId("studio-discussion"))?.includes("停顿入手"), "显式关闭后可正常讨论");
      expect(authorFiles(sample.book)).toEqual(before);
    });
  } finally {
    fs.rmSync(sample.scratch, { recursive: true });
  }
}, 75_000);
