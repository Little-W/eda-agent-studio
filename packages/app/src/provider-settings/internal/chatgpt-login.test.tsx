// @vitest-environment jsdom
import React, { type ReactNode } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ChatGptLogin } from "./chatgpt-login";

const mocks = vi.hoisted(() => ({
  login: vi.fn(),
  refresh: vi.fn(),
  open: vi.fn(),
  local: true,
}));

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));
vi.mock("@/runtime/host-runtime", () => ({
  useHostRuntimeClient: () => ({ chatGptLogin: mocks.login }),
  useHostRuntimeIsConnected: () => true,
}));
vi.mock("@/hooks/use-is-local-daemon", () => ({
  useIsLocalDaemon: () => mocks.local,
}));
vi.mock("@/hooks/use-providers-snapshot", () => ({
  useProvidersSnapshot: () => ({ refresh: mocks.refresh }),
}));
vi.mock("@/utils/open-external-url", () => ({ openExternalUrl: mocks.open }));
vi.mock("@/components/settings", () => ({
  SettingsRow: ({
    label,
    hint,
    error,
    testID,
    children,
  }: {
    label: string;
    hint?: string;
    error?: string;
    testID?: string;
    children?: ReactNode;
  }) => (
    <div data-testid={testID}>
      {label} {hint} {error} {children}
    </div>
  ),
}));
vi.mock("@/components/ui/button", () => ({
  Button: ({
    children,
    onPress,
    disabled,
    testID,
  }: {
    children: ReactNode;
    onPress: () => void;
    disabled?: boolean;
    testID?: string;
  }) => (
    <button type="button" data-testid={testID} onClick={onPress} disabled={disabled}>
      {children}
    </button>
  ),
}));

function mount() {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={queryClient}>
      <ChatGptLogin serverId="host-1" />
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  mocks.login.mockReset();
  mocks.refresh.mockReset().mockResolvedValue(undefined);
  mocks.open.mockReset().mockResolvedValue(undefined);
  mocks.local = true;
});

afterEach(cleanup);

