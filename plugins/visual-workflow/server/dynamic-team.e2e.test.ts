import { createPaseoApi } from "@getpaseo/client";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, onTestFinished, test } from "vitest";
import { BuiltinPluginLoader } from "../../../packages/server/src/server/plugins/builtin/index.js";
import { DaemonClient } from "../../../packages/server/src/server/test-utils/daemon-client.js";
import { createTestAgentClients } from "../../../packages/server/src/server/test-utils/fake-agent-client.js";
import {
  createTestPaseoDaemon,
  type TestPaseoDaemon,
} from "../../../packages/server/src/server/test-utils/paseo-daemon.js";
import { workflowRun, type Edge, type Node, type Run } from "../shared/workflows.js";

const pluginId = "visual-workflow";
const version = "0.20.2";
const provider = Object.hasOwn(createTestAgentClients(), "agent_core") ? "agent_core" : "codex";
const model = `${provider}/gpt-5.4-mini`;
const reportPass = "Respond with exactly: PASS";
const reportFail = "Respond with exactly: FAIL";
const completedReviewer = [{ id: "reviewer-a" }, { id: "reviewer-b" }];

function fixture() {
  const node = (id: string, kind: Node["kind"], data: Node["data"] = {}): Node => ({
    id,
    kind,
    position: { x: 0, y: 0 },
    data: { label: id, ...data },
  });
  const proxy = (id: string) => ({ ...node(id, "proxy"), proxySourceId: "leader" });
  const group = (name: string) =>
    node(name, "group", {
      dynamic: true,
      maxMembers: 2,
      memberIds: [],
      memberRolePrompt: "Work only on the assigned module.",
    });
  const flow = (source: string, target: string, type?: "pass" | "fail" | "content"): Edge => ({
    id: `${source}-${target}`,
    source,
    target,
    sourceHandle: "flow-out",
    targetHandle: "flow-in",
    ...(type
      ? {
          condition: {
            type,
            ...(type === "content" ? { label: "Route based on the report" } : {}),
          },
        }
      : {}),
  });
  return {
    name: "Module workflow integration test",
    nodes: [
      node("start", "start"),
      node("leader", "parent"),
      node("spec", "agent"),
      proxy("architecture-review"),
      group("design"),
      group("verification"),
      node("review", "group", { memberIds: ["reviewer-a", "reviewer-b"] }),
      node("reviewer-a", "agent", { groupId: "review" }),
      node("reviewer-b", "agent", { groupId: "review" }),
      proxy("final-review"),
      proxy("issue-review"),
      node("human", "pause"),
      node("end", "end"),
    ],
    lines: [
      flow("start", "leader"),
      flow("leader", "spec", "content"),
      flow("spec", "architecture-review", "pass"),
      flow("architecture-review", "design", "pass"),
      flow("design", "verification", "pass"),
      flow("verification", "review", "pass"),
      flow("review", "final-review", "pass"),
      flow("final-review", "human", "pass"),
      flow("human", "end", "pass"),
      flow("verification", "issue-review", "fail"),
      flow("issue-review", "verification", "content"),
    ],
  };
}

