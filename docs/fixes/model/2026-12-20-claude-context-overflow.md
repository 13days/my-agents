# Claude Code 长对话报 selected model 不存在或无权访问

- 2026-12-20 · 本地验证通过
- 适用于 Claude Code 经 Codex 订阅代理，检索 `context_length_exceeded`、`prompt is too long`、`not_found_error`、`is switched off`、`is not served`。
- [备用出口选择](2026-12-20-codex-egress-selection.md)处理网络连接失败。[响应进度](2026-12-20-codex-stream-progress.md)处理成功后仍显示旧错误。本次在旧版 `ff4d92d` 核实了内层明确拒绝输入的事件。

## 现象与根因

同一模型在其他对话可用，长对话却反复报模型不存在。按代理请求顺序和实际映射模型核对，Responses 在 HTTP 200 流内报告上下文超限。桥接层将其改为 HTTP 502，路由由此冷却首选账号，并把相同的长输入交给另一条线路。备用模型的提供方明确返回服务已停用的 404。该错误没有使用单词 `model`，未触发原有的模型不可用判断。Claude Code 根据最后收到的 404 提示检查请求中的模型，掩盖了前一次拒绝的原因。

## 处置与边界

- [错误分类](../../../core/route-policy.js)先核对错误码、未完成原因和明确的超限文案。[桥接层](../../../core/codex-bridge.js)保留 HTTP 最终状态，首段输出前使用 102 保活。超限返回 400 和 `invalid_request_error`，保留 Claude Code 识别的提示。已开始的输出流只发一次错误，不补成功终态。请求发出后若连接丢失、流截断或事件无法解析，未发头时返回 422，阻止按服务故障重发。
- [路由](../../../proxy-router.js)对明确停用的服务按账号与实际模型暂避五分钟。代转节点保留原拒绝供发起端决策。普通路径 404 不触发这一规则。无可用备选时提示切换代理或模型。[执行服务](../../../server.js)保留超限抓包，避免给正在处理超限的 Claude 会话重复推送网络故障提示。
- 保留模型配置、原生会话与用户输入。只有 CLI 决定是否压缩和继续。若自动压缩仍失败，可在同一会话尝试 `/compact`。回退本次提交即可恢复旧策略，无数据迁移。上游服务是否重新启用需由提供方确认。

## 回归与防复发

修复前，[桥接测试](../../../tests/codex-bridge.test.js)得到 502，计时心跳提前发出 200。[路由测试](../../../tests/proxy-router.test.js)观察到超限或丢回执后调用备用账号，并反复选中已停用的服务。[会话告警测试](../../../tests/session-list.test.js)记录了额外的网络错误。修复后覆盖 HTTP 与流内拒绝、分包、心跳、部分输出、输出长度限制、连接重置、投递未知、代转、备用耗尽和下一次请求。

运行 `node --test --test-concurrency=2 tests/{codex-bridge,proxy-router,session-list,codex-relay,codex-progress,proxy-process,account-pool,proxy-observation}.test.js`，161 项通过。`npm run test:package` 通过。另验证上游端口拒绝连接时仍返回 502，和已发送后断线区分。

用临时目录、模拟凭证与回环 Responses 服务，在 Claude Code 2.1.319 和 2.1.352 验证。19 轮合成输入在最后一轮超限，两版都产生 `compact_boundary`，压缩后的请求仍含最后一条输入，备用账号调用为零。另将拒绝延迟至首次心跳之后，两版均可继续。没有重放真实业务请求、修改原会话或验证生产长对话的压缩结果。

## 后续处置

- 2026-12-20 · 在运行 `7e219b8` 的执行机确认，超限后 CLI 已发起摘要请求。压缩期间页面仍显示「正在思考」，见[长对话压缩进度](../ui/2026-12-20-claude-compaction-progress.md)。
- 2026-12-22 · 未出现上游超限却频繁主动压缩时，先核实 [Claude Code 对自定义模型的窗口估计](2026-12-22-claude-proxy-context-window.md)。
