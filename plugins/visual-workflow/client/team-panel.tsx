import { useQuery } from "@tanstack/react-query";
import {
  type PluginWorkspacePanelProps,
  useRpc,
  useWorkspaceLayout,
} from "@getpaseo/plugin/client";
import { Icon, ScrollView } from "@getpaseo/plugin/client/ui";
import { useCallback, useMemo } from "react";
import { Pressable, Text, View } from "react-native";
import { teamView } from "../shared/team.js";
import { TeamCollaborationPanel } from "./TeamCollaborationPanel.js";
import { useLabels } from "./labels.js";
import { focusedTeamAgent, openTeamSidebar, type TeamSidebarParams } from "./team-sidebar.js";

const sidebarStyle = { flex: 1, minWidth: 0, minHeight: 0 } as const;

export function TeamPanel({
  params,
  workspaceId,
  theme,
  layout,
}: PluginWorkspacePanelProps<TeamSidebarParams>) {
  const tr = useLabels();
  const workspace = useWorkspaceLayout(workspaceId);
  const focusedAgent = useWorkspaceLayout(workspaceId, focusedTeamAgent);
  const selectedAgentId = params.agentId ?? focusedAgent;
  const openAgent = useCallback(
    (agentId: string) => {
      workspace.open({ panelId: "paseo/agent", params: { agentId } });
      if (params.agentId) openTeamSidebar(workspace, agentId);
      if (layout.compact) workspace.explorer.hide();
    },
    [workspace, params.agentId, layout.compact],
  );
  const styles = useTeamStyles(theme.colors);
  return (
    <View testID="workflow-team-sidebar" style={sidebarStyle}>
      {selectedAgentId ? (
        <TeamContent
          key={selectedAgentId}
          agentId={selectedAgentId}
          workspaceId={workspaceId}
          theme={theme}
          openAgent={openAgent}
        />
      ) : (
        <View style={styles.content}>
          <Text style={styles.muted}>{tr("Choose an agent conversation")}</Text>
        </View>
      )}
    </View>
  );
}

interface TeamContentProps extends Pick<PluginWorkspacePanelProps, "workspaceId" | "theme"> {
  agentId: string;
  openAgent?(agentId: string): void;
}

type Member = NonNullable<ReturnType<typeof teamView.output.parse>>["members"][number];

function TeamMember({
  member,
  current,
  openAgent,
  styles,
  color,
}: {
  member: Member;
  current: boolean;
  openAgent?: (agentId: string) => void;
  styles: ReturnType<typeof useTeamStyles>;
  color: string;
}) {
  const tr = useLabels();
  const open = useCallback(() => openAgent?.(member.agentId), [member.agentId, openAgent]);
  const title = member.title || member.name;
  const description = member.readOnly
    ? tr("Outside this task board")
    : (member.error ?? member.role);
  const content = (
    <>
      <Icon name="User" size={16} color={color} />
      <View style={styles.details}>
        <Text style={styles.label} numberOfLines={1}>
          {title}
        </Text>
        {description && description !== title && (
          <Text style={styles.muted} numberOfLines={2}>
            {description}
          </Text>
        )}
      </View>
      <Text style={styles.muted}>{tr(member.status)}</Text>
    </>
  );
  if (current || !openAgent || member.readOnly || member.state !== "active")
    return <View style={current ? styles.currentItem : styles.item}>{content}</View>;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`${tr("Open member conversation")} · ${title}`}
      onPress={open}
      style={styles.item}
    >
      {content}
    </Pressable>
  );
}

function useTeamStyles(colors: TeamContentProps["theme"]["colors"]) {
  return useMemo(() => {
    const item = {
      backgroundColor: colors.surface1,
      borderWidth: 1,
      borderColor: colors.border,
      borderRadius: 8,
      gap: 8,
      padding: 10,
      flexDirection: "row" as const,
      alignItems: "center" as const,
    };
    return {
      content: { padding: 12, gap: 8 },
      heading: { color: colors.foreground, fontSize: 14, fontWeight: "600" as const, marginTop: 6 },
      label: { color: colors.foreground, fontSize: 13, fontWeight: "500" as const },
      muted: { color: colors.foregroundMuted, fontSize: 12 },
      details: { flex: 1, minWidth: 0, gap: 2 },
      item,
      currentItem: { ...item, borderColor: colors.accent },
      task: { ...item, flexDirection: "column" as const, alignItems: "stretch" as const, gap: 4 },
    };
  }, [colors]);
}

export function TeamContent({ agentId, workspaceId, theme, openAgent }: TeamContentProps) {
  const tr = useLabels();
  const get = useRpc(teamView);
  const query = useQuery({
    queryKey: ["team", workspaceId, agentId],
    queryFn: () => get({ agentId, workspaceId }),
    refetchInterval: 3000,
  });
  const styles = useTeamStyles(theme.colors);
  if (!query.data) {
    const note =
      query.error?.message ?? tr(query.isPending ? "Loading team…" : "No team for this agent");
    return (
      <View style={styles.content}>
        <Text style={styles.muted}>{note}</Text>
      </View>
    );
  }
  const providerChildren = query.data.providerChildren ?? [];
  const titles = new Map(
    query.data.members
      .filter((member) => !member.readOnly)
      .map((member) => [member.name, member.title || member.name]),
  );
  return (
    <ScrollView contentContainerStyle={styles.content}>
      <Text accessibilityRole="header" style={styles.heading}>
        {tr("Team members")} · {query.data.members.length + providerChildren.length}
      </Text>
      {query.data.members.map((member) => (
        <TeamMember
          key={member.agentId}
          member={member}
          current={member.agentId === agentId}
          openAgent={openAgent}
          styles={styles}
          color={theme.colors.foregroundMuted}
        />
      ))}
      {providerChildren.map((child) => (
        <View key={JSON.stringify([child.parentAgentId, child.id])} style={styles.item}>
          <Icon name="User" size={16} color={theme.colors.foregroundMuted} />
          <View style={styles.details}>
            <Text style={styles.label} numberOfLines={1}>
              {child.title || tr("Provider subagent")}
            </Text>
            <Text style={styles.muted}>
              {tr("Provider subagent")} · {child.provider}
            </Text>
          </View>
          <Text style={styles.muted}>{tr(child.status)}</Text>
        </View>
      ))}
      <Text accessibilityRole="header" style={styles.heading}>
        {tr("Shared tasks")} · {query.data.tasks.length}
      </Text>
      {query.data.tasks.length === 0 ? (
        <Text style={styles.muted}>{tr("No shared tasks")}</Text>
      ) : null}
      {query.data.tasks.map((task) => (
        <View key={task.id} style={styles.task}>
          <Text style={styles.label}>{task.title}</Text>
          <Text style={styles.muted}>
            {tr(task.state)} ·{" "}
            {(task.owner && (titles.get(task.owner) ?? task.owner)) || tr("Unassigned")}
          </Text>
          {task.state === "pending" && !task.ready ? (
            <Text style={styles.muted}>{tr("Waiting for dependencies")}</Text>
          ) : null}
          {task.details ? (
            <Text selectable style={styles.muted}>
              {task.details}
            </Text>
          ) : null}
        </View>
      ))}
      <TeamCollaborationPanel agentId={agentId} workspaceId={workspaceId} theme={theme} />
    </ScrollView>
  );
}
