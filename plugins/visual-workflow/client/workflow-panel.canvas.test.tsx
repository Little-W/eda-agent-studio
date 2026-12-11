// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { PropsWithChildren } from "react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { Graph, Run } from "../shared/workflows.js";
import { WorkflowCanvas } from "./workflow-panel.js";

vi.mock("@getpaseo/plugin/client", () => ({
  useRpc: () => vi.fn(),
  useWorkspaceLayout: () => ({ open: vi.fn() }),
}));
vi.mock("@getpaseo/plugin/client/ui", () => ({
  Icon: () => null,
  ScrollView: ({ children }: PropsWithChildren) => <div>{children}</div>,
  SettingsSelect: () => null,
  TextInput: () => null,
}));
vi.mock("react-native", async () => {
  const React = await import("react");
  function hostProps(input: Record<string, unknown>) {
    const {
      accessibilityHint,
      accessibilityLabel,
      accessibilityRole,
      accessibilityState,
      onPress,
      testID,
      numberOfLines: _numberOfLines,
      pointerEvents: _pointerEvents,
      ...props
    } = input;
    const state = accessibilityState as { selected?: boolean; expanded?: boolean } | undefined;
    return {
      ...props,
      ...(accessibilityHint ? { "aria-description": accessibilityHint } : {}),
      ...(accessibilityLabel ? { "aria-label": accessibilityLabel } : {}),
      ...(accessibilityRole ? { role: accessibilityRole } : {}),
      ...(state?.selected ? { "aria-selected": true } : {}),
      ...(state?.expanded != null ? { "aria-expanded": state.expanded } : {}),
      ...(onPress ? { onClick: onPress } : {}),
      ...(testID ? { "data-testid": testID } : {}),
    };
  }
  function View({ children, ...props }: PropsWithChildren<Record<string, unknown>>) {
    return React.createElement("div", hostProps(props), children);
  }
  function Text({ children, numberOfLines, ...props }: PropsWithChildren<Record<string, unknown>>) {
    const style = props.style as React.CSSProperties | undefined;
    const lineCount = typeof numberOfLines === "number" ? numberOfLines : undefined;
    const lineHeight = Number(style?.lineHeight);
    return React.createElement(
      "span",
      hostProps({
        ...props,
        style: {
          ...style,
          ...(lineCount ? { maxHeight: lineHeight * lineCount } : {}),
          ...(lineCount ? { overflow: "hidden" } : {}),
        },
      }),
      children,
    );
  }
  function Pressable({ children, ...props }: PropsWithChildren<Record<string, unknown>>) {
    return React.createElement("button", { type: "button", ...hostProps(props) }, children);
  }
  class AnimatedValue {
    constructor(readonly value: number) {}
  }
  return {
    Animated: { Value: AnimatedValue, View },
    Easing: { ease: () => 0, inOut: (value: unknown) => value },
    PanResponder: { create: () => ({ panHandlers: {} }) },
    Platform: { OS: "web" },
    Pressable,
    StyleSheet: { create: <T,>(value: T) => value, hairlineWidth: 1 },
    Text,
    View,
  };
});
vi.mock("./labels.js", () => ({
  useLabels: () => (value: string) => (value === "task" ? "待处理" : value),
}));
vi.mock("./better-paseo-menu/use-reduced-motion.js", () => ({ useReducedMotion: () => false }));

const title = "运行顶层 Lint、CDC/RDC 与集成初检";
const longTitle =
  "运行顶层 Lint、CDC/RDC 与集成初检，并检查时钟域边界、复位释放顺序以及多配置构建结果";
const narrowStyle = { width: 280 } as const;
const graph: Graph = {
  mode: "mode1",
  nodes: [
    { id: "lint", kind: "task", position: { x: 0, y: 0 }, data: { label: title } },
    { id: "long-lint", kind: "task", position: { x: 30, y: 0 }, data: { label: longTitle } },
  ],
  lines: [],
};
const branchingGraph: Graph = {
  mode: "mode1",
  nodes: [
    { id: "start", kind: "start", position: { x: 0, y: 0 }, data: { label: "Start" } },
    { id: "check", kind: "task", position: { x: 250, y: 0 }, data: { label: "Check" } },
    { id: "finish", kind: "end", position: { x: 0, y: 250 }, data: { label: "Finish" } },
  ],
  lines: [
    {
      id: "forward",
      source: "start",
      target: "check",
      sourceHandle: "flow-out",
      targetHandle: "flow-in",
      condition: { type: "pass" },
    },
    {
      id: "return",
      source: "check",
      target: "start",
      sourceHandle: "flow-out",
      targetHandle: "flow-in",
      condition: { type: "fail" },
    },
  ],
};
const theme = {
  colors: {
    accent: "#063",
    border: "#777",
    foreground: "#111",
    foregroundMuted: "#555",
    surface0: "#fff",
    surface1: "#fff",
    surface2: "#eee",
    statusDanger: "#b00",
    statusSuccess: "#070",
    statusWarning: "#a60",
  },
} as never;
const failedRun: Run = {
  id: "run-one",
  workspaceId: "workspace-one",
  title: "Regression",
  cwd: "/workspace",
  template: { ...graph, id: "template-one", revision: 1, name: "Regression", description: "" },
  provider: "codex",
  prompt: "Run checks",
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
  status: "running",
  steps: { lint: { status: "failed", attempt: 1 } },
  groupAgents: {},
  links: {},
  forced: [],
  retried: {},
  feedbackNotes: {},
};

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

