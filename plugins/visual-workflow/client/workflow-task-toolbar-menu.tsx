import type { PluginScreenProps } from "@getpaseo/plugin/client";
import { Icon, ProviderIcon } from "@getpaseo/plugin/client/ui";
import { type ReactNode, useCallback, useMemo, useRef, useState } from "react";
import {
  Modal,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  View,
  useWindowDimensions,
} from "react-native";
import {
  MenuTypography,
  mix,
  taskControlHeight,
  useTasksFontScale,
} from "./better-paseo-menu/appearance.js";
import {
  CascadeMenu,
  MENU,
  type MenuItem,
  type MenuSection,
} from "./better-paseo-menu/cascade-menu.js";
import { foldPath } from "./better-paseo-menu/fold-path.js";
import { MENU_EDGE, menuWidth } from "./better-paseo-menu/menu-model.js";
import { identityColor, ProjectIcon } from "./better-paseo-menu/project-icon.js";
import { useLabels } from "./labels.js";
import type { BoardSort } from "./workflow-task-board.js";
import {
  type FilterChoices,
  type FilterOption,
  shownWorkflowChoices,
} from "./workflow-task-filter-data.js";

type Theme = PluginScreenProps["theme"];
type Translate = ReturnType<typeof useLabels>;
export type ToolbarMenuKind = "agent" | "label" | "project" | "workspace" | "sort" | "laneWidth";
export const toolbarMenuIcons: Record<ToolbarMenuKind, string> = {
  agent: "Bot",
  label: "Tag",
  project: "FolderKanban",
  workspace: "FolderGit2",
  sort: "ArrowUpDown",
  laneWidth: "PanelTop",
};
const widths: Record<ToolbarMenuKind, number> = {
  project: 280,
  workspace: 260,
  agent: 240,
  label: 200,
  sort: 220,
  laneWidth: 180,
};
const projectPathColumns = Math.floor(
  (widths.project - 2 * MENU.inset - 2 * 8 - 16 - 3 * MENU.gap - 20 - 14) / 6,
);

function projectPath(path: string, home?: string) {
  const directory = home?.replace(/[\\/]+$/, "");
  if (!directory) return foldPath(path, projectPathColumns, 1);
  const comparablePath = path.replace(/\\/g, "/");
  const comparableHome = directory.replace(/\\/g, "/");
  const windows = /^[A-Za-z]:\/|^\/\//.test(comparableHome);
  const norm = (value: string) => (windows ? value.toLowerCase() : value);
  const sameOrBelow =
    norm(comparablePath) === norm(comparableHome) ||
    norm(comparablePath).startsWith(`${norm(comparableHome)}/`);
  return foldPath(sameOrBelow ? `~${path.slice(directory.length)}` : path, projectPathColumns, 1);
}

function optionItem(
  option: FilterOption,
  choose: (id: string) => void,
  mark: Pick<MenuItem, "leading" | "icon">,
): MenuItem {
  return {
    key: option.id,
    label: option.label,
    ...mark,
    hint: String(option.count),
    checked: option.on,
    keepOpen: true,
    onSelect: () => choose(option.id),
  };
}

function emptySection(tr: Translate): MenuSection[] {
  return [
    { key: "empty", items: [{ key: "empty", label: tr("Nothing to filter yet"), disabled: true }] },
  ];
}

export function taskToolbarMenus({
  choices,
  showEmpty,
  toggleEmpty,
  project,
  workspace,
  provider,
  label,
  tr,
  home,
  hostId,
}: {
  choices: FilterChoices;
  showEmpty: boolean;
  toggleEmpty(): void;
  project(id: string): void;
  workspace(id: string): void;
  provider(id: string): void;
  label(id: string): void;
  tr: Translate;
  home?: string;
  hostId: string;
}): Record<Exclude<ToolbarMenuKind, "sort" | "laneWidth">, MenuSection[]> {
  const shown = shownWorkflowChoices(choices, showEmpty);
  const projects = shown.projects.filter(({ projectId }) => projectId);
  const footer = {
    key: "empty-groups",
    items: [
      {
        key: "empty-groups",
        label: tr("Show all"),
        icon: showEmpty ? "Layers" : "ListFilter",
        checked: showEmpty,
        keepOpen: true,
        onSelect: toggleEmpty,
      },
    ],
  };
  return {
    project: [
      ...(projects.length
        ? [
            {
              key: "projects",
              items: projects.map((group) => {
                const item = optionItem(
                  {
                    id: group.projectId,
                    label: group.projectName,
                    count: group.count,
                    on: group.on,
                  },
                  project,
                  {
                    leading: <ProjectIcon location={group} size={16} hostId={hostId} />,
                  },
                );
                item.detail = group.projectPath ? projectPath(group.projectPath, home) : undefined;
                return item;
              }),
            },
          ]
        : emptySection(tr)),
      footer,
    ],
    workspace: [
      ...(shown.projects.length
        ? shown.projects.map((group) => ({
            key: group.projectId || "missing",
            title: group.projectName,
            titleLeading: group.projectId ? (
              <ProjectIcon location={group} size={14} hostId={hostId} />
            ) : undefined,
            items: group.items.map((item) =>
              optionItem(item, workspace, { icon: toolbarMenuIcons.workspace }),
            ),
          }))
        : emptySection(tr)),
      footer,
    ],
    agent: [
      ...(shown.providers.length
        ? [
            {
              key: "agents",
              items: shown.providers.map((item) =>
                optionItem(item, provider, {
                  leading: <ProviderIcon provider={item.id} size={16} hostId={hostId} />,
                }),
              ),
            },
          ]
        : emptySection(tr)),
      footer,
    ],
    label: shown.labels.length
      ? [
          {
            key: "labels",
            items: shown.labels.map((item) =>
              optionItem(item, label, {
                leading: <Icon name="Tag" size={16} color={identityColor(item.id)} />,
              }),
            ),
          },
        ]
      : emptySection(tr),
  };
}

