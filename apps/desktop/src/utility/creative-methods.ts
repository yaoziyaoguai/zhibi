import { isObservableAction } from "@zhibi/narrative";
import type { CreativeLens, DiscussionExpertise } from "../shared/creative-lenses.js";
import type { DirectionOption, RaceVariant, StudioIntent, StudioMessage, StudioTaskInput } from "../shared/studio-contract.js";
import { items, nonempty, record, StudioError } from "./studio-input.js";

const camera: Record<RaceVariant, string> = {
  action: "镜头偏向：外部动作博弈、干脆短句与强节奏冲突推进。",
  subtext: "镜头偏向：人物潜台词试探、器物五感特写与克制留白的心理张力。",
};

export function sceneDirection(variant?: RaceVariant): string {
  return "让具体器物和环境细节影响人物选择，随行动发生变化，避免真空对话。" +
    "用动作、停顿和对白里的潜台词传达态度，动作已说清时，省去心理解释。" +
    "让场内主动权推进或翻转，高潮落在人物的取舍与不可逆代价上，避免空喊口号。" +
    "对手按已知信息、伤势与剩余资源作出最合理的反应，不得为让主角顺利而强行降智。" +
    "优先回应前文已埋下的公开期待或约定，再从本场的新后果自然牵出下一章的悬念。" +
    (variant === undefined ? "" : camera[variant]);
}

const methods: Record<CreativeLens, Record<StudioIntent, string>> = {
  science: {
    discuss: "科技推演。提取作者声明的规则、适用条件与例外，说明能力上界、能量或资源代价、失效方式和可能的衍生应用。区分已知常识、合理外推、虚构假设、待验证说法。只有存在相应约束时才检查传播速度、光速与因果先后。列明单位、坐标系和推导前提，分清发出、收到、宣布三个事件。未提供可靠资料时不要捏造论文、出处、精度或数据。",
    draft: "科技推演。沿用本次明确给定的技术限制与时间差，以动作、代价和后果呈现约束。不得用未经铺垫的新能力绕过已声明的限制。不要把人物的说法直接当作已经证实的事件。",
    revise: "科技推演。保持原有技术上界、传播条件和资源代价，在指定选区内修正实际因果瑕疵。",
    review: "科技推演。核对科技能力、信息传播、时钟基准、资源消耗和因果先后。区别依据、可观测事件与人物口述。无证据的科学断言列为待验证，禁止编造资料。",
  },
  society: {
    discuss: "社会演化。从作者给定的起点推演各阶段的制度、职业与权力变化。按需展开家庭、贸易、法律、阶层、分配、战争和文明结构。沿用指定的时间跨度，未指定时比较短期适应、代际演化与更长期的反作用。交代受益者、承担代价的人、替代路径和普通人的具体选择。",
    draft: "社会演化。通过角色的工作、利益和家庭选择呈现制度变化，保持时间跨度与社会适应速度一致。",
    revise: "社会演化。保持故事中制度和利益关系的演变次序，改动只落在当前选区。",
    review: "社会演化。核对技术可用、传播普及、制度回应是否有可成立的先后次序和资源条件。",
  },
  mystery: {
    discuss: "悬疑线索。区分已知现象、角色证词和候选解释。按作者要求的数量给出真正不同的动机、冲突、可验证线索和人物后果。悬念应能凭前文线索回看成立。",
    draft: "悬疑线索。只写当前人物能观察到的动作、证词和可核查的异常。保留多种解释的可能性，不揭开隐藏的因果。",
    revise: "悬疑线索。保留有意设置的可疑之处，只改指定选区，别补出尚未揭晓的答案。",
    review: "悬疑线索。将有意谜团、可能的谎言、需要补证的空白和确凿的规则冲突分开。人物转述不自动构成世界规则冲突。",
  },
  perspective: {
    discuss: "角色认知。分开人物亲历、听说、推断与读者已被告知的信息。指出不同人物此时能采取的行动及动机。",
    draft: "角色认知。贴近指定人物的有限见闻，保留误判与疑问，没有证据不能让人物突然获得确定答案。",
    revise: "角色认知。只用该视点能观察或合理推断的细节，严守原选区。",
    review: "角色认知。审查角色在获得消息、可信依据或亲历之前是否已经作出了只有知情者才可能作出的判断。",
  },
};

