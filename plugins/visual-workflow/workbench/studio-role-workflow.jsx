import React, { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import { orderedRolePhases, roleCompletion, roleWorkflow } from "../shared/role-workflow.ts";
import { rolePresets } from "../shared/role-presets.ts";

const empty = { nodes: [], edges: [] };
const cardWidth = 212;
const cardHeight = 76;
const columnWidth = 268;
const rowHeight = 108;

export function roleWords(copy) {
  const zh = /[\u3400-\u9fff]/u.test(String(copy?.nodeKinds?.agent ?? copy?.studio ?? ""));
  return (cn, en) => (zh ? cn : en);
}

function arrangement(graph) {
  const positions = new Map();
  const lanes = new Map();
  const order = orderedRolePhases(graph);
  for (const phase of [...order, ...graph.nodes.filter((node) => !order.includes(node))]) {
    const column = Math.max(
      0,
      ...graph.edges
        .filter(({ to }) => to === phase.id)
        .map(({ from }) => (positions.has(from) ? positions.get(from).column + 1 : 0)),
    );
    const row = lanes.get(column) ?? 0;
    lanes.set(column, row + 1);
    positions.set(phase.id, { column, x: 28 + column * columnWidth, y: 28 + row * rowHeight });
  }
  return positions;
}

function phaseStatus(run, runStatus, l) {
  if (run?.status === "complete") return l("已完成", "Completed");
  if (run?.status === "failed") return l("失败", "Failed");
  if (run?.status === "running" || run?.status === "dispatching") {
    switch (runStatus) {
      case "paused":
        return l("已暂停", "Paused");
      case "permission":
        return l("等待审批", "Waiting for permission");
      case "interrupted":
        return l("已中断", "Interrupted");
      case "cancelled":
        return l("已取消", "Cancelled");
      default:
        return l("进行中", "In progress");
    }
  }
  return l("未开始", "Pending");
}

function Field({ label, children }) {
  return (
    <label className="paseo-role-field">
      <span>{label}</span>
      {children}
    </label>
  );
}

function RolePalette({ graph, l, onInsert, onPreset }) {
  return (
    <aside className="paseo-role-library" aria-label={l("流程节点库", "Phase library")}>
      <h3>{l("流程节点", "Phases")}</h3>
      <button
        type="button"
        className="paseo-role-button"
        value="task"
        disabled={graph.nodes.length >= 40}
        onClick={onInsert}
      >
        ＋ {l("任务节点", "Task phase")}
      </button>
      <button
        type="button"
        className="paseo-role-button"
        value="tool"
        disabled={graph.nodes.length >= 40}
        onClick={onInsert}
      >
        ＋ {l("工具节点", "Tool phase")}
      </button>
      <details open>
        <summary>{l("角色模板", "Role presets")}</summary>
        {rolePresets.map((preset) => (
          <button
            key={preset.id}
            type="button"
            className="paseo-role-button"
            value={preset.id}
            aria-pressed={graph.preset === preset.id}
            onClick={onPreset}
          >
            {l(preset.zh, preset.en)}
          </button>
        ))}
      </details>
    </aside>
  );
}

function Edges({ graph, bounds, positions }) {
  const graphicId = useId();
  return (
    <svg aria-hidden="true" width={bounds.minWidth} height={bounds.minHeight}>
      <defs>
        <marker
          id={graphicId}
          viewBox="0 0 10 10"
          refX="8"
          refY="5"
          markerWidth="6"
          markerHeight="6"
          orient="auto-start-reverse"
        >
          <path d="M 0 0 L 10 5 L 0 10 z" fill="currentColor" />
        </marker>
      </defs>
      {graph.edges.map(({ from, to }) => {
        const a = positions.get(from);
        const b = positions.get(to);
        if (!a || !b) return null;
        const x = a.x + cardWidth;
        const y = a.y + cardHeight / 2;
        const endY = b.y + cardHeight / 2;
        const bend = x + (b.x - x) / 2;
        return (
          <path
            key={`${from}:${to}`}
            d={`M${x} ${y} C${bend} ${y}, ${bend} ${endY}, ${b.x - 4} ${endY}`}
            className="paseo-role-edge"
            markerEnd={`url(#${graphicId})`}
          />
        );
      })}
    </svg>
  );
}

function RoleCard({
  item,
  active,
  selected,
  point,
  predecessors,
  runtime,
  runStatus,
  readOnly,
  l,
  onSelect,
}) {
  const position = useMemo(() => ({ left: point.x, top: point.y }), [point.x, point.y]);
  const kind = item.kind === "tool" ? l("工具", "Tool") : l("任务", "Task");
  return (
    <button
      type="button"
      className="paseo-role-card"
      aria-pressed={selected}
      data-active={active || undefined}
      data-state={runtime?.status ?? "pending"}
      value={item.id}
      style={position}
      onClick={onSelect}
    >
      <small>
        {kind}
        {item.milestone ? ` · ${l("完成标记", "Milestone")}` : ""}
      </small>
      <strong>{item.title || l("未命名节点", "Untitled phase")}</strong>
      {readOnly && <span>{phaseStatus(runtime, runStatus, l)}</span>}
      {predecessors && (
        <small className="paseo-role-predecessors">
          {l("前置", "Follows")} · {predecessors}
        </small>
      )}
    </button>
  );
}

function RoleCanvas({ graph, activeId, selected, run, runStatus, readOnly, l, onSelect }) {
  const positions = useMemo(() => arrangement(graph), [graph]);
  const bounds = useMemo(
    () => ({
      minWidth: Math.max(324, ...[...positions.values()].map(({ x }) => x + cardWidth + 28)),
      minHeight: Math.max(210, ...[...positions.values()].map(({ y }) => y + cardHeight + 28)),
    }),
    [positions],
  );
  const order = useMemo(() => orderedRolePhases(graph), [graph]);
  const layout = useMemo(
    () => ({
      "--paseo-role-canvas-width": `${bounds.minWidth}px`,
      "--paseo-role-canvas-height": `${bounds.minHeight}px`,
    }),
    [bounds],
  );
  const progress = roleCompletion(graph, run?.phases ?? {});
  const emptyMessage = readOnly
    ? l("此角色未配置工作流程子图。", "No role subgraph was configured.")
    : l(
        "添加任务或工具节点，也可以从角色模板开始。",
        "Add a task or tool phase, or choose a role preset.",
      );
  return (
    <section className="paseo-role-main" aria-label={l("工作流程画布", "Role workflow canvas")}>
      <div className="paseo-role-summary">
        {readOnly ? (
          <strong>
            {progress.completed} / {progress.total} {l("个完成标记", "milestones completed")}
          </strong>
        ) : (
          <strong>
            {graph.nodes.length} {l("个节点", "phases")}
          </strong>
        )}
        {readOnly && progress.percent != null && (
          <progress
            max="100"
            value={progress.percent}
            aria-label={l("完成百分比", "Percent complete")}
          />
        )}
        {readOnly && progress.percent != null && <strong>{progress.percent}%</strong>}
        {!readOnly && (
          <span>
            {l(
              "在详情中编辑 Goal、待办和前置节点",
              "Configure the Goal, checklist and predecessors in phase details",
            )}
          </span>
        )}
      </div>
      <div className="paseo-role-scroll">
        {graph.nodes.length ? (
          <div className="paseo-role-canvas" style={layout}>
            <Edges graph={graph} bounds={bounds} positions={positions} />
            {order.map((item) => (
              <RoleCard
                key={item.id}
                item={item}
                selected={selected === item.id}
                active={activeId === item.id}
                point={positions.get(item.id)}
                predecessors={graph.edges
                  .filter(({ to }) => to === item.id)
                  .map(({ from }) => graph.nodes.find(({ id }) => id === from)?.title ?? from)
                  .join(", ")}
                runtime={run?.phases[item.id]}
                runStatus={runStatus}
                readOnly={readOnly}
                l={l}
                onSelect={onSelect}
              />
            ))}
          </div>
        ) : (
          <div className="paseo-role-empty">{emptyMessage}</div>
        )}
      </div>
    </section>
  );
}

function todoStatus(status, l) {
  if (status === "completed") return l("已完成", "Completed");
  if (status === "in_progress") return l("进行中", "In progress");
  return l("未开始", "Pending");
}

function PhaseResult({ phase, runtime, runStatus, l }) {
  const goalStatus = runtime?.goal?.status;
  const goalCompleted = goalStatus === "complete" || goalStatus === "completed";
  return (
    <>
      <h4>{phase.title}</h4>
      <span className="paseo-role-chip">{phaseStatus(runtime, runStatus, l)}</span>
      <h4>Goal</h4>
      <p>{phase.goal}</p>
      {goalStatus && (
        <p>
          {l("目标状态", "Goal status")} · {goalCompleted ? l("已完成", "Completed") : goalStatus}
        </p>
      )}
      {phase.kind === "tool" && (
        <p>
          {l("工具", "Tool")} · {[phase.tool.name, ...(phase.tool.alternatives ?? [])].join(" / ")}
        </p>
      )}
      {!!phase.todos.length && (
        <>
          <h4>{l("待办事项", "Checklist")}</h4>
          <ol>
            {phase.todos.map(({ id, title }) => (
              <li key={id}>
                {title}
                <small>
                  {todoStatus(runtime?.todos?.find((item) => item.id === id)?.status, l)}
                </small>
              </li>
            ))}
          </ol>
        </>
      )}
      {runtime?.marker && (
        <>
          <h4>{l("完成标记", "Completion marker")}</h4>
          <p>{runtime.marker.summary}</p>
          <small>{new Date(runtime.marker.at).toLocaleString()}</small>
        </>
      )}
      {runtime?.error && <p role="alert">{runtime.error}</p>}
    </>
  );
}

function PhaseChecklist({ todos, l, onTitle, onAction }) {
  return (
    <fieldset>
      <legend>{l("待办事项", "Checklist")}</legend>
      {todos.map((item, i) => (
        <div className="paseo-role-todo" key={item.id}>
          <input
            aria-label={`${l("待办事项", "Checklist item")} ${i + 1}`}
            name={item.id}
            maxLength={180}
            value={item.title}
            onChange={onTitle}
          />
          <button
            type="button"
            className="paseo-role-button"
            value={item.id}
            aria-label={`${l("删除待办事项", "Remove checklist item")} ${i + 1}`}
            onClick={onAction}
          >
            ×
          </button>
        </div>
      ))}
      <button
        type="button"
        className="paseo-role-button"
        disabled={todos.length >= 12}
        value=""
        onClick={onAction}
      >
        ＋ {l("添加待办事项", "Add checklist item")}
      </button>
    </fieldset>
  );
}

function PhaseFields({ phase, graph, l, onPatch, onEdge, onRemove }) {
  const change = useCallback(
    ({ currentTarget: { name, value, checked } }) => {
      onPatch({ [name]: name === "milestone" ? checked : value });
    },
    [onPatch],
  );
  const changeTool = useCallback(
    ({ currentTarget: { name, value } }) => {
      const next =
        name === "alternatives"
          ? value
              .split(",")
              .map((text) => text.trim())
              .filter(Boolean)
          : value;
      onPatch({ tool: { ...phase.tool, [name]: next } });
    },
    [onPatch, phase.tool],
  );
  const changeTodoTitle = useCallback(
    ({ currentTarget: { name, value } }) => {
      onPatch({
        todos: Array.from(phase.todos, (todo) =>
          todo.id === name ? { ...todo, title: value } : todo,
        ),
      });
    },
    [onPatch, phase.todos],
  );
  const todoAction = useCallback(
    ({ currentTarget: { value } }) => {
      const todos = value
        ? phase.todos.filter(({ id }) => id !== value)
        : [...phase.todos, { id: makeId("todo"), title: "" }];
      onPatch({ todos });
    },
    [onPatch, phase.todos],
  );
  return (
    <>
      <Field label={l("节点名称", "Phase title")}>
        <input name="title" maxLength={160} value={phase.title} onChange={change} />
      </Field>
      <Field label="Goal">
        <textarea name="goal" maxLength={3000} rows={4} value={phase.goal} onChange={change} />
      </Field>
      {phase.kind === "tool" && (
        <>
          <Field label={l("工具名称", "Tool name")}>
            <input name="name" maxLength={100} value={phase.tool.name} onChange={changeTool} />
          </Field>
          <Field label={l("备用工具（逗号分隔）", "Alternative tools (comma-separated)")}>
            <input
              name="alternatives"
              defaultValue={(phase.tool.alternatives ?? []).join(", ")}
              onChange={changeTool}
            />
          </Field>
        </>
      )}
      <label className="paseo-role-check">
        <input type="checkbox" name="milestone" checked={phase.milestone} onChange={change} />
        {l("计入完成进度", "Count as a milestone")}
      </label>
      <fieldset>
        <legend>{l("前置节点", "Predecessors")}</legend>
        {graph.nodes
          .filter(({ id }) => id !== phase.id)
          .map((other) => (
            <label key={other.id} className="paseo-role-check">
              <input
                type="checkbox"
                value={other.id}
                checked={graph.edges.some(({ from, to }) => from === other.id && to === phase.id)}
                onChange={onEdge}
              />
              {other.title}
            </label>
          ))}
      </fieldset>
      <PhaseChecklist todos={phase.todos} l={l} onTitle={changeTodoTitle} onAction={todoAction} />
      <button type="button" className="paseo-role-button is-danger" onClick={onRemove}>
        {l("删除节点", "Remove phase")}
      </button>
    </>
  );
}

function makeId(prefix) {
  return `${prefix}-${crypto.randomUUID().slice(0, 8)}`;
}

function useRoleDraft(source, l, onApply) {
  const [draft, setDraft] = useState(() => structuredClone(source));
  const [selection, setSelection] = useState();
  const [notice, setNotice] = useState("");
  const [confirmPreset, setConfirmPreset] = useState(null);
  const select = useCallback(({ currentTarget: { value } }) => setSelection(value), []);
  const edit = useCallback((next) => {
    setDraft(next);
    setNotice("");
    setConfirmPreset(null);
  }, []);
  const current = draft.nodes.find(({ id }) => id === selection) ?? draft.nodes[0];
  const currentId = current?.id;
  const patch = useCallback(
    (change) => {
      edit({
        ...draft,
        nodes: Array.from(draft.nodes, (item) =>
          item.id === currentId ? { ...item, ...change } : item,
        ),
      });
    },
    [draft, edit, currentId],
  );
  const insert = useCallback(
    ({ currentTarget: { value: kind } }) => {
      const id = makeId("phase");
      const title = kind === "task" ? l("新任务", "New task") : l("新工具节点", "New tool phase");
      const node = { id, title, goal: "", kind, milestone: true, todos: [] };
      if (kind === "tool") node.tool = { name: "" };
      edit({
        ...draft,
        nodes: [...draft.nodes, node],
        edges: currentId ? [...draft.edges, { from: currentId, to: id }] : draft.edges,
      });
      setSelection(id);
    },
    [currentId, draft, edit, l],
  );
  const preset = useCallback(
    ({ currentTarget: { value } }) => {
      const match = rolePresets.find(({ id }) => id === value);
      if (!match) return;
      if (draft.nodes.length && confirmPreset !== value) {
        setConfirmPreset(value);
        setNotice(
          l(
            "再次选择此预设可替换当前子图。",
            "Select this preset again to replace the current subgraph.",
          ),
        );
        return;
      }
      edit(structuredClone(match.workflow));
      setSelection(match.workflow.nodes[0]?.id);
    },
    [confirmPreset, draft.nodes.length, edit, l],
  );
  const edge = useCallback(
    ({ currentTarget: { value: from, checked } }) => {
      const edges = checked
        ? [...draft.edges, { from, to: currentId }]
        : draft.edges.filter((item) => item.from !== from || item.to !== currentId);
      const next = { ...draft, edges };
      if (orderedRolePhases(next).length !== next.nodes.length) {
        setNotice(l("这条连接会形成循环。", "This connection would create a cycle."));
        return;
      }
      edit(next);
    },
    [currentId, draft, edit, l],
  );
  const remove = useCallback(() => {
    edit({
      ...draft,
      nodes: draft.nodes.filter(({ id }) => id !== currentId),
      edges: draft.edges.filter(({ from, to }) => from !== currentId && to !== currentId),
    });
    setSelection(undefined);
  }, [currentId, draft, edit]);
  const apply = useCallback(() => {
    if (!draft.nodes.length && source.nodes.length) {
      onApply(undefined);
      return;
    }
    const parsed = roleWorkflow.safeParse(draft);
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      const node = issue?.path[0] === "nodes" ? draft.nodes[Number(issue.path[1])] : null;
      if (node) setSelection(node.id);
      setNotice(
        l(
          "请检查节点名称、Goal、工具名称与待办事项。",
          "Check each phase title, Goal, tool name and checklist item.",
        ),
      );
      return;
    }
    onApply(parsed.data);
  }, [draft, l, onApply, source.nodes.length]);
  return {
    draft,
    phase: current,
    selection,
    notice,
    select,
    patch,
    insert,
    preset,
    edge,
    remove,
    apply,
  };
}

