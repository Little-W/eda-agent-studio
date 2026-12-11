import { randomUUID } from "node:crypto";
import type { AgentToolContext } from "@getpaseo/plugin/server";
import { expect, test, vi } from "vitest";
import type { Run } from "../shared/workflows.js";
import { draft } from "./graphs.js";
import type { Runner } from "./runner.js";
import { workflowLabel } from "./team.js";
import { leaderWorkflowTools } from "./workflow-tools.js";

test("the Leader cannot pause an eligible node while a question card remains unanswered", async () => {
  const agentId = randomUUID();
  const template = draft("Coordinator requests");
  const run: Run = {
    id: randomUUID(),
    teamLeadId: agentId,
    workspaceId: "workspace",
    status: "running",
    template: {
      ...template,
      nodes: template.nodes.map((node) =>
        node.id === "role" ? { ...node, kind: "pause", data: { label: "暂停" } } : node,
      ),
    },
    managed: {
      leadMessageId: randomUUID(),
      groups: {},
      decisions: {},
      consumed: {},
      instructions: {},
    },
    steps: { start: { status: "complete", attempt: 1 } },
    groupAgents: {},
    links: {},
    feedbackNotes: {},
    retried: {},
    forced: [],
    createdAt: "",
    updatedAt: "",
    prompt: "",
    cwd: "/workspace",
    title: template.name,
    provider: "mock/test",
  };
  const update = vi.fn(async (_id: string, change: (value: Run) => void) => {
    change(run);
    return run;
  });
  const runner = {
    get: async () => run,
    has: () => true,
    lifecycle: (_id: string, action: () => Promise<unknown>) => action(),
    update,
    deferPause: vi.fn(),
  } as unknown as Runner;
  const pause = leaderWorkflowTools(runner).find(({ name }) => name === "wf_pause_at_node");
  if (!pause) throw new Error("The workflow has no pause tool.");
  const session = {
    id: agentId,
    workspaceId: run.workspaceId,
    labels: { [workflowLabel]: run.id },
    pendingPermissions: [{ id: "question-1", kind: "question" }],
  };
  const context = {
    paseo: { agents: { ref: () => ({ refresh: async () => ({ agent: session }) }) } },
    agent: { id: agentId, workspaceId: run.workspaceId },
    signal: new AbortController().signal,
  } as unknown as AgentToolContext;
  const input = { nodeId: "role", reason: "Wait for the project's decision." };
  expect(await pause.execute(input, context)).toMatchObject({
    isError: true,
    text: expect.stringContaining("answer your question card"),
  });
  expect(update).not.toHaveBeenCalled();
  expect(run.status).toBe("running");
  session.pendingPermissions = [];
  expect(await pause.execute(input, context)).toMatchObject({
    structuredContent: { nodeId: "role", status: "paused" },
  });
  expect(update).toHaveBeenCalledOnce();
  expect(run.status).toBe("paused");
});
