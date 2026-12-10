import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, onTestFinished, test, vi } from "vitest";
import {
  dshWorkbenchCall,
  dshWorkbenchInfo,
} from "../../../../../plugins/visual-workflow/shared/dsh-workbench.js";
import {
  workflowList,
  workflowRead,
  workflowRun,
  workflowStart,
} from "../../../../../plugins/visual-workflow/shared/workflows.js";
import {
  DEFAULT_DFT_WORKFLOW_ID,
  DEFAULT_UVM_WAVEFORM_WORKFLOW_ID,
  DEFAULT_CDV_VCS_WORKFLOW_ID,
  draft,
} from "../../../../../plugins/visual-workflow/server/graphs.js";
import { importLegacyResources } from "../../../../../plugins/visual-workflow/server/legacy-import.js";
import {
  writePrivateFile,
  writePrivateJson,
} from "../../../../../plugins/visual-workflow/server/records.js";
import { DaemonClient } from "../test-utils/daemon-client.js";
import { createTestPaseoDaemon } from "../test-utils/paseo-daemon.js";
import { BuiltinPluginLoader } from "./builtin/index.js";

test("the workbench reads reusable resources after the original data has been removed", async () => {
  const directory = await mkdtemp(join(tmpdir(), "paseo-import-workbench-"));
  onTestFinished(() => rm(directory, { recursive: true, force: true }));
  const workspacePath = join(directory, "workspace");
  const source = join(directory, "legacy");
  const skills = join(directory, "legacy-skills");
  const daemonHomeRoot = join(directory, "daemon");
  const legacy = draft("Imported graph");
  const nested = draft("Review subgraph");
  const role = legacy.nodes.find((node) => node.id === "role")!;
  role.kind = "subgraph";
  role.data = {
    label: "Review subgraph",
    graph: { mode: nested.mode, nodes: nested.nodes, lines: nested.lines },
  };
  await Promise.all([
    mkdir(workspacePath),
    writePrivateJson(join(source, "flow-templates", `${legacy.id}.json`), legacy),
    writePrivateJson(join(source, "knowledge", "skills-index.json"), {
      schemaVersion: 1,
      skills: {
        "wf-review": { name: "wf-review", description: "Review", whenToUse: "When reviewing" },
      },
    }),
    writePrivateFile(join(skills, "wf-review", "SKILL.md"), "# Review\n\nReview fixture."),
  ]);
  await importLegacyResources({
    source,
    skills,
    target: join(daemonHomeRoot, ".paseo", "plugin-data", "visual-workflow", "workbench"),
  });
  await Promise.all([rm(source, { recursive: true }), rm(skills, { recursive: true })]);
  vi.stubEnv("DSH_HOME", source);
  onTestFinished(() => vi.unstubAllEnvs());

  const pluginId = "visual-workflow";
  const packaged = process.env.PASEO_VW_PACKAGED_TEST === "1";
  const pluginRoot = fileURLToPath(
    new URL(
      packaged ? "../../../dist/server/builtin-plugins/" : "../../../../../plugins/",
      import.meta.url,
    ),
  );
  const daemon = await createTestPaseoDaemon({
    daemonVersion: "0.20.2",
    builtinPlugins: new BuiltinPluginLoader(pluginRoot, [pluginId]),
    paseoHomeRoot: daemonHomeRoot,
    staticDir: join(directory, "web"),
  });
  onTestFinished(() => daemon.close());
  const client = new DaemonClient({
    url: `ws://127.0.0.1:${daemon.port}/ws`,
    appVersion: "0.20.2",
  });
  await client.connect();
  onTestFinished(() => client.close());
  const call = async (endpoint: typeof dshWorkbenchCall.input._output.endpoint, args = {}) => {
    const result = dshWorkbenchCall.output.parse(
      await client.invokePluginRpc(pluginId, dshWorkbenchCall.name, { endpoint, args }),
    );
    if (!result.ok) throw new Error(result.message);
    return result.value;
  };
  const created = await client.createWorkspace({
    source: { kind: "directory", path: workspacePath },
  });
  const workspaceId = created.workspace?.id;
  expect(workspaceId).toBeDefined();

  const info = dshWorkbenchInfo.output.parse(
    await client.invokePluginRpc(pluginId, dshWorkbenchInfo.name, {}),
  );
  expect(info).toMatchObject({
    ok: true,
    workspaces: expect.arrayContaining([expect.objectContaining({ id: workspaceId })]),
  });
  expect(await call("listFlowTemplates")).toEqual(
    expect.arrayContaining([expect.objectContaining({ id: legacy.id })]),
  );
  expect(await call("listExperiences")).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        id: "wf-review",
        content: expect.stringContaining("Review fixture."),
      }),
    ]),
  );

  const saved = await call("putFlowTemplate", {
    template: { ...legacy, name: "Edited on canvas" },
  });
  expect(saved).toMatchObject({ id: legacy.id, revision: 2 });
  const read = await client.invokePluginRpc(pluginId, workflowRead.name, { id: legacy.id });
  expect(read).toMatchObject({ id: legacy.id, revision: 2, name: "Edited on canvas" });
  const list = workflowList.output.parse(
    await client.invokePluginRpc(pluginId, workflowList.name, { workspaceId }),
  );
  expect(list.templates.filter(({ id }) => id === legacy.id)).toEqual([
    { id: legacy.id, name: "Edited on canvas", description: legacy.description, revision: 2 },
  ]);
  for (const id of [
    DEFAULT_DFT_WORKFLOW_ID,
    DEFAULT_UVM_WAVEFORM_WORKFLOW_ID,
    DEFAULT_CDV_VCS_WORKFLOW_ID,
  ]) {
    expect(list.templates.filter((entry) => entry.id === id)).toHaveLength(1);
  }
  await client.refreshProvidersSnapshot({ cwd: workspacePath, providers: ["agent_core"] });
  const started = workflowStart.output.parse(
    await client.invokePluginRpc(pluginId, workflowStart.name, {
      id: legacy.id,
      workspaceId,
      provider: "agent_core/gpt-5.4-mini",
      prompt: "Respond with exactly: Imported subgraph ran",
    }),
  );
  await expect
    .poll(
      async () =>
        workflowRun.output.parse(
          await client.invokePluginRpc(pluginId, workflowRun.name, { id: started.id, workspaceId }),
        ),
      { timeout: 15000 },
    )
    .toMatchObject({
      workspaceId,
      status: "completed",
      steps: {
        role__role: {
          status: "complete",
          output: expect.stringContaining("Imported subgraph ran"),
        },
      },
    });
}, 60_000);
