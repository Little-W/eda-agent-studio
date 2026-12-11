import { randomUUID } from "node:crypto";
import { z } from "zod";
import {
  type RolePhase,
  type RolePhaseRun,
  type RoleWorkflow,
  orderedRolePhases,
  phaseGoalPrefix,
  roleGoalProgress,
} from "../shared/role-workflow.js";
import type { Step } from "../shared/workflows.js";
import type { PaseoAgentHandle } from "./paseo-types.js";

type Timeline = Awaited<ReturnType<PaseoAgentHandle["timeline"]["refetch"]>>["entries"];
const outputGoal = z.object({
  structuredContent: z.object({
    goal: roleGoalProgress.extend({ objective: z.string() }).nullable(),
    unconfirmed: z.boolean().optional(),
  }),
});
const goalTool = new Set(["paseo.goal_manager", "mcp__paseo__goal_manager"]);
const terminalTool = /(^|[._])(?:exec_command|shell_command|shell|terminal|Bash|exec)$/i;

function observedGoal(item: Timeline[number]["item"], messageId: string) {
  if (
    item.type !== "tool_call" ||
    item.status !== "completed" ||
    !goalTool.has(item.name) ||
    item.detail.type !== "unknown"
  )
    return undefined;
  const data = outputGoal.safeParse(item.detail.output).data?.structuredContent;
  return !data?.unconfirmed && data?.goal?.objective.startsWith(`${phaseGoalPrefix(messageId)} · `)
    ? data.goal
    : undefined;
}

const phasePromptStart = "You are the same workflow role throughout its operation subgraph.";

function initialPhaseMessage(item: Timeline[number]["item"], messageId: string) {
  if (item.type === "user_message")
    return item.messageId === messageId || item.clientMessageId === messageId;
  return (
    item.type === "tool_call" &&
    item.name === "agent_message" &&
    item.detail.type === "plain_text" &&
    item.detail.text?.startsWith(phasePromptStart) &&
    item.detail.text.includes(`${phaseGoalPrefix(messageId)} · `)
  );
}

export function phaseTurn(entries: Timeline, messageId: string, continuations: string[] = []) {
  const deliveryIds = new Set([messageId, ...continuations]);
  const begins = (item: Timeline[number]["item"]) =>
    initialPhaseMessage(item, messageId) ||
    (item.type === "user_message" &&
      (deliveryIds.has(item.messageId ?? "") || deliveryIds.has(item.clientMessageId ?? "")));
  const firstPrompt = entries.findIndex(({ item }) => begins(item));
  const firstGoal = entries.findIndex(({ item }) => observedGoal(item, messageId));
  const first =
    firstGoal >= 0 && (firstPrompt < 0 || firstGoal < firstPrompt)
      ? entries.findIndex((entry) => entry.turnId === entries[firstGoal]?.turnId)
      : firstPrompt;
  if (first < 0) return [];
  let active = true;
  let turnId = entries[first]?.turnId;
  return entries.slice(first).filter((entry) => {
    if (begins(entry.item)) {
      active = true;
      turnId = entry.turnId;
    } else if (entry.item.type === "user_message" && !entry.item.text.startsWith("/goal ")) {
      active = false;
    }
    return (
      active &&
      (!turnId ||
        turnId === entry.turnId ||
        entry.turnId?.startsWith("autonomous-") ||
        Boolean(observedGoal(entry.item, messageId)))
    );
  });
}

