# PiG-ravity

Antigravity 默认自动启用的单插件包：**Antigravity 当主管、内置 Pi 极简内核当员工**，旨在最大化节省 Antigravity 生成代码与大范围读代码的 Token 额度。

## 核心特性

- **极简进程内 Pi 内核（彻底替代 `dsh`）**：基于 `@earendil-works/pi-agent-core` + `@earendil-works/pi-ai` + `@earendil-works/pi-coding-agent` 仅按需导入 4 个工具（`read`、`edit`、`write`、`powershell`/`bash`），**不启动 Pi 的 CLI / TUI / Skills / Extensions / 臃肿默认提示词**；系统提示词压至 ~300 tokens，0ms 启动，零全局 CLI 依赖。
- **生命周期与 Antigravity 会话严格同步**：
  - `pig_run` 采用前台同步执行（Pi 没跑完时反重力回合保持进行中）；
  - 三层同步中止：MCP 原生 `AbortSignal` + `Stop` Hook (`USER_CANCELED`) 信号兜底 + `stdin/SIGTERM` 清理——停止反重力即刻中止 Pi 与子进程，不偷烧额度。
- **双层防越界 + 硬步数/超时自适应**：
  - 事前：`beforeToolCall` 在落盘前直接拦截 `allowed_files` 白名单外写改与 `git commit`/`git push`；
  - 事后：Git 快照 + SHA-256 哈希与重命名逃逸自动回滚（非 Git 目录带告警放行，工具级拦截仍有效）；
  - Antigravity 按任务复杂度在 DeepSeek 原生三档（`low`/`high`/`max`）中自选思考强度，步数（`12`/`20`/`30`）与超时（`300s`/`600s`/`900s`）自适应；支持 `session_id` 多轮打回返工。
- **毫秒级纯静态代码地图（`pig_repo_map`）**：零 LLM 消耗、遵循 `.gitignore`、按 `mtime` 增量提取多语言导出符号与目录骨架，不污染业务仓库。
- **轻量体积受控日志**：`state/mcp.log` 满 512 KB 自动轮转（总占用 ≤ 1 MB，自动脱敏密钥）；单仓库报告保留最近 20 份，会话保留最近 30 个。
- **零代码红线 + `ask` 弹窗把关**：`rules/AGENTS.md`（含 Subagent 限制）+ `hooks/block-code-writes.mjs`（默认 `ask` 弹窗 + 3 分钟同轮记忆 + 插件目录防篡改）。
- **OpenCode 用量可视化面板（`opencode_usage`）**：3 列跨项目 KPI 卡片 + 官方用量卡片内置 7d/30d/90d Tab + 15 秒静默自动刷新 + 60 秒仅成功缓存防 429 + Windows 注册表 Key 热重载免重启。
