import fs from "node:fs";
import path from "node:path";
import { expect, it } from "vitest";
import { clickWindow, insertText, openBook, waitBody } from "./support/m12-window.js";
import { adoptNew, archiveStudio, authorFiles, chapter, configureProfiles, editCandidate, exists, instruct, nextWire, release, respond,
  responseFor, savedChapter, screenshot, selectFormal, selectOption, studioSample, studioWindow, submit, topics, viewports,
  waitCandidate, wires, writeChapters, writeEvidence, type Wire } from "./support/m15-window.js";
import { matchResponse } from "./support/m15-provider.mjs";

const idea = "陆沉雪夜去茶寮找老崔，拿半块鱼符试他。两人谁都别先认出对方。藏好鱼符，再让灯灭，最后响三声梆子。";
const oldFish = "陆沉把那半块鱼符藏在了茶壶底下。";
const newFish = "陆沉把那半块鱼符交到了船夫手里。";
const clapper = "陆沉听见三声梆子。";
const firstLine = "雪积在茶寮的棉帘上，陆沉一掀，半条袖子就湿了。";
const firstDraft = [firstLine,
  "柜台后的人拿抹布擦着一张旧船票，票角只剩一个渡字。陆沉没有叫出老崔的名字，只把手伸到灯下，露出半尾铜鱼。",
  "“过河还收这个吗？”",
  "老崔低下头，慢条斯理地在壶里添水。“过河得问船家。”",
  "门边有人跺了跺靴上的雪。那是来取热茶的船夫，腋下还夹着一柄短桨。",
  oldFish, "船夫上前取茶，袖口带过灯芯。灯灭了。", "窗外有人敲响了梆子。一下，停了许久，又是两下。", clapper, "",
].join("\n");
const edited = firstDraft.replace("过河得问船家。", "这条河不收旧钱。");
const formal = edited.replace(oldFish, newFish);
const prompt = "从灭灯后继续";
const continuation = ["第三下的回声还没散，船夫已把桨塞到了陆沉手里。",
  "那半块鱼符被他攥得太紧，铜鳞在掌心压出一排凹印。陆沉隔着窗纸看不清老崔在做什么，只听见茶碗碰了一下。",
  "“您听清了？三声梆子，渡口要封了。”船夫指了指河对岸。",
  "陆沉沿着桨尖望过去。对岸的雪地里，有人举起了一只没有点亮的灯笼。",
].join("\n");

function moorings(count: number) {
  return Array.from({ length: count }, (_, index) =>
    `河滩第${index + 1}根系缆桩背着风，雪沾在留待换新的麻绳上，船夫把黑暗里的浪声数了一遍又一遍。\n`).join("");
}

function draftPrompt({ messages }: Wire) {
  expect(messages.map((message) => message.role)).toEqual(["system", "user"]);
  expect(messages[0]!.content).toContain("[[章末]]");
  expect(typeof messages[1]!.content).toBe("string");
  return messages[1]!.content as string;
}

function directReply(wire: Wire) {
  const text = draftPrompt(wire);
  expect(wire.body).not.toMatch(/科技推演|角色认知|悬疑线索|社会演化|【文风】|【文风例句】|【已知事实】/u);
  const cast = text.match(/【本次要求】\n(\p{Script=Han}{2,4})雪夜去茶寮找(\p{Script=Han}{2,4})，拿半块鱼符试他。/u);
  if (cast === null) throw new Error("缺少茶寮人物和试探条件");
  if (!text.includes("两人谁都别先认出对方。藏好鱼符，再让灯灭，最后响三声梆子。")) throw new Error("缺少相认限制或场景顺序");
  const body = firstDraft.replaceAll("陆沉", cast[1]!).replaceAll("老崔", cast[2]!);
  const response = chapter("雪夜茶寮", body);
  return { text: response, pauseAt: response.indexOf(`${cast[1]}把那半块鱼符`) };
}

