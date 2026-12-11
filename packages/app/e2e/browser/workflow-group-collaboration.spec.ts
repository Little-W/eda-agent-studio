import { groupCollaborationView } from "../../../../plugins/visual-workflow/shared/group-collaboration";
import {
  type Edge,
  type Node,
  template,
  workflowRun,
  workflowStart,
} from "../../../../plugins/visual-workflow/shared/workflows";
import { expect, test } from "../support/fixtures";
import { openAgentRoute } from "../support/helpers/mock-agent";
import { pluginApprovalSheet } from "../support/helpers/plugin-execution-approval";
import { seedWorkspace } from "../support/helpers/seed-client";

test.use({ e2eDaemonConfig: { pluginsEnabled: true } });

const plugin = "visual-workflow";
const reviewGroup = "Review group";
const deliveryGroup = "Delivery group";
const reviewer = "Review partner";
const task = "Review the integration report";
const details = "Confirm the report includes the interface results.";
const message = "The integration report is ready for our group.";

function graph(draft: ReturnType<typeof template.parse>) {
  const node = (
    id: string,
    kind: Node["kind"],
    data: Node["data"],
    x: number,
    y: number,
  ): Node => ({
    id,
    kind,
    data,
    position: { x, y },
  });
  const connect = (source: string, target: string): Edge => ({
    id: `${source}-${target}`,
    source,
    target,
    sourceHandle: "flow-out",
    targetHandle: "flow-in",
  });
  return {
    ...draft,
    nodes: [
      node("start", "start", { label: "Start" }, 0, 0),
      node("review", "group", { label: reviewGroup, memberIds: ["author", "reviewer"] }, 250, 0),
      node("author", "agent", { label: "Review author", groupId: "review" }, 250, 150),
      node("reviewer", "agent", { label: reviewer, groupId: "review" }, 500, 150),
      node("delivery", "group", { label: deliveryGroup, memberIds: ["publisher"] }, 750, 0),
      node("publisher", "agent", { label: "Delivery member", groupId: "delivery" }, 750, 150),
      node("end", "end", { label: "End" }, 1000, 0),
    ],
    lines: [connect("start", "review"), connect("review", "delivery"), connect("delivery", "end")],
  };
}

