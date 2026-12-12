import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test, vi } from "vitest";
import { z } from "zod";
import {
  dshResult,
  dshWorkbenchInfo,
  dshRequest,
} from "../../../../../plugins/visual-workflow/shared/dsh-workbench.js";
import { template } from "../../../../../plugins/visual-workflow/shared/workflows.js";
import { DaemonClient } from "../test-utils/daemon-client.js";
import { createTestPaseoDaemon, type TestPaseoDaemon } from "../test-utils/paseo-daemon.js";
import { BuiltinPluginLoader } from "./builtin/index.js";

const pluginId = "visual-workflow";
const version = "0.20.2";
const object = z.record(z.string(), z.json());
type Call = z.input<typeof dshRequest>;

function workbench(client: DaemonClient) {
  return {
    rpc: (name: string, fields: Record<string, unknown> = {}) =>
      client.invokePluginRpc(pluginId, name, fields),
    call: async (endpoint: Call["endpoint"], args: Call["args"] = {}) =>
      dshResult.parse(await client.invokePluginRpc(pluginId, "workbench.call", { endpoint, args })),
  };
}

function value(result: z.output<typeof dshResult>) {
  if (!result.ok) throw new Error(result.message);
  return result.value;
}

const serviceResponse = z.object({
  id: z.string(),
  endpoint: z.string(),
  apiKey: z.string(),
  model: z.string(),
  status: z.literal("running"),
});

async function sandbox(
  action: (
    workspace: string,
    boot: () => Promise<{ daemon: TestPaseoDaemon; client: DaemonClient }>,
  ) => Promise<void>,
) {
  const root = await mkdtemp(join(tmpdir(), "paseo-workbench-"));
  const working = join(root, "workspace");
  const pluginRoot =
    process.env.PASEO_VW_PACKAGED_TEST === "1"
      ? fileURLToPath(new URL("../../../dist/server/builtin-plugins/", import.meta.url))
      : undefined;
  const connections: Array<{ daemon: TestPaseoDaemon; client: DaemonClient }> = [];
  await mkdir(working);
  try {
    await action(await realpath(working), async () => {
      const daemon = await createTestPaseoDaemon({
        daemonVersion: version,
        pluginsEnabled: false,
        cleanup: false,
        paseoHomeRoot: join(root, "daemon"),
        staticDir: join(root, "web"),
        builtinPlugins: new BuiltinPluginLoader(pluginRoot, [pluginId]),
      });
      const client = new DaemonClient({
        url: `ws://127.0.0.1:${daemon.port}/ws`,
        appVersion: version,
      });
      connections.push({ daemon, client });
      await client.connect();
      return { daemon, client };
    });
  } finally {
    for (const { daemon, client } of connections.toReversed()) {
      await client.close();
      await daemon.close();
    }
    await rm(root, { recursive: true, force: true });
  }
}

async function setupWorkspace(client: DaemonClient, cwd: string) {
  const response = await client.createWorkspace({ source: { kind: "directory", path: cwd } });
  if (!response.workspace) throw new Error(response.error ?? "Test workspace creation failed.");
  return response.workspace.id;
}

