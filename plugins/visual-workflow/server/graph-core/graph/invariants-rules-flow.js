import { channelOut } from "./model.js";
import { buildExecutionFlowDag, detectCycleNodes, flowAliasIds, reachableFlowIds } from "./dag.js";
import { feedbackFlowView } from "./feedback.js";
const UNIT_KINDS = ["agent", "parent", "group", "subgraph"];
function isUnit(node) {
  return !!node && UNIT_KINDS.includes(node.kind);
}
function nodeMapOf(flow) {
  return new Map((flow?.nodes ?? []).map((node) => [node.id, node]));
}
export function ruleStartRequired({ flow }) {
  const starts = (flow?.nodes ?? []).filter((node) => node.kind === "start");
  if (starts.length === 1) return [];
  return [
    {
      code: "startRequired",
      level: "error",
      message:
        starts.length === 0
          ? "missing the start/input node"
          : `there must be exactly one start/input node (currently ${starts.length})`,
      nodeIds: starts.map((node) => node.id),
      suggestion: "keep exactly one start/input node as the single flow entry",
    },
  ];
}
export function ruleStartFlowOut(input, _dag) {
  const { flow } = input;
  const dag = buildExecutionFlowDag(flow?.nodes, flow?.lines);
  const byId = nodeMapOf(flow);
  const issues = [];
  for (const node of flow?.nodes ?? []) {
    if (node.kind !== "start") continue;
    const targets = dag.adjacency.get(node.id) ?? [];
    if (targets.length === 0) {
      issues.push({
        code: "startNoFlowOut",
        level: "error",
        message: "the start/input node has no flow-out edge, so the flow cannot begin",
        nodeIds: [node.id],
        suggestion:
          "connect the start/input node's flow-out to the first executable node (agent / parent / Team)",
      });
      continue;
    }
    const bad = targets.filter((id) => !isUnit(byId.get(id)));
    if (bad.length > 0) {
      issues.push({
        code: "startNoFlowOut",
        level: "error",
        message: `the start/input node's flow-out points at non-executable nodes: ${bad.join(", ")}`,
        nodeIds: [node.id, ...bad],
        suggestion:
          "a flow edge may only target an executable node (agent / parent / Team); wire data nodes with context or database edges",
      });
    }
  }
  return issues;
}
export function ruleEndRequired({ flow }) {
  const ends = (flow?.nodes ?? []).filter((node) => node.kind === "end");
  if (ends.length > 0) return [];
  return [
    {
      code: "endRequired",
      level: "error",
      message: "missing the end/output node",
      nodeIds: [],
      suggestion:
        "add at least one end/output node; multiple end nodes are allowed when branches close separately",
    },
  ];
}
export function ruleEndFlowIn(input, dag) {
  const { flow } = input;
  const byId = nodeMapOf(flow);
  const issues = [];
  const executableSource = (id) => {
    const source = byId.get(id);
    if (!source) return false;
    if (source.kind === "proxy") return isUnit(byId.get(source.proxySourceId));
    return (
      isUnit(source) || (flow.mode !== "mode2" && source.kind === "pause") || source.kind === "step"
    );
  };
  for (const node of flow?.nodes ?? []) {
    if (node.kind !== "end") continue;
    const sources = dag.incoming.get(node.id) ?? [];
    if (sources.length === 0) {
      issues.push({
        code: "endNoFlowIn",
        level: "error",
        message: "the end/output node has no flow-in edge, so the flow cannot close",
        nodeIds: [node.id],
        suggestion: "connect the last executable node's flow-out to the end/output node",
      });
      continue;
    }
    const bad = sources.filter((id) => !executableSource(id));
    if (bad.length > 0) {
      issues.push({
        code: "endNoFlowIn",
        level: "error",
        message: `the end/output node's flow-in comes from non-executable nodes: ${bad.join(", ")}`,
        nodeIds: [node.id, ...bad],
        suggestion:
          "connect an executable node, a step, or a mode1 pause gate to the end; a proxy is accepted when its source is executable",
      });
    }
  }
  return issues;
}
export function ruleOrphanNode({ flow }) {
  const connected = new Set();
  for (const line of flow?.lines ?? []) {
    connected.add(line.source);
    connected.add(line.target);
  }
  for (const [alias, main] of flowAliasIds(flow?.nodes)) {
    if (connected.has(alias)) connected.add(main);
  }
  for (const group of flow?.nodes ?? []) {
    if (group.kind !== "group" || !connected.has(group.id)) continue;
    for (const id of group.data?.memberIds ?? []) connected.add(id);
  }
  return (flow?.nodes ?? [])
    .filter((node) => !connected.has(node.id))
    .map((node) => ({
      code: "orphanNode",
      level: "error",
      message: `node "${node.id}" is neither wired into the flow nor connected by context/database edges (dangling node)`,
      nodeIds: [node.id],
      suggestion: "delete this node, or wire it in with a flow, context or database edge",
    }));
}
export function ruleConditionPair({ flow }) {
  const groups = new Map();
  const aliases = flowAliasIds(flow?.nodes);
  for (const line of flow?.lines ?? []) {
    const type = line.condition?.type;
    if (!type || type === "content") continue;
    if (line.sourceHandle !== channelOut("flow")) continue;
    const key = `${aliases.get(line.source) ?? line.source}|${line.sourceHandle}`;
    const group = groups.get(key) ?? { pass: [], fail: [], ids: [] };
    if (type === "pass") group.pass.push(line.target);
    else group.fail.push(line.target);
    group.ids.push(line.id);
    groups.set(key, group);
  }
  const issues = [];
  for (const [key, group] of groups) {
    const [source] = key.split("|");
    if (group.pass.length > 0 && group.fail.length === 0) {
      issues.push({
        code: "conditionMissingOpposite",
        level: "warning",
        message: `node "${source}" only has a pass branch and lacks a fail branch`,
        nodeIds: [source],
        lineIds: group.ids,
        suggestion: "add the fail conditional edge, otherwise the failure path has nowhere to go",
      });
    } else if (group.fail.length > 0 && group.pass.length === 0) {
      issues.push({
        code: "conditionMissingOpposite",
        level: "warning",
        message: `node "${source}" only has a fail branch and lacks a pass branch`,
        nodeIds: [source],
        lineIds: group.ids,
        suggestion: "add the pass conditional edge, otherwise the success path has nowhere to go",
      });
    }
  }
  return issues;
}
export function ruleFlowCycle(input, _dag, _cycleNodes) {
  const { dag } = feedbackFlowView(input.flow);
  const cycleNodes = detectCycleNodes(dag);
  const multi = [...cycleNodes].filter((id) => {
    const out = dag.adjacency.get(id) ?? [];
    return out.some((next) => next !== id && cycleNodes.has(next));
  });
  if (multi.length === 0) return [];
  return [
    {
      code: "flowCycle",
      level: "error",
      message: `the forward flow contains a cycle among nodes: ${multi.join(", ")}`,
      nodeIds: multi,
      lineIds: dag.edges
        .filter((edge) => cycleNodes.has(edge.source) && cycleNodes.has(edge.target))
        .map((edge) => edge.id),
      suggestion:
        'keep forward dependencies acyclic. A review return must use condition.type="fail", target the same ancestor agent with a finite non-negative retryLimit, and have a separate pass path reaching an end. Arbitrary pass/content conditions do not break a cycle. Review retries are counted across successful implementation turns and preserved on resume.',
    },
  ];
}
export function ruleReachability(input, _dag) {
  const dag = buildExecutionFlowDag(input.flow?.nodes, input.flow?.lines);
  const starts = (input.flow?.nodes ?? [])
    .filter((node) => node.kind === "start")
    .map((node) => node.id);
  const visited = reachableFlowIds(dag, starts);
  const issues = [];
  for (const node of input.flow?.nodes ?? []) {
    const hasIncoming = (dag.incoming.get(node.id) ?? []).length > 0;
    if (node.kind === "start" || !hasIncoming) continue;
    if (visited.has(node.id)) continue;
    issues.push({
      code: "unreachableFromStart",
      level: "error",
      message: `node "${node.id}" has a flow-in edge but is unreachable from the start node (island segment)`,
      nodeIds: [node.id],
      suggestion:
        "read the saved target and inspect this node and its upstream flow sources; reconnect the intended predecessor in the same atomic patch. ctx/db edges do not make a node flow-reachable. A proxy is an alias of its role, not an extra execution unit; do not duplicate or delete roles just to silence this check",
    });
  }
  return issues;
}
export function ruleCannotReachEnd(input, _dag) {
  const dag = buildExecutionFlowDag(input.flow?.nodes, input.flow?.lines);
  const issues = [];
  for (const node of input.flow?.nodes ?? []) {
    if (node.kind === "end") continue;
    const hasIncoming = (dag.incoming.get(node.id) ?? []).length > 0;
    const hasOutgoing = (dag.adjacency.get(node.id) ?? []).length > 0;
    if (!hasIncoming || hasOutgoing) continue;
    issues.push({
      code: "cannotReachEnd",
      level: "warning",
      message: `node "${node.id}" has a flow-in but no flow-out, so the flow dead-ends here`,
      nodeIds: [node.id],
      suggestion:
        "add a flow-out edge onwards (or straight to the end node); if this really is the end, convert it into the end node",
    });
  }
  return issues;
}
export function ruleStageDirection({ flow }, dag) {
  const issues = [];
  for (const node of flow?.nodes ?? []) {
    if (node.kind === "pause") {
      const hasIncoming = (dag.incoming.get(node.id) ?? []).length > 0;
      const hasOutgoing = (dag.adjacency.get(node.id) ?? []).length > 0;
      if (!hasIncoming || !hasOutgoing) {
        issues.push({
          code: "pauseNodeDangling",
          level: "error",
          message: `pause node "${node.id}" ${!hasIncoming ? "is missing its flow-in" : "is missing its flow-out"}`,
          nodeIds: [node.id],
          suggestion:
            "a pause node needs both a flow-in and a flow-out (it is a flow gate: both ends must be wired)",
        });
      }
      continue;
    }
    if (node.kind === "start" && (dag.incoming.get(node.id) ?? []).length > 0) {
      issues.push({
        code: "startHasFlowIn",
        level: "error",
        message: "the start/input node has a flow-in edge (direction violation)",
        nodeIds: [node.id],
        suggestion:
          "delete the flow edge pointing back into the start/input node - it can only be the flow origin",
      });
      continue;
    }
    if (node.kind === "end" && (dag.adjacency.get(node.id) ?? []).length > 0) {
      issues.push({
        code: "endHasFlowOut",
        level: "error",
        message: "the end/output node has a flow-out edge (direction violation)",
        nodeIds: [node.id],
        suggestion:
          "delete the flow edge leaving the end/output node - it can only be the flow terminus",
      });
    }
  }
  return issues;
}
