import type {
  BookFact,
  BookLorebookTrigger,
  BookPoint,
  BookSaveFactRequest,
  BookWorkspaceListing,
  WorkspacePortClient,
} from "@zhibi/book/client";
import { privateNoteRanges } from "@zhibi/narrative";
import {
  detectBlueprintDrift,
  exactSpan,
  normalizeMutableSlot,
  type BlueprintDriftNotice,
  type BlueprintEntityKind,
  type ChapterSealBundle,
  type StoryDirectorBlueprint,
} from "../shared/studio-contract.js";
import type { StudioClient } from "./studio-client.js";
import { collectReservedEntityIds, suggestEntityId } from "./StudioFactForm.js";

export interface SeedBlueprintToBookCodexInput {
  readonly client: WorkspacePortClient;
  readonly listing: BookWorkspaceListing;
  readonly chapterId: string;
  readonly blueprint: StoryDirectorBlueprint;
}

export interface SeedBlueprintResult {
  readonly seededEntities: number;
  readonly seededFacts: number;
  readonly styleSaved: boolean;
  readonly warnings: readonly string[];
}

export interface AutoSealAndSyncChapterInput {
  readonly studioClient: StudioClient;
  readonly bookClient: WorkspacePortClient;
  readonly listing: BookWorkspaceListing;
  readonly chapterId: string;
  readonly profileId: string;
  readonly blueprint?: StoryDirectorBlueprint | null;
  readonly chapterOrder?: number;
  readonly baselineAdoptedBody?: string;
}

export interface AutoSealAndSyncResult {
  readonly seal: ChapterSealBundle;
  readonly syncedCount: number;
  readonly warnings: readonly string[];
  readonly driftNotice: BlueprintDriftNotice | null;
}

function normalizeSuggestKind(kind: BlueprintEntityKind | "concept"): string {
  if (kind === "item") return "object";
  if (kind === "organization") return "faction";
  if (kind === "concept") return "rule";
  return kind;
}

/** 从动态状态主体名推断新实体的默认类型，避免将“林氏集团/林家”等势力误归为角色。 */
function inferEntityKindFromSubject(entityName: string): SyncFactItem["entityKind"] {
  const trimmed = entityName.trim();
  if (/(?:家|氏|集团|公司|宗|门|阁|行|会|局|殿|帮|院)$/u.test(trimmed)) return "organization";
  if (/(?:街|巷|城|站|楼|馆|山|室|市|祠堂|祖宅)$/u.test(trimmed)) return "place";
  if (/(?:表|剑|刀|牌|戒|镜|印|丹|符|钟)$/u.test(trimmed)) return "item";
  return "character";
}

function buildPublicEntitySummary(
  roleLabel: string,
  publicSummary: string,
  voiceCatchphrase?: string,
): string {
  const parts: string[] = [];
  const trimmedRole = roleLabel.trim();
  const trimmedSummary = publicSummary.trim();
  const trimmedCatchphrase = voiceCatchphrase?.trim() ?? "";

  if (trimmedRole.length > 0 && !trimmedSummary.includes(trimmedRole)) {
    parts.push(`【${trimmedRole}】`);
  }
  if (trimmedSummary.length > 0) {
    parts.push(trimmedSummary);
  }
  if (trimmedCatchphrase.length > 0 && !trimmedSummary.includes(trimmedCatchphrase)) {
    parts.push(`说话口癖：「${trimmedCatchphrase}」`);
  }
  return parts.join(" ").trim();
}

/**
 * 将总导演立项蓝图写入本书真源：
 * 1. 核心角色/器物/势力/规则写入 `codex/*.yaml`（明牌全员可知；隐藏底牌严格设 `readerFrom: null` 与 `knowledge: { learned: [] }`，防止提前泄底）；
 * 2. 若包含爆款拆书基因，写入本书爆款网感文风（`examples: []`）。
 */
