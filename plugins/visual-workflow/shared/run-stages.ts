import { orderedRolePhases, readRoleWorkflow, roleWorkflow } from "./role-workflow.js";
import { node as nodeSchema, type Graph, type Node, type Run } from "./workflows.js";

const roleName =
  /(?:工程师|评审员|架构师|设计师|负责人|\b(?:agent|role|engineer|developer|reviewer|architect))\s*\d*$/i;

export function taskStageTitle(node: Node) {
  const title = typeof node.data.stageTitle === "string" ? node.data.stageTitle.trim() : "";
  if (title) return title;
  const label = typeof node.data.label === "string" ? node.data.label.trim() : "";
  const review = /^(?:Leader|主代理|协调智能体)\s*·\s*(.+)$/i.exec(label)?.[1];
  if (review) return review;
  if (label && !roleName.test(label)) return label;
  const workflow = readRoleWorkflow(node);
  return (workflow && orderedRolePhases(workflow)[0]?.title) || "Workflow stage";
}

export function teamRoleWorkflow(team: Node) {
  const result = roleWorkflow.safeParse(team.data.memberRoleWorkflow);
  return result.success ? result.data : undefined;
}

export function workflowNodeIndex(nodes: readonly Node[]) {
  const index = new Map(nodes.map((node) => [node.id, node]));
  for (const node of nodes) {
    const graph = node.data.graph;
    if (node.kind !== "subgraph" || !graph || typeof graph !== "object" || Array.isArray(graph))
      continue;
    if (!Array.isArray(graph.nodes)) continue;
    for (const value of graph.nodes) {
      const inner = nodeSchema.safeParse(value);
      if (inner.success) {
        const id = `${node.id}__${inner.data.id}`;
        index.set(id, { ...inner.data, id });
      }
    }
  }
  return index;
}

export function runtimeNodeId(node: Node, run: Run) {
  if (node.kind !== "proxy") return node.id;
  if (!run.managed) return node.proxySourceId ?? node.id;
  const reference = node.data.autoLayoutReference;
  return reference &&
    typeof reference === "object" &&
    !Array.isArray(reference) &&
    typeof reference.originalId === "string"
    ? reference.originalId
    : node.id;
}

export function workflowDiagramGraph(graph: Graph): Graph {
  const lines = graph.lines.filter(
    ({ sourceHandle, targetHandle }) => sourceHandle === "flow-out" && targetHandle === "flow-in",
  );
  const connected = new Set(lines.flatMap(({ source, target }) => [source, target]));
  return { ...graph, lines, nodes: graph.nodes.filter(({ id }) => connected.has(id)) };
}

export function findRunRole(run: Run, nodeId: string, groupId?: string) {
  const nodes = workflowNodeIndex(run.template.nodes);
  const node = nodes.get(nodeId);
  const group = groupId ? nodes.get(groupId) : undefined;
  const member = groupId ? run.managed?.groups[groupId]?.members[nodeId] : undefined;
  const workflow = node ? readRoleWorkflow(node) : group && teamRoleWorkflow(group);
  if (!workflow || (!node && !group)) return undefined;
  const step = groupId ? run.groupAgents[groupId]?.[nodeId] : run.steps[nodeId];
  return { label: String(node?.data.label ?? member?.label ?? nodeId), workflow, step };
}
