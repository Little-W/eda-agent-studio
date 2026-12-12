# EDA 工具箱

EDA 工具箱随 EDA Agent Studio 内置。可从侧边栏打开，也可在工作区命令中心选择「打开 EDA 工具箱」。

智能体可读取和填写 EDA 项目设置及生成脚本。如需让智能体运行 EDA 程序或验证作业，请在设置中填写对应程序的绝对路径，并启用「允许智能体执行 EDA 作业和验证」。

## 配置与生成

每个 Paseo 项目自动拥有一份默认 EDA 配置，名称和源码根目录随 Paseo 项目同步。同一项目的检出目录和会话共用这份配置。初始配置仅包含目录和标准默认参数，RTL、工艺库和约束文件按实际设计填写。生成结果写入当前工作区。需要另一套参数时，可显式新建 EDA 配置，或导入工作区内的 DSH 项目文件。

「项目」页可按名称搜索参数。宽屏在左侧选择分组，窄屏进入独立参数页。预填、保存、校验和放弃修改位于固定底栏。

| 分组           | 配置内容                                                                              |
| -------------- | ------------------------------------------------------------------------------------- |
| 设计输入       | 顶层、主时钟、RTL 文件及列表、包含目录、宏定义、工艺库和工具适配脚本                  |
| 综合           | DC 编译策略、搜索目录、工作条件、层次优化、RTL 参数、时钟门控、输出和报告             |
| 时序约束       | 主时钟、派生时钟、时钟组、I/O 延迟、电气限制、时序例外和路径限制                      |
| DFT 与 ATPG    | 扫描端口及链数、测试协议、MBIST、ATPG、Tessent 边界扫描、EDT、OCC、重定向和布线后测试 |
| 物理实现       | Innovus 输入、核心区、宏放置、禁放区、电源网络、布线、CTS 和交付文件                  |
| MMMC           | 库集、RC 工况、约束模式、延迟工况、分析视图以及活动 Setup/Hold 视图                   |
| 脚本扩展与指标 | 阶段命令、参数扩展、脚本覆盖、源文件替换、指标与阈值                                  |

在「流程生成」选择工具、阶段及输出目录，点击「生成脚本」即可查看文件和运行请求。DC/DFT 有 8 个阶段，完整流程按项目设置生成 ATPG、时序分析等脚本。Innovus 支持从综合网表进行预检、独立生成 MMMC、盘点宏实例及导出候选 DEF，也可从已有 Floorplan DEF 开始完整物理实现流程。生成脚本时不会运行 EDA 程序。

Tessent 提供 17 个阶段。顶层、功能网表、库和 DC 启动脚本可以在「流程生成」填写，存储器测试、扫描链、EDT/OCC、ATPG、模式重定向和布线后测试参数在「项目 → DFT 与 ATPG」配置。可选的项目覆盖 Tcl 在项目配置之后读取。输出包含独立的脚本包、项目配置、各阶段入口和 SHA-256 清单。进入脚本包目录后可执行 `bash run.sh list` 查看阶段。商业工具执行需要项目所属的工艺数据与许可证。

「脚本」页可编辑和排序登记脚本，从 Tcl/SDC 读取可修改的字面量参数，按字段修改后保存。还可同步时序约束、汇总扩展或导出文件。

新项目可以在「项目」页底栏点击「填入标准默认值」，核对文件路径、时钟和端口名称后保存。此操作补齐空项并保留已填写的值。在「时序约束」中可选择已有 SDC 模式和阶段，也可输入自定义名称。页面显示符合当前选择的端口常量、已批准路径约束和已批准时序例外的数量。

## EDA 工具报告与项目文档

「报告」页按设计模块、运行版本和报告类别组织结果。工具箱根据作业记录区分同一项目修订下的多次运行，其他报告会根据报告中的设计名称和目录结构归类。例如，`uart_rx/v2/reports/timing.rpt` 属于 `uart_rx` 模块的 `v2` 版本。选定模块后，可在「报告版本」中选择某次运行，也可用「仅看最新」查看每个模块的最新结果。「按目录」保留工程的原始层次。

如果工具会覆盖输出文件，请在下次运行前打开报告，点击「保存版本」，填写模块名和版本名。可保存当前文件，或保存本次运行中该模块的全部报告。每个版本最多 128 MiB，副本保存在工作区的 `eda-report-versions/<模块名>/<版本名>/` 中，同一模块的版本名必须唯一。保存历史副本不会改变最新运行的标记。

在项目会话中可以提问「请查找 uart_rx 模块 v2 时序报告中的 WNS，并给出可点击的文件名」。智能体通过 `eda_find_reports` 搜索当前工作区，点击回复中的文件名即可打开报告。正文搜索支持 3 MiB 以内的 UTF-8 文本，点击链接会定位到首个匹配行。在预览页点击「复制链接」可复制包含当前行号的 Markdown 链接。文件内容改变后，原链接会提示重新查找。

工具箱识别文本格式的 `.rpt` 和 `.report` 文件，并结合工具名称、输出目录和内容识别日志与统计结果。HTML 页面和二进制文件不在列表中。

在「文档」页按工程目录浏览 README、Markdown、reStructuredText、AsciiDoc 和说明文本。Markdown 按当前主题排版，较长的文档以纯文本显示。

