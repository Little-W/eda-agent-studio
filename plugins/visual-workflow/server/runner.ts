import { type RoleWorkflow, orderedRolePhases, readRoleWorkflow } from "../shared/role-workflow.js";
import { readPhaseEvidence, runRoleWorkflow } from "./role-execution.js";
import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { workflowCoordinatorItem } from "../shared/progress.js";
import { nodePorts } from "../shared/port-model.js";
import type { Edge, Node, Run, Step } from "../shared/workflows.js";
import { compile, condition, label, type Plan } from "./graphs.js";
import {
  dynamicRole,
  initManaged,
  managedInstructions,
  settleManagedGroups,
} from "./dynamic-team.js";
import type { PaseoAgent, PaseoAgentConfig, PaseoApi, PaseoAgentHandle } from "./paseo-types.js";
import { deliveryId, suspendSessions } from "./run-suspension.js";
import { coordinatorRequestGuidance } from "./coordinator-requests.js";
import type { WorkflowStore } from "./workflow-store.js";
import { teamLabel, workflowLabel, type registerTeam } from "./team.js";
import {
  agentPortOutputs,
  hasNamedPorts,
  inputsFor,
  PortValueError,
  staticPortOutputs,
} from "./typed-ports.js";

type Team = ReturnType<typeof registerTeam>;
export { workflowLabel };

function propagateSkippedSteps(run: Run, plan: Plan) {
  let changed = true;
  while (changed) {
    changed = false;
    for (const key of plan.reachable) {
      if (key === plan.start || run.steps[key] || run.forced.includes(key)) continue;
      const input = plan.forward.filter(
        (edge) => edge.target === key && plan.reachable.has(edge.source),
      );
      if (input.length && input.every((edge) => run.links[edge.id] === false)) {
        run.steps[key] = { status: "skipped", attempt: 1 };
        for (const outgoing of plan.flow.filter((edge) => edge.source === key))
          run.links[outgoing.id] = false;
        changed = true;
      }
    }
  }
}

export function selectStep(run: Run, plan: Plan): Node | null {
  propagateSkippedSteps(run, plan);
  for (const key of plan.reachable) {
    const step = run.steps[key];
    if (step?.status === "running" || step?.status === "dispatching") return plan.steps.get(key)!;
    if (step && step.status !== "pending" && step.status !== "skipped") continue;
    if (
      [...(plan.ports.waits.get(key) ?? [])].some((id) => {
        const status = run.steps[id]?.status;
        return status !== "complete" && status !== "failed" && status !== "skipped";
      })
    )
      continue;
    if (step?.status !== "skipped" && (key === plan.start || run.forced.includes(key)))
      return plan.steps.get(key)!;
    if (step?.status === "skipped") continue;
    const input = plan.forward.filter(
      (edge) => edge.target === key && plan.reachable.has(edge.source),
    );
    if (
      input.some((edge) => run.links[edge.id] === true) &&
      input.every((edge) => run.links[edge.id] !== undefined)
    ) {
      return plan.steps.get(key)!;
    }
  }
  return null;
}

function reachable(edges: Edge[], id: string, backward: boolean) {
  const seen = new Set([id]),
    queue = [id];
  for (const key of queue) {
    for (const edge of edges) {
      if ((backward ? edge.target : edge.source) !== key) continue;
      const target = backward ? edge.source : edge.target;
      if (!seen.has(target)) {
        seen.add(target);
        queue.push(target);
      }
    }
  }
  return seen;
}

type PortValues = NonNullable<Step["outputs"]>;

interface NodeResult {
  passed: boolean;
  output: string;
  inputs?: PortValues;
  outputs?: PortValues;
  error?: string;
}

export type ValidateAgentOutput = (
  run: Run,
  node: Node,
  outputs: PortValues | undefined,
  inputs: PortValues,
) => Promise<void>;

function saveResult(step: Step, result: NodeResult) {
  step.status = result.passed ? "complete" : "failed";
  step.output = result.output.slice(0, 32000);
  step.inputs = result.inputs && Object.keys(result.inputs).length ? result.inputs : undefined;
  step.outputs = result.outputs;
  step.error = result.error;
}

