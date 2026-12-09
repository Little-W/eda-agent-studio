import { lstat, mkdir, mkdtemp, readdir, readFile, realpath, rm } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { basename, dirname, isAbsolute, join, relative, resolve } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { z } from "zod";
import { id, template } from "../shared/workflows.js";
import { normalizeLegacyNodes } from "./graph-core/graph/index.js";
import { normalize } from "./graphs.js";
import {
  matchLegacyInstances,
  matchLegacyRoleInstances,
  migrateLegacyRoleSettings,
  migrateTemplateSettings,
  sameRoleSettings,
  settingsReport,
  type MigrationCatalog,
  type RecordData,
} from "./legacy-model-settings.js";
import { writePrivateFile, writePrivateJson } from "./records.js";
import { AssetStore, FlowStore } from "./workbench-domain.gen.js";

type SQLInputValue = string | number | bigint | Uint8Array | null;
type SqlRow = Record<string, SQLInputValue>;
interface Sqlite {
  readonly isTransaction: boolean;
  exec(sql: string): void;
  prepare(sql: string): {
    all(...parameters: SQLInputValue[]): SqlRow[];
    iterate(...parameters: SQLInputValue[]): Iterable<SqlRow>;
    run(...parameters: SQLInputValue[]): { changes: number | bigint };
  };
  close(): void;
}
const { backup, DatabaseSync } = createRequire(import.meta.url)("node:sqlite") as {
  DatabaseSync: new (filename: string, options?: { readOnly?: boolean }) => Sqlite;
  backup(source: Sqlite, filename: string): Promise<number>;
};
const object = z.record(z.string(), z.unknown());
const credentials = new Set([
  "apikey",
  "apikeyhash",
  "authorization",
  "connectionstring",
  "conn",
  "credentials",
  "password",
  "paseoconfigjson",
  "privatekey",
  "provideroptions",
  "accesstoken",
  "refreshtoken",
  "clientsecret",
  "secret",
  "token",
]);
const absence = (error: unknown) => (error as NodeJS.ErrnoException).code === "ENOENT";
const present = (error: unknown) => (error as NodeJS.ErrnoException).code === "EEXIST";

function scrub(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(scrub);
  if (!value || typeof value !== "object") return value;
  return Object.fromEntries(
    Object.entries(value)
      .filter(([key]) => !credentials.has(key.toLowerCase().replace(/[^a-z]/g, "")))
      .map(([key, item]) => [key, scrub(item)]),
  );
}

async function canonicalPath(path: string): Promise<string> {
  try {
    return await realpath(path);
  } catch (error) {
    if (!absence(error) || path === dirname(path)) throw error;
    return join(await canonicalPath(dirname(path)), basename(path));
  }
}

function inside(parent: string, path: string) {
  const suffix = relative(parent, path);
  return suffix === "" || (!isAbsolute(suffix) && suffix.split(/[\\/]/)[0] !== "..");
}

async function regularFile(path: string): Promise<boolean> {
  try {
    return (await lstat(path)).isFile();
  } catch (error) {
    if (absence(error)) return false;
    throw error;
  }
}

async function json(path: string): Promise<unknown> {
  return JSON.parse(await readFile(path, "utf8"));
}

async function entries(path: string) {
  const files = await readdir(path, { withFileTypes: true }).catch((error: unknown) => {
    if (absence(error)) return [];
    throw error;
  });
  return files
    .filter((entry) => entry.isFile() && entry.name.endsWith(".json"))
    .map((entry) => entry.name)
    .sort();
}

async function addJson(path: string, value: unknown) {
  try {
    await writePrivateJson(path, value, false);
    return 1;
  } catch (error) {
    if (present(error)) return 0;
    throw error;
  }
}

async function importTemplates(source: string, target: string) {
  const counts = { workflows: 0, roles: 0, data: 0, groups: 0, toolCombinations: 0 };
  for (const folder of ["flow-templates", "roles", "data", "groups"] as const) {
    for (const name of await entries(join(source, folder))) {
      const row = object.parse(scrub(await json(join(source, folder, name))));
      const key = id.parse(row.id);
      if (folder === "flow-templates") {
        const graph = template.parse({ ...row, nodes: normalizeLegacyNodes(row.nodes) });
        const { lastPatch: _lastPatch, ...document } = row;
        counts.workflows += await addJson(join(target, folder, `${key}.json`), {
          ...document,
          ...graph,
          ...normalize(graph),
        });
      } else {
        counts[folder] += await addJson(join(target, folder, `${key}.json`), row);
      }
    }
  }
  const comboPath = join(source, "combos.json");
  if (await regularFile(comboPath)) {
    const flowStore = new FlowStore(target);
    const combinations = z.array(object).parse(scrub(await json(comboPath)));
    const keys = new Set((await flowStore.listToolCombos()).map((combo) => combo.id));
    for (const row of combinations) {
      const key = id.parse(row.id);
      if (keys.has(key)) continue;
      await flowStore.saveToolCombo(row);
      keys.add(key);
      counts.toolCombinations++;
    }
  }
  return counts;
}

