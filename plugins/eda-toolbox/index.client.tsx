import type { PluginClientContext } from "@getpaseo/plugin/client";
import { message } from "./client/labels.js";
import { Toolbox, ToolboxSettings } from "./client/toolbox.js";

export default function contribute(client: PluginClientContext) {
  const removePanel = client.addWorkspacePanel({
    id: "toolbox",
    title: message("EDA Toolbox"),
    icon: "Cpu",
    Component: Toolbox,
  });
  const removeSettings = client.addSettingsScreen({
    id: "toolbox",
    title: message("EDA Toolbox"),
    icon: "Cpu",
    Component: ToolboxSettings,
  });
  const removeCommand = client.addCommandCenterItem({
    id: "open-toolbox",
    title: message("Open EDA Toolbox"),
    icon: "Cpu",
    context: "workspace",
    onSelect({ workspaceLayout }) {
      workspaceLayout.open({ panelId: "toolbox" });
    },
  });
  return () => {
    removeCommand();
    removeSettings();
    removePanel();
  };
}
