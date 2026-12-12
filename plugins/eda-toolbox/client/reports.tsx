import type { ReportFilters } from "../shared/reports";
import type { RpcOutput } from "@getpaseo/plugin";
import { useRpc } from "@getpaseo/plugin/client";
import {
  Markdown,
  ScrollView,
  HtmlFrame,
  Loading,
  type HtmlFrameHandle,
} from "@getpaseo/plugin/client/ui";
import { useQuery, type UseQueryResult } from "@tanstack/react-query";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { StyleSheet, Text, View, type LayoutChangeEvent } from "react-native";
import { ReportSidebar } from "./report-sidebar";
import {
  edaReportEditor,
  edaReportList,
  edaReportRead,
  edaDocumentList,
  edaDocumentRead,
  type LibraryFile,
  type ReportVersion,
} from "../shared/reports";
import { CatalogPane, LibraryOverview, useLibraryTree, type LibraryData } from "./library-browser";
import { ReportVersionActions } from "./report-version-actions";
import { shortSize, reportOrigin } from "./library-tree";
import type { SharedProps } from "./model";
import { Button, Notice, rail, type Colors } from "./ui";

const editorWords = {
  title: "EDA report preview",
  filter: "Filter report markers",
  overview: "Report marker distribution. Click a mark to jump to its line.",
  markers: "Report markers",
  all: "All report markers",
  previous: "Previous marker",
  next: "Next marker",
  find: "Find in report",
  line: "Report line",
  goToLine: "Go to report line",
  go: "Go to line",
  error: "Report errors",
  warning: "Report warnings",
  timing: "Timing fields",
  drc: "DRC fields",
  coverage: "Coverage fields",
  area: "Area and power fields",
  success: "Successful checks",
} as const;

const frameTranslations: Record<string, string> = {
  "Report markers": "Markers",
  "All report markers": "All",
  "Report errors": "Errors",
  "Report warnings": "Warnings",
  "Report line": "Line",
  "Go to report line": "Go to line",
  "Go to line": "Go",
  "Find in report": "Find",
  "Timing fields": "Timing",
  "DRC fields": "DRC",
  "Coverage fields": "Coverage and scan",
  "Area and power fields": "Area and power",
};

export interface ReportTarget {
  path: string;
  line?: number;
  digest?: string;
}
type Strings = Pick<SharedProps, "tr" | "colors">;
type PreviewData = RpcOutput<typeof edaReportRead> | RpcOutput<typeof edaDocumentRead>;
type Preview = UseQueryResult<PreviewData>;
type EditorAsset = UseQueryResult<RpcOutput<typeof edaReportEditor>>;
const supportsPreview = typeof HtmlFrame !== "undefined";
type OnSelect = (target?: ReportTarget) => void;
type OpenSource = (path: string, line?: number) => void;
const styles = StyleSheet.create({
  document: { padding: 20, width: "100%", maxWidth: 820, alignSelf: "center" },
  surface: { flex: 1, minHeight: 0, flexDirection: "row" },
  panel: { flex: 1, minHeight: 0, minWidth: 0 },
  hidden: { display: "none" },
  heading: {
    ...rail,
    minHeight: 58,
    paddingVertical: 8,
    paddingHorizontal: 12,
    borderBottomWidth: 1,
  },
  headingCopy: { flex: 1, minWidth: 120, gap: 3 },
  status: { padding: 12, minHeight: 60 },
});
function useColors(colors: Colors) {
  return useMemo(
    () =>
      StyleSheet.create({
        surface: { ...styles.surface, backgroundColor: colors.surface0 },
        detail: { color: colors.foregroundMuted, fontSize: 11 },
        heading: { ...styles.heading, borderBottomColor: colors.border },
        headingTitle: { color: colors.foreground, fontSize: 14, fontWeight: "700" },
      }),
    [colors],
  );
}
type ReportStyles = ReturnType<typeof useColors>;
function isDark(color: string) {
  const match = /^#([a-f0-9]{6})/i.exec(color);
  const rgb = match
    ? match[1]?.match(/../g)?.map((value) => parseInt(value, 16))
    : /^rgba?\(([^)]+)\)/
        .exec(color)?.[1]
        ?.split(/[,\s]+/)
        .map(Number);
  return !!rgb && 0.2126 * (rgb[0] ?? 0) + 0.7152 * (rgb[1] ?? 0) + 0.0722 * (rgb[2] ?? 0) < 128;
}

