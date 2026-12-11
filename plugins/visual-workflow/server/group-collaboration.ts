import { createHash, randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import {
  defineAgentTool,
  type AgentToolContext,
  type PluginServerContext,
} from "@getpaseo/plugin/server";
import { z } from "zod";
import {
  collaborationMessage,
  collaborationTask,
  groupCollaborationMessageSend,
  groupCollaborationTaskCreate,
  groupCollaborationTaskUpdate,
  groupCollaborationView,
} from "../shared/group-collaboration.js";
import type { Run, Step } from "../shared/workflows.js";
import { compile } from "./graphs.js";
import { afterSettled, writePrivateJson } from "./records.js";
import type { PaseoAgent, PaseoApi } from "./paseo-types.js";
import { callerWorkflow, workflowGroupsForAgent } from "./workflow-tools.js";
import type { Runner } from "./runner.js";
import { workflowLabel } from "./team.js";

const docSchema = z.object({
  runId: z.string().uuid(),
  groupId: z.string().min(1).max(128),
  revision: z.number().int().nonnegative(),
  tasks: z.array(collaborationTask),
  messages: z.array(collaborationMessage),
});
type GroupDocument = z.infer<typeof docSchema>;
interface GroupMember {
  agentId: string;
  title: string;
  status: string;
}
interface GroupInfo {
  groupId: string;
  label: string;
  members: GroupMember[];
}

class GroupCollaborationStore {
  private readonly pending = new Map<string, Promise<unknown>>();

  constructor(private readonly directory: string) {}

  private location(runId: string, groupId: string) {
    const key = createHash("sha256")
      .update(JSON.stringify([runId, groupId]))
      .digest("hex");
    return join(this.directory, runId, `${key}.json`);
  }

  async read(runId: string, groupId: string): Promise<GroupDocument> {
    try {
      const value = docSchema.parse(
        JSON.parse(await readFile(this.location(runId, groupId), "utf8")),
      );
      if (value.runId !== runId || value.groupId !== groupId)
        throw new Error("Unexpected group collaboration identity");
      return value;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT")
        return { runId, groupId, revision: 0, tasks: [], messages: [] };
      throw error;
    }
  }

  async update<T>(runId: string, groupId: string, change: (document: GroupDocument) => T) {
    const key = `${runId}:${groupId}`;
    const work = afterSettled(this.pending.get(key) ?? Promise.resolve(), async () => {
      const document = await this.read(runId, groupId);
      const result = change(document);
      document.revision++;
      await writePrivateJson(this.location(runId, groupId), docSchema.parse(document));
      return result;
    });
    this.pending.set(key, work);
    try {
      return await work;
    } finally {
      if (this.pending.get(key) === work) this.pending.delete(key);
    }
  }

  settled() {
    return Promise.allSettled(this.pending.values());
  }
}

function groupInfos(run: Run): GroupInfo[] {
  const plan = compile(run.template);
  const groups: GroupInfo[] = [];
  for (const [groupId, entries] of Object.entries(run.groupAgents)) {
    const node = plan.steps.get(groupId);
    const members = Object.entries(entries).flatMap(([roleId, step]) => {
      if (!step.agentId) return [];
      const title = run.managed?.groups[groupId]?.members[roleId]?.label;
      return [
        {
          agentId: step.agentId,
          title: title || String(plan.steps.get(roleId)?.data.label || step.agentId),
          status: step.status,
        },
      ];
    });
    if (!members.length) continue;
    groups.push({
      groupId,
      label: String(node?.data.label || groupId),
      members,
    });
  }
  return groups;
}

function allowedGroups(run: Run, agentId: string, isLead: boolean) {
  const all = groupInfos(run);
  if (isLead) return all;
  const membership = new Set(workflowGroupsForAgent(run, agentId));
  return all.filter((group) => membership.has(group.groupId));
}

function requireGroup(run: Run, agentId: string, isLead: boolean, groupId: string) {
  const group = allowedGroups(run, agentId, isLead).find((item) => item.groupId === groupId);
  if (!group) throw new Error("This agent is not authorized for that workflow group.");
  return group;
}

async function rpcViewer(paseo: PaseoApi, runner: Runner, agentId: string, workspaceId: string) {
  const target = paseo.agents.ref(agentId);
  const current = (await target.refresh())?.agent as PaseoAgent | undefined;
  if (!current || current.archivedAt || current.workspaceId !== workspaceId || current.background)
    return null;
  const runId = current.labels[workflowLabel];
  if (!runId) return null;
  const run = await runner.get(runId, workspaceId).catch(() => null);
  if (
    !run ||
    (run.teamLeadId !== agentId &&
      !Object.values(run.groupAgents).some((group) =>
        Object.values(group).some((step) => step.agentId === agentId),
      ))
  )
    return null;
  const isLead = run.teamLeadId === agentId;
  const groups = allowedGroups(run, agentId, isLead);
  return groups.length || isLead ? { current, run, isLead, groups } : null;
}

async function broadcast(
  paseo: PaseoApi,
  run: Run,
  group: GroupInfo,
  senderId: string,
  content: string,
) {
  const deliveredTo: string[] = [];
  if (run.status === "paused" || run.status === "cancelled") return deliveredTo;
  for (const member of group.members) {
    if (member.agentId === senderId) continue;
    try {
      const handle = paseo.agents.ref(member.agentId);
      const current = (await handle.refresh())?.agent;
      if (
        !current ||
        current.archivedAt ||
        current.workspaceId !== run.workspaceId ||
        current.labels[workflowLabel] !== run.id
      )
        continue;
      await handle.send(`[Workflow group ${group.label}] ${content}`, {
        sourceAgentId: senderId,
        activeTurnBehavior: "steer",
      });
      deliveredTo.push(member.agentId);
    } catch {
      // Keep the durable group message available even when a member is temporarily unreachable.
    }
  }
  return deliveredTo;
}

export function registerGroupCollaboration(
  server: PluginServerContext,
  runner: Runner,
  dataDirectory: string,
) {
  const store = new GroupCollaborationStore(join(dataDirectory, "workflow-group-collaboration"));
  server.handle(groupCollaborationView, async ({ agentId, workspaceId }, { paseo }) => {
    const viewer = await rpcViewer(paseo, runner, agentId, workspaceId);
    if (!viewer) return null;
    const groups = await Promise.all(
      viewer.groups.map(async (group) => {
        const document = await store.read(viewer.run.id, group.groupId);
        return { ...group, tasks: document.tasks, messages: document.messages.slice(-100) };
      }),
    );
    return { runId: viewer.run.id, viewerAgentId: agentId, isLead: viewer.isLead, groups };
  });

  server.handle(groupCollaborationTaskCreate, async (input, { paseo }) => {
    const viewer = await rpcViewer(paseo, runner, input.agentId, input.workspaceId);
    if (!viewer) throw new Error("This agent is not in an active workflow in this workspace.");
    const group = requireGroup(viewer.run, input.agentId, viewer.isLead, input.groupId);
    const assignee = input.assignee ?? null;
    if (assignee && !group.members.some((member) => member.agentId === assignee))
      throw new Error("Assign the task to a member of this group.");
    return store.update(viewer.run.id, group.groupId, (document) => {
      const now = new Date().toISOString();
      const task = collaborationTask.parse({
        id: randomUUID(),
        title: input.title,
        details: input.details,
        state: "pending",
        assignee,
        createdBy: input.agentId,
        createdAt: now,
        updatedAt: now,
      });
      document.tasks.push(task);
      return task;
    });
  });

  server.handle(groupCollaborationTaskUpdate, async (input, { paseo }) => {
    const viewer = await rpcViewer(paseo, runner, input.agentId, input.workspaceId);
    if (!viewer) throw new Error("This agent is not in an active workflow in this workspace.");
    const group = requireGroup(viewer.run, input.agentId, viewer.isLead, input.groupId);
    if (input.assignee && !group.members.some((member) => member.agentId === input.assignee))
      throw new Error("Assign the task to a member of this group.");
    return store.update(viewer.run.id, group.groupId, (document) => {
      const task = document.tasks.find((item) => item.id === input.taskId);
      if (!task) throw new Error("Group task not found.");
      if (input.state) task.state = input.state;
      if (input.assignee !== undefined) task.assignee = input.assignee;
      task.updatedAt = new Date().toISOString();
      return task;
    });
  });

  server.handle(groupCollaborationMessageSend, async (input, { paseo }) => {
    const viewer = await rpcViewer(paseo, runner, input.agentId, input.workspaceId);
    if (!viewer) throw new Error("This agent is not in an active workflow in this workspace.");
    const group = requireGroup(viewer.run, input.agentId, viewer.isLead, input.groupId);
    const message = await store.update(viewer.run.id, group.groupId, (document) => {
      const item = collaborationMessage.parse({
        id: randomUUID(),
        senderAgentId: input.agentId,
        senderName: viewer.current.title || (viewer.isLead ? "Workflow lead" : "Group member"),
        content: input.content,
        createdAt: new Date().toISOString(),
      });
      document.messages.push(item);
      document.messages = document.messages.slice(-500);
      return item;
    });
    return {
      message,
      deliveredTo: await broadcast(paseo, viewer.run, group, input.agentId, input.content),
    };
  });

  function tool<T extends z.ZodType>(
    name: string,
    description: string,
    input: T,
    execute: (args: z.output<T>, context: AgentToolContext) => Promise<object>,
  ) {
    return defineAgentTool({
      name,
      description,
      input,
      async execute(args, context) {
        try {
          const value = await execute(args, context);
          return { text: JSON.stringify(value), structuredContent: value };
        } catch (error) {
          return { isError: true, text: error instanceof Error ? error.message : String(error) };
        }
      },
    });
  }

  async function toolScope(context: AgentToolContext, groupId?: string) {
    const { run, isLead } = await callerWorkflow(runner, context);
    const groups = allowedGroups(run, context.agent.id, isLead);
    let group = groups.length === 1 ? groups[0] : undefined;
    if (groupId) group = requireGroup(run, context.agent.id, isLead, groupId);
    if (!group) throw new Error("Specify one workflow group you belong to.");
    return { run, group };
  }

  const tools = [
    tool(
      "wf_group_list",
      "List workflow group IDs, labels, and members available to this agent. The workflow coordinator can inspect all groups.",
      z.object({}),
      async (_, context) => {
        const { run, isLead } = await callerWorkflow(runner, context);
        return { groups: allowedGroups(run, context.agent.id, isLead) };
      },
    ),
    tool(
      "wf_group_task_list",
      "List persisted tasks for one workflow group. You can access only your group unless you are the workflow coordinator.",
      z.object({ groupId: z.string().min(1).max(128).optional() }),
      async ({ groupId }, context) => {
        const { run, group } = await toolScope(context, groupId);
        return { groupId: group.groupId, tasks: (await store.read(run.id, group.groupId)).tasks };
      },
    ),
    tool(
      "wf_group_task_create",
      "Create and optionally assign a task within your workflow group.",
      z.object({
        groupId: z.string().min(1).max(128).optional(),
        title: z.string().trim().min(1).max(200),
        details: z.string().max(8000).default(""),
        assignee: z.string().uuid().nullable().optional(),
      }),
      async ({ groupId, title, details, assignee }, context) => {
        const { run, group } = await toolScope(context, groupId);
        if (assignee && !group.members.some((member) => member.agentId === assignee))
          throw new Error("Assign the task to a member of this group.");
        return store.update(run.id, group.groupId, (document) => {
          const now = new Date().toISOString();
          const task = collaborationTask.parse({
            id: randomUUID(),
            title,
            details,
            state: "pending",
            assignee: assignee ?? null,
            createdBy: context.agent.id,
            createdAt: now,
            updatedAt: now,
          });
          document.tasks.push(task);
          return task;
        });
      },
    ),
    tool(
      "wf_group_task_update",
      "Change task status or assignment in your workflow group.",
      z.object({
        groupId: z.string().min(1).max(128).optional(),
        taskId: z.string().uuid(),
        state: collaborationTask.shape.state.optional(),
        assignee: z.string().uuid().nullable().optional(),
      }),
      async ({ groupId, taskId, state, assignee }, context) => {
        const { run, group } = await toolScope(context, groupId);
        if (assignee && !group.members.some((member) => member.agentId === assignee))
          throw new Error("Assign the task to a member of this group.");
        return store.update(run.id, group.groupId, (document) => {
          const task = document.tasks.find((item) => item.id === taskId);
          if (!task) throw new Error("Group task not found.");
          if (state) task.state = state;
          if (assignee !== undefined) task.assignee = assignee;
          task.updatedAt = new Date().toISOString();
          return task;
        });
      },
    ),
    tool(
      "wf_group_message_list",
      "Read the persisted message history for your workflow group.",
      z.object({ groupId: z.string().min(1).max(128).optional() }),
      async ({ groupId }, context) => {
        const { run, group } = await toolScope(context, groupId);
        return {
          groupId: group.groupId,
          messages: (await store.read(run.id, group.groupId)).messages.slice(-100),
        };
      },
    ),
    tool(
      "wf_group_message_send",
      "Send a persisted message to the other active members of your workflow group.",
      z.object({
        groupId: z.string().min(1).max(128).optional(),
        content: z.string().trim().min(1).max(4000),
      }),
      async ({ groupId, content }, context) => {
        const { run, group } = await toolScope(context, groupId);
        const message = await store.update(run.id, group.groupId, (document) => {
          const item = collaborationMessage.parse({
            id: randomUUID(),
            senderAgentId: context.agent.id,
            senderName: context.agent.title || "Group member",
            content,
            createdAt: new Date().toISOString(),
          });
          document.messages.push(item);
          document.messages = document.messages.slice(-500);
          return item;
        });
        return {
          message,
          deliveredTo: await broadcast(context.paseo, run, group, context.agent.id, content),
        };
      },
    ),
  ];

  server.addHook("agent.open.before", async ({ request }) => {
    if (
      request.purpose !== "interactive" ||
      request.background ||
      !request.workspaceId ||
      !request.labels[workflowLabel]
    )
      return;
    const run = await runner
      .get(request.labels[workflowLabel], request.workspaceId)
      .catch(() => null);
    if (!run) return;
    const lead = run.teamLeadId === request.agentId;
    const member = Object.values(run.groupAgents).some((group) =>
      Object.values(group).some((step: Step) => step.agentId === request.agentId),
    );
    if (!lead && !member) return;
    return { ...request, tools: [...request.tools, ...tools] };
  });

  return { close: () => store.settled() };
}
