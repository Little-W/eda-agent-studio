import type { PluginScreenProps } from "@getpaseo/plugin/client";
import { Icon, TextInput } from "@getpaseo/plugin/client/ui";
import { useCallback, useEffect, useMemo, useState } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import {
  MenuTypography,
  taskControlHeight,
  useTasksFontScale,
} from "./better-paseo-menu/appearance.js";
import { LaneWidthMark } from "./better-paseo-menu/lane-width-mark.js";
import { laneWidthNames, type useWorkflowLaneWidth } from "./workflow-lane-width-settings.js";
import {
  LaneWidthMeasurements,
  WorkflowLaneWidthSegments,
  laneWidthMenuSections,
  useToolbarLaneWidthFit,
} from "./workflow-lane-width-control.js";
import { useLabels } from "./labels.js";
import { WorkflowAction } from "./workflow-action.js";
import type { FilterChoices } from "./workflow-task-filter-data.js";
import {
  TaskToolbarMenuButton,
  type ToolbarMenuKind,
  sortLabels,
  taskSortMenus,
  taskToolbarMenus,
} from "./workflow-task-toolbar-menu.js";
import {
  type BoardOptions,
  type BoardSort,
  type HistoryRange,
  type TaskFilter,
  historyRanges,
} from "./workflow-task-board.js";

type Theme = PluginScreenProps["theme"];
type Layout = PluginScreenProps["layout"];
const styles = StyleSheet.create({
  toolbar: {
    paddingHorizontal: 12,
    paddingVertical: 7,
    gap: 7,
    borderBottomWidth: StyleSheet.hairlineWidth,
    zIndex: 2,
  },
  row: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 8 },
  filters: { maxWidth: "100%", flexGrow: 1, flexShrink: 1, minWidth: 0 },
  filterButtons: { flexDirection: "row", alignItems: "center", gap: 8, alignSelf: "flex-start" },
  laneControl: { flexShrink: 0 },
  end: { marginLeft: "auto", justifyContent: "flex-end", maxWidth: "100%", flexShrink: 1 },
  search: {
    width: "100%",
    maxWidth: 340,
    minHeight: 32,
    alignItems: "center",
    flexDirection: "row",
    gap: 8,
    borderRadius: 7,
    borderWidth: 1,
    paddingHorizontal: 8,
  },
  input: { flex: 1, minWidth: 0, padding: 0, fontSize: 13 },
  group: { flexDirection: "row", alignItems: "center", gap: 7 },
  segments: {
    flexDirection: "row",
    alignItems: "center",
    borderWidth: 1,
    borderRadius: 7,
    padding: 3,
    gap: 2,
  },
  segment: {
    minHeight: 23,
    minWidth: 28,
    borderRadius: 4,
    paddingHorizontal: 5,
    alignItems: "center",
    justifyContent: "center",
  },
  icon: { width: 28, height: 30, alignItems: "center", justifyContent: "center", borderRadius: 6 },
  number: {
    position: "absolute",
    bottom: 0,
    right: 0,
    minWidth: 13,
    borderRadius: 9,
    paddingHorizontal: 2,
    textAlign: "center",
    fontSize: 9,
    lineHeight: 13,
  },
  divider: { width: 1, height: 17, marginHorizontal: 2 },
});

const filterMenus = ["agent", "label", "project", "workspace"] as const;

const rangeLabels: Record<HistoryRange, { label: string; mark: string }> = {
  "24h": { label: "Last 24 hours", mark: "24h" },
  "7d": { label: "Last 7 days", mark: "7d" },
  all: { label: "All history", mark: "∞" },
};

function ToolbarToggle({
  label,
  icon,
  selected,
  onPress,
  disabled,
  theme,
  count,
}: {
  label: string;
  icon: string;
  selected: boolean;
  onPress(): void;
  disabled?: boolean;
  theme: Theme;
  count?: number;
}) {
  const { colors } = theme;
  const a11y = useMemo(() => ({ checked: selected, disabled }), [selected, disabled]);
  const style = useMemo(
    () => ({
      ...styles.icon,
      backgroundColor: selected ? colors.surface2 : "transparent",
      opacity: disabled ? 0.45 : 1,
    }),
    [colors.surface2, selected, disabled],
  );
  const badge = useMemo(
    () => ({ ...styles.number, color: colors.surface0, backgroundColor: colors.foregroundMuted }),
    [colors],
  );
  return (
    <Pressable
      accessibilityRole="switch"
      accessibilityLabel={label}
      accessibilityState={a11y}
      disabled={disabled}
      onPress={onPress}
      style={style}
    >
      <Icon name={icon} size={15} color={selected ? colors.foreground : colors.foregroundMuted} />
      {!!count && <Text style={badge}>{count > 99 ? "99+" : count}</Text>}
    </Pressable>
  );
}