function MonacoFrame({
  html,
  document,
  line,
  onLine,
  colors,
  tr,
}: Strings & { html: string; document?: string; line: number; onLine(line: number): void }) {
  const bridge = useRef<HtmlFrameHandle>(null);
  const serial = useRef(0);
  const [ready, setReady] = useState(false);
  const [rendered, setRendered] = useState(0);
  const [failed, setFailed] = useState(false);
  const dark = isDark(colors.surface0);
  const labels = useMemo(
    () =>
      Object.fromEntries(
        Object.entries(editorWords).map(([key, name]) => {
          const translated = tr(name);
          return [key, translated === name ? (frameTranslations[name] ?? name) : translated];
        }),
      ),
    [tr],
  );
  useEffect(() => {
    if (ready) bridge.current?.postMessage({ type: "report-init", dark, labels });
  }, [ready, dark, labels]);
  useEffect(() => {
    if (!ready || document === undefined || !bridge.current) return;
    const id = ++serial.current;
    const send = bridge.current.postMessage.bind(bridge.current);
    send({ type: "report-start", id, line });
    const chunkLength = 256 * 1024;
    for (let offset = 0; offset < document.length; offset += chunkLength) {
      send({
        type: "report-chunk",
        id,
        text: document.slice(offset, offset + chunkLength),
      });
    }
    send({ type: "report-end", id });
  }, [document, line, ready]);
  const receive = useCallback(
    (message: unknown) => {
      if (!message || typeof message !== "object") return;
      if ("type" in message && message.type === "report-editor-ready") setReady(true);
      if (
        "type" in message &&
        message.type === "report-rendered" &&
        "id" in message &&
        message.id === serial.current
      )
        setRendered(serial.current);
      if (
        "type" in message &&
        message.type === "report-line" &&
        "line" in message &&
        typeof message.line === "number" &&
        Number.isSafeInteger(message.line) &&
        message.line > 0
      ) {
        onLine(message.line);
      }
    },
    [onLine],
  );
  const fail = useCallback(() => setFailed(true), []);
  if (failed)
    return (
      <Notice colors={colors} error>
        {tr("Report preview failed to load.")}
      </Notice>
    );
  return (
    <View style={styles.panel}>
      <HtmlFrame
        ref={bridge}
        html={html}
        fill
        testID="eda-monaco-report"
        onMessage={receive}
        onError={fail}
      />
      {document !== undefined && rendered === 0 && <Loading />}
    </View>
  );
}

function DocumentPreview({
  text,
  markdown,
  colors,
}: {
  text: string;
  markdown: boolean;
  colors: Colors;
}) {
  const plain = useMemo(
    () => ({ color: colors.foreground, fontSize: 14, lineHeight: 22 }),
    [colors],
  );
  return (
    <ScrollView
      testID="eda-document-preview"
      style={styles.panel}
      contentContainerStyle={styles.document}
    >
      {markdown && typeof Markdown !== "undefined" && text.length <= 200000 ? (
        <Markdown>{text}</Markdown>
      ) : (
        <Text selectable style={plain}>
          {text}
        </Text>
      )}
    </ScrollView>
  );
}

function describePreview(
  documents: boolean,
  preview: Preview,
  html: EditorAsset,
  tr: Strings["tr"],
) {
  if (preview.isError)
    return preview.error.message.includes("This report has changed")
      ? tr("This report has changed. Search again for the current version.")
      : preview.error.message;
  if (preview.data?.status === "too-large")
    return tr("This file is too large for inline preview (limit 3 MiB).");
  if (preview.data?.status === "not-text") return tr("This file is not UTF-8 text.");
  if (documents) return "";
  if (!supportsPreview && preview.data?.status === "ready")
    return tr("Update Paseo to use the report preview.");
  if (html.isError && preview.data?.status === "ready") return tr("Report preview failed to load.");
  return "";
}

