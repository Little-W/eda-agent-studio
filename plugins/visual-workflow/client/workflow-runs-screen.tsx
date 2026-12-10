import { type PluginScreenProps, useRpc, useSettings } from "@getpaseo/plugin/client";
import { ScrollView } from "@getpaseo/plugin/client/ui";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback, useMemo, useState } from "react";
import { Pressable, Text, View } from "react-native";
import { workbenchSettings } from "../shared/dsh-workbench.js";
import { workflowControl, workflowList } from "../shared/workflows.js";
import { useLabels } from "./labels.js";
import { WorkflowAction } from "./workflow-action.js";
import { WorkflowProgress } from "./workflow-progress.js";
import { useWorkflowDirectory, useWorkflowSelection } from "./workflow-selection.js";

type Run = (typeof workflowList.output)["_output"]["runs"][number];
type Theme = PluginScreenProps["theme"];
const activeStates = new Set(["running", "paused", "permission", "interrupted"]);
const fill = { flex: 1, minHeight: 0, minWidth: 0 };
const body = { padding: 14, gap: 10 };
const heading = { fontWeight: "600", paddingHorizontal: 8 } as const;
const narrowList = { maxHeight: "38%", flexGrow: 0 } as const;
const runList = { width: 280, minWidth: 0, flexGrow: 0 } as const;
const actions = { flexDirection: "row", flexWrap: "wrap", gap: 6 } as const;

function RunRow({
  run,
  selected,
  choose,
  theme,
}: {
  run: Run;
  selected: boolean;
  choose: (id: string) => void;
  theme: Theme;
}) {
  const tr = useLabels();
  const select = useCallback(() => choose(run.id), [choose, run.id]);
  const { colors } = theme;
  const card = useMemo(
    () => ({
      borderWidth: 1,
      borderColor: selected ? colors.accent : colors.border,
      backgroundColor: selected ? colors.surface1 : colors.surface0,
      padding: 10,
      gap: 4,
      borderRadius: 6,
    }),
    [selected, colors],
  );
  const title = useMemo(() => ({ color: colors.foreground, fontWeight: "500" as const }), [colors]);
  const details = useMemo(() => ({ color: colors.foregroundMuted, fontSize: 12 }), [colors]);
  return (
    <Pressable accessibilityRole="button" aria-pressed={selected} onPress={select} style={card}>
      <Text style={title}>{run.title}</Text>
      <Text style={details}>
        {tr(run.status)} · {new Date(run.updatedAt).toLocaleString()}
      </Text>
    </Pressable>
  );
}

function RunList({
  runs,
  theme,
  compact,
  choose,
  selected,
}: {
  runs: Run[];
  theme: Theme;
  compact: boolean;
  choose: (id: string) => void;
  selected?: string;
}) {
  const tr = useLabels();
  const label = useMemo(() => ({ ...heading, color: theme.colors.foreground }), [theme]);
  const sections = [
    { label: "Active runs", entries: runs.filter((run) => activeStates.has(run.status)) },
    { label: "Earlier runs", entries: runs.filter((run) => !activeStates.has(run.status)) },
  ];
  return (
    <ScrollView
      testID="workflow-run-list"
      style={compact ? narrowList : runList}
      contentContainerStyle={body}
    >
      {sections.map(
        (section) =>
          section.entries.length > 0 && (
            <View key={section.label} style={sectionStyle}>
              <Text accessibilityRole="header" style={label}>
                {tr(section.label)} ({section.entries.length})
              </Text>
              {section.entries.map((run) => (
                <RunRow
                  key={run.id}
                  run={run}
                  theme={theme}
                  selected={selected === run.id}
                  choose={choose}
                />
              ))}
            </View>
          ),
      )}
    </ScrollView>
  );
}

const noRuns: Run[] = [];
const sectionStyle = { gap: 6 };

