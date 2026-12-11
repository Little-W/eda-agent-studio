import { useQuery } from "@tanstack/react-query";
import {
  type PluginWorkspacePanelProps,
  useRpc,
  useWorkspaceLayout,
} from "@getpaseo/plugin/client";
import { copyText, Icon, ScrollView, SettingsSelect, TextInput } from "@getpaseo/plugin/client/ui";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Animated, Easing, Platform, Pressable, StyleSheet, Text, View } from "react-native";
import { useLabels } from "./labels.js";
import { useReducedMotion } from "./better-paseo-menu/use-reduced-motion.js";
import { runtimeNodeId } from "../shared/run-stages.js";
import { portIssues } from "../shared/port-model.js";
import { displayedTaskStatus, type WorkflowTarget } from "../shared/progress.js";
import { workflowStatusColor } from "./workflow-progress.js";
import { expandedWorkflowPositions } from "./workflow-canvas-layout.js";
import { WorkflowNodeInteraction } from "./workflow-node-interaction.js";
import type { WorkflowNodeFrameStyle } from "./workflow-node-interaction.types.js";
import { WorkflowAction, type WorkflowActionTone } from "./workflow-action.js";
import { useWorkflowModels } from "./workflow-settings.js";
import { openTeamSidebar } from "./team-sidebar.js";
import {
  handles,
  kinds,
  node as nodeSchema,
  template as templateSchema,
  type Graph,
  type Node,
  type Run,
  type Template,
  workflowControl,
  workflowDelete,
  workflowImport,
  workflowList,
  workflowNew,
  workflowRead,
  workflowRun,
  workflowSave,
  workflowStart,
} from "../shared/workflows.js";

const row = { flexDirection: "row", flexWrap: "wrap", gap: 8 } as const;
const nodeWidth = 144;
const nodeHeight = 64;
const detailNodeWidth = 200;
const detailNodeHeight = 116;
const previewScale = 0.75;
type Theme = PluginWorkspacePanelProps["theme"];
const canvasStyles = StyleSheet.create({
  viewport: { minHeight: 160, borderWidth: 1, borderRadius: 10, overflow: "hidden" },
  nodeButton: {
    flex: 1,
    minWidth: 0,
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    paddingHorizontal: 8,
  },
  detailNodeButton: {
    flex: 1,
    minWidth: 0,
    flexDirection: "column",
    alignItems: "stretch",
    justifyContent: "center",
    gap: 5,
    paddingHorizontal: 12,
    paddingVertical: 10,
  },
  nodeCopy: { flex: 1, minWidth: 0 },
  detailNodeCopy: { flex: 1, minWidth: 0, minHeight: 0, justifyContent: "center" },
  nodeLabel: { fontWeight: "600", fontSize: 13 },
  detailNodeLabel: { flexShrink: 1, fontWeight: "600", fontSize: 13, lineHeight: 17 },
  nodeStatus: { fontSize: 12 },
  detailStatusLine: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    minHeight: 18,
  },
  detailNodeStatus: { flexGrow: 0, flexShrink: 0, minHeight: 18, fontSize: 12, lineHeight: 18 },
  selectedRail: {
    position: "absolute",
    left: 3,
    top: 4,
    bottom: 4,
    width: 3,
    borderRadius: 2,
  },
  pulse: {
    position: "absolute",
    borderWidth: 2,
    borderRadius: 12,
    top: -4,
    bottom: -4,
    left: -4,
    right: -4,
  },
});

function activeStatus(status: string) {
  return status === "running" || status === "dispatching";
}

function useWorkflowPulse(active: boolean) {
  const reducedMotion = useReducedMotion();
  const [opacity] = useState(() => new Animated.Value(0.75));
  const animate = active && !reducedMotion;
  useEffect(() => {
    if (!animate) return;
    const tween = (toValue: number) =>
      Animated.timing(opacity, {
        toValue,
        duration: 800,
        easing: Easing.inOut(Easing.ease),
        useNativeDriver: Platform.OS !== "web",
        isInteraction: false,
      });
    const loop = Animated.loop(Animated.sequence([tween(0.2), tween(0.75)]));
    loop.start();
    return () => loop.stop();
  }, [animate, opacity]);
  return animate ? opacity : undefined;
}

