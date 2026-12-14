export const creativeLensIds = ["science", "society", "mystery", "perspective"] as const;
export type CreativeLens = (typeof creativeLensIds)[number];
export const creativeLabels: Record<CreativeLens, string> = {
  science: "科技推演", society: "社会演化", mystery: "悬疑线索", perspective: "角色认知",
};

export interface DiscussionExpertise {
  readonly lenses: readonly CreativeLens[];
  readonly rules: readonly string[];
  readonly insights: readonly { readonly kind: "known" | "inference" | "assumption" | "uncertain"; readonly text: string }[];
  readonly projections: readonly { readonly horizon: string; readonly change: string; readonly pressure: string }[];
}

const CLAUSE_PUNCTUATION = /[。！？!?；;，,\n]+/u;
// 在转折与限定词前切分子句，使“不要悬疑，保留角色认知”“不用社会演化只做科技推演”能逐段独立判断。
const CLAUSE_BOUNDARY = /(?=(?:但是|不过|然而|只是|同时|另外|只保留|仅保留|改用|保留|只要|仅用|只用|只做|只谈|只聊|只看|仅做|仅谈|但|却|而))/u;

const TECHNOLOGY = /(?:科幻|未来科技|物理(?:规则|定律|限制|假设|边界)|科学(?:常识|依据|外推|假设|原理)|光年|光速|星际(?:航行|通信|航线)|通信(?:延迟|时差)|相对论|时间膨胀|戴森球|曲速|核聚变)/u;
const MECHANISM = /(?:技术|科技|发明|装置|能源).{0,10}(?:原理|规则|设定|假设|逻辑|推演|外推|代价|局限|边界|限制|能耗|可行性|衍生应用)/u;
const INSTITUTIONS = /(?:社会|文明|制度|阶层|经济|产业|法律|职业|家庭结构|贸易|治理)/u;
const SOCIAL_CHANGE = /(?:推演|变迁|变革|演化|演变|重塑|改变|影响|后果|年后|代人后|世纪后)/u;
const MYSTERY = /(?:悬疑|悬念|线索设计|不在场证明|伏笔回收|误导读者|幕后真相|提前揭底|推理小说|侦探小说|不可靠叙述|谜团)/u;
const PERSPECTIVE = /(?:认知边界|角色认知|人物知情|有限视角|人物视角|不知道真相|不知情|读者知情|谁知道|谁能知道|视点人物|知情范围)/u;

// 只识别明确指向写作方法的否定，避免误伤“不要提前揭底”“别剧透”“不知道真相”“无法突破光速”等叙事/物理约束。
const NEG_VERB = String.raw`(?:(?<!(?:不是|并非|没有))不(?:太)?想(?:再)?(?:用|聊|谈|讨论|启用|写成|写|做|走|加|涉及|要)?|(?<!要)不要(?:再)?(?:谈|聊|讨论|用|写|做|走|带|加|涉及|考虑|启用|开启|含|搞|按|提(?!前))?|不(?:再)?(?:用|谈|聊|走|写|做|讨论|需要|必|带|加|涉及|考虑|启用|开启|按|含|搞|提(?!前))|(?<![特区分辨识告类个性差离派])别(?:再)?(?:谈|聊|用|写|做|走|加|带|开|启|搞|讨论|涉及|按|提(?!前))?|无(?:须|需)(?:再)?(?:谈|聊|用|做|开启|启用|讨论)?|(?<!(?:不要|不用|别|勿|不能|不可|不))(?:去掉|移除|取消|撤掉|撤下|关闭|关掉|停用|禁用|排除|摒弃|抛开|放弃|跳过|免去)|不是|(?<![除是])非)`;
const NEG_GAP = String.raw`(?:[\s、/和与及跟或]|这套|这个|那种|这类|任何|相关|过多|太多|纯|偏|路线|方向|风格|框架|查案|破案|探案|推理|侦探|科幻|科技|科学|技术|物理|社会|文明|制度|悬疑|悬念|线索|角色|人物|认知|视角|推演|演化){0,8}`;

// 否定放在方法后面时要求明确收尾。“悬疑不用解释太多”约束写法，不能等同于关闭辅助。
function declinedMethod(term: RegExp): RegExp {
  const method = term.source;
  const after = "(?:都|也)?(?:先|暂时|这次|本次)?(?:不要|不用|不需要|不谈|不聊|不写|不做|关掉|关闭|停用|去掉|取消|撤掉)(?:了|吧|了吧)?$";
  return new RegExp(`${NEG_VERB}${NEG_GAP}${method}|${method}${NEG_GAP}${after}`, "u");
}

const NEGATED_PATTERNS: Record<CreativeLens, RegExp> = {
  science: declinedMethod(/(?:科技推演|科学推演|科幻(?:设定|推演|元素|风格|框架|方向)?|硬科幻|技术推演|物理推演|物理(?:规则|定律|设定)|科学(?:原理|设定|分析)|科技(?:设定|分析|元素)|科技|科学)/u),
  society: declinedMethod(/(?:社会演化|文明演化|制度演化|社会推演|文明推演|社会变迁|文明变迁|制度变迁|社会制度|社会分析|社会结构|社会层面|社会背景|社会影响|社会后果)/u),
  mystery: declinedMethod(/(?:悬疑线索|悬疑(?:感|元素|线|氛围|风格|走向|方向|分析|推演|框架|写法)?|悬念(?:设计|感|线)?|推理(?:小说|线|元素|分析)?|侦探(?:小说|线|元素)?|查案|破案|探案|线索设计)/u),
  perspective: declinedMethod(/(?:角色认知|人物认知|认知边界|人物知情|知情范围|有限视角|人物视角|视点人物|视角限制|视角分析|视角约束)/u),
};

function splitLensClauses(instruction: string): string[] {
  const result: string[] = [];
  for (const segment of instruction.split(CLAUSE_PUNCTUATION)) {
    for (const part of segment.split(CLAUSE_BOUNDARY)) {
      const clause = part.trim();
      if (clause !== "") result.push(clause);
    }
  }
  return result;
}

function negatedLenses(clause: string): Set<CreativeLens> {
  const denied = new Set<CreativeLens>();
  for (const id of creativeLensIds) {
    if (NEGATED_PATTERNS[id].test(clause)) denied.add(id);
  }
  return denied;
}

/** 只给当前创作动作推荐方法。选择走向、理解场景次序和起草仍由模型结合本轮材料处理。 */
export function suggestLenses(instruction: string, inherited: readonly CreativeLens[] = []): CreativeLens[] {
  const requested = new Set(inherited);
  let societyNegated = false;
  let hasInstitutions = false;
  let hasSocialChange = false;
  for (const clause of splitLensClauses(instruction)) {
    const negated = negatedLenses(clause);
    for (const id of negated) {
      requested.delete(id);
      if (id === "society") societyNegated = true;
    }
    if (!negated.has("science") && (TECHNOLOGY.test(clause) || MECHANISM.test(clause))) requested.add("science");
    if (!negated.has("society")) {
      const inst = INSTITUTIONS.test(clause);
      const chg = SOCIAL_CHANGE.test(clause);
      if (inst) hasInstitutions = true;
      if (chg) hasSocialChange = true;
      if (inst && chg) {
        requested.add("society");
        societyNegated = false;
      }
    }
    if (!negated.has("mystery") && MYSTERY.test(clause)) requested.add("mystery");
    if (!negated.has("perspective") && PERSPECTIVE.test(clause)) requested.add("perspective");
  }
  if (!societyNegated && hasInstitutions && hasSocialChange) requested.add("society");
  return creativeLensIds.filter((id) => requested.has(id));
}
