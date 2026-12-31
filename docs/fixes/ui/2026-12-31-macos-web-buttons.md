# Mac 飞书文档网址只显示文字，缺少打开按钮

- 2026-12-31 · Mac 1.8.6 本机验证
- 检索词包括裸网址、MarkdownWebLinks、MarkdownFormat、MarkdownProse 和 NSTextView。
- [链接光标](2026-12-30-macos-body-link-cursor.md)和[本地文件链接](2026-12-31-macos-local-file-links.md)覆盖带目标的 Markdown 链接。[跨段选择](2026-12-30-macos-text-selection.md)要求保留原文和增量布局。

## 现象与根因

原文中有标签和直接粘贴的 HTTPS 地址。没有 Markdown 标记时，快速排版路径直接生成普通文字。附近有标记时，系统偶尔能识别地址，又可能把中文句读算进目标或遗漏末尾的下划线。原来的窗口回归都指定了 Markdown 目标，未覆盖这些输入。

## 处置与边界

- [文字渲染](../../../macos/Sources/MyAgents/MarkdownReader.swift)与[表格](../../../macos/Sources/MyAgents/NativeMarkdownTable.swift)共用[地址检测](../../../macos/Sources/MyAgents/MarkdownWebLinks.swift)。在同一段排版后的文字上识别完整 HTTP 和 HTTPS 地址，跳过代码和已有的链接目标。保留查询参数与锚点。无主机、含用户凭据、其他协议均不生成网页按钮。
- [原生正文](../../../macos/Sources/MyAgents/MarkdownProse.swift)为单独一行或短标签后的地址留出按钮位置。按钮与网址共用打开入口，飞书动作名只匹配对应域名及其子域名。按钮跟随最后一行排版，正文选区仍只包含文字。流式更新丢弃改动范围内的旧按钮。表格和句中网址仅显示可点击文字。
- 没有访问链接目标来获取预览，没有改变模型、发送、网页端或历史存储。回退到 1.8.5 会恢复旧的明文网址行为。

## 回归与防复发

执行 `./macos/test.sh --window`、`./macos/build.sh`。使用已安装的 macOS 26.5 SDK，链接器提示两处开发目录不存在，打包通过。在首次编译修正测试字符串转义后，[窗口用例](../../../macos/Tests/WindowChecks.swift)复现原版飞书地址目标为空。第二次复现流式更新后网址尾部缺失，修正为整段识别并校正 IndexSet 参数名。34 项客户端检查、快捷键和窗口回归通过，包括代码、表格、多链接、错误域名、鼠标命中、窄窗、地址替换和按钮移除。

通过本机只读历史接口在深色 960 点、浅色 370 点窗口回放原回复。按钮各触发一次，回调与私有剪贴板读回的地址均等于原文，本地副本仍能定位。没有向外部网站发出请求，不验证文档权限。网页并行回归另遇[后台命令文字首帧检查](2026-12-24-claude-live-progress.md)失败，原用例独立复测 10 次通过，整个网页进度测试文件 53 项和打包检查也通过。
