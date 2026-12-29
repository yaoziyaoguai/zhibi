import type {
  ChapterSealBundle,
  NarrativeRetentionDiagnosis,
  StudioCandidate,
} from "./studio-contract.js";

/**
 * 商业网文总导演共享契约与纯确定性工具函数。
 * 统一定义 6 大网文赛道、爆款拆书基因、黄金三章活章纲蓝图与分场成章进度协议。
 */

export type WebNovelChannel =
  | "urban_hook"
  | "suspense_rules"
  | "fantasy_system"
  | "romance_tension"
  | "scifi_apocalypse"
  | "custom_deconstruct";

export interface WebNovelChannelPreset {
  readonly id: WebNovelChannel;
  readonly label: string;
  readonly shortLabel: string;
  readonly badge: string;
  readonly tagline: string;
  readonly defaultTargetChars: number;
  readonly openingRule: string;
  readonly rhythmRule: string;
  readonly payoffRule: string;
  readonly antiLiteraryBans: readonly string[];
  readonly exampleIdea: string;
}

export const WEB_NOVEL_CHANNEL_PRESETS: readonly WebNovelChannelPreset[] = [
  {
    id: "urban_hook",
    label: "都市脑洞 · 逆袭爽文",
    shortLabel: "都市脑洞",
    badge: "番茄高追读",
    tagline: "0帧冲突拍脸、身份/金手指反差、快节奏短段吐槽、章章拉期待打脸",
    defaultTargetChars: 3000,
    openingRule: "首段 80 字内直接抛出现场羞辱、退婚/讨债/开除/生死倒计时或离奇外挂激活，严禁先写天气街景或身世介绍。",
    rhythmRule: "每段 1～3 句话，强动词与接地气口语交锋，允许主角有干脆利落的短促内心吐槽与局势秒判，拒绝端着写散文。",
    payoffRule: "按「压（反派嚣张/众人看扁）→ 拉（信息差与主角暗藏王炸）→ 爽（干脆亮牌打脸+旁人震惊错愕）→ 钩（更大麻烦或身份线索）」循环推进。",
    antiLiteraryBans: ["空气仿佛凝固", "宿命的悲凉", "命运的齿轮", "指节泛白", "嘴角勾起一抹", "眼中闪过一丝", "仿佛在诉说着", "某种难以言喻"],
    exampleIdea: "被豪门未婚妻当众退婚的城中村修表学徒，意外发现自己能看见每个人头顶的「倒霉倒计时」和标价，离未婚妻家族破产只剩七十二小时",
  },
  {
    id: "suspense_rules",
    label: "悬疑脑洞 · 规则智斗",
    shortLabel: "悬疑智斗",
    badge: "高留存烧脑",
    tagline: "反常异变起手、生死规则倒计时、明牌信息差博弈、层层反转钩子",
    defaultTargetChars: 3000,
    openingRule: "第一幕直接把反常现象、违背常识的死局或诡异规则纸条摔在读者脸上，三句话内确立「不破局就会死」的紧迫感。",
    rhythmRule: "短句紧贴现场线索与人物微反应，通过主角冷静拆解漏洞的短促独白带动读者一起推理，对话短促藏锋。",
    payoffRule: "先亮出看似无解的死规矩，再让主角卡住规则字面漏洞反杀设局者，章末揭开冰山一角的新异常。",
    antiLiteraryBans: ["空气仿佛凝固", "一股寒意从脚底直冲天灵盖", "令人不寒而栗", "指腹摩挲", "细密的铁锈", "某种不可名状"],
    exampleIdea: "末班地铁突然停在地图上不存在的十三号站，车厢广播念出三条活命守则，主角却发现自己手里多了一张写着「你就是检票员」的红牌",
  },
  {
    id: "fantasy_system",
    label: "玄幻仙侠 · 系统升级",
    shortLabel: "玄幻系统",
    badge: "起点扎实升级",
    tagline: "等级资源分明、憋屈受辱→金手指破局→当众镇压、杀伐果断不圣母",
    defaultTargetChars: 3000,
    openingRule: "直接切入宗门大比、退婚夺骨、外门欺压或秘境绝境现场，前三百字亮出主角可量化的外挂/境界/词条面板反馈。",
    rhythmRule: "节奏凌厉干脆，境界与战力碾压交代清晰，出手果断不废话、不圣母说教，配角与围观弟子的震惊反应要写足。",
    payoffRule: "资源卡脖子或强敌逼宫压足期待，金手指/底牌一开直接越阶镇压并收割实打实的好处（功法、灵石、地位），顺手引出更高层势力注视。",
    antiLiteraryBans: ["天地寂静", "恐怖如斯", "倒吸一口凉气", "空气仿佛凝固", "宿命般", "不禁令人感叹"],
    exampleIdea: "宗门最废的杂役弟子在被剥夺灵根前夜，发现自己能把任何残破功法的「副作用」反转成百倍增益，练吐血越狠修为涨得越疯",
  },
  {
    id: "romance_tension",
    label: "甜虐拉扯 · 世家豪门",
    shortLabel: "情绪拉扯",
    badge: "女频强代入",
    tagline: "身份错位酸爽、高频眼神台词推拉、清醒女主反杀绿茶、宿命感钩子",
    defaultTargetChars: 2800,
    openingRule: "开篇直接切入订婚宴/认亲现场/协议到期或重逢修罗场，让主角的处境反差与核心情绪张力 30 秒内立住。",
    rhythmRule: "对话拉扯细腻带钩，善用称呼变化、退半步与贴近的动作细节制造心动或窒息感，女主内心清醒犀利绝不窝囊。",
    payoffRule: "先拉满偏见委屈与误会张力，再用干脆利落的揭穿或反撩完成情绪释放，章末留在关系骤变或前尘真相露头的一刻。",
    antiLiteraryBans: ["眸色一深", "嘴角勾起一抹邪魅", "空气仿佛凝固", "心头涌起一股暖流", "不由自主地", "仿佛时间静止"],
    exampleIdea: "替嫁三年拿到离婚协议当晚，全城最冷情的京圈掌权人却堵在机场安检口，红着眼问她装了三年温顺是不是连名字都是假的",
  },
  {
    id: "scifi_apocalypse",
    label: "末日囤货 · 生存升级",
    shortLabel: "末日生存",
    badge: "强爽感求生",
    tagline: "倒计时压迫、硬核囤货建基地、抢占先机反杀白眼狼、爽快升级",
    defaultTargetChars: 3000,
    openingRule: "开篇直接亮出距离极寒/丧尸/红雾降临的精确倒计时与主角刚重生/觉醒空间的实感，立刻进入抢时间行动。",
    rhythmRule: "数据、物资清单、安全屋改造细节具体有爽感，面对道德绑架的亲戚邻居干脆利落绝不心软，节奏紧迫推进。",
    payoffRule: "外头断水断电哀嚎遍野，主角在安全屋热锅吃肉并收割关键人才或稀缺核心，章末抛出更高等级异变或外部势力窥伺。",
    antiLiteraryBans: ["空气仿佛凝固", "宿命的叹息", "仿佛在诉说着", "深吸一口气", "某种未知的恐惧"],
    exampleIdea: "距全球极寒冰封只剩七天，带着无限保鲜仓储空间重生的超市理货员，第一件事就是退掉给前男友的彩礼并买断整座冷链物流园",
  },
  {
    id: "custom_deconstruct",
    label: "对标爆款 · 拆书仿写",
    shortLabel: "爆款拆书",
    badge: "一键学网感",
    tagline: "粘贴任意爆款网文开头，提取节奏骨架与钩子公式，零抄袭套进你的新书",
    defaultTargetChars: 3000,
    openingRule: "严格按拆书提取的爆款开篇公式 0 帧入局，保留其节奏密度与信息释放顺序，人物情节全部原创。",
    rhythmRule: "复刻对标爆款的段落长短、短句爆发密度与对白节奏，剔除文艺散文腔与空洞形容词。",
    payoffRule: "照对标爆款的压拉爽节奏排布每一幕冲突，让读者获得同等级别的追读快感。",
    antiLiteraryBans: ["空气仿佛凝固", "宿命的悲凉", "眼中闪过一丝", "嘴角勾起一抹", "不由自主地", "仿佛在诉说着"],
    exampleIdea: "按我刚贴进去的爆款开头节奏，写一个底层实习法医靠能听见遗物最后十秒声音，在豪门坠楼案里连撕三层伪装的故事",
  },
];

