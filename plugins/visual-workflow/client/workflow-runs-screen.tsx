import { type PluginScreenProps, useRpc, useSettings } from "@getpaseo/plugin/client";
import { Icon, ScrollView } from "@getpaseo/plugin/client/ui";
import { useQuery } from "@tanstack/react-query";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Animated,
  Easing,
  type LayoutChangeEvent,
  type PressableStateCallbackType,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  View,
} from "react-native";
import { workbenchSettings } from "../shared/dsh-workbench.js";
import { type WorkflowTask, workflowTasks } from "../shared/workflows.js";
import { useLabels } from "./labels.js";
import { WorkflowAction } from "./workflow-action.js";
import { workflowStatusColor } from "./workflow-progress.js";
import { displayedTaskStatus } from "../shared/progress.js";
import {
  type BoardOptions,
  type TaskFilter,
  initialOptions,
  toggleFilter,
  visibleWorkflowTasks,
} from "./workflow-task-board.js";
import { toggleAllWorkspaces, workflowFilterChoices } from "./workflow-task-filter-data.js";
import { type LaneWidth } from "../shared/workflow-board-settings.js";
import { LANES, boardLaneLayout } from "./better-paseo-menu/lane-layout.js";
import { useLaneWidth } from "./better-paseo-menu/lane-width-motion.js";
import { useReducedMotion } from "./better-paseo-menu/use-reduced-motion.js";
import { useWorkflowLaneWidth } from "./workflow-lane-width-settings.js";
import { MenuBoundsContext } from "./better-paseo-menu/cascade-menu.js";
import { WorkflowTaskToolbar } from "./workflow-task-toolbar.js";
import { WorkflowTaskDetail } from "./workflow-task-detail.js";
import { useWorkflowDirectory } from "./workflow-selection.js";

type Theme = PluginScreenProps["theme"];
type Directory = NonNullable<ReturnType<typeof useWorkflowDirectory>["data"]>;
type Workspace = Directory["workspaces"][number];
type Lane = "waiting" | "running" | "review" | "finished" | "cancelled";
const noTasks: WorkflowTask[] = [];
const lanes = [
  { id: "waiting", label: "Waiting workflows", icon: "Clock", tone: "statusWarning" },
  { id: "running", label: "Running workflows", icon: "CirclePlay", tone: "accent" },
  { id: "review", label: "Workflows to review", icon: "CircleAlert", tone: "statusDanger" },
  { id: "finished", label: "Finished workflows", icon: "CircleCheck", tone: "statusSuccess" },
  { id: "cancelled", label: "Cancelled workflows", icon: "Archive", tone: "foregroundMuted" },
] as const;
const styles = StyleSheet.create({
  fill: { flex: 1, minWidth: 0, minHeight: 0 },
  surface: { flex: 1, overflow: "hidden", minHeight: 0, minWidth: 0 },
  toolbar: { flexDirection: "row", alignItems: "stretch", gap: 2 },
  laneChoice: {
    flex: 1,
    minWidth: 0,
    minHeight: 48,
    paddingVertical: 4,
    gap: 3,
    alignItems: "center",
    justifyContent: "center",
    borderBottomWidth: 2,
  },
  laneCount: { flexDirection: "row", gap: 5, alignItems: "center" },
  empty: {
    flexDirection: "row",
    alignItems: "center",
    flexWrap: "wrap",
    paddingHorizontal: 16,
    paddingVertical: 12,
    gap: 12,
  },
  emptyMessage: { flexGrow: 1, flexBasis: 200, gap: 3, minWidth: 0 },
  notice: { paddingHorizontal: 16, paddingVertical: 12, gap: 6 },
  board: { padding: 12, gap: 10 },
  boardWide: {
    flexDirection: "row",
    alignItems: "stretch",
    paddingHorizontal: LANES.edge,
    paddingVertical: LANES.edge,
    gap: LANES.gap,
    minHeight: 0,
  },
  laneClip: { flexShrink: 0, overflow: "hidden", borderRadius: 8 },
  laneStrip: { width: LANES.collapsed, alignItems: "center", gap: 8, paddingTop: 8, flex: 1 },
  stripLabel: {
    position: "absolute",
    top: 112,
    width: 144,
    textAlign: "center",
    transform: [{ rotate: "90deg" }],
  },
  laneTitleText: { flexShrink: 1 },
  laneSpacer: { flex: 1 },
  lane: { borderRadius: 8, padding: 10, gap: 9, minWidth: 0, minHeight: 0 },
  laneTitle: { flexDirection: "row", alignItems: "center", gap: 7, minHeight: 24 },
  laneCards: { gap: 8 },
  card: { borderWidth: 1, borderRadius: 8, padding: 11, gap: 7, minWidth: 0 },
  cardHeading: { flexDirection: "row", alignItems: "center", gap: 7 },
  cardContext: { flexDirection: "row", alignItems: "center", gap: 5 },
  cardInfo: { flexDirection: "row", justifyContent: "space-between", flexWrap: "wrap", gap: 6 },
  track: { overflow: "hidden", height: 3, borderRadius: 3 },
  stagePreview: { gap: 4, borderTopWidth: StyleSheet.hairlineWidth, paddingTop: 6 },
  stageLine: { flexDirection: "row", alignItems: "center", gap: 5 },
});

