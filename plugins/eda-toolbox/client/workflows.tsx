import { useQuery } from "@tanstack/react-query";
import { useRpc } from "@getpaseo/plugin/client";
import { Loading } from "@getpaseo/plugin/client/ui";
import { edaJobs } from "../shared/eda";
import { jobLabels, jobStatusColor, toolName } from "./job-results";
import { View } from "react-native";
import { ListEntry } from "./motion";
import { text, type SharedProps, type RecordValue } from "./model";
import { Button, Card, Copy, Item, Notice, Section } from "./ui";

export interface WorkflowTarget {
  runId?: string;
  templateId?: string;
}
const templates = [
  [
    "tpl-builtin-dft-7stage-flow",
    "DFT seven-stage flow",
    "Cpu",
    "Synthesize the design, insert scan chains and check DFT reports.",
  ],
  [
    "tpl-builtin-uvm-waveform-debug-flow",
    "UVM waveform debugging",
    "Activity",
    "Run a test and inspect signal changes around the failure.",
  ],
  [
    "tpl-builtin-cdv-vcs-witness-flow",
    "Coverage-driven UVM verification",
    "ChartColumn",
    "Compile and simulate the testbench, then check coverage and test results.",
  ],
] as const;

export function Workflows({
  colors,
  compact,
  hostId,
  workspaceId,
  workflowRunId,
  tr,
  projectTemplate,
  open,
  showJobs,
  showVerification,
}: SharedProps & {
  projectTemplate: string;
  open(target: WorkflowTarget): void;
  showJobs(): void;
  showVerification(): void;
}) {
  const jobs = useRpc(edaJobs);
  const query = useQuery({
    queryKey: ["eda-toolbox", hostId, workspaceId, "jobs", workflowRunId],
    queryFn: () => jobs({ workspaceId, workflowRunId }),
    refetchInterval: 4000,
  });
  const runs = new Map<string, { count: number; latest: RecordValue }>();
  for (const job of query.data ?? []) {
    const id = text(job.workflowRunId);
    if (!id) continue;
    const summary = runs.get(id);
    if (summary) summary.count++;
    else runs.set(id, { count: 1, latest: job });
  }
  return (
    <View style={{ gap: 20 }}>
      <Section
        colors={colors}
        label={tr("Workflow templates")}
        actions={() => (
          <Button
            colors={colors}
            compact={compact}
            primary
            icon="Workflow"
            label={tr("Open workflow editor")}
            onPress={() => open({})}
          />
        )}
      >
        <Card colors={colors}>
          {Boolean(projectTemplate) && !templates.some(([id]) => id === projectTemplate) && (
            <ListEntry index={0}>
              <Item
                colors={colors}
                title={tr("Project workflow")}
                detail={projectTemplate}
                onPress={() => open({ templateId: projectTemplate })}
              />
            </ListEntry>
          )}
          {templates.map(([id, label, icon, hint], index) => (
            <ListEntry key={id} index={index}>
              <Item
                colors={colors}
                icon={icon}
                title={tr(label)}
                detail={tr(hint)}
                status={id === projectTemplate ? tr("Project workflow") : undefined}
                onPress={() => open({ templateId: id })}
              />
            </ListEntry>
          ))}
        </Card>
      </Section>
      <Section colors={colors} label={tr("Workflow runs")}>
        <Card colors={colors}>
          {query.isLoading && <Loading />}
          {query.error && (
            <Notice colors={colors} error>
              {query.error.message}
            </Notice>
          )}
          {workflowRunId ? (
            <>
              <Item
                colors={colors}
                title={tr("Open workflow run")}
                detail={workflowRunId}
                onPress={() => open({ runId: workflowRunId })}
              />
              <Button
                colors={colors}
                compact={compact}
                label={tr("View tool jobs")}
                onPress={showJobs}
              />
              <Button
                colors={colors}
                compact={compact}
                label={tr("View simulations")}
                onPress={showVerification}
              />
            </>
          ) : (
            [...runs].map(([id, { count, latest }], index) => (
              <ListEntry key={id} index={index}>
                <Item
                  colors={colors}
                  icon="History"
                  title={
                    tr("Latest job") +
                    " · " +
                    toolName(latest.tool) +
                    " · " +
                    text(latest.createdAt).replace("T", " ").slice(0, 16)
                  }
                  detail={tr("Tool jobs") + " · " + count + "  ·  " + id}
                  status={tr(jobLabels[text(latest.status)] ?? text(latest.status))}
                  statusColor={jobStatusColor(latest.status, colors)}
                  onPress={() => open({ runId: id })}
                />
              </ListEntry>
            ))
          )}
          {!workflowRunId && query.isSuccess && !runs.size && (
            <Copy colors={colors} quiet>
              {tr("Choose a template to create an instance. Related tool jobs will appear here.")}
            </Copy>
          )}
        </Card>
      </Section>
    </View>
  );
}
