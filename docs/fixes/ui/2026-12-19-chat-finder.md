# 搜索入口重复，中文选词或多个关键词搜不到当前对话

- 日期 / 状态：2026-12-19 · 本地验证通过
- 范围 / 检索词：Web、chat-find、conversation-finder、ChatActions、scanStages、compositionend
- 历史参考：[外观入口与窄屏图标](2026-12-19-appearance-icon.md)只区分了图标，原有的两个搜索窗口仍有不同的匹配和反馈规则。检索历史未找到相同的漏搜修复。

## 现象与根因

用模拟问答在 375px 浏览器复现。独立的「搜索本次对话」初始内容为空，只能连续匹配原文。用空格隔开两个词、跨 Markdown 加粗边界搜索都会返回零项。全局问答按词匹配，但缓存的结果可能尚未收录当前页面的最新消息。在 Chromium 模拟输入法组合结束且没有尾随 input 时，赋值给 oncompositionend 的处理函数没有执行，列表停在旧结果。原始反馈缺少具体查询词，无法判定当时遇到了哪一种。

## 处置与边界

[搜索窗口](../../../index.html)合并两个入口，改用事件监听器处理中文选词，分屏选择器也同步调整。默认搜索会补充当前已加载的命中，仍遵守项目和标签筛选。只有切到「本次对话」并输入关键词才向前翻页。[会话检索](../../../chat-actions.js)保留原文片段校验，支持同一消息内多词及常见行内标记。分页遇到来源或检查点变化时提示重试。取消和切换范围后忽略过时结果。权限、接口、执行和投递行为不变。回滚需同步恢复页面、脚本与对应样式。

## 回归与防复发

- [搜索单测](../../../tests/chat-actions.test.js)原先在分隔关键词时返回空数组，现验证大小写、Markdown、字面代码、原文定位、旧页及取消。[切机历史](../../../tests/chat-timeline.test.js)原先会合并不同来源的页，现中止不一致的读取。
- [浏览器回归](../../../tests/chat-search.test.js)原先缺少范围选项，模拟中文输入时保留旧结果。现覆盖触控、键盘、空查询、旧页定位、只读预览、失败重试、缓存去重、新消息与分屏。[外观回归](../../../tests/panel-theme.test.js)防止窄屏菜单再次出现第二个搜索入口。
- 配好 Playwright 和 CHAT_WINDOW_CHROME 后执行下列命令，96 项测试和打包检查通过。浏览器使用合成数据，未在实体手机或真实聊天记录上复现。

```sh
node --test --test-concurrency=2 tests/{chat-search,chat-actions,chat-timeline,panel-theme,panel-language,chat-window,chat-launch,chat-navigation-cache,chat-history-follow,chat-input,chat-progress,chat-projects,session-library,split-workspace,navigation,transcript-search,remote-cli}.test.js
npm run test:package
```

## 后续处置

- 2026-12-19 · [展开侧栏后「…」缺少搜索](2026-12-19-search-overflow.md)。沿用统一搜索窗口，修正顶栏放大镜隐藏时的菜单入口。原测试一律禁止菜单出现搜索，现按顶栏实际可见性检查。
