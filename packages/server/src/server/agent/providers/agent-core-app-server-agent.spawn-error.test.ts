import { spawnProcess } from "../../../utils/spawn.js";
import { describe, expect, test, vi } from "vitest";

import { AgentCoreAgentClient } from "./agent-core-app-server-agent.js";
import { runProviderRefreshWithDeadline } from "../provider-refresh-deadline.js";
import { createTestLogger } from "../../../test-utils/test-logger.js";
import { createAgentCoreAppServerChildProcess } from "./agent-core/test-utils/fake-app-server.js";

describe("AgentCoreAgentClient spawn error handling", () => {
  const logger = createTestLogger();

  test("fetchCatalog rejects gracefully when the codex binary does not exist", async () => {
    const client = new AgentCoreAgentClient(logger, {
      command: {
        mode: "replace",
        argv: ["/nonexistent/codex-binary-that-does-not-exist"],
      },
    });

    const uncaughtErrors: unknown[] = [];
    const onUncaught = (err: unknown) => {
      uncaughtErrors.push(err);
    };
    process.on("uncaughtException", onUncaught);

    try {
      await expect(
        client.fetchCatalog({ scope: "workspace", cwd: "/tmp/codex-models", force: false }),
      ).rejects.toThrow();
      // Drain microtask queue to ensure no deferred uncaught errors
      await new Promise((resolve) => setTimeout(resolve, 100));
      expect(uncaughtErrors).toHaveLength(0);
    } finally {
      process.off("uncaughtException", onUncaught);
    }
  });

  test("fetchCatalog settles when the refresh deadline aborts an unanswered initialize", async () => {
    const child = createAgentCoreAppServerChildProcess();
    const kill = vi.spyOn(child, "kill");
    const client = new AgentCoreAgentClient(logger, undefined, {
      appServerProcess: {
        resolvePrefix: async () => ({ command: "codex", args: [] }),
        spawn: () => child,
      },
    });

    await expect(
      runProviderRefreshWithDeadline({
        label: "Agent Core",
        timeoutMs: 50,
        operation: (context) =>
          client.fetchCatalog(
            { scope: "workspace", cwd: "/tmp/codex-models", force: false },
            context,
          ),
      }),
    ).rejects.toThrow("Timed out refreshing Agent Core after 50ms");
    expect(kill).toHaveBeenCalled();
  });

  test("listImportableSessions rejects gracefully when the codex binary does not exist", async () => {
    const client = new AgentCoreAgentClient(logger, {
      command: {
        mode: "replace",
        argv: ["/nonexistent/codex-binary-that-does-not-exist"],
      },
    });

    const uncaughtErrors: unknown[] = [];
    const onUncaught = (err: unknown) => {
      uncaughtErrors.push(err);
    };
    process.on("uncaughtException", onUncaught);

    try {
      await expect(client.listImportableSessions()).rejects.toThrow();
      await new Promise((resolve) => setTimeout(resolve, 100));
      expect(uncaughtErrors).toHaveLength(0);
    } finally {
      process.off("uncaughtException", onUncaught);
    }
  });
  test("a missing launch wrap fails the open and never starts the bare codex command", async () => {
    const spawned: Array<{ command: string; args: string[]; wrap?: readonly string[] }> = [];
    const client = new AgentCoreAgentClient(logger, undefined, {
      appServerProcess: {
        resolvePrefix: async () => ({ command: process.execPath, args: ["codex.js"] }),
        spawn: ({ command, args, options }) => {
          spawned.push({ command, args, wrap: options.wrap });
          return spawnProcess(command, args, options);
        },
      },
    });
    // Skip the host-side version probes; they are not session spawns.
    Object.assign(client, {
      goalsEnabledPromise: Promise.resolve(false),
      autoReviewEnabledPromise: Promise.resolve(false),
    });

    await expect(
      client.createSession(
        { provider: "agent_core", cwd: "/tmp/codex-wrap" },
        { wrap: ["/nonexistent/launch-wrap-that-does-not-exist", "--flag"] },
      ),
    ).rejects.toThrow(/ENOENT/u);
    expect(spawned).toEqual([
      {
        command: process.execPath,
        args: ["codex.js", "app-server"],
        wrap: ["/nonexistent/launch-wrap-that-does-not-exist", "--flag"],
      },
    ]);
  });
});