/** 这里只组合固定方法。作者输入和模型输出一律另走叙事编译器。 */
export function specialistInstructions(task: StudioTaskInput): string {
  const lenses = task.lenses;
  if (lenses === undefined || lenses.length === 0 || (task.intent === "review" && task.reviewMode !== "continuity")) return "";
  const parts = lenses.map((id) => methods[id][task.intent]);
  if (task.intent === "discuss" && !task.audition) {
    if (lenses.includes("science")) {
      parts.push('在原 JSON 对象上增加 rules（仅来自作者设定的可公开规则字符串数组，不含答案）和 insights（元素为 {"kind":"known|inference|assumption|uncertain","text":"一条判断，含依据和限度"}，kind 四选一）。没有可靠依据的判断须标 uncertain。不要将推演自动当作书中既成事实。');
    }
    if (lenses.includes("society")) {
      parts.push('在原 JSON 对象上增加 projections（元素为 {"horizon":"时间跨度","change":"具体变化","pressure":"受影响的人和新的矛盾"}），展开多个时间跨度。');
    }
    if (lenses.includes("mystery") && !task.matrix) {
      parts.push("每个选项另给 secret（只供作者知道的幕后解释）和 clue（当前视点可见、可写进本章的一条线索）。title 和 consequence 供作者选方向，scenes 只能写此刻可见的事件，不得写入答案或备选走向。隐藏的解释只写在 secret 字段。reply、rules 和公开线索不要包含答案。");
    }
  } else if (task.intent === "review" && lenses.includes("science")) {
    parts.push("每条意见增加 assessment 字段，按证据从 conflict（真实冲突）、mystery（保留的悬念）、deception（证词不可靠）、uncertain（证据不足）中选一。引用稿件内可定位的原句，涉及既有剧情须给出本轮正式依据。核查本章自身时，指出具体因果条件和最小修复办法，不要凭空定案。");
  }
  if (task.intent === "discuss" && task.allowDraft) {
    parts.push("上述专业分析和扩展字段只用于讨论。若作者明确选后写，只返回简短的选择结果，禁止写正文或重列方案。");
  }
  return "\n" + parts.join("\n");
}

export function parseExpertise(raw: Record<string, unknown>, lenses: readonly CreativeLens[]): DiscussionExpertise | undefined {
  if (lenses.length === 0) return undefined;
  const science = lenses.includes("science");
  const rules = !science ? [] : items(raw.rules, "可用规则", 16, (value) => nonempty(value, "规则", 500));
  const insights = !science ? [] : items<DiscussionExpertise["insights"][number]>(raw.insights, "推演判断", 24, (value) => {
    const { kind, text } = record(value, "推演判断");
    if (kind !== "known" && kind !== "inference" && kind !== "assumption" && kind !== "uncertain") {
      throw new StudioError("INVALID_MODEL_OUTPUT", "科学判断缺少来源类别，请核对模型回复。");
    }
    return { kind, text: nonempty(text, "推演判断", 2_000) };
  });
  const projections = !lenses.includes("society") ? [] : items(raw.projections, "社会演化", 12, (value) => {
    const { horizon, change, pressure } = record(value, "社会演化");
    return { horizon: nonempty(horizon, "时间跨度", 96), change: nonempty(change, "变化", 2_000), pressure: nonempty(pressure, "影响", 2_000) };
  });
  return { lenses, rules, insights, projections };
}

export function limitedInstruction(text: string): boolean {
  return /(?:有限视[角点]|[一三]人称有限|第一人称|不(?:知道|知情|知真相|知内情|明真相)|保密|只写.{0,12}(?:所见|看到|听到)|(?:别|不(?:要|能|许|可)?|勿|禁止|避免|不得|暂缓)(?:提前|直接|现在|在本章)?(?:剧透|揭|说破|点破|泄|透露|公开))/u.test(text);
}

// 标注为可写的线索和旧的无标注场景不是同一种来源。旧场景只能取可独立辨认的现场动作。
const backstage = /(?:真相[是为：:]|幕后|底牌|谜底|秘密|暗中|私下|偷偷|内心|心里|暗想|伪造|造假|作假|嫁祸|实际[上是]|其实|原来是|凶手|主使|不要告诉|只有.+知道)/u;
export function visibleCondition(text: string): boolean {
  return !backstage.test(text);
}

