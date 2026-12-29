# Claude Code 续聊只显示工具调用，启动参数中的阶段提示没有发给模型

- 2026-12-29 · 本机隔离验证通过。
- 范围包括托管 Claude Code、`--resume`、`progressUpdates`、`--append-system-prompt` 和 `--system-prompt-snapshot`。
- [Mac 阶段显示](../ui/2026-12-28-macos-turn-layout.md)已经保留正文和工具的先后顺序，但只检查了启动参数。[原生配置复用](2026-12-28-claude-native-config.md)解决了技能加载问题，本次技能可用。

## 现象与根因

使用早于进度功能创建的会话。托管进程收到新提示，实际发给上游的系统提示却仍只有原来的交付要求。只读核对前几次响应，均只有工具调用，没有可展示的正文。Claude Code 2.1.358 续聊时复用了首轮记录的系统提示。仅检查 CLI 参数会漏掉这一步。单个回复可以同时发出多个工具调用，命令数量也不能当作模型回复次数。

## 处置与边界

[执行机](../../../engines/claude/index.js)仅在恢复托管会话且显式请求阶段汇报时检查 [CLI 能力](../../../engines/claude/cli.js)。已知版本按[官方 CLI 说明](https://code.claude.com/docs/en/cli-reference)判断，显式指定可执行文件且版本未知时用本机帮助确认。支持时[传入关闭快照复用的选项](../../../engines/claude/session.js)，由 CLI 按当前配置重新构建系统提示。旧版本和探测失败时沿用原参数。重新构建可能带入更新后的本机指令。

未改用户输入、历史、模型路由和原生终端。运行中的进程不会收到新参数。不要重发正在执行的任务或根据命令补写助手正文。回退时可撤销本次启动参数改动，空闲后重新加载执行服务。

## 回归与防复发

[真实 CLI 回环检查](../../../scripts/check-engines.js)使用临时目录与模拟上游。首轮关闭阶段汇报，重启 CLI 同会话续聊时开启。修复前 2.1.358 的两次续聊请求都缺少进度提示。修复后 2.1.358 和 2.1.78 均通过，首轮不带要求，续聊在工具调用前后均带要求，历史答复仍在，临时原生技能调用成功。模拟返回的阶段正文、工具调用、回执和最终答复按顺序各自可见，正文没有重复。真实模型是否遵循提示及频率尚未实测。

[能力检查](../../../tests/claude-cli.test.js)覆盖版本边界、显式路径及探测失败。Mac 端 24 组检查与回环回放通过。会话、代理和界面相关的 346 项检查通过。自启和更新等 21 项补充检查及打包检查通过。

```sh
npm run test:engines -- claude
./macos/test.sh
npm run test:package
node --test --test-concurrency=2 tests/{mac-runtime,service-cli,project-docs,panel-updates}.test.js
node --test --test-concurrency=2 tests/{chat-stream,claude-cli,claude-native-session,session-manager,engine-conformance,engine-workspace,cluster-server,history-worker,standard-events,remote-cli,proxy-router,permission-policy,project-docs,chat-job,execution-read,direct-agent-jobs,chat-history-follow,conversation-state,chat-progress,codex-history-incremental,chat-actions,chat-insights}.test.js
```

## 2026-12-29 · Mac 1.6.4 撤销阶段提示和快照覆盖

**原因**　上面的方案为改变模型汇报频率而修改了启动指令和快照策略。工具调用之间可能没有任何正文，这也是原生引擎允许的输出。此前的回归把提示送达作为成功条件，未保护原生默认行为。本节取代上面的启动策略。

**处理**　[Mac 请求](../../../macos/Sources/MyAgents/Models.swift)和[远程能力目录](../../../remote/catalog.js)移除开关。[会话管理器](../../../core/session-manager.js)忽略旧客户端的字段。[Claude 适配器](../../../engines/claude/index.js)移除进度选项、能力探测和快照覆盖，原有的文件交付指令保持不变。Codex 启动流程未变。[Mac 消息展示](../ui/2026-12-28-macos-turn-layout.md)保持原生顺序与各组脚本的独立折叠。

**边界**　在临时会话首轮加入测试标记，第二轮不传该标记。Claude Code 2.1.358 仍会在续聊请求中使用保存的标记。已有会话可能保留旧指令，直到引擎重建上下文。保留原生记录，不强制压缩、重发或重启活动任务。新建会话可从干净的上下文开始。仅回退客户端不能恢复阶段提示，旧版执行机仍可能接受旧开关。

**验证**　修前 [Mac 请求检查](../../../macos/Tests/ClientChecks.swift)和 Node 启动、转发、目录检查失败。真实 CLI 回环续聊时两次请求都带有旧提示。修后验证旧客户端传参也不追加阶段要求，模拟上游主动发出的正文、工具及最终答复仍按顺序送达。两版 CLI（2.1.358 和 2.1.78）的回环检查、24 组客户端检查、原生窗口、打包、Mac 发布构建和签名校验通过。执行上节的 `npm run test:engines -- claude`、`npm run test:package`，另运行以下命令，Node 回归 364 项全部通过。

```sh
./macos/test.sh --window
./macos/build.sh
node --test --test-concurrency=2 tests/{mac-runtime,service-cli,panel-updates,chat-stream,claude-cli,claude-native-session,session-manager,engine-conformance,engine-workspace,cluster-server,history-worker,standard-events,remote-cli,proxy-router,permission-policy,project-docs,chat-job,execution-read,direct-agent-jobs,chat-history-follow,conversation-state,chat-progress,codex-history-incremental,chat-actions,chat-insights}.test.js
```
