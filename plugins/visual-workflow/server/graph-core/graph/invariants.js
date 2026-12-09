import { buildFlowDag, detectCycleNodes } from "./dag.js";
import { feedbackFlowView } from "./feedback.js";
import {
  ruleCannotReachEnd,
  ruleConditionPair,
  ruleEndFlowIn,
  ruleEndRequired,
  ruleFlowCycle,
  ruleOrphanNode,
  ruleReachability,
  ruleStageDirection,
  ruleStartFlowOut,
  ruleStartRequired,
} from "./invariants-rules-flow.js";
import {
  ruleCtxSource,
  ruleDataNodeComplete,
  ruleDbTarget,
  ruleGroupMembers,
  ruleParentProxyFlowIn,
  ruleProxySource,
  ruleRoleNodeConfigured,
} from "./invariants-rules-nodes.js";
import {
  ruleDuplicateRoleLabel,
  ruleMetaLimits,
  ruleNamingConvention,
} from "./invariants-rules-meta.js";
const FALLBACK_SUGGESTION =
  "按提示修正画布拓扑后重新提交；若为设计意图，请让用户在画布或设置中调整元参数后再改图。";
function levelRank(level) {
  return level === "error" ? 0 : 1;
}
function issueKey(issue) {
  const nodes = [...(issue.nodeIds ?? [])].sort().join(",");
  const lines = [...(issue.lineIds ?? [])].sort().join(",");
  return `${issue.level}|${issue.code}|${nodes}|${lines}|${issue.message}`;
}
export function checkGraphInvariants(input) {
  const dag = buildFlowDag(input.flow?.nodes, input.flow?.lines);
  const cycleNodes = detectCycleNodes(dag);
  const forwardDag = feedbackFlowView(input.flow).dag;
  const issues = [
    ...ruleStartRequired(input),
    ...ruleStartFlowOut(input, dag),
    ...ruleEndRequired(input),
    ...ruleEndFlowIn(input, dag),
    ...ruleOrphanNode(input),
    ...ruleConditionPair(input),
    ...ruleFlowCycle(input, dag, cycleNodes),
    ...ruleReachability(input, dag),
    ...ruleCannotReachEnd(input, dag),
    ...ruleStageDirection(input, dag),
    ...ruleGroupMembers(input, dag),
    ...ruleProxySource(input),
    ...ruleDataNodeComplete(input),
    ...ruleCtxSource(input),
    ...ruleDbTarget(input),
    ...ruleRoleNodeConfigured(input),
    ...ruleParentProxyFlowIn(input, dag),
    ...ruleDuplicateRoleLabel(input),
    ...ruleNamingConvention(input),
    ...ruleMetaLimits(input, forwardDag, detectCycleNodes(forwardDag)),
  ];
  const forbidden = new Set((input.meta?.forbiddenShapes ?? []).map((code) => String(code)));
  const seen = new Set();
  const normalized = [];
  for (const raw of issues) {
    const escalated = raw.level === "warning" && forbidden.has(raw.code);
    const issue = {
      code: raw.code,
      level: escalated ? "error" : raw.level,
      message: raw.message,
      ...(raw.nodeIds && raw.nodeIds.length > 0 ? { nodeIds: [...raw.nodeIds] } : {}),
      ...(raw.lineIds && raw.lineIds.length > 0 ? { lineIds: [...raw.lineIds] } : {}),
      suggestion: escalated
        ? `${raw.suggestion ?? ""}（该拓扑已被元参数 forbiddenShapes 列为禁用）`.trim()
        : raw.suggestion,
    };
    if (issue.level === "error" && !String(issue.suggestion ?? "").trim()) {
      issue.suggestion = FALLBACK_SUGGESTION;
    }
    if (!issue.suggestion) delete issue.suggestion;
    const key = issueKey(issue);
    if (seen.has(key)) continue;
    seen.add(key);
    normalized.push(issue);
  }
  return normalized.sort((a, b) => {
    const byLevel = levelRank(a.level) - levelRank(b.level);
    if (byLevel !== 0) return byLevel;
    if (a.code !== b.code) return a.code < b.code ? -1 : 1;
    return a.message < b.message ? -1 : a.message > b.message ? 1 : 0;
  });
}
export function hasBlockingIssues(issues) {
  return (issues ?? []).some((issue) => issue.level === "error");
}
