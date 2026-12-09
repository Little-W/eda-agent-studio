import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import {
  classifyVerificationDiff,
  computeSourceDigest,
  evaluateCheckerWitness,
} from "./checker-witness.js";
import { evaluateCoverageDrivenGate } from "./coverage-driver.js";
import { launchVerdi, listVcsRuns } from "./vcs-verdi.js";

test("Checker Witness passes genuine UVM run and blocks empty-checker, incomplete, tampered, and weakened false-pass runs", () => {
  const cleanLog = [
    "UVM_INFO @ 0ns: reporter [RNTST] Running test spi_smoke_test...",
    "UVM_INFO env/spi_scb.sv(44) @ 55ns: uvm_test_top.env.scb [WDOG_CHECK] Checked transaction #1 PASS",
    "UVM_INFO tb/spi_mon.sv(31) @ 95ns: uvm_test_top.env.mon [MON_TX] Observed 4 transfers",
    "$finish called from file tb/spi_tb.sv, line 110.",
    "--- UVM Report Summary ---",
    "UVM_INFO :    3",
    "UVM_WARNING :    0",
    "UVM_ERROR :    0",
    "UVM_FATAL :    0",
  ].join("\n");

  const passRes = evaluateCheckerWitness({
    logText: cleanLog,
    exitCode: 0,
    checkerPattern: "^UVM_INFO .*\\[WDOG_CHECK\\]",
    secondaryWitnessPattern: "\\[MON_TX\\]",
    preRunSourceSha256: "abc123",
    postRunSourceSha256: "abc123",
  });
  assert.equal(passRes.verdict, "PASS");
  assert.equal(passRes.falsePassDetected, false);
  assert.equal(passRes.primaryWitness.observations, 1);
  assert.equal(passRes.secondaryWitness.observations, 1);

  // False pass 1: UVM_ERROR=0 but checker never fired
  const emptyCheckerLog = [
    "UVM_INFO @ 0ns: reporter [RNTST] Running test spi_smoke_test...",
    "$finish called from file tb/spi_tb.sv, line 110.",
    "--- UVM Report Summary ---",
    "UVM_ERROR :    0",
    "UVM_FATAL :    0",
  ].join("\n");
  const blockedEmpty = evaluateCheckerWitness({
    logText: emptyCheckerLog,
    exitCode: 0,
    checkerPattern: "^UVM_INFO .*\\[WDOG_CHECK\\]",
  });
  assert.equal(blockedEmpty.verdict, "FALSE_PASS_BLOCKED");
  assert.equal(blockedEmpty.falsePassDetected, true);
  assert.ok(blockedEmpty.reasonCodes.includes("EMPTY_CHECKER_WITNESS"));

  // False pass 2: Missing $finish / incomplete termination
  const incompleteLog = "UVM_INFO @ 55ns: uvm_test_top.env.scb [WDOG_CHECK] Checked #1\n";
  const blockedIncomplete = evaluateCheckerWitness({
    logText: incompleteLog,
    exitCode: 0,
    checkerPattern: "^UVM_INFO .*\\[WDOG_CHECK\\]",
  });
  assert.equal(blockedIncomplete.verdict, "FALSE_PASS_BLOCKED");
  assert.ok(blockedIncomplete.reasonCodes.includes("INCOMPLETE_SIMULATION_NO_FINISH"));

  // False pass 3: Source modified mid-run
  const blockedTamper = evaluateCheckerWitness({
    logText: cleanLog,
    exitCode: 0,
    checkerPattern: "^UVM_INFO .*\\[WDOG_CHECK\\]",
    preRunSourceSha256: "sha_before",
    postRunSourceSha256: "sha_after",
  });
  assert.equal(blockedTamper.verdict, "FALSE_PASS_BLOCKED");
  assert.ok(blockedTamper.reasonCodes.includes("SOURCE_MODIFIED_DURING_RUN"));

  // False pass 4: Diff weakens assertions or touches VIP
  const weakeningDiff = [
    "--- a/env/spi_scb.sv",
    "+++ b/env/spi_scb.sv",
    "@@ -10,3 +10,4 @@",
    "+  $assertoff(0, spi_tb.u_dut);",
  ].join("\n");
  const blockedWeakening = evaluateCheckerWitness({
    logText: cleanLog,
    exitCode: 0,
    checkerPattern: "^UVM_INFO .*\\[WDOG_CHECK\\]",
    unifiedDiff: weakeningDiff,
  });
  assert.equal(blockedWeakening.verdict, "FALSE_PASS_BLOCKED");
  assert.ok(blockedWeakening.reasonCodes.includes("CHECKER_WEAKENING_BLOCKED"));

  const vipDiff = [
    "--- a/env/vip/axi_vip.sv",
    "+++ b/env/vip/axi_vip.sv",
    "@@ -1,2 +1,2 @@",
    "+  // illegal edit",
  ].join("\n");
  const vipCheck = classifyVerificationDiff(vipDiff);
  assert.equal(vipCheck.risk, "VIP_FORBIDDEN");
  assert.equal(vipCheck.permitted, false);
});

