# Changelog

本项目的所有重要变更均记录在本文件。

格式遵循 [Keep a Changelog](https://keepachangelog.com/zh-CN/1.1.0/)，版本号遵循 [语义化版本](https://semver.org/lang/zh-CN/)。

## [v2.0.0] - 2026-01-01

### Added

- 解除单一供应商强绑定：支持 43+ Pi-AI 内置供应商，并支持在面板中添加自定义 OpenAI / Anthropic / Google 兼容端点。
- 独立本地凭据存储：API Key 独立保存至 `~/.gemini/config/plugins/pig-ravity/state/credentials.json`（权限 `0600`），不写入 `config.json`，同时自动读取系统环境变量。
- 全新的图形化配置与统计面板 `pig_dashboard`：集成供应商/模型/API Key 配置、连通性测试、写入拦截模式切换与调用统计。
- 极简单插件调用统计：支持 24h / 7d / 30d / 全部 区间、调用趋势图、按模型与项目分布，以及本地费用估算。
- 真正只读模式：`read_only: true` 仅挂载 `read` / `grep` / `find` / `ls`，完全不挂载 shell。
- 写任务双层防漂移护栏：`allowed_files` 白名单事前拦截 + Git 快照事后自动回滚（覆盖未跟踪文件与重命名逃逸）。
- 插件图标与无感默认启用：安装后自动生效，内置建议提示词并引导进入面板完成配置。
- 开源底座完善：补充开源协议、计划模板、贡献指南与 CI（Windows / Linux，Node 18 / 20，含安装脚本 `-DryRun` / `--dry-run` 校验）。

### Changed

- 精简配置结构，第三方供应商密钥与模型路由配置分离；安装脚本重装时深度合并配置并保留用户已有设置。
- 写入拦截三态（`ask` 询问 / `strict` 严格 / `allow` 放行）可在面板一键切换。
- 极简进程内 Pi 内核：按需导入 4 个核心工具，系统提示词压缩至约 300 tokens，无全局 CLI 依赖。
- 安装脚本升级为跨平台部署，自动清理旧版本遗留文件，并通过独立脚本执行配置合并。

### Security

- 写任务严禁执行 `git commit` / `git push`，并由工具层与 Git 回滚双重把关范围漂移。
- 同步中止机制加固：MCP `AbortSignal` + `Stop` Hook 取消信号 + 进程退出三层联动，及时终止 Pi 与子进程，防止后台偷跑消耗额度。
- 日志自动脱敏密钥并滚动轮转（单文件 512 KB，总占用 ≤ 1 MB）。
- Hook 异常时默认回退为人工确认（fail-closed），并加固 Windows / macOS / Linux 跨平台路径与权限处理。

## [v1.0.0] - 2025-12-01

### Added

- 初始版本：提供 Antigravity 与内置 Pi 员工的进程内协作桥接。
- 静态代码地图、写拦截 Hook（询问确认）与基础用量统计面板。
- 提供 Windows / macOS / Linux 安装脚本与基础协作规则。
