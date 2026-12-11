import * as React from "react";
import { AgentSettings } from "./studio-agent-settings.mjs";
import { RoleWorkflowEditor, roleWords } from "./studio-role-workflow.jsx";
import { PaseoSelect } from "./studio-select.mjs";

const h = React.createElement;
const views = ["lineage", "workflow"];
const empty = { team: null, runs: [] };

function useTeamGraph(remote, workspaceId, sessionId) {
  const [snapshot, setSnapshot] = React.useState(null);
  React.useEffect(() => {
    if (!sessionId || !workspaceId) return undefined;
    const controller = new AbortController();
    let timeout;
    let signature;
    let value;
    const update = async () => {
      try {
        const result = await remote.call(
          "teamGraph",
          { workspaceId, sessionId },
          { signal: controller.signal },
        );
        if (controller.signal.aborted) return;
        const next = JSON.stringify(result);
        if (next !== signature) {
          signature = next;
          value = result;
        }
        setSnapshot((previous) =>
          previous?.sessionId === sessionId &&
          previous.workspaceId === workspaceId &&
          previous.value === value &&
          !previous.error
            ? previous
            : { sessionId, workspaceId, value },
        );
      } catch (error) {
        if (controller.signal.aborted) return;
        setSnapshot({ sessionId, workspaceId, value, error: String(error?.message ?? error) });
      } finally {
        if (!controller.signal.aborted) timeout = window.setTimeout(update, 3500);
      }
    };
    void update();
    return () => {
      controller.abort();
      window.clearTimeout(timeout);
    };
  }, [remote, workspaceId, sessionId]);
  return snapshot?.sessionId === sessionId && snapshot.workspaceId === workspaceId
    ? snapshot
    : null;
}

const memberTitle = (member) => member.title || member.name;
const nodeTitle = (node, copy) => node.data.label || copy.nodeKinds[node.kind] || node.id;

function layeredGraph(graphId, name, items, edges, lineage = false) {
  const depths = new Map();
  const predecessors = new Map(items.map((item) => [item.id, []]));
  for (const { source, target } of edges) predecessors.get(target)?.push(source);
  const visiting = new Set();
  function depthOf(id) {
    if (depths.has(id)) return depths.get(id);
    if (visiting.has(id)) return 0;
    visiting.add(id);
    const depth = Math.max(0, ...(predecessors.get(id) ?? []).map((parent) => depthOf(parent) + 1));
    visiting.delete(id);
    depths.set(id, depth);
    return depth;
  }
  const columns = new Map();
  for (const item of items) {
    const depth = depthOf(item.id);
    if (!columns.has(depth)) columns.set(depth, []);
    columns.get(depth).push(item);
  }
  return {
    id: graphId,
    name,
    mode: "mode1",
    nodes: [...columns].flatMap(([depth, column]) =>
      column.map(({ id, label, kind }, row) => ({
        id,
        kind,
        position: { x: depth * 300, y: (row - (column.length - 1) / 2) * 130 },
        data: { label },
      })),
    ),
    lines: edges.map(({ source, target }, index) => ({
      id: `${graphId}-edge-${index}`,
      source,
      target,
      sourceHandle: "flow-out",
      targetHandle: "flow-in",
      ...(lineage && { lineageGeneration: depths.get(source) + 1 }),
    })),
  };
}

function lineageMembers(team, copy) {
  if (!team) return [];
  const childKey = (parent, child) => `provider:${parent}:${encodeURIComponent(child)}`;
  const children = team.providerChildren ?? [];
  const keys = new Set(children.map(({ parentAgentId, id }) => childKey(parentAgentId, id)));
  return [
    ...team.members,
    ...children.map((child) => {
      const parent =
        child.parentSubagentId && childKey(child.parentAgentId, child.parentSubagentId);
      return {
        agentId: childKey(child.parentAgentId, child.id),
        name: copy.teamProviderSubagent,
        title: child.title,
        role: `${copy.teamProviderSubagent} · ${child.provider}`,
        state: "active",
        status: child.status,
        parentAgentId: parent && keys.has(parent) ? parent : child.parentAgentId,
        readOnly: true,
        providerChild: true,
      };
    }),
  ];
}