test("shares Studio templates with Paseo, rejects stale edits, and restores schedules without DSH", async () => {
  await sandbox(async (cwd, boot) => {
    const { daemon, client } = await boot();
    const { call, rpc } = workbench(client);
    const workspaceId = await setupWorkspace(client, cwd);
    await client.refreshProvidersSnapshot({ cwd, providers: ["codex"] });
    const doc = template.parse(await rpc("workflow.new", { name: "Review workflow" }));
    expect(
      z
        .array(template)
        .parse(value(await call("listFlowTemplates")))
        .map(({ id }) => id),
    ).toContain(doc.id);
    const edited = template.parse(
      value(
        await call("putFlowTemplate", {
          template: object.parse({ ...doc, name: "Review revised" }),
        }),
      ),
    );
    expect(template.parse(await rpc("workflow.read", { id: doc.id }))).toMatchObject({
      name: "Review revised",
      revision: edited.revision,
    });
    expect(await call("putFlowTemplate", { template: object.parse(doc) })).toMatchObject({
      ok: false,
      status: 409,
    });
    const { json } = z
      .object({ json: z.string() })
      .parse(value(await call("exportFlowTemplate", { id: doc.id })));
    const copied = z
      .object({ template })
      .parse(value(await call("importWorkflow", { json, conflictMode: "rename" })));
    expect(copied.template.id).not.toBe(doc.id);
    expect(await call("importWorkflow", { json: "{}" })).toMatchObject({ ok: false, status: 400 });
    const { sessionId } = z
      .object({ sessionId: z.string().uuid() })
      .parse(value(await call("createSession", { workspaceId, title: "Schedule owner" })));
    const task = {
      taskId: "task-review",
      name: "Review daily",
      workflowTemplateId: doc.id,
      ownerSessionId: sessionId,
      sessionMode: "current-session",
      enabled: false,
      timezone: "UTC",
      window: { unbounded: true, daysOfWeek: [], timeRanges: [{ start: "00:00", end: "23:59" }] },
      triggerMode: "daily_time",
      dailyTimeConfig: { timePoints: ["12:00"] },
    };
    expect(await call("schedulerTaskPut", { task })).toMatchObject({
      ok: true,
      value: { taskId: task.taskId, enabled: false },
    });
    await writeFile(join(cwd, "condition.mjs"), "console.log('true');\n");
    expect(
      await call("schedulerTaskPut", {
        task: { ...task, condition: { enabled: true, scriptPath: join(cwd, "condition.mjs") } },
      }),
    ).toMatchObject({ ok: true });
    expect(
      await call("schedulerTaskPut", {
        task: { ...task, condition: { enabled: true, scriptPath: fileURLToPath(import.meta.url) } },
      }),
    ).toMatchObject({ ok: false });
    await client.close();
    await daemon.close();
    const next = workbench((await boot()).client);
    const info = dshWorkbenchInfo.output.parse(await next.rpc("workbench.info"));
    expect(info).toMatchObject({ ok: true, sessions: [{ id: sessionId, workspaceId }] });
    expect(value(await next.call("schedulerTasks"))).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ task: expect.objectContaining({ taskId: task.taskId }) }),
      ]),
    );
    expect(template.parse(await next.rpc("workflow.read", { id: doc.id })).name).toBe(
      "Review revised",
    );
  });
}, 30_000);

test("routes service requests to isolated native conversations and preserves them across service restarts", async () => {
  await sandbox(async (cwd, boot) => {
    const { daemon, client } = await boot();
    const { call, rpc } = workbench(client);
    const workspaceId = await setupWorkspace(client, cwd);
    await client.refreshProvidersSnapshot({ cwd, providers: ["codex"] });
    const { sessionId } = z
      .object({ sessionId: z.string().uuid() })
      .parse(value(await call("createSession", { workspaceId })));
    const doc = template.parse(await rpc("workflow.new", { name: "Service workflow" }));
    const serviceId = "svc-isolation";
    value(
      await call("putService", {
        sessionId,
        service: object.parse({ ...doc, id: serviceId, revision: 0 }),
      }),
    );
    const start = async () =>
      serviceResponse.parse(value(await call("serviceStart", { sessionId, serviceId })));
    const source = await start();
    const complete = async (
      service: z.output<typeof serviceResponse>,
      userId: string,
      content: string,
    ) => {
      const response = await fetch(`${service.endpoint}/chat/completions`, {
        method: "POST",
        headers: { authorization: `Bearer ${service.apiKey}`, "content-type": "application/json" },
        body: JSON.stringify({
          model: service.model,
          user_id: userId,
          messages: [{ role: "user", content }],
        }),
      });
      const body = await response.json();
      expect(response.status, JSON.stringify(body)).toBe(200);
      return z
        .object({ choices: z.array(z.object({ message: z.object({ content: z.string() }) })) })
        .parse(body).choices[0]!.message.content;
    };
    expect(await complete(source, "first-user", "Respond with exactly: first-result")).toContain(
      "first-result",
    );
    expect(await complete(source, "second-user", "Respond with exactly: second-result")).toContain(
      "second-result",
    );
    const ids = join(
      daemon.paseoHome,
      "plugin-data",
      pluginId,
      "workbench",
      "services",
      `${serviceId}.sessions.json`,
    );
    const identities = z.record(z.string(), z.string().uuid());
    const beforeStop = identities.parse(JSON.parse(await readFile(ids, "utf8")));
    expect(Object.values(beforeStop)).toHaveLength(2);
    expect(new Set(Object.values(beforeStop)).size).toBe(2);
    expect(Object.keys(beforeStop)).not.toContain("first-user");
    expect(await call("serviceStop", { sessionId, serviceId })).toMatchObject({
      ok: true,
      value: { status: "stopped" },
    });
    const restarted = await start();
    expect(restarted.apiKey).not.toBe(source.apiKey);
    await complete(restarted, "first-user", "Respond with exactly: next-result");
    expect(identities.parse(JSON.parse(await readFile(ids, "utf8")))).toEqual(beforeStop);
  });
}, 30_000);

