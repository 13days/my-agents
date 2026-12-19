# 窄屏 IM 接收节点选择器低于 44px

- 2026-12-19 · 本地验证通过
- 范围涉及 im-receiver、panel-select-trigger、pointer 和混合触控设备。
- [CI 验证记录](../self-heal/2026-12-19-test-summary.md)记录了发现过程。检索 im-receiver 和 44px 未发现同根因记录。

## 现象与根因

macOS Chromium 在 320px 视口内实测高度 42px。仅匹配主指针为触摸的媒体查询不能保证窄屏下控件的最小高度。

## 处置与边界

[样式](../../../panel.css)对任一粗指针或窄视口采用 44px 下限。不改变节点设置、租约或派发。

## 回归与防复发

运行 `node --test tests/frontend-im-receivers.test.js`，提供 Playwright 和 CHAT_WINDOW_CHROME。原有 44px 断言、长名称、键盘触控、权限失败与草稿保留均通过，未在真机验证。
