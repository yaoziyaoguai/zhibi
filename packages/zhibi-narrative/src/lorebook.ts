import type { LorebookCandidateEntry, LorebookTriggerConfig } from "./types.js";

export type { LorebookCandidateEntry, LorebookTriggerConfig };

const DEFAULT_MAX_BUDGET_CHARS = 12_000;

const enum ActivationTier {
  OneHop = 1,
  Sticky = 2,
  Direct = 3,
  Explicit = 4,
  Constant = 5,
}

interface ActivatedEntry {
  readonly entry: LorebookCandidateEntry;
  readonly tier: ActivationTier;
  readonly priority: number;
  readonly matchScore: number;
  readonly estimatedChars: number;
  readonly group: string | undefined;
}

function normalizeMatchText(text: string): string {
  return text.normalize("NFC").toLowerCase();
}

function collectKeys(rawKeys: readonly (string | undefined)[]): readonly string[] {
  const unique = new Set<string>();
  for (const raw of rawKeys) {
    if (raw === undefined) continue;
    const trimmed = raw.trim();
    if (trimmed.length === 0) continue;
    unique.add(normalizeMatchText(trimmed));
  }
  return [...unique];
}

function countMatchScore(
  normalizedText: string,
  primaryKeys: readonly string[],
  secondaryKeys: readonly string[],
): number {
  let primaryHits = 0;
  for (const key of primaryKeys) {
    if (normalizedText.includes(key)) primaryHits += 1;
  }
  if (primaryHits === 0) return 0;
  if (secondaryKeys.length === 0) return primaryHits;
  let secondaryHits = 0;
  for (const key of secondaryKeys) {
    if (normalizedText.includes(key)) secondaryHits += 1;
  }
  return secondaryHits > 0 ? primaryHits : 0;
}

function normalizedPriority(value: number | undefined): number {
  return value !== undefined && Number.isFinite(value) ? value : 0;
}

function normalizedEstimatedChars(value: number): number {
  return Number.isFinite(value) && value > 0 ? value : 0;
}

function normalizedGroup(value: string | undefined): string | undefined {
  if (value === undefined) return undefined;
  const trimmed = value.trim();
  return trimmed.length === 0 ? undefined : trimmed;
}

function compareActivated(a: ActivatedEntry, b: ActivatedEntry): number {
  if (a.tier !== b.tier) return b.tier - a.tier;
  if (a.priority !== b.priority) return b.priority - a.priority;
  if (a.matchScore !== b.matchScore) return b.matchScore - a.matchScore;
  return a.entry.entityId < b.entry.entityId ? -1 : a.entry.entityId > b.entry.entityId ? 1 : 0;
}

function resolveMutexGroups(candidates: readonly ActivatedEntry[]): ActivatedEntry[] {
  const sorted = [...candidates].sort(compareActivated);
  const winners: ActivatedEntry[] = [];
  const claimedGroups = new Set<string>();
  for (const candidate of sorted) {
    if (candidate.group !== undefined) {
      if (claimedGroups.has(candidate.group)) continue;
      claimedGroups.add(candidate.group);
    }
    winners.push(candidate);
  }
  return winners;
}

export function selectLorebookEntities(input: {
  readonly entries: readonly LorebookCandidateEntry[];
  readonly scanText: string;
  readonly recentHistoryTexts?: readonly string[];
  readonly explicitEntityIds?: readonly string[];
  readonly maxBudgetChars?: number;
}): readonly string[] {
  const maxBudgetChars = input.maxBudgetChars !== undefined && Number.isFinite(input.maxBudgetChars)
    ? Math.max(0, input.maxBudgetChars)
    : DEFAULT_MAX_BUDGET_CHARS;

  const entriesById = new Map<string, LorebookCandidateEntry>();
  for (const entry of input.entries) {
    if (!entriesById.has(entry.entityId)) {
      entriesById.set(entry.entityId, entry);
    }
  }
  if (entriesById.size === 0) return [];

  const explicitSet = new Set(input.explicitEntityIds ?? []);
  const normalizedScan = normalizeMatchText(input.scanText);
  const normalizedHistory = (input.recentHistoryTexts ?? []).map(normalizeMatchText);

  const hop0Candidates: ActivatedEntry[] = [];
  for (const entry of entriesById.values()) {
    const trigger = entry.trigger;
    const priority = normalizedPriority(trigger?.priority);
    const estimatedChars = normalizedEstimatedChars(entry.estimatedChars);
    const group = normalizedGroup(trigger?.group);

    let tier: ActivationTier | undefined;
    let matchScore = 0;

    if (trigger?.constant === true) {
      tier = ActivationTier.Constant;
    } else if (explicitSet.has(entry.entityId)) {
      tier = ActivationTier.Explicit;
    } else {
      const primaryKeys = collectKeys([entry.name, ...(entry.aliases ?? []), ...(trigger?.keywords ?? [])]);
      const secondaryKeys = collectKeys(trigger?.secondaryKeys ?? []);
      if (primaryKeys.length > 0) {
        const directScore = countMatchScore(normalizedScan, primaryKeys, secondaryKeys);
        if (directScore > 0) {
          tier = ActivationTier.Direct;
          matchScore = directScore;
        } else if (trigger?.sticky !== undefined && Number.isFinite(trigger.sticky) && trigger.sticky > 0) {
          const windowSize = Math.floor(trigger.sticky);
          if (windowSize > 0 && normalizedHistory.length > 0) {
            const recentWindow = normalizedHistory.slice(-windowSize);
            let bestStickyScore = 0;
            for (const text of recentWindow) {
              const score = countMatchScore(text, primaryKeys, secondaryKeys);
              if (score > bestStickyScore) bestStickyScore = score;
            }
            if (bestStickyScore > 0) {
              tier = ActivationTier.Sticky;
              matchScore = bestStickyScore;
            }
          }
        }
      }
    }

    if (tier !== undefined) {
      hop0Candidates.push({ entry, tier, priority, matchScore, estimatedChars, group });
    }
  }

  // 先在 0 跳内裁定互斥组，避免被淘汰的同组实体继续触发 1 跳扩展。
  const hop0Winners = resolveMutexGroups(hop0Candidates);
  const hop0WinnerIds = new Set(hop0Winners.map((item) => item.entry.entityId));
  const hop1Ids = new Set<string>();
  const hop1Candidates: ActivatedEntry[] = [];

  for (const winner of hop0Winners) {
    const relatedIds = winner.entry.trigger?.relatedEntityIds;
    if (relatedIds === undefined) continue;
    for (const relatedId of relatedIds) {
      if (hop0WinnerIds.has(relatedId) || hop1Ids.has(relatedId)) continue;
      const related = entriesById.get(relatedId);
      if (related === undefined) continue;
      hop1Ids.add(relatedId);
      hop1Candidates.push({
        entry: related,
        tier: ActivationTier.OneHop,
        priority: normalizedPriority(related.trigger?.priority),
        matchScore: 0,
        estimatedChars: normalizedEstimatedChars(related.estimatedChars),
        group: normalizedGroup(related.trigger?.group),
      });
    }
  }

  // 合并 0 跳胜出者与至多 1 跳扩展后再次裁定互斥组，并按确定性顺序预算裁剪。
  const finalCandidates = resolveMutexGroups([...hop0Winners, ...hop1Candidates]);
  const selected: string[] = [];
  let usedChars = 0;
  for (const candidate of finalCandidates) {
    if (usedChars + candidate.estimatedChars > maxBudgetChars) continue;
    usedChars += candidate.estimatedChars;
    selected.push(candidate.entry.entityId);
  }
  return selected;
}
