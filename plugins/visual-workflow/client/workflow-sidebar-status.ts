import type { WorkflowTask } from "../shared/workflows.js";

export interface WorkflowTaskCounts {
  waiting: number;
  running: number;
  failed: number;
}

export function countWorkflowTasks(
  tasks: readonly Pick<WorkflowTask, "status">[],
): WorkflowTaskCounts {
  const counts: WorkflowTaskCounts = { waiting: 0, running: 0, failed: 0 };
  for (const { status } of tasks) {
    if (status === "running") counts.running += 1;
    else if (status === "paused" || status === "permission" || status === "interrupted")
      counts.waiting += 1;
    else if (status === "failed") counts.failed += 1;
  }
  return counts;
}
