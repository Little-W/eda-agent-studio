import { describe, expect, test } from "vitest";

import type {
  AgentCoreThreadForkParams,
  AgentCoreThreadForkResponse,
  AgentCoreThreadRollbackParams,
  AgentCoreThreadRollbackResponse,
} from "./app-server-transport.js";
import {
  type AgentCoreUserMessageTurn,
  type AgentCoreUserMessageTurnIndex,
  type AgentCoreRewindClient,
  revertAgentCoreConversation,
} from "./rewind.js";

class FakeAgentCore implements AgentCoreRewindClient {
  readonly recordedForks: AgentCoreThreadForkParams[] = [];
  readonly recordedRollbacks: AgentCoreThreadRollbackParams[] = [];

  async forkThread(params: AgentCoreThreadForkParams): Promise<AgentCoreThreadForkResponse> {
    this.recordedForks.push(params);
    return {
      thread: {
        id: "forked-thread",
        sessionId: "forked-session",
        forkedFromId: params.threadId,
        turns: [],
      },
      model: "gpt-5.4-mini",
      modelProvider: "openai",
      serviceTier: null,
      cwd: "/workspace/project",
      runtimeWorkspaceRoots: [],
      instructionSources: [],
      approvalPolicy: "on-request",
      approvalsReviewer: null,
      sandbox: { type: "workspaceWrite", networkAccess: false },
      activePermissionProfile: null,
      reasoningEffort: null,
    };
  }

  async rollbackThread(
    params: AgentCoreThreadRollbackParams,
  ): Promise<AgentCoreThreadRollbackResponse> {
    this.recordedRollbacks.push(params);
    return {
      thread: {
        id: params.threadId,
        sessionId: "forked-session",
        forkedFromId: "source-thread",
        turns: [],
      },
    };
  }

  request(method: string): Promise<unknown> {
    if (method === "thread/read") {
      return Promise.resolve({ thread: { id: "source-thread", historyMode: "legacy" } });
    }
    throw new Error(`Unexpected request: ${method}`);
  }
}

class AgentCoreMessageTurns implements AgentCoreUserMessageTurnIndex {
  constructor(
    private readonly indexesByMessageId: Map<string, number>,
    private readonly turnIdsByMessageId: Map<string, string> = new Map(),
  ) {}

  resolve(messageId: string): { index: number; turnId: string | null } | null {
    const index = this.indexesByMessageId.get(messageId);
    return index === undefined
      ? null
      : { index, turnId: this.turnIdsByMessageId.get(messageId) ?? null };
  }

  count(): number {
    return this.indexesByMessageId.size;
  }

  list(): AgentCoreUserMessageTurn[] {
    return [...this.indexesByMessageId]
      .sort(([, left], [, right]) => left - right)
      .map(([messageId]) => ({
        messageId,
        turnId: this.turnIdsByMessageId.get(messageId) ?? null,
      }));
  }
}

