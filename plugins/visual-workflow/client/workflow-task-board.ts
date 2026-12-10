import type { WorkflowTask } from "../shared/workflows.js";

export const historyRanges = ["24h", "7d", "all"] as const;
export type HistoryRange = (typeof historyRanges)[number];
export const sortKeys = [
  "default",
  "updated-newest",
  "updated-oldest",
  "created-newest",
  "created-oldest",
  "title-asc",
  "title-desc",
  "project",
  "project-desc",
  "workspace",
  "workspace-desc",
] as const;
export type BoardSort = (typeof sortKeys)[number];

export interface TaskFilter {
  query: string;
  workspaceIds: string[];
  providers: string[];
  labels: string[];
}
export interface BoardOptions {
  hideEmpty: boolean;
  showStages: boolean;
  showCancelled: boolean;
  range: HistoryRange;
  sort: BoardSort;
}

export const initialOptions: BoardOptions = {
  hideEmpty: false,
  showStages: false,
  showCancelled: false,
  range: "7d",
  sort: "default",
};

export interface TaskWorkspace {
  title: string;
  projectTitle: string;
  labels?: readonly string[];
}

export function providerName(task: WorkflowTask) {
  return task.provider?.split("/", 1)[0] ?? "";
}

export function isFinished(status: WorkflowTask["status"]) {
  return status === "completed" || status === "cancelled";
}

export function toggleFilter(before: string[], value: string) {
  if (!value) return [];
  return before.includes(value) ? before.filter((item) => item !== value) : [...before, value];
}

const compare = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" }).compare;
const hour = 60 * 60 * 1000;

export function visibleWorkflowTasks(
  tasks: readonly WorkflowTask[],
  workspaces: ReadonlyMap<string, TaskWorkspace>,
  filter: TaskFilter,
  options: BoardOptions,
  now = Date.now(),
) {
  const words = filter.query.toLocaleLowerCase().trim().split(/\s+/).filter(Boolean);
  const cutoff =
    options.range === "all" ? -Infinity : now - (options.range === "24h" ? 24 : 168) * hour;
  const rows = tasks.filter((task) => {
    if (filter.workspaceIds.length && !filter.workspaceIds.includes(task.workspaceId)) return false;
    if (!options.showCancelled && task.status === "cancelled") return false;
    if (isFinished(task.status) && Date.parse(task.updatedAt) < cutoff) return false;
    if (filter.providers.length && !filter.providers.includes(providerName(task))) return false;
    const workspace = workspaces.get(task.workspaceId);
    if (filter.labels.length && !filter.labels.some((label) => workspace?.labels?.includes(label)))
      return false;
    if (!words.length) return true;
    const text = [
      task.title,
      task.id,
      task.provider,
      workspace?.title,
      workspace?.projectTitle,
      ...(workspace?.labels ?? []),
    ]
      .join(" ")
      .toLocaleLowerCase();
    return words.every((word) => text.includes(word));
  });

  switch (options.sort) {
    case "updated-newest":
      return rows.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    case "updated-oldest":
      return rows.sort((a, b) => a.updatedAt.localeCompare(b.updatedAt));
    case "created-newest":
      return rows.sort((a, b) =>
        (b.createdAt ?? b.updatedAt).localeCompare(a.createdAt ?? a.updatedAt),
      );
    case "created-oldest":
      return rows.sort((a, b) =>
        (a.createdAt ?? a.updatedAt).localeCompare(b.createdAt ?? b.updatedAt),
      );
    case "title-asc":
      return rows.sort((a, b) => compare(a.title, b.title));
    case "title-desc":
      return rows.sort((a, b) => compare(b.title, a.title));
    case "project-desc":
      return rows.sort((a, b) =>
        compare(
          workspaces.get(b.workspaceId)?.projectTitle ?? "",
          workspaces.get(a.workspaceId)?.projectTitle ?? "",
        ),
      );
    case "project":
      return rows.sort((a, b) =>
        compare(
          workspaces.get(a.workspaceId)?.projectTitle ?? "",
          workspaces.get(b.workspaceId)?.projectTitle ?? "",
        ),
      );
    case "workspace-desc":
      return rows.sort((a, b) =>
        compare(
          workspaces.get(b.workspaceId)?.title ?? "",
          workspaces.get(a.workspaceId)?.title ?? "",
        ),
      );
    case "workspace":
      return rows.sort((a, b) =>
        compare(
          workspaces.get(a.workspaceId)?.title ?? "",
          workspaces.get(b.workspaceId)?.title ?? "",
        ),
      );
    default:
      return rows;
  }
}
