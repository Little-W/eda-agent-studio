import { type RolePhase, type RoleWorkflow, roleWorkflow } from "./role-workflow.js";

function todos(...titles: string[]) {
  return titles.map((title, index) => ({ id: `item-${index + 1}`, title }));
}
export function roleTaskPhase(
  id: string,
  title: string,
  goal: string,
  ...checks: string[]
): RolePhase {
  return { id, title, goal, kind: "task", milestone: true, todos: todos(...checks) };
}
export function roleToolPhase(
  id: string,
  title: string,
  goal: string,
  tool: string,
  ...checks: string[]
): RolePhase {
  return {
    id,
    title,
    goal,
    kind: "tool",
    milestone: true,
    tool: { name: tool, match: tool },
    todos: todos(...checks),
  };
}
export function sequenceRoleWorkflow(nodes: RolePhase[], preset?: string): RoleWorkflow {
  return roleWorkflow.parse({
    preset,
    nodes,
    edges: nodes.slice(1).map((node, index) => ({ from: nodes[index]!.id, to: node.id })),
  });
}

export const rolePresets = [
  {
    id: "verification-engineer",
    en: "UVM Verification Engineer",
    zh: "UVM 验证工程师",
    description: "Prepare the verification project and run a real simulation.",
    workflow: sequenceRoleWorkflow(
      [
        roleTaskPhase(
          "prepare",
          "Prepare UVM project",
          "Set up the file list, testbench, test class and regression inputs. Check that paths resolve and record the planned checks.",
          "Review verification requirements",
          "Prepare file list and test selection",
        ),
        roleToolPhase(
          "run",
          "Compile and run with VCS",
          "Compile the prepared project with VCS and run the selected UVM test. Check the actual exit status and the UVM_ERROR and UVM_FATAL summary. Report a failure if the tool, run or report is unavailable.",
          "vcs",
          "Compile and run the selected test",
          "Inspect simulator exit status and UVM summary",
        ),
      ],
      "verification-engineer",
    ),
  },
  {
    id: "dft-engineer",
    en: "DFT Engineer",
    zh: "DFT 工程师",
    description: "Prepare scan constraints, insert scan, and check the reports.",
    workflow: sequenceRoleWorkflow(
      [
        roleTaskPhase(
          "prepare",
          "Prepare scan configuration",
          "Review clocks, scan enables, test modes and exclusions. Record the scan-chain targets.",
          "Review test clocks and resets",
          "Record chain and test-mode constraints",
        ),
        roleToolPhase(
          "scan",
          "Run scan insertion",
          "Run the configured Tessent scan insertion flow. Retain the actual output and inspect the DRC and chain reports.",
          "tessent",
          "Run the scan tool",
          "Inspect DRC and chain reports",
        ),
      ],
      "dft-engineer",
    ),
  },
  {
    id: "review-engineer",
    en: "Verification Review Engineer",
    zh: "验证审查工程师",
    description: "Review reproducible verification results and issue a decision.",
    workflow: sequenceRoleWorkflow(
      [
        roleTaskPhase(
          "inspect",
          "Inspect verification results",
          "Independently review the requirements, test coverage, run logs and failure handling. Identify missing or unsupported claims.",
          "Review requirements against tests",
          "Inspect logs and outstanding failures",
        ),
        roleTaskPhase(
          "decision",
          "Record the review decision",
          "Write the decision, with report paths and any blocking findings. Do not report a pass if required results are missing.",
        ),
      ],
      "review-engineer",
    ),
  },
] as const;
