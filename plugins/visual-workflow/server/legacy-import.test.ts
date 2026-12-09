import { mkdir, mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, onTestFinished, test } from "vitest";
import { draft } from "./graphs.js";
import { importLegacyResources } from "./legacy-import.js";
import { writePrivateFile, writePrivateJson } from "./records.js";
import { AssetStore, FlowStore } from "./workbench-domain.gen.js";

test("imports reusable resources without overwriting existing records or copying DSH instance data", async () => {
  const directory = await mkdtemp(join(tmpdir(), "paseo-legacy-import-"));
  onTestFinished(() => rm(directory, { recursive: true, force: true }));
  const source = join(directory, "dsh");
  const target = join(directory, "paseo");
  const name = "wf-review";
  const template = draft("Legacy template");
  const retained = draft("Legacy name");
  template.nodes.push({
    id: "database",
    kind: "database",
    position: { x: 1, y: 1 },
    data: {
      label: "Database",
      dbType: "server",
      dbKind: "postgresql",
      conn: { password: "fixture-only" },
    },
  });
  const asset = new AssetStore(source);
  await asset.init();
  await asset.seedParentDuties();
  asset.close();
  const targetFlowStore = new FlowStore(target);
  await targetFlowStore.init();
  await targetFlowStore.saveFlowTemplate({ ...retained, name: "Existing Paseo edit" });
  await Promise.all([
    writePrivateJson(join(source, "flow-templates", `${template.id}.json`), template),
    writePrivateJson(join(source, "flow-templates", `${retained.id}.json`), retained),
    writePrivateJson(join(source, "roles", "role-one.json"), {
      id: "role-one",
      kind: "role",
      name: "Review",
    }),
    writePrivateJson(join(source, "workflows", "legacy-instance.json"), { secret: "fixture-only" }),
    writePrivateJson(join(source, "runs", "legacy-run.json"), { id: "legacy-run" }),
    writePrivateJson(join(source, "scheduler-tasks.json"), [{ id: "schedule" }]),
    writePrivateJson(join(source, "knowledge", "skills-index.json"), {
      schemaVersion: 1,
      skills: { [name]: { name } },
    }),
    writePrivateJson(join(source, "knowledge", "lessons", "lesson-0011223344556677.json"), {
      id: "lesson-0011223344556677",
      kind: "error_lesson",
    }),
    writePrivateFile(join(directory, "skills", name, "SKILL.md"), "# Review\n"),
  ]);
  const input = { source, target };
  const report = await importLegacyResources(input);
  expect(report).toMatchObject({
    alreadyImported: false,
    templates: { roles: 1, workflows: 1 },
    assets: { role_asset_history: 1, role_asset_active: 1 },
    knowledge: { skills: 1, lessons: 1 },
  });
  expect((await targetFlowStore.getFlowTemplate(retained.id))?.name).toBe("Existing Paseo edit");
  const imported = await targetFlowStore.getFlowTemplate(template.id);
  expect(imported?.nodes.at(-1)?.data).toMatchObject({ dbType: "server", dbKind: "postgresql" });
  expect(imported?.nodes.at(-1)?.data).not.toHaveProperty("conn");
  expect(await readFile(join(target, "knowledge", "skills", name, "SKILL.md"), "utf8")).toBe(
    "# Review\n",
  );
  expect(await readdir(join(target, "workflows"))).toEqual([]);
  expect(await readdir(join(target, "runs"))).toEqual([]);
  expect(await readdir(target)).not.toContain("scheduler-tasks.json");
  await targetFlowStore.deleteFlowTemplate(template.id);
  expect(await importLegacyResources(input)).toMatchObject({ alreadyImported: true });
  expect(await targetFlowStore.getFlowTemplate(template.id)).toBeNull();
  expect(await readFile(join(source, "workflows", "legacy-instance.json"), "utf8")).toContain(
    "fixture-only",
  );
});

test("refuses a destination inside the original data directory", async () => {
  const workspace = await mkdtemp(join(tmpdir(), "paseo-legacy-overlap-"));
  onTestFinished(() => rm(workspace, { recursive: true, force: true }));
  const source = join(workspace, "legacy");
  await mkdir(source);
  await expect(
    importLegacyResources({ source, target: join(source, "destination") }),
  ).rejects.toThrow("separate directories");
  expect(await readdir(source)).toEqual([]);
});

