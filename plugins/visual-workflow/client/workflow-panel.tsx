import { useQuery } from "@tanstack/react-query";
import {
  type PluginWorkspacePanelProps,
  useRpc,
  useWorkspaceLayout,
} from "@getpaseo/plugin/client";
import { copyText, Icon, ScrollView, SettingsSelect, TextInput } from "@getpaseo/plugin/client/ui";
import { useCallback, useMemo, useState } from "react";
import { Pressable, Text, View } from "react-native";
import { useLabels } from "./labels.js";
import { WorkflowProgress } from "./workflow-progress.js";
import { portIssues } from "../shared/port-model.js";
import type { WorkflowTarget } from "../shared/progress.js";
import { WorkflowAction, type WorkflowActionTone } from "./workflow-action.js";
import { useWorkflowModels } from "./workflow-settings.js";
import {
  handles,
  kinds,
  node as nodeSchema,
  template as templateSchema,
  type Graph,
  type Node,
  type Run,
  type Template,
  workflowControl,
  workflowDelete,
  workflowImport,
  workflowList,
  workflowNew,
  workflowRead,
  workflowRun,
  workflowSave,
  workflowStart,
} from "../shared/workflows.js";

const row = { flexDirection: "row", flexWrap: "wrap", gap: 8 } as const;
const nodeWidth = 144;
const nodeHeight = 58;
type Theme = PluginWorkspacePanelProps["theme"];

function Canvas({
  graph,
  theme,
  selected,
  select,
  run,
}: {
  graph: Graph;
  theme: Theme;
  selected?: string;
  select: (id: string) => void;
  run?: Run;
}) {
  const tr = useLabels();
  if (!graph.nodes.length) return null;
  const scale = 0.75;
  const offsetX = Math.min(...graph.nodes.map((node) => node.position.x));
  const offsetY = Math.min(...graph.nodes.map((node) => node.position.y));
  const points = new Map(
    graph.nodes.map((node) => [
      node.id,
      {
        x: Math.min(12000, (node.position.x - offsetX) * scale) + 20,
        y: Math.min(12000, (node.position.y - offsetY) * scale) + 30,
      },
    ]),
  );
  const width = Math.max(...[...points.values()].map((point) => point.x)) + nodeWidth + 24;
  const height = Math.max(...[...points.values()].map((point) => point.y)) + nodeHeight + 24;
  const muted = theme.colors.foregroundMuted;
  const color = theme.colors.foreground;
  return (
    <View
      style={{ height: Math.min(420, height), minHeight: 160, borderWidth: 1, borderColor: muted }}
    >
      <ScrollView nestedScrollEnabled>
        <ScrollView horizontal nestedScrollEnabled>
          <View style={{ width, height }}>
            {graph.lines.map((edge) => {
              const from = points.get(edge.source),
                to = points.get(edge.target);
              if (!from || !to) return null;
              const startX = from.x + nodeWidth,
                startY = from.y + nodeHeight / 2;
              const endX = to.x,
                endY = to.y + nodeHeight / 2;
              const dx = endX - startX,
                dy = endY - startY;
              const distance = Math.hypot(dx, dy);
              const angle = Math.atan2(dy, dx);
              const lineColor = run?.links[edge.id] === true ? color : muted;
              return (
                <View
                  key={edge.id}
                  pointerEvents="none"
                  style={{ position: "absolute", left: 0, top: 0, width, height }}
                >
                  <View
                    style={{
                      position: "absolute",
                      left: (startX + endX - distance) / 2,
                      top: (startY + endY) / 2,
                      width: distance,
                      borderTopWidth: 1.5,
                      borderStyle: edge.sourceHandle === "flow-out" ? "solid" : "dashed",
                      borderColor: lineColor,
                      transform: [{ rotate: `${angle}rad` }],
                    }}
                  />
                  <View
                    style={{
                      position: "absolute",
                      left: endX - 12,
                      top: endY - 8,
                      transform: [{ rotate: `${angle}rad` }],
                    }}
                  >
                    <Icon name="ChevronRight" color={lineColor} size={16} />
                  </View>
                  {edge.condition ? (
                    <Text
                      style={{
                        position: "absolute",
                        left: (startX + endX) / 2 - 12,
                        top: (startY + endY) / 2 - 21,
                        color,
                      }}
                    >
                      {edge.condition.type}
                    </Text>
                  ) : null}
                </View>
              );
            })}
            {graph.nodes.map((node) => {
              const point = points.get(node.id)!;
              return (
                <Pressable
                  key={node.id}
                  accessibilityRole="button"
                  onPress={() => select(node.id)}
                  style={{
                    position: "absolute",
                    left: point.x,
                    top: point.y,
                    width: nodeWidth,
                    height: nodeHeight,
                    borderColor: selected === node.id ? color : muted,
                    borderWidth: selected === node.id ? 2 : 1,
                    backgroundColor: theme.colors.surface1,
                    borderRadius: 6,
                    justifyContent: "center",
                    paddingHorizontal: 8,
                  }}
                >
                  <Text numberOfLines={1} style={{ fontWeight: "600", color }}>
                    {String(node.data.label ?? node.id)}
                  </Text>
                  <Text numberOfLines={1} style={{ color: muted }}>
                    {tr(run?.steps[node.id]?.status ?? node.kind)}
                  </Text>
                </Pressable>
              );
            })}
          </View>
        </ScrollView>
      </ScrollView>
    </View>
  );
}

