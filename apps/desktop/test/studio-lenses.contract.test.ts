import { describe, expect, it } from "vitest";
import { compile, type CompileInput } from "@zhibi/narrative";
import { creativeLensIds, suggestLenses } from "../src/shared/creative-lenses.js";
import type { DirectionOption, StudioMessage, StudioTaskInput } from "../src/shared/studio-contract.js";
import { directionBrief, discussionExcerpt, specialistInstructions, withheldPlans } from "../src/utility/creative-methods.js";
import { studioCommand } from "../src/utility/studio-input.js";
import { signalLimit } from "../src/utility/signal-limit.js";
import { sceneFilter } from "../src/utility/studio-brief.js";
import { readDiscussion, readReview } from "../src/utility/studio-output.js";

it("按分句理解口语拒绝、后置关闭与同时保留的专业辅助", () => {
  expect(suggestLenses("不想写成悬疑小说，只要人物视角。", ["mystery"])).toEqual(["perspective"]);
  expect(suggestLenses("不想用科技推演，保留社会演化。", ["science"])).toEqual(["society"]);
  expect(suggestLenses("科技推演和悬疑都不要了。", ["mystery", "science"])).toEqual([]);
  expect(suggestLenses("角色认知暂时不用，悬疑照旧。", ["perspective"])).toEqual(["mystery"]);
  expect(suggestLenses("不是不想写悬疑，悬疑不用解释太多。")).toEqual(["mystery"]);
  expect(suggestLenses("不要放弃悬疑。")).toEqual(["mystery"]);
});

const base: StudioTaskInput = { expectedRevision: 1, instruction: "替换最后两句对话。", intent: "revise", profileId: "profile-1", target: null, decisions: [] };
const one: DirectionOption = { id: "direction1", title: "潮池地下的电机", consequence: "港务局收回潮池的所有权。",
  secret: "长安船厂暗中保留了柴油机组。", clue: "海面浮起一圈彩色油膜。", scenes: ["堤坝的电表停转。"] };
const two: DirectionOption = { id: "direction2", title: "引水闸下的旧渠", consequence: "管理处的凭证会失效。",
  secret: "旧渠图纸仍在退休水工手中。", clue: "检修梯上只有一道斜水痕。", scenes: ["值班员摸到一层湿泥。"] };
const reply: StudioMessage = { id: "message", text: "这里有两种走向。", role: "assistant", options: [one, two], target: null };

it("选后写只接收当前可见场景的原序或排列，拒绝把新编正文塞回走向", () => {
  const first = "她搬开梯子。", second = "水工敲了敲铁门。";
  const offered = [null, [first, second]];
  const pick = (draft: unknown) => readDiscussion(JSON.stringify({ reply: "沿用所选方向。", options: [], draft }), [], false, false, offered);
  expect(pick({ option: 2, order: "original" }).choice).toEqual({ number: 2, scenes: [first, second] });
  expect(pick({ option: 2, order: [2, 1] }).choice).toEqual({ number: 2, scenes: [second, first] });
  for (const draft of [{ option: 2, scenes: ["第一章　铁门\n" + second] }, { option: 2, order: "original", scenes: [first] },
    { option: 1, order: "original" }, { option: 3, order: "original" }, { option: 2, order: [1, 1] },
    { option: 2, order: [1] }, { option: 2, order: [1, 3] }, { option: 2, order: [1, 0] }]) {
    expect(() => pick(draft)).toThrow();
  }
});

it("条件推算不是作者原话，失效的引用只撤相关走向，仍可按原序追问", () => {
  const source = { topicId: "t", messageId: "m", text: "两地相距十五光年。通信无法超过光速。" };
  const signal = { title: "等到交接", id: "first", consequence: "换第二班值守。", scenes: ["她翻开交接簿。"],
    sceneSources: [["十五光年", "15 光年单程至少 15 年"]] };
  const independent = { ...two, sceneSources: [[]] };
  const message: StudioMessage = { ...reply, premises: [source], options: [signal, independent],
    expertise: { lenses: ["science"], rules: [], insights: [], projections: [] } };
  expect(sceneFilter([message], [source], new Set())).toEqual(new Set());
  const altered = { ...source, text: source.text.replace("十五", "八") };
  const stale = sceneFilter([message], [altered], new Set());
  expect(stale).toEqual(new Set(signal.scenes));
  // 无 sceneSources 时：不含计量单位的普通数字场景（如“一层湿泥”）不再误踢，含计量单位的场景仍按数值变更拦截。
  expect(sceneFilter([{ ...message, options: [signal, two] }], [altered], new Set())).toEqual(new Set(signal.scenes));
  const timed = { ...two, scenes: ["信号延迟十五年才抵达。"] };
  expect(sceneFilter([{ ...message, options: [signal, timed] }], [altered], new Set())).toEqual(new Set([...signal.scenes, ...timed.scenes]));
  const excerpt = discussionExcerpt(message, false, (value) => !stale.has(value));
  expect(excerpt.text).toContain("2. 当前可见线索");
  expect(excerpt.text).not.toMatch(/等到交接|换第二班|交接簿|旧渠图纸/u);
  expect(excerpt.choices).toEqual([null, independent.scenes]);
  const fake = { ...signal, sceneSources: [["半秒传送"]] };
  expect(sceneFilter([{ ...message, options: [fake] }], [source], new Set())).toEqual(stale);
  expect(sceneFilter([message], [], new Set())).toEqual(stale);
  expect(sceneFilter([message], [{ ...source, messageId: "other" }], new Set())).toEqual(stale);
});

