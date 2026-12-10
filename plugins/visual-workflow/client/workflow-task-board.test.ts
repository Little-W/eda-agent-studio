import { expect, test } from "vitest";
import type { WorkflowTask } from "../shared/workflows.js";
import { initialOptions, toggleFilter, visibleWorkflowTasks } from "./workflow-task-board.js";

const now = Date.parse("2026-12-10T00:00:00Z");
const workspaces = new Map([
  ["one", { title: "Main", projectTitle: "Review", labels: ["EDA"] }],
  ["two", { title: "Dev", projectTitle: "Build", labels: ["Other"] }],
]);
const base = { query: "", workspaceIds: [], providers: [], labels: [] };
function task(
  id: string,
  workspaceId: string,
  provider: string,
  status: WorkflowTask["status"],
  updatedAt: string,
): WorkflowTask {
  return { id, title: id, workspaceId, provider, status, updatedAt };
}
const rows = [
  task("Z running", "one", "codex/gpt-6-luna", "running", "2026-10-01"),
  task("B finished", "two", "mock/model", "completed", "2026-12-09T21:00:00Z"),
  task("A old", "one", "codex/gpt-6-luna", "completed", "2026-12-07"),
  task("C history", "one", "mock/model", "completed", "2026-12-01"),
  task("D cancelled", "one", "mock/model", "cancelled", "2026-12-09"),
];
test("filters real provider families and workspace labels while matching every search word", () => {
  const filter = { ...base, query: "running review", providers: ["codex"], labels: ["EDA"] };
  expect(
    visibleWorkflowTasks(rows, workspaces, filter, initialOptions, now).map((row) => row.id),
  ).toEqual(["Z running"]);
  expect(toggleFilter(["codex", "mock"], "codex")).toEqual(["mock"]);
  expect(toggleFilter(["other"], "")).toEqual([]);
});
test("limits finished history without removing older active tasks and can reveal cancellations", () => {
  const day = { ...initialOptions, range: "24h" } as const;
  expect(visibleWorkflowTasks(rows, workspaces, base, day, now).map((row) => row.id)).toEqual([
    "Z running",
    "B finished",
  ]);
  const all = { ...initialOptions, range: "all", showCancelled: true, sort: "title-asc" } as const;
  expect(visibleWorkflowTasks(rows, workspaces, base, all, now).map((row) => row.id)).toEqual([
    "A old",
    "B finished",
    "C history",
    "D cancelled",
    "Z running",
  ]);
});