function laneFor(status: WorkflowTask["status"]): Lane {
  if (status === "running") return "running";
  if (status === "failed") return "review";
  if (status === "completed") return "finished";
  if (status === "cancelled") return "cancelled";
  return "waiting";
}

function TaskCard({
  task,
  workspace,
  theme,
  open,
  showStages,
  selected,
}: {
  showStages: boolean;
  selected: boolean;
  task: WorkflowTask;
  workspace?: Workspace;
  theme: Theme;
  open: (task: WorkflowTask) => void;
}) {
  const tr = useLabels();
  const handlePress = useCallback(() => open(task), [open, task]);
  const { colors } = theme;
  const stateColor = workflowStatusColor(task.status, colors);
  const style = useMemo(
    () => ({
      ...styles.card,
      backgroundColor: selected ? colors.surface2 : colors.surface0,
      borderColor: selected ? colors.accent : colors.border,
    }),
    [colors, selected],
  );
  const feedback = useCallback(
    (state: PressableStateCallbackType) => {
      if (state.pressed) return [style, { backgroundColor: colors.surface2 }];
      if ("hovered" in state && state.hovered) return [style, { borderColor: colors.accent }];
      return style;
    },
    [colors, style],
  );
  const title = useMemo(
    () => ({
      color: colors.foreground,
      fontWeight: "600" as const,
      flex: 1,
      fontSize: 14,
    }),
    [colors.foreground],
  );
  const muted = useMemo(
    () => ({ color: colors.foregroundMuted, fontSize: 12, flexShrink: 1 }),
    [colors.foregroundMuted],
  );
  const status = useMemo(() => ({ color: stateColor, fontSize: 12 }), [stateColor]);
  const track = useMemo(
    () => ({ ...styles.track, backgroundColor: colors.surface2 }),
    [colors.surface2],
  );
  const stageBox = useMemo(
    () => ({ ...styles.stagePreview, borderTopColor: colors.border }),
    [colors.border],
  );
  const progress = task.progress;
  const percent = Math.max(0, Math.min(100, progress?.percent ?? 0));
  const accessibilityValue = useMemo(() => ({ min: 0, max: 100, now: percent }), [percent]);
  const bar = useMemo(
    () => ({
      height: 3,
      width: `${percent}%` as const,
      backgroundColor: stateColor,
    }),
    [percent, stateColor],
  );
  return (
    <Pressable
      accessibilityRole="button"
      aria-current={selected ? "true" : undefined}
      onPress={handlePress}
      style={feedback}
    >
      <View style={styles.cardHeading}>
        <Text numberOfLines={2} style={title}>
          {task.title}
        </Text>
        <Icon name="ChevronRight" size={15} color={colors.foregroundMuted} />
      </View>
      {workspace && (
        <View style={styles.cardContext}>
          <Icon name="Folder" size={12} color={colors.foregroundMuted} />
          <Text numberOfLines={1} style={muted}>
            {workspace.title} · {workspace.projectTitle}
          </Text>
        </View>
      )}
      <View style={styles.cardInfo}>
        <Text style={status}>{tr(task.attention ?? task.status)}</Text>
        <Text style={muted}>
          {progress?.percent != null
            ? `${progress.completed}/${progress.total} · ${progress.percent}%`
            : new Date(task.updatedAt).toLocaleString()}
        </Text>
      </View>
      {progress?.percent != null && (
        <View
          accessibilityRole="progressbar"
          accessibilityLabel={task.title}
          accessibilityValue={accessibilityValue}
          style={track}
        >
          <View style={bar} />
        </View>
      )}
      {showStages && !!task.stages?.length && (
        <View style={stageBox} testID="workflow-card-stage-preview">
          {task.stages.map((stage) => (
            <View key={stage.id} style={styles.stageLine}>
              <Icon
                name="CircleDot"
                size={10}
                color={workflowStatusColor(
                  displayedTaskStatus(
                    stage.status,
                    task.status,
                    stage.attention,
                    Boolean(task.attention),
                  ),
                  colors,
                )}
              />
              <Text numberOfLines={1} style={muted}>
                {stage.label}
              </Text>
            </View>
          ))}
          {(task.stageCount ?? 0) > task.stages.length && (
            <Text style={muted}>+{task.stageCount! - task.stages.length}</Text>
          )}
        </View>
      )}
    </Pressable>
  );
}

