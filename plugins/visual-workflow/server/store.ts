import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { document, type Team } from "../shared/team.js";
import { afterSettled, writePrivateJson } from "./records.js";

export class TeamStore {
  private readonly pending = new Map<string, Promise<unknown>>();
  constructor(private readonly directory: string) {}

  private location(id: string) {
    if (!/^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(id))
      throw new Error("Invalid agent ID");
    return join(this.directory, `${id}.json`);
  }

  async read(id: string): Promise<Team | null> {
    try {
      const team = document.parse(JSON.parse(await readFile(this.location(id), "utf8")));
      if (team.leadId !== id) throw new Error("Unexpected team identity");
      return team;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
      throw error;
    }
  }

  async update<T>(
    id: string,
    change: (current: Team | null) => { team: Team; result: T },
  ): Promise<T> {
    const work = afterSettled(this.pending.get(id) ?? Promise.resolve(), async () => {
      const { team, result } = change(await this.read(id));
      team.revision++;
      await writePrivateJson(this.location(id), document.parse(team));
      return result;
    });
    this.pending.set(id, work);
    try {
      return await work;
    } finally {
      if (this.pending.get(id) === work) this.pending.delete(id);
    }
  }

  async settled() {
    await Promise.allSettled(this.pending.values());
  }
}
