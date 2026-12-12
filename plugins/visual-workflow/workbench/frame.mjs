import React from "react";
import * as jsx from "react/jsx-runtime";
import * as dom from "react-dom/client";
import { RunCanvas } from "./run-canvas.mjs";

const channel = "paseo-dsh-workbench";
const frameMessageLimit = 4 * 1024 * 1024;
const messageEncoder = new TextEncoder();
const send = (type, data = {}) => window.parent.postMessage({ channel, type, ...data }, "*");
const waiting = new Map();
const preferences = new Map();
export const frameStorage = {
  getItem: (key) => preferences.get(key) ?? null,
  setItem(key, value) {
    preferences.set(key, String(value));
    send("preference", { key, value: String(value) });
  },
  removeItem(key) {
    preferences.delete(key);
    send("preference", { key, value: null });
  },
};
let serial = 0;
let root;
let component;
const node = document.getElementById("workbench");
const modules = { react: React, "react/jsx-runtime": jsx, "react-dom/client": dom };

export function download(content, fileName, mediaType = "application/json") {
  send("download", { content, fileName, mediaType });
}

function request(type, endpoint, args, options, onLine) {
  return new Promise((resolve, reject) => {
    const id = ++serial;
    // The RPC accepts JSON. Serialize before postMessage, whose structured clone keeps undefined.
    const json = JSON.stringify({ channel, type, id, endpoint, args: args ?? {} });
    if (messageEncoder.encode(json).byteLength > frameMessageLimit) {
      reject(
        new Error(
          locale === "zh"
            ? "工作流请求超过 4 MB，无法发送。"
            : "The workflow request exceeds the 4 MB message limit.",
        ),
      );
      return;
    }
    const message = JSON.parse(json);
    const signal = options?.signal;
    const finish = (value, failed) => {
      const current = waiting.get(id);
      if (!current) return;
      waiting.delete(id);
      signal?.removeEventListener("abort", abort);
      clearTimeout(timer);
      if (failed) reject(value);
      else resolve(value);
    };
    const abort = () => {
      send("cancel", { id });
      finish(new DOMException("Aborted", "AbortError"), true);
    };
    const timer =
      type === "stream" || type === "pick"
        ? null
        : setTimeout(() => {
            send("cancel", { id });
            finish(
              Object.assign(new Error("Request timed out"), { endpoint, transportKind: "timeout" }),
              true,
            );
          }, options?.timeoutMs ?? 30_000);
    waiting.set(id, { finish, onLine });
    if (signal?.aborted) {
      abort();
      return;
    }
    signal?.addEventListener("abort", abort, { once: true });
    window.parent.postMessage(message, "*");
  });
}

const routingWorkers = new Map();
let routingId = 0;

export function createRoutingWorker({ receive, fail }) {
  const workerId = ++routingId;
  const worker = {
    receive,
    fail,
    route({ inputs, boxes, documentKey, revision, routingRevision }) {
      send("route", {
        workerId,
        payload: { inputs, boxes, documentKey, revision, routingRevision },
      });
    },
    terminate() {
      if (routingWorkers.delete(workerId)) send("stopRoute", { workerId });
    },
  };
  routingWorkers.set(workerId, worker);
  return worker;
}

export async function readSubagentLimits({ signal }) {
  const data = await request("call", "studio.subagentLimits", {}, { signal });
  return Response.json(data);
}

export function install({ factory }) {
  component = factory((name) => modules[name]).mount;
  const style = document.createElement("style");
  style.textContent = component.styles;
  document.head.insertBefore(style, document.getElementById("paseo-workbench-theme"));
}

const themeColors = [
  "surface0",
  "surface1",
  "surface2",
  "border",
  "foreground",
  "foregroundMuted",
  "accent",
  "accentForeground",
  "statusSuccess",
  "statusWarning",
  "statusDanger",
];

function setTheme(message) {
  const documentRoot = document.documentElement;
  for (const key of themeColors) {
    const color = message.colors?.[key];
    if (typeof color === "string" && CSS.supports("color", color)) {
      documentRoot.style.setProperty("--paseo-" + key, color);
    }
  }
  const background = message.colors?.surface0;
  if (typeof background === "string" && CSS.supports("color", background)) {
    const pixel = document.createElement("canvas");
    pixel.width = pixel.height = 1;
    const context = pixel.getContext("2d");
    if (context) {
      context.fillStyle = background;
      context.fillRect(0, 0, 1, 1);
      const [red, green, blue] = context.getImageData(0, 0, 1, 1).data;
      documentRoot.style.colorScheme =
        (red * 299 + green * 587 + blue * 114) / 1000 < 128 ? "dark" : "light";
    }
  }
  if (typeof message.fontFamily === "string" && CSS.supports("font-family", message.fontFamily)) {
    documentRoot.style.setProperty("--paseo-workbench-font", message.fontFamily);
  }
}

