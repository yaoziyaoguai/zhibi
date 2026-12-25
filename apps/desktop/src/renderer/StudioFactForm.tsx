import { useMemo, useRef, useState, type FormEvent } from "react";
import type {
  BookChapterSummary,
  BookEntityDocument,
  BookFact,
  BookPoint,
  BookQuoteRef,
  BookSaveFactRequest,
  BookWorkspaceListing,
  WorkspacePortClient,
} from "@zhibi/book/client";
import type { ExactSpan, OfficialTarget } from "../shared/studio-contract.js";
import { errorMessage } from "./chapter-session.js";

type FactSource = OfficialTarget & { readonly span: ExactSpan };
type Learned = { readonly key: number; readonly who: string; readonly at: string };

export type FactFormAuthorMode =
  | { readonly kind: "create-entity" }
  | { readonly kind: "add-fact"; readonly entity: BookEntityDocument }
  | { readonly kind: "edit-fact"; readonly entity: BookEntityDocument; readonly factId: string };

const ENTITY_KIND_PREFIXES: Readonly<Record<string, string>> = {
  character: "char",
  place: "place",
  object: "item",
  faction: "faction",
  rule: "rule",
};

export function anchorableChapters(
  chapters: ReadonlyArray<BookChapterSummary>,
): ReadonlyArray<BookChapterSummary> {
  return chapters.filter((chapter) => !chapter.hasOrderConflict);
}

export function collectReservedEntityIds(
  listing: Pick<BookWorkspaceListing, "entities" | "pausedEntityIds" | "chapters" | "diagnostics">,
): ReadonlySet<string> {
  const ids = new Set<string>();
  for (const item of listing.entities) ids.add(item.id);
  for (const item of listing.pausedEntityIds) ids.add(item.id);
  for (const item of listing.chapters) ids.add(item.id);
  for (const item of listing.diagnostics) {
    if (item.chapterId !== undefined) ids.add(item.chapterId);
    if (item.entityId !== undefined) ids.add(item.entityId);
  }
  return ids;
}

export function suggestEntityId(
  kind: string,
  reservedIds: ReadonlySet<string>,
  randomSuffix: () => string = () => crypto.randomUUID().replace(/-/g, "").slice(0, 8),
): string {
  const prefix = ENTITY_KIND_PREFIXES[kind] ?? "item";
  for (let attempt = 0; attempt < 32; attempt++) {
    const candidate = `e_${prefix}_${randomSuffix()}`;
    if (!reservedIds.has(candidate)) return candidate;
  }
  return `e_${prefix}_${Date.now().toString(36)}`;
}

export function validateNewEntityId(
  rawId: string,
  reservedIds: ReadonlySet<string>,
): string | null {
  const trimmed = rawId.trim();
  if (trimmed.length === 0) return "请填写实体 ID。";
  if (trimmed.length > 120) return "实体 ID 过长，请控制在 120 字符以内。";
  if (
    trimmed === "." ||
    trimmed === ".." ||
    trimmed.startsWith(".") ||
    trimmed.includes("/") ||
    trimmed.includes("\\") ||
    /[\u0000-\u001f\u007f]/.test(trimmed)
  ) {
    return "实体 ID 不能包含路径分隔符、控制字符或以点开头。";
  }
  if (reservedIds.has(trimmed)) return `标识「${trimmed}」已存在，请换一个实体 ID。`;
  return null;
}

export function chapterPoint(value: string): BookPoint {
  const separator = value.lastIndexOf("/");
  const chapter = value.slice(0, separator);
  const edge = value.slice(separator + 1);
  if (separator < 1 || (edge !== "start" && edge !== "end")) throw new Error("请选择有效的章首或章尾。");
  return { chapter, edge };
}

export function StudioPointOptions({ chapters }: { chapters: BookWorkspaceListing["chapters"] }) {
  return anchorableChapters(chapters).flatMap((chapter) => [
    <option key={`${chapter.id}/start`} value={`${chapter.id}/start`}>《{chapter.title}》章首</option>,
    <option key={`${chapter.id}/end`} value={`${chapter.id}/end`}>《{chapter.title}》章尾</option>,
  ]);
}

