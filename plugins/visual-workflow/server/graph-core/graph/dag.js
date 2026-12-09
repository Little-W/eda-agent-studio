import { channelIn, channelOut } from "./model.js";
export function isFlowLine(line) {
  return line?.sourceHandle === channelOut("flow") && line?.targetHandle === channelIn("flow");
}
export function buildFlowDag(nodes, lines) {
  const nodeIds = (nodes ?? []).map((node) => node.id);
  const known = new Set(nodeIds);
  const adjacency = new Map(nodeIds.map((id) => [id, []]));
  const incoming = new Map(nodeIds.map((id) => [id, []]));
  const edges = [];
  for (const line of lines ?? []) {
    if (!isFlowLine(line)) continue;
    if (!known.has(line.source) || !known.has(line.target)) continue;
    edges.push({ id: line.id, source: line.source, target: line.target });
    const out = adjacency.get(line.source);
    if (!out.includes(line.target)) out.push(line.target);
    const inc = incoming.get(line.target);
    if (!inc.includes(line.source)) inc.push(line.source);
  }
  return { nodeIds, adjacency, incoming, edges };
}
export function flowAliasIds(nodes) {
  const byId = new Map((nodes ?? []).map((node) => [node.id, node]));
  return new Map(
    (nodes ?? [])
      .filter(
        (node) =>
          node.kind === "proxy" && ["agent", "parent"].includes(byId.get(node.proxySourceId)?.kind),
      )
      .map((node) => [node.id, node.proxySourceId]),
  );
}
export function buildExecutionFlowDag(nodes, lines) {
  const aliases = flowAliasIds(nodes);
  return buildFlowDag(
    (nodes ?? []).filter((node) => !aliases.has(node.id)),
    (lines ?? []).map((line) => ({
      ...line,
      source: aliases.get(line.source) ?? line.source,
      target: aliases.get(line.target) ?? line.target,
    })),
  );
}
export function reachableFlowIds(dag, entries) {
  const visited = new Set(entries),
    queue = [...visited];
  for (let cursor = 0; cursor < queue.length; cursor++) {
    for (const next of dag.adjacency.get(queue[cursor]) ?? []) {
      if (!visited.has(next)) {
        visited.add(next);
        queue.push(next);
      }
    }
  }
  return visited;
}
export function detectCycleNodes(dag) {
  const WHITE = 0;
  const GRAY = 1;
  const BLACK = 2;
  const color = new Map(dag.nodeIds.map((id) => [id, WHITE]));
  const inCycle = new Set();
  for (const start of dag.nodeIds) {
    if (color.get(start) !== WHITE) continue;
    const stack = [{ id: start, index: 0 }];
    color.set(start, GRAY);
    while (stack.length > 0) {
      const frame = stack[stack.length - 1];
      const neighbours = dag.adjacency.get(frame.id) ?? [];
      if (frame.index >= neighbours.length) {
        color.set(frame.id, BLACK);
        stack.pop();
        continue;
      }
      const next = neighbours[frame.index];
      frame.index += 1;
      const state = color.get(next);
      if (state === GRAY) {
        let marking = false;
        for (const item of stack) {
          if (item.id === next) marking = true;
          if (marking) inCycle.add(item.id);
        }
        inCycle.add(next);
        continue;
      }
      if (state === WHITE) {
        color.set(next, GRAY);
        stack.push({ id: next, index: 0 });
      }
    }
  }
  return inCycle;
}
export function computeFlowLayers(dag, excluded = new Set()) {
  const layers = new Map();
  const indegree = new Map();
  const allowed = new Set(dag.nodeIds.filter((id) => !excluded.has(id)));
  for (const id of allowed) {
    const sources = (dag.incoming.get(id) ?? []).filter((source) => allowed.has(source));
    indegree.set(id, sources.length);
  }
  const queue = [...allowed].filter((id) => (indegree.get(id) ?? 0) === 0);
  for (const id of queue) layers.set(id, 0);
  let cursor = 0;
  while (cursor < queue.length) {
    const id = queue[cursor];
    cursor += 1;
    for (const next of dag.adjacency.get(id) ?? []) {
      if (!allowed.has(next)) continue;
      layers.set(next, Math.max(layers.get(next) ?? 0, (layers.get(id) ?? 0) + 1));
      const left = (indegree.get(next) ?? 0) - 1;
      indegree.set(next, left);
      if (left === 0) queue.push(next);
    }
  }
  return layers;
}
export function maxLayerWidth(layers, unitIds) {
  const counts = new Map();
  for (const id of unitIds) {
    const layer = layers.get(id);
    if (layer === undefined) continue;
    counts.set(layer, (counts.get(layer) ?? 0) + 1);
  }
  let max = 0;
  for (const count of counts.values()) max = Math.max(max, count);
  return max;
}
