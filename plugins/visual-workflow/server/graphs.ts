import {
  DEFAULT_DFT_WORKFLOW_ID,
  DEFAULT_UVM_WAVEFORM_WORKFLOW_ID,
  DEFAULT_CDV_VCS_WORKFLOW_ID,
} from "../shared/builtin-templates.js";
import { readRoleWorkflow, roleWorkflow } from "../shared/role-workflow.js";
import { randomUUID } from "node:crypto";
import { portIssues } from "../shared/port-model.js";
import { graph, type Edge, type Graph, type Node, type Template } from "../shared/workflows.js";
import { feedbackFlowView } from "./graph-core/graph/feedback.js";
import {
  flattenSubgraphs,
  migrateReferenceEdges,
  normalizeLegacyNodes,
  stageLabel,
  validateFlow,
} from "./graph-core/graph/index.js";
import { compilePortPlan, hasNamedPorts } from "./typed-ports.js";

export { DEFAULT_DFT_WORKFLOW_ID, DEFAULT_UVM_WAVEFORM_WORKFLOW_ID, DEFAULT_CDV_VCS_WORKFLOW_ID };

const FLOW_OUT = "flow-out";
const FLOW_IN = "flow-in";

export function defaultDftWorkflowTemplate(): Template {
  const stages = [
    {
      id: "dft_read_link",
      label: "1. Read and link",
      task: "Use eda_project_get to verify the top, RTL, libraries, constraints, scan settings and ATPG backend. Generate one full flow with eda_project_generate_flow. Run its DC request with eda_run and wait with eda_job. Read check_design.rpt and the tool log. Return the completed DC job UUID from job.id as jobId, and include its project revision, generation ID, job directory and output checks.",
    },
    {
      id: "dft_rtl_synth",
      label: "2. Synthesis",
      task: "Inspect the completed DC job from the previous stage. Verify its synthesis netlist, DDC, constraints, timing and QoR reports against the manifest and job output hashes. Forward the same job and report paths.",
    },
    {
      id: "dft_pre_drc",
      label: "3. Pre-insertion DRC",
      task: "Inspect reports/pre_dft_drc.rpt from that DC job. Record rule counts and any project-approved exceptions. Fail for missing results or unresolved violations.",
    },
    {
      id: "dft_scan_preview",
      label: "4. Scan planning",
      task: "Read reports/preview_dft.rpt from the validated DC job. Compare the proposed scan ports, clocks and chain count with the project configuration. Forward the planned chain inventory.",
    },
    {
      id: "dft_scan_insertion",
      label: "5. Scan insertion",
      task: "Check mapped_scan/netlist.v, mapped_scan/design.spf and reports/scan_path.rpt from the same job. Verify that the inserted chains, endpoints and clocks match the plan. Record exact paths and SHA-256 digests for the ATPG input files.",
    },
    {
      id: "dft_post_drc",
      label: "6. Post-insertion DRC",
      task: "Read reports/post_dft_drc.rpt and reports/dft_signal.rpt for that scan netlist. Require completed checks and resolve violations before ATPG. Forward the checked netlist, SPF and report references.",
    },
    {
      id: "dft_post_drc_atpg",
      label: "7. ATPG",
      task: "Verify the input hashes and run the generated agent_atpg.tcl with the configured Tessent or TestMAX executable in a fresh copy of the completed DC job's flow directory. Use the project fault models and cell libraries. The default driver supports stuck-at faults; transition faults require the project adapter. Require a successful tool exit, fresh nonempty patterns and a coverage report for each requested fault model. Provide the run log, output paths, pattern counts, fault coverage and test coverage.",
    },
    {
      id: "dft_report_signoff",
      label: "Review DFT reports",
      task: "Review all seven stages for the same project revision and design. Check coverage targets for each requested fault model, DRC results and scan inventory. Report measured values and cite report paths and line numbers. Fail if any required stage or result is missing.",
    },
  ];
  const sequence = ["start", ...stages.map((stage) => stage.id), "end"];
  return {
    id: DEFAULT_DFT_WORKFLOW_ID,
    name: "DFT 7-Stage EDA Flow (Default)",
    description:
      "Verify DC synthesis, scan insertion and DRC, then run ATPG on the checked scan netlist and review its coverage.",
    revision: 1,
    mode: "mode1",
    nodes: [
      {
        id: "start",
        kind: "start",
        data: { label: stageLabel("start", "mode1") },
        position: { x: 20, y: 120 },
      },
      ...stages.map(
        (stage, i): Node => ({
          id: stage.id,
          kind: "agent",
          position: { x: 240 * (i + 1), y: 120 },
          data: {
            label: stage.label,
            systemPrompt: stage.task,
            requireExplicitPass: true,
            ...(stage.id === "dft_read_link" && {
              verifyDftJob: true,
              ports: { inputs: [], outputs: [{ name: "jobId", type: "string" }] },
            }),
            ...(stage.id === "dft_rtl_synth" && {
              ports: { inputs: [{ name: "jobId", type: "string" }], outputs: [] },
            }),
            outputSchema:
              "Begin with PASS or FAIL. Include the project revision, job and flow paths, checked outputs and findings needed by the next stage. Report FAIL when a required tool, input or result is unavailable.",
          },
        }),
      ),
      {
        id: "end",
        kind: "end",
        data: { label: stageLabel("end", "mode1") },
        position: { x: 240 * (stages.length + 1), y: 120 },
      },
    ],
    lines: sequence.slice(1).map((target, i) => {
      const line: Edge = {
        id: `${sequence[i]}-to-${target}`,
        source: sequence[i]!,
        target,
        sourceHandle: FLOW_OUT,
        targetHandle: FLOW_IN,
      };
      if (target === "dft_rtl_synth") {
        line.sourcePort = "jobId";
        line.targetPort = "jobId";
      }
      return line;
    }),
  };
}

