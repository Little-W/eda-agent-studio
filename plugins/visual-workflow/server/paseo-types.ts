import type { PluginHandlerContext } from "@getpaseo/plugin/server";

export type PaseoApi = PluginHandlerContext["paseo"];
export type PaseoAgentHandle = ReturnType<PaseoApi["agents"]["ref"]>;
export type PaseoAgent = NonNullable<ReturnType<PaseoAgentHandle["current"]>>;
export type PaseoAgentConfig = Parameters<PaseoApi["agents"]["create"]>[0]["config"];
export type PaseoProviderSnapshotResult = Awaited<ReturnType<PaseoApi["providers"]["snapshot"]>>;