function withWorkflowEntries(team, conversation, runs, copy) {
  const members = lineageMembers(team, copy);
  if (conversation && !members.some((member) => member.agentId === conversation.id)) {
    members.push({ agentId: conversation.id, title: conversation.title, state: "active" });
  }
  const known = new Set(members.map((member) => member.agentId));
  for (const run of runs) {
    const agentId = run.coordinatorAgentId;
    if (!agentId || known.has(agentId) || !known.has(run.parentAgentId)) continue;
    known.add(agentId);
    members.push({
      agentId,
      parentAgentId: run.parentAgentId,
      title: `${copy.teamWorkflowEntry} · ${run.title}`,
      role: copy.teamWorkflowEntry,
      state: "active",
      status: run.status,
      runId: run.id,
    });
  }
  return members;
}

function lineageGraph(leadId, members, title) {
  if (!members.length) return null;
  const ids = new Set(members.map(({ agentId }) => agentId));
  return layeredGraph(
    `lineage-${leadId}`,
    title,
    members.map((member) => ({
      id: member.agentId,
      label: memberTitle(member),
      kind: member.runId || member.agentId === leadId ? "parent" : "agent",
    })),
    members.flatMap(({ agentId, parentAgentId }) =>
      parentAgentId && ids.has(parentAgentId) ? [{ source: parentAgentId, target: agentId }] : [],
    ),
    true,
  );
}

function taskGraph(team, name) {
  if (!team?.tasks.length) return null;
  const ids = new Set(team.tasks.map(({ id }) => id));
  return layeredGraph(
    `tasks-${team.leadId}`,
    name,
    team.tasks.map(({ id, title }) => ({ id, label: title, kind: "agent" })),
    team.tasks.flatMap(({ id, dependencies }) =>
      dependencies
        .filter((dependency) => dependency !== id && ids.has(dependency))
        .map((source) => ({ source, target: id })),
    ),
  );
}

function ViewTabs({ copy, view, onChange, id }) {
  function navigate(event, current) {
    if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
    let next = views[1 - current];
    if (event.key === "Home") next = views[0];
    if (event.key === "End") next = views[1];
    event.preventDefault();
    onChange(next);
    document.getElementById(`${id}-${next}`)?.focus();
  }
  return h(
    "div",
    { className: "paseo-team-tabs", role: "tablist", "aria-label": copy.teamViews },
    views.map((name, index) =>
      h(
        "button",
        {
          key: name,
          type: "button",
          role: "tab",
          id: `${id}-${name}`,
          "aria-selected": name === view,
          "aria-controls": `${id}-panel`,
          tabIndex: name === view ? 0 : -1,
          onClick: () => onChange(name),
          onKeyDown: (event) => navigate(event, index),
        },
        name === "lineage" ? copy.teamLineage : copy.teamWorkflow,
      ),
    ),
  );
}

function ItemChoice({ itemId, selected, select, title, subtitle }) {
  return h(
    "button",
    {
      type: "button",
      className: "paseo-team-item",
      "aria-pressed": itemId === selected,
      onClick: () => select(itemId),
    },
    h("span", null, title),
    subtitle && h("small", null, subtitle),
  );
}

function TaskList({ tasks, members, copy, onSelect, selected }) {
  return h(
    "section",
    null,
    h("h3", null, copy.teamTasks),
    !tasks.length && h("p", { className: "paseo-team-muted" }, copy.teamNoTasks),
    tasks.map((task) => {
      const owner = members.find((member) => !member.readOnly && member.name === task.owner);
      const state = copy.teamStates[task.state] ?? task.state;
      const subtitle = [state, owner && memberTitle(owner)].filter(Boolean).join(" · ");
      return onSelect
        ? h(ItemChoice, {
            key: task.id,
            itemId: task.id,
            title: task.title,
            subtitle,
            select: onSelect,
            selected,
          })
        : h(
            "p",
            { key: task.id, className: "paseo-team-info" },
            task.title,
            h("small", null, subtitle),
          );
    }),
  );
}

