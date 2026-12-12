import type { ProviderOptions } from "@getpaseo/protocol/agent-types";
import type { OpenAiModelSource } from "@getpaseo/protocol/provider-config";
import { applyProviderOptionsPatch } from "../option-controls.js";
import { assertChangesAreLive, validateProviderOptions } from "../provider-options.js";
import { AgentCoreBackgroundInventory } from "./agent-core/background-inventory.js";
import {
  type AgentCorePromptInput,
  type AgentCoreSkillPromptBlock,
  hasAgentCoreSkillMentionCandidate,
  resolveAgentCoreSkillMentions,
  type ResolvedAgentCoreSkillMentions,
} from "./agent-core/skill-mentions.js";
import {
  AgentTurnStartCanceledError,
  getAgentStreamEventTurnId,
  type AgentCreateConfigUnattendedInput,
  type AgentPermissionAction,
  type AgentCapabilityFlags,
  type AgentClient,
  type AgentCreateSessionOptions,
  type AgentOptionControl,
  type AgentLaunchContext,
  type AgentResumeSessionOptions,
  type AgentMode,
  type AgentModelDefinition,
  type McpServerConfig,
  type AgentPersistenceHandle,
  type AgentPermissionRequest,
  type McpToolIdentity,
  type AgentPermissionResponse,
  type AgentPermissionResult,
  type AgentProviderNotice,
  type AgentPromptInput,
  type AgentRunOptions,
  type AgentRunResult,
  type AgentRuntimeInfo,
  type AgentClientInstallation,
  type AgentSession,
  type AgentSessionConfig,
  type SteerActiveTurnOptions,
  type SteerResult,
  type AgentSlashCommand,
  type AgentStreamEvent,
  type AgentTimelineItem,
  type ToolCallTimelineItem,
  type AgentUsage,
  type FetchCatalogOptions,
  type ImportableProviderSession,
  type ImportProviderSessionContext,
  type ImportProviderSessionInput,
  type ListImportableSessionsOptions,
  type ProviderCatalog,
  type ProviderRefreshContext,
  type ResolveAgentDefaultModeInput,
  type ConversationRewindCut,
  type ConversationRewindResult,
  RewindNotAppliedError,
} from "../agent-sdk-types.js";
import { importSessionFromPersistence } from "../provider-session-import.js";
import { isDefaultAgentCreateConfigUnattended } from "../create-agent-mode.js";
import { runProviderRefreshActivity } from "../provider-refresh-deadline.js";
import {
  buildOpenAiProviderEnvironment,
  resolveAgentCoreConfigPath,
} from "../openai-custom-provider-config.js";
import type { Logger } from "pino";

import type { ChildProcess, ChildProcessWithoutNullStreams } from "node:child_process";
import { randomUUID } from "node:crypto";
import { Dirent } from "node:fs";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { isDeepStrictEqual } from "node:util";
import { z } from "zod";
import { renderPromptAttachmentAsText } from "../prompt-attachments.js";
import { composeAgentSystemPrompt, composeSystemPromptParts } from "../system-prompt.js";
import {
  AgentCoreInstructionSnapshot,
  probeInstructionSnapshotSupport,
} from "./agent-core/instruction-snapshot.js";
import {
  AgentCoreAsyncQuestions,
  agentCoreAsyncQuestionToTimeline,
} from "./agent-core/async-questions.js";
import {
  commandExitMessage,
  fileChangesToPreview,
  mapAgentCoreToolCallEnvelope,
  mapAgentCoreToolCallFromThreadItem,
  normalizeCommandExecutionCommand,
  normalizeCollabAgentChildStatus,
  splitAgentCoreMcpToolResultImages,
} from "./agent-core/tool-call-mapper.js";
import { normalizeAgentCoreFilePath } from "./agent-core/tool-call-detail-parser.js";
import {
  buildProviderUsageLaunch,
  defaultProviderExecutableError,
  checkProviderLaunchAvailable,
  createProviderEnv,
  resolveProviderLaunch,
  type ProviderRuntimeSettings,
  type ResolvedProviderLaunch,
} from "../provider-launch-config.js";
import {
  AGENT_CORE_USAGE_SOURCE_ID,
  readAgentCoreRateLimitUsage,
} from "./agent-core/rate-limit-usage.js";
import {
  findExecutable,
  probeExecutable,
} from "../../../executable-resolution/executable-resolution.js";
import { createPathEquivalenceMatcher } from "../../../utils/path.js";
import { spawnProcess, type SpawnProcessOptions } from "../../../utils/spawn.js";
import { extractAgentCoreTerminalSessionId, nonEmptyString } from "./tool-call-mapper-utils.js";
import {
  buildAgentCoreControls,
  agentCoreSpeedTiers,
  AgentCoreServiceTierSchema,
  readAgentCoreServiceTier,
  type AgentCoreServiceTier,
} from "./agent-core-feature-definitions.js";
import {
  AGENT_CORE_MCP_STARTUP_STATUS_METHOD,
  AgentCoreAppServerClient,
  AgentCoreAppServerExitError,
  AgentCoreAppServerRpcError,
  parseAgentCoreThreadForkResponse,
  parseAgentCoreThreadRollbackResponse,
  type AgentCoreThreadForkParams,
  type AgentCoreThreadForkResponse,
  type AgentCoreThreadRollbackParams,
  type AgentCoreThreadRollbackResponse,
  type AgentCoreAppServerTraceContext,
} from "./agent-core/app-server-transport.js";
import { agentCoreAppServerStartup } from "./agent-core/app-server-startup.js";
import {
  type AgentCoreUserMessageTurnIndex,
  revertAgentCoreConversation,
} from "./agent-core/rewind.js";
import {
  type AgentCoreHistoryRow,
  type AgentCoreHistoryStatus,
  AgentCoreThreadHistoryTooLargeError,
  readAgentCoreThreadHistory,
} from "./agent-core/thread-history.js";
import {
  materializeProviderImage,
  renderProviderImageOutputAsAssistantMarkdown,
  type ProviderImageOutput,
} from "./provider-image-output.js";
import { normalizeProviderReplayTimestamp } from "../provider-history-timestamps.js";
import { limitAgentTimelineItemContent } from "../agent-timeline-content.js";
import {
  formatProviderDiagnostic,
  formatProviderDiagnosticError,
  buildBinaryDiagnosticRows,
  buildCommandResolutionDiagnosticRows,
  readCommandVersionOutput,
} from "./diagnostic-utils.js";
import { appendOrReplaceGrowingAssistantMessage, runProviderTurn } from "./provider-runner.js";
import {
  MODE_APPLIES_NEXT_TURN_NOTICE,
  THINKING_APPLIES_NEXT_TURN_NOTICE,
} from "../provider-notices.js";
import type { WorkspaceGitService } from "../../workspace-git-service.js";
import {
  applyAgentCoreToolPolicy,
  AgentCoreProviderOptionsSchema,
  type AgentCoreProviderOptions,
} from "./agent-core/options.js";

function assertChildWithPipes(
  child: ChildProcess,
): asserts child is ChildProcessWithoutNullStreams {
  if (!child.stdin || !child.stdout || !child.stderr) {
    throw new Error("Child process did not expose stdio pipes");
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value != null && typeof value === "object" && !Array.isArray(value);
}

function isArchivedAgentCoreThreadResumeError(error: unknown, threadId: string): boolean {
  if (!(error instanceof Error)) return false;
  const expectedMessage =
    `session ${threadId} is archived. ` +
    `Run \`agent_core unarchive ${threadId}\` to unarchive it first.`;
  return error.message === expectedMessage;
}

function isAgentCoreAlreadyUnarchivedError(error: unknown, threadId: string): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return message.includes(`no archived rollout found for thread id ${threadId}`);
}

const TURN_START_TIMEOUT_MS = 90 * 1000;
// `turn/interrupt` ends a turn but leaves the shell commands it started running.
// Each terminate is bounded by the first constant. A turn start waits for the
// interrupted turn's commands to end before starting the next turn.
const INTERRUPTED_TURN_TERMINATE_TIMEOUT_MS = 2_000;
const INTERRUPTED_TURN_CLEANUP_WAIT_MS = INTERRUPTED_TURN_TERMINATE_TIMEOUT_MS + 2_500;
// Children spawned by Paseo with `detached: true` own their own POSIX process group.
const ownedProcessGroupChildren = new WeakSet<ChildProcessWithoutNullStreams>();
// Turns whose commands are remembered; older turns are forgotten first.
const INTERRUPTED_TURN_TRACKED_TURNS = 16;
const AGENT_CORE_PROVIDER = "agent_core" as const;
// Agent Core treats most app-server client names as the model-request originator.
// This reserved Agent Core name is non-originating, so requests keep Agent Core's default
// CLI identity instead of showing up as Paseo in provider usage logs.
const AGENT_CORE_NON_ORIGINATING_APP_SERVER_CLIENT_INFO = {
  name: "agent_core_app_server_daemon",
  title: "Agent Core App Server Daemon",
  version: "0.0.0",
} as const;
const ASSISTANT_MESSAGE_BOUNDARY_MARKDOWN = "\n\n---\n\n";
const MAX_PENDING_SUB_AGENT_THREADS = 32;
const MAX_PENDING_SUB_AGENT_NOTIFICATIONS_PER_THREAD = 128;
// COMPAT(legacyCollabAgentToolCall): Agent Core <0.143 emits this shape. Added in
// Paseo v0.1.105; remove after 2027-01-09 once the supported Agent Core floor is >=0.143.
const AGENT_CORE_TOOL_THREAD_ITEM_TYPES = new Set([
  "commandExecution",
  "fileChange",
  "mcpToolCall",
  "webSearch",
  "collabAgentToolCall",
  "subAgentActivity",
]);
const AGENT_CORE_CONTEXT_COMPACTION_TYPE = "contextCompaction";
const AGENT_CORE_PLAN_IMPLEMENTATION_PROMPT_PREFIX =
  "The user approved the plan. Implement it now. Do not restate or revise the plan unless blocked.";

// Agent Core 0.156.0 first forwards Flex without a matching entry in the model catalog.
const AGENT_CORE_UNADVERTISED_FLEX_MIN_VERSION: readonly [number, number, number] = [0, 156, 0];

// Agent Core's experimental `goals` feature ships in 0.128.0+. Older binaries reject
// `--enable goals` at launch, so we gate by version and silently skip the flag
// (and the /goal slash command) when the binary is too old.
const AGENT_CORE_GOALS_MIN_VERSION: readonly [number, number, number] = [0, 128, 0];
const AGENT_CORE_AUTO_REVIEW_MIN_VERSION: readonly [number, number, number] = [0, 115, 0];
// Agent Core removed `thread/rollback` in 0.156.0, so rewinding a legacy thread there
// has to fork before the target turn instead.
const AGENT_CORE_THREAD_ROLLBACK_REMOVED_VERSION: readonly [number, number, number] = [0, 156, 0];

function parseAgentCoreVersion(versionOutput: string): [number, number, number] | null {
  const match = versionOutput.match(/(\d+)\.(\d+)\.(\d+)/);
  if (!match) return null;
  return [Number(match[1]), Number(match[2]), Number(match[3])];
}

function agentCoreVersionAtLeast(
  versionOutput: string,
  min: readonly [number, number, number],
): boolean {
  const parsed = parseAgentCoreVersion(versionOutput);
  if (!parsed) return false;
  for (let i = 0; i < 3; i += 1) {
    if (parsed[i] > min[i]) return true;
    if (parsed[i] < min[i]) return false;
  }
  return true;
}

// The initialize userAgent starts with `<client>/<version>`. An agent we
// cannot parse is treated as an older server that still has rollback.
function agentCoreServerHasThreadRollback(userAgent: unknown): boolean {
  return (
    typeof userAgent !== "string" ||
    !agentCoreVersionAtLeast(userAgent, AGENT_CORE_THREAD_ROLLBACK_REMOVED_VERSION)
  );
}

type GoalSubcommand =
  | { kind: "set"; objective: string }
  | { kind: "pause" }
  | { kind: "resume" }
  | { kind: "clear" }
  | { kind: "usage" };

function parseGoalSubcommand(args: string | undefined): GoalSubcommand {
  const trimmed = (args ?? "").trim();
  if (!trimmed) return { kind: "usage" };
  const lower = trimmed.toLowerCase();
  if (lower === "pause") return { kind: "pause" };
  if (lower === "resume") return { kind: "resume" };
  if (lower === "clear") return { kind: "clear" };
  return { kind: "set", objective: trimmed };
}

function formatOutOfBandStatusMessage(text: string): string {
  return `${text.replace(/\n+$/u, "")}\n\n`;
}

const AGENT_CORE_APP_SERVER_CAPABILITIES: AgentCapabilityFlags = {
  supportsStreaming: true,
  supportsSessionPersistence: true,
  supportsSessionListing: true,
  supportsDynamicModes: false,
  supportsMcpServers: true,
  supportsAppendSystemPrompt: true,
  supportsReasoningStream: true,
  supportsToolInvocations: true,
  supportsRewindConversation: true,
  supportsRewindFiles: false,
  supportsRewindBoth: false,
};

const AGENT_CORE_MODES: AgentMode[] = [
  {
    id: "auto",
    label: "Default Permissions",
    description: "Edit files and run commands with Agent Core's default approval flow.",
  },
  {
    id: "auto-review",
    label: "Auto-review",
    description:
      "Same workspace-write permissions as Default, but eligible `on-request` approvals are routed through the auto-reviewer subagent.",
  },
  {
    id: "full-access",
    label: "Full Access",
    description: "Edit files, run commands, and access the network without additional prompts.",
  },
];

const DEFAULT_AGENT_CORE_MODE_ID = "auto";

interface AgentCoreAppServerClientLike {
  request(method: string, params?: unknown, timeoutMs?: number): Promise<unknown>;
  forkThread?(params: AgentCoreThreadForkParams): Promise<AgentCoreThreadForkResponse>;
  rollbackThread?(params: AgentCoreThreadRollbackParams): Promise<AgentCoreThreadRollbackResponse>;
  notify(method: string, params?: unknown): void;
  dispose(): Promise<void>;
}

interface AgentCoreAppServerLaunchPrefix {
  command: string;
  args: string[];
}

interface AgentCoreAppServerProcessSpawnInput extends AgentCoreAppServerLaunchPrefix {
  options: SpawnProcessOptions;
}

interface AgentCoreAppServerProcessPort {
  resolvePrefix(options: {
    runtimeSettings?: ProviderRuntimeSettings;
  }): Promise<AgentCoreAppServerLaunchPrefix>;
  spawn(input: AgentCoreAppServerProcessSpawnInput): ChildProcess;
}

interface AgentCoreAgentDeps {
  appServerProcess?: AgentCoreAppServerProcessPort;
  environment?: Record<string, string>;
  runtimeSettings?: ProviderRuntimeSettings;
  workspaceGitService?: Pick<WorkspaceGitService, "resolveRepoRoot">;
  customProvider?: {
    id: string;
    label: string;
    extends: string;
    modelSource?: OpenAiModelSource;
  };
  customProviderConfig?: AgentCoreCustomProviderConfig | null;
  // The EDA_AGENT_CORE_HOME the session's app-server runs with; prompts and skills are read from it.
  agentCoreHome?: string;
  _createAgentCoreClient?: (
    child: ChildProcessWithoutNullStreams,
    logger: Logger,
    getTraceContext: () => AgentCoreAppServerTraceContext,
  ) => AgentCoreAppServerClientLike;
  resolveSlashCommandInvocation?: (
    prompt: AgentPromptInput,
  ) => Promise<{ commandName: string; args?: string } | null>;
}

interface AgentCoreModePreset {
  approvalPolicy: string;
  sandbox: string;
  approvalsReviewer: "user" | "auto_review";
}

const MODE_PRESETS: Record<string, AgentCoreModePreset> = {
  "read-only": {
    approvalPolicy: "on-request",
    sandbox: "read-only",
    approvalsReviewer: "user",
  },
  auto: {
    approvalPolicy: "on-request",
    sandbox: "workspace-write",
    approvalsReviewer: "user",
  },
  "auto-review": {
    approvalPolicy: "on-request",
    sandbox: "workspace-write",
    approvalsReviewer: "auto_review",
  },
  "full-access": {
    approvalPolicy: "never",
    sandbox: "danger-full-access",
    approvalsReviewer: "user",
  },
};

function isAutoReviewReviewer(value: string | undefined): boolean {
  return value === "auto_review" || value === "guardian_subagent";
}

function shouldPromoteThreadResponseToAutoReview(params: {
  approvalsReviewer: string | undefined;
  approvalPolicy: string;
  sandbox: string;
}): boolean {
  return (
    isAutoReviewReviewer(params.approvalsReviewer) &&
    params.approvalPolicy === "on-request" &&
    params.sandbox === "workspace-write"
  );
}

function validateAgentCoreMode(modeId: string): void {
  if (!(modeId in MODE_PRESETS)) {
    const validModes = Object.keys(MODE_PRESETS).join(", ");
    throw new Error(`Invalid AgentCore mode "${modeId}". Valid modes are: ${validModes}`);
  }
}

function normalizeAgentCoreThinkingOptionId(
  thinkingOptionId: string | null | undefined,
): string | undefined {
  if (typeof thinkingOptionId !== "string") {
    return undefined;
  }
  const normalized = thinkingOptionId.trim();
  if (!normalized || normalized === "default") {
    return undefined;
  }
  return normalized;
}

function normalizeAgentCoreModelId(modelId: string | null | undefined): string | undefined {
  if (typeof modelId !== "string") {
    return undefined;
  }
  const normalized = modelId.trim();
  if (!normalized) {
    return undefined;
  }
  return normalized;
}

function normalizeAgentCoreModelLabel(displayName: string): string {
  return displayName.replace(/\bgpt\b/gi, "GPT");
}

function isSchemaRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isObjectSchemaNode(schema: Record<string, unknown>): boolean {
  const type = schema.type;
  return (
    isSchemaRecord(schema.properties) ||
    type === "object" ||
    (Array.isArray(type) && type.includes("object"))
  );
}

// Keywords whose value maps names to schemas.
const SCHEMA_MAP_KEYWORDS = [
  "properties",
  "patternProperties",
  "$defs",
  "definitions",
  "dependentSchemas",
] as const;

// Keywords whose value is a schema or an array of schemas.
const SUBSCHEMA_KEYWORDS = [
  "items",
  "prefixItems",
  "additionalItems",
  "contains",
  "additionalProperties",
  "unevaluatedProperties",
  "unevaluatedItems",
  "propertyNames",
  "allOf",
  "anyOf",
  "oneOf",
  "not",
  "if",
  "then",
  "else",
] as const;

function normalizeAgentCoreOutputSubschema(schema: unknown, schemaPath: string): unknown {
  if (Array.isArray(schema)) {
    return schema.map((entry, index) =>
      normalizeAgentCoreOutputSchemaNode(entry, `${schemaPath}[${index}]`),
    );
  }
  return normalizeAgentCoreOutputSchemaNode(schema, schemaPath);
}

function normalizeAgentCoreOutputSchemaNode(schema: unknown, schemaPath: string): unknown {
  if (!isSchemaRecord(schema)) {
    return schema;
  }

  const normalized: Record<string, unknown> = { ...schema };
  for (const keyword of SCHEMA_MAP_KEYWORDS) {
    const schemas = schema[keyword];
    if (isSchemaRecord(schemas)) {
      normalized[keyword] = Object.fromEntries(
        Object.entries(schemas).map(([name, child]) => [
          name,
          normalizeAgentCoreOutputSchemaNode(child, `${schemaPath}.${keyword}.${name}`),
        ]),
      );
    }
  }
  for (const keyword of SUBSCHEMA_KEYWORDS) {
    if (keyword in schema) {
      normalized[keyword] = normalizeAgentCoreOutputSubschema(
        schema[keyword],
        `${schemaPath}.${keyword}`,
      );
    }
  }

  if (!isObjectSchemaNode(normalized)) {
    return normalized;
  }

  if (normalized.additionalProperties === undefined) {
    normalized.additionalProperties = false;
  } else if (normalized.additionalProperties !== false) {
    throw new Error(
      `AgentCore structured outputs require ${schemaPath} to set additionalProperties to false for object schemas.`,
    );
  }

  const properties = isSchemaRecord(normalized.properties) ? normalized.properties : null;
  if (!properties) {
    return normalized;
  }

  const propertyKeys = Object.keys(properties);
  const existingRequired = Array.isArray(normalized.required)
    ? normalized.required.filter((entry): entry is string => typeof entry === "string")
    : [];
  normalized.required = Array.from(new Set([...existingRequired, ...propertyKeys]));
  return normalized;
}

export function normalizeAgentCoreOutputSchema(schema: unknown): Record<string, unknown> {
  if (!isSchemaRecord(schema)) {
    throw new Error("Agent Core structured outputs require a JSON object schema.");
  }

  const normalized = normalizeAgentCoreOutputSchemaNode(schema, "$");
  if (!isSchemaRecord(normalized) || !isObjectSchemaNode(normalized)) {
    throw new Error("Agent Core structured outputs require a root object schema.");
  }

  return normalized;
}

interface AgentCoreConfiguredDefaults {
  model?: string;
  thinkingOptionId?: string;
}

interface PersistedTimelineEntry {
  item: AgentTimelineItem;
  timestamp?: string;
  providerTurnId?: string;
}

interface AgentCoreThreadHistory {
  timeline: PersistedTimelineEntry[];
  providerSubagentEvents: AgentStreamEvent[];
}

interface PersistedSubAgentRoute {
  childThreadId: string;
  entry: PersistedTimelineEntry;
  legacyCollaboration: boolean;
}

interface AgentCoreThreadHistoryProjection {
  timeline: PersistedTimelineEntry[];
  subAgentRoutes: PersistedSubAgentRoute[];
  status: AgentCoreHistoryStatus | null;
}

function mergeAgentCoreConfiguredDefaults(
  primary: AgentCoreConfiguredDefaults,
  fallback: AgentCoreConfiguredDefaults,
): AgentCoreConfiguredDefaults {
  return {
    model: primary.model ?? fallback.model,
    thinkingOptionId: primary.thinkingOptionId ?? fallback.thinkingOptionId,
  };
}

export async function resolveAgentCoreBinaryPath(): Promise<string | null> {
  const envBin = process.env.EDA_AGENT_CORE_BIN?.trim() || process.env.DFT_AGENT_CORE_BIN?.trim();
  if (envBin) {
    const resolvedEnv = await findExecutable(envBin);
    if (resolvedEnv) return resolvedEnv;
    if (await probeExecutable(envBin)) return path.resolve(envBin);
  }
  const exeSuffix = process.platform === "win32" ? ".exe" : "";
  const resourcesPath = (process as NodeJS.Process & { resourcesPath?: string }).resourcesPath;
  if (resourcesPath) {
    const bundledCandidates = [
      path.join(resourcesPath, "agent-core-bin", `agent_core${exeSuffix}`),
      path.join(resourcesPath, "bin", `agent_core${exeSuffix}`),
    ];
    for (const candidate of bundledCandidates) {
      if (await probeExecutable(candidate)) return candidate;
    }
  }
  const pathAgentCore = await findExecutable(`agent_core${exeSuffix}`);
  if (pathAgentCore) return pathAgentCore;
  return null;
}

export const resolveDftAgentCoreBinaryPath = resolveAgentCoreBinaryPath;

export async function findDefaultAgentCoreBinary(): Promise<string | null> {
  // Resolve only the EDA Agent Core executable.
  return await resolveAgentCoreBinaryPath();
}

async function resolveAgentCoreLaunchPrefix(
  runtimeSettings?: ProviderRuntimeSettings,
): Promise<AgentCoreAppServerLaunchPrefix> {
  const launch = await resolveAgentCoreLaunch(runtimeSettings);
  const availability = await checkAgentCoreLaunchAvailable(launch);
  if (!availability.available) {
    if (launch.source === "override") {
      throw new Error(`EDA Agent Core command '${launch.command}' not found`);
    }
    throw await defaultProviderExecutableError(
      launch.command,
      "EDA Agent Core binary (agent_core) not found. Set EDA_AGENT_CORE_BIN or build agent_core in the EDA Agent Studio repository.",
    );
  }
  return {
    command:
      launch.source === "override" ? launch.command : (availability.resolvedPath ?? launch.command),
    args: launch.args,
  };
}

const defaultAgentCoreAppServerProcess: AgentCoreAppServerProcessPort = {
  resolvePrefix: ({ runtimeSettings }) => resolveAgentCoreLaunchPrefix(runtimeSettings),
  spawn: ({ command, args, options }) => spawnProcess(command, args, options),
};

async function resolveAgentCoreLaunch(
  runtimeSettings?: ProviderRuntimeSettings,
): Promise<ResolvedProviderLaunch> {
  return resolveProviderLaunch({
    commandConfig: runtimeSettings?.command,
    defaultBinary: {
      command: "agent_core",
      resolvePath: findDefaultAgentCoreBinary,
    },
  });
}

async function checkAgentCoreLaunchAvailable(launch: ResolvedProviderLaunch) {
  return checkProviderLaunchAvailable(launch, {
    command: "agent_core",
    resolvePath: findDefaultAgentCoreBinary,
  });
}

export function resolveAgentCoreHomeDir(env: NodeJS.ProcessEnv = process.env): string {
  const configured = env.EDA_AGENT_CORE_HOME?.trim();
  if (configured) return path.resolve(configured);
  const studioHome = env.EDA_STUDIO_HOME?.trim()
    ? path.resolve(env.EDA_STUDIO_HOME.trim())
    : path.join(os.homedir(), ".eda-agent-studio");
  return path.join(studioHome, "agent_core");
}

function decodeEscapedChar(next: string): string {
  if (next === "n") return "\n";
  if (next === "t") return "\t";
  return next;
}

function resolvePermissionDecision(
  response: AgentPermissionResponse,
): "accept" | "cancel" | "decline" {
  if (response.behavior === "allow") return "accept";
  if (response.interrupt) return "cancel";
  return "decline";
}

function firstPositiveFiniteNumber(primary: unknown, secondary: unknown): number | undefined {
  if (typeof primary === "number" && Number.isFinite(primary) && primary > 0) {
    return primary;
  }
  if (typeof secondary === "number" && Number.isFinite(secondary) && secondary > 0) {
    return secondary;
  }
  return undefined;
}

function tokenizeCommandArgs(args: string): string[] {
  const tokens: string[] = [];
  let current = "";
  let quote: "'" | '"' | null = null;
  for (let i = 0; i < args.length; i += 1) {
    const ch = args[i];
    if (quote) {
      if (ch === quote) {
        quote = null;
        continue;
      }
      if (ch === "\\" && i + 1 < args.length) {
        const next = args[i + 1];
        if (next === quote || next === "\\" || next === "n" || next === "t") {
          i += 1;
          current += decodeEscapedChar(next);
          continue;
        }
      }
      current += ch;
      continue;
    }

    if (ch === "'" || ch === '"') {
      quote = ch;
      continue;
    }

    if (/\s/.test(ch)) {
      if (current) {
        tokens.push(current);
        current = "";
      }
      continue;
    }
    current += ch;
  }
  if (current) {
    tokens.push(current);
  }
  return tokens;
}

function parseFrontMatter(markdown: string): {
  frontMatter: Record<string, string>;
  body: string;
} {
  const lines = markdown.split("\n");
  if (lines[0]?.trim() !== "---") {
    return { frontMatter: {}, body: markdown };
  }
  let end = -1;
  for (let i = 1; i < lines.length; i += 1) {
    if (lines[i]?.trim() === "---") {
      end = i;
      break;
    }
  }
  if (end === -1) {
    return { frontMatter: {}, body: markdown };
  }
  const metaLines = lines.slice(1, end);
  const body = lines.slice(end + 1).join("\n");
  const frontMatter: Record<string, string> = {};
  for (const line of metaLines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) {
      continue;
    }
    const idx = trimmed.indexOf(":");
    if (idx <= 0) {
      continue;
    }
    const key = trimmed.slice(0, idx).trim();
    let value = trimmed.slice(idx + 1).trim();
    value = value.replace(/^['"]/, "").replace(/['"]$/, "");
    if (key && value) {
      frontMatter[key] = value;
    }
  }
  return { frontMatter, body };
}

async function listAgentCoreCustomPrompts(agentCoreHome: string): Promise<AgentSlashCommand[]> {
  const promptsDir = path.join(agentCoreHome, "prompts");
  let entries: Dirent[];
  try {
    entries = await fs.readdir(promptsDir, { withFileTypes: true });
  } catch {
    return [];
  }

  const mdEntries = entries.filter(
    (entry) => entry.isFile() && entry.name.endsWith(".md") && entry.name.slice(0, -".md".length),
  );
  const parsedCommands = await Promise.all(
    mdEntries.map(async (entry): Promise<AgentSlashCommand | null> => {
      const name = entry.name.slice(0, -".md".length);
      const fullPath = path.join(promptsDir, entry.name);
      let content: string;
      try {
        content = await fs.readFile(fullPath, "utf8");
      } catch {
        return null;
      }
      const parsed = parseFrontMatter(content);
      const description = parsed.frontMatter["description"] ?? "Custom prompt";
      const argumentHint =
        parsed.frontMatter["argument-hint"] ?? parsed.frontMatter["argument_hint"] ?? "";
      return {
        name: `prompts:${name}`,
        description,
        argumentHint,
        kind: "command",
      };
    }),
  );
  const commands: AgentSlashCommand[] = parsedCommands.filter(
    (cmd): cmd is AgentSlashCommand => cmd !== null,
  );
  return commands.sort((a, b) => a.name.localeCompare(b.name));
}

export async function listAgentCoreSkills(
  cwd: string,
  agentCoreHome: string,
  workspaceGitService?: Pick<WorkspaceGitService, "resolveRepoRoot">,
): Promise<AgentSlashCommand[]> {
  const candidates: string[] = [];
  candidates.push(path.join(cwd, ".agents", "skills"));

  const repoRoot = workspaceGitService
    ? await workspaceGitService.resolveRepoRoot(cwd).catch(() => null)
    : null;
  if (repoRoot) {
    candidates.push(path.join(path.dirname(cwd), ".agents", "skills"));
    candidates.push(path.join(repoRoot, ".agents", "skills"));
  }

  candidates.push(path.join(agentCoreHome, "skills"));

  const candidateReads = await Promise.all(
    candidates.map(async (dir) => {
      let entries: Dirent[];
      try {
        entries = await fs.readdir(dir, { withFileTypes: true });
      } catch {
        return [] as string[];
      }
      const dirEntries = entries.filter((entry) => entry.isDirectory() || entry.isSymbolicLink());
      const skillContents = await Promise.all(
        dirEntries.map(async (entry) => {
          const skillDir = path.join(dir, entry.name);
          const skillPath = path.join(skillDir, "SKILL.md");
          try {
            return await fs.readFile(skillPath, "utf8");
          } catch {
            return null;
          }
        }),
      );
      return skillContents.filter((content): content is string => content !== null);
    }),
  );

  const commandsByName = new Map<string, AgentSlashCommand>();
  for (const skillContents of candidateReads) {
    for (const content of skillContents) {
      const { frontMatter } = parseFrontMatter(content);
      const name = frontMatter["name"];
      const description = frontMatter["description"];
      if (!name || !description) {
        continue;
      }
      if (!commandsByName.has(name)) {
        commandsByName.set(name, {
          name,
          description,
          argumentHint: "",
          kind: "skill",
        });
      }
    }
  }

  return Array.from(commandsByName.values()).sort((a, b) => a.name.localeCompare(b.name));
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function expandAgentCoreCustomPrompt(template: string, args: string | undefined): string {
  const trimmedArgs = args ? args.trim() : "";
  const tokens = trimmedArgs ? tokenizeCommandArgs(trimmedArgs) : [];
  const named: Record<string, string> = {};
  const positional: string[] = [];

  for (const token of tokens) {
    const idx = token.indexOf("=");
    if (idx > 0) {
      const key = token.slice(0, idx);
      const value = token.slice(idx + 1);
      if (key) {
        named[key] = value;
        continue;
      }
    }
    positional.push(token);
  }

  // Match every placeholder in one pass, so inserted argument text is never expanded again.
  const namedPlaceholders = Object.keys(named)
    .sort((a, b) => b.length - a.length)
    .map((key) => `${escapeRegExp(key)}\\b`);
  const placeholder = new RegExp(
    `\\$(${["\\$", "ARGUMENTS", "[1-9]", ...namedPlaceholders].join("|")})`,
    "g",
  );

  return template.replace(placeholder, (match, name: string) => {
    if (name === "$") return "$";
    if (name === "ARGUMENTS") return trimmedArgs;
    if (/^[1-9]$/.test(name)) return positional[Number(name) - 1] ?? "";
    return named[name] ?? match;
  });
}

interface AgentCoreMcpServerConfig {
  url?: string;
  http_headers?: Record<string, string>;
  command?: string;
  args?: string[];
  env?: Record<string, string>;
  tool_timeout_sec?: number;
}

function toAgentCoreMcpConfig(config: McpServerConfig): AgentCoreMcpServerConfig {
  switch (config.type) {
    case "stdio":
      return {
        command: config.command,
        args: config.args,
        env: config.env,
      };
    case "http":
      return {
        url: config.url,
        http_headers: config.headers,
      };
    case "sse":
      return {
        url: config.url,
        http_headers: config.headers,
      };
    default: {
      const _exhaustive = config as { type: never };
      throw new Error(`Unsupported MCP config type: ${String(_exhaustive.type)}`);
    }
  }
}

function toObjectRecord(value: unknown): Record<string, unknown> | undefined {
  return isRecord(value) ? value : undefined;
}

function isDefinitiveAgentCoreSteerRejection(error: unknown): boolean {
  if (!(error instanceof AgentCoreAppServerRpcError)) return false;
  if (error.code === -32601) return true;
  if (error.code !== -32600) return false;

  const data = toObjectRecord(error.data);
  if (data && isRecord(toObjectRecord(data.agentCoreErrorInfo)?.activeTurnNotSteerable))
    return true;

  // These app-server invalid-request messages describe requests that reached
  // Agent Core but could not have submitted input. Keep this exact: a generic
  // invalid-request, timeout, disconnect, or unknown error is ambiguous.
  return (
    error.message === "no active turn to steer" ||
    /^expected active turn id `[^`]+` but found `[^`]+`$/.test(error.message) ||
    error.message === "active turn uses a different output schema"
  );
}

function isAgentCoreAlreadyIdleInterrupt(error: unknown): boolean {
  return (
    error instanceof AgentCoreAppServerRpcError &&
    error.code === -32600 &&
    error.message === "no active turn to interrupt"
  );
}

function parseAgentCoreTurnIdMismatchError(error: unknown): string | null {
  if (!(error instanceof AgentCoreAppServerRpcError)) return null;
  if (error.code !== -32600) return null;
  const match = /^expected active turn id .* but found (.+)$/.exec(error.message);
  const actual = match?.[1]?.trim();
  return actual ? actual : null;
}

function isAgentCoreProcessExitError(error: unknown): boolean {
  return (
    error instanceof AgentCoreAppServerExitError ||
    (error instanceof Error && error.message === "AgentCore app-server client is closed")
  );
}

// Agent Core app-server API response types
interface AgentCoreReasoningEffortEntry {
  reasoningEffort?: string;
  description?: string;
}

interface AgentCoreModel {
  id: string;
  displayName?: string;
  description?: string;
  isDefault?: boolean;
  model?: string;
  defaultReasoningEffort?: string;
  supportedReasoningEfforts?: AgentCoreReasoningEffortEntry[];
  serviceTiers?: AgentCoreServiceTier[];
}

const AgentCoreModelListResponseSchema = z.object({
  data: z
    .array(
      z.object({
        id: z.string(),
        serviceTiers: z.array(AgentCoreServiceTierSchema).optional(),
        displayName: z.string().optional(),
        description: z.string().optional(),
        isDefault: z.boolean().optional(),
        model: z.string().optional(),
        defaultReasoningEffort: z.string().optional(),
        supportedReasoningEfforts: z
          .array(
            z.object({
              reasoningEffort: z.string().optional(),
              description: z.string().optional(),
            }),
          )
          .optional(),
      }),
    )
    .optional(),
});

/**
 * Read the newest `window.limit` threads Agent Core knows about.
 *
 * Agent Core caps every `thread/list` response at 100 rows whatever limit it is
 * given (Agent Core 0.153 and 0.155), so one request only ever sees the newest
 * page and hands back a cursor for the rest. Follow that cursor until the
 * caller's window is full or Agent Core runs out of threads.
 */
async function readAgentCoreThreadWindow(
  client: Pick<AgentCoreAppServerClientLike, "request">,
  logger: Logger,
  window: { limit: number; cwd?: string; modelProviders?: string[] },
): Promise<Array<Record<string, unknown>>> {
  // A thread updated while the scan is paging moves under `updated_at` order
  // and can come back on a later page, so identify each one and keep it once.
  // A row Agent Core sends without an id stands for itself.
  const threads = new Map<unknown, Record<string, unknown>>();
  let cursor: string | undefined;
  while (threads.size < window.limit) {
    const response = toObjectRecord(
      await client.request("thread/list", {
        limit: window.limit - threads.size,
        // Rank the window by last use. Agent Core pages by creation time by default,
        // which drops an old conversation that is still being worked in.
        // Older Agent Core builds ignore the unknown key and keep that order.
        sortKey: "updated_at",
        ...(window.cwd ? { cwd: window.cwd } : {}),
        ...(window.modelProviders ? { modelProviders: window.modelProviders } : {}),
        ...(cursor ? { cursor } : {}),
      }),
    );
    const page = Array.isArray(response?.data) ? response.data.filter(isRecord) : [];
    const sizeBeforePage = threads.size;
    for (const thread of page) {
      const identity = typeof thread.id === "string" ? thread.id : thread;
      if (!threads.has(identity)) threads.set(identity, thread);
    }
    const nextCursor = typeof response?.nextCursor === "string" ? response.nextCursor : undefined;
    if (!nextCursor) break;
    if (threads.size === sizeBeforePage) {
      // Every page that continues the scan brings a thread the scan has not
      // seen, so the loop is bounded by the window. A page that brings none
      // would let a Agent Core-side cursor bug (a stuck cursor, or a cycle) page for
      // ever behind a caller that has already timed out.
      logger.warn(
        { cursor: nextCursor },
        "Agent Core thread/list returned no new threads mid-scan, stopping the session scan",
      );
      break;
    }
    cursor = nextCursor;
  }
  return [...threads.values()];
}

function filterAgentCoreThreadsByCwd(
  threads: Array<Record<string, unknown>>,
  cwd: string | undefined,
): Array<Record<string, unknown>> {
  if (!cwd) {
    return threads;
  }
  // thread/list rows carry an optional cwd. The descriptor builder later
  // falls back to process.cwd() if the field is missing, so we only match
  // here when the row genuinely carries a cwd string — otherwise threads
  // with no cwd would falsely match the daemon's own cwd.
  const belongsToWorkspace = createPathEquivalenceMatcher(cwd);
  return threads.filter(
    (thread) => typeof thread.cwd === "string" && belongsToWorkspace(thread.cwd),
  );
}

export function toAgentUsage(tokenUsage: unknown): AgentUsage | undefined {
  const usage = toObjectRecord(tokenUsage);
  if (!usage) return undefined;
  const last = toObjectRecord(usage.last);
  const contextWindowMaxTokens = firstPositiveFiniteNumber(
    usage.model_context_window,
    usage.modelContextWindow,
  );
  const contextWindowUsedTokens = firstPositiveFiniteNumber(last?.total_tokens, last?.totalTokens);
  return {
    inputTokens: typeof last?.inputTokens === "number" ? last.inputTokens : undefined,
    cachedInputTokens:
      typeof last?.cachedInputTokens === "number" ? last.cachedInputTokens : undefined,
    outputTokens: typeof last?.outputTokens === "number" ? last.outputTokens : undefined,
    ...(contextWindowMaxTokens !== undefined ? { contextWindowMaxTokens } : {}),
    ...(contextWindowUsedTokens !== undefined ? { contextWindowUsedTokens } : {}),
  };
}

function extractUserText(content: unknown): string | null {
  if (!Array.isArray(content)) return null;
  const parts: string[] = [];
  for (const item of content) {
    const record = toObjectRecord(item);
    if (!record) {
      continue;
    }
    if (record.type === "text" && typeof record.text === "string") {
      parts.push(record.text);
    }
  }
  return parts.length > 0 ? parts.join("\n") : null;
}

function normalizePlanMarkdown(text: string): string {
  return text
    .split("\n")
    .map((line) => line.replace(/\s+$/, ""))
    .join("\n")
    .trim();
}

export function planStepsToMarkdown(steps: Array<{ step: string; status: string }>): string {
  const lines = steps
    .map((entry) => entry.step.trim())
    .filter((step) => step.length > 0)
    .map((step) => {
      if (/^(#{1,6}\s|[-*+]\s|\d+\.\s)/.test(step)) {
        return step;
      }
      return `- ${step}`;
    });
  return normalizePlanMarkdown(lines.join("\n"));
}

export function mapAgentCorePlanUpdateToTodo(
  steps: Array<{ step?: string | null; status?: string | null }>,
): Extract<AgentTimelineItem, { type: "todo" }> {
  return {
    type: "todo",
    items: steps.flatMap((entry, index) => {
      const text = entry.step?.trim();
      if (!text) return [];
      const status = normalizeAgentCoreTaskStatus(entry.status);
      return [{ id: String(index), text, status, completed: status === "completed" }];
    }),
  };
}

function normalizeAgentCoreTaskStatus(status: string | null | undefined) {
  if (status === "completed") return "completed" as const;
  if (status === "inProgress" || status === "in_progress") return "in_progress" as const;
  return "pending" as const;
}

export interface TodoWriteEntryLike {
  id?: string | null;
  content?: string | null;
  step?: string | null;
  status?: string | null;
  priority?: string | null;
}

export function mapTodoWriteToTodo(
  todos: TodoWriteEntryLike[],
): Extract<AgentTimelineItem, { type: "todo" }> {
  return {
    type: "todo",
    items: todos.flatMap((entry, index) => {
      const rawStatus =
        typeof entry.status === "string" ? entry.status.trim().toLowerCase() : "pending";
      if (rawStatus === "cancelled" || rawStatus === "canceled") return [];
      const text = (entry.content ?? entry.step ?? "").trim();
      if (!text) return [];
      const status = normalizeAgentCoreTaskStatus(rawStatus);
      const id =
        typeof entry.id === "string" && entry.id.trim().length > 0
          ? entry.id.trim()
          : String(index);
      return [{ id, text, status, completed: status === "completed" }];
    }),
  };
}

function isTodoWriteToolName(name: string | undefined): boolean {
  if (!name) return false;
  const normalized = name.trim().toLowerCase();
  return (
    normalized === "todo_write" ||
    normalized === "todowrite" ||
    normalized.endsWith("__todo_write") ||
    normalized.endsWith("__todowrite") ||
    normalized.endsWith(".todo_write") ||
    normalized.endsWith(":todo_write")
  );
}

function extractTodoWriteItemsFromMcpToolCall(
  itemRecord: Record<string, unknown>,
): Extract<AgentTimelineItem, { type: "todo" }> | null {
  let toolName: string | undefined;
  if (typeof itemRecord.tool === "string") {
    toolName = itemRecord.tool;
  } else if (typeof itemRecord.name === "string") {
    toolName = itemRecord.name;
  }
  if (!isTodoWriteToolName(toolName)) return null;

  const argsRecord = toObjectRecord(itemRecord.arguments);
  if (argsRecord && Array.isArray(argsRecord.todos)) {
    return mapTodoWriteToTodo(argsRecord.todos as TodoWriteEntryLike[]);
  }
  const resultRecord = toObjectRecord(itemRecord.result);
  const structured = resultRecord ? toObjectRecord(resultRecord.structuredContent) : null;
  if (structured && Array.isArray(structured.todos)) {
    return mapTodoWriteToTodo(structured.todos as TodoWriteEntryLike[]);
  }
  return null;
}

export function mapAgentCorePlanToToolCall(params: {
  callId: string;
  text: string;
}): ToolCallTimelineItem | null {
  const text = normalizePlanMarkdown(params.text);
  if (!text) {
    return null;
  }
  return {
    type: "tool_call",
    callId: params.callId,
    name: "plan",
    status: "completed",
    error: null,
    detail: {
      type: "plan",
      text,
    },
  };
}

interface AgentCoreStreamRetry {
  callId: string;
  message: string;
  details: string | null;
}

type AgentCoreStreamRetryOutcome =
  | { status: "running" | "completed" | "canceled" }
  | { status: "failed"; error: string };

// Agent Core reports each model-stream reconnect as an `error` notification with `willRetry: true`.
// One status line per reconnect run shows the latest attempt and settles when the turn moves on.
function mapAgentCoreStreamRetryToStatusLine(
  retry: AgentCoreStreamRetry,
  outcome: AgentCoreStreamRetryOutcome,
): ToolCallTimelineItem {
  const base = {
    type: "tool_call" as const,
    callId: retry.callId,
    name: "agent_core_retry",
    detail: {
      type: "plain_text" as const,
      label: outcome.status === "completed" ? "Reconnected" : retry.message,
      ...(retry.details ? { text: retry.details } : {}),
      icon: "sparkles" as const,
    },
    metadata: { synthetic: true, source: "agent_core_stream_retry" },
  };
  if (outcome.status === "failed") {
    return { ...base, status: "failed", error: outcome.error };
  }
  return { ...base, status: outcome.status, error: null };
}

function buildPlanPermissionActions(options?: {
  includeResumeAction?: boolean;
  resumeLabel?: string;
}): AgentPermissionAction[] {
  const actions: AgentPermissionAction[] = [
    {
      id: "dismiss",
      label: "Dismiss",
      behavior: "deny",
      variant: "danger",
      intent: "dismiss",
    },
    {
      id: "implement",
      label: "Implement",
      behavior: "allow",
      variant: "primary",
      intent: "implement",
    },
  ];

  if (options?.includeResumeAction && options.resumeLabel) {
    actions.push({
      id: "implement_resume",
      label: options.resumeLabel,
      behavior: "allow",
      variant: "secondary",
      intent: "implement_resume",
    });
  }

  return actions;
}

function buildAgentCorePlanImplementationPrompt(planText: string): string {
  const normalizedPlan = normalizePlanMarkdown(planText);
  if (!normalizedPlan) {
    return `${AGENT_CORE_PLAN_IMPLEMENTATION_PROMPT_PREFIX} Make the required code changes and verify them.`;
  }

  return [
    AGENT_CORE_PLAN_IMPLEMENTATION_PROMPT_PREFIX,
    "Approved plan:",
    normalizedPlan,
    "Carry out the work, make the necessary code changes, and verify the result.",
  ].join("\n\n");
}

interface AgentCoreQuestionOption {
  label: string;
  description?: string;
}

interface AgentCoreQuestionPrompt {
  id: string;
  header: string;
  question: string;
  options: AgentCoreQuestionOption[];
  multiSelect?: boolean;
  isOther?: boolean;
  isSecret?: boolean;
}

export function normalizeAgentCoreQuestionPrompts(raw: unknown): AgentCoreQuestionPrompt[] {
  if (!Array.isArray(raw)) {
    return [];
  }
  const questions: AgentCoreQuestionPrompt[] = [];
  for (const item of raw) {
    const record = toObjectRecord(item);
    if (!record) {
      continue;
    }
    const id = nonEmptyString(record.id);
    const header = nonEmptyString(record.header);
    const question = nonEmptyString(record.question);
    if (!id || !header || !question) {
      continue;
    }
    const options = Array.isArray(record.options)
      ? record.options.flatMap((option): AgentCoreQuestionOption[] => {
          const optionRecord = toObjectRecord(option);
          if (!optionRecord) {
            return [];
          }
          const label = nonEmptyString(optionRecord.label);
          if (!label) {
            return [];
          }
          return [
            {
              label,
              ...(typeof optionRecord.description === "string" &&
              optionRecord.description.trim().length > 0
                ? { description: optionRecord.description }
                : {}),
            },
          ];
        })
      : [];
    questions.push({
      id,
      header,
      question,
      options,
      ...(record.multiSelect === true ? { multiSelect: true } : {}),
      ...(record.isOther === true ? { isOther: true } : {}),
      ...(record.isSecret === true ? { isSecret: true } : {}),
    });
  }
  return questions;
}

export function formatAgentCoreQuestionPrompts(questions: AgentCoreQuestionPrompt[]): string {
  return questions
    .map((question) => {
      const lines = [`${question.header}: ${question.question}`];
      if (question.options.length > 0) {
        lines.push(`Options: ${question.options.map((option) => option.label).join(", ")}`);
      }
      return lines.join("\n");
    })
    .join("\n\n")
    .trim();
}

export function mapAgentCoreQuestionRequestToToolCall(params: {
  callId: string;
  questions: AgentCoreQuestionPrompt[];
  status: ToolCallTimelineItem["status"];
  answers?: Record<string, string[]>;
  error?: unknown;
}): ToolCallTimelineItem {
  const formattedQuestions = formatAgentCoreQuestionPrompts(params.questions);
  const formattedAnswers =
    params.answers && Object.keys(params.answers).length > 0
      ? Object.entries(params.answers)
          .map(([id, values]) => `${id}: ${values.join(", ")}`)
          .join("\n")
      : null;
  const detailText =
    params.status === "completed" && formattedAnswers
      ? [formattedQuestions, "Answers:", formattedAnswers].filter(Boolean).join("\n\n")
      : formattedQuestions;

  const base = {
    type: "tool_call" as const,
    callId: params.callId,
    name: "request_user_input",
    detail: {
      type: "plain_text" as const,
      text: detailText,
      icon: "brain" as const,
    },
    metadata: {
      questions: params.questions,
      ...(params.answers ? { answers: params.answers } : {}),
    },
  };

  if (params.status === "failed") {
    return {
      ...base,
      status: "failed",
      error: params.error ?? { message: "Question dismissed" },
    };
  }
  if (params.status === "canceled") {
    return {
      ...base,
      status: "canceled",
      error: null,
    };
  }
  if (params.status === "running") {
    return {
      ...base,
      status: "running",
      error: null,
    };
  }
  return {
    ...base,
    status: "completed",
    error: null,
  };
}

function mapAgentCoreQuestionResponseByHeader(params: {
  questions: AgentCoreQuestionPrompt[];
  response: AgentPermissionResponse;
}): Record<string, { answers: string[] }> | null {
  if (params.response.behavior !== "allow") {
    return null;
  }
  const updatedInputRecord = toObjectRecord(params.response.updatedInput);
  const answersRecord = toObjectRecord(updatedInputRecord?.answers);
  if (!answersRecord) {
    return null;
  }

  const answers: Record<string, { answers: string[] }> = {};
  for (const question of params.questions) {
    const rawAnswer = answersRecord[question.header];
    if (typeof rawAnswer !== "string") {
      continue;
    }
    const normalizedAnswer = rawAnswer.trim();
    if (!normalizedAnswer) {
      continue;
    }
    const values = question.multiSelect
      ? normalizedAnswer
          .split(",")
          .map((entry) => entry.trim())
          .filter((entry) => entry.length > 0)
      : [normalizedAnswer];
    if (values.length > 0) {
      answers[question.id] = { answers: values };
    }
  }

  return Object.keys(answers).length > 0 ? answers : null;
}

interface AgentCorePatchFileChange {
  path: string;
  kind?: string;
  content?: string;
  movePath?: string;
}

function agentCorePatchMovePath(value: unknown): string | undefined {
  const record = toObjectRecord(value);
  if (!record) return undefined;
  const kind = toObjectRecord(record.kind);
  const destination = record.move_path ?? kind?.move_path;
  return typeof destination === "string" ? destination : undefined;
}

function extractPatchLikeText(value: unknown): string | undefined {
  const record = toObjectRecord(value);
  if (!record) {
    return undefined;
  }
  const candidates = [
    record.diff,
    record.patch,
    record.unified_diff,
    record.unifiedDiff,
    record.content,
    record.newString,
  ];
  for (const candidate of candidates) {
    if (typeof candidate === "string" && candidate.length > 0) {
      return candidate;
    }
  }
  return undefined;
}

function normalizeAgentCoreThreadItemType(rawType: string | undefined): string | undefined {
  if (!rawType) {
    return rawType;
  }
  switch (rawType) {
    case "UserMessage":
      return "userMessage";
    case "AgentMessage":
      return "agentMessage";
    case "Reasoning":
      return "reasoning";
    case "Plan":
      return "plan";
    case "CommandExecution":
      return "commandExecution";
    case "FileChange":
      return "fileChange";
    case "McpToolCall":
      return "mcpToolCall";
    case "WebSearch":
      return "webSearch";
    case "CollabAgentToolCall":
      return "collabAgentToolCall";
    case "SubAgentActivity":
      return "subAgentActivity";
    case "ImageView":
      return "imageView";
    case "ImageGeneration":
      return "imageGeneration";
    default:
      return rawType;
  }
}

function normalizeAgentCoreCommandValue(value: unknown): string | string[] | null {
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (!trimmed.length) {
      return null;
    }
    const wrapperMatch = trimmed.match(/^(?:\/bin\/)?(?:zsh|bash|sh)\s+-(?:lc|c)\s+([\s\S]+)$/);
    if (!wrapperMatch) {
      return trimmed;
    }
    const candidate = wrapperMatch[1]?.trim() ?? "";
    if (!candidate.length) {
      return trimmed;
    }
    if (
      (candidate.startsWith('"') && candidate.endsWith('"')) ||
      (candidate.startsWith("'") && candidate.endsWith("'"))
    ) {
      return candidate.slice(1, -1);
    }
    return candidate;
  }
  if (!Array.isArray(value)) {
    return null;
  }
  const parts = value
    .filter((entry): entry is string => typeof entry === "string")
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0);
  if (parts.length === 0) {
    return null;
  }
  if (parts.length >= 3 && (parts[1] === "-lc" || parts[1] === "-c")) {
    return parts[2] ?? parts;
  }
  return parts;
}

function parseAgentCorePatchChanges(changes: unknown): AgentCorePatchFileChange[] {
  const resolvePathFromRecord = (record: Record<string, unknown>): string => {
    const directPath =
      (typeof record.path === "string" && record.path.trim().length > 0
        ? record.path.trim()
        : "") ||
      (typeof record.file_path === "string" && record.file_path.trim().length > 0
        ? record.file_path.trim()
        : "") ||
      (typeof record.filePath === "string" && record.filePath.trim().length > 0
        ? record.filePath.trim()
        : "");
    return directPath;
  };

  if (!changes || typeof changes !== "object") {
    return [];
  }

  if (Array.isArray(changes)) {
    return changes
      .map((entry): AgentCorePatchFileChange | null => {
        const record = toObjectRecord(entry);
        if (!record) {
          return null;
        }
        const pathValue = resolvePathFromRecord(record);
        if (!pathValue) {
          return null;
        }
        return {
          path: pathValue,
          kind:
            (typeof record.kind === "string" && record.kind) ||
            (typeof record.type === "string" && record.type) ||
            undefined,
          content: extractPatchLikeText(record),
          movePath: agentCorePatchMovePath(record),
        };
      })
      .filter((entry): entry is AgentCorePatchFileChange => entry !== null);
  }

  const recordChanges = toObjectRecord(changes);
  if (!recordChanges) {
    return [];
  }
  const directPathValue = resolvePathFromRecord(recordChanges);
  if (directPathValue) {
    return [
      {
        path: directPathValue,
        kind:
          (typeof recordChanges.kind === "string" && recordChanges.kind) ||
          (typeof recordChanges.type === "string" && recordChanges.type) ||
          undefined,
        content: extractPatchLikeText(recordChanges),
        movePath: agentCorePatchMovePath(recordChanges),
      },
    ];
  }

  return Object.entries(recordChanges)
    .map(([entryPath, value]): AgentCorePatchFileChange | null => {
      const normalizedPath = entryPath.trim();
      if (!normalizedPath) {
        return null;
      }
      return {
        path: normalizedPath,
        kind:
          value &&
          typeof value === "object" &&
          typeof (value as { type?: unknown }).type === "string"
            ? ((value as { type?: string }).type ?? undefined)
            : undefined,
        content: extractPatchLikeText(value),
        movePath: agentCorePatchMovePath(value),
      };
    })
    .filter((entry): entry is AgentCorePatchFileChange => entry !== null);
}

function agentCorePatchTextFields(text: string | null | undefined): {
  patch?: string;
  content?: string;
} {
  if (typeof text !== "string") {
    return {};
  }
  const normalized = text.trimStart();
  const looksLikeUnifiedDiff =
    normalized.startsWith("diff --git") ||
    normalized.startsWith("@@") ||
    normalized.startsWith("--- ") ||
    normalized.startsWith("+++ ");
  return looksLikeUnifiedDiff ? { patch: text } : { content: text };
}

function toRunningToolCall(item: ToolCallTimelineItem): ToolCallTimelineItem {
  return {
    ...item,
    status: "running",
    error: null,
  };
}

function isEditToolCallWithoutContent(item: ToolCallTimelineItem): boolean {
  if (item.type !== "tool_call") {
    return false;
  }
  if (item.detail.type !== "edit") {
    return false;
  }
  const hasDiff =
    typeof item.detail.unifiedDiff === "string" && item.detail.unifiedDiff.trim().length > 0;
  const hasNewString =
    typeof item.detail.newString === "string" && item.detail.newString.trim().length > 0;
  return !hasDiff && !hasNewString;
}

function decodeAgentCoreOutputDeltaChunk(chunk: string): string {
  const trimmed = chunk.trim();
  if (trimmed.length === 0) {
    return chunk;
  }
  if (!/^[A-Za-z0-9+/=]+$/.test(trimmed) || trimmed.length % 4 !== 0) {
    return chunk;
  }

  try {
    const decoded = Buffer.from(trimmed, "base64").toString("utf8");
    if (decoded.length === 0) {
      return chunk;
    }
    const normalizedInput = trimmed.replace(/=+$/, "");
    const normalizedRoundTrip = Buffer.from(decoded, "utf8").toString("base64").replace(/=+$/, "");
    return normalizedRoundTrip === normalizedInput ? decoded : chunk;
  } catch {
    return chunk;
  }
}

function mapAgentCoreExecNotificationToToolCall(params: {
  callId?: string | null;
  command: unknown;
  cwd?: string | null;
  output?: string | null;
  exitCode?: number | null;
  success?: boolean | null;
  stderr?: string | null;
  running: boolean;
}): ToolCallTimelineItem | null {
  const command = normalizeAgentCoreCommandValue(params.command);
  if (!command) {
    return null;
  }
  const isFailure = params.running
    ? false
    : params.success === false || (typeof params.exitCode === "number" && params.exitCode !== 0);
  const output = params.running
    ? null
    : {
        command,
        ...(params.output !== null && params.output !== undefined ? { output: params.output } : {}),
        ...(params.exitCode !== null && params.exitCode !== undefined
          ? { exitCode: params.exitCode }
          : {}),
      };
  const failureMessage =
    params.stderr?.trim() || commandExitMessage(params.exitCode) || "Command failed";
  const mapped = mapAgentCoreToolCallEnvelope({
    callId: params.callId ?? null,
    name: "shell",
    input: {
      command,
      ...(params.cwd ? { cwd: params.cwd } : {}),
    },
    output,
    error: isFailure ? { message: failureMessage } : null,
    cwd: params.cwd ?? null,
  });
  if (!mapped) {
    return null;
  }
  return params.running ? toRunningToolCall(mapped) : mapped;
}

function agentCorePatchPreview(
  files: AgentCorePatchFileChange[],
  cwd?: string | null,
): {
  filePath: string | undefined;
  patchText: string | undefined;
} {
  const preview =
    files.length > 1
      ? fileChangesToPreview(
          files.map((file) => ({
            path: normalizeAgentCoreFilePath(file.path, cwd) ?? file.path,
            kind: file.kind,
            diff: file.content,
            movePath: file.movePath ? normalizeAgentCoreFilePath(file.movePath, cwd) : undefined,
          })),
        )
      : undefined;
  const firstPath = preview?.filePath ?? files[0]?.path;
  const firstPatchText = files
    .map((file) => file.content?.trim())
    .find((value): value is string => typeof value === "string" && value.length > 0);
  return { filePath: firstPath, patchText: preview?.unifiedDiff ?? firstPatchText };
}

export function mapAgentCorePatchNotificationToToolCall(params: {
  callId?: string | null;
  changes: unknown;
  cwd?: string | null;
  stdout?: string | null;
  stderr?: string | null;
  success?: boolean | null;
  running: boolean;
}): ToolCallTimelineItem | null {
  const files = parseAgentCorePatchChanges(params.changes);
  const { filePath: firstPath, patchText } = agentCorePatchPreview(files, params.cwd);
  const patchFields = agentCorePatchTextFields(patchText);
  const mapped = mapAgentCoreToolCallEnvelope({
    callId: params.callId ?? null,
    name: "apply_patch",
    input: firstPath
      ? {
          path: firstPath,
          ...patchFields,
          files: files.map((file) => ({ path: file.path, kind: file.kind })),
        }
      : {
          changes: params.changes ?? null,
          ...patchFields,
        },
    output: params.running
      ? null
      : {
          ...(files.length > 0
            ? {
                files: files.map((file) =>
                  Object.assign(
                    { path: file.path },
                    file.kind ? { kind: file.kind } : {},
                    agentCorePatchTextFields(file.content ?? patchText),
                  ),
                ),
              }
            : {}),
          ...(params.stdout ? { stdout: params.stdout } : {}),
          ...(params.stderr ? { stderr: params.stderr } : {}),
          ...(params.success !== null && params.success !== undefined
            ? { success: params.success }
            : {}),
        },
    error:
      params.running || params.success !== false
        ? null
        : { message: params.stderr?.trim() || "Patch apply failed" },
    cwd: params.cwd ?? null,
  });
  if (!mapped) {
    return null;
  }
  return params.running ? toRunningToolCall(mapped) : mapped;
}

function mapAgentCoreTerminalInteractionToToolCall(params: {
  callId: string;
  processId?: string | null;
  command?: string | null;
  stdin?: string | null;
}): ToolCallTimelineItem {
  const processId = nonEmptyString(params.processId ?? undefined);
  const label = nonEmptyString(params.command ?? undefined);
  return {
    type: "tool_call",
    callId: params.callId,
    name: "terminal",
    status: "completed",
    error: null,
    detail: {
      type: "plain_text",
      ...(label ? { label } : {}),
      ...(params.stdin !== null && params.stdin !== undefined ? { text: params.stdin } : {}),
      icon: "square_terminal",
    },
    ...(processId ? { metadata: { processId } } : {}),
  };
}

function mapAgentCoreThreadPlanItem(
  normalizedItem: Record<string, unknown>,
): AgentTimelineItem | null {
  const callId =
    nonEmptyString(normalizedItem.id ?? normalizedItem.itemId ?? undefined) ??
    `plan:${normalizePlanMarkdown(typeof normalizedItem.text === "string" ? normalizedItem.text : "")}`;
  return mapAgentCorePlanToToolCall({
    callId,
    text: typeof normalizedItem.text === "string" ? normalizedItem.text : "",
  });
}

function mapAgentCoreThreadReasoningItem(
  normalizedItem: Record<string, unknown>,
): AgentTimelineItem | null {
  const summary = Array.isArray(normalizedItem.summary) ? normalizedItem.summary.join("\n") : "";
  const content = Array.isArray(normalizedItem.content) ? normalizedItem.content.join("\n") : "";
  const text = summary || content;
  return text ? { type: "reasoning", text } : null;
}

function mapAgentCoreThreadUserMessageItem(
  normalizedItem: Record<string, unknown>,
  includeUserMessage: boolean,
): AgentTimelineItem | null {
  if (!includeUserMessage) {
    return null;
  }
  const text = extractUserText(normalizedItem.content) ?? "";
  const messageId = nonEmptyString(normalizedItem.id);
  const clientMessageId = nonEmptyString(
    normalizedItem.clientId ?? normalizedItem.client_id ?? normalizedItem.clientUserMessageId,
  );
  return {
    type: "user_message",
    text,
    ...(messageId ? { messageId } : {}),
    ...(clientMessageId ? { clientMessageId } : {}),
  };
}

function firstStringField(
  record: Record<string, unknown>,
  fields: readonly string[],
): string | null {
  for (const field of fields) {
    const value = record[field];
    if (typeof value === "string") {
      return value;
    }
  }
  return null;
}

function readAgentCoreHistoryTimestamp(item: unknown): string | null {
  const record = toObjectRecord(item);
  if (!record) {
    return null;
  }
  return (
    normalizeProviderReplayTimestamp(record.timestamp) ??
    normalizeProviderReplayTimestamp(record.createdAt) ??
    normalizeProviderReplayTimestamp(record.created_at)
  );
}

/** Falls back to the row's start time for a user message and its end time otherwise. */
function readAgentCoreHistoryRowTimestamp(
  row: AgentCoreHistoryRow,
  timelineItem: AgentTimelineItem,
): string | null {
  const startedAt = normalizeProviderReplayTimestamp(row.startedAt);
  const completedAt = normalizeProviderReplayTimestamp(row.completedAt);
  if (timelineItem.type === "user_message") {
    return startedAt ?? completedAt;
  }
  return completedAt ?? startedAt;
}

interface AgentCoreSubAgentActivity {
  id: string | null;
  agentThreadId: string;
  kind: "started" | "interacted" | "interrupted";
}

function isTerminalSubAgentStatus(
  status: ToolCallTimelineItem["status"],
): status is "completed" | "failed" | "canceled" {
  return status === "completed" || status === "failed" || status === "canceled";
}

function readAgentCoreSubAgentActivity(item: unknown): AgentCoreSubAgentActivity | null {
  const record = toObjectRecord(item);
  if (!record) {
    return null;
  }
  const normalizedType = normalizeAgentCoreThreadItemType(
    typeof record.type === "string" ? record.type : undefined,
  );
  if (
    normalizedType !== "subAgentActivity" ||
    typeof record.agentThreadId !== "string" ||
    (record.kind !== "started" && record.kind !== "interacted" && record.kind !== "interrupted")
  ) {
    return null;
  }
  return {
    id: nonEmptyString(record.id) ?? null,
    agentThreadId: record.agentThreadId,
    kind: record.kind,
  };
}

interface AgentCoreCollabAgentUpdate {
  threadId: string;
  status: ToolCallTimelineItem["status"];
  preservesTerminal: boolean;
}

type AgentCoreCollabAgentControl =
  | { kind: "submission"; childThreadIds: string[] }
  | { kind: "outcome"; childThreadIds: string[]; updates: AgentCoreCollabAgentUpdate[] };

interface HistoricalAgentCoreSubAgent {
  timelineIndex: number;
  pendingFollowUp: boolean;
  legacyCollaboration: boolean;
}

function readAgentCoreCollabAgentControl(item: unknown): AgentCoreCollabAgentControl | null {
  const record = toObjectRecord(item);
  if (
    !record ||
    normalizeAgentCoreThreadItemType(typeof record.type === "string" ? record.type : undefined) !==
      "collabAgentToolCall" ||
    record.tool === "spawnAgent"
  ) {
    return null;
  }
  const tool = typeof record.tool === "string" ? record.tool : undefined;
  const receivers = Array.isArray(record.receiverThreadIds)
    ? record.receiverThreadIds.filter((id): id is string => typeof id === "string")
    : [];
  if (tool === "sendInput") {
    return record.status === "completed" && record.error == null
      ? { kind: "submission", childThreadIds: receivers }
      : null;
  }
  if (tool !== "wait" && tool !== "closeAgent") return null;
  const outcomeStates = toObjectRecord(record.agentsStates);
  const updates = Object.entries(outcomeStates ?? {}).flatMap(
    ([threadId, value]): AgentCoreCollabAgentUpdate[] => {
      const state = toObjectRecord(value);
      if (typeof state?.status !== "string") return [];
      // Unlike a spawn snapshot, a control result can report the child's final error.
      const status = normalizeCollabAgentChildStatus(state.status, tool);
      return [
        {
          threadId,
          status,
          preservesTerminal: state.status === "shutdown" || record.tool === "closeAgent",
        },
      ];
    },
  );
  return {
    kind: "outcome",
    childThreadIds: [...new Set([...receivers, ...updates.map((update) => update.threadId)])],
    updates,
  };
}

function resolveAgentCoreCollabAgentUpdate(
  previous: ToolCallTimelineItem["status"],
  update: AgentCoreCollabAgentUpdate,
): ToolCallTimelineItem["status"] {
  if (
    isTerminalSubAgentStatus(previous) &&
    (update.preservesTerminal || update.status === "running")
  ) {
    return previous;
  }
  return update.status;
}

function restoreCollabAgentCallFromChildHistory(
  state: AgentCoreSubAgentCallState,
  recorded: ToolCallTimelineItem,
  status: AgentCoreHistoryStatus | null,
): void {
  // A live event received during the read is newer than the history snapshot.
  if (state.toolCall !== recorded || status === null) return;
  // A stored child turn can predate a terminal parent outcome, such as a close.
  // A currently active child is direct evidence that it is working again.
  if (status !== "running" && isTerminalSubAgentStatus(recorded.status)) return;
  state.toolCall =
    status === "failed"
      ? { ...recorded, status, error: { message: "Sub-agent failed" } }
      : { ...recorded, status, error: null };
}

function shouldIgnoreMirroredLifecycleItem(
  source: "item" | "agent_core_event",
  item: unknown,
): boolean {
  return source === "agent_core_event" && !readAgentCoreSubAgentActivity(item);
}

function settleHistoricalSubAgentActivity(
  item: ToolCallTimelineItem,
  kind: AgentCoreSubAgentActivity["kind"],
): ToolCallTimelineItem {
  // thread/read returns completed parent items, not a live child snapshot.
  // Only an explicit interruption remains non-completed when replayed.
  return {
    ...item,
    status: kind === "interrupted" ? "canceled" : "completed",
    error: null,
  };
}

function updateHistoricalSubAgentActivity(
  timeline: PersistedTimelineEntry[],
  index: number,
  kind: AgentCoreSubAgentActivity["kind"],
  subAgentType?: string,
): void {
  const existing = timeline[index];
  if (existing?.item.type !== "tool_call") {
    return;
  }
  const settledItem = settleHistoricalSubAgentActivity(existing.item, kind);
  timeline[index] = {
    ...existing,
    item:
      subAgentType && settledItem.detail.type === "sub_agent"
        ? {
            ...settledItem,
            detail: { ...settledItem.detail, subAgentType },
          }
        : settledItem,
  };
}

function readAgentCoreSpawnedSubAgentThreadIds(item: unknown): string[] {
  const activity = readAgentCoreSubAgentActivity(item);
  if (activity) {
    return activity.kind === "started" ? [activity.agentThreadId] : [];
  }
  const record = toObjectRecord(item);
  const normalizedType = normalizeAgentCoreThreadItemType(
    typeof record?.type === "string" ? record.type : undefined,
  );
  if (
    normalizedType !== "collabAgentToolCall" ||
    record?.tool !== "spawnAgent" ||
    !Array.isArray(record.receiverThreadIds)
  ) {
    return [];
  }
  return record.receiverThreadIds.filter(
    (threadId): threadId is string => typeof threadId === "string" && threadId.length > 0,
  );
}

function agentCoreImageOutputFromResult(result: unknown): ProviderImageOutput | null {
  if (typeof result === "string") {
    const trimmed = result.trim();
    if (
      trimmed.toLowerCase().startsWith("data:image/") ||
      (/^[A-Za-z0-9+/]+={0,2}$/.test(trimmed) && trimmed.length > 64)
    ) {
      return { data: trimmed };
    }
    return { url: trimmed };
  }
  const resultRecord = toObjectRecord(result);
  if (!resultRecord) {
    return null;
  }
  return {
    path: firstStringField(resultRecord, ["path", "savedPath", "saved_path"]),
    url: firstStringField(resultRecord, ["url"]),
    data: firstStringField(resultRecord, ["data"]),
    mimeType: firstStringField(resultRecord, ["mimeType", "mime_type"]),
  };
}

async function mapAgentCoreThreadImageItem(
  normalizedType: string,
  normalizedItem: Record<string, unknown>,
): Promise<AgentTimelineItem | null> {
  const itemId = firstStringField(normalizedItem, ["id"]);
  if (normalizedType === "imageView") {
    return await renderProviderImageOutputAsAssistantMarkdown(
      {
        path: firstStringField(normalizedItem, ["path"]),
      },
      { toolCallId: itemId, imageIndex: 0 },
    );
  }

  if (normalizedItem.status === "failed") {
    return mapAgentCoreToolCallEnvelope({
      callId: itemId,
      name: "image_generation",
      input: { prompt: firstStringField(normalizedItem, ["revisedPrompt", "revised_prompt"]) },
      error: normalizedItem.failure ?? { message: "Image generation failed" },
    });
  }

  const savedPath = firstStringField(normalizedItem, ["savedPath", "saved_path"]);
  const result = agentCoreImageOutputFromResult(normalizedItem.result);
  return await renderProviderImageOutputAsAssistantMarkdown(
    {
      path: savedPath ?? result?.path ?? null,
      url: result?.url ?? null,
      data: result?.data ?? null,
      mimeType: result?.mimeType ?? null,
    },
    { materialize: materializeProviderImage, toolCallId: itemId, imageIndex: 0 },
  );
}

function mapAgentCoreAgentMessage(item: Record<string, unknown>): AgentTimelineItem {
  const question = agentCoreAsyncQuestionToTimeline(item);
  if (question) return question;
  const messageId = nonEmptyString(item.id);
  return {
    type: "assistant_message",
    text: typeof item.text === "string" ? item.text : "",
    ...(messageId ? { messageId } : {}),
  };
}

export async function threadItemToTimeline(
  item: unknown,
  options?: { includeUserMessage?: boolean; cwd?: string | null },
): Promise<AgentTimelineItem | null> {
  const itemRecord = toObjectRecord(item);
  if (!itemRecord) return null;
  const includeUserMessage = options?.includeUserMessage ?? true;
  const cwd = options?.cwd ?? null;
  const normalizedType = normalizeAgentCoreThreadItemType(
    typeof itemRecord.type === "string" ? itemRecord.type : undefined,
  );
  const normalizedItem: Record<string, unknown> =
    normalizedType && normalizedType !== itemRecord.type
      ? { ...itemRecord, type: normalizedType }
      : itemRecord;

  if (normalizedType === "imageView" || normalizedType === "imageGeneration") {
    return await mapAgentCoreThreadImageItem(normalizedType, normalizedItem);
  }
  if (normalizedType === "mcpToolCall") {
    const todoItem = extractTodoWriteItemsFromMcpToolCall(normalizedItem);
    if (todoItem) return todoItem;
  }
  if (normalizedType && AGENT_CORE_TOOL_THREAD_ITEM_TYPES.has(normalizedType)) {
    return mapAgentCoreToolCallFromThreadItem(normalizedItem, { cwd });
  }

  switch (normalizedType) {
    case "userMessage":
      return mapAgentCoreThreadUserMessageItem(normalizedItem, includeUserMessage);
    case "agentMessage":
      return mapAgentCoreAgentMessage(normalizedItem);
    case "plan":
      return mapAgentCoreThreadPlanItem(normalizedItem);
    case "reasoning":
      return mapAgentCoreThreadReasoningItem(normalizedItem);
    case AGENT_CORE_CONTEXT_COMPACTION_TYPE:
      return {
        type: "compaction",
        status: "completed",
      };
    default:
      return null;
  }
}

async function mcpToolResultImagesToTimeline(item: unknown): Promise<AgentTimelineItem[]> {
  const itemRecord = toObjectRecord(item);
  if (!itemRecord) {
    return [];
  }
  const normalizedType = normalizeAgentCoreThreadItemType(
    typeof itemRecord.type === "string" ? itemRecord.type : undefined,
  );
  if (normalizedType !== "mcpToolCall") {
    return [];
  }

  const callId = firstStringField(itemRecord, ["id"]);
  const { images } = splitAgentCoreMcpToolResultImages(itemRecord.result);
  const items: AgentTimelineItem[] = [];
  for (const [imageIndex, image] of images.entries()) {
    const imageItem = await renderProviderImageOutputAsAssistantMarkdown(image, {
      materialize: materializeProviderImage,
      toolCallId: callId,
      imageIndex,
    });
    if (imageItem) items.push(imageItem);
  }
  return items;
}

async function threadItemToTimelineEntries(
  item: unknown,
  options?: { includeUserMessage?: boolean; cwd?: string | null },
): Promise<AgentTimelineItem[]> {
  const timelineItem = await threadItemToTimeline(item, options);
  if (!timelineItem) {
    return [];
  }
  return [timelineItem, ...(await mcpToolResultImagesToTimeline(item))];
}

function updateHistoricalCollabAgentCalls(
  timeline: PersistedTimelineEntry[],
  subAgentsByThreadId: Map<string, HistoricalAgentCoreSubAgent>,
  item: unknown,
): boolean {
  const control = readAgentCoreCollabAgentControl(item);
  if (!control) return false;
  if (control.kind === "submission") {
    for (const threadId of control.childThreadIds) {
      const child = subAgentsByThreadId.get(threadId);
      if (child) child.pendingFollowUp = true;
    }
    return false;
  }
  for (const update of control.updates) {
    const child = subAgentsByThreadId.get(update.threadId);
    const existing = child === undefined ? undefined : timeline[child.timelineIndex];
    if (!child || existing?.item.type !== "tool_call") continue;
    const status = child.pendingFollowUp
      ? update.status
      : resolveAgentCoreCollabAgentUpdate(existing.item.status, update);
    child.pendingFollowUp = false;
    const toolCall: ToolCallTimelineItem =
      status === "failed"
        ? { ...existing.item, status, error: { message: "Sub-agent failed" } }
        : { ...existing.item, status, error: null };
    timeline[child.timelineIndex] = { ...existing, item: toolCall };
  }
  return (
    control.childThreadIds.length > 0 &&
    control.childThreadIds.every((id) => subAgentsByThreadId.has(id))
  );
}

async function loadAgentCoreThreadHistoryTimeline(params: {
  client: AgentCoreAppServerClientLike;
  threadId: string;
  cwd: string | null;
  readLatestTurn?: boolean;
}): Promise<AgentCoreThreadHistoryProjection> {
  const timeline: PersistedTimelineEntry[] = [];
  const subAgentsByThreadId = new Map<string, HistoricalAgentCoreSubAgent>();
  let status: AgentCoreHistoryStatus | null = null;
  try {
    const history = await readAgentCoreThreadHistory(params.client, params.threadId, {
      readLatestTurn: params.readLatestTurn,
    });
    status = history.status;
    await projectAgentCoreThreadHistory(
      { cwd: params.cwd, rows: history.rows },
      {
        timeline,
        subAgentsByThreadId,
      },
    );
  } catch (error) {
    if (!(error instanceof AgentCoreThreadHistoryTooLargeError)) throw error;
    // The session stays usable; the row says why the history stops here.
    timeline.push({ item: { type: "notification", level: "warning", message: error.message } });
  }
  const subAgentRoutes = Array.from(subAgentsByThreadId.entries()).flatMap(
    ([childThreadId, child]): PersistedSubAgentRoute[] => {
      const entry = timeline[child.timelineIndex];
      return entry?.item.type === "tool_call" && entry.item.detail.type === "sub_agent"
        ? [{ childThreadId, entry, legacyCollaboration: child.legacyCollaboration }]
        : [];
    },
  );
  return { timeline, subAgentRoutes, status };
}

async function projectAgentCoreThreadHistory(
  params: {
    rows: Iterable<AgentCoreHistoryRow> | AsyncIterable<AgentCoreHistoryRow>;
    cwd: string | null;
  },
  projection: {
    timeline: PersistedTimelineEntry[];
    subAgentsByThreadId: Map<string, HistoricalAgentCoreSubAgent>;
  },
): Promise<void> {
  const { timeline, subAgentsByThreadId } = projection;
  for await (const row of params.rows) {
    const { item } = row;
    if (updateHistoricalCollabAgentCalls(timeline, subAgentsByThreadId, item)) {
      continue;
    }
    const historicalSubAgentActivity = readAgentCoreSubAgentActivity(item);
    if (historicalSubAgentActivity) {
      const existingIndex = subAgentsByThreadId.get(
        historicalSubAgentActivity.agentThreadId,
      )?.timelineIndex;
      if (existingIndex !== undefined) {
        const activityTimelineItem = await threadItemToTimeline(item, { cwd: params.cwd });
        updateHistoricalSubAgentActivity(
          timeline,
          existingIndex,
          historicalSubAgentActivity.kind,
          activityTimelineItem?.type === "tool_call" &&
            activityTimelineItem.detail.type === "sub_agent"
            ? activityTimelineItem.detail.subAgentType
            : undefined,
        );
        continue;
      }
    }
    for (const timelineItem of await threadItemToTimelineEntries(item, { cwd: params.cwd })) {
      const timestamp =
        readAgentCoreHistoryTimestamp(item) ?? readAgentCoreHistoryRowTimestamp(row, timelineItem);
      const settledTimelineItem =
        historicalSubAgentActivity && timelineItem.type === "tool_call"
          ? settleHistoricalSubAgentActivity(timelineItem, historicalSubAgentActivity.kind)
          : timelineItem;
      timeline.push({
        // Cap each item as it is projected so a large history is never held uncapped.
        item: limitAgentTimelineItemContent(settledTimelineItem),
        timestamp: timestamp ?? undefined,
        ...(timelineItem.type === "user_message" && row.turnId !== undefined
          ? { providerTurnId: row.turnId }
          : {}),
      });
      for (const childThreadId of readAgentCoreSpawnedSubAgentThreadIds(item)) {
        subAgentsByThreadId.set(childThreadId, {
          timelineIndex: timeline.length - 1,
          pendingFollowUp: false,
          legacyCollaboration: historicalSubAgentActivity === null,
        });
      }
    }
  }
}

export async function forkAgentCoreThread(
  client: AgentCoreAppServerClientLike,
  params: AgentCoreThreadForkParams,
): Promise<AgentCoreThreadForkResponse> {
  if (client.forkThread) {
    return client.forkThread(params);
  }
  return parseAgentCoreThreadForkResponse(await client.request("thread/fork", params));
}

export async function rollbackAgentCoreThread(
  client: AgentCoreAppServerClientLike,
  params: AgentCoreThreadRollbackParams,
): Promise<AgentCoreThreadRollbackResponse> {
  if (client.rollbackThread) {
    return client.rollbackThread(params);
  }
  return parseAgentCoreThreadRollbackResponse(await client.request("thread/rollback", params));
}

function toSandboxPolicy(
  type: string,
  workspaceWrite?: AgentCoreProviderOptions["sandbox_workspace_write"],
): Record<string, unknown> {
  switch (type) {
    case "read-only":
      return { type: "readOnly" };
    case "workspace-write":
      return {
        type: "workspaceWrite",
        networkAccess: workspaceWrite?.network_access ?? false,
        writableRoots: workspaceWrite?.writable_roots ?? [],
        excludeSlashTmp: workspaceWrite?.exclude_slash_tmp ?? false,
        excludeTmpdirEnvVar: workspaceWrite?.exclude_tmpdir_env_var ?? false,
      };
    case "danger-full-access":
      return { type: "dangerFullAccess" };
    default:
      return { type: "workspaceWrite", networkAccess: false, writableRoots: [] };
  }
}

function readSandboxWorkspaceWrite(
  value: unknown,
): NonNullable<AgentCoreProviderOptions["sandbox_workspace_write"]> | null {
  const record = toObjectRecord(value);
  if (!record) return null;
  const workspaceWrite: NonNullable<AgentCoreProviderOptions["sandbox_workspace_write"]> = {};
  const writableRoots = record.writable_roots ?? record.writableRoots;
  if (Array.isArray(writableRoots)) {
    workspaceWrite.writable_roots = writableRoots.filter(
      (root): root is string => typeof root === "string",
    );
  }
  const networkAccess = record.network_access ?? record.networkAccess;
  if (typeof networkAccess === "boolean") workspaceWrite.network_access = networkAccess;
  const excludeSlashTmp = record.exclude_slash_tmp ?? record.excludeSlashTmp;
  if (typeof excludeSlashTmp === "boolean") workspaceWrite.exclude_slash_tmp = excludeSlashTmp;
  const excludeTmpdirEnvVar = record.exclude_tmpdir_env_var ?? record.excludeTmpdirEnvVar;
  if (typeof excludeTmpdirEnvVar === "boolean") {
    workspaceWrite.exclude_tmpdir_env_var = excludeTmpdirEnvVar;
  }
  return workspaceWrite;
}

function toAgentCoreSandboxPolicyType(type: string): string {
  switch (type) {
    case "workspace-write":
      return "workspaceWrite";
    case "read-only":
      return "readOnly";
    default:
      return "dangerFullAccess";
  }
}

const ThreadStartedNotificationSchema = z
  .object({
    thread: z.object({ id: z.string() }).passthrough(),
  })
  .passthrough();

const TurnStartedNotificationSchema = z
  .object({
    threadId: z.string().optional(),
    turn: z.object({ id: z.string() }).passthrough(),
  })
  .passthrough();

const TurnCompletedNotificationSchema = z
  .object({
    threadId: z.string().optional(),
    turn: z
      .object({
        id: z.string().optional(),
        status: z.string(),
        error: z
          .object({
            message: z.string().optional(),
          })
          .passthrough()
          .nullable()
          .optional(),
      })
      .passthrough(),
  })
  .passthrough();

const TurnErrorNotificationSchema = z
  .object({
    threadId: z.string().optional(),
    willRetry: z.boolean(),
    error: z
      .object({
        message: z.string(),
        additionalDetails: z.string().nullable().optional(),
      })
      .passthrough(),
  })
  .passthrough();

const WarningNotificationSchema = z
  .object({
    threadId: z.string().nullable().optional(),
    message: z.string(),
  })
  .passthrough();

const TurnPlanUpdatedNotificationSchema = z
  .object({
    threadId: z.string().optional(),
    plan: z.array(
      z
        .object({
          step: z.string().optional(),
          status: z.string().optional(),
        })
        .passthrough(),
    ),
  })
  .passthrough();

const TurnDiffUpdatedNotificationSchema = z
  .object({
    threadId: z.string().optional(),
    diff: z.string(),
  })
  .passthrough();

const ThreadTokenUsageUpdatedNotificationSchema = z
  .object({
    threadId: z.string().optional(),
    tokenUsage: z.unknown(),
  })
  .passthrough();

const ItemTextDeltaNotificationSchema = z
  .object({
    threadId: z.string().optional(),
    itemId: z.string(),
    delta: z.string(),
  })
  .passthrough();

const ItemLifecycleNotificationSchema = z
  .object({
    threadId: z.string().optional(),
    turnId: z.string().optional(),
    item: z
      .object({
        id: z.string().optional(),
        type: z.string().optional(),
      })
      .passthrough(),
  })
  .passthrough();

const ContextCompactedNotificationSchema = z
  .object({
    threadId: z.string(),
    turnId: z.string().optional(),
  })
  .passthrough();

const AgentCoreEventThreadIdFields = {
  threadId: z.string().optional(),
  thread_id: z.string().optional(),
};

const AgentCoreEventTurnIdFields = {
  turnId: z.string().optional(),
  turn_id: z.string().optional(),
};

function getAgentCoreEventThreadId(params: {
  threadId?: string;
  thread_id?: string;
  msg: { threadId?: string; thread_id?: string };
}): string | null {
  return params.threadId ?? params.thread_id ?? params.msg.threadId ?? params.msg.thread_id ?? null;
}

function getAgentCoreEventTurnId(params: {
  turnId?: string;
  turn_id?: string;
  msg: { turnId?: string; turn_id?: string };
}): string | null {
  return params.turnId ?? params.turn_id ?? params.msg.turnId ?? params.msg.turn_id ?? null;
}

const AgentCoreEventTurnAbortedNotificationSchema = z
  .object({
    ...AgentCoreEventThreadIdFields,
    msg: z
      .object({
        ...AgentCoreEventThreadIdFields,
        type: z.literal("turn_aborted"),
        reason: z.string().optional(),
      })
      .passthrough(),
  })
  .passthrough();

const AgentCoreEventTaskCompleteNotificationSchema = z
  .object({
    ...AgentCoreEventThreadIdFields,
    msg: z
      .object({
        ...AgentCoreEventThreadIdFields,
        type: z.literal("task_complete"),
      })
      .passthrough(),
  })
  .passthrough();

const AgentCoreEventItemLifecycleNotificationSchema = z
  .object({
    ...AgentCoreEventThreadIdFields,
    ...AgentCoreEventTurnIdFields,
    msg: z
      .object({
        ...AgentCoreEventThreadIdFields,
        ...AgentCoreEventTurnIdFields,
        type: z.enum(["item_started", "item_completed"]),
        item: z
          .object({
            id: z.string().optional(),
            type: z.string().optional(),
          })
          .passthrough(),
      })
      .passthrough(),
  })
  .passthrough();

const AgentCoreEventExecCommandBeginNotificationSchema = z
  .object({
    ...AgentCoreEventThreadIdFields,
    msg: z
      .object({
        ...AgentCoreEventThreadIdFields,
        type: z.literal("exec_command_begin"),
        call_id: z.string().optional(),
        command: z.unknown().optional(),
        cwd: z.string().optional(),
      })
      .passthrough(),
  })
  .passthrough();

const AgentCoreEventExecCommandEndNotificationSchema = z
  .object({
    ...AgentCoreEventThreadIdFields,
    msg: z
      .object({
        ...AgentCoreEventThreadIdFields,
        type: z.literal("exec_command_end"),
        call_id: z.string().optional(),
        command: z.unknown().optional(),
        cwd: z.string().optional(),
        stdout: z.string().optional(),
        stderr: z.string().optional(),
        aggregated_output: z.string().nullable().optional(),
        aggregatedOutput: z.string().nullable().optional(),
        formatted_output: z.string().optional(),
        exit_code: z.number().nullable().optional(),
        exitCode: z.number().nullable().optional(),
        success: z.boolean().optional(),
      })
      .passthrough(),
  })
  .passthrough();

const AgentCoreEventExecCommandOutputDeltaNotificationSchema = z
  .object({
    ...AgentCoreEventThreadIdFields,
    msg: z
      .object({
        ...AgentCoreEventThreadIdFields,
        type: z.literal("exec_command_output_delta"),
        call_id: z.string().optional(),
        stream: z.string().optional(),
        chunk: z.string().optional(),
        delta: z.string().optional(),
      })
      .passthrough(),
  })
  .passthrough();

const AgentCoreEventTerminalInteractionNotificationSchema = z
  .object({
    ...AgentCoreEventThreadIdFields,
    msg: z
      .object({
        ...AgentCoreEventThreadIdFields,
        type: z.literal("terminal_interaction"),
        call_id: z.string().optional(),
        process_id: z.union([z.string(), z.number()]).optional(),
        stdin: z.string().optional(),
      })
      .passthrough(),
  })
  .passthrough();

const ItemCommandExecutionTerminalInteractionNotificationSchema = z
  .object({
    threadId: z.string().optional(),
    itemId: z.string().optional(),
    processId: z.union([z.string(), z.number()]).optional(),
    stdin: z.string().optional(),
  })
  .passthrough();

const AgentCoreEventPatchApplyBeginNotificationSchema = z
  .object({
    ...AgentCoreEventThreadIdFields,
    msg: z
      .object({
        ...AgentCoreEventThreadIdFields,
        type: z.literal("patch_apply_begin"),
        call_id: z.string().optional(),
        changes: z.unknown().optional(),
      })
      .passthrough(),
  })
  .passthrough();

const AgentCoreEventPatchApplyEndNotificationSchema = z
  .object({
    ...AgentCoreEventThreadIdFields,
    msg: z
      .object({
        ...AgentCoreEventThreadIdFields,
        type: z.literal("patch_apply_end"),
        call_id: z.string().optional(),
        changes: z.unknown().optional(),
        stdout: z.string().optional(),
        stderr: z.string().optional(),
        success: z.boolean().optional(),
      })
      .passthrough(),
  })
  .passthrough();

const ItemFileChangeOutputDeltaNotificationSchema = z
  .object({
    threadId: z.string().optional(),
    itemId: z.string(),
    delta: z.string().optional(),
    chunk: z.string().optional(),
  })
  .passthrough();

const AgentCoreEventTurnDiffNotificationSchema = z
  .object({
    ...AgentCoreEventThreadIdFields,
    msg: z
      .object({
        ...AgentCoreEventThreadIdFields,
        type: z.literal("turn_diff"),
        unified_diff: z.string().optional(),
        diff: z.string().optional(),
      })
      .passthrough(),
  })
  .passthrough();

const AgentCoreEventThreadRolledBackNotificationSchema = z
  .object({
    ...AgentCoreEventThreadIdFields,
    msg: z
      .object({
        ...AgentCoreEventThreadIdFields,
        type: z.literal("thread_rolled_back"),
        num_turns: z.number().int().nonnegative().optional(),
        numTurns: z.number().int().nonnegative().optional(),
      })
      .passthrough(),
  })
  .passthrough();

type ParsedAgentCoreNotification =
  | { kind: "thread_started"; threadId: string }
  | { kind: "turn_started"; turnId: string; threadId: string | null }
  | {
      kind: "turn_completed";
      status: string;
      errorMessage: string | null;
      threadId: string | null;
    }
  | {
      kind: "turn_error";
      message: string;
      details: string | null;
      willRetry: boolean;
      threadId: string | null;
    }
  | { kind: "warning"; message: string; threadId: string | null }
  | {
      kind: "plan_updated";
      plan: Array<{ step: string | null; status: string | null }>;
      threadId: string | null;
    }
  | { kind: "diff_updated"; diff: string; threadId: string | null }
  | { kind: "token_usage_updated"; tokenUsage: unknown; threadId: string | null }
  | { kind: "rate_limits_updated"; rateLimits: unknown; threadId: null }
  | { kind: "agent_message_delta"; itemId: string; delta: string; threadId: string | null }
  | { kind: "reasoning_delta"; itemId: string; delta: string; threadId: string | null }
  | {
      kind: "item_completed";
      source: "item" | "agent_core_event";
      threadId: string | null;
      turnId: string | null;
      item: { id?: string; type?: string; [key: string]: unknown };
    }
  | {
      kind: "item_started";
      source: "item" | "agent_core_event";
      threadId: string | null;
      turnId: string | null;
      item: { id?: string; type?: string; [key: string]: unknown };
    }
  | {
      kind: "exec_command_started";
      callId: string | null;
      command: unknown;
      cwd: string | null;
      threadId: string | null;
    }
  | {
      kind: "exec_command_completed";
      callId: string | null;
      command: unknown;
      cwd: string | null;
      output: string | null;
      exitCode: number | null;
      success: boolean | null;
      stderr: string | null;
      threadId: string | null;
    }
  | {
      kind: "exec_command_output_delta";
      callId: string | null;
      stream: string | null;
      chunk: string | null;
      threadId: string | null;
    }
  | {
      kind: "terminal_interaction";
      source: "item" | "agent_core_event";
      callId: string | null;
      processId: string | null;
      stdin: string | null;
      threadId: string | null;
    }
  | {
      kind: "patch_apply_started";
      callId: string | null;
      changes: unknown;
      threadId: string | null;
    }
  | {
      kind: "patch_apply_completed";
      callId: string | null;
      changes: unknown;
      stdout: string | null;
      stderr: string | null;
      success: boolean | null;
      threadId: string | null;
    }
  | {
      kind: "file_change_output_delta";
      itemId: string;
      delta: string | null;
      threadId: string | null;
    }
  | { kind: "thread_rolled_back"; numTurns: number; threadId: string | null }
  | { kind: "context_compacted"; threadId: string; turnId: string | null }
  | { kind: "invalid_payload"; method: string; params: unknown }
  | { kind: "unknown_method"; method: string; params: unknown };

type AgentCoreDeltaNotification = Extract<
  ParsedAgentCoreNotification,
  {
    kind:
      | "agent_message_delta"
      | "reasoning_delta"
      | "exec_command_output_delta"
      | "file_change_output_delta";
  }
>;

type AgentCoreThreadRoute =
  | { kind: "root" }
  | { kind: "sub_agent"; callId: string }
  | { kind: "pending_sub_agent"; threadId: string };

function getAgentCoreNotificationThreadId(parsed: ParsedAgentCoreNotification): string | null {
  return "threadId" in parsed ? parsed.threadId : null;
}

function isAgentCoreDeltaNotification(
  parsed: ParsedAgentCoreNotification,
): parsed is AgentCoreDeltaNotification {
  return (
    parsed.kind === "agent_message_delta" ||
    parsed.kind === "reasoning_delta" ||
    parsed.kind === "exec_command_output_delta" ||
    parsed.kind === "file_change_output_delta"
  );
}

const AgentCoreMcpStartupStatusSchema = z.object({
  name: z.string(),
  threadId: z.string().nullish(),
  status: z.enum(["starting", "ready", "failed", "cancelled"]),
  error: z.string().nullish(),
  failureReason: z.string().nullish(),
});

function summarizeAgentCoreMcpStartupError(
  error: string | null | undefined,
  failureReason: string | null | undefined,
): string {
  if (failureReason === "reauthenticationRequired") {
    return "Reauthentication required";
  }
  // Agent Core includes the remote response body in this error. Keep only the HTTP status.
  const httpStatus = error?.match(/\bunexpected server response: HTTP ([45]\d{2}):/)?.[1];
  if (httpStatus) {
    return `HTTP ${httpStatus}`;
  }
  if (error?.includes("handshaking with MCP server failed")) {
    return "MCP handshake failed";
  }
  return "Startup error details omitted";
}

const AgentCoreNotificationSchema = z.union([
  z
    .object({ method: z.literal("thread/started"), params: ThreadStartedNotificationSchema })
    .transform(
      ({ params }): ParsedAgentCoreNotification => ({
        kind: "thread_started",
        threadId: params.thread.id,
      }),
    ),
  z.object({ method: z.literal("thread/started"), params: z.unknown() }).transform(
    ({ method, params }): ParsedAgentCoreNotification => ({
      kind: "invalid_payload",
      method,
      params,
    }),
  ),
  z.object({ method: z.literal("turn/started"), params: TurnStartedNotificationSchema }).transform(
    ({ params }): ParsedAgentCoreNotification => ({
      kind: "turn_started",
      turnId: params.turn.id,
      threadId: params.threadId ?? null,
    }),
  ),
  z.object({ method: z.literal("turn/started"), params: z.unknown() }).transform(
    ({ method, params }): ParsedAgentCoreNotification => ({
      kind: "invalid_payload",
      method,
      params,
    }),
  ),
  z
    .object({ method: z.literal("turn/completed"), params: TurnCompletedNotificationSchema })
    .transform(
      ({ params }): ParsedAgentCoreNotification => ({
        kind: "turn_completed",
        status: params.turn.status,
        errorMessage: params.turn.error?.message ?? null,
        threadId: params.threadId ?? null,
      }),
    ),
  z.object({ method: z.literal("turn/completed"), params: z.unknown() }).transform(
    ({ method, params }): ParsedAgentCoreNotification => ({
      kind: "invalid_payload",
      method,
      params,
    }),
  ),
  z.object({ method: z.literal("error"), params: TurnErrorNotificationSchema }).transform(
    ({ params }): ParsedAgentCoreNotification => ({
      kind: "turn_error",
      message: params.error.message,
      details: params.error.additionalDetails ?? null,
      willRetry: params.willRetry,
      threadId: params.threadId ?? null,
    }),
  ),
  z.object({ method: z.literal("error"), params: z.unknown() }).transform(
    ({ method, params }): ParsedAgentCoreNotification => ({
      kind: "invalid_payload",
      method,
      params,
    }),
  ),
  z.object({ method: z.literal("warning"), params: WarningNotificationSchema }).transform(
    ({ params }): ParsedAgentCoreNotification => ({
      kind: "warning",
      message: params.message,
      threadId: params.threadId ?? null,
    }),
  ),
  z.object({ method: z.literal("warning"), params: z.unknown() }).transform(
    ({ method, params }): ParsedAgentCoreNotification => ({
      kind: "invalid_payload",
      method,
      params,
    }),
  ),
  z
    .object({ method: z.literal("turn/plan/updated"), params: TurnPlanUpdatedNotificationSchema })
    .transform(
      ({ params }): ParsedAgentCoreNotification => ({
        kind: "plan_updated",
        plan: params.plan.map((entry) => ({
          step: entry.step ?? null,
          status: entry.status ?? null,
        })),
        threadId: params.threadId ?? null,
      }),
    ),
  z.object({ method: z.literal("turn/plan/updated"), params: z.unknown() }).transform(
    ({ method, params }): ParsedAgentCoreNotification => ({
      kind: "invalid_payload",
      method,
      params,
    }),
  ),
  z
    .object({ method: z.literal("turn/diff/updated"), params: TurnDiffUpdatedNotificationSchema })
    .transform(
      ({ params }): ParsedAgentCoreNotification => ({
        kind: "diff_updated",
        diff: params.diff,
        threadId: params.threadId ?? null,
      }),
    ),
  z.object({ method: z.literal("turn/diff/updated"), params: z.unknown() }).transform(
    ({ method, params }): ParsedAgentCoreNotification => ({
      kind: "invalid_payload",
      method,
      params,
    }),
  ),
  z
    .object({
      method: z.literal("thread/tokenUsage/updated"),
      params: ThreadTokenUsageUpdatedNotificationSchema,
    })
    .transform(
      ({ params }): ParsedAgentCoreNotification => ({
        kind: "token_usage_updated",
        tokenUsage: params.tokenUsage,
        threadId: params.threadId ?? null,
      }),
    ),
  z.object({ method: z.literal("thread/tokenUsage/updated"), params: z.unknown() }).transform(
    ({ method, params }): ParsedAgentCoreNotification => ({
      kind: "invalid_payload",
      method,
      params,
    }),
  ),
  z
    .object({ method: z.literal("thread/compacted"), params: ContextCompactedNotificationSchema })
    .transform(
      ({ params }): ParsedAgentCoreNotification => ({
        kind: "context_compacted",
        threadId: params.threadId,
        turnId: params.turnId ?? null,
      }),
    ),
  z.object({ method: z.literal("thread/compacted"), params: z.unknown() }).transform(
    ({ method, params }): ParsedAgentCoreNotification => ({
      kind: "invalid_payload",
      method,
      params,
    }),
  ),
  z
    .object({
      method: z.literal("item/agentMessage/delta"),
      params: ItemTextDeltaNotificationSchema,
    })
    .transform(
      ({ params }): ParsedAgentCoreNotification => ({
        kind: "agent_message_delta",
        itemId: params.itemId,
        delta: params.delta,
        threadId: params.threadId ?? null,
      }),
    ),
  z.object({ method: z.literal("item/agentMessage/delta"), params: z.unknown() }).transform(
    ({ method, params }): ParsedAgentCoreNotification => ({
      kind: "invalid_payload",
      method,
      params,
    }),
  ),
  z
    .object({
      method: z.literal("item/reasoning/summaryTextDelta"),
      params: ItemTextDeltaNotificationSchema,
    })
    .transform(
      ({ params }): ParsedAgentCoreNotification => ({
        kind: "reasoning_delta",
        itemId: params.itemId,
        delta: params.delta,
        threadId: params.threadId ?? null,
      }),
    ),
  z.object({ method: z.literal("item/reasoning/summaryTextDelta"), params: z.unknown() }).transform(
    ({ method, params }): ParsedAgentCoreNotification => ({
      kind: "invalid_payload",
      method,
      params,
    }),
  ),
  z
    .object({ method: z.literal("item/completed"), params: ItemLifecycleNotificationSchema })
    .transform(
      ({ params }): ParsedAgentCoreNotification => ({
        kind: "item_completed",
        source: "item",
        threadId: params.threadId ?? null,
        turnId: params.turnId ?? null,
        item: params.item,
      }),
    ),
  z.object({ method: z.literal("item/completed"), params: z.unknown() }).transform(
    ({ method, params }): ParsedAgentCoreNotification => ({
      kind: "invalid_payload",
      method,
      params,
    }),
  ),
  z
    .object({ method: z.literal("item/started"), params: ItemLifecycleNotificationSchema })
    .transform(
      ({ params }): ParsedAgentCoreNotification => ({
        kind: "item_started",
        source: "item",
        threadId: params.threadId ?? null,
        turnId: params.turnId ?? null,
        item: params.item,
      }),
    ),
  z.object({ method: z.literal("item/started"), params: z.unknown() }).transform(
    ({ method, params }): ParsedAgentCoreNotification => ({
      kind: "invalid_payload",
      method,
      params,
    }),
  ),
  z
    .object({
      method: z.literal("codex/event/item_started"),
      params: AgentCoreEventItemLifecycleNotificationSchema,
    })
    .transform(
      ({ params }): ParsedAgentCoreNotification => ({
        kind: "item_started",
        source: "agent_core_event",
        threadId: getAgentCoreEventThreadId(params),
        turnId: getAgentCoreEventTurnId(params),
        item: params.msg.item,
      }),
    ),
  z.object({ method: z.literal("codex/event/item_started"), params: z.unknown() }).transform(
    ({ method, params }): ParsedAgentCoreNotification => ({
      kind: "invalid_payload",
      method,
      params,
    }),
  ),
  z
    .object({
      method: z.literal("codex/event/item_completed"),
      params: AgentCoreEventItemLifecycleNotificationSchema,
    })
    .transform(
      ({ params }): ParsedAgentCoreNotification => ({
        kind: "item_completed",
        source: "agent_core_event",
        threadId: getAgentCoreEventThreadId(params),
        turnId: getAgentCoreEventTurnId(params),
        item: params.msg.item,
      }),
    ),
  z.object({ method: z.literal("codex/event/item_completed"), params: z.unknown() }).transform(
    ({ method, params }): ParsedAgentCoreNotification => ({
      kind: "invalid_payload",
      method,
      params,
    }),
  ),
  z
    .object({
      method: z.literal("codex/event/exec_command_begin"),
      params: AgentCoreEventExecCommandBeginNotificationSchema,
    })
    .transform(
      ({ params }): ParsedAgentCoreNotification => ({
        kind: "exec_command_started",
        callId: params.msg.call_id ?? null,
        command: params.msg.command ?? null,
        cwd: params.msg.cwd ?? null,
        threadId: getAgentCoreEventThreadId(params),
      }),
    ),
  z.object({ method: z.literal("codex/event/exec_command_begin"), params: z.unknown() }).transform(
    ({ method, params }): ParsedAgentCoreNotification => ({
      kind: "invalid_payload",
      method,
      params,
    }),
  ),
  z
    .object({
      method: z.literal("codex/event/exec_command_end"),
      params: AgentCoreEventExecCommandEndNotificationSchema,
    })
    .transform(
      ({ params }): ParsedAgentCoreNotification => ({
        kind: "exec_command_completed",
        callId: params.msg.call_id ?? null,
        command: params.msg.command ?? null,
        cwd: params.msg.cwd ?? null,
        output:
          params.msg.aggregated_output ??
          params.msg.aggregatedOutput ??
          params.msg.formatted_output ??
          params.msg.stdout ??
          null,
        exitCode: params.msg.exit_code ?? params.msg.exitCode ?? null,
        success: params.msg.success ?? null,
        stderr: params.msg.stderr ?? null,
        threadId: getAgentCoreEventThreadId(params),
      }),
    ),
  z.object({ method: z.literal("codex/event/exec_command_end"), params: z.unknown() }).transform(
    ({ method, params }): ParsedAgentCoreNotification => ({
      kind: "invalid_payload",
      method,
      params,
    }),
  ),
  z
    .object({
      method: z.literal("codex/event/exec_command_output_delta"),
      params: AgentCoreEventExecCommandOutputDeltaNotificationSchema,
    })
    .transform(
      ({ params }): ParsedAgentCoreNotification => ({
        kind: "exec_command_output_delta",
        callId: params.msg.call_id ?? null,
        stream: params.msg.stream ?? null,
        chunk: params.msg.chunk ?? params.msg.delta ?? null,
        threadId: getAgentCoreEventThreadId(params),
      }),
    ),
  z
    .object({
      method: z.literal("codex/event/exec_command_output_delta"),
      params: z.unknown(),
    })
    .transform(
      ({ method, params }): ParsedAgentCoreNotification => ({
        kind: "invalid_payload",
        method,
        params,
      }),
    ),
  z
    .object({
      method: z.literal("codex/event/terminal_interaction"),
      params: AgentCoreEventTerminalInteractionNotificationSchema,
    })
    .transform(
      ({ params }): ParsedAgentCoreNotification => ({
        kind: "terminal_interaction",
        source: "agent_core_event",
        callId: params.msg.call_id ?? null,
        processId:
          typeof params.msg.process_id === "number"
            ? String(params.msg.process_id)
            : (params.msg.process_id ?? null),
        stdin: params.msg.stdin ?? null,
        threadId: getAgentCoreEventThreadId(params),
      }),
    ),
  z
    .object({ method: z.literal("codex/event/terminal_interaction"), params: z.unknown() })
    .transform(
      ({ method, params }): ParsedAgentCoreNotification => ({
        kind: "invalid_payload",
        method,
        params,
      }),
    ),
  z
    .object({
      method: z.literal("item/commandExecution/terminalInteraction"),
      params: ItemCommandExecutionTerminalInteractionNotificationSchema,
    })
    .transform(
      ({ params }): ParsedAgentCoreNotification => ({
        kind: "terminal_interaction",
        source: "item",
        callId: params.itemId ?? null,
        processId:
          typeof params.processId === "number"
            ? String(params.processId)
            : (params.processId ?? null),
        stdin: params.stdin ?? null,
        threadId: params.threadId ?? null,
      }),
    ),
  z
    .object({
      method: z.literal("item/commandExecution/terminalInteraction"),
      params: z.unknown(),
    })
    .transform(
      ({ method, params }): ParsedAgentCoreNotification => ({
        kind: "invalid_payload",
        method,
        params,
      }),
    ),
  z
    .object({
      method: z.literal("codex/event/patch_apply_begin"),
      params: AgentCoreEventPatchApplyBeginNotificationSchema,
    })
    .transform(
      ({ params }): ParsedAgentCoreNotification => ({
        kind: "patch_apply_started",
        callId: params.msg.call_id ?? null,
        changes: params.msg.changes ?? null,
        threadId: getAgentCoreEventThreadId(params),
      }),
    ),
  z.object({ method: z.literal("codex/event/patch_apply_begin"), params: z.unknown() }).transform(
    ({ method, params }): ParsedAgentCoreNotification => ({
      kind: "invalid_payload",
      method,
      params,
    }),
  ),
  z
    .object({
      method: z.literal("codex/event/patch_apply_end"),
      params: AgentCoreEventPatchApplyEndNotificationSchema,
    })
    .transform(
      ({ params }): ParsedAgentCoreNotification => ({
        kind: "patch_apply_completed",
        callId: params.msg.call_id ?? null,
        changes: params.msg.changes ?? null,
        stdout: params.msg.stdout ?? null,
        stderr: params.msg.stderr ?? null,
        success: params.msg.success ?? null,
        threadId: getAgentCoreEventThreadId(params),
      }),
    ),
  z.object({ method: z.literal("codex/event/patch_apply_end"), params: z.unknown() }).transform(
    ({ method, params }): ParsedAgentCoreNotification => ({
      kind: "invalid_payload",
      method,
      params,
    }),
  ),
  z
    .object({
      method: z.literal("item/fileChange/outputDelta"),
      params: ItemFileChangeOutputDeltaNotificationSchema,
    })
    .transform(
      ({ params }): ParsedAgentCoreNotification => ({
        kind: "file_change_output_delta",
        itemId: params.itemId,
        delta: params.delta ?? params.chunk ?? null,
        threadId: params.threadId ?? null,
      }),
    ),
  z.object({ method: z.literal("item/fileChange/outputDelta"), params: z.unknown() }).transform(
    ({ method, params }): ParsedAgentCoreNotification => ({
      kind: "invalid_payload",
      method,
      params,
    }),
  ),
  z
    .object({
      method: z.literal("codex/event/turn_diff"),
      params: AgentCoreEventTurnDiffNotificationSchema,
    })
    .transform(
      ({ params }): ParsedAgentCoreNotification => ({
        kind: "diff_updated",
        diff: params.msg.unified_diff ?? params.msg.diff ?? "",
        threadId: getAgentCoreEventThreadId(params),
      }),
    ),
  z.object({ method: z.literal("codex/event/turn_diff"), params: z.unknown() }).transform(
    ({ method, params }): ParsedAgentCoreNotification => ({
      kind: "invalid_payload",
      method,
      params,
    }),
  ),
  z
    .object({
      method: z.literal("codex/event/turn_aborted"),
      params: AgentCoreEventTurnAbortedNotificationSchema,
    })
    .transform(
      ({ params }): ParsedAgentCoreNotification => ({
        kind: "turn_completed",
        status: "interrupted",
        errorMessage: null,
        threadId: getAgentCoreEventThreadId(params),
      }),
    ),
  z.object({ method: z.literal("codex/event/turn_aborted"), params: z.unknown() }).transform(
    ({ method, params }): ParsedAgentCoreNotification => ({
      kind: "invalid_payload",
      method,
      params,
    }),
  ),
  z
    .object({
      method: z.literal("codex/event/task_complete"),
      params: AgentCoreEventTaskCompleteNotificationSchema,
    })
    .transform(
      ({ params }): ParsedAgentCoreNotification => ({
        kind: "turn_completed",
        status: "completed",
        errorMessage: null,
        threadId: getAgentCoreEventThreadId(params),
      }),
    ),
  z.object({ method: z.literal("codex/event/task_complete"), params: z.unknown() }).transform(
    ({ method, params }): ParsedAgentCoreNotification => ({
      kind: "invalid_payload",
      method,
      params,
    }),
  ),
  z
    .object({
      method: z.literal("codex/event/thread_rolled_back"),
      params: AgentCoreEventThreadRolledBackNotificationSchema,
    })
    .transform(
      ({ params }): ParsedAgentCoreNotification => ({
        kind: "thread_rolled_back",
        numTurns: params.msg.num_turns ?? params.msg.numTurns ?? 0,
        threadId: getAgentCoreEventThreadId(params),
      }),
    ),
  z.object({ method: z.literal("codex/event/thread_rolled_back"), params: z.unknown() }).transform(
    ({ method, params }): ParsedAgentCoreNotification => ({
      kind: "invalid_payload",
      method,
      params,
    }),
  ),
  z
    .object({
      method: z.literal("account/rateLimits/updated"),
      params: z.object({ rateLimits: z.unknown() }).passthrough(),
    })
    .transform(
      ({ params }): ParsedAgentCoreNotification => ({
        kind: "rate_limits_updated",
        rateLimits: params.rateLimits,
        threadId: null,
      }),
    ),
  z.object({ method: z.literal("account/rateLimits/updated"), params: z.unknown() }).transform(
    ({ method, params }): ParsedAgentCoreNotification => ({
      kind: "invalid_payload",
      method,
      params,
    }),
  ),
  z.object({ method: z.string(), params: z.unknown() }).transform(
    ({ method, params }): ParsedAgentCoreNotification => ({
      kind: "unknown_method",
      method,
      params,
    }),
  ),
]);

async function readAgentCoreConfiguredDefaults(
  client: AgentCoreAppServerClient,
  logger: Logger,
): Promise<AgentCoreConfiguredDefaults> {
  let savedConfigDefaults: AgentCoreConfiguredDefaults = {};
  try {
    const response = toObjectRecord(await client.request("getUserSavedConfig", {}));
    const config = toObjectRecord(response?.config);
    const modelValue = typeof config?.model === "string" ? config.model : undefined;
    const thinkingOptionValue =
      typeof config?.modelReasoningEffort === "string" ? config.modelReasoningEffort : null;
    savedConfigDefaults = {
      model: normalizeAgentCoreModelId(modelValue),
      thinkingOptionId: normalizeAgentCoreThinkingOptionId(thinkingOptionValue),
    };
  } catch (error) {
    logger.debug({ error }, "Failed to read Agent Core saved config defaults");
  }

  if (savedConfigDefaults.model && savedConfigDefaults.thinkingOptionId) {
    return savedConfigDefaults;
  }

  let configReadDefaults: AgentCoreConfiguredDefaults = {};
  try {
    const response = toObjectRecord(await client.request("config/read", {}));
    const config = toObjectRecord(response?.config);
    const modelValue = typeof config?.model === "string" ? config.model : undefined;
    const thinkingOptionValue =
      typeof config?.model_reasoning_effort === "string" ? config.model_reasoning_effort : null;
    configReadDefaults = {
      model: normalizeAgentCoreModelId(modelValue),
      thinkingOptionId: normalizeAgentCoreThinkingOptionId(thinkingOptionValue),
    };
  } catch (error) {
    logger.debug({ error }, "Failed to read Agent Core config defaults");
  }

  return mergeAgentCoreConfiguredDefaults(savedConfigDefaults, configReadDefaults);
}

function enabledAgentCoreSkills(
  entries: unknown[],
): Array<{ name: string; description: string; path: string }> {
  const skillsByName = new Map<string, { name: string; description: string; path: string }>();
  for (const entry of entries) {
    const skillRecord = toObjectRecord(entry);
    if (
      !skillRecord ||
      skillRecord.enabled === false ||
      typeof skillRecord.name !== "string" ||
      typeof skillRecord.path !== "string" ||
      skillsByName.has(skillRecord.name)
    ) {
      continue;
    }
    skillsByName.set(skillRecord.name, {
      name: skillRecord.name,
      description: resolveSkillDescription(skillRecord),
      path: skillRecord.path,
    });
  }
  return Array.from(skillsByName.values());
}

interface AgentCoreTextElement {
  byteRange: {
    start: number;
    end: number;
  };
  placeholder: string | null;
}

type AgentCoreAppServerUserInput =
  | {
      type: "text";
      text: string;
      text_elements: AgentCoreTextElement[];
    }
  | {
      type: "localImage";
      path: string;
    }
  | AgentCoreSkillPromptBlock;

export async function agentCoreAppServerTurnInputFromPrompt(
  prompt: AgentCorePromptInput,
  logger: Logger,
): Promise<AgentCoreAppServerUserInput[]> {
  if (typeof prompt === "string") {
    return [toAgentCoreTextInput(prompt)];
  }

  const output: AgentCoreAppServerUserInput[] = [];
  let previousTextBlock = false;
  for (const block of prompt) {
    if (block.type === "text") {
      output.push(toAgentCoreTextInput(block.text));
      previousTextBlock = block.text.length > 0;
      continue;
    }
    if (block.type === "skill") {
      output.push(block);
      previousTextBlock = false;
      continue;
    }
    if (block.type === "image") {
      try {
        const filePath = (
          await materializeProviderImage({
            data: block.data,
            mimeType: block.mimeType,
          })
        ).path;
        output.push({ type: "localImage", path: filePath });
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        logger.warn({ message }, "Failed to write Agent Core image attachment");
        output.push({
          ...toAgentCoreTextInput(`User attached image (failed to write temp file): ${message}`),
        });
      }
      previousTextBlock = false;
      continue;
    }
    const attachmentText = renderPromptAttachmentAsText(block);
    output.push(toAgentCoreTextInput(previousTextBlock ? `\n\n${attachmentText}` : attachmentText));
    previousTextBlock = true;
  }
  return output;
}

function toAgentCoreTextInput(
  text: string,
): Extract<AgentCoreAppServerUserInput, { type: "text" }> {
  return {
    type: "text",
    text,
    text_elements: [],
  };
}

export function buildAgentCoreAppServerEnv(
  runtimeSettings?: ProviderRuntimeSettings,
  launchEnv?: Record<string, string>,
) {
  const env = createProviderEnv({
    runtimeSettings,
    overlays: [launchEnv],
  });
  // Keep the packaged runtime isolated from the user's CLI settings.
  delete env.CODEX_HOME;
  env.EDA_AGENT_CORE_HOME = resolveAgentCoreHomeDir(env);
  return env;
}

function agentCoreStartupStateDirKey(environment: NodeJS.ProcessEnv): string {
  return resolveAgentCoreHomeDir(environment);
}

function buildAgentCoreAppServerInitializeParams(): {
  clientInfo: { name: string; title: string; version: string };
  capabilities: { experimentalApi: true; mcpServerOpenaiFormElicitation: true };
} {
  return {
    clientInfo: AGENT_CORE_NON_ORIGINATING_APP_SERVER_CLIENT_INFO,
    capabilities: {
      experimentalApi: true,
      mcpServerOpenaiFormElicitation: true,
    },
  };
}

interface AgentCoreCustomProviderConfig {
  model_provider: string;
  model_providers: Record<string, Record<string, unknown>>;
}

const AGENT_CORE_NATIVE_MODEL_PROVIDER_IDS = new Set([
  "openai",
  "ollama",
  "lmstudio",
  "amazon-bedrock",
  "amazon-bedrock-runtime",
  "gcp",
]);

export function buildAgentCoreCustomProviderConfig(
  _runtimeSettings: ProviderRuntimeSettings | undefined,
  customProvider: AgentCoreAgentDeps["customProvider"],
): AgentCoreCustomProviderConfig | null {
  const source = customProvider?.modelSource;
  if (customProvider?.extends !== AGENT_CORE_PROVIDER || !source) {
    return null;
  }
  const providerConfig: Record<string, unknown> = {
    name: customProvider.label,
    base_url: normalizeAgentCoreProviderBaseUrl(source.baseUrl),
    env_key: source.envKey,
    wire_api: source.wireApi,
    requires_openai_auth: false,
  };
  if (source.contextWindow !== undefined) {
    providerConfig.custom_context_window = source.contextWindow;
  }
  if (source.maxOutputTokens !== undefined) {
    providerConfig.max_output_tokens = source.maxOutputTokens;
  }
  if (source.temperature !== undefined) {
    providerConfig.temperature = source.temperature;
  }
  if (source.topP !== undefined) {
    providerConfig.top_p = source.topP;
  }
  const providerKey = `eda:${source.modelProviderId}`;
  const modelProviders: AgentCoreCustomProviderConfig["model_providers"] = {
    [providerKey]: providerConfig,
  };
  if (!AGENT_CORE_NATIVE_MODEL_PROVIDER_IDS.has(source.modelProviderId)) {
    // Keep older threads importable when their custom source used the unqualified ID.
    modelProviders[source.modelProviderId] = providerConfig;
  }
  return {
    model_provider: providerKey,
    model_providers: modelProviders,
  };
}

function normalizeAgentCoreProviderBaseUrl(baseUrl: string): string {
  const url = new URL(baseUrl);
  const pathname = url.pathname.replace(/\/+$/, "");
  if (!/(?:^|\/)v1$/i.test(pathname)) {
    url.pathname = `${pathname}/v1`;
  } else {
    url.pathname = pathname;
  }
  return url.toString().replace(/\/$/, "");
}

interface AgentCoreSubAgentCallState {
  callId: string;
  toolCall: ToolCallTimelineItem;
  parentCallId: string | null;
  parentSubagentId: string | null;
  activityItemIds: Set<string>;
  pendingCommandOutputDeltas: Map<string, string[]>;
  pendingFileChangeOutputDeltas: Map<string, string[]>;
  childThreadIds: Set<string>;
}

function resolveAgentCoreParentSubagentId(
  parentCallId: string | null,
  emittingThreadId: string | null,
): string | null {
  return parentCallId ? emittingThreadId : null;
}

interface AgentCorePendingPermissionHandler {
  resolve: (value: unknown) => void;
  kind: "command" | "file" | "question" | "mcp_elicitation" | "plan";
  questions?: AgentCoreQuestionPrompt[];
  plan?: { text: string; turnId: string | undefined };
}

interface ConsumedRootCompaction {
  itemId?: string;
}

export class AgentCoreAgentSession implements AgentSession {
  readonly provider = AGENT_CORE_PROVIDER;
  readonly capabilities = AGENT_CORE_APP_SERVER_CAPABILITIES;
  readonly persistenceUpdatedOnResume = true;

  private readonly logger: Logger;
  private readonly config: AgentSessionConfig;
  private readonly instructionSnapshot: AgentCoreInstructionSnapshot;
  private supportsInstructionSnapshots = false;
  private readonly asyncQuestions: AgentCoreAsyncQuestions;
  private readonly agentCoreHome: string;
  private currentMode: string;
  private hasWorkflowModeOverride: boolean;
  private providerOptions: AgentCoreProviderOptions;
  private resolvedWorkspaceWrite: NonNullable<
    AgentCoreProviderOptions["sandbox_workspace_write"]
  > | null = null;
  private configuredDeveloperInstructions: string | undefined;
  private resolvedSandboxPolicy: Record<string, unknown> | null = null;
  private currentThreadId: string | null = null;
  // Agent Core writes a new thread's rollout at its first turn. Until then the thread exists only
  // in this app-server, so no other app-server can resume it and it is not reported.
  private savedThreadId: string | null = null;
  private acceptedTurnId: string | null = null;
  private currentTurnId: string | null = null;
  private pendingForegroundTurnIdentification: {
    foregroundTurnId: string;
    promise: Promise<string | null>;
    resolve: (turnId: string | null) => void;
  } | null = null;
  private pendingForegroundStart: {
    promise: Promise<void>;
    resolve: () => void;
    cancelRequested: boolean;
  } | null = null;
  private client: AgentCoreAppServerClient | null = null;
  private readonly background = new AgentCoreBackgroundInventory((event) => this.emitEvent(event));
  private threadRollbackAvailable = true;
  private readonly subscribers = new Set<(event: AgentStreamEvent) => void>();
  private startupEvents: AgentStreamEvent[] | null = null;
  /** How the opened session differs from the options it was given; reported at first subscribe. */
  openOptionsPatch: Record<string, unknown> = {};
  private readonly turnNamespace = randomUUID();
  private nextTurnOrdinal = 0;
  private activeForegroundTurnId: string | null = null;
  private activeClientMessageId: string | null = null;
  private cachedRuntimeInfo: AgentRuntimeInfo | null = null;
  /** The tier the options ask for; `serviceTier` is what the current model can honor. */
  private requestedServiceTier: string | null = null;
  private speedModels: AgentCoreModel[] = [];
  private supportsUnadvertisedFlex = false;
  private planModeEnabled = false;
  // History read by rewind or an archived resume, held until streamHistory consumes it.
  private stagedHistory: AgentCoreThreadHistory | null = null;
  // Collects provider subagent events emitted while a thread history read rebuilds routes.
  private historySubagentEvents: AgentStreamEvent[] | null = null;
  // A resumed thread's earlier turns and sub-agents are known only after reading its history.
  private historyIndexed = true;
  private pendingPermissions = new Map<string, AgentPermissionRequest>();
  private mcpElicitationPermissionIds = new Map<number, string>();
  private pendingPermissionHandlers = new Map<string, AgentCorePendingPermissionHandler>();
  private resolvedPermissionRequests = new Set<string>();
  // Denial reasons by Agent Core item id, held until Agent Core settles the item.
  private deniedItemErrors = new Map<string, { message: string }>();
  private pendingAgentMessages = new Map<string, string>();
  private pendingReasoning = new Map<string, string[]>();
  private pendingCommandOutputDeltas = new Map<string, string[]>();
  private pendingFileChangeOutputDeltas = new Map<string, string[]>();
  private pendingToolCallDetails = new Map<string, ToolCallTimelineItem["detail"]>();
  private pendingAssistantMessageBoundary = false;
  // The root turn's model-stream reconnect run that has not yet resumed or ended.
  private activeStreamRetry: AgentCoreStreamRetry | null = null;
  private readonly shownWarningMessages = new Set<string>();
  private terminalCommandByProcessId = new Map<string, string>();
  // The root thread's still-running command process ids, keyed by the native turn that
  // started them. Agent Core's `thread/backgroundTerminals/list` carries no turn, so
  // `item/started` is the only record of which turn owns a process.
  private terminalProcessIdsByTurnId = new Map<
    string,
    { processIds: Set<string>; terminatedProcessIds: Set<string>; interruptAccepted: boolean }
  >();
  private activeInterrupt: Promise<void> | null = null;
  private activeForceInterrupt: Promise<void> | null = null;
  private resolveForegroundSettlement: (() => void) | null = null;
  private connectAbort: AbortController | null = null;
  private interruptedTurnCleanup: Promise<void> | null = null;
  private pendingUnlabeledTerminalInteractions = new Map<
    string,
    Array<{ callId: string; stdin: string | null }>
  >();
  private nextTerminalInteractionOrdinal = 0;
  private emittedTerminalInteractionKeys = new Set<string>();
  // Shell calls can outlive the foreground turn that started them.
  private readonly runningShellTurnIds = new Map<string, string>();
  private emittedExecCommandStartedCallIds = new Set<string>();
  private emittedExecCommandCompletedCallIds = new Set<string>();
  private emittedItemStartedIds = new Set<string>();
  private emittedItemCompletedIds = new Set<string>();
  private emittedProviderSubagentUserMessageKeys = new Set<string>();
  private subAgentCallsByCallId = new Map<string, AgentCoreSubAgentCallState>();
  private subAgentCallIdByChildThreadId = new Map<string, string>();
  private pendingSubAgentNotificationsByThreadId = new Map<string, ParsedAgentCoreNotification[]>();
  private warnedUnknownNotificationMethods = new Set<string>();
  private warnedInvalidNotificationPayloads = new Set<string>();
  private warnedIncompleteEditToolCallIds = new Set<string>();
  private latestUsage: AgentUsage | undefined;
  private latestPlanResult: { callId: string; text: string; turnId: string | null } | null = null;
  private readonly userMessageTurnIndexes = new Map<string, number>();
  private readonly userMessageTurnIds: string[] = [];
  private readonly userMessageProviderTurnIds = new Map<string, string>();
  private pendingManualCompactionStarts = 0;
  private compactionTriggerByItemId = new Map<string, "auto" | "manual">();
  private pendingRootCompactionItemIds = new Set<string>();
  private pendingAnonymousRootCompactions = 0;
  // Child threads with a compaction shown as loading. Some Agent Core builds settle it only through
  // `thread/compacted` or the end of the child's turn.
  private pendingChildCompactionThreadIds = new Set<string>();
  // Agent Core can report one completed compaction through both channels:
  // `thread/compacted` and a completed `contextCompaction` item.
  private unpairedCompactionNotificationCompletions = 0;
  private unpairedCompactionItemCompletions = 0;
  private connectionState: "disconnected" | "history-ready" | "connected" = "disconnected";
  private connectionPromise: Promise<void> | null = null;
  private readonly startupAbort = new AbortController();
  private closed = false;
  private collaborationModes: Array<{
    name: string;
    mode?: string | null;
    model?: string | null;
    reasoning_effort?: string | null;
    developer_instructions?: string | null;
  }> = [];
  private restoredCollaborationMode: {
    name: string;
    mode: string;
    model: string;
    reasoning_effort: string | null;
    developer_instructions?: never;
  } | null = null;
  private resolvedCollaborationMode: {
    mode: string;
    settings: Record<string, unknown>;
    name: string;
  } | null = null;
  private cachedSkills: Array<{ name: string; description: string; path: string }> | null = null;
  private pendingLiteralFollowUpPrompt: string | null = null;

  private readonly usageSessionKey = randomUUID();
  private readonly harnessEnvironment: Record<string, string>;
  private readImportedSettings: boolean;

  usageSession() {
    if (this.closed) return null;
    return {
      provider: AGENT_CORE_PROVIDER,
      model: this.config.model,
      env: this.harnessEnvironment,
      launch: buildProviderUsageLaunch(
        AGENT_CORE_PROVIDER,
        this.deps.runtimeSettings,
        this.harnessEnvironment,
      ),
      sessionKey: this.usageSessionKey,
    };
  }

  constructor(
    config: AgentSessionConfig,
    private readonly resumeHandle: { sessionId: string; metadata?: Record<string, unknown> } | null,
    logger: Logger,
    private readonly spawnAppServer: () => Promise<ChildProcessWithoutNullStreams>,
    private readonly deps: AgentCoreAgentDeps = {},
    private readonly ephemeral: boolean = false,
    private readonly goalsEnabled: boolean = false,
    private readonly autoReviewEnabled: boolean = false,
    private readonly agentId?: string,
    private readonly initialResumePurpose: "interactive" | "history" = "interactive",
    importOptions?: { readImportedSettings: boolean },
  ) {
    this.readImportedSettings = importOptions?.readImportedSettings ?? false;
    this.logger = logger.child({
      module: "agent",
      provider: AGENT_CORE_PROVIDER,
      agentId: this.agentId,
    });
    if (config.modeId !== undefined) {
      validateAgentCoreMode(config.modeId);
    }
    this.hasWorkflowModeOverride = config.modeId !== undefined;
    this.currentMode = config.modeId ?? DEFAULT_AGENT_CORE_MODE_ID;
    this.providerOptions =
      validateProviderOptions(
        AGENT_CORE_PROVIDER,
        AgentCoreProviderOptionsSchema,
        config.providerOptions,
      ) ?? {};
    this.config = config;
    this.instructionSnapshot = new AgentCoreInstructionSnapshot(
      composeAgentSystemPrompt(config),
      resumeHandle?.metadata?.paseoInstructionReceipt,
    );
    this.harnessEnvironment = deps.environment ?? buildAgentCoreAppServerEnv();
    this.asyncQuestions = new AgentCoreAsyncQuestions(resumeHandle?.metadata?.asyncQuestions);
    this.agentCoreHome = deps.agentCoreHome ?? resolveAgentCoreHomeDir(process.env);
    this.config.thinkingOptionId = normalizeAgentCoreThinkingOptionId(this.config.thinkingOptionId);
    this.requestedServiceTier = readAgentCoreServiceTier(this.providerOptions);
    this.planModeEnabled = this.providerOptions.plan_mode === true;

    if (this.resumeHandle?.sessionId) {
      this.currentThreadId = this.resumeHandle.sessionId;
      this.savedThreadId = this.resumeHandle.sessionId;
      this.historyIndexed = false;
      // Resuming can start a goal before the caller receives the session.
      if (this.initialResumePurpose === "interactive") this.startupEvents = [];
    }
  }

  get id(): string | null {
    return this.currentThreadId;
  }

  get controls(): AgentOptionControl[] {
    return buildAgentCoreControls({
      serviceTiers: this.offeredServiceTiers(),
      planModeAvailable: this.hasPlanCollaborationMode(),
    });
  }

  async connect(): Promise<void> {
    // A replacement process must not inherit the previous process's queued events.
    if (this.connectionState === "disconnected") await this.pendingNotifications;
    if (this.closed) {
      throw this.createClosedError();
    }
    if (this.connectionState !== "disconnected") return;
    if (this.connectionPromise) {
      await this.connectionPromise;
      if (this.closed) {
        throw this.createClosedError();
      }
      return;
    }

    const connectionPromise = this.establishConnection();
    this.connectionPromise = connectionPromise;
    try {
      await connectionPromise;
    } finally {
      if (this.connectionPromise === connectionPromise) {
        this.connectionPromise = null;
      }
    }
    if (this.closed) {
      throw this.createClosedError();
    }
  }

  private async establishConnection(): Promise<void> {
    if (this.initialResumePurpose === "history") {
      this.stagedHistory = await this.readArchivedHistory();
      this.connectionState = "history-ready";
      return;
    }
    const connectAbort = new AbortController();
    const onStartupAbort = () => connectAbort.abort(this.startupAbort.signal.reason);
    if (this.startupAbort.signal.aborted) {
      connectAbort.abort(this.startupAbort.signal.reason);
    } else {
      this.startupAbort.signal.addEventListener("abort", onStartupAbort, { once: true });
    }
    this.connectAbort = connectAbort;
    let startedConnection: { client: AgentCoreAppServerClient; initialized: unknown };
    try {
      startedConnection = await agentCoreAppServerStartup.start({
        stateDirKey: agentCoreStartupStateDirKey(this.harnessEnvironment),
        spawn: this.spawnAppServer,
        createClient: (child) =>
          new AgentCoreAppServerClient(child, this.logger, () => this.traceContext(), {
            ownsProcessGroup: ownedProcessGroupChildren.has(child),
          }),
        initializeParams: buildAgentCoreAppServerInitializeParams(),
        logger: this.logger,
        signal: connectAbort.signal,
      });
    } finally {
      if (this.connectAbort === connectAbort) this.connectAbort = null;
      this.startupAbort.signal.removeEventListener("abort", onStartupAbort);
    }
    const { client, initialized } = startedConnection;
    if (this.closed) {
      await client.dispose();
      throw this.createClosedError();
    }
    this.client = client;
    // Resume can emit autonomous commands before connection setup finishes. Their
    // ownership must live for the whole connection, including startup notifications.
    this.background.start({ client, thread: null });
    client.setUnexpectedTerminationHandler((error) => {
      this.pendingNotifications = this.queueUnexpectedTermination(client, error);
    });
    client.setNotificationHandler((method, params) => this.handleNotification(method, params));
    this.registerRequestHandlers();

    try {
      const userAgent = toObjectRecord(initialized)?.userAgent;
      this.threadRollbackAvailable = agentCoreServerHasThreadRollback(userAgent);
      this.supportsUnadvertisedFlex =
        typeof userAgent === "string" &&
        agentCoreVersionAtLeast(userAgent, AGENT_CORE_UNADVERTISED_FLEX_MIN_VERSION);
      this.supportsInstructionSnapshots = await this.resolveInstructionSnapshotSupport(
        client,
        userAgent,
      );
      if (
        !this.currentThreadId &&
        this.config.pluginAppendSystemPrompt?.length &&
        !this.supportsInstructionSnapshots
      ) {
        throw new Error(
          "Update Agent Core to 0.121.0 or newer to apply agent instruction updates.",
        );
      }

      this.speedModels =
        AgentCoreModelListResponseSchema.parse(await client.request("model/list", {})).data ?? [];
      if (!this.readImportedSettings) this.normalizeSpeed();
      await this.loadResolvedConfig();
      await this.loadCollaborationModes();
      await this.loadSkills();

      if (this.currentThreadId) {
        await this.ensureThreadLoaded();
        await this.applyDefaultModelAndThinking();
        if (this.readImportedSettings) {
          this.normalizeSpeed();
          this.readImportedSettings = false;
        }
      }

      if (this.closed) {
        throw this.createClosedError();
      }
      this.connectionState = "connected";
      this.background.changed(this.currentThreadId);
    } catch (error) {
      try {
        if (this.client === client) {
          await this.disposeClient();
        } else {
          await client.dispose();
        }
      } catch (disposeError) {
        this.logger.warn(
          { err: disposeError, connectError: error },
          "Failed to dispose Agent Core app-server client after connection failure",
        );
      }
      throw error;
    }
  }

  private async loadResolvedConfig(): Promise<void> {
    if (!this.client) return;
    try {
      const response = toObjectRecord(
        await this.client.request("config/read", { cwd: this.config.cwd ?? null }),
      );
      const config = toObjectRecord(response?.config);
      this.resolvedWorkspaceWrite = readSandboxWorkspaceWrite(config?.sandbox_workspace_write);
      this.configuredDeveloperInstructions =
        typeof config?.developer_instructions === "string"
          ? config.developer_instructions
          : undefined;
    } catch (error) {
      this.logger.debug({ error }, "Failed to read resolved Agent Core config");
    }
  }

  /**
   * Agent Core uses a thread's developerInstructions in place of the developer_instructions in its
   * config, so Paseo's instructions carry the configured ones ahead of them.
   */
  private threadDeveloperInstructions(): string | undefined {
    const paseoInstructions = composeAgentSystemPrompt(this.config);
    if (!paseoInstructions) return undefined;
    return composeSystemPromptParts(this.configuredDeveloperInstructions, paseoInstructions);
  }

  private rememberResolvedSandboxPolicy(response: unknown): void {
    const sandbox = toObjectRecord(toObjectRecord(response)?.sandbox);
    this.resolvedSandboxPolicy = sandbox ?? null;
    if (sandbox?.type !== "workspaceWrite") return;
    this.resolvedWorkspaceWrite = readSandboxWorkspaceWrite(sandbox);
  }

  private createClosedError(): Error {
    return new Error("Agent Core app-server session is closed");
  }

  private traceContext(): AgentCoreAppServerTraceContext {
    return {
      agentId: this.agentId,
      sessionId: this.currentThreadId ?? undefined,
      turnId: this.activeForegroundTurnId ?? undefined,
    };
  }

  private async queueUnexpectedTermination(
    client: AgentCoreAppServerClient,
    error: Error,
  ): Promise<void> {
    if (!this.resolveForegroundSettlement) this.connectionState = "disconnected";
    this.background.stop();
    // Finish notifications already received from this process before ending
    // their turn, so queued retry notices cannot reopen a failed retry row.
    await this.pendingNotifications;
    await this.finishUnexpectedTermination(client, error);
  }

  private async finishUnexpectedTermination(
    client: AgentCoreAppServerClient,
    error: Error,
  ): Promise<void> {
    if (this.closed || this.client !== client) return;
    const settlingInterrupt =
      this.resolveForegroundSettlement !== null &&
      (this.activeForegroundTurnId !== null || this.currentTurnId !== null);
    try {
      await client.dispose();
    } catch (disposeError) {
      if (!this.closed && this.client === client) this.connectionState = "connected";
      this.logger.warn({ err: disposeError }, "Could not confirm Agent Core app-server exit");
      return;
    }
    if (this.closed || this.client !== client) return;
    if (settlingInterrupt) {
      this.retireDisconnectedClientState();
      this.settleInterruptedTurn();
      return;
    }
    this.handleUnexpectedTermination(error);
  }

  private retireDisconnectedClientState(): void {
    this.client = null;
    this.connectionState = "disconnected";
    this.background.stop();
    this.runningShellTurnIds.clear();
    this.terminalProcessIdsByTurnId.clear();
    this.currentThreadId = this.savedCurrentThreadId();
  }

  private handleUnexpectedTermination(error: Error): void {
    this.connectionState = "disconnected";
    this.background.stop();
    this.runningShellTurnIds.clear();
    const hasActiveRootTurn = this.activeForegroundTurnId !== null || this.currentTurnId !== null;
    this.clearPendingPermissions({ preservePlanApprovals: !hasActiveRootTurn });
    if (hasActiveRootTurn) {
      this.settleStreamRetry({ status: "failed", error: error.message });
      this.emitEvent({
        type: "turn_failed",
        provider: AGENT_CORE_PROVIDER,
        error: error.message,
      });
    }
    this.activeForegroundTurnId = null;
    this.activeClientMessageId = null;
    this.acceptedTurnId = null;
    this.currentTurnId = null;
    this.pendingForegroundTurnIdentification?.resolve(null);
    this.pendingForegroundTurnIdentification = null;
  }

  private async loadCollaborationModes(): Promise<void> {
    if (!this.client) return;
    try {
      const response = toObjectRecord(await this.client.request("collaborationMode/list", {}));
      const data = Array.isArray(response?.data) ? response.data : [];
      this.collaborationModes = data.map((entry) => {
        const record = toObjectRecord(entry);
        return {
          name: typeof record?.name === "string" ? record.name : "",
          mode: typeof record?.mode === "string" ? record.mode : null,
          model: typeof record?.model === "string" ? record.model : null,
          reasoning_effort:
            typeof record?.reasoning_effort === "string" ? record.reasoning_effort : null,
          developer_instructions:
            typeof record?.developer_instructions === "string"
              ? record.developer_instructions
              : null,
        };
      });
    } catch (error) {
      this.logger.trace(
        {
          agentId: this.agentId,
          provider: AGENT_CORE_PROVIDER,
          sessionId: this.currentThreadId,
          turnId: this.activeForegroundTurnId ?? undefined,
          error,
        },
        "provider.agent_core.metadata.collaboration_modes_failed",
      );
      this.collaborationModes = [];
    }
    this.refreshResolvedCollaborationMode();
  }

  private async loadSkills(): Promise<void> {
    if (!this.client) return;
    try {
      const response = toObjectRecord(
        await this.client.request("skills/list", {
          cwds: [this.config.cwd],
        }),
      );
      const entries = Array.isArray(response?.data) ? response.data : [];
      const allSkills: unknown[] = [];
      for (const entry of entries) {
        const entryRecord = toObjectRecord(entry);
        const list = Array.isArray(entryRecord?.skills) ? entryRecord.skills : [];
        allSkills.push(...list);
      }
      this.cachedSkills = enabledAgentCoreSkills(allSkills);
    } catch (error) {
      this.logger.trace(
        {
          agentId: this.agentId,
          provider: AGENT_CORE_PROVIDER,
          sessionId: this.currentThreadId,
          turnId: this.activeForegroundTurnId ?? undefined,
          error,
        },
        "provider.agent_core.metadata.skills_failed",
      );
      this.cachedSkills = null;
    }
  }

  private findCollaborationMode(target: "code" | "plan"): {
    name: string;
    mode?: string | null;
    model?: string | null;
    reasoning_effort?: string | null;
    developer_instructions?: string | null;
  } | null {
    if (this.collaborationModes.length === 0) return null;
    const findByName = (predicate: (name: string) => boolean) =>
      this.collaborationModes.find((entry) => predicate(entry.name.toLowerCase()));

    if (target === "plan") {
      return findByName((name) => name.includes("plan") || name.includes("read")) ?? null;
    }

    return (
      findByName((name) => name.includes("auto") || name.includes("code")) ??
      this.collaborationModes.find((entry) => {
        const name = entry.name.toLowerCase();
        return !name.includes("plan") && !name.includes("read");
      }) ??
      this.collaborationModes[0] ??
      null
    );
  }

  private hasPlanCollaborationMode(): boolean {
    return this.findCollaborationMode("plan") !== null;
  }

  private resolveCollaborationMode(): {
    mode: string;
    settings: Record<string, unknown>;
    name: string;
  } | null {
    const match =
      this.findCollaborationMode(this.planModeEnabled ? "plan" : "code") ??
      this.restoredCollaborationMode;
    if (!match) return null;

    const settings: Record<string, unknown> = {};
    if (match.model) settings.model = match.model;
    if (match.reasoning_effort) settings.reasoning_effort = match.reasoning_effort;
    // Agent Core applies thread instructions separately. Null asks it to supply the
    // built-in collaboration mode instructions instead of replacing them.
    settings.developer_instructions = match.developer_instructions ?? null;
    if (this.config.model) settings.model = this.config.model;
    const thinkingOptionId = normalizeAgentCoreThinkingOptionId(this.config.thinkingOptionId);
    if (thinkingOptionId) settings.reasoning_effort = thinkingOptionId;
    return { mode: match.mode ?? "code", settings, name: match.name };
  }

  private refreshResolvedCollaborationMode(): void {
    this.resolvedCollaborationMode = this.resolveCollaborationMode();
  }

  /**
   * The speeds this session offers: Flex, which Agent Core accepts whatever the model advertises, plus
   * the tiers the catalog advertises for the selected model. The Speed control and the checks
   * below all read this, so what the control offers is what the session will run.
   */
  private offeredServiceTiers(): AgentCoreServiceTier[] {
    const selectedModel = this.config.model
      ? this.speedModels.find(
          (model) => model.id === this.config.model || model.model === this.config.model,
        )
      : (this.speedModels.find((model) => model.isDefault) ?? this.speedModels[0]);
    return agentCoreSpeedTiers(selectedModel?.serviceTiers ?? [], this.supportsUnadvertisedFlex);
  }

  /**
   * A saved `service_tier: "fast"` runs as the model's Fast tier, and a tier the opening model
   * lacks runs as Normal; the session says so in `openOptionsPatch`, so the options and the
   * control agree (as when the model is switched later).
   */
  private normalizeSpeed(): void {
    const requested = this.requestedServiceTier;
    const resolved = this.resolveServiceTier(requested);
    if (requested === resolved) return;
    const runs = resolved ?? "default";
    this.providerOptions = { ...this.providerOptions, service_tier: runs };
    this.requestedServiceTier = runs;
    this.openOptionsPatch = { ...this.openOptionsPatch, service_tier: runs };
  }

  private get serviceTier(): string | null {
    return this.resolveServiceTier(this.requestedServiceTier);
  }

  private resolveServiceTier(requested: string | null): string | null {
    if (requested === "default") return requested;
    // Flex needs catalog support or a Agent Core version that can send it without a catalog entry.
    if (this.speedModels.length === 0 && requested !== "flex") return requested;
    const tiers = this.offeredServiceTiers();
    // `fast` names whichever tier the model calls Fast.
    if (requested === "fast" && !tiers.some((tier) => tier.id === "fast")) {
      return tiers.find((tier) => tier.name.toLowerCase() === "fast")?.id ?? null;
    }
    return tiers.some((tier) => tier.id === requested) ? requested : null;
  }

  private rememberPlanResult(item: ToolCallTimelineItem): void {
    if (item.detail.type !== "plan") {
      return;
    }

    this.latestPlanResult = {
      callId: item.callId,
      text: item.detail.text,
      turnId: this.currentTurnId,
    };
  }

  private emitSyntheticPlanApprovalRequest(planText: string): void {
    this.dismissPendingPlanApprovals("Superseded by a newer plan");

    const requestId = `permission-${randomUUID()}`;
    const request: AgentPermissionRequest = {
      id: requestId,
      provider: AGENT_CORE_PROVIDER,
      name: "CodexPlanApproval",
      kind: "plan",
      title: "Plan",
      description: "Review the proposed plan before implementation starts.",
      input: { plan: planText },
      actions: buildPlanPermissionActions(),
      metadata: {
        planText,
        source: "agent_core_plan_approval",
      },
    };

    this.pendingPermissions.set(requestId, request);
    this.pendingPermissionHandlers.set(requestId, {
      resolve: () => undefined,
      kind: "plan",
      plan: { text: planText, turnId: this.activeForegroundTurnId ?? undefined },
    });
    // Reserve the proposal's place before a later prompt can resolve it.
    this.emitEvent({
      type: "timeline",
      provider: AGENT_CORE_PROVIDER,
      item: {
        type: "tool_call",
        callId: requestId,
        name: "plan_approval",
        status: "running",
        error: null,
        detail: { type: "plan", text: planText },
      },
    });
    this.emitEvent({ type: "permission_requested", provider: AGENT_CORE_PROVIDER, request });
  }

  /**
   * Prepare the session for plan implementation by disabling plan mode
   * and returning the implementation prompt. The caller is responsible for
   * starting the turn through the normal streamAgent path.
   */
  private preparePlanImplementation(params: { planText?: unknown }): string {
    const planText =
      typeof params.planText === "string" ? normalizePlanMarkdown(params.planText) : "";

    this.setPlanMode(false);
    // The user left plan mode; their options follow so controls and reopened sessions agree.
    this.emitEvent({
      type: "options_changed",
      provider: AGENT_CORE_PROVIDER,
      patch: { plan_mode: false },
    });

    return buildAgentCorePlanImplementationPrompt(planText);
  }

  private registerRequestHandlers(): void {
    if (!this.client) return;

    this.client.setRequestHandler("item/commandExecution/requestApproval", (params) =>
      this.handleCommandApprovalRequest(params),
    );
    this.client.setRequestHandler("item/fileChange/requestApproval", (params) =>
      this.handleFileChangeApprovalRequest(params),
    );
    this.client.setRequestHandler("item/tool/requestUserInput", (params) =>
      this.handleToolApprovalRequest(params),
    );
    this.client.setRequestHandler("mcpServer/elicitation/request", (params, requestId) =>
      this.handleMcpElicitationRequest(params, requestId),
    );
    // Keep the legacy method name for older Agent Core builds.
    this.client.setRequestHandler("tool/requestUserInput", (params) =>
      this.handleToolApprovalRequest(params),
    );
  }

  private async readArchivedHistory(): Promise<AgentCoreThreadHistory> {
    const { client } = await agentCoreAppServerStartup.start({
      stateDirKey: agentCoreStartupStateDirKey(this.harnessEnvironment),
      spawn: this.spawnAppServer,
      createClient: (child) =>
        new AgentCoreAppServerClient(child, this.logger, () => this.traceContext()),
      initializeParams: buildAgentCoreAppServerInitializeParams(),
      logger: this.logger,
      signal: this.startupAbort.signal,
    });
    try {
      return await this.readThreadHistory(client);
    } finally {
      await client.dispose();
    }
  }

  // Reads the thread and its sub-agent threads, rebuilding the turn index and
  // sub-agent routes. The caller owns the returned history; nothing retains it.
  private async readThreadHistory(
    client: AgentCoreAppServerClientLike | null,
  ): Promise<AgentCoreThreadHistory> {
    const threadId = this.savedCurrentThreadId();
    if (!client || !threadId) {
      return { timeline: [], providerSubagentEvents: [] };
    }
    const { timeline, subAgentRoutes } = await loadAgentCoreThreadHistoryTimeline({
      client,
      threadId,
      cwd: this.config.cwd ?? null,
    });
    this.subAgentCallsByCallId.clear();
    this.subAgentCallIdByChildThreadId.clear();
    this.pendingSubAgentNotificationsByThreadId.clear();
    const providerSubagentEvents: AgentStreamEvent[] = [];
    this.historySubagentEvents = providerSubagentEvents;
    try {
      await this.loadPersistedSubAgentHistories(client, subAgentRoutes);
    } finally {
      this.historySubagentEvents = null;
    }
    this.resetAgentCoreUserMessageTurns();
    for (const entry of timeline) {
      if (entry.item.type === "tool_call" && entry.item.name === "request_user_input_async") {
        entry.item = this.asyncQuestions.timeline(entry.item.callId) ?? entry.item;
      }
      if (entry.item.type === "user_message") {
        this.rememberAgentCoreUserMessageTurn(entry.item.messageId, entry.providerTurnId);
      }
    }
    this.historyIndexed = true;
    return { timeline, providerSubagentEvents };
  }

  // Turns and rewind route by the thread's earlier turns and sub-agents. A resumed
  // session whose projection Paseo already holds reads them here and drops the rest.
  private async ensureHistoryIndexed(): Promise<void> {
    if (this.historyIndexed) return;
    await this.readThreadHistory(this.client);
  }

  private async loadPersistedSubAgentHistories(
    client: AgentCoreAppServerClientLike,
    rootRoutes: readonly PersistedSubAgentRoute[],
  ): Promise<void> {
    const queue = rootRoutes.map((route) => ({
      route,
      parentCallId: null as string | null,
      parentSubagentId: null as string | null,
    }));
    const visitedThreadIds = new Set(this.currentThreadId ? [this.currentThreadId] : []);
    const replayed: {
      route: PersistedSubAgentRoute;
      state: AgentCoreSubAgentCallState;
      timeline: readonly PersistedTimelineEntry[];
    }[] = [];
    while (queue.length > 0 && visitedThreadIds.size < 100) {
      const next = queue.shift();
      if (!next || visitedThreadIds.has(next.route.childThreadId)) {
        continue;
      }
      visitedThreadIds.add(next.route.childThreadId);
      const toolCall = next.route.entry.item;
      if (toolCall.type !== "tool_call") continue;
      this.registerSubAgentToolCall({
        timelineItem: toolCall,
        rawItem: { agentThreadId: next.route.childThreadId },
        childThreadIds: [next.route.childThreadId],
        parentCallId: next.parentCallId,
        parentSubagentId: next.parentSubagentId,
        deferUpsert: true,
      });
      const state = this.subAgentCallsByCallId.get(toolCall.callId);
      if (!state?.childThreadIds.has(next.route.childThreadId)) continue;
      let timeline: readonly PersistedTimelineEntry[] = [];
      try {
        const childHistory = await loadAgentCoreThreadHistoryTimeline({
          client,
          threadId: next.route.childThreadId,
          cwd: this.config.cwd ?? null,
          readLatestTurn:
            next.route.legacyCollaboration && !isTerminalSubAgentStatus(toolCall.status),
        });
        if (next.route.legacyCollaboration) {
          restoreCollabAgentCallFromChildHistory(state, toolCall, childHistory.status);
        }
        timeline = childHistory.timeline;
        for (const route of childHistory.subAgentRoutes) {
          queue.push({
            route,
            parentCallId: toolCall.callId,
            parentSubagentId: next.route.childThreadId,
          });
        }
      } catch (error) {
        this.logger.trace(
          { err: error, childThreadId: next.route.childThreadId },
          "Failed to load persisted Agent Core child history",
        );
      }
      replayed.push({ route: next.route, state, timeline });
    }
    // Settle nested cards before emitting the parent timelines that contain them.
    for (const { route, state } of replayed) {
      if (route.legacyCollaboration) route.entry.item = state.toolCall;
    }
    for (const { route, state, timeline } of replayed) {
      this.emitProviderSubagentUpsert(route.childThreadId, state, state.toolCall.status);
      for (const entry of timeline) {
        this.emitProviderSubagentTimeline(route.childThreadId, entry.item, entry.timestamp);
      }
    }
  }

  private async ensureThreadLoaded(): Promise<void> {
    if (!this.client || !this.currentThreadId) return;
    // Paseo reads history only when it replays it; the resume response needs no turns.
    const params: Record<string, unknown> = {
      threadId: this.currentThreadId,
      cwd: this.config.cwd ?? null,
      excludeTurns: true,
    };
    const developerInstructions = this.threadDeveloperInstructions();
    if (developerInstructions) {
      params.developerInstructions = developerInstructions;
    }
    const agentCoreConfig = this.buildAgentCoreInnerConfig();
    if (agentCoreConfig) {
      params.config = agentCoreConfig;
    }
    try {
      const loaded = toObjectRecord(await this.client.request("thread/loaded/list", {}));
      const ids = Array.isArray(loaded?.data) ? loaded.data : [];
      if (!ids.includes(this.currentThreadId)) {
        const customConfig = this.deps.customProviderConfig;
        if (customConfig && agentCoreConfig) {
          const metadata = toObjectRecord(
            await this.client.request("thread/read", {
              threadId: this.currentThreadId,
              includeTurns: false,
            }),
          );
          const savedProvider = toObjectRecord(metadata?.thread)?.modelProvider;
          // Use the thread's provider when it belongs to this custom provider.
          // Keep the explicit selection for other threads so Agent Core can reject a mismatch.
          const provider =
            typeof savedProvider === "string" &&
            Object.hasOwn(customConfig.model_providers, savedProvider)
              ? savedProvider
              : customConfig.model_provider;
          params.modelProvider = provider;
          agentCoreConfig.model_provider = provider;
        }
        const response = await this.client.request("thread/resume", params);
        this.rememberResolvedSandboxPolicy(response);
        this.rememberRestoredCollaborationMode(response);
        this.applyImportedThreadSettings(response);
      }
    } catch (error) {
      const threadId = this.currentThreadId;
      const message = error instanceof Error ? error.message : String(error);
      if (isArchivedAgentCoreThreadResumeError(error, threadId)) {
        try {
          await this.client.request("thread/unarchive", { threadId });
        } catch (unarchiveError) {
          if (!isAgentCoreAlreadyUnarchivedError(unarchiveError, threadId)) {
            throw unarchiveError;
          }
        }
        const response = await this.client.request("thread/resume", params);
        this.rememberResolvedSandboxPolicy(response);
        this.rememberRestoredCollaborationMode(response);
        this.applyImportedThreadSettings(response);
        this.logger.info(
          { threadId },
          "Unarchived Agent Core thread to restore active Paseo agent",
        );
      } else {
        this.logger.warn({ error, threadId }, "Failed to resume persisted Agent Core thread");
        throw new Error(`Failed to resume AgentCore thread ${threadId}: ${message}`, {
          cause: error,
        });
      }
    }
    await this.instructionSnapshot.apply(
      this.currentThreadId,
      this.client.request.bind(this.client),
      this.supportsInstructionSnapshots,
    );
  }

  private rememberRestoredCollaborationMode(response: unknown): void {
    const mode = toObjectRecord(toObjectRecord(response)?.collaborationMode);
    const settings = toObjectRecord(mode?.settings);
    if (typeof mode?.mode !== "string" || typeof settings?.model !== "string") return;
    // The resumed mode can contain instructions from a previous launch. Keep its
    // identity and model, and let Agent Core restore the built-in mode instructions.
    this.restoredCollaborationMode = {
      name: mode.mode,
      mode: mode.mode,
      model: settings.model,
      reasoning_effort:
        typeof settings.reasoning_effort === "string" ? settings.reasoning_effort : null,
    };
    this.refreshResolvedCollaborationMode();
  }

  private applyImportedThreadSettings(response: unknown): void {
    if (!this.readImportedSettings) return;

    const thread = toObjectRecord(response);
    if (!this.config.model && typeof thread?.model === "string" && thread.model) {
      this.config.model = thread.model;
    }
    if (typeof thread?.reasoningEffort === "string") {
      this.config.thinkingOptionId ??= normalizeAgentCoreThinkingOptionId(thread.reasoningEffort);
    }

    const mode = this.restoredCollaborationMode?.mode;
    if (mode === "plan" || mode === "default") {
      const planMode = mode === "plan";
      this.providerOptions = { ...this.providerOptions, plan_mode: planMode };
      this.openOptionsPatch = { ...this.openOptionsPatch, plan_mode: planMode };
      this.setPlanMode(planMode);
    }
  }

  private parseSlashCommandInput(text: string): { commandName: string; args?: string } | null {
    const trimmed = text.trim();
    if (!trimmed.startsWith("/") || trimmed.length <= 1) {
      return null;
    }
    const withoutPrefix = trimmed.slice(1);
    const firstWhitespaceIdx = withoutPrefix.search(/\s/);
    const commandName =
      firstWhitespaceIdx === -1 ? withoutPrefix : withoutPrefix.slice(0, firstWhitespaceIdx);
    if (!commandName || commandName.includes("/")) {
      return null;
    }
    const rawArgs =
      firstWhitespaceIdx === -1 ? "" : withoutPrefix.slice(firstWhitespaceIdx + 1).trim();
    return rawArgs.length > 0 ? { commandName, args: rawArgs } : { commandName };
  }

  private async resolveSlashCommandInvocation(
    prompt: AgentPromptInput,
  ): Promise<{ commandName: string; args?: string } | null> {
    if (this.deps.resolveSlashCommandInvocation) {
      return this.deps.resolveSlashCommandInvocation(prompt);
    }
    if (typeof prompt !== "string") {
      return null;
    }
    const parsed = this.parseSlashCommandInput(prompt);
    if (!parsed || !parsed.commandName.startsWith("prompts:")) {
      return null;
    }
    try {
      const prompts = await listAgentCoreCustomPrompts(this.agentCoreHome);
      return prompts.some((command) => command.name === parsed.commandName) ? parsed : null;
    } catch (error) {
      this.logger.warn(
        { err: error, commandName: parsed.commandName },
        "Failed to resolve slash command; falling back to plain prompt input",
      );
      return null;
    }
  }

  private async buildCommandPromptInput(
    commandName: string,
    args?: string,
  ): Promise<AgentCorePromptInput> {
    const promptName = commandName.slice("prompts:".length);
    const promptPath = path.join(this.agentCoreHome, "prompts", `${promptName}.md`);
    const raw = await fs.readFile(promptPath, "utf8");
    const parsed = parseFrontMatter(raw);
    const resolvedArgs = args ? await this.resolveMentionedSkills(args) : null;
    const expandedArgs =
      resolvedArgs && resolvedArgs.skills.length > 0 && Array.isArray(resolvedArgs.prompt)
        ? (resolvedArgs.prompt.find((block) => block.type === "text")?.text ?? args)
        : args;
    const expandedBody = expandAgentCoreCustomPrompt(parsed.body, expandedArgs);
    if (!resolvedArgs || resolvedArgs.skills.length === 0) {
      return expandedBody;
    }
    return [...resolvedArgs.skills, { type: "text", text: expandedBody }];
  }

  private async resolveMentionedSkills(
    prompt: AgentPromptInput,
  ): Promise<ResolvedAgentCoreSkillMentions> {
    if (!hasAgentCoreSkillMentionCandidate(prompt)) {
      return { skills: [], prompt };
    }
    await this.loadSkills();
    return resolveAgentCoreSkillMentions(prompt, this.cachedSkills ?? []);
  }

  private async buildTurnStartParams(
    prompt: AgentCorePromptInput,
    options?: AgentRunOptions,
  ): Promise<{
    params: Record<string, unknown>;
    thinkingOptionId?: string;
    approvalPolicy?: string;
    sandboxPolicyType?: string;
    hasOutputSchema: boolean;
    hasDeveloperInstructions: boolean;
    hasAgentCoreConfig: boolean;
  }> {
    const input = await this.buildUserInput(prompt);
    const preset = MODE_PRESETS[this.currentMode] ?? MODE_PRESETS[DEFAULT_AGENT_CORE_MODE_ID];
    const params: Record<string, unknown> = {
      threadId: this.currentThreadId,
      input,
    };
    const { approvalPolicy, sandboxPolicyType } = this.applyTurnWorkflowPolicy(params, preset);

    if (this.config.model) {
      params.model = this.config.model;
    }
    const thinkingOptionId = normalizeAgentCoreThinkingOptionId(this.config.thinkingOptionId);
    if (thinkingOptionId) {
      params.effort = thinkingOptionId;
    }
    params.serviceTier = this.serviceTier ?? "default";
    if (this.resolvedCollaborationMode) {
      const { mode, settings } = this.resolvedCollaborationMode;
      // Agent Core requires a model in collaboration settings even after the preference is cleared.
      const model = settings.model ?? (await this.resolveModelAndThinking()).model;
      params.collaborationMode = { mode, settings: { ...settings, model } };
    }
    if (this.config.cwd) {
      params.cwd = this.config.cwd;
    }
    if (options?.outputSchema) {
      params.outputSchema = normalizeAgentCoreOutputSchema(options.outputSchema);
    }
    const developerInstructions = composeAgentSystemPrompt(this.config);
    const agentCoreConfig = this.buildAgentCoreInnerConfig();
    if (agentCoreConfig) {
      params.config = agentCoreConfig;
    }

    return {
      params,
      thinkingOptionId,
      approvalPolicy,
      sandboxPolicyType,
      hasOutputSchema: Boolean(options?.outputSchema),
      hasDeveloperInstructions: Boolean(developerInstructions),
      hasAgentCoreConfig: Boolean(agentCoreConfig),
    };
  }

  private applyTurnWorkflowPolicy(
    params: Record<string, unknown>,
    preset: AgentCoreModePreset,
  ): { approvalPolicy?: string; sandboxPolicyType?: string } {
    const approvalPolicy = this.hasWorkflowModeOverride ? preset.approvalPolicy : undefined;
    const sandboxPolicyType =
      this.providerOptions.sandbox_mode ??
      (this.hasWorkflowModeOverride ? preset.sandbox : undefined);
    if (approvalPolicy && this.providerOptions.approval_policy === undefined) {
      params.approvalPolicy = approvalPolicy;
    }
    if (sandboxPolicyType) {
      const nativeType = toAgentCoreSandboxPolicyType(sandboxPolicyType);
      const workspaceWrite = {
        ...this.resolvedWorkspaceWrite,
        ...this.providerOptions.sandbox_workspace_write,
      };
      params.sandboxPolicy =
        this.resolvedSandboxPolicy?.type === nativeType
          ? this.resolvedSandboxPolicy
          : toSandboxPolicy(sandboxPolicyType, workspaceWrite);
    }
    if (this.hasWorkflowModeOverride) {
      params.approvalsReviewer = preset.approvalsReviewer;
    }
    return { approvalPolicy, sandboxPolicyType };
  }

  private logTurnStartSummary({
    turnId,
    thinkingOptionId,
    approvalPolicy,
    sandboxPolicyType,
    hasOutputSchema,
    hasDeveloperInstructions,
    hasAgentCoreConfig,
  }: {
    turnId: string;
    thinkingOptionId?: string;
    approvalPolicy?: string;
    sandboxPolicyType?: string;
    hasOutputSchema: boolean;
    hasDeveloperInstructions: boolean;
    hasAgentCoreConfig: boolean;
  }): void {
    this.logger.info(
      {
        turnId,
        threadId: this.currentThreadId,
        model: this.config.model ?? null,
        modeId: this.currentMode ?? null,
        effort: thinkingOptionId ?? null,
        serviceTier: this.serviceTier,
        cwd: this.config.cwd ?? null,
        approvalPolicy: approvalPolicy ?? null,
        sandboxPolicyType: sandboxPolicyType ?? null,
        hasCollaborationMode: Boolean(this.resolvedCollaborationMode),
        hasOutputSchema,
        hasDeveloperInstructions,
        hasAgentCoreConfig,
      },
      "Starting Agent Core app-server turn",
    );
  }

  async run(prompt: AgentPromptInput, options?: AgentRunOptions): Promise<AgentRunResult> {
    let currentAssistantMessageId: string | null = null;
    let currentAssistantMessageHasBoundary = false;
    let hasAssistantMessage = false;
    return runProviderTurn({
      prompt,
      runOptions: options,
      startTurn: (p, o) => this.startTurn(p, o),
      subscribe: (callback) => this.subscribe(callback),
      getSessionId: async () => (await this.getRuntimeInfo()).sessionId ?? "",
      reduceFinalText: ({ current, item }) => {
        if (item.type === "assistant_message") {
          const hasPreviousAssistantMessage = hasAssistantMessage;
          hasAssistantMessage = true;
          const isNewMessage =
            item.messageId === undefined || item.messageId !== currentAssistantMessageId;
          if (isNewMessage) {
            currentAssistantMessageId = item.messageId ?? null;
            currentAssistantMessageHasBoundary =
              hasPreviousAssistantMessage &&
              item.text.startsWith(ASSISTANT_MESSAGE_BOUNDARY_MARKDOWN);
          }
          const finalTextItem = currentAssistantMessageHasBoundary
            ? {
                ...item,
                text: item.text.startsWith(ASSISTANT_MESSAGE_BOUNDARY_MARKDOWN)
                  ? item.text.slice(ASSISTANT_MESSAGE_BOUNDARY_MARKDOWN.length)
                  : item.text,
              }
            : item;
          return isNewMessage
            ? finalTextItem.text
            : appendOrReplaceGrowingAssistantMessage({ current, item: finalTextItem });
        }
        if (item.type === "tool_call" && item.detail.type === "plan") {
          currentAssistantMessageId = null;
          currentAssistantMessageHasBoundary = false;
          return item.detail.text;
        }
        return current;
      },
    });
  }

  async startTurn(
    prompt: AgentPromptInput,
    options?: AgentRunOptions,
  ): Promise<{ turnId: string }> {
    if (this.activeForegroundTurnId || this.pendingForegroundStart) {
      throw new Error("A foreground turn is already active");
    }

    let resolveStart!: () => void;
    const pendingStart = {
      promise: new Promise<void>((resolve) => {
        resolveStart = resolve;
      }),
      resolve: () => resolveStart(),
      cancelRequested: false,
    };
    this.pendingForegroundStart = pendingStart;

    this.dismissPendingPlanApprovals("Dismissed by a new prompt");

    try {
      await this.pendingNotifications;
      await this.connect();
      if (!this.client) {
        throw new Error("Agent Core client not initialized");
      }

      const isLiteralFollowUp =
        typeof prompt === "string" &&
        this.pendingLiteralFollowUpPrompt !== null &&
        prompt === this.pendingLiteralFollowUpPrompt;
      this.pendingLiteralFollowUpPrompt = null;

      let effectivePrompt: AgentCorePromptInput = prompt;
      if (!isLiteralFollowUp) {
        const slashCommand = await this.resolveSlashCommandInvocation(prompt);
        effectivePrompt = slashCommand
          ? await this.buildCommandPromptInput(slashCommand.commandName, slashCommand.args)
          : (await this.resolveMentionedSkills(prompt)).prompt;
      }

      if (this.currentThreadId) {
        await this.ensureThreadLoaded();
        await this.ensureHistoryIndexed();
      } else {
        await this.ensureThread();
      }

      const turnStart = await this.buildTurnStartParams(effectivePrompt, options);
      const turnId = this.createTurnId();
      this.activeForegroundTurnId = turnId;
      this.activeClientMessageId = options?.clientMessageId ?? null;
      this.acceptedTurnId = null;
      this.currentTurnId = null;
      this.pendingForegroundTurnIdentification?.resolve(null);
      let resolveTurnIdentification!: (identifiedTurnId: string | null) => void;
      const turnIdentification = new Promise<string | null>((resolvePromise) => {
        resolveTurnIdentification = resolvePromise;
      });
      this.pendingForegroundTurnIdentification = {
        foregroundTurnId: turnId,
        promise: turnIdentification,
        resolve: resolveTurnIdentification,
      };

      this.logTurnStartSummary({
        turnId,
        thinkingOptionId: turnStart.thinkingOptionId,
        approvalPolicy: turnStart.approvalPolicy,
        sandboxPolicyType: turnStart.sandboxPolicyType,
        hasOutputSchema: turnStart.hasOutputSchema,
        hasDeveloperInstructions: turnStart.hasDeveloperInstructions,
        hasAgentCoreConfig: turnStart.hasAgentCoreConfig,
      });
      // The interrupted turn's commands end before this turn begins, so none of them
      // outlives it into the new turn.
      await this.waitForInterruptedTurnCleanup();
      if (pendingStart.cancelRequested) {
        throw new AgentTurnStartCanceledError();
      }
      const turnStartResponse = await this.client.request(
        "turn/start",
        turnStart.params,
        TURN_START_TIMEOUT_MS,
      );
      this.recordAcceptedTurnResponse(turnId, turnStartResponse);
      return { turnId };
    } catch (error) {
      this.pendingForegroundTurnIdentification?.resolve(null);
      this.pendingForegroundTurnIdentification = null;
      this.activeForegroundTurnId = null;
      this.activeClientMessageId = null;
      this.acceptedTurnId = null;
      if (pendingStart.cancelRequested && !(error instanceof AgentTurnStartCanceledError)) {
        throw new AgentTurnStartCanceledError();
      }
      throw error;
    } finally {
      if (this.pendingForegroundStart === pendingStart) {
        this.pendingForegroundStart = null;
      }
      pendingStart.resolve();
    }
  }

  private recordAcceptedTurnResponse(foregroundTurnId: string, response: unknown): void {
    const responseTurnId = nonEmptyString(toObjectRecord(toObjectRecord(response)?.turn)?.id);
    if (
      responseTurnId &&
      this.activeForegroundTurnId === foregroundTurnId &&
      this.currentTurnId === null
    ) {
      this.acceptedTurnId = responseTurnId;
    }
  }

  private async canSteerPrompt(
    prompt: AgentPromptInput,
    admission: {
      client: AgentCoreAppServerClientLike;
      threadId: string;
      nativeTurnId: string;
      foregroundTurnId: string;
    },
  ): Promise<boolean> {
    if (this.tryHandleOutOfBand(prompt)) {
      return false;
    }
    if (await this.resolveSlashCommandInvocation(prompt)) {
      return false;
    }
    if (!this.matchesSteerAdmission(admission)) {
      return false;
    }
    // Agent Core app-server only resolves skills at turn start (turn/steer ignores skill items and
    // $skill mentions), so fall back to turn replacement whenever a steered prompt mentions a skill.
    if ((await this.resolveMentionedSkills(prompt)).skills.length > 0) {
      return false;
    }
    return this.matchesSteerAdmission(admission);
  }

  private async resolveSteerAdmission(expectedTurnId: string): Promise<{
    client: AgentCoreAppServerClientLike;
    threadId: string;
    nativeTurnId: string;
    foregroundTurnId: string;
  } | null> {
    const client = this.client;
    const threadId = this.currentThreadId;
    let nativeTurnId = this.currentTurnId;
    const foregroundTurnId = this.activeForegroundTurnId;
    if (!client || !threadId || foregroundTurnId !== expectedTurnId) {
      return null;
    }
    const pendingIdentification = this.pendingForegroundTurnIdentification;
    // The start acknowledgement precedes the notification that identifies the native
    // turn. Keep this steer attached to the accepted foreground turn while it arrives.
    if (!nativeTurnId && pendingIdentification?.foregroundTurnId === foregroundTurnId) {
      nativeTurnId = await pendingIdentification.promise;
    }
    return nativeTurnId ? { client, threadId, nativeTurnId, foregroundTurnId } : null;
  }

  private async submitTurnSteer(
    prompt: AgentPromptInput,
    options: SteerActiveTurnOptions,
    admission: {
      client: AgentCoreAppServerClientLike;
      threadId: string;
      nativeTurnId: string;
      foregroundTurnId: string;
    },
  ): Promise<SteerResult> {
    const input = await this.buildUserInput(prompt);
    if (!this.matchesSteerAdmission(admission)) {
      return { status: "unavailable" };
    }
    try {
      const response = await admission.client.request(
        "turn/steer",
        {
          threadId: admission.threadId,
          expectedTurnId: admission.nativeTurnId,
          input,
          ...(options.clientMessageId ? { clientUserMessageId: options.clientMessageId } : {}),
        },
        TURN_START_TIMEOUT_MS,
      );
      const record = toObjectRecord(response);
      const turn = record ? toObjectRecord(record.turn) : null;
      const acknowledgedTurnId = nonEmptyString(record?.turnId) ?? nonEmptyString(turn?.id);
      if (acknowledgedTurnId !== admission.nativeTurnId) {
        throw new Error("Agent Core returned an invalid steer acknowledgement");
      }
      if (options.clearPendingPermissions) {
        await this.clearPendingPermissionsForSteer();
      }
      return { status: "accepted" };
    } catch (error) {
      if (isDefinitiveAgentCoreSteerRejection(error)) return { status: "unavailable" };
      throw error;
    }
  }

  async steerActiveTurn(
    prompt: AgentPromptInput,
    options: SteerActiveTurnOptions,
  ): Promise<SteerResult> {
    const admission = await this.resolveSteerAdmission(options.expectedTurnId);
    if (!admission || !(await this.canSteerPrompt(prompt, admission))) {
      return { status: "unavailable" };
    }
    return this.submitTurnSteer(prompt, options, admission);
  }

  private matchesSteerAdmission(admission: {
    client: AgentCoreAppServerClientLike;
    threadId: string;
    nativeTurnId: string;
    foregroundTurnId: string;
  }): boolean {
    return (
      this.client === admission.client &&
      this.currentThreadId === admission.threadId &&
      this.currentTurnId === admission.nativeTurnId &&
      this.activeForegroundTurnId === admission.foregroundTurnId
    );
  }

  private rememberAgentCoreUserMessageTurn(
    messageId: string | null | undefined,
    providerTurnId?: string | null,
  ): boolean {
    if (typeof messageId !== "string" || messageId.length === 0) {
      return false;
    }
    if (this.userMessageTurnIndexes.has(messageId)) {
      if (providerTurnId) {
        this.userMessageProviderTurnIds.set(messageId, providerTurnId);
      }
      return false;
    }
    this.userMessageTurnIndexes.set(messageId, this.userMessageTurnIds.length);
    this.userMessageTurnIds.push(messageId);
    if (providerTurnId) {
      this.userMessageProviderTurnIds.set(messageId, providerTurnId);
    }
    return true;
  }

  private resetAgentCoreUserMessageTurns(): void {
    this.userMessageTurnIndexes.clear();
    this.userMessageTurnIds.length = 0;
    this.userMessageProviderTurnIds.clear();
  }

  private truncateAgentCoreUserMessageTurns(numTurns: number): void {
    if (numTurns <= 0) {
      return;
    }
    const retainedCount = Math.max(0, this.userMessageTurnIds.length - numTurns);
    const removedMessageIds = this.userMessageTurnIds.splice(retainedCount);
    for (const messageId of removedMessageIds) {
      this.userMessageProviderTurnIds.delete(messageId);
    }
    this.userMessageTurnIndexes.clear();
    this.userMessageTurnIds.forEach((messageId, index) => {
      this.userMessageTurnIndexes.set(messageId, index);
    });
  }

  private agentCoreUserMessageTurns(): AgentCoreUserMessageTurnIndex {
    return {
      resolve: (messageId) => {
        const index = this.userMessageTurnIndexes.get(messageId);
        return index === undefined
          ? null
          : { index, turnId: this.userMessageProviderTurnIds.get(messageId) ?? null };
      },
      count: () => this.userMessageTurnIds.length,
      list: () =>
        this.userMessageTurnIds.map((messageId) => ({
          messageId,
          turnId: this.userMessageProviderTurnIds.get(messageId) ?? null,
        })),
    };
  }

  subscribe(callback: (event: AgentStreamEvent) => void): () => void {
    this.subscribers.add(callback);
    const startupEvents = this.startupEvents;
    this.startupEvents = null;
    for (const event of startupEvents ?? []) this.notifySubscribers(event);
    const background = this.background.snapshot();
    if (background) callback(background);
    return () => {
      this.subscribers.delete(callback);
    };
  }

  async *streamHistory(): AsyncGenerator<AgentStreamEvent> {
    const history = this.stagedHistory ?? (await this.readThreadHistory(this.client));
    this.stagedHistory = null;
    for (const event of history.providerSubagentEvents) {
      yield event;
    }
    for (const entry of history.timeline) {
      yield {
        type: "timeline",
        provider: AGENT_CORE_PROVIDER,
        item: entry.item,
        timestamp: entry.timestamp,
      };
    }
  }

  async getRuntimeInfo(): Promise<AgentRuntimeInfo> {
    if (this.cachedRuntimeInfo) return { ...this.cachedRuntimeInfo };
    if (this.connectionState === "disconnected") {
      await this.connect();
    }
    if (!this.currentThreadId) {
      await this.ensureThread();
    }
    const info: AgentRuntimeInfo = {
      provider: AGENT_CORE_PROVIDER,
      sessionId: this.savedCurrentThreadId(),
      model: this.config.model ?? null,
      thinkingOptionId: normalizeAgentCoreThinkingOptionId(this.config.thinkingOptionId) ?? null,
      modeId: this.currentMode ?? null,
      extra: this.resolvedCollaborationMode
        ? { collaborationMode: this.resolvedCollaborationMode.name }
        : undefined,
    };
    this.cachedRuntimeInfo = info;
    return { ...info };
  }

  async getAvailableModes(): Promise<AgentMode[]> {
    if (this.autoReviewEnabled) {
      return AGENT_CORE_MODES;
    }
    return AGENT_CORE_MODES.filter((mode) => mode.id !== "auto-review");
  }

  async getCurrentMode(): Promise<string | null> {
    return this.currentMode ?? null;
  }

  async setMode(modeId: string): Promise<void | AgentProviderNotice> {
    validateAgentCoreMode(modeId);
    this.currentMode = modeId;
    this.hasWorkflowModeOverride = true;
    this.config.modeId = modeId;
    this.cachedRuntimeInfo = null;
    if (this.activeForegroundTurnId) {
      return MODE_APPLIES_NEXT_TURN_NOTICE;
    }
  }

  async setModel(modelId: string | null): Promise<void> {
    this.config.model = modelId ?? undefined;
    this.refreshResolvedCollaborationMode();
    this.cachedRuntimeInfo = null;
    this.dropUnavailableServiceTier();
  }

  /**
   * A speed the new model does not offer turns into Normal and is reported, so choosing a model
   * that does offer it again does not bring the paid tier back. It is reported as Normal rather
   * than removed so a configured default cannot fill the old speed back in. Flex survives model switches
   * on Agent Core versions that support it independently of the catalog.
   */
  private dropUnavailableServiceTier(): void {
    const requested = this.requestedServiceTier;
    if (requested === null || this.speedModels.length === 0) return;
    if (this.isServiceTierAvailable(requested)) return;
    this.requestedServiceTier = "default";
    this.providerOptions = { ...this.providerOptions, service_tier: "default" };
    this.emitEvent({
      type: "options_changed",
      provider: AGENT_CORE_PROVIDER,
      patch: { service_tier: "default" },
    });
  }

  async setThinkingOption(thinkingOptionId: string | null): Promise<void | AgentProviderNotice> {
    this.config.thinkingOptionId = normalizeAgentCoreThinkingOptionId(thinkingOptionId);
    this.refreshResolvedCollaborationMode();
    this.cachedRuntimeInfo = null;
    if (this.activeForegroundTurnId) {
      return THINKING_APPLIES_NEXT_TURN_NOTICE;
    }
  }

  /** Applies only the options the patch sets; the rest of the running options stay as they are. */
  async applyOptions(options: ProviderOptions): Promise<Record<string, unknown>> {
    // The approval policy and sandbox are sent when the thread starts, not with each turn.
    assertChangesAreLive({
      provider: AGENT_CORE_PROVIDER,
      patch: options,
      current: this.providerOptions,
      live: ["service_tier", "plan_mode"],
    });
    const valid =
      validateProviderOptions(
        AGENT_CORE_PROVIDER,
        AgentCoreProviderOptionsSchema,
        applyProviderOptionsPatch({ options: this.providerOptions, patch: options }),
      ) ?? {};
    const requested = "service_tier" in options ? readAgentCoreServiceTier(options) : null;
    let accepted = this.requestedServiceTier;
    if ("service_tier" in options) {
      if (requested !== accepted && !this.isServiceTierAvailable(requested)) {
        throw new Error(
          `Agent Core speed '${String(requested)}' is not available for model '${this.config.model ?? "default"}'`,
        );
      }
      // The session keeps the catalog's id for the tier, so a later model switch sees what runs.
      accepted = requested && (this.resolveServiceTier(requested) ?? requested);
    }
    this.providerOptions = { ...valid, ...(accepted ? { service_tier: accepted } : {}) };
    this.requestedServiceTier = accepted || null;
    if ("plan_mode" in options) this.setPlanMode(options.plan_mode === true);
    this.cachedRuntimeInfo = null;
    // The catalog may name the tier differently from the request (`fast` is the Fast tier's id).
    const tier = this.serviceTier;
    return tier !== null && requested !== null && tier !== requested ? { service_tier: tier } : {};
  }

  private isServiceTierAvailable(tier: string | null): boolean {
    if (tier === null || tier === "default") return true;
    const tiers = this.offeredServiceTiers();
    const namesFast = tier === "fast" && tiers.some((entry) => entry.name.toLowerCase() === "fast");
    return namesFast || tiers.some((entry) => entry.id === tier);
  }

  private setPlanMode(enabled: boolean): void {
    if (this.planModeEnabled === enabled) return;
    this.planModeEnabled = enabled;
    this.refreshResolvedCollaborationMode();
    this.cachedRuntimeInfo = null;
  }

  getPendingPermissions(): AgentPermissionRequest[] {
    return [...this.pendingPermissions.values(), ...this.asyncQuestions.pending()];
  }

  async respondToPermission(
    requestId: string,
    response: AgentPermissionResponse,
  ): Promise<AgentPermissionResult | void> {
    if (this.asyncQuestions.hasPending(requestId)) {
      return this.respondToAsyncQuestion(requestId, response);
    }
    const pending = this.pendingPermissionHandlers.get(requestId);
    if (!pending) {
      throw new Error(`No pending AgentCore app-server permission request with id '${requestId}'`);
    }
    const pendingRequest = this.pendingPermissions.get(requestId) ?? null;

    if (pending.kind === "plan") {
      return this.handlePlanPermissionResponse({ requestId, response, pending, pendingRequest });
    }

    this.pendingPermissionHandlers.delete(requestId);
    this.pendingPermissions.delete(requestId);
    this.resolvedPermissionRequests.add(requestId);

    if (response.behavior === "deny" && pendingRequest?.kind === "tool") {
      this.emitDeniedToolCallTimelineEvent({ requestId, response, pendingRequest });
    }

    this.emitEvent({
      type: "permission_resolved",
      provider: AGENT_CORE_PROVIDER,
      requestId,
      resolution: response,
    });

    if (pending.kind === "command") {
      pending.resolve({ decision: resolvePermissionDecision(response) });
      return;
    }

    if (pending.kind === "file") {
      pending.resolve({ decision: resolvePermissionDecision(response) });
      return;
    }

    if (pending.kind === "mcp_elicitation") {
      pending.resolve({
        action: resolvePermissionDecision(response),
        content: response.behavior === "allow" ? {} : null,
        _meta: null,
      });
      return;
    }

    const questions = pending.questions ?? [];
    const itemId =
      typeof pendingRequest?.metadata?.itemId === "string"
        ? pendingRequest.metadata.itemId
        : requestId;
    if (response.behavior === "allow") {
      const mappedAnswers = mapAgentCoreQuestionResponseByHeader({
        questions,
        response,
      });
      const answers =
        mappedAnswers ??
        Object.fromEntries(
          questions
            .map((question) => {
              const fallback = question.options[0]?.label?.trim();
              return fallback ? [question.id, { answers: [fallback] }] : null;
            })
            .filter((entry): entry is [string, { answers: string[] }] => entry !== null),
        );
      this.emitEvent({
        type: "timeline",
        provider: AGENT_CORE_PROVIDER,
        item: mapAgentCoreQuestionRequestToToolCall({
          callId: itemId,
          questions,
          status: "completed",
          answers: Object.fromEntries(
            Object.entries(answers).map(([id, value]) => [id, value.answers]),
          ),
        }),
      });
      pending.resolve({ answers });
      return;
    }

    this.emitEvent({
      type: "timeline",
      provider: AGENT_CORE_PROVIDER,
      item: mapAgentCoreQuestionRequestToToolCall({
        callId: itemId,
        questions,
        status: response.interrupt ? "canceled" : "failed",
        error: { message: response.message ?? "Question dismissed" },
      }),
    });
    pending.resolve({ answers: {} });
  }

  private async respondToAsyncQuestion(
    requestId: string,
    response: AgentPermissionResponse,
  ): Promise<AgentPermissionResult | void> {
    const prepared = this.asyncQuestions.prepareResponse(requestId, response);
    let followUpPrompt = prepared.prompt;
    const expectedTurnId = this.activeForegroundTurnId;
    if (prepared.prompt && expectedTurnId) {
      // Async question answers are structured replies to the active turn, not composer slash
      // prompts, so steer them directly without composer command/skill interception.
      const admission = await this.resolveSteerAdmission(expectedTurnId);
      const result = admission
        ? await this.submitTurnSteer(
            prepared.prompt,
            { expectedTurnId, clientMessageId: randomUUID() },
            admission,
          )
        : { status: "unavailable" as const };
      if (result.status !== "accepted") {
        throw new Error("The active Agent Core turn changed. Retry sending your answer.");
      }
      followUpPrompt = undefined;
    }
    this.emitEvent({ type: "timeline", provider: AGENT_CORE_PROVIDER, item: prepared.complete() });
    this.emitEvent({
      type: "permission_resolved",
      provider: AGENT_CORE_PROVIDER,
      requestId,
      resolution: response,
    });
    if (followUpPrompt) {
      this.pendingLiteralFollowUpPrompt = followUpPrompt;
      return { followUpPrompt };
    }
    return undefined;
  }

  private handlePlanPermissionResponse(params: {
    requestId: string;
    response: AgentPermissionResponse;
    pending: AgentCorePendingPermissionHandler;
    pendingRequest: AgentPermissionRequest | null;
  }): AgentPermissionResult | void {
    const { requestId, response, pending, pendingRequest } = params;
    let followUpPrompt: string | undefined;
    if (response.behavior === "allow") {
      followUpPrompt = this.preparePlanImplementation({
        planText: pending.plan?.text ?? pendingRequest?.metadata?.planText,
      });
    }

    this.resolvePlanPermission(requestId, response);
    if (followUpPrompt) {
      this.pendingLiteralFollowUpPrompt = followUpPrompt;
      return { followUpPrompt };
    }
  }

  private dismissPendingPlanApprovals(message: string): void {
    const requestIds = Array.from(this.pendingPermissionHandlers)
      .filter(([, pending]) => pending.kind === "plan")
      .map(([requestId]) => requestId);

    for (const requestId of requestIds) {
      this.resolvePlanPermission(requestId, { behavior: "deny", message });
    }
  }

  private async clearPendingPermissionsForSteer(): Promise<void> {
    const requestIds = Array.from(this.pendingPermissionHandlers.keys());
    for (const requestId of requestIds) {
      if (!this.pendingPermissionHandlers.has(requestId)) continue;
      await this.respondToPermission(requestId, {
        behavior: "deny",
        message: "The user answered with a message instead of approving. Their message follows.",
      });
    }
  }

  private resolvePlanPermission(requestId: string, resolution: AgentPermissionResponse): void {
    this.recordPlanOutcome(requestId, resolution.behavior === "allow" ? "approved" : "rejected");
    this.pendingPermissionHandlers.delete(requestId);
    this.pendingPermissions.delete(requestId);
    this.resolvedPermissionRequests.add(requestId);
    this.emitEvent({
      type: "permission_resolved",
      provider: AGENT_CORE_PROVIDER,
      requestId,
      resolution,
    });
  }

  private recordPlanOutcome(
    requestId: string,
    outcome: "approved" | "rejected" | "canceled",
  ): void {
    const plan = this.pendingPermissionHandlers.get(requestId)?.plan;
    if (plan) {
      this.emitEvent({
        type: "timeline",
        provider: AGENT_CORE_PROVIDER,
        turnId: plan.turnId,
        item: {
          type: "tool_call",
          callId: requestId,
          name: "plan_approval",
          status: outcome === "canceled" ? "canceled" : "completed",
          error: null,
          detail: { type: "plan", text: plan.text },
          metadata: outcome === "canceled" ? {} : { approved: outcome === "approved" },
        },
      });
    }
  }

  private emitDeniedToolCallTimelineEvent(params: {
    requestId: string;
    response: Extract<AgentPermissionResponse, { behavior: "deny" }>;
    pendingRequest: AgentPermissionRequest;
  }): void {
    const { requestId, response, pendingRequest } = params;
    let fallbackName: string;
    if (pendingRequest.name === "CodexBash") {
      fallbackName = "shell";
    } else if (pendingRequest.name === "CodexFileChange") {
      fallbackName = "apply_patch";
    } else {
      fallbackName = pendingRequest.name;
    }
    const error = { message: response.message ?? "Permission denied" };
    // Agent Core settles a declined command or patch under its own item id; denying on that id
    // keeps one row instead of a second one for the permission.
    const itemId = pendingRequest.metadata?.itemId;
    if (typeof itemId === "string") {
      this.deniedItemErrors.set(itemId, error);
    }
    this.emitEvent({
      type: "timeline",
      provider: AGENT_CORE_PROVIDER,
      item: {
        type: "tool_call",
        callId: typeof itemId === "string" ? itemId : requestId,
        name: fallbackName,
        ...(pendingRequest.mcp ? { mcp: pendingRequest.mcp } : {}),
        status: "failed",
        error,
        detail: pendingRequest.detail ?? {
          type: "unknown",
          input: pendingRequest.input ?? null,
          output: null,
        },
        metadata: {
          permissionRequestId: requestId,
          denied: true,
        },
      },
    });
  }

  describePersistence(): {
    provider: typeof AGENT_CORE_PROVIDER;
    sessionId: string;
    nativeHandle: string;
    metadata: Record<string, unknown>;
  } | null {
    const threadId = this.savedCurrentThreadId();
    if (!threadId) return null;
    const thinkingOptionId =
      normalizeAgentCoreThinkingOptionId(this.config.thinkingOptionId) ?? null;
    return {
      provider: AGENT_CORE_PROVIDER,
      sessionId: threadId,
      nativeHandle: threadId,
      metadata: {
        provider: AGENT_CORE_PROVIDER,
        cwd: this.config.cwd,
        title: this.config.title ?? null,
        threadId,
        modeId: this.config.modeId,
        model: this.config.model ?? null,
        thinkingOptionId,
        toolPolicy: this.config.toolPolicy,
        systemPrompt: this.config.systemPrompt,
        mcpServers: this.config.mcpServers,
        asyncQuestions: this.asyncQuestions.serialize(),
        ...(this.instructionSnapshot.describe(threadId)
          ? { paseoInstructionReceipt: this.instructionSnapshot.describe(threadId) }
          : {}),
      },
    };
  }

  private savedCurrentThreadId(): string | null {
    return this.currentThreadId !== null && this.currentThreadId === this.savedThreadId
      ? this.currentThreadId
      : null;
  }

  async revertConversation(input: { messageId: string }): Promise<ConversationRewindResult> {
    let threadBefore: string | null;
    let client: AgentCoreAppServerClient;
    try {
      await this.connect();
      if (!this.client) {
        throw new Error("Agent Core client is not initialized");
      }
      if (this.currentThreadId) {
        await this.ensureThreadLoaded();
      } else {
        await this.ensureThread();
      }
      await this.ensureHistoryIndexed();
      threadBefore = this.currentThreadId;
      client = this.client;
    } catch (error) {
      throw RewindNotAppliedError.from(error);
    }

    // The rewind forks; the thread it started from stays as it was. It happened once this session
    // continues the fork.
    let failure: unknown = null;
    let cut: ConversationRewindCut | null = null;
    try {
      cut = await revertAgentCoreConversation({
        client,
        threadId: threadBefore,
        messageId: input.messageId,
        cwd: this.config.cwd ?? null,
        model: this.config.model ?? null,
        serviceTier: this.serviceTier,
        config: this.buildAgentCoreInnerConfig(),
        developerInstructions: this.threadDeveloperInstructions(),
        userMessageTurns: this.agentCoreUserMessageTurns(),
        threadRollbackAvailable: this.threadRollbackAvailable,
        setThreadId: async (threadId) => {
          await this.instructionSnapshot.apply(
            threadId,
            client.request.bind(client),
            this.supportsInstructionSnapshots,
          );
          this.currentThreadId = threadId;
          this.runningShellTurnIds.clear();
          // Agent Core writes a forked thread's rollout when it forks it, even before any turn.
          this.savedThreadId = threadId;
          this.cachedRuntimeInfo = null;
          this.stagedHistory = await this.readThreadHistory(client);
          this.reconcileAsyncQuestionsAfterRewind(this.stagedHistory.timeline);
        },
      });
    } catch (error) {
      failure = error;
    }
    if (this.currentThreadId === threadBefore) {
      throw RewindNotAppliedError.from(
        failure ?? new Error("Agent Core did not switch to the rewound thread"),
      );
    }
    if (failure) {
      this.logger.warn(
        { err: failure },
        "Agent Core rewound the conversation but failed afterwards",
      );
    }
    // A failure after the switch leaves what the fork kept unreported; the resumed history shows it.
    return cut ?? { kind: "unreported" };
  }

  async interrupt(): Promise<void> {
    this.activeInterrupt ??= this.interruptForegroundTurn().finally(() => {
      this.activeInterrupt = null;
    });
    return this.activeInterrupt;
  }

  async forceInterrupt(): Promise<void> {
    this.activeForceInterrupt ??= this.forceInterruptForegroundTurn().finally(() => {
      this.activeForceInterrupt = null;
    });
    return this.activeForceInterrupt;
  }

  private async interruptForegroundTurn(): Promise<void> {
    const pendingStart = this.pendingForegroundStart;
    if (pendingStart) {
      pendingStart.cancelRequested = true;
      await pendingStart.promise;
    }
    const foregroundTurnId = this.activeForegroundTurnId;
    const nativeTurnId = this.currentTurnId;
    if (!foregroundTurnId && !nativeTurnId) return;

    const client = this.client;
    const threadId = this.currentThreadId;
    if (!client || !threadId) {
      throw new Error("Cannot interrupt Agent Core before the active thread is initialized");
    }

    let resolveSettlement!: () => void;
    const settled = new Promise<void>((resolve) => {
      resolveSettlement = resolve;
    });
    this.resolveForegroundSettlement = resolveSettlement;
    const stillOwnsTurn = () =>
      this.resolveForegroundSettlement === resolveSettlement &&
      this.client === client &&
      (foregroundTurnId
        ? this.activeForegroundTurnId === foregroundTurnId
        : this.currentTurnId === nativeTurnId);
    try {
      await Promise.race([
        settled,
        this.requestForegroundInterrupt({ client, threadId, stillOwnsTurn, settled }),
      ]);
    } finally {
      if (this.resolveForegroundSettlement === resolveSettlement) {
        this.resolveForegroundSettlement = null;
      }
      resolveSettlement();
    }
  }

  private async forceInterruptForegroundTurn(): Promise<void> {
    if (
      !this.activeForegroundTurnId &&
      !this.currentTurnId &&
      !this.pendingForegroundStart &&
      !this.pendingForegroundTurnIdentification &&
      !this.connectionPromise
    ) {
      return;
    }
    if (this.pendingForegroundStart) {
      this.pendingForegroundStart.cancelRequested = true;
    }
    this.connectAbort?.abort(new Error("AgentCore app-server force-stopped"));

    const client = this.client;
    if (client) {
      this.logger.debug({ threadId: this.currentThreadId }, "Force-stopping Agent Core app-server");
      await this.retireClientAndSettleInterruptedTurn(client);
    }

    if (this.pendingForegroundStart) {
      await this.pendingForegroundStart.promise.catch(() => undefined);
    }
    if (this.connectionPromise) {
      await this.connectionPromise.catch(() => undefined);
    }
    if (
      !this.closed &&
      !client &&
      (this.activeForegroundTurnId !== null || this.currentTurnId !== null)
    ) {
      this.settleInterruptedTurn();
    }
  }

  private async retireClientAndSettleInterruptedTurn(
    client: AgentCoreAppServerClient,
  ): Promise<void> {
    if (this.closed || this.client !== client) return;
    await client.dispose();
    if (this.closed || this.client !== client) return;
    const cancelTurn = this.activeForegroundTurnId !== null || this.currentTurnId !== null;
    this.retireDisconnectedClientState();
    if (cancelTurn) this.settleInterruptedTurn();
  }

  private async requestForegroundInterrupt({
    client,
    threadId,
    stillOwnsTurn,
    settled,
  }: {
    client: AgentCoreAppServerClient;
    threadId: string;
    stillOwnsTurn: () => boolean;
    settled: Promise<void>;
  }): Promise<void> {
    let overrideTurnId: string | null = null;
    let mismatchRetried = false;
    let startupWaitRetried = false;

    for (;;) {
      if (!stillOwnsTurn()) return;
      if (client.isDisposed()) {
        await this.pendingNotifications;
        if (stillOwnsTurn()) await this.retireClientAndSettleInterruptedTurn(client);
        return;
      }

      const turnId: string = overrideTurnId ?? this.currentTurnId ?? "";
      const sawTurnStartedAtSend = overrideTurnId !== null || this.currentTurnId !== null;
      try {
        await this.sendTurnInterruptRequest({ client, threadId, turnId });
        await settled;
        return;
      } catch (error) {
        if (!stillOwnsTurn()) return;
        if (client.isDisposed() || isAgentCoreProcessExitError(error)) {
          await this.pendingNotifications;
          if (stillOwnsTurn()) await this.retireClientAndSettleInterruptedTurn(client);
          return;
        }
        const actualTurnId = !mismatchRetried ? parseAgentCoreTurnIdMismatchError(error) : null;
        if (actualTurnId && actualTurnId !== turnId) {
          mismatchRetried = true;
          overrideTurnId = actualTurnId;
          continue;
        }
        if (isAgentCoreAlreadyIdleInterrupt(error)) {
          const outcome = await this.handleAlreadyIdleInterrupt({
            sawTurnStartedAtSend,
            mismatchRetried,
            startupWaitRetried,
            stillOwnsTurn,
            settled,
          });
          if (outcome === "done") return;
          if (outcome === "retry_identified") {
            mismatchRetried = true;
            overrideTurnId = null;
            continue;
          }
          if (outcome === "retry_after_startup") {
            startupWaitRetried = true;
            overrideTurnId = null;
            continue;
          }
        }
        throw error;
      }
    }
  }

  private sendTurnInterruptRequest({
    client,
    threadId,
    turnId,
  }: {
    client: AgentCoreAppServerClient;
    threadId: string;
    turnId: string;
  }): Promise<unknown> {
    const interruptRequest = client.request("turn/interrupt", { threadId, turnId });
    // Register the cleanup before awaiting acknowledgement so the next start waits
    // for the interrupted turn's commands even if turn/completed arrives first.
    this.trackInterruptedTurnCleanup(
      interruptRequest.then(
        () => {
          const targetTurnId = turnId || this.currentTurnId || this.acceptedTurnId;
          return targetTurnId
            ? this.endInterruptedTurnProcesses(client, threadId, targetTurnId)
            : undefined;
        },
        () => undefined,
      ),
    );
    return interruptRequest;
  }

  private async handleAlreadyIdleInterrupt({
    sawTurnStartedAtSend,
    mismatchRetried,
    startupWaitRetried,
    stillOwnsTurn,
    settled,
  }: {
    sawTurnStartedAtSend: boolean;
    mismatchRetried: boolean;
    startupWaitRetried: boolean;
    stillOwnsTurn: () => boolean;
    settled: Promise<void>;
  }): Promise<"done" | "retry_identified" | "retry_after_startup" | "throw"> {
    await this.pendingNotifications;
    if (!stillOwnsTurn()) return "done";
    if (sawTurnStartedAtSend) {
      this.settleInterruptedTurn();
      return "done";
    }
    if (this.currentTurnId !== null && !mismatchRetried) {
      return "retry_identified";
    }
    if (startupWaitRetried || !this.pendingForegroundTurnIdentification) {
      return "throw";
    }
    // Pre-turn/started startup window: do not treat "no active turn to interrupt" as idle.
    await Promise.race([settled, this.pendingForegroundTurnIdentification.promise]);
    if (!stillOwnsTurn()) return "done";
    return this.currentTurnId !== null ? "retry_after_startup" : "throw";
  }

  private settleInterruptedTurn(): void {
    this.clearPendingPermissions();
    this.completePendingRootCompactions();
    this.finishInterruptedTurn();
  }

  stopBackgroundWork(id: string): Promise<void> {
    return this.background.stopItem(id);
  }

  async canStopRuntime(): Promise<boolean> {
    // A history session released its app-server once it read the thread, so nothing runs.
    if (this.connectionState === "history-ready") return true;
    if (
      this.connectionPromise ||
      this.client?.hasPendingRequests() ||
      !this.currentThreadId ||
      this.activeForegroundTurnId ||
      this.currentTurnId ||
      this.pendingForegroundStart ||
      this.pendingPermissionHandlers.size ||
      this.getPendingPermissions().length ||
      this.pendingSubAgentNotificationsByThreadId.size
    )
      return false;
    // A disposed transport cannot answer inventory requests. The normal close path
    // still owns process cleanup.
    if (!this.client || this.client.isDisposed()) return true;
    // Older app servers reject this request. A failed or malformed probe must retain
    // the process: command completion alone does not mean its terminal has exited.
    const loaded = z
      .object({ data: z.array(z.string()) })
      .parse(await this.client.request("thread/loaded/list", {}, 10_000));
    const threadIds = new Set([this.currentThreadId, ...loaded.data]);
    for (const threadId of threadIds) {
      const response = z
        .object({ data: z.array(z.unknown()), nextCursor: z.string().nullable() })
        .parse(await this.client.request("thread/backgroundTerminals/list", { threadId }, 10_000));
      if (response.data.length > 0 || response.nextCursor !== null) return false;
    }
    return !this.client.hasPendingRequests();
  }

  // Remember which turn started a command, so an interrupt ends that turn's commands and
  // no other turn's. Only the root thread's: a subagent's commands live on its own thread.
  // A command that starts after its turn's interrupt was accepted is ended as soon as it
  // is seen.
  private recordTurnTerminalProcess(
    parsed: Extract<ParsedAgentCoreNotification, { kind: "item_started" | "item_completed" }>,
  ): void {
    const processId = parsed.item.processId;
    if (
      parsed.source !== "item" ||
      !parsed.turnId ||
      !parsed.threadId ||
      parsed.threadId !== this.currentThreadId ||
      typeof processId !== "string" ||
      !processId ||
      normalizeAgentCoreThreadItemType(
        typeof parsed.item.type === "string" ? parsed.item.type : undefined,
      ) !== "commandExecution"
    ) {
      return;
    }
    const record = this.terminalProcessIdsByTurnId.get(parsed.turnId);
    if (parsed.kind === "item_completed") {
      // Only a completed command has exited. A failed one can still be running:
      // Agent Core reports an interrupted turn's live command as failed.
      if (parsed.item.status === "completed") record?.processIds.delete(processId);
      return;
    }
    const current = record ?? this.getTurnTerminalRecord(parsed.turnId);
    current.processIds.add(processId);
    if (current.interruptAccepted && this.client) {
      this.trackInterruptedTurnCleanup(
        this.endInterruptedTurnProcesses(this.client, parsed.threadId, parsed.turnId),
      );
    }
  }

  // An accepted interrupt needs a record even before any of its turn's commands is seen:
  // an `item/started` can still be queued behind an earlier notification's conversion.
  private getTurnTerminalRecord(turnId: string) {
    const existing = this.terminalProcessIdsByTurnId.get(turnId);
    if (existing) return existing;
    const record = {
      processIds: new Set<string>(),
      terminatedProcessIds: new Set<string>(),
      interruptAccepted: false,
    };
    this.terminalProcessIdsByTurnId.set(turnId, record);
    for (const oldestTurnId of this.terminalProcessIdsByTurnId.keys()) {
      if (this.terminalProcessIdsByTurnId.size <= INTERRUPTED_TURN_TRACKED_TURNS) break;
      this.terminalProcessIdsByTurnId.delete(oldestTurnId);
    }
    return record;
  }

  // A later sweep joins the pending one, so a turn start waits for both.
  private trackInterruptedTurnCleanup(cleanup: Promise<void>): void {
    const tracked = Promise.all([this.interruptedTurnCleanup, cleanup])
      .then(() => undefined)
      .finally(() => {
        if (this.interruptedTurnCleanup === tracked) this.interruptedTurnCleanup = null;
      });
    this.interruptedTurnCleanup = tracked;
  }

  // Terminate each process the interrupted turn started, by its own id, once each.
  // `thread/backgroundTerminals/clean` is never used: it ends every terminal on the thread,
  // an earlier turn's included. A process already gone answers `terminated: false`. Never
  // rejects; failures are logged.
  private async endInterruptedTurnProcesses(
    client: AgentCoreAppServerClient,
    threadId: string | null,
    turnId: string,
  ): Promise<void> {
    if (!threadId) return;
    const record = this.getTurnTerminalRecord(turnId);
    record.interruptAccepted = true;
    const processIds = [...record.processIds].filter(
      (processId) => !record.terminatedProcessIds.has(processId),
    );
    for (const processId of processIds) record.terminatedProcessIds.add(processId);
    const logContext = { agentId: this.agentId, provider: AGENT_CORE_PROVIDER, threadId, turnId };
    await Promise.all(
      processIds.map(async (processId) => {
        try {
          const response = await client.request(
            "thread/backgroundTerminals/terminate",
            { threadId, processId },
            INTERRUPTED_TURN_TERMINATE_TIMEOUT_MS,
          );
          this.logger.info(
            { ...logContext, processId, terminated: toObjectRecord(response)?.terminated ?? null },
            "provider.agent_core.interrupt.terminal_terminated",
          );
        } catch (error) {
          this.logger.warn(
            { ...logContext, processId, err: error },
            "provider.agent_core.interrupt.terminal_terminate_failed",
          );
        }
      }),
    );
  }

  // A new turn starts only after every pending sweep of interrupted turns' commands has
  // ended, or after the bound, whichever is first.
  private async waitForInterruptedTurnCleanup(): Promise<void> {
    if (!this.interruptedTurnCleanup) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timedOut = await Promise.race([
      (async () => {
        while (this.interruptedTurnCleanup) await this.interruptedTurnCleanup;
        return false;
      })(),
      new Promise<boolean>((resolve) => {
        timer = setTimeout(() => resolve(true), INTERRUPTED_TURN_CLEANUP_WAIT_MS);
      }),
    ]);
    clearTimeout(timer);
    if (timedOut) {
      this.logger.warn(
        {
          agentId: this.agentId,
          provider: AGENT_CORE_PROVIDER,
          waitMs: INTERRUPTED_TURN_CLEANUP_WAIT_MS,
        },
        "provider.agent_core.interrupt.terminal_cleanup_timed_out",
      );
    }
  }

  async close(): Promise<void> {
    this.closed = true;
    this.startupAbort.abort(this.createClosedError());
    this.connectAbort?.abort(this.createClosedError());
    this.background.stop();
    this.clearPendingPermissions();
    this.pendingToolCallDetails.clear();
    this.pendingSubAgentNotificationsByThreadId.clear();
    this.settleStreamRetry({ status: "canceled" });
    this.subscribers.clear();
    this.startupEvents = null;
    this.activeForegroundTurnId = null;
    this.activeClientMessageId = null;
    this.acceptedTurnId = null;
    this.pendingForegroundTurnIdentification?.resolve(null);
    this.pendingForegroundTurnIdentification = null;
    await this.disposeClient();
    this.currentThreadId = null;
  }

  private clearPendingPermissions(options?: { preservePlanApprovals?: boolean }): void {
    for (const [requestId, pending] of this.pendingPermissionHandlers) {
      if (options?.preservePlanApprovals && pending.kind === "plan") {
        continue;
      }
      if (pending.kind === "plan") {
        this.recordPlanOutcome(requestId, "canceled");
      }
      pending.resolve({ decision: "cancel" });
      this.pendingPermissionHandlers.delete(requestId);
      this.pendingPermissions.delete(requestId);
    }
    this.mcpElicitationPermissionIds.clear();
    this.resolvedPermissionRequests.clear();
  }

  private async disposeClient(): Promise<void> {
    this.background.stop();
    this.runningShellTurnIds.clear();
    const client = this.client;
    this.connectionState = "disconnected";
    this.currentTurnId = null;
    if (client) {
      await client.dispose();
    }
    this.client = null;
  }

  async listCommands(): Promise<AgentSlashCommand[]> {
    const prompts = await listAgentCoreCustomPrompts(this.agentCoreHome);
    if (this.connectionState === "disconnected") {
      await this.connect();
    } else {
      await this.loadSkills();
    }
    const appServerSkills = (this.cachedSkills ?? []).map((skill) => ({
      name: skill.name,
      description: skill.description,
      argumentHint: "",
      kind: "skill" as const,
    }));
    const fallbackSkills =
      this.cachedSkills === null
        ? await listAgentCoreSkills(
            this.config.cwd,
            this.agentCoreHome,
            this.deps.workspaceGitService,
          )
        : [];
    const builtin: AgentSlashCommand[] = [
      {
        name: "compact",
        description: "Summarize conversation to prevent hitting the context limit",
        argumentHint: "",
        kind: "command",
      },
    ];
    if (this.goalsEnabled) {
      builtin.push({
        name: "goal",
        description: "Set, pause, resume, or clear the agent's goal",
        argumentHint: "[<objective>|pause|resume|clear]",
        kind: "command",
      });
    }
    return [...builtin, ...appServerSkills, ...fallbackSkills, ...prompts].sort((a, b) =>
      a.name.localeCompare(b.name),
    );
  }

  tryHandleOutOfBand(
    prompt: AgentPromptInput,
  ): { run(ctx: { emit: (event: AgentStreamEvent) => void }): Promise<void> } | null {
    if (typeof prompt !== "string") return null;
    const parsed = this.parseSlashCommandInput(prompt);
    if (!parsed) return null;

    if (parsed.commandName === "compact") {
      return {
        run: async ({ emit }) => {
          const error = await this.executeCompactCommand();
          if (error) {
            emit({
              type: "timeline",
              provider: AGENT_CORE_PROVIDER,
              item: { type: "assistant_message", text: formatOutOfBandStatusMessage(error) },
            });
          }
        },
      };
    }

    if (!this.goalsEnabled || parsed.commandName !== "goal") return null;

    const subcommand = parseGoalSubcommand(parsed.args);
    return {
      run: async ({ emit }) => {
        const text = formatOutOfBandStatusMessage(await this.executeGoalSubcommand(subcommand));
        emit({
          type: "timeline",
          provider: AGENT_CORE_PROVIDER,
          item: { type: "assistant_message", text },
        });
      },
    };
  }

  private async executeCompactCommand(): Promise<string | null> {
    try {
      await this.connect();
      if (this.currentThreadId) {
        await this.ensureThreadLoaded();
      } else {
        await this.ensureThread();
      }
      if (!this.client || !this.currentThreadId) {
        throw new Error("Agent Core thread is not available");
      }
      this.pendingManualCompactionStarts += 1;
      try {
        await this.client.request("thread/compact/start", {
          threadId: this.currentThreadId,
        });
      } catch (error) {
        this.pendingManualCompactionStarts = Math.max(0, this.pendingManualCompactionStarts - 1);
        throw error;
      }
      return null;
    } catch (error) {
      const message = error instanceof Error ? error.message : "unknown error";
      return `Failed to compact context: ${message}`;
    }
  }

  private async executeGoalSubcommand(subcommand: GoalSubcommand): Promise<string> {
    if (subcommand.kind === "usage") {
      return "Usage: /goal <objective>|pause|resume|clear";
    }
    try {
      await this.connect();
      if (this.currentThreadId) {
        await this.ensureThreadLoaded();
        // A goal runs turns of its own.
        await this.ensureHistoryIndexed();
      } else {
        await this.ensureThread();
      }
      if (!this.client || !this.currentThreadId) {
        throw new Error("Agent Core thread is not available");
      }
      switch (subcommand.kind) {
        case "set": {
          await this.client.request("thread/goal/set", {
            threadId: this.currentThreadId,
            objective: subcommand.objective,
            status: "active",
          });
          return `Goal set: ${subcommand.objective}`;
        }
        case "pause": {
          await this.client.request("thread/goal/set", {
            threadId: this.currentThreadId,
            status: "paused",
          });
          return "Goal paused.";
        }
        case "resume": {
          await this.client.request("thread/goal/set", {
            threadId: this.currentThreadId,
            status: "active",
          });
          return "Goal resumed.";
        }
        case "clear": {
          await this.client.request("thread/goal/clear", {
            threadId: this.currentThreadId,
          });
          return "Goal cleared.";
        }
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : "unknown error";
      return `Failed to update goal: ${message}`;
    }
  }

  private async resolveModelAndThinking(): Promise<{
    model: string;
    thinkingOptionId: string | undefined;
  }> {
    if (!this.client) {
      throw new Error("Agent Core client is not initialized");
    }
    let configuredDefaults: AgentCoreConfiguredDefaults = {};
    let model = this.config.model;
    let thinkingOptionId = normalizeAgentCoreThinkingOptionId(this.config.thinkingOptionId);
    if (!model || !thinkingOptionId) {
      configuredDefaults = await readAgentCoreConfiguredDefaults(this.client, this.logger);
    }
    if (!model) {
      model = configuredDefaults.model;
    }
    if (!thinkingOptionId) {
      thinkingOptionId = configuredDefaults.thinkingOptionId;
    }

    if (!model || !thinkingOptionId) {
      const modelResponse = toObjectRecord(await this.client.request("model/list", {}));
      const modelData = Array.isArray(modelResponse?.data) ? modelResponse.data : [];
      const models = modelData
        .map((m) => {
          const record = toObjectRecord(m);
          return {
            id: typeof record?.id === "string" ? record.id : "",
            isDefault: !!record?.isDefault,
            defaultReasoningEffort:
              typeof record?.defaultReasoningEffort === "string"
                ? record.defaultReasoningEffort
                : undefined,
          };
        })
        .filter((m) => m.id);
      const defaultModel = models.find((m) => m.isDefault) ?? models[0];
      if (!defaultModel) {
        throw new Error("No models available from Agent Core app-server");
      }
      const selectedModel =
        (model ? models.find((candidate) => candidate.id === model) : undefined) ?? defaultModel;
      if (!model) {
        model = selectedModel.id;
      }
      if (!thinkingOptionId) {
        thinkingOptionId = normalizeAgentCoreThinkingOptionId(selectedModel.defaultReasoningEffort);
      }
    }

    if (!model) {
      throw new Error("Unable to resolve Agent Core model");
    }
    return { model, thinkingOptionId };
  }

  private async resolveInstructionSnapshotSupport(
    client: AgentCoreAppServerClientLike,
    userAgent: unknown,
  ): Promise<boolean> {
    if (typeof userAgent !== "string") return false;
    if (agentCoreVersionAtLeast(userAgent, [0, 121, 0])) return true;
    const version = parseAgentCoreVersion(userAgent);
    if (!version?.every((part) => part === 0)) return false;
    // Studio workspace builds use 0.0.0 independently of their RPC support.
    if (!this.currentThreadId && !this.config.pluginAppendSystemPrompt?.length) return false;
    return probeInstructionSnapshotSupport((method, params) => client.request(method, params));
  }

  // A session without a model or effort runs on Agent Core's configured defaults, whether its
  // thread is new or resumed after a restart.
  private async applyDefaultModelAndThinking(): Promise<string> {
    const { model, thinkingOptionId } = await this.resolveModelAndThinking();
    this.config.model = model;
    this.config.thinkingOptionId = thinkingOptionId;
    this.refreshResolvedCollaborationMode();
    return model;
  }

  private async ensureThread(): Promise<void> {
    if (!this.client) return;
    if (this.currentThreadId) return;

    const model = await this.applyDefaultModelAndThinking();

    const { params, approvalPolicy, sandbox } = this.buildThreadStartRequest(model);
    const rawResponse = await this.client.request("thread/start", params);
    this.rememberResolvedSandboxPolicy(rawResponse);
    const response = toObjectRecord(rawResponse);
    const threadRecord = toObjectRecord(response?.thread);
    const threadId = typeof threadRecord?.id === "string" ? threadRecord.id : undefined;
    if (!threadId) {
      throw new Error("Agent Core app-server did not return thread id");
    }
    const responseApprovalsReviewer =
      typeof response?.approvalsReviewer === "string" ? response.approvalsReviewer : undefined;
    if (
      shouldPromoteThreadResponseToAutoReview({
        approvalsReviewer: responseApprovalsReviewer,
        approvalPolicy: approvalPolicy ?? String(this.providerOptions.approval_policy ?? ""),
        sandbox: sandbox ?? this.providerOptions.sandbox_mode ?? "",
      })
    ) {
      this.currentMode = "auto-review";
      this.cachedRuntimeInfo = null;
    }
    this.currentThreadId = threadId;
    this.instructionSnapshot.recordNewThread(threadId);
  }

  private buildThreadStartRequest(model: string): {
    params: Record<string, unknown>;
    approvalPolicy?: string;
    sandbox?: string;
  } {
    const preset = MODE_PRESETS[this.currentMode] ?? MODE_PRESETS[DEFAULT_AGENT_CORE_MODE_ID];
    const approvalPolicy = this.hasWorkflowModeOverride ? preset.approvalPolicy : undefined;
    const sandbox = this.hasWorkflowModeOverride ? preset.sandbox : undefined;
    const innerConfig = this.buildAgentCoreInnerConfig();
    const developerInstructions = this.threadDeveloperInstructions();
    const params: Record<string, unknown> = {
      model,
      cwd: this.config.cwd ?? null,
      ...(approvalPolicy && this.providerOptions.approval_policy === undefined
        ? { approvalPolicy }
        : {}),
      ...(sandbox && this.providerOptions.sandbox_mode === undefined ? { sandbox } : {}),
      ...(developerInstructions ? { developerInstructions } : {}),
      ...(innerConfig ? { config: innerConfig } : {}),
      ...(this.ephemeral ? { ephemeral: true } : {}),
    };
    if (this.hasWorkflowModeOverride) {
      params.approvalsReviewer = preset.approvalsReviewer;
    }
    return { params, approvalPolicy, sandbox };
  }

  private buildAgentCoreInnerConfig(): Record<string, unknown> | null {
    const innerConfig: Record<string, unknown> = {};
    const { service_tier: _tier, plan_mode: _plan, ...agentCoreConfig } = this.providerOptions;
    Object.assign(innerConfig, agentCoreConfig);
    if (this.deps.customProviderConfig) {
      Object.assign(innerConfig, this.deps.customProviderConfig);
    }
    const mcpEntries = Object.entries(this.config.mcpServers ?? {});
    if (mcpEntries.length > 0) {
      // Emit per-server dotted overrides (`mcp_servers.<name>`) instead of a
      // whole-table `mcp_servers` object so alias-level `-c mcp_servers.*` CLI
      // overrides survive in Agent Core's `build_cli_overrides_layer`. Fall back to
      // a whole table only when a server name contains `.`, which Agent Core's
      // `path.split('.')` cannot address as a single segment.
      const hasDottedServerName = mcpEntries.some(([name]) => name.includes("."));
      if (hasDottedServerName) {
        const mcpServers: Record<string, AgentCoreMcpServerConfig> = {};
        for (const [name, serverConfig] of mcpEntries) {
          mcpServers[name] = toAgentCoreMcpConfig(serverConfig);
        }
        innerConfig.mcp_servers = mcpServers;
      } else {
        for (const [name, serverConfig] of mcpEntries) {
          innerConfig[`mcp_servers.${name}`] = toAgentCoreMcpConfig(serverConfig);
        }
      }
    }
    const configured = applyAgentCoreToolPolicy(innerConfig, this.config.toolPolicy);
    return Object.keys(configured).length > 0 ? configured : null;
  }

  private async buildUserInput(
    prompt: AgentCorePromptInput,
  ): Promise<AgentCoreAppServerUserInput[]> {
    if (typeof prompt === "string") {
      return [toAgentCoreTextInput(prompt)];
    }
    return await agentCoreAppServerTurnInputFromPrompt(prompt, this.logger);
  }

  private emitEvent(event: AgentStreamEvent): void {
    if (this.historySubagentEvents && event.type === "provider_subagent") {
      this.historySubagentEvents.push(event);
      return;
    }
    this.notifySubscribers(event);
  }

  private notifySubscribers(event: AgentStreamEvent): void {
    let turnId = getAgentStreamEventTurnId(event) ?? this.activeForegroundTurnId;
    if (
      event.type === "timeline" &&
      event.item.type === "tool_call" &&
      event.item.detail.type === "shell"
    ) {
      const { callId, status } = event.item;
      turnId = this.runningShellTurnIds.get(callId) ?? turnId;
      if (status === "running" && turnId) {
        this.runningShellTurnIds.set(callId, turnId);
      } else {
        this.runningShellTurnIds.delete(callId);
      }
    }
    const tagged = turnId ? { ...event, turnId } : event;
    if (this.startupEvents) {
      this.startupEvents.push(tagged);
      return;
    }
    this.logger.trace(
      {
        agentId: this.agentId,
        provider: AGENT_CORE_PROVIDER,
        sessionId: this.currentThreadId,
        turnId: getAgentStreamEventTurnId(tagged),
        event: tagged,
      },
      "provider.agent_core.event_emit",
    );
    for (const callback of this.subscribers) {
      try {
        callback(tagged);
      } catch (error) {
        this.logger.warn({ err: error }, "Subscriber callback threw");
      }
    }
  }

  private createTurnId(): string {
    return `agent_core-turn-${this.turnNamespace}-${this.nextTurnOrdinal++}`;
  }

  private pendingNotifications: Promise<void> = Promise.resolve();

  private handleNotification(method: string, params: unknown): Promise<void> {
    // An image must exist before its event, and completion must follow that event.
    // Transport callbacks cannot await: the session owns their ordered drain.
    const client = this.client;
    const next = this.pendingNotifications.then(() => {
      return this.closed || this.client !== client
        ? undefined
        : this.processNotification(method, params);
    });
    this.pendingNotifications = next.catch((error: unknown) => {
      const failure = error instanceof Error ? error : new Error(String(error));
      if (!client) {
        this.handleUnexpectedTermination(failure);
        return;
      }
      return this.finishUnexpectedTermination(client, failure);
    });
    return this.pendingNotifications;
  }

  private async processNotification(method: string, params: unknown): Promise<void> {
    if (method === AGENT_CORE_MCP_STARTUP_STATUS_METHOD) {
      this.logMcpStartupStatus(params);
      return;
    }
    const notificationParams = toObjectRecord(params);
    if (method === "serverRequest/resolved" && typeof notificationParams?.requestId === "number") {
      const requestId = this.mcpElicitationPermissionIds.get(notificationParams.requestId);
      if (requestId) {
        const pending = this.pendingPermissionHandlers.get(requestId);
        this.mcpElicitationPermissionIds.delete(notificationParams.requestId);
        if (!pending) {
          return;
        }
        this.pendingPermissions.delete(requestId);
        this.pendingPermissionHandlers.delete(requestId);
        pending.resolve({ action: "cancel", content: null, _meta: null });
        this.emitEvent({
          type: "permission_resolved",
          provider: AGENT_CORE_PROVIDER,
          requestId,
          resolution: { behavior: "deny", interrupt: true },
        });
      }
      return;
    }
    const parsed = AgentCoreNotificationSchema.parse({ method, params });
    this.traceParsedNotification(method, params, parsed);
    const route = this.resolveAgentCoreThreadRoute(getAgentCoreNotificationThreadId(parsed));
    if (route.kind === "pending_sub_agent") {
      this.bufferPendingSubAgentNotification(route.threadId, parsed);
      return;
    }
    if (route.kind === "sub_agent") {
      await this.dispatchSubAgentNotification(parsed, route.callId);
      return;
    }
    // Root model output means the stream is back. Steering messages and asynchronous
    // child activity arrive independently of the root stream, so neither proves recovery.
    const startedItemType =
      parsed.kind === "item_started" ? normalizeAgentCoreThreadItemType(parsed.item.type) : null;
    if (
      parsed.kind === "agent_message_delta" ||
      parsed.kind === "reasoning_delta" ||
      (parsed.kind === "item_started" &&
        startedItemType !== "userMessage" &&
        startedItemType !== "subAgentActivity")
    ) {
      this.settleStreamRetry({ status: "completed" });
    }
    this.observeBackgroundWork(parsed);
    await this.dispatchParsedNotification(parsed);
  }

  private observeBackgroundWork(parsed: ParsedAgentCoreNotification): void {
    const backgroundThread = getAgentCoreNotificationThreadId(parsed) ?? this.currentThreadId;
    if (backgroundThread && parsed.kind === "turn_started")
      this.background.turnStarted(backgroundThread);
    else if (backgroundThread && parsed.kind === "turn_completed")
      this.background.turnSettled(backgroundThread);
    else if (backgroundThread && parsed.kind === "exec_command_started")
      this.background.commandStarted({ thread: backgroundThread, itemId: parsed.callId });
    else if (
      backgroundThread &&
      parsed.kind === "item_started" &&
      normalizeAgentCoreThreadItemType(parsed.item.type) === "commandExecution"
    )
      this.background.commandStarted({
        thread: backgroundThread,
        itemId: parsed.item.id ?? null,
        processId: typeof parsed.item.processId === "string" ? parsed.item.processId : undefined,
      });
    else if (
      parsed.kind === "exec_command_completed" ||
      ((parsed.kind === "item_started" || parsed.kind === "item_completed") &&
        normalizeAgentCoreThreadItemType(parsed.item.type) === "commandExecution")
    )
      this.background.changed(this.currentThreadId);
  }

  private async dispatchSubAgentNotification(
    parsed: ParsedAgentCoreNotification,
    callId: string,
  ): Promise<void> {
    switch (parsed.kind) {
      case "thread_started":
        this.emitSubAgentActivityUpdate(callId, "running", { reopen: true });
        return;
      case "turn_started":
      case "turn_completed":
      case "agent_message_delta":
      case "reasoning_delta":
      case "item_started":
      case "item_completed":
        await this.dispatchParsedNotification(parsed);
        return;
      case "exec_command_output_delta":
      case "file_change_output_delta":
        this.handleAgentCoreDeltaNotification(parsed, callId);
        return;
      case "exec_command_started":
        this.handleExecCommandStartedNotification(parsed, callId);
        return;
      case "exec_command_completed":
        this.handleExecCommandCompletedNotification(parsed, callId);
        return;
      case "patch_apply_started":
        this.handlePatchApplyStartedNotification(parsed, callId);
        return;
      case "patch_apply_completed":
        this.handlePatchApplyCompletedNotification(parsed, callId);
        return;
      case "context_compacted":
        this.settleChildCompaction(parsed.threadId);
        return;
      default:
        // Aggregate child telemetry is redundant and must not leak into the
        // root timeline. Concrete legacy tools are projected above for Agent Core
        // versions that do not also emit canonical item lifecycle events.
        return;
    }
  }

  private async dispatchParsedNotification(parsed: ParsedAgentCoreNotification): Promise<void> {
    if (isAgentCoreDeltaNotification(parsed)) {
      this.handleAgentCoreDeltaNotification(parsed);
      return;
    }
    if (this.handleThreadStateNotification(parsed)) {
      return;
    }
    if (this.handleUsageNotification(parsed)) {
      return;
    }
    switch (parsed.kind) {
      case "thread_started":
        this.handleThreadStartedNotification(parsed);
        return;
      case "turn_started":
        this.handleTurnStartedNotification(parsed);
        return;
      case "turn_completed":
        this.handleTurnCompletedNotification(parsed);
        return;
      case "turn_error":
        this.handleTurnErrorNotification(parsed);
        return;
      case "warning":
        this.handleWarningNotification(parsed);
        return;
      case "plan_updated":
        this.handlePlanUpdatedNotification(parsed);
        return;
      case "diff_updated":
        // NOTE: Agent Core app-server emits frequent `turn/diff/updated` notifications
        // containing a full accumulated unified diff for the *entire turn*.
        // This is not a concrete file-change tool call; it is progress telemetry.
        return;
      case "exec_command_started":
        this.handleExecCommandStartedNotification(parsed);
        return;
      case "exec_command_completed":
        this.handleExecCommandCompletedNotification(parsed);
        return;
      case "terminal_interaction":
        this.handleTerminalInteractionNotification(parsed);
        return;
      case "patch_apply_started":
        this.handlePatchApplyStartedNotification(parsed);
        return;
      case "patch_apply_completed":
        this.handlePatchApplyCompletedNotification(parsed);
        return;
      case "item_completed":
        await this.handleItemCompletedNotification(parsed);
        return;
      case "item_started":
        await this.handleItemStartedNotification(parsed);
        return;
      case "invalid_payload":
        this.warnInvalidNotificationPayload(parsed.method, parsed.params);
        return;
      case "unknown_method":
        this.warnUnknownNotificationMethod(parsed.method, parsed.params);
        return;
      default:
        return;
    }
  }

  private resolveAgentCoreThreadRoute(threadId: string | null): AgentCoreThreadRoute {
    if (!threadId || !this.currentThreadId || threadId === this.currentThreadId) {
      return { kind: "root" };
    }
    const callId = this.subAgentCallIdByChildThreadId.get(threadId);
    return callId ? { kind: "sub_agent", callId } : { kind: "pending_sub_agent", threadId };
  }

  private bufferPendingSubAgentNotification(
    threadId: string,
    parsed: ParsedAgentCoreNotification,
  ): void {
    let pending = this.pendingSubAgentNotificationsByThreadId.get(threadId);
    if (!pending) {
      if (this.pendingSubAgentNotificationsByThreadId.size >= MAX_PENDING_SUB_AGENT_THREADS) {
        const oldestThreadId = this.pendingSubAgentNotificationsByThreadId.keys().next().value;
        if (typeof oldestThreadId === "string") {
          this.pendingSubAgentNotificationsByThreadId.delete(oldestThreadId);
        }
      }
      pending = [];
      this.pendingSubAgentNotificationsByThreadId.set(threadId, pending);
    }
    if (pending.length >= MAX_PENDING_SUB_AGENT_NOTIFICATIONS_PER_THREAD) {
      pending.shift();
    }
    pending.push(parsed);
  }

  private async replayPendingSubAgentNotifications(threadIds: readonly string[]): Promise<void> {
    for (const threadId of threadIds) {
      const pending = this.pendingSubAgentNotificationsByThreadId.get(threadId);
      if (!pending) {
        continue;
      }
      this.pendingSubAgentNotificationsByThreadId.delete(threadId);
      const callId = this.subAgentCallIdByChildThreadId.get(threadId);
      if (!callId) {
        continue;
      }
      for (const parsed of pending) {
        await this.dispatchSubAgentNotification(parsed, callId);
      }
    }
  }

  private handleThreadStateNotification(parsed: ParsedAgentCoreNotification): boolean {
    switch (parsed.kind) {
      case "context_compacted":
        this.handleContextCompactedNotification(parsed);
        return true;
      case "thread_rolled_back":
        this.handleThreadRolledBackNotification(parsed);
        return true;
      default:
        return false;
    }
  }

  private traceParsedNotification(
    method: string,
    params: unknown,
    parsed: z.infer<typeof AgentCoreNotificationSchema>,
  ): void {
    this.logger.trace(
      {
        agentId: this.agentId,
        provider: AGENT_CORE_PROVIDER,
        sessionId: this.currentThreadId,
        turnId: this.activeForegroundTurnId ?? undefined,
        method,
        params,
        parsed,
      },
      "provider.agent_core.parsed_event",
    );
  }

  private getSubAgentCallIdForThread(threadId: string | null | undefined): string | null {
    if (!threadId || threadId === this.currentThreadId) {
      return null;
    }
    return this.subAgentCallIdByChildThreadId.get(threadId) ?? null;
  }

  private registerSubAgentToolCall(params: {
    timelineItem: ToolCallTimelineItem;
    rawItem: { [key: string]: unknown };
    childThreadIds: readonly string[];
    parentCallId: string | null;
    parentSubagentId: string | null;
    deferUpsert?: boolean;
  }): string[] {
    const { timelineItem, rawItem, parentCallId, parentSubagentId } = params;
    if (timelineItem.detail.type !== "sub_agent") {
      return [];
    }

    const existing = this.subAgentCallsByCallId.get(timelineItem.callId);
    const state: AgentCoreSubAgentCallState =
      existing ??
      ({
        callId: timelineItem.callId,
        toolCall: timelineItem,
        parentCallId,
        parentSubagentId,
        activityItemIds: new Set<string>(),
        pendingCommandOutputDeltas: new Map<string, string[]>(),
        pendingFileChangeOutputDeltas: new Map<string, string[]>(),
        childThreadIds: new Set<string>(),
      } satisfies AgentCoreSubAgentCallState);

    state.toolCall = timelineItem;
    state.parentCallId ??= parentCallId;
    state.parentSubagentId ??= parentSubagentId;
    const activity = readAgentCoreSubAgentActivity(rawItem);
    if (activity?.id) {
      state.activityItemIds.add(activity.id);
    }
    this.subAgentCallsByCallId.set(timelineItem.callId, state);

    const childThreadIds = Array.from(new Set(params.childThreadIds)).filter(
      (threadId) => threadId !== this.currentThreadId,
    );
    for (const receiverThreadId of childThreadIds) {
      const owningCallId = this.subAgentCallIdByChildThreadId.get(receiverThreadId);
      if (owningCallId && owningCallId !== timelineItem.callId) {
        continue;
      }
      this.subAgentCallIdByChildThreadId.set(receiverThreadId, timelineItem.callId);
      state.childThreadIds.add(receiverThreadId);
      if (!params.deferUpsert) {
        this.emitProviderSubagentUpsert(receiverThreadId, state, timelineItem.status);
      }
    }
    return childThreadIds;
  }

  private handleRegisteredCollabAgentControl(
    rawItem: { [key: string]: unknown },
    control: AgentCoreCollabAgentControl,
  ): boolean {
    if (control.kind === "submission") return false;
    for (const update of control.updates) {
      const callId = this.subAgentCallIdByChildThreadId.get(update.threadId);
      if (!callId) continue;
      const state = this.subAgentCallsByCallId.get(callId);
      if (!state) continue;
      const status = resolveAgentCoreCollabAgentUpdate(state.toolCall.status, update);
      if (status !== state.toolCall.status) {
        this.emitSubAgentActivityUpdate(callId, status);
      }
    }
    // A control rendered at start must also render its completion, even if
    // Agent Core's final result lists fewer receivers than its started record.
    const hasOwnCard = typeof rawItem.id === "string" && this.subAgentCallsByCallId.has(rawItem.id);
    return (
      !hasOwnCard &&
      control.childThreadIds.length > 0 &&
      control.childThreadIds.every((id) => this.subAgentCallIdByChildThreadId.has(id))
    );
  }

  private handleRegisteredSubAgentActivity(rawItem: { [key: string]: unknown }): boolean {
    const control = readAgentCoreCollabAgentControl(rawItem);
    if (control) {
      return this.handleRegisteredCollabAgentControl(rawItem, control);
    }
    const activity = readAgentCoreSubAgentActivity(rawItem);
    if (!activity) {
      return false;
    }
    const callId = this.subAgentCallIdByChildThreadId.get(activity.agentThreadId);
    if (!callId) {
      return false;
    }
    const state = this.subAgentCallsByCallId.get(callId);
    if (!state) {
      return false;
    }
    if (activity.id && state.activityItemIds.has(activity.id)) {
      return true;
    }
    if (activity.id) {
      state.activityItemIds.add(activity.id);
    }
    const activityToolCall = mapAgentCoreToolCallFromThreadItem(rawItem, {
      cwd: this.config.cwd ?? null,
    });
    const subAgentType =
      activityToolCall?.detail.type === "sub_agent"
        ? activityToolCall.detail.subAgentType
        : undefined;
    let nextStatus: ToolCallTimelineItem["status"] | undefined = "running";
    if (activity.kind === "interrupted") {
      nextStatus = "canceled";
    } else if (isTerminalSubAgentStatus(state.toolCall.status)) {
      nextStatus = undefined;
    }
    this.emitSubAgentActivityUpdate(callId, nextStatus, { subAgentType });
    return true;
  }

  private handleCompletedContextCompactionItem(item: {
    id?: string;
    type?: string;
    [key: string]: unknown;
  }): boolean {
    if (!this.isContextCompactionItem(item)) {
      return false;
    }
    const consumedPendingCompaction = this.consumePendingRootCompaction(item.id);
    const hasDifferentPendingCompaction =
      this.pendingRootCompactionItemIds.size > 0 || this.pendingAnonymousRootCompactions > 0;
    const isLateCompletionForOlderItem =
      item.id !== undefined &&
      consumedPendingCompaction === undefined &&
      hasDifferentPendingCompaction;
    if (isLateCompletionForOlderItem) {
      return true;
    }
    if (this.unpairedCompactionNotificationCompletions > 0) {
      this.unpairedCompactionNotificationCompletions -= 1;
      return true;
    }
    this.emitEvent({
      type: "timeline",
      provider: AGENT_CORE_PROVIDER,
      item: this.createContextCompactionTimelineItem("completed", item.id),
    });
    this.unpairedCompactionItemCompletions += 1;
    return true;
  }

  private handleCompletedSpecialItem(
    parsed: Extract<ParsedAgentCoreNotification, { kind: "item_completed" }>,
    childSubAgentCallId: string | null,
  ): boolean {
    if (
      childSubAgentCallId &&
      parsed.threadId &&
      this.handleSubAgentContextCompactionItem(
        childSubAgentCallId,
        parsed.threadId,
        parsed.item,
        "completed",
      )
    ) {
      return true;
    }
    return (
      this.handleCompletedContextCompactionItem(parsed.item) ||
      this.handleRegisteredSubAgentActivity(parsed.item)
    );
  }

  private emitAgentCoreToolTimelineItem(
    timelineItem: ToolCallTimelineItem,
    subAgentCallId: string | null,
    childThreadId?: string | null,
  ): void {
    if (!subAgentCallId) {
      this.emitEvent({ type: "timeline", provider: AGENT_CORE_PROVIDER, item: timelineItem });
      return;
    }
    const state = this.subAgentCallsByCallId.get(subAgentCallId);
    if (state) {
      const targetThreadIds = childThreadId ? [childThreadId] : state.childThreadIds;
      for (const targetThreadId of targetThreadIds) {
        this.emitProviderSubagentTimeline(targetThreadId, timelineItem);
      }
    }
    this.emitSubAgentActivityUpdate(
      subAgentCallId,
      timelineItem.status === "running" ? "running" : undefined,
    );
  }

  private emitSubAgentActivityUpdate(
    callId: string,
    status?: ToolCallTimelineItem["status"],
    options?: { reopen?: boolean; subAgentType?: string },
  ): void {
    const state = this.subAgentCallsByCallId.get(callId);
    if (!state || state.toolCall.detail.type !== "sub_agent") {
      return;
    }
    let resolvedStatus = status ?? state.toolCall.status;
    if (
      status === "running" &&
      !options?.reopen &&
      isTerminalSubAgentStatus(state.toolCall.status)
    ) {
      resolvedStatus = state.toolCall.status;
    }
    const baseToolCall = options?.subAgentType
      ? {
          ...state.toolCall,
          detail: { ...state.toolCall.detail, subAgentType: options.subAgentType },
        }
      : state.toolCall;
    const nextToolCall: ToolCallTimelineItem =
      resolvedStatus === "failed"
        ? {
            ...baseToolCall,
            status: "failed",
            error: state.toolCall.error ?? { message: "Sub-agent failed" },
          }
        : {
            ...baseToolCall,
            status: resolvedStatus,
            error: null,
          };
    // The card is a launch marker: the child's activity streams to its own timeline, so the card
    // is re-sent only when its status or label changes.
    const cardChanged = !isDeepStrictEqual(nextToolCall, state.toolCall);
    state.toolCall = nextToolCall;
    for (const childThreadId of state.childThreadIds) {
      this.emitProviderSubagentUpsert(childThreadId, state, resolvedStatus);
    }
    if (!cardChanged || (state.parentCallId && state.parentCallId !== callId)) {
      return;
    }
    this.emitEvent({ type: "timeline", provider: AGENT_CORE_PROVIDER, item: nextToolCall });
  }

  private emitProviderSubagentUpsert(
    childThreadId: string,
    state: AgentCoreSubAgentCallState,
    status: ToolCallTimelineItem["status"],
  ): void {
    const detail = state.toolCall.detail;
    if (detail.type !== "sub_agent") {
      return;
    }
    let providerStatus: "running" | "completed" | "failed" | "canceled" = "running";
    if (status === "completed") {
      providerStatus = "completed";
    } else if (status === "failed") {
      providerStatus = "failed";
    } else if (status === "canceled") {
      providerStatus = "canceled";
    }
    this.emitEvent({
      type: "provider_subagent",
      provider: AGENT_CORE_PROVIDER,
      event: {
        type: "upsert",
        id: childThreadId,
        title: detail.subAgentType ?? "Agent Core subagent",
        description: detail.description ?? null,
        status: providerStatus,
        toolCallId: state.callId,
        parentSubagentId: state.parentSubagentId,
      },
    });
  }

  private emitProviderSubagentTimeline(
    childThreadId: string,
    item: AgentTimelineItem,
    timestamp?: string,
  ): void {
    this.emitEvent({
      type: "provider_subagent",
      provider: AGENT_CORE_PROVIDER,
      event: {
        type: "timeline",
        id: childThreadId,
        item,
        ...(timestamp ? { timestamp } : {}),
      },
    });
  }

  private emitCompletedProviderSubagentItem(
    parsed: Extract<ParsedAgentCoreNotification, { kind: "item_completed" }>,
    timelineItem: AgentTimelineItem,
  ): void {
    const itemId = parsed.item.id;
    if (!parsed.threadId) return;
    if (timelineItem.type === "assistant_message" && itemId) {
      const streamedText = this.pendingAgentMessages.get(itemId);
      if (streamedText !== undefined) {
        const suffix = this.buildMissingFinalTextSuffix(timelineItem, streamedText);
        if (suffix) this.emitProviderSubagentTimeline(parsed.threadId, suffix);
        return;
      }
    }
    if (timelineItem.type === "reasoning" && itemId) {
      const streamedText = this.pendingReasoning.get(itemId)?.join("");
      if (streamedText !== undefined) {
        const suffix = this.buildMissingFinalTextSuffix(timelineItem, streamedText);
        if (suffix) this.emitProviderSubagentTimeline(parsed.threadId, suffix);
        return;
      }
    }
    this.emitProviderSubagentTimeline(parsed.threadId, timelineItem);
  }

  private emitStartedProviderSubagentItem(
    threadId: string | null,
    timelineItem: AgentTimelineItem,
  ): void {
    if (threadId) {
      this.emitProviderSubagentTimeline(threadId, timelineItem);
    }
  }

  private emitProviderSubagentTimelineItems(
    threadId: string | null,
    timelineItems: readonly AgentTimelineItem[],
  ): void {
    if (!threadId) {
      return;
    }
    for (const timelineItem of timelineItems) {
      this.emitProviderSubagentTimeline(threadId, timelineItem);
    }
  }

  private handleSubAgentChildItemCompleted(
    callId: string,
    itemId: string | undefined,
    timelineItem: AgentTimelineItem,
  ): void {
    this.applyBufferedDeltaTextToTimelineItem(timelineItem, itemId);
    if (itemId) {
      this.pendingAgentMessages.delete(itemId);
      this.pendingReasoning.delete(itemId);
      this.pendingCommandOutputDeltas.delete(itemId);
      this.pendingFileChangeOutputDeltas.delete(itemId);
    }
    this.emitSubAgentActivityUpdate(callId);
  }

  private handleSubAgentContextCompactionItem(
    callId: string,
    childThreadId: string,
    item: { id?: string; type?: string; [key: string]: unknown },
    status: "loading" | "completed",
  ): boolean {
    if (!this.isContextCompactionItem(item)) {
      return false;
    }
    if (status === "loading") {
      this.pendingChildCompactionThreadIds.add(childThreadId);
      this.emitProviderSubagentTimeline(childThreadId, { type: "compaction", status });
    } else {
      this.settleChildCompaction(childThreadId);
    }
    this.emitSubAgentActivityUpdate(callId);
    return true;
  }

  private settleChildCompaction(childThreadId: string): void {
    if (this.pendingChildCompactionThreadIds.delete(childThreadId)) {
      this.emitProviderSubagentTimeline(childThreadId, { type: "compaction", status: "completed" });
    }
  }

  private shouldSkipCompletedThreadItem(
    timelineItem: AgentTimelineItem,
    normalizedItemType: string | undefined,
    itemId: string | undefined,
  ): boolean {
    // For commandExecution items, the app-server event is authoritative.
    if (timelineItem.type === "tool_call" && normalizedItemType === "commandExecution") {
      const callId = timelineItem.callId || itemId;
      return Boolean(callId && this.emittedExecCommandCompletedCallIds.has(callId));
    }
    return Boolean(itemId && this.emittedItemCompletedIds.has(itemId));
  }

  private handleAgentCoreDeltaNotification(
    parsed: AgentCoreDeltaNotification,
    routedSubAgentCallId: string | null = null,
  ): void {
    if (parsed.kind === "agent_message_delta") {
      const prev = this.pendingAgentMessages.get(parsed.itemId) ?? "";
      const text = prev + parsed.delta;
      this.pendingAgentMessages.set(parsed.itemId, text);
      const subAgentCallId = this.getSubAgentCallIdForThread(parsed.threadId);
      if (subAgentCallId) {
        if (parsed.threadId) {
          this.emitProviderSubagentTimeline(parsed.threadId, {
            type: "assistant_message",
            messageId: parsed.itemId,
            text: parsed.delta,
          });
        }
        this.emitSubAgentActivityUpdate(subAgentCallId, "running");
        return;
      }
      const isFirstDeltaForItem = prev.length === 0;
      this.emitEvent({
        type: "timeline",
        provider: AGENT_CORE_PROVIDER,
        item: {
          type: "assistant_message",
          messageId: parsed.itemId,
          text:
            isFirstDeltaForItem && this.pendingAssistantMessageBoundary
              ? `${ASSISTANT_MESSAGE_BOUNDARY_MARKDOWN}${parsed.delta}`
              : parsed.delta,
        },
      });
      if (isFirstDeltaForItem) {
        this.pendingAssistantMessageBoundary = false;
      }
      return;
    }
    if (parsed.kind === "reasoning_delta") {
      const prev = this.pendingReasoning.get(parsed.itemId) ?? [];
      prev.push(parsed.delta);
      this.pendingReasoning.set(parsed.itemId, prev);
      const subAgentCallId = this.getSubAgentCallIdForThread(parsed.threadId);
      if (subAgentCallId) {
        if (parsed.threadId) {
          this.emitProviderSubagentTimeline(parsed.threadId, {
            type: "reasoning",
            text: parsed.delta,
          });
        }
        this.emitSubAgentActivityUpdate(subAgentCallId, "running");
        return;
      }
      this.emitEvent({
        type: "timeline",
        provider: AGENT_CORE_PROVIDER,
        item: { type: "reasoning", text: parsed.delta },
      });
      return;
    }
    if (parsed.kind === "exec_command_output_delta") {
      const outputDeltas = routedSubAgentCallId
        ? this.subAgentCallsByCallId.get(routedSubAgentCallId)?.pendingCommandOutputDeltas
        : this.pendingCommandOutputDeltas;
      if (!outputDeltas) {
        return;
      }
      this.appendOutputDeltaChunk(outputDeltas, parsed.callId, parsed.chunk, {
        decodeBase64: true,
      });
      return;
    }
    const outputDeltas = routedSubAgentCallId
      ? this.subAgentCallsByCallId.get(routedSubAgentCallId)?.pendingFileChangeOutputDeltas
      : this.pendingFileChangeOutputDeltas;
    if (outputDeltas) {
      this.appendOutputDeltaChunk(outputDeltas, parsed.itemId, parsed.delta);
    }
  }

  private handleThreadStartedNotification(
    parsed: Extract<ParsedAgentCoreNotification, { kind: "thread_started" }>,
  ): void {
    this.currentThreadId = parsed.threadId;
    this.background.changed(this.currentThreadId);
    this.emitEvent({
      type: "thread_started",
      provider: AGENT_CORE_PROVIDER,
      sessionId: parsed.threadId,
    });
  }

  private handleTurnStartedNotification(
    parsed: Extract<ParsedAgentCoreNotification, { kind: "turn_started" }>,
  ): void {
    const subAgentCallId = this.getSubAgentCallIdForThread(parsed.threadId);
    if (subAgentCallId) {
      this.emitSubAgentActivityUpdate(subAgentCallId, "running", { reopen: true });
      return;
    }
    this.markCurrentThreadSaved(parsed.threadId);
    this.acceptedTurnId = null;
    this.currentTurnId = parsed.turnId;
    if (this.resolveForegroundSettlement !== null) {
      this.getTurnTerminalRecord(parsed.turnId).interruptAccepted = true;
    }
    const pendingIdentification = this.pendingForegroundTurnIdentification;
    if (
      pendingIdentification &&
      pendingIdentification.foregroundTurnId === this.activeForegroundTurnId
    ) {
      pendingIdentification.resolve(parsed.turnId);
      this.pendingForegroundTurnIdentification = null;
    }
    this.resetTurnTrackingState();
    this.emitEvent({ type: "turn_started", provider: AGENT_CORE_PROVIDER });
  }

  // Agent Core has written the rollout by the time it announces a thread's turn, including a
  // goal's or a compaction's. From here on the thread can be reported and resumed.
  private markCurrentThreadSaved(threadId: string | null): void {
    const current = this.currentThreadId;
    if (!current || (threadId !== null && threadId !== current)) return;
    if (this.savedThreadId === current) return;
    this.savedThreadId = current;
    this.cachedRuntimeInfo = null;
    this.emitEvent({ type: "thread_started", provider: AGENT_CORE_PROVIDER, sessionId: current });
  }

  private handleTurnCompletedNotification(
    parsed: Extract<ParsedAgentCoreNotification, { kind: "turn_completed" }>,
  ): void {
    const subAgentCallId = this.getSubAgentCallIdForThread(parsed.threadId);
    if (subAgentCallId) {
      if (parsed.threadId) this.settleChildCompaction(parsed.threadId);
      let status: ToolCallTimelineItem["status"] = "completed";
      if (parsed.status === "failed") {
        status = "failed";
      } else if (parsed.status === "interrupted") {
        status = "canceled";
      }
      this.emitSubAgentActivityUpdate(subAgentCallId, status);
      return;
    }
    this.completePendingRootCompactions();
    // What a turn that was not interrupted leaves running, it left on purpose; no later
    // interrupt may end it.
    if (parsed.status !== "interrupted" && this.currentTurnId) {
      this.terminalProcessIdsByTurnId.delete(this.currentTurnId);
    }
    if (parsed.status === "failed") {
      const error = parsed.errorMessage ?? "Agent Core turn failed";
      this.settleStreamRetry({ status: "failed", error });
      this.emitEvent({ type: "turn_failed", provider: AGENT_CORE_PROVIDER, error });
    } else if (parsed.status === "interrupted") {
      this.finishInterruptedTurn();
      return;
    } else {
      this.settleStreamRetry({ status: "completed" });
      if (this.planModeEnabled && this.latestPlanResult?.text) {
        this.emitSyntheticPlanApprovalRequest(this.latestPlanResult.text);
      }
      this.emitEvent({
        type: "turn_completed",
        provider: AGENT_CORE_PROVIDER,
        usage: this.latestUsage,
      });
    }
    this.clearForegroundTurn();
  }

  private finishInterruptedTurn(): void {
    const turnId = this.activeForegroundTurnId ?? undefined;
    const resolveSettlement = this.resolveForegroundSettlement;
    this.settleStreamRetry({ status: "canceled" });
    this.dismissInterruptedAsyncQuestions();
    this.clearForegroundTurnFields();
    this.emitEvent({
      type: "turn_canceled",
      provider: AGENT_CORE_PROVIDER,
      reason: "interrupted",
      turnId,
    });
    resolveSettlement?.();
  }

  private clearForegroundTurn(): void {
    const resolveSettlement = this.resolveForegroundSettlement;
    this.clearForegroundTurnFields();
    resolveSettlement?.();
  }

  private clearForegroundTurnFields(): void {
    this.activeForegroundTurnId = null;
    this.activeClientMessageId = null;
    this.acceptedTurnId = null;
    this.currentTurnId = null;
    this.pendingForegroundTurnIdentification?.resolve(null);
    this.pendingForegroundTurnIdentification = null;
    this.pendingSubAgentNotificationsByThreadId.clear();
    this.resetTurnTrackingState();
  }

  private handleTurnErrorNotification(
    parsed: Extract<ParsedAgentCoreNotification, { kind: "turn_error" }>,
  ): void {
    // A final error is followed by `turn/completed`, which reports it as the turn's failure.
    if (!parsed.willRetry) {
      return;
    }
    this.activeStreamRetry = {
      callId: this.activeStreamRetry?.callId ?? `agent_core-retry:${randomUUID()}`,
      message: parsed.message,
      details: parsed.details,
    };
    this.emitEvent({
      type: "timeline",
      provider: AGENT_CORE_PROVIDER,
      item: mapAgentCoreStreamRetryToStatusLine(this.activeStreamRetry, { status: "running" }),
    });
  }

  private handleWarningNotification(
    parsed: Extract<ParsedAgentCoreNotification, { kind: "warning" }>,
  ): void {
    // Agent Core repeats some warnings on every turn, such as missing metadata for a custom model.
    if (this.shownWarningMessages.has(parsed.message)) {
      return;
    }
    this.shownWarningMessages.add(parsed.message);
    this.emitEvent({
      type: "timeline",
      provider: AGENT_CORE_PROVIDER,
      item: { type: "notification", level: "warning", message: parsed.message },
    });
  }

  private settleStreamRetry(outcome: AgentCoreStreamRetryOutcome): void {
    const retry = this.activeStreamRetry;
    if (!retry) {
      return;
    }
    this.activeStreamRetry = null;
    this.emitEvent({
      type: "timeline",
      provider: AGENT_CORE_PROVIDER,
      item: mapAgentCoreStreamRetryToStatusLine(retry, outcome),
    });
  }

  private resetTurnTrackingState(): void {
    this.latestPlanResult = null;
    this.emittedItemStartedIds.clear();
    this.emittedItemCompletedIds.clear();
    this.emittedProviderSubagentUserMessageKeys.clear();
    this.emittedExecCommandStartedCallIds.clear();
    this.emittedExecCommandCompletedCallIds.clear();
    this.pendingAgentMessages.clear();
    this.pendingReasoning.clear();
    this.pendingCommandOutputDeltas.clear();
    this.pendingFileChangeOutputDeltas.clear();
    this.deniedItemErrors.clear();
    this.pendingToolCallDetails.clear();
    this.pendingAssistantMessageBoundary = false;
    this.warnedIncompleteEditToolCallIds.clear();
    this.pendingRootCompactionItemIds.clear();
    this.pendingAnonymousRootCompactions = 0;
    this.unpairedCompactionNotificationCompletions = 0;
    this.unpairedCompactionItemCompletions = 0;
  }

  private handleUsageNotification(parsed: ParsedAgentCoreNotification): boolean {
    if (parsed.kind === "token_usage_updated") {
      this.handleTokenUsageUpdatedNotification(parsed);
      return true;
    }
    if (parsed.kind === "rate_limits_updated") {
      this.handleRateLimitsUpdatedNotification(parsed);
      return true;
    }
    return false;
  }

  private handleRateLimitsUpdatedNotification(
    parsed: Extract<ParsedAgentCoreNotification, { kind: "rate_limits_updated" }>,
  ): void {
    const observed = readAgentCoreRateLimitUsage(parsed.rateLimits);
    if (!observed || (observed.windows.length === 0 && observed.balances.length === 0)) return;
    this.emitEvent({
      type: "usage_observed",
      provider: AGENT_CORE_PROVIDER,
      sourceId: AGENT_CORE_USAGE_SOURCE_ID,
      windows: observed.windows,
      ...(observed.balances.length > 0 ? { balances: observed.balances } : {}),
      ...(observed.planLabel ? { planLabel: observed.planLabel } : {}),
    });
  }

  private handlePlanUpdatedNotification(
    parsed: Extract<ParsedAgentCoreNotification, { kind: "plan_updated" }>,
  ): void {
    if (!this.planModeEnabled) {
      this.emitEvent({
        type: "timeline",
        provider: AGENT_CORE_PROVIDER,
        item: mapAgentCorePlanUpdateToTodo(parsed.plan),
      });
      return;
    }
    const timelineItem = mapAgentCorePlanToToolCall({
      callId: `plan:${this.currentTurnId ?? this.currentThreadId ?? "current"}`,
      text: planStepsToMarkdown(
        parsed.plan.map((entry) => ({
          step: entry.step ?? "",
          status: entry.status ?? "pending",
        })),
      ),
    });
    if (timelineItem) {
      this.rememberPlanResult(timelineItem);
      // Older Agent Core app-server builds reported Plan-mode proposals through
      // turn/plan/updated. Retain that compatibility path only while Plan mode is active.
      return;
    }
  }

  private handleTokenUsageUpdatedNotification(
    parsed: Extract<ParsedAgentCoreNotification, { kind: "token_usage_updated" }>,
  ): void {
    this.latestUsage = toAgentUsage(parsed.tokenUsage);
    if (this.latestUsage) {
      this.notifySubscribers({
        type: "usage_updated",
        provider: AGENT_CORE_PROVIDER,
        usage: this.latestUsage,
      });
    }
  }

  private resolveContextCompactionTrigger(itemId?: string): "auto" | "manual" | undefined {
    if (itemId) {
      const known = this.compactionTriggerByItemId.get(itemId);
      if (known) {
        return known;
      }
    }
    if (this.pendingManualCompactionStarts > 0) {
      this.pendingManualCompactionStarts -= 1;
      return "manual";
    }
    return undefined;
  }

  private trackPendingRootCompaction(itemId?: string): void {
    if (itemId) {
      this.pendingRootCompactionItemIds.add(itemId);
      return;
    }
    this.pendingAnonymousRootCompactions += 1;
  }

  private consumePendingRootCompaction(itemId?: string): ConsumedRootCompaction | undefined {
    if (itemId) {
      if (this.pendingRootCompactionItemIds.delete(itemId)) {
        return { itemId };
      }
      if (
        this.pendingRootCompactionItemIds.size === 0 &&
        this.pendingAnonymousRootCompactions > 0
      ) {
        this.pendingAnonymousRootCompactions -= 1;
        return {};
      }
      return undefined;
    }
    const pendingItemId = this.pendingRootCompactionItemIds.values().next().value;
    if (typeof pendingItemId === "string") {
      this.pendingRootCompactionItemIds.delete(pendingItemId);
      return { itemId: pendingItemId };
    }
    if (this.pendingAnonymousRootCompactions > 0) {
      this.pendingAnonymousRootCompactions -= 1;
      return {};
    }
    return undefined;
  }

  private completePendingRootCompactions(): void {
    // Some Agent Core builds end a turn without completing the contextCompaction
    // item. Close every loading timeline row before emitting the terminal turn.
    for (const itemId of this.pendingRootCompactionItemIds) {
      this.emitEvent({
        type: "timeline",
        provider: AGENT_CORE_PROVIDER,
        item: this.createContextCompactionTimelineItem("completed", itemId),
      });
    }
    for (let index = 0; index < this.pendingAnonymousRootCompactions; index += 1) {
      this.emitEvent({
        type: "timeline",
        provider: AGENT_CORE_PROVIDER,
        item: this.createContextCompactionTimelineItem("completed"),
      });
    }
    this.pendingRootCompactionItemIds.clear();
    this.pendingAnonymousRootCompactions = 0;
  }

  private createContextCompactionTimelineItem(
    status: "loading" | "completed",
    itemId?: string,
  ): Extract<AgentTimelineItem, { type: "compaction" }> {
    const trigger = this.resolveContextCompactionTrigger(itemId);
    if (itemId && trigger) {
      if (status === "loading") {
        this.compactionTriggerByItemId.set(itemId, trigger);
      } else {
        this.compactionTriggerByItemId.delete(itemId);
      }
    }
    return {
      type: "compaction",
      status,
      ...(trigger ? { trigger } : {}),
    };
  }

  private isContextCompactionItem(item: { type?: string; [key: string]: unknown }): boolean {
    return (
      normalizeAgentCoreThreadItemType(typeof item.type === "string" ? item.type : undefined) ===
      AGENT_CORE_CONTEXT_COMPACTION_TYPE
    );
  }

  private isUserMessageItem(item: { type?: string; [key: string]: unknown }): boolean {
    return (
      normalizeAgentCoreThreadItemType(typeof item.type === "string" ? item.type : undefined) ===
      "userMessage"
    );
  }

  private handleThreadRolledBackNotification(
    parsed: Extract<ParsedAgentCoreNotification, { kind: "thread_rolled_back" }>,
  ): void {
    this.truncateAgentCoreUserMessageTurns(parsed.numTurns);
  }

  private handleContextCompactedNotification(
    parsed: Extract<ParsedAgentCoreNotification, { kind: "context_compacted" }>,
  ): void {
    if (parsed.threadId !== this.currentThreadId) {
      return;
    }
    if (this.unpairedCompactionItemCompletions > 0) {
      this.unpairedCompactionItemCompletions -= 1;
      return;
    }
    const pendingItemId = this.consumePendingRootCompaction()?.itemId;
    this.unpairedCompactionNotificationCompletions += 1;
    this.emitEvent({
      type: "timeline",
      provider: AGENT_CORE_PROVIDER,
      item: this.createContextCompactionTimelineItem("completed", pendingItemId),
      ...(parsed.turnId ? { turnId: parsed.turnId } : {}),
    });
  }

  private handleExecCommandStartedNotification(
    parsed: Extract<ParsedAgentCoreNotification, { kind: "exec_command_started" }>,
    subAgentCallId: string | null = null,
  ): void {
    const outputDeltas = subAgentCallId
      ? this.subAgentCallsByCallId.get(subAgentCallId)?.pendingCommandOutputDeltas
      : this.pendingCommandOutputDeltas;
    if (!outputDeltas) {
      return;
    }
    if (parsed.callId && !subAgentCallId) {
      this.emittedExecCommandStartedCallIds.add(parsed.callId);
    }
    if (parsed.callId) {
      outputDeltas.delete(parsed.callId);
    }
    const timelineItem = mapAgentCoreExecNotificationToToolCall({
      callId: parsed.callId,
      command: parsed.command,
      cwd: parsed.cwd ?? this.config.cwd ?? null,
      running: true,
    });
    if (timelineItem) {
      this.emitAgentCoreToolTimelineItem(timelineItem, subAgentCallId, parsed.threadId);
    }
  }

  private handleExecCommandCompletedNotification(
    parsed: Extract<ParsedAgentCoreNotification, { kind: "exec_command_completed" }>,
    subAgentCallId: string | null = null,
  ): void {
    const outputDeltas = subAgentCallId
      ? this.subAgentCallsByCallId.get(subAgentCallId)?.pendingCommandOutputDeltas
      : this.pendingCommandOutputDeltas;
    if (!outputDeltas) {
      return;
    }
    const bufferedOutput = this.consumeOutputDelta(outputDeltas, parsed.callId);
    const resolvedOutput = parsed.output ?? bufferedOutput;
    if (!subAgentCallId) {
      this.rememberTerminalProcessForCommand(parsed.command, resolvedOutput);
    }
    const timelineItem = mapAgentCoreExecNotificationToToolCall({
      callId: parsed.callId,
      command: parsed.command,
      cwd: parsed.cwd ?? this.config.cwd ?? null,
      output: resolvedOutput,
      exitCode: parsed.exitCode,
      success: parsed.success,
      stderr: parsed.stderr,
      running: false,
    });
    if (timelineItem) {
      if (!subAgentCallId) {
        this.emittedExecCommandCompletedCallIds.add(timelineItem.callId);
      }
      this.emitAgentCoreToolTimelineItem(timelineItem, subAgentCallId, parsed.threadId);
    }
  }

  private handleTerminalInteractionNotification(
    parsed: Extract<ParsedAgentCoreNotification, { kind: "terminal_interaction" }>,
  ): void {
    const interactionKey = [parsed.processId ?? "", parsed.stdin ?? ""].join("\u0000");
    if (!this.shouldEmitTerminalInteractionKey(interactionKey)) {
      return;
    }
    const command =
      (parsed.processId ? this.terminalCommandByProcessId.get(parsed.processId) : undefined) ??
      null;
    const callId = this.createTerminalInteractionCallId(parsed.processId, parsed.callId);
    if (!command && parsed.processId) {
      const pendingInteractions =
        this.pendingUnlabeledTerminalInteractions.get(parsed.processId) ?? [];
      pendingInteractions.push({ callId, stdin: parsed.stdin });
      this.pendingUnlabeledTerminalInteractions.set(parsed.processId, pendingInteractions);
    }
    const timelineItem = mapAgentCoreTerminalInteractionToToolCall({
      callId,
      processId: parsed.processId,
      command,
      stdin: parsed.stdin,
    });
    this.emitEvent({ type: "timeline", provider: AGENT_CORE_PROVIDER, item: timelineItem });
  }

  private handlePatchApplyStartedNotification(
    parsed: Extract<ParsedAgentCoreNotification, { kind: "patch_apply_started" }>,
    subAgentCallId: string | null = null,
  ): void {
    const outputDeltas = subAgentCallId
      ? this.subAgentCallsByCallId.get(subAgentCallId)?.pendingFileChangeOutputDeltas
      : this.pendingFileChangeOutputDeltas;
    if (!outputDeltas) {
      return;
    }
    if (parsed.callId) {
      outputDeltas.delete(parsed.callId);
    }
    const timelineItem = mapAgentCorePatchNotificationToToolCall({
      callId: parsed.callId,
      changes: parsed.changes,
      cwd: this.config.cwd ?? null,
      running: true,
    });
    if (timelineItem) {
      this.warnOnIncompleteEditToolCall(timelineItem, "patch_apply_started", {
        callId: parsed.callId,
        changes: parsed.changes,
      });
      this.emitAgentCoreToolTimelineItem(timelineItem, subAgentCallId, parsed.threadId);
    }
  }

  private handlePatchApplyCompletedNotification(
    parsed: Extract<ParsedAgentCoreNotification, { kind: "patch_apply_completed" }>,
    subAgentCallId: string | null = null,
  ): void {
    const outputDeltas = subAgentCallId
      ? this.subAgentCallsByCallId.get(subAgentCallId)?.pendingFileChangeOutputDeltas
      : this.pendingFileChangeOutputDeltas;
    if (!outputDeltas) {
      return;
    }
    const bufferedOutput = this.consumeOutputDelta(outputDeltas, parsed.callId);
    const timelineItem = mapAgentCorePatchNotificationToToolCall({
      callId: parsed.callId,
      changes: parsed.changes,
      cwd: this.config.cwd ?? null,
      stdout: parsed.stdout ?? bufferedOutput,
      stderr: parsed.stderr,
      success: parsed.success,
      running: false,
    });
    if (timelineItem) {
      this.warnOnIncompleteEditToolCall(timelineItem, "patch_apply_completed", {
        callId: parsed.callId,
        changes: parsed.changes,
        stdout: parsed.stdout,
      });
      this.emitAgentCoreToolTimelineItem(timelineItem, subAgentCallId, parsed.threadId);
    }
  }

  private receiveAsyncQuestion(threadId: string | null, item: unknown): void {
    if (threadId !== this.currentThreadId) return;
    const request = this.asyncQuestions.receive(item);
    if (request)
      this.emitEvent({ type: "permission_requested", provider: AGENT_CORE_PROVIDER, request });
  }

  private dismissInterruptedAsyncQuestions(): void {
    const resolution: AgentPermissionResponse = { behavior: "deny", message: "Interrupted" };
    for (const request of this.asyncQuestions.pending()) {
      const prepared = this.asyncQuestions.prepareResponse(request.id, resolution);
      this.emitEvent({
        type: "timeline",
        provider: AGENT_CORE_PROVIDER,
        item: prepared.complete(),
      });
      this.emitEvent({
        type: "permission_resolved",
        provider: AGENT_CORE_PROVIDER,
        requestId: request.id,
        resolution,
      });
    }
  }

  private reconcileAsyncQuestionsAfterRewind(timeline: readonly PersistedTimelineEntry[]): void {
    const retainedIds = new Set(
      timeline.flatMap(({ item }) =>
        item.type === "tool_call" && item.name === "request_user_input_async" ? [item.callId] : [],
      ),
    );
    for (const requestId of this.asyncQuestions.retain(retainedIds)) {
      this.emitEvent({
        type: "permission_resolved",
        provider: AGENT_CORE_PROVIDER,
        requestId,
        resolution: { behavior: "deny", message: "Removed by rewind" },
      });
    }
  }

  private ownsNotificationTurn(turnId: string | null): boolean {
    return !this.closed && this.activeForegroundTurnId === turnId;
  }

  private async handleItemCompletedNotification(
    parsed: Extract<ParsedAgentCoreNotification, { kind: "item_completed" }>,
  ): Promise<void> {
    this.recordTurnTerminalProcess(parsed);
    // Agent Core emits mirrored lifecycle notifications through the legacy event API
    // and canonical `item/*`. Render ordinary items only from the canonical
    // channel, but accept a legacy-only child announcement so it can establish
    // the provider-subagent route.
    if (shouldIgnoreMirroredLifecycleItem(parsed.source, parsed.item)) {
      return;
    }
    if (parsed.item.id) {
      this.pendingToolCallDetails.delete(parsed.item.id);
    }
    this.receiveAsyncQuestion(parsed.threadId, parsed.item);
    if (this.isUserMessageItem(parsed.item)) {
      await this.handleUserMessageItem(parsed);
      return;
    }
    const childSubAgentCallId = this.getSubAgentCallIdForThread(parsed.threadId);
    if (this.handleCompletedSpecialItem(parsed, childSubAgentCallId)) {
      return;
    }
    const foregroundTurnId = this.activeForegroundTurnId;
    const timelineItem = await threadItemToTimeline(parsed.item, {
      includeUserMessage: false,
      cwd: this.config.cwd ?? null,
    });
    if (!timelineItem) {
      return;
    }
    const imageItems = await mcpToolResultImagesToTimeline(parsed.item);
    if (!this.ownsNotificationTurn(foregroundTurnId)) return;
    const registeredChildThreadIds =
      timelineItem.type === "tool_call"
        ? this.registerSubAgentToolCall({
            timelineItem,
            rawItem: parsed.item,
            childThreadIds: readAgentCoreSpawnedSubAgentThreadIds(parsed.item),
            parentCallId: childSubAgentCallId,
            parentSubagentId: resolveAgentCoreParentSubagentId(
              childSubAgentCallId,
              parsed.threadId,
            ),
          })
        : [];
    if (childSubAgentCallId) {
      this.emitCompletedProviderSubagentItem(parsed, timelineItem);
      this.handleSubAgentChildItemCompleted(childSubAgentCallId, parsed.item.id, timelineItem);
      this.emitProviderSubagentTimelineItems(parsed.threadId, imageItems);
      await this.replayPendingSubAgentNotifications(registeredChildThreadIds);
      return;
    }
    const normalizedItemType = normalizeAgentCoreThreadItemType(
      typeof parsed.item.type === "string" ? parsed.item.type : undefined,
    );
    const itemId = parsed.item.id;
    if (this.shouldSkipCompletedThreadItem(timelineItem, normalizedItemType, itemId)) {
      await this.replayPendingSubAgentNotifications(registeredChildThreadIds);
      return;
    }
    if (this.consumeStreamedTextCompletion(timelineItem, itemId)) {
      if (timelineItem.type === "assistant_message") {
        this.pendingAssistantMessageBoundary = true;
      }
      this.emittedItemCompletedIds.add(itemId);
      this.emittedItemStartedIds.delete(itemId);
      await this.replayPendingSubAgentNotifications(registeredChildThreadIds);
      return;
    }
    this.applyBufferedDeltaTextToTimelineItem(timelineItem, itemId);
    if (timelineItem.type === "tool_call") {
      if (timelineItem.detail.type === "plan") {
        this.rememberPlanResult(timelineItem);
        // Agent Core can surface plans both as turn/plan updates and as completed
        // thread items. In plan mode, approval owns the visible plan card.
        if (this.planModeEnabled) {
          return;
        }
      }
      this.warnOnIncompleteEditToolCall(timelineItem, "item_completed", parsed.item);
      this.keepDenialReason(timelineItem, itemId);
    }
    this.emitEvent({ type: "timeline", provider: AGENT_CORE_PROVIDER, item: timelineItem });
    if (timelineItem.type === "assistant_message") {
      this.pendingAssistantMessageBoundary = true;
    }
    for (const imageItem of imageItems) {
      this.emitEvent({ type: "timeline", provider: AGENT_CORE_PROVIDER, item: imageItem });
      this.pendingAssistantMessageBoundary = true;
    }
    if (itemId) {
      this.emittedItemCompletedIds.add(itemId);
      this.emittedItemStartedIds.delete(itemId);
      this.pendingCommandOutputDeltas.delete(itemId);
      this.pendingFileChangeOutputDeltas.delete(itemId);
      this.deniedItemErrors.delete(itemId);
    }
    await this.replayPendingSubAgentNotifications(registeredChildThreadIds);
  }

  // Agent Core settles a declined item without a reason; keep the one the user denied it with.
  private keepDenialReason(
    timelineItem: ToolCallTimelineItem,
    itemId: string | null | undefined,
  ): void {
    const error = itemId ? this.deniedItemErrors.get(itemId) : undefined;
    if (error && timelineItem.status === "failed") {
      timelineItem.error = error;
    }
  }

  private consumeStreamedTextCompletion(
    timelineItem: AgentTimelineItem,
    itemId: string | null | undefined,
  ): itemId is string {
    if (!itemId) {
      return false;
    }
    if (timelineItem.type === "assistant_message" && this.pendingAgentMessages.has(itemId)) {
      const streamedText = this.pendingAgentMessages.get(itemId) ?? "";
      this.pendingAgentMessages.delete(itemId);
      this.emitMissingFinalTextSuffix(timelineItem, streamedText);
      return true;
    }
    if (timelineItem.type === "reasoning" && this.pendingReasoning.has(itemId)) {
      const streamedText = this.pendingReasoning.get(itemId)?.join("") ?? "";
      this.pendingReasoning.delete(itemId);
      this.emitMissingFinalTextSuffix(timelineItem, streamedText);
      return true;
    }
    return false;
  }

  private emitMissingFinalTextSuffix(
    timelineItem: Extract<AgentTimelineItem, { type: "assistant_message" | "reasoning" }>,
    streamedText: string,
  ): void {
    const item = this.buildMissingFinalTextSuffix(timelineItem, streamedText);
    if (item) this.emitEvent({ type: "timeline", provider: AGENT_CORE_PROVIDER, item });
  }

  private buildMissingFinalTextSuffix(
    timelineItem: Extract<AgentTimelineItem, { type: "assistant_message" | "reasoning" }>,
    streamedText: string,
  ): AgentTimelineItem | null {
    if (!timelineItem.text.startsWith(streamedText)) return timelineItem;
    const suffix = timelineItem.text.slice(streamedText.length);
    if (!suffix) return null;
    return timelineItem.type === "assistant_message"
      ? {
          type: timelineItem.type,
          text: suffix,
          ...(timelineItem.messageId ? { messageId: timelineItem.messageId } : {}),
        }
      : { type: timelineItem.type, text: suffix };
  }

  private applyBufferedDeltaTextToTimelineItem(
    timelineItem: AgentTimelineItem,
    itemId: string | null | undefined,
  ): void {
    if (!itemId) {
      return;
    }
    if (timelineItem.type === "assistant_message") {
      const buffered = this.pendingAgentMessages.get(itemId);
      if (buffered && buffered.length > 0) {
        if (!timelineItem.text.startsWith(buffered)) timelineItem.text = buffered;
      }
      return;
    }
    if (timelineItem.type === "reasoning") {
      const buffered = this.pendingReasoning.get(itemId);
      if (buffered && buffered.length > 0) {
        const streamedText = buffered.join("");
        if (!timelineItem.text.startsWith(streamedText)) timelineItem.text = streamedText;
      }
    }
  }

  private async handleItemStartedNotification(
    parsed: Extract<ParsedAgentCoreNotification, { kind: "item_started" }>,
  ): Promise<void> {
    this.recordTurnTerminalProcess(parsed);
    if (shouldIgnoreMirroredLifecycleItem(parsed.source, parsed.item)) {
      return;
    }
    if (this.isUserMessageItem(parsed.item)) {
      await this.handleUserMessageItem(parsed);
      return;
    }
    const childSubAgentCallId = this.getSubAgentCallIdForThread(parsed.threadId);
    if (
      childSubAgentCallId &&
      parsed.threadId &&
      this.handleSubAgentContextCompactionItem(
        childSubAgentCallId,
        parsed.threadId,
        parsed.item,
        "loading",
      )
    ) {
      return;
    }
    if (this.isContextCompactionItem(parsed.item)) {
      this.trackPendingRootCompaction(parsed.item.id);
      this.emitEvent({
        type: "timeline",
        provider: AGENT_CORE_PROVIDER,
        item: this.createContextCompactionTimelineItem("loading", parsed.item.id),
      });
      return;
    }
    if (this.handleRegisteredSubAgentActivity(parsed.item)) {
      return;
    }
    const timelineItem = await threadItemToTimeline(parsed.item, {
      includeUserMessage: false,
      cwd: this.config.cwd ?? null,
    });
    if (!timelineItem || timelineItem.type !== "tool_call") {
      return;
    }
    this.pendingToolCallDetails.set(timelineItem.callId, timelineItem.detail);
    const registeredChildThreadIds = this.registerSubAgentToolCall({
      timelineItem,
      rawItem: parsed.item,
      childThreadIds: readAgentCoreSpawnedSubAgentThreadIds(parsed.item),
      parentCallId: childSubAgentCallId,
      parentSubagentId: resolveAgentCoreParentSubagentId(childSubAgentCallId, parsed.threadId),
    });
    if (childSubAgentCallId) {
      this.emitStartedProviderSubagentItem(parsed.threadId, timelineItem);
      this.emitSubAgentActivityUpdate(childSubAgentCallId, "running");
      await this.replayPendingSubAgentNotifications(registeredChildThreadIds);
      return;
    }
    const normalizedItemType = normalizeAgentCoreThreadItemType(
      typeof parsed.item.type === "string" ? parsed.item.type : undefined,
    );
    const itemId = parsed.item.id;
    if (normalizedItemType === "commandExecution") {
      this.rememberTerminalProcessForItem(parsed.item);
      const callId = timelineItem.callId || itemId;
      if (callId && this.emittedExecCommandStartedCallIds.has(callId)) {
        return;
      }
    }
    if (itemId && this.emittedItemStartedIds.has(itemId)) {
      return;
    }
    this.warnOnIncompleteEditToolCall(timelineItem, "item_started", parsed.item);
    this.emitEvent({ type: "timeline", provider: AGENT_CORE_PROVIDER, item: timelineItem });
    if (itemId) {
      this.emittedItemStartedIds.add(itemId);
      this.pendingCommandOutputDeltas.delete(itemId);
      this.pendingFileChangeOutputDeltas.delete(itemId);
    }
    await this.replayPendingSubAgentNotifications(registeredChildThreadIds);
  }

  private async handleUserMessageItem(
    parsed: Extract<ParsedAgentCoreNotification, { kind: "item_started" | "item_completed" }>,
  ): Promise<void> {
    const itemId = parsed.item.id;
    const timelineItem = await threadItemToTimeline(parsed.item, {
      includeUserMessage: true,
      cwd: this.config.cwd ?? null,
    });
    if (!timelineItem || timelineItem.type !== "user_message") {
      return;
    }
    const childSubAgentCallId = this.getSubAgentCallIdForThread(parsed.threadId);
    if (childSubAgentCallId) {
      const childMessageId = itemId ?? timelineItem.messageId;
      if (!childMessageId) {
        return;
      }
      const childMessageKey = `${parsed.threadId ?? childSubAgentCallId}:${childMessageId}`;
      if (this.emittedProviderSubagentUserMessageKeys.has(childMessageKey)) {
        return;
      }
      this.emittedProviderSubagentUserMessageKeys.add(childMessageKey);
      if (parsed.threadId) {
        this.emitProviderSubagentTimeline(parsed.threadId, timelineItem);
      }
      this.emitSubAgentActivityUpdate(childSubAgentCallId, "running");
      return;
    }
    if (!this.rememberAgentCoreUserMessageTurn(timelineItem.messageId, parsed.turnId)) {
      return;
    }
    const clientMessageId = timelineItem.clientMessageId ?? this.activeClientMessageId;
    const item = clientMessageId ? { ...timelineItem, clientMessageId } : timelineItem;
    this.activeClientMessageId = null;
    this.emitEvent({ type: "timeline", provider: AGENT_CORE_PROVIDER, item });
  }

  private logMcpStartupStatus(params: unknown): void {
    const parsed = AgentCoreMcpStartupStatusSchema.safeParse(params);
    if (!parsed.success) {
      this.logger.trace("Invalid Agent Core MCP server startup status");
      return;
    }
    const { name, threadId, status, error, failureReason } = parsed.data;
    const context = {
      agentId: this.agentId,
      provider: AGENT_CORE_PROVIDER,
      sessionId: threadId ?? this.currentThreadId,
      serverName: name,
      status,
    };
    if (status === "failed") {
      this.logger.warn(
        { ...context, error: summarizeAgentCoreMcpStartupError(error, failureReason) },
        "Agent Core MCP server startup failed",
      );
      return;
    }
    this.logger.debug(context, "Agent Core MCP server startup status updated");
  }

  private warnUnknownNotificationMethod(method: string, params: unknown): void {
    if (this.warnedUnknownNotificationMethods.has(method)) {
      return;
    }
    this.warnedUnknownNotificationMethods.add(method);
    this.logger.trace(
      {
        agentId: this.agentId,
        provider: AGENT_CORE_PROVIDER,
        sessionId: this.currentThreadId,
        turnId: this.activeForegroundTurnId ?? undefined,
        method,
        params,
      },
      "provider.agent_core.event_unhandled",
    );
  }

  private warnInvalidNotificationPayload(method: string, params: unknown): void {
    const key = method;
    if (this.warnedInvalidNotificationPayloads.has(key)) {
      return;
    }
    this.warnedInvalidNotificationPayloads.add(key);
    this.logger.warn({ method, params }, "Invalid Agent Core app-server notification payload");
  }

  private appendOutputDeltaChunk(
    store: Map<string, string[]>,
    id: string | null | undefined,
    chunk: string | null | undefined,
    options?: { decodeBase64?: boolean },
  ): void {
    if (!id || !chunk) {
      return;
    }
    const normalized = options?.decodeBase64 ? decodeAgentCoreOutputDeltaChunk(chunk) : chunk;
    if (!normalized.length) {
      return;
    }
    const prev = store.get(id) ?? [];
    prev.push(normalized);
    store.set(id, prev);
  }

  private consumeOutputDelta(
    store: Map<string, string[]>,
    id: string | null | undefined,
  ): string | null {
    if (!id) {
      return null;
    }
    const buffered = store.get(id);
    if (!buffered || buffered.length === 0) {
      return null;
    }
    store.delete(id);
    return buffered.join("");
  }

  private rememberTerminalProcessForCommand(command: unknown, output: string | null): void {
    const processId = extractAgentCoreTerminalSessionId(output ?? undefined);
    if (processId) {
      this.rememberTerminalProcess(processId, command);
    }
  }

  private rememberTerminalProcessForItem(item: { [key: string]: unknown }): void {
    if (typeof item.processId === "string" && item.processId) {
      this.rememberTerminalProcess(item.processId, item.command);
    }
  }

  private rememberTerminalProcess(processId: string, command: unknown): void {
    const displayCommand = normalizeCommandExecutionCommand(command);
    if (!displayCommand) {
      return;
    }
    this.terminalCommandByProcessId.set(processId, displayCommand);
    if (!this.pendingUnlabeledTerminalInteractions.has(processId)) {
      return;
    }
    const pendingInteractions = this.pendingUnlabeledTerminalInteractions.get(processId) ?? [];
    this.pendingUnlabeledTerminalInteractions.delete(processId);
    for (const pendingInteraction of pendingInteractions) {
      this.emitEvent({
        type: "timeline",
        provider: AGENT_CORE_PROVIDER,
        item: mapAgentCoreTerminalInteractionToToolCall({
          callId: pendingInteraction.callId,
          processId,
          command: displayCommand,
          stdin: pendingInteraction.stdin,
        }),
      });
    }
  }

  private createTerminalInteractionCallId(
    processId: string | null,
    fallbackCallId: string | null,
  ): string {
    const baseCallId = processId
      ? `terminal-session-${processId}`
      : (nonEmptyString(fallbackCallId ?? undefined) ?? "terminal-interaction");
    this.nextTerminalInteractionOrdinal += 1;
    return `${baseCallId}-${this.nextTerminalInteractionOrdinal}`;
  }

  private shouldEmitTerminalInteractionKey(key: string): boolean {
    if (this.emittedTerminalInteractionKeys.has(key)) {
      return false;
    }
    this.emittedTerminalInteractionKeys.add(key);
    return true;
  }

  private warnOnIncompleteEditToolCall(
    item: ToolCallTimelineItem,
    source: string,
    payload: unknown,
  ): void {
    if (!isEditToolCallWithoutContent(item)) {
      return;
    }
    const warnKey = `${source}:${item.callId}`;
    if (this.warnedIncompleteEditToolCallIds.has(warnKey)) {
      return;
    }
    this.warnedIncompleteEditToolCallIds.add(warnKey);
    this.logger.warn(
      {
        source,
        callId: item.callId,
        status: item.status,
        name: item.name,
        detail: item.detail,
        payload,
      },
      "Agent Core edit tool call is missing diff/content fields",
    );
  }

  private handleCommandApprovalRequest(params: unknown): Promise<unknown> {
    const parsed = z
      .object({
        itemId: z.string(),
        // Set when several approval callbacks belong to one item; it names the callback.
        approvalId: z.string().nullable().optional(),
        threadId: z.string(),
        turnId: z.string(),
        command: z.string().nullable().optional(),
        cwd: z.string().nullable().optional(),
        reason: z.string().nullable().optional(),
      })
      .parse(params);
    const commandPreview = mapAgentCoreExecNotificationToToolCall({
      callId: parsed.itemId,
      command: parsed.command,
      cwd: parsed.cwd ?? this.config.cwd ?? null,
      running: true,
    });
    const requestId = `permission-${parsed.approvalId ?? parsed.itemId}`;
    const title = parsed.command ? `Run command: ${parsed.command}` : "Run command";
    const request: AgentPermissionRequest = {
      id: requestId,
      provider: AGENT_CORE_PROVIDER,
      name: "CodexBash",
      kind: "tool",
      title,
      description: parsed.reason ?? undefined,
      input: {
        command: parsed.command ?? undefined,
        cwd: parsed.cwd ?? undefined,
      },
      detail: commandPreview?.detail ?? {
        type: "unknown",
        input: {
          command: parsed.command ?? null,
          cwd: parsed.cwd ?? null,
        },
        output: null,
      },
      metadata: {
        itemId: parsed.itemId,
        threadId: parsed.threadId,
        turnId: parsed.turnId,
      },
    };
    this.pendingPermissions.set(requestId, request);
    this.emitEvent({ type: "permission_requested", provider: AGENT_CORE_PROVIDER, request });
    return new Promise((resolve) => {
      this.pendingPermissionHandlers.set(requestId, { resolve, kind: "command" });
    });
  }

  private async handleFileChangeApprovalRequest(params: unknown): Promise<unknown> {
    await this.pendingNotifications;
    const parsed = z
      .object({
        itemId: z.string(),
        threadId: z.string(),
        turnId: z.string(),
        reason: z.string().nullable().optional(),
      })
      .parse(params);
    const requestId = `permission-${parsed.itemId}`;
    const detail: ToolCallTimelineItem["detail"] = this.pendingToolCallDetails.get(
      parsed.itemId,
    ) ?? {
      type: "unknown",
      input: { reason: parsed.reason ?? null },
      output: null,
    };
    const title =
      detail.type === "edit" && detail.filePath
        ? `Apply file changes: ${detail.filePath}`
        : "Apply file changes";
    const request: AgentPermissionRequest = {
      id: requestId,
      provider: AGENT_CORE_PROVIDER,
      name: "CodexFileChange",
      kind: "tool",
      title,
      description: parsed.reason ?? undefined,
      detail,
      metadata: {
        itemId: parsed.itemId,
        threadId: parsed.threadId,
        turnId: parsed.turnId,
      },
    };
    this.pendingPermissions.set(requestId, request);
    this.emitEvent({ type: "permission_requested", provider: AGENT_CORE_PROVIDER, request });
    return new Promise((resolve) => {
      this.pendingPermissionHandlers.set(requestId, { resolve, kind: "file" });
    });
  }

  private handleToolApprovalRequest(params: unknown): Promise<unknown> {
    const parsed = z
      .object({
        itemId: z.string(),
        threadId: z.string(),
        turnId: z.string(),
        questions: z.array(z.unknown()),
      })
      .parse(params);
    const requestId = `permission-${parsed.itemId}`;
    const questions = normalizeAgentCoreQuestionPrompts(parsed.questions);
    const request: AgentPermissionRequest = {
      id: requestId,
      provider: AGENT_CORE_PROVIDER,
      name: "request_user_input",
      kind: "question",
      title: "Question",
      description: undefined,
      detail: {
        type: "plain_text",
        text: formatAgentCoreQuestionPrompts(questions),
        icon: "brain",
      },
      input: { questions },
      metadata: {
        itemId: parsed.itemId,
        threadId: parsed.threadId,
        turnId: parsed.turnId,
        questions,
      },
    };
    this.pendingPermissions.set(requestId, request);
    this.emitEvent({
      type: "timeline",
      provider: AGENT_CORE_PROVIDER,
      item: mapAgentCoreQuestionRequestToToolCall({
        callId: parsed.itemId,
        questions,
        status: "running",
      }),
    });
    this.emitEvent({ type: "permission_requested", provider: AGENT_CORE_PROVIDER, request });
    return new Promise((resolve) => {
      this.pendingPermissionHandlers.set(requestId, {
        resolve,
        kind: "question",
        questions,
      });
    });
  }

  private handleMcpElicitationRequest(params: unknown, serverRequestId: number): Promise<unknown> {
    const parsed = z
      .object({
        threadId: z.string(),
        turnId: z.string().nullable().optional(),
        serverName: z.string(),
        mode: z.enum(["form", "openai/form", "url"]),
        message: z.string(),
        requestedSchema: z.unknown().optional(),
        url: z.string().optional(),
        elicitationId: z.string().optional(),
        _meta: z.unknown().optional(),
      })
      .parse(params);
    if (parsed.mode === "url") {
      return Promise.resolve({ action: "decline", content: null, _meta: null });
    }
    const requiredFields = toObjectRecord(parsed.requestedSchema)?.required;
    if (Array.isArray(requiredFields) && requiredFields.length > 0) {
      return Promise.resolve({ action: "decline", content: null, _meta: null });
    }
    const requestId = `permission-${randomUUID()}`;
    const mcp = readAgentCoreMcpToolApproval(parsed.serverName, parsed._meta);
    const request: AgentPermissionRequest = {
      id: requestId,
      provider: AGENT_CORE_PROVIDER,
      name: mcp ? `${mcp.server}.${mcp.tool}` : "CodexMcpElicitation",
      ...(mcp ? { mcp } : {}),
      kind: "tool",
      title: `MCP approval: ${parsed.serverName}`,
      description: parsed.message,
      input: {
        mode: parsed.mode,
        requestedSchema: parsed.requestedSchema ?? null,
        url: parsed.url ?? null,
      },
      metadata: {
        threadId: parsed.threadId,
        turnId: parsed.turnId ?? null,
        serverName: parsed.serverName,
        elicitationId: parsed.elicitationId ?? null,
      },
    };
    this.pendingPermissions.set(requestId, request);
    this.mcpElicitationPermissionIds.set(serverRequestId, requestId);
    this.emitEvent({ type: "permission_requested", provider: AGENT_CORE_PROVIDER, request });
    return new Promise((resolve) => {
      this.pendingPermissionHandlers.set(requestId, { resolve, kind: "mcp_elicitation" });
    });
  }
}

const AgentCoreMcpToolApprovalMetaSchema = z.object({
  codex_approval_kind: z.literal("mcp_tool_call"),
  tool_name: z.string().min(1),
});

/** Agent Core asks to approve an MCP tool call as an elicitation from that server. */
function readAgentCoreMcpToolApproval(server: string, meta: unknown): McpToolIdentity | undefined {
  const approval = AgentCoreMcpToolApprovalMetaSchema.safeParse(meta).data;
  return approval ? { server, tool: approval.tool_name } : undefined;
}

const AGENT_CORE_INSTALL_URL = "https://github.com/Little-W/eda-agent-studio/releases";

/** `agent_core --version` prints `agent_core-cli <version>`; report the version part. */
function readAgentCoreVersionLabel(output: string): string | undefined {
  const line = output.split("\n")[0]?.trim() ?? "";
  return line.replace(/^agent_core(?:-cli)?\s+/i, "") || undefined;
}

type InstalledAgentCore =
  | { status: "not_installed" }
  | { status: "installed"; version: string | undefined };

function isAgentCoreCreateConfigUnattended(input: AgentCreateConfigUnattendedInput): boolean {
  return (
    isDefaultAgentCreateConfigUnattended(input) ||
    input.config.providerOptions?.approval_policy === "never" ||
    input.config.providerOptions?.sandbox_mode === "danger-full-access"
  );
}

export class AgentCoreAgentClient implements AgentClient {
  readonly provider = AGENT_CORE_PROVIDER;
  readonly capabilities = AGENT_CORE_APP_SERVER_CAPABILITIES;
  readonly isCreateConfigUnattended = isAgentCoreCreateConfigUnattended;
  readonly installation: AgentClientInstallation = {
    installUrl: AGENT_CORE_INSTALL_URL,
    updateUrl: AGENT_CORE_INSTALL_URL,
    inspect: async ({ signal }) => {
      const installed = await this.readInstalledAgentCore(signal);
      return installed.status === "installed"
        ? { status: "installed", version: installed.version }
        : installed;
    },
  };
  private goalsEnabledPromise: Promise<boolean> | null = null;
  private autoReviewEnabledPromise: Promise<boolean> | null = null;

  constructor(
    private readonly logger: Logger,
    private readonly runtimeSettings?: ProviderRuntimeSettings,
    private readonly deps: AgentCoreAgentDeps = {},
  ) {}

  private async readInstalledAgentCore(signal: AbortSignal): Promise<InstalledAgentCore> {
    const installed = await this.resolveInstalledCommand();
    if (!installed) return { status: "not_installed" };
    const output = await this.readLaunchVersion(installed, signal);
    return {
      status: "installed",
      version: readAgentCoreVersionLabel(output),
    };
  }

  private readLaunchVersion(
    launch: AgentCoreAppServerLaunchPrefix,
    signal?: AbortSignal,
  ): Promise<string> {
    return readCommandVersionOutput({
      command: launch.command,
      args: [...launch.args, "--version"],
      env: this.runtimeSettings?.env,
      signal,
    });
  }

  /** The command a session would launch, or null when Agent Core is not installed. */
  private async resolveInstalledCommand(): Promise<{
    command: string;
    args: string[];
    executable: string;
  } | null> {
    const launch = await resolveAgentCoreLaunch(this.runtimeSettings);
    const availability = await checkAgentCoreLaunchAvailable(launch);
    if (!availability.available) return null;
    const command =
      launch.source === "override" ? launch.command : (availability.resolvedPath ?? launch.command);
    return {
      command,
      args: [...launch.args],
      executable: availability.resolvedPath ?? command,
    };
  }

  async resolveUsageLaunch() {
    return buildProviderUsageLaunch(
      AGENT_CORE_PROVIDER,
      this.runtimeSettings,
      buildAgentCoreAppServerEnv(this.runtimeSettings),
    );
  }

  private sessionDeps(launchEnv: Record<string, string> | undefined): AgentCoreAgentDeps {
    return {
      ...this.deps,
      runtimeSettings: this.runtimeSettings,
      agentCoreHome: resolveAgentCoreHomeDir(
        buildAgentCoreAppServerEnv(this.runtimeSettings, launchEnv),
      ),
      customProviderConfig: this.customProviderConfig(),
    };
  }

  private customProviderConfig(): AgentCoreCustomProviderConfig | null {
    return buildAgentCoreCustomProviderConfig(this.runtimeSettings, this.deps.customProvider);
  }

  private async buildAgentCoreAppServerEnv(
    launchEnv?: Record<string, string>,
  ): Promise<Record<string, string>> {
    const environment = Object.fromEntries(
      Object.entries(buildAgentCoreAppServerEnv(this.runtimeSettings, launchEnv)).filter(
        (entry): entry is [string, string] => typeof entry[1] === "string",
      ),
    );
    const configPath = resolveAgentCoreConfigPath(resolveAgentCoreHomeDir(environment));
    Object.assign(environment, await buildOpenAiProviderEnvironment(configPath));
    return environment;
  }

  private resolveGoalsEnabled(): Promise<boolean> {
    if (!this.goalsEnabledPromise) {
      this.goalsEnabledPromise = (async () => {
        const envOverride = (
          this.runtimeSettings?.env?.EDA_AGENT_CORE_ENABLE_GOALS ??
          process.env.EDA_AGENT_CORE_ENABLE_GOALS
        )
          ?.trim()
          .toLowerCase();
        if (envOverride === "0" || envOverride === "false") {
          return false;
        }
        if (envOverride === "1" || envOverride === "true") {
          return true;
        }
        try {
          const launchPrefix = await resolveAgentCoreLaunchPrefix(this.runtimeSettings);
          const launchBinary = launchPrefix.command.toLowerCase();
          if (launchBinary.includes("eda-agent-core") || launchBinary.includes("agent_core")) {
            return true;
          }
          const versionOutput = await this.readLaunchVersion(launchPrefix);
          const enabled = agentCoreVersionAtLeast(versionOutput, AGENT_CORE_GOALS_MIN_VERSION);
          this.logger.trace(
            {
              provider: AGENT_CORE_PROVIDER,
              versionOutput,
              enabled,
            },
            "provider.agent_core.config.goals_resolved",
          );
          return enabled;
        } catch (error) {
          this.logger.warn({ err: error }, "Failed to probe agent_core version for goals gate");
          return false;
        }
      })();
    }
    return this.goalsEnabledPromise;
  }

  private resolveAutoReviewEnabled(signal?: AbortSignal): Promise<boolean> {
    if (signal) return this.probeAutoReviewEnabled(signal);
    if (!this.autoReviewEnabledPromise) {
      this.autoReviewEnabledPromise = this.probeAutoReviewEnabled();
    }
    return this.autoReviewEnabledPromise;
  }

  private async probeAutoReviewEnabled(signal?: AbortSignal): Promise<boolean> {
    try {
      const launchPrefix = await resolveAgentCoreLaunchPrefix(this.runtimeSettings);
      signal?.throwIfAborted();
      const versionOutput = await this.readLaunchVersion(launchPrefix, signal).catch((error) => {
        signal?.throwIfAborted();
        if (!(error instanceof Error && "killed" in error && error.killed === true)) {
          throw error;
        }
        // A slow startup probe can leave Auto-review missing until the next catalog refresh.
        return this.readLaunchVersion(launchPrefix, signal);
      });
      signal?.throwIfAborted();
      const enabled = agentCoreVersionAtLeast(versionOutput, AGENT_CORE_AUTO_REVIEW_MIN_VERSION);
      this.logger.trace(
        { provider: AGENT_CORE_PROVIDER, versionOutput, enabled },
        "provider.agent_core.config.auto_review_resolved",
      );
      return enabled;
    } catch (error) {
      if (signal?.aborted) throw signal.reason;
      this.logger.warn({ err: error }, "Failed to probe agent_core version for auto-review gate");
      return false;
    }
  }

  private async prepareAppServerSpawn(options: {
    environment: Record<string, string>;
    goalsEnabled?: boolean;
    agentId?: string;
    wrap?: AgentLaunchContext["wrap"];
  }): Promise<() => ChildProcessWithoutNullStreams> {
    const processPort = this.deps.appServerProcess ?? defaultAgentCoreAppServerProcess;
    const launchPrefix = await processPort.resolvePrefix({ runtimeSettings: this.runtimeSettings });
    const args = [...launchPrefix.args, "app-server"];
    if (options.goalsEnabled) {
      args.push("--enable", "goals");
    }
    return () => {
      this.logger.trace(
        {
          agentId: options.agentId,
          provider: AGENT_CORE_PROVIDER,
          launchPrefix,
          wrap: options.wrap,
          goalsEnabled: options.goalsEnabled === true,
        },
        "provider.agent_core.spawn",
      );
      // Every spawn from this closure, including reconnects and startup retries, carries the wrap.
      const detached = process.platform !== "win32";
      const child = processPort.spawn({
        command: launchPrefix.command,
        args,
        options: {
          wrap: options.wrap,
          detached,
          stdio: ["pipe", "pipe", "pipe"],
          baseEnv: options.environment,
        },
      });
      assertChildWithPipes(child);
      if (detached) {
        ownedProcessGroupChildren.add(child);
      }
      return child;
    };
  }

  private async startAppServer(
    options: { signal?: AbortSignal } = {},
  ): Promise<AgentCoreAppServerClient> {
    const environment = await this.buildAgentCoreAppServerEnv();
    const spawn = await this.prepareAppServerSpawn({ environment });
    const { client } = await agentCoreAppServerStartup.start({
      stateDirKey: agentCoreStartupStateDirKey(environment),
      spawn,
      createClient: (child) => new AgentCoreAppServerClient(child, this.logger),
      initializeParams: buildAgentCoreAppServerInitializeParams(),
      logger: this.logger,
      signal: options.signal,
    });
    return client;
  }

  async createSession(
    config: AgentSessionConfig,
    launchContext?: AgentLaunchContext,
    options?: AgentCreateSessionOptions,
  ): Promise<AgentSession> {
    if (options?.persistSession === false) {
      this.logger.debug(
        "Agent Core app-server does not expose an ephemeral-session option; persistSession=false is currently a no-op",
      );
      // TODO: Honor persistSession=false if app-server adds support, or route
      // utility generations through `agent_core exec --ephemeral` in a larger change.
    }
    const sessionConfig: AgentSessionConfig = { ...config, provider: AGENT_CORE_PROVIDER };
    const goalsEnabled = await this.resolveGoalsEnabled();
    const autoReviewEnabled = await this.resolveAutoReviewEnabled();
    const environment = await this.buildAgentCoreAppServerEnv(launchContext?.env);
    const spawn = await this.prepareAppServerSpawn({
      environment,
      goalsEnabled,
      agentId: launchContext?.agentId,
      wrap: launchContext?.wrap,
    });
    const session = new AgentCoreAgentSession(
      sessionConfig,
      null,
      this.logger,
      async () => spawn(),
      {
        ...this.sessionDeps(launchContext?.env),
        environment,
      },
      options?.persistSession === false,
      goalsEnabled,
      autoReviewEnabled,
      launchContext?.agentId,
      "interactive",
    );
    await session.connect();
    return session;
  }

  async resumeSession(
    handle: { sessionId: string; metadata?: Record<string, unknown> },
    overrides?: Partial<AgentSessionConfig>,
    launchContext?: AgentLaunchContext,
    options?: AgentResumeSessionOptions,
  ): Promise<AgentSession> {
    return this.openResumedSession({ handle, overrides, launchContext, options });
  }

  private async openResumedSession({
    handle,
    overrides,
    launchContext,
    options,
    readImportedSettings = false,
  }: {
    handle: { sessionId: string; metadata?: Record<string, unknown> };
    overrides?: Partial<AgentSessionConfig>;
    launchContext?: AgentLaunchContext;
    options?: AgentResumeSessionOptions;
    readImportedSettings?: boolean;
  }): Promise<AgentSession> {
    const storedConfig = (handle.metadata ?? {}) as Partial<AgentSessionConfig>;
    const merged: AgentSessionConfig = {
      ...storedConfig,
      ...overrides,
      provider: AGENT_CORE_PROVIDER,
      cwd: overrides?.cwd ?? storedConfig.cwd ?? process.cwd(),
    };
    const goalsEnabled = await this.resolveGoalsEnabled();
    const autoReviewEnabled = await this.resolveAutoReviewEnabled();
    const environment = await this.buildAgentCoreAppServerEnv(launchContext?.env);
    const spawn = await this.prepareAppServerSpawn({
      environment,
      goalsEnabled,
      agentId: launchContext?.agentId,
      wrap: launchContext?.wrap,
    });
    const session = new AgentCoreAgentSession(
      merged,
      handle,
      this.logger,
      async () => spawn(),
      {
        ...this.sessionDeps(launchContext?.env),
        environment,
      },
      false,
      goalsEnabled,
      autoReviewEnabled,
      launchContext?.agentId,
      options?.purpose ?? "interactive",
      { readImportedSettings },
    );
    await session.connect();
    return session;
  }

  async listImportableSessions(
    options?: ListImportableSessionsOptions,
  ): Promise<ImportableProviderSession[]> {
    const environment = await this.buildAgentCoreAppServerEnv();
    const spawn = await this.prepareAppServerSpawn({ environment });
    const { client } = await agentCoreAppServerStartup.start({
      stateDirKey: agentCoreStartupStateDirKey(environment),
      spawn,
      createClient: (child) =>
        this.deps._createAgentCoreClient?.(child, this.logger, () => ({})) ??
        new AgentCoreAppServerClient(child, this.logger),
      initializeParams: buildAgentCoreAppServerInitializeParams(),
      logger: this.logger,
    });

    try {
      const limit = options?.limit ?? 20;
      const scanLimit = Math.min(options?.scanLimit ?? limit, 500);
      // thread/list returns the cheap `cwd` field. Fetch a wider window when
      // filtering since most threads will be from other cwds, then keep the
      // local realpath-aware filter for symlink-equivalent workspace paths.
      const listLimit = options?.cwd ? Math.max(scanLimit, 50) : scanLimit;
      // Agent Core records each thread under the model provider that ran it and,
      // unless told otherwise, lists only the provider its own config selects.
      // Include legacy custom ids, but keep Agent Core built-in sessions separate.
      const customProviderConfig = this.customProviderConfig();
      const modelProviders = customProviderConfig
        ? Object.keys(customProviderConfig.model_providers)
        : undefined;
      const allThreads = await readAgentCoreThreadWindow(client, this.logger, {
        limit: listLimit,
        cwd: options?.cwd,
        ...(modelProviders ? { modelProviders } : {}),
      });
      const threads = filterAgentCoreThreadsByCwd(allThreads, options?.cwd);
      return threads.slice(0, limit).map((thread) => {
        const threadId = typeof thread.id === "string" ? thread.id : "";
        const cwd = typeof thread.cwd === "string" ? thread.cwd : process.cwd();
        const preview = typeof thread.preview === "string" ? thread.preview : null;
        const title = typeof thread.name === "string" && thread.name.trim() ? thread.name : preview;

        return {
          providerHandleId: threadId,
          cwd,
          title,
          firstPromptPreview: preview,
          lastPromptPreview: preview,
          lastActivityAt: new Date(
            ((typeof thread.updatedAt === "number" ? thread.updatedAt : undefined) ??
              (typeof thread.createdAt === "number" ? thread.createdAt : undefined) ??
              0) * 1000,
          ),
        };
      });
    } finally {
      await client.dispose();
    }
  }

  async importSession(input: ImportProviderSessionInput, context: ImportProviderSessionContext) {
    const imported = await importSessionFromPersistence({
      provider: AGENT_CORE_PROVIDER,
      request: input,
      context,
      resumeSession: (handle, config, launchContext) =>
        this.openResumedSession({
          handle,
          overrides: config,
          launchContext,
          readImportedSettings: true,
        }),
    });
    try {
      const runtime = await imported.session.getRuntimeInfo();
      return {
        ...imported,
        config: {
          ...imported.config,
          model: runtime.model ?? imported.config.model,
          thinkingOptionId: runtime.thinkingOptionId ?? imported.config.thinkingOptionId,
        },
      };
    } catch (error) {
      await imported.session.close();
      throw error;
    }
  }

  async getCatalogCacheKey(_options: FetchCatalogOptions): Promise<string> {
    // This client discovers through host configuration, independent of project cwd.
    return "host";
  }

  async fetchCatalog(
    _options: FetchCatalogOptions,
    context?: ProviderRefreshContext,
  ): Promise<ProviderCatalog> {
    const [models, autoReviewEnabled] = await Promise.all([
      this.fetchModelsFromAppServer(context),
      runProviderRefreshActivity(context, "version", () =>
        this.resolveAutoReviewEnabled(context?.signal),
      ),
    ]);
    return {
      models,
      defaultModeId: autoReviewEnabled ? "auto-review" : DEFAULT_AGENT_CORE_MODE_ID,
      modes: autoReviewEnabled
        ? AGENT_CORE_MODES
        : AGENT_CORE_MODES.filter((mode) => mode.id !== "auto-review"),
    };
  }

  async resolveDefaultModeId(input: ResolveAgentDefaultModeInput): Promise<string> {
    return (await this.resolveAutoReviewEnabled(input.signal))
      ? "auto-review"
      : DEFAULT_AGENT_CORE_MODE_ID;
  }

  private async fetchModelsFromAppServer(
    context?: ProviderRefreshContext,
  ): Promise<AgentModelDefinition[]> {
    // Agent Core model/list is global to the app server in this flow; cwd/force are intentionally ignored.
    let client: AgentCoreAppServerClient | undefined;
    let disposePromise: Promise<void> | undefined;
    const dispose = () => {
      if (!client) return Promise.resolve();
      disposePromise ??= client.dispose();
      return disposePromise;
    };
    const handleAbort = () => void dispose().catch(() => undefined);
    context?.signal.addEventListener("abort", handleAbort, { once: true });

    try {
      await runProviderRefreshActivity(context, "app-server.start", async () => {
        client = await this.startAppServer({ signal: context?.signal });
        if (context?.signal.aborted) await dispose();
      });
      if (!client) throw new Error("Agent Core app-server did not start");

      const customProvider = this.deps.customProvider;
      const modelProvider = customProvider?.modelSource?.modelProviderId ?? "openai";
      const rawResponse = await runProviderRefreshActivity(context, "model/list", () =>
        client!.request("model/list", { modelProvider }),
      );
      const parsedResponse = AgentCoreModelListResponseSchema.safeParse(rawResponse);
      const models = parsedResponse.success ? (parsedResponse.data.data ?? []) : [];
      const configuredDefaults = await runProviderRefreshActivity(context, "config/read", () =>
        readAgentCoreConfiguredDefaults(client!, this.logger),
      );
      const configuredDefaultModelId =
        customProvider?.modelSource?.model ?? configuredDefaults.model;
      const configuredDefaultThinkingOptionId = configuredDefaults.thinkingOptionId;
      const hasConfiguredDefaultModel =
        typeof configuredDefaultModelId === "string"
          ? models.some((model) => model?.id === configuredDefaultModelId)
          : false;
      const result = models.map((model) =>
        buildAgentCoreModelDefinition(model, {
          configuredDefaultModelId,
          configuredDefaultThinkingOptionId,
          hasConfiguredDefaultModel,
        }),
      );
      const configuredModel = customProvider?.modelSource?.model;
      if (configuredModel && !result.some((model) => model.id === configuredModel)) {
        result.push({
          provider: AGENT_CORE_PROVIDER,
          id: configuredModel,
          label: configuredModel,
          isDefault: true,
          contextWindowMaxTokens: customProvider.modelSource?.contextWindow,
        });
      }
      return result;
    } finally {
      context?.signal.removeEventListener("abort", handleAbort);
      await dispose();
    }
  }

  async archiveNativeSession(handle: AgentPersistenceHandle): Promise<void> {
    await this.updateNativeThreadArchiveState(handle, "archive");
  }

  async unarchiveNativeSession(handle: AgentPersistenceHandle): Promise<void> {
    await this.updateNativeThreadArchiveState(handle, "restore");
  }

  private async updateNativeThreadArchiveState(
    handle: AgentPersistenceHandle,
    state: "archive" | "restore",
  ): Promise<void> {
    const threadId = handle.nativeHandle ?? handle.sessionId;
    if (!threadId) return;

    const client = await this.startAppServer();

    try {
      if (state === "archive") {
        await client.request("thread/archive", { threadId });
        return;
      }
      try {
        await client.request("thread/unarchive", { threadId });
      } catch (error) {
        if (!isAgentCoreAlreadyUnarchivedError(error, threadId)) throw error;
        try {
          await client.request("thread/read", { threadId });
        } catch {
          throw error;
        }
      }
    } finally {
      await client.dispose();
    }
  }

  async isAvailable(): Promise<boolean> {
    const launch = await resolveAgentCoreLaunch(this.runtimeSettings);
    const availability = await checkAgentCoreLaunchAvailable(launch);
    return availability.available;
  }

  async getDiagnostic(): Promise<{ diagnostic: string }> {
    try {
      const launch = await resolveAgentCoreLaunch(this.runtimeSettings);
      const availability = await checkAgentCoreLaunchAvailable(launch);
      const entries: Array<{ label: string; value: string }> = [
        ...(await buildCommandResolutionDiagnosticRows(launch, {
          knownBinaryNames: ["agent_core"],
        })),
        ...(await buildBinaryDiagnosticRows(launch, availability)),
      ];

      return {
        diagnostic: formatProviderDiagnostic("EDA Agent Core", entries),
      };
    } catch (error) {
      return {
        diagnostic: formatProviderDiagnosticError("EDA Agent Core", error),
      };
    }
  }
}

interface AgentCoreModelBuildContext {
  configuredDefaultModelId: string | undefined;
  configuredDefaultThinkingOptionId: string | undefined;
  hasConfiguredDefaultModel: boolean;
}

function buildAgentCoreModelDefinition(
  model: AgentCoreModel,
  ctx: AgentCoreModelBuildContext,
): AgentModelDefinition {
  const defaultReasoningEffort = normalizeAgentCoreThinkingOptionId(
    typeof model.defaultReasoningEffort === "string" ? model.defaultReasoningEffort : null,
  );
  const { supportedReasoningEfforts } = model;
  const configuredDefault = ctx.configuredDefaultThinkingOptionId;
  const thinkingById = buildAgentCoreThinkingOptionMap(
    supportedReasoningEfforts,
    supportedReasoningEfforts === undefined
      ? (configuredDefault ?? defaultReasoningEffort)
      : undefined,
    configuredDefault,
  );
  // Global config is a preference, not evidence that every model supports the effort.
  // Older app servers can omit the list; an explicit empty list is not the same thing.
  const defaultThinkingOptionId =
    [configuredDefault, defaultReasoningEffort].find(
      (effort) => effort !== undefined && thinkingById.has(effort),
    ) ?? thinkingById.keys().next().value;

  const thinkingOptions = Array.from(thinkingById.values()).map((option) =>
    Object.assign({}, option, {
      isDefault: option.id === defaultThinkingOptionId,
    }),
  );
  const isDefaultModel = ctx.hasConfiguredDefaultModel
    ? model.id === ctx.configuredDefaultModelId
    : model.isDefault;

  return {
    provider: AGENT_CORE_PROVIDER,
    id: model.id,
    label: normalizeAgentCoreModelLabel(model.displayName ?? ""),
    description: model.description,
    isDefault: isDefaultModel,
    thinkingOptions: thinkingOptions.length > 0 ? thinkingOptions : undefined,
    defaultThinkingOptionId,
    metadata: {
      model: model.model,
      defaultReasoningEffort: model.defaultReasoningEffort,
      supportedReasoningEfforts: model.supportedReasoningEfforts,
    },
  };
}

function buildAgentCoreThinkingOptionMap(
  supportedReasoningEfforts: AgentCoreReasoningEffortEntry[] | undefined,
  resolvedDefaultReasoningEffort: string | undefined,
  configuredDefaultThinkingOptionId: string | undefined,
): Map<string, { id: string; label: string; description?: string }> {
  const thinkingById = new Map<string, { id: string; label: string; description?: string }>();
  if (Array.isArray(supportedReasoningEfforts)) {
    for (const entry of supportedReasoningEfforts) {
      const id = normalizeAgentCoreThinkingOptionId(
        typeof entry?.reasoningEffort === "string" ? entry.reasoningEffort : null,
      );
      if (!id) continue;
      const description =
        typeof entry?.description === "string" && entry.description.trim().length > 0
          ? entry.description
          : undefined;
      thinkingById.set(id, { id, label: id, description });
    }
  }

  if (resolvedDefaultReasoningEffort && !thinkingById.has(resolvedDefaultReasoningEffort)) {
    thinkingById.set(resolvedDefaultReasoningEffort, {
      id: resolvedDefaultReasoningEffort,
      label: resolvedDefaultReasoningEffort,
      description:
        configuredDefaultThinkingOptionId === resolvedDefaultReasoningEffort
          ? "Configured default reasoning effort"
          : "Model default reasoning effort",
    });
  }
  return thinkingById;
}

function resolveSkillDescription(skill: Record<string, unknown>): string {
  if (typeof skill.description === "string") {
    return skill.description;
  }
  if (typeof skill.shortDescription === "string") {
    return skill.shortDescription;
  }
  return "Skill";
}
