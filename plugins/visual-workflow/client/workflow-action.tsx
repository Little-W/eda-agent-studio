import type { PluginSurfaceProps } from "@getpaseo/plugin/client";
import { Icon } from "@getpaseo/plugin/client/ui";
import { useMemo } from "react";
import { Pressable, Text } from "react-native";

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
    () => ({ color, fontWeight: "500" as const, fontSize: 13, lineHeight: 18 }),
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
      borderRadius: 6,
      borderWidth: tone === "ghost" ? 0 : 1,
      borderColor: tone === "primary" || selected ? colors.accent : colors.border,
      backgroundColor,
      opacity: disabled ? 0.48 : 1,
    }),
    [colors, compact, disabled, tone, selected, backgroundColor],
  );
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={accessibilityState}
      disabled={disabled}
      onPress={onPress}
      style={style}
    >
      {icon ? <Icon name={icon} size={14} color={color} /> : null}
      <Text style={text}>{label}</Text>
    </Pressable>
  );
}
