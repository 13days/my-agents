# Codex 详情的「上下文用量」提示此机器暂无匹配的模型请求

- 2026-12-24 · 本地回归通过。
- 范围包括会话详情、contextUsage、history.document、token_count、token_usage_record 和 model_context_window。
- [答复用量](2026-12-24-codex-reply-usage.md)处理单轮请求费用，详情入口仍独立查询代理记录。检索“暂无匹配的模型请求”和“当前窗口占用率”未发现同根因修复。

## 现象与根因

本机浏览器点击「上下文用量」，只请求了 inspector。代理没有采集到该会话，页面同时提示没有请求、没有窗口或压缩阈值。相同会话的 Codex 原生记录已有最近一次用量、窗口容量和线程累计量。观察到压缩后最近一次用量下降，线程累计用量仍包含压缩请求。把累计消耗除以窗口大小或把窗口容量当作压缩阈值都会误导用户。

## 处置与边界

- [详情入口](../../../chat-insights.js)按点击读取执行机的原生用量，校验会话、引擎和执行机。最近一次上报量和窗口容量用于计算比例。未上报容量时只给已知数量。另列该原生线程累计量、输入、命中、输出、推理和可完整估算的 API 费用。无原生数据时沿用同会话代理记录，其他引擎保持原逻辑。
- [会话接口](../../../server.js)沿用 sessions.get 授权与原执行机 history.document 路由。专用视图只返回标识和用量摘要。[历史读取](../../../engines/codex/sessions.js)在工作线程中按需增量扫描计量记录，跳过消息、图片和工具输出，最多缓存四条会话。[统计](../../../engines/codex/turn-usage.js)分开保存上下文快照与线程计数，不把两套累计值相加。若所有计价请求与线程输入输出无法核平，省略估价。
- 不写历史，不开启代理采集，不改变模型设置。退回本次提交后恢复原有诊断入口，无需数据迁移。

## 回归与防复发

修改前四项检查均失败。浏览器复现原提示，跨机详情缺少用量字段，本机没有对应读取函数。修复后覆盖无代理、重复点击、仅有部分字段、确实为零、异常计数、压缩、增量与截断、跨机读取、同会话捕获回退、窄屏和大字号。临时截图脚本最初按消息列表路径断言请求，已纠正为详情接口。未使用实体手机或外部付费模型。

使用 Node 24、Playwright 和 Chromium。[历史读取](../../../tests/codex-history-incremental.test.js)等 179 项、[浏览器](../../../tests/chat-progress.test.js)六项和[三节点](../../../tests/cluster-server.test.js)一项通过，无跳过。最终调整后重跑四项复现测试、安装包与差异检查均通过。

```sh
node --test --test-concurrency=2 tests/{codex-history-incremental,codex,codex-native,chat-insights,chat-actions,session-history,session-history-recovery,session-replay,history-worker,remote-node,permission-policy,panel-theme,panel-language,remote-cli,chat-drafts,conversation-state,reply-tasks}.test.js
node --test --test-name-pattern='detail context usage|Codex reply footer|Codex memory citations|Codex queues first|hot refresh keeps|Codex composer keeps' tests/chat-progress.test.js
node --test --test-concurrency=1 --test-name-pattern='context usage|three real isolated' tests/{codex-history-incremental,chat-progress,cluster-server}.test.js
npm run test:package
git diff --check
```
