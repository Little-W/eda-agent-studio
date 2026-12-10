import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";
import { expect, onTestFinished, test } from "vitest";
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
  "edits named ports and a conditional edge, reopens the canvas and executes its saved configuration",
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
    await page.setContent(
      '<style>*{box-sizing:border-box}body{margin:0}iframe{width:100vw;height:100vh;border:0;display:block}</style><iframe title="Workflow editor"></iframe>',
    );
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
    const nodeCard = (id: string) => frame.locator(`[data-wf-node-id="${id}"] .wf-node`).first();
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
    await page.screenshot({ animations: "disabled", path: join(screenshots, "desktop-dark.png") });
    await page.setViewportSize({ width: 390, height: 740 });
    await frame.locator(".wf-mobile-nav button").last().click();
    expect(await inspector.getByRole("textbox", { name: "Output name 1" }).isVisible()).toBe(true);
    await page.emulateMedia({ reducedMotion: "reduce" });
    expect(await inspector.evaluate((el) => getComputedStyle(el).animationDuration)).toBe("0s");
    expect(await frame.locator("body").evaluate((el) => el.scrollWidth <= innerWidth)).toBe(true);
    await page.screenshot({
      animations: "disabled",
      path: join(screenshots, "narrow-properties.png"),
    });
    await frame.locator(".wf-mobile-nav button").nth(1).click();
    await page.screenshot({ animations: "disabled", path: join(screenshots, "narrow-canvas.png") });
    expect(errors).toEqual([]);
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
  },
  120000,
);
