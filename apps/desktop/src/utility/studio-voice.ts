import type { QuoteEvidence, TextRange } from "@zhibi/narrative";
import { observationEvidence, priorObservationRanges, type PriorScene } from "./studio-state-index.js";

const allQuotePairs = /“[^”]*”|「[^」]*」|『[^』]*』|‘[^’]*’|"[^"]*"/gu;
const speech = /低声|冷笑|开口|回道|嘀咕|[道说问答哼叹嚷喝唤]/gu;
const addresseePhrase = /(?:对|向|朝|冲|跟|替|给)(?:着)?(?:他|她|你|众人|大家)/u;
const clauseOtherSubject = /[，,]\s*(?:他|她|它|你|我|旁人|众人|大家)/u;
const ACTION_BRIDGE_MAX = 60;

/** 在引号外仅有唯一登记角色且无受话歧义时，允许“角色名 + ≤60字动作描写 + 说话动词 + 引号”。 */
function matchActionBridgeSpeaker(
  text: string,
  names: ReadonlyMap<string, readonly string[]>,
  verbIndex: number,
  minStart: number,
  qStart: number,
  qEnd: number,
  currentSpeaker: string | undefined,
): { readonly speakerId: string; readonly nameStart: number } | undefined {
  const outside = `${text.slice(0, qStart)}\n${text.slice(qEnd)}`;
  const prefix = text.slice(0, verbIndex);
  let best: { readonly speakerId: string; readonly name: string; readonly nameStart: number } | undefined;
  for (const [name, ids] of names) {
    if (ids.length !== 1) continue;
    const speakerId = ids[0]!;
    if (currentSpeaker !== undefined && currentSpeaker !== speakerId) continue;
    const maxPos = verbIndex - name.length;
    if (maxPos < minStart) continue;
    const nameStart = prefix.lastIndexOf(name, maxPos);
    if (nameStart < minStart) continue;
    if (best === undefined || nameStart > best.nameStart || (nameStart === best.nameStart && name.length > best.name.length)) {
      best = { speakerId, name, nameStart };
    }
  }
  if (best === undefined) return;
  const { speakerId, name, nameStart } = best;
  // 屏蔽掉唯一角色自己的所有名称后，引号外不得再出现任何其他登记角色名、别名或重名。
  const ownNames = [...names.entries()]
    .filter(([, ids]) => ids.length === 1 && ids[0] === speakerId)
    .map(([own]) => own)
    .sort((a, b) => b.length - a.length);
  let maskedOutside = outside;
  for (const own of ownNames) maskedOutside = maskedOutside.replaceAll(own, "\0");
  for (const [otherName, otherIds] of names) {
    if (otherIds.length === 1 && otherIds[0] === speakerId) continue;
    if (maskedOutside.includes(otherName)) return;
  }
  // 角色名不能处于句中宾语/受话介词位置，须位于句首或分句首。
  if (nameStart > 0 && !/[，,；;\s]/u.test(text[nameStart - 1]!)) return;
  if (/(?:对|向|跟|朝|冲|给|同|和|与|问|替|被|让|叫)着?\s*$/u.test(text.slice(0, nameStart))) return;
  const between = text.slice(nameStart + name.length, verbIndex);
  if (between.length === 0 || Array.from(between).length > ACTION_BRIDGE_MAX) return;
  if (/[。！？!?；;：:]/u.test(between)) return;
  if (addresseePhrase.test(between) || clauseOtherSubject.test(between)) return;
  return { speakerId, nameStart };
}