it("受控端负对照：序号相同也拒绝条件缺失和答复串用，换人物改变正文", () => {
  const body = (instruction: string) => JSON.stringify({ messages: [
    { role: "system", content: "[[章末]]" }, { role: "user", content: `【本次要求】\n${instruction}` },
  ] });
  const original = responseFor(1, body(idea), directReply);
  expect(original.reply).toMatchObject({ text: chapter("雪夜茶寮", firstDraft) });
  expect(() => responseFor(1, body(idea.replace("藏好鱼符，", "")), directReply)).toThrow("第 1 轮模型拒答：缺少相认限制或场景顺序");
  const other = responseFor(1, body(idea.replace("陆沉", "沈冬")), directReply);
  expect(other.reply).toMatchObject({ text: chapter("雪夜茶寮", firstDraft.replaceAll("陆沉", "沈冬")) });
  expect(() => matchResponse(1, other.requestSha256, original)).toThrow("第 1 轮受控回答与实际请求指纹不匹配");
  expect(matchResponse(1, other.requestSha256, other)).toEqual(other.reply);
});

for (const viewport of viewports) {
  it.runIf(process.platform === "darwin")(`M1.5 直接写 · ${viewport.width}×${viewport.height}：空书三句话、手改采用、冷重启与下一章`, async () => {
    const sample = studioSample("m15-direct", viewport);
    try {
      const first = await studioWindow(sample, "first", async (session) => {
        const { app } = session;
        await app.setInputValue("book-dir-input", sample.book);
        await app.setInputValue("new-book-title-input", "雪夜渡口");
        await clickWindow(app, "create-new-btn");
        await app.waitFor(() => exists(app, "studio-open-discuss"), "空书显示两个创作入口");
        const empty = authorFiles(sample.book);
        expect(Object.keys(empty).filter((file) => file.endsWith(".md") || file.startsWith("codex/") || file === "styles.yaml")).toEqual([]);
        await clickWindow(app, "studio-open-draft");
        await instruct(app, idea);
        expect(await app.getTextByTestId("studio-target-label")).toContain("第一卷");
        await screenshot(app, "01-空书三句话");
        await clickWindow(app, "studio-submit");
        await configureProfiles(app);
        await selectOption(app, "studio-profile", "compatible-1");
        expect(await app.evalJs(`document.querySelector('[data-testid="studio-instruction"]').value`)).toBe(idea);
        expect(wires(app)).toHaveLength(0);
        expect(topics(session)).toHaveLength(0);
        const wire = await submit(session);
        expect(wire.body).toContain(idea);
        expect(wire.body).not.toContain(oldFish);
        respond(session, directReply);
        await app.waitFor(async () => (await app.getTextByTestId("studio-stream"))?.includes(firstLine), "流式可读正文");
        expect(await exists(app, "studio-stop")).toBe(true);
        expect(await exists(app, "studio-adopt")).toBe(false);
        expect(authorFiles(sample.book)).toEqual(empty);
        await screenshot(app, "02-流式正文");
        release(session);
        const original = await waitCandidate(app, firstDraft);
        const used = await editCandidate(app, firstDraft, "过河得问船家。", "这条河不收旧钱。");
        expect(used).toEqual({ id: original.id, version: original.version + 1 });
        await clickWindow(app, "studio-version", 0);
        expect(await waitCandidate(app, firstDraft)).toEqual(original);
        await clickWindow(app, "studio-version", 1);
        expect(await waitCandidate(app, edited)).toEqual(used);
        expect(authorFiles(sample.book)).toEqual(empty);
        expect(await app.evalJs("[window.studioTrace.created.length, window.studioTrace.saves.length]")).toEqual([0, 0]);
        await screenshot(app, "03-实际采用的手改候选");
        const adoption = await adoptNew(session, edited, used, "第一章-采用时");
        expect(await app.getTextByTestId("studio-adopted")).toContain("A2");
        expect(topics(session)).toHaveLength(1);
        const [topic] = topics(session);
        expect(topic!.candidates).toMatchObject([{ ref: original, text: firstDraft }, { ref: used, text: edited, parents: [original] }]);
        expect(topic!.runs).toMatchObject([{ task: { instruction: idea, intent: "draft", target: { kind: "append", previous: null } },
          state: "completed", usage: { totalTokens: 163 }, result: original }]);
        await selectFormal(app, oldFish);
        await insertText(app, newFish);
        await waitBody(app, formal);
        const handEdit = await savedChapter(session, formal, "第一章-正式手改");
        expect(handEdit.saveId).not.toBe(adoption.save.saveId);
        expect(handEdit.expectedFileHash).toBe(adoption.save.targetHashHex);
        expect(handEdit.editSeq).toBeGreaterThan(adoption.save.editSeq);
        expect(wires(app)).toHaveLength(1);
        await screenshot(app, "04-船夫收符与梆声");
        return { pid: app.child.pid, empty, original, used, adoption, handEdit, after: authorFiles(sample.book) };
      });

      const cache = path.join(sample.book, ".zhibi/cache/index.sqlite");
      expect(fs.lstatSync(cache).isFile()).toBe(true);
      fs.unlinkSync(cache);
      expect(fs.existsSync(cache)).toBe(false);
      const padding = viewport.width === 1000 ? moorings(105) : "";
      const prose = continuation.replace(/\n(?=[^\n]+$)/u, `\n${padding}`);

      const second = await studioWindow(sample, "reopen", async (session) => {
        const { app } = session;
        expect(app.child.pid).not.toBe(first.pid);
        await openBook(app, sample.book, first.handEdit.chapterId);
        await waitBody(app, formal);
        expect(authorFiles(sample.book)).toEqual(first.after);
        await clickWindow(app, "studio-topics");
        await clickWindow(app, "studio-topic");
        expect(await waitCandidate(app, edited)).toEqual(first.used);
        await app.waitFor(() => fs.existsSync(cache), "冷启重建已删除的索引");
        await clickWindow(app, "studio-close");
        await clickWindow(app, "studio-next");
        await selectOption(app, "studio-profile", "compatible-2");
        await instruct(app, prompt);
        await clickWindow(app, "studio-preview");
        await app.waitFor(() => exists(app, "studio-confirm-send"), "正式前文可预览并逐句撤回");
        const preview = await app.getTextByTestId("studio-material-preview");
        expect(preview).toContain(newFish);
        expect(preview).toContain(clapper);
        expect(preview).not.toContain(oldFish);
        const quotes = await app.evalJs<string[]>(`[...document.querySelectorAll('[data-testid="studio-material"] blockquote')].map(el => el.textContent)`);
        expect(quotes).toContain("“这条河不收旧钱。”");
        expect(quotes).not.toContain("”");
        const removed = "门边有人跺了跺靴上的雪。";
        const index = await app.evalJs<number>(`[...document.querySelectorAll('[data-testid="studio-toggle-material"]')]
          .findIndex(el => el.closest('article').querySelector('blockquote').textContent === ${JSON.stringify(removed)})`);
        expect(index).toBeGreaterThanOrEqual(0);
        // 让短窗中的原句离开底部悬浮的发送按钮，再用真实命中测试和鼠标事件操作。
        await app.evalJs(`document.querySelectorAll('[data-testid="studio-toggle-material"]')[${index}].scrollIntoView({block: 'center'})`);
        await clickWindow(app, "studio-toggle-material", index);
        expect(wires(app)).toHaveLength(0);
        await screenshot(app, "05-续章获准依据");
        await clickWindow(app, "studio-confirm-send");
        const wire = await nextWire(session, "compatible-2");
        expect(wire.body).toContain(prompt);
        expect(wire.body).toContain(newFish);
        expect(wire.body).toContain(clapper);
        expect(wire.body).not.toContain(removed);
        expect(wire.body).not.toContain(oldFish);
        expect(wire.body).not.toContain(idea);
        respond(session, (request) => {
          const input = draftPrompt(request);
          expect(input).toContain(`【本次要求】\n${prompt}`);
          expect(input).toContain(clapper);
          expect(input).not.toContain(removed);
          expect(input).not.toContain(oldFish);
          expect(input).not.toContain(idea);
          const recipient = input.match(/陆沉把那半块鱼符交到了([^。\n]+)手里。/u);
          if (recipient === null) throw new Error("正式手改后的鱼符去向未进入本轮");
          return { text: chapter("渡口将封", prose.replaceAll("船夫", recipient[1]!)) };
        });
        const streamed = await waitCandidate(app, prose);
        expect(authorFiles(sample.book)).toEqual(first.after);
        let used = streamed;
        let scroll: { top: number; length: number; height: number } | null = null;
        if (viewport.width === 1000) {
          expect(Array.from(prose).length).toBeGreaterThan(4000);
          const measured = await app.evalJs<{ top: number; length: number; height: number }>(`(() => {
            const editor = document.querySelector('[data-testid="studio-candidate-editor"]');
            editor.scrollTop = editor.scrollHeight;
            return { top: editor.scrollTop, length: editor.scrollHeight, height: editor.clientHeight };
          })()`);
          expect(measured.top).toBeGreaterThan(0);
          expect(measured.top + measured.height).toBeGreaterThanOrEqual(measured.length - 1);
          scroll = measured;
          await screenshot(app, "06a-窄窗长稿章尾");
          used = await editCandidate(app, prose, padding, "");
          expect(await waitCandidate(app, continuation)).toEqual(used);
          expect(await app.evalJs(`(() => {
            const manuscript = document.querySelector(".zstudio-readers").getBoundingClientRect();
            const composer = document.querySelector("[data-testid=studio-composer]").getBoundingClientRect();
            return manuscript.height > 0 && manuscript.bottom <= composer.top;
          })()`), "小窗手改完成后，阅读区域不能盖住指令框").toBe(true);
        }
        await screenshot(app, "06-续章候选");
        const adoption = await adoptNew(session, continuation, used, "第二章-正式");
        expect(adoption.save.chapterId).not.toBe(first.handEdit.chapterId);
        expect(adoption.creation.order).toBeGreaterThan(first.adoption.creation.order!);
        const after = authorFiles(sample.book);
        expect(after).toEqual({ ...first.after, [adoption.save.relPath]: adoption.save.targetHashHex });
        const runs = topics(session).flatMap((topic) => topic.runs).filter((run) => run.task.instruction === prompt);
        expect(runs).toMatchObject([{ result: streamed, state: "completed", task: { target: { kind: "append",
          previous: { chapterId: first.handEdit.chapterId, fileHashHex: first.handEdit.targetHashHex } } } }]);
        expect(runs[0]!.materials.map((item) => item.source?.quote)).toEqual(expect.arrayContaining([newFish, clapper]));
        await screenshot(app, "07-第二章落稿");
        return { pid: app.child.pid, removed, streamed, used, adoption, after, cacheRebuilt: fs.existsSync(cache),
          codePoints: Array.from(prose).length, scroll };
      });
      writeEvidence(sample.evidence, "two-chapters.json", { first, second });
      const archive = archiveStudio(sample);
      expect(archive.saveIds.sort()).toEqual([first.adoption.save.saveId, second.adoption.save.saveId].sort());
    } finally {
      fs.rmSync(sample.scratch, { recursive: true });
    }
  }, 100_000);
}

