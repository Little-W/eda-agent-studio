import type { PluginComposer } from "@getpaseo/plugin/client";
import { describe, expect, it, vi } from "vitest";
import type { DshResult } from "../shared/dsh-workbench.js";
import { callTeamAgentSettings } from "./team-agent-settings.js";

const context = { workspaceId: "workspace", sessionId: "00000000-0000-4000-8000-000000000000" };
const target = { ...context, agentId: "00000000-0000-4000-8000-000000000001" };
const provider = "codex";
const tr = (label: string) => label;

function setup(editable = false) {
  const composer = {
    context: "agent",
    prompt: "",
    attachments: [],
    agent: { provider, model: "first", mode: null, thinking: null, options: {}, metadata: {} },
    setPrompt: vi.fn(),
    insertText: vi.fn(),
    focus: vi.fn(async () => {}),
    addAttachment: vi.fn(),
    removeAttachment: vi.fn(),
    setProvider: vi.fn(async () => {}),
    setModel: vi.fn(async () => {}),
    setMode: vi.fn(async () => {}),
    setThinking: vi.fn(async () => {}),
    setOptions: vi.fn(async () => {}),
    setMetadata: vi.fn(async () => {}),
  } satisfies PluginComposer;
  const call = vi.fn<Parameters<typeof callTeamAgentSettings>[0]>().mockResolvedValue({
    ok: true,
    value: { provider, editable, model: "first" },
  });
  const resolve = vi.fn(() => [composer]);
  return { call, resolve, composer };
}

describe("team agent settings", () => {
  it("uses the validated daemon settings route when it supports configuration", async () => {
    const { call, resolve } = setup(true);
    const args = { ...target, update: { provider, config: { modelId: null } } };
    await callTeamAgentSettings(call, resolve, context, args, tr);
    expect(call).toHaveBeenNthCalledWith(1, { endpoint: "teamAgentSettings", args: target });
    expect(call).toHaveBeenNthCalledWith(2, { endpoint: "teamAgentSettings", args });
    expect(resolve).not.toHaveBeenCalled();
  });

  it("enables the legacy composer even when the conversation is not open", async () => {
    const { call, resolve } = setup();
    expect(await callTeamAgentSettings(call, resolve, context, target, tr)).toEqual({
      ok: true,
      value: { provider, editable: true, composerSettings: true, model: "first" },
    });
    expect(resolve).toHaveBeenCalledWith({ agentId: target.agentId });
  });

  it.each([
    [{ modelId: "second" }, "setModel", "second"],
    [{ modeId: "read-only" }, "setMode", "read-only"],
    [{ thinkingOptionId: "high" }, "setThinking", "high"],
    [{ options: { fast: true } }, "setOptions", { fast: true }],
  ] as const)(
    "applies %j to the same conversation and reloads it",
    async (config, method, value) => {
      const { call, resolve, composer } = setup();
      const refreshed = { provider, editable: false, model: "refreshed" };
      call.mockResolvedValueOnce({ ok: true, value: { ...refreshed, model: "first" } });
      call.mockResolvedValueOnce({ ok: true, value: refreshed });
      await expect(
        callTeamAgentSettings(
          call,
          resolve,
          context,
          { ...target, update: { provider, config } },
          tr,
        ),
      ).resolves.toEqual({
        ok: true,
        value: { ...refreshed, editable: true, composerSettings: true },
      });
      expect(composer[method]).toHaveBeenCalledWith(value);
      expect(call.mock.calls).toEqual([
        [{ endpoint: "teamAgentSettings", args: target }],
        [{ endpoint: "teamAgentSettings", args: target }],
      ]);
    },
  );

  it("does not apply a legacy write when membership, workspace or provider no longer matches", async () => {
    const { call, resolve, composer } = setup();
    const forbidden: DshResult = {
      ok: false,
      message: "Choose an active conversation in this team.",
    };
    const args = { ...target, update: { provider, config: { modelId: "second" } } };
    call.mockResolvedValueOnce(forbidden);
    await expect(callTeamAgentSettings(call, resolve, context, args, tr)).resolves.toEqual(
      forbidden,
    );
    expect(resolve).not.toHaveBeenCalled();
    await expect(
      callTeamAgentSettings(call, resolve, { ...context, workspaceId: "other" }, args, tr),
    ).resolves.toMatchObject({ ok: false });
    expect(call).toHaveBeenCalledTimes(1);
    await expect(
      callTeamAgentSettings(
        call,
        resolve,
        context,
        { ...args, update: { ...args.update, provider: "other" } },
        tr,
      ),
    ).resolves.toMatchObject({ ok: false });
    expect(composer.setModel).not.toHaveBeenCalled();
  });

  it("returns a rejected composer operation without reporting success", async () => {
    const { call, resolve, composer } = setup();
    composer.setModel.mockRejectedValueOnce(new Error("The provider rejected that model."));
    await expect(
      callTeamAgentSettings(
        call,
        resolve,
        context,
        {
          ...target,
          update: { provider, config: { modelId: "unavailable" } },
        },
        tr,
      ),
    ).resolves.toEqual({ ok: false, message: "The provider rejected that model." });
    expect(call).toHaveBeenCalledTimes(1);
  });
});
