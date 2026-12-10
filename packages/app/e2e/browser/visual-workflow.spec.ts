import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { Locator } from "@playwright/test";
import { z } from "zod";
import { template } from "../../../../plugins/visual-workflow/shared/workflows";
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

test("opens a dedicated stage view and tracks concurrent workflow runs", async ({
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
  }

  try {
    await start("Synthesis", "Review synthesis artifacts", workspace.workspaceId);
    await start("Simulation", "Inspect simulation report", workspace.workspaceId);
    await start("Unrelated project run", "Other stage", other.workspaceId);
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.emulateMedia({ colorScheme: "light" });
    await page.addInitScript(() => {
      for (const prefix of ["@paseo:", "@eda-studio:"]) {
        localStorage.setItem(prefix + "app-settings", JSON.stringify({ theme: "auto" }));
      }
    });
    await gotoAppShell(page);
    await page.evaluate(() => {
      for (const storageKey of Object.keys(localStorage)) {
        const value = localStorage.getItem(storageKey);
        if (storageKey.startsWith("@paseo:") && value !== null) {
          localStorage.setItem(storageKey.replace("@paseo:", "@eda-studio:"), value);
        }
      }
    });
    await page.reload();
    const row = headerRow(page, plugin, "workflow");
    const approval = pluginApprovalSheet(page);
    await expect(row.or(approval).first()).toBeVisible({ timeout: 30000 });
    if (await approval.isVisible()) await allowPluginExecution(page);
    await row.click();
    const projectPicker = page.getByRole("combobox", { name: "Project", exact: true });
    await projectPicker.click();
    await page
      .getByRole("listbox", { name: "Project", exact: true })
      .getByRole("option", { name: workspace.projectDisplayName, exact: true })
      .click();
    await expect(page.getByText("Review synthesis artifacts", { exact: true })).toHaveCount(0);
    await page.getByRole("button", { name: "Workflow runs", exact: true }).click();

    const list = page.getByTestId("workflow-run-list");
    const details = page.getByTestId("workflow-run-details");
    const synthesis = list.getByRole("button", { name: /^Synthesis/ });
    const simulation = list.getByRole("button", { name: /^Simulation/ });
    await expect(list.getByText("Active runs (2)")).toBeVisible();
    await expect(list.getByText("Unrelated project run")).toHaveCount(0);
    await synthesis.click();
    await expect(synthesis).toHaveAttribute("aria-pressed", "true");
    await expect(details.getByText("Review synthesis artifacts")).toBeVisible();
    await expect(details.getByText("Inspect simulation report")).toHaveCount(0);
    await details.getByRole("button", { name: "Resume workflow", exact: true }).click();
    await expect(details.getByText("Estimated progress 100%")).toBeVisible({ timeout: 10000 });
    await expect(list.getByText("Active runs (1)")).toBeVisible();
    await expect(list.getByText("Earlier runs (1)")).toBeVisible();
    await page.screenshot({ path: test.info().outputPath("workflow-runs-desktop.png") });

    await page.setViewportSize({ width: 420, height: 850 });
    await page.emulateMedia({ colorScheme: "dark" });
    await simulation.click();
    await expect(details.getByText("Inspect simulation report")).toBeVisible();
    await expect(details.getByText("Review synthesis artifacts")).toHaveCount(0);
    await details.getByRole("button", { name: "Cancel workflow", exact: true }).click();
    await expect(
      details.getByRole("button", { name: "Confirm workflow cancellation" }),
    ).toBeVisible();
    await details.getByRole("button", { name: "Keep workflow", exact: true }).click();
    await expect(
      details.getByRole("button", { name: "Resume workflow", exact: true }),
    ).toBeVisible();
    await page.screenshot({ path: test.info().outputPath("workflow-runs-narrow.png") });
  } finally {
    await other.cleanup();
    await workspace.cleanup();
  }
});

async function expectInlinePicker(field: Locator, label: string, title: string) {
  const caption = field.getByText(label, { exact: true });
  const button = field.getByRole("combobox", { name: label, exact: true });
  await expect(button.locator(".vw-picker-label")).toHaveText(title);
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
    await e2eWorkerClient.invokePluginRpc(plugin, "workflow.new", { name: "Check the report" });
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
    await row.click();

    await expect(page.getByTestId("workflow-project-select")).toContainText(
      workspace.projectDisplayName,
    );
    await expect(page.getByTestId("workflow-conversation-select")).toContainText(
      "No conversation selected",
    );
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
    const worker = page.waitForEvent("worker");
    await iframe.getByRole("button", { name: /Check the report/ }).click();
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
    await inspector.getByRole("button", { name: "Save changes", exact: true }).click();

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
    await expectInlinePicker(conversation, "Conversation", "No conversation selected");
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
    await expect(iframe.getByText("This conversation has no team members.")).toBeVisible();
    await expect(iframe.locator(`[data-wf-node-id="${unrelated.id}"]`)).toHaveCount(0);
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
      const action = page.getByRole("button", { name: "View team", exact: true });
      await header.hover();
      await expect(action).toBeHidden();
      await header.click();
      await expect(action).toBeVisible();
      await expect(page.getByText("No shared tasks", { exact: true })).toBeVisible();
    });
  } finally {
    await otherWorkspace.cleanup();
    await workspace.cleanup();
  }
});
