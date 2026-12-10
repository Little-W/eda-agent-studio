import { randomUUID } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, onTestFinished, test } from "vitest";
import { EdaJobs } from "../../eda-toolbox/server/jobs.js";
import type { Run } from "../shared/workflows.js";
import { validateDftJobResult } from "./dft-job-result.js";
import { defaultDftWorkflowTemplate } from "./graphs.js";
import type { PaseoApi } from "./paseo-types.js";
import { Runner } from "./runner.js";
import { WorkflowStore } from "./workflow-store.js";

test.each([
  ["completed", ""],
  ["tool_error", "status failed"],
  ["other_run", "does not belong"],
  ["other_workspace", "does not belong"],
  ["unknown_job", "was not found"],
  ["no_checks", "lacks successful output checks"],
  ["modified_artifact", "SHA-256 changed"],
  ["missing_artifact", "netlist.v"],
  ["running", "is still running"],
])("DFT dispatch validates the DC job before synthesis review (%s)", async (scenario, error) => {
  const cwd = await mkdtemp(join(tmpdir(), "workflow-dft-job-"));
  const template = defaultDftWorkflowTemplate();
  const run: Run = {
    id: randomUUID(),
    workspaceId: randomUUID(),
    cwd,
    title: template.name,
    template,
    provider: "test/model",
    prompt: "Verify this design.",
    status: "running",
    createdAt: "",
    updatedAt: "",
    steps: {},
    groupAgents: {},
    links: {},
    feedbackNotes: {},
    forced: [],
    retried: {},
  };
  const finished = Promise.withResolvers<void>();
  const jobs = new EdaJobs(
    { jobsDir: join(cwd, "index"), maxConcurrent: 1, commands: { dc: process.execPath } },
    () => finished.resolve(),
  );
  onTestFinished(async () => {
    await jobs.close();
    await rm(cwd, { recursive: true, force: true });
  });
  let script = 'require("fs").writeFileSync("netlist.v", "module top; endmodule")';
  if (scenario === "tool_error") script = "process.exit(2)";
  if (scenario === "running") script = "setInterval(() => {}, 1000)";
  const started = await jobs.run(
    {
      tool: "dc",
      args: ["-e", script],
      workingDirectory: cwd,
      expectedArtifacts: scenario === "no_checks" ? [] : ["netlist.v"],
    },
    undefined,
    {
      workspaceId: scenario === "other_workspace" ? randomUUID() : run.workspaceId,
      workflowRunId: scenario === "other_run" ? randomUUID() : run.id,
    },
  );
  if (scenario !== "running") await finished.promise;
  const netlist = join(started.directory, "netlist.v");
  if (scenario === "modified_artifact") await writeFile(netlist, "module bad; endmodule");
  if (scenario === "missing_artifact") await rm(netlist);
  const jobId = scenario === "unknown_job" ? randomUUID() : started.id;
  const response = "PASS\n" + JSON.stringify({ jobId });
  const store = new WorkflowStore(join(cwd, "workflows.json"));
  await store.change((db) => db.runs.push(run));
  let submissions = 0;
  const handle = {
    refresh: async () => null,
    waitForFinish: async () => ({
      status: "idle",
      lastMessage: submissions === 1 ? response : "PASS",
    }),
  };
  const paseo = {
    agents: { ref: () => handle },
    workspaces: {
      ref: () => ({
        refresh: async () => ({ workspaceDirectory: cwd }),
        agents: {
          create: async () => {
            submissions++;
            return handle;
          },
        },
      }),
    },
  } as unknown as PaseoApi;
  const runner = new Runner(
    store,
    {} as ConstructorParameters<typeof Runner>[1],
    validateDftJobResult,
  );
  runner.launch(run.id, paseo);
  await runner.idle(run.id);
  const result = await runner.get(run.id);
  if (error) {
    expect(result.status).toBe("failed");
    expect(result.steps.dft_read_link?.error).toContain(error);
    expect(result.steps.dft_read_link?.output).toBe(response);
    expect(result.steps.dft_rtl_synth).toBeUndefined();
    expect(submissions).toBe(1);
  } else {
    expect(result.status).toBe("completed");
    expect(result.steps.dft_rtl_synth?.inputs).toEqual({ jobId });
    expect(result.steps.end?.status).toBe("complete");
  }
});
