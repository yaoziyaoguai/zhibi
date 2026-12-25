import { MAX_PROFILE_ALIAS_LENGTH, type ProfileWindowRecord } from "../main/profile-policy.js";
import type { ProfileBridge } from "../preload/profile.js";
import type { ModelProfileKind } from "../shared/shell-contract.js";
import {
  countCodePoints,
  createProfileWindowController,
  getProfileStatusMeta,
  getProviderBadgeLabel,
  type ModelSuggestion,
  type ProfileWindowController,
  type ProfileWindowState,
} from "./controller.js";

export interface MountedProfileView {
  readonly controller: ProfileWindowController;
  destroy(): void;
}

function queryRequired<T extends Element>(doc: Document, selector: string): T {
  const el = doc.querySelector<T>(selector);
  if (el === null) {
    throw new Error(`模型档案窗口缺少必需节点：${selector}`);
  }
  return el;
}

export function mountProfileView(
  doc: Document,
  bridge: ProfileBridge,
  closeWindow: () => void,
): MountedProfileView {
  const corruptBanner = queryRequired<HTMLElement>(doc, "#profile-corrupt-banner");
  const corruptDetail = queryRequired<HTMLParagraphElement>(doc, "#profile-corrupt-detail");
  const corruptRefresh = queryRequired<HTMLButtonElement>(doc, "#profile-corrupt-refresh");

  const countBadge = queryRequired<HTMLSpanElement>(doc, "#profile-count");
  const refreshButton = queryRequired<HTMLButtonElement>(doc, "#profile-refresh");
  const listNotice = queryRequired<HTMLParagraphElement>(doc, "#profile-list-notice");
  const loadingNotice = queryRequired<HTMLDivElement>(doc, "#profile-loading");
  const emptyCard = queryRequired<HTMLDivElement>(doc, "#profile-empty");
  const listEl = queryRequired<HTMLUListElement>(doc, "#profile-list");

  const form = queryRequired<HTMLFormElement>(doc, "#profile-form");
  const aliasInput = queryRequired<HTMLInputElement>(doc, "#profile-alias");
  const aliasHint = queryRequired<HTMLParagraphElement>(doc, "#profile-alias-hint");
  const provider = queryRequired<HTMLSelectElement>(doc, "#profile-kind");
  const endpoint = queryRequired<HTMLInputElement>(doc, "#profile-endpoint");
  const origin = queryRequired<HTMLParagraphElement>(doc, "#profile-origin");
  const model = queryRequired<HTMLInputElement>(doc, "#profile-model");
  const modelSuggestionsEl = doc.querySelector<HTMLDivElement>("#profile-model-suggestions");
  const modelHint = doc.querySelector<HTMLParagraphElement>("#profile-model-hint");
  const reasoningRow = queryRequired<HTMLElement>(doc, "#profile-reasoning-row");
  const reasoning = queryRequired<HTMLSelectElement>(doc, "#profile-reasoning");
  const key = queryRequired<HTMLInputElement>(doc, "#profile-key");
  const contextWindow = queryRequired<HTMLInputElement>(doc, "#profile-context-window");
  const maxOutputTokens = queryRequired<HTMLInputElement>(doc, "#profile-max-output-tokens");
  const limitsSummary = doc.querySelector<HTMLSpanElement>("#profile-limits-summary");
  const limitsHint = doc.querySelector<HTMLParagraphElement>("#profile-limits-hint");
  const status = queryRequired<HTMLParagraphElement>(doc, "#profile-status");
  const closeButton = queryRequired<HTMLButtonElement>(doc, "#profile-close");
  const saveButton = queryRequired<HTMLButtonElement>(doc, "#profile-save");
  const saveAndReturnButton = queryRequired<HTMLButtonElement>(doc, "#profile-return");

  const controller = createProfileWindowController({ bridge, closeWindow });

  let lastClearToken = -1;
  let lastProfilesRef: ReadonlyArray<ProfileWindowRecord> | null = null;
  let lastEditingId: string | null = null;
  let lastMutatingId: string | null = null;
  let lastHighlightId: string | null = null;
  let lastMetaCorrupt: boolean | null = null;
  let lastSuggestionsRef: ReadonlyArray<ModelSuggestion> | null = null;
  let suggestionButtons: HTMLButtonElement[] = [];

  function syncModelSuggestions(state: ProfileWindowState): void {
    if (modelSuggestionsEl === null) return;
    const suggestions = state.form.modelSuggestions;
    if (suggestions !== lastSuggestionsRef) {
      lastSuggestionsRef = suggestions;
      const fragment = doc.createDocumentFragment();
      suggestionButtons = [];

      suggestions.forEach((suggestion, index) => {
        const btn = doc.createElement("button");
        btn.type = "button";
        btn.id = `profile-model-option-${index}`;
        btn.className = "model-chip";
        btn.setAttribute("role", "option");
        btn.dataset.testid = "profile-model-suggestion";
        btn.dataset.modelId = suggestion.id;
        btn.dataset.provider = suggestion.kind;
        btn.dataset.source = suggestion.source;

        const idSpan = doc.createElement("span");
        idSpan.className = "model-chip-id";
        idSpan.textContent = suggestion.label;
        btn.append(idSpan);

        if (suggestion.note !== undefined) {
          const metaSpan = doc.createElement("span");
          metaSpan.className = "model-chip-meta";
          metaSpan.textContent = suggestion.note;
          btn.append(metaSpan);
        }

        btn.addEventListener("click", () => {
          controller.selectModelSuggestion(suggestion.id);
          model.focus();
        });
        btn.addEventListener("keydown", (event) => {
          if (event.isComposing) return;
          if (event.key === "ArrowRight" || event.key === "ArrowDown") {
            event.preventDefault();
            if (suggestionButtons.length > 0) {
              suggestionButtons[(index + 1) % suggestionButtons.length]?.focus();
            }
          } else if (event.key === "ArrowLeft" || event.key === "ArrowUp") {
            event.preventDefault();
            if (suggestionButtons.length > 0) {
              suggestionButtons[(index - 1 + suggestionButtons.length) % suggestionButtons.length]?.focus();
            }
          } else if (event.key === "Escape") {
            event.preventDefault();
            event.stopPropagation();
            controller.clearActiveSuggestion();
            model.focus();
          }
        });

        suggestionButtons.push(btn);
        fragment.append(btn);
      });

      modelSuggestionsEl.replaceChildren(fragment);
    }

    const disableSuggestions = state.form.submitting || state.metaCorrupt;
    suggestionButtons.forEach((btn, index) => {
      const suggestion = suggestions[index];
      const isSelected = suggestion !== undefined && state.form.matchedSuggestionId === suggestion.id;
      const isHighlighted = state.form.activeSuggestionIndex === index;
      btn.setAttribute("aria-selected", isSelected ? "true" : "false");
      btn.dataset.selected = isSelected ? "true" : "false";
      btn.dataset.highlighted = isHighlighted ? "true" : "false";
      btn.disabled = disableSuggestions;
    });

    const activeBtn =
      state.form.activeSuggestionIndex >= 0
        ? suggestionButtons[state.form.activeSuggestionIndex] ?? null
        : null;
    if (activeBtn !== null) {
      model.setAttribute("aria-activedescendant", activeBtn.id);
    } else if (typeof model.removeAttribute === "function") {
      model.removeAttribute("aria-activedescendant");
    } else {
      model.setAttribute("aria-activedescendant", "");
    }
  }

  function buildProfileCard(record: ProfileWindowRecord, state: ProfileWindowState): HTMLLIElement {
    const statusMeta = getProfileStatusMeta(record.state);
    const isEditing = state.editingId === record.id;
    const isBusy = state.mutatingId !== null;
    const isThisBusy = state.mutatingId === record.id;
    const isDisabledAction = state.metaCorrupt || isBusy;

    const li = doc.createElement("li");
    li.className = "profile-card";
    li.dataset.profileId = record.id;
    li.dataset.state = record.state;
    if (state.highlightId === record.id) {
      li.dataset.highlight = "true";
    }
    if (isEditing) {
      li.dataset.editing = "true";
    }

    const head = doc.createElement("div");
    head.className = "card-head";

    const providerBadge = doc.createElement("span");
    providerBadge.className = "provider-badge";
    providerBadge.dataset.kind = record.kind;
    providerBadge.textContent = getProviderBadgeLabel(record.kind);

    const statusPill = doc.createElement("span");
    statusPill.className = "status-pill";
    statusPill.dataset.tone = statusMeta.tone;
    statusPill.dataset.state = record.state;

    const dot = doc.createElement("span");
    dot.className = "status-dot";
    dot.setAttribute("aria-hidden", "true");

    const statusLabel = doc.createElement("span");
    statusLabel.textContent = statusMeta.label;

    statusPill.append(dot, statusLabel);
    head.append(providerBadge, statusPill);
    li.append(head);

    const identity = doc.createElement("div");
    identity.className = "card-identity";

    const nameEl = doc.createElement("div");
    nameEl.className = "profile-name";
    nameEl.textContent = record.displayName;
    identity.append(nameEl);

    if (record.alias !== null && record.displayName !== record.defaultDisplayName) {
      const defaultNameEl = doc.createElement("div");
      defaultNameEl.className = "profile-default-name";
      defaultNameEl.textContent = `原名 ${record.defaultDisplayName}`;
      identity.append(defaultNameEl);
    }

    if (statusMeta.note !== null) {
      const noteEl = doc.createElement("p");
      noteEl.className = "card-note";
      noteEl.dataset.tone = statusMeta.tone;
      noteEl.textContent = statusMeta.note;
      identity.append(noteEl);
    }

    li.append(identity);

    if (isEditing) {
      const editor = doc.createElement("div");
      editor.className = "rename-editor";
      editor.dataset.renameFor = record.id;

      const inputId = `rename-input-${record.id}`;
      const label = doc.createElement("label");
      label.className = "sr-only";
      label.htmlFor = inputId;
      label.textContent = `为 ${record.defaultDisplayName} 设置别名`;

      const inputRow = doc.createElement("div");
      inputRow.className = "rename-input-row";

      const input = doc.createElement("input");
      input.id = inputId;
      input.className = "rename-input";
      input.type = "text";
      input.autocomplete = "off";
      input.spellcheck = false;
      input.maxLength = MAX_PROFILE_ALIAS_LENGTH * 2;
      input.placeholder = `为 ${record.defaultDisplayName} 设置别名（例如：主力写章）`;
      input.value = state.editingValue;
      input.disabled = isThisBusy;

      const counter = doc.createElement("span");
      counter.className = "rename-counter";
      const codePoints = countCodePoints(state.editingValue.trim());
      counter.textContent = `${codePoints}/${MAX_PROFILE_ALIAS_LENGTH}`;
      counter.dataset.over = codePoints > MAX_PROFILE_ALIAS_LENGTH ? "true" : "false";

      input.addEventListener("input", () => {
        controller.setRenameValue(input.value);
      });
      input.addEventListener("keydown", (event) => {
        if (event.isComposing) return;
        if (event.key === "Enter") {
          event.preventDefault();
          void controller.submitRename(record.id);
        } else if (event.key === "Escape") {
          event.preventDefault();
          event.stopPropagation();
          controller.handleEscape();
        }
      });

      inputRow.append(input, counter);

      const errorEl = doc.createElement("p");
      errorEl.className = "rename-error";
      errorEl.setAttribute("role", "alert");
      errorEl.hidden = state.editingError === null;
      errorEl.textContent = state.editingError ?? "";

      const actionRow = doc.createElement("div");
      actionRow.className = "rename-actions";

      const saveRenameBtn = doc.createElement("button");
      saveRenameBtn.type = "button";
      saveRenameBtn.className = "btn-primary btn-compact";
      saveRenameBtn.dataset.action = "rename-save";
      saveRenameBtn.dataset.profileId = record.id;
      saveRenameBtn.disabled = isDisabledAction;
      saveRenameBtn.textContent = isThisBusy ? "保存中…" : "保存名称";
      saveRenameBtn.addEventListener("click", () => {
        void controller.submitRename(record.id);
      });
      actionRow.append(saveRenameBtn);

      if (record.alias !== null) {
        const resetBtn = doc.createElement("button");
        resetBtn.type = "button";
        resetBtn.className = "btn-subtle btn-compact";
        resetBtn.dataset.action = "rename-reset";
        resetBtn.dataset.profileId = record.id;
        resetBtn.disabled = isDisabledAction;
        resetBtn.textContent = "恢复默认名";
        resetBtn.addEventListener("click", () => {
          void controller.resetAlias(record.id);
        });
        actionRow.append(resetBtn);
      }

      const cancelBtn = doc.createElement("button");
      cancelBtn.type = "button";
      cancelBtn.className = "btn-ghost btn-compact";
      cancelBtn.dataset.action = "rename-cancel";
      cancelBtn.dataset.profileId = record.id;
      cancelBtn.disabled = isThisBusy;
      cancelBtn.textContent = "取消";
      cancelBtn.addEventListener("click", () => {
        controller.cancelRename();
      });
      actionRow.append(cancelBtn);

      editor.append(label, inputRow, errorEl, actionRow);
      li.append(editor);
    } else {
      const actions = doc.createElement("div");
      actions.className = "card-actions";

      const renameBtn = doc.createElement("button");
      renameBtn.type = "button";
      renameBtn.className = "btn-subtle btn-compact";
      renameBtn.dataset.action = "rename";
      renameBtn.dataset.profileId = record.id;
      renameBtn.disabled = isDisabledAction;
      renameBtn.textContent = "改名";
      renameBtn.addEventListener("click", () => {
        controller.startRename(record.id);
      });

      const willEnable = record.state === "disabled";
      const toggleBtn = doc.createElement("button");
      toggleBtn.type = "button";
      toggleBtn.className = willEnable ? "btn-restore btn-compact" : "btn-ghost btn-compact";
      toggleBtn.dataset.action = "toggle-enabled";
      toggleBtn.dataset.profileId = record.id;
      toggleBtn.dataset.targetEnabled = willEnable ? "true" : "false";
      toggleBtn.disabled = isDisabledAction;
      toggleBtn.title = willEnable
        ? "恢复后可重新在写作窗口选用"
        : "停用可随时恢复，不会删除加密密钥";
      toggleBtn.textContent = isThisBusy ? "处理中…" : willEnable ? "恢复" : "停用";
      toggleBtn.addEventListener("click", () => {
        void controller.setEnabled(record.id, willEnable);
      });

      actions.append(renameBtn, toggleBtn);
      li.append(actions);
    }

    return li;
  }

  function syncInlineRenameInPlace(state: ProfileWindowState): void {
    if (state.editingId === null) return;
    const editor = listEl.querySelector<HTMLElement>(`.rename-editor[data-rename-for="${state.editingId}"]`);
    if (editor === null) return;
    const input = editor.querySelector<HTMLInputElement>(".rename-input");
    if (input !== null && input.value !== state.editingValue) {
      input.value = state.editingValue;
    }
    const counter = editor.querySelector<HTMLSpanElement>(".rename-counter");
    if (counter !== null) {
      const codePoints = countCodePoints(state.editingValue.trim());
      counter.textContent = `${codePoints}/${MAX_PROFILE_ALIAS_LENGTH}`;
      counter.dataset.over = codePoints > MAX_PROFILE_ALIAS_LENGTH ? "true" : "false";
    }
    const errorEl = editor.querySelector<HTMLParagraphElement>(".rename-error");
    if (errorEl !== null) {
      errorEl.hidden = state.editingError === null;
      errorEl.textContent = state.editingError ?? "";
    }
  }

  function render(state: ProfileWindowState): void {
    // 1. 密钥清空令牌变更时立即同步清空输入框。
    if (state.form.apiKeyClearToken !== lastClearToken) {
      lastClearToken = state.form.apiKeyClearToken;
      if (key.value !== "") {
        key.value = "";
      }
    }

    // 2. 元数据损坏横幅。
    corruptBanner.hidden = !state.metaCorrupt;
    corruptDetail.textContent = state.metaError ?? "";
    corruptRefresh.disabled = state.loading;

    // 3. 列表计数、提示与空态。
    countBadge.textContent = `${state.profiles.length} 份`;
    refreshButton.disabled = state.loading || state.mutatingId !== null;

    if (state.loadError !== null) {
      listNotice.hidden = false;
      listNotice.dataset.tone = "error";
      listNotice.setAttribute("role", "alert");
      listNotice.textContent = state.loadError;
    } else if (state.listNotice !== null) {
      listNotice.hidden = false;
      listNotice.dataset.tone = state.listNotice.tone;
      listNotice.setAttribute("role", state.listNotice.tone === "error" ? "alert" : "status");
      listNotice.textContent = state.listNotice.message;
    } else {
      listNotice.hidden = true;
      listNotice.textContent = "";
      delete listNotice.dataset.tone;
    }

    loadingNotice.hidden = !state.loading || state.profiles.length > 0;
    emptyCard.hidden = state.loading || state.profiles.length > 0 || state.loadError !== null;

    // 4. 仅在列表结构或编辑态切换时重建卡片，避免输入别名时打断焦点和中文组字。
    const structureChanged =
      state.profiles !== lastProfilesRef ||
      state.editingId !== lastEditingId ||
      state.mutatingId !== lastMutatingId ||
      state.highlightId !== lastHighlightId ||
      state.metaCorrupt !== lastMetaCorrupt;

    const prevEditingId = lastEditingId;

    if (structureChanged) {
      lastProfilesRef = state.profiles;
      lastEditingId = state.editingId;
      lastMutatingId = state.mutatingId;
      lastHighlightId = state.highlightId;
      lastMetaCorrupt = state.metaCorrupt;

      const fragment = doc.createDocumentFragment();
      for (const record of state.profiles) {
        fragment.append(buildProfileCard(record, state));
      }
      listEl.replaceChildren(fragment);

      if (state.editingId !== null && state.editingId !== prevEditingId) {
        const renameInput = listEl.querySelector<HTMLInputElement>(`#rename-input-${state.editingId}`);
        if (renameInput !== null) {
          renameInput.focus();
          renameInput.select();
        }
      } else if (state.editingId !== null && state.editingId === prevEditingId) {
        const renameInput = listEl.querySelector<HTMLInputElement>(`#rename-input-${state.editingId}`);
        if (renameInput !== null && doc.activeElement !== renameInput) {
          renameInput.focus();
        }
      } else if (state.editingId === null && prevEditingId !== null) {
        const renameBtn = listEl.querySelector<HTMLButtonElement>(
          `button[data-action="rename"][data-profile-id="${prevEditingId}"]`,
        );
        renameBtn?.focus();
      }
    } else {
      syncInlineRenameInPlace(state);
    }

    // 5. 新建档案表单同步。
    if (provider.value !== state.form.kind) {
      provider.value = state.form.kind;
    }
    endpoint.readOnly = state.form.endpointReadOnly;
    if (endpoint.value !== state.form.baseUrl) {
      endpoint.value = state.form.baseUrl;
    }
    origin.hidden = !state.form.originVisible;
    origin.textContent = state.form.originText;
    origin.dataset.valid = state.form.originValid ? "true" : "false";

    if (model.value !== state.form.model) {
      model.value = state.form.model;
    }
    if (model.placeholder !== state.form.modelPlaceholder) {
      model.placeholder = state.form.modelPlaceholder;
    }
    syncModelSuggestions(state);
    if (modelHint !== null) {
      modelHint.textContent = state.form.modelHint;
      modelHint.dataset.tone = state.form.kind === "compatible" ? "ok" : "hint";
    }
    if (aliasInput.value !== state.form.alias) {
      aliasInput.value = state.form.alias;
    }
    aliasHint.textContent = state.form.aliasHint;
    aliasHint.dataset.tone = state.form.aliasHintTone;

    reasoningRow.hidden = !state.form.showReasoning;
    if (reasoning.value !== state.form.reasoningEffort) {
      reasoning.value = state.form.reasoningEffort;
    }

    if (
      Number.isFinite(state.form.contextWindow) &&
      !Object.is(contextWindow.valueAsNumber, state.form.contextWindow)
    ) {
      contextWindow.value = String(state.form.contextWindow);
    }
    if (
      Number.isFinite(state.form.maxOutputTokens) &&
      !Object.is(maxOutputTokens.valueAsNumber, state.form.maxOutputTokens)
    ) {
      maxOutputTokens.value = String(state.form.maxOutputTokens);
    }
    if (limitsSummary !== null) {
      limitsSummary.textContent = state.form.limitsSummary;
    }
    if (limitsHint !== null) {
      limitsHint.textContent = state.form.limitsHint;
      limitsHint.dataset.tone = state.form.limitsHintTone;
    }

    status.textContent = state.form.status;
    if (state.form.statusTone === "idle") {
      delete status.dataset.tone;
      status.setAttribute("role", "status");
    } else {
      status.dataset.tone = state.form.statusTone;
      status.setAttribute("role", state.form.statusTone === "error" ? "alert" : "status");
    }

    const disableCreateSubmit = state.form.submitting || state.metaCorrupt;
    saveButton.disabled = disableCreateSubmit;
    saveAndReturnButton.disabled = disableCreateSubmit;
  }

  const unsubscribe = controller.subscribe(render);

  const onAliasInput = (): void => controller.setAlias(aliasInput.value);
  const onProviderChange = (): void => {
    controller.setKind(provider.value as ModelProfileKind);
  };
  const onEndpointInput = (): void => controller.setEndpoint(endpoint.value);
  const onModelInput = (): void => controller.setModel(model.value);
  const onModelKeydown = (event: KeyboardEvent): void => {
    if (event.isComposing) return;
    if (event.key === "ArrowDown") {
      event.preventDefault();
      controller.moveActiveSuggestion(1);
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      controller.moveActiveSuggestion(-1);
    } else if (event.key === "Enter") {
      if (controller.commitActiveSuggestion()) {
        event.preventDefault();
      }
    } else if (event.key === "Escape") {
      if (controller.clearActiveSuggestion()) {
        event.preventDefault();
        event.stopPropagation();
      }
    }
  };
  const onModelBlur = (): void => {
    controller.clearActiveSuggestion();
  };
  const onReasoningChange = (): void => {
    controller.setReasoningEffort(reasoning.value === "max" ? "max" : "");
  };
  const onKeyInput = (): void => controller.setApiKey(key.value);
  const onContextWindowInput = (): void => controller.setContextWindow(contextWindow.valueAsNumber);
  const onMaxOutputInput = (): void => controller.setMaxOutputTokens(maxOutputTokens.valueAsNumber);
  const onCloseClick = (): void => controller.close();
  const onRefreshClick = (): void => {
    void controller.load();
  };
  const onDocumentKeydown = (event: KeyboardEvent): void => {
    if (event.isComposing) return;
    if (event.key === "Escape") {
      event.preventDefault();
      controller.handleEscape();
    }
  };

  const onFormSubmit = async (event: SubmitEvent): Promise<void> => {
    event.preventDefault();
    const returnToBook = event.submitter === saveAndReturnButton;
    // 先读取表单当前 DOM 值，再写入控制器，避免中间触发 render() 覆盖尚未同步的字段。
    const domAlias = aliasInput.value;
    const domModel = model.value;
    const domReasoning = reasoning.value === "max" ? "max" : "";
    const domContextWindow = contextWindow.valueAsNumber;
    const domMaxOutputTokens = maxOutputTokens.valueAsNumber;
    const domApiKey = key.value;

    const beforeSync = controller.getState().form;
    if (!Object.is(domContextWindow, beforeSync.contextWindow)) {
      controller.setContextWindow(domContextWindow);
    }
    if (!Object.is(domMaxOutputTokens, beforeSync.maxOutputTokens)) {
      controller.setMaxOutputTokens(domMaxOutputTokens);
    }
    if (domAlias !== controller.getState().form.alias) {
      controller.setAlias(domAlias);
    }
    if (domModel !== controller.getState().form.model) {
      controller.setModel(domModel);
    }
    if (domReasoning !== controller.getState().form.reasoningEffort) {
      controller.setReasoningEffort(domReasoning);
    }
    if (domApiKey.length > 0) {
      controller.setApiKey(domApiKey);
    }
    const outcome = await controller.submitCreate({ returnToBook });
    if (outcome.ok && !outcome.closed) {
      if (outcome.focusTarget === "alias") {
        aliasInput.focus();
      } else if (outcome.focusTarget === "model") {
        model.focus();
      }
    }
  };

  aliasInput.addEventListener("input", onAliasInput);
  provider.addEventListener("change", onProviderChange);
  endpoint.addEventListener("input", onEndpointInput);
  model.addEventListener("input", onModelInput);
  model.addEventListener("keydown", onModelKeydown);
  model.addEventListener("blur", onModelBlur);
  reasoning.addEventListener("change", onReasoningChange);
  key.addEventListener("input", onKeyInput);
  contextWindow.addEventListener("input", onContextWindowInput);
  maxOutputTokens.addEventListener("input", onMaxOutputInput);
  closeButton.addEventListener("click", onCloseClick);
  refreshButton.addEventListener("click", onRefreshClick);
  corruptRefresh.addEventListener("click", onRefreshClick);
  doc.addEventListener("keydown", onDocumentKeydown);
  form.addEventListener("submit", onFormSubmit);

  render(controller.getState());
  void controller.load();

  return {
    controller,
    destroy() {
      unsubscribe();
      aliasInput.removeEventListener("input", onAliasInput);
      provider.removeEventListener("change", onProviderChange);
      endpoint.removeEventListener("input", onEndpointInput);
      model.removeEventListener("input", onModelInput);
      model.removeEventListener("keydown", onModelKeydown);
      model.removeEventListener("blur", onModelBlur);
      reasoning.removeEventListener("change", onReasoningChange);
      key.removeEventListener("input", onKeyInput);
      contextWindow.removeEventListener("input", onContextWindowInput);
      maxOutputTokens.removeEventListener("input", onMaxOutputInput);
      closeButton.removeEventListener("click", onCloseClick);
      refreshButton.removeEventListener("click", onRefreshClick);
      corruptRefresh.removeEventListener("click", onRefreshClick);
      doc.removeEventListener("keydown", onDocumentKeydown);
      form.removeEventListener("submit", onFormSubmit);
    },
  };
}
