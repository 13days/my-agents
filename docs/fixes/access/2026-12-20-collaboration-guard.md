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