beforeEach(() => {
  class TestPointerEvent extends MouseEvent {
    readonly pointerId: number;
    readonly isPrimary: boolean;

    constructor(type: string, init: PointerEventInit = {}) {
      super(type, init);
      this.pointerId = init.pointerId ?? 1;
      this.isPrimary = init.isPrimary ?? true;
    }
  }
  vi.stubGlobal("PointerEvent", TestPointerEvent);
});

test("keeps the full selected Chinese workflow title and pending state inside a narrow node card", () => {
  const page = render(
    <div style={narrowStyle}>
      <WorkflowCanvas graph={graph} theme={theme} selected="lint" select={vi.fn()} interactive />
    </div>,
  );

  const card = screen.getByTestId("workflow-diagram-node-card-lint");
  const node = screen.getByRole("button", { name: `${title} · 待处理 · Drag to reposition` });
  const status = screen.getByTestId("workflow-diagram-node-status-lint");
  const longNode = screen.getByRole("button", {
    name: `${longTitle} · 待处理 · Drag to reposition`,
  });
  const longLabel = screen.getByText(longTitle);
  const longCard = screen.getByTestId("workflow-diagram-node-card-long-lint");
  const selectedSize = { width: card.style.width, height: card.style.height };

  expect(node.textContent).toContain(title);
  expect(status.textContent).toBe("待处理");
  const cardStyle = window.getComputedStyle(card);
  expect(cardStyle.overflow).toBe("hidden");
  expect(cardStyle.borderRadius).toBe("10px");
  expect(cardStyle.borderWidth).toBe("2px");
  expect(cardStyle.borderStyle).toBe("solid");
  expect(cardStyle.boxSizing).toBe("border-box");
  expect(selectedSize).toEqual({ width: "200px", height: "116px" });
  expect(Number.parseFloat(selectedSize.width)).toBeLessThanOrEqual(280);
  expect(card.contains(status)).toBe(true);
  expect(Number.parseFloat(longCard.style.left) - Number.parseFloat(card.style.left) - 200).toBe(
    24,
  );
  expect(longNode.getAttribute("aria-label")).toContain(longTitle);
  expect(longLabel.style.maxHeight).toBe("68px");
  expect(longLabel.style.overflow).toBe("hidden");
  expect(
    screen
      .getByTestId("workflow-diagram-node-card-long-lint")
      .contains(screen.getByTestId("workflow-diagram-node-status-long-lint")),
  ).toBe(true);
  expect(screen.getByTestId("workflow-diagram-node-selection-lint")).toBeTruthy();

  page.rerender(
    <div style={narrowStyle}>
      <WorkflowCanvas graph={graph} theme={theme} select={vi.fn()} interactive />
    </div>,
  );
  expect(card.style.width).toBe(selectedSize.width);
  expect(card.style.height).toBe(selectedSize.height);
  expect(card.style.borderWidth).toBe("2px");
  expect(screen.queryByTestId("workflow-diagram-node-selection-lint")).toBeNull();

  page.rerender(
    <div style={narrowStyle}>
      <WorkflowCanvas graph={graph} theme={theme} selected="lint" select={vi.fn()} interactive />
    </div>,
  );

  fireEvent.click(screen.getByRole("button", { name: "Zoom in" }));
  expect(Number.parseFloat(card.style.width)).toBeCloseTo(230, 5);
  fireEvent.click(screen.getByRole("button", { name: "Reset workflow diagram" }));
  const resetCard = screen.getByTestId("workflow-diagram-node-card-lint");
  expect(resetCard.style.width).toBe(selectedSize.width);
  expect(resetCard.style.height).toBe(selectedSize.height);
  expect(resetCard.style.borderWidth).toBe("2px");
});

