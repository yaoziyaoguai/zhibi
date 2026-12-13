const digits = "零一二三四五六七八九";

/** 只换算作者明确声明的、可以无歧义读出的光年距离。 */
function lightYears(value: string): number | null {
  if (/^\d+(?:\.\d+)?$/u.test(value)) {
    const result = Number(value);
    return Number.isFinite(result) && result > 0 ? result : null;
  }
  const normalized = value.replaceAll("两", "二");
  if (/^[一二三四五六七八九]$/u.test(normalized)) return digits.indexOf(normalized);
  const parts = /^([一二三四五六七八九])?十([一二三四五六七八九])?$/u.exec(normalized);
  if (parts === null) return null;
  return (parts[1] === undefined ? 1 : digits.indexOf(parts[1])) * 10 + (parts[2] === undefined ? 0 : digits.indexOf(parts[2]));
}

export function signalLimit(text: string): string | null {
  const signal = /(?:电波|电磁波|通信|讯号|信号|通讯|信息传递|消息传递)/u;
  const speed = /(?:不能|不准|不得|无法|难以|不可|未能|不|没法)(?:超过|越过|突破|超越|快于|超出|超)光速|光速(?:是|为)(?:传播|速度)?上限/u;
  if (!signal.test(text) || !speed.test(text)) return null;
  const distances = [...text.matchAll(/(?:相距|距离(?:为|约为)?|间隔|隔着|相隔|路程为)?\s*([\d.零〇一二三四五六七八九十百千万两]+)\s*光年/gu)];
  if (distances.length !== 1) return null;
  const years = lightYears(distances[0]![1]!);
  if (years === null) return null;
  return `条件推算：两端相对静止、使用同一参考系且距离固定时，按传播速度不超过光速计算，${years} 光年单程至少 ${years} 年，往返至少 ${years * 2} 年。宣称收到与已核实信号到达需要分开判断。`;
}
