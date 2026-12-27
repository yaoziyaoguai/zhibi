import { currentBrief, sameRefs, sameChapter, type AuthorPremise, type ChapterBrief, type DecisionRef, type DirectionOption,
  type ExactSpan, type StudioCandidate, type StudioMessage, type StudioTaskInput, type StudioTopic,
  type WritingTarget } from "../shared/studio-contract.js";
import { StudioError } from "./studio-input.js";
import { isFormatMetaDirective, isOpenTaskFrameDirective, projectPremise } from "./creative-methods.js";
import { signalLimit } from "./signal-limit.js";

export function sampleFor(topic: StudioTopic, sample: ChapterBrief["sample"], target: WritingTarget, decisions: readonly DecisionRef[]) {
  if (sample === undefined) return;
  const reply = topic.messages.find((item) => item.id === sample.messageId && item.role === "assistant");
  const trial = topic.runs.find((run) => run.task.id === reply?.replyTo && run.task.topicId === topic.id &&
    run.task.intent === "discuss" && run.state === "completed" && run.task.audition);
  const selected = reply?.samples?.[sample.index];
  const sameVersion = reply?.target?.kind === "append" && target.kind === "append"
    ? reply.target.previous?.fileHashHex === target.previous?.fileHashHex && reply.target.previous?.checkoutToken === target.previous?.checkoutToken
    : reply?.target?.kind === "chapter" && target.kind === "chapter" && reply.target.fileHashHex === target.fileHashHex &&
      reply.target.checkoutToken === target.checkoutToken;
  if (!reply?.premises || !trial || !selected || !sameVersion || !sameChapter(reply.target, target) || !sameRefs(trial.task.decisions, decisions)) {
    throw new StudioError("VERSION_CHANGED", "样段来自另一章或另一版决定。请重新试写，或只填自己的写法。");
  }
  return { selected, trial, messageId: reply.id, premises: reply.premises };
}

export function briefFor(topic: StudioTopic | null, task: StudioTaskInput, base: StudioCandidate | null) {
  if (!topic || task.continuation || task.target === null || task.intent === "review" && task.reviewMode !== "continuity") return;
  const latest = currentBrief(topic, task.target, task.decisions);
  if (!base) return latest;
  const frozen = topic.briefs?.find((item) => item.version === base.briefVersion);
  if (!frozen || !latest) return;
  // 旧版不自动改用新偏好，也不能复活作者已明确撤掉的条目。
  return { ...frozen, change: latest.change && frozen.change, cost: latest.cost && frozen.cost,
    visible: latest.visible && frozen.visible, preference: latest.preference && frozen.preference,
    keep: latest.keep && frozen.keep, sample: latest.sample && frozen.sample };
}

export function checkLock(keep: string | undefined, body: string, span?: ExactSpan) {
  if (!keep) return;
  const first = body.indexOf(keep);
  if (first < 0) throw new StudioError("MISSING_QUOTE", `未保留「${keep}」。请重试，或在本章约定里解除必留句。`);
  if (!span) return;
  for (let offset = first; offset !== -1; offset = body.indexOf(keep, offset + 1)) {
    if (offset < span.to && offset + keep.length > span.from) {
      throw new StudioError("NEEDS_REVIEW", `选区碰到必留原句「${keep}」。请缩小范围或先解除约定。`);
    }
  }
}

export function changedSources(before: readonly AuthorPremise[], after: readonly AuthorPremise[]) {
  return before.filter((source) => !after.some((current) => current.topicId === source.topicId &&
    current.messageId === source.messageId && current.text === source.text));
}

// 两次都受限，也可能由不同人物叙述。仅从作者的明确指令和试写时使用的前提辨认，不从模型文风猜测身份。
export function changedNarrator(trial: StudioTaskInput, premises: readonly AuthorPremise[], instruction: string) {
  function voice(line: string) {
    const match = /(?:(?:用|从|以|按|换成|改成)([\p{L}·]{1,10})的)?(第[一三]人称)/u.exec(line);
    return match && { who: match[1], person: match[2] };
  }
  const next = voice(instruction);
  if (!next) return false;
  const original = voice(trial.instruction) ?? premises.map((source) => voice(source.text)).findLast(Boolean);
  return !!original && (next.person !== original.person || !!next.who && next.who !== original.who);
}

// 按原文回找出处。重排不改变依赖，同句多处取并集。新写的场景来自这次调整。
export function arrangeScenes(option: DirectionOption, scenes: readonly string[]): DirectionOption {
  const refs = option.sceneSources;
  if (!refs) return { ...option, scenes };
  const sceneSources = scenes.map((scene) => [...new Set(option.scenes.flatMap((item, i) => item === scene ? refs[i]! : []))]);
  return { ...option, scenes, sceneSources };
}

