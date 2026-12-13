import { expect } from "vitest";
import { chapter, type Wire } from "./m15-window.js";

export const evidence = "船夫把桨留在茶寮门外。";
export const question = "老崔究竟认没认出来？给我两个会导致不同后果的走向。";
export const followUp = "第二条会不会提前泄底？";
export const choose = "选第二条，让陆沉仍拿不准，把藏符放在灭灯前，直接写这一章。";
export const alternatives = [
  { title: "当面认出", consequence: "船夫一听旧名便解缆，渡船已经开走。", scenes: ["叫出旧名", "渡船驶远"] },
  { title: "只看见老崔熄灯", consequence: "陆沉仍拿不准，船夫根本没有开船。", scenes: ["老崔灭灯", "陆沉藏符", "渡船留在原地"] },
] as const;
export const reordered = ["陆沉藏符", "老崔灭灯", "渡船留在原地"];
export const answer = "别让陆沉看清灯下的脸，读者就只能和他一起猜。";
export const opening = "东窗上落了一层霜。";
export const aDialogue = "“这一盏，算谁的？”";
export const bDialogue = "“手别抖，茶要洒了。”";
export const bEdited = "“茶别倒满，给雪留一口。”";
export const bEnding = "船夫根本没有开船。";
export const oldFish = "他把带着𠮷字的半块鱼符藏进袖口。";
export const newFish = "陆沉把那半块鱼符交到了船夫手里。";
export const dark = "老崔两指捻住灯芯，灯熄了。";
export const clapper = "陆沉听见三声梆子。";
export const privateThought = "老崔暗想，靠门那柄短桨里藏着密约。";
export const critique = "老崔勃然大怒，碰翻了茶碗。";
export const comment = "不要直说情绪，换个小动作；门口那柄桨还在。";
export const contradiction = "船夫整夜没把桨放在茶寮门外。";
export const conflict = "前文已写船夫把桨留在门外，不能又说整夜没放过。";
export const variant = "另写一版，用船夫没有开船收尾。";
export const combined = "保留 A 的对白、B 的收尾。";
export const branch = "照选定走向和场景先后写这一章。";
export const replot = "另写一版，重排灯与鱼符的动作，删去矛盾的桨。";
export const move = "按本次决定的次序重写这两个动作。";
export const departed = "渡船已经开走。";
export const hiddenA = "陆沉把铜鱼藏进靴筒里。";
export const darkA = "老崔抬起袖子，灯灭了。";
export const prompt = "从灭灯后继续";
export const ash = "陆沉把半块鱼符藏在袖里。";
export const fade = "油灯灭了。";

export function message(wire: Wire, role: string): string {
  const entries = wire.messages.filter((row) => row.role === role);
  expect(entries, `渡口：缺少或重复 ${role} 消息`).toHaveLength(1);
  const content = entries[0]!.content;
  if (typeof content !== "string") throw new Error(`渡口：${role} 不是文本`);
  return content;
}

function section(user: string, name: string): string {
  const tag = `【${name}】\n`;
  const rows = user.split(/\n\n(?=【[^】]+】\n)/u).filter((entry) => entry.startsWith(tag));
  if (rows.length !== 1) throw new Error(`渡口：${name} 应有唯一来源，实际 ${rows.length} 份`);
  return rows[0]!.slice(tag.length);
}

export function mergeText(user: string) {
  const a = section(user, "候选 A");
  const b = section(user, "候选 B");
  const official = section(user, "正式基稿");
  expect(new Set([a, b, official]).size).toBe(3);
  const dialogueA = a.match(/^“[^”]+”$/gmu);
  const dialogueB = b.match(/^“[^”]+”$/gmu);
  if (dialogueA?.length !== 1 || dialogueB?.length !== 1 || dialogueA[0] === dialogueB[0]) {
    throw new Error("渡口：候选对白未分开");
  }
  return b.replace(dialogueB[0]!, dialogueA[0]!);
}

function scenes(user: string) {
  const decision = section(user, "所选方向");
  const selected = alternatives.find(({ title }) => decision.includes(title));
  if (selected === undefined || !decision.includes(selected.consequence)) throw new Error("渡口：走向或人物后果丢失");
  const other = alternatives.find((item) => item !== selected)!;
  for (const text of [other.title, other.consequence, ...other.scenes]) expect(decision).not.toContain(text);
  for (const action of selected.scenes) expect(decision.split(action)).toHaveLength(2);
  return [...selected.scenes].sort((a, b) => decision.indexOf(a) - decision.indexOf(b));
}