it.runIf(process.platform === "darwin")("目标18 · 同一篇长稿在小窗切读 A/B 和收起意见后回到原段", async () => {
  const sample = studioSample("watch-reading", { width: 1000, height: 660 });
  try {
    await studioWindow(sample, "reading", async (session) => {
      const { app } = session;
      await app.setInputValue("book-dir-input", sample.book);
      await app.setInputValue("new-book-title-input", "渡口");
      await clickWindow(app, "create-new-btn");
      await app.waitFor(() => exists(app, "studio-open-draft"), "新书挂载后再取作者文件基线");
      const empty = authorFiles(sample.book);
      await clickWindow(app, "studio-open-draft");
      await instruct(app, "写雪夜渡口，船夫把桨塞给陆沉，梆子响过。沿河滩依次写105根系缆桩。");
      await clickWindow(app, "studio-submit");
      await configureProfiles(app);
      await selectOption(app, "studio-profile", "compatible-1");
      await submit(session);
      respond(session, (wire) => {
        const input = draftPrompt(wire);
        const plan = input.match(/雪夜渡口，船夫把桨塞给(.{2})，梆子响过。沿河滩依次写(\d+)根系缆桩/u);
        if (!plan) throw new Error("缺少接桨人或河滩场面");
        const prose = continuation.replaceAll("陆沉", plan[1]!).replace(/\n(?=[^\n]+$)/u, "\n" + moorings(Number(plan[2])));
        return { text: chapter("渡口", prose) };
      });
      const text = continuation.replace(/\n(?=[^\n]+$)/u, "\n" + moorings(105));
      const a = await waitCandidate(app, text);
      const b = await editCandidate(app, text, "紧，铜鳞", "紧，鱼鳞");
      const edited = text.replace("紧，铜鳞", "紧，鱼鳞");
      await clickWindow(app, "studio-compare");
      const scroll = (ratio?: number) => app.evalJs<{ top: number; height: number; length: number }>(`(() => {
        const el = document.querySelector('[data-testid=studio-candidate-editor]');
        ${ratio === undefined ? "" : "el.scrollTop = el.scrollHeight * " + ratio}
        return { top: el.scrollTop, height: el.clientHeight, length: el.value.length };
      })()`);
      const right = await scroll(0.33);
      await clickWindow(app, "studio-pick-a");
      expect(await waitCandidate(app, text)).toEqual(a);
      const left = await scroll(0.67);
      expect(right.top).toBeGreaterThan(0);
      expect(left.top).toBeGreaterThan(right.top);
      expect(left.height).toBeGreaterThan(300);
      await screenshot(app, "01-长稿左侧");
      await clickWindow(app, "studio-pick-b");
      expect(await waitCandidate(app, edited)).toEqual(b);
      expect(await scroll()).toEqual(right);
      await clickWindow(app, "studio-pick-a");
      expect(await scroll()).toEqual(left);
      await clickWindow(app, "studio-review");
      await submit(session);
      respond(session, (wire) => {
        const manuscript = String(wire.messages[1]?.content);
        expect(manuscript).toContain(text);
        expect(manuscript).not.toContain("鱼鳞");
        const quote = manuscript.match(/河滩第70根[^。]+。/u)?.[0];
        if (!quote) throw new Error("第70根系缆桩缺失");
        return { text: JSON.stringify({ opinions: [{ quote, comment: "这里的动作已经重复过，考虑略去。" }] }) };
      });
      await app.waitFor(() => exists(app, "studio-opinion"), "长稿有定位意见");
      await clickWindow(app, "studio-hide-panel");
      const returned = await scroll();
      expect(returned).toEqual(left);
      await screenshot(app, "02-收起意见");
      writeEvidence(session.phaseDir, "reading.json", { a, b, left, right, returned });
      if (!await exists(app, "studio-sync-scroll")) await clickWindow(app, "studio-compare");
      const railOpen = () => app.evalJs<boolean>("document.querySelector('[data-testid=studio-chapters]').getAttribute('aria-expanded') === 'true'");
      const canSync = () => app.evalJs<boolean>("document.querySelector('[data-testid=studio-sync-scroll]').clientHeight > 0");
      if (!await railOpen()) await clickWindow(app, "studio-chapters");
      await app.waitFor(async () => !await canSync(), "单栏不展示同步开关");
      await clickWindow(app, "studio-chapters");
      await app.waitFor(canSync, "双栏可以联动");
      await clickWindow(app, "studio-sync-scroll");
      const ratios = () => app.evalJs<number[]>(`[...document.querySelectorAll('.zstudio-readers textarea')]
        .map(node => node.scrollTop / (node.scrollHeight - node.clientHeight))`);
      for (const [index, target] of [[0, 0.32], [1, 0.67]] as const) {
        await app.evalJs(`(() => { const node = document.querySelectorAll('.zstudio-readers textarea')[${index}];
          node.scrollTop = (node.scrollHeight - node.clientHeight) * ${target}; })()`);
        await app.waitFor(async () => (await ratios()).every((v) => Math.abs(v - target) < 0.01), "双向同步两稿阅读进度");
      }
      await screenshot(app, "03b-联动阅读");
      await clickWindow(app, "studio-sync-scroll");
      expect(await waitCandidate(app, text)).toEqual(a);
      expect(authorFiles(sample.book)).toEqual(empty);
    });
  } finally {
    fs.rmSync(sample.scratch, { recursive: true });
  }
}, 70_000);

