import { defineRpc, defineSettings, defineSubscription } from "@getpaseo/plugin";
import { z } from "zod";
import { dshEndpoints } from "./dsh-endpoints.gen.js";
import { roleWorkflowRunView } from "./role-workflow.js";
import { teamGraphView } from "./team.js";
import { graph, run } from "./workflows.js";

export const workbenchChannel = "paseo-dsh-workbench";
export const workbenchPreferences = [
  "visual-workflow:instance-options",
  "visual-workflow:panel-mode",
  "visual-workflow:team-tab",
  "visual-workflow:left-width",
  "visual-workflow:right-width",
  "visual-workflow:bottom-height",
] as const;
export const workbenchSettings = defineSettings({
  id: "workflow",
  scope: "host",
  version: 1,
  schema: z.object({
    defaultProvider: z.string().trim().max(200).default(""),
    runPollMs: z.number().int().min(500).max(10000).default(1500),
  }),
});
const session = z.object({
  id: z.string(),
  title: z.string(),
  directory: z.string().optional(),
  workspaceId: z.string(),
});
const success = z.object({ ok: z.literal(true), value: z.json() });
export const dshFailure = z.object({
  ok: z.literal(false),
  message: z.string(),
  code: z.string().optional(),
  status: z.number().optional(),
  transportKind: z.enum(["connection", "http", "parse"]).optional(),
});
export type DshFailure = z.output<typeof dshFailure>;
export const dshResult = z.discriminatedUnion("ok", [success, dshFailure]);
export type DshResult = z.output<typeof dshResult>;
export const dshRequest = z.object({
  endpoint: z.enum([
    ...dshEndpoints,
    "studio.subagentLimits",
    "teamGraph",
    "teamAgentSettings",
    "roleProviderControls",
    "workflowTools",
  ]),
  args: z.record(z.string(), z.json()),
});
export const teamGraphInput = z.object({
  workspaceId: z.string().min(1),
  sessionId: z.string().uuid(),
});
export const teamAgentSettingsInput = teamGraphInput.extend({
  agentId: z.uuid(),
  update: z
    .object({
      provider: z.string().min(1),
      config: z
        .object({
          modelId: z.string().nullable().optional(),
          modeId: z.string().optional(),
          thinkingOptionId: z.string().nullable().optional(),
          options: z.record(z.string(), z.union([z.string(), z.boolean(), z.null()])).optional(),
        })
        .strict(),
    })
    .optional(),
});
export const teamGraphRunLimit = 20;
export const teamGraphResult = z.object({
  team: teamGraphView.nullable(),
  conversation: z.object({ id: z.uuid(), title: z.string() }).optional(),
  runs: z
    .array(
      run.pick({ id: true, title: true, status: true }).extend({
        template: graph,
        roleAgents: z.record(z.string(), z.string().uuid()).optional(),
        roleWork: z.record(z.string(), roleWorkflowRunView).optional(),
        coordinatorAgentId: z.uuid().optional(),
        parentAgentId: z.uuid().optional(),
      }),
    )
    .max(teamGraphRunLimit),
});
const debugRequest = z.object({
  endpoint: z.literal("serviceDebug"),
  args: dshRequest.shape.args,
});
export const dshWorkbenchInfo = defineRpc({
  name: "workbench.info",
  input: z.object({}),
  output: z.discriminatedUnion("ok", [
    z.object({
      ok: z.literal(true),
      homeDirectory: z.string().optional(),
      sessions: z.array(session),
      projects: z.array(z.object({ id: z.string(), title: z.string(), directory: z.string() })),
      workspaces: z.array(
        z.object({
          id: z.string(),
          title: z.string(),
          directory: z.string(),
          projectId: z.string(),
          projectTitle: z.string(),
          projectDirectory: z.string(),
          sessionCount: z.number().int().nonnegative(),
          labels: z.array(z.string()).optional(),
        }),
      ),
    }),
    dshFailure,
  ]),
});
export const dshWorkbenchCall = defineRpc({
  name: "workbench.call",
  input: dshRequest,
  output: dshResult,
});
export const dshWorkbenchDebug = defineSubscription({
  name: "workbench.debug",
  input: debugRequest,
  event: z.union([z.object({ line: z.string() }), dshFailure]),
});
const requestId = z.number().int().positive();
const position = z.object({ x: z.number().finite(), y: z.number().finite() });
const routingPayload = z.object({
  documentKey: z.string().max(1024),
  revision: requestId,
  routingRevision: z.number().int().nonnegative(),
  inputs: z
    .array(
      z.looseObject({
        id: z.string().max(512),
        start: position,
        end: position,
        waypoints: z.array(position).max(100).optional(),
        startAxis: z.union([z.literal(0), z.literal(1)]),
        endAxis: z.union([z.literal(0), z.literal(1)]),
      }),
    )
    .max(1200),
  boxes: z
    .array(
      position.extend({
        id: z.string().max(512),
        w: z.number().finite(),
        h: z.number().finite(),
      }),
    )
    .max(300),
});
export const frameMessage = z.discriminatedUnion("type", [
  z.object({ type: z.literal("ready") }),
  z.object({ type: z.literal("previewNodeSelect"), nodeId: z.string().min(1).max(160) }),
  z.object({ type: z.literal("editorDirty"), dirty: z.boolean() }),
  z.object({ type: z.literal("route"), workerId: requestId, payload: routingPayload }),
  z.object({ type: z.literal("stopRoute"), workerId: requestId }),
  dshRequest.extend({ type: z.literal("call"), id: requestId }),
  debugRequest.extend({ type: z.literal("stream"), id: requestId }),
  z.object({ type: z.literal("openAgent"), agentId: z.string().uuid() }),
  z.object({ type: z.literal("selectConversation"), agentId: z.string().uuid() }),
  z.object({ type: z.literal("cancel"), id: requestId }),
  z.object({ type: z.literal("pick"), id: requestId, endpoint: z.enum(["directory", "files"]) }),
  z.object({
    type: z.literal("preference"),
    key: z.enum(workbenchPreferences),
    value: z.string().max(256).nullable(),
  }),
  z.object({
    type: z.literal("download"),
    fileName: z.string().min(1).max(512),
    content: z.string(),
    mediaType: z.enum(["application/json", "text/plain", "text/markdown"]),
  }),
]);
