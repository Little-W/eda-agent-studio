import { template } from "../../../../plugins/visual-workflow/shared/workflows";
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

test("keeps failed canvas saves in the confirmation and switches after retry", async ({
  page,
  e2eWorkerClient,
}) => {
  test.setTimeout(90000);
  const workspace = await seedWorkspace({ repoPrefix: "save-workflow-", title: "Save workflow" });
  const rpc = (method: string, args: Record<string, unknown>) =>
    e2eWorkerClient.invokePluginRpc(plugin, method, args);
  const call = (endpoint: string, args: Record<string, unknown>) =>
    rpc("workbench.call", { endpoint, args });
  try {
    const original = template.parse(await rpc("workflow.new", { name: "Source canvas" }));
    await rpc("workflow.new", { name: "Destination canvas" });
    const owner = await workspace.client.createAgent({
      provider: "mock",
      model: "ten-second-stream",
      modeId: "load-test",
      cwd: workspace.repoPath,
      workspaceId: workspace.workspaceId,
      title: "Instance owner",
    });
    const instance = { ...original, id: "test-save-instance", name: "Standalone instance" };
    await expect(
      call("putWorkflow", { sessionId: owner.id, flow: instance }),
    ).resolves.toMatchObject({ ok: true });

    await page.setViewportSize({ width: 1440, height: 900 });
    await gotoAppShell(page);
    const entry = headerRow(page, plugin, "workflow");
    const approval = pluginApprovalSheet(page);
    await expect(entry.or(approval).first()).toBeVisible({ timeout: 30000 });
    if (await approval.isVisible()) await allowPluginExecution(page);
    await entry.click();
    const frame = page.frameLocator('[data-testid="paseo-workflow-studio"]');
    const editor = frame.locator(".wf-inspector");
    const name = editor.getByRole("textbox", { name: "Name", exact: true });
    const source = frame.getByRole("button", { name: /Source canvas/ });
    const destination = frame.getByRole("button", { name: /Destination canvas/ });
    const confirm = frame.getByRole("dialog", { name: "Unsaved canvas changes", exact: true });

    await source.click();
    await name.fill("Source canvas edited");
    await source.click();
    await expect(confirm).toHaveCount(0);
    await expect(name).toHaveValue("Source canvas edited");

    await destination.click();
    await expect(confirm).toBeVisible();
    const external = await rpc("workflow.save", {
      template: { ...original, description: "Updated by another editor." },
    });
    expect(external).toMatchObject({
      applied: true,
      template: { revision: original.revision + 1 },
    });
    const save = confirm.getByRole("button", { name: "Save changes", exact: true });
    await save.click();
    await expect(confirm.getByRole("alert")).toContainText("Save could not be confirmed");
    await expect(frame.getByRole("alert").filter({ hasText: /Save conflict/ })).toBeVisible();
    await expect(source).toHaveAttribute("aria-current", "true");
    await expect(name).toHaveValue("Source canvas edited");
    await expect(save).toBeEnabled();
    await save.click();
    await expect(confirm).toHaveCount(0);
    await expect(destination).toHaveAttribute("aria-current", "true");
    await expect(name).toHaveValue("Destination canvas");
    await expect(rpc("workflow.read", { id: original.id })).resolves.toMatchObject({
      name: "Source canvas edited",
      revision: original.revision + 2,
    });

    await source.click();
    await expect(name).toHaveValue("Source canvas edited");
    await name.fill("Source canvas saved from inspector");
    await editor.getByRole("button", { name: "Save changes", exact: true }).click();
    await expect
      .poll(() => rpc("workflow.read", { id: original.id }))
      .toMatchObject({ name: "Source canvas saved from inspector" });

    await frame
      .locator(".wf-toolbar")
      .getByRole("button", { name: "Arrange connections", exact: true })
      .click();
    await expect
      .poll(() => rpc("workflow.read", { id: original.id }), { timeout: 8000 })
      .toMatchObject({
        nodes: original.nodes,
        lines: original.lines.map((line) =>
          Object.assign({}, line, { appearance: { anchorMode: "auto", waypoints: [] } }),
        ),
      });
    await destination.click();
    await expect(confirm).toHaveCount(0);
    await source.click();
    await expect(name).toHaveValue("Source canvas saved from inspector");

    await frame.getByRole("button", { name: /Standalone instance/ }).click();
    await expect(name).toHaveValue("Standalone instance");
    await name.fill("Updated instance");
    await frame
      .locator(".wf-toolbar")
      .getByRole("button", { name: "Save workflow run configuration", exact: true })
      .click({ timeout: 12000 });
    await expect
      .poll(() => call("getWorkflow", { id: instance.id, sessionId: owner.id }))
      .toMatchObject({ ok: true, value: { name: "Updated instance" } });
  } finally {
    await workspace.cleanup();
  }
});
