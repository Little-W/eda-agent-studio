import type { DocumentFile, ReportFile } from "../shared/reports";

export type Library = "reports" | "documents";
type Kind = ReportFile["kind"];
const cache =
  /^(?:node_modules|__pycache__|venv|simv\.daidir|csrc|work\.lib|xsim\.dir|htmlcov|lcov-report|coverage-html|playwright-report|allure-report|site-packages|(?:.+\.)?vdb)$/i;
const reportExtension = /\.(?:rpt|report)(?:[.-]?\d+)?$/i;
const logExtension = /\.log(?:[.-]?\d+)?$/i;
const dataExtension = /\.(?:txt|csv|tsv|json|out|sum|summary|qor|timing|drc|lvs)$/i;
const markup = /\.(?:md|markdown|mdown)$/i;
const documentation = /^(?:docs?|documentation|manuals?|guides?|specs?|文档|设计文档|说明)$/i;
const note =
  /^(?:readme|changelog|changes|contributing|release[_ -]?notes|notes|license|authors|overview|architecture|requirements|specification|guide|说明|设计说明|使用说明)(?:[._ -].*)?$/i;
const outputDirectory =
  /^(?:reports?|run[_-]reports|summaries|eda-jobs|eda-vcs-runs|urg(?:Report)?|must_check)$/i;
const knownTool =
  /(?:^|[._-])(?:dc_shell|pt_shell|primetime|icc2?|innovus|genus|vivado|quartus|xsim|tessent|tmax|testmax|vcs|simv|urg|uvm|verilator|yosys|opensta|openroad|xrun|questa|vsim|spyglass|verdi)(?:[._-]|$)/i;

export function ignored(part: string) {
  return part.startsWith(".") || cache.test(part);
}

export function priorityDirectory(library: Library, name: string) {
  return (library === "reports" ? outputDirectory : documentation).test(name);
}

export function documentKind(path: string): DocumentFile["kind"] | undefined {
  const parts = path.split("/");
  if (parts.some(ignored)) return;
  const name = parts.pop()!;
  if (markup.test(name)) return "markdown";
  if (/\.(?:rst|adoc|asciidoc)$/i.test(name)) return "text";
  if (!name.includes(".") && note.test(name)) return "text";
  if (/\.txt$/i.test(name) && (note.test(name) || parts.some((p) => documentation.test(p))))
    return "text";
}

function category(tags: string): Kind | undefined {
  if (/\b(?:timing|sta|primetime|opensta|wns|tns|slack|setup|hold|pt shell)\b/.test(tags))
    return "timing";
  if (
    /\b(?:dft|atpg|tessent|testmax|tmax|scan|scanchains?|faults?|mbist|ijtag|edt|bscan)\b/.test(
      tags,
    )
  )
    return "dft";
  if (
    /\b(?:innovus|icc2?|physical|floorplan|placement|place|cts|route|routing|congestion|lvs|skew groups|macro instances|core box|openroad)\b/.test(
      tags,
    )
  )
    return "physical";
  if (
    /\b(?:vcs|simv|simulation|sim console|xsim|xrun|vsim|questa|urg(?:report)?|uvm|coverage|verilator|verdi)\b/.test(
      tags,
    )
  )
    return "simulation";
  if (
    /\b(?:dc|synthesis|synth|genus|yosys|area|qor|power|utili[sz]ation|check design|constraints?|vivado|quartus)\b/.test(
      tags,
    )
  )
    return "synthesis";
}

