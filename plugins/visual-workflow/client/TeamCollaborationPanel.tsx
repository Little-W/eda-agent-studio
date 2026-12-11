import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { type PluginAgentPanelProps, useRpc } from "@getpaseo/plugin/client";
import { Icon, ScrollView } from "@getpaseo/plugin/client/ui";
import { useCallback, useMemo, useState } from "react";
import { Pressable, Text, TextInput, View } from "react-native";
import { type z } from "zod";
import {
  groupCollaboration,
  groupCollaborationMessageSend,
  groupCollaborationTaskCreate,
  groupCollaborationTaskUpdate,
  groupCollaborationView,
} from "../shared/group-collaboration.js";
import { useLabels } from "./labels.js";

type Props = Pick<PluginAgentPanelProps, "workspaceId" | "theme"> & { agentId: string };
const selectedState = { selected: true };
const unselectedState = { selected: false };
type CollaborationView = z.output<typeof groupCollaboration>;

function selectGroup(view: CollaborationView | null | undefined, selected: string | null) {
  return view?.groups.find((item) => item.groupId === selected) ?? view?.groups[0];
}

function labelAssignee(
  group: CollaborationView["groups"][number],
  memberId: string | null,
  tr: ReturnType<typeof useLabels>,
) {
  return memberId
    ? (group.members.find((member) => member.agentId === memberId)?.title ?? tr("Group member"))
    : tr("Unassigned");
}

