import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, onTestFinished, test } from "vitest";
import { DEFAULT_DFT_WORKFLOW_ID, draft } from "./graphs.js";
import { TemplateRepository } from "./template-repository.js";
import { WorkflowStore } from "./workflow-store.js";

test("migrates existing Paseo templates once and keeps the workbench and native store consistent", async () => {
  const directory = await mkdtemp(join(tmpdir(), "paseo-template-repository-"));
  onTestFinished(() => rm(directory, { recursive: true, force: true }));
  const runs = new WorkflowStore(join(directory, "workflows.json"));
  const root = join(directory, "workbench");
  const legacy = { ...draft("Paseo template"), revision: 5 };
  await runs.change((data) => data.templates.push(legacy));

  const repo = new TemplateRepository(root, runs);
  expect(await repo.get(legacy.id)).toMatchObject({ revision: 5 });
  const saved = await repo.save({ ...legacy, name: "Canvas edit" }, { expectedRevision: 5 });
  expect((await repo.flowStore.getFlowTemplate(legacy.id))?.name).toBe("Canvas edit");
  expect(saved.revision).toBe(6);
  await expect(repo.save(legacy, { expectedRevision: 5 })).rejects.toThrow();
  await expect(repo.delete(legacy.id, 5)).rejects.toThrow();
  await expect(repo.delete(legacy.id, 6)).resolves.toBe(true);

  const reopened = new TemplateRepository(root, runs);
  expect(await reopened.list()).toEqual([]);
  const builtin = await reopened.save({ ...draft("DFT"), id: DEFAULT_DFT_WORKFLOW_ID });
  await expect(reopened.delete(builtin.id, builtin.revision)).rejects.toThrow("Built-in");
  expect((await reopened.get(builtin.id))?.name).toBe("DFT");
});
