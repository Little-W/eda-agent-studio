# EDA Agent Studio v1.0

统一单仓架构的芯片 DFT / EDA 智能体桌面端与 `agent_core` Rust 核心引擎。前端桌面端、服务端、内置工作流与 EDA 插件以及 `agent_core` 直接整合在仓库根目录。

## 仓库目录结构

```text
eda-agent-studio/
├── packages/                # 前端 UI (app)、Electron 桌面端 (desktop, v1.0.0)、本地服务 (server)、插件 SDK 等
│   ├── app/                 # React 前端 + 内嵌 Monaco Editor (VS Code) + monaco-vim
│   ├── desktop/             # Electron 桌面客户端 (DFT Agent Studio v1.0.0)
│   └── server/              # 单后端 (agent_core) 编排与精简内置插件宿主
├── plugins/                 # 原生内嵌插件（启动自动加载）
│   ├── eda-toolbox/         # 7 阶段实时 DFT 进度追踪、EDA 报告自动分析、OpenAI API 配置
│   └── visual-workflow/     # 可视化工作流编辑器（已预置默认 DFT 7 阶段工作流模板）
├── agent_core/              # 定制 Rust Agent 引擎（编译产出 `agent_core` 二进制）
│   ├── model-provider-info/ # 恢复 WireApi::Chat + 自定义模型上下文/输出上限/推理字段
│   ├── codex-api/           # OpenAI 兼容 /chat/completions 流式 SSE 适配器
│   ├── core/                # 模型客户端与 WireApi::Chat / WireApi::Responses 路由
│   └── app-server/          # `agent_core` 服务端二进制入口
├── docs/upstream-patches/   # 相对上游基线的完整源码补丁（便于审阅与同步）
├── build-and-run.sh         # 一键编译 agent_core、构建前端与启动/打包桌面端
└── VERIFICATION_REPORT.md   # 单元测试与编译核验报告
```

## 核心能力（v1.0）

### 1. Rust 核心引擎 (`agent_core/`)

- **恢复并完善 `WireApi::Chat` (`wire_api = "chat"`)**：保留 `WireApi::Responses` 并恢复 `WireApi::Chat`，新增 `max_output_tokens`、`custom_context_window`、`supports_reasoning_content` 自定义配置字段。
- **OpenAI 兼容 Chat Completions 流式 SSE 适配器**：在 `agent_core/codex-api/src/endpoint/chat_completions.rs` 实现标准 `/chat/completions` 流式协议适配并接入 `agent_core/core/src/client.rs`，支持文本增量、DeepSeek `reasoning_content` 思考流、按 `index` 重组的分片 `tool_calls`、`finish_reason` 与 `usage` 统计。

### 2. 桌面端、单后端宿主与精简内置插件 (`packages/` & `plugins/`)

- **单后端裁剪（`agent_core` 专用）**：`provider-registry.ts` 仅启用 `agent_core` 后端；`packages/server/src/server/plugins/builtin/index.ts` 已裁剪掉所有非 Codex 的多余 `*-provider` / `*-usage-source` 插件，仅保留 `eda-toolbox`、`visual-workflow`、`codex-usage-source`、`cloudflared-tunnel`、`tailscale-funnel`、`worktree-include` 6 个内置插件。
- **OpenAI 格式自定义 API 管理**：支持通过前端配置面板原子读写 `~/.codex/config.toml` 的 `[model_providers.<id>]`（支持 `chat`/`responses` 协议与密钥掩码）。
- **预置默认 DFT 7 阶段可视化工作流**：`plugins/visual-workflow/` 首次加载时自动注入 `DFT 7-Stage EDA Flow (Default)`（`Read/Link & Synthesis → Pre-DRC & Scan Insertion → Post-DRC & ATPG → Report Analysis & Signoff`），可直接编辑或运行。
- **实时 7 阶段 DFT 进度与自动报告分析**：`plugins/eda-toolbox/` 实时跟踪 7 个 DFT 阶段与进度百分比，并在作业完成后自动解析 DRC、Scan、Timing（WNS/TNS）、Area 与 ATPG（区分 Stuck-At / Transition 及 Fault Coverage / Test Coverage），生成 1-based 行号锚点。
- **内嵌 VS Code（Monaco Editor）+ 完整 Vim 模式 + 点击跳转 IDE**：支持右侧边栏停靠与全屏标签页展开双模式，点击 EDA 报告/发现项或会话中的文件链接均可直接定位到对应文件与行号。

## 本地一键编译、运行与打包

环境要求：Rust toolchain（`cargo`）、Node.js 22+（`npm`），建议 16 GB+ 内存与 20 GB+ 可用磁盘。

```bash
chmod +x build-and-run.sh
./build-and-run.sh          # 编译 agent_core、安装依赖并构建，启动桌面开发模式
./build-and-run.sh --dist   # 额外执行 electron-builder 打包桌面端安装包
```

## 快速运行核心测试

```bash
# agent_core Rust 核心测试
(cd agent_core && cargo test -p codex-model-provider-info && cargo test -p codex-api)

# EDA 工具箱、单后端裁剪与默认 DFT 工作流测试 (Node 22+)
node --test plugins/eda-toolbox/server/eda-studio.test.mjs
node --experimental-transform-types --test packages/server/src/server/agent/dft-studio-customization.test.mjs
```
