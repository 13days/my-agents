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

## 后续处置

### 2026-12-24 · 从命令行直达详情，长过程按段折叠

首版能看到每条正在执行的命令，但要在整轮工具列表里手动查找详情。连续调用较多时列表推走正文，按位置复用的行也无法稳定定位同名命令。参考 Orca 的 NativeChatToolRun、NativeChatToolRunMembers 和 NativeChatAgentControls，在原有[回复组件](../../../chat-insights.js)中按调用或任务对象保留按钮，定位既有详情。完成后按真实消息间隔归组，在命令组标题上保留失败和缺失回执的数量。仅工具状态明确报告的错误计入失败，不解析标准输出推断退出状态。

[面板](../../../index.html)在原调用详情里显示完整命令，用独立滚动区容纳长过程。[答复操作](../../../chat-actions.js)复制当前可见的最终 Markdown，引用与分叉预览共用这段文字，校验仍用原始消息。没有新增后端调用或修改执行逻辑。回退本次交互提交可恢复首版样式与操作。

新增[浏览器回归](../../../tests/chat-progress.test.js)在首版复现命令不能点击、无分组和独立滚动区。第一轮实测发现按钮属性与浏览器内置 command 冲突，改为单独保存命令引用。另复现纯命令显示 JSON、触屏详情行不足 44px、追加说明后未跟随到底，补测原文复制、额外参数保留、按钮焦点、分组边界、语言切换和手动滚动。使用模拟事件、键盘和触屏视口，没有在实体手机上测试。

长列表附加用例还复现了点击命令后只露出标题、命令内容仍在滚动区外的问题。等待复制和放大按钮布局完成后，在过程区内对齐选中项。用户已转移焦点或收起条目时跳过定位。运行中停在底部时，工具与说明都会跟随更新，向上阅读时保持原位置。

使用 Playwright 和 Chromium 串行运行 `node --test --test-concurrency=1 tests/chat*.test.js tests/{reply-tasks,panel-theme,panel-language,split-workspace,frontend-engines}.test.js`，223 项通过。补充手机触控、带目录参数、实时跟随和长列表定位后，再运行 `node --test --test-concurrency=1 tests/{chat-progress,chat-actions,chat-insights,chat-window}.test.js`，46 项通过，两次均无跳过。`npm run test:package` 和 `git diff --check` 通过。服务尚待前一版本完成空闲切换。

### 2026-12-29 · 运行中展开

另见[各引擎运行中的进度展示](2026-12-29-live-turn-display.md)。原有回归覆盖了有过程文字的消息分段和完成后的收起，本次补充无正文的并行命令、工具结束后仍在输出、等待授权及重连期间的展示。

## 2026-12-29 · 并行命令行偶发读到空文本

逐版回归时，两个命令按钮已可见，第一次读取按钮 innerText 却为空。原提交仅复测该用例 10 次通过 10 次，未稳定复现。与已有自动跳过屏外内容布局的时序问题相似，未能证明首个空文本由哪次渲染导致。

[进度测试](../../../tests/chat-progress.test.js)先用 textContent 立即核对两条命令名称与顺序，再按已有 visibleText 辅助函数等待非空的首次绘制，仍要求命令正确、已完成命令消失，保留敏感参数不显示等断言。未改运行时代码。修改后单独运行 `node --test --test-name-pattern='Codex work: only active commands get a row' tests/chat-progress.test.js` 通过，需配置 CHAT_WINDOW_CHROME。

## 2026-12-31 · 运行与历史回放检查分别等待过程文字

[首次执行](https://github.com/13days/my-agents/actions/runs/52892618416/job/163748053319)中，两条命令都已可见，整条回复仍未包含第一段说明。在同一提交上重跑时，前一项通过，[历史展开](https://github.com/13days/my-agents/actions/runs/52892618416/job/163751521542)读到空串。两次 Claude 定时任务用例均通过。

检索 `visibleText`、`innerText`、`revealStep` 和[移动端显示验证](2026-12-20-chat-observer-resume.md)。前一次修正只等待了命令按钮，过程文字由另一个绘制回调生成。第一项单独跑 10 次均通过。第二项用相同浏览器在帧内追加历史并展开 8 次，8 次都能立即读到节点原文，可见文本在当前帧为空、到下一帧才完整。

[聊天回归](../../../tests/chat-progress.test.js)先确认实际展开的过程节点与原文，再检查该段可见文字和整行文字。继续验证命令数量、顺序、状态、折叠、原文保留及敏感参数隐藏。未延长测试超时，没有修改网页、客户端、服务端或模型请求的运行逻辑。撤销测试改动会恢复原有的读取时序。