async function readReusableRows(source: string, folder: string) {
  return Promise.all(
    (await entries(join(source, folder))).map(async (name) => {
      const row = object.parse(scrub(await json(join(source, folder, name))));
      id.parse(row.id);
      return row;
    }),
  );
}

async function readInstanceSettings(source: string, report: ReturnType<typeof settingsReport>) {
  const instances: RecordData[] = [];
  for (const name of await entries(join(source, "workflows"))) {
    try {
      const row = object.parse(await json(join(source, "workflows", name)));
      if (Array.isArray(row.nodes) && (row.mode === "mode1" || row.mode === "mode2"))
        instances.push(row);
      else report.unmatchedInstances++;
    } catch (error) {
      if (!(error instanceof SyntaxError || error instanceof z.ZodError)) throw error;
      report.unmatchedInstances++;
    }
  }
  return instances;
}

async function migrateSettings(
  source: string,
  target: string,
  catalog: MigrationCatalog,
  dryRun: boolean,
  fresh: boolean,
) {
  const report = settingsReport();
  const [templates, roles, instances] = await Promise.all([
    readReusableRows(source, "flow-templates"),
    readReusableRows(source, "roles"),
    readInstanceSettings(source, report),
  ]);
  const templateInstances = matchLegacyInstances(templates, instances, report);
  const roleInstances = matchLegacyRoleInstances(roles, instances);
  const readCurrent = async (path: string, initial: RecordData) => {
    if (await regularFile(path)) return object.parse(await json(path));
    return fresh ? initial : undefined;
  };
  for (const row of templates) {
    const path = join(target, "flow-templates", `${id.parse(row.id)}.json`);
    const graph = template.parse({ ...row, nodes: normalizeLegacyNodes(row.nodes) });
    const expected = { ...row, ...graph, ...normalize(graph) };
    const current = await readCurrent(path, expected);
    if (!current) continue;
    const result = migrateTemplateSettings(
      current,
      expected,
      templateInstances.get(row.id) ?? [],
      catalog,
      report,
    );
    if (isDeepStrictEqual(current, result)) continue;
    if (!dryRun) await writePrivateJson(path, result);
    report.updatedWorkflows++;
  }
  for (const row of roles) {
    const path = join(target, "roles", `${id.parse(row.id)}.json`);
    const current = await readCurrent(path, row);
    if (!current) continue;
    if (!sameRoleSettings(current, row)) {
      if (!current.legacyModelMigration) report.retainedExistingRoles++;
      continue;
    }
    const result = migrateLegacyRoleSettings(
      current,
      roleInstances.get(row.id) ?? [],
      catalog,
      report,
    );
    if (isDeepStrictEqual(current, result)) continue;
    if (!dryRun) await writePrivateJson(path, result);
    report.updatedRoles++;
  }
  return report;
}

const assetTables = [
  "role_asset_history",
  "workflow_asset_history",
  "role_asset_active",
  "workflow_asset_active",
  "experience_prompts",
  "experience_prompt_active",
  "experiences",
] as const;
type AssetTable = (typeof assetTables)[number];

function portableAssetRow(table: AssetTable, source: SqlRow): SqlRow {
  if (table === "role_asset_history") return { ...source, paseo_config_json: null };
  if (table === "experiences") return { ...source, source_run_id: "" };
  if (table !== "workflow_asset_history") return source;
  const row: SqlRow = { ...source, source_run_id: null };
  for (const field of ["nodes_json", "lines_json", "meta_json"]) {
    const contents = row[field];
    if (typeof contents === "string") row[field] = JSON.stringify(scrub(JSON.parse(contents)));
  }
  return row;
}

function importAssetRows(source: string, target: string) {
  const legacy = new DatabaseSync(source, { readOnly: true });
  const current = new DatabaseSync(target);
  const counts = Object.fromEntries(assetTables.map((table) => [table, 0])) as Record<
    AssetTable,
    number
  >;
  try {
    current.exec("PRAGMA busy_timeout = 10000; BEGIN IMMEDIATE");
    const existingRoles = new Set(
      current
        .prepare("SELECT asset_id FROM role_asset_history")
        .all()
        .map((row) => row.asset_id),
    );
    const existingWorkflows = new Set(
      current
        .prepare("SELECT asset_id FROM workflow_asset_history")
        .all()
        .map((row) => row.asset_id),
    );
    for (const table of assetTables) {
      const columns = current
        .prepare(`PRAGMA table_info(${table})`)
        .all()
        .map((column) => String(column.name))
        .filter((column) => /^[a-z_]+$/.test(column));
      const keys = columns.join(", ");
      const insert = current.prepare(
        `INSERT INTO ${table} (${keys}) VALUES (${columns.map(() => "?").join(", ")}) ON CONFLICT DO NOTHING`,
      );
      for (const original of legacy.prepare(`SELECT ${keys} FROM ${table}`).iterate()) {
        if (table.startsWith("role_asset_") && existingRoles.has(original.asset_id)) continue;
        if (table.startsWith("workflow_asset_") && existingWorkflows.has(original.asset_id))
          continue;
        const row = portableAssetRow(table, original);
        const result = insert.run(...columns.map((column) => row[column] ?? null));
        counts[table] += Number(result.changes);
      }
    }
    current.exec("COMMIT");
    return counts;
  } catch (error) {
    if (current.isTransaction) current.exec("ROLLBACK");
    throw error;
  } finally {
    current.close();
    legacy.close();
  }
}

