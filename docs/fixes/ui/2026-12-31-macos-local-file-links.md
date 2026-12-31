# Mac 回复中的本地文件链接只显示文字

- 2026-12-31 · Mac 1.8.5 本机验证
- 后续的[裸网址与打开文档按钮](2026-12-31-macos-web-buttons.md)处理直接输出的网址。本文针对包含明确路径的 Markdown 文件链接。
- 检索词包括 MarkdownReader、MarkdownFormat、NativeMarkdownTable、file URL 和 MarkdownFiles。
- 之前的[正文](2026-12-30-macos-body-link-cursor.md)和[表格](2026-12-30-macos-table-link-cursor.md)测试验证了网页链接的光标，明确排除了文件地址。[跨段选择](2026-12-30-macos-text-selection.md)把点击和拖选放在同一套原生布局中处理。

## 现象与根因

Codex 原始回答和面板历史都保留了七个带尖括号的本地 Markdown 目标。系统行内解析器读出了地址，Mac 生成文字属性时只保留 HTTP 和 HTTPS，点击入口也只接受这两种协议。标题、正文和表格里只剩下标签，既没有下划线也无法点击。

## 处置与边界

- [消息视图](../../../macos/Sources/MyAgents/Transcript.swift)只给本机会话提供文件上下文。[正文](../../../macos/Sources/MyAgents/MarkdownProse.swift)和[表格](../../../macos/Sources/MyAgents/NativeMarkdownTable.swift)共用[原生链接处理](../../../macos/Sources/MyAgents/MarkdownReader.swift)。切换执行机或目录后重新排版，避免同一份文字沿用旧路径。网页链接继续使用原协议限制。
- [文件处理](../../../macos/Sources/MyAgents/MarkdownFiles.swift)解析明确写出的 Markdown 目标，保留中文、空格、括号和百分号编码的文件名。悬停显示路径。排版不检查磁盘，单击时才在后台核对真实路径、类型、权限和本地卷。只打开用户主目录和项目内受支持的普通文档及媒体。ZIP 在访达中选中。远端路径、隐藏目录、跨上级目录、脚本和可执行文件不直接打开。打不开时提示路径。
- 没有新增服务端文件读取接口，不修改历史或发送消息。回退客户端到 1.8.4 会恢复只接受网页地址的行为。

## 回归与防复发

运行 `./macos/test.sh --window` 和 `./macos/build.sh`。默认 SDK 缺少 SwiftUI 宏插件，改用本机已有的 macOS 26.5 SDK，未改动全局工具链。链接器提示两个开发工具搜索目录不存在，构建、签名与压缩包校验通过。

[窗口检查](../../../macos/Tests/WindowChecks.swift)修前在合辑标题读到空链接。修后覆盖标题、正文、三行表格、相对路径、文件 URL、手形光标、切换远端会话、文件丢失、可执行权限和跳出允许目录的符号链接。保留原网页链接、纯文字和拖选回归。

通过本机只读历史接口加载原始答复，在 960 点深色和 400 点浅色离屏窗口核对全部七个目标。六个文档和视频分别模拟单击，回调各收到一次正确地址，另一个压缩包核对访达定位动作。测试未播放真实视频、执行 HTML 或解压文件。
