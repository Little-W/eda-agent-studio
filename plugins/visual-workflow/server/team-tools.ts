import { z } from "zod";
import { createTask, editTask, memberName } from "../shared/team.js";

export const createTeamTask = z.union([
  z.object({
    subject: createTask.shape.title,
    description: createTask.shape.details,
    blocked_by: createTask.shape.dependencies,
    write_scopes: createTask.shape.writeScopes,
  }),
  createTask,
]);
export function createTaskInput(input: z.output<typeof createTeamTask>) {
  if ("subject" in input) {
    const {
      subject: title,
      description: details,
      blocked_by: dependencies,
      write_scopes: writeScopes,
    } = input;
    return { title, details, dependencies, writeScopes };
  }
  return input;
}

export const updateTeamTask = z.union([
  z.object({
    task_id: editTask.shape.id,
    expected_revision: editTask.shape.expectedRevision,
    action: z.enum([
      "edit",
      "claim",
      "release",
      "complete",
      "reopen",
      "delete",
      "reassign",
      "set_dependencies",
    ]),
    subject: editTask.shape.title,
    description: editTask.shape.details,
    blocked_by: editTask.shape.dependencies,
    write_scopes: editTask.shape.writeScopes,
    owner: editTask.shape.owner,
  }),
  editTask,
]);
export function updateTaskInput(input: z.output<typeof updateTeamTask>): z.output<typeof editTask> {
  if ("task_id" in input) {
    const {
      task_id: id,
      expected_revision: expectedRevision,
      action,
      subject: title,
      description: details,
      blocked_by: dependencies,
      write_scopes: writeScopes,
      owner,
    } = input;
    let transition: z.output<typeof editTask>["action"] = "edit";
    if (action === "reassign") transition = "assign";
    else if (action !== "set_dependencies") transition = action;
    return {
      id,
      expectedRevision,
      action: transition,
      title,
      details,
      dependencies,
      writeScopes,
      owner,
    };
  }
  return input;
}

export const listTeamTasks = z.object({
  status: z.enum(["pending", "in_progress", "completed"]).optional(),
  owner: z.union([memberName, z.literal("unowned")]).optional(),
  ready: z.boolean().optional(),
  cursor: z.number().int().nonnegative().default(0),
  limit: z.number().int().min(1).max(100).default(50),
});