function resetRetryPath(run: Run, plan: Plan, retry: Edge, output: string) {
  const predecessors = reachable(plan.forward, retry.source, true);
  const reset = new Set(
    [...reachable(plan.forward, retry.target, false)].filter((key) => predecessors.has(key)),
  );
  run.forced.push(retry.target);
  run.feedbackNotes[retry.target] = output;
  for (const key of reset) {
    const old = run.steps[key];
    if (old?.agentId)
      run.steps[key] = {
        status: "pending",
        agentId: old.agentId,
        attempt: old.attempt + 1,
        messageId: randomUUID(),
      };
    else {
      delete run.steps[key];
      for (const member of Object.values(run.groupAgents[key] ?? {})) resetMember(member);
    }
  }
  // The next attempt can select a different branch.
  for (const [key, value] of Object.entries(run.steps))
    if (value.status === "skipped") {
      delete run.steps[key];
      reset.add(key);
    }
  for (const edge of plan.flow) if (reset.has(edge.source)) delete run.links[edge.id];
}

function retryNode(run: Run, plan: Plan, node: Node, retry: Edge, step: Step) {
  const count = run.retried[retry.id] ?? 0;
  const configured = plan.steps.get(retry.target)?.data.retryLimit;
  const limit = typeof configured === "number" ? Math.min(25, Math.floor(configured)) : 3;
  if (count >= limit) {
    run.status = "failed";
    run.error = `Review retry limit reached at ${label(node)}`;
    return;
  }
  if (hasNamedPorts(retry)) {
    const value =
      step.outputs && Object.hasOwn(step.outputs, retry.sourcePort)
        ? step.outputs[retry.sourcePort]
        : undefined;
    if (value === undefined) {
      run.status = "failed";
      run.error = step.error ?? `Edge ${retry.id} has no validated output "${retry.sourcePort}".`;
      return;
    }
    (run.feedbackPorts ??= {})[retry.id] = value;
  }
  run.retried[retry.id] = count + 1;
  resetRetryPath(run, plan, retry, step.output ?? "");
}

function passedGate(node: Node, output: string) {
  return node.data.requireExplicitPass !== true || /^\s*(?:\*\*)?PASS\b/i.test(output);
}

export function settleNode(
  run: Run,
  plan: Plan,
  node: Node,
  passed: boolean,
  output: string,
  data?: Pick<NodeResult, "inputs" | "outputs" | "error">,
) {
  const step = run.steps[node.id]!;
  let error = data?.error;
  if (passed && !passedGate(node, output)) {
    passed = false;
    error = `No PASS result was reported for ${label(node)}`;
  }
  saveResult(step, { passed, output, ...data, error });
  run.forced = run.forced.filter((id) => id !== node.id);
  for (const edge of plan.ports.incoming.get(node.id) ?? []) {
    if (run.feedbackPorts) delete run.feedbackPorts[edge.id];
  }
  const outgoing = plan.flow.filter((edge) => edge.source === node.id);
  for (const edge of outgoing) run.links[edge.id] = condition(edge, passed, step.output ?? "");
  const retry = outgoing.find((edge) => plan.feedback.has(edge.id) && run.links[edge.id]);
  if (retry) {
    retryNode(run, plan, node, retry, step);
  } else if (!passed && !outgoing.some((edge) => run.links[edge.id])) {
    run.status = "failed";
    run.error = step.error ?? `Node ${label(node)} did not pass`;
  }
}

export function completedRolePhases(step: Step): Step["roleWork"] {
  if (!step.roleWork?.phaseId || step.roleWork.phases[step.roleWork.phaseId]?.status !== "failed")
    return undefined;
  return {
    phases: Object.fromEntries(
      Object.entries(step.roleWork.phases).filter(([, phase]) => phase.status === "complete"),
    ),
  };
}

export function resetMember(step: Step, retainCompletedPhases = false) {
  step.status = "dispatching";
  step.attempt++;
  step.messageId = randomUUID();
  delete step.continuations;
  delete step.dispatched;
  delete step.output;
  delete step.inputs;
  delete step.outputs;
  delete step.error;
  step.roleWork = retainCompletedPhases ? completedRolePhases(step) : undefined;
}

function outcome(text: string) {
  return !/^\s*(?:\*\*)?FAIL\b/i.test(text);
}

export function workflowAgentConfig(run: Run, node?: Node, coordinator = false): PaseoAgentConfig {
  const provider = typeof node?.data.provider === "string" ? node.data.provider : "";
  const model = typeof node?.data.model === "string" ? node.data.model : "";
  const config = (node && run.agentConfigs?.[node.id]) ??
    (coordinator ? run.coordinatorConfig : undefined) ?? {
      ...(run.managed ? run.coordinatorConfig : undefined),
      provider: provider && model ? `${provider}/${model}` : run.provider,
      systemPrompt:
        typeof node?.data.systemPrompt === "string" ? node.data.systemPrompt : undefined,
      thinkingOptionId: typeof node?.data.thinking === "string" ? node.data.thinking : undefined,
    };
  return run.codexModeId && config.provider.startsWith("codex/")
    ? { ...config, modeId: run.codexModeId }
    : config;
}

