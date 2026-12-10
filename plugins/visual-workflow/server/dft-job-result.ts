import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { open, realpath } from "node:fs/promises";
import { join, sep } from "node:path";
import { z } from "zod";
import type { ValidateAgentOutput } from "./runner.js";

const artifact = z.object({
  path: z.string(),
  size: z.number().int().positive(),
  sha256: z.string().regex(/^[a-f0-9]{64}$/),
});
const completedResult = z.object({
  exitCode: z.literal(0),
  acceptance: z.object({ checked: z.literal(true), passed: z.literal(true), issues: z.tuple([]) }),
  expectedArtifacts: z.array(z.string()).min(1).max(64),
  artifacts: z.array(artifact),
});
const identity = z.object({
  id: z.uuid(),
  tool: z.string(),
  workspaceId: z.string(),
  workflowRunId: z.string(),
  status: z.string(),
});

async function verifyArtifact(directory: string, output: z.infer<typeof artifact>) {
  if (
    output.path.includes("\\") ||
    output.path.split("/").some((part) => !part || part === "." || part === "..")
  ) {
    throw new Error(`Invalid DC artifact path: ${output.path}`);
  }
  const filename = join(directory, output.path);
  const resolved = await realpath(filename);
  if (!resolved.startsWith(directory + sep))
    throw new Error(`DC artifact is outside its job: ${output.path}`);
  const file = await open(
    resolved,
    constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
  );
  try {
    const info = await file.stat();
    if (!info.isFile() || info.size !== output.size)
      throw new Error(`DC artifact size changed: ${output.path}`);
    const hash = createHash("sha256");
    for await (const chunk of file.createReadStream({ autoClose: false })) hash.update(chunk);
    if (hash.digest("hex") !== output.sha256)
      throw new Error(`DC artifact SHA-256 changed: ${output.path}`);
  } finally {
    await file.close();
  }
}

export const validateDftJobResult: ValidateAgentOutput = async (run, node, outputs) => {
  if (node.data.verifyDftJob !== true) return;
  const id = z.uuid().safeParse(outputs?.jobId);
  if (!id.success)
    throw new Error(
      "Run the DC job with eda-toolbox enabled and return its UUID in the jobId output.",
    );
  const workspace = await realpath(run.cwd);
  const directory = join(workspace, "eda-jobs", id.data);
  const filename = join(directory, "job.json");
  const location = await realpath(filename).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT")
      throw new Error(
        `DC job ${id.data} was not found in this workspace. Enable eda-toolbox and run the DC job here.`,
      );
    throw error;
  });
  if (location !== filename)
    throw new Error("The DC job record is outside its expected directory.");
  const file = await open(
    location,
    constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
  );
  let record: unknown;
  try {
    if (!(await file.stat()).isFile()) throw new Error("The DC job record must be a regular file.");
    record = JSON.parse(await file.readFile("utf8"));
  } finally {
    await file.close();
  }
  const job = identity.safeParse(record);
  if (
    !job.success ||
    job.data.id !== id.data ||
    job.data.tool !== "dc" ||
    job.data.workspaceId !== run.workspaceId ||
    job.data.workflowRunId !== run.id
  ) {
    throw new Error(`DC job ${id.data} does not belong to this workflow run and workspace.`);
  }
  if (job.data.status === "running") {
    throw new Error(
      `DC job ${id.data} is still running. Wait for eda_job to report completion in this workflow run.`,
    );
  }
  if (job.data.status !== "completed")
    throw new Error(`DC job ${id.data} ended with status ${job.data.status}.`);
  const result = completedResult.safeParse(record);
  if (!result.success)
    throw new Error(`DC job ${id.data} lacks successful output checks and declared artifacts.`);
  const artifacts = new Map(result.data.artifacts.map((item) => [item.path, item]));
  for (const path of result.data.expectedArtifacts) {
    const item = artifacts.get(path);
    if (!item) throw new Error(`DC job ${id.data} has no checked artifact for ${path}.`);
    await verifyArtifact(directory, item);
  }
};
