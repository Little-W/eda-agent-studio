import { randomUUID } from "node:crypto";
import type { Edge, Node, Run, Step } from "../shared/workflows.js";
import { compile, condition, label, type Plan } from "./graphs.js";
import type { PaseoAgentConfig, PaseoApi, PaseoAgentHandle } from "./paseo-types.js";
import type { WorkflowStore } from "./workflow-store.js";
import { teamLabel, workflowLabel, type registerTeam } from "./team.js";

type Team = ReturnType<typeof registerTeam>;
export { workflowLabel };

export function selectStep(run: Run, plan: Plan): Node | null {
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
  for (const key of plan.reachable) {
    const step = run.steps[key];
    if (step?.status === "running" || step?.status === "dispatching") return plan.steps.get(key)!;
    if (step && step.status !== "pending" && step.status !== "skipped") continue;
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

export function settleNode(run: Run, plan: Plan, node: Node, passed: boolean, output: string) {
  const step = run.steps[node.id]!;
  step.status = passed ? "complete" : "failed";
  step.output = output;
  run.forced = run.forced.filter((id) => id !== node.id);
  const outgoing = plan.flow.filter((edge) => edge.source === node.id);
  for (const edge of outgoing) run.links[edge.id] = condition(edge, passed, output);
  const retry = outgoing.find((edge) => plan.feedback.has(edge.id) && run.links[edge.id]);
  if (retry) {
    const count = run.retried[retry.id] ?? 0;
    const configured = plan.steps.get(retry.target)?.data.retryLimit;
    const limit = typeof configured === "number" ? Math.min(25, Math.floor(configured)) : 3;
    if (count >= limit) {
      run.status = "failed";
      run.error = `Review retry limit reached at ${label(node)}`;
      return;
    }
    run.retried[retry.id] = count + 1;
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
    // Nodes recorded as skipped may become reachable when the review takes another branch.
    for (const [key, value] of Object.entries(run.steps))
      if (value.status === "skipped") {
        delete run.steps[key];
        reset.add(key);
      }
    for (const edge of plan.flow) if (reset.has(edge.source)) delete run.links[edge.id];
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

function buildPrompt(run: Run, plan: Plan, node: Node, stage: Node, failure?: string) {
  const parts = [run.prompt];
  if (typeof stage.data.content === "string" && stage.data.content.trim())
    parts.push(stage.data.content);
  if (node.id !== stage.id && typeof stage.data.collabPrompt === "string")
    parts.push(stage.data.collabPrompt);
  for (const connection of plan.edges.filter(
    (edge) => edge.target === node.id || edge.target === stage.id,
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
  if (failure) parts.push(`Previous review\n${failure.slice(0, 16000)}`);
  if (typeof node.data.inputSchema === "string" && node.data.inputSchema.trim())
    parts.push(`Expected input\n${node.data.inputSchema}`);
  if (typeof node.data.outputSchema === "string" && node.data.outputSchema.trim())
    parts.push(`Expected output\n${node.data.outputSchema}`);
  const sources = plan.edges
    .filter((line) => line.sourceHandle === "db-out" && line.target === node.id)
    .map((line) => ({ id: line.source, label: plan.steps.get(line.source)?.data.label }));
  if (sources.length)
    parts.push(
      `Use wf_db_query with a connected database ID for read-only SQL: ${JSON.stringify(sources)}`,
    );
  if (
    plan.flow.some(
      (edge) =>
        edge.source === stage.id &&
        (edge.condition?.type === "pass" || edge.condition?.type === "fail"),
    )
  ) {
    parts.push("Begin the final response with PASS or FAIL, then explain the outcome.");
  }
  return parts.join("\n\n").slice(0, 100000);
}

export class Runner {
  private readonly tasks = new Map<string, Promise<void>>();
  private closed = false;
  constructor(
    private readonly store: WorkflowStore,
    private readonly team: Team,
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
    await paseo.workspaces.ref(run.workspaceId).agents.create({
      agentId: id,
      idempotencyKey: id,
      title: `${run.title} · ${parentNode ? label(parentNode) : "Coordinator"}`,
      parent: parentId,
      config: coordinatorConfig,
      labels: { [workflowLabel]: run.id },
    });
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
      const step = current.steps[node.id]!;
      let passed = true,
        output = typeof node.data.content === "string" ? node.data.content : "";
      if (node.kind === "agent" || node.kind === "parent") {
        const result = await this.role(current, plan, node, node, paseo, step, (change) =>
          this.update(id, (run) => change(run.steps[node.id]!)),
        );
        if (!result) return;
        if (result.status === "permission") {
          await this.update(id, (run) => {
            if (run.status === "running") run.status = "permission";
          });
          return;
        }
        output = result.lastMessage ?? result.error ?? "";
        passed = result.status === "idle" && outcome(output);
      } else if (node.kind === "group") {
        const results = await Promise.allSettled(
          Object.entries(current.groupAgents[node.id]!).map(async ([idOfRole, member]) => {
            if (member.status === "complete" || member.status === "failed") return member;
            const role = plan.steps.get(idOfRole);
            if (!role) throw new Error(`Unknown group member ${idOfRole}`);
            const changeMember = (change: (step: Step) => void) =>
              this.update(id, (run) => change(run.groupAgents[node.id]![idOfRole]!));
            const result = await this.role(current, plan, role, node, paseo, member, changeMember);
            if (!result) return null;
            if (result.status === "permission") {
              await this.update(id, (run) => {
                if (run.status === "running") run.status = "permission";
              });
              return null;
            }
            const saved = await changeMember((entry) => {
              entry.output = (result.lastMessage ?? result.error ?? "").slice(0, 32000);
              entry.status =
                result.status === "idle" && outcome(entry.output) ? "complete" : "failed";
            });
            return saved.groupAgents[node.id]![idOfRole]!;
          }),
        );
        const failed = results.find((result) => result.status === "rejected");
        if (failed?.status === "rejected") throw failed.reason;
        const members = results.flatMap((result) =>
          result.status === "fulfilled" && result.value ? [result.value] : [],
        );
        if (members.length !== results.length) return;
        passed = members.every((member) => member.status === "complete");
        output = members.map((member) => member.output ?? "").join("\n\n");
      }
      current = await this.update(id, (run) => {
        if (run.status === "running") settleNode(run, plan, node, passed, output.slice(0, 32000));
      });
    }
  }
}
