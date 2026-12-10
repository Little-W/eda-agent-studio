import { useCallback, useMemo, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useFetchQuery } from "@/data/query";
import { useTranslation } from "react-i18next";
import type { ChatGptLoginState } from "@getpaseo/protocol/messages";
import { SettingsRow } from "@/components/settings";
import { Button } from "@/components/ui/button";
import { useIsLocalDaemon } from "@/hooks/use-is-local-daemon";
import { useProvidersSnapshot } from "@/hooks/use-providers-snapshot";
import { useHostRuntimeClient, useHostRuntimeIsConnected } from "@/runtime/host-runtime";
import { openExternalUrl } from "@/utils/open-external-url";

function trustedAuthUrl(value: string | undefined, local: boolean): string | null {
  if (!value) return null;
  try {
    const url = new URL(value);
    const openAi = url.protocol === "https:" && url.hostname === "auth.openai.com" && !url.port;
    const loopback =
      local &&
      url.protocol === "http:" &&
      ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname);
    if ((!openAi && !loopback) || url.username || url.password || url.hash) return null;
    if (url.pathname !== "/oauth/authorize" && url.pathname !== "/codex/device") return null;
    return url.href;
  } catch {
    return null;
  }
}

export function ChatGptLogin({ serverId }: { serverId: string }) {
  const client = useHostRuntimeClient(serverId);
  const connected = useHostRuntimeIsConnected(serverId);
  const local = useIsLocalDaemon(serverId);
  const { refresh } = useProvidersSnapshot(serverId);
  const queryClient = useQueryClient();
  const queryKey = useMemo(() => ["chatgpt-login", serverId] as const, [serverId]);
  const [busy, setBusy] = useState(false);
  const [operationError, setOperationError] = useState(false);

  const query = useFetchQuery({
    dataShape: "value",
    staleTimeMs: 2000,
    queryKey,
    enabled: Boolean(client && connected && !busy),
    queryFn: async () => {
      if (!client) throw new Error("Host unavailable");
      const previous = queryClient.getQueryData<ChatGptLoginState>(queryKey);
      if (previous?.status === "pending" && previous.loginId) {
        let next: ChatGptLoginState;
        try {
          next = await client.chatGptLogin({ action: "status", loginId: previous.loginId });
        } catch {
          const account = await client.chatGptLogin({ action: "account" });
          if (account.status === "signed_in") await refresh(["agent_core"]);
          return account;
        }
        if (next.status === "succeeded") {
          const account = await client.chatGptLogin({ action: "account" });
          await refresh(["agent_core"]);
          return account;
        }
        return next.status === "pending" ? { ...previous, ...next } : next;
      }
      const account = await client.chatGptLogin({ action: "account" });
      if (previous?.status === "succeeded") await refresh(["agent_core"]);
      return account;
    },
    gcTime: Infinity,
    retry: false,
    refetchInterval: (current) => (current.state.data?.status === "pending" ? 2000 : false),
    refetchOnMount: "always",
    refetchOnWindowFocus: true,
    refetchOnReconnect: true,
  });
  const state = query.data;
  const loginId = state?.loginId;
  const pending = state?.status === "pending";
  const url = trustedAuthUrl(state?.authUrl, local);

  const start = useCallback(async () => {
    if (!client || busy) return;
    setBusy(true);
    setOperationError(false);
    await queryClient.cancelQueries({ queryKey });
    try {
      const next = await client.chatGptLogin({
        action: "start",
        method: local ? "browser" : "device",
      });
      queryClient.setQueryData(queryKey, next);
      if (next.status === "succeeded") {
        const account = await client.chatGptLogin({ action: "account" });
        await refresh(["agent_core"]);
        queryClient.setQueryData(queryKey, account);
        return;
      }
      const nextUrl = trustedAuthUrl(next.authUrl, local);
      if (nextUrl) await openExternalUrl(nextUrl);
      else if (next.authUrl) setOperationError(true);
    } catch {
      setOperationError(true);
    } finally {
      setBusy(false);
    }
  }, [client, busy, queryClient, queryKey, local, refresh]);

  const cancel = useCallback(async () => {
    if (!client || !loginId || busy) return;
    setBusy(true);
    setOperationError(false);
    await queryClient.cancelQueries({ queryKey });
    try {
      const next = await client.chatGptLogin({ action: "cancel", loginId });
      queryClient.setQueryData(queryKey, next);
    } catch {
      setOperationError(true);
    } finally {
      setBusy(false);
    }
  }, [client, loginId, busy, queryClient, queryKey]);

  const open = useCallback(() => {
    if (url) void openExternalUrl(url).catch(() => setOperationError(true));
  }, [url]);

  return (
    <ChatGptLoginControls
      state={state}
      checking={query.isPending}
      error={operationError || query.isError}
      pending={pending}
      urlAvailable={Boolean(url)}
      connected={Boolean(client && connected)}
      busy={busy}
      onStart={start}
      onCancel={cancel}
      onOpen={open}
    />
  );
}

