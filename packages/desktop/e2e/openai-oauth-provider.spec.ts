import { once } from "node:events";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer, type IncomingMessage } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { expect, test as base, type Page } from "../../app/e2e/support/fixtures";
import { getE2EDaemonPort } from "../../app/e2e/support/helpers/daemon-port";
import { pluginApprovalSheet } from "../../app/e2e/support/helpers/plugin-execution-approval";
import { getServerId } from "../../app/e2e/support/helpers/server-id";
import { expectProviderPageLoaded, gotoProviderPage } from "../../app/e2e/support/helpers/settings";

const email = "provider-oauth@example.test";
const modelName = "OAuth browser test model";
const accountId = "123e4567-e89b-42d3-a456-426614174000";
const accessToken = "local-oauth-e2e-access";
const approveLabel = "Approve test sign-in";
const authCode = "local-oauth-e2e-code";

function encode(value: unknown) {
  return Buffer.from(JSON.stringify(value)).toString("base64url");
}

function mockTokens() {
  const subject = encode({
    email,
    "https://api.openai.com/auth": {
      chatgpt_account_id: accountId,
      chatgpt_plan_type: "team",
    },
  });
  return {
    id_token: `${encode({ alg: "none", typ: "JWT" })}.${subject}.c2ln`,
    access_token: accessToken,
    refresh_token: "local-oauth-e2e-refresh",
  };
}

function getCallback(url: URL) {
  const redirectUri = url.searchParams.get("redirect_uri");
  const state = url.searchParams.get("state");
  if (!redirectUri || !state) return;
  const redirect = new URL(redirectUri);
  if (redirect.protocol !== "http:" || !["127.0.0.1", "localhost"].includes(redirect.hostname))
    return;
  redirect.searchParams.set("code", authCode);
  redirect.searchParams.set("state", state);
  return redirect.href;
}

async function formBody(request: IncomingMessage) {
  const parts: Buffer[] = [];
  for await (const data of request) parts.push(data);
  return new URLSearchParams(Buffer.concat(parts).toString());
}

