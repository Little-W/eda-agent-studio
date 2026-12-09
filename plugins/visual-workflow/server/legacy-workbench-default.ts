import { settingsRpc } from "@getpaseo/plugin";
import { workbenchSettings } from "../shared/dsh-workbench.js";
import type { MigrationCatalog } from "./legacy-model-settings.js";

export async function migrateWorkbenchDefault(input: {
  catalog: MigrationCatalog;
  defaultProvider: string;
  dryRun?: boolean;
  invoke(method: string, value: unknown): Promise<unknown>;
}) {
  const rpc = settingsRpc(workbenchSettings.id);
  const current = rpc.read.output.parse(await input.invoke(rpc.read.name, {}));
  if (current.status !== "ready") return { status: "invalid" } as const;
  const values = workbenchSettings.schema.parse(current.values);
  if (values.defaultProvider) return { status: "preserved" } as const;

  const separation = input.defaultProvider.indexOf("/");
  const provider = input.defaultProvider.slice(0, separation);
  const model = input.defaultProvider.slice(separation + 1);
  if (
    separation < 1 ||
    !input.catalog.providers
      .find((entry) => entry.provider === provider)
      ?.models.some((entry) => entry.id === model && entry.isSelectable !== false)
  ) {
    return { status: "unavailable" } as const;
  }
  if (input.dryRun) return { status: "would-set", defaultProvider: input.defaultProvider } as const;

  const result = rpc.write.output.parse(
    await input.invoke(rpc.write.name, {
      revision: current.revision,
      values: { ...values, defaultProvider: input.defaultProvider },
    }),
  );
  return result.status === "saved"
    ? ({ status: "saved", defaultProvider: input.defaultProvider } as const)
    : { status: result.status };
}
