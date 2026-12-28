# 引擎兼容性

## 已验证的 CLI

2026-12-20 在 macOS 上使用独立临时目录和本机模拟模型服务运行了以下版本。每个引擎均经过项目的真实适配器，启动 CLI、读取输出、结束进程，再按原会话 ID 重新打开。检查包含第二轮请求是否带回第一轮答案，以及每轮是否只成功完成一次。

| 引擎 | 实测版本 | 启动与续聊 | 覆盖范围 |
| --- | --- | --- | --- |
| Claude Code | 2.1.319 | `stream-json`、`--session-id` 和 `--resume` | 本机 Messages 响应、增量和最终正文 |
| Codex CLI | 0.179.0 | `exec --json` 和 `exec resume` | 本机 Responses 响应、原线程 ID 和 panel provider |
| DeepSeek Harness | 0.2.2-rc.5 | `headless --json` 和 `--session-id` | 本机代理、原生 ID 持久化与完成事件 |
| Antigravity | 实验性 | 合成 init、step_update 和 result | 只验证适配器和 conversation_id 持久化 |

这些结果只针对表内版本和路径。真实订阅登录、上游模型、外部网络、第三方插件和各 CLI 的其他版本仍需单独验证。Linux 与 macOS 的 Node.js 22 / 24 CI 均使用离线回放。

## 复测

```sh
# 本机已安装、可信的三个 CLI
npm run test:engines
# 也可以只检查单个或部分引擎
node scripts/check-engines.js claude codex
```

[检查程序](../scripts/check-engines.js)用临时 HOME、固定测试输入和假凭据，将模型请求指向回环地址。可通过 `CLAUDE_CLI`、`CODEX_CLI`、`DSH_CLI` 指定可执行文件。若启动脚本从 HOME 拼接安装路径，请指定独立的可执行文件或仅用绝对路径定位程序的启动脚本。本次 DSH 验证用了后一种方式。CLI 本身有执行代码的权限，建议使用隔离的测试用户运行。

```sh
node --test tests/{engine-conformance,chat-stream,codex,deepseek,session-clone,acp-server,remote-cli}.test.js
```

- [录制样例](../tests/fixtures/engines/loopback-2026-12.json)来自上表三个 CLI 的本机测试。只保留事件类型、模拟数据和解析所需字段，统一替换会话与消息标识。CI 分别回放启动与续聊，验证适配器没有重复输出。
- [合成样例](../tests/fixtures/engines/stream-v1.json)额外覆盖工具调用与结果配对、失败、原 provider 和启动参数。v1 是样例版本。
- [ACP 与远程 CLI](remote-cli.md)另用隔离面板验证配对、授权、持久日志和分叉。

Claude Code 检查另建独立登录目录和原生配置目录，模拟上游在新会话与续聊各发起一次 `Skill` 调用，要求每轮都收到临时技能的成功回执。可检测仅在历史中列出技能、执行时找不到技能的配置偏差。

升级引擎时先跑原有样例，再跑本机检查。保留旧版回放，按字段白名单添加失败或变化的事件。禁止提交用户会话、真实账号、项目路径、工具参数原文和完整系统提示。
