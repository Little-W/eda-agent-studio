import type { Run } from "../shared/workflows.js";
import type { PaseoApi } from "./paseo-types.js";
import { workflowLabel } from "./team.js";

export async function observeWorkflowAttention(run: Run, paseo: PaseoApi): Promise<Run> {
  if (run.status !== "running" && run.status !== "permission") return run;
  const candidates = new Set<string>();
  if (run.teamLeadId) candidates.add(run.teamLeadId);
  for (const step of [
    ...Object.values(run.steps),
    ...Object.values(run.groupAgents).flatMap(Object.values),
  ]) {
    if (step.agentId && (step.status === "running" || step.status === "dispatching"))
      candidates.add(step.agentId);
  }
  const observed = await Promise.allSettled(
    [...candidates].map(async (agentId) => {
      const current = (await paseo.agents.ref(agentId).refresh())?.agent;
      if (
        !current ||
        current.archivedAt ||
        current.workspaceId !== run.workspaceId ||
        current.labels[workflowLabel] !== run.id
      )
        return undefined;
      if (current.pendingPermissions?.some((request) => request.kind === "question"))
        return { agentId, kind: "question" as const };
      if (current.pendingPermissions?.length || current.attentionReason === "permission")
        return { agentId, kind: "permission" as const };
      return undefined;
    }),
  );
  const waitingOn = observed.flatMap((result) =>
    result.status === "fulfilled" && result.value ? [result.value] : [],
  );
  waitingOn.sort((a, b) => Number(b.kind === "question") - Number(a.kind === "question"));
  return waitingOn.length ? { ...run, status: "permission", waitingOn } : run;
}
