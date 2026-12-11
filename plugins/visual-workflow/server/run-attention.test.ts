import { randomUUID } from "node:crypto";
import { expect, test } from "vitest";
import { displayedTaskStatus } from "../shared/progress.js";
import { workbenchRunInstance } from "../shared/workbench-run.js";
import type { Run } from "../shared/workflows.js";
import { draft } from "./graphs.js";
import type { PaseoAgent, PaseoApi } from "./paseo-types.js";
import { describeProgress, listWorkflowTasks } from "./progress.js";
import { observeWorkflowAttention } from "./run-attention.js";
import { workflowLabel } from "./team.js";

function fixture() {
  const lead = randomUUID();
  const worker = randomUUID();
  const run: Run = {
    id: randomUUID(),
    title: "Verification",
    workspaceId: "primary",
    cwd: "/workspace",
    provider: "mock/test",
    template: draft("Template"),
    status: "running",
    prompt: "",
    createdAt: "",
    updatedAt: "",
    teamLeadId: lead,
    steps: { role: { status: "running", attempt: 1, agentId: worker } },
    groupAgents: {},
    links: {},
    feedbackNotes: {},
    forced: [],
    retried: {},
  };
  const agents = new Map<string, Partial<PaseoAgent>>();
  const local = { workspaceId: run.workspaceId, labels: { [workflowLabel]: run.id } };
  agents.set(lead, { ...local, pendingPermissions: [], attentionReason: null });
  agents.set(worker, { ...local, pendingPermissions: [], attentionReason: null });
  const paseo = {
    agents: { ref: (id: string) => ({ refresh: async () => ({ agent: agents.get(id) }) }) },
  } as unknown as PaseoApi;
  return { run, lead, worker, agents, local, paseo };
}

function request(kind: "tool" | "question"): PaseoAgent["pendingPermissions"][number] {
  return { id: randomUUID(), name: "test", provider: "mock", kind };
}

test("reports the actual question ahead of tool permission without pausing or rewriting the run", async () => {
  const { run, lead, worker, local, agents, paseo } = fixture();
  agents.set(lead, { ...local, pendingPermissions: [request("question")] });
  agents.set(worker, { ...local, pendingPermissions: [request("tool")] });
  const waiting = await observeWorkflowAttention(run, paseo);
  expect(waiting.waitingOn).toEqual([
    { agentId: lead, kind: "question" },
    { agentId: worker, kind: "permission" },
  ]);
  expect(run.status).toBe("running");
  expect(listWorkflowTasks([waiting], new Set([run.workspaceId]), () => true)[0]).toMatchObject({
    status: "permission",
    attention: "question",
    stages: [{ id: "role", attention: "permission" }],
  });
  expect(describeProgress(run.template, waiting)).toMatchObject({
    status: "permission",
    attention: "question",
  });
  expect(workbenchRunInstance(waiting).snapshot).toMatchObject({
    id: run.id,
    status: "question",
    nodes: [{ nodeId: "role", status: "permission" }],
  });
  agents.set(lead, { ...local, pendingPermissions: [] });
  agents.set(worker, { ...local, pendingPermissions: [] });
  expect(await observeWorkflowAttention(run, paseo)).toBe(run);
});

test("keeps the paused state, ignores unrelated sessions, and leaves other nodes running", async () => {
  const { run, worker, agents, paseo, local } = fixture();
  agents.set(worker, {
    ...local,
    workspaceId: "different",
    pendingPermissions: [request("question")],
  });
  expect(await observeWorkflowAttention(run, paseo)).toBe(run);
  const paused = { ...run, status: "paused" as const };
  agents.set(worker, { ...local, pendingPermissions: [request("question")] });
  expect(await observeWorkflowAttention(paused, paseo)).toBe(paused);
  expect(workbenchRunInstance(paused).snapshot.nodes[0]?.status).toBe("paused");
  expect(displayedTaskStatus("running", "permission", undefined, true)).toBe("running");
  expect(displayedTaskStatus("running", "permission", "question", true)).toBe("question");
});

test("uses a saved flow and owner when present, and the legacy run identity otherwise", () => {
  const { run } = fixture();
  expect(workbenchRunInstance(run).document).toMatchObject({
    id: run.id,
    sessionId: run.teamLeadId,
  });
  const sessionId = randomUUID();
  expect(workbenchRunInstance({ ...run, sessionId, flowId: "existing-instance" })).toMatchObject({
    document: { id: "existing-instance", sessionId },
    snapshot: { id: run.id, flowId: "existing-instance", sessionId },
  });
  expect(run.template.id).not.toBe(run.id);
});