// 封闭词表内的纯输出形式/写作方式元指令。凡命中 backstage 或夹带故事实体/剧情事实，一律不放行。
const outputNoProse = /^(?:请)?(?:本轮|本次|这一轮|现在|此刻|目前)?(?:先|暂|暂时)?(?:请)?(?:不(?:要|必|用)?|别|勿|免得|暂缓|暂停|无需)(?:先|直接|急着|马上|立刻)?(?:(?:写|生成|输出|产出|展开|出)(?:整章|全章|本章|正式|完整)?(?:正文|成稿|草稿|章稿|全文|章节|整章|全章|稿件|稿子|片段)|(?:成稿|落稿|动笔|起草|写稿|出稿|扩写正文|续写正文))$/u;
const outputDiscussOnly = /^(?:请)?(?:本轮|本次|这一轮|现在|此刻|目前)?(?:先|暂|暂时)?(?:(?:只|仅|先只|只先|先)(?:做|给|谈|聊|说|列|理|梳理|看看)?(?:一下)?(?:简短|简单|简要|粗略|大概|初步)?(?:的)?(?:讨论|分析|梳理|聊聊|谈谈)|(?:先|只|仅|先只|只先)?(?:做|给|给出|提供|谈|聊|说|列|列出|理|梳理|看|看看|讨论|分析)(?:一下)?(?:简短|简单|简要|粗略|大概|初步)?(?:的)?(?:思路|提纲|要点|框架|大纲|构思|想法|讨论|分析|建议|意见)|(?:简短|简单|简要)(?:讨论|分析|聊聊|谈谈|说说)(?:一下)?)$/u;
const outputStyleCraft = /^(?:请)?(?:(?:不(?:要|必|用)?|别|勿|避免|少|无需)(?:太|过于)?(?:说教|讲解|总结|说教味|像解说员|像讲解员|当讲解员|当解说员|堆砌形容词|抒情|铺陈|过度解释)|(?:慢节奏|快节奏|放慢节奏|加快节奏|节奏(?:放慢|慢一点|慢些|紧凑|紧凑一点|快一点|稳一点)|控制节奏|克制(?:一点|一些|些)?|写法克制|语气克制|笔调克制|留白多一点|多留白))$/u;
const outputLengthControl = /^(?:请)?(?:控制(?:一下)?(?:字数|篇幅|长度)|(?:简短|简洁|简明|精简|精炼|言简意赅|写短|短|紧凑)(?:一点|一些|些)?|(?:不(?:要)?|别)(?:写得)?太长)$/u;
const outputCountedFormat = /^(?:请)?(?:先|再|各|只|仅|多|分别|帮我|试着|改|换){0,3}(?:给我?|聊聊?|列出?|写出?|提供|提出|比较|想|生成|推荐|讨论|设计|给出|保留|只要|只需要|试)\s*[零一二三四五六七八九十百千万两\d]+(?:[—\-~至到][零一二三四五六七八九十百千万两\d]+)?(?:个|条|段|点|种|版|份|次)?(?:(?:实质|明显|完全|截然)?不同的?|可选的?|可见的?|备选的?|简短的?|简要的?|具体的?|核心的?)?(?:方向|走向|版本|写法|选项|方案|建议|意见|行动|思路|要点|提纲|开头|结尾|场景|例子|段落)(?:参考|即可|就行|就好)?$/u;
const outputWordCountLimit = /^(?:请)?(?:(?:(?:字数|篇幅)?(?:控制在|约|大约|大概|不超过|不要超过|别超过|少于|限于|写到|写))[零一二三四五六七八九十百千万两\d]+(?:[—\-~至到][零一二三四五六七八九十百千万两\d]+)?(?:字|个字)(?:左右|以内|以下|上下|即可|就行)?|[零一二三四五六七八九十百千万两\d]+(?:[—\-~至到][零一二三四五六七八九十百千万两\d]+)?(?:字|个字)(?:左右|以内|以下|上下|即可|就行))$/u;
const spoilerGuardDirective = /^(?:请)?(?:先|暂|暂时)?(?:不(?:要|能|许|可)?|别|勿|避免|不得|暂缓)(?:提前|直接|现在|在本章)?(?:剧透|揭底|说破|点破|泄底)$/u;
const withheldLead = /^(?:请)?(?:先|暂|暂时)?(?:不(?:要|能|可|得)|别|勿)(?:再)?(?:直接|提前)?(?:写|提(?!前)|说|透露|公开|剧透|揭露|告诉)/u;
const openTaskDesign = /^(?:请)?(?:帮我|给我|先|再|试着)?(?:(?:围绕|针对|就|关于|为).{1,24})?(?:设计|构思|策划|规划|安排|讨论|聊聊?|想想|推演|推荐|搭(?:建)?|给|给出|列出?|提供|提出).{0,24}(?:走向|方案|剧情|方向|思路|悬念|谜题|选项|抓手|开局|反转|钩子)$/u;
const openTaskClueRequirement = /^(?:请)?(?:要求|需要|希望|确保|保证|必须|务必|要有|带上|带有|包含|留出|留下|埋下).{0,16}(?:公平线索|可核查线索|公开线索|线索|悬念|反转|误导|推理空间|不同动机|不同后果)$/u;

