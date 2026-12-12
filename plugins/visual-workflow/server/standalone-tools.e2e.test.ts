import { createPaseoApi } from "@getpaseo/client";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, onTestFinished, test } from "vitest";
import { z } from "zod";
import { BuiltinPluginLoader } from "../../../packages/server/src/server/plugins/builtin/index.js";
import { DaemonClient } from "../../../packages/server/src/server/test-utils/daemon-client.js";
import { createTestAgentClients } from "../../../packages/server/src/server/test-utils/fake-agent-client.js";
import {
  createTestPaseoDaemon,
  type TestPaseoDaemon,
} from "../../../packages/server/src/server/test-utils/paseo-daemon.js";
import { dshWorkbenchCall } from "../shared/dsh-workbench.js";
import { run as runSchema, workflowRun, type Edge, type Node } from "../shared/workflows.js";

const pluginId = "visual-workflow";
const version = "0.20.2";
const provider = Object.hasOwn(createTestAgentClients(), "agent_core") ? "agent_core" : "codex";
const model = `${provider}/gpt-5.4-mini`;
const node = (id: string, kind: Node["kind"], x: number): Node => ({
  id,
  kind,
  position: { x, y: 80 },
  data: { label: id },
});
const flow = (source: string, target: string): Edge => ({
  id: `${source}-${target}`,
  source,
  target,
  sourceHandle: "flow-out",
  targetHandle: "flow-in",
});

