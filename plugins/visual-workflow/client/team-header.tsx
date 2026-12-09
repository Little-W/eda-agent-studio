import { useQuery } from "@tanstack/react-query";
import {
  type PluginButtonContentProps,
  type PluginWorkspaceLayoutState,
  useRpc,
  useWorkspaceLayout,
} from "@getpaseo/plugin/client";
import { Icon, ScrollView } from "@getpaseo/plugin/client/ui";
import { useCallback, useMemo } from "react";
import { Pressable, Text, View } from "react-native";
import { teamView } from "../shared/team.js";
import { useLabels } from "./labels.js";

const maxPreviewHeight = { maxHeight: 320 } as const;

function focusedAgent(state: PluginWorkspaceLayoutState) {
  const tab = state.tabs.find(({ id }) => id === state.focusedTabId);
  return tab?.panelId === "paseo/agent" && typeof tab.params.agentId === "string"
    ? tab.params.agentId
    : null;
}

export function TeamHeaderPreview({ close, layout, theme, workspaceId }: PluginButtonContentProps) {
  const tr = useLabels();
  const workspace = useWorkspaceLayout(workspaceId);
  const agentId = useWorkspaceLayout(workspaceId, focusedAgent);
  const getTeam = useRpc(teamView);
  const query = useQuery({
    queryKey: ["team", workspaceId, agentId],
    enabled: !!agentId,
    queryFn: () => getTeam({ workspaceId, agentId: agentId! }),
    refetchInterval: 3000,
  });
  const openPanel = useCallback(() => {
    if (!agentId) return;
    close();
    workspace.open({ panelId: "team", params: { agentId } });
  }, [agentId, close, workspace]);
  const styles = useMemo(
    () => ({
      content: { padding: 12, gap: 10, minWidth: 0, flexShrink: 1 },
      summary: { flexDirection: "row" as const, gap: 8, alignItems: "center" as const },
      label: { color: theme.colors.foreground },
      strong: { color: theme.colors.foreground, fontWeight: "600" as const },
      muted: { color: theme.colors.foregroundMuted, fontSize: 12 },
      members: {
        flexDirection: "row" as const,
        flexWrap: "wrap" as const,
        columnGap: 8,
        rowGap: 8,
        paddingBottom: 3,
      },
      member: {
        width: layout.compact ? ("100%" as const) : ("48%" as const),
        flexGrow: 1,
        borderWidth: 1,
        borderColor: theme.colors.border,
        backgroundColor: theme.colors.surface1,
        borderRadius: 8,
        padding: 8,
        gap: 6,
        minWidth: 0,
        alignItems: "flex-start" as const,
        flexDirection: "row" as const,
      },
      current: { borderColor: theme.colors.accent, backgroundColor: theme.colors.surface2 },
      details: { flex: 1, minWidth: 0 },
      viewTeam: {
        alignSelf: "flex-start" as const,
        borderRadius: 6,
        paddingVertical: 9,
        paddingHorizontal: 11,
        backgroundColor: theme.colors.surface2,
      },
    }),
    [layout.compact, theme],
  );
  const currentStyle = useMemo(() => [styles.member, styles.current], [styles]);
  const team = query.data;
  const providerChildren = team?.providerChildren ?? [];
  let note: string | undefined;
  if (!agentId) note = tr("Choose an agent conversation");
  else if (query.error) note = String(query.error);
  else if (query.isPending) note = tr("Loading team…");
  else if (!team) note = tr("No team for this agent");
  return (
    <View style={styles.content}>
      {team ? (
        <>
          <View style={styles.summary}>
            <Text style={styles.strong}>{tr("Members")}</Text>
            <Text style={styles.muted}>{team.members.length + providerChildren.length}</Text>
          </View>
          <ScrollView style={maxPreviewHeight} contentContainerStyle={styles.members}>
            {team.members.map((member) => {
              const current = member.agentId === agentId;
              return (
                <View key={member.agentId} style={current ? currentStyle : styles.member}>
                  <Icon name="User" size={14} color={theme.colors.foregroundMuted} />
                  <View style={styles.details}>
                    <Text numberOfLines={1} style={styles.label}>
                      {member.title || member.name}
                    </Text>
                    <Text numberOfLines={1} style={styles.muted}>
                      {tr(member.status)}
                      {current ? ` · ${tr("Current conversation")}` : ""}
                    </Text>
                    {member.readOnly ? (
                      <Text style={styles.muted}>{tr("Outside this task board")}</Text>
                    ) : null}
                  </View>
                </View>
              );
            })}
            {providerChildren.map((child) => (
              <View key={JSON.stringify([child.parentAgentId, child.id])} style={styles.member}>
                <Icon name="User" size={14} color={theme.colors.foregroundMuted} />
                <View style={styles.details}>
                  <Text numberOfLines={1} style={styles.label}>
                    {child.title || tr("Provider subagent")}
                  </Text>
                  <Text numberOfLines={1} style={styles.muted}>
                    {tr(child.status)} · {tr("Provider subagent")}
                  </Text>
                </View>
              </View>
            ))}
          </ScrollView>
          {team.tasks.length === 0 ? (
            <Text style={styles.muted}>{tr("No shared tasks")}</Text>
          ) : null}
        </>
      ) : (
        <Text style={styles.label}>{note}</Text>
      )}
      {team ? (
        <Pressable accessibilityRole="button" onPress={openPanel} style={styles.viewTeam}>
          <Text style={styles.strong}>{tr("View team")}</Text>
        </Pressable>
      ) : null}
    </View>
  );
}
