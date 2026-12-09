import { access, readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { z } from "zod";
import { goalSchema } from "../shared/goal";

const storedGoalSchema = goalSchema.extend({
  seconds: z.number().int().nonnegative(),
  updatedAtMs: z.number().int().nonnegative(),
});

function isMissing(error: unknown) {
  return (error as NodeJS.ErrnoException).code === "ENOENT";
}

/**
 * Lightweight zero-dependency reader for top-level `sqlite_home = "..."` in config.toml.
 */
export function parseSqliteHomeFromToml(config: string): string | undefined {
  for (const rawLine of config.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    if (line.startsWith("[")) break; // Stop at first TOML table header
    const match = line.match(/^sqlite_home\s*=\s*(?:"([^"]*)"|'([^']*)')/);
    if (match) {
      const value = (match[1] ?? match[2] ?? "").trim();
      if (value) return value;
    }
  }
  return undefined;
}

export function resolveAgentCoreHome(override: Record<string, string | undefined>): string {
  const explicit =
    override.EDA_AGENT_CORE_HOME ||
    process.env.EDA_AGENT_CORE_HOME ||
    override.CODEX_HOME ||
    process.env.CODEX_HOME;
  if (explicit) return resolve(explicit);
  const userHome = override.HOME || override.USERPROFILE || homedir();
  return resolve(join(userHome, ".eda-agent-studio", "agent_core"));
}

export async function sqliteHome(override: Record<string, string | undefined>, cwd: string) {
  const directory = resolveAgentCoreHome(override);
  const sqliteOverride =
    override.EDA_AGENT_CORE_SQLITE_HOME ??
    process.env.EDA_AGENT_CORE_SQLITE_HOME ??
    override.CODEX_SQLITE_HOME ??
    process.env.CODEX_SQLITE_HOME;
  let config = "";
  try {
    config = await readFile(join(directory, "config.toml"), "utf8");
  } catch (error) {
    if (!isMissing(error)) throw error;
  }
  const configured = config ? parseSqliteHomeFromToml(config) : undefined;
  const sqliteDirectory = configured || sqliteOverride;
  return sqliteDirectory ? resolve(cwd, sqliteDirectory) : directory;
}

export async function readNativeGoal(directory: string, threadId: string) {
  for (const filename of ["goals_1.sqlite", "state_5.sqlite"]) {
    const path = join(directory, filename);
    try {
      await access(path);
    } catch (error) {
      if (isMissing(error)) continue;
      throw error;
    }

    const database = new DatabaseSync(path, { readOnly: true });
    try {
      if (filename === "state_5.sqlite" && !database.prepare(
        "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'thread_goals'",
      ).get()) return null;

      const row = database.prepare(`
        SELECT goal_id AS id, objective, status, time_used_seconds AS seconds, updated_at_ms AS updatedAtMs
        FROM thread_goals
        WHERE thread_id = ?
      `).get(threadId);
      return row ? storedGoalSchema.parse(row) : null;
    } finally {
      database.close();
    }
  }
  return null;
}
