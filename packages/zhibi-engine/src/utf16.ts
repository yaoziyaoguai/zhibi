import crypto from "node:crypto";

export function sha256Buffer(data: string | Uint8Array): Buffer {
  return crypto.hash("sha256", data, "buffer");
}

export function sha256Hex(data: string | Uint8Array): string {
  return crypto.hash("sha256", data, "hex");
}

export function sha256Hex16(data: string | Uint8Array): string {
  return sha256Hex(data).slice(0, 16);
}

let lastUuidMs = 0;
let uuidSeq = 0;

/** RFC 9562 单调递增 UUIDv7，保证同一毫秒内客户端 opId / runId 严格有序 */
export function uuidv7(): string {
  const now = Date.now();
  if (now === lastUuidMs) {
    uuidSeq = (uuidSeq + 1) & 0x0fff;
  } else {
    lastUuidMs = now;
    uuidSeq = crypto.randomInt(0, 0x0400);
  }
  const bytes = crypto.randomBytes(16);
  const tsBig = BigInt(lastUuidMs);
  bytes[0] = Number((tsBig >> 40n) & 0xffn);
  bytes[1] = Number((tsBig >> 32n) & 0xffn);
  bytes[2] = Number((tsBig >> 24n) & 0xffn);
  bytes[3] = Number((tsBig >> 16n) & 0xffn);
  bytes[4] = Number((tsBig >> 8n) & 0xffn);
  bytes[5] = Number(tsBig & 0xffn);
  bytes[6] = 0x70 | ((uuidSeq >> 8) & 0x0f);
  bytes[7] = uuidSeq & 0xff;
  bytes[8] = (bytes[8]! & 0x3f) | 0x80;
  const hex = bytes.toString("hex");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`;
}

/**
 * UTF-8 字节偏移 ↔ UTF-16 code unit 精确双向映射器。
 * 处理 ASCII(1B:1u16)、常用汉字(3B:1u16) 与扩展 B 区生僻字 surrogate pairs(4B:2u16)。
 */
export class Utf8Utf16Mapper {
  private readonly u8Offsets: Int32Array;
  private readonly u16Offsets: Int32Array;
  readonly totalUtf8Bytes: number;
  readonly totalUtf16Units: number;

  constructor(text: string) {
    // 按完整 Unicode code point 步进，任何落在代理对或 UTF-8 多字节中间的非法偏移直接显式报错
    const u8List: number[] = [0];
    const u16List: number[] = [0];
    let u8 = 0;
    let u16 = 0;
    while (u16 < text.length) {
      const cp = text.codePointAt(u16)!;
      const u16Step = cp > 0xffff ? 2 : 1;
      if (cp > 0xffff && u16 + 1 >= text.length) {
        throw new RangeError(`Unpaired high surrogate at UTF-16 offset ${u16}`);
      }
      if (cp >= 0xdc00 && cp <= 0xdfff) {
        throw new RangeError(`Unpaired low surrogate at UTF-16 offset ${u16}`);
      }
      const u8Step = cp <= 0x7f ? 1 : cp <= 0x7ff ? 2 : cp <= 0xffff ? 3 : 4;
      u8 += u8Step;
      u16 += u16Step;
      u8List.push(u8);
      u16List.push(u16);
    }
    this.u8Offsets = Int32Array.from(u8List);
    this.u16Offsets = Int32Array.from(u16List);
    this.totalUtf8Bytes = u8;
    this.totalUtf16Units = u16;
  }

  utf8ToUtf16(byteOffset: number): number {
    const idx = binarySearchExact(this.u8Offsets, byteOffset);
    if (idx === -1) {
      throw new RangeError(`Invalid UTF-8 codepoint boundary byte offset: ${byteOffset} (total=${this.totalUtf8Bytes})`);
    }
    return this.u16Offsets[idx]!;
  }

  utf16ToUtf8(u16Offset: number): number {
    const idx = binarySearchExact(this.u16Offsets, u16Offset);
    if (idx === -1) {
      throw new RangeError(`Invalid UTF-16 codepoint boundary offset: ${u16Offset} (total=${this.totalUtf16Units})`);
    }
    return this.u8Offsets[idx]!;
  }
}

function binarySearchExact(arr: Int32Array, target: number): number {
  let lo = 0;
  let hi = arr.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >>> 1;
    const val = arr[mid]!;
    if (val === target) return mid;
    if (val < target) lo = mid + 1;
    else hi = mid - 1;
  }
  return -1;
}