function isSingleFormatMetaDirective(plain: string): boolean {
  return outputNoProse.test(plain) || outputDiscussOnly.test(plain) || outputStyleCraft.test(plain) ||
    outputLengthControl.test(plain) || outputCountedFormat.test(plain) || outputWordCountLimit.test(plain);
}

/** 识别纯输出形式或纯写法元指令；含幕后词、故事实体或剧情事实的分句一律返回 false。 */
export function isFormatMetaDirective(text: string): boolean {
  if (!visibleCondition(text)) return false;
  const plain = text.trim().replace(/[。！？!?；;，,\s]+$/u, "");
  if (plain === "") return false;
  if (isSingleFormatMetaDirective(plain)) return true;
  const parts = plain.split(/、/u).map((part) => part.trim());
  return parts.length > 1 && parts.every((part) => part !== "" && isSingleFormatMetaDirective(part));
}

/** 识别不含秘密词与禁写载荷的开放讨论请求框架，避免将“密室盗画案”“公平线索”等题材框架误推入 withheld 自锁。 */
export function isOpenTaskFrameDirective(text: string): boolean {
  if (!visibleCondition(text)) return false;
  const plain = text.trim().replace(/[。！？!?；;，,\s]+$/u, "");
  if (plain === "" || withheldLead.test(plain)) return false;
  return openTaskDesign.test(plain) || openTaskClueRequirement.test(plain);
}

const secretIdentity = /(?:真实身份|隐瞒身份|真实身世|隐瞒身世|其实是|暗中是|暗中乃|不能说|秘密|内鬼|内奸|卧底|叛徒|真凶|凶手|主谋|幕后|黑手|嫌疑人|间谍|细作|密探|线人|同伙|伪造|收买|顶包|冒充|假扮|替身|生父|生母|亲父|亲母|亲生|孪生|私生|遗孤)/u;

// 受限时，未分级的旧作者消息只继承有公开依据的事件、规则和写法。其余仍可在原主题查看。
function publicPremise(line: string): boolean {
  if (!visibleCondition(line)) return false;
  const plain = line.trim().replace(/[。！？；!?]$/u, "");
  if (/^第[一三]人称(?:有限)?(?:视角|视点|叙述)?$/u.test(plain)) return true;
  if (/^(?:别|不要|不必|无需)(?:替.{1,5})?(?:解释|说明|讲解|总结|说教)$/u.test(plain)) return true;
  if (/^[^，,]{0,18}(?:规|规定|公约|规矩|制度|规则)(?:是|为|要求|规定|[：:])[^是乃]+$/u.test(plain)) return true;
  return plain.split(/[，,]/u).every((part) => {
    const trimmed = part.trim();
    if (!trimmed || secretIdentity.test(trimmed) || withheldLead.test(trimmed)) return false;
    return projectedAction(trimmed) ||
      (!trimmed.includes("的") && /^[\p{L}\p{N}· ]{1,16}是[\p{L}\p{N}· ]{1,12}$/u.test(trimmed)) ||
      /^.{1,16}(?:刚到|抵达|到达|返回|发出|发布|宣布|公开|公布|通报).{0,32}$/u.test(trimmed) ||
      /(?:相距|距离|无法突破|每[天日月年周季]|每隔|每逢|至少需要|最多只能|不得超过)/u.test(trimmed) ||
      /^(?:按|用|以|从).{0,20}(?:第一人称|第三人称|视角|视点).{0,6}$/u.test(trimmed);
  });
}

