import { defineTranslations, useTranslation } from "@getpaseo/plugin/client";
import { useCallback } from "react";

const translations = {
  "Workflow runs": "工作流运行",
  "Workflow stages": "工作流阶段",
  "No runs in this workspace": "此工作区暂无运行记录",
  "Active runs": "进行中的运行",
  "Earlier runs": "历史运行",
  "Open workflow": "打开工作流",
  Workflows: "工作流",
  "Close settings": "关闭设置",
  "Current workflow": "当前工作流",
  "Estimated progress": "估计完成度",
  "Completed tasks": "已完成任务",
  "Show stages": "查看阶段任务",
  "Hide stages": "收起阶段任务",
  "The EDA toolbox is unavailable on this host. Install or enable eda-toolbox to open its panel.":
    "当前主机没有可用的 EDA 工具箱。请安装或启用 eda-toolbox 以打开其面板。",
  "This workflow requires eda-toolbox and the reports produced by its EDA tools.":
    "此工作流需要启用 eda-toolbox，并读取 EDA 工具生成的报告。",
  "EDA toolbox": "EDA 工具箱",
  "No workflow run": "暂无工作流运行记录",
  "Workflow unavailable in this workspace": "在当前工作区找不到此工作流。",
  "Reconnecting to the workflow host…": "正在重新连接工作流主机…",
  Attempt: "执行次数",
  "Last update": "上次更新",
  "Not started": "尚未运行",
  "Agent Team": "智能体团队",
  Project: "项目",
  Conversation: "会话",
  "Choose a conversation": "选择会话",
  "Open conversation": "打开会话",
  "No conversation selected": "未选择会话",
  "Loading workflows…": "正在加载工作流…",
  "Workflows are unavailable on this host": "当前主机无法加载工作流。",
  "Try again": "重试",
  "Workflow settings": "工作流设置",
  "Model and execution": "模型与执行",
  "Default model": "默认模型",
  "Use the Paseo provider default": "使用 Paseo 提供方的默认模型",
  "Configure providers and agent profiles in the Paseo host settings.":
    "可在 Paseo 主机设置中配置模型提供方和智能体配置。",
  "Progress refresh interval": "进度刷新间隔",
  "Loading settings…": "正在加载设置…",
  "Model is unavailable": "模型不可用",
  "The selected files must be inside this workspace.": "请选择当前工作区中的文件。",
  "No project available": "当前主机没有可用的项目。",
  "Loading projects…": "正在加载项目…",
  "Choose an agent conversation": "打开一个智能体对话，即可查看它的团队。",
  "No team for this agent": "当前会话暂无团队。你可以在对话中请智能体分派任务。",
  "View team": "查看团队",
  "Current conversation": "当前对话",
  "Workflow templates": "工作流模板",
  "Workspace runs": "工作区运行记录",
  "Template name": "模板名称",
  "Create template": "创建模板",
  "Workflow JSON to import": "要导入的工作流 JSON",
  "Import workflow": "导入工作流",
  "Pause workflow": "暂停工作流",
  "Resume workflow": "继续工作流",
  "Retry node": "重试节点",
  "Cancel workflow": "取消工作流",
  "Confirm workflow cancellation": "确认取消工作流",
  "Keep workflow": "保留工作流",
  "Open workflow team": "打开工作流团队",
  "Edit template": "编辑模板",
  "Open agent conversation": "打开智能体对话",
  "Open member conversation": "打开成员对话",
  "Save template": "保存模板",
  "Copy workflow JSON": "复制工作流 JSON",
  "Confirm template deletion": "确认删除模板",
  "Delete template": "删除模板",
  "Node configuration and position (JSON)": "节点配置与坐标（JSON）",
  "Apply node edit": "应用节点修改",
  "Remove node": "删除节点",
  "Use as connection target": "设为连线目标",
  "Select a node on the canvas to edit it or add a connection.":
    "选择画布中的节点，即可编辑节点或添加连线。",
  "Add node": "添加节点",
  "Target node ID": "目标节点 ID",
  "Output phrase": "输出匹配文本",
  "Add connection": "添加连线",
  "Start workflow": "启动工作流",
  "Default provider/model": "默认提供方与模型",
  "Workflow input": "工作流输入",
  "Start saved template": "运行已保存的模板",
  "Loading team…": "正在加载团队…",
  Members: "成员",
  "Shared tasks": "共享任务",
  "Provider subagent": "提供方子智能体",
  "No shared tasks": "暂无共享任务",
  "Outside this task board": "不参与当前任务板",
  "Waiting for dependencies": "等待前置任务完成",
  Unassigned: "未分配",
  running: "运行中",
  paused: "已暂停",
  permission: "等待审批",
  interrupted: "已中断",
  completed: "已完成",
  complete: "已完成",
  failed: "失败",
  cancelled: "已取消",
  canceled: "已取消",
  pending: "待处理",
  in_progress: "进行中",
  skipped: "已跳过",
  dispatching: "正在派发",
  provisioning: "正在创建",
  active: "可用",
  idle: "空闲",
};
const keys = new Map<string, string>();
const en: Record<string, string> = {};
const zh: Record<string, string> = {};

for (const [label, translated] of Object.entries(translations)) {
  const key = label
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_|_$/g, "");
  keys.set(label, key);
  en[key] = label;
  zh[key] = translated;
}

const messages = defineTranslations({ resources: { en, "zh-CN": zh } });

export function message(label: string) {
  const key = keys.get(label);
  return key ? messages.message(key, { count: 1 }) : label;
}
export function useLabels() {
  const { t } = useTranslation(messages);
  return useCallback(
    (label: string) => {
      const key = keys.get(label);
      return key ? t(key, { count: 1 }) : label;
    },
    [t],
  );
}
