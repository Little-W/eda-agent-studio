import { expect, test } from "vitest";
import type { Run, Template } from "../shared/workflows.js";
import { defaultDftWorkflowTemplate, draft } from "./graphs.js";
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
  expect(progress).toMatchObject({ status: "permission", percent: 50, total: 2, completed: 1 });
  expect(progress.stages.map((s) => s.id)).toEqual(["team"]);
  expect(progress.stages[0]?.members.map((m) => m.status)).toEqual(["complete", "running"]);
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