function MemberList({ copy, members, selected, select }) {
  return h(
    "section",
    null,
    h("h3", null, copy.teamMembers),
    members.map((member) =>
      h(ItemChoice, {
        key: member.agentId,
        itemId: member.agentId,
        selected,
        select,
        title: memberTitle(member),
        subtitle:
          member.readOnly && !member.providerChild
            ? copy.teamOutsideBoard
            : (member.error ?? member.role),
      }),
    ),
  );
}

function NodeList({ copy, nodes, selected, select }) {
  return h(
    "section",
    null,
    h("h3", null, copy.teamNodes),
    nodes.map((node) =>
      h(ItemChoice, {
        key: node.id,
        itemId: node.id,
        selected,
        select,
        title: nodeTitle(node, copy),
        subtitle: copy.nodeKinds[node.kind],
      }),
    ),
  );
}

function SelectedNode({ copy, node, member, agentId, openAgent, openSubgraph, settings }) {
  if (!node) return null;
  const canOpen =
    agentId && openAgent && (!member || (member.state === "active" && !member.providerChild));
  const canOpenSubflow = Boolean(node.data.graph || node.data.roleWorkflow);
  if (!member && !canOpen && !canOpenSubflow) return null;
  return h(
    "section",
    { className: "paseo-team-selection" },
    h("h3", null, member ? memberTitle(member) : nodeTitle(node, copy)),
    member &&
      h("p", { className: "paseo-team-muted" }, copy.teamStates[member.status] ?? member.status),
    canOpen &&
      h(
        "button",
        { type: "button", className: "wf-btn", onClick: () => openAgent(agentId) },
        copy.paseoOpenAgent,
      ),
    settings && h(AgentSettings, { key: agentId, copy, ...settings }),
    canOpenSubflow &&
      h(
        "button",
        { type: "button", className: "wf-btn", onClick: () => openSubgraph(node) },
        node.data.roleWorkflow
          ? roleWords(copy)("工作流程子图", "Role subgraph")
          : copy.teamOpenSubgraph,
      ),
  );
}

function GraphDetails({
  copy,
  flow,
  team,
  view,
  taskMode,
  nodeId,
  selectNode,
  agentId,
  openAgent,
  openSubgraph,
  id,
  hidden,
  settings,
  members,
}) {
  const lineage = view === "lineage";
  const member = lineage ? members.find((entry) => entry.agentId === agentId) : undefined;
  const node = flow.nodes.find((candidate) => candidate.id === nodeId);
  const choice = { copy, selected: nodeId, select: selectNode };
  return h(
    "aside",
    { id, hidden, className: "paseo-team-details", "aria-label": copy.teamDetails },
    lineage && h(MemberList, { ...choice, members }),
    !lineage && !taskMode && h(NodeList, { ...choice, nodes: flow.nodes }),
    h(SelectedNode, {
      copy,
      node,
      member,
      agentId,
      openAgent,
      openSubgraph,
      settings:
        member?.state === "active" && !member.providerChild ? { ...settings, agentId } : undefined,
    }),
    team &&
      (lineage || taskMode) &&
      h(TaskList, {
        tasks: team.tasks,
        members,
        copy,
        selected: nodeId,
        onSelect: taskMode ? selectNode : undefined,
      }),
  );
}

function RunChooser({ copy, run, runs, tasks, taskMode, chooseRun }) {
  if (!run && !tasks) return null;
  return h(
    PaseoSelect,
    {
      "aria-label": copy.teamRuns,
      value: taskMode ? "tasks" : run.id,
      onChange: (event) => chooseRun(event.target.value),
    },
    runs.map((entry) =>
      h(
        "option",
        { value: entry.id, key: entry.id },
        `${entry.title} · ${copy.status[entry.status] ?? copy.teamStates[entry.status] ?? entry.status}`,
      ),
    ),
    tasks && h("option", { value: "tasks" }, copy.teamTaskFlow),
  );
}

