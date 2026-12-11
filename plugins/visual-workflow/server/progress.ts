import type { z } from "zod";
import type { Progress, workflowProgress } from "../shared/progress.js";
import {
  isActiveRunStatus,
  type Run,
  type Step,
  type Template,
  type WorkflowTask,
} from "../shared/workflows.js";
import { readRoleWorkflow, roleCompletion } from "../shared/role-workflow.js";
import { taskStageTitle, teamRoleWorkflow } from "../shared/run-stages.js";
import { memberForModule } from "./dynamic-team.js";
import { compile, isDynamicTeam, label } from "./graphs.js";

type Target = z.output<typeof workflowProgress.input>;

export function summarizeRun(run: Run, attached: boolean, includeProgress: boolean): WorkflowTask {
  const { id, title, updatedAt, workspaceId } = run;
  const status = run.status === "running" && !attached ? "interrupted" : run.status;
  const summary = {
    id,
    title,
    status,
    workspaceId,
    updatedAt,
    attention: run.waitingOn?.[0]?.kind,
  };
  if (!includeProgress || !isActiveRunStatus(status)) return summary;
  const { completed, total, percent } = describeProgress(run.template, run, attached);
  return { ...summary, progress: { completed, total, percent } };
}

export function listWorkflowTasks(
  runs: readonly Run[],
  workspaceIds: ReadonlySet<string>,
  attached: (id: string) => boolean,
  historyLimit = Infinity,
) {
  let finished = 0;
  return runs
    .filter((run) => workspaceIds.has(run.workspaceId))
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt) || b.id.localeCompare(a.id))
    .filter(({ status }) => {
      if (status !== "completed" && status !== "cancelled") return true;
      if (finished >= historyLimit) return false;
      finished++;
      return true;
    })
    .map((run) => summarizeTask(run, attached(run.id)));
}

function summarizeTask(run: Run, attached: boolean): WorkflowTask {
  const summary = summarizeRun(run, attached, false);
  const current = describeProgress(run.template, run, attached);
  const stages = current.stages;
  return {
    ...summary,
    provider: run.coordinatorConfig?.provider ?? run.provider,
    createdAt: run.createdAt,
    progress: isActiveRunStatus(summary.status)
      ? { completed: current.completed, total: current.total, percent: current.percent }
      : undefined,
    stageCount: stages.length,
    stages: stages
      .slice(0, 3)
      .map(({ id, label: name, status, attention }) => ({ id, label: name, status, attention })),
  };
}

export function findProgressRun(runs: Run[], target: Target) {
  return runs.findLast((run) => {
    if (run.workspaceId !== target.workspaceId) return false;
    if (target.runId) return run.id === target.runId;
    return (
      (!target.sessionId ||
        [run.sessionId, run.parentAgentId, run.teamLeadId].includes(target.sessionId)) &&
      (!target.flowId || run.flowId === target.flowId) &&
      (!target.templateId ||
        run.template.id === target.templateId ||
        run.template.meta?.sourceTemplateId === target.templateId)
    );
  });
}

type Stage = Progress["stages"][number];
type Task = Stage["members"][number];

function task(id: string, name: string, step?: Step, fallback: Step["status"] = "pending"): Task {
  return {
    id,
    label: name,
    status: step?.status ?? fallback,
    attempt: step?.attempt ?? 0,
    error: step?.error ?? (step?.status === "failed" ? step.output?.slice(0, 500) : undefined),
  };
}

function stageMembers(
  plan: ReturnType<typeof compile>,
  node: ReturnType<typeof compile>["ends"][number],
  status: Step["status"],
  run?: Run,
) {
  const id = node.id;
  const dynamic = isDynamicTeam(node) ? run?.managed?.groups[id] : undefined;
  let memberIds: unknown[] = [];
  if (dynamic) memberIds = dynamic.modules.map((module) => memberForModule(id, module));
  else if (node.kind === "group" && Array.isArray(node.data.memberIds))
    memberIds = node.data.memberIds;
  return memberIds.flatMap((memberId, index) => {
    if (typeof memberId !== "string") return [];
    const role = plan.steps.get(memberId);
    const name =
      dynamic?.members[memberId]?.label ??
      dynamic?.modules[index] ??
      (role ? label(role) : memberId);
    const step = run?.groupAgents[id]?.[memberId];
    const entry = task(memberId, name, step, status === "skipped" ? "skipped" : "pending");
    const workflow = role ? readRoleWorkflow(role) : teamRoleWorkflow(node);
    if (workflow) entry.phases = countedPhases(workflow, step);
    entry.attention = run?.waitingOn?.find(({ agentId }) => agentId === step?.agentId)?.kind;
    return [entry];
  });
}

