import { describe, expect, it } from "vitest";
import { filterMenuSections, MENU_FOCUS, menuKeyReducer } from "./better-paseo-menu/menu-model.js";
import { visibleWorkflowTasks, initialOptions, type TaskFilter } from "./workflow-task-board.js";
import {
  shownWorkflowChoices,
  toggleAllWorkspaces,
  workflowFilterChoices,
  type DirectoryWorkspace,
} from "./workflow-task-filter-data.js";

const emptyFilter: TaskFilter = { query: "", workspaceIds: [], labels: [], providers: [] };
const workspaces = new Map<string, DirectoryWorkspace>([
  [
    "prod",
    {
      id: "prod",
      title: "main",
      directory: "/media/Studio",
      projectId: "studio",
      projectTitle: "Studio",
      projectDirectory: "/media/Studio",
      labels: ["Verification"],
    },
  ],
  [
    "tests",
    {
      id: "tests",
      title: "main",
      directory: "/media/Studio-tests",
      projectId: "studio",
      projectTitle: "Studio",
      projectDirectory: "/media/Studio",
    },
  ],
  [
    "empty",
    {
      id: "empty",
      title: "docs",
      directory: "/media/Studio-docs",
      projectId: "studio",
      projectTitle: "Studio",
      projectDirectory: "/media/Studio",
    },
  ],
]);
const runs = [
  {
    id: "first",
    workspaceId: "prod",
    title: "Simulation",
    provider: "codex/gpt-6-luna",
    status: "paused" as const,
    updatedAt: "2026-12-10T00:00:00Z",
  },
  {
    id: "second",
    workspaceId: "tests",
    title: "Synthesis",
    provider: "mock/demo",
    status: "cancelled" as const,
    updatedAt: "2026-12-10T00:00:00Z",
  },
];

describe("better-paseo workflow menus", () => {
  it("uses actual run counts before filtering and hides empty choices until requested", () => {
    const all = workflowFilterChoices(runs, workspaces, emptyFilter);
    expect(all.projects).toMatchObject([{ count: 2, on: false }]);
    expect(all.labels[0]).toMatchObject({ label: "Verification", count: 1 });
    expect(all.providers.map((item) => item.count)).toEqual([1, 1]);
    expect(shownWorkflowChoices(all, false).projects[0]?.items.map((item) => item.label)).toEqual([
      "main · Studio",
      "main · Studio-tests",
    ]);
    expect(shownWorkflowChoices(all, true).projects[0]?.items.map((item) => item.id)).toContain(
      "empty",
    );
  });

  it("selects a project's complete group and can remove workspaces individually", () => {
    expect(toggleAllWorkspaces(["tests"], ["prod", "tests", "empty"])).toEqual([
      "tests",
      "prod",
      "empty",
    ]);
    expect(
      toggleAllWorkspaces(["prod", "tests", "empty", "outside"], ["prod", "tests", "empty"]),
    ).toEqual(["outside"]);
    expect(
      visibleWorkflowTasks(
        runs,
        workspaces,
        { ...emptyFilter, workspaceIds: ["tests"] },
        { ...initialOptions, showCancelled: true, range: "all" },
      ).map((run) => run.id),
    ).toEqual(["second"]);
  });

  it("matches each word across a workspace section and row, and opens sort submenus with the keyboard", () => {
    const menu = [
      {
        key: "studio",
        title: "Studio",
        items: [
          { key: "prod", label: "physical main", detail: "/media/circuits" },
          { key: "tests", label: "test main" },
        ],
      },
    ];
    expect(
      filterMenuSections(menu, "studio physical circuits")[0]?.items.map((item) => item.key),
    ).toEqual(["prod"]);
    expect(filterMenuSections(menu, "physical absent")).toEqual([]);
    const sort = [
      {
        key: "title",
        label: "Title",
        submenu: [{ key: "direction", items: [{ key: "asc", label: "Title A–Z" }] }],
      },
    ];
    const moved = menuKeyReducer(MENU_FOCUS, "ArrowDown", sort, null);
    expect(menuKeyReducer(moved.focus, "ArrowRight", sort, null).focus).toEqual({
      level: 1,
      top: 0,
      sub: 0,
      open: 0,
    });
  });
});