describe("ChatGPT login", () => {
  it("opens local browser authorization and refreshes models after completion", async () => {
    let completed = false;
    mocks.login.mockImplementation(async ({ action }: { action: string }) => {
      if (action === "account")
        return completed
          ? { status: "signed_in", email: "test@example.invalid", plan: "plus" }
          : { status: "signed_out" };
      if (action === "start")
        return {
          status: "pending",
          loginId: "login-1",
          authUrl: "https://auth.openai.com/oauth/authorize?state=test",
        };
      completed = true;
      return { status: "succeeded" };
    });
    mount();
    await waitFor(() =>
      expect(screen.getByTestId("chatgpt-login-status").textContent).toContain("loginSignedOut"),
    );
    fireEvent.click(screen.getByTestId("chatgpt-login-start"));
    await waitFor(() =>
      expect(mocks.login).toHaveBeenCalledWith({ action: "start", method: "browser" }),
    );
    await waitFor(() =>
      expect(mocks.open).toHaveBeenCalledWith("https://auth.openai.com/oauth/authorize?state=test"),
    );
    await waitFor(() => expect(mocks.refresh).toHaveBeenCalledWith(["agent_core"]), {
      timeout: 6000,
    });
    expect(screen.getByTestId("chatgpt-login-status").textContent).toContain("loginSignedInAs");
    expect(screen.getByTestId("chatgpt-login-status").textContent).toContain("plus");
    expect(mocks.login.mock.calls.filter(([input]) => input.action === "account")).toHaveLength(2);
  });

  it("reads the account and refreshes models when login completes during start", async () => {
    mocks.login
      .mockResolvedValueOnce({ status: "signed_out" })
      .mockResolvedValueOnce({ status: "succeeded" })
      .mockResolvedValue({ status: "signed_in", email: "early@example.invalid", plan: "pro" });
    mount();
    await waitFor(() =>
      expect(screen.getByTestId("chatgpt-login-status").textContent).toContain("loginSignedOut"),
    );
    fireEvent.click(screen.getByTestId("chatgpt-login-start"));
    await waitFor(() => expect(mocks.refresh).toHaveBeenCalledWith(["agent_core"]));
    await waitFor(() =>
      expect(screen.getByTestId("chatgpt-login-status").textContent).toContain("pro"),
    );
    expect(mocks.login.mock.calls.slice(0, 3).map(([input]) => input.action)).toEqual([
      "account",
      "start",
      "account",
    ]);
    expect(mocks.open).not.toHaveBeenCalled();
  });

  it("refreshes models when an expired login ID resolves to a signed-in account", async () => {
    mocks.login
      .mockResolvedValueOnce({ status: "pending", loginId: "old-login" })
      .mockRejectedValueOnce(new Error("Unknown login ID"))
      .mockResolvedValue({ status: "signed_in", email: "restored@example.invalid", plan: "pro" });
    mount();
    await waitFor(() => expect(screen.getByTestId("chatgpt-login-cancel")).toBeTruthy());
    await waitFor(() => expect(mocks.refresh).toHaveBeenCalledWith(["agent_core"]), {
      timeout: 6000,
    });
    await waitFor(() =>
      expect(screen.getByTestId("chatgpt-login-status").textContent).toContain("pro"),
    );
    expect(mocks.login.mock.calls.slice(0, 3).map(([input]) => input.action)).toEqual([
      "account",
      "status",
      "account",
    ]);
  });

  it("restores remote device authorization, reopens it, and cancels", async () => {
    mocks.local = false;
    mocks.login.mockImplementation(async ({ action }: { action: string }) => {
      if (action === "cancel") return { status: "cancelled" };
      return {
        status: "pending",
        loginId: "login-2",
        authUrl: "https://auth.openai.com/codex/device",
        userCode: "ABCD-EFGH",
      };
    });
    mount();
    await waitFor(() =>
      expect(screen.getByTestId("chatgpt-login-code").textContent).toContain("ABCD-EFGH"),
    );
    fireEvent.click(screen.getByTestId("chatgpt-login-open"));
    await waitFor(() =>
      expect(mocks.open).toHaveBeenCalledWith("https://auth.openai.com/codex/device"),
    );
    fireEvent.click(screen.getByTestId("chatgpt-login-cancel"));
    await waitFor(() =>
      expect(mocks.login).toHaveBeenCalledWith({ action: "cancel", loginId: "login-2" }),
    );
    await waitFor(() =>
      expect(screen.getByTestId("chatgpt-login-status").textContent).toContain("loginCancelled"),
    );
  });

  it("checks the account when a pending attempt is missing on a new daemon session", async () => {
    mocks.login.mockImplementation(async ({ action }: { action: string }) => {
      if (action === "status") throw new Error("Unknown login ID");
      if (action === "account" && mocks.login.mock.calls.length > 1)
        return { status: "signed_out" };
      return {
        status: "pending",
        loginId: "old-login",
        authUrl: "https://auth.openai.com/codex/device",
      };
    });
    mount();
    await waitFor(() => expect(screen.getByTestId("chatgpt-login-cancel")).toBeTruthy());
    await waitFor(() => expect(screen.getByTestId("chatgpt-login-start")).toBeTruthy(), {
      timeout: 6000,
    });
    expect(screen.getByTestId("chatgpt-login-status").textContent).toContain("loginSignedOut");
  });

  it("accepts a local test issuer only for the local host", async () => {
    mocks.login.mockImplementation(async ({ action }: { action: string }) =>
      action === "account"
        ? { status: "signed_out" }
        : {
            status: "pending",
            loginId: "test-login",
            authUrl: "http://127.0.0.1:1821/oauth/authorize?state=x",
          },
    );
    mount();
    await waitFor(() =>
      expect(screen.getByTestId("chatgpt-login-status").textContent).toContain("loginSignedOut"),
    );
    fireEvent.click(screen.getByTestId("chatgpt-login-start"));
    await waitFor(() =>
      expect(mocks.open).toHaveBeenCalledWith("http://127.0.0.1:1821/oauth/authorize?state=x"),
    );
  });

  it("starts device login for a remote host and rejects untrusted authorization links", async () => {
    mocks.local = false;
    mocks.login.mockImplementation(async ({ action }: { action: string }) =>
      action === "account"
        ? { status: "signed_out" }
        : {
            status: "pending",
            loginId: "login-3",
            authUrl: "https://auth.openai.com.evil.invalid/codex/device",
            userCode: "SAFE-CODE",
          },
    );
    mount();
    await waitFor(() =>
      expect((screen.getByTestId("chatgpt-login-start") as HTMLButtonElement).disabled).toBe(false),
    );
    await waitFor(() =>
      expect(screen.getByTestId("chatgpt-login-status").textContent).toContain("loginSignedOut"),
    );
    fireEvent.click(screen.getByTestId("chatgpt-login-start"));
    await waitFor(() =>
      expect(mocks.login).toHaveBeenCalledWith({ action: "start", method: "device" }),
    );
    await waitFor(() =>
      expect((screen.getByTestId("chatgpt-login-open") as HTMLButtonElement).disabled).toBe(true),
    );
    expect(mocks.open).not.toHaveBeenCalled();
    expect(screen.getByTestId("chatgpt-login-status").textContent).toContain("loginError");
  });
});
