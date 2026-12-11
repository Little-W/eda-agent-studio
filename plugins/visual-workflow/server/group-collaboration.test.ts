import type { PaseoAgent, PaseoAgentSendOptions, PaseoApi } from "@getpaseo/client";
import type { PluginServerContext, PluginSessionOpenRequest } from "@getpaseo/plugin/server";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, onTestFinished, test } from "vitest";
import { draft } from "./graphs.js";
import { registerGroupCollaboration } from "./group-collaboration.js";
import type { Run } from "../shared/workflows.js";
import { groupCollaboration } from "../shared/group-collaboration.js";
import type { Runner } from "./runner.js";
import { workflowRunTools } from "./workflow-tools.js";

const workspaceId = "workspace-group-collaboration";
const workflowLabel = "visual-workflow/run";
type TestHandler = (input: unknown, context: { paseo: PaseoApi }) => Promise<unknown>;

function fixture() {
  const ids = {
    run: randomUUID(),
    lead: randomUUID(),
    first: randomUUID(),
    second: randomUUID(),
    other: randomUUID(),
    solo: randomUUID(),
  };
  const template = draft("Group collaboration");
  const role = template.nodes.find((node) => node.id === "role")!;
  template.nodes.push(
    { ...role, id: "reviewer", data: { ...role.data, label: "Reviewer" } },
    { ...role, id: "other-role", data: { ...role.data, label: "Other group member" } },
    {
      id: "review-group",
      kind: "group",
      data: { label: "Review group", memberIds: ["role", "reviewer"] },
      position: { x: 0, y: 0 },
    },
    {
      id: "other-group",
      kind: "group",
      data: { label: "Other group", memberIds: ["other-role"] },
      position: { x: 0, y: 160 },
    },
  );
  template.lines = [
    { ...template.lines[0]!, id: "start-review", target: "review-group" },
    { ...template.lines[1]!, id: "review-other", source: "review-group", target: "other-group" },
    { ...template.lines[1]!, id: "other-end", source: "other-group", target: "end" },
  ];
  const run: Run = {
    id: ids.run,
    workspaceId,
    title: "Group collaboration test",
    cwd: "/workspace",
    template,
    provider: "codex",
    prompt: "Test group collaboration",
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    status: "running",
    teamLeadId: ids.lead,
    steps: {
      "solo-role": { status: "running", attempt: 1, agentId: ids.solo, messageId: randomUUID() },
    },
    groupAgents: {
      "review-group": {
        role: { status: "running", attempt: 1, agentId: ids.first, messageId: randomUUID() },
        reviewer: { status: "running", attempt: 1, agentId: ids.second, messageId: randomUUID() },
      },
      "other-group": {
        "other-role": {
          status: "running",
          attempt: 1,
          agentId: ids.other,
          messageId: randomUUID(),
        },
      },
    },
    links: {},
    forced: [],
    retried: {},
    managed: {
      leadMessageId: randomUUID(),
      groups: {
        "review-group": {
          modules: ["module-a"],
          members: { role: { moduleId: "module-a", label: "Assigned module A" } },
          approved: {},
        },
      },
      decisions: {},
      consumed: {},
      instructions: {},
    },
  };
  const agents = [
    [ids.lead, "Workflow lead"],
    [ids.first, "Reviewer one"],
    [ids.second, "Reviewer two"],
    [ids.other, "Other group member"],
    [ids.solo, "Unassigned workflow role"],
  ].map(
    ([id, title]) =>
      ({
        id,
        title,
        workspaceId,
        status: "running",
        labels: { [workflowLabel]: ids.run },
      }) as PaseoAgent,
  );
  return { ids, run, agents };
}

async function setup() {
  const directory = await mkdtemp(join(tmpdir(), "paseo-group-collaboration-"));
  onTestFinished(() => rm(directory, { recursive: true, force: true }));
  const { ids, run, agents } = fixture();
  const sent: Array<{ to: string; content: string; options?: PaseoAgentSendOptions }> = [];
  const paseo = {
    agents: {
      ref(id: string) {
        return {
          refresh: async () => {
            const agent = agents.find((item) => item.id === id);
            return agent ? { agent } : null;
          },
          send: async (content: string, options?: PaseoAgentSendOptions) => {
            sent.push({ to: id, content, options });
          },
        };
      },
    },
  } as unknown as PaseoApi;
  const handlers = new Map<string, TestHandler>();
  let openHook!: (input: {
    request: PluginSessionOpenRequest;
  }) => Promise<PluginSessionOpenRequest | undefined>;
  const server = {
    handle(contract: { name: string }, handler: TestHandler) {
      handlers.set(contract.name, handler);
    },
    addHook(name: string, hook: typeof openHook) {
      expect(name).toBe("agent.open.before");
      openHook = hook;
    },
  } as unknown as PluginServerContext;
  const runs = new Map([[run.id, run]]);
  const runner = {
    get: async (id: string, requestedWorkspace: string) => {
      const selected = runs.get(id);
      if (!selected || requestedWorkspace !== workspaceId)
        throw new Error("Workflow run not found");
      return selected;
    },
    has: () => true,
  } as unknown as Runner;
  const workflowTools = workflowRunTools(runner, async () => run);
  const service = registerGroupCollaboration(server, runner, directory);
  onTestFinished(() => service.close());
  const call = (name: string, input: unknown) => handlers.get(name)!(input, { paseo });
  return {
    directory,
    ids,
    run,
    runs,
    agents,
    sent,
    paseo,
    runner,
    workflowTools,
    handlers,
    openHook,
    service,
    call,
  };
}