在命令中心选择「浏览工作区报告」或「浏览项目文档」可直接打开对应页面。输入名称或路径后，列表会展开匹配的目录。清空搜索框可恢复原来的展开状态。选择文件后可在右侧预览，窄屏下点击返回按钮可回到目录。点击「打开源文件」可切换到 Paseo 文件面板。

预览使用本地打包的 Monaco Editor。报告正文会标出错误、警告、时序、设计规则检查、覆盖率、扫描链、面积、功耗和通过项。右侧的缩略图和标记分布显示这些行在整份报告中的位置。点击分布条可跳至附近标记，也可按类别筛选标记、逐条跳转、搜索正文或输入行号。内嵌预览支持不超过 3 MiB 的 UTF-8 报告。

## Agent 工具

- `eda_project_get` 返回当前项目、源码路径和工作区路径，`eda_project_list` 列出当前 Paseo 项目的可用 EDA 配置。省略 `projectId` 即可使用共享的默认配置。
- 用 `eda_project_flow_config` 读取参数和版本号。可传 `page: "rtl"`、`"inputs"`、`"scan"` 或 `"protocol"` 查看对应字段。检查实际设计文件后，将相关参数传给 `validate`，校验通过后用 `save` 持久保存，并把读取结果中的 `revision` 作为 `expectedRevision`。对象按字段更新，数组按整个列表替换。
- 准备 DC 脚本时，查看 `eda_project_flow_config` 返回的 `dcInputs.missing`。每项包含待填写的字段和页面。RTL 输入可选择源文件或文件清单，目标库应指向项目使用的 DB 文件。生成时会读取这些文件。
- 使用 `eda_list_jobs` 查看当前智能体在工作目录中提交的作业，默认返回最近 20 项。将 `jobId` 传给 `eda_job` 可查看进度和产物检查结果，传给 `eda_read` 可读取日志。
- 调用 `eda_project_generate_flow` 使用已保存的配置生成脚本。使用 `tessent: {}` 生成 Tessent 脚本，使用 `backendOnly: true` 生成 Innovus 脚本。可选的 `configuration` 仅用于当次生成。工具返回当前工作区下的脚本包目录及文件清单。
- `eda_project_backend_layout` 用于读取、更新宏位置或禁放区，以及生成宏盘点或候选布局脚本。`eda_project_floorplan_assist` 提供布局几何检查及候选 Tcl。
- `eda_project_script_manage` 用于读取、编辑、同步和导出登记脚本。`eda_run` 用于执行另行确认的工具请求。

## 工作流与验证

打开「工作流」可在当前工作区选择 DFT 七阶段流程、UVM 波形调试或覆盖率驱动的 UVM 验证模板。工作流编辑和实例进度由 `visual-workflow` 插件提供。从实例进入工具箱时，「作业」和「验证」中的运行历史会按该实例筛选。

在「验证」中生成 UVM 工程，可以填写 DUT 顶层和 RTL 文件，运行 VCS 并查看仿真日志。选择历史运行后，可使用该次运行产生的文件检查波形、核对检查器结果、评估覆盖率或打开 Verdi。

在 Studio 设置中管理工具路径和模型来源。内置 OpenAI OAuth 登录入口位于模型来源设置。

## 作业

从生成清单选择命令，或明确填写程序与参数。每个作业使用独立的工作目录，可以读取日志、检查声明的产物以及请求取消。DC 作业按实际执行阶段显示进度；在报告分析中选择检查结果，会在「报告」页预览对应文件并定位到原文行。主机上的商业程序、PDK、设计数据和许可证由使用方提供。

`eda_skill` 提供 Innovus 布局指南和可实例化的 UVM 验证环境。指南、模板、项目设置及作业索引位于 `$EDA_STUDIO_HOME/plugin-data/eda-toolbox/`，作业日志和生成文件保存在对应工作区。修改 `skills/` 后，在 Studio 仓库根目录运行 `node plugins/eda-toolbox/scripts/bundle-skills.mjs` 更新插件内附的资源。

项目和作业实现来自本工作区 `custom-dsh-plugin` 的 `eda-project` 与 `eda-tools`。文件原子写入组件的许可证随插件分发。

## 验证

在 Studio 仓库根目录运行类型检查和工具箱测试。测试会生成脚本并使用 Tcl 模拟 Tessent 阶段，需要 Bash、Tcl 8.6、`flock` 和 `sha256sum`。

```sh
npm run typecheck --workspace=@getpaseo/builtin-plugins
node --conditions=source --import tsx --test --test-concurrency=1 plugins/eda-toolbox/tests/*.test.ts
```

修改 Tessent 模板后运行 `node plugins/eda-toolbox/scripts/bundle-tessent.mjs`。修改报告预览编辑器后运行 `npm --prefix plugins/eda-toolbox run build:report-editor`。

从 Studio 仓库根目录运行浏览器检查。检查使用独立的临时守护进程。

```sh
EDA_UI_APP_DIST=/path/to/studio/app-dist EDA_UI_CHROMIUM=/usr/bin/chromium \
  node --conditions=source --import tsx plugins/eda-toolbox/tests/ui.browser.mjs
```
