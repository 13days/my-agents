# 私有代理名称和计价别名出现在示例、测试或内置规则中

- 2026-12-29 · 本机隔离测试通过。
- 检索词包括 publicRate、resolveModel、envExample、计价后缀和模型映射。[工作报告计价](../data/2026-12-24-work-report-pricing.md)解决了不同名称下的估算，未隔离特定部署的命名规则。

## 现象与根因

计价逻辑曾直接匹配特定后缀，示例和测试使用了与真实配置重名的字符串。即便配置文件留在本机，示例、断言和文档也可能随源码发布。

## 处置与边界

[计价模块](../../../core/model-pricing.js)启动时读取本机面板数据目录中的可选规则，支持字面后缀和精确名称映射。规则无效时保留公开价目表，警告不输出文件内容。修改时间参与历史缓存校验。配置只影响估算，未改用户的实际路由、凭据和手动覆盖价。格式见[配置说明](../../remote-cli.md)。

网页示例、测试、文档使用虚构值。检查当前 Git 快照及打包内容，不在代码中另建真实名称黑名单。已有 Git 历史不随普通提交消失。本地停用规则可移走该文件后重启，私有别名可能不再计价。

## 回归与防复发

修前本机自定义后缀、模拟别名和网页占位配置检查失败。修后用隔离目录覆盖缺失配置、错误配置、最长后缀、流式用量、历史、手动覆盖和跨时段计价。对照现有工作报告中的公开单价及档位，未改原始使用记录，未向模型发起新请求。运行以下两组 Node 检查，分别通过 301 项和 4 项。另通过 6 项状态栏检查和打包检查。

```sh
node --test --test-concurrency=2 tests/{work-report,account-model-picker,proxy-router,proxy-observation,account-pool,claude-stats,chat-stream,codex,codex-history-incremental,codex-native,cluster-server,engine-workspace,history-worker,machine-reports,permission-policy,remote-cli,session-history,panel-language,prompt-sections,panel-theme,chat-insights,chat-actions,chat-window,conversation-state}.test.js
node --test --test-name-pattern='Codex reply footer|Codex detail context usage|Codex completion time|Codex history keeps timestamps|Claude: completed replies show' tests/chat-progress.test.js
python3 -B tests/proxy-statusline.test.py
npm run test:package
```
