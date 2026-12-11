import { hasUnansweredQuestion } from "./coordinator-requests.js";
import { phaseTodoId, readRoleWorkflow, roleWorkflowId } from "../shared/role-workflow.js";
import {
  acceptModule,
  addDynamicMember,
  decideRoute,
  dynamicRole,
  enqueueManaged,
  failGroup,
  finishManaged,
  pauseManaged,
  planGroup,
  reviewNode,
  settleManagedGroups,
} from "./dynamic-team.js";
import { compile } from "./graphs.js";
import { readPhaseEvidence, validatePhasePass } from "./role-execution.js";
import { setTimeout as delay } from "node:timers/promises";
import { defineAgentTool, type AgentToolContext } from "@getpaseo/plugin/server";
import { z } from "zod";
import { id as workflowId, isActiveRunStatus, type Run, type Step } from "../shared/workflows.js";
import type { Runner } from "./runner.js";
import { workflowLabel } from "./team.js";

export function workflowRoleEntries(run: Run): [string, Step][] {
  return [...Object.values(run.groupAgents).flatMap(Object.entries), ...Object.entries(run.steps)];
}

export function workflowGroupsForAgent(run: Run, agentId: string) {
  return Object.entries(run.groupAgents)
    .filter(([, members]) => Object.values(members).some((step) => step.agentId === agentId))
    .map(([groupId]) => groupId);
}

function canMessageNode(run: Run, sender: string, recipient: string, nodeId?: string) {
  if (!nodeId || nodeId === "parent" || sender === run.teamLeadId) return true;
  const ownGroups = workflowGroupsForAgent(run, sender);
  if (!ownGroups.length) return true;
  const targetGroups = Object.entries(run.groupAgents)
    .filter(([, members]) => members[nodeId]?.agentId === recipient)
    .map(([groupId]) => groupId);
  return !targetGroups.length || targetGroups.some((groupId) => ownGroups.includes(groupId));
}

export async function callerWorkflow(runner: Runner, { agent, paseo }: AgentToolContext) {
  const current = (await paseo.agents.ref(agent.id).refresh())?.agent;
  const runId = current?.labels[workflowLabel];
  if (
    !runId ||
    !agent.workspaceId ||
    current?.archivedAt ||
    current?.workspaceId !== agent.workspaceId
  )
    throw new Error("This agent is not in a workflow.");
  const run = await runner.get(runId, agent.workspaceId);
  const isLead = run.teamLeadId === agent.id;
  if (!isLead && !workflowRoleEntries(run).some(([, step]) => step.agentId === agent.id))
    throw new Error("This agent is not a current workflow participant.");
  return {
    run:
      run.status === "running" && !runner.has(run.id)
        ? { ...run, status: "interrupted" as const }
        : run,
    isLead,
  };
}

function result<T>(value: T) {
  return { text: JSON.stringify(value), structuredContent: value };
}

function tool<T extends z.ZodType>(
  name: string,
  description: string,
  input: T,
  execute: (args: z.output<T>, context: AgentToolContext) => Promise<object>,
) {
  return defineAgentTool({
    name,
    description,
    input,
    async execute(args, context) {
      try {
        return result(await execute(args, context));
      } catch (error) {
        return { isError: true, text: error instanceof Error ? error.message : String(error) };
      }
    },
  });
}

function assignedPhase(run: Run, agentId: string, phaseId: string, messageId: string) {
  return workflowRoleEntries(run).find(
    ([, step]) =>
      step.agentId === agentId &&
      step.roleWork?.phaseId === phaseId &&
      step.roleWork.phases[phaseId]?.messageId === messageId,
  );
}

