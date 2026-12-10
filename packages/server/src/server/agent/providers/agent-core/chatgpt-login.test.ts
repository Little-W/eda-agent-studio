import { once } from "node:events";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { AgentCoreAppServerRpcError } from "./app-server-transport.js";
import { ChatGptLoginService } from "./chatgpt-login.js";

const loginId = "6d446865-ec2d-443f-898b-24cf93500c92";
const unknownId = "49fe3baf-996e-4f12-9ef4-147937ff118b";
const authUrl =
  "https://auth.openai.com/oauth/authorize?redirect_uri=http%3A%2F%2F127.0.0.1%3A1455%2Fauth%2Fcallback&state=fixture";
const browser = { type: "chatgpt", loginId, authUrl, accessToken: "must-not-leak" };
const device = {
  type: "chatgptDeviceCode",
  loginId,
  verificationUrl: "https://auth.openai.com/codex/device",
  userCode: "TEST-CODE",
};
const startBrowser = { action: "start", method: "browser" } as const;
const startDevice = { action: "start", method: "device" } as const;
const account = { action: "account" } as const;
const status = { action: "status", loginId } as const;
const cancel = { action: "cancel", loginId } as const;
const services: ChatGptLoginService[] = [];
let coreHome: string;

beforeEach(async () => {
  coreHome = await mkdtemp(join(tmpdir(), "paseo-chatgpt-login-"));
  vi.stubEnv("EDA_AGENT_CORE_HOME", coreHome);
  vi.stubEnv("CODEX_APP_SERVER_LOGIN_ISSUER", undefined);
});

afterEach(async () => {
  await Promise.all(services.splice(0).map((service) => service.dispose()));
  vi.useRealTimers();
  vi.unstubAllEnvs();
  await rm(coreHome, { recursive: true, force: true });
});

function fakeCore() {
  let notification: ((method: string, value: unknown) => void) | undefined;
  let closeWithError: ((error: Error) => void) | undefined;
  const request =
    vi.fn<(method: string, params?: unknown, timeoutMs?: number) => Promise<unknown>>();
  const dispose = vi.fn(async () => {});
  return {
    request,
    dispose,
    setNotificationHandler(callback: typeof notification) {
      notification = callback;
    },
    setUnexpectedTerminationHandler(callback: typeof closeWithError) {
      closeWithError = callback;
    },
    complete(value: unknown) {
      notification?.("account/login/completed", value);
    },
    exit() {
      closeWithError?.(new Error("raw provider token and logs"));
    },
  };
}

function serviceFor(...clients: ReturnType<typeof fakeCore>[]) {
  const connect = vi.fn(async () => {
    const client = clients.shift();
    if (!client) throw new Error("Unexpected Core connection.");
    return client;
  });
  const service = new ChatGptLoginService({ connect });
  services.push(service);
  return { service, connect };
}

test("reads the actual ChatGPT account without refreshing credentials or keeping Core alive", async () => {
  const signedOut = fakeCore();
  signedOut.request.mockResolvedValueOnce({ account: { type: "apiKey", apiKey: "hidden" } });
  const signedIn = fakeCore();
  signedIn.request.mockResolvedValueOnce({
    account: { type: "chatgpt", email: "test@example.org", planType: "pro", accessToken: "hidden" },
    userId: "provider-private",
  });
  const { service } = serviceFor(signedOut, signedIn);
  await expect(service.handle(account)).resolves.toEqual({ status: "signed_out" });
  await expect(service.handle(account)).resolves.toEqual({
    status: "signed_in",
    email: "test@example.org",
    plan: "pro",
  });
  expect(signedIn.request).toHaveBeenCalledWith(
    "account/read",
    { refreshToken: false },
    expect.any(Number),
  );
  expect(signedIn.dispose).toHaveBeenCalledOnce();
  expect(signedOut.dispose).toHaveBeenCalledOnce();
});

