import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";
import { createHash } from "node:crypto";
import { build } from "esbuild";
import { databaseForm, liveAgentButton, roleForm, serviceAccess } from "./studio-components.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const upstream = resolve(
  process.argv[2] ?? resolve(here, "../../../../custom-dsh-plugin/plugins/visual-workflow"),
);
const source = readFileSync(resolve(upstream, "lib/client.js"), "utf8");
const { version } = JSON.parse(readFileSync(resolve(upstream, "package.json"), "utf8"));
const hash = createHash("sha256").update(source).digest("hex");
const protocol = readFileSync(resolve(upstream, "lib/shared/protocol.js"), "utf8");
const unavailable = new Set([
  "mcpDelete",
  "mcpPut",
  "mcpToggle",
  "pluginCatalog",
  "serviceDebug",
  "setInstanceWorkspace",
  "toolSwitchPut",
  "toolSwitchPutMany",
]);
const endpoints = [...protocol.matchAll(/^export const EP_\w+ = ['"]([\w-]+)['"]/gm)]
  .map((match) => match[1])
  .filter((name) => !unavailable.has(name));
const banner = `// Generated from dsh-visual-workflow ${version} (${hash}). See workbench/README.md.\n`;
const generated = resolve(here, "../client/generated");
mkdirSync(generated, { recursive: true });
writeFileSync(
  resolve(here, "../shared/dsh-endpoints.gen.ts"),
  banner +
    `export const dshEndpoints = [\n${[...new Set(endpoints)]
      .sort()
      .map((value) => `  ${JSON.stringify(value)},`)
      .join("\n")}\n] as const;\n`,
);

function replaceOnce(text, before, after) {
  if (text.split(before).length !== 2) throw new Error("Cannot locate workbench entry: " + before);
  return text.replace(before, () => after);
}

function replaceSection(text, start, end, value) {
  const first = text.indexOf(start);
  const last = text.indexOf(end, first + start.length);
  if (first < 0 || last <= first) throw new Error("Cannot locate workbench section: " + start);
  return text.slice(0, first) + value + text.slice(last);
}

// Keep the canvas and document editing behavior. Connect host capabilities through the frame.
let module = replaceOnce(
  source.split("//# sourceMappingURL=")[0],
  "window.__ModuleLoader__.load({",
  "install({",
);
module = replaceOnce(
  module,
  "exports.apply = apply;",
  "exports.mount = { Studio, text, styles, localizeTransportError };",
);
module = replaceOnce(
  module,
  'function download(content, fileName, mediaType = "application/json") {',
  'function dshDownload(content, fileName, mediaType = "application/json") {',
);
module = module.replaceAll("window.localStorage", "frameStorage");
module = replaceOnce(module, 'fetch("studio/subagent-limits", {', "readSubagentLimits({");
module = replaceOnce(
  module,
  "onClick: () => fileInputRef.current?.click(),",
  "onClick: () => pickResourceFiles(fileInputRef, onFilesPicked, isResource),",
);
module = replaceOnce(
  module,
  "title: String(copy.pickFiles),\n\t\t\t\t\t\tonClick: () => pickResourceFiles",
  "hidden: isResource && !hasWorkspaceFilePicker(),\n\t\t\t\t\t\ttitle: String(copy.pickFiles),\n\t\t\t\t\t\tonClick: () => pickResourceFiles",
);
module = replaceSection(
  module,
  "function RoleForm({",
  "// src/client/components/panels/inspector/task-form.tsx",
  roleForm,
);
for (const [field, roleSource] of [
  ['role.presetId ?? "standard"', "role"],
  ['detail.presetId ?? "standard"', "detail"],
  ["detail.presetId", "detail"],
]) {
  module = replaceOnce(
    module,
    `presetId: ${field},`,
    `presetId: ${field}, modeId: ${roleSource}.modeId, providerOptions: ${roleSource}.providerOptions, toolComboId: ${roleSource}.toolComboId,`,
  );
}
module = replaceSection(module, "function DatabaseForm({", "function StageForm({", databaseForm);
module = replaceSection(
  module,
  "function LiveAgentModel({",
  "function Inspector(props)",
  liveAgentButton,
);
module = replaceOnce(
  module,
  "{ sessionId: props.runtimeTargetId, models, nativeRemote: props.nativeRemote }",
  "{ sessionId: props.runtimeTargetId, nativeRemote: props.nativeRemote, copy: t }",
);
module = replaceOnce(
  module,
  'runtimeTargetId: state.currentKind === "workflow" && editorData?.nodeId ? (editorData.isParent ? currentFlow?.sessionId : state.run.snapshot?.flowId === currentFlow?.id ? state.run.snapshot.nodes?.find(item => item.nodeId === editorData.nodeId)?.childId ?? editorData.data?.teamSessionId : editorData.data?.teamSessionId) : undefined,',
  'runtimeTargetId: state.currentKind === "workflow" && editorData?.nodeId ? (editorData.isParent ? currentFlow?.sessionId : state.run.snapshot?.flowId === currentFlow?.id ? state.run.snapshot.nodes?.find(item => item.nodeId === editorData.nodeId)?.childId : undefined) : undefined,',
);
module = replaceOnce(
  module,
  "const defaultRemote = useRemote(t, language);\n\t\t\tconst remote = remoteProp ?? defaultRemote;",
  "const remote = remoteProp;",
);
module = replaceOnce(
  module,
  "const { newSession } = newSessionOptionsOf(state);",
  "const newSession = !state.sessionId || newSessionOptionsOf(state).newSession;",
);
module = replaceOnce(
  module,
  "showNewSession: isInstanceSource,",
  "showNewSession: isInstanceSource && Boolean(sessionId),",
);
module = replaceOnce(
  module,
  'if (workspaces.length === 0) {\n\t\t\t\t\t\t\tnotify("info", t.workspaceListEmpty);',
  'const currentWorkspace = workspaces.find((item) => item.id === getWorkspaceId());\n\t\t\t\t\t\tif (currentWorkspace) return createInstanceFromCanvas(afterCreate, currentWorkspace);\n\t\t\t\t\t\tif (workspaces.length === 0) {\n\t\t\t\t\t\t\tnotify("info", t.workspaceListEmpty);',
);
module = replaceOnce(
  module,
  "await remote.call(EP_DB_TEST, { node });",
  "const targetSession = currentFlowOf(state)?.sessionId ?? currentServiceOf(state)?.sessionId;\n\t\t\t\t\t\tawait remote.call(EP_DB_TEST, targetSession ? { node, sessionId: targetSession } : { node });",
);
module = replaceOnce(
  module,
  "function Studio({ t, sessionId,",
  "function Studio({ t, sessionId, workspaceId,",
);
module = replaceSection(
  module,
  "\t\t\t\t\tconst enums = async () => {",
  "\t\t\t\t\tlet activeRuns = [];",
  "",
);
module = replaceOnce(
  module,
  "const { state, dispatch } = useStudioState(sessionId);",
  `const { state, dispatch } = useStudioState(sessionId);
      react.useEffect(() => {
        const abort = new AbortController();
        const options = { signal: abort.signal };
        const args = workspaceId ? { workspaceId } : {};
        Promise.all([
          remote.call(EP_MODELS, args, options).catch(() => []),
          remote.call(EP_PRESETS, args, options).catch(() => []),
          remote.call(EP_TOOL_COMBOS, {}, options).catch(() => []),
        ]).then(([models, profiles, groups]) => {
          if (abort.signal.aborted) return;
          dispatch({ type: "MODELS_LOADED", items: Array.isArray(models) ? models : [] });
          dispatch({ type: "PRESETS_LOADED", items: Array.isArray(profiles) ? profiles : [] });
          dispatch({ type: "COMBOS_LOADED", items: Array.isArray(groups) ? groups : [] });
        });
        return () => abort.abort();
      }, [workspaceId, remote, dispatch]);`,
);
module = replaceOnce(
  module,
  '\t\t\t"interrupted",\n\t\t\t"stopped",\n\t\t\t"failed"',
  '\t\t\t"interrupted",\n\t\t\t"failed"',
);
module = replaceOnce(
  module,
  "// src/client/components/service-console/ServiceConsole.tsx",
  serviceAccess,
);
module = replaceOnce(
  module,
  'className: "wf-service-console__debug",\n\t\t\t\t\tchildren: [',
  'className: "wf-service-console__debug",\n\t\t\t\t\tchildren: [react.default.createElement(ServiceAccess, { copy, service }),',
);
module = replaceSection(
  module,
  "function InstanceWorkspaceSettings({",
  "function WorkflowForm({",
  `function InstanceWorkspaceSettings({ instanceId, sessionId, kind, copy, remote }) {
  const h = react.default.createElement;
  const [value, setValue] = react.useState(null);
  react.useEffect(() => {
    const abort = new AbortController();
    setValue(null);
    remote.call(EP_GET_INSTANCE_WORKSPACE, { id: instanceId, sessionId, kind }, { signal: abort.signal })
      .then((row) => { if (!abort.signal.aborted) setValue(row); })
      .catch(() => {});
    return () => abort.abort();
  }, [instanceId, sessionId, kind, remote]);
  return value ? h("dl", { className: "wf-instance-workspace" },
    h("dt", null, copy.instanceWorkspaceName), h("dd", null, value.workspace?.title),
    h("dt", null, copy.sessionWorkingDirectory), h("dd", null, value.directory)) : null;
}
`,
);
module = replaceSection(
  module,
  '\t\t\t\t\t\t\t/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {\n\t\t\t\t\t\t\t\tclassName: "wf-titlebar__mode",',
  '\t\t\t\t\t\t\t/* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {\n\t\t\t\t\t\t\t\ttype: "button",\n\t\t\t\t\t\t\t\tclassName: "wf-btn wf-titlebar__scheduler",',
  `react.default.createElement("div", { className: "wf-titlebar__mode" },
    react.default.createElement(PaseoSelect, {
      value: state.mode, "aria-label": t.workflowView,
      onChange: (event) => switchMode(event.target.value),
    }, react.default.createElement("option", { value: "mode1" }, t.mode1),
       react.default.createElement("option", { value: "mode2" }, t.mode2))),\n`,
);
module = replaceSection(
  module,
  '\t\t\t\t\t\t\t/* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {\n\t\t\t\t\t\t\t\ttype: "button",\n\t\t\t\t\t\t\t\tclassName: "wf-btn wf-titlebar__combos",',
  "\n\t\t\t\t\t\t]",
  "",
);
module = replaceSection(
  module,
  "\t\t\t\t\tstate.comboOpen ?",
  "\t\t\t\t\tstate.schedulerOpen ?",
  "",
);
const workerLiteral = source.match(
  /new Blob\(\[("([^"\\]|\\.)*orthogonal-routing[^"\\]*(?:\\.[^"\\]*)*")\], \{ type: "text\/javascript" \}\)/,
)?.[1];
if (!workerLiteral) throw new Error("Cannot locate the workflow routing worker");
writeFileSync(
  resolve(generated, "routing-worker.gen.ts"),
  banner + `export const routingWorkerScript = ${workerLiteral};\n`,
);
module = replaceSection(
  module,
  `const url = URL.createObjectURL(new Blob([${workerLiteral}], { type: "text/javascript" }));`,
  "workerRef.current = worker;",
  "setFailed(false);\n const worker = createRoutingWorker();\n try {\n ",
);
module = replaceOnce(
  module,
  "URL.revokeObjectURL(url);\n\t\t\t\t};\n\t\t\t}, [enabled]);",
  "latest.current = null; sent.current = null;\n };\n }, [enabled, documentKey]);",
);
module = replaceOnce(
  module,
  'const enabled = typeof Worker !== "undefined" && true;',
  "const enabled = true;",
);
module = replaceSection(module, "const synchronous = (0, react.useRef)", "const emptyRoutes =", "");
module = replaceOnce(module, "if (enabled && !failed) {", "{");
module = replaceOnce(
  module,
  "...input.startAxis === 1 && input.endAxis === 1 ? [{",
  "...input.waypoints?.length ? input.waypoints : input.startAxis === 1 && input.endAxis === 1 ? [{",
);
module = replaceSection(
  module,
  "if (synchronousKey.current.documentKey !== documentKey",
  "}, [\n\t\t\t\tenabled,\n\t\t\t\tfailed,",
  "",
);
module = replaceOnce(
  module,
  "isRouting: enabled && !failed && (result?.scene !== scene || result.documentKey !== documentKey)",
  'routingState: failed ? "preview" : (result?.scene !== scene || result.documentKey !== documentKey) ? "pending" : "ready"',
);
module = replaceOnce(
  module,
  "connectedPorts, isRouting } = useEdgeRoutes",
  "connectedPorts, routingState } = useEdgeRoutes",
);
module = replaceOnce(
  module,
  '"data-routing": isRouting ? "pending" : "ready"',
  '"data-routing": routingState',
);
module = replaceOnce(
  module,
  "if (editorData?.template && editorData.templateId) {\n\t\t\t\t\t\ttry {\n\t\t\t\t\t\t\tconst template = currentFlowTemplateOf(state);\n\t\t\t\t\t\t\tconst result = await remote.call(EP_EXPORT_FLOW_TEMPLATE, { id: editorData.templateId });",
  "const activeTemplate = currentFlowTemplateOf(state);\n if ((editorData?.template && editorData.templateId) || (editorData?.nodeId && activeTemplate)) {\n try {\n const template = activeTemplate;\n const result = await remote.call(EP_EXPORT_FLOW_TEMPLATE, { id: editorData.nodeId ? activeTemplate.id : editorData.templateId });",
);
const teamCanvas = module.match(
  /children: state\.libTab === "team" \? \[.*?\(TeamManager,.*\] : \[/,
)?.[0];
if (!teamCanvas) throw new Error("Cannot locate the team management panel");
module = replaceOnce(
  module,
  teamCanvas,
  `children: state.libTab === "team" ? [react.default.createElement(PaseoTeamPage, {
    copy: t, graphCopy: canvasCopy, Preview: TeamFlowPreview, remote,
    workspaceId: getWorkspaceId(), sessionId, openAgent: props.nativeRemote?.openAgent,
    conversations: getConversations(), chooseConversation,
    onTogglePanels,
  })] : [`,
);
module = replaceSection(
  module,
  "function TeamFlowPreview({",
  "function TeamSessionList({",
  `function TeamFlowPreview({ flow, copy, onNodeSelect }) {
    const h = react.default.createElement;
    const { nodes, edges } = react.useMemo(() => flowToCanvas(flow), [flow]);
    return h("div", { className: "wf-team-flow-canvas", onClickCapture: (event) => {
      const node = event.target.closest?.("[data-wf-node-id]");
      if (node && event.currentTarget.contains(node)) onNodeSelect(node.getAttribute("data-wf-node-id"));
    } }, h(GraphCanvas, {
      documentKey: flow.id, nodes, edges, copy, mode: flow.mode ?? "mode1",
      runStatusByNode: {}, highlightedNodeIds: [], readOnly: true,
      onInit: () => {}, onNodeSelect, onEdgeSelect: () => {}, onPaneClick: () => {},
      onOpenSubgraph: onNodeSelect,
      fitLabel: copy.fitView, zoomInLabel: copy.zoomIn, zoomOutLabel: copy.zoomOut,
      emptyHint: copy.emptyHint, workflowCaption: flow.name,
    }));
  }
  `,
);
module = module
  .split("\n")
  .filter(
    (line) =>
      !(
        line.includes("(TeamSessionList,") ||
        /^\s*(const (?:(?:\[teamDirectory|\[teamError|\[teamSelected)|(?:refreshTeam|onSelectTeam) =)|teamDirectory, teamError, teamSelected, onSelectTeam,|onTeamGenerated:|onOpenTeamWorkflow:)/.test(
          line,
        ) ||
        line.includes("void refreshTeam()") ||
        line.includes("const [modeMenuOpen, setModeMenuOpen]") ||
        /^\s*(modeMenuOpen|setModeMenuOpen),$/.test(line)
      ),
  )
  .join("\n");
module = module.replaceAll("modeMenuOpen, setModeMenuOpen, ", "");
module = module.replaceAll('("select", {', "(PaseoSelect, {");
const entry =
  'import { chooseConversation, createRoutingWorker, download, frameStorage, getConversations, getWorkspaceId, hasWorkspaceFilePicker, install, pickResourceFiles, readSubagentLimits } from "./frame.mjs";\nimport { PaseoSelect } from "./studio-select.mjs";\nimport { PaseoTeamPage } from "./studio-team.mjs";';
const result = await build({
  stdin: {
    contents: entry + "\n" + module,
    resolveDir: here,
    sourcefile: "paseo-dsh-workbench.mjs",
  },
  bundle: true,
  write: false,
  minify: true,
  target: "es2022",
  legalComments: "none",
  define: { "process.env.NODE_ENV": JSON.stringify("production") },
});
const script = result.outputFiles[0].text.replace(/<\/script/gi, "<\\/script");
const html = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style id="paseo-workbench-theme">${readFileSync(resolve(here, "frame.css"), "utf8")}</style></head><body><main id="workbench"></main><button id="workbench-notice" role="alert" hidden></button><script>${script}</script></body></html>`;
writeFileSync(
  resolve(generated, "dsh-workbench.gen.ts"),
  banner + `export const workbenchHtml = ${JSON.stringify(html)};\n`,
);

const require = createRequire(import.meta.url);
const licenses = [
  ["DSH Visual Workflow", resolve(upstream, "LICENSE")],
  ...["react", "react-dom", "scheduler"].map((name) => [
    name,
    resolve(dirname(require.resolve(name + "/package.json")), "LICENSE"),
  ]),
];
writeFileSync(
  resolve(here, "THIRD_PARTY_LICENSES.txt"),
  licenses.map(([name, path]) => `${name}\n\n${readFileSync(path, "utf8").trim()}\n`).join("\n"),
);

const domain = await build({
  stdin: {
    resolveDir: resolve(upstream, "lib"),
    sourcefile: "paseo-workflow-domain.js",
    contents: [
      'export { FlowStore } from "./storage/flow-store.js";',
      'export { AssetStore } from "./assets/index.js";',
      'export { TemplateEndpoints } from "./api/templates.js";',
      'export { AssetEndpoints } from "./api/assets.js";',
      'export { ExperienceEndpoints } from "./api/experiences.js";',
      'export { SchedulerEndpoints } from "./api/scheduler.js";',
      'export { SchedulerTaskStore } from "./scheduler/task-store.js";',
      'export { SchedulerEngine } from "./scheduler/engine.js";',
      'export { createConditionScriptRunner } from "./scheduler/condition-script.js";',
      'export { ExperienceService } from "./experience/service.js";',
      'export * from "./transfer/bundle.js";',
    ].join("\n"),
  },
  bundle: true,
  format: "esm",
  plugins: [
    {
      name: "portable-embedding-math",
      setup(builder) {
        builder.onResolve({ filter: /embedding\/engine\.js$/ }, () => ({
          path: "dot-product",
          namespace: "paseo",
        }));
        builder.onLoad({ filter: /^dot-product$/, namespace: "paseo" }, () => ({
          contents:
            "export function dotProduct(a, b) { let sum = 0; for (let i = 0; i < Math.min(a.length, b.length); i++) sum += a[i] * b[i]; return sum; }",
          loader: "js",
        }));
        builder.onLoad({ filter: /knowledge\/store\.js$/ }, ({ path }) => {
          let contents = readFileSync(path, "utf8");
          contents = replaceOnce(
            contents,
            "userSkillPathOf, userSkillsRootOf,",
            "SKILL_FILE_NAME,",
          );
          contents = replaceOnce(contents, "        this.env = options.env ?? process.env;\n", "");
          contents = replaceOnce(
            contents,
            "this.skillsRoot = userSkillsRootOf(this.env);",
            "this.skillsRoot = join(this.root, 'skills');",
          );
          contents = replaceOnce(
            contents,
            "return userSkillPathOf(name, this.env);",
            "return join(this.skillsRoot, name, SKILL_FILE_NAME);",
          );
          contents = contents.replaceAll(
            "userSkillPathOf(name, this.env)",
            "this.skillPathOf(name)",
          );
          return { contents, loader: "js" };
        });
        builder.onLoad(
          { filter: /assets\/(?:schema|row-codec|role-assets|workflow-assets)\.js$/ },
          ({ path }) => {
            let contents = readFileSync(path, "utf8");
            if (path.endsWith("/schema.js")) {
              const constraint =
                "TEXT CHECK (paseo_config_json IS NULL OR json_valid(paseo_config_json))";
              const origin = "  updated_at INTEGER NOT NULL,\n  UNIQUE(asset_id, version_id)";
              contents = replaceOnce(
                contents,
                origin,
                `  updated_at INTEGER NOT NULL,\n  paseo_config_json ${constraint},\n  UNIQUE(asset_id, version_id)`,
              );
              contents = replaceOnce(
                contents,
                "    retireJsonSchemaCheck(db);",
                `    if (!tableColumns(db, 'role_asset_history').includes('paseo_config_json')) {
        db.exec('ALTER TABLE role_asset_history ADD COLUMN paseo_config_json ${constraint}');
    }
    retireJsonSchemaCheck(db);`,
              );
            } else if (path.endsWith("/row-codec.js")) {
              for (const roleSource of ["role", "node.data"]) {
                contents = replaceOnce(
                  contents,
                  `presetId: ${roleSource}.presetId ?? null,`,
                  `presetId: ${roleSource}.presetId ?? null,
        modeId: ${roleSource}.modeId,
        providerOptions: ${roleSource}.providerOptions, toolComboId: ${roleSource}.toolComboId,`,
                );
              }
              contents = replaceOnce(
                contents,
                "left.presetId === right.presetId &&",
                `left.presetId === right.presetId &&
        left.modeId === right.modeId && left.toolComboId === right.toolComboId &&
        JSON.stringify(left.providerOptions ?? null) === JSON.stringify(right.providerOptions ?? null) &&`,
              );
              contents = replaceOnce(
                contents,
                "presetId: fields.presetId ?? '',",
                `presetId: fields.presetId ?? '',
        paseoConfigJson: fields.modeId || fields.providerOptions || fields.toolComboId ? JSON.stringify({ modeId: fields.modeId, providerOptions: fields.providerOptions, toolComboId: fields.toolComboId }) : null,`,
              );
              contents = replaceOnce(
                contents,
                "presetId: fields.presetId,",
                `presetId: fields.presetId,
        modeId: fields.modeId,
        providerOptions: fields.providerOptions, toolComboId: fields.toolComboId,`,
              );
              contents = replaceOnce(
                contents,
                "export function roleRowToFields(row) {",
                `export function roleRowToFields(row) {
    const config = typeof row.paseo_config_json === 'string' ? JSON.parse(row.paseo_config_json) : null;`,
              );
              contents = replaceOnce(
                contents,
                "presetId: toNullableText(row.preset_id),",
                `presetId: toNullableText(row.preset_id),
        modeId: config?.modeId,
        providerOptions: config?.providerOptions, toolComboId: config?.toolComboId,`,
              );
            } else {
              contents = contents.replaceAll(
                "presetId: row.presetId,",
                `presetId: row.presetId,
        modeId: row.modeId,
        providerOptions: row.providerOptions, toolComboId: row.toolComboId,`,
              );
              if (path.endsWith("/role-assets.js")) {
                contents = replaceOnce(
                  contents,
                  "    'preset_id',",
                  "    'preset_id',\n    'paseo_config_json',",
                );
                const columns = "source_fingerprint, created_at, updated_at";
                const values = Array.from({ length: 27 }, () => "?").join(", ");
                contents = replaceOnce(
                  contents,
                  `${columns}\n     ) VALUES (${values})`,
                  `${columns}, paseo_config_json\n     ) VALUES (${values}, ?)`,
                );
                contents = replaceOnce(
                  contents,
                  "        values.createdAt,\n        values.updatedAt,",
                  "        values.createdAt,\n        values.updatedAt,\n        values.paseoConfigJson,",
                );
              }
            }
            return { contents, loader: "js" };
          },
        );
      },
    },
  ],
  platform: "node",
  target: "node22",
  minify: true,
  write: false,
  legalComments: "none",
});
writeFileSync(
  resolve(here, "../server/workbench-domain.gen.js"),
  banner + domain.outputFiles[0].text,
);
