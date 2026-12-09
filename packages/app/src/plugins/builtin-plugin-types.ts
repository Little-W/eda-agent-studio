import type { PluginRequirements } from "@getpaseo/protocol/messages";

export interface EmbeddedBuiltinPlugin {
  id: string;
  clientBundle: string;
  requirements?: PluginRequirements;
}
