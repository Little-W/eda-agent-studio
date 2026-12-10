import {
  type AgentHookConfigFormat,
  type AgentHookEventDefinition,
  type AgentHookProvider,
  buildAgentHookShellCommand,
  buildAgentHookWindowsCommand,
} from "../agent-hook-installer.js";

interface HookGroup {
  matcher?: string | null;
  hooks?: Record<string, unknown>[];
}

export interface AgentCoreHooksFile {
  description?: string;
  hooks?: Record<string, HookGroup[]>;
}

export const agentCoreHooksFormat: AgentHookConfigFormat<AgentCoreHooksFile> = {
  empty: () => ({}),
  parse(raw) {
    const config: unknown = JSON.parse(raw);
    if (!isRecord(config) || (config.hooks !== undefined && !isRecord(config.hooks))) {
      throw new Error("Agent Core hooks.json must contain an object and an optional hooks object");
    }
    return config as AgentCoreHooksFile;
  },
  stringify(config) {
    return `${JSON.stringify(config, null, 2)}\n`;
  },
  install(config, provider) {
    const hooks = { ...config.hooks };
    for (const event of provider.events) {
      const command = buildActivityCommand(provider, event);
      hooks[event.event] = [
        ...removeActivityCommand(hooks[event.event], command),
        { hooks: [command] },
      ];
    }
    return { ...config, hooks };
  },
  uninstall(config, provider) {
    if (!config.hooks) return config;
    const hooks = { ...config.hooks };
    for (const event of provider.events) {
      if (!hooks[event.event]) continue;
      const groups = removeActivityCommand(
        hooks[event.event],
        buildActivityCommand(provider, event),
      );
      if (groups.length) hooks[event.event] = groups;
      else delete hooks[event.event];
    }
    return { ...config, hooks };
  },
  isInstalled(config, provider) {
    return provider.events.every((event) => {
      const { command, commandWindows } = buildActivityCommand(provider, event);
      return config.hooks?.[event.event]?.some(
        (group) =>
          !group.matcher &&
          group.hooks?.some(
            (hook) =>
              hook.type === "command" &&
              hook.command === command &&
              hook.commandWindows === commandWindows,
          ),
      );
    });
  },
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function buildActivityCommand(
  provider: AgentHookProvider<AgentCoreHooksFile>,
  event: AgentHookEventDefinition,
) {
  return {
    type: "command",
    command: buildAgentHookShellCommand(provider, event),
    commandWindows: buildAgentHookWindowsCommand(provider, event),
    timeout: 10,
  };
}

function removeActivityCommand(
  groups: HookGroup[] = [],
  activity: ReturnType<typeof buildActivityCommand>,
) {
  return groups.flatMap((group) => {
    if (!group.hooks) return [group];
    const hooks = group.hooks.filter(
      (hook) =>
        hook.type !== "command" ||
        (hook.command !== activity.command &&
          (hook.commandWindows ?? hook.command_windows) !== activity.commandWindows),
    );
    if (hooks.length === group.hooks.length) return [group];
    return hooks.length ? [{ ...group, hooks }] : [];
  });
}
