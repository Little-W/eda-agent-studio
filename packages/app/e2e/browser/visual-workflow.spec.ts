import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { Locator, Page } from "@playwright/test";
import { z } from "zod";
import { template, workflowRun } from "../../../../plugins/visual-workflow/shared/workflows";
import { expect, test } from "../support/fixtures";
import { gotoAppShell } from "../support/helpers/app";
import {
  allowPluginExecution,
  pluginApprovalSheet,
} from "../support/helpers/plugin-execution-approval";
import { headerRow } from "../support/helpers/plugin-sidebar-items";
import { openAgentRoute } from "../support/helpers/mock-agent";
import { seedWorkspace } from "../support/helpers/seed-client";

const plugin = "visual-workflow";

function watchLaneEntrance(page: Page) {
  return page.evaluateHandle(() => {
    const samples: { opacity: number; x: number; y: number }[][] = [];
    const record = () => {
      const lanes = document.querySelectorAll('[data-testid^="workflow-task-lane-slot-"]');
      if (lanes.length === 4) {
        samples.push(
          Array.from(lanes, (lane) => {
            const style = getComputedStyle(lane);
            const matrix = new DOMMatrixReadOnly(style.transform === "none" ? "" : style.transform);
            return { opacity: Number(style.opacity), x: matrix.m41, y: matrix.m42 };
          }),
        );
      }
      frame = requestAnimationFrame(record);
    };
    let frame = requestAnimationFrame(record);
    return () => {
      cancelAnimationFrame(frame);
      return samples;
    };
  });
}

test("animates lane presets and restores the device width across refresh and viewport changes", async ({
  page,
}) => {
  test.setTimeout(60000);
  const workspace = await seedWorkspace({ repoPrefix: "lane-widths-", title: "Width workspace" });
  try {
    await page.setViewportSize({ width: 1440, height: 900 });
    await gotoAppShell(page);
    const entry = headerRow(page, plugin, "runs");
    const approval = pluginApprovalSheet(page);
    await expect(entry.or(approval).first()).toBeVisible({ timeout: 30000 });
    if (await approval.isVisible()) await allowPluginExecution(page);
    const entrance = await watchLaneEntrance(page);
    await entry.click();
    const board = page.getByTestId("workflow-runs-board");
    await expect(board.getByTestId("workflow-empty-state")).toContainText("No workflow runs yet");
    await expect(board.getByRole("button", { name: "Open workflow editor" })).toBeVisible();
    const presets = board.getByTestId("workflow-lane-width-segments");
    const waiting = board.getByTestId("workflow-task-lane-slot-waiting");
    const last = board.getByTestId("workflow-task-lane-slot-finished");
    await expect(last).toHaveCSS("transform", "none");
    const wide = presets.getByRole("radio", { name: "Wide", exact: true });
    await expect(presets.getByRole("radio", { name: "Default", exact: true })).toBeChecked();
    await expect.poll(async () => (await waiting.boundingBox())?.width).toBe(300);
    const animated = await wide.evaluateHandle((control) => {
      const lane = document.querySelector('[data-testid="workflow-task-lane-slot-waiting"]')!;
      const widths: number[] = [];
      control.addEventListener(
        "click",
        () => {
          const deadline = performance.now() + 1700;
          const sample = () => {
            const width = lane.getBoundingClientRect().width;
            widths.push(width);
            if (width < 339.9 && performance.now() < deadline) requestAnimationFrame(sample);
          };
          requestAnimationFrame(sample);
        },
        { once: true, capture: true },
      );
      return widths;
    });
    await wide.click();
    await expect(wide).toBeChecked();
    await expect.poll(async () => (await waiting.boundingBox())?.width).toBe(340);
    expect((await animated.jsonValue()).some((width) => width > 301 && width < 339)).toBe(true);
    await animated.dispose();
    const frames = await entrance.evaluate((stop) => stop());
    await entrance.dispose();
    expect(frames.some((row) => row[0]!.x < 0 && row[0]!.y > 0 && row[0]!.opacity > 0)).toBe(true);
    await test.info().attach("lane-entrance.json", {
      body: JSON.stringify(frames),
      contentType: "application/json",
    });
    for (let index = 1; index < 4; index++) {
      const lead = frames.map((row) => row[index - 1]!.opacity - row[index]!.opacity);
      expect(Math.min(...lead)).toBeGreaterThanOrEqual(0);
      expect(Math.max(...lead)).toBeGreaterThan(0.05);
    }
    const settled = frames.findIndex((row) => row.every((lane) => lane.opacity === 1));
    expect(settled).toBeGreaterThan(0);
    expect(frames.slice(settled).every((row) => row.every((lane) => lane.opacity === 1))).toBe(
      true,
    );
    expect(frames.at(-1)?.every((lane) => lane.x === 0 && lane.y === 0 && lane.opacity === 1)).toBe(
      true,
    );
    await page.screenshot({ path: test.info().outputPath("workflow-lane-width-desktop.png") });

    await page.reload();
    await expect(entry).toBeVisible();
    if (!(await board.isVisible())) await entry.click();
    await expect(wide).toBeChecked();
    await expect.poll(async () => (await waiting.boundingBox())?.width).toBe(340);

    await page.setViewportSize({ width: 1070, height: 870 });
    const widthTrigger = board.getByRole("button", { name: "Lane width · Wide", exact: true });
    await expect(widthTrigger).toBeVisible();
    await expect(presets).toHaveCount(0);
    await widthTrigger.click();
    const menu = board.getByTestId("workflow-laneWidth-menu");
    await expect(menu.getByRole("menuitem", { name: "Wide", exact: true })).toHaveAttribute(
      "aria-checked",
      "true",
    );
    await page.screenshot({ path: test.info().outputPath("workflow-lane-width-menu.png") });
    await menu.getByRole("menuitem", { name: "Narrow", exact: true }).click();
    await expect(
      board.getByRole("button", { name: "Lane width · Narrow", exact: true }),
    ).toBeVisible();
    await expect(menu).toHaveCount(0);
    expect(
      await board
        .getByTestId("workflow-run-list")
        .evaluate((list) => list.scrollWidth > list.clientWidth),
    ).toBe(true);

    await page.setViewportSize({ width: 420, height: 850 });
    await page.emulateMedia({ colorScheme: "dark", reducedMotion: "reduce" });
    await expect(board.getByTestId("workflow-lane-width-control")).toHaveCount(0);
    await expect(board.getByTestId("workflow-task-lane-waiting")).toBeVisible();
    await page.screenshot({ path: test.info().outputPath("workflow-lane-width-phone.png") });
    await page.setViewportSize({ width: 1440, height: 900 });
    await expect(presets.getByRole("radio", { name: "Narrow", exact: true })).toBeChecked();
    await wide.click();
    await expect.poll(async () => (await waiting.boundingBox())?.width).toBe(340);

    await headerRow(page, plugin, "workflow").click();
    await page.getByRole("button", { name: "Workflow settings", exact: true }).click();
    await expect(page.getByTestId("workflow-settings-lane-width")).toContainText("Wide");
  } finally {
    await workspace.cleanup();
  }
});