function DiagramNode({
  id,
  label,
  status,
  point,
  selected,
  select,
  theme,
  pulse,
  showState,
  expandable,
  detailLayout,
  draggable,
  zoom,
  onDrag,
  onDragStart,
  onDragEnd,
}: {
  id: string;
  label: string;
  status: string;
  point: { x: number; y: number };
  selected: boolean;
  select: (id: string) => void;
  theme: Theme;
  pulse?: Animated.Value;
  showState: boolean;
  expandable: boolean;
  detailLayout: boolean;
  draggable: boolean;
  zoom: number;
  onDrag: (id: string, dx: number, dy: number) => void;
  onDragStart: (id: string) => void;
  onDragEnd: (id: string) => void;
}) {
  const tr = useLabels();
  const { colors } = theme;
  const statusColor = showState ? workflowStatusColor(status, colors) : colors.foregroundMuted;
  let borderColor = showState && status !== "pending" ? statusColor : colors.border;
  if (selected && (!showState || status === "pending")) borderColor = colors.accent;
  const borderWidth = detailLayout || selected || activeStatus(status) ? 2 : 1;
  const choose = useCallback(() => select(id), [select, id]);
  const nodeZoom = detailLayout ? zoom : 1;
  const frameStyle: WorkflowNodeFrameStyle = {
    position: "absolute",
    width: (detailLayout ? detailNodeWidth : nodeWidth) * nodeZoom,
    height: (detailLayout ? detailNodeHeight : nodeHeight) * nodeZoom,
    borderRadius: detailLayout ? 10 : 9,
    overflow: "hidden",
    left: point.x,
    top: point.y,
    borderColor,
    borderWidth,
    backgroundColor: selected ? colors.surface2 : colors.surface1,
  };
  return (
    <WorkflowNodeInteraction
      id={id}
      testID={`workflow-diagram-node-card-${id}`}
      enabled={draggable}
      zoom={zoom}
      style={frameStyle}
      onActivate={choose}
      onDrag={onDrag}
      onDragStart={onDragStart}
      onDragEnd={onDragEnd}
    >
      {pulse && activeStatus(status) && (
        <Animated.View
          testID={`workflow-node-pulse-${id}`}
          pointerEvents="none"
          style={{ ...canvasStyles.pulse, borderColor: statusColor, opacity: pulse }}
        />
      )}
      {detailLayout && selected && (
        <View
          pointerEvents="none"
          testID={`workflow-diagram-node-selection-${id}`}
          style={{ ...canvasStyles.selectedRail, backgroundColor: colors.accent }}
        />
      )}
      <Pressable
        accessibilityRole="button"
        accessibilityState={expandable ? { expanded: selected } : { selected }}
        accessibilityLabel={`${label} · ${tr(status)}${draggable ? ` · ${tr("Drag to reposition")}` : ""}`}
        accessibilityHint={label}
        testID={`workflow-diagram-node-${id}`}
        onPress={Platform.OS === "web" ? undefined : choose}
        style={{
          ...(detailLayout ? canvasStyles.detailNodeButton : canvasStyles.nodeButton),
          ...(detailLayout
            ? {
                gap: 5 * nodeZoom,
                paddingHorizontal: 12 * nodeZoom,
                paddingVertical: 9 * nodeZoom,
              }
            : {}),
        }}
      >
        <View style={detailLayout ? canvasStyles.detailNodeCopy : canvasStyles.nodeCopy}>
          <Text
            numberOfLines={detailLayout ? 4 : 3}
            style={{
              ...(detailLayout ? canvasStyles.detailNodeLabel : canvasStyles.nodeLabel),
              color: colors.foreground,
              ...(detailLayout
                ? {
                    fontSize: 13 * nodeZoom,
                    lineHeight: 17 * nodeZoom,
                    maxHeight: 68 * nodeZoom,
                    overflow: "hidden" as const,
                  }
                : {}),
            }}
          >
            {label}
          </Text>
          {detailLayout ? (
            <View style={{ ...canvasStyles.detailStatusLine, minHeight: 18 * nodeZoom }}>
              <Text
                testID={`workflow-diagram-node-status-${id}`}
                style={{
                  ...canvasStyles.detailNodeStatus,
                  color: showState ? statusColor : colors.foregroundMuted,
                  minHeight: 18 * nodeZoom,
                  fontSize: 12 * nodeZoom,
                  lineHeight: 18 * nodeZoom,
                }}
              >
                {tr(status)}
              </Text>
              {expandable && (
                <Icon
                  name={selected ? "ChevronUp" : "ChevronDown"}
                  color={statusColor}
                  size={15 * nodeZoom}
                />
              )}
            </View>
          ) : (
            <Text
              numberOfLines={1}
              testID={`workflow-diagram-node-status-${id}`}
              style={{
                ...canvasStyles.nodeStatus,
                color: colors.foregroundMuted,
              }}
            >
              {tr(status)}
            </Text>
          )}
        </View>
        {!detailLayout && expandable && (
          <Icon name={selected ? "ChevronUp" : "ChevronDown"} color={statusColor} size={15} />
        )}
      </Pressable>
    </WorkflowNodeInteraction>
  );
}

