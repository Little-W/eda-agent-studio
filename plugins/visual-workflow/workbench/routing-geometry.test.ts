import { runInNewContext } from "node:vm";
import { expect, test } from "vitest";
import { routingWorkerScript } from "../client/generated/routing-worker.gen.js";

interface Point {
  x: number;
  y: number;
}

interface Reply {
  routes: [string, { points: Point[] }][];
}

test("routes around cards without moving a manual waypoint", () => {
  let reply: Reply | undefined;
  const worker = {
    onmessage: (_: { data: unknown }) => {},
    postMessage: (value: Reply) => {
      reply = value;
    },
  };
  runInNewContext(routingWorkerScript.replace(/^export /gm, ""), { self: worker });
  const waypoint = { x: 210, y: 22 };
  const edge = {
    start: { x: 80, y: 100 },
    end: { x: 340, y: 100 },
    startDir: 1,
    endDir: -1,
    startAxis: 0,
    endAxis: 0,
    sourceOwner: "source",
    targetOwner: "target",
  };
  const obstacle = { id: "obstacle", x: 170, y: 70, w: 80, h: 90 };
  worker.onmessage({
    data: {
      documentKey: "manual and automatic connections",
      revision: 1,
      routingRevision: 0,
      inputs: [
        { ...edge, id: "manual", waypoints: [waypoint] },
        { ...edge, id: "auto", start: { x: 80, y: 135 }, end: { x: 340, y: 135 } },
      ],
      boxes: [
        { id: "source", x: 0, y: 80, w: 80, h: 80 },
        { id: "target", x: 340, y: 80, w: 80, h: 80 },
        obstacle,
      ],
    },
  });
  const routes = new Map(reply?.routes);
  expect([...routes.keys()].sort()).toEqual(["auto", "manual"]);
  for (const { points } of routes.values()) {
    for (let i = 1; i < points.length; i++) {
      const a = points[i - 1]!;
      const b = points[i]!;
      expect(a.x === b.x || a.y === b.y).toBe(true);
      const intersects =
        a.x === b.x
          ? a.x > obstacle.x &&
            a.x < obstacle.x + obstacle.w &&
            Math.min(a.y, b.y) < obstacle.y + obstacle.h &&
            Math.max(a.y, b.y) > obstacle.y
          : a.y > obstacle.y &&
            a.y < obstacle.y + obstacle.h &&
            Math.min(a.x, b.x) < obstacle.x + obstacle.w &&
            Math.max(a.x, b.x) > obstacle.x;
      expect(intersects).toBe(false);
    }
  }
  const points = routes.get("manual")!.points;
  expect(
    points.some((point, index) => {
      const next = points[index + 1];
      return (
        next &&
        waypoint.x >= Math.min(point.x, next.x) &&
        waypoint.x <= Math.max(point.x, next.x) &&
        waypoint.y >= Math.min(point.y, next.y) &&
        waypoint.y <= Math.max(point.y, next.y)
      );
    }),
  ).toBe(true);
});
