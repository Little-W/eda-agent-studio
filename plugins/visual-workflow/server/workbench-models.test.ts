import type { PaseoApi, PaseoProviderSnapshotResult } from "@getpaseo/client";
import { expect, test, vi } from "vitest";
import { draft } from "./graphs.js";
import {
  resolveWorkflowAgentConfigs,
  workbenchModels,
  workflowProviderCatalog,
} from "./workbench-models.js";

const catalog = [
  {
    provider: "codex",
    status: "ready",
    enabled: true,
    label: "Codex",
    models: [
      { provider: "codex", id: "regular", label: "Regular", isDefault: true },
      {
        provider: "codex",
        id: "review",
        label: "Review",
        aliases: ["latest"],
        thinkingOptions: [{ id: "high", label: "High" }],
      },
      { provider: "codex", id: "hidden", label: "Hidden", isSelectable: false },
    ],
  },
  {
    provider: "pi",
    status: "ready",
    enabled: true,
    models: [{ provider: "pi", id: "vendor/model", label: "PI Model", isDefault: true }],
  },
  { provider: "hidden-provider", status: "ready", enabled: false },
] satisfies PaseoProviderSnapshotResult["entries"];

function host() {
  const snapshot = vi.fn(async () => ({ entries: catalog }));
  const get = vi.fn(async () => ({
    config: {
      agentProfiles: [
        {
          id: "review-profile",
          provider: "codex",
          model: "latest",
          name: "Review",
          thinkingOptionId: "high",
          options: { service_tier: "priority" },
          systemPrompt: "Check the result.",
        },
      ],
    },
  }));
  const listModels = vi.fn(async () => undefined);
  const paseo = { providers: { snapshot, listModels }, config: { get } } as unknown as PaseoApi;
  return { paseo, snapshot, get };
}

function role(data: Record<string, string>) {
  return { ...draft("Review").nodes[1]!, data };
}

test("uses the workspace provider catalog and applies saved profile settings at launch", async () => {
  const { paseo, snapshot, get } = host();
  const configured = await resolveWorkflowAgentConfigs({
    paseo,
    cwd: "/workspace",
    profileId: "review-profile",
    nodes: [role({ label: "Reviewer", systemPrompt: "Summarize findings." })],
  });
  expect(snapshot).toHaveBeenCalledWith({ cwd: "/workspace" });
  expect(get).toHaveBeenCalledTimes(1);
  expect(configured.baseConfig).toMatchObject({
    provider: "codex/review",
    thinkingOptionId: "high",
    options: { service_tier: "priority" },
    systemPrompt: "Check the result.",
  });
  expect(configured.agentConfigs.role).toMatchObject({
    provider: "codex/review",
    thinkingOptionId: "high",
    options: { service_tier: "priority" },
    systemPrompt: "Summarize findings.",
  });
  const rows = workbenchModels(await workflowProviderCatalog(paseo, "/workspace"));
  expect(rows.map((row) => row.model)).toEqual(["regular", "review", "vendor/model"]);
  expect(rows[1]).toMatchObject({
    providerName: "Codex",
    modelName: "Review",
    efforts: [{ id: "high", name: "High" }],
  });
});

test("selects a provider default and reports invalid explicit models and thinking options", async () => {
  const { paseo } = host();
  const configured = await resolveWorkflowAgentConfigs({
    paseo,
    cwd: "/workspace",
    defaultProvider: "codex/regular",
    nodes: [role({ provider: "pi" })],
  });
  expect(configured.agentConfigs.role?.provider).toBe("pi/vendor/model");
  await expect(
    resolveWorkflowAgentConfigs({
      paseo,
      cwd: "/workspace",
      preferredProvider: "codex/vendor/model",
    }),
  ).rejects.toThrow("codex/vendor/model is unavailable");
  await expect(
    resolveWorkflowAgentConfigs({
      paseo,
      cwd: "/workspace",
      defaultProvider: "codex/review",
      nodes: [role({ reasoning: "not-supported" })],
    }),
  ).rejects.toThrow("not-supported is unavailable");
});

test("resolves old OpenCode routes only within the exact backend and rejects unavailable choices", async () => {
  const { paseo } = host();
  const opencode = {
    provider: "opencode",
    status: "ready",
    enabled: true,
    modes: [{ id: "build", label: "Build" }],
    models: [
      {
        provider: "opencode",
        id: "openai/regular",
        label: "Regular",
        thinkingOptions: [{ id: "high", label: "High" }],
      },
      { provider: "opencode", id: "other/review", label: "Review" },
    ],
  } satisfies PaseoProviderSnapshotResult["entries"][number];
  vi.mocked(paseo.providers.snapshot).mockResolvedValue({
    entries: [...catalog, opencode],
  } as Awaited<ReturnType<PaseoApi["providers"]["snapshot"]>>);
  const resolve = (data: Parameters<typeof role>[0]) =>
    resolveWorkflowAgentConfigs({
      paseo,
      cwd: "/workspace",
      defaultProvider: "codex/regular",
      nodes: [role(data)],
    });
  const choices = await resolve({
    provider: "opencode:openai",
    model: "regular",
    modeId: "build",
    reasoning: "high",
    systemPrompt: "Check the result.",
  });
  expect(choices.agentConfigs.role).toMatchObject({
    provider: "opencode/openai/regular",
    modeId: "build",
    thinkingOptionId: "high",
    systemPrompt: "Check the result.",
  });
  await expect(resolve({ provider: "opencode:openai", model: "review" })).rejects.toThrow(
    "opencode/openai/review is unavailable",
  );
  await expect(resolve({ provider: "opencode:openai", model: "other/review" })).rejects.toThrow(
    "opencode:openai is unavailable",
  );
  await expect(
    resolve({ provider: "opencode:openai", model: "regular", modeId: "invalid" }),
  ).rejects.toThrow("mode invalid is unavailable");
  await expect(
    resolve({ provider: "opencode", model: "other/review", reasoning: "high" }),
  ).rejects.toThrow("thinking option high is unavailable");
});
