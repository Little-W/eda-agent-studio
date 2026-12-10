import { mkdir, readFile, readdir, realpath, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, extname, isAbsolute, join, relative, resolve, sep } from "node:path";
import {
  defineAgentTool,
  type AgentToolContext,
  type PluginServerContext,
} from "@getpaseo/plugin/server";
import { z } from "zod";
import {
  config,
  edaAnalyzeReport,
  edaCancel,
  edaEnvironment,
  edaGenerate,
  edaIdeListFiles,
  edaIdeReadFile,
  edaIdeWriteFile,
  edaJob,
  edaJobs,
  edaOpenAiConfigDelete,
  edaOpenAiConfigGet,
  edaOpenAiConfigSave,
  edaProjects,
  edaRead,
  edaRun,
  edaScripts,
  coverageEvaluateInput,
  edaCoverageEvaluate,
  edaUvmAnalyzeLog,
  edaUvmGenerate,
  edaVcsRun,
  edaVcsRuns,
  edaVerdiLaunch,
  edaWaveformInspect,
  edaWaveformTrace,
  edaWitnessVerify,
  generateInput,
  jobId as jobIdSchema,
  jobRun,
  logInput,
  object,
  projectId as projectIdSchema,
  projectInput,
  scriptInput,
  tools,
  uvmAnalyzeLogInput,
  uvmGenerateInput,
  waveformClassifyInput,
  vcsRunInput,
  verdiLaunchInput,
  waveformInspectInput,
  waveformTraceInput,
  witnessVerifyInput,
} from "./shared/eda.js";
import { writeFileAtomic } from "./server/atomic.js";
import { analyzeFloorplan, emitMacroTcl, optimizeFloorplan } from "./server/floorplan.js";
import { EdaJobs, synthesisSchema } from "./server/jobs.js";
import {
  deleteOpenAiProvider,
  readOpenAiConfig,
  saveOpenAiProvider,
} from "./server/openai-config.js";
import {
  EdaProjectStore,
  ProjectScripts,
  FLOW_STAGES,
  METRIC_CATALOG,
  generateBundle,
  importProjectDocument,
  workflowTaskBrief,
} from "./server/project.js";
import { analyzeJobReports } from "./server/report-analyzer.js";
import {
  canOverrideGeneratedFile,
  generatedFileDescriptor,
  readGeneratedFile,
} from "./server/generated-files.js";
import { createSkillReader, skillNames } from "./server/skills.js";
import { generateTessent } from "./server/tessent.js";
import { syncAllFrontendWorkspaces, syncWorkspaceProject } from "./server/workspace-sync.js";
import { evaluateCheckerWitness } from "./server/checker-witness.js";
import { evaluateCoverageDrivenGate } from "./server/coverage-driver.js";
import { analyzeUvmLogFile, generateUvmEnvironment } from "./server/uvm-verifier.js";
import { launchVerdi, listVcsRuns, runVcsCase } from "./server/vcs-verdi.js";
import {
  classifySequentialBehavior,
  inspectVcdFile,
  traceWaveformRootCause,
} from "./server/waveform-analyzer.js";

const json = (value: unknown) => z.json().parse(JSON.parse(JSON.stringify(value)));
const record = (value: unknown) => object.parse(json(value));

const IDE_IGNORED_DIRS = new Set([".git", "node_modules", "WORK", ".next", "dist", ".cache"]);
const IDE_MAX_FILE_BYTES = 4 * 1024 * 1024;

function inside(base: string, file: string) {
  const path = relative(base, file);
  return path !== "" && path !== ".." && !path.startsWith(`..${sep}`) && !isAbsolute(path);
}

async function workspacePath(paseo: NonNullable<PluginServerContext["paseo"]>, id: string) {
  const workspace = await paseo.workspaces.ref(id).refresh();
  if (!workspace?.workspaceDirectory || workspace.archivingAt)
    throw new Error("Choose an active workspace");
  return realpath(workspace.workspaceDirectory);
}

async function scopedPath(base: string, value: string, mayCreate: boolean) {
  const target = resolve(base, value);
  if (!inside(base, target)) throw new Error("Use a path inside the current workspace");
  let current = target;
  for (;;) {
    try {
      const canonical = await realpath(current);
      if (canonical !== base && !inside(base, canonical))
        throw new Error("The path resolves outside the workspace");
      return target;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT" || !mayCreate) throw error;
      current = dirname(current);
    }
  }
}

function classifyIdeFile(filePath: string): "rtl" | "script" | "constraint" | "report" | "other" {
  const ext = extname(filePath).toLowerCase();
  if ([".sv", ".svh", ".v", ".vh", ".vhd", ".vhdl"].includes(ext)) return "rtl";
  if ([".tcl", ".do", ".sh", ".py", ".csh"].includes(ext)) return "script";
  if ([".sdc", ".xdc", ".upf", ".cpf", ".spf", ".stil"].includes(ext)) return "constraint";
  if ([".rpt", ".log", ".summary"].includes(ext)) return "report";
  return "other";
}

function detectIdeLanguage(filePath: string): string {
  const ext = extname(filePath).toLowerCase();
  switch (ext) {
    case ".sv":
    case ".svh":
    case ".v":
    case ".vh":
      return "systemverilog";
    case ".tcl":
    case ".do":
      return "tcl";
    case ".sdc":
    case ".xdc":
      return "sdc";
    case ".rpt":
    case ".log":
    case ".summary":
      return "eda-log";
    case ".json":
      return "json";
    case ".yaml":
    case ".yml":
      return "yaml";
    case ".toml":
      return "toml";
    case ".py":
      return "python";
    case ".sh":
      return "shell";
    case ".md":
      return "markdown";
    default:
      return "plaintext";
  }
}

