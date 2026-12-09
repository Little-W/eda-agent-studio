import type { PluginSurfaceProps } from "@getpaseo/plugin/client";
import { Icon } from "@getpaseo/plugin/client/ui";
import { useMemo } from "react";
import { Pressable, Text } from "react-native";

export type WorkflowActionTone = "default" | "primary" | "danger";

export function WorkflowAction({
  label,
  theme,
  compact,
  icon,
  tone = "default",
  disabled,
  onPress,
}: {
  label: string;
  theme: PluginSurfaceProps["theme"];
  compact: boolean;
  icon?: string;
  tone?: WorkflowActionTone;
  disabled?: boolean;
  onPress: () => void;
}) {
  const { colors } = theme;
  const color = {
    default: colors.foreground,
    primary: colors.accentForeground,
    danger: colors.statusDanger,
  }[tone];
  const text = useMemo(
    () => ({ color, fontWeight: "500" as const, fontSize: 13, lineHeight: 18 }),
    [color],
  );
  const accessibilityState = useMemo(() => ({ disabled }), [disabled]);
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
      borderWidth: 1,
      borderColor: tone === "primary" ? colors.accent : colors.border,
      backgroundColor: tone === "primary" ? colors.accent : colors.surface0,
      opacity: disabled ? 0.48 : 1,
    }),
    [colors, compact, disabled, tone],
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
