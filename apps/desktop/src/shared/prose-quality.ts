import {
  exactSpan,
  locateSpan,
  type ExactSpan,
  type FlatEndingKiller,
  type HookArchetype,
  type NarrativeRetentionDiagnosis,
  type OpeningSlowIssue,
  type PacingPhase,
  type ProseIssue,
  type ProseIssueKind,
} from "./studio-contract.js";

const limit = 12;
const cliches = new RegExp([
  "眼中闪过一丝", "眼底闪过一抹", "眼神中闪过", "嘴角勾起一抹", "嘴角扬起一抹", "嘴角扯出一抹", "露出一抹苦笑",
  "空气仿佛凝固", "空气仿佛在这一刻", "空气中弥漫着一股", "空气中弥漫着淡淡的", "时间仿佛静止", "时间仿佛凝固",
  "仿佛在诉说着", "仿佛要将他看穿", "仿佛过了一个世纪", "仿佛有一只无形的手", "如同一颗石子投入平静的湖面",
  "不由自主地", "不禁令人", "不易察觉的", "深吸一口气", "深吸了一口气", "倒吸一口凉气", "倒吸了一口凉气",
  "心中五味杂陈", "心中掀起惊涛骇浪", "心中掀起了惊涛骇浪", "心中不禁一凛", "心中升起一股", "心头猛地一颤",
  "三分凉薄", "七分漫不经心", "说不出的复杂", "带着几分戏谑", "低沉而富有磁性", "语气中带着一丝",
  "一股莫名的情绪", "一股暖流涌上心头", "一股寒意从脚底升起", "浑身如坠冰窟", "如遭雷击般", "瞳孔骤然收缩",
  "夜色如墨", "月光如水般", "宛如一幅画卷", "静得落针可闻", "死一般的寂静", "嘴角泛起一丝",
  "缓缓吐出一口浊气", "陷入了(?:一阵|短暂的|深深的)?沉默",
  "令人难以置信的是", "不可否认的是", "毫无疑问的是", "显而易见的是", "值得注意的是", "不可避免地",
  "在某种程度上", "在某种意义上", "带着一种难以言喻的", "一种难以言喻的",
  "发出一声(?:低沉的|轻蔑的|意味深长的)?冷笑", "投去(?:一个|一道)[^，。！？；,!?;\r\n]{1,8}?的目光", "报以一个[^，。！？；,!?;\r\n]{1,8}?的微笑",
].join("|"), "gu");

const habits = [
  /抿(?:了抿|紧了?|着)(?:嘴唇|双唇|唇瓣|唇|嘴)/gu,
  /(?:攥|握|捏)紧了?(?:拳头|双拳|拳)/gu,
  /(?:指节|骨节)(?:微微|捏得|攥得)?(?:发白|泛白)/gu,
  /拇指(?:把|将)?[^，。！？；,!?;\r\n]{0,10}?按(?:平|回去|了回去)/gu,
  /微微皱(?:了皱)?眉(?:头)?|眉头(?:微蹙|微皱|轻蹙)|皱了皱眉(?:头)?/gu,
  /(?:眼神|眸色|目光|眸光)(?:一沉|一暗|暗了下来|沉了下来)/gu,
  /(?:轻轻|低低|无声)(?:地)?叹了?(?:一口|口)气|叹了口气/gu,
];

const contrast = /不是(?:(?!不是)[^。！？；!?;\r\n]){1,48}?而是(?:(?!不是)[^，。！？；,!?;\r\n]){1,32}/gu;
const template = /在?这一刻[，, ]?[他她我]终于(?:明白|意识到|懂得)|不仅(?:(?!不仅|而且)[^。！？；!?;\r\n]){1,48}而且(?:(?!不仅|而且)[^。！？；!?;\r\n]){1,48}更[^，。！？；,!?;\r\n]{1,24}/gu;
const explanation = /(?:[他她我](?:明白[^。！？；!?;\r\n]{1,32}?已经|清楚地知道|终于意识到)|心里十分难过|心中满是愤怒|心中涌起一股|这说明[^。！？；!?;\r\n]{1,32}?已经)[^，。！？；,!?;\r\n]{0,40}/gu;
const moral = /命运的齿轮(?:已经|开始|悄然|悄然开始)转动|一切才刚刚开始|真正的考验才刚刚开始|这(?:仅仅|不过)是(?:开始|序幕)|或许这就是|总而言之[，,]?|归根结底[，,]?|综上所述[，,]?|在?这一刻[，, ]?[他她我]终于(?:明白|意识到|懂得)|无论如何[，,]?[他她我]知道未来的路还很长|从这一刻起[，,]?一切都不同了|一场(?:更大的)?风暴(?:正在|即将)(?:酝酿|袭来|降临)/gu;
const flatTelling = new RegExp([
  "(?:[他她我]|心里|心中|内心)?(?:非常|特别|极其|格外|异常|无比|很是|相当)(?:的|地)?(?:生气|愤怒|恼火|伤心|难过|悲伤|痛苦|害怕|恐惧|紧张|慌张|焦虑|绝望|沮丧|失望|震惊|惊讶|激动|高兴|开心|兴奋|尴尬|委屈|后悔)",
  "感到(?:一阵|一种|无比|十分|非常|特别|极其)?(?:愤怒|生气|悲伤|难过|害怕|恐惧|绝望|紧张|焦虑|震惊|委屈|羞愧|迷茫|无助)",
  "(?:两人|双方|[他她我]们)(?:激烈地?|大|狠狠地?)?(?:争吵|吵|厮杀|搏斗|打斗|纠缠|争执|辩论)了(?:一番|一架|一顿|一阵|许久|半天)",
  "(?:经过|历经)了?(?:一番|一场)(?:激烈的|艰苦的|漫长的|残酷的)?(?:打斗|厮杀|搏斗|争吵|较量|苦战|恶战)",
].join("|"), "gu");

