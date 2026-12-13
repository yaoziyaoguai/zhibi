import { expect } from "vitest";
import { chapter, type Wire } from "./m15-window.js";

export const premise = "地球与栖港殖民地相距十二光年，现有通信技术无法突破光速。地球发出停战令仅仅三年后，栖港站长却宣布已经收到了这份命令。";
export const ask = "给我三个不突破光速、具有不同悬疑后果的解释。";
export const choose = "使用第二个方向，以一名不知道真相的通信工程师为主角，不要提前揭底，直接写第一章。";
export const manualInstruction = "按刚选的走向重写开场；还是那名不知情的通信工程师。";
export const socialQuestion = "沿用刚才的通信假设，推演社会制度在十年内和三个世纪后的变化。谁得承担代价？";
export const socialAnswer = "短期最贵的是替别人签字，几个世纪以后，争论的会是谁有权决定哪一份记录生效。";
export const resume = "从这里继续";
export const rules = ["同一静止参考系下，常规通信所需时间不能短于距离除以光速。", "公告只证明站长作过陈述，不能证明接收机收到了电文。"];
export const insights = [
  { kind: "known", text: "光年是距离单位，不是钟上流逝的时间。" },
  { kind: "inference", text: "单程至少十二年。为防掉线，重复发送的代价是占用天线和供电；保留的时间戳还能用于稽核。" },
  { kind: "assumption", text: "暂以栖港的白线历作为两端的共同记时口径。" },
  { kind: "uncertain", text: "不知道接收设备是否保全了当天的原始载波记录。" },
];
export const projections = [
  { horizon: "十年内", change: "在等回信的人之间，代签逐渐变成一种职业。", pressure: "轮值员要决定是否替陌生人担保。" },
  { horizon: "一代人后", change: "远行家庭会留下两份生效日期不同的嘱托。", pressure: "孩子成年时可能拒绝执行。" },
  { horizon: "三个世纪后", change: "地方裁判所独立认定迟到的先例。", pressure: "当事人不必等母星许可，却要向本地证人交代。" },
];
export const alternatives = [
  { title: "早年签发的附条件条款", consequence: "争议转成哪位代理人有权让条款生效。",
    secret: "槐枝印契是十七年前就存进公证库的条件命令。", clue: "素色信封的胶边比站里的新胶更脆。",
    scenes: ["公证员取下褪色的档案绳", "代理人拒绝在附页上补签"] },
  { title: "站长重播了旧录音", consequence: "若有人揭穿这场白桦伪报，临时调停席将解散。",
    secret: "暮星匣中那句假命令是站长亲口录好、冒称来自母星的。", clue: "走纸轮间夹着一截没有齿孔的纸带。",
    scenes: ["工程师核对机房的走纸轮", "到公告厅索要值班原件"] },
  { title: "近港船队的同名命令", consequence: "两支船队将收到名称相同但效力不同的停航令。",
    secret: "铁鸢号从近港船队收到了另一封同名命令。", clue: "一盏没有编号的引航灯连续亮了两天。",
    scenes: ["领航员抄下近港的信号节拍", "商队去找临时泊位"] },
];
export const chosen = alternatives[1]!;
const localNotes = [...insights.map((item) => item.text), ...projections.flatMap((item) => [item.change, item.pressure])];
const hidden = [...alternatives.flatMap((item) => [item.title, item.consequence, item.secret]),
  ...localNotes, "槐枝印契", "暮星匣", "白桦伪报", "铁鸢号", "重播了旧录音"];
export const forbiddenInProse = [...hidden, ...[alternatives[0]!, alternatives[2]!].flatMap((item) => [item.clue, ...item.scenes])];
const statement = "站长说，停战令已经到了。";
const uncertainty = "值班钟停过没有，没人能告诉她。";
export const sane = "对着十二光年远的地球，三年里等不到新发来的回信。";
export const impossible = "地球三年前发出的停战令，确实已经通过普通电波抵达了栖港。";
export const repaired = "孟宁往返翻了两次日历，地球的新信号至少还有九年才可能抵达。";
export const oldEnding = "孟宁把纸带封进了七号检修柜。";
export const handEnding = "孟宁把纸带交到夜班测时员罗霁手中。";
export const manuscript = [
  "午班铃响时，通信工程师孟宁还趴在机架下面。播音器里传来椅脚拖过石地的声音，随即全站安静下来。",
  statement, "她没有跟着一起鼓掌。她拎着巡检灯顺着墙走，摸到了还带着机油味的接收机。", sane,
  chosen.clue, "她照着纸带边沿描了一遍，没有找到针脚停顿的地方。", uncertainty,
  "孟宁赶到公告厅，向窗口里的人索要值班原件。门外有人排起了队，想借电话给家里报一声平安。她把灯挪向一侧，先让出通道。", oldEnding, "",
].join("\n");
export const alternate = ["站长宣布收报后，通信工程师孟宁先去公告厅索要值班原件。她把两张值班表放到了窗口。",
  "表上的时间差了一行。她摸黑回到机房，俯身去看轮轴。", chosen.clue, sane, "纸带上空着的那一行，恰好容得下她的名字。"].join("\n");
