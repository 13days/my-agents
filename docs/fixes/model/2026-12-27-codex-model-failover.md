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

### 2026-12-29 · 跟随全局漏选配置代理，续聊出现 invalid_encrypted_content（本地验证通过）

- 复发差异：前次仅验证配置代理作首选，普通账号作首选时却过滤了全部配置代理。解除固定时 `followGlobal` 不再记录粘性账号，旧 CLI 还可能携带原启动选择。一次明确拒绝加密记录，其余三次为网关参数拒绝，不能据此断言四次都是同一上游原因。
- [账号池](../../../core/account-pool.js)在故障切换模式允许已明确排序的配置代理接替普通账号。带加密推理项的托管主请求优先采用[本机成功索引](../../../capture-store.js)中同会话仍合规的账号；只认完整成功流，不凭响应头授权。账号池重新检查固定、停用、冷却和授权。保留手选模型，自动模型随账号重算。
- [转发](../../../engines/codex/proxy.js)仅在这一场景中，完整收到 HTTP 400 且尚未输出时，按明确的加密记录拒绝或严格匹配的网关拒绝（`gateway_error`、`upstream_http_400`、`invalid_request`、`-4003`）尝试其他候选。同一逻辑账号拒绝后本请求内不再使用，不冷却整号。跨机仅保留安全分类。保留原始历史，不解密、删记录或重放已结束的输入。普通 400、截断、已输出及未知投递不走此重试。回滚用反向提交，不改账号和历史。
- 修前分别复现备用缺失、成功索引缺失、首选错误及 400 终止。补测另发现旧启动选择和跨机二次分类丢失，两项先失败再通过。按上节命令增加 `tests/{capture-store,codex-progress,proxy-observation,account-transport,cluster-server,chat-stream,claude-cli,executor-proxy,chat-delivery}.test.js`，最终 436 项通过，无跳过。[代理回环](../../../tests/harness-providers.test.js)覆盖连续两次不同拒绝后第三账号成功，[截断回归](../../../tests/codex-relay.test.js)确认不重复发送。打包、真实 Codex CLI 本地回环均通过。未重放生产会话，未验证真实上游是否仍接受原始历史。

## 2026-12-31 · 首轮带图和后续追问均遭结构化网关拒绝

本地验证通过。三次主请求均携带同一张内联图片，约 1.8 MB，每轮仅一次尝试，完整返回网关参数错误 -4003。没有加密历史，因而未触发此前的兼容切换。错误没有指出具体参数，无法据此判定图片无效。与[大请求](2026-12-27-codex-payload.md)不同，未触发字节限制。

[代理](../../../engines/codex/proxy.js)对含用户内联图片的托管主会话也允许在完整匹配上节网关拒绝且未输出时，按已启用的故障切换策略使用合规备用账号。每个逻辑账号最多一次，保持图文，保留固定选择。普通 400、明确无效图片、子任务和截断响应不因此切换，不重发已结束的轮次。可反向提交回滚。

[代理回环](../../../tests/harness-providers.test.js)修前首轮返回 400，修后覆盖带图首轮及保留图片的文字追问、固定账号、普通拒绝和子任务。运行 node --test tests/{harness-providers,codex-relay,codex-payload,account-pool,codex-progress,proxy-observation,account-transport,cluster-server,chat-stream,executor-proxy,chat-delivery}.test.js 共 190 项通过，npm run test:package 通过。未重放真实会话，未验证备用上游能否接受原请求。

## 2026-12-31 · 纯文字首轮和追问仍在首选网关停止

两条会话四次完整收到同一结构化 400（-4003），每次仅一次尝试。请求含用户文字，无内联图片或加密历史，之前两道条件均未命中。切换线路后观察到成功，网关没有指出拒绝的具体字段。

[代理](../../../engines/codex/proxy.js)将非空用户文字纳入上述网关拒绝的切换范围。仅在托管主请求、已开启故障切换、未固定账号且完整拒绝未输出时生效。加密错误仍需加密历史，普通 400、空输入、仅工具或开发者消息均不因此重试。无需迁移配置，回滚可反向提交。

[代理回环](../../../tests/harness-providers.test.js)先复现文字请求 400，修后验证连续拒绝后第三账号成功、自动模型重选、手选模型保留及拒绝边界。上节同组 190 项测试和打包通过。未重放真实对话，未验证原网关是否恢复。
