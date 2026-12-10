import type { AgentOptionControl, AgentOptionToggleControl } from "../agent-sdk-types.js";

import { z } from "zod";

export const AgentCoreServiceTierSchema = z.object({
  id: z.string(),
  name: z.string(),
  description: z.string(),
});
export type AgentCoreServiceTier = z.infer<typeof AgentCoreServiceTierSchema>;

// Newer Agent Core versions accept Flex as a request option without advertising it per model.
const AGENT_CORE_FLEX_SERVICE_TIER: AgentCoreServiceTier = {
  id: "flex",
  name: "Flex",
  description: "Slower processing, reduced usage",
};

export function agentCoreSpeedTiers(
  catalogTiers: AgentCoreServiceTier[],
  supportsUnadvertisedFlex: boolean,
): AgentCoreServiceTier[] {
  if (
    !supportsUnadvertisedFlex ||
    catalogTiers.some((tier) => tier.id === AGENT_CORE_FLEX_SERVICE_TIER.id)
  ) {
    return catalogTiers;
  }
  return [AGENT_CORE_FLEX_SERVICE_TIER, ...catalogTiers];
}

function buildAgentCoreSpeedControl(tiers: AgentCoreServiceTier[]): AgentOptionControl[] {
  if (tiers.length === 0) return [];
  return [
    {
      type: "select",
      key: "service_tier",
      label: "Speed",
      description: "Choose processing speed. Faster tiers increase usage.",
      tooltip: "Select speed",
      icon: "zap",
      desktopTrigger: "icon",
      defaultValue: "default",
      choices: [
        { value: "default", label: "Normal" },
        ...tiers.map((tier) => ({ value: tier.id, label: tier.name })),
      ],
    },
  ];
}

export const AGENT_CORE_PLAN_MODE_CONTROL: AgentOptionToggleControl = {
  type: "toggle",
  key: "plan_mode",
  label: "Plan",
  description: "Switch Agent Core into planning-only collaboration mode",
  tooltip: "Toggle plan mode",
  icon: "list-todo",
};

export function buildAgentCoreControls(input: {
  serviceTiers: AgentCoreServiceTier[];
  planModeAvailable?: boolean;
}): AgentOptionControl[] {
  const controls = buildAgentCoreSpeedControl(input.serviceTiers);
  if (input.planModeAvailable !== false) {
    controls.push({ ...AGENT_CORE_PLAN_MODE_CONTROL });
  }
  return controls;
}

export function readAgentCoreServiceTier(
  options: Record<string, unknown> | undefined,
): string | null {
  const tier = options?.service_tier;
  return typeof tier === "string" ? tier : null;
}
