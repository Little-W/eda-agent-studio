import path from "node:path";
import type { AgentHookActivityState, AgentHookProvider } from "../agent-hook-installer.js";
import { type AgentCoreHooksFile, agentCoreHooksFormat } from "./agent-core-settings.js";

const EVENT_STATES = {
  UserPromptSubmit: "running",
  PreToolUse: "running",
  PostToolUse: "running",
  PermissionRequest: "needs-input",
  Stop: "idle",
} satisfies Record<string, AgentHookActivityState>;

export const agentCoreAgentHookProvider: AgentHookProvider<AgentCoreHooksFile> = {
  id: "agent_core",
  events: Object.keys(EVENT_STATES).map((event) => ({ event })),
  install: {
    kind: "config-file",
    configDir(env, homeDir) {
      const coreHome = env.EDA_AGENT_CORE_HOME?.trim();
      if (coreHome) return path.resolve(coreHome);
      const studioHome = env.EDA_STUDIO_HOME?.trim();
      return path.join(
        studioHome ? path.resolve(studioHome) : path.join(homeDir, ".eda-agent-studio"),
        "agent_core",
      );
    },
    configFile: "hooks.json",
    hookMarker: "hooks agent_core",
    format: agentCoreHooksFormat,
  },
  async resolveActivity({ event }) {
    if (!Object.hasOwn(EVENT_STATES, event)) return null;
    return EVENT_STATES[event as keyof typeof EVENT_STATES];
  },
};