interface SortField {
  id: string;
  label: string;
  icon: string;
  directions: readonly [BoardSort, BoardSort];
}
const sortFields: readonly (readonly SortField[])[] = [
  [
    {
      id: "workspace",
      label: "Workspace",
      icon: toolbarMenuIcons.workspace,
      directions: ["workspace", "workspace-desc"],
    },
    {
      id: "project",
      label: "Project",
      icon: toolbarMenuIcons.project,
      directions: ["project", "project-desc"],
    },
    { id: "title", label: "Title", icon: "Type", directions: ["title-asc", "title-desc"] },
  ],
  [
    {
      id: "created",
      label: "Creation time",
      icon: "CalendarPlus",
      directions: ["created-newest", "created-oldest"],
    },
    {
      id: "updated",
      label: "Last update",
      icon: "History",
      directions: ["updated-newest", "updated-oldest"],
    },
  ],
];
export function taskSortMenus(
  current: BoardSort,
  choose: (sort: BoardSort) => void,
  tr: Translate,
): MenuSection[] {
  return [
    {
      key: "default",
      items: [
        {
          key: "default",
          label: tr("Default order"),
          icon: "ArrowUpDown",
          checked: current === "default",
          onSelect: () => choose("default"),
        },
      ],
    },
    ...sortFields.map((fields) => ({
      key: fields[0]!.id,
      items: fields.map(({ id, label, icon, directions }) => ({
        key: id,
        label: tr(label),
        icon,
        hint: directions.includes(current) ? tr(sortLabels[current]) : undefined,
        submenu: [
          {
            key: `${id}-directions`,
            items: directions.map((direction, index) => ({
              key: direction,
              label: tr(sortLabels[direction]),
              icon: sortDirectionIcon(id, index),
              checked: current === direction,
              onSelect: () => choose(direction),
            })),
          },
        ],
      })),
    })),
  ];
}

function sortDirectionIcon(field: string, index: number) {
  if (field === "created" || field === "updated")
    return index ? "ArrowUpNarrowWide" : "ArrowDownWideNarrow";
  return index ? "ArrowUpZA" : "ArrowDownAZ";
}

export const sortLabels: Record<BoardSort, string> = {
  default: "Sort",
  "updated-newest": "Recently updated",
  "updated-oldest": "Least recently updated",
  "created-newest": "Newest created",
  "created-oldest": "Oldest created",
  "title-asc": "Title A–Z",
  "title-desc": "Title Z–A",
  project: "Project A–Z",
  "project-desc": "Project Z–A",
  workspace: "Workspace A–Z",
  "workspace-desc": "Workspace Z–A",
};

const styles = StyleSheet.create({
  anchor: { maxWidth: "100%", flexShrink: 1 },
  trigger: {
    flexDirection: "row",
    justifyContent: "center",
    alignItems: "center",
    gap: 5,
    borderWidth: StyleSheet.hairlineWidth,
  },
  triggerText: { fontWeight: "500", flexShrink: 1, maxWidth: 160 },
  nativeRoot: { flex: 1 },
  nativeAnchor: { position: "absolute" },
});

interface MenuButtonProps {
  kind: ToolbarMenuKind;
  label: string;
  display: string;
  open: boolean;
  compact: boolean;
  theme: Theme;
  sections: MenuSection[];
  mark?: ReactNode;
  disabled?: boolean;
  toggle(kind: ToolbarMenuKind): void;
  close(): void;
}

export function TaskToolbarMenuButton(props: MenuButtonProps) {
  return (
    <MenuTypography theme={props.theme}>
      <TaskToolbarMenu {...props} />
    </MenuTypography>
  );
}

