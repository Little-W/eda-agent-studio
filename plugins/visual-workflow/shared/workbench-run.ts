import { roleWorkflowRunView } from "./role-workflow.js";
import type { Run } from "./workflows.js";

export function workbenchRunSnapshot(run: Run) {
  const nodeStatus = (status: string) => {
    switch (status) {
      case "complete":
        return "ok";
      case "failed":
        return "fail";
      case "dispatching":
        return "running";
      default:
        return status;
    }
  };
  return {
    id: run.id,
    runId: run.id,
    flowId: run.flowId,
    flowName: run.title,
    sessionId: run.sessionId,
    status: run.status === "permission" ? "paused" : run.status,
    requiresPermission: run.status === "permission" || undefined,
    attention: run.waitingOn?.[0]?.kind,
    startedAt: run.createdAt,
    updatedAt: run.updatedAt,
    endedAt: run.status === "running" ? undefined : run.updatedAt,
    summary: run.error ?? "",
    nodes: [
      ...Object.entries(run.steps),
      ...Object.values(run.groupAgents).flatMap(Object.entries),
    ].map(([nodeId, step]) => ({
      nodeId,
      status:
        run.waitingOn?.find(({ agentId }) => agentId === step.agentId)?.kind ??
        (run.status === "paused" && ["running", "dispatching"].includes(step.status)
          ? "paused"
          : nodeStatus(step.status)),
      attempts: step.attempt,
      outputSummary: step.output ?? step.error ?? "",
      agentId: step.agentId,
      childId: step.agentId,
      roleWork: step.roleWork && roleWorkflowRunView.parse(step.roleWork),
      sessionId: step.agentId,
    })),
  };
}

export function workbenchRunInstance(run: Run) {
  const id = run.flowId ?? run.id;
  const sessionId = run.sessionId ?? run.parentAgentId ?? run.teamLeadId ?? "";
  const snapshot = workbenchRunSnapshot(run);
  return {
    document: { ...run.template, id, sessionId, name: run.title },
    snapshot: { ...snapshot, flowId: id, sessionId, status: snapshot.attention ?? snapshot.status },
  };
}
export type WorkbenchRunInstance = ReturnType<typeof workbenchRunInstance>;
