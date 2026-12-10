import type { z } from "zod";
import type { Progress, workflowProgress } from "../shared/progress.js";
import {
  isActiveRunStatus,
  type Run,
  type Step,
  type Template,
  type WorkflowTask,
} from "../shared/workflows.js";
import { compile, label } from "./graphs.js";

type Target = z.output<typeof workflowProgress.input>;

export function summarizeRun(run: Run, attached: boolean, includeProgress: boolean): WorkflowTask {
  const { id, title, updatedAt, workspaceId } = run;
  const status = run.status === "running" && !attached ? "interrupted" : run.status;
  if (!includeProgress || !isActiveRunStatus(status))
    return { id, title, status, workspaceId, updatedAt };
  const { completed, total, percent } = describeProgress(run.template, run, attached);
  return { id, title, status, workspaceId, updatedAt, progress: { completed, total, percent } };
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
  const current = isActiveRunStatus(summary.status)
    ? describeProgress(run.template, run, attached)
    : undefined;
  const stages =
    current?.stages ??
    run.template.nodes.flatMap((node) => {
      const entry = run.steps[node.id];
      return entry && node.kind !== "start" && node.kind !== "end"
        ? [{ id: node.id, label: label(node), status: entry.status }]
        : [];
    });
  return {
    ...summary,
    provider: run.coordinatorConfig?.provider ?? run.provider,
    createdAt: run.createdAt,
    progress: current
      ? { completed: current.completed, total: current.total, percent: current.percent }
      : undefined,
    stageCount: stages.length,
    stages: stages.slice(0, 3).map(({ id, label: name, status }) => ({ id, label: name, status })),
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

function task(id: string, name: string, step?: Step, fallback: Step["status"] = "pending") {
  return {
    id,
    label: name,
    status: step?.status ?? fallback,
    attempt: step?.attempt ?? 0,
    error: step?.error ?? (step?.status === "failed" ? step.output?.slice(0, 500) : undefined),
  };
}

function stageProgress(plan: ReturnType<typeof compile>, run?: Run) {
  const stages = [];
  let completed = 0;
  let total = 0;
  for (const id of plan.reachable) {
    const node = plan.steps.get(id)!;
    if (node.kind === "start" || node.kind === "end") continue;
    const stage = task(id, label(node), run?.steps[id]);
    const memberIds =
      node.kind === "group" && Array.isArray(node.data.memberIds) ? node.data.memberIds : [];
    const members = memberIds.flatMap((memberId) => {
      if (typeof memberId !== "string") return [];
      const role = plan.steps.get(memberId);
      return [
        task(
          memberId,
          role ? label(role) : memberId,
          run?.groupAgents[id]?.[memberId],
          stage.status === "skipped" ? "skipped" : "pending",
        ),
      ];
    });
    for (const entry of members.length ? members : [stage]) {
      if (entry.status !== "skipped") total++;
      if (entry.status === "complete") completed++;
    }
    stages.push({ ...stage, members });
  }
  return { stages, completed, total };
}

function estimatePercent(status: Progress["status"], completed: number, total: number) {
  if (status === "completed") return 100;
  return total ? Math.floor((100 * completed) / total) : null;
}

export function describeProgress(template: Template, run?: Run, attached = true): Progress {
  let plan;
  try {
    plan = compile(template);
  } catch (error) {
    return {
      title: run?.title ?? template.name,
      runId: run?.id,
      updatedAt: run?.updatedAt,
      status: run?.status ?? "not_started",
      completed: 0,
      total: 0,
      percent: null,
      stages: [],
      error: error instanceof Error ? error.message : String(error),
    };
  }
  const { stages, completed, total } = stageProgress(plan, run);
  const status =
    run?.status === "running" && !attached ? "interrupted" : (run?.status ?? "not_started");
  return {
    title: run?.title ?? template.name,
    runId: run?.id,
    updatedAt: run?.updatedAt,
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
