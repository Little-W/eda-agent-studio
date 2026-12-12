import { defineAgentTool, type AgentToolContext } from "@getpaseo/plugin/server";
import { z } from "zod";
import { graph, id, template, type Template } from "../shared/workflows.js";
import { draft } from "./graphs.js";
import { workflowLabel } from "./runner.js";
import type { Progress } from "../shared/progress.js";
import type { registerWorkbench } from "./workbench.js";

export interface WorkflowCaller {
  sessionId: string;
  workspaceId: string;
  signal: AbortSignal;
}

async function currentConversation({ agent, paseo, signal }: AgentToolContext) {
  signal.throwIfAborted();
  const workspaceId = agent.workspaceId;
  if (!workspaceId) throw new Error("Open an active Paseo conversation in a workspace.");
  const [current, workspace] = await Promise.all([
    paseo.agents.ref(agent.id).refresh(),
    paseo.workspaces.ref(workspaceId).refresh(),
  ]);
  if (
    current?.agent?.workspaceId !== workspaceId ||
    current.agent.archivedAt ||
    current.agent.background ||
    current.agent.labels[workflowLabel] ||
    !workspace?.workspaceDirectory ||
    workspace.archivingAt ||
    workspace.background ||
    workspace.internal
  ) {
    throw new Error("Open an independent Paseo conversation in an active workspace.");
  }
  signal.throwIfAborted();
  return { sessionId: agent.id, workspaceId, signal };
}

export function standaloneWorkflowTools({
  readTemplate,
  saveTemplate,
  workbench,
  readProgress,
}: {
  readProgress(
    runId: string,
    caller: WorkflowCaller,
    paseo: AgentToolContext["paseo"],
  ): Promise<Progress>;
  readTemplate: (id: string) => Promise<Template>;
  saveTemplate: (document: Template) => Promise<Template>;
  workbench: ReturnType<typeof registerWorkbench>["agentInstances"];
}) {
  const createTemplate = defineAgentTool({
    name: "wf_create_template",
    description:
      "Create a reusable manual workflow template. Supply graph nodes and lines, or omit graph for a starter with one agent role. Use wf_create_instance to copy the template into this conversation.",
    input: z.strictObject({
      name: template.shape.name,
      description: template.shape.description,
      graph: graph.omit({ mode: true }).optional(),
    }),
    async execute({ name, description, graph: customGraph }, context) {
      await currentConversation(context);
      const document = await saveTemplate({ ...draft(name), ...customGraph, description });
      return {
        structuredContent: {
          templateId: document.id,
          name: document.name,
          revision: document.revision,
        },
      };
    },
  });
  const createInstance = defineAgentTool({
    name: "wf_create_instance",
    description:
      "Copy a manual workflow template into the calling conversation as a separate instance. This does not start a run.",
    input: z.strictObject({ templateId: id, name: template.shape.name.optional() }),
    async execute({ templateId, name }, context) {
      const caller = await currentConversation(context);
      const blueprint = await readTemplate(templateId);
      const instance = await workbench.create(blueprint, name, caller);
      return {
        structuredContent: {
          flowId: instance.id,
          templateId,
          name: instance.name,
          sessionId: caller.sessionId,
          workspaceId: caller.workspaceId,
        },
      };
    },
  });
  const runInstance = defineAgentTool({
    name: "wf_run_instance",
    description:
      "Start a workflow instance owned by this conversation and return immediately. Check progress with wf_instance_progress using the returned runId. Its coordinator is a Paseo child of this agent. To resume or retry an earlier run of the instance, supply its runId without a new prompt.",
    input: z.strictObject({
      flowId: id,
      runId: id.optional(),
      prompt: z.string().trim().min(1).max(32768).optional(),
    }),
    async execute({ flowId, runId, prompt }, context) {
      if (runId && prompt) throw new Error("Omit the prompt when resuming an existing run.");
      const caller = await currentConversation(context);
      const run = await workbench.run({ flowId, runId, prompt }, caller, context.paseo);
      return {
        structuredContent: {
          runId: run.id,
          flowId,
          sessionId: caller.sessionId,
          workspaceId: run.workspaceId,
          coordinatorAgentId: run.teamLeadId,
          status: run.status,
        },
      };
    },
  });
  const instanceProgress = defineAgentTool({
    name: "wf_instance_progress",
    description:
      "Read the current status, stage progress, pending questions, and failures of a run owned by this conversation. Use the runId returned by wf_run_instance.",
    input: z.strictObject({ runId: id }),
    async execute({ runId }, context) {
      const caller = await currentConversation(context);
      const progress = await readProgress(runId, caller, context.paseo);
      return { text: JSON.stringify(progress), structuredContent: progress };
    },
  });
  return [createTemplate, createInstance, runInstance, instanceProgress];
}
