import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { analyzeJobReports } from "./report-analyzer.js";
import {
  deleteOpenAiProvider,
  maskApiKey,
  readOpenAiConfig,
  saveOpenAiProvider,
} from "./openai-config.js";

test("Automatic EDA Report Analyzer parses DRC, Scan, Timing, Area, and ATPG with exact 1-based lineNumbers", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "eda-report-analyzer-"));
  try {
    const reportsDir = path.join(dir, "reports");
    await mkdir(reportsDir, { recursive: true });

    await writeFile(
      path.join(reportsDir, "post_drc.rpt"),
      [
        "DFT DRC Report",
        "Checking clock and reset controllability...",
        "D1 violation: Clock 'clk_gated' is not controllable at pin U_CG/CK",
        "Warning: Test clock skew exceeds 0.15ns on domain clk_core",
        "Total DRC violations: 1",
      ].join("\n"),
      "utf8",
    );

    await writeFile(
      path.join(reportsDir, "scan_chains.rpt"),
      [
        "Scan Path Report",
        "Number of scan chains: 2",
        "Scan chain 'chain_0' length: 240",
        "Scan chain 'chain_1' length: 120",
        "Total scan cells: 360",
      ].join("\n"),
      "utf8",
    );

    await writeFile(
      path.join(reportsDir, "timing.rpt"),
      [
        "Startpoint: u_alu/reg_a",
        "Endpoint: u_alu/reg_out",
        "  data required time                                   2.00",
        "  data arrival time                                   -2.35",
        "  slack (VIOLATED)                                    -0.35",
      ].join("\n"),
      "utf8",
    );

    await writeFile(
      path.join(reportsDir, "area.rpt"),
      [
        "Combinational area: 12540.50",
        "Noncombinational area: 8420.25",
        "Number of cells: 4120",
        "Total cell area: 20960.75",
      ].join("\n"),
      "utf8",
    );

    await writeFile(
      path.join(reportsDir, "atpg_summary.rpt"),
      [
        "Stuck-At Fault Summary",
        "Total faults: 120000",
        "Detected faults: 118200",
        "Test Coverage: 98.80%",
        "Fault Coverage: 98.50%",
        "Total patterns: 642",
        "",
        "Transition Fault Summary",
        "Total faults: 120000",
        "Detected faults: 105600",
        "Test Coverage: 91.20%",
        "Fault Coverage: 88.00%",
        "Total patterns: 1180",
      ].join("\n"),
      "utf8",
    );

    const analysis = await analyzeJobReports(dir);
    assert.equal(analysis.verdict, "FAIL");
    assert.equal(analysis.score, 61);
    assert.equal(analysis.metrics.drc.violations, 1);
    assert.equal(analysis.metrics.scan.chainCount, 2);
    assert.equal(analysis.metrics.scan.totalScanCells, 360);
    assert.equal(analysis.metrics.scan.balanceRatio, 0.5);
    assert.equal(analysis.metrics.timing.wns, -0.35);
    assert.equal(analysis.metrics.timing.tns, -0.35);
    assert.equal(analysis.metrics.timing.violatingPaths, 1);
    assert.equal(analysis.metrics.area.totalCellArea, 20960.75);
    assert.equal(analysis.metrics.atpg.stuckAt.testCoverage, 98.8);
    assert.equal(analysis.metrics.atpg.stuckAt.faultCoverage, 98.5);
    assert.equal(analysis.metrics.atpg.transition.testCoverage, 91.2);
    assert.equal(analysis.metrics.atpg.transition.faultCoverage, 88.0);

    // Verify exact 1-based lineNumber anchors
    const drcFinding = analysis.findings.find(
      (f) => f.category === "drc" && f.detail.includes("D1 violation"),
    );
    assert.ok(drcFinding, "Expected D1 DRC finding");
    assert.equal(drcFinding.lineNumber, 3);
    assert.equal(drcFinding.file, "reports/post_drc.rpt");

    const timingFinding = analysis.findings.find((f) => f.category === "timing");
    assert.ok(timingFinding, "Expected timing finding");
    assert.equal(timingFinding.lineNumber, 5);
    assert.equal(timingFinding.file, "reports/timing.rpt");

    const scanFinding = analysis.findings.find((f) => f.category === "scan");
    assert.ok(scanFinding, "Expected scan imbalance finding");
    assert.equal(scanFinding.lineNumber, 3);

    const safFinding = analysis.findings.find(
      (f) => f.category === "atpg" && f.title.startsWith("Stuck-At"),
    );
    assert.ok(safFinding, "Expected Stuck-At ATPG finding");
    assert.equal(safFinding.lineNumber, 5);

    const tdfFinding = analysis.findings.find(
      (f) => f.category === "atpg" && f.title.startsWith("Transition"),
    );
    assert.ok(tdfFinding, "Expected Transition ATPG finding");
    assert.equal(tdfFinding.lineNumber, 12);

    assert.ok(analysis.recommendations.length >= 2);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("Automatic EDA Report Analyzer returns PASS (score 100) for clean DFT reports", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "eda-report-pass-"));
  try {
    const reportsDir = path.join(dir, "reports");
    await mkdir(reportsDir, { recursive: true });
    await writeFile(
      path.join(reportsDir, "post_drc.rpt"),
      "Total DRC violations: 0\n",
      "utf8",
    );
    await writeFile(
      path.join(reportsDir, "timing.rpt"),
      "  slack (MET)                                          0.42\n",
      "utf8",
    );
    await writeFile(
      path.join(reportsDir, "atpg.rpt"),
      "Stuck-At Fault Summary\nTest Coverage: 99.4%\nFault Coverage: 99.1%\nTransition Fault Summary\nTest Coverage: 93.5%\nFault Coverage: 91.0%\n",
      "utf8",
    );
    const analysis = await analyzeJobReports(dir);
    assert.equal(analysis.verdict, "PASS");
    assert.equal(analysis.score, 100);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("OpenAI Custom API TOML config reads, upserts, masks keys, preserves unrelated sections, and deletes", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "codex-toml-"));
  try {
    const configPath = path.join(dir, "config.toml");
    await writeFile(
      configPath,
      [
        '# User comment preserved',
        'approval_policy = "on-request"',
        "",
        "[sandbox]",
        'mode = "workspace-write"',
        "",
      ].join("\n"),
      "utf8",
    );

    const saved = await saveOpenAiProvider(
      {
        id: "deepseek",
        name: "DeepSeek API",
        baseUrl: "https://api.deepseek.com/v1",
        envKey: "DEEPSEEK_API_KEY",
        apiKey: "sk-1234567890abcdef",
        model: "deepseek-reasoner",
        wireApi: "chat",
        contextWindow: 128000,
        maxOutputTokens: 16384,
        setAsActive: true,
      },
      configPath,
    );

    assert.equal(saved.activeProvider, "deepseek");
    assert.equal(saved.activeModel, "deepseek-reasoner");
    assert.equal(saved.providers.length, 1);
    assert.equal(saved.providers[0].maskedApiKey, maskApiKey("sk-1234567890abcdef"));
    assert.equal(saved.providers[0].hasApiKey, true);
    assert.equal(saved.providers[0].wireApi, "chat");
    assert.equal(saved.providers[0].contextWindow, 128000);
    assert.equal(saved.providers[0].maxOutputTokens, 16384);

    // Ensure raw TOML preserved unrelated sections
    const raw = await readFile(configPath, "utf8");
    assert.ok(raw.includes("[sandbox]"));
    assert.ok(raw.includes('mode = "workspace-write"'));
    assert.ok(raw.includes("[model_providers.deepseek]"));

    // Updating without apiKey preserves existing key
    const updated = await saveOpenAiProvider(
      {
        id: "deepseek",
        baseUrl: "https://api.deepseek.com/v1",
        wireApi: "responses",
      },
      configPath,
    );
    assert.equal(updated.providers[0].wireApi, "responses");
    assert.equal(updated.providers[0].hasApiKey, true);

    const afterDelete = await deleteOpenAiProvider("deepseek", configPath);
    assert.equal(afterDelete.providers.length, 0);
    assert.equal(afterDelete.activeProvider, null);

    const reread = await readOpenAiConfig(configPath);
    assert.equal(reread.providers.length, 0);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