export function defaultUvmWaveformWorkflowTemplate(): Template {
  return uvmWorkflow(false);
}

export function defaultCdvVcsWorkflowTemplate(): Template {
  return uvmWorkflow(true);
}

function uvmWorkflow(cdv: boolean): Template {
  const setup = cdv ? "uvm_vplan_setup" : "uvm_tb_setup";
  const simulation = cdv ? "vcs_fsdb_sim" : "sim_uvm_triage";
  const checker = "witness_cross_check";
  const coverage = "coverage_gap_closure";
  const waveform = cdv ? "waveform_debug_signoff" : "ast_waveform_trace";
  const diagnosis = "uvm_failure_diagnosis";
  const checks = {
    [setup]: "setup",
    [simulation]: "simulation",
    [checker]: "checker",
    [coverage]: "coverage",
    [diagnosis]: "diagnosis",
    [waveform]: cdv ? "cdv-waveform" : "waveform",
  };
  const jsonPort = (name: string) => ({ name, type: "json" });
  const stage = (
    id: string,
    title: string,
    systemPrompt: string,
    x: number,
    input?: string,
    output?: string,
    y = 120,
  ): Node => ({
    id,
    kind: "agent",
    position: { x, y },
    data: {
      label: title,
      systemPrompt,
      requireExplicitPass: true,
      uvmCheck: checks[id]!,
      ports: { inputs: input ? [jsonPort(input)] : [], outputs: output ? [jsonPort(output)] : [] },
      outputSchema: output
        ? `First line PASS or FAIL. Follow it with one JSON object containing "${output}". Include exact workspace-relative paths and the result from the tool. Use null for unavailable fields and report FAIL when any required step fails.`
        : "First line PASS or FAIL. Report the observed result and include the artifact paths.",
    },
  });
  const line = (source: string, target: string, when?: "pass" | "fail", port?: string): Edge => ({
    id: `${source}-to-${target}`,
    source,
    target,
    sourceHandle: FLOW_OUT,
    targetHandle: FLOW_IN,
    ...(when && { condition: { type: when } }),
    ...(port && { sourcePort: port, targetPort: port }),
  });

  return {
    id: cdv ? DEFAULT_CDV_VCS_WORKFLOW_ID : DEFAULT_UVM_WAVEFORM_WORKFLOW_ID,
    name: cdv ? "Coverage-Driven UVM Verification" : "UVM Verification and Waveform Review",
    description: cdv
      ? "Generate a UVM project, run VCS and URG, and review checker observations, coverage and waveforms."
      : "Generate a UVM project, compile and run it with VCS, verify checker observations, and inspect a VCD.",
    revision: 2,
    mode: "mode1",
    nodes: [
      {
        id: "start",
        kind: "start",
        data: { label: stageLabel("start", "mode1") },
        position: { x: 20, y: 120 },
      },
      stage(
        setup,
        "Prepare UVM project",
        "Inspect the DUT interface and specification. Use eda_uvm_generate with RTL paths relative to the workspace. Verify the generated filelists and adapt the testbench, driver, monitor and checker to the DUT. Configure a checker that reports a successful comparison and a separate monitor observation. Keep the template VCD dump and, for the coverage workflow, prepare covergroups and specify coverage targets. Return setup as an object with projectDirectory (normalized workspace-relative path), tbTop, uvmTestname, sequence, checkerPattern, secondaryWitnessPattern, minObservations and coverageTargets (use {} for the default targets). Include setupScript when the project uses an existing VCS site setup script.",
        250,
        undefined,
        "setup",
      ),
      stage(
        simulation,
        "Compile and run with VCS",
        `Call eda_vcs_run using the setup values, including projectDirectory, tbTop, sequence, both witness patterns, coverageTargets and setupScript when supplied. Set verificationMode to "${cdv ? "cdv" : "directed"}", enableVcd to true, and enableCoverage and enableFsdb to ${cdv}. Use the generated RTL and verification filelists relative to projectDirectory. Check compileExit and simExit. Return result as an object with setup, runId, compileLog, simLog, vcdPath, fsdbPath and urgReport. Keep the returned paths verbatim, including on failure. If VCS cannot start, report FAIL and include the tool error in result.`,
        515,
        "setup",
        "result",
      ),
      stage(
        checker,
        "Check UVM results",
        "Use eda_uvm_analyze_log on result.simLog, then eda_witness_verify using the exit code and the same checker and monitor patterns and observation count as the run. Require a completed log, zero UVM errors, fatals and assertion failures, and PASS from the independent checker review. Review the stored VCS report for equal source digests. Return the input result unchanged.",
        785,
        "result",
        "result",
      ),
      ...(cdv
        ? [
            stage(
              coverage,
              "Evaluate measured coverage",
              "Use the same run's URG report and simulation log with eda_coverage_evaluate, its original targets and witness patterns. Review the recorded metrics and uncovered bins. Require PASS and measured results for all required targets. Return the input result unchanged.",
              1050,
              "result",
              "result",
            ),
          ]
        : []),
      stage(
        waveform,
        "Inspect waveform",
        "Call eda_waveform_inspect on result.vcdPath. Require declared signals and sampled time progression. Check clock, reset and accepted transfers using the returned waveform. For the coverage workflow also confirm the recorded FSDB path. Report the run ID, waveform path and observed checks, and return the input result unchanged.",
        cdv ? 1320 : 1050,
        "result",
        "result",
      ),
      stage(
        diagnosis,
        "Diagnose failed verification",
        "Review the failed stage and its original tool results. Separate compiler diagnostics from simulation and coverage failures. If a VCD exists, call eda_waveform_inspect and eda_waveform_trace with the actual RTL files and target signals. Pass mismatchTime only after converting the log time in ns to raw VCD ticks using its timescale. Use the FSDB with eda_verdi_launch in dryRun mode if only FSDB is available. Report FAIL with the failed condition, observations and artifact paths.",
        1060,
        undefined,
        undefined,
        400,
      ),
      {
        id: "end",
        kind: "end",
        data: { label: stageLabel("end", "mode1") },
        position: { x: cdv ? 1570 : 1320, y: 120 },
      },
    ],
    lines: [
      line("start", setup),
      line(setup, simulation, "pass", "setup"),
      line(simulation, checker, "pass", "result"),
      line(simulation, diagnosis, "fail"),
      line(checker, cdv ? coverage : waveform, "pass", "result"),
      line(checker, diagnosis, "fail"),
      ...(cdv
        ? [line(coverage, waveform, "pass", "result"), line(coverage, diagnosis, "fail")]
        : []),
      line(waveform, diagnosis, "fail"),
      line(waveform, "end", "pass"),
    ],
  };
}

