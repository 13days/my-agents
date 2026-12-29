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

## 2026-12-29 · eval-tag 回复和工作报告缺少 API 估价

**现象与根因**　检索 eval-tag、publicRate、estimateUsd 和计价明细。此前只匹配部分代理前缀、日期和已知别名，未处理模型末尾的评估标记。单轮和报告均有用量但无法匹配基础价。Codex 的报告已有请求时间，单轮计量和上下文却缺少这个字段，无法判定分时价。历史接口仅按文件时间与大小校验缓存，价格表变化后旧窗口可能不重新取价。

**处置与边界**　[本地价目表](../../../core/model-pricing.js)仅在匹配公开单价时去掉一次末尾的 `-eval-tag`。版本别名 `deepseek-v4.1-flash-1214` 对应 `deepseek-flash`，`gpt-6-2-sol` 对应 `gpt-6.2-sol`。未匹配的名称或不支持的档位不估算。保留原记录名、账号路由和报告手动价格优先级。[Codex 单轮计量](../../../engines/codex/turn-usage.js)沿用记录时间。[会话历史](../../../server.js)将价目表日期加入修订号，旧缓存可重新读取，无需重发提问或改写历史。回退本次提交会恢复原价格匹配规则。

下表为每百万 Token 的美元公开标准价。按现有报告口径统一应用于历史。未计协议价、订阅、免费额度、地区差异、临时优惠和额外工具费用。缓存写入没有单独档位的兼容记录沿用普通输入价。代理模型名称仅作估算依据。

| 原模型与官方价格来源 | 未缓存输入 | 缓存命中 | 输出 |
| --- | ---: | ---: | ---: |
| [Gemini 4 Neon](https://aistudio.google.com/docs/pricing#gemini-4-neon) | 3 | 0.15 | 15 |
| [Gemini 4 Argon、Carbon，全球标准价](https://cloud.google.com/model-garden/pricing?hl=en) | 4 | 0.20 | 20 |
| [Gemini 4 Hydrogen](https://aistudio.google.com/docs/pricing#gemini-4-hydrogen) | 1.50 | 0.075 | 7.50 |
| [GLM-5.3、GLM-5.4](https://docs.z.ai/guides/overview/pricing) | 1.40 | 0.26 | 4.40 |
| [Hy4，按刊例价，未计临时折扣](https://www.tencentcloud.com/document/product/1300/78937) | 0.834 | 0.042 | 2.501 |
| [Kimi K3.1 Pro，5 分钟和 1 小时缓存写入分别为 2 和 4](https://platform.kimi.ai/docs/pricing/chat) | 2 | 0.20 | 10 |
| [Qwen4-Max，国际站](https://www.alibabacloud.com/help/en/model-studio/qwen4-max)及[隐式缓存](https://www.alibabacloud.com/help/en/model-studio/model-routing) | 1.50 | 0.075 | 4.50 |
| [GPT-6.2 Sol，标准短上下文](https://developers.openai.com/api/docs/models/gpt-6.2-sol) | 2 | 0.10 | 10 |
| [DeepSeek V4.1 Flash 1214，高峰 / 非高峰](https://api-docs.deepseek.com/quick_start/pricing/) | 0.30 / 0.15 | 0.006 / 0.003 | 1.20 / 0.60 |

**回归**　修前 5 项失败，覆盖 Claude 实时底栏、Codex 跨峰谷单轮计价、旧缓存、11 个目录别名以及工作报告的手动覆盖。修后两组回归分别通过 173 项和 4 项，打包与差异检查通过。未向模型发起新请求，未核对供应商实际账单。

```sh
node --test --test-concurrency=2 tests/{work-report,claude-stats,chat-stream,codex,codex-history-incremental,codex-native,cluster-server,engine-workspace,history-worker,machine-reports,permission-policy,remote-cli,session-history,panel-language,prompt-sections,panel-theme,chat-insights,chat-actions,chat-window,conversation-state}.test.js
node --test --test-name-pattern='Codex reply footer|Codex detail context usage|Codex completion time|Codex history keeps timestamps|Claude: completed replies show' tests/chat-progress.test.js
npm run test:package
git diff --check
```

## 2026-12-29 · DeepSeek V4.1 Flash 1214 同一单价按别名重复列出

**问题与原因**　检索 deepseek-flash、publicRate、priceDate、feeDetails 和 panel-work-rates。前次修复已能按公开费率计算常用别名，工作报告仍按记录名逐项展示，同一时段会出现同名单价的多行。部分版本拼法未匹配，客户端带快速标记时还会被通用档位判断排除。

**处理范围**　[价目表](../../../core/model-pricing.js)补齐 1214 版本拼法和官方仍接受的旧接口名。Flash 的快速标记不改变[官方美元费率](https://api-docs.deepseek.com/quick_start/pricing/)，按[北京时间规则](https://api-docs.deepseek.com/zh-cn/quick_start/pricing/)区分高峰与空闲。缺少时间时不猜。保留手动覆盖、其他模型规则和原始账单字段。[页面](../../../reports-ui.js)只合并相同官方模型、时段及单价，合计后显示舍入值，保留来源名称。价目表日期的提示说明内置费率随代码发布。手动价格由[所选电脑](../../../core/machine-reports.js)写入[本地数据目录](../../../core/work-rates.js)，无需修改手动配置或原始使用记录。回退本次提交可恢复此前的别名识别与逐行显示。

**回归**　修前新增的费率检查及浏览器合并检查均失败。修后运行上一节列出的两组测试和打包检查，174 项、4 项全部通过，打包通过。覆盖单次请求时间边界、周末和节假日、未知名称、手动覆盖、报告总览与单项费用、375 像素窄屏、键盘触控和三种主题。使用服务返回的计量数据核对，不向供应商发送请求或核实实际扣款。