async function openTools(daemon: TestPaseoDaemon, agentId: string) {
  const token = daemon.daemon.agentManager.getAgentMcpToken(agentId);
  if (!token) throw new Error("The workflow participant has no MCP credentials");
  const mcp = new Client({ name: "managed-workflow-test", version: "1" });
  onTestFinished(() => mcp.close());
  await mcp.connect(
    new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${daemon.port}/mcp/agents`), {
      requestInit: { headers: { Authorization: `Bearer ${token}` } },
    }),
  );
  return {
    list: async () => (await mcp.listTools()).tools.map(({ name }) => name),
    call: async (name: string, args: Record<string, unknown> = {}) => {
      const result = await mcp.callTool({ name, arguments: args });
      if (result.isError) throw new Error(JSON.stringify(result.content));
      return result.structuredContent;
    },
  };
}

function expectResumableAssignment(before: Run, paused: Run, nodeId: string) {
  const original = before.groupAgents.design?.[nodeId];
  const saved = paused.groupAgents.design?.[nodeId];
  if (!original || !saved) throw new Error(`Missing member ${nodeId}`);
  expect(saved).toMatchObject({
    agentId: original.agentId,
    attempt: original.attempt,
    messageId: original.messageId,
    dispatched: false,
  });
  expect(saved.continuations).toHaveLength(1);
}

test("Leader dispatches module teams over Paseo tools, preserves independently reviewed slots and resumes", async () => {
  const root = await mkdtemp(join(tmpdir(), "paseo-managed-team-"));
  onTestFinished(() => rm(root, { recursive: true, force: true }));
  const workspaceDirectory = join(root, "workspace");
  await mkdir(workspaceDirectory);
  const hold = "Keep this workflow turn active for the pause test";
  const outsideHold = "Keep the unrelated conversation active";
  const pausedTurns = Promise.withResolvers<void>();
  const outsideTurn = Promise.withResolvers<void>();
  const releaseTurns = () => {
    pausedTurns.resolve();
    outsideTurn.resolve();
  };
  let interrupted = 0;
  const leaderRequestTurns: boolean[] = [];
  const workerRequestInstructions: boolean[] = [];
  async function start() {
    const daemon = await createTestPaseoDaemon({
      daemonVersion: version,
      pluginsEnabled: false,
      builtinPlugins: new BuiltinPluginLoader(undefined, [pluginId]),
      paseoHomeRoot: join(root, "daemon"),
      staticDir: join(root, "static"),
      cleanup: false,
      agentClients: createTestAgentClients({
        onStartTurn: (prompt, config) => {
          const requestInstructions = (config.pluginAppendSystemPrompt ?? []).some((line) =>
            line.includes("open a native question card"),
          );
          const text = JSON.stringify(prompt);
          if (text.includes("You are the Leader")) {
            leaderRequestTurns.push(
              requestInstructions && text.includes("request_user_input_async"),
            );
          } else if (text.includes(reportPass) || text.includes(reportFail)) {
            workerRequestInstructions.push(requestInstructions);
          }
        },
        beforeTurnComplete: async (prompt) => {
          const text = JSON.stringify(prompt);
          if (text.includes(hold)) await pausedTurns.promise;
          if (text.includes(outsideHold)) await outsideTurn.promise;
        },
        onInterrupt: () => {
          interrupted++;
          if (interrupted === 4) pausedTurns.resolve();
        },
      }),
    });
    const client = new DaemonClient({
      url: `ws://127.0.0.1:${daemon.port}/ws`,
      appVersion: version,
    });
    await client.connect();
    const close = async () => {
      await client.close();
      await daemon.close();
    };
    onTestFinished(close);
    return {
      client,
      api: createPaseoApi(client),
      close,
      tool: (id: string) => openTools(daemon, id),
    };
  }
  const first = await start();
  onTestFinished(releaseTurns);
  const result = await first.client.createWorkspace({
    source: { kind: "directory", path: workspaceDirectory },
  });
  const workspace = result.workspace!;
  await first.client.refreshProvidersSnapshot({ cwd: workspaceDirectory, providers: [provider] });
  const rpc = (client: DaemonClient, method: string, input: Record<string, unknown>) =>
    client.invokePluginRpc(pluginId, method, input);
  const template = (await rpc(first.client, "workflow.import", { document: fixture() })) as {
    id: string;
  };
  const initial = workflowRun.output.parse(
    await rpc(first.client, "workflow.start", {
      id: template.id,
      workspaceId: workspace.id,
      provider: model,
      prompt: "Module team test",
    }),
  );
  const target = { id: initial.id, workspaceId: workspace.id };
  const read = async (client = first.client) =>
    workflowRun.output.parse(await rpc(client, "workflow.run", target));
  const leadId = initial.teamLeadId!;
  await expect.poll(() => leaderRequestTurns.length).toBe(1);
  await expect
    .poll(async () => (await first.api.agents.ref(leadId).refresh())?.agent.status)
    .toBe("idle");
  expect(leaderRequestTurns).toEqual([true]);
  const tool = await first.tool(leadId);
  expect(await tool.list()).toContain("wf_plan_group");
  const runNode = (nodeId: string, instruction = reportPass, retry = false) =>
    tool.call("wf_run_node", { nodeId, instruction, retry });
  const wait = (nodeId: string) => tool.call("wf_wait_agent", { nodeId, timeoutMs: 5000 });
  await expect(runNode("spec")).rejects.toThrow(/approved connection/);
  await tool.call("wf_decide", {
    sourceNodeId: "leader",
    targetNodeId: "spec",
    evidence: "The project brief is ready for architecture review.",
  });
  const spec = (await runNode("spec")) as { agentId: string };
  await expect(wait("spec")).resolves.toMatchObject({ status: "complete" });
  const childTools = await first.tool(spec.agentId);
  expect(await childTools.list()).not.toContain("wf_run_node");
  await tool.call("wf_record_review", {
    nodeId: "architecture-review",
    outcome: "pass",
    summary: "The specification was reviewed.",
  });

  const moduleIds = ["alpha", "beta", "gamma"];
  for (const groupId of ["design", "verification"])
    await tool.call("wf_plan_group", { groupId, moduleIds });
  async function add(groupId: string, moduleId: string) {
    const assignment = (await tool.call("wf_add_team_member", { groupId, moduleId })) as {
      nodeId: string;
    };
    return assignment.nodeId;
  }
  const design = await Promise.all(moduleIds.map((id) => add("design", id)));
  const verify = await Promise.all(moduleIds.map((id) => add("verification", id)));
  await expect(runNode(verify[0]!)).rejects.toThrow(/must pass first/);
  const parallel = (await Promise.all([
    runNode(design[0]!, `${hold}\n${reportPass}`),
    runNode(design[1]!, `${hold}\n${reportPass}`),
  ])) as { agentId: string }[];
  expect(parallel).toEqual([
    expect.objectContaining({ status: "dispatching" }),
    expect.objectContaining({ status: "dispatching" }),
  ]);
  const external = await first.api.workspaces.ref(workspace.id).agents.create({
    config: { provider: model },
    prompt: outsideHold,
  });
  const leaderSession = first.api.agents.ref(leadId);
  const completedSession = first.api.agents.ref(spec.agentId);
  await leaderSession.send(hold);
  await completedSession.send(hold);
  const handles = [
    leaderSession,
    completedSession,
    ...parallel.map(({ agentId }) => first.api.agents.ref(agentId)),
  ];
  for (const handle of [...handles, external]) {
    await expect.poll(async () => (await handle.refresh())?.agent.status).toBe("running");
  }
  const queued = "Leave this manual message queued during the pause";
  await leaderSession.send(queued, { activeTurnBehavior: "queue" });
  const beforePause = await read();
  const paused = workflowRun.output.parse(
    await rpc(first.client, "workflow.control", {
      ...target,
      action: "pause",
    }),
  );
  expect(paused.status).toBe("paused");
  expect(interrupted).toBe(4);
  expect(paused.steps.spec).toEqual(beforePause.steps.spec);
  for (const handle of handles) {
    const current = (await handle.refresh())?.agent;
    expect(current?.activeTurn).toBeFalsy();
    expect(current?.status).not.toBe("running");
  }
  expect((await external.refresh())?.agent.status).toBe("running");
  await expect
    .poll(async () => (await leaderSession.queue.list()).items)
    .toMatchObject([{ text: queued, held: true, state: "queued" }]);
  await expect(runNode(design[2]!)).rejects.toThrow(/resume the workflow/i);
  for (const nodeId of design.slice(0, 2)) expectResumableAssignment(beforePause, paused, nodeId);
  outsideTurn.resolve();
  await expect(external.waitForFinish(5000)).resolves.toMatchObject({ status: "idle" });
  await rpc(first.client, "workflow.control", { ...target, action: "resume" });
  await expect(wait(design[0]!)).resolves.toMatchObject({ status: "complete" });
  await expect(runNode(design[2]!)).rejects.toThrow(/slots.*occupied/);
  const dvA = (await runNode(verify[0]!, reportFail)) as { agentId: string };
  await expect(wait(verify[0]!)).resolves.toMatchObject({ status: "failed" });
  expect((await read()).steps.design?.status).toBe("running");
  await expect(
    tool.call("wf_accept_module", {
      groupId: "verification",
      moduleId: "alpha",
      summary: "Review",
    }),
  ).rejects.toThrow(/passing result/);
  await tool.call("wf_fail_group", {
    groupId: "verification",
    summary: "The independent regression failed.",
  });
  await tool.call("wf_record_review", {
    nodeId: "issue-review",
    outcome: "pass",
    summary: "Return the module for correction.",
  });
  await expect(
    tool.call("wf_plan_group", {
      groupId: "verification",
      moduleIds,
      sourceNodeId: "issue-review",
    }),
  ).rejects.toThrow(/approved connection/);
  await tool.call("wf_decide", {
    sourceNodeId: "issue-review",
    targetNodeId: "verification",
    evidence: "The regression log identifies the failed module.",
  });
  await tool.call("wf_plan_group", {
    groupId: "verification",
    moduleIds,
    sourceNodeId: "issue-review",
  });
  const repair = (await runNode(design[0]!, reportPass, true)) as { agentId: string };
  expect(repair.agentId).toBe((parallel[0] as { agentId: string }).agentId);
  await wait(design[0]!);
  await expect(runNode(verify[0]!, reportPass, true)).resolves.toMatchObject({
    agentId: dvA.agentId,
  });
  await wait(verify[0]!);
  await tool.call("wf_accept_module", {
    groupId: "verification",
    moduleId: "alpha",
    summary: "The two independent results passed.",
  });
  await runNode(design[2]!);
  for (const index of [1, 2]) {
    await wait(design[index]!);
    await runNode(verify[index]!);
    await wait(verify[index]!);
    await tool.call("wf_accept_module", {
      groupId: "verification",
      moduleId: moduleIds[index],
      summary: "The two independent results passed.",
    });
  }
  await runNode("review");
  await expect(wait("review")).resolves.toMatchObject({ status: "complete" });
  expect(Object.keys((await read()).groupAgents.review ?? {})).toEqual(
    completedReviewer.map(({ id }) => id),
  );
  await tool.call("wf_record_review", {
    nodeId: "final-review",
    outcome: "pass",
    summary: "Both reviews approved.",
  });
  await expect(tool.call("wf_finish")).rejects.toThrow(/approved incoming connection/);
  await tool.call("wf_pause_at_node", {
    nodeId: "human",
    reason: "Human confirmation before delivery.",
  });
  const saved = await read();
  expect(saved.status).toBe("paused");
  await first.close();
  const second = await start();
  expect((await read(second.client)).managed?.groups).toEqual(saved.managed?.groups);
  await rpc(second.client, "workflow.control", { ...target, action: "resume" });
  await expect.poll(async () => (await read(second.client)).steps.human?.status).toBe("complete");
  await expect.poll(async () => (await read(second.client)).managed?.leadDispatched).toBe(true);
  const resumed = await second.tool(leadId);
  await expect.poll(() => resumed.list()).toContain("wf_finish");
  await resumed.call("wf_finish");
  expect(await read(second.client)).toMatchObject({ status: "completed", teamLeadId: leadId });
  await expect.poll(() => leaderRequestTurns.length).toBeGreaterThanOrEqual(2);
  expect(leaderRequestTurns.every(Boolean)).toBe(true);
  expect(workerRequestInstructions).not.toContain(true);
  const realMember = (await second.api.agents.ref(dvA.agentId).refresh())?.agent;
  expect(realMember?.labels["paseo.parent-agent-id"]).toBe(leadId);
  expect(realMember?.workspaceId).toBe(workspace.id);
}, 60000);
