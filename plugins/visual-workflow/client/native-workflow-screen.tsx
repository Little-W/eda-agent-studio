import type { PluginScreenProps } from "@getpaseo/plugin/client";
import { SettingsSelect } from "@getpaseo/plugin/client/ui";
import { useCallback, useMemo } from "react";
import { Text, View } from "react-native";
import { useLabels } from "./labels.js";
import { WorkflowContent } from "./workflow-panel.js";
import { useWorkflowDirectory, useWorkflowSelection } from "./workflow-selection.js";

const screenStyle = { flex: 1 } as const;
const pickerStyle = { paddingHorizontal: 16, paddingTop: 12 } as const;

export function NativeWorkflowScreen({
  host,
  layout,
  navigation,
  openScreen,
  params,
  theme,
}: PluginScreenProps) {
  const tr = useLabels();
  const directory = useWorkflowDirectory(host.id);
  const {
    project,
    workspace,
    projectOptions,
    sessionOptions,
    selectedSession,
    switchProject,
    setSessionId,
  } = useWorkflowSelection(directory.data, params);
  const target = useMemo(
    () => ({
      templateId: params.templateId,
      runId: params.runId,
      sessionId: selectedSession || undefined,
    }),
    [params.templateId, params.runId, selectedSession],
  );
  const options = useMemo(
    () =>
      projectOptions.map(({ value, label, detail }) => ({
        value,
        label: detail ? `${label} · ${detail}` : label,
      })),
    [projectOptions],
  );
  const openAgent = useCallback(
    (agentId: string) => navigation?.openAgent({ agentId }),
    [navigation],
  );
  const openTeam = useCallback(
    (agentId: string) => {
      if (workspace)
        openScreen({ screenId: "team", params: { workspaceId: workspace.id, agentId } });
    },
    [workspace, openScreen],
  );
  const openRuns = useCallback(
    (runId?: string) => {
      if (workspace)
        openScreen({
          screenId: "runs",
          params: {
            workspaceId: workspace.id,
            ...(runId ? { runId } : {}),
            ...(params.templateId ? { templateId: params.templateId } : {}),
          },
        });
    },
    [workspace, openScreen, params.templateId],
  );
  const textStyle = useMemo(() => ({ color: theme.colors.foreground, padding: 16 }), [theme]);
  return (
    <View style={screenStyle}>
      {project &&
      workspace &&
      (!params.workspaceId ||
        !(params.templateId || params.runId) ||
        workspace.id === params.workspaceId) ? (
        <>
          <View style={pickerStyle}>
            <SettingsSelect
              label={tr("Project")}
              value={project.id}
              options={options}
              onValueChange={switchProject}
            />
            <SettingsSelect
              label={tr("Conversation")}
              value={selectedSession}
              options={sessionOptions}
              onValueChange={setSessionId}
            />
          </View>
          <WorkflowContent
            key={JSON.stringify([workspace.id, selectedSession])}
            target={target}
            hostId={host.id}
            theme={theme}
            layout={layout}
            workspaceId={workspace.id}
            openAgent={navigation ? openAgent : undefined}
            openTeam={openTeam}
            showWorkspace={navigation?.openWorkspace}
            openRuns={openRuns}
          />
        </>
      ) : (
        <Text style={textStyle}>
          {directory.error?.message ??
            tr(directory.isPending ? "Loading projects…" : "No project available")}
        </Text>
      )}
    </View>
  );
}
