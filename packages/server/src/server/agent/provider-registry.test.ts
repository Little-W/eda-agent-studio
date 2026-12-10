import { describe, expect, test } from "vitest";

import { createTestLogger } from "../../test-utils/test-logger.js";
import { buildProviderRegistry } from "./provider-registry.js";

function apiSource(id: string, label: string) {
  return {
    extends: "agent_core",
    label,
    modelSource: {
      modelProviderId: id,
      baseUrl: "https://api.example.com/v1",
      envKey: "EDA_AGENT_CORE_API_KEY_EXAMPLE",
      wireApi: "responses" as const,
      model: "example-model",
      hasApiKey: false,
    },
  };
}

describe("agent_core provider registry", () => {
  test("exposes agent_core as the only built-in runtime", () => {
    const registry = buildProviderRegistry(createTestLogger());

    expect(Object.keys(registry)).toEqual(["agent_core"]);
    expect(registry.agent_core.label).toBe("OpenAI OAuth");
    expect(registry.agent_core.enabled).toBe(true);
  });

  test("allows a custom display name for the OpenAI OAuth source", () => {
    const registry = buildProviderRegistry(createTestLogger(), {
      providerOverrides: {
        agent_core: { label: "Organization OAuth" },
      },
    });

    expect(registry.agent_core.label).toBe("Organization OAuth");
  });

  test("registers each OpenAI API source with its own name and provider identity", () => {
    const registry = buildProviderRegistry(createTestLogger(), {
      providerOverrides: {
        "api-primary": apiSource("api-primary", "Primary API"),
        "api-secondary": apiSource("api-secondary", "Secondary API"),
      },
    });

    expect(Object.keys(registry)).toEqual(["agent_core", "api-primary", "api-secondary"]);
    expect(registry["api-primary"]).toMatchObject({
      label: "Primary API",
      enabled: true,
      derivedFromProviderId: "agent_core",
    });
    expect(registry["api-secondary"]).toMatchObject({
      label: "Secondary API",
      enabled: true,
      derivedFromProviderId: "agent_core",
    });
    expect(registry["api-primary"].createClient(createTestLogger()).provider).toBe("api-primary");
    expect(registry["api-secondary"].createClient(createTestLogger()).provider).toBe(
      "api-secondary",
    );
  });

  test("ignores legacy CLI provider overrides", () => {
    const registry = buildProviderRegistry(createTestLogger(), {
      providerOverrides: {
        claude: { label: "Legacy Claude" },
        codex: { label: "Legacy Codex" },
      },
    });

    expect(Object.keys(registry)).toEqual(["agent_core"]);
  });
});