export function draft(name: string): Template {
  return {
    id: `tpl-${randomUUID()}`,
    name,
    description: "",
    revision: 1,
    mode: "mode1",
    nodes: [
      {
        id: "start",
        kind: "start",
        data: { label: stageLabel("start", "mode1") },
        position: { x: 20, y: 80 },
      },
      {
        id: "role",
        kind: "agent",
        data: {
          label: "Agent",
          systemPrompt: "Complete the assigned task and summarize the result.",
          retryLimit: 3,
        },
        position: { x: 252, y: 80 },
      },
      {
        id: "end",
        kind: "end",
        data: { label: stageLabel("end", "mode1") },
        position: { x: 524, y: 80 },
      },
    ],
    lines: [
      {
        id: "start-role",
        source: "start",
        target: "role",
        sourceHandle: FLOW_OUT,
        targetHandle: FLOW_IN,
      },
      {
        id: "role-end",
        source: "role",
        target: "end",
        sourceHandle: FLOW_OUT,
        targetHandle: FLOW_IN,
      },
    ],
  };
}

export function normalize(input: Graph, depth = 0): Graph {
  if (depth > 1) throw new Error("Subgraphs can only be nested one level");
  const incoming = graph.parse({ ...input, nodes: normalizeLegacyNodes(input.nodes) });
  for (const node of incoming.nodes) {
    if (node.data.roleWorkflow !== undefined) {
      if (node.kind !== "agent" && node.kind !== "parent")
        throw new Error("Only an agent role can own a role workflow.");
      node.data.roleWorkflow = JSON.parse(JSON.stringify(readRoleWorkflow(node)));
    }
    if (node.data.memberRoleWorkflow !== undefined) {
      if (node.kind !== "group")
        throw new Error("Only a group can configure a shared member role workflow.");
      node.data.memberRoleWorkflow = JSON.parse(
        JSON.stringify(roleWorkflow.parse(node.data.memberRoleWorkflow)),
      );
    }
    if (node.kind === "start" || node.kind === "end" || node.kind === "pause") {
      node.data.label = stageLabel(node.kind, incoming.mode);
    }
    if (node.kind === "database") delete node.data.conn;
    if (node.kind === "subgraph" && node.data.graph) {
      node.data.graph = JSON.parse(
        JSON.stringify(normalize(graph.parse(node.data.graph), depth + 1)),
      );
    }
  }
  return graph.parse(migrateReferenceEdges(incoming));
}

