import { createHash, randomUUID } from "node:crypto";
import type { Edge, Node, Run, Step } from "../shared/workflows.js";
import { isDynamicTeam, label, type Plan } from "./graphs.js";

type Managed = NonNullable<Run["managed"]>;
type Group = Managed["groups"][string];
const running = (step?: Step) => step?.status === "running" || step?.status === "dispatching";
const finished = (step?: Step) => step?.status === "complete" || step?.status === "failed";
const nextStep = (old?: Step): Step => ({
  status: "dispatching",
  attempt: (old?.attempt ?? 0) + 1,
  agentId: old?.agentId ?? randomUUID(),
  messageId: randomUUID(),
});

export function initManaged(run: Run, plan: Plan) {
  if (run.managed) return;
  run.managed = {
    leadMessageId: randomUUID(),
    groups: {},
    decisions: {},
    consumed: {},
    instructions: {},
  };
  run.steps[plan.start] = { status: "complete", attempt: 1, output: run.prompt };
  const parent = [...plan.steps.values()].find((node) => node.kind === "parent");
  if (parent && plan.flow.some((edge) => edge.source === plan.start && edge.target === parent.id))
    run.steps[parent.id] = { status: "complete", attempt: 1, agentId: run.teamLeadId };
  updateManagedRoutes(run, plan);
}

function state(run: Run): Managed {
  if (!run.managed || run.status !== "running")
    throw new Error("This Leader-managed workflow is not running.");
  return run.managed;
}

function eligible(run: Run, edge: Edge) {
  const source = run.steps[edge.source];
  if (!finished(source) || !source) return false;
  if (edge.condition?.type === "content")
    return run.managed?.decisions[edge.id]?.attempt === source.attempt;
  return source.status === (edge.condition?.type === "fail" ? "failed" : "complete");
}

export function updateManagedRoutes(run: Run, plan: Plan) {
  for (const edge of plan.flow) {
    if (finished(run.steps[edge.source])) run.links[edge.id] = eligible(run, edge);
    else delete run.links[edge.id];
  }
}

function candidates(run: Run, plan: Plan, target: string, source?: string) {
  return plan.flow.filter(
    (edge) =>
      edge.target === target &&
      (!source || edge.source === source) &&
      eligible(run, edge) &&
      run.managed?.consumed[edge.id] !== run.steps[edge.source]?.attempt,
  );
}

function takeRoute(run: Run, plan: Plan, nodeId: string, source?: string) {
  const routes = candidates(run, plan, nodeId, source);
  if (!routes.length)
    throw new Error(
      `No unused approved connection leads to "${nodeId}". Check wf_run_status and wf_decide.`,
    );
  if (routes.length > 1 && !source)
    throw new Error("More than one connection is ready. Specify sourceNodeId.");
  const edge = routes[0]!;
  state(run).consumed[edge.id] = run.steps[edge.source]!.attempt;
  return edge;
}

function groupNode(plan: Plan, id: string) {
  const node = plan.steps.get(id);
  if (!node || !isDynamicTeam(node)) throw new Error(`"${id}" is not a dynamic team.`);
  return node;
}

function predecessorTeams(plan: Plan, groupId: string) {
  return plan.flow
    .filter(
      (edge) =>
        edge.target === groupId &&
        edge.condition?.type === "pass" &&
        isDynamicTeam(plan.steps.get(edge.source)),
    )
    .map(({ source }) => source);
}

function successorTeams(plan: Plan, groupId: string) {
  return plan.flow
    .filter(
      (edge) =>
        edge.source === groupId &&
        edge.condition?.type === "pass" &&
        isDynamicTeam(plan.steps.get(edge.target)),
    )
    .map(({ target }) => target);
}

function groupRecord(run: Run, groupId: string) {
  const group = state(run).groups[groupId];
  if (!group) throw new Error(`Declare the module list for "${groupId}" with wf_plan_group first.`);
  return group;
}

export function memberForModule(groupId: string, moduleId: string) {
  return (
    "member_" +
    createHash("sha256")
      .update(JSON.stringify([groupId, moduleId]))
      .digest("hex")
      .slice(0, 24)
  );
}

function memberOf(run: Run, groupId: string, moduleId: string) {
  return run.groupAgents[groupId]?.[memberForModule(groupId, moduleId)];
}

function canStreamFrom(run: Run, team: string, moduleId: string) {
  return memberOf(run, team, moduleId)?.status === "complete";
}