function controlReply(wire: Wire) {
  const instruction = draftPrompt(wire).match(/【本次要求】\n([^\n]+)/u)?.[1];
  expect(wire.body).not.toContain("山里只剩一座空亭。");
  function paused(initial: string) {
    const text = chapter("雾里人", `${initial}\n有人掀开帘子，把渡江的人一个个接上船。`);
    return { text, pauseAt: text.indexOf("有人掀开") };
  }
  switch (instruction) {
    case "写一段雾里等船的经历。": return paused(["孩子在雾里等船。",
      ...Array.from({ length: 28 }, (_, i) => `第${i + 1}声汽笛过去，白雾仍旧裹着岸上的人。`)].join("\n"));
    case "从栈桥开始这一章。": return paused("栈桥在风里轻轻晃动。");
    case "改用渡船主人的视角。": return paused("船主一脚踩上跳板。");
    case "换成从船上看岸边。": return { text: chapter("只有半章", "前面还有一层白雾。"), finish: "length" as const };
    case "从空船开始新主题。":
      expect(wire.body).not.toContain("栈桥");
      return { text: chapter("旧报", "空船漂到了芦苇丛里，船底只压着一张湿漉漉的旧报。") };
    default: throw new Error(`未收到独立的本次要求：${instruction}`);
  }
}

