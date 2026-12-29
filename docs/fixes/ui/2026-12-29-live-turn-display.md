# 运行时只能看到最后一条命令，其他进度被折叠

- 2026-12-29 · Web 本地回放验证。
- 检索词包括 turn-working、turn-work、codex-work、workMessages、workPending、后台命令和并行状态。
- [Claude 文本分段](2026-12-28-claude-turn-steps.md)依赖已收到的说明文字。[Codex 执行过程](2026-12-24-codex-turn-display.md)默认隐藏过程，仅单独列出运行中的命令。

## 现象与根因

核对原轮次，截图时已经有四次不同的 Bash 调用，其中一次转入后台，尚无助手正文。旧逻辑只显示最新描述，并行数、令牌用量和后台卡片又重复占行。其他引擎各自决定何时折叠，部分会话重新打开时无法判断这轮是否已经结束。

## 处置与边界

1. 参考 Orca 的 native-chat-turn-fold、native-chat-transcript-work-runs 和 native-chat-tool-run-label。[对话页](../../../index.html)与[进度组件](../../../chat-insights.js)按收到的说明和工具位置显示，命令用已有描述或程序短名，原始参数和结果留在详情。没有文字时不生成模型口吻的陈述。只有明确关联到当前命令的后台状态才合并，仍在执行的后台工作在主回复结束后继续可见。
2. [Codex 历史](../../../engines/codex/sessions.js)按明确轮次标记最新未结束回复。[DeepSeek Harness](../../../engines/deepseek/history.js)只合并同轮连续模型消息。[Antigravity](../../../engines/antigravity/index.js)按原生步骤索引记录文本分界，[事件日志](../../../core/chat-job.js)保留分界。[检查点](../../../core/conversations.js)只加位置，不持久化额外命令参数。旧记录无法可靠区分时保留全文。
3. 工具结果、短暂空闲、等待授权和连接中断不算整轮结束。确认结束后转为默认收起，错误、停止原因和最终答复仍可见。继续使用原执行连接与授权，不额外发起模型请求。回退整次提交即可恢复旧展示，附加显示字段可被旧版忽略。

## 回归与防复发

修前复现无文字时只显示最后一个任务、Codex 提前折叠、其他引擎无分段和未结束历史过早收起。复测中修正了长命令列表在工具返回时不跟随底部、历史首次绘制把未确认状态当成实时状态、窄屏下图标与文字分离的问题。保留用户手动向上阅读的位置。核对[浏览器测试](../../../tests/chat-progress.test.js)、[检查点](../../../tests/conversations.test.js)、[Codex 增量历史](../../../tests/codex-history-incremental.test.js)和[Harness 原生历史](../../../tests/deepseek.test.js)。

```sh
node --test tests/chat-progress.test.js
node --test --test-concurrency=2 tests/{chat-insights,chat-job,chat-stream,chat-delivery,chat-stop,chat-history-follow,chat-navigation-cache,chat-window,chat-timeline,session-history,session-history-recovery,session-replay,history-worker,claude-cli,claude-stats,claude-native-session,session-manager,conversation-state,reply-tasks,chat-actions,session-handoff,session-merge,frontend-engines,permission-policy,engine-conformance,deepseek,conversations,codex-history-incremental,standard-events}.test.js
node --test --test-concurrency=1 tests/{panel-theme,panel-language,chat-search,split-workspace,chat-model-picker,chat-code,chat-drafts,deepseek,remote-cli}.test.js
npm run test:package
git diff --check
```

三组分别覆盖 51、334、54 项，有重复用例。草稿热更新和历史恢复首次超时，单独按原始等待上限重跑均通过。打包、差异检查通过。用原会话的四次命令脱敏回放并模拟四种引擎的进度、结束与展开。未调用真实付费模型，手机宽度由 Chromium 模拟。

### 2026-12-29 · 预览入口复核

历史恢复测试单独按原 8 秒启动上限重跑通过。首次切换临时预览入口时工作树的运行依赖不完整，报 Cannot find module 'yaml'。旧预览入口重启时也无法读取原临时账号库。补齐预览工作树依赖，保留原目录和账号文件，采用独立的仅本机预览数据目录，关闭代理接入和抓取，未复制常用面板配置。新预览可读取本机原生历史。启动前应在不设置额外模块路径时检查依赖，临时配置不可用时保留原件，不覆盖原账号库。

在部署后的 Web 页面回放四种引擎的进度和终态。只读打开原会话，核对当时 88 次工具调用均已展示，过程展开、单个计时器、无横向溢出，未操作运行中的任务。