test("returns the active browser login to the same session and rejects competing starts", async () => {
  const core = fakeCore();
  const response = Promise.withResolvers<unknown>();
  core.request.mockReturnValueOnce(response.promise);
  const { service, connect } = serviceFor(core);
  const first = service.handle(startBrowser);
  const repeated = service.handle(startBrowser);
  const pending = service.handle(account);
  await expect(service.handle(startDevice)).rejects.toThrow("before changing login methods");
  const other = serviceFor();
  await expect(other.service.handle(startBrowser)).rejects.toThrow("already active on this host");
  await expect(other.service.handle(status)).rejects.toThrow("not found in the current session");
  response.resolve(browser);
  for (const reply of await Promise.all([first, repeated, pending]))
    expect(reply).toEqual({ status: "pending", loginId, authUrl });
  expect(connect).toHaveBeenCalledOnce();
  expect(core.request.mock.calls).toEqual([
    [
      "account/login/start",
      { type: "chatgpt", appBrand: "chatgpt", useHostedLoginSuccessPage: true },
      expect.any(Number),
    ],
  ]);
  core.complete({ loginId: unknownId, success: true });
  await expect(service.handle(status)).resolves.toMatchObject({ status: "pending" });
  core.complete({ loginId, success: true, accessToken: "must-not-leak" });
  await expect(service.handle(status)).resolves.toEqual({ status: "succeeded", loginId });
  await vi.waitFor(() => expect(core.dispose).toHaveBeenCalledOnce());
});

test("uses the browser request without branding only when Core rejects the parameters", async () => {
  const core = fakeCore();
  core.request.mockRejectedValueOnce(new AgentCoreAppServerRpcError("legacy", -32602, null));
  core.request.mockResolvedValueOnce(browser);
  const { service } = serviceFor(core);
  await expect(service.handle(startBrowser)).resolves.toMatchObject({ status: "pending" });
  expect(core.request).toHaveBeenNthCalledWith(
    2,
    "account/login/start",
    { type: "chatgpt" },
    expect.any(Number),
  );
});

test("handles completion before the device code response and does not expose the spent code", async () => {
  const core = fakeCore();
  core.request.mockImplementationOnce(async () => {
    core.complete({ loginId, success: true });
    return device;
  });
  const { service } = serviceFor(core);
  await expect(service.handle(startDevice)).resolves.toEqual({ loginId, status: "succeeded" });
  expect(core.request).toHaveBeenCalledWith(
    "account/login/start",
    { type: "chatgptDeviceCode" },
    expect.any(Number),
  );
});

test("cancels a device login even if the cancellation notification arrives before the RPC response", async () => {
  const core = fakeCore();
  core.request.mockResolvedValueOnce(device).mockImplementationOnce(async () => {
    core.complete({ loginId, success: false, error: "raw cancellation" });
    return { status: "canceled" };
  });
  const { service } = serviceFor(core);
  await expect(service.handle(startDevice)).resolves.toEqual({
    status: "pending",
    loginId,
    authUrl: device.verificationUrl,
    userCode: device.userCode,
  });
  await expect(service.handle(cancel)).resolves.toEqual({ status: "cancelled", loginId });
  await expect(service.handle(cancel)).resolves.toEqual({ status: "cancelled", loginId });
  expect(core.request).toHaveBeenCalledTimes(2);
  expect(core.request).toHaveBeenLastCalledWith(
    "account/login/cancel",
    { loginId },
    expect.any(Number),
  );
  await vi.waitFor(() => expect(core.dispose).toHaveBeenCalledOnce());
});

test("preserves success if authorization completes while cancellation is in flight", async () => {
  const core = fakeCore();
  core.request.mockResolvedValueOnce(browser).mockImplementationOnce(async () => {
    core.complete({ loginId, success: true });
    return { status: "notFound" };
  });
  const { service } = serviceFor(core);
  await service.handle(startBrowser);
  await expect(service.handle(cancel)).resolves.toEqual({ status: "succeeded", loginId });
});

test.each([
  ["https://auth.openai.com.example.org/oauth/authorize", "issuer"],
  [`${authUrl}&access_token=must-not-leak`, "credential"],
  [authUrl.replace("127.0.0.1", "example.org"), "callback"],
])("rejects an invalid browser URL (%s, %s)", async (badUrl) => {
  const core = fakeCore();
  core.request.mockResolvedValueOnce({ ...browser, authUrl: badUrl });
  const { service } = serviceFor(core);
  await expect(service.handle(startBrowser)).rejects.toThrow(
    /^Could not start ChatGPT authorization with Agent Core\.$/,
  );
  await vi.waitFor(() => expect(core.dispose).toHaveBeenCalledOnce());
});

