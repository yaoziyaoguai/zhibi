import { compile as compileRequest } from "./compile.js";
import type { CompileInput, CompileResult } from "./types.js";
import { lockedTermQuery } from "./visibility.js";

export type * from "./types.js";
export { compare as comparePositions, observationRanges, resolvePoint, resolveQuote, sentenceRanges } from "./locations.js";
export { selectLorebookEntities } from "./lorebook.js";
export { isObservableAction } from "./observations.js";
export { privateFragmentCheck, privateNoteRanges, projectVisibleReviewText, selectionBoundaries, stripPrivateNoteLines, viewAt } from "./visibility.js";

export function compile(input: CompileInput): CompileResult {
  const issue = lockedTermQuery(input);
  if (!issue) return compileRequest(input);
  return { kind: "blocked", diagnostics: [issue], manifest: [
    { id: issue.sourceId, role: "tool-query", state: "blocked", reason: issue.code },
  ] };
}