function legacyContext(run: Run, plan: Plan, node: Node, stage: Node) {
  const parts: string[] = [];
  for (const connection of plan.edges.filter(
    (edge) => !hasNamedPorts(edge) && (edge.target === node.id || edge.target === stage.id),
  )) {
    const source = plan.steps.get(connection.source);
    if (!source || (connection.sourceHandle !== "ctx-out" && run.links[connection.id] !== true))
      continue;
    const context =
      run.steps[source.id]?.output ||
      source.data.content ||
      source.data.path ||
      source.data.systemPrompt;
    if (typeof context === "string" && context.trim())
      parts.push(`${label(source)}\n${context.slice(0, 16000)}`);
  }
  return parts;
}

function buildPrompt(
  run: Run,
  plan: Plan,
  node: Node,
  stage: Node,
  inputs: PortValues,
  failure?: string,
) {
  const assignment = run.managed ? managedInstructions(run, plan, node, stage) : "";
  const parts = [run.prompt];
  if (assignment) parts.push(assignment);
  if (typeof stage.data.content === "string" && stage.data.content.trim())
    parts.push(stage.data.content);
  if (node.id !== stage.id && typeof stage.data.collabPrompt === "string")
    parts.push(stage.data.collabPrompt);
  parts.push(...legacyContext(run, plan, node, stage));
  if (failure) parts.push(`Previous review\n${failure.slice(0, 16000)}`);
  if (typeof node.data.inputSchema === "string" && node.data.inputSchema.trim())
    parts.push(`Expected input\n${node.data.inputSchema}`);
  if (typeof node.data.outputSchema === "string" && node.data.outputSchema.trim())
    parts.push(`Expected output\n${node.data.outputSchema}`);
  if (Object.keys(inputs).length) parts.push(`Workflow inputs (JSON)\n${JSON.stringify(inputs)}`);
  const sources = plan.edges
    .filter((line) => line.sourceHandle === "db-out" && line.target === node.id)
    .map((line) => ({ id: line.source, label: plan.steps.get(line.source)?.data.label }));
  if (sources.length)
    parts.push(
      `Use wf_db_query with a connected database ID for read-only SQL: ${JSON.stringify(sources)}`,
    );
  const reportsOutcome =
    Boolean(run.managed) ||
    stage.data.requireExplicitPass === true ||
    plan.flow.some(
      (edge) =>
        edge.source === stage.id &&
        (edge.condition?.type === "pass" || edge.condition?.type === "fail"),
    );
  const outputs = nodePorts(node, "outputs");
  if (outputs.length) {
    const format = reportsOutcome ? " Put PASS or FAIL on a separate line before the JSON." : "";
    parts.push(
      `Return a JSON object with these output names and types: ${JSON.stringify(outputs)}.${format}`,
    );
  } else if (reportsOutcome) {
    parts.push(
      run.managed
        ? "Start the final response with PASS (or GO when the role explicitly uses GO), or FAIL/BLOCKED if requirements were not met. Report the actual artifacts and tool results."
        : "Begin the final response with PASS or FAIL, then explain the outcome.",
    );
  }
  const prompt = parts.join("\n\n");
  if (Object.keys(inputs).length || outputs.length) {
    if (prompt.length > 100000)
      throw new PortValueError("The workflow prompt with typed ports exceeds 100000 characters.");
    return prompt;
  }
  return prompt.slice(0, 100000);
}

interface ManagedJob {
  nodeId: string;
  step: Step;
  groupId?: string;
}

function* pendingManagedJobs(run: Run, plan: Plan): Generator<ManagedJob> {
  const active = (step: Step) => step.status === "dispatching" || step.status === "running";
  for (const [nodeId, step] of Object.entries(run.steps)) {
    if (plan.steps.get(nodeId)?.kind === "agent" && active(step)) yield { nodeId, step };
  }
  for (const [groupId, group] of Object.entries(run.groupAgents)) {
    for (const [nodeId, step] of Object.entries(group)) {
      if (active(step)) yield { nodeId, step, groupId };
    }
  }
}

