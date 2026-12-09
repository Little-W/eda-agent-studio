import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { createPaseoApi } from "@getpaseo/client";
import { createLeanHostClient } from "@getpaseo/client/node/lean";
import { readLocalCredentialForTarget, waitForDaemonReady } from "@getpaseo/server/daemon-files";
import { importLegacyResources } from "../server/legacy-import.js";
import { migrationCatalog, settingsReport } from "../server/legacy-model-settings.js";
import { migrateWorkbenchDefault } from "../server/legacy-workbench-default.js";
import { writePrivateJson } from "../server/records.js";

const { values } = parseArgs({
  options: {
    source: { type: "string" },
    "paseo-home": { type: "string" },
    skills: { type: "string" },
    "capture-catalog": { type: "string" },
    catalog: { type: "string" },
    "workbench-default": { type: "string" },
    workspace: { type: "string" },
    "dry-run": { type: "boolean" },
  },
});

async function withDaemon<T>(
  home: string,
  run: (client: ReturnType<typeof createLeanHostClient>) => Promise<T>,
) {
  const { listen } = await waitForDaemonReady(home, { timeoutMs: 5000 });
  const client = createLeanHostClient(listen, {
    clientId: `visual-workflow-migration-${randomUUID()}`,
    clientType: "cli",
    localCredential: () => readLocalCredentialForTarget(home, listen) ?? undefined,
    connectTimeoutMs: 5000,
    reconnect: { enabled: false },
  });
  try {
    await client.connect();
    return await run(client);
  } finally {
    await client.close();
  }
}

async function captureCatalog(client: ReturnType<typeof createLeanHostClient>, cwd: string) {
  const paseo = createPaseoApi(client);
  const [snapshot, { config }] = await Promise.all([
    paseo.providers.waitForReady({ cwd, timeoutMs: 60_000 }),
    paseo.config.get(),
  ]);
  return migrationCatalog.parse({
    providers: snapshot.entries
      .filter((entry) => entry.enabled && entry.status === "ready")
      .map(({ provider, modes, models }) => ({ provider, modes, models: models ?? [] })),
    profiles: config.agentProfiles ?? [],
  });
}

function reportCounts(value: unknown, keys: readonly string[]) {
  if (!value || typeof value !== "object") return undefined;
  const row = value as Record<string, unknown>;
  return Object.fromEntries(
    keys.flatMap((key) => {
      const count = row[key];
      return typeof count === "number" && Number.isSafeInteger(count) && count >= 0
        ? [[key, count]]
        : [];
    }),
  );
}

function resourceReport(result: Record<string, unknown>) {
  const shape = settingsReport();
  const settings = result.settings as Record<string, unknown> | undefined;
  return {
    dryRun: result.dryRun === true ? true : undefined,
    alreadyImported: result.alreadyImported === true,
    version: result.version === 1 || result.version === 2 ? result.version : undefined,
    templates: reportCounts(result.templates, [
      "workflows",
      "roles",
      "data",
      "groups",
      "toolCombinations",
    ]),
    assets: reportCounts(result.assets, [
      "role_asset_history",
      "workflow_asset_history",
      "role_asset_active",
      "workflow_asset_active",
      "experience_prompts",
      "experience_prompt_active",
      "experiences",
    ]),
    knowledge: reportCounts(result.knowledge, ["lessons", "feedback", "skills"]),
    settings: settings && {
      ...reportCounts(settings, Object.keys(shape)),
      annotations: reportCounts(settings.annotations, Object.keys(shape.annotations)),
    },
  };
}

const source = values.source;
const capture = values["capture-catalog"];
const requestedDefault = values["workbench-default"];
const dryRun = values["dry-run"];

if (!values["paseo-home"] || [source, capture, requestedDefault].filter(Boolean).length !== 1) {
  console.error(
    "Specify --paseo-home and exactly one of --source, --capture-catalog or --workbench-default.",
  );
  process.exitCode = 1;
} else if (
  ((capture || requestedDefault) && (values.catalog || values.skills)) ||
  (capture && dryRun) ||
  (source && values.workspace) ||
  (source && dryRun && !values.catalog)
) {
  console.error("Use --catalog for resource migration, and --workspace for daemon catalog checks.");
  process.exitCode = 1;
} else {
  try {
    const home = resolve(values["paseo-home"]);
    const cwd = resolve(values.workspace ?? ".");
    if (capture) {
      const projection = await withDaemon(home, (client) => captureCatalog(client, cwd));
      await writePrivateJson(resolve(capture), projection, false);
      console.log(
        JSON.stringify(
          {
            providers: projection.providers.length,
            models: projection.providers.reduce((total, entry) => total + entry.models.length, 0),
            profiles: projection.profiles.length,
          },
          null,
          2,
        ),
      );
    } else if (requestedDefault) {
      const result = await withDaemon(home, async (client) =>
        migrateWorkbenchDefault({
          catalog: await captureCatalog(client, cwd),
          defaultProvider: requestedDefault,
          dryRun,
          invoke: (method, value) => client.invokePluginRpc("visual-workflow", method, value),
        }),
      );
      console.log(JSON.stringify(result, null, 2));
      if (["unavailable", "invalid", "conflict"].includes(result.status)) process.exitCode = 1;
    } else {
      const result = await importLegacyResources({
        source: source!,
        target: join(home, "plugin-data", "visual-workflow", "workbench"),
        skills: values.skills,
        catalog: values.catalog
          ? migrationCatalog.parse(JSON.parse(await readFile(values.catalog, "utf8")))
          : undefined,
        dryRun,
      });
      console.log(JSON.stringify(resourceReport(result), null, 2));
    }
  } catch {
    console.error(
      capture || requestedDefault
        ? "Could not read the Paseo catalog or access Visual Workflow settings. Verify the daemon, workspace and arguments."
        : "Could not migrate Visual Workflow data. Verify source and catalog files, target permissions and the import lock.",
    );
    process.exitCode = 1;
  }
}
