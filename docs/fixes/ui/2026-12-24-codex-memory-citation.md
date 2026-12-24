# Codex 回复末尾展示 oai-mem-citation 和 MEMORY.md 引用记录

- 2026-12-24 · 本地验证通过，供本机预览
- 范围包括 codexReply、citation_entries、rollout_ids、历史回放、复制、引用和搜索。
- [按轮折叠过程](2026-12-24-codex-turn-display.md)处理多条助手消息。本次的记忆引用与最终答复在同一条消息里，折叠消息无法分开二者。

## 现象与根因

五条原生历史答复的最后一行都直接接着记忆引用。面板将整条原始消息交给 Markdown 渲染和复制，导致内部文件行号、引用说明和关联标识直接可见。按正文换行截断会误删同一行的有效内容。

## 处置与边界

[共享展示函数](../../../conversation-state.js)识别 Codex 的记忆引用标记。[回复组件](../../../chat-insights.js)先按原始偏移切分消息再过滤，确保实时输出、执行步骤、历史和长对话占位使用同一份可见文字。处理分段标记、未闭合引用及独占消息的引用，保留普通文件名和 Markdown 示例。错误和停止提示由[对话页](../../../index.html)另行保留。

[会话内搜索](../../../chat-actions.js)用等长空白保持原始定位偏移，[全文搜索](../../../core/transcript-search.js)只索引可见文字。原始执行日志、历史接口、工具输入输出和分叉校验保持原样。此改动是展示过滤，不能作为原始数据脱敏措施。回退本次提交无需修改历史文件。

## 回归与防复发

修前[逐字符测试](../../../tests/chat-insights.test.js)复现半个标签外露、引用挤掉正文，[浏览器测试](../../../tests/chat-progress.test.js)复现回复与复制内容混入引用，[搜索测试](../../../tests/transcript-search.test.js)复现引用内部文字能命中。另验证停止说明、普通文件名、代码示例、用户和其他引擎消息不受影响。五条本地历史逐字核对，过滤结果均与标记前正文相同。未修改原始会话或向模型重发输入。

使用 Node 24、Playwright 和 Chromium 运行以下检查。浏览器用例在首次绘制后再检查分段内容，修正了测试早于动画帧读取正文的问题。209 项回归全部通过，无跳过。打包和差异检查通过。

```sh
node --test --test-concurrency=1 tests/{chat-insights,chat-progress,chat-actions,chat-history-follow,chat-window,chat-search,chat-timeline,chat-stream,chat-delivery,conversation-state,transcript-search,codex,codex-native,codex-history-incremental,session-history,session-clone,session-replay,reply-tasks,split-workspace}.test.js
npm run test:package
git diff --check
```