function leaderPrompt(run: Run, plan: Plan) {
  const root = [...plan.steps.values()].find((node) => node.kind === "parent");
  const origin = root ? legacyContext(run, plan, root, root).join("\n\n") : "";
  const workflow = root && readRoleWorkflow(root);
  const reviews = workflow
    ? [
        "Coordinator checklist from your workflow subgraph. Use the steps relevant to the current run state. Apply the graph's review and scheduling tools for decisions and dispatch. Do not execute worker phases or run this checklist as a separate assignment.",
        ...orderedRolePhases(workflow).map(({ title, goal, todos }) =>
          [title, goal, ...todos.map((item) => `- ${item.title}`)].join("\n"),
        ),
      ].join("\n\n")
    : "";
  return [
    coordinatorRequestGuidance,
    run.prompt,
    origin,
    reviews,
    'You are the Leader and own this workflow\'s scheduling. Call wf_org_catalog with ids:["instance"] and wf_run_status for the original node IDs, review connections and current state. Do not create agents directly.',
    "Mark an explicit content branch with wf_decide before using it. Dispatch role nodes or a two-person review team with wf_run_node. Use wf_wait_agent to read results. For your own review/proxy nodes, call wf_record_review instead of starting another agent.",
    "Declare the exact module list using wf_plan_group after the upstream review. Register each module with wf_add_team_member and pass its returned nodeId to wf_run_node. Once a module's design passes, dispatch only its matching independent verification assignment without waiting for unrelated modules. Accept the two results with wf_accept_module. Keep the declared teams and module slots; do not bypass them. Use retry:true for a failed member. To follow a group failure or review return, call wf_fail_group where appropriate, record the review and branch, then reopen the affected modules with wf_plan_group.",
    "Use wf_pause_at_node for the graph's human decision node when required. Use wf_finish only after an approved end connection is ready. If this is a resumed run, read current statuses and reuse existing node IDs. If your existing Goal for this workflow is paused, resume it with paseo.goal_manager.",
  ]
    .filter(Boolean)
    .join("\n\n")
    .slice(0, 100000);
}

export class Runner {
  private readonly tasks = new Map<string, Promise<void>>();
  private readonly controls = new Map<string, Promise<void>>();
  private closed = false;
  constructor(
    private readonly store: WorkflowStore,
    private readonly team: Team,
    private readonly validateAgentOutput?: ValidateAgentOutput,
  ) {}

  async get(id: string, workspaceId?: string) {
    const run = (await this.store.read()).runs.find((row) => row.id === id);
    if (!run || (workspaceId && run.workspaceId !== workspaceId))
      throw new Error("Workflow run not found in this workspace");
    return run;
  }

  update(id: string, change: (run: Run) => void) {
    return this.store.change((db) => {
      const run = db.runs.find((row) => row.id === id);
      if (!run) throw new Error("Workflow run not found");
      change(run);
      run.updatedAt = new Date().toISOString();
      return run;
    });
  }

  launch(id: string, paseo: PaseoApi) {
    if (this.closed || this.tasks.has(id)) return;
    const task = this.execute(id, paseo)
      .catch(async (error) => {
        await this.update(id, (run) => {
          if (run.status !== "running") return;
          run.status = "interrupted";
          run.error = error instanceof Error ? error.message : String(error);
        });
      })
      .catch((error) => {
        console.error("Could not save workflow run status", error);
      })
      .finally(() => {
        this.tasks.delete(id);
      });
    this.tasks.set(id, task);
  }

  has(id: string) {
    return this.tasks.has(id);
  }
  async idle(id: string) {
    await this.tasks.get(id);
  }
  async lifecycle<T>(id: string, change: () => Promise<T>): Promise<T> {
    const operation = (this.controls.get(id) ?? Promise.resolve()).then(change);
    const tail = operation.then(
      () => undefined,
      () => undefined,
    );
    this.controls.set(id, tail);
    try {
      return await operation;
    } finally {
      if (this.controls.get(id) === tail) this.controls.delete(id);
    }
  }

  async stopSessions(id: string, paseo: PaseoApi) {
    await this.idle(id);
    const run = await this.get(id);
    if (run.status !== "paused" && run.status !== "cancelled") return run;
    const failed = await suspendSessions(run, paseo, (apply) => this.update(id, apply));
    if (failed.length) {
      const error = `Could not stop ${failed.length} workflow session(s).`;
      await this.update(id, (current) => {
        current.error = error;
      });
      throw new Error(error);
    }
    if (run.error?.startsWith("Could not stop ")) {
      return this.update(id, (current) => {
        delete current.error;
      });
    }
    return this.get(id);
  }

  deferPause(id: string, paseo: PaseoApi) {
    void this.lifecycle(id, async () => {
      await delay(0);
      return this.stopSessions(id, paseo);
    }).catch((error: unknown) => console.warn("Could not pause workflow sessions", error));
  }

  async close() {
    this.closed = true;
    await Promise.allSettled([...this.tasks.values(), ...this.controls.values()]);
  }

