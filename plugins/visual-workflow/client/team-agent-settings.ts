import type { PluginClientContext } from "@getpaseo/plugin/client";
import { z } from "zod";
import { type DshResult, dshRequest, teamAgentSettingsInput } from "../shared/dsh-workbench.js";

export type ResolveComposers = PluginClientContext["composers"];
type Request = z.input<typeof dshRequest>;
type Call = (request: Request) => Promise<DshResult>;

const sessionSettings = z.object({ editable: z.boolean(), provider: z.string() });
const settingsRecord = z.record(z.string(), z.json());

export async function callTeamAgentSettings(
  call: Call,
  resolve: ResolveComposers,
  context: { workspaceId: string; sessionId: string },
  args: Request["args"],
  tr: (label: string) => string,
): Promise<DshResult> {
  const { update, ...target } = teamAgentSettingsInput.parse(args);
  if (target.workspaceId !== context.workspaceId || target.sessionId !== context.sessionId) {
    return { ok: false, message: tr("Choose a conversation in the current workspace.") };
  }
  // The server must verify team membership even when the composer supplies the write operation.
  const read = () => call({ endpoint: "teamAgentSettings", args: target });
  const response = await read();
  if (!response.ok) return response;
  const state = sessionSettings.parse(response.value);
  if (state.editable) {
    return update ? call({ endpoint: "teamAgentSettings", args }) : response;
  }
  const [composer] = resolve({ agentId: target.agentId });
  const editable = composer?.agent.provider === state.provider;
  if (!update) {
    return {
      ok: true,
      value: { ...settingsRecord.parse(response.value), editable, composerSettings: true },
    };
  }
  if (!editable || !composer) {
    return { ok: false, message: tr("The selected conversation cannot be changed right now.") };
  }
  if (update.provider !== state.provider) {
    return {
      ok: false,
      message: tr("The conversation provider changed. Select the conversation again."),
    };
  }
  const { config } = update;
  const unavailable = (): DshResult => ({
    ok: false,
    message: tr("This setting value is unavailable for the selected conversation."),
  });
  if (Object.keys(config).length !== 1) return unavailable();
  try {
    if (typeof config.modelId === "string") await composer.setModel(config.modelId);
    else if (config.modeId !== undefined) await composer.setMode(config.modeId);
    else if (typeof config.thinkingOptionId === "string")
      await composer.setThinking(config.thinkingOptionId);
    else if (config.options && Object.keys(config.options).length === 1)
      await composer.setOptions(config.options);
    else return unavailable();
  } catch (error) {
    return { ok: false, message: error instanceof Error ? error.message : String(error) };
  }
  const updated = await read();
  if (!updated.ok) return updated;
  const refreshed = settingsRecord.parse(updated.value);
  return { ok: true, value: { ...refreshed, editable, composerSettings: true } };
}
