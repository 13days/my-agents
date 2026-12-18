# 旧版执行器仍持有此会话：空闲后续接报 409

- 日期 / 状态：2026-12-18 · 本地验证通过，未上线验证。
- 范围 / 检索词：执行机直连与 `session.*` 共存版本，`executionRuntime.holder`、`releaseIdle`、`session.open`、`sweepIdle`、`409 not_sent`。
- 历史参考：[跨面板追问占用](2026-12-05-session-owner.md)处理的是正在执行的任务归属，旧回归不覆盖空闲连接释放；[回执丢失](../cluster/2026-12-17-stalled-rpc.md)说明断线不能证明输入未执行。

## 现象与根因

旧控制方的一轮已结束，但执行机保留可恢复的 CLI。原位置解析只要找到未关闭记录就拒绝，连安全空闲也报 409。反过来，旧协议认领在 `close()` 返回后即可另起 CLI，五分钟清理还会直接删除未退出记录。请求关闭、失联、空闲通知都不能证明执行器已退出。

## 处置与边界

- [执行器](../../../node/execution-runtime.js)仅在已就绪、明确空闲、无未结输入，且实时状态确认无在跑、待处理、原生终端、停止或回放时请求关闭。仅原控制方重连换模型可替换自己从未投过输入、已就绪的空闲适配器；新协议和清理器不使用此例外。
- [旧协议入口](../../../node/agent.js)从异步预检前按会话和连接标识互斥。交接时拒绝旧写入，保留原控制方的事件回放。等待 `onClosed` → `session.closed`，不伪造停止成功。清理器也保留未退出记录，退出后才开始计算终态保留期。
- [服务端](../../../server.js)的共享路由预检不关闭会话；由[任务管理器](../../../core/session-manager.js)在准备互斥内、位置及授权校验后，仅本机启动时 `await executionRuntime.releaseIdle(requested)`。无法确认、关闭失败或等待超过 6 秒时，本次新输入返回 `409 / not_sent`；旧记录继续占用直至真实退出。核对原任务和消息回执，不强删记录、不自动补发。回退须恢复保守拒绝和旧入口的配套接线，先排空运行与交接中的任务。

## 回归与防复发

[专用回归](../../../tests/legacy-executor.test.js)修复前 7 条失败，包括未退出已启动第二个 CLI、清理器删除原生终端和未退出记录；补测还发现缺失排队输入回执、等待期间连接被替换和查找返回正在关闭的会话。修复后 9 条通过，覆盖超时、竞争、延迟退出和按原游标恢复。

- `node --test tests/legacy-executor.test.js tests/remote-node.test.js tests/runtime-receipts.test.js tests/session-manager.test.js tests/cluster.test.js tests/remote-im-turn.test.js`：108 条通过，含[断线恢复](../../../tests/remote-node.test.js)、[日志回放](../../../tests/runtime-receipts.test.js)和[授权后交接](../../../tests/session-manager.test.js)。首次合跑时并行新增的插入拒绝用例缺少 `not_sent`，对应改动完成后复测通过。
- `node --test tests/cluster-peer.test.js`：首次合跑遇 Node 23 测试运行器反序列化异常，单独复跑 14 条通过。未进行线上混合版本或真实终端切换验证。