export function graphPortIssues(input: Graph, depth = 0): string[] {
  const problems = portIssues(input.nodes, input.lines);
  if (depth > 0) return problems;
  for (const node of input.nodes) {
    if (node.kind !== "subgraph") continue;
    const nested = graph.safeParse(node.data.graph);
    if (nested.success)
      problems.push(
        ...graphPortIssues(nested.data, depth + 1).map((issue) => `Subgraph ${node.id}: ${issue}`),
      );
  }
  return problems;
}

function checkSubgraphPorts(input: Graph) {
  for (const node of input.nodes) {
    if (node.kind !== "subgraph") continue;
    const inside = graph.parse(node.data.graph);
    const starts = new Set(
      inside.nodes.filter((item) => item.kind === "start").map((item) => item.id),
    );
    const ends = new Set(inside.nodes.filter((item) => item.kind === "end").map((item) => item.id));
    const external = input.lines.filter(hasNamedPorts);
    const boundary = inside.lines.filter(hasNamedPorts);
    const inputs = external
      .filter((edge) => edge.target === node.id)
      .map((edge) => edge.targetPort);
    const outputs = external
      .filter((edge) => edge.source === node.id)
      .map((edge) => edge.sourcePort);
    const innerInputs = boundary
      .filter((edge) => starts.has(edge.source))
      .map((edge) => edge.sourcePort);
    const innerOutputs = boundary
      .filter((edge) => ends.has(edge.target))
      .map((edge) => edge.targetPort);
    for (const name of inputs)
      if (!innerInputs.includes(name))
        throw new Error(
          `Subgraph ${node.id} input "${name}" needs a matching start output connection.`,
        );
    for (const name of outputs)
      if (!innerOutputs.includes(name))
        throw new Error(
          `Subgraph ${node.id} output "${name}" needs a matching end input connection.`,
        );
    for (const name of innerInputs)
      if (!inputs.includes(name))
        throw new Error(
          `Subgraph ${node.id} start output "${name}" needs a matching external input connection.`,
        );
    for (const name of innerOutputs)
      if (!outputs.includes(name))
        throw new Error(
          `Subgraph ${node.id} end input "${name}" needs a matching external output connection.`,
        );
  }
}

export function issues(input: Graph) {
  if (new Set(input.lines.map((line) => line.id)).size !== input.lines.length)
    return ["Connection IDs must be unique"];
  const report = validateFlow(input);
  return [
    ...graphPortIssues(input),
    ...report.issues
      .filter(
        (issue: { code: string }) =>
          !["badCondition", "contentLabelRequired", "conditionOnNonFlow"].includes(issue.code),
      )
      .map((issue: { message: string }) => issue.message),
  ];
}

export function isDynamicTeam(node: Node | undefined) {
  return node?.kind === "group" && node.data.dynamic === true;
}

