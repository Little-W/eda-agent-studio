import { META_BELOW_MIN_CODE, META_LIMIT_EXCEEDED_CODE } from "./invariants-types.js";
export function metaLimitIssues(meta, usage) {
  const issues = [];
  const nodeMax = Number(meta.nodeMax) || 0;
  if (nodeMax > 0 && usage.nodeCount > nodeMax) {
    issues.push({
      code: META_LIMIT_EXCEEDED_CODE,
      level: "error",
      message: `可执行节点数 ${usage.nodeCount} 超过元参数上限 ${nodeMax}`,
      suggestion: `删减或合并可执行节点（agent/parent/group）至 ${nodeMax} 个以内；如需更大规模，请让用户在画布或设置中调整元参数上限`,
    });
  }
  const groupMax = Number(meta.groupMax) || 0;
  if (groupMax > 0 && usage.groupCount > groupMax) {
    issues.push({
      code: META_LIMIT_EXCEEDED_CODE,
      level: "error",
      message: `Team 数 ${usage.groupCount} 超过元参数上限 ${groupMax}`,
      suggestion: `减少 Team 卡片数量至 ${groupMax} 个以内，或把成员改为独立节点串行执行`,
    });
  }
  const membersMax = Number(meta.membersMax) || 0;
  if (membersMax > 0 && usage.maxGroupMembers > membersMax) {
    issues.push({
      code: META_LIMIT_EXCEEDED_CODE,
      level: "error",
      message: `存在组内人数 ${usage.maxGroupMembers} 超过元参数上限 ${membersMax}`,
      suggestion: `把超限 Team 拆成多个组（每组 ≤ ${membersMax} 人），或减少组成员数`,
    });
  }
  const parallelBranchMax = Number(meta.parallelBranchMax) || 0;
  if (
    parallelBranchMax > 0 &&
    usage.parallelBranchMax !== undefined &&
    usage.parallelBranchMax > parallelBranchMax
  ) {
    issues.push({
      code: META_LIMIT_EXCEEDED_CODE,
      level: "error",
      message: `单列并行分支 ${usage.parallelBranchMax} 超过元参数上限 ${parallelBranchMax}`,
      suggestion: `把并行分支改为串行或分批，单列并行数不超过 ${parallelBranchMax}`,
    });
  }
  const patchOpsMax = Number(meta.patchOpsMax) || 0;
  if (patchOpsMax > 0 && usage.patchOps !== undefined && usage.patchOps > patchOpsMax) {
    issues.push({
      code: META_LIMIT_EXCEEDED_CODE,
      level: "error",
      message: `单轮改图 ${usage.patchOps} 个操作超过元参数上限 ${patchOpsMax}`,
      suggestion: `拆成多轮补丁提交，每轮不超过 ${patchOpsMax} 个操作`,
    });
  }
  const nodeMin = Number(meta.nodeMin) || 0;
  if (nodeMin > 0 && usage.nodeCount < nodeMin) {
    issues.push({
      code: META_BELOW_MIN_CODE,
      level: "warning",
      message: `可执行节点数 ${usage.nodeCount} 低于元参数下限 ${nodeMin}`,
    });
  }
  const membersMin = Number(meta.membersMin) || 0;
  if (membersMin > 0 && usage.groupCount > 0 && usage.maxGroupMembers < membersMin) {
    issues.push({
      code: META_BELOW_MIN_CODE,
      level: "warning",
      message: `组内人数 ${usage.maxGroupMembers} 低于元参数下限 ${membersMin}`,
    });
  }
  return issues;
}
