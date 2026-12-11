import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";
import { id, run, step, workflowAttention } from "./workflows.js";

export function displayedTaskStatus(
  taskStatus: string,
  runStatus: string,
  attention?: "question" | "permission",
  targeted = false,
) {
  if (attention) return attention;
  if (targeted && runStatus === "permission") return taskStatus;
  return ["running", "dispatching"].includes(taskStatus) &&
    ["paused", "permission", "interrupted", "cancelled"].includes(runStatus)
    ? runStatus
    : taskStatus;
}

export const workflowCoordinatorItem = {
  kind: "workflow-coordinator",
  version: 1,
  schema: z.object({ runId: id, workspaceId: z.string().min(1) }),
} as const;

export const workflowTarget = z.object({
  templateId: id.optional(),
  runId: id.optional(),
  sessionId: z.string().min(1).optional(),
});
export type WorkflowTarget = z.output<typeof workflowTarget>;
const task = z.object({
  id: z.string(),
  label: z.string(),
  attention: workflowAttention.optional(),
  status: step.shape.status,
  attempt: z.number().int(),
  error: z.string().optional(),
  phases: z.object({ completed: z.number().int(), total: z.number().int() }).optional(),
});
const progress = z.object({
  title: z.string(),
  runId: id.optional(),
  updatedAt: z.string().optional(),
  status: z.union([run.shape.status, z.literal("not_started")]),
  attention: workflowAttention.optional(),
  requiresEdaToolbox: z.boolean().optional(),
  stages: z.array(task.extend({ members: z.array(task), roleLabel: z.string().optional() })),
  completed: z.number().int(),
  total: z.number().int(),
  percent: z.number().int().nullable(),
  error: z.string().optional(),
});
export const workflowProgress = defineRpc({
  name: "workflow.progress",
  input: workflowTarget.extend({ workspaceId: z.string().min(1), flowId: id.optional() }),
  output: progress.nullable(),
});
export type Progress = z.output<typeof progress>;
