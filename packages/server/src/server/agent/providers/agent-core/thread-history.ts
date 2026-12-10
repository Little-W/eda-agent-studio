import { z } from "zod";

import { AgentCoreAppServerResponseTooLargeError } from "./app-server-transport.js";

// Agent Core clamps history pages to 100 rows.
const PAGE_SIZE = 100;

export interface AgentCoreThreadHistoryClient {
  request(method: string, params?: unknown): Promise<unknown>;
}

export type AgentCoreThreadHistoryMode = "legacy" | "paginated";
export type AgentCoreHistoryStatus = "running" | "completed" | "failed" | "canceled";

export interface AgentCoreHistoryRow {
  item: unknown;
  turnId: string | undefined;
  /** The item's times on a paginated thread; its turn's on a legacy thread. */
  startedAt: unknown;
  completedAt: unknown;
}

interface AgentCoreThreadHistoryRead {
  rows: Iterable<AgentCoreHistoryRow> | AsyncIterable<AgentCoreHistoryRow>;
  status: AgentCoreHistoryStatus | null;
}

/** A history reply over the line cap; the rows before it were already read. */
export class AgentCoreThreadHistoryTooLargeError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "AgentCoreThreadHistoryTooLargeError";
  }
}

const AgentCoreThreadMetadataSchema = z
  .object({
    thread: z
      .object({
        historyMode: z.enum(["legacy", "paginated"]).optional(),
        status: z.unknown().optional(),
      })
      .passthrough(),
  })
  .passthrough();

const AgentCoreLegacyTurnSchema = z
  .object({
    id: z.string().optional(),
    startedAt: z.unknown().optional(),
    completedAt: z.unknown().optional(),
    status: z.unknown().optional(),
    items: z.array(z.unknown()).default([]),
  })
  .passthrough();

const AgentCoreLegacyThreadReadSchema = z
  .object({
    thread: z
      .object({
        status: z.unknown().optional(),
        turns: z.array(AgentCoreLegacyTurnSchema).default([]),
      })
      .passthrough()
      .default({ turns: [] }),
  })
  .passthrough();

const AgentCoreItemsPageSchema = z
  .object({
    data: z.array(
      z
        .object({
          turnId: z.string(),
          item: z.unknown(),
          startedAtMs: z.number().nullable().optional(),
          completedAtMs: z.number().nullable().optional(),
        })
        .passthrough(),
    ),
    nextCursor: z.string().nullable().optional(),
  })
  .passthrough();

const AgentCoreLatestTurnPageSchema = z.object({
  data: z.array(z.object({ status: z.unknown().optional() })),
});

/** Agent Core builds before 0.143 report no history mode; their threads are legacy. */
export async function readAgentCoreThreadHistoryMode(
  client: AgentCoreThreadHistoryClient,
  threadId: string,
): Promise<AgentCoreThreadHistoryMode> {
  return (await readThreadMetadata(client, threadId)).historyMode ?? "legacy";
}

async function readThreadMetadata(client: AgentCoreThreadHistoryClient, threadId: string) {
  return AgentCoreThreadMetadataSchema.parse(
    await client.request("thread/read", { threadId, includeTurns: false }),
  ).thread;
}

function readHistoryStatus(
  threadStatus: unknown,
  latestTurnStatus?: unknown,
): AgentCoreHistoryStatus | null {
  if (
    typeof threadStatus === "object" &&
    threadStatus !== null &&
    "type" in threadStatus &&
    threadStatus.type === "active"
  ) {
    return "running";
  }
  // An unloaded thread can contain an unfinished rollout. Only the runtime
  // status proves that it is still working.
  switch (latestTurnStatus) {
    case "completed":
      return "completed";
    case "failed":
      return "failed";
    case "interrupted":
      return "canceled";
    default:
      return null;
  }
}

/**
 * Reads a thread's persisted items in order. Paginated threads are read in
 * pages; a legacy thread arrives in one `thread/read` reply, as Agent Core offers
 * no pages for it.
 */
