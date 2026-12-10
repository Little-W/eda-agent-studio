import { expect, test } from "vitest";
import { portIssues } from "../shared/port-model.js";
import type { Edge, Node, Run, Template } from "../shared/workflows.js";
import { compile, draft, normalize } from "./graphs.js";
import { selectStep, settleNode } from "./runner.js";
import { agentPortOutputs, inputsFor } from "./typed-ports.js";

function line(id: string, source: string, target: string): Edge {
  return { id, source, target, sourceHandle: "flow-out", targetHandle: "flow-in" };
}

function state(template: Template): Run {
  return {
    id: "run",
    workspaceId: "workspace",
    title: template.name,
    cwd: "/workspace",
    template,
    provider: "test/model",
    prompt: "Execute",
    createdAt: "",
    updatedAt: "",
    status: "running",
    steps: {},
    groupAgents: {},
    links: {},
    feedbackNotes: {},
    forced: [],
    retried: {},
  };
}

function finish(run: Run, plan: ReturnType<typeof compile>, id: string, text = "", passed = true) {
  const node = selectStep(run, plan);
  expect(node?.id).toBe(id);
  run.steps[id] = { status: "running", attempt: 1 };
  settleNode(run, plan, node!, passed, text, { outputs: agentPortOutputs(node!, text) });
}

function twoRoles() {
  const seed = draft("Named workflow");
  const first = seed.nodes.find(({ id }) => id === "role")!;
  const second: Node = {
    ...first,
    id: "second",
    data: {
      label: "Second",
      ports: {
        inputs: [
          { name: "enabled", type: "boolean" },
          { name: "count", type: "number" },
        ],
        outputs: [{ name: "review", type: "json" }],
      },
    },
  };
  first.data.ports = {
    inputs: [{ name: "feedback", type: "json" }],
    outputs: [
      { name: "flag", type: "boolean" },
      { name: "total", type: "number" },
    ],
  };
  return { seed, first, second, nodes: [...seed.nodes, second] };
}

test("shared checks distinguish named ports from handles and restrict conditions to flow edges", () => {
  const { nodes } = twoRoles();
  const flow = line("existing", "role", "second");
  const wrongType = { ...flow, id: "type", sourcePort: "flag", targetPort: "count" };
  const unknown = { ...flow, id: "unknown", sourcePort: "missing", targetPort: "count" };
  const oneSide = { ...flow, id: "partial", sourcePort: "flag" };
  const blank = { ...flow, id: "blank", condition: { type: "content", label: "  " } } as const;
  const ctx = {
    ...flow,
    id: "ctx",
    sourceHandle: "ctx-out",
    targetHandle: "ctx-in",
    condition: { type: "pass" },
  };
  expect(portIssues(nodes, [flow])).toEqual([]);
  expect(portIssues(nodes, [wrongType, unknown, oneSide, blank, ctx])).toEqual([
    expect.stringContaining("boolean to number"),
    expect.stringContaining('unknown output "missing"'),
    expect.stringContaining("both a sourcePort and a targetPort"),
    expect.stringContaining("valid condition text"),
    expect.stringContaining("only have a condition on a flow connection"),
  ]);
  nodes[0]!.data.ports = { inputs: [], outputs: [{ name: "p", type: "integer" }] };
  expect(portIssues(nodes, [])).toEqual([expect.stringContaining("valid name and type")]);
});

