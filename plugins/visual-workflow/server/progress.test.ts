import { expect, test } from "vitest";
import type { Run, Template } from "../shared/workflows.js";
import { defaultDftWorkflowTemplate, draft } from "./graphs.js";
import { findRunRole } from "../shared/run-stages.js";
import { memberForModule } from "./dynamic-team.js";
import { describeProgress, findProgressRun, listWorkflowTasks } from "./progress.js";

function state(template: Template): Run {
  return {
    id: "first",
    template,
    workspaceId: "ws",
    sessionId: "owner",
    title: template.name,
    cwd: "/workspace",
    provider: "test/model",
    prompt: "",
    createdAt: "",
    updatedAt: "",
    status: "running",
    steps: {},
    groupAgents: {},
    links: {},
    feedbackNotes: {},
    forced: [],
    retried: {},
  };
}
test("lists selected workspaces and keeps pending runs beyond the recent-history limit", () => {
  const active = state(draft("Validate"));
  active.steps.role = { status: "running", attempt: 1 };
  const rows = [
    { ...active, id: "other", workspaceId: "other" },
    { ...active, id: "finished-old", status: "completed", updatedAt: "2026-01-01" },
    { ...active, id: "finished-new", status: "completed", updatedAt: "2026-01-02" },
    { ...active, id: "failed", status: "failed", updatedAt: "2025-12-01" },
    active,
  ] satisfies Run[];
  const tasks = listWorkflowTasks(rows, new Set(["ws"]), () => false, 1);
  expect(tasks.map((task) => task.id)).toEqual(["finished-new", "failed", "first"]);
  expect(tasks.at(-1)).toMatchObject({
    status: "interrupted",
    workspaceId: "ws",
    progress: { completed: 0, total: 1, percent: 0 },
  });
});
test("counts only reachable work, showing failed, skipped, and retried tasks from the run", () => {
  const all = defaultDftWorkflowTemplate();
  const ids = [
    "start",
    "dft_rtl_synth",
    "dft_scan_insertion",
    "dft_post_drc_atpg",
    "dft_report_signoff",
    "end",
  ];
  const template = {
    ...all,
    nodes: all.nodes.filter((n) => ids.includes(n.id)),
    lines: ids.slice(1).map((target, i) => ({
      sourceHandle: "flow-out" as const,
      targetHandle: "flow-in" as const,
      id: "line-" + i,
      source: ids[i]!,
      target,
    })),
  };
  expect(describeProgress(template)).toMatchObject({
    status: "not_started",
    completed: 0,
    total: 4,
    percent: 0,
  });
  const run = state(template);
  run.status = "failed";
  run.steps = {
    dft_rtl_synth: { status: "complete", attempt: 1 },
    dft_scan_insertion: { status: "failed", attempt: 2, output: "Timing error" },
    dft_post_drc_atpg: { status: "skipped", attempt: 1 },
  };
  const progress = describeProgress(template, run);
  expect(progress).toMatchObject({ status: "failed", completed: 1, total: 3, percent: 33 });
  expect(progress.stages[1]).toMatchObject({ attempt: 2, error: "Timing error", status: "failed" });
  run.steps.dft_rtl_synth = { status: "pending", attempt: 2 };
  run.status = "running";
  expect(describeProgress(template, run, false)).toMatchObject({
    status: "interrupted",
    percent: 0,
  });
});
test("counts parallel group members separately and preserves remaining work during a permission wait", () => {
  const template = draft("Parallel review");
  template.nodes.push(
    { ...template.nodes[1]!, id: "reviewer" },
    {
      id: "team",
      kind: "group",
      data: { label: "Review", memberIds: ["role", "reviewer"] },
      position: { x: 30, y: 30 },
    },
  );
  template.lines = template.lines.map((edge) => ({
    ...edge,
    source: edge.source === "role" ? "team" : edge.source,
    target: edge.target === "role" ? "team" : edge.target,
  }));
  const run = state(template);
  run.status = "permission";
  run.steps.team = { status: "running", attempt: 1 };
  run.groupAgents.team = {
    role: { status: "complete", attempt: 1 },
    reviewer: { status: "running", attempt: 1 },
  };
  const progress = describeProgress(template, run);
  expect(progress).toMatchObject({ status: "permission", percent: 33, total: 3, completed: 1 });
  expect(progress.stages.map((s) => s.id)).toEqual(["team"]);
  expect(progress.stages[0]?.members.map((m) => m.status)).toEqual(["complete", "running"]);
});
test("uses task names and counts graph stages as well as durable subgraph milestones", () => {
  const template = draft("System delivery");
  const role = template.nodes[1]!;
  role.data = {
    label: "Top-level Integration Engineer",
    stageTitle: "System integration / top-level assembly",
    roleWorkflow: {
      nodes: [
        {
          id: "lint",
          kind: "task",
          title: "Run lint",
          goal: "Run lint",
          milestone: true,
          todos: [],
        },
        {
          id: "notes",
          kind: "task",
          title: "Record notes",
          goal: "Record notes",
          milestone: false,
          todos: [],
        },
        {
          id: "assemble",
          kind: "task",
          title: "Assemble top level",
          goal: "Assemble top level",
          milestone: true,
          todos: [],
        },
      ],
      edges: [
        { from: "lint", to: "notes" },
        { from: "notes", to: "assemble" },
      ],
    },
  };
  const run = state(template);
  const marked = {
    messageId: "315f3386-e088-4d01-8835-85cf8d3bbbc2",
    status: "complete" as const,
    marker: { at: "2026-01-01T00:00:00Z", outcome: "pass" as const, summary: "Completed" },
  };
  run.steps.role = {
    status: "running",
    attempt: 1,
    roleWork: { phases: { lint: marked, notes: marked } },
  };
  expect(describeProgress(template, run)).toMatchObject({
    completed: 1,
    total: 3,
    percent: 33,
    stages: [
      {
        label: "System integration / top-level assembly",
        roleLabel: "Top-level Integration Engineer",
        phases: { completed: 1, total: 2 },
      },
    ],
  });
  run.steps.role.roleWork!.phases.assemble = marked;
  expect(describeProgress(template, run)).toMatchObject({ completed: 2, total: 3, percent: 66 });
  run.steps.role.status = "complete";
  expect(describeProgress(template, run)).toMatchObject({ completed: 3, total: 3, percent: 99 });
  run.status = "completed";
  expect(describeProgress(template, run)).toMatchObject({ percent: 100 });
  delete role.data.stageTitle;
  expect(describeProgress(template, run).stages[0]?.label).toBe("Run lint");
});
test("selects an exact run or newest matching template instance within the workspace and session", () => {
  const template = draft("Verification");
  const first = state(template);
  const next = {
    ...first,
    id: "next",
    template: { ...template, id: "instance", meta: { sourceTemplateId: template.id } },
    flowId: "instance",
  };
  const other = { ...next, id: "other", workspaceId: "other" };
  const otherSession = { ...first, id: "different-session", sessionId: "another" };
  const runs = [first, next, other, otherSession];
  expect(
    findProgressRun(runs, { workspaceId: "ws", sessionId: "owner", templateId: template.id }),
  ).toBe(next);
  expect(findProgressRun(runs, { workspaceId: "ws", runId: first.id })).toBe(first);
  expect(findProgressRun(runs, { workspaceId: "ws", runId: other.id })).toBeUndefined();
  expect(
    findProgressRun(runs, { workspaceId: "ws", flowId: "instance", sessionId: "another" }),
  ).toBeUndefined();
});

