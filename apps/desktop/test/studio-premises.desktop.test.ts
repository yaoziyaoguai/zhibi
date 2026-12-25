import fs from "node:fs";
import { expect, it } from "vitest";
import { clickWindow, openBook } from "./support/m12-window.js";
import { waitIndexDisplay } from "./support/m13-window.js";
import { archiveStudio, authorFiles, chapter, configureProfiles, exists, instruct, nextWire, respond, screenshot,
  selectOption, studioSample, studioWindow, submit, topics, viewports, waitCandidate, wires, writeChapters, type Wire } from "./support/m15-window.js";

const initial = "雾季的书铺每年只寄三封信。";
const corrected = initial.replace("三封", "五封");
const extra = "邮差每天清早上山。";
const quote = "窗边挂着一把旧钥匙。";
const action = "邮差拿起信封。";
const privateLine = "店主心中记起了妹妹的叮嘱。";
const directions = [
  { title: "哥哥搬走了", consequence: "旧址无人签收。", scenes: ["邮差敲响木门。"] },
  { title: "妹妹调换了地址", consequence: "家人会追查妹妹。", scenes: [action, "店主私下收走存根。"] },
];
const late = `${extra}请保密，不揭底。第二条怎么写？`;
const draft = "就按选定的走向写完本章。";
const closing = "他踮起脚，手在窗边停了一下。";
const reply = (text: string, options: typeof directions = []) => ({ text: JSON.stringify({ reply: text, options }) });

function postOffice(wire: Wire) {
  const system = wire.messages[0]!.content;
  const author = wire.messages[1]!.content;
  if (typeof system !== "string" || typeof author !== "string") throw new Error("书铺未收到完整的指令和作者材料");
  expect(wire.body).not.toMatch(/专业辅助|科技推演|社会演化|悬疑线索|角色认知|叮嘱/u);
  if (author.includes(initial)) {
    expect(system).toContain("本轮只讨论");
    return reply("从送不到的信入手。", directions);
  }
  expect(author).toContain(corrected);
  expect(wire.body).not.toMatch(/三封|妹妹|哥哥|私下|存根|旧址/u);
  if (author.includes("重新讨论变化后的安排")) return reply("留一封给山上吧。");
  if (author.includes(late)) {
    expect(system).toContain("draft");
    expect(author).toContain(action);
    return reply("暂时只让他看清邮戳。");
  }
  expect(author).toContain(extra);
  expect(author).toContain(action);
  expect(author).toContain(quote);
  if (system.includes("核对连续性")) {
    expect(author).toContain(closing);
    if (wire.messages.length === 2) return { toolQuery: "旧钥匙" };
    expect(wire.messages.map(({ role }) => role)).toEqual(["system", "user", "assistant", "tool"]);
    const call = wire.messages[2]!.tool_calls![0]!;
    expect(call.function.name).toBe("find_source");
    expect(JSON.parse(call.function.arguments)).toEqual({ query: "旧钥匙" });
    const tool = wire.messages[3]!;
    expect(tool.tool_call_id).toBe(call.id);
    expect(tool.content).toContain(quote);
    return { text: JSON.stringify({ opinions: [{ quote: closing, evidence: quote, comment: "可让他的手避开钥匙。" }] }) };
  }
  expect(author).toContain(draft);
  expect(author).not.toContain(directions[0]!.scenes[0]);
  expect(system).toContain("[[章末]]");
  const count = author.match(/每年只寄(.+)封信。/u)![1]!;
  return { text: chapter("上山", `清早，${action}今年的${count}封信，全在这儿了。\n${closing}`) };
}

for (const viewport of viewports) it.runIf(process.platform === "darwin")(`前提与引文 · ${viewport.width}×${viewport.height}：自然语言更正、追加、后置保密和同句多来源`, async () => {
  const book = studioSample("m15-premises", viewport);
  try {
    writeChapters(book.book, [{ id: "ch_dawn", title: "来信", body: quote + privateLine, order: 1 }], "雾季书铺");
    const before = authorFiles(book.book);
    await studioWindow(book, "post", async (session) => {
      const { app } = session;
      await openBook(app, session.book, "ch_dawn");
      await waitIndexDisplay(app, "ready");
      await clickWindow(app, "studio-open-discuss");
      await instruct(app, initial);
      await clickWindow(app, "studio-submit");
      await configureProfiles(app);
      await selectOption(app, "studio-profile", "compatible-1");
      async function send(text: string) {
        await instruct(app, text);
        await clickWindow(app, "studio-lenses");
        await clickWindow(app, "studio-lenses-off");
        await clickWindow(app, "studio-hide-panel");
        await submit(session);
        respond(session, postOffice);
      }
      async function discussion(text: string, result: string) {
        await send(text);
        await app.waitFor(async () => (await app.getTextByTestId("studio-discussion"))?.includes(result), result);
      }
      await discussion(initial, "从送不到的信入手");
      await discussion("把“三封”改为“五封”。", "留一封给山上");
      await clickWindow(app, "studio-allow-draft");
      await discussion(late, "只让他看清邮戳");
      expect(topics(session)[0]!.candidates).toHaveLength(0);
      await clickWindow(app, "studio-decisions");
      await app.waitFor(() => exists(app, "studio-premise"), "方向栏可核对当前前提");
      const inputs = await app.evalJs<string[]>(`[...document.querySelectorAll('[data-testid=studio-premise]')].map(input=>input.value)`);
      await screenshot(app, "更正后的实际前提");
      expect(inputs).toEqual([corrected, extra]);
      await clickWindow(app, "studio-hide-panel");
      await clickWindow(app, "studio-direction", 1);
      await clickWindow(app, "studio-confirm-direction");
      await app.waitFor(() => exists(app, "studio-write-direction"), "已选择原始讨论中的第二条");
      await clickWindow(app, "studio-write-direction");
      await send(draft);
      const result = await waitCandidate(app, `清早，${action}今年的五封信，全在这儿了。\n${closing}`);
      await clickWindow(app, "studio-review");
      await selectOption(app, "studio-review-mode", "continuity");
      await send("核对他的动作和窗边物件。");
      await nextWire(session);
      respond(session, postOffice);
      await app.waitFor(() => topics(session)[0]!.opinions.length === 1, "同一位置的两次引用可以定位");
      const topic = topics(session)[0]!;
      expect(topic.opinions[0]).toMatchObject({ candidate: result, evidence: { sourceOffset: 0, source: { chapter: "ch_dawn", quote } } });
      expect(topic.runs.at(-1)!.materials.filter((item) => item.source?.quote === quote)).toHaveLength(2);
      expect(wires(app)).toHaveLength(6);
      expect(authorFiles(session.book)).toEqual(before);
      await screenshot(app, "审稿同一句证据");
    });
    archiveStudio(book);
  } finally {
    fs.rmSync(book.scratch, { recursive: true });
  }
}, 80_000);