function RoleHeading({ role, workflowName, readOnly, canApply, l, first, close, apply }) {
  return (
    <header className="paseo-role-header">
      <button ref={first} type="button" className="paseo-role-button" onClick={close}>
        ‹ {l("返回团队图", "Back to team")}
      </button>
      <div className="paseo-role-context">
        <small>{workflowName || l("智能体团队工作流", "Agent team workflow")}</small>
        <h2 id="paseo-role-title">
          {role.data?.label ?? role.id} <span>{l("工作流程子图", "Role subgraph")}</span>
        </h2>
      </div>
      {readOnly ? (
        <span className="paseo-role-chip">{l("运行记录 · 只读", "Run snapshot · Read only")}</span>
      ) : (
        <button
          type="button"
          className="paseo-role-button is-primary"
          disabled={!canApply}
          onClick={apply}
        >
          {l("应用到团队图", "Apply to team")}
        </button>
      )}
    </header>
  );
}

export function RoleWorkflowEditor({
  role,
  workflowName,
  roleRun,
  runStatus,
  readOnly,
  onClose,
  onApply,
  copy,
}) {
  const l = useMemo(() => roleWords(copy), [copy]);
  const source = role.data?.roleWorkflow ?? empty;
  const {
    draft,
    phase: draftPhase,
    selection,
    notice,
    select,
    patch,
    insert,
    preset,
    edge,
    remove,
    apply,
  } = useRoleDraft(source, l, onApply);
  const [discardDraft, setDiscardDraft] = useState(null);
  const dialog = useRef(null);
  const first = useRef(null);
  const dirty = JSON.stringify(source) !== JSON.stringify(draft);
  const close = useCallback(() => {
    if (!readOnly && dirty && discardDraft !== draft) {
      setDiscardDraft(draft);
      return;
    }
    onClose();
  }, [dirty, discardDraft, draft, onClose, readOnly]);
  const cancel = useCallback(
    (event) => {
      event.preventDefault();
      close();
    },
    [close],
  );
  useEffect(() => {
    const element = dialog.current;
    if (!element?.open) element?.showModal();
    first.current?.focus();
    return () => {
      if (element?.open) element.close();
    };
  }, []);
  const graph = readOnly ? source : draft;
  const picked =
    graph.nodes.find(({ id }) => id === (selection ?? roleRun?.phaseId)) ?? graph.nodes[0];
  const phase = readOnly ? picked : draftPhase;
  const message =
    discardDraft === draft
      ? l("再次点击返回可放弃未保存的修改。", "Select Back again to discard unsaved changes.")
      : notice;
  return (
    <dialog
      ref={dialog}
      className="paseo-role-page"
      aria-labelledby="paseo-role-title"
      onCancel={cancel}
    >
      <div className="paseo-role-layout">
        <RoleHeading
          role={role}
          workflowName={workflowName}
          readOnly={readOnly}
          l={l}
          first={first}
          canApply={dirty && (draft.nodes.length > 0 || source.nodes.length > 0)}
          close={close}
          apply={apply}
        />
        {message && (
          <div className="paseo-role-notice" role="status">
            {message}
          </div>
        )}
        <div className={`paseo-role-body${readOnly ? " is-readonly" : ""}`}>
          {!readOnly && <RolePalette graph={graph} l={l} onInsert={insert} onPreset={preset} />}
          <RoleCanvas
            graph={graph}
            l={l}
            selected={phase?.id}
            activeId={roleRun?.phaseId}
            run={roleRun}
            runStatus={runStatus}
            readOnly={readOnly}
            onSelect={select}
          />
          <aside className="paseo-role-inspector" aria-label={l("节点详情", "Phase details")}>
            <h3>{l("节点详情", "Phase details")}</h3>
            {phase &&
              (readOnly ? (
                <PhaseResult
                  phase={phase}
                  l={l}
                  runtime={roleRun?.phases[phase.id]}
                  runStatus={runStatus}
                />
              ) : (
                <PhaseFields
                  key={phase.id}
                  phase={phase}
                  graph={graph}
                  l={l}
                  onPatch={patch}
                  onEdge={edge}
                  onRemove={remove}
                />
              ))}
          </aside>
        </div>
      </div>
    </dialog>
  );
}