function TaskLane({
  lane,
  tasks,
  workspaces,
  open,
  theme,
  desktopWidth,
  showStages,
  selectedRunId,
  collapse,
}: {
  lane: (typeof lanes)[number];
  tasks: WorkflowTask[];
  workspaces: ReadonlyMap<string, Workspace>;
  open: (task: WorkflowTask) => void;
  theme: Theme;
  desktopWidth?: number;
  showStages: boolean;
  selectedRunId?: string;
  collapse?: () => void;
}) {
  const tr = useLabels();
  const { colors } = theme;
  const style = useMemo(
    () => ({
      ...styles.lane,
      width: desktopWidth,
      flex: desktopWidth ? 1 : undefined,
      backgroundColor: colors.surface1,
    }),
    [colors.surface1, desktopWidth],
  );
  const heading = useMemo(
    () => ({ ...styles.laneTitleText, color: colors.foreground, fontWeight: "600" as const }),
    [colors.foreground],
  );
  const muted = useMemo(
    () => ({ color: colors.foregroundMuted, fontSize: 12 }),
    [colors.foregroundMuted],
  );
  const cards =
    tasks.length > 0 ? (
      tasks.map((task) => (
        <TaskCard
          key={task.id}
          task={task}
          workspace={workspaces.get(task.workspaceId)}
          open={open}
          theme={theme}
          showStages={showStages}
          selected={task.id === selectedRunId}
        />
      ))
    ) : (
      <Text style={muted}>{tr("No tasks in this column")}</Text>
    );
  return (
    <View style={style} testID={`workflow-task-lane-${lane.id}`}>
      <View style={styles.laneTitle}>
        <Icon name={lane.icon} size={15} color={colors[lane.tone]} />
        <Text accessibilityRole="header" numberOfLines={1} style={heading}>
          {tr(lane.label)}
        </Text>
        <Text style={muted}>{tasks.length}</Text>
        {collapse && (
          <>
            <View style={styles.laneSpacer} />
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={`${tr("Collapse lane")} · ${tr(lane.label)}`}
              onPress={collapse}
            >
              <Icon name="FoldHorizontal" size={14} color={colors.foregroundMuted} />
            </Pressable>
          </>
        )}
      </View>
      {desktopWidth ? (
        <ScrollView style={styles.fill} contentContainerStyle={styles.laneCards}>
          {cards}
        </ScrollView>
      ) : (
        <View style={styles.laneCards}>{cards}</View>
      )}
    </View>
  );
}

