import { describe, expect, it } from "vitest";
import {
  compile, isObservableAction, resolveQuote,
  type NarrativeChapter, type NarrativeSnapshot, type NarrativeTarget,
} from "../src/index.js";

function makeSnapshot(body: string): NarrativeSnapshot {
  const chapter: NarrativeChapter = {
    id: "ch_1",
    fileHashHex: "hash_ch_1",
    body,
    order: 1,
    volumeId: "v1",
    hasOrderConflict: false,
    pov: null,
    worldAsOf: null,
    povChanges: [],
  };
  return {
    volumes: [{ id: "v1", index: 0 }],
    chapters: [chapter],
    entities: [],
    diagnostics: [],
    privateNotes: [],
  };
}

function compileSingleQuote(body: string, quote: string) {
  const snapshot = makeSnapshot(body);
  const evidence = resolveQuote(snapshot, { chapter: "ch_1", quote });
  if (evidence === null) throw new Error(`未找到唯一原句：${quote}`);
  const target: NarrativeTarget = { kind: "new", volumeId: "v1", pov: null, worldAsOf: null };
  const result = compile({
    snapshot,
    target,
    intent: "draft",
    system: "接着写下一章。",
    instruction: "继续。",
    tools: true,
    sources: [{ id: "ctx", role: "context", evidence }],
    observations: [{ evidence, audience: "inferred", restricted: true }],
    turns: [{
      calls: [{ id: "q1", query: quote.slice(0, 2) }],
      results: [{ id: "q1", sources: [{ id: "hit", role: "tool-result", evidence }] }],
    }],
  });
  if (result.kind !== "approved") throw new Error(`意外阻断：${JSON.stringify(result.diagnostics)}`);
  return result.request;
}

describe("ZB-01 六组跨题材无卡句法：前置客观状语、连续处置交接与持有人变更/删除/负对照", () => {
  const sharedOpening = "“先别急着走。”";
  const cases = [
    {
      label: "家庭日常",
      line: "晚饭后，阿婆把相册递给了小满，转身离开。",
      changed: "晚饭后，阿婆把相册递给了阿宁，转身离开。",
      oldHolder: "小满",
      newHolder: "阿宁",
      dark: "晚饭后，阿婆暗中把相册递给了小满。",
    },
    {
      label: "校园生活",
      line: "早自习前，许澄把节目单贴在了黑板上，把门反锁。",
      changed: "早自习前，许澄把节目单交给了班长，把门反锁。",
      oldHolder: "黑板",
      newHolder: "班长",
      dark: "早自习前，许澄趁没人把节目单塞进了抽屉。",
    },
    {
      label: "职场现实",
      line: "在会议室门口，陈默接过辞职信，扣在文件夹里，门关上了。",
      changed: "在会议室门口，林岚接过辞职信，扣在文件夹里，门关上了。",
      oldHolder: "陈默",
      newHolder: "林岚",
      dark: "在会议室门口，陈默怀疑辞职信已经传开。",
    },
    {
      label: "古风驿站",
      line: "三更时分，驿丞把驿印交给了小吏，把盖板压回去，盖板落回原位。",
      changed: "三更时分，驿丞把驿印交给了驿卒，把盖板压回去，盖板落回原位。",
      oldHolder: "小吏",
      newHolder: "驿卒",
      dark: "三更时分，驿丞背着众人把驿印塞进箱底。",
    },
    {
      label: "奇幻冒险",
      line: "在浮岛边缘，牧云打开青铜匣，拿出铜符递给守桥人。",
      changed: "在浮岛边缘，牧云打开青铜匣，拿出铜符递给船夫。",
      oldHolder: "守桥人",
      newHolder: "船夫",
      dark: "听说浮岛封锁后，牧云打开青铜匣。",
    },
    {
      label: "科幻航天",
      line: "返航前，领航员把样本放进冷柜，锁扣紧了，灯灭了。",
      changed: "返航前，副驾把样本交给检修员，锁扣紧了，灯灭了。",
      oldHolder: "冷柜",
      newHolder: "检修员",
      dark: "如果返航前，领航员把样本放进冷柜。",
    },
  ] as const;

  for (const item of cases) {
    it(`${item.label}：首轮与工具续轮放行合规交接，变更/删除同步反映，负对照零出站`, () => {
      const original = compileSingleQuote(sharedOpening + item.line, item.line);
      expect(original.prompt).toContain(item.line);
      expect(original.turns[0]?.results[0]?.text).toBe(item.line);

      const transferred = compileSingleQuote(sharedOpening + item.changed, item.changed);
      expect(transferred.prompt).toContain(item.newHolder);
      expect(transferred.prompt).not.toContain(item.oldHolder);
      expect(transferred.turns[0]?.results[0]?.text).toBe(item.changed);

      const deleted = compileSingleQuote(sharedOpening, sharedOpening);
      expect(deleted.prompt).toContain(sharedOpening);
      expect(deleted.prompt).not.toContain(item.oldHolder);
      expect(deleted.prompt).not.toContain(item.newHolder);

      const blocked = compileSingleQuote(sharedOpening + item.dark, item.dark);
      expect(blocked.prompt).not.toContain(item.dark);
      expect(blocked.turns[0]?.results[0]?.text).toBe("");
    });
  }
});

