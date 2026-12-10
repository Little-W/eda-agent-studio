import { open, readFile, realpath, stat } from "node:fs/promises";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { z } from "zod";

const setupSchema = z.object({
  projectDirectory: z.string().min(1),
  tbTop: z.string().min(1),
  uvmTestname: z.string().min(1),
  sequence: z.string().min(1),
  checkerPattern: z.string().min(1),
  secondaryWitnessPattern: z.string().min(1),
  setupScript: z.string().min(1).optional(),
  minObservations: z.number().int().positive(),
  coverageTargets: z.record(z.string(), z.number().min(0).max(100)),
});

const resultSchema = z.object({
  setup: setupSchema,
  runId: z.string().regex(/^[A-Za-z0-9_-][A-Za-z0-9_.-]*$/),
  compileLog: z.string(),
  simLog: z.string(),
  vcdPath: z.string().nullable(),
  fsdbPath: z.string().nullable(),
  urgReport: z.string().nullable(),
});

const reportSchema = z.object({
  runId: z.string(),
  workflowRunId: z.string(),
  projectDirectory: z.string(),
  verificationMode: z.string(),
  uvmTestname: z.string(),
  tbTop: z.string(),
  sequence: z.string(),
  compileExit: z.number(),
  simExit: z.number().nullable(),
  compileTimedOut: z.boolean().optional(),
  simTimedOut: z.boolean().optional(),
  urgExit: z.number().nullable().optional(),
  urgIssue: z.string().nullable().optional(),
  status: z.string(),
  preRunSourceSha256: z.string().regex(/^[a-f0-9]{64}$/),
  postRunSourceSha256: z.string().regex(/^[a-f0-9]{64}$/),
  compileLog: z.string(),
  simLog: z.string(),
  vcdPath: z.string().nullable(),
  fsdbPath: z.string().nullable(),
  urgReport: z.string().nullable(),
  witness: z.object({
    verdict: z.string(),
    simulationCompleted: z.boolean(),
    primaryWitness: z.object({ pattern: z.string(), observations: z.number() }),
    secondaryWitness: z.object({ pattern: z.string(), observations: z.number() }),
  }),
  coverage: z.object({
    status: z.string(),
    g4PrerequisitePassed: z.boolean(),
    metricEvaluations: z.array(
      z.object({
        metric: z.string(),
        status: z.string(),
        target: z.number(),
        measured: z.number().nullable(),
      }),
    ),
  }),
});

function inside(root: string, file: string) {
  const path = relative(root, file);
  return path && path !== ".." && !path.startsWith(`..${sep}`) && !isAbsolute(path);
}

async function fileIn(root: string, path: string, directory = root) {
  if (isAbsolute(path) || !inside(directory, resolve(root, path))) {
    throw new Error(`Expected an artifact within ${directory}`);
  }
  const file = await realpath(resolve(root, path));
  if (!inside(directory, file)) throw new Error(`Artifact resolves outside ${directory}`);
  const entry = await stat(file);
  if (!entry.isFile() || !entry.size) throw new Error(`Artifact is missing or empty: ${path}`);
  return { file, size: entry.size };
}

interface Context {
  cwd: string;
  id: string;
}

type Setup = z.infer<typeof setupSchema>;
type Result = z.infer<typeof resultSchema>;
type Report = z.infer<typeof reportSchema>;

async function verifySetup(root: string, setup: Setup) {
  const project = resolve(root, setup.projectDirectory);
  if (!inside(root, project)) throw new Error("Choose a generated directory in the workspace");
  const manifest = await fileIn(root, join(setup.projectDirectory, ".uvm_template.json"));
  const generation = JSON.parse(await readFile(manifest.file, "utf8"));
  if (generation.template !== "generic-uvm-environment" || generation.tb_top !== setup.tbTop) {
    throw new Error("The testbench top does not match the generated UVM project");
  }
  await Promise.all(
    ["rtl.f", "verif.f"].map((name) => fileIn(root, join(setup.projectDirectory, "vcs_com", name))),
  );
}

