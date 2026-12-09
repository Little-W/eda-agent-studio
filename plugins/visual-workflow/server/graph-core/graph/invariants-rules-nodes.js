import { channelOfIn, channelOfOut } from "./model.js";
function nodeMapOf(flow) {
  return new Map((flow?.nodes ?? []).map((node) => [node.id, node]));
}
export function ruleGroupMembers(input, dag) {
  const { flow } = input;
  const byId = nodeMapOf(flow);
  const flowTouched = new Set();
  for (const edge of dag.edges) {
    flowTouched.add(edge.source);
    flowTouched.add(edge.target);
  }
  const issues = [];
  for (const node of flow?.nodes ?? []) {
    if (node.kind !== "group") continue;
    const label = node.data.label || node.id;
    const members = [...new Set(Array.isArray(node.data.memberIds) ? node.data.memberIds : [])];
    if (node.data.dynamic === true) {
      const max = Number(node.data.maxMembers ?? 4);
      if (!Number.isSafeInteger(max) || max < 1 || members.length > max) {
        issues.push({
          code: "groupMemberLimit",
          level: "error",
          nodeIds: [node.id],
          message: `Dynamic Team "${label}" requires a positive integer maxMembers and no more than that many members (members=${members.length}, maxMembers=${max})`,
          suggestion:
            "set a positive integer maxMembers, retain existing member identities, and queue additional tasks instead of creating members over the cap",
        });
      }
    }
    if (members.length === 0 && node.data.dynamic !== true) {
      issues.push({
        code: "groupNoMembers",
        level: "error",
        message: `Team "${label}" has no members`,
        nodeIds: [node.id],
        suggestion:
          "drop role nodes into the group, or delete the empty group card (dynamic teams may have no preset members)",
      });
    }
    const missing = members.filter((id) => !byId.has(id));
    if (missing.length > 0) {
      issues.push({
        code: "groupMemberMissing",
        level: "error",
        message: `Team "${label}" references members that do not exist: ${missing.join(", ")}`,
        nodeIds: [node.id, ...missing],
        suggestion:
          "remove the dangling member ids (their nodes were deleted) and pick the group members again",
      });
    }
    if (!flowTouched.has(node.id)) {
      issues.push({
        code: "groupNoFlow",
        level: "error",
        message: `Team "${label}" has no flow edge`,
        nodeIds: [node.id],
        suggestion:
          "connect a flow-in and a flow-out on the group card: the group card carries the flow gate, while members are wired by context edges only",
      });
    }
  }
  return issues;
}
export function ruleProxySource({ flow }) {
  const byId = nodeMapOf(flow);
  const issues = [];
  for (const node of flow?.nodes ?? []) {
    if (node.kind !== "proxy") continue;
    const sourceId = String(node.proxySourceId ?? "");
    const source = sourceId ? byId.get(sourceId) : undefined;
    if (!source) {
      issues.push({
        code: "proxySourceMissing",
        level: "error",
        message: `proxy node "${node.id}" references a source node that does not exist (${sourceId || "unset"})`,
        nodeIds: [node.id],
        suggestion: "delete this proxy node, or point it back to an existing role node",
      });
      continue;
    }
    if (source.kind !== "parent" && source.kind !== "agent") {
      issues.push({
        code: "proxySourceMissing",
        level: "error",
        message: `proxy node "${node.id}" references "${sourceId}", which is not a role node (${source.kind})`,
        nodeIds: [node.id, sourceId],
        suggestion: "a proxy node can only reference an agent or parent node",
      });
    }
  }
  return issues;
}
export function ruleDataNodeComplete({ flow }) {
  const issues = [];
  for (const node of flow?.nodes ?? []) {
    if (node.kind !== "database") continue;
    const db = node;
    const hasLocal = String(db.data?.localPath ?? "").trim().length > 0;
    const hasConn = !!db.data?.conn;
    if (hasLocal || hasConn) continue;
    issues.push({
      code: "dataNodeIncomplete",
      level: "error",
      message: `database node "${db.data?.label || db.id}" has neither a local file path nor server connection settings`,
      nodeIds: [db.id],
      suggestion:
        "complete the database configuration (a file path for the local type, connection settings for the server type); otherwise the run will fail",
    });
  }
  return issues;
}
export function ruleCtxSource({ flow }) {
  const byId = nodeMapOf(flow);
  const issues = [];
  for (const line of flow?.lines ?? []) {
    if (channelOfIn(line.targetHandle) !== "ctx") continue;
    const source = byId.get(line.source);
    if (!source) continue;
    const ok =
      source.kind === "agent" ||
      source.kind === "parent" ||
      source.kind === "proxy" ||
      source.kind === "task" ||
      source.kind === "step" ||
      source.kind === "resource" ||
      (source.kind === "start" && flow.mode === "mode2");
    if (ok) continue;
    issues.push({
      code: "ctxSourceInvalid",
      level: "error",
      message: `context-in edge source "${line.source}" (${source.kind}) cannot provide context`,
      nodeIds: [source.id, line.target],
      lineIds: [line.id],
      suggestion:
        "a context-in edge may come from an agent, parent, proxy, task, step or resource node",
    });
  }
  return issues;
}
export function ruleDbTarget({ flow }) {
  const byId = nodeMapOf(flow);
  const issues = [];
  for (const line of flow?.lines ?? []) {
    if (channelOfOut(line.sourceHandle) !== "db") continue;
    const target = byId.get(line.target);
    if (!target) continue;
    const isRoleNode =
      target.kind === "agent" || target.kind === "parent" || target.kind === "proxy";
    if (isRoleNode) continue;
    issues.push({
      code: "dbLineTargetInvalid",
      level: "error",
      message: `database-out edge target "${line.target}" (${target.kind}) is not a role node - database content is never injected into context; it reaches agents as retrieval/query tools instead`,
      nodeIds: [line.source, target.id],
      lineIds: [line.id],
      suggestion:
        "a database-out edge may only connect to the db-in point of a role node (agent / parent / proxy)",
    });
  }
  return issues;
}
export function ruleRoleNodeConfigured({ flow }) {
  const issues = [];
  for (const node of flow?.nodes ?? []) {
    if (node.kind !== "agent" && node.kind !== "parent") continue;
    const data = node.data;
    const label = data.label ?? node.id;
    const presetId = String(data.presetId ?? "").trim();
    if (!presetId) {
      issues.push({
        code: "roleNodeNoPreset",
        level: "warning",
        message: `role node "${label}" has no tool combo configured (empty presetId) - at run time it will have no tools at all`,
        nodeIds: [node.id],
        suggestion:
          "set presetId with update_node_data, taking it from wf_org_catalog combos[].id (a tool combo, recommended) or presets[].id (an official preset)",
      });
    }
    if (!String(data.systemPrompt ?? "").trim()) {
      issues.push({
        code: "roleNodeNoPrompt",
        level: "warning",
        message: `role node "${label}" has no System Prompt - the child agent would have no role or task description`,
        nodeIds: [node.id],
        suggestion:
          "set systemPrompt with update_node_data (state the child agent's role, task, deliverables and acceptance criteria)",
      });
    }
  }
  return issues;
}
export function ruleParentProxyFlowIn(input, dag) {
  const { flow } = input;
  const byId = nodeMapOf(flow);
  const issues = [];
  for (const node of flow?.nodes ?? []) {
    if (node.kind !== "proxy") continue;
    const source = byId.get(String(node.proxySourceId ?? ""));
    if (source?.kind !== "parent") continue;
    if ((dag.incoming.get(node.id) ?? []).length > 0) continue;
    const marker = node.data?.autoLayoutReference;
    if (
      marker &&
      (marker.endpoint === "source" || marker.endpoint === "target") &&
      byId.has(marker.originalId) &&
      (flow.lines ?? []).some(
        (edge) => edge.id === marker.edgeId && edge[marker.endpoint] === node.id,
      )
    )
      continue;
    issues.push({
      code: "parentProxyNoFlowIn",
      level: "warning",
      message: `the parent-agent proxy node "${node.id}" has no flow entry, so the flow will never drive it`,
      nodeIds: [node.id],
      suggestion:
        "connect the previous node's flow-out to this proxy node (a parent-agent unit only runs when driven by the flow)",
    });
  }
  return issues;
}
