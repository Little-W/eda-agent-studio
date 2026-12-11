import { z } from "zod";
import type { Node } from "../shared/workflows.js";
import type {
  PaseoAgent,
  PaseoAgentConfig,
  PaseoApi,
  PaseoProviderSnapshotResult,
} from "./paseo-types.js";
import { readWorkflowPrompt } from "./workflow-prompt.js";

type CatalogEntry = PaseoProviderSnapshotResult["entries"][number];
type Model = NonNullable<CatalogEntry["models"]>[number];
type Profile = NonNullable<
  Awaited<ReturnType<PaseoApi["config"]["get"]>>["config"]["agentProfiles"]
>[number];
type Conversation = Pick<PaseoAgent, "provider" | "model" | "currentModeId" | "thinkingOptionId">;

const providerOptions = z.record(z.string(), z.json());
const legacyPresets = new Set(["", "standard"]);

export const text = (value: unknown) => (typeof value === "string" ? value.trim() : "");

function providerAndModel(value: string) {
  const separator = value.indexOf("/");
  if (separator <= 0 || separator === value.length - 1) {
    throw new Error("Choose a model using Paseo's provider/model format.");
  }
  return { provider: value.slice(0, separator), model: value.slice(separator + 1) };
}

function selectableModels(entry: CatalogEntry) {
  return (entry.models ?? []).filter((model) => model.isSelectable !== false);
}

// DSH qualified OpenCode routes by backend. Preserve that backend as part of
// the model ID, and never look for the same model under a different provider.
export function legacyOpenCodeRoute(provider: string, model: string) {
  const backend = /^opencode:([\w.-]+)$/.exec(provider)?.[1];
  if (!backend || !model) return undefined;
  if (model.includes("/") && !model.startsWith(`${backend}/`)) return undefined;
  return { provider: "opencode", model: model.includes("/") ? model : `${backend}/${model}` };
}

export function catalogModel<T extends { id: string; aliases?: string[]; isSelectable?: boolean }>(
  models: T[],
  modelId: string,
  provider?: string,
) {
  const separator = modelId.indexOf("/");
  const backend = provider === "opencode" && separator > 0 ? modelId.slice(0, separator + 1) : "";
  const choices = models.filter(
    (model) => model.isSelectable !== false && model.id.startsWith(backend),
  );
  const exact = choices.find(({ id }) => id === modelId);
  if (exact) return exact;
  const aliases = choices.filter((model) => model.aliases?.includes(modelId));
  return aliases.length === 1 ? aliases[0] : undefined;
}

export async function workflowProviderCatalog(
  paseo: PaseoApi,
  cwd?: string,
  required: string[] = [],
) {
  let snapshot = await paseo.providers.snapshot({ cwd });
  const pending = new Set(
    required.filter((provider) => {
      const entry = snapshot.entries.find((item) => item.provider === provider);
      return !entry || (entry.enabled && entry.status === "loading");
    }),
  );
  if (pending.size) {
    await Promise.allSettled(
      [...pending].map((provider) => paseo.providers.listModels(provider, { cwd })),
    );
    snapshot = await paseo.providers.snapshot({ cwd });
  }
  if (
    !snapshot.entries.some(
      (entry) => entry.enabled && entry.status === "ready" && entry.models?.length,
    )
  ) {
    snapshot = await paseo.providers
      .waitForReady({ cwd, timeoutMs: 7000 })
      .catch(() => paseo.providers.snapshot({ cwd }));
  }
  return snapshot.entries.filter((entry) => entry.enabled && entry.status === "ready");
}

export function workbenchModels(catalog: CatalogEntry[]) {
  return catalog.flatMap((entry) =>
    selectableModels(entry).map((model) => ({
      provider: entry.provider,
      providerName: entry.label ?? entry.provider,
      model: model.id,
      modelName: model.label,
      isDefault: model.isDefault === true,
      description: model.description,
      efforts: (model.thinkingOptions ?? []).map(({ id, label }) => ({ id, name: label })),
      modes: (entry.modes ?? []).map(({ id, label }) => ({ id, name: label })),
    })),
  );
}

export async function workbenchProfiles(paseo: PaseoApi) {
  return (await paseo.config.get()).config.agentProfiles ?? [];
}

export function workbenchProfileOptions(profiles: Profile[], catalog: CatalogEntry[]) {
  const enabled = new Set(catalog.map((entry) => entry.provider));
  return profiles
    .filter((profile) => enabled.has(profile.provider))
    .map((profile) => ({
      id: profile.id,
      name: profile.name,
      provider: profile.provider,
      model: profile.model,
      modeId: profile.modeId,
      thinkingOptionId: profile.thinkingOptionId,
    }));
}

