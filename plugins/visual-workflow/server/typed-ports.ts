import { nodePorts, type Port, type PortType } from "../shared/port-model.js";
import type { Edge, Node, Run, Step } from "../shared/workflows.js";

type Values = NonNullable<Step["outputs"]>;
type Value = Values[string];
type PortEdge = Edge & { sourcePort: string; targetPort: string };

export class PortValueError extends Error {}

export function hasNamedPorts(edge: Edge): edge is PortEdge {
  return edge.sourcePort !== undefined && edge.targetPort !== undefined;
}

function isJson(value: unknown): value is Value {
  if (value === null || typeof value === "string" || typeof value === "boolean") return true;
  if (typeof value === "number") return Number.isFinite(value);
  if (Array.isArray(value)) return value.every(isJson);
  return typeof value === "object" && Object.values(value).every(isJson);
}

function matches(value: unknown, type: PortType): value is Value {
  if (type === "json") return isJson(value);
  if (type === "number") return typeof value === "number" && Number.isFinite(value);
  return typeof value === type;
}

function readJson(value: string): unknown {
  try {
    return JSON.parse(value) as unknown;
  } catch (error) {
    if (error instanceof SyntaxError) return undefined;
    throw error;
  }
}

function own(value: unknown, key: string): unknown {
  if (
    value !== null &&
    typeof value === "object" &&
    !Array.isArray(value) &&
    Object.hasOwn(value, key)
  )
    return Reflect.get(value, key);
}

function validatedOutputs(node: Node, ports: Port[], read: (port: Port) => unknown): Values {
  return Object.fromEntries(
    ports.map((port) => {
      const value = read(port);
      if (!matches(value, port.type)) {
        throw new PortValueError(
          `Node ${node.id} must produce output "${port.name}" of type ${port.type}.`,
        );
      }
      return [port.name, value];
    }),
  );
}

export function agentPortOutputs(node: Node, text: string): Values | undefined {
  const ports = nodePorts(node, "outputs");
  if (!ports.length) return;
  const content = text
    .trim()
    .replace(/^(?:\*\*)?(?:PASS|FAIL)(?:\*\*)?\s*\r?\n/i, "")
    .trim();
  const fenced = /^\x60{3}(?:json)?[^\S\r\n]*\r?\n([\s\S]*?)\r?\n\x60{3}$/i.exec(content);
  const parsed = readJson(fenced?.[1] ?? content);
  return validatedOutputs(node, ports, ({ name }) => own(parsed, name));
}

export function staticPortOutputs(
  node: Node,
  inputs: Values,
  value: Value | undefined,
  members: Values[] = [],
): Values | undefined {
  const ports = nodePorts(node, "outputs");
  if (!ports.length) return;
  const decoded = typeof value === "string" ? readJson(value.trim()) : value;
  return validatedOutputs(node, ports, ({ name, type }) => {
    const supplied = members.filter((member) => Object.hasOwn(member, name));
    if (supplied.length > 1) {
      throw new PortValueError(`Several members of ${node.id} produced output "${name}".`);
    }
    if (supplied[0]) return supplied[0][name];
    if (Object.hasOwn(inputs, name)) return inputs[name];
    const field = own(decoded, name);
    if (field !== undefined) return field;
    if (ports.length !== 1) return undefined;
    if (type === "string" && typeof value === "string") return value;
    return decoded === undefined ? value : decoded;
  });
}

function validateDependencyCycles(
  waits: ReadonlyMap<string, ReadonlySet<string>>,
  forward: Edge[],
  reachable: ReadonlySet<string>,
) {
  if (waits.size === 0) return;
  const predecessors = new Map([...waits].map(([id, dependencies]) => [id, new Set(dependencies)]));
  for (const line of forward) {
    if (!reachable.has(line.source) || !reachable.has(line.target)) continue;
    const earlier = predecessors.get(line.target) ?? new Set<string>();
    earlier.add(line.source);
    predecessors.set(line.target, earlier);
  }
  const visiting = new Set<string>();
  const visited = new Set<string>();
  function visit(id: string) {
    if (visiting.has(id))
      throw new Error(`Named ports form a data dependency cycle at node ${id}.`);
    if (visited.has(id)) return;
    visiting.add(id);
    for (const predecessor of predecessors.get(id) ?? []) visit(predecessor);
    visiting.delete(id);
    visited.add(id);
  }
  for (const id of reachable) visit(id);
}