test("Coverage-Driven Verification enforces G4->G5 blocking, classifies URG bin gaps, and tracks iteration delta", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "eda-cdv-test-"));
  try {
    const historyPath = path.join(dir, "coverage-history.json");
    const urgDashRun1 = [
      "Total Coverage Summary",
      "SCORE   LINE   COND   TOGGLE FSM    BRANCH ASSERT GROUP",
      "85.00   88.00  80.00  82.00  86.00  84.00  92.00  81.50",
      "UNCOVERED bin cp_err_inject.crc_corrupt [0/1]",
      "UNCOVERED bin cp_fifo.full_wrap_boundary [0/1]",
    ].join("\n");

    // 1. Even with high coverage, G5 MUST be BLOCKED if Checker Witness failed/false-passed
    const blockedByG4 = await evaluateCoverageDrivenGate({
      coverageText: urgDashRun1,
      witnessResult: { verdict: "FALSE_PASS_BLOCKED" },
      targets: { functional: 80, line: 80 },
    });
    assert.equal(blockedByG4.status, "BLOCKED");
    assert.equal(blockedByG4.g4PrerequisitePassed, false);
    assert.ok(blockedByG4.reasonCodes.includes("G4_CHECKER_WITNESS_NOT_PASSED"));

    // 2. With G4 PASS, Run 1 identifies metric gaps + classified bin gaps
    const run1 = await evaluateCoverageDrivenGate({
      coverageText: urgDashRun1,
      witnessResult: { verdict: "PASS" },
      targets: { functional: 90, line: 90, toggle: 85, branch: 85, assertion: 90 },
      historyPath,
      runId: "run_1",
    });
    assert.equal(run1.status, "FAIL");
    assert.equal(run1.metrics.functional, 81.5);
    assert.equal(run1.metrics.line, 88);
    assert.equal(run1.uncoveredBinCount, 2);
    assert.ok(run1.gaps.some((g) => g.target === "cp_err_inject.crc_corrupt" && g.category === "error_injection_missing"));
    assert.ok(run1.gaps.some((g) => g.target === "cp_fifo.full_wrap_boundary" && g.category === "corner_boundary"));

    // 3. Run 2 closes coverage above target and reports positive iteration delta
    const urgDashRun2 = [
      "SCORE   LINE   COND   TOGGLE FSM    BRANCH ASSERT GROUP",
      "94.50   95.00  90.00  91.00  94.00  90.50  98.00  93.50",
    ].join("\n");
    const run2 = await evaluateCoverageDrivenGate({
      coverageText: urgDashRun2,
      witnessResult: { verdict: "PASS" },
      targets: { functional: 90, line: 90, toggle: 85, branch: 85, assertion: 90 },
      historyPath,
      runId: "run_2",
    });
    assert.equal(run2.status, "PASS");
    assert.equal(run2.iterationDelta.functional, 12);
    assert.equal(run2.iterationDelta.line, 7);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("Source SHA-256 digest detects modifications, Verdi launcher dry-run auto-discovers simv.daidir, and listVcsRuns sorts history", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "eda-vcs-verdi-"));
  try {
    await mkdir(path.join(dir, "rtl"), { recursive: true });
    await writeFile(path.join(dir, "rtl", "top.sv"), "module top; endmodule\n", "utf8");
    const d1 = await computeSourceDigest(dir);
    await writeFile(path.join(dir, "rtl", "top.sv"), "module top; wire a; endmodule\n", "utf8");
    const d2 = await computeSourceDigest(dir);
    assert.notEqual(d1.sha256, d2.sha256);

    const runDir = path.join(dir, "eda-vcs-runs", "smoke_s1_1000");
    await mkdir(path.join(runDir, "simv.daidir"), { recursive: true });
    const fsdb = path.join(runDir, "smoke_s1.fsdb");
    await writeFile(fsdb, "FSDB_MOCK_HEADER", "utf8");
    await writeFile(
      path.join(runDir, "report.json"),
      JSON.stringify({ runId: "smoke_s1_1000", caseName: "smoke", seed: 1, status: "PASS", startedAt: "2026-12-08T10:00:00Z" }),
      "utf8",
    );

    const verdiDry = await launchVerdi({ fsdbAbsolutePath: fsdb, dryRun: true });
    assert.equal(verdiDry.dryRun, true);
    assert.deepEqual(verdiDry.command, ["verdi", "-ssf", fsdb, "-dbdir", path.join(runDir, "simv.daidir")]);

    const runs = await listVcsRuns(dir);
    assert.equal(runs.length, 1);
    assert.equal(runs[0].runId, "smoke_s1_1000");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