function selectModel(
  catalog: CatalogEntry[],
  provider?: string,
  modelId?: string,
): { entry: CatalogEntry; model: Model } {
  const entries = provider ? catalog.filter((entry) => entry.provider === provider) : catalog;
  if (!entries.length) {
    throw new Error(
      provider
        ? `Paseo provider ${provider} is unavailable in this workspace.`
        : "Configure a Paseo model provider before running workflows.",
    );
  }
  if (modelId) {
    const matches = entries.flatMap((entry) => {
      const model = catalogModel(entry.models ?? [], modelId, entry.provider);
      return model ? [{ entry, model }] : [];
    });
    if (matches.length === 1) return matches[0]!;
    if (matches.length > 1) throw new Error(`Choose a Paseo provider for model ${modelId}.`);
    throw new Error(
      `Paseo model ${provider ? `${provider}/` : ""}${modelId} is unavailable in this workspace.`,
    );
  }
  for (const entry of entries) {
    const models = selectableModels(entry);
    const model = models.find((row) => row.isDefault) ?? models[0];
    if (model) return { entry, model };
  }
  throw new Error(
    provider
      ? `Paseo provider ${provider} has no selectable models.`
      : "Configure a Paseo model provider before running workflows.",
  );
}

function checkConfig(
  entry: CatalogEntry,
  model: Model,
  config: Omit<PaseoAgentConfig, "provider">,
): PaseoAgentConfig {
  if (config.modeId && !entry.modes?.some((mode) => mode.id === config.modeId)) {
    throw new Error(`Paseo mode ${config.modeId} is unavailable for ${entry.provider}.`);
  }
  if (
    config.thinkingOptionId &&
    !model.thinkingOptions?.some((option) => option.id === config.thinkingOptionId)
  ) {
    throw new Error(
      `Paseo thinking option ${config.thinkingOptionId} is unavailable for ${entry.provider}/${model.id}.`,
    );
  }
  return { provider: `${entry.provider}/${model.id}`, ...config };
}

export interface WorkflowAgentSelection {
  paseo: PaseoApi;
  cwd: string;
  nodes?: Iterable<Node>;
  preferredProvider?: string;
  profileId?: string;
  defaultProvider?: string;
  conversation?: Conversation;
}

function baseSelection(input: WorkflowAgentSelection, profile?: Profile) {
  if (input.preferredProvider) return providerAndModel(input.preferredProvider);
  if (profile) return { provider: profile.provider, model: profile.model };
  if (input.conversation) {
    return { provider: input.conversation.provider, model: input.conversation.model ?? undefined };
  }
  if (input.defaultProvider) return providerAndModel(input.defaultProvider);
  return {};
}

type Selection = ReturnType<typeof selectModel>;

function profileOptions(profile?: Profile) {
  return profile?.options ?? profile?.featureValues;
}

function createBaseConfig(base: Selection, conversation?: Conversation, profile?: Profile) {
  const inheritedMode =
    conversation?.provider === base.entry.provider ? conversation.currentModeId : undefined;
  const inheritedThinking =
    conversation?.provider === base.entry.provider && conversation.model === base.model.id
      ? conversation.thinkingOptionId
      : undefined;
  const applied = profile?.provider === base.entry.provider ? profile : undefined;
  const options = profileOptions(applied);
  return checkConfig(base.entry, base.model, {
    modeId: applied?.modeId ?? inheritedMode ?? undefined,
    thinkingOptionId: applied?.thinkingOptionId ?? inheritedThinking ?? undefined,
    options: options ? providerOptions.parse(options) : undefined,
    systemPrompt: applied?.systemPrompt,
  });
}

export function priorMode(catalog: Pick<CatalogEntry, "provider" | "modes">[], value: string) {
  for (const { provider, modes } of catalog) {
    const mode = modes?.find(({ id }) => `${provider}/${id}` === value);
    if (mode) return { provider, modeId: mode.id };
  }
  return undefined;
}

const migrationAnnotation = z.object({ issues: z.array(z.string()) });

function roleRoute(data: Node["data"], providerHint?: string, modelHint?: string) {
  const provider = text(data.provider) || providerHint;
  const model = text(data.model) || modelHint;
  const migrationIssues = migrationAnnotation.safeParse(data.legacyModelMigration).data?.issues;
  if (!provider && model && migrationIssues?.includes("model-provider-unspecified")) {
    throw new Error(`Choose a Paseo provider for model ${model}.`);
  }
  return legacyOpenCodeRoute(provider ?? "", model ?? "") ?? { provider, model };
}

