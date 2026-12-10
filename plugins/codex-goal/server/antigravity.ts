import type { PluginHandlerContext } from "@getpaseo/plugin/server";
import { z } from "zod";
import { GoalError, goalSchema, type GoalSnapshot } from "../shared/goal";

type AgentHandle = ReturnType<PluginHandlerContext["paseo"]["agents"]["ref"]>;

export type AntigravityGoal = GoalSnapshot & { commandId?: string };

export const antigravityControl = z.object({
  commandId: z.string(),
  paused: goalSchema.extend({ status: z.literal("paused") }).nullable(),
});

export function antigravityControlKey(sessionId: string) {
  return `codex-goal.antigravity.control.${sessionId}`;
}

const goalCommand = /^\/goal\s+([\s\S]+)$/;
const completionMarker = /<!-- GOAL_COMPLETE -->\s*$/;

interface TurnResult {
  lastReply?: string;
  failed?: boolean;
}
async function readTurnControl(handle: AgentHandle, threadId: string, turnId: string) {
  const current = (await handle.refresh())?.agent;
  const sessionId = current?.runtimeInfo?.sessionId ?? current?.persistence?.sessionId;
  if (current?.provider !== "antigravity" || sessionId !== threadId)
    throw new GoalError("sessionChanged");
  const running = current.activeTurn?.turnId === turnId && current.status === "running";
  const control = antigravityControl.safeParse(
    current.metadata?.[antigravityControlKey(threadId)],
  ).data;
  return { running, control };
}

async function inspectGoalTurn(
  handle: AgentHandle,
  empty: AntigravityGoal,
  threadId: string,
  turnId: string,
  objective: string,
  turn: TurnResult,
  segmentStart: number | undefined,
): Promise<AntigravityGoal> {
  const { running, control } = await readTurnControl(handle, threadId, turnId);
  if (segmentStart === undefined && !running) return empty;
  const complete = !running && !turn.failed && completionMarker.test(turn.lastReply ?? "");
  if (!running && control?.commandId === turnId && !(complete && control.paused)) {
    return { ...empty, commandId: turnId, goal: control.paused };
  }
  if (turn.failed || (!complete && !running))
    return { ...empty, commandId: turnId, unconfirmed: true };
  return {
    ...empty,
    commandId: turnId,
    goal: { id: turnId, objective, status: complete ? "complete" : "active", seconds: null },
  };
}

type TimelinePage = Awaited<ReturnType<AgentHandle["timeline"]["refetch"]>>;
function observeGoalItem(item: TimelinePage["entries"][number]["item"], turn: TurnResult) {
  if (item.type === "assistant_message") turn.lastReply ??= item.text;
  if (item.type === "error") turn.failed = true;
  let text;
  if (item.type === "user_message") text = item.text;
  if (item.type === "tool_call") text = item.agentMessage?.text;
  return text?.trim().match(goalCommand)?.[1]?.trim();
}

function previousGoal(
  empty: AntigravityGoal,
  turnId: string,
  objective: string,
  turn: TurnResult,
): AntigravityGoal {
  return turn.failed || completionMarker.test(turn.lastReply ?? "")
    ? empty
    : {
        ...empty,
        commandId: turnId,
        goal: { id: turnId, objective, status: "active", seconds: null },
      };
}

function requireContinuousPage(page: TimelinePage, epoch: TimelinePage["epoch"]) {
  if (page.error || page.epoch !== epoch || page.staleCursor || page.gap)
    throw new GoalError("read");
}

export async function readAntigravityGoal(
  handle: AgentHandle,
  threadId: string,
  signal: AbortSignal,
  previousCommandId?: string,
): Promise<AntigravityGoal> {
  const empty = { threadId, goal: null, liveSeconds: null };
  let page = await handle.timeline.refetch({ direction: "tail", limit: 100 });
  const { epoch } = page;
  const segmentStart = (page as typeof page & { activeSegmentStartSeq?: number })
    .activeSegmentStartSeq;
  const turns = new Map<string, TurnResult>();
  for (;;) {
    signal.throwIfAborted();
    requireContinuousPage(page, epoch);
    for (const { provider, item, turnId, seqStart } of page.entries.toReversed()) {
      if (!previousCommandId && segmentStart !== undefined && seqStart < segmentStart) return empty;
      if (
        provider !== "antigravity" ||
        !turnId ||
        (previousCommandId && turnId !== previousCommandId)
      )
        continue;
      const turn = turns.get(turnId) ?? {};
      turns.set(turnId, turn);
      const objective = observeGoalItem(item, turn);
      if (!objective) continue;

      if (previousCommandId) return previousGoal(empty, turnId, objective, turn);
      return inspectGoalTurn(handle, empty, threadId, turnId, objective, turn, segmentStart);
    }
    if (
      !page.hasOlder ||
      !page.startCursor ||
      (!previousCommandId && (segmentStart === undefined || page.startCursor.seq <= segmentStart))
    ) {
      return empty;
    }
    page = await handle.timeline.refetch({
      direction: "before",
      cursor: page.startCursor,
      limit: 100,
    });
  }
}