export async function seedBlueprintToBookCodex({
  client,
  listing,
  chapterId,
  blueprint,
}: SeedBlueprintToBookCodexInput): Promise<SeedBlueprintResult> {
  const reserved = new Set(collectReservedEntityIds(listing));
  const knownByName = new Map<string, string>();
  const knownHashById = new Map<string, string>();
  for (const ent of listing.entities) {
    knownByName.set(ent.name.trim(), ent.id);
  }

  const startPoint: BookPoint = { chapter: chapterId, edge: "start" };
  let seededEntities = 0;
  let seededFacts = 0;
  let seenCharacter = false;
  const warnings: string[] = [];

  for (const entity of blueprint.entities) {
    const name = entity.name.trim();
    if (name.length === 0) continue;

    const publicText = buildPublicEntitySummary(
      entity.roleLabel,
      entity.publicSummary,
      entity.voiceCatchphrase,
    );
    const secretText = entity.secretTrumpCard?.trim() ?? "";
    if (publicText.length === 0 && secretText.length === 0) continue;

    const isProtagonist =
      (entity.kind === "character" && !seenCharacter) ||
      entity.roleLabel.includes("主角");
    if (entity.kind === "character") seenCharacter = true;
    const newEntityLorebook: BookLorebookTrigger = isProtagonist
      ? { constant: true, priority: 100 }
      : { sticky: 3, priority: 80 };

    let targetEntityId = knownByName.get(name);
    let expectedFileHash: string | null = null;
    let isNewEntity = false;

    if (targetEntityId !== undefined) {
      const cachedHash = knownHashById.get(targetEntityId);
      if (cachedHash !== undefined) {
        expectedFileHash = cachedHash;
      } else {
        const doc = await client.read({ id: targetEntityId });
        if (doc.kind !== "entity") {
          warnings.push(`「${name}」已有设定文件暂不可读，已跳过写入。`);
          continue;
        }
        expectedFileHash = doc.fileHashHex;
        knownHashById.set(targetEntityId, doc.fileHashHex);
      }
    } else {
      targetEntityId = suggestEntityId(normalizeSuggestKind(entity.kind), reserved);
      reserved.add(targetEntityId);
      expectedFileHash = null;
      isNewEntity = true;
    }

    let entityTouched = false;

    // 1. 写入公开明牌设定（读者与角色自第一章章首起可见）
    if (publicText.length > 0) {
      const publicReq: BookSaveFactRequest = {
        mountId: listing.mountId,
        entityId: targetEntityId,
        expectedFileHash,
        ...(expectedFileHash === null
          ? { newEntity: { name, kind: entity.kind, lorebook: newEntityLorebook } }
          : {}),
        fact: {
          id: `f_${crypto.randomUUID()}`,
          slot: "基础人设",
          text: publicText,
          validFrom: startPoint,
          readerFrom: startPoint,
          knowledge: {
            learned: [],
            commonFrom: startPoint,
          },
          source: "author",
        },
      };
      const res = await client.saveFact(publicReq);
      if (res.status === "saved" && res.fileHashHex !== null) {
        expectedFileHash = res.fileHashHex;
        knownHashById.set(targetEntityId, res.fileHashHex);
        knownByName.set(name, targetEntityId);
        seededFacts += 1;
        entityTouched = true;
      } else {
        warnings.push(`「${name}」公开人设未写入：${res.message}`);
        if (isNewEntity) continue;
      }
    }

    // 2. 写入隐藏底牌（严格 readerFrom: null、knowledge.learned: []，永不提前泄底）
    if (secretText.length > 0) {
      const secretReq: BookSaveFactRequest = {
        mountId: listing.mountId,
        entityId: targetEntityId,
        expectedFileHash,
        ...(expectedFileHash === null
          ? { newEntity: { name, kind: entity.kind, lorebook: newEntityLorebook } }
          : {}),
        fact: {
          id: `f_${crypto.randomUUID()}`,
          slot: "隐藏底牌",
          text: secretText,
          validFrom: startPoint,
          readerFrom: null,
          knowledge: {
            learned: [],
          },
          source: "author",
        },
      };
      const res = await client.saveFact(secretReq);
      if (res.status === "saved" && res.fileHashHex !== null) {
        knownHashById.set(targetEntityId, res.fileHashHex);
        knownByName.set(name, targetEntityId);
        seededFacts += 1;
        entityTouched = true;
      } else {
        warnings.push(`「${name}」隐藏底牌未写入：${res.message}`);
      }
    }

    if (entityTouched) seededEntities += 1;
  }

  let styleSaved = false;
  const dna = blueprint.referenceDna;
  if (dna !== undefined) {
    if (listing.styles.present && listing.styles.fileHashHex === null) {
      warnings.push("当前 styles.yaml 状态异常，未能自动写入拆书爆款网感文风。");
    } else {
      const directives = [
        dna.openingFormula.trim() ? `开篇公式：${dna.openingFormula.trim()}` : "",
        dna.sentenceRhythm.trim() ? `短句节奏：${dna.sentenceRhythm.trim()}` : "",
        dna.payoffCadence.trim() ? `爽点压拉：${dna.payoffCadence.trim()}` : "",
        dna.hookPattern.trim() ? `章末钩子：${dna.hookPattern.trim()}` : "",
      ].filter((line) => line.length > 0);
      const bannedTerms = Array.from(
        new Set(dna.antiLiteraryBans.map((term) => term.trim()).filter((term) => term.length > 0)),
      );
      const titleSuffix = dna.sourceTitle.trim().slice(0, 24);
      const profileName = titleSuffix.length > 0 ? `爆款拆书网感 · ${titleSuffix}` : "爆款拆书网感";
      const existingProfile = listing.styles.profiles.find(
        (profile) => profile.id === "s_director_hit_dna" || profile.name === profileName,
      );
      const styleId = existingProfile?.id ?? "s_director_hit_dna";

      const styleRes = await client.saveStyle({
        mountId: listing.mountId,
        expectedFileHash: listing.styles.fileHashHex,
        profile: {
          id: styleId,
          name: profileName,
          directives,
          bannedTerms,
          examples: [],
        },
      });
      if (styleRes.status === "saved") {
        styleSaved = true;
      } else {
        warnings.push(`拆书网感文风未写入：${styleRes.message}`);
      }
    }
  }

  return { seededEntities, seededFacts, styleSaved, warnings };
}