export function WorkflowPanel({
  host,
  theme,
  workspaceId,
  layout,
  tab,
  params,
  openScreen,
}: PluginWorkspacePanelProps<WorkflowTarget>) {
  const workspaceLayout = useWorkspaceLayout(workspaceId);
  const openRuns = useCallback(
    (runId?: string) =>
      openScreen({ screenId: "runs", params: { workspaceId, ...(runId ? { runId } : {}) } }),
    [openScreen, workspaceId],
  );
  return (
    <WorkflowContent
      key={JSON.stringify([workspaceId, params.runId, params.templateId, params.sessionId])}
      target={params}
      openRuns={openRuns}
      theme={theme}
      hostId={host.id}
      workspaceId={workspaceId}
      layout={layout}
      setModified={tab.setModified}
      openAgent={(agentId) => workspaceLayout.open({ panelId: "paseo/agent", params: { agentId } })}
      openTeam={(agentId) => workspaceLayout.open({ panelId: "team", params: { agentId } })}
    />
  );
}

type WorkflowContentProps = Pick<PluginWorkspacePanelProps, "theme" | "workspaceId" | "layout"> & {
  hostId: string;
  target?: WorkflowTarget;
  showWorkspace?: (target: { workspaceId: string }) => void;
  setModified?: (value: boolean) => void;
  openAgent?: (agentId: string) => void;
  openTeam?: (agentId: string) => void;
  openRuns?: (runId?: string) => void;
};

function ModelPicker({
  hostId,
  workspaceId,
  value,
  setValue,
  busy,
}: {
  hostId: string;
  workspaceId: string;
  value?: string;
  setValue(value: string | undefined): void;
  busy: boolean;
}) {
  const tr = useLabels();
  const models = useWorkflowModels(hostId, workspaceId);
  const options = useMemo(() => {
    const entries = models.data ?? [];
    const choices = [{ value: "", label: tr("Use the Paseo provider default") }, ...entries];
    if (value && !entries.some((entry) => entry.value === value))
      choices.push({ value, label: `${value} · ${tr("Model is unavailable")}` });
    return choices;
  }, [models.data, tr, value]);
  const onChange = useCallback((next: string) => setValue(next || undefined), [setValue]);
  return (
    <SettingsSelect
      label={tr("Default model")}
      value={value ?? ""}
      options={options}
      disabled={busy || models.isPending}
      error={models.error?.message}
      onValueChange={onChange}
    />
  );
}