function Segment({
  value,
  label,
  mark,
  selected,
  onChange,
  theme,
}: {
  value: string;
  label: string;
  mark?: string;
  selected: boolean;
  onChange(value: string): void;
  theme: Theme;
}) {
  const { colors } = theme;
  const press = useCallback(() => onChange(value), [value, onChange]);
  const a11y = useMemo(() => ({ selected }), [selected]);
  const style = useMemo(
    () => ({ ...styles.segment, backgroundColor: selected ? colors.surface2 : "transparent" }),
    [selected, colors.surface2],
  );
  const text = useMemo(
    () => ({ color: selected ? colors.foreground : colors.foregroundMuted, fontSize: 12 }),
    [colors, selected],
  );
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={a11y}
      aria-pressed={selected}
      onPress={press}
      style={style}
    >
      <Text style={text}>{mark}</Text>
    </Pressable>
  );
}

function filterName(label: string, count: number) {
  return count ? `${label} · ${count}` : label;
}

function hasFilters(filter: TaskFilter) {
  return Boolean(
    filter.query || filter.workspaceIds.length || filter.providers.length || filter.labels.length,
  );
}

function LaneWidthFeedback({
  theme,
  preference,
  compact,
}: {
  theme: Theme;
  preference: ReturnType<typeof useWorkflowLaneWidth>;
  compact: boolean;
}) {
  const tr = useLabels();
  const { colors } = theme;
  const widthFeedback = useMemo(
    () => ({ color: colors.statusDanger, fontSize: 13 }),
    [colors.statusDanger],
  );
  if (!preference.error || compact) return null;
  return (
    <View style={styles.row}>
      <Text style={widthFeedback} accessibilityLiveRegion="polite">
        {tr("Could not save lane width")}
      </Text>
      <WorkflowAction
        label={tr(preference.invalid ? "Restore default lane width" : "Try again")}
        theme={theme}
        compact={false}
        tone="ghost"
        onPress={preference.invalid ? preference.recover : preference.retry}
      />
    </View>
  );
}

export function WorkflowTaskToolbar(props: Parameters<typeof TaskToolbar>[0]) {
  return (
    <MenuTypography theme={props.theme}>
      <TaskToolbar {...props} />
    </MenuTypography>
  );
}

