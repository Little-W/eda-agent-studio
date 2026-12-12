import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  type PluginScreenProps,
  type PluginWorkspacePanelProps,
  usePaseo,
  useRpc,
  useWorkspace,
  useWorkspaceLayout,
} from "@getpaseo/plugin/client";
import { copyText, Loading, ScrollView, SettingsSelect } from "@getpaseo/plugin/client/ui";
import { Children, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { View, type ScrollView as NativeScrollView } from "react-native";
import { useLabels } from "./labels";
import { ContextPicker } from "./context-picker";
import { Generation } from "./generation";
import { Workflows, type WorkflowTarget } from "./workflows";
import { Verification } from "./verification";
import { JobResults, jobSummary, jobLabels, toolName, jobStatusColor } from "./job-results";
import { Reports, type ReportTarget } from "./reports";
import { Scripts } from "./scripts";
import { PathActions, PathField, PathProvider } from "./paths";
import { FlowConfiguration, type FlowActions } from "./flow-configuration";
import { FlowActionsFooter } from "./flow-actions-footer";
import { ListEntry, SlideIn } from "./motion";
import {
  Button,
  Card,
  Code,
  Copy,
  Field,
  Item,
  Notice,
  Section,
  Tabs,
  column,
  rail,
  width,
  type Colors,
} from "./ui";
import {
  edaCancel,
  edaEnvironment,
  edaJobs,
  edaProjects,
  edaRead,
  edaRun,
  object,
  tools,
} from "../shared/eda";
import {
  entries,
  record,
  text,
  toolLabels,
  type RecordValue,
  type ToolDraft,
  type SharedProps,
} from "./model";
const tabs = [
  { key: "Projects", icon: "FolderOpen" },
  { key: "Scripts", icon: "FileCode" },
  { key: "Generation", icon: "Layers" },
  { key: "Workflows", icon: "Workflow" },
  { key: "Verification", icon: "Activity" },
  { key: "Jobs", icon: "ListChecks" },
  { key: "Reports", icon: "FileBarChart" },
  { key: "Documents", icon: "BookOpen" },
] as const;
type Tab = (typeof tabs)[number]["key"];
function entryTab(section?: string) {
  if (section === "documents") return "Documents";
  if (section === "reports") return "Reports";
}
const visiblePanel = { gap: 24 } as const;
const hiddenPanel = { display: "none" } as const;
const workbenchScroll = { flex: 1, minHeight: 0 } as const;
const contextBar = { ...rail, columnGap: 8, rowGap: 5, paddingVertical: 4 } as const;
const split = { ...rail, alignItems: "flex-start", gap: 20 } as const;
const splitMain = { minWidth: 0, flexGrow: 2, flexShrink: 1, flexBasis: 440 } as const;
const splitAside = { minWidth: 0, flexGrow: 1, flexShrink: 1, flexBasis: 270 } as const;
const toolOptions = tools.map((value) => ({ value, label: toolLabels[value] }));

function errorMessage(error: unknown) {
  return error instanceof Error ? error.message : String(error);
}

function FieldPair({ children }: { children: ReactNode }) {
  return (
    <View style={rail}>
      {Children.map(children, (field) => (
        <View style={column}>{field}</View>
      ))}
    </View>
  );
}

function Dump({ colors, value }: { colors: Colors; value: unknown }) {
  return <Code colors={colors}>{JSON.stringify(value, null, 2)}</Code>;
}

export function ToolboxScreen(props: PluginScreenProps) {
  return (
    <ToolboxScreenContent
      key={JSON.stringify([
        props.host.id,
        props.params.projectId,
        props.params.workspaceId,
        props.params.agentId,
        props.params.sessionId,
        props.params.runId,
        props.params.section,
      ])}
      {...props}
    />
  );
}

function ToolboxScreenContent({ theme, params, host, layout, navigation }: PluginScreenProps) {
  const tr = useLabels();
  const paseo = usePaseo();
  const directory = useQuery({
    queryKey: ["eda-toolbox", host.id, "context"],
    queryFn: async () => {
      const [projectResult, workspaces, agents] = await Promise.all([
        paseo.projects.list(),
        (async () => {
          const workspaceRows = [];
          let cursor: string | undefined;
          do {
            const page = await paseo.workspaces.list({ page: { limit: 200, cursor } });
            workspaceRows.push(...page.entries);
            cursor = page.pageInfo.nextCursor ?? undefined;
          } while (cursor);
          return workspaceRows.filter(
            (item) =>
              !item.archivingAt && item.workspaceDirectory && !item.background && !item.internal,
          );
        })(),
        (async () => {
          const agentRows = [];
          let cursor: string | undefined;
          do {
            const page = await paseo.agents.list({
              page: { limit: 200, cursor },
              sort: [{ key: "created_at", direction: "desc" }],
            });
            agentRows.push(...page.entries.map(({ agent }) => agent));
            cursor = page.pageInfo.nextCursor ?? undefined;
          } while (cursor);
          return agentRows.filter(
            (agent) =>
              !agent.archivedAt &&
              !agent.background &&
              !agent.internal &&
              !agent.labels["paseo.parent-agent-id"] &&
              !agent.labels["visual-workflow/run"] &&
              !agent.labels["visual-workflow/service-user"],
          );
        })(),
      ]);
      return { projects: projectResult.projects, workspaces, agents };
    },
    refetchInterval: 10000,
  });
  const [projectId, setProjectId] = useState(params.projectId ?? "");
  const [sessionId, setSessionId] = useState(params.agentId ?? params.sessionId ?? "");
  const [selectedWorkspaceId, selectWorkspace] = useState("");
  const [rememberedTab, setRememberedTab] = useState<Tab | undefined>(() =>
    entryTab(params.section),
  );
  const workspaces = directory.data?.workspaces ?? [];
  const routeWorkspace = workspaces.find((item) => item.id === params.workspaceId);
  const selectedAgent = directory.data?.agents.find((agent) => agent.id === sessionId);
  const selectedWorkspace = workspaces.find((item) => item.id === selectedAgent?.workspaceId);
  const preferredProject = projectId || routeWorkspace?.projectId || selectedWorkspace?.projectId;
  const project =
    directory.data?.projects.find((item) => item.projectId === preferredProject) ??
    directory.data?.projects.find((item) => item.projectId === workspaces[0]?.projectId) ??
    directory.data?.projects[0];
  const activeProjectId = project?.projectId;
  const projectWorkspaces = useMemo(
    () => (directory.data?.workspaces ?? []).filter((item) => item.projectId === activeProjectId),
    [directory.data, activeProjectId],
  );
  const routed = routeWorkspace?.projectId === activeProjectId ? routeWorkspace : undefined;
  const selected = selectedWorkspace?.projectId === activeProjectId ? selectedWorkspace : undefined;
  const workspace =
    projectWorkspaces.find((item) => item.id === selectedWorkspaceId) ??
    selected ??
    routed ??
    projectWorkspaces.find((item) => item.workspaceDirectory === project?.projectRootPath) ??
    projectWorkspaces[0];
  const workspaceOptions = useMemo(
    () =>
      (directory.data?.workspaces ?? [])
        .filter((item) => item.projectId === project?.projectId)
        .map((item) => ({
          value: item.id,
          label: item.name || item.workspaceDirectory || item.id,
          detail: item.workspaceDirectory,
        })),
    [directory.data, project?.projectId],
  );
  const colors = theme.colors;
  const projectOptions = useMemo(() => {
    const rows = directory.data?.projects ?? [];
    return rows.map((item) => ({
      value: item.projectId,
      label: item.projectDisplayName,
      detail:
        rows.filter((row) => row.projectDisplayName === item.projectDisplayName).length > 1
          ? item.projectRootPath
          : undefined,
    }));
  }, [directory.data]);
  const sessionOptions = useMemo(() => {
    const ids = new Set(projectWorkspaces.map((item) => item.id));
    return [
      { value: "", label: tr("No conversation selected") },
      ...(directory.data?.agents ?? [])
        .filter((agent) => agent.workspaceId && ids.has(agent.workspaceId))
        .map((agent) => ({ value: agent.id, label: agent.title || agent.id })),
    ];
  }, [directory.data, projectWorkspaces, tr]);
  const chooser = useCallback(
    (dirty = false, locked = false) =>
      project && (
        <>
          <ContextPicker
            colors={colors}
            compact={layout.compact}
            label={tr("Paseo project")}
            value={project.projectId}
            disabled={locked}
            losesDraft={dirty}
            options={projectOptions}
            onChange={(id) => {
              setProjectId(id);
              selectWorkspace("");
              setSessionId("");
            }}
            icon="FolderOpen"
            testID="eda-paseo-project-select"
          />
          {workspaceOptions.length > 1 && (
            <ContextPicker
              colors={colors}
              compact={layout.compact}
              label={tr("Paseo workspace")}
              value={workspace?.id ?? ""}
              disabled={locked}
              losesDraft={dirty}
              options={workspaceOptions}
              onChange={(id) => {
                selectWorkspace(id);
                setSessionId("");
              }}
              icon="GitBranch"
              testID="eda-paseo-workspace-select"
            />
          )}
          {workspace && (
            <ContextPicker
              colors={colors}
              compact={layout.compact}
              label={tr("Conversation")}
              value={selectedWorkspace?.projectId === project.projectId ? sessionId : ""}
              disabled={locked}
              losesDraft={(id) =>
                dirty &&
                !!id &&
                directory.data?.agents.find((agent) => agent.id === id)?.workspaceId !==
                  workspace.id
              }
              options={sessionOptions}
              onChange={(id) => {
                selectWorkspace(id ? "" : workspace.id);
                setSessionId(id);
              }}
              icon="MessagesSquare"
              testID="eda-conversation-select"
            />
          )}
        </>
      ),
    [
      project,
      selectedWorkspace,
      sessionId,
      projectOptions,
      sessionOptions,
      directory.data,
      workspace,
      workspaceOptions,
      tr,
      colors,
      layout.compact,
    ],
  );
  if (!workspace) {
    const noProject = tr("Add a Paseo project to use the EDA Toolbox.");
    const noWorkspace = tr(
      "This project has no active workspace. Open or create one to edit settings and generate scripts.",
    );
    const contextMessage = project ? noWorkspace : noProject;
    const message = directory.error ? errorMessage(directory.error) : contextMessage;
    return (
      <View style={{ flex: 1, backgroundColor: colors.surface0, padding: 16, gap: 12 }}>
        <View style={contextBar}>{chooser()}</View>
        {directory.isPending ? (
          <Loading />
        ) : (
          <Notice colors={colors} error={directory.isError}>
            {message}
          </Notice>
        )}
      </View>
    );
  }
  return (
    <Workbench
      key={host.id + workspace.id}
      colors={colors}
      compact={layout.compact}
      hostId={host.id}
      workspaceId={workspace.id}
      directory={workspace.workspaceDirectory}
      workflowRunId={workspace.id === params.workspaceId ? params.runId : undefined}
      showWorkspace={() =>
        navigation?.openWorkspace({ workspaceId: workspace.id, serverId: host.id })
      }
      chooser={chooser}
      initialTab={rememberedTab}
      observeTab={setRememberedTab}
    />
  );
}

export function Toolbox({
  theme,
  workspaceId,
  host,
  layout,
  params,
  tab,
}: PluginWorkspacePanelProps<{ runId?: string; section?: "reports" | "documents" }>) {
  const directory = useWorkspace(workspaceId, (item) => item.directory);
  return (
    <Workbench
      key={JSON.stringify([host.id, workspaceId, params.runId, params.section])}
      colors={theme.colors}
      compact={layout.compact}
      hostId={host.id}
      workspaceId={workspaceId}
      workflowRunId={params.runId}
      directory={directory ?? ""}
      instanceId={tab.id}
      initialTab={entryTab(params.section)}
    />
  );
}

const defaultJob: ToolDraft = { name: "dc", args: [], bundle: "", artifacts: "" };

interface ReadingPosition {
  tab: "Documents" | "Reports";
  report?: ReportTarget;
  documentTarget?: ReportTarget;
}

function useToolboxTab(
  hostId: string,
  workspaceId: string,
  instanceId: string,
  workflowRunId?: string,
  initialTab?: Tab,
) {
  const client = useQueryClient();
  const queryKey = useMemo(
    () => ["eda-toolbox", hostId, workspaceId, "reading-position", instanceId, workflowRunId],
    [hostId, workspaceId, instanceId, workflowRunId],
  );
  const [position] = useState(() => client.getQueryData<ReadingPosition>(queryKey));
  const [tab, setTab] = useState<Tab>(
    initialTab ?? position?.tab ?? (workflowRunId ? "Workflows" : "Projects"),
  );
  const [report, setReport] = useState(position?.report);
  const [documentTarget, setDocumentTarget] = useState(position?.documentTarget);
  useEffect(() => {
    if (tab === "Reports" || tab === "Documents")
      client.setQueryData<ReadingPosition>(queryKey, { tab, report, documentTarget });
    else client.removeQueries({ queryKey, exact: true });
  }, [tab, client, queryKey, report, documentTarget]);
  return { tab, setTab, report, setReport, documentTarget, setDocumentTarget };
}

function Workbench({
  instanceId = "screen",
  colors,
  compact,
  hostId,
  workspaceId,
  directory,
  chooser,
  workflowRunId,
  showWorkspace,
  initialTab,
  observeTab,
}: Omit<SharedProps, "tr" | "busy" | "act"> & {
  chooser?: (dirty: boolean, locked: boolean) => ReactNode;
  showWorkspace?: () => void;
  instanceId?: string;
  initialTab?: Tab;
  observeTab?: (tab: Tab) => void;
}) {
  const tr = useLabels();
  const workspaceLayout = useWorkspaceLayout(workspaceId);
  const projects = useRpc(edaProjects);
  const projectsQuery = useQuery({
    queryKey: ["eda-toolbox", hostId, workspaceId, "projects"],
    queryFn: async () => {
      const synced = record(
        await projects({ workspaceId, command: { action: "sync_workspace", workspaceId } }),
      );
      const rows = entries(await projects({ workspaceId, command: { action: "list" } }));
      return { rows, workspaceProjectId: text(record(synced.project).id) };
    },
  });
  const { tab, setTab, report, setReport, documentTarget, setDocumentTarget } = useToolboxTab(
    hostId,
    workspaceId,
    instanceId,
    workflowRunId,
    initialTab,
  );
  const [verificationOpened, setVerificationOpened] = useState(initialTab === "Verification");
  const [chosen, selectProject] = useState<string>();
  const [jobDraft, setJobDraft] = useState<ToolDraft>(defaultJob);
  const [focusedConfig, focusConfiguration] = useState<{ page: string; serial: number }>();
  const [flowSecondary, showFlowSecondary] = useState(false);
  const [flowActions, setFlowActions] = useState<FlowActions>();
  const scroll = useRef<NativeScrollView>(null);
  const receiveActions = useCallback((actions: FlowActions | undefined) => {
    if (actions?.invalid) scroll.current?.scrollTo({ y: 0, animated: false });
    setFlowActions(actions);
  }, []);
  const secondary = flowSecondary && tab === "Projects";
  const documents = tab === "Documents";
  const inLibrary = documents || tab === "Reports";
  const selection = documents ? documentTarget : report;
  const reportFocused = compact && inLibrary && !!selection;
  useEffect(() => {
    scroll.current?.scrollTo({ x: 0, y: 0, animated: false });
  }, [secondary, tab]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const rows = projectsQuery.data?.rows ?? [];
  const project =
    (chosen !== undefined
      ? rows.find((item) => item.id === chosen)
      : rows.find((item) => item.id === projectsQuery.data?.workspaceProjectId)) ?? null;
  const projectId = text(project?.id);
  const choices = useMemo(
    () => [
      { value: "", label: tr("Select an EDA project") },
      ...(projectsQuery.data?.rows ?? []).map((item) => ({
        value: text(item.id),
        label: item.archived ? `${item.name} · ${tr("Archived")}` : text(item.name),
        detail: text(item.root),
      })),
    ],
    [projectsQuery.data, tr],
  );
  const tabOptions = useMemo(
    () => tabs.map(({ key, icon }) => ({ key, icon, label: tr(key) })),
    [tr],
  );

  const runAction = useCallback(async (action: () => Promise<unknown>) => {
    setBusy(true);
    setError("");
    try {
      await action();
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      setBusy(false);
    }
  }, []);
  const act = useCallback((action: () => Promise<unknown>) => void runAction(action), [runAction]);
  const { refetch: refetchProjects } = projectsQuery;
  const reloadProjects = useCallback(async () => {
    await refetchProjects();
  }, [refetchProjects]);
  function changeTab(value: Tab) {
    setError("");
    if (value === "Verification") setVerificationOpened(true);
    setTab(value);
    observeTab?.(value);
  }
  const common: SharedProps = {
    colors,
    compact,
    hostId,
    workspaceId,
    directory,
    workflowRunId,
    tr,
    busy,
    act,
  };
  function openPanel(panelId: string, params: Record<string, string | number>, explorer = false) {
    common.act(async () => {
      try {
        workspaceLayout.open(
          { panelId, params },
          explorer ? { placement: { type: "explorer" } } : undefined,
        );
      } catch (cause) {
        if (
          panelId === "visual-workflow/workflow" &&
          errorMessage(cause).includes("is not registered")
        ) {
          throw new Error(tr("Enable the Visual Workflow plugin on this host to open workflows."), {
            cause,
          });
        }
        throw cause;
      }
      showWorkspace?.();
    });
  }
  function openWorkflow(target: WorkflowTarget) {
    openPanel("visual-workflow/workflow", { ...target });
  }
  const projectContext = ["Projects", "Scripts", "Generation", "Workflows"].includes(tab);
  const canEdit = project && !project.archived;
  return (
    <PathProvider hostId={hostId}>
      <View
        testID="eda-workbench"
        style={{ flex: 1, minHeight: 0, backgroundColor: colors.surface0 }}
      >
        {!reportFocused && (
          <View
            style={{
              borderBottomColor: colors.border,
              borderBottomWidth: 1,
              backgroundColor: colors.surface0,
            }}
          >
            <View style={{ ...width, paddingHorizontal: 14, paddingTop: 5, gap: 2 }}>
              {!secondary && (chooser || (projectContext && rows.length > 1)) && (
                <View style={contextBar}>
                  {chooser?.(!!flowActions?.draftPage, busy)}
                  {chooser && !compact && (
                    <PathActions
                      colors={colors}
                      compact={compact}
                      value={directory}
                      label={tr("Paseo workspace")}
                    />
                  )}
                  {projectContext && rows.length > 1 && (
                    <ContextPicker
                      colors={colors}
                      compact={compact}
                      label={tr("EDA configuration")}
                      icon="SlidersHorizontal"
                      testID="eda-project-select"
                      value={projectId}
                      losesDraft={!!flowActions?.draftPage}
                      options={choices}
                      onChange={(id) => {
                        selectProject(id);
                        setError("");
                      }}
                      disabled={busy || rows.length === 0}
                    />
                  )}
                </View>
              )}
              <Tabs
                colors={colors}
                compact={compact}
                label={tr("Toolbox sections")}
                navigation
                testID="eda-tabs"
                items={tabOptions}
                value={tab}
                onChange={changeTab}
              />
            </View>
          </View>
        )}
        {inLibrary && error && (
          <View style={{ padding: 12 }}>
            <Notice colors={colors} error>
              {error}
            </Notice>
          </View>
        )}
        {inLibrary && (
          <Reports
            {...common}
            key={tab}
            documents={documents}
            target={selection}
            select={documents ? setDocumentTarget : setReport}
            openSource={(path, lineStart) =>
              openPanel("paseo/file", { path, ...(lineStart ? { lineStart } : {}) })
            }
          />
        )}
        <ScrollView
          style={inLibrary ? hiddenPanel : workbenchScroll}
          testID="eda-content"
          ref={scroll}
          contentContainerStyle={{
            ...width,
            paddingHorizontal: 16,
            paddingTop: 18,
            paddingBottom: 28,
            gap: 24,
            overflow: "hidden",
          }}
        >
          {(error || (projectContext && projectsQuery.error)) && (
            <Notice colors={colors} error>
              {error || errorMessage(projectsQuery.error)}
            </Notice>
          )}
          {Boolean(workflowRunId) && (tab === "Jobs" || tab === "Verification") && (
            <View style={rail}>
              <Copy colors={colors} quiet>
                {tr("Workflow instance")} · {workflowRunId}
              </Copy>
              <Button
                colors={colors}
                compact={compact}
                icon="Workflow"
                label={tr("Open workflow run")}
                onPress={() => openWorkflow({ runId: workflowRunId })}
              />
            </View>
          )}
          <View style={tab === "Projects" ? visiblePanel : hiddenPanel}>
            <Projects
              {...common}
              key={projectId}
              project={project}
              focus={focusedConfig?.page}
              focusSerial={focusedConfig?.serial}
              secondary={secondary}
              onSecondary={showFlowSecondary}
              onFlowActions={receiveActions}
              loading={projectsQuery.isPending}
              select={selectProject}
              showFiles={() => openPanel("paseo/files", {}, true)}
              reload={reloadProjects}
            />
          </View>
          {(tab === "Scripts" || tab === "Generation") && !canEdit && (
            <Notice colors={colors}>
              {tr(
                project?.archived
                  ? "Restore this project before working with its scripts."
                  : "Select or create an EDA project first.",
              )}
            </Notice>
          )}
          {canEdit && (
            <>
              <View style={tab === "Scripts" ? visiblePanel : hiddenPanel}>
                <Scripts
                  key={projectId}
                  {...common}
                  active={tab === "Scripts"}
                  projectId={projectId}
                  root={text(project?.root)}
                />
              </View>
              <View style={tab === "Generation" ? visiblePanel : hiddenPanel}>
                <Generation
                  key={projectId}
                  {...common}
                  project={project}
                  draftPage={
                    flowActions?.projectId === projectId ? flowActions?.draftPage : undefined
                  }
                  configure={(page) => {
                    focusConfiguration((current) => ({ page, serial: (current?.serial ?? 0) + 1 }));
                    changeTab("Projects");
                  }}
                  reload={async () => {
                    await projectsQuery.refetch();
                  }}
                  review={(draft) => {
                    setJobDraft(draft);
                    changeTab("Jobs");
                  }}
                />
              </View>
            </>
          )}
          {tab === "Workflows" && (
            <Workflows
              {...common}
              projectTemplate={text(record(project?.workflow).templateId)}
              open={openWorkflow}
              showJobs={() => changeTab("Jobs")}
              showVerification={() => changeTab("Verification")}
            />
          )}
          {verificationOpened && (
            <View style={tab === "Verification" ? visiblePanel : hiddenPanel}>
              <Verification {...common} />
            </View>
          )}
          <View style={tab === "Jobs" ? visiblePanel : hiddenPanel}>
            <Jobs
              {...common}
              openWorkflow={openWorkflow}
              openFile={(path, line) => {
                setReport({ path, line });
                changeTab("Reports");
              }}
              active={tab === "Jobs"}
              draft={jobDraft}
              setDraft={setJobDraft}
            />
          </View>
        </ScrollView>
        {tab === "Projects" && canEdit && (
          <FlowActionsFooter
            colors={colors}
            compact={compact}
            tr={tr}
            actions={flowActions?.projectId === projectId ? flowActions : undefined}
          />
        )}
      </View>
    </PathProvider>
  );
}

function Projects({
  colors,
  compact,
  directory,
  workspaceId,
  tr,
  busy,
  act,
  project,
  focus,
  focusSerial,
  secondary,
  onSecondary,
  onFlowActions,
  loading,
  select,
  showFiles,
  reload,
}: SharedProps & {
  project: RecordValue | null;
  focus?: string;
  focusSerial?: number;
  secondary: boolean;
  onSecondary(value: boolean): void;
  onFlowActions(value: FlowActions | undefined): void;
  loading: boolean;
  select(id: string): void;
  showFiles(): void;
  reload(): Promise<void>;
}) {
  const call = useRpc(edaProjects);
  const [form, setForm] = useState<"create" | "import" | null>(null);
  const [name, setName] = useState("");
  const [root, setRoot] = useState(directory);
  const [importFile, setImportFile] = useState("");
  const [detailsOpen, showDetails] = useState(false);
  const [confirmArchive, askArchive] = useState(false);
  const [details, setDetails] = useState<{ revision: number; values: RecordValue }>();
  const revision = Number(project?.revision);
  const projectId = text(project?.id);
  const managed = Boolean(project?.paseoProjectId);
  const overview = details?.values ?? project;
  function identityChange(key: string, value: RecordValue[string]) {
    setDetails((current) => ({
      revision: current?.revision ?? revision,
      values: { ...current?.values, [key]: value },
    }));
  }
  function field(label: string, key: string, multiline = false) {
    const change = (value: string) => identityChange(key, value);
    const value = text(overview?.[key] ?? project?.[key]);
    if (["root", "rtlRoot", "workspace"].includes(key))
      return (
        <PathField
          colors={colors}
          compact={compact}
          label={tr(label)}
          value={value}
          change={change}
          base={directory}
        />
      );
    return (
      <Field
        colors={colors}
        compact={compact}
        label={tr(label)}
        value={value}
        onChange={change}
        multiline={multiline}
      />
    );
  }
  const button = (
    label: string,
    onPress: () => void,
    options: { icon?: string; primary?: boolean; disabled?: boolean } = {},
  ) => (
    <Button
      colors={colors}
      compact={compact}
      label={tr(label)}
      onPress={onPress}
      {...options}
      disabled={busy || options.disabled}
    />
  );
  const toggleForm = (target: typeof form) => {
    setForm(form === target ? null : target);
    setRoot(target === "import" ? "" : directory);
  };

  return (
    <>
      {!secondary && (
        <Section
          colors={colors}
          label={project ? text(project.name) : tr("Projects")}
          hint={
            project
              ? text(project.root)
              : tr("Manage design inputs, tool parameters and physical design settings.")
          }
          actions={() => (
            <View style={rail}>
              {button("Workspace files", showFiles, { icon: "Files" })}
              {project &&
                button(
                  detailsOpen ? "Hide project details" : "Project details",
                  () => {
                    showDetails(!detailsOpen);
                    setForm(null);
                    askArchive(false);
                  },
                  { icon: detailsOpen ? "ChevronUp" : "SlidersHorizontal" },
                )}
            </View>
          )}
        >
          {(!project || detailsOpen) && (
            <View style={rail}>
              {button("New EDA configuration", () => toggleForm("create"), {
                icon: "Plus",
                primary: !project && !form,
              })}
              {button("Import project file", () => toggleForm("import"), { icon: "Upload" })}
              {project &&
                button(
                  "Copy project JSON",
                  () => act(() => copyText(JSON.stringify(project, null, 2))),
                  { icon: "Copy" },
                )}
              {project &&
                button(
                  project.archived ? "Restore project" : "Archive project",
                  () => {
                    if (!project.archived && !confirmArchive) {
                      askArchive(true);
                      return;
                    }
                    act(async () => {
                      await call({
                        command: { action: "archive", projectId, archived: !project.archived },
                      });
                      askArchive(false);
                      await reload();
                    });
                  },
                  { icon: project.archived ? "ArchiveRestore" : "Archive" },
                )}
              {confirmArchive && (
                <>
                  <Copy colors={colors} quiet>
                    {tr(
                      "Select Archive project again to confirm. Archived settings are read-only.",
                    )}
                  </Copy>
                  {button("Cancel", () => askArchive(false))}
                </>
              )}
            </View>
          )}
          {project?.archived === true && (
            <Notice colors={colors}>
              {tr("Restore this project before working with its scripts.")}
            </Notice>
          )}
          {form && (
            <Card colors={colors}>
              <Copy colors={colors} strong>
                {tr(form === "create" ? "New EDA configuration" : "Import project file")}
              </Copy>
              {form === "create" ? (
                <Field
                  colors={colors}
                  label={tr("Project name")}
                  placeholder="demo_soc"
                  value={name}
                  onChange={setName}
                />
              ) : (
                <PathField
                  colors={colors}
                  compact={compact}
                  label={tr("Project file from workspace (.json)")}
                  value={importFile}
                  change={setImportFile}
                  base={directory}
                  directory={false}
                  relative
                />
              )}
              <PathField
                colors={colors}
                compact={compact}
                label={tr(
                  form === "create" ? "Absolute source root" : "Import base directory (optional)",
                )}
                value={root}
                change={setRoot}
                base={directory}
              />
              <View style={rail}>
                {button(
                  form === "create" ? "Create project" : "Import project",
                  () =>
                    act(async () => {
                      if (form === "create") {
                        const result = object.parse(
                          await call({
                            workspaceId,
                            command: {
                              action: "create",
                              name: name.trim(),
                              root: root.trim() || directory,
                            },
                          }),
                        );
                        select(text(result.id));
                      } else {
                        const imported = await call({
                          workspaceId,
                          command: {
                            action: "import_file",
                            file: importFile.trim(),
                            baseDirectory: root.trim(),
                          },
                        });
                        const first = entries(imported)[0];
                        const importedProject = object.safeParse(first?.project).data;
                        if (importedProject) select(text(importedProject.id));
                      }
                      setName("");
                      setImportFile("");
                      setForm(null);
                      await reload();
                    }),
                  {
                    primary: true,
                    disabled:
                      form === "create"
                        ? !name.trim() || !(root.trim() || directory)
                        : !importFile.trim(),
                  },
                )}
                {button("Close", () => setForm(null))}
              </View>
            </Card>
          )}
          {!project && !loading && !form && (
            <Notice colors={colors}>
              {tr(
                "The EDA project uses the selected Paseo project. Choose a workspace to continue.",
              )}
            </Notice>
          )}
          {loading && <Loading />}
        </Section>
      )}
      {project && (
        <>
          {!secondary && detailsOpen && !form && (
            <Card colors={colors}>
              <SlideIn variant="reveal" style={visiblePanel}>
                {managed ? (
                  <>
                    <Copy colors={colors} quiet>
                      {tr("The project name and source root follow Paseo.")}
                    </Copy>
                    {field("Technology / process", "technology")}
                  </>
                ) : (
                  <FieldPair>
                    {field("Project name", "name")}
                    {field("Technology / process", "technology")}
                  </FieldPair>
                )}
                {field("Project description", "description")}
                {managed ? (
                  field("RTL source directory", "rtlRoot")
                ) : (
                  <>
                    <FieldPair>
                      {field("Absolute source root", "root")}
                      {field("RTL source directory", "rtlRoot")}
                    </FieldPair>
                    {field("Project working directory", "workspace")}
                  </>
                )}
                {field("Project goal", "goal")}
                {field("Project notes", "notes", true)}
                <Field
                  colors={colors}
                  compact={compact}
                  label={tr("Workflow template ID")}
                  placeholder="tpl-builtin-dft-7stage-flow"
                  value={text(record(overview?.workflow ?? project.workflow).templateId)}
                  onChange={(templateId) =>
                    identityChange("workflow", {
                      ...record(overview?.workflow ?? project.workflow),
                      templateId,
                    })
                  }
                />
                <Field
                  colors={colors}
                  compact={compact}
                  label={tr("Workflow goals (one per line)")}
                  value={
                    Array.isArray(record(overview?.workflow ?? project.workflow).taskGoals)
                      ? (record(overview?.workflow ?? project.workflow).taskGoals as unknown[])
                          .map(text)
                          .join("\n")
                      : ""
                  }
                  onChange={(value) =>
                    identityChange("workflow", {
                      ...record(overview?.workflow ?? project.workflow),
                      taskGoals: value.split(/\r?\n/),
                    })
                  }
                  multiline
                />
                {button(
                  "Save project details",
                  () =>
                    act(async () => {
                      if (!details) return;
                      await call({
                        command: {
                          action: "save",
                          projectId,
                          expectedRevision: details.revision,
                          changes: details.values,
                        },
                      });
                      await reload();
                      setDetails(undefined);
                    }),
                  { icon: "Save", disabled: !details || project.archived === true },
                )}
              </SlideIn>
            </Card>
          )}
          <FlowConfiguration
            {...{
              colors,
              compact,
              directory,
              workspaceId,
              tr,
              busy,
              act,
              project,
              focus,
              focusSerial,
              onSecondary,
              onActions: onFlowActions,
              reload,
            }}
            hostId=""
          />
        </>
      )}
    </>
  );
}

function executableAvailability(entry: RecordValue) {
  if (entry.available) return "Available";
  return entry.enabled ? "Unavailable" : "Not configured";
}

function JobArgumentFields({
  colors,
  compact,
  tr,
  busy,
  draft,
  setDraft,
}: Pick<SharedProps, "colors" | "compact" | "tr" | "busy"> & {
  draft: ToolDraft;
  setDraft(value: ToolDraft): void;
}) {
  return (
    <View style={{ gap: 8 }}>
      <Copy colors={colors} strong>
        {tr("Executable arguments")}
      </Copy>
      {draft.args.map((value, index) => (
        // oxlint-disable-next-line react/no-array-index-key -- Command arguments are edited by position.
        <SlideIn key={index} variant="reveal" style={visiblePanel}>
          <View style={rail}>
            <View style={column}>
              <Field
                colors={colors}
                compact={compact}
                label={`${tr("Argument")} ${index + 1}`}
                value={value}
                onChange={(argument) =>
                  setDraft({
                    ...draft,
                    args: draft.args.map((item, at) => (at === index ? argument : item)),
                  })
                }
                code
              />
            </View>
            <Button
              colors={colors}
              compact={compact}
              icon="Trash2"
              label={tr("Remove entry")}
              onPress={() =>
                setDraft({ ...draft, args: draft.args.filter((_, at) => at !== index) })
              }
            />
          </View>
        </SlideIn>
      ))}
      <Button
        colors={colors}
        compact={compact}
        icon="Plus"
        label={tr("Add argument")}
        disabled={busy || draft.args.length >= 256}
        onPress={() => setDraft({ ...draft, args: [...draft.args, ""] })}
      />
    </View>
  );
}

function Jobs({
  colors,
  compact,
  hostId,
  workspaceId,
  tr,
  act,
  busy,
  draft,
  setDraft,
  active,
  directory,
  workflowRunId,
  openFile,
  openWorkflow,
}: SharedProps & {
  openFile(path: string, lineStart?: number): void;
  openWorkflow(target: WorkflowTarget): void;
  draft: ToolDraft;
  setDraft(value: ToolDraft): void;
  active: boolean;
}) {
  const jobs = useRpc(edaJobs);
  const run = useRpc(edaRun);
  const environment = useRpc(edaEnvironment);
  const read = useRpc(edaRead);
  const cancel = useRpc(edaCancel);
  const jobsQuery = useQuery({
    queryKey: ["eda-toolbox", hostId, workspaceId, "jobs", workflowRunId],
    queryFn: () => jobs({ workspaceId, workflowRunId }),
    enabled: active,
    refetchInterval: 4000,
  });
  const [environmentResult, setEnvironment] = useState<RecordValue>();
  const [selected, setSelected] = useState("");
  const [file, setFile] = useState("stdout.log");
  const readVersion = useRef(0);
  const [page, setPage] = useState<{ value: string; offset: number; complete: boolean }>();
  const [details, showDetails] = useState(false);
  const [filter, filterJobs] = useState("");
  const term = filter.trim().toLowerCase();
  const visibleJobs = (jobsQuery.data ?? []).filter(
    (job) =>
      !term ||
      [
        job.id,
        job.tool,
        toolName(job.tool),
        job.status,
        tr(jobLabels[text(job.status)] ?? text(job.status)),
        job.workflowRunId,
        job.createdAt,
      ].some((value) => text(value).toLowerCase().includes(term)),
  );
  const current = jobsQuery.data?.find(({ id }) => id === selected);
  const status = (value: unknown) => tr(jobLabels[text(value)] ?? text(value));
  const select = (id: string) => {
    readVersion.current++;
    setSelected(id);
    setFile("stdout.log");
    setPage(undefined);
    showDetails(false);
  };

  return (
    <>
      <View style={split}>
        <View style={splitMain}>
          <Section
            colors={colors}
            label={tr("New job")}
            hint={tr("Review the executable, arguments and expected outputs before starting.")}
            actions={() => (
              <Button
                colors={colors}
                compact={compact}
                icon="CircleCheck"
                label={tr("Check configured executables")}
                disabled={busy}
                onPress={() => act(async () => setEnvironment(await environment({})))}
              />
            )}
          >
            <Card colors={colors}>
              <SettingsSelect
                label={tr("Executable")}
                value={draft.name}
                options={toolOptions}
                onValueChange={(name) => setDraft({ ...draft, name })}
                disabled={busy}
              />
              <JobArgumentFields
                colors={colors}
                compact={compact}
                tr={tr}
                busy={busy}
                draft={draft}
                setDraft={setDraft}
              />
              <FieldPair>
                <PathField
                  colors={colors}
                  compact={compact}
                  label={tr("Bundle directory (optional)")}
                  value={draft.bundle}
                  base={directory}
                  change={(bundle) => setDraft({ ...draft, bundle })}
                />
                <Field
                  colors={colors}
                  label={tr("Expected artifacts, separated by commas")}
                  value={draft.artifacts}
                  onChange={(artifacts) => setDraft({ ...draft, artifacts })}
                />
              </FieldPair>
              <Button
                colors={colors}
                compact={compact}
                icon="Play"
                label={tr("Start job")}
                primary
                disabled={busy}
                onPress={() =>
                  act(async () => {
                    const job = await run({
                      workspaceId,
                      workflowRunId,
                      tool: draft.name,
                      args: draft.args,
                      bundleDirectory: draft.bundle.trim() || undefined,
                      expectedArtifacts: draft.artifacts
                        .split(",")
                        .map((item) => item.trim())
                        .filter(Boolean),
                    });
                    select(text(job.id));
                    await jobsQuery.refetch();
                  })
                }
              />
            </Card>
            {environmentResult && (
              <Card colors={colors}>
                <Copy colors={colors} strong>
                  {tr("Executable availability")}
                </Copy>
                {entries(environmentResult.tools).map((entry) => (
                  <View key={text(entry.tool)} style={{ ...rail, justifyContent: "space-between" }}>
                    <Copy colors={colors}>{toolName(entry.tool)}</Copy>
                    <Copy colors={colors} quiet>
                      {tr(executableAvailability(entry))}
                    </Copy>
                  </View>
                ))}
                <Button
                  colors={colors}
                  compact={compact}
                  label={tr("Close")}
                  onPress={() => setEnvironment(undefined)}
                />
              </Card>
            )}
          </Section>
        </View>
        <View style={splitAside}>
          <Section
            colors={colors}
            label={tr("Job history")}
            hint={tr("Jobs in the selected Paseo workspace.")}
          >
            {jobsQuery.error && (
              <Notice colors={colors} error>
                {errorMessage(jobsQuery.error)}
              </Notice>
            )}
            <Card colors={colors}>
              {jobsQuery.isPending && <Loading />}
              {jobsQuery.data?.length === 0 && (
                <Copy colors={colors} quiet>
                  {tr("No jobs in this workspace.")}
                </Copy>
              )}
              {Boolean(jobsQuery.data?.length) && (
                <Field
                  colors={colors}
                  compact={compact}
                  value={filter}
                  label={tr("Find a job")}
                  placeholder={tr("Tool, status or run ID")}
                  onChange={filterJobs}
                />
              )}
              {term && !visibleJobs.length && (
                <Copy colors={colors} quiet>
                  {tr("No matching jobs.")}
                </Copy>
              )}
              {visibleJobs.map((job, index) => (
                <ListEntry key={text(job.id)} index={active ? index : -1}>
                  <Item
                    colors={colors}
                    title={toolName(job.tool)}
                    detail={text(job.createdAt).replace("T", " ").slice(0, 19)}
                    selected={selected === job.id}
                    onPress={() => select(text(job.id))}
                    status={jobSummary(job, status(job.status))}
                    statusColor={jobStatusColor(job.status, colors)}
                  />
                </ListEntry>
              ))}
            </Card>
          </Section>
        </View>
      </View>
      {Boolean(selected) && (
        <Section
          colors={colors}
          label={tr("Job output")}
          hint={current ? `${toolName(current.tool)} · ${status(current.status)}` : selected}
          actions={() => (
            <Button
              colors={colors}
              compact={compact}
              label={tr(details ? "Hide job details" : "Show job details")}
              onPress={() => showDetails(!details)}
            />
          )}
        >
          {current && (
            <JobResults
              key={selected}
              job={current}
              colors={colors}
              compact={compact}
              tr={tr}
              busy={busy}
              act={act}
              openFile={openFile}
              openWorkflow={openWorkflow}
            />
          )}
          <Card colors={colors}>
            <PathField
              colors={colors}
              compact={compact}
              label={tr("Job-relative file")}
              value={file}
              base={text(current?.directory)}
              directory={false}
              relative
              change={(value) => {
                readVersion.current++;
                setFile(value);
                setPage(undefined);
              }}
            />
            <PathActions
              colors={colors}
              compact={compact}
              value={text(current?.directory)}
              label={tr("Job output")}
            />
            <View style={rail}>
              <Button
                colors={colors}
                compact={compact}
                icon="FileText"
                label={tr(page && !page.complete ? "Read next page" : "Read log")}
                disabled={busy || !file.trim()}
                onPress={() =>
                  act(async () => {
                    const version = ++readVersion.current;
                    const start = page && !page.complete ? page.offset : 0;
                    const data = await read({
                      jobId: selected,
                      file: file.trim(),
                      offset: start,
                      limit: 16384,
                    });
                    if (version !== readVersion.current) return;
                    setPage({ value: data.text, offset: data.nextOffset, complete: data.complete });
                  })
                }
              />
              {current?.status === "running" && (
                <Button
                  colors={colors}
                  compact={compact}
                  label={tr("Cancel job")}
                  disabled={busy}
                  onPress={() =>
                    act(async () => {
                      await cancel({ jobId: selected });
                      await jobsQuery.refetch();
                    })
                  }
                />
              )}
            </View>
            {page &&
              (page.value ? (
                <Code colors={colors}>{page.value}</Code>
              ) : (
                <Copy colors={colors} quiet>
                  {tr("The file is empty.")}
                </Copy>
              ))}
            {details && current && <Dump colors={colors} value={current} />}
          </Card>
        </Section>
      )}
    </>
  );
}
