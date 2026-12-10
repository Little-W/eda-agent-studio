import { useQuery } from "@tanstack/react-query";
import {
  type PluginScreenProps,
  type PluginWorkspacePanelProps,
  usePaseo,
  useRpc,
  useWorkspace,
  useWorkspaceLayout,
} from "@getpaseo/plugin/client";
import { copyText, Loading, ScrollView, SettingsSelect } from "@getpaseo/plugin/client/ui";
import { Children, useCallback, useMemo, useState, type ReactNode } from "react";
import { View } from "react-native";
import { useLabels } from "./labels";
import { ContextPicker } from "./context-picker";
import { Generation } from "./generation";
import { Workflows, type WorkflowTarget } from "./workflows";
import { Verification } from "./verification";
import { JobResults, jobSummary } from "./job-results";
import { Scripts } from "./scripts";
import { PathActions, PathField, PathProvider } from "./paths";
import { InputPaths } from "./project-inputs";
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
] as const;
type Tab = (typeof tabs)[number]["key"];
const projectSections = ["Project", "Toolbox", "Physical design", "MMMC"] as const;
type ProjectSection = (typeof projectSections)[number];
const projectFields = [
  "name",
  "description",
  "root",
  "rtlRoot",
  "workspace",
  "design",
  "technology",
  "targetLibraries",
  "targets",
  "workflow",
] as const;
const visiblePanel = { gap: 24 } as const;
const hiddenPanel = { display: "none" } as const;
const contextBar = { ...rail, columnGap: 18, rowGap: 5, paddingVertical: 4 } as const;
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
          const results = [];
          let cursor: string | undefined;
          do {
            const page = await paseo.workspaces.list({ page: { limit: 200, cursor } });
            results.push(...page.entries);
            cursor = page.pageInfo.nextCursor ?? undefined;
          } while (cursor);
          return results.filter(
            (item) =>
              !item.archivingAt && item.workspaceDirectory && !item.background && !item.internal,
          );
        })(),
        (async () => {
          const results = [];
          let cursor: string | undefined;
          do {
            const page = await paseo.agents.list({
              page: { limit: 200, cursor },
              sort: [{ key: "created_at", direction: "desc" }],
            });
            results.push(...page.entries.map(({ agent }) => agent));
            cursor = page.pageInfo.nextCursor ?? undefined;
          } while (cursor);
          return results.filter(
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
      const projectIds = new Set(workspaces.map((item) => item.projectId));
      return {
        projects: projectResult.projects.filter((item) => projectIds.has(item.projectId)),
        workspaces,
        agents,
      };
    },
    refetchInterval: 10000,
  });
  const [projectId, setProjectId] = useState(params.projectId ?? "");
  const [sessionId, setSessionId] = useState(params.agentId ?? params.sessionId ?? "");
  const workspaces = useMemo(() => directory.data?.workspaces ?? [], [directory.data?.workspaces]);
  const routeWorkspace = workspaces.find((item) => item.id === params.workspaceId);
  const selectedAgent = directory.data?.agents.find((agent) => agent.id === sessionId);
  const selectedWorkspace = workspaces.find((item) => item.id === selectedAgent?.workspaceId);
  const preferredProject = projectId || routeWorkspace?.projectId || selectedWorkspace?.projectId;
  const project =
    directory.data?.projects.find((item) => item.projectId === preferredProject) ??
    directory.data?.projects[0];
  const projectWorkspaces = useMemo(
    () => workspaces.filter((item) => item.projectId === project?.projectId),
    [workspaces, project?.projectId],
  );
  let workspace =
    projectWorkspaces.find((item) => item.workspaceDirectory === project?.projectRootPath) ??
    projectWorkspaces[0];
  if (routeWorkspace && project && routeWorkspace.projectId === project.projectId)
    workspace = routeWorkspace;
  if (selectedWorkspace && project && selectedWorkspace.projectId === project.projectId)
    workspace = selectedWorkspace;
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
    () =>
      project && (
        <>
          <ContextPicker
            colors={colors}
            compact={layout.compact}
            label={tr("Paseo project")}
            value={project.projectId}
            options={projectOptions}
            onChange={(id) => {
              setProjectId(id);
              setSessionId("");
            }}
            testID="eda-paseo-project-select"
          />
          <ContextPicker
            colors={colors}
            compact={layout.compact}
            label={tr("Conversation")}
            value={selectedWorkspace?.projectId === project.projectId ? sessionId : ""}
            options={sessionOptions}
            onChange={setSessionId}
            testID="eda-conversation-select"
          />
        </>
      ),
    [
      project,
      selectedWorkspace,
      sessionId,
      projectOptions,
      sessionOptions,
      tr,
      colors,
      layout.compact,
    ],
  );
  if (!workspace) {
    return (
      <View style={{ flex: 1, backgroundColor: colors.surface0, padding: 16 }}>
        {directory.isPending ? (
          <Loading />
        ) : (
          <Notice colors={colors} error={directory.isError}>
            {directory.error
              ? errorMessage(directory.error)
              : tr("Open or create a Paseo workspace to use the toolbox.")}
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
    />
  );
}

export function Toolbox({
  theme,
  workspaceId,
  host,
  layout,
  params,
}: PluginWorkspacePanelProps<{ runId?: string }>) {
  const directory = useWorkspace(workspaceId, (item) => item.directory);
  return (
    <Workbench
      key={JSON.stringify([host.id, workspaceId, params.runId])}
      colors={theme.colors}
      compact={layout.compact}
      hostId={host.id}
      workspaceId={workspaceId}
      workflowRunId={params.runId}
      directory={directory ?? ""}
    />
  );
}

const defaultJob: ToolDraft = { name: "dc", args: "[]", bundle: "", artifacts: "" };

function Workbench({
  colors,
  compact,
  hostId,
  workspaceId,
  directory,
  chooser,
  workflowRunId,
  showWorkspace,
}: Omit<SharedProps, "tr" | "busy" | "act"> & {
  chooser?: () => ReactNode;
  showWorkspace?: () => void;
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
  const [tab, setTab] = useState<Tab>(workflowRunId ? "Workflows" : "Projects");
  const [verificationOpened, setVerificationOpened] = useState(false);
  const [chosen, selectProject] = useState<string>();
  const [jobDraft, setJobDraft] = useState<ToolDraft>(defaultJob);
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

  async function runAction(action: () => Promise<unknown>) {
    setBusy(true);
    setError("");
    try {
      await action();
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      setBusy(false);
    }
  }
  function changeTab(value: Tab) {
    setError("");
    if (value === "Verification") setVerificationOpened(true);
    setTab(value);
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
    act: (action) => void runAction(action),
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
        <View
          style={{
            borderBottomColor: colors.border,
            borderBottomWidth: 1,
            backgroundColor: colors.surface0,
          }}
        >
          <View
            style={{ ...width, paddingHorizontal: 14, paddingTop: 4, paddingBottom: 5, gap: 4 }}
          >
            {(chooser || projectContext) && (
              <View style={contextBar}>
                {chooser?.()}
                {chooser && (
                  <PathActions
                    colors={colors}
                    compact={compact}
                    value={directory}
                    label={tr("Paseo workspace")}
                  />
                )}
                {projectContext && (
                  <ContextPicker
                    colors={colors}
                    compact={compact}
                    label={tr("EDA project")}
                    testID="eda-project-select"
                    value={projectId}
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
              testID="eda-tabs"
              items={tabOptions}
              value={tab}
              onChange={changeTab}
            />
          </View>
        </View>
        <ScrollView
          testID="eda-content"
          contentContainerStyle={{
            ...width,
            paddingHorizontal: 16,
            paddingTop: 18,
            paddingBottom: 28,
            gap: 24,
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
              loading={projectsQuery.isPending}
              select={selectProject}
              showFiles={() => openPanel("paseo/files", {}, true)}
              reload={async () => {
                await projectsQuery.refetch();
              }}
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
              openFile={(path, lineStart) =>
                openPanel("paseo/file", { path, ...(lineStart ? { lineStart } : {}) })
              }
              active={tab === "Jobs"}
              draft={jobDraft}
              setDraft={setJobDraft}
            />
          </View>
        </ScrollView>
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
  loading,
  select,
  showFiles,
  reload,
}: SharedProps & {
  project: RecordValue | null;
  loading: boolean;
  select(id: string): void;
  showFiles(): void;
  reload(): Promise<void>;
}) {
  const call = useRpc(edaProjects);
  const [form, setForm] = useState<"create" | "import" | null>(null);
  const [name, setName] = useState("");
  const [root, setRoot] = useState(directory);
  const [importText, setImport] = useState("");
  const [section, setSection] = useState<ProjectSection>("Project");
  const [advanced, showAdvanced] = useState(false);
  const sectionOptions = useMemo(
    () => projectSections.map((key) => ({ key, label: tr(key) })),
    [tr],
  );
  const [edits, setEdits] = useState<
    Partial<Record<ProjectSection, { revision: number; value: string }>>
  >({});
  const edit = edits[section];
  const revision = Number(project?.revision);
  const projectId = text(project?.id);
  const toolbox = object.safeParse(project?.toolbox).data ?? {};
  const backend = object.safeParse(toolbox.backend).data ?? {};
  const values = {
    Project: project ? Object.fromEntries(projectFields.map((key) => [key, project[key]])) : {},
    Toolbox: toolbox,
    "Physical design": backend,
    MMMC: backend.mmmc_config ?? {},
  };
  const fields = edit?.value ?? JSON.stringify(values[section], null, 2);
  function changeConfiguration(value: string) {
    setEdits({ ...edits, [section]: { value, revision: edit?.revision ?? revision } });
  }
  let overview: RecordValue | null = null;
  if (section === "Project" && !advanced) {
    try {
      overview = object.parse(JSON.parse(fields));
    } catch {
      // The JSON editor remains available when the draft does not contain a complete object.
    }
  }
  function field(label: string, key: string) {
    const change = (value: string) =>
      changeConfiguration(JSON.stringify({ ...overview, [key]: value }, null, 2));
    const value = text(overview?.[key]);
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
    return <Field colors={colors} label={tr(label)} value={value} onChange={change} />;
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
    setRoot(directory);
  };

  return (
    <>
      <Section
        colors={colors}
        label={tr("Projects")}
        hint={tr("Manage design inputs, tool parameters and physical design settings.")}
        actions={() => (
          <View style={rail}>
            {button("New project", () => toggleForm("create"), {
              icon: "Plus",
              primary: !project && !form,
            })}
            {button("Workspace files", showFiles, { icon: "Files" })}
            {button("Import JSON", () => toggleForm("import"), { icon: "Upload" })}
          </View>
        )}
      >
        {form && (
          <Card colors={colors}>
            <Copy colors={colors} strong>
              {tr(form === "create" ? "New project" : "Import JSON")}
            </Copy>
            {form === "create" ? (
              <Field colors={colors} label={tr("Project name")} value={name} onChange={setName} />
            ) : (
              <Field
                colors={colors}
                label={tr("Project JSON to import")}
                value={importText}
                onChange={setImport}
                multiline
                code
              />
            )}
            <PathField
              colors={colors}
              compact={compact}
              label={tr(form === "create" ? "Absolute source root" : "Import base directory")}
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
                        command: {
                          action: "import",
                          document: object.parse(JSON.parse(importText)),
                          baseDirectory: root.trim() || directory,
                        },
                      });
                      const first = entries(imported)[0];
                      const importedProject = object.safeParse(first?.project).data;
                      if (importedProject) select(text(importedProject.id));
                    }
                    setName("");
                    setImport("");
                    setForm(null);
                    await reload();
                  }),
                {
                  primary: true,
                  disabled:
                    form === "create"
                      ? !name.trim() || !(root.trim() || directory)
                      : !importText.trim() || !(root.trim() || directory),
                },
              )}
              {button("Close", () => setForm(null))}
            </View>
          </Card>
        )}
        {!project && !loading && !form && (
          <Notice colors={colors}>
            {tr("Select an EDA project above, or create one to get started.")}
          </Notice>
        )}
        {loading && <Loading />}
      </Section>
      {project && (
        <Section
          colors={colors}
          label={text(project.name)}
          hint={text(project.root)}
          actions={() => (
            <View style={rail}>
              {button(
                "Copy project JSON",
                () => act(() => copyText(JSON.stringify(project, null, 2))),
                { icon: "Copy" },
              )}
              {button(project.archived ? "Restore project" : "Archive project", () =>
                act(async () => {
                  await call({
                    command: { action: "archive", projectId, archived: !project.archived },
                  });
                  await reload();
                }),
              )}
            </View>
          )}
        >
          <Card colors={colors}>
            {project.archived && (
              <Copy colors={colors} quiet>
                {tr("Archived")}
              </Copy>
            )}
            <Tabs<ProjectSection>
              compact={compact}
              colors={colors}
              label={tr("Project configuration")}
              items={sectionOptions}
              value={section}
              onChange={setSection}
            />
            <InputPaths
              colors={colors}
              compact={compact}
              tr={tr}
              section={section}
              raw={fields}
              root={text(project.root)}
              rtlRoot={text(project.rtlRoot)}
              change={changeConfiguration}
            />
            {overview ? (
              <>
                <View style={rail}>
                  <View style={column}>{field("Project name", "name")}</View>
                  <View style={column}>{field("Project description", "description")}</View>
                </View>
                <View style={rail}>
                  <View style={column}>{field("Absolute source root", "root")}</View>
                  <View style={column}>{field("RTL source directory", "rtlRoot")}</View>
                </View>
                {field("Project working directory", "workspace")}
              </>
            ) : (
              <Field
                colors={colors}
                label={tr("Configuration JSON")}
                value={fields}
                multiline
                code
                onChange={changeConfiguration}
              />
            )}
            <View style={rail}>
              {button(
                "Save configuration",
                () =>
                  act(async () => {
                    const value = object.parse(JSON.parse(fields));
                    let changes = value;
                    if (section === "Toolbox") changes = { toolbox: value };
                    if (section === "Physical design")
                      changes = { toolbox: { ...toolbox, backend: value } };
                    if (section === "MMMC")
                      changes = {
                        toolbox: { ...toolbox, backend: { ...backend, mmmc_config: value } },
                      };
                    await call({
                      command: {
                        action: "save",
                        projectId,
                        expectedRevision: edit?.revision ?? revision,
                        changes,
                      },
                    });
                    setEdits({ ...edits, [section]: undefined });
                    await reload();
                  }),
                { primary: !form, icon: "Save", disabled: !edit },
              )}
              {section === "Project" &&
                button(
                  advanced ? "Show project fields" : "Edit JSON",
                  () => showAdvanced(!advanced),
                  { icon: "Code" },
                )}
            </View>
          </Card>
        </Section>
      )}
    </>
  );
}

function toolName(value: unknown) {
  const tool = tools.find((key) => key === value);
  return tool ? toolLabels[tool] : text(value);
}

function executableAvailability(entry: RecordValue) {
  if (entry.available) return "Available";
  return entry.enabled ? "Unavailable" : "Not configured";
}

function jobStatusColor(status: unknown, colors: Colors) {
  if (status === "completed") return colors.statusSuccess;
  if (status === "running") return colors.accent;
  if (status === "failed" || status === "timed_out") return colors.statusDanger;
  return colors.foregroundMuted;
}

const jobLabels: Record<string, string> = {
  running: "Running",
  completed: "Completed",
  failed: "Failed",
  cancelled: "Cancelled",
  timed_out: "Timed out",
  interrupted: "Interrupted",
};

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
  const [page, setPage] = useState<{ value: string; offset: number; complete: boolean }>();
  const [details, showDetails] = useState(false);
  const current = jobsQuery.data?.find(({ id }) => id === selected);
  const status = (value: unknown) => tr(jobLabels[text(value)] ?? text(value));
  const select = (id: string) => {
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
              <Field
                colors={colors}
                label={tr("Executable arguments (JSON array)")}
                value={draft.args}
                onChange={(args) => setDraft({ ...draft, args })}
                code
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
                    const args: unknown = JSON.parse(draft.args);
                    if (!Array.isArray(args) || args.some((arg) => typeof arg !== "string"))
                      throw new Error(tr("Arguments must be a JSON array of strings."));
                    const job = await run({
                      workspaceId,
                      workflowRunId,
                      tool: draft.name,
                      args,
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
              {(jobsQuery.data ?? []).map((job) => (
                <Item
                  key={text(job.id)}
                  colors={colors}
                  title={toolName(job.tool)}
                  detail={text(job.createdAt).replace("T", " ").slice(0, 19)}
                  selected={selected === job.id}
                  onPress={() => select(text(job.id))}
                  status={jobSummary(job, status(job.status))}
                  statusColor={jobStatusColor(job.status, colors)}
                />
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
                    const start = page && !page.complete ? page.offset : 0;
                    const data = await read({
                      jobId: selected,
                      file: file.trim(),
                      offset: start,
                      limit: 16384,
                    });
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
