export const roleForm = String.raw`function RoleForm({ data, copy, presets, models, combos = [], onPatch, onLoadMd, remote, isParent = false }) {
  const h = react.default.createElement;
  const oldGroup = combos.find(({ id }) => id === data.presetId);
  const profileId = oldGroup ? "" : String(data.presetId ?? "");
  const profile = presets.find((entry) => entry.id === profileId);
  const provider = String(data.provider ?? "");
  const model = String(data.model ?? "");
  const effectiveProvider = provider || profile?.provider || "";
  const providerModels = models.filter((entry) => entry.provider === effectiveProvider);
  const effectiveModel = model || profile?.model || "";
  const selectedModel = providerModels.find((entry) => entry.model === effectiveModel);
  const providerModes = providerModels[0]?.modes ?? [];
  const efforts = selectedModel?.efforts ?? [];
  const migration = data.legacyModelMigration;
  const issues = Array.isArray(migration?.issues) ? migration.issues : [];
  const update = (patch, ...resolved) => onPatch(issues.some((issue) => resolved.includes(issue))
    ? { ...patch, legacyModelMigration: { ...migration, issues: issues.filter((issue) => !resolved.includes(issue)) } }
    : patch);
  const select = (label, value, options, change, disabled) => {
    const values = options.some((item) => item.id === value) || !value
      ? options
      : [{ id: value, name: value + " · " + copy.paseoUnavailable }, ...options];
    return h(Field, { label }, h("select", {
      value,
      disabled: disabled && !value,
      "aria-label": label,
      onChange: (event) => change(event.target.value),
    }, h("option", { value: "" }, copy.paseoDefault), values.map((item) =>
      h("option", { key: item.id, value: item.id }, item.name))));
  };
  const providers = Array.from(new Map(models.map((item) => [
    item.provider, { id: item.provider, name: item.providerName ?? item.provider },
  ])).values());
  return h("div", {"data-testid":"paseo-role-node-settings"},
    h("h3", null, isParent ? copy.nodeKinds.parent : copy.nodeKinds.agent),
    h(NameField, { data, copy, onPatch }),
    h(InputField, {
      label: roleWords(copy)("任务阶段名称", "Task stage title"),
      value: data.stageTitle ?? "",
      onChange: (stageTitle) => onPatch({ stageTitle }),
    }),
    h(Field, { label: copy.persona }, h("div", { className: "wf-form-stack" },
      h(ExpandableTextArea, {
        label: copy.persona, value: data.systemPrompt, placeholder: copy.personaHint, minHeight: 260,
        onChange: (value) => onPatch({ systemPrompt: value }),
      }),
      h("div", { className: "wf-form-row" },
        onLoadMd && h("button", { type: "button", className: "wf-btn", onClick: onLoadMd }, copy.loadMd)),
      h("span", { className: "wf-hint" }, copy.paseoPromptFileHint),
      h("input", {
        type: "text", value: data.promptFilePath ?? "",
        placeholder: "prompts/agent.md", spellCheck: false,
        onChange: (event) => onPatch({ promptFilePath: event.target.value.trim() || "" }),
      }))),
    issues.some((issue) => issue !== "dsh-prompt-controls") &&
      h("p", { className: "paseo-settings-note" }, copy.paseoLegacySelection),
    issues.includes("dsh-prompt-controls") &&
      h("p", { className: "wf-hint" }, copy.paseoLegacyPrompt),
    select(copy.paseoAgentProfile, profileId === "standard" ? "" : profileId, presets, (value) =>
      update({ presetId: value, provider: "", model: "", modeId: "", reasoning: null, thinking: null },
        "profile-unavailable", "provider-unavailable", "model-unavailable", "model-provider-unspecified", "mode-unavailable", "thinking-unavailable")),
    h("div", { className: "wf-form-grid-2" },
      select(copy.provider, provider, providers, (value) =>
        update({ provider: value, model: "", modeId: "", reasoning: null, thinking: null, providerOptions: {} },
          "provider-unavailable", "model-unavailable", "model-provider-unspecified", "mode-unavailable", "thinking-unavailable")),
      select(copy.model, model, providerModels.map((item) => ({ id: item.model, name: item.modelName ?? item.model })),
        (value) => update({ model: value, reasoning: null, thinking: null },
          "model-unavailable", "model-provider-unspecified", "thinking-unavailable"), !effectiveProvider)),
    h("div", { className: "wf-form-grid-2" },
      select(copy.modeLabel, String(data.modeId ?? ""), providerModes,
        (value) => update({ modeId: value }, "mode-unavailable"), !effectiveProvider),
      select(copy.thinking, String(data.reasoning ?? data.thinking ?? ""), efforts,
        (value) => update({ reasoning: value || null, thinking: null }, "thinking-unavailable"), efforts.length === 0)),
    h(RoleProviderOptions, {
      remote, provider: effectiveProvider, model: effectiveModel || providerModels.find((entry) => entry.isDefault)?.model || providerModels[0]?.model || "",
      mode: String(data.modeId || profile?.modeId || ""),
      thinking: String(data.reasoning || data.thinking || profile?.thinkingOptionId || ""),
      value: data.providerOptions, copy, onPatch,
    }),
    h("details", { className: "wf-advanced" },
      h("summary", null, copy.advanced),
      h("div", { className: "wf-advanced__content" },
        h(Field, { label: copy.retryLimit }, h("input", {
          type: "number", min: 1, max: 20, value: Number(data.retryLimit ?? 3),
          onChange: (event) => onPatch({ retryLimit: Math.max(1, Math.min(20, Number(event.target.value) || 3)) }),
        })),
        !isParent && h(TextAreaField, {
          label: copy.inputSchema, value: data.inputSchema, placeholder: copy.inputSchemaExample,
          onChange: (value) => onPatch({ inputSchema: value }),
        }),
        !isParent && h(TextAreaField, {
          label: copy.outputSchema, value: data.outputSchema, placeholder: copy.outputSchemaExample,
          onChange: (value) => onPatch({ outputSchema: value }),
        }),
        !isParent && h("button", {
          type: "button", className: "wf-btn wf-btn--xs",
          onClick: () => onPatch({ outputSchema: DEFAULT_OUTPUT_CONTRACT_TEXT }),
        }, copy.contractRestoreDefault))));
}
`;

