import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { defineAgentTool, type PluginServerContext } from "@getpaseo/plugin/server";
import { z } from "zod";
import {
  id as idSchema,
  patchInput,
  roleConfig,
  template as templateSchema,
  workflowControl,
  workflowDelete,
  workflowImport,
  workflowList,
  workflowNew,
  workflowPatch,
  workflowRead,
  workflowRun,
  workflowSave,
  workflowStart,
  workflowTasks,
  type Node,
  type Run,
  type Template,
} from "./shared/workflows.js";
import {
  describeProgress,
  findProgressRun,
  listWorkflowTasks,
  summarizeRun,
} from "./server/progress.js";
import { workflowProgress } from "./shared/progress.js";
import { registerWorkbench } from "./server/workbench.js";
import { resolveWorkflowAgentConfigs } from "./server/workbench-models.js";
import {
  DEFAULT_CDV_VCS_WORKFLOW_ID,
  DEFAULT_DFT_WORKFLOW_ID,
  DEFAULT_UVM_WAVEFORM_WORKFLOW_ID,
  defaultCdvVcsWorkflowTemplate,
  defaultDftWorkflowTemplate,
  defaultUvmWaveformWorkflowTemplate,
  draft,
  compile,
  issues,
  normalize,
} from "./server/graphs.js";
import { normalizeLegacyNodes } from "./server/graph-core/graph/index.js";
import { applyGraphOps } from "./server/graph-core/tools/wf-graph-patch/apply.js";
import { resetMember, Runner, workflowLabel } from "./server/runner.js";
import { validateDftJobResult } from "./server/dft-job-result.js";
import { verifyUvmWorkflowResult } from "./server/uvm-workflow-results.js";
import { registerTeam, teamLabel } from "./server/team.js";
import { roleToolGroup, savedToolGroup, workflowToolName } from "./shared/tool-groups.js";
import { callerWorkflow, workflowRoleEntries, workflowRunTools } from "./server/workflow-tools.js";
import { readSqlite } from "./server/sqlite.js";
import { standaloneWorkflowTools } from "./server/standalone-tools.js";
import { interruptWorkflowAgent, workflowDataDirectory } from "./server/paseo-host.js";
import type { PaseoApi } from "./server/paseo-types.js";
import { TemplateRepository } from "./server/template-repository.js";
import { WorkflowStore } from "./server/workflow-store.js";

async function workflowToolGroups(
  graphNodes: Iterable<Node>,
  flowStore: TemplateRepository["flowStore"],
) {
  const toolGroups = new Map(
    (await flowStore.listToolCombos()).flatMap((row) => {
      const parsed = savedToolGroup.safeParse(row);
      return parsed.success ? [[parsed.data.id, parsed.data] as const] : [];
    }),
  );
  const groups: Record<string, z.output<typeof roleToolGroup>> = {};
  const nodes: Node[] = [];
  for (const node of graphNodes) {
    if (node.kind !== "parent" && node.kind !== "agent") {
      nodes.push(node);
      continue;
    }
    const preset = typeof node.data.presetId === "string" ? node.data.presetId : "";
    const legacyGroup = toolGroups.get(preset);
    const selected =
      typeof node.data.toolComboId === "string" ? node.data.toolComboId : legacyGroup?.id;
    if (selected) {
      const group = toolGroups.get(selected);
      if (!group)
        throw new Error(
          `Choose an available workflow tool group for ${String(node.data.label || node.id)}.`,
        );
      groups[node.id] = roleToolGroup.parse({
        id: group.id,
        tools: group.tools.filter((name) => workflowToolName.safeParse(name).success),
      });
    }
    nodes.push(legacyGroup ? { ...node, data: { ...node.data, presetId: null } } : node);
  }
  return { groups, nodes };
}

