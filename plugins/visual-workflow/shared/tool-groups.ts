import { z } from "zod";
import { id } from "./workflows.js";

export const workflowToolNames = [
  "wf_org_catalog",
  "wf_graph_patch",
  "wf_run_status",
  "wf_db_query",
  "wf_wait_agent",
  "wf_resume",
  "wf_loop_counter",
  "wf_send_message",
] as const;

export const workflowToolName = z.enum(workflowToolNames);
export const savedToolGroup = z.looseObject({
  id,
  name: z.string().trim().min(1).max(120),
  tools: z.array(z.string().min(1).max(256)).max(256),
});
export const roleToolGroup = z.object({
  id,
  tools: z.array(workflowToolName),
});