  private async ensureLead(run: Run, plan: Plan, paseo: PaseoApi) {
    if (!run.teamLeadId) return;
    const id = run.teamLeadId;
    const parentNode = [...plan.steps.values()].find((node) => node.kind === "parent");
    const parentId = run.parentAgentId ?? run.sessionId;
    const coordinatorConfig = workflowAgentConfig(run, parentNode, true);
    await this.team.createLead(id, run.workspaceId);
    const existing = (await paseo.agents.ref(id).refresh())?.agent;
    if (existing) {
      if (
        existing.workspaceId !== run.workspaceId ||
        existing.labels[workflowLabel] !== run.id ||
        existing.archivedAt
      ) {
        throw new Error("The workflow coordinator is unavailable in this workspace");
      }
      return;
    }
    if (parentId) {
      const session = (await paseo.agents.ref(parentId).refresh())?.agent;
      if (session?.workspaceId !== run.workspaceId || session.archivedAt || session.background) {
        throw new Error("The workflow conversation is unavailable in this workspace");
      }
    }
    const coordinator = await paseo.workspaces.ref(run.workspaceId).agents.create({
      agentId: id,
      idempotencyKey: id,
      title: `${run.title} · ${parentNode ? label(parentNode) : "Coordinator"}`,
      parent: parentId,
      config: coordinatorConfig,
      labels: { [workflowLabel]: run.id },
    });
    if (parentNode) return;
    try {
      await coordinator.timeline.append({
        type: "plugin",
        id: run.id,
        kind: workflowCoordinatorItem.kind,
        version: workflowCoordinatorItem.version,
        data: { runId: run.id, workspaceId: run.workspaceId },
      });
    } catch (error) {
      console.warn("Could not display the workflow summary on the coordinator timeline", error);
    }
  }

  private async observe(
    handle: PaseoAgentHandle,
    runId: string,
    phase?: { pulse(): Promise<void>; hasUnmarkedGoal(): Promise<boolean> },
  ) {
    let idleSince: number | undefined;
    while (!this.closed && (await this.get(runId)).status === "running") {
      const result = await handle.waitForFinish(2200);
      if (this.closed || (await this.get(runId)).status !== "running") return null;
      if (result.status === "permission") {
        await delay(600);
        continue;
      }
      if (phase && (result.status === "timeout" || result.status === "idle"))
        await phase
          .pulse()
          .catch((error) => console.warn("Could not refresh workflow phase progress", error));
      if (result.status === "timeout") {
        idleSince = undefined;
        continue;
      }
      if (result.status !== "idle" || !phase || !(await phase.hasUnmarkedGoal())) return result;
      // A native Goal can continue the same phase autonomously after an idle turn boundary.
      idleSince ??= Date.now();
      if (Date.now() - idleSince > 30000) return result;
      await delay(850);
    }
    return null;
  }

  private async role(
    run: Run,
    plan: Plan,
    node: Node,
    stage: Node,
    paseo: PaseoApi,
    previous: Step,
    inputs: PortValues,
    change: (mutate: (step: Step) => void) => Promise<Run>,
    override?: { prompt: string; pulse(): Promise<void>; hasUnmarkedGoal(): Promise<boolean> },
  ) {
    const messageId = deliveryId(previous);
    if (!previous.agentId || !messageId)
      throw new Error("Role dispatch has no saved agent or message ID");
    const agentId = previous.agentId;
    let handle = paseo.agents.ref(agentId);
    const candidate = await handle.refresh();
    const actual = candidate?.agent;
    const coordinator = node.kind === "parent" && agentId === run.teamLeadId;
    if (coordinator && !actual) throw new Error("The workflow coordinator is unavailable");
    if (
      actual &&
      (actual.labels[workflowLabel] !== run.id ||
        actual.workspaceId !== run.workspaceId ||
        actual.archivedAt)
    ) {
      throw new Error("The saved agent no longer belongs to this workflow");
    }
    if (!previous.dispatched) {
      const review = Object.values(run.steps).findLast((step) => step.status === "failed")?.output;
      const original =
        override?.prompt ??
        buildPrompt(
          run,
          plan,
          node,
          stage,
          inputs,
          run.feedbackNotes[stage.id] ?? review ?? run.error,
        );
      const prompt =
        !override && previous.continuations?.length
          ? `Continue this workflow assignment in the same conversation. Preserve completed work, verify the last action if it was interrupted, and carry out the remaining requirements. If the Goal for this assignment is paused, resume it with paseo.goal_manager.\n\n${original}`
          : original;
      if ((await this.get(run.id)).status !== "running" || this.closed) return null;
      if (!actual) {
        const create = () =>
          paseo.workspaces.ref(run.workspaceId).agents.create({
            agentId,
            idempotencyKey: agentId,
            title: `${run.title} · ${label(node)}`,
            parent: run.teamLeadId,
            config: workflowAgentConfig(run, node),
            labels: {
              [workflowLabel]: run.id,
              ...(run.teamLeadId ? { [teamLabel]: run.teamLeadId } : {}),
            },
            prompt,
            clientMessageId: messageId,
          });
        handle = run.teamLeadId
          ? await this.team.provisionMember(run.teamLeadId, agentId, label(node), create)
          : await create();
      } else if (
        !(await this.sendRoleAssignment(
          run.id,
          handle,
          actual,
          prompt,
          messageId,
          Boolean(previous.continuations?.length),
        ))
      ) {
        return null;
      }
      await change((step) => {
        step.dispatched = true;
        step.status = "running";
      });
    }
    return this.observe(handle, run.id, override);
  }