export function WorkflowCanvas({
  graph,
  theme,
  selected,
  select,
  run,
  runStatus = run?.status,
  stageLabels,
  stageStatuses,
  expandable,
  interactive = false,
}: {
  graph: Graph;
  theme: Theme;
  selected?: string;
  select: (id: string) => void;
  run?: Run;
  runStatus?: Run["status"];
  stageLabels?: Record<string, string>;
  stageStatuses?: Record<string, string>;
  expandable?: ReadonlySet<string>;
  interactive?: boolean;
}) {
  const tr = useLabels();
  const pulse = useWorkflowPulse(
    runStatus === "running" &&
      Boolean(run && Object.values(run.steps).some(({ status }) => activeStatus(status))),
  );
  const [zoom, setZoom] = useState(1);
  const [viewportRevision, setViewportRevision] = useState(0);
  const originalPositions = useMemo(
    () =>
      interactive
        ? expandedWorkflowPositions(graph.nodes, detailNodeWidth, detailNodeHeight)
        : new Map(graph.nodes.map(({ id, position }) => [id, position])),
    [graph.nodes, interactive],
  );
  const [nodePositions, setNodePositions] = useState(originalPositions);
  useEffect(() => setNodePositions(originalPositions), [originalPositions]);
  const nodePositionsRef = useRef(nodePositions);
  nodePositionsRef.current = nodePositions;
  const moveOrigins = useRef(new Map<string, { x: number; y: number }>());
  const onDragStart = useCallback((id: string) => {
    moveOrigins.current.set(id, nodePositionsRef.current.get(id)!);
  }, []);
  const onDragNode = useCallback((id: string, dx: number, dy: number) => {
    const start = moveOrigins.current.get(id)!;
    setNodePositions((current) => {
      const next = new Map(current);
      next.set(id, { x: start.x + dx, y: start.y + dy });
      return next;
    });
  }, []);
  const onDragEnd = useCallback((id: string) => moveOrigins.current.delete(id), []);
  if (!graph.nodes.length) return null;
  const scale = interactive ? zoom : previewScale;
  const offsetX = Math.min(...[...originalPositions.values()].map((point) => point.x));
  const offsetY = Math.min(...[...originalPositions.values()].map((point) => point.y));
  const points = new Map(
    graph.nodes.map((node) => [
      node.id,
      {
        x:
          Math.min(12000, (nodePositions.get(node.id)!.x - offsetX) * scale) +
          (interactive ? 96 : 20),
        y:
          Math.min(12000, (nodePositions.get(node.id)!.y - offsetY) * scale) +
          (interactive ? 40 : 30),
      },
    ]),
  );
  const nodeW = (interactive ? detailNodeWidth : nodeWidth) * (interactive ? zoom : 1);
  const nodeH = (interactive ? detailNodeHeight : nodeHeight) * (interactive ? zoom : 1);
  const width =
    Math.max(...[...points.values()].map((point) => point.x)) + nodeW + (interactive ? 120 : 24);
  const height =
    Math.max(...[...points.values()].map((point) => point.y)) + nodeH + (interactive ? 40 : 24);
  const muted = theme.colors.foregroundMuted;
  const color = theme.colors.foreground;
  return (
    <View
      style={{
        ...canvasStyles.viewport,
        height: Math.min(420, height),
        borderColor: theme.colors.border,
        backgroundColor: theme.colors.surface0,
      }}
    >
      {interactive && (
        <View
          style={{
            flexDirection: "row",
            flexWrap: "wrap",
            justifyContent: "flex-end",
            gap: 6,
            padding: 6,
          }}
        >
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={tr("Zoom out")}
            onPress={() =>
              setZoom((value) => Math.max(0.65, Math.round((value - 0.15) * 100) / 100))
            }
          >
            <Text style={{ color: muted, paddingHorizontal: 8, paddingVertical: 4 }}>−</Text>
          </Pressable>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={tr("Zoom in")}
            onPress={() =>
              setZoom((value) => Math.min(1.6, Math.round((value + 0.15) * 100) / 100))
            }
          >
            <Text style={{ color: muted, paddingHorizontal: 8, paddingVertical: 4 }}>+</Text>
          </Pressable>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={tr("Reset workflow diagram")}
            onPress={() => {
              setZoom(1);
              setNodePositions(originalPositions);
              setViewportRevision((revision) => revision + 1);
            }}
          >
            <Text style={{ color: muted, paddingHorizontal: 8, paddingVertical: 4 }}>
              {tr("Reset")}
            </Text>
          </Pressable>
        </View>
      )}
      <ScrollView key={`workflow-canvas-y-${viewportRevision}`} nestedScrollEnabled>
        <ScrollView key={`workflow-canvas-x-${viewportRevision}`} horizontal nestedScrollEnabled>
          <View style={{ width, height }}>
            {graph.lines.map((edge) => {
              const from = points.get(edge.source),
                to = points.get(edge.target);
              if (!from || !to) return null;
              const lineColor = run?.links[edge.id] === true ? color : muted;
              if (!interactive) {
                const startX = from.x + nodeW;
                const startY = from.y + nodeH / 2;
                const endX = to.x;
                const endY = to.y + nodeH / 2;
                const dx = endX - startX;
                const dy = endY - startY;
                const distance = Math.hypot(dx, dy);
                const angle = Math.atan2(dy, dx);
                return (
                  <View
                    key={edge.id}
                    pointerEvents="none"
                    style={{ position: "absolute", left: 0, top: 0, width, height }}
                  >
                    <View
                      style={{
                        position: "absolute",
                        left: (startX + endX - distance) / 2,
                        top: (startY + endY) / 2,
                        width: distance,
                        borderTopWidth: 1.5,
                        borderStyle: edge.sourceHandle === "flow-out" ? "solid" : "dashed",
                        borderColor: lineColor,
                        transform: [{ rotate: `${angle}rad` }],
                      }}
                    />
                    <View
                      style={{
                        position: "absolute",
                        left: endX - 12,
                        top: endY - 8,
                        transform: [{ rotate: `${angle}rad` }],
                      }}
                    >
                      <Icon name="ChevronRight" color={lineColor} size={16} />
                    </View>
                    {edge.condition ? (
                      <Text
                        style={{
                          position: "absolute",
                          left: (startX + endX) / 2 - 12,
                          top: (startY + endY) / 2 - 21,
                          color,
                        }}
                      >
                        {edge.condition.type}
                      </Text>
                    ) : null}
                  </View>
                );
              }
              const edgeIndex = graph.lines.indexOf(edge);
              const previousEdges = graph.lines.slice(0, edgeIndex);
              const sourceIndex = previousEdges.filter(
                (line) => line.source === edge.source,
              ).length;
              const backtrackIndex = previousEdges.filter((line) => {
                const previousSource = points.get(line.source);
                const previousTarget = points.get(line.target);
                return Boolean(
                  previousSource && previousTarget && previousTarget.x <= previousSource.x,
                );
              }).length;
              const returning = to.x <= from.x;
              const startX = returning ? from.x : from.x + nodeW;
              const endX = to.x;
              const startY = from.y + nodeH / 2;
              const endY = to.y + nodeH / 2;
              const laneX = returning
                ? Math.min(...[...points.values()].map((point) => point.x)) -
                  24 -
                  backtrackIndex * 16
                : (startX + endX) / 2;
              const laneY =
                (startY + endY) / 2 + (sourceIndex % 2 === 0 ? 1 : -1) * (12 + sourceIndex * 8);
              const segments = returning
                ? [
                    { id: "source", x1: startX, y1: startY, x2: laneX, y2: startY },
                    { id: "lane", x1: laneX, y1: startY, x2: laneX, y2: endY },
                    { id: "target", x1: laneX, y1: endY, x2: endX, y2: endY },
                  ]
                : [
                    { id: "source", x1: startX, y1: startY, x2: laneX, y2: startY },
                    { id: "branch", x1: laneX, y1: startY, x2: laneX, y2: laneY },
                    { id: "middle", x1: laneX, y1: laneY, x2: endX, y2: laneY },
                    { id: "target", x1: endX, y1: laneY, x2: endX, y2: endY },
                  ];
              const last = segments.at(-1)!;
              let arrowRotation = "0deg";
              if (last.x1 === last.x2) arrowRotation = last.y2 >= last.y1 ? "90deg" : "-90deg";
              else if (last.x2 < last.x1) arrowRotation = "180deg";
              return (
                <View
                  key={edge.id}
                  pointerEvents="none"
                  style={{ position: "absolute", left: 0, top: 0, width, height }}
                >
                  {segments.map((segment) => {
                    const horizontal = segment.y1 === segment.y2;
                    const x = Math.min(segment.x1, segment.x2);
                    const y = Math.min(segment.y1, segment.y2);
                    const length = Math.max(
                      1,
                      Math.hypot(segment.x2 - segment.x1, segment.y2 - segment.y1),
                    );
                    return (
                      <View
                        key={`${edge.id}-segment-${segment.id}`}
                        testID={`workflow-diagram-edge-${edge.id}-segment-${segment.id}`}
                        style={{
                          position: "absolute",
                          left: horizontal ? x : x - 0.75,
                          top: horizontal ? y - 0.75 : y,
                          width: horizontal ? length : 1.5,
                          height: horizontal ? 1.5 : length,
                          backgroundColor:
                            edge.sourceHandle === "flow-out" ? lineColor : "transparent",
                          borderTopWidth: horizontal && edge.sourceHandle !== "flow-out" ? 1.5 : 0,
                          borderLeftWidth:
                            !horizontal && edge.sourceHandle !== "flow-out" ? 1.5 : 0,
                          borderStyle: edge.sourceHandle === "flow-out" ? "solid" : "dashed",
                          borderColor: lineColor,
                        }}
                      />
                    );
                  })}
                  <View
                    style={{
                      position: "absolute",
                      left: endX - 8,
                      top: endY - 8,
                      transform: [{ rotate: arrowRotation }],
                    }}
                  >
                    <Icon name="ChevronRight" color={lineColor} size={16} />
                  </View>
                  {edge.condition ? (
                    <Text
                      style={{
                        position: "absolute",
                        left: laneX + 6,
                        top: returning ? (startY + endY) / 2 - 22 : laneY - 20,
                        color,
                        maxWidth: 120 * (interactive ? zoom : 1),
                        paddingHorizontal: 4 * (interactive ? zoom : 1),
                        paddingVertical: 2 * (interactive ? zoom : 1),
                        borderRadius: 4 * (interactive ? zoom : 1),
                        fontSize: 11 * (interactive ? zoom : 1),
                        lineHeight: 14 * (interactive ? zoom : 1),
                        backgroundColor: theme.colors.surface0,
                      }}
                    >
                      {edge.condition.type}
                    </Text>
                  ) : null}
                </View>
              );
            })}
            {graph.nodes.map((node) => {
              const point = points.get(node.id)!;
              const stepId = run ? runtimeNodeId(node, run) : node.id;
              const status =
                run && runStatus
                  ? displayedTaskStatus(
                      stageStatuses?.[stepId] ?? run.steps[stepId]?.status ?? "pending",
                      runStatus,
                    )
                  : node.kind;
              return (
                <DiagramNode
                  key={node.id}
                  id={node.id}
                  label={tr(stageLabels?.[stepId] ?? String(node.data.label ?? node.id))}
                  status={status}
                  point={point}
                  zoom={interactive ? zoom : 1}
                  selected={selected === node.id}
                  select={select}
                  theme={theme}
                  pulse={pulse}
                  showState={Boolean(run)}
                  expandable={expandable?.has(stepId) ?? false}
                  detailLayout={interactive}
                  draggable={interactive}
                  onDrag={onDragNode}
                  onDragStart={onDragStart}
                  onDragEnd={onDragEnd}
                />
              );
            })}
          </View>
        </ScrollView>
      </ScrollView>
    </View>
  );
}
export function WorkflowPanel({
  host,
  theme,
  workspaceId,
  layout,
  tab,
  params,
}: PluginWorkspacePanelProps<WorkflowTarget>) {
  const workspaceLayout = useWorkspaceLayout(workspaceId);
  return (
    <WorkflowContent
      key={JSON.stringify([workspaceId, params.runId, params.templateId, params.sessionId])}
      target={params}
      theme={theme}
      hostId={host.id}
      workspaceId={workspaceId}
      layout={layout}
      setModified={tab.setModified}
      openAgent={(agentId) => workspaceLayout.open({ panelId: "paseo/agent", params: { agentId } })}
      openTeam={(agentId) => openTeamSidebar(workspaceLayout, agentId)}
    />
  );
}