function formatOriginalPointOption(at: BookPoint, chapterTitles: ReadonlyMap<string, string>): string {
  const title = chapterTitles.get(at.chapter);
  const chapterLabel = title && title.trim().length > 0 ? `《${title.trim()}》` : at.chapter;
  if ("edge" in at) {
    return `${chapterLabel}${at.edge === "start" ? "章首" : "章尾"}（原时点）`;
  }
  const excerpt = at.after.replace(/\s+/g, " ").trim();
  const clipped = Array.from(excerpt).length > 20 ? `${Array.from(excerpt).slice(0, 20).join("")}…` : excerpt;
  return `${chapterLabel}「${clipped}」之后`;
}

export interface BuildAuthorFactRequestInput {
  readonly mountId: string;
  readonly mode: FactFormAuthorMode;
  readonly reservedIds: ReadonlySet<string>;
  readonly newEntity?: { readonly id: string; readonly name: string; readonly kind: string };
  readonly text: string;
  readonly slot: string;
  readonly validFrom: BookPoint;
  readonly validTo?: BookPoint;
  readonly readerFrom: BookPoint | null;
  readonly commonFrom?: BookPoint;
  readonly learned: readonly { readonly who: string; readonly at: BookPoint }[];
  readonly newFactId?: string;
}

/** 按既有 book 契约构造作者直接登记或修订事实的 saveFact 请求，严禁伪造引用。 */
export function buildAuthorSaveFactRequest(input: BuildAuthorFactRequestInput): BookSaveFactRequest {
  const text = input.text.trim();
  if (text.length === 0) throw new Error("事实内容不能为空。");
  const known = input.learned.filter((row) => row.who.trim() !== "");
  if (known.length !== input.learned.length) throw new Error("请为每一条知情记录选择人物，或移除空记录。");
  if (new Set(known.map((row) => row.who)).size !== known.length) throw new Error("每个人只需登记一次知情时点。");

  const slot = input.slot.trim();
  const knowledge: BookFact["knowledge"] = {
    learned: known.map((row) => ({ who: row.who, at: row.at })),
    ...(input.commonFrom === undefined ? {} : { commonFrom: input.commonFrom }),
  };

  if (input.mode.kind === "create-entity") {
    const idRaw = input.newEntity?.id ?? "";
    const idError = validateNewEntityId(idRaw, input.reservedIds);
    if (idError !== null) throw new Error(idError);
    const name = input.newEntity?.name.trim() ?? "";
    if (name.length === 0) throw new Error("请填写人物或设定名称。");
    const kind = input.newEntity?.kind.trim() ?? "";
    if (kind.length === 0) throw new Error("请选择设定类型。");
    return {
      mountId: input.mountId,
      entityId: idRaw.trim(),
      expectedFileHash: null,
      newEntity: { name, kind },
      fact: {
        id: input.newFactId ?? `f_${crypto.randomUUID()}`,
        ...(slot.length === 0 ? {} : { slot }),
        text,
        validFrom: input.validFrom,
        ...(input.validTo === undefined ? {} : { validTo: input.validTo }),
        readerFrom: input.readerFrom,
        knowledge,
        source: "author",
      },
    };
  }

  const entity = input.mode.entity;
  if (input.mode.kind === "add-fact") {
    return {
      mountId: input.mountId,
      entityId: entity.id,
      expectedFileHash: entity.fileHashHex,
      fact: {
        id: input.newFactId ?? `f_${crypto.randomUUID()}`,
        ...(slot.length === 0 ? {} : { slot }),
        text,
        validFrom: input.validFrom,
        ...(input.validTo === undefined ? {} : { validTo: input.validTo }),
        readerFrom: input.readerFrom,
        knowledge,
        source: "author",
      },
    };
  }

  const { factId } = input.mode;
  const existing = entity.facts.find((item) => item.id === factId);
  if (existing === undefined) {
    throw new Error("待修订的设定条目已不存在，请重新读取实体后再试。");
  }
  return {
    mountId: input.mountId,
    entityId: entity.id,
    expectedFileHash: entity.fileHashHex,
    fact: {
      id: existing.id,
      ...(slot.length === 0 ? {} : { slot }),
      text,
      validFrom: input.validFrom,
      ...(input.validTo === undefined ? {} : { validTo: input.validTo }),
      readerFrom: input.readerFrom,
      knowledge,
      // 修订既有事实时完整保留原句引用或 author 来源，不覆盖、不伪造引用。
      source: existing.source,
    },
  };
}

interface InitialAuthorDraft {
  readonly text: string;
  readonly slot: string;
  readonly world: string;
  readonly validTo: string;
  readonly reader: string;
  readonly common: string;
  readonly learned: readonly Learned[];
  readonly originalPoints: readonly BookPoint[];
  readonly preservedSource: BookQuoteRef | "author";
}

