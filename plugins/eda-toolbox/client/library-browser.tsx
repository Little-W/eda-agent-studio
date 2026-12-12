import { FlatList, Icon, Loading, ScrollView } from "@getpaseo/plugin/client/ui";
import type { UseQueryResult } from "@tanstack/react-query";
import { useCallback, useEffect, useMemo, useState } from "react";
import {
  Pressable,
  StyleSheet,
  Text,
  View,
  type ListRenderItemInfo,
  type PressableStateCallbackType,
} from "react-native";
import { reportKinds, type LibraryFile, type ReportFilters } from "../shared/reports";
import { ContextPicker, type ContextChoice } from "./context-picker";
import {
  reportOrigin,
  versionTitle,
  buildTree,
  treeRows,
  kindLabels,
  shortSize,
  type TreeRow,
} from "./library-tree";
import type { SharedProps } from "./model";
import { ListEntry } from "./motion";
import { Button, Copy, Field, Notice, rail, type Colors } from "./ui";

export interface LibraryData {
  files: LibraryFile[];
  limited: boolean;
}
type Props = Pick<SharedProps, "colors" | "tr" | "compact"> & {
  documents: boolean;
  catalog: UseQueryResult<LibraryData>;
  select: (target: { path: string }) => void;
};
const styles = StyleSheet.create({
  side: { gap: 9, padding: 12, minHeight: 0 },
  selectors: { flexDirection: "row", alignItems: "flex-start", gap: 8 },
  selector: { flex: 1, minWidth: 0 },
  filters: { gap: 9, paddingBottom: 8 },
  toolbar: { ...rail, justifyContent: "space-between", flexWrap: "nowrap" },
  row: {
    flexDirection: "row",
    alignItems: "center",
    gap: 7,
    borderRadius: 6,
    paddingRight: 8,
    marginBottom: 2,
  },
  recent: { width: "100%", maxWidth: 650, padding: 24, gap: 12, alignSelf: "center" },
  recentRow: { ...rail, flexWrap: "nowrap", padding: 10, borderRadius: 8 },
  copy: { flex: 1, minWidth: 0, gap: 3 },
  list: { flex: 1, minHeight: 0 },
});
const rowKey = (item: TreeRow) => item.key;
const hover = (state: PressableStateCallbackType) =>
  state.pressed || ("hovered" in state && !!state.hovered);
const noFiles: LibraryFile[] = [];

function iconFor(row: TreeRow, documents: boolean) {
  if ("file" in row) return documents ? "FileText" : "FileBarChart";
  if (row.level === "module") return "Cpu";
  if (row.level === "version") return "History";
  if (row.category) return "Layers";
  return row.expanded ? "FolderOpen" : "Folder";
}

function useAppearance(colors: Colors) {
  return useMemo(
    () =>
      StyleSheet.create({
        title: { color: colors.foreground, fontWeight: "700", fontSize: 16, flexShrink: 1 },
        count: { flex: 1, color: colors.foregroundMuted, fontSize: 12 },
        heading: { fontWeight: "600", fontSize: 17, color: colors.foreground },
        filename: { fontWeight: "600", fontSize: 14, color: colors.foreground },
        info: { color: colors.foregroundMuted, fontSize: 12 },
        detail: { color: colors.foregroundMuted, fontSize: 11 },
        label: { flex: 1, minWidth: 0, fontSize: 13, color: colors.foreground },
        highlighted: {
          flex: 1,
          minWidth: 0,
          fontSize: 13,
          color: colors.foreground,
          fontWeight: "600",
        },
      }),
    [colors],
  );
}

