import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, afterEach, describe, expect, it } from "vitest";
import {
  agentHooksAreInstalled,
  installAgentHooks,
  resolveAgentHookConfigPath,
  uninstallAgentHooks,
} from "../agent-hook-installer.js";
import { agentCoreAgentHookProvider as provider } from "./agent-core.js";

let root: string;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "studio-agent-core-hooks-"));
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

describe("Agent Core terminal activity hooks", () => {
  it("preserves an invalid hook file for the user to repair", () => {
    const filename = join(root, "hooks.json");
    const raw = '{"hooks": []}\n';
    writeFileSync(filename, raw);
    expect(() => installAgentHooks(provider, { configDir: root })).toThrow(/optional hooks object/);
    expect(readFileSync(filename, "utf8")).toBe(raw);
  });

  it("uses the Studio data directory and keeps explicit Agent Core homes independent", () => {
    const options = { homeDir: root, env: { CODEX_HOME: join(root, "external") } };
    expect(resolveAgentHookConfigPath(provider, options)).toBe(
      join(root, ".eda-agent-studio", "agent_core", "hooks.json"),
    );

    const studioHome = join(root, "studio");
    const coreHome = join(root, "separate-core");
    const defaultOptions = { ...options, env: { ...options.env, EDA_STUDIO_HOME: studioHome } };
    const overrideOptions = {
      ...defaultOptions,
      env: { ...defaultOptions.env, EDA_AGENT_CORE_HOME: ` ${coreHome} ` },
    };
    expect(installAgentHooks(provider, overrideOptions).configPath).toBe(
      join(coreHome, "hooks.json"),
    );
    expect(agentHooksAreInstalled(provider, defaultOptions)).toBe(false);
    expect(installAgentHooks(provider, defaultOptions).configPath).toBe(
      join(studioHome, "agent_core", "hooks.json"),
    );
    uninstallAgentHooks(provider, overrideOptions);
    expect(agentHooksAreInstalled(provider, overrideOptions)).toBe(false);
    expect(agentHooksAreInstalled(provider, defaultOptions)).toBe(true);
  });

  it("installs one portable command per event and preserves user configuration on uninstall", () => {
    const configDir = join(root, "agent_core");
    mkdirSync(configDir);
    const options = { configDir };
    const filename = join(configDir, "hooks.json");
    const userConfig = {
      description: "Project hooks",
      hooks: {
        PreToolUse: [
          {
            matcher: "Bash",
            hooks: [
              {
                type: "command",
                command: "echo hooks agent_core PreToolUse",
                command_windows: "echo user hook",
                timeout: 5,
              },
            ],
          },
        ],
        SessionStart: [{ hooks: [{ type: "command", command: "echo start" }] }],
      },
    };
    writeFileSync(filename, JSON.stringify(userConfig));
    const configToml = join(configDir, "config.toml");
    writeFileSync(configToml, "[hooks.state]\n");

    expect(agentHooksAreInstalled(provider, options)).toBe(false);
    expect(installAgentHooks(provider, options)).toEqual({ configPath: filename, changed: true });
    expect(installAgentHooks(provider, options).changed).toBe(false);
    expect(agentHooksAreInstalled(provider, options)).toBe(true);
    const installed = JSON.parse(readFileSync(filename, "utf8"));
    expect(installed.description).toBe(userConfig.description);
    expect(installed.hooks.SessionStart).toEqual(userConfig.hooks.SessionStart);
    for (const { event } of provider.events) {
      expect(installed.hooks[event]).toEqual([
        ...(event === "PreToolUse" ? userConfig.hooks.PreToolUse : []),
        {
          hooks: [
            {
              type: "command",
              command: `if [ -n "$PASEO_TERMINAL_ID" ]; then "\${PASEO_HOOK_CLI:-paseo}" hooks agent_core ${event}; fi`,
              commandWindows: `if defined PASEO_TERMINAL_ID (if defined PASEO_HOOK_CLI ("%PASEO_HOOK_CLI%" hooks agent_core ${event}) else (paseo hooks agent_core ${event})) else (exit /b 0)`,
              timeout: 10,
            },
          ],
        },
      ]);
    }

    expect(uninstallAgentHooks(provider, options).changed).toBe(true);
    expect(uninstallAgentHooks(provider, options).changed).toBe(false);
    expect(agentHooksAreInstalled(provider, options)).toBe(false);
    expect(JSON.parse(readFileSync(filename, "utf8"))).toEqual(userConfig);
    expect(readFileSync(configToml, "utf8")).toBe("[hooks.state]\n");
  });

  it.skipIf(process.platform === "win32")(
    "runs the installed POSIX command only in an activity terminal",
    () => {
      const { configPath } = installAgentHooks(provider, { configDir: root });
      const command = JSON.parse(readFileSync(configPath, "utf8")).hooks.Stop[0].hooks[0].command;
      const cli = join(root, "studio cli");
      writeFileSync(cli, "#!/bin/sh\nprintf '%s\\n' \"$@\"\n", { mode: 0o700 });
      const env = { ...process.env, PASEO_TERMINAL_ID: "", PASEO_HOOK_CLI: cli };

      const outside = spawnSync("/bin/sh", ["-c", command], { env, encoding: "utf8" });
      expect(outside.status).toBe(0);
      expect(outside.stdout).toBe("");

      const inside = spawnSync("/bin/sh", ["-c", command], {
        env: { ...env, PASEO_TERMINAL_ID: "terminal-1" },
        encoding: "utf8",
      });
      expect(inside.status).toBe(0);
      expect(inside.stdout).toBe("hooks\nagent_core\nStop\n");
    },
  );
});