describe("Agent Core Rewind", () => {
  test("rewinds the conversation by forking the thread and rolling back past the native user message", async () => {
    const codex = new FakeAgentCore();
    const userMessageTurns = new AgentCoreMessageTurns(
      new Map([
        ["codex-first", 0],
        ["codex-second", 1],
      ]),
    );
    let reboundThreadId: string | null = null;

    await revertAgentCoreConversation({
      client: codex,
      threadId: "source-thread",
      messageId: "codex-first",
      cwd: "/workspace/project",
      model: "gpt-5.4-mini",
      serviceTier: null,
      userMessageTurns,
      threadRollbackAvailable: true,
      setThreadId: (threadId) => {
        reboundThreadId = threadId;
      },
    });

    expect(codex.recordedForks).toEqual([
      {
        threadId: "source-thread",
        cwd: "/workspace/project",
        model: "gpt-5.4-mini",
        serviceTier: null,
        excludeTurns: true,
        persistExtendedHistory: true,
      },
    ]);
    expect(codex.recordedRollbacks).toEqual([{ threadId: "forked-thread", numTurns: 2 }]);
    expect(reboundThreadId).toBe("forked-thread");
  });

  test("rewinds the conversation using native user message ids hydrated from app-server history", async () => {
    const codex = new FakeAgentCore();
    const userMessageTurns = new AgentCoreMessageTurns(
      new Map([
        ["codex-first", 0],
        ["codex-second", 1],
        ["codex-third", 2],
      ]),
    );
    let reboundThreadId: string | null = null;

    await revertAgentCoreConversation({
      client: codex,
      threadId: "source-thread",
      messageId: "codex-second",
      userMessageTurns,
      threadRollbackAvailable: true,
      setThreadId: (threadId) => {
        reboundThreadId = threadId;
      },
    });

    expect(codex.recordedRollbacks).toEqual([{ threadId: "forked-thread", numTurns: 2 }]);
    expect(reboundThreadId).toBe("forked-thread");
  });

  test("rewinds a paginated conversation with one bounded fork and no rollback", async () => {
    class PaginatedAgentCore extends FakeAgentCore {
      override request(method: string): Promise<unknown> {
        if (method === "thread/read") {
          return Promise.resolve({ thread: { id: "source-thread", historyMode: "paginated" } });
        }
        throw new Error(`Unexpected request: ${method}`);
      }

      override rollbackThread(): Promise<AgentCoreThreadRollbackResponse> {
        throw new Error("paginated threads do not support thread/rollback");
      }
    }

    const codex = new PaginatedAgentCore();
    const userMessageTurns = new AgentCoreMessageTurns(
      new Map([
        ["codex-first", 0],
        ["codex-second", 1],
      ]),
      new Map([
        ["codex-first", "turn-first"],
        ["codex-second", "turn-second"],
      ]),
    );
    let reboundThreadId: string | null = null;

    await revertAgentCoreConversation({
      client: codex,
      threadId: "source-thread",
      messageId: "codex-first",
      cwd: "/workspace/project",
      model: "gpt-5.4-mini",
      serviceTier: null,
      userMessageTurns,
      threadRollbackAvailable: true,
      setThreadId: (threadId) => {
        reboundThreadId = threadId;
      },
    });

    expect(codex.recordedForks).toEqual([
      {
        threadId: "source-thread",
        beforeTurnId: "turn-first",
        cwd: "/workspace/project",
        model: "gpt-5.4-mini",
        serviceTier: null,
        excludeTurns: true,
        persistExtendedHistory: true,
      },
    ]);
    expect(codex.recordedRollbacks).toEqual([]);
    expect(reboundThreadId).toBe("forked-thread");
  });

  test("does not fork a paginated thread when the target turn id is unavailable", async () => {
    class PaginatedAgentCore extends FakeAgentCore {
      override request(method: string): Promise<unknown> {
        if (method === "thread/read") {
          return Promise.resolve({ thread: { id: "source-thread", historyMode: "paginated" } });
        }
        throw new Error(`Unexpected request: ${method}`);
      }
    }

    const codex = new PaginatedAgentCore();
    const userMessageTurns = new AgentCoreMessageTurns(new Map([["codex-first", 0]]));
    let reboundThreadId: string | null = null;

    await expect(
      revertAgentCoreConversation({
        client: codex,
        threadId: "source-thread",
        messageId: "codex-first",
        cwd: "/workspace/project",
        model: "gpt-5.4-mini",
        serviceTier: null,
        userMessageTurns,
        threadRollbackAvailable: true,
        setThreadId: (threadId) => {
          reboundThreadId = threadId;
        },
      }),
    ).rejects.toThrow("Agent Core could not find the turn containing user message codex-first");

    expect(codex.recordedForks).toEqual([]);
    expect(codex.recordedRollbacks).toEqual([]);
    expect(reboundThreadId).toBeNull();
  });

  test("declines to rewind when the user message is not in the Agent Core thread", async () => {
    const codex = new FakeAgentCore();
    const userMessageTurns = new AgentCoreMessageTurns(new Map([["codex-first", 0]]));

    await expect(
      revertAgentCoreConversation({
        client: codex,
        threadId: "source-thread",
        messageId: "missing-message",
        userMessageTurns,
        threadRollbackAvailable: true,
        setThreadId: () => undefined,
      }),
    ).rejects.toThrow("Agent Core could not find user message missing-message");
    expect(codex.recordedForks).toEqual([]);
    expect(codex.recordedRollbacks).toEqual([]);
  });
});
