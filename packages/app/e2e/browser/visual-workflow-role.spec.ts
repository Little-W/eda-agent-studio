import { template, workflowRun } from "../../../../plugins/visual-workflow/shared/workflows";
import { expect, test } from "../support/fixtures";
import { gotoAppShell } from "../support/helpers/app";
import {
  allowPluginExecution,
  pluginApprovalSheet,
} from "../support/helpers/plugin-execution-approval";
import { headerRow } from "../support/helpers/plugin-sidebar-items";
import { seedWorkspace } from "../support/helpers/seed-client";

const plugin = "visual-workflow";
test.use({ e2eDaemonConfig: { pluginsEnabled: true } });

test("shares role settings and subgraph with the reference node and reports an unmarked run", async ({
  page,
  e2eWorkerClient,
}) => {
  test.setTimeout(120000);
  const workspace = await seedWorkspace({
    repoPrefix: "role-workflow-",
    title: "Role workflow project",
  });
  const rpc = (method: string, input: Record<string, unknown>) =>
    e2eWorkerClient.invokePluginRpc(plugin, method, input);
  const draft = template.parse(await rpc("workflow.new", { name: "Role workflow browser test" }));
  try {
    const proxy = {
      id: "role-proxy",
      kind: "proxy",
      position: { x: 400, y: 260 },
      proxySourceId: "role",
      data: { label: "Reference to role" },
    };
    await rpc("workflow.save", { template: { ...draft, nodes: [...draft.nodes, proxy] } });
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.emulateMedia({ colorScheme: "light" });
    await page.addInitScript(() => {
      localStorage.setItem("@paseo:app-settings", JSON.stringify({ theme: "auto" }));
    });
    await gotoAppShell(page);
    const entry = headerRow(page, plugin, "workflow");
    const approval = pluginApprovalSheet(page);
    await expect(entry.or(approval).first()).toBeVisible({ timeout: 30000 });
    if (await approval.isVisible()) await allowPluginExecution(page);
    await entry.click();

    const frame = page.frameLocator('[data-testid="paseo-workflow-studio"]');
    await frame.getByRole("button", { name: /Role workflow browser test/ }).click();
    const role = frame.locator('[data-wf-node-id="role"]');
    await role.click();
    const nodeSettings = frame.getByTestId("paseo-role-node-settings");
    const savedPrompt = "Read the verification requirements before using the role subgraph.";
    await expect(
      nodeSettings.getByRole("combobox", { name: "Model provider", exact: true }),
    ).toBeVisible();
    await expect(nodeSettings.getByRole("combobox", { name: "Model", exact: true })).toBeVisible();
    await nodeSettings.getByRole("textbox").first().fill("Independent role");
    await nodeSettings
      .getByRole("textbox", { name: "Task stage title" })
      .fill("System integration / top-level assembly");
    await nodeSettings.locator("textarea").first().fill(savedPrompt);
    const cardEntry = role.getByRole("button", { name: "Role subgraph", exact: true });
    await cardEntry.click();
    const dialog = frame.getByRole("dialog", { name: /Role subgraph/ });
    await expect(dialog).toBeVisible();
    await dialog.getByRole("button", { name: "UVM Verification Engineer", exact: true }).click();
    await expect(dialog.getByRole("button", { name: /Prepare UVM project/ })).toBeVisible();
    await dialog.getByRole("button", { name: /Compile and run with VCS/ }).click();
    await dialog.getByRole("textbox", { name: "Tool name", exact: true }).fill("iverilog");
    await dialog
      .getByRole("textbox", { name: "Goal", exact: true })
      .fill("Compile and run the standalone verification test.");
    await dialog.getByRole("button", { name: /Add checklist item/ }).click();
    await dialog
      .getByRole("textbox", { name: "Checklist item 3", exact: true })
      .fill("Read the exit status");
    await dialog.getByRole("button", { name: /Prepare UVM project/ }).click();
    await dialog.getByRole("checkbox", { name: "Compile and run with VCS" }).click();
    await expect(dialog.getByRole("status")).toContainText("would create a cycle");
    await expect(
      dialog.getByRole("checkbox", { name: "Compile and run with VCS" }),
    ).not.toBeChecked();

    await page.screenshot({ path: test.info().outputPath("role-workflow-light.png") });
    await page.emulateMedia({ colorScheme: "dark", reducedMotion: "reduce" });
    await expect(frame.locator("html")).toHaveCSS("color-scheme", "dark");
    await expect(dialog).toHaveCSS("animation-name", "none");
    await page.screenshot({ path: test.info().outputPath("role-workflow-dark.png") });
    await page.setViewportSize({ width: 420, height: 840 });
    await expect(dialog.getByRole("region", { name: "Role workflow canvas" })).toBeVisible();
    await expect(dialog.locator(".paseo-role-body")).toHaveCSS("flex-direction", "column");
    const narrowCanvas = dialog.getByRole("region", { name: "Role workflow canvas" });
    await expect(
      narrowCanvas.getByRole("button", { name: /Compile and run with VCS/ }),
    ).toContainText("Follows · Prepare UVM project");
    await expect(narrowCanvas.locator(".paseo-role-card").last()).toHaveCSS("position", "static");
    expect(
      await narrowCanvas
        .locator(".paseo-role-scroll")
        .evaluate((element) => element.scrollWidth <= element.clientWidth),
    ).toBe(true);

    await page.screenshot({ path: test.info().outputPath("role-workflow-narrow.png") });
    await page.setViewportSize({ width: 1440, height: 900 });
    await dialog.getByRole("button", { name: "Apply to team", exact: true }).click();
    await expect(dialog).toHaveCount(0);
    await frame
      .locator(".wf-inspector")
      .getByRole("button", { name: "Save changes", exact: true })
      .click();
    await expect
      .poll(async () => {
        const saved = template.parse(await rpc("workflow.read", { id: draft.id }));
        return saved.nodes.find(({ id }) => id === "role")?.data.roleWorkflow;
      })
      .toMatchObject({
        preset: "verification-engineer",
        nodes: [
          { id: "prepare" },
          {
            id: "run",
            tool: { name: "iverilog" },
            todos: expect.arrayContaining([
              { id: expect.any(String), title: "Read the exit status" },
            ]),
          },
        ],
      });

    await page.reload();
    await expect(entry).toBeVisible();
    const choice = frame.getByRole("button", { name: /Role workflow browser test/ });
    if (!(await choice.isVisible())) await entry.click();
    await choice.click();
    await frame.locator('[data-wf-node-id="role-proxy"]').click();
    const inspector = frame.locator(".wf-inspector");
    const sourceSettings = inspector.getByRole("group", { name: "Source agent settings" });
    await expect(sourceSettings.getByRole("textbox").first()).toHaveValue("Independent role");
    await expect(sourceSettings.getByRole("textbox", { name: "Task stage title" })).toHaveValue(
      "System integration / top-level assembly",
    );
    const sourcePrompt = sourceSettings.locator("textarea").first();
    await expect(sourcePrompt).toHaveValue(savedPrompt);
    const sharedPrompt = "Review the constraints and report completed verification tasks.";
    await sourcePrompt.fill(sharedPrompt);
    await page.screenshot({ path: test.info().outputPath("role-proxy-settings.png") });
    await inspector.getByTestId("paseo-open-role-subgraph").click();
    await dialog.getByRole("button", { name: /Compile and run with VCS/ }).click();
    await expect(dialog.getByRole("textbox", { name: "Tool name", exact: true })).toHaveValue(
      "iverilog",
    );
    await expect(
      dialog.getByRole("textbox", { name: "Checklist item 3", exact: true }),
    ).toHaveValue("Read the exit status");
    await dialog.getByRole("button", { name: /Back to team/ }).click();
    await inspector.getByRole("button", { name: "Save changes", exact: true }).click();
    await expect
      .poll(async () => {
        const saved = template.parse(await rpc("workflow.read", { id: draft.id }));
        return saved.nodes.find(({ id }) => id === "role")?.data.systemPrompt;
      })
      .toBe(sharedPrompt);
    const saved = template.parse(await rpc("workflow.read", { id: draft.id }));
    expect(saved.nodes.find(({ id }) => id === proxy.id)).toEqual(proxy);

    await page.emulateMedia({ reducedMotion: "no-preference" });
    await headerRow(page, plugin, "runs").click();
    const created = (await rpc("workflow.start", {
      id: draft.id,
      workspaceId: workspace.workspaceId,
      provider: "mock/ten-second-stream",
      prompt: "Verify the saved role subgraph.",
    })) as { id: string };
    const current = () =>
      rpc("workflow.run", { id: created.id, workspaceId: workspace.workspaceId }).then(
        workflowRun.output.parse,
      );
    await page.getByText("Role workflow browser test", { exact: true }).last().click();
    const detail = page.getByTestId("workflow-run-details");
    const diagram = detail.getByTestId("workflow-task-diagram");
    const preview = diagram.getByTestId("workflow-run-canvas").contentFrame();
    const diagramStage = preview.locator('[data-wf-node-id="role"]');
    await expect(preview.locator('[data-wf-node-id="role-proxy"]')).toBeVisible();
    await expect(diagramStage).toHaveAttribute("data-run-status", "running");
    const card = diagramStage.locator(".wf-node");
    const animation = () =>
      card.evaluate((node) => getComputedStyle(node, "::after").animationName);
    expect(await animation()).toBe("paseo-run-canvas-pulse");
    const runningStroke = await card.evaluate((node) => getComputedStyle(node).borderColor);
    await page.screenshot({ path: test.info().outputPath("role-workflow-running.png") });
    await page.emulateMedia({ reducedMotion: "reduce" });
    await expect.poll(animation).toBe("none");
    expect((await current()).status).toBe("running");
    await expect.poll(async () => (await current()).status, { timeout: 36000 }).toBe("failed");
    const run = await current();
    expect(run.steps.role?.roleWork?.phases.prepare?.error).toContain("verified completion marker");
    expect(run.steps.role?.roleWork?.phases.run).toBeUndefined();
    await expect(detail.getByRole("progressbar", { name: "Overall progress" })).toHaveAttribute(
      "aria-valuenow",
      "0",
    );
    const stage = detail.getByTestId("workflow-stage-toggle-role");
    const report = detail.getByTestId("workflow-stage-report-role");
    await expect(stage).toHaveAccessibleName(/System integration \/ top-level assembly/);
    await expect(stage).toHaveAttribute("aria-expanded", "false");
    await stage.click();
    await expect(report).toContainText("verified completion marker");
    await expect(report).toHaveCSS("border-radius", "8px");
    await expect(report).toHaveCSS("border-left-width", "2px");
    await report.screenshot({ path: test.info().outputPath("role-workflow-report-desktop.png") });
    const subgraph = page.getByTestId("workflow-role-run");
    await expect(subgraph).toContainText("Read-only run snapshot");
    await expect(subgraph).toContainText("0 / 2");
    await expect(subgraph.getByRole("button", { name: /Compile and run with VCS/ })).toContainText(
      /pending/i,
    );
    await expect(subgraph).toContainText("verified completion marker");
    await page.screenshot({ path: test.info().outputPath("role-workflow-stage-expanded.png") });
    await stage.click();
    await expect(subgraph).toHaveCount(0);
    await expect(diagramStage).toHaveAccessibleName(/System integration \/ top-level assembly/);
    const doneStroke = await preview
      .locator('[data-wf-node-id="start"] .wf-node')
      .evaluate((node) => getComputedStyle(node).borderColor);
    const pendingStroke = await preview
      .locator('[data-wf-node-id="end"] .wf-node')
      .evaluate((node) => getComputedStyle(node).borderColor);
    expect(new Set([doneStroke, pendingStroke, runningStroke]).size).toBe(3);
    await diagramStage.click();
    await expect(diagram.getByTestId("workflow-role-run")).toContainText(
      "verified completion marker",
    );
    await page.screenshot({ path: test.info().outputPath("role-workflow-diagram-expanded.png") });
    await page.setViewportSize({ width: 420, height: 840 });
    await expect(detail.getByTestId("workflow-task-diagram")).toBeVisible();
    await expect(diagram.getByTestId("workflow-role-run")).toBeVisible();
    await expect(report).toHaveCSS("border-radius", "8px");
    const fits = await report.evaluate((element) => {
      const box = element.getBoundingClientRect();
      const parent = element.parentElement!.getBoundingClientRect();
      return box.left >= parent.left - 1 && box.right <= parent.right + 1;
    });
    expect(fits).toBe(true);
    await report.screenshot({ path: test.info().outputPath("role-workflow-report-narrow.png") });
    await preview.getByRole("button", { name: "Fit to window" }).click();
    await page.screenshot({ path: test.info().outputPath("role-workflow-run-narrow.png") });

    await page.setViewportSize({ width: 1440, height: 900 });
    await page.getByRole("button", { name: "Open workflow", exact: true }).click();
    const instanceFrame = page
      .locator('iframe[data-testid="paseo-workflow-studio"]:visible')
      .last()
      .contentFrame();
    const opened = instanceFrame.locator(`[data-paseo-run-instance="${created.id}"]`);
    await expect(opened).toBeVisible();
    await expect(opened.locator(".wf-canvas")).toHaveClass(/is-readonly/);
    await expect(opened.getByText("Instance: Role workflow browser test")).toBeVisible();
    const openedRole = opened.locator('[data-wf-node-id="role"]');
    await expect(openedRole).toHaveAttribute("data-run-status", "fail");
    await openedRole.click();
    await opened.getByTestId("paseo-open-role-subgraph").click();
    await expect(instanceFrame.getByRole("dialog")).toContainText("verified completion marker");
    await expect(
      instanceFrame.getByRole("button", { name: "Save changes", exact: true }),
    ).toHaveCount(0);
    expect(template.parse(await rpc("workflow.read", { id: draft.id }))).toEqual(saved);
    await page.screenshot({ path: test.info().outputPath("opened-workflow-instance.png") });
  } finally {
    await workspace.cleanup();
  }
});