for (const viewport of viewports) it.runIf(process.platform === "darwin")(`M1.5 运行控制 · ${viewport.width}×${viewport.height}：取消、截断、乱序、切书撤销与重开不重发`, async () => {
  const sample = studioSample("m15-control", viewport);
  const other = path.join(sample.scratch, "other");
  try {
    // 两处书名和 bookId 故意相同，只凭目录仍须隔离。
    writeChapters(sample.book, [{ id: "ch_first", order: 1, title: "江面", body: "江面起了雾。" }]);
    writeChapters(other, [{ id: "ch_other", order: 1, title: "山里", body: "山里只剩一座空亭。" }]);
    const before = [authorFiles(sample.book), authorFiles(other)];
    const first = await studioWindow(sample, "active", async (session) => {
      const { app } = session;
      const runs = () => topics(session).flatMap((topic) => topic.runs);
      async function hold(instruction: string, initial: string) {
        await instruct(app, instruction);
        const request = await submit(session);
        expect(request.body).toContain(instruction);
        respond(session, controlReply);
        await app.waitFor(async () => (await app.getTextByTestId("studio-stream"))?.includes(initial), "可停止的流片段");
        return { seq: session.requests, runId: runs().find((run) => run.task.instruction === instruction)!.id };
      }
      await openBook(app, sample.book, "ch_first");
      await clickWindow(app, "studio-open-draft");
      await clickWindow(app, "studio-submit");
      await configureProfiles(app);
      const stopped = await hold("写一段雾里等船的经历。", "孩子在雾里等船。");
      const atEnd = () => app.evalJs<boolean>(`(() => {
        const sheet = document.querySelector(".zstudio-deltas");
        return sheet.scrollTop > 0 && sheet.scrollHeight - sheet.scrollTop - sheet.clientHeight < 2;
      })()`);
      await app.waitFor(atEnd, "长稿默认跟随最新段落");
      await app.evalJs("document.querySelector('.zstudio-deltas').scrollTop = 0");
      await app.waitFor(() => exists(app, "studio-follow"), "上翻时可以停在原处");
      expect(await atEnd()).toBe(false);
      await screenshot(app, "00-上翻流式稿件");
      await clickWindow(app, "studio-follow");
      await app.waitFor(atEnd, "点一下跟回最新段落");
      await screenshot(app, "00a-跟随新段落");
      await clickWindow(app, "studio-stop");
      await app.waitFor(() => exists(app, "studio-retry"), "取消后保留未完成片段");
      expect(runs()[0]).toMatchObject({ state: "cancelled", result: null, id: stopped.runId });
      expect(await exists(app, "studio-adopt")).toBe(false);
      expect(app.readUtilityTripwire()).toContainEqual(expect.objectContaining({ kind: "studio_wire_aborted", seq: stopped.seq }));
      await instruct(app, "换成从船上看岸边。");
      await submit(session);
      respond(session, controlReply);
      await app.waitFor(async () => (await app.getTextByTestId("studio-stream"))?.includes("输出上限"), "即使有章末标记，截断仍不能采纳");
      expect(runs()[1]).toMatchObject({ state: "failed", result: null });
      expect(topics(session).flatMap((topic) => topic.candidates)).toEqual([]);
      expect(await exists(app, "studio-adopt")).toBe(false);
      await screenshot(app, "01-未完成不可采用");
      const slow = await hold("从栈桥开始这一章。", "栈桥在风里轻轻晃动。");
      await clickWindow(app, "studio-close");
      await clickWindow(app, "studio-open-draft");
      await instruct(app, "从空船开始新主题。");
      const fast = await submit(session);
      expect(fast.body).not.toContain("栈桥");
      const secondText = "空船漂到了芦苇丛里，船底只压着一张湿漉漉的旧报。";
      respond(session, controlReply);
      const fastRef = await waitCandidate(app, secondText);
      release(session, slow.seq);
      await app.waitFor(async () => !await exists(app, "studio-running"), "较早请求晚于新主题结束");
      expect(await waitCandidate(app, secondText)).toEqual(fastRef);
      const slowTopic = topics(session).find((topic) => topic.runs.some((run) => run.id === slow.runId))!;
      expect(slowTopic.candidates).toMatchObject([{ runId: slow.runId, text: "栈桥在风里轻轻晃动。\n有人掀开帘子，把渡江的人一个个接上船。" }]);
      expect(slowTopic.candidates[0]!.ref).not.toEqual(fastRef);
      await clickWindow(app, "studio-close");
      await clickWindow(app, "studio-open-draft");
      const suspended = await hold("改用渡船主人的视角。", "船主一脚踩上跳板。");
      await clickWindow(app, "studio-close");
      await openBook(app, other, "ch_other");
      await waitBody(app, "山里只剩一座空亭。");
      expect(runs().find((run) => run.id === suspended.runId)).toMatchObject({ state: "cancelled", result: null });
      expect(app.readUtilityTripwire()).toContainEqual(expect.objectContaining({ kind: "studio_wire_aborted", seq: suspended.seq }));
      await clickWindow(app, "studio-topics");
      expect(await exists(app, "studio-topic")).toBe(false);
      expect([authorFiles(sample.book), authorFiles(other)]).toEqual(before);
      return { pid: app.child.pid, stopped, slow, fastRef, suspended, states: runs().map(({ id, state }) => ({ id, state })) };
    });
    await studioWindow(sample, "cold", async (session) => {
      const { app } = session;
      expect(app.child.pid).not.toBe(first.pid);
      await openBook(app, sample.book, "ch_first");
      await clickWindow(app, "studio-topics");
      await app.waitFor(() => exists(app, "studio-topic"), "重开读取本机运行记录");
      const stored = topics(session);
      expect(stored.flatMap((topic) => topic.runs.map(({ id, state }) => ({ id, state })))).toEqual(first.states);
      expect(stored.flatMap((topic) => topic.candidates)).toHaveLength(2);
      expect(wires(app)).toHaveLength(0);
      expect([authorFiles(sample.book), authorFiles(other)]).toEqual(before);
      writeEvidence(sample.evidence, "lifecycle.json", { first, newPid: app.child.pid, stored });
    });
  } finally {
    fs.rmSync(sample.scratch, { recursive: true });
  }
}, 90_000);
