import type { PluginScreenProps } from "@getpaseo/plugin/client";
import { HtmlFrame, type HtmlFrameHandle } from "@getpaseo/plugin/client/ui";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { StyleSheet, View } from "react-native";
import { frameMessage, workbenchChannel } from "../shared/dsh-workbench.js";
import { displayedTaskStatus, type Progress } from "../shared/progress.js";
import { runtimeNodeId } from "../shared/run-stages.js";
import type { Run } from "../shared/workflows.js";
import { useWorkbenchFrameDocument } from "./workbench-frame-document.js";
import { useLabels } from "./labels.js";
import { RoutingWorkers } from "./routing-worker.js";

function canvasStatus(status: string) {
  switch (status) {
    case "complete":
      return "ok";
    case "failed":
      return "fail";
    case "dispatching":
      return "running";
    default:
      return status;
  }
}

function previewStates(run: Run, progress: Progress) {
  const stages = new Map(progress.stages.map((stage) => [stage.id, stage]));
  const runStatus = progress.status === "not_started" ? run.status : progress.status;
  return Object.fromEntries(
    run.template.nodes.map((node) => {
      const id = runtimeNodeId(node, run);
      const stage = stages.get(id);
      const status = displayedTaskStatus(
        stage?.status ?? run.steps[id]?.status ?? "pending",
        runStatus,
        stage?.attention,
        Boolean(progress.attention),
      );
      return [node.id, { label: stage?.label, status: canvasStatus(status) }];
    }),
  );
}

const styles = StyleSheet.create({
  frame: { height: 460, minWidth: 0, borderRadius: 8, borderWidth: 1, overflow: "hidden" },
});

export function WorkflowRunCanvas({
  run,
  progress,
  theme,
  selected,
  select,
}: {
  run: Run;
  progress: Progress;
  theme: PluginScreenProps["theme"];
  selected?: string;
  select: (id: string) => void;
}) {
  const tr = useLabels();
  const language = tr("Workflows") === "工作流" ? "zh" : "en";
  const [ready, setReady] = useState(false);
  const frame = useRef<HtmlFrameHandle>(null);
  const post = useCallback((type: string, data: object) => {
    frame.current?.postMessage({ channel: workbenchChannel, type, ...data });
  }, []);
  const routing = useMemo(() => new RoutingWorkers(post), [post]);
  useEffect(() => {
    routing.prime();
    return () => routing.close();
  }, [routing]);
  const snapshot = useMemo(() => ({ ...run.template, id: run.id }), [run.id, run.template]);
  const nodeStates = useMemo(() => previewStates(run, progress), [run, progress]);
  const nodeIds = useMemo(() => new Set(snapshot.nodes.map(({ id }) => id)), [snapshot.nodes]);
  const { colors } = theme;
  const html = useWorkbenchFrameDocument(colors);
  const style = useMemo(
    () => [styles.frame, { borderColor: colors.border, backgroundColor: colors.surface0 }],
    [colors.border, colors.surface0],
  );
  useEffect(() => {
    if (!ready) return;
    const fontFamily = getComputedStyle(document.documentElement)
      .getPropertyValue("--paseo-ui-font")
      .trim();
    post("runCanvas", { graph: snapshot, nodeStates, selected, colors, language, fontFamily });
  }, [colors, language, nodeStates, post, ready, selected, snapshot]);
  const onMessage = useCallback(
    (message: unknown) => {
      if (
        !message ||
        typeof message !== "object" ||
        !("channel" in message) ||
        message.channel !== workbenchChannel
      ) {
        return;
      }
      const result = frameMessage.safeParse(message);
      if (!result.success) return;
      const data = result.data;
      if (data.type === "ready") setReady(true);
      if (data.type === "route") routing.route(data);
      if (data.type === "stopRoute") routing.stop(data.workerId);
      if (data.type === "previewNodeSelect" && nodeIds.has(data.nodeId)) select(data.nodeId);
    },
    [nodeIds, routing, select],
  );
  return (
    <View style={style}>
      <HtmlFrame
        ref={frame}
        fill
        scrollEnabled={false}
        html={html}
        onMessage={onMessage}
        testID="workflow-run-canvas"
      />
    </View>
  );
}
