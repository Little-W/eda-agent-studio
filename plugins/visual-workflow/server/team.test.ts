import type { PaseoAgent, PaseoApi } from "@getpaseo/client";
import type { PluginServerContext, PluginSessionOpenRequest } from "@getpaseo/plugin/server";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, onTestFinished, test } from "vitest";
import { teamView, type Team } from "../shared/team.js";
import { TeamStore } from "./store.js";
import { registerTeam, teamLabel, workflowLabel } from "./team.js";

const workspaceId = "workspace";
const parent = "paseo.parent-agent-id";
const parentServer = "paseo.parent-server-id";

function makeAgent(
  title: string,
  labels: Record<string, string> = {},
  options: Partial<Pick<PaseoAgent, "workspaceId" | "archivedAt" | "background" | "internal">> = {},
) {
  return { id: randomUUID(), workspaceId, title, status: "idle", labels, ...options } as PaseoAgent;
}

async function setup(agents: PaseoAgent[], directoryAgents = agents) {
  const directory = await mkdtemp(join(tmpdir(), "paseo-team-store-"));
  onTestFinished(() => rm(directory, { recursive: true, force: true }));
  let handler!: (
    input: { agentId: string; workspaceId: string },
    context: { paseo: PaseoApi },
  ) => Promise<unknown>;
  let onOpen!: (input: {
    request: PluginSessionOpenRequest;
  }) => Promise<PluginSessionOpenRequest | undefined>;
  const server = {
    addHook(name: string, hook: typeof onOpen) {
      expect(name).toBe("agent.open.before");
      onOpen = hook;
    },
    handle(contract: typeof teamView, registered: typeof handler) {
      expect(contract).toBe(teamView);
      handler = registered;
    },
  } as unknown as PluginServerContext;
  const team = registerTeam(server, directory);
  const paseo = {
    agents: {
      ref(id: string) {
        return {
          address: { agentId: id, serverId: "local" },
          refresh: async () => {
            const candidate = agents.find((item) => item.id === id);
            return candidate ? { agent: candidate } : null;
          },
        };
      },
      list: async ({
        filter,
        page,
      }: {
        filter: { labels: Record<string, string> };
        page: { cursor?: string };
      }) => {
        const matches = directoryAgents.filter(
          (item) => item.labels[parent] === filter.labels[parent],
        );
        const index = Number(page.cursor ?? 0);
        return {
          entries: matches.slice(index, index + 1).map((agent) => ({ agent })),
          pageInfo: { nextCursor: index + 1 < matches.length ? String(index + 1) : null },
        };
      },
    },
  } as unknown as PaseoApi;
  const view = async (agentId: string, requestedWorkspaceId = workspaceId) =>
    teamView.output.parse(await handler({ agentId, workspaceId: requestedWorkspaceId }, { paseo }));
  async function call(agent: PaseoAgent, name: string, input: unknown) {
    const request: PluginSessionOpenRequest = {
      agentId: agent.id,
      workspaceId: agent.workspaceId ?? null,
      purpose: "interactive",
      reason: "create",
      provider: "codex",
      cwd: "/workspace",
      title: agent.title,
      background: false,
      labels: agent.labels,
      metadata: {},
      tools: [],
      env: {},
      mcpServers: {},
    };
    const registration = await onOpen({ request });
    const tool = registration?.tools.find((item) => item.name === name);
    if (!tool) throw new Error(`Missing tool: ${name}`);
    return tool.execute(tool.input.parse(input), {
      paseo,
      signal: new AbortController().signal,
      agent: {
        id: agent.id,
        workspaceId: request.workspaceId,
        parentAgentId: agent.labels[parent] ?? null,
        provider: request.provider,
        cwd: request.cwd,
        title: request.title,
        background: request.background,
        metadata: {},
      },
    });
  }
  onTestFinished(() => team.close());
  return { team, view, call, store: new TeamStore(join(directory, "teams")) };
}

test("lists existing conversations across descendant levels without a team label or stored board", async () => {
  const lead = makeAgent("Parent");
  const child = makeAgent("Child", { [parent]: lead.id });
  const sibling = makeAgent("Sibling", { [parent]: lead.id });
  const nested = makeAgent("Nested child", { [parent]: child.id, [parentServer]: "local" });
  const unrelated = makeAgent("Unrelated");
  const { view, store } = await setup([lead, child, sibling, nested, unrelated]);

  const expected = {
    leadId: lead.id,
    revision: 0,
    members: [lead, child, sibling, nested].map(({ id }) => ({ agentId: id, state: "active" })),
    tasks: [],
  };
  expect(await view(lead.id)).toMatchObject(expected);
  expect(await view(nested.id)).toMatchObject(expected);
  expect(await view(unrelated.id)).toBeNull();
  expect(await store.read(lead.id)).toBeNull();
});

test("keeps verified intermediate conversations that are not yet listed in the directory", async () => {
  const lead = makeAgent("Parent");
  const child = makeAgent("Initializing child", { [parent]: lead.id });
  const nested = makeAgent("Nested child", { [parent]: child.id });
  const { view } = await setup([lead, child, nested], [lead, nested]);

  expect(await view(nested.id)).toMatchObject({
    leadId: lead.id,
    members: [lead, child, nested].map(({ id }) => ({ agentId: id })),
  });
});

