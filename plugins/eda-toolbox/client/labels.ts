import { defineTranslations, useTranslation } from "@getpaseo/plugin/client";

const translations = {
  "EDA Toolbox": "EDA 工具箱",
  "Open EDA Toolbox": "打开 EDA 工具箱",
  Projects: "项目",
  Scripts: "脚本",
  Generation: "生成",
  Jobs: "作业",
  "EDA executables": "EDA 可执行程序",
  "Enable EDA tools for agents": "允许智能体使用 EDA 工具",
  "Maximum concurrent jobs": "最多并发作业数",
  "Save settings": "保存设置",
  "Reset settings": "重置设置",
  "Loading…": "正在加载…",
  "Provide absolute paths for the tools available on this host. An empty field disables that tool.":
    "填写此主机上各工具的绝对路径。留空时停用对应工具。",
  "Select or create a project to edit its configuration.": "选择或创建项目后可编辑配置。",
  "Project name": "项目名称",
  "Absolute source root": "源码根目录的绝对路径",
  "Create project": "创建项目",
  "Project JSON to import": "要导入的项目 JSON",
  "Import project": "导入项目",
  Project: "项目参数",
  Toolbox: "工具配置",
  "Physical design": "物理实现",
  MMMC: "MMMC 配置",
  "Save configuration": "保存配置",
  "Copy project JSON": "复制项目 JSON",
  "Restore project": "恢复项目",
  "Archive project": "归档项目",
  "Script ID (empty for new script)": "脚本 ID（新建时留空）",
  "Script name": "脚本名称",
  "Script stage": "脚本阶段",
  "Script content": "脚本内容",
  "List scripts": "列出脚本",
  "Read script": "读取脚本",
  "Save script": "保存脚本",
  "Synchronize timing": "同步时序约束",
  "Preview script": "预览脚本",
  "Generate DC / DFT flow": "生成 DC / DFT 流程",
  "Innovus from existing DEF": "从现有 DEF 生成 Innovus 流程",
  "Copy generation manifest": "复制生成清单",
  "Check configured executables": "检查已配置的程序",
  "Executable arguments (JSON array)": "程序参数（JSON 数组）",
  "Bundle directory (optional)": "生成目录（可选）",
  "Expected artifacts, separated by commas": "预期产物，以逗号分隔",
  "Start job": "启动作业",
  "Job-relative file": "作业内的相对文件路径",
  "Read log page": "读取一页日志",
  "Cancel job": "取消作业",
  "Waveform & UVM": "波形与 UVM",
  "API Config": "API 配置",
  "Inspect VCD": "解析 VCD 波形",
  "Trace Root Cause (AST + VCD)": "AST + 波形根因追踪",
  "Generate UVM Environment": "生成 UVM 验证环境",
  "Analyze UVM / Sim Log": "分析 UVM / 仿真日志",
  "Run VCS + FSDB + Witness": "运行 VCS + FSDB + 见证门禁",
  "Open in Verdi": "一键拉起 Verdi",
  "Verify Checker Witness": "交叉检验 Checker Witness",
  "Evaluate Coverage Gate (G4->G5)": "评估 Coverage 驱动门禁 (G4->G5)",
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
  return (label: string) => {
    const key = keys.get(label);
    return key ? t(key, { count: 1 }) : label;
  };
}
