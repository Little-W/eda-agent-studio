import React, { useCallback, useState } from "react";
import { WorkbenchIcon } from "./studio-icons.jsx";
import { roleWords } from "./studio-role-workflow.jsx";
import { PaseoSelect } from "./studio-select.mjs";
import { portIssues, portTypes, nodePorts } from "../shared/port-model.ts";

export function canvasPortIssues(nodes, edges) {
  return portIssues(
    nodes,
    edges.map((edge) => (edge.condition === null ? { ...edge, condition: undefined } : edge)),
  );
}

const emptyPorts = { inputs: [], outputs: [] };
let nextRowId = 0;
function newRowId() {
  return ++nextRowId;
}

function PortList({ direction, ports, change, copy }) {
  const rows = ports[direction] ?? emptyPorts[direction];
  const input = direction === "inputs";
  const words = roleWords(copy);
  const [rowIds, setRowIds] = useState(() => rows.map(newRowId));
  const edit = useCallback(
    (event) => {
      const { name, value } = event.target;
      const [field, index] = name.split(":");
      change({
        ...ports,
        [direction]: rows.map((row, i) => (i === Number(index) ? { ...row, [field]: value } : row)),
      });
    },
    [change, direction, ports, rows],
  );
  const remove = useCallback(
    (event) => {
      const index = Number(event.currentTarget.value);
      setRowIds((ids) => ids.filter((_, i) => i !== index));
      change({ ...ports, [direction]: rows.filter((_, i) => i !== index) });
    },
    [change, direction, ports, rows],
  );
  const add = useCallback(() => {
    let index = rows.length + 1;
    const prefix = input ? "input" : "output";
    while (rows.some((row) => row.name === prefix + index)) index++;
    setRowIds((ids) => [...ids, newRowId()]);
    change({ ...ports, [direction]: [...rows, { name: prefix + index, type: "string" }] });
  }, [change, direction, input, ports, rows]);
  return (
    <section className="paseo-port-list">
      <h3>
        <WorkbenchIcon name={input ? "input" : "output"} />
        {input ? copy.portInputs : copy.portOutputs}
      </h3>
      <p className="paseo-field-help">
        {input
          ? words(
              "从上游节点接收数据。例如，measured 接收覆盖率数值，类型选择 number。",
              "Receive data from a preceding node. For coverage, use measured with type number.",
            )
          : words(
              "声明本节点返回的字段。例如，score 输出覆盖率，类型选择 number。",
              "Name a field returned by this node. For coverage, use score with type number.",
            )}
      </p>
      {rows.map((port, index) => (
        <div className="paseo-port-row" key={rowIds[index] ?? port.name}>
          <input
            aria-label={(input ? copy.inputName : copy.outputName) + " " + (index + 1)}
            placeholder={input ? "measured" : "score"}
            spellCheck={false}
            name={"name:" + index}
            value={port.name}
            onChange={edit}
          />
          <PaseoSelect
            aria-label={copy.portType + " " + (index + 1)}
            name={"type:" + index}
            value={port.type}
            onChange={edit}
          >
            {portTypes.map((type) => (
              <option key={type} value={type}>
                {type}
              </option>
            ))}
          </PaseoSelect>
          <button
            type="button"
            className="wf-btn is-ghost"
            aria-label={copy.removePort + " " + port.name}
            value={index}
            onClick={remove}
          >
            <WorkbenchIcon name="remove" />
          </button>
        </div>
      ))}
      <button type="button" className="wf-btn" onClick={add}>
        <WorkbenchIcon name="plus" />
        {input ? copy.addInput : copy.addOutput}
      </button>
    </section>
  );
}

function PortBinding({ nodes, edge, onPatch, copy }) {
  const bind = useCallback(
    (event) => onPatch({ [event.target.name]: event.target.value || undefined }),
    [onPatch],
  );
  const source = nodes.find((node) => node.id === edge.source);
  const target = nodes.find((node) => node.id === edge.target);
  return (
    <section className="paseo-port-list">
      <h3>
        <WorkbenchIcon name="route" />
        {copy.portBinding}
      </h3>
      <p className="paseo-field-help">
        {roleWords(copy)(
          "选择相同类型的输出和输入，例如从 score 传给 measured。仅控制执行顺序时，两端都不选择。",
          "Choose an output and input of the same type, such as score and measured. Leave both empty to pass control only.",
        )}
      </p>
      {[
        [source, "outputs", "sourcePort", copy.portOutputs],
        [target, "inputs", "targetPort", copy.portInputs],
      ].map(([node, direction, field, title]) => (
        <label key={field} className="wf-field">
          <span>
            {title} · {node?.data?.label || node?.id}
          </span>
          <PaseoSelect aria-label={title} value={edge[field] ?? ""} name={field} onChange={bind}>
            <option value="">{copy.noBinding}</option>
            {(node
              ? nodePorts(
                  node.kind === "proxy"
                    ? (nodes.find((n) => n.id === node.proxySourceId) ?? node)
                    : node,
                  direction,
                )
              : []
            ).map((port) => (
              <option key={port.name} value={port.name}>
                {port.name} · {port.type}
              </option>
            ))}
          </PaseoSelect>
        </label>
      ))}
    </section>
  );
}

