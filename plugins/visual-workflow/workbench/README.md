# 工作台构建与资源导入

插件仓库包含生成后的画布和工作流组件。需要重新生成时，将本插件放在 Paseo 源码仓库的 `plugins/visual-workflow` 下，安装 Paseo 的开发依赖，然后在 Paseo 仓库根目录运行以下命令。第一个参数指定上游分发目录。

```sh
node plugins/visual-workflow/workbench/build.mjs ../custom-dsh-plugin/plugins/visual-workflow
```

工作台通过 Paseo 插件接口读取和修改工作流，服务控制台通过订阅接收结果。画布使用 Paseo 主题，工作区、智能体和模型由 Paseo 守护进程提供。

## 从 DSH 导入可复用资源

在 Paseo 源码仓库根目录执行导入命令，导入时停止目标 Paseo 守护进程。`--source` 指向原版工作流的数据目录，`--paseo-home` 指向目标 Paseo 数据目录。若技能文件位于其他位置，传入 `--skills` 指定其目录。

```sh
node --conditions=source --import tsx plugins/visual-workflow/workbench/import-legacy.ts \
  --source /path/to/dsh/visual-workflow \
  --paseo-home /path/to/paseo-home
```

导入会复制工作流模板、角色、资产版本及可复用的经验资料，并保留原目录和目标中的已有编辑。实例、运行记录、定时任务、服务配置和访问凭据留在原目录。导入完成后，启动 Paseo 即可在工作台查看资源。
