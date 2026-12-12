import {
  useAgent,
  useTabState,
  useWorkspaceLayout,
  type PluginClientContext,
  type PluginTimelineItemProps,
  type PluginWorkspacePanelProps,
} from "@getpaseo/plugin/client";
import { Icon, Markdown } from "@getpaseo/plugin/client/ui";
import { useCallback, useEffect, useMemo, useState } from "react";
import { Pressable, StyleSheet, Text, View, type LayoutChangeEvent } from "react-native";
import { z } from "zod";
import { reportFilters, reportPanelTarget, type ReportFilters } from "../shared/reports";
import { parseReportHref, type ReportLink } from "../shared/report-link";
import { message, useLabels } from "./labels";
import { Reports, type ReportTarget } from "./reports";

const schema = z.object({ text: z.string() });
const styles = StyleSheet.create({
  message: { gap: 6 },
  surface: { flex: 1, minHeight: 0, minWidth: 0 },
});
const panelId = "report";
function Link({
  target,
  theme,
  enabled,
}: {
  target: ReportLink;
  theme: PluginTimelineItemProps["theme"];
  enabled: boolean;
}) {
  const layout = useWorkspaceLayout(target.workspaceId);
  const [failed, setFailed] = useState(false);
  const tr = useLabels();
  const open = useCallback(() => {
    try {
      layout.open({
        panelId,
        params: {
          path: target.path,
          digest: target.digest,
          ...(target.line ? { line: target.line } : {}),
        },
      });
      setFailed(false);
    } catch {
      setFailed(true);
    }
  }, [layout, target]);
  const name = target.path.split("/").at(-1)!;
  const colors = theme.colors;
  const appearance = useMemo(
    () =>
      StyleSheet.create({
        link: {
          flexDirection: "row",
          alignSelf: "flex-start",
          alignItems: "center",
          maxWidth: "100%",
          minHeight: 30,
          gap: 6,
          paddingHorizontal: 8,
          borderRadius: 6,
          backgroundColor: colors.surface1,
        },
        title: {
          color: enabled ? colors.accent : colors.foregroundMuted,
          fontSize: 14,
          fontWeight: "600",
          flexShrink: 1,
        },
        detail: { color: colors.foregroundMuted, fontSize: 12 },
      }),
    [colors, enabled],
  );
  return (
    <View>
      <Pressable
        accessibilityRole="link"
        accessibilityLabel={name}
        testID="eda-chat-report"
        disabled={!enabled}
        onPress={open}
        style={appearance.link}
      >
        <Icon name="FileBarChart" size={15} color={colors.accent} />
        <Text style={appearance.title} numberOfLines={1} ellipsizeMode="middle">
          {name}
        </Text>
        {target.line && (
          <Text style={appearance.detail}>
            {tr("Line")} {target.line}
          </Text>
        )}
        <Icon name="ArrowUpRight" size={14} color={colors.foregroundMuted} />
      </Pressable>
      {(!enabled || failed) && (
        <Text style={appearance.detail}>{tr("Open this report in its original workspace.")}</Text>
      )}
    </View>
  );
}

function ReportMessage({ item, agentId, theme }: PluginTimelineItemProps<z.output<typeof schema>>) {
  const workspace = useAgent(agentId, (agent) => agent.workspaceId);
  const blocks = useMemo(() => splitReportMessage(item.data.text), [item.data.text]);
  return (
    <View style={styles.message}>
      {blocks.map(({ block, key }) =>
        typeof block === "string" ? (
          <Markdown key={key}>{block}</Markdown>
        ) : (
          <Link key={key} theme={theme} target={block} enabled={workspace === block.workspaceId} />
        ),
      )}
    </View>
  );
}

