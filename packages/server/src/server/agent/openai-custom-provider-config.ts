import { randomUUID } from "node:crypto";
import { chmod, mkdir, readFile, rename, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

export type OpenAiWireApi = "chat" | "responses";

export interface OpenAiCustomProviderProfile {
  id: string;
  name: string;
  baseUrl: string;
  envKey?: string;
  hasApiKey: boolean;
  maskedApiKey?: string;
  model?: string;
  wireApi: OpenAiWireApi;
  contextWindow?: number;
  maxOutputTokens?: number;
  temperature?: number;
  topP?: number;
}

export interface OpenAiCustomProviderInput {
  id: string;
  name?: string;
  baseUrl: string;
  envKey?: string;
  /** Optional raw API key; if omitted or blank when updating, an existing key is preserved unless clearApiKey is true. */
  apiKey?: string;
  clearApiKey?: boolean;
  model?: string;
  wireApi?: OpenAiWireApi;
  contextWindow?: number;
  maxOutputTokens?: number;
  temperature?: number;
  topP?: number;
  setAsActive?: boolean;
}

export interface OpenAiCustomProvidersConfigSnapshot {
  configPath: string;
  activeProvider: string | null;
  activeModel: string | null;
  providers: OpenAiCustomProviderProfile[];
}

const PROVIDER_ID_REGEX = /^[a-zA-Z0-9_-]{1,64}$/;
const SECTION_HEADER_REGEX = /^\s*\[([^\]]+)\]\s*(?:#.*)?$/;
const MODEL_PROVIDER_SECTION_REGEX = /^model_providers\.([a-zA-Z0-9_-]+)$/;
const KEY_VALUE_REGEX = /^\s*([A-Za-z0-9_-]+)\s*=\s*(.+?)\s*$/;

export function resolveAgentCoreConfigPath(agentCoreHome?: string): string {
  const studioHome =
    process.env.EDA_STUDIO_HOME?.trim() || path.join(os.homedir(), ".eda-agent-studio");
  const baseDir =
    agentCoreHome?.trim() ||
    process.env.EDA_AGENT_CORE_HOME?.trim() ||
    path.join(studioHome, "agent_core");
  return path.join(baseDir, "config.toml");
}

function resolveAgentCoreSecretsPath(configPath = resolveAgentCoreConfigPath()): string {
  return path.join(path.dirname(configPath), "model-provider-secrets.json");
}

export function maskApiKey(raw: string | undefined): string | undefined {
  if (!raw) return undefined;
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  if (trimmed.length <= 8) {
    return "•".repeat(trimmed.length);
  }
  const prefix = trimmed.slice(0, Math.min(4, trimmed.length - 4));
  const suffix = trimmed.slice(-4);
  return `${prefix}••••${suffix}`;
}

function stripInlineComment(rawValue: string): string {
  let inDoubleQuote = false;
  let inSingleQuote = false;
  let escaped = false;
  for (let i = 0; i < rawValue.length; i += 1) {
    const ch = rawValue[i];
    if (escaped) {
      escaped = false;
      continue;
    }
    if (ch === "\\" && inDoubleQuote) {
      escaped = true;
      continue;
    }
    if (ch === '"' && !inSingleQuote) {
      inDoubleQuote = !inDoubleQuote;
      continue;
    }
    if (ch === "'" && !inDoubleQuote) {
      inSingleQuote = !inSingleQuote;
      continue;
    }
    if (ch === "#" && !inDoubleQuote && !inSingleQuote) {
      return rawValue.slice(0, i).trim();
    }
  }
  return rawValue.trim();
}

function parseTomlScalar(rawValue: string): string | number | boolean {
  const value = stripInlineComment(rawValue);
  if (
    (value.startsWith('"') && value.endsWith('"')) ||
    (value.startsWith("'") && value.endsWith("'"))
  ) {
    const inner = value.slice(1, -1);
    if (value.startsWith('"')) {
      return inner
        .replace(/\\"/g, '"')
        .replace(/\\\\/g, "\\")
        .replace(/\\n/g, "\n")
        .replace(/\\t/g, "\t");
    }
    return inner;
  }
  if (value === "true") return true;
  if (value === "false") return false;
  const normalizedNum = value.replace(/_/g, "");
  if (/^-?\d+$/.test(normalizedNum)) {
    const parsed = Number.parseInt(normalizedNum, 10);
    if (Number.isSafeInteger(parsed)) return parsed;
  }
  return value;
}

function formatTomlString(value: string): string {
  const escaped = value
    .replace(/\\/g, "\\\\")
    .replace(/"/g, '\\"')
    .replace(/\r/g, "\\r")
    .replace(/\n/g, "\\n");
  return `"${escaped}"`;
}

function normalizeWireApi(value: unknown): OpenAiWireApi {
  return value === "responses" ? "responses" : "chat";
}

function parsePositiveInt(value: unknown): number | undefined {
  if (typeof value === "number" && Number.isInteger(value) && value > 0) {
    return value;
  }
  if (typeof value === "string" && /^\d+$/.test(value.trim())) {
    const parsed = Number.parseInt(value.trim(), 10);
    if (Number.isSafeInteger(parsed) && parsed > 0) return parsed;
  }
  return undefined;
}

function parseFiniteNumber(value: unknown): number | undefined {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim()) {
    const parsed = Number(value.trim());
    if (Number.isFinite(parsed)) return parsed;
  }
  return undefined;
}

interface InternalParsedProvider {
  id: string;
  name: string;
  baseUrl: string;
  envKey?: string;
  apiKey?: string;
  model?: string;
  wireApi: OpenAiWireApi;
  contextWindow?: number;
  maxOutputTokens?: number;
  temperature?: number;
  topP?: number;
}

type RawProviderFields = Map<string, Record<string, string | number | boolean>>;

interface TomlProviderParseState {
  activeProvider: string | null;
  activeModel: string | null;
  currentSection: string | null;
  providers: RawProviderFields;
}

function recordTopLevelValue(state: TomlProviderParseState, key: string, value: unknown) {
  if (typeof value !== "string") return;
  if (key === "model_provider") state.activeProvider = value;
  if (key === "model") state.activeModel = value;
}

function recordProviderValue(
  section: string,
  key: string,
  value: string | number | boolean,
  providers: RawProviderFields,
) {
  const match = MODEL_PROVIDER_SECTION_REGEX.exec(section);
  if (!match) return;
  const id = match[1]!;
  let fields = providers.get(id);
  if (!fields) {
    fields = {};
    providers.set(id, fields);
  }
  fields[key] = value;
}

function parseProviderConfigLine(line: string, state: TomlProviderParseState) {
  const trimmed = line.trim();
  if (!trimmed || trimmed.startsWith("#")) return;

  const section = SECTION_HEADER_REGEX.exec(line);
  if (section) {
    state.currentSection = section[1]!.trim();
    return;
  }

  const setting = KEY_VALUE_REGEX.exec(line);
  if (!setting) return;
  const key = setting[1]!;
  const value = parseTomlScalar(setting[2]!);
  if (state.currentSection === null) {
    recordTopLevelValue(state, key, value);
  } else {
    recordProviderValue(state.currentSection, key, value, state.providers);
  }
}

function optionalStringField(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value : undefined;
}

function parseProviderFields(id: string, fields: Record<string, string | number | boolean>) {
  return {
    id,
    name: optionalStringField(fields.name) ?? id,
    baseUrl: optionalStringField(fields.base_url) ?? "",
    envKey: optionalStringField(fields.env_key),
    apiKey: optionalStringField(fields.api_key),
    model: optionalStringField(fields.model),
    wireApi: normalizeWireApi(fields.wire_api),
    contextWindow: parsePositiveInt(fields.custom_context_window ?? fields.context_window),
    maxOutputTokens: parsePositiveInt(fields.max_output_tokens),
    temperature: parseFiniteNumber(fields.temperature),
    topP: parseFiniteNumber(fields.top_p),
  } satisfies InternalParsedProvider;
}

export function parseAgentCoreTomlProviders(tomlText: string): {
  activeProvider: string | null;
  activeModel: string | null;
  providers: InternalParsedProvider[];
} {
  const state: TomlProviderParseState = {
    activeProvider: null,
    activeModel: null,
    currentSection: null,
    providers: new Map(),
  };
  const lines = tomlText.split(/\r?\n/);
  for (const line of lines) parseProviderConfigLine(line, state);
  const providers = [...state.providers].map(([id, fields]) => parseProviderFields(id, fields));
  return { activeProvider: state.activeProvider, activeModel: state.activeModel, providers };
}

function toPublicProfile(entry: InternalParsedProvider): OpenAiCustomProviderProfile {
  return {
    id: entry.id,
    name: entry.name,
    baseUrl: entry.baseUrl,
    envKey: entry.envKey,
    hasApiKey: Boolean(entry.apiKey),
    maskedApiKey: maskApiKey(entry.apiKey),
    model: entry.model,
    wireApi: entry.wireApi,
    contextWindow: entry.contextWindow,
    maxOutputTokens: entry.maxOutputTokens,
    temperature: entry.temperature,
    topP: entry.topP,
  };
}

function validateProviderId(id: string): string | undefined {
  if (PROVIDER_ID_REGEX.test(id)) return;
  return `Invalid provider id '${id}'. Use 1-64 characters matching [a-zA-Z0-9_-].`;
}

function validateBaseUrl(baseUrl: string): string | undefined {
  let parsedUrl: URL;
  try {
    parsedUrl = new URL(baseUrl);
  } catch {
    return `Invalid base_url '${baseUrl}'. Provide a valid http:// or https:// URL.`;
  }
  if (parsedUrl.protocol === "http:" || parsedUrl.protocol === "https:") return;
  return `Unsupported base_url protocol '${parsedUrl.protocol}'. Use http:// or https://.`;
}

function validateEnvKey(envKey: string | undefined): string | undefined {
  if (!envKey || /^[A-Z_][A-Z0-9_]*$/.test(envKey)) return;
  return `Invalid env_key '${envKey}'. Use uppercase letters, digits, and underscores.`;
}

function validatePositiveInteger(value: number | undefined, name: string): string | undefined {
  if (value === undefined || (Number.isInteger(value) && value > 0)) return;
  return `${name} must be a positive integer.`;
}

function validateRange(
  value: number | undefined,
  name: string,
  minimum: number,
  maximum: number,
): string | undefined {
  if (value === undefined || (Number.isFinite(value) && value >= minimum && value <= maximum)) {
    return;
  }
  return `${name} must be between ${minimum} and ${maximum}.`;
}

function validateProviderInput(input: OpenAiCustomProviderInput): void {
  const errors = [
    validateProviderId(input.id),
    validateBaseUrl(input.baseUrl),
    validateEnvKey(input.envKey),
    validatePositiveInteger(input.contextWindow, "context_window"),
    validatePositiveInteger(input.maxOutputTokens, "max_output_tokens"),
    validateRange(input.temperature, "temperature", 0, 2),
    validateRange(input.topP, "top_p", 0, 1),
  ];
  const error = errors.find((message) => message !== undefined);
  if (error) throw new Error(error);
}

function renderProviderSection(entry: InternalParsedProvider): string[] {
  const lines = [
    `[model_providers.${entry.id}]`,
    `name = ${formatTomlString(entry.name)}`,
    `base_url = ${formatTomlString(entry.baseUrl)}`,
  ];
  if (entry.envKey) {
    lines.push(`env_key = ${formatTomlString(entry.envKey)}`);
  }
  lines.push(`wire_api = ${formatTomlString(entry.wireApi)}`);
  if (entry.contextWindow !== undefined) {
    lines.push(`custom_context_window = ${entry.contextWindow}`);
  }
  if (entry.maxOutputTokens !== undefined) {
    lines.push(`max_output_tokens = ${entry.maxOutputTokens}`);
  }
  if (entry.temperature !== undefined) {
    lines.push(`temperature = ${entry.temperature}`);
  }
  if (entry.topP !== undefined) {
    lines.push(`top_p = ${entry.topP}`);
  }
  return lines;
}

function applyTopLevelValue(
  section: { header: string | null; lines: string[] },
  key: string,
  value: string | null,
) {
  const keyPattern = new RegExp(`^\\s*${key}\\s*=`);
  const existingIdx = section.lines.findIndex((line) => keyPattern.test(line));
  if (value === null) {
    if (existingIdx !== -1) section.lines.splice(existingIdx, 1);
    return;
  }

  const rendered = `${key} = ${formatTomlString(value)}`;
  if (existingIdx !== -1) {
    section.lines[existingIdx] = rendered;
    return;
  }
  let insertAt = section.lines.length;
  while (insertAt > 0 && section.lines[insertAt - 1]!.trim() === "") insertAt -= 1;
  section.lines.splice(insertAt, 0, rendered);
}

function applyTopLevelUpdates(
  section: { header: string | null; lines: string[] },
  updates: { model_provider?: string | null; model?: string | null } | undefined,
) {
  if (!updates) return;
  for (const [key, value] of Object.entries(updates)) {
    if (value !== undefined) applyTopLevelValue(section, key, value);
  }
}

function upsertTomlSection(
  sections: Array<{ header: string | null; lines: string[] }>,
  update: { header: string; lines: string[] } | undefined,
) {
  if (!update) return;
  const targetIdx = sections.findIndex((section) => section.header === update.header);
  const section = { header: update.header, lines: [...update.lines] };
  if (targetIdx === -1) {
    sections.push(section);
  } else {
    sections[targetIdx] = section;
  }
}

function updateTomlDocument(
  existingText: string,
  options: {
    topLevelUpdates?: { model_provider?: string | null; model?: string | null };
    upsertSection?: { header: string; lines: string[] };
    removeSectionHeader?: string;
  },
): string {
  const rawLines = existingText ? existingText.split(/\r?\n/) : [];
  const sections: Array<{ header: string | null; lines: string[] }> = [];
  let current: { header: string | null; lines: string[] } = { header: null, lines: [] };

  for (const line of rawLines) {
    const match = SECTION_HEADER_REGEX.exec(line);
    if (match) {
      sections.push(current);
      current = { header: match[1]!.trim(), lines: [line] };
    } else {
      current.lines.push(line);
    }
  }
  sections.push(current);

  applyTopLevelUpdates(sections[0]!, options.topLevelUpdates);

  // Remove section if requested
  let filteredSections = sections;
  if (options.removeSectionHeader) {
    filteredSections = sections.filter((section) => section.header !== options.removeSectionHeader);
  }

  upsertTomlSection(filteredSections, options.upsertSection);

  // Reassemble cleanly with single blank line between sections
  const blocks = filteredSections
    .map((section) => {
      const trimmedLines = [...section.lines];
      while (trimmedLines.length > 0 && trimmedLines[0]!.trim() === "") {
        trimmedLines.shift();
      }
      while (trimmedLines.length > 0 && trimmedLines[trimmedLines.length - 1]!.trim() === "") {
        trimmedLines.pop();
      }
      return trimmedLines.join("\n");
    })
    .filter((block) => block.length > 0);

  return blocks.length > 0 ? `${blocks.join("\n\n")}\n` : "";
}

async function readExistingConfigText(configPath: string): Promise<string> {
  try {
    return await readFile(configPath, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      return "";
    }
    throw error;
  }
}

async function writeConfigTextAtomic(configPath: string, content: string): Promise<void> {
  const dir = path.dirname(configPath);
  await mkdir(dir, { recursive: true });
  const tempPath = path.join(dir, `.config.toml.${randomUUID()}.tmp`);
  await writeFile(tempPath, content, { encoding: "utf8", mode: 0o600 });
  await rename(tempPath, configPath);
  await chmod(configPath, 0o600);
}

export async function readOpenAiProviderSecrets(
  configPath = resolveAgentCoreConfigPath(),
): Promise<Record<string, string>> {
  try {
    const value: unknown = JSON.parse(
      await readFile(resolveAgentCoreSecretsPath(configPath), "utf8"),
    );
    if (!value || typeof value !== "object" || Array.isArray(value)) return {};
    return Object.fromEntries(
      Object.entries(value).filter(
        (entry): entry is [string, string] =>
          typeof entry[1] === "string" && entry[1].trim().length > 0,
      ),
    );
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return {};
    throw error;
  }
}

export async function readOpenAiProviderApiKey(
  providerId: string,
  configPath = resolveAgentCoreConfigPath(),
): Promise<string | undefined> {
  return (await readOpenAiProviderSecrets(configPath))[providerId];
}

export async function buildOpenAiProviderEnvironment(
  configPath = resolveAgentCoreConfigPath(),
): Promise<Record<string, string>> {
  const [snapshot, secrets] = await Promise.all([
    readOpenAiCustomProvidersConfig(configPath),
    readOpenAiProviderSecrets(configPath),
  ]);
  const environment: Record<string, string> = {};
  for (const profile of snapshot.providers) {
    const secret = secrets[profile.id];
    if (profile.envKey && secret) environment[profile.envKey] = secret;
  }
  return environment;
}

async function writeProviderSecrets(
  configPath: string,
  secrets: Record<string, string>,
): Promise<void> {
  const secretPath = resolveAgentCoreSecretsPath(configPath);
  const dir = path.dirname(secretPath);
  await mkdir(dir, { recursive: true });
  const tempPath = path.join(dir, `.model-provider-secrets.${randomUUID()}.tmp`);
  await writeFile(tempPath, `${JSON.stringify(secrets, null, 2)}\n`, {
    encoding: "utf8",
    mode: 0o600,
  });
  await rename(tempPath, secretPath);
  await chmod(secretPath, 0o600);
}

export async function readOpenAiCustomProvidersConfig(
  configPath = resolveAgentCoreConfigPath(),
): Promise<OpenAiCustomProvidersConfigSnapshot> {
  const text = await readExistingConfigText(configPath);
  const parsed = parseAgentCoreTomlProviders(text);
  const secrets = await readOpenAiProviderSecrets(configPath);
  return {
    configPath,
    activeProvider: parsed.activeProvider,
    activeModel: parsed.activeModel,
    providers: parsed.providers.map((entry) =>
      toPublicProfile({ ...entry, apiKey: secrets[entry.id] ?? entry.apiKey }),
    ),
  };
}

function resolveProviderApiKey(
  input: OpenAiCustomProviderInput,
  secrets: Record<string, string>,
  previous: InternalParsedProvider | undefined,
): string | undefined {
  if (input.clearApiKey) return;
  const provided = input.apiKey?.trim();
  if (provided) return provided;
  return secrets[input.id] ?? previous?.apiKey;
}

export async function upsertOpenAiCustomProvider(
  input: OpenAiCustomProviderInput,
  configPath = resolveAgentCoreConfigPath(),
): Promise<OpenAiCustomProvidersConfigSnapshot> {
  validateProviderInput(input);
  const existingText = await readExistingConfigText(configPath);
  const parsed = parseAgentCoreTomlProviders(existingText);
  const secrets = await readOpenAiProviderSecrets(configPath);
  const previous = parsed.providers.find((provider) => provider.id === input.id);

  const nextApiKey = resolveProviderApiKey(input, secrets, previous);

  const nextEntry: InternalParsedProvider = {
    id: input.id,
    name: input.name?.trim() || previous?.name || input.id,
    baseUrl: input.baseUrl.trim(),
    envKey:
      input.envKey?.trim() ||
      `EDA_AGENT_CORE_API_KEY_${input.id.replace(/[^a-zA-Z0-9]/g, "_").toUpperCase()}`,
    apiKey: nextApiKey,
    model: input.model?.trim() || undefined,
    wireApi: normalizeWireApi(input.wireApi ?? previous?.wireApi ?? "chat"),
    contextWindow: input.contextWindow,
    maxOutputTokens: input.maxOutputTokens,
    temperature: input.temperature,
    topP: input.topP,
  };

  const nextText = updateTomlDocument(existingText, {
    topLevelUpdates: input.setAsActive
      ? {
          model_provider: nextEntry.id,
          ...(nextEntry.model ? { model: nextEntry.model } : {}),
        }
      : undefined,
    upsertSection: {
      header: `model_providers.${nextEntry.id}`,
      lines: renderProviderSection(nextEntry),
    },
  });

  if (nextApiKey) secrets[input.id] = nextApiKey;
  else delete secrets[input.id];
  await writeConfigTextAtomic(configPath, nextText);
  await writeProviderSecrets(configPath, secrets);
  return readOpenAiCustomProvidersConfig(configPath);
}

export async function deleteOpenAiCustomProvider(
  providerId: string,
  configPath = resolveAgentCoreConfigPath(),
): Promise<OpenAiCustomProvidersConfigSnapshot> {
  if (!PROVIDER_ID_REGEX.test(providerId)) {
    throw new Error(`Invalid provider id '${providerId}'.`);
  }
  const existingText = await readExistingConfigText(configPath);
  const parsed = parseAgentCoreTomlProviders(existingText);
  const secrets = await readOpenAiProviderSecrets(configPath);
  const nextText = updateTomlDocument(existingText, {
    topLevelUpdates: parsed.activeProvider === providerId ? { model_provider: null } : undefined,
    removeSectionHeader: `model_providers.${providerId}`,
  });
  await writeConfigTextAtomic(configPath, nextText);
  delete secrets[providerId];
  await writeProviderSecrets(configPath, secrets);
  return readOpenAiCustomProvidersConfig(configPath);
}

export async function setActiveOpenAiProvider(
  providerId: string | null,
  model?: string | null,
  configPath = resolveAgentCoreConfigPath(),
): Promise<OpenAiCustomProvidersConfigSnapshot> {
  if (providerId !== null && !PROVIDER_ID_REGEX.test(providerId)) {
    throw new Error(`Invalid provider id '${providerId}'.`);
  }
  const existingText = await readExistingConfigText(configPath);
  const nextText = updateTomlDocument(existingText, {
    topLevelUpdates: {
      model_provider: providerId,
      ...(model !== undefined ? { model } : {}),
    },
  });
  await writeConfigTextAtomic(configPath, nextText);
  return readOpenAiCustomProvidersConfig(configPath);
}