export function projectPremise(text: string, hidden: readonly string[]) {
  const withheld: string[] = [];
  const usable = (part: string) => publicPremise(part) && !hidden.some((item) => part.includes(item));
  const visible = text.split(/(?<=[。！？；\n])/u).map((line) => {
    if (usable(line)) return line;
    // 一个句子里可能既有作者知道的答案，也有可独立使用的外在行动或纯形式元指令。
    return line.split(/(?<=[，,])/u).filter((part) => {
      const clause = part.trim().replace(/[，,]$/u, "");
      if (clause === "") return false;
      if (usable(clause)) return true;
      const plain = clause.replace(/[。！？!?；;\s]+$/u, "");
      // 纯写法/输出形式、防剧透或开放讨论请求框架元指令既不降级真秘密，也不推入 withheld 造成后续轮次误拦。
      if ((isFormatMetaDirective(clause) || spoilerGuardDirective.test(plain) || isOpenTaskFrameDirective(clause)) && !hidden.some((item) => clause.includes(item))) {
        return false;
      }
      withheld.push(clause);
      // 禁写指令后夹带的秘密载荷（如“先别写站长伪造了电文”）须同时隔离其核心内容，防止换动词绕过。
      const core = plain.replace(withheldLead, "").trim();
      if (core !== "" && core !== plain && core.length >= 4 && !isFormatMetaDirective(core)) {
        withheld.push(core);
      }
      return false;
    }).join("").replace(/[，,]$/u, "。");
  }).join("");
  return { visible, withheld };
}

function projectedAction(text: string) {
  if (!visibleCondition(text) || /是|只有|唯一|唯有|唯独/u.test(text)) return false;
  return isObservableAction(text) || /^[\p{L}\p{N}· ]{1,16}(?:归还|交还|交出|递来|留下|留住|带走|拒绝|接下|交给|阻止|拆下|离开|追上|赶到|相遇|落雨|下雨|下雪|落雪)[\p{L}\p{N}· ]{0,24}[。！？]?$/u.test(text);
}

function allowedScenes(option: DirectionOption, restricted: boolean) {
  return option.scenes.filter((scene) => option.clue !== undefined ? visibleCondition(scene) :
    !restricted || projectedAction(scene));
}

type IsCurrent = (text: string) => boolean;

function formatScenes(scenes: readonly string[]): string {
  return scenes.join("\n");
}

export function directionBrief(option: DirectionOption, restricted = false, current: IsCurrent = () => true): string {
  const scenes = allowedScenes(option, restricted).filter(current);
  return formatDirection(option, restricted, current, scenes);
}

function formatDirection(option: DirectionOption, restricted: boolean, current: IsCurrent, sceneList: readonly string[]): string {
  const scenes = formatScenes(sceneList);
  if (option.secret !== undefined || option.clue !== undefined) {
    if (option.clue === undefined || !visibleCondition(option.clue) || !current(option.clue)) throw new StudioError("NEEDS_REVIEW", "缺少可用的公开线索，请先在主题里补充。");
    return `当前可见线索：${option.clue}\n${scenes}`;
  }
  if (restricted) {
    if (option.plot !== undefined) {
      const choices = option.plot.lines.map((line) => line.choice).filter(projectedAction).filter(current);
      if (choices.length === 0 && scenes === "") {
        throw new StudioError("NEEDS_REVIEW", "缺少当前可见的行动，请在矩阵里核对人物选择与场景。");
      }
      const meeting = option.plot.meeting;
      return ["按视角可见范围安排各线行动，不代述其他人物的内情：", ...choices,
        ...(projectedAction(meeting) && current(meeting) ? [`交会点：${meeting}`] : []),
        ...(scenes === "" ? [] : [`场景顺序：\n${scenes}`])].join("\n");
    }
    if (scenes === "") throw new StudioError("NEEDS_REVIEW", "这个走向没有可确认的外在动作，请在场景安排里补一条可见线索。");
    return `当前可见场景：\n${scenes}`;
  }
  if (scenes === "" && option.scenes.length > 0) throw new StudioError("NEEDS_REVIEW", "原有场景都已撤回，请先调整方向。");
  if (option.plot !== undefined) {
    const { lines, meeting, seed } = option.plot;
    return [option.title, ...lines.map((line) => `${line.name} · ${line.relation}：${line.choice} → ${line.consequence}`),
      `交会点：${meeting}`, `伏笔：${seed}`, ...(scenes === "" ? [] : [`场景顺序：\n${scenes}`])].filter(current).join("\n");
  }
  // 标题与后果先按原值过 current 校验（兼容 usable 对失效走向标题/后果的精确剔除），再显式标出“后果：”避免与场景混数。
  const parts: string[] = [];
  if (current(option.title)) parts.push(option.title);
  if (current(option.consequence)) parts.push(`后果：${option.consequence}`);
  if (scenes !== "" && current(scenes)) parts.push(scenes);
  return parts.join("\n");
}

