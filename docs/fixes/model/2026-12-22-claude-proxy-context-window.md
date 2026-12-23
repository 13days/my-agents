# Claude Code 自定义模型约 167K 就自动压缩

- 2026-12-22 · 适配器已上线；2026-12-23 · 四台执行机的 1M 客户端窗口已验证，上游长输入待观察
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

## 后续处置

- 2026-12-22 · `3cc8506` 在四台执行机加载，实测目标进程均为 300000 / 267000。临时空闲重载作业完成后仍被 launchd 唤醒，独占收据和过期检查阻止了重复操作。次日核实重载只执行一次并注销该临时作业。后续一次性作业须明确关闭保活、限定时间，并核对退出状态。
- 2026-12-23 · 新进程续接长会话时立即自动压缩。现场确认进程拿到了 300000，而 `compact_boundary` 记录压缩前 363303、压缩后 32314 tokens，耗时约 701 秒，随后原轮次继续执行。界面的字符数是已生成的摘要长度，不是历史 token 数。旧验收只检查四机是否达到指定值，没有阻止在默认 1M 的版本上反向缩小窗口。
- 先在各执行机对照无配置、现有值与目标值，再备份偏好，只合并目标模型一项。2.1.195 和 2.1.319 默认 200000，指定 1000000；2.1.352 和 2.1.355 默认已是 1000000，移除 300000 限制。复核 API 与磁盘一致。四机用已部署的适配器、保存后的偏好和真实 CLI 按上述隔离步骤复测：窗口 1000000、自动压缩点 967000、自动压缩开启；映射到其他目标和其他模型均保持各自默认值。复跑上述 316 项测试全部通过。
- 仅新启动的匹配进程读取调整后的值，不重启运行中的任务，不改 Codex。客户端 1M 超过当前订阅目录声明的 872000 上限；上游可能先拒绝，仍由 CLI 处理[超限](2026-12-20-claude-context-overflow.md)，未验证生产百万 token 输入。回退到调整前的 300000 须先读取最新偏好，仅恢复本次涉及的条目；CLI 升级后重新测量无配置基线。