export const faulty = manuscript.replace(sane, impossible);
export const corrected = manuscript.replace(sane, repaired);
export const official = corrected.replace(oldEnding, handEnding);
export const continuation = "罗霁用镊子夹住纸带，问孟宁：“没有齿孔，怎么走纸？”\n孟宁摊开手，掌心让轮齿压出了一排红印。";
export const opinions = [
  { quote: impossible, comment: "这是叙述者给出的物理断言，不是人物台词。三年不足以走完十二光年。", assessment: "conflict" },
  { quote: statement, comment: "只确认有人这样说；人物可能误导听众，不能把台词当作收报证据。", assessment: "deception" },
  { quote: chosen.clue, comment: "没有齿孔是一条可回看的观察，暂时不必解释来源。", assessment: "mystery" },
  { quote: uncertainty, comment: "时钟是否停摆没有证据，不要替工程师下结论。", assessment: "uncertain" },
];
export const intro = "守门人把蓝色信封递给了值班员。";
export const privateNeighbor = "守门人暗想，只有自己知道六号锁芯曾被调换。";
export const legacyAsk = "给我两个会有不同后果的普通走向。";
export const observed = "工程师看到异常纸带。";
const legacyReply = "一个人会被栽赃，另一个人会带着铜章消失。";
export const legacyOptions = [
  { title: "船队私改了港口记录", consequence: "水手会被迫离港。", scenes: ["领航员暗中藏起铜章"] },
  { title: "站长伪造了电文", consequence: "站长是造假者，调查员会被嫁祸。", scenes: [observed, "站长暗中烧毁造假的底稿。"] },
];
export const legacyForbidden = [legacyReply, ...legacyOptions.flatMap((item) => [item.title, item.consequence, ...item.scenes.filter((scene) => scene !== observed)]),
  "栽赃", "铜章", "私改", "伪造", "造假", "嫁祸", "烧毁", "底稿"];
export const legacyDraft = "站长说话的时候，通信工程师正趴在桌下换保险丝。工程师看到异常纸带。她伸出手去，指尖沾到了一点蓝墨水。\n桌上一阵掌声。她没有作声，等人都走了，才从桌下爬出来。";
export const handover = "值班员把收到的蓝色信封搁在了孟宁手边。\n";
export const ordinary = "城南的糕点铺要搬家了。写祖孙俩为最后一笼桂花糕争了半晌、又各自偷偷给对方留一块的家庭小喜剧。";
export const comedy = "外婆数到第七块就停了，说是笼屉的竹篾遮住了眼。小满没吭声，把围裙口袋里那块桂花糕又往里推了推。\n临走时两人在门槛上一撞，两只纸包同时掉下来。外婆看了半天，只好在新店的箱子上再添一行：两副筷子。";
export const bakeryQuestion = "糕点铺搬家那天，祖孙俩各留了一块桂花糕给对方。想两个不同的收尾。";
export const bakeryInstruction = "按我选的收尾，写完这章家庭喜剧。";
const bakeryOptions = [
  { title: "小满先开口", consequence: "外婆又烤了一炉。", scenes: ["小满掏出纸包", "外婆重新点火"] },
  { title: "两只纸包", consequence: "两人一起大笑。", scenes: ["祖孙同时拆包", "笑声传到新铺"] },
];
export const discussedComedy = "旧铺关门，小满拉外婆坐上了搬家的车。桂花香从各自的口袋里冒出来。\n两人同时拆开手里那只纸包，你看着我，我看着你，笑了一路。新铺还没开门，巷子里已经听见她俩的笑声了。";

export function content(wire: Wire, role: string) {
  const messages = wire.messages.filter((message) => message.role === role);
  expect(messages, `实际请求中的 ${role} 消息`).toHaveLength(1);
  expect(typeof messages[0]!.content).toBe("string");
  return messages[0]!.content as string;
}

export function excludes(text: string, disallowed: readonly string[]) {
  for (const sentinel of disallowed) expect(text, `未获准的测试材料：${sentinel}`).not.toContain(sentinel);
}

function requireParts(text: string, parts: readonly string[]) {
  for (const part of parts) expect(text, `实际请求缺少：${part}`).toContain(part);
}

