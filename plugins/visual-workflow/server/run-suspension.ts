import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import type { Run, Step } from "../shared/workflows.js";
import { interruptWorkflowAgent } from "./paseo-host.js";
import type { PaseoAgent, PaseoAgentHandle, PaseoApi } from "./paseo-types.js";
import { workflowLabel } from "./team.js";

function workflowSteps(run: Run) {
  return [...Object.values(run.steps), ...Object.values(run.groupAgents).flatMap(Object.values)];
}

function assignedSteps(run: Run) {
  return workflowSteps(run).filter(
    (step) => step.status === "running" || step.status === "dispatching",
  );
}

function currentDispatch(step: Step) {
  const phaseId = step.roleWork?.phaseId;
  return (phaseId && step.roleWork?.phases[phaseId]) || step;
}

type Dispatch = Pick<Step, "messageId" | "continuations">;
export function deliveryId(dispatch: Dispatch) {
  return dispatch.continuations?.at(-1) ?? dispatch.messageId;
}

function ownsSession(agent: PaseoAgent | undefined, run: Run) {
  return Boolean(
    agent &&
    !agent.archivedAt &&
    agent.workspaceId === run.workspaceId &&
    agent.labels[workflowLabel] === run.id &&
    agent.id !== run.sessionId &&
    agent.id !== run.parentAgentId,
  );
}

function active(agent: PaseoAgent | undefined) {
  return Boolean(
    agent?.activeTurn || agent?.status === "running" || agent?.attentionReason === "permission",
  );
}

async function pauseNativeGoal(handle: PaseoAgentHandle, agent: PaseoAgent) {
  if (
    (agent.provider !== "codex" && agent.provider !== "agent_core") ||
    typeof handle.commands !== "function"
  )
    return;
  try {
    const catalog = await handle.commands();
    if (catalog.commands.some(({ name, kind }) => name === "goal" && kind === "command"))
      await handle.send("/goal pause", { activeTurnBehavior: "steer" });
  } catch (error) {
    console.warn("Could not pause the workflow session's native Goal", error);
  }
}

async function removeDispatches(agent: PaseoAgentHandle, messageIds: Set<string>) {
  if (!messageIds.size || typeof agent.queue?.list !== "function") return new Set<string>();
  const queued = new Set<string>();
  for (const { id } of (await agent.queue.list()).items) {
    if (!messageIds.has(id)) continue;
    const result = await agent.queue.withdraw(id);
    if (result.withdrawn || result.reason === "already_dispatching") queued.add(id);
  }
  return queued;
}

export async function suspendSessions(
  run: Run,
  paseo: PaseoApi,
  save: (change: (run: Run) => void) => Promise<unknown>,
) {
  const steps = assignedSteps(run);
  const ids = new Set(workflowSteps(run).flatMap(({ agentId }) => agentId ?? []));
  if (run.teamLeadId) ids.add(run.teamLeadId);
  const targets = [...ids];
  const settled = await Promise.allSettled(
    targets.map(async (agentId) => {
      const handle = paseo.agents.ref(agentId);
      const current = (await handle.refresh())?.agent;
      if (!current || !ownsSession(current, run)) return;
      const knownIds = new Set(
        steps
          .filter((step) => step.agentId === agentId)
          .flatMap((step) => deliveryId(currentDispatch(step)) ?? []),
      );
      if (agentId === run.teamLeadId && run.managed) knownIds.add(run.managed.leadMessageId);
      const removed = await removeDispatches(handle, knownIds);
      const wasActive = active(current) || active((await handle.refresh())?.agent);
      if (run.status === "paused" && (wasActive || removed.size)) {
        await save((saved) => {
          if (saved.status !== "paused") return;
          for (const step of assignedSteps(saved)) {
            if (step.agentId !== agentId) continue;
            const dispatch = currentDispatch(step);
            if (!dispatch.dispatched && !removed.has(deliveryId(dispatch) ?? "")) continue;
            dispatch.continuations = [...(dispatch.continuations ?? []), randomUUID()];
            dispatch.dispatched = false;
          }
        });
      }
      if (wasActive) {
        if (run.status === "paused") await pauseNativeGoal(handle, current);
        await interruptWorkflowAgent(handle);
      }
      for (let attempt = 0; attempt < 5; attempt++) {
        const next = (await handle.refresh())?.agent;
        if (!active(next)) return;
        if (!ownsSession(next, run)) return;
        await delay(200);
      }
      throw new Error("The session is still active.");
    }),
  );
  return settled.flatMap((result, index) =>
    result.status === "rejected" ? [targets[index]!] : [],
  );
}