export function TeamCollaborationPanel({ agentId, workspaceId, theme }: Props) {
  const tr = useLabels();
  const cache = useQueryClient();
  const [selectedGroup, setSelectedGroup] = useState<string | null>(null);
  const [taskTitle, setTaskTitle] = useState("");
  const [taskDetails, setTaskDetails] = useState("");
  const [taskAssignee, setTaskAssignee] = useState<string | null>(null);
  const [messageText, setMessageText] = useState("");
  const getCollaboration = useRpc(groupCollaborationView);
  const createTask = useRpc(groupCollaborationTaskCreate);
  const updateTask = useRpc(groupCollaborationTaskUpdate);
  const sendMessage = useRpc(groupCollaborationMessageSend);
  const queryKey = ["workflow-group-collaboration", workspaceId, agentId] as const;
  const query = useQuery({
    queryKey,
    queryFn: () => getCollaboration({ agentId, workspaceId }),
    refetchInterval: 3000,
  });
  const refresh = useCallback(() => void query.refetch(), [query]);
  const mutations = useMutation({
    mutationFn: async (operation: "create-task" | "send-message") => {
      const view = query.data;
      const groupId =
        view?.groups.find((item) => item.groupId === selectedGroup)?.groupId ??
        view?.groups[0]?.groupId;
      if (!view || !groupId) throw new Error("Choose a workflow group.");
      if (operation === "create-task") {
        return createTask({
          agentId,
          workspaceId,
          groupId,
          title: taskTitle.trim(),
          details: taskDetails.trim(),
          assignee: taskAssignee,
        });
      }
      return sendMessage({ agentId, workspaceId, groupId, content: messageText.trim() });
    },
    onSuccess: async (_result, operation) => {
      if (operation === "create-task") {
        setTaskTitle("");
        setTaskDetails("");
        setTaskAssignee(null);
      }
      if (operation === "send-message") setMessageText("");
      await cache.invalidateQueries({ queryKey });
    },
  });
  const taskMutation = useMutation({
    mutationFn: (input: {
      groupId: string;
      taskId: string;
      state?: "pending" | "in_progress" | "completed";
      assignee?: string | null;
    }) => updateTask({ agentId, workspaceId, ...input }),
    onSuccess: () => cache.invalidateQueries({ queryKey }),
  });
  const styles = useMemo(() => {
    const border = { borderWidth: 1, borderColor: theme.colors.border, borderRadius: 8 } as const;
    const control = {
      ...border,
      color: theme.colors.foreground,
      backgroundColor: theme.colors.surface1,
    } as const;
    return {
      root: { gap: 10, paddingTop: 8 },
      row: { flexDirection: "row" as const, alignItems: "center" as const, gap: 7 },
      heading: { color: theme.colors.foreground, fontSize: 14, fontWeight: "600" as const },
      muted: { color: theme.colors.foregroundMuted, fontSize: 12 },
      label: { color: theme.colors.foreground, fontSize: 13, fontWeight: "500" as const },
      groupList: { flexDirection: "row" as const, flexWrap: "wrap" as const, gap: 6 },
      group: {
        ...border,
        paddingHorizontal: 10,
        paddingVertical: 7,
        backgroundColor: theme.colors.surface1,
      },
      groupActive: {
        ...border,
        paddingHorizontal: 10,
        paddingVertical: 7,
        borderColor: theme.colors.accent,
        backgroundColor: theme.colors.surface2,
      },
      card: { ...border, backgroundColor: theme.colors.surface1, padding: 10, gap: 5 },
      field: { ...control, paddingHorizontal: 9, paddingVertical: 7, minWidth: 0, fontSize: 13 },
      action: {
        ...border,
        paddingHorizontal: 10,
        paddingVertical: 7,
        backgroundColor: theme.colors.surface2,
      },
      taskForm: { gap: 7, padding: 10, ...border, backgroundColor: theme.colors.surface1 },
      messageList: { maxHeight: 210, gap: 7 },
      messageContent: { gap: 7 },
      messageField: {
        ...control,
        paddingHorizontal: 9,
        paddingVertical: 7,
        minWidth: 0,
        fontSize: 13,
        flex: 1,
      },
      spacer: { flex: 1 },
      error: { color: theme.colors.statusDanger, fontSize: 12 },
    };
  }, [theme]);
  const view = query.data;
  const group = selectGroup(view, selectedGroup);
  const disabled = query.isPending || mutations.isPending || taskMutation.isPending;
  const mutateCollaboration = mutations.mutateAsync;
  const mutateTask = taskMutation.mutateAsync;
  const create = useCallback(() => {
    if (taskTitle.trim() && !disabled)
      void mutateCollaboration("create-task").catch(() => undefined);
  }, [taskTitle, disabled, mutateCollaboration]);
  const post = useCallback(() => {
    if (messageText.trim() && !disabled)
      void mutateCollaboration("send-message").catch(() => undefined);
  }, [messageText, disabled, mutateCollaboration]);
  const groupActions = useMemo(
    () =>
      new Map(
        (view?.groups ?? []).map((item) => [item.groupId, () => setSelectedGroup(item.groupId)]),
      ),
    [view?.groups],
  );
  const taskActions = useMemo(() => {
    if (!group) return new Map();
    const states = ["pending", "in_progress", "completed"] as const;
    const people = [null, ...group.members.map((member) => member.agentId)];
    return new Map(
      group.tasks.map((task) => [
        task.id,
        {
          state: () =>
            void mutateTask({
              groupId: group.groupId,
              taskId: task.id,
              state: states[(states.indexOf(task.state) + 1) % states.length]!,
            }).catch(() => undefined),
          assignee: () =>
            void mutateTask({
              groupId: group.groupId,
              taskId: task.id,
              assignee: people[(people.indexOf(task.assignee) + 1) % people.length]!,
            }).catch(() => undefined),
        },
      ]),
    );
  }, [group, mutateTask]);
  const cycleTaskAssignee = useCallback(() => {
    const people = [null, ...(group?.members ?? []).map((member) => member.agentId)];
    setTaskAssignee((current) => people[(people.indexOf(current) + 1) % people.length]!);
  }, [group?.members]);

  if (query.isPending && !view)
    return <Text style={styles.muted}>{tr("Loading group collaboration…")}</Text>;
  if (query.error) return <Text style={styles.error}>{query.error.message}</Text>;
  if (!view || view.groups.length === 0 || !group) return null;

  return (
    <View style={styles.root}>
      <View style={styles.row}>
        <Text accessibilityRole="header" style={styles.heading}>
          {tr("Group collaboration")}
        </Text>
        <View style={styles.spacer} />
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={tr("Refresh group collaboration")}
          onPress={refresh}
          style={styles.action}
        >
          <Icon name="RefreshCw" size={14} color={theme.colors.foreground} />
        </Pressable>
      </View>
      <View style={styles.groupList}>
        {view.groups.map((item) => (
          <Pressable
            key={item.groupId}
            accessibilityRole="button"
            accessibilityState={group.groupId === item.groupId ? selectedState : unselectedState}
            onPress={groupActions.get(item.groupId)}
            style={group.groupId === item.groupId ? styles.groupActive : styles.group}
          >
            <Text style={styles.label}>{item.label}</Text>
            <Text style={styles.muted}>
              {item.members.length} {tr("members")}
            </Text>
          </Pressable>
        ))}
      </View>

      <Text accessibilityRole="header" style={styles.heading}>
        {tr("Group tasks")} · {group.tasks.length}
      </Text>
      {group.tasks.length === 0 ? <Text style={styles.muted}>{tr("No group tasks")}</Text> : null}
      {group.tasks.map((task) => (
        <View key={task.id} style={styles.card}>
          <Text style={styles.label}>{task.title}</Text>
          {task.details ? (
            <Text selectable style={styles.muted}>
              {task.details}
            </Text>
          ) : null}
          <View style={styles.row}>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={`${tr("Task status")}: ${tr(task.state)}`}
              onPress={taskActions.get(task.id)?.state}
              style={styles.action}
            >
              <Text style={styles.label}>{tr(task.state)}</Text>
            </Pressable>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={`${tr("Assignee")}: ${labelAssignee(group, task.assignee, tr)}`}
              onPress={taskActions.get(task.id)?.assignee}
              style={styles.action}
            >
              <Text style={styles.muted}>{labelAssignee(group, task.assignee, tr)}</Text>
            </Pressable>
          </View>
        </View>
      ))}
      <View style={styles.taskForm}>
        <Text style={styles.label}>{tr("Create group task")}</Text>
        <TextInput
          accessibilityLabel={tr("Task title")}
          value={taskTitle}
          onChangeText={setTaskTitle}
          placeholder={tr("Task title")}
          placeholderTextColor={theme.colors.foregroundMuted}
          style={styles.field}
        />
        <TextInput
          accessibilityLabel={tr("Task details")}
          value={taskDetails}
          onChangeText={setTaskDetails}
          placeholder={tr("Task details")}
          placeholderTextColor={theme.colors.foregroundMuted}
          multiline
          style={styles.field}
        />
        <View style={styles.row}>
          <Pressable accessibilityRole="button" onPress={cycleTaskAssignee} style={styles.action}>
            <Text style={styles.muted}>
              {tr("Assign to")}: {labelAssignee(group, taskAssignee, tr)}
            </Text>
          </Pressable>
          <Pressable
            accessibilityRole="button"
            disabled={disabled || !taskTitle.trim()}
            onPress={create}
            style={styles.action}
          >
            <Text style={styles.label}>{tr("Create task")}</Text>
          </Pressable>
        </View>
      </View>

      <Text accessibilityRole="header" style={styles.heading}>
        {tr("Group messages")}
      </Text>
      <ScrollView style={styles.messageList} contentContainerStyle={styles.messageContent}>
        {group.messages.length === 0 ? (
          <Text style={styles.muted}>{tr("No group messages")}</Text>
        ) : null}
        {group.messages.map((message) => (
          <View key={message.id} style={styles.card}>
            <View style={styles.row}>
              <Text style={styles.label}>{message.senderName}</Text>
              <Text style={styles.muted}>{new Date(message.createdAt).toLocaleString()}</Text>
            </View>
            <Text selectable style={styles.muted}>
              {message.content}
            </Text>
          </View>
        ))}
      </ScrollView>
      <View style={styles.row}>
        <TextInput
          accessibilityLabel={tr("Write a group message")}
          value={messageText}
          onChangeText={setMessageText}
          placeholder={tr("Write a group message")}
          placeholderTextColor={theme.colors.foregroundMuted}
          multiline
          style={styles.messageField}
        />
        <Pressable
          accessibilityRole="button"
          disabled={disabled || !messageText.trim()}
          onPress={post}
          style={styles.action}
        >
          <Text style={styles.label}>{tr("Send")}</Text>
        </Pressable>
      </View>
      {mutations.error || taskMutation.error ? (
        <Text style={styles.error}>{(mutations.error ?? taskMutation.error)?.message}</Text>
      ) : null}
    </View>
  );
}
