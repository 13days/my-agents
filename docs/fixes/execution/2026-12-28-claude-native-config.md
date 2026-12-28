# Claude Code 续聊时报 Unknown skill

- 2026-12-28 · 本地隔离验证通过。
- 检索词包括 `Unknown skill`、`Skill`、`CLAUDE_CONFIG_DIR`、`CLAUDE_DIR`、`proxy-auth`、`skillOverrides`。
- 此前未命中相同根因。[原生代理发现](../model/2026-12-24-native-proxy-discovery.md)处理模型来源，[上下文窗口](../model/2026-12-22-claude-proxy-context-window.md)处理容量，[执行机会话账号](2026-12-28-executor-session-pin.md)处理跨入口绑定。这次请求已返回工具调用，失败发生在本地技能查找阶段。

## 现象与根因

用户目录里有技能，面板工具箱也能看到。启动面板服务时指定了独立的登录目录，托管 CLI 继承该目录，只通过软链接共享了原生历史。续聊请求中仍有原会话的技能清单，当前进程却没有注册这些技能。换模型仍会复现。只链接技能可以让调用成功，但会遗漏原生设置里的停用规则和其他资源。

## 处置与边界

在可信的完整面板执行机上按[使用手册](../../user-guide.md#复用-claude-code-原生配置)设置 `MY_AGENTS_CLAUDE_NATIVE_CONFIG=1`。[面板](../../../server.js)将自己的历史和工具目录传给[适配器](../../../engines/claude/index.js)。只有新启动且走代理的 Claude Code 子进程切换配置，模型出口和代理凭据仍由面板指定。服务的登录发现目录保持不变。未复制凭据或合并设置文件。启用后原生 Hooks、插件和 MCP 也可能运行，托管权限模式沿用原有逻辑。

[系统服务安装](../../../node/service-cli.js)和 [macOS 自启](../../../mac-runtime.js)一并保留显式开关与独立登录目录。配置由执行机决定，其他入口无需传路径。回退时仅移除该开关，空闲后重新加载服务。保留原有历史，避免重发旧消息。

## 回归与防复发

- 修前[启动测试](../../../tests/chat-stream.test.js)收到独立登录目录，[自启](../../../tests/mac-runtime.test.js)和[服务安装](../../../tests/service-cli.test.js)缺少开关。修后覆盖新建、续聊、自定义目录、无代理、未开启、代理覆盖、macOS、systemd 和独立节点。运行 `node --test tests/{service-cli,mac-runtime,chat-stream,project-docs}.test.js`，40 项通过。另跑账号、原生会话、集群、代理和进程相关测试共 348 项通过。配置 Chrome 后执行 `node --test --test-concurrency=3 tests/*.test.js`，1509 项通过，无跳过。`npm run test:package` 通过。
- `npm run test:engines -- claude` 使用[真实适配器和模拟上游](../../../scripts/check-engines.js)在新建和续聊时各发起一次临时技能调用。2.1.358 和 2.1.78 均成功。指定服务使用的 `CLAUDE_CLI` 再核对版本，避免工作区 PATH 选到其他安装。
- 用临时 HOME 启动面板，原生设置里指定冲突的回环地址、假凭据和模型。2.1.358 在新建、停止临时面板后按同一会话续聊时均加载三个用户技能及自定义命令，原生指令、测试 Hook 和 MCP 启动标记可见，显式关闭的技能未列出。请求模型和映射结果符合面板路由，原生设置未被改写。2.1.78 仍列出关闭的测试技能，旧版不能保证支持相同的启停语义。未验证第三方 MCP 的业务请求或真实上游输出。
