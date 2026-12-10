import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, onTestFinished, test } from "vitest";
import {
  compile,
  defaultCdvVcsWorkflowTemplate,
  defaultUvmWaveformWorkflowTemplate,
  normalize,
} from "./graphs.js";
import { condition } from "./graphs.js";
import { agentPortOutputs } from "./typed-ports.js";
import { verifyUvmWorkflowResult } from "./uvm-workflow-results.js";

test.each([defaultUvmWaveformWorkflowTemplate, defaultCdvVcsWorkflowTemplate])(
  "UVM template transfers typed results and routes a failed stage only to diagnosis",
  (create) => {
    const plan = compile(normalize(create()));
    for (const node of plan.steps.values()) {
      if (node.kind !== "agent") continue;
      expect(node.data.requireExplicitPass).toBe(true);
      expect(node.data.uvmCheck).toEqual(expect.any(String));
      for (const edge of plan.flow.filter((line) => line.source === node.id)) {
        if (edge.target === "uvm_failure_diagnosis") {
          expect(condition(edge, false, "FAIL")).toBe(true);
          expect(condition(edge, true, "PASS")).toBe(false);
        } else {
          expect(condition(edge, true, "PASS")).toBe(true);
          expect(condition(edge, false, "FAIL")).toBe(false);
          if (edge.target !== "end") {
            const content = { [edge.sourcePort!]: { runId: "sample" } };
            expect(edge.targetPort).toBe(edge.sourcePort);
            expect(agentPortOutputs(node, `PASS\n${JSON.stringify(content)}`)).toEqual(content);
          }
        }
      }
    }
    expect(plan.forward.filter(({ source }) => source === "uvm_failure_diagnosis")).toEqual([]);
  },
);

test("UVM stages require the active workflow's compile, checker, coverage and waveform files", async () => {
  const cwd = await mkdtemp(join(tmpdir(), "uvm-workflow-results-"));
  onTestFinished(() => rm(cwd, { recursive: true, force: true }));
  const context = { id: "workflow-1", cwd };
  const setup = {
    projectDirectory: "project",
    tbTop: "tb",
    uvmTestname: "case_test",
    sequence: "case_seq",
    checkerPattern: "\\[CHECK\\]",
    secondaryWitnessPattern: "\\[MON\\]",
    minObservations: 2,
    coverageTargets: { functional: 90 },
  };
  await mkdir(join(cwd, "project", "vcs_com"), { recursive: true });
  await writeFile(
    join(cwd, "project", ".uvm_template.json"),
    JSON.stringify({ tb_top: "tb", template: "generic-uvm-environment" }),
  );
  for (const file of ["rtl.f", "verif.f"])
    await writeFile(join(cwd, "project/vcs_com", file), "dut.sv\n");
  await expect(verifyUvmWorkflowResult("setup", context, {}, { setup })).resolves.toBeUndefined();
  await expect(
    verifyUvmWorkflowResult("setup", context, {}, { setup: { ...setup, tbTop: "other" } }),
  ).rejects.toThrow(/top/);

  const runId = "case_s1_100";
  const directory = `eda-vcs-runs/${runId}`;
  const result = {
    setup,
    runId,
    compileLog: join(directory, "compile.log"),
    simLog: join(directory, "sim.log"),
    vcdPath: join(directory, "wave.vcd"),
    fsdbPath: join(directory, "wave.fsdb"),
    urgReport: join(directory, "dashboard.txt"),
  };
  const check = (stage: string) =>
    verifyUvmWorkflowResult(stage, context, { setup, result }, { result });
  const report = {
    ...result,
    ...setup,
    workflowRunId: context.id,
    verificationMode: "cdv",
    compileExit: 0,
    urgExit: 0,
    simExit: 0,
    status: "PASS",
    preRunSourceSha256: "a".repeat(64),
    postRunSourceSha256: "a".repeat(64),
    witness: {
      verdict: "PASS",
      simulationCompleted: true,
      primaryWitness: { pattern: setup.checkerPattern, observations: 2 },
      secondaryWitness: { pattern: setup.secondaryWitnessPattern, observations: 1 },
    },
    coverage: {
      status: "PASS",
      g4PrerequisitePassed: true,
      metricEvaluations: [{ metric: "functional", status: "PASS", target: 90, measured: 95 }],
    },
  };
  const save = (changes: Record<string, unknown> = {}) =>
    writeFile(join(cwd, directory, "report.json"), JSON.stringify({ ...report, ...changes }));
  await expect(check("simulation")).rejects.toThrow();
  await mkdir(join(cwd, directory), { recursive: true });
  await Promise.all(
    [result.compileLog, result.simLog, result.fsdbPath, result.urgReport].map((file) =>
      writeFile(join(cwd, file), "report"),
    ),
  );
  await writeFile(join(cwd, result.vcdPath), "$var wire 1 ! clk $end\n#0\n0!\n#5\n1!\n");
  await save({ workflowRunId: "other" });
  await expect(check("simulation")).rejects.toThrow(/does not belong/);
  await save({ compileExit: 1, simExit: null });
  await expect(check("simulation")).rejects.toThrow(/compile exit 1/);
  await save({ status: "FAIL" });
  await expect(check("checker")).rejects.toThrow(/checker/);
  await save({ coverage: { ...report.coverage, status: "BLOCKED" } });
  await expect(check("coverage")).rejects.toThrow(/measured coverage/);
  await save();
  for (const stage of ["simulation", "checker", "coverage", "waveform", "cdv-waveform"]) {
    await expect(check(stage)).resolves.toBeUndefined();
  }
  await writeFile(join(cwd, result.vcdPath), "$var wire 1 ! clk $end\n#0\n");
  await expect(check("waveform")).rejects.toThrow(/time progression/);
  await expect(check("diagnosis")).rejects.toThrow(/failed/);
});
