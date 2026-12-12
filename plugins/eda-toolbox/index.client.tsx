import { useQuery } from "@tanstack/react-query";
import {
  useRpc,
  type PluginClientContext,
  type PluginSidebarItemProps,
} from "@getpaseo/plugin/client";
import { SidebarRow } from "@getpaseo/plugin/client/ui";
import { useCallback } from "react";
import { addReportLinks } from "./client/report-chat";
import { message } from "./client/labels";
import { Toolbox, ToolboxScreen } from "./client/toolbox";
import { ToolboxSettings } from "./client/settings";

import { edaProjects, toolboxTarget } from "./shared/eda";

const screenId = "toolbox";

function routedWorkspace(hostId: string) {
  const route = /^\/h\/([^/]+)\/workspace\/([^/]+)\/?$/.exec(globalThis.location?.pathname ?? "");
  if (!route) return undefined;
  try {
    return decodeURIComponent(route[1]!) === hostId ? decodeURIComponent(route[2]!) : undefined;
  } catch {
    return undefined;
  }
}

function ToolboxSidebar({ currentScreen, host, layout, openScreen }: PluginSidebarItemProps) {
  const projects = useRpc(edaProjects);
  useQuery({
    queryKey: ["eda-toolbox", host.id, "sync-catalog"],
    queryFn: () => projects({ command: { action: "sync_catalog" } }),
    refetchOnMount: "always",
    refetchOnWindowFocus: false,
  });
  const active = currentScreen?.screenId === screenId;
  const open = useCallback(() => {
    if (active) return;
    const workspaceId = layout.platform === "web" ? routedWorkspace(host.id) : undefined;
    openScreen({ screenId, ...(workspaceId ? { params: { workspaceId } } : {}) });
  }, [active, host.id, layout.platform, openScreen]);
  return <SidebarRow icon="Cpu" active={active} onPress={open} />;
}

export default function contribute(client: PluginClientContext) {
  const removeReportLinks = addReportLinks(client);
  const title = message("EDA Toolbox");
  const removePanel = client.addWorkspacePanel({
    id: screenId,
    title,
    icon: "Cpu",
    params: toolboxTarget,
    identity: ({ runId, section }) => (section ? section + "/" + (runId ?? "") : (runId ?? "")),
    Component: Toolbox,
  });
  const removeScreen = client.addScreen({ id: screenId, title, Component: ToolboxScreen });
  const removeSidebar = client.addSidebarHeaderItem({
    id: screenId,
    title,
    Component: ToolboxSidebar,
  });
  const removeSettings = client.addSettingsScreen({
    id: screenId,
    title,
    icon: "Cpu",
    Component: ToolboxSettings,
  });
  const removeCommand = client.addCommandCenterItem({
    id: "open-toolbox",
    title: message("Open EDA Toolbox"),
    icon: "Cpu",
    context: "workspace",
    onSelect({ workspaceLayout }) {
      workspaceLayout.open({ panelId: screenId });
    },
  });
  const removeReportsCommand = client.addCommandCenterItem({
    id: "open-reports",
    title: message("Browse workspace reports"),
    icon: "FileBarChart",
    keywords: ["timing", "ATPG", "coverage", "报告", "时序"],
    context: "workspace",
    onSelect({ workspaceLayout }) {
      workspaceLayout.open({ panelId: screenId, params: { section: "reports" } });
    },
  });
  const removeDocumentsCommand = client.addCommandCenterItem({
    id: "open-documents",
    title: message("Browse project documents"),
    icon: "BookOpen",
    keywords: ["README", "Markdown", "文档", "说明"],
    context: "workspace",
    onSelect({ workspaceLayout }) {
      workspaceLayout.open({ panelId: screenId, params: { section: "documents" } });
    },
  });
  return () => {
    removeReportLinks();
    removeDocumentsCommand();
    removeReportsCommand();
    removeCommand();
    removeSettings();
    removeSidebar();
    removeScreen();
    removePanel();
  };
}