test("starts a persisted due workflow after daemon restart without opening Studio", async () => {
  await sandbox(async (cwd, boot) => {
    const { daemon, client } = await boot();
    const { call, rpc } = workbench(client);
    const workspaceId = await setupWorkspace(client, cwd);
    await client.refreshProvidersSnapshot({ cwd, providers: ["codex"] });
    const { sessionId } = z
      .object({ sessionId: z.string().uuid() })
      .parse(value(await call("createSession", { workspaceId })));
    const doc = template.parse(await rpc("workflow.new", { name: "Scheduled run" }));
    const task = {
      taskId: "task-auto-start",
      name: "Start without Studio",
      workflowTemplateId: doc.id,
      ownerSessionId: sessionId,
      sessionMode: "current-session",
      enabled: true,
      timezone: "UTC",
      window: { unbounded: true, daysOfWeek: [], timeRanges: [{ start: "00:00", end: "23:59" }] },
      triggerMode: "daily_time",
      dailyTimeConfig: { timePoints: ["12:00"] },
    };
    value(await call("schedulerTaskPut", { task }));
    await client.close();
    await daemon.close();
    vi.useFakeTimers({ toFake: ["Date", "setInterval", "clearInterval"] });
    vi.setSystemTime(new Date("2030-01-02T11:59:45Z"));
    try {
      const restarted = await boot();
      try {
        const path = join(
          restarted.daemon.paseoHome,
          "plugin-data",
          pluginId,
          "workbench",
          "scheduler-tasks.json",
        );
        const state = z.object({
          runtimes: z.record(
            z.string(),
            z.object({
              currentRunId: z.string().nullable(),
              lastResult: z.string().nullable(),
              lastTriggeredAt: z.string().nullable(),
            }),
          ),
        });
        await vi.advanceTimersByTimeAsync(30_000);
        await expect
          .poll(
            async () => {
              return state.parse(JSON.parse(await readFile(path, "utf8"))).runtimes[task.taskId];
            },
            { timeout: 12_000, interval: 250 },
          )
          .toMatchObject({ lastResult: "started", lastTriggeredAt: "2030-01-02T12:00:00.000Z" });
        const native = workbench(restarted.client);
        const history = z.array(z.object({ id: z.string(), status: z.string() }));
        const runtime = state.parse(JSON.parse(await readFile(path, "utf8"))).runtimes[
          task.taskId
        ]!;
        expect(runtime.currentRunId).toBeTruthy();
        const run = object.parse(
          value(await native.call("runStatus", { sessionId, runId: runtime.currentRunId! })),
        );
        const flowId = z.string().parse(run.flowId);
        await expect
          .poll(
            async () =>
              value(await native.call("runStatus", { sessionId, runId: runtime.currentRunId! })),
            {
              timeout: 5000,
            },
          )
          .toMatchObject({ status: "completed" });
        expect(
          history
            .parse(value(await native.call("runHistory", { sessionId, flowId })))
            .map(({ id }) => id),
        ).toContain(runtime.currentRunId);
      } finally {
        await restarted.client.close();
        await restarted.daemon.close();
      }
    } finally {
      vi.useRealTimers();
    }
  });
}, 45_000);