type WorkflowContentProps = Pick<PluginWorkspacePanelProps, "theme" | "workspaceId" | "layout"> & {
  hostId: string;
  target?: WorkflowTarget;
  setModified?: (value: boolean) => void;
  openAgent?: (agentId: string) => void;
  openTeam?: (agentId: string) => void;
};

function ModelPicker({
  hostId,
  workspaceId,
  value,
  setValue,
  busy,
}: {
  hostId: string;
  workspaceId: string;
  value?: string;
  setValue(value: string | undefined): void;
  busy: boolean;
}) {
  const tr = useLabels();
  const models = useWorkflowModels(hostId, workspaceId);
  const options = useMemo(() => {
    const entries = models.data ?? [];
    const choices = [{ value: "", label: tr("Use the Paseo provider default") }, ...entries];
    if (value && !entries.some((entry) => entry.value === value))
      choices.push({ value, label: `${value} · ${tr("Model is unavailable")}` });
    return choices;
  }, [models.data, tr, value]);
  const onChange = useCallback((next: string) => setValue(next || undefined), [setValue]);
  return (
    <SettingsSelect
      label={tr("Default model")}
      value={value ?? ""}
      options={options}
      disabled={busy || models.isPending}
      error={models.error?.message}
      onValueChange={onChange}
    />
  );
}