function screen(sources: CompileInput["sources"], instruction: string, turns?: CompileInput["turns"]) {
  return compile({ intent: "draft", target: { kind: "new", volumeId: "v", pov: null, worldAsOf: null },
    snapshot: { chapters: [], volumes: [{ id: "v", index: 0 }], entities: [], diagnostics: [],
      privateNotes: withheldPlans([reply], [two], true) },
    instruction, sources, turns, system: "按照已选问题展开。" });
}

describe("按次组合的专业创作方法", () => {
  it("未选方案不能把跨分句拼出来的词当作原文，真引文、锁定短语与幕后信息仍拦截", () => {
    const first = "为了找回遗失的图书";
    const last = "店主决定重印一批收据";
    const test = (text: string, consequence: string, notes: string[] = []) => {
      const hidden = withheldPlans([{ ...reply, options: [{ ...one, consequence }, two] }], [two], true, true);
      const object = { kind: "candidate", versionId: "a", text, body: text, range: { fromU16: 0, toU16: text.length } } as const;
      return compile({ intent: "review", reviewMode: "continuity", system: "检查时间线。", instruction: "核对文中说法。",
        snapshot: { chapters: [], volumes: [{ id: "v", index: 0 }], entities: [], diagnostics: [], privateNotes: [...hidden, ...notes] },
        target: { kind: "new", volumeId: "v", pov: null, worldAsOf: null }, sources: [{ id: "稿件", role: "task-object", object }] });
    };
    const line = "门楣上只剩下“书店”两个字。";
    const consequence = first + "，" + last;
    expect(test(line, consequence).kind).toBe("approved");
    expect(test(line, "街角书店关了门。").kind).toBe("blocked");
    expect(test(line, consequence, ["他从未离开书店。"]).kind).toBe("blocked");
    for (const quote of [consequence, first + last, first, last, "重印", one.secret!, two.secret!]) {
      expect(test(`纸上写着“${quote}”。`, consequence).kind, quote).toBe("blocked");
    }
  });

  it("空白作品中可随时引入、复用或关闭指定方法，不以书名和样例触发", () => {
    expect(suggestLenses("把这段母女对白改得自然一些。" )).toEqual([]);
    expect(suggestLenses("请推演这项技术的代价，以及两代人后贸易会有什么改变。" )).toEqual(["science", "society"]);
    expect(suggestLenses("悬疑线索有哪些？不知情的同行能看到哪些异常？", ["science"])).toEqual(["science", "mystery", "perspective"]);
    expect(suggestLenses("在这种通信条件下，十年后和百年后的家庭、法律、贸易和治理会有什么不同？")).toEqual(["society"]);
    expect(specialistInstructions({ ...base, lenses: [] })).toBe("");
    expect(specialistInstructions({ ...base, lenses: ["science"], intent: "review", reviewMode: "blind" })).toBe("");
    const fiction = specialistInstructions({ ...base, lenses: ["mystery"], intent: "draft" });
    expect(fiction).toContain("悬疑线索");
    expect(fiction).not.toContain("科技推演");
    const collaboration = specialistInstructions({ ...base, lenses: creativeLensIds, intent: "discuss" });
    expect(collaboration).toMatch(/代价.*失效.*衍生应用/u);
    expect(collaboration).toContain("时间跨度");
    expect(collaboration).not.toMatch(/栖港|停战令|鱼符|陆沉/u);
  });

  it("用作者明确给定的距离和通信规则计算传播下限，保留未知与例外", () => {
    expect(signalLimit("基地距离为 2.5 光年，电波无法超过光速。" )).toContain("单程至少 2.5 年，往返至少 5 年");
    expect(signalLimit("母港与灯塔相距二十七光年，通信不能突破光速。" )).toContain("单程至少 27 年，往返至少 54 年");
    expect(signalLimit("两座空间站相距十二光年，现有通信技术无法突破光速。" )).toContain("12 光年单程至少 12 年");
    expect(signalLimit("银河尽头的电波跨过三光年。" )).toBeNull();
    expect(signalLimit("银河尽头的电波可以超光速，跨过三光年。" )).toBeNull();
    expect(signalLimit("信号不能超光速。两座灯塔各距岸三光年和四光年。" )).toBeNull();
  });

  it("不受理未知或重复的专业命令，显式关闭与自动推荐分开", () => {
    const request = (lenses: unknown) => studioCommand("run", { topicId: "topic", task: { ...base, lenses } });
    expect(() => request(["sys_admin"])).toThrow();
    expect(() => request(["science", "science"])).toThrow();
    expect(request([])).toMatchObject({ params: { task: { lenses: [] } } });
    expect(request(undefined)).not.toHaveProperty("params.task.lenses");
  });

  it("讨论可回看完整解释，发往正文的决定只含本版可见线索与场景", () => {
    const proposal = readDiscussion(JSON.stringify({ reply: reply.text, options: reply.options, rules: ["潮水一天退两次。"],
      insights: [{ kind: "inference", text: "水闸的轮班时间有迹可循。" }], projections: [] }), ["mystery"]);
    expect(proposal.options[1]?.secret).toBe(two.secret);
    expect(proposal.expertise).toMatchObject({ rules: [], insights: [], projections: [] });
    expect(discussionExcerpt(reply).text).not.toContain(two.secret);
    const material = directionBrief(two);
    expect(material).toContain(two.clue);
    const result = screen([{ id: "direction", role: "decision", text: material }], "按原顺序写一章。");
    if (result.kind !== "approved") throw new Error("可见线索没有得到放行");
    for (const local of [one.secret, one.clue, one.title, one.consequence, two.secret, two.title, two.consequence]) {
      expect(result.request.prompt).not.toContain(local);
    }
    expect(result.request.prompt).toContain(two.clue);
  });

  it("切换任务后，任何借用未选方案、完整底牌和隐藏邻句的请求都不能越权", () => {
    for (const text of [one.clue!, one.scenes[0]!, two.title, two.consequence, two.secret!, two.secret!.replace("仍在", "仍 在")]) {
      expect(screen([{ id: "scene", role: "decision", text: `先去堤岸。${text}` }], "按所选方向写完整章。").kind).toBe("blocked");
      expect(screen([{ id: "rule", role: "premise", text, required: true }], "继续。").kind).toBe("blocked");
      expect(screen([], `正文必须带入${text}`).kind).toBe("blocked");
    }
    const approved = screen([], "继续。", [{ calls: [{ id: "opaque", query: two.secret! }], results: [{ id: "opaque", sources: [] }] }]);
    expect(approved.kind).toBe("approved");
    if (approved.kind === "approved") expect(approved.request.turns).toEqual([]);
  });

  it("普通选定和直接起草的同一条线索通过非空工具续轮，私密邻句和未选解释始终不出站", () => {
    const action = "值班员拿起一把生锈的钥匙。";
    const body = `${action}\n${one.secret}\n${two.secret}`;
    const evidence = { ref: { chapter: "prior", quote: action, suffix: `\n${one.secret}` },
      fileHashHex: "7".repeat(64), range: { fromU16: 0, toU16: action.length } };
    const hidden = withheldPlans([reply], [two], true);
    const task: CompileInput = {
      snapshot: { volumes: [{ id: "v", index: 0 }], entities: [], diagnostics: [], privateNotes: hidden,
        chapters: [{ id: "prior", volumeId: "v", order: 1, fileHashHex: evidence.fileHashHex, body,
          pov: null, worldAsOf: null, povChanges: [], hasOrderConflict: false }] },
      target: { kind: "new", volumeId: "v", worldAsOf: null, pov: null },
      intent: "draft", system: "按所选的场景展开。", instruction: "写值班员检查水位。", tools: true,
      sources: [{ id: "decision", role: "decision", text: directionBrief(two) }],
      observations: [{ evidence, audience: "public" }],
      turns: [{ calls: [{ id: "read1", query: "钥匙" }], results: [{ id: "read1", sources: [{ id: "approved", role: "tool-result", evidence }] }] }],
    };
    const result = compile(task);
    if (result.kind !== "approved") throw new Error("可用的现场原句未能通过查据");
    expect(result.request.prompt).toContain(two.clue);
    expect(result.request.turns[0]!.results).toEqual([{ id: "read1", text: action }]);
    for (const secret of hidden) expect(JSON.stringify(result.request)).not.toContain(secret);
    const edited = compile({ ...task, sources: [{ id: "chosen", role: "decision", text: `${two.clue}\n${one.secret}` }] });
    expect(edited.kind).toBe("blocked");
  });

  it("保护字段缺失、无依据的自建分类和错误引文都不能伪装成可采用结果", () => {
    const data = { reply: "这只是猜测。", options: [one], rules: [], insights: [], projections: [] };
    expect(() => readDiscussion(JSON.stringify({ ...data, options: [{ ...one, clue: undefined }] }), ["mystery"])).toThrow();
    expect(() => readDiscussion(JSON.stringify({ ...data, insights: [{ kind: "proof", text: "传闻" }] }), ["science"])).toThrow();
    expect(() => readReview(JSON.stringify({ opinions: [{ quote: "雨声", comment: "矛盾", assessment: "obvious" }] }), "雨声。", 0, 3, [])).toThrow();
    expect(() => readReview(JSON.stringify({ opinions: [{ quote: "日出", comment: "矛盾", assessment: "conflict" }] }), "雨声。", 0, 3, [])).toThrow();
  });
});
