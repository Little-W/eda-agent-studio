import { createPaseoApi } from "@getpaseo/client";
import { type PluginRpcContract, settingsRpc } from "@getpaseo/plugin";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { z } from "zod";
import { expect, onTestFinished, test } from "vitest";
import {
  dshWorkbenchCall,
  teamGraphResult,
} from "../../../../../plugins/visual-workflow/shared/dsh-workbench.js";
import { task, teamView } from "../../../../../plugins/visual-workflow/shared/team.js";
import {
  workflowControl,
  workflowNew,
  workflowPatch,
  workflowRun,
  workflowSave,
  workflowStart,
} from "../../../../../plugins/visual-workflow/shared/workflows.js";
import {
  config,
  edaCancel,
  edaEnvironment,
  edaGenerate,
  edaJob,
  edaJobs,
  edaProjects,
  edaRead,
  edaRun,
  edaScripts,
  object,
} from "../../../../../plugins/eda-toolbox/shared/eda.js";
import { DaemonClient } from "../test-utils/daemon-client.js";
import { createTestPaseoDaemon, type TestPaseoDaemon } from "../test-utils/paseo-daemon.js";
import { BuiltinPluginLoader } from "./builtin/index.js";

const version = "0.20.2";
const workflowId = "visual-workflow";
const edaId = "eda-toolbox";

function rpc(client: DaemonClient, pluginId: string) {
  return async <Contract extends PluginRpcContract>(
    contract: Contract,
    input: z.input<Contract["input"]>,
  ): Promise<z.output<Contract["output"]>> =>
    contract.output.parse(await client.invokePluginRpc(pluginId, contract.name, input)) as z.output<
      Contract["output"]
    >;
}