const laneDuration = 300;
const laneDelay = 60;
const laneEase = Easing.bezier(0.2, 0.75, 0.28, 1);

function laneEntrance(elapsed: Animated.Value, index: number) {
  const start = index * laneDelay;
  const interpolate = (from: number, to: number) =>
    elapsed.interpolate({
      inputRange: [start, start + laneDuration],
      outputRange: [from, to],
      easing: laneEase,
      extrapolate: "clamp",
    });
  return {
    opacity: interpolate(0, 1),
    transform: [{ translateX: interpolate(-16, 0) }, { translateY: interpolate(5, 0) }],
  };
}

function useLaneEntrance(ready: boolean, count: number) {
  const reduced = useReducedMotion();
  // One clock per board keeps the entrance independent of task polling and lane resizing.
  const [intro, setIntro] = useState(() => {
    if (reduced) return null;
    const elapsed = new Animated.Value(0);
    const laneStyles = Array.from({ length: count }, (_, index) => laneEntrance(elapsed, index));
    return { elapsed, styles: laneStyles, duration: laneDuration + (count - 1) * laneDelay };
  });
  useEffect(() => {
    if (!intro) return;
    if (reduced) {
      setIntro(null);
      return;
    }
    if (!ready) return;
    const animation = Animated.timing(intro.elapsed, {
      toValue: intro.duration,
      duration: intro.duration,
      easing: Easing.linear,
      isInteraction: false,
      useNativeDriver: false,
    });
    animation.start(({ finished }) => {
      if (finished) setIntro(null);
    });
    return () => animation.stop();
  }, [intro, ready, reduced]);
  return reduced ? undefined : intro?.styles;
}

function DesktopTaskLane({
  entrance,
  lane,
  tasks,
  workspaces,
  open,
  theme,
  width,
  collapsed,
  sizing,
  showStages,
  selectedRunId,
  toggle,
}: {
  entrance?: ReturnType<typeof laneEntrance>;
  lane: (typeof lanes)[number];
  tasks: WorkflowTask[];
  workspaces: ReadonlyMap<string, Workspace>;
  open: (task: WorkflowTask) => void;
  theme: Theme;
  width: number;
  collapsed: boolean;
  sizing: string;
  showStages: boolean;
  selectedRunId?: string;
  toggle(id: Lane): void;
}) {
  const tr = useLabels();
  const colors = theme.colors;
  const resize = useLaneWidth(collapsed ? LANES.collapsed : width, sizing);
  const clip = useMemo(
    () => ({
      ...styles.laneClip,
      width: resize.width,
      backgroundColor: colors.surface1,
      ...entrance,
    }),
    [resize.width, colors.surface1, entrance],
  );
  const text = useMemo(
    () => ({ ...styles.stripLabel, color: colors.foregroundMuted, fontSize: 13 }),
    [colors.foregroundMuted],
  );
  const countText = useMemo(
    () => ({ color: colors.foregroundMuted, fontSize: 12 }),
    [colors.foregroundMuted],
  );
  const toggleLane = useCallback(() => toggle(lane.id), [toggle, lane.id]);
  return (
    <Animated.View style={clip} testID={`workflow-task-lane-slot-${lane.id}`}>
      {collapsed ? (
        <Pressable
          testID={`workflow-task-lane-strip-${lane.id}`}
          accessibilityRole="button"
          accessibilityLabel={`${tr("Expand lane")} · ${tr(lane.label)}`}
          onPress={toggleLane}
          style={styles.laneStrip}
        >
          <Icon name="UnfoldHorizontal" size={14} color={colors.foregroundMuted} />
          <Icon name={lane.icon} size={15} color={colors[lane.tone]} />
          <Text style={countText}>{tasks.length}</Text>
          <Text style={text} numberOfLines={1}>
            {tr(lane.label)}
          </Text>
        </Pressable>
      ) : (
        <TaskLane
          lane={lane}
          tasks={tasks}
          workspaces={workspaces}
          open={open}
          theme={theme}
          desktopWidth={width}
          showStages={showStages}
          selectedRunId={selectedRunId}
          collapse={toggleLane}
        />
      )}
    </Animated.View>
  );
}