export async function readAgentCoreThreadHistory(
  client: AgentCoreThreadHistoryClient,
  threadId: string,
  options?: { readLatestTurn?: boolean },
): Promise<AgentCoreThreadHistoryRead> {
  const metadata = await readThreadMetadata(client, threadId);
  if (metadata.historyMode === "paginated") {
    const active = readHistoryStatus(metadata.status);
    return {
      rows: readPaginatedHistory(client, threadId),
      status:
        active ?? (options?.readLatestTurn ? await readLatestTurnStatus(client, threadId) : null),
    };
  }
  const response = await requestHistory(
    client,
    "thread/read",
    { threadId, includeTurns: true },
    `This Agent Core thread's history is too large to load in one read. ` +
      `To move it to paginated history, archive this agent, ` +
      `run \`agent_core migrate-rollouts --apply --thread ${threadId}\` (Agent Core 0.148 or newer), ` +
      `then unarchive the agent.`,
  );
  const { thread } = AgentCoreLegacyThreadReadSchema.parse(response);
  return {
    rows: readLegacyRows(thread.turns),
    status: readHistoryStatus(thread.status, thread.turns.at(-1)?.status),
  };
}

async function readLatestTurnStatus(
  client: AgentCoreThreadHistoryClient,
  threadId: string,
): Promise<AgentCoreHistoryStatus | null> {
  try {
    const response = await client.request("thread/turns/list", {
      threadId,
      limit: 1,
      sortDirection: "desc",
      itemsView: "notLoaded",
    });
    const page = AgentCoreLatestTurnPageSchema.parse(response);
    return readHistoryStatus(undefined, page.data[0]?.status);
  } catch {
    // Older Agent Core builds and stores can reject this optional probe. The
    // recorded parent outcome and the child's timeline still load normally.
    return null;
  }
}

function* readLegacyRows(
  turns: z.infer<typeof AgentCoreLegacyTurnSchema>[],
): Generator<AgentCoreHistoryRow> {
  for (const turn of turns) {
    for (const item of turn.items) {
      yield { item, turnId: turn.id, startedAt: turn.startedAt, completedAt: turn.completedAt };
    }
  }
}

async function* readPaginatedHistory(
  client: AgentCoreThreadHistoryClient,
  threadId: string,
): AsyncGenerator<AgentCoreHistoryRow> {
  const seenCursors = new Set<string>();
  let cursor: string | undefined;
  let limit = PAGE_SIZE;
  for (;;) {
    let response: unknown;
    try {
      response = await client.request("thread/items/list", {
        threadId,
        limit,
        sortDirection: "asc",
        cursor,
      });
    } catch (error) {
      if (!(error instanceof AgentCoreAppServerResponseTooLargeError)) throw error;
      // Image-heavy items can push a full page past the line cap; retry the same cursor smaller.
      if (limit > 1) {
        limit = Math.max(1, Math.floor(limit / 2));
        continue;
      }
      throw new AgentCoreThreadHistoryTooLargeError(
        "The rest of this Agent Core thread's history is too large to load.",
      );
    }
    const page = AgentCoreItemsPageSchema.parse(response);
    for (const row of page.data) {
      yield {
        item: row.item,
        turnId: row.turnId,
        startedAt: row.startedAtMs,
        completedAt: row.completedAtMs,
      };
    }
    if (page.nextCursor == null) return;
    // Agent Core's own client guards against a cursor that does not advance.
    if (seenCursors.has(page.nextCursor)) {
      throw new Error(`Agent Core repeated history cursor for thread ${threadId}`);
    }
    seenCursors.add(page.nextCursor);
    cursor = page.nextCursor;
  }
}

async function requestHistory(
  client: AgentCoreThreadHistoryClient,
  method: string,
  params: unknown,
  tooLargeMessage: string,
): Promise<unknown> {
  try {
    return await client.request(method, params);
  } catch (error) {
    if (error instanceof AgentCoreAppServerResponseTooLargeError) {
      throw new AgentCoreThreadHistoryTooLargeError(tooLargeMessage);
    }
    throw error;
  }
}
