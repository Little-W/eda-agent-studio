import { useQuery } from "@tanstack/react-query";
import { type PluginScreenProps, useRpc, useSubscription } from "@getpaseo/plugin/client";
import {
  HtmlFrame,
  type HtmlFrameHandle,
  ScrollView,
  Loading,
  SettingsAction,
} from "@getpaseo/plugin/client/ui";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Text, View } from "react-native";
import {
  dshWorkbenchCall,
  dshWorkbenchDebug,
  frameMessage,
  workbenchChannel,
  workbenchPreferences,
} from "../shared/dsh-workbench.js";
import { workbenchHtml } from "./generated/dsh-workbench.gen.js";
import { useLabels } from "./labels.js";
import { WorkflowSettings } from "./workflow-settings.js";
import { NativeWorkflowScreen } from "./native-workflow-screen.js";
import { WorkflowProgress } from "./workflow-progress.js";
import { WorkflowAction } from "./workflow-action.js";
import { WorkflowContextSelect, WorkflowPickerStyle } from "./workflow-context-select.js";
import { RoutingWorkers } from "./routing-worker.js";
import { useWorkflowDirectory, useWorkflowSelection } from "./workflow-selection.js";

type Language = "zh" | "en";
type DebugInput = Parameters<
  typeof useSubscription<typeof dshWorkbenchDebug.input, typeof dshWorkbenchDebug.event>
>[1];
type DebugRequest = DebugInput & { id: number };
type Post = (type: string, data?: object) => void;

const screen = { flex: 1, minHeight: 0 } as const;
const toolbar = {
  paddingHorizontal: 12,
  paddingVertical: 6,
  borderBottomWidth: 1,
  flexDirection: "row",
  alignItems: "center",
  flexWrap: "wrap",
  columnGap: 14,
  rowGap: 6,
} as const;
const toolbarAction = { flexShrink: 0 } as const;
const workflowToolbarID = "workflow-context-toolbar";
interface ConversationOption {
  value: string;
  label: string;
}
const pageNotice = { padding: 16, gap: 8 } as const;

function DebugSubscription({
  request,
  post,
  remove,
}: {
  request: DebugRequest;
  post: Post;
  remove(id: number): void;
}) {
  const { id, endpoint, args } = request;
  const state = useSubscription(dshWorkbenchDebug, { endpoint, args }, (event) => {
    if ("line" in event) post("line", { id, line: event.line });
    else {
      post("error", { id, ...event });
      remove(id);
    }
  });
  useEffect(() => {
    if (state.status === "closed") {
      post("result", { id, value: null });
      remove(id);
    } else if (state.status === "error") {
      post("error", { id, message: state.error.message });
      remove(id);
    }
  }, [state, id, post, remove]);
  return null;
}

function preferences(hostId: string) {
  const prefix = `@paseo:${hostId}:`;
  const initial: Record<string, string> = {};
  for (const key of workbenchPreferences) {
    try {
      const value = globalThis.localStorage?.getItem(prefix + key);
      if (value !== undefined && value !== null && value.length <= 256) initial[key] = value;
    } catch {
      // The workbench also runs when the browser disables local storage.
    }
  }
  return initial;
}

function savePreference(hostId: string, key: string, value: string | null) {
  try {
    const name = `@paseo:${hostId}:${key}`;
    if (value === null) globalThis.localStorage?.removeItem(name);
    else globalThis.localStorage?.setItem(name, value);
  } catch {
    // These are optional display preferences.
  }
}