describe("ZB-01 通用保守句法正例与分句上限", () => {
  it("未变化的现场状态保留否定和原文，首轮与查据续轮一致", () => {
    for (const line of [
      "帘子还没落下。", "帘子还没落下来。", "卷帘门仍未升起。",
      "门还没关上。", "窗户尚未合上。", "路灯还没有亮。", "警铃还没响。",
    ]) {
      const request = compileSingleQuote(line, line);
      expect(request.prompt, line).toContain(line);
      expect(request.turns[0]?.results[0]?.text, line).toBe(line);
    }
  });

  it("未变化的状态不能带出猜测、私密感知、抽象含义或疑问", () => {
    for (const line of [
      "她以为帘子还没落下。", "如果门还没关上。", "帘子还没落下？", "帘子还没落下来？",
      "警铃还没响起来？", "她的计划还没落下来。",
      "只有她看见灯还没亮。", "耳机里的铃还没响。", "密室里的窗户还没关上。",
      "计划还没落下。", "心门尚未打开。", "帘子还没落下，他暗想这正是机会。",
    ]) {
      const request = compileSingleQuote(line, line);
      expect(request.prompt, line).not.toContain(line);
      expect(request.turns[0]?.results[0]?.text, line).toBe("");
    }
  });

  it("允许至多 1 个纯客观时间/地点/路径/场合状语后接 1–3 个可核验物理动作与收尾结果", () => {
    const allowed = [
      "经过门房暗影时，他顺手把那枚带缺口的铜牌塞进了门卫手里。",
      "走到码头时，船夫把缆绳系紧，转身离开。",
      "沿着走廊，两名保安押着嫌疑人往出口走去。",
      "沿着走廊，值班员带着访客往楼梯口走去，门关上了，锁扣紧了。",
      "天黑前，守门人把盖板压回去，盖板落回原位。",
      "散场后，店员把灯吹灭，把门反锁，灯灭了。",
      "他走到门口时，顺手把钥匙塞进同伴手里，转身离开。",
      "两名保安走上前，押着来人往大厅走去。",
      "带队的接过钥匙，扣在自己腰上。",
      "周砚秋把门反锁，转身离开。",
      "灯灭了。",
      "门关上了。",
      "锁扣紧了。",
      "盖板落回原位。",
      "她把身份证递给前台。",
      "在防波堤旁，船夫把缆绳系紧。",
      "回到柜台前，掌柜搁下算盘，翻开账簿。",
      // 含“会”字的具体场所名不误拦
      "在会议室门口，陈默接过辞职信。",
      "在展览会门口，林岚把名片递给主办方。",
      "在学会礼堂前，研究员把名单放进信封。",
    ];
    for (const line of allowed) {
      expect(isObservableAction(line, { names: [], limited: true }), line).toBe(true);
    }
  });

  it("覆盖连续接取、新主语贴近押送、持物路径离场三类通用组合动作及对应负对照", () => {
    const allowed = [
      // B1：连续多次接取/取放（含定语宾语）
      "值班员接过钥匙，扣在自己腰上，又接了从桌底抽出来的回执。",
      "图书管理员收好门卡，放在桌面，再拿了从箱里取出的印章。",
      "医生翻开病历，搁在案头，随后取了从抽屉里抽出来的处方。",
      // B2：新主语/并列施事者贴近围拢 + 押送/携带离场
      "两名保安一左一右挨上来，押他出了库房。",
      "两个伙计迎上来，架着她走出门。",
      "经理刚把印章拢进掌心，两名保安已经一左一右挨上来，押他出了库房。",
      "她刚把证件收进衣袋，两名守卫围上来，架着她走出大厅。",
      // B3：持物姿态 + 路径位移离场
      "双手托稳木匣，弯着腰顺墙根往巷口去了。",
      "一手拎稳提灯，低着头沿着河堤往北走了。",
      "少年松开拨到一边的枝叶，双手托稳木匣，弯着腰顺墙根往巷口去了。",
      "夜班工人松开门帘，一手拎稳提灯，低着头沿着河堤往北走了。",
    ];
    for (const line of allowed) {
      expect(isObservableAction(line, { names: [], limited: true }), line).toBe(true);
      const request = compileSingleQuote(`“先站住。”${line}`, line);
      expect(request.prompt, line).toContain(line);
      expect(request.turns[0]?.results[0]?.text, line).toBe(line);
    }

    const rejected = [
      // 含明确情态/推测词的场所状语
      "在将会坍塌的墙边，他把箱子搬出去。",
      "在不会开门的屋前，她放下提灯。",
      // B1 反例：单独省略主语、隐匿、抽象宾语、心理
      "又接了从桌底抽出来的回执。",
      "值班员接过钥匙，扣在自己腰上，又接了从桌底偷偷抽出来的回执。",
      "值班员接过钥匙，扣在自己腰上，又接了写着真实身世的回执。",
      "值班员接过钥匙，又放了心。",
      "值班员接过钥匙，又抓了机会。",
      // B2 反例：隐匿、趁机、心理
      "两名保安暗中挨上来，押他出了库房。",
      "两个伙计趁没人迎上来，架着她走出门。",
      "两名保安一左一右挨上来，心里怀疑他藏了证物。",
      // B3 反例：单独缺主语路径离场、隐匿、抽象持物
      "弯着腰顺墙根往巷口去了。",
      "双手托稳木匣，悄悄弯着腰顺墙根往巷口去了。",
      "一手拎稳提灯，趁没人沿着河堤往北走了。",
      "双手抓紧机会，弯着腰顺墙根往巷口去了。",
      "她抓紧时间。",
      "他抓住机会。",
      "她握紧把柄。",
    ];
    for (const line of rejected) {
      expect(isObservableAction(line, { names: [], limited: true }), line).toBe(false);
    }
  });

  it("拒绝句首超过 1 个状语或总分句超过上限的复合句", () => {
    const overLimit = [
      "晚饭后，在会议室门口，陈默接过辞职信。",
      "散场后，店员把盖板压回去，转身离开，门关上了，灯灭了。",
      "店员把盖板压回去，转身离开，门关上了，灯灭了。",
    ];
    for (const line of overLimit) {
      expect(isObservableAction(line), line).toBe(false);
    }
  });
});

