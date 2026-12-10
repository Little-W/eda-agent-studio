import { describe, expect, test } from "vitest";

import { OpenAiModelSourceSchema } from "./provider-config.js";

const source = {
  modelProviderId: "api-example",
  baseUrl: "https://api.example.com/v1",
  envKey: "EXAMPLE_API_KEY",
  wireApi: "responses" as const,
  hasApiKey: false,
};

describe("OpenAI model source sampling settings", () => {
  test("accepts temperature and Top-P within supported ranges", () => {
    expect(
      OpenAiModelSourceSchema.safeParse({
        ...source,
        temperature: 0.65,
        topP: 0.9,
      }).success,
    ).toBe(true);
  });

  test("rejects temperature and Top-P outside supported ranges", () => {
    expect(OpenAiModelSourceSchema.safeParse({ ...source, temperature: 2.1 }).success).toBe(false);
    expect(OpenAiModelSourceSchema.safeParse({ ...source, topP: 1.1 }).success).toBe(false);
  });
});
