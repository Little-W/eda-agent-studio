import { setTimeout as delay } from "node:timers/promises";
import { defineAgentTool, type AgentToolContext } from "@getpaseo/plugin/server";
import { z } from "zod";
import { id, type Run } from "../shared/workflows.js";
import type { Runner } from "./runner.js";
import { workflowLabel } from "./team.js";

export function workflowRoleEntries(run: Run) {
  return [...Object.values(run.groupAgents).flatMap(Object.entries), ...Object.entries(run.steps)];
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
    z.object({ nodeId: id, timeoutMs: z.number().int().min(0).max(30000).default(5000) }),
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
    z.object({ guardId: id.optional() }),
    async ({ guardId }, context) => {
      const { run } = await callerWorkflow(runner, context);
      const counts = Object.entries(run.retried).map(([edgeId, count]) => ({ edgeId, count }));
      return guardId ? { guardId, count: run.retried[guardId] ?? 0 } : { counts };
    },
  );
  const sendMessage = tool(
    "wf_send_message",
    "Send a message to an already-created node in your workflow or to its coordinator.",
    z.object({ nodeId: id.optional(), message: z.string().trim().min(1).max(16000) }),
    async ({ nodeId, message }, context) => {
      const { run } = await callerWorkflow(runner, context);
      const agentId = nodeId
        ? workflowRoleEntries(run).find(([node]) => node === nodeId)?.[1].agentId
        : run.teamLeadId;
      if (!agentId || agentId === context.agent.id)
        throw new Error("Choose another dispatched workflow agent.");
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
      await target.send(message, { activeTurnBehavior: "queue" });
      return { delivered: true, agentId };
    },
  );
  return { wait, resume, counters, message: sendMessage };
}
