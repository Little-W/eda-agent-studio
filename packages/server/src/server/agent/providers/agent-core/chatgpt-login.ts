import type { ChildProcessWithoutNullStreams } from "node:child_process";
import type { ChatGptLoginInput, ChatGptLoginState } from "@getpaseo/protocol/messages";
import pino from "pino";
import { z } from "zod";
import { spawnProcess } from "../../../../utils/spawn.js";
import {
  buildAgentCoreAppServerEnv,
  resolveAgentCoreBinaryPath,
  resolveAgentCoreHomeDir,
} from "../agent-core-app-server-agent.js";
import { agentCoreAppServerStartup } from "./app-server-startup.js";
import { AgentCoreAppServerClient, AgentCoreAppServerRpcError } from "./app-server-transport.js";

const quietLogger = pino({ enabled: false });
const openAiIssuer = "https://auth.openai.com";
const issuerEnv = "CODEX_APP_SERVER_LOGIN_ISSUER";
const loginTimeoutMs = 15 * 60_000;
const startTimeoutMs = 30_000;
const accountTimeoutMs = 8_000;
const cancelTimeoutMs = 5_000;
const rememberedAttempts = 16;

// Core's credential store is shared by all daemon sessions using the same home.
const activeHomes = new Set<string>();
const loopbackHosts = new Set(["127.0.0.1", "[::1]", "localhost"]);
const credentialQueryNames = new Set([
  "access_token",
  "refresh_token",
  "id_token",
  "id_token_hint",
  "client_secret",
  "code",
  "code_verifier",
  "device_auth_id",
  "token",
]);

type LoginMethod = Extract<ChatGptLoginInput, { action: "start" }>["method"];
type LoginClient = Pick<
  AgentCoreAppServerClient,
  "request" | "dispose" | "setNotificationHandler" | "setUnexpectedTerminationHandler"
>;

interface ChatGptLoginOptions {
  connect?: (signal: AbortSignal) => Promise<LoginClient>;
  loginTimeoutMs?: number;
}

const accountResponse = z.object({
  account: z
    .object({
      type: z.string(),
      email: z.email().nullish(),
      planType: z
        .string()
        .regex(/^[a-zA-Z0-9_-]{1,64}$/)
        .nullish(),
    })
    .nullable(),
});
const browserResponse = z.object({
  type: z.literal("chatgpt"),
  loginId: z.uuid(),
  authUrl: z.string().max(8192),
});
const deviceResponse = z.object({
  type: z.literal("chatgptDeviceCode"),
  loginId: z.uuid(),
  verificationUrl: z.string().max(8192),
  userCode: z.string().regex(/^[a-zA-Z0-9-]{1,64}$/),
});
const completion = z.object({ loginId: z.uuid(), success: z.boolean() });
const cancelResponse = z.object({ status: z.enum(["canceled", "notFound"]) });

interface LoginAttempt {
  method: LoginMethod;
  controller: AbortController;
  connection: Promise<LoginClient>;
  start: Promise<ChatGptLoginState>;
  state?: ChatGptLoginState;
  result?: ChatGptLoginState;
  early: Map<string, boolean>;
  timer?: NodeJS.Timeout;
  cancellation?: Promise<ChatGptLoginState>;
  finished: boolean;
}

function issuerOrigin(configured: string | undefined) {
  if (!configured?.trim()) return openAiIssuer;
  const url = URL.parse(configured);
  if (
    !url ||
    url.username ||
    url.password ||
    url.pathname !== "/" ||
    url.search ||
    url.hash ||
    (url.origin !== openAiIssuer &&
      !((url.protocol === "http:" || url.protocol === "https:") && loopbackHosts.has(url.hostname)))
  ) {
    throw new Error("The configured ChatGPT authorization issuer is unsupported.");
  }
  return url.origin;
}

function isLoopbackCallback(value: string | null) {
  const url = URL.parse(value ?? "");
  return (
    url &&
    url.protocol === "http:" &&
    loopbackHosts.has(url.hostname) &&
    url.pathname === "/auth/callback" &&
    !url.username &&
    !url.password &&
    !url.search &&
    !url.hash
  );
}