test("opens the saved workflow instance from its run and preserves the owner and document", async ({
  page,
  e2eWorkerClient,
}) => {
  const workspace = await seedWorkspace({
    repoPrefix: "linked-workflow-",
    title: "Linked workflow project",
  });
  const rpc = (method: string, args: Record<string, unknown>) =>
    e2eWorkerClient.invokePluginRpc(plugin, method, args);
  const call = (endpoint: string, args: Record<string, unknown>) =>
    rpc("workbench.call", { endpoint, args });
  try {
    const source = template.parse(await rpc("workflow.new", { name: "Source template" }));
    const other = template.parse(await rpc("workflow.new", { name: "Other workflow template" }));
    const owner = await workspace.client.createAgent({
      provider: "mock",
      model: "ten-second-stream",
      modeId: "load-test",
      cwd: workspace.repoPath,
      workspaceId: workspace.workspaceId,
      title: "Linked workflow owner",
    });
    const flow = { ...source, id: `instance-${source.id}`, name: "Linked workflow instance" };
    const argumentsForInstance = { id: flow.id, sessionId: owner.id };
    await expect(call("putWorkflow", { ...argumentsForInstance, flow })).resolves.toMatchObject({
      ok: true,
    });
    const otherFlow = { ...flow, id: `other-${source.id}`, name: "Other workflow instance" };
    await expect(
      call("putWorkflow", { sessionId: owner.id, flow: otherFlow }),
    ).resolves.toMatchObject({
      ok: true,
    });
    const saved = await call("getWorkflow", argumentsForInstance);
    const launched = (await call("run", argumentsForInstance)) as {
      ok: boolean;
      value?: { id: string; flowId: string; sessionId: string };
    };
    expect(launched).toMatchObject({
      ok: true,
      value: { flowId: flow.id, sessionId: owner.id },
    });
    const run = launched.value!;
    await page.setViewportSize({ width: 1440, height: 900 });
    await gotoAppShell(page);
    const runs = headerRow(page, plugin, "runs");
    const approval = pluginApprovalSheet(page);
    await expect(runs.or(approval).first()).toBeVisible({ timeout: 30000 });
    if (await approval.isVisible()) await allowPluginExecution(page);
    await runs.click();
    await page.getByText(flow.name, { exact: true }).last().click();
    await page.getByRole("button", { name: "Open workflow", exact: true }).click();
    await expect(page.getByTestId("workflow-context-toolbar").last()).toBeVisible();
    const frame = page
      .locator('iframe[data-testid="paseo-workflow-studio"]:visible')
      .last()
      .contentFrame();
    const instance = frame.locator(`[data-paseo-run-instance="${run.id}"]`);
    await expect(instance).toHaveAttribute("data-paseo-flow-instance", flow.id);
    await expect(instance.getByText("Instance: Linked workflow instance")).toBeVisible();
    await expect(frame.getByRole("button", { name: /Source template/ })).toBeVisible();
    const otherTemplate = frame.getByRole("button", { name: /Other workflow template/ });
    const otherInstance = frame.getByRole("button", { name: /Other workflow instance/ });
    await expect(otherTemplate).toBeVisible();
    await expect(otherInstance).toBeVisible();
    await otherInstance.click();
    await expect(instance).toHaveCount(0);
    await expect(frame.getByText("Instance: Other workflow instance")).toBeVisible();
    await otherTemplate.click();
    const inspector = frame.locator(".wf-inspector");
    const name = inspector.getByRole("textbox", { name: "Name", exact: true });
    await expect(name).toBeEditable();
    await name.fill("Updated workflow template");
    await inspector.getByRole("button", { name: "Save changes", exact: true }).click();
    await expect
      .poll(async () => {
        const current = template.parse(await rpc("workflow.read", { id: other.id }));
        return current.name;
      })
      .toBe("Updated workflow template");
    await frame.getByRole("button", { name: /Linked workflow instance/ }).click();
    await expect(instance).toBeVisible();
    await expect(instance.locator(".wf-canvas")).toHaveClass(/is-readonly/);
    await expect(frame.getByRole("button", { name: /Updated workflow template/ })).toBeVisible();
    expect(await call("getWorkflow", argumentsForInstance)).toEqual(saved);
    expect(template.parse(await rpc("workflow.read", { id: source.id }))).toEqual(source);
  } finally {
    await workspace.cleanup();
  }
});
