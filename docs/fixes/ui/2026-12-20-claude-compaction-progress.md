# Claude Code 压缩长对话时一直显示正在思考

- 2026-12-20 · 本地验证通过
- 范围包括 Claude Code、`compacting`、`compact_boundary`、`model_progress`、订阅代理和手机对话页。
- [超限处理](../model/2026-12-20-claude-context-overflow.md)已让 CLI 收到正确的拒绝原因。[Codex 进度](../model/2026-12-20-codex-stream-progress.md)原本仅覆盖托管 Codex 主请求。

## 现象与根因

在 `7e219b8` 上，长对话超限后 CLI 发起摘要请求。一次摘要流持续近五分钟，已有三万余字符，在收到终态前取消。下一轮再次超限并开始压缩，连接持续有数据返回。页面一直停在「正在思考」。HTTP 200 和传输量增长都无法证明压缩完成。随后核实同一摘要流约 10 分 37 秒后正常结束，生成近七万字符。原任务在十余秒后开始收到正文，最终收到成功终态。该轮运行的是旧版，验证了等待原因，尚未在生产会话验证新版界面。

[Claude 适配器](../../../engines/claude/session.js)原本忽略压缩状态和完成标记。[抓包分类](../../../capture-store.js)只看合并文本的开头，无法识别附在历史内容和工具结果之后的独立压缩指令。订阅桥接也没有把这类请求关联到执行中的压缩。

## 处置与边界

- 以主轮 CLI 状态为准。只有收到完成标记才提示压缩完成。继续请求、结束和下一轮均清除过期关联。子任务不能改变主轮阶段。
- [路由](../../../proxy-router.js)识别尾部指令，[本机桥接](../../../server.js)只关联可信请求。[订阅代理](../../../engines/codex/proxy.js)复用限频计数，[会话管理器](../../../core/session-manager.js)核对运行实例、消息、压缩标识和当前请求。没有可靠关联时只显示阶段。
- [共享状态](../../../conversation-state.js)和[网页](../../../index.html)分开显示摘要与正文进度。十秒没有新的摘要字符时提示等待。[标准事件](../../../core/standard-events.js)只传允许的阶段与计数。没有改变模型、推理强度、超限处理、压缩长度或重试策略。回退提交可恢复原显示，无需迁移数据。旧事件无法补出进度。

## 回归与防复发

改动前七项复现测试失败，覆盖缺少阶段、计数、归属校验、摘要识别和界面更新。随后补测了异常文本块、桥接内层用途和未完成压缩。首次回归还发现代理模拟对象缺少观察接口，以及新对话尚未确认时读取了未初始化的阶段数组。改用实际观察器并保护可选字段，重跑[切换会话](../../../tests/chat-navigation-cache.test.js)通过。

运行 `node --test --test-concurrency=2 tests/{chat-stream,session-manager,chat-progress,capture-store,conversation-state,standard-events,codex-relay,codex-progress,codex-bridge,proxy-router,proxy-observation,feishu-gateway,chat-navigation-cache}.test.js`，启用 Chrome 后 338 项通过。`npm run test:package` 通过。

用临时目录、Claude Code 2.1.319 和本地模拟 Responses 服务验证 19 轮合成输入。超限后两次摘要请求都关联到原会话，收到一次完成标记，随后请求保留最后一条输入，备用账号调用为零。未重放用户请求，未在真实手机上复测。排查时按原消息检查 CLI 终态，不因进度缺失补发输入。

启用 Chrome，运行 `node --test --test-concurrency=2 tests/*.test.js`，全量 1232 项通过，无跳过。

## 后续处置

- 2026-12-22 · 如果多次收到真实的自动压缩边界，排查[自定义模型窗口估计](../model/2026-12-22-claude-proxy-context-window.md)，不要隐藏压缩进度。
