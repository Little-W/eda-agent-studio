import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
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

export const resolveCodexConfigPath = resolveAgentCoreConfigPath;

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
}

export function parseCodexTomlProviders(tomlText: string): {
  activeProvider: string | null;
  activeModel: string | null;
  providers: InternalParsedProvider[];
} {
  let activeProvider: string | null = null;
  let activeModel: string | null = null;
  const rawProviders = new Map<string, Record<string, string | number | boolean>>();

  let currentSection: string | null = null;
  const lines = tomlText.split(/\r?\n/);
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;

    const sectionMatch = SECTION_HEADER_REGEX.exec(line);
    if (sectionMatch) {
      currentSection = sectionMatch[1]!.trim();
      continue;
    }

    const kvMatch = KEY_VALUE_REGEX.exec(line);
    if (!kvMatch) continue;
    const key = kvMatch[1]!;
    const value = parseTomlScalar(kvMatch[2]!);

    if (currentSection === null) {
      if (key === "model_provider" && typeof value === "string") {
        activeProvider = value;
      } else if (key === "model" && typeof value === "string") {
        activeModel = value;
      }
      continue;
    }

    const providerMatch = MODEL_PROVIDER_SECTION_REGEX.exec(currentSection);
    if (providerMatch) {
      const id = providerMatch[1]!;
      let entry = rawProviders.get(id);
      if (!entry) {
        entry = {};
        rawProviders.set(id, entry);
      }
      entry[key] = value;
    }
  }

  const providers: InternalParsedProvider[] = [];
  for (const [id, fields] of rawProviders.entries()) {
    const baseUrl = typeof fields.base_url === "string" ? fields.base_url : "";
    const name = typeof fields.name === "string" && fields.name.trim() ? fields.name : id;
    const envKey = typeof fields.env_key === "string" && fields.env_key.trim() ? fields.env_key : undefined;
    const apiKey = typeof fields.api_key === "string" && fields.api_key.trim() ? fields.api_key : undefined;
    const model = typeof fields.model === "string" && fields.model.trim() ? fields.model : undefined;
    providers.push({
      id,
      name,
      baseUrl,
      envKey,
      apiKey,
      model,
      wireApi: normalizeWireApi(fields.wire_api),
      contextWindow: parsePositiveInt(fields.context_window),
      maxOutputTokens: parsePositiveInt(fields.max_output_tokens),
    });
  }

  return { activeProvider, activeModel, providers };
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
  };
}

function validateProviderInput(input: OpenAiCustomProviderInput): void {
  if (!PROVIDER_ID_REGEX.test(input.id)) {
    throw new Error(
      `Invalid provider id '${input.id}'. Use 1-64 characters matching [a-zA-Z0-9_-].`,
    );
  }
  let parsedUrl: URL;
  try {
    parsedUrl = new URL(input.baseUrl);
  } catch {
    throw new Error(`Invalid base_url '${input.baseUrl}'. Provide a valid http:// or https:// URL.`);
  }
  if (parsedUrl.protocol !== "http:" && parsedUrl.protocol !== "https:") {
    throw new Error(`Unsupported base_url protocol '${parsedUrl.protocol}'. Use http:// or https://.`);
  }
  if (input.envKey && !/^[A-Z_][A-Z0-9_]*$/.test(input.envKey)) {
    throw new Error(`Invalid env_key '${input.envKey}'. Use uppercase letters, digits, and underscores.`);
  }
  if (input.contextWindow !== undefined && (!Number.isInteger(input.contextWindow) || input.contextWindow <= 0)) {
    throw new Error("context_window must be a positive integer.");
  }
  if (
    input.maxOutputTokens !== undefined &&
    (!Number.isInteger(input.maxOutputTokens) || input.maxOutputTokens <= 0)
  ) {
    throw new Error("max_output_tokens must be a positive integer.");
  }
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
  if (entry.apiKey) {
    lines.push(`api_key = ${formatTomlString(entry.apiKey)}`);
  }
  if (entry.model) {
    lines.push(`model = ${formatTomlString(entry.model)}`);
  }
  lines.push(`wire_api = ${formatTomlString(entry.wireApi)}`);
  if (entry.contextWindow !== undefined) {
    lines.push(`context_window = ${entry.contextWindow}`);
  }
  if (entry.maxOutputTokens !== undefined) {
    lines.push(`max_output_tokens = ${entry.maxOutputTokens}`);
  }
  return lines;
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

  // Update top-level keys (section header === null)
  const topSection = sections[0]!;
  if (options.topLevelUpdates) {
    for (const [key, val] of Object.entries(options.topLevelUpdates)) {
      if (val === undefined) continue;
      const keyPattern = new RegExp(`^\\s*${key}\\s*=`);
      const existingIdx = topSection.lines.findIndex((line) => keyPattern.test(line));
      if (val === null) {
        if (existingIdx !== -1) topSection.lines.splice(existingIdx, 1);
      } else {
        const rendered = `${key} = ${formatTomlString(val)}`;
        if (existingIdx !== -1) {
          topSection.lines[existingIdx] = rendered;
        } else {
          let insertAt = topSection.lines.length;
          while (insertAt > 0 && topSection.lines[insertAt - 1]!.trim() === "") {
            insertAt -= 1;
          }
          topSection.lines.splice(insertAt, 0, rendered);
        }
      }
    }
  }

  // Remove section if requested
  let filteredSections = sections;
  if (options.removeSectionHeader) {
    filteredSections = sections.filter((section) => section.header !== options.removeSectionHeader);
  }

  // Upsert section if requested
  if (options.upsertSection) {
    const targetIdx = filteredSections.findIndex(
      (section) => section.header === options.upsertSection!.header,
    );
    if (targetIdx !== -1) {
      filteredSections[targetIdx] = {
        header: options.upsertSection.header,
        lines: [...options.upsertSection.lines],
      };
    } else {
      filteredSections.push({
        header: options.upsertSection.header,
        lines: [...options.upsertSection.lines],
      });
    }
  }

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
}

