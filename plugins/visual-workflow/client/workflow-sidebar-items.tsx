import type {
  PluginSidebarItemProps,
  PluginWorkspaceRowBadgeItemProps,
} from "@getpaseo/plugin/client";
import { Icon, SidebarRow, WorkspaceRowBadge } from "@getpaseo/plugin/client/ui";
import { useQuery } from "@tanstack/react-query";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AccessibilityInfo, Animated, Platform, StyleSheet, Text, View } from "react-native";
import { useRpc, useSettings, useWorkspaces } from "@getpaseo/plugin/client";
import { type WorkflowTask, workflowTasks } from "../shared/workflows.js";
import { workbenchSettings } from "../shared/dsh-workbench.js";
import { useLabels } from "./labels.js";
import { countWorkflowTasks } from "./workflow-sidebar-status.js";

const noTasks: WorkflowTask[] = [];
const ringSize = 12;
const blueLight = "#268ae0";
const blueDark = "#5caaf6";
const styles = StyleSheet.create({
  ringBox: { width: ringSize, height: ringSize, alignItems: "center", justifyContent: "center" },
  ring: {
    position: "absolute",
    width: ringSize,
    height: ringSize,
    borderWidth: 1.5,
    borderRadius: ringSize / 2,
  },
  dot: { width: 4, height: 4, borderRadius: 2 },
  counts: { flexDirection: "row", alignItems: "center", gap: 8, paddingHorizontal: 6 },
  count: { flexDirection: "row", alignItems: "center", gap: 4 },
  countText: { fontSize: 12, fontVariant: ["tabular-nums"] },
});

function runningBlue(surface: string) {
  const match = /^#([0-9a-f]{6})$/i.exec(surface);
  if (!match) return blueLight;
  const channels = [0, 2, 4].map(
    (offset) => Number.parseInt(match[1]!.slice(offset, offset + 2), 16) / 255,
  );
  const luminance = channels
    .map((channel) => (channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4))
    .reduce((sum, channel, index) => sum + channel * [0.2126, 0.7152, 0.0722][index]!, 0);
  return luminance < 0.5 ? blueDark : blueLight;
}

function useReducedMotion() {
  const [reduced, setReduced] = useState(
    typeof window !== "undefined" &&
      typeof window.matchMedia === "function" &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches,
  );
  useEffect(() => {
    let live = true;
    const update = (value: boolean) => {
      if (live) setReduced(value);
    };
    void AccessibilityInfo.isReduceMotionEnabled()
      .then(update)
      .catch(() => {});
    const subscription = AccessibilityInfo.addEventListener("reduceMotionChanged", update);
    const media =
      typeof window !== "undefined" && window.matchMedia
        ? window.matchMedia("(prefers-reduced-motion: reduce)")
        : null;
    const onMediaChange = (event: MediaQueryListEvent) => update(event.matches);
    media?.addEventListener?.("change", onMediaChange);
    return () => {
      live = false;
      subscription?.remove();
      media?.removeEventListener?.("change", onMediaChange);
    };
  }, []);
  return reduced;
}

function WorkflowActivityMark({ color }: { color: string }) {
  const reducedMotion = useReducedMotion();
  const rotation = useRef(new Animated.Value(0)).current;
  const webElement = useRef<HTMLElement | null>(null);
  const setWebElement = useCallback((instance: unknown) => {
    webElement.current =
      typeof HTMLElement !== "undefined" && instance instanceof HTMLElement ? instance : null;
  }, []);
  useEffect(() => {
    if (reducedMotion) {
      rotation.stopAnimation();
      rotation.setValue(0);
      return;
    }
    if (Platform.OS === "web") {
      const element = webElement.current;
      if (!element || typeof element.animate !== "function") return;
      const animation = element.animate(
        [{ transform: "rotate(0deg)" }, { transform: "rotate(360deg)" }],
        { duration: 900, iterations: Number.POSITIVE_INFINITY },
      );
      return () => animation.cancel();
    }
    const animation = Animated.loop(
      Animated.timing(rotation, {
        toValue: 1,
        duration: 900,
        useNativeDriver: true,
        isInteraction: false,
      }),
    );
    animation.start();
    return () => animation.stop();
  }, [reducedMotion, rotation]);
  const rotate = rotation.interpolate({ inputRange: [0, 1], outputRange: ["0deg", "360deg"] });
  const ringStyle = useMemo(
    () => ({
      borderColor: `${color}4D`,
      borderTopColor: color,
      transform: [{ rotate }],
    }),
    [color, rotate],
  );
  const dotStyle = useMemo(() => ({ backgroundColor: color }), [color]);
  const ringViewStyle = useMemo(() => [styles.ring, ringStyle], [ringStyle]);
  const centerDotStyle = useMemo(() => [styles.dot, dotStyle], [dotStyle]);
  return (
    <View
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      style={styles.ringBox}
      testID="workflow-running-activity"
    >
      <Animated.View ref={setWebElement} style={ringViewStyle} />
      <View style={centerDotStyle} />
    </View>
  );
}