async function readVcsResult(root: string, workflowId: string, result: Result) {
  const { setup } = result;
  const directory = join(root, "eda-vcs-runs", result.runId);
  const reportFile = await fileIn(root, relative(root, join(directory, "report.json")), directory);
  const report = reportSchema.parse(JSON.parse(await readFile(reportFile.file, "utf8")));
  if (
    report.runId !== result.runId ||
    report.workflowRunId !== workflowId ||
    report.projectDirectory !== setup.projectDirectory ||
    report.uvmTestname !== setup.uvmTestname ||
    report.tbTop !== setup.tbTop ||
    report.sequence !== setup.sequence
  ) {
    throw new Error("The VCS report does not belong to this workflow run and UVM project");
  }
  for (const key of ["compileLog", "simLog", "vcdPath", "fsdbPath", "urgReport"] as const) {
    if (report[key] !== result[key])
      throw new Error(`The result path for ${key} differs from the VCS report`);
  }
  await fileIn(root, report.compileLog, directory);
  if (report.compileTimedOut) throw new Error("The VCS compile command timed out");
  if (report.simTimedOut) throw new Error("The VCS simulation command timed out");
  if (report.compileExit !== 0 || report.simExit !== 0)
    throw new Error(`VCS compile exit ${report.compileExit}, simulation exit ${report.simExit}`);
  await fileIn(root, report.simLog, directory);
  return { report, directory };
}

function verifyChecker(report: Report, setup: Setup) {
  if (
    report.status !== "PASS" ||
    report.witness.verdict !== "PASS" ||
    !report.witness.simulationCompleted ||
    report.preRunSourceSha256 !== report.postRunSourceSha256 ||
    report.witness.primaryWitness.pattern !== setup.checkerPattern ||
    report.witness.secondaryWitness.pattern !== setup.secondaryWitnessPattern ||
    report.witness.primaryWitness.observations < setup.minObservations ||
    report.witness.secondaryWitness.observations < 1
  ) {
    throw new Error("The VCS report does not confirm completed checker and monitor observations");
  }
}

function requireCoverage(report: Report, setup: Setup) {
  if (report.urgIssue)
    throw new Error(`URG could not produce a coverage report (${report.urgIssue})`);
  if (
    report.verificationMode !== "cdv" ||
    !report.urgReport ||
    report.urgExit !== 0 ||
    !report.coverage.g4PrerequisitePassed ||
    report.coverage.status !== "PASS" ||
    report.coverage.metricEvaluations.length === 0 ||
    report.coverage.metricEvaluations.some(
      ({ status, measured }) => status !== "PASS" || measured === null,
    ) ||
    Object.entries(setup.coverageTargets).some(
      ([name, target]) =>
        !report.coverage.metricEvaluations.some(
          (metric) => metric.metric === name && metric.target === target,
        ),
    )
  ) {
    throw new Error("The run did not produce measured coverage that meets the requested targets");
  }
  return report.urgReport;
}

async function verifyVcd(root: string, directory: string, path: string) {
  const vcd = await fileIn(root, path, directory);
  const handle = await open(vcd.file, "r");
  try {
    const header = Buffer.alloc(Math.min(65536, vcd.size));
    const tail = Buffer.alloc(Math.min(65536, vcd.size));
    const [initial, final] = await Promise.all([
      handle.read(header, 0, header.length, 0),
      handle.read(tail, 0, tail.length, vcd.size - tail.length),
    ]);
    if (
      !/\$var\s/.test(initial.buffer.toString()) ||
      !/^#[1-9]\d*\s*$/m.test(final.buffer.toString())
    ) {
      throw new Error("The VCD has no declared signals or time progression");
    }
  } finally {
    await handle.close();
  }
}

const checks = z.enum([
  "setup",
  "simulation",
  "checker",
  "coverage",
  "waveform",
  "cdv-waveform",
  "diagnosis",
]);

export async function verifyUvmWorkflowResult(
  check: unknown,
  context: Context,
  inputs: Record<string, unknown>,
  outputs: Record<string, unknown>,
) {
  const stage = checks.safeParse(check);
  if (!stage.success) return;
  if (stage.data === "diagnosis") throw new Error("A required UVM verification stage failed");
  const root = await realpath(context.cwd);
  if (stage.data === "setup") return verifySetup(root, setupSchema.parse(outputs.setup));

  const result = resultSchema.parse(outputs.result);
  if (stage.data === "simulation") {
    if (!isDeepStrictEqual(result.setup, setupSchema.parse(inputs.setup)))
      throw new Error("The UVM stage changed the input project");
  } else if (!isDeepStrictEqual(result, resultSchema.parse(inputs.result))) {
    throw new Error("The UVM stage changed the input run or project");
  }
  const { report, directory } = await readVcsResult(root, context.id, result);
  if (stage.data === "simulation") return;
  verifyChecker(report, result.setup);
  if (stage.data === "checker") return;
  if (stage.data === "coverage" || stage.data === "cdv-waveform") {
    await fileIn(root, requireCoverage(report, result.setup), directory);
    if (stage.data === "coverage") return;
    if (!report.fsdbPath) throw new Error("The run did not produce an FSDB");
    await fileIn(root, report.fsdbPath, directory);
  }
  if (!report.vcdPath) throw new Error("The run did not produce a VCD");
  await verifyVcd(root, directory, report.vcdPath);
}
