import {
  CONDITION_TYPES,
  NODE_HANDLES,
  NODE_KINDS,
  makeLineId,
  makeNodeId,
  newSubgraphNode,
  pairingTargetOf,
  stageLabel,
} from "../../graph/index.js";
import { WfError } from "../../orchestrator/errors.js";
import { OP_FIELD_SHAPES } from "../../prompts/texts/rule-patch-contract.js";
import { DEFAULT_OUTPUT_CONTRACT_TEXT } from "../../shared/protocol.js";
import { ROLE_SOURCE_ASSET_ID_FIELD } from "./types.js";
function badArgs(message) {
  throw new WfError(message, "WF_BAD_ARGS");
}
function resolveHandle(handle, kind, side) {
  const def = NODE_HANDLES[kind];
  const allowed = (side === "out" ? def?.outputs : def?.inputs) ?? [];
  if (!allowed.includes(handle)) {
    throw new WfError(
      `connect: node kind "${kind}" has no ${side === "out" ? "output" : "input"} handle "${handle}" (available: ${allowed.join("/") || "none"})`,
      "WF_GRAPH_INVALID",
    );
  }
  return handle;
}
export function cloneDoc(doc) {
  return {
    ...doc,
    nodes: JSON.parse(JSON.stringify(doc.nodes ?? [])),
    lines: JSON.parse(JSON.stringify(doc.lines ?? [])),
  };
}
function stageLabelOf(kind, mode) {
  return stageLabel(kind, mode);
}
function normalizeTaskNodeData(raw, fallbackLabel) {
  return {
    label: String(raw.label ?? "").trim() || fallbackLabel,
    content: raw.ports === undefined ? String(raw.content ?? "") : (raw.content ?? ""),
    ...(raw.ports === undefined ? {} : { ports: raw.ports }),
  };
}
export function ensureGroupConsistency(nodes, groupId, memberIds) {
  const group = nodes.find((node) => node.id === groupId);
  if (!group || group.kind !== "group") {
    throw new WfError(`WF_GRAPH_INVALID: Team not found: ${groupId}`, "WF_GRAPH_INVALID");
  }
  const unique = [...new Set(memberIds.map(String).filter(Boolean))];
  for (const memberId of unique) {
    const member = nodes.find((node) => node.id === memberId);
    if (!member)
      throw new WfError(`WF_GRAPH_INVALID: Team member not found: ${memberId}`, "WF_GRAPH_INVALID");
    if (member.kind !== "agent" && member.kind !== "parent") {
      throw new WfError(
        `WF_GRAPH_INVALID: a Team member must be a role node (${memberId} is ${member.kind})`,
        "WF_GRAPH_INVALID",
      );
    }
  }
  return nodes.map((node) => {
    if (node.id === groupId && node.kind === "group") {
      return { ...node, data: { ...node.data, memberIds: unique } };
    }
    if (node.kind === "agent" || node.kind === "parent") {
      const current = node.data.groupId ?? null;
      const next = unique.includes(node.id) ? groupId : current === groupId ? null : current;
      if (next === current) return node;
      return { ...node, data: { ...node.data, groupId: next } };
    }
    return node;
  });
}
function normalizeProxyData(raw) {
  const out = {};
  const label = raw?.label;
  if (label !== undefined && label !== null && String(label).trim())
    out.label = String(label).trim();
  return Object.keys(out).length > 0 ? out : undefined;
}
export const DEFAULT_ROLE_RETRY_LIMIT = 3;
export const PARENT_UNCONFIGURABLE_ROLE_FIELDS = [
  "reactLimit",
  "promptFilePath",
  "injectSystemPrompt",
  "injectToolSections",
  "sourceAssetId",
];
function stripParentUnconfigurableRoleFields(data) {
  const out = { ...data };
  for (const key of PARENT_UNCONFIGURABLE_ROLE_FIELDS) delete out[key];
  return out;
}
function roleSourceAssetIdOf(op) {
  const record = op;
  if (!(ROLE_SOURCE_ASSET_ID_FIELD in record)) return undefined;
  return String(record[ROLE_SOURCE_ASSET_ID_FIELD] ?? "").trim();
}
export function applyRoleNodeCreateDefaults(raw) {
  const data = raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {};
  const out = stripParentUnconfigurableRoleFields(data);
  if (
    typeof out.retryLimit !== "number" ||
    !Number.isFinite(out.retryLimit) ||
    out.retryLimit < 0
  ) {
    out.retryLimit = DEFAULT_ROLE_RETRY_LIMIT;
  }
  if (out.reactLimit === undefined) out.reactLimit = null;
  out.injectSystemPrompt = false;
  out.injectToolSections = false;
  return out;
}
export function applyRoleNodeOutputContractDefault(data, kind) {
  if (kind !== "agent") return data;
  if (data.outputSchema !== undefined && data.outputSchema !== null) return data;
  return { ...data, outputSchema: DEFAULT_OUTPUT_CONTRACT_TEXT };
}
export function normalizeRoleNodeData(raw) {
  const data = raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {};
  const presetId = data.presetId;
  return {
    ...data,
    label: data.label === undefined || data.label === null ? "" : String(data.label),
    systemPrompt:
      data.systemPrompt === undefined || data.systemPrompt === null
        ? ""
        : String(data.systemPrompt),
    provider: data.provider === undefined || data.provider === null ? "" : String(data.provider),
    model: data.model === undefined || data.model === null ? "" : String(data.model),
    presetId:
      presetId === undefined || presetId === null || String(presetId).trim() === ""
        ? null
        : String(presetId),
    retryLimit: typeof data.retryLimit === "number" ? data.retryLimit : DEFAULT_ROLE_RETRY_LIMIT,
    reactLimit: data.reactLimit ?? null,
    inputSchema:
      data.inputSchema === undefined || data.inputSchema === null ? "" : String(data.inputSchema),
    outputSchema:
      data.outputSchema === undefined || data.outputSchema === null
        ? ""
        : String(data.outputSchema),
    injectSystemPrompt: data.injectSystemPrompt !== false,
    injectToolSections: data.injectToolSections !== false,
    groupId: data.groupId ?? null,
  };
}
function emptyOpOutcome() {
  return {
    createdNodeIds: [],
    removedNodeIds: [],
    updatedNodeIds: [],
    connectedLineIds: [],
    disconnectedLineIds: [],
  };
}
function rejectParentSelfEdit(nodeId, opName) {
  throw new WfError(
    `WF_PARENT_SELF_EDIT: ${opName}: the parent-agent node "${nodeId}" can only be adjusted by the user on the canvas; ` +
      "the parent agent must not orchestrate itself — coordinate child nodes with wf_run_node / wf_send_message instead",
    "WF_PARENT_SELF_EDIT",
  );
}
function assertNotParentNode(doc, nodeId, opName) {
  const node = doc.nodes.find((item) => item.id === nodeId);
  if (node?.kind === "parent") rejectParentSelfEdit(nodeId, opName);
}
function assertNoParentEndpoint(doc, source, target, opName) {
  for (const nodeId of [source, target]) {
    if (doc.nodes.some((item) => item.id === nodeId && item.kind === "parent"))
      rejectParentSelfEdit(nodeId, opName);
  }
}
function applyGraphOpsInPlace(doc, ops, mode, outcome, templateEditing = false) {
  for (const op of ops) {
    switch (op.op) {
      case "create_node": {
        const opTop = op;
        const hasNodeObject =
          opTop.node !== undefined &&
          opTop.node !== null &&
          typeof opTop.node === "object" &&
          !Array.isArray(opTop.node);
        if (!hasNodeObject) {
          const flattened = "kind" in opTop || "data" in opTop;
          badArgs(
            `create_node: missing the node object${flattened ? " (kind/data was written directly on the op instead of inside node)" : ""}; correct shape: ${OP_FIELD_SHAPES.create_node}`,
          );
        }
        const raw = opTop.node;
        const rawKind = String(raw.kind ?? "").trim();
        if (!rawKind) {
          badArgs(
            `create_node: node.kind is required; correct shape: ${OP_FIELD_SHAPES.create_node}`,
          );
        }
        const kind = rawKind === "file" ? "task" : rawKind;
        if (!NODE_KINDS.includes(kind)) {
          throw new WfError(
            `WF_GRAPH_INVALID: create_node: invalid node kind "${kind}" (allowed: ${NODE_KINDS.join("/")})`,
            "WF_GRAPH_INVALID",
          );
        }
        const id = String(raw.id ?? "").trim() || makeNodeId();
        if (kind === "parent" && !templateEditing) rejectParentSelfEdit(id, "create_node");
        if (doc.nodes.some((node) => node.id === id)) {
          throw new WfError(
            `WF_GRAPH_INVALID: create_node: node id already exists "${id}"`,
            "WF_GRAPH_INVALID",
          );
        }
        const position = raw.position ?? { x: 0, y: 0 };
        const node = {
          ...raw,
          id,
          kind,
          position: { x: Number(position?.x) || 0, y: Number(position?.y) || 0 },
        };
        if (node.kind === "start" || node.kind === "end" || node.kind === "pause") {
          node.data = { label: stageLabelOf(node.kind, mode) };
        } else if (node.kind === "parent" || node.kind === "agent") {
          const withCreateDefaults = applyRoleNodeCreateDefaults(raw.data);
          const data = normalizeRoleNodeData(
            applyRoleNodeOutputContractDefault(withCreateDefaults, node.kind),
          );
          const sourceAssetId = roleSourceAssetIdOf(op);
          if (sourceAssetId) data.sourceAssetId = sourceAssetId;
          node.data = data;
        }
        if (node.kind === "proxy") {
          const sourceId = String(raw.proxySourceId ?? "");
          const source = doc.nodes.find((item) => item.id === sourceId);
          if (!source || (source.kind !== "agent" && source.kind !== "parent")) {
            throw new WfError(
              `WF_GRAPH_INVALID: create_node: a proxy node must reference an existing role node (${sourceId || "proxySourceId not provided"})`,
              "WF_GRAPH_INVALID",
            );
          }
          const proxyData = normalizeProxyData(raw.data ?? {});
          if (proxyData) node.data = proxyData;
          else delete node.data;
        }
        if (node.kind === "step") {
          const data = raw.data ?? {};
          node.data = {
            label: String(data.label ?? node.id),
            ...(data.content !== undefined ? { content: String(data.content) } : {}),
          };
        }
        if (node.kind === "subgraph") {
          const data = raw.data ?? {};
          const seeded = newSubgraphNode(String(data.label ?? id), mode, { x: 0, y: 0 }).data;
          node.data = {
            ...seeded,
            ...data,
            graph: data.graph && typeof data.graph === "object" ? data.graph : seeded.graph,
          };
        }
        if (node.kind === "group") {
          const data = raw.data ?? {};
          node.data = {
            label: String(data.label ?? node.id),
            collabPrompt: String(data.collabPrompt ?? ""),
            memberIds: [],
            dynamic: data.dynamic === true,
            maxMembers: Number(data.maxMembers ?? 4),
            memberRolePrompt: String(data.memberRolePrompt ?? ""),
            size: data.size ?? { w: 300, h: 220 },
          };
        }
        if (node.kind === "task" || node.kind === "resource") {
          node.data = normalizeTaskNodeData(raw.data ?? {}, id);
        }
        if (raw.data?.ports !== undefined) node.data = { ...node.data, ports: raw.data.ports };
        doc.nodes.push(node);
        outcome.createdNodeIds.push(id);
        break;
      }
      case "remove_node": {
        const nodeId = String(op.nodeId ?? "").trim();
        if (!nodeId)
          badArgs(`remove_node: nodeId is required; correct shape: ${OP_FIELD_SHAPES.remove_node}`);
        const node = doc.nodes.find((item) => item.id === nodeId);
        if (!node)
          throw new WfError(
            `WF_GRAPH_INVALID: remove_node: node not found "${nodeId}"`,
            "WF_GRAPH_INVALID",
          );
        if (!templateEditing) assertNotParentNode(doc, nodeId, "remove_node");
        const cascade = op.cascade !== false;
        const removed = new Set([nodeId]);
        if (cascade) {
          for (const item of doc.nodes) {
            if (item.kind === "proxy" && item.proxySourceId === nodeId) removed.add(item.id);
          }
        }
        doc.lines = doc.lines.filter(
          (line) => !removed.has(line.source) && !removed.has(line.target),
        );
        doc.nodes = doc.nodes.filter((item) => !removed.has(item.id));
        doc.nodes = doc.nodes.map((item) => {
          if (item.kind !== "group") return item;
          const members = (item.data.memberIds ?? []).filter((memberId) => !removed.has(memberId));
          return members.length === (item.data.memberIds ?? []).length
            ? item
            : { ...item, data: { ...item.data, memberIds: members } };
        });
        if (node.kind === "group") {
          doc.nodes = doc.nodes.map((item) => {
            if (item.kind !== "agent" && item.kind !== "parent") return item;
            return item.data.groupId === nodeId
              ? { ...item, data: { ...item.data, groupId: null } }
              : item;
          });
        }
        outcome.removedNodeIds.push(...removed);
        break;
      }
      case "update_node_data": {
        const nodeId = String(op.nodeId ?? "").trim();
        if (!nodeId)
          badArgs(
            `update_node_data: nodeId is required; correct shape: ${OP_FIELD_SHAPES.update_node_data}`,
          );
        const node = doc.nodes.find((item) => item.id === nodeId);
        if (!node)
          throw new WfError(
            `WF_GRAPH_INVALID: update_node_data: node not found "${nodeId}"`,
            "WF_GRAPH_INVALID",
          );
        if (!templateEditing) assertNotParentNode(doc, nodeId, "update_node_data");
        if (node.kind === "start" || node.kind === "end" || node.kind === "pause") {
          throw new WfError(
            `WF_GRAPH_INVALID: update_node_data: stage-node properties (${node.kind}) are locked; only the label can change and it is system-managed`,
            "WF_GRAPH_INVALID",
          );
        }
        const isRoleNode = node.kind === "parent" || node.kind === "agent";
        const rawPatch = { ...(op.data ?? {}) };
        delete rawPatch.kind;
        const patch = isRoleNode ? stripParentUnconfigurableRoleFields(rawPatch) : rawPatch;
        if (node.kind === "proxy") {
          let nextProxySourceId;
          if ("proxySourceId" in patch) {
            const sourceId = String(patch.proxySourceId ?? "");
            const source = doc.nodes.find((item) => item.id === sourceId);
            if (!source || (source.kind !== "agent" && source.kind !== "parent")) {
              throw new WfError(
                `WF_GRAPH_INVALID: update_node_data: a proxy node must reference an existing role node (${sourceId})`,
                "WF_GRAPH_INVALID",
              );
            }
            nextProxySourceId = sourceId;
          }
          const merged = { ...(node.data ?? {}), ...patch };
          const proxyData = normalizeProxyData(merged);
          if (nextProxySourceId !== undefined) node.proxySourceId = nextProxySourceId;
          if (proxyData) node.data = proxyData;
          else delete node.data;
        } else if (
          node.kind === "task" ||
          node.kind === "resource" ||
          String(node.kind ?? "") === "file"
        ) {
          const target = node;
          if (target.kind === "file") target.kind = "task";
          target.data = normalizeTaskNodeData({ ...(target.data ?? {}), ...patch }, nodeId);
        } else {
          const target = node;
          const preservedMemberIds = node.kind === "group" ? target.data?.memberIds : undefined;
          const next = { ...(target.data ?? {}), ...patch };
          delete next.memberIds;
          if (node.kind === "group") {
            next.memberIds = Array.isArray(preservedMemberIds) ? preservedMemberIds : [];
          }
          target.data = isRoleNode ? normalizeRoleNodeData(next) : next;
          if (isRoleNode) {
            const sourceAssetId = roleSourceAssetIdOf(op);
            if (sourceAssetId !== undefined) {
              if (sourceAssetId) target.data.sourceAssetId = sourceAssetId;
              else delete target.data.sourceAssetId;
            }
          }
        }
        outcome.updatedNodeIds.push(nodeId);
        break;
      }
      case "connect": {
        const opc = op;
        if (opc.from !== undefined || opc.to !== undefined) {
          badArgs(
            `connect: the endpoint fields are source/target (not from/to); correct shape: ${OP_FIELD_SHAPES.connect}`,
          );
        }
        const source = String(opc.source ?? "").trim();
        const target = String(opc.target ?? "").trim();
        if (!source || !target) {
          badArgs(
            `connect: source/target are required (received source=${JSON.stringify(opc.source ?? null)}, target=${JSON.stringify(opc.target ?? null)}); ` +
              `correct shape: ${OP_FIELD_SHAPES.connect}`,
          );
        }
        const sourceNode = doc.nodes.find((item) => item.id === source);
        const targetNode = doc.nodes.find((item) => item.id === target);
        if (!sourceNode) {
          throw new WfError(
            `WF_GRAPH_INVALID: connect: source node not found "${source}" (node ids come from the orchestration directive or the wf_org_catalog workflow skeleton)`,
            "WF_GRAPH_INVALID",
          );
        }
        if (!targetNode) {
          throw new WfError(
            `WF_GRAPH_INVALID: connect: target node not found "${target}" (node ids come from the orchestration directive or the wf_org_catalog workflow skeleton)`,
            "WF_GRAPH_INVALID",
          );
        }
        if (!templateEditing) assertNoParentEndpoint(doc, source, target, "connect");
        const sourceHandle = resolveHandle(
          String(opc.sourceHandle ?? "").trim() || "flow-out",
          sourceNode.kind,
          "out",
        );
        const targetHandle = resolveHandle(
          String(opc.targetHandle ?? "").trim() || "flow-in",
          targetNode.kind,
          "in",
        );
        const expectedTarget = pairingTargetOf(sourceHandle);
        if (targetHandle !== expectedTarget) {
          throw new WfError(
            `WF_GRAPH_INVALID: connect: ${sourceHandle} can only connect ${expectedTarget} (received ${targetHandle})`,
            "WF_GRAPH_INVALID",
          );
        }
        const rawCondition = opc.condition;
        const { sourcePort, targetPort } = opc;
        if (
          (sourcePort !== undefined || targetPort !== undefined) &&
          (typeof sourcePort !== "string" || typeof targetPort !== "string")
        ) {
          badArgs("connect: sourcePort and targetPort must both be strings.");
        }
        let conditionType = "";
        let conditionLabel;
        if (rawCondition !== undefined && rawCondition !== null) {
          if (typeof rawCondition === "string") {
            conditionType = rawCondition.trim();
          } else if (typeof rawCondition === "object" && !Array.isArray(rawCondition)) {
            const box = rawCondition;
            conditionType = String(box.type ?? "").trim();
            if (box.label !== undefined && box.label !== null) conditionLabel = String(box.label);
          }
          if (!CONDITION_TYPES.includes(conditionType)) {
            badArgs(
              `connect: condition.type must be ${CONDITION_TYPES.join("/")} (received ${JSON.stringify(conditionType)}); ` +
                `omitting type silently degrades a condition line into a plain flow line; correct shape: ${OP_FIELD_SHAPES.connect}`,
            );
          }
          if (conditionType === "content" && !conditionLabel?.trim()) {
            badArgs(
              `connect: condition.type='content' requires a label (the condition text); correct shape: ${OP_FIELD_SHAPES.connect}`,
            );
          }
        }
        if (
          doc.lines.some(
            (line) =>
              line.source === source &&
              line.target === target &&
              line.sourceHandle === sourceHandle &&
              line.targetHandle === targetHandle &&
              line.sourcePort === sourcePort &&
              line.targetPort === targetPort,
          )
        ) {
          throw new WfError(
            "WF_GRAPH_INVALID: connect: this line already exists (duplicate line)",
            "WF_GRAPH_INVALID",
          );
        }
        const lineId = makeLineId();
        doc.lines.push({
          id: lineId,
          source,
          target,
          sourceHandle: sourceHandle,
          targetHandle: targetHandle,
          ...(sourcePort === undefined ? {} : { sourcePort, targetPort }),
          ...(conditionType
            ? {
                condition: {
                  type: conditionType,
                  ...(conditionLabel ? { label: conditionLabel } : {}),
                },
              }
            : {}),
        });
        outcome.connectedLineIds.push(lineId);
        break;
      }
      case "disconnect": {
        const before = doc.lines.length;
        if (op.lineId) {
          const line = doc.lines.find((item) => item.id === op.lineId);
          if (line && !templateEditing)
            assertNoParentEndpoint(doc, line.source, line.target, "disconnect");
        } else if (op.key) {
          if (!templateEditing)
            assertNoParentEndpoint(doc, op.key.source, op.key.target, "disconnect");
        }
        let next;
        if (op.lineId) {
          next = doc.lines.filter((line) => line.id !== op.lineId);
        } else if (op.key) {
          const key = op.key;
          next = doc.lines.filter(
            (line) =>
              !(
                line.source === key.source &&
                line.target === key.target &&
                line.sourceHandle === key.sourceHandle &&
                line.targetHandle === key.targetHandle &&
                line.sourcePort === key.sourcePort &&
                line.targetPort === key.targetPort
              ),
          );
        } else {
          badArgs(
            `disconnect: lineId or key (all four endpoint fields) is required; correct shape: ${OP_FIELD_SHAPES.disconnect}`,
          );
        }
        if (next.length === before) {
          throw new WfError(
            "WF_GRAPH_INVALID: disconnect: no matching line found (lines come from the orchestration directive topology or the wf_org_catalog workflow skeleton)",
            "WF_GRAPH_INVALID",
          );
        }
        doc.lines = next;
        break;
      }
      case "create_group": {
        const groupId = String(op.groupId ?? "").trim();
        if (!groupId)
          badArgs(
            `create_group: groupId is required; correct shape: ${OP_FIELD_SHAPES.create_group}`,
          );
        if (doc.nodes.some((item) => item.id === groupId)) {
          throw new WfError(
            `WF_GRAPH_INVALID: create_group: node id already exists "${groupId}"`,
            "WF_GRAPH_INVALID",
          );
        }
        const withGroup = [
          ...doc.nodes,
          {
            id: groupId,
            kind: "group",
            position: { x: 0, y: 0 },
            data: {
              label: String(op.label ?? groupId),
              collabPrompt: String(op.collabPrompt ?? ""),
              memberIds: [],
              dynamic: op.dynamic === true,
              maxMembers: Number(op.maxMembers ?? 4),
              memberRolePrompt: String(op.memberRolePrompt ?? ""),
              size: { w: 300, h: 220 },
            },
          },
        ];
        doc.nodes =
          Array.isArray(op.memberIds) && op.memberIds.length > 0
            ? ensureGroupConsistency(withGroup, groupId, op.memberIds)
            : withGroup;
        outcome.createdNodeIds.push(groupId);
        break;
      }
      case "set_group_members": {
        const groupId = String(op.groupId ?? "").trim();
        if (!groupId)
          badArgs(
            `set_group_members: groupId is required; correct shape: ${OP_FIELD_SHAPES.set_group_members}`,
          );
        if (!Array.isArray(op.memberIds)) {
          badArgs(
            `set_group_members: memberIds must be an array (pass [] explicitly to clear members); correct shape: ${OP_FIELD_SHAPES.set_group_members}`,
          );
        }
        doc.nodes = ensureGroupConsistency(doc.nodes, groupId, op.memberIds);
        outcome.updatedNodeIds.push(groupId);
        break;
      }
      default: {
        throw new WfError(
          `WF_GRAPH_INVALID: unknown graph op: ${String(op.op)}`,
          "WF_GRAPH_INVALID",
        );
      }
    }
  }
}
export function applyGraphOps(input) {
  const doc = cloneDoc(input.doc);
  const outcome = emptyOpOutcome();
  const mode = doc.mode === "mode2" ? "mode2" : "mode1";
  applyGraphOpsInPlace(doc, input.ops ?? [], mode, outcome, input.scope === "template");
  return { doc, ...outcome };
}
export function applyGraphOpsTolerant(input) {
  const errors = [];
  const outcome = emptyOpOutcome();
  const doc = cloneDoc(input.doc);
  const mode = doc.mode === "mode2" ? "mode2" : "mode1";
  const ops = input.ops ?? [];
  for (let index = 0; index < ops.length; index += 1) {
    if (input.skipped?.has(index)) continue;
    const op = ops[index];
    try {
      applyGraphOpsInPlace(doc, [op], mode, outcome, input.scope === "template");
    } catch (error) {
      if (!(error instanceof WfError)) throw error;
      errors.push({
        index,
        op: String(op?.op ?? ""),
        code: String(error.code ?? ""),
        message: error.message,
      });
    }
  }
  return { result: { doc, ...outcome }, errors };
}
