# Mac 客户端的进度说明与最终答复混排

- 2026-12-28 · 1.1.0 本机验证通过。
- 范围包括 Claude Code、Codex、`claudeMessages`、`codexMessages`、`toolsBefore`、`codexPhase`、`ReplyTurn` 和 `MessageView`。
- [网页 Claude Code 步骤](2026-12-28-claude-turn-steps.md)、[Codex 消息阶段](2026-12-24-codex-turn-display.md)、[Codex 记忆引用](2026-12-24-codex-memory-citation.md)和[底栏](2026-12-24-claude-reply-footer.md)已处理相似问题。Mac 客户端使用独立的 SwiftUI 视图，先前的[表格修复](2026-12-28-macos-markdown-tables.md)只涉及正文排版。

## 现象与根因

旧客户端先显示整轮工具，再显示所有回复文字。服务端提供的文本块起点、工具位置和阶段字段没有进入客户端模型，过程说明既和答案一起复制，也无法在对应工具前后展开。拆分时还需处理服务使用 UTF-16 偏移、Swift 按扩展字形簇处理字符串的差异。

## 处置与边界

[消息模型](../../../macos/Sources/MyAgents/Models.swift)保留历史和流式边界。[回复拆分](../../../macos/Sources/MyAgents/ReplyTurn.swift)按原始偏移取出文字，将连续工具分组，优先使用明确的最终答复。旧数据或偏移无效时保留全文。只有过程说明时保持展开。Codex 记忆标记只在显示层过滤，代码示例保留。不会重写原生记录、调整授权或发送输入。

[原生界面](../../../macos/Sources/MyAgents/ReplyViews.swift)展示用时、工具摘要和失败数。复制或引用只使用可见答复，引用后由用户决定是否发送。费用仅在服务返回估算值时提供。回退到 1.0.1 可保留 Markdown 表格，执行过程会恢复为旧的合并展示。

## 回归与防复发

修前缺少按轮展示结构，另一个测试复现了把仅有的 Codex 进度当成最终答复。[客户端检查](../../../macos/Tests/ClientChecks.swift)覆盖中英文和 emoji 偏移、无效边界、工具前后顺序、多段 Markdown、旧历史、流式阶段、记忆引用及中断续读。`./macos/test.sh` 的 10 组检查和断线测试通过，`./macos/build.sh` 构建通过。

本机只读抽查两个引擎的 29 条回复，校验工具索引按原顺序各出现一次。用原生视图检查浅色、深色、窄窗口、生成中和完成后的工具折叠栏、表格和底栏。使用本地模拟数据检查界面，未重放业务操作或调用付费模型。此处只借鉴消息展示交互，未改动 Orca 源码。
