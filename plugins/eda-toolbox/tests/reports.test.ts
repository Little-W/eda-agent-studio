import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { buildTree, treeRows } from "../client/library-tree";
import {
  classifyReportLine,
  distributionMarkers,
  nearestMarker,
  scanReportMarkers,
} from "../report-editor/markers";
import {
  listWorkspaceDocuments,
  readWorkspaceDocument,
  listWorkspaceReports,
  readWorkspaceReport,
  reportKind,
  reportPreviewBytes,
} from "../server/report-library";

test("groups repeated names, counts nested files and reveals only the selected branch", () => {
  const files = [
    "run10/reports/dc/timing.rpt",
    "run2/reports/dc/timing.rpt",
    "run2/reports/dc/scan.rpt",
    "run2/reports/dc/area.rpt",
  ].map((path) => ({
    path,
    name: path.split("/").at(-1)!,
    size: 10,
    kind: reportKind(path)!,
    modifiedAt: 1,
  }));
  const grouped = buildTree(files, true, (label) => label, files[0]!.path);
  const rows = treeRows(grouped, new Map(), false);
  const timing = rows.find((row) => row.key === "kind:timing");
  assert.ok(timing && "count" in timing);
  assert.equal(timing.count, 2);
  assert.deepEqual(
    rows.flatMap((row) => ("file" in row ? [row.file.path] : [])),
    [files[0]!.path],
  );
  const collapsed = treeRows(grouped, new Map([["kind:timing", false]]), false);
  assert.equal(collapsed.length, 3);
  const folders = buildTree(files, false, (label) => label);
  const all = treeRows(folders, new Map(), true);
  assert.deepEqual(
    all.flatMap((row) => ("label" in row ? [row.label] : [])),
    ["run2/reports/dc", "run10/reports/dc"],
  );
  assert.equal(new Set(all.map((row) => row.key)).size, all.length);
  assert.equal(treeRows(folders, new Map(), false).length, 2);
});

test("groups report formats without indexing ordinary workspace files", () => {
  assert.equal(reportKind("run/reports/setup_timing.rpt"), "timing");
  assert.equal(reportKind("run/qor.rpt"), "synthesis");
  assert.equal(reportKind("run/reports/tessent_faults_au.txt"), "dft");
  assert.equal(reportKind("run/innovus.log1"), "physical");
  assert.equal(reportKind("run/urg/coverage.csv"), "simulation");
  assert.equal(reportKind("run/run_reports/eda.md"), undefined);
  assert.equal(reportKind("README.md"), undefined);
  assert.equal(reportKind("reports/secret.v"), undefined);
  assert.equal(reportKind(".git/reports/log.rpt"), undefined);
});

test("lists and opens only regular reports inside the current workspace", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "eda-report-test-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const workspace = join(root, "workspace");
  const outsider = join(root, "outside");
  await mkdir(join(workspace, "reports"), { recursive: true });
  await mkdir(outsider);
  const report = "WNS -0.12\nTest coverage 98.9%\n";
  await writeFile(join(workspace, "reports", "ab_timing.rpt"), report);
  await writeFile(join(workspace, "README.md"), "ordinary documentation");
  await writeFile(join(workspace, "reports", "binary.rpt"), Buffer.from([0xff, 0x00, 0x41]));
  await writeFile(join(workspace, "reports", "large.rpt"), "x".repeat(reportPreviewBytes + 1));
  await writeFile(join(outsider, "outside.rpt"), "outside");
  await symlink(join(outsider, "outside.rpt"), join(workspace, "reports", "alias.rpt"));
  await symlink(outsider, join(workspace, "linked-reports"));
  const indexed = await listWorkspaceReports(workspace);
  assert.deepEqual(indexed.reports.map(({ path }) => path).sort(), [
    "reports/ab_timing.rpt",
    "reports/large.rpt",
  ]);
  assert.equal(indexed.limited, false);
  const content = await readWorkspaceReport(workspace, join(workspace, "reports", "ab_timing.rpt"));
  assert.equal(content.status, "ready");
  if (content.status === "ready") assert.equal(content.text, report);
  assert.equal((await readWorkspaceReport(workspace, "reports/binary.rpt")).status, "not-text");
  assert.equal((await readWorkspaceReport(workspace, "reports/large.rpt")).status, "too-large");
  await assert.rejects(readWorkspaceReport(workspace, "../outside/outside.rpt"), /inside/);
  await assert.rejects(readWorkspaceReport(workspace, "reports/alias.rpt"), /links/);
  await assert.rejects(readWorkspaceReport(workspace, "linked-reports/outside.rpt"), /links/);
  await assert.rejects(readWorkspaceReport(workspace, "README.md"), /not a recognized/);
});