function useWorkflowDocument(hostId: string, workspaceId: string, target?: WorkflowTarget) {
  const loadRun = useRpc(workflowRun),
    load = useRpc(workflowRead),
    list = useRpc(workflowList);
  const listings = useQuery({
    queryKey: ["workflows", hostId, workspaceId],
    queryFn: () => list({ workspaceId }),
    refetchInterval: 4000,
  });
  const routeTemplate = useQuery({
    queryKey: ["visual-workflow", "template", hostId, target?.templateId],
    enabled: Boolean(target?.templateId && !target.runId),
    queryFn: () => load({ id: target!.templateId! }),
  });
  const [edited, setDoc] = useState<Template | null | undefined>(undefined);
  const doc = edited === undefined ? routeTemplate.data : edited;
  const [runTarget, setRunTarget] = useState<{ id: string; workspaceId: string } | null>(
    target?.runId ? { id: target.runId, workspaceId } : null,
  );
  const runId = runTarget?.workspaceId === workspaceId ? runTarget.id : "";
  const setRunId = (id: string) => setRunTarget(id ? { id, workspaceId } : null);
  const [editedName, setName] = useState<string>();
  const name = editedName ?? doc?.name ?? "";
  const runQuery = useQuery({
    queryKey: ["workflow-run", hostId, workspaceId, runId],
    enabled: !!runId,
    queryFn: () => loadRun({ workspaceId, id: runId }),
    refetchInterval: 2200,
  });
  const run = runId ? runQuery.data : undefined;
  const loadError = listings.error ?? runQuery.error ?? routeTemplate.error;
  return { doc, setDoc, runId, setRunId, name, setName, listings, runQuery, run, loadError };
}

