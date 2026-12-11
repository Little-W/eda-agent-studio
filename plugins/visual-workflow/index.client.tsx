import type {
  PluginClientContext,
  PluginScreenProps,
  PluginSidebarItemProps,
  PluginTimelineItemProps,
  PluginWorkspacePanelProps,
} from "@getpaseo/plugin/client";
import { HtmlFrame, SidebarRow } from "@getpaseo/plugin/client/ui";
import { useCallback, useMemo } from "react";
import { workflowCoordinatorItem, workflowTarget, type WorkflowTarget } from "./shared/progress.js";
import { message } from "./client/labels.js";
import { registerTeamPanel } from "./client/team-registration.js";
import { WorkflowRunsScreen } from "./client/workflow-runs-screen.js";
import { WorkflowProgress } from "./client/workflow-progress.js";
import { WorkflowPanel } from "./client/workflow-panel.js";
import { BrowserWorkflowScreen, WorkflowScreen } from "./client/workflow-screen.js";
import { WorkflowSettings } from "./client/workflow-settings.js";
import {
  WorkflowTasksSidebarItem,
  WorkflowWorkspaceTaskBadge,
} from "./client/workflow-sidebar-items.js";
import type { ResolveComposers } from "./client/team-agent-settings.js";

const noComposers: ResolveComposers = () => [];

function routedWorkspace(hostId: string) {
  if (typeof window === "undefined") return undefined;
  const route = /^\/h\/([^/]+)\/workspace\/([^/]+)\/?$/.exec(window.location.pathname);
  if (!route) return undefined;
  try {
    return decodeURIComponent(route[1]!) === hostId ? decodeURIComponent(route[2]!) : undefined;
  } catch {
    return undefined;
  }
}

function WorkflowSidebarItem({ currentScreen, host, layout, openScreen }: PluginSidebarItemProps) {
  const open = useCallback(() => {
    if (currentScreen?.screenId === "workflow") return;
    const workspaceId = layout.platform === "web" ? routedWorkspace(host.id) : undefined;
    openScreen({ screenId: "workflow", ...(workspaceId ? { params: { workspaceId } } : {}) });
  }, [currentScreen, host.id, layout.platform, openScreen]);
  return (
    <SidebarRow icon="Workflow" active={currentScreen?.screenId === "workflow"} onPress={open} />
  );
}

function WorkspaceWorkflow(
  props: PluginWorkspacePanelProps<WorkflowTarget> & { resolveComposers: ResolveComposers },
) {
  const params = useMemo(
    () => ({
      workspaceId: props.workspaceId,
      ...(props.params.runId ? { runId: props.params.runId } : {}),
      ...(props.params.templateId ? { templateId: props.params.templateId } : {}),
      ...(props.params.sessionId ? { sessionId: props.params.sessionId } : {}),
    }),
    [props.workspaceId, props.params.runId, props.params.templateId, props.params.sessionId],
  );
  if (props.layout.platform !== "web" || !HtmlFrame) return <WorkflowPanel {...props} />;
  return (
    <BrowserWorkflowScreen
      key={JSON.stringify(params)}
      {...props}
      params={params}
      panel
      setModified={props.tab.setModified}
    />
  );
}

function CoordinatorTimeline({
  item,
  host,
  theme,
  layout,
}: PluginTimelineItemProps<{
  runId: string;
  workspaceId: string;
}>) {
  return (
    <WorkflowProgress
      runId={item.data.runId}
      workspaceId={item.data.workspaceId}
      hostId={host.id}
      theme={theme}
      compact={layout.compact}
    />
  );
}

export default function contribute(client: PluginClientContext) {
  const title = message("Agent team workflows");
  const resolveComposers = client.composers ?? noComposers;
  function WorkspacePanel(props: PluginWorkspacePanelProps<WorkflowTarget>) {
    return <WorkspaceWorkflow {...props} resolveComposers={resolveComposers} />;
  }
  function Screen(props: PluginScreenProps) {
    return <WorkflowScreen {...props} resolveComposers={resolveComposers} />;
  }
  const removeTeam = registerTeamPanel(client);
  const removeCoordinatorTimeline = client.addTimelineRenderer({
    ...workflowCoordinatorItem,
    Component: CoordinatorTimeline,
  });
  const removePanel = client.addWorkspacePanel({
    id: "workflow",
    title,
    icon: "Workflow",
    params: workflowTarget,
    identity: ({ runId, templateId, sessionId }) => JSON.stringify([runId, templateId, sessionId]),
    Component: WorkspacePanel,
  });
  const removeScreen = client.addScreen({ id: "workflow", title, Component: Screen });
  const removeRuns = client.addScreen({
    id: "runs",
    title: message("Workflow tasks"),
    Component: WorkflowRunsScreen,
  });
  const removeSettings = client.addSettingsScreen({
    id: "workflow",
    title: message("Workflow settings"),
    icon: "Workflow",
    Component: WorkflowSettings,
  });
  const removeSidebarItem = client.addSidebarHeaderItem({
    id: "workflow",
    title: message("Workflows"),
    Component: WorkflowSidebarItem,
  });
  const removeRunsSidebarItem = client.addSidebarHeaderItem({
    id: "runs",
    title: message("Workflow tasks"),
    Component: WorkflowTasksSidebarItem,
  });
  const removeWorkflowTaskBadge =
    typeof client.addWorkspaceRowBadgeItem === "function"
      ? client.addWorkspaceRowBadgeItem({
          id: "workflow-task-status",
          title: message("Workflow tasks"),
          icon: "SquareKanban",
          Component: WorkflowWorkspaceTaskBadge,
        })
      : () => {};
  return () => {
    removeWorkflowTaskBadge();
    removeRunsSidebarItem();
    removeSidebarItem();
    removeSettings();
    removeScreen();
    removeRuns();
    removePanel();
    removeTeam();
    removeCoordinatorTimeline();
  };
}