async function importAssets(source: string, target: string) {
  const input = join(source, "assets.db");
  if (!(await regularFile(input))) return null;
  const stage = await mkdtemp(join(tmpdir(), "paseo-workflow-assets-"));
  try {
    const legacy = new DatabaseSync(input, { readOnly: true });
    try {
      await backup(legacy, join(stage, "assets.db"));
    } finally {
      legacy.close();
    }
    for (const root of [stage, target]) {
      const assets = new AssetStore(root);
      try {
        await assets.init();
      } finally {
        assets.close();
      }
    }
    return importAssetRows(join(stage, "assets.db"), join(target, "assets.db"));
  } finally {
    await rm(stage, { recursive: true, force: true });
  }
}

async function importKnowledge(source: string, skillsDirectory: string, target: string) {
  const counts = { lessons: 0, feedback: 0, skills: 0 };
  for (const group of ["lessons", "feedback"] as const) {
    const folder = join(source, "knowledge", group);
    for (const name of await entries(folder)) {
      const row = object.parse(scrub(await json(join(folder, name))));
      const pattern = group === "lessons" ? /^lesson-[a-f0-9]{16}$/ : /^feedback-[a-f0-9]{16}$/;
      const key = z.string().regex(pattern).parse(row.id);
      if (group === "feedback" && row.status !== "accepted") continue;
      counts[group] += await addJson(join(target, "knowledge", group, `${key}.json`), row);
    }
  }
  const sourceFile = join(source, "knowledge", "skills-index.json");
  if (!(await regularFile(sourceFile))) return counts;
  const sourceIndex = object.parse(await json(sourceFile));
  const targetFile = join(target, "knowledge", "skills-index.json");
  const targetIndex = (await regularFile(targetFile))
    ? object.parse(await json(targetFile))
    : { schemaVersion: sourceIndex.schemaVersion };
  const skills = new Map(Object.entries(object.parse(targetIndex.skills ?? {})));
  for (const [name, metadata] of Object.entries(object.parse(sourceIndex.skills))) {
    if (skills.has(name) || name.length > 64 || !/^wf-[a-z0-9]+(?:-[a-z0-9]+)*$/.test(name))
      continue;
    const row = object.parse(scrub(metadata));
    if (row.deletedAt || row.name !== name) continue;
    const input = join(skillsDirectory, name, "SKILL.md");
    if (!(await regularFile(input))) continue;
    const output = join(target, "knowledge", "skills", name, "SKILL.md");
    await writePrivateFile(output, await readFile(input, "utf8"), false).catch((error: unknown) => {
      if (!present(error)) throw error;
    });
    skills.set(name, row);
    counts.skills++;
  }
  if (counts.skills)
    await writePrivateJson(targetFile, { ...targetIndex, skills: Object.fromEntries(skills) });
  return counts;
}

export async function importLegacyResources(input: {
  source: string;
  target: string;
  skills?: string;
  catalog?: MigrationCatalog;
  dryRun?: boolean;
}) {
  const source = await realpath(input.source);
  const target = await canonicalPath(resolve(input.target));
  if (inside(source, target) || inside(target, source))
    throw new Error("Source and target must be separate directories.");
  const marker = join(target, "legacy-resources-imported.json");
  const readMarker = async () =>
    (await regularFile(marker)) ? object.parse(await json(marker)) : undefined;
  const previous = await readMarker();
  if (input.dryRun) {
    return {
      dryRun: true,
      alreadyImported: !!previous,
      settings:
        input.catalog && previous?.version !== 2
          ? await migrateSettings(source, target, input.catalog, true, !previous)
          : previous?.settings,
    };
  }
  if (previous && (!input.catalog || previous.version === 2))
    return { alreadyImported: true, ...previous };
  const lock = join(target, ".legacy-resource-import");
  await mkdir(target, { recursive: true, mode: 0o700 });
  await mkdir(lock, { mode: 0o700 });
  try {
    const current = await readMarker();
    if (current && (!input.catalog || current.version === 2))
      return { alreadyImported: true, ...current };
    const resources = current ?? {
      version: 1,
      templates: await importTemplates(source, target),
      assets: await importAssets(source, target),
      knowledge: await importKnowledge(
        source,
        input.skills ?? join(dirname(source), "skills"),
        target,
      ),
    };
    const result = input.catalog
      ? {
          ...resources,
          version: 2,
          settings: await migrateSettings(source, target, input.catalog, false, false),
        }
      : resources;
    await writePrivateJson(marker, result);
    return { alreadyImported: !!current, ...result };
  } finally {
    await rm(lock, { recursive: true, force: true });
  }
}
