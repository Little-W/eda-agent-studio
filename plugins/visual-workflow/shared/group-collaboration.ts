import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";

const identity = z.object({ agentId: z.string().uuid(), workspaceId: z.string() });
const groupId = z.string().trim().min(1).max(128);

export const collaborationTask = z.object({
  id: z.string().uuid(),
  title: z.string(),
  details: z.string(),
  state: z.enum(["pending", "in_progress", "completed"]),
  assignee: z.string().uuid().nullable(),
  createdBy: z.string().uuid(),
  createdAt: z.string(),
  updatedAt: z.string(),
});

export const collaborationMessage = z.object({
  id: z.string().uuid(),
  senderAgentId: z.string().uuid(),
  senderName: z.string(),
  content: z.string(),
  createdAt: z.string(),
});

export const groupCollaboration = z.object({
  runId: z.string().uuid(),
  viewerAgentId: z.string().uuid(),
  isLead: z.boolean(),
  groups: z.array(
    z.object({
      groupId,
      label: z.string(),
      members: z.array(
        z.object({
          agentId: z.string().uuid(),
          title: z.string(),
          status: z.string(),
        }),
      ),
      tasks: z.array(collaborationTask),
      messages: z.array(collaborationMessage),
    }),
  ),
});

export const groupCollaborationView = defineRpc({
  name: "workflow.group-collaboration.view",
  input: identity,
  output: groupCollaboration.nullable(),
});

export const groupCollaborationTaskCreate = defineRpc({
  name: "workflow.group-collaboration.task-create",
  input: identity.extend({
    groupId,
    title: z.string().trim().min(1).max(200),
    details: z.string().max(8000).default(""),
    assignee: z.string().uuid().nullable().optional(),
  }),
  output: collaborationTask,
});

export const groupCollaborationTaskUpdate = defineRpc({
  name: "workflow.group-collaboration.task-update",
  input: identity.extend({
    groupId,
    taskId: z.string().uuid(),
    state: collaborationTask.shape.state.optional(),
    assignee: z.string().uuid().nullable().optional(),
  }),
  output: collaborationTask,
});

export const groupCollaborationMessageSend = defineRpc({
  name: "workflow.group-collaboration.message-send",
  input: identity.extend({
    groupId,
    content: z.string().trim().min(1).max(4000),
  }),
  output: z.object({ message: collaborationMessage, deliveredTo: z.array(z.string().uuid()) }),
});