function authorizationUrl(value: string, issuer: string, pathname: string) {
  const url = URL.parse(value);
  if (
    !url ||
    url.origin !== issuer ||
    url.pathname !== pathname ||
    url.username ||
    url.password ||
    url.hash ||
    [...url.searchParams.keys()].some((key) => credentialQueryNames.has(key.toLowerCase()))
  ) {
    throw new Error("Agent Core returned an invalid ChatGPT authorization URL.");
  }
  if (pathname === "/oauth/authorize" && !isLoopbackCallback(url.searchParams.get("redirect_uri")))
    throw new Error("Agent Core returned an invalid ChatGPT callback URL.");
  return url.href;
}

function loginDetails(response: unknown, method: LoginMethod, issuer: string): ChatGptLoginState {
  if (method === "browser") {
    const result = browserResponse.safeParse(response);
    if (!result.success) throw new Error("Agent Core returned an invalid browser login response.");
    const { loginId, authUrl } = result.data;
    return {
      status: "pending",
      loginId,
      authUrl: authorizationUrl(authUrl, issuer, "/oauth/authorize"),
    };
  }
  const result = deviceResponse.safeParse(response);
  if (!result.success) throw new Error("Agent Core returned an invalid device login response.");
  const { loginId, userCode, verificationUrl } = result.data;
  return {
    status: "pending",
    loginId,
    userCode,
    authUrl: authorizationUrl(verificationUrl, issuer, "/codex/device"),
  };
}

async function requestLogin(client: LoginClient, method: LoginMethod) {
  if (method === "device") {
    return client.request("account/login/start", { type: "chatgptDeviceCode" }, startTimeoutMs);
  }
  try {
    return await client.request(
      "account/login/start",
      { type: "chatgpt", appBrand: "chatgpt", useHostedLoginSuccessPage: true },
      startTimeoutMs,
    );
  } catch (error) {
    // Invalid params are rejected before a login is started.
    if (!(error instanceof AgentCoreAppServerRpcError) || error.code !== -32602) throw error;
    return client.request("account/login/start", { type: "chatgpt" }, startTimeoutMs);
  }
}

async function connectCore(
  environment: ReturnType<typeof buildAgentCoreAppServerEnv>,
  signal: AbortSignal,
): Promise<LoginClient> {
  const command = await resolveAgentCoreBinaryPath();
  signal.throwIfAborted();
  if (!command) throw new Error("Agent Core is not installed.");
  const { client } = await agentCoreAppServerStartup.start<AgentCoreAppServerClient>({
    stateDirKey: resolveAgentCoreHomeDir(environment),
    spawn: () => {
      const child = spawnProcess(command, ["app-server"], {
        detached: process.platform !== "win32",
        stdio: ["pipe", "pipe", "pipe"],
        baseEnv: environment,
      });
      if (!child.stdin || !child.stdout || !child.stderr) {
        child.kill();
        throw new Error("Agent Core app-server requires stdio.");
      }
      return child as ChildProcessWithoutNullStreams;
    },
    createClient: (child) => new AgentCoreAppServerClient(child, quietLogger),
    initializeParams: {
      clientInfo: {
        name: "agent_core_app_server_daemon",
        title: "Agent Core App Server Daemon",
        version: "0.0.0",
      },
      capabilities: { experimentalApi: true },
    },
    logger: quietLogger,
    signal,
  });
  return client;
}

export class ChatGptLoginService {
  private readonly environment = buildAgentCoreAppServerEnv();
  private readonly coreHome = resolveAgentCoreHomeDir(this.environment);
  private readonly lifecycle = new AbortController();
  private readonly terminal = new Map<string, ChatGptLoginState>();
  private readonly closures = new WeakMap<LoginClient, Promise<void>>();
  private active?: LoginAttempt;
  private draining?: Promise<void>;
  private accountRead?: Promise<ChatGptLoginState>;

  constructor(private readonly options: ChatGptLoginOptions = {}) {}

