import { describe, expect, it, vi } from "vitest";
import { icRoleWorkflowFixture } from "./fixtures/ic-role-workflow.js";
import {
  rolePresets,
  roleTaskPhase,
  roleToolPhase,
  sequenceRoleWorkflow,
} from "../shared/role-presets.js";
import {
  orderedRolePhases,
  phaseGoalPrefix,
  roleCompletion,
  roleWorkflow,
} from "../shared/role-workflow.js";
import type { Run, Step } from "../shared/workflows.js";
import { compile, draft, issues, normalize } from "./graphs.js";
import { describeProgress } from "./progress.js";
import { completedRolePhases } from "./runner.js";
import { phaseEvidence, runRoleWorkflow, validatePhasePass } from "./role-execution.js";

const messageId = "06af9c8a-e073-4d06-aade-3bddf2efe406";
const oldMessageId = "02ea1895-57a8-4fd4-b108-5ddfb3cf0c89";
const simulation = roleToolPhase(
  "simulate",
  "Run verification",
  "Run the testbench",
  "iverilog",
  "Check output",
);
const requirements = roleTaskPhase("prepare", "Prepare sources", "Write the source list");
type Timeline = Parameters<typeof phaseEvidence>[2];
function arrived(id: string, turnId: string) {
  return {
    turnId,
    item: { type: "user_message", text: "Run the current phase.", clientMessageId: id },
  };
}
function goal(id: string, turnId: string, status: string, unconfirmed = false) {
  return {
    turnId,
    item: {
      type: "tool_call",
      name: "paseo.goal_manager",
      status: "completed",
      detail: {
        type: "unknown",
        output: {
          structuredContent: {
            goal: { id: "native-goal", objective: `${phaseGoalPrefix(id)} · Goal`, status },
            unconfirmed,
          },
        },
      },
    },
  };
}
function command(turnId: string, text: string, exitCode = 0) {
  return {
    turnId,
    item: {
      type: "tool_call",
      name: "functions.exec_command",
      status: "completed",
      detail: {
        type: "shell",
        command: text,
        exitCode,
      },
    },
  };
}
function timeline(...entries: unknown[]) {
  return entries as Timeline;
}

