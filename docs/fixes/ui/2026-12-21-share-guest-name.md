# 点开分享链接后，名字格式错误导致加入表单消失

- 日期 / 状态：2026-12-21 · 本地验证通过（分享链接开发回归）
- 范围 / 检索词：`openShare`、`joinForm`、`nickname`、方括号、确认加入。
- 历史参考：[共享标题误用名字限制](../access/2026-12-20-collaboration-label.md)是标题校验问题，本例是访客名字在前端缺少对应校验，不能放宽服务端规则。

## 现象与根因

确认页打开时已移除地址栏里的邀请片段。原实现只检查名字是否为空，带方括号的名字也发起了加入请求。服务端会拒绝这种名字，通用错误处理会清空确认页，访客无法就地更正。

## 处置与边界

[两个加入入口](../../../panel/collaboration.js)共用名字校验，在提交前拦截方括号、换行和控制字符，聚焦输入框并允许修改。不缓存链接，不放宽[服务端规则](../../../core/collaboration/service.js)。真正提交后回执未知时先核对「分享」记录，不恢复可重复发送的按钮。若回退新入口，需保留服务端限制。

## 回归与防复发

配置 Playwright 与 `CHAT_WINDOW_CHROME`，运行 `node --test tests/collaboration-ui.test.js tests/collaboration-server.test.js`。修前[就地更正用例](../../../tests/collaboration-ui.test.js)期望零次加入，实际一次。修后非法名字不发请求，更正后只发一次，模拟丢回执和断线恢复不重投；[直连与中继双面板](../../../tests/collaboration-server.test.js)均验证默认名字可以直接确认。仅用隔离面板和模拟模型，未用生产会话发邀请。
