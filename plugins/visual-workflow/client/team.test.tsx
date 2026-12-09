// @vitest-environment jsdom
import type {
  PluginButtonContentProps,
  PluginClientContext,
  PluginHeaderButtonContribution,
} from "@getpaseo/plugin/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { PropsWithChildren } from "react";
import { afterEach, expect, test, vi } from "vitest";
import { TeamContent } from "./team-panel.js";
import { registerTeamPanel } from "./team-registration.js";

const { getTeam, open } = vi.hoisted(() => ({ getTeam: vi.fn(), open: vi.fn() }));
vi.mock("@getpaseo/plugin/client", () => ({
  useRpc: () => getTeam,
  useWorkspaceLayout: (_workspaceId: string, select?: (state: unknown) => unknown) =>
    select
      ? select({
          focusedTabId: "conversation",
          tabs: [{ id: "conversation", panelId: "paseo/agent", params: { agentId: "lead" } }],
        })
      : { open },
}));
vi.mock("@getpaseo/plugin/client/ui", () => ({
  Icon: () => null,
  ScrollView: ({ children }: PropsWithChildren) => <div>{children}</div>,
}));
vi.mock("./labels.js", () => ({
  message: (label: string) => label,
  useLabels: () => (label: string) => label,
}));

const hostProps = {
  workspaceId: "workspace",
  host: { id: "local", label: "Local" },
  layout: { compact: false, platform: "web" },
  theme: {
    colors: {
      foreground: "#eeeeee",
      foregroundMuted: "#aaaaaa",
      surface1: "#111111",
      surface2: "#222222",
      border: "#555555",
      accent: "#cccccc",
    },
  },
} as PluginButtonContentProps;

const roster = {
  leadId: "lead",
  revision: 0,
  members: [
    { agentId: "lead", title: "Parent", name: "lead", status: "idle", state: "active" },
    { agentId: "child", title: "Child", name: "child", status: "idle", state: "active" },
    {
      agentId: "external",
      title: "Child in another workspace",
      name: "external",
      status: "idle",
      state: "active",
      readOnly: true,
    },
  ],
  tasks: [],
};

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

test("registers a standard press popover and displays the empty task state with the roster", async () => {
  const addHeaderButton = vi.fn((_button: PluginHeaderButtonContribution) => ({ remove: vi.fn() }));
  const client = {
    addAgentPanel: () => vi.fn(),
    addScreen: () => vi.fn(),
    addHeaderButton,
    paseo: {
      workspaces: {
        list: async () => ({
          subscription: {
            subscribe: ({ snapshot }: { snapshot(result: unknown): void }) =>
              snapshot({ entries: [{ id: hostProps.workspaceId }] }),
            release: vi.fn(),
          },
        }),
      },
    },
  } as unknown as PluginClientContext;
  const unregister = registerTeamPanel(client);
  try {
    await vi.waitFor(() => expect(addHeaderButton).toHaveBeenCalledOnce());
    const registration = addHeaderButton.mock.calls[0]![0];
    expect(registration.button.icon).toBe("Users");
    expect(registration.button.behavior.kind).toBe("popover");
    if (registration.button.behavior.kind !== "popover") throw new Error("Missing team popover");
    const Preview = registration.button.behavior.Content;
    getTeam.mockResolvedValue(roster);
    const close = vi.fn();
    render(
      <QueryClientProvider client={new QueryClient()}>
        <Preview {...hostProps} close={close} />
      </QueryClientProvider>,
    );
    expect(await screen.findByText("Parent")).toBeTruthy();
    expect(screen.getByText("Outside this task board")).toBeTruthy();
    expect(screen.getByText("No shared tasks")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "View team" }));
    expect(close).toHaveBeenCalledOnce();
    expect(open).toHaveBeenCalledWith({ panelId: "team", params: { agentId: "lead" } });
  } finally {
    unregister();
  }
});

test("keeps read-only members visible and opens only conversations on the current task board", async () => {
  getTeam.mockResolvedValue(roster);
  const openAgent = vi.fn();
  render(
    <QueryClientProvider client={new QueryClient()}>
      <TeamContent
        agentId="lead"
        workspaceId={hostProps.workspaceId}
        theme={hostProps.theme}
        openAgent={openAgent}
      />
    </QueryClientProvider>,
  );
  expect(await screen.findByText("No shared tasks")).toBeTruthy();
  expect(screen.getByText("Child in another workspace")).toBeTruthy();
  expect(screen.getByText("Outside this task board")).toBeTruthy();
  expect(screen.getAllByRole("button")).toHaveLength(1);
  fireEvent.click(screen.getByRole("button", { name: "Open member conversation · Child" }));
  expect(openAgent).toHaveBeenCalledExactlyOnceWith("child");
});
