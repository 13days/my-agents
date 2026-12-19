# 引擎兼容性检查

`node --test tests/{engine-conformance,chat-stream,codex,deepseek,session-clone,acp-server,remote-cli}.test.js` 可离线验证协议。三种主引擎都通过本地子进程执行相同的启动、工具与结果关联、正文、重新打开和失败检查。

| 引擎 | 固定样例中的会话契约 | 另外覆盖 |
| --- | --- | --- |
| Claude Code | stream-json，指定 session ID 后用 --resume 打开 | 流式增量、后台任务和原生历史分叉 |
| Codex CLI | exec --json，重新打开时由 thread.started 确认 ID | 保留原 provider、命令结果和插入消息 |
| DeepSeek Harness | headless --json，保存并重用 --session-id | 原生日志读取、代理设置和失败返回 |
| Antigravity（实验） | 合成 init、step_update 和 result | 基本适配接口及 conversation_id 持久化 |

[stream-v1](../tests/fixtures/engines/stream-v1.json) 是手写合成数据，v1 表示仓库内的样例版本。没有实测 CLI 版本号或付费模型兼容性承诺。加入新的上游样本时记录来源版本，移除原始对话、用户目录、账号及工具参数中的敏感信息，保留旧版回放并检查成功与失败分支。CI 验证 Node 22 和 24，在 Linux 和 macOS 上执行。

[ACP 与远程 CLI](remote-cli.md) 另用真实隔离面板验证配对、持久日志、项目授权和分叉。上游 CLI 升级时还需要在授权测试账号上验证真实登录、模型路由与新旧会话接续。
