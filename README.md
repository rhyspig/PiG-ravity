<div align="center">
  <img src="plugins/pig-ravity/assets/logo.png" alt="PiG-ravity" width="64" />
  <h1>PiG-ravity</h1>

  ![License](https://img.shields.io/badge/license-MIT-blue.svg)
  ![Node](https://img.shields.io/badge/node-%3E%3D%2018-3c873a.svg)
  ![Providers](https://img.shields.io/badge/Pi%20Providers-43%2B-6d8cff.svg)
  ![Platform](https://img.shields.io/badge/platform-Windows%20%7C%20macOS%20%7C%20Linux-lightgrey.svg)
</div>

让 Antigravity 专注架构规划与代码验收，把耗 Token 的读代码、写代码与测试自动交给内置的轻量 Pi 员工执行。开启插件即无感自动生效，无需每次在对话里口头指定。

---

## 30 秒快速安装

前置条件：`git` 与 `Node.js >= 18`。

### 方式一：发一段提示词给大模型自动安装（推荐）

复制下面整段提示词发给 Antigravity：

```text
请帮我在这台电脑上部署 PiG-ravity（Antigravity 的 Pi 协作插件），仓库地址：https://git.stupidbrain.sbs/FuDie0915/PiG-ravity.git

请按顺序完成：
1. 检查本机是否已安装 git 与 Node.js >= 18；如有缺失，先告诉我如何安装。
2. 若本地还没有仓库，请克隆到合适的目录；若已存在，请执行 git pull 更新到最新代码。
3. 根据操作系统运行安装脚本：
   - Windows：powershell -ExecutionPolicy Bypass -File .\install.ps1
   - macOS / Linux：chmod +x ./install.sh && ./install.sh
4. 安装完成后汇报部署结果（插件安装路径、依赖是否安装成功、有无报错）。
5. 提醒我打开 Antigravity 左侧栏或副栏「+」菜单中的「PiG-ravity」面板，切到「配置」页完成供应商、API Key、默认模型与思考强度设置。
```

### 方式二：手动终端安装

**Windows（PowerShell）**

```powershell
git clone https://git.stupidbrain.sbs/FuDie0915/PiG-ravity.git
cd PiG-ravity
powershell -ExecutionPolicy Bypass -File .\install.ps1
# 仅预览安装步骤，不修改任何文件：
powershell -ExecutionPolicy Bypass -File .\install.ps1 -DryRun
```

**macOS / Linux**

```bash
git clone https://git.stupidbrain.sbs/FuDie0915/PiG-ravity.git
cd PiG-ravity
chmod +x ./install.sh
./install.sh
# 仅预览安装步骤，不修改任何文件：
# ./install.sh --dry-run
```

### 升级与卸载

- **升级**：拉取最新代码后重新执行上面的安装命令即可。安装脚本会深度合并配置，保留已有的 `config.json` 与 `state/credentials.json`。
- **卸载**：
  - Windows：`.\install.ps1 -Uninstall`
  - macOS / Linux：`./install.sh --uninstall`

---

## 3 步完成图形化配置

1. 打开 Antigravity 左侧栏或副栏 `+` 菜单中的 **PiG-ravity** 面板。
2. 切到 **「配置」** 页，从 43+ Pi-AI 内置供应商（DeepSeek、Anthropic、OpenAI、Google、OpenRouter、Z.AI、Qwen、MiniMax、Kimi、OpenCode 等）中选择，或点击 `+` 添加自定义的 OpenAI / Anthropic / Google 兼容端点，填入 API Key 后点击 **「测试」** 验证连通。
3. 点击选择默认模型与思考强度，立即生效。

> API Key 独立存储在 `~/.gemini/config/plugins/pig-ravity/state/credentials.json`（不会写入 `config.json`），同时也会自动读取系统环境变量。

> 各项目的运行数据（代码地图缓存、调用账本、Worker 报告、会话与锁文件）存放在项目根目录的 `.pig-ravity/` 中，插件会自动将该目录写入本地 `.git/info/exclude`，不污染仓库的 Git 状态，也不会修改 `.gitignore`。

支持在面板「配置」页点击 **导出 / 导入** 一键分享包含模型、思考强度、步数超时与写入拦截的完整配置（自动剥离 API Key 与认证头，参考 `templates/model-config.json`）。

---

## 核心能力一览

| 能力 | 用户收益 |
| :--- | :--- |
| **无感自动分工省额度** | 插件开启即自动生效：Antigravity 负责规划、拆解与验收，耗 Token 的读代码、写代码、跑测试交给内置 Pi 员工，不再双份烧额度。 |
| **全 Pi 43+ 供应商 + 自定义端点** | 不绑定任何单一供应商；所有常见供应商与自定义兼容端点都能在面板里图形化配置、一键测试连通性。 |
| **单插件调用统计面板** | 24h / 7d / 30d / 全部 区间切换，调用趋势图、按模型与项目分布，以及基于本地价格的费用估算。 |
| **真正只读模式 + 写任务双层护栏** | 只读审查零 shell 风险；写任务通过 `allowed_files` 白名单与 Git 事后回滚双重防范围漂移。 |
| **毫秒级增量代码地图** | 零 LLM 消耗、遵循 `.gitignore`，快速定位文件与导出符号；停止 Antigravity 时同步中止 Pi，防止后台偷跑继续消耗额度。 |

---

## 日常使用与安全边界

- **默认生效**：直接提需求即可，不用喊口令或手动指定员工。
- **写入拦截三态**：Antigravity 亲自改代码时的拦截策略可在面板一键切换：
  - `询问`：每次写入弹窗确认；
  - `严格`：禁止 Antigravity 直接改代码，一律派给 Pi 员工；
  - `放行`：不拦截 Antigravity 的写入。
- **安全边界说明（透明诚实）**：
  - `read_only` 模式只挂载 `read` / `grep` / `find` / `ls` 四个只读工具，**完全不挂载 shell**。
  - 写任务需要跑测试与构建命令，因此会挂载 shell；此时 `allowed_files` 事前拦截 + Git 快照事后回滚定位为**防范围漂移的工程护栏**，而不是 OS 容器级沙箱。

---

## 本地开发与开源协议

```bash
npm run check      # 语法检查 + UI 产物一致性校验 + 自动化测试
npm run build:ui   # 重新构建图形化面板产物
npm test           # 仅运行自动化测试
```

精简目录结构：

```text
plugins/pig-ravity/   # 插件本体：清单、规则、Hook、MCP Server、面板源码与测试
install.ps1 / install.sh  # 跨平台安装脚本
scripts/              # 语法检查、UI 产物校验与配置合并脚本
templates/            # 可选计划模板
```

更多信息：

- [CONTRIBUTING.md](CONTRIBUTING.md) — 贡献指南与本地开发流程
- [CHANGELOG.md](CHANGELOG.md) — 版本更新记录
- [LICENSE](LICENSE) — MIT 开源协议