  async handle(input: ChatGptLoginInput): Promise<ChatGptLoginState> {
    if (this.lifecycle.signal.aborted) throw new Error("The ChatGPT login service is closed.");
    switch (input.action) {
      case "account":
        return { ...(await (this.active?.start ?? this.readAccount())) };
      case "start":
        return { ...(await this.start(input.method)) };
      case "status":
        return { ...this.stateFor(input.loginId) };
      case "cancel":
        return { ...(await this.cancel(input.loginId)) };
    }
  }

  async dispose(): Promise<void> {
    this.lifecycle.abort();
    const attempt = this.active;
    if (attempt) this.finish(attempt, { status: "cancelled" }, true);
    this.terminal.clear();
    await Promise.allSettled([this.draining, this.accountRead]);
  }

  private connect(signal: AbortSignal) {
    return this.options.connect?.(signal) ?? connectCore(this.environment, signal);
  }

  private close(client: LoginClient) {
    const pending = this.closures.get(client);
    if (pending) return pending;
    const closing = Promise.resolve()
      .then(() => client.dispose())
      .catch(() => {});
    this.closures.set(client, closing);
    return closing;
  }

  private readAccount(): Promise<ChatGptLoginState> {
    if (this.accountRead) return this.accountRead;
    const read = this.fetchAccount().finally(() => {
      if (this.accountRead === read) this.accountRead = undefined;
    });
    this.accountRead = read;
    return read;
  }

  private async fetchAccount(): Promise<ChatGptLoginState> {
    const signal = AbortSignal.any([this.lifecycle.signal, AbortSignal.timeout(accountTimeoutMs)]);
    let client: LoginClient | undefined;
    const onAbort = () => {
      if (client) void this.close(client);
    };
    signal.addEventListener("abort", onAbort, { once: true });
    try {
      client = await this.connect(signal);
      signal.throwIfAborted();
      const response = accountResponse.parse(
        await client.request("account/read", { refreshToken: false }, accountTimeoutMs),
      );
      const account = response.account;
      if (account?.type !== "chatgpt") return { status: "signed_out" };
      return {
        status: "signed_in",
        ...(account.email ? { email: account.email } : {}),
        ...(account.planType ? { plan: account.planType } : {}),
      };
    } catch {
      throw new Error("Could not read the ChatGPT account from Agent Core.");
    } finally {
      signal.removeEventListener("abort", onAbort);
      if (client) await this.close(client);
    }
  }

  private async start(method: LoginMethod): Promise<ChatGptLoginState> {
    if (this.active) {
      if (this.active.method === method) return this.active.start;
      throw new Error("Cancel the active ChatGPT authorization before changing login methods.");
    }
    if (this.draining) {
      await this.draining;
      return this.handle({ action: "start", method });
    }
    if (activeHomes.has(this.coreHome))
      throw new Error("A ChatGPT authorization is already active on this host.");
    const issuer = issuerOrigin(this.environment[issuerEnv]);
    const controller = new AbortController();
    const attempt: LoginAttempt = {
      method,
      controller,
      connection: Promise.resolve().then(() => this.connect(controller.signal)),
      start: Promise.resolve().then(() => this.begin(attempt, issuer)),
      early: new Map(),
      finished: false,
    };
    activeHomes.add(this.coreHome);
    this.active = attempt;
    return attempt.start;
  }

  private async begin(attempt: LoginAttempt, issuer: string): Promise<ChatGptLoginState> {
    try {
      attempt.controller.signal.throwIfAborted();
      this.setDeadline(attempt, startTimeoutMs);
      const client = await attempt.connection;
      attempt.controller.signal.throwIfAborted();
      client.setNotificationHandler((method, params) => {
        if (method === "account/login/completed") this.receiveCompletion(attempt, params);
      });
      client.setUnexpectedTerminationHandler(() => {
        this.finish(attempt, {
          status: "failed",
          error: "Agent Core exited during ChatGPT authorization.",
        });
      });
      const response = await requestLogin(client, attempt.method);
      attempt.controller.signal.throwIfAborted();
      attempt.state = loginDetails(response, attempt.method, issuer);
      this.setDeadline(attempt, this.options.loginTimeoutMs ?? loginTimeoutMs);
      const early = attempt.early.get(attempt.state.loginId!);
      if (early !== undefined) {
        this.receiveCompletion(attempt, { loginId: attempt.state.loginId, success: early });
      }
      return attempt.result ?? attempt.state;
    } catch {
      this.finish(attempt, { status: "failed" });
      throw new Error("Could not start ChatGPT authorization with Agent Core.");
    }
  }

