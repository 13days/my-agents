# Superagent 输入能力缺失与会话不同步

2026-12-29 · 本地验证通过。检索 Superagent、chat-form、会话路由、任务完成。此前的[即时推荐](2026-12-29-superagent-instant-candidates.md)解决等待模型时的空白，尚未复用聊天表单。

## 现象与根因

独立文本框隐藏了普通输入框，不能传图和选择执行设置。选定候选仅改文字，直到投递才打开会话。多个来源还会重复展示同一去向。

## 处置与边界

[工作区](../../../panel/superagent.js)挂入[聊天表单](../../../index.html)，复用输入、设置、缓存和任务未读状态。按会话去重并区分证据来源，匹配级别不代表统计概率。切换前预取，保留输入和图片，目标存在其他草稿时停止迁移。手选锁定，输入变化取消旧读取。回滚可反向提交。没有修改执行协议或远程权限。

## 回归与防复发

[推荐测试](../../../tests/superagent.test.js)修前缺少合并方法、页面仍有独立输入框，两项失败。设置 CHAT_WINDOW_CHROME 并提供 Playwright 后运行 node --test tests/{superagent,session-task-status,chat-drafts,remote-cli,chat-insights}.test.js，46 项通过。覆盖带图切换、未读结果跳转、慢响应与过期候选、手选锁定、模拟提交。npm run test:package 通过。桌面和手机宽度检查使用 Chrome，未在真机验证输入法，未向真实会话投递消息。

## 2026-12-29 · 输入复用后的独立页面测试

合并验证中，Enter、Control + Enter 和导航缓存的 7 个用例报 `superagent is not defined`。两个测试只加载了局部页面函数，缺少普通会话下隐藏推荐区的行为。为[输入用例](../../../tests/chat-model-picker.test.js)补上同模式转交发送，为[导航缓存](../../../tests/chat-navigation-cache.test.js)补上隐藏时挂载无操作。真实页面逻辑、投递断言和缓存断言保持不变。复测 `node --test --test-concurrency=2 tests/{chat-model-picker,chat-navigation-cache,superagent,session-task-status}.test.js` 共 55 项通过，无跳过。
