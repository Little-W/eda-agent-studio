import { randomUUID } from "node:crypto";
import { graph, type Edge, type Graph, type Node, type Template } from "../shared/workflows.js";
import { feedbackFlowView } from "./graph-core/graph/feedback.js";
import {
  flattenSubgraphs,
  migrateReferenceEdges,
  normalizeLegacyNodes,
  stageLabel,
  validateFlow,
} from "./graph-core/graph/index.js";

const FLOW_OUT = "flow-out";
const FLOW_IN = "flow-in";

export const DEFAULT_DFT_WORKFLOW_ID = "tpl-builtin-dft-7stage-flow";

export function defaultDftWorkflowTemplate(): Template {
  return {
    id: DEFAULT_DFT_WORKFLOW_ID,
    name: "DFT 7-Stage EDA Flow (Default)",
    description:
      "Built-in chip DFT workflow: RTL Read/Link & Synthesis -> Pre-DRC & Scan Insertion -> Post-DRC & ATPG -> Automatic Report Signoff.",
    revision: 1,
    mode: "mode1",
    nodes: [
      {
        id: "start",
        kind: "start",
        data: { label: stageLabel("start", "mode1") },
        position: { x: 20, y: 120 },
      },
      {
        id: "dft_rtl_synth",
        kind: "agent",
        data: {
          label: "1. Read/Link & Synthesis",
          systemPrompt:
            "Stage 1-2 (read_link, synthesis): Inspect RTL, SDC, and library setup using eda-toolbox, generate DC synthesis scripts with SHA-256 manifests, run synthesis, and verify link/elaboration cleanliness.",
          retryLimit: 2,
        },
        position: { x: 200, y: 120 },
      },
      {
        id: "dft_scan_insertion",
        kind: "agent",
        data: {
          label: "2. Pre-DRC & Scan Insertion",
          systemPrompt:
            "Stage 3-5 (pre_drc, scan_preview, scan_insertion): Run pre-scan DRC, preview scan chains, perform scan chain insertion, and emit scan-inserted netlist, SPF, and scan chain reports.",
          retryLimit: 2,
        },
        position: { x: 440, y: 120 },
      },
      {
        id: "dft_post_drc_atpg",
        kind: "agent",
        data: {
          label: "3. Post-DRC & ATPG",
          systemPrompt:
            "Stage 6-7 (post_drc, atpg): Run post-scan DRC and TetraMAX Stuck-At & Transition ATPG pattern generation. Report exact Test Coverage and Fault Coverage separately.",
          retryLimit: 2,
        },
        position: { x: 680, y: 120 },
      },
      {
        id: "dft_report_signoff",
        kind: "agent",
        data: {
          label: "4. Report Analysis & Signoff",
          systemPrompt:
            "Analyze all generated DRC, Scan, Timing (WNS/TNS), Area, and ATPG reports via eda-toolbox automatic report analyzer. Summarize PASS/WARN/FAIL status, cite exact file:line anchors for IDE navigation, and recommend fixes for any violations.",
          retryLimit: 1,
        },
        position: { x: 920, y: 120 },
      },
      {
        id: "end",
        kind: "end",
        data: { label: stageLabel("end", "mode1") },
        position: { x: 1160, y: 120 },
      },
    ],
    lines: [
      {
        id: "start-synth",
        source: "start",
        target: "dft_rtl_synth",
        sourceHandle: FLOW_OUT,
        targetHandle: FLOW_IN,
      },
      {
        id: "synth-scan",
        source: "dft_rtl_synth",
        target: "dft_scan_insertion",
        sourceHandle: FLOW_OUT,
        targetHandle: FLOW_IN,
      },
      {
        id: "scan-atpg",
        source: "dft_scan_insertion",
        target: "dft_post_drc_atpg",
        sourceHandle: FLOW_OUT,
        targetHandle: FLOW_IN,
      },
      {
        id: "atpg-signoff",
        source: "dft_post_drc_atpg",
        target: "dft_report_signoff",
        sourceHandle: FLOW_OUT,
        targetHandle: FLOW_IN,
      },
      {
        id: "signoff-end",
        source: "dft_report_signoff",
        target: "end",
        sourceHandle: FLOW_OUT,
        targetHandle: FLOW_IN,
      },
    ],
  };
}

export const DEFAULT_UVM_WAVEFORM_WORKFLOW_ID = "tpl-builtin-uvm-waveform-debug-flow";

