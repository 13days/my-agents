# 工作报告整列无单价，Codex 分叉继承累计 Token 导致重复估算

- 2026-12-24 · 本地回归和隔离历史重算通过。
- 检索词包括 workReport、usageDays、costOf、thread_token_usage、计价明细和无单价。
- [单轮用量](../ui/2026-12-24-codex-reply-usage.md)已有逐请求计价，但工作报告按天汇总后才找手动价格。[上下文用量](../ui/2026-12-24-codex-context-usage.md)描述原生线程快照，分叉可能包含来源会话的前缀。[Claude 统计](2026-12-20-claude-live-usage.md)的文件刷新和流式去重仍需保留。

## 现象与根因

在本机近七天报告中，有用量的会话全部显示无单价。Codex 分支只识别用户覆盖值，Claude Code 分支只匹配少数模型名。代理兼容名称、分时价、长输入和快速档没有进入计算。旧实现还会把分叉首次出现的累计快照从零开始做差，把继承的用量再次归给新会话。按天汇总后无法判断单次请求是否进入长上下文档。

## 处置与边界

- [本地价目表](../../../core/model-pricing.js)按记录的模型名或已知别名匹配，保留原名供核对。公开价格按表中日期统一应用于历史，未覆盖协议折扣、订阅额度、附加工具和区域费用。模型配置或代理别名不能证明最终计费路由。工作报告内手动价优先，恢复默认后重新使用内置价。
- [Codex](../../../engines/codex/sessions.js)先识别每次响应的 usage，再按 UTC 日期、模型和档位汇总。首选当轮原生请求记录，按响应标识去重，保留压缩的实际请求。旧格式按快照增量回退。分叉首次累计不作新请求，继承量无法分离时不猜。无可靠档位、异常增量和缓存写入保留期不明的原生记录不补造单价。
- [Claude Code](../../../engines/claude/stats.js)先对流式和复制的请求去重。未缓存输入、命中、写入、输出分别计价。Anthropic 的 5 分钟和 1 小时写入区分单价。兼容接口没有对应的写入价时，用普通输入价作参考。推理量已含在输出内。配置和预算阈值未修改，既有用量提醒会使用新的估算金额。
- [报告](../../../core/work-report.js)按当前筛选范围聚合，分页前计算总数及费用。未知价格的 Token 保留，部分估算与真实零值分开显示。[页面](../../../reports-ui.js)支持展开整个范围或单条会话的明细，原始金额相加后才舍入。回退该提交即可恢复旧行为，无需改写原始会话和手动价格。

### 公开价格来源

[OpenAI 模型费率与长上下文](https://developers.openai.com/api/docs/pricing)、[Fast](https://developers.openai.com/api/docs/guides/fast-mode)、[GPT-6.2 Astra](https://developers.openai.com/api/docs/models/gpt-6.2-astra)、[GPT-6.1 Sol](https://developers.openai.com/api/docs/models/gpt-6.1-sol)、[GPT-5.6 Sol](https://developers.openai.com/api/docs/models/gpt-5.6-sol)、[GPT-5.5](https://developers.openai.com/api/docs/models/gpt-5.5) 和 [GPT-5.4](https://developers.openai.com/api/docs/models/gpt-5.4)。
[Anthropic 缓存与模型定价](https://platform.claude.com/docs/en/about-claude/pricing)、[Google Gemini Neon](https://ai.google.dev/gemini-api/docs/pricing#gemini-4-neon) 和 [DeepSeek 峰谷定价](https://api-docs.deepseek.com/quick_start/pricing/)。
DeepSeek 使用记录时间计算 UTC 时段，结合国务院 [2026 年](https://www.beijing.gov.cn/zhengce/zhengcefagui/202511/t20251104_4258873.html) 和 [2027 年](https://www.forestry.gov.cn/lyj/1/szxx/20261105/695102.html) 假期表。超出日历覆盖范围且无法判定峰谷时不估价。更新价目表时同时核对别名、日期、时段和测试边界。

## 回归与防复发

[工作报告](../../../tests/work-report.test.js)修前缺少公开计价和手动覆盖回退，[Codex](../../../tests/codex-history-incremental.test.js)将 20 万实际输入计成了 420 万，[Claude](../../../tests/claude-stats.test.js)不能识别代理别名。初版实现与增量文件读取器共用了 pending 字段，已改为独立缓存。微小费用累加还触发严格相等断言，已恢复按单价乘以数量汇总后换算为美元。

浏览器覆盖单条与汇总明细、输入档位、手动覆盖、恢复默认、未知模型、窄屏、主题和键盘。隔离重算覆盖近 7 天、30 天和全部历史。对不再变化的会话独立逐请求复算，核对输入、命中、输出和费用。未向模型发送请求或修改真实费率配置。

```sh
node --test --test-concurrency=2 tests/{work-report,claude-stats,codex,codex-history-incremental,codex-native,cluster-server,engine-workspace,history-worker,machine-reports,permission-policy,remote-cli,session-history,panel-language,prompt-sections,panel-theme,chat-insights,chat-actions,chat-window,conversation-state}.test.js
node --test --test-name-pattern='Codex reply footer|Codex detail context usage|Codex completion time|Codex history keeps timestamps' tests/chat-progress.test.js
npm run test:package
git diff --check
```

两组回归分别为 132 项、4 项，合计 136 项全部通过，无跳过。打包与差异检查通过。独立核对 52 条已结束且有用量的会话，共 6,864 笔计量记录，数量和金额逐项相符。运行中的会话因计数持续变化，未纳入固定数值比对。