function TreeItem({
  row,
  selected,
  colors,
  compact,
  documents,
  activate,
}: {
  row: TreeRow;
  selected: boolean;
  colors: Colors;
  compact: boolean;
  documents: boolean;
  activate: (item: TreeRow) => void;
}) {
  const appearance = useAppearance(colors);
  const folder = "expanded" in row ? row : undefined;
  const category = folder?.category;
  const icon = iconFor(row, documents);
  const badge = "file" in row ? shortSize(row.file.size) : row.count;
  const fileTest = documents ? "eda-document-row" : "eda-report-row";
  const state = useMemo(
    () => (folder ? { expanded: folder.expanded } : { selected }),
    [folder, selected],
  );
  const indent = "file" in row ? 24 : 5;
  const press = useCallback(() => activate(row), [activate, row]);
  const rowStyle = useCallback(
    (interaction: PressableStateCallbackType) => {
      const background = hover(interaction) ? colors.surface1 : "transparent";
      return [
        styles.row,
        {
          paddingLeft: indent + Math.min(row.depth, 6) * 14,
          minHeight: compact ? 44 : 34,
          backgroundColor: selected ? colors.surface2 : background,
        },
      ];
    },
    [row.depth, compact, selected, colors, indent],
  );
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={"file" in row ? row.file.path : row.label}
      accessibilityState={state}
      testID={folder ? "eda-tree-branch" : fileTest}
      style={rowStyle}
      onPress={press}
    >
      {folder && (
        <Icon
          name={folder.expanded ? "ChevronDown" : "ChevronRight"}
          size={13}
          color={colors.foregroundMuted}
        />
      )}
      <Icon
        name={icon}
        size={15}
        color={selected || category ? colors.accent : colors.foregroundMuted}
      />
      <Text
        numberOfLines={1}
        ellipsizeMode="middle"
        style={category || selected ? appearance.highlighted : appearance.label}
      >
        {"file" in row ? (row.detail ?? row.file.name) : row.label}
      </Text>
      <Text numberOfLines={1} style={appearance.detail}>
        {badge}
      </Text>
    </Pressable>
  );
}

