import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import {
  deleteOpenAiCustomProvider,
  buildOpenAiProviderEnvironment,
  maskApiKey,
  readOpenAiCustomProvidersConfig,
  upsertOpenAiCustomProvider,
} from "./openai-custom-provider-config.ts";
import { builtinPlugins } from "../plugins/builtin/index.ts";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../../..");

test("builtinPlugins embeds EDA tools while pruning removed provider clients", () => {
  assert.ok(builtinPlugins.includes("eda-toolbox"));
  assert.ok(builtinPlugins.includes("visual-workflow"));
  assert.ok(builtinPlugins.includes("codex-goal"));
  assert.ok(builtinPlugins.includes("codex-usage-source"));
  for (const removed of [
    "antigravity-provider",
    "claude-usage-source",
    "copilot-usage-source",
    "cursor-usage-source",
    "goose-provider",
    "hermes-provider",
    "kimi-usage-source",
    "minimax-usage-source",
    "omp-usage-source",
  ]) {
    assert.ok(
      !builtinPlugins.includes(removed),
      `Unexpected non-Codex plugin still listed: ${removed}`,
    );
  }
});

test("visual-workflow ships built-in DFT 7-stage and UVM/Waveform debug workflow templates", async () => {
  const graphsSrc = await readFile(
    path.join(repoRoot, "plugins/visual-workflow/server/graphs.ts"),
    "utf8",
  );
  assert.ok(graphsSrc.includes('DEFAULT_DFT_WORKFLOW_ID = "tpl-builtin-dft-7stage-flow"'));
  assert.ok(graphsSrc.includes("export function defaultDftWorkflowTemplate()"));
  assert.ok(graphsSrc.includes("dft_rtl_synth"));
  assert.ok(graphsSrc.includes("dft_scan_insertion"));
  assert.ok(graphsSrc.includes("dft_post_drc_atpg"));
  assert.ok(graphsSrc.includes("dft_report_signoff"));

  assert.ok(
    graphsSrc.includes('DEFAULT_UVM_WAVEFORM_WORKFLOW_ID = "tpl-builtin-uvm-waveform-debug-flow"'),
  );
  assert.ok(graphsSrc.includes("export function defaultUvmWaveformWorkflowTemplate()"));
  assert.ok(graphsSrc.includes("uvm_tb_setup"));
  assert.ok(graphsSrc.includes("ast_waveform_trace"));
  assert.ok(graphsSrc.includes('DEFAULT_CDV_VCS_WORKFLOW_ID = "tpl-builtin-cdv-vcs-witness-flow"'));
  assert.ok(graphsSrc.includes("export function defaultCdvVcsWorkflowTemplate()"));
  assert.ok(graphsSrc.includes("witness_cross_check"));
  assert.ok(graphsSrc.includes("coverage_gap_closure"));

  const serverSrc = await readFile(
    path.join(repoRoot, "plugins/visual-workflow/index.server.ts"),
    "utf8",
  );
  assert.ok(serverSrc.includes("ensureDefaultEdaTemplates"));

  const edaServerSrc = await readFile(
    path.join(repoRoot, "plugins/eda-toolbox/index.server.ts"),
    "utf8",
  );
  for (const toolName of [
    "eda_waveform_inspect",
    "eda_waveform_trace",
    "eda_waveform_classify_seq",
    "eda_uvm_generate",
    "eda_uvm_analyze_log",
    "eda_vcs_run",
    "eda_verdi_launch",
    "eda_witness_verify",
    "eda_coverage_evaluate",
  ]) {
    assert.ok(edaServerSrc.includes(`"${toolName}"`), `Expected agent tool ${toolName}`);
  }
});

