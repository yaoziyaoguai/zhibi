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

/** 只给当前创作动作推荐方法。选择走向、理解场景次序和起草仍由模型结合本轮材料处理。 */
export function suggestLenses(instruction: string, inherited: readonly CreativeLens[] = []): CreativeLens[] {
  const requested = new Set(inherited);
  const technology = /(?:科幻|未来科技|物理(?:规则|定律|限制|假设|边界)|科学(?:常识|依据|外推|假设|原理)|光年|光速|星际(?:航行|通信|航线)|通信(?:延迟|时差)|相对论|时间膨胀|戴森球|曲速|核聚变)/u;
  const mechanism = /(?:技术|科技|发明|装置|能源).{0,10}(?:原理|规则|设定|假设|逻辑|推演|外推|代价|局限|边界|限制|能耗|可行性|衍生应用)/u;
  if (technology.test(instruction) || mechanism.test(instruction)) requested.add("science");
  const institutions = /(?:社会|文明|制度|阶层|经济|产业|法律|职业|家庭结构|贸易|治理)/u;
  const socialChange = /(?:推演|变迁|变革|演化|演变|重塑|改变|影响|后果|年后|代人后|世纪后)/u;
  if (institutions.test(instruction) && socialChange.test(instruction)) requested.add("society");
  if (/(?:悬疑|悬念|线索设计|不在场证明|伏笔回收|误导读者|幕后真相|提前揭底|推理小说|侦探小说|不可靠叙述|谜团)/u.test(instruction)) requested.add("mystery");
  if (/(?:认知边界|角色认知|人物知情|有限视角|人物视角|不知道真相|不知情|读者知情|谁知道|谁能知道|视点人物|知情范围)/u.test(instruction)) requested.add("perspective");
  return creativeLensIds.filter((id) => requested.has(id));
}