function phaseCompletionTool(runner: Runner) {
  return tool(
    "wf_phase_complete",
    "Record a completion marker for the current role phase. A pass requires this turn's completed Goal, all configured checklist items, and the configured tool when present.",
    z.object({
      phaseId: roleWorkflowId,
      phaseRunId: z.string().uuid(),
      outcome: z.enum(["pass", "fail"]),
      summary: z.string().trim().min(1).max(4000),
    }),
    async ({ phaseId, phaseRunId, outcome, summary }, context) => {
      const { run } = await callerWorkflow(runner, context);
      const current = assignedPhase(run, context.agent.id, phaseId, phaseRunId);
      if (!isActiveRunStatus(run.status) || !current)
        throw new Error("Only the assigned agent can record a marker for its current phase.");
      const plan = compile(run.template);
      const node = dynamicRole(run, plan, current[0]) ?? plan.steps.get(current[0]);
      const phase = node && readRoleWorkflow(node)?.nodes.find((item) => item.id === phaseId);
      if (!phase) throw new Error("This phase does not belong to the assigned role.");
      const prior = current[1].roleWork?.phases[phaseId]?.marker;
      if (prior) return { phaseId, outcome: prior.outcome, recorded: true };
      const proof =
        outcome === "pass"
          ? await readPhaseEvidence(
              context.paseo.agents.ref(context.agent.id),
              phase,
              phaseRunId,
              current[1].roleWork?.phases[phaseId]?.continuations,
            )
          : undefined;
      await runner.update(run.id, (saved) => {
        const entry = assignedPhase(saved, context.agent.id, phaseId, phaseRunId)?.[1].roleWork
          ?.phases[phaseId];
        if (!isActiveRunStatus(saved.status) || !entry)
          throw new Error("The phase changed before the completion marker was saved.");
        if (entry.marker) throw new Error("A completion marker has already been recorded.");
        if (proof) {
          validatePhasePass(phase, { ...proof, todos: entry.todos ?? [] });
          entry.goal = proof.goal;
        }
        entry.marker = { outcome, summary, at: new Date().toISOString() };
      });
      return { phaseId, outcome, recorded: true };
    },
  );
}

function phaseTodoTool(runner: Runner) {
  return tool(
    "wf_phase_todo",
    "Read or update the current role phase's ordered Paseo checklist. Supply todoId and status together to update, or omit both to read.",
    z.object({
      phaseId: roleWorkflowId,
      phaseRunId: z.string().uuid(),
      todoId: roleWorkflowId.optional(),
      status: z.enum(["in_progress", "completed"]).optional(),
    }),
    async ({ phaseId, phaseRunId, todoId, status }, context) => {
      if (Boolean(todoId) !== Boolean(status)) throw new Error("Provide both todoId and status.");
      const { run } = await callerWorkflow(runner, context);
      const scoped = (saved: Run) => assignedPhase(saved, context.agent.id, phaseId, phaseRunId);
      const current = scoped(run);
      if (!isActiveRunStatus(run.status) || !current)
        throw new Error("Only the assigned agent can update its current phase.");
      const plan = compile(run.template);
      const role = dynamicRole(run, plan, current[0]) ?? plan.steps.get(current[0]);
      const phase = role && readRoleWorkflow(role)?.nodes.find((item) => item.id === phaseId);
      if (!phase) throw new Error("This phase does not belong to the assigned role.");
      const saved: Run =
        todoId && status
          ? await runner.update(run.id, (value) => {
              const entry = scoped(value)?.[1].roleWork?.phases[phaseId];
              if (!isActiveRunStatus(value.status) || !entry || entry.marker)
                throw new Error("The phase is no longer editable.");
              const todos = (entry.todos ??= phase.todos.map(({ id }) => ({
                id,
                status: "pending",
              })));
              const item = todos.find((candidate) => candidate.id === todoId);
              if (!item) throw new Error("Unknown checklist item.");
              if (item.status === status) return;
              if (
                todos.find((candidate) => candidate.status !== "completed") !== item ||
                (status === "completed" && item.status !== "in_progress")
              )
                throw new Error(
                  "Start and complete checklist items one at a time in the listed order.",
                );
              item.status = status;
            })
          : run;
      const progress = scoped(saved)?.[1].roleWork?.phases[phaseId]?.todos ?? [];
      const tasks = phase.todos.map(({ id, title }) => ({
        id,
        title,
        status: progress.find((item) => item.id === id)?.status ?? ("pending" as const),
      }));
      if (todoId && status) {
        await context.paseo.agents
          .ref(context.agent.id)
          .setMetadata({
            "agent.todo.items": tasks.map(({ id, title, status: taskStatus }) => ({
              id: phaseTodoId(phaseRunId, id),
              content: title,
              status: taskStatus,
              priority: "medium",
            })),
          })
          .catch(() => undefined);
      }
      return { phaseId, tasks };
    },
  );
}

const rationale = z.string().trim().min(1).max(4000);
const source = { sourceNodeId: workflowId.optional() };

