export const OP_FIELD_SHAPES = {
  create_node:
    "{ op:'create_node', node:{ kind:'agent'|'parent'|'start'|'end'|'pause'|'group'|'subgraph'|'proxy'|'task'|'resource'|'step'|'database', id?:string, data?:{...} } }（节点字段必须写在 node 内，不得平铺到 op 上；各 kind 的 data 字段按下方“节点字段说明”；proxySourceId 是 proxy 节点顶层字段；position 不接受，系统自动布局；subgraph 的 data.graph 内含 nodes/lines，必须恰一个 start、至少一个 end）",
  remove_node:
    "{ op:'remove_node', nodeId:string, cascade?:boolean }（cascade 缺省 true：引用它的 proxy 节点一并删除；关联连线始终删除）",
  update_node_data:
    "{ op:'update_node_data', nodeId:string, data:{...} }（浅合并；Team 卡片更新会保留既有成员清单，成员关系仍只能经 set_group_members 维护）",
  connect:
    "{ op:'connect', source:string, target:string, sourceHandle?:'flow-out'|'ctx-out'|'db-out', targetHandle?:'flow-in'|'ctx-in'|'db-in', sourcePort?:string, targetPort?:string, condition?:{ type:'pass'|'fail'|'content', label?:string } }（省略 handle 时使用流程通道；连接具名端口时须同时提供 sourcePort 和 targetPort）",
  disconnect:
    "{ op:'disconnect', lineId:string } 或 { op:'disconnect', key:{ source,target,sourceHandle,targetHandle,sourcePort?,targetPort? } }",
  create_group:
    "{ op:'create_group', groupId:string, label?:string, collabPrompt?:string, memberIds?:string[], dynamic?:boolean, maxMembers?:number, memberRolePrompt?:string }（label 缺省取 groupId）",
  set_group_members:
    "{ op:'set_group_members', groupId:string, memberIds:string[] }（memberIds 必填；省略它不会清空成员）",
};