export function compilePortPlan(
  nodes: ReadonlyMap<string, Node>,
  edges: Edge[],
  forward: Edge[],
  reachable: ReadonlySet<string>,
) {
  const incoming = new Map<string, PortEdge[]>();
  const stageOf = new Map([...reachable].map((id) => [id, id]));
  for (const id of reachable) {
    const node = nodes.get(id);
    if (node?.kind === "group" && Array.isArray(node.data.memberIds)) {
      for (const member of node.data.memberIds)
        if (typeof member === "string") stageOf.set(member, id);
    }
  }
  for (const edge of edges.filter(hasNamedPorts)) {
    const collection = incoming.get(edge.target) ?? [];
    collection.push(edge);
    incoming.set(edge.target, collection);
  }
  const waits = new Map<string, Set<string>>();
  function collect(source: string, previous: ReadonlySet<string>): string[] {
    const stage = stageOf.get(source);
    if (stage) return [stage];
    if (previous.has(source)) throw new Error(`Named ports form a data cycle at node ${source}.`);
    const kind = nodes.get(source)?.kind;
    if (kind === "agent" || kind === "parent" || kind === "group")
      throw new Error(`Named output source ${source} must be part of the execution flow.`);
    const next = new Set([...previous, source]);
    return (incoming.get(source) ?? []).flatMap((edge) => collect(edge.source, next));
  }
  for (const [target, stage] of stageOf) {
    for (const edge of incoming.get(target) ?? []) {
      if (edge.sourceHandle === "flow-out") continue;
      const required = waits.get(stage) ?? new Set<string>();
      for (const predecessor of collect(edge.source, new Set())) required.add(predecessor);
      waits.set(stage, required);
    }
  }
  validateDependencyCycles(waits, forward, reachable);
  return { incoming, stageOf, waits };
}

export type PortPlan = ReturnType<typeof compilePortPlan>;

export function inputsFor(
  run: Run,
  nodes: ReadonlyMap<string, Node>,
  ports: PortPlan,
  target: string,
  inherited: Values = {},
): Values {
  const values = new Map(Object.entries(inherited));
  for (const edge of ports.incoming.get(target) ?? []) {
    const value = valueOn(run, nodes, ports, edge);
    if (value === undefined) continue;
    if (values.has(edge.targetPort)) {
      throw new PortValueError(
        `Several active edges supply input "${edge.targetPort}" on ${target}.`,
      );
    }
    values.set(edge.targetPort, value);
  }
  const node = nodes.get(target);
  for (const port of node ? nodePorts(node, "inputs") : []) {
    if (values.has(port.name) && !matches(values.get(port.name), port.type))
      throw new PortValueError(`Node ${target} input "${port.name}" needs type ${port.type}.`);
  }
  return Object.fromEntries(values);
}

function valueOn(
  run: Run,
  nodes: ReadonlyMap<string, Node>,
  ports: PortPlan,
  edge: PortEdge,
): Value | undefined {
  const flow = edge.sourceHandle === "flow-out";
  if (flow && run.forced.includes(edge.target) && Object.hasOwn(run.feedbackPorts ?? {}, edge.id)) {
    return run.feedbackPorts?.[edge.id];
  }
  if (flow && run.links[edge.id] !== true) return;
  const stage = ports.stageOf.get(edge.source);
  if (stage) {
    const step = stage === edge.source ? run.steps[stage] : run.groupAgents[stage]?.[edge.source];
    if (!flow && !finishedContext(step)) return;
    return requiredPortValue(edge, step?.outputs);
  }
  const source = nodes.get(edge.source);
  const output =
    source &&
    staticPortOutputs(
      source,
      inputsFor(run, nodes, ports, source.id),
      source.data.content ?? (source.kind === "database" ? source.data.localPath : undefined),
    );
  return requiredPortValue(edge, output);
}

function finishedContext(step?: Step) {
  return step?.status === "complete" || (step?.status === "failed" && step.outputs !== undefined);
}

function requiredPortValue(edge: PortEdge, output?: Values) {
  if (!output || !Object.hasOwn(output, edge.sourcePort)) {
    throw new PortValueError(
      `Edge ${edge.id} has no validated value for output "${edge.sourcePort}".`,
    );
  }
  return output[edge.sourcePort];
}