function PreviewHeading({
  documents,
  colors,
  tr,
  compact,
  appearance,
  title,
  file,
  back,
  showSource,
}: Strings & {
  compact: boolean;
  appearance: ReportStyles;
  title: string;
  file?: LibraryFile;
  documents: boolean;
  back(): void;
  showSource(): void;
}) {
  return (
    <View style={appearance.heading}>
      {
        <Button
          compact
          colors={colors}
          icon="ArrowLeft"
          label=""
          accessibleLabel={tr(documents ? "Back to documents" : "Back to reports")}
          onPress={back}
        />
      }
      <View style={styles.headingCopy}>
        <Text numberOfLines={1} accessibilityRole="header" style={appearance.headingTitle}>
          {title}
        </Text>
        {file && (
          <Text numberOfLines={1} ellipsizeMode="middle" style={appearance.detail}>
            {file.path} · {shortSize(file.size)}
          </Text>
        )}
      </View>
      {file && (
        <Button
          colors={colors}
          compact={compact}
          icon="ExternalLink"
          label={compact ? "" : tr("Open source file")}
          accessibleLabel={tr("Open source file")}
          onPress={showSource}
        />
      )}
    </View>
  );
}

function loadingPreview(preview: Preview, documents: boolean, html: EditorAsset) {
  return (
    preview.isPending ||
    (!documents && preview.data?.status === "ready" && supportsPreview && html.isPending)
  );
}

function PreviewPane({
  version,
  workspaceId,
  saved,
  documents,
  colors,
  tr,
  compact,
  appearance,
  target,
  preview,
  html,
  select,
  openSource,
}: Strings & {
  compact: boolean;
  appearance: ReportStyles;
  target: ReportTarget;
  workspaceId: string;
  version?: ReportVersion;
  saved: (path: string) => void;
  documents: boolean;
  preview: Preview;
  html: EditorAsset;
  select: OnSelect;
  openSource: OpenSource;
}) {
  const loaded = preview.isError ? undefined : preview.data;
  const line = target.line;
  const lastPosition = useRef<{ path: string; line: number } | undefined>(undefined);
  const onLine = useCallback(
    (cursor: number) => {
      if (loaded) lastPosition.current = { path: loaded.absolutePath, line: cursor };
    },
    [loaded],
  );
  const currentLine = useCallback(() => {
    const position = lastPosition.current;
    return position && position.path === loaded?.absolutePath ? position.line : line;
  }, [loaded, line]);
  const showSource = useCallback(() => {
    if (!loaded) return;
    openSource(loaded.absolutePath, currentLine());
  }, [loaded, openSource, currentLine]);
  const back = useCallback(() => select(undefined), [select]);
  const title = loaded?.file.name ?? target.path.split("/").at(-1)!;
  const status = describePreview(documents, preview, html, tr);
  const text = loaded?.status === "ready" ? loaded.text : undefined;
  const loading = loadingPreview(preview, documents, html);
  return (
    <View style={styles.panel}>
      <PreviewHeading
        documents={documents}
        colors={colors}
        tr={tr}
        compact={compact}
        appearance={appearance}
        title={title}
        file={loaded?.file}
        back={back}
        showSource={showSource}
      />
      {loaded && "digest" in loaded && (
        <ReportVersionActions
          key={loaded.file.path}
          workspaceId={workspaceId}
          colors={colors}
          tr={tr}
          compact={compact}
          version={version}
          path={loaded.file.path}
          absolutePath={loaded.absolutePath}
          digest={loaded.digest}
          currentLine={currentLine}
          saved={saved}
        />
      )}
      {documents && text !== undefined && (
        <DocumentPreview
          key={target.path}
          colors={colors}
          text={text}
          markdown={loaded?.file.kind === "markdown"}
        />
      )}
      {!documents && html.data && supportsPreview && (
        <View style={text === undefined ? styles.hidden : styles.panel}>
          <MonacoFrame
            colors={colors}
            tr={tr}
            html={html.data.html}
            document={text}
            line={line ?? 1}
            onLine={onLine}
          />
        </View>
      )}
      {Boolean(status) && (
        <View style={styles.status}>
          <Notice colors={colors} error={preview.isError || html.isError}>
            {status}
          </Notice>
        </View>
      )}
      {loading && <Loading />}
    </View>
  );
}

function useReportLayout(layoutCompact: boolean, documents: boolean) {
  const [available, setAvailable] = useState(0);
  const measure = useCallback((event: LayoutChangeEvent) => {
    const width = Math.floor(event.nativeEvent.layout.width);
    if (width > 0) setAvailable(width);
  }, []);
  const compact = layoutCompact || (!documents && available > 0 && available < 650);
  return { available, compact, measure: documents ? undefined : measure };
}

