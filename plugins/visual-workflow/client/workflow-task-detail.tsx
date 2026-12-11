import { type PluginScreenProps, usePaseo, useRpc, useSettings } from "@getpaseo/plugin/client";
import { HtmlFrame, ScrollView } from "@getpaseo/plugin/client/ui";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { type ReactNode, useCallback, useMemo, useState } from "react";
import { Platform, StyleSheet, Text, View } from "react-native";
import { findRunRole, runtimeNodeId, workflowDiagramGraph } from "../shared/run-stages.js";
import { RoleWorkflowRun } from "./role-workflow-run.js";
import { workbenchSettings } from "../shared/dsh-workbench.js";
import { displayedTaskStatus, type Progress } from "../shared/progress.js";
import { type Run, type WorkflowTask, workflowControl, workflowRun } from "../shared/workflows.js";
import { useLabels } from "./labels.js";
import { WorkflowAction } from "./workflow-action.js";
import { WorkflowCanvas } from "./workflow-panel.js";
import { WorkflowRunCanvas } from "./workflow-run-canvas.js";
import { RunStageDetails, WorkflowProgress, workflowStatusColor } from "./workflow-progress.js";
import { WorkflowTaskSlide } from "./workflow-task-slide.js";

type Theme = PluginScreenProps["theme"];
const styles = StyleSheet.create({
  fill: { flex: 1, minWidth: 0, minHeight: 0 },
  header: { borderBottomWidth: 1, paddingHorizontal: 16, paddingVertical: 10, gap: 8 },
  actionRow: { flexDirection: "row", flexWrap: "wrap", gap: 6 },
  body: { gap: 16, paddingHorizontal: 16, paddingVertical: 18 },
  sections: { width: "100%", maxWidth: 1160, alignSelf: "center", gap: 16 },
  infoCard: { borderWidth: 1, borderRadius: 8, padding: 14, gap: 10 },
  field: { flexDirection: "row", flexWrap: "wrap", gap: 5 },
  title: { fontSize: 17, fontWeight: "600" },
  heading: { fontWeight: "600", fontSize: 15 },
  infoGrid: { gap: 8 },
  nodeDetails: { paddingVertical: 6, gap: 4 },
  legendDot: { width: 8, height: 8, borderRadius: 4 },
  legendEntry: { flexDirection: "row", alignItems: "center", gap: 5 },
});

function canResume(run: Run | undefined) {
  return (
    run?.status === "paused" ||
    run?.status === "interrupted" ||
    (run?.status === "permission" && !run.waitingOn?.length)
  );
}

