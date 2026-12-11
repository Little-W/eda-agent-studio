import type { PaseoApi, PaseoWorkspaceAgentCreateOptions } from "@getpaseo/client";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, onTestFinished, test } from "vitest";
import type { Edge, Node, Run, Template } from "../shared/workflows.js";
import { compile, defaultDftWorkflowTemplate, draft, normalize } from "./graphs.js";
import { Runner, selectStep, settleNode, workflowAgentConfig } from "./runner.js";
import type { registerTeam } from "./team.js";
import { WorkflowStore } from "./workflow-store.js";

function fixture(): Template {
  const seed = draft("Review loop");
  const nodes = new Map(seed.nodes.map((node) => [node.id, node]));
  nodes.set("design", {
    id: "design",
    kind: "agent",
    position: { x: 3, y: 2 },
    data: {
      label: "Designer",
      retryLimit: 1,
      systemPrompt: "Make the requested change",
    },
  });
  const lines: Edge[] = [
    {
      id: "start-design",
      source: "start",
      target: "design",
      sourceHandle: "flow-out",
      targetHandle: "flow-in",
    },
    {
      id: "design-role",
      source: "design",
      target: "role",
      sourceHandle: "flow-out",
      targetHandle: "flow-in",
    },
    {
      id: "role-end",
      source: "role",
      target: "end",
      sourceHandle: "flow-out",
      targetHandle: "flow-in",
      condition: { type: "pass" },
    },
    {
      id: "review-retry",
      source: "role",
      target: "design",
      sourceHandle: "flow-out",
      targetHandle: "flow-in",
      condition: { type: "fail" },
    },
  ];
  return { ...seed, ...normalize({ ...seed, nodes: [...nodes.values()], lines }) };
}