export function leaderWorkflowTools(runner: Runner) {
  function leader<T extends z.ZodType>(
    name: string,
    description: string,
    input: T,
    act: (run: Run, plan: ReturnType<typeof compile>, input: z.output<T>) => object,
    preserveQuestion = false,
  ) {
    return tool(name, description, input, async (args, context) => {
      const { run, isLead } = await callerWorkflow(runner, context);
      if (!isLead || !run.managed)
        throw new Error("Only this workflow's Leader can schedule and approve its assignments.");
      const plan = compile(run.template);
      let response: object = {};
      await runner.lifecycle(run.id, async () => {
        if (preserveQuestion) {
          const coordinator = (await context.paseo.agents.ref(context.agent.id).refresh())?.agent;
          if (hasUnansweredQuestion(coordinator))
            throw new Error(
              "Wait for the user to answer your question card before pausing at this node.",
            );
        }
        const changed = await runner.update(run.id, (saved) => {
          if (saved.status !== "running")
            throw new Error("Resume the workflow before scheduling assignments.");
          response = act(saved, plan, args);
          settleManagedGroups(saved, plan);
        });
        if (changed.status === "paused") runner.deferPause(run.id, context.paseo);
      });
      return response;
    });
  }
  return [
    leader(
      "wf_plan_group",
      "Declare the full module list for a dynamic team after its prerequisite review. Use the same module IDs for the paired independent verification team. Reopen a failed group with a new approved sourceNodeId and optionally reopenModuleIds.",
      z.object({
        groupId: workflowId,
        moduleIds: z.array(workflowId).min(1).max(300),
        reopenModuleIds: z.array(workflowId).min(1).max(300).optional(),
        ...source,
      }),
      (run, plan, args) =>
        planGroup(run, plan, args.groupId, args.moduleIds, args.sourceNodeId, args.reopenModuleIds),
    ),
    leader(
      "wf_add_team_member",
      "Register a role for one declared module. Returns a stable nodeId. Registration does not launch an agent or reserve a slot.",
      z.object({
        groupId: workflowId,
        moduleId: workflowId,
        label: z.string().trim().min(1).max(160).optional(),
      }),
      (run, plan, args) => addDynamicMember(run, plan, args.groupId, args.moduleId, args.label),
    ),
    leader(
      "wf_run_node",
      "Queue a workflow role, a static review team, or a registered member. Returns immediately. Use wf_wait_agent for a result; pass retry:true for a failed assignment.",
      z.object({
        nodeId: workflowId,
        ...source,
        instruction: z.string().trim().min(1).max(16000).optional(),
        retry: z.boolean().optional(),
      }),
      enqueueManaged,
    ),
    leader(
      "wf_decide",
      "Choose one content connection after the source node has a recorded result. Record the actual reason and supporting files, commands, or results.",
      z.object({
        sourceNodeId: workflowId,
        targetNodeId: workflowId,
        evidence: rationale,
        edgeId: workflowId.optional(),
      }),
      (run, plan, args) =>
        decideRoute(run, plan, args.sourceNodeId, args.targetNodeId, args.evidence, args.edgeId),
    ),
    leader(
      "wf_record_review",
      "Record the Leader's own decision at an eligible review node. Does not create an agent. Use fail to take a rejection connection.",
      z.object({
        nodeId: workflowId,
        outcome: z.enum(["pass", "fail"]),
        summary: rationale,
        ...source,
      }),
      (run, plan, args) =>
        reviewNode(run, plan, args.nodeId, args.outcome, args.summary, args.sourceNodeId),
    ),
    leader(
      "wf_accept_module",
      "Approve a module only after both the design and its independent verification passed. This releases the design slot.",
      z.object({ groupId: workflowId, moduleId: workflowId, summary: rationale }),
      (run, plan, args) => acceptModule(run, plan, args.groupId, args.moduleId, args.summary),
    ),
    leader(
      "wf_fail_group",
      "Record a failed dynamic team when no assignments are running, allowing its failure connections to be selected.",
      z.object({ groupId: workflowId, summary: rationale }),
      (run, plan, args) => failGroup(run, plan, args.groupId, args.summary),
    ),
    leader(
      "wf_pause_at_node",
      "Pause at an eligible human decision node and record the reason. Ask the user through a native question card when a reply is needed. This tool does not ask a question or close a pending card.",
      z.object({ nodeId: workflowId, reason: rationale, ...source }),
      (run, plan, args) => pauseManaged(run, plan, args.nodeId, args.reason, args.sourceNodeId),
      true,
    ),
    leader(
      "wf_finish",
      "Finish at an end node after its predecessor approved delivery and no work remains active.",
      z.object({ nodeId: workflowId.optional() }),
      (run, plan, args) => finishManaged(run, plan, args.nodeId),
    ),
  ];
}