test("persists group tasks and messages, delivers messages to two members, and refreshes task state", async () => {
  const setupData = await setup();
  const { ids, call, sent } = setupData;
  const input = { workspaceId, agentId: ids.first, groupId: "review-group" };
  const created = (await call("workflow.group-collaboration.task-create", {
    ...input,
    title: "Review the result",
    details: "Check the report before approval.",
    assignee: ids.second,
  })) as { id: string; state: string; assignee: string };
  expect(created).toMatchObject({ state: "pending", assignee: ids.second });

  const posted = (await call("workflow.group-collaboration.message-send", {
    ...input,
    content: "The report is ready for review.",
  })) as { deliveredTo: string[] };
  expect(posted.deliveredTo).toEqual([ids.second]);
  expect(sent).toHaveLength(1);
  expect(sent[0]).toMatchObject({
    to: ids.second,
    content: expect.stringContaining("report is ready"),
    options: { sourceAgentId: ids.first, activeTurnBehavior: "steer" },
  });

  await call("workflow.group-collaboration.task-update", {
    ...input,
    taskId: created.id,
    state: "in_progress",
  });
  const refreshed = groupCollaboration.parse(
    await call("workflow.group-collaboration.view", input),
  );
  expect(refreshed.groups[0]?.members[0]?.title).toBe("Assigned module A");
  expect(refreshed.groups[0]?.tasks).toMatchObject([
    { id: created.id, state: "in_progress", assignee: ids.second },
  ]);
  expect(refreshed.groups[0]?.messages).toMatchObject([
    { content: "The report is ready for review." },
  ]);
});

test.each(["paused", "cancelled"] as const)(
  "keeps group messages without sending to agents when the run is %s",
  async (status) => {
    const { ids, run, call, sent } = await setup();
    run.status = status;
    const input = { workspaceId, agentId: ids.first, groupId: "review-group" };
    const posted = (await call("workflow.group-collaboration.message-send", {
      ...input,
      content: "Review is on hold.",
    })) as { deliveredTo: string[] };
    expect(posted.deliveredTo).toEqual([]);
    expect(sent).toEqual([]);
    const view = groupCollaboration.parse(await call("workflow.group-collaboration.view", input));
    expect(view.groups[0]?.messages).toMatchObject([{ content: "Review is on hold." }]);
  },
);

test("rejects another workflow group and permits agent tools only for the caller's team", async () => {
  const { ids, agents, openHook, call, paseo } = await setup();
  await expect(
    call("workflow.group-collaboration.message-send", {
      workspaceId,
      agentId: ids.first,
      groupId: "other-group",
      content: "Cross-group message",
    }),
  ).rejects.toThrow("not authorized for that workflow group");

  const agent = agents.find((item) => item.id === ids.first)!;
  const request: PluginSessionOpenRequest = {
    agentId: agent.id,
    workspaceId,
    purpose: "interactive",
    reason: "create",
    provider: "codex",
    cwd: "/workspace",
    title: agent.title ?? "Reviewer one",
    background: false,
    labels: agent.labels,
    metadata: {},
    tools: [],
    env: {},
    mcpServers: {},
  };
  const registered = await openHook({ request });
  const messageTool = registered?.tools.find((tool) => tool.name === "wf_group_message_send");
  expect(messageTool).toBeDefined();
  const result = await messageTool!.execute(
    { groupId: "review-group", content: "Ready for review." } as never,
    {
      paseo,
      signal: new AbortController().signal,
      agent: {
        id: agent.id,
        workspaceId,
        parentAgentId: null,
        provider: "codex",
        cwd: "/workspace",
        title: agent.title ?? "Reviewer one",
        background: false,
        metadata: {},
      },
    } as never,
  );
  expect(result).toMatchObject({ structuredContent: { deliveredTo: [ids.second] } });
  await expect(
    messageTool!.execute(
      { groupId: "other-group", content: "Denied" } as never,
      {
        paseo,
        signal: new AbortController().signal,
        agent: {
          id: agent.id,
          workspaceId,
          parentAgentId: null,
          provider: "codex",
          cwd: "/workspace",
          title: agent.title ?? "Reviewer one",
          background: false,
          metadata: {},
        },
      } as never,
    ),
  ).resolves.toMatchObject({ isError: true, text: expect.stringContaining("not authorized") });
});

