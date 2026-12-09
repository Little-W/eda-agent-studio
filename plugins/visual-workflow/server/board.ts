import type { z } from "zod";
import type { createTask, editTask, Task, Team } from "../shared/team.js";

function scopes(values: string[]) {
  return [
    ...new Set(
      values.map((raw) => {
        const value = raw.trim().replaceAll("\\", "/");
        const parts = value.split("/").filter((part) => part && part !== ".");
        if (
          !parts.length ||
          /^[A-Za-z]:/.test(value) ||
          value.startsWith("/") ||
          parts.includes("..") ||
          value.includes("\0")
        ) {
          throw new Error("Use a path within the workspace for each file scope");
        }
        return parts.join("/");
      }),
    ),
  ];
}

export function ready(team: Team, task: Task) {
  return task.dependencies.every((id) =>
    team.tasks.some((row) => row.id === id && row.state === "completed"),
  );
}

function validateDependencies(team: Team, task: Task) {
  const active = new Map(
    team.tasks.filter((row) => row.state !== "deleted").map((row) => [row.id, row]),
  );
  active.set(task.id, task);
  const visited = new Set<string>();
  const path = new Set<string>();
  function visit(id: string) {
    if (path.has(id)) throw new Error("Task dependencies cannot form a cycle");
    if (visited.has(id)) return;
    const current = active.get(id);
    if (!current) throw new Error(`Unknown or deleted task ${id}`);
    path.add(id);
    for (const dependency of current.dependencies) visit(dependency);
    path.delete(id);
    visited.add(id);
  }
  visit(task.id);
}

export function create(team: Team, input: z.output<typeof createTask>): Task {
  if (team.tasks.filter((task) => task.state !== "deleted").length >= 256) {
    throw new Error("The team task board is full");
  }
  if (!Number.isSafeInteger(team.nextTask + 1)) throw new Error("Task identifiers exhausted");
  const task: Task = {
    ...input,
    id: `task-${team.nextTask}`,
    revision: 1,
    state: "pending",
    owner: null,
    dependencies: [...new Set(input.dependencies)],
    writeScopes: scopes(input.writeScopes),
  };
  validateDependencies(team, task);
  team.nextTask++;
  team.tasks.push(task);
  return task;
}

export function edit(
  team: Team,
  actor: string,
  input: z.output<typeof editTask>,
  activeMembers = new Set(
    team.members.filter((row) => row.state === "active").map((row) => row.name),
  ),
): Task {
  const task = team.tasks.find((row) => row.id === input.id && row.state !== "deleted");
  if (!task) throw new Error("Task not found");
  if (task.revision !== input.expectedRevision)
    throw new Error("Task revision changed. Read the task again.");
  const lead = actor === "lead";
  const owns = lead || task.owner === actor;
  function require(condition: boolean, message: string) {
    if (!condition) throw new Error(message);
  }
  switch (input.action) {
    case "edit":
      require(owns || task.owner === null, "Only the owner or lead can edit an assigned task");
      require(task.state === "pending" ||
        input.dependencies === undefined, "Release the task before editing its dependencies");
      if (input.title !== undefined) task.title = input.title;
      if (input.details !== undefined) task.details = input.details;
      if (input.dependencies !== undefined) task.dependencies = [...new Set(input.dependencies)];
      if (input.writeScopes !== undefined) task.writeScopes = scopes(input.writeScopes);
      validateDependencies(team, task);
      break;
    case "claim":
    case "assign": {
      const name = input.action === "claim" ? actor : input.owner;
      require(input.action === "claim"
        ? task.state === "pending"
        : lead && task.state !== "completed", "This task cannot be assigned by the caller");
      require(ready(team, task), "Complete the dependencies before assigning this task");
      require(name !== undefined && activeMembers.has(name), "Choose an active team member");
      task.owner = name ?? null;
      task.state = "in_progress";
      break;
    }
    case "complete":
      require(owns &&
        task.state === "in_progress", "Only the owner or lead can complete an in-progress task");
      task.state = "completed";
      break;
    case "release":
    case "reopen":
      require(owns &&
        task.state ===
          (input.action === "release"
            ? "in_progress"
            : "completed"), "The task cannot be returned to the board by the caller");
      require(!team.tasks.some(
        (row) =>
          row.state !== "pending" && row.state !== "deleted" && row.dependencies.includes(task.id),
      ), "An active or completed task depends on this task");
      task.owner = null;
      task.state = "pending";
      break;
    case "delete":
      require(lead, "Only the lead can delete tasks");
      require(!team.tasks.some(
        (row) => row.state !== "deleted" && row.dependencies.includes(task.id),
      ), "Another task depends on this task");
      task.state = "deleted";
      break;
  }
  task.revision++;
  return task;
}

export function overlaps(team: Team, task: Task) {
  return team.tasks
    .filter(
      (other) =>
        other.id !== task.id &&
        other.state === "in_progress" &&
        other.writeScopes.some((left) =>
          task.writeScopes.some(
            (right) =>
              left === right || left.startsWith(`${right}/`) || right.startsWith(`${left}/`),
          ),
        ),
    )
    .map((row) => row.id);
}