function RunActions({
  run,
  workspaceId,
  hostId,
  theme,
  compact,
  openWorkflow,
  openCoordinator,
  openWaiting,
}: {
  run?: Run;
  workspaceId: string;
  hostId: string;
  theme: Theme;
  compact: boolean;
  openWorkflow: () => void;
  openCoordinator?: () => void;
  openWaiting?: () => void;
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
        cache.invalidateQueries({ queryKey: ["workflow-tasks-board", hostId] }),
        cache.invalidateQueries({ queryKey: ["workflow-task-detail", hostId, workspaceId] }),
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
      <View style={styles.actionRow}>
        <WorkflowAction
          label={tr("Open workflow")}
          onPress={openWorkflow}
          theme={theme}
          compact={compact}
          icon="ArrowUpRight"
        />
        {openCoordinator && (
          <WorkflowAction
            label={tr("Open coordinator conversation")}
            icon="MessageSquare"
            onPress={openCoordinator}
            theme={theme}
            compact={compact}
          />
        )}
        {openWaiting && (
          <WorkflowAction
            label={tr("Open waiting conversation")}
            icon="MessageSquare"
            onPress={openWaiting}
            theme={theme}
            compact={compact}
          />
        )}
        {run && status === "running" && (
          <WorkflowAction
            label={tr("Pause workflow")}
            onPress={pause}
            disabled={mutation.isPending}
            theme={theme}
            compact={compact}
          />
        )}
        {canResume(run) && (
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

interface TaskLocation {
  projectTitle: string;
  title: string;
}

function dateTime(value: string) {
  return new Date(value).toLocaleString();
}

function WorkflowInformation({
  run,
  location,
  theme,
}: {
  run: Run;
  location?: TaskLocation;
  theme: Theme;
}) {
  const tr = useLabels();
  const { colors } = theme;
  const cardStyle = useMemo(
    () => ({
      ...styles.infoCard,
      borderColor: colors.border,
      backgroundColor: colors.surface1,
    }),
    [colors],
  );
  const labelStyle = useMemo(() => ({ color: colors.foregroundMuted }), [colors.foregroundMuted]);
  const textStyle = useMemo(() => ({ color: colors.foreground }), [colors.foreground]);
  const headingStyle = useMemo(
    () => ({ ...styles.heading, color: colors.foreground }),
    [colors.foreground],
  );
  const fields = [
    ["Project", location?.projectTitle],
    ["Workspace", location?.title],
    ["Workflow template", run.template.name],
    ["Model", run.provider],
    ["Started at", dateTime(run.createdAt)],
    ["Updated at", dateTime(run.updatedAt)],
    ["Run identifier", run.id],
  ];
  return (
    <View style={cardStyle}>
      <Text accessibilityRole="header" style={headingStyle}>
        {tr("Workflow information")}
      </Text>
      <View style={styles.infoGrid}>
        {fields.flatMap(([label, value]) =>
          label && value
            ? [
                <View key={label} style={styles.field}>
                  <Text style={labelStyle}>{tr(label)} ·</Text>
                  <Text selectable style={textStyle}>
                    {value}
                  </Text>
                </View>,
              ]
            : [],
        )}
      </View>
    </View>
  );
}

function DiagramLegend({ theme }: { theme: Theme }) {
  const tr = useLabels();
  const muted = useMemo(() => ({ color: theme.colors.foregroundMuted }), [theme.colors]);
  const markers = useMemo(
    () =>
      ["complete", "running", "pending", "failed"].map((status) => ({
        status,
        dot: { ...styles.legendDot, backgroundColor: workflowStatusColor(status, theme.colors) },
      })),
    [theme.colors],
  );
  return (
    <View style={styles.actionRow}>
      {markers.map(({ status, dot }) => (
        <View key={status} style={styles.legendEntry}>
          <View style={dot} />
          <Text style={muted}>{tr(status)}</Text>
        </View>
      ))}
    </View>
  );
}

function TaskDiagram({
  run,
  progress,
  theme,
  renderRole,
}: {
  run: Run;
  progress: Progress;
  theme: Theme;
  renderRole: (nodeId: string, groupId?: string, label?: string) => ReactNode;
}) {
  const tr = useLabels();
  const graph = useMemo(() => workflowDiagramGraph(run.template), [run.template]);
  const [selected, setSelected] = useState<string>();
  const select = useCallback(
    (id: string) => setSelected((current) => (current === id ? undefined : id)),
    [],
  );
  const node = run.template.nodes.find((row) => row.id === selected);
  const nodeId = node && runtimeNodeId(node, run);
  const stage = progress.stages.find((row) => row.id === nodeId);
  const step = nodeId ? run.steps[nodeId] : undefined;
  const labels = useMemo(
    () => Object.fromEntries(progress.stages.map(({ id, label }) => [id, label])),
    [progress.stages],
  );
  const statuses = useMemo(
    () => Object.fromEntries(progress.stages.map(({ id, status }) => [id, status])),
    [progress.stages],
  );
  const expandable = useMemo(
    () =>
      new Set(
        progress.stages
          .filter(({ members, phases }) => members.length || phases)
          .map(({ id }) => id),
      ),
    [progress.stages],
  );
  const color = theme.colors.foreground;
  const heading = useMemo(() => ({ ...styles.heading, color }), [color]);
  const body = useMemo(() => ({ color }), [color]);
  return (
    <View style={styles.infoGrid} testID="workflow-task-diagram">
      <Text accessibilityRole="header" style={heading}>
        {tr("Workflow diagram")}
      </Text>
      <DiagramLegend theme={theme} />
      {Platform.OS === "web" && typeof HtmlFrame !== "undefined" ? (
        <WorkflowRunCanvas
          key={run.id}
          run={run}
          progress={progress}
          theme={theme}
          selected={selected}
          select={select}
        />
      ) : (
        <WorkflowCanvas
          graph={graph}
          run={run}
          theme={theme}
          selected={selected}
          select={select}
          stageLabels={labels}
          stageStatuses={statuses}
          expandable={expandable}
          runStatus={progress.status === "not_started" ? run.status : progress.status}
          interactive
        />
      )}
      {node && (
        <View style={styles.nodeDetails} testID="workflow-diagram-node-details">
          <Text style={heading}>{tr(stage?.label ?? String(node.data.label ?? node.id))}</Text>
          <Text style={body}>
            {tr(
              displayedTaskStatus(
                stage?.status ?? step?.status ?? "pending",
                progress.status,
                stage?.attention,
                Boolean(progress.attention),
              ),
            )}
          </Text>
          {stage ? (
            <RunStageDetails
              stage={stage}
              theme={theme}
              runStatus={progress.status}
              renderRole={renderRole}
            />
          ) : (
            step?.error && (
              <Text style={body} selectable>
                {step.error}
              </Text>
            )
          )}
        </View>
      )}
    </View>
  );
}

export function WorkflowTaskDetail({
  task,
  location,
  width,
  close,
  host,
  theme,
  layout,
  navigation,
  openScreen,
}: Pick<PluginScreenProps, "host" | "theme" | "layout" | "navigation" | "openScreen"> & {
  task: WorkflowTask;
  location?: TaskLocation;
  width: number;
  close: () => void;
}) {
  const tr = useLabels();
  const { workspaceId, id: runId } = task;
  const read = useRpc(workflowRun);
  const settings = useSettings(workbenchSettings);
  const api = usePaseo();
  const query = useQuery({
    queryKey: ["workflow-task-detail", host.id, workspaceId, runId],
    queryFn: () => read({ id: runId, workspaceId }),
    refetchInterval: settings.status === "ready" ? settings.values.runPollMs : 1500,
    refetchOnReconnect: "always",
    retry: false,
  });
  const run = query.data;
  const showDiagram = useCallback(
    (progress: Progress) => {
      if (!run) return null;
      return (
        <TaskDiagram
          run={run}
          progress={progress}
          theme={theme}
          renderRole={buildRoleView(run, theme, progress.status)}
        />
      );
    },
    [run, theme],
  );
  const roleView = useMemo(() => run && buildRoleView(run, theme, run.status), [run, theme]);
  const coordinatorId = run?.teamLeadId;
  const coordinator = useQuery({
    queryKey: ["workflow-task-coordinator", host.id, coordinatorId],
    enabled: Boolean(coordinatorId && navigation),
    queryFn: async () => {
      if (!coordinatorId) return null;
      const result = await api.agents.ref(coordinatorId).refresh();
      const agent = result?.agent;
      return agent?.workspaceId === workspaceId && !agent.archivedAt ? agent.id : null;
    },
    refetchInterval: (record) => (record.state.data ? false : 3000),
    retry: false,
  });
  const openWorkflow = useCallback(
    () => openScreen({ screenId: "workflow", params: { workspaceId, runId } }),
    [openScreen, workspaceId, runId],
  );
  const agentId = coordinator.data;
  const waitingAgentId = run?.waitingOn?.[0]?.agentId;
  const openWaiting = useCallback(() => {
    if (waitingAgentId) navigation?.openAgent({ agentId: waitingAgentId, serverId: host.id });
  }, [waitingAgentId, navigation, host.id]);
  const openCoordinator = useCallback(() => {
    if (agentId) navigation?.openAgent({ agentId, serverId: host.id });
  }, [agentId, navigation, host.id]);
  const { colors } = theme;
  const headerStyle = useMemo(
    () => ({
      ...styles.header,
      backgroundColor: colors.surface0,
      borderBottomColor: colors.border,
    }),
    [colors],
  );
  const titleStyle = useMemo(
    () => ({ ...styles.title, color: colors.foreground }),
    [colors.foreground],
  );
  const mutedStyle = useMemo(() => ({ color: colors.foregroundMuted }), [colors.foregroundMuted]);
  return (
    <WorkflowTaskSlide
      width={width}
      platform={layout.platform}
      close={close}
      backgroundColor={colors.surface0}
    >
      {(requestClose) => (
        <>
          <View style={headerStyle}>
            <WorkflowAction
              label={tr("Back to workflow tasks")}
              tone="ghost"
              icon="ArrowLeft"
              onPress={requestClose}
              theme={theme}
              compact={layout.compact}
            />
            <Text accessibilityRole="header" numberOfLines={2} style={titleStyle}>
              {run?.title ?? task.title}
            </Text>
            <RunActions
              run={run}
              workspaceId={workspaceId}
              hostId={host.id}
              openWorkflow={openWorkflow}
              openCoordinator={agentId ? openCoordinator : undefined}
              openWaiting={waitingAgentId && navigation ? openWaiting : undefined}
              theme={theme}
              compact={layout.compact}
            />
          </View>
          <ScrollView
            testID="workflow-run-details"
            style={styles.fill}
            contentContainerStyle={styles.body}
          >
            <View style={styles.sections}>
              <WorkflowProgress
                workspaceId={workspaceId}
                hostId={host.id}
                theme={theme}
                compact={layout.compact}
                runId={runId}
                showWorkspace={navigation?.openWorkspace}
                fullStages
                renderDiagram={showDiagram}
                renderRole={roleView}
              />
              {run ? (
                <WorkflowInformation run={run} location={location} theme={theme} />
              ) : (
                <Text accessibilityLiveRegion="polite" style={mutedStyle}>
                  {query.error?.message ?? tr("Loading workflows…")}
                </Text>
              )}
            </View>
          </ScrollView>
        </>
      )}
    </WorkflowTaskSlide>
  );
}

function buildRoleView(run: Run, theme: Theme, status: Progress["status"]) {
  return (id: string, groupId?: string, label?: string) => {
    const role = findRunRole(run, id, groupId);
    if (!role) return null;
    return (
      <RoleWorkflowRun
        key={id}
        title={label ?? role.label}
        workflow={role.workflow}
        step={role.step}
        run={run}
        runStatus={status === "not_started" ? run.status : status}
        theme={theme}
      />
    );
  };
}
