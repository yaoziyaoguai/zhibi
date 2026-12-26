import type { AuthorPremise, StudioMessage, StudioTaskInput, StudioTopic } from "../shared/studio-contract.js";
import { isFormatMetaDirective } from "./creative-methods.js";
import { StudioError } from "./studio-input.js";

function narrationClauses(source: AuthorPremise): AuthorPremise[] {
  return source.text.split(/[。！？；，,\n]/u).map((text) => text.trim())
    .filter((part) => /^(?:用|以|按|从|采用)?(?:[\p{L}·]{1,10}的)?第(?:一|三)人称(?:有限)?(?:视角|视点|叙述)?$/u.test(part))
    .map((text) => ({ ...source, text }));
}

/** 局改和手改保留同一稿件 ID。只回到生成本稿的那条作者指令，不沿用审改意见或未采纳分支。 */
export function adoptedNarration(topic: StudioTopic, candidateId: string, premises: readonly AuthorPremise[]) {
  const run = topic.runs.find((item) => item.result?.id === candidateId && item.result.version === 1 &&
    item.state === "completed" && (item.task.intent === "draft" || item.task.allowDraft));
  const author = run && topic.messages.find((item) => item.id === run.task.id && item.role === "author");
  if (author) {
    const source = { topicId: topic.id, messageId: author.id, text: author.text };
    const current = author.premiseEdit === null ? [] : narrationClauses({ ...source, text: author.premiseEdit ?? author.text });
    if (current.length || narrationClauses(source).length) return current;
  }
  return premises.flatMap(narrationClauses);
}

/** 回信只继承它实际回复的那条讨论线。旧记录没有引用时仅能确定首问，不能重放整段对话。 */
export function premiseLine(topic: StudioTopic, reply: StudioMessage): readonly AuthorPremise[] {
  if (reply.premises !== undefined) return reply.premises;
  const first = topic.messages.find((message) => message.role === "author");
  return first === undefined ? [] : [{ topicId: topic.id, messageId: first.id, text: first.text }];
}

// 只在明确要求回复的语境内识别篇数。撤回整句仍生效，不能把“两个方向”拆成正文禁词“两个”。
function standaloneQuantity(clause: string, offset: number, amount: string) {
  const before = clause.slice(0, offset);
  const after = clause.slice(offset + amount.length);
  if (amount.endsWith("点")) {
    // “写短一点”“给两点意见”不能衍生出一个被撤回的时刻。
    return /(?:早|晚|晨|午|夜|天|日|明|今|到|在|从|等|为|是|约)$/u.test(before) ||
      /^(?:钟|整|左右|之前|之后|前|后|到|来|出发|见面|开门|进门|关门|打烊|交接)/u.test(after);
  }
  if (!amount.endsWith("个")) return true;
  const asking = /^(?:请|先|再|各|只|分别|帮我|给我|试着)*(?:给我?|聊聊?|列出?|写出?|提供|提出|比较|想|生成|推荐|讨论|设计|给出)\s*$/u.test(before);
  const output = /^(?:(?:实质|明显|完全|截然)?不同的?|可选的?|可见的?|备选的?)?(?:方向|走向|版本|写法|选项|方案|建议|意见|行动|思路|开头|结尾|场景|例子)$/u.test(after);
  return !(asking && output);
}

const QUANTITY_PATTERN = /\b(?:[01]?\d|2[0-3]):[0-5]\d(?::[0-5]\d)?\b|(?:\d+(?:\.\d+)?[百千万亿]?|[零一二三四五六七八九十百千万两]+)[ \t]*(?:年|月|天|日|时|小时|分钟|秒|封|次|个|人|里|公里|光秒|光分|光时|光年|点(?:半|[零一二三四五六七八九十\d]+分)?)/gu;