  private async sendRoleAssignment(
    runId: string,
    handle: PaseoAgentHandle,
    agent: PaseoAgent,
    prompt: string,
    messageId: string,
    continuation: boolean,
  ) {
    const timeline = await handle.timeline.refetch({
      direction: "tail",
      limit: 40,
      wholeTurns: true,
    });
    if (
      timeline.entries.some(
        ({ item }) =>
          item.type === "user_message" &&
          (item.messageId === messageId || item.clientMessageId === messageId),
      )
    )
      return true;
    if (continuation && (agent.status === "running" || agent.activeTurn))
      throw new Error("The previous role turn is still running");
    if ((await this.get(runId)).status !== "running" || this.closed) return false;
    await handle.send(prompt, { messageId, activeTurnBehavior: continuation ? "steer" : "queue" });
    return true;
  }

  private async configuredRoleResult(
    run: Run,
    plan: Plan,
    node: Node,
    stage: Node,
    paseo: PaseoApi,
    previous: Step,
    inputs: PortValues,
    change: (mutate: (step: Step) => void) => Promise<Run>,
    workflow: RoleWorkflow,
  ) {
    const handle = paseo.agents.ref(previous.agentId!);
    const base = buildPrompt(
      run,
      plan,
      node,
      stage,
      inputs,
      run.feedbackNotes[stage.id] ?? run.error,
    );
    const get = async () => {
      const saved = await this.get(run.id, run.workspaceId);
      return node.id === stage.id ? saved.steps[stage.id]! : saved.groupAgents[stage.id]![node.id]!;
    };
    return runRoleWorkflow(workflow, base, {
      get,
      update: change,
      dispatch: (phase, prompt, pulse) =>
        this.role(
          run,
          plan,
          node,
          stage,
          paseo,
          { ...previous, ...phase, continuations: phase.continuations },
          inputs,
          (mutate) =>
            change((step) => {
              const entry = step.roleWork?.phases[step.roleWork.phaseId ?? ""];
              if (!entry || entry.messageId !== phase.messageId)
                throw new Error("Active role phase changed during dispatch.");
              const edited: Step = { ...step, ...entry };
              mutate(edited);
              entry.status = "running";
              entry.dispatched = edited.dispatched;
            }),
          {
            prompt,
            pulse,
            hasUnmarkedGoal: async () => {
              const work = (await get()).roleWork;
              const current = work?.phases[work.phaseId ?? ""];
              return Boolean(current?.goal && !current.marker);
            },
          },
        ),
      evidence: async (phase, messageId) =>
        readPhaseEvidence(
          handle,
          phase,
          messageId,
          (await get()).roleWork?.phases[phase.id]?.continuations,
        ),
    });
  }

  private async agentResult(
    run: Run,
    plan: Plan,
    node: Node,
    stage: Node,
    paseo: PaseoApi,
    previous: Step,
    inputs: PortValues,
    change: (mutate: (step: Step) => void) => Promise<Run>,
  ): Promise<NodeResult | null> {
    const workflow = readRoleWorkflow(node);
    const execution = workflow
      ? await this.configuredRoleResult(
          run,
          plan,
          node,
          stage,
          paseo,
          previous,
          inputs,
          change,
          workflow,
        )
      : { turn: await this.role(run, plan, node, stage, paseo, previous, inputs, change) };
    if ("failure" in execution && execution.failure)
      return { passed: false, output: execution.failure, inputs, error: execution.failure };
    const result = execution.turn;
    if (!result) return null;
    if (result.status === "permission") {
      await this.update(run.id, (saved) => {
        if (saved.status === "running") saved.status = "permission";
      });
      return null;
    }
    const output = result.lastMessage ?? result.error ?? "";
    if (result.status !== "idle")
      return { passed: false, output, inputs, error: result.error ?? undefined };
    const passed = run.managed
      ? /^\s*(?:---\s*)?(?:\*\*)?(?:PASS|GO)\b/i.test(output)
      : outcome(output);
    if (passed && !passedGate(node, output)) {
      return {
        passed: false,
        output,
        inputs,
        error: `No PASS result was reported for ${label(node)}`,
      };
    }
    let outputs: PortValues | undefined;
    try {
      outputs = agentPortOutputs(node, output);
      if (passed) await this.validateAgentOutput?.(run, node, outputs, inputs);
    } catch (error) {
      return {
        passed: false,
        output,
        inputs,
        error: error instanceof Error ? error.message : String(error),
      };
    }
    return {
      passed,
      output,
      inputs,
      outputs,
      error: passed ? undefined : "The role did not report a passing result.",
    };
  }

