import {
  roleTaskPhase as task,
  roleToolPhase,
  sequenceRoleWorkflow,
} from "../../shared/role-presets.js";
import type { RolePhase, RoleWorkflow } from "../../shared/role-workflow.js";
import type { Edge, Node, Template } from "../../shared/workflows.js";

function operations(...steps: RolePhase[]) {
  return sequenceRoleWorkflow(steps);
}
function tool(
  id: string,
  title: string,
  goal: string,
  name: string,
  alternative: string,
  ...todos: string[]
): RolePhase {
  const phase = roleToolPhase(id, title, goal, name, ...todos);
  if (phase.kind !== "tool") throw new Error("Expected a tool phase.");
  return { ...phase, tool: { ...phase.tool, alternatives: [alternative] } };
}

function role(
  id: string,
  name: string,
  systemPrompt: string,
  workflow: RoleWorkflow,
  x: number,
): Node {
  return {
    id,
    kind: "agent",
    position: { x, y: 116 },
    data: {
      label: name,
      provider: "codex",
      model: "gpt-6-luna",
      systemPrompt,
      requireExplicitPass: true,
      roleWorkflow: JSON.parse(JSON.stringify(workflow)),
    },
  };
}

export function icRoleWorkflowFixture(): Template {
  const nodes: Node[] = [
    { id: "start", kind: "start", position: { x: 0, y: 116 }, data: {} },
    role(
      "architecture",
      "架构工程师",
      "负责已确认需求、系统接口和验收计划。只修改规格和架构产物，并交付给 RTL 工程师。",
      operations(
        task(
          "requirements",
          "Freeze requirements",
          "Write SPEC.md for the requested circuit. Specify behavior, interface, clock/reset and corner cases. Include a table of acceptance cases.",
          "State interface and timing",
          "List corner cases and observable acceptance conditions",
        ),
        task(
          "handoff",
          "Review architecture handoff",
          "Check that SPEC.md can be implemented without assumptions. Document the design handoff and required verification and synthesis results in SPEC.md.",
        ),
      ),
      255,
    ),
    role(
      "design",
      "RTL 设计工程师",
      "根据 SPEC.md 开发 RTL，不修改已确认的接口或验收条件，若有冲突就说明原因。",
      operations(
        task(
          "implement",
          "Implement RTL",
          "Read SPEC.md and implement the circuit in rtl/. Ensure the RTL addresses reset, enable and stated edge cases. Leave project regression and synthesis to their assigned roles.",
          "Read the architecture handoff",
          "Implement the agreed module",
        ),
        task(
          "review",
          "Review RTL against the specification",
          "Review reset behavior, width and combinational/sequential assignments. Record the design handoff without modifying the verification acceptance conditions.",
        ),
      ),
      510,
    ),
    role(
      "verification",
      "验证工程师",
      "独立编写验证用例和检查结果。不得修改 rtl/ 或 SPEC.md 来使测试通过。",
      operations(
        task(
          "prepare",
          "Prepare verification project",
          "Read SPEC.md and RTL. Write an independent self-checking testbench in tb/. Cover reset, normal operation and all specified corner cases.",
          "Select cases from SPEC.md",
          "Implement independent assertions and checks",
        ),
        tool(
          "simulate",
          "Compile and run regression",
          "Run a real simulation. Use VCS for an explicitly requested VCS flow, or Icarus Verilog for an open-source test. With Icarus run iverilog and then vvp. Save the log under reports/ and confirm the checks and exit status.",
          "vcs",
          "iverilog",
          "Compile and run the selected regression",
          "Inspect exit status and preserve the log",
        ),
      ),
      765,
    ),
    role(
      "synthesis",
      "综合工程师",
      "使用通过验证的 RTL 运行综合，保留实际日志及网表，不修改设计或测试以规避失败。",
      operations(
        task(
          "prepare",
          "Prepare synthesis inputs",
          "Confirm SPEC.md, rtl/ and the verification log are present. Prepare the top module, source list and synthesis constraints.",
          "Confirm upstream verification log",
          "Identify synthesis top and constraints",
        ),
        tool(
          "synthesize",
          "Run synthesis and inspect the reports",
          "Run Design Compiler if required by the project, or Yosys for an open-source test. With Yosys run synth, check -assert and stat, and write the netlist. If the installed build lacks its technology library, use explicit hierarchy, proc, opt, fsm and memory synthesis passes, run check -assert and stat, and identify the result as a generic netlist. Preserve the real tool log and output under reports/.",
          "dc_shell",
          "yosys",
          "Generate a real synthesized netlist",
          "Inspect tool output and save the report",
        ),
      ),
      1020,
    ),
    role(
      "review",
      "交付审查工程师",
      "对照规格逐项复核设计、验证和综合交付，核实日志和网表确实存在。",
      operations(
        task(
          "review",
          "Review delivery artifacts",
          "Independently review SPEC.md, RTL, testbench, runtime logs and synthesized netlist. Write reports/delivery.md referencing the actual artifacts and any blocking findings. Do not recreate missing results.",
          "Check artifacts against the specification",
          "Record the independent disposition",
        ),
      ),
      1275,
    ),
    { id: "end", kind: "end", position: { x: 1530, y: 116 }, data: {} },
  ];
  const lines: Edge[] = Array.from(nodes.slice(1), (target, index) => {
    const source = nodes[index]!;
    return {
      id: `${source.id}-${target.id}`,
      source: source.id,
      target: target.id,
      sourceHandle: "flow-out",
      targetHandle: "flow-in",
      ...(source.kind === "agent" ? { condition: { type: "pass" as const } } : {}),
    };
  });
  return {
    id: "test-role-counter",
    name: "Counter role workflow test",
    revision: 0,
    mode: "mode1",
    description:
      "架构、RTL 设计、独立验证、综合和交付审查。每位工程师通过各自的工作流程子图执行任务，前一角色通过后才派发下一角色。",
    nodes,
    lines,
  };
}
