import type { PluginScreenProps } from "@getpaseo/plugin/client";
import { useMemo, useState } from "react";
import { StyleSheet, Text, View } from "react-native";
import {
  orderedRolePhases,
  roleCompletion,
  type RolePhase,
  type RolePhaseRun,
  type RoleWorkflow,
} from "../shared/role-workflow.js";
import { displayedTaskStatus } from "../shared/progress.js";
import type { Graph, Run, Step } from "../shared/workflows.js";
import { useLabels } from "./labels.js";
import { WorkflowCanvas } from "./workflow-panel.js";

const style = StyleSheet.create({
  stack: { gap: 10 },
  heading: { fontSize: 16, fontWeight: "600" },
  banner: { borderWidth: 1, borderRadius: 8, padding: 14, gap: 8 },
  bar: { borderRadius: 6, height: 5, overflow: "hidden" },
  fill: { height: 5 },
});

export function RoleWorkflowRun({
  title,
  workflow,
  run,
  theme,
  step,
  runStatus,
}: {
  title: string;
  workflow: RoleWorkflow;
  run: Run;
  theme: PluginScreenProps["theme"];
  step?: Step;
  runStatus: Run["status"];
}) {
  const tr = useLabels();
  const { colors } = theme;
  const work = step?.roleWork;
  const [current, select] = useState<string>();
  const ordered = useMemo(() => orderedRolePhases(workflow), [workflow]);
  const phase = workflow.nodes.find(({ id }) => id === (current ?? work?.phaseId)) ?? ordered[0];
  const phaseRun = phase ? work?.phases[phase.id] : undefined;
  const progress = roleCompletion(workflow, work?.phases ?? {});
  const diagram = useMemo<Graph>(
    () => ({
      ...run.template,
      nodes: ordered.map((node, index) => ({
        id: node.id,
        kind: "task",
        position: node.position ?? { x: index * 250, y: 0 },
        data: { label: node.title },
      })),
      lines: workflow.edges.map(({ from, to }) => ({
        id: `${from}-to-${to}`,
        source: from,
        target: to,
        sourceHandle: "flow-out",
        targetHandle: "flow-in",
      })),
    }),
    [run.template, ordered, workflow.edges],
  );
  const drawnRun = useMemo<Run>(
    () => ({
      ...run,
      status: runStatus,
      steps: Object.fromEntries(
        ordered.map(({ id }) => [
          id,
          { status: work?.phases[id]?.status ?? "pending", attempt: 1 },
        ]),
      ),
      links: {},
      managed: undefined,
    }),
    [run, runStatus, work, ordered],
  );
  const { foreground, muted, heading, card } = useRoleStyles(colors);
  return (
    <View style={style.stack} testID="workflow-role-run">
      <View style={card}>
        <Text accessibilityRole="header" style={heading}>
          {title} · {tr("Role workflow")}
        </Text>
        <Text style={muted}>{tr("Read-only run snapshot")}</Text>
        <Text style={foreground}>
          {progress.completed} / {progress.total} {tr("Completed milestones")}
          {progress.percent == null ? "" : ` · ${progress.percent}%`}
        </Text>
        {progress.percent != null && <MilestoneBar percent={progress.percent} colors={colors} />}
      </View>
      <WorkflowCanvas
        graph={diagram}
        run={drawnRun}
        theme={theme}
        selected={phase?.id}
        select={select}
      />
      {phase && (
        <PhaseDetails phase={phase} phaseRun={phaseRun} colors={colors} runStatus={runStatus} />
      )}
    </View>
  );
}

type Colors = PluginScreenProps["theme"]["colors"];
function useRoleStyles(colors: Colors) {
  const foreground = useMemo(() => ({ color: colors.foreground }), [colors.foreground]);
  const muted = useMemo(() => ({ color: colors.foregroundMuted }), [colors.foregroundMuted]);
  const heading = useMemo(
    () => ({ ...style.heading, color: colors.foreground }),
    [colors.foreground],
  );
  const card = useMemo(
    () => ({ ...style.banner, borderColor: colors.border, backgroundColor: colors.surface1 }),
    [colors],
  );

  return { foreground, muted, heading, card };
}

function MilestoneBar({ percent, colors }: { percent: number; colors: Colors }) {
  const accessibilityValue = useMemo(() => ({ min: 0, max: 100, now: percent }), [percent]);
  const track = useMemo(
    () => ({ ...style.bar, backgroundColor: colors.surface2 }),
    [colors.surface2],
  );
  const fill = useMemo(
    () => ({ ...style.fill, width: `${percent}%` as const, backgroundColor: colors.accent }),
    [percent, colors.accent],
  );
  return (
    <View accessibilityRole="progressbar" accessibilityValue={accessibilityValue} style={track}>
      <View style={fill} />
    </View>
  );
}

function checklistStatus(status?: string) {
  if (status === "completed") return "complete";
  if (status === "in_progress") return "running";
  return "pending";
}

function PhaseDetails({
  phase,
  phaseRun,
  colors,
  runStatus,
}: {
  phase: RolePhase;
  phaseRun?: RolePhaseRun;
  colors: Colors;
  runStatus: Run["status"];
}) {
  const tr = useLabels();
  const { foreground, muted, heading, card } = useRoleStyles(colors);
  return (
    <View style={card}>
      <Text accessibilityRole="header" style={heading}>
        {phase.title}
      </Text>
      <Text style={muted}>{tr(displayedTaskStatus(phaseRun?.status ?? "pending", runStatus))}</Text>
      <Text style={heading}>Goal</Text>
      <Text selectable style={foreground}>
        {phase.goal}
      </Text>
      {phaseRun?.goal && (
        <Text style={muted}>
          {tr("Goal status")} ·{" "}
          {tr(
            ["complete", "completed"].includes(phaseRun.goal.status)
              ? "complete"
              : phaseRun.goal.status,
          )}
        </Text>
      )}
      {phase.kind === "tool" && (
        <Text style={foreground}>
          {tr("Tool")} · {[phase.tool.name, ...(phase.tool.alternatives ?? [])].join(" / ")}
        </Text>
      )}
      {!!phase.todos.length && (
        <View style={style.stack}>
          <Text style={heading}>{tr("Checklist")}</Text>
          {phase.todos.map(({ id, title }, i) => (
            <Text key={id} style={foreground}>
              {i + 1}. {title} ·{" "}
              {tr(checklistStatus(phaseRun?.todos?.find((item) => item.id === id)?.status))}
            </Text>
          ))}
        </View>
      )}
      {phaseRun?.marker && (
        <View style={style.stack}>
          <Text style={heading}>{tr("Completion marker")}</Text>
          <Text selectable style={foreground}>
            {phaseRun.marker.summary}
          </Text>
          <Text style={muted}>{new Date(phaseRun.marker.at).toLocaleString()}</Text>
        </View>
      )}
      {phaseRun?.error && (
        <Text selectable style={foreground}>
          {phaseRun.error}
        </Text>
      )}
    </View>
  );
}
