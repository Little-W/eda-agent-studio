import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { DaemonConfigStore } from "../../server/daemon-config-store.js";
import { applyTerminalAgentHookSetting } from "./terminal-agent-hook-setting.js";

const temporaryDirs: string[] = [];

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

function createInstallEnv(root: string) {
  return {
    env: {
      CLAUDE_CONFIG_DIR: join(root, "claude"),
      EDA_STUDIO_HOME: join(root, "studio"),
      OPENCODE_CONFIG_DIR: join(root, "opencode"),
    },
    homeDir: join(root, "home"),
  };
}

function hookPaths(root: string) {
  return {
    claude: join(root, "claude", "settings.json"),
    agentCore: join(root, "studio", "agent_core", "hooks.json"),
    opencode: join(root, "opencode", "plugins", "paseo-terminal-activity.js"),
  };
}

function createStore(paseoHome: string, enableTerminalAgentHooks: boolean): DaemonConfigStore {
  return new DaemonConfigStore(
    paseoHome,
    {
      mcp: { injectIntoAgents: false },
      providers: {},
      metadataGeneration: { providers: [] },
      autoArchiveAfterMerge: false,
      enableTerminalAgentHooks,
      appendSystemPrompt: "",
    },
    undefined,
  );
}

describe("applyTerminalAgentHookSetting", () => {
  it("leaves agent configs untouched when the setting is disabled", () => {
    const root = createTempDir("paseo-hook-setting-");
    const store = createStore(createTempDir("paseo-hook-setting-home-"), false);

    applyTerminalAgentHookSetting({ store, install: createInstallEnv(root) });

    const paths = hookPaths(root);
    expect(existsSync(paths.claude)).toBe(false);
    expect(existsSync(paths.agentCore)).toBe(false);
    expect(existsSync(paths.opencode)).toBe(false);
  });

  it("installs agent hooks when the setting is enabled", () => {
    const root = createTempDir("paseo-hook-setting-");
    const store = createStore(createTempDir("paseo-hook-setting-home-"), true);

    applyTerminalAgentHookSetting({ store, install: createInstallEnv(root) });

    const paths = hookPaths(root);
    expect(existsSync(paths.claude)).toBe(true);
    expect(existsSync(paths.agentCore)).toBe(true);
    expect(existsSync(paths.opencode)).toBe(true);
  });

  it("installs on enable and removes hooks on disable when toggled live", async () => {
    const root = createTempDir("paseo-hook-setting-");
    const store = createStore(createTempDir("paseo-hook-setting-home-"), false);
    const paths = hookPaths(root);
    const userConfig = {
      hooks: { Stop: [{ hooks: [{ type: "command", command: "echo done" }] }] },
    };
    const userConfigText = `${JSON.stringify(userConfig, null, 2)}\n`;
    mkdirSync(join(root, "studio", "agent_core"), { recursive: true });
    writeFileSync(paths.agentCore, userConfigText);

    applyTerminalAgentHookSetting({ store, install: createInstallEnv(root) });
    expect(readFileSync(paths.agentCore, "utf8")).toBe(userConfigText);
    expect(existsSync(paths.opencode)).toBe(false);

    await store.patch({ enableTerminalAgentHooks: true });
    expect(JSON.parse(readFileSync(paths.agentCore, "utf8")).hooks.Stop).toHaveLength(2);
    expect(existsSync(paths.opencode)).toBe(true);

    await store.patch({ enableTerminalAgentHooks: false });
    expect(readFileSync(paths.agentCore, "utf8")).toBe(userConfigText);
    expect(existsSync(paths.opencode)).toBe(false);
  });
});