async function agentTools(daemon: TestPaseoDaemon, agentId: string) {
  const token = daemon.daemon.agentManager.getAgentMcpToken(agentId);
  if (!token) throw new Error("The workflow participant has no MCP credentials");
  const client = new Client({ name: "workflow-team-test", version: "1.0.0" });
  onTestFinished(() => client.close());
  await client.connect(
    new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${daemon.port}/mcp/agents`), {
      requestInit: { headers: { Authorization: `Bearer ${token}` } },
    }),
  );
  return {
    list: async () => (await client.listTools()).tools.map((entry) => entry.name),
    call: async (name: string, args: Record<string, unknown>) => {
      const result = await client.callTool({ name, arguments: args });
      const content = Array.isArray(result.content) ? result.content[0] : undefined;
      if (result.isError)
        throw new Error(content?.type === "text" ? content.text : "Agent tool failed");
      if (result.structuredContent !== undefined) return result.structuredContent;
      if (content?.type === "text") return JSON.parse(content.text) as unknown;
      return null;
    },
    close: () => client.close(),
  };
}

async function workspace(client: DaemonClient, root: string) {
  const source = await realpath(root);
  const created = await client.createWorkspace({ source: { kind: "directory", path: source } });
  if (!created.workspace) throw new Error(created.error ?? "Workspace creation failed");
  return created.workspace;
}

test("the built-in runs a workflow with a coordinated team, then restores progress and the shared board after restart", async () => {
  const root = await mkdtemp(join(tmpdir(), "paseo-workflow-"));
  onTestFinished(() => rm(root, { recursive: true, force: true }));
  const work = join(root, "workspace");
  await mkdir(work);
  const options = {
    daemonVersion: version,
    pluginsEnabled: false,
    cleanup: false,
    paseoHomeRoot: join(root, "daemon"),
    staticDir: join(root, "web"),
    builtinPlugins: new BuiltinPluginLoader(undefined, [workflowId]),
  };
  let daemon = await createTestPaseoDaemon(options);
  const connect = async () => {
    const client = new DaemonClient({
      url: `ws://127.0.0.1:${daemon.port}/ws`,
      appVersion: version,
    });
    await client.connect();
    return client;
  };
  let client = await connect();
  try {
    expect(await client.listPlugins()).toEqual([]);
    const ws = await workspace(client, work);
    await client.refreshProvidersSnapshot({
      cwd: ws.workspaceDirectory,
      providers: ["agent_core"],
    });
    const send = rpc(client, workflowId);
    const doc = await send(workflowNew, { name: "Team with review" });
    const patched = await send(workflowPatch, {
      id: doc.id,
      expectedRevision: doc.revision,
      action: "apply",
      ops: [{ op: "update_node_data", nodeId: "role", data: { label: "Reviewer" } }],
    });
    expect(patched.applied).toBe(true);
    await expect(
      send(workflowPatch, {
        id: doc.id,
        expectedRevision: doc.revision,
        action: "apply",
        ops: [],
      }),
    ).rejects.toThrow("current workflow revision");
    const change = patched.template;
    const toolGroup = { id: "combo-review", name: "Review tools", tools: ["wf_wait_agent"] };
    expect(
      await send(dshWorkbenchCall, {
        endpoint: "toolComboPut",
        args: { combo: toolGroup },
      }),
    ).toMatchObject({ ok: true, value: toolGroup });
    change.nodes.find(({ id }) => id === "role")!.data.toolComboId = toolGroup.id;
    change.nodes.push(
      {
        id: "coordinator",
        kind: "parent",
        position: { x: 120, y: 160 },
        data: { label: "Coordinator" },
      },
      {
        id: "team",
        kind: "group",
        position: { x: 180, y: 160 },
        data: { label: "Review team", collabPrompt: "Share results", memberIds: ["role"] },
      },
      { id: "pause", kind: "pause", position: { x: 320, y: 160 }, data: { label: "Pause" } },
    );
    change.lines = [
      ["start", "coordinator"],
      ["coordinator", "team"],
      ["team", "pause"],
      ["pause", "end"],
    ].map(([source, target]) => ({
      id: `${source}-${target}`,
      source: source!,
      target: target!,
      sourceHandle: "flow-out",
      targetHandle: "flow-in",
    }));
    const saved = await send(workflowSave, { template: change });
    expect(saved.issues).toEqual([]);
    const run = await send(workflowStart, {
      id: doc.id,
      workspaceId: ws.id,
      provider: "agent_core/gpt-5.4-mini",
      prompt: "Respond with exactly: reviewer-complete",
    });
    const runTarget = { id: run.id, workspaceId: ws.id };
    await expect
      .poll(
        async () => {
          const state = await send(workflowRun, runTarget);
          return { status: state.status, error: state.error };
        },
        { timeout: 15_000 },
      )
      .toEqual({ status: "paused", error: undefined });
    const paused = await send(workflowRun, runTarget);
    expect(paused.steps.coordinator).toMatchObject({
      agentId: run.teamLeadId,
      output: expect.stringContaining("reviewer-complete"),
    });
    expect(paused.groupAgents.team?.role?.output).toContain("reviewer-complete");
    const paseo = createPaseoApi(client);
    expect(
      (await paseo.agents.ref(paused.groupAgents.team!.role!.agentId!).refresh())?.agent.labels,
    ).toMatchObject({ "paseo.parent-agent-id": run.teamLeadId });
    const target = { agentId: run.teamLeadId!, workspaceId: ws.id };
    const roster = await send(teamView, target);
    expect(roster?.members.map((member) => member.agentId)).toEqual([
      run.teamLeadId,
      paused.groupAgents.team?.role?.agentId,
    ]);

    const tools = await agentTools(daemon, target.agentId);
    const review = task.parse(
      await tools.call("team_task_create", {
        subject: "Review result",
        write_scopes: ["reports"],
      }),
    );
    const dependent = task.parse(
      await tools.call("team_task_create", {
        subject: "Publish",
        blocked_by: [review.id],
      }),
    );
    await expect(
      tools.call("team_task_update", {
        task_id: dependent.id,
        expected_revision: dependent.revision,
        action: "claim",
      }),
    ).rejects.toThrow("dependencies");
    const claimed = task.parse(
      await tools.call("team_task_update", {
        task_id: review.id,
        expected_revision: review.revision,
        action: "claim",
      }),
    );
    await expect(
      tools.call("team_task_update", {
        task_id: review.id,
        expected_revision: review.revision,
        action: "complete",
      }),
    ).rejects.toThrow("revision");
    await tools.call("team_task_update", {
      task_id: review.id,
      expected_revision: claimed.revision,
      action: "complete",
    });
    await tools.close();

    const roleId = paused.groupAgents.team!.role!.agentId!;
    expect(paused.toolGroups).toMatchObject({ role: { id: toolGroup.id, tools: toolGroup.tools } });
    const roleTools = await agentTools(daemon, roleId);
    const wfNames = (await roleTools.list()).filter((name) => name.startsWith("wf_"));
    expect(wfNames.sort()).toEqual([
      "wf_group_list",
      "wf_group_message_list",
      "wf_group_message_send",
      "wf_group_task_create",
      "wf_group_task_list",
      "wf_group_task_update",
      "wf_wait_agent",
    ]);
    expect(await roleTools.call("wf_group_list", {})).toMatchObject({
      groups: [{ groupId: "team" }],
    });
    await expect(roleTools.call("wf_group_task_list", { groupId: "unrelated" })).rejects.toThrow(
      "not authorized",
    );
    const counted = await roleTools.call("wf_wait_agent", { nodeId: "coordinator" });
    expect(counted).toMatchObject({
      status: "complete",
      output: expect.stringContaining("reviewer-complete"),
    });
    await roleTools.close();
    const graph = await send(dshWorkbenchCall, {
      endpoint: "teamGraph",
      args: { workspaceId: ws.id, sessionId: roleId },
    });
    expect(graph.ok).toBe(true);
    if (!graph.ok) throw new Error(graph.message);
    const result = teamGraphResult.parse(graph.value);
    expect(result.team).toMatchObject({
      leadId: target.agentId,
      members: [
        { agentId: target.agentId, parentAgentId: null },
        { agentId: roleId, parentAgentId: target.agentId },
      ],
      tasks: [
        { id: review.id, state: "completed" },
        { id: dependent.id, ready: true },
      ],
    });
    expect(result.runs).toMatchObject([
      {
        id: run.id,
        status: "paused",
        roleAgents: { coordinator: target.agentId, role: roleId },
        template: {
          nodes: expect.arrayContaining([
            {
              id: "team",
              kind: "group",
              position: { x: 180, y: 160 },
              data: { label: "Review team", memberIds: ["role"] },
            },
          ]),
        },
      },
    ]);

    await client.close();
    await daemon.close();
    daemon = await createTestPaseoDaemon(options);
    client = await connect();
    const resumedRpc = rpc(client, workflowId);
    const persisted = await resumedRpc(teamView, target);
    expect(persisted?.tasks.find((row) => row.id === dependent.id)).toMatchObject({ ready: true });
    await resumedRpc(workflowControl, { ...runTarget, action: "resume" });
    await expect
      .poll(async () => (await resumedRpc(workflowRun, runTarget)).status)
      .toBe("completed");
    const completed = await resumedRpc(workflowRun, runTarget);
    expect(completed.groupAgents.team?.role?.agentId).toBe(paused.groupAgents.team?.role?.agentId);
  } finally {
    await client.close();
    await daemon.close();
  }
}, 60_000);