function RunActions({
  run,
  workspaceId,
  hostId,
  theme,
  compact,
  openWorkflow,
}: {
  run?: Run;
  workspaceId: string;
  hostId: string;
  theme: Theme;
  compact: boolean;
  openWorkflow: () => void;
}) {
  const tr = useLabels();
  const control = useRpc(workflowControl);
  const cache = useQueryClient();
  const [confirmCancel, setConfirmCancel] = useState(false);
  const mutation = useMutation({
    mutationFn: ({ id, action }: Omit<(typeof workflowControl.input)["_input"], "workspaceId">) =>
      control({ id, workspaceId, action }),
    onSuccess: async () => {
      setConfirmCancel(false);
      await Promise.all([
        cache.invalidateQueries({ queryKey: ["workflow-runs-page", hostId, workspaceId] }),
        cache.invalidateQueries({ queryKey: ["visual-workflow", "progress", hostId] }),
      ]);
    },
  });
  const errorStyle = useMemo(() => ({ color: theme.colors.statusDanger }), [theme]);
  const status = run?.status;
  const runId = run?.id;
  const { mutate } = mutation;
  const pause = useCallback(() => {
    if (runId) mutate({ id: runId, action: "pause" });
  }, [runId, mutate]);
  const resume = useCallback(() => {
    if (runId) mutate({ id: runId, action: "resume" });
  }, [runId, mutate]);
  const retry = useCallback(() => {
    if (runId) mutate({ id: runId, action: "retry" });
  }, [runId, mutate]);
  const cancel = useCallback(() => {
    if (!runId) return;
    if (confirmCancel) mutate({ id: runId, action: "cancel" });
    else setConfirmCancel(true);
  }, [runId, confirmCancel, mutate]);
  const keep = useCallback(() => setConfirmCancel(false), []);
  const canCancel = run && status !== "completed" && status !== "cancelled";
  return (
    <>
      <View style={actions}>
        <WorkflowAction
          label={tr("Open workflow")}
          onPress={openWorkflow}
          theme={theme}
          compact={compact}
          icon="ArrowUpRight"
        />
        {run && status === "running" && (
          <WorkflowAction
            label={tr("Pause workflow")}
            onPress={pause}
            disabled={mutation.isPending}
            theme={theme}
            compact={compact}
          />
        )}
        {run && (status === "paused" || status === "interrupted" || status === "permission") && (
          <WorkflowAction
            label={tr("Resume workflow")}
            onPress={resume}
            disabled={mutation.isPending}
            theme={theme}
            compact={compact}
          />
        )}
        {run && status === "failed" && (
          <WorkflowAction
            label={tr("Retry node")}
            onPress={retry}
            disabled={mutation.isPending}
            theme={theme}
            compact={compact}
          />
        )}
        {canCancel && (
          <WorkflowAction
            label={tr(confirmCancel ? "Confirm workflow cancellation" : "Cancel workflow")}
            onPress={cancel}
            disabled={mutation.isPending}
            theme={theme}
            compact={compact}
            tone="danger"
          />
        )}
        {canCancel && confirmCancel && (
          <WorkflowAction
            label={tr("Keep workflow")}
            onPress={keep}
            disabled={mutation.isPending}
            theme={theme}
            compact={compact}
          />
        )}
      </View>
      {mutation.error && (
        <Text selectable accessibilityLiveRegion="polite" style={errorStyle}>
          {mutation.error.message}
        </Text>
      )}
    </>
  );
}

function WorkspaceRuns({
  workspaceId,
  host,
  layout,
  theme,
  navigation,
  params,
  openScreen,
}: PluginScreenProps & {
  workspaceId: string;
}) {
  const [selection, setSelection] = useState(params.runId);
  const tr = useLabels();
  const list = useRpc(workflowList);
  const settings = useSettings(workbenchSettings);
  const runs = useQuery({
    queryKey: ["workflow-runs-page", host.id, workspaceId],
    queryFn: async () => (await list({ workspaceId })).runs,
    refetchInterval: settings.status === "ready" ? settings.values.runPollMs : 1500,
    refetchOnReconnect: "always",
    retry: false,
  });
  const available = runs.data ?? noRuns;
  const current =
    selection ??
    (params.templateId
      ? undefined
      : (available.find((run) => activeStates.has(run.status)) ?? available[0])?.id);
  const openWorkflow = useCallback(
    () =>
      openScreen({
        screenId: "workflow",
        params: {
          workspaceId,
          ...(current ? { runId: current } : {}),
          ...(params.templateId ? { templateId: params.templateId } : {}),
        },
      }),
    [openScreen, workspaceId, current, params.templateId],
  );
  const split = useMemo(
    () => ({
      ...fill,
      flexDirection: layout.compact ? ("column" as const) : ("row" as const),
      backgroundColor: theme.colors.surface0,
    }),
    [layout.compact, theme],
  );
  const notice = useMemo(() => ({ color: theme.colors.foregroundMuted, padding: 14 }), [theme]);
  return (
    <View style={split}>
      {available.length > 0 && (
        <RunList
          runs={available}
          theme={theme}
          compact={layout.compact}
          choose={setSelection}
          selected={current}
        />
      )}
      <ScrollView
        key={current ?? params.templateId}
        testID="workflow-run-details"
        style={fill}
        contentContainerStyle={body}
      >
        {(runs.isError || runs.fetchStatus === "paused") && (
          <Text accessibilityLiveRegion="polite" style={notice}>
            {tr("Reconnecting to the workflow host…")}
          </Text>
        )}
        {current || params.templateId ? (
          <>
            <RunActions
              run={available.find((run) => run.id === current)}
              workspaceId={workspaceId}
              hostId={host.id}
              openWorkflow={openWorkflow}
              theme={theme}
              compact={layout.compact}
            />
            <WorkflowProgress
              workspaceId={workspaceId}
              hostId={host.id}
              theme={theme}
              compact={layout.compact}
              runId={current}
              templateId={current ? undefined : params.templateId}
              showWorkspace={navigation?.openWorkspace}
              fullStages
            />
          </>
        ) : (
          <Text style={notice}>
            {tr(runs.isPending ? "Loading workflows…" : "No runs in this workspace")}
          </Text>
        )}
      </ScrollView>
    </View>
  );
}

export function WorkflowRunsScreen(props: PluginScreenProps) {
  const directory = useWorkflowDirectory(props.host.id);
  const { workspace } = useWorkflowSelection(directory.data, props.params);
  const tr = useLabels();
  const notice = useMemo(
    () => ({ padding: 16, color: props.theme.colors.foregroundMuted }),
    [props.theme],
  );
  if (!workspace) {
    return (
      <Text style={notice}>
        {tr(directory.isPending ? "Loading workflows…" : "Workflow unavailable in this workspace")}
      </Text>
    );
  }
  return (
    <WorkspaceRuns
      key={JSON.stringify([workspace.id, props.params.runId, props.params.templateId])}
      {...props}
      workspaceId={workspace.id}
    />
  );
}
