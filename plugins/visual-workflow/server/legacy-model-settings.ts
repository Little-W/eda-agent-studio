import { isDeepStrictEqual } from "node:util";
import { z } from "zod";
import { catalogModel, legacyOpenCodeRoute, text } from "./workbench-models.js";

const option = z.object({ id: z.string() });
export const migrationCatalog = z.object({
  providers: z.array(
    z.object({
      provider: z.string(),
      models: z.array(
        z.object({
          id: z.string(),
          aliases: z.array(z.string()).optional(),
          isSelectable: z.boolean().optional(),
          thinkingOptions: z.array(option).optional(),
        }),
      ),
      modes: z.array(option).optional(),
    }),
  ),
  profiles: z.array(
    z.object({
      id: z.string(),
      provider: z.string(),
      model: z.string().optional(),
    }),
  ),
});
export type MigrationCatalog = z.infer<typeof migrationCatalog>;
export type RecordData = Record<string, unknown>;
const asObject = (value: unknown): RecordData | undefined =>
  value && typeof value === "object" && !Array.isArray(value) ? (value as RecordData) : undefined;
const isRole = (kind: unknown) => kind === "agent" || kind === "parent";
const nodeRows = (graph: RecordData): RecordData[] =>
  Array.isArray(graph.nodes)
    ? graph.nodes.flatMap<RecordData>((value: unknown) => asObject(value) ?? [])
    : [];
const routeFields = ["provider", "model", "reasoning", "thinking", "modeId", "presetId"] as const;
const promptFields = ["systemPrompt", "injectSystemPrompt", "injectToolSections"] as const;
const settingsFields = [...routeFields, ...promptFields, "promptFilePath", "providerOptions"];
const isPreset = (value: unknown) => !!text(value) && text(value) !== "standard";
const hasValue = (value: unknown) => typeof value === "boolean" || !!text(value);
const hasRoute = (settings: RecordData) =>
  routeFields.some((key) =>
    key === "presetId" ? isPreset(settings[key]) : hasValue(settings[key]),
  );

const issues = [
  "provider-unavailable",
  "model-unavailable",
  "model-provider-unspecified",
  "thinking-unavailable",
  "mode-unavailable",
  "profile-unavailable",
  "dsh-prompt-controls",
] as const;
type Issue = (typeof issues)[number];

export function settingsReport() {
  return {
    matchedInstances: 0,
    unmatchedInstances: 0,
    rolesWithInstanceSettings: 0,
    conflictingInstanceSettings: 0,
    retainedExistingRoles: 0,
    updatedWorkflows: 0,
    updatedRoles: 0,
    annotations: Object.fromEntries(issues.map((issue) => [issue, 0])) as Record<Issue, number>,
  };
}
type SettingsReport = ReturnType<typeof settingsReport>;

function graphNodeIds(row: RecordData) {
  return new Set(
    nodeRows(row)
      .filter((n) => n.kind !== "start" && n.kind !== "end")
      .map((n) => n.id),
  );
}

export function matchLegacyInstances(
  templates: RecordData[],
  instances: RecordData[],
  report: SettingsReport,
) {
  const candidates = templates.map((template) => ({ template, ids: graphNodeIds(template) }));
  const matches = new Map<unknown, RecordData[]>();
  for (const instance of instances) {
    const ids = graphNodeIds(instance);
    const sameMode = candidates.filter(({ template }) => template.mode === instance.mode);
    const linked = text(instance.templateId) || text(instance.sourceTemplateId);
    const overlap = (other: Set<unknown>) => [...ids].filter((id) => other.has(id)).length;
    const exact = sameMode.filter(
      (candidate) =>
        ids.size >= 2 && candidate.ids.size === ids.size && overlap(candidate.ids) === ids.size,
    );
    const named = sameMode.filter(
      ({ template, ids: other }) =>
        text(instance.name) &&
        instance.name === template.name &&
        overlap(other) > 0 &&
        ((overlap(other) === ids.size && ids.size === other.size) ||
          (overlap(other) >= 2 && overlap(other) / Math.max(ids.size, other.size) >= 0.8)),
    );
    let eligible = named;
    if (linked) eligible = sameMode.filter(({ template }) => template.id === linked);
    else if (exact.length)
      eligible = exact.filter(
        ({ template }) => exact.length === 1 || template.name === instance.name,
      );
    if (eligible.length !== 1) {
      report.unmatchedInstances++;
      continue;
    }
    const key = eligible[0]!.template.id;
    matches.set(key, [...(matches.get(key) ?? []), instance]);
    report.matchedInstances++;
  }
  return matches;
}

