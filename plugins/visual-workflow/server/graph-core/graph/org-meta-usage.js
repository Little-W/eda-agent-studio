import { EXECUTABLE_UNIT_KINDS } from "../shared/protocol.js";
export function executableUnitCount(nodes) {
  return (nodes ?? []).filter((node) => EXECUTABLE_UNIT_KINDS.includes(node.kind)).length;
}
export function groupCount(nodes) {
  return (nodes ?? []).filter((node) => node.kind === "group").length;
}
export function maxGroupMembers(nodes) {
  let max = 0;
  for (const node of nodes ?? []) {
    if (node.kind !== "group") continue;
    const members = Array.isArray(node.data.memberIds) ? node.data.memberIds : [];
    const dynamicCap = node.data.dynamic === true ? Number(node.data.maxMembers ?? 0) : 0;
    max = Math.max(max, new Set(members).size, dynamicCap);
  }
  return max;
}
export function orgUsageOf(flow, options = {}) {
  const nodes = Array.isArray(flow?.nodes) ? flow?.nodes : [];
  const usage = {
    nodeCount: executableUnitCount(nodes),
    groupCount: groupCount(nodes),
    maxGroupMembers: maxGroupMembers(nodes),
  };
  if (options.parallelBranchMax !== undefined) usage.parallelBranchMax = options.parallelBranchMax;
  if (options.patchOps !== undefined) usage.patchOps = options.patchOps;
  return usage;
}
