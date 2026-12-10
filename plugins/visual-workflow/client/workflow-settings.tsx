import { useQuery } from "@tanstack/react-query";
import { type PluginSurfaceProps, useRpc, useSettings } from "@getpaseo/plugin/client";
import {
  Loading,
  SettingsAction,
  SettingsCard,
  SettingsSection,
  SettingsSelect,
} from "@getpaseo/plugin/client/ui";
import { useCallback, useMemo } from "react";
import { z } from "zod";
import { dshWorkbenchCall, workbenchSettings } from "../shared/dsh-workbench.js";
import { LANE_WIDTHS } from "../shared/workflow-board-settings.js";
import { useLabels } from "./labels.js";
import { laneWidthNames, useWorkflowLaneWidth } from "./workflow-lane-width-settings.js";

const catalog = z.array(
  z.object({
    provider: z.string().min(1),
    providerName: z.string().optional(),
    model: z.string().min(1),
    modelName: z.string().optional(),
  }),
);
const pollIntervals = [500, 1000, 1500, 2000, 3000, 5000, 10000];

export function useWorkflowModels(hostKey: string, workspaceId?: string) {
  const request = useRpc(dshWorkbenchCall);
  return useQuery({
    queryKey: ["visual-workflow", "models", hostKey, workspaceId],
    queryFn: async () => {
      const result = await request({
        endpoint: "models",
        args: workspaceId ? { workspaceId } : {},
      });
      if (!result.ok) throw new Error(result.message);
      return catalog.parse(result.value).map((item) => ({
        value: `${item.provider}/${item.model}`,
        label: `${item.providerName || item.provider} · ${item.modelName || item.model}`,
      }));
    },
    staleTime: 30000,
  });
}

function WorkflowBoardDisplaySettings() {
  const tr = useLabels();
  const preferred = useWorkflowLaneWidth();
  const choices = useMemo(
    () => LANE_WIDTHS.map((value) => ({ value, label: tr(laneWidthNames[value]) })),
    [tr],
  );
  return (
    <SettingsSection title={tr("Workflow tasks")}>
      <SettingsCard>
        <SettingsSelect
          testID="workflow-settings-lane-width"
          label={tr("Lane width")}
          hint={tr("Saved on this device. On a narrow screen, one lane fills the board.")}
          value={preferred.width}
          options={choices}
          onValueChange={preferred.setWidth}
          disabled={preferred.disabled}
          error={preferred.error}
        />
        {preferred.error && (
          <SettingsAction
            label={tr("Lane width")}
            actionLabel={tr(preferred.invalid ? "Restore default lane width" : "Try again")}
            onPress={preferred.invalid ? preferred.recover : preferred.retry}
          />
        )}
      </SettingsCard>
    </SettingsSection>
  );
}

export function WorkflowSettings({ host, layout }: PluginSurfaceProps) {
  const tr = useLabels();
  const settings = useSettings(workbenchSettings);
  const models = useWorkflowModels(host.id);
  const defaultProvider = settings.status === "ready" ? settings.values.defaultProvider : "";
  const runPollMs = settings.status === "ready" ? settings.values.runPollMs : 1500;
  const modelChoices = useMemo(() => {
    const items = models.data ?? [];
    const choices = [{ value: "", label: tr("Use the Paseo provider default") }, ...items];
    if (defaultProvider && !items.some(({ value }) => value === defaultProvider)) {
      choices.push({
        value: defaultProvider,
        label: `${defaultProvider} · ${tr("Model is unavailable")}`,
      });
    }
    return choices;
  }, [defaultProvider, models.data, tr]);
  const intervalChoices = useMemo(
    () =>
      [...new Set([...pollIntervals, runPollMs])]
        .sort((a, b) => a - b)
        .map((ms) => ({ value: String(ms), label: `${ms / 1000} s` })),
    [runPollMs],
  );
  const saveModel = useCallback(
    (provider: string) => {
      if (settings.status !== "ready") return;
      void settings.save({ ...settings.values, defaultProvider: provider }, settings.revision);
    },
    [settings],
  );
  const saveInterval = useCallback(
    (value: string) => {
      if (settings.status !== "ready") return;
      void settings.save({ ...settings.values, runPollMs: Number(value) }, settings.revision);
    },
    [settings],
  );
  if (settings.status === "loading") return <Loading />;
  if (settings.status !== "ready") {
    return (
      <SettingsSection title={tr("Model and execution")}>
        <SettingsAction
          label={tr("Workflow settings")}
          error={settings.error}
          actionLabel={tr("Try again")}
          onPress={settings.reload}
        />
      </SettingsSection>
    );
  }
  return (
    <>
      <SettingsSection title={tr("Model and execution")}>
        <SettingsCard>
          <SettingsSelect
            label={tr("Default model")}
            hint={tr("Configure providers and agent profiles in the Paseo host settings.")}
            value={defaultProvider}
            options={modelChoices}
            onValueChange={saveModel}
            disabled={settings.saving || models.isPending}
            error={models.error?.message ?? settings.saveError}
            testID="workflow-settings-model"
          />
          <SettingsSelect
            label={tr("Progress refresh interval")}
            value={String(runPollMs)}
            options={intervalChoices}
            onValueChange={saveInterval}
            disabled={settings.saving}
            testID="workflow-settings-refresh"
          />
        </SettingsCard>
      </SettingsSection>
      {!layout.compact && <WorkflowBoardDisplaySettings />}
    </>
  );
}
