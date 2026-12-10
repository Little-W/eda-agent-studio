import { useCallback, useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { View } from "react-native";
import type { AgentCoreOpenAiModelSourceInput } from "@getpaseo/protocol/messages";
import type { OpenAiModelSource } from "@getpaseo/protocol/provider-config";
import {
  SettingsCard,
  SettingsInput,
  SettingsRow,
  SettingsSection,
  SettingsSelect,
} from "@/components/settings";
import { Button } from "@/components/ui/button";
import { useDaemonConfig } from "@/hooks/use-daemon-config";
import { settingsStyles } from "@/styles/settings";
import { useProviderConfigActions } from "./provider-config";

function makeEnvironmentKey(providerKey: string): string {
  const suffix = providerKey.replace(/[^a-z0-9]/gi, "_").toUpperCase();
  return `EDA_AGENT_CORE_API_KEY_${suffix}`;
}

interface ModelSourceEditorProps {
  serverId: string;
  providerId?: string;
  onSaved?: (providerId: string) => void;
  onCancel?: () => void;
}

// eslint-disable-next-line complexity -- The source form renders related fields as one unit.
export function ModelSourceEditor({
  serverId,
  providerId,
  onSaved,
  onCancel,
}: ModelSourceEditorProps) {
  const { t } = useTranslation();
  const { config } = useDaemonConfig(serverId);
  const { saveModelSource, savingModelSourceId } = useProviderConfigActions(serverId);
  const providerConfig = providerId ? config?.providers?.[providerId] : undefined;
  const source = providerConfig?.modelSource as OpenAiModelSource | undefined;
  const configuredName =
    typeof providerConfig?.label === "string" ? providerConfig.label : (providerId ?? "OpenAI API");
  const [providerKey, setProviderKey] = useState(providerId ?? "api-openai");
  const [name, setName] = useState(configuredName);
  const [baseUrl, setBaseUrl] = useState(source?.baseUrl ?? "https://api.openai.com/v1");
  const [envKey, setEnvKey] = useState(
    source?.envKey ?? makeEnvironmentKey(providerId ?? "api-openai"),
  );
  const [environmentKeyEdited, setEnvironmentKeyEdited] = useState(false);
  const [apiKey, setApiKey] = useState("");
  const [clearApiKey, setClearApiKey] = useState(false);
  const [model, setModel] = useState(source?.model ?? "");
  const [wireApi, setWireApi] = useState<"chat" | "responses">(source?.wireApi ?? "responses");
  const [contextWindow, setContextWindow] = useState(
    source?.contextWindow ? String(source.contextWindow) : "",
  );
  const [maxOutputTokens, setMaxOutputTokens] = useState(
    source?.maxOutputTokens ? String(source.maxOutputTokens) : "",
  );
  const [temperature, setTemperature] = useState(
    source?.temperature !== undefined ? String(source.temperature) : "",
  );
  const [topP, setTopP] = useState(source?.topP !== undefined ? String(source.topP) : "");
  const [resetKey, setResetKey] = useState(0);
  const hasApiKey = source?.hasApiKey ?? false;
  const saving = savingModelSourceId !== null;
  const existing = providerId !== undefined;

  useEffect(() => {
    if (!providerId) return;
    setProviderKey(providerId);
    setName(configuredName);
    setBaseUrl(source?.baseUrl ?? "");
    setEnvKey(source?.envKey ?? "");
    setEnvironmentKeyEdited(false);
    setApiKey("");
    setClearApiKey(false);
    setModel(source?.model ?? "");
    setWireApi(source?.wireApi ?? "responses");
    setContextWindow(source?.contextWindow ? String(source.contextWindow) : "");
    setMaxOutputTokens(source?.maxOutputTokens ? String(source.maxOutputTokens) : "");
    setTemperature(source?.temperature !== undefined ? String(source.temperature) : "");
    setTopP(source?.topP !== undefined ? String(source.topP) : "");
    setResetKey((value) => value + 1);
  }, [
    providerId,
    configuredName,
    source?.baseUrl,
    source?.contextWindow,
    source?.envKey,
    source?.hasApiKey,
    source?.maxOutputTokens,
    source?.temperature,
    source?.topP,
    source?.model,
    source?.wireApi,
  ]);

  // eslint-disable-next-line complexity -- Keep source validation in the submit operation.
  const save = useCallback(async () => {
    const normalizedId = providerKey.trim().toLowerCase();
    const normalizedName = name.trim();
    if (!/^api-[a-z0-9-]{1,54}$/.test(normalizedId)) {
      return t("settings.providers.modelSource.invalidProviderId");
    }
    if (!normalizedName) return t("settings.providers.modelSource.nameRequired");
    let parsedUrl: URL;
    try {
      parsedUrl = new URL(baseUrl.trim());
    } catch {
      return t("settings.providers.modelSource.invalidBaseUrl");
    }
    if (parsedUrl.protocol !== "https:" && parsedUrl.protocol !== "http:") {
      return t("settings.providers.modelSource.invalidBaseUrl");
    }
    const parseOptionalNumber = (value: string) => {
      if (!value.trim()) return undefined;
      const parsed = Number.parseInt(value.trim(), 10);
      return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : null;
    };
    const parsedContextWindow = parseOptionalNumber(contextWindow);
    const parsedMaxOutputTokens = parseOptionalNumber(maxOutputTokens);
    if (parsedContextWindow === null || parsedMaxOutputTokens === null) {
      return t("settings.providers.modelSource.positiveIntegerRequired");
    }
    const parseOptionalDecimal = (value: string) => {
      if (!value.trim()) return undefined;
      const parsed = Number(value.trim());
      return Number.isFinite(parsed) ? parsed : null;
    };
    const parsedTemperature = parseOptionalDecimal(temperature);
    const parsedTopP = parseOptionalDecimal(topP);
    if (
      parsedTemperature === null ||
      (parsedTemperature !== undefined && (parsedTemperature < 0 || parsedTemperature > 2)) ||
      parsedTopP === null ||
      (parsedTopP !== undefined && (parsedTopP < 0 || parsedTopP > 1))
    ) {
      return t("settings.providers.modelSource.samplingRangeRequired");
    }

    const input: AgentCoreOpenAiModelSourceInput = {
      providerId: normalizedId,
      name: normalizedName,
      baseUrl: parsedUrl.toString().replace(/\/$/, ""),
      envKey: envKey.trim(),
      wireApi,
      ...(model.trim() ? { model: model.trim() } : {}),
      ...(parsedContextWindow ? { contextWindow: parsedContextWindow } : {}),
      ...(parsedMaxOutputTokens ? { maxOutputTokens: parsedMaxOutputTokens } : {}),
      ...(parsedTemperature !== undefined ? { temperature: parsedTemperature } : {}),
      ...(parsedTopP !== undefined ? { topP: parsedTopP } : {}),
      ...(apiKey.trim() ? { apiKey: apiKey.trim() } : {}),
      ...(clearApiKey ? { clearApiKey: true } : {}),
    };
    if (!/^[A-Z_][A-Z0-9_]*$/.test(input.envKey)) {
      return t("settings.providers.modelSource.invalidEnvironmentName");
    }
    const saved = await saveModelSource(input);
    if (saved) onSaved?.(normalizedId);
    return saved ? null : t("settings.providers.modelSource.saveFailed");
  }, [
    apiKey,
    baseUrl,
    clearApiKey,
    contextWindow,
    envKey,
    maxOutputTokens,
    model,
    name,
    onSaved,
    providerKey,
    saveModelSource,
    temperature,
    topP,
    t,
    wireApi,
  ]);

  const [validationError, setValidationError] = useState<string | null>(null);
  const handleSave = useCallback(async () => {
    // The hook reports transport errors; validation messages stay beside the form.
    setValidationError(await save());
  }, [save]);
  const handleProviderKeyChange = useCallback(
    (value: string) => {
      setProviderKey(value);
      if (!environmentKeyEdited) setEnvKey(makeEnvironmentKey(value));
    },
    [environmentKeyEdited],
  );
  const handleEnvironmentKeyChange = useCallback((value: string) => {
    setEnvKey(value);
    setEnvironmentKeyEdited(true);
  }, []);
  const handleApiKeyChange = useCallback((value: string) => {
    setApiKey(value);
    if (value.trim()) setClearApiKey(false);
  }, []);
  const clearCurrentApiKey = useCallback(() => {
    setApiKey("");
    setClearApiKey(true);
  }, []);
  let apiKeyHint = t("settings.providers.modelSource.apiKeyHint");
  if (hasApiKey) apiKeyHint = t("settings.providers.modelSource.apiKeyConfigured");
  if (clearApiKey) apiKeyHint = t("settings.providers.modelSource.apiKeyWillBeCleared");
  const sourceOptions = useMemo(
    () => [
      { value: "responses" as const, label: t("settings.providers.modelSource.responses") },
      { value: "chat" as const, label: t("settings.providers.modelSource.chatCompletions") },
    ],
    [t],
  );

  return (
    <View style={settingsStyles.section} testID="model-source-editor">
      <SettingsSection
        title={
          existing
            ? t("settings.providers.modelSource.settingsTitle")
            : t("settings.providers.modelSource.newTitle")
        }
        info={t("settings.providers.modelSource.apiInfo")}
      >
        <SettingsCard>
          {!existing ? (
            <SettingsInput
              key={`providerKey-${resetKey}`}
              label={t("settings.providers.modelSource.providerId")}
              hint={t("settings.providers.modelSource.providerIdHint")}
              initialValue={providerKey}
              onChangeText={handleProviderKeyChange}
              placeholder="api-deepseek"
              testID="model-source-provider-id"
            />
          ) : null}
          <SettingsInput
            key={`name-${resetKey}`}
            label={t("settings.providers.modelSource.name")}
            initialValue={name}
            onChangeText={setName}
            testID="model-source-name"
          />
          <SettingsInput
            key={`baseUrl-${resetKey}`}
            label={t("settings.providers.modelSource.baseUrl")}
            initialValue={baseUrl}
            onChangeText={setBaseUrl}
            placeholder="https://api.example.com/v1"
            testID="model-source-base-url"
          />
          <SettingsInput
            key={`envKey-${resetKey}`}
            label={t("settings.providers.modelSource.environmentName")}
            initialValue={envKey}
            onChangeText={handleEnvironmentKeyChange}
            testID="model-source-env-key"
          />
          <SettingsInput
            key={`apiKey-${resetKey}`}
            label={t("settings.providers.modelSource.apiKey")}
            hint={apiKeyHint}
            initialValue={apiKey}
            onChangeText={handleApiKeyChange}
            placeholder={hasApiKey ? t("settings.providers.modelSource.keepApiKey") : "sk-…"}
            secureTextEntry
            testID="model-source-api-key"
          />
          {hasApiKey ? (
            <SettingsRow label={t("settings.providers.modelSource.clearApiKey")}>
              <Button
                variant="outline"
                onPress={clearCurrentApiKey}
                disabled={saving}
                testID="model-source-clear-api-key"
              >
                {t("settings.providers.modelSource.clear")}
              </Button>
            </SettingsRow>
          ) : null}
          <SettingsInput
            key={`model-${resetKey}`}
            label={t("settings.providers.modelSource.defaultModel")}
            hint={t("settings.providers.modelSource.defaultModelHint")}
            initialValue={model}
            onChangeText={setModel}
            placeholder="gpt-4.1"
            testID="model-source-model"
          />
          <SettingsSelect<"chat" | "responses">
            label={t("settings.providers.modelSource.wireApi")}
            value={wireApi}
            options={sourceOptions}
            onValueChange={setWireApi}
            testID="model-source-wire-api"
          />
          <SettingsInput
            key={`contextWindow-${resetKey}`}
            label={t("settings.providers.modelSource.contextWindow")}
            initialValue={contextWindow}
            onChangeText={setContextWindow}
            placeholder="128000"
            testID="model-source-context-window"
          />
          <SettingsInput
            key={`maxOutputTokens-${resetKey}`}
            label={t("settings.providers.modelSource.maxOutputTokens")}
            initialValue={maxOutputTokens}
            onChangeText={setMaxOutputTokens}
            placeholder="16384"
            testID="model-source-max-output-tokens"
          />
          <SettingsInput
            key={`temperature-${resetKey}`}
            label={t("settings.providers.modelSource.temperature")}
            hint={t("settings.providers.modelSource.temperatureHint")}
            initialValue={temperature}
            onChangeText={setTemperature}
            placeholder="0.6"
            testID="model-source-temperature"
          />
          <SettingsInput
            key={`topP-${resetKey}`}
            label={t("settings.providers.modelSource.topP")}
            hint={t("settings.providers.modelSource.topPHint")}
            initialValue={topP}
            onChangeText={setTopP}
            placeholder="0.9"
            testID="model-source-top-p"
          />
        </SettingsCard>
      </SettingsSection>
      {validationError ? (
        <SettingsRow
          label={t("settings.providers.modelSource.validationError")}
          error={validationError}
        />
      ) : null}
      <View style={styles.actions}>
        {onCancel ? (
          <Button variant="ghost" onPress={onCancel} disabled={saving}>
            {t("settings.providers.modelSource.cancel")}
          </Button>
        ) : null}
        <Button
          variant="outline"
          onPress={handleSave}
          loading={saving}
          disabled={saving}
          testID="model-source-save"
        >
          {t("settings.providers.modelSource.save")}
        </Button>
      </View>
    </View>
  );
}

const styles = {
  actions: {
    flexDirection: "row" as const,
    justifyContent: "flex-end" as const,
    gap: 8,
    marginTop: 12,
    marginBottom: 24,
  },
};
