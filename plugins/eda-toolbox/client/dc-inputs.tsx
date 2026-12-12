import { Icon } from "@getpaseo/plugin/client/ui";
import { useCallback, useMemo } from "react";
import {
  Pressable,
  Text,
  View,
  type PressableStateCallbackType,
  type ViewStyle,
} from "react-native";
import { dcInputSummary } from "../shared/flow-form";
import { type SharedProps } from "./model";
import { Copy, rail } from "./ui";

type Inputs = ReturnType<typeof dcInputSummary>;
type Base = Pick<SharedProps, "tr" | "compact" | "colors"> & { currentPage?: string };
interface Entry extends Base {
  name: string;
  value: string;
  icon: string;
  page: string;
  edit(page: string): void;
  missing: boolean;
}
const strip = { ...rail, alignItems: "stretch", gap: 6 } as const;
const stack = { gap: 6 } as const;
const flex = { flex: 1, minWidth: 0, gap: 2 } as const;

function InputEntry({
  name,
  value,
  icon,
  page,
  missing,
  edit,
  compact,
  colors,
  tr,
  currentPage,
}: Entry) {
  const local = page === currentPage;
  const indicator = local ? "Check" : "ChevronRight";
  const go = useCallback(() => edit(page), [edit, page]);
  const paint = useCallback(
    (state: PressableStateCallbackType): ViewStyle => ({
      ...rail,
      flexWrap: "nowrap",
      gap: 9,
      minWidth: 0,
      flexGrow: 1,
      flexBasis: compact ? 230 : 145,
      paddingHorizontal: 10,
      paddingVertical: 9,
      borderWidth: 1,
      borderRadius: 7,
      borderColor: colors.border,
      backgroundColor:
        !local && (state.pressed || ("hovered" in state && state.hovered))
          ? colors.surface2
          : colors.surface0,
    }),
    [colors, compact, local],
  );
  const detail = useMemo(
    () => ({
      fontSize: 13,
      fontWeight: "500" as const,
      lineHeight: 18,
      color: missing ? colors.statusWarning : colors.foreground,
    }),
    [colors, missing],
  );
  return (
    <Pressable
      disabled={local}
      accessibilityRole={local ? "text" : "button"}
      accessibilityLabel={tr(name) + " · " + value}
      style={paint}
      onPress={go}
    >
      <Icon name={icon} color={colors.foregroundMuted} size={17} />
      <View style={flex}>
        <Copy colors={colors} quiet>
          {tr(name)}
        </Copy>
        <Text style={detail} numberOfLines={2}>
          {value}
        </Text>
      </View>
      <Icon
        name={missing ? "CircleAlert" : indicator}
        color={missing ? colors.statusWarning : colors.foregroundMuted}
        size={15}
      />
    </Pressable>
  );
}

export function DcInputs({
  summary,
  edit,
  ...base
}: Base & { summary: Inputs; edit(page: string): void }) {
  const { tr, colors } = base;
  const { top, sourceFiles, fileList, libraries, missing } = summary;
  const invalidTop = missing.some((item) => item.field === "design.top");
  const sources = [
    sourceFiles ? tr("Files") + " · " + sourceFiles : "",
    fileList ? tr("File list") : "",
  ]
    .filter(Boolean)
    .join(" + ");
  return (
    <View style={stack} testID="eda-dc-inputs">
      <View style={rail}>
        <Copy colors={colors} strong>
          {tr("Design Compiler inputs")}
        </Copy>
        <Copy colors={colors} quiet>
          {tr("Configured")} · {3 - missing.length}/3
        </Copy>
      </View>
      <View style={strip}>
        <InputEntry
          {...base}
          name="Top module"
          icon="Cpu"
          value={invalidTop ? tr("Enter a module name") : top}
          missing={invalidTop}
          page="rtl"
          edit={edit}
        />
        <InputEntry
          {...base}
          name="RTL sources"
          icon="FileCode"
          value={sources || tr("Choose RTL or a file list")}
          missing={!sources}
          page="rtl"
          edit={edit}
        />
        <InputEntry
          {...base}
          name="Target libraries"
          icon="Database"
          value={libraries ? tr("Files") + " · " + libraries : tr("Add a .db library")}
          missing={!libraries}
          page="inputs"
          edit={edit}
        />
      </View>
      <Copy colors={colors} quiet>
        {tr("Check the top module against the RTL. Generation reads the selected files.")}
      </Copy>
    </View>
  );
}
