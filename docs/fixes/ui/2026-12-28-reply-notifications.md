# 面板回复完成后缺少可点击的系统通知

- 2026-12-28 · 本地功能验证通过。
- 检索词包括回复完成、Notification、chat/status、turnOutcome、详情页和已读提醒。
- [绿点复发](2026-12-23-session-task-indicator.md)和[准备状态误关联](../execution/2026-12-24-session-preparation-identity.md)说明目录或代理空闲不足以确认一轮成功。[原生进度](2026-12-24-claude-live-progress.md)区分了工具返回与整轮完成。

## 现象与根因

会话列表能标记后台结束，切换页面或隐藏标签页时，列表轮询会暂停。单靠该列表既可能漏掉短回复，也无法区分停止、重试、单条命令结束和真正的回复完成。

## 处置与边界

1. [会话管理器](../../../core/session-manager.js)只给仍待结束的托管输入生成一次成功通知。过滤打断、取消、失败、投递不明、合并输入的中间结果及无答复标记。仅在内存保留临时标识、引擎、会话标识和时间，不保存正文。[活动接口](../../../server.js)在面板主人可见的节点信息中返回最近两分钟最多 64 条记录，旧节点缺少该字段时跳过。
2. [浏览器端](../../../panel/reply-notifications.js)默认关闭。开启时在用户操作里申请权限，前台对话页沿用状态采样，后台和其他页面补充只读查询。分屏由外层页面处理。同源标签页使用浏览器锁和有限的已处理标识去重，优先让前台页面判断是否正在查看。通知不会代替已读判断。点击通知通过[原路由](../../../index.html)打开会话详情。
3. 隐藏页面可能受浏览器节流影响。关闭全部面板后没有常驻推送。系统卡片受操作系统和站点权限控制，拒绝或不支持时回退到页面提醒。仅观察外部代理请求的终端不生成通知。用户可随时关闭，回退整次提交无需迁移原会话。

## 回归与防复发

修前复现缺少通知设置、完成记录和跨机转发。[执行端](../../../tests/session-manager.test.js)验证成功、重复、失败、打断和过期。[状态采样](../../../tests/chat-stop.test.js)验证跨节点兼容。[浏览器](../../../tests/reply-notifications.test.js)用模拟通知验证授权时机、两页去重、仅后台、关闭、隐私、拒绝授权时的窄屏卡片和键盘跳转。首次多标签测试将权限错误地按页面隔离，改为同源共享模拟授权后通过。另用隔离面板和模拟 Claude CLI 检查从提交到完成、通知、点击详情的完整流程。未改用户浏览器授权，未实测操作系统原生横幅。

```sh
node --test tests/{reply-notifications,session-manager,chat-stop,session-task-status}.test.js
node --test --test-concurrency=1 tests/{chat-delivery,chat-job,chat-stream,conversation-state,navigation,panel-language,frontend-engines,chat-navigation-cache,chat-history-follow,split-workspace,component-update}.test.js
npm run test:package
git diff --check
```

实际验证中，三项通知浏览器测试全部通过。综合回归首次 195 项通过、6 项浏览器用例待启用、1 项热更检查在等待期满时仍处于 restarting。启用 Chromium 后绿点回归 11 项中有一项首次加载超时，单独重跑通过。独立延长热更检查的等待时间后，用同样的断言验证通过。打包检查最初出现 fetch failed，独立禁用连接复用后验证通过。未改动发布程序或放宽仓库中的等待上限。

### 2026-12-28 · 打包和发布复测

高负载下热更新和桌面列表的原始测试各自重跑通过。综合回归 202 项（计入补跑），通知浏览器测试 3 项。提交钩子首次扫描超时，在隔离工作树复原相同的暂存差异，重新调用同一检测器通过。预览入口已确认加载通知脚本。

打包脚本同步调用 CLI 后的 HTTP 请求多次报 fetch failed。独立关闭连接复用后检查通过，因此只在[打包检查](../../../scripts/check-package.js)中对临时面板发出短连接请求，避免阻塞后复用已关闭的连接。标准 npm run test:package 复测通过，新增脚本已随包发布到测试目录并逐字节核验。此调整不影响运行中面板的连接策略。
