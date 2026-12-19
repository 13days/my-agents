# 每次重开会话先闪出旧回复，随后正文增长、工具数变化、子任务消失

- 日期 / 状态：2026-12-18 · 本地验证通过
- 范围 / 检索词：Claude Code、liveReplay、replay_end、autonomous、mergeFollowedMessages
- 历史参考：[消息投递](2026-12-18-chat-delivery.md)涉及续连游标，[子任务进度](2026-12-18-subtask-progress.md)涉及运行状态的归并。此次为回放与原生记录的内容差异。

## 现象与根因

执行日志中主轮结束后，后台通知触发无消息 ID 的自主回复。首次打开逐帧展示旧主轮，未关联后续工具和正文。原生历史随后合并了两段正文，却没有事件流独有的任务回执，造成内容跳变。

## 处置与边界

[对话回放](../../../index.html)在 Claude 打开时等回放边界再绘制，仅合并同一任务中已明确成功的自主补充，遇到新输入、轮次或错误停止关联。原生记录按调用 ID 和名称匹配回执，保留已有终态。[子任务](../../../chat-insights.js)重绘后接收后续事件。无新增请求、写入或权限变更，保留原始游标。可整体回退本次提交。缺少明确归属的片段仍等待原生记录。

## 回归与防复发

修复前[回放测试](../../../tests/chat-delivery.test.js)只得到首段，[历史测试](../../../tests/chat-history-follow.test.js)丢失回执。[浏览器测试](../../../tests/chat-progress.test.js)分两次送达事件，核对第一次绘制、耗时、工具数、历史替换后的任务完成通知。配置 Playwright 和 CHAT_WINDOW_CHROME 后运行 `node --test --test-concurrency=4 tests/chat*.test.js tests/{reply-tasks,session-history,claude-relay-message,session-history-recovery}.test.js`，165 项通过。未在用户原会话写入或重发测试消息。

## 后续处置

- 2026-12-19 · 本地验证通过。macOS CI 刷新过快时耗时消失。此前只在原生历史替换前断言 1 分 10 秒，未发现替换后记录没有耗时。将断言移至确认版本刷新后可稳定复现。仅对唯一工具 ID、同名工具、同一正文的助手回复补齐缺失的时间与耗时，原生明确的值优先。浏览器重开及历史回归通过，并检查同 ID 多次出现、正文变化、原生耗时为零。未按正文单独匹配无工具记录。
