import { useCallback, useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { View } from "react-native";
import type { OpenAiModelSource } from "@getpaseo/protocol/provider-config";
import {
  SettingsCard,
  SettingsDetailRow,
  SettingsInput,
  SettingsRow,
  SettingsSection,
} from "@/components/settings";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { useDaemonConfig } from "@/hooks/use-daemon-config";
import { useProvidersSnapshot } from "@/hooks/use-providers-snapshot";
import { useHostRuntimeIsConnected } from "@/runtime/host-runtime";
import { useToast } from "@/contexts/toast-api-context";
import { settingsStyles } from "@/styles/settings";
import { openExternalUrl } from "@/utils/open-external-url";
import { readDetailPresence, type DetailPresence } from "./detail-sections";
import { DiagnosticSheet } from "./diagnostic-sheet";
import { ModelSourceEditor } from "./model-source-editor";
import { ChatGptLogin } from "./chatgpt-login";
import { useProviderConfigActions, type ProviderEntry } from "./provider-config";
import { ProviderModels } from "./provider-models";
import { ProviderNotice } from "./provider-notice";
import { ProviderRefreshButton, useCheckedLabel, type ProviderRefresh } from "./provider-refresh";

export interface ProviderDetailState {
  provider: string;
  label: string;
  presence: DetailPresence;
  canRemove: (entry: ProviderEntry) => boolean;
  removing: boolean;
  remove: () => void;
}

export function useProviderDetail({
  serverId,
  provider,
  onRemoved,
}: {
  serverId: string;
  provider: string;
  onRemoved: () => void;
}): ProviderDetailState {
  const { entries, error } = useProvidersSnapshot(serverId);
  const connected = useHostRuntimeIsConnected(serverId);
  const { canRemove, remove, removing } = useProviderConfigActions(serverId);
  const presence = readDetailPresence({ provider, connected, entries, error, removing });
  const shown = presence.kind === "found" ? presence.entry : null;
  const label = shown?.label ?? provider;
  const handleRemove = useCallback(() => {
    if (!shown) return;
    void remove(shown, label).then((removed) => {
      if (removed) onRemoved();
      return removed;
    });
  }, [label, onRemoved, remove, shown]);
  return {
    provider,
    label,
    presence,
    canRemove,
    removing: removing?.provider === provider,
    remove: handleRemove,
  };
}

export function ProviderDetail({
  serverId,
  detail,
}: {
  serverId: string;
  detail: ProviderDetailState;
}) {
  const { provider, presence, label } = detail;
  const { config } = useDaemonConfig(serverId);
  const { refresh, isRefreshing } = useProvidersSnapshot(serverId);
  const [diagnosticOpen, setDiagnosticOpen] = useState(false);
  const handleRefresh = useCallback(() => void refresh([provider]), [provider, refresh]);
  const entry = presence.kind === "found" ? presence.entry : undefined;
  const modelSource = config?.providers?.[provider]?.modelSource as OpenAiModelSource | undefined;
  const configuredOauthName = config?.providers?.agent_core?.label;
  const oauthName = typeof configuredOauthName === "string" ? configuredOauthName : label;
  const providerRefresh = useMemo<ProviderRefresh>(
    () => ({
      checkedAt: entry?.fetchedAt,
      busy: isRefreshing || entry?.status === "loading",
      run: handleRefresh,
    }),
    [entry?.fetchedAt, entry?.status, handleRefresh, isRefreshing],
  );
  const openDiagnostic = useCallback(() => setDiagnosticOpen(true), []);
  const closeDiagnostic = useCallback(() => setDiagnosticOpen(false), []);
  const isOAuthSource = provider === "agent_core";
  if (presence.kind !== "found") return <AbsentProvider presence={presence} />;
  const providerEntry = presence.entry;

  return (
    <View testID="provider-detail">
      {providerEntry.status === "error" ? (
        <ProviderErrorAlert label={label} error={providerEntry.error ?? ""} />
      ) : null}
      {isOAuthSource ? <OpenAiOAuthSource serverId={serverId} name={oauthName} /> : null}
      {!isOAuthSource && modelSource ? (
        <ModelSourceEditor key={provider} serverId={serverId} providerId={provider} />
      ) : null}
      <ProviderSourceStatus isOAuthSource={isOAuthSource} modelSource={modelSource} />
      <ProviderModels serverId={serverId} entry={providerEntry} refresh={providerRefresh} />
      <Troubleshooting
        serverId={serverId}
        entry={providerEntry}
        refresh={providerRefresh}
        diagnosticOpen={diagnosticOpen}
        onOpenDiagnostic={openDiagnostic}
        onCloseDiagnostic={closeDiagnostic}
      />
      {detail.removing || detail.canRemove(providerEntry) ? (
        <DangerZone removing={detail.removing} onRemove={detail.remove} />
      ) : null}
    </View>
  );
}

function AbsentProvider({ presence }: { presence: Exclude<DetailPresence, { kind: "found" }> }) {
  const { t } = useTranslation();
  const messages = {
    loading: t("settings.providers.loading"),
    missing: t("settings.providers.detail.notOnHost"),
    offline: t("settings.providers.unavailable"),
  };
  const message = presence.kind === "failed" ? presence.message : messages[presence.kind];
  return <ProviderNotice message={message} testID={`provider-detail-${presence.kind}`} />;
}

function ProviderSourceStatus({
  isOAuthSource,
  modelSource,
}: {
  isOAuthSource: boolean;
  modelSource: OpenAiModelSource | undefined;
}) {
  const { t } = useTranslation();
  if (isOAuthSource || modelSource) return null;
  return (
    <ProviderNotice
      message={t("settings.providers.modelSource.sourceUnavailable")}
      testID="provider-detail-source-unavailable"
    />
  );
}

function OpenAiOAuthSource({ serverId, name }: { serverId: string; name: string }) {
  const { t } = useTranslation();
  const { patchConfig } = useDaemonConfig(serverId);
  const { refresh } = useProvidersSnapshot(serverId);
  const toast = useToast();
  const [sourceName, setSourceName] = useState(name);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => setSourceName(name), [name]);

  const saveName = useCallback(async () => {
    const normalizedName = sourceName.trim();
    if (!normalizedName) {
      setError(t("settings.providers.modelSource.nameRequired"));
      return;
    }
    setSaving(true);
    try {
      const updated = await patchConfig({ providers: { agent_core: { label: normalizedName } } });
      if (!updated) throw new Error(t("settings.providers.modelSource.saveFailed"));
      setError(null);
      await refresh(["agent_core"]);
      toast.show(t("settings.providers.modelSource.saved"), { variant: "success" });
    } catch (saveError) {
      setError(saveError instanceof Error ? saveError.message : String(saveError));
    } finally {
      setSaving(false);
    }
  }, [patchConfig, refresh, sourceName, t, toast]);
  const handleSaveName = useCallback(() => void saveName(), [saveName]);

  return (
    <SettingsSection
      title={t("settings.providers.modelSource.sourceTitle")}
      info={t("settings.providers.modelSource.oauthInfo")}
    >
      <SettingsCard>
        <SettingsInput
          key={name}
          label={t("settings.providers.modelSource.name")}
          initialValue={sourceName}
          onChangeText={setSourceName}
          testID="oauth-provider-name"
        />
        {error ? (
          <SettingsRow label={t("settings.providers.modelSource.name")} error={error} />
        ) : null}
        <Button onPress={handleSaveName} loading={saving} testID="oauth-provider-name-save">
          {t("settings.providers.modelSource.save")}
        </Button>
        <SettingsRow
          label={t("settings.providers.modelSource.source")}
          hint={t("settings.providers.modelSource.openAiOauth")}
          testID="model-source-oauth"
        />
        <SettingsRow label={t("settings.providers.modelSource.runtime")} hint="agent_core" />
        <ChatGptLogin serverId={serverId} />
      </SettingsCard>
    </SettingsSection>
  );
}