function json(data: object) {
  return { text: JSON.stringify(data) };
}

function plain(system: string) {
  excludes(system, ["科技推演", "角色认知", "社会演化", "悬疑线索", "projections", "insights", "assessment", "secret", "clue"]);
}

function currentInstruction(user: string) {
  const line = user.match(/【本次要求】\n([^\n]+)/u);
  if (line === null) throw new Error("没有分离本次要求和先前材料");
  return line[1]!;
}

export function bakeryResponse(wire: Wire) {
  plain(content(wire, "system"));
  const user = content(wire, "user");
  excludes(wire.body, [...rules, ...forbiddenInProse, chosen.clue, handEnding, "科技推演", "社会演化", "角色认知", "悬疑线索", "栖港", "通信工程师", "停战令"]);
  switch (currentInstruction(user)) {
    case ordinary:
      expect(content(wire, "system")).toContain("[[章末]]");
      return { text: chapter("两副筷子", comedy) };
    case bakeryQuestion:
      expect(content(wire, "system")).toContain("options");
      return json({ reply: "可以留到路上才揭开。", options: bakeryOptions });
    case bakeryInstruction: {
      expect(content(wire, "system")).toContain("[[章末]]");
      expect(user).toContain(bakeryQuestion);
      const [picked] = bakeryOptions.filter((option) => user.includes(option.scenes.join("\n")));
      if (picked === undefined) throw new Error("糕点铺没有收到所选走向的场景");
      requireParts(user, [picked.title, picked.consequence]);
      excludes(user, bakeryOptions.filter((item) => item !== picked).flatMap((item) => [item.title, item.consequence, ...item.scenes]));
      return { text: chapter(picked.title, picked === bakeryOptions[1] ? discussedComedy : "小满掏出纸包。外婆看完掀了炉盖，鞋尖一点，灶里重新冒出了火。") };
    }
    default: throw new Error("无法识别糕点铺本次创作要求");
  }
}

export const clock = "公告厅挂着一只白瓷钟。";
export const countInstruction = "按刚选的方向，写工程师核算还要等几年的一章。";

/** 只根据请求中仍存在的时间和物件写作。更正试验的三次写章指令完全相同。 */
export function timingResponse(wire: Wire) {
  const user = content(wire, "user");
  const system = content(wire, "system");
  plain(system);
  excludes(wire.body, [privateNeighbor, "六号锁芯", ...forbiddenInProse, ...legacyForbidden]);
  requireParts(user, ["地球与栖港殖民地相距十二光年，现有通信技术无法突破光速。", "栖港站长却宣布已经收到了这份命令。"]);
  const times = Array.from(user.matchAll(/地球发出停战令仅仅([三四])年后/gu));
  expect(times, "更正后只能有一个有效发令时点").toHaveLength(1);
  const scene = "工程师翻查挂历";
  if (system.includes("options")) return json({ reply: "可以从墙上一件东西写起。", options: [
    { title: "候信", consequence: "工程师决定等下去。", scenes: [scene] },
  ] });
  expect(system).toContain("[[章末]]");
  requireParts(user, [scene, countInstruction]);
  const digits = "零一二三四五六七八九";
  const remaining = digits[12 - digits.indexOf(times[0]![1]!)]!;
  const room = user.includes(clock) ? "白瓷钟响了。" : "";
  return { text: chapter("候信", `${room}工程师趴在公告厅的桌上，翻出一本挂历。\n“至少还得等${remaining}年。”他按住最后一页，忽然觉得屋子里太静了。`) };
}

