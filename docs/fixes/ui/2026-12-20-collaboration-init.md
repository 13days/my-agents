# 协作初始化混入更新窗口回归：addEventListener is not a function

- 日期 / 状态：2026-12-20 · 本地验证通过（开发回归，未部署）
- 范围 / 检索词：`index.html`、`updateView`、`panel-updates.test.js`、`chat-toolbar`。
- 历史参考：检索 `updateView`、`panel-updates`、`协作初始化`，无相同根因记录。

## 现象与根因

首轮全库回归 1242/1243。更新窗口测试在精简 VM 中提取 `const updateView =` 至初始化分隔注释之间的代码。新加的协作事件绑定位于该区间，意外依赖完整聊天工具栏，触发 `addEventListener is not a function`。不是已证实的线上升级失败。

## 处置与边界

把[页面](../../../index.html)的协作装配移入初始化区，控制器保留在[独立资源](../../../panel/collaboration.js)。不扩展旧 VM 的模拟对象来掩盖无关依赖。回退协作入口时同步移除资源引用和初始化。

## 回归与防复发

`node --test tests/panel-updates.test.js tests/collaboration-ui.test.js tests/collaboration-server.test.js`，浏览器测试需提供 Playwright 和 `CHAT_WINDOW_CHROME`。原[更新窗口回归](../../../tests/panel-updates.test.js)未修改且已通过；[协作界面](../../../tests/collaboration-ui.test.js)覆盖窄屏、分屏及只读权限；[隔离双面板](../../../tests/collaboration-server.test.js)实测浏览器邀请、核对、审批、显示回复和撤销。模型使用测试替身，未连接生产服务。
