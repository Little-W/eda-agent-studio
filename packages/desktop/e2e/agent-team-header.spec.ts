import { expect, test } from "../../app/e2e/support/fixtures";
import {
  compactWorkspaceMenu,
  openCompactWorkspaceMenu,
} from "../../app/e2e/support/helpers/compact-workspace-scripts";
import { openAgentRoute } from "../../app/e2e/support/helpers/mock-agent";
import { pluginApprovalSheet } from "../../app/e2e/support/helpers/plugin-execution-approval";
import { seedWorkspace } from "../../app/e2e/support/helpers/seed-client";

test("opens one team sidebar from the desktop title bar and compact workspace menu", async ({
  page,
}, info) => {
  test.setTimeout(90_000);
  const workspace = await seedWorkspace({ repoPrefix: "agent-team-header-" });
  const leadTitle = "Header team coordinator";
  try {
    const agentOptions = {
      provider: "mock",
      model: "ten-second-stream",
      modeId: "load-test",
      cwd: workspace.repoPath,
      workspaceId: workspace.workspaceId,
    };
    const lead = await workspace.client.createAgent({ ...agentOptions, title: leadTitle });
    const child = await workspace.client.createAgent({
      ...agentOptions,
      title: "Header team reviewer",
      labels: { "paseo.parent-agent-id": lead.id },
    });

    await page.setViewportSize({ width: 1920, height: 900 });
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.addInitScript(() => {
      const settingsKey = "@paseo:app-settings";
      const settings = JSON.parse(localStorage.getItem(settingsKey) ?? "{}");
      localStorage.setItem(settingsKey, JSON.stringify({ ...settings, language: "zh-CN" }));
      Object.assign(window, {
        paseoDesktop: {
          platform: "linux",
          windowChromeMode: "custom-linux",
          invoke: async (command: string) =>
            command === "get_desktop_settings"
              ? {
                  releaseChannel: "stable",
                  daemon: { manageBuiltInDaemon: false, keepRunningAfterQuit: true },
                }
              : undefined,
          events: { on: async () => () => undefined },
          getPendingOpenProject: async () => null,
          window: {
            getCurrentWindow: () => ({
              isFullscreen: async () => false,
              isMaximized: async () => false,
              onResized: async () => () => undefined,
            }),
          },
        },
      });
    });
    await openAgentRoute(page, { workspaceId: workspace.workspaceId, agentId: lead.id });
    const teamName = "智能体团队";
    const trigger = page
      .getByRole("toolbar")
      .getByRole("button", { name: teamName, exact: true })
      .filter({ visible: true });
    const approval = pluginApprovalSheet(page);
    await expect(trigger.or(approval).first()).toBeVisible({ timeout: 30_000 });
    if (await approval.isVisible()) {
      await approval.getByRole("button", { name: "允许", exact: true }).click();
    }

    const sidebar = page.getByTestId("workflow-team-sidebar").filter({ visible: true });
    const explorer = page.getByTestId("workspace-explorer-sidebar").filter({ visible: true });
    const oldTab = page.getByTestId(/^workspace-tab-plugin_agent_.*_team_/);
    const oldPreview = page.getByRole("button", { name: "查看团队", exact: true });
    const leadTab = page.getByTestId(`workspace-tab-agent_${lead.id}`);
    await expect(sidebar).toHaveCount(0);
    await trigger.click();
    await expect(explorer.getByTestId("workflow-team-sidebar")).toBeVisible();
    await expect(leadTab).toHaveAttribute("aria-selected", "true");
    const reviewer = sidebar.getByRole("button", { name: /打开成员对话.*Header team reviewer/ });
    await expect(reviewer).toBeVisible();
    await trigger.click();
    await expect(sidebar).toHaveCount(1);
    await expect(oldTab).toHaveCount(0);
    await expect(oldPreview).toHaveCount(0);
    await reviewer.click();
    await expect(page.getByTestId(`workspace-tab-agent_${child.id}`)).toHaveAttribute(
      "aria-selected",
      "true",
    );
    await expect(
      sidebar.getByRole("button", { name: /打开成员对话.*Header team coordinator/ }),
    ).toBeVisible();
    await page.screenshot({ path: info.outputPath("agent-team-desktop.png") });
    await page.getByTestId("workspace-explorer-toggle").filter({ visible: true }).first().click();
    await expect(sidebar).toHaveCount(0);

    await page.setViewportSize({ width: 390, height: 844 });
    await openCompactWorkspaceMenu(page);
    await compactWorkspaceMenu(page).getByRole("menuitem", { name: teamName }).click();
    await expect(compactWorkspaceMenu(page)).toBeHidden();
    await expect(sidebar).toHaveCount(1);
    await expect(sidebar.getByText("Header team reviewer", { exact: true })).toBeVisible();
    await expect(oldTab).toHaveCount(0);
    await expect(oldPreview).toHaveCount(0);
    await page.screenshot({ path: info.outputPath("agent-team-compact.png") });
  } finally {
    await workspace.cleanup();
  }
});