/** 只解析适配器已序列化的角色消息；调用次序、当前窗口和作者选择不作为模拟模型输入。 */
export function ferryReply(wire: Wire) {
  const user = message(wire, "user");
  const system = message(wire, "system");
  const json = (data: unknown) => ({ text: JSON.stringify(data) });
  if (system.includes("检查阅读效果")) {
    expect(section(user, "任务原文")).toContain(bEdited);
    for (const text of [question, evidence, "【本次要求】", "【所选方向】", "【讨论摘录】", "这句作者计划", bDialogue]) {
      expect(wire.body).not.toContain(text);
    }
    return json({ opinions: [] });
  }
  const request = section(user, "本次要求");
  if (request === prompt) {
    for (const item of [newFish, clapper]) expect(user).toContain(item);
    for (const item of [oldFish, hiddenA, aDialogue, privateThought, "密约", contradiction, question, departed, "【所选方向】", "【讨论摘录】"]) {
      expect(wire.body).not.toContain(item);
    }
    if (!wire.messages.some((row) => row.role === "tool")) return { toolQuery: "半块鱼符" };
    const quote = message(wire, "tool");
    expect(quote).toContain(newFish);
    const owner = quote.match(/鱼符交到了([^。]+)手里/u)![1];
    const sound = user.match(/听见([^。]+梆子)。/u)![1];
    return { text: chapter("隔水听声", `${owner}攥着那半块鱼符，把拳头伸进船篷。\n${sound}的余音还在水上。陆沉只看见帘子动了一下，没看清篷里有谁。\n“还过河吗？”他问。`) };
  }
  if (system.includes("只交付操作对象")) {
    const object = section(user, "任务原文");
    if (request === "改成一个更轻的动作。" && object === "抿了抿嘴") return { text: "垂下眼" };
    if (request === "换一种反应。" && object === "垂下眼") return { text: "捻了捻手指", pauseAt: 2 };
    const actions = scenes(user);
    if (request === "再克制一点" && object === "勃然大怒" && section(user, "原版意见") === comment) {
      return { text: actions[0] === "陆沉藏符" ? "抿了抿嘴" : "眯起了眼" };
    }
    if (request === "换个动作，别写心理。" && object === "抿了抿嘴") return { text: "轻轻咳嗽", pauseAt: 2 };
    if (request === move && object === `${oldFish}\n${dark}`) {
      return { text: actions[0] === "陆沉藏符" ? `${ash}\n${fade}` : `${fade}\n${ash}` };
    }
    throw new Error(`渡口：返修指令与稿版不匹配 ${request} / ${object}`);
  }
  expect(user, "渡口：未收到作者问题").toContain("老崔究竟认没认出来？");
  expect(user).toContain(evidence);
  if (request === question && system.includes("讨论作者的问题")) {
    return json({ reply: "认出来和只熄灯，会让渡船停在不同地方。", options: alternatives });
  }
  if (request === followUp) {
    expect(system).toContain("本轮只讨论");
    expect(user).toContain(alternatives[1].consequence);
    return json({ reply: answer, options: [] });
  }
  if (request === choose && system.includes("讨论作者的问题")) {
    const rows = user.split("\n");
    const selected = rows.indexOf(`2. ${alternatives[1].title}`);
    expect(selected).toBeGreaterThanOrEqual(0);
    expect(rows[selected + 1]).toBe(alternatives[1].consequence);
    const actions = rows.slice(selected + 2, selected + 5);
    expect(actions).toEqual(alternatives[1].scenes);
    if (request.includes("藏符放在灭灯前")) actions.splice(0, 2, actions[1]!, actions[0]!);
    expect(system).toContain('"order":"original"');
    const order = actions.map((action) => rows.indexOf(action, selected + 2) - selected - 1);
    return json({ reply: "保留他心里的疑问。", options: [], draft: { option: Number(rows[selected]!.split(".")[0]), order } });
  }
  const actions = scenes(user);
  const hideFirst = actions[0] === "陆沉藏符";
  if (system.includes("核对连续性")) {
    const text = section(user, "任务原文");
    expect(text).toContain(bEdited);
    expect(text).toContain(opening);
    expect(text).toContain(critique);
    expect(text).toContain(contradiction);
    const opinions = [{ quote: critique, comment, evidence }, { quote: contradiction, comment: conflict, evidence }];
    if (!hideFirst && text.indexOf(oldFish) < text.indexOf(dark)) {
      opinions.unshift({ quote: oldFish, comment: "按新版，先灭灯，后藏符。", evidence });
    }
    return json({ opinions });
  }
  expect(system).toContain("完整可读的章节");
  if (request === combined) return { text: chapter("旧茶新雪", mergeText(user)) };
  if (actions.includes("渡船驶远")) {
    expect(request).toBe(branch);
    expect(user).not.toContain(alternatives[1].consequence);
    return { text: chapter("空渡", `老崔在灯下叫出陆沉的旧名。\n河面传来竹篙入水的轻响。${departed}`) };
  }
  expect(user).not.toContain(alternatives[0].consequence);
  expect(actions.at(-1)).toBe("渡船留在原地");
  if (request === branch) {
    const sequence = hideFirst ? [hiddenA, darkA] : [darkA, hiddenA];
    return { text: chapter("渡口守夜", [...sequence, bEnding].join("\n")) };
  }
  if (request === choose) {
    expect(user).toContain(opening);
    const sequence = hideFirst ? [hiddenA, darkA] : [darkA, hiddenA];
    const text = chapter("渡口无声", [opening, "渡口的雪铺了一尺深。屋里只有一盏油灯，烛心在灯罩里打了一个结。", aDialogue,
      sequence.join(""), "黑暗里他摸索着茶碗，想起进门前还靠在墙上的那柄桨。", "他没有听见解缆声。雪已经把那条船和岸缝在了一起。"].join("\n"));
    return { text, pauseAt: text.indexOf(aDialogue) };
  }
  const base = section(user, "另写底稿");
  expect(base).toContain(opening);
  if (request === variant && base.includes(aDialogue)) {
    const sequence = hideFirst ? [oldFish, dark] : [dark, oldFish];
    return { text: chapter("没开的船", [opening, "陆沉站在门口。灯芯爆了一声，老崔抬了抬眼，没有喊他。", bDialogue, critique,
      contradiction, "碗碎在陆沉脚边，溅起一小蓬茶叶。", ...sequence, clapper,
      "他仍拿不准方才那句话是说给谁听的。茶寮外河面一片漆黑，水上没有桨声。", bEnding, ""].join("\n")) };
  }
  if (request === replot && base.includes(bEdited) && base.includes(contradiction)) {
    const sequence = hideFirst ? [ash, fade] : [fade, ash];
    return { text: chapter("灯花", [opening, bEdited, ...sequence, bEnding].join("\n")) };
  }
  throw new Error(`渡口：未识别的任务或底稿 ${request}`);
}
