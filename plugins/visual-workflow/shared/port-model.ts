export const portTypes = ["string", "number", "boolean", "json"] as const;
export type PortType = (typeof portTypes)[number];

export interface Port {
  name: string;
  type: PortType;
}

interface NodeWithPorts {
  id: string;
  kind?: string;
  proxySourceId?: string;
  data?: Readonly<Record<string, unknown>>;
}

interface LineWithPorts {
  id: string;
  source: string;
  target: string;
  sourceHandle: string;
  targetHandle: string;
  sourcePort?: unknown;
  targetPort?: unknown;
  condition?: unknown;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function readPort(value: unknown): Port | undefined {
  if (!isRecord(value)) return undefined;
  const { name, type } = value;
  const portType = portTypes.find((candidate) => candidate === type);
  if (
    typeof name !== "string" ||
    !name.trim() ||
    name !== name.trim() ||
    name === "__proto__" ||
    !portType
  ) {
    return undefined;
  }
  return { name, type: portType };
}

export function nodePorts(node: NodeWithPorts, side: "inputs" | "outputs"): Port[] {
  const raw = node.data?.ports;
  if (!isRecord(raw) || !Array.isArray(raw[side])) return [];
  return raw[side].flatMap((value: unknown) => {
    const port = readPort(value);
    return port ? [port] : [];
  });
}

function declarationIssues(node: NodeWithPorts): string[] {
  const raw = node.data?.ports;
  if (raw === undefined) return [];
  if (!isRecord(raw)) return [`Node ${node.id} ports must include inputs and outputs arrays.`];
  const issues: string[] = [];
  for (const side of ["inputs", "outputs"] as const) {
    const entries = raw[side];
    if (!Array.isArray(entries)) {
      issues.push(`Node ${node.id} ports.${side} must be an array.`);
      continue;
    }
    const names = new Set<string>();
    for (const [index, value] of entries.entries()) {
      const port = readPort(value);
      if (!port) {
        issues.push(`Node ${node.id} ports.${side}[${index}] needs a valid name and type.`);
      } else if (names.has(port.name)) {
        issues.push(`Node ${node.id} repeats port "${port.name}" in ${side}.`);
      } else {
        names.add(port.name);
      }
    }
  }
  return issues;
}

function conditionIssue(line: LineWithPorts): string | undefined {
  const { condition } = line;
  if (condition === undefined) return;
  if (line.sourceHandle !== "flow-out" || line.targetHandle !== "flow-in")
    return `Edge ${line.id} can only have a condition on a flow connection.`;
  if (
    !isRecord(condition) ||
    (condition.type !== "pass" && condition.type !== "fail" && condition.type !== "content")
  ) {
    return `Edge ${line.id} has an invalid condition type.`;
  }
  if (
    (condition.label !== undefined && typeof condition.label !== "string") ||
    (condition.type === "content" && !String(condition.label ?? "").trim())
  ) {
    return `Edge ${line.id} requires valid condition text.`;
  }
}

export function portIssues(
  nodes: readonly NodeWithPorts[],
  lines: readonly LineWithPorts[],
): string[] {
  const problems = nodes.flatMap(declarationIssues);
  const byId = new Map(nodes.map((node) => [node.id, node]));
  const endpoints = new Set<string>();
  function portsOf(nodeId: string, side: "inputs" | "outputs") {
    const node = byId.get(nodeId);
    if (!node) return [];
    const source = node.kind === "proxy" && node.proxySourceId && byId.get(node.proxySourceId);
    return nodePorts(source || node, side);
  }
  for (const line of lines) {
    const invalidCondition = conditionIssue(line);
    if (invalidCondition) problems.push(invalidCondition);
    if (line.sourcePort === undefined && line.targetPort === undefined) continue;
    if (typeof line.sourcePort !== "string" || typeof line.targetPort !== "string") {
      problems.push(`Edge ${line.id} needs both a sourcePort and a targetPort.`);
      continue;
    }
    const source = portsOf(line.source, "outputs").find(({ name }) => name === line.sourcePort);
    const target = portsOf(line.target, "inputs").find(({ name }) => name === line.targetPort);
    if (!source)
      problems.push(
        `Edge ${line.id} refers to unknown output "${line.sourcePort}" on ${line.source}.`,
      );
    if (!target)
      problems.push(
        `Edge ${line.id} refers to unknown input "${line.targetPort}" on ${line.target}.`,
      );
    if (source && target && source.type !== target.type)
      problems.push(`Edge ${line.id} connects ${source.type} to ${target.type}.`);
    const key = JSON.stringify([
      line.source,
      line.target,
      line.sourceHandle,
      line.targetHandle,
      line.sourcePort,
      line.targetPort,
    ]);
    if (endpoints.has(key)) problems.push(`Edge ${line.id} repeats a named port connection.`);
    endpoints.add(key);
  }
  return problems;
}
