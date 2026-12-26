# Codex 配置代理返回 HTTP 400，故障切换未使用备用账号

- 2026-12-27 · 本地验证通过；未重放生产会话。
- 关键词：`codexRoute`、`model_unavailable`、`no_available_model`、配置的代理不可用、`failureCode`。
- 与[大请求 413](2026-12-27-codex-payload.md)、[来源机登录](2026-12-24-harness-provider-routing.md)和[出口连接失败](2026-12-20-codex-egress-selection.md)分开处理。

## 现象与根因

多轮已接收，切换线路后同一模型连续七次返回 HTTP 400，每次只有一次尝试。失败请求约 4.4 MB，远低于入口限制，且有模型 ID。旧版代理只返回通用错误，不能追溯断言上游究竟拒绝了模型、历史还是参数。另可独立复现：配置代理为首选时，即使启用故障切换并明确排序，候选也被过滤到只剩首选；自动请求缺少模型时会继续发送空模型。原生历史不含完整终态，原有提示仅覆盖 413。

## 处置与边界

- [账号池](../../../core/account-pool.js)保留显式备用顺序，未排序的其他配置代理不自动加入；手动固定、轮询和订阅专用出口不扩大范围。
- [来源转发](../../../core/harness-providers.js)读完拒绝后仅输出[允许的分类](../../../engines/codex/rejection.js)。[代理](../../../engines/codex/proxy.js)在发送前补自动模型，明确模型不可用且允许故障切换时重选账号。手选模型不重写；模型拒绝不冷却整个账号。普通 400、超限、无效输入、截断和未知投递不按模型故障转发。
- [检查点](../../../core/conversations.js)按原消息保存分类，不保存拒绝正文。旧轮次只查当前执行机至多四个已结束任务各 512 KiB 的日志尾，消息、会话、代次和时间窗不匹配就不补。网页提示不新增助手消息、不改分页和分叉。回退本次提交无需迁移；临时可在会话中选回成功的订阅。

## 回归与防复发

修复前有序备用账号为空、模型错误分类丢失、默认模型请求缺字段、刷新后失败提示为零。修复后[回环路由](../../../tests/harness-providers.test.js)、[旧任务与连续追问](../../../tests/conversations.test.js)、[手机重绘](../../../tests/chat-progress.test.js)覆盖上述路径。启用 Chrome 的 `node --test --test-concurrency=2 tests/{account-pool,codex-relay,codex,codex-payload,harness-providers,conversations,chat-progress,chat-model-picker,session-manager,session-list,proxy-router,codex-bridge,remote-cli,project-docs,run-store}.test.js` 320 项通过。`npm run test:package` 和 `npm run test:engines -- codex` 通过。没有可用账号或模型时仍需用户恢复授权或选择可用模型，不能伪造完成。
