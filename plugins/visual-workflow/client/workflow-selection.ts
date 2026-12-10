import { useQuery } from "@tanstack/react-query";
import { type PluginScreenProps, useRpc } from "@getpaseo/plugin/client";
import { useCallback, useMemo, useState } from "react";
import { dshWorkbenchInfo } from "../shared/dsh-workbench.js";
import { useLabels } from "./labels.js";

export function useWorkflowDirectory(hostId: string) {
  const readInfo = useRpc(dshWorkbenchInfo);
  return useQuery({
    queryKey: ["visual-workflow", "workbench", hostId],
    queryFn: async () => {
      const result = await readInfo({});
      if (!result.ok) throw new Error(result.message);
      return result;
    },
    refetchInterval: 10000,
    retry: false,
  });
}

type Directory = NonNullable<ReturnType<typeof useWorkflowDirectory>["data"]>;
type Workspaces = ReadonlyMap<string, Directory["workspaces"][number]>;

function projectChoices(projects: Directory["projects"]) {
  const counts = new Map<string, number>();
  for (const { title } of projects) counts.set(title, (counts.get(title) ?? 0) + 1);
  return projects.map(({ id, title, directory }) => ({
    value: id,
    label: title,
    detail: (counts.get(title) ?? 0) > 1 ? directory : undefined,
  }));
}

function resolveWorkflowTarget(
  data: Directory | undefined,
  workspaceById: Workspaces,
  projectId: string,
  sessionId: string,
  routeWorkspaceId: string | undefined,
) {
  if (!data) return {};
  const routeWorkspace = workspaceById.get(routeWorkspaceId ?? "");
  if (routeWorkspaceId && !routeWorkspace && !projectId) return {};
  const requestedSession = data.sessions.find((entry) => entry.id === sessionId);
  const sessionWorkspace = requestedSession && workspaceById.get(requestedSession.workspaceId);
  const preferredProjectId = projectId || routeWorkspace?.projectId || sessionWorkspace?.projectId;
  const project =
    data.projects.find((entry) => entry.id === preferredProjectId) ?? data.projects[0];
  if (!project) return {};
  if (sessionWorkspace?.projectId === project.id) {
    return { project, workspace: sessionWorkspace, selected: requestedSession };
  }
  if (routeWorkspace?.projectId === project.id) return { project, workspace: routeWorkspace };
  const candidates = data.workspaces.filter((entry) => entry.projectId === project.id);
  return {
    project,
    workspace: candidates.find((row) => row.directory === project.directory) ?? candidates[0],
  };
}

export function useWorkflowSelection(
  data: Directory | undefined,
  params: PluginScreenProps["params"],
) {
  const tr = useLabels();
  const [projectId, setProjectId] = useState(params.projectId ?? "");
  const [sessionId, setSessionId] = useState(params.agentId ?? params.sessionId ?? "");
  const switchProject = useCallback((value: string) => {
    setProjectId(value);
    setSessionId("");
  }, []);
  const workspaceById = useMemo(
    () => new Map(data?.workspaces.map((workspace) => [workspace.id, workspace])),
    [data?.workspaces],
  );
  const { project, workspace, selected } = resolveWorkflowTarget(
    data,
    workspaceById,
    projectId,
    sessionId,
    params.workspaceId,
  );
  const projectOptions = useMemo(() => projectChoices(data?.projects ?? []), [data?.projects]);
  const conversations = useMemo(
    () =>
      data?.sessions
        .filter((entry) => workspaceById.get(entry.workspaceId)?.projectId === project?.id)
        .map(({ id, title }) => ({ value: id, label: title })) ?? [],
    [data?.sessions, project?.id, workspaceById],
  );
  const sessionOptions = useMemo(
    () => [
      { value: "", label: tr("No conversation selected"), display: tr("Conversation") },
      ...conversations,
    ],
    [conversations, tr],
  );
  return {
    project,
    workspace,
    projectOptions,
    sessionOptions,
    conversations,
    selectedSession: selected?.id ?? "",
    switchProject,
    setSessionId,
  };
}
