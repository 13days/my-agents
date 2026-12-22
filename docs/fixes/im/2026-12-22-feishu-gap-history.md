# 飞书重连提示「现在补上处理」并在旧话题启动任务

- 2026-12-22 · 本地复现及回归通过。范围为飞书接收节点启动时的 catchUp、message.list、create_time。
- [原卡恢复](2026-12-18-feishu-task-card-recovery.md)只观察既有任务，[后台追发](2026-12-18-feishu-follow-up.md)处理自主回复。本次是旧输入重新进入 receive。

## 现象与根因

两个接收节点相隔约 18 小时收录了同一消息 ID，执行机确认第二次收录后启动并完成了一轮。补拉依赖服务端 start_time，收到窗口外的话题历史也会送入处理。新接收机的本地收件箱未见过该 ID，处理时回执检查也没有命中。首次处理为何没有可用回执尚未确认，不能认定回执被清理。

## 处置与边界

[网关](../../../feishu-gateway.js)在补拉开始时固定结束时间。起点为上次事件前 5 秒，最远回看 30 分钟。群聊、私聊和话题均先检查原始毫秒时间，缺失、无效或越界时跳过，不入库、不发送提示、不执行。保留窗口内去重、实时事件和独立待处理队列。回滚该提交会恢复旧风险，勿用真实历史输入重试。已发生的执行不会自动撤销。

## 回归与防复发

[消息测试](../../../tests/feishu-gateway.test.js)模拟聊天和话题返回重复历史。修复前五条无效或越界输入均触发提交，修复后只处理一条真正漏收的消息，并验证短间隔也按上次事件限时。运行 `node --test --test-concurrency=3 tests/feishu*.test.js tests/{cluster,cluster-server,cluster-peer,session-manager,process-isolation,component-update,remote-cli}.test.js`，258 项通过，无跳过。未在生产群重放。