export function useLibraryTree({
  catalog,
  tr,
  documents,
  select,
  compact,
  colors,
  selection,
  focusModule,
  initialFilters,
}: Props & { selection?: string; focusModule?: string; initialFilters?: ReportFilters }) {
  const initial = initialFilters ?? {
    search: "",
    category: "",
    version: "",
    latest: false,
    folders: false,
    moduleName: undefined,
  };
  const [search, setSearch] = useState(initial.search);
  const [category, setCategory] = useState(initial.category);
  const [chosenModule, setModuleName] = useState(initial.moduleName);
  const moduleName = chosenModule ?? focusModule ?? "";
  useEffect(() => {
    if (focusModule && chosenModule === undefined) setModuleName(focusModule);
  }, [focusModule, chosenModule]);
  const [chosenVersion, setVersion] = useState(initial.version);
  const [latest, setLatest] = useState(initial.latest);
  const toggleLatest = useCallback(() => {
    setVersion("");
    setLatest((value) => !value);
    setMatches(new Map());
  }, []);
  const [folders, setFolders] = useState(initial.folders);
  const filters = useMemo(
    () => ({ search, category, moduleName, version: chosenVersion, latest, folders }),
    [search, category, moduleName, chosenVersion, latest, folders],
  );
  const [expanded, setExpanded] = useState(new Map<string, boolean>());
  const source = catalog.data?.files ?? noFiles;
  const modules = useMemo(() => {
    const names = new Set(
      source.map((f) => reportOrigin(f)?.moduleName).filter((n): n is string => !!n),
    );
    if (moduleName) names.add(moduleName);
    return [
      { label: tr("All modules"), value: "" },
      ...Array.from(names)
        .sort()
        .map((value) => ({ label: value, value })),
    ];
  }, [source, tr, moduleName]);
  const versions = useMemo(() => {
    const options: ContextChoice[] = [{ value: "", label: tr("All versions") }];
    if (!moduleName) return options;
    const seen = new Set<string>();
    for (const file of source) {
      const v = reportOrigin(file);
      if (!v || v.moduleName !== moduleName || seen.has(v.id)) continue;
      seen.add(v.id);
      const label = versionTitle(v, tr) + (v.current ? " · " + tr("Latest") : "");
      const detail = [v.id, v.generationId].filter(Boolean).join(" · ");
      const option = { value: "version:" + v.id, label, detail };
      if (v.current) options.splice(1, 0, option);
      else options.push(option);
    }
    return options;
  }, [source, tr, moduleName]);
  const version = versions.some((item) => item.value === chosenVersion) ? chosenVersion : "";
  const history =
    latest ||
    (moduleName ? versions.length > 2 : source.some((f) => reportOrigin(f)?.current === false));
  const files = useMemo(() => {
    const words = search.toLocaleLowerCase().split(/\s+/).filter(Boolean);
    return source.filter((file) => {
      if (category && file.kind !== category) return false;
      const v = reportOrigin(file);
      if (moduleName && moduleName !== v?.moduleName) return false;
      if (latest && !v?.current) return false;
      if (version && version !== "version:" + v?.id) return false;
      const name = [
        file.path,
        tr(kindLabels[file.kind]),
        v?.moduleName,
        v?.label,
        v?.id,
        v?.generationId,
        v?.projectRevision,
      ]
        .join(" ")
        .toLocaleLowerCase();
      return words.every((word) => name.includes(word));
    });
  }, [source, category, search, tr, latest, moduleName, version]);
  const tree = useMemo(
    () => buildTree(files, !documents && !folders, tr, selection),
    [files, documents, folders, tr, selection],
  );
  const filtered = !!(search.trim() || category || version);
  const [matches, setMatches] = useState(new Map<string, boolean>());
  const changeSearch = useCallback((value: string) => {
    setSearch(value);
    setMatches(new Map());
  }, []);
  const changeCategory = useCallback((value: string) => {
    setCategory(value);
    setMatches(new Map());
  }, []);
  const changeModule = useCallback((value: string) => {
    setModuleName(value);
    setVersion("");
    setMatches(new Map());
  }, []);
  const changeVersion = useCallback((value: string) => {
    setVersion(value);
    setLatest(false);
    setMatches(new Map());
  }, []);
  const toggleFolders = useCallback(() => setFolders((value) => !value), []);
  const overrides = filtered ? matches : expanded;
  const update = filtered ? setMatches : setExpanded;
  const rows = useMemo(
    () => treeRows(tree, overrides, files.length <= 24 || !!moduleName, filtered),
    [tree, overrides, filtered, files.length, moduleName],
  );
  const opened = rows.some((row) => "expanded" in row && row.expanded);
  const toggleAll = useCallback(() => {
    const next = new Map<string, boolean>();
    for (const row of treeRows(tree, new Map(), true, true))
      if ("expanded" in row) next.set(row.key, !opened);
    update(next);
  }, [tree, opened, update]);
  const activate = useCallback(
    (row: TreeRow) => {
      if ("file" in row) select({ path: row.file.path });
      else update((previous) => new Map(previous).set(row.key, !row.expanded));
    },
    [select, update],
  );
  const renderItem = useCallback(
    ({ item }: ListRenderItemInfo<TreeRow>) => (
      <TreeItem
        row={item}
        activate={activate}
        selected={"file" in item && selection === item.file.path}
        colors={colors}
        compact={compact}
        documents={documents}
      />
    ),
    [activate, selection, colors, compact, documents],
  );
  return {
    filters,
    source,
    files,
    search,
    changeSearch,
    category,
    changeCategory,
    modules,
    moduleName,
    changeModule,
    versions,
    version,
    changeVersion,
    latest,
    toggleLatest,
    history,
    folders,
    toggleFolders,
    opened,
    toggleAll,
    hasBranches: tree.children.size > 0,
    rows,
    renderItem,
  };
}