function useWorkflowDocument(hostId: string, workspaceId: string, target?: WorkflowTarget) {
  const loadRun = useRpc(workflowRun),
    load = useRpc(workflowRead),
    list = useRpc(workflowList);
  const listings = useQuery({
    queryKey: ["workflows", hostId, workspaceId],
    queryFn: () => list({ workspaceId }),
    refetchInterval: 4000,
  });
  const routeTemplate = useQuery({
    queryKey: ["visual-workflow", "template", hostId, target?.templateId],
    enabled: Boolean(target?.templateId && !target.runId),
    queryFn: () => load({ id: target!.templateId! }),
  });
  const [edited, setDoc] = useState<Template | null | undefined>(undefined);
  const doc = edited === undefined ? routeTemplate.data : edited;
  const [runTarget, setRunTarget] = useState<{ id: string; workspaceId: string } | null>(
    target?.runId ? { id: target.runId, workspaceId } : null,
  );
  const runId = runTarget?.workspaceId === workspaceId ? runTarget.id : "";
  const setRunId = (id: string) => setRunTarget(id ? { id, workspaceId } : null);
  const [editedName, setName] = useState<string>();
  const name = editedName ?? doc?.name ?? "";
  const runQuery = useQuery({
    queryKey: ["workflow-run", hostId, workspaceId, runId],
    enabled: !!runId,
    queryFn: () => loadRun({ workspaceId, id: runId }),
    refetchInterval: 2200,
  });
  const run = runId ? runQuery.data : undefined;
  const loadError = listings.error ?? runQuery.error ?? routeTemplate.error;
  return { doc, setDoc, runId, setRunId, name, setName, listings, runQuery, run, loadError };
}