const feedback: Record<ProseIssueKind, Pick<ProseIssue, "message" | "suggestion">> = {
  tail_moralizing: { message: "章末在替读者总结。", suggestion: "试着停在人物最后的选择，或留下一件有了变化的东西。" },
  structural_template: { message: "句式像在替人物归纳道理。", suggestion: "留下最有力的一层，把转折写成当场发生的事。" },
  explain_over_action: { message: "动作或对白后又解释了一遍。", suggestion: "试删这句解释，让动作、停顿和对白留下潜台词。" },
  action_repetition: { message: "本章已出现过相似的小动作。", suggestion: "换成贴合当下物件、只有这个人物会做的动作。" },
  cliche_phrase: { message: "这处表达较常见。", suggestion: "换成视点人物此刻能看见、听见或触到的细节。" },
  flat_telling: { message: "用抽象词直接交代了情绪或过程。", suggestion: "试着用「化平为奇」改成具体动作、器物细节或带潜台词的短句。" },
};

// KMP 保留重叠命中。按 UTF-16 码元等长遮盖，每处最多写一次，模板也不能跨过必留句。
function maskKeep(body: string, visible: string, keep: string): string {
  if (keep.length > body.length) return visible;
  const prefix = new Uint32Array(keep.length);
  for (let i = 1, j = 0; i < keep.length; i++) {
    while (j && keep[i] !== keep[j]) j = prefix[j - 1]!;
    if (keep[i] === keep[j]) j++;
    prefix[i] = j;
  }
  const parts: string[] = [];
  let start = 0;
  let end = 0;
  for (let i = 0, j = 0; i < body.length; i++) {
    while (j && body[i] !== keep[j]) j = prefix[j - 1]!;
    if (body[i] === keep[j]) j++;
    if (j !== keep.length) continue;
    const from = i + 1 - j;
    if (from > end) {
      parts.push("\n".repeat(end - start), visible.slice(end, from));
      start = from;
    }
    end = i + 1;
    j = prefix[j - 1]!;
  }
  return end === 0 ? visible : parts.join("") + "\n".repeat(end - start) + visible.slice(end);
}

const noteLine = /^[^\S\r\n\u2028\u2029]*%%[^\r\n\u2028\u2029]*(?:\r\n|[\r\n\u2028\u2029])?/u;
const noteLines = new RegExp(noteLine, "gmu");
const trailingBreak = /(?:\r\n|[\r\n\u2028\u2029])$/u;

export function* publicProseLines(body: string) {
  for (const match of body.matchAll(/[^\r\n\u2028\u2029]+/gu)) {
    if (!noteLine.test(match[0])) yield match;
  }
}

// 体检和返修定位只用连续的公开邻文，保留原稿的 UTF-16 坐标。
export function createProseSpanBuilder(body: string) {
  const noteRanges = Array.from(body.matchAll(noteLines), (match) => ({
    from: match.index, to: match.index + match[0].length,
  }));
  let next = 0;
  return (from: number, to: number): ExactSpan | null => {
    // 同一条规则的命中按原文顺序推进，换规则时可能回到前文。
    if (next > 0 && noteRanges[next - 1]!.to > from) next = 0;
    while (next < noteRanges.length && noteRanges[next]!.to <= from) next++;
    if (next < noteRanges.length && noteRanges[next]!.from < to) return null;
    const span = exactSpan(body, from, to);
    if (!noteRanges.length) return span;
    const prefixStart = Math.max(from - span.prefix.length, noteRanges[next - 1]?.to ?? 0);
    const suffixEnd = Math.min(to + span.suffix.length, noteRanges[next]?.from ?? body.length);
    return {
      ...span,
      prefix: body.slice(prefixStart, from).replace(/^[\udc00-\udfff]/u, ""),
      suffix: body.slice(to, suffixEnd).replace(/[\ud800-\udbff]$/u, ""),
    };
  };
}

const DIALOGUE_QUOTE_PAIRS = [["“", "”"], ["「", "」"]] as const;

/** 判断命中区间是否完整落在短中文对白引号 “[^”\n]{1,60}” 或 「[^」\n]{1,60}」 内，避免误报人物台词。 */
function isInsideShortDialogueQuote(source: string, from: number, to: number): boolean {
  for (const [openMark, closeMark] of DIALOGUE_QUOTE_PAIRS) {
    let open = -1;
    const leftBound = Math.max(0, from - 122);
    for (let i = from - 1; i >= leftBound; i -= 1) {
      const ch = source[i];
      if (ch === "\n" || ch === closeMark) break;
      if (ch === openMark) {
        open = i;
        break;
      }
    }
    if (open === -1) continue;
    let close = -1;
    const rightBound = Math.min(source.length, open + 124);
    for (let i = to; i < rightBound; i += 1) {
      const ch = source[i];
      if (ch === "\n" || ch === openMark) break;
      if (ch === closeMark) {
        close = i;
        break;
      }
    }
    if (close === -1) continue;
    const inner = source.slice(open + 1, close);
    if (inner.includes("\n") || inner.includes(closeMark)) continue;
    const len = Array.from(inner).length;
    if (len >= 1 && len <= 60) return true;
  }
  return false;
}