function emptyMessage(documents: boolean, filtered: boolean) {
  if (filtered)
    return documents ? "No documents match this search." : "No reports match these filters.";
  return documents
    ? "Add a README or a Markdown file to the project, then refresh."
    : "Run an EDA tool in this workspace, then refresh to see its reports.";
}

export function CatalogPane(
  props: Props & { visible: boolean; tree: ReturnType<typeof useLibraryTree>; refresh: () => void },
) {
  const { tr, colors, documents, compact, catalog, visible, refresh } = props;
  const { tree } = props;
  const appearance = useAppearance(colors);
  const container = useMemo(
    () =>
      StyleSheet.flatten([
        styles.side,
        compact || !documents
          ? { flex: 1 }
          : { width: 315, borderRightWidth: 1, borderRightColor: colors.border },
        !visible && { display: "none" as const },
      ]),
    [colors, compact, visible, documents],
  );
  const options = useMemo(
    () => [
      { value: "", label: tr("All report categories") },
      ...reportKinds
        .filter((kind) => tree.category === kind || tree.source.some((f) => f.kind === kind))
        .map((kind) => ({ value: kind, label: tr(kindLabels[kind]) })),
    ],
    [tr, tree.category, tree.source],
  );
  const filters = (
    <View style={styles.filters}>
      <Field
        colors={colors}
        label={tr(documents ? "Search documents" : "Search reports")}
        value={tree.search}
        onChange={tree.changeSearch}
        placeholder={tr(documents ? "Search by name or path" : "Module, version or file name")}
        compact={compact}
      />
      {tree.modules.length > 1 && (
        <View style={styles.selectors}>
          <View style={styles.selector}>
            <ContextPicker
              colors={colors}
              compact={compact}
              options={tree.modules}
              value={tree.moduleName}
              onChange={tree.changeModule}
              label={tr("Design module")}
              formControl
              testID="eda-report-module"
            />
          </View>
          {tree.versions.length > 2 && (
            <View style={styles.selector}>
              <ContextPicker
                colors={colors}
                compact={compact}
                options={tree.versions}
                value={tree.latest ? tree.versions[1]!.value : tree.version}
                onChange={tree.changeVersion}
                label={tr("Report version")}
                formControl
                testID="eda-report-version"
              />
            </View>
          )}
        </View>
      )}
      {!documents && (
        <ContextPicker
          colors={colors}
          compact={compact}
          options={options}
          value={tree.category}
          onChange={tree.changeCategory}
          label={tr("Report category")}
          formControl
          testID="eda-report-category"
        />
      )}
      <TreeToolbar tree={tree} colors={colors} compact={compact} tr={tr} documents={documents} />
      {catalog.isError && (
        <Notice colors={colors} error>
          {catalog.error.message}
        </Notice>
      )}
      {catalog.data?.limited && (
        <Copy colors={colors} quiet>
          {tr(
            documents
              ? "Showing up to 1,000 files. Some folders could not be fully listed."
              : "Some reports could not be listed.",
          )}
        </Copy>
      )}
      {catalog.isPending && <Loading />}
      {catalog.isSuccess && !tree.files.length && (
        <Copy colors={colors} quiet>
          {tr(emptyMessage(documents, !!tree.source.length))}
        </Copy>
      )}
    </View>
  );
  return (
    <View style={container}>
      <View style={styles.toolbar}>
        <Text accessibilityRole="header" style={appearance.title}>
          {tr(documents ? "Project documents" : "Workspace reports")}
        </Text>
        <Button
          colors={colors}
          compact={compact}
          icon="RefreshCw"
          label=""
          accessibleLabel={tr(documents ? "Refresh documents" : "Refresh reports")}
          disabled={catalog.isFetching}
          onPress={refresh}
        />
      </View>
      {!compact && filters}
      <FlatList
        style={styles.list}
        data={tree.rows}
        initialNumToRender={32}
        keyExtractor={rowKey}
        renderItem={tree.renderItem}
        ListHeaderComponent={compact ? filters : null}
        keyboardShouldPersistTaps="handled"
      />
    </View>
  );
}