test("sanitizes login failures and handles unexpected Core exit", async () => {
  const failed = fakeCore();
  failed.request.mockRejectedValueOnce(
    new AgentCoreAppServerRpcError("private log", -32603, { token: "private" }),
  );
  const running = fakeCore();
  running.request.mockResolvedValueOnce(browser);
  const { service } = serviceFor(failed, running);
  await expect(service.handle(startBrowser)).rejects.toThrow(
    /^Could not start ChatGPT authorization with Agent Core\.$/,
  );
  await expect(service.handle(startBrowser)).resolves.toMatchObject({ status: "pending" });
  running.exit();
  await expect(service.handle(status)).resolves.toEqual({
    status: "failed",
    loginId,
    error: "Agent Core exited during ChatGPT authorization.",
  });
  await vi.waitFor(() => expect(running.dispose).toHaveBeenCalledOnce());
});

test("drops provider details from asynchronous failures and failed account reads", async () => {
  const login = fakeCore();
  login.request.mockResolvedValueOnce(browser);
  const accountReader = fakeCore();
  accountReader.request.mockRejectedValueOnce(new Error("private provider response"));
  const { service } = serviceFor(login, accountReader);
  await service.handle(startBrowser);
  login.complete({ loginId, success: false, error: "private provider response" });
  await expect(service.handle(status)).resolves.toEqual({
    status: "failed",
    loginId,
    error: "Agent Core did not complete ChatGPT authorization.",
  });
  await expect(service.handle(account)).rejects.toThrow(
    /^Could not read the ChatGPT account from Agent Core\.$/,
  );
  expect(accountReader.dispose).toHaveBeenCalledOnce();
});

test("closes a late Core connection when the owning session is disposed during startup", async () => {
  const connection = Promise.withResolvers<ReturnType<typeof fakeCore>>();
  const service = new ChatGptLoginService({ connect: () => connection.promise });
  services.push(service);
  const result = expect(service.handle(startBrowser)).rejects.toThrow(
    "Could not start ChatGPT authorization",
  );
  const disposed = service.dispose();
  const core = fakeCore();
  connection.resolve(core);
  await result;
  await disposed;
  expect(core.request).not.toHaveBeenCalled();
  expect(core.dispose).toHaveBeenCalledOnce();
});

test("cancels timed out authorization and releases Core", async () => {
  vi.useFakeTimers();
  const core = fakeCore();
  core.request.mockResolvedValueOnce(device).mockResolvedValueOnce({ status: "canceled" });
  const service = new ChatGptLoginService({ connect: async () => core, loginTimeoutMs: 5 });
  services.push(service);
  await service.handle(startDevice);
  await vi.advanceTimersByTimeAsync(5);
  await expect(service.handle(status)).resolves.toEqual({
    status: "failed",
    loginId,
    error: "ChatGPT authorization timed out.",
  });
  expect(core.request).toHaveBeenLastCalledWith(
    "account/login/cancel",
    { loginId },
    expect.any(Number),
  );
  expect(core.dispose).toHaveBeenCalledOnce();
});

test("disposing the session cancels its login and rejects new actions", async () => {
  const core = fakeCore();
  core.request.mockResolvedValueOnce(browser).mockResolvedValueOnce({ status: "canceled" });
  const { service } = serviceFor(core);
  await service.handle(startBrowser);
  await service.dispose();
  expect(core.request).toHaveBeenLastCalledWith(
    "account/login/cancel",
    { loginId },
    expect.any(Number),
  );
  expect(core.dispose).toHaveBeenCalledOnce();
  await expect(service.handle(account)).rejects.toThrow("service is closed");
});

