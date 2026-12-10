import type { WorkflowTask } from "../shared/workflows.js";
import { type TaskFilter, providerName } from "./workflow-task-board.js";

export interface DirectoryWorkspace {
  id: string;
  title: string;
  directory: string;
  projectId: string;
  projectTitle: string;
  projectDirectory: string;
  labels?: readonly string[];
}

export interface FilterOption {
  id: string;
  label: string;
  count: number;
  on: boolean;
}

export interface ProjectGroup {
  projectId: string;
  projectName: string;
  projectPath: string;
  count: number;
  on: boolean;
  items: FilterOption[];
}

export interface FilterChoices {
  projects: ProjectGroup[];
  providers: FilterOption[];
  labels: FilterOption[];
}

function increment(counts: Map<string, number>, id: string) {
  counts.set(id, (counts.get(id) ?? 0) + 1);
}

const byName = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" }).compare;

function namedChoices(
  ids: Iterable<string>,
  selected: readonly string[],
  counts: ReadonlyMap<string, number>,
) {
  return [...new Set([...ids, ...selected])].sort(byName).map((id) => ({
    id,
    label: id,
    count: counts.get(id) ?? 0,
    on: selected.includes(id),
  }));
}

export function toggleAllWorkspaces(selected: string[], ids: readonly string[]) {
  if (!ids.length) return selected;
  if (ids.every((id) => selected.includes(id))) return selected.filter((id) => !ids.includes(id));
  return [...selected, ...ids.filter((id) => !selected.includes(id))];
}

function folder(directory: string) {
  return directory.split(/[\\/]/).findLast(Boolean);
}

export function workflowFilterChoices(
  tasks: readonly WorkflowTask[],
  workspaces: ReadonlyMap<string, DirectoryWorkspace>,
  filter: TaskFilter,
) {
  const byWorkspace = new Map<string, number>();
  const byProvider = new Map<string, number>();
  const byLabel = new Map<string, number>();
  const labels = new Set<string>();
  const groups = new Map<string, ProjectGroup>();
  for (const task of tasks) {
    increment(byWorkspace, task.workspaceId);
    const provider = providerName(task);
    if (provider) increment(byProvider, provider);
    for (const label of new Set(workspaces.get(task.workspaceId)?.labels))
      increment(byLabel, label);
  }
  for (const item of workspaces.values()) {
    const { id, title, projectId, projectTitle, projectDirectory } = item;
    let group = groups.get(projectId);
    if (!group) {
      group = {
        projectId,
        projectName: projectTitle,
        projectPath: projectDirectory,
        items: [],
        count: 0,
        on: false,
      };
      groups.set(projectId, group);
    }
    for (const label of item.labels ?? []) labels.add(label);
    const count = byWorkspace.get(id) ?? 0;
    group.count += count;
    group.items.push({ id, label: title, count, on: filter.workspaceIds.includes(id) });
  }
  const missing = filter.workspaceIds.filter((id) => !workspaces.has(id));
  if (missing.length) {
    groups.set("", {
      projectId: "",
      projectName: "—",
      projectPath: "",
      count: 0,
      on: false,
      items: missing.map((id) => ({ id, label: id, count: 0, on: true })),
    });
  }
  for (const group of groups.values()) {
    group.on = group.items.length > 0 && group.items.every((item) => item.on);
    group.items = group.items
      .map((item, _, all) => {
        const same = all.filter((other) => other.label === item.label);
        if (same.length < 2) return item;
        const suffix = folder(workspaces.get(item.id)?.directory ?? "");
        const unique =
          suffix &&
          suffix !== item.label &&
          same.filter((other) => folder(workspaces.get(other.id)?.directory ?? "") === suffix)
            .length === 1;
        return {
          id: item.id,
          on: item.on,
          count: item.count,
          label: `${item.label} · ${unique ? suffix : item.id.slice(-6)}`,
        };
      })
      .sort((a, b) => byName(a.label, b.label));
  }
  return {
    projects: [...groups.values()].sort((a, b) => byName(a.projectName, b.projectName)),
    providers: namedChoices(byProvider.keys(), filter.providers, byProvider),
    labels: namedChoices(labels, filter.labels, byLabel),
  } satisfies FilterChoices;
}

export function shownWorkflowChoices(choices: FilterChoices, showEmpty: boolean) {
  if (showEmpty) return choices;
  const busy = (item: FilterOption) => item.count > 0 || item.on;
  return {
    projects: choices.projects.flatMap((group) => {
      const items = group.items.filter(busy);
      return items.length ? [{ ...group, items }] : [];
    }),
    providers: choices.providers.filter(busy),
    labels: choices.labels.filter(busy),
  };
}