export function defaultUvmWaveformWorkflowTemplate(): Template {
  return {
    id: DEFAULT_UVM_WAVEFORM_WORKFLOW_ID,
    name: "UVM Verification & Waveform Debug Flow (Default)",
    description:
      "Built-in VerilogCoder-inspired verification workflow: UVM TB Setup -> Simulation & UVM Log Triage -> AST + VCD Waveform Root-Cause Trace -> RTL Fix & Coverage Signoff.",
    revision: 1,
    mode: "mode1",
    nodes: [
      {
        id: "start",
        kind: "start",
        data: { label: stageLabel("start", "mode1") },
        position: { x: 20, y: 120 },
      },
      {
        id: "uvm_tb_setup",
        kind: "agent",
        data: {
          label: "1. UVM TB & Test Setup",
          systemPrompt:
            "Inspect DUT RTL ports and spec, instantiate or adapt the UVM verification environment via eda_uvm_generate / eda_skill(uvm-environment-template), wire tb/<prefix>_if.sv and tb/<prefix>_tb.sv, and configure driver, monitor, scoreboard, and VCD dump.",
          retryLimit: 2,
        },
        position: { x: 200, y: 120 },
      },
      {
        id: "sim_uvm_triage",
        kind: "agent",
        data: {
          label: "2. Simulation & UVM Log Triage",
          systemPrompt:
            "Compile and run RTL/UVM simulation via eda_run (vcs/verilator/iverilog+vvp), then analyze the simulation log using eda_uvm_analyze_log to extract UVM_ERROR, UVM_FATAL, SVA assertion failures, coverage, and first failure timestamp.",
          retryLimit: 2,
        },
        position: { x: 440, y: 120 },
      },
      {
        id: "ast_waveform_trace",
        kind: "agent",
        data: {
          label: "3. AST + VCD Waveform Trace",
          systemPrompt:
            "When failures or mismatches occur, invoke eda_waveform_inspect and eda_waveform_trace (VerilogCoder-style k-hop RTL control-signal backtrace + centered VCD tabular trace + FF/latch sequential check) to pinpoint root-cause RTL lines and X/Z hazards.",
          retryLimit: 2,
        },
        position: { x: 680, y: 120 },
      },
      {
        id: "rtl_fix_signoff",
        kind: "agent",
        data: {
          label: "4. RTL Fix & Coverage Signoff",
          systemPrompt:
            "Apply minimal targeted fixes to the root-cause RTL or UVM testbench, re-run simulation and eda_uvm_analyze_log until UVM_ERROR=0 and UVM_FATAL=0, and summarize final PASS/WARN/FAIL status with clickable file:line references.",
          retryLimit: 2,
        },
        position: { x: 920, y: 120 },
      },
      {
        id: "end",
        kind: "end",
        data: { label: stageLabel("end", "mode1") },
        position: { x: 1160, y: 120 },
      },
    ],
    lines: [
      {
        id: "start-uvm",
        source: "start",
        target: "uvm_tb_setup",
        sourceHandle: FLOW_OUT,
        targetHandle: FLOW_IN,
      },
      {
        id: "uvm-sim",
        source: "uvm_tb_setup",
        target: "sim_uvm_triage",
        sourceHandle: FLOW_OUT,
        targetHandle: FLOW_IN,
      },
      {
        id: "sim-wave",
        source: "sim_uvm_triage",
        target: "ast_waveform_trace",
        sourceHandle: FLOW_OUT,
        targetHandle: FLOW_IN,
      },
      {
        id: "wave-fix",
        source: "ast_waveform_trace",
        target: "rtl_fix_signoff",
        sourceHandle: FLOW_OUT,
        targetHandle: FLOW_IN,
      },
      {
        id: "fix-end",
        source: "rtl_fix_signoff",
        target: "end",
        sourceHandle: FLOW_OUT,
        targetHandle: FLOW_IN,
      },
    ],
  };
}

export const DEFAULT_CDV_VCS_WORKFLOW_ID = "tpl-builtin-cdv-vcs-witness-flow";