export function analyzeProseQuality(body: string, options?: { readonly keep?: string }): readonly ProseIssue[] {
  const proseSpan = createProseSpanBuilder(body);
  // 仅在分析副本上按码元等长换行，避免规则穿过批注，同时保留原稿的 CRLF 坐标。
  const publicBody = body.replace(noteLines, (line) => "\n".repeat(line.length)).replace(/[\r\u2028\u2029]/gu, "\n");
  const end = publicBody.trimEnd().length;
  if (!end) return [];
  const last = publicBody.lastIndexOf("\n", end - 1) + 1;
  const source = options?.keep ? maskKeep(body, publicBody, options.keep) : publicBody;
  const spans = new Map<ProseIssueKind, ExactSpan[]>();

  function scan(kind: ProseIssueKind, pattern: RegExp, skip = 0, min = 1, offset = 0) {
    const matches = source.slice(offset).matchAll(pattern);
    let count = 0;
    // 先按邻文淘汰重句，避免一串无法定位的重复模板占满名额。
    const unique = new Map<string, ExactSpan | null>();
    for (const match of matches) {
      const from = offset + match.index;
      if (
        (pattern === contrast || pattern === template || pattern === moral || pattern === cliches || pattern === flatTelling) &&
        isInsideShortDialogueQuote(source, from, from + match[0].length)
      ) continue;
      if (++count <= skip) continue;
      if (kind === "explain_over_action") {
        const before = source.slice(Math.max(0, from - 96), from);
        if (!/\p{L}/u.test(before) || !/[。！？!?，,；;”」』\n]/u.test(before)) continue;
      }
      const span = proseSpan(from, from + match[0].length);
      if (!span) continue;
      // 批注前的换行不能用来区分文末未换行的同一句，定位时仍保留原始邻文。
      const suffix = trailingBreak.test(span.suffix) && noteLine.test(body.slice(span.to + span.suffix.length))
        ? span.suffix.replace(trailingBreak, "") : span.suffix;
      const anchor = span.prefix + "\0" + span.quote + "\0" + suffix;
      unique.set(anchor, unique.has(anchor) ? null : span);
    }
    if (count < min) return;
    const hits: ExactSpan[] = [];
    const repeats: ExactSpan[] = [];
    const phrases = new Set<string>();
    for (const span of unique.values()) {
      if (!span) continue;
      if (phrases.has(span.quote)) {
        if (repeats.length < limit) repeats.push(span);
        continue;
      }
      phrases.add(span.quote);
      hits.push(span);
      if (hits.length === limit) break;
    }
    if (hits.length) spans.set(kind, [...(spans.get(kind) ?? []), ...hits, ...repeats]);
  }

  scan("tail_moralizing", moral, 0, 1, last);
  scan("structural_template", template);
  scan("structural_template", contrast, 1, 3);
  scan("explain_over_action", explanation);
  for (const pattern of habits) scan("action_repetition", pattern, 1);
  scan("cliche_phrase", cliches);
  scan("flat_telling", flatTelling);

  // 每类优先留一处，余位优先给收尾和结构问题。全稿唯一性检查只用于有界的候选集。
  const issues: ProseIssue[] = [];
  for (const quota of [1, limit]) {
    for (const [kind, candidates] of spans) {
      let added = 0;
      while (candidates.length && added < quota && issues.length < limit) {
        const span = candidates.shift()!;
        if (issues.some((item) => span.from < item.span.to && span.to > item.span.from) || !locateSpan(body, span, true)) continue;
        issues.push({ id: kind + ":" + span.from, kind, ...feedback[kind], span });
        added++;
      }
    }
  }
  return issues.sort((a, b) => a.span.from - b.span.from);
}

const CN_DIGITS: Record<string, number> = {
  零: 0, 〇: 0, 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9,
};
const CN_SMALL_UNITS: Record<string, number> = { 十: 10, 百: 100, 千: 1000 };
const CN_BIG_UNITS: Record<string, number> = { 万: 10_000, 亿: 100_000_000 };

// 按文本顺序同步提取阿拉伯数字与中文数字词，排除紧跟在数字/半/几后的单位“两”（如“十二两”“12两”）。
const NUMBER_TOKEN_RE =
  /[+-]?[\d０-９]+(?:[.．][\d０-９]+)?[%％]?|(?<![\d０-９零〇一二两三四五六七八九十百千万亿半几])两(?=[百千万亿])(?:[零〇一二三四五六七八九十百千万亿]|(?<=[零〇百千万亿])两(?=[百千万亿]))*|[零〇一二三四五六七八九十](?:[零〇一二三四五六七八九十百千万亿]|(?<=[零〇百千万亿])两(?=[百千万亿]))*|(?<![\d０-９零〇一二两三四五六七八九十百千万亿半几])两/gu;

function normalizeArabicNumber(token: string): string {
  const ascii = token
    .replace(/[０-９]/gu, (ch) => String.fromCharCode(ch.charCodeAt(0) - 0xfee0))
    .replace(/．/gu, ".")
    .replace(/％/gu, "%");
  const match = /^([+-]?)(\d+(?:\.\d+)?)(%?)$/u.exec(ascii);
  if (!match) return ascii;
  const [, sign, num, pct] = match;
  const normalized = num!.replace(/^0+(?=\d)/u, "");
  return `${sign === "+" ? "" : sign}${normalized}${pct}`;
}

