import { useRpc } from "@getpaseo/plugin/client";
import { copyText, ScrollView } from "@getpaseo/plugin/client/ui";
import { useCallback, useEffect, useMemo, useState } from "react";
import { StyleSheet, View, Text } from "react-native";
import { edaReportSaveVersion, versionName, type ReportVersion } from "../shared/reports";
import { reportMarkdown } from "../shared/report-link";
import { versionTitle } from "./library-tree";
import type { SharedProps } from "./model";
import { Button, Copy, Field, Notice, rail } from "./ui";

type Props = Pick<SharedProps, "tr" | "colors" | "workspaceId" | "compact"> & {
  path: string;
  absolutePath: string;
  digest: string;
  version?: ReportVersion;
  currentLine: () => number | undefined;
  saved: (path: string) => void;
};
const styles = StyleSheet.create({
  row: { ...rail, paddingHorizontal: 12, paddingVertical: 5, borderBottomWidth: 1 },
  form: { gap: 10, padding: 12 },
  box: { maxHeight: "65%", flexShrink: 1 },
  fields: { ...rail, alignItems: "flex-start" },
  field: { flexGrow: 1, flexBasis: 180, minWidth: 0 },
});

function SaveVersion({
  path,
  version,
  colors,
  tr,
  compact,
  workspaceId,
  digest,
  saved,
  close,
}: Props & { close: () => void }) {
  const save = useRpc(edaReportSaveVersion);
  const [moduleName, setModuleName] = useState(version?.moduleName ?? "");
  const [label, setLabel] = useState("");
  const [run, setRun] = useState(false);
  const [saving, setSaving] = useState(false);
  const [failure, setFailure] = useState("");
  const valid = versionName.safeParse(moduleName).success && versionName.safeParse(label).success;
  const toggle = useCallback(() => setRun((value) => !value), []);
  const submit = useCallback(async () => {
    if (saving || !valid) return;
    setSaving(true);
    setFailure("");
    try {
      const result = await save({
        workspaceId,
        path,
        digest,
        moduleName,
        label,
        scope: run ? "run" : "file",
      });
      saved(result.path + "/" + path);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (message.includes("already has a version"))
        setFailure(tr("Choose another version name. This one already exists."));
      else if (message.includes("128 MiB"))
        setFailure(tr("A saved version can contain up to 128 MiB."));
      else setFailure(message);
    } finally {
      setSaving(false);
    }
  }, [saving, valid, save, workspaceId, path, digest, moduleName, label, run, saved, tr]);
  return (
    <ScrollView
      style={styles.box}
      contentContainerStyle={styles.form}
      keyboardShouldPersistTaps="handled"
    >
      <View style={styles.fields}>
        <View style={styles.field}>
          <Field
            colors={colors}
            compact={compact}
            label={tr("Design module")}
            value={moduleName}
            onChange={setModuleName}
            placeholder="uart_rx"
          />
        </View>
        <View style={styles.field}>
          <Field
            colors={colors}
            compact={compact}
            label={tr("Version name")}
            value={label}
            onChange={setLabel}
            placeholder="v2.1"
          />
        </View>
      </View>
      {!!version?.id && (
        <View style={rail}>
          <Button
            colors={colors}
            compact={compact}
            label={tr("Selected file")}
            primary={!run}
            onPress={toggle}
            disabled={!run || saving}
          />
          <Button
            colors={colors}
            compact={compact}
            label={tr("All reports in this run")}
            primary={run}
            onPress={toggle}
            disabled={run || saving}
          />
        </View>
      )}
      <Copy colors={colors} quiet>
        {tr(
          "Save a copy under eda-report-versions in this workspace. Existing versions are preserved.",
        )}
      </Copy>
      {!!label && !valid && (
        <Copy colors={colors} quiet>
          {tr(
            "Start with a letter or digit. Use spaces, dots, hyphens or underscores between words.",
          )}
        </Copy>
      )}
      {!!failure && (
        <Notice colors={colors} error>
          {failure}
        </Notice>
      )}
      <View style={rail}>
        <Button
          colors={colors}
          compact={compact}
          label={tr("Save copy")}
          icon="Archive"
          primary
          disabled={!valid || saving}
          onPress={submit}
        />
        <Button
          colors={colors}
          compact={compact}
          label={tr("Cancel")}
          disabled={saving}
          onPress={close}
        />
      </View>
    </ScrollView>
  );
}

export function ReportVersionActions(props: Props) {
  const { version, colors, tr, workspaceId, absolutePath, digest, compact, currentLine } = props;
  const [editing, setEditing] = useState(false);
  const [notice, setNotice] = useState("");
  const appearance = useMemo(
    () =>
      StyleSheet.create({
        row: { ...styles.row, borderBottomColor: colors.border },
        label: { fontSize: 12, color: colors.foregroundMuted, flex: 1, minWidth: 60 },
      }),
    [colors],
  );
  const toggle = useCallback(() => setEditing((value) => !value), []);
  const copy = useCallback(async () => {
    try {
      await copyText(
        reportMarkdown({ workspaceId, path: absolutePath, digest, line: currentLine() }),
      );
      setNotice(tr("Link copied"));
    } catch {
      setNotice(tr("Could not copy link"));
    }
  }, [workspaceId, absolutePath, digest, currentLine, tr]);
  useEffect(() => {
    if (!notice) return;
    const handle = setTimeout(() => setNotice(""), 2400);
    return () => clearTimeout(handle);
  }, [notice]);
  const title = version
    ? [version.moduleName, versionTitle(version, tr)].filter(Boolean).join(" · ")
    : "";
  return (
    <>
      <View style={appearance.row}>
        <Text style={appearance.label} numberOfLines={2} ellipsizeMode="middle">
          {notice || title}
        </Text>
        <Button
          colors={colors}
          compact={compact}
          icon="Link"
          label={compact ? "" : tr("Copy link")}
          accessibleLabel={tr("Copy link")}
          onPress={copy}
        />
        {version && version.source !== "saved" && (
          <Button
            colors={colors}
            compact={compact}
            icon="Archive"
            label={compact ? "" : tr("Save version")}
            accessibleLabel={tr("Save version")}
            onPress={toggle}
          />
        )}
      </View>
      {editing && <SaveVersion {...props} close={toggle} />}
    </>
  );
}
