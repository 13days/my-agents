# 托管 Codex 点击发送或按 Enter 总是排队

- 2026-12-24 · 本地验证通过，待空闲切换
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