function buildInitialAuthorDraft(
  authorMode: FactFormAuthorMode | undefined,
  source: FactSource | undefined,
  suggestion: string | undefined,
  anchors: ReadonlyArray<BookChapterSummary>,
): InitialAuthorDraft {
  const defaultAnchor = anchors[0] !== undefined ? `${anchors[0].id}/start` : "";
  if (authorMode === undefined) {
    return {
      text: suggestion !== undefined ? suggestion : source?.span.quote ?? "",
      slot: "",
      world: source !== undefined ? "quote" : defaultAnchor,
      validTo: "",
      reader: "private",
      common: "",
      learned: [],
      originalPoints: [],
      preservedSource: "author",
    };
  }
  if (authorMode.kind !== "edit-fact") {
    return {
      text: suggestion ?? "",
      slot: "",
      world: defaultAnchor,
      validTo: "",
      reader: "private",
      common: "",
      learned: [],
      originalPoints: [],
      preservedSource: "author",
    };
  }
  const existing = authorMode.entity.facts.find((item) => item.id === authorMode.factId);
  if (existing === undefined) {
    return {
      text: "",
      slot: "",
      world: defaultAnchor,
      validTo: "",
      reader: "private",
      common: "",
      learned: [],
      originalPoints: [],
      preservedSource: "author",
    };
  }
  const anchorIds = new Set(anchors.map((chapter) => chapter.id));
  const retained: BookPoint[] = [];
  const encodePoint = (value: BookPoint): string => {
    if ("edge" in value && anchorIds.has(value.chapter)) {
      return `${value.chapter}/${value.edge}`;
    }
    retained.push(value);
    return `original:${retained.length - 1}`;
  };
  return {
    text: existing.text,
    slot: existing.slot ?? "",
    world: encodePoint(existing.validFrom),
    validTo: existing.validTo === undefined ? "" : encodePoint(existing.validTo),
    reader: existing.readerFrom === null ? "private" : encodePoint(existing.readerFrom),
    common: existing.knowledge.commonFrom === undefined ? "" : encodePoint(existing.knowledge.commonFrom),
    learned: existing.knowledge.learned.map((record, index) => ({
      who: record.who,
      at: encodePoint(record.at),
      key: index + 1,
    })),
    originalPoints: retained,
    preservedSource: existing.source,
  };
}

interface Props {
  readonly listing: BookWorkspaceListing;
  readonly client: WorkspacePortClient;
  readonly source?: FactSource;
  readonly authorMode?: FactFormAuthorMode;
  readonly suggestion?: string;
  readonly onClose: () => void;
  readonly onOpenSource?: (source: { chapter: string; fileHashHex: string; quote: string; prefix: string; suffix: string }) => void;
  readonly onOpenQuoteRef?: (ref: BookQuoteRef) => void;
  readonly onCreateFirstChapter?: () => void;
  readonly onReloadEntity?: (entityId: string) => Promise<BookEntityDocument | null>;
  readonly onSaved: (savedEntityId?: string) => void;
}

