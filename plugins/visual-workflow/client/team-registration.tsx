import type {
  PluginButtonRegistration,
  PluginClientContext,
  PluginScreenProps,
  PluginText,
} from "@getpaseo/plugin/client";
import { useCallback } from "react";
import { message } from "./labels.js";
import { TeamHeaderPreview } from "./team-header.js";
import { TeamContent, TeamPanel } from "./team-panel.js";

function TeamScreen({ params, theme, navigation }: PluginScreenProps) {
  const openAgent = useCallback(
    (agentId: string) => navigation?.openAgent({ agentId }),
    [navigation],
  );
  if (!params.workspaceId || !params.agentId) return null;
  return (
    <TeamContent
      workspaceId={params.workspaceId}
      agentId={params.agentId}
      theme={theme}
      openAgent={navigation?.openAgent ? openAgent : undefined}
    />
  );
}

function registerTeamHeaders(client: PluginClientContext, title: PluginText) {
  const buttons = new Map<string, PluginButtonRegistration<PluginText>>();
  const lifetime = new AbortController();
  let release: (() => void) | undefined;
  function add(workspaceId: string) {
    if (buttons.has(workspaceId)) return;
    buttons.set(
      workspaceId,
      client.addHeaderButton({
        id: "team",
        workspaceId,
        button: {
          title,
          label: title,
          icon: "Users",
          behavior: { kind: "popover", Content: TeamHeaderPreview },
        },
      }),
    );
  }
  function remove(id: string) {
    buttons.get(id)?.remove();
    buttons.delete(id);
  }
  void client.paseo.workspaces
    .list({ subscribe: {} })
    .then(({ subscription }) => {
      if (lifetime.signal.aborted) {
        void subscription.release();
        return false;
      }
      release = () => {
        void subscription.release();
      };
      subscription.subscribe({
        snapshot: ({ entries }) => {
          const available = new Set(
            entries.filter((workspace) => !workspace.archivingAt).map(({ id }) => id),
          );
          for (const id of buttons.keys()) if (!available.has(id)) remove(id);
          for (const id of available) add(id);
        },
        update: (event) => {
          if (event.type !== "workspace_update") return;
          const update = event.payload;
          if (update.kind === "remove") remove(update.id);
          else if (update.workspace.archivingAt) remove(update.workspace.id);
          else add(update.workspace.id);
        },
      });
      return true;
    })
    .catch((error) => {
      if (!lifetime.signal.aborted) console.warn("Could not load workspace team buttons", error);
    });
  return () => {
    lifetime.abort();
    release?.();
    for (const id of buttons.keys()) remove(id);
  };
}

export function registerTeamPanel(client: PluginClientContext) {
  const title = message("Agent Team");
  const removePanel = client.addAgentPanel({
    id: "team",
    title,
    icon: "Users",
    Component: TeamPanel,
  });
  const removeScreen = client.addScreen({ id: "team", title, Component: TeamScreen });
  const removeHeaders = registerTeamHeaders(client, title);
  return () => {
    removeHeaders();
    removeScreen();
    removePanel();
  };
}
