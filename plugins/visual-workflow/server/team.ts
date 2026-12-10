import { join } from "node:path";
import {
  defineAgentTool,
  type AgentToolContext,
  type PluginServerContext,
} from "@getpaseo/plugin/server";
import { z } from "zod";
import { editTask, teamGraphView, teamView, type Task, type Team } from "../shared/team.js";
import * as board from "./board.js";
import type { PaseoAgent, PaseoApi } from "./paseo-types.js";
import { readProviderChildren } from "./provider-children.js";
import { TeamStore } from "./store.js";
import {
  createTaskInput,
  createTeamTask,
  listTeamTasks,
  updateTaskInput,
  updateTeamTask,
} from "./team-tools.js";

const parentAgentLabel = "paseo.parent-agent-id";
const parentServerLabel = "paseo.parent-server-id";
export const teamLabel = "agent-team/lead";
export const workflowLabel = "visual-workflow/run";

interface Membership {
  key: string;
  lead: PaseoAgent;
  agents: Map<string, PaseoAgent>;
  stored: Team | null;
  workflow: boolean;
  related?: PaseoAgent[];
}

function managedParentId(agent: PaseoAgent, serverId: string): string | undefined {
  const parentServer = agent.labels[parentServerLabel];
  if (parentServer && parentServer !== serverId) return undefined;
  return agent.labels[parentAgentLabel];
}

function eligible(agent: PaseoAgent | null, workspaceId?: string): agent is PaseoAgent {
  return (
    !!agent?.workspaceId &&
    (workspaceId === undefined || agent.workspaceId === workspaceId) &&
    !agent.archivedAt &&
    !agent.background &&
    !agent.internal
  );
}

function emptyTeam(leadId: string, workspaceId: string, role: string): Team {
  return {
    leadId,
    workspaceId,
    revision: 0,
    nextTask: 1,
    tasks: [],
    members: [{ name: "lead", agentId: leadId, role, state: "active" }],
  };
}

function memberName(agentId: string) {
  return `agent-${agentId.replaceAll("-", "")}`;
}

function currentMembers(membership: Membership, document: Team) {
  const known = new Map(document.members.map((member) => [member.agentId, member]));
  return [...membership.agents.values()].map((agent) => ({
    name:
      agent.id === membership.lead.id
        ? "lead"
        : (known.get(agent.id)?.name ?? memberName(agent.id)),
    agentId: agent.id,
    role: known.get(agent.id)?.role ?? agent.title ?? "Subagent",
    state: "active" as const,
  }));
}

function taskView(team: Team, row: Task) {
  const warnings = board.overlaps(team, row);
  return {
    ...row,
    ready: board.ready(team, row),
    overlaps: warnings,
    subject: row.title,
    description: row.details,
    status: row.state,
    blockedBy: row.dependencies,
    ownerName: row.owner ?? undefined,
    writeScopeWarnings: warnings,
  };
}

function taskViews(team: Team) {
  return team.tasks.filter((row) => row.state !== "deleted").map((row) => taskView(team, row));
}

