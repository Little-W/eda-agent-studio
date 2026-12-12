import type { PluginSurfaceProps } from "@getpaseo/plugin/client";
import { Icon } from "@getpaseo/plugin/client/ui";
import { useCallback, useMemo } from "react";
import { Pressable, Text, type PressableStateCallbackType } from "react-native";

export type WorkflowActionTone = "default" | "primary" | "danger" | "ghost";

export function WorkflowAction({
  label,
  theme,
  compact,
  icon,
  tone = "default",
  disabled,
  selected,
  onPress,
}: {
  label: string;
  theme: PluginSurfaceProps["theme"];
  compact: boolean;
  icon?: string;
  tone?: WorkflowActionTone;
  disabled?: boolean;
  selected?: boolean;
  onPress: () => void;
}) {
  const { colors } = theme;
  const color = {
    default: colors.foreground,
    primary: colors.accentForeground,
    danger: colors.statusDanger,
    ghost: colors.foreground,
  }[tone];
  const text = useMemo(
    () => ({ color, fontWeight: "500" as const, fontSize: 13, lineHeight: 18, flexShrink: 1 }),
    [color],
  );
  const backgroundColor = {
    default: selected ? colors.surface2 : colors.surface0,
    primary: colors.accent,
    danger: colors.surface0,
    ghost: "transparent",
  }[tone];
  const accessibilityState = useMemo(() => ({ disabled, selected }), [disabled, selected]);
  const style = useMemo(
    () => ({
      alignSelf: "flex-start" as const,
      flexDirection: "row" as const,
      alignItems: "center" as const,
      justifyContent: "center" as const,
      minHeight: compact ? 44 : 32,
      gap: 6,
      paddingHorizontal: 10,
      maxWidth: "100%" as const,
      borderRadius: 7,
      borderWidth: tone === "ghost" ? 0 : 1,
      borderColor: tone === "primary" || selected ? colors.accent : colors.border,
      backgroundColor,
      opacity: disabled ? 0.48 : 1,
    }),
    [colors, compact, disabled, tone, selected, backgroundColor],
  );
  const feedback = useCallback(
    (state: PressableStateCallbackType) => {
      if (disabled) return style;
      if (state.pressed) return [style, { opacity: 0.78 }];
      if (tone !== "primary" && "hovered" in state && state.hovered)
        return [style, { backgroundColor: colors.surface2 }];
      return style;
    },
    [style, disabled, tone, colors.surface2],
  );
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={accessibilityState}
      disabled={disabled}
      onPress={onPress}
      style={feedback}
    >
      {icon ? <Icon name={icon} size={14} color={color} /> : null}
      <Text style={text}>{label}</Text>
    </Pressable>
  );
}
