import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";
import { id, run, step } from "./workflows.js";

export function displayedTaskStatus(taskStatus: string, runStatus: string) {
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
  status: step.shape.status,
  attempt: z.number().int(),
  error: z.string().optional(),
});
const progress = z.object({
  title: z.string(),
  runId: id.optional(),
  updatedAt: z.string().optional(),
  status: z.union([run.shape.status, z.literal("not_started")]),
  requiresEdaToolbox: z.boolean().optional(),
  stages: z.array(task.extend({ members: z.array(task) })),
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