export function getWebNovelChannelPreset(channel: WebNovelChannel): WebNovelChannelPreset {
  return WEB_NOVEL_CHANNEL_PRESETS.find((item) => item.id === channel) ?? WEB_NOVEL_CHANNEL_PRESETS[0]!;
}

export interface HitNovelDna {
  readonly sourceTitle: string;
  readonly openingFormula: string;
  readonly sentenceRhythm: string;
  readonly payoffCadence: string;
  readonly hookPattern: string;
  readonly antiLiteraryBans: readonly string[];
  readonly extractedAt: number;
}

export type BlueprintEntityKind = "character" | "item" | "organization" | "rule" | "place";

export interface BlueprintEntitySeed {
  readonly name: string;
  readonly kind: BlueprintEntityKind;
  readonly roleLabel: string;
  readonly publicSummary: string;
  readonly secretTrumpCard?: string;
  readonly voiceCatchphrase?: string;
}

export type SceneBeatPhase = "起" | "承" | "转" | "合";

export interface SceneBeatItem {
  readonly id: string;
  readonly phase: SceneBeatPhase;
  readonly title: string;
  readonly actionSummary: string;
  readonly targetChars: number;
}

export type MutableStateCategory =
  | "countdown"
  | "asset"
  | "power"
  | "injury"
  | "inventory"
  | "location"
  | "relation"
  | "status";

