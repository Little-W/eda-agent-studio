import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { within } from "@testing-library/dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { userEvent } from "vitest/browser";
import { Text } from "react-native";
import { i18n as testI18n } from "@/i18n/i18next";
import { ProviderRow } from "./provider-row";
import type { RowSummary } from "./row-summary";

// Load translations so rows expose their real accessible names and copy.
void testI18n;

// App sources compile against the classic JSX runtime, which expects React on the global.
beforeEach(() => vi.stubGlobal("React", React));

const mounted: { root: Root; container: HTMLDivElement }[] = [];
afterEach(() => {
  for (const entry of mounted.splice(0)) {
    act(() => entry.root.unmount());
    entry.container.remove();
  }
});

const ICON = <Text testID="provider-icon">*</Text>;

function mount(summary: RowSummary, options: { label?: string } = {}) {
  const onOpen = vi.fn();
  const label = options.label ?? "OpenAI OAuth";
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  act(() =>
    root.render(
      <ProviderRow
        provider="agent_core"
        label={label}
        icon={ICON}
        summary={summary}
        onOpen={onOpen}
      />,
    ),
  );
  mounted.push({ root, container });
  const view = within(container);
  return {
    view,
    onOpen,
    row: () => view.getByTestId("provider-row-agent_core"),
    opener: () => view.getByRole("button", { name: `${label} provider details` }),
  };
}

async function pressEnter(target: HTMLElement) {
  target.focus();
  await userEvent.keyboard("{Enter}");
}

function textOrder(row: HTMLElement, texts: string[]): number[] {
  const content = row.textContent ?? "";
  return texts.map((text) => content.indexOf(text));
}

describe("provider row", () => {
  it("names the model source and does not render an enable switch", () => {
    const row = mount({ kind: "ready", version: null, models: 0 });
    expect(row.row().textContent).toContain("OpenAI OAuth");
    expect(row.view.queryByRole("switch")).toBeNull();
  });

  it("keeps a supplied status summary readable without adding an enable switch", () => {
    const row = mount({ kind: "disabled" }, { label: "Legacy source" });
    expect(row.row().textContent).toContain("Legacy source");
    expect(row.view.getByText("Disabled")).toBeTruthy();
    expect(row.view.queryByRole("switch")).toBeNull();
  });

  it("composes the row as icon, label, version, and model count", () => {
    const row = mount({ kind: "ready", version: "2.1.321", models: 3 });
    const element = row.row();
    expect(row.view.getByText("2.1.321 · 3 models")).toBeTruthy();
    const [icon, label, summary] = textOrder(element, ["*", "OpenAI OAuth", "2.1.321 · 3 models"]);
    expect(icon).toBeLessThan(label);
    expect(label).toBeLessThan(summary);
    expect(row.view.queryByRole("switch")).toBeNull();
  });

  it("asks its host to open the provider when the row is pressed", () => {
    const row = mount({ kind: "ready", version: null, models: 0 });
    act(() => row.opener().click());
    expect(row.onOpen).toHaveBeenCalledWith("agent_core");
  });

  it("opens the source row with the keyboard", async () => {
    const row = mount({ kind: "ready", version: null, models: 3 });
    await pressEnter(row.opener());
    expect(row.onOpen).toHaveBeenCalledWith("agent_core");
    expect(row.view.queryByRole("switch")).toBeNull();
  });

  it("leaves the state line readable to screen readers, and the name to the row's button", () => {
    const row = mount({ kind: "failing", message: "opencode exited with code 1" });
    expect(row.view.getByText("opencode exited with code 1").closest("[aria-hidden]")).toBeNull();
    expect(row.view.getByText("OpenAI OAuth").closest("[aria-hidden]")).not.toBeNull();
  });

  it("says an update is available after the version", () => {
    const row = mount({ kind: "updateAvailable", version: "2.1.321" });
    expect(row.view.getByText("2.1.321 · Update available")).toBeTruthy();
  });

  it("names the target while an update runs, or says Updating... without one", () => {
    expect(
      mount({ kind: "updating", target: "1.0.31" }).view.getByText("Updating to 1.0.31..."),
    ).toBeTruthy();
    expect(mount({ kind: "updating", target: null }).view.getByText("Updating...")).toBeTruthy();
  });

  it("shows the error in the hint", () => {
    const row = mount({ kind: "failing", message: "opencode exited with code 1" });
    expect(row.view.getByText("opencode exited with code 1")).toBeTruthy();
    expect(row.view.queryByRole("switch")).toBeNull();
  });

  it("shows an unavailable source without an enable switch", () => {
    const row = mount({ kind: "notInstalled" });
    expect(row.view.getByText("Not installed")).toBeTruthy();
    expect(row.view.queryByRole("switch")).toBeNull();
    act(() => row.opener().click());
    expect(row.onOpen).toHaveBeenCalledWith("agent_core");
  });

  it("keeps the row as tall while its line loads as once it has arrived", () => {
    const pending = mount({ kind: "pending" }).row().getBoundingClientRect().height;
    const ready = mount({ kind: "ready", version: "2.1.321", models: 3 })
      .row()
      .getBoundingClientRect().height;
    const updating = mount({ kind: "updating", target: "1.0.31" })
      .row()
      .getBoundingClientRect().height;
    const failing = mount({ kind: "failing", message: "boom" })
      .row()
      .getBoundingClientRect().height;
    expect(pending).toBe(ready);
    expect(updating).toBe(ready);
    expect(failing).toBe(ready);
  });

  it("keeps a long, multi-line error to the row's one line", () => {
    const ready = mount({ kind: "ready", version: "2.1.321", models: 3 })
      .row()
      .getBoundingClientRect().height;
    const message = [
      "ACP agent process exited before initialization completed (exit code 1)",
      "broken-acp: exited with code 1",
    ].join("\n");
    const failing = mount({ kind: "failing", message }).row().getBoundingClientRect().height;
    expect(failing).toBe(ready);
  });
});