function signature(sample: string): Kind | undefined {
  if (
    /\b(?:WNS|TNS|slack)\b\s*(?:\([^\n)]{0,50}\))?\s*[:=]?\s*[-+.\d]|\b(?:Startpoint:|PrimeTime\s+(?:version|[A-Z]-20\d\d)|report_timing\b)/i.test(
      sample,
    )
  )
    return "timing";
  if (
    /\b(?:tessent\s+(?:shell|version)|report_scan_path|dft_drc|scan chains?\s*[:=]|(?:test|fault) coverage\b.{0,24}\d|ATPG statistics)\b/i.test(
      sample,
    )
  )
    return "dft";
  if (
    /\b(?:innovus\s+(?:version|implementation)|IC Compiler\s+(?:II|version)|report_congestion|LVS results?|DRC violations?)\b/i.test(
      sample,
    )
  )
    return "physical";
  if (
    /\b(?:UVM_(?:WARNING|ERROR|INFO|FATAL)|UVM Report Summary|VCS Simulation Report|Synopsys VCS|Verilator\s+\d|urgReport|covergroups?\s*[:=])\b/i.test(
      sample,
    )
  )
    return "simulation";
  if (
    /\b(?:Design Compiler\s+(?:version|[A-Z]-20\d\d)|dc_shell>|Vivado\s+v\d|Quartus\s+Prime.*Report|yosys\s+\d|report_area|report_qor|total cell area|total dynamic power|design utilization)\b/i.test(
      sample,
    )
  )
    return "synthesis";
}

function tokenize(value: string) {
  return value.toLowerCase().replace(/[._/ -]+/g, " ");
}

export function reportCandidate(name: string) {
  if (/\.json$/i.test(name))
    return /(?:^|[._/-])(?:report|metrics|qor|coverage|timing|summary)\.json$/i.test(name);
  return reportExtension.test(name) || logExtension.test(name) || dataExtension.test(name);
}

export function reportKind(path: string, sample = ""): Kind | undefined {
  const parts = path.split("/");
  if (parts.some(ignored)) return;
  const name = parts.pop()!;
  if (!reportCandidate(name) || documentKind(path)) return;
  const fileTags = tokenize(name);
  const direct = category(fileTags);
  const context = category(tokenize(parts.join("/")));
  const named = direct ?? (/\bdrc\b/.test(fileTags) ? (context ?? "physical") : undefined);
  const recognized = identifyOutput(parts, name, sample, named, context);
  if (recognized) return recognized;
  if (logExtension.test(name) || /\.json$/i.test(name)) return;
  if (!named) return;
  if (
    knownTool.test(name) ||
    /\b(?:qor|wns|tns|atpg|dft|mbist|sta|scanchains?|scan (?:path|chains?)|faults? coverage)\b/.test(
      fileTags,
    )
  )
    return named;
  if (
    parts.some((p) => outputDirectory.test(p)) &&
    /\b(?:timing|area|power|utili[sz]ation|coverage|drc|lvs|congestion|constraints?)\b/.test(
      fileTags,
    )
  )
    return named;
  if (/\b(?:report|summary)\b/.test(fileTags)) return named;
}

function metrics(sample: string): Kind | undefined {
  if (/"(?:wns|tns|slack)"\s*:\s*[-+.\d]/i.test(sample)) return "timing";
  if (/"(?:fault_coverage|test_coverage)"\s*:\s*[-+.\d]/i.test(sample)) return "dft";
  if (/"(?:cell_area|total_power)"\s*:\s*[-+.\d]/i.test(sample)) return "synthesis";
  if (/"(?:compileExit|simExit)"\s*:/i.test(sample)) return "simulation";
}

function identifyOutput(
  parts: string[],
  name: string,
  sample: string,
  named?: Kind,
  context?: Kind,
): Kind | undefined {
  if (/\.json$/i.test(name)) return metrics(sample);
  if (/^dashboard\.txt$/i.test(name) && parts.some((p) => /^urg(?:report)?$/i.test(p)))
    return "simulation";
  if (/\.(?:qor|timing|drc|lvs)$/i.test(name)) return named;
  if (reportExtension.test(name) || toolLog(parts, name)) {
    const fallback = context ?? (/\bsummar(?:y|ies)\b/.test(tokenize(name)) ? "summary" : "other");
    return named ?? signature(sample) ?? fallback;
  }
  return signature(sample);
}

function toolLog(parts: string[], name: string) {
  if (!logExtension.test(name)) return false;
  if (knownTool.test(name) || /^agent_atpg\.log$/i.test(name)) return true;
  if (parts.some((p) => /^eda-jobs$/i.test(p))) return /^(?:stdout|stderr)\.log$/i.test(name);
  return parts.some((p) => /^eda-vcs-runs$/i.test(p)) && /^sim_console\.log$/i.test(name);
}
