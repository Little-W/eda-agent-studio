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
  "exports.mount = { Studio, GraphCanvas, flowToCanvas, text, styles, localizeTransportError };",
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
module = replaceOnce(
  module,
  "isParent: editorData.isParent === true,",
  "isParent: editorData.isParent === true, remote: props.remote,",
);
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
  "function Studio({ t, sessionId, workspaceId, initialTemplateId, instanceRun,",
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
  '\t\t\t\t\t\t\t/* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {\n\t\t\t\t\t\t\t\ttype: "button",\n\t\t\t\t\t\t\t\tclassName: "wf-btn wf-titlebar__scheduler",',
  "\n\t\t\t\t\t\t]",
  `react.default.createElement("div", { className: "paseo-titlebar-right" },
    react.default.createElement("button", {
      type: "button", className: "wf-btn wf-titlebar__scheduler", title: t.scheduler,
      onClick: () => dispatch({ type: "SCHEDULER_OPEN", open: true }),
    }, t.scheduler),
    react.default.createElement(PanelToggle, {
      label: rightPanel.visible ? t.hideRightPanel : t.showRightPanel,
      open: rightPanel.visible, panel: "paseo-workflow-inspector", side: "right",
      toggle: rightPanel.toggle, buttonRef: rightPanel.toggleRef, disabled: !rightPanel.available,
    }))`,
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
let workerSource = JSON.parse(workerLiteral);
workerSource = replaceOnce(
  workerSource,
  "const localOccupied = [...occupied];",
  "const localOccupied = routeSegmentIndex(occupied, LANE);\nconst allowedBundles = [edge.sourceBundle, edge.targetBundle, edge.sourceTree, edge.targetTree].filter(Boolean);",
);
workerSource = replaceOnce(
  workerSource,
  "segmentCost(a, b, localOccupied, [edge.sourceBundle, edge.targetBundle, edge.sourceTree, edge.targetTree].filter((key) => !!key))",
  "segmentCost(a, b, localOccupied.near(a, b), allowedBundles)",
);
workerSource = replaceOnce(
  workerSource,
  "localOccupied.push({ a: points[i - 1], b: points[i] });",
  "localOccupied.add({ a: points[i - 1], b: points[i] });",
);
workerSource = replaceSection(
  workerSource,
  "const point = (index)",
  "const occupied = [];",
  `const hitObstacle = routeObstacleIndex(padded, segmentHits);
    const compactGrid = count <= 250_000;
    const gridPoints = compactGrid ? new Array(count) : null;
    const gridPoint = (index) => ({ x: x[index % width], y: y[Math.floor(index / width)] });
    const point = (index) => gridPoints ? (gridPoints[index] ??= gridPoint(index)) : gridPoint(index);
    const blocked = compactGrid ? new Uint8Array(count * 2) : null;
    const sparseBlocked = new Map();
    const reservedCosts = compactGrid ? new Float64Array(count * 4) : null;
    const costStamps = compactGrid ? new Uint32Array(count * 4) : null;
    let sectionStamp = 0;
    `,
);
workerSource = replaceSection(
  workerSource,
  "const canTravel = (from, to) =>",
  "// Short local paths",
  `const canTravel = (from, to) => {
        const key = 2 * Math.min(from, to) + (Math.abs(from - to) === 1 ? 0 : 1);
        let hit = blocked ? blocked[key] : sparseBlocked.get(key);
        if (!hit) {
            const a = point(from), b = point(to);
            hit = hitObstacle(a, b) ? 2 : 1;
            if (blocked) blocked[key] = hit;
            else sparseBlocked.set(key, hit);
        }
        return hit === 1;
    };
    `,
);
workerSource = replaceOnce(
  workerSource,
  "const distance = new Float64Array(count * 2);",
  `const first = section === 1 ? { axis: edge.startAxis, direction: edge.startDir } : null;
            const last = section === stops.length - 1 ? { axis: edge.endAxis, direction: edge.endDir } : null;
            const options = { padded, occupied: localOccupied, bundles: allowedBundles, first, last, lane: LANE,
                hitObstacle, segmentCost, MinQueue, epsilon: EPSILON };
            const simple = fastRouteSection(from, goal, options) ?? coarseRouteSection(from, goal, options);
            if (simple) {
                for (let i = 1; i < simple.length; i++) localOccupied.add({ a: simple[i - 1], b: simple[i] });
                path.push(...simple.slice(section === 1 ? 0 : 1));
                continue;
            }
            sectionStamp++;
            const distance = new Float64Array(count * 2);`,
);
workerSource = replaceOnce(
  workerSource,
  "const reserved = segmentCost(a, b, localOccupied.near(a, b), allowedBundles);",
  `const costKey = index * 4 + nextAxis * 2 + (next < index ? 0 : 1);
                    let reserved;
                    if (costStamps) {
                        if (costStamps[costKey] !== sectionStamp) {
                            reservedCosts[costKey] = segmentCost(a, b, localOccupied.near(a, b), allowedBundles);
                            costStamps[costKey] = sectionStamp;
                        }
                        reserved = reservedCosts[costKey];
                    } else reserved = segmentCost(a, b, localOccupied.near(a, b), allowedBundles);`,
);
workerSource = replaceOnce(
  workerSource,
  "let best = -Infinity;\n            for (let i = 1; i < pathPoints.length; i++)",
  `let best = -Infinity;
            const otherSegments = occupied.filter((segment) => segment.edgeId !== edge.id);
            const labelObstacles = [...padded, ...labels];
            for (let i = 1; i < pathPoints.length; i++)`,
);
workerSource = replaceOnce(
  workerSource,
  "const overlap = [...padded, ...labels].some(",
  "const overlap = labelObstacles.some(",
);
workerSource = replaceOnce(
  workerSource,
  "occupied.some(s => s.edgeId !== edge.id && segmentHits(s.a, s.b, box))",
  "otherSegments.some(s => segmentHits(s.a, s.b, box))",
);
workerSource = replaceOnce(
  workerSource,
  "segmentCost(anchor, candidate, occupied.filter(s => s.edgeId !== edge.id))",
  "segmentCost(anchor, candidate, otherSegments)",
);
writeFileSync(
  resolve(generated, "routing-worker.gen.ts"),
  banner +
    `export const routingWorkerScript = ${JSON.stringify(
      ["routing-index.mjs", "routing-fast.mjs"]
        .map((file) => readFileSync(resolve(here, file), "utf8"))
        .concat(workerSource)
        .join("\n"),
    )};\n`,
);
module = replaceSection(
  module,
  "function useEdgeRoutes(",
  "// src/client/lib/status-label.ts",
  `function useEdgeRoutes(edges, byId, members, labels, documentKey = "", dragging = false, routingRevision = 0, mode = "mode1") {
    return useCanvasEdgeRoutes({ edges, byId, members, labels, documentKey, dragging, routingRevision, mode,
      buildScene: edgeRoutingScene, rebaseRoute });
  }
  `,
);
module = replaceOnce(
  module,
  "connectedPorts, isRouting } = useEdgeRoutes",
  "connectedPorts, routingState, retry: retryRouting } = useEdgeRoutes",
);
module = replaceOnce(
  module,
  '"data-routing": isRouting ? "pending" : "ready"',
  '"data-routing": routingState',
);
for (const prefix of [
  "(CanvasEdges, {\n",
  '(CanvasEdges, {\n\t\t\t\t\t\t\t\t\t\tlayer: "overlay",\n',
]) {
  const lead = prefix + "\t\t\t\t\t\t\t\t\t\tnodes,\n";
  module = replaceOnce(
    module,
    lead + "\t\t\t\t\t\t\t\t\t\tedges,",
    lead + 'edges: routingState === "pending" ? noVisibleEdges : edges,',
  );
}
module = replaceOnce(
  module,
  'workflowCaption ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {',
  `(routingState === "pending" || routingState === "preview") ? react.default.createElement("div", {
    className: "paseo-routing-status",
  }, react.default.createElement("span", { role: "status" },
    routingState === "pending" ? copy.routingPending : copy.routingPreview),
    routingState === "preview" ? react.default.createElement("button", {
      className: "wf-btn", type: "button", onClick: retryRouting,
    }, copy.routingRetry) : null) : null,
  workflowCaption ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {`,
);
module = replaceOnce(
  module,
  "if (editorData?.template && editorData.templateId) {\n\t\t\t\t\t\ttry {\n\t\t\t\t\t\t\tconst template = currentFlowTemplateOf(state);\n\t\t\t\t\t\t\tconst result = await remote.call(EP_EXPORT_FLOW_TEMPLATE, { id: editorData.templateId });",
  "const activeTemplate = currentFlowTemplateOf(state);\n if ((editorData?.template && editorData.templateId) || (editorData?.nodeId && activeTemplate)) {\n try {\n const template = activeTemplate;\n const result = await remote.call(EP_EXPORT_FLOW_TEMPLATE, { id: editorData.nodeId ? activeTemplate.id : editorData.templateId });",
);
module = replaceOnce(
  module,
  "const editorData = editorDataOf(state);\n\t\t\tconst running = isRunningOf(state);",
  `react.useEffect(() => { publishEditorDirty(state.dirty); }, [workspaceId, sessionId, state.dirty]);
  const editorData = editorDataOf(state);
  const running = isRunningOf(state);`,
);
module = replaceOnce(
  module,
  "const saved = await workflows.saveWorkflow(draft, state.canvas.nodes, state.canvas.edges);",
  `if (state.currentKind === "flowTemplate") draft.meta = { ...draft.meta, sourceTemplateId: template.id };
   const saved = await workflows.saveWorkflow(draft, state.canvas.nodes, state.canvas.edges);`,
);
module = replaceOnce(
  module,
  "targetHandle: line.targetHandle,\n\t\t\t\t...line.condition",
  "targetHandle: line.targetHandle, sourcePort: line.sourcePort, targetPort: line.targetPort,\n...line.condition",
);
module = replaceOnce(
  module,
  "targetHandle: edge.targetHandle,\n\t\t\t\t...edge.condition",
  "targetHandle: edge.targetHandle, ...(edge.sourcePort ? {sourcePort:edge.sourcePort} : {}), ...(edge.targetPort ? {targetPort:edge.targetPort} : {}),\n...edge.condition",
);
module = replaceOnce(
  module,
  "function serializeFlow(doc, nodes, lines) {",
  `function serializeFlow(doc, nodes, lines) {
    const errors = canvasPortIssues(nodes, lines);
    if (errors.length) throw new Error(errors.join("\\n"));`,
);
module = replaceOnce(
  module,
  'mainLabel: editorData.mainLabel ?? ""\n\t\t\t\t\t\t});\n\t\t\t\t\t\tbreak;',
  `mainLabel: editorData.mainLabel ?? ""
     });
     const sourceRole = resolveRoleNode(props.nodes, editorData.nodeId);
     if (sourceRole && props.onPatchSourceRole) {
       const h = react.default.createElement;
       const label = roleWords(t)("原智能体设置", "Source agent settings");
       content = h(react.default.Fragment, null, content,
         h("fieldset", { className:"paseo-source-role", disabled:props.sourceRoleLocked, "aria-label":label },
           h("legend", null, label),
           h(RoleForm, { key:sourceRole.id, data:sourceRole.data, copy:t, presets, models, combos,
             onPatch:props.onPatchSourceRole, remote:props.remote, isParent:sourceRole.kind === "parent" })));
     }
     break;`,
);
module = replaceOnce(
  module,
  'className: "wf-inspector__scroll",\n\t\t\t\t\tchildren: content',
  `className: "wf-inspector__scroll",
   children: react.default.createElement(InspectorFields, { key: editorData?.nodeId || editorData?.data?.id || editorData?.kind,
     editor: editorData, copy:t, nodes:props.nodes, edges:props.edges,
     content:props.runReadOnly ? react.default.createElement("fieldset", { disabled:true, className:"paseo-run-fields" }, content) : content,
     onPatch, locked:props.portLocked, onOpenRoleWorkflow:props.onOpenRoleWorkflow })`,
);
module = replaceOnce(
  module,
  'className: `wf-inspector${open ? "" : " is-collapsed"}`,',
  'className: `wf-inspector${open ? "" : " is-collapsed"}`, id: props.panelId, "aria-hidden": props.panelId && !open ? true : undefined,',
);
module = replaceOnce(
  module,
  'onClick: onCollapse,\n\t\t\t\tchildren: "›"',
  'onClick: onCollapse, children: react.default.createElement(ToolLabel, {name:"collapse",label:String(t.inspectorCollapse)})',
);
module = replaceOnce(module, 'inspectorOpen && state.libTab !== "team" ?', "rightPanel.visible ?");
module = replaceOnce(
  module,
  'open: inspectorOpen || mobilePane === "properties",',
  `open: rightPanel.visible, panelId: "paseo-workflow-inspector", nodes:state.canvas.nodes, edges:state.canvas.edges, onOpenRoleWorkflow:setRoleWorkflowId, runReadOnly:Boolean(state.paseoRun), portLocked:Boolean(state.paseoRun) || lockedNodeIds.has(editorData?.nodeId) || lockedEdgeIds.has(editorData?.data?.id),
    sourceRoleLocked: Boolean(roleWorkflowSnapshot) || lockedNodeIds.has(resolveRoleNode(state.canvas.nodes, editorData?.nodeId)?.id),
    onPatchSourceRole: patch => {
      const source = resolveRoleNode(state.canvas.nodes, editorData?.nodeId);
      if (!source || roleWorkflowSnapshot || lockedNodeIds.has(source.id)) return;
      const data = {...patch};
      delete data.name;
      dispatch({type:"NODE_DATA_PATCH",id:source.id,patch:data});
    },`,
);
module = replaceOnce(
  module,
  'onCollapse: () => {\n\t\t\t\t\t\t\t\t\t\tselection.clearSelection();\n\t\t\t\t\t\t\t\t\t\tsetMobilePane("canvas");\n\t\t\t\t\t\t\t\t\t},',
  "onCollapse: rightPanel.close,",
);
module = replaceOnce(
  module,
  'onClick: () => setMobilePane("properties"),',
  "onClick: rightPanel.show,",
);
module = replaceOnce(
  module,
  "width: 300,\n\t\t\t\t\t\t\t\teditorData,",
  "width: 300, nodes, edges,\n editorData,",
);
module = replaceOnce(
  module,
  "const problem = connectionProblem(current.canvas.nodes, current.canvas.edges, connection);",
  `const portError = canvasPortIssues(current.canvas.nodes, [...current.canvas.edges, { id: "new", ...connection }])[0];
   if (portError) { notify("error", portError); return; }
   const problem = connectionProblem(current.canvas.nodes, current.canvas.edges, connection);`,
);
module = replaceSection(
  module,
  '\t\t\t\t\t\t\t/* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {\n\t\t\t\t\t\t\t\tclassName: "wf-titlebar__badge",',
  '\t\t\t\t\t\t\t/* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", { className: "wf-titlebar__spacer" })',
  `react.default.createElement("div", { className: "paseo-layout-picker" },
     react.default.createElement(PanelToggle, { label: panelsCollapsed ? t.showLibrary : t.hideLibrary,
       open: !panelsCollapsed, panel: (panelsCollapsed ? lastLibraryPosition.current : state.panels.mode) === 1 ? "paseo-workflow-library-bottom" : "paseo-workflow-library",
       side: "left", toggle: () => dispatch({type:"PANELS_SET",panels:{mode:panelsCollapsed ? lastLibraryPosition.current : 2}}) }),
     react.default.createElement(PaseoSelect, { "aria-label":t.panelLayout, value:String(state.panels.mode),
       onChange:e=>dispatch({type:"PANELS_SET",panels:{mode:Number(e.target.value)}}) },
       [t.libraryBeside,t.libraryBelow,t.canvasOnly].map((label,i)=>react.default.createElement("option",{key:i,value:String(i)},label)))),\n`,
);
module = replaceOnce(
  module,
  'const [mobilePane, setMobilePane] = (0, react.useState)("canvas");',
  `const [mobilePane, setMobilePane] = (0, react.useState)("canvas");
  const rightPanel = useInspectorPanel({
    state, inspectorOpen, mobilePane, setMobilePane, selectEditor: selection.selectEditor,
  });
  const lastLibraryPosition = react.useRef(0);
  react.useEffect(() => { if (!panelsCollapsed) lastLibraryPosition.current = state.panels.mode; }, [panelsCollapsed, state.panels.mode]);`,
);
module = replaceOnce(
  module,
  'className: `wf-docrail${open ? "" : " is-collapsed"}`,',
  'id: "paseo-workflow-library", className: `wf-docrail${open ? "" : " is-collapsed"}`,',
);
module = replaceOnce(
  module,
  'className: "wf-bottom-area",',
  'id: "paseo-workflow-library-bottom", className: "wf-bottom-area",',
);
module = replaceOnce(
  module,
  "function studioReducer(state, action) {",
  `function mergeRunDocument(flows, { document }) {
    return [document, ...flows.filter(flow => flow.id !== document.id || flow.sessionId !== document.sessionId)];
  }
  function isRunDocument(flow, target) {
    return Boolean(target && flow.id === target.document.id && flow.sessionId === target.document.sessionId);
  }
  function attachRunSnapshot(state, snapshot) {
    return { ...state, paseoRun: snapshot, run: { snapshot, runId: snapshot.id, sessionId: snapshot.sessionId } };
  }
  function openRunDocument(state, target) {
    const { document, snapshot } = target;
    const next = openDocument({
      ...state, mode: document.mode, libTab: 'workflow',
      workflows: mergeRunDocument(state.workflows, target),
    }, flowToCanvas(document), "workflow", document.id);
    return attachRunSnapshot(next, snapshot);
  }
  function studioReducer(state, action) {
    if (action.type === "DOCUMENT_DELETED")
      return afterDeletion(state, action.target, action.item, reduceStudio);
    const target = state.paseoRunTarget;
    if (action.type === "PASEO_OPEN_RUN") {
      const value = action.value;
      const next = { ...state, paseoRunTarget: value };
      if (target?.snapshot.id !== value.snapshot.id) return openRunDocument(next, value);
      return state.paseoRun ? attachRunSnapshot(next, value.snapshot) : next;
    }
    if (target && action.type === "WORKFLOWS_LOADED")
      return { ...state, workflows: mergeRunDocument(action.items, target) };
    if (action.type === "OPEN_FLOW" && isRunDocument(action.flow, target))
      return openRunDocument(state, target);
    if (state.paseoRun && /^(GRAPH_REPLACED|NODE_(ADDED|MOVED|REMOVED|DATA_PATCH)|EDGE_(ADDED|REMOVED|PATCH)|DOC_PATCH|SET_DIRTY|MARK_SAVED|HISTORY_PUSH|UNDO|REDO|RUN_(STARTED|STOP_REQUESTED|STOP_SETTLED|SNAPSHOT|CLEARED))$/.test(action.type))
      return state;
    const next = reduceStudio(state, action);
    if (!next.paseoRun || (next.currentKind === "workflow" && next.currentId === next.paseoRun.flowId)) return next;
    return { ...next, paseoRun: null };
  }
  function reduceStudio(state, action) {`,
);
module = replaceOnce(
  module,
  "useRunPolling(state.run.sessionId ?? currentFlow?.sessionId ?? state.sessionId, state.run.runId, dispatch, remote);",
  "useRunPolling(state.run.sessionId ?? currentFlow?.sessionId ?? state.sessionId, state.paseoRun ? null : state.run.runId, dispatch, remote);",
);
module = replaceOnce(
  module,
  'useRunProgress(state.mode === "mode1" ? currentFlow : null, state.run.runId, dispatch, remote);',
  'useRunProgress(!state.paseoRun && state.mode === "mode1" ? currentFlow : null, state.run.runId, dispatch, remote);',
);
module = replaceOnce(
  module,
  'if (state.mode !== "mode1") return;\n\t\t\t\tif (!currentFlow) return;',
  'if (state.paseoRun || state.mode !== "mode1" || !currentFlow) return;',
);
module = replaceOnce(
  module,
  "runStatus: badge?.currentSnapshot ?? badge?.active?.status ?? null",
  "runStatus: isRunDocument(item, state.paseoRunTarget) ? state.paseoRunTarget.snapshot.status : badge?.currentSnapshot ?? badge?.active?.status ?? null",
);
module = replaceOnce(
  module,
  "documentKey: `${state.currentKind}:${state.currentId}`,",
  "documentKey: `${state.currentKind}:${state.currentId}`, readOnly: Boolean(state.paseoRun), runPreview: Boolean(state.paseoRun),",
);
module = replaceOnce(
  module,
  "if (previewRequest) explicitPreview.current = true;",
  `if (previewRequest || initialTemplateId || instanceRun) explicitPreview.current = true;
  react.useEffect(() => {
    if (instanceRun) dispatch({ type: "PASEO_OPEN_RUN", value: instanceRun });
  }, [instanceRun, dispatch]);
  const openedTemplate = react.useRef(null);
  react.useEffect(() => {
    if (!initialTemplateId || openedTemplate.current === initialTemplateId) return;
    const target = state.flowTemplates.find(item => item.id === initialTemplateId);
    if (target) {
      openedTemplate.current = initialTemplateId;
      dispatch({ type: "SET_LIB_TAB", tab: "workflow" });
      flowTemplates.openFlowTemplate(target);
    }
  }, [initialTemplateId, state.flowTemplates, flowTemplates.openFlowTemplate]);`,
);
module = replaceOnce(
  module,
  '"data-wf-mobile-pane": mobilePane,',
  '"data-wf-mobile-pane": mobilePane, "data-panel-layout": state.panels.mode,',
);
module = replaceSection(
  module,
  'value: channel === "flow" ? "flow" : "data",',
  '\n\t\t\t\t\t})\n\t\t\t\t}),\n\t\t\t\tchannel === "flow"',
  `value:channel, onChange:event=>onPatch({channel:event.target.value}),
    children:[["flow",copy.lineTypeFlow],["ctx",copy.lineTypeContext],["db",copy.lineTypeDatabase]].map(([value,label])=>
      react.default.createElement("option",{key:value,value,disabled:availableChannels && !availableChannels.includes(value)},label))`,
);
const teamCanvas = module.match(
  /children: state\.libTab === "team" \? \[.*?\(TeamManager,.*\] : \[/,
)?.[0];
if (!teamCanvas) throw new Error("Cannot locate the team management panel");
module = replaceOnce(
  module,
  teamCanvas,
  `children: state.libTab === "team" ? [react.default.createElement(PaseoTeamPage, {
    copy: t, graphCopy: canvasCopy, Preview: TeamFlowPreview, remote, toast,
    workspaceId: getWorkspaceId(), sessionId, openAgent: props.nativeRemote?.openAgent,
  })] : [`,
);
module = replaceSection(
  module,
  "function TeamFlowPreview({",
  "function TeamSessionList({",
  `function lineageArrowStyle(generation) {
    if (!generation) return undefined;
    const hue = [212, 333, 175, 30, 258, 82][generation - 1] ?? (212 + generation * 137.508) % 360;
    return {
      "--paseo-lineage-light": "hsl(" + hue + " 58% 37%)",
      "--paseo-lineage-dark": "hsl(" + hue + " 72% 73%)",
    };
  }
  function lineageGenerations(edges) {
    return [...new Set(edges.map(edge => edge.lineageGeneration).filter(Boolean))].sort((a, b) => a - b);
  }
  function TeamFlowPreview({ flow, copy, lineage, selectedNode, onNodeSelect, onOpenSubgraph }) {
    const h = react.default.createElement;
    const { nodes, edges } = react.useMemo(() => {
      const canvas = flowToCanvas(flow);
      const generations = new Map(flow.lines
        .filter(line => line.lineageGeneration)
        .map(line => [line.id, line.lineageGeneration]));
      const nodes = canvas.nodes.map(node => ({ ...node, data: { ...node.data, rolePreview: true } }));
      return {nodes, edges: generations.size
        ? canvas.edges.map(edge => ({ ...edge, lineageGeneration: generations.get(edge.id) }))
        : canvas.edges};
    }, [flow]);
    return h("div", { className: "wf-team-flow-canvas", onClickCapture: (event) => {
      const node = event.target.closest?.("[data-wf-node-id]");
      if (node && event.currentTarget.contains(node)) onNodeSelect(node.getAttribute("data-wf-node-id"));
    } }, h(GraphCanvas, {
      documentKey: flow.id, nodes, edges, copy, selectedNode, mode: flow.mode ?? "mode1",
      lineageLegend: lineage ? lineageGenerations(edges).map(generation =>
        ["is-lineage-" + generation, copy.teamGeneration.replace("{n}", generation), generation]) : undefined,
      runStatusByNode: {}, highlightedNodeIds: [], readOnly: true,
      onInit: () => {}, onNodeSelect, onEdgeSelect: () => {}, onPaneClick: () => {},
      onOpenSubgraph,
      fitLabel: copy.fitView, zoomInLabel: copy.zoomIn, zoomOutLabel: copy.zoomOut,
      emptyHint: copy.emptyHint, workflowCaption: flow.name,
    }));
  }
  `,
);
module = replaceOnce(
  module,
  'const channel = lineType.startsWith("is-") ? lineType.slice(3) : "";',
  `const generation = edge.lineageGeneration;
  const channel = generation ? "lineage-" + generation : lineType.startsWith("is-") ? lineType.slice(3) : "";`,
);
module = replaceOnce(
  module,
  "d: displayPath,\n\t\t\t\t\t\t\t\tmarkerEnd",
  'd: displayPath, "data-lineage-generation": generation, "data-lineage-palette": generation, style: lineageArrowStyle(generation), markerEnd',
);
module = replaceOnce(
  module,
  'children: label || (channel === "ctx" ? copy.lineTypeContext : channel === "db" ? copy.lineTypeDatabase : copy.lineTypeFlow)',
  'children: generation ? copy.teamGeneration.replace("{n}", generation) : label || (channel === "ctx" ? copy.lineTypeContext : channel === "db" ? copy.lineTypeDatabase : copy.lineTypeFlow)',
);
module = replaceOnce(
  module,
  '"content"\n\t\t\t\t\t].map((channel)',
  '"content"\n\t\t\t\t\t].map(channel => [channel, undefined]).concat(lineageGenerations(edges)\n\t\t\t\t\t\t.map(generation => ["lineage-" + generation, generation])).map(([channel, generation])',
);
module = replaceOnce(
  module,
  "className: `wf-arrow-head is-${channel}`",
  'className: `wf-arrow-head is-${channel}`, "data-lineage-palette": generation, style: lineageArrowStyle(generation)',
);
module = replaceOnce(
  module,
  '"aria-label": String(copy.graphLegend),\n\t\t\t\t\t\tchildren: [',
  `"aria-label": String(props.lineageLegend ? copy.teamLineageLegend : copy.graphLegend),
    style: props.lineageLegend?.length === 0 ? { display: "none" } : undefined,
    children: (props.lineageLegend ?? [`,
);
module = replaceOnce(
  module,
  '].map(([kind, label]) => /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("span", { children: [/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("svg", {\n\t\t\t\t\t\t\tviewBox: "0 0 36 12",',
  ']).map(([kind, label, generation]) => /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("span", { children: [/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("svg", {\n\t\t\t\t\t\t\tviewBox: "0 0 36 12", "data-lineage-palette": generation, style: lineageArrowStyle(generation),',
);
module = module.replaceAll(
  /libTab === "team" \? [^\n]*\(TeamSessionList,[^\n]*\) : null,/g,
  `libTab === "team" ? react.default.createElement(ConversationDirectory, {
    copy: t, conversations: getConversations(), sessionId: props.selectedConversation,
    chooseConversation: props.onChooseConversation, query: libSearch,
  }) : null,`,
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
module = replaceOnce(
  module,
  'libTab: "workflow",',
  'libTab: frameStorage.getItem("visual-workflow:team-tab") === "team" ? "team" : "workflow",',
);
module = replaceOnce(
  module,
  'className: `wf-lib-tab${libTab === def.key ? " is-active" : ""}`,',
  '"aria-selected": libTab === def.key, className: `wf-lib-tab${libTab === def.key ? " is-active" : ""}`,',
);
module = replaceOnce(
  module,
  'className: `wf-bottombar__tag${libTab === def.key ? " is-active" : ""}`,',
  '"aria-selected": libTab === def.key, className: `wf-bottombar__tag${libTab === def.key ? " is-active" : ""}`,',
);
module = replaceOnce(
  module,
  "const isActive = (kind, id) => libSelection?.kind === kind && libSelection?.id === id;",
  `const isOpenWorkflow = (kind, id) => {
    const documentKind = { workflow: "workflow", workflowTemplate: "flowTemplate", flowAsset: "flowAsset" }[kind];
    return documentKind !== undefined && input.currentDocumentKind === documentKind && input.currentDocumentId === id;
  };`,
);
module = replaceOnce(
  module,
  "active: isActive(kind, id),",
  `open: isOpenWorkflow(kind, id),
   active: !["workflow", "workflowTemplate", "flowAsset"].includes(kind) &&
     libSelection?.kind === kind && libSelection?.id === id,`,
);
module = replaceSection(
  module,
  'case "FLOW_TEMPLATES_LOADED":',
  'case "FLOW_TEMPLATE_ADDED":',
  `case "FLOW_TEMPLATES_LOADED":
   case "FLOW_TEMPLATES_SYNCED": {
     const local = state.dirty && state.currentKind === "flowTemplate"
       ? state.flowTemplates.find(item => item.id === state.currentId)
       : null;
     const ids = new Set(action.items.map(item => item.id));
     const drafts = state.flowTemplates.filter(item =>
       !ids.has(item.id) && (item._draft === true || item === local));
     return { ...state, flowTemplates: [...drafts, ...action.items.map(item => {
       if (item.id !== local?.id) return item;
       // Polling keeps the edited revision. The explicit refresh after a conflict picks up the
       // latest revision for retry without replacing the user's edited title or description.
       return action.type === "FLOW_TEMPLATES_SYNCED" ? local :
         { ...item, name: local.name, description: local.description };
     })] };
   }
   `,
);
for (const cardPrefix of ['wf-docitem${section.key === "flowTemplates"', "wf-hcard${item.active"]) {
  module = replaceOnce(
    module,
    "className: `" + cardPrefix,
    '"aria-current": item.open ? "true" : undefined, className: `' + cardPrefix,
  );
}
module = replaceOnce(
  module,
  "className: `wf-toast is-${item.kind}`,",
  'role: item.kind === "error" ? "alert" : "status", className: `wf-toast is-${item.kind}`,',
);
module = module.replaceAll('notify("info", t.toastDeleted)', 'notify("success", t.toastDeleted)');
module = replaceSection(
  module,
  "// src/client/hooks/useUnsavedGuard.ts",
  "// src/client/hooks/useRunControl.ts",
  "",
);
module = replaceOnce(
  module,
  "const guard = useUnsavedGuard(state, dispatch);",
  "const guard = useCanvasSaveGuard(state, dispatch, toastError);",
);
module = replaceOnce(
  module,
  'case "CONFIRM_SET": return {',
  'case "CONFIRM_CLOSE": return state.confirm === action.confirm ? { ...state, confirm: null } : state;\ncase "CONFIRM_SET": return {',
);
module = replaceOnce(
  module,
  "function ConfirmDialog({ confirm, copy, onClose, onSaveAndProceed, onDiscardAndProceed, onResolveImport })",
  "function ConfirmDialog({ confirm, copy, saving, canStopWaiting, saveFailed, onClose, onSaveAndProceed, onDiscardAndProceed, onResolveImport })",
);
module = replaceOnce(
  module,
  "onClick: onSaveAndProceed,\n\t\t\t\t\tchildren: copy.unsavedSave",
  'onClick: onSaveAndProceed, disabled: saving, "aria-busy": saving,\nchildren: saving ? copy.canvasSaving : copy.unsavedSave',
);
module = replaceOnce(
  module,
  "onClick: onDiscardAndProceed,",
  "onClick: onDiscardAndProceed, disabled: saving,",
);
module = replaceOnce(
  module,
  'children: copy.unsavedCancel\n\t\t\t\t}, "cancel")\n\t\t\t] : confirm.kind === "importConflict"',
  'children: saving && canStopWaiting ? copy.canvasKeepDraft : copy.unsavedCancel, disabled: saving && !canStopWaiting\n}, "cancel")\n] : confirm.kind === "importConflict"',
);
module = replaceOnce(
  module,
  'confirm.kind === "workspacePicker" ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {',
  `saveFailed ? react.default.createElement("p", { role: "alert", className: "paseo-validation" }, copy.canvasSaveFailed) : null,
   confirm.kind === "workspacePicker" ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {`,
);
module = replaceOnce(
  module,
  'onClose: () => dispatch({\n\t\t\t\t\t\t\ttype: "CONFIRM_SET",\n\t\t\t\t\t\t\tconfirm: null\n\t\t\t\t\t\t}),\n\t\t\t\t\t\tonSaveAndProceed:',
  "onClose: guard.cancel, saving: guard.saving, canStopWaiting: guard.canStopWaiting, saveFailed: guard.failed,\nonSaveAndProceed:",
);
module = replaceOnce(
  module,
  "guard.saveAndProceed((onSaved) => editor.saveCanvasDocument({ onSaved }));",
  "guard.saveAndProceed((onSaved, signal) => editor.saveCanvasDocument({ onSaved, signal }));",
);
module = replaceOnce(
  module,
  "const loadFlowTemplates = (0, react.useCallback)(async () => {",
  "const loadFlowTemplates = (0, react.useCallback)(async (options) => {",
);
module = replaceOnce(
  module,
  "const items = await remote.call(EP_LIST_FLOW_TEMPLATES);",
  "const items = await remote.call(EP_LIST_FLOW_TEMPLATES, undefined, options);\noptions?.signal?.throwIfAborted();",
);
module = replaceOnce(
  module,
  "const saveFlowTemplate = (0, react.useCallback)(async (template, nodes, edges) => {",
  "const saveFlowTemplate = (0, react.useCallback)(async (template, nodes, edges, signal) => {",
);
module = replaceOnce(
  module,
  "const saved = await remote.call(EP_PUT_FLOW_TEMPLATE, { template: serialized });",
  "const saved = await remote.call(EP_PUT_FLOW_TEMPLATE, { template: serialized }, { signal, timeoutMs: templateSaveTimeout });\nsignal?.throwIfAborted();",
);
module = replaceOnce(
  module,
  "const saved = await flowTemplates.saveFlowTemplate(template, nodes, edges);",
  "const saved = await flowTemplates.saveFlowTemplate(template, nodes, edges, options?.signal);",
);
module = replaceOnce(
  module,
  "\n\t\t\t\t\t\tawait handleSaveFailure(error, flowTemplates.loadFlowTemplates);",
  `\n   if (options?.signal?.aborted) return null;
   await handleSaveFailure(error, () => flowTemplates.loadFlowTemplates({
     signal: options?.signal, timeoutMs: templateSaveTimeout,
   }), options?.signal);`,
);
module = replaceOnce(
  module,
  "const handleSaveFailure = (0, react.useCallback)(async (error, reload) => {",
  "const handleSaveFailure = (0, react.useCallback)(async (error, reload, signal) => {",
);
module = replaceOnce(
  module,
  'notify("error", t.revisionConflictRetry);',
  'if (!signal?.aborted) notify("error", t.revisionConflictRetry);',
);
module = replaceOnce(
  module,
  'if (state.currentKind === "workflow" || state.currentKind === "service" || state.currentKind === "flowTemplate") return await saveCanvas({ onSaved });\n\t\t\t\tif (state.currentKind !== "flowAsset") return null;\n\t\t\t\tconst detail = state.assetDoc;',
  `if (currentFlowOf(state) || currentServiceOf(state) || currentFlowTemplateOf(state))
     return await saveCanvas({ onSaved, signal: options?.signal });
   const detail = currentFlowAssetOf(state);`,
);
module = replaceOnce(
  module,
  'const selectWorkflow = (0, react.useCallback)((id) => {\n\t\t\t\tif (state.mode === "mode1")',
  `const selectWorkflow = (0, react.useCallback)((id) => {
     if (state.currentId === id && state.currentKind === (state.mode === "mode1" ? "workflow" : "service")) return;
     if (state.mode === "mode1")`,
);
module = replaceOnce(
  module,
  "openServiceById,\n\t\t\t\tstate.mode\n\t\t\t]);",
  "openServiceById, state.mode, state.currentId, state.currentKind\n]);",
);
module = replaceOnce(
  module,
  "guard.guard(() => openFlowTemplateById(id));\n\t\t\t}, [guard, openFlowTemplateById]);",
  `if (state.currentKind === "flowTemplate" && state.currentId === id) return;
   guard.guard(() => openFlowTemplateById(id));
   }, [guard, openFlowTemplateById, state.currentKind, state.currentId]);`,
);
module = replaceOnce(
  module,
  "isInstanceSource ? doc.createInstanceFromCanvas() : doc.saveCanvas();",
  "isInstanceSource ? doc.createInstanceFromCanvas() : editor.saveCanvasDocument();",
);
module = replaceOnce(
  module,
  'onSetTab: (tab) => dispatch({\n\t\t\t\t\ttype: "SET_LIB_TAB",\n\t\t\t\t\ttab\n\t\t\t\t}),',
  `onSetTab: (tab) => {
    frameStorage.setItem("visual-workflow:team-tab", tab === "team" ? "team" : "workflow");
    dispatch({ type: "SET_LIB_TAB", tab });
  },`,
);
module = module.replaceAll(
  "...libraryProps,",
  `...libraryProps, currentDocumentId: state.currentId, currentDocumentKind: state.currentKind,
  selectedConversation: sessionId, onChooseConversation: id => {
    chooseConversation(id);
    setMobilePane("canvas");
  },`,
);
module = replaceOnce(
  module,
  "const [subgraphEditorId, setSubgraphEditorId] = (0, react.useState)(null);",
  `const [subgraphEditorId, setSubgraphEditorId] = (0, react.useState)(null);
   const [roleWorkflowId, setRoleWorkflowId] = (0, react.useState)(null);
   const roleWorkflowField = node => {
     if (node.kind === "agent" || node.kind === "parent") return "roleWorkflow";
     if (node.kind === "group" && node.data.dynamic === true) return "memberRoleWorkflow";
   };
   const roleWorkflowNode = state.canvas.nodes.find(node => node.id === roleWorkflowId && roleWorkflowField(node));
   const roleWorkflowSnapshot = state.run.snapshot?.flowId === state.currentId ? state.run.snapshot : null;
   const openRoleOrSubgraph = id => {
     const target = state.canvas.nodes.find(node => node.id === id);
     if (target && roleWorkflowField(target)) setRoleWorkflowId(id);
     else setSubgraphEditorId(id);
   };`,
);
module = replaceOnce(
  module,
  "onOpenSubgraph: setSubgraphEditorId,",
  "onOpenSubgraph: openRoleOrSubgraph,",
);
module = replaceOnce(
  module,
  'kind === "subgraph" && onOpenSubgraph ?',
  '(kind === "subgraph" || ((kind === "agent" || kind === "parent") && (!node.data.rolePreview || node.data.roleWorkflow))) && onOpenSubgraph ?',
);
module = replaceOnce(
  module,
  "onMemberSelect, onResizeStart }) {",
  "onMemberSelect, onResizeStart, onOpenSubgraph }) {",
);
module = replaceOnce(
  module,
  "onMemberSelect: selectMember,",
  "onMemberSelect: selectMember, onOpenSubgraph,",
);
module = replaceOnce(
  module,
  '(0, react_jsx_runtime.jsx)("span", { children: String(copy.nodeKinds.group) }),',
  `(0, react_jsx_runtime.jsx)("span", { children: String(copy.nodeKinds.group) }),
    node.data.dynamic === true && !node.data.rolePreview && onOpenSubgraph
      ? react.default.createElement("button", {
        type: "button", className: "wf-node__subgraph-open",
        "aria-label": roleWords(copy)("成员流程子图", "Member workflow subgraph"),
        onPointerDown: event => event.stopPropagation(),
        onClick: event => { event.stopPropagation(); onOpenSubgraph(node.id); },
      }, roleWords(copy)("成员流程", "Member flow"))
      : null,`,
);
module = replaceOnce(
  module,
  "title: String(copy.subgraphOpen),",
  'title: kind === "subgraph" ? String(copy.subgraphOpen) : roleWords(copy)("工作流程子图", "Role subgraph"),',
);
module = replaceOnce(
  module,
  "children: String(copy.subgraphOpen)",
  'children: kind === "subgraph" ? String(copy.subgraphOpen) : roleWords(copy)("工作流程子图", "Role subgraph")',
);
module = replaceOnce(
  module,
  'className: "wf-root",\n\t\t\t\t"data-wf-mobile-pane": mobilePane, "data-panel-layout": state.panels.mode,\n\t\t\t\tchildren: [',
  `className: "wf-root", "data-wf-mobile-pane": mobilePane, "data-panel-layout": state.panels.mode, "data-paseo-run-instance": state.paseoRun?.id, "data-paseo-flow-instance": state.paseoRun?.flowId,
   children: [
     roleWorkflowNode ? react.default.createElement(RoleWorkflowEditor, {
       key: state.currentId + ":" + roleWorkflowNode.id,
       role: roleWorkflowNode.kind === "group"
         ? {...roleWorkflowNode, data: {...roleWorkflowNode.data, roleWorkflow: roleWorkflowNode.data.memberRoleWorkflow}}
         : roleWorkflowNode,
       copy: canvasCopy, workflowName: currentFlow?.name ?? currentFlowTemplateOf(state)?.name ?? state.run.snapshot?.flowName,
       roleRun: roleWorkflowSnapshot?.nodes?.find(item => item.nodeId === roleWorkflowNode.id)?.roleWork,
       runStatus: roleWorkflowSnapshot?.requiresPermission ? "permission" : roleWorkflowSnapshot?.status,
       readOnly: Boolean(roleWorkflowSnapshot) || lockedNodeIds.has(roleWorkflowNode.id),
       onClose: () => setRoleWorkflowId(null),
       onApply: roleWorkflow => {
         dispatch({type:"GRAPH_REPLACED", nodes:state.canvas.nodes.map(node => {
           if (node.id !== roleWorkflowNode.id) return node;
           const data = {...node.data};
           const field = roleWorkflowField(node);
           if (roleWorkflow) data[field] = roleWorkflow;
           else delete data[field];
           return {...node, data};
         }), edges:state.canvas.edges, dirty:true});
         setRoleWorkflowId(null);
         toast("success", roleWords(canvasCopy)("已应用到团队草稿", "Applied to the team draft"));
       },
     }) : null,`,
);
module = module.replaceAll("modeMenuOpen, setModeMenuOpen, ", "");
module = module.replaceAll('("select", {', "(PaseoSelect, {");
module = replaceOnce(
  module,
  'children: /* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", { children: def.label })',
  "onKeyDown: (event) => cycleLibrary(event, def.key, model.tabs, onSetTab), children: react.default.createElement(ToolLabel, {name:def.key,label:def.label})",
);
module = replaceSection(
  module,
  "title: t.flowInstances,",
  "cards: (workflows ?? [])",
  'title:t.flowInstances, plus:false, emptyText: searching ? roleWords(t)("没有匹配的实例。", "No matching instances.") : roleWords(t)("选择下方模板，创建运行实例。","Choose a template below to create an instance."),',
);
module = replaceOnce(
  module,
  'onClick: section.key === "flowTemplates" && batchExportActive ? () => toggleTemplateSelection(item.id) : void 0,',
  'title: item.name, onClick: section.key === "flowTemplates" && batchExportActive ? () => toggleTemplateSelection(item.id) : (event) => { if (event.detail === 0 && event.target === event.currentTarget) item.payload.onClick?.(); },',
);
module = replaceOnce(
  module,
  "children: item.icon",
  "children: react.default.createElement(WorkbenchIcon,{name:section.key})",
);
module = replaceOnce(
  module,
  'children: NODE_KIND_ICONS[kind] ?? "●"',
  "children: react.default.createElement(WorkbenchIcon,{name:kind})",
);
module = replaceOnce(
  module,
  "children: NODE_KIND_ICONS.proxy",
  'children: react.default.createElement(WorkbenchIcon,{name:"proxy"})',
);
module = replaceOnce(
  module,
  "children: String(copy.nodeKinds[labelKind] ?? labelKind)",
  "children: react.default.createElement(ToolLabel,{name:labelKind,label:String(copy.nodeKinds[labelKind] ?? labelKind)})",
);
const toolbarStart = module.indexOf("if (props.teamControls) return");
const toolbarEnd = module.indexOf("// src/client/components/modal/Modal.tsx", toolbarStart);
if (toolbarStart < 0 || toolbarEnd < 0) throw new Error("Cannot find the workflow toolbar");
let toolbar = module.slice(toolbarStart, toolbarEnd);
for (const [name, expression] of [
  ["undo", '"↶"'],
  ["redo", '"↷"'],
  ["clear", "t.clear"],
  ["tidy", "t.tidy"],
  ["route", "t.autoRoute"],
  ["save", "saveLabel"],
  ["start", "isMode2 ? t.startService : canContinue ? t.continueRun : t.run"],
  ["end", "stopping ? t.stoppingRun : t.stop"],
  ["history", "t.history"],
]) {
  const button =
    name === "undo" || name === "redo"
      ? 'react.default.createElement(WorkbenchIcon,{name:"' + name + '"})'
      : 'react.default.createElement(ToolLabel,{name:"' + name + '",label:' + expression + "})";
  const caption = ["save", "start", "end", "history"].includes(name)
    ? "title: " + expression + ", "
    : "";
  toolbar = replaceOnce(toolbar, "children: " + expression, caption + "children: " + button);
}
toolbar = replaceOnce(
  toolbar,
  "onClick: onEditWorkingDirectory,",
  "title:t.sessionWorkingDirectory, onClick: onEditWorkingDirectory,",
);
module = module.slice(0, toolbarStart) + toolbar + module.slice(toolbarEnd);
const entry =
  'import { WorkbenchIcon, ToolLabel, cycleLibrary } from "./studio-icons.jsx";\n' +
  'import { chooseConversation, download, frameStorage, publishEditorDirty, getConversations, getWorkspaceId, hasWorkspaceFilePicker, install, pickResourceFiles, readSubagentLimits } from "./frame.mjs";\nimport { PaseoSelect } from "./studio-select.mjs";\nimport { ConversationDirectory, PanelToggle, PaseoTeamPage } from "./studio-team.mjs";\nimport { InspectorFields, canvasPortIssues, resolveRoleNode } from "./studio-inspector.jsx";\nimport { RoleWorkflowEditor, roleWords } from "./studio-role-workflow.jsx";\nimport { RoleProviderOptions } from "./studio-role-provider-options.mjs";';
module = replaceOnce(
  module,
  "function useCanvasViewport(nodes, onInit) {",
  "function useCanvasViewport(nodes, onInit, fitEntireGraph) {\nconst minZoom = (0, react.useRef)(GRAPH_MIN_ZOOM);",
);
module = replaceOnce(
  module,
  "useCanvasViewport(nodes, onInit);",
  "useCanvasViewport(nodes, onInit, props.runPreview);",
);
module = replaceOnce(
  module,
  "const zoom = clamp(Math.min((rect.width - padding * 2) / Math.max(1, maxX - minX), (rect.height - padding * 2) / Math.max(1, maxY - minY)), GRAPH_MIN_ZOOM, 1.15);",
  `if (fitEntireGraph) {
      for (const edge of root.querySelectorAll(".wf-graph__edges > g[data-edge-id]")) {
        const bounds = edge.getBBox();
        minX = Math.min(minX, bounds.x);
        minY = Math.min(minY, bounds.y);
        maxX = Math.max(maxX, bounds.x + bounds.width);
        maxY = Math.max(maxY, bounds.y + bounds.height);
      }
    }
    const fit = Math.min(Math.max(1, rect.width - padding * 2) / Math.max(1, maxX - minX), Math.max(1, rect.height - padding * 2) / Math.max(1, maxY - minY));
    minZoom.current = fitEntireGraph ? Math.min(fit, GRAPH_MIN_ZOOM) : GRAPH_MIN_ZOOM;
    const zoom = clamp(fit, minZoom.current, 1.15);`,
);
module = replaceOnce(
  module,
  "}, [nodes, updateViewport]);",
  "}, [nodes, updateViewport, fitEntireGraph]);",
);
module = replaceOnce(
  module,
  "const zoomBy = (0, react.useCallback)((factor) => {",
  `const focusNode = (0, react.useCallback)((id) => {
      const root = rootRef.current;
      const node = root?.querySelector('[data-wf-node-id="' + CSS.escape(id) + '"]');
      if (!node) return false;
      const view = root.getBoundingClientRect();
      const box = node.getBoundingClientRect();
      if (!view.width || !view.height || !box.width || !box.height) return false;
      updateViewport((current) => ({
        ...current,
        x: current.x + view.left + view.width / 2 - box.left - box.width / 2,
        y: current.y + view.top + view.height / 2 - box.top - box.height / 2,
      }));
      return true;
    }, [updateViewport]);
    const zoomBy = (0, react.useCallback)((factor) => {`,
);
module = replaceOnce(module, "onInit({", "onInit({ focusNode,");
module = module.replaceAll(
  "clamp(current.zoom * factor, GRAPH_MIN_ZOOM, GRAPH_MAX_ZOOM)",
  "clamp(current.zoom * factor, minZoom.current, GRAPH_MAX_ZOOM)",
);
module = replaceOnce(
  module,
  "\t\t\t\tsetPanning({\n\t\t\t\t\tstartX: event.clientX,",
  `    if (fitEntireGraph) event.currentTarget.setPointerCapture?.(event.pointerId);
      setPanning({
        startX: event.clientX,`,
);
module = replaceOnce(
  module,
  'const onUp = () => setPanning(null);\n\t\t\t\twindow.addEventListener("pointermove", onMove);',
  `const onUp = () => setPanning(null);
    window.addEventListener("pointercancel", onUp);
    window.addEventListener("blur", onUp);
    window.addEventListener("pointermove", onMove);`,
);
module = replaceOnce(
  module,
  'window.removeEventListener("pointerup", onUp);\n\t\t\t\t};\n\t\t\t}, [panning, updateViewport]);',
  `window.removeEventListener("pointerup", onUp);
    window.removeEventListener("pointercancel", onUp);
    window.removeEventListener("blur", onUp);
    };
    }, [panning, updateViewport]);`,
);
module = replaceOnce(
  module,
  "originY: viewportRef.current.y\n\t\t\t\t});\n\t\t\t}, []);",
  "originY: viewportRef.current.y\n});\n}, [fitEntireGraph]);",
);
module = module.replaceAll(
  '"data-wf-node-id": node.id,\n\t\t\t\tstyle:',
  `"data-wf-node-id": node.id,
        ...(selectPreviewNode ? {
          role: node.kind === "group" ? "group" : "button",
          tabIndex: 0,
          title: previewLabel,
          "aria-pressed": node.kind === "group" ? undefined : selected,
          "aria-label": previewLabel,
          "data-run-status": previewStatus,
          onClick: (event) => {
            if (event.target.closest?.("[data-wf-node-id]") === event.currentTarget &&
                !event.target.closest?.("button, .wf-graph__handle")) selectPreviewNode(node.id);
          },
          onKeyDown: (event) => {
            if (event.target === event.currentTarget && (event.key === "Enter" || event.key === " ")) {
              event.preventDefault();
              selectPreviewNode(node.id);
            }
          },
        } : {}),
        style:`,
);
module = replaceOnce(
  module,
  "onHandlePointerDown, onOpenSubgraph })",
  "onHandlePointerDown, onOpenSubgraph, selectPreviewNode, previewLabel, previewStatus })",
);
module = replaceOnce(
  module,
  "onMemberSelect, onResizeStart, onOpenSubgraph })",
  "onMemberSelect, onResizeStart, onOpenSubgraph, selectPreviewNode, previewLabel, previewStatus })",
);
module = replaceOnce(
  module,
  "onResizeStart: beginGroupResize",
  `onResizeStart: beginGroupResize,
        ...previewNodeProps(node)`,
);
module = replaceOnce(
  module,
  'runStatus: node.kind === "agent" || node.kind === "parent" ? runStatusOf(node.id) : null,',
  `runStatus: props.runPreview || node.kind === "agent" || node.kind === "parent" ? runStatusOf(node.id) : null,
        ...previewNodeProps(node),`,
);
module = replaceOnce(
  module,
  "const actionNode = selectedNode ? byId.get(selectedNode) : void 0;",
  `const previewNodeProps = (node) => props.runPreview ? {
      selectPreviewNode: onNodeSelect,
      previewLabel: runStatusOf(node.id)?.label || String(node.data.label || copy.nodeKinds[node.kind] || node.id),
      previewStatus: runStatusOf(node.id)?.status,
    } : {};
    const actionNode = selectedNode ? byId.get(selectedNode) : void 0;`,
);
module = replaceOnce(
  module,
  'const nodeLabel = isStage ? copy.nodeKinds[labelKind] : String(node.data.label ?? "").trim() || String(copy.nodeKinds[displayKind] ?? "");',
  'const nodeLabel = previewLabel || (isStage ? copy.nodeKinds[labelKind] : String(node.data.label ?? "").trim() || String(copy.nodeKinds[displayKind] ?? ""));',
);
module = replaceOnce(
  module,
  "children: String(node.data.label ?? copy.nodeKinds.group)",
  "children: previewLabel || String(node.data.label ?? copy.nodeKinds.group)",
);
module = replaceOnce(module, "title: fitLabel,", 'title: fitLabel, "aria-label": fitLabel,');
module = replaceOnce(
  module,
  "title: zoomInLabel,",
  'title: zoomInLabel, "aria-label": zoomInLabel,',
);
module = replaceOnce(
  module,
  "title: zoomOutLabel,",
  'title: zoomOutLabel, "aria-label": zoomOutLabel,',
);

// The inspector and library use the same confirmation and revision-aware removal.
module = replaceOnce(
  module,
  "onDelete: () => {\n\t\t\t\t\t\t\t\t\t\teditor.deleteEditor();",
  "deleteDisabledReason: deletionBlock(state, t), onDelete: () => { editor.deleteEditor();",
);
module = replaceOnce(
  module,
  "disabled: importBusy,\n\t\t\t\t\tchildren: t.inspectorDelete",
  "disabled: importBusy || Boolean(props.deleteDisabledReason), title: props.deleteDisabledReason, children: t.inspectorDelete",
);
for (const [remove, open] of [
  ["deleteWorkflow", "openFlow"],
  ["deleteFlowTemplate", "openFlowTemplate"],
]) {
  module = replaceSection(
    module,
    "const " + remove + " = (0, react.useCallback)",
    "const " + open + " =",
    "",
  );
  module = module.replaceAll("\n\t\t\t\t" + remove + ",", "");
}
module = replaceSection(
  module,
  "const deleteEditor = (0, react.useCallback)(async () => {",
  'if (editor.source === "template") {',
  `const deleteEditor = (0, react.useCallback)(async () => {
    const editor = state.editor;
    if (!editor) return;
    if (editor.source === "promptAsset") {
      notify("error", t.promptAssetActiveOnly);
      return;
    }
    if (["workflow", "service", "flowTemplate"].includes(editor.source)) {
      const item = editor.source === "workflow" ? currentFlowOf(state)
        : editor.source === "service" ? currentServiceOf(state)
        : state.flowTemplates.find(template => template.id === editor.id);
      if (!item) return;
      if (!deletionBlock(state, t)) requestDeletion(dispatch, editor.source, [item]);
      return;
    }
    `,
);
module = replaceOnce(
  module,
  "/* @__PURE__ */ (0, react_jsx_runtime.jsx)(ConfirmDialog, {",
  `state.confirm?.kind === "deleteDocuments"
    ? react.default.createElement(WorkflowDeleteDialog, { Modal, copy: t, state, remote, dispatch, toast, conversations: getConversations() })
    : react.default.createElement(ConfirmDialog, {`,
);
module = replaceSection(
  module,
  "onDeleteFlowTemplates: (ids) => dispatch({",
  "onSelectFlowAsset: selectFlowAsset,",
  `workspaceId: getWorkspaceId(),
   onDeleteDocuments: (kind, items, onResult) => requestDeletion(dispatch, kind, items, onResult),
   `,
);
module = replaceOnce(
  module,
  "runStatus: isRunDocument(item, state.paseoRunTarget)",
  `revision: item.revision, _draft: item._draft, status: item.status,
   readOnly: isRunDocument(item, state.paseoRunTarget),
   runStatus: isRunDocument(item, state.paseoRunTarget)`,
);
module = replaceOnce(module, "out.set(flow.id, {", "out.set(instanceKey(flow), {");
module = replaceOnce(
  module,
  "instanceRunBadges.get(item.id)",
  "instanceRunBadges.get(instanceKey(item))",
);
module = replaceOnce(
  module,
  "current.snapshot?.flowId === flow.id ? current.snapshot.status : null",
  "current.snapshot?.flowId === flow.id && current.sessionId === flow.sessionId ? current.snapshot.status : null",
);
module = replaceOnce(
  module,
  'card(item.id, "workflow", item.id,',
  'card(instanceKey(item), "workflow", item.id,',
);
module = replaceSection(module, "const [batchExportActive,", "const toggleSection =", "");
module = replaceSection(
  module,
  "const selectedTemplateIdSet =",
  'return /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("aside",',
  "const selection = useDocumentSelection(props, sections);\n",
);
module = replaceSection(
  module,
  'section.key === "flowTemplates" && librarySource === "template" && !batchExportActive ?',
  "section.plus ?",
  `librarySource === "template" ? react.default.createElement(DocumentActions, { section, selection, copy: t }) : null,
   !selection.active(section.key) && `,
);
module = replaceOnce(
  module,
  'role: section.key === "flowTemplates" && batchExportActive ? "checkbox" : void 0,',
  `role: selection.active(section.key) ? "checkbox" : void 0,
   disabled: selection.active(section.key) && !selection.eligible.has(item.key),`,
);
module = module
  .replaceAll(
    'section.key === "flowTemplates" && batchExportActive',
    "selection.active(section.key)",
  )
  .replaceAll(
    'section.key === "flowTemplates" && selectedTemplateIdSet.has(item.id)',
    "selection.active(section.key) && selection.checked.has(item.key)",
  )
  .replaceAll("selectedTemplateIdSet.has(item.id)", "selection.checked.has(item.key)");
module = replaceOnce(module, "toggleTemplateSelection(item.id)", "selection.toggle(item.key)");

module = replaceSection(
  module,
  'if (event.key === "Escape") {\n\t\t\t\t\t\tif (hasConfirm)',
  "const target = event.target;",
  `if (hasConfirm || event.defaultPrevented) return;
   if (event.key === "Escape") {
     selection.clearSelection();
     return;
   }
   `,
);
module = replaceOnce(
  module,
  "const model = buildLibraryModel(props);",
  "const model = buildLibraryModel(props); const selection = useDocumentSelection(props, model.sections);",
);
module = replaceOnce(
  module,
  "}), section.plus ?",
  `}), props.librarySource === "template" ? react.default.createElement(DocumentActions, { section, selection, copy: t }) : null,
    !selection.active(section.key) && section.plus ?`,
);
module = replaceOnce(
  module,
  "onPointerDown: (event) => onBeginDrag(event, item.payload),",
  `role: selection.active(section.key) ? "checkbox" : undefined,
   "aria-checked": selection.active(section.key) ? selection.checked.has(item.key) : undefined,
   disabled: selection.active(section.key) && !selection.eligible.has(item.key),
   onClick: selection.active(section.key) ? () => selection.toggle(item.key) : undefined,
   onPointerDown: selection.active(section.key) ? undefined : (event) => onBeginDrag(event, item.payload),`,
);

const result = await build({
  stdin: {
    contents:
      entry +
      '\nimport { templateSaveTimeout, useCanvasSaveGuard } from "./studio-save.mjs";\n' +
      'import { afterDeletion, deletionBlock, instanceKey, requestDeletion, useDocumentSelection, DocumentActions, WorkflowDeleteDialog } from "./studio-deletion.jsx";\n' +
      'import { useInspectorPanel } from "./studio-inspector-panel.mjs";\n' +
      'import { noVisibleEdges, useCanvasEdgeRoutes } from "./studio-edge-routes.mjs";\n' +
      module,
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
const html = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style id="paseo-workbench-theme">${readFileSync(resolve(here, "frame.css"), "utf8")}\n/* initial-workbench-theme */</style></head><body><main id="workbench"></main><button id="workbench-notice" role="alert" hidden></button><script>${script}</script></body></html>`;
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