function TaskBoard({
  ready,
  tasks,
  workspaces,
  theme,
  compact,
  open,
  options,
  viewport,
  laneWidth,
  selectedRunId,
}: {
  ready: boolean;
  tasks: WorkflowTask[];
  workspaces: ReadonlyMap<string, Workspace>;
  theme: Theme;
  compact: boolean;
  options: BoardOptions;
  viewport: number;
  laneWidth: LaneWidth;
  selectedRunId?: string;
  open: (task: WorkflowTask) => void;
}) {
  const tr = useLabels();
  const [requested, choose] = useState<Lane>();
  const [overrides, setOverrides] = useState<
    Partial<Record<Lane, { folded: boolean; hideEmpty: boolean }>>
  >({});
  const groups: Record<Lane, WorkflowTask[]> = {
    waiting: [],
    running: [],
    review: [],
    finished: [],
    cancelled: [],
  };
  for (const task of tasks) groups[laneFor(task.status)].push(task);
  const available = lanes.filter(({ id }) => options.showCancelled || id !== "cancelled");
  const entrance = useLaneEntrance(ready && viewport > 0, compact ? 1 : available.length);
  const remaining = options.hideEmpty ? available.filter(({ id }) => groups[id].length) : available;
  const visible = remaining.length ? remaining : available;
  const defaultLane = visible.find((item) => groups[item.id].length)?.id ?? visible[0]!.id;
  const selected = visible.some(({ id }) => id === requested) ? requested! : defaultLane;
  const collapsed = available
    .filter(({ id }) => {
      const override = overrides[id];
      if (override?.hideEmpty === options.hideEmpty) return override.folded;
      return options.hideEmpty && !groups[id].length;
    })
    .map(({ id }) => id);
  const order = available.map(({ id }) => id);
  const geometry = boardLaneLayout(viewport, order, collapsed, laneWidth, Platform.OS !== "web");
  const sizing = `${laneWidth}|${collapsed.join(",")}`;
  const toggleLane = useCallback(
    (id: Lane) => {
      setOverrides((before) => ({
        ...before,
        [id]: { folded: !collapsed.includes(id), hideEmpty: options.hideEmpty },
      }));
    },
    [collapsed, options.hideEmpty],
  );
  const rowStyle = useMemo(
    () => ({ ...styles.boardWide, minWidth: geometry.contentWidth }),
    [geometry.contentWidth],
  );
  if (!compact) {
    return (
      <ScrollView
        horizontal
        testID="workflow-run-list"
        style={styles.fill}
        contentContainerStyle={rowStyle}
      >
        {available.map((lane, index) => (
          <DesktopTaskLane
            key={lane.id}
            entrance={entrance?.[index]}
            lane={lane}
            tasks={groups[lane.id]}
            workspaces={workspaces}
            open={open}
            theme={theme}
            width={geometry.laneWidth}
            collapsed={collapsed.includes(lane.id)}
            sizing={sizing}
            showStages={options.showStages}
            selectedRunId={selectedRunId}
            toggle={toggleLane}
          />
        ))}
      </ScrollView>
    );
  }
  const activeLane = visible.find((lane) => lane.id === selected)!;
  return (
    <ScrollView testID="workflow-run-list" style={styles.fill} contentContainerStyle={styles.board}>
      <View style={styles.toolbar} testID="workflow-mobile-lanes">
        {visible.map((lane) => (
          <LaneButton
            key={lane.id}
            lane={lane}
            count={groups[lane.id].length}
            selected={selected === lane.id}
            choose={choose}
            theme={theme}
            label={`${tr(lane.label)} (${groups[lane.id].length})`}
          />
        ))}
      </View>
      <Animated.View style={entrance?.[0]}>
        <TaskLane
          lane={activeLane}
          tasks={groups[selected]}
          workspaces={workspaces}
          open={open}
          theme={theme}
          showStages={options.showStages}
          selectedRunId={selectedRunId}
        />
      </Animated.View>
    </ScrollView>
  );
}