export type SceneChoices = readonly (readonly string[] | null)[];

export function discussionExcerpt(message: StudioMessage, restricted = false, current: IsCurrent = () => true) {
  let incomplete = false;
  const choices: (string[] | null)[] = [];
  const options = message.options.map((option, index) => {
    const scenes = allowedScenes(option, restricted).filter(current);
    const visible = scenes.join("\n");
    // 追问可跳过失效的备选，保留原序号。真正起草时仍由 directionBrief 严格核对选定的走向。
    if (option.scenes.length > 0 && (scenes.length === 0 || !current(visible)) ||
        option.clue !== undefined && (!visibleCondition(option.clue) || !current(option.clue))) {
      incomplete = true;
      choices.push(null);
      return `${index + 1}. 此走向缺少有效依据，请勿据此起草`;
    }
    const brief = restricted && option.clue === undefined ? formatScenes(scenes) : formatDirection(option, restricted, current, scenes);
    choices.push(brief === "" ? null : scenes);
    return `${index + 1}. ${brief === "" ? "走向留在本机，尚缺可见场景" : brief}`;
  });
  const text = (restricted || incomplete || !current(message.text) ? options : [message.text, ...options]).join("\n");
  return { text, choices };
}

/** 未选支线和只供作者查看的解释还要防止被模型复制到另一轮的场景、审稿或工具中。 */
export function withheldPlans(messages: readonly StudioMessage[], selected: readonly DirectionOption[], writing: boolean, restricted = false): string[] {
  const hidden = new Set<string>();
  // 另一章可能复用本章动作。只按作者当前定下的同类字段去重，秘密、后果和伏笔始终独立拦截。
  const choices = new Set(selected.flatMap((option) => option.plot?.lines.map((line) => line.choice).filter(projectedAction) ?? []));
  const scenes = new Set(selected.flatMap((option) => allowedScenes(option, restricted)));
  for (const message of messages) {
    for (const option of message.options) {
      if (option.secret !== undefined) hidden.add(option.secret);
      if (!restricted && (!writing || option.secret === undefined)) continue;
      const keep = !writing || selected.some((active) => active.id === option.id);
      // 矩阵的交会点同时存为 consequence。章名也可能只是交会点中的时间、地点。
      const meeting = keep && option.plot !== undefined && projectedAction(option.plot.meeting) ? option.plot.meeting : null;
      if (!meeting?.includes(option.title)) hidden.add(option.title);
      if (meeting !== option.consequence) {
        // 未选方案的后果按分句分别隔离。两侧要有独立文字，避免把短称呼单独锁住，
        // 也避免去掉标点后把上句末字与下句首字拼成从未出现过的词。
        const clauses = keep ? [option.consequence] :
          option.consequence.split(/(?<=\p{L}{3})[，,。！？；;\n](?=\p{L}{3})/u);
        for (const clause of clauses) hidden.add(clause);
      }
      if (restricted && option.plot !== undefined) {
        hidden.add(option.plot.seed);
        for (const line of option.plot.lines) {
          hidden.add(line.consequence);
          if (writing ? !choices.has(line.choice) : !projectedAction(line.choice)) hidden.add(line.choice);
        }
      }
      if (!keep && option.clue !== undefined) hidden.add(option.clue);
      const visible = writing ? scenes : new Set(allowedScenes(option, restricted));
      for (const item of option.scenes) if (!visible.has(item)) hidden.add(item);
    }
  }
  return [...hidden];
}
