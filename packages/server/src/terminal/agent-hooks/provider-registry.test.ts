import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  AGENT_HOOK_PROVIDERS,
  installRegisteredAgentHooks,
  resolveHookActivity,
} from "./provider-registry.js";

const temporaryDirs: string[] = [];

interface WarningLogEntry {
  bindings: Record<string, unknown>;
  message: string;
}

interface WarningLogger {
  entries: WarningLogEntry[];
  warn(bindings: Record<string, unknown>, message: string): void;
}

afterEach(() => {
  while (temporaryDirs.length > 0) {
    const dir = temporaryDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

function createTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  temporaryDirs.push(dir);
  return dir;
}

function createWarningLogger(): WarningLogger {
  return {
    entries: [],
    warn(bindings, message) {
      this.entries.push({ bindings, message });
    },
  };
}

describe("terminal agent hook provider registry", () => {
  it("registers Agent Core alongside the existing terminal hook providers", async () => {
    expect(Object.keys(AGENT_HOOK_PROVIDERS).sort()).toEqual(["agent_core", "claude", "opencode"]);
    await expect(
      resolveHookActivity({
        provider: "AGENT_CORE",
        event: "PermissionRequest",
        input: { read: async () => null },
      }),
    ).resolves.toBe("needs-input");
  });

  it("continues installing provider hooks after one provider fails", () => {
    const root = createTempDir("paseo-agent-hook-registry-");
    const badClaudeConfigDir = join(root, "not-a-directory");
    const opencodeConfigDir = join(root, "opencode");
    const agentCoreConfigDir = join(root, "studio", "agent_core");
    const logger = createWarningLogger();
    writeFileSync(badClaudeConfigDir, "");

    const results = installRegisteredAgentHooks({
      env: {
        CLAUDE_CONFIG_DIR: badClaudeConfigDir,
        EDA_AGENT_CORE_HOME: agentCoreConfigDir,
        OPENCODE_CONFIG_DIR: opencodeConfigDir,
      },
      homeDir: join(root, "home"),
      logger,
    });

    expect(results.map((result) => result.configPath)).toEqual([
      join(agentCoreConfigDir, "hooks.json"),
      join(opencodeConfigDir, "plugins", "paseo-terminal-activity.js"),
    ]);
    expect(existsSync(join(opencodeConfigDir, "plugins", "paseo-terminal-activity.js"))).toBe(true);
    expect(logger.entries).toEqual([
      {
        bindings: expect.objectContaining({ err: expect.any(Error), provider: "claude" }),
        message: "Failed to install terminal activity hook provider",
      },
    ]);
  });
});