async function walkWorkspaceFiles(
  workspaceRoot: string,
  currentDir: string,
  maxFiles: number,
  out: Array<{
    path: string;
    name: string;
    kind: "rtl" | "script" | "constraint" | "report" | "other";
    size: number;
    modifiedAt: string;
  }>,
) {
  if (out.length >= maxFiles) return;
  const entries = await readdir(currentDir, { withFileTypes: true }).catch(() => []);
  for (const entry of entries) {
    if (out.length >= maxFiles) return;
    if (entry.name.startsWith(".") && entry.name !== ".agents") continue;
    const full = join(currentDir, entry.name);
    if (entry.isDirectory()) {
      if (IDE_IGNORED_DIRS.has(entry.name)) continue;
      await walkWorkspaceFiles(workspaceRoot, full, maxFiles, out);
    } else if (entry.isFile()) {
      const info = await stat(full).catch(() => null);
      if (!info || info.size > IDE_MAX_FILE_BYTES) continue;
      const rel = relative(workspaceRoot, full).split(sep).join("/");
      out.push({
        path: rel,
        name: basename(full),
        kind: classifyIdeFile(rel),
        size: info.size,
        modifiedAt: info.mtime.toISOString(),
      });
    }
  }
}

export default function contribute(server: PluginServerContext) {
  const dataDirectory =
    server.dataDirectory ??
    join(
      resolve(process.env.EDA_STUDIO_HOME || join(homedir(), ".eda-agent-studio")),
      "plugin-data",
      "eda-toolbox",
    );
  const jobsDir = join(dataDirectory, "jobs");
  const store = new EdaProjectStore(dataDirectory);
  const readSkill = createSkillReader(dataDirectory);
  const options: { jobsDir: string; commands: Record<string, string>; maxConcurrent: number } = {
    jobsDir,
    commands: {},
    maxConcurrent: 2,
  };
  const jobs = new EdaJobs(
    options,
    (job: {
      id: string;
      tool: string;
      status: string;
      ownerSessionId?: string;
      analysis?: { verdict?: string; score?: number } | null;
    }) => {
      const analysisSuffix = job.analysis?.verdict
        ? ` · ${job.analysis.verdict} (${job.analysis.score ?? 0}/100)`
        : "";
      void server.notifications
        .send({
          key: `eda-job/${job.id}`,
          title: `EDA job ${job.status}`,
          body: `${job.tool} · ${job.id}${analysisSuffix}`,
          open: job.ownerSessionId ? { type: "agent", agentId: job.ownerSessionId } : undefined,
        })
        .catch((error) => {
          console.error("Could not publish the EDA job notification", error);
        });
    },
    (progressEvent: {
      jobId: string;
      tool: string;
      status: string;
      progress: { percent: number; currentStage: string | null };
    }) => {
      if (!progressEvent.progress.currentStage) return;
      void server.notifications
        .send({
          key: `eda-progress/${progressEvent.jobId}`,
          title: `EDA ${progressEvent.tool}: ${progressEvent.progress.currentStage} (${progressEvent.progress.percent}%)`,
          body: `Stage ${progressEvent.progress.currentStage} · ${progressEvent.progress.percent}%`,
        })
        .catch(() => {});
    },
  );
  const preferences = server.registerSettings(config);
  async function settings() {
    const state = await preferences.read();
    if (state.status !== "ready") throw new Error(state.error);
    const commands: Record<string, string> = {};
    for (const name of tools) {
      const executable = state.values.commands[name];
      if (executable) {
        if (!isAbsolute(executable))
          throw new Error(`Configure ${name} with an absolute executable path`);
        commands[name] = executable;
      }
    }
    options.commands = commands;
    options.maxConcurrent = state.values.maxConcurrent;
    return state.values;
  }

  async function projectOperation(
    command: z.output<typeof projectInput>,
    agent?: AgentToolContext["agent"],
    workspaceDirectory?: string,
  ) {
    if (command.action === "list")
      return (await store.list()).filter(
        (row: { workspace: string }) => !agent || row.workspace === agent.cwd,
      );
    if (command.action === "sync_workspace") {
      if (agent) {
        return syncWorkspaceProject(store, {
          workspaceId: command.workspaceId,
          workspaceDirectory: await realpath(agent.cwd),
          name: command.name || basename(agent.cwd),
        });
      }
      throw new Error("Use eda.projects sync_workspace via RPC");
    }
    if (command.action === "create") {
      if (agent) throw new Error("Create projects in the EDA Toolbox panel");
      return store.create(
        {
          name: command.name,
          root: command.root,
          rtlRoot: command.rtlRoot,
          workspace: workspaceDirectory,
        },
        undefined,
      );
    }
    if (command.action === "import") {
      if (agent || !isAbsolute(command.baseDirectory))
        throw new Error("Import projects in the panel with an absolute base directory");
      const rows = importProjectDocument(command.document, command.baseDirectory);
      return Promise.all(
        rows.map(
          async ({
            project,
            warnings,
          }: {
            project: { name: string; root: string; workspace: string; rtlRoot: string };
            warnings: string[];
          }) => {
            const { name, root, workspace, rtlRoot } = project;
            return {
              project: await store.create({ name, root, workspace, rtlRoot }, project),
              warnings,
            };
          },
        ),
      );
    }
    const project = await store.byId(command.projectId);
    if (agent && project.workspace !== (await realpath(agent.cwd)))
      throw new Error("The project is outside this agent's workspace");
    if (command.action === "read") return project;
    if (command.action === "clone") {
      if (agent) throw new Error("Clone projects in the EDA Toolbox panel");
      return store.create(
        { name: command.name, root: project.root, rtlRoot: project.rtlRoot },
        project,
      );
    }
    if (command.action === "delete") {
      if (agent) throw new Error("Delete projects in the EDA Toolbox panel");
      return store.transaction(
        (doc: {
          projects: { id: string; revision: number }[];
          bindings: Record<string, string>;
        }) => {
          const current = doc.projects.find((row: { id: string }) => row.id === command.projectId);
          if (!current || current.revision !== command.expectedRevision)
            throw new Error("Project changed. Open it again before deleting.");
          doc.projects = doc.projects.filter((row: { id: string }) => row.id !== command.projectId);
          for (const [id, binding] of Object.entries(doc.bindings))
            if (binding === project.id) delete doc.bindings[id];
          return { deleted: true };
        },
      );
    }
    if (command.action === "archive") return store.save({ ...project, archived: command.archived });
    if (project.revision !== command.expectedRevision)
      throw new Error("Project changed. Open it again before saving.");
    const { changes } = command;
    if (agent && ["root", "rtlRoot", "workspace"].some((key) => key in changes))
      throw new Error("Edit project directories in the EDA Toolbox panel");
    for (const key of ["root", "rtlRoot", "workspace"]) {
      const value = changes[key];
      if (
        value !== undefined &&
        (typeof value !== "string" || !isAbsolute(value) || !(await stat(value)).isDirectory())
      ) {
        throw new Error(`${key} must be an existing absolute directory`);
      }
    }
    return store.save({
      ...project,
      ...changes,
      id: project.id,
      revision: command.expectedRevision,
    });
  }

  async function projectFor(id: string, agent?: AgentToolContext["agent"]) {
    const project = await store.byId(id);
    if (project.archived)
      throw new Error("Restore this project before generating or editing scripts");
    if (agent && project.workspace !== (await realpath(agent.cwd)))
      throw new Error("The project is outside this agent's workspace");
    return project;
  }

  async function generate(
    input: z.output<typeof generateInput>,
    cwd: string,
    agent?: AgentToolContext["agent"],
    signal?: AbortSignal,
  ) {
    const project = await projectFor(input.projectId, agent);
    let flowFolder = "flow";
    if (input.backendOnly) flowFolder = "backend";
    if (input.tessent) flowFolder = "tessent";
    const directory = await scopedPath(
      cwd,
      input.directory || join("eda-scripts", project.id, flowFolder),
      true,
    );
    if (
      input.tessent &&
      (input.backendOnly ||
        input.backendMode ||
        input.backendPhase ||
        input.flowStage ||
        input.drcRepairMode)
    ) {
      throw new Error("Select either Tessent DFT or a DC or Innovus flow.");
    }
    const bundle = input.tessent
      ? await generateTessent(project, { directory, cwd, settings: input.tessent, signal })
      : await generateBundle(project, { ...input, directory, workingDirectory: cwd, signal });
    return {
      ...bundle,
      files: bundle.files.map(generatedFileDescriptor),
    };
  }

  async function scripts(
    input: z.output<typeof scriptInput>,
    cwd: string,
    agent?: AgentToolContext["agent"],
  ) {
    const project = await projectFor(input.projectId, agent);
    const args = { ...input.args };
    if (input.action === "export" && args.directory === undefined) {
      args.directory = join("eda-scripts", project.id, "extensions-export");
    }
    if (
      input.action === "export" ||
      input.action === "generated_edit" ||
      input.action === "generated_read"
    ) {
      if (typeof args.directory !== "string")
        throw new Error("Supply an output directory inside the workspace");
      args.directory = await scopedPath(cwd, args.directory, input.action === "export");
    }
    if (input.action === "generated_read" || input.action === "generated_edit") {
      const selected = z
        .object({ destination: z.string().min(1), generationId: z.string().min(1).optional() })
        .parse(args);
      if (input.action === "generated_read" && !selected.generationId)
        throw new Error("Select a generated bundle first.");
      if (selected.generationId) {
        const file = await readGeneratedFile(project.id, String(args.directory), {
          destination: selected.destination,
          generationId: selected.generationId,
        });
        if (input.action === "generated_read") return file;
        if (!canOverrideGeneratedFile(file.role) || args.expectedHash !== file.sha256)
          throw new Error("The generated file is not editable or has changed.");
      }
    }
    if (input.action === "file_read" || input.action === "file_save") {
      if (typeof args.path !== "string") throw new Error("Supply a registered project script path");
      args.path = await scopedPath(await realpath(project.root), args.path, false);
    }
    return new ProjectScripts(store, project, cwd).script(input.action, args);
  }

  async function jobFor(id: string, agent?: AgentToolContext["agent"]) {
    const job = await jobs.job(id);
    if (agent && job.ownerSessionId !== agent.id)
      throw new Error("This job belongs to another agent");
    return job;
  }
  async function agentJobOrigin({ agent, paseo }: AgentToolContext) {
    if (!agent.workspaceId) return {};
    const snapshot = (await paseo.agents.ref(agent.id).refresh())?.agent;
    const workflowRunId =
      snapshot?.workspaceId === agent.workspaceId
        ? snapshot.labels["visual-workflow/run"]
        : undefined;
    return { workspaceId: agent.workspaceId, workflowRunId };
  }
  async function start(
    input: z.output<typeof jobRun>,
    cwd: string,
    origin: { workspaceId?: string; workflowRunId?: string },
    ownerSessionId?: string,
    signal?: AbortSignal,
  ) {
    await settings();
    const bundleDirectory = input.bundleDirectory
      ? await scopedPath(cwd, input.bundleDirectory, false)
      : undefined;
    return jobs.run(
      { ...input, bundleDirectory, workingDirectory: cwd, ownerSessionId },
      signal,
      origin,
    );
  }

  server.handle(edaProjects, async ({ command, workspaceId }, { paseo }) => {
    if (command.action === "sync_workspace") {
      const ws = await paseo.workspaces.ref(command.workspaceId).refresh();
      if (!ws?.workspaceDirectory || ws.archivingAt) {
        throw new Error("Choose an active workspace");
      }
      const displayName =
        command.name ||
        ws.projectDisplayName ||
        ws.title ||
        ws.name ||
        basename(ws.workspaceDirectory);
      return json(
        await syncWorkspaceProject(store, {
          workspaceId: ws.id,
          workspaceDirectory: ws.workspaceDirectory,
          name: displayName,
        }),
      );
    }
    if (command.action === "list") {
      try {
        const listed = await paseo.workspaces.list({ page: { limit: 200 } });
        await syncAllFrontendWorkspaces(store, listed.entries ?? []);
      } catch {
        // Fallback to existing store projects if workspace listing is unavailable.
      }
      if (workspaceId) {
        try {
          const ws = await paseo.workspaces.ref(workspaceId).refresh();
          if (ws?.workspaceDirectory && !ws.archivingAt) {
            await syncWorkspaceProject(store, {
              workspaceId: ws.id,
              workspaceDirectory: ws.workspaceDirectory,
              name: ws.projectDisplayName || ws.title || ws.name || basename(ws.workspaceDirectory),
            });
          }
        } catch {
          // Non-fatal fallback.
        }
      }
    }
    return json(
      await projectOperation(
        command,
        undefined,
        workspaceId && command.action === "create"
          ? await workspacePath(paseo, workspaceId)
          : undefined,
      ),
    );
  });
  server.handle(edaGenerate, async ({ workspaceId, ...input }, { paseo }) =>
    record(await generate(input, await workspacePath(paseo, workspaceId))),
  );
  server.handle(edaScripts, async ({ workspaceId, ...input }, { paseo }) =>
    json(await scripts(input, await workspacePath(paseo, workspaceId))),
  );
  server.handle(edaEnvironment, async () => {
    await settings();
    return record(await jobs.environment());
  });
  server.handle(edaRun, async ({ workspaceId, workflowRunId, ...input }, { paseo }) =>
    record(
      await start(input, await workspacePath(paseo, workspaceId), { workspaceId, workflowRunId }),
    ),
  );
  server.handle(edaJob, async ({ jobId }) => record(await jobs.job(jobId)));
  server.handle(edaRead, ({ jobId, file, offset, limit }) => jobs.read(jobId, file, offset, limit));
  server.handle(edaCancel, async ({ jobId }) => record(await jobs.cancel(jobId)));
  server.handle(edaAnalyzeReport, async ({ jobId }) => {
    const job = await jobs.job(jobId);
    const analysis = await analyzeJobReports(job.directory);
    return record(analysis);
  });
  server.handle(edaJobs, async ({ workspaceId, workflowRunId }, { paseo }) => {
    const cwd = await workspacePath(paseo, workspaceId);
    const locations = await readdir(join(cwd, "eda-jobs")).catch((error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") return [];
      throw error;
    });
    const jobIds = locations.filter((entry) => jobIdSchema.safeParse(entry).success);
    const batchSize = 32;
    const results = [];
    for (let offset = 0; offset < jobIds.length; offset += batchSize) {
      const batch = jobIds.slice(offset, offset + batchSize);
      results.push(...(await Promise.allSettled(batch.map((id) => jobs.job(id)))));
    }
    return results
      .flatMap((entry) =>
        entry.status === "fulfilled" &&
        (!entry.value.workspaceId || entry.value.workspaceId === workspaceId) &&
        (!workflowRunId || entry.value.workflowRunId === workflowRunId) &&
        inside(join(cwd, "eda-jobs"), entry.value.directory)
          ? [record(entry.value)]
          : [],
      )
      .sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)))
      .slice(0, 256);
  });

  // Scoped IDE File RPCs
  server.handle(edaIdeListFiles, async ({ workspaceId, subdir, maxFiles }, { paseo }) => {
    const cwd = await workspacePath(paseo, workspaceId);
    const startDir = subdir ? await scopedPath(cwd, subdir, false) : cwd;
    const files: Array<{
      path: string;
      name: string;
      kind: "rtl" | "script" | "constraint" | "report" | "other";
      size: number;
      modifiedAt: string;
    }> = [];
    await walkWorkspaceFiles(cwd, startDir, maxFiles, files);
    files.sort((a, b) => a.path.localeCompare(b.path));
    return { workspaceRoot: cwd, files };
  });

  server.handle(edaIdeReadFile, async ({ workspaceId, path: requestedPath }, { paseo }) => {
    const cwd = await workspacePath(paseo, workspaceId);
    const target = await scopedPath(cwd, requestedPath, false);
    const info = await stat(target);
    if (!info.isFile()) throw new Error("Target path is not a file");
    if (info.size > IDE_MAX_FILE_BYTES) throw new Error("File exceeds 4 MB IDE read limit");
    const content = await readFile(target, "utf8");
    const rel = relative(cwd, target).split(sep).join("/");
    return {
      path: rel,
      content,
      size: info.size,
      language: detectIdeLanguage(rel),
      lineCount: content ? content.split(/\r?\n/).length : 0,
    };
  });

  server.handle(
    edaIdeWriteFile,
    async ({ workspaceId, path: requestedPath, content }, { paseo }) => {
      const cwd = await workspacePath(paseo, workspaceId);
      const target = await scopedPath(cwd, requestedPath, true);
      await mkdir(dirname(target), { recursive: true });
      await writeFileAtomic(target, content, { mode: 0o644 });
      const rel = relative(cwd, target).split(sep).join("/");
      return {
        path: rel,
        size: Buffer.byteLength(content, "utf8"),
        savedAt: new Date().toISOString(),
      };
    },
  );

  // OpenAI-compatible Custom API Source RPCs (~/.eda-agent-studio/agent_core/config.toml)
  server.handle(edaOpenAiConfigGet, async () => record(await readOpenAiConfig()));
  server.handle(edaOpenAiConfigSave, async (input) => record(await saveOpenAiProvider(input)));
  server.handle(edaOpenAiConfigDelete, async ({ id }) => record(await deleteOpenAiProvider(id)));

  // Waveform Analysis (VerilogCoder-style) & UVM Verification RPCs
  async function generateUvm(cwd: string, input: z.output<typeof uvmGenerateInput>) {
    const destDir = await scopedPath(cwd, input.dest, true);
    const { directory } = await readSkill("uvm-environment-template");
    const rtlFiles = await Promise.all(
      input.rtlFiles.map(async (file) => relative(destDir, await scopedPath(cwd, file, false))),
    );
    return generateUvmEnvironment({
      ...input,
      templateRoot: join(directory, "framework", "uvm_template"),
      destDir,
      rtlFiles,
    });
  }

  server.handle(edaWaveformInspect, async ({ workspaceId, ...input }, { paseo }) => {
    const cwd = await workspacePath(paseo, workspaceId);
    const vcdTarget = await scopedPath(cwd, input.vcdPath, false);
    return record(
      await inspectVcdFile(vcdTarget, {
        signals: input.signals,
        centerTime: input.centerTime ?? null,
        startTime: input.startTime ?? null,
        endTime: input.endTime ?? null,
        windowSize: input.windowSize,
        clockSignal: input.clockSignal ?? null,
        format: input.format,
      }),
    );
  });

  server.handle(edaWaveformTrace, async ({ workspaceId, ...input }, { paseo }) => {
    const cwd = await workspacePath(paseo, workspaceId);
    const vcdTarget = await scopedPath(cwd, input.vcdPath, false);
    const resolvedRtl = await Promise.all(
      (input.rtlPaths ?? []).map(async (relPath) => ({
        relativePath: relPath,
        absolutePath: await scopedPath(cwd, relPath, false),
      })),
    );
    return record(
      await traceWaveformRootCause({
        vcdPath: vcdTarget,
        rtlPaths: resolvedRtl,
        targetSignals: input.targetSignals,
        mismatchTime: input.mismatchTime ?? null,
        logText: input.logText ?? "",
        traceLevel: input.traceLevel,
        windowSize: input.windowSize,
        clockSignal: input.clockSignal ?? null,
      }),
    );
  });

  server.handle(edaUvmGenerate, async ({ workspaceId, ...input }, { paseo }) => {
    const cwd = await workspacePath(paseo, workspaceId);
    return record(await generateUvm(cwd, input));
  });

  server.handle(edaUvmAnalyzeLog, async ({ workspaceId, logPath, vcdPath }, { paseo }) => {
    const cwd = await workspacePath(paseo, workspaceId);
    const resolvedLog = await scopedPath(cwd, logPath, false);
    return record(
      await analyzeUvmLogFile(resolvedLog, {
        file: logPath,
        vcdPath: vcdPath || null,
      }),
    );
  });

  // Linux VCS + FSDB + Verdi, Cross-Verified Checker Witness, and Coverage-Driven Verification RPCs
  server.handle(edaVcsRun, async ({ workspaceId, ...input }, { paseo }) => {
    const cwd = await workspacePath(paseo, workspaceId);
    return record(
      await runVcsCase({
        workspaceDir: cwd,
        workspaceId,
        workflowRunId: input.workflowRunId,
        projectDirectory: input.projectDirectory
          ? await scopedPath(cwd, input.projectDirectory, false)
          : undefined,
        tbTop: input.tbTop,
        sequence: input.sequence,
        enableVcd: input.enableVcd,
        coverageTargets: input.coverageTargets,
        caseName: input.caseName,
        verificationMode: input.verificationMode,
        seed: input.seed,
        rtlFilelist: input.rtlFilelist,
        verifFilelist: input.verifFilelist,
        uvmTestname: input.uvmTestname ?? null,
        enableFsdb: input.enableFsdb,
        enableCoverage: input.enableCoverage,
        setupScript: input.setupScript ?? null,
        checkerPattern: input.checkerPattern ?? null,
        secondaryWitnessPattern: input.secondaryWitnessPattern ?? null,
        minObservations: input.minObservations,
        timeoutSeconds: input.timeoutSeconds,
      }),
    );
  });

  server.handle(edaVcsRuns, async ({ workspaceId, workflowRunId }, { paseo }) => {
    const cwd = await workspacePath(paseo, workspaceId);
    const runs = await listVcsRuns(cwd, 30, workspaceId, workflowRunId);
    return runs.map((entry) => record(entry));
  });

  server.handle(
    edaVerdiLaunch,
    async ({ workspaceId, fsdbPath, dbDir, setupScript, dryRun }, { paseo }) => {
      const cwd = await workspacePath(paseo, workspaceId);
      const fsdbAbs = await scopedPath(cwd, fsdbPath, false);
      const dbDirAbs = dbDir ? await scopedPath(cwd, dbDir, false) : null;
      return record(
        await launchVerdi({
          fsdbAbsolutePath: fsdbAbs,
          dbDirAbsolutePath: dbDirAbs,
          setupScript: setupScript ?? null,
          dryRun,
        }),
      );
    },
  );

  server.handle(edaWitnessVerify, async ({ workspaceId, ...input }, { paseo }) => {
    const cwd = await workspacePath(paseo, workspaceId);
    const resolvedLog = await scopedPath(cwd, input.logPath, false);
    const logText = await readFile(resolvedLog, "utf8");
    return record(
      evaluateCheckerWitness({
        logText,
        file: input.logPath,
        exitCode: input.exitCode,
        checkerPattern: input.checkerPattern ?? null,
        secondaryWitnessPattern: input.secondaryWitnessPattern ?? null,
        minObservations: input.minObservations,
        unifiedDiff: input.unifiedDiff ?? null,
        requireCompletionMarker: input.requireCompletionMarker,
      }),
    );
  });

  server.handle(edaCoverageEvaluate, async ({ workspaceId, ...input }, { paseo }) => {
    const cwd = await workspacePath(paseo, workspaceId);
    const covAbs = await scopedPath(cwd, input.coverageReportPath, false);
    let witnessResult = null;
    if (input.logPath) {
      const logAbs = await scopedPath(cwd, input.logPath, false);
      const logText = await readFile(logAbs, "utf8");
      witnessResult = evaluateCheckerWitness({
        logText,
        file: input.logPath,
        checkerPattern: input.checkerPattern ?? null,
        secondaryWitnessPattern: input.secondaryWitnessPattern ?? null,
      });
    }
    return record(
      await evaluateCoverageDrivenGate({
        coverageReportPath: covAbs,
        verificationMode: input.verificationMode,
        witnessResult,
        targets: input.targets,
        waivers: input.waivers,
        unrExclusions: input.unrExclusions,
        vplanItems: input.vplanItems,
        seedRuns: input.seedRuns,
        historyPath: join(cwd, "eda-vcs-runs", "coverage-history.json"),
      }),
    );
  });

  function agentTool<Schema extends z.ZodType>(
    name: string,
    description: string,
    schema: Schema,
    execute: (input: z.output<Schema>, context: AgentToolContext) => Promise<unknown>,
  ) {
    return defineAgentTool({
      name,
      description,
      input: schema,
      async execute(input, context) {
        try {
          if (!(await settings()).agentTools) throw new Error("EDA agent tools are disabled");
          const value = json(await execute(input, context));
          return { text: JSON.stringify(value), structuredContent: value };
        } catch (error) {
          return { isError: true, text: error instanceof Error ? error.message : String(error) };
        }
      },
    });
  }
  const agentTools = [
    agentTool(
      "eda_skill",
      "Read a bundled EDA skill guide and obtain the installed directory path (uvm-environment-template or innovus-floorplan-assist).",
      z.object({ name: z.enum(skillNames) }),
      ({ name }) => readSkill(name),
    ),
    agentTool(
      "eda_environment",
      "List configured EDA executables and check whether they are available.",
      z.object({}),
      () => jobs.environment(),
    ),
    agentTool(
      "eda_run",
      "Start a configured EDA executable with an argument array in a separate job directory. For generated flows use the exact run request and flow directory.",
      jobRun,
      async (input, context) =>
        start(
          input,
          context.agent.cwd,
          await agentJobOrigin(context),
          context.agent.id,
          context.signal,
        ),
    ),
    agentTool(
      "eda_synthesize",
      "Submit Synopsys Design Compiler synthesis with explicit RTL, libraries and timing constraints.",
      synthesisSchema,
      async (input, context) =>
        jobs.synthesize(
          { ...input, workingDirectory: context.agent.cwd, ownerSessionId: context.agent.id },
          context.signal,
          await agentJobOrigin(context),
        ),
    ),
    agentTool(
      "eda_job",
      "Read the status, live 7-stage progress, automatic report analysis, and declared output checks of an EDA job submitted by this agent.",
      z.object({ jobId: jobIdSchema }),
      ({ jobId }, { agent }) => jobFor(jobId, agent),
    ),
    agentTool(
      "eda_analyze_reports",
      "Run the Automatic EDA Report Analysis Engine on a job's DRC, Scan Chain, Timing (WNS/TNS), Area, and ATPG (Stuck-At & Transition Fault vs Test Coverage) reports.",
      z.object({ jobId: jobIdSchema }),
      async ({ jobId }, { agent }) => {
        const job = await jobFor(jobId, agent);
        return analyzeJobReports(job.directory);
      },
    ),
    agentTool(
      "eda_read",
      "Read a page of a log or artifact belonging to this agent's job.",
      logInput,
      async ({ jobId, file, offset, limit }, { agent }) => {
        await jobFor(jobId, agent);
        return jobs.read(jobId, file, offset, limit);
      },
    ),
    agentTool(
      "eda_cancel",
      "Request cancellation of this agent's running EDA job.",
      z.object({ jobId: jobIdSchema }),
      async ({ jobId }, { agent }) => {
        await jobFor(jobId, agent);
        return jobs.cancel(jobId);
      },
    ),
    agentTool(
      "eda_project_list",
      "List EDA projects registered to this workspace.",
      z.object({}),
      (_, { agent }) => projectOperation({ action: "list" }, agent),
    ),
    agentTool(
      "eda_project_get",
      "Read a project, metric catalog and project brief.",
      z.object({ projectId: projectIdSchema }),
      async ({ projectId }, { agent }) => {
        const project = await projectOperation({ action: "read", projectId }, agent);
        return {
          project,
          workflowBrief: workflowTaskBrief(project),
          metricCatalog: METRIC_CATALOG,
          flowStages: FLOW_STAGES,
        };
      },
    ),
    agentTool(
      "eda_project_manage",
      "Read or change a project in this workspace. Supply its current revision when saving.",
      z.object({
        action: z.enum(["list", "read", "save"]),
        projectId: projectIdSchema.optional(),
        expectedRevision: z.number().int().nonnegative().optional(),
        changes: object.optional(),
      }),
      (input, { agent }) => projectOperation(projectInput.parse(input), agent),
    ),
    agentTool(
      "eda_project_generate_flow",
      "Generate DC, DFT, ATPG, timing or Innovus scripts with SHA-256 input records. No EDA process is launched.",
      generateInput,
      (input, { agent, signal }) => generate(input, agent.cwd, agent, signal),
    ),
    agentTool(
      "eda_project_script_manage",
      "Read, edit, synchronize, or export a project's registered scripts.",
      scriptInput,
      (input, { agent }) => scripts(input, agent.cwd, agent),
    ),
    agentTool(
      "eda_project_floorplan_assist",
      "Check geometry or propose bounded macro placements from supplied LEF/DEF geometry. Returns a Tcl preview and does not run Innovus.",
      z.object({
        plan: object,
        operation: z.enum(["check", "optimize"]),
        ui: z.enum(["legacy", "stylus"]),
        iterations: z.number().int().min(1).max(2000).default(400),
      }),
      async ({ plan, operation, ui, iterations }) => {
        const candidate =
          operation === "optimize" ? optimizeFloorplan(plan, iterations, 7, 5, 50).plan : plan;
        const report = analyzeFloorplan(candidate);
        return {
          plan: candidate,
          report,
          tclPreview: report.valid ? emitMacroTcl(candidate, ui) : null,
        };
      },
    ),
    agentTool(
      "eda_waveform_inspect",
      "Parse a VCD waveform file in the workspace to list signal hierarchy, clock candidates, X/Z hazards, DUT/REF mismatches, and an aligned tabular waveform slice.",
      waveformInspectInput,
      async (input, { agent }) => {
        const cwd = await realpath(agent.cwd);
        const vcdTarget = await scopedPath(cwd, input.vcdPath, false);
        return inspectVcdFile(vcdTarget, {
          signals: input.signals,
          centerTime: input.centerTime ?? null,
          startTime: input.startTime ?? null,
          endTime: input.endTime ?? null,
          windowSize: input.windowSize,
          clockSignal: input.clockSignal ?? null,
          format: input.format,
        });
      },
    ),
    agentTool(
      "eda_waveform_trace",
      "VerilogCoder-style AST + VCD root-cause waveform tracer: backtraces k-hop RTL control/data signals from mismatched outputs, renders a centered tabular waveform, classifies sequential behavior, and returns exact RTL file:line anchors.",
      waveformTraceInput,
      async (input, { agent }) => {
        const cwd = await realpath(agent.cwd);
        const vcdTarget = await scopedPath(cwd, input.vcdPath, false);
        const resolvedRtl = await Promise.all(
          (input.rtlPaths ?? []).map(async (relPath) => ({
            relativePath: relPath,
            absolutePath: await scopedPath(cwd, relPath, false),
          })),
        );
        return traceWaveformRootCause({
          vcdPath: vcdTarget,
          rtlPaths: resolvedRtl,
          targetSignals: input.targetSignals,
          mismatchTime: input.mismatchTime ?? null,
          logText: input.logText ?? "",
          traceLevel: input.traceLevel,
          windowSize: input.windowSize,
          clockSignal: input.clockSignal ?? null,
        });
      },
    ),
    agentTool(
      "eda_waveform_classify_seq",
      "Classify whether a signal waveform behaves as a posedge/negedge flip-flop, active-high/low latch, or combinational logic relative to a clock waveform.",
      waveformClassifyInput,
      async (input) => classifySequentialBehavior(input),
    ),
    agentTool(
      "eda_uvm_generate",
      "Instantiate a complete UVM verification environment (tb, interface, agent, driver, monitor, sequencer, env, sequences, tests, filelists, Makefile) from the bundled UVM template.",
      uvmGenerateInput,
      async (input, { agent }) => {
        const cwd = await realpath(agent.cwd);
        return generateUvm(cwd, input);
      },
    ),
    agentTool(
      "eda_uvm_analyze_log",
      "Analyze a UVM or RTL simulation log (VCS/Xcelium/Questa/Verilator/iverilog) for UVM_ERROR/UVM_FATAL, SVA assertion failures, output mismatches, coverage, and exact file:line anchors.",
      uvmAnalyzeLogInput,
      async ({ logPath, vcdPath }, { agent }) => {
        const cwd = await realpath(agent.cwd);
        const resolvedLog = await scopedPath(cwd, logPath, false);
        return analyzeUvmLogFile(resolvedLog, {
          file: logPath,
          vcdPath: vcdPath || null,
        });
      },
    ),
    agentTool(
      "eda_vcs_run",
      "Run a Linux VCS + UVM simulation with FSDB waveform dump, VCS coverage collection, pre/post SHA-256 source tamper detection, and Cross-Verified Checker Witness gate.",
      vcsRunInput,
      async (input, context) => {
        const cwd = await realpath(context.agent.cwd);
        return runVcsCase({
          workspaceDir: cwd,
          ...(await agentJobOrigin(context)),
          caseName: input.caseName,
          projectDirectory: input.projectDirectory
            ? await scopedPath(cwd, input.projectDirectory, false)
            : undefined,
          tbTop: input.tbTop,
          sequence: input.sequence,
          enableVcd: input.enableVcd,
          coverageTargets: input.coverageTargets,
          verificationMode: input.verificationMode,
          seed: input.seed,
          rtlFilelist: input.rtlFilelist,
          verifFilelist: input.verifFilelist,
          uvmTestname: input.uvmTestname ?? null,
          enableFsdb: input.enableFsdb,
          enableCoverage: input.enableCoverage,
          setupScript: input.setupScript ?? null,
          checkerPattern: input.checkerPattern ?? null,
          secondaryWitnessPattern: input.secondaryWitnessPattern ?? null,
          minObservations: input.minObservations,
          timeoutSeconds: input.timeoutSeconds,
        });
      },
    ),
    agentTool(
      "eda_verdi_launch",
      "One-click launch Verdi GUI on Linux with a workspace FSDB waveform and optional simv.daidir database.",
      verdiLaunchInput,
      async ({ fsdbPath, dbDir, setupScript, dryRun }, { agent }) => {
        const cwd = await realpath(agent.cwd);
        const fsdbAbs = await scopedPath(cwd, fsdbPath, false);
        const dbDirAbs = dbDir ? await scopedPath(cwd, dbDir, false) : null;
        return launchVerdi({
          fsdbAbsolutePath: fsdbAbs,
          dbDirAbsolutePath: dbDirAbs,
          setupScript: setupScript ?? null,
          dryRun,
        });
      },
    ),
    agentTool(
      "eda_witness_verify",
      "Run the Cross-Verified Anti-False-Pass Checker Witness gate on a simulation log and optional unified diff to block empty checkers, incomplete runs, VIP edits, or scoreboard/assertion weakening.",
      witnessVerifyInput,
      async (input, { agent }) => {
        const cwd = await realpath(agent.cwd);
        const resolvedLog = await scopedPath(cwd, input.logPath, false);
        const logText = await readFile(resolvedLog, "utf8");
        return evaluateCheckerWitness({
          logText,
          file: input.logPath,
          exitCode: input.exitCode,
          checkerPattern: input.checkerPattern ?? null,
          secondaryWitnessPattern: input.secondaryWitnessPattern ?? null,
          minObservations: input.minObservations,
          unifiedDiff: input.unifiedDiff ?? null,
          requireCompletionMarker: input.requireCompletionMarker,
        });
      },
    ),
    agentTool(
      "eda_coverage_evaluate",
      "Run Coverage-Driven Verification (CDV) G4->G5 gate evaluation on VCS URG/simulation coverage reports: blocks if Checker Witness did not PASS, classifies uncovered bin gaps, tracks iteration delta, and generates targeted closure actions.",
      coverageEvaluateInput,
      async (input, { agent }) => {
        const cwd = await realpath(agent.cwd);
        const covAbs = await scopedPath(cwd, input.coverageReportPath, false);
        let witnessResult = null;
        if (input.logPath) {
          const logAbs = await scopedPath(cwd, input.logPath, false);
          const logText = await readFile(logAbs, "utf8");
          witnessResult = evaluateCheckerWitness({
            logText,
            file: input.logPath,
            checkerPattern: input.checkerPattern ?? null,
            secondaryWitnessPattern: input.secondaryWitnessPattern ?? null,
          });
        }
        return evaluateCoverageDrivenGate({
          coverageReportPath: covAbs,
          verificationMode: input.verificationMode,
          witnessResult,
          targets: input.targets,
          waivers: input.waivers,
          unrExclusions: input.unrExclusions,
          vplanItems: input.vplanItems,
          seedRuns: input.seedRuns,
          historyPath: join(cwd, "eda-vcs-runs", "coverage-history.json"),
        });
      },
    ),
  ];
  server.addHook("agent.open.before", async ({ request }) => {
    const state = await preferences.read();
    if (request.purpose !== "interactive" || state.status !== "ready" || !state.values.agentTools)
      return;
    return { ...request, tools: [...request.tools, ...agentTools] };
  });
  return () => jobs.close();
}
