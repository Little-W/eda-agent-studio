import { isBuiltinTemplate } from "../shared/builtin-templates.js";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { id } from "../shared/workflows.js";
import { afterSettled, writePrivateJson } from "./records.js";
import { FlowStore, type FlowDocument } from "./workbench-domain.gen.js";
import type { WorkflowStore } from "./workflow-store.js";

export class TemplateRepository {
  readonly flowStore: FlowStore;
  private initialized?: Promise<void>;
  private writes: Promise<unknown> = Promise.resolve();

  constructor(
    private readonly root: string,
    private readonly runs: WorkflowStore,
  ) {
    this.flowStore = new FlowStore(root);
  }

  ready(): Promise<void> {
    return (this.initialized ??= this.initialize().catch((error: unknown) => {
      this.initialized = undefined;
      throw error;
    }));
  }

  private async initialize() {
    await this.flowStore.init();
    const marker = join(this.root, "paseo-templates-imported.json");
    try {
      await readFile(marker);
      return;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
    const { templates } = await this.runs.read();
    for (const template of templates) {
      await writePrivateJson(
        join(this.root, "flow-templates", `${template.id}.json`),
        template,
        false,
      ).catch((error: NodeJS.ErrnoException) => {
        if (error.code !== "EEXIST") throw error;
      });
    }
    await writePrivateJson(marker, { version: 1 });
  }

  async list() {
    await this.ready();
    return this.flowStore.listFlowTemplates();
  }

  async get(key: string) {
    await this.ready();
    return this.flowStore.getFlowTemplate(id.parse(key));
  }

  async write<T>(action: () => Promise<T>) {
    await this.ready();
    const next = afterSettled(this.writes, action);
    this.writes = next;
    return next;
  }

  save(value: FlowDocument, options?: { expectedRevision?: number }) {
    id.parse(value.id);
    return this.write(() => this.flowStore.saveFlowTemplate(value, options));
  }

  delete(key: string, expectedRevision?: number) {
    id.parse(key);
    return this.write(async () => {
      if (isBuiltinTemplate(key)) throw new Error("Built-in workflow templates cannot be deleted.");
      const current = await this.flowStore.getFlowTemplate(key);
      if (expectedRevision !== undefined && expectedRevision !== current?.revision) {
        throw new Error("Workflow revision changed. Open the template again.");
      }
      return this.flowStore.deleteFlowTemplate(key);
    });
  }
}
