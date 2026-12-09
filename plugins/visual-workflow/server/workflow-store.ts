import { readFile } from "node:fs/promises";
import { z } from "zod";
import { run, template } from "../shared/workflows.js";
import { afterSettled, writePrivateJson } from "./records.js";

const schema = z.object({ templates: z.array(template), runs: z.array(run) });
type Database = z.output<typeof schema>;

export class WorkflowStore {
  private pending: Promise<unknown> = Promise.resolve();
  constructor(private readonly file: string) {}

  async read(): Promise<Database> {
    try {
      return schema.parse(JSON.parse(await readFile(this.file, "utf8")));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return { templates: [], runs: [] };
      throw error;
    }
  }

  change<T>(operation: (db: Database) => T): Promise<T> {
    const next = afterSettled(this.pending, async () => {
      const db = await this.read();
      const result = operation(db);
      await writePrivateJson(this.file, schema.parse(db));
      return result;
    });
    this.pending = next;
    return next;
  }
}
