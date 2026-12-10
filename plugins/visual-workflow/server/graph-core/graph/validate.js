import {
  NODE_HANDLES,
  channelIn,
  channelOut,
  pairingTargetOf,
  CONDITION_TYPES,
  NODE_KINDS,
  stageLabel,
} from "./model.js";
export function connectionProblem(nodes, line) {
  if (!line || !line.source || !line.target) {
    return { valid: false, code: "invalidConnection", message: "edge is missing an endpoint" };
  }
  if (line.source === line.target) {
    return { valid: false, code: "selfLoop", message: "self-loops are not allowed" };
  }
  const source = nodes.find((n) => n.id === line.source);
  const target = nodes.find((n) => n.id === line.target);
  if (!source || !target) {
    return { valid: false, code: "invalidNode", message: "the edge endpoint node does not exist" };
  }
  const sourceDef = NODE_HANDLES[source.kind];
  const targetDef = NODE_HANDLES[target.kind];
  if (!sourceDef.outputs.includes(line.sourceHandle)) {
    return {
      valid: false,
      code: "invalidHandle",
      message: `node ${source.kind} (${line.source}) has no output port ${line.sourceHandle}`,
    };
  }
  if (!targetDef.inputs.includes(line.targetHandle)) {
    return {
      valid: false,
      code: "invalidHandle",
      message: `node ${target.kind} (${line.target}) has no input port ${line.targetHandle}`,
    };
  }
  const expectedTarget = pairingTargetOf(line.sourceHandle);
  if (line.targetHandle !== expectedTarget) {
    return {
      valid: false,
      code: "handleMismatch",
      message: `${line.sourceHandle} can only connect ${expectedTarget}`,
    };
  }
  if (line.condition && line.sourceHandle !== channelOut("flow")) {
    return {
      valid: false,
      code: "conditionOnNonFlow",
      message: "conditional edges are supported on flow-out -> flow-in only",
    };
  }
  return { valid: true, code: "ok", message: "" };
}
export function validateFlow(flow, options = {}) {
  const depth = options.depth ?? 0;
  const issues = [];
  const nodes = Array.isArray(flow.nodes) ? flow.nodes : [];
  const lines = Array.isArray(flow.lines) ? flow.lines : [];
  const mode = flow.mode === "mode2" ? "mode2" : "mode1";
  const seen = new Set();
  const nodeMap = new Map();
  for (const node of nodes) {
    if (!node || !node.id) {
      issues.push({ code: "badNode", message: `invalid node: ${JSON.stringify(node)}` });
      continue;
    }
    if (!NODE_KINDS.includes(node.kind)) {
      issues.push({
        code: "badNode",
        message: `node ${node.id} has an invalid kind: ${String(node.kind)}`,
      });
      continue;
    }
    if (seen.has(node.id))
      issues.push({ code: "dupNode", message: `duplicate node id: ${node.id}`, id: node.id });
    seen.add(node.id);
    nodeMap.set(node.id, node);
    if (node.kind === "start" || node.kind === "end" || node.kind === "pause") {
      const expected = stageLabel(node.kind, mode);
      if (node.data.label !== expected) {
        issues.push({
          code: "stageLabelLocked",
          message: `stage node ${node.id} has its label locked to "${expected}"`,
          id: node.id,
        });
      }
    }
    if (node.kind === "proxy") {
      if (!node.proxySourceId) {
        issues.push({
          code: "proxySourceMissing",
          message: `proxy node ${node.id} is missing its source node reference`,
          id: node.id,
        });
      }
    }
    if (
      (node.kind === "parent" || node.kind === "agent") &&
      typeof node.data.retryLimit === "number"
    ) {
      if (!Number.isFinite(node.data.retryLimit) || node.data.retryLimit < 0) {
        issues.push({
          code: "badRetryLimit",
          message: `node ${node.id} has an invalid retryLimit`,
          id: node.id,
        });
      }
    }
  }
  for (const node of nodes) {
    if (node.kind !== "proxy" || !node.proxySourceId) continue;
    const source = nodeMap.get(node.proxySourceId);
    if (!source) {
      issues.push({
        code: "proxySourceMissing",
        message: `proxy node ${node.id} references a source node ${node.proxySourceId} that does not exist`,
        id: node.id,
      });
      continue;
    }
    if (source.kind !== "parent" && source.kind !== "agent") {
      issues.push({
        code: "proxySourceKind",
        message: `proxy node ${node.id} can only reference a role node (currently ${source.kind})`,
        id: node.id,
      });
    }
  }
  const lineKeys = new Set();
  for (const line of lines) {
    const problem = connectionProblem(nodes, line);
    if (!problem.valid) {
      issues.push({
        code: problem.code,
        message: `${problem.message}（${line.source} → ${line.target}）`,
        id: line.id,
      });
      continue;
    }
    const key = JSON.stringify([
      line.source,
      line.target,
      line.sourceHandle,
      line.targetHandle,
      line.sourcePort,
      line.targetPort,
    ]);
    if (lineKeys.has(key)) {
      issues.push({
        code: "dupEdge",
        message: `duplicate edge: ${line.source} -> ${line.target}`,
        id: line.id,
      });
    }
    lineKeys.add(key);
    if (line.condition) {
      if (!CONDITION_TYPES.includes(line.condition.type)) {
        issues.push({
          code: "badCondition",
          message: `invalid condition type: ${String(line.condition.type)}`,
          id: line.id,
        });
      }
      if (line.condition.type === "content" && !(line.condition.label ?? "").trim()) {
        issues.push({
          code: "contentLabelRequired",
          message: "a content condition must carry its content value",
          id: line.id,
        });
      }
    }
    const source = nodeMap.get(line.source);
    const target = nodeMap.get(line.target);
    const sourceInGroup =
      source &&
      (source.kind === "parent" || source.kind === "agent") &&
      Boolean(source.data.groupId);
    const targetInGroup =
      target &&
      (target.kind === "parent" || target.kind === "agent") &&
      Boolean(target.data.groupId);
    if (sourceInGroup && line.sourceHandle === channelOut("flow")) {
      issues.push({
        code: "groupMemberFlowHandle",
        message: `Team member ${line.source} only has context ports, no flow-out`,
        id: line.id,
      });
    }
    if (targetInGroup && line.targetHandle === channelIn("flow")) {
      issues.push({
        code: "groupMemberFlowHandle",
        message: `Team member ${line.target} only has context ports, no flow-in`,
        id: line.id,
      });
    }
    if (mode === "mode1") {
      if (source && source.kind === "start" && line.sourceHandle === channelOut("ctx")) {
        issues.push({
          code: "mode1StartCtxOut",
          message: "a mode1 start node has no context-out (only the mode2 input node provides one)",
          id: line.id,
        });
      }
      if (target && target.kind === "end" && line.targetHandle === channelIn("ctx")) {
        issues.push({
          code: "mode1EndCtxIn",
          message: "a mode1 end node has no context-in (only the mode2 output node provides one)",
          id: line.id,
        });
      }
    }
  }
  for (const node of nodes) {
    if (node.kind !== "subgraph") continue;
    const subgraph = node;
    if (depth >= 1) {
      issues.push({
        code: "nestedSubgraph",
        message: `subgraph ${node.id} contains another subgraph; nested subgraphs are not supported yet`,
        id: node.id,
      });
      continue;
    }
    const graph = subgraph.data?.graph;
    if (!graph || !Array.isArray(graph.nodes) || !Array.isArray(graph.lines)) {
      issues.push({
        code: "subgraphGraphMissing",
        message: `subgraph ${node.id} has no inline graph (nodes/lines)`,
        id: node.id,
      });
      continue;
    }
    const innerStart = graph.nodes.filter((inner) => inner.kind === "start");
    const innerEnd = graph.nodes.filter((inner) => inner.kind === "end");
    if (innerStart.length !== 1) {
      issues.push({
        code: "subgraphStartRequired",
        message: `subgraph ${node.id} must contain exactly one start node (currently ${innerStart.length})`,
        id: node.id,
      });
    }
    if (innerEnd.length === 0) {
      issues.push({
        code: "subgraphEndRequired",
        message: `subgraph ${node.id} must contain at least one end node`,
        id: node.id,
      });
    }
    if (graph.nodes.some((inner) => inner.kind === "parent")) {
      issues.push({
        code: "subgraphParentNotAllowed",
        message: `subgraph ${node.id} cannot contain a parent-agent node; the parent is the global orchestrator`,
        id: node.id,
      });
    }
    const nested = validateFlow(
      { nodes: graph.nodes, lines: graph.lines, mode },
      { depth: depth + 1 },
    );
    for (const issue of nested.issues) {
      issues.push({
        ...issue,
        code: `subgraph_${issue.code}`,
        message: `subgraph ${node.id}: ${issue.message}`,
        id: node.id,
      });
    }
  }
  const starts = nodes.filter((n) => n.kind === "start");
  if (starts.length > 1)
    issues.push({
      code: "startUnique",
      message: `there must be exactly one start/input node (currently ${starts.length})`,
    });
  if (mode === "mode2" && nodes.some((n) => n.kind === "pause")) {
    issues.push({ code: "pauseMode2", message: "a mode2 workflow does not allow pause nodes" });
  }
  const parents = nodes.filter((n) => n.kind === "parent");
  if (parents.length > 1)
    issues.push({
      code: "parentUnique",
      message: `at most one parent-agent node is allowed (currently ${parents.length})`,
    });
  if (mode === "mode2" && parents.length === 0) {
    issues.push({
      code: "parentRequiredMode2",
      message: "a mode2 workflow must contain a parent-agent node",
    });
  }
  const groupIds = new Set(nodes.filter((n) => n.kind === "group").map((n) => n.id));
  for (const node of nodes) {
    if (
      (node.kind === "parent" || node.kind === "agent") &&
      node.data.groupId &&
      !groupIds.has(node.data.groupId)
    ) {
      issues.push({
        code: "groupGhost",
        message: `node ${node.id} declares membership in Team ${node.data.groupId}, but that group does not exist`,
        id: node.id,
      });
    }
  }
  for (const node of nodes) {
    if (node.kind !== "group") continue;
    for (const mid of node.data.memberIds ?? []) {
      const m = nodeMap.get(mid);
      if (!m) {
        issues.push({
          code: "groupMemberMissing",
          message: `Team ${node.id} references a member ${mid} that does not exist`,
          id: node.id,
        });
        continue;
      }
      if (m.kind !== "parent" && m.kind !== "agent") {
        issues.push({
          code: "groupMemberKind",
          message: `Team ${node.id} member ${mid} must be a role node`,
          id: node.id,
        });
      }
    }
    for (const m of nodes) {
      if (
        (m.kind === "parent" || m.kind === "agent") &&
        m.data.groupId === node.id &&
        !(node.data.memberIds ?? []).includes(m.id)
      ) {
        issues.push({
          code: "groupMemberMismatch",
          message: `node ${m.id} declares membership in Team ${node.id}, but the group does not list it as a member`,
          id: m.id,
        });
      }
    }
  }
  return { ok: issues.length === 0, issues };
}