async function openTools(daemon: TestPaseoDaemon, sessionId: string) {
  const token = daemon.daemon.agentManager.getAgentMcpToken(sessionId);
  if (!token) throw new Error("The workflow participant has no MCP credentials");
  const mcp = new Client({ name: "standalone-workflow-test", version: "1" });
  onTestFinished(() => mcp.close());
  await mcp.connect(
    new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${daemon.port}/mcp/agents`), {
      requestInit: { headers: { Authorization: `Bearer ${token}` } },
    }),
  );
  return {
    close: () => mcp.close(),
    list: async () => (await mcp.listTools()).tools.map(({ name }) => name),
    async call(name: string, args: Record<string, unknown>) {
      const result = await mcp.callTool({ name, arguments: args });
      if (result.isError) throw new Error(JSON.stringify(result.content));
      return result.structuredContent;
    },
  };
}

test("a nested conversation authors and resumes its own workflow over MCP", async () => {
  const root = await mkdtemp(join(tmpdir(), "paseo-standalone-workflow-"));
  onTestFinished(() => rm(root, { recursive: true, force: true }));
  const prompts: string[] = [];
  const heldTurn = "Hold this test coordinator turn";
  const releaseCoordinator = Promise.withResolvers<void>();
  const releaseWorker = Promise.withResolvers<void>();
  const steeredReports: string[] = [];
  const deferredReport = "Workflow report that cannot join the current turn";
  let interrupted = false;
  let triedToClearPermissions = false;
  const options = {
    daemonVersion: version,
    pluginsEnabled: false,
    builtinPlugins: new BuiltinPluginLoader(undefined, [pluginId]),
    paseoHomeRoot: join(root, "daemon"),
    staticDir: join(root, "static"),
    cleanup: false,
    agentClients: createTestAgentClients({
      onStartTurn: (prompt) =>
        prompts.push(typeof prompt === "string" ? prompt : JSON.stringify(prompt)),
      beforeTurnComplete: async (prompt) => {
        const text = JSON.stringify(prompt);
        if (text.includes(heldTurn)) await releaseCoordinator.promise;
        if (text.includes("NESTED_OK")) await releaseWorker.promise;
      },
      steerActiveTurn: async (prompt, { clearPendingPermissions }) => {
        if (clearPendingPermissions) triedToClearPermissions = true;
        const text = typeof prompt === "string" ? prompt : JSON.stringify(prompt);
        if (text.includes(deferredReport)) return { status: "unavailable" };
        steeredReports.push(text);
        return { status: "accepted" };
      },
      onInterrupt: () => {
        interrupted = true;
      },
    }),
  };
  async function start() {
    const daemon = await createTestPaseoDaemon(options);
    const client = new DaemonClient({
      url: `ws://127.0.0.1:${daemon.port}/ws`,
      appVersion: version,
    });
    onTestFinished(async () => {
      await client.close();
      await daemon.close();
    });
    await client.connect();
    const paseo = createPaseoApi(client);
    return {
      client,
      paseo,
      tools: (sessionId: string) => openTools(daemon, sessionId),
      readRun: async (runId: string, workspaceId: string) =>
        runSchema.parse(
          await client.invokePluginRpc(pluginId, workflowRun.name, { id: runId, workspaceId }),
        ),
      async stop() {
        await client.close();
        await daemon.close();
      },
    };
  }
  const first = await start();
  onTestFinished(() => {
    releaseWorker.resolve();
    releaseCoordinator.resolve();
  });
  async function createWorkspace(name: string) {
    const path = join(root, name);
    await mkdir(path);
    const result = await first.client.createWorkspace({ source: { kind: "directory", path } });
    if (!result.workspace) throw new Error(result.error ?? "Workspace creation failed.");
    return result.workspace;
  }
  const [workspace, otherWorkspace] = await Promise.all([
    createWorkspace("workspace"),
    createWorkspace("other-workspace"),
  ]);
  await first.client.refreshProvidersSnapshot({
    cwd: workspace.workspaceDirectory,
    providers: [provider],
  });
  async function createSession(workspaceId: string, parent?: string) {
    const ref = await first.paseo.workspaces.ref(workspaceId).agents.create({
      config: { provider: model },
      prompt: "Respond with exactly: READY",
      parent,
    });
    expect((await ref.waitForFinish(5000)).status).toBe("idle");
    return ref;
  }
  const outer = await createSession(workspace.id);
  const owner = await createSession(workspace.id, outer.id);
  const outsider = await createSession(otherWorkspace.id);
  const tools = await first.tools(owner.id);
  const names = ["wf_create_template", "wf_create_instance", "wf_run_instance"];
  expect(await tools.list()).toEqual(expect.arrayContaining(names));
  expect(await tools.list()).not.toContain("wf_run_status");

  const nodes = [
    node("start", "start", 0),
    node("first", "agent", 120),
    node("pause", "pause", 240),
    node("second", "agent", 360),
    node("end", "end", 480),
  ];
  const types = ["number", "boolean", "json", "string"] as const;
  const sent = {
    number: 7,
    boolean: false,
    json: { files: ["top.v"], unused: null },
    string: "NESTED_OK",
  };
  nodes[1]!.data.ports = { inputs: [], outputs: types.map((type) => ({ name: type, type })) };
  nodes[3]!.data.ports = {
    inputs: types.map((type) => ({ name: `received_${type}`, type })),
    outputs: [],
  };
  const lines = nodes.slice(1).map(({ id }, index) => flow(nodes[index]!.id, id));
  for (const type of types) {
    lines.push({
      id: `data-${type}`,
      source: "first",
      target: "second",
      sourceHandle: "ctx-out",
      targetHandle: "ctx-in",
      sourcePort: type,
      targetPort: `received_${type}`,
    });
  }
  const { templateId } = z
    .object({ templateId: z.string() })
    .parse(
      await tools.call("wf_create_template", { name: "Nested workflow", graph: { nodes, lines } }),
    );
  const { flowId } = z
    .object({ flowId: z.string() })
    .parse(await tools.call("wf_create_instance", { templateId, name: "Owner instance" }));
  const document = dshWorkbenchCall.output.parse(
    await first.client.invokePluginRpc(pluginId, dshWorkbenchCall.name, {
      endpoint: "getWorkflow",
      args: { sessionId: owner.id, flowId },
    }),
  );
  expect(document).toMatchObject({
    ok: true,
    value: { id: flowId, sessionId: owner.id, meta: { sourceTemplateId: templateId } },
  });
  const parentTools = await first.tools(outer.id);
  const outsiderTools = await first.tools(outsider.id);
  await expect(parentTools.call("wf_run_instance", { flowId })).rejects.toThrow(
    "instance not found",
  );
  await expect(outsiderTools.call("wf_run_instance", { flowId })).rejects.toThrow(
    "instance not found",
  );
  await expect(
    outsiderTools.call("wf_run_instance", {
      flowId,
      workspaceId: workspace.id,
      sessionId: owner.id,
    }),
  ).rejects.toThrow();
  const started = z.object({ runId: z.string(), coordinatorAgentId: z.string() }).parse(
    await tools.call("wf_run_instance", {
      flowId,
      prompt: `Respond with exactly: ${JSON.stringify(sent)}`,
    }),
  );
  const { runId, coordinatorAgentId } = started;
  await expect
    .poll(async () => (await first.readRun(runId, workspace.id)).steps.first?.status)
    .toBe("running");
  expect(await tools.call("wf_instance_progress", { runId })).toMatchObject({
    runId,
    status: "running",
    stages: expect.arrayContaining([expect.objectContaining({ id: "first", status: "running" })]),
  });
  for (const other of [parentTools, outsiderTools]) {
    await expect(other.call("wf_instance_progress", { runId })).rejects.toThrow("not found");
  }
  const workerId = (await first.readRun(runId, workspace.id)).steps.first!.agentId!;
  const roleTools = await first.tools(workerId);
  const coordinator = first.paseo.agents.ref(coordinatorAgentId);
  const queuedByUser = "Send this user message after the current turn";
  const reports = ["First workflow report", "Second workflow report", "Third workflow report"];
  try {
    await coordinator.send(heldTurn);
    await expect.poll(async () => (await coordinator.refresh())?.agent.status).toBe("running");
    await coordinator.send(queuedByUser, { activeTurnBehavior: "queue" });
    for (const message of reports) {
      expect(await roleTools.call("wf_send_message", { message })).toMatchObject({
        delivered: true,
        agentId: coordinatorAgentId,
      });
    }
    await expect.poll(() => steeredReports.join("\n")).toContain(reports.at(-1)!);
    const receipt = steeredReports.join("\n");
    for (const report of reports) expect(receipt).toContain(report);
    await expect
      .poll(async () => (await coordinator.queue.list()).items)
      .toMatchObject([{ text: queuedByUser, sender: { kind: "user" } }]);
    await roleTools.call("wf_send_message", { message: deferredReport });
    await expect
      .poll(async () => (await coordinator.queue.list()).items)
      .toMatchObject([
        { text: queuedByUser, sender: { kind: "user" } },
        {
          text: deferredReport,
          sender: { kind: "agent_message", agentId: workerId },
          state: "queued",
        },
      ]);
    expect((await coordinator.refresh())?.agent.status).toBe("running");
    expect(prompts.filter((prompt) => prompt.includes(heldTurn))).toHaveLength(1);
    expect(interrupted).toBe(false);
    expect(triedToClearPermissions).toBe(false);
  } finally {
    releaseCoordinator.resolve();
    releaseWorker.resolve();
  }
  await expect.poll(async () => (await coordinator.queue.list()).items).toHaveLength(0);
  expect((await coordinator.waitForFinish(5000)).status).toBe("idle");
  expect(prompts.some((prompt) => prompt.includes(queuedByUser))).toBe(true);
  expect(prompts.some((prompt) => prompt.includes(deferredReport))).toBe(true);
  await expect.poll(async () => (await first.readRun(runId, workspace.id)).status).toBe("paused");
  const paused = await first.readRun(runId, workspace.id);
  expect(paused).toMatchObject({
    sessionId: owner.id,
    parentAgentId: owner.id,
    flowId,
    teamLeadId: coordinatorAgentId,
    template: { meta: { sourceTemplateId: templateId } },
    steps: { first: { status: "complete", outputs: sent } },
  });
  async function expectParent(agentId: string, parent: string, paseo = first.paseo) {
    expect((await paseo.agents.ref(agentId).refresh())?.agent).toMatchObject({
      workspaceId: workspace.id,
      labels: { "paseo.parent-agent-id": parent },
    });
  }
  await expectParent(owner.id, outer.id);
  await expectParent(coordinatorAgentId, owner.id);
  await expectParent(paused.steps.first!.agentId!, coordinatorAgentId);
  const roleNames = await roleTools.list();
  expect(roleNames).toContain("wf_run_status");
  for (const name of names) expect(roleNames).not.toContain(name);
  expect(await roleTools.call("wf_run_status", {})).toMatchObject({ id: runId, status: "paused" });
  await expect(first.readRun(runId, otherWorkspace.id)).rejects.toThrow("not found");
  const wrongFlow = z
    .object({ flowId: z.string() })
    .parse(await tools.call("wf_create_instance", { templateId }));
  await expect(tools.call("wf_run_instance", { flowId: wrongFlow.flowId, runId })).rejects.toThrow(
    "run not found",
  );
  await expect(parentTools.call("wf_run_instance", { flowId, runId })).rejects.toThrow(
    "instance not found",
  );
  await expect(outsiderTools.call("wf_run_instance", { flowId, runId })).rejects.toThrow(
    "instance not found",
  );
  async function removeInstance(id: string, workspaceId: string, revision?: number) {
    return dshWorkbenchCall.output.parse(
      await first.client.invokePluginRpc(pluginId, dshWorkbenchCall.name, {
        endpoint: "deleteWorkflow",
        args: { id, sessionId: owner.id, workspaceId, revision },
      }),
    );
  }
  expect(await removeInstance(flowId, workspace.id)).toMatchObject({
    ok: false,
    code: "RUN_ACTIVE",
  });
  expect(await removeInstance(wrongFlow.flowId, otherWorkspace.id)).toMatchObject({
    ok: false,
    code: "INSTANCE_NOT_FOUND",
  });
  expect(await removeInstance(wrongFlow.flowId, workspace.id, 100)).toMatchObject({
    ok: false,
    code: "REVISION_CHANGED",
  });
  expect(await removeInstance(wrongFlow.flowId, workspace.id)).toMatchObject({
    ok: true,
    value: { deleted: true },
  });
  expect(await removeInstance(wrongFlow.flowId, workspace.id)).toMatchObject({
    ok: false,
    code: "INSTANCE_NOT_FOUND",
  });
  await Promise.all([tools.close(), parentTools.close(), outsiderTools.close(), roleTools.close()]);
  await first.stop();

  const second = await start();
  const reopened = second.paseo.agents.ref(owner.id);
  await reopened.send("Respond with exactly: READY");
  expect((await reopened.waitForFinish(5000)).status).toBe("idle");
  const ownerTools = await second.tools(owner.id);
  expect(await ownerTools.list()).toEqual(expect.arrayContaining(names));
  await expect(ownerTools.call("wf_run_instance", { flowId })).rejects.toThrow("unfinished");
  expect(await ownerTools.call("wf_run_instance", { flowId, runId })).toMatchObject({
    runId,
    coordinatorAgentId,
    status: "running",
  });
  await expect
    .poll(async () => (await second.readRun(runId, workspace.id)).status)
    .toBe("completed");
  const complete = await second.readRun(runId, workspace.id);
  expect(await ownerTools.call("wf_instance_progress", { runId })).toMatchObject({
    runId,
    status: "completed",
    percent: 100,
  });
  expect(complete.steps.first).toEqual(paused.steps.first);
  const received = Object.fromEntries(
    Object.entries(sent).map(([name, value]) => [`received_${name}`, value]),
  );
  expect(complete.steps.second).toMatchObject({ status: "complete", inputs: received });
  expect(prompts).toEqual(
    expect.arrayContaining([
      expect.stringContaining(`Workflow inputs (JSON)\n${JSON.stringify(received)}`),
    ]),
  );
  await expectParent(coordinatorAgentId, owner.id, second.paseo);
  await expectParent(complete.steps.second!.agentId!, coordinatorAgentId, second.paseo);
  const rejected = z.object({ runId: z.string() }).parse(
    await ownerTools.call("wf_run_instance", {
      flowId,
      prompt: `Respond with exactly: ${JSON.stringify({ ...sent, number: "7" })}`,
    }),
  );
  await expect
    .poll(async () => (await second.readRun(rejected.runId, workspace.id)).status)
    .toBe("failed");
  const failed = await second.readRun(rejected.runId, workspace.id);
  expect(await ownerTools.call("wf_instance_progress", { runId: rejected.runId })).toMatchObject({
    status: "failed",
    stages: expect.arrayContaining([expect.objectContaining({ id: "first", status: "failed" })]),
  });
  expect(failed.steps.first?.error).toContain('output "number" of type number');
  expect(failed.steps.second).toBeUndefined();
}, 60_000);
