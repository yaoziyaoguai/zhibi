const digits = "零一二三四五六七八九";

const unitTime: Readonly<Record<string, string>> = {
  光秒: "秒",
  光分: "分钟",
  光时: "小时",
  光年: "年",
};

function parseChineseInt(normalized: string): number | null {
  if (/^[零一二三四五六七八九]$/u.test(normalized)) return digits.indexOf(normalized);
  const parts = /^([一二三四五六七八九])?十([一二三四五六七八九])?$/u.exec(normalized);
  if (parts === null) return null;
  return (parts[1] === undefined ? 1 : digits.indexOf(parts[1])) * 10 + (parts[2] === undefined ? 0 : digits.indexOf(parts[2]));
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