function splitReportMessage(text: string) {
  const blocks: { key: string; block: string | ReportLink }[] = [];
  let last = 0;
  const pattern =
    /(\x60+)[\s\S]*?\1|\[(?:\\.|[^\]\\\n])+\]\((file:\/\/\/[^\s()]+\?eda-report=[^\s()]+)\)/g;
  for (const match of text.matchAll(pattern)) {
    if (!match[2]) continue;
    const link = parseReportHref(match[2]);
    if (!link) continue;
    const before = text
      .slice(last, match.index)
      .replace(/(?:^|\n)[ \t]*(?:[-*+]|\d+\.)[ \t]*$/, "")
      .trim();
    if (before) blocks.push({ key: "text-" + last, block: before });
    blocks.push({ key: "report-" + match.index, block: link });
    last = match.index! + match[0].length;
  }
  if (text.slice(last).trim()) blocks.push({ key: "text-" + last, block: text.slice(last).trim() });
  return blocks;
}

const savedView = z.object({
  revision: z.number(),
  target: reportPanelTarget.partial({ digest: true }).nullable(),
  filters: reportFilters.nullable(),
});

function OpenReport({
  workspaceId,
  host,
  layout,
  theme,
  params,
  tab,
  revision,
}: PluginWorkspacePanelProps<z.output<typeof reportPanelTarget>>) {
  const [view, saveView] = useTabState(tab, savedView, { revision, target: params, filters: null });
  const [restored] = useState(() => (view.revision === revision ? view : undefined));
  const [target, select] = useState<ReportTarget | undefined>(
    restored ? (restored.target ?? undefined) : params,
  );
  const remember = useCallback(
    (filters: ReportFilters) => {
      saveView({ revision, target: target ? { ...target } : null, filters });
    },
    [saveView, revision, target],
  );
  const fileName = target?.path.split("/").at(-1);
  const { setTitle } = tab;
  useEffect(() => {
    setTitle?.(fileName || null);
    return () => setTitle?.(null);
  }, [setTitle, fileName]);
  const [narrow, setNarrow] = useState(false);
  const measure = useCallback(
    (event: LayoutChangeEvent) => setNarrow(event.nativeEvent.layout.width < 740),
    [],
  );
  const workspace = useWorkspaceLayout(workspaceId);
  const tr = useLabels();
  const openSource = useCallback(
    (path: string, lineStart?: number) => {
      workspace.open({
        panelId: "paseo/file",
        params: { path, ...(lineStart ? { lineStart } : {}) },
      });
    },
    [workspace],
  );
  return (
    <View style={styles.surface} onLayout={measure}>
      <Reports
        tr={tr}
        colors={theme.colors}
        hostId={host.id}
        compact={narrow || layout.compact}
        documents={false}
        focusModule
        initialFilters={restored?.filters ?? undefined}
        onFiltersChange={remember}
        workspaceId={workspaceId}
        target={target}
        select={select}
        openSource={openSource}
      />
    </View>
  );
}

function ReportPanel(props: PluginWorkspacePanelProps<z.output<typeof reportPanelTarget>>) {
  return <OpenReport key={props.revision} {...props} />;
}

export function addReportLinks(client: PluginClientContext) {
  const panel = client.addWorkspacePanel({
    id: panelId,
    title: message("EDA report preview"),
    icon: "FileBarChart",
    params: reportPanelTarget,
    identity: ({ path, digest }) => JSON.stringify([path, digest]),
    Component: ReportPanel,
  });
  const renderer = client.addTimelineRenderer({
    kind: "report-links",
    version: 1,
    schema,
    Component: ReportMessage,
  });
  const transformer = client.addTimelineTransformer({
    id: "report-links",
    query: { itemType: "assistant_message" },
    transform({ item, phase }) {
      if (
        phase !== "complete" ||
        !item.text.includes("?eda-report=") ||
        !splitReportMessage(item.text).some(({ block }) => typeof block !== "string")
      )
        return;
      return {
        items: [{ type: "plugin", kind: "report-links", version: 1, data: { text: item.text } }],
      };
    },
  });
  return () => {
    transformer();
    renderer();
    panel();
  };
}
