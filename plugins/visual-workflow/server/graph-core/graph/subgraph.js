import { isFlowLine } from "./dag.js";
import { channelIn, channelOut } from "./model.js";
import { migrateReferenceEdges } from "./reference-migration.js";
const FLOW_OUT = channelOut("flow");
const FLOW_IN = channelIn("flow");
function bridgePorts(incoming, ...outgoing) {
  const last = outgoing.at(-1);
  if (incoming.sourcePort === undefined || last.targetPort === undefined)
    return { sourcePort: undefined, targetPort: undefined };
  let port = incoming.targetPort;
  for (const edge of outgoing) {
    if (port !== edge.sourcePort) return null;
    port = edge.targetPort;
  }
  return { sourcePort: incoming.sourcePort, targetPort: last.targetPort };
}
export function subgraphChildIdPrefix(subgraphId) {
  return `${subgraphId}__`;
}
export function flattenSubgraphs(flow) {
  if (!flow.nodes.some((node) => node.kind === "subgraph")) return flow;
  const nodes = [];
  let lines = [...flow.lines];
  const bridgeOwners = new Map();
  const bridgeSubgraphs = new Set(flow.meta?.subgraphDataBridges ?? []);
  for (const node of flow.nodes) {
    if (node.kind !== "subgraph") {
      nodes.push(node);
      continue;
    }
    const graph = node.data.graph;
    const innerNodes = Array.isArray(graph?.nodes) ? graph.nodes : [];
    const innerLines = Array.isArray(graph?.lines) ? graph.lines : [];
    const prefix = subgraphChildIdPrefix(node.id);
    const idMap = new Map(innerNodes.map((inner) => [inner.id, `${prefix}${inner.id}`]));
    const startIds = new Set(
      innerNodes.filter((inner) => inner.kind === "start").map((inner) => inner.id),
    );
    const endIds = new Set(
      innerNodes.filter((inner) => inner.kind === "end").map((inner) => inner.id),
    );
    const incoming = lines.filter((line) => line.target === node.id && isFlowLine(line));
    const outgoing = lines.filter((line) => line.source === node.id && isFlowLine(line));
    lines = lines.filter((line) => line.source !== node.id && line.target !== node.id);
    for (const inner of innerNodes) {
      if (inner.kind === "subgraph" || inner.kind === "start" || inner.kind === "end") continue;
      const copy = structuredClone(inner);
      copy.id = idMap.get(inner.id) ?? inner.id;
      if (bridgeSubgraphs.has(node.id)) bridgeOwners.set(copy.id, node.id);
      const data = copy.data;
      if ((inner.kind === "parent" || inner.kind === "agent") && typeof data.groupId === "string") {
        data.groupId = idMap.get(data.groupId) ?? data.groupId;
      }
      if (inner.kind === "group") {
        data.memberIds = (Array.isArray(data.memberIds) ? data.memberIds : []).map(
          (id) => idMap.get(String(id)) ?? String(id),
        );
      }
      if (inner.kind === "proxy") {
        const proxy = copy;
        proxy.proxySourceId = idMap.get(proxy.proxySourceId ?? "") ?? proxy.proxySourceId;
      }
      nodes.push(copy);
    }
    for (const inner of innerLines) {
      const source = idMap.get(inner.source);
      const target = idMap.get(inner.target);
      if (!source || !target || startIds.has(inner.source) || endIds.has(inner.target)) continue;
      lines.push({ ...inner, id: `${prefix}${inner.id}`, source, target });
    }
    const bodyIds = new Set(
      innerNodes
        .filter(
          (inner) => inner.kind !== "start" && inner.kind !== "end" && inner.kind !== "subgraph",
        )
        .map((inner) => inner.id),
    );
    const startOut = innerLines.filter(
      (line) => startIds.has(line.source) && isFlowLine(line) && bodyIds.has(line.target),
    );
    const endIn = innerLines.filter(
      (line) => endIds.has(line.target) && isFlowLine(line) && bodyIds.has(line.source),
    );
    const direct = innerLines.filter(
      (line) => startIds.has(line.source) && endIds.has(line.target) && isFlowLine(line),
    );
    for (const incomingLine of incoming) {
      if (startOut.length === 0) {
        for (const outgoingLine of outgoing) {
          const via = direct.filter((line) => line.sourcePort !== undefined);
          const directPorts = via.length
            ? via.map((line) => bridgePorts(incomingLine, line, outgoingLine))
            : [{ sourcePort: undefined, targetPort: undefined }];
          for (const [index, ports] of directPorts.entries()) {
            if (!ports) continue;
            lines.push({
              ...incomingLine,
              ...ports,
              id: `${prefix}${incomingLine.id}__direct__${outgoingLine.id}${index ? `__${index}` : ""}`,
              target: outgoingLine.target,
              sourceHandle: FLOW_OUT,
              targetHandle: FLOW_IN,
              condition: incomingLine.condition ?? outgoingLine.condition,
            });
          }
        }
        continue;
      }
      for (const internal of startOut) {
        const target = idMap.get(internal.target);
        const ports = bridgePorts(incomingLine, internal);
        if (!target || !ports) continue;
        lines.push({
          ...incomingLine,
          ...ports,
          id: `${prefix}${incomingLine.id}__${internal.id}`,
          target,
          sourceHandle: FLOW_OUT,
          targetHandle: FLOW_IN,
          condition: incomingLine.condition ?? internal.condition,
        });
      }
    }
    for (const outgoingLine of outgoing) {
      for (const internal of endIn) {
        const source = idMap.get(internal.source);
        const ports = bridgePorts(internal, outgoingLine);
        if (!source || !ports) continue;
        lines.push({
          ...outgoingLine,
          ...ports,
          id: `${prefix}${internal.id}__${outgoingLine.id}`,
          source,
          sourceHandle: FLOW_OUT,
          targetHandle: FLOW_IN,
          condition: outgoingLine.condition ?? internal.condition,
        });
      }
    }
  }
  const expanded = { ...flow, nodes, lines };
  if (bridgeOwners.size === 0) return expanded;
  const candidates = migrateReferenceEdges({
    ...expanded,
    meta: { ...(expanded.meta ?? {}), dataPortsVersion: 0 },
  }).lines.slice(lines.length);
  return {
    ...expanded,
    lines: [
      ...lines,
      ...candidates.filter((line) => {
        const sourceOwner = bridgeOwners.get(line.source);
        const targetOwner = bridgeOwners.get(line.target);
        return (sourceOwner || targetOwner) && sourceOwner !== targetOwner;
      }),
    ],
  };
}