  private async groupResult(
    run: Run,
    plan: Plan,
    node: Node,
    paseo: PaseoApi,
    inputs: PortValues,
  ): Promise<NodeResult | null> {
    const results = await Promise.allSettled(
      Object.entries(run.groupAgents[node.id]!).map(async ([roleId, member]) => {
        if (member.status === "complete" || member.status === "failed") return member;
        const role = plan.steps.get(roleId);
        if (!role) throw new Error(`Unknown group member ${roleId}`);
        const changeMember = (change: (step: Step) => void) =>
          this.update(run.id, (saved) => change(saved.groupAgents[node.id]![roleId]!));
        let result: NodeResult | null;
        try {
          const roleInputs = inputsFor(run, plan.steps, plan.ports, role.id, inputs);
          result = await this.agentResult(
            run,
            plan,
            role,
            node,
            paseo,
            member,
            roleInputs,
            changeMember,
          );
        } catch (error) {
          if (!(error instanceof PortValueError)) throw error;
          result = { passed: false, output: "", error: error.message };
        }
        if (!result) return null;
        const saved = await changeMember((entry) => saveResult(entry, result));
        return saved.groupAgents[node.id]![roleId]!;
      }),
    );
    const rejected = results.find((result) => result.status === "rejected");
    if (rejected?.status === "rejected") throw rejected.reason;
    const members = results.flatMap((result) =>
      result.status === "fulfilled" && result.value ? [result.value] : [],
    );
    if (members.length !== results.length) return null;
    const output = members.map((member) => member.output ?? "").join("\n\n");
    const failure = members.find((member) => member.status !== "complete");
    if (failure) return { passed: false, output, inputs, error: failure.error };
    return {
      passed: true,
      output,
      inputs,
      outputs: staticPortOutputs(
        node,
        inputs,
        node.data.content,
        members.flatMap((member) => (member.outputs ? [member.outputs] : [])),
      ),
    };
  }

  private async stepResult(run: Run, plan: Plan, node: Node, paseo: PaseoApi) {
    try {
      const inputs = inputsFor(run, plan.steps, plan.ports, node.id);
      if (node.kind === "agent" || node.kind === "parent") {
        return await this.agentResult(
          run,
          plan,
          node,
          node,
          paseo,
          run.steps[node.id]!,
          inputs,
          (change) => this.update(run.id, (saved) => change(saved.steps[node.id]!)),
        );
      }
      if (node.kind === "group") return await this.groupResult(run, plan, node, paseo, inputs);
      const content = node.kind === "start" ? run.prompt : node.data.content;
      return {
        passed: true,
        output: typeof node.data.content === "string" ? node.data.content : "",
        inputs,
        outputs: staticPortOutputs(node, inputs, content),
      };
    } catch (error) {
      if (!(error instanceof PortValueError)) throw error;
      return { passed: false, output: "", error: error.message };
    }
  }

  private async notifyLead(run: Run, plan: Plan, paseo: PaseoApi) {
    if (!run.teamLeadId || !run.managed || run.managed.leadDispatched) return;
    const handle = paseo.agents.ref(run.teamLeadId);
    const actual = (await handle.refresh())?.agent;
    if (!actual || actual.status === "running" || actual.activeTurn) return;
    const messageId = run.managed.leadMessageId;
    const { entries } = await handle.timeline.refetch({
      direction: "tail",
      limit: 40,
      wholeTurns: true,
    });
    const present = entries.some(
      ({ item }) =>
        item.type === "user_message" &&
        (item.messageId === messageId || item.clientMessageId === messageId),
    );
    if ((await this.get(run.id)).status !== "running" || this.closed) return;
    if (!present)
      await handle.send(leaderPrompt(run, plan), { messageId, activeTurnBehavior: "queue" });
    await this.update(run.id, (saved) => {
      if (saved.managed?.leadMessageId === messageId) saved.managed.leadDispatched = true;
    });
  }

