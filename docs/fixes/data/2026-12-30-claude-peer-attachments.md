# Claude 子 Agent 的 agent-message 被显示成用户提问

2026-12-30 · 本地验证通过。检索 agent-message、teammate-message、task-notification、子代理。此前[增量历史读取](2026-12-29-session-open.md)保留了附件，本次问题出在附件身份判断。

## 现象与根因

Claude 的 queued_command 同时承载真实中途输入和子 Agent 交流，两者都可能使用 prompt 模式。旧解析器仅看外层 isMeta，把附件内 origin.kind 为 peer、isMeta 为真的进度消息识别成 CLI 用户输入，造成虚假轮次与搜索命中。原始记录包含多条不同回报。

## 处置与边界

[消息解析](../../../core/claude-relay-message.js)先排除 peer 来源，再解码 IM 桥接；原生输入分支同时核对附件自身的元数据。保留人类输入中的标签示例。历史、标题、搜索和回放共用该判断。没有删改原始记录，也没有改变任务运行、原生接收或消息确认。回滚可反向提交。已打开的旧页面需在执行机更新后重读历史。

## 回归与防复发

修前历史、来源判断与搜索三项失败。设置 CHAT_WINDOW_CHROME 和 Playwright 后运行 node --test tests/{claude-relay-message,transcript-search,session-replay,claude-native-session,chat-stream,reply-tasks,claude-monitors}.test.js，93 项通过，npm run test:package 通过。将原会话 prompt 附件只读回放，163 条内部回报均未计入用户输入，另外 17 条全部保留。生产实例切换仍受当前任务限制。
