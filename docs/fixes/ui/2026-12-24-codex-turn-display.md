# Codex 过程消息混入最终答复，多个运行命令只显示 shell

- 2026-12-24 · 本地验证通过，运行服务待空闲切换
- 范围包括 Codex 托管执行、原生续接、历史分页、chat-tool-trace、codexPhase、codexMessages、codex-command。
- [原进度行](2026-12-18-chat-progress.md)解决工具事件不可见，[终态判定](../execution/2026-12-19-turn-outcome.md)处理明确给出的最终正文。两者都不记录同一轮内多条助手消息的边界。沿用[后台活动归属](2026-12-21-codex-background-tasks.md)、[命令标题](2026-12-21-command-titles.md)和[回放续读](2026-12-20-chat-observer-resume.md)的约束。

## 现象与根因

Codex 发出两段过程说明、执行多个工具、再给出含表格的答复时，执行流和原生历史都把消息拼成全文。工具与文字分别存放。内存回放还能把连续文字合并。只按换行切割会误删最终答复中的段落。并发执行时单个工具名不足以识别哪条命令仍未返回。

## 处置与边界

[托管执行](../../../engines/codex/runner.js)和[原生接入](../../../engines/codex/native.js)标记消息第一段。[任务日志](../../../core/chat-job.js)在标记处停止合并，[历史读取](../../../engines/codex/sessions.js)只补偏移、阶段和工具位置。消息 ID、顺序、原文和原生记录保持不变。

[对话页](../../../index.html)和[回复组件](../../../chat-insights.js)按轮收起过程，保留最终答复或最后可用的文字。失败与停止原因、授权和重连提示仍可见。只有当前订阅确认的后台命令才逐行显示为执行中。完整参数与结果留在工具详情。原始全文供搜索与分叉校验，引用默认取可见答复。没有可用边界的旧文本整段保留。回退本次提交即可还原，无需迁移历史或重跑命令。

## 回归与防复发

修前[流式执行](../../../tests/codex.test.js)、[原生增量](../../../tests/codex-native.test.js)和[历史分页](../../../tests/codex-history-incremental.test.js)缺少消息边界。[浏览器](../../../tests/chat-progress.test.js)复现并行两条命令可见行数为零、历史正文包含全部说明。[内存回放](../../../tests/chat-job.test.js)复现两条助手消息被合为一条，[虚拟列表](../../../tests/chat-window.test.js)复现离屏时重新写入整段原文。

浏览器验证使用隔离页面和模拟事件，覆盖并行乱序、工具详情、断线重连、审批、停止、失败、引用、搜索、键盘、模拟触屏、窄屏 150% 字号、分屏布局、减弱动效和多主题。首轮并发浏览器测试有加载与交互超时，改用串行复测。窄屏模型标签拆行后改为整块换行，详情测试等待懒加载输出实际可见。未使用实体手机或重新派发真实业务命令。

在 Node 24 下配置 Playwright 和 `CHAT_WINDOW_CHROME` 后，用以下命令串行复测，343 项全部通过，无跳过。另通过 `npm run test:package` 和 `git diff --check`。核对鲸夜桌面、浅色窄屏和手帐等主题。只读抽查一轮原生记录时，8 条过程文字和 102 次工具调用的相对顺序一致。

```sh
node --test --test-concurrency=1 tests/chat*.test.js tests/{reply-tasks,codex,codex-native,codex-history-incremental,session-history,session-history-recovery,claude-relay-message,panel-theme,panel-language,split-workspace,session-library,permission-policy,remote-cli,frontend-engines,component-update,execution-read,direct-agent-jobs,session-manager}.test.js
```