const shortLabel: Record<Lane, string> = {
  waiting: "Waiting",
  running: "running",
  review: "Review",
  finished: "Finished",
  cancelled: "cancelled",
};
function LaneButton({
  lane,
  count,
  label,
  selected,
  choose,
  theme,
}: {
  lane: (typeof lanes)[number];
  count: number;
  label: string;
  selected: boolean;
  choose: (id: Lane) => void;
  theme: Theme;
}) {
  const tr = useLabels();
  const press = useCallback(() => choose(lane.id), [choose, lane.id]);
  const { colors } = theme;
  const state = useMemo(() => ({ selected }), [selected]);
  const paint = useCallback(
    (event: PressableStateCallbackType) => ({
      ...styles.laneChoice,
      backgroundColor: event.pressed ? colors.surface2 : "transparent",
      borderBottomColor: selected ? colors.accent : "transparent",
    }),
    [selected, colors],
  );
  const caption = useMemo(
    () => ({
      fontSize: 11,
      fontWeight: selected ? ("600" as const) : ("400" as const),
      color: selected ? colors.foreground : colors.foregroundMuted,
    }),
    [selected, colors],
  );
  const value = useMemo(
    () => ({ fontSize: 13, fontWeight: "600" as const, color: colors.foreground }),
    [colors],
  );
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={state}
      style={paint}
      onPress={press}
    >
      <View style={styles.laneCount}>
        <Icon
          name={lane.icon}
          size={14}
          color={count ? colors[lane.tone] : colors.foregroundMuted}
        />
        <Text style={value}>{count}</Text>
      </View>
      <Text style={caption} numberOfLines={1}>
        {tr(shortLabel[lane.id])}
      </Text>
    </Pressable>
  );
}

function useTaskFilters(directory: Directory | undefined, params: PluginScreenProps["params"]) {
  const [stored, setFilter] = useState<TaskFilter>();
  const workspaces = useMemo(
    () => new Map(directory?.workspaces.map((row) => [row.id, row])),
    [directory?.workspaces],
  );
  const workspaceIds = useMemo(() => [...workspaces.keys()].sort(), [workspaces]);
  const initial = useMemo<TaskFilter>(
    () => ({
      query: "",
      workspaceIds: params.workspaceId
        ? [params.workspaceId]
        : workspaceIds.filter((id) => workspaces.get(id)?.projectId === params.projectId),
      providers: [],
      labels: [],
    }),
    [params.projectId, params.workspaceId, workspaces, workspaceIds],
  );
  const change = useCallback(
    (update: (before: TaskFilter) => TaskFilter) => {
      setFilter((before) => update(before ?? initial));
    },
    [initial],
  );
  const search = useCallback(
    (query: string) => change((before) => ({ ...before, query })),
    [change],
  );
  const project = useCallback(
    (id: string) => {
      const ids = workspaceIds.filter(
        (workspaceId) => workspaces.get(workspaceId)?.projectId === id,
      );
      change((before) => ({
        ...before,
        workspaceIds: toggleAllWorkspaces(before.workspaceIds, ids),
      }));
    },
    [change, workspaceIds, workspaces],
  );
  const workspace = useCallback(
    (id: string) =>
      change((before) => ({ ...before, workspaceIds: toggleFilter(before.workspaceIds, id) })),
    [change],
  );
  const provider = useCallback(
    (id: string) =>
      change((before) => ({ ...before, providers: toggleFilter(before.providers, id) })),
    [change],
  );
  const label = useCallback(
    (id: string) => change((before) => ({ ...before, labels: toggleFilter(before.labels, id) })),
    [change],
  );
  const clear = useCallback(
    () => setFilter({ query: "", workspaceIds: [], providers: [], labels: [] }),
    [],
  );
  return {
    filter: stored ?? initial,
    workspaces,
    workspaceIds,
    search,
    project,
    workspace,
    provider,
    label,
    clear,
  };
}