export function PanelToggle({ label, open, panel, side, toggle, buttonRef, disabled }) {
  return h(
    "button",
    {
      type: "button",
      className: "wf-btn wf-iconbtn paseo-panel-toggle",
      title: label,
      "aria-label": label,
      "aria-expanded": open,
      "aria-controls": panel,
      onClick: toggle,
      ref: buttonRef,
      disabled,
    },
    h(
      "svg",
      {
        width: 16,
        height: 16,
        viewBox: "0 0 24 24",
        fill: "none",
        stroke: "currentColor",
        strokeWidth: 2,
        strokeLinecap: "round",
        "aria-hidden": true,
      },
      h("rect", { x: 3, y: 4, width: 18, height: 16, rx: 2 }),
      h("path", { d: side === "left" ? "M9 4v16" : "M15 4v16" }),
      h("path", { d: (side === "left") === open ? "m13 10-2 2 2 2" : "m11 10 2 2-2 2" }),
    ),
  );
}

function TeamToolbar({
  copy,
  id,
  view,
  chooseView,
  runOptions,
  closeSubgraph,
  detailsOpen,
  toggleDetails,
}) {
  return h(
    "div",
    { className: "paseo-team-toolbar" },
    h(ViewTabs, { copy, id, view, onChange: chooseView }),
    view === "workflow" && h(RunChooser, { copy, ...runOptions }),
    closeSubgraph &&
      h(
        "button",
        { type: "button", className: "wf-btn", onClick: closeSubgraph },
        copy.teamBackToFlow,
      ),
    toggleDetails &&
      h(PanelToggle, {
        label: detailsOpen ? copy.hideDetails : copy.showDetails,
        open: detailsOpen,
        panel: id + "-details",
        side: "right",
        toggle: toggleDetails,
      }),
  );
}

function TeamPlaceholder({ copy, view, sessionId, snapshot }) {
  const error = snapshot?.error && !snapshot.value ? snapshot.error : undefined;
  let message = view === "lineage" ? copy.teamNoMembers : copy.teamNoRun;
  if (!sessionId) message = copy.teamChooseConversation;
  else if (!snapshot) message = copy.teamLoading;
  else if (error) message = error;
  return h("p", { className: "paseo-team-placeholder", role: error ? "alert" : "status" }, message);
}

function useTeamFlow({ team, conversation, runs, copy, view, runId, subgraphId }) {
  const members = React.useMemo(
    () => withWorkflowEntries(team, conversation, runs, copy),
    [team, conversation, runs, copy],
  );
  const lineage = React.useMemo(
    () => lineageGraph(team?.leadId ?? conversation?.id, members, copy.teamLineage),
    [team?.leadId, conversation?.id, members, copy.teamLineage],
  );
  const tasks = React.useMemo(() => taskGraph(team, copy.teamTaskFlow), [team, copy.teamTaskFlow]);
  const taskMode = Boolean(tasks) && (runId === "tasks" || !runs.length);
  const run = runs.find((candidate) => candidate.id === runId) ?? runs[0];
  const subgraph = run?.template.nodes.find((node) => node.id === subgraphId && node.data.graph);
  const runFlow = React.useMemo(() => {
    if (!run) return null;
    if (subgraph)
      return {
        ...subgraph.data.graph,
        id: `${run.id}-${subgraph.id}`,
        name: nodeTitle(subgraph, copy),
      };
    return { ...run.template, id: run.id, name: run.title };
  }, [run, subgraph, copy]);
  const workflow = taskMode ? tasks : runFlow;
  return { flow: view === "lineage" ? lineage : workflow, run, tasks, taskMode, subgraph, members };
}

function selectedAgent(view, nodeId, run, taskMode, subgraph) {
  if (view === "lineage") return nodeId;
  if (taskMode || subgraph) return undefined;
  return run?.roleAgents?.[nodeId];
}

export function ConversationDirectory({
  copy,
  conversations,
  sessionId,
  chooseConversation,
  query,
}) {
  const matching = conversations.filter(({ label }) =>
    label.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase()),
  );
  return h(
    "nav",
    { className: "paseo-team-conversations", "aria-label": copy.teamConversations },
    h("h2", null, copy.teamConversations),
    !matching.length && h("p", { className: "paseo-team-muted" }, copy.teamEmptyConversations),
    h(
      "ul",
      null,
      matching.map(({ value, label }) =>
        h(
          "li",
          { key: value },
          h(
            "button",
            {
              type: "button",
              className: "paseo-team-item",
              title: label,
              "aria-current": value === sessionId ? "true" : undefined,
              onClick: () => chooseConversation(value),
            },
            label,
          ),
        ),
      ),
    ),
  );
}