  private setDeadline(attempt: LoginAttempt, ms: number) {
    clearTimeout(attempt.timer);
    attempt.timer = setTimeout(
      () =>
        this.finish(attempt, { status: "failed", error: "ChatGPT authorization timed out." }, true),
      ms,
    );
    attempt.timer.unref();
  }

  private receiveCompletion(attempt: LoginAttempt, params: unknown) {
    const event = completion.safeParse(params);
    if (!event.success || attempt.finished) return;
    const { loginId, success } = event.data;
    if (!attempt.state) {
      if (attempt.early.size < 4) attempt.early.set(loginId, success);
      return;
    }
    if (loginId !== attempt.state.loginId) return;
    if (!success && attempt.cancellation) {
      attempt.early.set(loginId, false);
      return;
    }
    this.finish(
      attempt,
      success
        ? { status: "succeeded" }
        : {
            status: "failed",
            error: "Agent Core did not complete ChatGPT authorization.",
          },
    );
  }

  private stateFor(loginId: string) {
    if (this.active?.state?.loginId === loginId) return this.active.state;
    const state = this.terminal.get(loginId);
    if (!state) throw new Error("This ChatGPT authorization was not found in the current session.");
    return state;
  }

  private async cancel(loginId: string): Promise<ChatGptLoginState> {
    const state = this.stateFor(loginId);
    const attempt = this.active;
    if (state.status !== "pending" || !attempt) return state;
    attempt.cancellation ??= this.cancelActive(attempt, loginId);
    return attempt.cancellation;
  }

  private async cancelActive(attempt: LoginAttempt, loginId: string) {
    try {
      const client = await attempt.connection;
      const response = cancelResponse.parse(
        await client.request("account/login/cancel", { loginId }, cancelTimeoutMs),
      );
      if (response.status === "canceled") this.finish(attempt, { status: "cancelled" });
    } catch {
      if (!attempt.result && !attempt.early.has(loginId))
        throw new Error("Agent Core did not confirm cancellation of ChatGPT authorization.");
    } finally {
      attempt.cancellation = undefined;
    }
    if (attempt.early.get(loginId) === false)
      this.receiveCompletion(attempt, { loginId, success: false });
    if (!attempt.result)
      throw new Error("Agent Core did not confirm cancellation of ChatGPT authorization.");
    return attempt.result;
  }

  private finish(attempt: LoginAttempt, state: ChatGptLoginState, cancelAtCore = false) {
    if (attempt.finished) return;
    attempt.finished = true;
    clearTimeout(attempt.timer);
    const loginId = attempt.state?.loginId;
    attempt.state = undefined;
    if (loginId) {
      attempt.result = { ...state, loginId };
      this.terminal.set(loginId, attempt.result);
      if (this.terminal.size > rememberedAttempts) {
        const oldest = this.terminal.keys().next();
        if (!oldest.done) this.terminal.delete(oldest.value);
      }
    }
    this.active = undefined;
    attempt.controller.abort();
    const closing = this.release(attempt, cancelAtCore ? loginId : undefined).finally(() => {
      activeHomes.delete(this.coreHome);
      if (this.draining === closing) this.draining = undefined;
    });
    this.draining = closing;
  }

  private async release(attempt: LoginAttempt, loginId?: string) {
    const client = await attempt.connection.catch(() => undefined);
    if (!client) return;
    try {
      if (loginId && !attempt.cancellation)
        await client.request("account/login/cancel", { loginId }, cancelTimeoutMs);
    } catch {
      // Closing the app-server also stops its authorization task.
    } finally {
      await this.close(client);
    }
  }
}