export interface ChapterStateUpdate {
  readonly id: string;
  readonly subject: string;
  readonly slot: string;
  readonly category: MutableStateCategory;
  readonly value: string;
  readonly asOfTime?: string;
  readonly isCountdown?: boolean;
  readonly quote: string;
  readonly quoteVerified: boolean;
}

export interface FoldedMutableState {
  readonly subject: string;
  readonly slot: string;
  readonly canonicalSlot: string;
  readonly category: MutableStateCategory;
  readonly latestValue: string;
  readonly previousValue?: string;
  readonly sourceChapterId: string;
  readonly sourceChapterTitle: string;
  readonly sourceChapterOrder: number;
  readonly asOfTime?: string;
  readonly isCountdown: boolean;
  /** 自记录该数值的章节之后，后续已封章累计推进的故事内估算小时数。 */
  readonly hoursElapsedSinceRecord: number;
}

export interface VolumeArcStage {
  readonly stageName: string;
  readonly chapterRange: string;
  readonly mapArena: string;
  readonly bossTarget: string;
  readonly escalationGoal: string;
}

export interface TitleSynopsisCandidate {
  readonly title: string;
  readonly angleLabel: string;
  readonly synopsis: string;
}

export interface DirectorModelRouting {
  readonly plannerProfileId?: string;
  readonly writerProfileId?: string;
}

export interface BlueprintDriftNotice {
  readonly fromChapterId: string;
  readonly fromOrder: number;
  readonly reason: string;
  readonly detectedAt: number;
}

export interface ChapterAuthorNote {
  readonly chapterId: string;
  readonly hookAsk: string;
  readonly miniTheater: string;
  readonly updatedAt: number;
}

export interface DirectorDraftCheckpoint {
  readonly key: string;
  readonly order: number;
  readonly chapterId?: string;
  readonly pass1Body: string;
  readonly updatedAt: number;
}

export type DirectorRefineMode = "amplify_payoff" | "sharpen_hook";

export interface ChapterBeatPlan {
  readonly order: number;
  readonly title: string;
  readonly phaseLabel: string;
  readonly corePayoff: string;
  readonly endingHook: string;
  readonly targetChars: number;
  readonly beats: readonly SceneBeatItem[];
  readonly chapterId?: string;
  readonly status: "planned" | "drafted";
  readonly payoffArchetype?: string;
  readonly arena?: string;
  readonly authorNote?: ChapterAuthorNote;
}

export interface StoryDirectorBlueprint {
  readonly version: 1;
  readonly channel: WebNovelChannel;
  readonly rawIdea: string;
  readonly suggestedTitle: string;
  readonly commercialSynopsis: string;
  readonly coreSellingPoint: string;
  readonly goldenFinger: string;
  readonly referenceDna?: HitNovelDna;
  readonly entities: readonly BlueprintEntitySeed[];
  readonly plannedChapters: readonly ChapterBeatPlan[];
  readonly autoMemoryEnabled: boolean;
  readonly updatedAt: number;
  readonly volumeArc?: readonly VolumeArcStage[];
  readonly titleCandidates?: readonly TitleSynopsisCandidate[];
  readonly modelRouting?: DirectorModelRouting;
  readonly driftNotice?: BlueprintDriftNotice | null;
}

export interface DirectorDraftProgress {
  readonly stage:
    | "preparing"
    | "pass1"
    | "pass2"
    | "pass3"
    | "reforging_hook"
    | "polishing"
    | "done";
  readonly label: string;
  readonly text: string;
  readonly wordCount: number;
}

export interface DirectorProgressEvent {
  readonly type: "director_event";
  readonly mountId: string;
  readonly reqId: string;
  readonly chapterId?: string;
  readonly progress: DirectorDraftProgress;
}

