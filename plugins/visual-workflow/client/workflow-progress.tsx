import {
  type PluginSurfaceProps,
  useRpc,
  useSettings,
  useWorkspaceLayout,
} from "@getpaseo/plugin/client";
import { ScrollView } from "@getpaseo/plugin/client/ui";
import { useQuery } from "@tanstack/react-query";
import { useCallback, useMemo, useState } from "react";
import { Pressable, Text, View } from "react-native";
import { workbenchSettings } from "../shared/dsh-workbench.js";
import { workflowProgress, type Progress, type WorkflowTarget } from "../shared/progress.js";
import { useLabels } from "./labels.js";
import { WorkflowAction } from "./workflow-action.js";

type Theme = PluginSurfaceProps["theme"];
type Props = WorkflowTarget & {
  workspaceId: string;
  hostId: string;
  flowId?: string;
  openRuns?: (runId?: string) => void;
  fullStages?: boolean;
  theme: Theme;
  compact: boolean;
  showWorkspace?: (target: { workspaceId: string }) => void;
};

const row = { flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 8 } as const;
const splitRow = { ...row, justifyContent: "space-between" } as const;
const titleBox = { flex: 1, minWidth: 130 };
const toggleStyle = { paddingVertical: 4 };
const stageList = { maxHeight: 170 };
const listContent = { gap: 4, paddingVertical: 4 };
const stageBox = { gap: 3 };
const memberIndent = { marginLeft: 18 };

function progressStyles(colors: Theme["colors"]) {
  const status = {
    failed: { color: colors.statusDanger },
    warning: { color: colors.statusWarning },
    complete: { color: colors.statusSuccess },
    running: { color: colors.accent },
    pending: { color: colors.foregroundMuted },
  };
  return {
    panel: {
      paddingHorizontal: 14,
      paddingVertical: 8,
      gap: 5,
      borderColor: colors.border,
      borderBottomWidth: 1,
      backgroundColor: colors.surface1,
    },
    title: { color: colors.foreground, fontSize: 16, fontWeight: "600" },
    heading: { color: colors.foreground, fontWeight: "600" },
    task: { color: colors.foreground, flexShrink: 1 },
    muted: { color: colors.foregroundMuted, fontSize: 12 },
    track: { height: 5, borderRadius: 3, backgroundColor: colors.surface2, overflow: "hidden" },
    stageCard: {
      backgroundColor: colors.surface0,
      borderColor: colors.border,
      borderRadius: 6,
      borderWidth: 1,
      gap: 6,
      padding: 10,
    },
    status,
  } as const;
}
type Styles = ReturnType<typeof progressStyles>;

function statusColor(status: string, styles: Styles) {
  switch (status) {
    case "failed":
      return styles.status.failed;
    case "permission":
    case "interrupted":
    case "paused":
      return styles.status.warning;
    case "complete":
    case "completed":
      return styles.status.complete;
    case "running":
    case "dispatching":
      return styles.status.running;
    default:
      return styles.status.pending;
  }
}

function displayedTaskStatus(taskStatus: string, runStatus: string) {
  return ["running", "dispatching"].includes(taskStatus) &&
    ["paused", "permission", "interrupted", "cancelled"].includes(runStatus)
    ? runStatus
    : taskStatus;
}