export function registerTeam(server: PluginServerContext, dataDirectory: string) {
  const store = new TeamStore(join(dataDirectory, "teams"));
  const snapshot = async (paseo: PaseoApi, id: string) =>
    (await paseo.agents.ref(id).refresh())?.agent ?? null;

  async function children(paseo: PaseoApi, parentId: string, serverId: string) {
    const agents: PaseoAgent[] = [];
    let cursor: string | undefined;
    do {
      const page = await paseo.agents.list({
        filter: { labels: { [parentAgentLabel]: parentId } },
        page: { limit: 200, cursor },
        sort: [{ key: "created_at", direction: "asc" }],
      });
      for (const { agent } of page.entries) {
        if (eligible(agent) && managedParentId(agent, serverId) === parentId) {
          agents.push(agent);
        }
      }
      cursor = page.pageInfo.nextCursor ?? undefined;
    } while (cursor);
    return agents;
  }

  async function workflowTeam(
    paseo: PaseoApi,
    candidate: PaseoAgent,
    workspaceId: string,
    serverId: string,
    workflowId: string,
  ): Promise<Membership | null> {
    let lead = candidate;
    const leadId = candidate.labels[teamLabel] ?? candidate.id;
    if (leadId !== candidate.id) {
      if (managedParentId(candidate, serverId) !== leadId) return null;
      const parent = await snapshot(paseo, leadId);
      if (!eligible(parent, workspaceId) || parent.labels[workflowLabel] !== workflowId)
        return null;
      lead = parent;
    }
    const stored = await store.read(leadId);
    if (!stored || stored.workspaceId !== workspaceId) return null;
    const registered = new Set(
      stored.members.filter((item) => item.state !== "failed").map((item) => item.agentId),
    );
    if (!registered.has(candidate.id)) return null;
    const agents = new Map([[leadId, lead]]);
    for (const child of await children(paseo, leadId, serverId)) {
      if (
        child.workspaceId === workspaceId &&
        registered.has(child.id) &&
        child.labels[workflowLabel] === workflowId
      ) {
        agents.set(child.id, child);
      }
    }
    agents.set(candidate.id, candidate);
    return { key: leadId, lead, agents, stored, workflow: true };
  }

  async function conversationTeam(
    paseo: PaseoApi,
    candidate: PaseoAgent,
    workspaceId: string,
    serverId: string,
    includeRelated: boolean,
  ): Promise<Membership | null> {
    const childLists = new Map<string, Promise<PaseoAgent[]>>();
    function listChildren(parentId: string) {
      let list = childLists.get(parentId);
      if (!list) {
        list = children(paseo, parentId, serverId);
        childLists.set(parentId, list);
      }
      return list;
    }
    const snapshots = new Map([[candidate.id, Promise.resolve<PaseoAgent | null>(candidate)]]);
    function getAgent(id: string) {
      let result = snapshots.get(id);
      if (!result) {
        result = snapshot(paseo, id);
        snapshots.set(id, result);
      }
      return result;
    }

    async function family(scope?: string) {
      let lead = candidate;
      const visited = new Set([lead.id]);
      const pathChildren = new Map<string, PaseoAgent>();
      for (
        let parentId = managedParentId(lead, serverId);
        parentId;
        parentId = managedParentId(lead, serverId)
      ) {
        if (visited.has(parentId)) return null;
        visited.add(parentId);
        const parent = await getAgent(parentId);
        if (!eligible(parent, scope)) break;
        if (parent.labels[workflowLabel]) {
          if (scope !== undefined) return null;
          break;
        }
        pathChildren.set(parentId, lead);
        lead = parent;
      }
      const agents = new Map([[lead.id, lead]]);
      // Maps preserve insertion order, so newly added descendants are visited as well.
      for (const parentId of agents.keys()) {
        for (const child of await listChildren(parentId)) {
          if (!eligible(child, scope) || child.labels[workflowLabel] || agents.has(child.id))
            continue;
          agents.set(child.id, child);
        }
        // A newly started conversation can be available by ID before it appears in the directory.
        const pathChild = pathChildren.get(parentId);
        if (pathChild && !agents.has(pathChild.id)) agents.set(pathChild.id, pathChild);
      }
      return { lead, agents };
    }

    const local = await family(workspaceId);
    if (!local) return null;
    const { lead, agents } = local;
    const stored = await store.read(lead.id);
    if (stored && stored.workspaceId !== workspaceId) return null;
    const all = includeRelated ? await family() : null;
    const related = all && [...all.agents.values()].filter((agent) => !agents.has(agent.id));
    return { key: lead.id, lead, agents, stored, workflow: false, related: related ?? undefined };
  }

  async function readCandidate(paseo: PaseoApi, agentId: string, workspaceId: string) {
    const handle = paseo.agents.ref(agentId);
    const candidate = (await handle.refresh())?.agent ?? null;
    if (!eligible(candidate, workspaceId)) return null;
    return { candidate, serverId: handle.address.serverId };
  }

  async function resolveTeam(
    paseo: PaseoApi,
    { candidate, serverId }: NonNullable<Awaited<ReturnType<typeof readCandidate>>>,
    workspaceId: string,
    includeRelated = false,
  ) {
    const workflowId = candidate.labels[workflowLabel];
    return workflowId
      ? workflowTeam(paseo, candidate, workspaceId, serverId, workflowId)
      : conversationTeam(paseo, candidate, workspaceId, serverId, includeRelated);
  }

  async function readTeam(paseo: PaseoApi, agentId: string, workspaceId: string) {
    const target = await readCandidate(paseo, agentId, workspaceId);
    if (!target) return null;
    const team = await resolveTeam(paseo, target, workspaceId, true);
    return {
      ...target,
      team: team && (team.stored || team.agents.size > 1 || team.related?.length) ? team : null,
    };
  }

  function docFor(team: Membership) {
    return team.stored ?? emptyTeam(team.key, team.lead.workspaceId!, "Team lead");
  }

  function view(team: Membership) {
    const document = docFor(team);
    const current = currentMembers(team, document);
    const members = current.map((member) => {
      const agent = team.agents.get(member.agentId)!;
      return Object.assign(member, { status: agent.status, title: agent.title ?? null });
    });
    const pending = team.workflow
      ? document.members
          .filter((member) => member.state !== "active" && !team.agents.has(member.agentId))
          .map(({ agentId, name, role, state, error }) => ({
            agentId,
            name,
            role,
            state,
            error,
            status: state,
            title: null,
          }))
      : [];
    const related = (team.related ?? []).map((agent) => ({
      agentId: agent.id,
      name: memberName(agent.id),
      role: "Subagent",
      state: "active" as const,
      status: agent.status,
      title: agent.title ?? null,
      readOnly: true as const,
    }));
    return {
      leadId: team.key,
      revision: document.revision,
      members: [...members, ...pending, ...related],
      tasks: taskViews(document),
    };
  }

  async function fromTool({ agent, paseo }: AgentToolContext) {
    const target =
      agent.workspaceId && !agent.background
        ? await readCandidate(paseo, agent.id, agent.workspaceId)
        : null;
    const team =
      target && agent.workspaceId ? await resolveTeam(paseo, target, agent.workspaceId) : null;
    if (!team) throw new Error("Agent is not an active member of a team in this workspace");
    return team;
  }

  function writeBoard<T>(
    team: Membership,
    agentId: string,
    change: (document: Team, actor: string, activeMembers: Set<string>) => T,
  ) {
    return store.update(team.key, (stored) => {
      const document = stored ?? docFor(team);
      if (document.workspaceId !== team.lead.workspaceId)
        throw new Error("Team is not in this workspace");
      const members = currentMembers(team, document);
      const actor = members.find((item) => item.agentId === agentId);
      if (!actor) throw new Error("Agent is not an active member of this team");
      for (const member of members) {
        if (!document.members.some((item) => item.agentId === member.agentId)) {
          document.members.push(member);
        }
      }
      return {
        team: document,
        result: change(document, actor.name, new Set(members.map((member) => member.name))),
      };
    });
  }

  function tool<Schema extends z.ZodType>(
    name: string,
    description: string,
    input: Schema,
    execute: (
      input: z.output<Schema>,
      context: AgentToolContext,
      team: Membership,
    ) => Promise<unknown>,
  ) {
    return defineAgentTool({
      name,
      description,
      input,
      async execute(value, context) {
        try {
          const result = await execute(value, context, await fromTool(context));
          return { text: JSON.stringify(result), structuredContent: result };
        } catch (error) {
          return { isError: true, text: error instanceof Error ? error.message : String(error) };
        }
      },
    });
  }

  const tools = [
    tool(
      "team_list",
      "Read the Paseo team roster and shared task board. Members include their agent IDs for Paseo communication tools.",
      z.object({}),
      async (_, __, team) => view(team),
    ),
    tool(
      "team_task_list",
      "List shared tasks with ownership, readiness and revisions.",
      listTeamTasks,
      async ({ status, owner, ready, cursor, limit }, _, team) => {
        const tasks = taskViews(docFor(team)).filter(
          (task) =>
            (!status || task.state === status) &&
            (!owner || task.owner === (owner === "unowned" ? null : owner)) &&
            (ready === undefined || ready === task.ready),
        );
        return {
          tasks: tasks.slice(cursor, cursor + limit),
          nextCursor: cursor + limit < tasks.length ? cursor + limit : undefined,
        };
      },
    ),
    tool(
      "team_task_get",
      "Read the current revision and details of one shared task.",
      z.object({ task_id: editTask.shape.id }),
      async ({ task_id }, _, team) => {
        const task = taskViews(docFor(team)).find((row) => row.id === task_id);
        if (!task) throw new Error("Team task not found");
        return task;
      },
    ),
    tool(
      "team_task_create",
      "Create a shared task. Dependencies must exist before they can be referenced.",
      createTeamTask,
      (input, { agent }, team) =>
        writeBoard(team, agent.id, (document) =>
          taskView(document, board.create(document, createTaskInput(input))),
        ),
    ),
    tool(
      "team_task_update",
      "Update a shared task using its current revision. Use the member name from team_list when assigning an owner.",
      updateTeamTask,
      (input, { agent }, team) =>
        writeBoard(team, agent.id, (document, actor, activeMembers) =>
          taskView(document, board.edit(document, actor, updateTaskInput(input), activeMembers)),
        ),
    ),
  ];

  server.addHook("agent.open.before", async ({ request }) => {
    if (request.purpose !== "interactive" || !request.workspaceId || request.background) return;
    const guidance = request.labels[workflowLabel]
      ? "The workflow runner dispatches the roles configured by the graph. Use team_list and the team_task tools when a shared task board is useful."
      : "When delegation helps with the task or the user suggests it, use Paseo create_agent to start subagents and send_agent_prompt to coordinate. Use team_list to inspect the team and the team_task tools to share assignments when useful.";
    return {
      ...request,
      tools: [...request.tools, ...tools],
      appendSystemPrompt: [...(request.appendSystemPrompt ?? []), guidance],
    };
  });

  async function visibleTeam(result: NonNullable<Awaited<ReturnType<typeof readTeam>>>) {
    const { team, candidate } = result;
    const agents = team?.agents ?? new Map([[candidate.id, candidate]]);
    const providerChildren = await readProviderChildren(dataDirectory, agents.keys());
    if (!team && !providerChildren.length) return null;
    const displayed = view(
      team ?? {
        key: candidate.id,
        lead: candidate,
        agents,
        stored: null,
        workflow: false,
      },
    );
    return {
      ...displayed,
      ...(providerChildren.length ? { providerChildren } : {}),
    };
  }

  server.handle(teamView, async (input, { paseo }) => {
    const result = await readTeam(paseo, input.agentId, input.workspaceId);
    return result && visibleTeam(result);
  });

  return {
    async graph(paseo: PaseoApi, agentId: string, workspaceId: string) {
      const result = await readTeam(paseo, agentId, workspaceId);
      if (!result) return null;
      const conversation = {
        id: result.candidate.id,
        title: result.candidate.title || "Conversation",
      };
      const current = await visibleTeam(result);
      if (!current) return { team: null, conversation };
      const { team, candidate, serverId } = result;
      const agents = new Map(team?.agents ?? [[candidate.id, candidate]]);
      for (const agent of team?.related ?? []) agents.set(agent.id, agent);
      return {
        conversation,
        team: teamGraphView.parse({
          ...current,
          members: current.members.map((member) => {
            const agent = agents.get(member.agentId);
            const parent = agent && managedParentId(agent, serverId);
            return Object.assign(member, {
              parentAgentId:
                parent && parent !== member.agentId && agents.has(parent) ? parent : null,
            });
          }),
        }),
      };
    },
    async createLead(leadId: string, workspaceId: string) {
      if (await store.read(leadId)) return;
      await store.update(leadId, (current) => ({
        team: current ?? emptyTeam(leadId, workspaceId, "Workflow lead"),
        result: null,
      }));
    },
    async provisionMember<T>(
      leadId: string,
      agentId: string,
      role: string,
      create: () => Promise<T>,
    ) {
      async function record(state: "provisioning" | "active" | "failed", error?: string) {
        await store.update(leadId, (current) => {
          if (!current) throw new Error("Workflow lead not found");
          const existing = current.members.find((row) => row.agentId === agentId);
          if (existing) {
            existing.state = state;
            existing.error = error;
          } else {
            current.members.push({ name: memberName(agentId), agentId, role, state, error });
          }
          return { team: current, result: null };
        });
      }
      await record("provisioning");
      let result: T;
      try {
        result = await create();
      } catch (error) {
        await record("failed", error instanceof Error ? error.message : String(error));
        throw error;
      }
      await record("active");
      return result;
    },
    close: () => store.settled(),
  };
}