function hasApproval(run: Run, team: string, moduleId: string) {
  const member = memberOf(run, team, moduleId);
  return Boolean(
    member?.status === "complete" &&
    run.managed?.groups[team]?.approved[moduleId]?.attempt === member.attempt,
  );
}

function assertRetryLimit(plan: Plan, nodeId: string, previous?: Step) {
  if (!previous) return;
  const configured = plan.steps.get(nodeId)?.data.retryLimit;
  const retries = typeof configured === "number" ? Math.max(0, Math.min(25, configured)) : 3;
  if (previous.attempt > retries) throw new Error(`Retry limit reached for "${nodeId}".`);
}

export function decideRoute(
  run: Run,
  plan: Plan,
  source: string,
  target: string,
  evidence: string,
  edgeId?: string,
) {
  const managed = state(run);
  const result = run.steps[source];
  if (!result || !finished(result))
    throw new Error("Record the result of the source node before choosing a branch.");
  const choices = plan.flow.filter(
    (edge) =>
      edge.source === source &&
      edge.target === target &&
      edge.condition?.type === "content" &&
      (!edgeId || edge.id === edgeId),
  );
  if (choices.length !== 1)
    throw new Error("Specify one content connection from the workflow catalog.");
  const prior = plan.flow.find(
    (edge) => edge.source === source && managed.decisions[edge.id]?.attempt === result.attempt,
  );
  if (prior && prior.id !== choices[0]!.id)
    throw new Error("A different branch was already chosen for this source result.");
  const edge = choices[0]!;
  managed.decisions[edge.id] = { attempt: result.attempt, evidence };
  updateManagedRoutes(run, plan);
  return { edgeId: edge.id, sourceNodeId: source, targetNodeId: target };
}

function reopenGroup(
  run: Run,
  plan: Plan,
  groupId: string,
  group: Group,
  source: string,
  modules?: string[],
) {
  const previous = run.steps[groupId];
  if (!finished(previous) || !previous) throw new Error("Only a finished group can be reopened.");
  const affected =
    modules ??
    group.modules.filter((module) => memberOf(run, groupId, module)?.status === "failed");
  if (!affected.length || affected.some((module) => !group.modules.includes(module)))
    throw new Error("Specify which declared modules need rework.");
  for (const module of affected)
    if (successorTeams(plan, groupId).some((team) => running(memberOf(run, team, module))))
      throw new Error("Wait for the verification assignments of the affected modules.");
  assertRetryLimit(plan, groupId, previous);
  takeRoute(run, plan, groupId, source);
  for (const module of affected) {
    delete group.approved[module];
    const member = memberOf(run, groupId, module);
    if (member?.status === "complete") member.status = "failed";
    invalidatePairedVerification(run, plan, groupId, module);
  }
  run.steps[groupId] = { status: "running", attempt: previous.attempt + 1 };
  updateManagedRoutes(run, plan);
}

export function planGroup(
  run: Run,
  plan: Plan,
  groupId: string,
  modules: string[],
  source?: string,
  reopenModuleIds?: string[],
) {
  groupNode(plan, groupId);
  const managed = state(run);
  const current = managed.groups[groupId];
  if (new Set(modules).size !== modules.length) throw new Error("Module IDs must be unique.");
  if (current) {
    if (
      current.modules.length !== modules.length ||
      modules.some((module) => !current.modules.includes(module))
    )
      throw new Error("The module list for this team is already fixed for this run.");
    if (source) reopenGroup(run, plan, groupId, current, source, reopenModuleIds);
    else if (reopenModuleIds)
      throw new Error("Choose the approved return connection with sourceNodeId.");
    return { groupId, moduleIds: current.modules };
  }
  const upstream = predecessorTeams(plan, groupId);
  if (upstream.length) {
    for (const id of upstream) {
      const declared = managed.groups[id]?.modules;
      if (
        !declared ||
        declared.length !== modules.length ||
        modules.some((module) => !declared.includes(module))
      )
        throw new Error(
          "The verification team must use the same declared modules as its upstream team.",
        );
    }
  } else takeRoute(run, plan, groupId, source);
  managed.groups[groupId] = { modules, members: {}, approved: {} };
  run.groupAgents[groupId] ??= {};
  run.steps[groupId] = { status: "running", attempt: 1 };
  return { groupId, moduleIds: modules };
}