export function Reports({
  documents,
  colors,
  tr,
  compact: layoutCompact,
  hostId,
  workspaceId,
  target,
  focusModule = false,
  initialFilters,
  onFiltersChange,
  select,
  openSource,
}: Pick<SharedProps, "colors" | "tr" | "compact" | "hostId" | "workspaceId"> & {
  target?: ReportTarget;
  focusModule?: boolean;
  initialFilters?: ReportFilters;
  onFiltersChange?: (filters: ReportFilters) => void;
  documents: boolean;
  select: OnSelect;
  openSource: OpenSource;
}) {
  const { available, compact, measure } = useReportLayout(layoutCompact, documents);
  const appearance = useColors(colors);
  const listDocuments = useRpc(edaDocumentList);
  const readDocument = useRpc(edaDocumentRead);
  const list = useRpc(edaReportList);
  const read = useRpc(edaReportRead);
  const loadEditor = useRpc(edaReportEditor);
  const catalog = useQuery<LibraryData>({
    queryKey: ["eda-toolbox", hostId, workspaceId, "report-library", documents],
    queryFn: async () => {
      if (documents) {
        const result = await listDocuments({ workspaceId });
        return { files: result.documents, limited: result.limited };
      }
      const result = await list({ workspaceId });
      return { files: result.reports, limited: result.limited };
    },
    staleTime: 15_000,
    retry: false,
  });
  const path = target?.path;
  const preview = useQuery<PreviewData>({
    queryKey: [
      "eda-toolbox",
      hostId,
      workspaceId,
      "report-preview",
      documents,
      path,
      target?.digest,
    ],
    enabled: !!path,
    queryFn: () =>
      documents
        ? readDocument({ workspaceId, path: path! })
        : read({ workspaceId, path: path!, digest: target?.digest }),
    staleTime: 0,
    gcTime: 0,
    retry: false,
    refetchOnWindowFocus: false,
  });
  const html = useQuery({
    queryKey: ["eda-toolbox", hostId, "monaco-report-editor"],
    queryFn: () => loadEditor({}),
    enabled: !documents && !!supportsPreview && preview.data?.status === "ready",
    staleTime: Infinity,
    retry: false,
  });
  const { refetch: refreshCatalog } = catalog;
  const { refetch: refreshReport } = preview;
  const refresh = useCallback(() => {
    void refreshCatalog();
    if (path) void refreshReport();
  }, [refreshCatalog, path, refreshReport]);
  const showCatalog = !compact || !target;
  const selected = catalog.data?.files.find((f) => f.path === (preview.data?.file.path ?? path));
  const browser = { documents, colors, tr, compact, catalog, select };
  const tree = useLibraryTree({
    initialFilters,
    ...browser,
    selection: preview.data?.file.path ?? path,
    focusModule: focusModule && selected ? reportOrigin(selected)?.moduleName : undefined,
  });
  const { changeVersion, changeModule, changeSearch, filters } = tree;
  useEffect(() => {
    if (catalog.isSuccess) onFiltersChange?.(filters);
  }, [filters, catalog.isSuccess, onFiltersChange]);
  const saved = useCallback(
    (next: string) => {
      changeModule(next.split("/")[1]!);
      changeVersion("");
      changeSearch("");
      select({ path: next });
      void refreshCatalog();
    },
    [select, refreshCatalog, changeModule, changeVersion, changeSearch],
  );
  const sidebar = <CatalogPane {...browser} visible={showCatalog} tree={tree} refresh={refresh} />;
  return (
    <View
      testID={documents ? "eda-documents" : "eda-reports"}
      onLayout={measure}
      style={appearance.surface}
    >
      {documents ? (
        sidebar
      ) : (
        <ReportSidebar
          available={available}
          compact={compact}
          visible={showCatalog}
          colors={colors}
        >
          {sidebar}
        </ReportSidebar>
      )}
      {!compact && !target && <LibraryOverview {...browser} files={tree.files} />}
      {target && (
        <PreviewPane
          workspaceId={workspaceId}
          version={selected ? reportOrigin(selected) : undefined}
          saved={saved}
          documents={documents}
          colors={colors}
          tr={tr}
          compact={compact}
          target={target}
          appearance={appearance}
          preview={preview}
          html={html}
          select={select}
          openSource={openSource}
        />
      )}
    </View>
  );
}