export default function contribute(server: PluginServerContext) {
  const dataDirectory = workflowDataDirectory(server);
  const store = new WorkflowStore(join(dataDirectory, "workflows.json"));
  const templates = new TemplateRepository(join(dataDirectory, "workbench"), store);
  const team = registerTeam(server, dataDirectory);
  const runner = new Runner(store, team, async (run, node, outputs, inputs) => {
    await validateDftJobResult(run, node, outputs, inputs);
    await verifyUvmWorkflowResult(node.data.uvmCheck, run, inputs, outputs ?? {});
  });

  async function read(id: string) {
    await ensureDefaultEdaTemplates();
    const result = await templates.get(id);
    if (!result) throw new Error("Workflow template not found");
    return result;
  }

  async function put(newTemplate: Template) {
    const graph = normalize(newTemplate);
    const problems = issues(graph);
    if (problems.length) throw new Error(problems.join("\n"));
    return templates.save(
      templateSchema.parse({
        ...newTemplate,
        ...graph,
        id: `tpl-${randomUUID()}`,
        revision: 0,
      }),
    );
  }

  async function save(document: Template, validateOnly: boolean) {
    const current = await read(document.id);
    if (current.revision !== document.revision)
      throw new Error("Workflow revision changed. Open the template again.");
    const normalized = {
      ...current,
      ...templateSchema.parse({ ...document, ...normalize(document) }),
    };
    const problems = issues(normalized);
    if (validateOnly || problems.length)
      return { template: normalized, issues: problems, applied: false };
    const saved = await templates.save(normalized, { expectedRevision: document.revision });
    return { template: saved, issues: [], applied: true };
  }

  async function patch(input: z.output<typeof patchInput>) {
    const previous = await read(input.id);
    if (input.action === "read")
      return { template: previous, issues: issues(previous), applied: false };
    if (input.expectedRevision !== previous.revision)
      throw new Error("Supply the current workflow revision");
    const { doc } = applyGraphOps({ doc: previous, ops: input.ops, scope: "template" });
    return save(templateSchema.parse(doc), input.action === "validate");
  }

  let seeding: Promise<void> | undefined;
  function ensureDefaultEdaTemplates() {
    return (seeding ??= seedDefaultEdaTemplates().catch((error: unknown) => {
      seeding = undefined;
      throw error;
    }));
  }
  async function seedDefaultEdaTemplates() {
    const existing = new Map((await templates.list()).map((doc) => [doc.id, doc]));
    const builtIns = [
      {
        id: DEFAULT_DFT_WORKFLOW_ID,
        factory: defaultDftWorkflowTemplate,
        previousName: "DFT 7-Stage EDA Flow (Default)",
        previousDescription:
          "Built-in chip DFT workflow: RTL Read/Link & Synthesis -> Pre-DRC & Scan Insertion -> Post-DRC & ATPG -> Automatic Report Signoff.",
      },
      {
        id: DEFAULT_UVM_WAVEFORM_WORKFLOW_ID,
        factory: defaultUvmWaveformWorkflowTemplate,
        previousName: "UVM Verification & Waveform Debug Flow (Default)",
      },
      {
        id: DEFAULT_CDV_VCS_WORKFLOW_ID,
        factory: defaultCdvVcsWorkflowTemplate,
        previousName: "Coverage-Driven UVM & Checker Witness Flow (Default)",
      },
    ];
    for (const entry of builtIns) {
      const saved = existing.get(entry.id);
      if (
        saved &&
        (saved.revision !== 1 ||
          saved.name !== entry.previousName ||
          (entry.previousDescription && saved.description !== entry.previousDescription))
      )
        continue;
      const preset = entry.factory();
      await templates.save(
        templateSchema.parse({ ...preset, ...normalize(preset), revision: saved?.revision ?? 0 }),
        { expectedRevision: saved?.revision },
      );
    }
  }

  async function list(workspaceId: string, includeProgress = false) {
    await ensureDefaultEdaTemplates();
    const [db, documents] = await Promise.all([store.read(), templates.list()]);
    const summaries = documents.map(({ id, name, description, revision }) => ({
      id,
      name,
      description,
      revision,
    }));
    const runs = db.runs
      .filter((row) => row.workspaceId === workspaceId)
      .slice(-100)
      .toReversed()
      .map((run) => summarizeRun(run, runner.has(run.id), includeProgress));
    return { templates: summaries, runs };
  }

  async function beginGraph(
    blueprint: Template,
    input: {
      workspaceId: string;
      provider?: string;
      profileId?: string;
      defaultProvider?: string;
      prompt: string;
      sessionId?: string;
      parentAgentId?: string;
      flowId?: string;
    },
    paseo: PaseoApi,
  ) {
    const plan = compile(blueprint);
    const workspace = await paseo.workspaces.ref(input.workspaceId).refresh();
    if (!workspace?.workspaceDirectory || workspace.archivingAt)
      throw new Error("Choose an active workspace");
    const parent = input.parentAgentId ?? input.sessionId;
    const owner = parent ? (await paseo.agents.ref(parent).refresh())?.agent : null;
    if (
      parent &&
      (!owner || owner.archivedAt || owner.background || owner.workspaceId !== input.workspaceId)
    )
      throw new Error("Choose an active conversation in this workspace");
    const prepared = await workflowToolGroups(plan.steps.values(), templates.flowStore);
    const resolved = await resolveWorkflowAgentConfigs({
      paseo,
      cwd: workspace.workspaceDirectory,
      nodes: prepared.nodes,
      preferredProvider: input.provider,
      profileId: input.profileId,
      defaultProvider: input.defaultProvider,
      conversation: owner ?? undefined,
    });
    const id = randomUUID();
    const now = new Date().toISOString();
    const run: Run = {
      id,
      workspaceId: input.workspaceId,
      title: blueprint.name,
      cwd: workspace.workspaceDirectory,
      provider: resolved.provider,
      agentConfigs: z.record(idSchema, roleConfig).parse(resolved.agentConfigs),
      coordinatorConfig: roleConfig.parse(resolved.baseConfig),
      toolGroups: prepared.groups,
      prompt: input.prompt,
      template: blueprint,
      status: "running",
      steps: {},
      links: {},
      feedbackNotes: {},
      forced: [],
      retried: {},
      groupAgents: {},
      createdAt: now,
      updatedAt: now,
      teamLeadId: randomUUID(),
      sessionId: input.sessionId,
      parentAgentId: input.parentAgentId,
      flowId: input.flowId,
    };
    await store.change((db) => {
      if (
        db.runs.filter(
          (row) =>
            row.workspaceId === input.workspaceId && row.status === "running" && runner.has(row.id),
        ).length >= 4
      ) {
        throw new Error("This workspace already has four running workflows");
      }
      db.runs.push(run);
    });
    runner.launch(id, paseo);
    return run;
  }

  server.handle(workflowList, ({ workspaceId, includeProgress }) =>
    list(workspaceId, includeProgress),
  );
  server.handle(workflowTasks, async ({ workspaceIds }) => ({
    tasks: listWorkflowTasks((await store.read()).runs, new Set(workspaceIds), (id) =>
      runner.has(id),
    ),
  }));
  server.handle(workflowRead, ({ id }) => read(id));
  server.handle(workflowNew, ({ name }) => put(draft(name)));
  server.handle(workflowImport, ({ document }) => {
    const source = z
      .looseObject({ nodes: z.array(z.unknown()), lines: z.array(z.unknown()) })
      .parse(document);
    source.nodes = normalizeLegacyNodes(source.nodes);
    return put(
      templateSchema.parse({ id: "import", revision: 0, name: "Imported workflow", ...source }),
    );
  });
  server.handle(workflowSave, ({ template }) => save(template, false));
  server.handle(workflowPatch, (input) => patch(input));
  server.handle(workflowDelete, async ({ id, revision }) => {
    await templates.delete(id, revision);
    return { removed: true as const };
  });
  server.handle(workflowStart, async (input, { paseo }) =>
    beginGraph(
      await read(input.id),
      {
        ...input,
        defaultProvider: await workbench.defaultProvider(),
      },
      paseo,
    ),
  );
  server.handle(workflowProgress, async (target, { paseo }) => {
    const run = findProgressRun((await store.read()).runs, target);
    if (run) return describeProgress(run.template, run, runner.has(run.id));
    if (target.runId) return null;
    if (target.flowId && target.sessionId) {
      const owner = await paseo.agents.ref(target.sessionId).refresh();
      if (owner?.agent?.workspaceId !== target.workspaceId) return null;
      await templates.ready();
      const flow = await templates.flowStore.getWorkflow(target.sessionId, target.flowId);
      return flow ? describeProgress(flow) : null;
    }
    if (!target.templateId) return null;
    await ensureDefaultEdaTemplates();
    const template = await templates.get(target.templateId);
    return template ? describeProgress(template) : null;
  });
  server.handle(workflowRun, async ({ id, workspaceId }) => {
    const run = await runner.get(id, workspaceId);
    return run.status === "running" && !runner.has(id)
      ? { ...run, status: "interrupted" as const }
      : run;
  });
  async function control(
    { id, workspaceId, action }: z.output<typeof workflowControl.input>,
    paseo: PaseoApi,
  ) {
    await runner.get(id, workspaceId);
    if (action === "resume" || action === "retry") {
      if (runner.has(id) && (await runner.get(id)).status === "running")
        throw new Error("Workflow is already running");
      await runner.idle(id);
      const resumed = await runner.update(id, (run) => {
        if (["completed", "cancelled"].includes(run.status))
          throw new Error("This workflow has finished");
        if (action === "resume" && run.status === "failed")
          throw new Error("Retry the failed node to continue");
        if (action === "retry") {
          const step = Object.entries(run.steps).find(([, entry]) =>
            ["running", "dispatching", "failed"].includes(entry.status),
          );
          if (!step) throw new Error("No node is available to retry");
          const [key, old] = step;
          if (run.status === "permission")
            throw new Error("Resolve permission in the agent session and resume");
          if (old.agentId) {
            run.steps[key] = {
              status: "pending",
              attempt: old.attempt + 1,
              agentId: old.agentId,
              messageId: randomUUID(),
            };
          } else {
            delete run.steps[key];
            const group = run.groupAgents[key] ?? {};
            for (const member of Object.values(group)) {
              if (member.status !== "complete") resetMember(member);
            }
          }
          const clear = new Set([key]);
          for (const [stepId, item] of Object.entries(run.steps))
            if (item.status === "skipped") {
              clear.add(stepId);
              delete run.steps[stepId];
            }
          for (const connection of compile(run.template).flow)
            if (clear.has(connection.source)) delete run.links[connection.id];
          run.forced.push(key);
        }
        run.status = "running";
      });
      runner.launch(id, paseo);
      return resumed;
    }
    const updated = await runner.update(id, (run) => {
      if (["completed", "cancelled", "failed"].includes(run.status))
        throw new Error("This workflow has finished");
      run.status = action === "pause" ? "paused" : "cancelled";
    });
    if (action === "cancel") {
      await runner.idle(id);
      const agentIds = Object.values(updated.steps)
        .concat(Object.values(updated.groupAgents).flatMap(Object.values))
        .filter((step) => step.status === "running" || step.status === "dispatching")
        .flatMap((step) => step.agentId ?? []);
      const results = await Promise.allSettled(
        agentIds.map(async (agentId) => {
          const handle = paseo.agents.ref(agentId);
          const current = (await handle.refresh())?.agent;
          if (
            current?.activeTurn ||
            current?.status === "running" ||
            current?.attentionReason === "permission"
          )
            await interruptWorkflowAgent(handle);
        }),
      );
      const failures = results.filter((result) => result.status === "rejected");
      if (failures.length)
        return runner.update(id, (run) => {
          run.error = `Could not interrupt ${failures.length} workflow agents`;
        });
    }
    return updated;
  }
  server.handle(workflowControl, (input, { paseo }) => control(input, paseo));
  const workbench = registerWorkbench(server, dataDirectory, {
    store,
    templates,
    runner,
    ensureDefaultEdaTemplates,
    teamGraph: team.graph,
    beginGraph,
    control,
  });

  const runTools = workflowRunTools(runner, control);
  const standaloneTools = standaloneWorkflowTools({
    readTemplate: read,
    saveTemplate: put,
    workbench: workbench.agentInstances,
  });
  const catalog = defineAgentTool({
    name: "wf_org_catalog",
    description: "Read workflow templates or the current workflow run.",
    input: z.object({
      id: idSchema.optional(),
      ids: z.array(idSchema).max(20).optional(),
      templateQuery: z.string().max(200).optional(),
    }),
    async execute(input, context) {
      if (input.ids) {
        const value = await Promise.all(
          input.ids.map(async (id) => {
            if (id !== "instance") return read(id);
            const { run } = await callerWorkflow(runner, context);
            return { id: run.id, status: run.status, template: run.template, steps: run.steps };
          }),
        );
        return { text: JSON.stringify(value), structuredContent: value };
      }
      const value = input.id
        ? await read(input.id)
        : (await list(context.agent.workspaceId ?? "")).templates.filter(
            (item) =>
              !input.templateQuery ||
              item.name.toLowerCase().includes(input.templateQuery.toLowerCase()),
          );
      return { text: JSON.stringify(value), structuredContent: value };
    },
  });
  const graphPatch = defineAgentTool({
    name: "wf_graph_patch",
    description: "Read, validate or apply a revision-checked patch to a workflow template.",
    input: patchInput,
    async execute(input) {
      try {
        const value = await patch(input);
        return { text: JSON.stringify(value), structuredContent: value };
      } catch (error) {
        return { isError: true, text: error instanceof Error ? error.message : String(error) };
      }
    },
  });
  const status = defineAgentTool({
    name: "wf_run_status",
    description: "Read the current workflow's progress, node outputs and agent IDs.",
    input: z.object({}),
    async execute(_, context) {
      try {
        const { run } = await callerWorkflow(runner, context);
        const value = {
          id: run.id,
          status: run.status,
          steps: run.steps,
          groupAgents: run.groupAgents,
        };
        return { text: JSON.stringify(value), structuredContent: value };
      } catch (error) {
        return { isError: true, text: error instanceof Error ? error.message : String(error) };
      }
    },
  });
  const queryDb = defineAgentTool({
    name: "wf_db_query",
    description:
      "Read from a SQLite database connected to this role. Use SELECT or WITH and optional positional parameters.",
    input: z.object({
      databaseId: idSchema,
      query: z.string().min(1).max(16000),
      parameters: z
        .array(z.union([z.string().max(16000), z.number().finite(), z.null()]))
        .max(64)
        .default([]),
    }),
    async execute({ databaseId, query, parameters }, { agent, paseo, signal }) {
      try {
        const snapshot = (await paseo.agents.ref(agent.id).refresh())?.agent;
        const runId = snapshot?.labels[workflowLabel];
        if (!runId || !agent.workspaceId)
          throw new Error("Agent is not assigned to a workflow role");
        const run = await runner.get(runId, agent.workspaceId);
        const direct = Object.entries(run.steps).find(([, step]) => step.agentId === agent.id)?.[0];
        const member = Object.values(run.groupAgents)
          .flatMap(Object.entries)
          .find(([, step]) => step.agentId === agent.id)?.[0];
        const roleId = direct ?? member;
        const plan = compile(run.template);
        const database = plan.steps.get(databaseId);
        if (
          !roleId ||
          !database ||
          !plan.edges.some(
            (line) =>
              line.source === databaseId &&
              line.sourceHandle === "db-out" &&
              line.target === roleId,
          )
        ) {
          throw new Error("Database is not connected to this role");
        }
        if (typeof database.data.localPath !== "string")
          throw new Error("Configure a local database path");
        const result = await readSqlite({
          cwd: run.cwd,
          path: database.data.localPath,
          query,
          parameters,
          signal,
        });
        return { text: JSON.stringify(result), structuredContent: result };
      } catch (error) {
        return { isError: true, text: error instanceof Error ? error.message : String(error) };
      }
    },
  });
  server.addHook("agent.open.before", async ({ request }) => {
    if (request.purpose !== "interactive" || request.background || !request.workspaceId) return;
    if (!request.labels[workflowLabel]) {
      const authoringTools = request.labels["paseo.parent-agent-id"] ? [] : [catalog, graphPatch];
      return { ...request, tools: [...request.tools, ...authoringTools, ...standaloneTools] };
    }
    const run = await runner
      .get(request.labels[workflowLabel], request.workspaceId)
      .catch(() => null);
    if (!run) return;
    const isLead = run.teamLeadId === request.agentId && !request.labels[teamLabel];
    const plan = compile(run.template);
    const parent = isLead && [...plan.steps.values()].find((node) => node.kind === "parent");
    const assigned = workflowRoleEntries(run).find(([, step]) => step.agentId === request.agentId);
    const role = parent ? parent.id : assigned?.[0];
    if (!isLead && !role) return;
    const hasDatabase =
      role && plan.edges.some((line) => line.sourceHandle === "db-out" && line.target === role);
    const group = role && run.toolGroups?.[role];
    const tools = [
      catalog,
      status,
      runTools.wait,
      runTools.counters,
      runTools.message,
      ...(hasDatabase ? [queryDb] : []),
      ...(isLead ? [graphPatch, runTools.resume] : []),
    ];
    const allowed = group ? tools.filter((tool) => group.tools.includes(tool.name)) : tools;
    return { ...request, tools: [...request.tools, ...allowed] };
  });
  return async () => {
    await workbench.close();
    await runner.close();
    await team.close();
  };
}
