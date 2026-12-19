# 键盘切换 IM 接收节点未保存，刚展开的菜单自行关闭

- 日期 / 状态：2026-12-20 · 本地验证通过
- 范围 / 检索词：im-receiver、panel-select、closePanelSelects、popover、ArrowDown、等待已保存超时
- 历史参考：[窄屏接收节点触控](2026-12-19-receiver-touch.md)涉及同一控件的尺寸。本次键盘操作未产生选择变更，与触控高度无关。

## 现象与根因

CI 在 macOS、Node 22 上等待「已保存」超时。使用模拟接口将接收节点移出视口，同一帧聚焦控件并按下方向键，随后等待两帧。浏览器已把控件滚入可视区并打开菜单，此前排队的滚动事件才到达，全局监听器随即隐藏新菜单。第二次方向键重新打开菜单，回车选回原值，没有保存请求。此复现能解释相同症状，原 CI 未采集按键轨迹。

## 处置与边界

[共享选择器](../../../index.html)记录定位时触发按钮的坐标。外部滚动只在按钮移位时关闭菜单，保留菜单内滚动和窗口缩放的既有行为。未改接口、接收偏好或租约。回滚此处改动将恢复无条件关闭，键盘选项可能再次丢失。

## 回归与防复发

修复前[浏览器用例](../../../tests/frontend-im-receivers.test.js)在聚焦两帧后检测到 0 个已展开菜单。修复后同时检查保持展开、方向键与回车只提交预期值、保存后焦点归位、实际移位时菜单关闭。启用 Playwright 与 CHAT_WINDOW_CHROME，运行 `node --test --test-concurrency=2 tests/{frontend-im-receivers,panel-theme,chat-model-picker,chat-launch,chat-search,chat-projects}.test.js`，27 项通过。未在实体折叠屏上验收。
