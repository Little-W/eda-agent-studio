import { once } from "node:events";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve as resolvePath } from "node:path";
import { promisify } from "node:util";
import { createPaseoApi } from "@getpaseo/client";
import { expect, onTestFinished, test, vi } from "vitest";
import { BuiltinPluginLoader } from "../../../packages/server/src/server/plugins/builtin/index.js";
import { DaemonClient } from "../../../packages/server/src/server/test-utils/daemon-client.js";
import { createTestAgentClients } from "../../../packages/server/src/server/test-utils/fake-agent-client.js";
import { createTestPaseoDaemon } from "../../../packages/server/src/server/test-utils/paseo-daemon.js";
import { workflowList, workflowRun } from "../shared/workflows.js";

const enabled = process.env.VISUAL_WORKFLOW_REAL_PROVIDER === "1";
const pluginId = "visual-workflow";
const modelId = "gpt-5.4-mini";
const tools = ["wf_create_template", "wf_create_instance", "wf_run_instance"] as const;

interface ResponseTool {
  name?: string;
  tools?: ResponseTool[];
}

function findTool(available: ResponseTool[], name: string) {
  for (const candidate of available) {
    if (candidate.name?.endsWith(name)) return { name: candidate.name };
    const member = candidate.tools?.find((entry) => entry.name === name);
    if (member) return { name, namespace: candidate.name };
  }
}

function captureToolResults(
  input: unknown,
  namesByCall: Map<string, string>,
  results: Map<string, string>,
) {
  if (!Array.isArray(input)) return;
  for (const item of input) {
    if (item?.type !== "function_call_output") continue;
    const name = namesByCall.get(String(item.call_id));
    if (name) results.set(name, JSON.stringify(item.output));
  }
}

async function prepareProviderBinary(base: string, root: string) {
  const binary = process.env.EDA_AGENT_CORE_BIN;
  if (base !== "agent_core" || !binary) return undefined;
  try {
    await promisify(execFile)(binary, ["app-server", "--help"], { timeout: 5_000 });
    return;
  } catch (error) {
    if (!(error instanceof Error) || !error.message.includes("unexpected argument 'app-server'"))
      throw error;
  }
  const launcher = join(root, "launch-app-server.sh");
  await symlink(resolvePath(binary), join(root, "app-server-binary"));
  await writeFile(
    launcher,
    '#!/bin/sh\nif [ "$1" = app-server ]; then shift; fi\nexec "$(dirname "$0")/app-server-binary" "$@"\n',
    { mode: 0o700 },
  );
  vi.stubEnv("EDA_AGENT_CORE_BIN", launcher);
  vi.stubEnv("DFT_AGENT_CORE_BIN", undefined);
  onTestFinished(() => {
    vi.unstubAllEnvs();
  });
}

