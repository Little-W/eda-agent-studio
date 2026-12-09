export const ORG_META_LIMIT_DEFAULTS = {
  nodeMax: 12,
  groupMax: 3,
  membersMax: 5,
};
export const ORG_META_NORMALIZE_CAPS = {
  nodeMax: 200,
  groupMax: 50,
  membersMax: 50,
  parallelBranchMax: 50,
  patchOpsMax: 200,
  askPerNodeMax: 100,
};
function positiveInt(value, cap) {
  const num = Number(value);
  if (!Number.isFinite(num) || num <= 0) return undefined;
  return Math.min(Math.floor(num), cap);
}
function nonEmptyString(value) {
  if (typeof value !== "string") return undefined;
  const text = value.trim();
  return text ? text : undefined;
}
function oneOf(value, allowed) {
  return typeof value === "string" && allowed.includes(value) ? value : undefined;
}
export function normalizeOrgMeta(input) {
  const raw = input && typeof input === "object" ? input : {};
  const caps = ORG_META_NORMALIZE_CAPS;
  const out = {};
  const nodeMin = positiveInt(raw.nodeMin, caps.nodeMax);
  const nodeMax = positiveInt(raw.nodeMax, caps.nodeMax);
  if (nodeMin !== undefined && nodeMax !== undefined && nodeMin > nodeMax) {
    out.nodeMax = nodeMax;
  } else {
    if (nodeMin !== undefined) out.nodeMin = nodeMin;
    if (nodeMax !== undefined) out.nodeMax = nodeMax;
  }
  const groupMax = positiveInt(raw.groupMax, caps.groupMax);
  if (groupMax !== undefined) out.groupMax = groupMax;
  const membersMin = positiveInt(raw.membersMin, caps.membersMax);
  const membersMax = positiveInt(raw.membersMax, caps.membersMax);
  if (membersMin !== undefined && membersMax !== undefined && membersMin > membersMax) {
    out.membersMax = membersMax;
  } else {
    if (membersMin !== undefined) out.membersMin = membersMin;
    if (membersMax !== undefined) out.membersMax = membersMax;
  }
  const parallelBranchMax = positiveInt(raw.parallelBranchMax, caps.parallelBranchMax);
  if (parallelBranchMax !== undefined) out.parallelBranchMax = parallelBranchMax;
  const patchOpsMax = positiveInt(raw.patchOpsMax, caps.patchOpsMax);
  if (patchOpsMax !== undefined) out.patchOpsMax = patchOpsMax;
  const askPerNodeMax = positiveInt(raw.askPerNodeMax, caps.askPerNodeMax);
  if (askPerNodeMax !== undefined) out.askPerNodeMax = askPerNodeMax;
  const planFreedom = oneOf(raw.planFreedom, ["templates-only", "allow-new-role"]);
  if (planFreedom) out.planFreedom = planFreedom;
  const promptSource = oneOf(raw.promptSource, ["user-template", "agent-generated"]);
  if (promptSource) out.promptSource = promptSource;
  const roleGranularity = oneOf(raw.roleGranularity, ["broad", "narrow"]);
  if (roleGranularity) out.roleGranularity = roleGranularity;
  const roleReuse = oneOf(raw.roleReuse, ["forbid", "allow"]);
  if (roleReuse) out.roleReuse = roleReuse;
  const crossGroupPolicy = oneOf(raw.crossGroupPolicy, ["via-parent", "forbid"]);
  if (crossGroupPolicy) out.crossGroupPolicy = crossGroupPolicy;
  if (Array.isArray(raw.interveneTrigger)) {
    const triggers = raw.interveneTrigger
      .map((item) => oneOf(item, ["user", "threshold"]))
      .filter((item) => item !== undefined);
    if (triggers.length > 0) out.interveneTrigger = [...new Set(triggers)];
  }
  const failure = raw.failurePolicy;
  if (failure && typeof failure === "object") {
    if (
      Number(failure.retry) === 1 &&
      failure.thenEscalate === true &&
      failure.askUserOnUnresolved === true
    ) {
      out.failurePolicy = { retry: 1, thenEscalate: true, askUserOnUnresolved: true };
    }
  }
  if (Array.isArray(raw.forbiddenShapes)) {
    const shapes = raw.forbiddenShapes.map((item) => nonEmptyString(item)).filter((item) => !!item);
    if (shapes.length > 0) out.forbiddenShapes = [...new Set(shapes)];
  }
  if ("namingConvention" in raw) {
    out.namingConvention = nonEmptyString(raw.namingConvention) ?? null;
  }
  if (raw.eval && typeof raw.eval === "object" && !Array.isArray(raw.eval)) {
    out.eval = { ...raw.eval };
  }
  if (raw.restructure && typeof raw.restructure === "object" && !Array.isArray(raw.restructure)) {
    out.restructure = { ...raw.restructure };
  }
  return out;
}
export function effectiveOrgMeta(...sources) {
  const merged = {};
  for (const source of sources) {
    if (!source || typeof source !== "object") continue;
    Object.assign(merged, source);
  }
  return merged;
}
export function metaOfDocument(doc) {
  return normalizeOrgMeta(doc?.meta);
}
export function orgBudgetOf(meta, usage) {
  const nodeMax = Number(meta.nodeMax) || 0;
  const groupMax = Number(meta.groupMax) || 0;
  const patchOpsMax = Number(meta.patchOpsMax) || 0;
  return {
    nodeUsed: usage.nodeCount,
    nodeMax,
    nodeRemaining: nodeMax > 0 ? nodeMax - usage.nodeCount : null,
    groupUsed: usage.groupCount,
    groupMax,
    groupRemaining: groupMax > 0 ? groupMax - usage.groupCount : null,
    membersMax: Number(meta.membersMax) || 0,
    parallelBranchMax: Number(meta.parallelBranchMax) || 0,
    patchOpsMax,
    patchOpsRemaining:
      patchOpsMax > 0 ? patchOpsMax - Math.max(0, Number(usage.patchOps) || 0) : null,
    forbiddenShapes: [...(meta.forbiddenShapes ?? [])],
    namingConvention: meta.namingConvention ?? null,
  };
}
export function freezeOrgMeta(snapshot, meta) {
  if (!meta || typeof meta !== "object") return;
  const normalized = normalizeOrgMeta(meta);
  if (Object.keys(normalized).length === 0) return;
  snapshot.meta = normalized;
}
