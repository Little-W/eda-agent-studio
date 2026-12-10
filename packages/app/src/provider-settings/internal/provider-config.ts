import { useCallback, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Alert } from "react-native";
import type { AgentCoreOpenAiModelSourceInput } from "@getpaseo/protocol/messages";
import { useQueryClient } from "@tanstack/react-query";
import { useToast } from "@/contexts/toast-api-context";
import { daemonConfigQueryKey } from "@/data/daemon-config";
import { useDaemonConfig } from "@/hooks/use-daemon-config";
import { useProvidersSnapshot } from "@/hooks/use-providers-snapshot";
import { useHostRuntimeClient } from "@/runtime/host-runtime";
import { useHostFeature } from "@/runtime/host-features";
import { confirmDialog } from "@/utils/confirm-dialog";

export type ProviderEntry = NonNullable<ReturnType<typeof useProvidersSnapshot>["entries"]>[number];

export interface ProviderConfigActions {
  canRemove: (entry: ProviderEntry) => boolean;
  removing: ProviderEntry | null;
  remove: (entry: ProviderEntry, providerLabel: string) => Promise<boolean>;
  savingModelSourceId: string | null;
  saveModelSource: (source: AgentCoreOpenAiModelSourceInput) => Promise<boolean>;
}

export function useProviderConfigActions(serverId: string): ProviderConfigActions {
  const { t } = useTranslation();
  const toast = useToast();
  const queryClient = useQueryClient();
  const client = useHostRuntimeClient(serverId);
  const { config } = useDaemonConfig(serverId);
  const { entries, refresh } = useProvidersSnapshot(serverId);
  const supportsProviderRemoval = useHostFeature(serverId, "providerRemoval");
  const [removal, setRemoval] = useState<{ entry: ProviderEntry; done: boolean } | null>(null);
  const [savingModelSourceId, setSavingModelSourceId] = useState<string | null>(null);
  const removingRef = useRef<string | null>(null);

  const canRemove = useCallback(
    (entry: ProviderEntry) =>
      supportsProviderRemoval && Boolean(config?.providers?.[entry.provider]?.modelSource),
    [config, supportsProviderRemoval],
  );

  const saveModelSource = useCallback(
    async (source: AgentCoreOpenAiModelSourceInput) => {
      if (!client || savingModelSourceId) return false;
      setSavingModelSourceId(source.providerId);
      try {
        const result = await client.upsertAgentCoreOpenAiModelSource(source);
        queryClient.setQueryData(daemonConfigQueryKey(serverId), result.config);
        await refresh([source.providerId]);
        toast.show(t("settings.providers.modelSource.saved"), { variant: "success" });
        return true;
      } catch (error) {
        toast.error(error instanceof Error ? error.message : String(error));
        return false;
      } finally {
        setSavingModelSourceId(null);
      }
    },
    [client, queryClient, refresh, savingModelSourceId, serverId, t, toast],
  );

  const remove = useCallback(
    async (entry: ProviderEntry, providerLabel: string) => {
      if (removingRef.current) return false;
      removingRef.current = entry.provider;
      try {
        const confirmed = await confirmDialog({
          title: t("settings.providers.remove.confirmTitle", { name: providerLabel }),
          message: t("settings.providers.remove.confirmMessage"),
          confirmLabel: t("settings.providers.remove.confirm"),
          destructive: true,
        });
        if (!confirmed || !client) return false;
        setRemoval({ entry, done: false });
        const result = await client.deleteAgentCoreOpenAiModelSource(entry.provider);
        queryClient.setQueryData(daemonConfigQueryKey(serverId), result.config);
        await refresh([entry.provider]);
        setRemoval({ entry, done: true });
        return true;
      } catch (error) {
        setRemoval(null);
        Alert.alert(
          t("settings.providers.remove.errorTitle"),
          error instanceof Error ? error.message : String(error),
        );
        return false;
      } finally {
        removingRef.current = null;
      }
    },
    [client, queryClient, refresh, serverId, t],
  );

  if (removal?.done && entries?.some((entry) => entry.provider === removal.entry.provider)) {
    setRemoval(null);
  }

  return {
    canRemove,
    removing: removal?.entry ?? null,
    remove,
    savingModelSourceId,
    saveModelSource,
  };
}
