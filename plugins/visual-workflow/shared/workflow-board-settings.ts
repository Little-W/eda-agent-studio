import { defineSettings } from "@getpaseo/plugin";
import { z } from "zod";

export const LANE_WIDTHS = ["narrow", "default", "wide"] as const;
export type LaneWidth = (typeof LANE_WIDTHS)[number];

export const workflowBoardSettings = defineSettings({
  id: "workflow-board",
  scope: "device",
  version: 1,
  schema: z.object({ laneWidth: z.enum(LANE_WIDTHS).catch("default").default("default") }),
});