function TreeToolbar({
  tree,
  colors,
  documents,
  tr,
  compact,
}: Pick<Props, "colors" | "tr" | "documents" | "compact"> & {
  tree: ReturnType<typeof useLibraryTree>;
}) {
  const appearance = useAppearance(colors);
  return (
    <View style={styles.toolbar}>
      <Text style={appearance.count}>
        {tr(documents ? "Documents" : "Reports")} · {tree.files.length}
        {tree.files.length !== tree.source.length ? " / " + tree.source.length : ""}
      </Text>
      {tree.history && (
        <Button
          colors={colors}
          compact={compact}
          primary={tree.latest}
          label={tr(tree.latest ? "All versions" : "Latest only")}
          onPress={tree.toggleLatest}
        />
      )}
      {!documents && (
        <Button
          colors={colors}
          compact={compact}
          label={tree.history ? "" : tr(tree.folders ? "By type" : "By folder")}
          accessibleLabel={tr(tree.folders ? "By type" : "By folder")}
          icon={tree.folders ? "Layers" : "Folder"}
          onPress={tree.toggleFolders}
        />
      )}
      {tree.hasBranches && (
        <Button
          colors={colors}
          compact={compact}
          label=""
          icon={tree.opened ? "ChevronsDownUp" : "ChevronsUpDown"}
          accessibleLabel={tr(tree.opened ? "Collapse all" : "Expand all")}
          onPress={tree.toggleAll}
        />
      )}
    </View>
  );
}

export function LibraryOverview({
  files,
  colors,
  documents,
  tr,
  select,
}: Props & { files: LibraryFile[] }) {
  const recent = files.slice(0, 5);
  const appearance = useAppearance(colors);
  return (
    <ScrollView style={styles.list} contentContainerStyle={styles.recent}>
      <Text accessibilityRole="header" style={appearance.heading}>
        {tr("Recently modified")}
      </Text>
      <Copy colors={colors} quiet>
        {tr(
          documents
            ? "Select a document to read it here."
            : "Select a report to inspect warnings, timing and coverage by line.",
        )}
      </Copy>
      {recent.map((file, index) => (
        <ListEntry index={index} key={file.path}>
          <RecentFile file={file} colors={colors} tr={tr} select={select} documents={documents} />
        </ListEntry>
      ))}
    </ScrollView>
  );
}

function RecentFile({
  file,
  colors,
  tr,
  select,
  documents,
}: Pick<Props, "colors" | "tr" | "select" | "documents"> & { file: LibraryFile }) {
  const appearance = useAppearance(colors);
  const version = reportOrigin(file);
  const open = useCallback(() => select({ path: file.path }), [select, file.path]);
  const rowStyle = useCallback(
    (state: PressableStateCallbackType) => [
      styles.recentRow,
      { backgroundColor: hover(state) ? colors.surface2 : colors.surface1 },
    ],
    [colors],
  );
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={tr("Preview") + " " + file.path}
      onPress={open}
      style={rowStyle}
    >
      <Icon name={documents ? "FileText" : "FileBarChart"} color={colors.accent} size={18} />
      <View style={styles.copy}>
        <Text numberOfLines={1} ellipsizeMode="middle" style={appearance.filename}>
          {file.name}
        </Text>
        <Text numberOfLines={1} ellipsizeMode="middle" style={appearance.info}>
          {version?.label
            ? [version.moduleName, versionTitle(version, tr)].filter(Boolean).join(" · ")
            : file.path}
        </Text>
        <Text style={appearance.info}>
          {tr(kindLabels[file.kind])} · {new Date(file.modifiedAt).toLocaleString()}
        </Text>
      </View>
      <Icon name="ChevronRight" size={15} color={colors.foregroundMuted} />
    </Pressable>
  );
}
