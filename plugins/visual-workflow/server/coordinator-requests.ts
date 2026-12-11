import type { PaseoAgent } from "./paseo-types.js";

export const coordinatorRequestGuidance = [
  "When you need the user to make a decision, grant approval, or provide missing information, open a native question card in this coordinator conversation. Do not ask for the answer in an ordinary chat message.",
  "Use the question tool exposed by your provider. For Codex and Agent Core, prefer request_user_input_async; use request_user_input if that is the available question tool. For other providers use their native equivalent, such as AskUserQuestion, ask_user_question, or question.",
  "Write the question and its impact in the card. For a choice, include distinct options and identify the recommended option when there is one. Allow a free-text reply for information that does not fit the options. Do not infer approval from an unanswered or dismissed card.",
  "Wait for the card response before advancing any work that depends on the decision. Independent work may continue. Use wf_pause_at_node only for an explicit graph pause; do not call it while your question card is waiting for an answer.",
].join("\n");

export function hasUnansweredQuestion(agent: Pick<PaseoAgent, "pendingPermissions"> | undefined) {
  return agent?.pendingPermissions?.some(({ kind }) => kind === "question") ?? false;
}