let locale;
let remote;
let nativeRemote;
let desktopPicker = false;
let workspaceId = "";
let sessionId = "";
let openedRun;
const instanceWrites = new Set(["putWorkflow", "deleteWorkflow", "run", "runResume"]);

function writesOpenedRun(endpoint, args) {
  if (!openedRun) return false;
  const { document, snapshot } = openedRun;
  if (endpoint === "runStop") return args?.runId === snapshot.id;
  if (!instanceWrites.has(endpoint)) return false;
  return (
    (args?.flow?.id ?? args?.id ?? args?.flowId) === document.id &&
    args?.sessionId === document.sessionId
  );
}
let conversations = [];
const notice = document.getElementById("workbench-notice");
notice.addEventListener("click", () => {
  notice.hidden = true;
});

function showNotice(error) {
  notice.textContent = error instanceof Error ? error.message : String(error);
  notice.hidden = false;
}

export function pickResourceFiles(inputRef, accept, isResource) {
  if (!desktopPicker) {
    if (!isResource) inputRef.current?.click();
    return;
  }
  void request("pick", "files", {})
    .then((paths) => {
      if (!Array.isArray(paths) || !paths.length) return undefined;
      return accept(paths.map((path) => ({ path, name: path.split(/[\\/]/).at(-1) })));
    })
    .catch(showNotice);
}

export function hasWorkspaceFilePicker() {
  return desktopPicker;
}

export function publishEditorDirty(dirty) {
  send("editorDirty", { dirty });
}

export function getWorkspaceId() {
  return workspaceId;
}

export function getConversations() {
  return conversations;
}

export function chooseConversation(agentId) {
  send("selectConversation", { agentId });
}

export function openAgent(agentId) {
  if (typeof agentId === "string") send("openAgent", { agentId });
}

