# 后台命令被算作子 Agent，子任务列表重复显示环境变量

- 日期 / 状态：2026-12-21 · 本地验证通过
- 范围 / 检索词：replyTasks、reply-commands、reply-tasks、子任务数量、后台命令、子 Agent、工具调用
- 历史参考：[Codex 后台事件](2026-12-21-codex-background-tasks.md)补齐了命令和子 Agent 的状态。[启动回执](2026-12-18-subtask-progress.md)和[会话回放](2026-12-18-chat-replay-followup.md)的归属与终态规则仍适用。

## 现象与根因

一轮只有 28 条后台命令，页面却显示 28 个子任务，用户很难分辨是否有独立 Agent。原记录中的 28 个进程编号各不相同，工具关联记录与独立状态均已带有类型。问题出在显示层把它们合并计数，并把带环境设置的命令开头当作标题。之前的测试也沿用了这个分组假设。

## 处置与边界

[回复渲染](../../../chat-insights.js)按已记录的类型分组。命令位于正文前的工具区，和工具调用独立展开。子 Agent 在正文下方，监控与规划保持原位置。命令全部结束后收起只显示数量，展开可核实失败项。命令列表限制高度，单条详情里保留可用的指令、时间、退出码和结果。程序名仅用于展示，无法识别时使用通用标题。两组独立记录展开状态，复用原有计时器和订阅，未增加轮询或改变执行权、历史数据与授权。

[面板](../../../index.html)同时处理后台事件先到、工具稍后出现的顺序，以及重连和历史替换后的状态更新。回滚本次展示变更可恢复原布局，不需迁移记录或重新执行命令。

## 回归与防复发

修改前，[页面测试](../../../tests/chat-progress.test.js)与[回复测试](../../../tests/reply-tasks.test.js)复现仅命令时仍出现子任务、命令与 Agent 混算。首版窄屏将数量截断，补了标题宽度和触控检查。修正测试页面的会话挂载、展开事件等待与折叠状态断言。浏览器覆盖历史命令、实时混合、Claude 回放、晚到的完成通知、独立展开、键盘、触屏、明暗与手帐和玻璃主题，以及中英日和窄屏大字。另从历史提取同一轮的活动类型与命令字段，用模拟正文和工具列表回放，核对 28 条命令、0 个子 Agent，展开显示 26 条完成及 2 条失败。未重放业务请求。

配置 Playwright 和 Chrome，运行 `node --test --test-concurrency=2 tests/chat*.test.js tests/{reply-tasks,codex,codex-native,codex-history-incremental,session-history,session-history-recovery,claude-relay-message}.test.js`，220 项全部通过，无跳过。`npm run test:package` 与 `git diff --check` 通过。尚未在生产环境派发新的并行工作。

## 后续处置

- 2026-12-21 · 首次推送后，macOS 的 Node 22、24 浏览器测试在活动行刚出现时读到空的 `innerText`。仅等待元素有尺寸无法保证启用 `content-visibility: auto` 的回复已经绘出文字。原先只在正文上分别检查 DOM 和显示内容。[移动端测试](../../../tests/chat-progress.test.js)现在对两组标题也先检查 DOM，再等待实际绘制文字，仍逐项断言名称、状态和隐私边界。未更改线上渲染逻辑。上面的 220 项回归和包检查再次通过，手机详情、28 条历史命令与混合任务用例另连续运行 5 轮全部通过。

- 2026-12-21 · 后台命令移至回复底部，本地验证通过。上一版将命令摘要插到正文前，浏览器默认三角、活动圆点、工具和模型在同一行，展开详情还会挤走正文。旧回归固定了这一顺序。[回复渲染](../../../chat-insights.js)将命令放在正文和主进度之后，和子 Agent 分开折叠。[活动样式](../../../chat-insights.css)复用状态点、末端箭头和触控尺寸，窄屏时状态另起一行。[工具栏](../../../panel.css)保留触控高度，模型名可整体换行。仅调整显示，接口、权限、活动计数和订阅保持不变。回退页面、脚本与样式即可还原原布局。
- [页面回归](../../../tests/chat-progress.test.js)修前复现历史和实时位置错误及重复指示符。首次复测发现全屏按钮可插在正文与活动之间，改按相对顺序检查。320px、150% 字号另复现标题和模型名断行，补充检查后修复。启用 Playwright 和 Chrome 运行 `node --test --test-concurrency=2 tests/chat*.test.js tests/{reply-tasks,codex,codex-native,codex-history-incremental,session-history,session-history-recovery,claude-relay-message,panel-theme,panel-language,split-workspace,session-library}.test.js`，242 项通过，无跳过。打包检查通过。浏览器用模拟事件验证，未在实体手机上测试。