export function workflowRunTools(
  runner: Runner,
  control: (
    input: { id: string; workspaceId: string; action: "resume" },
    paseo: AgentToolContext["paseo"],
  ) => Promise<Run>,
) {
  const wait = tool(
    "wf_wait_agent",
    "Wait for a workflow node that has already been dispatched. Does not start nodes or change dependencies.",
    z.object({ nodeId: workflowId, timeoutMs: z.number().int().min(0).max(30000).default(5000) }),
    async ({ nodeId, timeoutMs }, context) => {
      const { run } = await callerWorkflow(runner, context);
      const deadline = Date.now() + timeoutMs;
      let current = run;
      for (;;) {
        const step = workflowRoleEntries(current).find(([node]) => node === nodeId)?.[1];
        if (!step || step.status === "pending")
          throw new Error("This workflow node has not been dispatched.");
        if (step.agentId === context.agent.id)
          throw new Error("A workflow agent cannot wait for itself.");
        if (step.status !== "dispatching" && step.status !== "running") return { nodeId, ...step };
        if (current.status !== "running" || Date.now() >= deadline)
          return { nodeId, status: step.status, runStatus: current.status };
        await delay(200, undefined, { signal: context.signal });
        current = await runner.get(run.id, run.workspaceId);
      }
    },
  );
  const resume = tool(
    "wf_resume",
    "Resume the coordinator's paused or interrupted workflow from its saved state.",
    z.object({}),
    async (_, context) => {
      const { run, isLead } = await callerWorkflow(runner, context);
      if (!isLead) throw new Error("Only the workflow coordinator can resume the workflow.");
      if (run.status !== "paused" && run.status !== "interrupted")
        throw new Error("Only a paused or interrupted workflow can be resumed.");
      const resumed = await control(
        { id: run.id, workspaceId: run.workspaceId, action: "resume" },
        context.paseo,
      );
      return { runId: resumed.id, status: resumed.status };
    },
  );
  const counters = tool(
    "wf_loop_counter",
    "Read the recorded retry count for a feedback connection, or list all retry counts in this run.",
    z.object({ guardId: workflowId.optional() }),
    async ({ guardId }, context) => {
      const { run } = await callerWorkflow(runner, context);
      const counts = Object.entries(run.retried).map(([edgeId, count]) => ({ edgeId, count }));
      return guardId ? { guardId, count: run.retried[guardId] ?? 0 } : { counts };
    },
  );
  const sendMessage = tool(
    "wf_send_message",
    "Send a message to an already-created node in your workflow or to its coordinator.",
    z.object({
      nodeId: workflowId.optional(),
      target: workflowId.optional(),
      message: z.string().trim().min(1).max(16000),
    }),
    async ({ nodeId, target: targetId, message }, context) => {
      if (nodeId && targetId && nodeId !== targetId)
        throw new Error("Supply either nodeId or target.");
      const destination = nodeId ?? targetId;
      const { run } = await callerWorkflow(runner, context);
      if (run.status === "paused" || run.status === "cancelled")
        throw new Error("This workflow is not accepting messages while stopped.");
      const agentId =
        destination && destination !== "parent"
          ? workflowRoleEntries(run).find(([node]) => node === destination)?.[1].agentId
          : run.teamLeadId;
      if (!agentId || agentId === context.agent.id)
        throw new Error("Choose another dispatched workflow agent.");
      if (!canMessageNode(run, context.agent.id, agentId, destination))
        throw new Error("Workflow group members can message only members of the same group.");
      const target = context.paseo.agents.ref(agentId);
      const current = (await target.refresh())?.agent;
      if (
        !current ||
        current.archivedAt ||
        current.workspaceId !== run.workspaceId ||
        current.labels[workflowLabel] !== run.id
      ) {
        throw new Error("That agent is no longer in this workflow.");
      }
      await target.send(message, {
        sourceAgentId: context.agent.id,
        activeTurnBehavior: "steer",
      });
      return { delivered: true, agentId };
    },
  );
  return {
    wait,
    resume,
    counters,
    message: sendMessage,
    phaseComplete: phaseCompletionTool(runner),
    phaseTodo: phaseTodoTool(runner),
  };
}
