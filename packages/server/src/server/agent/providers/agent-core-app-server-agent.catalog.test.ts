import { describe, expect, test } from "vitest";
import { createTestLogger } from "../../../test-utils/test-logger.js";
import {
  buildAgentCoreCustomProviderConfig,
  AgentCoreAgentClient,
} from "./agent-core-app-server-agent.js";
import { createFakeAgentCoreAppServer } from "./agent-core/test-utils/fake-app-server.js";

function optionId(option: { id: string }): string {
  return option.id;
}

describe("Agent Core model catalog and provider authentication", () => {
  test("writes the custom source name and sampling parameters to agent_core config", () => {
    const config = buildAgentCoreCustomProviderConfig(undefined, {
      id: "api-deepseek",
      label: "DeepSeek Research",
      extends: "agent_core",
      modelSource: {
        modelProviderId: "api-deepseek",
        baseUrl: "https://api.deepseek.com/v1",
        envKey: "DEEPSEEK_API_KEY",
        wireApi: "chat",
        model: "deepseek-chat",
        temperature: 0.65,
        topP: 0.9,
        hasApiKey: false,
      },
    });

    expect(config).toEqual({
      model_provider: "api-deepseek",
      model_providers: {
        "api-deepseek": {
          name: "DeepSeek Research",
          base_url: "https://api.deepseek.com/v1",
          env_key: "DEEPSEEK_API_KEY",
          wire_api: "chat",
          requires_openai_auth: false,
          temperature: 0.65,
          top_p: 0.9,
        },
      },
    });
  });

  test("requests models for the selected OpenAI API provider and includes its configured model", async () => {
    const appServer = createFakeAgentCoreAppServer({
      "model/list": () => ({ data: [] }),
    });
    const client = new AgentCoreAgentClient(createTestLogger(), undefined, {
      customProvider: {
        id: "api-deepseek",
        label: "DeepSeek",
        extends: "agent_core",
        modelSource: {
          modelProviderId: "api-deepseek",
          baseUrl: "https://api.deepseek.com/v1",
          envKey: "EDA_AGENT_CORE_API_KEY_API_DEEPSEEK",
          wireApi: "chat",
          model: "deepseek-chat",
          hasApiKey: true,
        },
      },
      appServerProcess: {
        resolvePrefix: async () => ({ command: "agent_core", args: [] }),
        spawn: () => appServer.child,
      },
    });
    Object.assign(client, { autoReviewEnabledPromise: Promise.resolve(false) });

    const { models } = await client.fetchCatalog({ scope: "global", force: true });
    const modelListRequest = appServer
      .requests()
      .find((request) => request.method === "model/list");
    expect(modelListRequest?.params).toEqual({ modelProvider: "api-deepseek" });
    expect(models).toEqual([
      expect.objectContaining({
        provider: "agent_core",
        id: "deepseek-chat",
        isDefault: true,
      }),
    ]);
  });

  test("keeps the native OAuth source on the built-in OpenAI provider", async () => {
    expect(buildAgentCoreCustomProviderConfig(undefined, undefined)).toBeNull();

    const appServer = createFakeAgentCoreAppServer();
    const client = new AgentCoreAgentClient(createTestLogger(), undefined, {
      appServerProcess: {
        resolvePrefix: async () => ({ command: "agent_core", args: [] }),
        spawn: () => appServer.child,
      },
    });
    Object.assign(client, { autoReviewEnabledPromise: Promise.resolve(false) });

    const { models } = await client.fetchCatalog({ scope: "global", force: true });
    const modelListRequest = appServer
      .requests()
      .find((request) => request.method === "model/list");

    expect(modelListRequest?.params).toEqual({ modelProvider: "openai" });
    expect(models).toEqual([
      expect.objectContaining({
        provider: "agent_core",
        id: "gpt-5.4",
        isDefault: true,
      }),
    ]);
  });

  test("does not advertise the configured default on a model that does not support it", async () => {
    const appServer = createFakeAgentCoreAppServer({
      getUserSavedConfig: () => ({
        config: { model: "full", modelReasoningEffort: "high" },
      }),
      "model/list": () => ({
        data: [
          {
            id: "full",
            defaultReasoningEffort: "medium",
            supportedReasoningEfforts: [{ reasoningEffort: "medium" }, { reasoningEffort: "high" }],
          },
          {
            id: "limited",
            defaultReasoningEffort: "low",
            supportedReasoningEfforts: [{ reasoningEffort: "low" }],
          },
          { id: "no-thinking", supportedReasoningEfforts: [] },
          { id: "legacy", defaultReasoningEffort: "medium" },
        ],
      }),
    });
    const client = new AgentCoreAgentClient(createTestLogger(), undefined, {
      appServerProcess: {
        resolvePrefix: async () => ({ command: "codex", args: [] }),
        spawn: () => appServer.child,
      },
    });
    Object.assign(client, { autoReviewEnabledPromise: Promise.resolve(false) });

    const { models } = await client.fetchCatalog({ scope: "global", force: true });
    expect(
      models.map(({ id, defaultThinkingOptionId, thinkingOptions }) => ({
        id,
        default: defaultThinkingOptionId,
        options: thinkingOptions?.map(optionId),
      })),
    ).toEqual([
      { id: "full", default: "high", options: ["medium", "high"] },
      { id: "limited", default: "low", options: ["low"] },
      { id: "no-thinking", default: undefined, options: undefined },
      { id: "legacy", default: "high", options: ["high"] },
    ]);
  });
});
