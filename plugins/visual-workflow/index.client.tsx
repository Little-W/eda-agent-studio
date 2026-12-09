import type { PluginClientContext, PluginSidebarItemProps } from "@getpaseo/plugin/client";
import { SidebarRow } from "@getpaseo/plugin/client/ui";
import { useCallback } from "react";
import { message } from "./client/labels.js";
import { registerTeamPanel } from "./client/team-registration.js";
import { WorkflowPanel } from "./client/workflow-panel.js";
import { WorkflowScreen } from "./client/workflow-screen.js";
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

export default function contribute(client: PluginClientContext) {
  const title = message("Workflows");
  const removeTeam = registerTeamPanel(client);
  const removePanel = client.addWorkspacePanel({
    id: "workflow",
    title,
    icon: "Workflow",
    Component: WorkflowPanel,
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