- 2026-12-21 · `d371b4e` 的 macOS Node 22 检查在 Claude 重开后读取耗时得到空串。之前只保护了首屏正文和两组活动标题。原生历史刷新会再次替换整条回复，逐帧观察到新记录和 DOM 中均已保留 70 秒，首个渲染帧的可见文字仍为空。[回放测试](../../../tests/chat-progress.test.js)现在在刷新后立即检查原始耗时，分别验证耗时和命令状态的 DOM 与实际显示。与[旧版刷新丢时长](2026-12-18-chat-replay-followup.md)的根因不同。未修改运行时代码。单例连续三次及上述 242 项回归通过。

- 2026-12-21 · 分组和计数不变。列表只有「命令」的原因与修复见[后台命令标题](2026-12-21-command-titles.md)。长环境设置可能超过标题截取长度。

## 2026-12-24 · 后台命令全部结束后仍在回复底部占位

原分组按活动类型区分命令和子 Agent，没有按终态区分待跟踪的活动和已经确定的结果。旧版把全部命令放到文末，[Codex 折叠版](2026-12-24-codex-turn-display.md)虽将入口移到执行过程内，仍额外保留「后台命令」整组。核对同一轮真实记录，实时事件有 20 次工具调用，原生历史有 23 次调用，另有 3 个带终态的独立命令进程。两套调用标识不同，无法用数量差、顺序、命令字符串或标准输出中的数字推断具体关联。

[回复组件](../../../chat-insights.js)按每条命令的终态分流，最后一条结束时移除旧入口。运行中和结果待确认的命令继续跟踪。任务有明确启动工具时，[工具明细](../../../index.html)保留原调用和输出，直接附上完成结果；独立回报在同轮用稳定的活动标识单独归档，不计入原调用数和模型统计，不改消息序号或存储。保留用户已打开的详情，失败、取消、中断和超时仍可核对。完整内容按需用纯文本展示，摘要沿用[命令标题规则](2026-12-21-command-titles.md)。回退页面、脚本和样式即可恢复原有展示，无需重跑任务。

[浏览器用例](../../../tests/chat-progress.test.js)修前复现全部结束后仍有列表、混合状态下已结束命令仍被计数。覆盖实时和历史、乱序及晚到回报、重复完成、未确认、带有失败的 28 条记录、长命令、语言切换、窄屏和键盘触控。首次复测在模拟手机上读到 10 秒，超出了旧用例写死的 6 到 9 秒，现核对真实起点并以测试读取时刻为上限。详情检查等待延迟加载的输出可见。使用模拟事件和桌面浏览器，未在实体手机上测试。

配置 Playwright 和 Chromium 后运行以下回归。综合检查 222 项中 221 项通过，唯一的[聊天搜索测试](../../../tests/chat-search.test.js)在旧消息定位时超时。在改动前的页面也复现了搜索失败，观察到定时刷新把测试专用的更早一页替换到当前对话，覆盖新加入的测试消息。仅修正模拟接口，将当前会话的轮询与旧页查询分开，保留原断言和超时时间，单独重跑通过。打包及差异检查通过。改动仅供本地预览。

```sh
node --test --test-concurrency=1 tests/{chat-progress,chat-insights,chat-actions,chat-delivery,chat-window,chat-history-follow,chat-navigation-cache,chat-search,chat-stream,chat-timeline,reply-tasks,conversation-state,codex,codex-native,codex-history-incremental,session-history,session-history-recovery,panel-theme,panel-language,split-workspace,permission-policy}.test.js
node --test tests/chat-search.test.js
npm run test:package
git diff --check
```
