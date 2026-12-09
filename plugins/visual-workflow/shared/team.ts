import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";

export const memberName = z.string().regex(/^[a-z][a-z0-9-]{0,39}$/);
export const member = z.object({
  name: memberName,
  agentId: z.string().uuid(),
  role: z.string(),
  state: z.enum(["provisioning", "active", "failed"]),
  error: z.string().optional(),
});
export const task = z.object({
  id: z.string(),
  revision: z.number().int().positive(),
  title: z.string(),
  details: z.string(),
  dependencies: z.array(z.string()),
  writeScopes: z.array(z.string()),
  state: z.enum(["pending", "in_progress", "completed", "deleted"]),
  owner: memberName.nullable(),
});
export const document = z.object({
  leadId: z.string().uuid(),
  workspaceId: z.string(),
  revision: z.number().int(),
  nextTask: z.number().int(),
  members: z.array(member),
  tasks: z.array(task),
});
export type Team = z.infer<typeof document>;
export type Task = z.infer<typeof task>;

const taskFields = {
  title: z.string().trim().min(1).max(200),
  details: z.string().max(16_384).default(""),
  dependencies: z.array(z.string()).max(128).default([]),
  writeScopes: z.array(z.string().max(512)).max(64).default([]),
};
export const createTask = z.object(taskFields);
export const editTask = z.object({
  id: z.string(),
  expectedRevision: z.number().int().positive(),
  action: z.enum(["edit", "claim", "assign", "complete", "release", "reopen", "delete"]),
  owner: memberName.optional(),
  title: taskFields.title.optional(),
  details: taskFields.details.unwrap().optional(),
  dependencies: taskFields.dependencies.unwrap().optional(),
  writeScopes: taskFields.writeScopes.unwrap().optional(),
});
const viewMember = member.extend({
  status: z.string(),
  title: z.string().nullable(),
  readOnly: z.literal(true).optional(),
});
export const providerChild = z.object({
  id: z.string().min(1),
  parentAgentId: z.string().uuid(),
  parentSubagentId: z.string().nullable().optional(),
  title: z.string().nullable(),
  provider: z.string(),
  status: z.enum(["running", "completed", "failed", "canceled"]),
});
const view = z.object({
  leadId: z.string(),
  revision: z.number(),
  members: z.array(viewMember),
  providerChildren: z.array(providerChild).optional(),
  tasks: z.array(task.extend({ ready: z.boolean(), overlaps: z.array(z.string()) })),
});
export const teamGraphView = view
  .pick({ leadId: true, tasks: true, providerChildren: true })
  .extend({
    members: z.array(viewMember.extend({ parentAgentId: z.string().uuid().nullable() })),
  });
const target = z.object({ agentId: z.string().uuid(), workspaceId: z.string() });
export const teamView = defineRpc({ name: "team.view", input: target, output: view.nullable() });