function parseChineseNumber(token: string): string {
  if (!/[十百千万亿]/u.test(token)) {
    return Array.from(token, (ch) => String(CN_DIGITS[ch] ?? ch)).join("").replace(/^0+(?=\d)/u, "");
  }
  let total = 0;
  let section = 0;
  let current = 0;
  let hasCurrent = false;
  let lastUnit = 0;
  let sawZero = false;
  for (const ch of token) {
    if (ch in CN_DIGITS) {
      const digit = CN_DIGITS[ch]!;
      if (digit === 0) {
        sawZero = true;
        current = 0;
        hasCurrent = false;
      } else {
        current = hasCurrent ? current * 10 + digit : digit;
        hasCurrent = true;
      }
    } else if (ch in CN_SMALL_UNITS) {
      const unit = CN_SMALL_UNITS[ch]!;
      section += (hasCurrent ? current : 1) * unit;
      current = 0;
      hasCurrent = false;
      lastUnit = unit;
      sawZero = false;
    } else if (ch in CN_BIG_UNITS) {
      const unit = CN_BIG_UNITS[ch]!;
      section += current;
      total += (section === 0 && !hasCurrent ? 1 : section) * unit;
      section = 0;
      current = 0;
      hasCurrent = false;
      lastUnit = unit;
      sawZero = false;
    }
  }
  if (hasCurrent && !sawZero && current < 10 && lastUnit >= 100) {
    section += current * (lastUnit / 10);
  } else {
    section += current;
  }
  return String(total + section);
}

// 过滤汉语模糊量词、副词与惯用语中的“一/两”，避免“一群人→众人”“看了一眼→瞥去”等误报数字变动；保留“一点五/一点钟”等真实数值与时间。
const FUZZY_CHINESE_QUANTIFIER_RE =
  /(?<![\d０-９零〇一二两三四五六七八九十百千万亿])(?:一(?:口气|[大小]?(?:群|片|堆|团|块|把|口)|些|阵子?|丝|番|点(?![零〇一二三四五六七八九钟])|场|下子?|抹|股|缕|道|声|眼|脸|身|瞬间|时间|时|直|切|般|起|边|旁|侧|样|种|味|向|再|度|带|会儿?|刹那|眨眼|转眼|双|对|串|排|列|伙|众|帮)|两(?:下|声|眼|口|旁|侧|边|手|脚|肩|颊|眉|鬓))/gu;

function normalizedNumbers(text: string): string {
  const cleaned = text.replace(FUZZY_CHINESE_QUANTIFIER_RE, " ");
  const matches = cleaned.match(NUMBER_TOKEN_RE);
  if (!matches) return "";
  return matches.map((token) => (/^[+-]?[\d０-９]/u.test(token) ? normalizeArabicNumber(token) : parseChineseNumber(token))).join("|");
}

const NON_NEGATION_PHRASES_RE =
  /不易察觉|不由自主|不由得|不禁|不知不觉|不料|不妨|不至于|不仅|不但|不管|不论|不免|不愧|怪不得|无不|莫不|没事|没关系|毫无疑问/gu;
const A_NOT_A_RE = /(?![不没])(\p{Script=Han})[不没]\1/gu;
const NEGATION_RE = /并非|没有|没|未曾|未|不|别|勿|莫/gu;

function countNegations(text: string): number {
  const cleaned = text.replace(NON_NEGATION_PHRASES_RE, " ").replace(A_NOT_A_RE, " ");
  return cleaned.match(NEGATION_RE)?.length ?? 0;
}

export function verifyReplacementSafety(originalSpanText: string, replacement: string, keep?: string):
  { readonly ok: true; readonly warnings: readonly string[] } | { readonly ok: false; readonly reason: string } {
  if (!replacement.trim() || replacement.includes("[[删除选区]]")) {
    return { ok: false, reason: "微创润色不允许把原选区替换为纯空白或删除标记。" };
  }
  if (keep && originalSpanText.includes(keep) && !replacement.includes(keep)) {
    return { ok: false, reason: "替换结果遗漏了必留原句。" };
  }
  const warnings: string[] = [];
  const origTrim = originalSpanText.trim();
  const repTrim = replacement.trim();
  for (const [open, close] of DIALOGUE_QUOTE_PAIRS) {
    if (origTrim.length >= 2 && origTrim.startsWith(open) && origTrim.endsWith(close) &&
        !(repTrim.startsWith(open) && repTrim.endsWith(close))) {
      warnings.push("原选区的对白引号被移除，请确认标点结构。");
      break;
    }
  }
  if (normalizedNumbers(originalSpanText) !== normalizedNumbers(replacement)) {
    warnings.push("数字有变化，请核对数量、时间和代价。");
  }
  // 用否定奇偶极性而非绝对次数对比，消除“没有不答应→答应了”等双重否定误报，同时拦住单重极性反转。
  if (countNegations(originalSpanText) % 2 !== countNegations(replacement) % 2) {
    warnings.push("否定词有变化，请确认原意是否被反转。");
  }
  return { ok: true, warnings };
}

const MAX_TAIL_SPAN_U16 = 420;
const MAX_OPENING_SPAN_U16 = 520;

const HOOK_ARCHETYPE_LABELS: Record<HookArchetype, string> = {
  suspense_question: "悬念未决",
  imminent_crisis: "危机降临",
  cognitive_reversal: "认知颠覆",
  temptation_secret: "利益诱惑",
  identity_glimpse: "底牌半露",
};

