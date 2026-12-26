# 贡献指南

感谢关注 PiG-ravity！本文档说明本地开发、调试与提交 Pull Request 的基本约定。

## 环境要求

- Node.js >= 18（与 `package.json` 的 `engines` 保持一致）
- Git 与 npm

## 安装依赖

仓库根目录本身没有依赖，需要分别安装 MCP Server 与 UI 构建依赖：

```bash
cd plugins/pig-ravity/server && npm ci
cd ../ui-src && npm ci
```

## 仓库模块职责速览

| 路径 | 职责 |
| :--- | :--- |
| `plugins/pig-ravity/plugin.json` | 插件清单与展示信息（含图标、默认启用配置） |
| `plugins/pig-ravity/config.json` | 默认配置：默认供应商/模型、思考强度、步数与超时上限、写入拦截模式、自定义供应商 |
| `plugins/pig-ravity/rules/AGENTS.md` | 常驻协作规则（分工边界、工具使用约束） |
| `plugins/pig-ravity/hooks.json`、`hooks/block-code-writes.mjs` | 写入拦截（`ask` / `strict` / `allow`）、同轮确认记忆与 `Stop` 取消同步 |
| `plugins/pig-ravity/server/server.mjs` | MCP Server 入口与工具注册（`pig_repo_map`、`pig_run`、`pig_dashboard` 及 UI 辅助工具） |
| `plugins/pig-ravity/server/config.mjs` | 配置加载、校验、深度合并、供应商与模型解析 |
| `plugins/pig-ravity/server/credentials.mjs` | API Key 独立凭据存储（`state/credentials.json`，权限 `0600`） |
| `plugins/pig-ravity/server/worker.mjs` | 进程内轻量 Pi 员工执行器（只读/写任务工具集、步数超时限制、同步中止） |
| `plugins/pig-ravity/server/repo-map.mjs` | 零 LLM 静态代码地图与增量缓存 |
| `plugins/pig-ravity/server/scope-guard.mjs` | `allowed_files` 白名单校验与 Git 快照事后回滚 |
| `plugins/pig-ravity/server/stats.mjs` | 调用统计与本地费用估算 |
| `plugins/pig-ravity/server/logger.mjs` | 轻量轮转日志与密钥脱敏 |
| `plugins/pig-ravity/server/dashboard-app.html` | 由 `ui-src/` 构建生成的面板单文件产物（需随源码一起提交） |
| `plugins/pig-ravity/ui-src/` | 图形化面板源码（`app.js`）与构建脚本（`build.mjs`） |
| `plugins/pig-ravity/tests/run-tests.mjs` | 自动化测试套件 |
| `scripts/` | 语法检查、UI 产物一致性校验与配置合并脚本 |
| `install.ps1` / `install.sh` | 跨平台部署、升级与卸载脚本 |

## 热调 UI 面板

开发面板时，无需反复覆盖已提交的构建产物，可用 `PIG_DASHBOARD_HTML` 环境变量指向临时构建文件：

```bash
node plugins/pig-ravity/ui-src/build.mjs --out ./tmp/dashboard-app.html
PIG_DASHBOARD_HTML="$(pwd)/tmp/dashboard-app.html" node plugins/pig-ravity/server/server.mjs
```

PowerShell：

```powershell
node plugins/pig-ravity/ui-src/build.mjs --out .\tmp\dashboard-app.html
$env:PIG_DASHBOARD_HTML = (Resolve-Path .\tmp\dashboard-app.html).Path
node plugins/pig-ravity/server/server.mjs
```

调试完成后，记得执行 `npm run build:ui` 重新生成并提交 `plugins/pig-ravity/server/dashboard-app.html`。

## 提交前必跑检查

```bash
npm run check
```

该命令依次执行：

1. `npm run lint:syntax` — 源码语法检查；
2. `npm run verify:ui` — 重新构建面板并与已提交的 `server/dashboard-app.html` 逐字节比对，确保 UI 产物一致；
3. `npm test` — 运行自动化测试套件。

如果修改了 `ui-src/`，请先执行 `npm run build:ui` 再运行 `npm run check`。

## PR 规范

- 每个 PR 聚焦单一主题，避免夹带无关重构、格式化或大范围改动。
- 描述变更内容、动机与验证方式，并贴出 `npm run check` 的输出结果。
- 不要提交任何真实 API Key、凭据文件或本地 `state/` 数据。
- 涉及用户可见行为、配置字段或面板交互的变更，请同步更新 `README.md` 与 `CHANGELOG.md`。
- 保持改动最小且可审查；如果改了 `ui-src/`，务必提交重新构建后的 `dashboard-app.html`。