const modelCatalog = {
  providers: [
    {
      provider: "opencode",
      models: [
        { id: "openai/known", aliases: ["openai/old"], thinkingOptions: [{ id: "high" }] },
        { id: "another/retired" },
      ],
      modes: [{ id: "build" }],
    },
    { provider: "codex", models: [{ id: "retired" }] },
  ],
  profiles: [],
};

test("upgrades a previous import without overwriting edits or copying instance data", async () => {
  const directory = await mkdtemp(join(tmpdir(), "paseo-legacy-settings-"));
  onTestFinished(() => rm(directory, { recursive: true, force: true }));
  const source = join(directory, "dsh");
  const target = join(directory, "paseo");
  const doc = draft("Workflow");
  doc.nodes[1]!.data = { label: "Review", systemPrompt: "", presetId: "standard" };
  doc.nodes.push(
    {
      ...doc.nodes[1]!,
      id: "retained",
      data: { label: "Retained", provider: "opencode:old-backend", model: "retired" },
    },
    {
      ...doc.nodes[1]!,
      id: "unavailable",
      data: { label: "Unavailable", provider: "opencode:retired-backend", model: "retired" },
    },
  );
  const role = {
    id: "review-role",
    kind: "agent",
    name: "Review",
    systemPrompt: "",
    provider: "",
    model: "",
    providerOptions: { apiKey: "fixture-secret", authorizationHeader: "fixture-secret" },
  };
  const matched = structuredClone(doc);
  matched.nodes[1]!.data = {
    ...matched.nodes[1]!.data,
    roleTemplateId: "review-role",
    provider: "opencode:openai",
    model: "old",
    reasoning: "high",
    modeId: "build",
    systemPrompt: "Review the implementation.",
    injectSystemPrompt: false,
    providerOptions: { nested: { bearer: "fixture-secret" } },
  };
  const sourceTemplate = join(source, "flow-templates", doc.id + ".json");
  const targetTemplate = join(target, "flow-templates", doc.id + ".json");
  await Promise.all([
    writePrivateJson(sourceTemplate, doc),
    writePrivateJson(join(source, "roles", role.id + ".json"), role),
    writePrivateJson(join(source, "workflows", "old.json"), {
      ...matched,
      id: "old-instance",
      name: "Renamed instance",
      sessionId: "dsh-only",
    }),
    writePrivateJson(join(source, "workflows", "other.json"), {
      ...matched,
      id: "unrelated-instance",
      name: "Other",
      nodes: [matched.nodes[1]],
    }),
  ]);
  await importLegacyResources({ source, target });
  const previous = JSON.parse(await readFile(targetTemplate, "utf8"));
  previous.nodes[3].data.systemPrompt = "My Paseo edit";
  previous.nodes[0].position.x = 500;
  await writePrivateJson(targetTemplate, previous);
  const input = { source, target, catalog: modelCatalog };
  const before = await readFile(targetTemplate, "utf8");
  const preview = await importLegacyResources({ ...input, dryRun: true });
  expect(preview).toMatchObject({
    dryRun: true,
    alreadyImported: true,
    settings: {
      matchedInstances: 1,
      unmatchedInstances: 1,
      rolesWithInstanceSettings: 2,
      retainedExistingRoles: 1,
      updatedWorkflows: 1,
      updatedRoles: 1,
      annotations: { "model-unavailable": 1, "dsh-prompt-controls": 2 },
    },
  });
  expect(await readFile(targetTemplate, "utf8")).toBe(before);
  const result = await importLegacyResources(input);
  expect(result).toMatchObject({ version: 2, settings: preview.settings });
  const updated = JSON.parse(await readFile(targetTemplate, "utf8"));
  expect(updated.nodes[0].position.x).toBe(500);
  expect(updated.nodes[1].data).toMatchObject({
    provider: "opencode",
    model: "openai/known",
    reasoning: "high",
    modeId: "build",
    systemPrompt: "Review the implementation.",
    injectSystemPrompt: false,
    legacyModelMigration: { issues: ["dsh-prompt-controls"] },
  });
  expect(updated.nodes[3].data).toEqual(previous.nodes[3].data);
  expect(updated.nodes[4].data).toMatchObject({
    provider: "opencode:retired-backend",
    model: "retired",
    legacyModelMigration: { issues: ["model-unavailable"] },
  });
  expect(updated.nodes[1].data).not.toHaveProperty("providerOptions");
  expect(updated.nodes[1].data).not.toHaveProperty("roleTemplateId");
  const roleOutput = await readFile(join(target, "roles", role.id + ".json"), "utf8");
  expect(JSON.parse(roleOutput)).toMatchObject({
    provider: "opencode",
    model: "openai/known",
    modeId: "build",
  });
  expect(roleOutput).not.toContain("fixture-secret");
  expect(await readdir(target)).not.toContain("workflows");
  expect(await importLegacyResources(input)).toMatchObject({ alreadyImported: true, version: 2 });
});