const HOOK_PATTERNS: readonly { readonly archetype: HookArchetype; readonly pattern: RegExp; readonly weight: number }[] = [
  {
    archetype: "imminent_crisis",
    weight: 90,
    pattern: /(?:突然|忽然|猛地|骤然|就在这时|话音未落|下一秒|刹那间)[^。！？!?]{0,30}(?:破门|撞开|踹开|枪响|刀光|匕首|黑影|脚步声|警报|爆炸|塌陷|冷笑|厉喝|扣下扳机|抵住|掐住|包围|堵死|断电|黑屏|熄灭|封盘)|(?:门外|身后|窗外|暗处|头顶|走廊尽头|楼梯口)[^。！？!?]{0,24}(?:传来|响起|浮现|站着|逼近|踹开|敲门声|撬锁)|(?:啪地|骤然|瞬间)(?:断电|黑屏|熄灭)|(?:陌生号码|匿名号码|未知号码|匿名短信|陌生短信)[^。！？!?]{0,28}(?:发来|弹出|响起|写着|短信|消息|来电)|[“「][^”」\n]{0,24}(?:别回家|不要回家|别回来|别开门|快跑|快逃|别回头|别相信|有人盯上|出事了)[^”」\n]{0,12}[”」]|紧急插播|倒计时[^。！？!?]{0,14}(?:归零|只剩|最后一秒)|来不及了|逃不掉|死局|绝境|杀机/u,
  },
  {
    archetype: "cognitive_reversal",
    weight: 88,
    pattern: /(?:根本|压根|从来)(?:不是|没有|就没)|(?:早就|早已|明明已经|十年前就|三十年前就|已经死了)[^。！？!?]{0,22}(?:怎么会|为何|竟然|居然|却|活生生)|(?<![究毕])(?:竟然|居然|竟)是[^，。！？!?]{1,16}[！!。]|错得离谱|从头到尾都是(?:骗局|圈套)|局中局|内鬼竟是|凶手(?:根本)?不是/u,
  },
  {
    archetype: "temptation_secret",
    weight: 84,
    pattern: /(?:账本|密信|名单|遗嘱|藏宝图|地图|密钥|保险箱|暗格|悬赏|筹码|契约|底价|遗产|秘境)[^。！？!?]{0,24}(?:打开|摊开|递过来|推过来|亮出|写着|赫然|条件|代价|翻倍|归你)|[“「][^”」\n]{0,32}(?:敢不敢赌|做笔交易|开个价|想要真相|想知道[^”」\n]{1,12}下落|跟我走一趟|分你一半)[^”」\n]{0,16}[”」]/u,
  },
  {
    archetype: "identity_glimpse",
    weight: 85,
    pattern: /(?:袖口|领口|面具|斗篷|纱布|手套|印章|腰牌|铭牌|玉佩|旧照片|身份证|档案袋|瞳孔|伤疤|胎记|表壳|表盖|机芯|铜片|夹层|底座|背面|内侧)[^。！？!?]{0,26}(?:露出|滑落|刻着|刻的是|印着|写着|显出|真名|姓氏|编号|徽记|一模一样)|赫然(?:写着|刻着|印着|盖着)[^。！？!?]{1,20}|(?:实控人|幕后[^，。！？!?\n]{1,8}|真名|凶手|买家|真正主人)(?:正是|竟是|赫然是|——)|(?:座位|位置|原地)已经空了|人已经不在(?:了)?|早已没了踪影|(?:真实身份|真正的名字|隐藏的底牌)/u,
  },
  {
    archetype: "suspense_question",
    weight: 80,
    pattern: /(?:究竟是谁|到底是谁|究竟藏着什么|到底是什么|为什么会|怎么可能|去还是不去|签还是不签|救还是不救|门后站着的|电话那头)[^。]*[？?…—][”」』]?\s*$|[“「][^”」\n]{2,48}(?:[？?][！!]|[！!][？?])[”」]|[？?][”」』]?\s*$|(?:——|……)[”」』]?\s*$/u,
  },
];

const ENDING_TWIST_GUARD_RE = /(?:却|突然|忽然|猛地|骤然|不料|殊不知|谁知|然而|就在这时|敲门|惊醒|警报|异响|[？?][”」』]?\s*$)/u;
const SLEEP_REST_KILLER_RE =
  /(?:沉沉|安稳地?|迷迷糊糊地?|倒头|闭上眼(?:睛)?|躺在床上|钻进被窝|吹灭(?:了)?(?:油灯|蜡烛)|关灯|熄了?灯)[^。！？!?\n]{0,18}(?:睡去|睡着了|入睡|进入了?梦乡|睡熟了|歇息了)|(?:洗漱|收拾)(?:一番|妥当|完毕)?[^。！？!?\n]{0,14}(?:上床|休息|睡下|躺下|睡去|歇息)|各自(?:散去|回房|回家)(?:休息|歇息|睡了)?[。…！!]?\s*$/u;
const SCENIC_FADE_KILLER_RE =
  /(?:夜色|月光|月色|夕阳|残阳|暮色|星光|晨光|阳光|秋风|寒风|夜风|细雨|大雪|雾气|江水)[^。！？!?\n]{0,26}(?:笼罩着[^。！？!?\n]{0,10}|洒在[^。！？!?\n]{0,12}|倾洒|渐深|沉沉|如水|如墨|渐渐散去|渐渐停了|归于平静|恢复了平静|一片寂静|万籁俱寂)[。…]*\s*$/u;
