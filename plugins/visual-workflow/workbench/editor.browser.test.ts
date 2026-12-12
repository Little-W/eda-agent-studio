import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";
import { expect, onTestFinished, test } from "vitest";
import { createPaseoApi } from "../../../packages/client/src/index.js";
import { DaemonClient } from "../../../packages/server/src/server/test-utils/daemon-client.js";
import { createTestAgentClients } from "../../../packages/server/src/server/test-utils/fake-agent-client.js";
import { createTestPaseoDaemon } from "../../../packages/server/src/server/test-utils/paseo-daemon.js";
import { workbenchHtml } from "../client/generated/dsh-workbench.gen.js";
import { routingWorkerScript } from "../client/generated/routing-worker.gen.js";
import {
  DEFAULT_UVM_WAVEFORM_WORKFLOW_ID,
  DEFAULT_CDV_VCS_WORKFLOW_ID,
  DEFAULT_DFT_WORKFLOW_ID,
  compile,
  draft,
} from "../server/graphs.js";
import { dshWorkbenchCall, workbenchChannel } from "../shared/dsh-workbench.js";
import { workflowRead, workflowStart, workflowRun } from "../shared/workflows.js";
import { workflowProgress } from "../shared/progress.js";

const executablePath = process.env.PASEO_WORKFLOW_BROWSER;
test.skipIf(!executablePath)(
  "edits and runs a saved workflow and displays selectable, generation-colored lineage",
  async () => {
    const directory = await mkdtemp(join(tmpdir(), "workflow-editor-"));
    onTestFinished(() => rm(directory, { recursive: true, force: true }));
    const screenshots = process.env.PASEO_WORKFLOW_SCREENSHOTS ?? directory;
    await mkdir(screenshots, { recursive: true });
    const plugin = "visual-workflow";
    const daemon = await createTestPaseoDaemon({
      daemonVersion: "0.20.2",
      pluginsEnabled: true,
      paseoHomeRoot: join(directory, "daemon"),
      staticDir: join(directory, "web"),
    });
    onTestFinished(() => daemon.close());
    const client = new DaemonClient({
      url: `ws://127.0.0.1:${daemon.port}/ws`,
      appVersion: "0.20.2",
    });
    await client.connect();
    onTestFinished(() => client.close());
    await client.installDirectoryPlugin(fileURLToPath(new URL("../", import.meta.url)));
    const cwd = join(directory, "design");
    await mkdir(cwd);
    const workspace = (await client.createWorkspace({ source: { kind: "directory", path: cwd } }))
      .workspace!;
    const rpc = (name: string, input: object) => client.invokePluginRpc(plugin, name, input);
    const document = draft("Coverage review");
    const producer = document.nodes.find((n) => n.id === "role")!;
    producer.data.label = "Measure coverage";
    document.nodes.push({
      ...producer,
      id: "review",
      data: { label: "Review coverage" },
      position: { x: 524, y: 80 },
    });
    document.nodes.find((n) => n.id === "end")!.position.x = 796;
    document.lines[1]!.target = "review";
    document.lines.push({
      ...document.lines[1]!,
      id: "review-end",
      source: "review",
      target: "end",
    });
    const edited = workflowRead.output.parse(await rpc("workflow.import", { document }));
    const disposable = [];
    for (const name of ["Draft A", "Draft B"]) {
      disposable.push(
        workflowRead.output.parse(await rpc("workflow.import", { document: draft(name) })),
      );
    }
    const browser = await chromium.launch({
      executablePath,
      headless: true,
      args: ["--no-sandbox"],
    });
    onTestFinished(() => browser.close());
    const page = await browser.newPage({ viewport: { width: 1440, height: 820 } });
    page.setDefaultTimeout(6000);
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await page.exposeFunction("hostCall", (endpoint: string, args: object) =>
      rpc(dshWorkbenchCall.name, { endpoint, args }),
    );
    const address = "http://paseo-workflow-editor.test/";
    await page.route(address, (route) =>
      route.fulfill({
        contentType: "text/html",
        body: '<style>*{box-sizing:border-box}body{margin:0}iframe{width:100vw;height:100vh;border:0;display:block}</style><iframe title="Workflow editor" sandbox="allow-scripts"></iframe>',
      }),
    );
    await page.goto(address);
    await page.evaluate(
      ({ html, script, workspaceId, templateId, channel }) => {
        const frame = document.querySelector("iframe")!;
        const workers = new Map<number, Worker>();
        const post = (type: string, data: object = {}) =>
          frame.contentWindow!.postMessage({ channel, type, ...data }, "*");
        function routingWorker(workerId: number) {
          let worker = workers.get(workerId);
          if (!worker) {
            worker = new Worker(
              URL.createObjectURL(new Blob([script], { type: "text/javascript" })),
              { type: "module" },
            );
            workers.set(workerId, worker);
            worker.addEventListener("message", (event) =>
              post("routeResult", { workerId, result: event.data }),
            );
            worker.addEventListener("error", () => post("routeError", { workerId }));
          }
          return worker;
        }
        window.addEventListener("message", async ({ source, data }) => {
          if (source !== frame.contentWindow || data?.channel !== channel) return;
          if (data.type === "ready") {
            post("context", {
              language: "en",
              sessionId: "",
              workspaceId,
              templateId,
              conversations: [],
            });
            post("theme", {
              colors: {
                surface0: "#ffffff",
                surface1: "#f6f7f8",
                surface2: "#eeeff1",
                border: "#d4d7dc",
                foreground: "#242629",
                foregroundMuted: "#666a71",
                accent: "#20694a",
              },
            });
          } else if (data.type === "call") {
            const call = Reflect.get(window, "hostCall") as (
              e: string,
              a: object,
            ) => Promise<{ ok: boolean; value: unknown; message?: string }>;
            try {
              const result = await call(data.endpoint, data.args);
              post(result.ok ? "result" : "error", { id: data.id, ...result });
            } catch (error) {
              post("error", { id: data.id, message: String(error) });
            }
          } else if (data.type === "route") {
            routingWorker(data.workerId).postMessage(data.payload, []);
          } else if (data.type === "stopRoute") {
            workers.get(data.workerId)?.terminate();
            workers.delete(data.workerId);
          }
        });
        frame.srcdoc = html;
      },
      {
        html: workbenchHtml,
        script: routingWorkerScript,
        workspaceId: workspace.id,
        templateId: edited.id,
        channel: workbenchChannel,
      },
    );
    const frame = page.frameLocator("iframe");
    const inspector = frame.locator(".wf-inspector");
    const rightToggle = frame.locator(
      '.paseo-titlebar-right button[aria-controls="paseo-workflow-inspector"]',
    );
    const workflowName = inspector.getByRole("textbox", { name: "Name", exact: true });
    await workflowName.waitFor();
    expect(await workflowName.inputValue()).toBe(edited.name);
    const rail = frame.locator(".wf-docrail");
    await rail.getByRole("button", { name: "Select", exact: true }).click();
    for (const template of disposable) {
      await rail.getByRole("checkbox", { name: new RegExp(template.name) }).click();
    }
    await rail.getByRole("button", { name: "Delete (2)" }).click();
    const deletion = frame.getByRole("dialog", { name: "Delete 2 workflow templates?" });
    await deletion.getByRole("button", { name: "Confirm deletion" }).click();
    await deletion.waitFor({ state: "hidden" });
    expect(await workflowName.inputValue()).toBe(edited.name);
    const libraryTabs = frame.locator(".wf-lib-tabs");
    expect(await libraryTabs.evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
    const activeLibrary = libraryTabs.getByRole("tab", { selected: true });
    const firstLabel = await activeLibrary.getAttribute("aria-label");
    await activeLibrary.press("ArrowRight");
    expect(await activeLibrary.getAttribute("aria-label")).not.toBe(firstLabel);
    await activeLibrary.press("ArrowLeft");
    expect(await activeLibrary.getAttribute("aria-label")).toBe(firstLabel);
    const group = frame.locator(".wf-docrail .wf-docgroup").first();
    const entry = frame.locator(".wf-docrail .wf-docgroup ~ .wf-docitem").first();
    expect(await group.evaluate((el) => getComputedStyle(el).animationName)).toBe("none");
    expect(await entry.evaluate((el) => getComputedStyle(el).animationName)).toBe(
      "paseo-list-entry",
    );
    await page.emulateMedia({ reducedMotion: "reduce" });
    expect(await entry.evaluate((el) => getComputedStyle(el).animationName)).toBe("none");
    await page.emulateMedia({ reducedMotion: "no-preference" });
    await workflowName.focus();
    await frame
      .locator(".paseo-titlebar-right")
      .getByRole("button", { name: "Schedules" })
      .waitFor();
    expect(await rightToggle.getAttribute("aria-expanded")).toBe("true");
    await inspector.locator(".wf-inspector__collapse").click();
    await inspector.waitFor({ state: "hidden" });
    expect(await rightToggle.getAttribute("aria-label")).toBe("Expand right sidebar");
    expect(await rightToggle.evaluate((element) => element === document.activeElement)).toBe(true);
    await rightToggle.press("Enter");
    await workflowName.waitFor();
    expect(await workflowName.inputValue()).toBe(edited.name);
    expect(await rightToggle.getAttribute("aria-label")).toBe("Collapse right sidebar");
    await rightToggle.press("Space");
    await inspector.waitFor({ state: "hidden" });
    await rightToggle.click();
    expect(await workflowName.inputValue()).toBe(edited.name);

    const nodeCard = (id: string) => frame.locator(`[data-wf-node-id="${id}"] .wf-node`).first();
    await nodeCard("role").click();
    const roleName = inspector
      .getByTestId("paseo-role-node-settings")
      .locator('input[type="text"]');
    expect(await roleName.first().inputValue()).toBe("Measure coverage");
    await frame.locator(".wf-canvas").click({ position: { x: 9, y: 70 } });
    await expect.poll(() => rightToggle.getAttribute("aria-expanded")).toBe("false");
    await rightToggle.click();
    expect(await workflowName.inputValue()).toBe(edited.name);

    async function selectChoice(label: string, value: string) {
      await inspector.getByRole("combobox", { name: label, exact: true }).click();
      await frame.getByRole("option", { name: value, exact: true }).click();
    }
    async function editPorts(id: string, direction: "Input" | "Output", name: string) {
      await nodeCard(id).click();
      await inspector.getByRole("button", { name: "Inputs and outputs", exact: true }).click();
      await inspector
        .getByRole("button", { name: "Add " + direction.toLowerCase(), exact: true })
        .click();
      await inspector.getByRole("textbox", { name: direction + " name 1" }).fill(name);
      await selectChoice("Data type 1", "number");
      await inspector.getByRole("button", { name: "Save changes", exact: true }).click();
      await expect
        .poll(async () => JSON.stringify(await rpc("workflow.read", { id: edited.id })))
        .toContain('"name":"' + name + '","type":"number"');
    }
    await editPorts("role", "Output", "score");
    await editPorts("review", "Input", "measured");
    await frame.locator('.wf-canvas[data-routing="ready"]').waitFor();
    const edgeHit = frame.locator('g[data-edge-id="role-end"] .wf-graph__edge-hit');
    const point = await edgeHit.evaluate((path: SVGPathElement) => {
      const middle = path.getPointAtLength(path.getTotalLength() / 2);
      const location = middle.matrixTransform(path.getScreenCTM()!);
      return { x: location.x, y: location.y };
    });
    await page.mouse.click(point.x, point.y);
    await inspector.getByRole("button", { name: "Port connection", exact: true }).click();
    await selectChoice("Output ports", "score · number");
    expect(await inspector.getByRole("alert").textContent()).toContain("targetPort");
    await selectChoice("Input ports", "measured · number");
    await inspector.getByRole("button", { name: "Properties", exact: true }).click();
    const condition = inspector.getByRole("combobox").filter({ hasText: /unconditional|default/i });
    await condition.click();
    await frame.getByRole("option", { name: "Conditional route", exact: true }).click();
    await inspector.getByRole("textbox").fill("score");
    await inspector.getByRole("button", { name: "Save changes", exact: true }).click();
    const read = async () =>
      workflowRead.output.parse(await rpc("workflow.read", { id: edited.id }));
    await expect
      .poll(async () => (await read()).lines.find((line) => line.id === "role-end"))
      .toMatchObject({
        sourcePort: "score",
        targetPort: "measured",
        condition: { type: "content", label: "score" },
      });
    const templateDir = join(
      daemon.paseoHome,
      "plugin-data",
      plugin,
      "workbench",
      "flow-templates",
    );
    for (const [id, name] of [
      [DEFAULT_UVM_WAVEFORM_WORKFLOW_ID, "UVM Verification & Waveform Debug Flow (Default)"],
      [DEFAULT_CDV_VCS_WORKFLOW_ID, "Coverage-Driven UVM & Checker Witness Flow (Default)"],
    ] as const) {
      await writeFile(
        join(templateDir, id + ".json"),
        JSON.stringify({ ...draft(name), id, revision: 1 }),
      );
    }
    const customized = { ...draft("Local DFT review"), id: DEFAULT_DFT_WORKFLOW_ID, revision: 2 };
    await writeFile(join(templateDir, customized.id + ".json"), JSON.stringify(customized));
    expect((await client.reloadPlugin(plugin)).status).toBe("running");
    for (const template of disposable) {
      await expect(rpc("workflow.read", { id: template.id })).rejects.toThrow(/not found/i);
    }
    for (const [id, count] of [
      [DEFAULT_UVM_WAVEFORM_WORKFLOW_ID, 7],
      [DEFAULT_CDV_VCS_WORKFLOW_ID, 8],
    ] as const) {
      const template = workflowRead.output.parse(await rpc("workflow.read", { id }));
      expect(template.nodes).toHaveLength(count);
      expect(() => compile(template)).not.toThrow();
      expect(template.lines.map((edge) => edge.condition?.type)).toEqual(
        expect.arrayContaining(["pass", "fail"]),
      );
      const ports = template.nodes.flatMap((node) => Object.values(node.data.ports ?? {}).flat());
      expect(ports).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ name: "result", type: "json" }),
          expect.objectContaining({ name: "setup", type: "json" }),
        ]),
      );
    }
    expect(await rpc("workflow.read", { id: customized.id })).toMatchObject(customized);
    await page.locator("iframe").evaluate((iframe: HTMLIFrameElement, html) => {
      iframe.srcdoc = html;
    }, workbenchHtml);
    await nodeCard("role").click();
    await inspector.getByRole("button", { name: "Inputs and outputs", exact: true }).click();
    expect(await inspector.getByRole("textbox", { name: "Output name 1" }).inputValue()).toBe(
      "score",
    );
    await page.screenshot({ animations: "disabled", path: join(screenshots, "desktop-light.png") });
    await page.evaluate(
      (channel) =>
        document.querySelector("iframe")!.contentWindow!.postMessage(
          {
            channel,
            type: "theme",
            colors: {
              surface0: "#17191c",
              surface1: "#202327",
              surface2: "#2c3036",
              foreground: "#eeeeef",
              foregroundMuted: "#a7abb1",
              border: "#3a4048",
              accent: "#86c9ad",
              accentForeground: "#111813",
            },
          },
          "*",
        ),
      workbenchChannel,
    );
    await expect
      .poll(() => frame.locator("html").evaluate((el) => getComputedStyle(el).colorScheme))
      .toBe("dark");
    await expect
      .poll(() =>
        frame
          .locator(".wf-docitem__label")
          .first()
          .evaluate((el) => getComputedStyle(el).color),
      )
      .toBe("rgb(238, 238, 239)");
    await expect
      .poll(() =>
        frame
          .locator(".wf-toolbar .wf-btn.is-primary")
          .first()
          .evaluate((el) => getComputedStyle(el).backgroundColor),
      )
      .toBe("rgb(134, 201, 173)");
    await page.screenshot({ animations: "disabled", path: join(screenshots, "desktop-dark.png") });
    await page.setViewportSize({ width: 390, height: 740 });
    await frame.locator(".wf-mobile-nav button").nth(1).click();
    await expect.poll(() => rightToggle.getAttribute("aria-expanded")).toBe("false");
    await rightToggle.click();
    await expect.poll(() => rightToggle.getAttribute("aria-expanded")).toBe("true");
    expect(await inspector.getByRole("textbox", { name: "Output name 1" }).isVisible()).toBe(true);
    await page.emulateMedia({ reducedMotion: "reduce" });
    expect(await inspector.evaluate((el) => getComputedStyle(el).animationDuration)).toBe("0s");
    expect(await frame.locator("body").evaluate((el) => el.scrollWidth <= innerWidth)).toBe(true);
    const footer = inspector.locator(".wf-inspector__footer");
    expect(await footer.locator(".wf-inspector__collapse svg").isVisible()).toBe(true);
    expect(
      await footer.evaluate((element) => {
        const buttons = Array.from(element.querySelectorAll(":scope > button"));
        return buttons.every((button) => {
          const box = button.getBoundingClientRect();
          return box.height >= 44 && box.right <= innerWidth && box.bottom <= innerHeight;
        });
      }),
    ).toBe(true);
    await page.screenshot({
      animations: "disabled",
      path: join(screenshots, "narrow-properties.png"),
    });
    await rightToggle.click();
    await expect.poll(() => rightToggle.getAttribute("aria-expanded")).toBe("false");
    await frame.locator(".wf-mobile-nav button").nth(1).click();
    await page.screenshot({ animations: "disabled", path: join(screenshots, "narrow-canvas.png") });
    const provider = Object.hasOwn(createTestAgentClients(), "agent_core") ? "agent_core" : "codex";
    await client.refreshProvidersSnapshot({ cwd, providers: [provider] });
    const started = workflowStart.output.parse(
      await rpc(workflowStart.name, {
        id: edited.id,
        workspaceId: workspace.id,
        provider: provider + "/gpt-5.4-mini",
        prompt: 'Respond with exactly: {"score":93}',
      }),
    );
    const target = { id: started.id, workspaceId: workspace.id };
    await expect
      .poll(async () => workflowRun.output.parse(await rpc(workflowRun.name, target)), {
        timeout: 15000,
      })
      .toMatchObject({
        status: "completed",
        steps: { role: { outputs: { score: 93 } }, review: { inputs: { measured: 93 } } },
      });
    expect(
      await rpc(workflowProgress.name, { workspaceId: workspace.id, runId: started.id }),
    ).toMatchObject({ completed: 2, total: 2, percent: 100 });

    const agents = createPaseoApi(client).workspaces.ref(workspace.id).agents;
    const config = { provider: provider + "/gpt-5.4-mini" };
    const lead = await agents.create({ title: "Design lead", config });
    const reviewer = await agents.create({ title: "Timing reviewer", parent: lead.id, config });
    await agents.create({ title: "Logic reviewer", parent: lead.id, config });
    const checker = await agents.create({ title: "Timing checker", parent: reviewer.id, config });
    await page.setViewportSize({ width: 1440, height: 820 });
    await page.evaluate(
      ({ channel, workspaceId, sessionId }) =>
        document
          .querySelector("iframe")!
          .contentWindow!.postMessage(
            { channel, type: "context", language: "en", workspaceId, sessionId, conversations: [] },
            "*",
          ),
      { channel: workbenchChannel, workspaceId: workspace.id, sessionId: lead.id },
    );
    await frame.getByRole("tab", { name: "Team management", exact: true }).click();
    const lineage = frame.locator('[data-team-view="lineage"]');
    const selected = lineage.locator(".wf-node.is-selected");
    await nodeCard(reviewer.id).click();
    const inspectorDetails = frame.getByRole("complementary", { name: "Diagram items" });
    await expect
      .poll(async () =>
        inspectorDetails
          .getByRole("button", { name: /Timing reviewer/ })
          .getAttribute("aria-pressed"),
      )
      .toBe("true");
    expect(await selected.textContent()).toContain("Timing reviewer");
    await nodeCard(checker.id).click();
    expect(await selected.count()).toBe(1);
    expect(await selected.textContent()).toContain("Timing checker");

    async function edgeColors(generation: number) {
      return lineage.locator(`[data-lineage-generation="${generation}"]`).evaluateAll((paths) =>
        paths.map((path) => {
          const markerId = path.getAttribute("marker-end")?.slice(5, -1);
          const arrow = markerId && document.getElementById(markerId)?.querySelector("path");
          return {
            stroke: getComputedStyle(path).stroke,
            fill: arrow ? getComputedStyle(arrow).fill : null,
          };
        }),
      );
    }
    async function checkPalette() {
      const first = await edgeColors(1);
      const second = await edgeColors(2);
      expect(first).toHaveLength(2);
      expect(second).toHaveLength(1);
      expect(first[0]).toEqual(first[1]);
      for (const { stroke, fill } of [...first, ...second]) expect(stroke).toBe(fill);
      expect(first[0]!.stroke).not.toBe(second[0]!.stroke);
      const legend = lineage.getByLabel("Lineage generations");
      expect(await legend.textContent()).toContain("Generation 1");
      expect(await legend.textContent()).toContain("Generation 2");
      const swatches = await legend
        .locator(".wf-legend-line")
        .evaluateAll((lines) => lines.map((line) => getComputedStyle(line).stroke));
      expect(swatches).toEqual([first[0]!.stroke, second[0]!.stroke]);
      return first[0]!.stroke;
    }
    await expect.poll(async () => (await edgeColors(1)).length).toBe(2);
    const darkStroke = await checkPalette();
    await page.screenshot({ animations: "disabled", path: join(screenshots, "lineage-dark.png") });
    await page.evaluate(
      (channel) =>
        document.querySelector("iframe")!.contentWindow!.postMessage(
          {
            channel,
            type: "theme",
            colors: {
              surface0: "#ffffff",
              surface1: "#f6f7f8",
              surface2: "#eeeff1",
              border: "#d4d7dc",
              foreground: "#242629",
              foregroundMuted: "#666a71",
              accent: "#20694a",
            },
          },
          "*",
        ),
      workbenchChannel,
    );
    await expect
      .poll(() => frame.locator("html").evaluate((el) => getComputedStyle(el).colorScheme))
      .toBe("light");
    expect(await checkPalette()).not.toBe(darkStroke);
    await page.screenshot({ animations: "disabled", path: join(screenshots, "lineage-light.png") });
    expect(errors).toEqual([]);
  },
  120000,
);
