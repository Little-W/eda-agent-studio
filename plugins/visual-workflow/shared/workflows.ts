import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";
import { roleWorkflowRun } from "./role-workflow.js";

export const kinds = [
  "parent",
  "agent",
  "task",
  "resource",
  "step",
  "database",
  "start",
  "end",
  "pause",
  "group",
  "subgraph",
  "proxy",
] as const;
export const handles = ["flow-out", "flow-in", "ctx-out", "ctx-in", "db-out", "db-in"] as const;
const reservedIds = new Set([...Object.getOwnPropertyNames(Object.prototype), "prototype"]);
export const id = z
  .string()
  .regex(/^[a-zA-Z0-9_-]{1,160}$/)
  .refine((key) => !reservedIds.has(key));
export const node = z.looseObject({
  id,
  kind: z.enum(kinds),
  position: z.object({ x: z.number().finite(), y: z.number().finite() }),
  data: z.record(z.string(), z.json()),
  proxySourceId: id.optional(),
});
export const edge = z.looseObject({
  id,
  source: id,
  target: id,
  sourceHandle: z.enum(handles),
  targetHandle: z.enum(handles),
  sourcePort: z.string().optional(),
  targetPort: z.string().optional(),
  condition: z
    .object({ type: z.enum(["pass", "fail", "content"]), label: z.string().max(4096).optional() })
    .optional(),
});
export const graph = z.object({
  mode: z.enum(["mode1", "mode2"]).default("mode1"),
  nodes: z.array(node).max(300),
  lines: z.array(edge).max(1200),
  meta: z.record(z.string(), z.json()).optional(),
});
export const template = graph.extend({
  id,
  revision: z.number().int().nonnegative(),
  name: z.string().trim().min(1).max(240),
  description: z.string().max(32768).default(""),
});
export type Template = z.output<typeof template>;
export type Graph = z.output<typeof graph>;
export type Node = z.output<typeof node>;
export type Edge = z.output<typeof edge>;
export const step = z.object({
  status: z.enum(["pending", "dispatching", "running", "complete", "failed", "skipped"]),
  agentId: z.string().uuid().optional(),
  dispatched: z.boolean().optional(),
  messageId: z.string().uuid().optional(),
  continuations: z.array(z.string().uuid()).optional(),
  attempt: z.number().int().positive(),
  output: z.string().optional(),
  roleWork: roleWorkflowRun.optional(),
  inputs: z.record(z.string(), z.json()).optional(),
  outputs: z.record(z.string(), z.json()).optional(),
  error: z.string().optional(),
});
export type Step = z.output<typeof step>;
export const roleConfig = z.object({
  provider: z.string().min(1),
  modeId: z.string().optional(),
  thinkingOptionId: z.string().optional(),
  options: z.record(z.string(), z.json()).optional(),
  systemPrompt: z.string().optional(),
});
export type RoleConfig = z.output<typeof roleConfig>;
export const codexMode = z.enum(["auto", "auto-review", "full-access"]);
const dynamicMember = z.object({
  moduleId: id,
  label: z.string().min(1).max(160),
});
const dynamicGroup = z.object({
  modules: z.array(id).min(1).max(300),
  members: z.record(id, dynamicMember),
  approved: z.record(id, z.object({ attempt: z.number().int().positive(), summary: z.string() })),
});
const managedState = z.object({
  leadMessageId: z.uuid(),
  leadDispatched: z.boolean().optional(),
  groups: z.record(id, dynamicGroup),
  decisions: z.record(id, z.object({ attempt: z.number().int().positive(), evidence: z.string() })),
  consumed: z.record(id, z.number().int().positive()),
  instructions: z.record(id, z.string()),
  pauseNode: id.optional(),
});

export const workflowAttention = z.enum(["question", "permission"]);

