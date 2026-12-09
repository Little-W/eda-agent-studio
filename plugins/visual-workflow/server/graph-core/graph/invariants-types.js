export const META_LIMIT_EXCEEDED_CODE = "metaLimitExceeded";
export const META_BELOW_MIN_CODE = "metaBelowMin";
export const GRAPH_INVARIANT_CODES = [
  { code: "startRequired", level: "error", description: "恰好 1 个启动/输入节点" },
  {
    code: "startNoFlowOut",
    level: "error",
    description: "启动节点的流程出 ≥1 且目标为可执行单元（agent/parent/group）",
  },
  {
    code: "endRequired",
    level: "error",
    description: "至少 1 个结束/输出节点（可多个，分流各自收口）",
  },
  { code: "endNoFlowIn", level: "error", description: "结束节点的流程入 ≥1 且来源为可执行单元" },
  {
    code: "orphanNode",
    level: "error",
    description: "节点既无流程线也无上下文/数据库线（悬空节点）",
  },
  {
    code: "conditionMissingOpposite",
    level: "warning",
    description: "同一源+同一流程出的条件线缺少相对分支（有通过无不通或反之）",
  },
  { code: "groupNoMembers", level: "error", description: "Team 没有成员" },
  { code: "groupMemberLimit", level: "error", description: "动态团队成员上限无效或成员数量超限" },
  { code: "groupMemberMissing", level: "error", description: "Team 成员 id 不在画布节点集合中" },
  { code: "groupNoFlow", level: "error", description: "Team 卡片没有任何流程线" },
  { code: "flowCycle", level: "error", description: "流程子图存在多节点环" },
  {
    code: "proxySourceMissing",
    level: "error",
    description: "虚拟节点引用的主节点不存在或不是角色节点",
  },
  {
    code: "unreachableFromStart",
    level: "error",
    description: "有流程入但从启动节点沿流程不可达（孤岛段）",
  },
  {
    code: "cannotReachEnd",
    level: "warning",
    description: "有流程入但无流程出且不是结束节点（断头流程）",
  },
  {
    code: "dataNodeIncomplete",
    level: "error",
    description: "数据库节点缺少运行必需配置（既无本地路径也无连接信息）；file 节点不再参与该校验",
  },
  {
    code: "ctxSourceInvalid",
    level: "error",
    description: "上下文入线的来源不是角色/文件/输入节点",
  },
  {
    code: "dbLineTargetInvalid",
    level: "error",
    description: "数据库出线的目标不是角色节点（数据库只以检索/查询工具形式注入角色）",
  },
  { code: "pauseNodeDangling", level: "error", description: "暂停节点缺少流程入或流程出" },
  { code: "startHasFlowIn", level: "error", description: "启动节点存在流程入线（方向违规）" },
  { code: "endHasFlowOut", level: "error", description: "结束节点存在流程出线（方向违规）" },
  {
    code: "parentProxyNoFlowIn",
    level: "warning",
    description: "指向父代理的虚拟节点缺少流程入口（流程永远不会驱动它）",
  },
  {
    code: META_LIMIT_EXCEEDED_CODE,
    level: "error",
    description: "规模/幅度超过元参数上限（仅 origin=agent）",
  },
  {
    code: META_BELOW_MIN_CODE,
    level: "warning",
    description: "规模低于元参数下限（仅提示，不阻断）",
  },
  {
    code: "duplicateRoleLabel",
    level: "warning",
    description: "多个可执行节点的名称相同或高度相似（服务「最少子代理数」）",
  },
  {
    code: "roleNodeNoPreset",
    level: "warning",
    description: "角色节点未配置工具组合（presetId 为空 = 运行期零工具）",
  },
  { code: "roleNodeNoPrompt", level: "warning", description: "角色节点未配置 System Prompt" },
  { code: "namingConvention", level: "warning", description: "节点名称未满足元参数约定的命名规则" },
];
export function invariantCodeInfo(code) {
  return GRAPH_INVARIANT_CODES.find((item) => item.code === code) ?? null;
}
