import type { PluginScreenProps } from "@getpaseo/plugin/client";
import { useCallback, useMemo, useRef, useState } from "react";
import { type LayoutChangeEvent, Pressable, StyleSheet, Text, View } from "react-native";
import { LANE_WIDTHS, type LaneWidth } from "../shared/workflow-board-settings.js";
import {
  MenuTypography,
  mix,
  taskControlHeight,
  useTasksFontScale,
} from "./better-paseo-menu/appearance.js";
import {
  type BarBoxes,
  type BarLayout,
  type Box,
  nextBarLayout,
} from "./better-paseo-menu/label-fit.js";
import { LaneWidthMark } from "./better-paseo-menu/lane-width-mark.js";
import type { MenuSection } from "./better-paseo-menu/menu-model.js";
import { useLabels } from "./labels.js";
import { laneWidthNames } from "./workflow-lane-width-settings.js";

type Theme = PluginScreenProps["theme"];
const styles = StyleSheet.create({
  group: { flexDirection: "row", alignItems: "center", gap: 10, flexShrink: 0 },
  segments: {
    flexDirection: "row",
    padding: 2,
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: 6,
  },
  segment: {
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: 6,
    borderRadius: 4,
  },
  measure: { position: "absolute", top: 0, left: 0, opacity: 0, alignItems: "flex-start" },
  measureGroup: { flexDirection: "row", alignItems: "center", gap: 10 },
});

export function laneWidthMenuSections(
  theme: Theme,
  width: LaneWidth,
  choose: (width: LaneWidth) => void,
  tr: ReturnType<typeof useLabels>,
  disabled: boolean,
): MenuSection[] {
  return [
    {
      key: "lane-width",
      items: LANE_WIDTHS.map((value) => ({
        key: value,
        label: tr(laneWidthNames[value]),
        leading: <LaneWidthMark laneWidth={value} size={16} color={theme.colors.foregroundMuted} />,
        checked: value === width,
        onSelect: () => choose(value),
        disabled,
      })),
    },
  ];
}

function LaneWidthSegment({
  theme,
  value,
  selected,
  onChange,
  disabled,
}: {
  theme: Theme;
  value: LaneWidth;
  selected: boolean;
  onChange(value: LaneWidth): void;
  disabled: boolean;
}) {
  const tr = useLabels();
  const scale = useTasksFontScale();
  const inner = taskControlHeight(28, scale) - 6;
  const [hover, setHover] = useState(false);
  const [pressed, setPressed] = useState(false);
  const { colors } = theme;
  const press = useCallback(() => onChange(value), [onChange, value]);
  const enter = useCallback(() => setHover(true), []);
  const leave = useCallback(() => setHover(false), []);
  const down = useCallback(() => setPressed(true), []);
  const up = useCallback(() => setPressed(false), []);
  const state = useMemo(() => ({ checked: selected, disabled }), [selected, disabled]);
  const style = useMemo(() => {
    const base = selected ? colors.surface2 : colors.surface0;
    let backgroundColor = selected ? base : "transparent";
    if (hover || pressed) backgroundColor = mix(base, colors.foreground, pressed ? 0.08 : 0.05);
    return { ...styles.segment, height: inner, minWidth: inner + 8, backgroundColor };
  }, [colors, hover, inner, pressed, selected]);
  return (
    <Pressable
      accessibilityRole="radio"
      accessibilityLabel={tr(laneWidthNames[value])}
      accessibilityState={state}
      aria-checked={selected}
      disabled={disabled}
      onPress={press}
      onHoverIn={enter}
      onHoverOut={leave}
      onPressIn={down}
      onPressOut={up}
      style={style}
    >
      <LaneWidthMark
        laneWidth={value}
        size={taskControlHeight(16, scale)}
        color={selected ? colors.foreground : colors.foregroundMuted}
      />
    </Pressable>
  );
}

function InlineLaneWidths({
  theme,
  value,
  onChange,
  disabled,
}: {
  theme: Theme;
  value: LaneWidth;
  onChange(value: LaneWidth): void;
  disabled: boolean;
}) {
  const tr = useLabels();
  const scale = useTasksFontScale();
  const style = useMemo(
    () => ({
      ...styles.segments,
      height: taskControlHeight(28, scale),
      borderColor: theme.colors.border,
    }),
    [scale, theme.colors.border],
  );
  const caption = useMemo(
    () => ({ color: theme.colors.foregroundMuted, fontSize: Math.round(14 * scale) }),
    [theme.colors.foregroundMuted, scale],
  );
  return (
    <View style={styles.group}>
      <Text style={caption} numberOfLines={1}>
        {tr("Lane width")}
      </Text>
      <View
        testID="workflow-lane-width-segments"
        accessibilityRole="radiogroup"
        accessibilityLabel={tr("Lane width")}
        style={style}
      >
        {LANE_WIDTHS.map((width) => (
          <LaneWidthSegment
            key={width}
            theme={theme}
            value={width}
            selected={width === value}
            onChange={onChange}
            disabled={disabled}
          />
        ))}
      </View>
    </View>
  );
}

