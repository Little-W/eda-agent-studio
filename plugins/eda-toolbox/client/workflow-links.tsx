import { useCallback, useMemo } from "react";
import { View } from "react-native";
import { Button, Card, Copy, Section, rail, type Colors } from "./ui.js";

const templates = [
  ["tpl-builtin-dft-7stage-flow", "DFT seven-stage flow"],
  ["tpl-builtin-uvm-waveform-debug-flow", "UVM verification"],
] as const;

interface Props {
  colors: Colors;
  workflowRunId?: string;
  projectTemplate: unknown;
  jobs: ReadonlyArray<Record<string, unknown>>;
  loading: boolean;
  tr: (label: string) => string;
  open: (target: { runId?: string; templateId?: string }) => void;
  showJobs: () => void;
  showSimulations: () => void;
}

function WorkflowButton({
  colors,
  label,
  open,
  runId,
  templateId,
  primary,
}: {
  colors: Colors;
  label: string;
  open: Props["open"];
  runId?: string;
  templateId?: string;
  primary?: boolean;
}) {
  const onPress = useCallback(() => {
    if (runId) open({ runId });
    else if (templateId) open({ templateId });
    else open({});
  }, [open, runId, templateId]);
  return (
    <Button colors={colors} label={label} primary={primary} icon="Workflow" onPress={onPress} />
  );
}

export function WorkflowLinks({
  colors,
  workflowRunId,
  projectTemplate,
  jobs,
  loading,
  tr,
  open,
  showJobs,
  showSimulations,
}: Props) {
  const counts = useMemo(() => {
    const byRun = new Map<string, number>();
    for (const { workflowRunId: id } of jobs) {
      if (typeof id === "string") byRun.set(id, (byRun.get(id) ?? 0) + 1);
    }
    return byRun;
  }, [jobs]);
  let jobSummary = tr("No tool jobs for this run.");
  if (jobs.length) jobSummary = tr("Tool jobs") + " · " + jobs.length;
  if (loading) jobSummary = tr("Loading jobs");
  return (
    <Card colors={colors}>
      <Section colors={colors} label={tr("Workflow runs")}>
        {workflowRunId && (
          <>
            <Copy colors={colors} strong>
              {workflowRunId}
            </Copy>
            <Copy colors={colors} quiet>
              {jobSummary}
            </Copy>
            <View style={rail}>
              <WorkflowButton
                colors={colors}
                primary
                label={tr("Open workflow run")}
                open={open}
                runId={workflowRunId}
              />
              <Button colors={colors} label={tr("View tool jobs")} onPress={showJobs} />
              <Button colors={colors} label={tr("View simulations")} onPress={showSimulations} />
            </View>
          </>
        )}
        {!workflowRunId && (
          <>
            <WorkflowButton colors={colors} open={open} label={tr("Open workflow editor")} />
            {counts.size === 0 && (
              <Copy colors={colors} quiet>
                {tr(loading ? "Loading jobs" : "No workflow jobs in this workspace.")}
              </Copy>
            )}
            {[...counts].map(([runId, count]) => (
              <WorkflowButton
                key={runId}
                colors={colors}
                open={open}
                runId={runId}
                label={runId + " · " + tr("Tool jobs") + " " + count}
              />
            ))}
          </>
        )}
      </Section>
      <Section colors={colors} label={tr("Workflow templates")}>
        <View style={rail}>
          {typeof projectTemplate === "string" &&
          projectTemplate &&
          !templates.some(([id]) => id === projectTemplate) ? (
            <WorkflowButton
              colors={colors}
              label={tr("Project workflow")}
              open={open}
              templateId={projectTemplate}
            />
          ) : null}
          {templates.map(([templateId, label]) => (
            <WorkflowButton
              key={templateId}
              colors={colors}
              primary={projectTemplate === templateId}
              label={tr(label)}
              open={open}
              templateId={templateId}
            />
          ))}
        </View>
      </Section>
    </Card>
  );
}