test("keeps tool results, documentation and unrelated files separate on list and read", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "eda-catalog-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const reports = {
    "reports/metrics.json": '{"wns":-0.1}',
    "dc/reports/timing.rpt.1": "WNS -0.03",
    "eda-vcs-runs/run1/report.json": '{"simExit":0}',
    "eda-jobs/run2/stdout.log": "dc_shell> report_area",
    "urgReport/dashboard.txt": "Total Coverage",
    "run/bus_smoke.log": "UVM_INFO top",
    "out/test.report": "ATPG statistics",
    "reports/design_timing.txt": "Startpoint: clk",
    "out/analysis.log": "Total cell area: 3.1",
  };
  const documents = {
    README: "The project",
    "docs/flow/指南.txt": "工艺参数",
    "reports/notes.md": "# Results",
    "guide.rst": "Help",
    "docs/run.adoc": "= Run",
  };
  const ignored = {
    "reports/timing.html": "WNS -0.03",
    "urgReport/index.htm": "Synopsys VCS",
    "out/timing.rpt": "<!-- generated -->\n<!DOCTYPE html><html>WNS -2</html>",
    "docs/web.md": "<html><body>Web</body></html>",
    "reports/setup.log": "npm install",
    "eda-jobs/run2/install.log": "some trace",
    "reports/config.json": '{"example":"Design Compiler"}',
    "reports/summary.json": '{"application":"Vivado"}',
    "reports/installed.txt": "Vivado, Tessent, Design Compiler, PrimeTime, Verilator",
    "reports/other.txt": "some text",
    "reports/empty.rpt": "",
    "node_modules/tool/docs/README.md": "Help",
    "simv.daidir/ignored.rpt": "UVM_INFO",
  };
  for (const [path, text] of Object.entries({ ...reports, ...documents, ...ignored })) {
    await mkdir(join(root, path, ".."), { recursive: true });
    await writeFile(join(root, path), text);
  }
  await symlink(join(root, "README"), join(root, "alias.md"));
  const r = await listWorkspaceReports(root);
  const d = await listWorkspaceDocuments(root);
  assert.deepEqual(r.reports.map((f) => f.path).sort(), Object.keys(reports).sort());
  assert.deepEqual(d.documents.map((f) => f.path).sort(), Object.keys(documents).sort());
  for (const file of r.reports) {
    assert.equal((await readWorkspaceReport(root, file.path)).file.kind, file.kind);
    await assert.rejects(readWorkspaceDocument(root, file.path));
  }
  for (const file of d.documents) {
    assert.equal((await readWorkspaceDocument(root, file.path)).file.kind, file.kind);
    await assert.rejects(readWorkspaceReport(root, file.path));
  }
  for (const path of Object.keys(ignored)) {
    await assert.rejects(readWorkspaceReport(root, path), path);
    await assert.rejects(readWorkspaceDocument(root, path), path);
  }
  await assert.rejects(readWorkspaceDocument(root, "alias.md"), /links/);
  await assert.rejects(readWorkspaceDocument(root, "../README.md"), /inside/);
});

test("distinguishes EDA diagnostics, timing sign and metric fields", () => {
  const rows = [
    ["\u001b[31m** Error: failed to load netlist\u001b[0m", "error"],
    ["[tool] WARNING: duplicate clock", "warning"],
    ["UVM_WARNING : 0 UVM_ERROR : 12", "error"],
    ["UVM_ERROR : 0 UVM_FATAL : 0", undefined],
    ["UVM_WARNING : 2", "warning"],
    ["0 out of 2590 sequential cells have violations", "drc"],
    ["0 DRC violations", "drc"],
    ["WNS = -0.00", "timing"],
    ["WNS = -.05", "error"],
    ["slack (VIOLATED) -0.09", "error"],
    ["Design (Hold) 0.03", "timing"],
    ["Fault coverage 98.49%", "coverage"],
    ["Total cell area: 45038.986683", "area"],
    ["Total dynamic power: 1.12 mW", "area"],
    ["DRC passed", "success"],
    ["dc_shell> echo Error", undefined],
    ["set delays slack", undefined],
  ] as const;
  for (const [line, kind] of rows) assert.equal(classifyReportLine(line), kind, line);
});

test("preserves precise line numbers through newline formats and long reports", () => {
  const lines = Array.from({ length: 85_000 }, (_, index) => {
    if (index === 3) return "Warning: check clock";
    if (index === 44_000) return "WNS -0.05";
    if (index === 84_998) return "Test coverage 98.90%";
    return "detail";
  });
  const { markers, lineCount } = scanReportMarkers(lines.join("\n"));
  assert.equal(lineCount, lines.length);
  assert.deepEqual(markers, [
    { line: 4, kind: "warning" },
    { line: 44_001, kind: "error" },
    { line: 84_999, kind: "coverage" },
  ]);
  assert.equal(nearestMarker(markers, 40_000)?.line, 44_001);
  assert.equal(nearestMarker(markers, lineCount)?.line, 84_999);
  const dense = Array.from({ length: 10_000 }, (_, index) => ({
    line: index + 1,
    kind: "warning" as const,
  }));
  const sampled = distributionMarkers(dense, dense.length, 100);
  assert.equal(sampled.length, 100);
  assert.equal(sampled.at(-1)?.line, 9_901);
  assert.deepEqual(scanReportMarkers("a\r\nWarning: x\rWNS 0.01\n").markers, [
    { line: 2, kind: "warning" },
    { line: 3, kind: "timing" },
  ]);
});
