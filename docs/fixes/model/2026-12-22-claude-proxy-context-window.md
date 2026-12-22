# Claude Code 自定义模型约 167K 就自动压缩

- 2026-12-22 · 本地验证通过，生产长输入待观察
- 托管 Claude Code、`autoCompactThreshold`、`CLAUDE_CODE_MAX_CONTEXT_TOKENS`、`claudeContextWindows`。
- [超限错误映射](2026-12-20-claude-context-overflow.md)处理上游拒绝，[压缩进度](../ui/2026-12-20-claude-compaction-progress.md)处理显示。本次有多次真实 `compact_boundary`，触发类型是 `auto`，不是这两个问题复发。

## 现象与根因

Claude Code 2.1.319 将未识别的代理模型按 200000 tokens 计，预留 33000 后约 167000 就主动压缩。提高百分比或只设 `modelSettings` 的 `autoCompactWindow` 不能突破 CLI 认定的上限，模型级 `env` 无效。全局提高容量会同时影响其他未知模型。

## 处置与边界

- [面板](../../../server.js)读取本执行机的可选偏好，[Claude 适配器](../../../engines/claude/index.js)只给模型 ID 和启动时预计路由目标匹配的新代理子进程传入窗口。自动选择先看账号首选，显式选择核对映射，不追改运行进程。未设置时无新默认值。保留显式环境、CLI 设置、账号、路由、Codex 和原生终端行为。
- [配置和清除](../../remote-cli.md)前备份本机偏好并核对最新值，整表合并；回退时只移除新增模型条目，下一次启动 CLI 生效。首次加载适配器需要在执行机空闲时重载服务。备用出口或运行中换账号不重算窗口。
- 本次订阅目录声明默认 272000、最大 872000；指定 300000 是客户端窗口，**不是**等到 300000 才压缩，也不是所有账号的服务端容量保证。长工具输出可能跨过阈值，遇到超限仍由 CLI 恢复，不改代理错误分类或重发请求。

## 回归与防复发

- 修复前[启动测试](../../../tests/chat-stream.test.js)收到 `undefined` 而非 `300000`，[远程配置测试](../../../tests/remote-cli.test.js)发现目录未声明参数。修复后覆盖账号首选与映射不同、跨机执行环境、无代理和无目标、同进程管理器切模型、非法配置、显式上限与清除。
- `node --test --test-concurrency=2 tests/{chat-stream,claude-cli,claude-native-session,engine-conformance,remote-cli,remote-node,remote-routing,session-manager,session-list,codex-bridge,codex-relay,proxy-router,proxy-observation,proxy-process,codex-progress,account-pool,project-docs}.test.js` 316 项通过。`npm run test:package` 和 `npm run test:engines -- claude` 通过。
- 临时 HOME、模拟凭证与无效回环地址，仅发 `initialize`、`get_context_usage`。2.1.195、2.1.319、2.1.352、2.1.355 均报告 300000 / 267000，自动压缩开启。2.1.319 经实际适配器复测，未配置、其他模型和映射到其他目标仍为 200000 / 167000；个人设置显式 220000 时仍为 220000 / 187000。未发送生产超长输入或重放历史消息。