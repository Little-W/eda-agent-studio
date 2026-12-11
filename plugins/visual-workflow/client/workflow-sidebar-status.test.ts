import { expect, test } from "vitest";
import { countWorkflowTasks } from "./workflow-sidebar-status.js";

test("counts waiting, running, and failed workflow tasks while excluding successful and cancelled runs", () => {
  expect(
    countWorkflowTasks([
      { status: "paused" },
      { status: "permission" },
      { status: "interrupted" },
      { status: "running" },
      { status: "running" },
      { status: "failed" },
      { status: "completed" },
      { status: "cancelled" },
    ]),
  ).toEqual({ waiting: 3, running: 2, failed: 1 });
});

test("returns an empty summary when the host has no workflow tasks", () => {
  expect(countWorkflowTasks([])).toEqual({ waiting: 0, running: 0, failed: 0 });
});