test("native Paseo delegation automatically shares the conversation task board", async () => {
  const root = await mkdtemp(join(tmpdir(), "paseo-team-"));
  onTestFinished(() => rm(root, { recursive: true, force: true }));
  const daemon = await createTestPaseoDaemon({
    daemonVersion: version,
    builtinPlugins: new BuiltinPluginLoader(undefined, [workflowId]),
  });
  const client = new DaemonClient({ url: `ws://127.0.0.1:${daemon.port}/ws`, appVersion: version });
  try {
    await client.connect();
    const ws = await workspace(client, root);
    const paseo = createPaseoApi(client);
    const lead = await paseo.workspaces.ref(ws.id).agents.create({
      config: { provider: "agent_core/test-model" },
      prompt: "Respond with exactly: starter",
    });
    await lead.waitForFinish();
    const target = { workspaceId: ws.id, agentId: lead.id };
    const send = rpc(client, workflowId);
    expect(await send(teamView, target)).toBeNull();
    expect(
      await send(dshWorkbenchCall, {
        endpoint: "teamGraph",
        args: { workspaceId: ws.id, sessionId: lead.id },
      }),
    ).toMatchObject({ ok: true, value: { conversation: { id: lead.id }, team: null, runs: [] } });
    const leadTools = await agentTools(daemon, lead.id);
    const toolNames = await leadTools.list();
    expect(toolNames).toEqual(
      expect.arrayContaining([
        "create_agent",
        "send_agent_prompt",
        "get_agent_status",
        "cancel_agent",
        "team_list",
        "team_task_list",
        "team_task_get",
      ]),
    );
    for (const tool of ["spawn_teammate", "send_message", "wait_agent", "interrupt_agent"])
      expect(toolNames).not.toContain(tool);
    const reviewer = (await leadTools.call("create_agent", {
      title: "Reviewer",
      provider: "agent_core/test-model",
      initialPrompt: "Respond with exactly: teammate-ready",
      notifyOnFinish: false,
    })) as { agentId: string };
    await expect
      .poll(async () => (await paseo.agents.ref(reviewer.agentId).refresh())?.agent.status)
      .toBe("idle");
    expect(await send(teamView, target)).toMatchObject({
      leadId: lead.id,
      members: [{ name: "lead" }, { title: "Reviewer", agentId: reviewer.agentId }],
      tasks: [],
    });
    expect(await send(teamView, { workspaceId: ws.id, agentId: reviewer.agentId })).toMatchObject({
      leadId: lead.id,
      members: [{ agentId: lead.id }, { agentId: reviewer.agentId }],
      tasks: [],
    });
    const reviewerTools = await agentTools(daemon, reviewer.agentId);
    const taskDraft = task.parse(await leadTools.call("team_task_create", { subject: "Review" }));
    const reviewerName = (await send(teamView, target))?.members.find(
      (entry) => entry.agentId === reviewer.agentId,
    )?.name;
    expect(reviewerName).toEqual(expect.any(String));
    const assigned = task.parse(
      await leadTools.call("team_task_update", {
        task_id: taskDraft.id,
        expected_revision: taskDraft.revision,
        action: "reassign",
        owner: reviewerName,
      }),
    );
    expect(await reviewerTools.call("team_list", {})).toMatchObject({
      leadId: lead.id,
      tasks: [{ id: taskDraft.id, owner: reviewerName }],
    });
    expect(
      await reviewerTools.call("team_task_update", {
        task_id: assigned.id,
        expected_revision: assigned.revision,
        action: "complete",
      }),
    ).toMatchObject({ id: taskDraft.id, status: "completed" });
    const nested = (await reviewerTools.call("create_agent", {
      title: "Verifier",
      provider: "agent_core/test-model",
      initialPrompt: "Respond with exactly: verifier-ready",
      notifyOnFinish: false,
    })) as { agentId: string };
    const nestedTools = await agentTools(daemon, nested.agentId);
    expect(await nestedTools.call("team_list", {})).toMatchObject({
      leadId: lead.id,
      members: [{ agentId: lead.id }, { agentId: reviewer.agentId }, { agentId: nested.agentId }],
    });
    const another = join(root, "other");
    await mkdir(another);
    const other = await workspace(client, another);
    const external = (await leadTools.call("create_agent", {
      title: "Other workspace",
      provider: "agent_core/test-model",
      workspaceId: other.id,
      initialPrompt: "Respond with exactly: other-ready",
      notifyOnFinish: false,
    })) as { agentId: string };
    expect(await send(teamView, { workspaceId: ws.id, agentId: external.agentId })).toBeNull();
    expect(
      await send(teamView, { workspaceId: other.id, agentId: external.agentId }),
    ).toMatchObject({
      leadId: external.agentId,
      members: [
        { agentId: external.agentId },
        { agentId: lead.id, readOnly: true },
        { agentId: reviewer.agentId, readOnly: true },
        { agentId: nested.agentId, readOnly: true },
      ],
      tasks: [],
    });
    const externalTools = await agentTools(daemon, external.agentId);
    expect(await externalTools.call("team_list", {})).toMatchObject({
      leadId: external.agentId,
      members: [{ agentId: external.agentId }],
      tasks: [],
    });
    expect(
      await send(dshWorkbenchCall, {
        endpoint: "teamGraph",
        args: { workspaceId: other.id, sessionId: external.agentId },
      }),
    ).toMatchObject({
      ok: true,
      value: {
        team: {
          leadId: external.agentId,
          members: [
            { agentId: external.agentId, parentAgentId: lead.id },
            { agentId: lead.id, parentAgentId: null, readOnly: true },
            { agentId: reviewer.agentId, parentAgentId: lead.id, readOnly: true },
            { agentId: nested.agentId, parentAgentId: reviewer.agentId, readOnly: true },
          ],
          tasks: [],
        },
        runs: [],
      },
    });
    expect(
      await send(dshWorkbenchCall, {
        endpoint: "teamGraph",
        args: { workspaceId: ws.id, sessionId: external.agentId },
      }),
    ).toEqual({ ok: true, value: { team: null, runs: [] } });
    await leadTools.call("send_agent_prompt", {
      agentId: reviewer.agentId,
      prompt: "Respond with exactly: teammate-reply",
      notifyOnFinish: false,
    });
    await expect
      .poll(async () => (await paseo.agents.ref(reviewer.agentId).waitForFinish(500)).lastMessage)
      .toContain("teammate-reply");
    await client.detachAgent(reviewer.agentId);
    expect(await send(teamView, target)).toMatchObject({
      leadId: lead.id,
      members: [{ agentId: lead.id }, { agentId: external.agentId, readOnly: true }],
      tasks: [{ id: taskDraft.id }],
    });
    expect(await nestedTools.call("team_list", {})).toMatchObject({
      leadId: reviewer.agentId,
      tasks: [],
    });
    await paseo.agents.ref(nested.agentId).waitForFinish();
    await client.archiveAgent(nested.agentId);
    expect(await send(teamView, { workspaceId: ws.id, agentId: reviewer.agentId })).toBeNull();
    await expect(client.invokePluginRpc(workflowId, "team.enable", target)).rejects.toThrow();
  } finally {
    await client.close();
    await daemon.close();
  }
}, 45_000);