describe("role operation subgraphs", () => {
  it("retains a phase's verified tool use across continuation turns and ignores other messages", () => {
    const nextMessage = "36bdbdc9-faff-4da3-ac08-c85a86f635ea";
    const entries = timeline(
      arrived(messageId, "original"),
      command("original", "iverilog design.sv"),
      arrived(oldMessageId, "unrelated"),
      goal(oldMessageId, "unrelated", "completed"),
      arrived(nextMessage, "continued"),
      goal(messageId, "continued", "completed"),
    );
    expect(phaseEvidence(simulation, messageId, entries, [], [nextMessage])).toMatchObject({
      toolUsed: true,
      goal: { id: "native-goal", status: "completed" },
    });
    expect(
      phaseEvidence(
        simulation,
        messageId,
        timeline(
          arrived(messageId, "original"),
          arrived(oldMessageId, "unrelated"),
          command("unrelated", "iverilog design.sv"),
          arrived(nextMessage, "continued"),
          goal(messageId, "continued", "completed"),
        ),
        [],
        [nextMessage],
      ).toolUsed,
    ).toBe(false);
  });

  it("rejects external endpoints, duplicate IDs, cycles and nested checklists", () => {
    const graph = sequenceRoleWorkflow([requirements, simulation]);
    expect(
      orderedRolePhases({ ...graph, nodes: graph.nodes.toReversed() }).map(({ id }) => id),
    ).toEqual(["prepare", "simulate"]);
    expect(() =>
      roleWorkflow.parse({
        ...graph,
        edges: [...graph.edges, { from: "simulate", to: "prepare" }],
      }),
    ).toThrow(/cycles/);
    expect(() =>
      roleWorkflow.parse({ ...graph, edges: [{ from: "other", to: "prepare" }] }),
    ).toThrow();
    expect(() => roleWorkflow.parse({ ...graph, nodes: [...graph.nodes, requirements] })).toThrow(
      /unique/,
    );
    expect(() =>
      roleWorkflow.parse({
        ...graph,
        nodes: [
          {
            ...simulation,
            todos: [{ id: "item-1", title: "Todo", children: [{ id: "nested", title: "Nested" }] }],
          },
        ],
      }),
    ).toThrow();
  });

  it("compiles the counter test workflow and validates each role preset separately", () => {
    const template = normalize(icRoleWorkflowFixture());
    const plan = compile(template);
    expect([...plan.reachable]).toEqual([
      "start",
      "architecture",
      "design",
      "verification",
      "synthesis",
      "review",
      "end",
    ]);
    expect(template.nodes.filter(({ kind }) => kind === "agent")).toHaveLength(5);
    for (const preset of rolePresets)
      expect(roleWorkflow.parse(preset.workflow).nodes).toHaveLength(2);
  });

  it("preserves legacy task text, reviewer identities, conditions and dynamic teams while configuring a role", () => {
    const base = draft("Project workflow");
    const reviewer = base.nodes.find((node) => node.kind === "agent")!;
    reviewer.data = {
      ...reviewer.data,
      groupId: "review-team",
      systemPrompt: "Independently inspect the original verification artifacts.",
    };
    const phase = sequenceRoleWorkflow([requirements]);
    const original = normalize({
      ...base,
      nodes: [
        ...base.nodes,
        {
          id: "task",
          kind: "task",
          position: { x: 0, y: 0 },
          data: { content: "Preserve the approved design and verification requirements." },
        },
        {
          id: "review-team",
          kind: "group",
          position: { x: 0, y: 0 },
          data: {
            label: "Independent review",
            memberIds: [reviewer.id, "reviewer-two"],
            collabPrompt: "Both reviewers must approve.",
          },
        },
        {
          id: "reviewer-two",
          kind: "agent",
          position: { x: 0, y: 0 },
          data: { groupId: "review-team" },
        },
        {
          id: "dynamic-team",
          kind: "group",
          position: { x: 0, y: 0 },
          data: {
            label: "Dynamic RTL",
            dynamic: true,
            maxMembers: 10,
            memberIds: [],
            memberRolePrompt: "Allocate one member per assigned module.",
          },
        },
      ],
      lines: [
        {
          id: "start-team",
          source: "start",
          target: "dynamic-team",
          sourceHandle: "flow-out",
          targetHandle: "flow-in",
        },
        {
          id: "team-review",
          source: "dynamic-team",
          target: "review-team",
          sourceHandle: "flow-out",
          targetHandle: "flow-in",
          condition: { type: "pass" },
        },
        {
          id: "review-end",
          source: "review-team",
          target: "end",
          sourceHandle: "flow-out",
          targetHandle: "flow-in",
          condition: { type: "pass" },
        },
      ],
    });
    const configured = structuredClone(original);
    const role = configured.nodes.find((node) => node.id === reviewer.id)!;
    role.data.roleWorkflow = JSON.parse(JSON.stringify(phase));
    const member = configured.nodes.find((node) => node.id === "dynamic-team")!;
    member.data.memberRoleWorkflow = JSON.parse(JSON.stringify(phase));
    const saved = normalize(configured);
    expect(issues(saved)).toEqual([]);
    expect(compile(saved).managed).toBe(true);
    expect(saved.nodes.find((node) => node.id === "dynamic-team")?.data.memberRoleWorkflow).toEqual(
      phase,
    );
    member.kind = "agent";
    expect(() => normalize(configured)).toThrow(/Only a group/);
    delete saved.nodes.find((node) => node.id === reviewer.id)!.data.roleWorkflow;
    delete saved.nodes.find((node) => node.id === "dynamic-team")!.data.memberRoleWorkflow;
    expect(saved).toEqual(original);
  });

  it("requires the current completed native Goal, ordered checklist and observed tool execution", () => {
    const checks = [{ id: "item-1", status: "completed" as const }];
    const unrelated = [
      arrived(oldMessageId, "first"),
      goal(oldMessageId, "first", "complete"),
      command("first", "iverilog -V"),
    ];
    const active = [arrived(messageId, "second"), goal(messageId, "second", "active")];
    expect(() =>
      validatePhasePass(
        simulation,
        phaseEvidence(simulation, messageId, timeline(...unrelated, ...active), checks),
      ),
    ).toThrow(/actual Paseo Goal/);
    const current = [...active, goal(messageId, "second", "complete")];
    expect(() =>
      validatePhasePass(
        simulation,
        phaseEvidence(
          simulation,
          messageId,
          timeline(...current, command("second", "iverilog -V")),
        ),
      ),
    ).toThrow(/every configured item/);
    for (const wrong of [
      command("second", "echo iverilog"),
      command("second", 'echo "ignored; iverilog"'),
      command("second", "/usr/bin/iverilog -V", 1),
      command("first", "iverilog -V"),
    ]) {
      expect(() =>
        validatePhasePass(
          simulation,
          phaseEvidence(simulation, messageId, timeline(...unrelated, ...current, wrong), checks),
        ),
      ).toThrow(/observed invocation/);
    }
    const verified = timeline(
      ...unrelated,
      ...current,
      command("second", "mkdir -p build && /usr/bin/iverilog -o build/sim tb.sv"),
    );
    expect(() =>
      validatePhasePass(simulation, phaseEvidence(simulation, messageId, verified, checks)),
    ).not.toThrow();
    expect(
      phaseEvidence(
        simulation,
        messageId,
        timeline(goal(messageId, "second", "complete", true)),
        checks,
      ).goal,
    ).toBeUndefined();
    expect(
      phaseEvidence(
        simulation,
        messageId,
        timeline(goal(messageId, "second", "complete"), command("second", "iverilog -V")),
        checks,
      ).toolUsed,
    ).toBe(true);
  });

  it("accepts autonomous continuation for the same Goal and excludes commands after another user message", () => {
    const checks = [{ id: "item-1", status: "completed" as const }];
    const records = [
      arrived(messageId, "start-turn"),
      goal(messageId, "start-turn", "active"),
      command(
        "autonomous-current",
        "set -o pipefail; { iverilog -o /tmp/test.vvp; } | tee reports/simulation.log",
      ),
      goal(messageId, "autonomous-current", "complete"),
    ];
    expect(() =>
      validatePhasePass(
        simulation,
        phaseEvidence(simulation, messageId, timeline(...records), checks),
      ),
    ).not.toThrow();
    const outside = [
      ...records.filter(
        (entry) => !("name" in entry.item) || entry.item.name !== "functions.exec_command",
      ),
      arrived(oldMessageId, "outside"),
      command("autonomous-outside", "iverilog -V"),
    ];
    expect(() =>
      validatePhasePass(
        simulation,
        phaseEvidence(simulation, messageId, timeline(...outside), checks),
      ),
    ).toThrow(/observed invocation/);
  });

  it("counts main stages and verified milestones across independently configured subgraphs", () => {
    const fixture = icRoleWorkflowFixture();
    const template = { ...fixture, ...normalize(fixture) };
    const run = {
      template,
      status: "running",
      title: template.name,
      steps: {
        architecture: {
          attempt: 1,
          status: "running",
          roleWork: {
            phaseId: "handoff",
            phases: {
              requirements: {
                messageId,
                status: "complete",
                marker: { outcome: "pass", at: "2026-01-01T00:00:00.000Z", summary: "done" },
              },
              handoff: { messageId: oldMessageId, status: "running" },
            },
          },
        },
      },
      groupAgents: {},
    } as Run;
    expect(describeProgress(template, run)).toMatchObject({ completed: 1, total: 14, percent: 7 });
  });

  it("keeps confirmed markers on resume and stops without dispatching later phases after a failure", async () => {
    const workflow = sequenceRoleWorkflow([
      requirements,
      simulation,
      roleTaskPhase("review", "Review logs", "Inspect results"),
    ]);
    const state: Step = {
      status: "running",
      attempt: 1,
      roleWork: {
        phases: {
          prepare: {
            messageId: oldMessageId,
            status: "complete",
            marker: { outcome: "pass", summary: "done", at: "2026-01-01T00:00:00.000Z" },
            output: "ready",
          },
        },
      },
    };
    const dispatch = vi.fn(async () => ({ status: "idle", lastMessage: "PASS" }));
    const result = await runRoleWorkflow(workflow, "Project brief", {
      get: async () => state,
      update: async (change) => change(state),
      dispatch,
      evidence: async () => ({ goal: undefined, toolUsed: false, todos: [] }),
    });
    expect(dispatch).toHaveBeenCalledTimes(1);
    expect(state.roleWork?.phases.prepare?.messageId).toBe(oldMessageId);
    expect(state.roleWork?.phases.simulate?.status).toBe("failed");
    expect(state.roleWork?.phases.review).toBeUndefined();
    expect(completedRolePhases(state)).toEqual({
      phases: { prepare: state.roleWork?.phases.prepare },
    });
    expect(result.failure).toContain("verified completion marker");
    expect(roleCompletion(workflow, state.roleWork?.phases ?? {})).toEqual({
      completed: 1,
      total: 3,
      percent: 33,
    });
  });
});
