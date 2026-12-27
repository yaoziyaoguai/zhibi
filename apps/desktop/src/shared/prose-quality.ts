import { exactSpan, locateSpan, type ExactSpan, type ProseIssue, type ProseIssueKind } from "./studio-contract.js";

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

const feedback: Record<ProseIssueKind, Pick<ProseIssue, "message" | "suggestion">> = {
  tail_moralizing: { message: "章末在替读者总结。", suggestion: "试着停在人物最后的选择，或留下一件有了变化的东西。" },
  structural_template: { message: "句式像在替人物归纳道理。", suggestion: "留下最有力的一层，把转折写成当场发生的事。" },
  explain_over_action: { message: "动作或对白后又解释了一遍。", suggestion: "试删这句解释，让动作、停顿和对白留下潜台词。" },
  action_repetition: { message: "本章已出现过相似的小动作。", suggestion: "换成贴合当下物件、只有这个人物会做的动作。" },
  cliche_phrase: { message: "这处表达较常见。", suggestion: "换成视点人物此刻能看见、听见或触到的细节。" },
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
        (pattern === contrast || pattern === template || pattern === moral || pattern === cliches) &&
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