function useTaskList(workspaceIds: readonly string[], hostId: string) {
  const list = useRpc(workflowTasks);
  const settings = useSettings(workbenchSettings);
  const ids = useMemo(() => [...new Set(workspaceIds)].sort(), [workspaceIds]);
  const query = useQuery({
    queryKey: ["workflow-sidebar-tasks", hostId, ids],
    enabled: ids.length > 0,
    queryFn: async () => (await list({ workspaceIds: ids })).tasks,
    refetchInterval: settings.status === "ready" ? settings.values.runPollMs : 1500,
    refetchOnReconnect: "always",
    retry: false,
  });
  return query.data ?? noTasks;
}

function useHostTaskList(hostId: string) {
  const workspaces = useWorkspaces({ hosts: [hostId] });
  const workspaceIds = useMemo(() => workspaces.map(({ id }) => id), [workspaces]);
  return { workspaceIds, tasks: useTaskList(workspaceIds, hostId) };
}

function Counts({
  counts,
  theme,
}: {
  counts: ReturnType<typeof countWorkflowTasks>;
  theme: PluginSidebarItemProps["theme"];
}) {
  const tr = useLabels();
  const { colors } = theme;
  const blue = runningBlue(colors.surface0);
  const items = useMemo(
    () => [
      ...(counts.waiting
        ? [
            {
              label: tr("Waiting workflows"),
              count: counts.waiting,
              color: colors.statusWarning,
              icon: "Clock" as const,
            },
          ]
        : []),
      ...(counts.running
        ? [{ label: tr("Running workflows"), count: counts.running, color: blue, icon: null }]
        : []),
      ...(counts.failed
        ? [
            {
              label: tr("Workflows to review"),
              count: counts.failed,
              color: colors.statusDanger,
              icon: "CircleAlert" as const,
            },
          ]
        : []),
    ],
    [
      blue,
      colors.statusDanger,
      colors.statusWarning,
      counts.failed,
      counts.running,
      counts.waiting,
      tr,
    ],
  );
  const countTextStyle = useMemo(
    () => [styles.countText, { color: colors.foregroundMuted }],
    [colors.foregroundMuted],
  );
  if (!items.length) return null;
  const description = [
    counts.waiting ? `${counts.waiting} ${tr("pending")}` : "",
    counts.running ? `${counts.running} ${tr("running")}` : "",
    counts.failed ? `${counts.failed} ${tr("failed")}` : "",
  ]
    .filter(Boolean)
    .join(", ");
  return (
    <View accessibilityLabel={description} style={styles.counts} testID="workflow-sidebar-counts">
      {items.map(({ label, count, color, icon }) => (
        <View key={label} style={styles.count}>
          {icon ? (
            <Icon name={icon} size={12} color={color} />
          ) : (
            <WorkflowActivityMark color={color} />
          )}
          <Text style={countTextStyle}>{count}</Text>
        </View>
      ))}
    </View>
  );
}

export function WorkflowTasksSidebarItem(props: PluginSidebarItemProps) {
  const { tasks } = useHostTaskList(props.host.id);
  const counts = useMemo(() => countWorkflowTasks(tasks), [tasks]);
  const tr = useLabels();
  const currentScreen = props.currentScreen;
  const openScreen = props.openScreen;
  const openTasks = useCallback(() => {
    if (currentScreen?.screenId !== "runs") openScreen({ screenId: "runs" });
  }, [currentScreen?.screenId, openScreen]);
  const trailing = useMemo(
    () => <Counts counts={counts} theme={props.theme} />,
    [counts, props.theme],
  );
  return (
    <SidebarRow
      icon="SquareKanban"
      label={tr("Workflow tasks")}
      active={props.currentScreen?.screenId === "runs"}
      trailing={trailing}
      onPress={openTasks}
    />
  );
}

export function WorkflowWorkspaceTaskBadge(props: PluginWorkspaceRowBadgeItemProps) {
  const { workspaceIds, tasks } = useHostTaskList(props.host.id);
  const workspaceExists = workspaceIds.includes(props.workspaceId);
  const workspaceTasks = useMemo(
    () => tasks.filter((task) => task.workspaceId === props.workspaceId),
    [props.workspaceId, tasks],
  );
  const counts = useMemo(
    () => countWorkflowTasks(workspaceExists ? workspaceTasks : []),
    [workspaceExists, workspaceTasks],
  );
  const count = counts.waiting + counts.running + counts.failed;
  if (count === 0) return null;
  let status: { icon: string; tone: "info" | "danger" | "warning" };
  if (counts.running) status = { icon: "CircleDot", tone: "info" };
  else if (counts.failed) status = { icon: "CircleAlert", tone: "danger" };
  else status = { icon: "Clock", tone: "warning" };
  return (
    <WorkspaceRowBadge
      icon={status.icon}
      label={String(count)}
      tone={status.tone}
      accessibilityLabel={`${count} workflow tasks: ${counts.running} running, ${counts.waiting} waiting, ${counts.failed} failed`}
    />
  );
}
