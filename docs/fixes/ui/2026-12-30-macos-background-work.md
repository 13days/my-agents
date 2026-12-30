# Mac 后台监控在聊天中不可见，主回复结束后无法继续提问

- 2026-12-30 · Mac 1.8.3 本机和隔离节点验证。
- 检索词包括 backgroundOnly、Monitor、background_task、replyTasks、joinRunning 和 canSubmit。
- [侧栏闪电](2026-12-30-macos-session-indicator.md)只解决了是否有后台任务。[网页分组](2026-12-21-command-agent-groups.md)、[启动回执](2026-12-18-subtask-progress.md)和[接续历史](2026-12-20-chat-observer-resume.md)已经区分启动、运行和完成，但 Mac 没有复用这些信号。

## 现象与根因

1.8.2 中侧栏有闪电，主聊天区只显示已结束的答复。Mac 丢弃了历史消息的任务、会话监控及实时通知，且把可停止的前台消息作为允许新输入的条件。主回复完成后已没有可停止的消息，但执行机可能仍有接收新问题的连接。另有原生轮询通知只有 event，没有 status，之前无法看到最新回报。

## 处置与边界

- [执行机状态](../../../server.js)向面板主人提供当前任务标识和可选的接续任务代次。没有命令或输出。原终端、旧节点、断线、无法确认代次时保留只读。发送沿用 [joinRunning](../../../core/session-manager.js)，按实际机器、会话、任务、新输入标识接续，过期代次拒绝投递。未新增停止能力，未修改原生提示词。
- [任务记录](../../../macos/Sources/MyAgents/ReplyWork.swift)将后台回报关联回启动它的回复。仅接收有结构化来源和任务标识的[监控事件](../../../conversation-state.js)。标题优先使用说明或安全命令名，脚本只在详情中展示。超期仍未确认结果的监控不会被误报为已完成。未确认的历史启动回执不会点亮实时运行状态。
- [回复与输入区](../../../macos/Sources/MyAgents/ReplyWorkViews.swift)分组展示监控、后台命令、子 Agent。已结束并能关联到工具的命令在原工具详情查看，其余状态保留在回复下方。启动回复已滚出视野时仍可在输入框上方查看活动任务。回退客户端或服务端可恢复旧行为，无需改动对话。

## 回归与防复发

修前原生测试无法发送，三节点缺少接续目标，事件回报也未被记录。首次输入回环测试缺少完成后读取历史的模拟路径，补上后验证仅一条新消息、失败隔离和不发送新模型配置。见[客户端测试](../../../macos/Tests/ClientChecks.swift)、[窗口测试](../../../macos/Tests/WindowChecks.swift)、[集群测试](../../../tests/cluster-server.test.js)和[监控测试](../../../tests/reply-tasks.test.js)。

隔离面板、本机 Claude Code、回环模拟模型及 Mac 请求链路联调。启动后台命令和监控，发送一次新提问，确认原任务代次不变、前台回复和后台进程都完成、两份答复及代理归属可见。未向用户会话提交测试内容。历史只读回放中，监控 3 项含 2 项过预计期限和 1 项完成，另有 6 条命令未确认。另一条回复 1 个监控和 3 条已完成命令各自归位。

运行 `./macos/test.sh --window`、`./macos/test.sh --engines`，启用浏览器执行 `node --test tests/*.test.js`。另见[历史底栏焦点与滚动](2026-12-29-macos-trackpad.md)和[Claude 原生答复边界](2026-12-28-macos-turn-layout.md)。
