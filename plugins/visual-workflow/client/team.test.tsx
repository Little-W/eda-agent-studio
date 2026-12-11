// @vitest-environment jsdom
import type {
  PluginClientContext,
  PluginHeaderButtonContribution,
  PluginWorkspacePanelProps,
} from "@getpaseo/plugin/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { PropsWithChildren } from "react";
import { afterEach, expect, test, vi } from "vitest";
import { TeamContent, TeamPanel } from "./team-panel.js";
import { registerTeamPanel } from "./team-registration.js";
import type { TeamSidebarParams } from "./team-sidebar.js";

const { getTeam, open, close, hide, readLayout } = vi.hoisted(() => ({
  getTeam: vi.fn(),
  open: vi.fn(),
  close: vi.fn(),
  hide: vi.fn(),
  readLayout: vi.fn(),
}));
vi.mock("@getpaseo/plugin/client", () => ({
  useRpc: () => getTeam,
  useWorkspaceLayout: (_workspaceId: string, select?: (state: unknown) => unknown) =>
    select ? select(readLayout()) : { open, close, get: readLayout, explorer: { hide } },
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
} as PluginWorkspacePanelProps<TeamSidebarParams>;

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

test("opens only the Explorer panel and removes the former conversation tabs", async () => {
  const addWorkspacePanel = vi.fn(() => vi.fn());
  const addHeaderButton = vi.fn((_button: PluginHeaderButtonContribution) => ({ remove: vi.fn() }));
  readLayout.mockReturnValue({
    tabs: [
      { id: "chat", panelId: "paseo/agent" },
      { id: "former-team-tab", panelId: "visual-workflow/team" },
    ],
  });
  const client = {
    addWorkspacePanel,
    workspaceLayout: () => ({ open, close, get: readLayout }),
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
    expect(addWorkspacePanel).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ id: "team-sidebar", locations: ["explorer"] }),
    );
    expect(close).toHaveBeenCalledExactlyOnceWith("former-team-tab");
    readLayout.mockReturnValue({ tabs: [] });
    const registration = addHeaderButton.mock.calls[0]![0];
    expect(registration.button.icon).toBe("Users");
    if (registration.button.behavior.kind !== "action") throw new Error("Missing team action");
    await registration.button.behavior.onPress();
    expect(open).toHaveBeenCalledExactlyOnceWith(
      { panelId: "team-sidebar", params: {} },
      { placement: { type: "explorer" } },
    );
  } finally {
    unregister();
  }
});

test("shows the focused team or the explicit team selected in the workflow", async () => {
  readLayout.mockReturnValue({
    focusedTabId: "conversation",
    tabs: [{ id: "conversation", panelId: "paseo/agent", params: { agentId: "lead" } }],
  });
  getTeam.mockResolvedValue(roster);
  const queryClient = new QueryClient();
  function panel(params: TeamSidebarParams) {
    return (
      <QueryClientProvider client={queryClient}>
        <TeamPanel {...hostProps} params={params} />
      </QueryClientProvider>
    );
  }
  const ui = render(panel({}));
  expect(await screen.findByText("No shared tasks")).toBeTruthy();
  expect(getTeam).toHaveBeenCalledWith({ workspaceId: hostProps.workspaceId, agentId: "lead" });
  ui.rerender(panel({ agentId: "child" }));
  await vi.waitFor(() =>
    expect(getTeam).toHaveBeenLastCalledWith({
      workspaceId: hostProps.workspaceId,
      agentId: "child",
    }),
  );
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
