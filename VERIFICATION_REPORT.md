# EDA Agent Studio v1.0 源码定制核验报告

## 1. Rust 核心引擎 (`agent_core/`)

- `cargo metadata --no-deps --manifest-path agent_core/Cargo.toml`：180 个 workspace member 解析正常，`codex-app-server` crate 已配置主二进制目标 `agent_core`。
- `cargo test -p codex-model-provider-info`：**47 passed, 0 failed**
- `cargo test -p codex-api`：**239 unit passed + 33 integration passed, 0 failed, 0 warnings**
- `cargo check -p codex-core`：**0 errors**（全量 `agent_core --release` 链接需在本地 20 GB+ 可用磁盘环境通过 `./build-and-run.sh` 执行）。

## 2. 服务端、精简内置插件、默认 DFT 工作流与桌面端 (`packages/` & `plugins/`)

- `node --test plugins/eda-toolbox/server/eda-studio.test.mjs`：**3/3 passed**
- `node --experimental-transform-types --test packages/server/src/server/agent/dft-studio-customization.test.mjs`：**6/6 passed**
  - 验证 `builtinPlugins` 已裁剪掉非 Codex 多余插件，仅保留 6 个核心内置插件（含 `eda-toolbox`、`visual-workflow`）。
  - 验证 `plugins/visual-workflow` 内置默认 DFT 7 阶段工作流模板（`DEFAULT_DFT_WORKFLOW_ID`）结构合法且包含完整流程节点。
  - 验证 `DFT_AGENT_CORE_BIN` / `agent-core-bin/agent_core` 二进制解析与 Electron v1.0.0 打包配置。
