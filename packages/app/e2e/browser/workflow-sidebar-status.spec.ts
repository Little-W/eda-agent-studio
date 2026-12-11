import { expect, test } from "../support/fixtures";
import { gotoAppShell } from "../support/helpers/app";
import {
  allowPluginExecution,
  pluginApprovalSheet,
} from "../support/helpers/plugin-execution-approval";
import { headerRow } from "../support/helpers/plugin-sidebar-items";
import { seedWorkspace } from "../support/helpers/seed-client";
import { template, workflowRun } from "../../../../plugins/visual-workflow/shared/workflows";

const plugin = "visual-workflow";

test("shows a running workflow in the global sidebar and clears it after successful completion", async ({
  page,
  e2eWorkerClient,
}) => {
  test.setTimeout(60000);
  const workspace = await seedWorkspace({
    repoPrefix: "workflow-sidebar-status-",
    title: "Status workspace",
  });
  const rpc = (name: string, args: Record<string, unknown>) =>
    e2eWorkerClient.invokePluginRpc(plugin, name, args);
  try {
    await page.setViewportSize({ width: 1440, height: 900 });
    await gotoAppShell(page);
    const row = headerRow(page, plugin, "runs");
    const rowContainer = row.locator("..");
    const approval = pluginApprovalSheet(page);
    await expect(row.or(approval).first()).toBeVisible({ timeout: 30000 });
    if (await approval.isVisible()) await allowPluginExecution(page);

    const draft = template.parse(await rpc("workflow.new", { name: "Sidebar status run" }));
    const started = workflowRun.output.parse(
      await rpc("workflow.start", {
        id: draft.id,
        workspaceId: workspace.workspaceId,
        provider: "mock/ten-second-stream",
        prompt: "Complete this test workflow successfully.",
      }),
    );

    const sidebarCounts = rowContainer.getByTestId("workflow-sidebar-counts");
    await expect(sidebarCounts.getByText("1", { exact: true })).toBeVisible({ timeout: 10000 });
    await expect(rowContainer.getByTestId("workflow-running-activity")).toBeVisible();
    await page.screenshot({ path: test.info().outputPath("workflow-sidebar-running.png") });

    await expect
      .poll(
        async () =>
          workflowRun.output.parse(
            await rpc("workflow.run", {
              id: started.id,
              workspaceId: workspace.workspaceId,
            }),
          ).status,
        { timeout: 30000 },
      )
      .toBe("completed");
    await expect(sidebarCounts.getByText("1", { exact: true })).toHaveCount(0, { timeout: 10000 });
    await expect(rowContainer.getByTestId("workflow-running-activity")).toHaveCount(0);
    await page.screenshot({ path: test.info().outputPath("workflow-sidebar-completed.png") });
  } finally {
    await workspace.cleanup();
  }
});