export function WorkflowContent({
  theme,
  hostId,
  workspaceId,
  layout,
  setModified,
  openAgent,
  openTeam,
  target,
  showWorkspace,
  openRuns,
}: WorkflowContentProps) {
  const tr = useLabels();
  const load = useRpc(workflowRead),
    create = useRpc(workflowNew),
    put = useRpc(workflowSave);
  const remove = useRpc(workflowDelete),
    importTemplate = useRpc(workflowImport),
    start = useRpc(workflowStart);
  const control = useRpc(workflowControl);
  const { doc, setDoc, runId, setRunId, name, setName, listings, runQuery, run, loadError } =
    useWorkflowDocument(hostId, workspaceId, target);
  const [selected, setSelected] = useState("");
  const [nodeDraft, setNodeDraft] = useState("");
  const [newKind, setNewKind] = useState<(typeof kinds)[number]>("agent");
  const [provider, setProvider] = useState<string>();
  const [prompt, setPrompt] = useState("");
  const [importText, setImportText] = useState("");
  const [edgeText, setEdgeText] = useState("");
  const [edgeSource, setEdgeSource] = useState<(typeof handles)[number]>("flow-out");
  const [edgeTarget, setEdgeTarget] = useState<(typeof handles)[number]>("flow-in");
  const [edgeCondition, setEdgeCondition] = useState<"" | "pass" | "fail" | "content">("");
  const [edgePhrase, setEdgePhrase] = useState("");
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [issue, setIssue] = useState("");
  const [busy, setBusy] = useState(false);
  const color = theme.colors.foreground,
    muted = theme.colors.foregroundMuted;

  async function act(operation: () => Promise<unknown> | void) {
    setIssue("");
    setBusy(true);
    try {
      await operation();
    } catch (error) {
      setIssue(error instanceof Error ? error.message : String(error));
    } finally {
      setBusy(false);
    }
  }
  function button(
    label: string,
    operation: () => Promise<unknown> | void,
    tone?: WorkflowActionTone,
  ) {
    return (
      <WorkflowAction
        label={tr(label)}
        theme={theme}
        compact={layout.compact}
        tone={tone}
        disabled={busy}
        onPress={() => void act(operation)}
      />
    );
  }
  function field(
    label: string,
    value: string,
    onChangeText: (value: string) => void,
    multiline = false,
  ) {
    const height = layout.compact ? 44 : 32;
    return (
      <TextInput
        accessibilityLabel={tr(label)}
        placeholder={tr(label)}
        placeholderTextColor={muted}
        value={value}
        onChangeText={onChangeText}
        multiline={multiline}
        autoCapitalize="none"
        style={{
          color,
          fontSize: 16,
          borderColor: theme.colors.border,
          borderWidth: 1,
          borderRadius: 6,
          padding: 9,
          backgroundColor: theme.colors.surface0,
          minHeight: multiline ? 110 : height,
        }}
      />
    );
  }
  const text = (value: string, dim = false) => (
    <Text selectable style={{ color: dim ? muted : color }}>
      {tr(value)}
    </Text>
  );
  function open(value: Template) {
    setDoc(value);
    setName(value.name);
    setRunId("");
    setConfirmDelete(false);
    select("", value);
    setModified?.(false);
  }
  function select(id: string, graph?: Graph) {
    setSelected(id);
    const node = (graph ?? doc)?.nodes.find((candidate) => candidate.id === id);
    setNodeDraft(node ? JSON.stringify(node, null, 2) : "");
  }
  function change(value: Template) {
    const errors = portIssues(value.nodes, value.lines);
    if (errors.length) throw new Error(errors.join("\n"));
    setDoc(value);
    setModified?.(true);
  }
  async function save() {
    if (!doc) return;
    const errors = portIssues(doc.nodes, doc.lines);
    if (errors.length) throw new Error(errors.join("\n"));
    const result = await put({ template: { ...doc, name } });
    if (!result.applied) throw new Error(result.issues.join("\n"));
    open(result.template);
    await listings.refetch();
  }
  const shown = run?.template ?? doc;
  const selectedNode = shown?.nodes.find((node) => node.id === selected);
  const selectedStep = run?.steps[selected];
  const runControl = (action: "pause" | "resume" | "retry" | "cancel") => async () => {
    await control({ id: runId, workspaceId, action });
    await runQuery.refetch();
    await listings.refetch();
  };
  return (
    <ScrollView contentContainerStyle={{ padding: 16, gap: 12 }}>
      <WorkflowProgress
        hostId={hostId}
        workspaceId={workspaceId}
        theme={theme}
        compact={layout.compact}
        showWorkspace={showWorkspace}
        openRuns={openRuns}
        runId={runId || undefined}
        templateId={doc?.id ?? target?.templateId}
        sessionId={target?.sessionId}
      />
      {issue || loadError ? text(issue || String(loadError)) : null}
      <View style={{ flexDirection: layout.compact ? "column" : "row", gap: 12 }}>
        <View style={{ gap: 8, flex: 1 }}>
          <Text style={{ color, fontSize: 18, fontWeight: "600" }}>{tr("Workflow templates")}</Text>
          {(listings.data?.templates ?? []).map((value) => (
            <View key={value.id}>
              {button(value.name, async () => open(await load({ id: value.id })))}
            </View>
          ))}
          {field("Template name", name, setName)}
          {button("Create template", async () => {
            open(await create({ name }));
            await listings.refetch();
          })}
          {field("Workflow JSON to import", importText, setImportText, true)}
          {button("Import workflow", async () => {
            open(await importTemplate({ document: JSON.parse(importText) }));
            setImportText("");
            await listings.refetch();
          })}
        </View>
        <View style={{ gap: 8, flex: 1 }}>
          <Text style={{ color, fontSize: 18, fontWeight: "600" }}>{tr("Workspace runs")}</Text>
          {(listings.data?.runs ?? []).slice(0, 20).map((value) => (
            <View key={value.id}>
              {button(`${value.title} · ${tr(value.status)}`, () => {
                setRunId(value.id);
                setSelected("");
              })}
            </View>
          ))}
        </View>
      </View>
      {shown ? (
        <>
          <Text style={{ color, fontSize: 20, fontWeight: "600" }}>
            {shown.name}
            {run ? ` · ${tr(run.status)}` : ""}
          </Text>
          <Canvas
            graph={shown}
            theme={theme}
            selected={selected}
            run={run}
            select={(id) => select(id, shown)}
          />
          {run && (
            <>
              {run.error ? text(run.error) : null}
              <View style={row}>
                {run.status === "running" ? button("Pause workflow", runControl("pause")) : null}
                {["paused", "permission", "interrupted"].includes(run.status)
                  ? button("Resume workflow", runControl("resume"))
                  : null}
                {["interrupted", "failed"].includes(run.status)
                  ? button("Retry node", runControl("retry"))
                  : null}
                {["running", "paused", "permission", "interrupted"].includes(run.status)
                  ? button("Cancel workflow", runControl("cancel"), "danger")
                  : null}
                {run.teamLeadId && openTeam
                  ? button("Open workflow team", () => openTeam(run.teamLeadId!))
                  : null}
                {button("Edit template", async () => open(await load({ id: run.template.id })))}
              </View>
              {selectedNode ? (
                <View style={{ gap: 8 }}>
                  {text(String(selectedNode.data.label ?? selectedNode.id))}
                  {selectedStep?.agentId && openAgent
                    ? button("Open agent conversation", () => openAgent(selectedStep.agentId!))
                    : null}
                  {selectedStep?.output ? text(selectedStep.output) : null}
                  {Object.entries(run.groupAgents[selected] ?? {}).map(([key, member]) => (
                    <View key={key}>
                      {text(`${key} · ${tr(member.status)}`)}
                      {member.output ? text(member.output) : null}
                      {member.agentId && openAgent
                        ? button("Open member conversation", () => openAgent(member.agentId!))
                        : null}
                    </View>
                  ))}
                </View>
              ) : null}
            </>
          )}
          {!run && doc && (
            <>
              <View style={row}>
                {button("Save template", save, "primary")}
                {button("Copy workflow JSON", () => copyText(JSON.stringify(doc, null, 2)))}
                {button(
                  confirmDelete ? "Confirm template deletion" : "Delete template",
                  async () => {
                    if (!confirmDelete) {
                      setConfirmDelete(true);
                      return;
                    }
                    await remove({ id: doc.id, revision: doc.revision });
                    setDoc(null);
                    setModified?.(false);
                    await listings.refetch();
                  },
                  "danger",
                )}
              </View>
              {selectedNode ? (
                <>
                  {field("Node configuration and position (JSON)", nodeDraft, setNodeDraft, true)}
                  <View style={row}>
                    {button("Apply node edit", () => {
                      const updated = nodeSchema.parse(JSON.parse(nodeDraft));
                      if (updated.id !== selected)
                        throw new Error("Keep the node ID when editing it");
                      change({
                        ...doc,
                        nodes: doc.nodes.map((node) => (node.id === selected ? updated : node)),
                      });
                    })}
                    {button("Remove node", () => {
                      change({
                        ...doc,
                        nodes: doc.nodes.filter((item) => item.id !== selected),
                        lines: doc.lines.filter(
                          (edge) => edge.source !== selected && edge.target !== selected,
                        ),
                      });
                      select("");
                    })}
                    {button("Use as connection target", () => setEdgeText(selected))}
                  </View>
                </>
              ) : (
                text("Select a node on the canvas to edit it or add a connection.")
              )}
              <View style={row}>
                {kinds.map((kind) => (
                  <View key={kind}>
                    {button(newKind === kind ? `✓ ${kind}` : kind, () => setNewKind(kind))}
                  </View>
                ))}
              </View>
              {button("Add node", () => {
                let count = doc.nodes.length + 1;
                while (doc.nodes.some((node) => node.id === `${newKind}-${count}`)) count++;
                const newNode: Node = {
                  id: `${newKind}-${count}`,
                  kind: newKind,
                  position: { x: 40 + (count % 4) * 210, y: 180 + Math.floor(count / 4) * 110 },
                  data:
                    newKind === "group"
                      ? { label: "Team", memberIds: [], collabPrompt: "" }
                      : {
                          label: newKind,
                          ...(newKind === "agent" || newKind === "parent"
                            ? { systemPrompt: "" }
                            : {}),
                        },
                };
                const updated = { ...doc, nodes: [...doc.nodes, newNode] };
                change(updated);
                select(newNode.id, updated);
              })}
              {selected ? (
                <>
                  {text(`Connect from ${selected}`)}
                  {field("Target node ID", edgeText, setEdgeText)}
                  <View style={row}>
                    {(["flow-out", "ctx-out", "db-out"] as const).map((handle, index) => (
                      <View key={handle}>
                        {button(edgeSource === handle ? `✓ ${handle}` : handle, () => {
                          setEdgeSource(handle);
                          setEdgeTarget((["flow-in", "ctx-in", "db-in"] as const)[index]!);
                        })}
                      </View>
                    ))}
                  </View>
                  {edgeSource === "flow-out" ? (
                    <View style={row}>
                      {(["", "pass", "fail", "content"] as const).map((value) => (
                        <View key={value}>
                          {button(
                            `${edgeCondition === value ? "✓ " : ""}${value || "Default"}`,
                            () => setEdgeCondition(value),
                          )}
                        </View>
                      ))}
                    </View>
                  ) : null}
                  {edgeCondition === "content" && edgeSource === "flow-out"
                    ? field("Output phrase", edgePhrase, setEdgePhrase)
                    : null}
                  {button("Add connection", () => {
                    if (!doc.nodes.some((node) => node.id === edgeText))
                      throw new Error("Choose a target node from the template");
                    let index = doc.lines.length + 1;
                    while (doc.lines.some((line) => line.id === `edge-${index}`)) index++;
                    change(
                      templateSchema.parse({
                        ...doc,
                        lines: [
                          ...doc.lines,
                          {
                            id: `edge-${index}`,
                            source: selected,
                            target: edgeText,
                            sourceHandle: edgeSource,
                            targetHandle: edgeTarget,
                            ...(edgeCondition && edgeSource === "flow-out"
                              ? {
                                  condition: {
                                    type: edgeCondition,
                                    label: edgeCondition === "content" ? edgePhrase : undefined,
                                  },
                                }
                              : {}),
                          },
                        ],
                      }),
                    );
                  })}
                  {doc.lines
                    .filter((edge) => edge.source === selected || edge.target === selected)
                    .map((edge) => (
                      <View key={edge.id}>
                        {button(`Remove ${edge.source} → ${edge.target}`, () =>
                          change({
                            ...doc,
                            lines: doc.lines.filter((item) => item.id !== edge.id),
                          }),
                        )}
                      </View>
                    ))}
                </>
              ) : null}
              <Text style={{ color, fontSize: 18, fontWeight: "600" }}>{tr("Start workflow")}</Text>
              <ModelPicker
                hostId={hostId}
                workspaceId={workspaceId}
                value={provider}
                setValue={setProvider}
                busy={busy}
              />
              {field("Workflow input", prompt, setPrompt, true)}
              {button(
                "Start saved template",
                async () => {
                  const created = await start({
                    id: doc.id,
                    workspaceId,
                    provider,
                    prompt,
                  });
                  setRunId(created.id);
                  await listings.refetch();
                },
                "primary",
              )}
            </>
          )}
        </>
      ) : null}
    </ScrollView>
  );
}
