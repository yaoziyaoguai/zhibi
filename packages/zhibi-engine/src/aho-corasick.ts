export interface AcMatch<TMeta> {
  from: number;
  to: number;
  pattern: string;
  meta: TMeta;
}

interface AcNode<TMeta> {
  next: Map<number, number>;
  fail: number;
  outputs: Array<{ pattern: string; lengthU16: number; meta: TMeta }>;
}

/**
 * 原生 UTF-16 code unit Aho-Corasick 多模自动机。
 * 直接在 JS 字符串码元空间运行，输出区间天然与 CodeMirror 6 UTF-16 偏移一致。
 */
export class AhoCorasick<TMeta> {
  private readonly nodes: Array<AcNode<TMeta>> = [
    { next: new Map(), fail: 0, outputs: [] },
  ];
  private built = false;

  addPattern(pattern: string, meta: TMeta): void {
    if (this.built) {
      throw new Error("Cannot add patterns after AhoCorasick.build()");
    }
    if (pattern.length === 0) {
      throw new RangeError("AhoCorasick rejects empty string patterns");
    }
    let cur = 0;
    for (let i = 0; i < pattern.length; i++) {
      const code = pattern.charCodeAt(i);
      const existing = this.nodes[cur]!.next.get(code);
      if (existing !== undefined) {
        cur = existing;
      } else {
        const nextIdx = this.nodes.length;
        this.nodes.push({ next: new Map(), fail: 0, outputs: [] });
        this.nodes[cur]!.next.set(code, nextIdx);
        cur = nextIdx;
      }
    }
    this.nodes[cur]!.outputs.push({ pattern, lengthU16: pattern.length, meta });
  }

  build(): this {
    if (this.built) return this;
    const queue: number[] = [];
    for (const childIdx of this.nodes[0]!.next.values()) {
      this.nodes[childIdx]!.fail = 0;
      queue.push(childIdx);
    }
    let head = 0;
    while (head < queue.length) {
      const u = queue[head++]!;
      const uNode = this.nodes[u]!;
      for (const [code, v] of uNode.next.entries()) {
        let f = uNode.fail;
        while (f !== 0 && !this.nodes[f]!.next.has(code)) {
          f = this.nodes[f]!.fail;
        }
        const targetFail = this.nodes[f]!.next.get(code);
        const resolvedFail = targetFail !== undefined && targetFail !== v ? targetFail : 0;
        this.nodes[v]!.fail = resolvedFail;
        if (this.nodes[resolvedFail]!.outputs.length > 0) {
          this.nodes[v]!.outputs.push(...this.nodes[resolvedFail]!.outputs);
        }
        queue.push(v);
      }
    }
    this.built = true;
    return this;
  }

  findAll(text: string): Array<AcMatch<TMeta>> {
    if (!this.built) {
      throw new Error("AhoCorasick.build() must be called before findAll()");
    }
    const matches: Array<AcMatch<TMeta>> = [];
    let state = 0;
    for (let i = 0; i < text.length; i++) {
      const code = text.charCodeAt(i);
      while (state !== 0 && !this.nodes[state]!.next.has(code)) {
        state = this.nodes[state]!.fail;
      }
      const nextState = this.nodes[state]!.next.get(code);
      state = nextState !== undefined ? nextState : 0;
      const outs = this.nodes[state]!.outputs;
      for (let j = 0; j < outs.length; j++) {
        const out = outs[j]!;
        const to = i + 1;
        matches.push({
          from: to - out.lengthU16,
          to,
          pattern: out.pattern,
          meta: out.meta,
        });
      }
    }
    return matches;
  }
}
