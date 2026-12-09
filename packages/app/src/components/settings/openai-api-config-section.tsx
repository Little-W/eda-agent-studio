import { useState } from "react";
import { Pressable, Text, TextInput, View } from "react-native";

export interface OpenAiProviderProfileView {
  id: string;
  name: string;
  baseUrl: string;
  envKey?: string;
  hasApiKey: boolean;
  maskedApiKey?: string;
  model?: string;
  wireApi: "chat" | "responses";
  contextWindow?: number;
  maxOutputTokens?: number;
}

export interface OpenAiApiConfigSectionProps {
  configPath?: string;
  activeProvider: string | null;
  activeModel: string | null;
  providers: OpenAiProviderProfileView[];
  busy?: boolean;
  onSave: (input: {
    id: string;
    name?: string;
    baseUrl: string;
    envKey?: string;
    apiKey?: string;
    model?: string;
    wireApi: "chat" | "responses";
    contextWindow?: number;
    maxOutputTokens?: number;
    setAsActive?: boolean;
  }) => Promise<void>;
  onDelete: (id: string) => Promise<void>;
}

export function OpenAiApiConfigSection({
  configPath,
  activeProvider,
  activeModel,
  providers,
  busy = false,
  onSave,
  onDelete,
}: OpenAiApiConfigSectionProps) {
  const [id, setId] = useState("custom_openai");
  const [name, setName] = useState("Custom OpenAI API");
  const [baseUrl, setBaseUrl] = useState("https://api.openai.com/v1");
  const [envKey, setEnvKey] = useState("OPENAI_API_KEY");
  const [apiKey, setApiKey] = useState("");
  const [model, setModel] = useState("gpt-4.1");
  const [wireApi, setWireApi] = useState<"chat" | "responses">("chat");
  const [contextWindow, setContextWindow] = useState("128000");
  const [maxOutputTokens, setMaxOutputTokens] = useState("16384");
  const [statusMessage, setStatusMessage] = useState("");

  function loadProfile(profile: OpenAiProviderProfileView) {
    setId(profile.id);
    setName(profile.name);
    setBaseUrl(profile.baseUrl);
    setEnvKey(profile.envKey ?? "");
    setApiKey("");
    setModel(profile.model ?? "");
    setWireApi(profile.wireApi);
    setContextWindow(profile.contextWindow ? String(profile.contextWindow) : "");
    setMaxOutputTokens(profile.maxOutputTokens ? String(profile.maxOutputTokens) : "");
    setStatusMessage("");
  }

  async function handleSave(setAsActive: boolean) {
    setStatusMessage("");
    try {
      await onSave({
        id: id.trim(),
        name: name.trim() || undefined,
        baseUrl: baseUrl.trim(),
        envKey: envKey.trim() || undefined,
        apiKey: apiKey.trim() || undefined,
        model: model.trim() || undefined,
        wireApi,
        contextWindow: contextWindow.trim() ? Number.parseInt(contextWindow.trim(), 10) : undefined,
        maxOutputTokens: maxOutputTokens.trim()
          ? Number.parseInt(maxOutputTokens.trim(), 10)
          : undefined,
        setAsActive,
      });
      setApiKey("");
      setStatusMessage(
        setAsActive
          ? `Saved and activated provider '${id.trim()}' in ~/.eda-agent-studio/agent_core/config.toml`
          : `Saved provider '${id.trim()}' in ~/.eda-agent-studio/agent_core/config.toml`,
      );
    } catch (error) {
      setStatusMessage(error instanceof Error ? error.message : String(error));
    }
  }

  return (
    <View style={{ gap: 10, padding: 12 }}>
      <Text style={{ fontSize: 16, fontWeight: "600" }}>
        EDA Agent Core OpenAI-Compatible API Source
      </Text>
      <Text style={{ fontSize: 12, opacity: 0.75 }}>
        Config file: {configPath ?? "~/.eda-agent-studio/agent_core/config.toml"} · Active provider:{" "}
        {activeProvider ?? "default (openai)"}
        {activeModel ? ` · Model: ${activeModel}` : ""}
      </Text>

      {providers.length > 0 ? (
        <View style={{ gap: 6 }}>
          {providers.map((profile) => (
            <View
              key={profile.id}
              style={{
                flexDirection: "row",
                flexWrap: "wrap",
                alignItems: "center",
                justifyContent: "space-between",
                padding: 8,
                borderWidth: 1,
                borderRadius: 6,
                gap: 8,
              }}
            >
              <View style={{ flex: 1 }}>
                <Text style={{ fontWeight: "600" }}>
                  {profile.name} ({profile.id})
                  {activeProvider === profile.id ? " [ACTIVE]" : ""}
                </Text>
                <Text style={{ fontSize: 12, opacity: 0.8 }}>
                  {profile.baseUrl} · wire_api={profile.wireApi}
                  {profile.model ? ` · model=${profile.model}` : ""}
                  {profile.maskedApiKey ? ` · key=${profile.maskedApiKey}` : ""}
                </Text>
              </View>
              <View style={{ flexDirection: "row", gap: 6 }}>
                <Pressable
                  disabled={busy}
                  onPress={() => loadProfile(profile)}
                  style={{ padding: 6, borderWidth: 1, borderRadius: 4 }}
                >
                  <Text>Edit</Text>
                </Pressable>
                <Pressable
                  disabled={busy}
                  onPress={() => void onDelete(profile.id)}
                  style={{ padding: 6, borderWidth: 1, borderRadius: 4 }}
                >
                  <Text>Delete</Text>
                </Pressable>
              </View>
            </View>
          ))}
        </View>
      ) : null}

      <TextInput
        placeholder="Provider ID (e.g. deepseek, ollama, corporate_llm)"
        value={id}
        onChangeText={setId}
        autoCapitalize="none"
        style={{ borderWidth: 1, padding: 8, borderRadius: 4 }}
      />
      <TextInput
        placeholder="Display Name"
        value={name}
        onChangeText={setName}
        style={{ borderWidth: 1, padding: 8, borderRadius: 4 }}
      />
      <TextInput
        placeholder="Base URL (e.g. https://api.deepseek.com/v1)"
        value={baseUrl}
        onChangeText={setBaseUrl}
        autoCapitalize="none"
        style={{ borderWidth: 1, padding: 8, borderRadius: 4 }}
      />
      <TextInput
        placeholder="Model ID (e.g. deepseek-reasoner, gpt-4.1)"
        value={model}
        onChangeText={setModel}
        autoCapitalize="none"
        style={{ borderWidth: 1, padding: 8, borderRadius: 4 }}
      />
      <TextInput
        placeholder="Env Key Name (e.g. DEEPSEEK_API_KEY)"
        value={envKey}
        onChangeText={setEnvKey}
        autoCapitalize="none"
        style={{ borderWidth: 1, padding: 8, borderRadius: 4 }}
      />
      <TextInput
        placeholder="API Key (optional, stored masked; leave blank to keep existing)"
        value={apiKey}
        onChangeText={setApiKey}
        secureTextEntry
        autoCapitalize="none"
        style={{ borderWidth: 1, padding: 8, borderRadius: 4 }}
      />
      <View style={{ flexDirection: "row", gap: 8 }}>
        {(["chat", "responses"] as const).map((mode) => (
          <Pressable
            key={mode}
            disabled={busy}
            onPress={() => setWireApi(mode)}
            style={{
              padding: 8,
              borderWidth: 1,
              borderRadius: 4,
              opacity: wireApi === mode ? 1 : 0.6,
            }}
          >
            <Text>{wireApi === mode ? `✓ wire_api = "${mode}"` : `wire_api = "${mode}"`}</Text>
          </Pressable>
        ))}
      </View>
      <View style={{ flexDirection: "row", gap: 8 }}>
        <TextInput
          placeholder="Context Window (e.g. 128000)"
          value={contextWindow}
          onChangeText={setContextWindow}
          style={{ flex: 1, borderWidth: 1, padding: 8, borderRadius: 4 }}
        />
        <TextInput
          placeholder="Max Output Tokens (e.g. 16384)"
          value={maxOutputTokens}
          onChangeText={setMaxOutputTokens}
          style={{ flex: 1, borderWidth: 1, padding: 8, borderRadius: 4 }}
        />
      </View>

      <View style={{ flexDirection: "row", gap: 8 }}>
        <Pressable
          disabled={busy}
          onPress={() => void handleSave(true)}
          style={{ padding: 10, borderWidth: 1, borderRadius: 4 }}
        >
          <Text>Save & Set Active</Text>
        </Pressable>
        <Pressable
          disabled={busy}
          onPress={() => void handleSave(false)}
          style={{ padding: 10, borderWidth: 1, borderRadius: 4 }}
        >
          <Text>Save Profile Only</Text>
        </Pressable>
      </View>

      {statusMessage ? <Text style={{ fontSize: 12 }}>{statusMessage}</Text> : null}
    </View>
  );
}