function StageList({
  progress,
  styles,
  full,
}: {
  progress: Progress;
  styles: Styles;
  full?: boolean;
}) {
  const tr = useLabels();
  const contents = progress.stages.map((stage) => (
    <View key={stage.id} style={full ? styles.stageCard : stageBox}>
      {[stage, ...stage.members].map((task, index) => {
        const status = displayedTaskStatus(task.status, progress.status);
        return (
          <View
            key={index ? "member-" + task.id : "stage"}
            style={index ? memberIndent : undefined}
          >
            <View style={splitRow}>
              <Text style={full && index === 0 ? styles.heading : styles.task}>{task.label}</Text>
              <Text style={statusColor(status, styles)}>
                {tr(status)}
                {task.attempt > 1 ? ` · ${tr("Attempt")} ${task.attempt}` : ""}
              </Text>
            </View>
            {task.error && (
              <Text selectable style={styles.status.failed}>
                {task.error}
              </Text>
            )}
          </View>
        );
      })}
    </View>
  ));
  return full ? (
    <View style={listContent}>
      <Text accessibilityRole="header" style={styles.heading}>
        {tr("Workflow stages")}
      </Text>
      {contents}
    </View>
  ) : (
    <ScrollView nestedScrollEnabled style={stageList} contentContainerStyle={listContent}>
      {contents}
    </ScrollView>
  );
}

function ProgressDetails({
  progress,
  styles,
  full,
  summary,
}: {
  progress: Progress;
  styles: Styles;
  full: boolean;
  summary: boolean;
}) {
  const tr = useLabels();
  const [expanded, setExpanded] = useState(false);
  const toggle = useCallback(() => setExpanded((value) => !value), []);
  const current = progress.stages.filter((stage) =>
    ["running", "dispatching", "failed"].includes(stage.status),
  );
  const color = statusColor(progress.status, styles);
  const barColor = progress.status === "not_started" ? styles.status.running.color : color.color;
  const bar = useMemo(
    () => ({
      height: 5,
      width: `${progress.percent ?? 0}%` as const,
      backgroundColor: barColor,
    }),
    [progress.percent, barColor],
  );
  return (
    <>
      <View style={row}>
        <Text style={styles.heading}>
          {tr("Estimated progress")} {progress.percent === null ? "—" : progress.percent + "%"}
        </Text>
        <Text style={styles.muted}>
          {tr("Completed tasks")} {progress.completed} / {progress.total}
        </Text>
        {!summary && !full && (
          <Pressable
            accessibilityRole="button"
            aria-expanded={expanded}
            onPress={toggle}
            style={toggleStyle}
          >
            <Text style={styles.status.running}>
              {tr(expanded ? "Hide stages" : "Show stages")} ({progress.stages.length})
            </Text>
          </Pressable>
        )}
      </View>
      <View
        accessibilityRole="progressbar"
        accessibilityLabel={tr("Estimated progress")}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={progress.percent ?? undefined}
        style={styles.track}
      >
        <View style={bar} />
      </View>
      {!full && !expanded && current.length > 0 && (
        <Text numberOfLines={2} style={styles.muted}>
          {current.map((stage) => stage.label).join(" · ")}
        </Text>
      )}
      {!summary && progress.error && (
        <Text selectable style={color}>
          {progress.error}
        </Text>
      )}
      {(full || expanded) && <StageList progress={progress} styles={styles} full={full} />}
    </>
  );
}

function ProgressHeader({
  progress,
  styles,
  title,
  theme,
  compact,
  open,
  disabled,
  viewRuns,
}: {
  progress: Progress | null | undefined;
  styles: Styles;
  title: string;
  theme: Theme;
  compact: boolean;
  open: () => void;
  disabled: boolean;
  viewRuns?: () => void;
}) {
  const tr = useLabels();
  const status = progress?.status ?? "not_started";
  const color = statusColor(status, styles).color;
  const statusStyle = useMemo(() => ({ color, fontWeight: "600" as const }), [color]);
  return (
    <View style={splitRow}>
      <View style={titleBox}>
        <Text style={styles.muted}>{tr("Current workflow")}</Text>
        <Text numberOfLines={2} style={styles.title}>
          {title}
        </Text>
      </View>
      {progress?.requiresEdaToolbox && ["not_started", "failed"].includes(status) && (
        <Text style={styles.muted}>
          {tr("This workflow requires eda-toolbox and the reports produced by its EDA tools.")}
        </Text>
      )}
      {progress && (
        <Text style={statusStyle}>{tr(status === "not_started" ? "Not started" : status)}</Text>
      )}
      {viewRuns && (
        <WorkflowAction
          label={tr("Workflow runs")}
          compact={compact}
          theme={theme}
          icon="List"
          onPress={viewRuns}
        />
      )}
      <WorkflowAction
        label={tr("EDA toolbox")}
        compact={compact}
        theme={theme}
        icon="ArrowUpRight"
        onPress={open}
        disabled={disabled}
      />
    </View>
  );
}

