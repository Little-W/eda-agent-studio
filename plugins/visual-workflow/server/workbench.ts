import { homedir } from "node:os";
import { createHash, randomUUID } from "node:crypto";
import { mkdir, realpath } from "node:fs/promises";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import type { PluginServerContext } from "@getpaseo/plugin/server";
import { z } from "zod";
import {
  dshResult,
  dshWorkbenchCall,
  dshWorkbenchDebug,
  dshWorkbenchInfo,
  teamAgentSettingsInput,
  teamGraphInput,
  teamGraphResult,
  teamGraphRunLimit,
  workbenchSettings,
  type DshFailure,
} from "../shared/dsh-workbench.js";
import {
  graph,
  id,
  template,
  workflowControl,
  type Graph,
  type Run,
  type Template,
} from "../shared/workflows.js";
import { roleWorkflowRunView } from "../shared/role-workflow.js";
import { workbenchRunSnapshot as snapshot } from "../shared/workbench-run.js";
import { observeWorkflowAttention } from "./run-attention.js";
import { savedToolGroup, workflowToolNames } from "../shared/tool-groups.js";
import { normalizeLegacyNodes } from "./graph-core/graph/index.js";
import { compile, graphPortIssues, normalize, type Plan } from "./graphs.js";
import type { PaseoAgent, PaseoAgentConfig, PaseoApi } from "./paseo-types.js";
import { afterSettled } from "./records.js";
import type { Runner } from "./runner.js";
import { readSqlite } from "./sqlite.js";
import type { WorkflowCaller } from "./standalone-tools.js";
import { workflowLabel, type registerTeam } from "./team.js";
import type { TemplateRepository } from "./template-repository.js";
import type { WorkflowStore } from "./workflow-store.js";
import {
  AssetEndpoints,
  AssetStore,
  createConditionScriptRunner,
  ExperienceEndpoints,
  ExperienceService,
  exportAgentTemplate,
  exportWorkflowBundle,
  importAgentTemplate,
  importWorkflowBundle,
  SchedulerEndpoints,
  SchedulerEngine,
  SchedulerTaskStore,
  TemplateEndpoints,
  type FlowDocument,
} from "./workbench-domain.gen.js";
import {
  resolveWorkflowAgentConfigs,
  text,
  workbenchModels,
  workbenchProfileOptions,
  workbenchProfiles,
  workflowProviderCatalog,
} from "./workbench-models.js";
import { untilRunEnds, WorkflowServices, type Completion } from "./workbench-service.js";

interface Runtime {
  store: WorkflowStore;
  templates: TemplateRepository;
  ensureDefaultEdaTemplates(): Promise<void>;
  runner: Runner;
  teamGraph: ReturnType<typeof registerTeam>["graph"];
  beginGraph(
    graph: Template,
    launch: {
      workspaceId: string;
      provider?: string;
      defaultProvider?: string;
      prompt: string;
      sessionId?: string;
      flowId?: string;
      parentAgentId?: string;
    },
    paseo: PaseoApi,
  ): Promise<Run>;
  control(input: z.output<typeof workflowControl.input>, paseo: PaseoApi): Promise<Run>;
}

const argsSchema = dshWorkbenchCall.input.shape.args;
type Args = z.output<typeof argsSchema>;
type Handler = (args: Args, paseo: PaseoApi) => Promise<unknown> | unknown;
type Endpoint = z.output<typeof dshWorkbenchCall.input>["endpoint"];
const agentId = z.string().uuid();
const parentLabel = "paseo.parent-agent-id";
const serviceUserLabel = "visual-workflow/service-user";
const conflictMode = z.enum(["rename", "overwrite"]).optional();
const maxImportSize = 16 * 1024 * 1024;
const promptInput = z.string().max(32768);
const activeStatuses = new Set<Run["status"]>(["running", "paused", "permission", "interrupted"]);

class WorkbenchError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

function asObject(value: unknown) {
  return z.record(z.string(), z.json()).parse(value);
}

function failure(error: unknown): DshFailure {
  if (error instanceof z.ZodError)
    return {
      ok: false,
      status: 400,
      code: "INVALID_INPUT",
      message: error.issues.map((issue) => issue.message).join(", "),
    };
  const code =
    error instanceof Error && "code" in error && typeof error.code === "string"
      ? error.code
      : undefined;
  const status =
    error instanceof Error && "status" in error && typeof error.status === "number"
      ? error.status
      : undefined;
  return {
    ok: false,
    message: error instanceof Error ? error.message : String(error),
    status: status ?? (code === "FLOW_REVISION_CONFLICT" ? 409 : undefined),
    code,
  };
}

function makeDocument(raw: unknown, mode: "mode1" | "mode2"): FlowDocument {
  const data = asObject(raw);
  const nodes = normalizeLegacyNodes(z.array(z.json()).parse(data.nodes));
  const document = template.parse({ ...data, mode, nodes });
  const normalized = { ...data, ...document, ...normalize(document) };
  const problems = graphPortIssues(normalized);
  if (problems.length) throw new WorkbenchError(400, "INVALID_PORTS", problems.join("\n"));
  return normalized;
}

function viewRun(run: Run, runner: Pick<Runner, "has">): Run {
  return run.status === "running" && !runner.has(run.id) ? { ...run, status: "interrupted" } : run;
}

function drawingGraph(document: Graph, includeSubgraphs = true): Graph {
  return {
    mode: document.mode,
    nodes: document.nodes.map(({ id: nodeId, kind, position, data: sourceData }) => {
      const data: Graph["nodes"][number]["data"] = {};
      if (typeof sourceData.label === "string") data.label = sourceData.label;
      if (Array.isArray(sourceData.memberIds)) {
        data.memberIds = sourceData.memberIds.filter((entry) => typeof entry === "string");
      }
      if (includeSubgraphs && sourceData.roleWorkflow !== undefined)
        data.roleWorkflow = sourceData.roleWorkflow;
      if (includeSubgraphs && kind === "subgraph") {
        const nested = graph.safeParse(sourceData.graph);
        if (nested.success) data.graph = z.json().parse(drawingGraph(nested.data, false));
      }
      return { id: nodeId, kind, position, data };
    }),
    lines: document.lines.map(
      ({ id: lineId, source, target, sourceHandle, targetHandle, condition }) => ({
        id: lineId,
        source,
        target,
        sourceHandle,
        targetHandle,
        ...(condition ? { condition: { type: condition.type } } : {}),
      }),
    ),
  };
}

