import { DEFAULT_OUTPUT_CONTRACT_TEXT, STAGE_LABELS } from "../shared/protocol.js";
import { createHash } from "node:crypto";
import { isFlowLine } from "./dag.js";
export const NODE_HANDLES = {
  parent: { inputs: ["flow-in", "ctx-in", "db-in"], outputs: ["flow-out", "ctx-out"] },
  agent: { inputs: ["flow-in", "ctx-in", "db-in"], outputs: ["flow-out", "ctx-out"] },
  task: { inputs: ["ctx-in"], outputs: ["ctx-out"] },
  resource: { inputs: ["ctx-in"], outputs: ["ctx-out"] },
  step: { inputs: ["flow-in", "ctx-in"], outputs: ["flow-out", "ctx-out"] },
  database: { inputs: [], outputs: ["db-out"] },
  start: { inputs: [], outputs: ["flow-out", "ctx-out"] },
  end: { inputs: ["flow-in", "ctx-in"], outputs: [] },
  pause: { inputs: ["flow-in"], outputs: ["flow-out"] },
  group: { inputs: ["flow-in", "ctx-in"], outputs: ["flow-out"] },
  subgraph: { inputs: ["flow-in"], outputs: ["flow-out"] },
  proxy: { inputs: ["flow-in", "ctx-in", "db-in"], outputs: ["flow-out", "ctx-out"] },
};
export const HANDLE_CHANNELS = {
  flow: { out: "flow-out", in: "flow-in" },
  ctx: { out: "ctx-out", in: "ctx-in" },
  db: { out: "db-out", in: "db-in" },
};
export function channelIn(channel) {
  return HANDLE_CHANNELS[channel].in;
}
export function channelOut(channel) {
  return HANDLE_CHANNELS[channel].out;
}
export function channelOfOut(handle) {
  if (handle === HANDLE_CHANNELS.flow.out) return "flow";
  if (handle === HANDLE_CHANNELS.ctx.out) return "ctx";
  if (handle === HANDLE_CHANNELS.db.out) return "db";
  return null;
}
export function channelOfIn(handle) {
  if (handle === HANDLE_CHANNELS.flow.in) return "flow";
  if (handle === HANDLE_CHANNELS.ctx.in) return "ctx";
  if (handle === HANDLE_CHANNELS.db.in) return "db";
  return null;
}
export const HANDLE_PAIRING = {
  [HANDLE_CHANNELS.flow.out]: HANDLE_CHANNELS.flow.in,
  [HANDLE_CHANNELS.ctx.out]: HANDLE_CHANNELS.ctx.in,
  [HANDLE_CHANNELS.db.out]: HANDLE_CHANNELS.db.in,
  [HANDLE_CHANNELS.flow.in]: HANDLE_CHANNELS.flow.in,
  [HANDLE_CHANNELS.ctx.in]: HANDLE_CHANNELS.ctx.in,
  [HANDLE_CHANNELS.db.in]: HANDLE_CHANNELS.db.in,
};
export function pairingTargetOf(sourceHandle) {
  return HANDLE_PAIRING[sourceHandle] ?? sourceHandle;
}
export const CONDITION_TYPES = ["pass", "fail", "content"];
export const NODE_KINDS = [
  "parent",
  "agent",
  "task",
  "resource",
  "step",
  "database",
  "start",
  "end",
  "pause",
  "group",
  "subgraph",
  "proxy",
];
export function makeNodeId() {
  return `node-${createHash("sha1")
    .update(Math.random().toString(36) + Date.now().toString(36))
    .digest("hex")
    .slice(0, 12)}`;
}
export function makeLineId() {
  return `line-${createHash("sha1")
    .update(Math.random().toString(36) + Date.now().toString(36))
    .digest("hex")
    .slice(0, 12)}`;
}
export function newRoleNode(kind, label, position = { x: 120, y: 80 }) {
  return {
    id: makeNodeId(),
    kind,
    position: { x: position.x, y: position.y },
    data: {
      label,
      systemPrompt: "",
      provider: "",
      model: "",
      reasoning: undefined,
      presetId: null,
      retryLimit: 3,
      reactLimit: null,
      inputSchema: "",
      outputSchema: kind === "agent" ? DEFAULT_OUTPUT_CONTRACT_TEXT : "",
      injectSystemPrompt: true,
      injectToolSections: true,
      promptFilePath: undefined,
      groupId: null,
    },
  };
}
export function newTaskNode(label, position = { x: 120, y: 80 }) {
  return {
    id: makeNodeId(),
    kind: "task",
    position: { x: position.x, y: position.y },
    data: { label, content: "" },
  };
}
export function newStepNode(label) {
  return {
    id: makeNodeId(),
    kind: "step",
    position: { x: 120, y: 80 },
    data: { label, content: "" },
  };
}
export function newDatabaseNode(dbType, label, position = { x: 120, y: 80 }) {
  return {
    id: makeNodeId(),
    kind: "database",
    position: { x: position.x, y: position.y },
    data: {
      label,
      description: "",
      dbType,
      dbKind: dbType === "local" ? "sqlite" : "mysql",
      localPath: dbType === "local" ? "" : undefined,
      conn:
        dbType === "server" ? { host: "", port: 3306, user: "", password: "", db: "" } : undefined,
      vectorSource: dbType === "local" ? "embedding" : undefined,
    },
  };
}
export function newStageNode(kind, mode, position = { x: 120, y: 80 }) {
  return {
    id: makeNodeId(),
    kind,
    position: { x: position.x, y: position.y },
    data: { label: stageLabel(kind, mode) },
  };
}
export function stageLabel(kind, mode) {
  return STAGE_LABELS[mode][kind];
}
export function newGroupNode(label, position = { x: 120, y: 80 }) {
  return {
    id: makeNodeId(),
    kind: "group",
    position: { x: position.x, y: position.y },
    data: {
      label,
      collabPrompt: "",
      memberIds: [],
      dynamic: false,
      maxMembers: 4,
      memberRolePrompt: "",
      size: { w: 360, h: 240 },
    },
  };
}
export function newSubgraphNode(label, mode, position = { x: 120, y: 80 }) {
  const start = newStageNode("start", mode, { x: 80, y: 120 });
  const end = newStageNode("end", mode, { x: 420, y: 120 });
  const line = newLine(start.id, end.id, channelOut("flow"), channelIn("flow"));
  return {
    id: makeNodeId(),
    kind: "subgraph",
    position: { x: position.x, y: position.y },
    data: {
      label,
      graph: { nodes: [start, end], lines: [line] },
    },
  };
}
export function newProxyNode(sourceId, position = { x: 120, y: 80 }) {
  return {
    id: makeNodeId(),
    kind: "proxy",
    position: { x: position.x, y: position.y },
    proxySourceId: sourceId,
  };
}
export function newLine(source, target, sourceHandle, targetHandle, condition) {
  return { id: makeLineId(), source, target, sourceHandle, targetHandle, condition };
}
export function entryNodes(flow) {
  return (flow.nodes ?? []).filter((n) => n.kind === "start");
}
export function flowOutEdges(flow, nodeId) {
  return (flow.lines ?? []).filter((l) => isFlowLine(l) && l.source === nodeId);
}
export function flowInEdges(flow, nodeId) {
  return (flow.lines ?? []).filter((l) => isFlowLine(l) && l.target === nodeId);
}
export function nodeParticipatesInFlow(flow, nodeId) {
  const lines = flow.lines ?? [];
  if (lines.some((l) => isFlowLine(l) && (l.source === nodeId || l.target === nodeId))) return true;
  return proxiesOf(flow, nodeId).some((p) =>
    lines.some((l) => isFlowLine(l) && (l.source === p.id || l.target === p.id)),
  );
}
export function nodeHasFlowIn(flow, nodeId) {
  const lines = flow.lines ?? [];
  const hasIn = (id) => lines.some((l) => isFlowLine(l) && l.target === id);
  if (hasIn(nodeId)) return true;
  return proxiesOf(flow, nodeId).some((p) => hasIn(p.id));
}
export function ctxInEdges(flow, nodeId) {
  const targets = new Set([nodeId, ...proxiesOf(flow, nodeId).map((node) => node.id)]);
  return (flow.lines ?? []).filter(
    (l) => targets.has(l.target) && l.targetHandle === channelIn("ctx"),
  );
}
export function dbInEdges(flow, nodeId) {
  const targets = new Set([nodeId, ...proxiesOf(flow, nodeId).map((node) => node.id)]);
  return (flow.lines ?? []).filter(
    (l) => targets.has(l.target) && l.targetHandle === channelIn("db"),
  );
}
export function autoContextSourceIds(flow, nodeId) {
  const sources = [];
  const emitted = new Set();
  const expanded = new Set();
  const queue = [];
  const enqueueIncoming = (id) => {
    for (const line of flowInEdges(flow, id)) queue.push(line.source);
  };
  enqueueIncoming(nodeId);
  for (const proxy of proxiesOf(flow, nodeId)) enqueueIncoming(proxy.id);
  while (queue.length > 0) {
    const sourceId = queue.shift();
    if (expanded.has(sourceId)) continue;
    expanded.add(sourceId);
    const source = nodeById(flow, sourceId);
    if (!source) continue;
    if (source.kind === "proxy") {
      const main = nodeById(flow, source.proxySourceId);
      if (main && (main.kind === "agent" || main.kind === "parent") && !emitted.has(main.id)) {
        emitted.add(main.id);
        sources.push(main.id);
      }
      continue;
    }
    if (source.kind === "agent" || source.kind === "parent" || source.kind === "start") {
      if (!emitted.has(source.id)) {
        emitted.add(source.id);
        sources.push(source.id);
      }
      continue;
    }
    if (source.kind === "pause" || source.kind === "step") enqueueIncoming(source.id);
  }
  return sources;
}
export function proceduralStepPromptsOf(flow, nodeId) {
  const out = [];
  const seen = new Set();
  const walk = (id) => {
    for (const line of flowInEdges(flow, id)) {
      if (seen.has(line.source)) continue;
      const source = nodeById(flow, line.source);
      if (!source) continue;
      if (source.kind === "step") {
        seen.add(source.id);
        walk(source.id);
        out.push({
          nodeId: source.id,
          label: source.data.label || source.id,
          content: String(source.data.content ?? "").trim(),
        });
      } else if (source.kind === "pause") {
        seen.add(source.id);
        walk(source.id);
      }
    }
  };
  walk(nodeId);
  return out.filter((item) => item.content);
}
export function downstreamFlowNodeIds(flow, nodeId) {
  return flowOutEdges(flow, nodeId).map((l) => l.target);
}
export function nodeById(flow, nodeId) {
  return (flow.nodes ?? []).find((n) => n.id === nodeId);
}
export function lineById(flow, lineId) {
  return (flow.lines ?? []).find((l) => l.id === lineId);
}
export function proxiesOf(flow, nodeId) {
  return (flow.nodes ?? []).filter((n) => n.kind === "proxy" && n.proxySourceId === nodeId);
}
export function memberGroupId(flow, nodeId) {
  const n = nodeById(flow, nodeId);
  return n && (n.kind === "parent" || n.kind === "agent") ? (n.data.groupId ?? null) : null;
}
export function isGroupMember(flow, nodeId) {
  return memberGroupId(flow, nodeId) !== null;
}
