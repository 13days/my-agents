# 协作会话撤销后，等待中的输入仍可能继续提交

- 日期 / 状态：2026-12-20 · 本地验证通过（功能开发阶段，未部署）
- 范围 / 检索词：`collaboration`、`continueInput`、`beforeSubmit`、`nativeAttached`、`Missing expected rejection`。
- 历史参考：[原执行机自治](../execution/2026-12-05-session-owner.md)和[旧执行器交接](../execution/2026-12-18-legacy-executor-handoff.md)要求核验执行位置和原连接，不能替代单成员授权检查。

## 现象与根因

原位置授权只覆盖重开连接的一部分流程。开发测试给存活连接传入拒绝回调，原实现未拒绝。异步打开引擎期间还可能发生撤销、过期或终端接管。仅在点击批准时验证，不能代表实际提交时仍有权发言。

## 处置与边界

[授权服务](../../../core/collaboration/service.js)先落盘 `sending`，再由[执行桥](../../../core/collaboration/session.js)绑定原会话、代次、目录和工作区。[任务管理器](../../../core/session-manager.js)在复用连接时、重开前和打开后同步调用内部守卫。禁止向原生终端提交。迟到的回执不能复活已撤销的成员。撤销不撤回已交给执行器的输入。回退需要同时停用协作发言，不能仅移除守卫。

## 回归与防复发

`node --test tests/session-manager.test.js tests/collaboration.test.js tests/collaboration-server.test.js`。修前 `guarded continuation` 报 `Missing expected rejection`；修后存活连接、等待打开、终端接管和撤销竞态通过。双面板用环回地址和模拟模型验证，无生产会话或真实跨机验证。关联：[重启后原代次定位](../execution/2026-12-20-collaboration-resume.md)。

## 后续处置（发生时按日期追加）

- 2026-12-21 · 本地验证通过：模拟本机授权记录丢失状态，原读分支排除邀请和待确认后默认放行，测试报 `Missing expected rejection`。改为只允许明确 `active` 且角色已知的成员读取；同意加入需提供有效且匹配的短码。异常记录不能用来推断对方已获批准。

### 2026-12-21 · 加入时授予直发权限，执行前复核

原有「协作」只能提出待审文字，主人批准加入后仍要审批每条消息。旧测试专门保证此行为，未覆盖主人一次授权、成员持续发言的需求。先补[授权回归](../../../tests/collaboration.test.js)和[双面板回归](../../../tests/collaboration-server.test.js)，旧实现的三项直发测试和直连、中继两个端到端用例均失败。

[网页](../../../panel/collaboration.js)对协作申请说明工具及额度风险，核对身份后在批准请求中显式允许直发。只读、旧记录和未指定直发的 API 调用均不扩大授权。[执行机](../../../core/collaboration/service.js)只从本机生效的成员记录判断是否直发。[集群内](../../../core/collaboration/cluster.js)只有所有者能按成员切换，访客不能指定策略。直发与逐条批准共用投递前复核，直发还绑定授权变更标识。关闭再开启不放行旧准备，已入队消息不召回，待审消息不自动执行。未知回执仅核实，禁止重投。另见[原任务定位](../execution/2026-12-20-collaboration-resume.md)。

回退前在原执行机关闭直发或撤销对应授权，核对在途状态，再一并回退服务、集群路由、界面和目录。不要直接改授权文件，旧程序可能保留直发字段，后续升级前须核对。

本地验证通过。使用 Node 24、Playwright 和 Chrome，设置 `CHAT_WINDOW_CHROME` 后运行以下回归。

```sh
node --test --test-concurrency=2 tests/collaboration*.test.js tests/{panel-theme,panel-language,panel-updates,split-workspace,remote-cli,session-manager,feishu-gateway,component-update,cluster,cluster-server,cluster-peer,direct-agent-jobs,account-transport,process-isolation,execution-read,rpc-chunks}.test.js tests/{session-library,session-list,session-links,chat-search,chat-projects,chat-launch,chat-code,mermaid-markdown,web-preview-address,chat-navigation-cache,chat-window,chat-history-follow,chat-actions,chat-direct-send,chat-input,session-replay,session-tags}.test.js
node --test --test-concurrency=2 tests/{frontend-im-receivers,chat-model-picker,session-history,session-rename,session-pins,session-previews,session-directory,session-titles,session-merge,chat-stream}.test.js
npm run test:package
git diff --check
```

两组共 433 + 78 项通过，无跳过。打包和差异检查通过。另用 Chrome 在十种主题、中英日、四组视口和字号检查 840 组布局，未见横向溢出。覆盖独立执行守护、同集群其他面板控制、直连和中继、只读拒绝、重复请求、授权变更和未知投递。测试使用隔离数据和模拟引擎，没有用实体手机或生产会话发送测试指令。
