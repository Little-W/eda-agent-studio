import * as React from "react";
import { PaseoSelect } from "./studio-select.mjs";

const h = React.createElement;

function Choice({ label, value, choices, defaultLabel, disabled, change }) {
  const selected = value ?? "";
  const known = choices.some((choice) => choice.id === selected);
  return h(
    "label",
    { className: "paseo-team-option" },
    label,
    h(
      PaseoSelect,
      { value: selected, disabled, onChange: (event) => change(event.target.value) },
      defaultLabel && h("option", { value: "" }, defaultLabel),
      !defaultLabel && !selected && h("option", { value: "", disabled: true }, "—"),
      selected && !known && h("option", { value: selected }, selected),
      choices.map(({ id, label: title }) => h("option", { value: id, key: id }, title)),
    ),
  );
}

function ProviderOption({ control, state, disabled, apply, copy }) {
  const value = state.options[control.key] ?? control.defaultValue;
  function change(next) {
    apply({ options: { [control.key]: next } });
  }
  if (control.type === "toggle") {
    return h(
      "label",
      { className: "paseo-team-option paseo-team-toggle", title: control.description },
      control.label,
      h("input", {
        type: "checkbox",
        role: "switch",
        checked: value === true,
        disabled,
        onChange: (event) => change(event.currentTarget.checked),
      }),
    );
  }
  return h(Choice, {
    label: control.label,
    value,
    disabled,
    defaultLabel: copy.agentDefault,
    choices: control.choices.map(({ value: id, label }) => ({ id, label })),
    change: (next) => change(next || null),
  });
}

export function AgentSettings({ copy, remote, workspaceId, sessionId, agentId, toast }) {
  const [state, setState] = React.useState(null);
  const [error, setError] = React.useState("");
  const [busy, setBusy] = React.useState(false);
  React.useEffect(() => {
    const controller = new AbortController();
    remote
      .call("teamAgentSettings", { workspaceId, sessionId, agentId }, { signal: controller.signal })
      .then((result) => {
        if (!controller.signal.aborted) setState(result);
        return result;
      })
      .catch((reason) => {
        if (!controller.signal.aborted) setError(reason.message);
      });
    return () => controller.abort();
  }, [remote, workspaceId, sessionId, agentId]);
  async function apply(config) {
    setBusy(true);
    setError("");
    try {
      const updated = await remote.call("teamAgentSettings", {
        workspaceId,
        sessionId,
        agentId,
        update: { provider: state.provider, config },
      });
      setState(updated);
      toast("success", copy.agentSettingsSaved);
    } catch (reason) {
      setError(reason.message);
    } finally {
      setBusy(false);
    }
  }
  if (!state) {
    return h("p", { role: error ? "alert" : "status" }, error || copy.agentLoading);
  }
  const model = state.models.find((entry) => entry.id === state.model) ?? state.models[0];
  return h(
    "fieldset",
    { className: "paseo-team-config", disabled: busy || !state.editable },
    h("legend", null, copy.agentSettings),
    !state.editable && h("p", { className: "paseo-team-muted" }, copy.agentSettingsUnavailable),
    h("p", { className: "paseo-team-info" }, copy.agentProvider, h("small", null, state.provider)),
    h(Choice, {
      label: copy.agentModel,
      value: state.model,
      choices: state.models,
      defaultLabel: state.composerSettings ? undefined : copy.agentDefault,
      disabled: busy || !state.models.length,
      change: (next) =>
        apply(
          state.composerSettings
            ? { modelId: next }
            : { modelId: next || null, thinkingOptionId: null },
        ),
    }),
    model?.thinkingOptions?.length > 0 &&
      h(Choice, {
        label: copy.agentThinking,
        value: state.thinking,
        choices: model.thinkingOptions,
        defaultLabel: state.composerSettings ? undefined : copy.agentDefault,
        disabled: busy,
        change: (next) => apply({ thinkingOptionId: next || null }),
      }),
    state.modes.length > 0 &&
      h(Choice, {
        label: copy.agentPermissions,
        value: state.mode,
        choices: state.modes,
        disabled: busy,
        change: (modeId) => apply({ modeId }),
      }),
    state.controls.map((control) =>
      h(ProviderOption, { key: control.key, control, state, copy, disabled: busy, apply }),
    ),
    error && h("p", { role: "alert", className: "paseo-validation" }, error),
  );
}
