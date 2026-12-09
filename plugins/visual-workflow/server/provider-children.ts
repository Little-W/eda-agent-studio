import { basename, dirname } from "node:path";
import { z } from "zod";
import { providerChild } from "../shared/team.js";
import { readSqlite } from "./sqlite.js";

const storedChild = providerChild.extend({ createdAt: z.string() });
const pageSize = 64;

export async function readProviderChildren(dataDirectory: string, parentIds: Iterable<string>) {
  const pluginData = dirname(dataDirectory);
  if (basename(pluginData) !== "plugin-data") return [];
  const parents = [...new Set(parentIds)];
  if (!parents.length) return [];
  const placeholders = parents.map(() => "?").join(", ");
  // Paseo 0.20.1 stores provider child descriptors alongside the parent timeline.
  const query = `SELECT id, agent_id, subagent_id, descriptor FROM timeline_scopes
    WHERE agent_id IN (${placeholders}) AND subagent_id IS NOT NULL
    AND child_retired = 0 AND json_valid(descriptor) AND id > ?
    ORDER BY id LIMIT ${pageSize}`;
  const children: z.output<typeof storedChild>[] = [];
  const signal = AbortSignal.timeout(3000);
  try {
    let cursor = 0;
    for (;;) {
      const { rows, truncated } = await readSqlite({
        cwd: dirname(pluginData),
        path: "paseo.db",
        query,
        parameters: [...parents, cursor],
        signal,
      });
      for (const row of rows) {
        if (typeof row.descriptor !== "string") continue;
        const child = storedChild.safeParse(JSON.parse(row.descriptor));
        if (
          child.success &&
          child.data.id === row.subagent_id &&
          child.data.parentAgentId === row.agent_id
        ) {
          children.push(child.data);
        }
      }
      const lastId = rows.at(-1)?.id;
      if (typeof lastId !== "number" || (!truncated && rows.length < pageSize)) break;
      cursor = lastId;
    }
  } catch {
    return [];
  }
  return children.sort((first, second) => first.createdAt.localeCompare(second.createdAt));
}