test("shows same-host relatives across workspaces without sharing or combining task boards", async () => {
  const other = "another-workspace";
  const lead = makeAgent("Parent");
  const child = makeAgent(
    "Child in another workspace",
    { [parent]: lead.id },
    { workspaceId: other },
  );
  const nested = makeAgent("Nested child", { [parent]: child.id }, { workspaceId: other });
  const reentry = makeAgent("Descendant back in the first workspace", { [parent]: nested.id });
  const { view, call } = await setup([lead, child, nested, reentry]);

  const initial = await view(lead.id);
  expect(initial).toMatchObject({
    leadId: lead.id,
    members: [
      { agentId: lead.id },
      ...[child, nested, reentry].map(({ id }) => ({ agentId: id, readOnly: true })),
    ],
    tasks: [],
  });
  expect(initial?.members[0]?.readOnly).toBeUndefined();
  expect(await view(child.id)).toBeNull();
  expect(await view(nested.id, other)).toMatchObject({
    leadId: child.id,
    members: [
      { agentId: child.id },
      { agentId: nested.id },
      { agentId: lead.id, readOnly: true },
      { agentId: reentry.id, readOnly: true },
    ],
    tasks: [],
  });
  expect(await view(reentry.id)).toMatchObject({ leadId: reentry.id, tasks: [] });

  const localTask = await call(lead, "team_task_create", { title: "Parent's task" });
  expect(localTask.structuredContent).toMatchObject({ id: "task-1" });
  expect(
    await call(lead, "team_task_update", {
      id: "task-1",
      expectedRevision: 1,
      action: "assign",
      owner: initial?.members[1]?.name,
    }),
  ).toMatchObject({ isError: true, text: expect.stringContaining("member") });
  expect(await call(nested, "team_task_get", { task_id: "task-1" })).toMatchObject({
    isError: true,
    text: "Team task not found",
  });
  const externalTask = await call(nested, "team_task_create", { title: "Child's task" });
  expect(externalTask.structuredContent).toMatchObject({ id: "task-1", title: "Child's task" });
  expect(await view(lead.id)).toMatchObject({ tasks: [{ title: "Parent's task" }] });
  expect(await view(nested.id, other)).toMatchObject({ tasks: [{ title: "Child's task" }] });
  expect((await call(nested, "team_list", {})).structuredContent).toMatchObject({
    leadId: child.id,
    members: [{ agentId: child.id }, { agentId: nested.id }],
    tasks: [{ title: "Child's task" }],
  });
});

test("excludes archived, hidden and different-host conversations", async () => {
  const lead = makeAgent("Parent");
  const child = makeAgent("Child", { [parent]: lead.id });
  const archived = makeAgent("Archived", { [parent]: lead.id }, { archivedAt: "2026-12-08" });
  const hidden = makeAgent("Hidden", { [parent]: lead.id }, { background: true });
  const internal = makeAgent("Internal", { [parent]: lead.id }, { internal: true });
  const remote = makeAgent("Remote child", { [parent]: lead.id, [parentServer]: "remote" });
  const labelOnly = makeAgent("No parent relationship", { [teamLabel]: lead.id });
  const { view } = await setup([lead, child, archived, hidden, internal, remote, labelOnly]);

  expect(await view(lead.id)).toMatchObject({
    members: [{ agentId: lead.id }, { agentId: child.id }],
  });
  for (const agent of [archived, hidden, internal, remote, labelOnly]) {
    expect(await view(agent.id)).toBeNull();
  }
  lead.archivedAt = "2026-12-08";
  expect(await view(child.id)).toBeNull();
});

test("preserves saved member names while keeping workflow teams separate from conversation teams", async () => {
  const oldLead = makeAgent("Conversation");
  const oldMember = makeAgent("Reviewer title", { [parent]: oldLead.id, [teamLabel]: oldLead.id });
  const flowLead = makeAgent("Flow coordinator", {
    [parent]: oldLead.id,
    [workflowLabel]: "flow-run",
  });
  const flowRole = makeAgent("Workflow role", {
    [parent]: flowLead.id,
    [teamLabel]: flowLead.id,
    [workflowLabel]: "flow-run",
  });
  const extra = makeAgent("Additional subagent", {
    [parent]: flowLead.id,
    [teamLabel]: flowLead.id,
    [workflowLabel]: "flow-run",
  });
  const { team, store, view } = await setup([oldLead, oldMember, flowLead, flowRole, extra]);
  const old: Team = {
    leadId: oldLead.id,
    workspaceId,
    revision: 3,
    nextTask: 2,
    members: [
      { agentId: oldLead.id, name: "lead", role: "Team lead", state: "active" },
      { agentId: oldMember.id, name: "reviewer", role: "Review", state: "active" },
    ],
    tasks: [
      {
        id: "task-1",
        title: "Previously assigned task",
        details: "",
        revision: 2,
        dependencies: [],
        writeScopes: [],
        state: "in_progress",
        owner: "reviewer",
      },
    ],
  };
  await store.update(oldLead.id, () => ({ team: old, result: null }));
  await team.createLead(flowLead.id, workspaceId);
  await team.provisionMember(flowLead.id, flowRole.id, "Review stage", async () => {});
  expect(await view(oldMember.id)).toMatchObject({
    leadId: oldLead.id,
    revision: 4,
    members: [
      { agentId: oldLead.id },
      { agentId: oldMember.id, name: "reviewer", title: "Reviewer title" },
    ],
    tasks: [{ id: "task-1", owner: "reviewer" }],
  });
  expect(await view(flowRole.id)).toMatchObject({
    leadId: flowLead.id,
    members: [{ agentId: flowLead.id }, { agentId: flowRole.id }],
    tasks: [],
  });
  expect(await view(extra.id)).toBeNull();
  expect(await view(oldLead.id)).toMatchObject({ revision: 4 });
});