function saveDownload(fileName: string, mediaType: string, content: string) {
  if (typeof document === "undefined") return;
  const href = URL.createObjectURL(new Blob([content], { type: mediaType }));
  const anchor = document.createElement("a");
  anchor.href = href;
  anchor.download = fileName.replace(/[\\/:*?"<>|]/g, "_");
  document.body.append(anchor);
  anchor.click();
  anchor.remove();
  setTimeout(() => URL.revokeObjectURL(href), 1000);
}

interface DesktopBridge {
  invoke(command: "desktop_daemon_status"): Promise<unknown>;
  dialog: { open(options: { multiple: boolean; defaultPath?: string }): Promise<unknown> };
}

function desktopBridge() {
  const desktop: unknown = Reflect.get(globalThis, "paseoDesktop");
  if (!desktop || typeof desktop !== "object" || !("dialog" in desktop) || !("invoke" in desktop)) {
    return null;
  }
  const dialog = desktop.dialog;
  if (
    typeof desktop.invoke !== "function" ||
    !dialog ||
    typeof dialog !== "object" ||
    !("open" in dialog) ||
    typeof dialog.open !== "function"
  ) {
    return null;
  }
  return desktop as DesktopBridge;
}

async function localDesktopHost() {
  const status = await desktopBridge()?.invoke("desktop_daemon_status");
  return status &&
    typeof status === "object" &&
    "serverId" in status &&
    typeof status.serverId === "string"
    ? status.serverId
    : null;
}

function relativeWorkspacePath(filePath: string, workspacePath: string) {
  const clean = (path: string) => path.replaceAll("\\", "/").replace(/\/$/, "");
  const folder = clean(workspacePath);
  const file = clean(filePath);
  const windows = /^[a-zA-Z]:/.test(folder) || folder.startsWith("//");
  const matching = (value: string) => (windows ? value.toLowerCase() : value);
  if (!matching(file).startsWith(matching(folder + "/"))) return null;
  const relative = file.slice(folder.length + 1);
  return relative && !relative.split("/").some((part) => !part || part === "." || part === "..")
    ? relative
    : null;
}

async function pickFiles(workspacePath: string, outsideWorkspace: string) {
  const result = await desktopBridge()?.dialog.open({ multiple: true, defaultPath: workspacePath });
  const picked = Array.isArray(result) ? result : [];
  const paths = picked.flatMap((path) => {
    if (typeof path !== "string") return [];
    const relative = relativeWorkspacePath(path, workspacePath);
    return relative === null ? [] : [relative];
  });
  if (picked.length !== paths.length) throw new Error(outsideWorkspace);
  return paths;
}

function desktopFont() {
  if (typeof document === "undefined") return "";
  return getComputedStyle(document.documentElement).getPropertyValue("--paseo-ui-font").trim();
}

function readFrameMessage(message: unknown) {
  if (
    !message ||
    typeof message !== "object" ||
    !("channel" in message) ||
    message.channel !== workbenchChannel
  )
    return undefined;
  const parsed = frameMessage.safeParse(message);
  return parsed.success ? parsed.data : undefined;
}

function StudioFrame({
  hostId,
  theme,
  compact,
  language,
  workspaceId,
  workspacePath,
  templateId,
  setModified,
  sessionId,
  canPickFiles,
  openAgent,
  showWorkspace,
  openScreen,
  refreshConversations,
  conversations,
  selectConversation,
}: {
  hostId: string;
  theme: PluginScreenProps["theme"];
  compact: boolean;
  language: Language;
  workspaceId: string;
  workspacePath: string;
  templateId?: string;
  setModified?: (value: boolean) => void;
  sessionId: string;
  canPickFiles: boolean;
  openAgent?: (id: string) => void;
  showWorkspace?: (target: { workspaceId: string }) => void;
  openScreen: PluginScreenProps["openScreen"];
  refreshConversations(): void;
  conversations: ConversationOption[];
  selectConversation(id: string): void;
}) {
  const tr = useLabels();
  const { colors } = theme;
  const [target, setTarget] =
    useState<Extract<ReturnType<typeof readFrameMessage>, { type: "progressTarget" }>>();
  const scope =
    target?.workspaceId === workspaceId && target.contextSessionId === sessionId
      ? target
      : undefined;
  const frame = useRef<HtmlFrameHandle>(null);
  const [ready, setReady] = useState(false);
  const [debug, setDebug] = useState<DebugRequest[]>([]);
  const active = useRef(new Set<number>());
  const call = useRpc(dshWorkbenchCall);
  const post = useCallback<Post>((type, data) => {
    frame.current?.postMessage({ channel: workbenchChannel, type, ...data });
  }, []);
  const routing = useMemo(() => new RoutingWorkers(post), [post]);
  useEffect(() => () => routing.close(), [routing]);
  const remove = useCallback(
    (id: number) => setDebug((previous) => previous.filter((request) => request.id !== id)),
    [],
  );
  useEffect(() => {
    if (ready) post("init", { preferences: preferences(hostId) });
  }, [ready, hostId, post]);
  useEffect(() => {
    if (!ready) return;
    post("context", {
      language,
      sessionId,
      workspaceId,
      templateId,
      desktopPicker: canPickFiles,
      openAgent: Boolean(openAgent),
      conversations,
    });
  }, [
    ready,
    language,
    sessionId,
    workspaceId,
    templateId,
    canPickFiles,
    openAgent,
    conversations,
    post,
  ]);
  useEffect(() => {
    if (ready) post("theme", { colors, fontFamily: desktopFont() });
  }, [ready, colors, post]);
  useEffect(() => {
    if (!ready || typeof document === "undefined") return;
    let lastFont = desktopFont();
    const observer = new MutationObserver(() => {
      const fontFamily = desktopFont();
      if (fontFamily === lastFont) return;
      lastFont = fontFamily;
      post("theme", { fontFamily });
    });
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ["style"] });
    return () => observer.disconnect();
  }, [ready, post]);
  useEffect(() => {
    const pending = active.current;
    return () => pending.clear();
  }, []);
  const onMessage = useCallback(
    (message: unknown) => {
      const data = readFrameMessage(message);
      if (!data) return;
      if (data.type === "route") return routing.route(data);
      if (data.type === "stopRoute") return routing.stop(data.workerId);
      switch (data.type) {
        case "progressTarget":
          setTarget(data);
          setModified?.(data.dirty);
          break;
        case "ready":
          setReady(true);
          break;
        case "call": {
          const { id, endpoint, args } = data;
          if (active.current.has(id)) return;
          active.current.add(id);
          void call({ endpoint, args })
            .then((result) => {
              if (!active.current.delete(id)) return undefined;
              if (result.ok) {
                post("result", { id, value: result.value });
                if (endpoint === "createSession") refreshConversations();
                return undefined;
              }
              return post("error", { id, ...result });
            })
            .catch((error: unknown) => {
              if (active.current.delete(id))
                post("error", { id, message: String(error), transportKind: "connection" });
            });
          break;
        }
        case "stream":
          setDebug((previous) =>
            previous.some(({ id }) => id === data.id) ? previous : [...previous, data],
          );
          break;
        case "cancel":
          active.current.delete(data.id);
          remove(data.id);
          break;
        case "pick":
          if (data.endpoint !== "files" || !canPickFiles || !workspacePath) {
            post("result", { id: data.id, value: [] });
            break;
          }
          void pickFiles(workspacePath, tr("The selected files must be inside this workspace."))
            .then((value) => post("result", { id: data.id, value }))
            .catch((error: unknown) =>
              post("error", {
                id: data.id,
                message: error instanceof Error ? error.message : String(error),
              }),
            );
          break;
        case "selectConversation":
          selectConversation(data.agentId);
          break;
        case "openAgent":
          openAgent?.(data.agentId);
          break;
        case "download":
          saveDownload(data.fileName, data.mediaType, data.content);
          break;
        case "preference":
          savePreference(hostId, data.key, data.value);
          break;
      }
    },
    [
      call,
      canPickFiles,
      hostId,
      openAgent,
      post,
      refreshConversations,
      remove,
      routing,
      selectConversation,
      setModified,
      tr,
      workspacePath,
    ],
  );

  const previewTemplateId = scope?.templateId ?? templateId;
  const openRuns = useCallback(
    (runId?: string) =>
      openScreen({
        screenId: "runs",
        params: {
          workspaceId,
          ...(runId ? { runId } : {}),
          ...(previewTemplateId ? { templateId: previewTemplateId } : {}),
        },
      }),
    [openScreen, workspaceId, previewTemplateId],
  );
  return (
    <View style={screen}>
      {workspaceId && (
        <WorkflowProgress
          hostId={hostId}
          workspaceId={workspaceId}
          theme={theme}
          compact={compact}
          showWorkspace={showWorkspace}
          openRuns={openRuns}
          templateId={scope?.templateId ?? (!scope?.flowId ? templateId : undefined)}
          flowId={scope?.flowId}
          sessionId={scope?.sessionId || sessionId || undefined}
        />
      )}
      <HtmlFrame
        ref={frame}
        fill
        html={workbenchHtml}
        onMessage={onMessage}
        testID="paseo-workflow-studio"
      />
      {debug.map((request) => (
        <DebugSubscription key={request.id} request={request} post={post} remove={remove} />
      ))}
    </View>
  );
}

