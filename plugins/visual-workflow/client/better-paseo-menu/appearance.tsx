import type { PluginTheme } from "@getpaseo/plugin";
import { createContext, type ReactNode, type Ref, useContext, useMemo } from "react";
import {
  PixelRatio,
  Platform,
  StyleSheet,
  Text,
  type TextProps,
  type TextStyle,
  type ViewStyle,
} from "react-native";

export const radiusV2 = { menu: 10 };
export const HOST_FONT = { sm: 12, base: 14 };
export const STATUS_LIGHT = { danger: "#f12e2f" };
export const STATUS_DARK = { danger: "#f7796d" };

const FontScale = createContext(1);

export function MenuTypography({ theme, children }: { theme: PluginTheme; children: ReactNode }) {
  const size = (theme as { typography?: { fontSize?: { ui?: number } } }).typography?.fontSize?.ui;
  const fallback = Platform.OS === "web" ? 14 : 15;
  const scale = (size && Number.isFinite(size) && size > 0 ? size : fallback) / HOST_FONT.base;
  return <FontScale.Provider value={scale}>{children}</FontScale.Provider>;
}

export function useTasksFontScale() {
  return useContext(FontScale);
}

export const HAIRLINE = StyleSheet.hairlineWidth;

export function devicePixel(): number {
  return Platform.OS === "web" ? 1 / Math.max(1, PixelRatio.get()) : StyleSheet.hairlineWidth;
}

export function themeKey(theme: PluginTheme) {
  const { surface0, border, foreground, statusDanger } = theme.colors;
  return [surface0, border, foreground, statusDanger].join(";");
}

interface Rgba {
  r: number;
  g: number;
  b: number;
  a: number;
}

function parseColor(color: string): Rgba | null {
  const value = color.trim();
  if (value.startsWith("#")) {
    let hex = value.slice(1);
    if (hex.length === 3 || hex.length === 4) {
      hex = [...hex].map((c) => c + c).join("");
    }
    if (!/^[0-9a-f]{6}([0-9a-f]{2})?$/i.test(hex)) return null;
    const channel = (i: number) => Number.parseInt(hex.slice(i, i + 2), 16);
    return {
      r: channel(0),
      g: channel(2),
      b: channel(4),
      a: hex.length === 8 ? channel(6) / 255 : 1,
    };
  }
  const body = /^rgba?\(([^)]+)\)$/i.exec(value)?.[1];
  if (!body) return null;
  const [r, g, b, a = 1] = body
    .split(/[\s,/]+/)
    .filter(Boolean)
    .map(Number);
  if (r === undefined || g === undefined || b === undefined) return null;
  if ([r, g, b, a].some(Number.isNaN)) return null;
  return { r, g, b, a };
}

/** Linear blend from `from` towards `to`; `t = 0` returns `from`. */
export function mix(from: string, to: string, t: number): string {
  const a = parseColor(from);
  const b = parseColor(to);
  if (!a || !b) return from;
  const channel = (x: number, y: number) =>
    Math.round(x + (y - x) * t)
      .toString(16)
      .padStart(2, "0");
  return `#${channel(a.r, b.r)}${channel(a.g, b.g)}${channel(a.b, b.b)}`;
}

export const EDGE_WIDTH = 0.5;

/**
 * The edge's colour: the theme's border a little toward the text. On dark
 * Paseo the border nearly matches the panels it rings, and half a line of it
 * vanishes; the task board's button outlines are mixed the same way.
 */
export function edgeTone(border: string, foreground: string, dark: boolean): string {
  // A theme without one of them (a partial host theme) keeps what it has.
  if (!border || !foreground) return border || foreground;
  return mix(border, foreground, dark ? 0.2 : 0.05);
}

/** A ring and, outside it, the layer's own shadow: one `box-shadow` value. */
export function edgeShadow(color: string, shadow?: string | null): string {
  return shadow && shadow !== "none"
    ? `0px 0px 0px ${EDGE_WIDTH}px ${color}, ${shadow}`
    : `0px 0px 0px ${EDGE_WIDTH}px ${color}`;
}

/**
 * The style for a floating layer's edge and shadow. On web it replaces any
 * border (width 0), so a layer sized by its border loses that much on each
 * side; `os` is for tests and previews that draw another platform.
 */
export function floatEdge(
  color: string,
  shadow?: string | null,
  os: string = Platform.OS,
): ViewStyle {
  if (os === "web") return { borderWidth: 0, boxShadow: edgeShadow(color, shadow) } as ViewStyle;
  return {
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: color,
    ...(shadow ? { boxShadow: shadow } : null),
  } as ViewStyle;
}

export const DROPDOWN_REVEAL = {
  ms: 100,
  shift: 3,
  scale: 0.98,
  opacity: 0.9,
  cssEase: "cubic-bezier(0.2, 0.8, 0.2, 1)",
} as const;

/** Match Paseo's rounded UI ramp; nested spans keep inheriting their parent. */
export function TaskText({ style, ...props }: TextProps & { ref?: Ref<Text> }) {
  const scale = useTasksFontScale();
  const textStyle = useMemo(() => {
    if (scale === 1) return style;
    const authored = StyleSheet.flatten(style);
    const scaled: TextStyle = {};
    if (typeof authored?.fontSize === "number")
      scaled.fontSize = Math.round(authored.fontSize * scale);
    if (typeof authored?.lineHeight === "number")
      scaled.lineHeight = Math.round(authored.lineHeight * scale);
    return [style, scaled];
  }, [scale, style]);
  return <Text {...props} style={textStyle} />;
}

/** Keep the authored target size, growing only when larger text needs room. */
export function taskControlHeight(height: number, scale: number): number {
  return Math.round(height * Math.max(1, scale));
}
