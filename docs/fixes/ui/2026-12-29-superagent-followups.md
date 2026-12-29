# Superagent 短追问误切旧会话，模型返回后反复切换

2026-12-29 · 本地验证通过。检索 Superagent、候选、Tab 补全。[工作区](2026-12-29-superagent-workspace.md)已能预取页面和丢弃过期请求，但同一输入内不同推荐来源仍会争抢当前会话。

## 现象与根因

常见进度问句中的短词可以命中陈旧任务。普通关键词和模型都具备切换权限，第二个结果回来会再次替换会话，继续打字又清掉模型决定。

## 处置与边界

[浏览器](../../../panel/superagent.js)将弱命中留在候选区，常见追问优先考虑当前与近期任务，已切换的去向在追加输入期间保持稳定。[模型路由](../../../core/superagent.js)保留近期候选并附带活跃时间与运行标记。增加独立的下一句预测，复用原权限与模型，无投递操作，模型不可用时部分场景提供本地建议。可反向提交回滚。

## 回归与防复发

修前[单测](../../../tests/superagent.test.js)缺少去向稳定判断和建议模式。[浏览器测试](../../../tests/session-task-status.test.js)覆盖 Tab 只填入、简短进度追问、延迟加载和手选锁定。启用 Playwright 与 CHAT_WINDOW_CHROME 运行 node --test tests/{superagent,session-task-status,chat-drafts,remote-cli,chat-insights}.test.js。模拟模型回复不代表真实路由准确率，未在真机测试触屏。