/** 保留关联讨论的原始快照，供本次删改后逐项检查场景、决定和历史。 */
export function withdrawnParts(before: readonly AuthorPremise[], after: readonly AuthorPremise[]): string[] {
  const invalid = new Set<string>();
  for (const old of before) {
    const current = after.find((entry) => entry.topicId === old.topicId && entry.messageId === old.messageId)?.text ?? "";
    if (current === old.text) continue;
    for (const clause of old.text.split(/[。！？；，,!?;\n]/u)) {
      const value = clause.trim();
      if (value.length < 2 || current.includes(value)) continue;
      if (isFormatMetaDirective(value)) {
        // 纯输出形式元指令不衍生独立数量禁词；带数量的旧讨论要求仅保留整句原样兼容既有撤回契约。
        if (value.match(QUANTITY_PATTERN) !== null) invalid.add(value);
        continue;
      }
      invalid.add(value);
      // 时间或数量被改写时，旧值可能出现在另一个句式里。
      for (const match of value.matchAll(QUANTITY_PATTERN)) {
        const quantity = match[0];
        if (!current.includes(quantity) && standaloneQuantity(value, match.index, quantity)) invalid.add(quantity);
      }
    }
  }
  return [...invalid].filter((part) => !after.some((entry) => entry.text.includes(part)));
}

/** 讨论和决定按当前版本取值。只继承叙述方式时，不展开同条指令里的其他分句。 */
export function currentPremises(lines: readonly AuthorPremise[], lookup: (id: string) => StudioTopic, narrationOnly: boolean) {
  const byMessage = new Map<string, AuthorPremise>();
  let changed = false;
  for (const source of lines) {
    const message = lookup(source.topicId).messages.find((item) => item.id === source.messageId && item.role === "author");
    if (message === undefined) throw new StudioError("VERSION_CHANGED", "找不到前提所指的作者原话，请重新选择来源。");
    if (message.premiseEdit !== undefined || !isUnchangedDerivedPremise(source, message, narrationOnly)) changed = true;
    if (message.premiseEdit === null) continue;
    let text = message.premiseEdit ?? source.text;
    if (narrationOnly && message.premiseEdit !== undefined) {
      const clauses = narrationClauses({ ...source, text });
      if (clauses.length !== 1) continue;
      text = clauses[0]!.text;
    }
    const previous = byMessage.get(source.messageId);
    if (previous !== undefined && previous.text !== text) throw new StudioError("NEEDS_REVIEW", `同一前提存在两种写法，请在方向栏核对：${text}`);
    byMessage.set(source.messageId, { ...source, text });
  }
  return { premises: [...byMessage.values()], changed };
}

/** 明确引用原话的更正可以就地映射。其余改动由作者在对应前提上直接更正或撤回。 */
export function amendPremises(input: string, premises: readonly AuthorPremise[]) {
  const line = input.trim().replace(/[。.]$/u, "");
  const change = /^(?:请)?(?:更正[：:]\s*)?(?:把|将)?[“「]([^”」]+)[”」](?:改成|改为|换成)[“「]([^”」]+)[”」]$/u.exec(line)
    ?? /^(?:请)?(?:把|将|更正[：:]\s*)([^。；，、“”「」]+?)(?:改成|改为|换成)([^。；，、“”「」]+)$/u.exec(line);
  const drop = /^(?:请)?(?:撤回|取消|撤销)(?:前提)?[“「]([^”」]+)[”」]$/u.exec(line)
    ?? /^(?:请)?(?:撤回|撤销)(?:前提)?([^。；，“”「」]+)$/u.exec(line);
  if (change === null && drop === null) return null;
  const phrase = (change === null ? drop! : change)[1]!;
  const matching = premises.filter((item) => item.text.includes(phrase));
  if (matching.length !== 1 || matching[0]!.text.indexOf(phrase) !== matching[0]!.text.lastIndexOf(phrase)) {
    throw new StudioError("NEEDS_REVIEW", `无法唯一定位「${phrase}」，请到方向栏只修改对应前提。`);
  }
  const text = matching[0]!.text.replace(phrase, () => change === null ? "" : change[2]!);
  return premises.flatMap((source) => source !== matching[0] ? [source] : /[\p{L}\p{N}]/u.test(text) ? [{ ...source, text }] : []);
}

