import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

const PROVIDER_ID_REGEX = /^[a-zA-Z0-9_-]{1,64}$/;
const SECTION_HEADER_REGEX = /^\s*\[([^\]]+)\]\s*(?:#.*)?$/;
const MODEL_PROVIDER_SECTION_REGEX = /^model_providers\.([a-zA-Z0-9_-]+)$/;
const KEY_VALUE_REGEX = /^\s*([A-Za-z0-9_-]+)\s*=\s*(.+?)\s*$/;

export function resolveAgentCoreConfigPath(agentCoreHome) {
  const studioHome =
    process.env.EDA_STUDIO_HOME?.trim() || path.join(os.homedir(), ".eda-agent-studio");
  const baseDir =
    (typeof agentCoreHome === "string" && agentCoreHome.trim()) ||
    process.env.EDA_AGENT_CORE_HOME?.trim() ||
    path.join(studioHome, "agent_core");
  return path.join(baseDir, "config.toml");
}

export function maskApiKey(raw) {
  if (!raw || typeof raw !== "string") return undefined;
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  if (trimmed.length <= 8) return "•".repeat(trimmed.length);
  return `${trimmed.slice(0, Math.min(4, trimmed.length - 4))}••••${trimmed.slice(-4)}`;
}

function stripInlineComment(rawValue) {
  let inDouble = false;
  let inSingle = false;
  let escaped = false;
  for (let i = 0; i < rawValue.length; i += 1) {
    const ch = rawValue[i];
    if (escaped) {
      escaped = false;
      continue;
    }
    if (ch === "\\" && inDouble) {
      escaped = true;
      continue;
    }
    if (ch === '"' && !inSingle) {
      inDouble = !inDouble;
      continue;
    }
    if (ch === "'" && !inDouble) {
      inSingle = !inSingle;
      continue;
    }
    if (ch === "#" && !inDouble && !inSingle) {
      return rawValue.slice(0, i).trim();
    }
  }
  return rawValue.trim();
}

function parseTomlScalar(rawValue) {
  const value = stripInlineComment(rawValue);
  if (
    (value.startsWith('"') && value.endsWith('"')) ||
    (value.startsWith("'") && value.endsWith("'"))
  ) {
    const inner = value.slice(1, -1);
    return value.startsWith('"')
      ? inner
          .replace(/\\"/g, '"')
          .replace(/\\\\/g, "\\")
          .replace(/\\n/g, "\n")
          .replace(/\\t/g, "\t")
      : inner;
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

function formatTomlString(value) {
  return `"${String(value)
    .replace(/\\/g, "\\\\")
    .replace(/"/g, '\\"')
    .replace(/\r/g, "\\r")
    .replace(/\n/g, "\\n")}"`;
}

function parsePositiveInt(value) {
  if (typeof value === "number" && Number.isInteger(value) && value > 0) return value;
  if (typeof value === "string" && /^\d+$/.test(value.trim())) {
    const parsed = Number.parseInt(value.trim(), 10);
    if (Number.isSafeInteger(parsed) && parsed > 0) return parsed;
  }
  return undefined;
}

export function parseAgentCoreTomlProviders(tomlText) {
  let activeProvider = null;
  let activeModel = null;
  let activeContextWindow;
  const rawProviders = new Map();
  let currentSection = null;

  for (const line of String(tomlText || "").split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const sectionMatch = SECTION_HEADER_REGEX.exec(line);
    if (sectionMatch) {
      currentSection = sectionMatch[1].trim();
      continue;
    }
    const kvMatch = KEY_VALUE_REGEX.exec(line);
    if (!kvMatch) continue;
    const key = kvMatch[1];
    const value = parseTomlScalar(kvMatch[2]);
    if (currentSection === null) {
      if (key === "model_provider" && typeof value === "string") activeProvider = value;
      else if (key === "model" && typeof value === "string") activeModel = value;
      else if (key === "model_context_window") activeContextWindow = parsePositiveInt(value);
      continue;
    }
    const providerMatch = MODEL_PROVIDER_SECTION_REGEX.exec(currentSection);
    if (providerMatch) {
      const id = providerMatch[1];
      let entry = rawProviders.get(id);
      if (!entry) {
        entry = {};
        rawProviders.set(id, entry);
      }
      entry[key] = value;
    }
  }

  const providers = [];
  for (const [id, fields] of rawProviders.entries()) {
    providers.push({
      id,
      name: typeof fields.name === "string" && fields.name.trim() ? fields.name : id,
      baseUrl: typeof fields.base_url === "string" ? fields.base_url : "",
      envKey:
        typeof fields.env_key === "string" && fields.env_key.trim() ? fields.env_key : undefined,
      apiKey:
        typeof fields.api_key === "string" && fields.api_key.trim() ? fields.api_key : undefined,
      model: typeof fields.model === "string" && fields.model.trim() ? fields.model : undefined,
      wireApi: fields.wire_api === "chat" ? "chat" : "responses",
      contextWindow: parsePositiveInt(fields.context_window),
      maxOutputTokens: parsePositiveInt(fields.max_output_tokens),
    });
  }
  return { activeProvider, activeModel, activeContextWindow, providers };
}

function renderProviderSection(entry) {
  const lines = [
    `[model_providers.${entry.id}]`,
    `name = ${formatTomlString(entry.name)}`,
    `base_url = ${formatTomlString(entry.baseUrl)}`,
  ];
  if (entry.envKey) lines.push(`env_key = ${formatTomlString(entry.envKey)}`);
  if (entry.apiKey) lines.push(`api_key = ${formatTomlString(entry.apiKey)}`);
  lines.push(`wire_api = ${formatTomlString(entry.wireApi)}`);
  return lines;
}

function updateTomlDocument(existingText, options) {
  const rawLines = existingText ? existingText.split(/\r?\n/) : [];
  const sections = [];
  let current = { header: null, lines: [] };
  for (const line of rawLines) {
    const match = SECTION_HEADER_REGEX.exec(line);
    if (match) {
      sections.push(current);
      current = { header: match[1].trim(), lines: [line] };
    } else {
      current.lines.push(line);
    }
  }
  sections.push(current);

  const top = sections[0];
  if (options.topLevelUpdates) {
    for (const [key, val] of Object.entries(options.topLevelUpdates)) {
      if (val === undefined) continue;
      const pattern = new RegExp(`^\\s*${key}\\s*=`);
      const idx = top.lines.findIndex((l) => pattern.test(l));
      if (val === null) {
        if (idx !== -1) top.lines.splice(idx, 1);
      } else {
        const rendered = `${key} = ${typeof val === "string" ? formatTomlString(val) : val}`;
        if (idx !== -1) top.lines[idx] = rendered;
        else top.lines.push(rendered);
      }
    }
  }

  let nextSections = options.removeSectionHeader
    ? sections.filter((s) => s.header !== options.removeSectionHeader)
    : sections;

  if (options.upsertSection) {
    const idx = nextSections.findIndex((s) => s.header === options.upsertSection.header);
    if (idx !== -1) {
      nextSections[idx] = {
        header: options.upsertSection.header,
        lines: [...options.upsertSection.lines],
      };
    } else {
      nextSections.push({
        header: options.upsertSection.header,
        lines: [...options.upsertSection.lines],
      });
    }
  }

  const blocks = nextSections
    .map((section) => {
      const trimmed = [...section.lines];
      while (trimmed.length && trimmed[0].trim() === "") trimmed.shift();
      while (trimmed.length && trimmed[trimmed.length - 1].trim() === "") trimmed.pop();
      return trimmed.join("\n");
    })
    .filter(Boolean);
  return blocks.length ? `${blocks.join("\n\n")}\n` : "";
}

async function readText(configPath) {
  try {
    return await readFile(configPath, "utf8");
  } catch (error) {
    if (error && error.code === "ENOENT") return "";
    throw error;
  }
}

async function writeAtomic(configPath, content) {
  const dir = path.dirname(configPath);
  await mkdir(dir, { recursive: true });
  const temp = path.join(dir, `.config.toml.${randomUUID()}.tmp`);
  await writeFile(temp, content, { encoding: "utf8", mode: 0o600 });
  await rename(temp, configPath);
}

export async function readOpenAiConfig(configPath = resolveAgentCoreConfigPath()) {
  const parsed = parseAgentCoreTomlProviders(await readText(configPath));
  return {
    configPath,
    activeProvider: parsed.activeProvider,
    activeModel: parsed.activeModel,
    providers: parsed.providers.map((entry) => ({
      id: entry.id,
      name: entry.name,
      baseUrl: entry.baseUrl,
      envKey: entry.envKey,
      hasApiKey: Boolean(entry.apiKey),
      maskedApiKey: maskApiKey(entry.apiKey),
      model: entry.id === parsed.activeProvider ? (parsed.activeModel ?? entry.model) : entry.model,
      wireApi: entry.wireApi,
      contextWindow:
        entry.id === parsed.activeProvider
          ? (parsed.activeContextWindow ?? entry.contextWindow)
          : entry.contextWindow,
    })),
  };
}

export async function saveOpenAiProvider(input, configPath = resolveAgentCoreConfigPath()) {
  if (!PROVIDER_ID_REGEX.test(input.id)) {
    throw new Error(`Invalid provider id '${input.id}'`);
  }
  const parsedUrl = new URL(input.baseUrl);
  if (parsedUrl.protocol !== "http:" && parsedUrl.protocol !== "https:") {
    throw new Error("baseUrl must use http:// or https://");
  }
  if (input.wireApi && input.wireApi !== "responses") {
    throw new Error("Agent Core custom providers require the Responses API");
  }
  if (input.maxOutputTokens !== undefined) {
    throw new Error("Agent Core does not accept a per-provider maximum output token count");
  }
  const existing = await readText(configPath);
  const parsed = parseAgentCoreTomlProviders(existing);
  const active = input.setAsActive || parsed.activeProvider === input.id;
  if (!active && (input.model?.trim() || input.contextWindow !== undefined)) {
    throw new Error("Set the provider as active to configure its model or context window");
  }
  const prev = parsed.providers.find((p) => p.id === input.id);
  const nextEntry = {
    id: input.id,
    name: input.name?.trim() || prev?.name || input.id,
    baseUrl: input.baseUrl.trim(),
    envKey: input.envKey?.trim() || undefined,
    apiKey: input.clearApiKey ? undefined : input.apiKey?.trim() || prev?.apiKey,
    model: input.model?.trim() || undefined,
    wireApi: "responses",
  };
  const nextText = updateTomlDocument(existing, {
    topLevelUpdates: active
      ? {
          model_provider: input.setAsActive ? nextEntry.id : undefined,
          model: nextEntry.model,
          model_context_window: parsePositiveInt(input.contextWindow),
        }
      : undefined,
    upsertSection: {
      header: `model_providers.${nextEntry.id}`,
      lines: renderProviderSection(nextEntry),
    },
  });
  await writeAtomic(configPath, nextText);
  return readOpenAiConfig(configPath);
}

export async function deleteOpenAiProvider(providerId, configPath = resolveAgentCoreConfigPath()) {
  if (!PROVIDER_ID_REGEX.test(providerId)) {
    throw new Error(`Invalid provider id '${providerId}'`);
  }
  const existing = await readText(configPath);
  const parsed = parseAgentCoreTomlProviders(existing);
  const nextText = updateTomlDocument(existing, {
    topLevelUpdates: parsed.activeProvider === providerId ? { model_provider: null } : undefined,
    removeSectionHeader: `model_providers.${providerId}`,
  });
  await writeAtomic(configPath, nextText);
  return readOpenAiConfig(configPath);
}