export function addDynamicMember(
  run: Run,
  plan: Plan,
  groupId: string,
  moduleId: string,
  title?: string,
) {
  const node = groupNode(plan, groupId);
  const group = groupRecord(run, groupId);
  if (!group.modules.includes(moduleId))
    throw new Error(`Module "${moduleId}" is not declared for the team.`);
  const id = memberForModule(groupId, moduleId);
  group.members[id] ??= { moduleId, label: title ?? `${label(node)} · ${moduleId}` };
  return {
    nodeId: id,
    groupId,
    moduleId,
    status: run.groupAgents[groupId]?.[id]?.status ?? "pending",
  };
}

function occupied(run: Run, plan: Plan, id: string, group: Group, exclude: string) {
  const downstream = successorTeams(plan, id);
  return Object.entries(group.members).filter(([key, member]) => {
    const step = run.groupAgents[id]?.[key];
    if (key === exclude || !step) return false;
    if (step.status === "failed" || running(step)) return true;
    return downstream.some((team) => !hasApproval(run, team, member.moduleId));
  }).length;
}

function resolveDynamicMember(run: Run, id: string) {
  for (const [groupId, group] of Object.entries(run.managed?.groups ?? {})) {
    const member = group.members[id];
    if (member) return { groupId, group, member };
  }
  return undefined;
}

function checkMemberRetry(
  run: Run,
  plan: Plan,
  target: NonNullable<ReturnType<typeof resolveDynamicMember>>,
  step?: Step,
) {
  const { groupId, member } = target;
  const stage = run.steps[groupId];
  const reviewers = successorTeams(plan, groupId);
  const returned = reviewers.some(
    (team) => memberOf(run, team, member.moduleId)?.status === "failed",
  );
  const reopened = (stage?.attempt ?? 0) > 1;
  if (step?.status === "complete" && !returned && !reopened)
    throw new Error(
      "A completed module can be retried after verification fails or the Leader records a return.",
    );
  if (stage?.status !== "running" && !(stage?.status === "complete" && returned))
    throw new Error("The dynamic team is no longer accepting member assignments.");
  if (reviewers.some((team) => running(memberOf(run, team, member.moduleId))))
    throw new Error(
      "Wait for the independent verification of this module before editing its design.",
    );
  assertRetryLimit(plan, groupId, step);
  return stage;
}

function invalidatePairedVerification(run: Run, plan: Plan, groupId: string, module: string) {
  for (const team of successorTeams(plan, groupId)) {
    const verification = run.managed?.groups[team];
    if (verification) delete verification.approved[module];
    const prior = memberOf(run, team, module);
    if (prior?.status === "complete") prior.status = "failed";
    const reviewStage = run.steps[team];
    if (reviewStage?.status === "complete")
      run.steps[team] = { status: "running", attempt: reviewStage.attempt + 1 };
  }
}

function queueMember(
  run: Run,
  plan: Plan,
  id: string,
  target: NonNullable<ReturnType<typeof resolveDynamicMember>>,
  retry: boolean,
) {
  const { groupId, group, member } = target;
  const node = groupNode(plan, groupId);
  const entries = (run.groupAgents[groupId] ??= {});
  const current = entries[id];
  if (running(current) || (current?.status === "complete" && !retry)) return current!;
  if (current && !retry) throw new Error("Use retry:true to repeat a failed member assignment.");
  const stage = checkMemberRetry(run, plan, target, current);
  const max = Number(node.data.maxMembers ?? 4);
  if (occupied(run, plan, groupId, group, id) >= max)
    throw new Error(
      `All ${max} slots in "${groupId}" are occupied. Wait for a running assignment or its independent approval.`,
    );
  for (const team of predecessorTeams(plan, groupId)) {
    if (!canStreamFrom(run, team, member.moduleId))
      throw new Error(
        `The corresponding "${member.moduleId}" assignment in "${team}" must pass first.`,
      );
  }
  if (stage.status === "complete")
    run.steps[groupId] = { status: "running", attempt: stage.attempt + 1 };
  delete group.approved[member.moduleId];
  invalidatePairedVerification(run, plan, groupId, member.moduleId);
  entries[id] = nextStep(current);
  return entries[id];
}