function countedPhases(workflow: NonNullable<ReturnType<typeof readRoleWorkflow>>, step?: Step) {
  const { completed, total } = roleCompletion(workflow, step?.roleWork?.phases ?? {});
  return { completed, total };
}

function stageOrder(plan: ReturnType<typeof compile>) {
  const outgoing = new Map<string, string[]>();
  for (const edge of plan.forward) {
    if (edge.condition?.type === "fail" || plan.feedback.has(edge.id)) continue;
    const targets = outgoing.get(edge.source) ?? [];
    targets.push(edge.target);
    outgoing.set(edge.source, targets);
  }
  const primary = new Set([plan.start]);
  for (const id of primary) {
    for (const child of outgoing.get(id) ?? []) primary.add(child);
  }
  return new Set([...primary, ...plan.reachable]);
}

function stageAttention(isCoordinator: boolean, members: Task[], step?: Step, run?: Run) {
  const agentId = step?.agentId ?? (isCoordinator ? run?.teamLeadId : undefined);
  return (
    run?.waitingOn?.find((item) => item.agentId === agentId)?.kind ??
    members.find((member) => member.attention === "question")?.attention ??
    members.find((member) => member.attention)?.attention
  );
}

function stageProgress(plan: ReturnType<typeof compile>, run?: Run) {
  const stages: Stage[] = [];
  let completed = 0;
  let total = 0;
  for (const id of stageOrder(plan)) {
    const node = plan.steps.get(id)!;
    if (node.kind === "start" || node.kind === "end") continue;
    const step = run?.steps[id];
    const title = taskStageTitle(node);
    const stage = task(id, title, step, run?.status === "completed" ? "skipped" : "pending");
    const workflow = readRoleWorkflow(node);
    if (workflow) stage.phases = countedPhases(workflow, step);
    const members = stageMembers(plan, node, stage.status, run);
    stage.attention = stageAttention(node.kind === "parent", members, step, run);
    for (const entry of [stage, ...members]) {
      if (entry.status === "skipped") continue;
      total += 1 + (entry.phases?.total ?? 0);
      completed += Number(entry.status === "complete") + (entry.phases?.completed ?? 0);
    }
    const roleLabel =
      ["agent", "parent", "proxy"].includes(node.kind) && label(node) !== title
        ? label(node)
        : undefined;
    stages.push({ ...stage, roleLabel, members });
  }
  return { stages, completed, total };
}

function estimatePercent(status: Progress["status"], completed: number, total: number) {
  if (status === "completed") return 100;
  return total ? Math.min(99, Math.floor((100 * completed) / total)) : null;
}

export function describeProgress(template: Template, run?: Run, attached = true): Progress {
  const info = progressIdentity(template, run);
  let plan;
  try {
    plan = compile(template);
  } catch (error) {
    return {
      ...info,
      completed: 0,
      total: 0,
      percent: null,
      stages: [],
      error: error instanceof Error ? error.message : String(error),
    };
  }
  const { stages, completed, total } = stageProgress(plan, run);
  const status = info.status === "running" && !attached ? "interrupted" : info.status;
  return {
    ...info,
    status,
    completed,
    total,
    percent: estimatePercent(status, completed, total),
    requiresEdaToolbox: template.nodes.some(
      (node) => node.data.verifyDftJob === true || typeof node.data.uvmCheck === "string",
    ),
    stages,
    error: run?.error,
  };
}

function progressIdentity(template: Template, run?: Run) {
  return {
    title: run?.title ?? template.name,
    runId: run?.id,
    updatedAt: run?.updatedAt,
    status: run?.status ?? ("not_started" as const),
    attention: run?.waitingOn?.[0]?.kind,
  };
}
