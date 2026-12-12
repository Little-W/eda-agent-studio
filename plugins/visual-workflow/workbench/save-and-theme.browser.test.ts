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

async function mount(page: Awaited<ReturnType<typeof browserPage>>, target: string, locale = "en") {
  await page.setContent('<iframe style="width:100%;height:97vh"></iframe>');
  await page.evaluate(
    ({ channel, html, templateId, language }) => {
      const frame = document.querySelector("iframe")!;
      const post = (type: string, payload: object) =>
        frame.contentWindow!.postMessage({ channel, type, ...payload }, "*");
      window.addEventListener("message", async ({ source, data }) => {
        if (source !== frame.contentWindow || data?.channel !== channel) return;
        if (data.type === "ready") {
          post("context", {
            language,
            sessionId: "",
            workspaceId: "workspace",
            templateId,
            conversations: [],
          });
        }
        if (data.type === "call") {
          const call = Reflect.get(window, "callWorkbench");
          const result = await call(data.endpoint, data.args);
          post(result.message ? "error" : "result", { id: data.id, ...result });
        }
        if (data.type === "route") post("routeError", { workerId: data.workerId });
      });
      frame.srcdoc = html;
    },
    {
      channel: workbenchChannel,
      html: themedWorkbenchDocument(dark),
      templateId: target,
      language: locale,
    },
  );

  return page.frameLocator("iframe");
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
    await page.exposeFunction(
      "callWorkbench",
      async (endpoint: string, args: { template: typeof template }) => {
        if (endpoint === "listFlowTemplates") return { value: [template, destination] };
        if (endpoint !== "putFlowTemplate") return { value: [] };
        saves++;
        const result = { ...args.template, revision: template.revision + 1 };
        if (saves <= 2) {
          await new Promise<void>((resolve) => delayed.push(resolve));
        } else {
          template = result;
        }
        return { value: result };
      },
    );
    const frame = await mount(page, template.id);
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

test.skipIf(!executablePath)(
  "confirms workflow deletion and retries only failed selections",
  async () => {
    const page = await browserPage();
    page.setDefaultTimeout(6000);
    const current = draft("Keep this template");
    const a = draft("Remove Alpha");
    const b = draft("Remove Beta");
    const builtin = { ...draft("Built-in DFT"), id: "tpl-builtin-dft-7stage-flow" };
    let templates = [current, a, b, builtin];
    const requests: { id: string; revision: number }[] = [];
    let rejectBeta = true;
    await page.exposeFunction("callWorkbench", (endpoint: string, args: typeof a) => {
      if (endpoint === "listFlowTemplates") return { value: templates };
      if (endpoint !== "deleteFlowTemplate") return { value: [] };
      requests.push(args);
      if (args.id === b.id && rejectBeta) {
        rejectBeta = false;
        return { message: "Template changed" };
      }
      templates = templates.filter((row) => row.id !== args.id);
      return { value: { deleted: true } };
    });
    const frame = await mount(page, current.id);
    const dialog = frame.getByRole("dialog");
    const inspector = frame.locator(".wf-inspector");
    const remove = inspector.getByRole("button", { name: "Delete item", exact: true });
    await remove.click();
    await dialog.getByText(current.name).waitFor();
    await page.keyboard.press("Escape");
    await dialog.waitFor({ state: "hidden" });
    expect(requests).toEqual([]);
    const rail = frame.locator(".wf-docrail");
    const search = rail.getByRole("searchbox");
    await rail.getByRole("button", { name: "Select", exact: true }).click();
    await rail.getByRole("checkbox", { name: new RegExp(current.name) }).click();
    await search.fill("Remove");
    await rail.getByRole("button", { name: "Select", exact: true }).click();
    await rail.getByRole("button", { name: "Select all" }).click();
    const batch = rail.getByRole("button", { name: "Delete (2)" });
    await batch.click();
    expect(await dialog.locator("li").allTextContents()).toEqual([a.name, b.name]);
    await dialog.getByRole("button", { name: "Cancel" }).click();
    expect(await rail.getByRole("checkbox", { checked: true }).count()).toBe(2);
    expect(requests).toEqual([]);
    await batch.click();
    await dialog.getByRole("button", { name: "Confirm deletion" }).click();
    await dialog.getByText("Template changed").waitFor();
    expect(await rail.getByRole("checkbox", { checked: true }).count()).toBe(1);
    await dialog.getByRole("button", { name: "Retry deletion" }).click();
    await dialog.waitFor({ state: "hidden" });
    expect(requests.map((item) => item.id)).toEqual([a.id, b.id, b.id]);
    expect(requests.map((item) => item.revision)).toEqual([1, 1, 1]);
    await search.clear();
    await rail.getByText(builtin.name).waitFor();
    expect(await inspector.getByRole("textbox", { name: "Name", exact: true }).inputValue()).toBe(
      current.name,
    );
    await remove.click();
    await dialog.getByRole("button", { name: "Confirm deletion" }).click();
    await dialog.waitFor({ state: "hidden" });
    await rail.getByText(current.name).waitFor({ state: "hidden" });
    expect(templates).toEqual([builtin]);
    await rail.getByRole("button", { name: "Select", exact: true }).click();
    await rail.getByRole("button", { name: "Select all" }).click();
    expect(await rail.getByRole("button", { name: "Delete (0)" }).isDisabled()).toBe(true);
    expect(await rail.getByRole("button", { name: "Export (1)" }).isEnabled()).toBe(true);
    await rail.getByRole("button", { name: "Cancel" }).click();
    await rail.getByText(builtin.name).click();
    await expect.poll(() => remove.isDisabled()).toBe(true);
    expect(await dialog.count()).toBe(0);
    expect(requests).toHaveLength(4);
  },
  30_000,
);

test.skipIf(!executablePath)(
  "deletes only selected instances in their owning sessions",
  async () => {
    const page = await browserPage();
    page.setDefaultTimeout(6000);
    const template = draft("保留模板");
    const instances = ["甲", "乙", "丙"].map((name, i) => ({
      name: "测试实例" + name,
      revision: 1,
      mode: "mode1",
      nodes: [],
      lines: [],
      id: i === 2 ? "busy" : "shared",
      sessionId: "session-" + i,
    }));
    const requests: object[] = [];
    await page.exposeFunction("callWorkbench", (endpoint: string, args: object) => {
      if (endpoint === "listFlowTemplates") return { value: [template] };
      if (endpoint === "listWorkflows") return { value: instances };
      if (endpoint === "activeRuns")
        return {
          value: [{ sessionId: "session-2", flowId: "busy", status: "running", runId: "run" }],
        };
      if (endpoint !== "deleteWorkflow") return { value: [] };
      requests.push(args);
      return { value: { deleted: true } };
    });
    await page.setViewportSize({ width: 390, height: 740 });
    const frame = await mount(page, template.id, "zh");
    await frame.locator(".wf-mobile-nav button").first().click();
    const rail = frame.locator(".wf-docrail");
    const dialog = frame.getByRole("dialog");
    await rail.getByText("测试实例甲").waitFor();
    await rail.getByRole("button", { name: "多选" }).first().click();
    const all = rail.getByRole("button", { name: "全选", exact: true });
    expect(
      await all.evaluate((button) => button.getBoundingClientRect().height),
    ).toBeGreaterThanOrEqual(44);
    const first = rail.getByRole("checkbox", { name: /测试实例甲/ });
    const second = rail.getByRole("checkbox", { name: /测试实例乙/ });
    await first.click();
    expect(await first.isChecked()).toBe(true);
    expect(await second.isChecked()).toBe(false);
    await all.click();
    expect(await rail.getByRole("checkbox", { name: /测试实例丙/ }).isDisabled()).toBe(true);
    await rail.getByRole("button", { name: "删除 (2)" }).click();
    await dialog.getByText("测试实例甲").waitFor();
    expect(await dialog.evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
    expect(requests).toEqual([]);
    const submit = dialog.getByRole("button", { name: "确认删除" });
    expect(
      await submit.evaluate((button) => button.getBoundingClientRect().height),
    ).toBeGreaterThanOrEqual(44);
    await submit.click();
    await dialog.waitFor({ state: "hidden" });
    expect(requests).toEqual(
      ["session-0", "session-1"].map((sessionId) => ({
        id: "shared",
        sessionId,
        workspaceId: "workspace",
        revision: 1,
      })),
    );
    expect(await rail.getByText("测试实例丙").isVisible()).toBe(true);
  },
  30_000,
);

test.skipIf(!executablePath)(
  "confirms once in the bottom library and locks a pending request",
  async () => {
    const page = await browserPage();
    page.setDefaultTimeout(5000);
    const current = draft("Bottom template");
    let calls = 0;
    let finish: (() => void) | undefined;
    await page.exposeFunction("callWorkbench", async (endpoint: string) => {
      if (endpoint === "listFlowTemplates") return { value: calls ? [] : [current] };
      if (endpoint !== "deleteFlowTemplate") return { value: [] };
      calls++;
      await new Promise<void>((resolve) => {
        finish = resolve;
      });
      return { value: { deleted: true } };
    });
    const frame = await mount(page, current.id);
    await frame.getByRole("combobox", { name: "Panel layout" }).click();
    await frame.getByRole("option", { name: "Library below" }).click();
    const bottom = frame.locator(".wf-bottombar");
    await bottom.getByRole("button", { name: "Select", exact: true }).click();
    await bottom.getByRole("checkbox", { name: current.name }).click();
    await bottom.getByRole("button", { name: "Delete (1)" }).click();
    const dialog = frame.getByRole("dialog");
    const confirm = dialog.getByRole("button", { name: "Confirm deletion" });
    await confirm.evaluate((button) => {
      button.click();
      button.click();
    });
    await expect.poll(() => calls).toBe(1);
    await page.keyboard.press("Escape");
    expect(await dialog.isVisible()).toBe(true);
    expect(await dialog.getByRole("button", { name: "Cancel" }).isEnabled()).toBe(false);
    finish?.();
    await dialog.waitFor({ state: "hidden" });
    expect(calls).toBe(1);
    expect(await bottom.getByText(current.name).count()).toBe(0);
  },
  25_000,
);
