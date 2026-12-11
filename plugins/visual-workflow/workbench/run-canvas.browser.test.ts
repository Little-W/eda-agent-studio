import { chromium } from "playwright";
import { expect, onTestFinished, test } from "vitest";
import { workbenchHtml } from "../client/generated/dsh-workbench.gen.js";
import { routingWorkerScript } from "../client/generated/routing-worker.gen.js";
import { workbenchChannel } from "../shared/dsh-workbench.js";

const executablePath = process.env.PASEO_WORKFLOW_BROWSER;

test.skipIf(!executablePath)(
  "centers the current node without zooming, keeps nodes fixed, and supports panning and fitting",
  async () => {
    const browser = await chromium.launch({ executablePath, args: ["--no-sandbox"] });
    onTestFinished(() => browser.close());
    const page = await browser.newPage({ viewport: { width: 1240, height: 520 } });
    page.setDefaultTimeout(7000);
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    const address = "http://paseo-workbench.test/";
    await page.route(address, (route) =>
      route.fulfill({
        contentType: "text/html",
        body: '<style>body{margin:0}iframe{width:100vw;height:100vh;border:0;display:block}</style><iframe title="Workflow run" sandbox="allow-scripts"></iframe><output hidden></output>',
      }),
    );
    await page.goto(address);
    const label = "运行顶层 Lint、CDC/RDC 与集成初检";
    const nodes = [
      { id: "start", kind: "start", position: { x: 0, y: 140 }, data: {} },
      { id: "review", kind: "agent", position: { x: 320, y: 140 }, data: { label } },
      { id: "repair", kind: "agent", position: { x: 640, y: 290 }, data: { label: "修订" } },
      { id: "end", kind: "end", position: { x: 970, y: 70 }, data: {} },
      {
        id: "far-reference",
        kind: "proxy",
        proxySourceId: "far",
        position: { x: 1320, y: 70 },
        data: { label: "检查产物引用" },
      },
      { id: "far", kind: "task", position: { x: 2720, y: 180 }, data: { label: "检查产物" } },
    ];
    const line = (source: string, target: string, type?: string) => ({
      id: `${source}-${target}`,
      source,
      target,
      sourceHandle: "flow-out",
      targetHandle: "flow-in",
      condition: type ? { type } : undefined,
    });
    await page.evaluate(
      ({ html, channel, script, graph }) => {
        const frame = document.querySelector("iframe")!;
        const actions = document.querySelector("output")!;
        const workers = new Map<number, Worker>();
        const url = URL.createObjectURL(new Blob([script], { type: "text/javascript" }));
        const post = (type: string, data: object) =>
          frame.contentWindow!.postMessage({ channel, type, ...data }, "*");
        const nodeStates = {
          start: { status: "ok" },
          review: { status: "pending" },
          repair: { status: "fail" },
          end: { status: "pending" },
          "far-reference": { status: "running" },
          far: { status: "running" },
        };
        let selected: string | undefined;
        let current = graph;
        let firstReply: (() => void) | undefined;
        let release = false;
        let failOnce = true;
        const render = () =>
          post("runCanvas", { graph: current, nodeStates, selected, language: "zh" });
        function workerFor(workerId: number) {
          let worker = workers.get(workerId);
          if (!worker) {
            worker = new Worker(url, { type: "module" });
            worker.addEventListener("message", (event) => {
              actions.dataset.routed = "true";
              const reply = () => post("routeResult", { workerId, result: event.data });
              if (release) reply();
              else firstReply = reply;
            });
            workers.set(workerId, worker);
          }
          return worker;
        }
        window.addEventListener("message", ({ source, data }) => {
          if (source !== frame.contentWindow || data?.channel !== channel) return;
          switch (data.type) {
            case "ready":
              render();
              break;
            case "previewNodeSelect":
              actions.dataset.selected = data.nodeId;
              selected = data.nodeId;
              render();
              break;
            case "route":
              actions.dataset.requests = String(Number(actions.dataset.requests ?? 0) + 1);
              if (data.payload.documentKey === "retry-run" && failOnce) {
                failOnce = false;
                post("routeError", { workerId: data.workerId });
                break;
              }
              workerFor(data.workerId).postMessage(data.payload, []);
              break;
            case "stopRoute":
              workers.get(data.workerId)?.terminate();
              workers.delete(data.workerId);
              break;
            default:
              actions.dataset.unexpected = data.type;
          }
        });
        window.addEventListener("release-route", () => {
          release = true;
          firstReply?.();
        });
        window.addEventListener("switch-run", (event) => {
          current = { ...graph, id: (event as CustomEvent<string>).detail };
          render();
        });
        window.addEventListener("refresh", () => {
          nodeStates.review.status = "ok";
          nodeStates.far.status = "ok";
          nodeStates["far-reference"].status = "ok";
          render();
        });
        frame.srcdoc = html;
      },
      {
        html: workbenchHtml,
        script: routingWorkerScript,
        channel: workbenchChannel,
        graph: {
          id: "run-1",
          mode: "mode1",
          nodes,
          lines: [
            line("start", "review"),
            line("review", "end", "pass"),
            line("review", "repair", "fail"),
            line("repair", "review", "content"),
          ],
        },
      },
    );
    const frame = page.frameLocator("iframe");
    const canvas = frame.locator(".wf-canvas");
    await canvas.waitFor();
    await page.waitForFunction(() => document.querySelector("output")?.dataset.routed === "true");
    expect(await canvas.getAttribute("data-routing")).toBe("pending");
    expect(await frame.locator("[data-edge-id] path.wf-graph__edge").count()).toBe(0);
    await frame.getByText("正在计算连线…", { exact: true }).waitFor();
    await page.evaluate(() => window.dispatchEvent(new Event("release-route")));
    await frame.locator('.wf-canvas[data-routing="ready"]').waitFor();
    for (const [edge, channel] of [
      ["review-end", "pass"],
      ["review-repair", "fail"],
      ["repair-review", "content"],
    ]) {
      const path = frame.locator(`[data-edge-id="${edge}"] path.wf-graph__edge`);
      const result = await path.evaluate((element: SVGPathElement) => {
        const marker = element.getAttribute("marker-end")?.match(/#(.+)\)/)?.[1];
        const end = element.getPointAtLength(element.getTotalLength());
        const target = element
          .closest("[data-edge-id]")!
          .getAttribute("data-edge-id")!
          .split("-")[1];
        const node = document.querySelector<HTMLElement>(`[data-wf-node-id="${target}"]`)!;
        const x = parseFloat(node.style.left);
        const y = parseFloat(node.style.top);
        const w = parseFloat(node.style.width);
        const h = parseFloat(node.style.height);
        return {
          marker,
          distance: Math.hypot(
            Math.max(x - end.x, 0, end.x - x - w),
            Math.max(y - end.y, 0, end.y - y - h),
          ),
          markerExists: Boolean(marker && document.getElementById(marker)),
        };
      });
      expect(result.marker).toMatch(new RegExp(`-wf-arrow-${channel}$`));
      expect(result.markerExists).toBe(true);
      expect(result.distance).toBeLessThan(20);
    }
    const viewport = () =>
      frame.locator(".wf-graph__stage").evaluate((node: HTMLElement) => node.style.transform);
    const center = await canvas.boundingBox();
    const active = await frame.locator('[data-wf-node-id="far"]').boundingBox();
    if (!center || !active) throw new Error("The current node is not rendered.");
    expect(active.x + active.width / 2).toBeCloseTo(center.x + center.width / 2, 0);
    expect(active.y + active.height / 2).toBeCloseTo(center.y + center.height / 2, 0);
    expect(await viewport()).toContain("scale(0.8)");
    const fit = frame.getByRole("button", { name: "适应窗口" });
    await fit.click();
    const start = await viewport();
    expect(start).not.toContain("scale(0.8)");
    const bounds = (await canvas.boundingBox())!;
    await page.mouse.move(bounds.x + 80, bounds.y + bounds.height - 100);
    await page.mouse.down();
    await page.mouse.move(bounds.x + 235, bounds.y + bounds.height - 55, { steps: 12 });
    await page.mouse.up();
    expect(await viewport()).not.toBe(start);
    await fit.click();
    expect(await viewport()).toBe(start);
    const node = frame.getByRole("button", { name: label });
    const before = (await node.boundingBox())!;
    const position = () => node.evaluate((element: HTMLElement) => element.style.top);
    const originalY = await position();
    await page.mouse.move(before.x + before.width / 2, before.y + before.height / 2);
    await page.mouse.down();
    await page.mouse.move(before.x + before.width / 2, before.y + before.height / 2 + 34, {
      steps: 12,
    });
    await page.mouse.up();
    expect(await position()).toBe(originalY);
    expect(await viewport()).toBe(start);
    expect(await page.locator("output").getAttribute("data-selected")).toBeNull();
    await node.click();
    expect(await page.locator("output").getAttribute("data-selected")).toBe("review");
    const panned = await viewport();
    await frame.locator('.wf-canvas[data-routing="ready"]').waitFor();
    const requests = await page.locator("output").getAttribute("data-requests");
    await page.evaluate(() => window.dispatchEvent(new Event("refresh")));
    await frame.locator('[data-wf-node-id="review"][data-run-status="ok"]').waitFor();
    expect(await page.locator("output").getAttribute("data-requests")).toBe(requests);
    expect(await viewport()).toBe(panned);
    expect(await position()).toBe(originalY);
    expect(await node.getAttribute("aria-pressed")).toBe("true");

    await page.setViewportSize({ width: 390, height: 520 });
    await fit.click();
    const narrow = (await canvas.boundingBox())!;
    for (const id of ["start", "far"]) {
      const box = (await frame.locator(`[data-wf-node-id="${id}"]`).boundingBox())!;
      expect(box.x).toBeGreaterThan(narrow.x);
      expect(box.x + box.width).toBeLessThan(narrow.x + narrow.width);
    }
    const path = frame.locator('[data-edge-id="review-end"] path.wf-graph__edge');
    const previousPath = await path.getAttribute("d");
    await page.evaluate(() =>
      window.dispatchEvent(new CustomEvent("switch-run", { detail: "retry-run" })),
    );
    await frame.locator('.wf-canvas[data-routing="preview"]').waitFor();
    expect(await path.count()).toBe(1);
    await frame.getByRole("button", { name: "重新计算" }).click();
    await frame.locator('.wf-canvas[data-routing="ready"]').waitFor();
    const requestCount = await page.locator("output").getAttribute("data-requests");
    await page.evaluate(() =>
      window.dispatchEvent(new CustomEvent("switch-run", { detail: "run-1" })),
    );
    await frame.locator('[data-run-canvas-id="run-1"] .wf-canvas[data-routing="ready"]').waitFor();
    expect(await path.getAttribute("d")).toBe(previousPath);
    expect(await page.locator("output").getAttribute("data-requests")).toBe(requestCount);
    expect(await page.locator("output").getAttribute("data-unexpected")).toBeNull();
    expect(errors).toEqual([]);
  },
  30_000,
);