export function defaultCdvVcsWorkflowTemplate(): Template {
  return {
    id: DEFAULT_CDV_VCS_WORKFLOW_ID,
    name: "Coverage-Driven UVM & Checker Witness Flow (Default)",
    description:
      "Built-in Linux VCS + FSDB + Verdi Coverage-Driven Verification workflow with Cross-Verified Anti-False-Pass Checker Witness gate (G4 -> G5).",
    revision: 1,
    mode: "mode1",
    nodes: [
      {
        id: "start",
        kind: "start",
        data: { label: stageLabel("start", "mode1") },
        position: { x: 20, y: 120 },
      },
      {
        id: "uvm_vplan_setup",
        kind: "agent",
        data: {
          label: "1. Spec VPlan & UVM Setup",
          systemPrompt:
            "Derive verification plan, covergroups, and independent scoreboard/checker witness tags from spec (never from RTL implementation). Instantiate or adapt UVM TB via eda_uvm_generate and ensure FSDB/VCD dump and coverage switches are wired.",
          retryLimit: 2,
        },
        position: { x: 190, y: 120 },
      },
      {
        id: "vcs_fsdb_sim",
        kind: "agent",
        data: {
          label: "2. Linux VCS + FSDB + Cov Run",
          systemPrompt:
            "Execute Linux VCS simulation via eda_vcs_run with FSDB waveform capture, -cm coverage collection, explicit checkerPattern, and pre/post SHA-256 source integrity digests.",
          retryLimit: 2,
        },
        position: { x: 420, y: 120 },
      },
      {
        id: "witness_cross_check",
        kind: "agent",
        data: {
          label: "3. Cross-Verified Checker Witness",
          systemPrompt:
            "Run eda_witness_verify with primary & secondary witness patterns and diff anti-weakening scan. Block any FALSE_PASS_BLOCKED run (empty checker observations, missing $finish, source modified during run, VIP edits, or weakened scoreboard/assertions).",
          retryLimit: 2,
        },
        position: { x: 650, y: 120 },
      },
      {
        id: "coverage_gap_closure",
        kind: "agent",
        data: {
          label: "4. Coverage-Driven Gap Closure",
          systemPrompt:
            "Only after Checker Witness PASS (G4), run eda_coverage_evaluate in verificationMode='cdv' on URG/simulation coverage reports. Separate formal UNR unreachable bins from actionable holes, rank multi-seed runs by marginal gain, apply constraint weight tuning (dist / solve-before) or directed negative sequences for error bins, and iterate until VPlan coverpoints & G5 targets close.",
          retryLimit: 3,
        },
        position: { x: 880, y: 120 },
      },
      {
        id: "waveform_debug_signoff",
        kind: "agent",
        data: {
          label: "5. Verdi / AST Debug & Signoff",
          systemPrompt:
            "For any remaining failure or corner-case anomaly, run eda_waveform_trace (VCD/AST) or offer eda_verdi_launch (FSDB + simv.daidir). Emit final signoff summary with G4 witness sightings, G5 coverage delta, and clickable file:line anchors.",
          retryLimit: 1,
        },
        position: { x: 1110, y: 120 },
      },
      {
        id: "end",
        kind: "end",
        data: { label: stageLabel("end", "mode1") },
        position: { x: 1340, y: 120 },
      },
    ],
    lines: [
      { id: "start-vplan", source: "start", target: "uvm_vplan_setup", sourceHandle: FLOW_OUT, targetHandle: FLOW_IN },
      { id: "vplan-vcs", source: "uvm_vplan_setup", target: "vcs_fsdb_sim", sourceHandle: FLOW_OUT, targetHandle: FLOW_IN },
      { id: "vcs-witness", source: "vcs_fsdb_sim", target: "witness_cross_check", sourceHandle: FLOW_OUT, targetHandle: FLOW_IN },
      { id: "witness-cov", source: "witness_cross_check", target: "coverage_gap_closure", sourceHandle: FLOW_OUT, targetHandle: FLOW_IN },
      { id: "cov-signoff", source: "coverage_gap_closure", target: "waveform_debug_signoff", sourceHandle: FLOW_OUT, targetHandle: FLOW_IN },
      { id: "signoff-end", source: "waveform_debug_signoff", target: "end", sourceHandle: FLOW_OUT, targetHandle: FLOW_IN },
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
        position: { x: 210, y: 80 },
      },
      {
        id: "end",
        kind: "end",
        data: { label: stageLabel("end", "mode1") },
        position: { x: 400, y: 80 },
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

export function issues(input: Graph) {
  if (new Set(input.lines.map((line) => line.id)).size !== input.lines.length)
    return ["Connection IDs must be unique"];
  const report = validateFlow(input);
  return report.issues.map((issue: { message: string }) => issue.message);
}

export function compile(input: Graph) {
  const problems = issues(input);
  if (problems.length) throw new Error(problems.join("\n"));
  if (input.mode !== "mode1")
    throw new Error("Select orchestration mode before running a workflow");
  const expanded = graph.parse(flattenSubgraphs(input));
  const steps = new Map(
    expanded.nodes.filter((node) => node.kind !== "proxy").map((node) => [node.id, node]),
  );
  const aliases = new Map(
    expanded.nodes
      .filter((node) => node.kind === "proxy")
      .map((node) => [node.id, node.proxySourceId ?? node.id]),
  );
  const canonical = (id: string) => aliases.get(id) ?? id;
  const edges = expanded.lines.map((edge) => ({
    ...edge,
    source: canonical(edge.source),
    target: canonical(edge.target),
  }));
  const flow = edges.filter(
    (edge) => edge.sourceHandle === FLOW_OUT && edge.targetHandle === FLOW_IN,
  );
  const feedback = new Set<string>(
    feedbackFlowView(expanded).feedback.map((edge: { id: string }) => edge.id),
  );
  const forward = flow.filter((edge) => !feedback.has(edge.id));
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
  for (const node of steps.values()) {
    if (
      node.kind === "group" &&
      (!Array.isArray(node.data.memberIds) || !node.data.memberIds.length)
    ) {
      throw new Error(`Add role nodes to team ${label(node)} before running`);
    }
  }
  const reached = new Set<string>();
  const path = new Set<string>();
  function visit(id: string) {
    if (path.has(id)) throw new Error("The forward flow contains a cycle");
    if (reached.has(id)) return;
    reached.add(id);
    path.add(id);
    for (const edge of forward) if (edge.source === id) visit(edge.target);
    path.delete(id);
  }
  visit(starts[0]!.id);
  if (!ends.some((node) => reached.has(node.id)))
    throw new Error("Connect the start node to an end node");
  return { steps, edges, flow, forward, feedback, start: starts[0]!.id, ends, reachable: reached };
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
