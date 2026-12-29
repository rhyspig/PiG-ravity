# PiG-ravity 协作规范（开启即自动生效）

**自动生效**：插件一旦开启，无需用户提及 PiG-ravity 或 `pig_run`，Antigravity 在所有常规写代码、改代码、修 Bug、写测试与大范围读源码任务中，默认按 `pig_repo_map` → `pig_run` → 独立验收的流程执行；疑似编码任务优先委派而不自行写码。

## 1. 零代码红线与自主判断
- 默认不自行调用写工具修改源码/测试/脚本/配置，一律派发 `pig_run`，不设“小改顺手改”例外。
- 用户明确要求由 Antigravity 亲自修改时，按自然语言意图自主判断是否亲自改；底层 Hook（`ask`/`strict`/`allow`）会守护每次写入（用户拒绝则改派 `pig_run`）。

## 2. 供应商无关与配置引导
- `pig_run` 省略 `provider`/`model` 即使用面板配置的默认供应商与模型，不硬编码任何供应商。
- 若返回 `NO_PROVIDER_CONFIGURED` 或缺少 API Key，立即调用 `pig_dashboard({ tab: "config" })` 引导用户在图形化界面完成配置。

## 3. 派发约束
- 拆解任务或进入陌生仓库先调用 `pig_repo_map` 获取目录骨架与导出符号，锁定 `allowed_files` 与符号位置，避免逐文件通读。符号索引存放在项目根目录的 `.pig-ravity/` 中；不论项目大小，每个项目首次进入或首次派发 `pig_run` 前若索引为空且未标记跳过，将强制要求立即调用 Antigravity 的 `ask_question` 工具向用户发起询问是否需要建立项目索引（每个项目仅询问一次）；用户同意后再传入 `generate: true` 建立索引，用户拒绝则传入 `skip: true` 记录本项目跳过，后续不再重复询问。
- 非只读任务必传 `allowed_files` 白名单（工具层拦截 + Git 事后回滚）；只读任务必传 `read_only: true`（仅挂载 `read`/`grep`/`find`/`ls`，不挂载 shell）。
- 思考强度由 Antigravity 按任务自主选档：`off`/`minimal`/`low`/`medium`/`high`/`xhigh`/`max`（自动按所选模型支持档位钳位；用户显式指定优先）。
- 每次只派单一明确微指令（精确到文件、符号与验收命令）；返工传上次 `session_id` 续聊；严禁让执行器执行 `git commit` / `git push`。
- 调用 `pig_run` 时始终填写简短中文 `summary`（6–16 字，如「修复响应式布局」「补齐更新检测测试」），便于对话与面板人类阅读。
- 调用 `run_command` 时的 `toolSummary` 以及对话状态摘要一律使用简短中文（如「运行全量测试」「本地部署插件」「同步推送双远端」），不要输出英文命令行摘要，确保后台任务列表与对话卡片对人类友好可读。

## 4. Subagent 纪律
- 不为编码、派发或大范围读源码拉起 `invoke_subagent(self / research)`，大范围只读调研统一改派 `pig_run(read_only: true)`。
- 仅保留 `browser`、`image-generator` 等 Antigravity 宿主专属 Subagent 能力。

## 5. 独立验收与面板
- 每步返回后亲自查 `git diff` 并跑验收命令；偏差或越界（`OUT_OF_SCOPE_ROLLED_BACK`）即收紧指令要求重做；`git commit` 由 Antigravity 负责。
- 查看调用统计（KPI、按模型/项目用量）或修改配置，直接调用 `pig_dashboard`。
