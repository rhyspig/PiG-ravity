# PiG-ravity（Antigravity × Pi Core 严格协作插件包）

> **给 AI 的一键全局部署指令**：如果用户把本仓库交给你并要求「全局部署」，请直接根据操作系统运行根目录下的 `install.ps1`（Windows）或 `install.sh`（macOS/Linux）。脚本会自动部署默认启用的 `pig-ravity` 插件、清理旧版 `dsh-exec` 插件与 `dsh-workflow` Skill、深度合并保留已有 `config.json`、安装 MCP Server 依赖，并检测 `OPENCODE_GO_API_KEY`。

**PiG-ravity** 是一套**免 Skill、免手动启动、零外部 CLI 依赖、默认全局生效**的 Antigravity 单插件包，核心定位是**“反重力当主管、内置 Pi 当员工”**，专门用于**节省 Antigravity 生成代码与读源码消耗的 Token 额度**：

- **Antigravity（主管 / 验收官）**：默认严禁写代码（常驻规则 + `ask` 弹窗把关），先调 `pig_repo_map` 毫秒级定位代码骨架，再拆单步微指令派给 `pig_run`，亲自验收精简 `git diff` 并管 `git commit`；仅保留浏览器（`browser`）与生图（`image-generator`）等宿主专属 Subagent，禁止拉起 `self`/`research` 子代理消耗双份额度。
- **Pi 极简员工（`pig_run`，进程内直跑）**：
  - 彻底替代臃肿的 `dsh`，基于 `@earendil-works/pi-agent-core` + `@earendil-works/pi-ai` + 仅按需导入 Pi 的 4 个成熟工具（`read`、`edit`、`write`、`powershell`/`bash`），**系统提示词精简至 ~300 tokens**，0ms 冷启动；
  - 默认接入 **OpenCode Go (`opencode-go`) + `deepseek-v4.1-flash`**，同时保留 `pi-ai` 多提供商及 `config.json` 自定义 OpenAI 兼容端点；
  - **生命周期与反重力严格同步**：前台同步执行（员工没跑完时反重力保持进行中）；点停止反重力时通过 MCP `AbortSignal` + `Stop(USER_CANCELED)` Hook + `stdin/SIGTERM` 三层联动毫秒级停掉 Pi 与子进程；
  - **双层防越界**：`beforeToolCall` 事前硬拒 `allowed_files` 白名单外写改与 `git commit/push` + Git 快照/SHA-256/重命名逃逸事后自动回滚；
  - **动态思考强度与自适应护栏**：Antigravity 按复杂度在 DeepSeek 原生三档（`low`/`high`/`max`）中自选，步数上限（`12`/`20`/`30`）与超时（`300s`/`600s`/`900s`）自适应，支持 `session_id` 多轮打回返工。
- **毫秒级纯静态代码地图（`pig_repo_map`）**：零 LLM 消耗、遵循 `.gitignore`、增量缓存导出符号与骨架，替代笨重初始化的 AOCI-CODE，不污染目标业务仓库。
- **轻量体积受控日志**：`state/mcp.log` 512 KB 自动轮转（总占用恒 ≤ 1 MB，自动脱敏密钥），报告与会话自动清理防膨胀。
- **OpenCode Go 用量 UI 面板（`opencode_usage`）**：3 列跨项目 KPI 卡片 + 官方用量内置 7d/30d/90d Tab + 15 秒静默自动刷新 + 60 秒仅成功缓存防 429 + Windows 注册表 Key 热重载免重启。

---

## 目录结构

| 路径 | 说明 |
| :--- | :--- |
| `plugins/pig-ravity/plugin.json` | 插件清单（默认自动启用，无需手动开关） |
| `plugins/pig-ravity/config.json` | 默认配置（`opencode-go` / `deepseek-v4.1-flash` / 步数超时 / `mode: "ask"` / `customProviders`） |
| `plugins/pig-ravity/rules/AGENTS.md` | 常驻全局协作规则（精简省 Token，含 Subagent 限制） |
| `plugins/pig-ravity/hooks.json` & `hooks/block-code-writes.mjs` | `PreToolUse` (`ask` 弹窗) + `PostToolUse` (3 分钟同轮记忆) + `Stop` (`USER_CANCELED` 取消同步) |
| `plugins/pig-ravity/server/` | 模块化 MCP Server（`logger.mjs`、`config.mjs`、`scope-guard.mjs`、`repo-map.mjs`、`worker.mjs`、`usage.mjs`、`server.mjs`、`usage-app.html`） |
| `plugins/pig-ravity/ui-src/` | OpenCode 用量 MCP App 前端源码与 `esbuild` 构建脚本 |
| `plugins/pig-ravity/tests/run-tests.mjs` | 本地自动化测试套件 |
| `install.ps1` / `install.sh` | 跨平台一键全局部署脚本（自动清理旧 `dsh-exec` 与 `dsh-workflow`） |
| `templates/000-template.md` | 可选单步计划参考模板 |

---

## 一键全局部署

### Windows (PowerShell)

```powershell
powershell -ExecutionPolicy Bypass -File .\install.ps1
```

### macOS / Linux

```bash
chmod +x ./install.sh
./install.sh
```

脚本会自动完成：
1. 清理本机旧版 `~/.gemini/config/plugins/dsh-exec` 与 `~/.gemini/config/skills/dsh-workflow`（防止规则和 Hook 冲突）；
2. 部署 `pig-ravity` 到 `~/.gemini/config/plugins/pig-ravity/`，生成前台同步 `mcp_config.json`；
3. 首次安装写入默认 `config.json`；重装时深度合并保留用户修改并补齐新字段；
4. 在插件 `server/` 目录安装 `@earendil-works/pi-*` 与 `@modelcontextprotocol/sdk` 依赖（无需任何全局 CLI）。

---

## 配置 OpenCode Go API Key

在终端设置用户环境变量（Windows 下支持热重载，换 Key 后直接点面板「刷新」或下次调用 `pig_run` 即可生效）：

```powershell
# Windows (PowerShell)
[Environment]::SetEnvironmentVariable("OPENCODE_GO_API_KEY", "<你的_API_KEY>", "User")
```

```bash
# macOS / Linux (~/.zshrc 或 ~/.bashrc)
export OPENCODE_GO_API_KEY="<你的_API_KEY>"
```

---

## 日常使用与排查

- **自动生效**：无需喊任何口令或 Skill，直接提开发/修 Bug 需求，Antigravity 会先用 `pig_repo_map` 定位，再派 `pig_run` 执行。
- **让 Antigravity 直接改代码**：用任意自然语言表达想让反重力改即可，Hook 会弹 `ask` 确认框（选 1 放行本轮后续串行写入，选 2 本对话免再确认，选 4 拒绝；也可在 `config.json` 切为 `"strict"`）。
- **查看 OpenCode 用量 UI**：直接说「查看 OpenCode 用量」，或在右侧边栏 `+` 菜单 / 左侧栏点击 **OpenCode 用量**（前台每 15 秒自动刷新）。
- **查看轻量排查日志**：位于 `~/.gemini/config/plugins/pig-ravity/state/mcp.log`（总大小 ≤ 1 MB，已自动脱敏密钥）。
- **Hook 边界说明**：`PreToolUse` Hook 拦截文件写入工具；为保障 Antigravity 可独立跑验收命令和 `git`，未封死 `run_command`，配合 `AGENTS.md` 共同约束。