export interface DirectorDraftResult {
  readonly topicId: string;
  readonly candidate: StudioCandidate;
  readonly retention: NarrativeRetentionDiagnosis;
  readonly wordCount: number;
  readonly autoReforgedHook?: boolean;
  readonly resumedFromCheckpoint?: boolean;
}

const CN_DIGITS = ["零", "一", "二", "三", "四", "五", "六", "七", "八", "九"] as const;

/** 将 1..9999 正整数格式化为常见中文网文章节序号（如 1→一、12→十二、105→一百零五）。 */
export function formatChineseChapterNumber(num: number): string {
  const n = Math.max(1, Math.floor(num));
  if (n < 10) return CN_DIGITS[n]!;
  if (n < 20) return n === 10 ? "十" : `十${CN_DIGITS[n % 10]!}`;
  if (n < 100) {
    const tens = Math.floor(n / 10);
    const ones = n % 10;
    return `${CN_DIGITS[tens]!}十${ones === 0 ? "" : CN_DIGITS[ones]!}`;
  }
  if (n < 1000) {
    const hundreds = Math.floor(n / 100);
    const rem = n % 100;
    if (rem === 0) return `${CN_DIGITS[hundreds]!}百`;
    if (rem < 10) return `${CN_DIGITS[hundreds]!}百零${CN_DIGITS[rem]!}`;
    const tens = Math.floor(rem / 10);
    const ones = rem % 10;
    return `${CN_DIGITS[hundreds]!}百${CN_DIGITS[tens]!}十${ones === 0 ? "" : CN_DIGITS[ones]!}`;
  }
  return String(n);
}

const CHAPTER_PREFIX_RE = /^(?:第\s*[零一二三四五六七八九十百千万两\d]+\s*[章回节幕]\s*[:：\-—·.]?\s*|\d{1,4}\s*[.、:：\-—]\s*|\d{2,4}\s+)/u;

/**
 * 确定性承接全书章名序号规律：
 * - 自动剥离模型重复输出的「第X章」前缀避免出现「第四章 第四章 铁门」；
 * - 依据既有章名风格（中文「第一章」 / 阿拉伯「第1章」 / 数字「01 」）为新章自动补齐规范序号；
 * - 若空书新起（existingTitles 为空），默认采用商业网文最通用的「第X章 标题」。
 */
export function inheritChapterNumbering(
  existingTitles: readonly string[],
  nextOrder: number,
  rawTitle: string,
): string {
  let clean = rawTitle.trim().replace(/^《(.+)》$/u, "$1").trim();
  // 连续剥离多层重复序号前缀（例如 "第四章 第四章 铁门" -> "铁门"）
  for (let i = 0; i < 3; i += 1) {
    const stripped = clean.replace(CHAPTER_PREFIX_RE, "").trim();
    if (stripped === clean || stripped.length === 0) break;
    clean = stripped;
  }
  const order = Math.max(1, Math.floor(nextOrder));
  if (clean.length === 0) clean = `第${formatChineseChapterNumber(order)}章`;

  let style: "cn" | "arabic_di" | "spaced_di" | "numeric" | "none" = existingTitles.length === 0 ? "cn" : "none";
  let cnVotes = 0;
  let arabicDiVotes = 0;
  let spacedDiVotes = 0;
  let numericVotes = 0;
  for (const title of existingTitles) {
    const t = title.trim();
    if (/^第[零一二三四五六七八九十百千万两]+章(?:\s|$)/u.test(t)) cnVotes += 1;
    else if (/^第\s+\d+\s+章/u.test(t)) spacedDiVotes += 1;
    else if (/^第\d+章/u.test(t)) arabicDiVotes += 1;
    else if (/^\d{2,4}\s+\S/u.test(t)) numericVotes += 1;
  }
  const maxVotes = Math.max(cnVotes, arabicDiVotes, spacedDiVotes, numericVotes);
  if (maxVotes > 0) {
    if (cnVotes === maxVotes) style = "cn";
    else if (arabicDiVotes === maxVotes) style = "arabic_di";
    else if (spacedDiVotes === maxVotes) style = "spaced_di";
    else style = "numeric";
  }

  // 若剥离后本身就是纯“第X章”则直接返回
  if (/^第\s*[零一二三四五六七八九十百千万两\d]+\s*章$/u.test(clean)) {
    return style === "arabic_di" ? `第${order}章` : style === "spaced_di" ? `第 ${order} 章` : `第${formatChineseChapterNumber(order)}章`;
  }

  switch (style) {
    case "cn":
      return `第${formatChineseChapterNumber(order)}章 ${clean}`;
    case "arabic_di":
      return `第${order}章 ${clean}`;
    case "spaced_di":
      return `第 ${order} 章 ${clean}`;
    case "numeric":
      return `${String(order).padStart(2, "0")} ${clean}`;
    case "none":
      return clean;
  }
}

