# 控制通道假在线、跨机投递回执丢失

- 历史修复：2026-12-17 `546c90d`。检索词：`cluster.controlPing`、`NODE_DISCONNECTED`、节点连接已断开、`unknown`。
- 相似症状：[换网后旧地址](2026-12-05-stale-address.md)、[慢线路快照积压](2026-12-05-snapshot-backlog.md)、[迟回仍被误断](2026-12-18-control-timeout-streak.md)、[重连补传检查点阻塞 RPC](2026-12-18-checkpoint-mirror-amplification.md)。
- 新协议按[执行机消息回执](../execution/2026-12-18-message-receipt.md)核对，区分 [Web 投递提示](../ui/2026-12-18-chat-delivery.md)和[飞书卡片中断](../im/2026-12-18-feishu-task-card-recovery.md)。[外部 CLI 发现入口](../access/2026-12-18-paired-discovery-errors.md)走另一条连接。

## 现象与根因

套接字仍在不代表控制 RPC 有应答。发送请求后连接中断还会丢失回执，此时入口没有收到结果，不等于执行机没有收到输入。仅凭 HTTP 503 不能认定本条根因。

## 处置与边界

[连接层](../../../node/cluster-peer.js) 探测控制通道并重建直连；只有白名单只读探测能经可信节点绕行一次。[旧协议适配层](../../../node/remote.js) 区分明确未送达与回执未知。重连只补读事件，不通过第三节点重放写请求。核对执行机的原任务和原消息标识，未知状态不能换 ID 重发。

## 回归与防复发

运行 `node --test tests/cluster-peer.test.js tests/remote-node.test.js`。检查[假在线和读探测](../../../tests/cluster-peer.test.js)及[丢失提交回执](../../../tests/remote-node.test.js)：控制通道能重建，写请求不能借只读探测转发，恢复时不得重复投递。新协议或 IM 卡片恢复还需各自的回归，不由这些测试代替。