export const databaseForm = String.raw`function DatabaseForm({ data, copy, onPatch, onTest }) {
  const h = react.default.createElement;
  const needsLocal = data.dbType === "server" || (data.dbKind && data.dbKind !== "sqlite");
  return h("div", null,
    h("h3", null, copy.nodeKinds.database),
    h(NameField, { data, copy, onPatch }),
    h(TextAreaField, {
      label: copy.description, value: data.description, placeholder: copy.descriptionHint,
      onChange: (value) => onPatch({ description: value }),
    }),
    h(Field, { label: copy.paseoSqlitePath }, h("input", {
      type: "text", value: data.localPath ?? "", placeholder: "data/workflow.sqlite",
      spellCheck: false,
      onChange: (event) => onPatch({ localPath: event.target.value, dbType: "local", dbKind: "sqlite", conn: null }),
    })),
    needsLocal && h("p", { className: "wf-hint", role: "status" }, copy.paseoSqliteOnly),
    h("button", {
      type: "button", className: "wf-btn", onClick: onTest,
      disabled: needsLocal || !String(data.localPath ?? "").trim(),
    }, copy.dbTest));
}
`;

export const liveAgentButton = String.raw`function LiveAgentModel({ sessionId, nativeRemote, copy }) {
  if (!nativeRemote?.openAgent) return null;
  return react.default.createElement("button", {
    type: "button", className: "wf-btn", onClick: () => nativeRemote.openAgent(sessionId),
  }, copy.paseoOpenAgent);
}
`;

export const serviceAccess = String.raw`function ServiceAccess({ copy, service }) {
  const h = react.default.createElement;
  if (!service.endpoint) return null;
  const row = (label, value) => h("div", { key: label },
    h("dt", null, label), h("dd", null, h("code", null, value)));
  return h("details", { className: "wf-service-access" },
    h("summary", null, copy.paseoServiceAccess),
    h("dl", null,
      row(copy.paseoEndpoint, service.endpoint),
      row(copy.model, service.model),
      row(copy.paseoServiceKey, service.apiKey)),
    h("p", { className: "wf-hint" }, copy.paseoServiceHint));
}
`;
