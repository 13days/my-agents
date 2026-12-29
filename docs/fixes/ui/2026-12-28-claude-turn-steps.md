# Claude Code 的进度说明混进最终答复，工具与说明顺序丢失

- 2026-12-28 · 本地回放验证。
- 适用于 Claude Code 托管执行、原生终端、事件重放和历史翻页。检索词包括 claudeMessages、claudeMessageStart、apiBlockIndex、claude-work。
- [运行提示](2026-12-24-claude-live-progress.md)处理整轮进度，[完成底栏](2026-12-24-claude-reply-footer.md)提供用量和操作。[Codex 折叠](2026-12-24-codex-turn-display.md)的显式消息阶段不能直接用于 Claude Code。

## 现象与根因

执行过程中模型可能多次输出说明，说明之间穿插多种工具调用。已有界面把工具放在开头，把文字拼在同一正文中。连续文本事件还会在缓存中合并。核对原生记录发现，同一模型响应中的两个独立文本块可能分别是最后的进度说明和长答复，只看响应 ID 仍会把二者混在一起。按空行切割则会损坏最终 Markdown。

## 处置与边界

1. 参考 Orca 的 native-chat-turn-fold、native-chat-transcript-slots 和 native-chat-tool-run-label，以一轮内最后的正文为答案，保留独立后台活动。[托管流](../../../engines/claude/session.js)、[原生终端](../../../core/claude-native-session.js)和[历史读取](../../../server.js)共用[文本边界判定](../../../engines/claude/result.js)，区分模型响应和索引明确的文本块。[事件日志](../../../core/chat-job.js)合并和重放保留起点。旧版本缺少边界时仅使用明确的工具分隔，旧纯文本整段保留。
2. [回复组件](../../../chat-insights.js)在原始文字和工具位置间穿插可展开的摘要。只展示工具类型、数量和简短说明，网页抓取只取站点名，参数和结果留在逐条详情。重排时保留工具节点，历史跟随时按首条工具恢复展开状态。运行结束后自动收起，最后答复与失败或停止提示保持可见。仍在运行的后台任务沿用原入口。
3. [对话页](../../../index.html)保留全文和可见正文，供搜索、分叉校验和复制引用分别使用。[样式](../../../chat-insights.css)沿用主题色和原生折叠控件。无需改写原生记录。回退时将事件标记、读取和界面修改一并回退。

## 回归与防复发

修前五项用例复现缺少边界或展示。补测同一响应的两个文本块和无行标识的原生增量，修正后不再丢字或重复。历史跟随最初会将两组工具错误复用为一组，现以首个调用识别。移动端复测发现延迟绘制时可能读到空文字，使用已有可见文本检查等待浏览器绘制。

[流式增量](../../../tests/chat-stream.test.js)、[日志游标](../../../tests/chat-job.test.js)、[原生终端](../../../tests/claude-native-session.test.js)、[历史分页](../../../tests/history-worker.test.js)和[浏览器回归](../../../tests/chat-progress.test.js)覆盖上述情形。用原会话只读验证最终正文、说明和调用数量，并用截取的阶段记录回放运行中状态。隔离 CLI 测试先绕过了草稿提交导致会话未显示，改用正常发送入口并过滤控制帧后，模拟 Claude CLI 到事件流和浏览器的完整流程通过。模拟终端未写真实模型配置，未验证真实付费请求和实体手机。

```sh
node --test --test-concurrency=2 tests/{chat-insights,chat-job,chat-stream,chat-delivery,chat-stop,chat-history-follow,chat-navigation-cache,chat-window,chat-timeline,session-history,session-history-recovery,session-replay,history-worker,claude-cli,claude-stats,claude-native-session,session-manager,conversation-state,reply-tasks,chat-actions,session-handoff,session-merge,frontend-engines,permission-policy}.test.js
node --test --test-concurrency=1 tests/{claude-native-session,chat-job,chat-stream,chat-insights,history-worker,claude-relay-message,session-history}.test.js
node --test tests/chat-progress.test.js
node --test --test-concurrency=1 tests/{panel-theme,panel-language,split-workspace,chat-search,chat-model-picker,chat-code,chat-drafts,session-task-status,remote-cli}.test.js
npm run test:package
git diff --check
```

2026-12-28 本地验证通过。启用 Chromium 与 Playwright 后，四组回归分别通过 282、91、43、62 项，组间有复测，无跳过。安装包和差异检查通过。

### 2026-12-29 · 运行中展开

另见[各引擎运行中的进度展示](2026-12-29-live-turn-display.md)。原有回归覆盖了有过程文字的消息分段和完成后的收起，本次补充无正文的并行命令、工具结束后仍在输出、等待授权及重连期间的展示。
