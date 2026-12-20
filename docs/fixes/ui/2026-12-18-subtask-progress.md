# 后台任务执行中被启动回执覆盖，子任务折叠行只显示已启动

- 日期 / 状态：2026-12-18 · 本地验证通过
- 范围 / 检索词：replyTasks、background_task、taskReceipt、子任务、已启动
- 历史参考：[主回复进度](2026-12-18-chat-progress.md)处理正文与工具进度。本次涉及主回复结束后子任务的独立状态。Codex 缺少原始事件的情况见[后台命令和子 Agent](2026-12-21-codex-background-tasks.md)。

## 现象与根因

执行节点先上报后台任务运行事件，随后同一任务的工具启动回执将状态降为已启动。同一回复有失败项时，折叠摘要还会优先显示失败，遮住其他任务的活动。已通过事件顺序和执行机进程核对。

## 处置与边界

[状态归并](../../../conversation-state.js)保留同一任务的运行证据，终态优先。仅在[当前订阅](../../../index.html)中展示[动态任务摘要](../../../chat-insights.js)。纯启动回执、断线、历史记录均不推断仍在执行。依赖引擎上报，不能检测未上报的进程退出。无新增接口或操作权限，回退本次提交即可关闭。

## 回归与防复发

修复前[归并与交互测试](../../../tests/reply-tasks.test.js)复现状态回退和缺失任务名。[完整页面事件测试](../../../tests/chat-progress.test.js)覆盖主回复先结束、多个并行任务、失败与完成回执。运行 `node --test tests/{chat-insights,chat-delivery,chat-progress,reply-tasks,chat-stream,session-history,claude-relay-message}.test.js`，启用 Playwright 和 CHAT_WINDOW_CHROME，62 项通过。未在生产环境主动启动测试任务。