const labels = {
  zh: {
    lineTypeContext: "上下文资料",
    lineTypeDatabase: "数据库",
    panelLayout: "面板布局",
    hideLibrary: "收起资源库",
    showLibrary: "展开资源库",
    hideDetails: "收起节点面板",
    agentSettings: "会话设置",
    agentSettingsUnavailable: "当前无法修改所选会话的设置。",
    agentSettingsSaved: "会话设置已保存",
    canvasSaving: "正在保存…",
    canvasKeepDraft: "保留草稿",
    canvasSaveFailed: "未能确认保存结果。当前修改仍保留，可以重试或返回画布。",
    agentProvider: "提供方",
    agentModel: "模型",
    agentThinking: "思考强度",
    agentPermissions: "权限",
    agentDefault: "使用默认值",
    agentLoading: "正在读取会话设置…",
    showDetails: "展开节点面板",
    libraryBeside: "左侧资源库",
    libraryBelow: "底部资源库",
    canvasOnly: "收起资源库",
    portInputs: "输入端口",
    portOutputs: "输出端口",
    portType: "数据类型",
    inputName: "输入端口名称",
    outputName: "输出端口名称",
    removePort: "删除端口",
    addInput: "添加输入端口",
    addOutput: "添加输出端口",
    nodePorts: "输入与输出",
    portBinding: "端口连接",
    noBinding: "未指定端口",
    workflowView: "工作流视图",
    mode1: "流程编排",
    mode2: "API 服务",
    scheduler: "定时任务",
    showRightPanel: "展开右侧栏",
    hideRightPanel: "收起右侧栏",
    routingPending: "正在计算连线…",
    routingPreview: "连线计算未完成，当前显示简化走线。",
    routingRetry: "重新计算",
    importWorkflow: "导入 JSON",
    exportWorkflow: "导出 JSON",
    libSourceTemplate: "模板",
    libSourceAsset: "资产",
    libSearchPlaceholder: "搜索资源…",
    newTemplate: "新建工作流模板",
    clear: "清空画布",
    tidy: "排列节点",
    autoRoute: "整理连线",
    togglePanels: "切换面板布局",
    createInstance: "创建工作流实例",
    saveInstance: "保存工作流实例",
    createService: "创建 API 服务",
    saveServiceInstance: "保存 API 服务",
    run: "运行工作流",
    continueRun: "继续运行",
    stop: "停止运行",
    history: "查看运行记录",
    inspectorSave: "保存修改",
    inspectorDelete: "删除条目",
    inspectorCopy: "添加引用",
    loadMd: "载入 Markdown",
    persona: "系统提示词",
    provider: "模型提供方",
    thinking: "推理强度",
    inputSchema: "输入要求",
    outputSchema: "输出要求",
    roleProviderOptions: "提供方设置",
    roleOptionEnabled: "开启",
    roleOptionDisabled: "关闭",
    paseoAgentProfile: "Paseo 智能体配置",
    modeLabel: "运行模式",
    paseoDefault: "使用默认值",
    paseoUnavailable: "不可用",
    paseoLegacySelection: "已保留旧配置。请重新选择标有不可用的模型或选项。",
    paseoLegacyPrompt: "此角色保留了原有提示词设置，其中的 DSH 专用选项不会在 Paseo 中执行。",
    paseoOpenAgent: "打开 Paseo 会话",
    teamManagement: "团队管理",
    teamViews: "团队视图",
    teamLineage: "谱系图",
    teamLineageLegend: "代际图例",
    teamGeneration: "第 {n} 代关系",
    teamWorkflowEntry: "工作流入口",
    teamWorkflow: "流程图",
    teamTaskFlow: "共享任务流程",
    teamConversations: "项目会话",
    teamEmptyConversations: "此项目暂无主会话。",
    teamProviderSubagent: "提供方子智能体",
    teamChooseConversation: "选择一个会话，查看其子智能体。",
    teamLoading: "正在读取团队和工作流…",
    teamNoMembers: "此会话没有团队成员。",
    teamNoTasks: "暂无共享任务",
    teamNoRun: "此会话没有工作流记录或共享任务。",
    teamRuns: "运行记录",
    teamMembers: "团队成员",
    teamTasks: "共享任务",
    teamNodes: "流程节点",
    teamDetails: "图中条目",
    teamOutsideBoard: "不在当前任务板中",
    teamOpenSubgraph: "查看子流程",
    teamBackToFlow: "返回主流程",
    teamStates: {
      pending: "待处理",
      in_progress: "进行中",
      completed: "已完成",
      running: "运行中",
      idle: "空闲",
      failed: "失败",
      interrupted: "已中断",
      paused: "已暂停",
      cancelled: "已取消",
      canceled: "已取消",
    },
    paseoPromptFileHint: "可填写工作区中的 Markdown 文件路径，运行时读取文件内容。",
    paseoSqlitePath: "工作区内 SQLite 文件的路径",
    paseoSqliteOnly: "请选择工作区中的 SQLite 文件。",
    paseoServiceAccess: "API 连接信息",
    paseoEndpoint: "服务地址",
    paseoServiceKey: "访问密钥",
    paseoServiceHint:
      "此地址只在守护进程所在的主机上可用。客户端须通过 Bearer 身份验证，并提供用户标识。",
  },
  en: {
    lineTypeContext: "Context",
    lineTypeDatabase: "Database",
    panelLayout: "Panel layout",
    hideLibrary: "Collapse library",
    showLibrary: "Expand library",
    hideDetails: "Collapse node details",
    agentSettings: "Conversation settings",
    agentSettingsUnavailable: "The selected conversation cannot be changed right now.",
    agentSettingsSaved: "Conversation settings saved",
    canvasSaving: "Saving…",
    canvasKeepDraft: "Keep draft",
    canvasSaveFailed: "Save could not be confirmed. Try again or return to the canvas.",
    agentProvider: "Provider",
    agentModel: "Model",
    agentThinking: "Thinking effort",
    agentPermissions: "Permissions",
    agentDefault: "Use default",
    agentLoading: "Loading conversation settings…",
    showDetails: "Expand node details",
    libraryBeside: "Library on left",
    libraryBelow: "Library below",
    canvasOnly: "Hide library",
    portInputs: "Input ports",
    portOutputs: "Output ports",
    portType: "Data type",
    inputName: "Input name",
    outputName: "Output name",
    removePort: "Remove port",
    addInput: "Add input",
    addOutput: "Add output",
    nodePorts: "Inputs and outputs",
    portBinding: "Port connection",
    noBinding: "No named port",
    workflowView: "Workflow view",
    mode1: "Workflow canvas",
    mode2: "API services",
    scheduler: "Schedules",
    showRightPanel: "Expand right sidebar",
    hideRightPanel: "Collapse right sidebar",
    routingPending: "Calculating connections…",
    routingPreview: "Showing simplified connections. Routing did not finish.",
    routingRetry: "Recalculate",
    importWorkflow: "Import JSON",
    exportWorkflow: "Export JSON",
    libSearchPlaceholder: "Search library…",
    clear: "Clear canvas",
    tidy: "Arrange nodes",
    autoRoute: "Arrange connections",
    togglePanels: "Change panel layout",
    createInstance: "Create workflow run configuration",
    saveInstance: "Save workflow run configuration",
    createService: "Create API service",
    saveServiceInstance: "Save API service",
    run: "Run workflow",
    continueRun: "Resume run",
    stop: "Stop run",
    history: "View run history",
    inspectorSave: "Save changes",
    inspectorDelete: "Delete item",
    inspectorCopy: "Add reference",
    loadMd: "Load Markdown",
    provider: "Model provider",
    inputSchema: "Input requirements",
    outputSchema: "Output requirements",
    paseoAgentProfile: "Paseo agent profile",
    modeLabel: "Mode",
    paseoDefault: "Use default",
    paseoUnavailable: "Unavailable",
    paseoLegacySelection:
      "Your original settings were kept. Replace any model or option marked unavailable.",
    paseoLegacyPrompt:
      "This role retains its original prompt settings. DSH-specific options do not run in Paseo.",
    paseoOpenAgent: "Open Paseo conversation",
    teamManagement: "Team management",
    teamViews: "Team views",
    teamLineage: "Lineage graph",
    teamLineageLegend: "Lineage generations",
    teamGeneration: "Generation {n}",
    teamWorkflowEntry: "Workflow entry",
    teamWorkflow: "Workflow diagram",
    teamTaskFlow: "Shared task flow",
    teamConversations: "Project conversations",
    teamEmptyConversations: "This project has no conversations.",
    teamProviderSubagent: "Provider subagent",
    teamChooseConversation: "Choose a conversation to see its subagents.",
    teamLoading: "Loading team and workflow data…",
    teamNoMembers: "This conversation has no team members.",
    teamNoTasks: "No shared tasks",
    teamNoRun: "This conversation has no workflow runs or shared tasks.",
    teamRuns: "Workflow run",
    teamMembers: "Team members",
    teamTasks: "Shared tasks",
    teamNodes: "Workflow nodes",
    teamDetails: "Diagram items",
    teamOutsideBoard: "Outside this task board",
    teamOpenSubgraph: "View subflow",
    teamBackToFlow: "Back to workflow",
    teamStates: {
      pending: "Pending",
      in_progress: "In progress",
      completed: "Completed",
      running: "Running",
      idle: "Idle",
      failed: "Failed",
      interrupted: "Interrupted",
      paused: "Paused",
      cancelled: "Cancelled",
      canceled: "Cancelled",
    },
    paseoPromptFileHint: "Enter the path of a Markdown file in the workspace to read it at launch.",
    paseoSqlitePath: "Path to a SQLite file in the workspace",
    paseoSqliteOnly: "Choose a SQLite file in the workspace.",
    paseoServiceAccess: "API connection details",
    paseoEndpoint: "Endpoint",
    paseoServiceKey: "API key",
    paseoServiceHint:
      "This address is available on the daemon host. Clients must send the bearer key and a user ID.",
  },
};

