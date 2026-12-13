import { history, invertedEffects } from "@codemirror/commands";
import { StateEffect, StateField, type ChangeSet } from "@codemirror/state";
import type { ChapterText } from "./chapter-session.js";

export const changeTitle = StateEffect.define<string>();
export const changeRawBody = StateEffect.define<string>();
export const setChapterFormat = StateEffect.define<ChapterText["format"]>();

// 与候选稿的显示口径一致。仅统计时按码点处理，选区和保存始终沿用 CM6 的 UTF-16 坐标。
export function manuscriptCount(text: string) {
  let count = 0;
  for (const char of text) if (!/\s/u.test(char)) count++;
  return count;
}

export const characterCount = StateField.define<number>({
  create: (state) => manuscriptCount(state.doc.toString()),
  update(count, transaction) {
    transaction.changes.iterChanges((from, to, _start, _end, added) => {
      count += manuscriptCount(added.toString()) - manuscriptCount(transaction.startState.sliceDoc(from, to));
    });
    return count;
  },
});

/** CM6 坐标是 LF/UTF-16；只把插入的行使用文件约定，原有换行不重编。 */
function applyBodyChanges(raw: string, changes: ChangeSet, lineEnding: "\n" | "\r\n"): string {
  const crlf = /\r\n/g;
  let next = crlf.exec(raw);
  let extra = 0;
  let cursor = 0;
  const pieces: string[] = [];
  function rawOffset(offset: number): number {
    while (next !== null && next.index < offset + extra) {
      extra += 1;
      next = crlf.exec(raw);
    }
    return offset + extra;
  }
  changes.iterChanges((from, to, _fromB, _toB, added) => {
    const start = rawOffset(from);
    pieces.push(raw.slice(cursor, start), added.sliceString(0, added.length, lineEnding));
    cursor = rawOffset(to);
  });
  pieces.push(raw.slice(cursor));
  return pieces.join("");
}

export const chapterTextField = StateField.define<ChapterText>({
  create() { throw new Error("章编辑器缺少初始快照"); },
  update(text, tr) {
    let next = tr.docChanged ? { ...text, rawBody: applyBodyChanges(text.rawBody, tr.changes, text.format.lineEnding) } : text;
    for (const effect of tr.effects) {
      if (effect.is(changeRawBody)) next = { ...next, rawBody: effect.value };
      if (effect.is(changeTitle)) next = { ...next, title: effect.value };
      if (effect.is(setChapterFormat)) next = { ...next, format: effect.value };
    }
    return next;
  },
});

export function chapterEditorExtensions(text: ChapterText) {
  return [
    chapterTextField.init(() => text),
    characterCount,
    history(),
    invertedEffects.of((tr) => {
      const previous = tr.startState.field(chapterTextField);
      const inverse: StateEffect<string>[] = [];
      if (tr.docChanged || tr.effects.some((effect) => effect.is(changeRawBody))) inverse.push(changeRawBody.of(previous.rawBody));
      if (tr.effects.some((effect) => effect.is(changeTitle))) inverse.push(changeTitle.of(previous.title));
      return inverse;
    }),
  ];
}

export function normalizedBody(text: ChapterText): string {
  return text.rawBody.replace(/\r\n?/g, "\n");
}
