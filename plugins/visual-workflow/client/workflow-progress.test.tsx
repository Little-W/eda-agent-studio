// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { PluginSurfaceProps } from "@getpaseo/plugin/client";
import type { PropsWithChildren } from "react";
import { afterEach, expect, test, vi } from "vitest";
import { WorkflowProgress } from "./workflow-progress.js";

const { read, open } = vi.hoisted(() => ({ read: vi.fn(), open: vi.fn() }));
vi.mock("@getpaseo/plugin/client", () => ({
  useRpc: () => read,
  useSettings: () => ({ status: "ready", values: { runPollMs: 40 } }),
  useWorkspaceLayout: (workspaceId: string) => ({
    open: (target: unknown) => open(workspaceId, target),
  }),
}));
vi.mock("@getpaseo/plugin/client/ui", () => ({
  Icon: () => null,
  ScrollView: ({ children }: PropsWithChildren) => <div>{children}</div>,
}));
vi.mock("./labels.js", () => ({ useLabels: () => (label: string) => label }));
const theme = {
  colors: {
    accent: "#027",
    foreground: "#111",
    surface1: "#fff",
    surface2: "#ddd",
    foregroundMuted: "#333",
    statusWarning: "#a60",
    statusSuccess: "#060",
  },
} as PluginSurfaceProps["theme"];
afterEach(() => {
  cleanup();
  vi.resetAllMocks();
});
test("polls, keeps the last snapshot on disconnect and opens the current run in the same workspace", async () => {
  const snapshot = {
    title: "RTL verification",
    status: "not_started",
    completed: 0,
    total: 1,
    percent: 0,
    stages: [{ id: "check", label: "Check netlist", status: "pending", attempt: 0, members: [] }],
  };
  read.mockResolvedValue(snapshot);
  const query = new QueryClient();
  const showWorkspace = vi.fn();
  const view = (runId?: string) => (
    <QueryClientProvider client={query}>
      <WorkflowProgress
        hostId="local"
        workspaceId="design"
        templateId="tpl"
        runId={runId}
        theme={theme}
        compact={false}
        showWorkspace={showWorkspace}
      />
    </QueryClientProvider>
  );
  const page = render(view());
  expect(await screen.findByText("RTL verification")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "EDA toolbox" }));
  expect(open).toHaveBeenLastCalledWith("design", { panelId: "eda-toolbox/toolbox" });
  fireEvent.click(screen.getByRole("button", { name: "Show stages (1)" }));
  expect(screen.getByText("Check netlist")).toBeTruthy();
  read.mockResolvedValue({ ...snapshot, runId: "run-one", status: "permission" });
  expect(await screen.findByText("permission")).toBeTruthy();
  read.mockRejectedValue(new Error("offline"));
  expect(await screen.findByText(/Reconnecting/)).toBeTruthy();
  expect(screen.getByText("RTL verification")).toBeTruthy();
  read.mockResolvedValue({
    ...snapshot,
    runId: "run-one",
    percent: 100,
    completed: 1,
    status: "completed",
  });
  await waitFor(() =>
    expect(screen.getByRole("progressbar").getAttribute("aria-valuenow")).toBe("100"),
  );
  expect(screen.queryByText(/Reconnecting/)).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "EDA toolbox" }));
  expect(open).toHaveBeenLastCalledWith("design", {
    panelId: "eda-toolbox/toolbox",
    params: { runId: "run-one" },
  });
  open.mockImplementationOnce(() => {
    throw new Error('Panel "eda-toolbox/toolbox" is not registered');
  });
  fireEvent.click(screen.getByRole("button", { name: "EDA toolbox" }));
  expect(await screen.findByText(/EDA toolbox is unavailable/)).toBeTruthy();
  expect(showWorkspace).toHaveBeenCalledTimes(2);
  read.mockResolvedValue(null);
  expect(showWorkspace).toHaveBeenLastCalledWith({ workspaceId: "design" });
  expect(open.mock.invocationCallOrder[1]!).toBeLessThan(
    showWorkspace.mock.invocationCallOrder[1]!,
  );
  page.rerender(view("another"));
  expect(await screen.findByText("Workflow unavailable in this workspace")).toBeTruthy();
  expect(screen.queryByText("RTL verification")).toBeNull();
});

const groupRun = {
  runId: "run-group",
  title: "Regression",
  status: "running",
  completed: 1,
  total: 2,
  percent: 50,
  stages: [
    {
      id: "checks",
      label: "Parallel checks",
      status: "running",
      attempt: 1,
      members: [
        { id: "timing", label: "Timing", status: "completed", attempt: 1 },
        { id: "formal", label: "Formal", status: "failed", attempt: 2, error: "Mismatch" },
      ],
    },
  ],
};

test("keeps member progress and errors inside an expandable stage", async () => {
  read.mockResolvedValue(groupRun);
  render(
    <QueryClientProvider client={new QueryClient()}>
      <WorkflowProgress
        workspaceId="design"
        hostId="local"
        runId="run-group"
        theme={theme}
        compact
        fullStages
      />
    </QueryClientProvider>,
  );
  const stage = await screen.findByRole("button", { name: /Parallel checks/ });
  expect(stage.getAttribute("aria-expanded")).toBe("false");
  expect(screen.queryByText("Mismatch")).toBeNull();
  fireEvent.click(stage);
  expect(stage.getAttribute("aria-expanded")).toBe("true");
  expect(screen.getByText("Timing")).toBeTruthy();
  expect(screen.getByText("Mismatch")).toBeTruthy();
  fireEvent.click(stage);
  expect(screen.queryByText("Timing")).toBeNull();
});
