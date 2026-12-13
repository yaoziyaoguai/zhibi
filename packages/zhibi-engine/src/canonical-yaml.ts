import YAML from "yaml";

/**
 * Canonical YAML 前置归一化：
 * 1. 所有字符串统一 NFC + LF（防 macOS NFD 漂移及含 \r\n 多行文本退化为转义双引号串）；
 * 2. 剔除 undefined 属性并按 UTF-16 码元升序排列键名，保证跨平台字节级确定性 Git diff。
 */
export function preNormalizeCanonicalValue(value: unknown): unknown {
  if (typeof value === "string") {
    return value.normalize("NFC").replace(/\r\n?/g, "\n");
  }
  if (value === null || typeof value === "number" || typeof value === "boolean") {
    return value;
  }
  if (Array.isArray(value)) {
    return value.map(preNormalizeCanonicalValue);
  }
  if (typeof value === "object" && value !== undefined) {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    const normalized: Record<string, unknown> = {};
    for (const [k, v] of entries) {
      normalized[k.normalize("NFC")] = preNormalizeCanonicalValue(v);
    }
    return normalized;
  }
  throw new TypeError(`Unsupported Canonical YAML value type: ${typeof value}`);
}

export function stringifyCanonicalYaml(value: unknown): string {
  const normalized = preNormalizeCanonicalValue(value);
  return YAML.stringify(normalized, {
    sortMapEntries: true,
    lineWidth: 0,
    blockQuote: "literal",
  });
}

export function parseCanonicalYaml(yamlText: string): unknown {
  return YAML.parse(yamlText);
}