function runRoleEntries(run: Run) {
  return [...Object.values(run.groupAgents).flatMap(Object.entries), ...Object.entries(run.steps)];
}

export function teamGraphRuns(
  runs: Run[],
  workspaceId: string,
  agentIds: ReadonlySet<string>,
  runner: Pick<Runner, "has">,
) {
  const matches = (candidateId?: string) => candidateId !== undefined && agentIds.has(candidateId);
  return runs
    .filter(
      (run) =>
        run.workspaceId === workspaceId &&
        ([run.sessionId, run.parentAgentId, run.teamLeadId].some(matches) ||
          runRoleEntries(run).some(([, step]) => matches(step.agentId))),
    )
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt) || b.id.localeCompare(a.id))
    .slice(0, teamGraphRunLimit)
    .map((run) => {
      const roles = runRoleEntries(run);
      const roleAgents = Object.fromEntries(
        roles.flatMap(([role, step]) => (step.agentId ? [[role, step.agentId]] : [])),
      );
      const roleWork = Object.fromEntries(
        roles.flatMap(([role, step]) =>
          step.roleWork ? [[role, roleWorkflowRunView.parse(step.roleWork)]] : [],
        ),
      );
      return {
        id: run.id,
        title: run.title,
        status: viewRun(run, runner).status,
        template: drawingGraph(run.template),
        roleAgents: Object.keys(roleAgents).length ? roleAgents : undefined,
        roleWork: Object.keys(roleWork).length ? roleWork : undefined,
        coordinatorAgentId: run.teamLeadId,
        parentAgentId: run.parentAgentId ?? run.sessionId,
      };
    });
}

export function terminalWorkflowOutput(run: Run, plan: Plan) {
  const seen = new Set<string>();
  const output: string[] = [];
  function visit(nodeId: string) {
    if (seen.has(nodeId)) return;
    seen.add(nodeId);
    const step = run.steps[nodeId];
    if (!step || !["complete", "failed"].includes(step.status)) return;
    if (step.output?.trim()) {
      output.push(step.output);
      return;
    }
    for (const edge of plan.forward) {
      if (edge.target === nodeId && run.links[edge.id]) visit(edge.source);
    }
  }
  for (const end of plan.ends) if (run.steps[end.id]?.status === "complete") visit(end.id);
  return output.join("\n\n");
}

function embeddingVector(content: string) {
  const dimension = 192;
  const vector = Array.from({ length: dimension }, () => 0);
  const tokens = content.toLowerCase().match(/[\p{Script=Han}]|[\p{L}\p{N}_]+/gu) ?? [];
  for (const [index, token] of tokens.entries()) {
    for (const term of [token, token + " " + (tokens[index + 1] ?? "")]) {
      const hash = createHash("sha256").update(term).digest();
      vector[hash.readUInt16BE(0) % dimension]! += hash[2]! & 1 ? 1 : -1;
    }
  }
  const scale = Math.hypot(...vector) || 1;
  return vector.map((value) => value / scale);
}

function importedDocument(args: Args, kind: "flow" | "role") {
  const json = z.string().min(1).max(maxImportSize).parse(args.json);
  try {
    const bundle = asObject(JSON.parse(json));
    if (kind === "flow") {
      if (bundle.format !== "dsh-vw-bundle") throw new Error("Unknown workflow export format.");
      const mode = bundle.mode === "mode2" ? "mode2" : "mode1";
      const source = asObject(mode === "mode2" ? bundle.service : bundle.workflow);
      const normalized = makeDocument({ ...source, id: "imported-template", revision: 0 }, mode);
      const { id: _id, ...flow } = normalized;
      return JSON.stringify({ ...bundle, [mode === "mode2" ? "service" : "workflow"]: flow });
    } else {
      if (bundle.format !== "dsh-vw-template") throw new Error("Unknown role export format.");
      id.parse(asObject(bundle.template).id);
    }
    return JSON.stringify(bundle);
  } catch (error) {
    throw new WorkbenchError(
      400,
      "INVALID_IMPORT",
      error instanceof Error ? error.message : String(error),
    );
  }
}

