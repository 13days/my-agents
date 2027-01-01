# Web 显示「服务器出错（HTTP 503）：节点连接已断开」，执行机却已收到消息

- 日期 / 状态：2026-12-18 · 本地验证通过
- 范围 / 检索词：Web 首发、续接、运行中追加、SSE 断线；`responseError`、`sendChat`、`streamChat`、`delivery`、`not_sent`、`unknown`、`Last-Event-ID`。
- 历史参考：[控制连接假在线](../cluster/2026-12-17-stalled-rpc.md)解释了跨机回执为什么可能丢失，但修复连接不能判断单条输入是否送达。执行机查回执和指定任务回放见[执行侧记录](../execution/2026-12-18-message-receipt.md)。

## 现象与根因

模拟执行机接收后丢失响应：首次请求在 `meta` 前返回 503 或异常结束，页面按发送失败处理并恢复草稿。运行中追加遇到特定 409 时，即使标记为 `unknown`，也会从 `insert` 改成 `queue` 再写一次。根因是前端转换 HTTP 错误时丢掉了 `delivery`，把收不到响应当成没有投递。

另一路误判来自恢复订阅：仅按会话重连可能读到别的任务，404 被当作任务完成。同文历史、后来的活跃任务或旧流先结束，也可能覆盖尚未核实的输入。它们都不能证明原消息的结果。

## 处置与边界

1. [Web 聊天入口](../../../index.html)保留投递标记。明确拒绝时保留错误和原有草稿版本保护。仅原生连接明确返回不支持插入的 `409 + not_sent` 时，允许沿用同一消息 ID 改为排队。
2. 写入结果不明时不回填草稿、不重投。按原执行机和原 `messageId` 只读查回执，最多五次。续接带原会话，首次新建和换机新建不带临时或旧会话；追加限定原 `jobId` 或明确从它续接的代次。相符的输入事件先到时，不让迟到的 HTTP 错误覆盖它。查不到时保留「投递待核对，请勿重复发送」。
3. 已送达不等于已完成。按对应执行机和任务代次只读恢复 SSE，带上最后完整事件的 `Last-Event-ID`；从头回放时按原消息定位，缓存回放中断则丢弃未展示的半批数据。404、代次不符或没有可核实的结果，不切到当前活跃任务，不显示成功。旧订阅先结束时仍等追加回执，普通 202 仅含消息 ID 时沿用原代次。
4. [面板交互约定](../../panel-design.md)沿用原有回复和状态区。核对只在当前页面内有限次进行，不提供跨刷新持久发件箱。旧服务不支持查询时保持待核对；不可通过重发验证。若要回退面板，须保留未知写入禁止重投的保护。

## 回归与防复发

[投递隔离用例](../../../tests/chat-delivery.test.js)使用模拟 HTTP、SSE 和定时器运行实际前端函数。旧实现首批 11 项均失败，包含未知追加出现两次 POST、恢复缺少任务代次、错误替换为另一任务。后续用例分别复现同文误匹配、无关 202 切换订阅、旧流先结束时漏读或误报完成。修复后 19 项通过，断言写入次数、消息和代次、游标、草稿及中英日提示。

在可加载 Playwright 且 `CHAT_WINDOW_CHROME` 指向本机 Chrome 的环境执行：

```sh
node --test --test-concurrency=1 --test-reporter=spec \
  tests/chat-{delivery,direct-send,navigation-cache,stop,history-follow,drafts,model-picker,permissions,actions,code,insights,window,timeline,launch,projects,photo-picker}.test.js \
  tests/{panel-language,panel-theme,frontend-engines}.test.js
node --test --test-reporter=spec tests/cluster-peer.test.js tests/remote-node.test.js
```

前端组合 133/133（含上述 19 项），历史节点回归复测 53/53，均无跳过。浏览器使用模拟接口，未连接生产面板或真实执行机，未验证线上跨机故障。

## 后续处置（发生时按日期追加）

- 2027-01-01 · [启动拒绝和迟到回执](../execution/2027-01-01-codex-startup-receipt.md)替代上文五次后固定提示的行为。可见页面低频只读恢复；不再将等待状态写入回答，无法判断时仍不重发。

- 2026-12-20 · 原消息已收到，但切回会话时排队项带有虚假耗时，或接入运行中任务只显示等待处理，见[观察中断和排队状态](2026-12-20-chat-observer-resume.md)。无需补发消息。
