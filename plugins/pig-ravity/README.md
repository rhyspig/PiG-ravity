# PiG-ravity v2.0

Antigravity 默认自动启用的单插件包：**Antigravity 当主管、内置 Pi 极简内核当员工**，最大程度节省 Antigravity 生成代码与大范围读代码的 Token 额度。供应商无关，开启即生效。

## 核心特性

- **43+ Pi-AI 供应商开箱即用**：内置 43+ 官方 Pi-AI 供应商，并支持自定义 OpenAI 兼容端点；不绑定任何单一供应商，默认供应商与模型在面板中自由切换。
- **图形化配置与统计面板（`pig_dashboard`）**：一个面板完成供应商/模型/API Key 配置、连通性测试与调用统计（KPI、按模型/项目用量），首次未配置时自动引导到配置页。
- **无感自动生效的协作流程**：插件开启后无需每次提及，Antigravity 在常规编码、修 Bug、写测试、大范围读代码任务中自动走 `pig_repo_map` → `pig_run` → 独立验收。
- **极简进程内 Pi 内核**：基于 `@earendil-works/pi-agent-core` / `pi-ai` / `pi-coding-agent` 按需导入 4 个工具，不启动 CLI / TUI / Skills，系统提示词压至 ~300 tokens，零全局 CLI 依赖。
- **只读零 shell**：`read_only: true` 仅挂载 `read`/`grep`/`find`/`ls`，完全禁用 shell，适合安全代码审查与调研。
- **写任务防漂移护栏**：`allowed_files` 白名单事前拦截 + Git 快照事后回滚（防越界与重命名逃逸）；硬步数与超时限制；严禁员工执行 `git commit`/`git push`；支持 `session_id` 多轮返工。
- **生命周期同步**：`pig_run` 前台同步执行，停止 Antigravity 立即中止 Pi 与子进程，不偷烧额度。
- **毫秒级静态代码地图（`pig_repo_map`）**：零 LLM 消耗、遵循 `.gitignore`、按 `mtime` 增量提取多语言导出符号与目录骨架。
- **Token 省心**：`rules/AGENTS.md` 精简规范 + 零代码红线 Hook（`ask`/`strict`/`allow`）。
