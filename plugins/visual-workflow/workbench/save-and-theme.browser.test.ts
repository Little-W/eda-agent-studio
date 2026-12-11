import { chromium } from "playwright";
import { expect, onTestFinished, test } from "vitest";
import { themedWorkbenchDocument } from "../client/workbench-frame-document.js";
import { draft } from "../server/graphs.js";
import { workbenchChannel } from "../shared/dsh-workbench.js";

const executablePath = process.env.PASEO_WORKFLOW_BROWSER;
const dark = {
  surface0: "#17191c",
  surface1: "#202327",
  surface2: "#2c3036",
  border: "#3a4048",
  foreground: "#eeeeef",
  foregroundMuted: "#a7abb1",
  accent: "#86c9ad",
  accentForeground: "#111813",
  statusSuccess: "#86c9ad",
  statusWarning: "#e3c087",
  statusDanger: "#ed8f89",
};

async function browserPage(javaScriptEnabled = true) {
  const browser = await chromium.launch({ executablePath, args: ["--no-sandbox"] });
  onTestFinished(() => browser.close());
  return browser.newPage({ viewport: { width: 1280, height: 800 }, javaScriptEnabled });
}

test.skipIf(!executablePath)(
  "paints the host palette before the workbench script starts",
  async () => {
    const page = await browserPage(false);
    await page.setContent(themedWorkbenchDocument(dark).replace(/<script>.*?<\/script>/s, ""));
    const paint = await page.locator("body").evaluate((body) => ({
      document: getComputedStyle(document.documentElement).backgroundColor,
      body: getComputedStyle(body).backgroundColor,
      workbench: body.querySelector("#workbench")?.childElementCount,
    }));
    expect(paint).toEqual({
      document: "rgb(23, 25, 28)",
      body: "rgb(23, 25, 28)",
      workbench: 0,
    });
  },
);

test.skipIf(!executablePath)(
  "preserves a template draft after the save is stopped or has no reply, then saves and reopens it",
  async () => {
    const page = await browserPage();
    await page.clock.install();
    let template = draft("Source template");
    const destination = draft("Destination template");
    let saves = 0;
    const delayed: Array<() => void> = [];
    await page.exposeFunction("callWorkbench", async (endpoint: string, args: typeof template) => {
      if (endpoint === "listFlowTemplates") return { value: [template, destination] };
      if (endpoint !== "putFlowTemplate") return { value: [] };
      saves++;
      const result = { ...args, revision: template.revision + 1 };
      if (saves <= 2) {
        await new Promise<void>((resolve) => delayed.push(resolve));
      } else {
        template = result;
      }
      return { value: result };
    });
    await page.setContent('<iframe style="width:100%;height:97vh"></iframe>');
    await page.evaluate(
      ({ channel, html, templateId }) => {
        const frame = document.querySelector("iframe")!;
        const post = (type: string, payload: object) =>
          frame.contentWindow!.postMessage({ channel, type, ...payload }, "*");
        window.addEventListener("message", async ({ source, data }) => {
          if (source !== frame.contentWindow || data?.channel !== channel) return;
          if (data.type === "ready") {
            post("context", {
              language: "en",
              sessionId: "",
              workspaceId: "workspace",
              templateId,
              conversations: [],
            });
          }
          if (data.type === "call") {
            const call = Reflect.get(window, "callWorkbench");
            const result = await call(data.endpoint, data.args?.template);
            post("result", { id: data.id, ...result });
          }
          if (data.type === "route") post("routeError", { workerId: data.workerId });
        });
        frame.srcdoc = html;
      },
      { channel: workbenchChannel, html: themedWorkbenchDocument(dark), templateId: template.id },
    );

    const frame = page.frameLocator("iframe");
    const name = frame.locator(".wf-inspector").getByRole("textbox", { name: "Name", exact: true });
    const destinationRow = frame.getByRole("button", { name: /Destination template/ });
    const confirm = frame.getByRole("dialog", { name: "Unsaved canvas changes" });
    const save = confirm.getByRole("button", { name: "Save changes" });
    const keep = confirm.getByRole("button", { name: "Keep draft" });
    const changed = "Source template edited";
    await name.fill(changed);
    await destinationRow.click();
    await save.click();
    await expect.poll(() => saves).toBe(1);
    await keep.click();
    await confirm.waitFor({ state: "hidden" });
    delayed[0]!();
    expect(await name.inputValue()).toBe(changed);

    await destinationRow.click();
    await save.click();
    await expect.poll(() => saves).toBe(2);
    await page.clock.fastForward(12_100);
    await confirm.getByRole("alert").waitFor();
    expect(await save.isEnabled()).toBe(true);
    delayed[1]!();
    expect(await name.inputValue()).toBe(changed);

    await save.click();
    await confirm.waitFor({ state: "hidden" });
    expect(await name.inputValue()).toBe(destination.name);
    expect(template.name).toBe(changed);
    await frame.getByRole("button", { name: new RegExp(changed) }).click();
    expect(await name.inputValue()).toBe(changed);
  },
  30_000,
);