test("OpenAI API sources keep API keys in a private sidecar and provider settings in agent_core/config.toml", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "paseo-openai-cfg-"));
  try {
    const configPath = path.join(dir, "config.toml");
    const initial = await readOpenAiCustomProvidersConfig(configPath);
    assert.equal(initial.providers.length, 0);
    assert.equal(initial.activeProvider, null);

    const saved = await upsertOpenAiCustomProvider(
      {
        id: "corp_openai",
        name: "Corporate OpenAI Gateway",
        baseUrl: "https://llm.internal.example/v1",
        envKey: "CORP_LLM_KEY",
        apiKey: "sk-corp-secret-9988",
        model: "gpt-4.1-mini",
        wireApi: "responses",
        contextWindow: 200000,
        maxOutputTokens: 32768,
        temperature: 0.65,
        topP: 0.9,
        setAsActive: false,
      },
      configPath,
    );

    assert.equal(saved.activeProvider, null);
    assert.equal(saved.activeModel, null);
    assert.equal(saved.providers.length, 1);
    assert.equal(saved.providers[0].maskedApiKey, maskApiKey("sk-corp-secret-9988"));
    assert.equal(saved.providers[0].wireApi, "responses");
    assert.equal(saved.providers[0].contextWindow, 200000);
    assert.equal(saved.providers[0].maxOutputTokens, 32768);
    assert.equal(saved.providers[0].temperature, 0.65);
    assert.equal(saved.providers[0].topP, 0.9);
    const providerConfig = await readFile(configPath, "utf8");
    assert.match(providerConfig, /custom_context_window = 200000/);
    assert.match(providerConfig, /env_key = "CORP_LLM_KEY"/);
    assert.match(providerConfig, /temperature = 0\.65/);
    assert.match(providerConfig, /top_p = 0\.9/);
    assert.doesNotMatch(providerConfig, /api_key\s*=/);
    assert.doesNotMatch(providerConfig, /sk-corp-secret-9988/);
    const secretPath = path.join(dir, "model-provider-secrets.json");
    const secrets = await readFile(secretPath, "utf8");
    assert.match(secrets, /sk-corp-secret-9988/);
    assert.equal((await stat(secretPath)).mode & 0o777, 0o600);
    assert.deepEqual(await buildOpenAiProviderEnvironment(configPath), {
      CORP_LLM_KEY: "sk-corp-secret-9988",
    });

    const deleted = await deleteOpenAiCustomProvider("corp_openai", configPath);
    assert.equal(deleted.providers.length, 0);
    assert.equal(deleted.activeProvider, null);
    assert.doesNotMatch(await readFile(secretPath, "utf8"), /sk-corp-secret-9988/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("provider-registry.ts restricts built-in backend to agent_core with DFT_AGENT_CORE_BIN support", async () => {
  const regSrc = await readFile(
    path.join(repoRoot, "packages/server/src/server/agent/provider-registry.ts"),
    "utf8",
  );
  assert.ok(regSrc.includes('export const ACTIVE_BUILTIN_PROVIDER_IDS = ["agent_core"] as const;'));
  assert.ok(regSrc.includes("process.env.DFT_AGENT_CORE_BIN"));

  const agentSrc = await readFile(
    path.join(
      repoRoot,
      "packages/server/src/server/agent/providers/agent-core-app-server-agent.ts",
    ),
    "utf8",
  );
  assert.ok(agentSrc.includes("export async function resolveAgentCoreBinaryPath()"));
  assert.ok(agentSrc.includes("process.env.DFT_AGENT_CORE_BIN"));
  assert.ok(agentSrc.includes('command: "agent_core"'));
  assert.ok(agentSrc.includes('"agent-core-bin"'));
});

test("packages/desktop electron-builder.yml, package.json, and main.ts are customized for v1.0 and agent_core", async () => {
  const yml = await readFile(path.join(repoRoot, "packages/desktop/electron-builder.yml"), "utf8");
  assert.ok(yml.includes("appId: com.edaagentstudio.desktop"));
  assert.ok(yml.includes("productName: EDA Agent Studio"));
  assert.ok(yml.includes("to: agent-core-bin"));
  assert.ok(yml.includes("repo: eda-agent-studio"));

  const pkg = JSON.parse(
    await readFile(path.join(repoRoot, "packages/desktop/package.json"), "utf8"),
  );
  assert.equal(pkg.version, "1.0.0");

  const mainTs = await readFile(path.join(repoRoot, "packages/desktop/src/main.ts"), "utf8");
  assert.ok(mainTs.includes('"EDA Agent Studio"'));
  assert.ok(mainTs.includes("resolveBundledAgentCoreBinary"));
  assert.ok(mainTs.includes("DFT_AGENT_CORE_BIN"));
});

test("packages/app IDE components & assistant file extensions support EDA deep linking", async () => {
  const { ASSISTANT_FILE_EXTENSIONS } = await import(
    path.join(repoRoot, "packages/app/src/assistant-file-links/extensions.ts")
  );
  for (const ext of ["sv", "v", "tcl", "sdc", "rpt", "log"]) {
    assert.ok(ASSISTANT_FILE_EXTENSIONS.has(ext), `Missing extension: ${ext}`);
  }

  const ideCtxSrc = await readFile(
    path.join(repoRoot, "packages/app/src/components/ide/IdeWorkspaceContext.tsx"),
    "utf8",
  );
  assert.ok(ideCtxSrc.includes("DFT_IDE_OPEN_EVENT"));
  assert.ok(ideCtxSrc.includes("parseIdeFileReference"));
  assert.ok(ideCtxSrc.includes("toggleDockMode"));

  const monacoSrc = await readFile(
    path.join(repoRoot, "packages/app/src/components/ide/MonacoVimPane.tsx"),
    "utf8",
  );
  assert.ok(monacoSrc.includes('import("monaco-editor")'));
  assert.ok(monacoSrc.includes('import("monaco-vim")'));
  assert.ok(monacoSrc.includes("initVimMode"));
  assert.ok(monacoSrc.includes('defineEx("write", "w"'));
  assert.ok(monacoSrc.includes("systemverilog"));
});