export function registerWorkbench(
  server: PluginServerContext,
  directory: string,
  runtime: Runtime,
) {
  const root = join(directory, "workbench");
  const { flowStore } = runtime.templates;
  const assets = new AssetStore(root);
  const schedulerTaskStore = new SchedulerTaskStore(root);
  const services = new WorkflowServices();
  const settings = server.registerSettings(workbenchSettings);
  const closed = new AbortController();
  const mutations = new Map<string, Promise<unknown>>();
  let daemon = server.paseo;
  let schedulerStarted = false;
  let ready: Promise<void> | undefined;
  const init = () =>
    (ready ??= (async () => {
      await mkdir(root, { recursive: true, mode: 0o700 });
      await runtime.ensureDefaultEdaTemplates();
      await assets.init();
      await assets.seedParentDuties();
    })().catch((error) => {
      ready = undefined;
      throw error;
    }));

  async function exclusive<T>(key: string, action: () => Promise<T>) {
    const next = afterSettled(mutations.get(key) ?? Promise.resolve(), action);
    mutations.set(key, next);
    try {
      return await next;
    } finally {
      if (mutations.get(key) === next) mutations.delete(key);
    }
  }

  async function readSettings() {
    const current = await settings.read();
    if (current.status !== "ready") throw new Error(current.error);
    return current.values;
  }

  async function defaultProvider() {
    return (await readSettings()).defaultProvider || undefined;
  }

  function hostApi() {
    if (!daemon) throw new Error("The Paseo daemon is unavailable.");
    return daemon;
  }

  async function workspaces(paseo: PaseoApi) {
    const rows = new Map<
      string,
      {
        id: string;
        title: string;
        directory: string;
        projectId: string;
        projectTitle: string;
        projectDirectory: string;
        sessionCount: number;
        labels: string[];
      }
    >();
    let cursor: string | undefined;
    do {
      const result = await paseo.workspaces.list({ page: { limit: 200, cursor } });
      for (const workspace of result.entries) {
        const {
          id: workspaceId,
          name,
          workspaceDirectory,
          projectId,
          projectDisplayName,
          projectRootPath,
        } = workspace;
        if (
          !workspaceDirectory ||
          workspace.archivingAt ||
          workspace.background ||
          workspace.internal
        )
          continue;
        rows.set(workspaceId, {
          id: workspaceId,
          title: name,
          directory: workspaceDirectory,
          projectId,
          projectTitle: projectDisplayName,
          projectDirectory: projectRootPath,
          sessionCount: 0,
          labels: workspace.labels ?? [],
        });
      }
      cursor = result.pageInfo.nextCursor ?? undefined;
    } while (cursor);
    return [...rows.values()];
  }

  async function session(value: unknown, paseo: PaseoApi) {
    const agent = (await paseo.agents.ref(agentId.parse(value)).refresh())?.agent;
    if (!agent?.workspaceId || agent.archivedAt) {
      throw new WorkbenchError(
        404,
        "CONVERSATION_NOT_FOUND",
        "Choose an active Paseo conversation.",
      );
    }
    return { ...agent, workspaceId: agent.workspaceId };
  }

  async function workspaceFor(args: Args, paseo: PaseoApi, allowMissing = false) {
    const rows = await workspaces(paseo);
    let selected: (typeof rows)[number] | undefined;
    if (text(args.workspaceId)) selected = rows.find((row) => row.id === args.workspaceId);
    else if (text(args.workspacePath)) {
      const path = await realpath(resolve(String(args.workspacePath))).catch(() => null);
      if (path) {
        for (const row of rows) {
          if (path === (await realpath(row.directory).catch(() => null))) {
            selected = row;
            break;
          }
        }
      }
      if (!selected)
        throw new WorkbenchError(
          404,
          "WORKSPACE_NOT_FOUND",
          "Register the selected directory as a Paseo workspace first.",
        );
    } else if (text(args.sessionId)) {
      const owner = await session(args.sessionId, paseo);
      selected = rows.find((row) => row.id === owner.workspaceId);
    } else selected = rows[0];
    if (!selected && (!allowMissing || text(args.workspaceId) || text(args.sessionId))) {
      throw new WorkbenchError(404, "WORKSPACE_NOT_FOUND", "Choose an active Paseo workspace.");
    }
    return selected;
  }

  async function createSession(args: Args, paseo: PaseoApi) {
    const workspace = await workspaceFor(args, paseo);
    if (!workspace) throw new Error("Create a Paseo workspace first.");
    const owner = text(args.sessionId) ? await session(args.sessionId, paseo) : undefined;
    const { baseConfig } = await resolveWorkflowAgentConfigs({
      paseo,
      cwd: workspace.directory,
      defaultProvider: await defaultProvider(),
      conversation: owner?.workspaceId === workspace.id ? owner : undefined,
    });
    const ref = await paseo.workspaces.ref(workspace.id).agents.create({
      config: baseConfig,
      title: text(args.title) || "Workflow",
    });
    return { sessionId: ref.id };
  }

  async function instance(args: Args, mode: "mode1" | "mode2") {
    const sessionId = agentId.parse(args.sessionId);
    const flowId = id.parse(args.id ?? args.flowId ?? args.serviceId);
    const value = await (mode === "mode2"
      ? flowStore.getService(sessionId, flowId)
      : flowStore.getWorkflow(sessionId, flowId));
    if (!value) throw new WorkbenchError(404, "INSTANCE_NOT_FOUND", "Workflow instance not found.");
    return { ...value, sessionId };
  }

  async function workspaceDocuments(rows: FlowDocument[], workspaceId: string, paseo: PaseoApi) {
    if (!workspaceId) return rows;
    const sessionIds = [...new Set(rows.flatMap((row) => (row.sessionId ? [row.sessionId] : [])))];
    const owners = await Promise.all(
      sessionIds.map(async (sessionId) => {
        const owner = (await paseo.agents.ref(sessionId).refresh())?.agent;
        return owner?.workspaceId === workspaceId ? sessionId : null;
      }),
    );
    const included = new Set(owners);
    return rows.filter((row) => row.sessionId && included.has(row.sessionId));
  }

  async function putInstance(args: Args, paseo: PaseoApi, mode: "mode1" | "mode2") {
    const value = makeDocument(mode === "mode1" ? args.flow : args.service, mode);
    const usable = await session(args.sessionId, paseo);
    const options = { expectedRevision: value.revision };
    if (mode === "mode1") {
      return exclusive(`run:${usable.id}:${value.id}`, () =>
        flowStore.saveWorkflow(value, usable.id, options),
      );
    }
    return exclusive(`service:${value.id}`, async () => {
      const current = await flowStore.getServiceById(value.id);
      if (current && current.sessionId !== usable.id)
        throw new WorkbenchError(404, "INSTANCE_NOT_FOUND", "Workflow service not found.");
      if (services.view(value).status === "running")
        throw new WorkbenchError(
          409,
          "SERVICE_RUNNING",
          "Stop the workflow service before changing it.",
        );
      const {
        apiKey: _apiKey,
        apiKeyHash: _apiKeyHash,
        endpoint: _endpoint,
        model: _model,
        ...document
      } = value;
      const stored = await flowStore.saveService(
        { ...document, status: "stopped", port: undefined },
        usable.id,
        options,
      );
      return services.view(stored);
    });
  }

  async function deleteInstance(args: Args, paseo: PaseoApi, mode: "mode1" | "mode2") {
    const sessionId = agentId.parse(args.sessionId);
    const instanceId = id.parse(args.id ?? args.serviceId);
    const expected = z.number().int().nonnegative().optional().parse(args.revision);
    const key = mode === "mode1" ? `run:${sessionId}:${instanceId}` : `service:${instanceId}`;
    return exclusive(key, async () => {
      if (args.workspaceId && (await session(sessionId, paseo)).workspaceId !== args.workspaceId) {
        throw new WorkbenchError(404, "INSTANCE_NOT_FOUND", "Workflow instance not found.");
      }
      const doc = await instance(args, mode);
      if (expected !== undefined && doc.revision !== expected) {
        throw new WorkbenchError(
          409,
          "REVISION_CHANGED",
          "Workflow changed. Refresh before deleting.",
        );
      }
      if (mode === "mode2") {
        if (services.view(doc).status === "running") {
          throw new WorkbenchError(409, "SERVICE_RUNNING", "Stop the service before deleting it.");
        }
        return { deleted: await flowStore.deleteService(sessionId, instanceId) };
      }
      if (await activeRun(sessionId, instanceId)) {
        throw new WorkbenchError(
          409,
          "RUN_ACTIVE",
          "Finish or cancel the workflow run before deleting the instance.",
        );
      }
      return { deleted: await flowStore.deleteWorkflow(sessionId, instanceId) };
    });
  }

  async function activeRun(sessionId: string, flowId: string) {
    const { runs } = await runtime.store.read();
    const current = runs.findLast(
      (row) =>
        row.sessionId === sessionId && row.flowId === flowId && activeStatuses.has(row.status),
    );
    return current ? viewRun(current, runtime.runner) : null;
  }

  async function runState(idValue: string, expectedSession?: string) {
    const { runs } = await runtime.store.read();
    const current = runs.find(
      (row) => row.id === idValue && (!expectedSession || row.sessionId === expectedSession),
    );
    return current ? viewRun(current, runtime.runner) : null;
  }

  function runnable(document: FlowDocument) {
    if (document.mode === "mode2") {
      // Service inputs and outputs use the same execution graph as manual workflows.
      return makeDocument(document, "mode1");
    }
    return template.parse(document);
  }

  async function launch(
    document: FlowDocument & { sessionId: string },
    paseo: PaseoApi,
    request?: { prompt?: string; parentAgentId?: string; caller?: WorkflowCaller },
  ) {
    closed.signal.throwIfAborted();
    const owner = await session(document.sessionId, paseo);
    if (request?.caller && owner.workspaceId !== request.caller.workspaceId)
      throw new Error("The workflow conversation is no longer in this workspace.");
    const provider = await defaultProvider();
    request?.caller?.signal.throwIfAborted();
    const rawPrompt =
      request?.prompt || text(document.meta?.prompt) || document.description || document.name;
    return runtime.beginGraph(
      runnable(document),
      {
        workspaceId: owner.workspaceId,
        defaultProvider: provider,
        prompt: rawPrompt.slice(0, 32768),
        sessionId: owner.id,
        flowId: document.id,
        parentAgentId: request?.parentAgentId,
      },
      paseo,
    );
  }

  async function selectedRun(
    sessionId: string,
    flowId: string,
    runId?: string,
    workspaceId?: string,
  ) {
    const previous = runId ? await runState(runId, sessionId) : await activeRun(sessionId, flowId);
    if (
      (runId && previous?.flowId !== flowId) ||
      (workspaceId && previous && previous.workspaceId !== workspaceId)
    ) {
      throw new WorkbenchError(404, "RUN_NOT_FOUND", "Workflow run not found for this instance.");
    }
    return previous;
  }

  async function runInstance(
    args: Args,
    paseo: PaseoApi,
    options: { resumeOnly?: boolean; scheduledStart?: boolean; caller?: WorkflowCaller } = {},
  ) {
    const { resumeOnly, scheduledStart, caller } = options;
    const sessionId = agentId.parse(args.sessionId);
    const flowId = id.parse(args.id ?? args.flowId);
    return exclusive(`run:${sessionId}:${flowId}`, async () => {
      closed.signal.throwIfAborted();
      caller?.signal.throwIfAborted();
      const doc = await instance({ ...args, sessionId, flowId }, "mode1");
      const previous = await selectedRun(
        sessionId,
        doc.id,
        id.optional().parse(args.runId || undefined),
        caller?.workspaceId,
      );
      if (scheduledStart && previous) {
        throw new WorkbenchError(
          409,
          "RUN_ACTIVE",
          "The workflow instance already has an unfinished run.",
        );
      }
      if (previous?.status === "running") return previous;
      if (previous && !["completed", "cancelled"].includes(previous.status)) {
        if (caller) {
          if (!args.runId) {
            throw new Error(`Run ${previous.id} is unfinished. Supply its runId to resume it.`);
          }
          const active = await activeRun(sessionId, flowId);
          if (active && active.id !== previous.id)
            throw new Error("This workflow instance already has another unfinished run.");
          caller.signal.throwIfAborted();
        }
        return runtime.control(
          {
            id: previous.id,
            workspaceId: previous.workspaceId,
            action: previous.status === "failed" ? "retry" : "resume",
          },
          paseo,
        );
      }
      if (resumeOnly)
        throw new WorkbenchError(
          409,
          "RUN_NOT_RESUMABLE",
          "There is no paused or interrupted workflow to resume.",
        );
      return launch(doc, paseo, {
        prompt: promptInput.optional().parse(args.prompt),
        parentAgentId: caller?.sessionId,
        caller,
      });
    });
  }

  async function run(args: Args, paseo: PaseoApi, resumeOnly = false, scheduledStart = false) {
    return snapshot(await runInstance(args, paseo, { resumeOnly, scheduledStart }));
  }

  async function stopRun(args: Args, paseo: PaseoApi) {
    const active = await runState(id.parse(args.runId), agentId.parse(args.sessionId));
    if (!active || !active.flowId)
      throw new WorkbenchError(404, "RUN_NOT_FOUND", "Workflow run not found.");
    const action = z.enum(["pause", "cancel"]).default("cancel").parse(args.action);
    return exclusive(`run:${active.sessionId}:${active.flowId}`, async () =>
      snapshot(
        await runtime.control({ id: active.id, workspaceId: active.workspaceId, action }, paseo),
      ),
    );
  }

  async function serviceConversation(
    document: FlowDocument & { sessionId: string },
    input: Completion,
    config: PaseoAgentConfig,
    signal: AbortSignal,
    paseo: PaseoApi,
  ) {
    const owner = await session(document.sessionId, paseo);
    const identities = await flowStore.userIdMap(document.id);
    const previousId = identities[input.userKey];
    if (previousId && agentId.safeParse(previousId).success) {
      const previous = (await paseo.agents.ref(previousId).refresh())?.agent;
      if (
        previous &&
        !previous.archivedAt &&
        previous.workspaceId === owner.workspaceId &&
        previous.labels[serviceUserLabel] === document.id
      )
        return previous.id;
    }
    signal.throwIfAborted();
    const ref = await paseo.workspaces.ref(owner.workspaceId).agents.create({
      config,
      title: `${document.name} · API`,
      labels: { [serviceUserLabel]: document.id },
    });
    await flowStore.mergeUserIdMap(document.id, { [input.userKey]: ref.id });
    signal.throwIfAborted();
    return ref.id;
  }

  async function executeService(
    document: FlowDocument & { sessionId: string },
    plan: Plan,
    config: PaseoAgentConfig,
    input: Completion,
    signal: AbortSignal,
    paseo: PaseoApi,
  ) {
    signal.throwIfAborted();
    const parentAgentId = await serviceConversation(document, input, config, signal, paseo);
    const item = await launch(document, paseo, {
      prompt: input.messages.map((row) => `${row.role}: ${row.content}`).join("\n\n"),
      parentAgentId,
    });
    try {
      const finished = await untilRunEnds(
        () => runtime.runner.get(item.id, item.workspaceId),
        signal,
      );
      if (finished.status !== "completed")
        throw new Error(finished.error ?? `Workflow ${finished.status}`);
      return terminalWorkflowOutput(finished, plan);
    } catch (error) {
      const current = await runState(item.id);
      if (current && activeStatuses.has(current.status)) {
        await runtime.control(
          { id: item.id, workspaceId: item.workspaceId, action: "cancel" },
          paseo,
        );
      }
      throw error;
    }
  }

  const experience = new ExperienceService({
    store: assets,
    embedding: {
      dimension: 192,
      source: "paseo-token-vector",
      ensureReady: async () => {},
      embed: async (rows: string[]) => rows.map(embeddingVector),
    },
  });

  async function conditionPath(value: unknown, ownerId: unknown, paseo: PaseoApi) {
    const path = z.string().trim().min(1).max(4096).parse(value);
    if (!isAbsolute(path))
      throw new Error("Choose an absolute host path for the condition script.");
    const owner = await session(ownerId, paseo);
    const workspace = await workspaceFor({ workspaceId: owner.workspaceId }, paseo);
    if (!workspace) throw new Error("Choose an active workspace for the condition script.");
    const [file, base] = await Promise.all([realpath(path), realpath(workspace.directory)]);
    const within = relative(base, file);
    if (within === ".." || within.startsWith(`..${sep}`) || isAbsolute(within)) {
      throw new Error("The condition script must be in the selected Paseo workspace.");
    }
    return file;
  }

  let schedulerRuns: Run[] = [];
  const conditionRunner = createConditionScriptRunner({
    env: Object.fromEntries(
      ["PATH", "PATHEXT", "SystemRoot", "SYSTEMROOT", "TEMP", "TMP", "TMPDIR"].flatMap((key) =>
        process.env[key] ? [[key, process.env[key]]] : [],
      ),
    ),
  });
  const scheduler = new SchedulerEngine({
    flowStore: {
      getFlowTemplate: (idValue: string) => runtime.templates.get(idValue),
      listWorkflows: flowStore.listWorkflows.bind(flowStore),
      saveWorkflow: (document: FlowDocument, sessionId: string) =>
        exclusive(`run:${sessionId}:${document.id}`, async () => {
          if (await activeRun(sessionId, document.id)) {
            throw new WorkbenchError(
              409,
              "RUN_ACTIVE",
              "The workflow instance already has an unfinished run.",
            );
          }
          return flowStore.saveWorkflow(document, sessionId);
        }),
      getRun: async (idValue: string) => (await runState(idValue)) ?? flowStore.getRun(idValue),
    },
    taskStore: {
      async list() {
        await init();
        if (closed.signal.aborted) return [];
        const [tasks, db] = await Promise.all([schedulerTaskStore.list(), runtime.store.read()]);
        schedulerRuns = db.runs;
        return tasks;
      },
      readRuntime: schedulerTaskStore.readRuntime.bind(schedulerTaskStore),
      writeRuntime: schedulerTaskStore.writeRuntime.bind(schedulerTaskStore),
    },
    logger: console,
    conditionRunner: {
      async run(input: { scriptPath: string; ownerSessionId: string }) {
        try {
          closed.signal.throwIfAborted();
          const scriptPath = await conditionPath(input.scriptPath, input.ownerSessionId, hostApi());
          return await conditionRunner.run({ ...input, scriptPath });
        } catch (error) {
          return { pass: false, detail: error instanceof Error ? error.message : String(error) };
        }
      },
    },
    sessionCwdOf: async (sessionId: string) => (await session(sessionId, hostApi())).cwd,
    sessionProvider: {
      createSession: async ({ cwd }: { cwd?: string }) =>
        (await createSession(cwd ? { workspacePath: cwd } : {}, hostApi())).sessionId,
    },
    orchestrator: {
      flowLockInfo: (flowId: string) => {
        const current = schedulerRuns.findLast(
          (item) => item.flowId === flowId && activeStatuses.has(item.status),
        );
        return current ? { runId: current.id } : null;
      },
      runSnapshot: (idValue: string) => {
        const current = schedulerRuns.find((item) => item.id === idValue);
        return current ? viewRun(current, runtime.runner) : null;
      },
      startRun: (args: Args) => run(args, hostApi(), false, true),
      resumeRun: (args: Args) => run({ ...args, runId: args.fromRunId }, hostApi(), true),
      suspendRun: async (idValue: string) => {
        const active = await runState(idValue);
        if (!active?.sessionId || active.status !== "running") return false;
        const paused = await stopRun(
          { runId: active.id, sessionId: active.sessionId, action: "pause" },
          hostApi(),
        );
        return paused.status === "paused";
      },
    },
  });

  async function connect(paseo: PaseoApi) {
    daemon ??= paseo;
    if (closed.signal.aborted) return;
    if (!schedulerStarted) {
      scheduler.start();
      schedulerStarted = true;
    }
    await init();
  }

  if (daemon) {
    void connect(daemon).catch(console.error);
  } else {
    server.addHook("agent.turn.before", async (_, { paseo }) => {
      await connect(paseo).catch(console.error);
    });
  }

  const host = {
    store: flowStore,
    dataDir: root,
    assets,
    scheduler,
    schedulerTaskStore,
    experience,
  };
  const schedulerEndpoints = new SchedulerEndpoints(null, host);
  const groups = [
    [
      new TemplateEndpoints(null, host),
      ["listTemplates", "putTemplate", "deleteTemplate", "exportFlowTemplate"],
    ],
    [
      new AssetEndpoints(null, host),
      [
        "listAssets",
        "getAsset",
        "promoteAsset",
        "saveAssetVersion",
        "previewAssetCascade",
        "listAssetVersions",
        "rollbackAsset",
        "retireAsset",
        "restoreAsset",
      ],
    ],
    [
      new ExperienceEndpoints(null, host),
      ["listExperiences", "saveExperience", "retireExperience", "restoreExperience"],
    ],
    [schedulerEndpoints, ["schedulerTasks", "schedulerTaskDelete"]],
  ] as const;
  const handlers = new Map<string, Handler>();
  for (const [group, endpoints] of groups)
    for (const endpoint of endpoints) {
      handlers.set(endpoint, (args) => group.handle(endpoint, args));
    }

  const own: Partial<Record<Endpoint, Handler>> = {
    teamAgentSettings: async (args, paseo) => {
      const {
        workspaceId,
        sessionId,
        agentId: targetId,
        update,
      } = teamAgentSettingsInput.parse(args);
      const lineage = await runtime.teamGraph(paseo, sessionId, workspaceId);
      if (
        lineage?.conversation?.id !== targetId &&
        !lineage?.team?.members.some(
          (member) => member.agentId === targetId && member.state === "active",
        )
      )
        throw new WorkbenchError(
          404,
          "TEAM_MEMBER_NOT_FOUND",
          "Choose an active conversation in this team.",
        );
      let agent = await session(targetId, paseo);
      const handle = paseo.agents.ref(targetId);
      const editable = typeof handle.configure === "function";
      if (agent.workspaceId !== workspaceId)
        throw new WorkbenchError(
          404,
          "TEAM_MEMBER_NOT_FOUND",
          "This conversation belongs to another workspace.",
        );
      if (update) {
        if (!editable)
          throw new WorkbenchError(
            409,
            "AGENT_SETTINGS_UNAVAILABLE",
            "The selected conversation cannot be changed right now.",
          );
        if (agent.provider !== update.provider)
          throw new Error("The conversation's provider changed. Reopen its settings.");
        await handle.configure(update.config, { expectedProvider: agent.provider });
        agent = await session(targetId, paseo);
      }
      const providers = await workflowProviderCatalog(paseo, agent.cwd, [agent.provider]);
      const entry = providers.find((candidate) => candidate.provider === agent.provider);
      return {
        editable,
        provider: agent.provider,
        model: agent.model,
        mode: agent.currentModeId,
        thinking: agent.thinkingOptionId ?? null,
        modes: agent.availableModes,
        options: agent.options ?? {},
        controls: agent.controls ?? [],
        models:
          entry?.models
            ?.filter((model) => model.isSelectable !== false)
            .map((model) => ({
              id: model.id,
              label: model.label,
              thinkingOptions: model.thinkingOptions,
            })) ?? [],
      };
    },
    teamGraph: async (args, paseo) => {
      const { workspaceId, sessionId } = teamGraphInput.parse(args);
      const current = await runtime.teamGraph(paseo, sessionId, workspaceId);
      if (!current) return { team: null, runs: [] };
      const { team } = current;
      const agentIds = new Set([sessionId]);
      for (const member of team?.members ?? []) agentIds.add(member.agentId);
      return teamGraphResult.parse({
        team,
        conversation: current.conversation,
        runs: teamGraphRuns(
          (await runtime.store.read()).runs,
          workspaceId,
          agentIds,
          runtime.runner,
        ),
      });
    },
    runtimeConfig: async () => ({
      runPollMs: (await readSettings()).runPollMs,
      teamMemberLimit: 16,
    }),
    "studio.subagentLimits": () => ({ maxActiveSubagents: 16 }),
    listWorkspaces: (_, paseo) => workspaces(paseo),
    createSession: (args, paseo) => createSession(args, paseo),
    listFlowTemplates: () => runtime.templates.list(),
    putFlowTemplate: (args) => {
      const raw = asObject(args.template);
      const value = makeDocument(raw, raw.mode === "mode2" ? "mode2" : "mode1");
      return runtime.templates.save(value, { expectedRevision: value.revision });
    },
    deleteFlowTemplate: async (args) => {
      const deleted = await runtime.templates.delete(
        id.parse(args.id),
        z.number().int().nonnegative().optional().parse(args.revision),
      );
      if (!deleted)
        throw new WorkbenchError(404, "TEMPLATE_NOT_FOUND", "Workflow template not found.");
      return { deleted };
    },
    listWorkflows: async (args, paseo) =>
      workspaceDocuments(
        await flowStore.listWorkflows(agentId.optional().parse(args.sessionId || undefined)),
        text(args.workspaceId),
        paseo,
      ),
    getWorkflow: (args) => instance(args, "mode1"),
    putWorkflow: (args, paseo) => putInstance(args, paseo, "mode1"),
    deleteWorkflow: (args, paseo) => deleteInstance(args, paseo, "mode1"),
    listServices: async (args, paseo) =>
      (
        await workspaceDocuments(
          await flowStore.listServices(agentId.optional().parse(args.sessionId || undefined)),
          text(args.workspaceId),
          paseo,
        )
      ).map((doc) => services.view(doc)),
    getService: async (args) => services.view(await instance(args, "mode2")),
    putService: (args, paseo) => putInstance(args, paseo, "mode2"),
    deleteService: (args, paseo) => deleteInstance(args, paseo, "mode2"),
    serviceStatus: async (args) => services.view(await instance(args, "mode2")),
    serviceStart: async (args, paseo) => {
      const serviceId = id.parse(args.id ?? args.serviceId);
      return exclusive(`service:${serviceId}`, async () => {
        const doc = await instance(args, "mode2");
        const view = services.view(doc);
        if (view.status === "running") return view;
        const owner = await session(doc.sessionId, paseo);
        const plan = compile(runnable(doc));
        const options = await resolveWorkflowAgentConfigs({
          paseo,
          cwd: owner.cwd,
          nodes: plan.steps.values(),
          conversation: owner,
          defaultProvider: await defaultProvider(),
        });
        const parent = [...plan.steps.values()].find((node) => node.kind === "parent");
        const advertisedModel =
          (parent ? options.agentConfigs[parent.id]?.provider : undefined) ?? options.provider;
        return services.start(doc, advertisedModel, (input, signal) =>
          executeService(doc, plan, options.baseConfig, input, signal, hostApi()),
        );
      });
    },
    serviceStop: async (args) => {
      const serviceId = id.parse(args.id ?? args.serviceId);
      return exclusive(`service:${serviceId}`, async () => {
        const doc = await instance(args, "mode2");
        await services.stop(doc.id);
        return services.view(doc);
      });
    },
    run: (args, paseo) => run(args, paseo),
    runResume: (args, paseo) => run(args, paseo, true),
    runStop: stopRun,
    runStatus: async (args, paseo) => {
      const runId = id.parse(args.runId);
      const sessionId = agentId.parse(args.sessionId);
      const state = await runState(runId, sessionId);
      if (state) {
        if (!args.workspaceId || state.workspaceId === args.workspaceId)
          return snapshot(await observeWorkflowAttention(state, paseo));
        throw new WorkbenchError(404, "RUN_NOT_FOUND", "Workflow run not found.");
      }
      const historical = await flowStore.getRun(runId);
      if (historical?.sessionId === sessionId) {
        const workspaceId =
          historical.workspaceId ??
          (args.workspaceId && (await paseo.agents.ref(sessionId).refresh())?.agent?.workspaceId);
        if (!args.workspaceId || workspaceId === args.workspaceId)
          return { ...historical, historical: true };
      }
      throw new WorkbenchError(404, "RUN_NOT_FOUND", "Workflow run not found.");
    },
    runHistory: async (args, paseo) => {
      const flowId = id.parse(args.flowId);
      const sessionId = agentId.parse(args.sessionId);
      const rows = await flowStore.listRuns(flowId, sessionId);
      const ownerWorkspace =
        args.workspaceId && rows.some((row) => !row.workspaceId)
          ? (await paseo.agents.ref(sessionId).refresh())?.agent?.workspaceId
          : undefined;
      const historical = rows
        .filter(
          (row) => !args.workspaceId || (row.workspaceId ?? ownerWorkspace) === args.workspaceId,
        )
        .map((row) => Object.assign({}, row, { historical: true }));
      const recent = (await runtime.store.read()).runs
        .filter(
          (row) =>
            row.flowId === flowId &&
            row.sessionId === sessionId &&
            (!args.workspaceId || row.workspaceId === args.workspaceId),
        )
        .slice(-100)
        .toReversed()
        .map((row) => snapshot(viewRun(row, runtime.runner)));
      return [...recent, ...historical];
    },
    activeRuns: async (args) =>
      (await runtime.store.read()).runs
        .filter(
          (row) =>
            row.flowId &&
            (!args.workspaceId || row.workspaceId === args.workspaceId) &&
            row.sessionId &&
            (row.status === "paused" ||
              row.status === "permission" ||
              (row.status === "running" && runtime.runner.has(row.id))),
        )
        .map(snapshot),
    getInstanceWorkspace: async (args, paseo) => {
      const doc = await instance(args, args.kind === "service" ? "mode2" : "mode1");
      const owner = await session(doc.sessionId, paseo);
      const workspace = (await workspaces(paseo)).find((row) => row.id === owner.workspaceId);
      return { sessionId: owner.id, directory: owner.cwd, workspace, canSwitch: false };
    },
    exportWorkflow: async (args) => ({
      json: await exportWorkflowBundle(
        flowStore,
        agentId.parse(args.sessionId),
        id.parse(args.id ?? args.flowId),
      ),
    }),
    importWorkflow: (args) =>
      runtime.templates.write(() =>
        importWorkflowBundle(flowStore, importedDocument(args, "flow"), {
          conflictMode: conflictMode.parse(args.conflictMode),
        }),
      ),
    exportAgentTemplate: async (args) => ({
      json: await exportAgentTemplate(flowStore, id.parse(args.id)),
    }),
    importAgentTemplate: (args) =>
      importAgentTemplate(flowStore, importedDocument(args, "role"), {
        conflictMode: conflictMode.parse(args.conflictMode),
      }),
    dbTest: async (args, paseo) => {
      const data = asObject(asObject(args.node).data);
      if (data.dbType === "server" || (data.dbKind && data.dbKind !== "sqlite")) {
        throw new WorkbenchError(
          400,
          "UNSUPPORTED_DATABASE",
          "Select a local SQLite database file.",
        );
      }
      if (!text(args.workspaceId) && !text(args.sessionId))
        throw new Error("Choose a Paseo workspace first.");
      const workspace = await workspaceFor(args, paseo);
      if (!workspace) throw new Error("Choose a Paseo workspace first.");
      await readSqlite({
        cwd: workspace.directory,
        path: text(data.localPath),
        query: "SELECT 1",
        parameters: [],
        signal: closed.signal,
      });
      return { ok: true };
    },
    models: async (args, paseo) =>
      workbenchModels(
        await workflowProviderCatalog(paseo, (await workspaceFor(args, paseo, true))?.directory),
      ),
    roleProviderControls: async (args, paseo) => {
      const values = z
        .object({
          provider: z.string().min(1).max(160),
          model: z.string().min(1).max(240),
          modeId: z.string().max(120),
          thinkingOptionId: z.string().max(120),
        })
        .parse(args);
      const workspace = await workspaceFor(args, paseo, true);
      if (!workspace) return { controls: [], options: {} };
      const draft = await paseo.providers.listControls({
        provider: `${values.provider}/${values.model}`,
        modeId: values.modeId || undefined,
        thinkingOptionId: values.thinkingOptionId || undefined,
        cwd: workspace.directory,
      });
      return {
        controls: draft.controls ?? [],
        options: draft.options ?? {},
        error: draft.error ?? null,
      };
    },
    presets: async (args, paseo) => {
      const cwd = (await workspaceFor(args, paseo, true))?.directory;
      const [catalog, profiles] = await Promise.all([
        workflowProviderCatalog(paseo, cwd),
        workbenchProfiles(paseo),
      ]);
      return workbenchProfileOptions(profiles, catalog);
    },
    schedulerTaskPut: async (args, paseo) => {
      const task = asObject(args.task);
      const owner = await session(task.ownerSessionId, paseo);
      const templateId = id.parse(task.workflowTemplateId);
      if ((await runtime.templates.get(templateId))?.mode !== "mode1") {
        throw new WorkbenchError(
          400,
          "SCHEDULE_TEMPLATE_NOT_FOUND",
          "Choose a saved workflow template.",
        );
      }
      if (text(task.workspacePath))
        await workspaceFor({ workspacePath: task.workspacePath! }, paseo);
      if (
        task.condition &&
        typeof task.condition === "object" &&
        !Array.isArray(task.condition) &&
        task.condition.enabled === true
      ) {
        const scriptPath = await conditionPath(task.condition.scriptPath, owner.id, paseo);
        task.condition = { ...task.condition, scriptPath };
      }
      return schedulerEndpoints.handle("schedulerTaskPut", { task });
    },
    workflowTools: () => [...workflowToolNames],
    toolCombos: () => flowStore.listToolCombos(),
    toolComboPut: async (args) => {
      const combo = savedToolGroup.parse(args.combo);
      return flowStore.saveToolCombo({ ...combo, tools: [...new Set(combo.tools)] });
    },
    toolComboDelete: async (args) => ({
      deleted: await flowStore.deleteToolCombo(id.parse(args.id)),
    }),
  };
  for (const [name, handler] of Object.entries(own)) handlers.set(name, handler);

  async function mainConversations(paseo: PaseoApi) {
    const agents = new Map<string, PaseoAgent>();
    let cursor: string | undefined;
    do {
      const page = await paseo.agents.list({
        page: { limit: 200, cursor },
        sort: [{ key: "created_at", direction: "desc" }],
      });
      for (const { agent } of page.entries) {
        if (agent.archivedAt || agent.background || agent.internal) continue;
        if (
          agent.labels[parentLabel] ||
          agent.labels[workflowLabel] ||
          agent.labels[serviceUserLabel]
        )
          continue;
        agents.set(agent.id, agent);
      }
      cursor = page.pageInfo.nextCursor ?? undefined;
    } while (cursor);
    return [...agents.values()];
  }

  server.handle(dshWorkbenchInfo, async (_, { paseo }) => {
    try {
      await connect(paseo);
      const [workspaceRows, agents, projectList] = await Promise.all([
        workspaces(paseo),
        mainConversations(paseo),
        paseo.projects.list(),
      ]);
      const byId = new Map(workspaceRows.map((row) => [row.id, row]));
      const projectIds = new Set(workspaceRows.map(({ projectId }) => projectId));
      const projects = projectList.projects
        .filter(({ projectId }) => projectIds.has(projectId))
        .map(({ projectId, projectDisplayName, projectRootPath }) => ({
          id: projectId,
          title: projectDisplayName,
          directory: projectRootPath,
        }));
      const sessions = agents.flatMap((agent) => {
        const workspace = agent.workspaceId ? byId.get(agent.workspaceId) : undefined;
        if (!workspace) return [];
        workspace.sessionCount++;
        return [
          {
            id: agent.id,
            title: agent.title ?? agent.id,
            workspaceId: workspace.id,
            directory: agent.cwd,
          },
        ];
      });
      return {
        ok: true as const,
        homeDirectory: homedir(),
        projects,
        sessions,
        workspaces: workspaceRows,
      };
    } catch (error) {
      return failure(error);
    }
  });
  server.handle(dshWorkbenchCall, async ({ endpoint, args }, { paseo }) => {
    try {
      await connect(paseo);
      closed.signal.throwIfAborted();
      const handler = handlers.get(endpoint);
      if (!handler)
        throw new WorkbenchError(
          404,
          "UNKNOWN_OPERATION",
          `Paseo does not offer this workflow operation: ${endpoint}`,
        );
      const value = await handler(args, paseo);
      return dshResult.parse({
        ok: true,
        value: value === undefined ? null : JSON.parse(JSON.stringify(value)),
      });
    } catch (error) {
      return failure(error);
    }
  });
  server.handle(dshWorkbenchDebug, async ({ args }, { paseo, signal, push }) => {
    try {
      await connect(paseo);
      const doc = await instance(args, "mode2");
      const prompt = promptInput.trim().min(1).parse(args.prompt);
      await services.debug(doc.id, prompt, AbortSignal.any([signal, closed.signal]), (line) =>
        push({ line }),
      );
    } catch (error) {
      if (!signal.aborted && !closed.signal.aborted) await push(failure(error));
    }
  });
  return {
    defaultProvider,
    agentInstances: {
      async create(blueprint: Template, name: string | undefined, caller: WorkflowCaller) {
        if (blueprint.mode !== "mode1") throw new Error("Choose a manual workflow template.");
        const document = template.parse({
          ...blueprint,
          id: `flow-${randomUUID()}`,
          name: name ?? blueprint.name,
          revision: 0,
          meta: { ...blueprint.meta, sourceTemplateId: blueprint.id },
        });
        compile(document);
        closed.signal.throwIfAborted();
        caller.signal.throwIfAborted();
        return flowStore.saveWorkflow(document, caller.sessionId);
      },
      async run(
        request: { flowId: string; runId?: string; prompt?: string },
        caller: WorkflowCaller,
        paseo: PaseoApi,
      ) {
        await connect(paseo);
        return runInstance({ ...request, sessionId: caller.sessionId }, paseo, {
          caller,
          resumeOnly: request.runId !== undefined,
        });
      },
    },
    async close() {
      closed.abort();
      scheduler.dispose();
      await scheduler.sweeping?.catch(() => {});
      await services.close();
      await ready?.catch(() => {});
      assets.close();
    },
  };
}
