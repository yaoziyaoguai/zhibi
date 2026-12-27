import { compare, sentenceRanges, slice, type ViewLocation } from "./locations.js";
import { objectIssue, permittedEvidence, quoteIssue, rawSourceIssue, toolScreen } from "./materials.js";
import { protectedText, visibilityWithCandidateNotes } from "./visibility.js";
import type {
  ApprovedRequest, ApprovedToolTurn, CompileInput, CompileResult, MaterialEntry, NarrativeDiagnostic,
  NarrativeSource, NarrativeToolCall, QuoteEvidence,
} from "./types.js";

const labels = {
  instruction: "本次要求",
  decision: "所选方向",
  history: "讨论摘录",
  premise: "本次讨论的公开前提（尚未确认为事实）",
  review: "原版意见",
  "task-object": "任务原文",
  fact: "已知事实",
  context: "现场原句",
  search: "前文原句",
  "tool-result": "查据原句",
  "style-example": "文风例句",
  "voice-example": "角色原声例句",
  "state-evidence": "前文状态与待兑现线索",
  style: "文风",
};

const priorities: Record<keyof typeof labels, number> = {
  instruction: 100, decision: 90, premise: 85, "task-object": 90, review: 80, context: 70,
  fact: 60, "tool-result": 50, style: 40, "state-evidence": 35, history: 30,
  "voice-example": 25, "style-example": 20, search: 10,
};

// 线序稳定层与预算淘汰优先级解耦：稳定内容前置以提高前缀缓存命中率，动态任务与本次要求置后。
const renderOrder: Record<keyof typeof labels, number> = {
  style: 0,
  "style-example": 1,
  fact: 2,
  "state-evidence": 3,
  "voice-example": 4,
  context: 5,
  search: 6,
  history: 7,
  decision: 8,
  premise: 9,
  review: 10,
  "task-object": 11,
  instruction: 12,
  "tool-result": 13,
};

interface Item {
  readonly priority: number;
  readonly required: boolean;
  readonly entry: Omit<MaterialEntry, "state" | "role"> & { readonly role: keyof typeof labels };
  readonly text: string;
  readonly toolCall?: NarrativeToolCall;
}

function evidenceLocation(evidence: QuoteEvidence) {
  return { chapterId: evidence.ref.chapter, range: evidence.range, fileHashHex: evidence.fileHashHex };
}

function materialLocation(source: NarrativeSource) {
  if ("evidence" in source) return evidenceLocation(source.evidence);
  if (source.role === "task-object") {
    const object = source.object;
    const location = { range: object.range, label: source.label };
    if (object.kind === "chapter") return { ...location, chapterId: object.chapterId, fileHashHex: object.fileHashHex };
    return location;
  }
  return {};
}

type Wire = Pick<ApprovedRequest, "system" | "prompt" | "tools" | "turns">;

const OMITTED_TOOL_NOTICE = "此前有查据未能返回当前可用的前文，请勿重复相同查询，直接依据现有材料作答。";
function render(
  system: string,
  tools: boolean,
  chosen: readonly Item[],
  turns: readonly (readonly NarrativeToolCall[])[],
  toolNotice?: string,
): Wire {
  const promptItems: Item[] = [];
  const replies = new Map<NarrativeToolCall, string[]>();
  for (const item of chosen) {
    if (item.toolCall !== undefined) {
      const lines = replies.get(item.toolCall);
      if (lines === undefined) replies.set(item.toolCall, [item.text]);
      else lines.push(item.text);
    } else {
      promptItems.push(item);
    }
  }
  promptItems.sort((a, b) => renderOrder[a.entry.role] - renderOrder[b.entry.role]);
  const prompt = promptItems.map(({ entry, text }) => {
    const label = entry.label === undefined ? labels[entry.role] : entry.label;
    return `【${label}】\n${text}`;
  });
  if (toolNotice !== undefined) {
    prompt.push(`【查据说明】\n${toolNotice}`);
  }
  const approvedTurns: ApprovedToolTurn[] = turns.map((calls) => ({
    calls,
    results: calls.map((call) => {
      const lines = replies.get(call);
      return { id: call.id, text: lines === undefined ? "" : lines.join("\n") };
    }),
  }));
  return { system, prompt: prompt.join("\n\n"), tools, turns: approvedTurns };
}