function singleSpeaker(text: string, names: ReadonlyMap<string, readonly string[]>): string | undefined {
  const allQuotes = [...text.matchAll(allQuotePairs)];
  if (allQuotes.length !== 1) return;
  const line = allQuotes[0]!;
  // 完整的中文省略号可独立表示停顿，普通台词仍限 4 至 80 字。
  if (!/^(?:……|.{4,80})$/u.test(line[0].slice(1, -1))) return;
  const qStart = line.index;
  const qEnd = qStart + line[0].length;
  let before = text.slice(0, qStart);
  const after = text.slice(qEnd);
  if (/[“”「」『』‘’"]/u.test(before + after)) return;
  let speaker: string | undefined;
  let attributed = false;
  let verbEnd = 0;
  for (const verb of text.matchAll(speech)) {
    if (verb.index < verbEnd || (verb.index >= qStart && verb.index < qEnd)) continue;
    for (const [name, ids] of names) {
      if (!text.endsWith(name, verb.index)) continue;
      // 重名或另一位登记人物也有发言动作时，不能推断台词归属。
      if (ids.length !== 1 || (speaker !== undefined && speaker !== ids[0])) return;
      const nameStart = verb.index - name.length;
      // “船夫对阿锦说”中的阿锦是受话人。
      if (/(?:对|向|跟|朝|冲|给|同|和|与|问)着?\s*$/u.test(text.slice(0, nameStart))) return;
      speaker = ids[0];
      const end = verb.index + verb[0].length;
      // “低声回道”等复合引导词只归属一次，不能跨过标点或另一个主语。
      verbEnd = end + /^(?:地|着|了|一声|道|说|问|答|回道|喝道)*/u.exec(text.slice(end))![0].length;
      if (verbEnd <= qStart && /^[：:，,\s]*$/u.test(text.slice(verbEnd, qStart))) {
        attributed = true;
        before = text.slice(0, nameStart);
      }
      if (nameStart >= qEnd && /^[，,\s]*$/u.test(text.slice(qEnd, nameStart))) {
        attributed = true;
      }
    }
    if (verbEnd <= verb.index && verb.index < qStart) {
      const end = verb.index + verb[0].length;
      const candidateVerbEnd = end + /^(?:地|着|了|一声|道|说|问|答|回道|喝道)*/u.exec(text.slice(end))![0].length;
      if (candidateVerbEnd <= qStart && /^[：:，,\s]*$/u.test(text.slice(candidateVerbEnd, qStart))) {
        const bridged = matchActionBridgeSpeaker(text, names, verb.index, verbEnd, qStart, qEnd, speaker);
        if (bridged !== undefined) {
          speaker = bridged.speakerId;
          verbEnd = candidateVerbEnd;
          attributed = true;
          before = text.slice(0, bridged.nameStart);
        }
      }
    }
    if (verbEnd <= verb.index) return;
  }
  if (!attributed || speaker === undefined) return;
  // 已归属的引导词及对白内的冒号不参与排歧，其余署名必须唯一指向同一人。
  for (const lead of `${before}\n${after}`.matchAll(/([^，,。！？；;：:\s]+)\s*[：:]/gu)) {
    const ids = names.get(lead[1]!);
    if (ids?.length !== 1 || ids[0] !== speaker) return;
  }
  return speaker;
}

export function collectCharacterVoiceAnchors(input: PriorScene): QuoteEvidence[] {
  const { chapters, targetIndex, entities, povEntity, instruction, context, coveredSpeakers } = input;
  if (targetIndex <= 0 || targetIndex > chapters.length) return [];
  const names = new Map<string, string[]>();
  const active = [];
  for (const entity of entities) {
    if (entity.kind !== "character") continue;
    const terms = new Set([entity.name, ...entity.aliases].filter(Boolean));
    let priority = entity.id === povEntity ? 3 : 0;
    for (const term of terms) {
      const ids = names.get(term) ?? [];
      ids.push(entity.id);
      names.set(term, ids);
      if (instruction.includes(term)) priority = Math.max(priority, 2);
      else if (context.includes(term)) priority = Math.max(priority, 1);
    }
    const alreadyCovered = coveredSpeakers !== undefined &&
      (coveredSpeakers.has(entity.id) || [...terms].some((term) => coveredSpeakers.has(term)));
    if (priority && !alreadyCovered) active.push({ id: entity.id, priority });
  }
  const remaining = new Map(active.sort((a, b) => b.priority - a.priority).slice(0, 2).map(({ id }) => [id, 2]));
  const anchors: QuoteEvidence[] = [];
  // 先取近期的声音，再恢复章节与句位的原始顺序。
  for (let i = targetIndex - 1; i >= 0 && remaining.size; i--) {
    const chapter = chapters[i]!;
    if (chapter.hasOrderConflict || !/[“「『‘"]/u.test(chapter.body)) continue;
    let nextUnattributed: TextRange | undefined;
    for (const range of [...priorObservationRanges(chapter.body)].reverse()) {
      const text = chapter.body.slice(range.fromU16, range.toU16);
      const speaker = singleSpeaker(text, names);
      const next = nextUnattributed;
      nextUnattributed = speaker === undefined ? range : undefined;
      if (speaker === undefined || !remaining.has(speaker)) continue;
      // 引号内的句号会提前分段。紧接的未署名回应只参与排歧，不扩大原声引文。
      if (next?.fromU16 === range.toU16 && /[”」』’"]$/u.test(text) &&
          singleSpeaker(chapter.body.slice(range.fromU16, next.toU16), names) === undefined) continue;
      const evidence = observationEvidence(chapter, range);
      if (!evidence) continue;
      anchors.push(evidence);
      const left = remaining.get(speaker)! - 1;
      if (left) remaining.set(speaker, left);
      else remaining.delete(speaker);
      if (!remaining.size) break;
    }
  }
  return anchors.reverse();
}