export function StudioFactForm({
  listing,
  client,
  source,
  authorMode,
  suggestion,
  onClose,
  onOpenSource,
  onOpenQuoteRef,
  onCreateFirstChapter,
  onReloadEntity,
  onSaved,
}: Props) {
  const anchors = useMemo(() => anchorableChapters(listing.chapters), [listing.chapters]);
  const reservedIds = useMemo(() => collectReservedEntityIds(listing), [listing]);
  const chapterTitles = useMemo(() => {
    const map = new Map<string, string>();
    for (const ch of listing.chapters) map.set(ch.id, ch.title);
    return map;
  }, [listing.chapters]);

  const initialDraft = useMemo(
    () => buildInitialAuthorDraft(authorMode, source, suggestion, anchors),
    // 仅在表单挂载时初始化草稿，避免父组件重读实体基线时清空作者已填内容。
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [],
  );

  const isAuthorMode = authorMode !== undefined;
  const propAuthorEntity =
    authorMode !== undefined && authorMode.kind !== "create-entity" ? authorMode.entity : null;
  const [entity, setEntity] = useState<BookEntityDocument | null>(null);
  const [reloadedAuthorEntity, setReloadedAuthorEntity] = useState<BookEntityDocument | null>(null);
  const [entityChoice, setEntityChoice] = useState(
    authorMode?.kind === "create-entity"
      ? "new"
      : authorMode !== undefined
        ? authorMode.entity.id
        : "",
  );
  const [newId, setNewId] = useState(() =>
    authorMode?.kind === "create-entity" ? suggestEntityId("character", reservedIds) : "",
  );
  const [idEditedManually, setIdEditedManually] = useState(false);
  const [newName, setNewName] = useState("");
  const [newKind, setNewKind] = useState("character");
  const [existingFactId, setExistingFactId] = useState(
    authorMode?.kind === "edit-fact" ? authorMode.factId : "",
  );
  const [text, setText] = useState(initialDraft.text);
  const [world, setWorld] = useState(initialDraft.world);
  const [validTo, setValidTo] = useState(initialDraft.validTo);
  const [reader, setReader] = useState(initialDraft.reader);
  const [common, setCommon] = useState(initialDraft.common);
  const [learned, setLearned] = useState<readonly Learned[]>(initialDraft.learned);
  const [slot, setSlot] = useState(initialDraft.slot);
  const [originalPoints, setOriginalPoints] = useState<readonly BookPoint[]>(initialDraft.originalPoints);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [needsBaselineReload, setNeedsBaselineReload] = useState(false);
  const entityRequest = useRef(0);
  const nextLearned = useRef(initialDraft.learned.length);

  const quote = source !== undefined
    ? { chapter: source.chapterId, quote: source.span.quote, prefix: source.span.prefix, suffix: source.span.suffix }
    : null;
  const pointAtQuote: BookPoint | null = quote !== null
    ? { chapter: quote.chapter, after: quote.quote, prefix: quote.prefix, suffix: quote.suffix }
    : null;

  // 在作者模式下始终以最新实体基线为准（重读后立即用于重试保存，且不丢弃已输入内容）。
  const activeAuthorEntity =
    propAuthorEntity === null
      ? null
      : reloadedAuthorEntity !== null &&
          reloadedAuthorEntity.id === propAuthorEntity.id &&
          reloadedAuthorEntity.fileHashHex !== propAuthorEntity.fileHashHex
        ? reloadedAuthorEntity
        : propAuthorEntity;

  const defaultAnchorValue = anchors[0] !== undefined ? `${anchors[0].id}/start` : "";
  const effectiveWorld = world !== "" ? world : defaultAnchorValue;
  const missingAnchorForAuthor =
    isAuthorMode &&
    authorMode.kind !== "edit-fact" &&
    anchors.length === 0;
  const preservedQuoteSource =
    authorMode?.kind === "edit-fact" && initialDraft.preservedSource !== "author"
      ? initialDraft.preservedSource
      : null;

  async function pickEntity(id: string) {
    const request = ++entityRequest.current;
    if (entityChoice !== id && existingFactId !== "") selectFact("");
    setEntityChoice(id);
    setEntity(null);
    setNotice(null);
    setNeedsBaselineReload(false);
    if (id === "" || id === "new") return;
    try {
      const doc = await client.read({ id });
      if (doc.kind !== "entity") throw new Error("无法读回该实体文件，请重新选择。");
      if (request === entityRequest.current) setEntity(doc);
    } catch (error) {
      if (request === entityRequest.current) setNotice(errorMessage(error));
    }
  }

  async function reloadAuthorBaseline() {
    if (activeAuthorEntity === null) return;
    setBusy(true);
    setNotice(null);
    try {
      const fresh = onReloadEntity !== undefined
        ? await onReloadEntity(activeAuthorEntity.id)
        : await client.read({ id: activeAuthorEntity.id }).then((doc) => doc.kind === "entity" ? doc : null);
      if (fresh === null) {
        setNotice("无法重新读取该实体文件，请刷新目录核对原件。");
        return;
      }
      setReloadedAuthorEntity(fresh);
      setNeedsBaselineReload(false);
      setNotice("已重新读取最新实体文件基线，核对内容后可再次保存。");
    } catch (error) {
      setNotice(errorMessage(error));
    } finally {
      setBusy(false);
    }
  }

  function selectFact(id: string) {
    setExistingFactId(id);
    if (id === "") {
      setOriginalPoints([]);
      setText(suggestion !== undefined ? suggestion : source?.span.quote ?? "");
      setSlot("");
      setWorld(source !== undefined ? "quote" : defaultAnchorValue);
      setValidTo("");
      setReader("private");
      setCommon("");
      setLearned([]);
      return;
    }
    const selected = entity?.facts.find((item) => item.id === id);
    if (selected === undefined) throw new Error("请从当前实体选择要更新的事实。");
    const anchorIds = new Set(anchors.map((chapter) => chapter.id));
    const retained: BookPoint[] = [];
    const option = (value: BookPoint) => {
      if ("edge" in value && anchorIds.has(value.chapter)) return `${value.chapter}/${value.edge}`;
      // 重新圈选时，只让依赖旧依据的时点跟随新原句，其他人物的知情依据保持原样。
      const origin = selected.source;
      if (source !== undefined && origin !== "author" && "after" in value &&
          value.chapter === origin.chapter && value.after === origin.quote &&
          value.prefix === origin.prefix && value.suffix === origin.suffix) return "quote";
      retained.push(value);
      return `original:${retained.length - 1}`;
    };
    setText(selected.text);
    setSlot(selected.slot === undefined ? "" : selected.slot);
    setWorld(option(selected.validFrom));
    setValidTo(selected.validTo === undefined ? "" : option(selected.validTo));
    setReader(selected.readerFrom === null ? "private" : option(selected.readerFrom));
    setCommon(selected.knowledge.commonFrom === undefined ? "" : option(selected.knowledge.commonFrom));
    setLearned(selected.knowledge.learned.map((record) => ({ who: record.who, at: option(record.at), key: ++nextLearned.current })));
    setOriginalPoints(retained);
    setNotice("将在确认后更新这条事实的来源，请核对生效、揭示与知情条件。");
  }

  function point(value: string): BookPoint {
    if (value === "quote") {
      if (pointAtQuote === null) throw new Error("当前模式没有选区原句时点，请选择有效章节时点。");
      return pointAtQuote;
    }
    if (value.startsWith("original:")) {
      const original = originalPoints[Number(value.slice("original:".length))];
      if (original === undefined) throw new Error("原来的时点已失效，请重新指定。");
      return original;
    }
    return chapterPoint(value);
  }

  async function save(event: FormEvent) {
    event.preventDefault();
    setNotice(null);
    setNeedsBaselineReload(false);
    setBusy(true);
    try {
      let request: BookSaveFactRequest;
      if (isAuthorMode) {
        if (missingAnchorForAuthor || effectiveWorld === "") {
          throw new Error("当前书稿缺少可用的章节时间锚点，请先新建第一章。");
        }
        let resolvedMode: FactFormAuthorMode;
        if (authorMode.kind === "create-entity") {
          resolvedMode = authorMode;
        } else {
          if (activeAuthorEntity === null) throw new Error("请先选择并读回一个现有实体。");
          resolvedMode =
            authorMode.kind === "add-fact"
              ? { kind: "add-fact", entity: activeAuthorEntity }
              : { kind: "edit-fact", entity: activeAuthorEntity, factId: authorMode.factId };
        }
        request = buildAuthorSaveFactRequest({
          mountId: listing.mountId,
          mode: resolvedMode,
          reservedIds,
          ...(authorMode.kind === "create-entity"
            ? { newEntity: { id: newId, name: newName, kind: newKind } }
            : {}),
          text,
          slot,
          validFrom: point(effectiveWorld),
          ...(validTo === "" ? {} : { validTo: point(validTo) }),
          readerFrom: reader === "private" ? null : point(reader),
          ...(common === "" ? {} : { commonFrom: point(common) }),
          learned: learned.map((row) => ({ who: row.who, at: point(row.at) })),
        });
      } else {
        if (source === undefined || quote === null) throw new Error("缺少正式选区原句，请重新圈选。");
        const creating = entityChoice === "new";
        if (!creating && entity === null) throw new Error("请先选择并读回一个现有实体。");
        if (text.trim().length === 0) throw new Error("事实内容不能为空。");
        const known = learned.filter((row) => row.who !== "");
        if (known.length !== learned.length) throw new Error("请为每一条知情记录选择人物，或移除空记录。");
        if (new Set(known.map((row) => row.who)).size !== known.length) throw new Error("每个人只需登记一次知情时点。");
        request = {
          mountId: listing.mountId,
          entityId: entity === null ? newId.trim() : entity.id,
          expectedFileHash: entity === null ? null : entity.fileHashHex,
          ...(creating ? { newEntity: { name: newName.trim(), kind: newKind } } : {}),
          sourceFileHash: source.fileHashHex,
          fact: {
            id: existingFactId === "" ? `f_${crypto.randomUUID()}` : existingFactId,
            ...(slot.trim().length === 0 ? {} : { slot: slot.trim() }),
            text: text.trim(),
            validFrom: point(world),
            ...(validTo === "" ? {} : { validTo: point(validTo) }),
            readerFrom: reader === "private" ? null : point(reader),
            knowledge: {
              learned: known.map((row) => ({ who: row.who, at: point(row.at) })),
              ...(common === "" ? {} : { commonFrom: point(common) }),
            },
            source: quote,
          },
        };
      }
      const result = await client.saveFact(request);
      if (result.status !== "saved") {
        setNotice(result.message);
        if (
          isAuthorMode &&
          authorMode.kind !== "create-entity" &&
          (result.reasonCode === "baseline-mismatch" ||
            result.reasonCode === "swapped-external" ||
            result.reasonCode === "entity-conflict")
        ) {
          setNeedsBaselineReload(true);
        }
        return;
      }
      onSaved(request.entityId);
    } catch (error) {
      setNotice(errorMessage(error));
    } finally {
      setBusy(false);
    }
  }

  const points = (
    <>
      {source !== undefined && <option value="quote">本次圈选原句之后</option>}
      {originalPoints.map((at, index) => (
        <option key={index} value={`original:${index}`}>
          {formatOriginalPointOption(at, chapterTitles)}
        </option>
      ))}
      <StudioPointOptions chapters={listing.chapters} />
    </>
  );

  const defaultLearnedAt = source !== undefined ? "quote" : effectiveWorld;
  const canAddKnowledge = defaultLearnedAt !== "";
  const headingTitle = !isAuthorMode
    ? "记为事实"
    : authorMode.kind === "create-entity"
      ? "新建人物或设定"
      : authorMode.kind === "add-fact"
        ? `为「${activeAuthorEntity?.name ?? ""}」新增设定`
        : `修订「${activeAuthorEntity?.name ?? ""}」的设定`;
  const headingKicker = !isAuthorMode
    ? "作者确认 · 只写本地"
    : authorMode.kind === "edit-fact"
      ? "保存后更新本地设定"
      : "仅保存在本机";
  const submitLabel = !isAuthorMode
    ? (busy ? "正在保存事实…" : "确认并保存事实")
    : authorMode.kind === "create-entity"
      ? (busy ? "正在创建设定…" : "确认并创建")
      : authorMode.kind === "edit-fact"
        ? (busy ? "正在保存修订…" : "确认并保存修订")
        : (busy ? "正在保存设定…" : "确认并保存设定");

  const timing = (
    <fieldset disabled={busy || missingAnchorForAuthor}>
      <legend>生效时间与知情范围</legend>
      <div className="zstudio-fields">
        <label>
          从何时生效
          <select
            data-testid="studio-fact-world"
            value={effectiveWorld}
            onChange={(event) => setWorld(event.target.value)}
          >
            {points}
          </select>
        </label>
        <label>
          到何时为止
          <select value={validTo} onChange={(event) => setValidTo(event.target.value)}>
            <option value="">持续有效</option>
            {points}
          </select>
        </label>
        <label>
          读者何时可知
          <select
            data-testid="studio-fact-reader"
            value={reader}
            onChange={(event) => setReader(event.target.value)}
          >
            <option value="private">仅作者可见 · 不发给 AI</option>
            {points}
          </select>
        </label>
        <label>
          何时人尽皆知
          <select
            data-testid="studio-fact-common"
            value={common}
            onChange={(event) => setCommon(event.target.value)}
          >
            <option value="">未指定</option>
            {points}
          </select>
        </label>
        <label>
          同类状态标记（选填）
          <input placeholder="例如：现任掌门" value={slot} maxLength={120} onChange={(event) => setSlot(event.target.value)} />
        </label>
        {authorMode?.kind === "create-entity" && (
          <details className="fact-advanced-fold">
            <summary className="fact-advanced-summary">高级 · 自定义内部标识</summary>
            <label className="entity-field-id">
              内部标识（已自动生成）
              <input
                data-testid="studio-fact-new-id"
                required
                maxLength={120}
                value={newId}
                onChange={(event) => {
                  setIdEditedManually(true);
                  setNewId(event.target.value);
                }}
                placeholder="例如 e_char_shenyan"
              />
            </label>
          </details>
        )}
      </div>

      {learned.map((row) => (
        <div className="zstudio-fields zstudio-learned" key={row.key}>
          <label>
            知情人物
            <select
              required
              value={row.who}
              onChange={(event) =>
                setLearned((rows) => rows.map((item) => (item.key === row.key ? { ...item, who: event.target.value } : item)))
              }
            >
              <option value="" disabled>选择人物</option>
              {listing.entities
                .filter((item) => item.kind === "character")
                .map((item) => (
                  <option key={item.id} value={item.id}>{item.name}</option>
                ))}
              {entityChoice === "new" && newKind === "character" && newId.trim() !== "" && (
                <option value={newId.trim()}>{newName.trim() === "" ? newId.trim() : newName.trim()}</option>
              )}
            </select>
          </label>
          <label>
            何时知情
            <select
              value={row.at}
              onChange={(event) =>
                setLearned((rows) => rows.map((item) => (item.key === row.key ? { ...item, at: event.target.value } : item)))
              }
            >
              {points}
            </select>
          </label>
          <button
            className="btn btn-ghost"
            type="button"
            onClick={() => setLearned((rows) => rows.filter((item) => item.key !== row.key))}
          >
            移除
          </button>
        </div>
      ))}
      <button
        className="btn btn-ghost"
        type="button"
        data-testid="studio-fact-add-knowledge"
        disabled={!canAddKnowledge}
        onClick={() => {
          const key = ++nextLearned.current;
          setLearned((rows) => [...rows, { key, who: "", at: defaultLearnedAt }]);
        }}
      >
        添加知情人物
      </button>
    </fieldset>
  );

  const saveDisabled =
    busy ||
    missingAnchorForAuthor ||
    (!isAuthorMode && entityChoice !== "new" && entity === null);

  return (
    <form
      className={isAuthorMode ? "zstudio-fact entity-fact-form" : "zstudio-fact"}
      aria-label={isAuthorMode ? headingTitle : "确认故事事实"}
      data-testid="studio-fact-form"
      data-mode={authorMode?.kind ?? "quote"}
      onSubmit={(event) => void save(event)}
    >
      <header className="zstudio-section-head">
        <div>
          <span className="zstudio-kicker">{headingKicker}</span>
          <h2>{headingTitle}</h2>
        </div>
        <button className="btn btn-ghost" type="button" data-testid="studio-fact-cancel" onClick={onClose}>
          {isAuthorMode ? "取消" : "返回工作台"}
        </button>
      </header>

      {source !== undefined && quote !== null && (
        <div className="zstudio-quote">
          <div className="zstudio-inline zstudio-spread">
            <span>《{source.title}》· 正式选区</span>
            {onOpenSource !== undefined && (
              <button
                className="zstudio-link"
                type="button"
                onClick={() => onOpenSource({ ...quote, fileHashHex: source.fileHashHex })}
              >
                打开原句
              </button>
            )}
          </div>
          <blockquote>{quote.quote}</blockquote>
        </div>
      )}

      {preservedQuoteSource !== null && (
        <div className="zstudio-quote" data-testid="entity-preserved-quote-source">
          <div className="zstudio-inline zstudio-spread">
            <span>
              保留原句来源 · {chapterTitles.get(preservedQuoteSource.chapter)
                ? `《${chapterTitles.get(preservedQuoteSource.chapter)}》`
                : `章节 ${preservedQuoteSource.chapter}`}
            </span>
            {onOpenQuoteRef !== undefined && (
              <button
                className="zstudio-link"
                type="button"
                onClick={() => onOpenQuoteRef(preservedQuoteSource)}
              >
                查看原句依据
              </button>
            )}
          </div>
          <blockquote>{preservedQuoteSource.quote}</blockquote>
        </div>
      )}

      {missingAnchorForAuthor && (
        <div className="notice-box entity-anchor-empty" role="status" data-testid="entity-missing-anchor-notice">
          {listing.chapters.length === 0 ? (
            <>
              <div>当前书稿还没有章节，缺少设定生效的时间锚点。请先新建第一章，再登记人物或第一条设定。</div>
              {onCreateFirstChapter !== undefined && (
                <div className="entity-anchor-actions">
                  <button
                    type="button"
                    className="btn btn-primary"
                    data-testid="entity-create-first-chapter"
                    onClick={onCreateFirstChapter}
                  >
                    新建第一章
                  </button>
                </div>
              )}
            </>
          ) : (
            <div>当前目录中的章节均存在同卷顺序冲突，暂无法选择生效时间锚点。请先核对目录中的顺序冲突。</div>
          )}
        </div>
      )}

      <fieldset disabled={busy || missingAnchorForAuthor}>
        <legend>{isAuthorMode ? (authorMode.kind === "create-entity" ? "人物与设定" : "本次修改") : "事实归属"}</legend>
        {!isAuthorMode && (
          <div className="zstudio-fields">
            <label>
              实体
              <select
                data-testid="studio-fact-entity"
                required
                value={entityChoice}
                onChange={(event) => void pickEntity(event.target.value)}
              >
                <option value="" disabled>选择实体</option>
                {listing.entities.map((item) => (
                  <option key={item.id} value={item.id}>{item.name} · {item.id}</option>
                ))}
                <option value="new">新建实体</option>
              </select>
            </label>
            {entity !== null && (
              <label>
                登记方式
                <select
                  data-testid="studio-fact-existing"
                  value={existingFactId}
                  onChange={(event) => selectFact(event.target.value)}
                >
                  <option value="">新增事实</option>
                  {entity.facts.map((item) => (
                    <option key={item.id} value={item.id}>更新 · {item.text.slice(0, 44)}</option>
                  ))}
                </select>
              </label>
            )}
            {entityChoice === "new" && (
              <>
                <label>
                  实体 ID
                  <input
                    data-testid="studio-fact-new-id"
                    required
                    maxLength={120}
                    value={newId}
                    onChange={(event) => setNewId(event.target.value)}
                    placeholder="例如 e_chuandeng"
                  />
                </label>
                <label>
                  名称
                  <input
                    data-testid="studio-fact-new-name"
                    required
                    maxLength={160}
                    value={newName}
                    onChange={(event) => setNewName(event.target.value)}
                  />
                </label>
                <label>
                  类型
                  <select
                    data-testid="studio-fact-kind"
                    value={newKind}
                    onChange={(event) => setNewKind(event.target.value)}
                  >
                    <option value="character">人物</option>
                    <option value="object">物件</option>
                    <option value="place">地点</option>
                    <option value="faction">势力</option>
                    <option value="rule">世界规则</option>
                  </select>
                </label>
              </>
            )}
          </div>
        )}

        {authorMode?.kind === "create-entity" && (
          <div className="zstudio-fields">
            <label>
              名称
              <input
                data-testid="studio-fact-new-name"
                required
                maxLength={160}
                value={newName}
                onChange={(event) => setNewName(event.target.value)}
                placeholder="例如 沈砚、红伞、渡口"
              />
            </label>
            <label>
              类型
              <select
                data-testid="studio-fact-kind"
                value={newKind}
                onChange={(event) => {
                  const nextKind = event.target.value;
                  setNewKind(nextKind);
                  if (!idEditedManually) {
                    setNewId(suggestEntityId(nextKind, reservedIds));
                  }
                }}
              >
                <option value="character">人物</option>
                <option value="place">地点</option>
                <option value="object">物件</option>
                <option value="faction">势力</option>
                <option value="rule">世界规则</option>
              </select>
            </label>
          </div>
        )}

        <label className="zstudio-field">
          {authorMode?.kind === "create-entity" ? "第一条设定" : "设定内容"}
          <textarea
            data-testid="studio-fact-text"
            required
            rows={3}
            value={text}
            placeholder={isAuthorMode ? "写下人物经历、关系或一条世界规则" : undefined}
            onChange={(event) => setText(event.target.value)}
          />
        </label>
      </fieldset>

      {isAuthorMode && authorMode.kind !== "edit-fact" ? (
        <details className="entity-visibility-options">
          <summary data-testid="entity-fact-options">
            时间与知情范围
            <span>{reader === "private" ? "仅作者可见" : "按揭示时间公开"}</span>
          </summary>
          {timing}
        </details>
      ) : timing}

      {notice !== null && (
        <p className="zstudio-notice" role="status" data-testid="studio-fact-notice">
          {notice}
        </p>
      )}

      <div className="zstudio-inline">
        <button
          className="btn btn-primary"
          type="submit"
          data-testid="studio-fact-save"
          disabled={saveDisabled}
        >
          {submitLabel}
        </button>
        {!isAuthorMode && entityChoice !== "" && entityChoice !== "new" && (
          <button
            className="btn btn-ghost"
            type="button"
            disabled={busy}
            onClick={() => void pickEntity(entityChoice)}
          >
            重读实体基线
          </button>
        )}
        {isAuthorMode && activeAuthorEntity !== null && (needsBaselineReload || notice !== null) && (
          <button
            className="btn btn-ghost"
            type="button"
            data-testid="studio-fact-reload-entity"
            disabled={busy}
            onClick={() => void reloadAuthorBaseline()}
          >
            重读实体基线
          </button>
        )}
      </div>
    </form>
  );
}
