import { useRpc, type PluginSurfaceProps } from "@getpaseo/plugin/client";
import { Modal } from "@getpaseo/plugin/client/ui";
import { useCallback, useMemo, useRef, useState } from "react";
import { StyleSheet, Text, View } from "react-native";
import { isBuiltinTemplate } from "../shared/builtin-templates.js";
import { deleteDocuments } from "../shared/delete-documents.js";
import { workflowDelete, type Template } from "../shared/workflows.js";
import { useLabels } from "./labels.js";
import { WorkflowAction } from "./workflow-action.js";

type Summary = Pick<Template, "id" | "name" | "revision">;
type Candidate = Summary & { error?: string };

function TemplateChoice({
  row,
  selected,
  toggle,
  ...props
}: {
  theme: PluginSurfaceProps["theme"];
  compact: boolean;
  row: Summary;
  selected: boolean;
  disabled: boolean;
  toggle: (id: string) => void;
}) {
  const onPress = useCallback(() => toggle(row.id), [toggle, row.id]);
  return (
    <WorkflowAction
      {...props}
      label={row.name}
      selected={selected}
      icon={selected ? "SquareCheck" : "Square"}
      onPress={onPress}
    />
  );
}

export function useTemplateDeletion({
  theme,
  compact,
  templates,
  current,
  busy,
  onDeleted,
  refresh,
}: {
  theme: PluginSurfaceProps["theme"];
  compact: boolean;
  templates: readonly Summary[];
  current?: Template | null;
  busy: boolean;
  onDeleted: () => void;
  refresh: () => Promise<unknown>;
}) {
  const tr = useLabels();
  const remove = useRpc(workflowDelete);
  const [ids, setIds] = useState<string[] | null>(null);
  const [targets, setTargets] = useState<Candidate[]>([]);
  const [pending, setPending] = useState(false);
  const locked = useRef(false);
  const eligible = useMemo(
    () => templates.filter((row) => !isBuiltinTemplate(row.id)),
    [templates],
  );
  const selection = useMemo(() => new Set(ids), [ids]);
  const selected = useMemo(
    () => eligible.filter((row) => selection.has(row.id)),
    [eligible, selection],
  );
  const colors = useMemo(
    () => ({
      caption: { color: theme.colors.foregroundMuted },
      text: { color: theme.colors.foreground },
      error: { color: theme.colors.statusDanger },
    }),
    [theme.colors],
  );
  const all = selected.length === eligible.length;
  const action = { theme, compact };

  const toggle = useCallback((id: string) => {
    setIds((previous) =>
      previous?.includes(id) ? previous.filter((value) => value !== id) : [...(previous ?? []), id],
    );
  }, []);
  const selectAll = useCallback(() => {
    setIds(all ? [] : eligible.map((row) => row.id));
  }, [all, eligible]);
  const begin = useCallback(() => setIds([]), []);
  const end = useCallback(() => setIds(null), []);
  const ask = useCallback(() => {
    setTargets(selected.map((row) => (row.id === current?.id ? current : row)));
  }, [current, selected]);
  const cancel = useCallback(() => {
    if (!locked.current) setTargets([]);
  }, []);
  const onOpenChange = useCallback(
    (open: boolean) => {
      if (!open) cancel();
    },
    [cancel],
  );

  const confirm = useCallback(async () => {
    if (locked.current) return;
    locked.current = true;
    setPending(true);
    try {
      const failures = await deleteDocuments(targets, async ({ id, revision }) => {
        await remove({ id, revision });
        if (id === current?.id) onDeleted();
      });
      await refresh();
      const retry = failures.map(({ document: { id, name, revision }, error }) => ({
        id,
        name,
        revision,
        error,
      }));
      setTargets(retry);
      setIds(ids && retry.length ? retry.map((row) => row.id) : null);
    } finally {
      locked.current = false;
      setPending(false);
    }
  }, [current, targets, ids, remove, refresh, onDeleted]);

  let toolbar = null;
  if (ids) {
    toolbar = (
      <View style={styles.actions}>
        <WorkflowAction
          {...action}
          disabled={busy || !eligible.length}
          label={tr(all ? "Clear selection" : "Select all")}
          onPress={selectAll}
        />
        <WorkflowAction
          {...action}
          disabled={busy || !selected.length}
          label={tr("Delete selected") + " (" + selected.length + ")"}
          tone="danger"
          onPress={ask}
        />
        <WorkflowAction {...action} label={tr("Cancel")} onPress={end} />
      </View>
    );
  } else if (eligible.length) {
    toolbar = (
      <WorkflowAction {...action} label={tr("Select templates")} disabled={busy} onPress={begin} />
    );
  }

  const dialog = targets.length ? (
    <Modal
      title={tr("Confirm template deletion") + " (" + targets.length + ")"}
      open
      onOpenChange={onOpenChange}
    >
      <Modal.Content>
        <Text style={colors.caption}>
          {tr("This cannot be undone. Existing instances and runs will be kept.")}
        </Text>
        {targets.map((row) => (
          <View key={row.id}>
            <Text style={colors.text}>{row.name}</Text>
            {row.error ? <Text style={colors.error}>{row.error}</Text> : null}
          </View>
        ))}
        <View style={styles.actions}>
          <WorkflowAction {...action} label={tr("Cancel")} disabled={pending} onPress={cancel} />
          <WorkflowAction
            {...action}
            tone="danger"
            disabled={pending}
            label={tr(
              targets.some((row) => row.error) ? "Retry deletion" : "Confirm template deletion",
            )}
            onPress={confirm}
          />
        </View>
      </Modal.Content>
    </Modal>
  ) : null;
  return {
    dialog,
    toolbar,
    request: (row: Summary) => setTargets([row]),
    selecting: ids !== null,
    row: (row: Summary) => (
      <TemplateChoice
        {...action}
        row={row}
        toggle={toggle}
        disabled={busy || isBuiltinTemplate(row.id)}
        selected={selection.has(row.id)}
      />
    ),
  };
}

const styles = StyleSheet.create({
  actions: { flexDirection: "row", flexWrap: "wrap", gap: 8, alignItems: "center" },
});