export function WorkflowLaneWidthSegments(props: Parameters<typeof InlineLaneWidths>[0]) {
  return (
    <MenuTypography theme={props.theme}>
      <InlineLaneWidths {...props} />
    </MenuTypography>
  );
}

interface MeasureProps {
  onLayout(event: LayoutChangeEvent): void;
  label: string;
  scale: number;
}
function LaneWidthMeasure({ onLayout, label, scale }: MeasureProps) {
  const text = useMemo(() => ({ fontSize: Math.round(14 * scale) }), [scale]);
  const dummy = useMemo(() => ({ width: 3 * (taskControlHeight(28, scale) + 2) + 6 }), [scale]);
  return (
    <View style={styles.measure} pointerEvents="none" aria-hidden accessibilityElementsHidden>
      <View onLayout={onLayout} style={styles.measureGroup}>
        <Text numberOfLines={1} style={text}>
          {label}
        </Text>
        <View style={dummy} />
      </View>
    </View>
  );
}

const toolbarGap = 8;

export function useToolbarLaneWidthFit(enabled: boolean, scale: number, words: readonly string[]) {
  const [layout, setLayout] = useState<BarLayout>({ compact: false, inlineLaneWidth: false });
  const boxes = useRef<Partial<Record<keyof BarBoxes, Box & BarLayout>>>({});
  const widths = useRef(new Map<string, number>());
  const lane = useRef<{ width: number; inline: boolean } | undefined>(undefined);
  const target = useRef<number | undefined>(undefined);
  const latest = useRef(layout);
  latest.current = layout;

  const decide = useCallback(() => {
    if (!enabled) return;
    const { bar, filters, end, controls } = boxes.current;
    const before = latest.current;
    if (
      !bar ||
      !filters ||
      !end ||
      !controls ||
      end.compact !== before.compact ||
      controls.compact !== before.compact ||
      end.inlineLaneWidth !== before.inlineLaneWidth
    )
      return;
    const measured = words.map((word) => widths.current.get(word));
    const extras = measured.every((value) => value !== undefined)
      ? measured.reduce<number>(
          (sum, width) => sum + (width ?? 0) + taskControlHeight(21, scale),
          40,
        )
      : null;
    const extra =
      lane.current?.inline === before.inlineLaneWidth && target.current
        ? target.current - lane.current.width
        : null;
    const next = nextBarLayout(before, { bar, filters, end, controls }, extras, extra);
    if (next.compact !== before.compact || next.inlineLaneWidth !== before.inlineLaneWidth) {
      latest.current = next;
      setLayout(next);
    }
  }, [enabled, scale, words]);

  const handlers = useMemo(() => {
    const box = (name: keyof BarBoxes) => (event: LayoutChangeEvent) => {
      const { x, y, width } = event.nativeEvent.layout;
      boxes.current[name] = { x, y, width: name === "bar" ? width - toolbarGap : width, ...layout };
      decide();
    };
    return { bar: box("bar"), end: box("end"), filters: box("filters"), controls: box("controls") };
  }, [decide, layout]);

  const measureLane = useCallback(
    (event: LayoutChangeEvent) => {
      lane.current = { width: event.nativeEvent.layout.width, inline: layout.inlineLaneWidth };
      decide();
    },
    [decide, layout.inlineLaneWidth],
  );
  const measureTarget = useCallback(
    (event: LayoutChangeEvent) => {
      target.current = event.nativeEvent.layout.width;
      decide();
    },
    [decide],
  );
  const measureWord = useCallback(
    (word: string, event: LayoutChangeEvent) => {
      widths.current.set(word, event.nativeEvent.layout.width);
      decide();
    },
    [decide],
  );
  return { ...layout, handlers, measureLane, measureTarget, measureWord };
}

function MeasuredWord({
  word,
  size,
  measure,
}: {
  word: string;
  size: number;
  measure(word: string, event: LayoutChangeEvent): void;
}) {
  const style = useMemo(
    () => ({ fontSize: size, fontWeight: "500" as const, maxWidth: 160 }),
    [size],
  );
  const onLayout = useCallback((event: LayoutChangeEvent) => measure(word, event), [measure, word]);
  return (
    <Text style={style} numberOfLines={1} onLayout={onLayout}>
      {word}
    </Text>
  );
}

export function LaneWidthMeasurements({
  fit,
  words,
  label,
  scale,
}: {
  fit: ReturnType<typeof useToolbarLaneWidthFit>;
  words: readonly string[];
  label: string;
  scale: number;
}) {
  return (
    <>
      <LaneWidthMeasure onLayout={fit.measureTarget} label={label} scale={scale} />
      <View style={styles.measure} pointerEvents="none" aria-hidden accessibilityElementsHidden>
        {words.map((word) => (
          <MeasuredWord
            key={word}
            word={word}
            size={Math.round(14 * scale)}
            measure={fit.measureWord}
          />
        ))}
      </View>
    </>
  );
}
