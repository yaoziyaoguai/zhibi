import { useMemo, useState } from "react";
import type { BookQuoteRef, BookWorkspaceListing, WorkspacePortClient } from "@zhibi/book/client";
import { analyzeProseStyle, type ExtractedStyleDraft } from "./style-analyzer.js";
import "./style-workshop.css";

interface Props {
  readonly listing: BookWorkspaceListing;
  readonly client: WorkspacePortClient;
  readonly activeChapterId: string | null;
  readonly onSaved: (profileName: string) => void;
  readonly onClose: () => void;
}

export function StyleWorkshopModal({ listing, client, activeChapterId, onSaved, onClose }: Props) {
  const initialSelected = useMemo(() => {
    if (activeChapterId && listing.chapters.some((c) => c.id === activeChapterId)) {
      return [activeChapterId];
    }
    return listing.chapters.slice(0, 2).map((c) => c.id);
  }, [activeChapterId, listing.chapters]);

  const existingProfiles = listing.styles.healthy ? listing.styles.profiles : [];
  const firstExisting = existingProfiles[0] ?? null;
  const [selectedProfileId, setSelectedProfileId] = useState<string | null>(firstExisting?.id ?? null);
  const [selectedIds, setSelectedIds] = useState<string[]>(initialSelected);
  const [pastedText, setPastedText] = useState("");
  const [analyzing, setAnalyzing] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [extracted, setExtracted] = useState<ExtractedStyleDraft | null>(null);

  const [profileName, setProfileName] = useState(firstExisting?.name ?? "我的文风");
  const [directives, setDirectives] = useState<string[]>(firstExisting ? [...firstExisting.directives] : []);
  const [bannedTerms, setBannedTerms] = useState<string[]>(firstExisting ? [...firstExisting.bannedTerms] : []);
  const [examples, setExamples] = useState<BookQuoteRef[]>(firstExisting ? [...firstExisting.examples] : []);
  const [newDirective, setNewDirective] = useState("");
  const [newBanned, setNewBanned] = useState("");

  function loadExistingProfile(profileId: string | null) {
    setError(null);
    setSelectedProfileId(profileId);
    setExtracted(null);
    const matched = profileId === null ? null : existingProfiles.find((item) => item.id === profileId) ?? null;
    if (matched) {
      setProfileName(matched.name);
      setDirectives([...matched.directives]);
      setBannedTerms([...matched.bannedTerms]);
      setExamples([...matched.examples]);
    } else {
      setProfileName("我的文风");
      setDirectives([]);
      setBannedTerms([]);
      setExamples([]);
    }
  }

  function toggleChapter(id: string) {
    setSelectedIds((prev) =>
      prev.includes(id)
        ? prev.filter((item) => item !== id)
        : prev.length >= 3
          ? [...prev.slice(1), id]
          : [...prev, id],
    );
  }

  async function handleExtract() {
    setError(null);
    if (selectedIds.length === 0 && pastedText.trim().length === 0) {
      setError("请至少勾选一章已有书稿，或粘贴一段满意的样文。");
      return;
    }
    setAnalyzing(true);
    try {
      const samples: { chapterId?: string; chapterTitle?: string; body: string }[] = [];
      for (const id of selectedIds) {
        const doc = await client.read({ id });
        if (doc.kind === "chapter") {
          samples.push({ chapterId: doc.id, chapterTitle: doc.title, body: doc.body });
        }
      }
      if (pastedText.trim().length > 0) {
        samples.push({ body: pastedText.trim() });
      }
      const draft = analyzeProseStyle(samples);
      if (draft.metrics.totalChars === 0) {
        setError("所选内容为空，写几句正文后再来提取文风。");
        return;
      }
      setExtracted(draft);
      setProfileName(draft.suggestedName);
      setDirectives([...draft.directives]);
      setBannedTerms([...draft.bannedTerms]);
      setExamples([...draft.examples]);
    } catch (err) {
      setError(err instanceof Error ? err.message : "读取样章失败，请重试。");
    } finally {
      setAnalyzing(false);
    }
  }

  async function handleSave() {
    const trimmedName = profileName.trim();
    if (!trimmedName) {
      setError("请填写文风名称。");
      return;
    }
    setError(null);
    setSaving(true);
    try {
      const existingById = selectedProfileId
        ? listing.styles.profiles.find((p) => p.id === selectedProfileId)
        : undefined;
      const existingByName = listing.styles.profiles.find((p) => p.name === trimmedName);
      const id = existingById?.id ?? existingByName?.id ?? `s_${Date.now().toString(36)}`;
      if (listing.styles.present && listing.styles.fileHashHex === null) {
        setError("当前 styles.yaml 状态异常，请先在左侧诊断条目核对原件。");
        return;
      }
      const expectedFileHash = listing.styles.present ? listing.styles.fileHashHex : null;
      const res = await client.saveStyle({
        mountId: listing.mountId,
        expectedFileHash,
        profile: {
          id,
          name: trimmedName,
          directives: directives.map((d) => d.trim()).filter(Boolean),
          bannedTerms: bannedTerms.map((t) => t.trim()).filter(Boolean),
          examples,
        },
      });
      if (res.status !== "saved") {
        setError(res.message);
        return;
      }
      onSaved(trimmedName);
    } catch (err) {
      setError(err instanceof Error ? err.message : "保存文风失败，请重试。");
    } finally {
      setSaving(false);
    }
  }

  return (
    <div
      className="style-modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-labelledby="style-workshop-title"
      data-testid="style-workshop-modal"
      onKeyDown={(event) => {
        if (event.key === "Escape" && !saving) {
          event.preventDefault();
          onClose();
        }
      }}
    >
      <div className="style-modal-card">
        <header className="style-modal-head">
          <div>
            <h2 id="style-workshop-title">个人文风工坊</h2>
            <p>从你的样章一键提炼句式节奏与忌用套话，全本地分析、零 Token 消耗，无需手写配置。</p>
          </div>
          <button type="button" className="btn btn-ghost" disabled={saving} onClick={onClose}>
            关闭
          </button>
        </header>

        <div className="style-modal-body">
          {existingProfiles.length > 0 && (
            <section className="style-section" aria-label="已启用文风">
              <div className="style-section-label">已启用文风（点选直接微调，或新建一套）</div>
              <div className="style-chapter-chips">
                {existingProfiles.map((profile) => (
                  <button
                    key={profile.id}
                    type="button"
                    className="style-pick-chip"
                    data-active={selectedProfileId === profile.id || undefined}
                    onClick={() => loadExistingProfile(profile.id)}
                  >
                    {profile.name}
                  </button>
                ))}
                <button
                  type="button"
                  className="style-pick-chip"
                  data-active={selectedProfileId === null || undefined}
                  onClick={() => loadExistingProfile(null)}
                >
                  + 新建文风
                </button>
              </div>
            </section>
          )}
          <section className="style-section">
            <div className="style-section-label">1. 选择样章（最多 3 章）</div>
            {listing.chapters.length === 0 ? (
              <p className="style-muted">当前书还没有章节，可以直接在下方粘贴一段满意的旧作。</p>
            ) : (
              <div className="style-chapter-chips">
                {listing.chapters.slice(0, 12).map((chapter) => {
                  const picked = selectedIds.includes(chapter.id);
                  return (
                    <button
                      key={chapter.id}
                      type="button"
                      className="style-pick-chip"
                      data-active={picked || undefined}
                      onClick={() => toggleChapter(chapter.id)}
                    >
                      《{chapter.title}》
                    </button>
                  );
                })}
              </div>
            )}
            <textarea
              className="textarea style-paste-input"
              rows={3}
              placeholder="也可以直接粘贴一段你最喜欢的自己写过的段落（选填）…"
              value={pastedText}
              onChange={(event) => setPastedText(event.target.value)}
            />
            <div className="style-extract-row">
              <button
                type="button"
                className="btn btn-primary"
                data-testid="extract-style-fingerprint-btn"
                disabled={analyzing || saving}
                onClick={() => void handleExtract()}
              >
                {analyzing ? "正在分析样章…" : "一键提取文风指纹"}
              </button>
              {extracted && (
                <div className="style-metric-chips">
                  <span>均句长 {extracted.metrics.avgSentenceLength} 字</span>
                  <span>短句 {Math.round(extracted.metrics.shortSentenceRatio * 100)}%</span>
                  <span>对白段 {Math.round(extracted.metrics.dialogueParagraphRatio * 100)}%</span>
                </div>
              )}
            </div>
          </section>

          {error && (
            <div className="error-banner" role="alert">
              {error}
            </div>
          )}

          {(extracted || selectedProfileId !== null) && (
            <section className="style-section style-result-section" data-testid="style-extracted-result">
              <label className="style-name-field">
                <span>文风名称</span>
                <input
                  className="input"
                  data-testid="style-profile-name-input"
                  value={profileName}
                  onChange={(event) => setProfileName(event.target.value)}
                  maxLength={60}
                />
              </label>

              <div className="style-group">
                <div className="style-section-label">写作叮嘱（可点击 × 删除或补充）</div>
                <div className="style-tag-list">
                  {directives.map((item, idx) => (
                    <span key={`${item}-${idx}`} className="style-tag">
                      {item}
                      <button
                        type="button"
                        aria-label={`移除叮嘱 ${item}`}
                        onClick={() => setDirectives((prev) => prev.filter((_, i) => i !== idx))}
                      >
                        ×
                      </button>
                    </span>
                  ))}
                </div>
                <div className="style-add-row">
                  <input
                    className="input"
                    placeholder="添加一条自己的文风要求…"
                    value={newDirective}
                    onChange={(event) => setNewDirective(event.target.value)}
                    onKeyDown={(event) => {
                      if (event.nativeEvent.isComposing || event.key !== "Enter") return;
                      event.preventDefault();
                      const val = newDirective.trim();
                      if (val) {
                        setDirectives((prev) => [...prev, val]);
                        setNewDirective("");
                      }
                    }}
                  />
                  <button
                    type="button"
                    className="btn"
                    onClick={() => {
                      const val = newDirective.trim();
                      if (val) {
                        setDirectives((prev) => [...prev, val]);
                        setNewDirective("");
                      }
                    }}
                  >
                    添加
                  </button>
                </div>
              </div>

              <div className="style-group">
                <div className="style-section-label">忌用 AI 套话（已自动避开你样章里常用的词）</div>
                <div className="style-tag-list">
                  {bannedTerms.map((term, idx) => (
                    <span key={`${term}-${idx}`} className="style-tag style-tag-warn">
                      {term}
                      <button
                        type="button"
                        aria-label={`移除忌用词 ${term}`}
                        onClick={() => setBannedTerms((prev) => prev.filter((_, i) => i !== idx))}
                      >
                        ×
                      </button>
                    </span>
                  ))}
                </div>
                <div className="style-add-row">
                  <input
                    className="input"
                    placeholder="新增忌用词组…"
                    value={newBanned}
                    onChange={(event) => setNewBanned(event.target.value)}
                    onKeyDown={(event) => {
                      if (event.nativeEvent.isComposing || event.key !== "Enter") return;
                      event.preventDefault();
                      const val = newBanned.trim();
                      if (val && !bannedTerms.includes(val)) {
                        setBannedTerms((prev) => [...prev, val]);
                        setNewBanned("");
                      }
                    }}
                  />
                  <button
                    type="button"
                    className="btn"
                    onClick={() => {
                      const val = newBanned.trim();
                      if (val && !bannedTerms.includes(val)) {
                        setBannedTerms((prev) => [...prev, val]);
                        setNewBanned("");
                      }
                    }}
                  >
                    添加
                  </button>
                </div>
              </div>

              {examples.length > 0 && (
                <div className="style-group">
                  <div className="style-section-label">已挑出的代表原句（写章时参考节奏）</div>
                  {examples.map((ex, idx) => (
                    <blockquote key={idx} className="style-example-quote">
                      {ex.quote}
                    </blockquote>
                  ))}
                </div>
              )}
            </section>
          )}
        </div>

        <footer className="style-modal-foot">
          <button type="button" className="btn btn-ghost" disabled={saving} onClick={onClose}>
            取消
          </button>
          <button
            type="button"
            className="btn btn-primary"
            data-testid="save-style-profile-btn"
            disabled={saving || (!extracted && selectedProfileId === null)}
            onClick={() => void handleSave()}
          >
            {saving ? "正在保存…" : "保存为本书文风"}
          </button>
        </footer>
      </div>
    </div>
  );
}