/** 计算网文真实有效字数：剥离独占行 `%%` 私密批注与所有空白字符。 */
export function countWebNovelWords(body: string): number {
  const normalized = body.replace(/\r\n|[\r\u2028\u2029]/gu, "\n");
  let count = 0;
  for (const line of normalized.split("\n")) {
    if (/^[^\S\n]*%%/u.test(line)) continue;
    for (const ch of line) {
      if (!/\s/u.test(ch)) count += 1;
    }
  }
  return count;
}

/** 从拆书提炼公式中剥离原样章专名，确保只保留结构与网感节奏、零抄袭串名。 */
export function scrubSampleProperNouns(formulaText: string, blockedNames: readonly string[]): string {
  let out = formulaText;
  const sorted = [...new Set(blockedNames.map((n) => n.trim()).filter((n) => Array.from(n).length >= 2))]
    .sort((a, b) => b.length - a.length);
  for (const name of sorted) {
    const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    out = out.replace(new RegExp(escaped, "gu"), "【某角色/专名】");
  }
  return out;
}

/** 根据所选目录与书名拼出安全的独立作品子目录路径（跨平台纯字符串，不依赖 Node path 模块）。 */
export function suggestSubfolderBookDir(baseDir: string, rawTitle: string, fallbackName = "新书"): string {
  const trimmedBase = baseDir.trim().replace(/[\\/]+$/u, "");
  const sep = trimmedBase.includes("\\") && !trimmedBase.includes("/") ? "\\" : "/";
  const sanitized = rawTitle
    .trim()
    .replace(/[\\/:*?"<>|\u0000-\u001f]+/gu, "-")
    .replace(/^\.+|\.+$/gu, "")
    .replace(/\s+/gu, " ")
    .trim()
    .slice(0, 48);
  const folder = sanitized.length > 0 ? sanitized : fallbackName;
  if (trimmedBase.length === 0) return folder;
  return `${trimmedBase}${sep}${folder}`;
}

/** 从最近打开的书路径推导出上级书库根目录（纯字符串）。 */
export function parentDirectoryOf(bookDir: string): string {
  const trimmed = bookDir.trim().replace(/[\\/]+$/u, "");
  const lastSlash = Math.max(trimmed.lastIndexOf("/"), trimmed.lastIndexOf("\\"));
  if (lastSlash <= 0) return "";
  return trimmed.slice(0, lastSlash);
}

/** 生成未命名新书的防撞名目录名（绝不截取脑洞半截残句作为文件夹名）。 */
export function buildUntitledBookFolderName(now: Date = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  const mm = pad(now.getMonth() + 1);
  const dd = pad(now.getDate());
  const hh = pad(now.getHours());
  const mi = pad(now.getMinutes());
  const ss = pad(now.getSeconds());
  return `新作品-${mm}${dd}-${hh}${mi}${ss}`;
}

/** 当书库尚使用默认占位书名且总导演蓝图已产出正式推荐书名时，界面展示干净的推荐书名。 */
export function displayDirectorBookTitle(bookTitle: string, blueprint: StoryDirectorBlueprint | null): string {
  const trimmed = bookTitle.trim();
  const isPlaceholder =
    trimmed.length === 0 ||
    trimmed === "未命名新书" ||
    trimmed === "新书" ||
    /^新作品-\d{4}-\d{6}$/u.test(trimmed);
  if (!isPlaceholder) return bookTitle;
  const suggested = blueprint?.suggestedTitle.trim().replace(/^《(.+)》$/u, "$1").trim() ?? "";
  return suggested.length > 0 ? suggested : bookTitle;
}

const STATIC_SLOTS = new Set(["基础人设", "隐藏底牌", "身份", "背景", "出身"]);

/** 归一化可演进状态槽位名，确保“破产倒计时/头顶倒计时/剩余倒计时”落在同一覆写键上；静态槽位返回空串。 */
export function normalizeMutableSlot(rawSlot: string): string {
  const s = rawSlot.trim().replace(/[\s·\-_/]+/gu, "");
  if (!s || STATIC_SLOTS.has(s)) return "";
  if (/倒计时|剩余时间|期限|寿命|时限/u.test(s)) return "倒计时";
  if (/欠款|债务|负债|借条|赌债/u.test(s)) return "负债欠款";
  if (/资金|余额|存款|身价|资产|现金|筹码|账面/u.test(s)) return "资金资产";
  if (/境界|修为|等级|战力|段位|阶位/u.test(s)) return "境界等级";
  if (/伤势|健康|身体状态|体能|中毒|血量/u.test(s)) return "伤势状态";
  if (/^(?:当前|所在|藏身)?(?:位置|地点|去向|住处)$/u.test(s)) return "当前位置";
  return s.slice(0, 24);
}

const CN_NUM_MAP: Readonly<Record<string, number>> = {
  零: 0, 〇: 0, 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9,
};

function parseSimpleZhOrArabicInt(raw: string): number | null {
  const trimmed = raw.trim();
  if (/^\d+(?:\.\d+)?$/u.test(trimmed)) return Number(trimmed);
  let total = 0;
  let current = 0;
  let matched = false;
  for (const ch of trimmed) {
    if (ch in CN_NUM_MAP) {
      current = CN_NUM_MAP[ch]!;
      matched = true;
    } else if (ch === "十") {
      total += (current === 0 ? 1 : current) * 10;
      current = 0;
      matched = true;
    } else if (ch === "百") {
      total += (current === 0 ? 1 : current) * 100;
      current = 0;
      matched = true;
    } else if (ch === "千") {
      total += (current === 0 ? 1 : current) * 1000;
      current = 0;
      matched = true;
    } else {
      return null;
    }
  }
  return matched ? total + current : null;
}

/** 从文本中解析倒计时总小时数（支持如“71小时58分”“七十二小时”“3天4小时”“18:30:00”）。 */
export function parseCountdownHours(recordedValue: string): number | null {
  const text = recordedValue.trim();
  if (!text) return null;
  // 匹配 HH:MM:SS 或 HH:MM（优先识别 00:00:00 / 71:58:12）
  const colonMatch = /(\d{1,4}):(\d{2})(?::(\d{2}))?/u.exec(text);
  if (colonMatch) {
    const h = Number(colonMatch[1]);
    const m = Number(colonMatch[2]);
    const s = colonMatch[3] ? Number(colonMatch[3]) : 0;
    if (Number.isFinite(h) && Number.isFinite(m) && Number.isFinite(s)) {
      return h + m / 60 + s / 3600;
    }
  }
  let totalHours = 0;
  let matchedAny = false;
  const numPat = "([\\d]+(?:\\.\\d+)?|[零〇一二两三四五六七八九十百千]+)";
  const dayRe = new RegExp(`${numPat}\\s*(?:天|日)`, "u");
  const hourRe = new RegExp(`${numPat}\\s*(?:小时|个?钟头|时辰|时(?!候))`, "u");
  const minRe = new RegExp(`${numPat}\\s*(?:分钟|分(?!钟))`, "u");

  const dMatch = dayRe.exec(text);
  if (dMatch) {
    const v = parseSimpleZhOrArabicInt(dMatch[1]!);
    if (v !== null) {
      totalHours += v * 24;
      matchedAny = true;
    }
  }
  const hMatch = hourRe.exec(text);
  if (hMatch) {
    const v = parseSimpleZhOrArabicInt(hMatch[1]!);
    if (v !== null) {
      const factor = hMatch[0].includes("时辰") ? 2 : 1;
      totalHours += v * factor;
      matchedAny = true;
    }
  }
  const mMatch = minRe.exec(text);
  if (mMatch) {
    const v = parseSimpleZhOrArabicInt(mMatch[1]!);
    if (v !== null) {
      totalHours += v / 60;
      matchedAny = true;
    }
  }
  return matchedAny ? totalHours : null;
}

/** 根据倒计时记录值与后续已流逝小时数，算出防复读过期旧数值的提示约束。 */
export function computeRemainingCountdownHint(recordedValue: string, hoursElapsed: number): string | null {
  if (!Number.isFinite(hoursElapsed) || hoursElapsed <= 0) return null;
  const recordedHours = parseCountdownHours(recordedValue);
  if (recordedHours === null) {
    return `此后故事已推进约 ${Math.round(hoursElapsed * 10) / 10} 小时，严禁原样复读旧值「${recordedValue}」，必须按已流逝时长扣减。`;
  }
  const remaining = recordedHours - hoursElapsed;
  const elapsedLabel = Math.round(hoursElapsed * 10) / 10;
  if (remaining <= 0) {
    return `原记录「${recordedValue}」，此后故事已推进约 ${elapsedLabel} 小时 → 理论已到期归零（00:00:00）或应触发对应事件，绝不可继续照抄旧数字「${recordedValue}」！`;
  }
  const remHours = Math.floor(remaining);
  const remMins = Math.round((remaining - remHours) * 60);
  const remLabel = remMins > 0 ? `约 ${remHours} 小时 ${remMins} 分` : `约 ${remHours} 小时`;
  return `原记录「${recordedValue}」，此后故事已推进约 ${elapsedLabel} 小时 → 当前剩余上限不得超过 ${remLabel}，严禁原样复读旧数字「${recordedValue}」！`;
}

/** 按叙事章序折叠全书已核验动态数值与可变量状态账本，同主体同槽位自动覆写旧值并累加跨章流逝时长。 */
export function foldMutableStateLedger(
  orderedChapters: readonly {
    readonly id: string;
    readonly title: string;
    readonly order: number;
    readonly fileHashHex: string;
    /** 可选：已剥离 %% 私密行的公开正文；当作者手改章节导致 fileHashHex 变化且尚未重封时，用于逐条复核仍存在的动态状态原句。 */
    readonly publicBody?: string;
  }[],
  sealsByChapterId: ReadonlyMap<string, ChapterSealBundle>,
): readonly FoldedMutableState[] {
  const byKey = new Map<string, FoldedMutableState>();
  const keyOrder: string[] = [];

  for (const ch of orderedChapters) {
    const seal = sealsByChapterId.get(ch.id);
    if (!seal) continue;
    const hashMatches = seal.fileHashHex === ch.fileHashHex;
    if (!hashMatches && typeof ch.publicBody !== "string") continue;

    const elapsed =
      hashMatches &&
      typeof seal.elapsedHoursEstimate === "number" &&
      Number.isFinite(seal.elapsedHoursEstimate) &&
      seal.elapsedHoursEstimate > 0
        ? seal.elapsedHoursEstimate
        : 0;
    if (elapsed > 0) {
      for (const [k, state] of byKey.entries()) {
        byKey.set(k, {
          ...state,
          hoursElapsedSinceRecord: Math.round((state.hoursElapsedSinceRecord + elapsed) * 100) / 100,
        });
      }
    }

    const updates = seal.stateUpdates ?? [];
    for (const upd of updates) {
      if (!upd.quoteVerified) continue;
      if (!hashMatches) {
        const quote = upd.quote.trim();
        if (quote.length < 4 || !ch.publicBody!.includes(quote)) continue;
      }
      const subject = upd.subject.trim();
      const rawSlot = upd.slot.trim();
      const value = upd.value.trim();
      if (!subject || !rawSlot || !value) continue;
      const canonicalSlot = normalizeMutableSlot(rawSlot) || rawSlot;
      const key = `${subject}::${canonicalSlot}`;
      const prev = byKey.get(key);
      const isCountdown =
        upd.isCountdown === true ||
        upd.category === "countdown" ||
        canonicalSlot === "倒计时";
      if (!prev) keyOrder.push(key);
      byKey.set(key, {
        subject,
        slot: rawSlot,
        canonicalSlot,
        category: upd.category,
        latestValue: value,
        ...(prev !== undefined && prev.latestValue !== value ? { previousValue: prev.latestValue } : {}),
        sourceChapterId: ch.id,
        sourceChapterTitle: ch.title,
        sourceChapterOrder: ch.order,
        ...(upd.asOfTime?.trim() ? { asOfTime: upd.asOfTime.trim() } : {}),
        isCountdown,
        hoursElapsedSinceRecord: 0,
      });
    }
  }

  return keyOrder.map((k) => byKey.get(k)!).filter(Boolean);
}

/** 解析快慢双模型路由：单模型零打扰共用，多模型支持主脑规划与快笔成章分别绑定并自动避开失效档案。 */
export function resolveDirectorProfileIds(
  profiles: readonly { readonly id: string; readonly configured: boolean }[],
  routing?: DirectorModelRouting,
  fallbackId?: string,
): { readonly plannerProfileId: string | null; readonly writerProfileId: string | null } {
  const configured = profiles.filter((item) => item.configured);
  if (configured.length === 0) {
    return { plannerProfileId: null, writerProfileId: null };
  }
  const has = (id: string | undefined): id is string =>
    typeof id === "string" && id.length > 0 && configured.some((item) => item.id === id);
  const defaultId = has(fallbackId) ? fallbackId : configured[0]!.id;
  const plannerProfileId = has(routing?.plannerProfileId) ? routing!.plannerProfileId : defaultId;
  const writerProfileId = has(routing?.writerProfileId) ? routing!.writerProfileId : defaultId;
  return { plannerProfileId, writerProfileId };
}

const DRIFT_TERMINAL_EVENT_RE =
  /归零|破产|跑路|身死|死亡|被杀|失联|查封|曝光|决裂|退场|入狱|被捕|倒闭|易主|覆灭|自毁/u;

/** 检测已封章或手改保存的正文是否相对原总导演计划发生显著手改或终局状态偏离，提示作者一键顺延调整后续待写分场。 */
export function detectBlueprintDrift(input: {
  readonly chapterId?: string;
  readonly chapterOrder: number;
  readonly chapterBody: string;
  readonly baselineAdoptedBody?: string;
  readonly seal?: ChapterSealBundle | null;
  readonly blueprint: StoryDirectorBlueprint;
  readonly now?: number;
}): BlueprintDriftNotice | null {
  const fromChapterId = input.chapterId ?? input.seal?.chapterId ?? "";
  if (!fromChapterId) return null;

  const downstreamPlanned = input.blueprint.plannedChapters.filter(
    (plan) => plan.order > input.chapterOrder && plan.status === "planned",
  );
  if (downstreamPlanned.length === 0) return null;

  const downstreamText = downstreamPlanned
    .map((p) => `${p.title} ${p.corePayoff} ${p.endingHook} ${p.beats.map((b) => `${b.title} ${b.actionSummary}`).join(" ")}`)
    .join("\n");

  // 1. 优先检查作者大幅手改或章末 360 字走向改写偏离（纯本地零耗时比对，绝不触发云端请求）
  if (input.baselineAdoptedBody !== undefined && input.baselineAdoptedBody.trim().length >= 80) {
    const baseWords = countWebNovelWords(input.baselineAdoptedBody);
    const curWords = countWebNovelWords(input.chapterBody);
    const lenRatio = baseWords > 0 ? Math.abs(curWords - baseWords) / baseWords : 0;
    const baseSample = input.baselineAdoptedBody.replace(/\s+/gu, "");
    const curSample = input.chapterBody.replace(/\s+/gu, "");
    // 粗粒度全文分块比对，捕捉大幅重写（即使字数接近）
    const chunkSize = 40;
    let totalChunks = 0;
    let missedChunks = 0;
    for (let i = 0; i + chunkSize <= curSample.length && totalChunks < 24; i += Math.max(chunkSize, Math.floor(curSample.length / 24))) {
      totalChunks += 1;
      if (!baseSample.includes(curSample.slice(i, i + chunkSize))) missedChunks += 1;
    }
    const rewriteRatio = totalChunks > 0 ? missedChunks / totalChunks : 0;

    // 补充检查章末约 220 字走向/钩子是否被作者改写或追加新走向（即便全文总字数变化不足 18%，且忽略零星错别字微调）
    let tailRewriteRatio = 0;
    const baseTail = baseSample.slice(-220);
    const curTail = curSample.slice(-220);
    if (baseTail.length >= 80 && curTail.length >= 80) {
      const tailChunk = 24;
      let tailTotal = 0;
      let tailMissed = 0;
      for (let i = 0; i + tailChunk <= curTail.length; i += tailChunk) {
        tailTotal += 1;
        if (!baseSample.includes(curTail.slice(i, i + tailChunk))) tailMissed += 1;
      }
      tailRewriteRatio = tailTotal > 0 ? tailMissed / tailTotal : 0;
    }

    if (lenRatio >= 0.18 || rewriteRatio >= 0.25 || tailRewriteRatio >= 0.38) {
      return {
        fromChapterId,
        fromOrder: input.chapterOrder,
        reason:
          lenRatio >= 0.18 || rewriteRatio >= 0.25
            ? `你在第 ${input.chapterOrder} 章大幅手改了正式稿内容，后续待写章细纲可能与最新走向脱节`
            : `你在第 ${input.chapterOrder} 章改写了章末走向或断章钩子，后续待写章细纲可一键顺延衔接`,
        detectedAt: input.now ?? Date.now(),
      };
    }
  }

  // 2. 检查封章新状态中，后续待写章涉及的关键角色/主体是否已出现破产/归零/失联/身死等终局变更
  for (const upd of input.seal?.stateUpdates ?? []) {
    if (!upd.quoteVerified) continue;
    const subj = upd.subject.trim();
    if (subj.length >= 2 && downstreamText.includes(subj) && DRIFT_TERMINAL_EVENT_RE.test(upd.value)) {
      return {
        fromChapterId,
        fromOrder: input.chapterOrder,
        reason: `第 ${input.chapterOrder} 章中「${subj}」状态变为「${upd.value.slice(0, 24)}」，建议同步顺延调整后续待写分场`,
        detectedAt: input.now ?? Date.now(),
      };
    }
  }

  return null;
}