const SUMMARY_CLOSURE_KILLER_RE =
  /命运的齿轮(?:已经|开始|悄然|悄然开始)转动|一切才刚刚开始|真正的考验才刚刚开始|这(?:仅仅|不过)是(?:开始|序幕)|总而言之[，,]?|归根结底[，,]?|综上所述[，,]?|在?这一刻[，, ]?[他她我]终于(?:明白|意识到|懂得)|无论如何[，,]?[他她我]知道未来的路还很长|从这一刻起[，,]?一切都不同了|一场(?:更大的)?风暴(?:正在|即将)(?:酝酿|袭来|降临)|(?:一切|事情|风波|危机)(?:总算|终于)(?:告一段落|尘埃落定|结束了|平息了|解决了)|长长地?(?:松|舒)了一口气[，,]?(?:心想|觉得)?[^。！？!?\n]{0,18}(?:安全了|结束了|没事了|告一段落)/u;
const MODERATE_HOOK_SIGNAL_RE =
  /(?:却在此时|却发现|不对劲|反常|秘密|交易|筹码|期限|倒计时|威胁|警告|盯住|攥紧|按住刀|扣住|脚步声|敲门|一模一样|空转|纹丝不动|还是没动|卡死|半截|血迹|指印|不翼而飞|消失不见|[？?])/u;

const WAKEUP_MIRROR_OPENING_RE =
  /(?:缓缓|迷迷糊糊地?|猛地|艰难地)?(?:睁开(?:了)?(?:双眼|眼睛|眼皮)|从睡梦中醒来|从床上坐起|头痛欲裂地醒来)[\s\S]{0,150}?(?:镜子|铜镜|水面倒影|洗手台|打量着自己|陌生的(?:脸|面孔|房间|天花板|身体)|记忆如潮水|前世的记忆|穿越了|重生了)|(?:看着|望着|盯着)(?:镜子|铜镜)(?:里|中)(?:那张|自己)[^。！？!?]{0,24}(?:陌生|年轻|苍白)?的?(?:脸|面容|模样)/u;
const WORLDBUILDING_TERM_RE =
  /这片(?:大陆|天地|世界)|这个(?:世界|时代|国度|纪元)|自古以来|相传(?:在)?(?:千年前|万年前|上古|太古)|距今已有(?:数百年|数千年|上万年)|分为[^。！？!?]{1,28}(?:境界|等级|阶层|帝国|王朝|宗门|阵营)|修炼体系|帝国历|新历\d+年|王朝末年|天下大势/gu;
const STATIC_SCENERY_TERM_RE =
  /阳光明媚|万里无云|微风拂面|鸟语花香|青山绿水|郁郁葱葱|炊烟袅袅|连绵起伏|波光粼粼|秋高气爽|骄阳似火|白雪皑皑|古色古香|高耸入云|夕阳西下|晨曦微露|薄雾笼罩|枝繁叶茂|绿树成荫|柔和的阳光|蔚蓝的天空/gu;
const OPENING_CONFLICT_SIGNAL_RE =
  /(?:血|伤|刀|枪|尸|死|逃|欠|赌|谎|毒|偷|抓|砸|警报|账|退票|滚|救命|冷汗|发抖|反常|不对劲|倒计时|限期|抵住|掐住|破门|撞开|[“「][^”」\n]{1,80}[”」])/u;

const SUPPRESS_PHASE_RE =
  /受辱|惨败|重伤|吐血|被捕|停职|驱逐|栽赃|污蔑|威逼|走投无路|憋屈|咬牙忍|退让|失手|绝境|被迫|赔偿|欠下|败退|搜捕|围困|险境|劣势|夺走|撕毁|查封|拘留|负伤/gu;
const PAYOFF_PHASE_RE =
  /反杀|反击|揭穿|拆穿|铁证|当场怔住|哑口无言|逆转|翻盘|突破|晋升|到手|兑现|拍案而起|反将一军|伏法|认罪|赢下|破局|迎刃而解|大获全胜|掌控主动|面如死灰|跪倒/gu;

interface PublicParagraph {
  readonly from: number;
  readonly to: number;
  readonly text: string;
}

function clampSurrogateStart(body: string, index: number): number {
  const code = body.charCodeAt(index);
  return code >= 0xdc00 && code <= 0xdfff && index < body.length ? index + 1 : index;
}

function clampSurrogateEnd(body: string, index: number): number {
  const code = body.charCodeAt(index - 1);
  return code >= 0xd800 && code <= 0xdbff && index > 0 ? index - 1 : index;
}

function buildRetentionSpan(
  body: string,
  proseSpan: ReturnType<typeof createProseSpanBuilder>,
  paragraphs: readonly PublicParagraph[],
  mode: "opening" | "tail",
  maxLen: number,
): ExactSpan | null {
  if (paragraphs.length === 0) return null;
  const tryRange = (from: number, to: number): ExactSpan | null => {
    if (to <= from || to - from > maxLen) return null;
    const slice = body.slice(from, to);
    if (!slice.trim() || slice.includes("\r")) return null;
    const candidate = proseSpan(from, to);
    if (!candidate) return null;
    return locateSpan(body, candidate, true) !== null ? candidate : null;
  };

  if (mode === "tail") {
    const last = paragraphs[paragraphs.length - 1]!;
    if (paragraphs.length >= 2) {
      const prev = paragraphs[paragraphs.length - 2]!;
      const merged = tryRange(prev.from, last.to);
      if (merged !== null) return merged;
    }
    const wholeLast = tryRange(last.from, last.to);
    if (wholeLast !== null) return wholeLast;
    let start = clampSurrogateStart(body, Math.max(last.from, last.to - maxLen));
    const sub = body.slice(start, last.to);
    const punct = /[。！？!?；;\n]/u.exec(sub);
    if (punct && punct.index + 1 < sub.length - 8) {
      start = clampSurrogateStart(body, start + punct.index + 1);
    }
    return tryRange(start, last.to);
  }

  const first = paragraphs[0]!;
  for (const count of [3, 2]) {
    if (paragraphs.length >= count) {
      const endPara = paragraphs[count - 1]!;
      const merged = tryRange(first.from, endPara.to);
      if (merged !== null) return merged;
    }
  }
  const wholeFirst = tryRange(first.from, first.to);
  if (wholeFirst !== null) return wholeFirst;
  let end = clampSurrogateEnd(body, Math.min(first.to, first.from + maxLen));
  const sub = body.slice(first.from, end);
  let lastPunctEnd = -1;
  for (const m of sub.matchAll(/[。！？!?；;][”」』]?/gu)) {
    if (m.index + m[0].length >= 12) lastPunctEnd = m.index + m[0].length;
  }
  if (lastPunctEnd > 0) end = clampSurrogateEnd(body, first.from + lastPunctEnd);
  return tryRange(first.from, end);
}