function copyFor(language) {
  const original = component.text(language);
  return {
    ...original,
    language,
    roleProviderOptions: "Provider settings",
    roleOptionEnabled: "On",
    roleOptionDisabled: "Off",
    ...labels[language],
    libTab: { ...original.libTab, team: labels[language].teamManagement },
    nodeKinds: {
      ...original.nodeKinds,
      parent: language === "zh" ? "协调智能体" : "Coordinator",
      agent: language === "zh" ? "子智能体" : "Subagent",
      group: language === "zh" ? "并行分组" : "Parallel group",
    },
    status: {
      ...original.status,
      cancelled: language === "zh" ? "已取消" : "Cancelled",
      permission: language === "zh" ? "等待授权" : "Awaiting permission",
      question: language === "zh" ? "等待答复" : "Awaiting reply",
    },
  };
}

function renderRunCanvas(message) {
  const language = message.language === "zh" ? "zh" : "en";
  document.documentElement.lang = language === "zh" ? "zh-CN" : "en";
  setTheme(message);
  if (!root) root = dom.createRoot(node);
  root.render(
    React.createElement(RunCanvas, {
      key: message.graph.id,
      component,
      graph: message.graph,
      copy: {
        ...copyFor(language),
        modeName: (presetId) => presetId || "—",
        previewFit: language === "zh" ? "适应窗口" : "Fit to window",
      },
      nodeStates: message.nodeStates,
      selected: message.selected,
      select: selectRunNode,
    }),
  );
}