test.runIf(process.env.CHATGPT_LOGIN_REAL_CORE === "1")(
  "reads and cancels browser and device authorization using a real Studio Core and local issuer",
  async () => {
    const issuer = createServer((request, response) => {
      if (request.url === "/oauth/token") {
        request.resume();
        const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");
        const claims = encode({
          email: "provider-oauth@example.test",
          "https://api.openai.com/auth": {
            chatgpt_account_id: "123e4567-e89b-42d3-a456-426614174000",
            chatgpt_plan_type: "team",
          },
        });
        response.setHeader("Content-Type", "application/json");
        response.end(
          JSON.stringify({
            id_token: `${encode({ alg: "none", typ: "JWT" })}.${claims}.c2ln`,
            access_token: "local-oauth-e2e-access",
            refresh_token: "local-oauth-e2e-refresh",
          }),
        );
      } else if (request.url?.split("?")[0]?.endsWith("/accounts/check")) {
        response.setHeader("Content-Type", "application/json");
        response.end(
          JSON.stringify({
            accounts: [
              {
                id: "123e4567-e89b-42d3-a456-426614174000",
                workspace_backend_origin: "https://chatgpt.com",
                account_routing_override: "NO_CONSTRAINT",
              },
            ],
          }),
        );
      } else if (request.url === "/backend-api/wham/config/bundle") {
        response.setHeader("Content-Type", "application/json");
        response.end("{}");
      } else if (request.url === "/backend-api/wham/settings/user") {
        response.setHeader("Content-Type", "application/json");
        response.end(JSON.stringify({ commit_attribution_enabled: false }));
      } else if (request.url === "/api/accounts/deviceauth/usercode") {
        request.resume();
        response.setHeader("Content-Type", "application/json");
        response.end(
          JSON.stringify({ device_auth_id: "test-device", user_code: "TEST-CODE", interval: "5" }),
        );
      } else {
        response.writeHead(404).end();
      }
    });
    issuer.listen(0, "127.0.0.1");
    await once(issuer, "listening");
    const address = issuer.address();
    if (!address || typeof address === "string") throw new Error("Expected a TCP address.");
    const origin = `http://127.0.0.1:${address.port}`;
    vi.stubEnv("CODEX_APP_SERVER_LOGIN_ISSUER", origin);
    vi.stubEnv("OPENAI_API_KEY", "");
    vi.stubEnv("CODEX_API_KEY", "");
    vi.stubEnv("CODEX_ACCESS_TOKEN", "");
    await writeFile(
      join(coreHome, "config.toml"),
      `cli_auth_credentials_store = "file"\nopenai_base_url = "${origin}/backend-api/codex"\nchatgpt_base_url = "${origin}/backend-api/"\n`,
    );
    const service = new ChatGptLoginService();
    try {
      await expect(service.handle(account)).resolves.toEqual({ status: "signed_out" });
      const success = await service.handle(startBrowser);
      const authorization = new URL(success.authUrl!);
      const callback = new URL(authorization.searchParams.get("redirect_uri")!);
      callback.searchParams.set("state", authorization.searchParams.get("state")!);
      callback.searchParams.set("code", "local-test-code");
      const result = await fetch(callback, { redirect: "manual" });
      expect(result.status).toBeGreaterThanOrEqual(200);
      expect(result.status).toBeLessThan(400);
      await expect
        .poll(async () => service.handle({ action: "status", loginId: success.loginId! }), {
          timeout: 15_000,
        })
        .toMatchObject({ status: "succeeded" });
      await expect(service.handle(account)).resolves.toMatchObject({
        status: "signed_in",
        email: "provider-oauth@example.test",
      });
      const browserState = await service.handle(startBrowser);
      const url = new URL(browserState.authUrl!);
      expect(`${url.origin}${url.pathname}`).toBe(`${origin}/oauth/authorize`);
      expect(url.searchParams.get("redirect_uri")).toMatch(
        /^http:\/\/127\.0\.0\.1:\d+\/auth\/callback$/,
      );
      await expect(service.handle(account)).resolves.toEqual(browserState);
      await expect(
        service.handle({ action: "cancel", loginId: browserState.loginId! }),
      ).resolves.toMatchObject({ status: "cancelled" });
      const deviceState = await service.handle(startDevice);
      expect(deviceState).toMatchObject({
        status: "pending",
        authUrl: `${origin}/codex/device`,
        userCode: "TEST-CODE",
      });
      await expect(
        service.handle({ action: "cancel", loginId: deviceState.loginId! }),
      ).resolves.toMatchObject({ status: "cancelled" });
      await expect(service.handle(account)).resolves.toMatchObject({
        status: "signed_in",
        email: "provider-oauth@example.test",
      });
    } finally {
      await service.dispose();
      await new Promise<void>((resolve) => issuer.close(() => resolve()));
    }
  },
  30_000,
);
