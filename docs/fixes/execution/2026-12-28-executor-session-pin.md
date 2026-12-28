# Claude 跨入口续接被拒绝并误报「正在核对投递」

- 2026-12-28 · 隔离三节点验证通过。关键词：`executor-proxy`、`inheritSession`、`not_sent`、执行机仍绑定其他会话账号。
- [准备期归属拒绝](2026-12-18-im-draft-owner.md)仅覆盖历史归属查询；[原消息回执](2026-12-18-message-receipt.md)和[网页断线恢复](../ui/2026-12-18-chat-delivery.md)处理可能已提交的消息。此次拒绝在引擎打开前，不是丢回执。

## 现象与根因

同一原生会话从执行机直发成功，从另一个入口多次续接都只有失败的准备记录，无已接收消息或引擎事件。入口没有绑定，执行机有有效绑定。旧逻辑将入口未选账号误作清空绑定，反过来还可能把入口旧值写回执行机。预检错误没有携带状态和投递标志，跨机调用按结果未知处理，网页无意义等待。

## 处置与边界

[代理方案](../../../core/executor-proxy.js)区分省略与显式选择，[执行机](../../../core/session-manager.js)只在确认已有 Claude 会话、未切机且未指定账号时沿用本地绑定；不恢复已清空的绑定，不绕过全局策略和账号可用性检查。预检明确拒绝标为未发送，网页直接显示原因并保护草稿。真正的断线仅后台只读查原回执，不换号重发。需入口和执行机都更新；回退本次提交不改绑定或历史，旧组合仍可能拒绝。

## 回归与防复发

修改前已复现入口无绑定时拒绝、过时绑定覆盖、预检缺失 `not_sent` 及短暂断线显示核对文字。覆盖[代理](../../../tests/executor-proxy.test.js)、[会话](../../../tests/session-manager.test.js)、[网页](../../../tests/chat-delivery.test.js)及[三进程](../../../tests/cluster-server.test.js)：原入口退出，第三入口直接续接且仅一次，显式清空冲突时收到 409/not_sent。执行 `node --test --test-concurrency=2 tests/{executor-proxy,chat-delivery,session-manager,remote-node,execution-read,cluster-server,cluster-peer,chat-direct-send,chat-drafts,chat-history-follow,remote-cli,remote-routing,legacy-executor,chat-stop,proxy-router,account-pool,project-docs,chat-stream}.test.js`，配置 Chrome，312 项通过；更新 CLI 目录后 85 项复测通过。未重放生产消息。另见[模型代理拒绝](../model/2026-12-27-codex-model-failover.md)，其请求已到上游，不能套用未发送结论。