test("tracks the same configured work separately for each dynamic assignment", () => {
  const template = draft("Parallel design");
  template.nodes[1] = {
    ...template.nodes[1]!,
    kind: "group",
    data: {
      label: "RTL design",
      dynamic: true,
      memberRoleWorkflow: {
        nodes: [
          {
            id: "design",
            title: "Implement module",
            goal: "Implement module",
            kind: "task",
            milestone: true,
            todos: [],
          },
        ],
        edges: [],
      },
    },
  };
  const run = state(template);
  const alpha = memberForModule("role", "alpha");
  const beta = memberForModule("role", "beta");
  run.managed = {
    leadMessageId: "315f3386-e088-4d01-8835-85cf8d3bbbc2",
    decisions: {},
    consumed: {},
    instructions: {},
    groups: {
      role: {
        modules: ["alpha", "beta"],
        members: { [alpha]: { moduleId: "alpha", label: "Design alpha" } },
        approved: {},
      },
    },
  };
  run.steps.role = { status: "running", attempt: 1 };
  run.groupAgents.role = {
    [alpha]: {
      status: "complete",
      attempt: 1,
      roleWork: {
        phases: {
          design: {
            status: "complete",
            messageId: "315f3386-e088-4d01-8835-85cf8d3bbbc3",
            marker: { at: "2026-01-01T00:00:00Z", outcome: "pass", summary: "Module implemented" },
          },
        },
      },
    },
  };
  expect(describeProgress(template, run)).toMatchObject({
    completed: 2,
    total: 5,
    percent: 40,
    stages: [
      {
        label: "RTL design",
        members: [
          {
            id: alpha,
            label: "Design alpha",
            status: "complete",
            phases: { completed: 1, total: 1 },
          },
          { id: beta, label: "beta", status: "pending", phases: { completed: 0, total: 1 } },
        ],
      },
    ],
  });
  expect(findRunRole(run, alpha, "role")?.step).toBe(run.groupAgents.role[alpha]);
  expect(findRunRole(run, beta, "role")).toMatchObject({
    workflow: { nodes: [{ id: "design" }] },
    step: undefined,
  });
});