function selectRunNode(nodeId) {
  send("previewNodeSelect", { nodeId });
}

function render(message) {
  const language = message.language;
  desktopPicker = message.desktopPicker === true;
  workspaceId = message.workspaceId ?? "";
  sessionId = message.sessionId ?? "";
  openedRun = message.runInstance;
  conversations = Array.isArray(message.conversations) ? message.conversations : [];
  document.documentElement.classList.toggle("paseo-local-files", desktopPicker);
  const copy = copyFor(language);
  if (locale !== language) {
    locale = language;
    async function localize(promise) {
      try {
        return await promise;
      } catch (error) {
        throw component.localizeTransportError(error, copy);
      }
    }
    remote = {
      call: (endpoint, args, options) => {
        if (writesOpenedRun(endpoint, args)) {
          return Promise.reject(
            new Error(language === "zh" ? "运行记录为只读。" : "The run snapshot is read-only."),
          );
        }
        const payload = { ...args };
        if (
          workspaceId &&
          [
            "listWorkflows",
            "listServices",
            "deleteWorkflow",
            "deleteService",
            "runStatus",
            "runHistory",
            "activeRuns",
          ].includes(endpoint)
        ) {
          payload.workspaceId = workspaceId;
        }
        if (endpoint === "run" || endpoint === "runResume") payload.language = language;
        if (
          endpoint === "models" ||
          endpoint === "presets" ||
          endpoint === "roleProviderControls" ||
          (endpoint === "dbTest" && !payload.sessionId)
        ) {
          if (workspaceId && payload.workspaceId === undefined) payload.workspaceId = workspaceId;
          if (sessionId && payload.sessionId === undefined) payload.sessionId = sessionId;
        }
        return localize(request("call", endpoint, payload, options));
      },
      async stream(endpoint, args, onLine, signal) {
        try {
          await localize(request("stream", endpoint, args, { signal }, onLine));
        } catch (error) {
          if (error?.name !== "AbortError") throw error;
        }
      },
    };
    nativeRemote = { openAgent };
  }
  setTheme(message);
  document.documentElement.lang = language === "zh" ? "zh-CN" : "en";
  if (!root) {
    root = dom.createRoot(node);
  }
  root.render(
    React.createElement(component.Studio, {
      t: copy,
      language,
      sessionId,
      workspaceId,
      remote,
      initialTemplateId: message.templateId,
      instanceRun: message.runInstance,
      nativeRemote: message.openAgent ? nativeRemote : null,
      filePathResolver: (file) => file.path || file.name,
    }),
  );
}

function handleRoutingMessage(message) {
  if (message.type === "routeResult") {
    routingWorkers.get(message.workerId)?.receive(message.result);
    return true;
  }
  if (message.type === "routeError") {
    routingWorkers.get(message.workerId)?.fail();
    return true;
  }
  return false;
}

window.addEventListener("message", (event) => {
  if (event.source && event.source !== window.parent) return;
  const message = event.data;
  if (message?.channel !== channel) return;
  if (handleRoutingMessage(message)) return;
  if (message.type === "theme") {
    setTheme(message);
    return;
  }
  if (message.type === "init") {
    for (const [key, value] of Object.entries(message.preferences ?? {}))
      preferences.set(key, value);
    return;
  }
  if (message.type === "context") {
    render(message);
    return;
  }
  if (message.type === "runCanvas") {
    renderRunCanvas(message);
    return;
  }
  const current = waiting.get(message.id);
  if (!current) return;
  if (message.type === "line") current.onLine?.(message.line);
  else if (message.type === "result") current.finish(message.value, false);
  else if (message.type === "error") {
    current.finish(
      Object.assign(new Error(message.message), {
        code: message.code,
        status: message.status,
        transportKind: message.transportKind,
        detail: message.message,
      }),
      true,
    );
  }
});
queueMicrotask(() => send("ready"));
