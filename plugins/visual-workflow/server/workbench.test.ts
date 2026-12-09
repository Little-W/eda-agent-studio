import { expect, test } from "vitest";
import type { Run } from "../shared/workflows.js";
import { compile, draft } from "./graphs.js";
import { teamGraphRuns, terminalWorkflowOutput } from "./workbench.js";

test("finds the newest runs linked by the conversation, team lead or workflow role", () => {
  const sessionId = "05489ab5-f9a6-486d-81a7-e47109796e92";
  const leadId = "ac22af27-0a4b-47e9-8cd9-7f2443362591";
  const template = draft("Team workflow");
  function run(id: string, index: number, change: Partial<Run>): Run {
    const time = new Date(Date.UTC(2026, 11, 8, 1, index)).toISOString();
    return {
      id,
      workspaceId: "workspace",
      title: template.name,
      cwd: "/workspace",
      template,
      provider: "codex/test-model",
      prompt: "Private prompt",
      createdAt: time,
      updatedAt: time,
      status: "completed",
      steps: {},
      groupAgents: {},
      links: {},
      feedbackNotes: {},
      forced: [],
      retried: {},
      ...change,
    };
  }
  const group = { team: { role: { agentId: sessionId, status: "complete", attempt: 1 } } } as const;
  const records = [
    run("parent", 25, { parentAgentId: leadId }),
    ...Array.from({ length: 24 }, (_, index) => run(`old-${index}`, index, { sessionId })),
    run("wrong-workspace", 35, { workspaceId: "other", sessionId }),
    run("unrelated", 36, {}),
    run("group-role", 30, { groupAgents: group }),
    run("role", 29, { steps: group.team }),
    run("coordinator", 28, { teamLeadId: leadId, status: "running" }),
    run("session", 27, { sessionId }),
  ];
  const result = teamGraphRuns(records, "workspace", new Set([sessionId, leadId]), {
    has: () => false,
  });
  expect(result).toHaveLength(20);
  expect(result.slice(0, 5).map((entry) => entry.id)).toEqual([
    "group-role",
    "role",
    "coordinator",
    "session",
    "parent",
  ]);
  expect(result[0]?.roleAgents).toEqual({ role: sessionId });
  expect(result[1]?.roleAgents).toEqual({ role: sessionId });
  expect(result[2]?.status).toBe("interrupted");
  expect(result.at(-1)?.id).toBe("old-9");
});

test("retains workflow drawing data without launch prompts, role prompts or outputs", () => {
  const template = draft("Team workflow");
  const sessionId = "05489ab5-f9a6-486d-81a7-e47109796e92";
  const node = template.nodes[1]!;
  node.data = { label: "Reviewer", systemPrompt: "private-system", prompt: "private-agent" };
  const line = template.lines[0]!;
  line.condition = { type: "content", label: "private-condition" };
  template.meta = { prompt: "private-template" };
  template.nodes.push({
    id: "nested",
    kind: "subgraph",
    position: { x: 0, y: 0 },
    data: {
      label: "Nested",
      graph: {
        nodes: [{ id: node.id, kind: node.kind, position: node.position, data: node.data }],
        lines: [],
        meta: { prompt: "private-nested" },
      },
    },
  });
  const [entry] = teamGraphRuns(
    [
      {
        id: "run",
        workspaceId: "workspace",
        sessionId,
        title: template.name,
        cwd: "/workspace",
        template,
        provider: "codex/test-model",
        prompt: "private-launch",
        createdAt: "2026-12-08T08:00:00Z",
        updatedAt: "2026-12-08T08:00:00Z",
        status: "completed",
        steps: { role: { status: "complete", attempt: 1, output: "private-output" } },
        groupAgents: {},
        links: {},
        feedbackNotes: {},
        forced: [],
        retried: {},
      },
    ],
    "workspace",
    new Set([sessionId]),
    { has: () => false },
  );
  expect(entry?.template.nodes[1]?.data).toEqual({ label: "Reviewer" });
  expect(entry?.template.nodes.at(-1)?.data).toMatchObject({
    label: "Nested",
    graph: { nodes: [{ data: { label: "Reviewer" } }], lines: [] },
  });
  expect(entry?.template.lines[0]?.condition).toEqual({ type: "content" });
  expect(JSON.stringify(entry)).not.toContain("private-");
});

test("returns only output that reaches a completed workflow end", () => {
  const template = draft("API response");
  const originalRole = template.nodes[1]!;
  template.nodes.push({ ...originalRole, id: "result", data: { label: "Final result" } });
  template.lines[1] = { ...template.lines[1]!, id: "role-result", target: "result" };
  template.lines.push({ ...template.lines[1]!, id: "result-end", source: "result", target: "end" });
  const timestamp = "2026-12-08T08:00:00Z";
  const run: Run = {
    id: "run",
    workspaceId: "workspace",
    title: template.name,
    cwd: "/workspace",
    template,
    provider: "codex/test-model",
    prompt: "Return a final result",
    createdAt: timestamp,
    updatedAt: timestamp,
    status: "completed",
    steps: {
      start: { status: "complete", attempt: 1 },
      role: { status: "complete", attempt: 1, output: "Intermediate result" },
      result: { status: "complete", attempt: 1, output: "Final result" },
      end: { status: "complete", attempt: 1 },
    },
    groupAgents: {},
    links: { "start-role": true, "role-result": true, "result-end": true },
    feedbackNotes: {},
    forced: [],
    retried: {},
  };
  expect(terminalWorkflowOutput(run, compile(template))).toBe("Final result");
});