function state(template: Template): Run {
  return {
    id: randomUUID(),
    workspaceId: "workspace",
    title: template.name,
    cwd: "/workspace",
    template,
    provider: "codex/test-model",
    prompt: "Review",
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

test("a review return preserves the native agents, reruns dependencies in order, and limits retries", () => {
  const workflow = fixture();
  const plan = compile(workflow);
  const run = state(workflow);
  const design = randomUUID();
  const reviewer = randomUUID();
  function finish(id: string, passed: boolean, output: string, agentId?: string) {
    const node = selectStep(run, plan);
    expect(node?.id).toBe(id);
    run.steps[id] = {
      ...run.steps[id],
      status: "running",
      attempt: run.steps[id]?.attempt ?? 1,
      agentId,
    };
    settleNode(run, plan, node!, passed, output);
  }
  finish("start", true, "");
  finish("design", true, "design", design);
  finish("role", false, "FAIL: add the reset behavior", reviewer);
  expect(run.retried).toEqual({ "review-retry": 1 });
  expect(run.feedbackNotes.design).toContain("reset");
  expect(run.steps.design).toMatchObject({ status: "pending", attempt: 2, agentId: design });
  expect(run.steps.role).toMatchObject({ status: "pending", attempt: 2, agentId: reviewer });
  finish("design", true, "design update", design);
  finish("role", false, "FAIL: another change", reviewer);
  expect(run.status).toBe("failed");
  expect(run.error).toContain("retry limit");
});

test("a join waits for all reachable inputs and skips the branch that did not pass its condition", () => {
  const seed = draft("Branches");
  const nodes: Node[] = [
    ...seed.nodes,
    {
      id: "pass",
      kind: "step",
      position: { x: 0, y: 0 },
      data: { label: "Continue", content: "go" },
    },
    {
      id: "fail",
      kind: "step",
      position: { x: 1, y: 0 },
      data: { label: "Alternate", content: "stop" },
    },
  ];
  const edge = (source: string, target: string, type?: "pass" | "fail"): Edge => ({
    id: `${source}-${target}`,
    source,
    target,
    sourceHandle: "flow-out",
    targetHandle: "flow-in",
    condition: type ? { type } : undefined,
  });
  const doc = {
    ...seed,
    nodes,
    lines: [
      edge("start", "role"),
      edge("role", "pass", "pass"),
      edge("role", "fail", "fail"),
      edge("pass", "end"),
      edge("fail", "end"),
    ],
  };
  const plan = compile(doc),
    run = state(doc);
  for (const id of ["start", "role", "pass"]) {
    expect(selectStep(run, plan)?.id).toBe(id);
    run.steps[id] = { status: "running", attempt: 1 };
    settleNode(run, plan, plan.steps.get(id)!, true, "");
  }
  expect(selectStep(run, plan)?.id).toBe("end");
  expect(run.steps.fail?.status).toBe("skipped");
});

test("a run executes a parent stage on its coordinator and applies the saved role configuration", async () => {
  const template = draft("Configured run");
  template.nodes.push({
    id: "parent",
    kind: "parent",
    position: { x: 100, y: 60 },
    data: { label: "Coordinator" },
  });
  template.lines = [
    {
      id: "start-parent",
      source: "start",
      target: "parent",
      sourceHandle: "flow-out",
      targetHandle: "flow-in",
    },
    {
      id: "parent-role",
      source: "parent",
      target: "role",
      sourceHandle: "flow-out",
      targetHandle: "flow-in",
    },
    template.lines[1]!,
  ];
  const source = randomUUID();
  const owner = randomUUID();
  const lead = randomUUID();
  const saved = {
    ...state(template),
    sessionId: owner,
    parentAgentId: source,
    teamLeadId: lead,
    coordinatorConfig: { provider: "codex/service-model" },
    agentConfigs: {
      parent: {
        provider: "codex/parent-model",
        modeId: "workspace",
        systemPrompt: "Coordinate the test.",
      },
      role: { provider: "codex/role-model", thinkingOptionId: "high", options: { fast: true } },
    },
  };
  const creations: PaseoWorkspaceAgentCreateOptions[] = [];
  const messages = new Map<string, string>();
  const ref = (id: string) => ({
    refresh: async () => {
      const creation = creations.find(({ agentId }) => agentId === id);
      if (id !== source && !creation) return null;
      return {
        agent: { workspaceId: saved.workspaceId, status: "idle", labels: creation?.labels ?? {} },
      };
    },
    timeline: { refetch: async () => ({ entries: [] }) },
    send: async (prompt: string) => {
      messages.set(id, prompt);
    },
    waitForFinish: async () => ({
      status: "idle",
      lastMessage: id === lead ? "parent output" : "child output",
    }),
  });
  const paseo = {
    agents: { ref },
    workspaces: {
      ref: () => ({
        refresh: async () => ({ workspaceDirectory: saved.cwd }),
        agents: {
          create: async (input: PaseoWorkspaceAgentCreateOptions) => {
            creations.push(input);
            return ref(input.agentId!);
          },
        },
      }),
    },
  } as unknown as PaseoApi;
  const directory = await mkdtemp(join(tmpdir(), "paseo-runner-"));
  onTestFinished(() => rm(directory, { recursive: true, force: true }));
  const store = new WorkflowStore(join(directory, "workflows.json"));
  await store.change((database) => database.runs.push(saved));
  const runner = new Runner(store, {
    createLead: async () => {},
    provisionMember: (_lead: string, _id: string, _role: string, create: () => Promise<unknown>) =>
      create(),
  } as ReturnType<typeof registerTeam>);
  runner.launch(saved.id, paseo);
  await runner.idle(saved.id);
  expect(await runner.get(saved.id)).toMatchObject({
    status: "completed",
    steps: {
      parent: { agentId: lead, output: "parent output" },
      role: { output: "child output" },
    },
  });
  expect(creations).toHaveLength(2);
  expect(creations[0]).toMatchObject({
    agentId: lead,
    parent: source,
    config: saved.agentConfigs.parent,
  });
  expect(creations[1]).toMatchObject({ parent: lead, config: saved.agentConfigs.role });
  expect(creations[1]?.prompt).toContain("Coordinator\nparent output");
  expect(messages.get(lead)).toContain(saved.prompt);
});

test("applies the selected Codex permission mode only within the configured run", () => {
  const run = state(fixture());
  const role = run.template.nodes.find(({ id }) => id === "role")!;
  const member: Node = {
    ...role,
    id: "member-of-team",
    data: { provider: "codex", model: "luna", systemPrompt: "Design the assigned module." },
  };
  const other: Node = {
    ...role,
    id: "other-role",
    data: { provider: "opencode", model: "local-model" },
  };
  run.coordinatorConfig = { provider: "codex/leader-model", modeId: "auto" };
  run.agentConfigs = {
    [role.id]: { provider: "codex/luna", modeId: "auto-review", thinkingOptionId: "high" },
  };
  expect(workflowAgentConfig(run, undefined, true).modeId).toBe("auto");
  expect(workflowAgentConfig(run, role).modeId).toBe("auto-review");
  const configured = { ...run, codexModeId: "full-access" as const };
  expect(workflowAgentConfig(configured, undefined, true)).toEqual({
    provider: "codex/leader-model",
    modeId: "full-access",
  });
  expect(workflowAgentConfig(configured, role)).toEqual({
    provider: "codex/luna",
    modeId: "full-access",
    thinkingOptionId: "high",
  });
  expect(workflowAgentConfig(configured, member)).toMatchObject({
    provider: "codex/luna",
    modeId: "full-access",
    systemPrompt: "Design the assigned module.",
  });
  expect(workflowAgentConfig(configured, other)).toEqual(workflowAgentConfig(run, other));
  expect(workflowAgentConfig(run, role).modeId).toBe("auto-review");
});

test.each(["PASS", "FAIL", ""])("DFT stage results control entry into ATPG (%s)", (drcResult) => {
  const doc = defaultDftWorkflowTemplate();
  const plan = compile(doc);
  const run = state(doc);
  const finish = (id: string, output: string) => {
    const node = selectStep(run, plan);
    expect(node?.id).toBe(id);
    run.steps[id] = { status: "running", attempt: 1 };
    settleNode(run, plan, node!, !output.startsWith("FAIL"), output);
  };
  finish("start", "");
  for (const id of [
    "dft_read_link",
    "dft_rtl_synth",
    "dft_pre_drc",
    "dft_scan_preview",
    "dft_scan_insertion",
  ]) {
    finish(id, "PASS");
  }
  finish("dft_post_drc", drcResult);
  if (drcResult === "PASS") {
    finish("dft_post_drc_atpg", "PASS");
    finish("dft_report_signoff", "PASS");
    finish("end", "");
    expect(run.steps.end?.status).toBe("complete");
  } else {
    expect(run.status).toBe("failed");
    expect(run.steps.dft_post_drc_atpg).toBeUndefined();
  }
});