function ChatGptLoginControls({
  state,
  checking,
  error,
  pending,
  urlAvailable,
  connected,
  busy,
  onStart,
  onCancel,
  onOpen,
}: {
  state: ChatGptLoginState | undefined;
  checking: boolean;
  error: boolean;
  pending: boolean;
  urlAvailable: boolean;
  connected: boolean;
  busy: boolean;
  onStart: () => void;
  onCancel: () => void;
  onOpen: () => void;
}) {
  const { t } = useTranslation();
  const loginId = state?.loginId;

  return (
    <>
      <ChatGptLoginStatus state={state} checking={checking} error={error} />
      {pending && state?.userCode ? (
        <SettingsRow
          label={t("settings.providers.modelSource.loginCode")}
          hint={state.userCode}
          testID="chatgpt-login-code"
        />
      ) : null}
      {pending ? (
        <>
          <SettingsRow label={t("settings.providers.modelSource.loginContinue")}>
            <Button
              variant="outline"
              onPress={onOpen}
              disabled={!urlAvailable || busy}
              testID="chatgpt-login-open"
            >
              {t("settings.providers.modelSource.loginOpen")}
            </Button>
          </SettingsRow>
          <SettingsRow label={t("settings.providers.modelSource.loginCancelLabel")}>
            <Button
              variant="outline"
              onPress={onCancel}
              disabled={!loginId || busy}
              testID="chatgpt-login-cancel"
            >
              {t("settings.providers.modelSource.loginCancel")}
            </Button>
          </SettingsRow>
        </>
      ) : (
        <SettingsRow label={t("settings.providers.modelSource.loginAction")}>
          <Button
            onPress={onStart}
            disabled={!connected || busy}
            loading={busy}
            testID="chatgpt-login-start"
          >
            {t("settings.providers.modelSource.loginStart")}
          </Button>
        </SettingsRow>
      )}
    </>
  );
}

function ChatGptLoginStatus({
  state,
  checking,
  error,
}: {
  state: ChatGptLoginState | undefined;
  checking: boolean;
  error: boolean;
}) {
  const { t } = useTranslation();
  let label = t("settings.providers.modelSource.loginSignedOut");
  if (state?.status === "pending") label = t("settings.providers.modelSource.loginPending");
  if (state?.status === "signed_in" || state?.status === "succeeded") {
    label = state.email
      ? t("settings.providers.modelSource.loginSignedInAs", { email: state.email })
      : t("settings.providers.modelSource.loginSignedIn");
    if (state.plan) label = `${label} · ${state.plan}`;
  }
  if (state?.status === "failed") label = t("settings.providers.modelSource.loginFailed");
  if (state?.status === "cancelled") label = t("settings.providers.modelSource.loginCancelled");
  if (checking && !state) label = t("settings.providers.modelSource.loginChecking");

  return (
    <SettingsRow
      label={t("settings.providers.modelSource.loginAccount")}
      hint={label}
      error={error ? t("settings.providers.modelSource.loginError") : undefined}
      testID="chatgpt-login-status"
    />
  );
}