/**
 * <0.4ms 纯本机离线追读留存与叙事张力诊断：
 * 自动隔离所有 %% 私密批注行，仅扫描公开首尾窗口与后半章张力极性，所有非空 ExactSpan 均通过 locateSpan 唯一定位校验。
 */
export function analyzeNarrativeRetention(
  body: string,
  options?: { readonly isOpeningChapter?: boolean },
): NarrativeRetentionDiagnosis {
  const proseSpan = createProseSpanBuilder(body);
  const paragraphs: PublicParagraph[] = [];
  for (const match of publicProseLines(body)) {
    const rawLine = match[0];
    const trimmed = rawLine.trim();
    if (!trimmed) continue;
    const lead = rawLine.length - rawLine.trimStart().length;
    const from = match.index + lead;
    const to = from + trimmed.length;
    paragraphs.push({ from, to, text: trimmed });
  }

  if (paragraphs.length === 0) {
    return {
      hook: {
        tier: "flat",
        score: 0,
        killer: "low_tension_flat",
        label: "平淡收尾 · 缺少钩子",
        advice: "章末缺少未决悬念或下一步压力，建议抛出新变数、代价或两难选择。",
        tailSpan: null,
      },
      opening: {
        tier: "steady",
        label: "暂无公开开篇",
        advice: "写下首段现场动作或冲突后即可诊断开篇抓手。",
        openingSpan: null,
      },
      pacingPhase: "transition",
    };
  }

  const tailSpan = buildRetentionSpan(body, proseSpan, paragraphs, "tail", MAX_TAIL_SPAN_U16);
  const openingSpan = buildRetentionSpan(body, proseSpan, paragraphs, "opening", MAX_OPENING_SPAN_U16);

  // 提取首 520 码元、尾 600 码元及后半章 ~1200 码元的纯公开文本切片
  let openText = "";
  for (let i = 0; i < paragraphs.length && openText.length < MAX_OPENING_SPAN_U16; i += 1) {
    openText += (openText ? "\n" : "") + paragraphs[i]!.text;
  }
  openText = openText.slice(0, MAX_OPENING_SPAN_U16);

  const tailParts: string[] = [];
  let tailLen = 0;
  for (let i = paragraphs.length - 1; i >= 0 && tailLen < 600; i -= 1) {
    tailParts.unshift(paragraphs[i]!.text);
    tailLen += paragraphs[i]!.text.length + 1;
  }
  const tailText = tailParts.join("\n").slice(-600);
  const lastParaText = paragraphs[paragraphs.length - 1]!.text;
  const veryEndText = tailText.slice(-220);

  const phaseParts: string[] = [];
  let phaseLen = 0;
  for (let i = paragraphs.length - 1; i >= 0 && phaseLen < 1200; i -= 1) {
    phaseParts.unshift(paragraphs[i]!.text);
    phaseLen += paragraphs[i]!.text.length + 1;
  }
  const phaseWindow = phaseParts.join("\n");

  // 1. 章末诊断：五大钩子母型 vs 四大平收杀手
  const endClause = lastParaText.slice(-90);
  const hasEndingTwist = ENDING_TWIST_GUARD_RE.test(endClause);

  let detectedKiller: Exclude<FlatEndingKiller, "low_tension_flat"> | undefined;
  if (SUMMARY_CLOSURE_KILLER_RE.test(veryEndText) && !/[？?][”」』]?\s*$/u.test(endClause)) {
    detectedKiller = "summary_closure";
  } else if (SLEEP_REST_KILLER_RE.test(veryEndText) && !hasEndingTwist) {
    detectedKiller = "sleep_rest";
  } else if (SCENIC_FADE_KILLER_RE.test(endClause) && !hasEndingTwist) {
    detectedKiller = "scenic_fade";
  }

  let bestArchetype: HookArchetype | undefined;
  let bestWeight = 0;
  if (detectedKiller === undefined) {
    for (const entry of HOOK_PATTERNS) {
      if (entry.pattern.test(veryEndText)) {
        if (entry.weight > bestWeight) {
          bestWeight = entry.weight;
          bestArchetype = entry.archetype;
        }
      } else if (entry.archetype !== "suspense_question" && entry.pattern.test(tailText)) {
        const discounted = entry.weight - 18;
        if (discounted > bestWeight) {
          bestWeight = discounted;
          bestArchetype = entry.archetype;
        }
      }
    }
  }

  let hook: NarrativeRetentionDiagnosis["hook"];
  if (detectedKiller !== undefined) {
    const killerMeta: Record<Exclude<FlatEndingKiller, "low_tension_flat">, { score: number; label: string; advice: string }> = {
      sleep_rest: {
        score: 22,
        label: "平淡收尾 · 入睡散场",
        advice: "章末落在休息散场容易泄掉追读欲，建议停在睡前发现的异常或未决抉择。",
      },
      scenic_fade: {
        score: 26,
        label: "平淡收尾 · 空景淡出",
        advice: "纯写景收尾缺少戏剧抓手，建议让最后一个镜头落回人物动作或反常细节。",
      },
      summary_closure: {
        score: 20,
        label: "平淡收尾 · 总结泄气",
        advice: "替读者总结或事毕松气会切断悬念，建议删去总结，停在局势新变化处。",
      },
    };
    const meta = killerMeta[detectedKiller];
    hook = {
      tier: "flat",
      score: meta.score,
      killer: detectedKiller,
      label: meta.label,
      advice: meta.advice,
      tailSpan,
    };
  } else if (bestArchetype !== undefined && bestWeight >= 78) {
    hook = {
      tier: "strong",
      score: bestWeight,
      archetype: bestArchetype,
      label: `强钩子 · ${HOOK_ARCHETYPE_LABELS[bestArchetype]}`,
      advice: "章末悬念张力充足，读者追读预期明确。",
      tailSpan,
    };
  } else if (bestArchetype !== undefined || MODERATE_HOOK_SIGNAL_RE.test(veryEndText)) {
    hook = {
      tier: "moderate",
      score: bestArchetype !== undefined ? Math.max(58, bestWeight) : 60,
      ...(bestArchetype === undefined ? {} : { archetype: bestArchetype }),
      label: bestArchetype !== undefined ? `钩子 · ${HOOK_ARCHETYPE_LABELS[bestArchetype]}` : "过渡收束",
      advice: "章末有一定推进余味，也可按需进一步压紧悬念。",
      tailSpan,
    };
  } else {
    hook = {
      tier: "flat",
      score: 32,
      killer: "low_tension_flat",
      label: "平淡收尾 · 缺少钩子",
      advice: "章末缺少未决悬念或下一步压力，建议抛出新变数、代价或两难选择。",
      tailSpan,
    };
  }

  // 2. 开篇诊断：三大慢热症结 vs 现场抓人
  const checkSlowOpening = options?.isOpeningChapter !== false;
  const leadWindow = openText.slice(0, 280);
  const hasEarlyDialogue = /[“「][^”」\n]{1,100}[”」]/u.test(leadWindow);
  const hasEarlyConflict = OPENING_CONFLICT_SIGNAL_RE.test(leadWindow);
  const worldHits = openText.match(WORLDBUILDING_TERM_RE)?.length ?? 0;
  const sceneryHits = leadWindow.match(STATIC_SCENERY_TERM_RE)?.length ?? 0;

  let openingIssue: OpeningSlowIssue | undefined;
  if (checkSlowOpening) {
    if (WAKEUP_MIRROR_OPENING_RE.test(openText)) {
      openingIssue = "wakeup_mirror_trope";
    } else if (worldHits >= 2 && !hasEarlyDialogue) {
      openingIssue = "worldbuilding_dump";
    } else if (sceneryHits >= 2 && !hasEarlyDialogue && !hasEarlyConflict) {
      openingIssue = "static_scenery_lead";
    }
  }

  let opening: NarrativeRetentionDiagnosis["opening"];
  if (openingIssue !== undefined) {
    const issueMeta: Record<OpeningSlowIssue, { label: string; advice: string }> = {
      worldbuilding_dump: {
        label: "开篇慢热 · 设定堆砌",
        advice: "首章前段背景设定偏密且缺少现场交锋，建议改用人物当场危机或器物细节带出世界观。",
      },
      wakeup_mirror_trope: {
        label: "开篇慢热 · 醒来照镜套路",
        advice: "醒来照镜回忆属于高频慢热套路，建议直接切入主角不得不立刻应对的外部困境。",
      },
      static_scenery_lead: {
        label: "开篇慢热 · 静态写景",
        advice: "纯静态景物铺垫容易流失首屏读者，建议前三句先亮出反常细节、人物反差或利益冲突。",
      },
    };
    opening = {
      tier: "slow",
      issue: openingIssue,
      label: issueMeta[openingIssue].label,
      advice: issueMeta[openingIssue].advice,
      openingSpan,
    };
  } else if (hasEarlyConflict && (hasEarlyDialogue || /[！？!?]|反常|不对劲|血|伤|死|逃|赌|欠|倒计时/u.test(leadWindow))) {
    opening = {
      tier: "gripping",
      label: "开篇抓人",
      advice: "开场直接切入现场动作或异常冲突，抓人有力。",
      openingSpan,
    };
  } else {
    opening = {
      tier: "steady",
      label: "平稳入场",
      advice: "开场叙事平稳，首章可按需提前亮出人物困境或反常细节。",
      openingSpan,
    };
  }

  // 3. 跨章压抑/兑现相位
  const suppressHits = phaseWindow.match(SUPPRESS_PHASE_RE)?.length ?? 0;
  const payoffHits = phaseWindow.match(PAYOFF_PHASE_RE)?.length ?? 0;
  let pacingPhase: PacingPhase = "transition";
  if (suppressHits >= 1 && suppressHits > payoffHits) {
    pacingPhase = "suppress";
  } else if (payoffHits >= 1 && payoffHits > suppressHits) {
    pacingPhase = "payoff";
  }

  return { hook, opening, pacingPhase };
}
