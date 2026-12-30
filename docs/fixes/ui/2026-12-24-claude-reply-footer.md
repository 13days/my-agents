# Claude Code 完成时间和操作留在正文上方，底部缺少单轮用量

- 2026-12-24 · 本地验证。
- 检索词包括 Claude Code、claudeUsage、ca-reply-actions、paintChatTiming、cache_creation_input_tokens。
- [Codex 完成时间](2026-12-24-codex-reply-time.md)和[每轮用量](2026-12-24-codex-reply-usage.md)只覆盖 Codex。[Claude Code 运行中进度](2026-12-24-claude-live-progress.md)区分了单条工具结束和整轮结束，未处理结束后的底栏。

## 现象与根因

阅读长回复时，Claude Code 的时间、耗时与操作需要滚回开头才能看到。底栏由 Codex 专有的工具折叠逻辑创建，Claude Code 的历史记录和完成事件也缺少按回复汇总的用量。核对原生记录发现，同一响应的思考和正文各有一份相同的累计用量，直接相加会重复计数。

## 处置与边界

1. [对话页](../../../index.html)和[消息操作](../../../chat-actions.js)共用底栏。运行中隐藏底栏，完成时移动已有标签，回放时直接放在正文和[任务卡片](../../../chat-insights.js)下方。保留原有进度和 Codex 折叠逻辑。用户消息仍显示发送时间。
2. [托管执行](../../../engines/claude/session.js)、[原生终端](../../../core/claude-native-session.js)和[历史读取](../../../server.js)共用[单轮汇总](../../../engines/claude/turn-usage.js)。按主会话响应 ID 去重，缺少时用请求 ID，同一响应取各累计计数最大值。工具回执不切轮。原生终端合并输入时只给可确定归属的主回复附加用量。忽略子任务独立流和合成消息。
3. 输入已含缓存读取和写入。沿用[工作报告计价](../../../core/model-pricing.js)逐次计算，补充 DeepSeek Flash 已知版本别名，保留实际模型名。缺少计数或单价时省略相应合计，不把 CLI 累计费用当作本轮费用。估算仅供参考。可选字段见[远程手册](../../remote-cli.md)。
4. 只增加展示和只读统计，不改原始会话、执行权、授权范围或投递流程。回退本次提交即可恢复原布局，无需迁移数据。

## 回归与防复发

修前五项用例复现底栏和单轮统计缺失。首次接入后后台命令卡片出现在运行提示之前，改为先插入运行提示，再排任务卡片和底栏。移动端测试对旧消息先滚入视口再核对文字，避免把浏览器跳过绘制误判为缺少数据。

[浏览器](../../../tests/chat-progress.test.js)验证实时完成、历史分页与重绘、后台补充、引用、语言切换和窄屏换行。[托管流](../../../tests/chat-stream.test.js)、[原生终端](../../../tests/claude-native-session.test.js)及[历史读取](../../../tests/history-worker.test.js)验证重复块、缓存写入、多模型、未知单价和轮次隔离。

```sh
node --test tests/chat-progress.test.js
node --test --test-concurrency=2 tests/{chat-search,chat-drafts,chat-actions,chat-insights,chat-window,chat-delivery,chat-stop,chat-model-picker,chat-stream,chat-history-follow,chat-navigation-cache,chat-timeline,session-history,session-history-recovery,session-task-status,history-worker,claude-native-session,claude-cli,claude-stats,work-report,conversation-state,reply-tasks,remote-cli,panel-theme,panel-language,split-workspace,frontend-engines,permission-policy,session-replay}.test.js
npm run test:package
git diff --check
```

2026-12-24 本地验证通过。启用 Playwright 和 Chromium 后，两组分别通过 39 项和 271 项，无跳过。打包和差异检查通过。使用本机原生会话只读回放，核对单轮用量、展开明细、键盘操作、桌面和手机宽度的排版。触摸操作通过浏览器模拟，未在实体手机上测试，未额外发起付费模型请求。

## 后续处置

- 2026-12-24 · 全量回归发现 `createClaudeTurnUsage is not defined`。原生历史有两套独立的 VM 测试，之前只给分页测试提供了单轮统计依赖。[IM 历史测试](../../../tests/claude-relay-message.test.js)现在也加载同一模块。重跑 `node --test tests/{claude-relay-message,session-history}.test.js`，5 项通过，未改生产逻辑或断言。

## 2026-12-30 · 完成回复的移动端底栏偶发读到空串

[macOS 运行器](https://github.com/13days/my-agents/actions/runs/52754288449/job/163278774100)已确认底栏数量、位置和时间，随后读取 `innerText` 却返回空串。检索移动端绘制、`content-visibility` 和 `visibleText` 找到[同类延迟结束回归](2026-12-20-chat-observer-resume.md)。上一次只覆盖正文，本用例直接读取底栏。旧用例本机普通执行 12 次均通过。用同版 Chromium 和真实页面，在动画帧内重绘对话，10 次都能复现 DOM 文字已经写入、首帧可见文字为空、下一帧文字完整。

[底栏回归](../../../tests/chat-progress.test.js)先直接核对 `textContent` 中的时间、模型和费用，再用已有 `visibleText` 检查实际显示的相同内容。底栏数量、操作顺序、Token 详情、语言切换、窄屏和引用继续独立验证。没有延长等待时限，也没有更改应用代码或用户设置。

本机 Node 22 和 24 各自执行了十次重绘和完整的单项交互，均通过。用 Playwright 与 CHAT_WINDOW_CHROME 运行 `node --test tests/chat-progress.test.js` 可复核整组用例。撤销测试调整仅会恢复原来的检查时序。