function reconnectMessage(
  tr: ReturnType<typeof useLabels>,
  progress: Progress | null | undefined,
  error: Error | null,
) {
  const message = tr("Reconnecting to the workflow host…");
  if (progress?.updatedAt)
    return (
      message + " " + tr("Last update") + " " + new Date(progress.updatedAt).toLocaleTimeString()
    );
  if (!progress && error) return message + " " + error.message;
  return message;
}

export function WorkflowProgress({
  workspaceId,
  hostId,
  templateId,
  flowId,
  sessionId,
  runId,
  theme,
  compact,
  showWorkspace,
  openRuns,
  fullStages = false,
}: Props) {
  const tr = useLabels();
  const styles = useMemo(() => progressStyles(theme.colors), [theme.colors]);
  const read = useRpc(workflowProgress);
  const settings = useSettings(workbenchSettings);
  const layout = useWorkspaceLayout(workspaceId);
  const [navigationError, setNavigationError] = useState("");
  const target = { workspaceId, templateId, flowId, runId, sessionId };
  const query = useQuery({
    queryKey: ["visual-workflow", "progress", hostId, target],
    queryFn: () => read(target),
    refetchInterval: settings.status === "ready" ? settings.values.runPollMs : 1500,
    refetchOnReconnect: "always",
    retry: false,
  });
  const { data: progress, refetch } = query;
  const retry = useCallback(() => void refetch(), [refetch]);
  const disconnected = query.isError || query.fetchStatus === "paused";
  const selectedId = runId || templateId || flowId;
  const fallbackTitle = selectedId || tr("No workflow run");
  const title =
    progress?.title ??
    (query.isPending && !disconnected ? tr("Loading workflows…") : fallbackTitle);
  const selectedRun = progress?.runId;
  const viewRuns = useCallback(() => openRuns?.(selectedRun), [openRuns, selectedRun]);
  const openToolbox = useCallback(() => {
    try {
      setNavigationError("");
      layout.open({
        panelId: "eda-toolbox/toolbox",
        ...(selectedRun ? { params: { runId: selectedRun } } : {}),
      });
      showWorkspace?.({ workspaceId });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      setNavigationError(
        message.includes("is not registered")
          ? tr(
              "The EDA toolbox is unavailable on this host. Install or enable eda-toolbox to open its panel.",
            )
          : message,
      );
    }
  }, [layout, selectedRun, workspaceId, showWorkspace, tr]);
  return (
    <View style={styles.panel}>
      <ProgressHeader
        progress={progress}
        title={title}
        styles={styles}
        compact={compact}
        theme={theme}
        open={openToolbox}
        disabled={Boolean(runId && progress === undefined)}
        viewRuns={openRuns ? viewRuns : undefined}
      />
      {disconnected && (
        <View style={row}>
          <Text accessibilityLiveRegion="polite" style={styles.status.warning}>
            {reconnectMessage(tr, progress, query.error)}
          </Text>
          <WorkflowAction label={tr("Try again")} compact={compact} theme={theme} onPress={retry} />
        </View>
      )}
      {progress === null && selectedId && (
        <Text style={styles.muted}>{tr("Workflow unavailable in this workspace")}</Text>
      )}
      {navigationError ? <Text style={styles.status.failed}>{navigationError}</Text> : null}
      {progress && (
        <ProgressDetails
          progress={progress}
          styles={styles}
          full={fullStages}
          summary={Boolean(openRuns)}
        />
      )}
    </View>
  );
}