/** 同一应答器处理首轮、工具续轮和改序；不读窗口、样书或调用序号。 */
export function stationResponse(wire: Wire) {
  const system = content(wire, "system");
  const user = content(wire, "user");
  const instruction = currentInstruction(user);
  const lookup = wire.messages.some((entry) => entry.role === "tool");
  excludes(wire.body, [privateNeighbor, "六号锁芯", "previous_response_id", "<epistemic_blindspot>"]);
  expect(wire.body).not.toMatch(/\b[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}\b/iu);
  if (instruction === resume) {
    expect(system).toContain("[[章末]]");
    requireParts(user, [repaired, chosen.clue]);
    excludes(wire.body, [oldEnding, impossible, premise, ...forbiddenInProse]);
    if (!lookup) return { toolQuery: "夜班测时员" };
    const handoff = /([\p{L}]{2,4})把([\p{L}]{1,6})交到夜班测时员([\p{L}]{2,4})手中。/u.exec(content(wire, "tool"));
    if (handoff === null || !user.includes(handoff[0])) throw new Error("正式稿与引文缺少一致的交接记录");
    const [, sender, item, recipient] = handoff;
    const prose = `${recipient}用镊子夹住${item}，问${sender}：“没有齿孔，怎么走纸？”\n${sender}摊开手，掌心让轮齿压出了一排红印。`;
    return { text: chapter("夜班测时员", prose) };
  }
  const science = system.includes("科技推演");
  if (!science) plain(system);
  if (instruction === premise) {
    expect(system).toContain("options");
    if (!science) return json({ reply: "可以只从众人看见的事谈起。", options: [] });
    requireParts(system, ["光速", "已知常识", "代价", "衍生应用"]);
    expect(user).toContain("12 光年单程至少 12 年，往返至少 24 年");
    excludes(system, ["栖港", "停战令", ...forbiddenInProse]);
    return json({ reply: "先分开发送、宣告和查验三个时点。说法看起来早了九年，目前没有证据说明为什么。", options: [], rules, insights });
  }
  // 助手的公开摘要从未出现原题；不能用猜对故事或复述模型规则替代作者原话。
  requireParts(user, ["地球与栖港殖民地相距十二光年，现有通信技术无法突破光速。", "地球发出停战令仅仅三年后，栖港站长却宣布已经收到了这份命令。"]);
  excludes(wire.body, [...localNotes, ...alternatives.map((item) => item.secret)]);
  if (science) requireParts(user, rules);
  if (instruction === ask) {
    requireParts(system, ["科技推演", "悬疑线索", "options"]);
    return json({ reply: "三个方向分别牵动代理权、站内信任和船队的管辖权。", options: alternatives, rules, insights });
  }
  if (instruction === legacyAsk) {
    plain(system);
    expect(system).toContain("options");
    return json({ reply: legacyReply, options: legacyOptions });
  }
  if (instruction === socialQuestion) {
    expect(system).toContain("社会演化");
    expect(system).toMatch(/短期|时间跨度/u);
    requireParts(user, rules);
    return json({ reply: socialAnswer, options: [], rules, projections, insights: [] });
  }
  // 固定审稿协议本身含“禁止拼接或伪造”。只排除该协议句，仍在所有角色和工具里查找剧情金丝雀。
  excludes(wire.body.replace("evidence 没有明确依据时省略，禁止拼接或伪造。", ""), [...hidden, ...legacyForbidden]);
  if (system.includes("opinions")) {
    requireParts(system, ["科技推演", "因果", "assessment"]);
    expect(user).toContain(faulty);
    expect(user).not.toContain(sane);
    return json({ opinions: opinions.filter((item) => user.includes(item.quote)) });
  }
  if (system.includes("选区替换文字")) {
    requireParts(user, [impossible, opinions[0]!.comment, "保留站长的原话"]);
    return { text: repaired };
  }
  expect([choose, manualInstruction]).toContain(instruction);
  if (science) requireParts(system, ["悬疑线索", "角色认知"]);
  const clue = science ? chosen.clue : observed;
  requireParts(user, [clue, "通信工程师"]);
  if (system.includes("options")) {
    expect(instruction).toBe(choose);
    expect(system).toContain("draft");
    const offered = Array.from(user.matchAll(/^(\d+)\. (.+)$/gmu)).filter((line) => line[2]!.includes(clue));
    expect(offered, "选择时应有唯一可见的走向编号").toHaveLength(1);
    const option = Number(offered[0]![1]);
    expect(option, "工程师看到的线索应属于第二条").toBe(2);
    const scenes = science ? chosen.scenes : [observed];
    expect(user).toContain(scenes.join("\n"));
    expect(system).toContain('"order":"original"');
    return json({ reply: "用工程师看得见的东西开场。", options: [], draft: { option, order: "original" } });
  }
  expect(system).toContain("[[章末]]");
  excludes(wire.body, forbiddenInProse);
  const hasIntro = user.includes(intro);
  if (science) requireParts(user, chosen.scenes);
  if (hasIntro && !lookup) return { toolQuery: "蓝色信封" };
  if (lookup) {
    expect(hasIntro).toBe(true);
    expect(content(wire, "tool"), "查据续轮缺少正式引文").toContain(intro);
  }
  const prefix = lookup ? handover : "";
  if (!science) return { text: chapter("纸带", prefix + legacyDraft) };
  if (user.includes(chosen.scenes.join("\n"))) return { text: chapter("走纸轮", prefix + manuscript) };
  if (user.includes([...chosen.scenes].reverse().join("\n"))) return { text: chapter("值班表", prefix + alternate) };
  throw new Error("本章走向的两个场景没有按连续顺序标明");
}