// maxTokens 使用 UTF-8 字节上界而非假定具体厂商的分词器；字符和工具历史按实际序列化内容计费。
function fits(request: Wire, budget: CompileInput["budget"]): boolean {
  const wire = JSON.stringify(request);
  const maxCharacters = budget?.maxCharacters === undefined
    ? Math.max(64_000, budget?.maxTokens ?? 64_000)
    : budget.maxCharacters;
  if (wire.length > maxCharacters) return false;
  if (budget?.maxTokens === undefined) return true;
  let bytes = 0;
  for (const char of wire) {
    const point = char.codePointAt(0)!;
    bytes += point < 0x80 ? 1 : point < 0x800 ? 2 : point < 0x10000 ? 3 : 4;
    if (bytes > budget.maxTokens) return false;
  }
  return true;
}

function sceneInstruction({ pov, reading, world }: ViewLocation) {
  const point = compare(world, reading);
  const time = point === 0 ? "" : point < 0 ? "这是回溯场景，只按当时的见闻与条件叙述。" : "按当前场景的故事时点叙述，仍受读者揭示位置约束。";
  if (pov === null) return `未指定视角时以本次要求为准，不推定角色知情。${time}`;
  if (pov.mode === "omniscient") return `全知叙述，仍只使用本轮已揭示的材料。${time}`;
  return `${pov.mode === "first_person" ? "第一人称" : "第三人称有限"}叙述，限于视角人物此时的见闻。${time}`;
}

