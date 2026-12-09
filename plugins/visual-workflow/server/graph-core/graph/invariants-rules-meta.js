import { computeFlowLayers, maxLayerWidth } from "./dag.js";
import { metaLimitIssues } from "./org-meta-limits.js";
import { orgUsageOf } from "./org-meta-usage.js";
function normalizeLabel(label) {
  return String(label ?? "")
    .replace(/\s+/g, "")
    .toLowerCase();
}
export function ruleDuplicateRoleLabel({ flow }) {
  const groups = new Map();
  for (const node of flow?.nodes ?? []) {
    if (node.kind !== "agent" && node.kind !== "parent") continue;
    const key = normalizeLabel(node.data.label);
    if (!key) continue;
    groups.set(key, [...(groups.get(key) ?? []), node.id]);
  }
  const issues = [];
  for (const [key, ids] of groups) {
    if (ids.length < 2) continue;
    issues.push({
      code: "duplicateRoleLabel",
      level: "warning",
      message: `${ids.length} executable nodes share the same name "${key}"; their responsibilities may overlap`,
      nodeIds: ids,
      suggestion:
        "give nodes with different responsibilities different names; when you really need multiple instances of one role, reuse the same agent with a proxy node",
    });
  }
  return issues;
}
export function ruleNamingConvention({ flow, meta }) {
  const convention = String(meta?.namingConvention ?? "").trim();
  if (!convention) return [];
  let matches;
  if (convention.startsWith("/") && convention.length > 2) {
    const lastSlash = convention.lastIndexOf("/");
    if (lastSlash > 1) {
      try {
        const pattern = new RegExp(convention.slice(1, lastSlash), convention.slice(lastSlash + 1));
        matches = (label) => pattern.test(label);
      } catch {
        matches = (label) => label.startsWith(convention);
      }
    } else {
      matches = (label) => label.startsWith(convention);
    }
  } else {
    matches = (label) => label.startsWith(convention);
  }
  const issues = [];
  for (const node of flow?.nodes ?? []) {
    if (node.kind !== "agent" && node.kind !== "parent" && node.kind !== "group") continue;
    const label = String(node.data.label ?? "");
    if (matches(label)) continue;
    issues.push({
      code: "namingConvention",
      level: "warning",
      message: `node "${label || node.id}" does not satisfy the naming convention "${convention}"`,
      nodeIds: [node.id],
      suggestion: `rename this node to follow the naming convention (${convention}) so the canvas stays readable and stages stay aligned`,
    });
  }
  return issues;
}
export function ruleMetaLimits(input, dag, cycleNodes) {
  if (input.origin !== "agent" || !input.meta) return [];
  const unitIds = (input.flow?.nodes ?? [])
    .filter((node) => node.kind === "agent" || node.kind === "parent" || node.kind === "group")
    .map((node) => node.id);
  const layers = computeFlowLayers(dag, cycleNodes);
  const usage = orgUsageOf(input.flow, {
    parallelBranchMax: maxLayerWidth(layers, unitIds),
    ...(input.patchOps !== undefined ? { patchOps: input.patchOps } : {}),
  });
  return metaLimitIssues(input.meta, usage);
}
