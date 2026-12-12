import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { chromium } from "playwright";
import { fileURLToPath, pathToFileURL } from "node:url";

const pluginRoot = fileURLToPath(new URL("..", import.meta.url));
const sourceRoot = resolve(process.env.PASEO_SOURCE_ROOT ?? resolve(pluginRoot, "../.."));
const fromSource = (file) => import(pathToFileURL(join(sourceRoot, file)).href);
const [{ DaemonClient }, { createTestPaseoDaemon }, hostRegistryModule, hostRoutesModule] =
  await Promise.all([
    fromSource("packages/server/src/server/test-utils/daemon-client.ts"),
    fromSource("packages/server/src/server/test-utils/paseo-daemon.ts"),
    fromSource("packages/app/e2e/support/helpers/daemon-registry.ts"),
    fromSource("packages/app/src/utils/host-routes.ts"),
  ]);

const hostRegistry = hostRegistryModule.default ?? hostRegistryModule;
const hostRoutes = hostRoutesModule.default ?? hostRoutesModule;

const home = await mkdtemp(join(tmpdir(), "paseo-eda-ui-"));
const workspace = join(home, "workspace");
const appVersion = "0.20.2";
let daemon;
let client;
let browser;
let page;
const screenshots = process.env.EDA_UI_SCREENSHOTS;
const transitionSamples = (label) =>
  page.evaluate(async (heading) => {
    const frame = () => new Promise(requestAnimationFrame);
    const samples = [];
    const end = performance.now() + 1_250;
    while (performance.now() < end) {
      await frame();
      const active = Array.from(document.querySelectorAll('[role="heading"]')).find(
        (element) => element.textContent === heading && element.getClientRects().length,
      );
      if (!active) continue;
      let candidate = active.parentElement;
      let translation = 0;
      for (let depth = 0; candidate && depth < 6; depth++, candidate = candidate.parentElement) {
        const transform = getComputedStyle(candidate).transform;
        if (transform !== "none") {
          translation = new DOMMatrix(transform).m41;
          break;
        }
      }
      samples.push(translation);
      if (samples.some((sample) => sample > 0.4) && Math.abs(translation) < 0.2) break;
    }
    return samples;
  }, label);

