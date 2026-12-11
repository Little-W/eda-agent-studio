import type { PluginWorkspaceLayout, PluginWorkspaceLayoutState } from "@getpaseo/plugin/client";
import { z } from "zod";

export const teamSidebarId = "team-sidebar";
export const teamSidebarParams = z.object({ agentId: z.string().min(1).optional() });
export type TeamSidebarParams = z.output<typeof teamSidebarParams>;

export function focusedTeamAgent(state: PluginWorkspaceLayoutState) {
  const tab = state.tabs.find(({ id }) => id === state.focusedTabId);
  if (tab?.panelId === "paseo/agent" && typeof tab.params.agentId === "string")
    return tab.params.agentId;
  if (tab?.panelId === "paseo/subagent" && typeof tab.params.parentAgentId === "string")
    return tab.params.parentAgentId;
  return undefined;
}

export function removeLegacyTeamTabs(workspace: PluginWorkspaceLayout) {
  for (const tab of workspace.get().tabs) {
    if (tab.panelId === "visual-workflow/team") workspace.close(tab.id);
  }
}

export function openTeamSidebar(workspace: PluginWorkspaceLayout, agentId?: string) {
  removeLegacyTeamTabs(workspace);
  workspace.open(
    { panelId: teamSidebarId, params: agentId ? { agentId } : {} },
    { placement: { type: "explorer" } },
  );
}