const accountRoutes = {
  "/backend-api/wham/config/bundle": {},
  "/backend-api/wham/settings/user": { commit_attribution_enabled: false },
  "/backend-api/wham/accounts/check": {
    accounts: [
      {
        id: accountId,
        workspace_backend_origin: "https://chatgpt.com",
        account_routing_override: "NO_CONSTRAINT",
      },
    ],
  },
};
async function startOAuthService(root: string) {
  const path = join(root, "agent_core", "models-manager", "models.json");
  const { models } = JSON.parse(await readFile(path, "utf8"));
  const model = { ...models[0], slug: "oauth-e2e-model", display_name: modelName };
  let exchanges = 0;
  const backendRequests: string[] = [];
  let authorizedModelRequests = 0;
  const server = createServer(async (request, response) => {
    const url = new URL(request.url ?? "/", "http://127.0.0.1");
    if (request.method === "GET" && url.pathname === "/oauth/authorize") {
      const callback = getCallback(url);
      if (callback) {
        response
          .writeHead(200, { "content-type": "text/html; charset=utf-8" })
          .end(`<!doctype html><a href="${callback.replaceAll("&", "&amp;")}">${approveLabel}</a>`);
        return;
      }
    }
    if (request.method === "POST" && url.pathname === "/oauth/token") {
      const body = await formBody(request);
      if (
        body.get("grant_type") === "authorization_code" &&
        body.get("code") === authCode &&
        body.has("code_verifier")
      ) {
        exchanges++;
        response
          .writeHead(200, { "content-type": "application/json" })
          .end(JSON.stringify(mockTokens()));
        return;
      }
    }
    if (url.pathname.startsWith("/backend-api/")) backendRequests.push(url.pathname);
    if (request.method === "GET" && Object.hasOwn(accountRoutes, url.pathname)) {
      const body = Reflect.get(accountRoutes, url.pathname);
      response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(body));
      return;
    }
    if (request.method === "GET" && url.pathname === "/backend-api/codex/models") {
      if (request.headers.authorization === `Bearer ${accessToken}`) {
        authorizedModelRequests++;
        response
          .writeHead(200, { "content-type": "application/json" })
          .end(JSON.stringify({ models: [model] }));
        return;
      }
    }
    response.writeHead(404).end();
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Expected a loopback OAuth port.");
  return {
    origin: `http://127.0.0.1:${address.port}`,
    exchanges: () => exchanges,
    modelRequests: () => authorizedModelRequests,
    backendRequests,
    close: async () => {
      server.closeAllConnections();
      const closed = once(server, "close");
      server.close();
      await closed;
    },
  };
}

const test = base.extend<object, { oauth: Awaited<ReturnType<typeof startOAuthService>> }>({
  oauth: [
    // oxlint-disable-next-line no-empty-pattern -- Playwright reads fixture dependencies from destructured parameters.
    async ({}, provide) => {
      const service = await startOAuthService(resolve(__dirname, "../../.."));
      try {
        await provide(service);
      } finally {
        await service.close();
      }
    },
    { scope: "worker" },
  ],
  e2eDaemonEnvironment: [
    async ({ oauth }, provide) => {
      const home = await mkdtemp(join(tmpdir(), "paseo-e2e-openai-oauth-"));
      const binary =
        process.env.E2E_OAUTH_AGENT_CORE_BIN ??
        resolve(__dirname, "../../../agent_core/target/release/agent_core");
      try {
        await writeFile(
          join(home, "config.toml"),
          `cli_auth_credentials_store = "file"\nopenai_base_url = "${oauth.origin}/backend-api/codex"\nchatgpt_base_url = "${oauth.origin}/backend-api/"\n`,
        );
        await provide({
          EDA_AGENT_CORE_HOME: home,
          EDA_AGENT_CORE_BIN: binary,
          CODEX_APP_SERVER_LOGIN_ISSUER: oauth.origin,
          OPENAI_API_KEY: "",
          CODEX_API_KEY: "",
          CODEX_ACCESS_TOKEN: "",
        });
      } finally {
        await rm(home, { recursive: true, force: true });
      }
    },
    { scope: "worker" },
  ],
});

async function launchSignIn(page: Page, origin: string) {
  const [popup] = await Promise.all([
    page.context().waitForEvent("page"),
    page.getByRole("button", { name: "Sign in with ChatGPT", exact: true }).click(),
  ]);
  await popup.waitForURL((url) => url.origin === origin && url.pathname === "/oauth/authorize");
  await expect(popup.getByRole("link", { name: approveLabel })).toBeVisible();
  return popup;
}

test("signs in to the OpenAI OAuth source, refreshes models, and supports cancel and retry", async ({
  page,
  context,
  oauth,
}, testInfo) => {
  test.skip(process.env.E2E_OPENAI_OAUTH !== "1", "Requires a local Agent Core binary.");
  test.setTimeout(120_000);
  await context.route(/^https?:\/\/(auth\.openai\.com|chatgpt\.com|api\.openai\.com)\//, (route) =>
    route.abort("blockedbyclient"),
  );
  const serverId = getServerId();
  const listen = `127.0.0.1:${getE2EDaemonPort()}`;
  await page.addInitScript(
    ({ id, endpoint }) => {
      function daemonStatus() {
        return {
          serverId: id,
          listen: endpoint,
          status: "running",
          home: "",
          desktopManaged: true,
        };
      }
      Object.assign(window, {
        paseoDesktop: {
          platform: "linux",
          invoke: async (command: string) => {
            if (command === "desktop_daemon_status" || command === "start_desktop_daemon")
              return daemonStatus();
            if (command === "desktop_daemon_logs") return { logPath: "", contents: "" };
            return null;
          },
          opener: {
            openUrl: async (url: string) => {
              window.open(url, "_blank", "noopener,noreferrer");
            },
          },
          getPendingOpenProject: async () => null,
          events: { on: async () => () => undefined },
        },
      });
    },
    { id: serverId, endpoint: listen },
  );
  await gotoProviderPage(page, serverId, "agent_core");
  await expectProviderPageLoaded(page, "OpenAI OAuth");
  const signIn = page.getByRole("button", { name: "Sign in with ChatGPT", exact: true });
  const model = page.getByText(modelName, { exact: true });
  const status = page.getByTestId("chatgpt-login-status");
  await expect(status).toContainText("Signed out");
  await expect(pluginApprovalSheet(page)).toHaveCount(0);
  await expect(signIn).toBeEnabled();
  await expect(model).toHaveCount(0);

  await test.step("cancel before approving and return to the signed-out state", async () => {
    const popup = await launchSignIn(page, oauth.origin);
    await page.getByRole("button", { name: "Cancel sign-in", exact: true }).click();
    await expect(signIn).toBeEnabled();
    await expect(page.getByText(email, { exact: false })).toHaveCount(0);
    await expect(status).toContainText("Sign-in cancelled");
    expect(oauth.exchanges()).toBe(0);
    if (!popup.isClosed()) await popup.close();
  });

  try {
    await test.step("approve a new attempt and discover models with the signed-in account", async () => {
      const popup = await launchSignIn(page, oauth.origin);
      await popup.getByRole("link", { name: approveLabel }).click();
      await expect(popup.getByRole("heading", { name: /signed in/i })).toBeVisible();
      expect(oauth.exchanges()).toBe(1);
      await expect(status).toContainText(`Signed in as ${email}`, { timeout: 30_000 });
      await expect(model).toBeVisible({ timeout: 30_000 });
      expect(oauth.modelRequests()).toBeGreaterThan(0);
      if (!popup.isClosed()) await popup.close();
    });
  } finally {
    await testInfo.attach("loopback-backend-requests", {
      body: JSON.stringify(oauth.backendRequests),
      contentType: "application/json",
    });
  }
});
