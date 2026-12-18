# 飞书跨机新话题未启动，卡片显示「进度同步已中断」

- 日期 / 状态：2026-12-18 · 本地验证通过
- 范围 / 检索词：`8a76664`、`execution.start`、`Cannot read properties of null (reading 'machineId')`、`ownerOf`、`not_sent`
- 历史参考：[原卡恢复](../im/2026-12-18-feishu-task-card-recovery.md)处理执行已开始后失去观察的问题。[消息回执](2026-12-18-message-receipt.md)要求按消息核实。本次在启动前失败，不能靠恢复订阅修复。

## 现象与根因

按飞书入站消息标识映射到原执行机，两个话题的四条输入都只有失败的准备记录，均在写入任务元数据和引擎事件之前报相同错误。飞书会预分配新会话 ID。入口找不到历史归属时传了显式空值，执行机的默认参数只处理缺省值。读取空值上的机器字段抛错，RPC 未收到投递状态，入口按 503 和结果未知补读，最终显示同步中断。旧集成测试的新建请求没有预分配 ID。

## 处置与边界

[直连入口](../../../core/direct-execution.js)仅在有归属时提供提示，[解析器](../../../core/session-reference.js)兼容旧节点的空值，仍检查记录、原生历史和歧义。[执行机](../../../core/session-manager.js)在归属查询失败时标明未投递，[飞书](../../../feishu-gateway.js)将明确拒绝的原因写入原卡。丢回执继续走只读核实，不重发、不改绑。两端同时退回旧版会重新触发故障。

## 回归与防复发

修前新增五项检查均失败，[三进程测试](../../../tests/cluster-server.test.js)复现相同空值异常与 503 unknown。修后验证带预分配 ID 的请求只到目标模拟 CLI 一次、[新旧入口兼容](../../../tests/session-reference.test.js)、[拒绝发生在打开引擎前](../../../tests/session-manager.test.js)、[原卡更新与去重](../../../tests/feishu-gateway.test.js)。

`node --test --test-concurrency=3 tests/{session-reference,session-manager,feishu-gateway,cluster-server,execution-read,remote-im-turn,feishu-cards,legacy-executor,im-receivers,cluster-peer,remote-node}.test.js` 共 259 项通过。未重放真实消息、未修改旧卡，未主动向线上群发送测试消息。
