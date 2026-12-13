import { useRef, useState, type FormEvent } from "react";
import type { BookEntityDocument, BookPoint, BookSaveFactRequest, BookWorkspaceListing, WorkspacePortClient } from "@zhibi/book/client";
import type { ExactSpan, OfficialTarget } from "../shared/studio-contract.js";
import { errorMessage } from "./chapter-session.js";

type FactSource = OfficialTarget & { readonly span: ExactSpan };
type Learned = { readonly key: number; readonly who: string; readonly at: string };

export function chapterPoint(value: string): BookPoint {
  const separator = value.lastIndexOf("/");
  const chapter = value.slice(0, separator);
  const edge = value.slice(separator + 1);
  if (separator < 1 || (edge !== "start" && edge !== "end")) throw new Error("请选择有效的章首或章尾。");
  return { chapter, edge };
}

export function StudioPointOptions({ chapters }: { chapters: BookWorkspaceListing["chapters"] }) {
  return chapters.filter((chapter) => !chapter.hasOrderConflict).flatMap((chapter) => [
    <option key={`${chapter.id}/start`} value={`${chapter.id}/start`}>《{chapter.title}》章首</option>,
    <option key={`${chapter.id}/end`} value={`${chapter.id}/end`}>《{chapter.title}》章尾</option>,
  ]);
}

interface Props {
  readonly listing: BookWorkspaceListing;
  readonly client: WorkspacePortClient;
  readonly source: FactSource;
  readonly suggestion?: string;
  readonly onClose: () => void;
  readonly onOpenSource: (source: { chapter: string; fileHashHex: string; quote: string; prefix: string; suffix: string }) => void;
  readonly onSaved: () => void;
}

