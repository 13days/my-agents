# 外观入口像字号按钮，窄屏菜单里的图标线条变细

- 2026-12-19 · 本地验证通过
- 范围涉及 displayToggle、session-actions、chat-find 和 workspace-search。
- 检索 `displayToggle`、`session-tool`、`显示设置` 和 `Aa` 未发现同根因记录。[接收节点触控尺寸](2026-12-19-receiver-touch.md)涉及选择器的最小高度，这次检查的是图形语义与线宽。

## 现象与根因

Aa 表示字号，难以联想到主题和背景。移动端从工具栏复制 SVG 到「更多操作」时，原图标依赖的线宽只在工具栏生效，菜单中退回 SVG 默认值。收起对话列表后，全局搜索与对话内搜索还会同时显示近似的放大镜，隐藏文字时难以分辨。

## 处置与边界

[面板](../../../index.html)改用 T 恤图标与「外观」文案。[对话内搜索](../../../chat-actions.js)在放大镜外加对话气泡。[样式](../../../panel.css)让菜单和工具栏共享图标尺寸和线宽。操作、主题存储、权限与分屏归属不变。回滚时需一起还原页面、脚本和样式。

## 回归与防复发

提供 Playwright 和 `CHAT_WINDOW_CHROME` 后运行 `node --test tests/panel-theme.test.js tests/panel-language.test.js tests/chat-actions.test.js`。[新增浏览器用例](../../../tests/panel-theme.test.js)在修改前因入口仍为「显示设置」失败，修改后检查中英日入口、菜单图形与桌面线宽一致、44px 菜单项、键盘开关、触摸选主题与设置页回显。另用 Chromium 检查全部主题、两种搜索和实际双栏分屏。未在实体手机验证。

## 后续处置

- 2026-12-19 · [统一搜索入口](2026-12-19-chat-finder.md)取代本文的双搜索图标方案。保留「外观」和窄屏菜单的图形约定。
