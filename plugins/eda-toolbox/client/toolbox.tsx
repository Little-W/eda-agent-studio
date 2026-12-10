import { useQuery } from "@tanstack/react-query";
import {
  type PluginScreenProps,
  type PluginSurfaceProps,
  type PluginWorkspacePanelProps,
  usePaseo,
  useRpc,
  useSettings,
  useWorkspace,
  useWorkspaceLayout,
} from "@getpaseo/plugin/client";
import { copyText, Loading, ScrollView, TextInput } from "@getpaseo/plugin/client/ui";
import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import { Pressable, Switch, Text, View } from "react-native";
import { ContextPicker } from "./context-picker.js";
import { Generation } from "./generation.js";
import { useLabels } from "./labels.js";
import type { ToolDraft } from "./model.js";
import { PathProvider } from "./paths.js";
import { InputPaths } from "./project-inputs.js";
import { Scripts } from "./scripts.js";
import { WorkflowLinks } from "./workflow-links.js";
import { Notice } from "./ui.js";
import {
  config,
  edaAnalyzeReport,
  edaCancel,
  edaEnvironment,
  edaJobs,
  edaOpenAiConfigDelete,
  edaOpenAiConfigGet,
  edaOpenAiConfigSave,
  edaProjects,
  edaRead,
  edaRun,
  edaCoverageEvaluate,
  edaUvmAnalyzeLog,
  edaUvmGenerate,
  edaVcsRun,
  edaVcsRuns,
  edaVerdiLaunch,
  edaWaveformInspect,
  edaWaveformTrace,
  edaWitnessVerify,
  object,
  tools,
} from "../shared/eda.js";
import type { z } from "zod";

type Project = z.output<typeof object>;
const emptyJobs: Project[] = [];
type Tool = (typeof tools)[number];

interface JobProgressStage {
  id: string;
  label: string;
  status: "pending" | "running" | "completed" | "failed";
  startedAt: string | null;
  finishedAt: string | null;
}

interface JobProgress {
  percent: number;
  currentStage: string | null;
  updatedAt?: string;
  stages: JobProgressStage[];
}

interface ReportFinding {
  id: string;
  category: string;
  severity: "error" | "warning" | "info";
  title: string;
  detail: string;
  file: string;
  absolutePath?: string;
  lineNumber: number;
}

