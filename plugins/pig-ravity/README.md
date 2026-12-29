# PiG-ravity v2.0

Antigravity 默认启用的单插件包：**Antigravity 负责规划、拆解与验收，内置 Pi 进程内执行器承担具体的读代码与写代码步骤**。供应商无关，插件开启后按 `rules/AGENTS.md` 约定自动生效。

## 核心特性

- **43+ Pi-AI 供应商与自定义端点**：内置 43+ 官方 Pi-AI 供应商，并支持添加自定义 OpenAI / Anthropic / Google 兼容端点；默认供应商与模型可在面板中切换。
- **图形化配置与统计面板（`pig_dashboard`）**：在同一面板完成供应商 / 模型 / API Key 配置、连通性测试与调用统计（KPI、按模型 / 项目用量）；首次未配置时自动引导到配置页。
- **协作流程默认生效**：插件开启后，Antigravity 在常规编码、修复缺陷、编写测试与大范围读代码任务中默认按 `pig_repo_map` → `pig_run` → 独立验收的流程执行。
- **进程内 Pi 执行器**：基于 `@earendil-works/pi-agent-core` / `pi-ai` / `pi-coding-agent` 按需导入 4 个工具，不启动 CLI / TUI / Skills，不依赖全局 CLI；系统提示词精简至 ~300 tokens。
- **只读模式不挂载 shell**：`read_only: true` 仅挂载 `read` / `grep` / `find` / `ls`，不挂载 shell，适用于代码审查与只读调研。
- **写任务作用域约束**：`allowed_files` 白名单事前拦截配合 Git 快照事后回滚（覆盖越界写入与重命名逃逸）；限制步数与超时；禁止执行器运行 `git commit` / `git push`；支持 `session_id` 多轮返工。
- **生命周期同步**：`pig_run` 前台同步执行，Antigravity 停止时同步中止执行器与子进程。
- **项目级增量符号索引（`pig_repo_map`）**：不调用大模型，遵循 `.gitignore`，按 `mtime` 增量提取多语言导出符号与目录结构。索引缓存存放在项目根目录的 `.pig-ravity/` 中（自动写入 `.git/info/exclude`）。索引为空且未标记跳过时返回 `status=EMPTY`；不论项目大小，每个项目首次进入或首次派发 `pig_run` 前都会强制要求通过 `ask_question` 询问用户是否建立索引（每个项目仅询问一次），用户同意则传入 `generate: true` 建立索引，拒绝则传入 `skip: true` 记录本项目跳过。
- **GitHub 自动更新**：以 GitHub 仓库作为唯一更新源，支持后台周期性检测自动更新（`autoUpdate` 默认开启）与面板手动触发；更新时保留用户 `config.json` 与 `state/credentials.json`。
- **协作规范与写入拦截**：`rules/AGENTS.md` 精简规范 + 零代码红线 Hook（`ask` / `strict` / `allow`）。