  private async executeManagedRole(
    run: Run,
    plan: Plan,
    nodeId: string,
    previous: Step,
    paseo: PaseoApi,
    groupId?: string,
  ) {
    const role = dynamicRole(run, plan, nodeId) ?? plan.steps.get(nodeId);
    const stage = groupId ? plan.steps.get(groupId) : role;
    if (!role || !stage) throw new Error(`Unknown workflow assignment "${nodeId}".`);
    const change = (mutate: (step: Step) => void) =>
      this.update(run.id, (saved) => {
        const step = groupId ? saved.groupAgents[groupId]?.[nodeId] : saved.steps[nodeId];
        if (!step || step.messageId !== previous.messageId)
          throw new Error("This assignment has changed.");
        mutate(step);
        settleManagedGroups(saved, plan);
      });
    let result: NodeResult | null;
    try {
      const parentInputs = groupId ? inputsFor(run, plan.steps, plan.ports, groupId) : undefined;
      const inputs = inputsFor(run, plan.steps, plan.ports, nodeId, parentInputs);
      result = await this.agentResult(run, plan, role, stage, paseo, previous, inputs, change);
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      result = { passed: false, output: reason, error: reason };
    }
    if (result && !this.closed && (await this.get(run.id)).status === "running")
      await change((step) => saveResult(step, result));
  }

  private async runManaged(first: Run, plan: Plan, paseo: PaseoApi) {
    const running = new Map<string, Promise<void>>();
    try {
      while (!this.closed) {
        const run = await this.get(first.id);
        if (run.status !== "running") return;
        await this.notifyLead(run, plan, paseo);
        for (const { nodeId, step, groupId } of pendingManagedJobs(run, plan)) {
          if (running.has(nodeId)) continue;
          const task = this.executeManagedRole(run, plan, nodeId, step, paseo, groupId)
            .catch((error) => console.warn("Could not finish the workflow assignment", error))
            .finally(() => running.delete(nodeId));
          running.set(nodeId, task);
        }
        await delay(200);
      }
    } finally {
      await Promise.allSettled(running.values());
    }
  }

  private async execute(id: string, paseo: PaseoApi) {
    let current = await this.get(id);
    const workspace = await paseo.workspaces.ref(current.workspaceId).refresh();
    if (!workspace || workspace.workspaceDirectory !== current.cwd || workspace.archivingAt) {
      throw new Error("The workflow workspace is unavailable or its directory changed");
    }
    const plan = compile(current.template);
    if (plan.managed) current = await this.update(id, (run) => initManaged(run, plan));
    await this.ensureLead(current, plan, paseo);
    if (plan.managed) return this.runManaged(current, plan, paseo);
    while (!this.closed && current.status === "running") {
      const selection: { active?: Node } = {};
      current = await this.update(id, (run) => {
        if (run.status !== "running") return;
        const node = selectStep(run, plan);
        if (!node) {
          run.status = plan.ends.some((end) => run.steps[end.id]?.status === "complete")
            ? "completed"
            : "failed";
          if (run.status === "failed") run.error = "No selected branch reached an end node";
          else delete run.error;
          return;
        }
        selection.active = node;
        if (node.kind === "pause" && !run.steps[node.id]) {
          run.steps[node.id] = { status: "running", attempt: 1 };
          run.status = "paused";
          return;
        }
        if (run.steps[node.id]?.status === "pending") run.steps[node.id]!.status = "dispatching";
        if (!run.steps[node.id]) {
          run.steps[node.id] = ["agent", "parent"].includes(node.kind)
            ? {
                status: "dispatching",
                attempt: 1,
                agentId: (node.kind === "parent" ? run.teamLeadId : undefined) ?? randomUUID(),
                messageId: randomUUID(),
              }
            : { status: "running", attempt: 1 };
        }
        if (node.kind === "group" && !run.groupAgents[node.id]) {
          run.groupAgents[node.id] = Object.fromEntries(
            (node.data.memberIds as string[]).map((memberId) => [
              memberId,
              {
                status: "dispatching" as const,
                attempt: 1,
                agentId:
                  (plan.steps.get(memberId)?.kind === "parent" ? run.teamLeadId : undefined) ??
                  randomUUID(),
                messageId: randomUUID(),
              },
            ]),
          );
        }
      });
      const node = selection.active;
      if (current.status !== "running" || !node) return;
      const result = await this.stepResult(current, plan, node, paseo);
      if (!result) return;
      current = await this.update(id, (run) => {
        if (run.status === "running")
          settleNode(run, plan, node, result.passed, result.output, result);
      });
    }
  }
}
