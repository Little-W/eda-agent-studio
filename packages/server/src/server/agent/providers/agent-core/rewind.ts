import type {
  AgentCoreThreadForkParams,
  AgentCoreThreadForkResponse,
  AgentCoreThreadRollbackParams,
  AgentCoreThreadRollbackResponse,
} from "./app-server-transport.js";
import {
  parseAgentCoreThreadForkResponse,
  parseAgentCoreThreadRollbackResponse,
} from "./app-server-transport.js";
import { readAgentCoreThreadHistoryMode } from "./thread-history.js";
import type { ConversationRewindCut } from "../../agent-sdk-types.js";

export interface AgentCoreRewindClient {
  forkThread?(params: AgentCoreThreadForkParams): Promise<AgentCoreThreadForkResponse>;
  rollbackThread?(params: AgentCoreThreadRollbackParams): Promise<AgentCoreThreadRollbackResponse>;
  request(method: string, params?: unknown, timeoutMs?: number): Promise<unknown>;
}

export interface AgentCoreUserMessageTurn {
  messageId: string;
  /** The native turn the message started or joined; null when Agent Core did not say. */
  turnId: string | null;
}

export interface AgentCoreUserMessageTurnIndex {
  resolve(messageId: string): { index: number; turnId: string | null } | null;
  count(): number;
  /** The thread's user messages, in order. A steered message shares its native turn's id. */
  list(): readonly AgentCoreUserMessageTurn[];
}

/**
 * What the provider kept, given the first user message the rewind removed. Agent Core removes whole
 * native turns, so a steered target takes the earlier messages of its turn with it.
 */
function rewindCut(
  messages: readonly AgentCoreUserMessageTurn[],
  targetIndex: number,
  firstRemoved: number,
): ConversationRewindCut {
  if (firstRemoved === targetIndex) return { kind: "at_target" };
  return { kind: "after", retainedMessageId: messages[firstRemoved - 1]?.messageId ?? null };
}

/** The index of the first message in the native turn of `messages[index]`. */
function turnStart(messages: readonly AgentCoreUserMessageTurn[], index: number): number {
  const turnId = messages[index]?.turnId ?? null;
  if (turnId === null) return index;
  let start = index;
  while (start > 0 && messages[start - 1]!.turnId === turnId) start -= 1;
  return start;
}

/** The index of the first message a rollback of the last `numTurns` native turns removes. */
function rollbackStart(messages: readonly AgentCoreUserMessageTurn[], numTurns: number): number {
  let start = messages.length;
  for (let turns = 0; turns < numTurns && start > 0; turns += 1) {
    start = turnStart(messages, start - 1);
  }
  return start;
}

async function forkAgentCoreThread(
  client: AgentCoreRewindClient,
  params: AgentCoreThreadForkParams,
): Promise<AgentCoreThreadForkResponse> {
  if (client.forkThread) {
    return client.forkThread(params);
  }
  return parseAgentCoreThreadForkResponse(await client.request("thread/fork", params));
}

async function rollbackAgentCoreThread(
  client: AgentCoreRewindClient,
  params: AgentCoreThreadRollbackParams,
): Promise<AgentCoreThreadRollbackResponse> {
  if (client.rollbackThread) {
    return client.rollbackThread(params);
  }
  return parseAgentCoreThreadRollbackResponse(await client.request("thread/rollback", params));
}

export async function revertAgentCoreConversation(input: {
  client: AgentCoreRewindClient;
  threadId: string | null;
  messageId: string;
  cwd?: string | null;
  model?: string | null;
  serviceTier?: string | null;
  config?: Record<string, unknown> | null;
  developerInstructions?: string;
  userMessageTurns: AgentCoreUserMessageTurnIndex;
  threadRollbackAvailable: boolean;
  setThreadId: (threadId: string) => void | Promise<void>;
}): Promise<ConversationRewindCut> {
  if (!input.threadId) {
    throw new Error("Agent Core thread is not ready for rewind");
  }

  const targetTurn = input.userMessageTurns.resolve(input.messageId);
  if (targetTurn === null) {
    throw new Error(
      `Agent Core could not find user message ${input.messageId} in the current thread`,
    );
  }

  const messages = input.userMessageTurns.list();
  const currentUserTurnCount = input.userMessageTurns.count();
  const numTurns = currentUserTurnCount - targetTurn.index;
  if (numTurns < 0) {
    throw new Error(`Agent Core user message ${input.messageId} is outside the current thread`);
  }

  // Agent Core does not carry the parent thread's config into a fork; without it the
  // forked thread falls back to the default model provider.
  const forkParams: AgentCoreThreadForkParams = {
    threadId: input.threadId,
    cwd: input.cwd ?? null,
    model: input.model ?? null,
    serviceTier: input.serviceTier ?? null,
    ...(input.config ? { config: input.config } : {}),
    ...(input.developerInstructions ? { developerInstructions: input.developerInstructions } : {}),
    // Paseo re-reads the rewound thread through paged history, not the fork reply.
    excludeTurns: true,
    persistExtendedHistory: true,
  };

  if (
    !input.threadRollbackAvailable ||
    (await readAgentCoreThreadHistoryMode(input.client, input.threadId)) === "paginated"
  ) {
    if (!targetTurn.turnId) {
      throw new Error(
        `AgentCore could not find the turn containing user message ${input.messageId}`,
      );
    }
    const forked = await forkAgentCoreThread(input.client, {
      ...forkParams,
      beforeTurnId: targetTurn.turnId,
    });
    await input.setThreadId(forked.thread.id);
    return rewindCut(messages, targetTurn.index, turnStart(messages, targetTurn.index));
  }

  // Legacy threads on Agent Core before 0.156 fork and then roll back. Fork is
  // non-destructive: the old thread file stays on disk and remains
  // recoverable through the original session history if the rewind target was wrong.
  const forked = await forkAgentCoreThread(input.client, forkParams);
  const forkedThreadId = forked.thread.id;

  // Agent Core rollback is chat-only by design. File edits from rewound turns stay
  // on disk; a future file primitive would be a separate capability.
  const rolledBack = await rollbackAgentCoreThread(input.client, {
    threadId: forkedThreadId,
    numTurns,
  });
  await input.setThreadId(rolledBack.thread.id);
  return rewindCut(messages, targetTurn.index, rollbackStart(messages, numTurns));
}