test("EDA toolbox generates DC sources and observes a locally configured job through Paseo", async () => {
  const root = await mkdtemp(join(tmpdir(), "paseo-eda-"));
  onTestFinished(() => rm(root, { recursive: true, force: true }));
  const daemon = await createTestPaseoDaemon({
    daemonVersion: version,
    pluginsEnabled: false,
    builtinPlugins: new BuiltinPluginLoader(undefined, [edaId]),
  });
  const client = new DaemonClient({ url: `ws://127.0.0.1:${daemon.port}/ws`, appVersion: version });
  onTestFinished(async () => {
    await client.close();
    await daemon.close();
  });
  await client.connect();
  const send = rpc(client, edaId);
  const prefs = settingsRpc(config.id);
  const current = await send(prefs.read, {});
  await send(prefs.write, {
    revision: current.revision,
    values: { agentTools: true, commands: { iverilog: process.execPath }, maxConcurrent: 1 },
  });
  expect(await send(edaEnvironment, {})).toMatchObject({ maxConcurrent: 1, activeJobs: 0 });

  const ws = await workspace(client, root);
  const workspaceId = ws.id;
  await writeFile(join(root, "top.v"), "module top(input clk); endmodule\n");
  await writeFile(join(root, "cell.db"), "test library placeholder\n");
  const created = object.parse(
    await send(edaProjects, {
      workspaceId,
      command: { action: "create", name: "EDA fixture", root },
    }),
  );
  const projectId = String(created.id);
  const saved = object.parse(
    await send(edaProjects, {
      command: {
        action: "save",
        projectId,
        expectedRevision: Number(created.revision),
        changes: {
          targetLibraries: ["cell.db"],
          toolbox: { ...object.parse(created.toolbox), source_files: ["top.v"] },
        },
      },
    }),
  );
  expect(saved.revision).toBe(Number(created.revision) + 1);
  await expect(
    send(edaProjects, {
      command: {
        action: "save",
        projectId,
        expectedRevision: Number(created.revision),
        changes: {},
      },
    }),
  ).rejects.toThrow("Project changed");
  const preview = await send(edaScripts, {
    workspaceId,
    projectId,
    action: "generate",
    args: { stage: "constraints" },
  });
  expect(JSON.stringify(preview)).toContain("create_clock");
  const bundle = await send(edaGenerate, { workspaceId, projectId, flowStage: "synthesis" });
  expect(bundle.executed).toBe(false);
  const manifest = JSON.parse(
    await readFile(join(String(bundle.flowDirectory), "manifest.json"), "utf8"),
  );
  expect(manifest.files).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ sha256: expect.stringMatching(/^[a-f0-9]{64}$/) }),
    ]),
  );
  await expect(send(edaRun, { workspaceId, tool: "dc", args: [] })).rejects.toThrow("disabled");
  const job = await send(edaRun, {
    workspaceId,
    workflowRunId: "first-run",
    tool: "iverilog",
    args: ["-e", "require('node:fs').writeFileSync('result.txt', 'fixture output');"],
    expectedArtifacts: ["result.txt"],
  });
  const jobId = String(job.id);
  await expect.poll(async () => (await send(edaJob, { jobId })).status).toBe("completed");
  expect(await send(edaRead, { jobId, file: "result.txt" })).toMatchObject({
    text: "fixture output",
    complete: true,
  });
  await expect(send(edaRead, { jobId, file: "../top.v" })).rejects.toThrow();
  expect(await send(edaJobs, { workspaceId })).toEqual(
    expect.arrayContaining([expect.objectContaining({ id: jobId })]),
  );
  const displaced = await send(edaRun, {
    workspaceId,
    workflowRunId: "second-run",
    tool: "iverilog",
    args: ["-e", "setInterval(() => {}, 1000)"],
  });
  expect(
    (await send(edaJobs, { workspaceId, workflowRunId: "first-run" })).map((entry) => entry.id),
  ).toEqual([jobId]);
  expect(
    (await send(edaJobs, { workspaceId, workflowRunId: "second-run" })).map((entry) => entry.id),
  ).toEqual([displaced.id]);
  const timerId = String(displaced.id);
  expect(await send(edaCancel, { jobId: timerId })).toMatchObject({ cancellationRequested: true });
  await expect.poll(async () => (await send(edaJob, { jobId: timerId })).status).toBe("cancelled");
}, 60_000);