try {
  await mkdir(workspace);
  await writeFile(join(workspace, "demo.v"), "module demo(input clk); endmodule\n");
  await writeFile(join(workspace, "cell.db"), "fixture library\n");
  await mkdir(join(workspace, "reports"));
  await mkdir(join(workspace, "docs", "verification"), { recursive: true });
  await writeFile(join(workspace, "reports", "timing.html"), "<!DOCTYPE html><html>WNS -1</html>");
  await writeFile(join(workspace, "reports", "index.rpt"), "<html>ATPG statistics</html>");
  await writeFile(join(workspace, "reports", "setup.log"), "install dependencies");
  await writeFile(join(workspace, "reports", "config.json"), "{}");
  await writeFile(
    join(workspace, "README.md"),
    "# Project overview\n\nDesign inputs and implementation.",
  );
  await writeFile(
    join(workspace, "docs", "verification", "scan.md"),
    "# Scan chain checks\n\nReview the scan path after insertion.\n\n- Check each chain length\n- Inspect clock domains",
  );
  await writeFile(
    join(workspace, "docs", "verification", "review.txt"),
    "Review the DFT settings.",
  );
  for (let i = 1; i <= 10; i++) {
    await writeFile(
      join(workspace, "docs", "verification", "test-plan-" + i + ".md"),
      "# Test plan " + i,
    );
  }
  const lines = Array.from({ length: 65_000 }, (_, index) => {
    if (index === 11) return "Warning: missing input delay";
    if (index === 39_999) return "WNS -0.12";
    if (index === 59_999) return "Test coverage 98.90%";
    return "logic detail " + (index + 1);
  });
  lines[4] = '<script>document.body.dataset.executedReportScript="yes"</script>';
  await writeFile(join(workspace, "reports", "setup_timing.rpt"), lines.join("\n"));
  await writeFile(
    join(workspace, "reports", "tessent_atpg.rpt"),
    "Fault coverage: 98.49%\nWarning: ATPG captured value missing\n",
  );
  await writeFile(join(home, "out-of-scope.rpt"), "Private to another workspace\n");
  const { createTestAgentClients } = await fromSource(
    "packages/server/src/server/test-utils/fake-agent-client.ts",
  );
  const agentClients = createTestAgentClients();
  const provider = Object.hasOwn(agentClients, "agent_core") ? "agent_core" : "codex";
  daemon = await createTestPaseoDaemon({
    agentClients,
    daemonVersion: appVersion,
    pluginsEnabled: true,
    mcpEnabled: true,
    paseoHomeRoot: home,
    cleanup: false,
    webUi: {
      enabled: true,
      distDir: process.env.EDA_UI_APP_DIST || "/opt/Paseo/resources/app-dist",
    },
  });
  const base = `http://127.0.0.1:${daemon.port}`;
  client = new DaemonClient({ url: `ws://127.0.0.1:${daemon.port}/ws`, appVersion });
  await client.connect();
  const existingDirectory = join(home, "existing-project");
  const addedDirectory = join(home, "added-project");
  await Promise.all([mkdir(existingDirectory), mkdir(addedDirectory)]);
  const existing = await client.addProject(existingDirectory);
  assert.equal(existing.error, null);
  const installed = await client.installDirectoryPlugin(pluginRoot);
  assert.equal(installed.status, "running", installed.error);
  const added = await client.addProject(addedDirectory);
  assert.equal(added.error, null);
  const invoke = (method, input) => client.invokePluginRpc("eda-toolbox", method, input);
  const wanted = [existing.project.projectId, added.project.projectId];
  let mirrored;
  for (let seconds = 0; seconds < 100; seconds++) {
    const rows = await invoke("eda.projects", { command: { action: "list" } });
    mirrored = rows.filter((row) => wanted.includes(row.paseoProjectId));
    if (mirrored.length === wanted.length) break;
    await delay(100);
  }
  assert.equal(mirrored?.length, 2, "Paseo projects synchronize before a workspace is opened");
  for (const record of mirrored) {
    assert.equal(record.root, record.workspace);
    assert.equal(record.root, record.rtlRoot);
    assert.equal(record.design.top, "top");
    assert.deepEqual(record.toolbox.source_files, []);
  }
  const addedEda = mirrored.find((record) => record.paseoProjectId === added.project.projectId);
  await client.renameProject(added.project.projectId, "Renamed Paseo project");
  let renamedEda;
  for (let attempt = 0; attempt < 100; attempt++) {
    renamedEda = await invoke("eda.projects", {
      command: { action: "read", projectId: addedEda.id },
    });
    if (renamedEda.name === "Renamed Paseo project") break;
    await delay(100);
  }
  assert.equal(renamedEda.name, "Renamed Paseo project");
  assert.equal(renamedEda.root, addedDirectory);
  const git = (...args) => execFileSync("git", ["-C", workspace, ...args], { stdio: "pipe" });
  git("init", "-b", "main");
  git("add", "demo.v");
  git(
    "-c",
    "user.name=EDA UI",
    "-c",
    "user.email=eda@example.com",
    "-c",
    "commit.gpgsign=false",
    "commit",
    "-m",
    "Add design input",
  );
  const ws = await client.createWorkspace({
    source: { kind: "directory", path: workspace },
    title: "EDA UI project",
  });
  assert.ok(ws.workspace?.id, ws.error);
  const workspaceId = ws.workspace.id;
  const { project } = await invoke("eda.projects", {
    command: { action: "sync_workspace", workspaceId },
  });
  assert.equal(
    (
      await invoke("eda.flow.configuration", {
        workspaceId,
        command: {
          action: "save",
          projectId: project.id,
          expectedRevision: project.revision,
          changes: {
            design: { top: "demo" },
            targetLibraries: ["cell.db"],
            toolbox: {
              source_files: ["demo.v"],
              timing: {
                case_analysis: [{ signal: "test_mode", value: "1", mode: "scan_shift" }],
                path_constraints: [
                  {
                    id: "reset",
                    kind: "false_path",
                    from: "rst_n",
                    mode: "scan_shift",
                    stage: "post_scan",
                    approval_status: "approved",
                    reason: "Reset path",
                  },
                ],
              },
            },
          },
        },
      })
    ).valid,
    true,
  );
  const checkout = await client.createWorkspace({
    source: {
      kind: "worktree",
      projectId: ws.workspace.projectId,
      action: "branch-off",
      branchName: "eda-config-check",
      baseBranch: "main",
    },
  });
  assert.ok(checkout.workspace?.id, checkout.error);
  assert.notEqual(checkout.workspace.workspaceDirectory, workspace);
  const sameProject = await invoke("eda.projects", {
    command: { action: "sync_workspace", workspaceId: checkout.workspace.id },
  });
  assert.equal(sameProject.project.id, project.id);
  assert.equal(sameProject.project.root, workspace);
  assert.equal(sameProject.project.design.top, "demo");
  const host = client.getLastServerInfoMessage().serverId;
  const options = process.env.EDA_UI_CHROMIUM
    ? { executablePath: process.env.EDA_UI_CHROMIUM }
    : {};
  browser = await chromium.launch({ ...options, headless: true, args: ["--no-sandbox"] });
  page = await browser.newPage({ locale: "en-US", viewport: { width: 1440, height: 940 } });
  const pageErrors = [];
  page.on("pageerror", (error) => pageErrors.push(error.message));
  page.on("console", (message) => {
    if (message.type() === "error" && /plugin|exception|Animated/.test(message.text()))
      pageErrors.push(message.text());
  });
  await page.addInitScript(
    (seed) => {
      if (window.top !== window) return;
      localStorage.setItem("@paseo:e2e", "1");
      localStorage.setItem("@paseo:daemon-registry", JSON.stringify([seed]));
    },
    hostRegistry.buildSeededHost({
      serverId: host,
      endpoint: `127.0.0.1:${daemon.port}`,
      nowIso: new Date().toISOString(),
    }),
  );
  await page.goto(base + hostRoutes.buildHostWorkspaceRoute(host, workspaceId));
  const approval = page.getByTestId("plugin-execution-approval-allow");
  const toolboxButton = page.getByRole("button", { name: "EDA Toolbox", exact: true }).first();
  await approval.or(toolboxButton).first().waitFor({ timeout: 30000 });
  if (await approval.isVisible()) await approval.click();
  await toolboxButton.click();
  await page.getByTestId("eda-workbench").waitFor();
  assert.equal(await page.getByTestId("eda-project-select").count(), 0);

  async function validateDocuments() {
    await page.getByRole("tab", { name: "Documents", exact: true }).click();
    const docs = page.getByTestId("eda-documents");
    const file = docs.getByRole("button", { name: "docs/verification/scan.md", exact: true });
    await file.waitFor();
    assert.equal(await docs.getByTestId("eda-report-row").count(), 0);
    const folder = docs.getByRole("button", { name: "docs/verification", exact: true });
    const readme = docs.getByRole("button", { name: "README.md", exact: true });
    const sibling = await readme.elementHandle();
    await folder.click();
    await file.waitFor({ state: "hidden" });
    assert.equal(await sibling.evaluate((row) => row.isConnected), true);
    assert.equal(
      await readme.evaluate((row) => row.closest('[data-testid="eda-list-entry"]') === null),
      true,
    );
    await folder.click();
    await file.waitFor();
    assert.equal(await sibling.evaluate((row) => row.isConnected), true);
    await folder.click();
    await file.waitFor({ state: "hidden" });
    const search = docs.getByLabel("Search documents", { exact: true });
    await search.fill("scan");
    await file.waitFor();
    assert.equal(await docs.getByTestId("eda-document-row").count(), 1);
    await search.fill("");
    await file.waitFor({ state: "hidden" });
    await folder.click();
    await file.waitFor();
    assert.equal(
      await docs.locator('[data-testid="eda-list-entry"] [data-testid="eda-document-row"]').count(),
      0,
    );
    await file.click();
    const preview = docs.getByTestId("eda-document-preview");
    await preview.getByText("Scan chain checks", { exact: true }).waitFor();
    const original = await page.evaluate(() => matchMedia("(prefers-color-scheme: dark)").matches);
    await page.emulateMedia({ colorScheme: original ? "light" : "dark" });
    await delay(450);
    await preview.getByText("Scan chain checks", { exact: true }).waitFor();
    await page.emulateMedia({ colorScheme: original ? "dark" : "light" });
    await delay(450);
    await preview.getByText("Scan chain checks", { exact: true }).waitFor();
    if (screenshots)
      await page.screenshot({ path: join(screenshots, "eda-documents-desktop.png") });
    await page.setViewportSize({ width: 390, height: 844 });
    await docs.getByRole("button", { name: "Back to documents", exact: true }).click();
    await file.waitFor();
    if (screenshots)
      await page.screenshot({ path: join(screenshots, "eda-documents-compact.png") });
    await docs.getByRole("button", { name: "docs/verification/review.txt", exact: true }).click();
    await preview.getByText("Review the DFT settings.", { exact: true }).waitFor();
    await docs.getByRole("button", { name: "Back to documents", exact: true }).click();
    await page.setViewportSize({ width: 1440, height: 940 });
    await assert.rejects(
      invoke("eda.documents.read", { workspaceId, path: "reports/setup_timing.rpt" }),
      /recognized/,
    );
    await assert.rejects(
      invoke("eda.reports.read", { workspaceId, path: "reports/timing.html" }),
      /recognized/,
    );
  }
  async function expectSidebar(library, expected) {
    const pane = library.getByTestId("eda-report-sidebar");
    await pane.waitFor();
    await page.waitForFunction(
      ({ node, expected: width }) => Math.abs(node.getBoundingClientRect().width - width) < 1,
      { node: await pane.elementHandle(), expected },
      { timeout: 4000 },
    );
  }

  async function resizeSidebar(library, delta) {
    const divider = library.getByTestId("eda-report-divider");
    await divider.waitFor();
    const bounds = await divider.boundingBox();
    assert.ok(bounds);
    const x = bounds.x + bounds.width / 2;
    const y = bounds.y + bounds.height * 0.75;
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x + delta, y, { steps: 5 });
    await page.mouse.up();
    await page.mouse.move(x + delta + 40, y);
  }

  async function validateVersions() {
    const name = "setup 时序 (1).rpt";
    for (const [moduleName, label, slack] of [
      ["uart_rx", "v1", "-0.23"],
      ["uart_rx", "v2", "+0.19"],
      ["dma", "v1", "+0.36"],
    ]) {
      const directory = join(workspace, moduleName, label, "reports");
      await mkdir(directory, { recursive: true });
      await writeFile(
        join(directory, name),
        "Design : " + moduleName + "\nTiming Report\nWNS " + slack + "\n",
      );
      await writeFile(join(directory, "area.rpt"), "Total cell area: 135.01\n");
      await delay(30);
    }
    const { createPaseoApi } = await fromSource("packages/client/src/index.ts");
    const { Client } = await fromSource(
      "node_modules/@modelcontextprotocol/sdk/dist/esm/client/index.js",
    );
    const { StreamableHTTPClientTransport } = await fromSource(
      "node_modules/@modelcontextprotocol/sdk/dist/esm/client/streamableHttp.js",
    );
    await client.refreshProvidersSnapshot({ cwd: workspace, providers: [provider] });
    const agent = await createPaseoApi(client)
      .workspaces.ref(workspaceId)
      .agents.create({
        config: { provider: provider + "/gpt-5.4-mini" },
        prompt: "Respond with exactly: READY",
      });
    assert.equal((await agent.waitForFinish(15000)).status, "idle");
    const mcp = new Client({ name: "eda-report-search", version: "1" });
    try {
      await mcp.connect(
        new StreamableHTTPClientTransport(new URL(base + "/mcp/agents?callerAgentId=" + agent.id)),
      );
      const lookup = await mcp.callTool({
        name: "eda_find_reports",
        arguments: { moduleName: "uart_rx", version: "v1", contains: "WNS" },
      });
      assert.ok(!lookup.isError, JSON.stringify(lookup.content));
      const { items } = lookup.structuredContent;
      assert.equal(items.length, 1);
      assert.equal(items[0].line, 3);
      assert.match(items[0].markdown, /#L3\)$/);
      await agent.send("Respond with exactly: " + items[0].markdown);
      assert.equal((await agent.waitForFinish(15000)).status, "idle");
    } finally {
      await mcp.close();
    }
    await page.goto(base + hostRoutes.buildHostAgentDetailRoute(host, agent.id, workspaceId));
    const link = page.getByTestId("eda-chat-report");
    await link.waitFor({ timeout: 15000 });
    assert.equal(await link.getAttribute("aria-label"), name);
    if (screenshots) await page.screenshot({ path: join(screenshots, "eda-chat.png") });
    await link.click();
    const frame = page.frameLocator(
      'iframe[data-testid="eda-monaco-report"], [data-testid="eda-monaco-report"] iframe',
    );
    await frame
      .locator("#position")
      .getByText("Line 3 / 4", { exact: true })
      .waitFor({ timeout: 20000 });
    await frame.locator(".view-lines").getByText("WNS -0.23", { exact: true }).waitFor();
    const reports = page.getByTestId("eda-reports").filter({ visible: true });
    await reports.getByTestId("eda-report-module").getByText("uart_rx", { exact: true }).waitFor();
    const divider = reports.getByTestId("eda-report-divider");
    if (!process.env.EDA_UI_ONLY_VERSIONS) await expectSidebar(reports, 405);
    await divider.dblclick();
    await expectSidebar(reports, 315);
    await resizeSidebar(reports, 112);
    await expectSidebar(reports, 427);
    await divider.press("ArrowLeft");
    await expectSidebar(reports, 415);
    await frame.locator("#position").getByText("Line 3 / 4", { exact: true }).waitFor();
    if (screenshots) await page.screenshot({ path: join(screenshots, "eda-jump.png") });
    await reports.getByRole("button", { name: "Save version", exact: true }).click();
    await reports.getByLabel("Version name", { exact: true }).fill("release-1");
    await reports.getByRole("button", { name: "All reports in this run", exact: true }).click();
    await reports.getByRole("button", { name: "Save copy", exact: true }).click();
    await reports
      .getByText(/Saved · release-1/)
      .first()
      .waitFor();
    const result = await invoke("eda.reports.list", { workspaceId });
    assert.equal(result.reports.filter((file) => file.version?.source === "saved").length, 2);
    await reports.getByRole("button", { name: "Latest only", exact: true }).click();
    await reports
      .getByRole("button", { name: "uart_rx/v2/reports/" + name, exact: true })
      .waitFor();
    assert.equal(
      await reports
        .getByRole("button", { name: "uart_rx/v1/reports/" + name, exact: true })
        .count(),
      0,
    );
    assert.equal(
      await reports
        .getByRole("button", {
          name: "eda-report-versions/uart_rx/release-1/uart_rx/v1/reports/" + name,
          exact: true,
        })
        .count(),
      0,
    );
    await reports.getByRole("button", { name: "All versions", exact: true }).click();
    await reports.getByLabel("Search reports", { exact: true }).fill("uart_rx");
    await reports
      .getByRole("button", { name: "uart_rx/v1/reports/" + name, exact: true })
      .waitFor();
    if (screenshots) {
      await delay(350);
      await page.screenshot({ path: join(screenshots, "eda-versions.png") });
    }
    await reports.getByTestId("eda-report-version").getByRole("button").click();
    await page.getByText("uart_rx/v1", { exact: true }).click();
    await reports.getByTestId("eda-report-version").getByText("v1", { exact: true }).waitFor();
    await reports
      .getByRole("button", { name: "uart_rx/v2/reports/" + name, exact: true })
      .waitFor({ state: "detached" });
    await reports.getByRole("button", { name: "uart_rx/v1/reports/" + name, exact: true }).click();
    await page.setViewportSize({ width: 430, height: 820 });
    await divider.waitFor({ state: "detached" });
    await reports.getByRole("button", { name: "Back to reports", exact: true }).click();
    await reports.getByTestId("eda-report-version").getByText("v1", { exact: true }).waitFor();
    if (screenshots) {
      await delay(350);
      await page.screenshot({ path: join(screenshots, "eda-version-compact.png") });
    }
    await page.setViewportSize({ width: 1440, height: 940 });
    await reports.getByTestId("eda-report-version").getByText("v1", { exact: true }).waitFor();
    await page.goto(base + hostRoutes.buildHostAgentDetailRoute(host, agent.id, workspaceId));
    await link.click();
    await frame
      .locator("#position")
      .getByText("Line 3 / 4", { exact: true })
      .waitFor({ timeout: 20000 });
    await frame.locator(".view-lines").getByText("WNS -0.23", { exact: true }).waitFor();
    await expectSidebar(reports, 415);
  }

  async function validateReports() {
    await validateDocuments();
    await page.getByRole("tab", { name: "Reports", exact: true }).click();
    const library = page.getByTestId("eda-reports");
    const timing = library.getByRole("button", { name: "reports/setup_timing.rpt", exact: true });
    const atpg = library.getByRole("button", { name: "reports/tessent_atpg.rpt", exact: true });
    await timing.waitFor();
    assert.equal(await library.getByTestId("eda-report-row").count(), 2);
    await library.getByRole("button", { name: "Collapse all", exact: true }).click();
    await timing.waitFor({ state: "hidden" });
    await library.getByRole("button", { name: "Expand all", exact: true }).click();
    await timing.waitFor();
    assert.equal(
      await library
        .locator('[data-testid="eda-list-entry"] [data-testid="eda-report-row"]')
        .count(),
      0,
    );
    await library.getByRole("button", { name: "By folder", exact: true }).click();
    await library.getByRole("button", { name: "reports", exact: true }).waitFor();
    await library.getByRole("button", { name: "By type", exact: true }).click();
    if (screenshots) {
      await delay(310);
      await page.screenshot({ path: join(screenshots, "eda-reports-tree.png") });
    }
    const search = library.getByLabel("Search reports", { exact: true });
    await search.fill("tessent");
    await atpg.waitFor();
    assert.equal(await timing.count(), 0);
    await search.fill("");
    await library.getByTestId("eda-report-category").getByRole("button").click();
    await page
      .locator("#overlay-root")
      .getByRole("button", { name: "Timing reports", exact: true })
      .click();
    await timing.waitFor();
    assert.equal(await atpg.count(), 0);
    await library.getByTestId("eda-report-category").getByRole("button").click();
    await page.getByRole("button", { name: "All report categories", exact: true }).click();
    await timing.click();
    const frame = page.frameLocator(
      'iframe[data-testid="eda-monaco-report"], [data-testid="eda-monaco-report"] iframe',
    );
    const status = frame.locator("#position");
    await status.getByText("Line 1 / 65,000", { exact: true }).waitFor({ timeout: 25_000 });
    await frame.locator(".monaco-editor").waitFor();
    assert.equal(await frame.locator("body").getAttribute("data-executed-report-script"), null);
    await frame.getByRole("button", { name: "Next marker", exact: true }).click();
    await status.getByText("Line 12 / 65,000", { exact: true }).waitFor();
    const warning = frame
      .locator(".view-lines")
      .getByText("Warning: missing input delay", { exact: true });
    await warning.waitFor();
    await expectSidebar(library, 315);
    await resizeSidebar(library, -125);
    await expectSidebar(library, 270);
    await resizeSidebar(library, 135);
    await expectSidebar(library, 405);
    await status.getByText("Line 12 / 65,000", { exact: true }).waitFor();
    const warningColor = await warning.evaluate((element) => getComputedStyle(element).color);
    const ordinaryColor = await frame
      .locator(".view-lines")
      .getByText("logic detail 13", { exact: true })
      .evaluate((element) => getComputedStyle(element).color);
    assert.notEqual(warningColor, ordinaryColor);
    const ruler = frame.locator("#overview");
    const rulerBox = await ruler.boundingBox();
    assert.ok(rulerBox);
    await ruler.click({ position: { x: 8, y: rulerBox.height * 0.62 } });
    await status.getByText("Line 40,000 / 65,000", { exact: true }).waitFor();
    await frame.locator(".view-lines").getByText("WNS -0.12", { exact: true }).waitFor();
    const markerFilter = frame.getByLabel("Filter report markers");
    await markerFilter.selectOption("coverage");
    await frame.getByRole("button", { name: "Next marker", exact: true }).click();
    await status.getByText("Line 60,000 / 65,000", { exact: true }).waitFor();
    await frame.getByText("Test coverage 98.90%", { exact: true }).waitFor();
    assert.ok(await frame.locator(".minimap canvas").count());
    await frame.getByRole("spinbutton", { name: "Go to line" }).fill("12");
    await frame.getByRole("button", { name: "Go", exact: true }).click();
    await status.getByText("Line 12 / 65,000", { exact: true }).waitFor();
    await frame.getByRole("button", { name: "Find", exact: true }).click();
    await frame.locator(".find-widget.visible").waitFor();
    await frame.locator(".find-widget.visible textarea").first().fill("WNS -0.12");
    await frame.locator(".find-widget.visible textarea").first().press("Enter");
    await frame.locator(".view-lines").getByText("WNS -0.12", { exact: true }).waitFor();
    await frame.getByLabel("Filter report markers").selectOption("");
    if (screenshots) await page.screenshot({ path: join(screenshots, "eda-reports-desktop.png") });
    // Switching files keeps the same report editor frame.
    await atpg.click();
    await frame.getByText("Fault coverage: 98.49%", { exact: true }).waitFor();
    await page.setViewportSize({ width: 390, height: 844 });
    await library.getByRole("button", { name: "Back to reports", exact: true }).click();
    await atpg.click();
    await frame.getByText("Fault coverage: 98.49%", { exact: true }).waitFor();
    if (screenshots) await page.screenshot({ path: join(screenshots, "eda-reports-compact.png") });
    await page.setViewportSize({ width: 1440, height: 940 });
    await frame.getByRole("button", { name: "Next marker", exact: true }).click();
    await status.getByText("Line 2 / 3", { exact: true }).waitFor();
    await expectSidebar(library, 405);
    await library.getByRole("button", { name: "Open source file", exact: true }).click();
    await page.waitForURL("**/workspace/" + workspaceId);
    await page.getByText("Warning: ATPG captured value missing", { exact: true }).waitFor();
    await page.getByTestId("sidebar-search").click();
    const command = page.getByTestId("command-center-panel");
    await command.getByTestId("command-center-input").fill("Browse workspace reports");
    await command.getByRole("button", { name: /^Browse workspace reports/ }).click();
    await page
      .getByTestId("eda-reports")
      .getByRole("heading", { name: "Workspace reports" })
      .waitFor();
    await assert.rejects(
      invoke("eda.reports.read", { workspaceId, path: "../out-of-scope.rpt" }),
      /workspace/,
    );
  }
  if (process.env.EDA_UI_ONLY_VERSIONS) {
    await validateVersions();
    assert.deepEqual(pageErrors, []);
    console.log("Verified agent report search, conversation links and saved versions.");
  } else if (process.env.EDA_UI_ONLY_REPORTS) {
    await validateReports();
    await validateVersions();
    assert.deepEqual(pageErrors, []);
    console.log("Verified Monaco report navigation.");
  } else {
    const editor = page.getByTestId("eda-flow-configuration");
    const button = (name) => editor.getByRole("button", { name, exact: true });
    const actions = page.getByTestId("eda-flow-actions");
    const save = actions.getByRole("button", { name: "Save flow settings", exact: true });
    const fillDefaults = actions.getByRole("button", {
      name: "Fill standard defaults",
      exact: true,
    });
    const validate = actions.getByRole("button", { name: "Validate settings", exact: true });
    const discard = actions.getByRole("button", { name: "Discard draft", exact: true });
    const saved = actions.getByText("Flow settings saved.", { exact: true });
    const savePosition = async () => {
      const { x, y } = (await save.boundingBox()) ?? {};
      return { x: Math.round(x), y: Math.round(y) };
    };
    const heading = (name) => editor.getByRole("heading", { name, exact: true });
    await heading("RTL and top module").waitFor();
    const tab = (name) => editor.getByRole("tab", { name, exact: true });
    const navigation = editor.getByTestId("eda-configuration-navigation");
    const groupPositions = () =>
      navigation.getByRole("button").evaluateAll((buttons) => {
        const sidebarTop = buttons[0].parentElement.getBoundingClientRect().top;
        return buttons.map((control) => ({
          name: control.getAttribute("aria-label"),
          offset: Math.round(control.getBoundingClientRect().top - sidebarTop),
        }));
      });
    const summary = editor.getByTestId("eda-dc-inputs");
    await summary.getByText(/3\/3/).waitFor();
    if (screenshots) await page.screenshot({ path: join(screenshots, "eda-project.png") });
    await summary.getByRole("button", { name: /Target libraries/ }).click();
    await heading("Libraries and adapters").waitFor();
    await tab("RTL and top module").click();
    const originalPositions = await groupPositions();
    const findParameter = editor.getByLabel("Find parameters", { exact: true });
    await findParameter.fill("scan_chain_count");
    assert.ok((await navigation.getByRole("button").count()) > 0);
    await findParameter.fill("");
    await page.getByRole("tab", { name: "Workflows", exact: true }).click();
    await page.getByRole("heading", { name: "Workflow templates", exact: true }).waitFor();
    const title = page.getByRole("heading", { name: "Workflow templates", exact: true });
    const titleTop = await title.evaluate((el) => el.getBoundingClientRect().top);
    assert.equal(await title.evaluate((el) => el.closest('[data-testid="eda-list-entry"]')), null);
    await page.getByTestId("eda-list-entry").first().waitFor();
    await delay(300);
    assert.equal(await title.evaluate((el) => el.getBoundingClientRect().top), titleTop);
    if (screenshots) await page.screenshot({ path: join(screenshots, "eda-workflows.png") });
    await page.getByRole("tab", { name: "Projects", exact: true }).click();
    async function assertBottomBar(stacked = false) {
      const footer = await actions.boundingBox();
      const workbench = await page.getByTestId("eda-workbench").boundingBox();
      const scroll = await page.getByTestId("eda-content").boundingBox();
      const [saveBox, defaultsBox, validateBox, discardBox] = await Promise.all(
        [save, fillDefaults, validate, discard].map((control) => control.boundingBox()),
      );
      assert.ok(
        footer && workbench && scroll && saveBox && defaultsBox && validateBox && discardBox,
      );
      assert.ok(Math.abs(footer.y + footer.height - workbench.y - workbench.height) <= 1);
      assert.ok(Math.abs(footer.y - scroll.y - scroll.height) <= 1);
      for (const control of [saveBox, defaultsBox, validateBox, discardBox]) {
        assert.ok(control.y >= footer.y && control.x >= footer.x);
        assert.ok(control.x + control.width <= footer.x + footer.width + 1);
      }
      assert.ok(footer.x + footer.width <= page.viewportSize().width + 1);
      assert.ok(Math.abs(defaultsBox.y - saveBox.y) <= 1);
      assert.ok(Math.abs(saveBox.x - defaultsBox.x - defaultsBox.width - 8) <= 1);
      assert.ok(Math.abs(validateBox.y - discardBox.y) <= 1);
      if (stacked) {
        assert.ok(validateBox.y >= saveBox.y + saveBox.height);
        assert.ok(Math.abs(defaultsBox.width - saveBox.width) <= 1);
      } else {
        assert.ok(Math.abs(validateBox.y - saveBox.y) <= 1);
        assert.ok(discardBox.x + discardBox.width < defaultsBox.x);
      }
    }
    assert.equal(await button("Fill standard defaults").count(), 0);
    await fillDefaults.click();
    await actions
      .getByText("Standard defaults filled in the draft. Save flow settings to apply them.")
      .waitFor();
    const beforeDefaults = await invoke("eda.flow.configuration", {
      workspaceId,
      command: { action: "read", projectId: project.id },
    });
    assert.equal(beforeDefaults.configuration.toolbox.tessent, undefined);
    await save.click();
    await saved.waitFor();
    const afterDefaults = await invoke("eda.flow.configuration", {
      workspaceId,
      command: { action: "read", projectId: project.id },
    });
    assert.equal(
      afterDefaults.configuration.toolbox.tessent.advanced.config.design_id_edt,
      "rtl_edt",
    );
    assert.equal(afterDefaults.configuration.toolbox.tessent.netlist, undefined);
    assert.deepEqual(afterDefaults.configuration.toolbox.source_files, ["demo.v"]);
    assert.equal(afterDefaults.configuration.design.top, "demo");
    await fillDefaults.click();
    await actions.getByText("All available standard defaults are filled.").waitFor();
    await button("Timing constraints").click();
    await heading("Clocks and clock groups").waitFor();
    const mode = button("SDC constraint mode · functional");
    const stage = button("SDC constraint stage · synthesis");
    await editor.getByText("Matching port constants: 0", { exact: true }).waitFor();
    await mode.click();
    await page.getByRole("button", { name: "scan_shift", exact: true }).click();
    await editor.getByText("Matching port constants: 1", { exact: true }).waitFor();
    await stage.click();
    await page.getByRole("button", { name: "post_scan", exact: true }).click();
    await editor.getByText("Matching approved path constraints: 1", { exact: true }).waitFor();
    await button("SDC constraint stage · post_scan").click();
    await page.getByRole("button", { name: "Add a name", exact: true }).click();
    await editor.getByLabel("New name", { exact: true }).fill("post_route");
    await button("Use this name").click();
    await editor.getByText("Matching approved path constraints: 0", { exact: true }).waitFor();
    await editor
      .getByText("Add the clock name, its source port and the period in ns.", { exact: false })
      .waitFor();
    if (screenshots) await page.screenshot({ path: join(screenshots, "eda-guided-sdc.png") });
    await actions.getByRole("button", { name: "Discard draft", exact: true }).click();
    await button("Design inputs").click();
    await heading("RTL and top module").waitFor();
    const originalSave = await savePosition();
    await assertBottomBar();
    assert.equal(originalPositions.length, 8);
    await button("Synthesis").click();
    await heading("Libraries and operating conditions").waitFor();
    assert.deepEqual(
      await groupPositions(),
      originalPositions,
      "Changing groups keeps every sidebar row in place",
    );
    const animatedForm = page.evaluate(async () => {
      const selector = '[data-testid="eda-parameter-body"]';
      const original = document.querySelector(selector);
      const frames = [];
      const deadline = performance.now() + 1500;
      while (performance.now() < deadline) {
        await new Promise(requestAnimationFrame);
        const form = document.querySelector(selector);
        if (!form || form === original) continue;
        const style = getComputedStyle(form);
        const offset =
          style.transform === "none" ? new DOMMatrix() : new DOMMatrix(style.transform);
        frames.push({ x: offset.m41, y: offset.m42, opacity: Number(style.opacity) });
        if (frames.some(({ y }) => y > 0.4) && Math.abs(offset.m42) < 0.1) break;
      }
      return frames;
    });
    await tab("Compile and optimization").click();
    await heading("Compile and optimization").waitFor();
    const frames = await animatedForm;
    assert.ok(
      frames.some(({ y, opacity }) => y > 0.4 && opacity < 0.99),
      "Only the right form has a transition",
    );
    assert.ok(
      frames.every(({ x, y }) => Math.abs(x) < 0.1 && Math.abs(y) <= 6.1),
      "The transition stays within six vertical pixels",
    );
    assert.deepEqual(
      await savePosition(),
      originalSave,
      "Switching tabs keeps the save button in place",
    );
    await button("Synthesis").click();
    await heading("Compile and optimization").waitFor();
    assert.deepEqual(
      await groupPositions(),
      originalPositions,
      "Selecting a group again keeps its current page and sidebar position",
    );
    const compile = editor.getByRole("button", { name: /Compile command · compile_ultra/ });
    const uniquify = editor.getByRole("switch", { name: "Uniquify", exact: true });
    const cpuCores = editor.getByLabel("Synthesis CPU cores", { exact: true });
    const area = editor.getByLabel(/Max area/);
    const selectBox = await compile.boundingBox();
    const switchBox = await uniquify.boundingBox();
    const inputBox = await cpuCores.boundingBox();
    const areaBox = await area.boundingBox();
    assert.ok(selectBox.width > 260 && Math.abs(selectBox.width - inputBox.width) < 2);
    assert.ok(Math.abs(selectBox.height - inputBox.height) < 2);
    assert.ok(
      Math.abs(selectBox.y + selectBox.height / 2 - (switchBox.y + switchBox.height / 2)) < 3,
    );
    assert.ok(Math.abs(inputBox.x - selectBox.x) < 1 && areaBox.x > inputBox.x);
    const unscrolled = await heading("Compile and optimization").boundingBox();
    await editor
      .getByRole("switch", { name: "Shorten module names", exact: true })
      .scrollIntoViewIfNeeded();
    const scrolled = await heading("Compile and optimization").boundingBox();
    assert.ok(scrolled.y < unscrolled.y - 40, "The settings scroll independently of the toolbar");
    assert.deepEqual(
      await savePosition(),
      originalSave,
      "Scrolling the form keeps the save button in place",
    );
    await compile.click();
    await page.getByText("compile_ultra", { exact: true }).last().click();
    const previousUniquify = (
      await invoke("eda.flow.configuration", {
        workspaceId,
        command: { action: "read", projectId: project.id },
      })
    ).configuration.toolbox.generation.uniquify;
    await uniquify.click();
    await cpuCores.fill("6");
    await save.click();
    await saved.waitFor();
    await actions.getByRole("button", { name: "Validate settings", exact: true }).click();
    await actions.getByText("Configuration is valid.", { exact: true }).waitFor();
    assert.deepEqual(await savePosition(), originalSave);
    await cpuCores.fill("300");
    await button("Design inputs").click();
    await validate.click();
    await heading("Compile and optimization").waitFor();
    await actions.getByText(/Fields to review/).waitFor();
    await cpuCores.fill("7");
    await page.getByTestId("eda-paseo-workspace-select").getByRole("button").click();
    await page
      .getByRole("button", { name: /eda-config-check/ })
      .last()
      .click();
    await page.getByRole("button", { name: "Keep editing", exact: true }).click();
    assert.equal(await cpuCores.inputValue(), "7");
    await page.getByRole("tab", { name: "Generation", exact: true }).click();
    const reviewDraft = page.getByRole("button", { name: "Review draft", exact: true });
    await reviewDraft.waitFor();
    assert.ok(
      await page.getByRole("button", { name: "Generate scripts", exact: true }).isDisabled(),
    );
    await reviewDraft.click();
    assert.equal(await cpuCores.inputValue(), "7");
    await actions.getByRole("button", { name: "Discard draft", exact: true }).click();
    assert.equal(await cpuCores.inputValue(), "6");
    await save.and(page.locator('[aria-disabled="true"], [disabled]')).waitFor();
    assert.equal(
      (
        await invoke("eda.flow.configuration", {
          workspaceId,
          command: { action: "read", projectId: project.id },
        })
      ).configuration.toolbox.synthesis.max_cores,
      6,
    );

    if (screenshots) {
      await heading("Compile and optimization").scrollIntoViewIfNeeded();
      await page.screenshot({ path: join(screenshots, "eda-flow-aligned.png") });
    }

    await button("DFT and ATPG").click();
    await tab("Tessent EDT and OCC").click();
    await heading("Tessent EDT and OCC").waitFor();
    await editor.getByLabel("Scan chain count", { exact: true }).fill("32");
    await save.click();
    await saved.waitFor();
    await button("Physical design").click();
    await tab("Floorplan and macro placement").click();
    await heading("Floorplan and macro placement").waitFor();
    await button("Set values").click();
    await editor.getByLabel("Core width (µm)", { exact: true }).fill("240");
    await editor.getByLabel("Core height (µm)", { exact: true }).fill("180");
    await save.click();
    await saved.waitFor();
    if (screenshots) {
      await heading("Floorplan and macro placement").scrollIntoViewIfNeeded();
      await page.screenshot({ path: join(screenshots, "eda-flow-wide.png") });
    }

    await page.setViewportSize({ width: 390, height: 850 });
    await page.emulateMedia({ colorScheme: "dark" });
    await button("All parameter groups").or(button("MMMC")).first().waitFor();
    if (await button("All parameter groups").isVisible())
      await button("All parameter groups").click();
    const compactSave = await savePosition();
    await assertBottomBar(true);
    for (const label of ["Fill defaults", "Save", "Validate", "Discard"]) {
      const text = actions.getByText(label, { exact: true });
      await text.waitFor();
      assert.ok(await text.evaluate((element) => element.scrollWidth <= element.clientWidth + 1));
    }
    const compactMotion = transitionSamples("Library sets and RC corners");
    await button("MMMC").click();
    await heading("Library sets and RC corners").waitFor();
    assert.deepEqual(
      await savePosition(),
      compactSave,
      "Entering a mobile settings page keeps the save button in place",
    );
    assert.ok(
      (await compactMotion).some((x) => x > 0.4),
      "Entering a mobile parameter group retains its transition",
    );
    await editor.getByRole("button", { name: "Add entry · Library sets", exact: true }).click();
    await editor.getByLabel("Name", { exact: true }).fill("typical");
    await editor.getByRole("button", { name: "Add entry · Liberty files", exact: true }).click();
    await editor.getByLabel("Entry 1", { exact: true }).fill("typical.lib");
    await page
      .waitForFunction(
        () => {
          const view = document.querySelector('[data-testid="eda-flow-configuration"]');
          const box = view?.getBoundingClientRect();
          return (
            view &&
            view.scrollWidth <= view.clientWidth + 1 &&
            box.left >= 0 &&
            box.right <= window.innerWidth + 1
          );
        },
        undefined,
        { timeout: 1800 },
      )
      .catch(async (error) => {
        console.error(
          await editor.evaluate((root) =>
            Array.from(root.querySelectorAll("*"))
              .filter((el) => el.scrollWidth > el.clientWidth + 5 && el.getClientRects().length)
              .slice(0, 14)
              .map((el) => ({
                text: el.textContent.slice(0, 80),
                width: el.clientWidth,
                scroll: el.scrollWidth,
                css: getComputedStyle(el).flexBasis,
                x: el.getBoundingClientRect().x,
              })),
          ),
        );
        console.error(
          await editor.evaluate((root) => {
            const ancestors = [];
            for (
              let element = root;
              element && ancestors.length < 8;
              element = element.parentElement
            ) {
              const bounds = element.getBoundingClientRect();
              ancestors.push({
                x: bounds.x,
                right: bounds.right,
                width: element.clientWidth,
                scroll: element.scrollWidth,
                scrollLeft: element.scrollLeft,
                id: element.getAttribute("data-testid"),
              });
            }
            return ancestors;
          }),
        );
        throw error;
      });
    await save.click();
    await saved.waitFor();
    await assertBottomBar(true);
    assert.deepEqual(
      await savePosition(),
      compactSave,
      "Save feedback leaves the footer buttons in place",
    );
    if (screenshots) {
      await heading("Library sets and RC corners").scrollIntoViewIfNeeded();
      await page.screenshot({ path: join(screenshots, "eda-flow-compact.png") });
    }

    await page.setViewportSize({ width: 320, height: 740 });
    await actions.getByText("Fill defaults", { exact: true }).waitFor();
    await assertBottomBar(true);
    if (screenshots) await page.screenshot({ path: join(screenshots, "eda-flow-footer-320.png") });

    await page.setViewportSize({ width: 1150, height: 940 });
    await actions.getByText("Fill defaults", { exact: true }).waitFor();
    await assertBottomBar(true);

    await page.setViewportSize({ width: 1440, height: 940 });
    await page.getByRole("tab", { name: "Generation", exact: true }).click();
    await actions.waitFor({ state: "hidden" });
    const resultMotion = transitionSamples("Generated bundle");
    await page.getByRole("button", { name: "Generate scripts", exact: true }).click();
    await page.getByText("agent_dc.tcl", { exact: true }).first().waitFor();
    assert.ok(
      (await resultMotion).some((value) => value > 0.4),
      "Generated bundle slides into view",
    );
    const loaded = await invoke("eda.flow.configuration", {
      workspaceId,
      command: { action: "read", projectId: project.id },
    });
    assert.equal(loaded.configuration.toolbox.generation.uniquify, !previousUniquify);
    assert.equal(loaded.configuration.toolbox.tessent.advanced.edt.scan_chain_count, 32);
    assert.deepEqual(
      loaded.configuration.toolbox.backend.floorplan_init.core_size,
      [240, 180, 0, 0, 0, 0],
    );
    assert.deepEqual(loaded.configuration.toolbox.backend.mmmc_config.library_sets, [
      { name: "typical", libs: ["typical.lib"] },
    ]);
    const incomplete = await invoke("eda.flow.configuration", {
      workspaceId,
      command: {
        action: "save",
        projectId: project.id,
        expectedRevision: loaded.revision,
        changes: { targetLibraries: [], toolbox: { source_files: [], filelist: "" } },
      },
    });
    assert.equal(incomplete.valid, true);
    await page.goto(base + hostRoutes.buildHostWorkspaceRoute(host, workspaceId));
    await toolboxButton.click();
    await page.getByRole("tab", { name: "Generation", exact: true }).click();
    const inputs = page.getByTestId("eda-dc-inputs");
    await inputs.getByText(/1\/3/).waitFor();
    await inputs.getByText("Choose RTL or a file list", { exact: true }).waitFor();
    await inputs.getByText("Add a .db library", { exact: true }).waitFor();
    assert.ok(
      await page.getByRole("button", { name: "Generate scripts", exact: true }).isDisabled(),
    );
    if (screenshots) await page.screenshot({ path: join(screenshots, "eda-first-inputs.png") });
    await inputs.getByRole("button", { name: /Target libraries/ }).click();
    await heading("Libraries and adapters").waitFor();
    await validateReports();
    await validateVersions();
    assert.deepEqual(pageErrors, []);
    console.log(
      "Verified stable desktop navigation, mobile transitions, visual edits, revision saves, animated DC script results, and Monaco report navigation.",
    );
  }
} catch (error) {
  if (page) {
    console.error((await page.locator("body").innerText()).slice(0, 2600));
    if (screenshots)
      await page.screenshot({ path: join(screenshots, "eda-flow-debug.png") }).catch(() => {});
  }
  throw error;
} finally {
  await browser?.close();
  await client?.close();
  await daemon?.close();
  await rm(home, { recursive: true, force: true });
}