test.runIf(enabled)(
  "a real provider process calls all three workflow tools in a single turn",
  async () => {
    const root = await mkdtemp(join(tmpdir(), "paseo-workflow-provider-"));
    const home = join(root, "provider");
    const workspacePath = join(root, "workspace");
    await Promise.all([mkdir(home), mkdir(workspacePath)]);
    onTestFinished(() => rm(root, { recursive: true, force: true }));
    const calls: string[] = [];
    const issues: string[] = [];
    const namesByCall = new Map<string, string>();
    const toolResults = new Map<string, string>();
    let responseNumber = 0;
    const server = createServer(async (req, res) => {
      if (req.method !== "POST" || req.url !== "/v1/responses") {
        res.writeHead(404).end();
        return;
      }
      let body = "";
      for await (const chunk of req) body += String(chunk);
      const parsed = JSON.parse(body) as { tools?: ResponseTool[]; input?: unknown };
      captureToolResults(parsed.input, namesByCall, toolResults);
      const context = JSON.stringify(parsed.input ?? []);
      const number = ++responseNumber;
      const responseId = `resp-${number}`;
      let item: Record<string, unknown> = {
        type: "message",
        role: "assistant",
        id: `msg-${number}`,
        content: [{ type: "output_text", text: "NATIVE_WORKFLOW_DONE" }],
      };
      const authoring =
        context.includes("AUTHOR_WORKFLOW_NATIVE") ||
        (calls.length > 0 && context.includes("function_call_output"));
      const name = authoring ? tools[calls.length] : undefined;
      if (name) {
        const available = parsed.tools ?? [];
        const exposed = findTool(available, name);
        const templateId = /tpl-[a-f\d-]{36}/.exec(
          toolResults.get("wf_create_template") ?? "",
        )?.[0];
        const flowId = /flow-[a-f\d-]{36}/.exec(toolResults.get("wf_create_instance") ?? "")?.[0];
        if (
          !exposed ||
          (name === "wf_create_instance" && !templateId) ||
          (name === "wf_run_instance" && !flowId)
        ) {
          issues.push(
            `Tool or its previous result unavailable: ${name} (available: ${available.map((entry) => entry.name).join(", ")})`,
          );
        } else {
          calls.push(name);
          const args = {
            wf_create_template: { name: "Native workflow" },
            wf_create_instance: { templateId },
            wf_run_instance: { flowId, prompt: "RUN_WORKFLOW_NATIVE" },
          }[name];
          const callId = `call-${number}`;
          namesByCall.set(callId, name);
          item = {
            type: "function_call",
            ...exposed,
            call_id: callId,
            arguments: JSON.stringify(args),
          };
        }
      }
      const events = [
        { type: "response.created", response: { id: responseId } },
        { type: "response.output_item.done", item },
        {
          type: "response.completed",
          response: {
            id: responseId,
            usage: { input_tokens: 0, output_tokens: 0, total_tokens: 0 },
          },
        },
      ];
      res
        .writeHead(200, { "content-type": "text/event-stream" })
        .end(
          events
            .map((event) => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`)
            .join(""),
        );
    });
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    onTestFinished(() => new Promise<void>((resolve) => server.close(() => resolve())));
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Expected a loopback HTTP port.");
    const config = [
      `model = "${modelId}"`,
      'model_provider = "visual_workflow_test"',
      'approval_policy = "never"',
      'sandbox_mode = "read-only"',
      "[model_providers.visual_workflow_test]",
      'name = "Local workflow test"',
      `base_url = "http://127.0.0.1:${address.port}/v1"`,
      'wire_api = "responses"',
      "request_max_retries = 0",
      "stream_max_retries = 0",
      "[features]",
      "tool_search = false",
    ];
    await writeFile(join(home, "config.toml"), config.join("\n"));
    const base = Object.hasOwn(createTestAgentClients(), "agent_core") ? "agent_core" : "codex";
    await prepareProviderBinary(base, root);
    const daemon = await createTestPaseoDaemon({
      daemonVersion: "0.20.2",
      pluginsEnabled: false,
      agentClients: {},
      builtinPlugins: new BuiltinPluginLoader(undefined, [pluginId]),
      providerOverrides: {
        [base]: {
          env: { CODEX_HOME: home, EDA_AGENT_CORE_HOME: home },
          models: [{ id: modelId, label: "Local workflow test", isDefault: true }],
        },
      },
    });
    const client = new DaemonClient({
      url: `ws://127.0.0.1:${daemon.port}/ws`,
      appVersion: "0.20.2",
    });
    onTestFinished(async () => {
      await client.close();
      await daemon.close();
    });
    await client.connect();
    const created = await client.createWorkspace({
      source: { kind: "directory", path: workspacePath },
    });
    if (!created.workspace) throw new Error(created.error ?? "Workspace creation failed.");
    const workspaceId = created.workspace.id;
    await client.refreshProvidersSnapshot({ cwd: workspacePath, providers: [base] });
    const paseo = createPaseoApi(client);
    const { entries } = await paseo.providers.snapshot({ cwd: workspacePath });
    const catalog = entries.find((entry) => entry.provider === base && entry.status === "ready");
    const selected = catalog?.models?.find(
      (model) => model.id === modelId && model.isSelectable !== false,
    );
    if (!selected) throw new Error(`The local Paseo catalog did not publish ${base}/${modelId}.`);
    const owner = await paseo.workspaces.ref(workspaceId).agents.create({
      config: { provider: `${base}/${selected.id}`, modeId: "full-access" },
      prompt: "AUTHOR_WORKFLOW_NATIVE",
    });
    const result = await owner.waitForFinish(30_000);
    expect(result).toMatchObject({ status: "idle", lastMessage: "NATIVE_WORKFLOW_DONE" });
    expect(issues).toEqual([]);
    expect(calls).toEqual(tools);
    expect(toolResults.get("wf_run_instance")).toContain("runId");
    const listRuns = async () =>
      workflowList.output.parse(
        await client.invokePluginRpc(pluginId, workflowList.name, { workspaceId }),
      ).runs;
    await expect
      .poll(async () => (await listRuns())[0]?.status, { timeout: 15_000 })
      .toBe("completed");
    const [{ id }] = await listRuns();
    const run = workflowRun.output.parse(
      await client.invokePluginRpc(pluginId, workflowRun.name, { id, workspaceId }),
    );
    expect(run).toMatchObject({
      parentAgentId: owner.id,
      steps: { role: { output: "NATIVE_WORKFLOW_DONE" } },
    });
    expect((await paseo.agents.ref(run.teamLeadId!).refresh())?.agent.labels).toMatchObject({
      "paseo.parent-agent-id": owner.id,
    });
  },
  75_000,
);
import { execFile } from "node:child_process";
