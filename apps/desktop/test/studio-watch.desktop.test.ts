import fs from "node:fs";
import path from "node:path";
import { expect, it } from "vitest";
import { clickWindow, focusWritingWindow, insertText, openBook, waitForEditorFrames, waitSaveState } from "./support/m12-window.js";
import { adoptNew, archiveStudio, authorFiles, configureProfiles, editCandidate, exists, instruct, nextWire, respond, responseFor, savedChapter,
  screenshot, selectFormal, writeChapters, selectOption, studioSample, studioWindow, submit, topics, viewports, waitCandidate, wires, writeEvidence,
  type StudioSession } from "./support/m15-window.js";
import { anchor, cost, ending, feedback, handover, keep, original, pitch, replacement, revise, samples, scene, secret,
  sequel, watchReply } from "./support/watch-shop.js";

async function fill(session: StudioSession, id: string, value: string) {
  const { app } = session;
  await focusWritingWindow(app);
  await clickWindow(app, id);
  await app.evalJs(`document.querySelector('[data-testid="${id}"]').select()`);
  await waitForEditorFrames(app);
  expect(await app.evalJs("document.activeElement?.dataset.testid")).toBe(id);
  await insertText(app, value);
  expect(await app.evalJs(`document.querySelector('[data-testid="${id}"]').value`)).toBe(value);
}

