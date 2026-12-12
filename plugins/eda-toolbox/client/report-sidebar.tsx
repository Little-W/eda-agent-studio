import { defineSettings } from "@getpaseo/plugin";
import { useSettings } from "@getpaseo/plugin/client";
import { useCallback, useMemo, useRef, useState, type ReactNode } from "react";
import { Platform, StyleSheet, Text, View, type ViewProps } from "react-native";
import { z } from "zod";
import { useLabels } from "./labels";
import type { Colors } from "./ui";
import { resizeCursor, webDivider } from "./web";

const minimum = 270;
const defaultWidth = 315;
const preferences = defineSettings({
  id: "report-layout",
  scope: "device",
  version: 1,
  schema: z.object({ width: z.number().int().min(minimum).default(defaultWidth) }),
});

const styles = StyleSheet.create({
  full: { flex: 1, minWidth: 0 },
  hidden: { display: "none" },
  divider: {
    position: "absolute",
    top: 0,
    bottom: 0,
    right: -6,
    width: 13,
    alignItems: "center",
    justifyContent: "center",
    ...resizeCursor,
  },
});

function useSidebarWidth(available: number) {
  const settings = useSettings(preferences);
  const [draft, setDraft] = useState<number>();
  const [pending, setPending] = useState<number>();
  const origin = useRef<{ x: number; width: number } | null>(null);
  const maximum = Math.max(minimum, Math.min(available - 380, Math.floor(available * 0.65)));
  const clamp = (value: number) => Math.max(minimum, Math.min(maximum, Math.round(value)));
  const saved = settings.status === "ready" ? settings.values.width : defaultWidth;
  const width = clamp(draft ?? pending ?? saved);
  function commit(next: number) {
    setDraft(undefined);
    if (settings.status === "ready" && next !== saved) {
      setPending(next);
      void settings
        .save({ width: next }, settings.revision)
        .then(() => setPending((previous) => (previous === next ? undefined : previous)));
    }
  }
  function position(x: number) {
    const start = origin.current;
    return start ? clamp(start.width + x - start.x) : width;
  }
  return {
    width,
    minimum,
    maximum,
    dragging: draft !== undefined,
    start(x: number) {
      origin.current = { x, width };
      setDraft(width);
    },
    move(x: number) {
      if (origin.current) setDraft(position(x));
    },
    end(x: number) {
      if (!origin.current) return;
      const next = position(x);
      if (next !== origin.current.width) commit(next);
      else setDraft(undefined);
      origin.current = null;
    },
    cancel() {
      origin.current = null;
      setDraft(undefined);
    },
    set(next: number) {
      commit(clamp(next));
    },
    reset() {
      origin.current = null;
      commit(defaultWidth);
    },
  };
}

function nativeDivider(resize: ReturnType<typeof useSidebarWidth>): ViewProps {
  return {
    accessibilityRole: "adjustable",
    accessibilityValue: { min: minimum, max: resize.maximum, now: resize.width },
    accessibilityActions: [{ name: "increment" }, { name: "decrement" }],
    onAccessibilityAction: ({ nativeEvent }) =>
      resize.set(resize.width + (nativeEvent.actionName === "increment" ? 12 : -12)),
    onStartShouldSetResponder: () => true,
    onResponderGrant: (event) => resize.start(event.nativeEvent.pageX),
    onResponderMove: (event) => resize.move(event.nativeEvent.pageX),
    onResponderRelease: (event) => resize.end(event.nativeEvent.pageX),
    onResponderTerminate: resize.cancel,
  };
}

export function ReportSidebar({
  available,
  compact,
  visible,
  colors,
  children,
}: {
  available: number;
  compact: boolean;
  visible: boolean;
  colors: Colors;
  children: ReactNode;
}) {
  const tr = useLabels();
  const resize = useSidebarWidth(available);
  const [hovered, highlight] = useState(false);
  const [focused, focus] = useState(false);
  const onFocus = useCallback(() => focus(true), []);
  const onBlur = useCallback(() => focus(false), []);
  const active = hovered || focused || resize.dragging;
  const appearance = useMemo(
    () =>
      StyleSheet.create({
        pane: { width: resize.width, zIndex: 1 },
        dragArea: {
          position: "absolute",
          top: 0,
          bottom: 0,
          left: 6 - resize.width,
          width: available,
          ...resizeCursor,
        },
        line: {
          width: active ? 2 : 1,
          height: "100%",
          backgroundColor: active ? colors.accent : colors.border,
        },
        tip: {
          position: "absolute",
          right: 18,
          width: 174,
          backgroundColor: colors.surface1,
          borderColor: colors.border,
          borderWidth: 1,
          padding: 8,
          borderRadius: 6,
          color: colors.foreground,
          fontSize: 12,
          textAlign: "center",
        },
        grip: {
          position: "absolute",
          height: 36,
          width: 4,
          borderRadius: 2,
          backgroundColor: active ? colors.accent : colors.foregroundMuted,
          opacity: active ? 1 : 0.45,
        },
      }),
    [resize.width, active, colors, available],
  );
  const title = tr("Drag to resize the report sidebar. Double-click to reset.");
  const panelStyle = compact ? styles.full : appearance.pane;
  const handlers =
    Platform.OS === "web" ? webDivider({ ...resize, highlight }) : nativeDivider(resize);
  return (
    <View testID="eda-report-sidebar" style={visible ? panelStyle : styles.hidden}>
      {children}
      {!compact && (
        <View
          {...handlers}
          testID="eda-report-divider"
          accessibilityLabel={tr("Resize report sidebar")}
          onFocus={onFocus}
          onBlur={onBlur}
          style={styles.divider}
        >
          {resize.dragging && Platform.OS === "web" && <View style={appearance.dragArea} />}
          <View pointerEvents="none" style={appearance.line} />
          <View pointerEvents="none" style={appearance.grip} />
          {(hovered || resize.dragging) && (
            <Text pointerEvents="none" style={appearance.tip}>
              {resize.dragging ? resize.width + " px" : title}
            </Text>
          )}
        </View>
      )}
    </View>
  );
}
