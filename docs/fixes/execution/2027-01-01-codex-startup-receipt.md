# Codex 加载云配置超时，网页误报投递待核对

- 2027-01-01 · 执行机、Web、Mac 客户端回环验证。关键词：`cloud config bundle`、`CODEX_CONFIG_TIMEOUT`、`chat/receipt`、`not_sent`、`unknown`。
- [旧代理预检](2026-12-28-executor-session-pin.md)只处理打开引擎前的路由拒绝；[原消息回执](2026-12-18-message-receipt.md)只返回接收证据；[网页断线恢复](../ui/2026-12-18-chat-delivery.md)五次后固化提示。此次超时发生在本地 CLI 启动，不能当成模型账号故障。

## 现象与根因

两条已有会话的三次启动均约 20 秒失败，报等待云配置超时，未记录已接收的输入或任务事件。旧执行器只对写入冲突识别明确的启动拒绝，其他 ready 异常变为未标记的 503。页面按回执丢失处理；五次查询后把等待提示写成回答，阻止后续刷新。仅凭没有日志不能证明没有执行。

## 处置与边界

- [Codex](../../../engines/codex/runner.js)仅在首次创建托管连接、进程正常以状态 1 退出、无任何标准输出、无停止或打断、标准错误精确匹配 20 秒云配置超时时标记明确未发送。[会话管理](../../../core/session-manager.js)保留一个准备记录和原消息 ID，复查取消、准入、位置授权和提交权限，仅重试启动一次。再次明确拒绝则返回 409/not_sent。没有更改 CLI 的组织配置、登录或网络策略。服务持续不可达时仍会失败。
- [入口](../../../core/direct-execution.js)区分只读选路失败与已经发出的写 RPC。[原执行机](../../../core/execution-read.js)仅对唯一、匹配且明确未发送的失败准备记录返回 not_sent，保留原授权校验，绝不返回上游错误正文。无证据、错代、错误机器、已接收或未知输入不据此恢复草稿。
- [网页](../../../index.html)将连接状态留在进度区。快速查询后由可见会话低频读取，迟到的接收回执只接回原任务，明确未发才恢复未改写草稿。退出页面、任务换代、授权失效或另有新输入时不拿旧回执改写新会话。非持久发件箱，不保证关闭页面后继续恢复。
- [Mac 客户端](../../../macos/Sources/MyAgents/Workspace.swift)按原消息恢复，保护后续输入与图片，前台定期只读重连。回退本次提交不涉及数据迁移；旧客户端遇到未识别的拒绝回执仍不得重发。

## 回归与防复发

- 修前九项失败，另复现迟到拒绝丢草稿、追加仍等待、旧回执接口持续显示重连、只读探测失败、流内回执丢失和授权过期问题。修后用 `node --test --test-concurrency=2 tests/{codex,session-manager,execution-read,chat-delivery,chat-progress,cluster-server,chat-history-follow,chat-drafts,remote-cli}.test.js` 等回归，浏览器需 Playwright 和 `CHAT_WINDOW_CHROME`。三进程验证原入口退出、仅重试一次准备、无实际模型写入、另一个入口读取拒绝。浏览器验证一个 POST、第五次查询后原任务继续、无重复回答且保留新草稿。
- 2027-01-01 · 34 个测试文件共 455 项通过，0 跳过；`npm run test:package`、`npm run test:engines -- codex` 和 `bash macos/test.sh`（34 组检查及回环）通过。初次浏览器检查缺少 Playwright，另在隔离目录安装后复测；中断的首轮综合检查已核实退出记录，又对最终代码重跑。
- `bash macos/test.sh` 覆盖新建时丢失拒绝回执、追加和游标恢复。原生客户端校验中发现旧版 Swift 的毫秒解析返回 nil，已单独验证并修复。`--window` 的本地链接断言在原主线也失败，具体为已编码的 Markdown 路径被二次编码；与消息回执无关，不降低文件访问限制或跳过原断言。未重放生产输入，未在真实上游制造断网。
