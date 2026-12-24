# 启动别的任务后，已读的旧会话反复出现完成绿点

- 2026-12-24 · 本地复现和回归。
- 范围包括 runStore.find、conversationId、requestedId、preparing、chat/status、session-completed 和未读提醒。
- [会话状态标记](../ui/2026-12-23-session-task-indicator.md)已处理旧目录、迟到轮询和跨标签页回写，未覆盖执行机提供了错误 ID。[协作续接](2026-12-20-collaboration-resume.md)涉及同一索引，需保留准备记录和原代校验。

## 现象与根因

原生会话有明确的整轮结束事件，之后没有新消息，最后一轮的后台命令均已结束。核对本机自动化目标和运行记录，没有发现指向该会话的定时执行。另有多条前台任务的原生会话不同，逻辑对话 ID 却相同。

启动失败的历史记录尚无原生会话 ID。旧版新建对话用空 ID 查任务，匹配到这类记录的缺失字段，继承了旧的逻辑对话 ID。后续续接也可能保留它。准备时活动接口报告该逻辑 ID，启动成功后切换到引擎返回的真实 ID。浏览器连续看到旧会话运行、空闲，就产生了未读提醒。与浏览器自身的读写顺序无关。

## 处置与边界

1. [任务存储](../../../core/run-store.js)拒绝空 ID 查询，按任务 ID 精确查找，再优先匹配原生会话或直接请求，最后才使用逻辑别名。[会话管理器](../../../core/session-manager.js)给每个新草稿独立的逻辑 ID。取消准备时仍校验任务代次、消息和请求归属，不能只凭别的会话共用过一个逻辑 ID 就取消它。
2. [状态接口](../../../server.js)分开汇报已运行的会话和正在准备的请求，准备仍阻止服务重启。未确认会话的新草稿不挂靠历史行。[会话列表](../../../index.html)只用准备信息显示临时转圈，不写入未读状态。[任务搜索](../../../panel/conversation-search.js)区分明确的新草稿、准备续接与已确定的原生会话。
3. 没有改写历史元数据、清空用户的未读列表或重发消息。保留手动切机、授权检查及代理请求信号。旧节点仍可能发送旧格式的错误活动，需更新实际执行节点。回退此次提交可恢复原行为，无需迁移数据。

## 回归与防复发

修前新增五项测试分别复现空查找、并发草稿共用标识、历史误关联影响续接、准备阶段与已读状态未分离、任务搜索引用错误项目。用脱敏的历史字段在隔离目录重放新建和续接，串联会话管理器、活动响应与前端已读逻辑。旧版两条路径均把旧会话从空闲变为运行再变为未读，修后均保持空闲，真正执行的会话完成后仍有提醒。没有在用户浏览器中制造未读消息或执行真实模型请求。

[存储](../../../tests/run-store.test.js)、[准备与取消](../../../tests/session-manager.test.js)、[跨机状态](../../../tests/chat-stop.test.js)、[会话列表](../../../tests/session-task-status.test.js)及[任务搜索](../../../tests/session-library.test.js)为直接回归入口。

```sh
node --test --test-concurrency=2 tests/{run-store,session-manager,session-task-status,chat-stop,collaboration,session-history-recovery,session-handoff,session-directory,session-merge,chat-delivery,chat-direct-send,chat-navigation-cache,chat-history-follow,chat-stream,chat-model-picker,frontend-engines,split-workspace,session-library,panel-language,panel-theme}.test.js
node --test --test-concurrency=2 tests/{chat-job,cluster,cluster-peer,cluster-server,collaboration-cluster,collaboration-server,direct-agent-jobs,execution-read,legacy-executor,remote-cli,remote-node,remote-im-turn,remote-routing,session-history,session-list,session-replay,feishu-new-session,chat-launch,deferred-session}.test.js
node --test tests/chat-progress.test.js
node --test --test-concurrency=1 tests/{session-library,chat-search,chat-insights}.test.js
npm run test:package
git diff --check
```

2026-12-24 本地验证通过。启用 Chromium 和 Playwright 后，四组检查分别通过 248、162、39 和 22 项，均无跳过。第四组包含第一组已跑的 9 项会话列表用例。更新目录说明后又复测跨机活动和远程命令索引。打包及差异检查通过。手机端采用触屏模拟，未验证实体手机。