function checkGroups(nodes: Iterable<Node>) {
  for (const node of nodes) {
    if (node.kind !== "group") continue;
    const count = Array.isArray(node.data.memberIds) ? node.data.memberIds.length : 0;
    if (isDynamicTeam(node)) {
      const max = Number(node.data.maxMembers ?? 4);
      if (!Number.isSafeInteger(max) || max < 1 || count > max)
        throw new Error(`Set a positive capacity that fits the members of ${label(node)}.`);
    } else if (!count) throw new Error(`Add role nodes to team ${label(node)} before running`);
  }
}

function routingGraph(input: Graph) {
  const managed = input.nodes.some(isDynamicTeam);
  const nodes = new Map(input.nodes.map((node) => [node.id, node]));
  const steps = new Map(
    input.nodes
      .filter((node) => node.kind !== "proxy" || (managed && !node.data.autoLayoutReference))
      .map((node) => [node.id, node]),
  );
  function endpoint(id: string, lineId: string, side: "source" | "target") {
    const node = nodes.get(id);
    if (!node || node.kind !== "proxy") return id;
    if (!managed) return node.proxySourceId ?? id;
    const hint = node.data.autoLayoutReference;
    if (
      hint &&
      typeof hint === "object" &&
      !Array.isArray(hint) &&
      hint.edgeId === lineId &&
      hint.endpoint === side &&
      typeof hint.originalId === "string" &&
      steps.has(hint.originalId)
    )
      return hint.originalId;
    return steps.has(id) ? id : (node.proxySourceId ?? id);
  }
  const edges = Array.from(input.lines, (edge) => ({
    ...edge,
    source: endpoint(edge.source, edge.id, "source"),
    target: endpoint(edge.target, edge.id, "target"),
  }));
  return { managed, steps, edges };
}

export function compile(input: Graph) {
  const problems = issues(input);
  if (problems.length) throw new Error(problems.join("\n"));
  if (input.mode !== "mode1")
    throw new Error("Select orchestration mode before running a workflow");
  checkSubgraphPorts(input);
  const expanded = graph.parse(flattenSubgraphs(input));
  const { managed, steps, edges } = routingGraph(expanded);
  const expandedPortIssues = portIssues([...steps.values()], edges);
  if (expandedPortIssues.length) throw new Error(expandedPortIssues.join("\n"));
  const flow = edges.filter(
    (edge) => edge.sourceHandle === FLOW_OUT && edge.targetHandle === FLOW_IN,
  );
  const feedback = new Set<string>(
    feedbackFlowView(expanded).feedback.map((edge: { id: string }) => edge.id),
  );
  const forward = managed ? flow : flow.filter((edge) => !feedback.has(edge.id));
  const starts = [...steps.values()].filter((node) => node.kind === "start");
  const ends = [...steps.values()].filter((node) => node.kind === "end");
  if (starts.length !== 1 || ends.length === 0)
    throw new Error("Use one start node and at least one end node");
  for (const connection of edges.filter((edge) => edge.sourceHandle === "db-out")) {
    const database = steps.get(connection.source);
    if (
      database?.data.dbType === "server" ||
      (database?.data.dbKind && database.data.dbKind !== "sqlite") ||
      typeof database?.data.localPath !== "string" ||
      !database.data.localPath.trim()
    ) {
      throw new Error("Use a local SQLite file for connected database nodes");
    }
  }
  checkGroups(steps.values());
  const reached = new Set<string>();
  const path = new Set<string>();
  function visit(id: string) {
    if (!managed && path.has(id)) throw new Error("The forward flow contains a cycle");
    if (reached.has(id)) return;
    reached.add(id);
    path.add(id);
    for (const edge of forward) if (edge.source === id) visit(edge.target);
    path.delete(id);
  }
  visit(starts[0]!.id);
  if (!ends.some((node) => reached.has(node.id)))
    throw new Error("Connect the start node to an end node");
  return {
    managed,
    steps,
    edges,
    flow,
    forward,
    feedback,
    start: starts[0]!.id,
    ends,
    reachable: reached,
    ports: compilePortPlan(steps, edges, forward, reached),
  };
}

export type Plan = ReturnType<typeof compile>;
export function label(node: Node) {
  return typeof node.data.label === "string" ? node.data.label : node.id;
}
export function condition(edge: Edge, passed: boolean, output: string) {
  if (!edge.condition) return passed;
  if (edge.condition.type === "pass") return passed;
  if (edge.condition.type === "fail") return !passed;
  const phrase = edge.condition.label?.trim();
  return !!phrase && output.toLowerCase().includes(phrase.toLowerCase());
}