export interface DispatchRequest {
  nodeId: string;
  sourceNodeId?: string;
  instruction?: string;
  retry?: boolean;
}
export function enqueueManaged(run: Run, plan: Plan, request: DispatchRequest) {
  const managed = state(run);
  const { nodeId, sourceNodeId, instruction, retry } = request;
  const dynamic = resolveDynamicMember(run, nodeId);
  if (dynamic) {
    const before = run.groupAgents[dynamic.groupId]?.[nodeId];
    const step = queueMember(run, plan, nodeId, dynamic, Boolean(retry));
    if (instruction && before !== step) managed.instructions[nodeId] = instruction;
    return { nodeId, status: step.status, agentId: step.agentId };
  }
  const node = plan.steps.get(nodeId);
  if (
    !node ||
    !["agent", "group"].includes(node.kind) ||
    (node.kind === "agent" && node.data.groupId)
  )
    throw new Error(
      "Choose a dispatched role node, a static team, or a registered dynamic member.",
    );
  if (isDynamicTeam(node))
    throw new Error(
      "Use wf_plan_group and wf_add_team_member before dispatching members by nodeId.",
    );
  const previous = run.steps[nodeId];
  if (running(previous)) return { nodeId, status: previous!.status, agentId: previous!.agentId };
  if (finished(previous) && !retry)
    return { nodeId, status: previous!.status, agentId: previous!.agentId };
  assertRetryLimit(plan, nodeId, previous);
  takeRoute(run, plan, nodeId, sourceNodeId);
  if (instruction) managed.instructions[nodeId] = instruction;
  if (node.kind === "agent") run.steps[nodeId] = nextStep(previous);
  else {
    const old = run.groupAgents[nodeId] ?? {};
    run.groupAgents[nodeId] = Object.fromEntries(
      (node.data.memberIds as string[]).map((key) => [key, nextStep(old[key])]),
    );
    run.steps[nodeId] = { status: "running", attempt: (previous?.attempt ?? 0) + 1 };
  }
  updateManagedRoutes(run, plan);
  return { nodeId, status: run.steps[nodeId]!.status, agentId: run.steps[nodeId]!.agentId };
}

export function reviewNode(
  run: Run,
  plan: Plan,
  id: string,
  outcome: "pass" | "fail",
  summary: string,
  source?: string,
) {
  state(run);
  const node = plan.steps.get(id);
  if (
    !node ||
    !(
      node.kind === "parent" ||
      (node.kind === "proxy" && plan.steps.get(node.proxySourceId ?? "")?.kind === "parent")
    )
  )
    throw new Error("Only a Leader review node can record a direct review.");
  const previous = run.steps[id];
  assertRetryLimit(plan, id, previous);
  takeRoute(run, plan, id, source);
  run.steps[id] = {
    status: outcome === "pass" ? "complete" : "failed",
    output: summary,
    attempt: (previous?.attempt ?? 0) + 1,
    agentId: run.teamLeadId,
  };
  updateManagedRoutes(run, plan);
  return { nodeId: id, outcome };
}

export function acceptModule(run: Run, plan: Plan, team: string, module: string, summary: string) {
  const group = groupRecord(run, team);
  const upstream = predecessorTeams(plan, team);
  if (!upstream.length) throw new Error("Choose an independent verification team.");
  const verified = memberOf(run, team, module);
  if (
    !verified ||
    verified.status !== "complete" ||
    upstream.some(
      (source) =>
        !canStreamFrom(run, source, module) ||
        memberOf(run, source, module)?.agentId === verified.agentId,
    )
  )
    throw new Error(
      "This module needs both a passing design result and a passing result from a different verification agent.",
    );
  group.approved[module] = { attempt: verified.attempt, summary };
  return { groupId: team, moduleId: module, approved: true };
}

export function failGroup(run: Run, plan: Plan, groupId: string, summary: string) {
  groupRecord(run, groupId);
  const entries = Object.values(run.groupAgents[groupId] ?? {});
  const step = run.steps[groupId];
  if (
    step?.status !== "running" ||
    entries.some(running) ||
    !entries.some((entry) => entry.status === "failed")
  )
    throw new Error("Wait for the assignments to stop and record at least one failed result.");
  Object.assign(step, { status: "failed", output: summary, error: summary });
  updateManagedRoutes(run, plan);
  return { groupId, status: "failed" };
}

