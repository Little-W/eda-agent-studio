import { randomUUID } from "node:crypto";
import { workflowCoordinatorItem } from "../shared/progress.js";
import { nodePorts } from "../shared/port-model.js";
import type { Edge, Node, Run, Step } from "../shared/workflows.js";
import { compile, condition, label, type Plan } from "./graphs.js";
import type { PaseoAgentConfig, PaseoApi, PaseoAgentHandle } from "./paseo-types.js";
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

export function resetMember(step: Step) {
  step.status = "dispatching";
  step.attempt++;
  step.messageId = randomUUID();
  delete step.dispatched;
  delete step.output;
  delete step.inputs;
  delete step.outputs;
  delete step.error;
}

function outcome(text: string) {
  return !/^\s*(?:\*\*)?FAIL\b/i.test(text);
}

function agentConfig(run: Run, node?: Node): PaseoAgentConfig {
  const config = node && run.agentConfigs?.[node.id];
  if (config) return config;
  const provider = typeof node?.data.provider === "string" ? node.data.provider : "";
  const model = typeof node?.data.model === "string" ? node.data.model : "";
  return {
    provider: provider && model ? `${provider}/${model}` : run.provider,
    systemPrompt: typeof node?.data.systemPrompt === "string" ? node.data.systemPrompt : undefined,
    thinkingOptionId: typeof node?.data.thinking === "string" ? node.data.thinking : undefined,
  };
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
  const parts = [run.prompt];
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
    parts.push("Begin the final response with PASS or FAIL, then explain the outcome.");
  }
  const prompt = parts.join("\n\n");
  if (Object.keys(inputs).length || outputs.length) {
    if (prompt.length > 100000)
      throw new PortValueError("The workflow prompt with typed ports exceeds 100000 characters.");
    return prompt;
  }
  return prompt.slice(0, 100000);
}

export class Runner {
  private readonly tasks = new Map<string, Promise<void>>();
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
  async close() {
    this.closed = true;
    await Promise.allSettled(this.tasks.values());
  }

  private async ensureLead(run: Run, plan: Plan, paseo: PaseoApi) {
    if (!run.teamLeadId) return;
    const id = run.teamLeadId;
    const parentNode = [...plan.steps.values()].find((node) => node.kind === "parent");
    const parentId = run.parentAgentId ?? run.sessionId;
    const coordinatorConfig =
      (parentNode && run.agentConfigs?.[parentNode.id]) ??
      run.coordinatorConfig ??
      agentConfig(run, parentNode);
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

  private async observe(handle: PaseoAgentHandle, runId: string) {
    while (!this.closed && (await this.get(runId)).status === "running") {
      const result = await handle.waitForFinish(2200);
      if (result.status !== "timeout") return result;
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
  ) {
    if (!previous.agentId || !previous.messageId)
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
      const prompt = buildPrompt(
        run,
        plan,
        node,
        stage,
        inputs,
        run.feedbackNotes[stage.id] ?? review ?? run.error,
      );
      if ((await this.get(run.id)).status !== "running" || this.closed) return null;
      if (!actual) {
        const create = () =>
          paseo.workspaces.ref(run.workspaceId).agents.create({
            agentId,
            idempotencyKey: agentId,
            title: `${run.title} · ${label(node)}`,
            parent: run.teamLeadId,
            config: agentConfig(run, node),
            labels: {
              [workflowLabel]: run.id,
              ...(run.teamLeadId ? { [teamLabel]: run.teamLeadId } : {}),
            },
            prompt,
            clientMessageId: previous.messageId,
          });
        handle = run.teamLeadId
          ? await this.team.provisionMember(run.teamLeadId, agentId, label(node), create)
          : await create();
      } else {
        const timeline = await handle.timeline.refetch({
          direction: "tail",
          limit: 40,
          wholeTurns: true,
        });
        const sent = timeline.entries.some(
          (entry) =>
            entry.item.type === "user_message" &&
            (entry.item.messageId === previous.messageId ||
              entry.item.clientMessageId === previous.messageId),
        );
        if (!sent) {
          if (actual.status === "running" || actual.activeTurn)
            throw new Error("The previous role turn is still running");
          await handle.send(prompt, { messageId: previous.messageId, activeTurnBehavior: "queue" });
        }
      }
      await change((step) => {
        step.dispatched = true;
        step.status = "running";
      });
    }
    return this.observe(handle, run.id);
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
    const result = await this.role(run, plan, node, stage, paseo, previous, inputs, change);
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
    const passed = outcome(output);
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
    return { passed, output, inputs, outputs };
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

  private async execute(id: string, paseo: PaseoApi) {
    let current = await this.get(id);
    const workspace = await paseo.workspaces.ref(current.workspaceId).refresh();
    if (!workspace || workspace.workspaceDirectory !== current.cwd || workspace.archivingAt) {
      throw new Error("The workflow workspace is unavailable or its directory changed");
    }
    const plan = compile(current.template);
    await this.ensureLead(current, plan, paseo);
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
