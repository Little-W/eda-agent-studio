import { Modal } from "@getpaseo/plugin/client/ui";
import { useCallback, useState } from "react";
import { View } from "react-native";
import { useLabels } from "./labels";
import { Button, Copy, Field, FormCaption, Item, rail, type Colors } from "./ui";

export interface ContextChoice {
  value: string;
  label: string;
  detail?: string;
}

const pickerStyle = {
  ...rail,
  flexWrap: "nowrap",
  minWidth: 0,
  maxWidth: "100%",
  flexShrink: 1,
} as const;
const compactPicker = { ...pickerStyle, flexGrow: 1, flexBasis: 112 } as const;
const listStyle = { gap: 4 } as const;
const formStyle = { gap: 5, minWidth: 0 } as const;

export function ContextPicker({
  colors,
  compact,
  label,
  value,
  options,
  onChange,
  disabled,
  losesDraft,
  testID,
  icon,
  formControl,
  alignCaption,
}: {
  colors: Colors;
  compact: boolean;
  label: string;
  value: string;
  options: readonly ContextChoice[];
  onChange(value: string): void;
  disabled?: boolean;
  losesDraft?: boolean | ((value: string) => boolean);
  testID?: string;
  icon?: string;
  formControl?: boolean;
  alignCaption?: boolean;
}) {
  const tr = useLabels();
  const [open, setOpen] = useState(false);
  const [query, search] = useState("");
  const [pending, setPending] = useState<string>();
  const choose = useCallback(
    (next: string) => {
      if (next !== value && (typeof losesDraft === "function" ? losesDraft(next) : losesDraft)) {
        setPending(next);
        return;
      }
      setOpen(false);
      if (next !== value) onChange(next);
    },
    [value, losesDraft, onChange],
  );
  const cancel = useCallback(() => setOpen(false), []);
  const confirm = useCallback(() => {
    if (pending === undefined) return;
    setOpen(false);
    onChange(pending);
  }, [pending, onChange]);
  const show = useCallback(() => {
    search("");
    setPending(undefined);
    setOpen(true);
  }, []);
  const rowStyle = compact && icon ? compactPicker : pickerStyle;
  const selected = options.find((entry) => entry.value === value);
  const term = query.trim().toLowerCase();
  const visible = term
    ? options.filter(
        (entry) =>
          entry.label.toLowerCase().includes(term) || entry.detail?.toLowerCase().includes(term),
      )
    : options;

  return (
    <View testID={testID} style={formControl ? formStyle : rowStyle}>
      {(!icon || !compact || formControl) && (
        <FormCaption colors={colors} label={label} align={alignCaption} />
      )}
      <Button
        colors={colors}
        label={selected?.label || value || label}
        accessibleLabel={label + " · " + (selected?.label || value || label)}
        icon={icon}
        trailingIcon="ChevronDown"
        singleLine
        compact={compact}
        formControl={formControl}
        disabled={disabled}
        onPress={show}
      />
      {open && (
        <Modal title={label} open={open} onOpenChange={setOpen}>
          <Modal.Content>
            {pending !== undefined ? (
              <View style={formStyle}>
                <Copy colors={colors} strong>
                  {tr("Unsaved changes")}
                </Copy>
                <Copy colors={colors}>
                  {tr("Switching will discard this project draft. Stay here to save it first.")}
                </Copy>
                <View style={rail}>
                  <Button
                    colors={colors}
                    compact={compact}
                    label={tr("Keep editing")}
                    primary
                    onPress={cancel}
                  />
                  <Button
                    colors={colors}
                    compact={compact}
                    label={tr("Discard and switch")}
                    onPress={confirm}
                  />
                </View>
              </View>
            ) : (
              <>
                {options.length > 7 && (
                  <Field
                    colors={colors}
                    label={tr("Search options")}
                    value={query}
                    onChange={search}
                  />
                )}
                <View style={listStyle}>
                  {visible.length === 0 && (
                    <Copy colors={colors} quiet>
                      {tr("No matching options.")}
                    </Copy>
                  )}
                  {visible.map((entry) => (
                    <Choice
                      key={entry.value}
                      colors={colors}
                      entry={entry}
                      selected={entry.value === value}
                      choose={choose}
                    />
                  ))}
                </View>
              </>
            )}
          </Modal.Content>
        </Modal>
      )}
    </View>
  );
}

function Choice({
  colors,
  entry,
  selected,
  choose,
}: {
  colors: Colors;
  entry: ContextChoice;
  selected: boolean;
  choose(value: string): void;
}) {
  const activate = useCallback(() => {
    choose(entry.value);
  }, [choose, entry.value]);
  return (
    <Item
      colors={colors}
      title={entry.label}
      detail={entry.detail}
      selected={selected}
      onPress={activate}
    />
  );
}