async function escape(app: StudioSession["app"]) {
  for (const type of ["rawKeyDown", "keyUp"]) {
    await app.sendCdp("Input.dispatchKeyEvent", { type, key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
  }
  await waitForEditorFrames(app);
}

it.runIf(process.platform === "darwin")("空书小窗 · 专注和切书可退回，手建章节直接落在正文", async () => {
  const sample = studioSample("handwriting", { width: 1000, height: 660 });
  try {
    await studioWindow(sample, "shelf", async ({ app, book, phaseDir }) => {
      await screenshot(app, "01-空书架");
      await clickWindow(app, "reading-toggle");
      await clickWindow(app, "reading-day");
      await clickWindow(app, "reading-sans");
      await clickWindow(app, "reading-22");
      await screenshot(app, "01a-温纸排版");
      await escape(app);
      await screenshot(app, "01b-温纸书架");
      await app.setInputValue("book-dir-input", book);
      await app.setInputValue("new-book-title-input", "窗边写生");
      await clickWindow(app, "create-new-btn");
      await instruct(app, "楼下的裁缝铺，今天只开了一扇窗。");
      const contrast = async () => app.evalJs<number[]>(`(() => {
        const luminance = (value) => {
          const [r,g,b] = value.match(/[0-9]+/g).slice(0,3).map(c => c / 255)
            .map(c => c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4));
          return 0.2126*r + 0.7152*g + 0.0722*b;
        };
        return ['.zstudio-instruction', '.zstudio-composer select', '.zstudio-submit'].map(selector => {
          const node = document.querySelector(selector);
          let surface = node;
          while (getComputedStyle(surface).backgroundColor === "rgba(0, 0, 0, 0)") surface = surface.parentElement;
          const a = luminance(getComputedStyle(node).color), b = luminance(getComputedStyle(surface).backgroundColor);
          return (Math.max(a,b)+0.05) / (Math.min(a,b)+0.05);
        });
      })()`);
      const day = await contrast();
      await clickWindow(app, "reading-toggle");
      await clickWindow(app, "reading-night");
      await escape(app);
      const night = await contrast();
      writeEvidence(phaseDir, "contrast.json", { day, night });
      expect(Math.min(...day, ...night)).toBeGreaterThanOrEqual(4.5);
      await clickWindow(app, "reading-toggle");
      await clickWindow(app, "reading-day");
      await escape(app);
      await screenshot(app, "02-空书写章");
      const rail = () => app.evalJs<boolean>("document.querySelector('.rail-left').clientWidth > 0");
      expect(await rail()).toBe(true);
      await clickWindow(app, "focus-writing");
      expect(await rail()).toBe(false);
      await clickWindow(app, "toggle-launcher-btn");
      await app.waitFor(() => app.evalJs<boolean>("document.activeElement.dataset.testid === 'book-dir-input'"), "切书时聚焦目录");
      await screenshot(app, "03-就地切换书架");
      await escape(app);
      expect(await exists(app, "launcher-panel")).toBe(false);
      expect(await rail()).toBe(false);
      expect(await app.evalJs("document.activeElement.dataset.testid")).toBe("toggle-launcher-btn");
      await escape(app);
      expect(await rail()).toBe(true);
      expect(await app.evalJs("document.querySelector('[data-testid=studio-instruction]').value")).toBe("楼下的裁缝铺，今天只开了一扇窗。");
      const indexed = (total: number) => app.evalJs<boolean>(
        `!!document.querySelector('[data-testid="index-progress"][data-state="ready"][data-total="${total}"][data-indexed="${total}"]')`);
      await app.waitFor(() => indexed(0), "空书索引已就绪");
      await clickWindow(app, "new-chapter-v_1");
      await app.waitFor(() => exists(app, "chapter-title-input"), "已新建手写章");
      expect(await indexed(0), "新章已显示，不能沿用空书的就绪提示").toBe(false);
      await app.waitFor(() => indexed(1), "第一章进入索引");
      await screenshot(app, "04-手写第一章");
      expect(await app.evalJs("document.querySelector('[data-testid=chapter-body] .cm-content')?.clientHeight")).toBeGreaterThan(0);
      expect(await app.evalJs("document.activeElement.matches('[data-testid=chapter-body] .cm-content')")).toBe(true);
      const selected = "楼下的裁缝铺今天只开了一扇窗。";
      expect(await exists(app, "studio-selection-bar")).toBe(false);
      expect(await exists(app, "studio-polish-formal")).toBe(false);
      await insertText(app, selected);
      await clickWindow(app, "save-chapter");
      await waitSaveState(app, "saved");
      await selectFormal(app, selected);
      expect(await app.getTextByTestId("chapter-count")).toContain(`本章 ${selected.length} 字符 · 选中 ${selected.length}`);
      const readingStyle = () => app.evalJs<{ size: string; font: string; theme: string }>(`(() => {
        const style = getComputedStyle(document.querySelector('.cm-content'));
        return { size: style.fontSize, font: style.fontFamily, theme: style.colorScheme };
      })()`);
      expect(await readingStyle()).toMatchObject({ size: "22px", font: expect.stringContaining("PingFang"), theme: "light" });
      await screenshot(app, "04a-温纸选区");
      await clickWindow(app, "reading-toggle");
      for (const id of ["system", "night", "serif", "18"]) await clickWindow(app, "reading-" + id);
      await escape(app);
      expect(await readingStyle()).toMatchObject({ size: "18px", font: expect.stringContaining("Songti"), theme: "dark" });
      expect(await app.getTextByTestId("save-status")).toBe("已保存");
      await app.waitFor(() => app.evalJs<boolean>("!document.querySelector('[data-testid=studio-polish-formal]').disabled"), "选区操作已可用");
      await screenshot(app, "05-选区操作");
      await clickWindow(app, "studio-discuss-quote");
      await app.waitFor(() => app.evalJs<boolean>("!document.querySelector('[data-testid=studio-desk]').hidden"), "打开原句主题");
      await screenshot(app, "06-从选区开主题");
      expect(wires(app)).toHaveLength(0);
    });
  } finally {
    fs.rmSync(sample.scratch, { recursive: true });
  }
}, 60_000);

async function chooseVoice(session: StudioSession) {
  const { app } = session;
  const click = (id: string, index = 0) => clickWindow(app, id, index);
  await app.setInputValue("book-dir-input", session.book);
  await app.setInputValue("new-book-title-input", "修表摊");
  await click("create-new-btn");
  await click("studio-open-draft");
  await click("studio-note");
  await fill(session, "studio-local-note", secret);
  await click("studio-save-note");
  await app.waitFor(() => topics(session)[0]?.privateNote === secret, "发送前可单独记下本机备注");
  await click("studio-hide-panel");
  expect(wires(app)).toHaveLength(0);
  await instruct(app, pitch);
  await click("studio-submit");
  await configureProfiles(app, session.viewport.width === 1000);
  expect(await app.evalJs("document.querySelector('[data-testid=studio-instruction]').value")).toBe(pitch);
  await selectOption(app, "studio-profile", "compatible-1");
  await instruct(app, "先核对取材，留在本机。");
  await click("studio-preview");
  await app.waitFor(() => exists(app, "studio-confirm-send"), "预览后只保留一个发送动作");
  expect(await exists(app, "studio-submit")).toBe(false);
  await click("studio-return-input");
  await app.waitFor(() => app.evalJs<boolean>("document.activeElement.dataset.testid === 'studio-instruction'"), "回到原指令");
  expect(wires(app)).toHaveLength(0);
  await instruct(app, pitch);
  const direct = await submit(session);
  expect(direct.body).toContain(pitch);
  expect(JSON.parse(direct.body).tools ?? []).toEqual([]);
  expect(direct.body).not.toContain("先核对取材");
  expect(direct.body).not.toMatch(/【所选方向】|所选样段|父亲|对街/u);
  await app.waitFor(async () => /[1-9]/u.test(await app.getTextByTestId("studio-elapsed") ?? ""), "生成时可以看到实际等待时间");
  await screenshot(app, "00a-等待回信");
  respond(session, watchReply);
  const baseline = await waitCandidate(app, scene("八", "plain", "", false));
  await screenshot(app, "00-同题直写");
  await click("studio-open-discuss");
  await instruct(app, pitch + "先聊聊，给两种让她们闹翻的原因，别都靠误会。");
  const first = await submit(session);
  expect(first.body).toContain(pitch);
  respond(session, watchReply);
  await click("studio-direction", 1);
  await click("studio-confirm-direction");
  await app.waitFor(() => exists(app, "studio-write-direction"), "已选还价走向");
  expect(await app.getTextByTestId("studio-discussion")).not.toContain("无关推演");
  // 两条改述原本都能投递。去掉源前提再预览，必须只撤下它们，和场景里有无数字无关。
  await click("studio-write-direction");
  await click("studio-preview");
  const currentScenes = () => app.evalJs<string>(`[...document.querySelectorAll('[data-testid=studio-material][data-omitted=false]')]
    .filter(node => node.dataset.materialKey.startsWith('decision:')).map(node => node.innerText).join(' ')`);
  await app.waitFor(async () => (await currentScenes()).includes("整节短课"), "原条件与无数字的改述同在");
  expect(await currentScenes()).toContain("四百八十秒");
  const origin = await app.evalJs<number>(`[...document.querySelectorAll('[data-testid=studio-toggle-material]')]
    .findIndex(node => node.closest('article').dataset.materialKey.startsWith('author:'))`);
  expect(origin).toBeGreaterThanOrEqual(0);
  await click("studio-toggle-material", origin);
  await app.waitFor(async () => !(await currentScenes()).includes("整节短课"), "整条原话移除后，改述同时失效");
  const independent = await currentScenes();
  expect(independent).not.toMatch(/四百八十秒|整节短课/u);
  expect(independent).toContain("妹妹翻开登记簿。");
  expect(wires(app)).toHaveLength(2);
  await screenshot(app, "01a-按出处移除");
  await click("studio-hide-panel");
  await click("studio-open-discuss");
  await click("studio-decisions");
  await fill(session, "studio-premise", pitch.replace("八", "六"));
  await click("studio-update-premise");
  await app.waitFor(() => topics(session)[0]?.messages.some((m) => m.premiseEdit?.includes("六分钟")), "替代来源已保存");
  expect(await app.evalJs("document.querySelector('[data-testid=studio-local-note]').value")).toBe(secret);
  await fill(session, "studio-brief-cost", cost);
  await click("studio-save-brief");
  await app.waitFor(() => topics(session)[0]?.briefs?.length === 1, "约定版本已保存");
  await screenshot(app, "01-选择和代价");
  await click("studio-hide-panel");
  await instruct(app, "试写还价场面。");
  await click("studio-audition");
  await app.waitFor(() => exists(app, "studio-show-notices"), "失效的安排可以展开查看");
  expect(await app.evalJs("document.querySelector('[data-testid=studio-show-notices]').parentElement.open")).toBe(false);
  await screenshot(app, "01b-先看本次发送的依据");
  await click("studio-show-notices");
  expect(await app.getTextByTestId("studio-material-preview")).toContain("整节短课");
  await click("studio-show-notices");
  await click("studio-confirm-send");
  const trial = await nextWire(session);
  expect(JSON.parse(trial.body).tools ?? []).toEqual([]);
  expect(trial.body).toContain("六分钟");
  expect(trial.body).not.toMatch(/八分钟|四百八十秒|整节短课|出海捞月/u);
  expect(() => responseFor(3, trial.body.replaceAll("六分钟", ""), watchReply)).toThrow("第 3 轮模型拒答");
  expect(() => responseFor(3, trial.body.replace(cost, ""), watchReply)).toThrow("场面或代价");
  respond(session, watchReply);
  await app.waitFor(() => exists(app, "studio-trials"), "同一次讨论返回两篇样段");
  expect(topics(session)[0]!.candidates.map((item) => item.ref)).toEqual([baseline]);
  expect(await exists(app, "studio-adopt")).toBe(false);
  await screenshot(app, "02-同一场面试写");
  await click("studio-neither");
  await app.waitFor(() => topics(session)[0]?.briefs?.length === 2, "拒绝两段");
  await click("studio-decisions");
  const voiceFields = () => app.evalJs<string[]>(`["feedback","keep"].map(k=>document.querySelector('[data-testid="studio-voice-'+k+'"]').value)`);
  for (const [preference, line] of [["少用反问。", "别敲玻璃。"], ["", ""]] as const) {
    await fill(session, "studio-brief-preference", preference);
    await fill(session, "studio-brief-keep", line);
    await click("studio-save-brief");
    await app.waitFor(() => topics(session)[0]?.briefs?.at(-1)?.keep === line, "侧栏已保存新约定");
    await app.waitFor(async () => (await app.getTextByTestId("studio-feedback"))?.includes(`v${topics(session)[0]!.briefs!.length} 已保存`), "收到约定回执");
    expect(await voiceFields()).toEqual([preference, line]);
  }
  await click("studio-hide-panel");
  await click("studio-open-draft");
  await instruct(app, "按约定写完整章。");
  const plain = await submit(session);
  for (const sample of samples) expect(plain.body).not.toContain(sample.text);
  expect(plain.body).not.toContain("所选样段");
  expect(plain.body).not.toMatch(/少用反问|别敲玻璃/u);
  respond(session, watchReply);
  const neither = await waitCandidate(app, scene("六", "plain", "", false));
  expect(neither.id).not.toBe(baseline.id);
  await click("studio-open-discuss");
  await click("studio-choose-sample");
  await app.waitFor(() => topics(session)[0]?.briefs?.at(-1)?.sample?.index === 0, "第一种写法");
  await click("studio-open-draft");
  await instruct(app, "按约定写完整章。");
  const price = await submit(session);
  expect(price.body).toContain(samples[0]!.text);
  expect(price.body).not.toContain(samples[1]!.text);
  respond(session, watchReply);
  const a = await waitCandidate(app, scene("六", "price", "", false));
  await click("studio-open-discuss");
  await click("studio-swap-samples");
  expect(await app.getTextByTestId("studio-sample")).toBe(samples[1]!.text);
  const swapped = session.viewport.width === 1000;
  if (!swapped) await click("studio-swap-samples");
  const lockInput = () => app.evalJs<string>("document.querySelector('[data-testid=studio-voice-keep]').value");
  await app.setInputValue("studio-voice-feedback", "保留‘这句还不确定。’");
  await app.waitFor(async () => await lockInput() === "这句还不确定。", "随反馈显示原句");
  await app.setInputValue("studio-voice-feedback", "用第二版。");
  await app.waitFor(async () => await lockInput() === "", "删除反馈里的引文后不再暗中保留");
  await app.setInputValue("studio-voice-keep", "另写的原话。");
  await app.setInputValue("studio-voice-feedback", "用第二版。保留‘还没定。’");
  await app.waitFor(async () => await lockInput() === "还没定。", "引文可临时替换手填内容");
  await app.setInputValue("studio-voice-feedback", "用第二版。");
  await app.waitFor(async () => await lockInput() === "另写的原话。", "撤回反馈时保住手填原话");
  await app.setInputValue("studio-voice-feedback", `用第${swapped ? "一" : "二"}版。${feedback}保留‘${keep}’`);
  await app.waitFor(async () => await app.evalJs("document.querySelector('[data-testid=studio-voice-keep]').value") === keep, "一句反馈提取锁句");
  expect(await app.getTextByTestId("studio-apply-feedback")).toContain(swapped ? "写法 A" : "写法 B");
  await click("studio-apply-feedback");
  await app.waitFor(() => topics(session)[0]?.briefs?.at(-1)?.sample?.index === 1, "按当前可见顺序选中动作版");
  if (session.viewport.width === 1000) {
    const before = topics(session)[0]!.briefs!.at(-1)!;
    await click("studio-open-draft");
    const switchVoice = "改用姐姐的第一人称。写整章。";
    await instruct(app, switchVoice);
    await click("studio-preview");
    await app.waitFor(() => exists(app, "studio-drop-sample"), "另一个第一人称不能沿用旧样段");
    await screenshot(app, "02a-视角变化可单撤");
    const requests = wires(app).length;
    await click("studio-drop-sample");
    await app.waitFor(() => topics(session)[0]!.briefs!.at(-1)!.version === before.version + 1, "撤下样段另存约定");
    const current = topics(session)[0]!.briefs!.at(-1)!;
    expect(current.sample).toBeUndefined();
    expect([current.preference, current.keep, current.cost]).toEqual([before.preference, before.keep, before.cost]);
    expect(await app.evalJs("document.querySelector('[data-testid=studio-instruction]').value")).toBe(switchVoice);
    expect(wires(app)).toHaveLength(requests);
    await instruct(app, "按约定写完整章。");
    await click("studio-open-discuss");
    await click("studio-choose-sample", (await app.getTextByTestId("studio-sample")) === samples[1]!.text ? 0 : 1);
    await app.waitFor(() => topics(session)[0]!.briefs!.at(-1)!.sample?.index === 1, "恢复动作版");
  }
  await click("studio-write-sample");
  await click("studio-confirm-send");
  const screw = await nextWire(session);
  expect(screw.body).toContain(samples[1]!.text);
  expect(screw.body).not.toContain(samples[0]!.text);
  expect(screw.body).toContain(feedback);
  expect(screw.body).toContain("必留原句（逐字）：" + keep);
  expect(responseFor(6, screw.body.replaceAll("六分钟", "五分钟"), watchReply).reply).toHaveProperty("text", expect.stringContaining("慢五分钟"));
  expect(responseFor(6, screw.body.replace(feedback, "介绍构造。"), watchReply).reply).toHaveProperty("text", expect.stringContaining("机芯得另算"));
  expect(() => responseFor(6, screw.body.replace(samples[1]!.text, "无"), watchReply)).toThrow("样段身份不唯一");
  expect(responseFor(6, screw.body.replace(samples[1]!.text, samples[0]!.text), watchReply).reply)
    .toHaveProperty("text", expect.stringContaining("我又报了一遍，三十"));
  const body = scene("六", "screw", keep, true);
  respond(session, watchReply);
  const b = await waitCandidate(app, body);
  expect(b.id).not.toBe(a.id);
  await screenshot(app, "03-保留原句");
  expect(body).toContain("我拧下螺丝");
  expect(body).not.toMatch(/机芯|工钱三十/u);
  return { a, b, body, baseline, neither };
}

async function reviseAndAdopt(session: StudioSession) {
  const { app } = session;
  const { a, b, body, baseline, neither } = await chooseVoice(session);
  const before = authorFiles(session.book);
  await clickWindow(app, "studio-revise");
  await app.setInputValue("studio-find-passage", "我在玻璃上写了个零。");
  expect(await app.evalJs("document.querySelectorAll('[data-testid=studio-passage]').length")).toBe(2);
  await screenshot(app, "04-两处同句");
  await app.setInputValue("studio-find-passage", original);
  await clickWindow(app, "studio-passage");
  await instruct(app, revise);
  const wire = await submit(session);
  expect(wire.body).not.toContain(ending);
  respond(session, watchReply);
  const revised = body.replace(original, replacement);
  const ref = await waitCandidate(app, revised);
  expect(await app.getTextByTestId("studio-diff")).toContain(original);
  expect(await app.evalJs(`[...document.querySelectorAll('[data-testid=studio-diff] p')].map(row => row.textContent)`)).toEqual([original, replacement]);
  expect(await app.evalJs(`[...document.querySelectorAll('[data-testid=studio-diff] :is(del, ins)')].map(row => row.textContent)`))
    .toEqual([original.slice("我把表递".length), replacement.slice("我把表递".length)]);
  expect(topics(session)[0]!.candidates.at(-1)).toMatchObject({ parents: [b], text: revised,
    revision: { span: { from: body.indexOf(original), quote: original }, insert: replacement } });
  await screenshot(app, "05-只改递表");
  const alignment = await app.evalJs<{ offset: number; em: number }>(`(() => {
    function left(node) {
      const style = getComputedStyle(node);
      return node.getBoundingClientRect().left + parseFloat(style.borderLeftWidth) + parseFloat(style.paddingLeft);
    }
    const paper = document.querySelector('[data-testid=studio-candidate-editor]');
    const header = document.querySelector('.zstudio-manuscript-head');
    return { offset: Math.abs(left(header) - left(paper)), em: parseFloat(getComputedStyle(paper).fontSize) };
  })()`);
  expect(alignment.offset, "单稿页的标题栏与正文左缘不能差出一个字").toBeLessThan(alignment.em);
  await clickWindow(app, "studio-discard-revision");
  expect(await waitCandidate(app, body)).toEqual(b);
  expect(authorFiles(session.book)).toEqual(before);
  await clickWindow(app, "studio-version", 4);
  expect(await waitCandidate(app, revised)).toEqual(ref);
  const adoption = await adoptNew(session, revised, ref, "第一章");
  await selectFormal(app, ending);
  await insertText(app, handover);
  const changed = revised.replace(ending, handover);
  const saved = await savedChapter(session, changed, "第一章手改");
  expect(saved.expectedFileHash).toBe(adoption.save.targetHashHex);
  await screenshot(app, "06-当票与表分开");
  expect(wires(app)).toHaveLength(7);
  return { baseline, neither, a, b, ref, adoption, saved, changed, topic: topics(session)[0]!.id };
}

async function continueBook(session: StudioSession, id: string, holder?: string, adopt = false) {
  const { app } = session;
  await openBook(app, session.book, id);
  await app.waitFor(() => fs.existsSync(path.join(session.book, ".zhibi/cache/index.sqlite")), "索引已重建");
  await clickWindow(app, "studio-next");
  await selectOption(app, "studio-profile", "compatible-1");
  await instruct(app, "继续");
  await clickWindow(app, "studio-handoff");
  await app.waitFor(() => exists(app, "studio-confirm-send"), "可逐条核对正式引文");
  const preview = await app.getTextByTestId("studio-material-preview");
  expect(preview).toContain(anchor);
  expect(preview).not.toContain(ending);
  if (holder) expect(preview).toContain(handover.replace("姐姐", holder));
  else expect(preview).not.toContain("只拿走当票");
  if (holder === "姑姑") {
    await clickWindow(app, "studio-pickup", 0);
    await app.waitFor(async () => (await app.getTextByTestId("studio-pickup"))?.includes("已选起点"), "从最新手改句接");
  }
  await screenshot(app, "07-接续依据");
  expect(wires(app)).toHaveLength(0);
  await clickWindow(app, "studio-confirm-send");
  const initial = await nextWire(session);
  await app.waitFor(() => exists(app, "studio-wait-source"), "等待时回看本次带入的原句");
  const excerpt = await app.evalJs<string>('document.querySelector("[data-testid=studio-wait-source] blockquote").textContent');
  expect(initial.body).toContain(excerpt);
  if (holder) expect(excerpt).toBe(handover.replace("姐姐", holder));
  else expect(excerpt).not.toContain("只拿走当票");
  expect(await app.getTextByTestId("studio-wait-source")).toContain(holder === "姑姑" ? "选定的起点" : "本次带入的章尾原句");
  await screenshot(app, "07a-生成时的接续原句");
  if (holder === "姐姐") {
    expect(await app.evalJs("document.querySelector('.formal-stage').clientWidth")).toBeGreaterThan(0);
    await clickWindow(app, "studio-expand-wide");
    await app.waitFor(() => app.evalJs("document.querySelector('.formal-stage').hidden"), "展开生成内容后可回到书稿");
    await clickWindow(app, "studio-wait-read");
    await app.waitFor(() => app.evalJs("!document.querySelector('.formal-stage').hidden"), "等待时打开上一章");
    await clickWindow(app, "studio-show-run");
    await app.waitFor(() => app.evalJs("!document.querySelector('[data-testid=studio-desk]').hidden"), "回到原续章任务");
    expect(wires(app)).toHaveLength(1);
  }
  if (holder === "姑姑") {
    expect(initial.messages[0]?.content).toContain("指定的接续起点");
    expect(String(initial.messages[1]?.content).split("【现场原句】")[1]?.trim()).toBe(handover.replace("姐姐", holder));
    await clickWindow(app, "studio-wait-locate");
    await app.waitFor(async () => await app.evalJs("window.getSelection().toString()") === excerpt, "生成中回看正式原句");
    await screenshot(app, "07b-对照原稿不打断");
    await clickWindow(app, "studio-show-run");
    await app.waitFor(() => app.evalJs('!!document.querySelector("[data-testid=studio-wait-locate]")?.getClientRects().length'), "回到同次生成");
    expect(wires(app)).toHaveLength(1);
  }
  respond(session, watchReply);
  const final = await nextWire(session);
  expect(final.messages.at(-1)!.role).toBe("tool");
  const quote = holder ? handover.replace("姐姐", holder) : anchor;
  expect(final.messages.at(-1)!.content).toContain(quote);
  expect(() => responseFor(2, final.body.replaceAll(quote, ""), watchReply)).toThrow(/第 2 轮/u);
  for (const request of [initial, final]) {
    expect(request.body).toContain(quote);
    expect(request.body).not.toMatch(/父亲|对街|四百八十秒|出海捞月|姐姐取走表|整节短课|用写法|赎表还价/u);
    if (!holder) expect(request.body).not.toContain("只拿走当票");
  }
  respond(session, watchReply);
  const body = sequel(holder);
  const ref = await waitCandidate(app, body);
  const record = topics(session)[0]!.runs.at(-1)!;
  expect(record.task.instruction).toBe("继续");
  expect(record.materials.some((row) => row.source?.chapter === id && row.source.quote === quote)).toBe(true);
  await screenshot(app, "08-第二章后果");
  if (!holder) {
    expect(await exists(app, "studio-match-opening")).toBe(false);
    const before = wires(app).length;
    const added = quote + "\n\n";
    const duplicate = await editCandidate(app, body, body, added + body);
    await screenshot(app, "09-开头重句");
    await clickWindow(app, "studio-match-opening");
    expect(await app.evalJs(`(() => {
      const e = document.activeElement;
      return [e.dataset.testid, e.readOnly, e.value.slice(e.selectionStart, e.selectionEnd), e.scrollTop];
    })()`)).toEqual(["studio-candidate-editor", false, added, 0]);
    await screenshot(app, "10-选中重句");
    for (const type of ["rawKeyDown", "keyUp"]) {
      await app.sendCdp("Input.dispatchKeyEvent", { type, key: "Backspace", code: "Backspace", windowsVirtualKeyCode: 8 });
    }
    await clickWindow(app, "studio-save-candidate");
    const changed = await waitCandidate(app, body);
    expect(topics(session)[0]!.candidates.slice(-2)).toMatchObject([
      { ref: duplicate, text: added + body, parents: [ref] }, { ref: changed, text: body, parents: [duplicate] },
    ]);
    expect(await exists(app, "studio-match-opening")).toBe(false);
    expect(wires(app)).toHaveLength(before);
  }
  if (!adopt) return { body, ref, record };
  const adoption = await adoptNew(session, body, ref, "第二章");
  await clickWindow(app, "studio-topics");
  await clickWindow(app, "studio-topic");
  await waitCandidate(app, body);
  await clickWindow(app, "studio-open-discuss");
  await app.waitFor(() => exists(app, "studio-trials"), "同主题回读试写");
  await app.waitFor(() => app.evalJs<boolean>("document.querySelector('.formal-stage').hidden"), "试写双稿自动展开");
  await waitForEditorFrames(app);
  expect(await app.evalJs(`[...document.querySelectorAll('[data-testid=studio-sample]')].map(node => {
    const r = node.getBoundingClientRect();
    return document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2) === node;
  })`)).toEqual([true, true]);
  expect(await exists(app, "studio-choose-sample")).toBe(false);
  expect(await exists(app, "studio-write-sample")).toBe(false);
  expect(await exists(app, "studio-voice-feedback")).toBe(false);
  const used = () => app.evalJs(`[...document.querySelectorAll('[data-testid=studio-trial-read]')].map(link =>
    link.closest("article").querySelector('[data-testid=studio-sample]').textContent)`);
  expect(await used()).toEqual([samples[0]!.text, samples[1]!.text]);
  await screenshot(app, "09-回到试写");
  await clickWindow(app, "studio-swap-samples");
  expect(await used()).toEqual([samples[1]!.text, samples[0]!.text]);
  await clickWindow(app, "studio-trial-read");
  const source = await waitCandidate(app, scene("六", "screw", keep, true));
  const topic = topics(session)[0]!;
  const adopted = topic.adoptions[0]!.candidate;
  expect(topic.candidates.find(({ ref }) => ref.id === adopted.id && ref.version === adopted.version)?.parents).toEqual([source]);
  const savedVersion = await app.evalJs<number>(`[...document.querySelectorAll('[data-testid=studio-version]')].findIndex(node =>
    node.dataset.candidateId === ${JSON.stringify(adopted.id)} && Number(node.dataset.version) === ${adopted.version})`);
  expect(savedVersion).toBeGreaterThanOrEqual(0);
  await clickWindow(app, "studio-version", savedVersion);
  const before = authorFiles(session.book);
  expect(await exists(app, "studio-adopt")).toBe(false);
  await clickWindow(app, "studio-read-adopted");
  await app.waitFor(async () => await app.getTextByTestId("doc-id") === id &&
    await app.evalJs<boolean>(`document.querySelector('[data-testid=chapter-body] .cm-content')?.textContent.includes(${JSON.stringify(handover)})`),
    "已采纳版本可直接读回最新正式稿");
  expect(authorFiles(session.book)).toEqual(before);
  expect(topics(session)[0]!.adoptions).toEqual(topic.adoptions);
  await screenshot(app, "11-采纳后直接回读手改稿");
  expect(wires(app)).toHaveLength(2);
  return { body, ref, record, adoption };
}

for (const viewport of viewports) {
  it.runIf(process.platform === "darwin")(`目标18 · 修表摊 ${viewport.width} 同题换写法、返修、冷开按正式交接推进`, async () => {
    const sample = studioSample("watch", viewport);
    try {
      const first = await studioWindow(sample, "first", reviseAndAdopt);
      const file = path.join(sample.book, first.saved.relPath);
      const bytes = fs.readFileSync(file, "utf8");
      const cache = path.join(sample.book, ".zhibi/cache/index.sqlite");
      const variants = [];
      for (const holder of ["姑姑", undefined, "姐姐"]) {
        fs.writeFileSync(file, bytes.replace(handover, holder ? handover.replace("姐姐", holder) : ""));
        fs.unlinkSync(cache);
        const result = await studioWindow(sample, holder ?? "removed", (session) =>
          continueBook(session, first.saved.chapterId!, holder, holder === "姐姐"));
        expect(result.record.task.topicId).toBe(first.topic);
        variants.push(result);
      }
      expect(new Set(variants.map((v) => v.body)).size).toBe(3);
      expect(fs.readFileSync(file, "utf8")).toBe(bytes);
      expect(archiveStudio(sample).saveIds).toHaveLength(2);
      writeEvidence(sample.evidence, "watch.json", { first, variants });
    } finally {
      fs.rmSync(sample.scratch, { recursive: true });
    }
  }, 150_000);
}

it.runIf(process.platform === "darwin")("修表摊 · 无卡改条件查据、漏句、截断、交叠与只留本机", async () => {
  const sample = studioSample("watch-boundaries", { width: 1000, height: 660 });
  try {
    writeChapters(sample.book, [{ id: "start", title: "开张", order: 1, body: anchor + "只有姑姑看见了红布条。" }]);
    const before = authorFiles(sample.book);
    await studioWindow(sample, "guards", async (session) => {
      const { app } = session;
      const click = (id: string, i = 0) => clickWindow(app, id, i);
      await openBook(app, sample.book, "start");
      await click("studio-open-discuss");
      await instruct(app, pitch + "给两种闹翻的原因。");
      await click("studio-submit");
      await configureProfiles(app);
      await selectOption(app, "studio-profile", "compatible-1");
      await submit(session);
      respond(session, watchReply);
      await selectOption(app, "studio-target-mode", "append");
      await click("studio-direction", 1);
      await click("studio-confirm-direction");
      await click("studio-write-direction");
      await click("studio-decisions");
      await fill(session, "studio-local-note", secret);
      await click("studio-save-note");
      await app.waitFor(() => topics(session)[0]?.privateNote === secret, "仅本机值已保存");
      await click("studio-hide-panel");
      await instruct(app, "写一章，保留“父亲就在对街”。");
      await click("studio-preview");
      await app.waitFor(() => exists(app, "studio-confirm-send"), "本地拦截");
      expect(await app.getTextByTestId("studio-blocked")).toContain("尚未发送");
      expect(await app.evalJs("document.querySelector('[data-testid=studio-confirm-send]').disabled")).toBe(true);
      expect(wires(app)).toHaveLength(1);
      await click("studio-hide-panel");
      async function revisePremise(count: string) {
        await click("studio-decisions");
        await fill(session, "studio-premise", pitch.replace("八", count));
        await click("studio-update-premise");
        await app.waitFor(() => topics(session)[0]?.messages[0]?.premiseEdit?.includes(count + "分钟"), "确认更正");
        await click("studio-hide-panel");
      }
      async function guardedDraft(count: string, drop = false) {
        await instruct(app, `写一章。保留‘${keep}’`);
        const wire = await submit(session);
        const query = count === "六" ? "开张 开头 柜台 登记簿 放在 交接 动作 前章" : "登记簿";
        respond(session, (request) => {
          watchReply(request);
          expect(request.body).toContain(anchor);
          return { toolQuery: query };
        });
        const chain = [wire, await nextWire(session)];
        const asked = chain[1]!.messages.at(-2)!.tool_calls![0]!;
        expect(JSON.parse(asked.function.arguments)).toEqual({ query });
        expect(chain[1]!.messages.at(-1)).toMatchObject({ role: "tool", tool_call_id: asked.id });
        expect(chain[1]!.messages.at(-1)?.content).toContain(anchor);
        // 对照真实续写的连续查据。最后一轮应能引用旧命中，但不能再发起查询。
        if (count === "六") {
          for (const term of ["柜台", "登记簿"]) {
            respond(session, (request) => {
              watchReply(request);
              expect(request.messages.at(-1)?.content).toContain(anchor);
              expect(JSON.parse(request.body).tools).toHaveLength(1);
              return { toolQuery: term };
            });
            chain.push(await nextWire(session));
          }
          const last = chain.at(-1)!;
          expect(last.messages.filter((message) => message.role === "tool")).toHaveLength(3);
          expect(JSON.parse(last.body).tools ?? []).toEqual([]);
        }
        for (const request of chain.slice(1)) expect(request.messages.at(-1)?.content).toContain(anchor);
        for (const request of chain) {
          expect(request.body).toContain("慢" + count + "分钟");
          expect(request.body).not.toMatch(/八分钟|四百八十秒|整节短课|红布条|出海捞月|对街/u);
        }
        respond(session, (request) => {
          const answer = watchReply(request);
          if (!("text" in answer) || !answer.text) throw new Error("缺失整稿");
          return { text: drop ? answer.text.replace(keep, "这表比你准。") : answer.text };
        });
      }
      await revisePremise("五");
      await guardedDraft("五", true);
      await app.waitFor(async () => (await app.getTextByTestId("studio-stream"))?.includes("未保留"), "漏句不可采用");
      expect(await exists(app, "studio-adopt")).toBe(false);
      expect(topics(session)[0]!.candidates).toEqual([]);
      await screenshot(app, "01-缺少必留句");
      await guardedDraft("五");
      const five = await waitCandidate(app, scene("五", "plain", keep, false));
      await click("studio-open-draft");
      await revisePremise("六");
      await guardedDraft("六");
      const six = await waitCandidate(app, scene("六", "plain", keep, false));
      expect(six.id).not.toBe(five.id);
      const sent = wires(app).length;
      await click("studio-revise");
      await app.setInputValue("studio-find-passage", keep.slice(0, -1));
      await click("studio-passage");
      await instruct(app, "改一句。");
      await click("studio-submit");
      await app.waitFor(async () => (await app.getTextByTestId("studio-feedback"))?.includes(keep), "命中具体必留句");
      expect(wires(app)).toHaveLength(sent);
      await screenshot(app, "02-交叠零出站");
      await click("studio-open-discuss");
      await click("studio-decisions");
      await fill(session, "studio-brief-cost", cost);
      await click("studio-save-brief");
      await app.waitFor(() => topics(session)[0]?.briefs?.at(-1)?.cost === cost, "补充代价");
      await click("studio-hide-panel");
      async function trial(truncate: boolean) {
        await instruct(app, "同一个还价场面试两段。");
        await click("studio-audition");
        await click("studio-confirm-send");
        const wire = await nextWire(session);
        expect(wire.body).toContain("同一场面");
        expect(wire.body).toContain("六分钟");
        expect(wire.body).not.toMatch(/八分钟|红布条|对街/u);
        respond(session, (request) => {
          const answer = watchReply(request);
          if (!answer.text) throw new Error("试写缺两段");
          return truncate ? { text: answer.text, finish: "length" } : { text: answer.text, pauseAt: 60 };
        });
        const seq = session.requests;
        await app.waitFor(() => app.readUtilityTripwire().some((event) => event.kind === "studio_response_bound" && event.seq === seq), "试写回应已到");
        return seq;
      }
      await trial(true);
      await app.waitFor(async () => (await app.getTextByTestId("studio-stream"))?.includes("输出上限"), "截断试写不可用");
      const stopped = await trial(false);
      await click("studio-stop");
      await app.waitFor(() => topics(session)[0]?.runs.at(-1)?.state === "cancelled", "取消试写");
      const switching = await trial(false);
      const other = path.join(sample.scratch, "other");
      writeChapters(other, [{ id: "next", title: "新戏", order: 1, body: "屋脊上落了一层白霜。" }]);
      await click("studio-close");
      await openBook(app, other, "next");
      await click("studio-topics");
      expect(await exists(app, "studio-topic")).toBe(false);
      expect(await exists(app, "studio-trials")).toBe(false);
      for (const seq of [stopped, switching]) {
        expect(app.readUtilityTripwire()).toContainEqual(expect.objectContaining({ kind: "studio_wire_aborted", seq }));
      }
      expect(topics(session)[0]!.runs.slice(-3).map((run) => run.state)).toEqual(["failed", "cancelled", "cancelled"]);
      expect(topics(session)[0]!.messages.some((m) => m.samples)).toBe(false);
      expect(topics(session)[0]!.candidates).toHaveLength(2);
      expect(authorFiles(sample.book)).toEqual(before);
      writeEvidence(session.phaseDir, "failed.json", topics(session)[0]!.runs.filter((run) => run.state !== "completed"));
    });
  } finally {
    fs.rmSync(sample.scratch, { recursive: true });
  }
}, 90_000);
