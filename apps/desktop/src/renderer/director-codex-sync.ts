import type {
  BookFact,
  BookLorebookTrigger,
  BookPoint,
  BookSaveFactRequest,
  BookWorkspaceListing,
  WorkspacePortClient,
} from "@zhibi/book/client";
import { privateNoteRanges, stripPrivateNoteLines } from "@zhibi/narrative";
import {
  detectBlueprintDrift,
  exactSpan,
  locateSpan,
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
  // 多章旧书接管时，绝不把后段章节才揭露的身份或设定倒填成第一章首行全员皆知；
  // 优先定位首个包含该公开简介的章节末，否则锚定在接管边界（既有末章末）。
  const chapterPublicBodies: Array<{ readonly id: string; readonly cleanBody: string }> = [];
  if (listing.chapters.length > 1) {
    for (const ch of listing.chapters) {
      const chDoc = await client.read({ id: ch.id }).catch(() => null);
      if (chDoc?.kind === "chapter") {
        chapterPublicBodies.push({ id: ch.id, cleanBody: stripPrivateNoteLines(chDoc.body) });
      }
    }
  }
  const resolveSeedPublicAnchor = (publicSummary: string): BookPoint => {
    if (listing.chapters.length <= 1 || chapterPublicBodies.length === 0) return startPoint;
    const summaryTrimmed = publicSummary.trim();
    if (summaryTrimmed.length > 0) {
      const firstBody = chapterPublicBodies[0]!;
      if (firstBody.cleanBody.includes(summaryTrimmed)) {
        return { chapter: firstBody.id, edge: "start" };
      }
      const matched = chapterPublicBodies.find((item) => item.cleanBody.includes(summaryTrimmed));
      if (matched !== undefined) {
        return { chapter: matched.id, edge: "end" };
      }
    }
    return { chapter: listing.chapters[listing.chapters.length - 1]!.id, edge: "end" };
  };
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
    let existingFacts: readonly BookFact[] = [];
    let isNewEntity = false;

    if (targetEntityId !== undefined) {
      const doc = await client.read({ id: targetEntityId });
      if (doc.kind !== "entity") {
        warnings.push(`「${name}」已有设定文件暂不可读，已跳过写入。`);
        continue;
      }
      expectedFileHash = doc.fileHashHex;
      existingFacts = doc.facts;
      knownHashById.set(targetEntityId, doc.fileHashHex);
    } else {
      targetEntityId = suggestEntityId(normalizeSuggestKind(entity.kind), reserved);
      reserved.add(targetEntityId);
      expectedFileHash = null;
      isNewEntity = true;
    }

    let entityTouched = false;

    // 1. 写入公开明牌设定（绝不覆盖作者在既有实体上已维护的「基础人设」）
    if (publicText.length > 0) {
      const sameSlotPublic = existingFacts.find(
        (fact) => fact.slot === "基础人设" && fact.readerFrom !== null,
      );
      if (sameSlotPublic !== undefined) {
        // 既有实体已存在公开人设，保留作者设定避免静默覆盖。
      } else {
        const entityPublicAnchor = resolveSeedPublicAnchor(entity.publicSummary);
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
            validFrom: entityPublicAnchor,
            readerFrom: entityPublicAnchor,
            knowledge: {
              learned: [],
              commonFrom: entityPublicAnchor,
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
    }

    // 2. 写入隐藏底牌（严格 readerFrom: null、knowledge.learned: []；绝不覆盖作者已有底牌）
    if (secretText.length > 0) {
      const sameSlotSecret = existingFacts.find(
        (fact) => fact.slot === "隐藏底牌" && fact.readerFrom === null,
      );
      if (sameSlotSecret !== undefined) {
        // 既有实体已存在隐藏底牌，保留作者设定避免静默覆盖。
      } else {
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

const SOLO_PRIVATE_KNOWLEDGE_RE =
  /(?:独自|悄悄|暗自|默默|暗中|私下|偷偷|不让人知|无人知晓|无人看见|心里|心中|心底|心想|暗想|默念|默记|背下)/u;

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
  const sealHashFresh = chapterHash !== null && seal.fileHashHex === chapterHash;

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
  const hasRestrictedChapterPov =
    chapterDoc?.kind === "chapter" &&
    ((chapterDoc.pov !== null && chapterDoc.pov.mode !== "omniscient") ||
      chapterDoc.povChanges.some((pc) => pc.pov.mode !== "omniscient"));
  const chapterPovEntity =
    chapterDoc?.kind === "chapter" && chapterDoc.pov !== null && chapterDoc.pov.mode !== "omniscient"
      ? chapterDoc.pov.entity
      : undefined;

  for (const item of syncItems) {
    const { entityName, text: factText } = item;

    // 严禁在封章哈希过期、引文失效、重复或命中 %% 私密行时降级为 source: "author" 自动落盘。
    let factSource: BookSaveFactRequest["fact"]["source"] | null = null;
    let sourceFileHash: string | undefined;
    const rawQuote = item.quote.trim();
    if (sealHashFresh && chapterBody !== null && chapterHash !== null && rawQuote.length > 0) {
      const idx = chapterBody.indexOf(item.quote);
      const unique = idx >= 0 && chapterBody.indexOf(item.quote, idx + 1) === -1;
      const hitsPrivate =
        idx >= 0 &&
        privateRanges.some((range) => idx < range.toU16 && idx + item.quote.length > range.fromU16);
      if (unique && !hitsPrivate) {
        const span = exactSpan(chapterBody, idx, idx + item.quote.length);
        // quote 已确认全文唯一，不保存相邻 prefix/suffix，避免把紧邻的 %% 私密行带入 codex/*.yaml。
        const ref = {
          chapter: seal.chapterId,
          quote: span.quote,
        };
        if (locateSpan(chapterBody, { from: span.from, to: span.to, quote: span.quote, prefix: "", suffix: "" }, true) !== null) {
          factSource = ref;
          sourceFileHash = chapterHash;
        }
      }
    }
    if (factSource === null || sourceFileHash === undefined) {
      warnings.push(`「${entityName}」引文已变化或位于私密批注，已跳过自动写入设定库`);
      continue;
    }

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

    // 双时态区间自洽维护 + 无槽重封幂等去重 + 单实体原子归档与写新事实。
    const mutableSlot = item.slot ? normalizeMutableSlot(item.slot) : "";
    let sameChapterFact: BookFact | undefined;
    let earliestLaterFact: BookFact | undefined;
    let earliestLaterRank = Infinity;
    let archivedFacts: BookFact[] = [];
    if (cachedEntity !== undefined && mutableSlot.length > 0 && currentChapterRank >= 0) {
      const slotFacts = cachedEntity.facts.filter(
        (fact) =>
          fact.slot !== undefined &&
          normalizeMutableSlot(fact.slot) === mutableSlot &&
          fact.readerFrom !== null,
      );
      sameChapterFact = slotFacts.find(
        (fact) =>
          chapterRank.get(fact.validFrom.chapter) === currentChapterRank &&
          fact.source !== "author" &&
          "edge" in fact.validFrom &&
          fact.validFrom.edge === "end",
      );
      for (const fact of slotFacts) {
        const factRank = chapterRank.get(fact.validFrom.chapter);
        if (factRank !== undefined && factRank > currentChapterRank && factRank < earliestLaterRank) {
          earliestLaterRank = factRank;
          earliestLaterFact = fact;
        }
      }

      if (expectedFileHash !== null) {
        const staleFacts = slotFacts.filter((fact) => {
          const factRank = chapterRank.get(fact.validFrom.chapter);
          if (factRank === undefined || factRank >= currentChapterRank) return false;
          if (fact.validTo === undefined) return true;
          const validToRank = chapterRank.get(fact.validTo.chapter);
          return validToRank !== undefined && validToRank > currentChapterRank;
        });
        archivedFacts = staleFacts.map((oldFact) => ({
          ...oldFact,
          validTo: anchorPoint,
        }));
      }
    } else if (cachedEntity !== undefined && mutableSlot.length === 0) {
      const rawSlot = item.slot?.trim() ?? "";
      const existingSlotless = cachedEntity.facts.find((fact) => {
        if (fact.source === "author") return false;
        if (fact.validFrom.chapter !== seal.chapterId) return false;
        if ((fact.slot ?? "") !== rawSlot) return false;
        if (fact.text.trim() === factText.trim()) return true;
        return typeof fact.source === "object" && fact.source.chapter === seal.chapterId && fact.source.quote === factSource.quote;
      });
      if (existingSlotless !== undefined) {
        if (existingSlotless.text.trim() === factText.trim()) {
          // 同一章同引文同内容的无槽事实已存在，幂等跳过避免重复入库。
          continue;
        }
        sameChapterFact = existingSlotless;
      }
    }

    // 受限视角章节或含个人心底独知标记的引文绝不升级为全员 commonFrom，仅授予视角人/主体角色本人。
    const isSoloKnowledge =
      hasRestrictedChapterPov ||
      SOLO_PRIVATE_KNOWLEDGE_RE.test(item.quote) ||
      SOLO_PRIVATE_KNOWLEDGE_RE.test(factText);
    const knowledge: BookFact["knowledge"] = (() => {
      if (!isSoloKnowledge) {
        return {
          learned: [],
          commonFrom: anchorPoint,
        };
      }
      const knowers = new Set<string>();
      if (chapterPovEntity !== undefined) knowers.add(chapterPovEntity);
      if (item.entityKind === "character") knowers.add(targetEntityId);
      return {
        learned: [...knowers].map((who) => ({ who, at: anchorPoint })),
      };
    })();

    const newFact: BookFact = {
      id: sameChapterFact?.id ?? `f_${crypto.randomUUID()}`,
      ...(item.slot?.trim() ? { slot: item.slot.trim() } : {}),
      text: factText,
      validFrom: anchorPoint,
      ...(earliestLaterFact !== undefined ? { validTo: earliestLaterFact.validFrom } : {}),
      readerFrom: anchorPoint,
      knowledge,
      source: factSource,
    };

    const req: BookSaveFactRequest = {
      mountId: listing.mountId,
      entityId: targetEntityId,
      expectedFileHash,
      ...(expectedFileHash === null ? { newEntity: { name: entityName, kind: item.entityKind } } : {}),
      ...(archivedFacts.length > 0 && expectedFileHash !== null ? { archiveFacts: archivedFacts } : {}),
      sourceFileHash,
      fact: newFact,
    };

    const res = await bookClient.saveFact(req);
    if (res.status === "saved" && res.fileHashHex !== null) {
      syncedCount += 1;
      const archivedById = new Map(archivedFacts.map((f) => [f.id, f]));
      const nextFacts = cachedEntity !== undefined
        ? (() => {
            const withArchived = cachedEntity.facts.map((fact) => archivedById.get(fact.id) ?? fact);
            return sameChapterFact !== undefined
              ? withArchived.map((fact) => (fact.id === sameChapterFact!.id ? newFact : fact))
              : [...withArchived, newFact];
          })()
        : [newFact];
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
