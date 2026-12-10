import type {
  PluginClientContext,
  PluginSidebarItemProps,
  PluginWorkspacePanelProps,
} from "@getpaseo/plugin/client";
import { HtmlFrame, SidebarRow } from "@getpaseo/plugin/client/ui";
import { useCallback, useMemo } from "react";
import { workflowTarget, type WorkflowTarget } from "./shared/progress.js";
import { message } from "./client/labels.js";
import { registerTeamPanel } from "./client/team-registration.js";
import { WorkflowPanel } from "./client/workflow-panel.js";
import { BrowserWorkflowScreen, WorkflowScreen } from "./client/workflow-screen.js";
import { WorkflowSettings } from "./client/workflow-settings.js";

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

function WorkspaceWorkflow(props: PluginWorkspacePanelProps<WorkflowTarget>) {
  const params = useMemo(
    () => ({
      workspaceId: props.workspaceId,
      ...(props.params.templateId ? { templateId: props.params.templateId } : {}),
      ...(props.params.sessionId ? { sessionId: props.params.sessionId } : {}),
    }),
    [props.workspaceId, props.params.templateId, props.params.sessionId],
  );
  if (props.layout.platform !== "web" || !HtmlFrame || props.params.runId)
    return <WorkflowPanel {...props} />;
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

export default function contribute(client: PluginClientContext) {
  const title = message("Workflows");
  const removeTeam = registerTeamPanel(client);
  const removePanel = client.addWorkspacePanel({
    id: "workflow",
    title,
    icon: "Workflow",
    params: workflowTarget,
    identity: ({ runId, templateId, sessionId }) => JSON.stringify([runId, templateId, sessionId]),
    Component: WorkspaceWorkflow,
  });
  const removeScreen = client.addScreen({ id: "workflow", title, Component: WorkflowScreen });
  const removeSettings = client.addSettingsScreen({
    id: "workflow",
    title: message("Workflow settings"),
    icon: "Workflow",
    Component: WorkflowSettings,
  });
  const removeSidebarItem = client.addSidebarHeaderItem({
    id: "workflow",
    title,
    Component: WorkflowSidebarItem,
  });
  return () => {
    removeSidebarItem();
    removeSettings();
    removeScreen();
    removePanel();
    removeTeam();
  };
}