function ProviderErrorAlert({ label, error }: { label: string; error: string }) {
  const { t } = useTranslation();
  return (
    <View style={settingsStyles.section}>
      <Alert
        variant="error"
        title={t("settings.providers.detail.unavailableTitle", { name: label })}
        description={error || t("settings.providers.diagnostic.unknownError")}
        testID="provider-error"
      />
    </View>
  );
}

function Troubleshooting({
  serverId,
  entry,
  refresh,
  diagnosticOpen,
  onOpenDiagnostic,
  onCloseDiagnostic,
}: {
  serverId: string;
  entry: ProviderEntry;
  refresh: ProviderRefresh;
  diagnosticOpen: boolean;
  onOpenDiagnostic: () => void;
  onCloseDiagnostic: () => void;
}) {
  const { t } = useTranslation();
  const docsUrl = entry.docsUrl;
  const openDocs = useCallback(() => {
    if (docsUrl) void openExternalUrl(docsUrl);
  }, [docsUrl]);

  return (
    <SettingsSection title={t("settings.providers.detail.troubleshooting")}>
      <SettingsCard>
        <ProviderStatusRow refresh={refresh} />
        <SettingsDetailRow
          label={t("settings.providers.detail.diagnosticReport")}
          onPress={onOpenDiagnostic}
          testID="provider-diagnostic-report"
        />
        {docsUrl ? (
          <SettingsDetailRow
            label={t("settings.providers.detail.docs")}
            onPress={openDocs}
            external
            testID="provider-docs"
          />
        ) : null}
      </SettingsCard>
      <DiagnosticSheet
        serverId={serverId}
        provider={entry.provider}
        visible={diagnosticOpen}
        onClose={onCloseDiagnostic}
      />
    </SettingsSection>
  );
}

function ProviderStatusRow({ refresh }: { refresh: ProviderRefresh }) {
  const { t } = useTranslation();
  const checked = useCheckedLabel(refresh);
  return (
    <SettingsRow label={t("settings.providers.detail.status")} hint={checked}>
      <ProviderRefreshButton refresh={refresh} form="labelled" />
    </SettingsRow>
  );
}

function DangerZone({ removing, onRemove }: { removing: boolean; onRemove: () => void }) {
  const { t } = useTranslation();
  return (
    <SettingsSection title={t("settings.providers.detail.dangerZone")}>
      <SettingsCard>
        <SettingsRow
          label={t("settings.providers.actions.remove")}
          hint={t("settings.providers.detail.removeHint")}
        >
          <Button variant="outline" onPress={onRemove} loading={removing} testID="provider-remove">
            {removing
              ? t("settings.providers.actions.removing")
              : t("settings.providers.remove.confirm")}
          </Button>
        </SettingsRow>
      </SettingsCard>
    </SettingsSection>
  );
}
