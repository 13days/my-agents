# Claude Code 仍在执行时显示 Bash 已完成、未收到文字回复

- 2026-12-24 · 本地复现和回归验证。
- 检索词包括 Claude Code、paintChatTiming、startChatHistoryFollow、claudeActivity、tool_result、api-request。
- [工具进度](2026-12-18-chat-progress.md)处理托管事件流。[历史接续](2026-12-18-chat-replay-followup.md)处理回放边界和工具回执。[压缩进度](2026-12-20-claude-compaction-progress.md)处理显式摘要信号。工具执行和模型请求交替出现的外部会话仍缺少整轮进度。

## 现象与根因

只读核对原生记录，在第 38 次工具调用返回时，模型仍在请求，后续还有更多工具和最终答复。面板当时没有托管该任务。历史页把最后一次工具消息的时间当成回复时间，已用时间停止增加，工具回执旁显示未收到文字回复。外部代理状态仅显示在输入区，正文看起来像已结束。

## 处置与边界

1. [历史解析](../../../server.js)只给最新消息附加本轮的阶段和时间。跟踪用户发出消息、请求模型、启动工具、收到结果和整轮结束。忽略旁支，明确结束后不因迟到的请求事件重开。阶段信息不包含脚本、工具输出或原始请求。
2. 参考 Orca 的 NativeChatWorkingStatus、native-chat-turn-status 和 native-chat-tool-run-label。[对话页](../../../index.html)及[回复组件](../../../chat-insights.js)共用计时、累计命令或工具数、最近工具说明和动态状态。使用可读的 description 或工具名，原始参数留在展开的详情里。时间和状态独立于正文。托管任务沿用现有计时器和活动轮，插话交接、等待授权、压缩和重连保留专门状态。
3. 外部会话沿用状态轮询和历史跟随。为跨越模型请求间的工具执行间隔，最近的非终态事件可支撑至多 12 秒的显示。没有执行信号时停止动画，单纯缺少结果的记录不再宣称整轮结束。该时间不控制执行、投递、重试或会话归属。没有新增轮询、进程探测和停止权限。
4. 同一轮新增工具时保留已打开的工具列表，按相同工具 ID 恢复已展开的调用。终态恢复原有历史展示。回退本次提交即可恢复原展示，无需改写会话。

## 回归与防复发

修前[浏览器测试](../../../tests/chat-progress.test.js)复现 38 条调用时的错误结束提示、托管任务无计时摘要，[历史读取测试](../../../tests/history-worker.test.js)复现进度信息丢失。复测发现历史更新收起列表、迟到请求重新点亮已完成的回复，已分别补测。长列表重绘期间曾读到空的 innerText，改为滚动到该行后同时验证 DOM 和可见文字。

使用原始事件的先后关系和脱敏后的本地数据回放，核对 38 条命令、思考指示、时间递增、展开详情、结束时撤去动画。浏览器覆盖插话、并行、权限、重试、压缩、窄屏、减弱动画和多主题。未重发原消息，未调用付费模型，未在实体手机上验证。

```sh
node --test --test-concurrency=2 tests/{chat-actions,chat-insights,chat-window,chat-delivery,chat-stop,chat-model-picker,chat-stream,chat-history-follow,chat-navigation-cache,chat-timeline,session-history,session-history-recovery,session-task-status,history-worker,claude-native-session,claude-cli,conversation-state,reply-tasks,remote-cli,panel-theme,panel-language,split-workspace,frontend-engines,permission-policy,session-replay}.test.js
node --test --test-concurrency=1 tests/{chat-progress,history-worker,session-history,session-history-recovery,panel-language,permission-policy}.test.js
npm run test:package
git diff --check
```

两组回归分别为 252 项和 58 项，去重后 290 项通过，无跳过。打包与差异检查通过。原会话在核对时已收到后续提问，首次检查按最后一轮取值未命中，改按原提问时间定位后，确认截图对应轮次有 140 次工具调用和最终文字回复。

## 2026-12-31 · 后台命令行首帧读到空文字

[Mac 链接验收](2026-12-31-macos-web-buttons.md)期间，两次并发全量测试在 `browser: live progress survives text and parallel tools` 的后台命令摘要读到空串。单独复测原用例 10 次及整个测试文件 53 项均通过。用同版 Chromium 在动画帧内替换内容相同的消息节点，6 次均在首帧读到正确的 DOM 文字和空的 `innerText`，下一帧读到完整文字。与[底栏回归](2026-12-24-claude-reply-footer.md)相同，之前只保护了长列表和答复，遗漏了这条并行后台命令。

[浏览器用例](../../../tests/chat-progress.test.js)立即校验 DOM 包含原命令和后台执行状态，再复用 `visibleText` 校验实际显示的相同内容。没有延长等待时限或调整产品逻辑。单独回退这一处测试会恢复对首帧时机的依赖。
