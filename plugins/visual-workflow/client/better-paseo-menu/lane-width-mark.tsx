import { useMemo } from "react";
import { View } from "react-native";
import type { LaneWidth } from "../../shared/workflow-board-settings.js";

const WIDTH = { narrow: 6, default: 10, wide: 14 } as const;

/** One lane at three widths, matching the approved 20-unit outline drawing. */
export function LaneWidthMark({
  laneWidth,
  size,
  color,
}: {
  laneWidth: LaneWidth;
  size: number;
  color: string;
}) {
  const outer = useMemo(
    () => ({
      width: size,
      height: size,
      alignItems: "center" as const,
      justifyContent: "center" as const,
    }),
    [size],
  );
  const mark = useMemo(() => {
    const unit = size / 20;
    return {
      width: (WIDTH[laneWidth] + 1.5) * unit,
      height: 15.5 * unit,
      borderWidth: 1.5 * unit,
      borderRadius: 2.25 * unit,
      borderColor: color,
    };
  }, [color, laneWidth, size]);
  return (
    <View
      pointerEvents="none"
      aria-hidden
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      style={outer}
    >
      <View style={mark} />
    </View>
  );
}
