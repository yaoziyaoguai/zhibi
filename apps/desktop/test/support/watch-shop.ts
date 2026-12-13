import { chapter, type Wire } from "./m15-window.js";

export const pitch = "妹妹要卖掉母亲留下的修表摊。姐姐来赎一块每天慢八分钟的表。用妹妹的第一人称，让我看见她舍不得，别替她解释。";
export const secret = "父亲就在对街，妹妹还不知道";
export const keep = "这表走得比你准。";
export const feedback = "她像讲解员，别介绍机芯。";
export const original = "我把表递给姐姐，心虚得不敢看她";
export const replacement = "我把表递过去，低头数了三遍找零，末了还多搁了一枚";
export const ending = "姐姐取走表。";
export const handover = "姐姐把表留在柜台，只拿走当票。";
export const action = "妹妹翻开登记簿。";
export const independent = "姐姐把当票压在柜台上。";
export const samples = [
  { text: "“工钱三十。”我说。她说妈从来只收十五。我把那张价目表翻过来给她看，背面一片白，连我也没弄明白自己想叫她看什么。“那就十五。”她掏出一张二十的。我不接。“三十。”她把钱收进皮夹，拉链没拉拢。我从抽屉里给她摸了两枚硬币。“车钱，两块。明天来，带足了。”", technique: "只报工钱，用报数回避答复" },
  { text: "螺丝滚到玻璃边上，我用小指兜住。她问还得等多久，我把刚拧紧的那一颗又拧下来。“这表走得比你准。”她把伞收了，水滴在我鞋面上。我把四颗螺丝摆成一排，最小的挨着她的大拇指。她去碰，我用指甲拨开，又从头排了一遍。卷帘门外有人问，还做不做生意。我说做。", technique: "动作拖延，借小物拉长停顿" },
];
export const alternatives = [
  { title: "姐妹争租金", consequence: "姐姐转租摊位", scenes: ["姐姐翻开租约。"], sceneSources: [[]] },
  { title: "赎表还价", consequence: "妹妹坚持收工钱，姐姐拒绝付钱", scenes: [
    "姐姐递来迟了四百八十秒的表。", "姐姐递来迟了整节短课的表。", action, independent,
  ], sceneSources: [["八分钟"], ["八分钟"], [], []] },
];
export const cost = "妹妹拒绝降价，姐姐收起钱。";
export const revise = "只改递表这一段，把心虚藏进找零。";
export const anchor = "我把登记簿放在柜台上。";

export function scene(minutes: string, voice: "price" | "screw" | "plain", line: string, terse: boolean) {
  return [
    `我在摊前贴了张转让，姐就来了。她把当票压在柜台上，指着那块每天慢${minutes}分钟的表，说妈收过钱了。`,
    "我翻开登记簿。最后一页是妈的字，挨着她的名字，工钱那格空着。门外的人还在等我报摊价。",
    voice === "price" ? "“工钱三十。”她还到十五。我又报了一遍，三十。" :
      voice === "screw" ? "我拧下螺丝，挨着她的手指排成一行。她报了个数。我拨乱了，重排。" : "她问我能不能便宜些。",
    terse ? "她收起钱。门外的人敲了敲玻璃，我没抬头。" : "我告诉她新换的机芯得另算。",
    ...(line ? [`“${line}”`] : []),
    "我在玻璃上写了个零。", `${original}。`, "我在玻璃上写了个零。",
    anchor, ending,
  ].join("\n");
}

export function sequel(holder: string | undefined) {
  if (!holder) return "柜台上的登记簿翻了一页。\n门口来了个陌生人，抖开一张招租的红纸，问我借刷子。我把刷子给了他。";
  return `${holder}拿着当票去了街口的寄卖行。\n我追到时，她已经在转让栏里按了手印。柜台里的人拿尺子压住票角，沿虚线撕下半截，塞给身后的买主。\n“表还在我这儿。”\n“那就劳你明早开门。”\n我回去揭那张转让，纸干在玻璃上，只揭下来半个转字。\n第二天来开门的人比我早。他摊开手，掌心是那半张票。`;
}

export function watchReply({ messages, body }: Wire) {
  if (/父亲|对街|科技推演|栖港|社会演化/u.test(body)) throw new Error("夹带本机备注或其他题材");
  const system = String(messages[0]!.content);
  const prompt = String(messages[1]!.content);
  if (prompt.includes("【本次要求】\n继续")) {
    if (!prompt.includes("妹妹的第一人称")) throw new Error("缺续章人称");
    if (!prompt.includes(anchor) || /姐姐取走表|赎表还价|写法偏好|所选样段|慢八分钟/u.test(prompt)) throw new Error("接续来源失效");
    const found = prompt.match(/(姐姐|姑姑)把表留在柜台，只拿走当票。/u);
    const tool = messages.find((row) => row.role === "tool");
    if (!tool) return { toolQuery: found ? "当票" : "登记簿" };
    const cited = String(tool.content);
    if (!cited.includes(found ? found[0] : anchor)) throw new Error("工具缺交接引文");
    return { text: chapter("半张票", sequel(found?.[1])) };
  }
  if (system.includes("只交付操作对象")) {
    if (!prompt.includes(revise) || !prompt.includes(`【任务原文】\n${original}`) || prompt.includes(ending)) throw new Error("局改指令或选区不符");
    return { text: replacement };
  }
  const minutes = prompt.match(/每天慢([八六五])分钟的表/u)?.[1];
  if (!minutes || !prompt.includes("妹妹的第一人称") || !prompt.includes("卖掉母亲留下的修表摊") ||
      !prompt.includes("姐姐来赎一块") || !prompt.includes("别替她解释")) throw new Error("缺少前提或叙述人称");
  if (system.includes("讨论作者的问题")) {
    if (!prompt.includes("两种") || !prompt.includes("闹翻")) throw new Error("缺少走向请求");
    return { text: JSON.stringify({ reply: "也可以让她们出海捞月。", options: alternatives,
      projections: [{ horizon: "无关推演", change: "停业", pressure: "涨租" }] }) };
  }
  if (prompt.includes("按约定写完整章") && !prompt.includes(cost)) throw new Error("缺少代价");
  if (prompt.includes("【所选方向】") || prompt.includes("按约定写完整章") || system.includes("试写同一场面")) {
    if (!prompt.includes(action) || !prompt.includes(independent) || /四百八十秒|整节短课|翻开租约|出海捞月|无关推演/u.test(body)) {
      throw new Error("条件更正丢失或串入旧走向");
    }
  }
  if (system.includes("试写同一场面")) {
    if (!prompt.includes("还价") || !prompt.includes(cost)) throw new Error("未收到场面或代价");
    return { text: JSON.stringify({ samples }) };
  }
  if (!system.includes("[[章末]]")) throw new Error("非整章任务");
  const price = prompt.includes(samples[0]!.text);
  const screw = prompt.includes(samples[1]!.text);
  if (prompt.includes("所选样段") !== (price || screw) || price && screw) throw new Error("样段身份不唯一");
  const line = prompt.match(/必留原句（逐字）：([^\n]+)/u)?.[1] ?? "";
  return { text: chapter("打烊", scene(minutes, price ? "price" : screw ? "screw" : "plain", line, prompt.includes(feedback))) };
}
