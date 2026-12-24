# Codex 回复缺少本轮模型、Token 和参考费用

- 2026-12-24 · 本地验证，供本机预览。
- 范围包括 codexUsage、token_usage_record、turn_token_usage、token_count、thread_settings_applied。
- [回复折叠](2026-12-24-codex-turn-display.md)引入答复操作区。[记忆引用](2026-12-24-codex-memory-citation.md)仍按原策略清理可见文字。常用面板当时未加载过滤提交，和预览面板的版本不同。

## 现象与根因

操作区只有复制、引用、分叉和旁支提问。旧面板未按回复读取用量。续接会话时 CLI 结束事件中的 usage 可以包含整个线程的累计量，直接用于单次答复会重复统计。缓存命中和推理量分别已包含在输入和输出中。压缩还可能出现在本轮用户输入写入之前。

## 处置与边界

[每轮用量](../../../engines/codex/turn-usage.js)以带轮次标识的原生记录为准，同一轮按请求增量累计，旧记录仅有线程快照时用差额。重复快照不会重新计入。历史分页与[运行中观察](../../../engines/codex/rollout.js)共用计算规则。模型优先用用量记录中的名称，其次用设置值。原有 CLI 字段和工作报告参考价保持原样。

[答复下方](../../../chat-actions.js)显示模型、输入加输出及可计算的 API 估价。展开查看缓存命中和推理明细。单价取自 [OpenAI API 价格表](https://developers.openai.com/api/docs/pricing) 和 [GPT-6.2 Astra](https://developers.openai.com/api/docs/models/gpt-6.2-astra)。按每次请求含缓存输入是否超过 272,000 选择长短档。采用公开 Standard 和 Fast 计价，未计工具、地区、企业协议和订阅抵扣。缺少可信定价的模型和特殊计费记录省略金额。回退预览提交不修改原生记录。

## 回归与防复发

修前[增量历史测试](../../../tests/codex-history-incremental.test.js)缺失本轮字段，[浏览器回归](../../../tests/chat-progress.test.js)只有操作按钮。修后覆盖跨轮累计、重复记录、预压缩、过期轮次、单次长短请求、Fast、未知模型、分页、语言和窄屏。补充原生记录时曾把旧格式累计量用于单请求校验，旧记录的单价用例检出并修正。核对本机一轮历史，逐次相加与最终轮次记录相同。真实 CLI 和本地模拟模型连续两轮用量独立，未接入实际计费。另见[截图引用](2026-12-24-codex-image-references.md)。

使用 Node 24、Playwright 和 Chromium。首轮综合检查 263 项通过，无跳过。补充原生计量用例后，Codex 和多语言等 55 项通过。打包和 Git 差异检查通过。

```sh
node --test --test-concurrency=1 tests/{chat-progress,chat-photo-picker,chat-drafts,chat-actions,chat-model-picker,chat-delivery,chat-input,chat-insights,chat-window,codex-history-incremental,codex,codex-native,conversation-state,panel-language,panel-theme,permission-policy,remote-cli}.test.js
npm run test:package
git diff --check
```

末次复测期间，Claude 移动端“仅已确认输出轮动画”用例一度失败，单独连续运行三次均通过，未据此变更 Claude 的执行或展示逻辑。

末次复测 184 项中 183 项首次通过。上述用例补充 DOM 和可见文字的双重断言后转绿，见[观察时机复测](2026-12-20-chat-observer-resume.md)。预览版回读到同一版本的网页和执行进程。只读核对截图对应的历史答复，正文保持完整，记忆引用不显示，已结束的后台命令没有独立底栏，模型、用量、估价和展开明细与逐次汇总一致。