export function WorkflowContent({
  theme,
  hostId,
  workspaceId,
  layout,
  setModified,
  openAgent,
  openTeam,
  target,
}: WorkflowContentProps) {
  const tr = useLabels();
  const load = useRpc(workflowRead),
    create = useRpc(workflowNew),
    put = useRpc(workflowSave);
  const remove = useRpc(workflowDelete),
    importTemplate = useRpc(workflowImport),
    start = useRpc(workflowStart);
  const control = useRpc(workflowControl);
  const { doc, setDoc, runId, setRunId, name, setName, listings, runQuery, run, loadError } =
    useWorkflowDocument(hostId, workspaceId, target);
  const [selected, setSelected] = useState("");
  const [nodeDraft, setNodeDraft] = useState("");
  const [newKind, setNewKind] = useState<(typeof kinds)[number]>("agent");
  const [provider, setProvider] = useState<string>();
  const [prompt, setPrompt] = useState("");
  const [importText, setImportText] = useState("");
  const [edgeText, setEdgeText] = useState("");
  const [edgeSource, setEdgeSource] = useState<(typeof handles)[number]>("flow-out");
  const [edgeTarget, setEdgeTarget] = useState<(typeof handles)[number]>("flow-in");
  const [edgeCondition, setEdgeCondition] = useState<"" | "pass" | "fail" | "content">("");
  const [edgePhrase, setEdgePhrase] = useState("");
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [issue, setIssue] = useState("");
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<{ label: string }>();
  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => setNotice(undefined), 2600);
    return () => clearTimeout(timer);
  }, [notice]);
  const color = theme.colors.foreground,
    muted = theme.colors.foregroundMuted;
  const noticeStyle = useMemo(
    () => ({
      ...panelStyles.notice,
      backgroundColor: theme.colors.surface0,
      borderColor: theme.colors.border,
    }),
    [theme.colors.surface0, theme.colors.border],
  );

  async function act(operation: () => Promise<unknown> | void, success?: string) {
    setIssue("");
    setNotice(undefined);
    setBusy(true);
    try {
      await operation();
      if (success) setNotice({ label: success });
    } catch (error) {
      setIssue(error instanceof Error ? error.message : String(error));
    } finally {
      setBusy(false);
    }
  }
  function button(
    label: string,
    operation: () => Promise<unknown> | void,
    tone?: WorkflowActionTone,
    options?: { selected?: boolean; success?: string },
  ) {
    return (
      <WorkflowAction
        label={tr(label)}
        theme={theme}
        compact={layout.compact}
        tone={tone}
        disabled={busy}
        selected={options?.selected}
        onPress={() => void act(operation, options?.success)}
      />
    );
  }
  function field(
    label: string,
    value: string,
    onChangeText: (value: string) => void,
    multiline = false,
  ) {
    const height = layout.compact ? 44 : 32;
    return (
      <TextInput
        accessibilityLabel={tr(label)}
        placeholder={tr(label)}
        placeholderTextColor={muted}
        value={value}
        onChangeText={onChangeText}
        multiline={multiline}
        autoCapitalize="none"
        style={{
          color,
          fontSize: 16,
          borderColor: theme.colors.border,
          borderWidth: 1,
          borderRadius: 6,
          padding: 9,
          backgroundColor: theme.colors.surface0,
          minHeight: multiline ? 110 : height,
        }}
      />
    );
  }
  const text = (value: string, dim = false) => (
    <Text selectable style={{ color: dim ? muted : color }}>
      {tr(value)}
    </Text>
  );
  function open(value: Template) {
    setDoc(value);
    setName(value.name);
    setRunId("");
    setConfirmDelete(false);
    select("", value);
    setModified?.(false);
  }
  function select(id: string, graph?: Graph) {
    setSelected(id);
    const node = (graph ?? doc)?.nodes.find((candidate) => candidate.id === id);
    setNodeDraft(node ? JSON.stringify(node, null, 2) : "");
  }
  function change(value: Template) {
    const errors = portIssues(value.nodes, value.lines);
    if (errors.length) throw new Error(errors.join("\n"));
    setDoc(value);
    setModified?.(true);
  }
  async function save() {
    if (!doc) return;
    const errors = portIssues(doc.nodes, doc.lines);
    if (errors.length) throw new Error(errors.join("\n"));
    const result = await put({ template: { ...doc, name } });
    if (!result.applied) throw new Error(result.issues.join("\n"));
    open(result.template);
    await listings.refetch();
  }
  const shown = run?.template ?? doc;
  const selectedNode = shown?.nodes.find((node) => node.id === selected);
  const selectedStep = run?.steps[selected];
  const runControl = (action: "pause" | "resume" | "retry" | "cancel") => async () => {
    await control({ id: runId, workspaceId, action });
    await runQuery.refetch();
    await listings.refetch();
  };
  const content = (
    <ScrollView contentContainerStyle={{ padding: 16, gap: 12 }}>
      {issue || loadError ? text(issue || String(loadError)) : null}
      {!runId && (
        <View style={{ gap: 8 }}>
          <Text style={{ color, fontSize: 18, fontWeight: "600" }}>{tr("Workflow templates")}</Text>
          {(listings.data?.templates ?? []).map((value) => (
            <View key={value.id}>
              {button(value.name, async () => open(await load({ id: value.id })), undefined, {
                selected: shown?.id === value.id,
              })}
            </View>
          ))}
          {field("Template name", name, setName)}
          {button(
            "Create template",
            async () => {
              open(await create({ name }));
              await listings.refetch();
            },
            undefined,
            { success: "Template created" },
          )}
          {field("Workflow JSON to import", importText, setImportText, true)}
          {button(
            "Import workflow",
            async () => {
              open(await importTemplate({ document: JSON.parse(importText) }));
              setImportText("");
              await listings.refetch();
            },
            undefined,
            { success: "Template imported" },
          )}
        </View>
      )}
      {shown ? (
        <>
          <Text style={{ color, fontSize: 20, fontWeight: "600" }}>
            {shown.name}
            {run ? ` · ${tr(run.status)}` : ""}
          </Text>
          <WorkflowCanvas
            graph={shown}
            theme={theme}
            selected={selected}
            run={run}
            select={(id) => select(id, shown)}
          />
          {run && (
            <>
              {run.error ? text(run.error) : null}
              <View style={row}>
                {run.status === "running" ? button("Pause workflow", runControl("pause")) : null}
                {["paused", "permission", "interrupted"].includes(run.status)
                  ? button("Resume workflow", runControl("resume"))
                  : null}
                {["interrupted", "failed"].includes(run.status)
                  ? button("Retry node", runControl("retry"))
                  : null}
                {["running", "paused", "permission", "interrupted"].includes(run.status)
                  ? button("Cancel workflow", runControl("cancel"), "danger")
                  : null}
                {run.teamLeadId && openTeam
                  ? button("Open workflow team", () => openTeam(run.teamLeadId!))
                  : null}
                {button("Edit template", async () => open(await load({ id: run.template.id })))}
              </View>
              {selectedNode ? (
                <View style={{ gap: 8 }}>
                  {text(String(selectedNode.data.label ?? selectedNode.id))}
                  {selectedStep?.agentId && openAgent
                    ? button("Open agent conversation", () => openAgent(selectedStep.agentId!))
                    : null}
                  {selectedStep?.output ? text(selectedStep.output) : null}
                  {Object.entries(run.groupAgents[selected] ?? {}).map(([key, member]) => (
                    <View key={key}>
                      {text(`${key} · ${tr(member.status)}`)}
                      {member.output ? text(member.output) : null}
                      {member.agentId && openAgent
                        ? button("Open member conversation", () => openAgent(member.agentId!))
                        : null}
                    </View>
                  ))}
                </View>
              ) : null}
            </>
          )}
          {!run && doc && (
            <>
              <View style={row}>
                {button("Save template", save, "primary", { success: "Template saved" })}
                {button(
                  "Copy workflow JSON",
                  () => copyText(JSON.stringify(doc, null, 2)),
                  undefined,
                  {
                    success: "Workflow JSON copied",
                  },
                )}
                {button(
                  confirmDelete ? "Confirm template deletion" : "Delete template",
                  async () => {
                    if (!confirmDelete) {
                      setConfirmDelete(true);
                      return;
                    }
                    await remove({ id: doc.id, revision: doc.revision });
                    setDoc(null);
                    setModified?.(false);
                    await listings.refetch();
                  },
                  "danger",
                  { success: confirmDelete ? "Template deleted" : undefined },
                )}
              </View>
              {selectedNode ? (
                <>
                  {field("Node configuration and position (JSON)", nodeDraft, setNodeDraft, true)}
                  <View style={row}>
                    {button("Apply node edit", () => {
                      const updated = nodeSchema.parse(JSON.parse(nodeDraft));
                      if (updated.id !== selected)
                        throw new Error("Keep the node ID when editing it");
                      change({
                        ...doc,
                        nodes: doc.nodes.map((node) => (node.id === selected ? updated : node)),
                      });
                    })}
                    {button("Remove node", () => {
                      change({
                        ...doc,
                        nodes: doc.nodes.filter((item) => item.id !== selected),
                        lines: doc.lines.filter(
                          (edge) => edge.source !== selected && edge.target !== selected,
                        ),
                      });
                      select("");
                    })}
                    {button("Use as connection target", () => setEdgeText(selected))}
                  </View>
                </>
              ) : (
                text("Select a node on the canvas to edit it or add a connection.")
              )}
              <View style={row}>
                {kinds.map((kind) => (
                  <View key={kind}>
                    {button(newKind === kind ? `✓ ${kind}` : kind, () => setNewKind(kind))}
                  </View>
                ))}
              </View>
              {button("Add node", () => {
                let count = doc.nodes.length + 1;
                while (doc.nodes.some((node) => node.id === `${newKind}-${count}`)) count++;
                const newNode: Node = {
                  id: `${newKind}-${count}`,
                  kind: newKind,
                  position: { x: 40 + (count % 4) * 210, y: 180 + Math.floor(count / 4) * 110 },
                  data:
                    newKind === "group"
                      ? { label: "Team", memberIds: [], collabPrompt: "" }
                      : {
                          label: newKind,
                          ...(newKind === "agent" || newKind === "parent"
                            ? { systemPrompt: "" }
                            : {}),
                        },
                };
                const updated = { ...doc, nodes: [...doc.nodes, newNode] };
                change(updated);
                select(newNode.id, updated);
              })}
              {selected ? (
                <>
                  {text(`Connect from ${selected}`)}
                  {field("Target node ID", edgeText, setEdgeText)}
                  <View style={row}>
                    {(["flow-out", "ctx-out", "db-out"] as const).map((handle, index) => (
                      <View key={handle}>
                        {button(edgeSource === handle ? `✓ ${handle}` : handle, () => {
                          setEdgeSource(handle);
                          setEdgeTarget((["flow-in", "ctx-in", "db-in"] as const)[index]!);
                        })}
                      </View>
                    ))}
                  </View>
                  {edgeSource === "flow-out" ? (
                    <View style={row}>
                      {(["", "pass", "fail", "content"] as const).map((value) => (
                        <View key={value}>
                          {button(
                            `${edgeCondition === value ? "✓ " : ""}${value || "Default"}`,
                            () => setEdgeCondition(value),
                          )}
                        </View>
                      ))}
                    </View>
                  ) : null}
                  {edgeCondition === "content" && edgeSource === "flow-out"
                    ? field("Output phrase", edgePhrase, setEdgePhrase)
                    : null}
                  {button("Add connection", () => {
                    if (!doc.nodes.some((node) => node.id === edgeText))
                      throw new Error("Choose a target node from the template");
                    let index = doc.lines.length + 1;
                    while (doc.lines.some((line) => line.id === `edge-${index}`)) index++;
                    change(
                      templateSchema.parse({
                        ...doc,
                        lines: [
                          ...doc.lines,
                          {
                            id: `edge-${index}`,
                            source: selected,
                            target: edgeText,
                            sourceHandle: edgeSource,
                            targetHandle: edgeTarget,
                            ...(edgeCondition && edgeSource === "flow-out"
                              ? {
                                  condition: {
                                    type: edgeCondition,
                                    label: edgeCondition === "content" ? edgePhrase : undefined,
                                  },
                                }
                              : {}),
                          },
                        ],
                      }),
                    );
                  })}
                  {doc.lines
                    .filter((edge) => edge.source === selected || edge.target === selected)
                    .map((edge) => (
                      <View key={edge.id}>
                        {button(`Remove ${edge.source} → ${edge.target}`, () =>
                          change({
                            ...doc,
                            lines: doc.lines.filter((item) => item.id !== edge.id),
                          }),
                        )}
                      </View>
                    ))}
                </>
              ) : null}
              <Text style={{ color, fontSize: 18, fontWeight: "600" }}>{tr("Start workflow")}</Text>
              <ModelPicker
                hostId={hostId}
                workspaceId={workspaceId}
                value={provider}
                setValue={setProvider}
                busy={busy}
              />
              {field("Workflow input", prompt, setPrompt, true)}
              {button(
                "Start saved template",
                async () => {
                  const created = await start({
                    id: doc.id,
                    workspaceId,
                    provider,
                    prompt,
                  });
                  setRunId(created.id);
                  await listings.refetch();
                },
                "primary",
                { success: "Workflow started" },
              )}
            </>
          )}
        </>
      ) : null}
    </ScrollView>
  );
  return (
    <View style={panelStyles.content}>
      {content}
      {notice && (
        <View pointerEvents="none" style={noticeStyle}>
          <Icon name="CircleCheck" size={16} color={theme.colors.statusSuccess} />
          <Text role="status" accessibilityLiveRegion="polite" style={{ color }}>
            {tr(notice.label)}
          </Text>
        </View>
      )}
    </View>
  );
}

const panelStyles = StyleSheet.create({
  content: { flex: 1, minHeight: 0 },
  notice: {
    position: "absolute",
    zIndex: 2,
    top: 12,
    right: 12,
    maxWidth: "90%",
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    padding: 10,
    borderWidth: 1,
    borderRadius: 8,
  },
});