function explicitInstanceRoute(record: RecordData): RecordData {
  return Object.fromEntries(
    routeFields.flatMap((key) =>
      (key === "presetId" ? isPreset(record[key]) : hasValue(record[key]))
        ? [[key, text(record[key])]]
        : [],
    ),
  );
}

function uniqueValue(values: unknown[], report: SettingsReport) {
  if (!values.length || values.every((value) => isDeepStrictEqual(value, values[0]))) {
    return values[0];
  }
  report.conflictingInstanceSettings++;
  return undefined;
}

function addInstanceSettings(current: RecordData, instances: RecordData[], report: SettingsReport) {
  const result = { ...current };
  // A route is one choice. Do not combine a provider/model from one instance
  // with a mode or thinking option selected for another.
  if (!hasRoute(current)) {
    const routes = instances.map(explicitInstanceRoute).filter((row) => Object.keys(row).length);
    const route = asObject(uniqueValue(routes, report));
    if (route) Object.assign(result, route);
  }
  for (const key of promptFields) {
    if (key === "systemPrompt" && text(current.promptFilePath)) continue;
    if (hasValue(current[key])) continue;
    const values = instances.map((row) => row[key]).filter(hasValue);
    const value = uniqueValue(values, report);
    if (value !== undefined) result[key] = value;
  }
  if (!isDeepStrictEqual(result, current)) report.rolesWithInstanceSettings++;
  return result;
}

function migrationRoute(choice: RecordData, catalog: MigrationCatalog) {
  const sourceProvider = text(choice.provider);
  const sourceModel = text(choice.model);
  const opencode = legacyOpenCodeRoute(sourceProvider, sourceModel);
  const preset = text(choice.presetId);
  const profile = catalog.profiles.find((row) => isPreset(preset) && row.id === preset);
  const oldMode = profile
    ? undefined
    : catalog.providers.flatMap((row) =>
        (row.modes ?? [])
          .filter(({ id }) => `${row.provider}/${id}` === preset)
          .map(({ id }) => ({ provider: row.provider, id })),
      )[0];
  const provider = opencode?.provider || sourceProvider || profile?.provider || oldMode?.provider;
  const modelId =
    opencode?.model || sourceModel || (profile?.provider === provider ? profile?.model : undefined);
  return { sourceProvider, sourceModel, preset, opencode, profile, oldMode, provider, modelId };
}

function resolveMigratedModel(
  choice: RecordData,
  catalog: MigrationCatalog,
  route: ReturnType<typeof migrationRoute>,
  annotations: Issue[],
) {
  const { sourceModel, opencode, provider, modelId } = route;
  const entry = catalog.providers.find((row) => row.provider === provider);
  const model = entry && modelId ? catalogModel(entry.models, modelId, entry.provider) : undefined;
  if (provider && !entry) annotations.push("provider-unavailable");
  else if (sourceModel && !provider) annotations.push("model-provider-unspecified");
  else if (modelId && !model) annotations.push("model-unavailable");
  if (model && opencode) choice.provider = opencode.provider;
  if (model && sourceModel) choice.model = model.id;
  const effort = text(choice.reasoning) || text(choice.thinking);
  if (effort && !model?.thinkingOptions?.some((row) => row.id === effort))
    annotations.push("thinking-unavailable");
  return entry;
}

function resolveMigratedMode(
  choice: RecordData,
  route: ReturnType<typeof migrationRoute>,
  modes: MigrationCatalog["providers"][number]["modes"],
  annotations: Issue[],
) {
  const { oldMode, provider, preset, profile, sourceProvider } = route;
  if (isPreset(preset) && !oldMode && (!profile || profile.provider !== provider)) {
    annotations.push("profile-unavailable");
  }
  const mode = text(choice.modeId);
  if (oldMode && oldMode.provider === provider && (!mode || mode === oldMode.id)) {
    if (!sourceProvider) choice.provider = provider;
    choice.modeId = oldMode.id;
    choice.presetId = null;
  } else if (oldMode || (mode && !modes?.some((row) => row.id === mode))) {
    annotations.push("mode-unavailable");
  }
}

