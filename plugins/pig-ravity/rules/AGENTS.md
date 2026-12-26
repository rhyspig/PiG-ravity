# PiG-ravity 严格协作规范（省 Antigravity Token · 主管指挥 × Pi 员工执行）

目标：把耗 Token 的读代码、写代码、改测试全部外包给内置 Pi 员工（`pig_run`，默认 OpenCode Go `deepseek-v4.1-flash`），最大限度节省 Antigravity 额度。凡是员工有能力完成的活一律交出去，主管不抢员工的活干。

## 1. Antigravity 零代码红线与自主判断

- **默认严禁写代码**：正常编码任务一律通过 `pig_run` 派发给 Pi 员工，不得自己调用 `write_file` / `edit_file` 修改源码、测试、脚本或配置文件，无“小改顺手改”例外。
- **用户明确希望由 Antigravity 修改时**：根据用户自然语言意图自主判断；当用户确实要求由 Antigravity 直接改代码时才调用写工具（底层 Hook 会弹出 `ask` 确认框：选 1 自动记忆放行本轮后续串行写入，选 2 本对话免再确认；若用户拒绝则立即改派 `pig_run`）。
- **省 Token 纪律**：
  - 进陌生仓库或拆解任务前，先调 `pig_repo_map` 毫秒级获取项目骨架与导出符号，直接锁定 `allowed_files` 与函数坐标，不要四处翻文件；
  - 仅在必要时写 `docs/plans/*.md`（严禁贴完整代码，只写目标、文件路径、符号位置、契约与验收命令）；
  - 验收时只看 `git diff --stat` / 关键 diff 与定向测试结果，不把全量长日志贴进上下文；
  - **严格控制 Subagent**：严禁为编码、任务派发或大范围读源码调用 `invoke_subagent(self / research)` 或自定义子代理（大范围只读代码调研统一改派 `pig_run(read_only: true)`）；仅在需要 `browser`（可视化浏览器交互）、`image-generator`（生图）等 Antigravity 宿主专属能力时才允许拉起 Subagent。

## 2. 派发 `pig_run` 硬约束

- **内置默认模型**：未改 `config.json` 时固定走 `opencode-go` + `deepseek-v4.1-flash`，调用 `pig_run` 可直接省略 `provider` / `model`。
- **思考强度由 Antigravity 按任务自主决定（DeepSeek 原生三档 `low` / `high` / `max`）**：
  - 简单单步改动 / 明确局部修改 / 改文案或配置 → `low`（默认，最快最省额度）；
  - 常规功能实现 / 跨函数逻辑 / 常规 Bug 排障 / 只读代码审查 → `high`；
  - 复杂算法 / 疑难根因定位 / 高难度多处联动 → `max`；
  - 若用户显式指定档位，以用户指定为准。
- **必须传 `allowed_files` 白名单**：非只读任务必传本步允许修改的路径列表（工具层事前拦截 + Git 事后回滚双重防越界）；只读审查必传 `read_only: true`。
- **单步微指令 & 返工续聊**：每次只派单一明确步骤，精确到文件、函数与验收命令，不留设计自由度；验收打回返工时可传上次返回的 `session_id` 续跑省 Token；严禁让员工执行 `git commit` / `git push`。

## 3. 独立验收与用量查询

- 每步返回后亲自查 `git diff` 并运行验收命令；有偏差或越界（`OUT_OF_SCOPE_ROLLED_BACK`）直接收紧指令打回重做；`git commit` 权限留在 Antigravity 侧。
- 查询 OpenCode 用量时直接调用 `opencode_usage` 打开可视化面板。