function stripFormatMetaDirectives(text: string): string {
  let stripped = false;
  const keptLines: string[] = [];
  for (const line of text.split("\n")) {
    if (line.trim() === "") {
      keptLines.push(line);
      continue;
    }
    const keptSentences: string[] = [];
    for (const rawSentence of line.split(/(?<=[。！？!?；;])/u)) {
      const trimmed = rawSentence.trim();
      if (trimmed === "") continue;
      if (isFormatMetaDirective(trimmed)) {
        stripped = true;
        continue;
      }
      const clauses = rawSentence.split(/(?<=[，,])/u);
      if (clauses.length === 1) {
        keptSentences.push(rawSentence);
        continue;
      }
      const keptClauses = clauses.filter((part) => {
        const clause = part.trim().replace(/[，,。！？!?；;\s]+$/u, "");
        if (clause === "") return false;
        if (isFormatMetaDirective(clause)) {
          stripped = true;
          return false;
        }
        return true;
      });
      if (keptClauses.length === 0) continue;
      if (keptClauses.length === clauses.length) {
        keptSentences.push(rawSentence);
        continue;
      }
      const ending = /[。！？!?；;]$/u.exec(trimmed)?.[0] ?? "。";
      const rebuilt = keptClauses.join("").trim().replace(/[，,]+$/u, ending);
      if (rebuilt !== "") keptSentences.push(rebuilt);
    }
    if (keptSentences.length > 0) keptLines.push(keptSentences.join("").trim());
  }
  return stripped ? keptLines.join("\n").trim() : text;
}

export function deriveInitialPremise(text: string): string {
  return stripFormatMetaDirectives(text);
}

export function deriveFollowupPremise(text: string): string {
  return stripFormatMetaDirectives(text)
    .split(/(?<=[。？！!?\n])/u)
    .map((part) => part.trim())
    .filter((part) => part !== "" && !/[？?]$/u.test(part) && !/^(?:请|给我|帮我|按|沿用|选择?|使用|再|让|写|直接|讨论|推演|改成|撤回|取消|撤销|更正|(?:把|将)?[“「].+[”」](?:改成|改为|换成))/u.test(part))
    .join("");
}

/** 仅当与原文一致，或等于首轮剥离元指令/追问提取陈述/续章提取人称的正常派生结果时，视为未改撤。 */
function isUnchangedDerivedPremise(source: AuthorPremise, message: StudioMessage, narrationOnly: boolean): boolean {
  if (source.text === message.text) return true;
  if (source.text.trim() === "") return false;
  if (source.text === deriveInitialPremise(message.text) || source.text === deriveFollowupPremise(message.text)) {
    return true;
  }
  return narrationOnly && narrationClauses({ topicId: source.topicId, messageId: message.id, text: message.text })
    .some((item) => item.text === source.text);
}

export function extendLine(task: StudioTaskInput, premises: readonly AuthorPremise[], topicId: string, messageId: string): readonly AuthorPremise[] {
  if (task.intent !== "discuss" && task.intent !== "draft") return premises;
  if (task.parents !== undefined || (task.intent === "draft" && (task.contextId !== undefined || task.decisions.length > 0))) return premises;
  // 首问就是作者设想；追问仅携带补充的陈述，不把追问、点选、纯输出形式元指令或助手的解释变成长效前提。
  const initial = task.messageId === undefined && task.decisions.length === 0 && task.contextId === undefined;
  const text = initial ? deriveInitialPremise(task.instruction) : deriveFollowupPremise(task.instruction);
  if (text.trim() === "" || premises.some((item) => item.text === text)) return premises;
  return [...premises, { topicId, messageId, text }];
}