const inlineSettingsStyle = { maxHeight: "45%", flexGrow: 0 } as const;
export function BrowserWorkflowScreen({
  host,
  theme,
  layout,
  navigation,
  params,
  openScreen,
  panel,
  setModified,
}: PluginScreenProps & {
  panel?: boolean;
  setModified?: (value: boolean) => void;
}) {
  const [settingsOpen, setSettingsOpen] = useState(false);
  const tr = useLabels();
  const language: Language = tr("Workflows") === "工作流" ? "zh" : "en";
  const { data, error, isPending, isFetching, refetch } = useWorkflowDirectory(host.id);
  const desktopHost = useQuery({
    queryKey: ["visual-workflow", "desktop-daemon", host.id],
    queryFn: localDesktopHost,
    enabled: Boolean(desktopBridge()),
    staleTime: 30000,
  });
  const {
    workspace,
    project,
    projectOptions,
    sessionOptions,
    conversations,
    selectedSession,
    switchProject,
    setSessionId,
  } = useWorkflowSelection(data, params);
  const visibleConversations = useMemo(() => {
    if (!panel) return conversations;
    const ids = new Set(
      data?.sessions
        .filter((session) => session.workspaceId === params.workspaceId)
        .map((session) => session.id),
    );
    return conversations.filter((option) => ids.has(option.value));
  }, [panel, conversations, data?.sessions, params.workspaceId]);
  const visibleOptions = useMemo(
    () => (panel ? [sessionOptions[0]!, ...visibleConversations] : sessionOptions),
    [panel, sessionOptions, visibleConversations],
  );
  const toggleSettings = useCallback(() => setSettingsOpen((open) => !open), []);
  const openAgent = useCallback(
    (agentId: string) => navigation?.openAgent({ agentId, serverId: host.id }),
    [navigation, host.id],
  );
  const selectTeamConversation = useCallback(
    (id: string) => {
      if (visibleConversations.some(({ value }) => value === id)) setSessionId(id);
    },
    [visibleConversations, setSessionId],
  );
  const openActive = useCallback(() => {
    openAgent(selectedSession);
  }, [openAgent, selectedSession]);
  const refresh = useCallback(() => {
    void refetch();
  }, [refetch]);
  const { colors } = theme;
  const toolbarStyle = useMemo(
    () => ({
      ...toolbar,
      borderColor: colors.border,
      backgroundColor: colors.surface0,
    }),
    [colors.border, colors.surface0],
  );
  const noteStyle = useMemo(() => ({ color: colors.foregroundMuted }), [colors.foregroundMuted]);

  if (isPending) return <Loading />;
  return (
    <View style={screen}>
      {project ? (
        <View style={toolbarStyle} testID={workflowToolbarID}>
          <WorkflowPickerStyle />
          {!panel && (
            <WorkflowContextSelect
              kind="project"
              label={tr("Project")}
              value={project.id}
              options={projectOptions}
              onChange={switchProject}
              colors={colors}
              compact={layout.compact}
            />
          )}
          <WorkflowContextSelect
            kind="conversation"
            label={tr("Conversation")}
            value={selectedSession}
            options={visibleOptions}
            onChange={setSessionId}
            colors={colors}
            compact={layout.compact}
          />
          <WorkflowAction
            label={tr(settingsOpen ? "Close settings" : "Workflow settings")}
            theme={theme}
            compact={layout.compact}
            icon="Settings"
            onPress={toggleSettings}
          />
          {navigation && selectedSession ? (
            <View style={toolbarAction}>
              <WorkflowAction
                label={tr("Open conversation")}
                icon="ArrowUpRight"
                theme={theme}
                compact={layout.compact}
                onPress={openActive}
              />
            </View>
          ) : null}
        </View>
      ) : null}
      {settingsOpen && (
        <ScrollView nativeID="workflow-inline-settings" style={inlineSettingsStyle}>
          <WorkflowSettings host={host} layout={layout} theme={theme} />
        </ScrollView>
      )}
      {error ? (
        <View style={pageNotice}>
          <SettingsAction
            label={tr("Workflows are unavailable on this host")}
            error={error.message}
            actionLabel={tr("Try again")}
            onPress={refresh}
            disabled={isFetching}
          />
        </View>
      ) : null}
      {data && !project ? (
        <View style={pageNotice}>
          <Text style={noteStyle}>{tr("No project available")}</Text>
        </View>
      ) : null}
      {data && workspace && (!panel || workspace.id === params.workspaceId) ? (
        <StudioFrame
          key={workspace.id}
          templateId={params.templateId}
          setModified={setModified}
          hostId={host.id}
          theme={theme}
          compact={layout.compact}
          language={language}
          workspaceId={workspace.id}
          workspacePath={workspace.directory}
          canPickFiles={desktopHost.data === host.id}
          sessionId={selectedSession}
          openAgent={navigation ? openAgent : undefined}
          showWorkspace={panel ? undefined : navigation?.openWorkspace}
          openScreen={openScreen}
          refreshConversations={refresh}
          conversations={visibleConversations}
          selectConversation={selectTeamConversation}
        />
      ) : null}
    </View>
  );
}

export function WorkflowScreen(props: PluginScreenProps) {
  const key = JSON.stringify([
    props.host.id,
    props.params.projectId,
    props.params.workspaceId,
    props.params.agentId,
    props.params.sessionId,
    props.params.templateId,
    props.params.runId,
  ]);
  if (props.params.runId || props.layout.platform !== "web" || !HtmlFrame) {
    return <NativeWorkflowScreen key={key} {...props} />;
  }
  return <BrowserWorkflowScreen key={key} {...props} />;
}