export function StudioFactForm({ listing, client, source, suggestion, onClose, onOpenSource, onSaved }: Props) {
  const [entity, setEntity] = useState<BookEntityDocument | null>(null);
  const [entityChoice, setEntityChoice] = useState("");
  const [newId, setNewId] = useState("");
  const [newName, setNewName] = useState("");
  const [newKind, setNewKind] = useState("character");
  const [existingFactId, setExistingFactId] = useState("");
  const [text, setText] = useState(suggestion === undefined ? source.span.quote : suggestion);
  const [world, setWorld] = useState("quote");
  const [validTo, setValidTo] = useState("");
  const [reader, setReader] = useState("private");
  const [common, setCommon] = useState("");
  const [learned, setLearned] = useState<readonly Learned[]>([]);
  const [slot, setSlot] = useState("");
  const [originalPoints, setOriginalPoints] = useState<readonly BookPoint[]>([]);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const entityRequest = useRef(0);
  const nextLearned = useRef(0);
  const quote = { chapter: source.chapterId, quote: source.span.quote, prefix: source.span.prefix, suffix: source.span.suffix };
  const pointAtQuote: BookPoint = { chapter: quote.chapter, after: quote.quote, prefix: quote.prefix, suffix: quote.suffix };

  async function pickEntity(id: string) {
    const request = ++entityRequest.current;
    if (entityChoice !== id && existingFactId !== "") selectFact("");
    setEntityChoice(id);
    setEntity(null);
    setNotice(null);
    if (id === "" || id === "new") return;
    try {
      const doc = await client.read({ id });
      if (doc.kind !== "entity") throw new Error("无法读回该实体文件，请重新选择。");
      if (request === entityRequest.current) setEntity(doc);
    } catch (error) {
      if (request === entityRequest.current) setNotice(errorMessage(error));
    }
  }

  function selectFact(id: string) {
    setExistingFactId(id);
    if (id === "") {
      setOriginalPoints([]);
      setText(suggestion === undefined ? source.span.quote : suggestion);
      setSlot("");
      setWorld("quote");
      setValidTo("");
      setReader("private");
      setCommon("");
      setLearned([]);
      return;
    }
    const selected = entity?.facts.find((item) => item.id === id);
    if (selected === undefined) throw new Error("请从当前实体选择要更新的事实。");
    const retained: BookPoint[] = [];
    const option = (value: BookPoint) => {
      if ("edge" in value) return `${value.chapter}/${value.edge}`;
      // 重新圈选时，只让依赖旧依据的时点跟随新原句，其他人物的知情依据保持原样。
      const origin = selected.source;
      if (origin !== "author" && value.chapter === origin.chapter && value.after === origin.quote &&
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
    if (value === "quote") return pointAtQuote;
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
    setBusy(true);
    try {
      const creating = entityChoice === "new";
      if (!creating && entity === null) throw new Error("请先选择并读回一个现有实体。");
      if (text.trim().length === 0) throw new Error("事实内容不能为空。");
      const known = learned.filter((row) => row.who !== "");
      if (known.length !== learned.length) throw new Error("请为每一条知情记录选择人物，或移除空记录。");
      if (new Set(known.map((row) => row.who)).size !== known.length) throw new Error("每个人只需登记一次知情时点。");
      const request: BookSaveFactRequest = {
        mountId: listing.mountId,
        entityId: entity === null ? newId.trim() : entity.id,
        expectedFileHash: entity === null ? null : entity.fileHashHex,
        ...(creating ? { newEntity: { name: newName.trim(), kind: newKind } } : {}),
        sourceFileHash: source.fileHashHex,
        fact: {
          id: existingFactId === "" ? `f_${crypto.randomUUID()}` : existingFactId,
          ...(slot.trim().length === 0 ? {} : { slot: slot.trim() }),
          text: text.trim(), validFrom: point(world), ...(validTo === "" ? {} : { validTo: point(validTo) }),
          readerFrom: reader === "private" ? null : point(reader),
          knowledge: {
            learned: known.map((row) => ({ who: row.who, at: point(row.at) })),
            ...(common === "" ? {} : { commonFrom: point(common) }),
          }, source: quote,
        },
      };
      const result = await client.saveFact(request);
      if (result.status !== "saved") {
        setNotice(result.message);
        return;
      }
      onSaved();
    } catch (error) {
      setNotice(errorMessage(error));
    } finally {
      setBusy(false);
    }
  }

  const points = <><option value="quote">本次圈选原句之后</option>
    {originalPoints.map((at, index) => <option key={index} value={`original:${index}`}>{at.chapter} · {"after" in at ? `「${at.after}」之后` : at.edge}</option>)}
    <StudioPointOptions chapters={listing.chapters} /></>;
  return (
    <form className="zstudio-fact" aria-label="确认故事事实" data-testid="studio-fact-form" onSubmit={(event) => void save(event)}>
      <header className="zstudio-section-head">
        <div><span className="zstudio-kicker">作者确认 · 只写本地</span><h2>记为事实</h2></div>
        <button className="btn btn-ghost" type="button" onClick={onClose}>返回工作台</button>
      </header>
      <div className="zstudio-quote">
        <div className="zstudio-inline zstudio-spread"><span>《{source.title}》· 正式选区</span>
          <button className="zstudio-link" type="button" onClick={() => onOpenSource({ ...quote, fileHashHex: source.fileHashHex })}>打开原句</button></div>
        <blockquote>{quote.quote}</blockquote>
      </div>
      <fieldset disabled={busy}>
        <legend>事实归属</legend>
        <div className="zstudio-fields">
          <label>实体<select data-testid="studio-fact-entity" required value={entityChoice} onChange={(event) => void pickEntity(event.target.value)}>
            <option value="" disabled>选择实体</option>
            {listing.entities.map((item) => <option key={item.id} value={item.id}>{item.name} · {item.id}</option>)}
            <option value="new">新建实体</option>
          </select></label>
          {entity !== null && <label>登记方式<select data-testid="studio-fact-existing" value={existingFactId} onChange={(event) => selectFact(event.target.value)}>
            <option value="">新增事实</option>{entity.facts.map((item) => <option key={item.id} value={item.id}>更新 · {item.text.slice(0, 44)}</option>)}</select></label>}
          {entityChoice === "new" && <>
            <label>实体 ID<input data-testid="studio-fact-new-id" required maxLength={120} value={newId} onChange={(event) => setNewId(event.target.value)} placeholder="例如 e_chuandeng" /></label>
            <label>名称<input data-testid="studio-fact-new-name" required maxLength={160} value={newName} onChange={(event) => setNewName(event.target.value)} /></label>
            <label>类型<select data-testid="studio-fact-kind" value={newKind} onChange={(event) => setNewKind(event.target.value)}><option value="character">人物</option><option value="object">物件</option><option value="place">地点</option><option value="rule">世界规则</option></select></label>
          </>}
        </div>
        <label className="zstudio-field">确认的内容<textarea data-testid="studio-fact-text" required rows={3} value={text} onChange={(event) => setText(event.target.value)} /></label>
      </fieldset>
      <fieldset disabled={busy}>
        <legend>生效、揭示与知情</legend>
        <div className="zstudio-fields">
          <label>世界生效点<select data-testid="studio-fact-world" value={world} onChange={(event) => setWorld(event.target.value)}>{points}</select></label>
          <label>世界失效点<select value={validTo} onChange={(event) => setValidTo(event.target.value)}><option value="">持续有效</option>{points}</select></label>
          <label>读者何时可知<select data-testid="studio-fact-reader" value={reader} onChange={(event) => setReader(event.target.value)}><option value="private">作者私有 · 不出站</option>{points}</select></label>
          <label>何时成为常识<select data-testid="studio-fact-common" value={common} onChange={(event) => setCommon(event.target.value)}><option value="">未指定</option>{points}</select></label>
          <label>互斥状态槽（可选）<input value={slot} maxLength={120} onChange={(event) => setSlot(event.target.value)} /></label>
        </div>
        {learned.map((row) => <div className="zstudio-fields zstudio-learned" key={row.key}>
          <label>知情人物<select required value={row.who} onChange={(event) => setLearned((rows) => rows.map((item) => item.key === row.key ? { ...item, who: event.target.value } : item))}>
            <option value="" disabled>选择人物</option>
            {listing.entities.filter((item) => item.kind === "character").map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
            {entityChoice === "new" && newKind === "character" && newId !== "" && <option value={newId}>{newName === "" ? newId : newName}</option>}
          </select></label>
          <label>何时知情<select value={row.at} onChange={(event) => setLearned((rows) => rows.map((item) => item.key === row.key ? { ...item, at: event.target.value } : item))}>{points}</select></label>
          <button className="btn btn-ghost" type="button" onClick={() => setLearned((rows) => rows.filter((item) => item.key !== row.key))}>移除</button>
        </div>)}
        <button className="btn btn-ghost" type="button" data-testid="studio-fact-add-knowledge" onClick={() => {
          const key = ++nextLearned.current;
          setLearned((rows) => [...rows, { key, who: "", at: "quote" }]);
        }}>添加知情人物</button>
      </fieldset>
      {notice !== null && <p className="zstudio-notice" role="status">{notice}</p>}
      <div className="zstudio-inline">
        <button className="btn btn-primary" type="submit" data-testid="studio-fact-save" disabled={busy || (entityChoice !== "new" && entity === null)}>{busy ? "正在保存事实…" : "确认并保存事实"}</button>
        {entityChoice !== "" && entityChoice !== "new" && <button className="btn btn-ghost" type="button" disabled={busy} onClick={() => void pickEntity(entityChoice)}>重读实体基线</button>}
      </div>
    </form>
  );
}