export function compile(input: CompileInput): CompileResult {
  const candidateBodies = input.sources.flatMap((source) =>
    source.role === "task-object" && source.object.kind === "candidate" ? [source.object.body] : []);
  const result = visibilityWithCandidateNotes(input.snapshot, input.target, candidateBodies);
  if (result.kind === "blocked") return { kind: "blocked", diagnostics: result.diagnostics, manifest: [] };
  const view = result;
  const diagnostics: NarrativeDiagnostic[] = [...view.diagnostics];
  const manifest: MaterialEntry[] = [];
  const blind = input.intent === "review" && input.reviewMode !== "continuity";
  const approved = permittedEvidence(input, view, blind);
  const turns: NarrativeToolCall[][] = [];
  const items: Item[] = [];
  const tools = !blind && input.tools === true;
  let blocked = false;
  let omittedToolQueries = 0;
  let povViewerName: string | undefined;

  function skip(entry: Omit<MaterialEntry, "state">, issue: NarrativeDiagnostic, required: boolean): void {
    manifest.push({ ...entry, state: required ? "blocked" : "omitted", reason: issue.code });
    diagnostics.push({ ...issue, sourceId: entry.id });
    if (required) blocked = true;
  }

  function screenText(text: string): NarrativeDiagnostic | undefined {
    return rawSourceIssue(view, approved, text);
  }

  const system = blind ? input.system : `${input.system}\n${sceneInstruction(view.location)}`;
  const systemIssue = protectedText(view.protection, system);
  if (systemIssue !== undefined) skip({ id: "system", role: "system" }, systemIssue, true);
  if (!blind) {
    const instruction = { id: "instruction", role: "instruction" } as const;
    const { pov } = view.location;
    // 名字来自作者文件，不进系统指令，也不能把内部实体 ID 当作人名。
    const name = pov === null || pov.mode === "omniscient" || pov.entity === undefined ? undefined :
      input.snapshot.entities.find((entity) => entity.id === pov.entity)?.name;
    const text = name === undefined ? input.instruction : `${input.instruction}\n\n【视角人物】\n跟随${name}。`;
    const issue = screenText(text);
    if (issue !== undefined) skip(instruction, issue, true);
    else {
      if (name !== undefined && protectedText(view.protection, name) === undefined) povViewerName = name;
      items.push({ entry: instruction, text, priority: priorities.instruction, required: true });
    }
  }

  function consider(source: NarrativeSource, toolCall?: NarrativeToolCall): void {
    const { role, id } = source;
    const entry = { id, role, ...materialLocation(source) };
    const required = source.required === true || role === "task-object" || (role === "decision" && source.required !== false);
    const priority = source.priority === undefined ? priorities[role] : source.priority;
    if (blind && role !== "task-object" && role !== "context" && role !== "search") {
      skip(entry, { code: "blind-review" }, false);
      return;
    }
    let text: string;
    let issue: NarrativeDiagnostic | undefined;
    if (role === "task-object") {
      const checked = objectIssue(input, view, approved, source.object);
      if ("code" in checked) return skip(entry, checked, required);
      text = checked.text;
    } else if ("evidence" in source) {
      text = source.evidence.ref.quote;
      issue = quoteIssue(view, approved, source);
    } else {
      text = source.text;
      issue = screenText(text);
      if (issue !== undefined && !required) {
        const kept = [...sentenceRanges(text)].map((unit) => slice(text, unit)).filter((line) => screenText(line) === undefined);
        const safe = kept.join("\n");
        if (safe.trim().length > 0 && safe !== text && screenText(safe) === undefined) {
          diagnostics.push({ ...issue, sourceId: id });
          issue = undefined;
          text = safe;
        }
      }
    }
    if (issue !== undefined) skip(entry, issue, required);
    else items.push({ entry, text, priority, required, toolCall });
  }

  for (const source of input.sources) {
    if (source.role === "tool-result") {
      skip({ id: source.id, role: source.role }, { code: "invalid-tool-turn" }, true);
      continue;
    }
    consider(source);
  }
  if (!blind) {
    const omitted = new Set(input.omit);
    for (const { fact, entityId, evidence } of view.facts) {
      const id = `fact:${entityId}:${fact.id}`;
      const entry = { id, role: "fact", entityId, factId: fact.id, ...(evidence === null ? {} : evidenceLocation(evidence)) } as const;
      if (omitted.has(id)) manifest.push({ ...entry, state: "omitted" });
      else items.push({ entry, text: fact.text, priority: priorities.fact, required: false });
    }
    const callIds = new Set<string>();
    const rawTurns = input.turns === undefined ? [] : input.turns;
    const canRepeat = toolScreen(input, view, approved, [
      ...(povViewerName === undefined ? [] : [povViewerName]),
      ...items.filter(({ entry }) => entry.role === "fact" || entry.role === "task-object").map(({ text }) => text),
    ]);
    for (const [index, turn] of rawTurns.entries()) {
      const calls: NarrativeToolCall[] = [];
      const results = new Map(turn.results.map(({ id, sources }) => [id, sources]));
      if (turn.calls.length === 0 || turn.calls.length !== turn.results.length || results.size !== turn.results.length) {
        skip({ id: `tool:${index}`, role: "tool-query" }, { code: "invalid-tool-turn" }, true);
        continue;
      }
      for (const { id, query } of turn.calls) {
        const entry = { id: `tool:${index}:${id}`, role: "tool-query" } as const;
        const matches = results.get(id);
        if (matches === undefined || callIds.has(id) || id.trim().length === 0 || query.trim().length === 0) {
          skip(entry, { code: "invalid-tool-turn" }, true);
          continue;
        }
        callIds.add(id);
        if (!canRepeat(query, id)) {
          omittedToolQueries += 1;
          skip(entry, { code: "unavailable-tool-query" }, false);
          continue;
        }
        const call = { id, query };
        calls.push(call);
        manifest.push({ ...entry, state: "included", text: query });
        for (const source of matches) {
          if (source.role !== "tool-result") {
            skip({ id: source.id, role: source.role }, { code: "invalid-tool-turn" }, true);
            continue;
          }
          consider(source, call);
        }
      }
      if (calls.length > 0) turns.push(calls);
    }
  }
  if (blocked) return { kind: "blocked", diagnostics, manifest };
  const chosen = items.filter(({ required }) => required);
  let request = render(system, tools, chosen, turns);
  if (!fits(request, input.budget)) {
    for (const { entry } of chosen) skip(entry, { code: "budget" }, true);
    if (chosen.length === 0) skip({ id: "system", role: "system" }, { code: "budget" }, true);
    return { kind: "blocked", diagnostics, manifest };
  }
  const optional = items.filter(({ required }) => !required).sort((a, b) => b.priority - a.priority);
  for (const item of optional) {
    const next = render(system, tools, [...chosen, item], turns);
    if (fits(next, input.budget)) {
      chosen.push(item);
      request = next;
    } else skip(item.entry, { code: "budget" }, false);
  }
  if (omittedToolQueries > 0 && protectedText(view.protection, OMITTED_TOOL_NOTICE) === undefined) {
    const withNotice = render(system, tools, chosen, turns, OMITTED_TOOL_NOTICE);
    if (fits(withNotice, input.budget)) request = withNotice;
  }
  for (const { entry, text } of chosen) manifest.push({ ...entry, state: "included", text });
  return { kind: "approved", request: request as ApprovedRequest, manifest, diagnostics };
}