test("shows selected state and failed status with separate colors", () => {
  render(
    <WorkflowCanvas
      graph={graph}
      run={failedRun}
      theme={theme}
      selected="lint"
      select={vi.fn()}
      interactive
    />,
  );

  const card = screen.getByTestId("workflow-diagram-node-card-lint");
  const marker = screen.getByTestId("workflow-diagram-node-selection-lint");
  const status = screen.getByTestId("workflow-diagram-node-status-lint");
  expect(card.style.borderColor).toBe("#b00");
  expect(marker.style.backgroundColor).toBe("rgb(0, 102, 51)");
  expect(status.style.color).toBe("rgb(187, 0, 0)");
});

test("keeps the non-interactive workflow preview node size", () => {
  render(<WorkflowCanvas graph={graph} theme={theme} select={vi.fn()} />);

  const card = screen.getByTestId("workflow-diagram-node-card-lint");
  expect(card.style.width).toBe("144px");
  expect(card.style.height).toBe("64px");
  expect(screen.queryByRole("button", { name: "Zoom in" })).toBeNull();
});

test("moves nodes inside the detail layout and restores saved positions on reset", () => {
  const select = vi.fn();
  render(<WorkflowCanvas graph={graph} theme={theme} select={select} interactive />);
  const card = screen.getByTestId("workflow-diagram-node-card-lint");
  let capturedPointer: number | undefined;
  card.setPointerCapture = vi.fn((pointerId: number) => {
    capturedPointer = pointerId;
  });
  card.hasPointerCapture = vi.fn((pointerId: number) => capturedPointer === pointerId);
  card.releasePointerCapture = vi.fn(() => {
    capturedPointer = undefined;
  });
  act(() => {
    card.dispatchEvent(
      new PointerEvent("pointerdown", {
        bubbles: true,
        pointerId: 7,
        isPrimary: true,
        button: 0,
        clientX: 0,
        clientY: 0,
      }),
    );
    card.dispatchEvent(
      new PointerEvent("pointermove", { bubbles: true, pointerId: 7, clientX: 3, clientY: 0 }),
    );
  });
  expect(card.setPointerCapture).not.toHaveBeenCalled();
  act(() => {
    card.dispatchEvent(
      new PointerEvent("pointermove", { bubbles: true, pointerId: 7, clientX: 40, clientY: 20 }),
    );
    card.dispatchEvent(
      new PointerEvent("pointerup", { bubbles: true, pointerId: 7, clientX: 40, clientY: 20 }),
    );
  });
  expect(card.style.left).toBe("136px");
  expect(card.style.top).toBe("60px");
  expect(card.setPointerCapture).toHaveBeenCalledWith(7);
  expect(card.releasePointerCapture).toHaveBeenCalledWith(7);
  expect(graph.nodes[0]?.position).toEqual({ x: 0, y: 0 });
  fireEvent.click(screen.getByTestId("workflow-diagram-node-lint"));
  expect(select).not.toHaveBeenCalled();

  fireEvent.click(screen.getByRole("button", { name: "Reset workflow diagram" }));
  const restoredCard = screen.getByTestId("workflow-diagram-node-card-lint");
  expect(restoredCard.style.left).toBe("96px");
  expect(restoredCard.style.top).toBe("40px");
  restoredCard.setPointerCapture = vi.fn();
  restoredCard.hasPointerCapture = vi.fn(() => false);
  restoredCard.releasePointerCapture = vi.fn();
  act(() => {
    restoredCard.dispatchEvent(
      new PointerEvent("pointerdown", {
        bubbles: true,
        pointerId: 8,
        isPrimary: true,
        button: 0,
        clientX: 40,
        clientY: 20,
      }),
    );
    restoredCard.dispatchEvent(
      new PointerEvent("pointerup", { bubbles: true, pointerId: 8, clientX: 40, clientY: 20 }),
    );
  });
  expect(restoredCard.setPointerCapture).not.toHaveBeenCalled();
  fireEvent.click(screen.getByTestId("workflow-diagram-node-lint"));
  expect(select).toHaveBeenCalledOnce();
});

test("routes branch and return edges through distinct orthogonal segments", () => {
  render(<WorkflowCanvas graph={branchingGraph} theme={theme} select={vi.fn()} interactive />);

  expect(screen.getAllByTestId(/^workflow-diagram-edge-forward-segment-/)).toHaveLength(4);
  expect(screen.getAllByTestId(/^workflow-diagram-edge-return-segment-/)).toHaveLength(3);
  expect(screen.getByText("pass")).toBeTruthy();
  expect(screen.getByText("fail")).toBeTruthy();
});
