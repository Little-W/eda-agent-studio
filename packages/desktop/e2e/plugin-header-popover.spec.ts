import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "../../app/e2e/support/fixtures";
import {
  compactWorkspaceMenu,
  openCompactWorkspaceMenu,
} from "../../app/e2e/support/helpers/compact-workspace-scripts";
import { openAgentRoute } from "../../app/e2e/support/helpers/mock-agent";
import {
  allowPluginExecution,
  declinePluginExecution,
  pluginApprovalSheet,
} from "../../app/e2e/support/helpers/plugin-execution-approval";
import { pluginRequirements } from "../../app/e2e/support/helpers/plugin-fixture";
import { seedWorkspace } from "../../app/e2e/support/helpers/seed-client";

const pluginId = "header-popover-e2e";
const title = "Inspect run";
test.use({ e2eDaemonConfig: { pluginsEnabled: true } });

test("anchors a plugin header popover to one trigger and reopens it in the compact menu", async ({
  e2eWorkerClient,
  page,
}, info) => {
  test.setTimeout(90_000);
  const workspace = await seedWorkspace({ repoPrefix: "header-popover-" });
  const directory = await mkdtemp(join(tmpdir(), "paseo-header-popover-"));
  try {
    const agent = await workspace.client.createAgent({
      provider: "mock",
      model: "e2e-fast-stream",
      modeId: "load-test",
      cwd: workspace.repoPath,
      workspaceId: workspace.workspaceId,
      title: "Header popover regression",
    });
    await writeFile(
      join(directory, "paseo-plugin.json"),
      JSON.stringify({
        id: pluginId,
        requirements: pluginRequirements,
      }),
    );
    await writeFile(
      join(directory, "index.client.tsx"),
      `import React from "react";
import { Text } from "react-native";
function Preview() {
  return <Text testID="header-popover-content">Run preview details</Text>;
}
export default function contribute(client) {
  return client.addHeaderButton({
    id: "inspect",
    workspaceId: ${JSON.stringify(workspace.workspaceId)},
    button: {
      title: ${JSON.stringify(title)},
      label: ${JSON.stringify(title)},
      icon: "Scan",
      behavior: { kind: "popover", Content: Preview },
    },
  }).remove;
}
`,
    );
    await e2eWorkerClient.installDirectoryPlugin(directory);

    await page.setViewportSize({ width: 1920, height: 900 });
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.addInitScript(() => {
      Object.assign(window, {
        paseoDesktop: {
          platform: "linux",
          windowChromeMode: "custom-linux",
          invoke: async (command: string) =>
            command === "get_desktop_settings"
              ? { releaseChannel: "stable", daemon: { manageBuiltInDaemon: false } }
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
    await openAgentRoute(page, { workspaceId: workspace.workspaceId, agentId: agent.id });
    const trigger = page
      .getByRole("toolbar")
      .getByRole("button", { name: title, exact: true })
      .filter({ visible: true });
    const approval = pluginApprovalSheet(page);
    const handled = new Set<string>();
    await expect
      .poll(
        async () => {
          if (!(await approval.isVisible())) return trigger.isVisible();
          const pending = (
            await approval.getByTestId("plugin-execution-approval-plugin").textContent()
          )?.trim();
          if (!pending || handled.has(pending)) return false;
          if (pending === pluginId) await allowPluginExecution(page);
          else if (pending === "visual-workflow") await declinePluginExecution(page);
          else throw new Error(`Unexpected plugin approval: ${pending}`);
          handled.add(pending);
          return false;
        },
        { timeout: 30_000 },
      )
      .toBe(true);
    const content = page.getByTestId("header-popover-content");
    const popover = page.locator('[data-menu-surface="true"]').filter({ has: content });
    await trigger.click();
    await expect(content).toHaveCount(1);
    await expect(popover).toBeVisible();
    await expect
      .poll(async () => {
        const anchor = await trigger.boundingBox();
        const overlay = await popover.boundingBox();
        if (!anchor || !overlay) return false;
        const gap = overlay.y - (anchor.y + anchor.height);
        return (
          gap >= 0 &&
          gap <= 12 &&
          Math.abs(overlay.x + overlay.width - (anchor.x + anchor.width)) <= 10
        );
      })
      .toBe(true);
    await page.screenshot({ path: info.outputPath("plugin-header-popover.png") });
    await page.keyboard.press("Escape");
    await expect(content).toHaveCount(0);
    await trigger.click();
    await expect(content).toHaveCount(1);

    await page.setViewportSize({ width: 390, height: 844 });
    await expect(content).toHaveCount(0);
    await openCompactWorkspaceMenu(page);
    await compactWorkspaceMenu(page).getByRole("menuitem", { name: title, exact: true }).click();
    await expect(content).toHaveCount(1);
    await expect(content).toBeInViewport();
  } finally {
    await e2eWorkerClient.removePlugin(pluginId).catch(() => undefined);
    await workspace.cleanup();
    await rm(directory, { recursive: true, force: true });
  }
});