function selectRoleModel(
  node: Node,
  catalog: CatalogEntry[],
  profiles: Profile[],
  base: Selection,
) {
  const presetId = text(node.data.presetId);
  const profile = profiles.find((item) => item.id === presetId);
  const oldMode =
    !profile && !legacyPresets.has(presetId) ? priorMode(catalog, presetId) : undefined;
  if (!legacyPresets.has(presetId) && !profile && !oldMode) {
    throw new Error(
      `Choose a Paseo profile for ${text(node.data.label) || node.id}. Profile ${presetId} is unavailable.`,
    );
  }
  const route = roleRoute(node.data, profile?.provider ?? oldMode?.provider);
  if (oldMode && oldMode.provider !== route.provider) {
    throw new Error(`Paseo mode ${oldMode.modeId} belongs to ${oldMode.provider}.`);
  }
  const applied = profile?.provider === route.provider ? profile : undefined;
  const model = route.model || applied?.model;
  const chosen =
    route.provider || model
      ? selectModel(catalog, route.provider ?? base.entry.provider, model)
      : base;
  return { chosen, profile: applied, legacyModeId: oldMode?.modeId };
}

function roleOptions(
  data: Node["data"],
  profile: Profile | undefined,
  baseOptions: PaseoAgentConfig["options"],
) {
  const inherited = profileOptions(profile) ?? baseOptions;
  const own =
    data.providerOptions === undefined ? undefined : providerOptions.parse(data.providerOptions);
  return own || inherited ? providerOptions.parse({ ...inherited, ...own }) : undefined;
}

async function rolePrompt(
  node: Node,
  cwd: string,
  profile: Profile | undefined,
  defaultPrompt?: string,
) {
  const file = text(node.data.promptFilePath);
  if (file) return readWorkflowPrompt(cwd, file);
  return text(node.data.systemPrompt) || profile?.systemPrompt || defaultPrompt;
}

async function createRoleConfig(
  node: Node,
  cwd: string,
  resolved: ReturnType<typeof selectRoleModel>,
  baseConfig: PaseoAgentConfig,
  base: Selection,
) {
  const { chosen, profile, legacyModeId } = resolved;
  const sameProvider = chosen.entry.provider === base.entry.provider;
  const sameModel = sameProvider && chosen.model.id === base.model.id;
  return checkConfig(chosen.entry, chosen.model, {
    modeId:
      text(node.data.modeId) ||
      profile?.modeId ||
      legacyModeId ||
      (sameProvider ? baseConfig.modeId : undefined),
    thinkingOptionId:
      text(node.data.reasoning) ||
      text(node.data.thinking) ||
      profile?.thinkingOptionId ||
      (sameModel ? baseConfig.thinkingOptionId : undefined),
    options: roleOptions(node.data, profile, sameProvider ? baseConfig.options : undefined),
    systemPrompt: await rolePrompt(node, cwd, profile, baseConfig.systemPrompt),
  });
}

export async function resolveWorkflowAgentConfigs(input: WorkflowAgentSelection) {
  const roles = [...(input.nodes ?? [])].filter(
    (node) => node.kind === "agent" || node.kind === "parent",
  );
  const profiles =
    input.profileId || roles.some((node) => !legacyPresets.has(text(node.data.presetId)))
      ? await workbenchProfiles(input.paseo)
      : [];
  const profile = profiles.find(({ id }) => id === input.profileId);
  if (input.profileId && !profile)
    throw new Error(`Paseo profile ${input.profileId} is unavailable.`);
  const selection = baseSelection(input, profile);
  const required = [
    selection.provider,
    ...roles.map((role) => {
      const provider = text(role.data.provider);
      const presetId = text(role.data.presetId);
      return (
        legacyOpenCodeRoute(provider, text(role.data.model))?.provider ||
        provider ||
        profiles.find((item) => item.id === presetId)?.provider ||
        (legacyPresets.has(presetId) ? undefined : presetId.split("/")[0])
      );
    }),
  ].filter((provider): provider is string => !!provider);
  const catalog = await workflowProviderCatalog(input.paseo, input.cwd, required);
  const base = selectModel(catalog, selection.provider, selection.model);
  const baseConfig = createBaseConfig(base, input.conversation, profile);
  const agentConfigs = Object.fromEntries(
    await Promise.all(
      roles.map(async (node) => {
        const selected = selectRoleModel(node, catalog, profiles, base);
        return [
          node.id,
          await createRoleConfig(node, input.cwd, selected, baseConfig, base),
        ] as const;
      }),
    ),
  );
  return { provider: baseConfig.provider, baseConfig, agentConfigs };
}
