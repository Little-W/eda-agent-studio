// @vitest-environment jsdom
import type { PluginSurfaceProps } from "@getpaseo/plugin/client";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { PropsWithChildren } from "react";
import { afterEach, expect, test, vi } from "vitest";
import { DEFAULT_DFT_WORKFLOW_ID } from "../shared/builtin-templates.js";
import { useTemplateDeletion } from "./template-deletion.js";

const { remove } = vi.hoisted(() => ({ remove: vi.fn() }));
vi.mock("@getpaseo/plugin/client", () => ({ useRpc: () => remove }));
vi.mock("@getpaseo/plugin/client/ui", () => ({
  Modal: Object.assign(({ children }: PropsWithChildren) => <div role="dialog">{children}</div>, {
    Content: ({ children }: PropsWithChildren) => <div>{children}</div>,
  }),
}));
vi.mock("./workflow-action.js", () => ({
  WorkflowAction: ({
    label,
    onPress,
    disabled,
    selected,
  }: {
    label: string;
    onPress: () => void;
    disabled: boolean;
    selected: boolean;
  }) => (
    <button type="button" disabled={disabled} aria-pressed={selected} onClick={onPress}>
      {label}
    </button>
  ),
}));
vi.mock("./labels.js", () => ({ useLabels: () => (label: string) => label }));
vi.mock("react-native", () => ({ View: "div", Text: "span", StyleSheet: { create: Object } }));

const templates = [
  { id: DEFAULT_DFT_WORKFLOW_ID, name: "DFT", revision: 1 },
  { id: "a", name: "Alpha", revision: 3 },
  { id: "b", name: "Beta", revision: 5 },
];
const refresh = vi.fn().mockResolvedValue(undefined);
const theme = { colors: {} } as PluginSurfaceProps["theme"];
function Library() {
  const selection = useTemplateDeletion({
    theme,
    templates,
    compact: true,
    busy: false,
    onDeleted: vi.fn(),
    refresh,
  });
  return (
    <>
      {selection.toolbar}
      {selection.selecting && templates.map((row) => <div key={row.id}>{selection.row(row)}</div>)}
      {selection.dialog}
    </>
  );
}

afterEach(cleanup);
test("native selection skips built-ins, preserves cancelled selections and retries only failures", async () => {
  render(<Library />);
  fireEvent.click(screen.getByText("Select templates"));
  fireEvent.click(screen.getByText("Select all"));
  expect(screen.getByText("DFT").hasAttribute("disabled")).toBe(true);
  fireEvent.click(screen.getByText("Delete selected (2)"));
  const dialog = within(screen.getByRole("dialog"));
  expect(dialog.getByText("Alpha")).toBeTruthy();
  expect(dialog.getByText("Beta")).toBeTruthy();
  fireEvent.click(dialog.getByText("Cancel"));
  expect(remove).not.toHaveBeenCalled();
  remove
    .mockResolvedValueOnce({ removed: true })
    .mockRejectedValueOnce(new Error("Failed to delete Beta"));
  fireEvent.click(screen.getByText("Delete selected (2)"));
  fireEvent.click(screen.getByText("Confirm template deletion"));
  await screen.findByText("Failed to delete Beta");
  expect(remove.mock.calls).toEqual([[{ id: "a", revision: 3 }], [{ id: "b", revision: 5 }]]);
  fireEvent.click(screen.getByText("Retry deletion"));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(remove).toHaveBeenCalledTimes(3);
  expect(remove).toHaveBeenLastCalledWith({ id: "b", revision: 5 });
  expect(refresh).toHaveBeenCalledTimes(2);
});
