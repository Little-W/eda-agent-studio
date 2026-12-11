import { expect, test } from "vitest";
import {
  expandedWorkflowPositions,
  type WorkflowCanvasPosition,
} from "./workflow-canvas-layout.js";

test("leaves an already-spaced 29-node workflow at its saved positions", () => {
  const nodes: WorkflowCanvasPosition[] = Array.from({ length: 29 }, (_, index) => ({
    id: `node-${index}`,
    position: { x: (index % 7) * 844, y: Math.floor(index / 7) * 211 },
  }));

  const positions = expandedWorkflowPositions(nodes, 200, 116);

  expect(positions.get("node-0")).toEqual({ x: 0, y: 0 });
  expect(positions.get("node-28")).toEqual({ x: 0, y: 844 });
  expect(Math.max(...[...positions.values()].map(({ x }) => x))).toBe(5064);
  expect(Math.max(...[...positions.values()].map(({ y }) => y))).toBe(844);
  expect(positions.get("node-17")).toEqual(nodes[17]?.position);
});

test("opens a compact three-node row locally without multiplying its full layout", () => {
  const nodes: WorkflowCanvasPosition[] = [0, 30, 60].map((x, index) => ({
    id: `node-${index}`,
    position: { x, y: 0 },
  }));

  const positions = expandedWorkflowPositions(nodes, 200, 116);
  const coordinates = [...positions.values()].map(({ x }) => x);

  expect(coordinates).toEqual([0, 224, 448]);
  expect(positions.get("node-0")).toEqual({ x: 0, y: 0 });
  expect(nodes.map(({ position }) => position.x)).toEqual([0, 30, 60]);
});