function invokesCommand(command: string, names: readonly string[]) {
  // Split shell operators only outside quotes, so printing a command cannot satisfy a tool phase.
  const segments: string[] = [];
  let quote = "";
  let escaped = false;
  let segment = "";
  for (const char of command) {
    if (escaped) escaped = false;
    else if (char === "\\" && quote !== "'") escaped = true;
    else if (quote) {
      if (char === quote) quote = "";
    } else if (char === '"' || char === "'" || char === "`") quote = char;
    else if ("&|;\n".includes(char)) {
      segments.push(segment);
      segment = "";
      continue;
    }
    segment += char;
  }
  segments.push(segment);
  return segments.some((part) => {
    const cleaned = part
      .trim()
      .replace(/^(?:(?:[({]|then|do|else|command|exec)\s+)+/, "")
      .replace(/^(?:[a-z_][a-z0-9_]*=\S+\s+)+/i, "");
    const executable = /^["']?([^"'\s]+)["']?/.exec(cleaned)?.[1];
    return executable ? names.includes(executable.split("/").at(-1)!.toLowerCase()) : false;
  });
}

function phaseToolUsed(phase: RolePhase, entries: Timeline) {
  if (phase.kind !== "tool") return true;
  const names = [phase.tool.name, ...(phase.tool.alternatives ?? [])].map((name) =>
    name.toLowerCase(),
  );
  const shellNames = phase.tool.match
    ? [...new Set([...names, phase.tool.match.toLowerCase()])]
    : names;
  return entries.some(({ item }) => {
    if (item.type !== "tool_call" || item.status !== "completed") return false;
    const name = item.name.toLowerCase();
    if (
      names.some(
        (expected) =>
          name === expected || name.endsWith(`.${expected}`) || name.endsWith(`__${expected}`),
      )
    )
      return true;
    if (!terminalTool.test(name)) return false;
    const detail = item.detail;
    if (detail.type === "unknown") {
      const command = z
        .object({ cmd: z.string().optional(), command: z.string().optional() })
        .safeParse(detail.input).data;
      const value = command?.cmd ?? command?.command;
      return value ? invokesCommand(value, shellNames) : false;
    }
    return (
      detail.type === "shell" &&
      invokesCommand(detail.command, shellNames) &&
      (detail.exitCode == null || detail.exitCode === 0)
    );
  });
}

export function phaseEvidence(
  phase: RolePhase,
  messageId: string,
  entries: Timeline,
  todos: NonNullable<RolePhaseRun["todos"]> = [],
  continuations: string[] = [],
) {
  const turn = phaseTurn(entries, messageId, continuations);
  const goal = turn.map(({ item }) => observedGoal(item, messageId)).findLast(Boolean);
  return {
    goal: goal ? { id: goal.id, status: goal.status } : undefined,
    todos,
    toolUsed: phaseToolUsed(phase, turn),
  };
}

export function validatePhasePass(phase: RolePhase, evidence: ReturnType<typeof phaseEvidence>) {
  if (!evidence.goal || !["complete", "completed"].includes(evidence.goal.status))
    throw new Error(
      "Complete this phase's actual Paseo Goal and read it with goal_manager before recording a pass.",
    );
  if (
    phase.todos.some(
      ({ id }) => !evidence.todos.some((todo) => todo.id === id && todo.status === "completed"),
    )
  )
    throw new Error("Complete every configured item with wf_phase_todo before recording a pass.");
  if (phase.kind === "tool" && !evidence.toolUsed)
    throw new Error(
      `This phase requires an observed invocation of ${[phase.tool.name, ...(phase.tool.alternatives ?? [])].join(" or ")} in the current phase.`,
    );
}

export async function readPhaseEvidence(
  handle: PaseoAgentHandle,
  phase: RolePhase,
  messageId: string,
  continuations: string[] = [],
) {
  const timeline = await handle.timeline.refetch({
    direction: "tail",
    limit: 160,
    wholeTurns: true,
  });
  return phaseEvidence(phase, messageId, timeline.entries, [], continuations);
}

export function phasePrompt(
  phase: RolePhase,
  messageId: string,
  base: string,
  final: boolean,
  continuation?: RolePhaseRun,
) {
  const objective = `${phaseGoalPrefix(messageId)} · ${phase.title}: ${phase.goal}`;
  const todos = phase.todos.map(({ id, title }) => ({ id, title }));
  const setup = continuation
    ? `Continue this phase in the same conversation. Read its Paseo Goal with paseo.goal_manager. Resume it if paused, and reuse it if active or completed. If the Goal for this phase does not exist, create it with this exact objective: ${JSON.stringify(objective)}. Read the existing wf_phase_todo checklist first and keep completed items.`
    : `Create a new Paseo Goal for this phase via paseo.goal_manager action create with this exact objective: ${JSON.stringify(objective)}. The workflow explicitly requests a fresh Goal for each phase. If create reports the native change as unconfirmed, read until it is confirmed before proceeding.`;
  const instructions = continuation?.marker
    ? [
        `This phase already has a verified ${continuation.marker.outcome.toUpperCase()} marker. Keep it and return the required phase report using the existing results.`,
      ]
    : [
        setup,
        ...(todos.length
          ? [
              `Use wf_phase_todo with the phaseId and phaseRunId shown below, and these exact todo IDs. Mark each item in_progress before starting and completed when done. Work through the items in order: ${JSON.stringify(todos)}.`,
            ]
          : []),
        ...(phase.kind === "tool"
          ? [
              `Run the actual ${[phase.tool.name, ...(phase.tool.alternatives ?? [])].join(" or ")} tool using a direct terminal command or the corresponding Paseo tool. Inspect its outcome. Never substitute a fabricated report.`,
            ]
          : []),
        `After fulfilling the Goal, use its provider's native completion tool (update_goal status complete on Codex), then call paseo.goal_manager action read again to confirm completion. Before replying, call wf_phase_complete with phaseId "${phase.id}", phaseRunId "${messageId}", outcome "pass" and a concise summary. If any requirement is unavailable or fails, record outcome "fail" with the reason. The next phase is dispatched by the workflow only after this turn and its marker are accepted.`,
      ];
  return [
    `${phasePromptStart} Perform ONLY the single phase specified below. The project brief describes the TEAM deliverables, not your individual assignment. Use those details as context only. Do not run tools or create artifacts assigned to other phases or roles, and do not delegate this phase to another agent.`,
    `Current phase: ${phase.id} — ${phase.title}.`,
    ...instructions,
    final
      ? "This is the role's final phase. Follow the role's final output and PASS/FAIL format from the workflow context below."
      : "For this intermediate phase, return a short report after the marker; the final role output is collected separately.",
    `Workflow context and role output requirements:\n${base}`,
  ]
    .join("\n\n")
    .slice(0, 100000);
}

interface TurnResult {
  status: string;
  lastMessage?: string | null;
  error?: string | null;
}
interface RoleDriver {
  get(): Promise<Step>;
  update(change: (step: Step) => void): Promise<unknown>;
  dispatch(
    phase: RolePhaseRun,
    prompt: string,
    onTick: () => Promise<void>,
  ): Promise<TurnResult | null>;
  evidence(
    phase: RolePhase,
    messageId: string,
  ): Promise<Awaited<ReturnType<typeof readPhaseEvidence>>>;
}
interface RoleExecutionResult {
  turn: TurnResult | null;
  failure?: string;
}

export async function runRoleWorkflow(
  workflow: RoleWorkflow,
  base: string,
  driver: RoleDriver,
): Promise<RoleExecutionResult> {
  const phases = orderedRolePhases(workflow);
  let finalOutput = "";
  for (const [index, phase] of phases.entries()) {
    const stored = (await driver.get()).roleWork?.phases[phase.id];
    if (stored?.status === "complete") {
      finalOutput = stored.output ?? "";
      continue;
    }
    if (stored?.status === "failed")
      return { turn: null, failure: stored.error ?? "The phase failed." };
    const snap = stored ?? { messageId: randomUUID(), status: "dispatching" as const };
    await driver.update((step) => {
      step.roleWork ??= { phases: {} };
      step.roleWork.phaseId = phase.id;
      step.roleWork.phases[phase.id] ??= {
        ...snap,
        todos: phase.todos.map(({ id }) => ({ id, status: "pending" })),
      };
      step.status = "running";
    });
    const pulse = async () => {
      const before = (await driver.get()).roleWork?.phases[phase.id];
      if (!before || before.marker) return;
      const { goal } = await driver.evidence(phase, snap.messageId);
      if (JSON.stringify(before.goal) === JSON.stringify(goal)) return;
      await driver.update((step) => {
        const entry = step.roleWork?.phases[phase.id];
        if (!entry || entry.messageId !== snap.messageId || entry.marker) return;
        entry.goal = goal;
      });
    };
    const turn = await driver.dispatch(
      snap,
      phasePrompt(
        phase,
        snap.messageId,
        base,
        index === phases.length - 1,
        snap.continuations?.length ? snap : undefined,
      ),
      pulse,
    );
    if (!turn || turn.status === "permission") return { turn };
    const receipt = (await driver.get()).roleWork?.phases[phase.id]?.marker;
    finalOutput = (turn.lastMessage ?? receipt?.summary ?? "").slice(0, 32000);
    const error = failedPhase(turn, receipt, phase.title);
    finalOutput = finalOutput
      .replace(/^\s*---[ \t]*\r?\n(?=\s*(?:\*\*)?(?:PASS|FAIL)\b)/i, "")
      .trim();
    await driver.update((step) => {
      const work = step.roleWork!;
      const entry = work.phases[phase.id]!;
      entry.status = error ? "failed" : "complete";
      entry.output = finalOutput;
      entry.error = error;
      if (!error) delete work.phaseId;
    });
    if (error) return { turn: null, failure: error };
  }
  return { turn: { status: "idle", lastMessage: finalOutput } };
}

function failedPhase(turn: TurnResult, marker: RolePhaseRun["marker"], title: string) {
  if (turn.status !== "idle")
    return turn.error ?? `${title}: agent turn ended with ${turn.status}.`;
  if (!marker) return `${title}: the agent ended its turn without a verified completion marker.`;
  if (marker.outcome === "fail") return marker.summary;
  return undefined;
}
