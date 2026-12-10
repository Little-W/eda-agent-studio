import { expect, test } from "vitest";
import { workflowBoardSettings } from "../shared/workflow-board-settings.js";
import { nextBarLayout } from "./better-paseo-menu/label-fit.js";
import { boardLaneLayout, laneLayout } from "./better-paseo-menu/lane-layout.js";

const active = ["waiting", "running", "review", "finished"];
test("uses the reference width limits, adaptive minimums and sideways scrolling", () => {
  expect(laneLayout(1600, 4, 0, "narrow")).toEqual({
    laneWidth: 280,
    contentWidth: 1600,
    scroll: false,
  });
  expect(laneLayout(1600, 4, 0, "default").laneWidth).toBe(340);
  expect(laneLayout(1600, 4, 0, "wide").laneWidth).toBe(388);
  expect(laneLayout(1800, 4, 0, "wide").laneWidth).toBe(400);
  expect(laneLayout(580, 4, 0, "wide")).toEqual({
    laneWidth: 300,
    contentWidth: 1248,
    scroll: true,
  });
  expect(laneLayout(580, 4, 0, "narrow").laneWidth).toBe(234);
});

test("folds a lane to a 40-point strip and does not resize other lanes when cancelled runs are shown", () => {
  const base = boardLaneLayout(1120, active, [], "default");
  const archived = boardLaneLayout(1120, [...active, "cancelled"], [], "default");
  expect(base.laneWidth).toBe(300);
  expect(archived.laneWidth).toBe(base.laneWidth);
  expect(archived.contentWidth - base.contentWidth).toBe(308);
  expect(boardLaneLayout(1120, active, ["review"], "default").laneWidth).toBe(340);
  expect(boardLaneLayout(1120, active, ["review"], "default", true).laneWidth).toBe(300);
});

test("folds the preset controls before discarding labels, and uses a device-scoped preference", () => {
  const layout = { compact: false, inlineLaneWidth: true };
  const boxes = {
    bar: { x: 0, y: 0, width: 750 },
    filters: { x: 0, y: 0, width: 320 },
    end: { x: 320, y: 0, width: 430 },
    controls: { x: 0, y: 0, width: 350 },
  };
  expect(nextBarLayout(layout, boxes, 80, 140)).toEqual({ compact: false, inlineLaneWidth: false });
  expect(workflowBoardSettings.scope).toBe("device");
  expect(workflowBoardSettings.schema.parse({})).toEqual({ laneWidth: "default" });
  expect(workflowBoardSettings.schema.parse({ laneWidth: "wide" })).toEqual({ laneWidth: "wide" });
});