function emptyHint(hasWorkspaces: boolean, filtered: boolean) {
  if (!hasWorkspaces) return "Open a project workspace to create and track workflows.";
  return filtered
    ? "Show all dates and cancelled runs, or change the filters."
    : "Select a template in the editor and start a run to follow its stages here.";
}

function EmptyBoard({
  theme,
  loading,
  filtered,
  hasWorkspaces,
  narrow,
  edit,
  showAll,
}: {
  theme: Theme;
  loading: boolean;
  filtered: boolean;
  hasWorkspaces: boolean;
  narrow: boolean;
  edit: () => void;
  showAll: () => void;
}) {
  const tr = useLabels();
  const { colors } = theme;
  const notice = useMemo(
    () => ({ color: colors.foregroundMuted, fontSize: 13 }),
    [colors.foregroundMuted],
  );
  const emptyTitle = useMemo(
    () => ({ fontWeight: "600" as const, color: colors.foreground, fontSize: 14 }),
    [colors.foreground],
  );

  if (loading)
    return (
      <View style={styles.notice}>
        <Text style={notice}>{tr("Loading workflows…")}</Text>
      </View>
    );
  return (
    <View style={styles.empty} testID="workflow-empty-state">
      <Icon name={filtered ? "Search" : "Workflow"} size={21} color={colors.foregroundMuted} />
      <View style={styles.emptyMessage}>
        <Text style={emptyTitle}>
          {tr(filtered ? "No workflow tasks match the filters" : "No workflow runs yet")}
        </Text>
        <Text style={notice}>{tr(emptyHint(hasWorkspaces, filtered))}</Text>
      </View>
      {hasWorkspaces && (
        <WorkflowAction
          theme={theme}
          compact={narrow}
          icon={filtered ? "RotateCcw" : "ArrowUpRight"}
          label={tr(filtered ? "Show all runs" : "Open workflow editor")}
          onPress={filtered ? showAll : edit}
        />
      )}
    </View>
  );
}
export function WorkflowRunsScreen(props: PluginScreenProps) {
  const { host, layout, theme, params } = props;
  const boardBounds = useRef<View>(null);
  const directory = useWorkflowDirectory(host.id);
  const filters = useTaskFilters(directory.data, params);
  const [width, setWidth] = useState(0);
  const [options, setOptions] = useState(initialOptions);
  const laneWidth = useWorkflowLaneWidth();
  const [selection, setSelection] = useState<string>();
  const [selectedRunId, setSelectedRunId] = useState<string>();
  const openTask = useCallback((task: WorkflowTask) => {
    setSelection(task.id);
    setInitialDismissed(true);
    setSelectedRunId(task.id);
  }, []);
  const [initialDismissed, setInitialDismissed] = useState(false);
  const measure = useCallback(
    (event: LayoutChangeEvent) => setWidth(event.nativeEvent.layout.width),
    [],
  );
  const close = useCallback(() => {
    setInitialDismissed(true);
    setSelection(undefined);
  }, []);
  const tr = useLabels();
  const list = useRpc(workflowTasks);
  const settings = useSettings(workbenchSettings);
  const query = useQuery({
    queryKey: ["workflow-tasks-board", host.id, filters.workspaceIds],
    enabled: filters.workspaceIds.length > 0,
    queryFn: async () => (await list({ workspaceIds: filters.workspaceIds })).tasks,
    refetchInterval: settings.status === "ready" ? settings.values.runPollMs : 1500,
    refetchOnReconnect: "always",
    retry: false,
  });
  const { refetch } = query;
  const { refetch: refetchDirectory } = directory;
  const hasWorkspaces = filters.workspaceIds.length > 0;
  const refresh = useCallback(() => {
    void refetchDirectory();
    if (hasWorkspaces) void refetch();
  }, [hasWorkspaces, refetch, refetchDirectory]);
  const loaded = query.data ?? noTasks;
  const tasks = useMemo(
    () =>
      visibleWorkflowTasks(
        loaded,
        filters.workspaces,
        filters.filter,
        options,
        query.dataUpdatedAt || Date.now(),
      ),
    [loaded, filters.workspaces, filters.filter, options, query.dataUpdatedAt],
  );
  const choices = useMemo(
    () => workflowFilterChoices(loaded, filters.workspaces, filters.filter),
    [loaded, filters.workspaces, filters.filter],
  );
  const occupied = new Set(tasks.map(({ status }) => laneFor(status)));
  const hasEmpty = occupied.size < (options.showCancelled ? lanes.length : lanes.length - 1);
  const hiddenStages = tasks.reduce((sum, task) => sum + (task.stageCount ?? 0), 0);
  const initial = initialDismissed ? undefined : loaded.find((task) => task.id === params.runId);
  const current = selection ? loaded.find((task) => task.id === selection) : initial;
  const loading = directory.isPending || (hasWorkspaces && query.isPending);
  const filtered = loaded.length > 0;
  const { clear } = filters;
  const showAll = useCallback(() => {
    clear();
    setOptions((previous) => ({ ...previous, range: "all", showCancelled: true }));
  }, [clear]);
  const { openScreen } = props;
  const edit = useCallback(() => {
    const workspaceId = filters.filter.workspaceIds[0] ?? params.workspaceId;
    openScreen({ screenId: "workflow", params: workspaceId ? { workspaceId } : {} });
  }, [openScreen, filters.filter.workspaceIds, params.workspaceId]);
  const { colors } = theme;
  const page = useMemo(
    () => ({ ...styles.surface, backgroundColor: colors.surface0 }),
    [colors.surface0],
  );
  const notice = useMemo(() => ({ color: colors.foregroundMuted }), [colors.foregroundMuted]);
  const offline = directory.isError || query.isError || query.fetchStatus === "paused";
  const narrow = layout.compact;
  return (
    <MenuBoundsContext.Provider value={boardBounds}>
      <View
        ref={boardBounds}
        collapsable={false}
        style={page}
        onLayout={measure}
        testID="workflow-runs-board"
      >
        <View
          style={styles.fill}
          aria-hidden={Boolean(current)}
          pointerEvents={current ? "none" : "auto"}
        >
          <WorkflowTaskToolbar
            {...filters}
            choices={choices}
            hostId={host.id}
            home={directory.data?.homeDirectory}
            options={options}
            setOptions={setOptions}
            laneWidth={laneWidth}
            viewport={width}
            hiddenStages={hiddenStages}
            hasEmpty={hasEmpty && occupied.size > 0}
            layout={layout}
            theme={theme}
          />
          {offline && (
            <View style={styles.notice}>
              <Text accessibilityLiveRegion="polite" style={notice}>
                {tr("Reconnecting to the workflow host…")}
              </Text>
              <WorkflowAction
                label={tr("Try again")}
                theme={theme}
                compact={layout.compact}
                onPress={refresh}
              />
            </View>
          )}
          {!tasks.length && !offline && (
            <EmptyBoard
              theme={theme}
              loading={loading}
              filtered={filtered}
              hasWorkspaces={hasWorkspaces}
              narrow={narrow}
              edit={edit}
              showAll={showAll}
            />
          )}
          <TaskBoard
            ready={!loading || offline}
            tasks={tasks}
            workspaces={filters.workspaces}
            theme={theme}
            compact={narrow}
            options={options}
            viewport={width}
            laneWidth={laneWidth.width}
            open={openTask}
            selectedRunId={selectedRunId ?? params.runId}
          />
        </View>
        {current && (
          <WorkflowTaskDetail
            key={current.id}
            {...props}
            task={current}
            width={width}
            location={filters.workspaces.get(current.workspaceId)}
            close={close}
          />
        )}
      </View>
    </MenuBoundsContext.Provider>
  );
}
