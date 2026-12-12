import Plus from "lucide-react-native/icons/plus";
import { createElement, useCallback, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { SettingsAddRow, SettingsCard, SettingsSection } from "@/components/settings";
import { Button } from "@/components/ui/button";
import { SkeletonPulse, useSkeletonPulse } from "@/components/ui/skeleton";
import { useProvidersSnapshot } from "@/hooks/use-providers-snapshot";
import { useHostRuntimeIsConnected } from "@/runtime/host-runtime";
import { settingsStyles } from "@/styles/settings";
import { createCardRowGeometry } from "@/components/ui/control-geometry";
import { buildProviderDefinitions } from "@/utils/provider-definitions";
import { AddProviderSheet } from "./add-provider-sheet";
import type { ProviderEntry } from "./provider-config";
import { ProviderGlyph } from "./provider-glyph";
import { ProviderNotice } from "./provider-notice";
import { ProviderRow } from "./provider-row";
import { readSourceRowSummary } from "./row-summary";
import type { ProviderSheetFrame } from "./sheet-frame";

export interface ProviderListProps {
  serverId: string;
  onOpenProvider: (providerId: string) => void;
  sheetFrame?: ProviderSheetFrame;
}

export function ProviderList({ serverId, onOpenProvider, sheetFrame }: ProviderListProps) {
  const { t } = useTranslation();
  const isConnected = useHostRuntimeIsConnected(serverId) && serverId.length > 0;
  const { entries, isLoading } = useProvidersSnapshot(serverId);
  const definitions = useMemo(() => buildProviderDefinitions(entries), [entries]);
  const [adding, setAdding] = useState(false);
  const openAdd = useCallback(() => setAdding(true), []);
  const closeAdd = useCallback(() => setAdding(false), []);
  const handleAdded = useCallback(
    (providerId: string) => {
      setAdding(false);
      onOpenProvider(providerId);
    },
    [onOpenProvider],
  );
  const sectionTrailing = useMemo(() => {
    if (!isConnected) return null;
    return createElement(Button, {
      variant: "ghost",
      leftIcon: Plus,
      onPress: openAdd,
      accessibilityLabel: t("settings.providers.modelSource.addOpenAiApi"),
      testID: "provider-list-add",
    });
  }, [isConnected, openAdd, t]);

  let body: React.ReactNode;
  if (!isConnected) {
    body = <ProviderNotice message={t("settings.providers.unavailable")} />;
  } else if (isLoading) {
    body = <ProviderRowsSkeleton />;
  } else {
    body = (
      <SettingsCard testID="provider-list">
        {definitions.map((definition) => {
          const entry = entries?.find((candidate) => candidate.provider === definition.id);
          if (!entry) return null;
          return (
            <ListedProvider
              key={definition.id}
              serverId={serverId}
              entry={entry}
              label={definition.label}
              onOpen={onOpenProvider}
            />
          );
        })}
        <SettingsAddRow
          label={t("settings.providers.modelSource.addOpenAiApi")}
          onPress={openAdd}
          testID="provider-list-add-row"
        />
      </SettingsCard>
    );
  }

  return (
    <>
      <SettingsSection
        title={t("settings.providers.title")}
        trailing={sectionTrailing}
        testID="host-page-providers-card"
      >
        {body}
      </SettingsSection>
      {isConnected ? (
        <AddProviderSheet
          serverId={serverId}
          visible={adding}
          onClose={closeAdd}
          onAdded={handleAdded}
          frame={sheetFrame}
        />
      ) : null}
    </>
  );
}

function ListedProvider({
  serverId,
  entry,
  label,
  onOpen,
}: {
  serverId: string;
  entry: ProviderEntry;
  label: string;
  onOpen: (provider: string) => void;
}) {
  const icon = useMemo(
    () => <ProviderGlyph serverId={serverId} provider={entry.provider} />,
    [entry.provider, serverId],
  );
  return (
    <ProviderRow
      provider={entry.provider}
      label={label}
      icon={icon}
      summary={readSourceRowSummary(entry)}
      onOpen={onOpen}
    />
  );
}

const SKELETON_ROW_KEYS = [0, 1, 2, 3].map((index) => `provider-skeleton-row-${index}`);

function ProviderRowsSkeleton() {
  const { t } = useTranslation();
  const pulse = useSkeletonPulse();
  return (
    <View
      style={settingsStyles.card}
      accessibilityLabel={t("settings.providers.loading")}
      testID="providers-skeleton"
    >
      {SKELETON_ROW_KEYS.map((key, index) => (
        <View key={key} style={[styles.skeletonRow, index > 0 && settingsStyles.rowBorder]}>
          <View style={styles.skeletonContent}>
            <SkeletonPulse pulse={pulse} style={styles.skeletonIcon} />
            <View style={styles.skeletonText}>
              <SkeletonPulse pulse={pulse} style={styles.skeletonTitle} />
              <SkeletonPulse pulse={pulse} style={styles.skeletonSubtitle} />
            </View>
          </View>
        </View>
      ))}
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  skeletonRow: createCardRowGeometry(theme),
  skeletonContent: {
    flex: 1,
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[3],
  },
  skeletonIcon: {
    width: 16,
    height: 16,
    borderRadius: theme.borderRadius.md,
    backgroundColor: theme.colors.surface2,
  },
  skeletonText: { gap: theme.spacing[2] },
  skeletonTitle: {
    width: 160,
    height: 12,
    borderRadius: theme.borderRadius.sm,
    backgroundColor: theme.colors.surface2,
  },
  skeletonSubtitle: {
    width: 95,
    height: 9,
    borderRadius: theme.borderRadius.sm,
    backgroundColor: theme.colors.surface2,
  },
}));