test("filters workflow tasks and slides into the exact run and coordinator", async ({
  page,
  e2eWorkerClient,
}) => {
  test.setTimeout(90000);
  const workspace = await seedWorkspace({ repoPrefix: "workflow-runs-", title: "Run workspace" });
  const other = await seedWorkspace({ repoPrefix: "other-runs-", title: "Other workspace" });
  const rpc = (name: string, args: Record<string, unknown>) =>
    e2eWorkerClient.invokePluginRpc(plugin, name, args);
  async function start(name: string, stage: string, workspaceId: string) {
    const draft = template.parse(await rpc("workflow.new", { name }));
    const edited = {
      ...draft,
      nodes: [
        ...draft.nodes.map((node) =>
          node.kind === "agent"
            ? { ...node, kind: "step", position: { x: 250, y: 220 }, data: { label: stage } }
            : node,
        ),
        { id: "wait", kind: "pause", position: { x: 250, y: 80 }, data: {} },
      ],
      lines: [
        ...draft.lines.map((line) => (line.target === "role" ? { ...line, target: "wait" } : line)),
        {
          id: "wait-role",
          source: "wait",
          target: "role",
          sourceHandle: "flow-out",
          targetHandle: "flow-in",
        },
      ],
    };
    const saved = (await rpc("workflow.save", { template: edited })) as { applied: boolean };
    expect(saved.applied).toBe(true);
    const result = (await rpc("workflow.start", {
      id: draft.id,
      workspaceId,
      provider: "mock/ten-second-stream",
      prompt: "Verify the workflow run.",
    })) as { id: string };
    await expect
      .poll(() => rpc("workflow.run", { id: result.id, workspaceId }))
      .toMatchObject({ status: "paused" });
    return workflowRun.output.parse(await rpc("workflow.run", { id: result.id, workspaceId }));
  }

  try {
    const sibling = await workspace.client.createWorkspace({
      source: { kind: "directory", path: workspace.repoPath },
      title: "Second workspace",
    });
    expect(sibling.workspace?.projectId).toBe(workspace.projectId);
    await workspace.client.createWorkspace({
      source: { kind: "directory", path: workspace.repoPath },
      title: "No runs workspace",
    });
    await workspace.client.setWorkspaceLabel({
      workspaceId: workspace.workspaceId,
      label: { name: "Verification", color: "red" },
      assigned: true,
    });
    await workspace.client.createAgent({
      provider: "mock",
      model: "ten-second-stream",
      modeId: "load-test",
      cwd: workspace.repoPath,
      workspaceId: workspace.workspaceId,
      title: "Workflow design session",
    });
    const synthesisRun = await start(
      "Synthesis",
      "Review synthesis artifacts",
      workspace.workspaceId,
    );
    const simulationRun = await start(
      "Simulation",
      "Inspect simulation report",
      workspace.workspaceId,
    );
    await start("Branch check", "Check implementation", sibling.workspace!.id);
    await start("Other project check", "Other stage", other.workspaceId);
    const cancelledRun = await start("Stopped workflow", "Stopped stage", other.workspaceId);
    await rpc("workflow.control", {
      id: cancelledRun.id,
      workspaceId: other.workspaceId,
      action: "cancel",
    });
    await expect(
      rpc("workflow.tasks", { workspaceIds: [workspace.workspaceId] }),
    ).resolves.toMatchObject({
      tasks: [
        expect.objectContaining({ workspaceId: workspace.workspaceId }),
        expect.objectContaining({ workspaceId: workspace.workspaceId }),
      ],
    });
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.emulateMedia({ colorScheme: "light" });
    await page.addInitScript(() => {
      for (const prefix of ["@paseo:", "@eda-studio:"]) {
        localStorage.setItem(prefix + "app-settings", JSON.stringify({ theme: "auto" }));
      }
    });
    await gotoAppShell(page);
    const row = headerRow(page, plugin, "workflow");
    const approval = pluginApprovalSheet(page);
    await expect(row.or(approval).first()).toBeVisible({ timeout: 30000 });
    if (await approval.isVisible()) await allowPluginExecution(page);
    await row.click();
    const editor = page.getByTestId("paseo-workflow-studio");
    await expect(editor).toBeVisible();
    await expect(page.getByTestId("workflow-progress")).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Run details", exact: true })).toHaveCount(0);

    const sessionSelect = page.getByTestId("workflow-conversation-select");
    const sessionButton = sessionSelect.getByRole("combobox", {
      name: "Conversation",
      exact: true,
    });
    const sessionMenu = page.getByRole("listbox", { name: "Conversation", exact: true });
    await expect(sessionSelect.locator(".vw-picker-caption")).toHaveCount(0);
    await expect(sessionButton).toHaveText("Conversation");
    await sessionButton.click();
    await expect(
      sessionMenu.getByRole("option", { name: "No conversation selected" }),
    ).toHaveAttribute("aria-selected", "true");
    const lightSessionMenu = await sessionMenu.evaluate(
      (menu) => getComputedStyle(menu).backgroundColor,
    );
    await sessionMenu.getByRole("option", { name: "Workflow design session" }).click();
    await expect(sessionButton).toHaveText("Workflow design session");
    await page.emulateMedia({ colorScheme: "dark" });
    await sessionButton.click();
    await expect(
      sessionMenu.getByRole("option", { name: "Workflow design session" }),
    ).toHaveAttribute("aria-selected", "true");
    await expect(sessionMenu).not.toHaveCSS("background-color", lightSessionMenu);
    await page.screenshot({ path: test.info().outputPath("workflow-session-menu.png") });
    await sessionMenu.getByRole("option", { name: "No conversation selected" }).click();
    await expect(sessionButton).toHaveText("Conversation");
    await page.emulateMedia({ colorScheme: "light" });

    const entry = headerRow(page, plugin, "runs");
    await expect(entry).toContainText("Workflow tasks");
    await page.emulateMedia({ reducedMotion: "reduce" });
    const entrance = await watchLaneEntrance(page);
    await entry.click();
    const board = page.getByTestId("workflow-runs-board");
    const list = page.getByTestId("workflow-run-list");
    const details = page.getByTestId("workflow-run-details");
    const fullPage = page.getByTestId("workflow-task-detail-page");
    const synthesis = list.getByRole("button", { name: /^Synthesis/ });
    const simulation = list.getByRole("button", { name: /^Simulation/ });
    const branch = list.getByRole("button", { name: /^Branch check/ });
    const remote = list.getByRole("button", { name: /^Other project check/ });
    const search = board.getByRole("textbox", { name: "Search workflow tasks" });

    await expect(synthesis).toContainText("0/2");
    await expect(simulation).toBeVisible();
    await expect(branch).toBeVisible();
    await expect(remote).toBeVisible();
    await expect(fullPage).toHaveCount(0);
    await page.emulateMedia({ reducedMotion: "no-preference" });
    await page.screenshot({ path: test.info().outputPath("workflow-tasks-board.png") });

    const agentMenu = board.getByRole("button", { name: "Agent", exact: true });
    await agentMenu.click();
    const mock = board
      .getByRole("menu", { name: "Agent" })
      .getByRole("menuitem", { name: "mock", exact: true });
    await mock.click();
    await expect(mock).toHaveAttribute("aria-checked", "true");
    await agentMenu.press("Escape");

    const labelMenu = board.getByRole("button", { name: "Labels", exact: true });
    await labelMenu.click();
    const labelOptions = board.getByRole("menu", { name: "Labels", exact: true });
    const verification = labelOptions.getByRole("menuitem", { name: "Verification" });
    await verification.click();
    await expect(branch).toHaveCount(0);
    await expect(remote).toHaveCount(0);
    await expect(simulation).toBeVisible();
    await verification.click();
    await labelMenu.press("Escape");
    await expect(branch).toBeVisible();

    const empty = board.getByRole("switch", { name: "Hide empty columns" });
    await empty.click();
    const strip = list.getByTestId("workflow-task-lane-strip-running");
    await expect(strip).toBeVisible();
    await expect.poll(async () => (await strip.boundingBox())?.width).toBe(40);
    await empty.click();
    await expect(list.getByTestId("workflow-task-lane-running")).toBeVisible();
    const frames = await entrance.evaluate((stop) => stop());
    await entrance.dispose();
    expect(frames.length).toBeGreaterThan(0);
    expect(
      frames.every((sample) => sample.every((lane) => lane.opacity === 1 && !lane.x && !lane.y)),
    ).toBe(true);

    const stages = board.getByRole("switch", { name: "Show stages on cards" });
    await stages.click();
    await expect(simulation.getByTestId("workflow-card-stage-preview")).toContainText(
      "Inspect simulation report",
    );
    await stages.click();
    await expect(simulation.getByTestId("workflow-card-stage-preview")).toHaveCount(0);

    const stopped = list.getByRole("button", { name: /^Stopped workflow/ });
    await expect(stopped).toHaveCount(0);
    const cancellations = board.getByRole("switch", { name: "Show cancelled workflows" });
    await cancellations.click();
    await expect(
      list
        .getByTestId("workflow-task-lane-cancelled")
        .getByRole("button", { name: /^Stopped workflow/ }),
    ).toBeVisible();
    await cancellations.click();
    await expect(stopped).toHaveCount(0);

    const waitLane = list.getByTestId("workflow-task-lane-waiting");
    await board.getByRole("button", { name: "Last 24 hours" }).click();
    await expect(board.getByRole("button", { name: "Last 24 hours" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    await board.getByRole("button", { name: "Last 7 days" }).click();

    const sort = board.getByRole("button", { name: "Sort", exact: true });
    await sort.click();
    const sortMenu = board.getByRole("menu", { name: "Sort" });
    await sortMenu.getByRole("menuitem", { name: "Title", exact: true }).hover();
    await sortMenu.getByRole("menuitem", { name: "Title A–Z" }).click();
    const waitingCards = waitLane.getByRole("button", {
      name: /^(Branch check|Other project check|Simulation|Synthesis)/,
    });
    await expect(waitingCards.first()).toHaveText(/Branch check/);
    await expect(waitingCards.last()).toHaveText(/Synthesis/);
    await board.getByRole("button", { name: "Clear filters" }).click();

    await search.fill("no-such-workflow-123");
    await board.getByRole("button", { name: "Show all runs", exact: true }).click();
    await expect(search).toHaveValue("");
    await search.fill("synth");
    await expect(synthesis).toBeVisible();
    await expect(simulation).toHaveCount(0);
    await search.clear();

    const projectTrigger = board.getByRole("button", { name: "Project", exact: true });
    await projectTrigger.click();
    const projectMenu = board.getByRole("menu", { name: "Project", exact: true });
    const projectPanel = projectMenu.getByTestId("menu-panel");
    await expect(projectPanel).toHaveCSS("animation-duration", "0.1s");
    const projectSearch = projectMenu.getByRole("textbox", { name: "Search", exact: true });
    await expect(projectSearch).toBeFocused();
    const projectRow = projectMenu.getByRole("menuitem", {
      name: workspace.projectDisplayName,
      exact: true,
    });
    await expect(projectRow.getByTestId("project-icon-generated")).toBeVisible();
    await expect(projectRow).toContainText("3");
    await expect(projectRow).toContainText(/\/tmp\//);
    await page.screenshot({ path: test.info().outputPath("workflow-project-menu.png") });
    await projectSearch.fill("no-such-project");
    await expect(projectMenu.getByText("No matches", { exact: true })).toBeVisible();
    await projectSearch.press("Escape");
    await expect(projectSearch).toHaveValue("");
    await projectSearch.fill(workspace.projectDisplayName);
    await expect(projectMenu.getByRole("menuitem")).toHaveCount(1);
    await projectSearch.press("Enter");
    await expect(projectRow).toHaveAttribute("aria-checked", "true");
    await expect(branch).toBeVisible();
    await expect(remote).toHaveCount(0);
    await projectSearch.press("Escape");
    await projectSearch.press("Escape");
    await expect(projectMenu).toHaveCount(0);

    const workspaceTrigger = board.getByRole("button", { name: "Workspace", exact: true });
    await workspaceTrigger.click();
    const workspaceMenu = board.getByRole("menu", { name: "Workspace", exact: true });
    const workspaceSearch = workspaceMenu.getByRole("textbox", { name: "Search", exact: true });
    const showAll = workspaceMenu.getByRole("menuitem", { name: "Show all", exact: true });
    const emptyWorkspace = workspaceMenu.getByRole("menuitem", {
      name: "No runs workspace",
      exact: true,
    });
    await expect(showAll).toHaveAttribute("aria-checked", "true");
    await expect(emptyWorkspace).toContainText("0");
    await expect(emptyWorkspace).toHaveAttribute("aria-checked", "true");
    await emptyWorkspace.click();
    await expect(emptyWorkspace).toHaveAttribute("aria-checked", "false");
    await showAll.click();
    await expect(emptyWorkspace).toHaveCount(0);
    await showAll.click();
    await expect(emptyWorkspace).toBeVisible();
    await workspaceSearch.fill(`${workspace.projectDisplayName} second`);
    const siblingWorkspace = workspaceMenu.getByRole("menuitem", {
      name: "Second workspace",
      exact: true,
    });
    await expect(siblingWorkspace).toHaveAttribute("aria-checked", "true");
    await expect(
      workspaceMenu.getByRole("menuitem", { name: "Run workspace", exact: true }),
    ).toHaveCount(0);
    await siblingWorkspace.click();
    await expect(siblingWorkspace).toHaveAttribute("aria-checked", "false");
    await workspaceSearch.press("Escape");
    await workspaceSearch.press("Escape");
    await expect(workspaceMenu).toHaveCount(0);
    await expect(synthesis).toBeVisible();
    await expect(branch).toHaveCount(0);

    await search.fill("synth");
    const offsets = page.evaluate(async () => {
      const boardElement = document.querySelector('[data-testid="workflow-runs-board"]')!;
      const samples: number[] = [];
      const deadline = performance.now() + 1800;
      while (performance.now() < deadline) {
        await new Promise(requestAnimationFrame);
        const detail = document.querySelector('[data-testid="workflow-task-detail-page"]');
        if (!detail) continue;
        samples.push(
          detail.getBoundingClientRect().left - boardElement.getBoundingClientRect().left,
        );
        if (samples.length > 1 && Math.abs(samples[samples.length - 1]!) < 2) break;
      }
      return samples;
    });
    await synthesis.click();
    const movement = await offsets;
    expect(movement.some((left) => left > 30)).toBe(true);
    expect(Math.abs(movement[movement.length - 1]!)).toBeLessThan(2);

    await expect(details.getByRole("heading", { name: "Workflow information" })).toBeVisible();
    await expect(details.getByRole("heading", { name: "Workflow diagram" })).toBeVisible();
    await expect(details.getByRole("heading", { name: "Workflow stages" })).toBeVisible();
    await expect(details.getByText(synthesisRun.id, { exact: true })).toBeVisible();
    await expect(
      fullPage.getByRole("button", { name: "Open coordinator conversation" }),
    ).toBeVisible();
    const boardBox = await board.boundingBox();
    const detailBox = await fullPage.boundingBox();
    expect(detailBox?.width).toBeCloseTo(boardBox!.width, 0);
    expect(detailBox?.height).toBeCloseTo(boardBox!.height, 0);
    await page.screenshot({ path: test.info().outputPath("workflow-tasks-detail.png") });

    await fullPage.getByRole("button", { name: "Resume workflow", exact: true }).click();
    await expect(details.getByRole("progressbar", { name: "Overall progress" })).toHaveAttribute(
      "aria-valuenow",
      "100",
      { timeout: 10000 },
    );
    await fullPage.getByRole("button", { name: "Back to workflow tasks", exact: true }).click();
    await expect(fullPage).toHaveCount(0);
    await expect(search).toHaveValue("synth");
    await expect(
      list.getByTestId("workflow-task-lane-finished").getByRole("button", { name: /^Synthesis/ }),
    ).toHaveAttribute("aria-current", "true");

    await page.setViewportSize({ width: 420, height: 850 });
    await page.emulateMedia({ colorScheme: "dark", reducedMotion: "reduce" });
    await search.fill("simulation");
    const compactToolbar = board.getByTestId("workflow-task-view-controls");
    await expect(compactToolbar.getByRole("button", { name: "Workspace" })).toBeVisible();
    await compactToolbar.getByRole("button", { name: "Project", exact: true }).click();
    const compactMenu = board.getByRole("menu", { name: "Project", exact: true });
    await expect(compactMenu.getByTestId("menu-panel")).toHaveCSS("animation-name", "none");
    expect(
      await compactMenu.evaluate((menu) => {
        const field = menu.querySelector("input")!.getBoundingClientRect();
        return menu.contains(
          document.elementFromPoint(field.x + field.width / 2, field.y + field.height / 2),
        );
      }),
    ).toBe(true);
    await page.screenshot({ path: test.info().outputPath("workflow-project-menu-narrow.png") });
    await compactMenu.getByRole("textbox", { name: "Search" }).press("Escape");
    expect(
      await compactToolbar.evaluate((toolbar) => toolbar.scrollWidth <= toolbar.clientWidth + 1),
    ).toBe(true);
    const mobileLanes = board.getByTestId("workflow-mobile-lanes");
    await expect(mobileLanes.getByText("Running", { exact: true })).toBeVisible();
    await expect(mobileLanes.getByText("Cancelled", { exact: true })).toBeVisible();
    expect(
      await mobileLanes.evaluate(
        (element) =>
          element.scrollWidth <= element.clientWidth + 1 &&
          element.getBoundingClientRect().height < 60,
      ),
    ).toBe(true);
    await page.screenshot({ path: test.info().outputPath("workflow-tasks-narrow-board.png") });
    await list.getByRole("button", { name: /^Waiting workflows/ }).click();
    await simulation.click();
    await expect(details.getByRole("heading", { name: "Workflow stages" })).toBeVisible();
    await page.screenshot({ path: test.info().outputPath("workflow-tasks-narrow.png") });
    await fullPage.getByRole("button", { name: "Back to workflow tasks", exact: true }).click();
    await expect(fullPage).toHaveCount(0);
    await expect(search).toHaveValue("simulation");

    await page.setViewportSize({ width: 1440, height: 900 });
    await simulation.click();
    await fullPage.getByRole("button", { name: "Open workflow", exact: true }).click();
    await expect(page).toHaveURL(new RegExp(`/surface/workflow.*${simulationRun.id}`));
    await expect(page.getByTestId("workflow-progress").filter({ visible: true })).toHaveCount(0);
    await expect(
      page
        .frameLocator('[data-testid="paseo-workflow-studio"]:visible')
        .getByRole("button", { name: /Inspect simulation report/ }),
    ).toBeVisible();

    await headerRow(page, plugin, "runs").click();
    const returnedBoard = board.filter({ visible: true });
    await returnedBoard.getByRole("textbox", { name: "Search workflow tasks" }).fill("Simulation");
    await returnedBoard.getByRole("button", { name: /^Simulation/ }).click();
    await returnedBoard.getByRole("button", { name: "Open coordinator conversation" }).click();
    await expect(page.getByText("Simulation · Coordinator", { exact: true }).first()).toBeVisible();
  } finally {
    await other.cleanup();
    await workspace.cleanup();
  }
});

async function expectInlinePicker(field: Locator, label: string, title: string) {
  const caption = field.locator(".vw-picker-caption");
  const button = field.getByRole("combobox", { name: label, exact: true });
  await expect(button.locator(".vw-picker-label")).toHaveText(title);
  if (label === "Conversation") {
    await expect(caption).toHaveCount(0);
    return;
  }
  await expect(caption).toHaveText(label);
  const captionBox = await caption.boundingBox();
  const buttonBox = await button.boundingBox();
  expect(captionBox).not.toBeNull();
  expect(buttonBox).not.toBeNull();
  const gap = buttonBox!.x - (captionBox!.x + captionBox!.width);
  expect(gap).toBeGreaterThanOrEqual(0);
  expect(gap).toBeLessThanOrEqual(10);
  expect(captionBox!.y + captionBox!.height / 2).toBeCloseTo(
    buttonBox!.y + buttonBox!.height / 2,
    0,
  );
  expect(
    await button
      .locator(".vw-picker-label")
      .evaluate((element) => element.scrollWidth <= element.clientWidth + 1),
  ).toBe(true);
}

function distinctCardColors(cards: Locator) {
  return cards.evaluateAll(
    (elements) =>
      new Set(elements.map((element) => getComputedStyle(element).backgroundColor)).size,
  );
}

test.use({
  e2eDaemonConfig: { pluginsEnabled: true },
  e2eDaemonEnvironment: { DSH_HOME: "/missing-dsh-home-for-visual-workflow-test" },
});

function seedProviderSubagents(parentAgentId: string) {
  const home = process.env.E2E_PASEO_HOME;
  if (!home) throw new Error("The browser test requires an isolated daemon.");
  const database = new DatabaseSync(join(home, "paseo.db"));
  try {
    const insert = database.prepare(
      "INSERT INTO timeline_scopes " +
        "(agent_id, subagent_id, epoch, next_seq, min_seq, active_count, active_max_seq_end, retirement_count, descriptor, child_retired) " +
        "VALUES (?, ?, 'initial', 1, 1, 0, 0, 0, ?, ?)",
    );
    const timestamp = "2026-01-01T12:00:00.000Z";
    for (const [id, parentSubagentId, title, retired] of [
      ["provider-review", null, "Provider reviewer", 0],
      ["provider-nested", "provider-review", "Nested provider reviewer", 0],
      ["provider-retired", null, "Retired provider reviewer", 1],
    ] as const) {
      insert.run(
        parentAgentId,
        id,
        JSON.stringify({
          id,
          parentAgentId,
          parentSubagentId,
          title,
          description: null,
          toolCallId: null,
          provider: "mock",
          status: "completed",
          createdAt: timestamp,
          updatedAt: timestamp,
        }),
        retired,
      );
    }
  } finally {
    database.close();
  }
}

test("keeps a workflow draft across theme changes and transfers its saved JSON file", async ({
  page,
  e2eWorkerClient,
}) => {
  test.setTimeout(90000);
  const workspace = await seedWorkspace({
    repoPrefix: "visual-workflow-",
    title: "Workflow project",
  });
  try {
    const draft = template.parse(
      await e2eWorkerClient.invokePluginRpc(plugin, "workflow.new", { name: "Check the report" }),
    );
    await e2eWorkerClient.invokePluginRpc(plugin, "workflow.new", { name: "Confirm the handoff" });
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.emulateMedia({ colorScheme: "light" });
    await page.addInitScript(() => {
      localStorage.setItem("@paseo:app-settings", JSON.stringify({ theme: "auto" }));
    });
    await gotoAppShell(page);

    const row = headerRow(page, plugin, "workflow");
    const approval = pluginApprovalSheet(page);
    await expect(row.or(approval).first()).toBeVisible({ timeout: 30000 });
    if (await approval.isVisible()) {
      await allowPluginExecution(page);
    }
    await expect(row).toBeVisible({ timeout: 30000 });
    await expect(row).toContainText("Workflows");
    const worker = page.waitForEvent("worker", (event) => event.url().startsWith("blob:"));
    await row.click();

    await expect(page.getByTestId("workflow-project-select")).toContainText(
      workspace.projectDisplayName,
    );
    await expect(page.getByTestId("workflow-conversation-select")).toContainText("Conversation");
    await expect(page.getByText("DSH session", { exact: true })).toHaveCount(0);
    const projectPicker = page.getByRole("combobox", { name: "Project", exact: true });
    await projectPicker.click();
    const projectMenu = page.getByRole("listbox", { name: "Project", exact: true });
    await expect(projectMenu).toBeVisible();
    const lightMenu = await projectMenu.evaluate(
      (element) => getComputedStyle(element).backgroundColor,
    );
    await projectPicker.press("Escape");

    const iframe = page.frameLocator('[data-testid="paseo-workflow-studio"]');
    const document = iframe.locator("html");
    await expect(document).toHaveCSS("color-scheme", "light");
    const surface = () =>
      document.evaluate((element) =>
        getComputedStyle(element).getPropertyValue("--paseo-surface0").trim(),
      );
    const light = await surface();
    const team = iframe.getByRole("tab", { name: "Team management", exact: true });
    await expect(team).toBeVisible();
    await team.click();
    const lineage = iframe.getByRole("tab", { name: "Lineage graph" });
    await expect(lineage).toHaveAttribute("aria-selected", "true");
    await expect(iframe.getByRole("status")).toHaveText(
      "Choose a conversation to see its subagents.",
    );
    await lineage.press("ArrowRight");
    await expect(iframe.getByRole("tab", { name: "Workflow diagram" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    await iframe.getByRole("tab", { name: "Workflows", exact: true }).click();
    const view = iframe.getByRole("combobox", { name: "Workflow view" });
    await expect(view).toContainText("Workflow canvas");
    await view.click();
    const viewChoices = iframe.getByRole("listbox", { name: "Workflow view" });
    await expect(viewChoices.getByRole("option", { name: "Workflow canvas" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    await view.press("ArrowDown");
    await view.press("Enter");
    await expect(view).toContainText("API services");
    await view.click();
    await viewChoices.getByRole("option", { name: "Workflow canvas" }).click();
    await expect(viewChoices).toHaveCount(0);
    const otherTemplate = iframe.getByRole("button", { name: /Confirm the handoff/ });
    const currentTemplate = iframe.getByRole("button", { name: /Check the report/ });
    await otherTemplate.click();
    await expect(otherTemplate).toHaveAttribute("aria-current", "true");
    await currentTemplate.click();
    await expect(currentTemplate).toHaveAttribute("aria-current", "true");
    await expect(otherTemplate).not.toHaveAttribute("aria-current", "true");
    await expect(iframe.locator("[data-routing]")).toHaveAttribute("data-routing", "ready");
    const cards = iframe.locator(".wf-graph__node .wf-node");
    await expect.poll(() => distinctCardColors(cards)).toBe(3);
    await expect(iframe.getByRole("button", { name: "WF tool groups", exact: true })).toHaveCount(
      0,
    );
    expect((await worker).url()).toMatch(/^blob:/);
    const inspector = iframe.locator(".wf-inspector");
    const name = inspector.getByRole("textbox", { name: "Name", exact: true });
    await expect(name).toHaveValue("Check the report");
    await name.fill("Review the report");

    await page.emulateMedia({ colorScheme: "dark" });
    await expect(document).toHaveCSS("color-scheme", "dark");
    await expect.poll(surface).not.toBe(light);
    await expect.poll(() => distinctCardColors(cards)).toBe(3);
    await projectPicker.click();
    await expect(projectMenu).toBeVisible();
    await expect(projectMenu).not.toHaveCSS("background-color", lightMenu);
    await projectPicker.press("Escape");
    await expect(name).toHaveValue("Review the report");
    const save = inspector.getByRole("button", { name: "Save changes", exact: true });
    const savedToast = iframe.locator(".wf-toast.is-success").filter({ hasText: /^Saved$/ });
    await expect(
      e2eWorkerClient.invokePluginRpc(plugin, "workflow.save", {
        template: { ...draft, description: "A change from another editor." },
      }),
    ).resolves.toMatchObject({ applied: true });
    await save.click();
    await expect(iframe.getByRole("alert").filter({ hasText: /Save conflict/ })).toBeVisible();
    await expect(savedToast).toHaveCount(0);
    await expect(name).toHaveValue("Review the report");
    await save.click();
    await expect(savedToast).toBeVisible();
    await expect(iframe.getByRole("button", { name: /Review the report/ })).toHaveAttribute(
      "aria-current",
      "true",
    );
    await expect(savedToast).toHaveCount(0, { timeout: 5000 });
    await otherTemplate.click();
    await iframe.getByRole("button", { name: /Review the report/ }).click();
    await expect(name).toHaveValue("Review the report");
    await expect(iframe.getByRole("button", { name: /Review the report/ })).toHaveAttribute(
      "aria-current",
      "true",
    );

    await expect
      .poll(async () =>
        e2eWorkerClient.invokePluginRpc(plugin, "workflow.list", {
          workspaceId: workspace.workspaceId,
        }),
      )
      .toMatchObject({
        templates: expect.arrayContaining([expect.objectContaining({ name: "Review the report" })]),
      });

    await test.step("download the saved template and import it as a copy", async () => {
      const [download] = await Promise.all([
        page.waitForEvent("download"),
        iframe.getByRole("button", { name: "Export JSON", exact: true }).click(),
      ]);
      expect(download.suggestedFilename()).toBe("Review the report.json");
      const bytes = await readFile(await download.path());
      expect(JSON.parse(bytes.toString("utf8"))).toMatchObject({
        workflow: {
          name: "Review the report",
          nodes: expect.any(Array),
          lines: expect.any(Array),
        },
      });

      await iframe.locator('input[type="file"][accept=".json,application/json"]').setInputFiles({
        name: download.suggestedFilename(),
        mimeType: "application/json",
        buffer: bytes,
      });
      await iframe.getByRole("button", { name: "Import as copy", exact: true }).click();
      await expect(iframe.getByRole("button", { name: /Review the report \(2\)/ })).toBeVisible();
    });
  } finally {
    await workspace.cleanup();
  }
});

test("shows existing subagents and a conversation's recorded workflow in Team management", async ({
  page,
  e2eWorkerClient,
}) => {
  test.setTimeout(90000);
  const workspace = await seedWorkspace({ repoPrefix: "workflow-team-", title: "main" });
  const otherWorkspace = await seedWorkspace({ repoPrefix: "workflow-other-", title: "main" });
  const projectTitle = "Verification project";
  const otherProjectTitle = "Timing project";
  const rpc = (name: string, args: Record<string, unknown>) =>
    e2eWorkerClient.invokePluginRpc(plugin, name, args);
  const call = (endpoint: string, args: Record<string, unknown>) =>
    rpc("workbench.call", { endpoint, args });
  try {
    await workspace.client.renameProject(workspace.projectId, projectTitle);
    await otherWorkspace.client.renameProject(otherWorkspace.projectId, otherProjectTitle);
    const sibling = await workspace.client.createWorkspace({
      source: { kind: "directory", path: workspace.repoPath },
      title: "main",
    });
    expect(sibling.workspace?.projectId).toBe(workspace.projectId);
    expect(sibling.workspace?.id).not.toBe(workspace.workspaceId);
    const options = {
      provider: "mock",
      model: "ten-second-stream",
      modeId: "load-test",
      cwd: workspace.repoPath,
      workspaceId: workspace.workspaceId,
    };
    const leadTitle = "Review coordinator for verification and release";
    const lead = await workspace.client.createAgent({ ...options, title: leadTitle });
    const child = await workspace.client.createAgent({
      ...options,
      title: "Independent reviewer",
      labels: { "paseo.parent-agent-id": lead.id },
    });
    const unrelated = await workspace.client.createAgent({
      ...options,
      title: "Separate conversation",
    });
    const main = await workspace.client.createAgent({
      ...options,
      workspaceId: sibling.workspace!.id,
      title: "main",
    });
    const mainChild = await workspace.client.createAgent({
      ...options,
      workspaceId: sibling.workspace!.id,
      title: "Sibling reviewer",
      labels: { "paseo.parent-agent-id": main.id },
    });
    seedProviderSubagents(lead.id);
    const doc = template.parse(await rpc("workflow.new", { name: "Review workflow" }));
    const flow = {
      ...doc,
      nodes: doc.nodes.map((node) =>
        node.kind === "agent" ? { ...node, data: { ...node.data, label: "Check report" } } : node,
      ),
    };
    expect(await call("putWorkflow", { sessionId: lead.id, flow })).toMatchObject({ ok: true });

    await page.setViewportSize({ width: 1440, height: 900 });
    await openAgentRoute(page, { workspaceId: workspace.workspaceId, agentId: lead.id });
    const row = headerRow(page, plugin, "workflow");
    const approval = pluginApprovalSheet(page);
    await expect(row.or(approval).first()).toBeVisible({ timeout: 30000 });
    if (await approval.isVisible()) await allowPluginExecution(page);
    await row.click();
    const conversation = page.getByTestId("workflow-conversation-select");
    const projectControl = page.getByTestId("workflow-project-select");
    await expect(conversation).toBeVisible();
    await expectInlinePicker(projectControl, "Project", projectTitle);
    await expectInlinePicker(conversation, "Conversation", "Conversation");
    const projectPicker = projectControl.getByRole("combobox", { name: "Project" });
    await projectPicker.click();
    const projectMenu = page.getByRole("listbox", { name: "Project" });
    const firstProject = projectMenu.getByRole("option", { name: projectTitle, exact: true });
    const secondProject = projectMenu.getByRole("option", { name: otherProjectTitle, exact: true });
    await expect(firstProject).toHaveCount(1);
    await expect(firstProject).toHaveAttribute("aria-selected", "true");
    await expect(projectMenu.getByRole("option", { name: /main/ })).toHaveCount(0);
    await secondProject.click();
    await expectInlinePicker(projectControl, "Project", otherProjectTitle);
    await conversation.getByRole("combobox", { name: "Conversation" }).click();
    const sessionList = page.getByRole("listbox", { name: "Conversation" });
    await expect(sessionList.getByRole("option")).toHaveCount(1);
    await conversation.getByRole("combobox", { name: "Conversation" }).press("Escape");
    await projectPicker.click();
    await firstProject.click();
    await expectInlinePicker(projectControl, "Project", projectTitle);
    await conversation.getByRole("combobox", { name: "Conversation" }).click();
    await expect(sessionList.getByRole("option", { name: "main", exact: true })).toBeVisible();
    await sessionList.getByRole("option", { name: "Separate conversation" }).click();
    await expectInlinePicker(conversation, "Conversation", "Separate conversation");

    const iframe = page.frameLocator('[data-testid="paseo-workflow-studio"]');
    await iframe.getByRole("tab", { name: "Team management" }).click();
    const directory = iframe.getByRole("navigation", { name: "Project conversations" });
    await expect(directory.getByRole("button")).toHaveCount(3);
    await expect(directory.getByRole("button", { name: "Independent reviewer" })).toHaveCount(0);
    await expect(directory.getByRole("button", { name: "Sibling reviewer" })).toHaveCount(0);
    await directory.getByRole("button", { name: "main", exact: true }).click();
    await expectInlinePicker(conversation, "Conversation", "main");
    await expect(iframe.locator(`[data-wf-node-id="${mainChild.id}"]`)).toBeVisible();
    await directory.getByRole("button", { name: "Separate conversation" }).click();
    await expect(conversation).toContainText("Separate conversation");
    const separateLineage = iframe.getByRole("tabpanel", { name: "Lineage graph" });
    const selectedRoot = separateLineage.locator(`[data-wf-node-id="${unrelated.id}"]`);
    const noTeam = separateLineage
      .getByRole("status")
      .filter({ hasText: "This conversation has no team members." });
    await expect(selectedRoot.or(noTeam)).toBeVisible();
    await expect(
      separateLineage.locator(`[data-wf-node-id]:not([data-wf-node-id="${unrelated.id}"])`),
    ).toHaveCount(0);
    await directory.getByRole("button", { name: leadTitle }).click();
    await expectInlinePicker(conversation, "Conversation", leadTitle);
    await page.setViewportSize({ width: 820, height: 900 });
    await expectInlinePicker(projectControl, "Project", projectTitle);
    await expectInlinePicker(conversation, "Conversation", leadTitle);
    await page.setViewportSize({ width: 1440, height: 900 });
    const preview = iframe.locator(".paseo-team-preview");
    const reviewer = preview.locator(`[data-wf-node-id="${child.id}"]`);
    await expect(reviewer).toBeVisible();
    await expect(preview.locator(`[data-wf-node-id="${lead.id}"]`)).toBeVisible();
    await expect(preview.getByText("Provider reviewer", { exact: true })).toBeVisible();
    await expect(preview.getByText("Nested provider reviewer", { exact: true })).toBeVisible();
    await expect(iframe.getByText("Retired provider reviewer", { exact: true })).toHaveCount(0);
    const details = iframe.getByRole("complementary", { name: "Diagram items" });
    await expect(details.getByText("No shared tasks")).toBeVisible();
    await reviewer.click();
    await expect(details.getByRole("button", { name: "Open Paseo conversation" })).toBeVisible();
    const setting = details.getByRole("group", { name: "Conversation settings" });
    const model = setting.getByRole("combobox", { name: "Model", exact: true });
    await expect(model).toBeEnabled();
    await model.click();
    await iframe.getByRole("option", { name: "Five minute stream", exact: true }).click();
    await expect(
      iframe.getByRole("status").filter({ hasText: "Conversation settings saved" }),
    ).toBeVisible();
    const agentSettings = () =>
      call("teamAgentSettings", {
        workspaceId: workspace.workspaceId,
        sessionId: lead.id,
        agentId: child.id,
      });
    await expect(agentSettings()).resolves.toMatchObject({
      ok: true,
      value: { model: "five-minute-stream" },
    });
    await page.emulateMedia({ reducedMotion: "no-preference" });
    await iframe.getByRole("button", { name: "Collapse node details" }).click();
    await expect(details).toBeHidden();
    await iframe.getByRole("button", { name: "Expand node details" }).click();
    await expect(details).toHaveCSS("animation-name", "paseo-team-details-in");
    await expect(model).toContainText("Five minute stream");
    await page.emulateMedia({ reducedMotion: "reduce" });
    await expect(details).toHaveCSS("animation-name", "none");
    await page.screenshot({ path: test.info().outputPath("workflow-lineage-settings.png") });

    await iframe.getByRole("tab", { name: "Workflows", exact: true }).click();
    const workflowCards = iframe.getByRole("button", { name: /Review workflow/ });
    await expect(workflowCards).toHaveCount(2);
    await workflowCards.first().click();
    await expect(workflowCards.first()).toHaveAttribute("aria-current", "true");
    await expect(workflowCards.last()).not.toHaveAttribute("aria-current", "true");
    await iframe.getByRole("tab", { name: "Team management", exact: true }).click();
    await iframe.getByRole("tab", { name: "Workflow diagram" }).click();
    await expect(
      iframe.getByText("This conversation has no workflow runs or shared tasks."),
    ).toBeVisible();
    const started = await call("run", {
      sessionId: lead.id,
      id: doc.id,
      prompt: "Review the report.",
    });
    expect(started, JSON.stringify(started)).toMatchObject({ ok: true });
    const result = z
      .object({
        ok: z.literal(true),
        value: z.object({ runId: z.string() }),
      })
      .parse(started);
    await expect(iframe.getByRole("combobox", { name: "Workflow run" })).toContainText(
      "Review workflow",
    );
    await expect(preview.getByText("Check report", { exact: true })).toBeVisible();
    await expect
      .poll(() => call("runStatus", { sessionId: lead.id, runId: result.value.runId }), {
        timeout: 20000,
      })
      .toMatchObject({ ok: true, value: { status: "completed" } });
    await details.getByRole("button", { name: /Check report/ }).click();
    await expect(details.getByRole("button", { name: "Open Paseo conversation" })).toBeVisible();

    await test.step("open an existing member and show its team by clicking the header", async () => {
      await iframe.getByRole("tab", { name: "Lineage graph" }).click();
      await details.getByRole("button", { name: /Independent reviewer/ }).click();
      await details.getByRole("button", { name: "Open Paseo conversation" }).click();
      const header = page.getByRole("button", { name: "Agent Team", exact: true });
      const sidebar = page.getByTestId("workflow-team-sidebar").filter({ visible: true });
      await header.hover();
      await expect(sidebar).toHaveCount(0);
      await header.click();
      await expect(sidebar).toHaveCount(1);
      await expect(sidebar.getByText("No shared tasks", { exact: true })).toBeVisible();
    });
  } finally {
    await otherWorkspace.cleanup();
    await workspace.cleanup();
  }
});
