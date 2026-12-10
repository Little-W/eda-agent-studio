import type { LaneWidth } from "../../shared/workflow-board-settings.js";

/** The desktop lanes' geometry: Linear-style panels on the board's background. */
export const LANES = {
  /** The default scroll width before adapting to a narrow board (cards 300 - 2 x 8 = 284). */
  min: 300,
  /** The narrowest a lane ever gets (cards 220 - 2 x 8 = 204). */
  narrow: 220,
  /**
   * The widest a lane gets at the default lane width: Linear's card, 322
   * wide (646 device px at 2x), plus the panel's padding and, on web, its
   * scrollbar gutter (340 - 8 - 4 - 6 = 322). A wider card only spreads the
   * same rows apart.
   */
  max: 340,
  /** A collapsed lane's strip. */
  collapsed: 40,
  /** Between two lanes. */
  gap: 8,
  /** Around the row of lanes, left and right. */
  edge: 12,
} as const;

/**
 * Each `board.laneWidth`'s scroll width and widest lane. Four lanes stop
 * scrolling on a board 1088 wide at narrow (4 x 260 + 48), 1248 at default
 * and 1408 at wide; the widest cards are 262, 322 and 382. On a narrower
 * board default lanes adapt down to 260 and narrow lanes down to 220, keeping
 * a 40 pt difference while scrolling. Wide lanes use 300 below a 632 pt board.
 */
export const LANE_SIZES: Readonly<Record<LaneWidth, { min: number; max: number }>> = {
  narrow: { min: 260, max: 280 },
  default: { min: LANES.min, max: LANES.max },
  wide: { min: 340, max: 400 },
};

export interface LaneLayout {
  /** Each expanded lane's width; collapsed lanes are `LANES.collapsed`. */
  laneWidth: number;
  /** The row's full width, edges included. */
  contentWidth: number;
  /** True only when the lanes do not fit at the width they scroll at: then the row scrolls sideways. */
  scroll: boolean;
}

/**
 * Expanded lanes share the viewport equally up to the lane width's `max`;
 * past it they keep that width and sit at the left, as Linear's do, leaving
 * the rest of a wide window empty. Default lanes adapt their scroll width
 * to fit up to two expanded lanes beside the collapsed strips, down to 260.
 * Narrow lanes adapt down to 220 to stay smaller than default lanes; wide
 * lanes use 300 when two standard default lanes cannot fit in the board.
 * Any lanes that do not fit scroll sideways (a lane never exceeds the board
 * itself unless it is below 220).
 */
export function laneLayout(
  viewport: number,
  expanded: number,
  collapsed: number,
  size: LaneWidth = "default",
): LaneLayout {
  const preset = LANE_SIZES[size];
  const smallWide = size === "wide" && viewport < 2 * LANES.min + 2 * LANES.edge + LANES.gap;
  const max = smallWide ? 300 : preset.max;
  const lanes = expanded + collapsed;
  const fixed = 2 * LANES.edge + Math.max(0, lanes - 1) * LANES.gap + collapsed * LANES.collapsed;
  if (expanded === 0)
    return { laneWidth: 0, contentWidth: Math.max(viewport, fixed), scroll: fixed > viewport };
  const visible = Math.min(2, expanded);
  const visibleFixed =
    2 * LANES.edge + (visible + collapsed - 1) * LANES.gap + collapsed * LANES.collapsed;
  const defaultMin = Math.max(260, Math.min(LANES.min, (viewport - visibleFixed) / visible));
  let min = preset.min;
  if (size === "default") min = defaultMin;
  else if (size === "narrow") min = Math.min(preset.min, defaultMin - 40);
  else if (smallWide) min = 300;
  const share = (viewport - fixed) / expanded;
  if (share >= min)
    return { laneWidth: Math.min(share, max), contentWidth: viewport, scroll: false };
  const width = Math.max(LANES.narrow, Math.min(min, viewport - 2 * LANES.edge));
  const contentWidth = Math.max(viewport, fixed + expanded * width);
  return { laneWidth: width, contentWidth, scroll: contentWidth > viewport };
}

/** Archived runs take a slot without changing the width of the four active lanes. */
export function boardLaneLayout(
  boardWidth: number,
  order: readonly string[],
  collapsed: readonly string[],
  size: LaneWidth = "default",
  stable = false,
): LaneLayout {
  const activeCollapsed = stable ? 0 : collapsed.filter((id) => id !== "cancelled").length;
  const activeExpanded = 4 - activeCollapsed;
  const { laneWidth } = laneLayout(boardWidth, Math.max(1, activeExpanded), activeCollapsed, size);
  const lanesWidth = order.reduce(
    (sum, id) => sum + (collapsed.includes(id) ? LANES.collapsed : laneWidth),
    0,
  );
  const contentWidth = Math.max(
    boardWidth,
    2 * LANES.edge + Math.max(0, order.length - 1) * LANES.gap + lanesWidth,
  );
  return { laneWidth, contentWidth, scroll: contentWidth > boardWidth };
}