export const run = z.object({
  id,
  workspaceId: z.string(),
  title: z.string(),
  cwd: z.string(),
  template,
  provider: z.string().min(1),
  agentConfigs: z.record(id, roleConfig).optional(),
  coordinatorConfig: roleConfig.optional(),
  codexModeId: codexMode.optional(),
  toolGroups: z.record(id, z.object({ id, tools: z.array(z.string()) })).optional(),
  prompt: z.string(),
  createdAt: z.string(),
  updatedAt: z.string(),
  status: z.enum([
    "running",
    "paused",
    "permission",
    "interrupted",
    "completed",
    "failed",
    "cancelled",
  ]),
  waitingOn: z.array(z.object({ agentId: z.string().uuid(), kind: workflowAttention })).optional(),
  teamLeadId: z.string().uuid().optional(),
  sessionId: z.string().uuid().optional(),
  parentAgentId: z.string().uuid().optional(),
  flowId: id.optional(),
  steps: z.record(id, step),
  groupAgents: z.record(id, z.record(id, step)),
  managed: managedState.optional(),
  links: z.record(id, z.boolean()),
  feedbackNotes: z.record(id, z.string()).default({}),
  feedbackPorts: z.record(id, z.json()).optional(),
  forced: z.array(id),
  retried: z.record(id, z.number().int().nonnegative()),
  error: z.string().optional(),
});
export type Run = z.output<typeof run>;
export function isActiveRunStatus(status: Run["status"]) {
  return (
    status === "running" ||
    status === "paused" ||
    status === "permission" ||
    status === "interrupted"
  );
}
export const op = z.looseObject({
  op: z.enum([
    "create_node",
    "remove_node",
    "update_node_data",
    "connect",
    "disconnect",
    "create_group",
    "set_group_members",
  ]),
});
export const patchInput = z.object({
  id,
  action: z.enum(["read", "validate", "apply"]).default("read"),
  expectedRevision: z.number().int().nonnegative().optional(),
  ops: z.array(op).max(128).default([]),
});
export const patchResult = z.object({
  template,
  issues: z.array(z.string()),
  applied: z.boolean(),
});
const workspaceId = z.string().min(1);
const summary = template.pick({ id: true, name: true, description: true, revision: true });
const progressSummary = z.object({
  completed: z.number().int(),
  total: z.number().int(),
  percent: z.number().int().nullable(),
});
const runSummary = run.pick({ id: true, title: true, status: true, updatedAt: true }).extend({
  attention: workflowAttention.optional(),
  progress: progressSummary.optional(),
});
export const workflowList = defineRpc({
  name: "workflow.list",
  input: z.object({ workspaceId, includeProgress: z.boolean().optional() }),
  output: z.object({
    templates: z.array(summary),
    runs: z.array(runSummary),
  }),
});
const workflowTask = runSummary.extend({
  workspaceId,
  provider: z.string().optional(),
  createdAt: z.string().optional(),
  stageCount: z.number().int().nonnegative().optional(),
  stages: z
    .array(
      z.object({
        id,
        label: z.string(),
        status: step.shape.status,
        attention: workflowAttention.optional(),
      }),
    )
    .optional(),
});
export type WorkflowTask = z.output<typeof workflowTask>;
export const workflowTasks = defineRpc({
  name: "workflow.tasks",
  input: z.object({ workspaceIds: z.array(workspaceId).max(5000) }),
  output: z.object({ tasks: z.array(workflowTask) }),
});
export const workflowRead = defineRpc({
  name: "workflow.read",
  input: z.object({ id }),
  output: template,
});
export const workflowNew = defineRpc({
  name: "workflow.new",
  input: z.object({ name: template.shape.name }),
  output: template,
});
export const workflowImport = defineRpc({
  name: "workflow.import",
  input: z.object({ document: z.json() }),
  output: template,
});
export const workflowSave = defineRpc({
  name: "workflow.save",
  input: z.object({ template }),
  output: patchResult,
});
export const workflowPatch = defineRpc({
  name: "workflow.patch",
  input: patchInput,
  output: patchResult,
});
export const workflowDelete = defineRpc({
  name: "workflow.delete",
  input: z.object({ id, revision: z.number().int().nonnegative() }),
  output: z.object({ removed: z.literal(true) }),
});
export const workflowStart = defineRpc({
  name: "workflow.start",
  input: z.object({
    id,
    workspaceId,
    provider: z
      .string()
      .trim()
      .min(1)
      .max(200)
      .regex(/^[^/\s]+\/.+$/, "Use provider/model format")
      .optional(),
    profileId: z.string().trim().min(1).max(200).optional(),
    prompt: z.string().trim().min(1).max(32768),
  }),
  output: run,
});
export const workflowRun = defineRpc({
  name: "workflow.run",
  input: z.object({ id, workspaceId }),
  output: run,
});
export const workflowControl = defineRpc({
  name: "workflow.control",
  input: z.object({ id, workspaceId, action: z.enum(["pause", "resume", "cancel", "retry"]) }),
  output: run,
});
export const workflowConfigureCodexMode = defineRpc({
  name: "workflow.configure-codex-mode",
  input: z.object({ id, workspaceId, modeId: codexMode }),
  output: run,
});