function TaskToolbar({
  filter,
  search,
  project,
  workspace,
  provider,
  label,
  clear,
  choices,
  hostId,
  home,
  options,
  setOptions,
  laneWidth,
  viewport,
  hiddenStages,
  hasEmpty,
  layout,
  theme,
}: {
  filter: TaskFilter;
  search(query: string): void;
  project(id: string): void;
  workspace(id: string): void;
  provider(id: string): void;
  label(id: string): void;
  clear(): void;
  choices: FilterChoices;
  hostId: string;
  home?: string;
  options: BoardOptions;
  setOptions(update: (before: BoardOptions) => BoardOptions): void;
  laneWidth: ReturnType<typeof useWorkflowLaneWidth>;
  viewport: number;
  hiddenStages: number;
  hasEmpty: boolean;
  layout: Layout;
  theme: Theme;
}) {
  const tr = useLabels();
  const { colors } = theme;
  const outer = useMemo(
    () => ({ ...styles.toolbar, borderBottomColor: colors.border }),
    [colors.border],
  );
  const searchBox = useMemo(
    () => ({ ...styles.search, borderColor: colors.border, backgroundColor: colors.surface0 }),
    [colors],
  );
  const input = useMemo(() => ({ ...styles.input, color: colors.foreground }), [colors.foreground]);
  const segmentStyle = useMemo(
    () => ({ ...styles.segments, borderColor: colors.border }),
    [colors.border],
  );
  const divider = useMemo(
    () => ({ ...styles.divider, backgroundColor: colors.border }),
    [colors.border],
  );
  const caption = useMemo(
    () => ({ color: colors.foregroundMuted, fontSize: 13 }),
    [colors.foregroundMuted],
  );
  const clearSearch = useCallback(() => search(""), [search]);
  const toggleEmpty = useCallback(
    () => setOptions((before) => ({ ...before, hideEmpty: !before.hideEmpty })),
    [setOptions],
  );
  const toggleStages = useCallback(
    () => setOptions((before) => ({ ...before, showStages: !before.showStages })),
    [setOptions],
  );
  const toggleCancelled = useCallback(
    () => setOptions((before) => ({ ...before, showCancelled: !before.showCancelled })),
    [setOptions],
  );
  const selectRange = useCallback(
    (range: string) => setOptions((before) => ({ ...before, range: range as HistoryRange })),
    [setOptions],
  );
  const [menu, setMenu] = useState<ToolbarMenuKind>();
  const end = useMemo(
    () => [styles.row, styles.end, { zIndex: menu === "sort" || menu === "laneWidth" ? 2 : 1 }],
    [menu],
  );
  const filterRow = useMemo(
    () => [
      styles.row,
      styles.filters,
      { zIndex: menu && menu !== "sort" && menu !== "laneWidth" ? 2 : 1 },
    ],
    [menu],
  );
  const [showEmpty, setShowEmpty] = useState(true);
  const closeMenu = useCallback(() => setMenu(undefined), []);
  const toggleEmptyGroups = useCallback(() => setShowEmpty((value) => !value), []);
  const sort = useCallback(
    (value: BoardSort) => setOptions((before) => ({ ...before, sort: value })),
    [setOptions],
  );
  const menus = useMemo(
    () =>
      taskToolbarMenus({
        choices,
        showEmpty,
        toggleEmpty: toggleEmptyGroups,
        project,
        workspace,
        provider,
        label,
        tr,
        home,
        hostId,
      }),
    [choices, home, hostId, label, project, provider, showEmpty, toggleEmptyGroups, tr, workspace],
  );
  const sortMenus = useMemo(() => taskSortMenus(options.sort, sort, tr), [options.sort, sort, tr]);
  const counts = {
    agent: filter.providers.length,
    label: filter.labels.length,
    project: choices.projects.filter((item) => item.on && item.projectId).length,
    workspace: filter.workspaceIds.length,
  };
  const names = {
    agent: "Agent",
    label: tr("Labels"),
    project: tr("Project"),
    workspace: tr("Workspace"),
  };
  const displayAgent = filterName(names.agent, counts.agent);
  const displayLabel = filterName(names.label, counts.label);
  const displayProject = filterName(names.project, counts.project);
  const displayWorkspace = counts.workspace
    ? `${names.workspace} · ${counts.workspace}`
    : names.workspace;
  const displaySort = tr(sortLabels[options.sort]);
  const words = useMemo(
    () => [displayAgent, displayLabel, displayProject, displayWorkspace, displaySort],
    [displayAgent, displayLabel, displayProject, displayWorkspace, displaySort],
  );
  const displayName = {
    agent: displayAgent,
    label: displayLabel,
    project: displayProject,
    workspace: displayWorkspace,
  };
  const scale = useTasksFontScale();
  const measure = layout.platform === "web" && !layout.compact && viewport > 0;
  const fit = useToolbarLaneWidthFit(measure, scale, words);
  const compactTools = layout.compact || fit.compact;
  const inline = measure && fit.inlineLaneWidth;
  const widthLabel = `${tr("Lane width")} · ${tr(laneWidthNames[laneWidth.width])}`;
  const widthMenu = useMemo(
    () => laneWidthMenuSections(theme, laneWidth.width, laneWidth.setWidth, tr, laneWidth.disabled),
    [theme, laneWidth.width, laneWidth.setWidth, tr, laneWidth.disabled],
  );
  const widthMark = useMemo(
    () => (
      <LaneWidthMark
        laneWidth={laneWidth.width}
        size={taskControlHeight(14, scale)}
        color={colors.foreground}
      />
    ),
    [laneWidth.width, scale, colors.foreground],
  );
  useEffect(() => {
    if ((inline || layout.compact) && menu === "laneWidth") closeMenu();
  }, [inline, layout.compact, menu, closeMenu]);
  return (
    <View testID="workflow-task-filters" style={outer}>
      <View style={styles.row}>
        <View style={searchBox}>
          <Icon name="Search" size={15} color={colors.foregroundMuted} />
          <TextInput
            accessibilityLabel={tr("Search workflow tasks")}
            placeholder={tr("Search workflow tasks")}
            value={filter.query}
            onChangeText={search}
            autoCapitalize="none"
            placeholderTextColor={colors.foregroundMuted}
            style={input}
          />
          {!!filter.query && (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={tr("Clear search")}
              hitSlop={8}
              onPress={clearSearch}
            >
              <Icon name="X" size={14} color={colors.foregroundMuted} />
            </Pressable>
          )}
        </View>
        {hasFilters(filter) && (
          <WorkflowAction
            label={tr("Clear filters")}
            onPress={clear}
            theme={theme}
            compact={false}
            tone="ghost"
          />
        )}
      </View>
      <View testID="workflow-task-view-controls" style={styles.row} onLayout={fit.handlers.bar}>
        <View style={filterRow} onLayout={fit.handlers.filters}>
          <View style={styles.filterButtons} onLayout={fit.handlers.controls}>
            {filterMenus.map((kind) => (
              <TaskToolbarMenuButton
                key={kind}
                kind={kind}
                label={names[kind]}
                display={displayName[kind]}
                sections={menus[kind]}
                open={menu === kind}
                compact={compactTools}
                toggle={setMenu}
                close={closeMenu}
                theme={theme}
              />
            ))}
          </View>
        </View>
        <View style={end} onLayout={fit.handlers.end}>
          <View style={styles.group}>
            <ToolbarToggle
              label={tr("Hide empty columns")}
              icon={options.hideEmpty ? "Maximize2" : "Minimize2"}
              selected={options.hideEmpty}
              disabled={!hasEmpty && !options.hideEmpty}
              onPress={toggleEmpty}
              theme={theme}
            />
            <ToolbarToggle
              label={tr("Show stages on cards")}
              icon="ListTree"
              selected={options.showStages}
              onPress={toggleStages}
              count={options.showStages ? 0 : hiddenStages}
              theme={theme}
            />
            <ToolbarToggle
              label={tr("Show cancelled workflows")}
              icon="Archive"
              selected={options.showCancelled}
              onPress={toggleCancelled}
              theme={theme}
            />
          </View>
          {!layout.compact && <View style={divider} />}
          {!layout.compact && (
            <View
              style={styles.laneControl}
              onLayout={fit.measureLane}
              testID="workflow-lane-width-control"
            >
              {inline ? (
                <WorkflowLaneWidthSegments
                  theme={theme}
                  value={laneWidth.width}
                  onChange={laneWidth.setWidth}
                  disabled={laneWidth.disabled}
                />
              ) : (
                <TaskToolbarMenuButton
                  kind="laneWidth"
                  label={widthLabel}
                  display={widthLabel}
                  compact
                  open={menu === "laneWidth"}
                  sections={widthMenu}
                  mark={widthMark}
                  disabled={laneWidth.disabled}
                  toggle={setMenu}
                  close={closeMenu}
                  theme={theme}
                />
              )}
            </View>
          )}
          {!layout.compact && <View style={divider} />}
          <View style={styles.group}>
            {!layout.compact && <Text style={caption}>{tr("Range")}</Text>}
            <View style={segmentStyle}>
              {historyRanges.map((item) => (
                <Segment
                  key={item}
                  value={item}
                  label={tr(rangeLabels[item].label)}
                  mark={rangeLabels[item].mark}
                  selected={options.range === item}
                  onChange={selectRange}
                  theme={theme}
                />
              ))}
            </View>
          </View>
          {!layout.compact && <View style={divider} />}
          <TaskToolbarMenuButton
            kind="sort"
            label={tr("Sort")}
            display={tr(sortLabels[options.sort])}
            sections={sortMenus}
            open={menu === "sort"}
            compact={compactTools}
            toggle={setMenu}
            close={closeMenu}
            theme={theme}
          />
        </View>
        {measure && (
          <LaneWidthMeasurements fit={fit} words={words} label={tr("Lane width")} scale={scale} />
        )}
      </View>
      <LaneWidthFeedback theme={theme} preference={laneWidth} compact={layout.compact} />
    </View>
  );
}
