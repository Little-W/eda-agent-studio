import { z } from "zod";

export const roleWorkflowId = z
  .string()
  .regex(/^[a-z][a-z0-9_-]{0,63}$/)
  .refine((value) => !(value in Object.prototype));
const text = z.string().trim().min(1);
const point = z.object({ x: z.number().finite(), y: z.number().finite() });

export const roleTask = z.strictObject({ id: roleWorkflowId, title: text.max(180) });
const taskList = z
  .array(roleTask)
  .max(12)
  .refine(
    (todos) => new Set(todos.map(({ id }) => id)).size === todos.length,
    "Todo IDs must be unique within their phase.",
  );
const common = z.object({
  id: roleWorkflowId,
  title: text.max(160),
  goal: text.max(3000),
  milestone: z.boolean(),
  position: point.optional(),
  todos: taskList,
});
export const rolePhase = z.discriminatedUnion("kind", [
  common.extend({ kind: z.literal("task") }),
  common.extend({
    kind: z.literal("tool"),
    tool: z.object({
      name: text.max(100),
      match: text.max(120).optional(),
      alternatives: z.array(text.max(100)).max(8).optional(),
    }),
  }),
]);
const edge = z.object({ from: roleWorkflowId, to: roleWorkflowId });
const document = z.object({
  preset: roleWorkflowId.optional(),
  nodes: z.array(rolePhase).min(1).max(40),
  edges: z.array(edge).max(120),
});
export type RoleWorkflow = z.output<typeof document>;
export type RolePhase = z.output<typeof rolePhase>;

export function orderedRolePhases(workflow: RoleWorkflow) {
  const finished = new Set<string>();
  const result: RolePhase[] = [];
  while (result.length < workflow.nodes.length) {
    const next = workflow.nodes.find(
      ({ id }) =>
        !finished.has(id) &&
        workflow.edges.every(({ from, to }) => to !== id || finished.has(from)),
    );
    if (!next) break;
    result.push(next);
    finished.add(next.id);
  }
  return result;
}

export const roleWorkflow = document.superRefine((workflow, ctx) => {
  const ids = new Set(workflow.nodes.map(({ id }) => id));
  if (ids.size !== workflow.nodes.length)
    ctx.addIssue({ code: "custom", path: ["nodes"], message: "Phase IDs must be unique." });
  const links = new Set<string>();
  for (const [index, { from, to }] of workflow.edges.entries()) {
    const key = `${from}:${to}`;
    if (!ids.has(from) || !ids.has(to) || from === to || links.has(key))
      ctx.addIssue({
        code: "custom",
        path: ["edges", index],
        message: "Connect two different phases once.",
      });
    links.add(key);
  }
  if (ids.size === workflow.nodes.length && orderedRolePhases(workflow).length !== ids.size)
    ctx.addIssue({
      code: "custom",
      path: ["edges"],
      message: "Role workflows cannot contain cycles.",
    });
});

export function readRoleWorkflow(node: { data: { roleWorkflow?: unknown } }) {
  return node.data.roleWorkflow === undefined
    ? undefined
    : roleWorkflow.parse(node.data.roleWorkflow);
}

export const roleTodoProgress = z.object({
  id: roleWorkflowId,
  status: z.enum(["pending", "in_progress", "completed", "cancelled"]),
});
export const roleGoalProgress = z.object({
  id: z.string().min(1),
  status: z.string().min(1),
});
const phaseMarker = z.object({
  at: z.string().datetime(),
  outcome: z.enum(["pass", "fail"]),
  summary: z.string().max(4000),
});
export const rolePhaseRun = z.object({
  messageId: z.string().uuid(),
  continuations: z.array(z.string().uuid()).optional(),
  status: z.enum(["dispatching", "running", "complete", "failed"]),
  dispatched: z.boolean().optional(),
  goal: roleGoalProgress.optional(),
  todos: z.array(roleTodoProgress).optional(),
  marker: phaseMarker.optional(),
  output: z.string().optional(),
  error: z.string().optional(),
});
export type RolePhaseRun = z.output<typeof rolePhaseRun>;
export const roleWorkflowRun = z.object({
  phaseId: roleWorkflowId.optional(),
  phases: z.record(roleWorkflowId, rolePhaseRun),
});

export function roleCompletion(
  workflow: RoleWorkflow,
  phases: Readonly<Record<string, RolePhaseRun>>,
) {
  const counted = workflow.nodes.filter(({ milestone }) => milestone);
  const completed = counted.filter(
    ({ id }) => phases[id]?.status === "complete" && phases[id]?.marker?.outcome === "pass",
  ).length;
  return {
    completed,
    total: counted.length,
    percent: counted.length ? Math.floor((completed * 100) / counted.length) : null,
  };
}

export function phaseGoalPrefix(messageId: string) {
  return `WF ${messageId}`;
}

export function phaseTodoId(messageId: string, todoId: string) {
  return `${messageId}-${todoId}`;
}

export const roleWorkflowRunView = roleWorkflowRun.extend({
  phases: z.record(roleWorkflowId, rolePhaseRun.omit({ output: true })),
});
