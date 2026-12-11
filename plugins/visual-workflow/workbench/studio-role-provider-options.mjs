import * as React from "react";
import { PaseoSelect } from "./studio-select.mjs";

const h = React.createElement;

function roleOption(control, own, fallback, copy, change) {
  const options =
    control.type === "toggle"
      ? [
          { value: "true", label: copy.roleOptionEnabled },
          { value: "false", label: copy.roleOptionDisabled },
        ]
      : control.choices;
  const value = own == null ? "" : String(own);
  const defaultChoice = options.find((choice) => choice.value === String(fallback));
  const defaultLabel = defaultChoice
    ? `${copy.paseoDefault} · ${defaultChoice.label}`
    : copy.paseoDefault;
  return h(
    "label",
    { className: "paseo-role-provider-option", key: control.key, title: control.description },
    h("span", null, control.label),
    h(
      PaseoSelect,
      {
        value,
        "aria-label": control.label,
        onChange: ({ target }) => {
          const next = target.value;
          if (!next) change(control.key, undefined);
          else change(control.key, control.type === "toggle" ? next === "true" : next);
        },
      },
      h("option", { value: "" }, defaultLabel),
      value &&
        !options.some((choice) => choice.value === value) &&
        h("option", { value }, `${value} · ${copy.paseoUnavailable}`),
      options.map(({ value: id, label }) => h("option", { value: id, key: id }, label)),
    ),
  );
}

export function RoleProviderOptions({
  remote,
  provider,
  model,
  mode,
  thinking,
  value,
  copy,
  onPatch,
}) {
  const [state, setState] = React.useState(null);
  const query = React.useMemo(
    () => ({ provider, model, modeId: mode, thinkingOptionId: thinking }),
    [provider, model, mode, thinking],
  );
  React.useEffect(() => {
    if (!remote || !provider || !model) return undefined;
    const controller = new AbortController();
    const update = (result) => {
      if (!controller.signal.aborted) setState({ query, result });
    };
    void remote
      .call("roleProviderControls", query, { signal: controller.signal })
      .then(update, (error) => update({ error: String(error?.message ?? error) }));
    return () => controller.abort();
  }, [remote, provider, model, query]);
  const staged = state?.query === query ? state.result : undefined;
  if (staged?.error) return h("p", { className: "wf-hint", role: "status" }, staged.error);
  if (!staged?.controls?.length) return null;
  function change(key, option) {
    const providerOptions = { ...value };
    if (option === undefined) delete providerOptions[key];
    else providerOptions[key] = option;
    onPatch({ providerOptions });
  }
  return h(
    "section",
    { className: "paseo-role-provider-options", "aria-label": copy.roleProviderOptions },
    staged.controls.map((control) =>
      roleOption(
        control,
        value?.[control.key],
        staged.options?.[control.key] ?? control.defaultValue,
        copy,
        change,
      ),
    ),
  );
}