interface SyncFactItem {
  readonly entityName: string;
  readonly entityId?: string;
  readonly entityKind: "character" | "place" | "item" | "organization" | "concept" | "rule";
  slot?: string;
  canonicalSlot: string;
  readonly text: string;
  readonly quote: string;
}

/**
 * 章节采纳落盘后在后台静默执行封章与设定同步：
 * 1. 仅挑选 `quoteVerified === true` 的高置信度提案与动态状态更新（去重后合并写入）；
 * 2. 对既有实体的可变状态槽位自动执行双时态 `validTo` 归档，再写入最新状态；
 * 3. 若提供蓝图与章序，执行手改剧情与终局状态漂移检测。
 */
export async function autoSealAndSyncChapter({
  studioClient,
  bookClient,
  listing,
  chapterId,
  profileId,
  blueprint,
  chapterOrder,
  baselineAdoptedBody,
}: AutoSealAndSyncChapterInput): Promise<AutoSealAndSyncResult> {
  const seal = await studioClient.sealChapter({ chapterId, profileId });
  const syncItems: SyncFactItem[] = [];

  for (const proposal of seal.factProposals) {
    if (proposal.quoteVerified !== true) continue;
    const entityName = proposal.entityName.trim();
    const text = proposal.text.trim();
    if (entityName.length === 0 || text.length === 0) continue;
    const rawSlot = proposal.slot?.trim() ?? "";
    const canonicalSlot = rawSlot ? normalizeMutableSlot(rawSlot) : "";
    const duplicate = syncItems.some(
      (item) =>
        item.entityName === entityName &&
        item.text === text &&
        (item.canonicalSlot === canonicalSlot || (item.slot ?? "") === rawSlot),
    );
    if (duplicate) continue;
    syncItems.push({
      entityName,
      ...(proposal.entityId ? { entityId: proposal.entityId } : {}),
      entityKind: proposal.entityKind,
      ...(rawSlot ? { slot: rawSlot } : {}),
      canonicalSlot,
      text,
      quote: proposal.quote,
    });
  }

  for (const upd of seal.stateUpdates ?? []) {
    if (upd.quoteVerified !== true) continue;
    const entityName = upd.subject.trim();
    const rawSlot = upd.slot.trim();
    const value = upd.value.trim();
    if (entityName.length === 0 || rawSlot.length === 0 || value.length === 0) continue;
    const canonicalSlot = normalizeMutableSlot(rawSlot);
    const effectiveSlot = canonicalSlot || rawSlot;
    const baseText = value.startsWith(rawSlot) ? value : `${rawSlot}：${value}`;
    const text = upd.asOfTime?.trim() ? `${baseText}（截至 ${upd.asOfTime.trim()}）` : baseText;

    const existingSame = syncItems.find((item) => {
      if (item.entityName !== entityName) return false;
      if (item.text === text) return true;
      if (
        canonicalSlot.length > 0 &&
        item.canonicalSlot === canonicalSlot &&
        (item.text.includes(value) || text.includes(item.text))
      ) {
        return true;
      }
      return false;
    });
    if (existingSame !== undefined) {
      if (!existingSame.slot && effectiveSlot.length > 0) {
        existingSame.slot = effectiveSlot;
        existingSame.canonicalSlot = canonicalSlot;
      }
      continue;
    }

    syncItems.push({
      entityName,
      entityKind: inferEntityKindFromSubject(entityName),
      slot: effectiveSlot,
      canonicalSlot,
      text,
      quote: upd.quote,
    });
  }

  const needChapterDoc = syncItems.length > 0 || (blueprint != null && chapterOrder !== undefined);
  const chapterDoc = needChapterDoc ? await bookClient.read({ id: seal.chapterId }) : null;
  const chapterBody = chapterDoc?.kind === "chapter" ? chapterDoc.body : null;
  const chapterHash = chapterDoc?.kind === "chapter" ? chapterDoc.fileHashHex : null;
  const privateRanges = chapterBody !== null ? privateNoteRanges(chapterBody) : [];

  const reserved = new Set(collectReservedEntityIds(listing));
  const knownById = new Map<string, { id: string; fileHashHex: string; facts: BookFact[] }>();
  const knownByName = new Map<string, string>();
  for (const ent of listing.entities) {
    knownByName.set(ent.name.trim(), ent.id);
  }

  let syncedCount = 0;
  const warnings: string[] = [];
  const anchorPoint: BookPoint = { chapter: seal.chapterId, edge: "end" };
  const chapterRank = new Map(listing.chapters.map((ch, idx) => [ch.id, idx]));
  const currentChapterRank = chapterRank.get(seal.chapterId) ?? -1;

  for (const item of syncItems) {
    const { entityName, text: factText } = item;

    let targetEntityId =
      (item.entityId && listing.entities.some((ent) => ent.id === item.entityId)
        ? item.entityId
        : undefined) ?? knownByName.get(entityName);
    let expectedFileHash: string | null = null;
    let cachedEntity: { id: string; fileHashHex: string; facts: BookFact[] } | undefined;

    if (targetEntityId !== undefined) {
      cachedEntity = knownById.get(targetEntityId);
      if (cachedEntity !== undefined) {
        expectedFileHash = cachedEntity.fileHashHex;
      } else {
        const doc = await bookClient.read({ id: targetEntityId });
        if (doc.kind !== "entity") {
          warnings.push(`「${entityName}」实体文件暂不可读`);
          continue;
        }
        expectedFileHash = doc.fileHashHex;
        cachedEntity = { id: doc.id, fileHashHex: doc.fileHashHex, facts: [...doc.facts] };
        knownById.set(targetEntityId, cachedEntity);
      }
    } else {
      targetEntityId = suggestEntityId(normalizeSuggestKind(item.entityKind), reserved);
      reserved.add(targetEntityId);
    }

    // 双时态 validTo 自动归档：仅归档严格早于当前章的同槽位旧活跃事实，防止逆序重封章误写 validTo <= validFrom
    const mutableSlot = item.slot ? normalizeMutableSlot(item.slot) : "";
    if (expectedFileHash !== null && cachedEntity !== undefined && mutableSlot.length > 0 && currentChapterRank >= 0) {
      const staleFacts = cachedEntity.facts.filter((fact) => {
        if (fact.slot === undefined || normalizeMutableSlot(fact.slot) !== mutableSlot) return false;
        if (fact.validTo !== undefined || fact.readerFrom === null) return false;
        const factRank = chapterRank.get(fact.validFrom.chapter);
        return factRank !== undefined && factRank < currentChapterRank;
      });
      for (const oldFact of staleFacts) {
        const archivedFact: BookFact = {
          ...oldFact,
          validTo: anchorPoint,
        };
        const archiveRes = await bookClient.saveFact({
          mountId: listing.mountId,
          entityId: targetEntityId,
          expectedFileHash,
          fact: archivedFact,
        });
        if (archiveRes.status === "saved" && archiveRes.fileHashHex !== null) {
          expectedFileHash = archiveRes.fileHashHex;
          cachedEntity.fileHashHex = archiveRes.fileHashHex;
          cachedEntity.facts = cachedEntity.facts.map((fact) =>
            fact.id === oldFact.id ? archivedFact : fact,
          );
        } else {
          warnings.push(`「${entityName}」旧状态「${oldFact.slot ?? mutableSlot}」未自动归档：${archiveRes.message}`);
        }
      }
    }

    let factSource: BookSaveFactRequest["fact"]["source"] = "author";
    let sourceFileHash: string | undefined;
    const rawQuote = item.quote.trim();
    if (chapterBody !== null && chapterHash !== null && rawQuote.length > 0) {
      const idx = chapterBody.indexOf(item.quote);
      const unique = idx >= 0 && chapterBody.indexOf(item.quote, idx + 1) === -1;
      const hitsPrivate =
        idx >= 0 &&
        privateRanges.some((range) => idx < range.toU16 && idx + item.quote.length > range.fromU16);
      if (unique && !hitsPrivate) {
        const span = exactSpan(chapterBody, idx, idx + item.quote.length);
        factSource = {
          chapter: seal.chapterId,
          quote: span.quote,
          ...(span.prefix ? { prefix: span.prefix } : {}),
          ...(span.suffix ? { suffix: span.suffix } : {}),
        };
        sourceFileHash = chapterHash;
      }
    }

    const newFact: BookFact = {
      id: `f_${crypto.randomUUID()}`,
      ...(item.slot?.trim() ? { slot: item.slot.trim() } : {}),
      text: factText,
      validFrom: anchorPoint,
      readerFrom: anchorPoint,
      knowledge: {
        learned: [],
        commonFrom: anchorPoint,
      },
      source: factSource,
    };

    const req: BookSaveFactRequest = {
      mountId: listing.mountId,
      entityId: targetEntityId,
      expectedFileHash,
      ...(expectedFileHash === null ? { newEntity: { name: entityName, kind: item.entityKind } } : {}),
      ...(sourceFileHash !== undefined ? { sourceFileHash } : {}),
      fact: newFact,
    };

    const res = await bookClient.saveFact(req);
    if (res.status === "saved" && res.fileHashHex !== null) {
      syncedCount += 1;
      const nextFacts = cachedEntity !== undefined ? [...cachedEntity.facts, newFact] : [newFact];
      knownById.set(targetEntityId, { id: targetEntityId, fileHashHex: res.fileHashHex, facts: nextFacts });
      knownByName.set(entityName, targetEntityId);
    } else {
      warnings.push(`「${entityName}」${res.message}`);
    }
  }

  const driftNotice: BlueprintDriftNotice | null =
    blueprint != null && chapterOrder !== undefined && chapterBody !== null
      ? detectBlueprintDrift({
          chapterOrder,
          chapterBody,
          ...(baselineAdoptedBody !== undefined ? { baselineAdoptedBody } : {}),
          seal,
          blueprint,
        })
      : null;

  return { seal, syncedCount, warnings, driftNotice };
}
