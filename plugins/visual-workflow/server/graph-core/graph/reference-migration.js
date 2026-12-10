import { createHash } from "node:crypto";
import { autoContextSourceIds, proceduralStepPromptsOf } from "./model.js";
export function migrateReferenceEdges(document, mode = document.mode ?? "mode1") {
  if (document.meta?.dataPortsVersion === 1) return document;
  const flow = {
    ...document,
    mode,
    nodes: document.nodes ?? [],
    lines: [...(document.lines ?? [])],
  };
  const ids = new Set(flow.lines.map((line) => line.id));
  const pairs = new Set(
    flow.lines
      .filter(
        (line) =>
          (line.sourceHandle === "ctx-out" && line.targetHandle === "ctx-in") ||
          (line.sourcePort !== undefined && line.targetPort !== undefined),
      )
      .map((line) => `${line.source}\0${line.target}`),
  );
  const add = (source, target) => {
    if (source === target || pairs.has(`${source}\0${target}`)) return;
    const sourceNode = flow.nodes.find((node) => node.id === source);
    if (!sourceNode || !["agent", "parent", "step", "start"].includes(sourceNode.kind)) return;
    if (sourceNode.kind === "start" && mode !== "mode2") return;
    let id = `data-${createHash("sha256")
      .update(JSON.stringify([source, target]))
      .digest("hex")
      .slice(0, 16)}`;
    while (ids.has(id)) id += "-1";
    ids.add(id);
    pairs.add(`${source}\0${target}`);
    flow.lines.push({ id, source, target, sourceHandle: "ctx-out", targetHandle: "ctx-in" });
  };
  for (const node of flow.nodes) {
    if (node.kind !== "agent" && node.kind !== "parent") continue;
    for (const source of autoContextSourceIds(flow, node.id)) add(source, node.id);
    for (const step of proceduralStepPromptsOf(flow, node.id)) add(step.nodeId, node.id);
  }
  const nodes = flow.nodes.map((node) =>
    node.kind === "subgraph" && node.data?.graph
      ? { ...node, data: { ...node.data, graph: migrateReferenceEdges(node.data.graph, mode) } }
      : node,
  );
  const subgraphDataBridges = flow.nodes
    .filter((node) => node.kind === "subgraph")
    .map((node) => node.id);
  return {
    ...document,
    nodes,
    lines: flow.lines,
    meta: {
      ...(document.meta ?? {}),
      dataPortsVersion: 1,
      ...(subgraphDataBridges.length ? { subgraphDataBridges } : {}),
    },
  };
}