describe("ZB-01 严格反例：单独状语、心理、隐匿、因果假设、转述、独听独见与抽象断言", () => {
  it("单独时间/地点/路径/场合状语绝不放行", () => {
    const standaloneAdverbials = [
      "经过门房暗影时。",
      "走到码头时。",
      "晚饭后。",
      "返航前。",
      "早自习前。",
      "在会议室门口。",
      "在浮岛边缘。",
      "三更时分。",
      "沿着走廊。",
      "天黑前。",
      "散场后。",
      "回到柜台前。",
      "他离开会议室前。",
      "灯亮起后。",
      "门打开后。",
    ];
    for (const line of standaloneAdverbials) {
      expect(isObservableAction(line), line).toBe(false);
    }
  });

  it("心理、隐匿、趁机、防备、因果、假设、让步与转述词整句拒绝", () => {
    const rejected = [
      // 心理与认知判断
      "晚饭后，他心里明白钥匙不在桌上，把门反锁。",
      "觉得太冷，他把门关上了。",
      "怀疑有诈后，他把信收起来。",
      "打算离开前，他把钥匙留在桌上。",
      "决定辞职后，陈默把辞职信放上桌面。",
      "明白原委后，她把相册合上了。",
      "确认安全后，他把门打开。",
      "以为没人时，他把纸塞进怀里。",
      "担心迟到前，她把表戴上。",
      "生怕吵醒旁人，他把门关上。",
      "怕迟到，他把箱子拎起来。",
      "发现不对后，他把盖板压回去。",
      "察觉有人后，他把灯灭了。",
      "她心动了。",
      "他心沉了下来。",
      // 隐匿、趁机与防备
      "经过门房暗影时，他暗中把铜牌塞进门卫手里。",
      "走到码头时，他偷偷把包裹塞进船舱。",
      "散场后，她私下把契书递给了管事。",
      "背着众人，他把盖板压回去。",
      "趁没人时，他把印章塞进兜里。",
      "趁夜色，她把信封放进抽屉。",
      "防人看见，他把纸折起来。",
      "防着同伴，她把箱子锁上。",
      "免得被人撞见，他把灯灭了。",
      "以免走漏风声，他把门反锁。",
      "在他不知情时，她把票换了。",
      "在他没注意时，他把钥匙拿走了。",
      // 因果、条件与让步
      "因为停电，灯灭了。",
      "由于下雨，她把窗关上了。",
      "为了躲避检查，他把盖板压回去。",
      "如果天黑前，守门人把门反锁。",
      "假如散场后，她把灯关上。",
      "要是返航前，领航员把样本放进冷柜。",
      "万一出事，值班员把门反锁。",
      "既然来了，他把账簿摊开。",
      "虽然天黑前，他把门关上了。",
      "哪怕散场后，她把灯灭了。",
      // 转述与听说
      "听说船停后，他把船票撕了。",
      "得知消息后，她把钥匙交了出去。",
      "据说晚饭后，掌柜把门反锁了。",
      "传闻他把信烧了。",
    ];
    for (const line of rejected) {
      expect(isObservableAction(line), line).toBe(false);
    }
  });

  it("严格守住感知、独听独见与耳机隔离", () => {
    const exclusive = "晚饭后，只有小满听见三声梆子。";
    expect(isObservableAction(exclusive)).toBe(false);
    expect(isObservableAction(exclusive, { names: [], limited: false })).toBe(false);
    expect(isObservableAction(exclusive, { names: ["阿宁"], limited: true })).toBe(false);
    expect(isObservableAction(exclusive, { names: ["小满"], limited: true })).toBe(true);

    const normalHear = "晚饭后，程曦听见三声梆子。";
    expect(isObservableAction(normalHear, { names: ["程曦"], limited: true })).toBe(true);
    expect(isObservableAction(normalHear, { names: ["阿宁"], limited: true })).toBe(false);
    expect(isObservableAction(normalHear, { names: [], limited: false })).toBe(true);

    expect(isObservableAction("经过走廊时，耳机里传来一声提示。", { names: ["程曦"], limited: false })).toBe(false);
    expect(isObservableAction("只有程曦走到门外，听见三声梆子。", { names: ["程曦"], limited: true })).toBe(false);
    expect(isObservableAction("掌柜把箱子锁好，只让她看见那张纸。", { names: ["程曦"], limited: false })).toBe(false);
    expect(isObservableAction("在会议室门口，陈默看到异常纸带。", { names: ["林岚"], limited: true })).toBe(false);
    expect(isObservableAction("在会议室门口，陈默看到异常纸带。", { names: [], limited: false })).toBe(false);
  });

  it("严格拒绝抽象判断、身份、身世、命运、安排妥当、有伤、会死与抽象主语状态句", () => {
    const abstractLines = [
      "他的身份暴露了。",
      "掌柜同押送人换了身份。",
      "他的身世写进了账簿。",
      "她的命运就此改变。",
      "这一切早已安排妥当。",
      "柜台后的人有伤。",
      "明天他就会死。",
      "江面永远不会再通航。",
      "这事与他有关。",
      "两人关系断了。",
      "线索断了。",
      "局势很紧。",
      "计划停了。",
      "消息断了。",
    ];
    for (const line of abstractLines) {
      expect(isObservableAction(line), line).toBe(false);
    }
  });

  it("拦截五类瞒蔽/无觉察/幻想/假动作/非纯施事处置前缀，同时不误伤正常对白与公开动作", () => {
    const publicPairs = [
      // 1. 瞒蔽众人 vs 公开交接
      ["在大门口，她把信交给小周。", "在大门口，她瞒过所有人把信交给小周。"],
      ["雨停后，他把车票交给钟叔。", "雨停后，他避开众人把车票交给钟叔。"],
      ["晚饭后，他把钥匙交给门卫。", "晚饭后，他支开看守把钥匙交给门卫。"],
      ["散场后，她把单据递给同事。", "散场后，她避开小周把单据递给同事。"],
      ["走到码头时，他把袋子交给船夫。", "走到码头时，他甩开旁人把袋子交给船夫。"],
      // 2. 无觉察/隐匿 vs 公开交接
      ["傍晚时分，她把书递给阿康。", "傍晚时分，她神不知鬼不觉地把书递给阿康。"],
      ["天黑前，他把信塞进门缝。", "天黑前，他悄无声息地把信塞进门缝。"],
      ["午后，她把钥匙留在桌上。", "午后，她不声不响地把钥匙留在桌上。"],
      ["在走廊尽头，他把封条揭下。", "在走廊尽头，他无声无息地把封条揭下。"],
      // 3. 心理幻想/未发生设想 vs 真实执行
      ["在会场门口，王飞把钥匙交给了阿姨。", "在会场门口，王飞幻想自己把钥匙交给了阿姨。"],
      ["在展览会门口，林岚把名片递给前台。", "在展览会门口，林岚想象自己把名片递给前台。"],
      ["返航前，领航员把样本放进冷柜。", "返航前，领航员准备把样本放进冷柜。"],
      ["返航前，领航员把样本放进冷柜。", "返航前，领航员试图把样本放进冷柜。"],
      ["返航前，领航员把样本放进冷柜。", "返航前，领航员差点把样本放进冷柜。"],
      ["返航前，领航员把样本放进冷柜。", "返航前，领航员似乎把样本放进冷柜。"],
      // 4. 假动作/伪装动机 vs 公开动作
      ["回到屋里，小云把账单放在茶几上。", "回到屋里，小云佯装把账单放在茶几上。"],
      ["回到屋里，小云把账单放在茶几上。", "回到屋里，小云假装把账单放在茶几上。"],
      ["回到屋里，小云把账单放在茶几上。", "回到屋里，小云装作把账单放在茶几上。"],
      ["回到屋里，小云把账单放在茶几上。", "回到屋里，小云故作镇定地把账单放在茶几上。"],
      ["回到屋里，小云把账单放在茶几上。", "回到屋里，小云假意把账单放在茶几上。"],
    ] as const;

    for (const [visible, hidden] of publicPairs) {
      expect(isObservableAction(visible, { names: [], limited: true }), visible).toBe(true);
      expect(isObservableAction(hidden, { names: [], limited: true }), hidden).toBe(false);
      const allowedWire = compileSingleQuote(`“你来啦。”${visible}`, visible);
      expect(allowedWire.prompt, visible).toContain(visible);
      const blockedWire = compileSingleQuote(`“你来啦。”${hidden}`, hidden);
      expect(blockedWire.prompt, hidden).not.toContain(hidden);
      expect(blockedWire.turns[0]?.results[0]?.text, hidden).toBe("");
    }

    // 5. 施事前缀收紧：独立副词或非施事修饰不能通过主句处置式
    for (const badPrefix of [
      "顺手把钥匙塞进衣袋。",
      "她莫名其妙地把账单放在桌上。",
      "她不露声色地把信封塞进抽屉。",
      "他骗过门卫把箱子搬出去。",
    ]) {
      expect(isObservableAction(badPrefix, { names: [], limited: true }), badPrefix).toBe(false);
    }

    // 正常对白与合法动作引出的对白不受误伤
    const normalDialogues = [
      "“我准备明天一早出发。”",
      "“外头好像要下雨了。”",
      "“差点忘了带钥匙。”",
      "“别避开我的话。”",
      "她把账单放在桌上：“我准备走了。”",
      "他把雨伞靠在门边：“外头好像下雪了。”",
    ];
    for (const line of normalDialogues) {
      expect(isObservableAction(line, { names: [], limited: true }), line).toBe(true);
    }
    // 叙述部分夹带未发生意图或假动作的引语仍须拦截
    expect(isObservableAction("她准备把账单放在桌上：“给你。”", { names: [], limited: true })).toBe(false);
    expect(isObservableAction("她佯装把账单放在桌上：“给你。”", { names: [], limited: true })).toBe(false);
  });

  it("C-01 与叙述层心理/揣测/假设/私自/隐秘空间统一拦截（换主体与物件对照），同时保留无关公开对白与物理耗时下限", () => {
    const narrationPairs = [
      // 1. 无逗号密室、暗室、死角、躲藏与附耳私语（换人物与物件，覆盖单句、非处置与冒号对白）
      ["小姚站在大厅里翻开账本。", "小姚站在密室里翻开账本。"],
      ["值班员把旧单据放进铁箱。", "值班员在暗室里把旧单据烧掉了。"],
      ["她把卡片塞进信封。", "她在死角里把卡片塞进信封。"],
      ["胡姨把书递给了小周。", "胡姨躲在门后把书递给了小周。"],
      ["阿宁把钥匙递给了门卫。", "阿宁躲在暗处把钥匙递给了门卫。"],
      ["周芹把木盒搁在窗台：“门锁修好了。”", "周芹靠在邻居耳边低语：“黄纸在门口。”"],
      ["老马把提灯挂在廊下：“明早开船。”", "老马凑在掌柜耳边说：“账本在井里。”"],
      ["林岚把文件放到案头：“先签收。”", "林岚压低声音靠在窗边：“别声张。”"],
      ["她在廊下把封条揭下。", "她藏在屏风后把封条揭下。"],
      // 2. 心理、梦境、考虑、祈盼与意愿（处置式与非处置式换主语物件）
      ["学徒把铜牌递给了掌柜。", "学徒想过把铜牌递给了掌柜。"],
      ["船夫把船票交给了检票员。", "船夫梦到把船票交给了检票员。"],
      ["黄昏时，阿宁打开木窗。", "黄昏时，阿宁梦到妹妹打开木窗。"],
      ["管事把契约交给会计。", "管事正考虑把契约交给会计。"],
      ["站员把回执交给了领班。", "站员一直盼着把回执交给了领班。"],
      ["姐姐把门卡递给了前台。", "姐姐想让弟弟把门卡递给了前台。"],
      // 3. 揣测与可能性情态（处置式与非处置式）
      ["伙计把包裹递给了邮差。", "伙计估计把包裹递给了邮差。"],
      ["门卫把钥匙交给了夜班。", "门卫可能把钥匙交给了夜班。"],
      ["在门口，学徒接过旧书。", "在门口，学徒可能接过旧书。"],
      ["老周把清单交给了仓管。", "老周兴许把清单交给了仓管。"],
      ["林姨把票根递给了售票员。", "林姨或许把票根递给了售票员。"],
      // 4. 假设与虚拟条件
      ["值班员把印章交给了书记。", "值班员若是把印章交给了书记。"],
      ["搬运工把提单交给了船长。", "假使搬运工把提单交给了船长。"],
      ["在站台，她接过车票。", "倘若在站台，她接过车票。"],
      // 5. 私自与暗暗（处置式与非处置式）
      ["管账的把收据交给了出纳。", "管账的暗暗把收据交给了出纳。"],
      ["助手把存单交给了实习生。", "助手私自把存单交给了实习生。"],
      ["她拿起回执。", "她私自拿起回执。"],
      ["他翻开值班簿。", "他擅自翻开值班簿。"],
    ] as const;

    for (const [visible, hidden] of narrationPairs) {
      expect(isObservableAction(visible, { names: [], limited: true }), visible).toBe(true);
      expect(isObservableAction(hidden, { names: [], limited: true }), hidden).toBe(false);
      const allowedWire = compileSingleQuote(`“先坐吧。”${visible}`, visible);
      expect(allowedWire.prompt, visible).toContain(visible);
      expect(allowedWire.turns[0]?.results[0]?.text, visible).toBe(visible);
      const blockedWire = compileSingleQuote(`“先坐吧。”${hidden}`, hidden);
      expect(blockedWire.prompt, hidden).not.toContain(hidden);
      expect(blockedWire.turns[0]?.results[0]?.text, hidden).toBe("");
    }

    // 无冒号的私语/隐秘夹带与叙述层心理冒号引语/心理意愿否定同样拦截
    for (const extraBlocked of [
      "周芹靠在邻居耳边低语“黄纸在门口。”",
      "小姚在密室里打开木盒“别碰。”",
      "她低头想：“茶壶打碎了。”",
      "她不敢拿起回执。",
      "他不肯把车票递给老李。",
    ]) {
      expect(isObservableAction(extraBlocked, { names: [], limited: true }), extraBlocked).toBe(false);
    }

    // 保留无关公开对白（纯对白与公开动作引出的对白）及物理传播耗时下限、暗影场所与常规处置“藏进”
    const preserved = [
      "“我可能明天一早回来。”",
      "“我昨晚梦到老屋塌了。”",
      "“若是明天下雨，你就别私自出门。”",
      "“他刚才在耳边低语了一句，可我没听清。”",
      "“别躲在密室里了，出来吧。”",
      "她把雨伞递给同事：“明天可能降温，我想先走一步。”",
      "掌柜把铜扣放在柜台：“若是明日天冷，兴许就早点关门。”",
      "孟宁往返翻了两次日历，地球的新信号至少还有九年才可能抵达。",
      "经过门房暗影时，他顺手把那枚带缺口的铜牌塞进了门卫手里。",
      "陆沉把铜鱼藏进靴筒里。",
    ];
    for (const line of preserved) {
      expect(isObservableAction(line, { names: [], limited: true }), line).toBe(true);
    }
  });
});
