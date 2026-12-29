<p align="center"><img src="assets/banner.png" alt="PiG-ravity" width="100%" /></p>

<p align="center">
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-blue.svg?style=flat-square" alt="License MIT" /></a>
  <img src="https://img.shields.io/badge/node-%3E%3D%2018-3c873a.svg?style=flat-square" alt="Node >= 18" />
  <img src="https://img.shields.io/badge/Pi%20Providers-43%2B-6d8cff.svg?style=flat-square" alt="Pi Providers 43+" />
  <img src="https://img.shields.io/badge/platform-Windows%20%7C%20macOS%20%7C%20Linux-lightgrey.svg?style=flat-square" alt="Platform Windows | macOS | Linux" />
</p>

<p align="center">Antigravity 负责架构规划与代码验收，将读代码、写代码与测试等执行步骤委派给内置 Pi 执行器；插件开启后按规则文件约定自动生效，无需在每次对话中手动指定。</p>

<p align="center">
  <a href="#快速安装">快速安装</a> ·
  <a href="#3-步完成图形化配置">图形化配置</a> ·
  <a href="#核心能力一览">核心能力</a> ·
  <a href="#日常使用与安全边界">安全边界</a> ·
  <a href="#本地开发与开源协议">本地开发</a>
</p>

---

## 快速安装

前置条件：`git` 与 `Node.js >= 18`。

### 方式一：通过提示词自动安装（推荐）

将下面整段提示词发送给 Antigravity：

```text
请帮我在这台电脑上部署 PiG-ravity（Antigravity 的 Pi 协作插件），仓库地址：https://github.com/rhyspig/PiG-ravity.git

请按顺序完成：
1. 检查本机是否已安装 git 与 Node.js >= 18；如有缺失，先告诉我如何安装。
2. 若本地还没有仓库，请克隆到合适的目录；若已存在，请执行 git pull 更新到最新代码。
3. 根据操作系统运行安装脚本：
   - Windows：powershell -ExecutionPolicy Bypass -File .\install.ps1
   - macOS / Linux：chmod +x ./install.sh && ./install.sh
4. 安装完成后汇报部署结果（插件安装路径、依赖是否安装成功、有无报错）。
5. 提醒我打开 Antigravity 左侧栏或副栏「+」菜单中的「PiG-ravity」面板，切到「配置」页完成供应商、API Key、默认模型与思考强度设置。
```

<details>
<summary>方式二：手动终端安装（Windows / macOS / Linux）</summary>

**Windows（PowerShell）**

```powershell
git clone https://github.com/rhyspig/PiG-ravity.git
cd PiG-ravity
powershell -ExecutionPolicy Bypass -File .\install.ps1
# 仅预览安装步骤，不修改任何文件：
powershell -ExecutionPolicy Bypass -File .\install.ps1 -DryRun
```

**macOS / Linux**

```bash
git clone https://github.com/rhyspig/PiG-ravity.git
cd PiG-ravity
chmod +x ./install.sh
./install.sh
# 仅预览安装步骤，不修改任何文件：
# ./install.sh --dry-run
```

</details>

<details>
<summary>升级与卸载</summary>

- **升级**：拉取最新代码后重新执行上面的安装命令即可。安装脚本会深度合并配置，保留已有的 `config.json` 与 `state/credentials.json`。插件同时以 GitHub 仓库为唯一更新源内置更新检测（`autoUpdate` 默认开启），可在面板手动触发或由后台周期性自动完成更新，并保留用户配置与凭据。
- **卸载**：
  - Windows：`.\install.ps1 -Uninstall`
  - macOS / Linux：`./install.sh --uninstall`

</details>

---

## 3 步完成图形化配置

1. 打开 Antigravity 左侧栏或副栏 `+` 菜单中的 **PiG-ravity** 面板。
2. 切到 **「配置」** 页，从 43+ Pi-AI 内置供应商（DeepSeek、Anthropic、OpenAI、Google、OpenRouter、Z.AI、Qwen、MiniMax、Kimi、OpenCode 等）中选择，或点击 `+` 添加自定义的 OpenAI / Anthropic / Google 兼容端点，填入 API Key 后点击 **「测试」** 验证连通。
3. 点击选择默认模型与思考强度，保存后生效。