function openTaskFrameClause(sourceText: string, part: string): string | null {
  const index = sourceText.indexOf(part);
  if (index === -1 || sourceText.indexOf(part, index + 1) !== -1) return null;
  let offset = 0;
  for (const segment of sourceText.split(/(?<=[。！？!?；;，,\n])/u)) {
    const end = offset + segment.length;
    if (index >= offset && index + part.length <= end) {
      const clause = segment.trim().replace(/[。！？!?；;，,\s]+$/u, "");
      return isOpenTaskFrameDirective(clause) || isFormatMetaDirective(clause) ? clause : null;
    }
    offset = end;
  }
  return null;
}

const PREMISE_NUMBER_RE = /[零一二三四五六七八九十百千万两\d]/u;
const MEASUREMENT_SCENE_RE = /[零一二三四五六七八九十百千万两\d]+(?:个)?(?:秒|分钟?|小时|时辰|天|日|月|年|光年|光秒|光分|光时|公里|千米|米|里|斤|元|块|文|点|时)/u;

// 只有引用本轮仍有效的原话才能沿用改述或换算。无来源时仅当变更前提含数值且场景含计量单位才判失效，避免误踢无关数字场景。
export function sceneFilter(messages: readonly StudioMessage[], effective: readonly AuthorPremise[], notices: Set<string>,
  inScope?: ReadonlySet<string>, unprojected?: readonly AuthorPremise[]) {
  const stale = new Set<string>();
  for (const message of messages) {
    const premises = message.premises ?? [];
    const changedPremises = changedSources(premises, effective);
    const changedHasNumber = changedPremises.some((source) => PREMISE_NUMBER_RE.test(source.text));
    const rawUnchanged = unprojected !== undefined && changedSources(premises, unprojected).length === 0 &&
      premises.every((source) => projectPremise(source.text, []).withheld.length === 0);
    // 旧回复可能逐字引用了本机给出的传播下限。只认可能从同一来源复算出的完整条件，模型自己的推断不能充当出处。
    const derived = message.expertise?.lenses.includes("science") ? premises.flatMap((source) => {
      const limit = signalLimit(source.text);
      return limit === null ? [] : [{ source, limit }];
    }) : [];
    for (const option of message.options) {
      const optionNumericChanged = option.clue !== undefined && rawUnchanged ? false : changedHasNumber;
      for (const [i, scene] of option.scenes.entries()) {
        const refs = option.sceneSources?.[i];
        const missing = refs?.some((part) => {
          const origins = premises.filter((source) => source.text.includes(part));
          if (origins.length === 0) {
            const matches = derived.filter(({ limit }) => limit.includes(part));
            const match = matches[0];
            return !match || matches.length !== 1 || match.limit.indexOf(part) !== match.limit.lastIndexOf(part) ||
              !effective.some((source) => source.topicId === match.source.topicId && source.messageId === match.source.messageId &&
                signalLimit(source.text) === match.limit);
          }
          const [origin] = origins;
          if (!origin || origins.length !== 1 || origin.text.indexOf(part) !== origin.text.lastIndexOf(part)) return true;
          if (effective.some((source) => source.topicId === origin.topicId && source.messageId === origin.messageId && source.text.includes(part))) {
            return false;
          }
          // 悬疑受限轮次经 projectPremise 剥离开放讨论框架后，未改撤的原框架短引不误判为失效前提。
          if (option.clue !== undefined) {
            const frameClause = openTaskFrameClause(origin.text, part);
            if (frameClause !== null) {
              if (unprojected !== undefined) {
                const rawCurrent = unprojected.find((source) => source.topicId === origin.topicId && source.messageId === origin.messageId);
                if (rawCurrent !== undefined && rawCurrent.text.includes(frameClause) && rawCurrent.text.includes(part)) return false;
              } else {
                const projectedMatch = effective.find((source) => source.topicId === origin.topicId && source.messageId === origin.messageId);
                if (projectedMatch !== undefined && projectPremise(origin.text, []).visible === projectedMatch.text) return false;
              }
            }
          }
          return true;
        });
        if (missing || (optionNumericChanged && refs === undefined && MEASUREMENT_SCENE_RE.test(scene))) {
          stale.add(scene);
          // 未选分支的失效安排仍参与出站检查，只向作者提示当前操作涉及的冲突。
          if (!inScope || inScope.has(scene)) notices.add(`场景依据${refs ? "已变或无法定位" : "缺失"}，暂不带入「${scene}」。`);
        }
      }
    }
  }
  return stale;
}