test("keeps reusable settings when matching instances disagree and preserves unsupported selections", async () => {
  const directory = await mkdtemp(join(tmpdir(), "paseo-legacy-conflict-"));
  onTestFinished(() => rm(directory, { recursive: true, force: true }));
  const source = join(directory, "dsh");
  const target = join(directory, "paseo");
  const doc = draft("Conflicting settings");
  doc.nodes[1]!.data = { label: "Review", systemPrompt: "Reusable prompt" };
  doc.nodes.push({
    ...doc.nodes[1]!,
    id: "explicit",
    data: {
      label: "Explicit",
      model: "unqualified",
      reasoning: "unavailable",
      presetId: "dsh-only",
    },
  });
  const instance = (model: string) => {
    const copy = structuredClone(doc);
    copy.nodes[1]!.data = { provider: "opencode:openai", model, systemPrompt: "Instance prompt" };
    return copy;
  };
  await Promise.all([
    writePrivateJson(join(source, "flow-templates", doc.id + ".json"), doc),
    writePrivateJson(join(source, "workflows", "first.json"), instance("known")),
    writePrivateJson(join(source, "workflows", "second.json"), instance("unavailable")),
  ]);
  const result = await importLegacyResources({ source, target, catalog: modelCatalog });
  expect(result).toMatchObject({
    version: 2,
    settings: { conflictingInstanceSettings: 1, rolesWithInstanceSettings: 0, matchedInstances: 2 },
  });
  const flow = JSON.parse(await readFile(join(target, "flow-templates", doc.id + ".json"), "utf8"));
  expect(flow.nodes[1].data).toMatchObject({ systemPrompt: "Reusable prompt" });
  expect(flow.nodes[1].data).not.toHaveProperty("provider");
  expect(flow.nodes.at(-1).data).toMatchObject({
    model: "unqualified",
    reasoning: "unavailable",
    presetId: "dsh-only",
    legacyModelMigration: {
      issues: ["model-provider-unspecified", "thinking-unavailable", "profile-unavailable"],
    },
  });
});

test("sets only an unset Workbench default through the settings revision", async () => {
  const { migrateWorkbenchDefault } = await import("./legacy-workbench-default.js");
  const defaultProvider = "opencode/openai/known";
  const calls: [string, unknown][] = [];
  let previousDefault = "";
  let conflict = false;
  const invoke = async (method: string, value: unknown) => {
    calls.push([method, value]);
    if (method === "settings.workflow.read")
      return {
        status: "ready",
        revision: "previous",
        values: { runPollMs: 3000, defaultProvider: previousDefault },
      };
    return conflict
      ? { status: "conflict", error: "Concurrent edit" }
      : { status: "saved", revision: "next", values: { runPollMs: 3000, defaultProvider } };
  };
  const options = { catalog: modelCatalog, defaultProvider, invoke };
  expect(await migrateWorkbenchDefault({ ...options, dryRun: true })).toEqual({
    status: "would-set",
    defaultProvider,
  });
  expect(calls.splice(0)).toEqual([["settings.workflow.read", {}]]);
  expect(await migrateWorkbenchDefault(options)).toEqual({ status: "saved", defaultProvider });
  expect(calls.splice(0)).toEqual([
    ["settings.workflow.read", {}],
    [
      "settings.workflow.write",
      { revision: "previous", values: { runPollMs: 3000, defaultProvider } },
    ],
  ]);
  previousDefault = "codex/retired";
  expect(await migrateWorkbenchDefault(options)).toEqual({ status: "preserved" });
  expect(calls.splice(0)).toEqual([["settings.workflow.read", {}]]);
  previousDefault = "";
  expect(
    await migrateWorkbenchDefault({ ...options, defaultProvider: "opencode/openai/old" }),
  ).toEqual({ status: "unavailable" });
  expect(calls.splice(0)).toEqual([["settings.workflow.read", {}]]);
  conflict = true;
  expect(await migrateWorkbenchDefault(options)).toEqual({ status: "conflict" });
  expect(calls).toHaveLength(2);
});