export async function readOpenAiCustomProvidersConfig(
  configPath = resolveCodexConfigPath(),
): Promise<OpenAiCustomProvidersConfigSnapshot> {
  const text = await readExistingConfigText(configPath);
  const parsed = parseCodexTomlProviders(text);
  return {
    configPath,
    activeProvider: parsed.activeProvider,
    activeModel: parsed.activeModel,
    providers: parsed.providers.map(toPublicProfile),
  };
}

export async function upsertOpenAiCustomProvider(
  input: OpenAiCustomProviderInput,
  configPath = resolveCodexConfigPath(),
): Promise<OpenAiCustomProvidersConfigSnapshot> {
  validateProviderInput(input);
  const existingText = await readExistingConfigText(configPath);
  const parsed = parseCodexTomlProviders(existingText);
  const previous = parsed.providers.find((provider) => provider.id === input.id);

  const nextApiKey = input.clearApiKey
    ? undefined
    : input.apiKey?.trim()
      ? input.apiKey.trim()
      : previous?.apiKey;

  const nextEntry: InternalParsedProvider = {
    id: input.id,
    name: input.name?.trim() || previous?.name || input.id,
    baseUrl: input.baseUrl.trim(),
    envKey: input.envKey?.trim() || undefined,
    apiKey: nextApiKey,
    model: input.model?.trim() || undefined,
    wireApi: normalizeWireApi(input.wireApi ?? previous?.wireApi ?? "chat"),
    contextWindow: input.contextWindow,
    maxOutputTokens: input.maxOutputTokens,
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

  await writeConfigTextAtomic(configPath, nextText);
  return readOpenAiCustomProvidersConfig(configPath);
}

export async function deleteOpenAiCustomProvider(
  providerId: string,
  configPath = resolveCodexConfigPath(),
): Promise<OpenAiCustomProvidersConfigSnapshot> {
  if (!PROVIDER_ID_REGEX.test(providerId)) {
    throw new Error(`Invalid provider id '${providerId}'.`);
  }
  const existingText = await readExistingConfigText(configPath);
  const parsed = parseCodexTomlProviders(existingText);
  const nextText = updateTomlDocument(existingText, {
    topLevelUpdates:
      parsed.activeProvider === providerId ? { model_provider: null } : undefined,
    removeSectionHeader: `model_providers.${providerId}`,
  });
  await writeConfigTextAtomic(configPath, nextText);
  return readOpenAiCustomProvidersConfig(configPath);
}

export async function setActiveOpenAiProvider(
  providerId: string | null,
  model?: string | null,
  configPath = resolveCodexConfigPath(),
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