export function resolveRoleNode(nodes, id) {
  const visited = new Set();
  let node = nodes?.find((entry) => entry.id === id);
  while (node?.kind === "proxy" && !visited.has(node.id)) {
    visited.add(node.id);
    const source = node.proxySourceId;
    node = nodes.find((entry) => entry.id === source);
  }
  return node?.kind === "agent" || node?.kind === "parent" ? node : undefined;
}

function roleSubgraphTarget(nodes, node) {
  if (node?.kind === "group" && node.data.dynamic === true) return { id: node.id, member: true };
  return { id: resolveRoleNode(nodes, node?.id)?.id, member: false };
}

function OpenRoleSubgraph({ action, copy, member = false }) {
  return (
    <button
      type="button"
      className="paseo-role-button paseo-role-inspector-entry"
      data-testid="paseo-open-role-subgraph"
      onClick={action}
    >
      {member
        ? roleWords(copy)("成员流程子图", "Member workflow subgraph")
        : roleWords(copy)("工作流程子图", "Role subgraph")}{" "}
      ›
    </button>
  );
}

function StageTitle({ node, copy, onPatch, locked }) {
  const title = roleWords(copy)("任务阶段名称", "Task stage title");
  const update = useCallback(
    (event) => onPatch({ stageTitle: event.currentTarget.value }),
    [onPatch],
  );
  if (!["group", "step"].includes(node?.kind)) return null;
  return (
    <label className="paseo-stage-title">
      <span>{title}</span>
      <input type="text" value={node.data.stageTitle ?? ""} disabled={locked} onChange={update} />
    </label>
  );
}

export function InspectorFields({
  copy,
  content,
  editor,
  nodes,
  edges,
  onPatch,
  locked,
  onOpenRoleWorkflow,
}) {
  const [tab, setTab] = useState("properties");
  const selectTab = useCallback((event) => setTab(event.currentTarget.value), []);
  const changePorts = useCallback((next) => onPatch({ ports: next }), [onPatch]);
  const node = nodes?.find((candidate) => candidate.id === editor?.nodeId);
  const { id: roleId, member } = roleSubgraphTarget(nodes, node);
  const openRole = useCallback(() => onOpenRoleWorkflow?.(roleId), [roleId, onOpenRoleWorkflow]);
  const showRole = Boolean(roleId && onOpenRoleWorkflow);
  const edge =
    editor?.kind === "edge" && edges?.find((candidate) => candidate.id === editor.data.id);
  const editablePorts =
    node &&
    ["agent", "parent", "step", "task", "resource", "group", "database"].includes(node.kind);
  if (!editablePorts && !edge) {
    if (!showRole) return content;
    return (
      <div className="paseo-inspector-page">
        <OpenRoleSubgraph action={openRole} copy={copy} />
        {content}
      </div>
    );
  }
  const ports = node?.data.ports ?? emptyPorts;
  const issues = canvasPortIssues(nodes, edges);
  return (
    <>
      <nav className="paseo-inspector-tabs" aria-label={copy.mobileProperties}>
        {[
          ["properties", copy.mobileProperties],
          ["ports", edge ? copy.portBinding : copy.nodePorts],
        ].map(([id, label]) => (
          <button key={id} type="button" aria-pressed={tab === id} value={id} onClick={selectTab}>
            {label}
          </button>
        ))}
      </nav>
      <div className="paseo-inspector-page" key={tab}>
        {showRole && <OpenRoleSubgraph action={openRole} copy={copy} member={member} />}
        {tab === "properties" ? (
          <>
            <StageTitle node={node} copy={copy} onPatch={onPatch} locked={locked} />
            {content}
          </>
        ) : (
          <fieldset className="paseo-port-fields" disabled={locked}>
            {edge ? (
              <PortBinding nodes={nodes} edge={edge} onPatch={onPatch} copy={copy} />
            ) : (
              ["inputs", "outputs"].map((direction) => (
                <PortList
                  key={node.id + direction}
                  direction={direction}
                  ports={ports}
                  copy={copy}
                  change={changePorts}
                />
              ))
            )}
          </fieldset>
        )}
      </div>
      {issues.length > 0 && (
        <div className="paseo-validation" role="alert">
          {issues.join("\n")}
        </div>
      )}
    </>
  );
}