export function PaseoTeamPage({
  copy,
  graphCopy,
  Preview,
  remote,
  workspaceId,
  sessionId,
  openAgent,
  toast,
}) {
  const snapshot = useTeamGraph(remote, workspaceId, sessionId);
  const { team, runs, conversation } = snapshot?.value ?? empty;
  const id = React.useId();
  const [detailsOpen, setDetailsOpen] = React.useState(true);
  const [view, setView] = React.useState("lineage");
  const [runId, setRunId] = React.useState("");
  const [selected, setSelected] = React.useState("");
  const [subgraphId, setSubgraphId] = React.useState("");
  const [roleSubgraph, setRoleSubgraph] = React.useState(null);
  const { flow, run, tasks, taskMode, subgraph, members } = useTeamFlow({
    team,
    conversation,
    runs,
    copy,
    view,
    runId,
    subgraphId,
  });
  const nodeId = flow?.nodes.some((node) => node.id === selected) ? selected : "";
  const agentId = selectedAgent(view, nodeId, run, taskMode, subgraph);
  function chooseNode(next) {
    const workflow = view === "lineage" && members.find((member) => member.agentId === next)?.runId;
    if (workflow) {
      chooseRun(workflow);
      chooseView("workflow");
      return;
    }
    setSelected(next);
    setDetailsOpen(true);
  }
  function chooseView(next) {
    setView(next);
    setSelected("");
  }
  function chooseSubgraph(next) {
    setSubgraphId(next);
    setSelected("");
  }
  function chooseRun(next) {
    setRunId(next);
    chooseSubgraph("");
  }
  const roleNode =
    roleSubgraph && roleSubgraph.runId === run?.id && sessionId === roleSubgraph.sessionId
      ? run.template.nodes.find(({ id: candidateId }) => candidateId === roleSubgraph.nodeId)
      : null;
  function openSubgraph(node) {
    if (node.data.roleWorkflow && run) {
      setRoleSubgraph({ nodeId: node.id, runId: run.id, sessionId });
      return;
    }
    chooseSubgraph(node.id);
  }
  function openFlowNode(next) {
    const node = flow?.nodes.find(({ id: candidateId }) => candidateId === next);
    if (node) openSubgraph(node);
  }
  const closeSubgraph =
    view === "workflow" && !taskMode && subgraph ? () => chooseSubgraph("") : undefined;
  const body = flow
    ? h(
        React.Fragment,
        null,
        h(
          "div",
          { className: "paseo-team-preview", "aria-label": flow.name, "data-team-view": view },
          h(Preview, {
            key: flow.id,
            flow,
            copy: graphCopy,
            lineage: view === "lineage",
            selectedNode: nodeId,
            onNodeSelect: chooseNode,
            onOpenSubgraph: view === "workflow" ? openFlowNode : undefined,
          }),
        ),
        h(GraphDetails, {
          id: id + "-details",
          hidden: !detailsOpen,
          settings: { remote, workspaceId, sessionId, toast },
          members,
          copy,
          flow,
          team,
          view,
          taskMode,
          nodeId,
          selectNode: chooseNode,
          agentId,
          openAgent,
          openSubgraph,
        }),
      )
    : h(TeamPlaceholder, { copy, view, sessionId, snapshot });
  return h(
    "div",
    { className: "paseo-team-page" },
    roleNode &&
      h(RoleWorkflowEditor, {
        key: run.id + ":" + roleNode.id,
        role: roleNode,
        workflowName: run.title,
        copy: graphCopy,
        roleRun: run.roleWork?.[roleNode.id],
        runStatus: run.status,
        readOnly: true,
        onClose: () => setRoleSubgraph(null),
      }),
    h(TeamToolbar, {
      copy,
      id,
      view,
      chooseView,
      closeSubgraph,
      detailsOpen,
      toggleDetails: flow ? () => setDetailsOpen((open) => !open) : undefined,
      runOptions: { run, runs, tasks, taskMode, chooseRun },
    }),
    h(
      "div",
      {
        role: "tabpanel",
        id: `${id}-panel`,
        "aria-labelledby": `${id}-${view}`,
        className: "paseo-team-body",
      },
      body,
    ),
  );
}