export function migrateLegacyRoleSettings(
  original: RecordData,
  historical: RecordData[],
  catalog: MigrationCatalog,
  report: SettingsReport,
) {
  const choice = addInstanceSettings(original, historical, report);
  const annotations: Issue[] = [];
  delete choice.providerOptions;
  const route = migrationRoute(choice, catalog);
  const entry = resolveMigratedModel(choice, catalog, route, annotations);
  resolveMigratedMode(choice, route, entry?.modes, annotations);
  if (choice.injectSystemPrompt === false || choice.injectToolSections === false)
    annotations.push("dsh-prompt-controls");
  if (annotations.length) {
    choice.legacyModelMigration = { issues: annotations };
    for (const issue of annotations) report.annotations[issue]++;
  }
  return choice;
}

export function sameRoleSettings(current: RecordData, previous: RecordData) {
  return (
    settingsFields.every((key) => isDeepStrictEqual(current[key], previous[key])) &&
    current.legacyModelMigration === undefined
  );
}

function asRoleData(node: RecordData | undefined) {
  return node && isRole(node.kind) ? asObject(node.data) : undefined;
}

export function migrateTemplateSettings(
  current: RecordData,
  previous: RecordData,
  historical: RecordData[],
  catalog: MigrationCatalog,
  report: SettingsReport,
): RecordData {
  const rows = nodeRows(current);
  const oldNodes = nodeRows(previous);
  const sources = historical.map(nodeRows);
  const nodes: RecordData[] = [];
  for (const node of rows) {
    const old = oldNodes.find((item) => item.id === node.id && item.kind === node.kind);
    const previousData = asRoleData(old);
    const currentData = asRoleData(node);
    if (previousData && currentData) {
      // An edited role keeps its configuration. An unrelated graph edit does not
      // prevent migration of the role's unchanged configuration.
      if (sameRoleSettings(currentData, previousData)) {
        const instanceData = sources.flatMap<RecordData>(
          (items) =>
            asRoleData(items.find((item) => item.id === node.id && item.kind === node.kind)) ?? [],
        );
        nodes.push({
          ...node,
          data: migrateLegacyRoleSettings(currentData, instanceData, catalog, report),
        });
        continue;
      }
      if (!currentData.legacyModelMigration) report.retainedExistingRoles++;
    }
    const data = asObject(node.data);
    const before = asObject(asObject(old?.data)?.graph);
    const graph = asObject(data?.graph);
    if (node.kind !== "subgraph" || !before || !graph) {
      nodes.push(node);
      continue;
    }
    const instanceGraphs = sources.flatMap<RecordData>((items) => {
      const row = items.find((item) => item.id === node.id && item.kind === "subgraph");
      return asObject(asObject(row?.data)?.graph) ?? [];
    });
    nodes.push({
      ...node,
      data: {
        ...data,
        graph: migrateTemplateSettings(graph, before, instanceGraphs, catalog, report),
      },
    });
  }
  return { ...current, nodes };
}

function roleNodes(graph: RecordData): RecordData[] {
  return nodeRows(graph).flatMap((node) => {
    if (isRole(node.kind)) return [node];
    const nested = asObject(asObject(node.data)?.graph);
    return node.kind === "subgraph" && nested ? roleNodes(nested) : [];
  });
}

export function matchLegacyRoleInstances(roles: RecordData[], instances: RecordData[]) {
  const matches = new Map<unknown, RecordData[]>();
  for (const instance of instances) {
    for (const node of roleNodes(instance)) {
      const data = asRoleData(node);
      if (!data) continue;
      const linked = text(data.roleTemplateId);
      const candidates = roles.filter(
        (role) =>
          role.kind === node.kind &&
          (linked
            ? role.id === linked
            : !!text(role.systemPrompt) &&
              role.systemPrompt === data.systemPrompt &&
              role.name === data.label &&
              role.inputSchema === data.inputSchema &&
              role.outputSchema === data.outputSchema),
      );
      if (candidates.length !== 1) continue;
      const key = candidates[0]!.id;
      matches.set(key, [...(matches.get(key) ?? []), data]);
    }
  }
  return matches;
}
