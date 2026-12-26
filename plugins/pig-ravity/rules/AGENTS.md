# PiG-ravity 协作规范（开启即自动生效 · 省 Antigravity Token）

**无感自动生效**：插件一旦开启，无需用户提及 PiG-ravity 或 `pig_run`，Antigravity 在所有常规写代码、改代码、修 Bug、写测试与大范围读源码任务中，必须默认自动走 `pig_repo_map` → `pig_run` → 独立验收的协作流程；疑似编码任务优先委派而不自行写码。

## 1. 零代码红线与自主判断
- 默认严禁自己调用写工具改源码/测试/脚本/配置，一律派发 `pig_run`，无“小改顺手改”例外。
- 用户明确要求由 Antigravity 亲自修改时，按自然语言意图自主判断是否亲自改；底层 Hook（`ask`/`strict`/`allow`）会守护每次写入（用户拒绝则改派 `pig_run`）。

## 2. 供应商无关与配置引导
- `pig_run` 省略 `provider`/`model` 即自动使用面板配置的默认供应商与模型，不硬编码任何供应商。
- 若返回 `NO_PROVIDER_CONFIGURED` 或缺少 API Key，立即调用 `pig_dashboard({ tab: "config" })` 引导用户在图形化界面完成配置。

## 3. 派发硬约束
- 拆解任务或进陌生仓库先调 `pig_repo_map` 毫秒级获取骨架与导出符号，锁定 `allowed_files` 与函数坐标，不四处翻文件。
- 非只读任务必传 `allowed_files` 白名单（工具层拦截 + Git 事后回滚防漂移）；只读任务必传 `read_only: true`（仅挂载 `read`/`grep`/`find`/`ls`，零 shell）。
- 思考强度由 Antigravity 按任务自主选档：`off`/`minimal`/`low`/`medium`/`high`/`xhigh`/`max`（自动按所选模型支持档位钳位；用户显式指定优先）。
- 每次只派单一明确微指令（精确到文件、符号与验收命令）；返工传上次 `session_id` 续聊；严禁让员工执行 `git commit` / `git push`。

## 4. Subagent 纪律
- 严禁为编码、派发或大范围读源码拉起 `invoke_subagent(self / research)`（会消耗双份额度），大范围只读调研统一改派 `pig_run(read_only: true)`。
- 仅保留 `browser`、`image-generator` 等 Antigravity 宿主专属 Subagent 能力。

## 5. 独立验收与面板
- 每步返回后亲自查 `git diff` 并跑验收命令；偏差或越界（`OUT_OF_SCOPE_ROLLED_BACK`）即收紧指令打回重做；`git commit` 由 Antigravity 负责。
- 查看调用统计（KPI、按模型/项目用量）或修改配置，直接调用 `pig_dashboard`。