> [!NOTE]
> - API Key 独立存储在 `~/.gemini/config/plugins/pig-ravity/state/credentials.json`（不会写入 `config.json`），同时也会自动读取系统环境变量。
> - 各项目的运行数据（代码地图缓存、调用账本、Worker 报告、会话与锁文件）存放在项目根目录的 `.pig-ravity/` 中，插件会自动将该目录写入本地 `.git/info/exclude`，不污染仓库的 Git 状态，也不会修改 `.gitignore`。
> - 支持在面板「配置」页通过 **导出 / 导入** 分享包含模型、思考强度、步数超时、自动更新与写入拦截的配置档案（自动剥离 API Key 与认证头，参考 `templates/model-config.json`）。

---

## 核心能力一览

| 能力 | 功能说明 |
| :--- | :--- |
| **主从协作调度** | Antigravity 负责拆解、规划与验收，读代码、写代码与测试步骤通过 `pig_run` 委派给内置 Pi 执行器；`rules/AGENTS.md` 约定协作流程，写入拦截 Hook 提供 `ask` / `strict` / `allow` 三档策略。 |
| **多供应商模型适配** | 支持 43+ Pi-AI 内置供应商，并可添加自定义 OpenAI / Anthropic / Google 兼容端点；默认供应商与模型在面板中配置，不绑定任何单一供应商。 |
| **本地调用统计与可视化** | 按 24h / 7d / 30d / 全部区间展示调用次数、Token 用量、成功率、按模型与项目分布，以及基于本地价格的费用估算；数据仅保存在本地。 |
| **作用域隔离与只读保护** | `read_only` 模式仅挂载 `read` / `grep` / `find` / `ls` 四个只读工具，不挂载 shell；写任务通过 `allowed_files` 白名单事前拦截配合 Git 快照事后回滚，限制修改范围。 |
| **增量符号索引（Repo Map）** | 按 `mtime` 增量解析多语言导出符号与目录结构，遵循 `.gitignore`，不调用大模型；索引数据存放在项目根目录的 `.pig-ravity/`。索引为空且未标记跳过时返回 `status=EMPTY`；不论项目大小，每个项目首次进入或首次派发 `pig_run` 前都会强制要求通过 `ask_question` 询问用户是否建立索引（每个项目仅询问一次），用户同意则传入 `generate: true` 建立索引，拒绝则传入 `skip: true` 记录本项目跳过。 |
| **GitHub 自动更新** | 以 GitHub 仓库作为唯一更新源，支持后台周期性检测并自动更新，也可在面板中手动触发；更新过程保留用户已有配置与凭据。 |

---

## 日常使用与安全边界

- **默认生效**：插件开启后即按 `rules/AGENTS.md` 约定自动生效，无需额外指定。
- **写入拦截三态**：Antigravity 直接改代码时的拦截策略可在面板中切换：

| 策略 | 行为 |
| :--- | :--- |
| `询问` | 每次写入弹窗确认 |
| `严格` | 禁止 Antigravity 直接改代码，统一委派给 Pi 执行器 |
| `放行` | 不拦截 Antigravity 的写入 |

- **安全边界说明**：
  - `read_only` 模式只挂载 `read` / `grep` / `find` / `ls` 四个只读工具，**完全不挂载 shell**。
  - 写任务需要运行测试与构建命令，因此会挂载 shell；此时 `allowed_files` 事前拦截与 Git 快照事后回滚定位为限制修改范围的工程约束，而非操作系统容器级沙箱。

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
assets/               # README 头图资源
install.ps1 / install.sh  # 跨平台安装脚本
scripts/              # 语法检查、UI 产物校验与配置合并脚本
templates/            # 可选计划模板
```

更多信息：

- [CONTRIBUTING.md](CONTRIBUTING.md) — 贡献指南与本地开发流程
- [CHANGELOG.md](CHANGELOG.md) — 版本更新记录
- [LICENSE](LICENSE) — MIT 开源协议