test("limits workflow node messages to the caller's group and preserves coordinator and non-group messaging", async () => {
  const { ids, agents, paseo, workflowTools, sent } = await setup();
  const sendMessage = workflowTools.message;
  async function send(agentId: string, nodeId: string) {
    const agent = agents.find((item) => item.id === agentId)!;
    return sendMessage.execute(
      sendMessage.input.parse({ nodeId, message: `From ${agent.title}` }),
      {
        paseo,
        signal: new AbortController().signal,
        agent: {
          id: agentId,
          workspaceId,
          parentAgentId: null,
          provider: "codex",
          cwd: "/workspace",
          title: agent.title ?? "Workflow agent",
          background: false,
          metadata: {},
        },
      } as never,
    );
  }

  expect(await send(ids.first, "other-role")).toMatchObject({
    isError: true,
    text: expect.stringContaining("same group"),
  });
  expect(await send(ids.first, "reviewer")).toMatchObject({
    structuredContent: { delivered: true, agentId: ids.second },
  });
  expect(await send(ids.first, "parent")).toMatchObject({
    structuredContent: { delivered: true, agentId: ids.lead },
  });
  expect(await send(ids.lead, "other-role")).toMatchObject({
    structuredContent: { delivered: true, agentId: ids.other },
  });
  expect(await send(ids.solo, "other-role")).toMatchObject({
    structuredContent: { delivered: true, agentId: ids.other },
  });
  expect(sent.map((message) => message.to)).toEqual([ids.second, ids.lead, ids.other, ids.other]);
  expect(sent.map((message) => message.options?.activeTurnBehavior)).toEqual([
    "steer",
    "steer",
    "steer",
    "steer",
  ]);
  expect(sent.map((message) => message.options?.sourceAgentId)).toEqual([
    ids.first,
    ids.first,
    ids.lead,
    ids.solo,
  ]);
});

test("keeps separate task and message records across groups and runs after reconnecting", async () => {
  const current = await setup();
  const { ids, directory, call, agents, runs } = current;
  await call("workflow.group-collaboration.task-create", {
    workspaceId,
    agentId: ids.first,
    groupId: "review-group",
    title: "Review A",
    details: "",
  });
  await call("workflow.group-collaboration.task-create", {
    workspaceId,
    agentId: ids.other,
    groupId: "other-group",
    title: "Review B",
    details: "",
  });
  await call("workflow.group-collaboration.message-send", {
    workspaceId,
    agentId: ids.first,
    groupId: "review-group",
    content: "Persist this group note.",
  });
  const otherRun = fixture();
  runs.set(otherRun.run.id, otherRun.run);
  agents.push(...otherRun.agents);
  await call("workflow.group-collaboration.task-create", {
    workspaceId,
    agentId: otherRun.ids.first,
    groupId: "review-group",
    title: "A separate run task",
    details: "",
  });
  await current.service.close();

  const handlers = new Map<string, TestHandler>();
  const server = {
    handle(contract: { name: string }, handler: TestHandler) {
      handlers.set(contract.name, handler);
    },
    addHook() {},
  } as unknown as PluginServerContext;
  const paseo = {
    agents: {
      ref(id: string) {
        return {
          refresh: async () => {
            const agent = agents.find((item) => item.id === id);
            return agent ? { agent } : null;
          },
        };
      },
    },
  } as unknown as PaseoApi;
  const runner = {
    get: async (id: string) => {
      const selected = runs.get(id);
      if (!selected) throw new Error("Workflow run not found");
      return selected;
    },
  } as unknown as Runner;
  const reconnected = registerGroupCollaboration(server, runner, directory);
  onTestFinished(() => reconnected.close());
  const view = groupCollaboration.parse(
    await handlers.get("workflow.group-collaboration.view")!(
      { workspaceId, agentId: ids.lead },
      { paseo },
    ),
  );
  expect(view.groups.find((group) => group.groupId === "review-group")?.tasks).toMatchObject([
    { title: "Review A" },
  ]);
  expect(view.groups.find((group) => group.groupId === "other-group")?.tasks).toMatchObject([
    { title: "Review B" },
  ]);
  expect(view.groups.find((group) => group.groupId === "review-group")?.messages).toMatchObject([
    { content: "Persist this group note." },
  ]);
  const otherRunView = groupCollaboration.parse(
    await handlers.get("workflow.group-collaboration.view")!(
      { workspaceId, agentId: otherRun.ids.lead },
      { paseo },
    ),
  );
  expect(
    otherRunView.groups.find((group) => group.groupId === "review-group")?.tasks,
  ).toMatchObject([{ title: "A separate run task" }]);
});