function TaskToolbarMenu({
  kind,
  label,
  display,
  open,
  compact,
  theme,
  sections,
  mark,
  disabled = false,
  toggle,
  close,
}: MenuButtonProps) {
  const tr = useLabels();
  const { colors } = theme;
  const anchor = useRef<View>(null);
  const { width: windowWidth, height: windowHeight } = useWindowDimensions();
  const scale = useTasksFontScale();
  const [anchorRect, setAnchorRect] = useState({ x: 0, y: 0, width: 0, height: 0 });
  const [hovered, setHovered] = useState(false);
  const [pressed, setPressed] = useState(false);
  const onHover = useCallback(() => setHovered(true), []);
  const out = useCallback(() => setHovered(false), []);
  const down = useCallback(() => setPressed(true), []);
  const up = useCallback(() => setPressed(false), []);
  const size = taskControlHeight(compact ? 30 : 28, scale);
  const width = menuWidth(widths[kind], scale, windowWidth - MENU_EDGE * 2);
  const isWeb = Platform.OS === "web";
  const alignment = kind === "sort" ? "right" : "left";
  const left = alignment === "left" ? anchorRect.x : anchorRect.x + anchorRect.width - width;
  const adjusted = Math.max(MENU_EDGE, Math.min(left, windowWidth - width - MENU_EDGE));
  const show = useCallback(() => {
    if (open) {
      close();
      return;
    }
    anchor.current?.measureInWindow((x, y, w, h) => {
      setAnchorRect({ x, y, width: w, height: h });
      toggle(kind);
    });
  }, [close, kind, open, toggle]);
  const anchorStyle = useMemo(() => ({ ...styles.anchor, zIndex: open ? 20 : 0 }), [open]);
  const triggerStyle = useMemo(
    () => ({
      ...styles.trigger,
      height: size,
      width: compact ? size : undefined,
      paddingHorizontal: compact ? 0 : 10,
      borderRadius: compact ? size / 2 : 6,
      borderColor: colors.border,
      backgroundColor: triggerFill(colors, open, hovered, pressed),
    }),
    [colors, compact, size, pressed, hovered, open],
  );
  const textStyle = useMemo(
    () => ({ ...styles.triggerText, color: colors.foreground, fontSize: Math.round(14 * scale) }),
    [colors.foreground, scale],
  );
  const a11y = useMemo(() => ({ expanded: open, disabled }), [disabled, open]);
  const searchLabels = useMemo(
    () => ({ placeholder: tr("Search"), clear: tr("Clear search"), empty: tr("No matches") }),
    [tr],
  );
  const search = kind === "project" || kind === "workspace" ? searchLabels : undefined;
  const nativePosition = useMemo(
    () => ({
      ...styles.nativeAnchor,
      width,
      left: adjusted,
      top: Math.min(anchorRect.y + anchorRect.height + 6, windowHeight - 156),
    }),
    [width, adjusted, anchorRect, windowHeight],
  );
  const menu = open ? (
    <CascadeMenu
      sections={sections}
      theme={theme}
      width={width}
      top={isWeb ? size + 6 : 0}
      align={isWeb ? alignment : "left"}
      horizontalShift={isWeb ? adjusted - left : 0}
      onClose={close}
      anchorRef={anchor}
      search={search}
      testID={`workflow-${kind}-menu`}
      accessibilityLabel={label}
      nativeScroll
    />
  ) : null;
  return (
    <View ref={anchor} collapsable={false} pointerEvents="box-none" style={anchorStyle}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={label}
        accessibilityState={a11y}
        disabled={disabled}
        aria-expanded={open}
        aria-haspopup="menu"
        onPress={show}
        onHoverIn={onHover}
        onHoverOut={out}
        onPressIn={down}
        onPressOut={up}
        style={triggerStyle}
      >
        {mark ?? (
          <Icon
            name={toolbarMenuIcons[kind]}
            size={compact ? 14 : 13}
            color={compact ? colors.foreground : colors.foregroundMuted}
          />
        )}
        {!compact && (
          <Text style={textStyle} numberOfLines={1}>
            {display}
          </Text>
        )}
        {!compact && <Icon name="ChevronDown" size={12} color={colors.foregroundMuted} />}
      </Pressable>
      {isWeb
        ? menu
        : open && (
            <Modal visible transparent onRequestClose={close} statusBarTranslucent>
              <View style={styles.nativeRoot} accessibilityViewIsModal>
                <Pressable
                  style={StyleSheet.absoluteFill}
                  accessibilityLabel={tr("Close menu")}
                  onPress={close}
                />
                <View style={nativePosition}>{menu}</View>
              </View>
            </Modal>
          )}
    </View>
  );
}

function triggerFill(colors: Theme["colors"], open: boolean, hovered: boolean, pressed: boolean) {
  const base = open ? colors.surface1 : colors.surface0;
  if (pressed) return mix(base, colors.foreground, 0.08);
  if (hovered) return mix(base, colors.foreground, 0.05);
  return open ? base : "transparent";
}
