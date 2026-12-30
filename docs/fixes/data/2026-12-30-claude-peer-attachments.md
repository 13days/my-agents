# Claude 子 Agent 的 agent-message 被显示成用户提问

2026-12-30 · 本地验证通过。检索 agent-message、teammate-message、task-notification、子代理。此前[增量历史读取](2026-12-29-session-open.md)保留了附件，本次问题出在附件身份判断。

## 现象与根因

Claude 的 queued_command 同时承载真实中途输入和子 Agent 交流，两者都可能使用 prompt 模式。旧解析器仅看外层 isMeta，把附件内 origin.kind 为 peer、isMeta 为真的进度消息识别成 CLI 用户输入，造成虚假轮次与搜索命中。原始记录包含多条不同回报。

## 处置与边界

[消息解析](../../../core/claude-relay-message.js)先排除 peer 来源，再解码 IM 桥接；原生输入分支同时核对附件自身的元数据。保留人类输入中的标签示例。历史、标题、搜索和回放共用该判断。没有删改原始记录，也没有改变任务运行、原生接收或消息确认。回滚可反向提交。已打开的旧页面需在执行机更新后重读历史。

## 回归与防复发

修前历史、来源判断与搜索三项失败。设置 CHAT_WINDOW_CHROME 和 Playwright 后运行 node --test tests/{claude-relay-message,transcript-search,session-replay,claude-native-session,chat-stream,reply-tasks,claude-monitors}.test.js，93 项通过，npm run test:package 通过。将原会话 prompt 附件只读回放，163 条内部回报均未计入用户输入，另外 17 条全部保留。生产实例切换仍受当前任务限制。

## 2026-12-30 · 旧执行机仍返回已误分类的历史记录

原修复依赖执行机加载新版解析器。运行中的旧节点仍会把内部附件序列化成 CLI 输入，且不再保留附件来源。仅更新入口的服务端无法改变远端响应。

[网页](../../../index.html)增加旧记录兼容，在 Claude 历史中限定为带中继标识、无图、CLI 来源且全文符合旧版发送方格式的信封。只保留不可见的分页位置，避免增量刷新与历史定位偏移，不生成用户气泡、引用操作或已加载的提问导航项。普通输入、IM 转发、正文引用示例仍展示。旧节点若恰好把人手动输入的完整同格式信封标作 CLI 中继，也会命中这一兼容判断；原始记录不变。旧节点的搜索索引仍要等执行机升级。

修前 tests/chat-progress.test.js 的旧版信封浏览器回归出现 5 条用户气泡，修后正确显示 4 条。用 Chrome 在修订页面读取原执行机实际返回的 80 条历史，保留 80 个位置，26 条内部回报均不出现在正文，19 条正常用户消息可见。npm run test:package 通过。可独立反向提交网页兼容变更。
