# 后台命令列表只显示「命令」，看不到程序名

- 日期 / 状态：2026-12-21 · 本地验证通过
- 范围 / 检索词：commandLabel、commandTitle、reply-commands、Codex、Shell、长环境设置、命令名称
- 历史参考：[命令与子 Agent 分组](2026-12-21-command-agent-groups.md)已按类型分组和隐藏命令参数，测试只使用短前缀。[Codex 活动识别](2026-12-21-codex-background-tasks.md)的同轮进程归属规则继续适用。

## 现象与根因

一轮 13 条后台命令中，12 条的实际程序名位于第 180 个字符以后。页面先把命令截成 180 个字符再跳过环境设置，导致只剩通用标题。执行机也会把独立命令摘要截到 240 个字符。部分运行快照只有编号，先于启动回执出现时，后到的名称未补给已登记的进程。

## 处置与边界

[共享命名逻辑](../../../conversation-state.js)在有界输入内辨认程序及常用操作，跳过目录切换、环境设置与循环前缀。只作文本识别，不解释执行脚本或读取输出。[Codex 历史](../../../engines/codex/activities.js)和[实时观察](../../../engines/codex/rollout.js)在保留原有摘要长度的同时提取可选的 commandTitle。仅按本轮已匹配回执更新仍在运行的进程。禁止读工具输出时仍只返回标识、类型和状态。

[列表](../../../chat-insights.js)兼容旧记录，优先用明确的描述。尚未取得指令或旧数据已截断时，能取得进程编号就先展示编号。识别范围以最前面 4096 个字符为限，复杂脚本不保证能提取操作。窄屏大字时把耗时与状态放在下一行。回退本次改动可恢复原展示，无需迁移历史或重跑命令。

## 回归与防复发

[命名测试](../../../tests/reply-tasks.test.js)、[历史读取](../../../tests/codex-history-incremental.test.js)和[浏览器测试](../../../tests/chat-progress.test.js)先复现标题缺失、长前缀截断、无名进程和窄屏过度省略。[实时测试](../../../tests/codex.test.js)补测先收到进程快照、后收到回执。[权限测试](../../../tests/permission-policy.test.js)检查受限读取不带命令名称。用同一轮的 13 条命令字段在隔离页面回放，13 条都能显示程序或操作。检查手帐桌面及玻璃 320px、150% 字号。未重跑原命令，未使用实体手机。

配置 Playwright 和 Chrome 后运行 `node --test --test-concurrency=2 tests/chat*.test.js tests/{reply-tasks,codex,codex-native,codex-history-incremental,session-history,session-history-recovery,claude-relay-message,panel-theme,panel-language,split-workspace,session-library,permission-policy,remote-cli}.test.js`，261 项通过，无跳过。`npm run test:package` 和 `git diff --check` 通过。
