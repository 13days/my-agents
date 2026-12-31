# Mac 正文链接有下划线，悬停仍是文本光标

- 2026-12-30 · Mac 1.7.2 本机验证。
- 2026-12-31 · Mac 1.8.5 为本机会话单独处理[本地文件链接](2026-12-31-macos-local-file-links.md)，网页协议限制保持不变。
- 范围包括 `MarkdownText`、`inlineText`、`LinkedParagraph`、`cursorUpdate` 和 `OpenURLAction`。
- [表格链接](2026-12-30-macos-table-link-cursor.md)只覆盖了表格的文本视图。正文、标题、列表和引用使用另一条渲染路径。

## 现象与根因

1.7.1 的 SwiftUI 正文对链接应用颜色和下划线，启用文本选择后缺少表格使用的原生链接光标。之前的测试将事件直接发给表格，未核对正文中实际接收指针事件的视图。

## 处置与边界

[段落渲染](../../../macos/Sources/MyAgents/Transcript.swift)只为含链接的行内 Markdown 使用只读文本视图。正文和表格共用[原生链接处理](../../../macos/Sources/MyAgents/MarkdownReader.swift)，手形范围、文本选择和打开地址使用相同的文字布局。只允许 HTTP 和 HTTPS，滚轮事件交还外层聊天区。普通段落和代码块保留原有渲染。回退到 1.7.1 会恢复原来的正文链接行为。

## 回归与防复发

运行 `./macos/test.sh --window`。修前[原生窗口测试](../../../macos/Tests/WindowChecks.swift)找不到接收链接光标事件的正文文本视图。修后验证深浅两种外观、系统和等宽字体、独立链接、混排、换行、标题、列表、引用和表格。检查首尾字形命中、手形和工字形切换，用本地回调核对点击目标和次数，拒绝文件链接。没有打开外部网页或移动用户的鼠标。
