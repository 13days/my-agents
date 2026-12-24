# 托管 Codex 点击发送或按 Enter 总是排队

- 2026-12-24 · 首版已在本机预览，默认打断的交互已由下方记录替代
- 范围包括 sendChat、chatInputMode、joinRunning、steer、queue、Codex 和中断当前回复并发送。
- [排队状态](2026-12-20-chat-observer-resume.md)处理已接收消息的进度展示，[投递核对](2026-12-18-chat-delivery.md)处理回执丢失。此次执行日志确实收到了排队请求。

## 现象与根因

同一托管任务中三条补充输入都带有 `mode=queue`，其中一条从接收到开始相隔约 27 分钟。面板把不支持运行中插入的引擎统一按排队处理。Codex 声明了 `steer=restart`，只有 Ctrl+Enter 才会使用。网页失去事件流后，执行机的重新接入路径也只会选择插入或排队。

## 处置与边界

[面板](../../../index.html)统一按钮提示、发送前状态与实际投递模式，等首帧确认后再检查是否接入原生终端。网页向活动中的托管 Codex 发送补充消息时使用 `steer`。沿用原执行器的 SIGINT 和同线程 resume，不调用整项停止，不改写或重发已排队的输入。

[执行机](../../../core/session-manager.js)对失去订阅的网页接续继续核对机器、模型、会话和任务代次。只有明确请求且绑定该托管任务时才允许打断，缺少代次时不打断，过时代次拒绝。显式排队、原生终端、Claude Code、其他引擎和 IM 的默认策略不变。回退本次提交即可恢复之前的默认发送方式，不需迁移历史。

## 回归与防复发

修前[桌面发送测试](../../../tests/chat-model-picker.test.js)复现 Enter 和按钮都提交 queue，[投递测试](../../../tests/chat-delivery.test.js)复现断线接续缺失打断请求，[执行机测试](../../../tests/session-manager.test.js)复现匹配任务仍未触发打断。[触屏用例](../../../tests/chat-progress.test.js)检查回车换行、单次请求、上一轮中断、新一轮完成及按钮复原。首次模拟接口未匹配语言查询参数，改按 URL 路径拦截后通过。

本机 Codex CLI 0.177.4 使用隔离目录和回环模拟模型。保持首次请求未回复时发出补充指令，旧请求关闭，首轮返回 interrupted，新一轮在同一线程收到预期文字并正常结束。未对真实用户任务触发中断，未使用实体手机。

配置 Playwright 和 Chromium 后执行以下回归。首轮 248 项中 247 项通过，长命令列表用例超时。观察到测试送入 28 条工具事件时页面尚未全部消费，补充等待 28 条完成记录，再展开检查。复测对话进度时长列表通过，两项 Claude 文字显示断言一度读到空串，未确定原因。保留原有 Claude 测试配置，单独重跑这两项、长列表和 Codex 发送用例，4 项全通过。打包和差异检查通过。

```sh
node --test --test-concurrency=1 tests/{chat-delivery,chat-direct-send,chat-model-picker,chat-navigation-cache,chat-stop,chat-history-follow,chat-launch,chat-progress,turn-queue,session-manager,codex,codex-native,claude-cli,claude-native-session,execution-read,direct-agent-jobs,panel-theme,panel-language,split-workspace,frontend-engines,remote-cli}.test.js
node --test --test-name-pattern='Claude reopen|only the confirmed output|background command opens|default Codex send' tests/chat-progress.test.js
npm run test:package
git diff --check
```

## 2026-12-24 · 更正交互，默认排队，用户按消息选择是否打断

用户澄清了预期。首版测试把普通发送直接中断当作成功，缺少已排队消息由用户主动选择的场景。此次恢复 Enter、点击排队和断线接续的默认排队行为。保留显式 Ctrl+Enter。停用上一版将默认中断提交自动安装到常用面板的后续任务。

[页面](../../../index.html)仅为执行器确认接收且有当前轮标识的托管 Codex 队列项提供「打断并发送」。按钮按消息归属，等待回执或重连时不重复提交。新操作仅传任务、当前轮、目标消息的三个标识。独立终端仍由原终端管理。[执行机](../../../core/session-manager.js)按原任务和当前回复复核，跨机操作通过[直连入口](../../../server.js)处理，已有旧协议托管连接通过[节点能力协商](../../../node/agent.js)判断支持情况。[队列](../../../core/turn-queue.js)移动原条目并保留附件，复用原有中断和恢复机制，其他等待项保持顺序。只有实际收到新 turn 才交接回复进度。

修改前，[浏览器](../../../tests/chat-progress.test.js)与[投递](../../../tests/chat-delivery.test.js)测试复现普通发送错误打断、排队项缺入口。[队列](../../../tests/turn-queue.test.js)和[执行器](../../../tests/codex.test.js)缺少按原消息打断的方法。修改后用真实 Codex CLI 0.177.4 和本地模拟模型保持首次请求未完成，追加两条消息，确认不会自行打断。先拒绝旧轮标识，再选择后一条，重复请求被拒绝。同一线程按当前轮、选中项、较早排队项的顺序执行，每项只出现一次。未中断真实用户任务。

[跨面板回归](../../../tests/cluster-server.test.js)通过三个隔离进程和模拟 CLI 验证发起面板退出后接续、越权、错代、错轮、并发点击和日志回放。与[节点回归](../../../tests/remote-node.test.js)共 40 项通过。另用 Playwright 模拟触屏、键盘、断线和回执丢失，核查鲸夜、浅色和手帐主题，含 320px 大字号，未在实体手机上验证。

```sh
node --test --test-concurrency=1 tests/{cluster-server,remote-node}.test.js
node --test --test-concurrency=1 tests/{chat-delivery,chat-direct-send,chat-model-picker,chat-navigation-cache,chat-stop,chat-history-follow,chat-launch,chat-progress,turn-queue,session-manager,codex,codex-native,chat-job,execution-read,direct-agent-jobs,panel-theme,panel-language,split-workspace,frontend-engines,remote-cli,remote-routing,permission-policy}.test.js
node --test tests/chat-progress.test.js
npm run test:package
git diff --check
```

首轮综合回归 251 项中 249 项通过。两项浏览器检查分别在原生历史换行重绘时读到空文本、在两条活动行同时存在时用单元素选择器等待消失。改为返回观察到的首次非空显示文字、等待所有活动行退出。打包与差异检查通过。回退时恢复普通排队并移除新增入口和接口，不能回到默认打断行为，不重投已接收的消息。

修正观察时机后，重跑聊天进度整组 24 项全部通过。另在预览面板所用的 Node 24 环境复测 13 项关键用例，均通过，无跳过。当前交付范围为本地预览，等待用户测试后再决定是否提交 PR。

### 2026-12-24 · 与聊天热更新合并验证

按用户确认合入默认排队和按消息打断，保留[热更新的草稿恢复](../ops/2026-12-24-live-panel-update.md)和分屏回归。两处冲突都发生在文件末尾追加内容，保留两组设计记录和独立的浏览器用例。原主线和合并候选都复现工作区选择测试缺少 `panelRefresh.launch` 的模拟依赖。仅补入空恢复状态，工作区选择、键盘和发送方式的 15 项测试复测通过。

本地模拟模型配合真实 Codex CLI 复核两条排队消息，错误轮次和重复点击均被拒绝，手动选中项优先，未选中项保留。三节点模拟与旧节点回归 40 项通过。切换期间，旧执行服务仍可以接收排队，须等支持按消息打断的执行服务确认接收后才显示新按钮。回退时保留默认排队，不重复提交队列项。
