const digits = "零一二三四五六七八九";

const unitTime: Readonly<Record<string, string>> = {
  光秒: "秒",
  光分: "分钟",
  光时: "小时",
  光年: "年",
};

const smallUnits: Readonly<Record<string, number>> = {
  十: 10,
  百: 100,
  千: 1000,
};

/** 严格解析 0–9999 的中文整数段；拒绝无主语的孤立百/千与无单位并列数字（如“三四”）。 */
function parseChineseSubWan(normalized: string): number | null {
  if (normalized.length === 0) return null;
  if (normalized.length === 1) {
    if (normalized === "十") return 10;
    const d = digits.indexOf(normalized);
    return d >= 0 ? d : null;
  }
  let total = 0;
  let pendingDigit: number | null = null;
  let maxUnit = Number.POSITIVE_INFINITY;
  let lastUnit = 0;
  let sawZero = false;
  for (const ch of normalized) {
    if (ch === "零") {
      if (lastUnit === 0 || sawZero || pendingDigit !== null) return null;
      sawZero = true;
      continue;
    }
    const digit = digits.indexOf(ch);
    if (digit > 0) {
      if (pendingDigit !== null) return null;
      pendingDigit = digit;
      continue;
    }
    const unit = smallUnits[ch];
    if (unit === undefined || unit >= maxUnit) return null;
    if (unit === 10) {
      if (pendingDigit === null && (total !== 0 || sawZero)) return null;
      total += (pendingDigit ?? 1) * 10;
    } else {
      if (pendingDigit === null) return null;
      total += pendingDigit * unit;
    }
    pendingDigit = null;
    sawZero = false;
    maxUnit = unit;
    lastUnit = unit;
  }
  if (sawZero && pendingDigit === null) return null;
  if (pendingDigit !== null) {
    if (lastUnit === 0) return null;
    total += !sawZero && lastUnit >= 100 ? pendingDigit * (lastUnit / 10) : pendingDigit;
  }
  return total;
}

/** 解析含十/百/千/万的中文整数（上限至千万级），保留精确数值约束避免误解析“数千/几百”。 */
function parseChineseInt(normalized: string): number | null {
  if (normalized.length === 0) return null;
  if (!normalized.includes("万")) return parseChineseSubWan(normalized);
  const parts = normalized.split("万");
  if (parts.length !== 2) return null;
  const [highRaw, lowRaw] = parts as [string, string];
  if (highRaw.length === 0) return null;
  const high = parseChineseSubWan(highRaw);
  if (high === null || high <= 0) return null;
  if (lowRaw.length === 0) return high * 10_000;
  if (/^[一二三四五六七八九]$/u.test(lowRaw)) {
    return high * 10_000 + digits.indexOf(lowRaw) * 1_000;
  }
  if (lowRaw.startsWith("零")) {
    const tail = lowRaw.slice(1);
    if (tail.length === 0 || tail.startsWith("零")) return null;
    const low = parseChineseSubWan(tail);
    return low !== null && low > 0 && low < 1_000 ? high * 10_000 + low : null;
  }
  const low = parseChineseSubWan(lowRaw);
  return low !== null && low > 0 ? high * 10_000 + low : null;
}

/** 只换算作者明确声明的、可以无歧义读出的光距数值（支持光秒/光分/光时/光年及小数/中文数字）。 */
function lightDistance(value: string): number | null {
  if (/^\d+(?:\.\d+)?$/u.test(value)) {
    const result = Number(value);
    return Number.isFinite(result) && result > 0 ? result : null;
  }
  const normalized = value.replaceAll("两", "二").replaceAll("〇", "零");
  if (normalized === "半") return 0.5;
  if (normalized.includes("点")) {
    const [intRaw, fracRaw, ...rest] = normalized.split("点");
    if (rest.length > 0 || !intRaw || !fracRaw) return null;
    const intVal = parseChineseInt(intRaw);
    if (intVal === null || !/^[零一二三四五六七八九]+$/u.test(fracRaw)) return null;
    const fracDigits = Array.from(fracRaw, (ch) => String(digits.indexOf(ch))).join("");
    const result = Number(`${intVal}.${fracDigits}`);
    return Number.isFinite(result) && result > 0 ? result : null;
  }
  const intVal = parseChineseInt(normalized);
  return intVal !== null && intVal > 0 ? intVal : null;
}

export function signalLimit(text: string): string | null {
  const signal = /(?:电波|电磁波|通信|讯号|信号|通讯|求救|信息传递|消息传递|消息)/u;
  const speed = /(?:不能|不准|不得|无法|难以|不可|未能|不|没法)(?:超过|越过|突破|超越|快于|超出|超)光速|光速(?:是|为)(?:传播|速度)?上限/u;
  const ftl = /超光速|(?:超过|越过|突破|超越|快于|超出)光速/u;
  const feasibility = /(?:发出|发送|发回|传回|传出).{0,20}(?:信号|电波|电磁波|讯号|求救|消息|通信|通讯).{0,28}(?:能否|能不能|可否|是否能|来得及|赶得上)|(?:信号|电波|电磁波|讯号|求救|消息|通信|通讯).{0,24}(?:能否|能不能|可否|来得及|赶得上).{0,16}(?:到达|收到|抵达|传到|传回|送达|回复)/u;
  if (!signal.test(text)) return null;
  const hasSpeedLimit = speed.test(text);
  // 声明可超光速时不套用光速上限推算；无光速限制声明时仅对非超光速的到达可行性提问触发。
  if (!hasSpeedLimit && (ftl.test(text) || !feasibility.test(text))) return null;
  const distances = [...text.matchAll(/(?:相距|距离(?:为|约为)?|间隔|隔着|相隔|路程为)?\s*(\d+(?:\.\d+)?|[零〇一二三四五六七八九十百千万两点半]+)\s*(光秒|光分|光时|光年)/gu)];
  if (distances.length !== 1) return null;
  const amount = lightDistance(distances[0]![1]!);
  const unit = distances[0]![2]!;
  const timeUnit = unitTime[unit];
  if (amount === null || timeUnit === undefined) return null;
  const roundTrip = Number((amount * 2).toPrecision(12));
  return `条件推算：两端相对静止、使用同一参考系且距离固定时，按传播速度不超过光速计算，${amount} ${unit}单程至少 ${amount} ${timeUnit}，往返至少 ${roundTrip} ${timeUnit}。宣称收到与已核实信号到达需要分开判断。`;
}