test("shares tasks and messages between workflow group members and isolates another group", async ({
  page,
  e2eWorkerClient,
}, info) => {
  test.setTimeout(120_000);
  const workspace = await seedWorkspace({ repoPrefix: "workflow-group-collaboration-" });
  const { workspaceId } = workspace;
  const rpc = (method: string, input: unknown) =>
    e2eWorkerClient.invokePluginRpc(plugin, method, input);

  try {
    const ids =
      await test.step("Run a workflow with two groups on the isolated daemon", async () => {
        const draft = template.parse(
          await rpc("workflow.new", { name: "Group collaboration test" }),
        );
        await rpc("workflow.save", { template: graph(draft) });
        const { id } = workflowStart.output.parse(
          await rpc("workflow.start", {
            id: draft.id,
            workspaceId,
            provider: "mock/ten-second-stream",
            prompt: "Summarize the sample report.",
          }),
        );
        const loadRun = async () =>
          workflowRun.output.parse(await rpc("workflow.run", { id, workspaceId }));
        await expect
          .poll(async () => (await loadRun()).status, { timeout: 45_000 })
          .toBe("completed");
        const run = await loadRun();
        expect(Object.keys(run.groupAgents).sort()).toEqual(["delivery", "review"]);
        const author = run.groupAgents.review?.author?.agentId;
        const partner = run.groupAgents.review?.reviewer?.agentId;
        const publisher = run.groupAgents.delivery?.publisher?.agentId;
        if (!author || !partner || !publisher || new Set([author, partner, publisher]).size !== 3)
          throw new Error("Expected three distinct workflow agent sessions.");
        return { author, partner, publisher };
      });

    await page.setViewportSize({ width: 1440, height: 900 });
    await page.addInitScript(() => {
      const key = "@paseo:app-settings";
      const settings = JSON.parse(localStorage.getItem(key) ?? "{}");
      localStorage.setItem(key, JSON.stringify({ ...settings, language: "zh-CN" }));
    });

    async function openTeam(agentId: string, group: string) {
      await openAgentRoute(page, { workspaceId, agentId });
      const entry = page
        .getByTestId("composer-dock-header")
        .getByRole("button", { name: "智能体团队", exact: true })
        .filter({ visible: true });
      const approval = pluginApprovalSheet(page);
      await expect(entry.or(approval).first()).toBeVisible({ timeout: 30_000 });
      if (await approval.isVisible())
        await approval.getByRole("button", { name: "允许", exact: true }).click();
      await entry.click();
      const sidebar = page.getByTestId("workflow-team-sidebar").filter({ visible: true });
      await expect(sidebar).toHaveCount(1);
      await expect(page.getByTestId(`workspace-tab-agent_${agentId}`)).toHaveAttribute(
        "aria-selected",
        "true",
      );
      await expect(sidebar.getByRole("heading", { name: "组内协作", exact: true })).toBeVisible();
      await expect(sidebar.getByRole("button", { name: new RegExp(group) })).toBeVisible();
    }

    const visibleText = (value: string) =>
      page.getByText(value, { exact: true }).filter({ visible: true });
    const title = visibleText(task);
    const note = visibleText(message);
    const assignee = page.getByRole("button", { name: `负责人: ${reviewer}`, exact: true });
    const status = (value: string) =>
      page.getByRole("button", { name: `任务状态: ${value}`, exact: true });
    const refresh = page.getByRole("button", { name: "刷新组内协作内容", exact: true });

    await test.step("Create, assign and update a task and send a message through Teams", async () => {
      await openTeam(ids.author, reviewGroup);
      await expect(visibleText("暂无组内任务")).toBeVisible();
      await page.getByRole("textbox", { name: "任务标题", exact: true }).fill(task);
      await page.getByRole("textbox", { name: "任务说明", exact: true }).fill(details);
      await page.getByRole("button", { name: "创建任务", exact: true }).click();
      await expect(title).toBeVisible();
      await page.getByRole("button", { name: "负责人: 未分配", exact: true }).click();
      await page.getByRole("button", { name: "负责人: Review author", exact: true }).click();
      await expect(assignee).toBeVisible();
      await status("待处理").click();
      await expect(status("进行中")).toBeVisible();
      await page.getByRole("textbox", { name: "发送组内消息", exact: true }).fill(message);
      await page.getByRole("button", { name: "发送", exact: true }).click();
      await expect(note).toBeVisible();
    });

    await test.step("Read and refresh the shared data in the second member's conversation", async () => {
      await openTeam(ids.partner, reviewGroup);
      await refresh.click();
      await expect(title).toBeVisible();
      await expect(visibleText(details)).toBeVisible();
      await expect(assignee).toBeVisible();
      await expect(status("进行中")).toBeVisible();
      await expect(note).toBeVisible();
      const view = groupCollaborationView.output.parse(
        await rpc(groupCollaborationView.name, { agentId: ids.partner, workspaceId }),
      );
      expect(view?.groups).toMatchObject([
        {
          groupId: "review",
          tasks: [{ title: task, assignee: ids.partner, state: "in_progress" }],
          messages: [{ senderAgentId: ids.author, content: message }],
        },
      ]);
      await page.screenshot({ path: info.outputPath("same-group.png") });
    });

    await test.step("Keep another group's conversation and RPC response separate", async () => {
      await openTeam(ids.publisher, deliveryGroup);
      await refresh.click();
      await expect(visibleText("暂无组内任务")).toBeVisible();
      await expect(visibleText("暂无组内消息")).toBeVisible();
      await expect(page.getByRole("button", { name: new RegExp(reviewGroup) })).toHaveCount(0);
      await expect(title).toHaveCount(0);
      await expect(note).toHaveCount(0);
      const view = groupCollaborationView.output.parse(
        await rpc(groupCollaborationView.name, { agentId: ids.publisher, workspaceId }),
      );
      expect(view?.groups).toMatchObject([{ groupId: "delivery", tasks: [], messages: [] }]);
      await page.screenshot({ path: info.outputPath("other-group.png") });
    });
  } finally {
    await workspace.cleanup();
  }
});
