# 飞书跨面板追问报 409「原会话正在执行或启动」

- 历史修复：2026-12-05 `27ecf9d`，2026-12-06 `730d932`。适用于旧版跨面板会话归属逻辑。
- 相关排查：[跨机回执丢失](../cluster/2026-12-17-stalled-rpc.md)。

## 现象与根因

面板 A 发起的任务仍在执行，飞书追问到达面板 B。B 不知道已有持有者，再次认领同一会话时被执行器拒绝。

## 处置与边界

历史方案通过 [cluster.ownerOf](../../../core/cluster.js) 汇总运行归属，[远程 IM 处理](../../../core/remote-im-turn.js) 把追问交给持有者并同步进度，其他入口提示归属。归属广播只是线索，不是写权限。采用执行机直连的版本应遵守[当前架构](../../architecture-current.md)，不要重新引入原面板中转。

「旧版执行器仍持有此会话」也会报 409，但要另查[旧执行器的释放条件](2026-12-18-legacy-executor-handoff.md)。不能仅凭空闲标记强抢会话或重复启动 CLI。

## 回归与防复发

运行 `node --test tests/remote-im-turn.test.js tests/cluster.test.js`。检查[归属随任务变化](../../../tests/cluster.test.js)和[已知归属的追问](../../../tests/remote-im-turn.test.js)：只投递一次、不遍历探测其他面板，订阅结束后释放监听。
