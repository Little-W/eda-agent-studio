import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { resolveAgentCoreConfigPath } from "../plugins/eda-toolbox/server/openai-config.js";
import { evaluateCoverageDrivenGate, rankSeedRuns } from "../plugins/eda-toolbox/server/coverage-driver.js";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => readFileSync(path.join(REPO, rel), "utf8");

test("Studio home and port are completely isolated from Paseo", () => {
  const paseoHomeTs = read("packages/server/src/server/paseo-home.ts");
  assert.match(paseoHomeTs, /EDA_STUDIO_HOME/);
  assert.match(paseoHomeTs, /~\/\.eda-agent-studio/);
  assert.doesNotMatch(paseoHomeTs, /PASEO_HOME/);
  assert.doesNotMatch(paseoHomeTs, /~\/\.paseo/);

  assert.match(read("packages/server/src/server/config.ts"), /DEFAULT_PORT = 6789/);
  assert.match(read("packages/server/src/server/persisted-config.ts"), /127\.0\.0\.1:6789/);
  assert.match(read("packages/protocol/src/ssh-transport.ts"), /DEFAULT_SSH_DAEMON_PORT = 6789/);
  assert.match(read("packages/app/src/runtime/host-runtime.ts"), /localhost:6789/);
  assert.match(read("packages/desktop/src/main.ts"), /APP_SCHEME = "eda-studio"/);
  assert.match(read("packages/desktop/src/main.ts"), /"EDA Agent Studio"/);
  assert.match(read("packages/desktop/electron-builder.yml"), /appId: com\.edaagentstudio\.desktop/);
  assert.match(read("packages/desktop/electron-builder.yml"), /productName: EDA Agent Studio/);
  assert.doesNotMatch(read("packages/desktop/electron-builder.yml"), /^\s+-\s+paseo$/m);
});

test("agent_core home and binary resolution are completely isolated from codex_cli", () => {
  const prevCodexHome = process.env.CODEX_HOME;
  const prevCoreHome = process.env.EDA_AGENT_CORE_HOME;
  const prevStudioHome = process.env.EDA_STUDIO_HOME;
  try {
    process.env.CODEX_HOME = "/should/not/be/used/.codex";
    delete process.env.EDA_AGENT_CORE_HOME;
    delete process.env.EDA_STUDIO_HOME;

    const resolved = resolveAgentCoreConfigPath();
    assert.equal(
      resolved,
      path.join(os.homedir(), ".eda-agent-studio", "agent_core", "config.toml"),
    );
  } finally {
    if (prevCodexHome === undefined) delete process.env.CODEX_HOME;
    else process.env.CODEX_HOME = prevCodexHome;
    if (prevCoreHome === undefined) delete process.env.EDA_AGENT_CORE_HOME;
    else process.env.EDA_AGENT_CORE_HOME = prevCoreHome;
    if (prevStudioHome === undefined) delete process.env.EDA_STUDIO_HOME;
    else process.env.EDA_STUDIO_HOME = prevStudioHome;
  }

  const rustHomeDir = read("agent_core/utils/home-dir/src/lib.rs");
  assert.match(rustHomeDir, /EDA_AGENT_CORE_HOME/);
  assert.match(rustHomeDir, /\.eda-agent-studio/);
  assert.match(rustHomeDir, /"agent_core"/);

  const backendTs = read("packages/server/src/server/agent/providers/codex-app-server-agent.ts");
  assert.match(backendTs, /delete env\.CODEX_HOME/);
  assert.match(backendTs, /env\.EDA_AGENT_CORE_HOME = resolveAgentCoreHomeDir/);
  assert.doesNotMatch(backendTs, /findExecutable\("codex"\)/);
});

test("Client and protocol provider manifest use EDA Agent Core branding", () => {
  const manifest = read("packages/protocol/src/provider-manifest.ts");
  assert.match(manifest, /label: "EDA Agent Core"/);
  assert.doesNotMatch(manifest, /label: "Codex"/);

  const openaiUi = read("packages/app/src/components/settings/openai-api-config-section.tsx");
  assert.match(openaiUi, /EDA Agent Core OpenAI-Compatible API Source/);
  assert.doesNotMatch(openaiUi, /~\/\.codex\/config\.toml/);

  const toolboxUi = read("plugins/eda-toolbox/client/toolbox.tsx");
  assert.match(toolboxUi, /EDA Agent Core OpenAI-Compatible API Source/);
  assert.match(toolboxUi, /CDV \(Coverage-Driven\)/);
  assert.doesNotMatch(toolboxUi, /~\/\.codex\/config\.toml/);
});

test("CDV mode ranks seeds by marginal coverage, separates Formal UNR, traces VPlan, and emits constraint weight hints", async () => {
  const ranking = rankSeedRuns([
    { testName: "rand_a", seed: 101, hitBins: ["b1", "b2", "b3"], runtimeSec: 12 },
    { testName: "rand_b", seed: 102, hitBins: ["b1", "b2"], runtimeSec: 10 },
    { testName: "rand_c", seed: 103, hitBins: ["b2", "b4", "b5"], runtimeSec: 15 },
  ]);
  assert.equal(ranking.totalUniqueBins, 5);
  assert.equal(ranking.redundantSeedCount, 1);
  assert.equal(ranking.rankedRuns[0].seed, 101);
  assert.equal(ranking.rankedRuns[1].seed, 103);
  assert.equal(ranking.rankedRuns[2].redundant, true);

  const urgReport = [
    "SCORE   LINE   COND   TOGGLE FSM    BRANCH ASSERT GROUP",
    "91.00   94.00  88.00  89.00  90.00  88.50  95.00  92.00",
    "UNCOVERED bin cp_err.parity_inject [0/1] (0.00%)",
    "UNCOVERED bin cp_fifo.full_overflow [0/1] (0.00%)",
    "UNCOVERED bin cp_fsm.dead_state [0/1] (0.00%)",
  ].join("\n");

  const res = await evaluateCoverageDrivenGate({
    coverageText: urgReport,
    verificationMode: "cdv",
    witnessResult: { verdict: "PASS" },
    unrExclusions: [{ bin: "cp_fsm.dead_state", proofTool: "VC Formal UNR", reason: "Mutually exclusive reset decode" }],
    vplanItems: [
      { featureId: "VP-01", description: "Parity error handling", coverpoints: ["cp_err.parity_inject"] },
      { featureId: "VP-02", description: "Normal burst read", coverpoints: ["cp_burst.normal"] },
    ],
    seedRuns: [
      { testName: "rand_a", seed: 101, hitBins: ["b1", "b2"] },
      { testName: "rand_b", seed: 102, hitBins: ["b1"] },
    ],
  });

  assert.equal(res.verificationMode, "cdv");
  assert.equal(res.status, "WARN");
  assert.deepEqual(res.formalUnrExcludedBins, ["cp_fsm.dead_state"]);
  assert.equal(res.actionableUncoveredBinCount, 2);
  assert.equal(res.constraintWeightHints.length, 2);
  assert.equal(res.constraintWeightHints[0].strategy, "directed_negative_test");
  assert.equal(res.constraintWeightHints[1].strategy, "dist_boundary_weight");
  assert.equal(res.vplanTraceability[0].status, "OPEN");
  assert.equal(res.vplanTraceability[1].status, "CLOSED");
  assert.equal(res.seedRanking.redundantSeedCount, 1);
});