interface ReportAnalysis {
  verdict: "PASS" | "WARN" | "FAIL";
  score: number;
  analyzedAt?: string;
  reportsScanned?: string[];
  findings?: ReportFinding[];
  recommendations?: string[];
  metrics?: {
    drc?: { violations?: number; warnings?: number };
    scan?: { chainCount?: number; totalScanCells?: number; balanceRatio?: number | null };
    timing?: { wns?: number | null; tns?: number | null; violatingPaths?: number };
    area?: { totalCellArea?: number | null; totalArea?: number | null; cellCount?: number | null };
    atpg?: {
      stuckAt?: {
        faultCoverage?: number | null;
        testCoverage?: number | null;
        patterns?: number | null;
      };
      transition?: {
        faultCoverage?: number | null;
        testCoverage?: number | null;
        patterns?: number | null;
      };
    };
  };
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

interface OpenAiProviderRow {
  id: string;
  name: string;
  baseUrl: string;
  envKey?: string;
  hasApiKey?: boolean;
  maskedApiKey?: string;
  model?: string;
  wireApi: "chat" | "responses";
  contextWindow?: number;
  maxOutputTokens?: number;
}

const DFT_IDE_OPEN_EVENT = "dft-studio:open-in-ide";

function openInStudioIde(filePath: string, lineNumber?: number) {
  if (typeof window === "undefined") return;
  window.dispatchEvent(
    new CustomEvent(DFT_IDE_OPEN_EVENT, {
      detail: {
        path: filePath,
        lineNumber: lineNumber && lineNumber > 0 ? lineNumber : 1,
        source: "eda-report",
      },
    }),
  );
}

function stageIcon(status: string) {
  switch (status) {
    case "completed":
      return "✓";
    case "running":
      return "▶";
    case "failed":
      return "✕";
    default:
      return "○";
  }
}

function controls(
  theme: PluginWorkspacePanelProps["theme"],
  disabled: boolean,
  tr: (label: string) => string,
) {
  const color = theme.colors.foreground,
    muted = theme.colors.foregroundMuted;
  return {
    text: (text: ReactNode) => (
      <Text selectable style={{ color }}>
        {typeof text === "string" ? tr(text) : text}
      </Text>
    ),
    heading: (text: string) => (
      <Text style={{ color, fontSize: 18, fontWeight: "600" }}>
        {typeof text === "string" ? tr(text) : text}
      </Text>
    ),
    button: (label: string, onPress: () => void) => (
      <Pressable
        accessibilityRole="button"
        disabled={disabled}
        onPress={onPress}
        style={{
          alignSelf: "flex-start",
          padding: 10,
          borderWidth: 1,
          borderColor: muted,
          opacity: disabled ? 0.5 : 1,
        }}
      >
        <Text style={{ color }}>{tr(label)}</Text>
      </Pressable>
    ),
    field: (name: string, value: string, onChangeText: (value: string) => void, multi = false) => (
      <TextInput
        placeholder={tr(name)}
        accessibilityLabel={tr(name)}
        value={value}
        onChangeText={onChangeText}
        multiline={multi}
        autoCapitalize="none"
        placeholderTextColor={muted}
        style={{
          color,
          borderWidth: 1,
          borderColor: muted,
          padding: 10,
          fontSize: 16,
          minHeight: multi ? 125 : 44,
        }}
      />
    ),
  };
}
const row = { flexDirection: "row", flexWrap: "wrap", gap: 8 } as const;

function OpenAiCustomApiPanel({ theme }: { theme: PluginSurfaceProps["theme"] }) {
  const tr = useLabels();
  const getConfig = useRpc(edaOpenAiConfigGet);
  const saveConfig = useRpc(edaOpenAiConfigSave);
  const deleteConfig = useRpc(edaOpenAiConfigDelete);

  const configQuery = useQuery({
    queryKey: ["eda-openai-config"],
    queryFn: () => getConfig({}),
  });

  const [id, setId] = useState("custom_openai");
  const [name, setName] = useState("Custom OpenAI API");
  const [baseUrl, setBaseUrl] = useState("https://api.openai.com/v1");
  const [envKey, setEnvKey] = useState("OPENAI_API_KEY");
  const [apiKey, setApiKey] = useState("");
  const [model, setModel] = useState("gpt-4.1");
  const [wireApi, setWireApi] = useState<"chat" | "responses">("chat");
  const [contextWindow, setContextWindow] = useState("128000");
  const [maxOutputTokens, setMaxOutputTokens] = useState("16384");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const ui = controls(theme, busy, tr);

  const snapshot = configQuery.data as
    | {
        configPath?: string;
        activeProvider?: string | null;
        activeModel?: string | null;
        providers?: OpenAiProviderRow[];
      }
    | undefined;
  const providers = Array.isArray(snapshot?.providers) ? snapshot.providers : [];

  async function save(setAsActive: boolean) {
    setBusy(true);
    setMessage("");
    try {
      await saveConfig({
        id: id.trim(),
        name: name.trim() || undefined,
        baseUrl: baseUrl.trim(),
        envKey: envKey.trim() || undefined,
        apiKey: apiKey.trim() || undefined,
        model: model.trim() || undefined,
        wireApi,
        contextWindow: contextWindow.trim() ? Number.parseInt(contextWindow.trim(), 10) : undefined,
        maxOutputTokens: maxOutputTokens.trim()
          ? Number.parseInt(maxOutputTokens.trim(), 10)
          : undefined,
        setAsActive,
      });
      setApiKey("");
      await configQuery.refetch();
      setMessage(
        setAsActive
          ? `Saved and activated '${id.trim()}' in ~/.eda-agent-studio/agent_core/config.toml`
          : `Saved '${id.trim()}' in ~/.eda-agent-studio/agent_core/config.toml`,
      );
    } catch (err) {
      setMessage(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  async function remove(providerId: string) {
    setBusy(true);
    setMessage("");
    try {
      await deleteConfig({ id: providerId });
      await configQuery.refetch();
      setMessage(`Deleted '${providerId}'`);
    } catch (err) {
      setMessage(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <View style={{ gap: 10 }}>
      {ui.heading(
        "EDA Agent Core OpenAI-Compatible API Source (~/.eda-agent-studio/agent_core/config.toml)",
      )}
      {ui.text(
        `Config: ${snapshot?.configPath ?? "~/.eda-agent-studio/agent_core/config.toml"} · Active: ${snapshot?.activeProvider ?? "default"} · Model: ${snapshot?.activeModel ?? "default"}`,
      )}
      {providers.map((p) => (
        <View
          key={p.id}
          style={{
            borderWidth: 1,
            borderColor: theme.colors.foregroundMuted,
            padding: 8,
            gap: 6,
          }}
        >
          {ui.text(
            `${p.name} (${p.id})${snapshot?.activeProvider === p.id ? " [ACTIVE]" : ""} · ${p.baseUrl} · wire_api=${p.wireApi}${p.model ? ` · model=${p.model}` : ""}${p.maskedApiKey ? ` · key=${p.maskedApiKey}` : ""}`,
          )}
          <View style={row}>
            {ui.button("Load into form", () => {
              setId(p.id);
              setName(p.name);
              setBaseUrl(p.baseUrl);
              setEnvKey(p.envKey ?? "");
              setModel(p.model ?? "");
              setWireApi(p.wireApi);
              setContextWindow(p.contextWindow ? String(p.contextWindow) : "");
              setMaxOutputTokens(p.maxOutputTokens ? String(p.maxOutputTokens) : "");
            })}
            {ui.button("Delete", () => void remove(p.id))}
          </View>
        </View>
      ))}
      {ui.field("Provider ID (e.g. deepseek, ollama, custom_openai)", id, setId)}
      {ui.field("Display name", name, setName)}
      {ui.field("Base URL (e.g. https://api.openai.com/v1)", baseUrl, setBaseUrl)}
      {ui.field("Model ID (e.g. gpt-4.1, deepseek-reasoner)", model, setModel)}
      {ui.field("Env key name (e.g. OPENAI_API_KEY)", envKey, setEnvKey)}
      {ui.field("API Key (optional, masked on read; blank keeps existing)", apiKey, setApiKey)}
      <View style={row}>
        {(["chat", "responses"] as const).map((mode) => (
          <View key={mode}>
            {ui.button(wireApi === mode ? `✓ wire_api = "${mode}"` : `wire_api = "${mode}"`, () =>
              setWireApi(mode),
            )}
          </View>
        ))}
      </View>
      {ui.field("Context window (tokens)", contextWindow, setContextWindow)}
      {ui.field("Max output tokens", maxOutputTokens, setMaxOutputTokens)}
      <View style={row}>
        {ui.button("Save & Activate Provider", () => void save(true))}
        {ui.button("Save Provider Only", () => void save(false))}
      </View>
      {message ? ui.text(message) : null}
    </View>
  );
}

export function ToolboxSettings({ theme }: PluginSurfaceProps) {
  const tr = useLabels();
  const settings = useSettings(config);
  if (settings.status !== "ready") {
    const ui = controls(theme, false, tr);
    return (
      <ScrollView contentContainerStyle={{ padding: 16, gap: 12 }}>
        {ui.text(settings.status === "loading" ? "Loading…" : settings.error)}
        {settings.status === "invalid"
          ? ui.button("Reset settings", () => void settings.reset())
          : null}
      </ScrollView>
    );
  }
  return <SettingsForm key={settings.revision} theme={theme} settings={settings} />;
}

function SettingsForm({
  theme,
  settings,
}: {
  theme: PluginSurfaceProps["theme"];
  settings: Extract<ReturnType<typeof useSettings<typeof config.schema>>, { status: "ready" }>;
}) {
  const tr = useLabels();
  const [values, setValues] = useState(settings.values);
  const [concurrency, setConcurrency] = useState(String(values.maxConcurrent));
  const ui = controls(theme, settings.saving, tr);
  return (
    <ScrollView contentContainerStyle={{ padding: 16, gap: 16 }}>
      <OpenAiCustomApiPanel theme={theme} />
      {ui.heading("EDA executables")}
      {ui.text(
        "Provide absolute paths for the tools available on this host. An empty field disables that tool.",
      )}
      <View style={row}>
        {ui.text("Enable EDA tools for agents")}
        <Switch
          accessibilityLabel="Enable EDA tools for agents"
          value={values.agentTools}
          onValueChange={(agentTools) => setValues({ ...values, agentTools })}
        />
      </View>
      {ui.field("Maximum concurrent jobs", concurrency, setConcurrency)}
      {tools.map((name) => (
        <View key={name} style={{ gap: 5 }}>
          {ui.text(name)}
          {ui.field(`Executable for ${name}`, values.commands[name] ?? "", (value) =>
            setValues({ ...values, commands: { ...values.commands, [name]: value } }),
          )}
        </View>
      ))}
      {ui.button(
        "Save settings",
        () =>
          void settings.save({ ...values, maxConcurrent: Number(concurrency) }, settings.revision),
      )}
      {settings.saveError ? ui.text(settings.saveError) : null}
    </ScrollView>
  );
}

function WaveformUvmPanel({
  theme,
  workspaceId,
  hostId,
  workflowRunId,
}: {
  theme: PluginSurfaceProps["theme"];
  workspaceId: string;
  hostId: string;
  workflowRunId?: string;
}) {
  const tr = useLabels();
  const inspectVcd = useRpc(edaWaveformInspect);
  const traceWave = useRpc(edaWaveformTrace);
  const genUvm = useRpc(edaUvmGenerate);
  const analyzeLog = useRpc(edaUvmAnalyzeLog);
  const runVcs = useRpc(edaVcsRun);
  const fetchVcsRuns = useRpc(edaVcsRuns);
  const openVerdi = useRpc(edaVerdiLaunch);
  const verifyWitness = useRpc(edaWitnessVerify);
  const evalCoverage = useRpc(edaCoverageEvaluate);
  const vcsRunsQuery = useQuery({
    queryKey: ["eda-vcs-runs", hostId, workspaceId, workflowRunId],
    queryFn: () => fetchVcsRuns({ workspaceId, workflowRunId }),
    refetchInterval: 2500,
  });

  const [vcdPath, setVcdPath] = useState("sim/wave.vcd");
  const [rtlPaths, setRtlPaths] = useState("rtl/top.sv");
  const [targetSignals, setTargetSignals] = useState("");
  const [mismatchTime, setMismatchTime] = useState("");
  const [traceLevel, setTraceLevel] = useState("2");

  const [uvmDest, setUvmDest] = useState("uvm_tb");
  const [uvmPrefix, setUvmPrefix] = useState("dut");
  const [uvmDutTop, setUvmDutTop] = useState("dut_top");
  const [uvmClock, setUvmClock] = useState("clk");
  const [uvmReset, setUvmReset] = useState("rst_n");
  const [uvmPeriod, setUvmPeriod] = useState("10");
  const [uvmRtlList, setUvmRtlList] = useState("");

  const [logPath, setLogPath] = useState("sim/uvm.log");
  const [vcsCase, setVcsCase] = useState("smoke");
  const [verificationMode, setVerificationMode] = useState<
    "directed" | "constrained_random" | "cdv"
  >("cdv");
  const [vcsSeed, setVcsSeed] = useState("1");
  const [vcsSetup, setVcsSetup] = useState("");
  const [vcsFsdb, setVcsFsdb] = useState(true);
  const [vcsCov, setVcsCov] = useState(true);
  const [checkerPattern, setCheckerPattern] = useState("^UVM_INFO .*\\[.*CHECK.*\\]");
  const [secondaryPattern, setSecondaryPattern] = useState("");
  const [covReportPath, setCovReportPath] = useState("sim/urgReport/dashboard.txt");
  const [covTargetFunc, setCovTargetFunc] = useState("90");
  const [fsdbPath, setFsdbPath] = useState("");

  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [waveResult, setWaveResult] = useState<Record<string, unknown> | null>(null);
  const [uvmGenResult, setUvmGenResult] = useState<Record<string, unknown> | null>(null);
  const [uvmLogResult, setUvmLogResult] = useState<Record<string, unknown> | null>(null);
  const [vcsResult, setVcsResult] = useState<Record<string, unknown> | null>(null);
  const [witnessResult, setWitnessResult] = useState<Record<string, unknown> | null>(null);
  const [covResult, setCovResult] = useState<Record<string, unknown> | null>(null);
  const [verdiStatus, setVerdiStatus] = useState("");

  const ui = controls(theme, busy, tr);

  async function runAction(fn: () => Promise<void>) {
    setBusy(true);
    setError("");
    try {
      await fn();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  const anchors = Array.isArray(waveResult?.codeAnchors)
    ? (waveResult.codeAnchors as Array<{
        signal: string;
        level: number;
        file: string;
        startLine: number;
        snippet?: string;
      }>)
    : [];
  const logFindings = Array.isArray(uvmLogResult?.findings)
    ? (uvmLogResult.findings as Array<{
        id: string;
        level?: string;
        title: string;
        file: string;
        lineNumber: number;
      }>)
    : [];
  const tabular = waveResult?.tabular as { tableText?: string } | undefined;

  return (
    <View style={{ gap: 12 }}>
      {error ? ui.text(`Error: ${error}`) : null}

      {ui.heading("VCD Waveform & VerilogCoder AST Root-Cause Tracer")}
      {ui.field("VCD file path (workspace-relative)", vcdPath, setVcdPath)}
      {ui.field("RTL source path(s), comma-separated", rtlPaths, setRtlPaths)}
      {ui.field(
        "Target/mismatched signals, comma-separated (optional)",
        targetSignals,
        setTargetSignals,
      )}
      <View style={row}>
        {ui.field("Mismatch time (optional)", mismatchTime, setMismatchTime)}
        {ui.field("Trace depth k (1-6)", traceLevel, setTraceLevel)}
      </View>
      <View style={row}>
        {ui.button(
          "Inspect VCD",
          () =>
            void runAction(async () => {
              const sigs = targetSignals
                .split(",")
                .map((s) => s.trim())
                .filter(Boolean);
              const res = await inspectVcd({
                workspaceId,
                vcdPath: vcdPath.trim(),
                signals: sigs.length ? sigs : undefined,
                centerTime: mismatchTime.trim() ? Number(mismatchTime.trim()) : undefined,
                windowSize: 12,
                format: "hex",
              });
              setWaveResult(res as Record<string, unknown>);
            }),
        )}
        {ui.button(
          "Trace Root Cause (AST + VCD)",
          () =>
            void runAction(async () => {
              const rtls = rtlPaths
                .split(",")
                .map((s) => s.trim())
                .filter(Boolean);
              const sigs = targetSignals
                .split(",")
                .map((s) => s.trim())
                .filter(Boolean);
              const res = await traceWave({
                workspaceId,
                vcdPath: vcdPath.trim(),
                rtlPaths: rtls,
                targetSignals: sigs,
                mismatchTime: mismatchTime.trim() ? Number(mismatchTime.trim()) : undefined,
                traceLevel: Math.max(1, Math.min(6, Number.parseInt(traceLevel, 10) || 2)),
                windowSize: 12,
              });
              setWaveResult(res as Record<string, unknown>);
            }),
        )}
      </View>

      {waveResult ? (
        <View
          style={{
            borderWidth: 1,
            borderColor: theme.colors.foregroundMuted,
            padding: 10,
            gap: 8,
          }}
        >
          {ui.text(
            `Timescale: ${String(waveResult.timescale ?? "1ns")} · End: ${String(waveResult.endTime ?? 0)} · X/Z Hazards: ${String(waveResult.xzHazardCount ?? 0)}`,
          )}
          {tabular?.tableText ? ui.text(tabular.tableText) : null}
          {anchors.length > 0 ? (
            <View style={{ gap: 6 }}>
              {ui.text("Traced RTL Anchors (click to jump in Monaco IDE):")}
              {anchors.map((a) => (
                <View key={`${a.file}-${a.startLine}-${a.signal}`}>
                  {ui.button(`[L${a.level}] ${a.signal} — ${a.file}:${a.startLine}`, () =>
                    openInStudioIde(a.file, a.startLine),
                  )}
                </View>
              ))}
            </View>
          ) : null}
        </View>
      ) : null}

      {ui.heading("UVM Verification Environment Generator")}
      {ui.field("Destination directory", uvmDest, setUvmDest)}
      <View style={row}>
        {ui.field("Prefix (snake_case)", uvmPrefix, setUvmPrefix)}
        {ui.field("DUT top module", uvmDutTop, setUvmDutTop)}
      </View>
      <View style={row}>
        {ui.field("Clock signal", uvmClock, setUvmClock)}
        {ui.field("Reset signal", uvmReset, setUvmReset)}
        {ui.field("Clock period (ns)", uvmPeriod, setUvmPeriod)}
      </View>
      {ui.field(
        "RTL files for vcs_com/rtl.f, comma-separated (optional)",
        uvmRtlList,
        setUvmRtlList,
      )}
      {ui.button(
        "Generate UVM Environment",
        () =>
          void runAction(async () => {
            const rtls = uvmRtlList
              .split(",")
              .map((s) => s.trim())
              .filter(Boolean);
            const res = await genUvm({
              workspaceId,
              dest: uvmDest.trim(),
              prefix: uvmPrefix.trim(),
              dutTop: uvmDutTop.trim(),
              clock: uvmClock.trim() || "clk",
              reset: uvmReset.trim() || "rst_n",
              clockPeriodNs: Number.parseFloat(uvmPeriod) || 10,
              rtlFiles: rtls,
            });
            setUvmGenResult(res as Record<string, unknown>);
          }),
      )}
      {uvmGenResult ? (
        <View
          style={{
            borderWidth: 1,
            borderColor: theme.colors.foregroundMuted,
            padding: 10,
            gap: 6,
          }}
        >
          {ui.text(
            `Generated ${String(uvmGenResult.fileCount ?? 0)} UVM files in ${String(uvmGenResult.destDir ?? uvmDest)}`,
          )}
          {ui.button(`Open tb/${uvmPrefix}_tb.sv in IDE`, () =>
            openInStudioIde(`${uvmDest.trim()}/tb/${uvmPrefix.trim()}_tb.sv`, 1),
          )}
        </View>
      ) : null}

      {ui.heading("UVM & Simulation Log Analyzer")}
      {ui.field("Simulation / UVM log path (workspace-relative)", logPath, setLogPath)}
      {ui.button(
        "Analyze UVM / Sim Log",
        () =>
          void runAction(async () => {
            const res = await analyzeLog({
              workspaceId,
              logPath: logPath.trim(),
              vcdPath: vcdPath.trim() || undefined,
            });
            setUvmLogResult(res as Record<string, unknown>);
          }),
      )}
      {uvmLogResult ? (
        <View
          style={{
            borderWidth: 1,
            borderColor: theme.colors.foregroundMuted,
            padding: 10,
            gap: 6,
          }}
        >
          {ui.text(
            `Verdict: ${String(uvmLogResult.verdict ?? "N/A")} (Score ${String(uvmLogResult.score ?? 0)}/100)${
              uvmLogResult.firstFailureTimeNs != null
                ? ` · First Failure @ ${String(uvmLogResult.firstFailureTimeNs)}ns`
                : ""
            }`,
          )}
          {logFindings.map((f) => (
            <View key={f.id}>
              {ui.button(`${f.title} — ${f.file}:${f.lineNumber}`, () =>
                openInStudioIde(f.file, f.lineNumber),
              )}
            </View>
          ))}
        </View>
      ) : null}

      {ui.heading("Linux VCS + FSDB Runner, CDV Mode & One-Click Verdi")}
      <View style={row}>
        {ui.button(verificationMode === "directed" ? "✓ Directed" : "Directed", () =>
          setVerificationMode("directed"),
        )}
        {ui.button(
          verificationMode === "constrained_random" ? "✓ Constrained-Random" : "Constrained-Random",
          () => setVerificationMode("constrained_random"),
        )}
        {ui.button(
          verificationMode === "cdv" ? "✓ CDV (Coverage-Driven)" : "CDV (Coverage-Driven)",
          () => {
            setVerificationMode("cdv");
            setVcsCov(true);
          },
        )}
      </View>
      <View style={row}>
        {ui.field("VCS case name", vcsCase, setVcsCase)}
        {ui.field("Random seed", vcsSeed, setVcsSeed)}
      </View>
      {ui.field("Linux site setup script (optional)", vcsSetup, setVcsSetup)}
      {ui.field(
        "Primary Checker Witness regex (anti-false-pass)",
        checkerPattern,
        setCheckerPattern,
      )}
      {ui.field("Secondary Cross-Witness regex (optional)", secondaryPattern, setSecondaryPattern)}
      <View style={row}>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
          {ui.text("FSDB")}
          <Switch value={vcsFsdb} onValueChange={setVcsFsdb} />
        </View>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
          {ui.text("Coverage (-cm)")}
          <Switch value={vcsCov} onValueChange={setVcsCov} />
        </View>
      </View>
      <View style={row}>
        {ui.button(
          "Run VCS + FSDB + Witness",
          () =>
            void runAction(async () => {
              const res = await runVcs({
                workspaceId,
                workflowRunId,
                caseName: vcsCase.trim() || "smoke",
                verificationMode,
                seed: Math.max(1, Number.parseInt(vcsSeed, 10) || 1),
                rtlFilelist: "vcs_com/rtl.f",
                verifFilelist: "vcs_com/verif.f",
                enableFsdb: vcsFsdb,
                enableCoverage: vcsCov,
                setupScript: vcsSetup.trim() || undefined,
                checkerPattern: checkerPattern.trim() || undefined,
                secondaryWitnessPattern: secondaryPattern.trim() || undefined,
                minObservations: 1,
                timeoutSeconds: 600,
              });
              setVcsResult(res as Record<string, unknown>);
              if (typeof res.fsdbPath === "string") setFsdbPath(res.fsdbPath);
              await vcsRunsQuery.refetch();
            }),
        )}
        {ui.button(
          "Verify Checker Witness",
          () =>
            void runAction(async () => {
              const res = await verifyWitness({
                workspaceId,
                logPath: logPath.trim(),
                exitCode: 0,
                checkerPattern: checkerPattern.trim() || undefined,
                secondaryWitnessPattern: secondaryPattern.trim() || undefined,
                minObservations: 1,
                requireCompletionMarker: true,
              });
              setWitnessResult(res as Record<string, unknown>);
            }),
        )}
      </View>

      {ui.field("FSDB path for Verdi (workspace-relative)", fsdbPath, setFsdbPath)}
      {ui.button(
        "Open in Verdi",
        () =>
          void runAction(async () => {
            const res = await openVerdi({
              workspaceId,
              fsdbPath: fsdbPath.trim(),
              setupScript: vcsSetup.trim() || undefined,
              dryRun: false,
            });
            setVerdiStatus(
              `Verdi launched (PID ${String(res.pid ?? "N/A")}) for ${fsdbPath.trim()}`,
            );
          }),
      )}
      {verdiStatus ? ui.text(verdiStatus) : null}

      {(vcsRunsQuery.data ?? []).slice(0, 6).map((run) => (
        <View
          key={String(run.runId)}
          style={{
            borderWidth: 1,
            borderColor: theme.colors.foregroundMuted,
            padding: 8,
            gap: 6,
          }}
        >
          {ui.text(
            `${String(run.caseName)} (seed ${String(run.seed)}) · ${String(run.status)}${
              run.sourceChangedDuringRun ? " · SOURCE_TAMPERED" : ""
            }`,
          )}
          <View style={row}>
            {typeof run.simLog === "string"
              ? ui.button("Open log in IDE", () => openInStudioIde(String(run.simLog), 1))
              : null}
            {typeof run.fsdbPath === "string"
              ? ui.button(
                  "Open in Verdi",
                  () =>
                    void runAction(async () => {
                      const res = await openVerdi({
                        workspaceId,
                        fsdbPath: String(run.fsdbPath),
                        dbDir: typeof run.dbDir === "string" ? String(run.dbDir) : undefined,
                        setupScript: vcsSetup.trim() || undefined,
                        dryRun: false,
                      });
                      setVerdiStatus(`Verdi launched (PID ${String(res.pid ?? "N/A")})`);
                    }),
                )
              : null}
          </View>
        </View>
      ))}

      {vcsResult
        ? ui.text(
            `Latest VCS Run: ${String(vcsResult.runId ?? "")} · ${String(vcsResult.status ?? "")}`,
          )
        : null}

      {witnessResult ? (
        <View
          style={{
            borderWidth: 1,
            borderColor: theme.colors.foregroundMuted,
            padding: 10,
            gap: 6,
          }}
        >
          {ui.text(
            `Checker Witness Gate: ${String(witnessResult.verdict ?? "N/A")}${
              witnessResult.falsePassDetected ? " (FALSE PASS BLOCKED!)" : ""
            } · Reasons: ${
              Array.isArray(witnessResult.reasonCodes) && witnessResult.reasonCodes.length > 0
                ? witnessResult.reasonCodes.join(", ")
                : "ALL_CHECKS_PASSED"
            }`,
          )}
        </View>
      ) : null}

      {ui.heading("Coverage-Driven Verification (CDV) Closure Gate")}
      {ui.field(
        "Coverage report path (URG dashboard.txt or sim log)",
        covReportPath,
        setCovReportPath,
      )}
      {ui.field("Target functional coverage (%)", covTargetFunc, setCovTargetFunc)}
      {ui.button(
        "Evaluate Coverage Gate (G4->G5)",
        () =>
          void runAction(async () => {
            const targetPct = Number.parseFloat(covTargetFunc) || 90;
            const res = await evalCoverage({
              workspaceId,
              coverageReportPath: covReportPath.trim(),
              logPath: logPath.trim() || undefined,
              checkerPattern: checkerPattern.trim() || undefined,
              secondaryWitnessPattern: secondaryPattern.trim() || undefined,
              targets: { functional: targetPct },
              waivers: [],
            });
            setCovResult(res as Record<string, unknown>);
          }),
      )}
      {covResult ? (
        <View
          style={{
            borderWidth: 1,
            borderColor: theme.colors.foregroundMuted,
            padding: 10,
            gap: 6,
          }}
        >
          {ui.text(
            `CDV Gate: ${String(covResult.status ?? "N/A")} · G4 Witness Passed: ${String(
              covResult.g4PrerequisitePassed ?? false,
            )} · Uncovered Bins: ${String(covResult.uncoveredBinCount ?? 0)}`,
          )}
          {Array.isArray(covResult.closureRecommendations)
            ? (covResult.closureRecommendations as string[]).map((rec) => (
                <View key={rec}>{ui.text(`• ${rec}`)}</View>
              ))
            : null}
        </View>
      ) : null}
    </View>
  );
}

export function ToolboxScreen({ theme, params, host, layout, navigation }: PluginScreenProps) {
  const tr = useLabels();
  const paseo = usePaseo();
  const directory = useQuery({
    queryKey: ["eda-toolbox", host.id, "workspaces"],
    queryFn: async () => {
      const result = await paseo.workspaces.list({ page: { limit: 200 } });
      return result.entries.filter(
        (item) => !item.archivingAt && item.workspaceDirectory && !item.background,
      );
    },
  });
  const [workspaceId, setWorkspaceId] = useState(params.workspaceId ?? "");
  const workspaces = useMemo(() => directory.data ?? [], [directory.data]);
  const workspace = workspaces.find((item) => item.id === workspaceId) ?? workspaces[0];
  const options = useMemo(
    () =>
      workspaces.map((item) => {
        const name = item.title || item.name;
        const label =
          name && item.projectDisplayName !== name
            ? `${item.projectDisplayName} · ${name}`
            : item.projectDisplayName;
        return {
          value: item.id,
          label: label || item.workspaceDirectory,
          detail: item.workspaceDirectory,
        };
      }),
    [workspaces],
  );
  const chooser = useCallback(
    () =>
      workspace ? (
        <ContextPicker
          colors={theme.colors}
          compact={layout.compact}
          label={tr("Workspace")}
          value={workspace.id}
          options={options}
          onChange={setWorkspaceId}
          testID="eda-workspace-select"
        />
      ) : null,
    [workspace, options, tr, theme.colors, layout.compact],
  );
  if (!workspace) {
    return (
      <View style={{ flex: 1, backgroundColor: theme.colors.surface0, padding: 16 }}>
        {directory.isPending ? (
          <Loading />
        ) : (
          <Notice colors={theme.colors} error={directory.isError}>
            {directory.error
              ? String(directory.error)
              : tr(
                  "Open or create a workspace in the conversation frontend to automatically sync its EDA project.",
                )}
          </Notice>
        )}
      </View>
    );
  }
  return (
    <Toolbox
      key={JSON.stringify([host.id, workspace.id, params.runId])}
      theme={theme}
      workspaceId={workspace.id}
      host={host}
      layout={layout}
      chooser={chooser}
      params={workspace.id === params.workspaceId ? params : {}}
      onShowWorkspace={() =>
        navigation?.openWorkspace({ workspaceId: workspace.id, serverId: host.id })
      }
    />
  );
}

type ToolboxControls = ReturnType<typeof controls>;

interface JobDetailsPanelProps {
  theme: PluginSurfaceProps["theme"];
  ui: ToolboxControls;
  button(label: string, action: () => Promise<unknown>): ReactNode;
  selectedJob: string;
  progress: JobProgress | null;
  analysis: ReportAnalysis | null;
  relativePrefix: string;
  logFile: string;
  log: string;
  onLogFileChange(value: string): void;
  onRead(): Promise<unknown>;
  onAnalyze(): Promise<unknown>;
  onCancel(): Promise<unknown>;
}

function JobDetailsPanel({
  theme,
  ui,
  button,
  selectedJob,
  progress,
  analysis,
  relativePrefix,
  logFile,
  log,
  onLogFileChange,
  onRead,
  onAnalyze,
  onCancel,
}: JobDetailsPanelProps) {
  return (
    <>
      {ui.heading(`Job ${selectedJob}`)}
      {progress ? (
        <View
          style={{
            borderWidth: 1,
            borderColor: theme.colors.foregroundMuted,
            padding: 10,
            gap: 6,
          }}
        >
          {ui.text(
            `DFT Flow Progress: ${progress.percent}% (${progress.currentStage ?? "initializing"})`,
          )}
          <View style={row}>
            {(progress.stages ?? []).map((stage) => (
              <View
                key={stage.id}
                style={{
                  padding: 6,
                  borderWidth: 1,
                  borderColor: theme.colors.foregroundMuted,
                }}
              >
                {ui.text(`${stageIcon(stage.status)} ${stage.label}`)}
              </View>
            ))}
          </View>
        </View>
      ) : null}
      {analysis ? (
        <View
          style={{
            borderWidth: 1,
            borderColor: theme.colors.foregroundMuted,
            padding: 10,
            gap: 8,
          }}
        >
          {ui.heading(
            `Automatic Report Analysis · ${analysis.verdict} (Score ${analysis.score}/100)`,
          )}
          {ui.text(
            [
              `DRC Violations: ${analysis.metrics?.drc?.violations ?? 0}`,
              `Scan Chains: ${analysis.metrics?.scan?.chainCount ?? 0} (${analysis.metrics?.scan?.totalScanCells ?? 0} cells)`,
              `Timing WNS/TNS: ${analysis.metrics?.timing?.wns ?? "N/A"} / ${analysis.metrics?.timing?.tns ?? "N/A"}`,
              `Area: ${analysis.metrics?.area?.totalCellArea ?? analysis.metrics?.area?.totalArea ?? "N/A"}`,
              `SAF Test/Fault Cov: ${analysis.metrics?.atpg?.stuckAt?.testCoverage ?? "N/A"}% / ${analysis.metrics?.atpg?.stuckAt?.faultCoverage ?? "N/A"}%`,
              `TDF Test/Fault Cov: ${analysis.metrics?.atpg?.transition?.testCoverage ?? "N/A"}% / ${analysis.metrics?.atpg?.transition?.faultCoverage ?? "N/A"}%`,
            ].join(" | "),
          )}
          {(analysis.recommendations ?? []).map((recommendation) => (
            <View key={recommendation}>{ui.text(`• ${recommendation}`)}</View>
          ))}
          {(analysis.findings ?? []).length > 0 ? (
            <View style={{ gap: 6 }}>
              {ui.text("Findings (click any finding to jump to exact line in Monaco IDE):")}
              {(analysis.findings ?? []).map((finding) => (
                <View key={finding.id}>
                  {ui.button(
                    `[${finding.severity.toUpperCase()}] ${finding.title} — ${finding.file}:${finding.lineNumber}`,
                    () => openInStudioIde(`${relativePrefix}${finding.file}`, finding.lineNumber),
                  )}
                </View>
              ))}
            </View>
          ) : null}
          {(analysis.reportsScanned ?? []).map((report) => (
            <View key={report}>
              {ui.button(`Open ${report} in IDE`, () =>
                openInStudioIde(`${relativePrefix}${report}`, 1),
              )}
            </View>
          ))}
        </View>
      ) : null}
      {ui.field("Job-relative file", logFile, onLogFileChange)}
      <View style={row}>
        {button("Read log page", onRead)}
        {ui.button("Open file in Monaco IDE", () =>
          openInStudioIde(`${relativePrefix}${logFile}`, 1),
        )}
        {button("Re-run Report Analysis", onAnalyze)}
        {button("Cancel job", onCancel)}
      </View>
      {log ? ui.text(log) : null}
    </>
  );
}

export function Toolbox({
  theme,
  workspaceId,
  host,
  layout,
  chooser,
  params,
  onShowWorkspace,
}: Pick<PluginWorkspacePanelProps, "theme" | "workspaceId" | "host" | "layout"> & {
  chooser?: () => ReactNode;
  params?: { readonly runId?: string };
  onShowWorkspace?: () => void;
}) {
  const tr = useLabels();
  const workspaceDirectory = useWorkspace(workspaceId, (item) => item.directory) ?? "";
  const workspaceLayout = useWorkspaceLayout(workspaceId);
  const workflowRunId = params?.runId;
  const projects = useRpc(edaProjects);
  const environment = useRpc(edaEnvironment),
    run = useRpc(edaRun),
    jobs = useRpc(edaJobs),
    read = useRpc(edaRead),
    cancel = useRpc(edaCancel),
    analyzeReport = useRpc(edaAnalyzeReport);
  // Automatically unify and sync the active frontend workspace project with the EDA Toolbox project.
  const syncedProjectQuery = useQuery({
    queryKey: ["eda-workspace-project", host?.id ?? "local", workspaceId],
    queryFn: async () => {
      const result = object.parse(
        await projects({ workspaceId, command: { action: "sync_workspace", workspaceId } }),
      );
      return object.parse(result.project);
    },
  });
  const projectsQuery = useQuery({
    queryKey: ["eda-projects", host?.id ?? "local", workspaceId],
    queryFn: async () => {
      const value = await projects({ workspaceId, command: { action: "list" } });
      return Array.isArray(value) ? value.map((entry) => object.parse(entry)) : [];
    },
  });
  const jobsQuery = useQuery({
    queryKey: ["eda-jobs", host.id, workspaceId, workflowRunId],
    queryFn: () => jobs({ workspaceId, workflowRunId }),
    refetchInterval: 2000,
  });
  const [tab, setTab] = useState("Workflows");
  const [project, setProject] = useState<Project | null>(null);
  const [section, setSection] = useState("Project");
  const [draft, setDraft] = useState("");
  const [importText, setImport] = useState("");
  const [selectedJob, setSelectedJob] = useState("");
  const [logFile, setLogFile] = useState("stdout.log");
  const [log, setLog] = useState("");
  const [offset, setOffset] = useState(0);
  const [toolName, setToolName] = useState<Tool>("dc");
  const [args, setArgs] = useState("[]");
  const [bundle, setBundle] = useState("");
  const [artifacts, setArtifacts] = useState("");
  const [output, setOutput] = useState("");
  const [manualAnalysis, setManualAnalysis] = useState<ReportAnalysis | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const ui = controls(theme, busy, tr);
  async function act(operation: () => Promise<unknown>) {
    setBusy(true);
    setError("");
    try {
      await operation();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusy(false);
    }
  }
  function button(label: string, action: () => Promise<unknown>) {
    return ui.button(label, () => void act(action));
  }
  const projectId = project ? String(project.id) : "";
  const activeJobRecord = (jobsQuery.data ?? []).find((j) => String(j.id) === selectedJob) ?? null;
  const activeProgress = (activeJobRecord?.progress ?? null) as JobProgress | null;
  const activeAnalysis = (manualAnalysis ??
    activeJobRecord?.analysis ??
    null) as ReportAnalysis | null;
  const jobRelativePrefix = selectedJob ? `eda-jobs/${selectedJob}/` : "";
  useEffect(() => {
    if (
      syncedProjectQuery.data &&
      (!project || String(project.id) !== String(syncedProjectQuery.data.id))
    ) {
      open(syncedProjectQuery.data);
    }
  }, [syncedProjectQuery.data, project]);
  const selectGeneratedTool = useCallback((draftTool: ToolDraft) => {
    setToolName(draftTool.name);
    setArgs(draftTool.args);
    setBundle(draftTool.bundle);
    setArtifacts(draftTool.artifacts);
    setTab("Jobs");
  }, []);
  const reloadProject = useCallback(async () => {
    const synced = await syncedProjectQuery.refetch();
    if (synced.data) open(synced.data, section);
    await projectsQuery.refetch();
  }, [projectsQuery, section, syncedProjectQuery]);

  function open(value: Project, selectedSection = "Project") {
    setProject(value);
    setSection(selectedSection);
    const keys = [
      "name",
      "description",
      "root",
      "rtlRoot",
      "workspace",
      "design",
      "technology",
      "targetLibraries",
      "targets",
      "workflow",
    ];
    const toolbox = object.parse(value.toolbox);
    let fields: unknown;
    switch (selectedSection) {
      case "Project":
        fields = Object.fromEntries(keys.map((key) => [key, value[key]]));
        break;
      case "Toolbox":
        fields = toolbox;
        break;
      case "Physical design":
        fields = toolbox.backend;
        break;
      default:
        fields = object.parse(toolbox.backend).mmmc;
    }
    setDraft(JSON.stringify(fields ?? {}, null, 2));
  }
  async function save() {
    if (!project) return;
    const value = object.parse(JSON.parse(draft));
    const toolbox = object.parse(project.toolbox);
    let change: Project;
    switch (section) {
      case "Project":
        change = value;
        break;
      case "Toolbox":
        change = { toolbox: value };
        break;
      case "Physical design":
        change = { toolbox: { ...toolbox, backend: value } };
        break;
      default:
        change = {
          toolbox: { ...toolbox, backend: { ...object.parse(toolbox.backend), mmmc: value } },
        };
    }
    open(
      object.parse(
        await projects({
          command: {
            action: "save",
            projectId,
            expectedRevision: Number(project.revision),
            changes: change,
          },
        }),
      ),
      section,
    );
    await projectsQuery.refetch();
  }
  return (
    <ScrollView contentContainerStyle={{ padding: 16, gap: 12 }}>
      <View style={row}>
        {[
          "Workflows",
          "Projects",
          "Scripts",
          "Generation",
          "Jobs",
          "Waveform & UVM",
          "API Config",
        ].map((item) => (
          <View key={item}>
            {ui.button(tab === item ? `✓ ${tr(item)}` : tr(item), () => {
              setTab(item);
              setOutput("");
            })}
          </View>
        ))}
      </View>
      {error || projectsQuery.error || jobsQuery.error
        ? ui.text(error || String(projectsQuery.error ?? jobsQuery.error))
        : null}
      {tab === "API Config" ? <OpenAiCustomApiPanel theme={theme} /> : null}
      {tab === "Waveform & UVM" ? (
        <WaveformUvmPanel
          theme={theme}
          workspaceId={workspaceId}
          hostId={host.id}
          workflowRunId={workflowRunId}
        />
      ) : null}
      {chooser ? chooser() : null}
      {tab === "Workflows" ? (
        <WorkflowLinks
          colors={theme.colors}
          workflowRunId={workflowRunId}
          projectTemplate={asRecord(project?.workflow)?.templateId}
          jobs={jobsQuery.data ?? emptyJobs}
          loading={jobsQuery.isPending}
          tr={tr}
          open={(target) =>
            void act(async () => {
              workspaceLayout.open({ panelId: "visual-workflow/workflow", params: target });
              onShowWorkspace?.();
            })
          }
          showJobs={() => setTab("Jobs")}
          showSimulations={() => setTab("Waveform & UVM")}
        />
      ) : null}
      {(() => {
        if (tab === "API Config" || tab === "Waveform & UVM" || tab === "Workflows") return null;
        if (project) {
          return (
            <View style={{ gap: 4 }}>
              {ui.heading(`${String(project.name)} (Synced with Workspace)`)}
              {ui.text(`Root: ${String(project.root ?? workspaceDirectory)}`)}
            </View>
          );
        }
        return ui.text("Synchronizing active frontend workspace project...");
      })()}
      <PathProvider hostId={host?.id ?? "local"}>
        {tab === "Projects" && project ? (
          <View style={{ gap: 12 }}>
            <View style={row}>
              {["Project", "Toolbox", "Physical design", "MMMC"].map((item) => (
                <View key={item}>
                  {ui.button(section === item ? `✓ ${tr(item)}` : tr(item), () =>
                    open(project, item),
                  )}
                </View>
              ))}
            </View>
            <InputPaths
              colors={theme.colors}
              compact={Boolean(layout?.compact)}
              tr={tr}
              section={section}
              raw={draft}
              root={String(project.root ?? workspaceDirectory)}
              rtlRoot={String(project.rtlRoot ?? project.root ?? workspaceDirectory)}
              change={setDraft}
            />
            {ui.field(`${section} configuration (JSON)`, draft, setDraft, true)}
            <View style={row}>
              {button("Save configuration", save)}
              {button("Copy project JSON", () => copyText(JSON.stringify(project, null, 2)))}
            </View>
            {ui.field(
              "Import DSH Project JSON into current workspace",
              importText,
              setImport,
              true,
            )}
            {button("Import project", async () => {
              await projects({
                workspaceId,
                command: {
                  action: "import",
                  document: object.parse(JSON.parse(importText)),
                  baseDirectory: String(project.root ?? workspaceDirectory),
                },
              });
              await reloadProject();
            })}
          </View>
        ) : null}
        {tab === "Scripts" && project ? (
          <Scripts
            colors={theme.colors}
            compact={Boolean(layout?.compact)}
            hostId={host?.id ?? "local"}
            workspaceId={workspaceId}
            directory={workspaceDirectory || String(project.workspace ?? "")}
            projectId={projectId}
            active={tab === "Scripts"}
            root={String(project.root ?? workspaceDirectory)}
            tr={tr}
            busy={busy}
            act={(op) => void act(op)}
          />
        ) : null}
        {tab === "Generation" && project ? (
          <Generation
            colors={theme.colors}
            compact={Boolean(layout?.compact)}
            hostId={host?.id ?? "local"}
            workspaceId={workspaceId}
            directory={workspaceDirectory || String(project.workspace ?? "")}
            project={project}
            tr={tr}
            busy={busy}
            act={(op) => void act(op)}
            review={selectGeneratedTool}
            reload={reloadProject}
          />
        ) : null}
      </PathProvider>
      {tab === "Jobs" ? (
        <>
          {button("Check configured executables", async () =>
            setOutput(JSON.stringify(await environment({}), null, 2)),
          )}
          <View style={row}>
            {tools.map((item) => (
              <View key={item}>
                {ui.button(toolName === item ? `✓ ${tr(item)}` : tr(item), () => setToolName(item))}
              </View>
            ))}
          </View>
          {ui.field("Executable arguments (JSON array)", args, setArgs, true)}
          {ui.field("Bundle directory (optional)", bundle, setBundle)}
          {ui.field("Expected artifacts, separated by commas", artifacts, setArtifacts)}
          {button("Start job", async () => {
            const raw: unknown = JSON.parse(args);
            if (!Array.isArray(raw) || raw.some((arg) => typeof arg !== "string"))
              throw new Error("Arguments must be a JSON array of strings");
            const job = await run({
              workspaceId,
              workflowRunId,
              tool: toolName,
              args: raw,
              bundleDirectory: bundle || undefined,
              expectedArtifacts: artifacts
                .split(",")
                .map((file) => file.trim())
                .filter(Boolean),
            });
            setSelectedJob(String(job.id));
            setManualAnalysis(null);
            setLog("");
            setOffset(0);
            await jobsQuery.refetch();
          })}
          {(jobsQuery.data ?? []).map((job) => {
            const progress = asRecord(job.progress);
            const analysis = asRecord(job.analysis);
            const badge =
              typeof analysis?.verdict === "string"
                ? ` · ${analysis.verdict} (${typeof analysis.score === "number" ? analysis.score : 0}/100)`
                : "";
            const pct = typeof progress?.percent === "number" ? ` · ${progress.percent}%` : "";
            return (
              <View key={String(job.id)}>
                {ui.button(`${job.tool} · ${job.status}${pct}${badge} · ${job.id}`, () => {
                  setSelectedJob(String(job.id));
                  setManualAnalysis(null);
                  setLog("");
                  setOffset(0);
                  setOutput(JSON.stringify(job, null, 2));
                })}
              </View>
            );
          })}
          {typeof activeJobRecord?.workflowRunId === "string" &&
            button("Open workflow run", async () => {
              workspaceLayout.open({
                panelId: "visual-workflow/workflow",
                params: { runId: String(activeJobRecord.workflowRunId) },
              });
              onShowWorkspace?.();
            })}
          {selectedJob ? (
            <JobDetailsPanel
              theme={theme}
              ui={ui}
              button={button}
              selectedJob={selectedJob}
              progress={activeProgress}
              analysis={activeAnalysis}
              relativePrefix={jobRelativePrefix}
              logFile={logFile}
              log={log}
              onLogFileChange={(value) => {
                setLogFile(value);
                setLog("");
                setOffset(0);
              }}
              onRead={async () => {
                const page = await read({
                  jobId: selectedJob,
                  file: logFile,
                  offset,
                  limit: 16384,
                });
                setLog(page.text);
                setOffset(page.nextOffset);
              }}
              onAnalyze={async () => {
                const res = await analyzeReport({ jobId: selectedJob });
                setManualAnalysis(res as unknown as ReportAnalysis);
              }}
              onCancel={async () => {
                await cancel({ jobId: selectedJob });
                await jobsQuery.refetch();
              }}
            />
          ) : null}
        </>
      ) : null}
      {output ? ui.text(output) : null}
    </ScrollView>
  );
}