function projectNodePass(run: Run, plan: Plan, node: Node) {
  const members = run.groupAgents[node.id] ?? {};
  if (isDynamicTeam(node)) {
    const group = run.managed?.groups[node.id];
    if (!group) return undefined;
    const requireApproval = predecessorTeams(plan, node.id).length > 0;
    if (
      !group.modules.every(
        (module) =>
          memberOf(run, node.id, module)?.status === "complete" &&
          (!requireApproval || hasApproval(run, node.id, module)),
      )
    )
      return undefined;
    return true;
  }
  const entries = Object.values(members);
  if (!entries.length || !entries.every(finished)) return undefined;
  return entries.every((entry) => entry.status === "complete");
}

export function settleManagedGroups(run: Run, plan: Plan) {
  for (const [id, step] of Object.entries(run.steps)) {
    const node = plan.steps.get(id);
    if (!node || node.kind !== "group" || step.status !== "running") continue;
    const pass = projectNodePass(run, plan, node);
    if (pass === undefined) continue;
    const output = Object.values(run.groupAgents[id] ?? {})
      .map((entry) => entry.output ?? "")
      .join("\n\n");
    Object.assign(step, { status: pass ? "complete" : "failed", output: output.slice(0, 32000) });
  }
  updateManagedRoutes(run, plan);
}

export function pauseManaged(
  run: Run,
  plan: Plan,
  nodeId: string,
  reason: string,
  source?: string,
) {
  const managed = state(run);
  if (plan.steps.get(nodeId)?.kind !== "pause") throw new Error("Choose a pause node.");
  takeRoute(run, plan, nodeId, source);
  run.steps[nodeId] = {
    status: "running",
    attempt: (run.steps[nodeId]?.attempt ?? 0) + 1,
    output: reason,
  };
  managed.pauseNode = nodeId;
  run.status = "paused";
  return { nodeId, status: run.status };
}

export function resumeManaged(run: Run, plan: Plan) {
  const managed = run.managed;
  if (!managed) return;
  if (managed.pauseNode) {
    const step = run.steps[managed.pauseNode];
    if (step) step.status = "complete";
    delete managed.pauseNode;
  }
  managed.leadMessageId = randomUUID();
  managed.leadDispatched = false;
  updateManagedRoutes(run, plan);
}

export function finishManaged(run: Run, plan: Plan, endId?: string) {
  state(run);
  const end = endId
    ? plan.ends.find(({ id }) => id === endId)
    : plan.ends.find(({ id }) => candidates(run, plan, id).length);
  if (!end) throw new Error("No end node has an approved incoming connection.");
  if (
    Object.values(run.steps).some(running) ||
    Object.values(run.groupAgents).some((group) => Object.values(group).some(running))
  )
    throw new Error("Wait for running workflow stages before finishing.");
  takeRoute(run, plan, end.id);
  run.steps[end.id] = { status: "complete", attempt: 1 };
  run.status = "completed";
  delete run.error;
  return { nodeId: end.id, status: run.status };
}

export function dynamicRole(run: Run, plan: Plan, nodeId: string): Node | undefined {
  const target = resolveDynamicMember(run, nodeId);
  if (!target) return undefined;
  const team = groupNode(plan, target.groupId);
  return {
    id: nodeId,
    kind: "agent",
    position: team.position,
    data: {
      label: target.member.label,
      systemPrompt: String(team.data.memberRolePrompt ?? ""),
      groupId: team.id,
      ...(typeof team.data.memberProvider === "string"
        ? { provider: team.data.memberProvider }
        : {}),
      ...(typeof team.data.memberModel === "string" ? { model: team.data.memberModel } : {}),
      ...(team.data.memberRoleWorkflow ? { roleWorkflow: team.data.memberRoleWorkflow } : {}),
    },
  };
}

export function managedInstructions(run: Run, plan: Plan, role: Node, stage: Node) {
  const member = resolveDynamicMember(run, role.id)?.member;
  const instructions =
    run.managed?.instructions[role.id] ?? run.managed?.instructions[stage.id] ?? "";
  if (!member) return instructions;
  const reports = predecessorTeams(plan, stage.id).map((id) => ({
    team: id,
    output: memberOf(run, id, member.moduleId)?.output?.slice(0, 6500),
  }));
  return [
    `Assigned module ID: ${member.moduleId}. Follow only the requirements and write scope for this module.`,
    reports.length ? `Upstream results for this same module:\n${JSON.stringify(reports)}` : "",
    instructions,
  ]
    .filter(Boolean)
    .join("\n\n");
}