test("named context edges wait for their producer and keep distinct values on the same handles", () => {
  const { seed, nodes } = twoRoles();
  const ctx: Edge = {
    ...line("context", "role", "second"),
    sourceHandle: "ctx-out",
    targetHandle: "ctx-in",
    sourcePort: "total",
    targetPort: "count",
  };
  const data = [ctx, { ...ctx, id: "context-boolean", sourcePort: "flag", targetPort: "enabled" }];
  const template = {
    ...seed,
    ...normalize({
      ...seed,
      nodes,
      lines: [
        line("start-second", "start", "second"),
        ...seed.lines,
        line("second-end", "second", "end"),
        ...data,
      ],
    }),
  };
  const plan = compile(template);
  const run = state(template);
  finish(run, plan, "start");
  finish(run, plan, "role", 'PASS\n```json\n{"flag":false,"total":0}\n```');
  expect(selectStep(run, plan)?.id).toBe("second");
  expect(inputsFor(run, plan.steps, plan.ports, "second")).toEqual({ count: 0, enabled: false });

  const cycle: Edge = {
    ...ctx,
    id: "cycle",
    source: "second",
    target: "role",
    sourcePort: "review",
    targetPort: "feedback",
  };
  expect(() => compile({ ...template, lines: [...template.lines, cycle] })).toThrow(
    "data dependency cycle",
  );
});

test("a named feedback connection delivers structured output to the next attempt", () => {
  const { seed, nodes } = twoRoles();
  const retry = {
    ...line("retry", "second", "role"),
    sourcePort: "review",
    targetPort: "feedback",
    condition: { type: "fail" },
  } as const;
  const template = {
    ...seed,
    nodes,
    lines: [
      line("start-role", "start", "role"),
      line("role-second", "role", "second"),
      { ...line("second-end", "second", "end"), condition: { type: "pass" as const } },
      retry,
    ],
  };
  const plan = compile(template);
  const run = state(template);
  finish(run, plan, "start");
  finish(run, plan, "role", '{"flag":true,"total":1}');
  finish(run, plan, "second", 'FAIL\n{"review":{"missing":["clock"]}}', false);
  expect(selectStep(run, plan)?.id).toBe("role");
  expect(inputsFor(run, plan.steps, plan.ports, "role")).toEqual({
    feedback: { missing: ["clock"] },
  });
});

test("subgraph boundary ports carry values between outer and inner node names", () => {
  const { seed, first, second } = twoRoles();
  const inside = draft("Subgraph");
  const internal = inside.nodes.find(({ id }) => id === "role")!;
  inside.nodes.find(({ id }) => id === "start")!.data.ports = {
    inputs: [],
    outputs: [{ name: "entry", type: "number" }],
  };
  inside.nodes.find(({ id }) => id === "end")!.data.ports = {
    inputs: [{ name: "exit", type: "number" }],
    outputs: [],
  };
  internal.data.ports = {
    inputs: [{ name: "value", type: "number" }],
    outputs: [{ name: "result", type: "number" }],
  };
  inside.lines[0]!.sourcePort = "entry";
  inside.lines[0]!.targetPort = "value";
  inside.lines[1]!.sourcePort = "result";
  inside.lines[1]!.targetPort = "exit";
  const subgraph: Node = {
    id: "nested",
    kind: "subgraph",
    position: { x: 250, y: 80 },
    data: {
      label: "Nested",
      graph: { nodes: inside.nodes, lines: inside.lines },
      ports: {
        inputs: [{ name: "entry", type: "number" }],
        outputs: [{ name: "exit", type: "number" }],
      },
    },
  };
  const template = {
    ...seed,
    nodes: [...seed.nodes, second, subgraph],
    lines: [
      line("start-role", "start", "role"),
      { ...line("external-input", "role", "nested"), sourcePort: "total", targetPort: "entry" },
      { ...line("external-output", "nested", "second"), sourcePort: "exit", targetPort: "count" },
      line("second-end", "second", "end"),
    ],
  };
  const plan = compile(template);
  const run = state(template);
  finish(run, plan, "start");
  finish(run, plan, first.id, '{"flag":true,"total":2}');
  expect(selectStep(run, plan)?.id).toBe("nested__role");
  expect(inputsFor(run, plan.steps, plan.ports, "nested__role")).toEqual({ value: 2 });
  finish(run, plan, "nested__role", '{"result":4}');
  expect(inputsFor(run, plan.steps, plan.ports, second.id)).toEqual({ count: 4 });
});
